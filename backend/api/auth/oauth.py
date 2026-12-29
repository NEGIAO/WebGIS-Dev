"""
Google/GitHub/Hugging Face OAuth 登录、自动注册与账号绑定服务。

本模块只在后端保存 provider 配置与签名 state，不向前端暴露 client secret。
OAuth access token 仅用于换取 profile，不写入数据库。
"""

import asyncio
import base64
import hashlib
import hmac
import json
import logging
import secrets
from typing import Any, Dict, Optional
from urllib.parse import urlencode

import httpx
from fastapi import HTTPException, status

from config import get_int, get_settings, get_str

from .constants import (
    ADMIN_USERNAME,
    GUEST_USERNAME,
    MAX_AVATAR_INDEX,
    OAUTH_PASSWORD_MARKER_PREFIX,
    OAUTH_STATE_TTL_SECONDS,
    OAUTH_TICKET_TTL_SECONDS,
    RESERVED_USERNAMES,
    ROLE_REGISTERED,
    SUPPORTED_OAUTH_PROVIDERS as AUTH_SUPPORTED_OAUTH_PROVIDERS,
    _normalize_avatar_url,
    _normalize_display_name,
    normalize_role,
)
from .db import _db_connection, _iso, _utc_now
from .email_avatar import (
    derive_email_avatar_url,
    is_github_avatar_url,
    is_gravatar_avatar_url,
    probe_gravatar_avatar_url,
)
from .session import _get_user_by_email_sync
from .user import _generate_account_username_sync, _get_user_by_id_sync

logger = logging.getLogger(__name__)

SUPPORTED_OAUTH_PROVIDERS = set(AUTH_SUPPORTED_OAUTH_PROVIDERS)


OAuthProfile = Dict[str, Any]


def _urlsafe_b64encode(raw: bytes) -> str:
    """将二进制内容编码为无 padding 的 URL-safe Base64 字符串。"""
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _urlsafe_b64decode(raw: str) -> bytes:
    """解码无 padding 的 URL-safe Base64 字符串。"""
    padding = "=" * (-len(raw) % 4)
    return base64.urlsafe_b64decode((raw + padding).encode("ascii"))


def _get_state_secret() -> str:
    """读取 OAuth state 签名密钥；生产环境必须显式配置（L3 HF Secrets）。"""
    secret = get_settings().get_oauth_state_secret()
    if secret:
        return secret
    raise HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail="OAuth state secret 未配置，请在 HF Secrets 设置 OAUTH_STATE_SECRET",
    )


def _sign_payload(payload_text: str) -> str:
    """使用 HMAC-SHA256 给 state payload 签名。"""
    # codeql[py/weak-sensitive-data-hashing] HMAC-SHA256 签名短期 OAuth state 令牌，非用户口令哈希
    digest = hmac.new(
        _get_state_secret().encode("utf-8"),
        payload_text.encode("utf-8"),
        hashlib.sha256,
    ).digest()
    return _urlsafe_b64encode(digest)


def _ensure_supported_provider(provider: str) -> str:
    """校验并规范化 provider 名称。"""
    normalized = str(provider or "").strip().lower()
    if normalized not in SUPPORTED_OAUTH_PROVIDERS:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="不支持的第三方登录提供商")
    return normalized


