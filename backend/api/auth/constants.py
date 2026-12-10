"""
认证模块常量、角色定义、正则验证、纯工具函数。

本模块为叶子依赖，不依赖数据库或 FastAPI 业务层；
配置统一经 backend/config 读取（L1 env / L3 Secrets），不直接 os.getenv。
"""

import hashlib
import ipaddress
import logging
import re
import secrets
from typing import Any, Dict, Optional
from urllib.parse import urlsplit

from fastapi import HTTPException, Request, status

from config import get_settings, get_str
from config import is_development_env as _config_is_development_env

logger = logging.getLogger(__name__)

# ─── 角色常量 ───
ROLE_GUEST = "guest"
ROLE_REGISTERED = "registered"
ROLE_ADMIN = "admin"

# ─── 账号常量 ───
GUEST_USERNAME = get_settings().guest_username or "user"
GUEST_PASSWORD = get_settings().guest_password

if not GUEST_PASSWORD:
    logger.warning(
        "GUEST_PASSWORD 未配置（根 .env / L1 env），访客登录将不可用。"
        "建议在根 .env.example 中设置 GUEST_PASSWORD 为随机强密码。"
    )
ADMIN_USERNAME = "admin"
ADMIN_PASSWORD_ENV_NAME = "SUPER_USER"
MAX_AVATAR_INDEX = 11

# ─── 偏好默认值 ───
DEFAULT_USER_LANGUAGE = "zh-CN"
DEFAULT_USER_UNIT_SYSTEM = "metric"

SUPPORTED_USER_LANGUAGES = {
    "zh-cn": "zh-CN",
    "en-us": "en-US",
}

SUPPORTED_UNIT_SYSTEMS = {
    "metric": "metric",
    "imperial": "imperial",
}

# ─── 会话/安全配置 ───
# 默认值登记于根 .env.example / config.catalog，可经 L1 env 调整。
# 签发会话硬上限 4 小时（游客/注册/管理员同一口径）。
# config 层已把上限钳到 4，这里再兜一次底，防止其它配置入口绕过。
SESSION_EXPIRE_HOURS = min(4, max(1, int(get_settings().session_expire_hours)))
PASSWORD_HASH_ITERATIONS = get_settings().password_hash_iterations

# ─── 在线判定（普通常量非配置 key）───
# 心跳链路：鉴权单点 _get_session_sync 节流刷新 sessions.last_seen_at，
# 统计侧以「未过期 且 last_seen_at 落在窗口内」判在线。
# 节流 15s：配合 SSE 广播使在线人数变化更快推送到前端；
# 约束：ONLINE_WINDOW_MINUTES(300s) ≫ 节流(15s)，活跃用户不会因节流被误判离线。
SESSION_TOUCH_THROTTLE_SECONDS = 15  # 距上次触活不足 15s 不写库（适配 SSE 实时推送）
ONLINE_WINDOW_MINUTES = 5            # 最近 5 分钟内有鉴权请求 = 在线

# ─── OAuth 非密钥常量 ───
# L3（HF Secrets）：GOOGLE/GITHUB/HUGGINGFACE CLIENT_ID+SECRET、OAUTH_STATE_SECRET、SUPER_USER
OAUTH_STATE_TTL_SECONDS = get_settings().oauth_state_ttl_seconds
OAUTH_TICKET_TTL_SECONDS = get_settings().oauth_ticket_ttl_seconds
OAUTH_PASSWORD_MARKER_PREFIX = "oauth-disabled"
SUPPORTED_OAUTH_PROVIDERS = frozenset({"google", "github", "huggingface"})


def is_development_env() -> bool:
    """判断是否本地开发环境。"""
    return _config_is_development_env()


def get_oauth_backend_base_url() -> str:
    """返回 OAuth 后端基址（BACKEND_PUBLIC_URL，按 APP_ENV 提供默认）。"""
    return get_settings().backend_public_url


