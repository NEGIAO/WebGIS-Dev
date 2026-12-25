"""2026-12-24 深度体检修复专项回归测试（安全、并发、可靠性与性能）。"""

from __future__ import annotations

import asyncio
import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
import pytest
from fastapi import HTTPException

from api import admin, api_keys_management, location, realtime_stats
from api.agent_chat import routes as agent_routes
from api.agent_chat import upstream as agent_upstream
from api.auth import db as auth_db
from api.auth import oauth, oauth_providers, routes as auth_routes, schema as auth_schema, verification
from domains.tiles.download import download as tile_download, download_helpers as tile_download_helpers
from domains.tiles.download.tile_engine import render_tile_url
from services.ip_geo import IpGeoService


@pytest.fixture()
def isolated_auth_db(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_file = tmp_path / "test_audit_auth.db"
    conn = sqlite3.connect(str(db_file), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    monkeypatch.setattr(auth_db, "AUTH_DB_PATH", db_file)
    monkeypatch.setattr(auth_schema, "AUTH_DB_PATH", db_file)
    auth_schema.init_auth_tables_sync(conn)
    conn.commit()

    @contextmanager
    def _fake_db_conn():
        yield conn

    monkeypatch.setattr(verification, "_db_connection", _fake_db_conn)
    monkeypatch.setattr(api_keys_management, "_db_connection", _fake_db_conn)
    yield conn
    conn.close()


# ─── 1. Google One Tap email_verified 严格布尔解析 & iss / 网络错误 ───


def test_normalize_google_profile_strict_email_verified() -> None:
    p_false = oauth_providers._normalize_google_profile(
        {"sub": "g-1", "email": "victim@example.com", "email_verified": "false"}
    )
    p_true = oauth_providers._normalize_google_profile(
        {"sub": "g-2", "email": "user@example.com", "email_verified": "true"}
    )
    p_bool_true = oauth_providers._normalize_google_profile(
        {"sub": "g-3", "email": "user@example.com", "email_verified": True}
    )
    p_none = oauth_providers._normalize_google_profile(
        {"sub": "g-4", "email": "user@example.com"}
    )
    assert p_false["email_verified"] is False
    assert p_true["email_verified"] is True
    assert p_bool_true["email_verified"] is True
    assert p_none["email_verified"] is False


def test_verify_google_id_token_rejects_bad_issuer_and_handles_http_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        oauth,
        "_oauth_config",
        lambda provider: {"client_id": "test-client-id"},
    )

    class _FakeResp:
        status_code = 200

        def json(self):
            return {
                "iss": "https://evil.example.com",
                "aud": "test-client-id",
                "sub": "123",
                "email": "a@example.com",
                "email_verified": "true",
                "exp": "9999999999",
            }

    class _BadIssClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def get(self, *args, **kwargs):
            return _FakeResp()

    monkeypatch.setattr(oauth_providers.httpx, "AsyncClient", _BadIssClient)
    with pytest.raises(HTTPException) as exc:
        asyncio.run(oauth_providers.verify_google_id_token("dummy-token"))
    assert exc.value.status_code == 401

    class _FailingClient(_BadIssClient):
        async def get(self, *args, **kwargs):
            raise httpx.ConnectTimeout("timeout")

    monkeypatch.setattr(oauth_providers.httpx, "AsyncClient", _FailingClient)
    with pytest.raises(HTTPException) as exc2:
        asyncio.run(oauth_providers.verify_google_id_token("dummy-token"))
    assert exc2.value.status_code == 503


# ─── 2. 瓦片模板 SSRF 占位符绕过、{s} 拒绝与字面量 render_tile_url ───


def test_validate_tile_template_blocks_host_placeholders_and_s(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(tile_download_helpers, "_DOWNLOAD_ALLOW_PRIVATE_HOSTS", False)
    monkeypatch.setattr(tile_download_helpers, "resolve_host_has_private_ip", lambda host: (False, "ok"))

    for bad_url in (
        "http://1{x}7.0.0.1/{z}/{y}",
        "http://169.25{x}.169.25{x}/{z}/{y}",
        "http://{z}example.com/{x}/{y}",
        "https://{s}.tile.example.com/{z}/{x}/{y}.png",
    ):
        with pytest.raises(HTTPException) as exc:
            tile_download_helpers._validate_tile_template(bad_url)
        assert exc.value.status_code == 400


def test_render_tile_url_literal_replace_blocks_format_injection() -> None:
    raw = "https://tile.example.com/{z}/{x}/{y}.png?q={z:999999}"
    rendered = render_tile_url(raw, 5, 10, 20)
    assert rendered == "https://tile.example.com/5/10/20.png?q={z:999999}"


# ─── 3. 下载任务取消权限校验 ───


def test_cancel_download_task_enforces_ownership(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_task = SimpleNamespace(id="t-1", username="alice", status="downloading")
    monkeypatch.setattr(tile_download, "get_task", lambda tid: fake_task)
    monkeypatch.setattr(tile_download, "update_task", lambda *a, **k: None)

    with pytest.raises(HTTPException) as exc:
        tile_download.cancel_download_task(
            "t-1", _current_user={"username": "bob", "role": "registered"}
        )
    assert exc.value.status_code == 403

    res = tile_download.cancel_download_task(
        "t-1", _current_user={"username": "alice", "role": "registered"}
    )
    assert res["cancelled"] is True
    assert res["status"] == "cancelled"


# ─── 4. 注册已验证邮箱码绑定校验（防免码抢注） ───


def test_register_user_rejects_wrong_code_after_verify_code(
    isolated_auth_db, monkeypatch: pytest.MonkeyPatch
) -> None:
    verification.store_code("victim@example.com", "654321", "register")
    assert verification.verify_code("victim@example.com", "654321", "register")["valid"] is True
    # 已验证记录在未传 code 时仍为 True，但传入错误 code 必须返回 False
    assert verification.is_email_verified_for_purpose("victim@example.com", "register") is True
    assert verification.is_email_verified_for_purpose("victim@example.com", "register", "000000") is False
    assert verification.is_email_verified_for_purpose("victim@example.com", "register", "654321") is True

    verification.consume_verified_code("victim@example.com", "register", "654321")
    assert verification.is_email_verified_for_purpose("victim@example.com", "register") is False


# ─── 5. OnlineUserTracker 锁安全 snapshot_debug 与票据上限 ───


def test_online_tracker_snapshot_debug_thread_safe_and_ticket_cap() -> None:
    tracker = realtime_stats.OnlineUserTracker()
    errors: list[Exception] = []
    stop = threading.Event()

    def _mutator() -> None:
        i = 0
        while not stop.is_set():
            i += 1
            cid = f"conn_{i % 20}"
            tracker.mark_connection("u:alice", conn_id=cid, client_id=f"c_{i % 5}", session_sig="sig1")
            tracker.drop_connection("u:alice", conn_id=cid)

    def _reader() -> None:
        while not stop.is_set():
            try:
                snap = tracker.snapshot_debug()
                assert "sse_device_presence_ids" in snap
                assert "sse_client_ids" in snap
            except Exception as exc:
                errors.append(exc)
                break

    t1 = threading.Thread(target=_mutator)
    t2 = threading.Thread(target=_reader)
    t1.start()
    t2.start()
    stop.wait(0.15)
    stop.set()
    t1.join(timeout=2)
    t2.join(timeout=2)
    assert errors == []

    # ticket 上限验证
    with realtime_stats._tickets_lock:
        realtime_stats._stream_tickets.clear()
    for i in range(realtime_stats._STREAM_TICKETS_MAX + 10):
        realtime_stats.create_stream_ticket("alice", presence_id="u:alice", client_id=f"cli_{i}")
    with realtime_stats._tickets_lock:
        assert len(realtime_stats._stream_tickets) <= realtime_stats._STREAM_TICKETS_MAX
        realtime_stats._stream_tickets.clear()


# ─── 6. 高德 IP 定位海外空列表回退 & 逆地理空列表归一化 ───


def test_locate_amap_returns_none_for_empty_list_overseas_response(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    svc = IpGeoService()

    class _FakeResp:
        status_code = 200

        def json(self):
            return {"status": "1", "info": "OK", "province": [], "city": [], "adcode": []}

    class _FakeClient:
        async def get(self, *args, **kwargs):
            return _FakeResp()

    monkeypatch.setattr(svc, "_get_client", AsyncMock(return_value=_FakeClient()))
    res = asyncio.run(svc._locate_amap("8.8.8.8", "fake-amap-key"))
    assert res is None


def test_amap_reverse_geocode_normalizes_list_fields(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(location, "_resolve_amap_key", lambda: "fake-key")

    class _FakeResp:
        def json(self):
            return {
                "status": "1",
                "regeocode": {
                    "formatted_address": "北京市东城区",
                    "address_component": {
                        "province": "北京市",
                        "city": [],
                        "district": "东城区",
                        "township": [],
                        "adcode": "110101",
                    },
                },
            }

    class _FakeClient:
        async def get(self, *args, **kwargs):
            return _FakeResp()

    res = asyncio.run(location.amap_reverse_geocode(116.4, 39.9, _FakeClient()))
    assert res is not None
    assert res["city"] == ""
    assert res["township"] == ""
    assert res["province"] == "北京市"


# ─── 7. Agent 上游鉴权错误可重试 + 思考耗尽诊断可达 ───


def test_is_agent_key_retryable_error_handles_chinese_auth_message() -> None:
    exc = HTTPException(status_code=503, detail="上游鉴权失败（HTTP 401）：Incorrect credentials")
    assert agent_upstream._is_agent_key_retryable_error(exc) is True

    exc_502 = HTTPException(status_code=502, detail="上游鉴权失败（HTTP 401）")
    assert agent_upstream._is_agent_key_retryable_error(exc_502) is False


def test_iter_upstream_chat_events_reports_reasoning_exhausted() -> None:
    lines = [
        'data: {"choices":[{"delta":{"reasoning_content":"step 1..."}}]}',
        'data: {"choices":[{"delta":{},"finish_reason":"length"}]}',
        "data: [DONE]",
    ]

    class _FakeStreamResp:
        status_code = 200

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def aiter_lines(self):
            for line in lines:
                yield line

    class _FakeClient:
        def stream(self, *args, **kwargs):
            return _FakeStreamResp()

    class _Ctx:
        async def __aenter__(self):
            return _FakeClient()

        async def __aexit__(self, *args):
            return False

    fake_req = SimpleNamespace(is_disconnected=AsyncMock(return_value=False))

    async def _run():
        with (
            patch.object(agent_upstream, "_http_client_ctx", return_value=_Ctx()),
            patch.object(agent_upstream, "_ordered_chat_endpoints", return_value=["https://api.example.com/v1/chat/completions"]),
        ):
            return [
                evt
                async for evt in agent_upstream._iter_upstream_chat_events(
                    fake_req,
                    base_url="https://api.example.com/v1",
                    api_keys=["sk-test"],
                    model="reasoner-x",
                    messages=[{"role": "user", "content": "hi"}],
                    timeout_seconds=10,
                    max_tokens=128,
                    temperature=0.7,
                )
            ]

    events = asyncio.run(_run())
    err_events = [e for e in events if e.get("type") == "error"]
    assert len(err_events) == 1
    assert "思考" in err_events[0]["message"] or "max_tokens" in err_events[0]["message"]


# ─── 8. api_keys_management 备用密钥增删保留 ID / updated_by / enabled ───


def test_api_key_backup_append_and_delete_preserve_ids_and_metadata(isolated_auth_db) -> None:
    api_keys_management._ensure_api_keys_table_sync()
    api_keys_management._append_api_key_backup_sync("amap_key", "val-1", updated_by="alice")
    backups_1 = api_keys_management._append_api_key_backup_sync("amap_key", "val-2", updated_by="bob")
    assert len(backups_1) == 2
    id1, id2 = backups_1[0]["id"], backups_1[1]["id"]
    assert backups_1[0]["updated_by"] == "alice"
    assert backups_1[1]["updated_by"] == "bob"

    # 禁用第 2 条，删除第 1 条后第 2 条的 id / updated_by / enabled 必须保持不变
    with api_keys_management._db_connection() as conn:
        conn.execute("UPDATE api_key_backups SET enabled = 0 WHERE id = ?", (id2,))
        conn.commit()

    assert api_keys_management._delete_api_key_backup_sync("amap_key", id1) is True
    remaining = api_keys_management._get_api_key_backups_sync("amap_key")
    assert len(remaining) == 1
    assert remaining[0]["id"] == id2
    assert remaining[0]["updated_by"] == "bob"
    assert remaining[0]["enabled"] is False


# ─── 9. PATCH /api/agent/user/preference Pydantic 长度校验 ───


def test_update_user_model_preference_request_rejects_oversized_model() -> None:
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        agent_routes.UpdateUserModelPreferenceRequest(preferred_model="m" * 200)


# ─── 10. admin._build_where_clause 支持 NULL 与校验 __rowid ───


def test_admin_build_where_clause_null_and_invalid_rowid() -> None:
    res = admin._build_where_clause({"email": None, "role": "registered"})
    assert '"email" IS NULL' in res["sql"]
    assert res["values"] == ["registered"]

    with pytest.raises(HTTPException) as exc:
        admin._build_where_clause({"__rowid": "not-an-int"})
    assert exc.value.status_code == 400
