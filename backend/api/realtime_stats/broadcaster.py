"""StatsBroadcaster, coalesced broadcast scheduling, expiry scan, and challenge dispatch."""

import asyncio
import json
import sys
from typing import Any, Dict, Iterable, List, Optional, Tuple

from .constants import (
    BROADCAST_COALESCE_SECONDS,
    BROADCAST_INTERVAL_SECONDS,
    HEARTBEAT_EXPIRY_SCAN_SECONDS,
    logger,
)


def _pkg():
    return sys.modules["api.realtime_stats"]


class StatsBroadcaster:
    """统计广播管理器（单例模式，挂载到 app.state.stats_broadcaster）。"""

    def __init__(self, queue_size: int = 4):
        self._queues: set[asyncio.Queue] = set()
        self._queue_owner: Dict[asyncio.Queue, str] = {}
        self._queue_conn_id: Dict[asyncio.Queue, str] = {}
        self._conn_queues: Dict[str, asyncio.Queue] = {}
        self._queue_size = queue_size
        self._lock = asyncio.Lock()

    async def register(self, username: str, conn_id: str = "") -> asyncio.Queue:
        """注册新客户端，返回其专属 Queue 并记录归属身份与 conn_id。"""
        queue: asyncio.Queue = asyncio.Queue(maxsize=self._queue_size)
        async with self._lock:
            self._queues.add(queue)
            self._queue_owner[queue] = username
            if conn_id:
                self._queue_conn_id[queue] = conn_id
                self._conn_queues[conn_id] = queue
        logger.debug("SSE 客户端注册（当前 %d 个）", len(self._queues))
        return queue

    async def unregister(self, queue: asyncio.Queue) -> Tuple[Optional[str], str]:
        """注销客户端并返回 (身份, conn_id)；已移除的 Queue 返回 (None, "")。"""
        async with self._lock:
            self._queues.discard(queue)
            owner = self._queue_owner.pop(queue, None)
            conn_id = self._queue_conn_id.pop(queue, "")
            if conn_id and self._conn_queues.get(conn_id) is queue:
                self._conn_queues.pop(conn_id, None)
        logger.debug("SSE 客户端注销（剩余 %d 个）", len(self._queues))
        return owner, conn_id

    async def evict_conn_ids(self, conn_ids: Iterable[str]) -> int:
        """同步注销并唤醒被踢除/过期的连接队列（投放 None 哨兵促发立即退出）。"""
        targets = [str(cid) for cid in conn_ids if cid]
        if not targets:
            return 0
        evicted_queues: List[asyncio.Queue] = []
        async with self._lock:
            for cid in targets:
                q = self._conn_queues.pop(cid, None)
                if q is None:
                    continue
                self._queues.discard(q)
                self._queue_owner.pop(q, None)
                self._queue_conn_id.pop(q, None)
                evicted_queues.append(q)
        for q in evicted_queues:
            try:
                if q.full():
                    try:
                        q.get_nowait()
                    except asyncio.QueueEmpty:
                        pass
                q.put_nowait(None)
            except Exception:
                pass
        return len(evicted_queues)

    async def send_to_conn_ids(
        self, conn_ids: Iterable[str], event: str, data: Dict[str, Any]
    ) -> int:
        """向指定 conn_id 队列定向发送事件，返回成功入队数量。"""
        payload = f"event: {event}\ndata: {json.dumps(data)}\n\n"
        delivered = 0
        async with self._lock:
            for conn_id in conn_ids:
                queue = self._conn_queues.get(str(conn_id))
                if queue is None:
                    continue
                try:
                    if queue.full():
                        try:
                            queue.get_nowait()
                        except asyncio.QueueEmpty:
                            pass
                    queue.put_nowait(payload)
                    delivered += 1
                except Exception:
                    continue
        return delivered

    @property
    def client_count(self) -> int:
        """当前连接的客户端数。"""
        return len(self._queues)

    async def broadcast(self, event: str, data: Dict[str, Any]) -> None:
        """广播事件到所有已注册客户端。"""
        payload = f"event: {event}\ndata: {json.dumps(data)}\n\n"
        dead_items: List[Tuple[str, str]] = []
        async with self._lock:
            dead_queues = []
            for queue in self._queues:
                try:
                    if queue.full():
                        try:
                            queue.get_nowait()
                        except asyncio.QueueEmpty:
                            pass
                    queue.put_nowait(payload)
                except Exception:
                    dead_queues.append(queue)
            for q in dead_queues:
                self._queues.discard(q)
                owner = self._queue_owner.pop(q, None)
                conn_id = self._queue_conn_id.pop(q, "")
                if conn_id and self._conn_queues.get(conn_id) is q:
                    self._conn_queues.pop(conn_id, None)
                if owner or conn_id:
                    dead_items.append((owner or "", conn_id))
        tracker = _pkg()._online_tracker
        for owner, conn_id in dead_items:
            tracker.drop_connection(owner, conn_id=conn_id)