def get_oauth_redirect_uri(provider: str) -> str:
    """
    返回 provider 的回调 URI（由 BACKEND_PUBLIC_URL 推导，可被
    GOOGLE/GITHUB_OAUTH_REDIRECT_URI 覆盖）。

    注意：该值必须与 Google/GitHub 控制台 Authorized redirect URI 完全一致。
    """
    return get_settings().get_oauth_redirect_uri(provider)


def get_oauth_frontend_redirect_url(success: bool) -> str:
    """返回 OAuth 完成后前端跳转地址（由 FRONTEND_PUBLIC_URL 推导，可覆盖）。"""
    return get_settings().get_oauth_frontend_redirect_url(success)


# ─── 配额常量 ───
GUEST_DAILY_API_QUOTA = 100
REGISTERED_DAILY_API_QUOTA = 1000
# V3.7.26：管理员不再免配额，改为高额度默认池（可按 L2 system_config 调整）
ADMIN_DAILY_API_QUOTA = 9999

# ─── 平台配额耗尽专用状态码 ───
# V3.7.27：额度耗尽与「限流」是两种完全不同的语义，必须用不同状态码表达：
#   - 402 Payment Required：本系统配额池已耗尽，被平台主动拦截。
#     用户唯一出路是「登录/升级账号」或「等次日重置」，重试无意义；
#   - 429 Too Many Requests：上游服务限流（高德 infocode 限流、LLM 上游 429 等），
#     稍后重试可恢复，保持官方语义。
# 二者此前混用 429，前端只能靠 detail.code 猜，导致「额度没了」被误当成
# 「被限流，再试试」，搜索链路甚至退化成通用「地点搜索失败」。
STATUS_QUOTA_EXHAUSTED = 402

# ─── 验证正则 ───
USERNAME_PATTERN = re.compile(r"^[A-Za-z0-9_]{3,24}$")
PASSWORD_PATTERN = re.compile(r"^(?=.*[A-Za-z])(?=.*\d).{6,64}$")
GUEST_DEVICE_ID_PATTERN = re.compile(r"^[A-Za-z0-9_.:-]{6,128}$")
# V3.7.13：前端游客设备 ID 格式（gd_ 前缀 + 至少 6 位字母数字）。
# 现代前端生成 gd_ + 32 位随机 hex（auth.ts::randomGuestDeviceSeed），
# 但历史版本可能生成更短的 gd_ 值——为兼容真实老用户，只要带 gd_ 前缀即视为标准。
# 仅用于在线 presence 的"真实浏览器"判定；不是鉴权凭证，不用于限流/配额。
STANDARD_GUEST_DEVICE_ID_PATTERN = re.compile(r"^gd_[A-Za-z0-9_.:-]{6,}$")
DISPLAY_NAME_CONTROL_PATTERN = re.compile(r"[\x00-\x1f\x7f]")

# ─── 保留名 ───
RESERVED_USERNAMES = {
    GUEST_USERNAME,
    ADMIN_USERNAME,
    "super_admin",
}


# ─── 游客设备 ID 规范化 ───
def _normalize_guest_device_id(raw_value: Optional[str]) -> str:
    value = str(raw_value or "").strip()
    if not value:
        return ""

    if len(value) > 128:
        value = value[:128]

    if GUEST_DEVICE_ID_PATTERN.fullmatch(value):
        return value

    compact = re.sub(r"[^A-Za-z0-9_.:-]", "", value)
    if len(compact) < 6:
        return ""

    return compact[:128]


