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
from .raster_cache import STAGED_TTL_SECONDS, put_staged_raster, put_staged_vector
from .router import (
    _acquire_georef_slot,
    _safe_name,
    export_png,
    extract_from_geotiff,
    inspect_raster_for_vectorize,
    restore_geotiff,
    vectorize_raster,
)
from .upstream_errors import GeorefTileUpstreamError

logger = logging.getLogger(__name__)

PIPELINE_JOB_TTL_SECONDS = 1200  # 20 分钟，与 raster_cache 对齐
MAX_PIPELINE_JOBS = 64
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
) -> PipelineJob:
    """创建并登记一个新的流水线任务（仅含非敏感展示状态）。"""
    now = time.monotonic()
    _evict_expired_jobs(now)
    # 若总数超限，优先淘汰已结束的最旧条目
    while len(_JOBS) >= MAX_PIPELINE_JOBS:
        finished = [j for j in _JOBS.values() if j.state not in _ACTIVE_STATES]
        if not finished:
            break
        oldest = min(finished, key=lambda j: j.created_at)
        _JOBS.pop(oldest.job_id, None)

    job = PipelineJob(
        job_id=uuid.uuid4().hex,
        owner_subject=owner_subject,
        auto_vectorize=bool(auto_vectorize),
        state="queued",
        current_stage="prepare",
        created_at=now,
        expires_at=now + PIPELINE_JOB_TTL_SECONDS,
        stages=_build_initial_stages(bool(auto_vectorize)),
        quota_cost=max(0, int(quota_cost)),
    )
    _JOBS[job.job_id] = job
    return job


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
    return {
        "job_id": job.job_id,
        "state": job.state,
        "current_stage": job.current_stage,
        "auto_vectorize": job.auto_vectorize,
        "elapsed_ms": elapsed_ms,
        "stages": [stage.to_dict() for stage in job.stages],
        "ref_preview_data_url": job.ref_preview_data_url,
        "ai_preview_data_url": job.ai_preview_data_url,
        "warning": job.warning,
        "error": job.error,
        "error_code": job.error_code,
        "quota": job.quota,
        "quota_cost": job.quota_cost,
        "result": job.result,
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
    """清空全部任务（供单元测试隔离使用）。"""
    cancel_all_pipeline_jobs()
    _JOBS.clear()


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
) -> None:
    """在后台异步执行完整 4 阶段流水线，失败或取消时保证凭证不留存且失败不扣额度。"""
    local_token = str(target_token or "")
    local_url = str(target_url or "")
    job.state = "running"

    def _finish_failed(stage_id: str, msg: str, code: str = "PIPELINE_ERROR") -> None:
        safe_msg = _redact_token(msg, local_token).strip()[:300] or "流水线执行失败"
        _mark_stage_error(job, stage_id, safe_msg)
        job.error = safe_msg
        job.error_code = code
        job.state = "failed"
        job.finished_at = time.monotonic()
        job.expires_at = job.finished_at + PIPELINE_JOB_TTL_SECONDS

    try:
        # ── 阶段 1：准备影像与地理坐标 ──
        _mark_stage_running(job, "prepare", "正在准备参照影像与坐标元数据…")
        exported_at = datetime.now(BEIJING_TZ).isoformat(timespec="seconds")
        ref_bytes: bytes
        meta: GeorefMetadata
        ref_filename: str
        stem_seed: str

        if source_mode == "basemap":
            assert plan is not None
            async with _acquire_georef_slot():
                exp = await export_png(
                    tile_url_template,
                    plan,
                    basemap_name=basemap_name,
                    exported_at=exported_at,
                )
            ref_bytes = exp["png_bytes"]
            meta = exp["metadata"]
            info = exp["info"]
            if (
                isinstance(info.get("planned_zoom"), int)
                and int(info["zoom"]) < int(info["planned_zoom"])
            ):
                _append_warning(
                    job,
                    f"所选底图在 z{info['planned_zoom']} 无有效影像，已自动回退至 z{info['zoom']}",
                )
            stem_seed = output_name or f"georef_{basemap_name or 'basemap'}_{info['out_w']}"
            ref_filename = f"{_safe_name(stem_seed)}.png"
            preview_info = await run_in_threadpool(_validate_and_build_preview, ref_bytes)
            job.ref_preview_data_url = preview_info["preview_data_url"]
            _mark_stage_done(
                job,
                "prepare",
                f"z{info['zoom']} · {info['tile_count']} 瓦片 · {info['out_w']}×{info['out_h']}",
            )
        else:
            assert geotiff_bytes is not None
            async with _acquire_georef_slot():
                extracted = await run_in_threadpool(
                    extract_from_geotiff,
                    geotiff_bytes,
                    filename=geotiff_filename,
                    include_png=True,
                    max_edge=geotiff_max_edge,
                    exported_at=exported_at,
                )
            # 释放原始大图引用
            geotiff_bytes = None
            ref_bytes = base64.b64decode(extracted["image_base64"])
            meta = parse_metadata(extracted["metadata"])
            info = extracted["info"]
            if info.get("north_up_warped"):
                _append_warning(job, "输入 GeoTIFF 含旋转/斜切参数，已自动校正为正北影像")
            stem_seed = output_name or re.sub(r"\.[^.]+$", "", geotiff_filename)
            ref_filename = f"{_safe_name(stem_seed)}.png"
            preview_info = await run_in_threadpool(_validate_and_build_preview, ref_bytes)
            job.ref_preview_data_url = preview_info["preview_data_url"]
            _mark_stage_done(job, "prepare", f"GeoTIFF · {info['out_w']}×{info['out_h']}")

        stem = _safe_name(stem_seed)

        # ── 阶段 2：调用 AI 生图 API ──
        _mark_stage_running(job, "generate", "正在调用 AI 生图服务…")
        if ai_mode == "platform":
            precheck = await asyncio.to_thread(
                _precheck_api_quota_sync, username, role, job.owner_subject, quota_cost
            )
            if not precheck.get("sufficient", True):
                detail = quota_exceeded_detail(precheck, role)
                job.quota = detail
                _finish_failed("generate", detail["message"], "QUOTA_EXCEEDED")
                return

        async with _acquire_ai_gen_slot():
            gen = await generate_image_via_api(
                api_url=local_url,
                api_token=local_token,
                ref_bytes=ref_bytes,
                ref_filename=ref_filename,
                prompt=prompt,
                model=target_model,
                protocol=target_protocol,
                size=size,
                extra_body=merged_extra or {},
            )

        # 阶段 2 结束后立即丢弃凭证引用
        local_token = ""
        local_url = ""

        if ai_mode == "platform" and quota_cost > 0:
            job.quota = await asyncio.to_thread(
                _consume_api_quota_sync,
                username,
                role,
                job.owner_subject,
                cost=quota_cost,
                action="georef_ai_generate",
                cap_on_exceed=True,
            )

        job.ai_preview_data_url = gen["preview_data_url"]
        _mark_stage_done(job, "generate", f"{gen['width']}×{gen['height']} · {gen['protocol_used']}")

        # ── 阶段 3：无损回注 GeoTIFF 并暂存 ──
        _mark_stage_running(job, "restore", "正在回注地理坐标并生成 GeoTIFF…")
        async with _acquire_georef_slot():
            restored = await run_in_threadpool(restore_geotiff, gen["image_bytes"], meta)

        tif_filename = f"{stem}_ai_restored.tif"
        rec = await run_in_threadpool(
            put_staged_raster,
            owner_subject=job.owner_subject,
            tif_bytes=restored["tif_bytes"],
            filename=tif_filename,
            width=restored["width"],
            height=restored["height"],
            band_count=restored["band_count"],
            alpha_preserved=bool(restored.get("alpha_preserved")),
            aspect_warning=bool(restored["aspect_warning"]),
            downscaled=bool(restored["downscaled"]),
            source_image_bytes=gen["image_bytes"],
            source_image_mime=gen["mime_type"],
        )
        size_mb = rec.size_bytes / (1024 * 1024)
        _mark_stage_done(job, "restore", f"{rec.width}×{rec.height} · {size_mb:.1f} MB")

        # ── 阶段 4：自动矢量化（可选，非致命降级） ──
        vector_summary: Optional[Dict[str, Any]] = None
        if job.auto_vectorize:
            _mark_stage_running(job, "vectorize", "正在提取矢量要素与拓扑修复…")
            try:
                async with _acquire_georef_slot():
                    vec_cfg = await run_in_threadpool(
                        resolve_pipeline_vectorize_config,
                        task_preset,
                        restored["tif_bytes"],
                        raw_vectorize_config,
                    )
                    vec_bytes, stats = await run_in_threadpool(
                        vectorize_raster,
                        restored["tif_bytes"],
                        vec_cfg,
                        None,
                    )
                feature_count = int(stats.get("feature_count") or 0)
                if feature_count > 0:
                    vec_filename = f"{stem}_vectorized.geojson"
                    await run_in_threadpool(
                        put_staged_vector,
                        rec.raster_id,
                        job.owner_subject,
                        vec_bytes,
                        vec_filename,
                    )
                    total_area_m2 = round(float(stats.get("total_area_m2") or 0.0), 2)
                    vector_summary = {
                        "filename": vec_filename,
                        "size_bytes": len(vec_bytes),
                        "feature_count": feature_count,
                        "repaired_count": int(stats.get("repaired_count") or 0),
                        "total_area_m2": total_area_m2,
                        "mode": str(stats.get("mode") or ""),
                        "classes": stats.get("classes") or [],
                    }
                    _mark_stage_done(
                        job,
                        "vectorize",
                        f"{feature_count} 个要素 · {total_area_m2:,.0f} m²",
                    )
                else:
                    _mark_stage_done(job, "vectorize", "0 个要素（可精调参数）")
                    _append_warning(
                        job,
                        "矢量化未提取到有效要素，已保留 GeoTIFF 结果，可进入分步工作台调整参数",
                    )
            except ValueError as exc:
                safe_vec_err = sanitize_log_text(str(exc))[:180]
                _mark_stage_error(job, "vectorize", safe_vec_err)
                _append_warning(
                    job,
                    f"自动矢量化未完成（{safe_vec_err}），GeoTIFF 已正常生成并暂存",
                )
            except Exception as exc:
                logger.exception("流水线阶段 4 矢量化异常：%s", sanitize_log_text(type(exc).__name__))
                _mark_stage_error(job, "vectorize", "矢量化处理异常，可进入分步工作台重试")
                _append_warning(job, "自动矢量化遇到异常，GeoTIFF 已正常生成并暂存")

        job.result = {
            "protocol_used": gen["protocol_used"],
            "text_note": gen.get("text_note") or "",
            "metadata": meta.model_dump(),
            "staged": {
                "raster_id": rec.raster_id,
                "filename": rec.filename,
                "size_bytes": rec.size_bytes,
                "width": rec.width,
                "height": rec.height,
                "band_count": rec.band_count,
                "alpha_preserved": rec.alpha_preserved,
                "aspect_warning": rec.aspect_warning,
                "downscaled": rec.downscaled,
                "expires_in_sec": STAGED_TTL_SECONDS,
                "has_source_image": True,
                "has_vector": vector_summary is not None,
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
        if isinstance(detail, dict):
            _finish_failed(
                job.current_stage,
                str(detail.get("message") or "请求失败"),
                str(detail.get("code") or "PIPELINE_HTTP_ERROR"),
            )
        else:
            _finish_failed(job.current_stage, str(detail), "PIPELINE_HTTP_ERROR")
    except ValueError as exc:
        _finish_failed(job.current_stage, str(exc), "PIPELINE_INVALID_INPUT")
    except Exception as exc:
        logger.exception("流水线执行异常：%s", sanitize_log_text(type(exc).__name__))
        _finish_failed(job.current_stage, "流水线处理失败，请稍后重试", "PIPELINE_INTERNAL_ERROR")
    finally:
        local_token = ""
        local_url = ""
