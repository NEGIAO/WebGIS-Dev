# -*- coding: utf-8 -*-
"""AI 影像地理重建一键流水线的断点续跑磁盘检查点存储。

安全与边界：
- 独立临时目录 `tempfile.gettempdir()/webgis-georef-checkpoints-{pid}`，`atexit` 自动清理。
- `job_id` 强制校验 32 位小写 hex UUID，绝不拼接未经校验的用户输入为路径。
- 严格按 `owner_subject` 隔离读取与克隆；TTL 2400 秒（40 分钟），总容量上限 256 MB。
- **绝不存储** `api_token` 或完整自定义 `api_url`，从根本上阻断凭证落盘泄露。
"""

from __future__ import annotations

import atexit
from dataclasses import dataclass, field, replace
import os
import re
import shutil
import tempfile
import threading
import time
from typing import Any, Dict, Optional
import uuid

from .raster_cache import has_staged_raster

CHECKPOINT_TTL_SECONDS = 2400  # 40 分钟
MAX_CHECKPOINT_ENTRIES = 64
MAX_CHECKPOINTS_PER_USER = 4
MAX_CHECKPOINT_TOTAL_BYTES = 384 * 1024 * 1024  # 384 MB（容纳 4×4 高清子图断点）

STAGE_ORDER = ("prepare", "generate", "restore", "vectorize")
_JOB_ID_RE = re.compile(r"^[0-9a-f]{32}$")
_LOCK = threading.Lock()
_CHECKPOINTS: Dict[str, "PipelineCheckpointRecord"] = {}
_CHECKPOINT_DIR: Optional[str] = None


@dataclass
class PipelineCheckpointRecord:
    """单个流水线任务的非敏感断点元数据与磁盘产物路径。"""

    job_id: str
    owner_subject: str
    created_at: float
    expires_at: float
    # 非敏感任务配置（不含 api_token / 完整自定义 api_url）
    source_mode: str = "basemap"
    basemap_name: str = ""
    output_name: str = ""
    task_preset: str = "superResolution"
    prompt: str = ""
    ai_mode: str = "platform"
    target_model: str = ""
    target_protocol: str = "auto"
    size: str = ""
    merged_extra: Dict[str, Any] = field(default_factory=dict)
    auto_vectorize: bool = False
    raw_vectorize_config: Optional[str] = None
    # 阶段 1：prepare 产物
    prepare_done: bool = False
    ref_path: Optional[str] = None
    ref_bytes_len: int = 0
    ref_filename: str = "reference.png"
    stem: str = "georef"
    metadata_dict: Optional[Dict[str, Any]] = None
    ref_preview_data_url: str = ""
    prepare_detail: str = ""
    prepare_elapsed_ms: int = 0
    # 阶段 2：generate 产物
    generate_done: bool = False
    gen_path: Optional[str] = None
    gen_bytes_len: int = 0
    gen_mime_type: str = "image/png"
    gen_width: int = 0
    gen_height: int = 0
    protocol_used: str = "auto"
    text_note: str = ""
    ai_preview_data_url: str = ""
    generate_detail: str = ""
    generate_elapsed_ms: int = 0
    quota_charged: bool = False
    quota_snapshot: Optional[Dict[str, Any]] = None
    # 阶段 3：restore 产物（引用 raster_cache 中已暂存的 raster_id）
    restore_done: bool = False
    staged_raster_id: str = ""
    restore_detail: str = ""
    restore_elapsed_ms: int = 0
    # 大范围分幅网格扩展字段（1×1 时为空）
    grid_cols: int = 1
    grid_rows: int = 1
    overlap_ratio: float = 0.06
    blend_mode: str = "auto"
    grid_manifest_dict: Optional[Dict[str, Any]] = None
    tile_ref_paths: Dict[str, str] = field(default_factory=dict)
    tile_ref_bytes_len: int = 0
    tile_gen_paths: Dict[str, str] = field(default_factory=dict)
    tile_gen_mimes: Dict[str, str] = field(default_factory=dict)
    tile_gen_bytes_len: int = 0
    tile_gen_meta: Dict[str, Dict[str, Any]] = field(default_factory=dict)
    tile_quota_charged_count: int = 0

    @property
    def is_tiled(self) -> bool:
        return self.grid_cols * self.grid_rows > 1

    @property
    def total_disk_bytes(self) -> int:
        return self.ref_bytes_len + self.gen_bytes_len + self.tile_ref_bytes_len + self.tile_gen_bytes_len