def _oauth_config(provider: str) -> Dict[str, str]:
    """返回 OAuth provider 配置，缺失必要 L3 配置时抛出可读错误。

    redirect_uri 由 BACKEND_PUBLIC_URL 推导（可被 *_OAUTH_REDIRECT_URI 覆盖），
    不再要求单独配置。
    """
    provider = _ensure_supported_provider(provider)
    settings = get_settings()
    client_id = settings.get_oauth_client_id(provider)
    client_secret = settings.get_oauth_client_secret(provider)
    redirect_uri = settings.get_oauth_redirect_uri(provider)

    if provider == "google":
        auth_url = get_str("GOOGLE_OAUTH_AUTH_URL")
        token_url = get_str("GOOGLE_OAUTH_TOKEN_URL")
        profile_url = get_str("GOOGLE_OAUTH_PROFILE_URL")
        scope = "openid email profile"
    elif provider == "huggingface":
        auth_url = get_str("HUGGINGFACE_OAUTH_AUTH_URL")
        token_url = get_str("HUGGINGFACE_OAUTH_TOKEN_URL")
        profile_url = get_str("HUGGINGFACE_OAUTH_PROFILE_URL")
        scope = "openid profile email"
    else:
        auth_url = get_str("GITHUB_OAUTH_AUTH_URL")
        token_url = get_str("GITHUB_OAUTH_TOKEN_URL")
        profile_url = get_str("GITHUB_OAUTH_PROFILE_URL")
        scope = "read:user user:email"

    missing = [name for name, value in {
        f"{provider.upper()}_OAUTH_CLIENT_ID": client_id,
        f"{provider.upper()}_OAUTH_CLIENT_SECRET": client_secret,
    }.items() if not value]
    if missing:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"{provider} OAuth 未配置：HF Secrets 缺少 {', '.join(missing)}",
        )

    return {
        "provider": provider,
        "client_id": client_id,
        "client_secret": client_secret,
        "redirect_uri": redirect_uri,
        "auth_url": auth_url,
        "token_url": token_url,
        "profile_url": profile_url,
        "scope": scope,
    }



def create_oauth_state(provider: str, mode: str = "login", username: str = "") -> str:
    """
    创建带签名的 OAuth state。

    参数：
    - provider: google/github
    - mode: login 或 bind
    - username: 绑定模式下的当前本地用户名

    返回：
    - 可直接传给第三方授权 URL 的 state 字符串。
    """
    provider = _ensure_supported_provider(provider)
    normalized_mode = "bind" if str(mode or "").strip().lower() == "bind" else "login"
    now_ts = int(_utc_now().timestamp())
    payload = {
        "provider": provider,
        "mode": normalized_mode,
        "username": str(username or "").strip() if normalized_mode == "bind" else "",
        "nonce": secrets.token_urlsafe(18),
        "iat": now_ts,
        "exp": now_ts + OAUTH_STATE_TTL_SECONDS,
    }
    payload_text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    encoded_payload = _urlsafe_b64encode(payload_text.encode("utf-8"))
    return f"{encoded_payload}.{_sign_payload(encoded_payload)}"


def parse_oauth_state(state: str, expected_provider: str) -> Dict[str, Any]:
    """校验 OAuth state 签名、provider 与过期时间并返回 payload。"""
    expected_provider = _ensure_supported_provider(expected_provider)
    try:
        encoded_payload, signature = str(state or "").split(".", 1)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="OAuth state 无效") from exc

    expected_signature = _sign_payload(encoded_payload)
    if not hmac.compare_digest(signature, expected_signature):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="OAuth state 校验失败")

    try:
        payload = json.loads(_urlsafe_b64decode(encoded_payload).decode("utf-8"))
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="OAuth state 解析失败") from exc

    if str(payload.get("provider") or "") != expected_provider:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="OAuth provider 不匹配")
    if int(payload.get("exp") or 0) < int(_utc_now().timestamp()):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="OAuth state 已过期，请重新发起登录")
    return payload


def build_authorization_url(provider: str, *, mode: str = "login", username: str = "") -> str:
    """构建第三方 OAuth 授权 URL。"""
    config = _oauth_config(provider)
    state = create_oauth_state(provider, mode=mode, username=username)
    params = {
        "client_id": config["client_id"],
        "redirect_uri": config["redirect_uri"],
        "response_type": "code",
        "scope": config["scope"],
        "state": state,
    }
    if provider == "google":
        params.update({"access_type": "online", "prompt": "select_account"})
    return f"{config['auth_url']}?{urlencode(params)}"



def _get_oauth_account_sync(provider: str, provider_user_id: str) -> Optional[Dict[str, Any]]:
    """按 provider 身份查找已绑定的 OAuth 账号。"""
    with _db_connection() as conn:
        row = conn.execute(
            """
            SELECT id, user_id, provider, provider_user_id, email, email_verified, display_name, avatar_url, created_at, updated_at
            FROM oauth_accounts
            WHERE provider = ? AND provider_user_id = ?
            """,
            (provider, provider_user_id),
        ).fetchone()
        return dict(row) if row else None


