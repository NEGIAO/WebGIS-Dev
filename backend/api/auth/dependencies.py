"""
FastAPI 依赖注入：require_login、require_account、require_api_access、require_admin、
require_api_access_or_guest。
"""

import asyncio
import logging
from typing import Any, Dict, Optional

from fastapi import HTTPException, Request, status

from .constants import (
    ROLE_ADMIN,
    ROLE_GUEST,
    STATUS_QUOTA_EXHAUSTED,
    _extract_token,
    normalize_role,
    resolve_quota_subject,
)
from .guest_token import (
    GUEST_TOKEN_COOKIE_NAME,
    GuestTokenDbUnavailable,
    verify_guest_token,
    verify_guest_token_active_strict,
)
from .quota import (
    _consume_api_quota_sync,
    _precheck_api_quota_sync,
    quota_exceeded_detail,
)
from .session import _get_session_sync
from .user import _get_or_create_guest_username_sync

_DEFAULT_VERIFY_GUEST_TOKEN_ACTIVE_STRICT = verify_guest_token_active_strict
_DEFAULT_GET_SESSION_SYNC = _get_session_sync
_DEFAULT_GET_OR_CREATE_GUEST_USERNAME_SYNC = _get_or_create_guest_username_sync

logger = logging.getLogger(__name__)


# ==================== 活跃追踪辅助 ====================

def _mark_active_safe(session: Dict[str, Any], request: Optional[Request] = None) -> None:
    """安全地标记用户活跃（不阻塞认证流程），透传标签页 client_id 与设备 ID。"""
    try:
        from api.realtime_stats import (
            device_presence_id,
            mark_presence_active,
            normalize_client_id,
            session_signature,
        )

        client_id = ""
        dev_pid = ""
        raw_guest_device_id = session.get("guest_device_id")
        token = str(session.get("token") or "")
        if request is not None:
            client_id = normalize_client_id(
                request.headers.get("X-Presence-Client-Id")
                or request.query_params.get("client_id")
            )
            raw_guest_device_id = (
                request.headers.get("X-Guest-Device-Id")
                or request.query_params.get("guest_device_id")
                or session.get("guest_device_id")
            )
            dev_pid = device_presence_id(raw_guest_device_id)
            if not token:
                token = _extract_token(request)
        elif session.get("guest_device_id"):
            dev_pid = device_presence_id(session.get("guest_device_id"))

        mark_presence_active(
            session,
            client_id=client_id,
            session_sig=session_signature(token),
            device_presence_id_val=dev_pid,
            guest_device_id=raw_guest_device_id,
        )
    except Exception:
        pass


# ==================== 结构化错误 detail ====================

def _auth_error_detail(code: str, message: str) -> Dict[str, Any]:
    """构建结构化认证错误响应体，前端根据 code 字段做差异化处理。"""
    return {"code": code, "message": message}


def _raise_quota_exceeded(quota: Dict[str, Any], role: str) -> None:
    """以专用状态码 402 拒绝请求（区别于限流 429）。"""
    raise HTTPException(
        status_code=STATUS_QUOTA_EXHAUSTED,
        detail=quota_exceeded_detail(quota, role),
    )


def _extract_guest_token(request: Request) -> str:
    """提取游客身份签名 token：优先 X-Guest-Token 头，其次 webgis_guest Cookie。

    V3.7.6 游客身份治理：token 由 POST /auth/guest/session 签发（HMAC），
    是无登录会话下唯一受信任的稳定身份来源；缺失或无效一律由调用方
    fail-closed 返回 401，不再回落确定性派生桶。
    """
    header_token = str(request.headers.get("X-Guest-Token") or "").strip()
    if header_token:
        return header_token
    try:
        return str(request.cookies.get(GUEST_TOKEN_COOKIE_NAME) or "").strip()
    except Exception:
        return ""