def _ensure_dir() -> str:
    global _CHECKPOINT_DIR
    if _CHECKPOINT_DIR is None or not os.path.isdir(_CHECKPOINT_DIR):
        _CHECKPOINT_DIR = os.path.join(
            tempfile.gettempdir(), f"webgis-georef-checkpoints-{os.getpid()}"
        )
        os.makedirs(_CHECKPOINT_DIR, mode=0o700, exist_ok=True)
        try:
            os.chmod(_CHECKPOINT_DIR, 0o700)
        except OSError:
            pass
    return _CHECKPOINT_DIR


def _safe_unlink(path: Optional[str]) -> None:
    if not path:
        return
    try:
        if os.path.isfile(path):
            os.remove(path)
    except OSError:
        pass


def _unlink_record_files(rec: PipelineCheckpointRecord) -> None:
    _safe_unlink(rec.ref_path)
    _safe_unlink(rec.gen_path)
    for p in (rec.tile_ref_paths or {}).values():
        _safe_unlink(p)
    for p in (rec.tile_gen_paths or {}).values():
        _safe_unlink(p)


def _cleanup_on_exit() -> None:
    with _LOCK:
        _CHECKPOINTS.clear()
        d = _CHECKPOINT_DIR
    if d and os.path.isdir(d):
        shutil.rmtree(d, ignore_errors=True)


atexit.register(_cleanup_on_exit)


def _evict_expired_locked(now: float) -> None:
    expired = [jid for jid, rec in _CHECKPOINTS.items() if rec.expires_at <= now]
    for jid in expired:
        rec = _CHECKPOINTS.pop(jid, None)
        if rec is not None:
            _unlink_record_files(rec)


def _snapshot_record(rec: PipelineCheckpointRecord) -> PipelineCheckpointRecord:
    return replace(
        rec,
        merged_extra=dict(rec.merged_extra or {}),
        metadata_dict=dict(rec.metadata_dict) if rec.metadata_dict is not None else None,
        quota_snapshot=dict(rec.quota_snapshot) if isinstance(rec.quota_snapshot, dict) else None,
        grid_manifest_dict=dict(rec.grid_manifest_dict) if isinstance(rec.grid_manifest_dict, dict) else None,
        tile_ref_paths=dict(rec.tile_ref_paths or {}),
        tile_gen_paths=dict(rec.tile_gen_paths or {}),
        tile_gen_mimes=dict(rec.tile_gen_mimes or {}),
        tile_gen_meta={k: dict(v) for k, v in (rec.tile_gen_meta or {}).items()},
    )


def _evict_over_limits_locked(
    incoming_bytes: int = 0,
    exclude_job_id: str = "",
    owner_subject: str = "",
) -> None:
    if owner_subject:
        user_recs = sorted(
            (r for r in _CHECKPOINTS.values() if r.owner_subject == owner_subject and r.job_id != exclude_job_id),
            key=lambda r: r.created_at,
        )
        while len(user_recs) >= MAX_CHECKPOINTS_PER_USER:
            victim = user_recs.pop(0)
            _CHECKPOINTS.pop(victim.job_id, None)
            _unlink_record_files(victim)

    while len(_CHECKPOINTS) >= MAX_CHECKPOINT_ENTRIES:
        candidates = [r for r in _CHECKPOINTS.values() if r.job_id != exclude_job_id]
        if not candidates:
            break
        oldest = min(candidates, key=lambda r: r.created_at)
        _CHECKPOINTS.pop(oldest.job_id, None)
        _unlink_record_files(oldest)

    total = sum(r.total_disk_bytes for r in _CHECKPOINTS.values())
    while _CHECKPOINTS and total + incoming_bytes > MAX_CHECKPOINT_TOTAL_BYTES:
        candidates = [r for r in _CHECKPOINTS.values() if r.job_id != exclude_job_id]
        if not candidates:
            break
        oldest = min(candidates, key=lambda r: r.created_at)
        _CHECKPOINTS.pop(oldest.job_id, None)
        total -= oldest.total_disk_bytes
        _unlink_record_files(oldest)