def list_user_oauth_accounts_sync(username: str) -> list[Dict[str, Any]]:
    """列出当前本地用户已绑定的第三方账号（不含任何 token）。"""
    user = _get_user_by_username_sync(username)
    if not user:
        return []
    with _db_connection() as conn:
        rows = conn.execute(
            """
            SELECT provider, provider_user_id, email, email_verified, display_name, avatar_url, created_at, updated_at
            FROM oauth_accounts
            WHERE user_id = ?
            ORDER BY provider ASC
            """,
            (int(user.get("id") or 0),),
        ).fetchall()
        return [dict(row) for row in rows]


def _is_oauth_bindable_user(user: Dict[str, Any]) -> bool:
    """判断本地用户是否允许自动/手动绑定第三方账号。"""
    username = str(user.get("username") or "").strip()
    lowered_username = username.lower()
    role = normalize_role(str(user.get("role") or ""), username)
    reserved = {ADMIN_USERNAME, GUEST_USERNAME, "guest", "user", "admin", *RESERVED_USERNAMES}
    return bool(role == ROLE_REGISTERED and lowered_username not in reserved)


def _assert_oauth_bindable_user(user: Dict[str, Any]) -> None:
    """拒绝管理员、游客和保留名账号绑定 OAuth。"""
    if not _is_oauth_bindable_user(user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="该账号不支持绑定第三方账号")


