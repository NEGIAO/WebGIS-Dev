"""Backend auth and online-mirror P2 boundary tests (W5-A)."""
from __future__ import annotations

import asyncio

import pytest
from fastapi import HTTPException
from starlette.requests import Request

from api.auth import dependencies as auth_deps
from api.auth import guest_token
from api.realtime_stats import endpoints as rt_endpoints
from api.realtime_stats.tracker import OnlineUserTracker


def _make_request(path: str, headers: dict[str, str] | None = None) -> Request:
    raw_headers = [(k.lower().encode("latin-1"), v.encode("latin-1")) for k, v in (headers or {}).items()]
    scope = {
        "type": "http",
        "method": "POST",
        "path": path,
        "query_string": b"",
        "headers": raw_headers,
    }
    return Request(scope)


def test_require_admin_rejects_regular_and_guest_users(monkeypatch):
    for role in ("registered", "guest"):
        async def _fake_login(_req, r=role):
            return {"username": "tester", "role": r}

        monkeypatch.setattr(auth_deps, "require_login", _fake_login)
        with pytest.raises(HTTPException) as exc:
            asyncio.run(auth_deps.require_admin(_make_request("/api/admin/overview")))
        assert exc.value.status_code == 403


def test_verify_guest_token_rejects_forged_signature_fail_closed():
    assert guest_token.verify_guest_token_active("gt1_invalid.forged_sig") is None
    assert guest_token.verify_guest_token_active("") is None


def test_statistics_heartbeat_rejects_revoked_session_signature(monkeypatch):
    """在线镜像 P2：已吊销/过期 session_sig 不得借心跳重新写回在线 tracker。"""
    import api.realtime_stats as rt_pkg

    tracker = OnlineUserTracker()
    monkeypatch.setattr(rt_pkg, "_online_tracker", tracker)
    monkeypatch.setattr(
        "api.auth.session.is_session_signature_active_sync",
        lambda _sig: False,
    )

    req = _make_request(
        "/api/statistics/heartbeat",
        headers={
            "Authorization": "Bearer revoked_token_value",
            "X-Presence-Client-Id": "tab_revoked_01",
        },
    )
    with pytest.raises(HTTPException) as exc:
        asyncio.run(
            rt_endpoints.statistics_heartbeat(
                req,
                session={"username": "alice", "role": "registered", "token": "revoked_token_value"},
            )
        )
    assert exc.value.status_code == 401
    assert tracker.get_online_count() == 0


def test_no_business_routes_require_login_outside_user_center():
    """全站无强制 require_login / require_api_access；require_account 仅限 6 个纯凭据端点。"""
    import app as app_module
    from api.auth import (
        require_account,
        require_api_access,
        require_api_access_or_guest_noconsume,
        require_api_access_or_guest_readonly,
        require_login,
        require_login_readonly,
    )
    from domains.tiles.download import download as download_module

    allowed_require_account = {
        ("POST", "/api/auth/change-password"),
        ("POST", "/api/auth/bind-email"),
        ("POST", "/api/auth/sync-email-avatar"),
        ("GET", "/api/auth/oauth/{provider}/bind/start"),
        ("POST", "/api/auth/oauth/{provider}/bind/complete"),
        ("DELETE", "/api/auth/oauth/{provider}/bind"),
    }
    found_require_account: set[tuple[str, str]] = set()
    guest_accessible_personalization = {
        ("POST", "/api/agent/user-config"),
        ("PATCH", "/api/agent/user/preference"),
        ("POST", "/api/auth/preferences"),
        ("POST", "/api/auth/change-avatar"),
        ("POST", "/api/auth/change-display-name"),
    }
    found_personalization: dict[tuple[str, str], set] = {}

    for route in app_module._iter_registered_routes(app_module.app.routes):
        if not hasattr(route, "dependant"):
            continue
        dep_calls = {dep.call for dep in route.dependant.dependencies}
        assert require_login not in dep_calls, f"{route.path} 不应强制 require_login"
        assert require_login_readonly not in dep_calls, f"{route.path} 不应强制 require_login_readonly"
        assert require_api_access not in dep_calls, f"{route.path} 不应强制 require_api_access"
        for method in (route.methods or ()):
            key = (method, route.path)
            if require_account in dep_calls:
                found_require_account.add(key)
            if key in guest_accessible_personalization:
                found_personalization[key] = dep_calls

    assert found_require_account == allowed_require_account
    assert set(found_personalization.keys()) == guest_accessible_personalization
    for key, dep_calls in found_personalization.items():
        assert require_api_access_or_guest_noconsume in dep_calls, (
            f"{key} 应使用 require_api_access_or_guest_noconsume"
        )

    expected_download_deps = {
        ("POST", "/api/download/tasks"): require_api_access_or_guest_noconsume,
        ("GET", "/api/download/estimate-tiles"): require_api_access_or_guest_noconsume,
        ("GET", "/api/download/tasks/{task_id}"): require_api_access_or_guest_readonly,
        ("POST", "/api/download/tasks/{task_id}/cancel"): require_api_access_or_guest_noconsume,
        ("GET", "/api/download/tasks"): require_api_access_or_guest_readonly,
    }
    found = {}
    for route in download_module.router.routes:
        if not hasattr(route, "dependant"):
            continue
        for method in (route.methods or ()):
            key = (method, route.path)
            if key in expected_download_deps:
                found[key] = {dep.call for dep in route.dependant.dependencies}
    assert set(found.keys()) == set(expected_download_deps.keys())
    for key, expected_dep in expected_download_deps.items():
        assert expected_dep in found[key], f"{key} 应使用 {expected_dep.__name__}"


