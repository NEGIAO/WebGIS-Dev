"""邮箱头像自动解析（QQ 数字直链 + Gravatar 短超时探测 + 三态契约）回归测试。"""

from __future__ import annotations

import asyncio
import hashlib
import sqlite3
import sys
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx
import pytest
from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from api.auth import db as auth_db
from api.auth import oauth as auth_oauth
from api.auth import routes
from api.auth import schema as auth_schema
from api.auth import session as auth_session
from api.auth import user as auth_user
from api.auth.email_avatar import (
    GRAVATAR_CACHE_ERROR_TTL_SECONDS,
    GRAVATAR_CACHE_HIT_TTL_SECONDS,
    GRAVATAR_CACHE_MISS_TTL_SECONDS,
    build_gravatar_avatar_url,
    clear_gravatar_probe_cache,
    derive_email_avatar_url,
    is_github_avatar_url,
    is_gravatar_avatar_url,
    probe_gravatar_avatar_url,
    resolve_email_avatar_url_async,
)


@pytest.fixture(autouse=True)
def _reset_gravatar_cache():
    clear_gravatar_probe_cache()
    yield
    clear_gravatar_probe_cache()


@pytest.fixture()
def isolated_auth_db(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """为每个 DB/路由测试提供完全隔离的临时 SQLite 认证库。"""
    db_file = tmp_path / "test_auth.db"
    conn = sqlite3.connect(str(db_file), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    monkeypatch.setattr(auth_db, "AUTH_DB_PATH", db_file)
    monkeypatch.setattr(auth_schema, "AUTH_DB_PATH", db_file)
    auth_schema.init_auth_tables_sync(conn)
    conn.commit()

    @contextmanager
    def _fake_db_conn():
        yield conn

    monkeypatch.setattr(auth_user, "_db_connection", _fake_db_conn)
    monkeypatch.setattr(auth_session, "_db_connection", _fake_db_conn)
    monkeypatch.setattr(auth_oauth, "_db_connection", _fake_db_conn)
    yield conn
    conn.close()


# ─── 纯函数：derive_email_avatar_url / build_gravatar_avatar_url ───


@pytest.mark.parametrize(
    ("raw_email", "expected"),
    [
        ("347194337@qq.com", "https://q1.qlogo.cn/g?b=qq&nk=347194337&s=640"),
        (" 347194337@QQ.COM ", "https://q1.qlogo.cn/g?b=qq&nk=347194337&s=640"),
        ("10000@qq.com", "https://q1.qlogo.cn/g?b=qq&nk=10000&s=640"),
        ("12345678901@qq.com", "https://q1.qlogo.cn/g?b=qq&nk=12345678901&s=640"),
    ],
)
def test_derive_email_avatar_url_valid_qq(raw_email: str, expected: str) -> None:
    assert derive_email_avatar_url(raw_email) == expected


@pytest.mark.parametrize(
    "raw_email",
    [
        "",
        None,
        "012345@qq.com",
        "1234@qq.com",
        "123456789012@qq.com",
        "alice@qq.com",
        "347194337@vip.qq.com",
        "347194337@foxmail.com",
        "user@gmail.com",
        "not-an-email",
    ],
)
def test_derive_email_avatar_url_rejects_non_numeric_or_other_domains(raw_email) -> None:
    assert derive_email_avatar_url(raw_email) == ""


def test_build_gravatar_avatar_url_uses_sha256_and_d404() -> None:
    expected_digest = hashlib.sha256(b"alice@domain.cn").hexdigest()
    assert (
        build_gravatar_avatar_url("  Alice@Domain.CN  ")
        == f"https://www.gravatar.com/avatar/{expected_digest}?s=200&d=404"
    )
    assert build_gravatar_avatar_url("invalid") == ""


# ─── 异步探测：probe_gravatar_avatar_url / resolve_email_avatar_url_async ───


class _FakeAsyncClient:
    def __init__(self, *, response=None, error=None, calls=None) -> None:
        self._response = response
        self._error = error
        self._calls = calls if calls is not None else []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    async def head(self, url: str, headers=None):
        self._calls.append((url, headers))
        if self._error is not None:
            raise self._error
        return self._response


def test_resolve_qq_skips_http_probe() -> None:
    with patch("api.auth.email_avatar.httpx.AsyncClient") as client_cls:
        result = asyncio.run(resolve_email_avatar_url_async("347194337@qq.com"))
    assert result == "https://q1.qlogo.cn/g?b=qq&nk=347194337&s=640"
    client_cls.assert_not_called()


def test_probe_gravatar_skips_reserved_test_domain() -> None:
    with patch("api.auth.email_avatar.httpx.AsyncClient") as client_cls:
        result = asyncio.run(probe_gravatar_avatar_url("tester@example.com"))
    assert result == ""
    client_cls.assert_not_called()


def test_resolve_non_qq_adopts_gravatar_on_200_image() -> None:
    calls = []
    ok_resp = httpx.Response(200, headers={"content-type": "image/png"})
    with patch(
        "api.auth.email_avatar.httpx.AsyncClient",
        return_value=_FakeAsyncClient(response=ok_resp, calls=calls),
    ):
        result = asyncio.run(resolve_email_avatar_url_async("alice@real-domain.org"))
    expected = build_gravatar_avatar_url("alice@real-domain.org")
    assert result == expected
    assert len(calls) == 1
    assert calls[0][0] == expected


def test_resolve_non_qq_returns_empty_on_404_or_timeout() -> None:
    not_found_resp = httpx.Response(404, headers={"content-type": "text/plain"})
    with patch(
        "api.auth.email_avatar.httpx.AsyncClient",
        return_value=_FakeAsyncClient(response=not_found_resp),
    ):
        assert asyncio.run(resolve_email_avatar_url_async("alice@real-domain.org")) == ""

    clear_gravatar_probe_cache()
    with patch(
        "api.auth.email_avatar.httpx.AsyncClient",
        return_value=_FakeAsyncClient(error=httpx.ReadTimeout("timeout")),
    ):
        assert asyncio.run(resolve_email_avatar_url_async("alice@real-domain.org")) == ""


@pytest.mark.parametrize(
    ("raw_url", "expected"),
    [
        ("https://www.gravatar.com/avatar/abcd?s=200&d=404", True),
        ("https://secure.gravatar.com/avatar/abcd?s=200&d=404", True),
        ("https://gravatar.com/avatar/abcd", True),
        ("https://www.gravatar.com/profile/abcd", False),
        ("https://www.gravatar.com.evil.com/avatar/abcd", False),
        ("https://avatars.githubusercontent.com/u/1", False),
        ("", False),
    ],
)
def test_is_gravatar_avatar_url(raw_url: str, expected: bool) -> None:
    assert is_gravatar_avatar_url(raw_url) is expected


def test_gravatar_probe_cache_hit_miss_error_and_bypass(monkeypatch: pytest.MonkeyPatch) -> None:
    now = [1000.0]
    monkeypatch.setattr("api.auth.email_avatar.time.monotonic", lambda: now[0])

    calls = []
    ok_resp = httpx.Response(200, headers={"content-type": "image/png"})
    with patch(
        "api.auth.email_avatar.httpx.AsyncClient",
        return_value=_FakeAsyncClient(response=ok_resp, calls=calls),
    ):
        first = asyncio.run(probe_gravatar_avatar_url("hit@real-domain.org"))
        second = asyncio.run(probe_gravatar_avatar_url("hit@real-domain.org"))
        assert first == second == build_gravatar_avatar_url("hit@real-domain.org")
        assert len(calls) == 1

        # 显式刷新绕过缓存
        asyncio.run(probe_gravatar_avatar_url("hit@real-domain.org", use_cache=False))
        assert len(calls) == 2

        # 超过命中 TTL 后重新探测
        now[0] += GRAVATAR_CACHE_HIT_TTL_SECONDS + 1
        asyncio.run(probe_gravatar_avatar_url("hit@real-domain.org"))
        assert len(calls) == 3

    miss_calls = []
    miss_resp = httpx.Response(404, headers={"content-type": "text/plain"})
    with patch(
        "api.auth.email_avatar.httpx.AsyncClient",
        return_value=_FakeAsyncClient(response=miss_resp, calls=miss_calls),
    ):
        assert asyncio.run(probe_gravatar_avatar_url("miss@real-domain.org")) == ""
        assert asyncio.run(probe_gravatar_avatar_url("miss@real-domain.org")) == ""
        assert len(miss_calls) == 1
        now[0] += GRAVATAR_CACHE_MISS_TTL_SECONDS + 1
        assert asyncio.run(probe_gravatar_avatar_url("miss@real-domain.org")) == ""
        assert len(miss_calls) == 2

    err_calls = []
    with patch(
        "api.auth.email_avatar.httpx.AsyncClient",
        return_value=_FakeAsyncClient(error=httpx.ReadTimeout("timeout"), calls=err_calls),
    ):
        assert asyncio.run(probe_gravatar_avatar_url("err@real-domain.org")) == ""
        assert asyncio.run(probe_gravatar_avatar_url("err@real-domain.org")) == ""
        assert len(err_calls) == 1
        # 网络异常采用更短 TTL（5 分钟），故障恢复后能更快重试
        now[0] += GRAVATAR_CACHE_ERROR_TTL_SECONDS + 1
        assert asyncio.run(probe_gravatar_avatar_url("err@real-domain.org")) == ""
        assert len(err_calls) == 2


# ─── DB 与迁移三态契约 ───


def test_create_user_sync_auto_sets_qq_avatar_and_keeps_null_for_others(isolated_auth_db) -> None:
    assert (
        auth_user._create_user_sync(
            "qq_user",
            "abc12345",
            avatar_index=0,
            email="347194337@qq.com",
            email_verified=1,
            display_name="夜宿松林",
        )
        == "ok"
    )
    assert (
        auth_user._create_user_sync(
            "other_user",
            "abc12345",
            avatar_index=0,
            email="alice@example.com",
            email_verified=1,
            display_name="Alice",
        )
        == "ok"
    )

    qq_row = auth_user._get_user_sync("qq_user")
    other_row = auth_user._get_user_sync("other_user")
    assert qq_row is not None
    assert qq_row["avatar_url"] == "https://q1.qlogo.cn/g?b=qq&nk=347194337&s=640"
    assert other_row is not None
    # 必须是 NULL（None），不能是 ''（显式放弃态）
    assert other_row["avatar_url"] is None


def test_schema_backfill_upgrades_null_github_and_gravatar_qq_users_only(isolated_auth_db) -> None:
    conn = isolated_auth_db
    gravatar_url = build_gravatar_avatar_url("55667788@qq.com")
    conn.executemany(
        """
        INSERT INTO users (username, display_name, password_hash, role, avatar_index, avatar_url, email, email_verified, created_at)
        VALUES (?, ?, 'hash', 'registered', 0, ?, ?, 1, '2026-11-01T12:00:00+08:00')
        """,
        [
            ("u_null", "NULL QQ", None, "347194337@qq.com"),
            ("u_optout", "OptOut QQ", "", "12345678@qq.com"),
            ("u_github_qq", "GitHub QQ", "https://avatars.githubusercontent.com/u/1", "87654321@qq.com"),
            ("u_gravatar_qq", "Gravatar QQ", gravatar_url, "55667788@qq.com"),
            ("u_google_qq", "Google QQ", "https://lh3.googleusercontent.com/a/abc", "11223344@qq.com"),
            ("u_other", "Other", None, "alice@example.com"),
        ],
    )
    conn.commit()

    auth_schema.init_auth_tables_sync(conn)
    conn.commit()

    assert auth_user._get_user_sync("u_null")["avatar_url"] == "https://q1.qlogo.cn/g?b=qq&nk=347194337&s=640"
    assert auth_user._get_user_sync("u_optout")["avatar_url"] == ""
    assert auth_user._get_user_sync("u_github_qq")["avatar_url"] == "https://q1.qlogo.cn/g?b=qq&nk=87654321&s=640"
    assert auth_user._get_user_sync("u_gravatar_qq")["avatar_url"] == "https://q1.qlogo.cn/g?b=qq&nk=55667788&s=640"
    assert auth_user._get_user_sync("u_google_qq")["avatar_url"] == "https://lh3.googleusercontent.com/a/abc"
    assert auth_user._get_user_sync("u_other")["avatar_url"] is None


def test_oauth_enrich_and_gravatar_upgrade_priority(isolated_auth_db, monkeypatch: pytest.MonkeyPatch) -> None:
    gravatar_url = build_gravatar_avatar_url("dev@real-domain.org")
    # 1. Provider 有头像或 QQ 邮箱时跳过 Gravatar 探测
    with patch("api.auth.oauth.probe_gravatar_avatar_url", new_callable=AsyncMock) as probe_mock:
        p_with_avatar = {
            "provider": "github",
            "provider_user_id": "1",
            "email": "dev@real-domain.org",
            "email_verified": True,
            "avatar_url": "https://avatars.githubusercontent.com/u/1?v=4",
        }
        assert asyncio.run(auth_oauth.enrich_oauth_profile_avatar_async(p_with_avatar)) is p_with_avatar
        p_qq = {
            "provider": "github",
            "provider_user_id": "2",
            "email": "347194337@qq.com",
            "email_verified": True,
            "avatar_url": "",
        }
        assert asyncio.run(auth_oauth.enrich_oauth_profile_avatar_async(p_qq)) is p_qq
        probe_mock.assert_not_called()

    # 2. Provider 无头像且非 QQ → 写入瞬态 email_avatar_url，不污染 oauth_accounts.avatar_url
    with patch("api.auth.oauth.probe_gravatar_avatar_url", new=AsyncMock(return_value=gravatar_url)):
        p_empty = {
            "provider": "github",
            "provider_user_id": "gh-grav-1",
            "email": "dev@real-domain.org",
            "email_verified": True,
            "display_name": "Dev",
            "avatar_url": "",
        }
        enriched = asyncio.run(auth_oauth.enrich_oauth_profile_avatar_async(p_empty))
        assert enriched["avatar_url"] == ""
        assert enriched["email_avatar_url"] == gravatar_url
        created_user = auth_oauth.resolve_oauth_login_user_sync(enriched)
        assert created_user["avatar_url"] == gravatar_url
        assert auth_oauth.get_github_avatar_url_sync(created_user["id"]) == ""

    # 3. 之后用户通过 GitHub 登录带来真实 GitHub 头像 → Gravatar 自动升级为 GitHub 头像（GitHub > Gravatar）
    gh_with_avatar = {
        "provider": "github",
        "provider_user_id": "gh-grav-1",
        "email": "dev@real-domain.org",
        "email_verified": True,
        "display_name": "Dev",
        "avatar_url": "https://avatars.githubusercontent.com/u/777?v=4",
    }
    upgraded = auth_oauth.resolve_oauth_login_user_sync(gh_with_avatar)
    assert upgraded["avatar_url"] == "https://avatars.githubusercontent.com/u/777?v=4"

    # 4. _ensure_email_avatar_async 对已有 GitHub 头像不冗余探测 Gravatar，且 /me 禁探测
    with patch("api.auth.routes.probe_gravatar_avatar_url", new_callable=AsyncMock) as route_probe:
        updated_gh, _ = asyncio.run(routes._ensure_email_avatar_async(upgraded, allow_gravatar_probe=True))
        assert updated_gh["avatar_url"] == "https://avatars.githubusercontent.com/u/777?v=4"
        unset_user = {**upgraded, "avatar_url": None}
        updated_me, _ = asyncio.run(routes._ensure_email_avatar_async(unset_user, allow_gravatar_probe=False))
        assert updated_me["avatar_url"] is None
        route_probe.assert_not_called()

    # 5. 若用户显式同步得到 Gravatar 且已绑定 GitHub，/me 响应携带 GitHub 作为二级兜底
    auth_user._update_user_avatar_url_sync(upgraded["username"], gravatar_url)
    monkeypatch.setattr(routes, "get_user_quota_snapshot_sync", lambda *a, **k: {"limit": 1000, "used": 0, "remaining": 1000})
    monkeypatch.setattr(routes, "_get_user_preferences_sync", lambda *a, **k: {})
    me_res = asyncio.run(routes.get_current_user(session={"username": upgraded["username"], "role": "registered", "user_id": upgraded["id"]}))
    assert me_res["user"]["avatar_url"] == gravatar_url
    assert me_res["user"]["avatar_fallback_url"] == "https://avatars.githubusercontent.com/u/777?v=4"


@pytest.mark.parametrize(
    ("raw_url", "expected"),
    [
        ("https://avatars.githubusercontent.com/u/12345?v=4", True),
        ("https://avatars0.githubusercontent.com/u/12345?v=4", True),
        ("https://avatars.githubusercontent.com.evil.com/u/1.png", False),
        ("https://lh3.googleusercontent.com/a/avatar.png", False),
        ("https://huggingface.co/avatars/abc.svg", False),
        ("https://q1.qlogo.cn/g?b=qq&nk=347194337&s=640", False),
        ("javascript:alert(1)", False),
        ("", False),
        (None, False),
    ],
)
def test_is_github_avatar_url(raw_url, expected: bool) -> None:
    assert is_github_avatar_url(raw_url) is expected


def test_github_oauth_priority_and_random_fallback_index(isolated_auth_db, monkeypatch: pytest.MonkeyPatch) -> None:
    rand_calls = []

    def _fake_randbelow(n: int) -> int:
        rand_calls.append(n)
        return 7

    monkeypatch.setattr(auth_oauth.secrets, "randbelow", _fake_randbelow)

    # 1. GitHub + 纯数字 QQ 邮箱 → 主头像用 QQ，oauth_accounts 保留 GitHub，avatar_index 随机 0..11
    gh_qq_profile = {
        "provider": "github",
        "provider_user_id": "gh-qq-1",
        "email": "347194337@qq.com",
        "email_verified": True,
        "display_name": "GHQQ",
        "avatar_url": "https://avatars.githubusercontent.com/u/100?v=4",
    }
    qq_user = auth_oauth.resolve_oauth_login_user_sync(gh_qq_profile)
    assert qq_user["avatar_url"] == "https://q1.qlogo.cn/g?b=qq&nk=347194337&s=640"
    assert qq_user["avatar_index"] == 7
    assert rand_calls[-1] == 12
    assert auth_oauth.get_github_avatar_url_sync(qq_user["id"]) == "https://avatars.githubusercontent.com/u/100?v=4"

    # /me 返回主头像为 QQ，二级兜底为 GitHub
    monkeypatch.setattr(routes, "get_user_quota_snapshot_sync", lambda *a, **k: {"limit": 1000, "used": 0, "remaining": 1000})
    monkeypatch.setattr(routes, "_get_user_preferences_sync", lambda *a, **k: {})
    me_res = asyncio.run(routes.get_current_user(session={"username": qq_user["username"], "role": "registered", "user_id": qq_user["id"]}))
    assert me_res["user"]["avatar_url"] == "https://q1.qlogo.cn/g?b=qq&nk=347194337&s=640"
    assert me_res["user"]["avatar_fallback_url"] == "https://avatars.githubusercontent.com/u/100?v=4"
    assert me_res["user"]["avatar_index"] == 7

    # 2. GitHub + 非 QQ 邮箱 → 保留 GitHub 头像，avatar_index 随机 0..11
    gh_non_qq = {
        "provider": "github",
        "provider_user_id": "gh-gmail-2",
        "email": "alice@gmail.com",
        "email_verified": True,
        "display_name": "GHGmail",
        "avatar_url": "https://avatars.githubusercontent.com/u/200?v=4",
    }
    non_qq_user = auth_oauth.resolve_oauth_login_user_sync(gh_non_qq)
    assert non_qq_user["avatar_url"] == "https://avatars.githubusercontent.com/u/200?v=4"
    assert non_qq_user["avatar_index"] == 7

    # 3. GitHub + 非 QQ 邮箱 + 无 GitHub 头像 → avatar_url 为 None，靠随机预设头像兜底
    gh_no_avatar = {
        "provider": "github",
        "provider_user_id": "gh-empty-3",
        "email": "bob@gmail.com",
        "email_verified": True,
        "display_name": "GHEmpty",
        "avatar_url": "",
    }
    empty_user = auth_oauth.resolve_oauth_login_user_sync(gh_no_avatar)
    assert empty_user["avatar_url"] is None
    assert empty_user["avatar_index"] == 7

    # 4. Google + 纯数字 QQ 邮箱 + 有 Google 头像 → 仍保留 Google 头像（仅降低 GitHub 优先级）
    google_qq = {
        "provider": "google",
        "provider_user_id": "g-qq-4",
        "email": "22334455@qq.com",
        "email_verified": True,
        "display_name": "GoogleQQ",
        "avatar_url": "https://lh3.googleusercontent.com/a/photo.png",
    }
    google_user = auth_oauth.resolve_oauth_login_user_sync(google_qq)
    assert google_user["avatar_url"] == "https://lh3.googleusercontent.com/a/photo.png"


def test_github_relogin_upgrades_existing_github_avatar_but_respects_optout(isolated_auth_db) -> None:
    conn = isolated_auth_db
    gh_profile = {
        "provider": "github",
        "provider_user_id": "gh-legacy-1",
        "email": "99887766@qq.com",
        "email_verified": True,
        "display_name": "LegacyGH",
        "avatar_url": "https://avatars.githubusercontent.com/u/999?v=4",
    }
    conn.execute(
        """
        INSERT INTO users (username, display_name, password_hash, role, avatar_index, avatar_url, email, email_verified, created_at)
        VALUES ('u_legacy_gh', 'LegacyGH', 'oauth-disabled:github:gh-legacy-1', 'registered', 3, ?, '99887766@qq.com', 1, '2026-11-01T12:00:00+08:00')
        """,
        ("https://avatars.githubusercontent.com/u/999?v=4",),
    )
    user_id = int(auth_user._get_user_sync("u_legacy_gh")["id"])
    conn.execute(
        """
        INSERT INTO oauth_accounts (user_id, provider, provider_user_id, email, email_verified, display_name, avatar_url, created_at, updated_at)
        VALUES (?, 'github', 'gh-legacy-1', '99887766@qq.com', 1, 'LegacyGH', ?, '2026-11-01T12:00:00+08:00', '2026-11-01T12:00:00+08:00')
        """,
        (user_id, "https://avatars.githubusercontent.com/u/999?v=4"),
    )
    conn.commit()

    # 存量 GitHub 头像重登后自动升级为 QQ 头像
    upgraded = auth_oauth.resolve_oauth_login_user_sync(gh_profile)
    assert upgraded["avatar_url"] == "https://q1.qlogo.cn/g?b=qq&nk=99887766&s=640"
    assert auth_oauth.get_github_avatar_url_sync(user_id) == "https://avatars.githubusercontent.com/u/999?v=4"

    # 用户改选预设头像（avatar_url = ''）后，再通过 GitHub 登录也不会被覆盖
    auth_session._update_user_avatar_index_sync("u_legacy_gh", 5)
    after_optout = auth_oauth.resolve_oauth_login_user_sync(gh_profile)
    assert after_optout["avatar_url"] == ""
    assert after_optout["avatar_index"] == 5

    # _public_user_payload 在显式放弃态下也不会输出 avatar_fallback_url
    optout_payload = routes._public_user_payload(
        username="u_legacy_gh",
        role="registered",
        user=after_optout,
        fallback_avatar_url="https://avatars.githubusercontent.com/u/999?v=4",
    )
    assert optout_payload["avatar_url"] == ""
    assert optout_payload["avatar_fallback_url"] == ""


def test_public_user_payload_upgrades_github_to_qq_with_fallback() -> None:
    payload = routes._public_user_payload(
        username="gh_user",
        role="registered",
        user={
            "id": 99,
            "username": "gh_user",
            "display_name": "GH",
            "role": "registered",
            "avatar_index": 4,
            "email": "347194337@qq.com",
            "email_verified": 1,
            "avatar_url": "https://avatars.githubusercontent.com/u/42?v=4",
        },
    )
    assert payload["avatar_url"] == "https://q1.qlogo.cn/g?b=qq&nk=347194337&s=640"
    assert payload["avatar_fallback_url"] == "https://avatars.githubusercontent.com/u/42?v=4"


def test_public_user_payload_respects_tristate() -> None:
    base_user = {
        "id": 62,
        "username": "user_b39df5",
        "display_name": "夜宿松林",
        "role": "registered",
        "avatar_index": 0,
        "email": "347194337@qq.com",
        "email_verified": 1,
    }
    payload_null = routes._public_user_payload(
        username="user_b39df5",
        role="registered",
        user={**base_user, "avatar_url": None},
    )
    assert payload_null["avatar_url"] == "https://q1.qlogo.cn/g?b=qq&nk=347194337&s=640"

    payload_optout = routes._public_user_payload(
        username="user_b39df5",
        role="registered",
        user={**base_user, "avatar_url": ""},
    )
    assert payload_optout["avatar_url"] == ""

    payload_existing = routes._public_user_payload(
        username="user_b39df5",
        role="registered",
        user={**base_user, "avatar_url": "https://example.org/custom.png"},
    )
    assert payload_existing["avatar_url"] == "https://example.org/custom.png"


def test_change_avatar_prevents_auto_overwrite_and_sync_restores(isolated_auth_db, monkeypatch: pytest.MonkeyPatch) -> None:
    auth_user._create_user_sync(
        "user_qq",
        "abc12345",
        avatar_index=0,
        email="347194337@qq.com",
        email_verified=1,
        display_name="夜宿松林",
    )
    # 1. 用户主动切换预设头像 → avatar_url 置为 ''
    assert auth_session._update_user_avatar_index_sync("user_qq", 3) is True
    assert auth_user._get_user_sync("user_qq")["avatar_url"] == ""

    # 2. 后续 /me 不会把 '' 覆盖回 QQ 头像
    monkeypatch.setattr(routes, "get_user_quota_snapshot_sync", lambda *a, **k: {"limit": 1000, "used": 0, "remaining": 1000})
    monkeypatch.setattr(routes, "_get_user_preferences_sync", lambda *a, **k: {})
    me_res = asyncio.run(routes.get_current_user(session={"username": "user_qq", "role": "registered"}))
    assert me_res["user"]["avatar_url"] == ""
    assert auth_user._get_user_sync("user_qq")["avatar_url"] == ""

    # 3. 显式调用 POST /api/auth/sync-email-avatar 可重新同步 QQ 头像
    sync_res = asyncio.run(routes.sync_email_avatar(session={"username": "user_qq", "role": "registered"}))
    assert sync_res["status"] == "success"
    assert sync_res["avatar_url"] == "https://q1.qlogo.cn/g?b=qq&nk=347194337&s=640"
    assert sync_res["user"]["avatar_url"] == "https://q1.qlogo.cn/g?b=qq&nk=347194337&s=640"
    assert auth_user._get_user_sync("user_qq")["avatar_url"] == "https://q1.qlogo.cn/g?b=qq&nk=347194337&s=640"


def test_sync_email_avatar_not_found_and_role_guards(isolated_auth_db, monkeypatch: pytest.MonkeyPatch) -> None:
    auth_user._create_user_sync(
        "user_plain",
        "abc12345",
        avatar_index=0,
        email="alice@example.com",
        email_verified=1,
        display_name="Alice",
    )
    monkeypatch.setattr(routes, "resolve_email_avatar_url_async", AsyncMock(return_value=""))

    res = asyncio.run(routes.sync_email_avatar(session={"username": "user_plain", "role": "registered"}))
    assert res["status"] == "not_found"
    assert res["avatar_url"] == ""

    with pytest.raises(HTTPException) as guest_exc:
        asyncio.run(routes.sync_email_avatar(session={"username": "guest_1", "role": "guest"}))
    assert guest_exc.value.status_code == 403

    with pytest.raises(HTTPException) as admin_exc:
        asyncio.run(routes.sync_email_avatar(session={"username": "admin", "role": "admin"}))
    assert admin_exc.value.status_code == 403