def create_oauth_ticket(kind: str, provider: str, payload: Dict[str, Any]) -> str:
    """
    创建短期一次性 OAuth ticket（落库 oauth_tickets 表，明文只经前端 URL 传递一次）。

    落库替代进程内存字典：多 uvicorn worker / 容器滚动重启场景下，
    回调进程与换取进程不同也能正确消费（P0-3 多 worker 安全）。
    创建时顺带清理过期行（TTL 秒级，行数极小，DELETE 开销可忽略）。
    """
    normalized_kind = "bind" if str(kind or "").strip().lower() == "bind" else "login"
    normalized_provider = _ensure_supported_provider(provider)
    now_ts = int(_utc_now().timestamp())
    ticket = secrets.token_urlsafe(32)
    payload_text = json.dumps(dict(payload or {}), ensure_ascii=False, separators=(",", ":"))

    with _db_connection() as conn:
        conn.execute("DELETE FROM oauth_tickets WHERE expires_at <= ?", (now_ts,))
        conn.execute(
            """
            INSERT INTO oauth_tickets (ticket, kind, provider, payload, expires_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (ticket, normalized_kind, normalized_provider, payload_text, now_ts + OAUTH_TICKET_TTL_SECONDS),
        )
        conn.commit()
    return ticket


def consume_oauth_login_ticket(ticket: str) -> tuple[str, Dict[str, Any]]:
    """单主键查询并原子消费一次性 OAuth 登录 ticket（消除多 provider 循环查库）。"""
    now_ts = int(_utc_now().timestamp())
    normalized_ticket = str(ticket or "").strip()
    if not normalized_ticket:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="OAuth ticket 无效或已过期")

    with _db_connection() as conn:
        row = conn.execute(
            "SELECT kind, provider, payload, expires_at FROM oauth_tickets WHERE ticket = ?",
            (normalized_ticket,),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="OAuth ticket 无效或已过期")
        data = dict(row)
        provider = str(data.get("provider") or "").strip().lower()
        if data.get("kind") != "login" or provider not in SUPPORTED_OAUTH_PROVIDERS:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="OAuth ticket 类型不匹配")
        if int(data.get("expires_at") or 0) <= now_ts:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="OAuth ticket 无效或已过期")
        cursor = conn.execute(
            "DELETE FROM oauth_tickets WHERE ticket = ? AND kind = 'login' AND provider = ?",
            (normalized_ticket, provider),
        )
        conn.commit()

    if int(cursor.rowcount or 0) <= 0:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="OAuth ticket 无效或已过期")

    try:
        payload = json.loads(str(data.get("payload") or "{}"))
    except (TypeError, ValueError):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="OAuth ticket 数据损坏")
    return provider, (payload if isinstance(payload, dict) else {})


def consume_oauth_ticket(kind: str, provider: str, ticket: str) -> Dict[str, Any]:
    """
    原子消费一次性 OAuth ticket：先校验 kind/provider/过期，匹配后再以带条件的
    DELETE 的 rowcount 作为唯一性判定（两个并发/跨 worker 请求同票，只有先删成功者拿到 payload）。

    【修复】此前实现「先无条件 DELETE 再判 provider」：登录换票 exchange_oauth_login_ticket
    会依次以 ("google","github") 试探同一 ticket，第一次探测（google）即把 GitHub 的票删除
    并抛「类型不匹配」，第二次（github）已查无此票 → GitHub 登录 100% 失败。
    改为「provider 不匹配则不删」，让正确 provider 的那次探测得以成功消费。
    """
    normalized_kind = "bind" if str(kind or "").strip().lower() == "bind" else "login"
    normalized_provider = _ensure_supported_provider(provider)
    now_ts = int(_utc_now().timestamp())
    normalized_ticket = str(ticket or "").strip()
    if not normalized_ticket:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="OAuth ticket 无效或已过期")

    with _db_connection() as conn:
        row = conn.execute(
            "SELECT kind, provider, payload, expires_at FROM oauth_tickets WHERE ticket = ?",
            (normalized_ticket,),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="OAuth ticket 无效或已过期")

        data = dict(row)
        # 先判 kind/provider/过期——不匹配时【不删除】，以便调用方对其它 provider 继续试探。
        if data.get("kind") != normalized_kind or data.get("provider") != normalized_provider:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="OAuth ticket 类型不匹配")
        if int(data.get("expires_at") or 0) <= now_ts:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="OAuth ticket 无效或已过期")

        # 匹配成功：带 kind+provider 条件删除，rowcount 决定唯一占有权（并发/跨 worker 只有一方拿到）。
        cursor = conn.execute(
            "DELETE FROM oauth_tickets WHERE ticket = ? AND kind = ? AND provider = ?",
            (normalized_ticket, normalized_kind, normalized_provider),
        )
        conn.commit()

    if int(cursor.rowcount or 0) <= 0:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="OAuth ticket 无效或已过期")

    try:
        payload = json.loads(str(data.get("payload") or "{}"))
    except (TypeError, ValueError):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="OAuth ticket 数据损坏")
    return payload if isinstance(payload, dict) else {}


def _get_user_by_username_sync(username: str) -> Optional[Dict[str, Any]]:
    """按 username 查询本地用户，避免 oauth 模块反向依赖 routes。"""
    with _db_connection() as conn:
        row = conn.execute(
            """
            SELECT id, username, display_name, password_hash, role, avatar_index, avatar_url, email, email_verified, created_at
            FROM users
            WHERE username = ?
            """,
            (str(username or "").strip(),),
        ).fetchone()
        return dict(row) if row else None


async def enrich_oauth_profile_avatar_async(profile: OAuthProfile) -> OAuthProfile:
    """低频 OAuth 登录阶段按需补充 Gravatar 头像候选。

    仅当 provider 未提供头像、且已验证邮箱非纯数字 QQ 邮箱时，才发起一次带缓存的短超时 HEAD 探测；
    结果写入瞬态字段 `email_avatar_url`，保持 `profile["avatar_url"]` 与 `oauth_accounts` 语义纯粹。
    """
    provider = str(profile.get("provider") or "").strip().lower()
    provider_avatar = _normalize_avatar_url(profile.get("avatar_url"), provider=provider)
    if provider_avatar:
        return profile
    if not profile.get("email_verified"):
        return profile
    email = str(profile.get("email") or "").strip().lower()
    if not email or derive_email_avatar_url(email):
        return profile
    gravatar_url = await probe_gravatar_avatar_url(email)
    if not gravatar_url:
        return profile
    return {**profile, "email_avatar_url": gravatar_url}


def _resolve_oauth_user_avatar_url(
    profile: OAuthProfile,
    existing_user: Optional[Dict[str, Any]] = None,
) -> tuple[str, str]:
    """按统一优先级解析 OAuth 登录/绑定对应的 users.avatar_url。

    返回 `(resolved_url, source_kind)`，其中 `source_kind` 为 `"qq" | "provider" | "gravatar" | ""`：
    - GitHub：纯数字 QQ 邮箱头像 > GitHub 头像 > Gravatar 兜底；
    - Google / Hugging Face：provider 头像 > 纯数字 QQ 邮箱头像 > Gravatar 兜底。
    """
    provider = str(profile.get("provider") or "").strip().lower()
    provider_avatar = _normalize_avatar_url(profile.get("avatar_url"), provider=provider)
    gravatar_fallback = _normalize_avatar_url(profile.get("email_avatar_url"))

    qq_avatar = ""
    if profile.get("email_verified"):
        qq_avatar = derive_email_avatar_url(str(profile.get("email") or ""))
    if not qq_avatar and existing_user and int(existing_user.get("email_verified") or 0) == 1:
        qq_avatar = derive_email_avatar_url(str(existing_user.get("email") or ""))

    if provider == "github":
        if qq_avatar:
            return qq_avatar, "qq"
        if provider_avatar:
            return provider_avatar, "provider"
        if gravatar_fallback:
            return gravatar_fallback, "gravatar"
        return "", ""

    if provider_avatar:
        return provider_avatar, "provider"
    if qq_avatar:
        return qq_avatar, "qq"
    if gravatar_fallback:
        return gravatar_fallback, "gravatar"
    return "", ""


def get_github_avatar_url_sync(user_id: int) -> str:
    """查询用户已绑定 GitHub 账号保存的原始头像 URL（用作 QQ 头像加载失败时的二级兜底）。"""
    if int(user_id or 0) <= 0:
        return ""
    with _db_connection() as conn:
        row = conn.execute(
            """
            SELECT avatar_url
            FROM oauth_accounts
            WHERE user_id = ? AND provider = 'github'
            LIMIT 1
            """,
            (int(user_id),),
        ).fetchone()
        if row is None:
            return ""
        raw_url = str(dict(row).get("avatar_url") or "").strip()
        return _normalize_avatar_url(raw_url, provider="github")


def _create_oauth_user_sync(profile: OAuthProfile) -> Dict[str, Any]:
    """为首次 OAuth 登录创建本地 registered 用户并返回用户记录。"""
    now_iso = _iso(_utc_now())
    email = str(profile.get("email") or "").strip().lower()
    display_name = _normalize_display_name(profile.get("display_name") or email.split("@", 1)[0] or "OAuth User")
    provider = str(profile.get("provider") or "").strip().lower()
    provider_user_id = str(profile.get("provider_user_id") or "").strip()
    password_marker = f"{OAUTH_PASSWORD_MARKER_PREFIX}:{provider}:{provider_user_id}"

    avatar_url, _ = _resolve_oauth_user_avatar_url(profile)
    # 最终兜底：从 12 套系统预设头像（0..MAX_AVATAR_INDEX）中随机分配，避免全员默认头像 0
    random_avatar_index = secrets.randbelow(MAX_AVATAR_INDEX + 1)

    with _db_connection() as conn:
        username = _generate_account_username_sync(conn, email, display_name)
        cursor = conn.execute(
            """
            INSERT INTO users (username, display_name, password_hash, role, avatar_index, avatar_url, email, email_verified, created_at)
            VALUES (?, ?, ?, 'registered', ?, ?, ?, ?, ?)
            """,
            (
                username,
                display_name,
                password_marker,
                random_avatar_index,
                avatar_url or None,
                email,
                1 if profile.get("email_verified") else 0,
                now_iso,
            ),
        )
        user_id = int(cursor.lastrowid)
        _insert_oauth_account_with_conn(conn, user_id, profile, now_iso)
        conn.commit()
    user = _get_user_by_id_sync(user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="OAuth 用户创建后读取失败")
    return user


def _insert_oauth_account_with_conn(conn, user_id: int, profile: OAuthProfile, now_iso: str) -> None:
    """在已有事务中插入 OAuth 绑定记录。"""
    conn.execute(
        """
        INSERT INTO oauth_accounts (
            user_id, provider, provider_user_id, email, email_verified, display_name, avatar_url, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            int(user_id),
            str(profile.get("provider") or "").strip().lower(),
            str(profile.get("provider_user_id") or "").strip(),
            str(profile.get("email") or "").strip().lower(),
            1 if profile.get("email_verified") else 0,
            _normalize_display_name(profile.get("display_name") or ""),
            str(profile.get("avatar_url") or "").strip(),
            now_iso,
            now_iso,
        ),
    )


