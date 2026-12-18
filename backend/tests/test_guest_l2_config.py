"""游客身份相关 L2 配置（DB 可覆盖）读取回归。

修复前：GUEST_TOKEN_TTL_HOURS / GUEST_ISSUE_RATE_PER_HOUR / GUEST_IDENTITY_RETENTION_DAYS
在 catalog 声明为 L2（管理员 DB 可调），但业务代码用 env-only 的 get_int 读取，
DB 覆盖永远不生效。修复后统一走 get_effective_int，且保留期后台任务每轮重读。
"""

import asyncio
import base64
import json
import sys
import time
from pathlib import Path
from unittest import mock

import pytest
from starlette.requests import Request

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from api.auth import guest_token, routes, user as auth_user


def _decode_exp(token: str) -> int:
    payload_part = token[len(guest_token.GUEST_TOKEN_PREFIX):].partition(".")[0]
    payload = base64.urlsafe_b64decode(payload_part + "=" * (-len(payload_part) % 4)).decode("utf-8")
    _uid, _sep, exp = payload.partition("|")
    return int(exp)


def _make_request() -> Request:
    headers = [(b"user-agent", b"pytest-ua")]
    return Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/api/auth/guest/session",
            "headers": headers,
            "query_string": b"",
            "client": ("8.8.8.8", 1234),
        }
    )


def test_sign_guest_token_reads_ttl_via_effective_config(monkeypatch):
    calls = []

    def _fake_effective(env_key, default=0, *, db_key="", minimum=None, maximum=None):
        calls.append((env_key, default, minimum, maximum))
        return 2

    monkeypatch.setattr(guest_token, "get_effective_int", _fake_effective)
    monkeypatch.setattr(guest_token, "_secret", lambda: "test-secret")

    token = guest_token.sign_guest_token("guest_abcdef1234567890")

    assert token
    assert calls == [("GUEST_TOKEN_TTL_HOURS", 4, 1, 4)]
    assert abs(_decode_exp(token) - (int(time.time()) + 2 * 3600)) <= 5


def test_create_guest_session_uses_effective_rate_limit_and_ttl(monkeypatch):
    effective_calls = []
    sign_calls = []

    def _fake_effective(env_key, default=0, *, db_key="", minimum=None, maximum=None):
        effective_calls.append((env_key, default, minimum, maximum))
        return 3 if env_key == "GUEST_ISSUE_RATE_PER_HOUR" else 2

    monkeypatch.setattr(routes, "get_effective_int", _fake_effective)
    monkeypatch.setattr(routes, "guest_token_issuance_enabled", lambda: True)
    monkeypatch.setattr(routes, "_extract_identity_ip", lambda _request: "8.8.8.8")
    monkeypatch.setattr(routes, "_extract_guest_token", lambda _request: "")
    monkeypatch.setattr(routes, "GUEST_ISSUE_LIMITER", mock.Mock(allow=mock.Mock(return_value=True)))
    monkeypatch.setattr(routes, "sign_guest_token", lambda uid, ttl: sign_calls.append((uid, ttl)) or "gt1_fake.token")
    monkeypatch.setattr(routes, "register_guest_session", lambda *args, **kwargs: True)
    monkeypatch.setattr(
        routes,
        "_get_or_create_guest_username_sync",
        lambda uid: {"username": uid, "no": 1},
    )
    monkeypatch.setattr("services.request_geo.resolve_ip_geo", mock.AsyncMock(return_value=None))

    response = asyncio.run(routes.create_guest_session(_make_request(), None))

    assert response.status_code == 200
    body = json.loads(response.body)
    assert body["expires_in_hours"] == 2
    assert sign_calls and sign_calls[0][1] == 2
    assert effective_calls == [
        ("GUEST_ISSUE_RATE_PER_HOUR", 6, 1, 1000),
        ("GUEST_TOKEN_TTL_HOURS", 4, 1, 4),
    ]


def test_create_guest_session_does_not_issue_token_when_persistence_fails(monkeypatch):
    """sessions 行落库失败时必须拒绝签发（503），否则 token 一使用即 401。"""
    from fastapi import HTTPException

    monkeypatch.setattr(routes, "guest_token_issuance_enabled", lambda: True)
    monkeypatch.setattr(routes, "_extract_identity_ip", lambda _request: "8.8.8.8")
    monkeypatch.setattr(routes, "_extract_guest_token", lambda _request: "")
    monkeypatch.setattr(routes, "GUEST_ISSUE_LIMITER", mock.Mock(allow=mock.Mock(return_value=True)))
    monkeypatch.setattr(routes, "sign_guest_token", lambda uid, ttl: "gt1_fake.token")
    monkeypatch.setattr(routes, "register_guest_session", lambda *args, **kwargs: False)

    with pytest.raises(HTTPException) as ctx:
        asyncio.run(routes.create_guest_session(_make_request(), None))

    exc = ctx.value
    assert exc.status_code == 503
    assert exc.detail["code"] == "AUTH_DB_UNAVAILABLE"


def test_retention_task_rereads_effective_config_each_round(monkeypatch):
    effective_calls = []
    purge_calls = []

    def _fake_effective(env_key, default=0, *, db_key="", minimum=None, maximum=None):
        effective_calls.append((env_key, default, minimum, maximum))
        return 5

    def _fake_purge(days):
        purge_calls.append(days)
        return 1

    monkeypatch.setattr(auth_user, "get_effective_int", _fake_effective)
    monkeypatch.setattr(auth_user, "_purge_stale_guest_identities_sync", _fake_purge)

    with mock.patch("api.auth.user.asyncio.sleep", side_effect=asyncio.CancelledError):
        with pytest.raises(asyncio.CancelledError):
            asyncio.run(auth_user.guest_identity_retention_task())

    # 默认口径以 catalog 权威值为准（GUEST_IDENTITY_RETENTION_DAYS=7）：
    # get_effective_int 不传显式默认时回落 0 而非 catalog，必须显式对齐 catalog。
    assert effective_calls == [("GUEST_IDENTITY_RETENTION_DAYS", 7, 1, 3650)]
    assert purge_calls == [5]


def test_retention_default_matches_catalog(monkeypatch):
    """代码兜底默认必须与 catalog 登记默认一致（防再次漂移）。

    覆盖两处：retention task 的 get_effective_int 显式默认值，与
    _purge_stale_guest_identities_sync 函数签名兜底值。
    """
    import inspect

    from config import get_meta

    catalog_default = get_meta("GUEST_IDENTITY_RETENTION_DAYS")["default"]
    # 函数签名兜底与 catalog 默认一致（在 monkeypatch 前读取真实函数签名）
    sig_default = inspect.signature(
        auth_user._purge_stale_guest_identities_sync
    ).parameters["retention_days"].default

    captured = {}

    def _fake_effective(env_key, default=0, *, db_key="", minimum=None, maximum=None):
        captured["default"] = default
        return 5

    monkeypatch.setattr(auth_user, "get_effective_int", _fake_effective)
    monkeypatch.setattr(auth_user, "_purge_stale_guest_identities_sync", lambda days: 0)

    with mock.patch("api.auth.user.asyncio.sleep", side_effect=asyncio.CancelledError):
        with pytest.raises(asyncio.CancelledError):
            asyncio.run(auth_user.guest_identity_retention_task())

    assert catalog_default == 7
    assert captured["default"] == catalog_default
    assert sig_default == catalog_default
