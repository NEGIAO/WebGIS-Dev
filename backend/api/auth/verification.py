"""
验证码生成、存储、校验与频率限制。

核心逻辑：
- 使用 secrets 模块安全生成 6 位数字验证码
- 验证码存入 SQLite email_verification_codes 表
- 支持频率限制（60秒/次，每天10次）和暴力破解防护（最多5次尝试）
"""

import logging
import secrets
from datetime import timedelta
from typing import Any, Dict, Optional

from .db import _db_connection, _iso, _utc_now
from .constants import (
    VERIFICATION_CODE_LENGTH,
    VERIFICATION_CODE_EXPIRE_MINUTES,
    VERIFICATION_RATE_LIMIT_SECONDS,
    VERIFICATION_DAILY_LIMIT,
    VERIFICATION_MAX_ATTEMPTS,
)

logger = logging.getLogger(__name__)


def generate_code() -> str:
    """
    安全生成数字验证码。

    返回：
    - 固定长度的数字字符串（如 "038274"）
    """
    upper_bound = 10 ** VERIFICATION_CODE_LENGTH
    code_num = secrets.randbelow(upper_bound)
    return str(code_num).zfill(VERIFICATION_CODE_LENGTH)


def store_code(
    email: str,
    code: str,
    purpose: str,
    username: Optional[str] = None,
) -> bool:
    """
    将验证码存入数据库。

    参数：
    - email: 目标邮箱地址
    - code: 6 位数字验证码
    - purpose: 用途标识（register/reset_password/bind_email）
    - username: 关联用户名（注册时填充）

    返回：
    - True 存储成功
    """
    now = _utc_now()
    expires_at = _iso(now + timedelta(minutes=VERIFICATION_CODE_EXPIRE_MINUTES))
    created_at = _iso(now)

    try:
        with _db_connection() as conn:
            conn.execute(
                """
                INSERT INTO email_verification_codes
                    (email, code, purpose, username, attempt_count, expires_at, used, created_at)
                VALUES (?, ?, ?, ?, 0, ?, 0, ?)
                """,
                (email.lower().strip(), code, purpose, username, expires_at, created_at),
            )
            conn.commit()
        return True
    except Exception as e:
        logger.error("验证码存储失败: %s", str(e), exc_info=True)
        return False


def rate_limit_check(email: str) -> Dict[str, Any]:
    """
    频率限制检查。

    规则：
    1. 同一邮箱 30 秒内仅允许发送 1 次（不限 used / 是否过期）
    2. 同一邮箱每天最多发送 10 次（统计当日全部发送记录，不因过期或已使用绕过）

    副作用：顺带清理早于今日零点的历史验证码记录，防止表膨胀且保留当日计数。

    参数：
    - email: 目标邮箱地址

    返回：
    - allowed: bool 是否允许发送
    - message: str 提示信息
    - retry_after: int 需等待的秒数（仅在不允许时有值）
    """
    normalized_email = email.lower().strip()
    now = _utc_now()
    now_iso = _iso(now)
    cutoff_60s = _iso(now - timedelta(seconds=VERIFICATION_RATE_LIMIT_SECONDS))
    today_start = _iso(now.replace(hour=0, minute=0, second=0, microsecond=0))

    with _db_connection() as conn:
        # 仅清理早于今日零点的历史记录：若按 expires_at(5分钟) 清理会导致每日 10 次上限被绕过
        conn.execute(
            "DELETE FROM email_verification_codes WHERE created_at < ? AND expires_at < ?",
            (today_start, now_iso),
        )
        conn.commit()

        # 检查 30 秒内是否有发送记录（不限 used / 是否过期）：
        # 已验证成功或已被暴力破解作废的码同样占用节流窗口，
        # 否则「先把码烧成 used=1，再立即重发」可绕过 30 秒节流对目标邮箱刷验证码。
        count_recent = conn.execute(
            """
            SELECT COUNT(*) as cnt FROM email_verification_codes
            WHERE email = ? AND created_at > ?
            """,
            (normalized_email, cutoff_60s),
        ).fetchone()

        if count_recent and dict(count_recent).get("cnt", 0) > 0:
            return {
                "allowed": False,
                "message": f"验证码发送过于频繁，请 {VERIFICATION_RATE_LIMIT_SECONDS} 秒后再试",
                "retry_after": VERIFICATION_RATE_LIMIT_SECONDS,
            }

        # 检查每日发送上限（统计今日全部发送记录，防止通过 5 分钟过期或消费后刷爆日限额）
        count_today = conn.execute(
            """
            SELECT COUNT(*) as cnt FROM email_verification_codes
            WHERE email = ? AND created_at >= ?
            """,
            (normalized_email, today_start),
        ).fetchone()

        if count_today and dict(count_today).get("cnt", 0) >= VERIFICATION_DAILY_LIMIT:
            return {
                "allowed": False,
                "message": f"今日验证码发送次数已达上限（{VERIFICATION_DAILY_LIMIT} 次），请明天再试",
                "retry_after": 0,
            }

    return {"allowed": True, "message": "", "retry_after": 0}