def _write_atomic(path: str, data: bytes) -> None:
    tmp_path = f"{path}.tmp"
    try:
        with open(tmp_path, "wb") as fp:
            fp.write(data)
        os.replace(tmp_path, path)
    except Exception:
        _safe_unlink(tmp_path)
        _safe_unlink(path)
        raise


def init_checkpoint(
    *,
    job_id: str,
    owner_subject: str,
    source_mode: str,
    basemap_name: str = "",
    output_name: str = "",
    task_preset: str = "superResolution",
    prompt: str = "",
    ai_mode: str = "platform",
    target_model: str = "",
    target_protocol: str = "auto",
    size: str = "",
    merged_extra: Optional[Dict[str, Any]] = None,
    auto_vectorize: bool = False,
    raw_vectorize_config: Optional[str] = None,
    grid_cols: int = 1,
    grid_rows: int = 1,
    overlap_ratio: float = 0.06,
    blend_mode: str = "auto",
) -> PipelineCheckpointRecord:
    """创建或初始化任务的非敏感断点记录（不含 api_token / api_url）。"""
    clean_id = str(job_id or "").strip()
    if not _JOB_ID_RE.fullmatch(clean_id):
        raise ValueError("job_id 无效")
    now = time.monotonic()
    with _LOCK:
        _evict_expired_locked(now)
        _evict_over_limits_locked(0, exclude_job_id=clean_id, owner_subject=owner_subject)
        rec = PipelineCheckpointRecord(
            job_id=clean_id,
            owner_subject=owner_subject,
            created_at=now,
            expires_at=now + CHECKPOINT_TTL_SECONDS,
            source_mode=str(source_mode or "basemap"),
            basemap_name=str(basemap_name or "")[:100],
            output_name=str(output_name or "")[:80],
            task_preset=str(task_preset or "superResolution")[:64],
            prompt=str(prompt or ""),
            ai_mode=str(ai_mode or "platform"),
            target_model=str(target_model or "")[:160],
            target_protocol=str(target_protocol or "auto")[:40],
            size=str(size or "")[:32],
            merged_extra=dict(merged_extra or {}),
            auto_vectorize=bool(auto_vectorize),
            raw_vectorize_config=raw_vectorize_config,
            grid_cols=max(1, int(grid_cols)),
            grid_rows=max(1, int(grid_rows)),
            overlap_ratio=float(overlap_ratio),
            blend_mode=str(blend_mode or "auto"),
        )
        prev = _CHECKPOINTS.pop(clean_id, None)
        if prev is not None:
            _unlink_record_files(prev)
        _CHECKPOINTS[clean_id] = rec
        return _snapshot_record(rec)


def save_checkpoint_prepare(
    job_id: str,
    owner_subject: str,
    *,
    ref_bytes: bytes,
    ref_filename: str,
    stem: str,
    metadata_dict: Dict[str, Any],
    ref_preview_data_url: str,
    detail: str,
    elapsed_ms: int,
) -> None:
    """持久化阶段 1（prepare）参照图与坐标元数据。"""
    if not ref_bytes:
        return
    now = time.monotonic()
    with _LOCK:
        _evict_expired_locked(now)
        rec = _CHECKPOINTS.get(str(job_id or "").strip())
        if rec is None or rec.owner_subject != owner_subject:
            return
        _evict_over_limits_locked(len(ref_bytes), exclude_job_id=rec.job_id)
        ref_path = os.path.join(_ensure_dir(), f"{rec.job_id}.ref.png")
        _write_atomic(ref_path, ref_bytes)
        rec.prepare_done = True
        rec.ref_path = ref_path
        rec.ref_bytes_len = len(ref_bytes)
        rec.ref_filename = str(ref_filename or "reference.png")
        rec.stem = str(stem or "georef")
        rec.metadata_dict = dict(metadata_dict)
        rec.ref_preview_data_url = str(ref_preview_data_url or "")
        rec.prepare_detail = str(detail or "")
        rec.prepare_elapsed_ms = int(elapsed_ms or 0)
        rec.expires_at = now + CHECKPOINT_TTL_SECONDS