def _adopt_oauth_avatar_if_unset_sync(
    user_id: int,
    profile: OAuthProfile,
    existing_user: Optional[Dict[str, Any]] = None,
) -> None:
    """
    按统一优先级更新用户外部头像，严格遵循三态契约：
    - users.avatar_url 为 NULL（从未设置）：采用解析后的首选头像；
    - users.avatar_url 为 GitHub 头像且可派生 QQ 头像：升级为 QQ 头像（QQ > GitHub）；
    - users.avatar_url 为 Gravatar 头像且新来源为 QQ 或 OAuth provider：升级（QQ / Provider > Gravatar）；
    - users.avatar_url 为 ''（用户显式改选预设头像）或其它非低优先级头像：一律不覆盖。
    """
    if int(user_id or 0) <= 0:
        return
    resolved_url, source_kind = _resolve_oauth_user_avatar_url(profile, existing_user)
    if not resolved_url or not source_kind:
        return
    with _db_connection() as conn:
        row = conn.execute(
            "SELECT avatar_url FROM users WHERE id = ?",
            (int(user_id),),
        ).fetchone()
        if row is None:
            return
        current_raw = dict(row).get("avatar_url")
        if current_raw is None:
            conn.execute(
                "UPDATE users SET avatar_url = ? WHERE id = ? AND avatar_url IS NULL",
                (resolved_url, int(user_id)),
            )
            conn.commit()
            return
        current_text = str(current_raw).strip()
        should_upgrade = (
            (source_kind == "qq" and is_github_avatar_url(current_text))
            or (source_kind in {"qq", "provider"} and is_gravatar_avatar_url(current_text))
        )
        if should_upgrade and current_text != resolved_url:
            conn.execute(
                "UPDATE users SET avatar_url = ? WHERE id = ? AND avatar_url = ?",
                (resolved_url, int(user_id), current_raw),
            )
            conn.commit()


