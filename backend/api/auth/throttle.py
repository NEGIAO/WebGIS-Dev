"""
认证短周期节流（进程内滑动窗口，单 worker 部署适用）。

参数全部走 L1 环境变量（登记于 `backend/config/catalog.py` 与 `deploy/.env.example`），
启动时读取一次，修改后需重启服务：
- LOGIN_THROTTLE_ACCOUNT_MAX_FAILURES  账号维度失败阈值（默认 5）
- LOGIN_THROTTLE_IP_MAX_FAILURES       IP 维度失败阈值（默认 30）
- LOGIN_THROTTLE_WINDOW_SECONDS        统计窗口（默认 60 秒）
- LOGIN_THROTTLE_LOCK_SECONDS          触发后的锁定时长（默认 60 秒）

设计取舍：
- 不落库：登录失败状态是短周期、可重建的；建表属数据库结构变更（L3）。
  当前镜像以单进程 uvicorn 运行（`deploy/Dockerfile` 的 start.sh 无 --workers），
  进程内计数即为全局计数；若将来改为多 worker，需换成共享存储。
- 账号维度优先：请求头里的 IP（X-Client-IP / X-Forwarded-For）可由客户端任意
  伪造，只按 IP 限流等于没有限流。账号名是攻击者必须命中的目标，无法靠改头绕过。
- IP 维度仅作次级约束：压制单源批量撞库，阈值显著高于账号维度。

对外接口：
- check_login_allowed(account, ip) -> (allowed, retry_after_seconds, reason)
- record_login_failure(account, ip) -> None
- clear_login_failures(account) -> None
- try_acquire_send_code(ip) -> (allowed, retry_after_seconds)，独立发码请求桶
"""

import math
import threading
import time
from typing import Dict, List, Tuple

from config import get_int

# ─── 可配置阈值（L1 环境变量）───
ACCOUNT_MAX_FAILURES = get_int("LOGIN_THROTTLE_ACCOUNT_MAX_FAILURES", 5, minimum=1, maximum=1000)
IP_MAX_FAILURES = get_int("LOGIN_THROTTLE_IP_MAX_FAILURES", 30, minimum=1, maximum=10000)
WINDOW_SECONDS = get_int("LOGIN_THROTTLE_WINDOW_SECONDS", 60, minimum=5, maximum=86400)
LOCK_SECONDS = get_int("LOGIN_THROTTLE_LOCK_SECONDS", 60, minimum=5, maximum=86400)
SEND_CODE_MAX_REQUESTS = get_int("SEND_CODE_IP_MAX_REQUESTS", 5, minimum=1, maximum=1000)
SEND_CODE_WINDOW_SECONDS = get_int("SEND_CODE_IP_WINDOW_SECONDS", 60, minimum=1, maximum=86400)

# 桶数量上限，超过后清理陈旧条目，避免长期运行内存缓慢增长
_MAX_TRACKED_BUCKETS = 20000

_lock = threading.Lock()
_buckets: Dict[str, Dict[str, object]] = {}
_send_code_buckets: Dict[str, List[float]] = {}


def try_acquire_send_code(ip: str) -> Tuple[bool, int]:
    """原子获取一次发码请求名额，返回是否允许与 Retry-After 秒数。

    与登录失败桶完全独立，仅按身份 IP 分桶；无公网身份 IP 时共用保守桶。
    调用方负责受控代理链的 IP 提取。本进程状态适用于当前单 worker 部署。
    被拒请求不续长窗口，活动桶容量耗尽时拒绝新桶而非淘汰活动限额。
    """
    key = str(ip or "").strip() or "unknown"
    with _lock:
        now = _now()
        cutoff = now - SEND_CODE_WINDOW_SECONDS
        if key not in _send_code_buckets and len(_send_code_buckets) >= _MAX_TRACKED_BUCKETS:
            stale = [name for name, stamps in _send_code_buckets.items()
                     if not stamps or stamps[-1] <= cutoff]
            for name in stale:
                _send_code_buckets.pop(name, None)
            if len(_send_code_buckets) >= _MAX_TRACKED_BUCKETS:
                return False, SEND_CODE_WINDOW_SECONDS
        stamps = [stamp for stamp in _send_code_buckets.get(key, []) if stamp > cutoff]
        if len(stamps) >= SEND_CODE_MAX_REQUESTS:
            _send_code_buckets[key] = stamps
            return False, max(1, min(SEND_CODE_WINDOW_SECONDS,
                                    math.ceil(stamps[0] + SEND_CODE_WINDOW_SECONDS - now)))
        stamps.append(now)
        _send_code_buckets[key] = stamps
    return True, 0