def is_private_client_ip(raw_value: Optional[str]) -> bool:
    """是否为私网/回环/链路本地/保留地址（容器网关 IP 属此类）。

    V3.7.15 起用途扩展（安全相关）：除在线 presence 过滤外，还作为
    `_extract_identity_ip` 判定「公网可信跳」的核心依据——返回 True 的跳
    会被跳过，不参与游客配额桶 / 签发限频键派生。因此本函数的结果直接
    影响反滥用身份主体，不得放宽判据（如需调整须同步评估身份伪造风险）。
    非法 IP 文本返回 False（交给其它判据处理）。
    """
    try:
        parsed = ipaddress.ip_address(str(raw_value or "").strip())
    except ValueError:
        return False
    return bool(
        parsed.is_private
        or parsed.is_loopback
        or parsed.is_link_local
        or parsed.is_reserved
        or parsed.is_multicast
        or parsed.is_unspecified
    )


def is_standard_guest_device_id(raw_value: Optional[str]) -> bool:
    """是否为前端标准生成的游客设备 ID（gd_ + 32 位 hex）。

    用于在线 presence 过滤：测试脚本常见的 `vt-test-device` / `guest_<hex>`
    等非标准值不计为真实浏览器。仅此判定，不作为鉴权或限流依据。
    """
    return bool(STANDARD_GUEST_DEVICE_ID_PATTERN.fullmatch(str(raw_value or "").strip()))


# ─── 游客 UID 构建 ───
def _build_guest_uid(ip: str, user_agent: str, guest_device_id: str) -> str:
    # 身份种子只含 device_id：IP/UA 不参与哈希，避免同一访客因网络切换
    # （WiFi↔蜂窝）或代理出口变化被拆成多个在线身份（V3.5.25 在线统计修正）。
    # device_id 缺失时退化为随机一次性身份（仅当前请求有效，不合并他人也不持久）。
    #
    # ⚠️ V3.7.6 起本函数仅保留给**在线 presence 去重**（realtime_stats.device_presence_id）
    # 与历史兼容路径。配额桶派生请勿使用本函数（device_id 客户端可轮换 → 配额可绕）：
    # 无 token 请求统一走 `_derive_uid_from_ip_ua`（确定性桶），有 token 走验签 uid；
    # 游客身份签发走 `/auth/guest/session`（受签发限频约束）。
    seed_device_id = _normalize_guest_device_id(guest_device_id)
    if not seed_device_id:
        seed_device_id = secrets.token_urlsafe(10)

    digest = hashlib.sha256(f"guest|{seed_device_id}".encode("utf-8")).hexdigest()
    return f"guest_{digest[:16]}"


def _derive_uid_from_ip_ua(ip: str, user_agent: str) -> str:
    """无 token 请求的确定性配额桶：H(身份IP | UA)。

    V3.7.6 游客身份治理核心派生：device_id **不参与**桶派生——轮换
    X-Guest-Device-Id 不再产生新桶；伪造成本抬升为「需同时轮换出口 IP 与 UA」。
    IP 须传 `_extract_identity_ip` 的结果（XFF 最右侧公网跳），不要传展示用首跳。
    """
    digest = hashlib.sha256(
        f"guestip|{str(ip or '').strip()}|{str(user_agent or '').strip()}".encode("utf-8")
    ).hexdigest()
    return f"guest_{digest[:16]}"


