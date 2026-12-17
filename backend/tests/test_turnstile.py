"""Turnstile 模式、失败边界与真实认证入口接线回归（不请求公网）。"""
import asyncio
import json
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi import HTTPException
from starlette.requests import Request

from api.auth import turnstile


@pytest.fixture
def config(monkeypatch):
    values = {"TURNSTILE_MODE": "enforce", "TURNSTILE_SECRET_KEY": "private-test-secret", "TURNSTILE_ALLOWED_HOSTNAMES": "example.com"}
    monkeypatch.setattr(turnstile, "get_str", lambda name, default="": str(values.get(name, default)))
    monkeypatch.setattr(turnstile, "get_bool", lambda name, default=False: values.get(name, default))
    return values


def run(token="one-time-token"):
    """用同步 pytest 包装协程，兼容仓库现行测试配置。"""
    return asyncio.run(turnstile.verify_turnstile(token, action="send_code"))


def test_off_does_not_contact_cloudflare(config, monkeypatch):
    config["TURNSTILE_MODE"] = "off"
    verify = AsyncMock()
    monkeypatch.setattr(turnstile, "_siteverify", verify)
    run("")
    verify.assert_not_called()


@pytest.mark.parametrize("result", [
    {"success": False},
    {"success": "true", "action": "send_code", "hostname": "example.com"},
    {"success": True, "action": "presence_verify", "hostname": "example.com"},
    {"success": True, "action": "send_code", "hostname": "example.com.attacker.test"},
])
def test_enforce_rejects_invalid_action_hostname_or_token(config, monkeypatch, result):
    monkeypatch.setattr(turnstile, "_siteverify", AsyncMock(return_value=result))
    with pytest.raises(HTTPException) as error:
        run()
    assert error.value.status_code == 400


def test_missing_token_is_rejected_without_network(config, monkeypatch):
    verify = AsyncMock()
    monkeypatch.setattr(turnstile, "_siteverify", verify)
    with pytest.raises(HTTPException):
        run("")
    verify.assert_not_called()


def test_valid_result_and_each_request_is_verified(config, monkeypatch):
    verify = AsyncMock(return_value={"success": True, "action": "send_code", "hostname": "EXAMPLE.COM."})
    monkeypatch.setattr(turnstile, "_siteverify", verify)
    run()
    run()
    assert verify.await_count == 2


@pytest.mark.parametrize("mode,closed,reject", [("log", True, False), ("enforce", False, False), ("enforce", True, True)])
def test_transport_failure_uses_explicit_policy(config, monkeypatch, mode, closed, reject, caplog):
    config.update(TURNSTILE_MODE=mode, TURNSTILE_FAIL_CLOSED=closed)
    monkeypatch.setattr(turnstile, "_siteverify", AsyncMock(side_effect=httpx.TimeoutException("private-test-secret one-time-token")))
    if reject:
        with pytest.raises(HTTPException) as error:
            run()
        assert error.value.status_code == 503
    else:
        run()
    assert "private-test-secret" not in caplog.text
    assert "one-time-token" not in caplog.text


def test_log_allows_invalid_and_missing_tokens_with_a_warning(config, monkeypatch, caplog):
    config["TURNSTILE_MODE"] = "log"
    monkeypatch.setattr(turnstile, "_siteverify", AsyncMock(return_value={"success": False}))
    run()
    run("")
    assert "invalid-token" in caplog.text and "missing-token" in caplog.text


@pytest.mark.parametrize("change", [{"TURNSTILE_MODE": "typo"}, {"TURNSTILE_SECRET_KEY": ""}])
def test_enforcement_misconfiguration_is_not_silently_disabled(config, change):
    config.update(change)
    with pytest.raises(HTTPException) as error:
        run()
    assert error.value.status_code == 503


def test_public_config_does_not_expose_secret(config, monkeypatch):
    from config import public
    monkeypatch.setattr(public, "get_str", lambda name, default="": str(config.get(name, default)))
    monkeypatch.setattr(public, "_has_l2_key", lambda _: False)
    result = public.build_public_config()
    assert result["turnstile"]["mode"] == "enforce"
    assert "private-test-secret" not in json.dumps(result)


def test_real_auth_routes_check_before_side_effects(monkeypatch):
    from api.auth import routes
    from api.auth.models import SendCodeRequest
    check = AsyncMock(side_effect=HTTPException(status_code=400, detail="challenge required"))
    monkeypatch.setattr(routes, "verify_turnstile", check)
    request = Request({"type": "http", "headers": [], "client": ("203.0.113.2", 42)})
    call = routes.send_verification_code(SendCodeRequest(email="tester@example.com", purpose="register", turnstile_token="token"), request)
    with pytest.raises(HTTPException) as error:
        asyncio.run(call)
    assert error.value.status_code == 400
    check.assert_awaited_once_with("token", action="send_code")


def test_password_login_does_not_request_turnstile(monkeypatch):
    """V3.7.39：邮箱/账号登录不再做 Turnstile；挑战只用于发码与僵尸验证。"""
    from api.auth import routes
    from api.auth.models import LoginRequest
    check = AsyncMock(side_effect=AssertionError("login must not request a challenge"))
    monkeypatch.setattr(routes, "verify_turnstile", check)
    monkeypatch.setattr(routes, "check_login_allowed", lambda *_: (True, 0, ""))
    monkeypatch.setattr(routes, "_get_user_by_email_sync", lambda _: None)
    request = Request({"type": "http", "headers": [], "client": ("203.0.113.2", 42)})
    with pytest.raises(HTTPException) as error:
        asyncio.run(routes.login_user(LoginRequest(email="nobody@example.com", password="irrelevant"), request))
    assert error.value.status_code == 401
    check.assert_not_awaited()


def test_register_route_relies_on_send_code_challenge_not_second_prompt(monkeypatch):
    """注册提交不再二次校验 register 令牌；人机校验在发码入口完成。"""
    from api.auth import routes
    from api.auth.models import RegisterRequest
    check = AsyncMock(side_effect=AssertionError("register must not request a second challenge"))
    monkeypatch.setattr(routes, "verify_turnstile", check)
    with pytest.raises(HTTPException) as error:
        asyncio.run(routes.register_user(RegisterRequest(display_name="", email="tester@example.com", email_code="123456", password="abcdef12")))
    assert error.value.status_code == 400
    check.assert_not_awaited()


def test_guest_login_does_not_request_turnstile(monkeypatch):
    from api.auth import routes
    from api.auth.models import LoginRequest
    check = AsyncMock(side_effect=AssertionError("guest must not request a challenge"))
    monkeypatch.setattr(routes, "verify_turnstile", check)
    monkeypatch.setattr(routes, "check_login_allowed", lambda *_: (True, 0, ""))
    monkeypatch.setattr(routes, "GUEST_PASSWORD", "guest-test-password")
    monkeypatch.setattr(routes, "_get_or_create_guest_username_sync", lambda _: {"username": "guest-test", "no": 1})
    response = AsyncMock(return_value={"status": "success", "role": "guest"})
    monkeypatch.setattr(routes, "_build_login_response", response)
    request = Request({"type": "http", "headers": [], "client": ("203.0.113.2", 42)})
    result = asyncio.run(routes.login_user(LoginRequest(username=routes.GUEST_USERNAME, password="guest-test-password"), request))
    assert result["role"] == "guest"
    check.assert_not_awaited()
    response.assert_awaited_once()