def save_checkpoint_generate(
    job_id: str,
    owner_subject: str,
    *,
    gen_bytes: bytes,
    gen_mime_type: str,
    width: int,
    height: int,
    protocol_used: str,
    text_note: str,
    ai_preview_data_url: str,
    detail: str,
    elapsed_ms: int,
    quota_charged: bool,
    quota_snapshot: Optional[Dict[str, Any]],
) -> None:
    """持久化阶段 2（generate）AI 生图结果与扣费标记（避免续跑重复调用/扣费）。"""
    if not gen_bytes:
        return
    now = time.monotonic()
    with _LOCK:
        _evict_expired_locked(now)
        rec = _CHECKPOINTS.get(str(job_id or "").strip())
        if rec is None or rec.owner_subject != owner_subject:
            return
        _evict_over_limits_locked(len(gen_bytes), exclude_job_id=rec.job_id)
        gen_path = os.path.join(_ensure_dir(), f"{rec.job_id}.gen.bin")
        _write_atomic(gen_path, gen_bytes)
        rec.generate_done = True
        rec.gen_path = gen_path
        rec.gen_bytes_len = len(gen_bytes)
        rec.gen_mime_type = str(gen_mime_type or "image/png")
        rec.gen_width = int(width or 0)
        rec.gen_height = int(height or 0)
        rec.protocol_used = str(protocol_used or "auto")
        rec.text_note = str(text_note or "")
        rec.ai_preview_data_url = str(ai_preview_data_url or "")
        rec.generate_detail = str(detail or "")
        rec.generate_elapsed_ms = int(elapsed_ms or 0)
        rec.quota_charged = bool(quota_charged)
        rec.quota_snapshot = dict(quota_snapshot) if isinstance(quota_snapshot, dict) else None
        rec.expires_at = now + CHECKPOINT_TTL_SECONDS


def save_checkpoint_restore(
    job_id: str,
    owner_subject: str,
    *,
    staged_raster_id: str,
    detail: str,
    elapsed_ms: int,
) -> None:
    """记录阶段 3（restore）已写入 raster_cache 的暂存 raster_id。"""
    now = time.monotonic()
    with _LOCK:
        _evict_expired_locked(now)
        rec = _CHECKPOINTS.get(str(job_id or "").strip())
        if rec is None or rec.owner_subject != owner_subject:
            return
        rec.restore_done = True
        rec.staged_raster_id = str(staged_raster_id or "")
        rec.restore_detail = str(detail or "")
        rec.restore_elapsed_ms = int(elapsed_ms or 0)
        rec.expires_at = now + CHECKPOINT_TTL_SECONDS


def get_checkpoint(job_id: str, owner_subject: str) -> Optional[PipelineCheckpointRecord]:
    """按用户隔离读取检查点；非法 ID、过期或归属不匹配返回 None。"""
    clean_id = str(job_id or "").strip()
    if not _JOB_ID_RE.fullmatch(clean_id):
        return None
    now = time.monotonic()
    with _LOCK:
        _evict_expired_locked(now)
        rec = _CHECKPOINTS.get(clean_id)
        if rec is None or rec.owner_subject != owner_subject:
            return None
        return _snapshot_record(rec)


def read_checkpoint_ref_bytes(rec: PipelineCheckpointRecord) -> Optional[bytes]:
    if not rec.ref_path or not os.path.isfile(rec.ref_path):
        return None
    try:
        with open(rec.ref_path, "rb") as fp:
            return fp.read()
    except OSError:
        return None