def _link_oauth_to_user_sync(user: Dict[str, Any], profile: OAuthProfile) -> Dict[str, Any]:
    """将 provider 身份绑定到指定本地用户，并返回最新用户记录。"""
    now_iso = _iso(_utc_now())
    user_id = int(user.get("id") or 0)
    if user_id <= 0:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="本地用户无效，无法绑定第三方账号")

    with _db_connection() as conn:
        _insert_oauth_account_with_conn(conn, user_id, profile, now_iso)
        conn.commit()
    _adopt_oauth_avatar_if_unset_sync(user_id, profile, existing_user=user)
    refreshed = _get_user_by_id_sync(user_id)
    if not refreshed:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="OAuth 绑定后读取用户失败")
    return refreshed


def resolve_oauth_login_user_sync(profile: OAuthProfile) -> Dict[str, Any]:
    """
    OAuth 登录/自动注册入口。

    处理顺序：已绑定 identity → verified email 自动绑定已有用户 → 创建新 registered 用户。
    """
    provider = str(profile.get("provider") or "").strip().lower()
    provider_user_id = str(profile.get("provider_user_id") or "").strip()
    account = _get_oauth_account_sync(provider, provider_user_id)
    if account:
        account_user_id = int(account.get("user_id") or 0)
        user = _get_user_by_id_sync(account_user_id)
        if not user:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="第三方账号绑定的本地用户不存在")
        # 同步 provider 侧最新非空头像到 oauth_accounts，确保二级兜底地址不会滞后为空或旧链接
        provider_avatar = _normalize_avatar_url(profile.get("avatar_url"), provider=provider)
        stored_provider_avatar = str(account.get("avatar_url") or "").strip()
        if provider_avatar and provider_avatar != stored_provider_avatar:
            with _db_connection() as conn:
                conn.execute(
                    "UPDATE oauth_accounts SET avatar_url = ?, updated_at = ? WHERE id = ?",
                    (provider_avatar, _iso(_utc_now()), int(account.get("id") or 0)),
                )
                conn.commit()
        # 存量绑定用户：avatar_url 为 NULL 时采用首选头像，或由 GitHub/Gravatar 按统一优先级升级。
        _adopt_oauth_avatar_if_unset_sync(account_user_id, profile, existing_user=user)
        return _get_user_by_id_sync(account_user_id) or user

    email = str(profile.get("email") or "").strip().lower()
    if email and profile.get("email_verified"):
        existing_user = _get_user_by_email_sync(email)
        if existing_user:
            _assert_oauth_bindable_user(existing_user)
            return _link_oauth_to_user_sync(existing_user, profile)

    if not email or not profile.get("email_verified"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="第三方账号缺少已验证邮箱，无法自动注册或绑定")

    return _create_oauth_user_sync(profile)


