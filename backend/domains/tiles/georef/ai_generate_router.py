# -*- coding: utf-8 -*-
"""AI 影像重建通用生图 API 路由（独立于 router.py 以保持文件体量健康）。

公开/游客可调用（不扣下载配额，复用限频与用户隔离暂存区）：
- GET  /api/georef/ai-config
- POST /api/georef/ai-generate
- GET  /api/georef/staged/{raster_id}/source-image

仅管理员可调用：
- GET  /api/admin/georef/ai-config
- POST /api/admin/georef/ai-config
"""

from __future__ import annotations

import asyncio
import base64
from contextlib import asynccontextmanager
import logging
import re
from typing import Any, Dict, Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response
from pydantic import BaseModel, Field

from api.auth import require_admin, require_api_access_or_guest_noconsume
from api.auth.constants import STATUS_QUOTA_EXHAUSTED, normalize_role
from api.auth.quota import (
    _consume_api_quota_sync,
    _precheck_api_quota_sync,
    _refund_api_quota_sync,
    quota_exceeded_detail,
)
from core.log_sanitizer import sanitize_log_text

from .ai_generate_config import (
    MAX_API_KEY_LENGTH,
    MAX_API_URL_LENGTH,
    MAX_MODEL_LENGTH,
    MAX_QUOTA_COST,
    MIN_QUOTA_COST,
    get_georef_ai_quota_cost_sync,
    get_platform_image_gen_config_sync,
    get_public_platform_image_gen_config_sync,
    normalize_protocol,
    parse_extra_body_json,
    set_platform_image_gen_config_sync,
)
from .ai_generate_engine import (
    AiImageUpstreamError,
    generate_image_via_api,
    sanitize_platform_size,
    validate_ai_generate_url_async,
    validate_model_name,
)
from .metadata import GeorefMetadata
from .raster_cache import (
    STAGED_TTL_SECONDS,
    get_staged_source_image,
    put_staged_raster,
)
from .router import (
    _MAX_UPLOAD_BYTES,
    _acquire_georef_slot,
    _enforce_rate_limit,
    _has_valid_image_magic,
    _read_embedded_metadata,
    _read_upload_metadata,
    _resolve_subject,
    _safe_name,
    restore_geotiff,
)

logger = logging.getLogger(__name__)

ai_generate_router = APIRouter(prefix="/api/georef", tags=["Georef AI Generate"])
ai_generate_admin_router = APIRouter(prefix="/api/admin/georef", tags=["Georef AI Admin"])

# 外部网络 IO 独立并发槽位（对齐实际 magpie 11 账号 × 2 并发 = 22 池容量），避免等待第三方生图时饿死本地计算队列
_AI_GEN_SEMAPHORE = asyncio.BoundedSemaphore(22)
_AI_GEN_QUEUE_TIMEOUT_SECONDS = 120.0
_MAX_PROMPT_CHARS = 8000

_MIME_TO_EXT = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
}


@asynccontextmanager
async def _acquire_ai_gen_slot():
    try:
        async with asyncio.timeout(_AI_GEN_QUEUE_TIMEOUT_SECONDS):
            await _AI_GEN_SEMAPHORE.acquire()
    except TimeoutError as exc:
        raise HTTPException(
            status_code=503,
            detail="AI 生图队列繁忙，请稍后重试",
        ) from exc
    try:
        yield
    finally:
        _AI_GEN_SEMAPHORE.release()


class AdminGeorefAiConfigUpdateRequest(BaseModel):
    """管理员更新平台级生图 API 配置。"""

    api_url: Optional[str] = Field(default=None, max_length=MAX_API_URL_LENGTH)
    api_key: Optional[str] = Field(default=None, max_length=MAX_API_KEY_LENGTH)
    model: Optional[str] = Field(default=None, max_length=MAX_MODEL_LENGTH)
    protocol: Optional[str] = Field(default=None, max_length=40)
    extra_body: Optional[Any] = None
    quota_cost: Optional[int] = Field(default=None, ge=MIN_QUOTA_COST, le=MAX_QUOTA_COST)
    clear_api_key: Optional[bool] = False