def rate_limit_check_for_verify(email: str, purpose: str) -> Dict[str, Any]:
    """
    验证码校验频率限制（防止暴力破解）。

    规则：同一邮箱同一用途，1 分钟内最多尝试 5 次。

    参数：
    - email: 目标邮箱地址
    - purpose: 用途标识

    返回：
    - allowed: bool 是否允许验证
    - message: str 提示信息
    """
    normalized_email = email.lower().strip()
    cutoff_60s = _iso(_utc_now() - timedelta(seconds=60))

    with _db_connection() as conn:
        row = conn.execute(
            """
            SELECT SUM(attempt_count) as total FROM email_verification_codes
            WHERE email = ? AND purpose = ? AND created_at > ?
            """,
            (normalized_email, purpose, cutoff_60s),
        ).fetchone()

        total = int(dict(row).get("total") or 0) if row else 0
        if total >= VERIFICATION_MAX_ATTEMPTS * 2:
            return {
                "allowed": False,
                "message": "验证码校验过于频繁，请 1 分钟后再试",
            }

    return {"allowed": True, "message": ""}


def verify_code(email: str, code: str, purpose: str) -> Dict[str, Any]:
    """
    校验验证码。

    规则：
    1. 查找未过期、未使用的最新验证码
    2. 比对验证码是否匹配
    3. 超过最大尝试次数后验证码失效
    4. 验证成功后标记为已使用

    参数：
    - email: 目标邮箱地址
    - code: 用户输入的验证码
    - purpose: 用途标识

    返回：
    - valid: bool 是否验证通过
    - message: str 提示信息
    - username: str 验证关联的用户名（注册时有值）
    """
    normalized_email = email.lower().strip()
    now_iso = _iso(_utc_now())

    with _db_connection() as conn:
        # 查找最新的未使用且未过期的验证码
        row = conn.execute(
            """
            SELECT id, code, attempt_count, username, expires_at, used
            FROM email_verification_codes
            WHERE email = ? AND purpose = ? AND used = 0 AND expires_at > ?
            ORDER BY created_at DESC
            LIMIT 1
            """,
            (normalized_email, purpose, now_iso),
        ).fetchone()

        if not row:
            return {
                "valid": False,
                "message": "验证码已过期或不存在，请重新发送",
                "username": None,
            }

        record = dict(row)
        record_id = record["id"]
        stored_code = str(record["code"])
        attempt_count = int(record.get("attempt_count", 0))
        associated_username = record.get("username")

        # 检查尝试次数
        if attempt_count >= VERIFICATION_MAX_ATTEMPTS:
            # 【安全】尝试次数耗尽时删除该记录使其彻底作废，禁止置 used=1。
            # 原因：used=1 是「验证成功」的唯一凭据——is_email_verified_for_purpose
            # 据此在注册/绑定流程放行免二次校验；若暴力破解耗尽也置 used=1，
            # 攻击者只需对他人邮箱连发 6 次错误码把码「烧成」used=1，即可免验证码注册占用该邮箱。
            conn.execute(
                "DELETE FROM email_verification_codes WHERE id = ?",
                (record_id,),
            )
            conn.commit()
            return {
                "valid": False,
                "message": f"验证码已失效（尝试次数超过 {VERIFICATION_MAX_ATTEMPTS} 次），请重新发送",
                "username": None,
            }

        # 增加尝试次数
        conn.execute(
            "UPDATE email_verification_codes SET attempt_count = attempt_count + 1 WHERE id = ?",
            (record_id,),
        )
        conn.commit()

        # 比对验证码：编码为 bytes 再比较。secrets.compare_digest 收到含非 ASCII 的
        # str（如全角数字"１２３４５６"，可通过 6 位长度校验）会抛 TypeError → 500；
        # bytes 比较等长时间且不受字符集影响，非法输入统一按「验证码错误」处理。
        if not secrets.compare_digest(stored_code.encode("utf-8"), code.strip().encode("utf-8")):
            remaining = VERIFICATION_MAX_ATTEMPTS - attempt_count - 1
            return {
                "valid": False,
                "message": f"验证码错误，还可尝试 {remaining} 次",
                "username": None,
            }

        # 验证成功，标记为已使用
        conn.execute(
            "UPDATE email_verification_codes SET used = 1 WHERE id = ?",
            (record_id,),
        )
        conn.commit()

        return {
            "valid": True,
            "message": "验证成功",
            "username": associated_username,
        }