def bind_oauth_account_to_username_sync(username: str, profile: OAuthProfile) -> Dict[str, Any]:
    """将 OAuth 账号绑定到当前已登录本地用户。"""
    user = _get_user_by_username_sync(username)
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="当前用户不存在，无法绑定第三方账号")

    _assert_oauth_bindable_user(user)

    provider = str(profile.get("provider") or "").strip().lower()
    provider_user_id = str(profile.get("provider_user_id") or "").strip()
    account = _get_oauth_account_sync(provider, provider_user_id)
    if account:
        if int(account.get("user_id") or 0) == int(user.get("id") or 0):
            return user
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="该第三方账号已绑定其他 WebGIS 用户")

    if not profile.get("email_verified"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="第三方账号邮箱未验证，无法绑定")

    email = str(profile.get("email") or "").strip().lower()
    if email:
        email_owner = _get_user_by_email_sync(email)
        if email_owner and int(email_owner.get("id") or 0) != int(user.get("id") or 0):
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="该第三方邮箱已属于其他 WebGIS 用户")

    return _link_oauth_to_user_sync(user, profile)


def unlink_oauth_account_sync(username: str, provider: str) -> None:
    """解绑当前用户的指定第三方账号。"""
    provider = _ensure_supported_provider(provider)
    user = _get_user_by_username_sync(username)
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="当前用户不存在")
    _assert_oauth_bindable_user(user)
    with _db_connection() as conn:
        cursor = conn.execute(
            "DELETE FROM oauth_accounts WHERE user_id = ? AND provider = ?",
            (int(user.get("id") or 0), provider),
        )
        conn.commit()
    if int(cursor.rowcount or 0) <= 0:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="尚未绑定该第三方账号")


def build_frontend_redirect(success: bool, params: Dict[str, Any]) -> str:
    """构建前端 OAuth 回调跳转 URL（FRONTEND_PUBLIC_URL 推导），兼容 hash router。"""
    base_url = get_settings().get_oauth_frontend_redirect_url(success).strip()
    safe_params = {key: value for key, value in params.items() if value is not None and str(value) != ""}
    query = urlencode(safe_params)
    if not query:
        return base_url

    if "#" in base_url:
        prefix, hash_part = base_url.split("#", 1)
        separator = "&" if "?" in hash_part else "?"
        return f"{prefix}#{hash_part}{separator}{query}"
    separator = "&" if "?" in base_url else "?"
    return f"{base_url}{separator}{query}"
