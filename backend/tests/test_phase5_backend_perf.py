"""Phase 5 后端性能优化回归单测（P5.2–P5.6）。"""

from __future__ import annotations

import asyncio
import json
import sqlite3
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import httpx
import pytest
from fastapi.testclient import TestClient
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.middleware.cors import CORSMiddleware

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app as app_module
from api import api_keys_management as api_keys_mod
from api import statistics as stats_mod
from api.agent_chat import routes as agent_routes
from api.agent_chat import upstream_http as agent_upstream_http
from api.auth import db as auth_db
from api.auth import dependencies as auth_deps
from api.auth import oauth as auth_oauth
from api.auth import routes as auth_routes
from api.auth import session as auth_session
from api.statistics import online_mirror as mirror_mod
from config import public as public_cfg
from domains.tiles.download import download_task, task_scheduler, tile_engine
from services import historical_imagery as hi_service
from services import ip_geo as ip_geo_mod
from services import request_geo as req_geo_mod


def _make_temp_auth_db(tmp_path: Path):
    orig_path = auth_db.AUTH_DB_PATH
    orig_ready = auth_db._auth_storage_ready
    auth_db.AUTH_DB_PATH = tmp_path / "phase5_test.db"
    auth_db._auth_storage_ready = False
    auth_db._bump_conn_generation()
    auth_db._drop_thread_conn()
    api_keys_mod.invalidate_api_key_cache()
    public_cfg.invalidate_public_config_cache()
    mirror_mod.reset_online_mirror_cache()
    return orig_path, orig_ready


def _restore_auth_db(orig_path: Path, orig_ready: bool):
    auth_db._drop_thread_conn()
    auth_db.AUTH_DB_PATH = orig_path
    auth_db._auth_storage_ready = orig_ready
    auth_db._bump_conn_generation()
    api_keys_mod.invalidate_api_key_cache()
    public_cfg.invalidate_public_config_cache()
    mirror_mod.reset_online_mirror_cache()


# ── P5.2：缓存 / ETag / 304 / CORS max_age ──


def test_p52_etag_304_invalidation_and_cors_max_age(tmp_path: Path, monkeypatch):
    orig_path, orig_ready = _make_temp_auth_db(tmp_path)
    orig_origins = list(app_module._cors_origins)
    app_module._cors_origins[:] = ["https://webgis.negiao.cn"]
    app_module.app.middleware_stack = None
    try:
        # 1. CORS OPTIONS 预检返回 Access-Control-Max-Age: 86400
        client = TestClient(app_module.app, raise_server_exceptions=False)
        opt = client.options(
            "/api/config/public",
            headers={
                "Origin": "https://webgis.negiao.cn",
                "Access-Control-Request-Method": "GET",
            },
        )
        assert opt.status_code == 200
        assert opt.headers.get("access-control-max-age") == "86400"

        # 2. /api/config/public ETag + 304 + Key 更新后 ETag 变化
        r1 = client.get("/api/config/public")
        assert r1.status_code == 200
        assert "max-age=60" in (r1.headers.get("cache-control") or "")
        etag1 = r1.headers.get("etag")
        assert etag1
        r1_304 = client.get("/api/config/public", headers={"If-None-Match": etag1})
        assert r1_304.status_code == 304

        api_keys_mod._set_api_key_sync("amap_key", "key-abc-123", updated_by="admin")
        r2 = client.get("/api/config/public")
        assert r2.status_code == 200
        assert r2.headers.get("etag") != etag1
        assert r2.json()["data"]["features"]["amap"] is True

        # 3. /api/runtime-config/map-tokens ETag + 304
        app_module.app.dependency_overrides[
            api_keys_mod.require_api_access_or_guest_noconsume
        ] = lambda: {"username": "alice", "role": "registered"}
        try:
            mt1 = client.get("/api/runtime-config/map-tokens")
            assert mt1.status_code == 200
            assert "private, max-age=300" in (mt1.headers.get("cache-control") or "")
            mt_etag = mt1.headers.get("etag")
            assert mt_etag
            mt_304 = client.get(
                "/api/runtime-config/map-tokens", headers={"If-None-Match": mt_etag}
            )
            assert mt_304.status_code == 304
        finally:
            app_module.app.dependency_overrides.pop(
                api_keys_mod.require_api_access_or_guest_noconsume, None
            )

        # 4. /api/info 缓存 + ETag + 304
        info1 = client.get("/api/info")
        assert info1.status_code == 200
        assert "max-age=3600" in (info1.headers.get("cache-control") or "")
        info_etag = info1.headers.get("etag")
        assert info_etag
        info_304 = client.get("/api/info", headers={"If-None-Match": info_etag})
        assert info_304.status_code == 304

        # 5. /api/historical-imagery/esri-wayback/layers ETag + 304
        hi_service.init_historical_imagery_storage()
        hi_service._invalidate_catalog_cache()
        wb1 = client.get("/api/historical-imagery/esri-wayback/layers")
        assert wb1.status_code == 200
        assert "max-age=3600" in (wb1.headers.get("cache-control") or "")
        wb_etag = wb1.headers.get("etag")
        assert wb_etag
        wb_304 = client.get(
            "/api/historical-imagery/esri-wayback/layers",
            headers={"If-None-Match": wb_etag},
        )
        assert wb_304.status_code == 304
    finally:
        app_module._cors_origins[:] = orig_origins
        app_module.app.middleware_stack = None
        _restore_auth_db(orig_path, orig_ready)