def _extract_identity_ip(request: Request) -> str:
    """身份派生用客户端 IP：取 X-Forwarded-For **最右侧公网跳**。

    部署链：客户端 → HF 边缘代理 → 容器内网代理 → uvicorn。XFF 按经过的
    代理从左向右追加：HF 边缘追加真实用户 IP，内网代理再追加一跳后末跳
    就变成内网 IP——取末跳等于取「离容器最近的代理」，不是用户（V3.7.16
    修复：此前取末跳导致全站用户共用身份 IP 10.16.1.43，同 UA 撞桶、
    轮换 UA 绕过签发限频）。
    因此从右向左跳过私网/保留/回环等非公网跳，取第一个公网 IP：
    客户端只能在链首塞假 IP（左侧），最右侧公网跳是最后一个可信代理
    追加的真实用户 IP，无法由请求方伪造。

    回退顺序：XFF 最右侧公网跳 → request.client.host（仅当其为公网 IP，
    覆盖无代理直连）→ ""（全链皆私网/无可用 IP 时返回空串，调用方
    不再把内网代理 IP 当作身份；生产 HF 链恒有公网跳）。

    与展示用 `_extract_client_ip` 的区别：不读客户端可写的 `X-Client-IP`，
    不取 XFF 首跳。仅用于游客桶派生 / 签发限频键等反滥用场景；展示、审计
    仍走 `_extract_client_ip`。
    """
    forwarded = str(request.headers.get("X-Forwarded-For") or "")
    if forwarded:
        hops = [hop.strip() for hop in forwarded.split(",") if hop.strip()]
        for hop in reversed(hops):
            valid_ip = _first_valid_ip(hop)
            if valid_ip and not is_private_client_ip(valid_ip):
                return valid_ip
    direct = _first_valid_ip(str(getattr(request.client, "host", "") or ""))
    if direct and not is_private_client_ip(direct):
        return direct
    # V3.7.15：空串会让所有同 UA 请求落入同一配额/签发桶。生产 HF 链不应
    # 命中此分支；命中即说明代理链假设被破坏，记 warning 便于监控告警。
    logger.warning(
        "[identity-ip] 未找到公网跳，游客将共用配额桶；检查 XFF 代理链配置: "
        "xff=%r direct=%r",
        forwarded[:200],
        str(getattr(request.client, "host", "") or "")[:64],
    )
    return ""


# ─── 角色标准化 ───
def normalize_role(raw_role: Optional[str], username: Optional[str]) -> str:
    """角色标准化：仅以账号身份决定权限，不信任数据库中的管理员角色字段。"""
    lowered_username = str(username or "").strip().lower()
    lowered_role = str(raw_role or "").strip().lower()

    if lowered_username == ADMIN_USERNAME:
        return ROLE_ADMIN

    if lowered_username == GUEST_USERNAME or lowered_role == ROLE_GUEST:
        return ROLE_GUEST

    return ROLE_REGISTERED


# ─── 配额主体解析 ───
def resolve_quota_subject(
    username: Optional[str],
    role: Optional[str],
    guest_uid: Optional[str] = None,
) -> str:
    resolved_username = str(username or "").strip()
    normalized_role = normalize_role(role, resolved_username)

    if normalized_role == ROLE_GUEST:
        normalized_guest_uid = str(guest_uid or "").strip()
        if normalized_guest_uid:
            return normalized_guest_uid

    return resolved_username or "unknown"


# ─── 角色配额映射 ───
def get_role_daily_quota(role: Optional[str]) -> Optional[int]:
    """从 system_config 读取每日 API 配额，fallback 到硬编码常量。

    V3.7.26：入参必须是已由 normalize_role 归一化的角色（或 ROLE_* 常量），
    此处不得再调用 normalize_role(role, None)——后者仅以 username 判定 admin，
    对已归一化的 "admin" 字符串会二次降级为 registered，导致管理员额度错配为
    注册用户额度。所有调用点（quota / api_management）传入的均是归一化结果。
    """
    normalized = str(role or "").strip().lower()
    try:
        from .system_config import _get_system_config_value_sync
        if normalized == ROLE_ADMIN:
            raw = _get_system_config_value_sync("api_admin_daily_quota", "")
            return max(1, int(raw)) if raw else max(1, int(ADMIN_DAILY_API_QUOTA))
        if normalized == ROLE_GUEST:
            raw = _get_system_config_value_sync("api_guest_daily_quota", "")
            return max(1, int(raw)) if raw else max(1, int(GUEST_DAILY_API_QUOTA))
        if normalized == ROLE_REGISTERED:
            raw = _get_system_config_value_sync("api_registered_daily_quota", "")
            return max(1, int(raw)) if raw else max(1, int(REGISTERED_DAILY_API_QUOTA))
    except (ValueError, TypeError, Exception):
        pass
    if normalized == ROLE_ADMIN:
        return max(1, int(ADMIN_DAILY_API_QUOTA))
    if normalized == ROLE_GUEST:
        return max(1, int(GUEST_DAILY_API_QUOTA))
    if normalized == ROLE_REGISTERED:
        return max(1, int(REGISTERED_DAILY_API_QUOTA))
    return None


