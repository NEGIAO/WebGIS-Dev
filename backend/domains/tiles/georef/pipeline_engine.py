# -*- coding: utf-8 -*-
"""AI 影像地理重建一键流水线异步调度引擎。

职责：
- 维护按 `owner_subject` 隔离的内存任务表（TTL 20 分钟、全局活跃并发 6、单用户活跃 1）；
- 依次编排 4 个阶段：
  1. `prepare`（在线底图 `export_png` 或自有 GeoTIFF `extract_from_geotiff`）
  2. `generate`（平台/自定义通用生图 API；平台模式仅在成功返回后扣减额度）
  3. `restore`（无损回注 GeoTIFF 并写入 `raster_cache`，附带 AI 原始图 `.src`）
  4. `vectorize`（可选：按任务预设智能匹配 `VectorizeConfig` 并暂存 GeoJSON；0 要素或非致命参数错误仅记 warning，照常交付 GeoTIFF）

安全不变量：
- `PipelineJob` **绝不存储** `api_token` 或完整自定义 `api_url`；
- 阶段 2 结束后立即清空局部 `target_token` 变量；
- 异常信息经 `_redact_token` 与 `sanitize_log_text` 双重脱敏。
"""

from __future__ import annotations

import asyncio
import base64
from dataclasses import dataclass, field
from datetime import datetime
import logging
import re
import time
from typing import Any, Dict, List, Optional, Tuple
import uuid

from fastapi import HTTPException
from fastapi.concurrency import run_in_threadpool

from api.auth.quota import (
    _consume_api_quota_sync,
    _precheck_api_quota_sync,
    _refund_api_quota_sync,
    quota_exceeded_detail,
)
from core.log_sanitizer import sanitize_log_text
from core.time_utils import BEIJING_TZ

from .ai_generate_engine import (
    AiImageUpstreamError,
    _redact_token,
    _validate_and_build_preview,
    generate_image_via_api,
)
from .ai_generate_router import _acquire_ai_gen_slot
from .metadata import GeorefMetadata, parse_metadata
from .pipeline_checkpoint import (
    CHECKPOINT_TTL_SECONDS, PipelineCheckpointRecord, clear_checkpoints, compute_resume_stage,
    delete_checkpoint, get_checkpoint, get_checkpoint_remaining_sec, init_checkpoint,
    read_checkpoint_gen_bytes, read_checkpoint_ref_bytes, save_checkpoint_generate,
    save_checkpoint_prepare, save_checkpoint_restore,
)
from .raster_cache import STAGED_TTL_SECONDS, get_staged_raster, put_staged_raster, put_staged_vector, touch_staged_raster
from .router import (
    _acquire_georef_slot, _safe_name, export_png, extract_from_geotiff,
    inspect_raster_for_vectorize, restore_geotiff, vectorize_raster,
)
from .upstream_errors import GeorefTileUpstreamError

logger = logging.getLogger(__name__)

PIPELINE_JOB_TTL_SECONDS = CHECKPOINT_TTL_SECONDS  # 40 分钟，与 raster_cache / checkpoint 对齐
MAX_PIPELINE_JOBS = 64
MAX_PIPELINE_JOBS_PER_USER = 4
MAX_ACTIVE_JOBS_GLOBAL = 6
MAX_ACTIVE_JOBS_PER_USER = 1

_JOB_ID_RE = re.compile(r"^[0-9a-f]{32}$")
_ACTIVE_STATES = frozenset({"queued", "running"})

# 与前端 georefPromptPresets.ts 保持单一事实来源数值一致
_LAND_COVER_CLASSES: Tuple[Tuple[str, str, str], ...] = (
    ("cropland", "耕地", "#facc15"),
    ("forest", "林地植被", "#22c55e"),
    ("water", "水体", "#2563eb"),
    ("building", "建设用地", "#ef4444"),
    ("road", "道路交通", "#a855f7"),
    ("bare_soil", "裸土未利用地", "#d97706"),
)

_SINGLE_EXTRACT_CLASSES: Dict[str, Tuple[str, str, str]] = {
    "roadExtract": ("road", "道路交通", "#ff00ff"),
    "buildingExtract": ("building", "建设用地", "#ff0080"),
    "waterExtract": ("water", "水体", "#00ffff"),
    "vegetationExtract": ("vegetation", "林地植被", "#00ff40"),
}


@dataclass
class PipelineStageState:
    """单个流水线阶段的运行快照。"""

    id: str
    status: str = "pending"  # pending | running | done | skipped | error | cancelled
    detail: str = ""
    started_at: float = 0.0
    elapsed_ms: int = 0

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "status": self.status,
            "detail": self.detail,
            "elapsed_ms": int(self.elapsed_ms),
        }