# ── P5.3：空在线零写库、token_sig 索引回填、OAuth 单查 ──


def test_p53_empty_online_mirror_skips_redundant_db_writes(tmp_path: Path, monkeypatch):
    orig_path, orig_ready = _make_temp_auth_db(tmp_path)
    try:
        with auth_db._db_connection() as conn:
            conn.execute("SELECT 1").fetchone()
        empty_tracker = SimpleNamespace(snapshot_details=lambda: [])
        monkeypatch.setattr(stats_mod, "get_online_tracker", lambda: empty_tracker)

        # 首轮确认表为空，建立缓存
        assert mirror_mod._refresh_admin_online_mirror_sync() == 0

        # 第二轮必须零开连接、零 DB 写
        from api.statistics import codec as stats_codec

        with mock.patch.object(
            stats_codec,
            "get_auth_db_connection",
            side_effect=AssertionError("0 人在线第二轮不得触碰 SQLite"),
        ):
            assert mirror_mod._refresh_admin_online_mirror_sync() == 0
    finally:
        _restore_auth_db(orig_path, orig_ready)


def test_p53_token_sig_index_and_legacy_backfill(tmp_path: Path):
    orig_path, orig_ready = _make_temp_auth_db(tmp_path)
    try:
        with auth_db._db_connection() as conn:
            cols = {r[1] for r in conn.execute("PRAGMA table_info(sessions)").fetchall()}
            assert "token_sig" in cols
            idxs = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='index'").fetchall()}
            assert "idx_sessions_token_sig" in idxs

        created = auth_session._create_session_sync("alice", "registered", "1.1.1.1", "UA")
        tok = created["token"]
        sig = auth_session.compute_session_token_sig(tok)
        assert auth_session.is_session_signature_active_sync(sig) is True

        # 模拟旧行缺失 token_sig，仍可查找并惰性回填，且吊销生效
        with auth_db._db_connection() as conn:
            conn.execute("UPDATE sessions SET token_sig = '' WHERE token = ?", (tok,))
            conn.commit()
        assert auth_session.is_session_signature_active_sync(sig) is True
        with auth_db._db_connection() as conn:
            row = conn.execute("SELECT token_sig FROM sessions WHERE token = ?", (tok,)).fetchone()
            assert row[0] == sig
        assert auth_session.revoke_sessions_by_signature_sync(sig) == 1
        assert auth_session.is_session_signature_active_sync(sig) is False
    finally:
        _restore_auth_db(orig_path, orig_ready)