# ─── 输入规范化函数 ───
def _normalize_username(raw_username: Optional[str]) -> str:
    return str(raw_username or "").strip()


def _normalize_display_name(raw_display_name: Optional[str]) -> str:
    """规范化昵称：去除首尾空白、压缩中间空白并截断到 40 字符。"""
    value = re.sub(r"\s+", " ", str(raw_display_name or "").strip())
    if len(value) > 40:
        value = value[:40].strip()
    return value


def _normalize_avatar_index(raw_avatar_index: Any) -> int:
    try:
        value = int(raw_avatar_index)
    except Exception:
        return 0

    if value < 0:
        return 0

    if value > MAX_AVATAR_INDEX:
        return MAX_AVATAR_INDEX

    return value


def _huggingface_base_url() -> str:
    """
    从已登记的 HUGGINGFACE_OAUTH_PROFILE_URL 推导 HF 站点基址（scheme://netloc）。
    复用配置 key，避免新增登记项与硬编码域名；配置异常时返回空串。
    """
    profile_url = get_str("HUGGINGFACE_OAUTH_PROFILE_URL")
    try:
        parsed = urlsplit(profile_url)
    except Exception:
        return ""
    if parsed.scheme.lower() not in {"http", "https"} or not parsed.netloc:
        return ""
    return f"{parsed.scheme.lower()}://{parsed.netloc}"


def _normalize_avatar_url(raw_avatar_url: Any, provider: str = "") -> str:
    """
    规范化第三方头像 URL 为前端可直接渲染的绝对地址。

    参数：
    - raw_avatar_url: OAuth provider 返回的头像地址
    - provider: provider 标识，仅 huggingface 需要补全相对路径

    返回：
    - http(s) 绝对 URL 原样返回；HF 相对路径按站点基址补全；
      无 provider 基址的相对路径与其它协议一律返回空串（维持前端协议白名单防线）。

    核心逻辑：HF whoami-v2 的 avatarUrl 可能是 /avatars/xxx.svg 相对路径，
    必须补全为 https://huggingface.co/avatars/xxx.svg 才能被前端 <img> 加载。
    """
    value = str(raw_avatar_url or "").strip()
    if not value:
        return ""
    lowered = value.lower()
    if lowered.startswith("http://") or lowered.startswith("https://"):
        return value
    if value.startswith("//"):
        return f"https:{value}"
    if value.startswith("/") and str(provider or "").strip().lower() == "huggingface":
        base = _huggingface_base_url()
        if base:
            return f"{base}{value}"
    return ""


def _normalize_default_basemap(raw_value: Any) -> str:
    value = str(raw_value or "").strip()
    if not value:
        return ""

    if len(value) > 80:
        value = value[:80]

    if re.fullmatch(r"[A-Za-z0-9_.:-]{1,80}", value):
        return value

    compact = re.sub(r"[^A-Za-z0-9_.:-]", "", value)
    return compact[:80]


def _normalize_language(raw_value: Any) -> str:
    value = str(raw_value or "").strip()
    if not value:
        return DEFAULT_USER_LANGUAGE

    token = value.replace("_", "-").lower()
    return SUPPORTED_USER_LANGUAGES.get(token, DEFAULT_USER_LANGUAGE)


def _normalize_unit_system(raw_value: Any) -> str:
    value = str(raw_value or "").strip().lower()
    if not value:
        return DEFAULT_USER_UNIT_SYSTEM
    return SUPPORTED_UNIT_SYSTEMS.get(value, DEFAULT_USER_UNIT_SYSTEM)


