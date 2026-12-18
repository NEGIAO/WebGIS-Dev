"""OAuth 绑定 ticket 与发起用户绑定校验（防跨账号绑定/接管）回归。

修复前：bind 回调签发的 ticket 只含第三方 profile，complete 阶段直接把该第三方账号
绑到「当前 session 用户」——攻击者可用自己的第三方账号拿到 ticket，再诱导受害者
（或任意登录用户）携带 ticket 完成绑定，从而用第三方登录接管受害者账号。
修复后：ticket 记录 state 中签名的 username，complete 时必须与当前 session 一致。
"""

import asyncio
import sys
from pathlib import Path
from unittest import mock

import pytest
from fastapi import HTTPException
from starlette.requests import Request

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from api.auth import routes
from api.auth.routes import OAuthTicketRequest

_PROFILE = {
    "provider": "github",
    "provider_user_id": "gh-123",
    "email": "attacker@example.com",
    "email_verified": True,
    "display_name": "Attacker",
    "avatar_url": "",
}


def _make_request() -> Request:
    return Request({"type": "http", "method": "GET", "path": "/api/auth/oauth/github/callback", "headers": []})


def test_bind_callback_ticket_carries_state_username(monkeypatch):
    created = []
    monkeypatch.setattr(
        routes, "parse_oauth_state", lambda state, provider: {"mode": "bind", "username": "alice"}
    )
    monkeypatch.setattr(routes, "fetch_oauth_profile", mock.AsyncMock(return_value=_PROFILE))
    monkeypatch.setattr(
        routes, "create_oauth_ticket", lambda kind, provider, payload: created.append((kind, provider, payload)) or "t1"
    )
    monkeypatch.setattr(routes, "build_frontend_redirect", lambda success, params: "https://front/#/callback")

    response = asyncio.run(routes.handle_oauth_callback("github", _make_request(), code="c", state="s"))

    assert response.status_code == 302
    assert created and created[0][0] == "bind" and created[0][1] == "github"
    assert created[0][2]["username"] == "alice"
    assert created[0][2]["profile"]["provider_user_id"] == "gh-123"


def test_bind_callback_without_username_does_not_issue_ticket(monkeypatch):
    redirects = []
    monkeypatch.setattr(routes, "parse_oauth_state", lambda state, provider: {"mode": "bind"})
    monkeypatch.setattr(routes, "fetch_oauth_profile", mock.AsyncMock(return_value=_PROFILE))
    monkeypatch.setattr(routes, "create_oauth_ticket", lambda *a, **k: pytest.fail("must not create ticket"))
    monkeypatch.setattr(
        routes, "build_frontend_redirect", lambda success, params: redirects.append((success, params)) or "https://front/#/err"
    )

    response = asyncio.run(routes.handle_oauth_callback("github", _make_request(), code="c", state="s"))

    assert response.status_code == 302
    assert redirects and redirects[0][0] is False
    assert "用户信息" in redirects[0][1]["message"]


def test_complete_bind_rejects_ticket_for_other_user(monkeypatch):
    bind_mock = mock.Mock()
    monkeypatch.setattr(routes, "_reject_binding_required", lambda session: None)
    monkeypatch.setattr(
        routes,
        "consume_oauth_ticket",
        lambda kind, provider, ticket: {"profile": _PROFILE, "username": "attacker"},
    )
    monkeypatch.setattr(routes, "bind_oauth_account_to_username_sync", bind_mock)

    session = {"username": "victim", "role": "registered"}
    with pytest.raises(HTTPException) as exc:
        asyncio.run(routes.complete_oauth_bind("github", OAuthTicketRequest(ticket="t" * 32), session))

    assert exc.value.status_code == 403
    bind_mock.assert_not_called()


def test_complete_bind_rejects_legacy_ticket_without_username(monkeypatch):
    bind_mock = mock.Mock()
    monkeypatch.setattr(routes, "_reject_binding_required", lambda session: None)
    monkeypatch.setattr(routes, "consume_oauth_ticket", lambda kind, provider, ticket: {"profile": _PROFILE})
    monkeypatch.setattr(routes, "bind_oauth_account_to_username_sync", bind_mock)

    session = {"username": "victim", "role": "registered"}
    with pytest.raises(HTTPException) as exc:
        asyncio.run(routes.complete_oauth_bind("github", OAuthTicketRequest(ticket="t" * 32), session))

    assert exc.value.status_code == 403
    bind_mock.assert_not_called()


def test_complete_bind_accepts_matching_user(monkeypatch):
    bind_calls = []
    monkeypatch.setattr(routes, "_reject_binding_required", lambda session: None)
    monkeypatch.setattr(
        routes,
        "consume_oauth_ticket",
        lambda kind, provider, ticket: {"profile": _PROFILE, "username": "alice"},
    )
    monkeypatch.setattr(
        routes,
        "bind_oauth_account_to_username_sync",
        lambda username, profile: bind_calls.append((username, profile)) or {},
    )
    monkeypatch.setattr(routes, "list_user_oauth_accounts_sync", lambda username: [{"provider": "github"}])

    session = {"username": "alice", "role": "registered"}
    result = asyncio.run(routes.complete_oauth_bind("github", OAuthTicketRequest(ticket="t" * 32), session))

    assert result["status"] == "success"
    assert result["accounts"] == [{"provider": "github"}]
    assert bind_calls and bind_calls[0][0] == "alice"