def test_p53_consume_oauth_login_ticket_single_query(tmp_path: Path):
    orig_path, orig_ready = _make_temp_auth_db(tmp_path)
    try:
        ticket = auth_oauth.create_oauth_ticket("login", "github", {"user_id": 42})
        provider, payload = auth_oauth.consume_oauth_login_ticket(ticket)
        assert provider == "github"
        assert payload == {"user_id": 42}
        with pytest.raises(Exception):
            auth_oauth.consume_oauth_login_ticket(ticket)
    finally:
        _restore_auth_db(orig_path, orig_ready)


# ── P5.4：ip_geo 超时预算、/models 404 修复与 default_ai 跳过 runtime ──


def test_p54_ip_geo_total_budget_caps_slow_providers(monkeypatch):
    ip_geo_mod.ip_geo_service.clear_cache()

    async def _slow(_ip: str, prefer_amap: bool = True, key: str = ""):
        await asyncio.sleep(5.0)
        return None

    monkeypatch.setattr(ip_geo_mod, "IP_GEO_TOTAL_BUDGET_SECONDS", 0.08)
    monkeypatch.setattr(ip_geo_mod.ip_geo_service, "_locate_uncached", _slow)
    result = asyncio.run(ip_geo_mod.ip_geo_service.locate("8.8.4.4"))
    assert result is None
    assert ip_geo_mod.ip_geo_service.is_negative_cached("8.8.4.4") is True
    assert req_geo_mod.peek_ip_geo_cached("8.8.4.4").resolved is False


def test_p54_models_404_message_and_default_ai_skips_runtime(monkeypatch):
    # 1. 上游 /models 均返回 404 时应给出明确文案而非 HTTP 0
    class _Client404:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def get(self, *args, **kwargs):
            return httpx.Response(404, json={})

    req = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(http_client=None)))
    with mock.patch("api.agent_chat.upstream.httpx.AsyncClient", _Client404):
        with pytest.raises(Exception) as exc_info:
            asyncio.run(
                agent_upstream_http._call_upstream_models(
                    req, base_url="https://example.test", api_key="k", timeout_seconds=5
                )
            )
    assert "does not expose a /models endpoint" in str(exc_info.value)

    # 2. use_default_ai=True 时跳过 _resolve_effective_agent_runtime_sync
    from api.agent_chat import upstream as agent_upstream

    agent_upstream._MODELS_CACHE.clear()
    monkeypatch.setattr(
        agent_routes,
        "_resolve_effective_agent_runtime_sync",
        mock.Mock(side_effect=AssertionError("use_default_ai=True 不得解析用户 runtime")),
    )
    monkeypatch.setattr(
        agent_routes,
        "_get_default_ai_config_sync",
        lambda: {"is_configured": True, "base_url": "https://def.test/v1", "api_key": "dk", "model": "dm"},
    )
    monkeypatch.setattr(
        agent_routes,
        "_call_upstream_models_with_key_candidates",
        mock.AsyncMock(return_value=([{"id": "dm", "name": "dm", "chat_compatible": True}], "https://def.test/v1/models")),
    )
    res = asyncio.run(
        agent_routes.get_available_models(
            req,
            session={"username": "u", "role": "registered"},
            override_base_url=None,
            override_api_key=None,
            use_default_ai=True,
            refresh=True,
        )
    )
    assert res["data"]["current_model"] == "dm"


def test_p54_log_visit_single_fsync_when_supabase_unconfigured(monkeypatch):
    from api.statistics import endpoints as stats_ep

    recorded_events = []
    update_status_calls = []
    monkeypatch.setattr(stats_ep, "SUPABASE_URL", "")
    monkeypatch.setattr(stats_ep, "SUPABASE_KEY", "")
    monkeypatch.setattr(stats_ep, "fetch_geolocation", mock.AsyncMock(return_value=None))
    monkeypatch.setattr(
        stats_ep,
        "_record_visit_bundle_sync",
        lambda _u, _v, ev, _g: (recorded_events.append(ev), 99)[1],
    )
    monkeypatch.setattr(
        stats_ep,
        "_update_visit_tracking_sync_status_sync",
        lambda *a, **k: update_status_calls.append((a, k)),
    )
    req = SimpleNamespace(headers={"User-Agent": "pytest"}, client=SimpleNamespace(host="127.0.0.1"))
    resp = asyncio.run(
        stats_ep.log_visit(
            req,
            visit_payload=None,
            background_tasks=None,
            session={"username": "alice", "role": "registered"},
        )
    )
    assert resp.data["supabase_sync_status"] == "skipped"
    assert recorded_events[0]["supabase_sync_status"] == "skipped"
    assert update_status_calls == []


