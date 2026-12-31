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

STAGED_TTL_SECONDS = 2400  # 40 分钟（较旧版 20 分钟加倍，对齐断点续跑窗口）
MAX_STAGED_ENTRIES = 24
MAX_STAGED_PER_USER = 4
MAX_STAGED_TOTAL_BYTES = 384 * 1024 * 1024  # 384 MB（容纳 4×4 高清拼接 GeoTIFF）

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
    source_image_path: Optional[str] = None
    source_image_mime: str = "image/png"
    source_image_bytes: int = 0
    vector_path: Optional[str] = None
    vector_filename: str = ""
    vector_bytes: int = 0

    @property
    def total_disk_bytes(self) -> int:
        return self.size_bytes + self.source_image_bytes + self.vector_bytes


def _ensure_cache_dir() -> str:
    global _CACHE_DIR
    if _CACHE_DIR is None or not os.path.isdir(_CACHE_DIR):
        _CACHE_DIR = os.path.join(tempfile.gettempdir(), f"webgis-georef-staged-{os.getpid()}")
        os.makedirs(_CACHE_DIR, mode=0o700, exist_ok=True)
        try:
            os.chmod(_CACHE_DIR, 0o700)
        except OSError:
            pass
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


def _unlink_record_files(rec: "StagedRasterRecord") -> None:
    _safe_unlink(rec.file_path)
    if rec.source_image_path:
        _safe_unlink(rec.source_image_path)
    if rec.vector_path:
        _safe_unlink(rec.vector_path)


def _evict_expired_locked(now: float) -> None:
    expired = [rid for rid, rec in _RECORDS.items() if rec.expires_at <= now]
    for rid in expired:
        rec = _RECORDS.pop(rid, None)
        if rec is not None:
            _unlink_record_files(rec)


def _evict_over_limits_locked(owner_subject: str, incoming_bytes: int) -> None:
    # 单用户上限：至少留出 1 个名额给即将写入的条目
    user_records = sorted(
        (rec for rec in _RECORDS.values() if rec.owner_subject == owner_subject),
        key=lambda rec: rec.created_at,
    )
    while len(user_records) >= MAX_STAGED_PER_USER:
        victim = user_records.pop(0)
        _RECORDS.pop(victim.raster_id, None)
        _unlink_record_files(victim)

    # 全局条目上限
    while len(_RECORDS) >= MAX_STAGED_ENTRIES:
        oldest = min(_RECORDS.values(), key=lambda rec: rec.created_at)
        _RECORDS.pop(oldest.raster_id, None)
        _unlink_record_files(oldest)

    # 全局字节上限
    total_bytes = sum(rec.total_disk_bytes for rec in _RECORDS.values())
    while _RECORDS and total_bytes + incoming_bytes > MAX_STAGED_TOTAL_BYTES:
        oldest = min(_RECORDS.values(), key=lambda rec: rec.created_at)
        _RECORDS.pop(oldest.raster_id, None)
        total_bytes -= oldest.total_disk_bytes
        _unlink_record_files(oldest)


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
    source_image_bytes: Optional[bytes] = None,
    source_image_mime: str = "image/png",
) -> StagedRasterRecord:
    """将重建完成的 GeoTIFF（及可选 AI 原始生成图）写入当前用户隔离暂存区并返回元信息。"""
    if not tif_bytes:
        raise ValueError("待暂存 GeoTIFF 字节为空")
    size_bytes = len(tif_bytes)
    src_len = len(source_image_bytes) if source_image_bytes else 0
    total_incoming = size_bytes + src_len
    if total_incoming > MAX_STAGED_TOTAL_BYTES:
        raise ValueError("待暂存 GeoTIFF 超出缓存容量上限")

    now = time.monotonic()
    raster_id = uuid.uuid4().hex
    with _LOCK:
        cache_dir = _ensure_cache_dir()
        _evict_expired_locked(now)
        _evict_over_limits_locked(owner_subject, total_incoming)
        file_path = os.path.join(cache_dir, f"{raster_id}.tif")
        tmp_path = f"{file_path}.tmp"
        src_path: Optional[str] = None
        src_tmp_path: Optional[str] = None
        try:
            with open(tmp_path, "wb") as fp:
                fp.write(tif_bytes)
            os.replace(tmp_path, file_path)
            if source_image_bytes:
                src_path = os.path.join(cache_dir, f"{raster_id}.src")
                src_tmp_path = f"{src_path}.tmp"
                with open(src_tmp_path, "wb") as sfp:
                    sfp.write(source_image_bytes)
                os.replace(src_tmp_path, src_path)
        except Exception:
            _safe_unlink(tmp_path)
            _safe_unlink(file_path)
            if src_tmp_path:
                _safe_unlink(src_tmp_path)
            if src_path:
                _safe_unlink(src_path)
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
            source_image_path=src_path,
            source_image_mime=str(source_image_mime or "image/png"),
            source_image_bytes=src_len,
        )
        _RECORDS[raster_id] = record
        return record


