"""发码 IP 原子窗口与真实路由接线回归，不访问公网或发送邮件。"""
import asyncio
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import HTTPException
from starlette.requests import Request

from api.auth import routes, throttle
from api.auth.models import SendCodeRequest


@pytest.fixture(autouse=True)
def reset_send_code_window(monkeypatch):
    """隔离全局短周期桶并固定阈值，避免依赖本机配置。"""
    monkeypatch.setattr(throttle, "SEND_CODE_MAX_REQUESTS", 5)
    monkeypatch.setattr(throttle, "SEND_CODE_WINDOW_SECONDS", 60)
    throttle._send_code_buckets.clear()
    yield
    throttle._send_code_buckets.clear()


def make_request(ip="114.114.114.114", prefix="1.2.3.4", reported="8.8.8.8", ua="test"):
    """模拟受控代理追加真实公网跳和内网末跳，链首和展示头可由调用方改变。"""
    headers = [
        (b"x-forwarded-for", f"{prefix}, {ip}, 10.16.1.43".encode()),
        (b"x-client-ip", reported.encode()),
        (b"user-agent", ua.encode()),
    ]
    return Request({"type": "http", "headers": headers, "client": ("10.16.1.43", 42)})


def test_five_requests_then_window_recovers_without_extending_rejected_attempts(monkeypatch):
    clock = [100.0]
    monkeypatch.setattr(throttle, "_now", lambda: clock[0])
    assert [throttle.try_acquire_send_code("8.8.8.8") for _ in range(5)] == [(True, 0)] * 5
    assert throttle.try_acquire_send_code("8.8.8.8") == (False, 60)
    clock[0] = 159.1
    assert throttle.try_acquire_send_code("8.8.8.8") == (False, 1)
    clock[0] = 160.0
    assert throttle.try_acquire_send_code("8.8.8.8") == (True, 0)


def test_different_ips_and_login_failure_buckets_are_independent(monkeypatch):
    monkeypatch.setattr(throttle, "_buckets", {})
    for _ in range(5):
        assert throttle.try_acquire_send_code("8.8.8.8")[0]
    assert not throttle.try_acquire_send_code("8.8.8.8")[0]
    assert throttle.try_acquire_send_code("8.8.4.4") == (True, 0)
    assert throttle.check_login_allowed("new-account", "8.8.8.8") == (True, 0, "")


def test_concurrent_requests_cannot_exceed_the_atomic_threshold():
    with ThreadPoolExecutor(max_workers=16) as executor:
        results = list(executor.map(lambda _: throttle.try_acquire_send_code("8.8.8.8"), range(64)))
    assert sum(allowed for allowed, _ in results) == 5


def test_empty_identity_ips_share_a_conservative_bucket():
    for value in ["", " ", "", " ", ""]:
        assert throttle.try_acquire_send_code(value)[0]
    assert not throttle.try_acquire_send_code("")[0]


def test_full_active_bucket_capacity_refuses_new_keys_until_expiry(monkeypatch):
    clock = [100.0]
    monkeypatch.setattr(throttle, "_now", lambda: clock[0])
    monkeypatch.setattr(throttle, "_MAX_TRACKED_BUCKETS", 2)
    assert throttle.try_acquire_send_code("8.8.8.8")[0]
    assert throttle.try_acquire_send_code("8.8.4.4")[0]
    assert throttle.try_acquire_send_code("1.1.1.1") == (False, 60)
    clock[0] = 160.0
    assert throttle.try_acquire_send_code("1.1.1.1") == (True, 0)
    assert len(throttle._send_code_buckets) == 1


def test_route_limits_one_ip_across_mailboxes_and_spoofed_client_headers(monkeypatch):
    challenge = AsyncMock(side_effect=HTTPException(status_code=503, detail="test challenge stop"))
    smtp = Mock(side_effect=AssertionError("must not inspect SMTP"))
    generate = Mock(side_effect=AssertionError("must not generate a code"))
    monkeypatch.setattr(routes, "verify_turnstile", challenge)
    monkeypatch.setattr(routes, "check_smtp_configured", smtp)
    monkeypatch.setattr(routes, "generate_code", generate)
    for index in range(6):
        request = make_request(prefix=f"1.2.3.{index + 1}", reported=f"8.8.8.{index + 1}", ua=f"UA-{index}")
        payload = SendCodeRequest(email=f"target{index}@example.com", purpose="register")
        with pytest.raises(HTTPException) as error:
            asyncio.run(routes.send_verification_code(payload, request))
        assert error.value.status_code == (503 if index < 5 else 429)
        if index == 5:
            assert int(error.value.headers["Retry-After"]) in range(1, 61)
    assert challenge.await_count == 5
    smtp.assert_not_called()
    generate.assert_not_called()
    with pytest.raises(HTTPException) as error:
        asyncio.run(routes.send_verification_code(
            SendCodeRequest(email="another@example.com", purpose="register"),
            make_request(ip="223.5.5.5"),
        ))
    assert error.value.status_code == 503
    assert challenge.await_count == 6


def test_route_keeps_existing_mailbox_limit_after_ip_guard(monkeypatch):
    challenge = AsyncMock()
    mailbox_limit = Mock(return_value={"allowed": False, "message": "mailbox throttled"})
    generate = Mock(side_effect=AssertionError("must not generate a code"))
    monkeypatch.setattr(routes, "verify_turnstile", challenge)
    monkeypatch.setattr(routes, "check_smtp_configured", lambda: True)
    monkeypatch.setattr(routes, "_check_email_taken_sync", lambda _: False)
    monkeypatch.setattr(routes, "rate_limit_check", mailbox_limit)
    monkeypatch.setattr(routes, "generate_code", generate)
    with pytest.raises(HTTPException) as error:
        asyncio.run(routes.send_verification_code(
            SendCodeRequest(email="tester@example.com", purpose="register"), make_request(),
        ))
    assert error.value.status_code == 429
    assert error.value.detail == "mailbox throttled"
    mailbox_limit.assert_called_once_with("tester@example.com")
    challenge.assert_awaited_once_with("", action="send_code")
    generate.assert_not_called()