async def _build_temporary_guest_session_async(
    request: Request,
    *,
    update_last_seen: bool = True,
) -> Dict[str, Any]:
    """V3.7.16：游客身份必须来自 sessions 有效 token；无 token 一律拒绝。

    身份铸造唯一入口是 POST /auth/guest/session（受 (身份IP, UA) 限频），
    前端仅在 ?s=1 分享模式无感签发。原 H(身份IP|UA) 派生临时桶（token=""）
    不写 sessions、管理员不可撤销，已废除。
    """
    presented_token = _extract_guest_token(request)
    if not presented_token:
        # 无 token：不派生、不落库。前端在 s=1 场景据此自动签发后重试；
        # 其它场景提示需要登录（结构码由前端区分，不跳 register）。
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=_auth_error_detail("GUEST_TOKEN_REQUIRED", "请先获取访客身份或登录"),
        )
    def _load_guest_session_bundle() -> Optional[Dict[str, Any]]:
        if (
            verify_guest_token_active_strict is _DEFAULT_VERIFY_GUEST_TOKEN_ACTIVE_STRICT
            and _get_session_sync is _DEFAULT_GET_SESSION_SYNC
            and _get_or_create_guest_username_sync is _DEFAULT_GET_OR_CREATE_GUEST_USERNAME_SYNC
        ):
            # 合并快路径：纯 CPU 验签 + 单连接查 sessions 1 次 + guest_identity_records 1 次
            uid = verify_guest_token(presented_token)
            if not uid:
                return None
            from datetime import timedelta

            from .constants import SESSION_EXPIRE_HOURS, SESSION_TOUCH_THROTTLE_SECONDS, _normalize_avatar_index, normalize_role
            from .db import _iso, _safe_parse_iso, _utc_now, get_auth_db_connection
            from .session import _apply_logout_duration_sync
            from .session_archive import ARCHIVE_REASON_EXPIRED, archive_and_delete_tokens_locked
            from .user import _guest_username_from_uid, _guest_visible_username

            now = _utc_now()
            now_iso = _iso(now)
            with get_auth_db_connection() as conn:
                row = conn.execute(
                    """
                    SELECT token, username, role, guest_uid, guest_device_id, ip, user_agent,
                           requires_email_binding, created_at, expires_at, last_seen_at
                    FROM sessions
                    WHERE token = ? AND role = 'guest'
                    """,
                    (presented_token,),
                ).fetchone()
                if row is None:
                    return None
                sess = dict(row)
                expires_at = _safe_parse_iso(str(sess.get("expires_at") or ""))
                created_at = _safe_parse_iso(str(sess.get("created_at") or ""))
                hard_deadline = (
                    created_at + timedelta(hours=SESSION_EXPIRE_HOURS) if created_at is not None else None
                )
                if expires_at is None or expires_at <= now or (hard_deadline is not None and hard_deadline <= now):
                    _apply_logout_duration_sync(
                        conn,
                        str(sess.get("username") or ""),
                        str(sess.get("created_at") or ""),
                        now,
                    )
                    archive_and_delete_tokens_locked(conn, [presented_token], ARCHIVE_REASON_EXPIRED)
                    conn.commit()
                    return None

                if update_last_seen:
                    last_seen = _safe_parse_iso(str(sess.get("last_seen_at") or ""))
                    if last_seen is None or (now - last_seen).total_seconds() >= SESSION_TOUCH_THROTTLE_SECONDS:
                        try:
                            conn.execute(
                                "UPDATE sessions SET last_seen_at = ? WHERE token = ?",
                                (now_iso, presented_token),
                            )
                            conn.commit()
                            sess["last_seen_at"] = now_iso
                        except Exception:
                            pass

                sess["role"] = normalize_role(str(sess.get("role") or ""), str(sess.get("username") or ""))
                sess["requires_email_binding"] = False

                try:
                    g_row = conn.execute(
                        "SELECT id, username, last_seen_at, display_name, avatar_index "
                        "FROM guest_identity_records WHERE guest_uid = ?",
                        (uid,),
                    ).fetchone()
                except sqlite3.OperationalError:
                    g_row = conn.execute(
                        "SELECT id, username, last_seen_at "
                        "FROM guest_identity_records WHERE guest_uid = ?",
                        (uid,),
                    ).fetchone()
                if g_row is not None:
                    g = dict(g_row)
                    g_id = int(g.get("id") or 0)
                    visible = _guest_visible_username(g_id)
                    if str(g.get("username") or "") != visible:
                        try:
                            conn.execute(
                                "UPDATE guest_identity_records SET username = ? WHERE id = ? AND username != ?",
                                (visible, g_id, visible),
                            )
                            conn.execute(
                                "UPDATE sessions SET username = ? WHERE guest_uid = ? AND role = 'guest' AND username != ?",
                                (visible, uid, visible),
                            )
                            conn.commit()
                        except Exception:
                            pass
                        sess["username"] = visible
                    last_g_seen = _safe_parse_iso(str(g.get("last_seen_at") or "").strip())
                    if last_g_seen is None or (now - last_g_seen).total_seconds() >= 3600:
                        try:
                            conn.execute(
                                "UPDATE guest_identity_records SET last_seen_at = ? WHERE guest_uid = ?",
                                (now_iso, uid),
                            )
                            conn.commit()
                        except Exception:
                            pass
                    no = max(0, g_id)
                    sess["avatar_index"] = _normalize_avatar_index(g.get("avatar_index"))
                    g_display = str(g.get("display_name") or "").strip()
                    if g_display:
                        sess["display_name"] = g_display
                else:
                    placeholder = _guest_username_from_uid(uid)
                    conn.execute(
                        """
                        INSERT INTO guest_identity_records (
                            guest_uid, username, role, first_seen_at, last_seen_at, visit_count
                        ) VALUES (?, ?, 'guest', ?, ?, 0)
                        ON CONFLICT(guest_uid) DO UPDATE SET last_seen_at = excluded.last_seen_at
                        """,
                        (uid, placeholder, now_iso, now_iso),
                    )
                    # 复用线程本地 SQLite 连接时，ON CONFLICT DO UPDATE 不会刷新 lastrowid；
                    # 必须按 guest_uid 显式回查，防止误用前序插入的陈旧 rowid 劫持他人身份。
                    try:
                        fetched = conn.execute(
                            "SELECT id, username, display_name, avatar_index "
                            "FROM guest_identity_records WHERE guest_uid = ?",
                            (uid,),
                        ).fetchone()
                    except sqlite3.OperationalError:
                        fetched = conn.execute(
                            "SELECT id, username FROM guest_identity_records WHERE guest_uid = ?",
                            (uid,),
                        ).fetchone()
                    g_fetched = dict(fetched) if fetched is not None else {}
                    g_id = int(g_fetched.get("id") or 0)
                    visible = _guest_visible_username(g_id)
                    if g_id > 0:
                        try:
                            conn.execute(
                                "UPDATE guest_identity_records SET username = ? WHERE id = ? AND username != ?",
                                (visible, g_id, visible),
                            )
                            conn.execute(
                                "UPDATE sessions SET username = ? WHERE guest_uid = ? AND role = 'guest' AND username != ?",
                                (visible, uid, visible),
                            )
                        except Exception:
                            pass
                        sess["username"] = visible
                    conn.commit()
                    no = max(0, g_id)
                    sess["avatar_index"] = _normalize_avatar_index(g_fetched.get("avatar_index"))
                    g_display = str(g_fetched.get("display_name") or "").strip()
                    if g_display:
                        sess["display_name"] = g_display

                sess["token"] = presented_token
                sess["guest_no"] = no
                sess["guest_allow"] = True
                sess["is_temporary"] = False
                sess["temporary_credential"] = ""
                sess["_verified_active"] = True
                return sess

        uid = verify_guest_token_active_strict(presented_token)
        if not uid:
            return None
        sess = _get_session_sync(presented_token, False, update_last_seen)
        if sess is None:
            return None
        rec = _get_or_create_guest_username_sync(uid)
        no = int(rec.get("no") or 0) if isinstance(rec, dict) else 0
        if isinstance(rec, dict):
            if rec.get("avatar_index") is not None and sess.get("avatar_index") is None:
                sess["avatar_index"] = _normalize_avatar_index(rec.get("avatar_index"))
            rec_display = str(rec.get("display_name") or "").strip()
            if rec_display and not str(sess.get("display_name") or "").strip():
                sess["display_name"] = rec_display
        sess["token"] = presented_token
        sess["guest_no"] = max(0, no)
        sess["guest_allow"] = True
        sess["is_temporary"] = False
        sess["temporary_credential"] = ""
        return sess

    try:
        session = await asyncio.to_thread(_load_guest_session_bundle)
    except GuestTokenDbUnavailable:
        # V3.7.16：DB 抖动不是 token 失效，禁止误判为 SESSION_EXPIRED 强制登出。
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=_auth_error_detail("AUTH_DB_UNAVAILABLE", "认证服务暂时不可用，请稍后重试"),
        )
    except Exception as exc:
        logger.error("读取游客 session 失败: %s", exc, exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=_auth_error_detail("AUTH_DB_UNAVAILABLE", "认证服务暂时不可用，请稍后重试"),
        )
    if session is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=_auth_error_detail("SESSION_EXPIRED", "会话过期，请重新登陆"),
        )
    return session


