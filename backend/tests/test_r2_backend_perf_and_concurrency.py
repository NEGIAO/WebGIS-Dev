"""R2-W2 backend performance, cache invalidation, SSE tool assembly, and concurrency regressions."""

from __future__ import annotations

import asyncio
import sqlite3
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

import api.admin as admin_api
import api.auth.db as auth_db
import api.statistics.center as stats_center
from api.agent_chat.upstream_stream import (
    _assemble_stream_tool_calls,
    _extract_stream_delta_fields,
    _merge_stream_tool_calls,
)
from domains.tiles.download import download as download_api


def _with_temp_auth_db():
    tmp = tempfile.TemporaryDirectory()
    orig_path = auth_db.AUTH_DB_PATH
    orig_ready = auth_db._auth_storage_ready
    auth_db.AUTH_DB_PATH = Path(tmp.name) / "r2_perf.db"
    auth_db._auth_storage_ready = False
    auth_db._bump_conn_generation()
    auth_db._drop_thread_conn()
    admin_api.invalidate_admin_overview_cache()
    stats_center.invalidate_recent_messages_cache()
    return tmp, orig_path, orig_ready


def _restore_auth_db(tmp, orig_path, orig_ready):
    auth_db._drop_thread_conn()
    auth_db.AUTH_DB_PATH = orig_path
    auth_db._auth_storage_ready = orig_ready
    auth_db._bump_conn_generation()
    admin_api.invalidate_admin_overview_cache()
    stats_center.invalidate_recent_messages_cache()
    tmp.cleanup()


def test_admin_overview_single_query_cache_and_invalidation():
    tmp, orig_path, orig_ready = _with_temp_auth_db()
    try:
        with auth_db._db_connection() as conn:
            now_iso = auth_db._iso(auth_db._utc_now())
            conn.execute(
                "INSERT INTO users (username, password_hash, role, created_at) VALUES ('alice', 'x', 'registered', ?)",
                (now_iso,),
            )
            conn.commit()

        first = admin_api._get_admin_overview_sync()
        assert first["total_users"] == 1
        assert first["total_messages"] == 0

        # Direct DB insert without invalidation stays cached briefly
        with auth_db._db_connection() as conn:
            now_iso = auth_db._iso(auth_db._utc_now())
            conn.execute(
                "INSERT INTO user_messages (username, content, created_at, is_visible) VALUES ('alice', 'hi', ?, 1)",
                (now_iso,),
            )
            conn.commit()

        cached = admin_api._get_admin_overview_sync()
        assert cached["total_messages"] == 0

        admin_api._invalidate_table_cache("user_messages")
        refreshed = admin_api._get_admin_overview_sync()
        assert refreshed["total_messages"] == 1

        # Generation bump invalidates cache automatically
        with auth_db._db_connection() as conn:
            now_iso = auth_db._iso(auth_db._utc_now())
            conn.execute(
                "INSERT INTO users (username, password_hash, role, created_at) VALUES ('bob', 'x', 'registered', ?)",
                (now_iso,),
            )
            conn.commit()
        auth_db._bump_conn_generation()
        after_gen = admin_api._get_admin_overview_sync()
        assert after_gen["total_users"] == 2
    finally:
        _restore_auth_db(tmp, orig_path, orig_ready)


def test_recent_messages_cache_hits_and_invalidates_on_create():
    tmp, orig_path, orig_ready = _with_temp_auth_db()
    try:
        assert stats_center._list_recent_messages_sync(30) == []
        stats_center._create_user_message_sync("alice", "first")
        items = stats_center._list_recent_messages_sync(30)
        assert [x["content"] for x in items] == ["first"]

        # Mutating returned copy must not corrupt cache
        items[0]["content"] = "tampered"
        assert stats_center._list_recent_messages_sync(30)[0]["content"] == "first"

        stats_center._create_user_message_sync("bob", "second")
        items2 = stats_center._list_recent_messages_sync(1)
        assert len(items2) == 1
        assert items2[0]["content"] == "second"
    finally:
        _restore_auth_db(tmp, orig_path, orig_ready)