# ── P5.5：stdlib sqlite3 download_task + Wayback 12h 跳过 ──


def test_p55_sqlite3_download_task_crud_and_cleanup(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(download_task, "_db_path", str(tmp_path / "dl.db"))
    monkeypatch.setattr(download_task, "_engine", None)
    monkeypatch.setattr(download_task, "_get_system_config_value_sync", lambda _k, d="": d or "30")
    monkeypatch.setattr(download_task, "_set_system_config_value_sync", lambda _k, _v: None)
    monkeypatch.setattr(task_scheduler, "_get_task_ttl_minutes", lambda: 30)
    download_task.init_download_task_db()

    t1 = download_task.create_task("dl-1", file_path=str(tmp_path / "f1.tif"), username="alice", tile_count=4)
    assert t1.status == "pending"
    assert download_task.get_task("dl-1").username == "alice"

    updated = download_task.update_task("dl-1", status="success", progress=100.0, message="Ready")
    assert updated.status == "success"
    assert download_task.update_task_if_active("dl-1", ("success",), progress=50.0) is False

    old_ts = datetime.now(timezone(timedelta(hours=8))) - timedelta(hours=2)
    download_task.update_task("dl-1", updated_at=old_ts)
    assert task_scheduler.cleanup_expired_tasks() == 1
    assert download_task.get_task("dl-1") is None

    # 精确整秒时间戳必须保持 26 位固定宽度（兼容 SQLAlchemy 字典序比较）
    exact_sec = datetime(2026, 12, 29, 12, 0, 0, tzinfo=timezone(timedelta(hours=8)))
    assert download_task._dt_to_sql(exact_sec) == "2026-12-29 12:00:00.000000"


def test_p55_wayback_startup_sync_skipped_when_fresh(tmp_path: Path):
    orig_path, orig_ready = _make_temp_auth_db(tmp_path)
    try:
        hi_service.init_historical_imagery_storage()
        now_iso = datetime.now(timezone(timedelta(hours=8))).isoformat()
        with auth_db._db_connection() as conn:
            conn.execute(
                """
                INSERT INTO historical_imagery_sync_state
                    (provider, last_attempt_at, last_success_at, status, error, layer_count)
                VALUES (?, ?, ?, 'success', '', 120)
                """,
                (hi_service.PROVIDER_ID, now_iso, now_iso),
            )
            conn.commit()
        assert hi_service._should_skip_startup_wayback_sync(12.0) is True
    finally:
        _restore_auth_db(orig_path, orig_ready)


# ── P5.6：纯 ASGI 中间件、413/503 CORS 头、瓦片任务内 DNS 复用 ──


def test_p56_pure_asgi_middlewares_and_413_cors(monkeypatch):
    import api.crs as crs_mod

    assert issubclass(app_module.app.user_middleware[0].cls, CORSMiddleware)
    for mw in app_module.app.user_middleware:
        assert not issubclass(mw.cls, BaseHTTPMiddleware), f"发现残留 BaseHTTPMiddleware: {mw.cls}"

    orig_origins = list(app_module._cors_origins)
    app_module._cors_origins[:] = ["https://webgis.negiao.cn"]
    app_module.app.middleware_stack = None
    monkeypatch.setattr(crs_mod, "MAX_RASTER_UPLOAD_BYTES", 1024)
    try:
        client = TestClient(app_module.app, raise_server_exceptions=False)
        resp = client.post(
            "/api/geo/raster/reproject",
            content=b"x",
            headers={
                "Origin": "https://webgis.negiao.cn",
                "Content-Length": str(5 * 1024 * 1024),
            },
        )
        assert resp.status_code == 413
        assert resp.headers.get("access-control-allow-origin") == "https://webgis.negiao.cn"
        assert resp.headers.get("access-control-allow-credentials") == "true"
    finally:
        app_module._cors_origins[:] = orig_origins
        app_module.app.middleware_stack = None


def test_p56_tile_fetch_reuses_validated_host_cache_but_checks_redirects(monkeypatch):
    resolve_calls: list[str] = []

    def _fake_resolver(host: str):
        resolve_calls.append(host)
        return ["93.184.216.34"]

    class _FakeResp:
        def __init__(self, status_code: int, body: bytes = b"png", headers=None):
            self.status_code = status_code
            self._body = body
            self.headers = headers or {}

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def aiter_bytes(self):
            yield self._body

    class _FakeClient:
        def stream(self, _method, url, **_kwargs):
            if "redir" in url:
                return _FakeResp(302, headers={"Location": "https://other.example.com/1.png"})
            return _FakeResp(200, b"tile-bytes")

    monkeypatch.setattr(tile_engine, "_DOWNLOAD_ALLOW_PRIVATE_HOSTS", False)
    monkeypatch.setattr(tile_engine, "resolve_public_ips", _fake_resolver)
    sem = asyncio.Semaphore(4)
    host_cache: dict[str, float] = {}
    client = _FakeClient()

    async def _run():
        assert await tile_engine._fetch_tile_bytes(client, "https://tiles.example.com/1/0/0.png", sem, 1, 5.0, validated_hosts=host_cache) == b"tile-bytes"
        assert await tile_engine._fetch_tile_bytes(client, "https://tiles.example.com/1/0/1.png", sem, 1, 5.0, validated_hosts=host_cache) == b"tile-bytes"
        assert resolve_calls == ["tiles.example.com"]
        # 重定向目标必须重新完整校验 DNS
        assert await tile_engine._fetch_tile_bytes(client, "https://tiles.example.com/redir.png", sem, 1, 5.0, validated_hosts=host_cache) == b"tile-bytes"
        assert resolve_calls == ["tiles.example.com", "other.example.com"]

    asyncio.run(_run())


# ── V3.7.63 审查回归单测 ──


def test_v3763_guest_conflict_does_not_hijack_stale_lastrowid(tmp_path: Path, monkeypatch):
    from api.auth import guest_token as gt_mod
    from api.auth import user as user_mod

    orig_path, orig_ready = _make_temp_auth_db(tmp_path)
    monkeypatch.setenv("GUEST_TOKEN_SECRET", "test-secret-v3763")
    try:
        uid_a = "guest_aaaa000011112222"
        rec_a = user_mod._get_or_create_guest_username_sync(uid_a)
        user_mod._update_guest_display_name_sync(uid_a, rec_a["username"], "VictimNick")
        with auth_db._db_connection() as conn:
            row_a = conn.execute(
                "SELECT id FROM guest_identity_records WHERE guest_uid = ?", (uid_a,)
            ).fetchone()
            id_a = int(row_a[0])

        uid_b = "guest_bbbb000011112222"
        rec_b = user_mod._get_or_create_guest_username_sync(uid_b)
        user_mod._update_guest_display_name_sync(uid_b, rec_b["username"], "GuestBNick")
        user_mod._update_guest_avatar_index_sync(uid_b, rec_b["username"], 3)
        tok_b = gt_mod.sign_guest_token(uid_b)
        assert tok_b
        now_iso = auth_db._iso(auth_db._utc_now())
        exp_iso = auth_db._iso(auth_db._utc_now() + timedelta(hours=2))
        with auth_db._db_connection() as conn:
            conn.execute(
                """
                INSERT INTO sessions (
                    token, token_sig, username, role, guest_uid, ip, user_agent,
                    requires_email_binding, created_at, expires_at, last_seen_at
                ) VALUES (?, ?, ?, 'guest', ?, '2.2.2.2', 'UA-B', 0, ?, ?, ?)
                """,
                (tok_b, auth_session.compute_session_token_sig(tok_b), rec_b["username"], uid_b, now_iso, exp_iso, now_iso),
            )
            conn.commit()

        # 制造前序插入使本线程复用连接的 last_insert_rowid() == id_a
        with auth_db._db_connection() as conn:
            conn.execute(
                "INSERT INTO guest_identity_records (guest_uid, username, role, first_seen_at, last_seen_at, visit_count) "
                "VALUES ('guest_dummy_rowid', 'guest_dummy_rowid', 'guest', '2026-12-29T00:00:00Z', '2026-12-29T00:00:00Z', 0)"
            )
            conn.commit()
            stale_id = int(conn.execute("SELECT last_insert_rowid()").fetchone()[0])

        orig_conn_fn = auth_db.get_auth_db_connection

        class _ProxyConn:
            def __init__(self, real):
                self._real = real
                self._missed_once = False

            def __enter__(self):
                self._real.__enter__()
                return self

            def __exit__(self, *args):
                return self._real.__exit__(*args)

            def execute(self, sql, params=()):
                if (
                    "FROM guest_identity_records WHERE guest_uid = ?" in sql
                    and "last_seen_at" in sql
                    and not self._missed_once
                ):
                    self._missed_once = True
                    return self._real.execute(
                        "SELECT id, username, last_seen_at, display_name, avatar_index "
                        "FROM guest_identity_records WHERE guest_uid = ?",
                        ("__force_miss__",),
                    )
                return self._real.execute(sql, params)

            def commit(self):
                return self._real.commit()

        guest_req = SimpleNamespace(headers={"X-Guest-Token": tok_b}, cookies={})
        with mock.patch.object(auth_db, "get_auth_db_connection", lambda: _ProxyConn(orig_conn_fn())):
            sess = asyncio.run(auth_deps._build_temporary_guest_session_async(guest_req, update_last_seen=False))
        assert sess is not None
        assert sess["guest_uid"] == uid_b
        assert sess["guest_no"] == int(rec_b["no"])
        assert sess["guest_no"] != stale_id
        assert sess["display_name"] == "GuestBNick"
        assert sess["avatar_index"] == 3
    finally:
        _restore_auth_db(orig_path, orig_ready)


def test_v3763_models_singleflight_leader_cancel_wakes_waiter(monkeypatch):
    from api.agent_chat import routes_models as agent_routes_models
    from api.agent_chat import upstream as agent_upstream

    agent_upstream._MODELS_CACHE.clear()
    agent_routes_models._MODELS_INFLIGHT.clear()
    started = asyncio.Event()
    release = asyncio.Event()

    async def _slow_upstream(*args, **kwargs):
        started.set()
        await release.wait()
        return ([{"id": "m1", "name": "m1", "chat_compatible": True}], "https://def.test/v1/models")

    monkeypatch.setattr(
        agent_routes,
        "_get_default_ai_config_sync",
        lambda: {"is_configured": True, "base_url": "https://def.test/v1", "api_key": "dk", "model": "dm"},
    )
    monkeypatch.setattr(agent_routes, "_call_upstream_models_with_key_candidates", _slow_upstream)
    req = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(http_client=None)))

    async def _run():
        leader = asyncio.create_task(
            agent_routes.get_available_models(
                req, session={"username": "u", "role": "registered"},
                override_base_url=None, override_api_key=None, use_default_ai=True, refresh=False,
            )
        )
        await started.wait()
        waiter = asyncio.create_task(
            agent_routes.get_available_models(
                req, session={"username": "u", "role": "registered"},
                override_base_url=None, override_api_key=None, use_default_ai=True, refresh=False,
            )
        )
        await asyncio.sleep(0.02)
        leader.cancel()
        with pytest.raises(asyncio.CancelledError):
            await leader
        res = await asyncio.wait_for(waiter, timeout=2.0)
        assert "cancelled" in (res["data"].get("fallback_reason") or "").lower()

    asyncio.run(_run())