async def _resolve_session_with_options(
    request: Request,
    *,
    touch_presence: bool,
    update_last_seen: bool,
) -> Dict[str, Any]:
    token = _extract_token(request)
    if not token:
        # V3.7.6 游客身份治理：require_login 恢复 fail-closed。游客可达端点已显式
        # 声明 or_guest 系依赖；本依赖不再凭 ?s=1 / X-Share-Mode / 设备头铸造临时
        # 游客会话（原 GUEST_NO_TOKEN 通道曾被任意匿名请求借用为身份铸造口）。
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=_auth_error_detail("LOGIN_REQUIRED", "该功能需要登录后使用，请登录或注册"),
        )

    try:
        session = await asyncio.to_thread(_get_session_sync, token, False, update_last_seen)
    except Exception as e:
        logger.error("require_login: 会话查询失败: %s", str(e), exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=_auth_error_detail("SESSION_ERROR", "会话验证失败，请重新登录"),
        )

    if session is None:
        # V3.7.6：过期/无效 token 一律 401 提示重新登录，不再静默降级游客
        # （游客兜底已收敛到 or_guest 系依赖 + /auth/guest/session 签发通道）。
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=_auth_error_detail("SESSION_EXPIRED", "登录状态已失效，请重新登录"),
        )

    if touch_presence:
        _mark_active_safe(session, request)
    return session