@dataclass
class PipelineJob:
    """单个用户一键流水线任务状态（不含任何密钥或完整第三方 URL）。"""

    job_id: str
    owner_subject: str
    auto_vectorize: bool
    state: str = "queued"  # queued | running | completed | failed | cancelled
    current_stage: str = "prepare"
    created_at: float = field(default_factory=time.monotonic)
    expires_at: float = 0.0
    finished_at: float = 0.0
    stages: List[PipelineStageState] = field(default_factory=list)
    ref_preview_data_url: str = ""
    ai_preview_data_url: str = ""
    warning: str = ""
    error: str = ""
    error_code: str = ""
    quota: Optional[Dict[str, Any]] = None
    quota_cost: int = 0
    resumed_from_job_id: str = ""
    tile_grid: Optional[Dict[str, Any]] = None
    result: Optional[Dict[str, Any]] = None
    task: Optional[asyncio.Task[None]] = None


_JOBS: Dict[str, PipelineJob] = {}


def _build_initial_stages(auto_vectorize: bool) -> List[PipelineStageState]:
    return [
        PipelineStageState(id="prepare", status="pending"),
        PipelineStageState(id="generate", status="pending"),
        PipelineStageState(id="restore", status="pending"),
        PipelineStageState(id="vectorize", status="pending" if auto_vectorize else "skipped"),
    ]


def _get_stage(job: PipelineJob, stage_id: str) -> PipelineStageState:
    for stage in job.stages:
        if stage.id == stage_id:
            return stage
    extra = PipelineStageState(id=stage_id)
    job.stages.append(extra)
    return extra


def _mark_stage_running(job: PipelineJob, stage_id: str, detail: str = "") -> None:
    job.current_stage = stage_id
    stage = _get_stage(job, stage_id)
    stage.status = "running"
    stage.started_at = time.monotonic()
    stage.detail = detail


def _mark_stage_done(job: PipelineJob, stage_id: str, detail: str = "") -> None:
    stage = _get_stage(job, stage_id)
    if stage.started_at > 0:
        stage.elapsed_ms = max(0, int((time.monotonic() - stage.started_at) * 1000))
    stage.status = "done"
    if detail:
        stage.detail = detail


def _mark_stage_error(job: PipelineJob, stage_id: str, detail: str = "") -> None:
    stage = _get_stage(job, stage_id)
    if stage.started_at > 0:
        stage.elapsed_ms = max(0, int((time.monotonic() - stage.started_at) * 1000))
    stage.status = "error"
    if detail:
        stage.detail = detail


def _append_warning(job: PipelineJob, message: str) -> None:
    clean = str(message or "").strip()
    if not clean:
        return
    if not job.warning:
        job.warning = clean
    elif clean not in job.warning:
        job.warning = f"{job.warning}；{clean}"


def _evict_expired_jobs(now: Optional[float] = None) -> None:
    cur = time.monotonic() if now is None else now
    expired_ids = [
        jid for jid, job in _JOBS.items()
        if job.state not in _ACTIVE_STATES and job.expires_at > 0 and job.expires_at <= cur
    ]
    for jid in expired_ids:
        _JOBS.pop(jid, None)
        delete_checkpoint(jid)


def count_active_jobs(owner_subject: str) -> Tuple[int, int]:
    """返回 `(全局活跃数, 当前主体活跃数)`。"""
    _evict_expired_jobs()
    global_active = 0
    user_active = 0
    for job in _JOBS.values():
        if job.state in _ACTIVE_STATES:
            global_active += 1
            if job.owner_subject == owner_subject:
                user_active += 1
    return global_active, user_active


def create_pipeline_job(
    *,
    owner_subject: str,
    auto_vectorize: bool,
    quota_cost: int = 0,
    resumed_from_job_id: str = "",
    job_id: Optional[str] = None,
) -> PipelineJob:
    """创建并登记一个新的流水线任务（仅含非敏感展示状态）。"""
    now = time.monotonic()
    _evict_expired_jobs(now)
    # 优先淘汰当前用户超额的已结束旧条目，避免单用户刷满全局 64 条挤占其他用户
    user_finished = sorted(
        (j for j in _JOBS.values() if j.owner_subject == owner_subject and j.state not in _ACTIVE_STATES),
        key=lambda j: j.created_at,
    )
    while len(user_finished) >= MAX_PIPELINE_JOBS_PER_USER:
        victim = user_finished.pop(0)
        _JOBS.pop(victim.job_id, None)
        delete_checkpoint(victim.job_id)

    # 若总数超限，优先淘汰已结束的最旧条目
    while len(_JOBS) >= MAX_PIPELINE_JOBS:
        finished = [j for j in _JOBS.values() if j.state not in _ACTIVE_STATES]
        if not finished:
            break
        oldest = min(finished, key=lambda j: j.created_at)
        _JOBS.pop(oldest.job_id, None)
        delete_checkpoint(oldest.job_id)

    clean_job_id = str(job_id or "").strip() or uuid.uuid4().hex
    if not _JOB_ID_RE.fullmatch(clean_job_id):
        raise ValueError("job_id 无效")

    job = PipelineJob(
        job_id=clean_job_id,
        owner_subject=owner_subject,
        auto_vectorize=bool(auto_vectorize),
        state="queued",
        current_stage="prepare",
        created_at=now,
        expires_at=now + PIPELINE_JOB_TTL_SECONDS,
        stages=_build_initial_stages(bool(auto_vectorize)),
        quota_cost=max(0, int(quota_cost)),
        resumed_from_job_id=str(resumed_from_job_id or ""),
    )
    _JOBS[job.job_id] = job
    return job