def read_checkpoint_gen_bytes(rec: PipelineCheckpointRecord) -> Optional[bytes]:
    if not rec.gen_path or not os.path.isfile(rec.gen_path):
        return None
    try:
        with open(rec.gen_path, "rb") as fp:
            return fp.read()
    except OSError:
        return None


def get_checkpoint_remaining_sec(rec: Optional[PipelineCheckpointRecord]) -> int:
    if rec is None:
        return 0
    return max(0, int(rec.expires_at - time.monotonic()))


def _has_all_grid_files(rec: PipelineCheckpointRecord, paths: Dict[str, str]) -> bool:
    expected = rec.grid_cols * rec.grid_rows
    return expected > 1 and len(paths) >= expected and all(bool(p and os.path.isfile(p)) for p in paths.values())


def count_pending_grid_tiles(rec: Optional[PipelineCheckpointRecord]) -> int:
    """统计分幅检查点中尚未成功落盘生成图的子图数量。"""
    if rec is None or not rec.is_tiled:
        return 0
    manifest_tiles = (rec.grid_manifest_dict or {}).get("tiles") or []
    tile_ids = [str(t.get("tile_id") or "") for t in manifest_tiles if t.get("tile_id")]
    if not tile_ids:
        return max(0, rec.grid_cols * rec.grid_rows - len(rec.tile_gen_paths))
    return sum(1 for tid in tile_ids if not (rec.tile_gen_paths.get(tid) and os.path.isfile(rec.tile_gen_paths[tid])))


def save_checkpoint_grid_prepare(
    job_id: str, owner_subject: str, *, tiles: list, manifest_dict: Dict[str, Any],
    stem: str, ref_preview_data_url: str, detail: str, elapsed_ms: int,
) -> None:
    """持久化分幅任务阶段 1 的 manifest 与全部子图参照 PNG。"""
    incoming = sum(len(item["png_bytes"]) for item in tiles)
    now = time.monotonic()
    with _LOCK:
        _evict_expired_locked(now)
        rec = _CHECKPOINTS.get(str(job_id or "").strip())
        if rec is None or rec.owner_subject != owner_subject:
            return
        _evict_over_limits_locked(incoming, exclude_job_id=rec.job_id)
        d = _ensure_dir()
        paths: Dict[str, str] = {}
        for item in tiles:
            tid = re.sub(r"[^a-zA-Z0-9_-]", "", str(item["tile_id"]))
            p = os.path.join(d, f"{rec.job_id}.tile_{tid}.ref.png")
            _write_atomic(p, item["png_bytes"])
            paths[tid] = p
        rec.prepare_done = True
        rec.grid_manifest_dict = dict(manifest_dict)
        rec.metadata_dict = dict(manifest_dict.get("parent_metadata") or {})
        rec.tile_ref_paths = paths
        rec.tile_ref_bytes_len = incoming
        rec.stem = str(stem or "georef_grid")
        rec.ref_preview_data_url = str(ref_preview_data_url or "")
        rec.prepare_detail = str(detail or "")
        rec.prepare_elapsed_ms = int(elapsed_ms or 0)
        rec.expires_at = now + CHECKPOINT_TTL_SECONDS


def save_checkpoint_grid_tile_gen(
    job_id: str, owner_subject: str, *, tile_id: str, gen_bytes: bytes, gen_mime_type: str,
    width: int, height: int, protocol_used: str, quota_charged: bool = False,
) -> None:
    """单幅子图 AI 生成成功后立即落盘检查点（避免后续子图失败丢失成果）。"""
    if not gen_bytes:
        return
    tid = re.sub(r"[^a-zA-Z0-9_-]", "", str(tile_id))
    now = time.monotonic()
    with _LOCK:
        _evict_expired_locked(now)
        rec = _CHECKPOINTS.get(str(job_id or "").strip())
        if rec is None or rec.owner_subject != owner_subject:
            return
        _evict_over_limits_locked(len(gen_bytes), exclude_job_id=rec.job_id)
        p = os.path.join(_ensure_dir(), f"{rec.job_id}.tile_{tid}.gen.bin")
        _write_atomic(p, gen_bytes)
        prev_len = int((rec.tile_gen_meta.get(tid) or {}).get("bytes_len") or 0)
        rec.tile_gen_paths[tid] = p
        rec.tile_gen_mimes[tid] = str(gen_mime_type or "image/png")
        rec.tile_gen_meta[tid] = {"width": int(width), "height": int(height), "bytes_len": len(gen_bytes)}
        rec.tile_gen_bytes_len = max(0, rec.tile_gen_bytes_len - prev_len) + len(gen_bytes)
        rec.protocol_used = str(protocol_used or rec.protocol_used or "auto")
        if quota_charged:
            rec.tile_quota_charged_count += 1
        if _has_all_grid_files(rec, rec.tile_gen_paths):
            rec.generate_done = True
        rec.expires_at = now + CHECKPOINT_TTL_SECONDS