_broadcaster: Optional[StatsBroadcaster] = None
_event_loop: Optional[asyncio.AbstractEventLoop] = None
_coalescing = False
_broadcast_lock: Optional[asyncio.Lock] = None
_broadcast_lock_loop: Optional[asyncio.AbstractEventLoop] = None
_broadcast_task: Optional[asyncio.Task] = None
_expiry_watch_task: Optional[asyncio.Task] = None


def get_broadcaster() -> StatsBroadcaster:
    """获取全局 StatsBroadcaster 实例（惰性创建）。"""
    global _broadcaster
    if _broadcaster is None:
        _broadcaster = StatsBroadcaster()
    return _broadcaster


def init_broadcaster() -> StatsBroadcaster:
    """初始化全局 StatsBroadcaster 并绑定主事件循环（app lifespan startup 中调用）。"""
    global _broadcaster, _event_loop
    _broadcaster = StatsBroadcaster()
    _event_loop = asyncio.get_running_loop()
    return _broadcaster


def request_evict_conn_ids(conn_ids: Iterable[str]) -> None:
    """线程安全地请求 broadcaster 唤醒并注销已剔除的 conn_id 队列。"""
    targets = [str(cid) for cid in conn_ids if cid]
    if not targets:
        return
    try:
        loop = _event_loop
        if loop is None or loop.is_closed():
            return
        asyncio.run_coroutine_threadsafe(_pkg().get_broadcaster().evict_conn_ids(targets), loop)
    except Exception:
        pass


def _log_future_exception(fut: Any) -> None:
    try:
        exc = fut.exception()
    except Exception:
        return
    if exc is not None:
        logger.warning("实时统计后台调度异常: %s", exc)


def request_immediate_broadcast() -> None:
    """线程安全地请求一次"立即广播"（经 COALESCE 合并窗口去重）。"""
    try:
        loop = _event_loop
        if loop is None or loop.is_closed():
            return
        if _pkg().get_broadcaster().client_count == 0:
            return
        fut = asyncio.run_coroutine_threadsafe(_schedule_coalesced_broadcast(), loop)
        fut.add_done_callback(_log_future_exception)
    except Exception:
        pass


def _get_broadcast_lock() -> asyncio.Lock:
    global _broadcast_lock, _broadcast_lock_loop
    loop = asyncio.get_running_loop()
    if _broadcast_lock is None or _broadcast_lock_loop is not loop:
        _broadcast_lock = asyncio.Lock()
        _broadcast_lock_loop = loop
    return _broadcast_lock


async def _schedule_coalesced_broadcast() -> None:
    """合并窗口内的多次广播请求收敛为一次。"""
    global _coalescing
    if _coalescing:
        return
    _coalescing = True
    try:
        await asyncio.sleep(BROADCAST_COALESCE_SECONDS)
    finally:
        _coalescing = False
    await _pkg()._compute_and_broadcast_once()


async def _heartbeat_expiry_watch_loop() -> None:
    """周期扫描兜底心跳过期项 + SSE 幽灵连接。"""
    pkg = _pkg()
    while True:
        try:
            await asyncio.sleep(HEARTBEAT_EXPIRY_SCAN_SECONDS)
            tracker = pkg._online_tracker
            expired = tracker.prune_expired()
            stale_conn_ids = tracker.prune_stale_connections_with_ids()
            broadcaster = pkg.get_broadcaster()
            if stale_conn_ids:
                await broadcaster.evict_conn_ids(stale_conn_ids)
            zombie_changed = await _process_presence_challenges()
            if (expired or stale_conn_ids or zombie_changed) and broadcaster.client_count > 0:
                await pkg._compute_and_broadcast_once()
        except asyncio.CancelledError:
            break
        except Exception as e:
            logger.warning("心跳过期扫描异常: %s", e)