def delete_unused_codes(email: str, purpose: str) -> bool:
    """
    删除指定邮箱和用途的所有未使用验证码记录。

    用于邮件发送失败时清理已存储的验证码，
    避免频率限制误拦截（数据库中有记录但用户未收到邮件）。

    参数：
    - email: 目标邮箱地址
    - purpose: 用途标识

    返回：
    - True 有记录被删除，False 无记录或删除失败
    """
    normalized_email = email.lower().strip()
    try:
        with _db_connection() as conn:
            cursor = conn.execute(
                """
                DELETE FROM email_verification_codes
                WHERE email = ? AND purpose = ? AND used = 0
                """,
                (normalized_email, purpose),
            )
            conn.commit()
            return cursor.rowcount > 0
    except Exception as e:
        logger.error("验证码记录清理失败: %s", str(e), exc_info=True)
        return False


# 向后兼容别名
delete_latest_code = delete_unused_codes


def is_email_verified_for_purpose(email: str, purpose: str, code: Optional[str] = None) -> bool:
    """
    检查邮箱是否已通过指定用途的验证（用于注册流程中二次确认）。

    参数：
    - email: 目标邮箱地址
    - purpose: 用途标识
    - code: 可选；传入时必须与已验证记录的验证码一致（恒定时间比较），防止免码抢注窗口

    返回：
    - True 已通过验证，False 未验证或验证码不匹配
    """
    normalized_email = email.lower().strip()
    now_iso = _iso(_utc_now())

    with _db_connection() as conn:
        row = conn.execute(
            """
            SELECT id, code FROM email_verification_codes
            WHERE email = ? AND purpose = ? AND used = 1 AND expires_at > ?
            ORDER BY created_at DESC
            LIMIT 1
            """,
            (normalized_email, purpose, now_iso),
        ).fetchone()

    if row is None:
        return False
    if code is not None:
        stored_code = str(row["code"] or "").strip()
        provided_code = str(code or "").strip()
        if not stored_code or not provided_code:
            return False
        return secrets.compare_digest(
            stored_code.encode("utf-8"),
            provided_code.encode("utf-8"),
        )
    return True


def consume_verified_code(email: str, purpose: str, code: str) -> None:
    """注册完成后清理对应的已验证（used=1）记录，防止重用。"""
    normalized_email = email.lower().strip()
    provided_code = str(code or "").strip()
    if not normalized_email or not provided_code:
        return
    with _db_connection() as conn:
        conn.execute(
            "DELETE FROM email_verification_codes WHERE email = ? AND purpose = ? AND used = 1 AND code = ?",
            (normalized_email, purpose, provided_code),
        )
        conn.commit()