def _now() -> float:
    """单调时钟，避免系统时间回拨导致窗口判断错乱。"""
    return time.monotonic()


def _account_key(account: str) -> str:
    return f"acct:{account}"


def _ip_key(ip: str) -> str:
    return f"ip:{ip}"


def _prune_failures(bucket: Dict[str, object], window_seconds: int) -> List[float]:
    """丢弃窗口外的失败时间戳，返回窗口内的列表。"""
    cutoff = _now() - window_seconds
    raw = bucket.get("fails") or []
    fails = [float(t) for t in raw if float(t) >= cutoff]
    bucket["fails"] = fails
    return fails


def _check_bucket(key: str, max_failures: int) -> Tuple[bool, int, str]:
    """检查单个维度是否放行；达到阈值时就地升级为锁定。"""
    bucket = _buckets.get(key)
    if not bucket:
        return True, 0, ""

    now = _now()
    locked_until = float(bucket.get("locked_until") or 0.0)
    if locked_until > now:
        return False, int(locked_until - now) + 1, "locked"

    fails = _prune_failures(bucket, WINDOW_SECONDS)
    if len(fails) >= max_failures:
        bucket["locked_until"] = now + LOCK_SECONDS
        return False, LOCK_SECONDS, "window_exceeded"

    return True, 0, ""


def _record_bucket(key: str, max_failures: int) -> None:
    """记一次失败；达到阈值立即上锁。"""
    bucket = _buckets.setdefault(key, {"fails": [], "locked_until": 0.0})
    fails = _prune_failures(bucket, WINDOW_SECONDS)
    fails.append(_now())
    bucket["fails"] = fails
    if len(fails) >= max_failures:
        bucket["locked_until"] = _now() + LOCK_SECONDS


def _sweep_if_needed() -> None:
    """桶数量超限时清理过期且未锁定的条目（调用方需持锁）；仍超限则淘汰最早失效条目。"""
    if len(_buckets) <= _MAX_TRACKED_BUCKETS:
        return
    now = _now()
    cutoff = now - WINDOW_SECONDS
    stale = [
        key
        for key, bucket in _buckets.items()
        if float(bucket.get("locked_until") or 0.0) <= now
        and (not bucket.get("fails") or max(bucket["fails"]) < cutoff)
    ]
    for key in stale:
        _buckets.pop(key, None)
    if len(_buckets) > _MAX_TRACKED_BUCKETS:
        # 硬上限保护：按最近活跃时间淘汰最旧条目
        ordered = sorted(
            _buckets.items(),
            key=lambda kv: max(
                float(kv[1].get("locked_until") or 0.0),
                max(kv[1]["fails"]) if kv[1].get("fails") else 0.0,
            ),
        )
        drop_count = len(_buckets) - _MAX_TRACKED_BUCKETS
        for key, _ in ordered[:drop_count]:
            _buckets.pop(key, None)


def check_login_allowed(account: str, ip: str) -> Tuple[bool, int, str]:
    """判断本次登录尝试是否放行。

    参数：
    - account: 规范化后的账号（小写）；空串表示无法确定目标账号，仅按 IP 判。
    - ip: 客户端 IP；空串表示不参与判定。

    返回：
    - (allowed, retry_after_seconds, reason)；被拒时 reason 为 locked / window_exceeded。
    """
    normalized_account = str(account or "").strip().lower()
    client_ip = str(ip or "").strip()

    with _lock:
        _sweep_if_needed()

        if normalized_account:
            allowed, retry_after, reason = _check_bucket(
                _account_key(normalized_account), ACCOUNT_MAX_FAILURES
            )
            if not allowed:
                return False, retry_after, reason

        if client_ip:
            allowed, retry_after, reason = _check_bucket(_ip_key(client_ip), IP_MAX_FAILURES)
            if not allowed:
                return False, retry_after, reason

    return True, 0, ""


def record_login_failure(account: str, ip: str) -> None:
    """记录一次登录失败（账号维度 + IP 维度）。"""
    normalized_account = str(account or "").strip().lower()
    client_ip = str(ip or "").strip()

    with _lock:
        _sweep_if_needed()
        if normalized_account:
            _record_bucket(_account_key(normalized_account), ACCOUNT_MAX_FAILURES)
        if client_ip:
            _record_bucket(_ip_key(client_ip), IP_MAX_FAILURES)


def clear_login_failures(account: str) -> None:
    """登录成功后清空该账号的失败计数（不清 IP 维度，避免顺带放过同源其他人的失败）。"""
    normalized_account = str(account or "").strip().lower()
    if not normalized_account:
        return
    with _lock:
        _buckets.pop(_account_key(normalized_account), None)