def test_sqlite_delete_full_and_concurrent_reads_writes_zero_lock_errors():
    tmp, orig_path, orig_ready = _with_temp_auth_db()
    try:
        with auth_db._db_connection() as conn:
            assert str(conn.execute("PRAGMA journal_mode").fetchone()[0]).lower() == "delete"
            assert int(conn.execute("PRAGMA synchronous").fetchone()[0]) == 2

        errors = []

        def _worker(idx: int):
            try:
                for step in range(10):
                    stats_center._create_user_message_sync(f"u{idx}", f"m{step}")
                    _ = stats_center._list_recent_messages_sync(20)
                    _ = admin_api._get_admin_overview_sync()
            except sqlite3.OperationalError as exc:
                errors.append(str(exc))
            finally:
                auth_db._drop_thread_conn()

        with ThreadPoolExecutor(max_workers=6) as pool:
            list(pool.map(_worker, range(6)))

        assert errors == []
        assert len(stats_center._list_recent_messages_sync(100)) == 60
    finally:
        _restore_auth_db(tmp, orig_path, orig_ready)


def test_stream_delta_single_pass_and_tool_call_list_assembly():
    chunk = {
        "choices": [{
            "finish_reason": None,
            "delta": {
                "content": "hello",
                "reasoning_content": "think",
                "tool_calls": [{"index": 0, "id": "c1", "function": {"name": "zoom", "arguments": '{"a":'}}],
            },
        }]
    }
    first, delta_obj, content, reasoning = _extract_stream_delta_fields(chunk)
    assert first is not None
    assert content == "hello"
    assert reasoning == "think"

    acc = {}
    _merge_stream_tool_calls(acc, delta_obj.get("tool_calls"))
    _merge_stream_tool_calls(acc, [{"index": 0, "function": {"name": "_to", "arguments": "1}"}}])
    assembled = _assemble_stream_tool_calls(acc)
    assert assembled == [
        {"id": "c1", "type": "function", "function": {"name": "zoom_to", "arguments": '{"a":1}'}}
    ]


def test_forget_task_metadata_clears_cancelled_flag_and_create_offloads_to_thread():
    download_api._download_task_metadata["t_mem"] = {"readable_filename": "x.tif"}
    download_api._cancelled_tasks["t_mem"] = True
    download_api.forget_task_metadata(["t_mem"])
    assert "t_mem" not in download_api._download_task_metadata
    assert "t_mem" not in download_api._cancelled_tasks

    called_in_thread = []
    real_to_thread = asyncio.to_thread

    async def _spy_to_thread(fn, *args, **kwargs):
        called_in_thread.append(getattr(fn, "__name__", str(fn)))
        return await real_to_thread(fn, *args, **kwargs)

    class _FakeTask:
        id = "tid1"
        status = "pending"
        progress = 0.0
        message = "pending"
        created_at = __import__("datetime").datetime.now(download_api._BEIJING_TZ)
        updated_at = created_at
        file_path = None
        tile_count = 4
        tiles_downloaded = 0
        estimated_seconds = 1
        basemap_name = "demo"

    bg = __import__("fastapi").BackgroundTasks()
    payload = download_api.CreateDownloadTaskRequest(
        tile_url_template="https://tile.example.com/{z}/{x}/{y}.png",
        bbox=[114.0, 34.0, 114.05, 34.05],
        zoom=10,
    )

    async def _run():
        with (
            patch.object(download_api, "_validate_tile_template_async", return_value=None),
            patch.object(download_api, "get_user_quota_snapshot_sync", return_value={"remaining": None, "limit": None, "used": 0}),
            patch.object(download_api, "create_task", return_value=_FakeTask()),
            patch.object(download_api.asyncio, "to_thread", side_effect=_spy_to_thread),
        ):
            res = await download_api.create_download_task(payload, bg, {"username": "admin", "role": "admin"})
            assert res.task_id == "tid1"

    asyncio.run(_run())
    assert any("get_user_quota_snapshot_sync" in item for item in called_in_thread)
    assert any("create_task" in item for item in called_in_thread)
    download_api.forget_task_metadata(["tid1"])