def remove_pipeline_job(job_id: str) -> None:
    """回滚尚未启动的占位任务（供入队/克隆失败兜底）。"""
    clean_id = str(job_id or "").strip()
    if clean_id:
        _JOBS.pop(clean_id, None)


def get_pipeline_job(job_id: str, owner_subject: str) -> Optional[PipelineJob]:
    """按用户隔离读取流水线任务；非法 ID、过期或归属不匹配返回 None。"""
    clean_id = str(job_id or "").strip()
    if not _JOB_ID_RE.fullmatch(clean_id):
        return None
    _evict_expired_jobs()
    job = _JOBS.get(clean_id)
    if job is None or job.owner_subject != owner_subject:
        return None
    return job


def serialize_pipeline_job(job: PipelineJob) -> Dict[str, Any]:
    """序列化任务状态给前端轮询（不含 owner_subject / task / 任何凭证）。"""
    now = time.monotonic()
    end_ref = job.finished_at if job.finished_at > 0 else now
    elapsed_ms = max(0, int((end_ref - job.created_at) * 1000))
    resumable = False
    resume_from_stage: Optional[str] = None
    resume_expires_in_sec = 0
    if job.state not in _ACTIVE_STATES:
        cp = get_checkpoint(job.job_id, job.owner_subject)
        if cp is not None:
            vec_stage = next((s for s in job.stages if s.id == "vectorize"), None)
            vec_incomplete = bool(
                job.state == "completed"
                and (
                    vec_stage is None
                    or vec_stage.status in {"error", "skipped"}
                    or not (job.result or {}).get("vector")
                )
            )
            if job.state in {"failed", "cancelled"}:
                resume_from_stage = compute_resume_stage(cp, job.owner_subject)
            elif vec_incomplete:
                resume_from_stage = compute_resume_stage(cp, job.owner_subject, "vectorize")
            if resume_from_stage:
                resumable = True
                resume_expires_in_sec = get_checkpoint_remaining_sec(cp)
    return {
        "job_id": job.job_id, "state": job.state, "current_stage": job.current_stage,
        "auto_vectorize": job.auto_vectorize, "elapsed_ms": elapsed_ms, "stages": [s.to_dict() for s in job.stages],
        "ref_preview_data_url": job.ref_preview_data_url, "ai_preview_data_url": job.ai_preview_data_url,
        "warning": job.warning, "error": job.error, "error_code": job.error_code, "quota": job.quota,
        "quota_cost": job.quota_cost, "resumable": resumable, "resume_from_stage": resume_from_stage,
        "resume_expires_in_sec": resume_expires_in_sec, "resumed_from_job_id": job.resumed_from_job_id,
        "tile_grid": job.tile_grid, "result": job.result,
    }


def cancel_pipeline_job(job_id: str, owner_subject: str) -> Optional[PipelineJob]:
    """取消当前用户运行中的流水线任务。"""
    job = get_pipeline_job(job_id, owner_subject)
    if job is None:
        return None
    if job.state in _ACTIVE_STATES:
        job.state = "cancelled"
        job.finished_at = time.monotonic()
        job.expires_at = job.finished_at + PIPELINE_JOB_TTL_SECONDS
        for stage in job.stages:
            if stage.status in {"running", "pending"}:
                if stage.status == "running" and stage.started_at > 0:
                    stage.elapsed_ms = max(0, int((job.finished_at - stage.started_at) * 1000))
                stage.status = "cancelled"
        if job.task is not None and not job.task.done():
            job.task.cancel()
    return job


def cancel_all_pipeline_jobs() -> None:
    """应用关闭时取消全部在途任务。"""
    for job in list(_JOBS.values()):
        if job.task is not None and not job.task.done():
            job.task.cancel()