def _normalize_preferred_agent_model(raw_value: Any) -> str:
    value = str(raw_value or "").strip()
    if not value:
        return ""
    return value[:160]


def _safe_username_for_path(username: str) -> str:
    compact = re.sub(r"[^A-Za-z0-9_.-]", "_", str(username or "").strip())
    compact = compact.strip("._-")
    return compact[:64] or "user"


def _default_preferences() -> Dict[str, str]:
    return {
        "default_basemap": "",
        "language": DEFAULT_USER_LANGUAGE,
        "unit_system": DEFAULT_USER_UNIT_SYSTEM,
        "preferred_agent_model": "",
    }


# ─── 注册校验 ───
def _validate_register_payload(username: str, password: str) -> None:
    lowered = username.lower()

    if lowered in RESERVED_USERNAMES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="该用户名为保留账号，请更换用户名",
        )

    # V3.7.12 Code Review：游客 username 统一为 guest_<id>；若允许注册同形名字，
    # 注销/改密按 username 删会话会连带撤销真实游客会话，且 admin 在线判定按
    # guest_ 前缀识别身份也会混淆。前缀整体保留，避免撞名与角色串味。
    if lowered.startswith("guest_"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="该用户名前缀为系统保留，请更换用户名",
        )

    if not USERNAME_PATTERN.fullmatch(username):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="用户名仅支持字母、数字、下划线，长度 3-24 位",
        )

    if not PASSWORD_PATTERN.fullmatch(password):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="密码需包含字母和数字，长度 6-64 位",
        )


def _validate_display_name(display_name: str) -> None:
    """校验昵称。昵称只承担展示职责，允许重复，但不能为空或包含控制字符。"""
    if not display_name:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="昵称不能为空",
        )

    if len(display_name) > 40:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="昵称长度不能超过 40 个字符",
        )

    if DISPLAY_NAME_CONTROL_PATTERN.search(display_name):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="昵称不能包含控制字符",
        )


def _validate_password(password: str, field_name: str = "密码") -> None:
    """统一校验登录注册密码规则。"""
    if not PASSWORD_PATTERN.fullmatch(password):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"{field_name}需包含字母和数字，长度 6-64 位",
        )


# ─── 请求工具函数 ───
def _first_valid_ip(raw_value: object) -> str:
    """从逗号分隔的头部值里取第一个合法 IP；非法内容返回空串。

    仅做格式收敛，不构成信任判断：这些头部由客户端可写，任何取值都能被伪造。
    """
    for candidate in str(raw_value or "").split(","):
        text = candidate.strip()
        if not text:
            continue
        # 兼容 "1.2.3.4:5678" 形式；IPv6 含多个冒号，不按端口切分
        if text.count(":") == 1 and "." in text:
            text = text.split(":", 1)[0]
        try:
            return str(ipaddress.ip_address(text))
        except ValueError:
            continue
    return ""


def _extract_client_ip(request: Request) -> str:
    """提取客户端 IP，仅用于展示、审计与游客身份派生。

    ⚠️ 不是信任边界：`X-Client-IP` / `X-Forwarded-For` / `X-Real-IP` 全部由客户端
    可写，取值可任意伪造。因此**任何鉴权或限流决策都不得只依赖本函数的结果**——
    登录失败节流以账号维度为主（见 `throttle.py`），IP 仅作次级约束。
    """
    # 优先级 1: 前端主动上报的公网 IP（解决 Docker 环境 request.client.host 是容器网关 IP 的问题）
    client_ip = _first_valid_ip(request.headers.get("X-Client-IP", ""))
    if client_ip:
        return client_ip

    # 优先级 2: 反向代理设置的 X-Forwarded-For
    forwarded = _first_valid_ip(request.headers.get("X-Forwarded-For", ""))
    if forwarded:
        return forwarded

    # 优先级 3: 反向代理设置的 X-Real-IP
    real_ip = _first_valid_ip(request.headers.get("X-Real-IP", ""))
    if real_ip:
        return real_ip

    # 优先级 4: 直连 IP（Docker 环境下为容器网关 IP，非真实用户 IP）
    return str(getattr(request.client, "host", "unknown") or "unknown")