@ai_generate_router.get("/ai-config")
async def get_public_ai_config(
    _current_user: dict = Depends(require_api_access_or_guest_noconsume),
):
    """获取平台生图 API 可用状态（不含 api_key 或完整 URL）。"""
    data = await asyncio.to_thread(get_public_platform_image_gen_config_sync)
    return {"status": "success", "data": data}


@ai_generate_router.post("/ai-generate")
async def ai_generate(
    reference_image: UploadFile = File(..., description="参照底图（PNG/JPEG/WebP，≤32MB）"),
    prompt: str = Form(..., description="生图提示词"),
    mode: str = Form("custom", description="platform | custom"),
    api_url: Optional[str] = Form(None, description="自定义生图 API URL（仅 mode=custom）"),
    api_token: Optional[str] = Form(None, description="自定义生图 API Token（仅 mode=custom）"),
    model: Optional[str] = Form(None, description="可选模型名"),
    protocol: str = Form("auto", description="auto | openai_edits | openai_chat | openai_generations | gemini | generic_multipart"),
    size: Optional[str] = Form(None, description="可选输出尺寸（如 1024x1024）"),
    aspect_ratio: Optional[str] = Form(None, description="可选画幅比例提示（如 1:1）"),
    extra_body: Optional[str] = Form(None, description="可选扩展 JSON 参数"),
    metadata: Optional[UploadFile] = File(None, description="可选 .georef.json 坐标元数据"),
    auto_restore: bool = Form(True, description="存在坐标元数据时自动回注并暂存 GeoTIFF"),
    _current_user: dict = Depends(require_api_access_or_guest_noconsume),
):
    """调用平台或用户自带生图 API，并在有坐标元数据时一次往返自动回注暂存 GeoTIFF。"""
    _enforce_rate_limit(_current_user)

    clean_mode = str(mode or "custom").strip().lower()
    if clean_mode not in {"platform", "custom"}:
        raise HTTPException(status_code=400, detail="mode 必须是 platform 或 custom")

    clean_prompt = str(prompt or "").strip()
    if not clean_prompt:
        raise HTTPException(status_code=400, detail="生图提示词不能为空")
    if len(clean_prompt) > _MAX_PROMPT_CHARS:
        raise HTTPException(status_code=400, detail=f"生图提示词不能超过 {_MAX_PROMPT_CHARS} 字符")

    ref_bytes = await reference_image.read(_MAX_UPLOAD_BYTES + 1)
    if not ref_bytes:
        raise HTTPException(status_code=400, detail="参照图不能为空")
    if len(ref_bytes) > _MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="参照图超过 32MB 上限")
    if not _has_valid_image_magic(ref_bytes):
        raise HTTPException(status_code=400, detail="参照图仅支持 PNG / JPEG / WebP 图片")

    try:
        req_extra = parse_extra_body_json(extra_body)
        req_protocol = normalize_protocol(protocol)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    # 预先校验 metadata（若有）：上传非法 sidecar 时在调用外部收费 API 前立即返回 400
    meta: Optional[GeorefMetadata] = None
    if metadata is not None:
        try:
            meta = await _read_upload_metadata(metadata, ref_bytes)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    elif auto_restore:
        try:
            meta = await run_in_threadpool(_read_embedded_metadata, ref_bytes)
        except ValueError:
            meta = None

    # 严格通道隔离：platform 锁定平台配置并原子预扣额度（失败退费）；custom 绝不读取平台密钥、零平台扣费
    quota_cost = 0
    quota_after: Optional[Dict[str, Any]] = None
    quota_precharged = False
    username = str(_current_user.get("username") or "")
    role = normalize_role(_current_user.get("role"), username)
    owner_subject = _resolve_subject(_current_user)
    clean_size = str(size or "").strip()
    if clean_mode == "platform":
        platform_cfg = await asyncio.to_thread(get_platform_image_gen_config_sync)
        if not platform_cfg["is_configured"]:
            raise HTTPException(
                status_code=503,
                detail={
                    "code": "GEOREF_PLATFORM_AI_UNCONFIGURED",
                    "message": "平台暂未配置生图 API，请切换「自定义 API」或「手动上传」。",
                },
            )
        try:
            clean_size = sanitize_platform_size(clean_size)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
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
        # 锁定平台模型、协议与扩展参数，防止用户通过 extra_body / model / protocol 越权透支成本
        target_model = platform_cfg["model"]
        target_protocol = platform_cfg["protocol"]
        merged_extra = dict(platform_cfg["extra_body"] or {})
    else:
        target_url = str(api_url or "").strip()
        target_token = str(api_token or "").strip()
        if not target_url or not target_token:
            raise HTTPException(
                status_code=400,
                detail="自定义 API 模式下请同时填写 API URL 与 API Token。",
            )
        try:
            target_model = validate_model_name(str(model or ""))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        target_protocol = req_protocol
        merged_extra = req_extra

    if aspect_ratio and str(aspect_ratio).strip() and str(aspect_ratio).strip() != "free":
        # 仅记录在日志，不强塞非标准字段以免严格网关返回 400
        logger.debug("AI 生图请求画幅提示：%s", sanitize_log_text(str(aspect_ratio).strip()[:16]))

    if clean_mode == "platform" and quota_cost > 0:
        quota_after = await asyncio.to_thread(
            _consume_api_quota_sync,
            username,
            role,
            owner_subject,
            cost=quota_cost,
            action="georef_ai_generate",
            cap_on_exceed=False,
        )
        if not quota_after.get("allowed", True):
            raise HTTPException(
                status_code=STATUS_QUOTA_EXHAUSTED,
                detail=quota_exceeded_detail(quota_after, role),
            )
        quota_precharged = True

    try:
        async with _acquire_ai_gen_slot():
            gen = await generate_image_via_api(
                api_url=target_url,
                api_token=target_token,
                ref_bytes=ref_bytes,
                ref_filename=str(reference_image.filename or "reference.png"),
                prompt=clean_prompt,
                model=target_model,
                protocol=target_protocol,
                size=clean_size,
                extra_body=merged_extra,
            )
    except HTTPException:
        if quota_precharged:
            await asyncio.to_thread(_refund_api_quota_sync, username, role, quota_cost, owner_subject)
        raise
    except ValueError as exc:
        if quota_precharged:
            await asyncio.to_thread(_refund_api_quota_sync, username, role, quota_cost, owner_subject)
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except AiImageUpstreamError as exc:
        if quota_precharged:
            await asyncio.to_thread(_refund_api_quota_sync, username, role, quota_cost, owner_subject)
        detail: Dict[str, Any] = {"code": exc.code, "message": str(exc)}
        if exc.upstream_status is not None:
            detail["upstream_status"] = exc.upstream_status
        raise HTTPException(status_code=exc.status_code, detail=detail) from exc
    except BaseException as exc:
        if quota_precharged:
            await asyncio.to_thread(_refund_api_quota_sync, username, role, quota_cost, owner_subject)
        if isinstance(exc, asyncio.CancelledError):
            raise
        logger.exception("AI 生图处理异常：%s", sanitize_log_text(type(exc).__name__))
        raise HTTPException(status_code=500, detail="AI 生图处理失败，请稍后重试") from exc

    generated_payload: Dict[str, Any] = {
        "width": gen["width"],
        "height": gen["height"],
        "mime_type": gen["mime_type"],
        "size_bytes": gen["size_bytes"],
        "preview_data_url": gen["preview_data_url"],
        "text_note": gen["text_note"],
    }

    if auto_restore and meta is not None:
        restore_err: Optional[str] = None
        restored: Optional[Dict[str, Any]] = None
        try:
            async with _acquire_georef_slot():
                restored = await run_in_threadpool(restore_geotiff, gen["image_bytes"], meta)
        except Exception as exc:
            logger.exception("AI 生图自动回注 GeoTIFF 失败：%s", sanitize_log_text(type(exc).__name__))
            restore_err = str(exc) if isinstance(exc, ValueError) else "自动回注坐标失败，已返回 AI 原图"

        if restored is not None:
            base_name = re.sub(r"\.[^.]+$", "", str(reference_image.filename or "ai_output"))
            filename = f"{_safe_name(base_name)}_ai_restored.tif"
            rec = await run_in_threadpool(
                put_staged_raster,
                owner_subject=owner_subject,
                tif_bytes=restored["tif_bytes"],
                filename=filename,
                width=restored["width"],
                height=restored["height"],
                band_count=restored["band_count"],
                alpha_preserved=bool(restored.get("alpha_preserved")),
                aspect_warning=bool(restored["aspect_warning"]),
                downscaled=bool(restored["downscaled"]),
                source_image_bytes=gen["image_bytes"],
                source_image_mime=gen["mime_type"],
            )
            return {
                "status": "success",
                "restored": True,
                "protocol_used": gen["protocol_used"],
                "quota": quota_after,
                "quota_cost": quota_cost,
                "generated": generated_payload,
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
                },
            }
        # 回注失败仍返回已付费 AI 原图与告警，不丢弃用户成果
        generated_payload["image_base64"] = await run_in_threadpool(
            lambda b: base64.b64encode(b).decode("ascii"), gen["image_bytes"]
        )
        return {
            "status": "success",
            "restored": False,
            "warning": restore_err,
            "protocol_used": gen["protocol_used"],
            "quota": quota_after,
            "quota_cost": quota_cost,
            "generated": generated_payload,
            "staged": None,
        }

    generated_payload["image_base64"] = await run_in_threadpool(
        lambda b: base64.b64encode(b).decode("ascii"), gen["image_bytes"]
    )
    return {
        "status": "success",
        "restored": False,
        "protocol_used": gen["protocol_used"],
        "quota": quota_after,
        "quota_cost": quota_cost,
        "generated": generated_payload,
        "staged": None,
    }