def test_guest_personalization_and_agent_config_end_to_end(tmp_path, monkeypatch):
    """游客可保存/读取 Agent 配置、模型偏好、用户偏好、头像、昵称，并在会话回填与过期清理时保持一致。"""
    import sqlite3
    from datetime import timedelta

    from api.agent_chat import db as agent_db
    from api.agent_chat import routes as agent_routes
    from api.agent_chat import routes_config as agent_routes_config
    from api.agent_chat import routes_models as agent_routes_models
    from api.agent_chat.schemas import AgentUserConfigUpdateRequest
    from api.auth import db as auth_db
    from api.auth import guest_token as gt_mod
    from api.auth import models as auth_models
    from api.auth import routes as auth_routes
    from api.auth import schema as auth_schema
    from api.auth import session as auth_session
    from api.auth import user as auth_user
    from api.auth.guest_token import sign_guest_token

    db_file = tmp_path / "guest_e2e.sqlite3"

    def _connect():
        conn = sqlite3.connect(str(db_file), check_same_thread=False)
        conn.row_factory = sqlite3.Row
        return conn

    with _connect() as conn:
        auth_schema.init_auth_tables_sync(conn)
        conn.commit()

    monkeypatch.setattr(auth_db, "_db_connection", _connect)
    monkeypatch.setattr(auth_db, "get_auth_db_connection", _connect)
    monkeypatch.setattr(auth_user, "_db_connection", _connect)
    monkeypatch.setattr(auth_session, "_db_connection", _connect)
    monkeypatch.setattr(agent_db, "_db_connection", _connect)
    monkeypatch.setattr(agent_routes_models, "_db_connection", _connect)
    monkeypatch.setattr(agent_db, "_ensure_agent_chat_tables_ready_gen", -1)
    monkeypatch.setattr(agent_db, "_SYSTEM_CONFIG_CACHE", {})

    import api.auth.preferences as auth_prefs
    monkeypatch.setattr(auth_prefs, "_db_connection", _connect)

    # 1. 创建游客身份并签发 session
    guest_uid = "guest_e2e_01234567"
    rec = auth_user._get_or_create_guest_username_sync(guest_uid)
    username = rec["username"]
    assert username.startswith("guest_")
    session = {"username": username, "role": "guest", "guest_uid": guest_uid, "guest_no": rec["no"]}

    # 2. 保存与读取 Agent 个人配置（含个人 Key 与模型参数）
    monkeypatch.setattr(
        agent_routes_config,
        "_validate_override_base_url_async",
        lambda url, **kw: asyncio.sleep(0, result=url),
    )
    save_cfg = asyncio.run(
        agent_routes.update_agent_user_config(
            payload=AgentUserConfigUpdateRequest(
                api_key="sk-guest-test",
                base_url="https://example.com/v1",
                model="guest-model",
                temperature=0.3,
                system_prompt="guest prompt",
            ),
            session=session,
        )
    )
    assert save_cfg["status"] == "success"
    read_cfg = asyncio.run(agent_routes.get_agent_user_config(session=session))
    assert read_cfg["data"]["personal"]["model"] == "guest-model"
    assert read_cfg["data"]["personal"]["system_prompt"] == "guest prompt"
    assert read_cfg["data"]["personal"]["temperature"] == 0.3
    assert read_cfg["data"]["has_personal_key"] is True

    # 3. 保存模型偏好与用户偏好
    pref_patch = asyncio.run(
        agent_routes.update_user_model_preference(
            payload=agent_routes.UpdateUserModelPreferenceRequest(preferred_model="guest-model"),
            session=session,
        )
    )
    assert pref_patch["data"]["preferred_model"] == "guest-model"
    pref_update = asyncio.run(
        auth_routes.update_user_preferences(
            payload=auth_models.UpdatePreferencesRequest(
                default_basemap="tdt",
                language="en-US",
                unit_system="imperial",
            ),
            session=session,
        )
    )
    assert pref_update["preferences"]["unit_system"] == "imperial"
    assert pref_update["preferences"]["language"] == "en-US"
    assert pref_update["preferences"]["preferred_agent_model"] == "guest-model"

    # 4. 修改头像与昵称并验证 session 回填
    avatar_res = asyncio.run(
        auth_routes.change_avatar(
            payload=auth_models.ChangeAvatarRequest(new_avatar_index=5),
            session=session,
        )
    )
    assert avatar_res["avatar_index"] == 5
    assert avatar_res["user"]["avatar_index"] == 5
    assert avatar_res["user"]["user_id"] == 0

    name_res = asyncio.run(
        auth_routes.change_display_name(
            payload=auth_models.ChangeDisplayNameRequest(display_name="旅人甲"),
            session=session,
        )
    )
    assert name_res["user"]["display_name"] == "旅人甲"
    assert name_res["user"]["avatar_index"] == 5
    assert name_res["user"]["user_id"] == 0

    # 5. X-Guest-Token 可通过 require_login_for_logout 且 _get_session_sync 回填昵称和头像
    monkeypatch.setattr(gt_mod, "_secret", lambda: "test-secret-key-for-guest-logout-123456")
    gt = sign_guest_token(guest_uid, 4)
    assert gt
    assert gt_mod.register_guest_session(gt, guest_uid, "127.0.0.1", "pytest", "", None, username) is True

    hydrated = auth_session._get_session_sync(gt, False, False)
    assert hydrated is not None
    assert hydrated["display_name"] == "旅人甲"
    assert hydrated["avatar_index"] == 5
    assert hydrated["guest_no"] == rec["no"]

    req_logout = _make_request("/api/auth/logout", headers={"X-Guest-Token": gt})
    logout_session = asyncio.run(auth_deps.require_login_for_logout(req_logout))
    assert logout_session["role"] == "guest"
    assert logout_session["guest_uid"] == guest_uid

    # 6. 超期游客清理级联删除 user_preferences 与 agent_user_config
    old_iso = auth_db._iso(auth_db._utc_now() - timedelta(days=30))
    with _connect() as conn:
        conn.execute(
            "UPDATE guest_identity_records SET last_seen_at = ? WHERE guest_uid = ?",
            (old_iso, guest_uid),
        )
        conn.commit()
    deleted = auth_user._purge_stale_guest_identities_sync(retention_days=7)
    assert deleted == 1
    with _connect() as conn:
        assert conn.execute("SELECT 1 FROM user_preferences WHERE username = ?", (username,)).fetchone() is None
        assert conn.execute("SELECT 1 FROM agent_user_config WHERE username = ?", (username,)).fetchone() is None
