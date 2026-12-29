from __future__ import annotations

import asyncio
import logging
import os
import threading
from datetime import datetime, timedelta, timezone
from typing import Optional

from .download import _get_task_ttl_minutes, forget_task_metadata
from .download_task import delete_expired_tasks_sync

# 北京时间（UTC+8）
_BEIJING_TZ = timezone(timedelta(hours=8))

logger = logging.getLogger(__name__)

# 终态任务集合：只有这些状态的任务才会被清理
TERMINAL_STATUSES = {"success", "failed", "cancelled", "expired"}


class _AsyncIntervalHandle:
    """轻量 asyncio 周期任务句柄（兼容原 BackgroundScheduler 的 running / shutdown 接口）。"""

    def __init__(
        self,
        task: Optional[asyncio.Task] = None,
        stop_event: Optional[threading.Event] = None,
        loop: Optional[asyncio.AbstractEventLoop] = None,
    ):
        self._task = task
        self._stop_event = stop_event
        self._loop = loop
        self._stopped = False

    @property
    def running(self) -> bool:
        if self._stopped:
            return False
        if self._task is not None:
            if self._loop is not None and self._loop.is_closed():
                return False
            if self._task.done() or self._task.cancelling() > 0:
                return False
            return True
        if self._stop_event is not None:
            return not self._stop_event.is_set()
        return False

    def shutdown(self, wait: bool = False) -> None:  # noqa: ARG002
        self._stopped = True
        if self._task is not None and not self._task.done():
            loop = self._loop
            if loop is not None and not loop.is_closed():
                try:
                    current_loop = asyncio.get_running_loop()
                except RuntimeError:
                    current_loop = None
                if current_loop is loop:
                    self._task.cancel()
                else:
                    try:
                        loop.call_soon_threadsafe(self._task.cancel)
                    except RuntimeError:
                        pass
            else:
                try:
                    self._task.cancel()
                except RuntimeError:
                    pass
        if self._stop_event is not None:
            self._stop_event.set()

    async def aclose(self) -> None:
        self.shutdown(wait=False)
        if self._task is None or self._loop is None or self._loop.is_closed():
            return
        try:
            current_loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        if current_loop is not self._loop:
            return
        try:
            await self._task
        except asyncio.CancelledError:
            pass


_scheduler: Optional[_AsyncIntervalHandle] = None


def cleanup_expired_tasks(batch_size: int = 100) -> int:
    """Delete terminal tasks older than TTL and clean stale non-terminal zombie tasks."""
    ttl_minutes = _get_task_ttl_minutes()
    now = datetime.now(_BEIJING_TZ)
    cutoff = now - timedelta(minutes=ttl_minutes)
    zombie_cutoff = now - timedelta(minutes=max(ttl_minutes, 60))

    removed_ids, file_paths = delete_expired_tasks_sync(
        cutoff=cutoff,
        zombie_cutoff=zombie_cutoff,
        terminal_statuses=TERMINAL_STATUSES,
        batch_size=batch_size,
    )
    for file_path in file_paths:
        for candidate in (file_path, f"{file_path}.clip.tif", f"{file_path}.resample.tif"):
            if os.path.exists(candidate):
                try:
                    os.remove(candidate)
                except OSError:
                    logger.warning("Failed to remove file: %s", candidate)

    if removed_ids:
        forget_task_metadata(removed_ids)

    return len(removed_ids)


async def _cleanup_loop(interval_seconds: int = 60) -> None:
    try:
        while True:
            await asyncio.sleep(interval_seconds)
            try:
                await asyncio.to_thread(cleanup_expired_tasks)
            except Exception:
                logger.warning("Download task cleanup cycle failed", exc_info=True)
    except asyncio.CancelledError:
        raise


def start_task_cleanup_scheduler() -> _AsyncIntervalHandle:
    """Start the lightweight asyncio loop that purges expired download tasks (no APScheduler)."""
    global _scheduler
    try:
        current_loop = asyncio.get_running_loop()
    except RuntimeError:
        current_loop = None

    if _scheduler and _scheduler.running:
        if current_loop is None or _scheduler._loop is current_loop or _scheduler._stop_event is not None:
            return _scheduler
        _scheduler.shutdown(wait=False)

    if current_loop is not None:
        task = current_loop.create_task(_cleanup_loop(60))
        _scheduler = _AsyncIntervalHandle(task=task, loop=current_loop)
    else:
        stop_evt = threading.Event()

        def _thread_runner() -> None:
            while not stop_evt.wait(60):
                try:
                    cleanup_expired_tasks()
                except Exception:
                    logger.warning("Download task cleanup cycle failed", exc_info=True)

        th = threading.Thread(target=_thread_runner, daemon=True, name="download-task-cleanup")
        th.start()
        _scheduler = _AsyncIntervalHandle(stop_event=stop_evt)

    logger.info("Download task cleanup scheduler started (lightweight asyncio)")
    return _scheduler


def shutdown_task_cleanup_scheduler(scheduler: Optional[_AsyncIntervalHandle] = None) -> None:
    """Stop the download task cleanup scheduler if running."""
    global _scheduler
    target = scheduler or _scheduler
    if target is None:
        return
    target.shutdown(wait=False)
    if target is _scheduler:
        _scheduler = None
    logger.info("Download task cleanup scheduler stopped")
