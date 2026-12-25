# -*- coding: utf-8 -*-
"""坐标往返端点的请求节流（进程内滑动窗口）。

背景：按用户 2026-12-11 决策，`/api/georef/{export,restore}` **不扣下载配额**，
但 `export` 单次最多抓 256 片瓦片、`restore` 要解码最大 8192px 的图片。既无配额
也无节流时，一个登录账号即可把后端当作免费的瓦片抓取 + 图片解码服务（自身 DoS，
同时骚扰上游瓦片源）。本模块只补「频率」这一道闸，不动配额语义。

设计取舍：
- **不落库、不加 L2 配置**：短周期、可重建的状态，进程内计数即可（当前部署是
  单进程 uvicorn，见 `deploy/Dockerfile` 的 start.sh 无 --workers）。改多 worker
  需换共享存储。
- **维度是「配额主体」而非 IP**：请求头里的 IP 可由客户端伪造，只按 IP 限流等于
  没限流；主体（登录 username / 游客 guest_uid）无法靠改头绕过，且与下载配额
  同一口径，便于用户理解「我为什么被拦」。
- **只拦 export / restore**：`estimate` 是纯算术（不请求瓦片、不解码图片），且前端
  框选时以 350ms 防抖反复调用，限流会误伤正常操作。

对外接口：
- `try_acquire(subject)` -> (allowed, retry_after_seconds)
- `reset_subject(subject)` -> None（测试与运维排查用）
"""

from __future__ import annotations

import math
import threading
import time
from typing import Dict, List, Optional, Tuple

from config import get_int

# 每个主体在一个窗口内允许的 export + restore 总次数
MAX_REQUESTS = get_int("GEOREF_RATE_LIMIT_MAX", 12, minimum=1, maximum=1000)
WINDOW_SECONDS = get_int("GEOREF_RATE_LIMIT_WINDOW_SECONDS", 60, minimum=5, maximum=86400)

# 桶数量上限：超过后整体清理已空桶，避免长期运行内存缓慢增长
_MAX_TRACKED_SUBJECTS = 20000

_lock = threading.Lock()
_buckets: Dict[str, List[float]] = {}


def _now() -> float:
    """单调时钟，避免系统时间回拨导致窗口判断错乱。"""
    return time.monotonic()


def _sweep_if_needed(now: float) -> None:
    """桶数量过多时丢弃窗口内已无请求的主体（调用方须持有 _lock）。"""
    if len(_buckets) <= _MAX_TRACKED_SUBJECTS:
        return
    cutoff = now - WINDOW_SECONDS
    stale = [key for key, stamps in _buckets.items() if not stamps or stamps[-1] < cutoff]
    for key in stale:
        _buckets.pop(key, None)


def try_acquire(subject: str, max_requests: Optional[int] = None) -> Tuple[bool, int]:
    """尝试为一次 export / restore / vectorize 请求占用一个配额位。

    Args:
        subject: 配额主体（登录 username 或游客 guest_uid，可附加子桶后缀）。
        max_requests: 可选覆盖单窗口上限；为 `None` 时沿用全局 `MAX_REQUESTS`。

    Returns:
        `(allowed, retry_after_seconds)`。`allowed=False` 时第二项为建议的等待秒数
        （≥1），供响应头 `Retry-After` 与前端文案使用。

    核心逻辑：滑动窗口内保留最近 limit 次时间戳；未超限则记录本次并放行，
    超限则不记录、按最老一条时间戳推算还需等待多久。
    """
    key = str(subject or "").strip() or "anonymous"
    limit = MAX_REQUESTS if max_requests is None else max(1, int(max_requests))
    now = _now()
    cutoff = now - WINDOW_SECONDS

    with _lock:
        stamps = [stamp for stamp in _buckets.get(key, []) if stamp >= cutoff]

        if len(stamps) >= limit:
            # 不记录被拒绝的请求，否则持续重试会把窗口越推越远（惩罚性滚雪球）
            _buckets[key] = stamps
            # 向上取整到秒，并钳在窗口内：`+1` 会给出「60 秒窗口却要等 61 秒」的别扭文案
            retry_after = min(WINDOW_SECONDS, max(1, math.ceil(WINDOW_SECONDS - (now - stamps[0]))))
            return False, retry_after

        stamps.append(now)
        _buckets[key] = stamps
        _sweep_if_needed(now)
        return True, 0


def reset_subject(subject: str) -> None:
    """清空某个主体的窗口记录（测试与运维排查用）。"""
    with _lock:
        _buckets.pop(str(subject or "").strip() or "anonymous", None)