async def require_login(request: Request) -> Dict[str, Any]:
    return await _resolve_session_with_options(
        request,
        touch_presence=True,
        update_last_seen=True,
    )


async def require_login_for_logout(request: Request) -> Dict[str, Any]:
    """注销专用校验：支持登录会话与 X-Guest-Token / webgis_guest 游客会话，
    不触发在线标活或 last_seen_at 写入。"""
    if _extract_token(request):
        return await _resolve_session_with_options(
            request,
            touch_presence=False,
            update_last_seen=False,
        )
    if _extract_guest_token(request):
        return await _build_temporary_guest_session_async(
            request,
            update_last_seen=False,
        )
    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=_auth_error_detail("LOGIN_REQUIRED", "该功能需要登录后使用，请登录或注册"),
    )


async def require_login_readonly(request: Request) -> Dict[str, Any]:
    """自动轮询/只读状态查询专用登录校验：不写在线 tracker，不刷新 last_seen_at。"""
    return await _resolve_session_with_options(
        request,
        touch_presence=False,
        update_last_seen=False,
    )


async def resolve_optional_session(request: Request) -> Optional[Dict[str, Any]]:
    """可选鉴权：token 有效返回会话；无 token/会话失效/查询异常一律返回 None。
    供访问追踪等"有身份更好、没身份也行"的端点使用，不消耗配额，不触发在线标活。"""
    token = _extract_token(request)
    if not token:
        return None
    try:
        return await asyncio.to_thread(_get_session_sync, token, False, False)
    except Exception:
        logger.debug("可选鉴权：会话查询失败", exc_info=True)
        return None


