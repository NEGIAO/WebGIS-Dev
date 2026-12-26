# -*- coding: utf-8 -*-
"""步骤 3 重建 GeoTIFF 的用户隔离磁盘暂存缓存（免步骤 3→4 重复上传大文件）。

安全与边界：
- 独立临时目录 `tempfile.gettempdir()/webgis-georef-staged-{pid}`，`atexit` 自动清理。
- `raster_id` 强制校验 32 位小写 hex UUID，绝不把用户输入直接拼接为文件系统路径。
- `get_staged_raster` 严格校验 `owner_subject` 与 TTL，越权或过期一律返回 `None`。
- 并发安全（`threading.Lock`），自动淘汰过期、单用户超额与全局超额最旧条目。
"""

from __future__ import annotations

import atexit
from dataclasses import dataclass
import os
import re
import shutil
import tempfile
import threading
import time
from typing import Dict, Optional, Tuple
import uuid

STAGED_TTL_SECONDS = 1200  # 20 分钟
MAX_STAGED_ENTRIES = 24
MAX_STAGED_PER_USER = 4
MAX_STAGED_TOTAL_BYTES = 256 * 1024 * 1024  # 256 MB

_RASTER_ID_RE = re.compile(r"^[0-9a-f]{32}$")
_LOCK = threading.Lock()
_RECORDS: Dict[str, "StagedRasterRecord"] = {}
_CACHE_DIR: Optional[str] = None


@dataclass
class StagedRasterRecord:
    """单个暂存 GeoTIFF 的元信息。"""

    raster_id: str
    owner_subject: str
    file_path: str
    filename: str
    size_bytes: int
    width: int
    height: int
    band_count: int
    alpha_preserved: bool
    aspect_warning: bool
    downscaled: bool
    created_at: float
    expires_at: float


def _ensure_cache_dir() -> str:
    global _CACHE_DIR
    if _CACHE_DIR is None or not os.path.isdir(_CACHE_DIR):
        _CACHE_DIR = os.path.join(tempfile.gettempdir(), f"webgis-georef-staged-{os.getpid()}")
        os.makedirs(_CACHE_DIR, exist_ok=True)
    return _CACHE_DIR


def _safe_unlink(path: str) -> None:
    try:
        if path and os.path.isfile(path):
            os.remove(path)
    except OSError:
        pass


def _cleanup_on_exit() -> None:
    with _LOCK:
        _RECORDS.clear()
        cache_dir = _CACHE_DIR
    if cache_dir and os.path.isdir(cache_dir):
        shutil.rmtree(cache_dir, ignore_errors=True)


atexit.register(_cleanup_on_exit)


def _evict_expired_locked(now: float) -> None:
    expired = [rid for rid, rec in _RECORDS.items() if rec.expires_at <= now]
    for rid in expired:
        rec = _RECORDS.pop(rid, None)
        if rec is not None:
            _safe_unlink(rec.file_path)


def _evict_over_limits_locked(owner_subject: str, incoming_bytes: int) -> None:
    # 单用户上限：至少留出 1 个名额给即将写入的条目
    user_records = sorted(
        (rec for rec in _RECORDS.values() if rec.owner_subject == owner_subject),
        key=lambda rec: rec.created_at,
    )
    while len(user_records) >= MAX_STAGED_PER_USER:
        victim = user_records.pop(0)
        _RECORDS.pop(victim.raster_id, None)
        _safe_unlink(victim.file_path)

    # 全局条目上限
    while len(_RECORDS) >= MAX_STAGED_ENTRIES:
        oldest = min(_RECORDS.values(), key=lambda rec: rec.created_at)
        _RECORDS.pop(oldest.raster_id, None)
        _safe_unlink(oldest.file_path)

    # 全局字节上限
    total_bytes = sum(rec.size_bytes for rec in _RECORDS.values())
    while _RECORDS and total_bytes + incoming_bytes > MAX_STAGED_TOTAL_BYTES:
        oldest = min(_RECORDS.values(), key=lambda rec: rec.created_at)
        _RECORDS.pop(oldest.raster_id, None)
        total_bytes -= oldest.size_bytes
        _safe_unlink(oldest.file_path)


def put_staged_raster(
    *,
    owner_subject: str,
    tif_bytes: bytes,
    filename: str,
    width: int,
    height: int,
    band_count: int,
    alpha_preserved: bool,
    aspect_warning: bool,
    downscaled: bool,
) -> StagedRasterRecord:
    """将重建完成的 GeoTIFF 写入当前用户隔离暂存区并返回元信息。"""
    if not tif_bytes:
        raise ValueError("待暂存 GeoTIFF 字节为空")
    size_bytes = len(tif_bytes)
    if size_bytes > MAX_STAGED_TOTAL_BYTES:
        raise ValueError("待暂存 GeoTIFF 超出缓存容量上限")

    now = time.monotonic()
    raster_id = uuid.uuid4().hex
    with _LOCK:
        cache_dir = _ensure_cache_dir()
        _evict_expired_locked(now)
        _evict_over_limits_locked(owner_subject, size_bytes)
        file_path = os.path.join(cache_dir, f"{raster_id}.tif")
        tmp_path = f"{file_path}.tmp"
        try:
            with open(tmp_path, "wb") as fp:
                fp.write(tif_bytes)
            os.replace(tmp_path, file_path)
        except Exception:
            _safe_unlink(tmp_path)
            raise

        record = StagedRasterRecord(
            raster_id=raster_id,
            owner_subject=owner_subject,
            file_path=file_path,
            filename=filename,
            size_bytes=size_bytes,
            width=int(width),
            height=int(height),
            band_count=int(band_count),
            alpha_preserved=bool(alpha_preserved),
            aspect_warning=bool(aspect_warning),
            downscaled=bool(downscaled),
            created_at=now,
            expires_at=now + STAGED_TTL_SECONDS,
        )
        _RECORDS[raster_id] = record
        return record


def get_staged_raster(
    raster_id: str,
    owner_subject: str,
) -> Optional[Tuple[StagedRasterRecord, bytes]]:
    """按用户隔离读取暂存 GeoTIFF；ID 非法、不存在、过期或归属不匹配均返回 None。"""
    clean_id = str(raster_id or "").strip()
    if not _RASTER_ID_RE.fullmatch(clean_id):
        return None
    now = time.monotonic()
    with _LOCK:
        _evict_expired_locked(now)
        record = _RECORDS.get(clean_id)
        if record is None or record.owner_subject != owner_subject:
            return None
        try:
            with open(record.file_path, "rb") as fp:
                data = fp.read()
        except OSError:
            _RECORDS.pop(clean_id, None)
            _safe_unlink(record.file_path)
            return None
        return record, data


def clear_staged_rasters() -> None:
    """清空全部暂存条目与临时文件（供单元测试隔离使用）。"""
    with _LOCK:
        for rec in _RECORDS.values():
            _safe_unlink(rec.file_path)
        _RECORDS.clear()