def read_checkpoint_grid_ref_bytes(rec: PipelineCheckpointRecord, tile_id: str) -> Optional[bytes]:
    p = (rec.tile_ref_paths or {}).get(tile_id)
    if not p or not os.path.isfile(p):
        return None
    try:
        with open(p, "rb") as fp:
            return fp.read()
    except OSError:
        return None


def read_checkpoint_grid_gen_bytes(rec: PipelineCheckpointRecord, tile_id: str) -> Optional[bytes]:
    p = (rec.tile_gen_paths or {}).get(tile_id)
    if not p or not os.path.isfile(p):
        return None
    try:
        with open(p, "rb") as fp:
            return fp.read()
    except OSError:
        return None


def compute_resume_stage(
    rec: Optional[PipelineCheckpointRecord],
    owner_subject: str,
    requested_from_stage: Optional[str] = None,
) -> Optional[str]:
    """判定该检查点可安全续跑的入口阶段（无可用产物时返回 None）。"""
    if rec is None or rec.owner_subject != owner_subject:
        return None
    if rec.expires_at <= time.monotonic():
        return None

    if rec.is_tiled:
        has_prepare = bool(rec.prepare_done and rec.grid_manifest_dict and _has_all_grid_files(rec, rec.tile_ref_paths))
        has_generate = bool(has_prepare and _has_all_grid_files(rec, rec.tile_gen_paths))
    else:
        has_prepare = bool(rec.prepare_done and rec.metadata_dict and rec.ref_path and os.path.isfile(rec.ref_path))
        has_generate = bool(has_prepare and rec.generate_done and rec.gen_path and os.path.isfile(rec.gen_path))
    has_restore = bool(
        rec.restore_done and rec.staged_raster_id and has_staged_raster(rec.staged_raster_id, owner_subject)
    )

    max_stage: Optional[str] = None
    if has_restore:
        max_stage = "vectorize"
    elif has_generate:
        max_stage = "restore"
    elif has_prepare:
        max_stage = "generate"

    if max_stage is None:
        return None

    req = str(requested_from_stage or "").strip().lower()
    if not req:
        return max_stage
    if req == "vectorize" and has_restore:
        return "vectorize"
    if req == "restore" and has_generate:
        return "restore"
    if req == "generate" and has_prepare:
        return "generate"
    return None


