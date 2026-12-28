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
    """除用户中心/管理后台/登出外，全站业务端点不得再强制 require_login(_readonly)。"""
    import app as app_module
    from api.auth import (
        require_api_access_or_guest_noconsume,
        require_api_access_or_guest_readonly,
        require_login,
        require_login_readonly,
    )
    from domains.tiles.download import download as download_module

    for route in app_module.app.routes:
        if not hasattr(route, "dependant"):
            continue
        dep_calls = {dep.call for dep in route.dependant.dependencies}
        assert require_login not in dep_calls, f"{route.path} 不应强制 require_login"
        assert require_login_readonly not in dep_calls, f"{route.path} 不应强制 require_login_readonly"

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
