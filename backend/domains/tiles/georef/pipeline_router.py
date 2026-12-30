# -*- coding: utf-8 -*-
"""AI 影像地理重建一键流水线路由（异步调度，零中间下载）。

公开/游客可调用（与 /api/georef/* 一致，复用 require_api_access_or_guest_noconsume）：
- POST /api/georef/pipeline/start           入队前同步校验，异步后台执行 4 阶段
- GET  /api/georef/pipeline/{job_id}        轻量轮询任务进度与预览图（按 owner 隔离）
- POST /api/georef/pipeline/{job_id}/cancel 取消当前用户运行中的任务
- GET  /api/georef/staged/{raster_id}/vector 按需下载暂存 GeoJSON（按 owner 隔离）
"""

from __future__ import annotations

import asyncio
import re
from typing import Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response
from pydantic import ValidationError

from api.auth import require_api_access_or_guest_noconsume
from api.auth.constants import STATUS_QUOTA_EXHAUSTED, normalize_role
from api.auth.quota import _precheck_api_quota_sync, quota_exceeded_detail

from ..download.download_helpers import _normalize_bbox, _validate_tile_template_async
from .ai_generate_config import (
    get_georef_ai_quota_cost_sync,
    get_platform_image_gen_config_sync,
    normalize_protocol,
    parse_extra_body_json,
)
from .ai_generate_engine import validate_ai_generate_url_async
from .geotiff_import import ALLOWED_TIF_EXPORT_EDGES
from .pipeline_engine import (
    MAX_ACTIVE_JOBS_GLOBAL,
    MAX_ACTIVE_JOBS_PER_USER,
    cancel_pipeline_job,
    count_active_jobs,
    create_pipeline_job,
    get_pipeline_job,
    run_pipeline_job,
    serialize_pipeline_job,
)
from .raster_cache import get_staged_vector
from .router import (
    DEFAULT_MAX_EDGE,
    MAX_CONFIG_BYTES,
    MAX_GEOTIFF_IMPORT_BYTES,
    _enforce_rate_limit,
    _parse_bbox_query,
    _resolve_subject,
    _safe_name,
    is_tiff_magic,
    plan_export,
)

pipeline_router = APIRouter(prefix="/api/georef", tags=["Georef Pipeline"])

_MAX_PROMPT_CHARS = 8000


def _parse_bool_form(raw: Optional[bool]) -> bool:
    return bool(raw)