def has_staged_raster(raster_id: str, owner_subject: str) -> bool:
    """轻量检查暂存 GeoTIFF 是否仍有效（不读取文件字节，适合轮询状态路径）。"""
    clean_id = str(raster_id or "").strip()
    if not _RASTER_ID_RE.fullmatch(clean_id):
        return False
    now = time.monotonic()
    with _LOCK:
        _evict_expired_locked(now)
        record = _RECORDS.get(clean_id)
        if record is None or record.owner_subject != owner_subject:
            return False
        return bool(record.file_path and os.path.isfile(record.file_path))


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
            _unlink_record_files(record)
            return None
        return record, data


def get_staged_source_image(
    raster_id: str,
    owner_subject: str,
) -> Optional[Tuple[StagedRasterRecord, bytes]]:
    """按用户隔离读取暂存条目附带的 AI 原始生成图；不存在/过期/越权返回 None。"""
    clean_id = str(raster_id or "").strip()
    if not _RASTER_ID_RE.fullmatch(clean_id):
        return None
    now = time.monotonic()
    with _LOCK:
        _evict_expired_locked(now)
        record = _RECORDS.get(clean_id)
        if (
            record is None
            or record.owner_subject != owner_subject
            or not record.source_image_path
        ):
            return None
        try:
            with open(record.source_image_path, "rb") as fp:
                data = fp.read()
        except OSError:
            _safe_unlink(record.source_image_path)
            record.source_image_path = None
            record.source_image_bytes = 0
            return None
        return record, data


def put_staged_vector(
    raster_id: str,
    owner_subject: str,
    geojson_bytes: bytes,
    filename: str,
) -> StagedRasterRecord:
    """将一键流水线产出的 GeoJSON 绑定到既有暂存 raster_id 上。"""
    clean_id = str(raster_id or "").strip()
    if not _RASTER_ID_RE.fullmatch(clean_id):
        raise KeyError("暂存 raster_id 无效")
    if not geojson_bytes:
        raise ValueError("待暂存 GeoJSON 字节为空")
    vec_len = len(geojson_bytes)
    if vec_len > MAX_STAGED_TOTAL_BYTES:
        raise ValueError("待暂存 GeoJSON 超出缓存容量上限")

    now = time.monotonic()
    with _LOCK:
        _evict_expired_locked(now)
        record = _RECORDS.get(clean_id)
        if record is None or record.owner_subject != owner_subject:
            raise KeyError("关联的暂存 GeoTIFF 不存在或已过期")

        cache_dir = _ensure_cache_dir()
        # 计算替换旧矢量后的增量字节，仅淘汰其他最旧条目以腾出全局配额
        delta_bytes = max(0, vec_len - record.vector_bytes)
        total_bytes = sum(rec.total_disk_bytes for rec in _RECORDS.values())
        while total_bytes + delta_bytes > MAX_STAGED_TOTAL_BYTES:
            candidates = [rec for rec in _RECORDS.values() if rec.raster_id != clean_id]
            if not candidates:
                raise ValueError("暂存缓存空间不足，无法写入 GeoJSON")
            oldest = min(candidates, key=lambda rec: rec.created_at)
            _RECORDS.pop(oldest.raster_id, None)
            total_bytes -= oldest.total_disk_bytes
            _unlink_record_files(oldest)

        vec_path = os.path.join(cache_dir, f"{clean_id}.geojson")
        vec_tmp_path = f"{vec_path}.tmp"
        try:
            with open(vec_tmp_path, "wb") as vfp:
                vfp.write(geojson_bytes)
            os.replace(vec_tmp_path, vec_path)
        except Exception:
            _safe_unlink(vec_tmp_path)
            raise

        record.vector_path = vec_path
        record.vector_filename = str(filename or f"{clean_id}_vectorized.geojson")
        record.vector_bytes = vec_len
        return record


def get_staged_vector(
    raster_id: str,
    owner_subject: str,
) -> Optional[Tuple[StagedRasterRecord, bytes]]:
    """按用户隔离读取暂存条目附带的矢量化 GeoJSON；不存在/过期/越权返回 None。"""
    clean_id = str(raster_id or "").strip()
    if not _RASTER_ID_RE.fullmatch(clean_id):
        return None
    now = time.monotonic()
    with _LOCK:
        _evict_expired_locked(now)
        record = _RECORDS.get(clean_id)
        if (
            record is None
            or record.owner_subject != owner_subject
            or not record.vector_path
        ):
            return None
        try:
            with open(record.vector_path, "rb") as fp:
                data = fp.read()
        except OSError:
            _safe_unlink(record.vector_path)
            record.vector_path = None
            record.vector_filename = ""
            record.vector_bytes = 0
            return None
        return record, data


def touch_staged_raster(raster_id: str, owner_subject: str) -> bool:
    """刷新暂存条目有效期（供流水线断点续跑复用暂存 GeoTIFF 时顺延窗口）。"""
    clean_id = str(raster_id or "").strip()
    if not _RASTER_ID_RE.fullmatch(clean_id):
        return False
    now = time.monotonic()
    with _LOCK:
        _evict_expired_locked(now)
        record = _RECORDS.get(clean_id)
        if record is None or record.owner_subject != owner_subject:
            return False
        record.expires_at = now + STAGED_TTL_SECONDS
        return True


def clear_staged_rasters() -> None:
    """清空全部暂存条目与临时文件（供单元测试隔离使用）。"""
    with _LOCK:
        for rec in _RECORDS.values():
            _unlink_record_files(rec)
        _RECORDS.clear()
