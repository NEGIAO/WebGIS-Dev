"""旧版 username 登录分支接入登录节流的回归测试。

修复前：legacy 分支的 401 出口不调用 record_login_failure，成功出口不调用
clear_login_failures，攻击者可对未绑定邮箱的历史账号无限尝试密码。
"""

import asyncio
import sys
from pathlib import Path

import pytest
from fastapi import HTTPException
from starlette.requests import Request

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from api.auth import routes, throttle
from api.auth.models import LoginRequest


def _make_request(ip: str = "8.8.8.8") -> Request:
    headers = [
        (b"x-client-ip", ip.encode()),
        (b"user-agent", b"pytest"),
    ]
    return Request({"type": "http", "headers": headers, "client": ("10.0.0.1", 42)})


@pytest.fixture(autouse=True)
def _reset_throttle(monkeypatch):
    monkeypatch.setattr(throttle, "_buckets", {})
    monkeypatch.setattr(throttle, "ACCOUNT_MAX_FAILURES", 5)
    monkeypatch.setattr(throttle, "IP_MAX_FAILURES", 30)
    yield
    throttle._buckets.clear()


def test_repeated_legacy_login_failures_trigger_429(monkeypatch):
    monkeypatch.setattr(routes, "_get_user_sync", lambda username: None)
    payload = LoginRequest(username="legacyacct", password="wrong-password")

    for _ in range(5):
        with pytest.raises(HTTPException) as exc:
            asyncio.run(routes.login_user(payload, _make_request()))
        assert exc.value.status_code == 401

    with pytest.raises(HTTPException) as exc:
        asyncio.run(routes.login_user(payload, _make_request()))
    assert exc.value.status_code == 429
    assert exc.value.headers and exc.value.headers.get("Retry-After")


def test_legacy_login_success_clears_account_failures(monkeypatch):
    legacy_user = {
        "username": "legacyacct",
        "password_hash": "hashed",
        "avatar_index": 0,
        "email_verified": 0,
    }
    monkeypatch.setattr(routes, "_get_user_sync", lambda username: legacy_user)
    monkeypatch.setattr(routes, "_verify_password", lambda password, stored: True)
    monkeypatch.setattr(routes, "_is_verified_email_user", lambda user: False)

    async def _fake_login_response(**kwargs):
        return {"status": "success", "data": {"username": kwargs.get("username")}}

    monkeypatch.setattr(routes, "_build_login_response", _fake_login_response)

    throttle.record_login_failure("legacyacct", "8.8.8.8")
    assert "acct:legacyacct" in throttle._buckets

    result = asyncio.run(
        routes.login_user(LoginRequest(username="legacyacct", password="right-password"), _make_request())
    )
    assert result["status"] == "success"
    assert "acct:legacyacct" not in throttle._buckets