@pipeline_router.post("/pipeline/start")
async def start_pipeline(
    source_mode: str = Form("basemap", description="basemap | geotiff"),
    tile_url_template: Optional[str] = Form(None, description="在线底图瓦片 URL 模板"),
    bbox: Optional[str] = Form(None, description="minLon,minLat,maxLon,maxLat"),
    bbox_crs: str = Form("EPSG:4326", description="bbox 坐标系"),
    max_edge: int = Form(DEFAULT_MAX_EDGE, description="输出长边上限"),
    max_zoom: Optional[int] = Form(None, description="可选底图最大有效缩放层级"),
    basemap_name: Optional[str] = Form("", description="底图显示名"),
    geotiff_file: Optional[UploadFile] = File(None, description="自有 GeoTIFF 文件（≤64MB）"),
    task_preset: str = Form("superResolution", description="任务预设 ID"),
    prompt: str = Form(..., description="AI 生图提示词"),
    aspect_ratio: Optional[str] = Form(None, description="可选画幅比例提示"),
    output_name: Optional[str] = Form("", description="可选输出文件名前缀"),
    ai_mode: str = Form("platform", description="platform | custom"),
    api_url: Optional[str] = Form(None, description="自定义生图 API URL（仅 ai_mode=custom）"),
    api_token: Optional[str] = Form(None, description="自定义生图 API Token（仅 ai_mode=custom）"),
    model: Optional[str] = Form(None, description="可选模型名"),
    protocol: str = Form("auto", description="协议适配"),
    size: Optional[str] = Form(None, description="可选输出尺寸"),
    extra_body: Optional[str] = Form(None, description="可选扩展 JSON 参数"),
    auto_vectorize: bool = Form(False, description="是否自动衔接阶段 4 矢量化"),
    vectorize_config: Optional[str] = Form(None, description="可选矢量化配置 JSON"),
    _current_user: dict = Depends(require_api_access_or_guest_noconsume),
):
    """入队前同步校验来源、SSRF、限频与配额，校验通过后异步启动 4 阶段流水线。"""
    _enforce_rate_limit(_current_user)
    username = str(_current_user.get("username") or "")
    role = normalize_role(_current_user.get("role"), username)
    owner_subject = _resolve_subject(_current_user)

    global_active, user_active = count_active_jobs(owner_subject)
    if user_active >= MAX_ACTIVE_JOBS_PER_USER:
        raise HTTPException(
            status_code=429,
            detail={
                "code": "GEOREF_PIPELINE_BUSY",
                "message": "当前已有一个一键重建任务正在运行，请等待完成或先取消后再试。",
            },
        )
    if global_active >= MAX_ACTIVE_JOBS_GLOBAL:
        raise HTTPException(
            status_code=503,
            detail={
                "code": "GEOREF_PIPELINE_QUEUE_FULL",
                "message": "当前流水线并发任务已满，请稍后重试。",
            },
        )

    clean_source = str(source_mode or "basemap").strip().lower()
    if clean_source not in {"basemap", "geotiff"}:
        raise HTTPException(status_code=400, detail="source_mode 必须是 basemap 或 geotiff")

    clean_ai_mode = str(ai_mode or "platform").strip().lower()
    if clean_ai_mode not in {"platform", "custom"}:
        raise HTTPException(status_code=400, detail="ai_mode 必须是 platform 或 custom")

    clean_prompt = str(prompt or "").strip()
    if not clean_prompt:
        raise HTTPException(status_code=400, detail="生图提示词不能为空")
    if len(clean_prompt) > _MAX_PROMPT_CHARS:
        raise HTTPException(status_code=400, detail=f"生图提示词不能超过 {_MAX_PROMPT_CHARS} 字符")

    try:
        req_extra = parse_extra_body_json(extra_body)
        req_protocol = normalize_protocol(protocol)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    clean_vec_cfg = str(vectorize_config or "").strip()
    if clean_vec_cfg:
        if len(clean_vec_cfg.encode("utf-8")) > MAX_CONFIG_BYTES:
            raise HTTPException(status_code=413, detail="矢量化配置超过 64KB 上限")
        def _validate_vec_cfg(raw: str) -> None:
            from .vectorize_engine import VectorizeConfig

            VectorizeConfig.model_validate_json(raw)

        try:
            await run_in_threadpool(_validate_vec_cfg, clean_vec_cfg)
        except ValidationError as exc:
            raise HTTPException(status_code=400, detail="矢量化配置格式或取值无效") from exc

    # ── 来源预检 ──
    plan = None
    clean_template = ""
    geotiff_bytes: Optional[bytes] = None
    geotiff_filename = "input.tif"
    clean_max_edge = int(max_edge)
    if clean_source == "basemap":
        if clean_max_edge not in (512, 1024, 1536, 2048):
            raise HTTPException(status_code=400, detail="max_edge 只能是 512 / 1024 / 1536 / 2048")
        clean_template = str(tile_url_template or "").strip()
        if not clean_template:
            raise HTTPException(status_code=400, detail="在线底图模式请提供瓦片 URL 模板")
        if max_zoom is not None and not (1 <= int(max_zoom) <= 22):
            raise HTTPException(status_code=400, detail="max_zoom 必须在 1..22 范围内")
        try:
            await _validate_tile_template_async(clean_template)
            raw_bbox = _parse_bbox_query(str(bbox or ""))
            bbox4326 = _normalize_bbox(raw_bbox, bbox_crs)
            plan = await run_in_threadpool(plan_export, bbox4326, clean_max_edge, max_zoom=max_zoom)
        except HTTPException:
            raise
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    else:
        if clean_max_edge not in ALLOWED_TIF_EXPORT_EDGES:
            raise HTTPException(status_code=400, detail=f"max_edge 仅支持 {ALLOWED_TIF_EXPORT_EDGES}")
        if geotiff_file is None:
            raise HTTPException(status_code=400, detail="请上传自有 GeoTIFF 文件")
        geotiff_bytes = await geotiff_file.read(MAX_GEOTIFF_IMPORT_BYTES + 1)
        if not geotiff_bytes:
            raise HTTPException(status_code=400, detail="GeoTIFF 文件为空")
        if len(geotiff_bytes) > MAX_GEOTIFF_IMPORT_BYTES:
            raise HTTPException(status_code=413, detail="GeoTIFF 超过 64MB 上限")
        if not is_tiff_magic(geotiff_bytes):
            raise HTTPException(status_code=400, detail="仅支持标准 GeoTIFF（.tif/.tiff）文件")
        geotiff_filename = str(geotiff_file.filename or "input.tif")

    # ── AI 通道与配额预检（严格隔离） ──
    quota_cost = 0
    if clean_ai_mode == "platform":
        platform_cfg = await asyncio.to_thread(get_platform_image_gen_config_sync)
        if not platform_cfg["is_configured"]:
            raise HTTPException(
                status_code=503,
                detail={
                    "code": "GEOREF_PLATFORM_AI_UNCONFIGURED",
                    "message": "平台暂未配置生图 API，请切换「自定义 API」或「分步 / 第三方」。",
                },
            )
        quota_cost = int(platform_cfg.get("quota_cost") or get_georef_ai_quota_cost_sync())
        precheck = await asyncio.to_thread(
            _precheck_api_quota_sync, username, role, owner_subject, quota_cost
        )
        if not precheck.get("sufficient", True):
            raise HTTPException(
                status_code=STATUS_QUOTA_EXHAUSTED,
                detail=quota_exceeded_detail(precheck, role),
            )
        target_url = platform_cfg["api_url"]
        target_token = platform_cfg["api_key"]
        target_model = str(model or "").strip() or platform_cfg["model"]
        target_protocol = req_protocol if req_protocol != "auto" else platform_cfg["protocol"]
        merged_extra = {**platform_cfg["extra_body"], **req_extra}
    else:
        raw_url = str(api_url or "").strip()
        target_token = str(api_token or "").strip()
        if not raw_url or not target_token:
            raise HTTPException(status_code=400, detail="自定义 API 模式下请同时填写 API URL 与 API Token。")
        try:
            target_url, _ = await validate_ai_generate_url_async(raw_url)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        target_model = str(model or "").strip()
        target_protocol = req_protocol
        merged_extra = req_extra

    _ = aspect_ratio  # 保留表单兼容位
    job = create_pipeline_job(
        owner_subject=owner_subject,
        auto_vectorize=_parse_bool_form(auto_vectorize),
        quota_cost=quota_cost,
    )
    job.task = asyncio.create_task(
        run_pipeline_job(
            job,
            source_mode=clean_source,
            tile_url_template=clean_template,
            plan=plan,
            basemap_name=str(basemap_name or "")[:100],
            geotiff_bytes=geotiff_bytes,
            geotiff_filename=geotiff_filename,
            geotiff_max_edge=clean_max_edge,
            output_name=str(output_name or "").strip()[:80],
            task_preset=str(task_preset or "superResolution").strip()[:64],
            prompt=clean_prompt,
            ai_mode=clean_ai_mode,
            target_url=target_url,
            target_token=target_token,
            target_model=target_model,
            target_protocol=target_protocol,
            size=str(size or "").strip()[:32],
            merged_extra=merged_extra,
            username=username,
            role=role,
            quota_cost=quota_cost,
            raw_vectorize_config=clean_vec_cfg or None,
        )
    )
    return {"status": "success", **serialize_pipeline_job(job)}


