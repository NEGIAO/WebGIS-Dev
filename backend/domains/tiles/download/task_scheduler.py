from __future__ import annotations

import logging
import os
from datetime import datetime, timedelta, timezone
from typing import Optional

from apscheduler.schedulers.background import BackgroundScheduler
from sqlmodel import Session, select

from .download_task import DownloadTask, get_engine
from .download import _get_task_ttl_minutes, forget_task_metadata

# 北京时间（UTC+8）
_BEIJING_TZ = timezone(timedelta(hours=8))

logger = logging.getLogger(__name__)

# 终态任务集合：只有这些状态的任务才会被清理
TERMINAL_STATUSES = {"success", "failed", "cancelled", "expired"}

_scheduler: Optional[BackgroundScheduler] = None


def cleanup_expired_tasks(batch_size: int = 100) -> int:
    """Delete terminal tasks older than TTL and clean stale non-terminal zombie tasks."""
    ttl_minutes = _get_task_ttl_minutes()
    now = datetime.now(_BEIJING_TZ)
    cutoff = now - timedelta(minutes=ttl_minutes)
    zombie_cutoff = now - timedelta(minutes=max(ttl_minutes, 60))
    engine = get_engine()

    removed_count = 0
    removed_ids: list[str] = []
    with Session(engine) as session:
        tasks = list(session.exec(
            select(DownloadTask).where(
                DownloadTask.updated_at < cutoff,
                DownloadTask.status.in_(TERMINAL_STATUSES),
            ).limit(batch_size)
        ))
        for task in tasks:
            if task.file_path:
                for candidate in (task.file_path, f"{task.file_path}.clip.tif", f"{task.file_path}.resample.tif"):
                    if os.path.exists(candidate):
                        try:
                            os.remove(candidate)
                        except OSError:
                            logger.warning("Failed to remove file: %s", candidate)
            removed_ids.append(task.id)
            session.delete(task)
            removed_count += 1

        # 清理进程崩溃/重启遗留的僵尸非终态任务（updated_at 超出 max(ttl, 60) 分钟）
        zombie_tasks = list(session.exec(
            select(DownloadTask).where(
                DownloadTask.updated_at < zombie_cutoff,
                DownloadTask.status.not_in(TERMINAL_STATUSES),
            ).limit(batch_size)
        ))
        for ztask in zombie_tasks:
            if ztask.file_path:
                for candidate in (ztask.file_path, f"{ztask.file_path}.clip.tif", f"{ztask.file_path}.resample.tif"):
                    if os.path.exists(candidate):
                        try:
                            os.remove(candidate)
                        except OSError:
                            logger.warning("Failed to remove zombie file: %s", candidate)
            removed_ids.append(ztask.id)
            session.delete(ztask)
            removed_count += 1

        if removed_count > 0:
            session.commit()

    if removed_ids:
        forget_task_metadata(removed_ids)

    return removed_count


def start_task_cleanup_scheduler() -> BackgroundScheduler:
    """Start the APScheduler loop that purges expired download tasks."""
    global _scheduler
    if _scheduler and _scheduler.running:
        return _scheduler

    scheduler = BackgroundScheduler()
    scheduler.add_job(
        cleanup_expired_tasks,
        "interval",
        minutes=1,
        id="download_task_cleanup",
        replace_existing=True,
    )
    scheduler.start()
    _scheduler = scheduler
    logger.info("Download task cleanup scheduler started")
    return scheduler


def shutdown_task_cleanup_scheduler(scheduler: Optional[BackgroundScheduler] = None) -> None:
    """Stop the download task cleanup scheduler if running."""
    target = scheduler or _scheduler
    if target is None:
        return
    target.shutdown(wait=False)
    logger.info("Download task cleanup scheduler stopped")