async def require_api_access(request: Request) -> Dict[str, Any]:
    """计费端点依赖：登录 + 邮箱绑定 + 配额预检 + 扣减 1 次额度。

    V3.7.27：额度不足一律以 402 拒绝（不再用 429），预检为只读查询，
    额度够用才落库扣减；扣减侧仍保留原子封顶兜底并发。
    """
    session = await require_login(request)

    if bool(session.get("requires_email_binding")):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=_auth_error_detail("EMAIL_BINDING_REQUIRED", "请先绑定并验证邮箱后再使用完整功能"),
        )

    username = str(session.get("username") or "")
    role = normalize_role(session.get("role"), username)
    quota_subject = resolve_quota_subject(
        session.get("username"),
        session.get("role"),
        session.get("guest_uid"),
    )

    def _check_and_consume_sync() -> Dict[str, Any]:
        precheck = _precheck_api_quota_sync(
            username, str(session.get("role") or ""), quota_subject, cost=1
        )
        if not precheck.get("sufficient", True):
            return {
                "allowed": False,
                "limit": precheck.get("limit"),
                "used": precheck.get("used"),
                "remaining": precheck.get("remaining"),
                "usage_date": precheck.get("usage_date"),
                "quota_subject": precheck.get("quota_subject", quota_subject),
            }
        return _consume_api_quota_sync(
            username, str(session.get("role") or ""), quota_subject, 1, "api_call", False
        )

    quota = await asyncio.to_thread(_check_and_consume_sync)

    if not bool(quota.get("allowed")):
        _raise_quota_exceeded(quota, role)

    session["quota"] = quota
    session["quota_subject"] = quota.get("quota_subject")
    return session


_DEFAULT_BUILD_TEMP_GUEST_SESSION_ASYNC = _build_temporary_guest_session_async


async def _authenticate_login_or_guest(
    request: Request, *, touch_presence: bool = True, update_last_seen: bool = True
) -> Dict[str, Any]:
    """认证核心：登录/游客 token 都必须命中 sessions 有效行，无 token 一律拒绝。

    V3.7.16：原「无 token 自动创建临时 guest session」通道已废除——该身份不写库、
    管理员不可撤销。身份铸造唯一入口是 POST /auth/guest/session（s=1 前端无感签发）。
    touch_presence=False 专供只读统计端点：查询人数本身不得反过来制造在线。
    """
    token = _extract_token(request)
    session = None
    expired_login_token = False
    session_query_failed = False

    if token:
        try:
            session = await asyncio.to_thread(_get_session_sync, token, False, update_last_seen)
        except Exception as e:
            session_query_failed = True
            logger.error("require_api_access_or_guest: 会话查询失败: %s", str(e), exc_info=True)
        if session is None and not session_query_failed:
            expired_login_token = True

    if session is None:
        if expired_login_token:
            # 管理员/注册用户 token 过期或被删：强制登出跳 /register。
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail=_auth_error_detail("SESSION_EXPIRED", "会话过期，请重新登陆"),
            )
        if session_query_failed:
            # DB 暂不可用既不是「token 过期」也不是「无 token」：返回 503 让前端稍后重试，
            # 绝不降级为匿名身份（那会绕开 sessions 唯一真值）。
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=_auth_error_detail("AUTH_DB_UNAVAILABLE", "认证服务暂时不可用，请稍后重试"),
            )
        # 无登录 token：校验游客 token（必须命中 sessions），否则 401。
        if _build_temporary_guest_session_async is _DEFAULT_BUILD_TEMP_GUEST_SESSION_ASYNC:
            session = await _build_temporary_guest_session_async(
                request, update_last_seen=update_last_seen
            )
        else:
            session = await _build_temporary_guest_session_async(request)

    if bool(session.get("requires_email_binding")):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=_auth_error_detail("EMAIL_BINDING_REQUIRED", "请先绑定并验证邮箱后再使用完整功能"),
        )

    if touch_presence:
        _mark_active_safe(session, request)
    return session