@pipeline_router.get("/pipeline/{job_id}")
async def get_pipeline_status(
    job_id: str,
    _current_user: dict = Depends(require_api_access_or_guest_noconsume),
):
    """轻量轮询流水线进度与阶段预览图（无配额/限频开销，严格校验归属）。"""
    owner_subject = _resolve_subject(_current_user)
    job = get_pipeline_job(job_id, owner_subject)
    if job is None:
        raise HTTPException(status_code=404, detail="流水线任务不存在或已过期")
    return {"status": "success", **serialize_pipeline_job(job)}


@pipeline_router.post("/pipeline/{job_id}/cancel")
async def cancel_pipeline(
    job_id: str,
    _current_user: dict = Depends(require_api_access_or_guest_noconsume),
):
    """取消当前用户运行中的流水线任务。"""
    owner_subject = _resolve_subject(_current_user)
    job = cancel_pipeline_job(job_id, owner_subject)
    if job is None:
        raise HTTPException(status_code=404, detail="流水线任务不存在或已过期")
    return {"status": "success", **serialize_pipeline_job(job)}


@pipeline_router.get("/staged/{raster_id}/vector")
async def download_staged_vector(
    raster_id: str,
    _current_user: dict = Depends(require_api_access_or_guest_noconsume),
):
    """按需下载暂存条目关联的矢量化 GeoJSON（严格校验归属与 TTL）。"""
    owner_subject = _resolve_subject(_current_user)
    hit = await run_in_threadpool(get_staged_vector, raster_id, owner_subject)
    if hit is None:
        raise HTTPException(status_code=404, detail="缓存的矢量 GeoJSON 不存在或已过期")
    rec, vec_bytes = hit
    fallback_stem = _safe_name(re.sub(r"\.[^.]+$", "", rec.filename))
    filename = rec.vector_filename or f"{fallback_stem}_vectorized.geojson"
    encoded_name = quote(filename.encode("utf-8"), safe="")
    return Response(
        content=vec_bytes,
        media_type="application/geo+json",
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}",
            "Cache-Control": "no-cache, no-store, must-revalidate",
        },
    )
