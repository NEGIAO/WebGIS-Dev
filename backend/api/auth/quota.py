"""
API 配额追踪：消耗、快照查询。

配额模型：统一的每日 API 额度池，不同操作消耗不同权重。
  - 普通 API 调用：消耗 1
  - Agent 对话：消耗 1
  - 底图下载：消耗 = ceil(tile_count / tiles_per_unit)

V3.7.26：管理员同样纳入配额池（每日默认 9999，可经 L2 system_config 调整），
不再免扣；此前 admin 在扣减层提前返回、不写 api_usage_daily，导致今日额度恒不变。
"""

from typing import Any, Dict, Optional

from .constants import (
    ROLE_ADMIN,
    ROLE_GUEST,
    ROLE_REGISTERED,
    get_role_daily_quota,
    normalize_role,
)
from .db import _db_connection, _iso, _utc_date_str, _utc_now
from .user import _ensure_user_metric_row_sync

# 默认每份额度可下载的瓦片数（L2 配置，管理员可调）
DEFAULT_TILES_PER_UNIT = 100


def quota_exceeded_detail(quota: Dict[str, Any], role: str) -> Dict[str, Any]:
    """构建 402 配额耗尽响应体（结构化，前端据此给「登录提升额度」引导）。

    与 429 的分工：本 detail 只随 STATUS_QUOTA_EXHAUSTED(402) 返回；
    上游限流仍走 429 且不带 code=QUOTA_EXCEEDED，前端不会混淆。

    Args:
        quota: 预检/扣减返回的配额快照（limit / used / remaining）
        role: 已归一化的角色字符串（不可再传 normalize_role(role, None)，
            该调用只认 username，会把 "admin" 二次降级为 registered）
    """
    limit = quota.get("limit")
    used = quota.get("used")
    remaining = quota.get("remaining")
    normalized_role = str(role or "").strip().lower()

    # 展示口径钳制：管理员下调额度后历史 calls 可能大于新 limit（如 1500/1000），
    # 直接显示「1500/1000」会让用户以为系统算错，统一按「已用不超过上限」呈现。
    if limit is not None and used is not None:
        try:
            used = min(int(used), int(limit))
        except (TypeError, ValueError):
            pass

    if normalized_role == ROLE_GUEST:
        # 游客唯一的自助升级路径是登录/注册，额度提升幅度必须写清楚
        registered_limit = get_role_daily_quota(ROLE_REGISTERED)
        message = (
            f"今日 API 调用额度已用完（{used}/{limit}）。"
            f"登录/注册账号可提升至 {registered_limit} 次/日。"
        )
        can_upgrade = True
    elif normalized_role == ROLE_ADMIN:
        message = (
            f"今日 API 调用额度已用完（{used}/{limit}）。"
            "请明日再试，或在管理后台调整管理员每日额度。"
        )
        registered_limit = None
        can_upgrade = False
    else:
        message = (
            f"今日 API 调用额度已用完（{used}/{limit}）。"
            "请明日再试，或联系管理员提升额度。"
        )
        registered_limit = None
        can_upgrade = False

    return {
        "code": "QUOTA_EXCEEDED",
        "message": message,
        "limit": limit,
        "used": used,
        "remaining": 0 if remaining is None else remaining,
        "role": normalized_role,
        "can_upgrade": can_upgrade,
        "registered_limit": registered_limit,
    }


def _get_tiles_per_unit() -> int:
    """从 L2 system_config 读取每额度瓦片数，默认 100"""
    try:
        from .system_config import _get_system_config_value_sync
        raw = _get_system_config_value_sync("download_tiles_per_unit", "")
        if raw:
            value = int(raw)
            if value > 0:
                return value
    except (ValueError, TypeError, Exception):
        pass
    return DEFAULT_TILES_PER_UNIT