def clear_pipeline_jobs() -> None:
    """清空全部任务与断点检查点（供单元测试隔离使用）。"""
    cancel_all_pipeline_jobs()
    _JOBS.clear()
    clear_checkpoints()


def resolve_pipeline_vectorize_config(
    task_preset: str,
    tif_bytes: bytes,
    raw_config_json: Optional[str] = None,
):
    """按显式 JSON 或任务预设智能生成 `VectorizeConfig`（与前端预设规则保持一致）。"""
    from .vectorize_engine import VectorizeClassGroup, VectorizeConfig

    clean_raw = str(raw_config_json or "").strip()
    if clean_raw:
        return VectorizeConfig.model_validate_json(clean_raw)

    preset = str(task_preset or "").strip()
    if preset == "croplandParcel":
        return VectorizeConfig(
            mode="parcel_instances",
            parcel_class_id="cropland",
            parcel_class_cn="耕地地块",
            morph_clean=False,
            smooth_contour=False,
            simplify_px=0.8,
            connectivity=4,
        )
    if preset == "landCoverClassify":
        return VectorizeConfig(
            mode="rgb_direct",
            classes=[
                VectorizeClassGroup(
                    class_id=cid,
                    class_cn=label,
                    colors=[hex_color],
                    display_color=hex_color,
                )
                for cid, label, hex_color in _LAND_COVER_CLASSES
            ],
            background_colors=[],
            color_tolerance=32.0,
            seamless=True,
            morph_clean=False,
            smooth_contour=True,
            simplify_px=0.8,
        )
    if preset in _SINGLE_EXTRACT_CLASSES:
        cid, label, hex_color = _SINGLE_EXTRACT_CLASSES[preset]
        return VectorizeConfig(
            mode="rgb_direct",
            classes=[
                VectorizeClassGroup(
                    class_id=cid,
                    class_cn=label,
                    colors=[hex_color],
                    display_color=hex_color,
                )
            ],
            background_colors=[],
            color_tolerance=32.0,
            seamless=False,
            morph_clean=False,
            smooth_contour=True,
            simplify_px=0.8,
        )

    # 增强类/自由类预设兜底：先预检透明通道、纯色地块占比与主色色板
    info = inspect_raster_for_vectorize(tif_bytes, None, 12)
    if info.get("has_alpha"):
        return VectorizeConfig(mode="alpha")
    if float(info.get("parcel_candidate_ratio") or 0.0) >= 0.12:
        return VectorizeConfig(
            mode="parcel_instances",
            parcel_class_id="cropland",
            parcel_class_cn="地块要素",
            morph_clean=False,
            smooth_contour=False,
            simplify_px=0.8,
            connectivity=4,
        )
    palette = info.get("palette") or []
    if not palette:
        raise ValueError("未检测到可提取的前景颜色或透明通道")
    if len(palette) >= 2:
        bg_hex = str(palette[0]["hex"])
        fg_items = palette[1:]
    else:
        bg_hex = ""
        fg_items = palette[:1]
    return VectorizeConfig(
        mode="color_classes",
        classes=[
            VectorizeClassGroup(
                class_id=f"class_{idx}",
                class_cn=f"类别 {idx}",
                colors=[str(entry["hex"])],
                display_color=str(entry["hex"]),
            )
            for idx, entry in enumerate(fg_items, start=1)
        ],
        background_colors=[bg_hex] if bg_hex else [],
        color_tolerance=22.0,
        morph_clean=True,
        smooth_contour=True,
    )