async def require_api_access_or_guest(request: Request) -> Dict[str, Any]:
    """与 require_api_access 相同，但无 token 时自动创建 guest session 而非 401。
    适用于允许游客有限使用的端点（天气、搜索、AI 等）。每次调用消耗配额，
    额度不足时以 402 拒绝（区别于限流 429）。"""
    session = await _authenticate_login_or_guest(request)

    username = str(session.get("username") or "")
    role = normalize_role(session.get("role"), username)
    quota_subject = resolve_quota_subject(
        session.get("username"),
        session.get("role"),
        session.get("guest_uid"),
    )

    def _check_and_consume_sync() -> Dict[str, Any]:
        precheck = _precheck_api_quota_sync(
            username, str(session.get("role") or ""), quota_subject, cost=1
        )
        if not precheck.get("sufficient", True):
            return {
                "allowed": False,
                "limit": precheck.get("limit"),
                "used": precheck.get("used"),
                "remaining": precheck.get("remaining"),
                "usage_date": precheck.get("usage_date"),
                "quota_subject": precheck.get("quota_subject", quota_subject),
            }
        return _consume_api_quota_sync(
            username, str(session.get("role") or ""), quota_subject, 1, "api_call", False
        )

    quota = await asyncio.to_thread(_check_and_consume_sync)

    if not bool(quota.get("allowed")):
        _raise_quota_exceeded(quota, role)

    session["quota"] = quota
    session["quota_subject"] = quota.get("quota_subject")
    return session


async def require_api_access_or_guest_noconsume(request: Request) -> Dict[str, Any]:
    """认证但不消耗配额：适用于只读状态查询端点（chat config / models / user-config）。
    与 require_api_access_or_guest 的唯一差异是不调用 _consume_api_quota_sync。"""
    return await _authenticate_login_or_guest(request)


async def require_api_access_or_guest_readonly(request: Request) -> Dict[str, Any]:
    """纯只读/自动轮询端点专用：既不消耗配额，也不写入在线 tracker 或刷新 last_seen_at。

    在线 liveness 只能由 /statistics/presence/ping 的显式客户端心跳产生；
    SSE ticket、统计对账拉取、会话体检（/auth/me）、用户中心 15s 轮询等
    自动读请求不得反向标活，也不得刷新僵尸检测的「最近 API 活跃」时间戳。
    """
    return await _authenticate_login_or_guest(
        request, touch_presence=False, update_last_seen=False
    )


async def require_account(request: Request) -> Dict[str, Any]:
    """账号凭据管理依赖：必须是登录会话且**不是游客**。

    仅用于物理依赖 `users` 表密码/邮箱/OAuth 绑定关系的账号凭据管理端点
    （改密、旧账号绑邮箱、同步邮箱头像、OAuth 绑定/解绑）。
    GIS、AI、偏好设置、头像与昵称等业务/个性化功能一律不得使用本依赖，
    登录只用于提升每日额度。
    """
    session = await require_login(request)
    if normalize_role(session.get("role"), session.get("username")) == ROLE_GUEST:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=_auth_error_detail("ACCOUNT_REQUIRED", "该功能需要注册账号后使用"),
        )
    return session


async def require_admin(request: Request) -> Dict[str, Any]:
    """管理员端点依赖：只校验登录态 + 管理员身份，**不消耗 API 配额**。

    V3.7.27 修正：此前委托 require_api_access，导致管理员每打开一次后台列表
    （数据库浏览、配额配置、API Key 状态、在线调试等）都被扣 1 次额度。
    这些端点只读写本地库/配置，不触发任何上游计费调用，不应计入配额；
    配额只对「真实上游调用」（搜索、天气、逆地理、LLM、下载）计费。

    副作用差异：不再执行邮箱绑定校验——管理员账号不走邮箱体系，
    且管理能力不应被绑定状态阻断（管理端另有 SUPER_USER 口令保护）。
    """
    session = await require_login(request)

    if normalize_role(session.get("role"), session.get("username")) != ROLE_ADMIN:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="仅管理员可访问此接口",
        )

    return session