def test_v3763_online_mirror_guest_nickname_and_heartbeat_refresh(tmp_path: Path, monkeypatch):
    from api.auth import guest_token as gt_mod
    from api.auth import user as user_mod

    orig_path, orig_ready = _make_temp_auth_db(tmp_path)
    monkeypatch.setenv("GUEST_TOKEN_SECRET", "test-secret-v3763")
    try:
        uid = "guest_cccc000011112222"
        rec = user_mod._get_or_create_guest_username_sync(uid)
        user_mod._update_guest_display_name_sync(uid, rec["username"], "ExplorerGuest")
        tok = gt_mod.sign_guest_token(uid)
        assert tok
        now_iso = auth_db._iso(auth_db._utc_now())
        exp_iso = auth_db._iso(auth_db._utc_now() + timedelta(hours=2))
        with auth_db._db_connection() as conn:
            conn.execute(
                """
                INSERT INTO sessions (
                    token, token_sig, username, role, guest_uid, ip, user_agent,
                    requires_email_binding, created_at, expires_at, last_seen_at
                ) VALUES (?, ?, ?, 'guest', ?, '9.9.9.9', 'UA-Mirror', 0, ?, ?, ?)
                """,
                (tok, auth_session.compute_session_token_sig(tok), rec["username"], uid, now_iso, exp_iso, now_iso),
            )
            conn.commit()
        sig = auth_session.compute_session_token_sig(tok)
        fake_tracker = SimpleNamespace(
            snapshot_details=lambda: [
                {
                    "presence_id": f"g:{uid}",
                    "session_sigs": [sig],
                    "device_presence_ids": [],
                    "client_ids": ["c1"],
                    "session_count": 1,
                    "sse_connections": 0,
                    "last_seen_age_seconds": 1.0,
                }
            ]
        )
        monkeypatch.setattr(stats_mod, "get_online_tracker", lambda: fake_tracker)
        assert mirror_mod._refresh_admin_online_mirror_sync() == 1
        rows = mirror_mod._load_admin_online_mirror_sync()
        assert rows[0]["display_name"] == "ExplorerGuest"
        first_refreshed = rows[0]["refreshed_at"]
        # 超过最大跳写窗口后应刷新 refreshed_at / last_heartbeat_at
        mirror_mod._last_mirror_snapshot["last_write_mono"] -= mirror_mod._MIRROR_MAX_SKIP_SECONDS + 1.0
        assert mirror_mod._refresh_admin_online_mirror_sync() == 1
        rows2 = mirror_mod._load_admin_online_mirror_sync()
        assert rows2[0]["refreshed_at"] >= first_refreshed
    finally:
        _restore_auth_db(orig_path, orig_ready)