def estimate_download_cost(tile_count: int) -> int:
    """根据瓦片数估算所需额度（tile_count<=0 返回 0，表示仅查询不消耗）"""
    if tile_count <= 0:
        return 0
    tiles_per_unit = _get_tiles_per_unit()
    return max(1, (tile_count + tiles_per_unit - 1) // tiles_per_unit)


def _consume_api_quota_sync(
    username: str,
    role: str,
    quota_subject: Optional[str] = None,
    cost: int = 1,
    action: str = "api_call",
    cap_on_exceed: bool = False,
) -> Dict[str, Any]:
    """消耗 API 配额（支持不同操作消耗不同权重）

    Args:
        username: 用户名
        role: 用户角色
        quota_subject: 配额主体（默认同 username）
        cost: 本次消耗额度（默认 1）
        action: 操作类型（api_call / agent / download），仅用于日志追踪，不影响扣减逻辑
        cap_on_exceed: 为 True 时超限封顶到 daily_limit（适用于「先调用后扣费」的 Agent 路径，
            避免已交付结果白送）；为 False 时（默认，预扣路径）拒绝扣减且保留用户剩余额度不被清空。
    """
    normalized_role = normalize_role(role, username)
    resolved_quota_subject = str(quota_subject or "").strip() or str(username or "").strip() or "unknown"

    # V3.7.26：管理员不再豁免，与其他角色共用同一扣减/封顶链路（默认额度 9999）。
    daily_limit = get_role_daily_quota(normalized_role)
    usage_date = _utc_date_str()
    now_iso = _iso(_utc_now())

    with _db_connection() as conn:
        if not cap_on_exceed and daily_limit is not None:
            cur_row = conn.execute(
                "SELECT calls FROM api_usage_daily WHERE username = ? AND usage_date = ?",
                (resolved_quota_subject, usage_date),
            ).fetchone()
            existing_calls = int((dict(cur_row).get("calls") if cur_row else 0) or 0)
            if existing_calls + cost > daily_limit:
                return {
                    "allowed": False,
                    "limit": daily_limit,
                    "used": min(existing_calls, daily_limit),
                    "remaining": max(0, daily_limit - existing_calls),
                    "usage_date": usage_date,
                    "quota_subject": resolved_quota_subject,
                }

        # 原子递增 + 超限检查：使用单条 SQL 避免 TOCTOU 竞争
        # 先尝试递增，再通过 RETURNING 子句读取当前值（SQLite 3.35+ 支持 RETURNING）
        row = conn.execute(
            """
            INSERT INTO api_usage_daily (username, role, usage_date, calls, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(username, usage_date)
            DO UPDATE SET
                role = excluded.role,
                calls = api_usage_daily.calls + ?,
                updated_at = excluded.updated_at
            RETURNING calls
            """,
            (resolved_quota_subject, normalized_role, usage_date, cost, now_iso, cost),
        ).fetchone()
        current_used = int((dict(row).get("calls") if row else 0) or 0)

        if daily_limit is not None and current_used > daily_limit:
            if cap_on_exceed:
                conn.execute(
                    "UPDATE api_usage_daily SET calls = ?, updated_at = ? WHERE username = ? AND usage_date = ?",
                    (daily_limit, now_iso, resolved_quota_subject, usage_date),
                )
                conn.commit()
                return {
                    "allowed": False,
                    "limit": daily_limit,
                    "used": daily_limit,
                    "remaining": 0,
                    "usage_date": usage_date,
                    "quota_subject": resolved_quota_subject,
                }
            # 预扣并发竞争撞上限：回滚本次递增，不没收用户剩余额度
            conn.rollback()
            reverted_used = min(max(0, current_used - cost), daily_limit)
            return {
                "allowed": False,
                "limit": daily_limit,
                "used": reverted_used,
                "remaining": max(0, daily_limit - reverted_used),
                "usage_date": usage_date,
                "quota_subject": resolved_quota_subject,
            }

        _ensure_user_metric_row_sync(conn, username)
        conn.execute(
            """
            UPDATE user_metrics
            SET total_api_calls = total_api_calls + 1,
                updated_at = ?
            WHERE username = ?
            """,
            (now_iso, username),
        )
        conn.commit()

    remaining = None if daily_limit is None else max(0, daily_limit - current_used)

    return {
        "allowed": True,
        "limit": daily_limit,
        "used": current_used,
        "remaining": remaining,
        "usage_date": usage_date,
        "quota_subject": resolved_quota_subject,
    }


def _precheck_api_quota_sync(
    username: str,
    role: str,
    quota_subject: Optional[str] = None,
    cost: int = 1,
) -> Dict[str, Any]:
    """只读配额预检：判断本次调用的额度是否够用，**不写库、不递增**。

    V3.7.27：所有计费端点在真正扣减前必须先预检，额度不足直接以 402 拦截，
    避免「先写库再回滚」的无谓写入，也让「额度是否够用」成为显式判断而非副作用。

    与 _consume_api_quota_sync 的关系：预检只是快路径，扣减侧仍有原子封顶兜底
    （并发下预检可能同时通过，由 SQL 层保证 used 不超过 limit）。

    Args:
        cost: 本次操作需要的额度（下载按瓦片折算，普通调用为 1）

    Returns:
        配额快照 + sufficient（是否够用）+ required（本次需要多少）
    """
    required = max(1, int(cost))
    snapshot = get_user_quota_snapshot_sync(username, role, quota_subject)
    remaining = snapshot.get("remaining")
    return {
        **snapshot,
        "required": required,
        "sufficient": remaining is None or int(remaining) >= required,
    }


def get_user_quota_snapshot_sync(
    username: str,
    role: str,
    quota_subject: Optional[str] = None,
) -> Dict[str, Any]:
    normalized_role = normalize_role(role, username)
    resolved_quota_subject = str(quota_subject or "").strip() or str(username or "").strip() or "unknown"
    usage_date = _utc_date_str()
    daily_limit = get_role_daily_quota(normalized_role)

    with _db_connection() as conn:
        row = conn.execute(
            "SELECT calls FROM api_usage_daily WHERE username = ? AND usage_date = ?",
            (resolved_quota_subject, usage_date),
        ).fetchone()

    used = int((dict(row).get("calls") if row else 0) or 0)
    remaining = None if daily_limit is None else max(0, daily_limit - used)

    return {
        "limit": daily_limit,
        "used": used,
        "remaining": remaining,
        "usage_date": usage_date,
        "quota_subject": resolved_quota_subject,
    }


def _refund_api_quota_sync(
    username: str,
    role: str,
    amount: int,
    quota_subject: Optional[str] = None,
) -> None:
    """退还 API 配额（用于下载失败/取消时退回预扣额度）

    与 _consume_api_quota_sync 的回滚逻辑保持一致：
    UPDATE ... SET calls = MAX(0, calls - amount)
    """
    if amount <= 0:
        return
    resolved_subject = str(quota_subject or "").strip() or str(username or "").strip() or "unknown"
    usage_date = _utc_date_str()
    now_iso = _iso(_utc_now())
    with _db_connection() as conn:
        conn.execute(
            """
            UPDATE api_usage_daily
            SET calls = MAX(0, calls - ?),
                updated_at = ?
            WHERE username = ? AND usage_date = ?
            """,
            (amount, now_iso, resolved_subject, usage_date),
        )
        conn.commit()