async def _process_presence_challenges() -> bool:
    """扫描空闲标签页并下发真人验证挑战；超时未响应则回收会话令牌。"""
    pkg = _pkg()
    idle_seconds = pkg.get_int(
        "PRESENCE_IDLE_CHALLENGE_SECONDS", 300, minimum=60, maximum=3600
    )
    timeout_seconds = pkg.get_int(
        "PRESENCE_CHALLENGE_TIMEOUT_SECONDS", 30, minimum=5, maximum=300
    )
    now = pkg._time.monotonic()
    tracker = pkg._online_tracker
    created = tracker.create_idle_challenges(now, float(idle_seconds))
    broadcaster = pkg.get_broadcaster()
    for ch in created:
        conn_ids = tracker.conn_ids_for_client(ch["presence_id"], ch["client_id"])
        delivered = False
        if conn_ids and broadcaster.client_count > 0:
            try:
                delivered = (
                    await broadcaster.send_to_conn_ids(
                        conn_ids,
                        "presence_verify",
                        {
                            "challenge_id": ch["challenge_id"],
                            "expires_in": int(timeout_seconds),
                            "source": str(ch.get("source") or "backend_idle"),
                        },
                    )
                    > 0
                )
            except Exception as e:
                logger.warning("真人验证挑战 SSE 下发失败: %s", e)
        if delivered:
            tracker.mark_challenge_delivered(
                ch["challenge_id"], pkg._time.monotonic(), float(timeout_seconds)
            )
    expired = tracker.expire_challenges(pkg._time.monotonic())
    for ch in expired:
        await _handle_expired_presence_challenge(ch, float(idle_seconds))
    return bool(expired)


async def _handle_expired_presence_challenge(
    challenge: Dict[str, Any], idle_seconds: float
) -> None:
    """僵尸超时处置：撤销该标签页在线信号，必要时提前失效共享会话令牌。"""
    pkg = _pkg()
    tracker = pkg._online_tracker
    pid = str(challenge.get("presence_id") or "")
    cid = str(challenge.get("client_id") or "")
    session_sig = str(challenge.get("session_sig") or "")
    now = pkg._time.monotonic()
    other_active = False
    if session_sig:
        other_active = tracker.has_other_recent_client_for_session(
            session_sig, pid, cid, idle_seconds, now
        )
    evicted = tracker.drop_presence(pid, client_id=cid, session_sig=session_sig)
    tracker.mark_client_zombie(pid, cid)
    if evicted:
        try:
            await pkg.get_broadcaster().evict_conn_ids(evicted)
        except Exception as e:
            logger.warning("僵尸用户 SSE 踢除失败: %s", e)
    revoked = 0
    if session_sig and not other_active:
        try:
            from api.auth.session import revoke_sessions_by_signature_sync

            revoked = await pkg.asyncio.to_thread(
                revoke_sessions_by_signature_sync, session_sig
            )
        except Exception as e:
            logger.warning("僵尸用户会话回收失败: %s", e)
    logger.info(
        "在线僵尸用户判定：presence=%s client=%s revoked_sessions=%s other_active=%s",
        pid,
        cid,
        revoked,
        other_active,
    )


async def _compute_snapshot() -> Dict[str, Any]:
    """计算一次最新统计快照（仅供事件循环内调用；惰性导入 api.statistics 防环依赖）。"""
    pkg = _pkg()
    from api.statistics import _get_realtime_global_stats_sync, _merge_online_tracker

    stats = dict(await pkg.asyncio.to_thread(_get_realtime_global_stats_sync))
    return await pkg.asyncio.to_thread(_merge_online_tracker, stats)


async def _compute_and_broadcast_once() -> None:
    """串行化计算并广播最新统计快照，避免并发广播乱序覆盖。"""
    pkg = _pkg()
    async with _get_broadcast_lock():
        stats = await _compute_snapshot()
        await pkg.get_broadcaster().broadcast("online_stats", stats)


async def _periodic_broadcast_loop() -> None:
    """保底周期广播。"""
    pkg = _pkg()
    while True:
        try:
            await asyncio.sleep(BROADCAST_INTERVAL_SECONDS)
            if pkg.get_broadcaster().client_count > 0:
                await pkg._compute_and_broadcast_once()
        except asyncio.CancelledError:
            break
        except Exception as e:
            logger.warning("定时广播异常: %s", e)


def start_periodic_broadcast() -> None:
    """启动保底周期广播 + 心跳过期扫描后台任务（app startup 中调用）。"""
    global _broadcast_task, _expiry_watch_task
    loop = asyncio.get_running_loop()
    if _broadcast_task is None or _broadcast_task.done():
        _broadcast_task = loop.create_task(_periodic_broadcast_loop())
        logger.info("实时统计保底广播已启动（间隔 %ds）", BROADCAST_INTERVAL_SECONDS)
    if _expiry_watch_task is None or _expiry_watch_task.done():
        _expiry_watch_task = loop.create_task(_heartbeat_expiry_watch_loop())
        logger.info(
            "心跳过期扫描已启动（间隔 %ds）", HEARTBEAT_EXPIRY_SCAN_SECONDS
        )


def stop_periodic_broadcast() -> None:
    """停止统计相关后台任务（在 app shutdown 中调用）。"""
    global _broadcast_task, _expiry_watch_task
    if _broadcast_task and not _broadcast_task.done():
        _broadcast_task.cancel()
    _broadcast_task = None
    if _expiry_watch_task and not _expiry_watch_task.done():
        _expiry_watch_task.cancel()
    _expiry_watch_task = None