@ai_generate_router.get("/staged/{raster_id}/source-image")
async def download_staged_source_image(
    raster_id: str,
    _current_user: dict = Depends(require_api_access_or_guest_noconsume),
):
    """按需下载与暂存 GeoTIFF 关联的 AI 原始生成图（严格校验归属与 TTL）。"""
    owner_subject = _resolve_subject(_current_user)
    hit = await run_in_threadpool(get_staged_source_image, raster_id, owner_subject)
    if hit is None:
        raise HTTPException(
            status_code=404,
            detail="AI 原始生成图不存在或已过期，请重新执行生成",
        )
    rec, img_bytes = hit
    ext = _MIME_TO_EXT.get(rec.source_image_mime, "png")
    stem = _safe_name(re.sub(r"\.[^.]+$", "", rec.filename))
    filename = f"{stem}_raw.{ext}"
    encoded_name = quote(filename.encode("utf-8"), safe="")
    return Response(
        content=img_bytes,
        media_type=rec.source_image_mime,
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}",
            "Cache-Control": "no-cache, no-store, must-revalidate",
        },
    )


@ai_generate_admin_router.get("/ai-config")
async def admin_get_georef_ai_config(
    _session: Dict[str, Any] = Depends(require_admin),
):
    """管理员读取平台级生图 API 配置（含 api_key 完整值）。"""
    cfg = await asyncio.to_thread(get_platform_image_gen_config_sync)
    return {"status": "success", "data": cfg}


@ai_generate_admin_router.post("/ai-config")
async def admin_update_georef_ai_config(
    payload: AdminGeorefAiConfigUpdateRequest,
    _session: Dict[str, Any] = Depends(require_admin),
):
    """管理员更新平台级生图 API 配置（保存前对非空 api_url 执行 SSRF 校验）。"""
    updates = payload.model_dump(exclude_unset=True)
    if not updates:
        raise HTTPException(status_code=400, detail="未提供任何待更新字段")

    pending_url = updates.get("api_url")
    if pending_url is not None and str(pending_url).strip():
        try:
            normalized_url, _ = await validate_ai_generate_url_async(str(pending_url).strip())
            updates["api_url"] = normalized_url
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    try:
        saved = await asyncio.to_thread(set_platform_image_gen_config_sync, updates)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return {
        "status": "success",
        "message": "平台生图 API 配置已更新",
        "data": {
            "api_url": saved["api_url"],
            "model": saved["model"],
            "protocol": saved["protocol"],
            "extra_body": saved["extra_body"],
            "quota_cost": saved["quota_cost"],
            "is_configured": saved["is_configured"],
        },
    }