def clone_checkpoint_for_resume(
    source_job_id: str,
    new_job_id: str,
    owner_subject: str,
    *,
    from_stage: Optional[str] = None,
    config_overrides: Optional[Dict[str, Any]] = None,
) -> Optional[PipelineCheckpointRecord]:
    """将源任务检查点文件复制到新任务 ID，并清理目标续跑阶段及之后的陈旧产物状态。"""
    src_id = str(source_job_id or "").strip()
    dst_id = str(new_job_id or "").strip()
    if not _JOB_ID_RE.fullmatch(src_id) or not _JOB_ID_RE.fullmatch(dst_id):
        return None
    req_stage = str(from_stage or "").strip().lower()
    now = time.monotonic()
    with _LOCK:
        _evict_expired_locked(now)
        src = _CHECKPOINTS.get(src_id)
        if src is None or src.owner_subject != owner_subject:
            return None
        need_ref = req_stage in {"generate", "restore", ""} or not req_stage
        need_gen = req_stage in {"restore"}
        need_restore = req_stage == "vectorize"
        if src.is_tiled:
            if need_ref and not (src.prepare_done and src.grid_manifest_dict and _has_all_grid_files(src, src.tile_ref_paths)):
                return None
            if need_gen and not _has_all_grid_files(src, src.tile_gen_paths):
                return None
        else:
            if need_ref and not (src.prepare_done and src.metadata_dict and src.ref_path and os.path.isfile(src.ref_path)):
                return None
            if need_gen and not (src.generate_done and src.gen_path and os.path.isfile(src.gen_path)):
                return None
        if need_restore and not (src.restore_done and src.staged_raster_id and has_staged_raster(src.staged_raster_id, owner_subject)):
            return None

        _evict_over_limits_locked(src.total_disk_bytes, exclude_job_id=src_id, owner_subject=owner_subject)
        dst_dir = _ensure_dir()
        new_ref_path: Optional[str] = None
        new_gen_path: Optional[str] = None
        new_tile_refs: Dict[str, str] = {}
        new_tile_gens: Dict[str, str] = {}
        keep_gen = req_stage in {"restore", "vectorize"} or (not req_stage and src.generate_done)
        keep_partial_tile_gens = src.is_tiled and (
            req_stage in {"restore", "vectorize", ""}
            or (req_stage == "generate" and not _has_all_grid_files(src, src.tile_gen_paths))
        )
        keep_restore = req_stage == "vectorize" or (not req_stage and src.restore_done)
        try:
            if src.prepare_done and src.ref_path and os.path.isfile(src.ref_path):
                new_ref_path = os.path.join(dst_dir, f"{dst_id}.ref.png")
                shutil.copyfile(src.ref_path, new_ref_path)
            if keep_gen and src.generate_done and src.gen_path and os.path.isfile(src.gen_path):
                new_gen_path = os.path.join(dst_dir, f"{dst_id}.gen.bin")
                shutil.copyfile(src.gen_path, new_gen_path)
            if src.is_tiled:
                for tid, rp in (src.tile_ref_paths or {}).items():
                    if rp and os.path.isfile(rp):
                        np_ref = os.path.join(dst_dir, f"{dst_id}.tile_{tid}.ref.png")
                        shutil.copyfile(rp, np_ref)
                        new_tile_refs[tid] = np_ref
                if keep_partial_tile_gens:
                    for tid, gp in (src.tile_gen_paths or {}).items():
                        if gp and os.path.isfile(gp):
                            np_gen = os.path.join(dst_dir, f"{dst_id}.tile_{tid}.gen.bin")
                            shutil.copyfile(gp, np_gen)
                            new_tile_gens[tid] = np_gen
        except OSError:
            _safe_unlink(new_ref_path)
            _safe_unlink(new_gen_path)
            for p in (*new_tile_refs.values(), *new_tile_gens.values()):
                _safe_unlink(p)
            return None

        if need_gen and not (new_gen_path or (src.is_tiled and len(new_tile_gens) >= src.grid_cols * src.grid_rows)):
            _safe_unlink(new_ref_path)
            for p in (*new_tile_refs.values(), *new_tile_gens.values()):
                _safe_unlink(p)
            return None

        ov = dict(config_overrides or {})
        cloned = PipelineCheckpointRecord(
            job_id=dst_id,
            owner_subject=owner_subject,
            created_at=now,
            expires_at=now + CHECKPOINT_TTL_SECONDS,
            source_mode=src.source_mode,
            basemap_name=src.basemap_name,
            output_name=str(ov.get("output_name", src.output_name) or "")[:80],
            task_preset=str(ov.get("task_preset", src.task_preset) or "superResolution")[:64],
            prompt=str(ov.get("prompt", src.prompt) or ""),
            ai_mode=str(ov.get("ai_mode", src.ai_mode) or "platform"),
            target_model=str(ov.get("target_model", src.target_model) or "")[:160],
            target_protocol=str(ov.get("target_protocol", src.target_protocol) or "auto")[:40],
            size=str(ov.get("size", src.size) or "")[:32],
            merged_extra=dict(ov.get("merged_extra", src.merged_extra) or {}),
            auto_vectorize=bool(ov.get("auto_vectorize", src.auto_vectorize)),
            raw_vectorize_config=ov.get("raw_vectorize_config", src.raw_vectorize_config),
            prepare_done=bool((new_ref_path or (src.is_tiled and new_tile_refs)) and src.prepare_done),
            ref_path=new_ref_path,
            ref_bytes_len=src.ref_bytes_len if new_ref_path else 0,
            ref_filename=src.ref_filename,
            stem=src.stem,
            metadata_dict=dict(src.metadata_dict) if src.metadata_dict else None,
            ref_preview_data_url=src.ref_preview_data_url,
            prepare_detail=src.prepare_detail,
            prepare_elapsed_ms=src.prepare_elapsed_ms,
            generate_done=bool(keep_gen and (new_gen_path or (src.is_tiled and len(new_tile_gens) >= src.grid_cols * src.grid_rows)) and src.generate_done),
            gen_path=new_gen_path if keep_gen else None,
            gen_bytes_len=src.gen_bytes_len if (keep_gen and new_gen_path) else 0,
            gen_mime_type=src.gen_mime_type if keep_gen else "image/png",
            gen_width=src.gen_width if keep_gen else 0,
            gen_height=src.gen_height if keep_gen else 0,
            protocol_used=src.protocol_used if keep_gen else "auto",
            text_note=src.text_note if keep_gen else "",
            ai_preview_data_url=src.ai_preview_data_url if (keep_gen or new_tile_gens) else "",
            generate_detail=src.generate_detail if keep_gen else "",
            generate_elapsed_ms=src.generate_elapsed_ms if keep_gen else 0,
            quota_charged=src.quota_charged if keep_gen else False,
            quota_snapshot=dict(src.quota_snapshot) if ((keep_gen or new_tile_gens) and isinstance(src.quota_snapshot, dict)) else None,
            restore_done=bool(keep_restore and src.restore_done),
            staged_raster_id=src.staged_raster_id if keep_restore else "",
            restore_detail=src.restore_detail if keep_restore else "",
            restore_elapsed_ms=src.restore_elapsed_ms if keep_restore else 0,
            grid_cols=src.grid_cols,
            grid_rows=src.grid_rows,
            overlap_ratio=src.overlap_ratio,
            blend_mode=str(ov.get("blend_mode", src.blend_mode) or "auto"),
            grid_manifest_dict=dict(src.grid_manifest_dict) if src.grid_manifest_dict else None,
            tile_ref_paths=new_tile_refs,
            tile_ref_bytes_len=src.tile_ref_bytes_len if new_tile_refs else 0,
            tile_gen_paths=new_tile_gens,
            tile_gen_mimes={k: v for k, v in (src.tile_gen_mimes or {}).items() if k in new_tile_gens},
            tile_gen_bytes_len=sum(int((src.tile_gen_meta.get(k) or {}).get("bytes_len") or 0) for k in new_tile_gens),
            tile_gen_meta={k: dict(v) for k, v in (src.tile_gen_meta or {}).items() if k in new_tile_gens},
            tile_quota_charged_count=src.tile_quota_charged_count if new_tile_gens else 0,
        )
        _CHECKPOINTS[dst_id] = cloned
        return _snapshot_record(cloned)


def delete_checkpoint(job_id: str) -> None:
    clean_id = str(job_id or "").strip()
    if not clean_id:
        return
    with _LOCK:
        rec = _CHECKPOINTS.pop(clean_id, None)
        if rec is not None:
            _unlink_record_files(rec)


def clear_checkpoints() -> None:
    with _LOCK:
        for rec in _CHECKPOINTS.values():
            _unlink_record_files(rec)
        _CHECKPOINTS.clear()


def new_checkpoint_job_id() -> str:
    return uuid.uuid4().hex