async def run_pipeline_job(
    job: PipelineJob,
    *,
    source_mode: str,
    tile_url_template: str = "",
    plan: Optional[Dict[str, Any]] = None,
    basemap_name: str = "",
    geotiff_bytes: Optional[bytes] = None,
    geotiff_filename: str = "input.tif",
    geotiff_max_edge: int = 2048,
    output_name: str = "",
    task_preset: str = "superResolution",
    prompt: str,
    ai_mode: str,
    target_url: str,
    target_token: str,
    target_model: str,
    target_protocol: str,
    size: str = "",
    merged_extra: Optional[Dict[str, Any]] = None,
    username: str = "",
    role: str = "",
    quota_cost: int = 0,
    raw_vectorize_config: Optional[str] = None,
    resume_checkpoint: Optional[PipelineCheckpointRecord] = None,
    resume_from_stage: Optional[str] = None,
    grid_cols: int = 1,
    grid_rows: int = 1,
    overlap_ratio: float = 0.06,
    blend_mode: str = "auto",
) -> None:
    """在后台异步执行完整或断点续跑流水线，保证凭证不落盘且失败不重复扣额度。"""
    local_token = str(target_token or "")
    local_url = str(target_url or "")
    quota_precharged = False
    is_tiled = (grid_cols * grid_rows > 1) or bool(resume_checkpoint and resume_checkpoint.is_tiled)
    skip_prepare = bool(resume_checkpoint and resume_from_stage in {"generate", "restore", "vectorize"})
    skip_generate = bool(resume_checkpoint and resume_from_stage in {"restore", "vectorize"})
    skip_restore = bool(resume_checkpoint and resume_from_stage == "vectorize")
    job.state = "running"

    def _finish_failed(stage_id: str, msg: str, code: str = "PIPELINE_ERROR") -> None:
        if job.state == "cancelled":
            return
        safe_msg = _redact_token(msg, local_token).strip()[:300] or "流水线执行失败"
        _mark_stage_error(job, stage_id, safe_msg)
        job.error = safe_msg
        job.error_code = code
        job.state = "failed"
        job.finished_at = time.monotonic()
        job.expires_at = job.finished_at + PIPELINE_JOB_TTL_SECONDS

    try:
        if resume_checkpoint is None:
            await run_in_threadpool(
                init_checkpoint,
                job_id=job.job_id,
                owner_subject=job.owner_subject,
                source_mode=source_mode,
                basemap_name=basemap_name,
                output_name=output_name,
                task_preset=task_preset,
                prompt=prompt,
                ai_mode=ai_mode,
                target_model=target_model,
                target_protocol=target_protocol,
                size=size,
                merged_extra=merged_extra,
                auto_vectorize=job.auto_vectorize,
                raw_vectorize_config=raw_vectorize_config,
                grid_cols=grid_cols, grid_rows=grid_rows,
                overlap_ratio=overlap_ratio, blend_mode=blend_mode,
            )

        # ── 阶段 1–3：分幅并行分支或单幅分支 ──
        exported_at = datetime.now(BEIJING_TZ).isoformat(timespec="seconds")
        if is_tiled:
            from .pipeline_grid_runner import run_tiled_pipeline_stages

            tiled_out = await run_tiled_pipeline_stages(
                job, mark_stage_running=_mark_stage_running, mark_stage_done=_mark_stage_done,
                get_stage=_get_stage, append_warning=_append_warning, finish_failed=_finish_failed,
                source_mode=source_mode, tile_url_template=tile_url_template, tiled_plan=plan,
                basemap_name=basemap_name, geotiff_bytes=geotiff_bytes, geotiff_filename=geotiff_filename,
                geotiff_max_edge=geotiff_max_edge, output_name=output_name, task_preset=task_preset,
                prompt=prompt, ai_mode=ai_mode, target_url=local_url, target_token=local_token,
                target_model=target_model, target_protocol=target_protocol, size=size, merged_extra=merged_extra,
                username=username, role=role, unit_quota_cost=quota_cost,
                grid_cols=(resume_checkpoint.grid_cols if resume_checkpoint else grid_cols),
                grid_rows=(resume_checkpoint.grid_rows if resume_checkpoint else grid_rows),
                overlap_ratio=(resume_checkpoint.overlap_ratio if resume_checkpoint else overlap_ratio),
                blend_mode=blend_mode, exported_at=exported_at,
                resume_checkpoint=resume_checkpoint, resume_from_stage=resume_from_stage,
            )
            local_token = ""
            local_url = ""
            if tiled_out is None:
                return
            rec, tif_bytes, meta, stem, protocol_used, text_note = tiled_out
        else:
            ref_bytes: Optional[bytes] = None
            meta: GeorefMetadata
            ref_filename: str
            stem: str
            if skip_prepare and resume_checkpoint is not None:
                meta = parse_metadata(resume_checkpoint.metadata_dict or {})
                ref_filename = resume_checkpoint.ref_filename
                stem = resume_checkpoint.stem
                job.ref_preview_data_url = resume_checkpoint.ref_preview_data_url
                if not skip_generate:
                    ref_bytes = await run_in_threadpool(read_checkpoint_ref_bytes, resume_checkpoint)
                    if not ref_bytes:
                        raise ValueError("断点参照影像已失效，请重新运行")
                prep_stage = _get_stage(job, "prepare")
                prep_stage.status = "done"
                prep_stage.elapsed_ms = 0
                prep_stage.detail = f"复用已完成结果 · {resume_checkpoint.prepare_detail}".strip(" ·")
            elif source_mode == "basemap":
                _mark_stage_running(job, "prepare", "正在准备参照影像与坐标元数据…")
                assert plan is not None
                async with _acquire_georef_slot():
                    exp = await export_png(tile_url_template, plan, basemap_name=basemap_name, exported_at=exported_at)
                ref_bytes = exp["png_bytes"]
                meta = exp["metadata"]
                info = exp["info"]
                if isinstance(info.get("planned_zoom"), int) and int(info["zoom"]) < int(info["planned_zoom"]):
                    _append_warning(job, f"所选底图在 z{info['planned_zoom']} 无有效影像，已自动回退至 z{info['zoom']}")
                stem_seed = output_name or f"georef_{basemap_name or 'basemap'}_{info['out_w']}"
                stem = _safe_name(stem_seed)
                ref_filename = f"{stem}.png"
                preview_info = await run_in_threadpool(_validate_and_build_preview, ref_bytes)
                job.ref_preview_data_url = preview_info["preview_data_url"]
                prep_detail = f"z{info['zoom']} · {info['tile_count']} 瓦片 · {info['out_w']}×{info['out_h']}"
                _mark_stage_done(job, "prepare", prep_detail)
                await run_in_threadpool(
                    save_checkpoint_prepare, job.job_id, job.owner_subject,
                    ref_bytes=ref_bytes, ref_filename=ref_filename, stem=stem,
                    metadata_dict=meta.model_dump(), ref_preview_data_url=job.ref_preview_data_url,
                    detail=prep_detail, elapsed_ms=_get_stage(job, "prepare").elapsed_ms,
                )
            else:
                _mark_stage_running(job, "prepare", "正在准备参照影像与坐标元数据…")
                assert geotiff_bytes is not None
                async with _acquire_georef_slot():
                    extracted = await run_in_threadpool(
                        extract_from_geotiff, geotiff_bytes, filename=geotiff_filename,
                        include_png=True, max_edge=geotiff_max_edge, exported_at=exported_at,
                    )
                geotiff_bytes = None
                ref_bytes = await run_in_threadpool(base64.b64decode, extracted["image_base64"])
                meta = parse_metadata(extracted["metadata"])
                info = extracted["info"]
                if info.get("north_up_warped"):
                    _append_warning(job, "输入 GeoTIFF 含旋转/斜切参数，已自动校正为正北影像")
                stem = _safe_name(output_name or re.sub(r"\.[^.]+$", "", geotiff_filename))
                ref_filename = f"{stem}.png"
                preview_info = await run_in_threadpool(_validate_and_build_preview, ref_bytes)
                job.ref_preview_data_url = preview_info["preview_data_url"]
                prep_detail = f"GeoTIFF · {info['out_w']}×{info['out_h']}"
                _mark_stage_done(job, "prepare", prep_detail)
                await run_in_threadpool(
                    save_checkpoint_prepare, job.job_id, job.owner_subject,
                    ref_bytes=ref_bytes, ref_filename=ref_filename, stem=stem,
                    metadata_dict=meta.model_dump(), ref_preview_data_url=job.ref_preview_data_url,
                    detail=prep_detail, elapsed_ms=_get_stage(job, "prepare").elapsed_ms,
                )

            # ── 阶段 2：调用 AI 生图 API ──
            gen_bytes: Optional[bytes] = None
            gen_mime = "image/png"
            protocol_used = "auto"
            text_note = ""
            if skip_generate and resume_checkpoint is not None:
                protocol_used = resume_checkpoint.protocol_used
                text_note = resume_checkpoint.text_note
                job.ai_preview_data_url = resume_checkpoint.ai_preview_data_url
                if resume_checkpoint.quota_snapshot:
                    job.quota = resume_checkpoint.quota_snapshot
                if not skip_restore:
                    gen_bytes = await run_in_threadpool(read_checkpoint_gen_bytes, resume_checkpoint)
                    gen_mime = resume_checkpoint.gen_mime_type
                    if not gen_bytes:
                        raise ValueError("断点生图结果已失效，请从生图阶段重试")
                gen_stage = _get_stage(job, "generate")
                gen_stage.status = "done"
                gen_stage.elapsed_ms = 0
                gen_stage.detail = "复用已生成影像（不重复扣费）"
            else:
                _mark_stage_running(job, "generate", "正在调用 AI 生图服务…")
                if ai_mode == "platform":
                    precheck = await asyncio.to_thread(
                        _precheck_api_quota_sync, username, role, job.owner_subject, quota_cost
                    )
                    if not precheck.get("sufficient", True):
                        detail = quota_exceeded_detail(precheck, role)
                        job.quota = {
                            "limit": precheck.get("limit"),
                            "used": precheck.get("used"),
                            "remaining": precheck.get("remaining"),
                            "usage_date": precheck.get("usage_date"),
                            "quota_subject": precheck.get("quota_subject"),
                        }
                        _finish_failed("generate", detail["message"], "QUOTA_EXCEEDED")
                        return
                    if quota_cost > 0:
                        precharged = await asyncio.to_thread(
                            _consume_api_quota_sync, username, role, job.owner_subject,
                            cost=quota_cost, action="georef_ai_generate", cap_on_exceed=False,
                        )
                        if not precharged.get("allowed", True):
                            detail = quota_exceeded_detail(precharged, role)
                            job.quota = {
                                "limit": precharged.get("limit"),
                                "used": precharged.get("used"),
                                "remaining": precharged.get("remaining"),
                                "usage_date": precharged.get("usage_date"),
                                "quota_subject": precharged.get("quota_subject"),
                            }
                            _finish_failed("generate", detail["message"], "QUOTA_EXCEEDED")
                            return
                        job.quota = precharged
                        quota_precharged = True
                assert ref_bytes is not None
                async with _acquire_ai_gen_slot():
                    gen = await generate_image_via_api(
                        api_url=local_url, api_token=local_token, ref_bytes=ref_bytes,
                        ref_filename=ref_filename, prompt=prompt, model=target_model,
                        protocol=target_protocol, size=size, extra_body=merged_extra or {},
                    )
                local_token = ""
                local_url = ""
                gen_bytes = gen["image_bytes"]
                gen_mime = gen["mime_type"]
                protocol_used = gen["protocol_used"]
                text_note = gen.get("text_note") or ""
                job.ai_preview_data_url = gen["preview_data_url"]
                gen_detail = f"{gen['width']}×{gen['height']} · {protocol_used}"
                _mark_stage_done(job, "generate", gen_detail)
                # 先持久化生成图检查点，再确认扣费已固化（若保存失败/取消则退费）
                await run_in_threadpool(
                    save_checkpoint_generate, job.job_id, job.owner_subject,
                    gen_bytes=gen_bytes, gen_mime_type=gen_mime,
                    width=gen["width"], height=gen["height"], protocol_used=protocol_used,
                    text_note=text_note, ai_preview_data_url=job.ai_preview_data_url,
                    detail=gen_detail, elapsed_ms=_get_stage(job, "generate").elapsed_ms,
                    quota_charged=quota_precharged, quota_snapshot=job.quota,
                )
                quota_precharged = False

            # ── 阶段 3：无损回注 GeoTIFF 并暂存 ──
            if skip_restore and resume_checkpoint is not None:
                hit = await run_in_threadpool(get_staged_raster, resume_checkpoint.staged_raster_id, job.owner_subject)
                if hit is None:
                    raise ValueError("关联的暂存 GeoTIFF 已过期，请从回注阶段续跑")
                rec, tif_bytes = hit
                touched = await run_in_threadpool(touch_staged_raster, rec.raster_id, job.owner_subject)
                if not touched:
                    raise ValueError("关联的暂存 GeoTIFF 已过期，请从回注阶段续跑")
                restore_stage = _get_stage(job, "restore")
                restore_stage.status = "done"
                restore_stage.elapsed_ms = 0
                restore_stage.detail = f"复用暂存 GeoTIFF · {rec.width}×{rec.height}"
            else:
                _mark_stage_running(job, "restore", "正在回注地理坐标并生成 GeoTIFF…")
                assert gen_bytes is not None
                async with _acquire_georef_slot():
                    restored = await run_in_threadpool(restore_geotiff, gen_bytes, meta)
                tif_bytes = restored["tif_bytes"]
                rec = await run_in_threadpool(
                    put_staged_raster, owner_subject=job.owner_subject, tif_bytes=tif_bytes,
                    filename=f"{stem}_ai_restored.tif", width=restored["width"],
                    height=restored["height"], band_count=restored["band_count"],
                    alpha_preserved=bool(restored.get("alpha_preserved")),
                    aspect_warning=bool(restored["aspect_warning"]),
                    downscaled=bool(restored["downscaled"]),
                    source_image_bytes=gen_bytes, source_image_mime=gen_mime,
                )
                restore_detail = f"{rec.width}×{rec.height} · {rec.size_bytes / (1024 * 1024):.1f} MB"
                _mark_stage_done(job, "restore", restore_detail)
                await run_in_threadpool(
                    save_checkpoint_restore, job.job_id, job.owner_subject,
                    staged_raster_id=rec.raster_id, detail=restore_detail,
                    elapsed_ms=_get_stage(job, "restore").elapsed_ms,
                )

        # ── 阶段 4：自动矢量化（可选，非致命降级） ──
        vector_summary: Optional[Dict[str, Any]] = None
        has_existing_vector = bool(rec.vector_path)
        if job.auto_vectorize:
            _mark_stage_running(job, "vectorize", "正在提取矢量要素与拓扑修复…")
            try:
                async with _acquire_georef_slot():
                    vec_cfg = await run_in_threadpool(
                        resolve_pipeline_vectorize_config, task_preset, tif_bytes, raw_vectorize_config,
                    )
                    vec_bytes, stats = await run_in_threadpool(vectorize_raster, tif_bytes, vec_cfg, None)
                feature_count = int(stats.get("feature_count") or 0)
                if feature_count > 0:
                    vec_filename = f"{stem}_vectorized.geojson"
                    await run_in_threadpool(put_staged_vector, rec.raster_id, job.owner_subject, vec_bytes, vec_filename)
                    has_existing_vector = True
                    total_area_m2 = round(float(stats.get("total_area_m2") or 0.0), 2)
                    vector_summary = {
                        "filename": vec_filename, "size_bytes": len(vec_bytes),
                        "feature_count": feature_count, "repaired_count": int(stats.get("repaired_count") or 0),
                        "total_area_m2": total_area_m2, "mode": str(stats.get("mode") or ""),
                        "classes": stats.get("classes") or [],
                    }
                    _mark_stage_done(job, "vectorize", f"{feature_count} 个要素 · {total_area_m2:,.0f} m²")
                else:
                    _mark_stage_done(job, "vectorize", "0 个要素（可精调参数）")
                    _append_warning(job, "矢量化未提取到有效要素，已保留 GeoTIFF 结果，可进入分步工作台调整参数")
            except KeyError:
                _mark_stage_error(job, "vectorize", "关联的暂存 GeoTIFF 已失效")
                _append_warning(job, "暂存 GeoTIFF 在矢量化期间已过期淘汰，请从回注阶段续跑")
            except ValueError as exc:
                safe_vec_err = sanitize_log_text(str(exc))[:180]
                _mark_stage_error(job, "vectorize", safe_vec_err)
                _append_warning(job, f"自动矢量化未完成（{safe_vec_err}），GeoTIFF 已正常生成并暂存")
            except Exception as exc:
                logger.exception("流水线阶段 4 矢量化异常：%s", sanitize_log_text(type(exc).__name__))
                _mark_stage_error(job, "vectorize", "矢量化处理异常，可进入分步工作台重试")
                _append_warning(job, "自动矢量化遇到异常，GeoTIFF 已正常生成并暂存")

        if job.state == "cancelled":
            return
        job.result = {
            "protocol_used": protocol_used,
            "text_note": text_note,
            "metadata": meta.model_dump(),
            "staged": {
                "raster_id": rec.raster_id, "filename": rec.filename,
                "size_bytes": rec.size_bytes, "width": rec.width, "height": rec.height,
                "band_count": rec.band_count, "alpha_preserved": rec.alpha_preserved,
                "aspect_warning": rec.aspect_warning, "downscaled": rec.downscaled,
                "expires_in_sec": STAGED_TTL_SECONDS,
                "has_source_image": bool(rec.source_image_path),
                "has_vector": has_existing_vector,
            },
            "vector": vector_summary,
        }
        job.state = "completed"
        job.finished_at = time.monotonic()
        job.expires_at = job.finished_at + PIPELINE_JOB_TTL_SECONDS
    except asyncio.CancelledError:
        job.state = "cancelled"
        job.finished_at = time.monotonic()
        job.expires_at = job.finished_at + PIPELINE_JOB_TTL_SECONDS
        for stage in job.stages:
            if stage.status in {"running", "pending"}:
                if stage.status == "running" and stage.started_at > 0:
                    stage.elapsed_ms = max(0, int((job.finished_at - stage.started_at) * 1000))
                stage.status = "cancelled"
        raise
    except GeorefTileUpstreamError as exc:
        _finish_failed(job.current_stage, str(exc), exc.code)
    except AiImageUpstreamError as exc:
        _finish_failed(job.current_stage, str(exc), exc.code)
    except HTTPException as exc:
        detail = exc.detail
        msg = str(detail.get("message") or "请求失败") if isinstance(detail, dict) else str(detail)
        code = str(detail.get("code") or "PIPELINE_HTTP_ERROR") if isinstance(detail, dict) else "PIPELINE_HTTP_ERROR"
        _finish_failed(job.current_stage, msg, code)
    except ValueError as exc:
        _finish_failed(job.current_stage, str(exc), "PIPELINE_INVALID_INPUT")
    except Exception as exc:
        logger.exception("流水线执行异常：%s", sanitize_log_text(type(exc).__name__))
        _finish_failed(job.current_stage, "流水线处理失败，请稍后重试", "PIPELINE_INTERNAL_ERROR")
    finally:
        if quota_precharged and quota_cost > 0:
            try:
                await asyncio.to_thread(_refund_api_quota_sync, username, role, quota_cost, job.owner_subject)
            except Exception:
                logger.warning("流水线预扣额度退还失败：%s", job.job_id)
        local_token = ""
        local_url = ""