def _extract_token(request: Request) -> str:
    """
    从请求中提取会话 token（仅接受 Authorization / X-Auth-Token header）。

    注意（V3.5.19）：曾支持 query param 传 token 以适配 SSE，但完整会话 token
    出现在 URL 会进入代理 access log / 浏览器历史，泄漏面过大；SSE 已改为
    一次性短时 ticket（见 api/realtime_stats.py），此处不再接受 query token。
    """
    auth_header = str(request.headers.get("Authorization", "")).strip()
    if auth_header.lower().startswith("bearer "):
        token = auth_header.split(" ", 1)[1].strip()
        if token:
            return token

    header_token = str(request.headers.get("X-Auth-Token", "")).strip()
    if header_token:
        return header_token

    return ""


def _normalize_binary_flag(raw_value: Any, fallback: str = "0") -> str:
    raw = str(raw_value or "").strip().lower()
    if raw in {"1", "true"}:
        return "1"
    if raw in {"0", "false"}:
        return "0"
    return "1" if fallback == "1" else "0"


# V3.7.6 备注：原 `_is_guest_allow_request`（s=1 / 设备头访客放行判定）已随
# require_login fail-closed 改造删除——游客可达性现由端点显式声明的
# require_api_access_or_guest(_noconsume) 依赖表达，不再有全局旁路开关。


# ─── 管理员密码常量 ───
# 开发兜底密码 DEV_DEFAULT_ADMIN_PASSWORD 单源于 config/catalog.py（经 config/load.py 消费）。


def _get_admin_password() -> str:
    """获取管理员密码（统一 loader）。

    优先级：
    1. L3 SUPER_USER（HF Secrets / 本地未提交 .env） → 直接使用
    2. 开发环境（APP_ENV=development 等） → DEV_DEFAULT_ADMIN_PASSWORD
    3. 其他情况 → 返回空字符串，管理员登录被禁用（日志已说明缺哪项）
    """
    return get_settings().get_admin_password()


# ─── 邮箱验证码常量 ───
VERIFICATION_CODE_LENGTH = 6
VERIFICATION_CODE_EXPIRE_MINUTES = 5
VERIFICATION_RATE_LIMIT_SECONDS = 30
VERIFICATION_DAILY_LIMIT = 10
VERIFICATION_MAX_ATTEMPTS = 5

# 邮箱格式校验正则
EMAIL_PATTERN = re.compile(r"^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}$")

# 验证码用途枚举
VERIFICATION_PURPOSES = {"register", "reset_password", "bind_email"}


def _normalize_email(raw_email: Optional[str]) -> str:
    """
    规范化邮箱地址：去空格、转小写、截断超长输入。

    参数：
    - raw_email: 原始邮箱字符串

    返回：
    - 规范化后的邮箱地址，无效时返回空字符串
    """
    value = str(raw_email or "").strip().lower()
    if not value:
        return ""
    if len(value) > 120:
        value = value[:120]
    if EMAIL_PATTERN.fullmatch(value):
        return value
    return ""


def _validate_email(email: str) -> None:
    """
    校验邮箱格式，无效时抛出 HTTP 400 异常。

    参数：
    - email: 已规范化的邮箱地址
    """
    if not email or not EMAIL_PATTERN.fullmatch(email):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="请输入有效的邮箱地址",
        )


def _validate_verification_purpose(purpose: str) -> None:
    """
    校验验证码用途，无效时抛出 HTTP 400 异常。

    参数：
    - purpose: 用途标识
    """
    if purpose not in VERIFICATION_PURPOSES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"无效的验证码用途: {purpose}",
        )