def test_v3763_db_closed_conn_recovers_immediately_and_scheduler_running_false(tmp_path: Path):
    orig_path, orig_ready = _make_temp_auth_db(tmp_path)
    try:
        with auth_db._db_connection() as conn:
            conn.execute("SELECT 1").fetchone()
            conn.close()
        # 1.5s 内仍须立刻检测 _closed 并自愈重建，不得返回已关闭连接
        with auth_db._db_connection() as conn2:
            assert conn2.execute("SELECT 1").fetchone()[0] == 1
    finally:
        _restore_auth_db(orig_path, orig_ready)

    async def _check_sched():
        handle = task_scheduler.start_task_cleanup_scheduler()
        assert handle.running is True
        handle.shutdown(wait=False)
        assert handle.running is False
        await handle.aclose()

    asyncio.run(_check_sched())


def test_v3763_tile_precheck_url_literal_hardened():
    from domains.tiles.infra.net_guard import SSRFBlockedError

    with pytest.raises(SSRFBlockedError):
        tile_engine._precheck_url_literal("https://tiles.example.com/1/0/0.png\tbad")
    with pytest.raises(SSRFBlockedError):
        tile_engine._precheck_url_literal("http://[::1/")
    norm, host = tile_engine._precheck_url_literal("HTTPS://Tiles.Example.COM./1/0/0.png#frag")
    assert host == "tiles.example.com"
    assert "#" not in norm
    assert norm.startswith("https://")
