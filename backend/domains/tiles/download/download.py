from __future__ import annotations

import asyncio
import logging
import math
import os
import re
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Dict, Iterable, List, Optional
from urllib.parse import quote, urlparse

# 北京时间（UTC+8）
_BEIJING_TZ = timezone(timedelta(hours=8))

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from api.auth import require_login, require_login_readonly
from api.auth.constants import ROLE_ADMIN, normalize_role, resolve_quota_subject
from api.auth.dependencies import _auth_error_detail
from api.auth.quota import (
    _consume_api_quota_sync,
    _refund_api_quota_sync,
    estimate_download_cost,
    get_user_quota_snapshot_sync,
)
from api.auth.system_config import _get_system_config_value_sync
from config import get_bool, get_int, get_str
from ..infra.net_guard import is_disallowed_host, resolve_host_has_private_ip
from .download_task import (
    DownloadTask,
    create_task,
    get_task,
    list_active_tasks_by_user,
    update_task,
    update_task_if_active,
)
from .tile_engine import (
    MAX_CONCURRENCY,
    MAX_LATITUDE,
    MAX_ZOOM,
    TileDownloadUpstreamError,
    WEB_MERCATOR_EXTENT,
    bbox4326_to_tile_range,
    build_geotiff_from_tiles,
    clip_geotiff_to_bbox,
    describe_tile_fetch_error,
    resolution_to_zoom,
)

logger = logging.getLogger(__name__)

# 下载器内网放行独立开关（V3.5.24）：与 /proxy 面的 PROXY_ALLOW_PRIVATE_HOSTS 解耦，
# 避免共用配置互相影响（proxy 的白名单是收紧语义）。默认关闭=拒绝内网/本机目标。
_DOWNLOAD_ALLOW_PRIVATE_HOSTS = get_bool("DOWNLOAD_ALLOW_PRIVATE_HOSTS", False)


def _format_file_size(size_bytes: int) -> str:
    """将字节数转换为可读的文件大小格式（B/KB/MB/GB/TB）。"""
    size = float(size_bytes)
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if size < 1024:
            return f"{size:.2f} {unit}" if unit != "B" else f"{int(size)} {unit}"
        size /= 1024
    return f"{size:.2f} TB"

router = APIRouter(prefix="/api/download", tags=["Download"])

DEFAULT_OUTPUT_DIR = get_str("DOWNLOAD_OUTPUT_DIR")
DEFAULT_TASK_TTL_MINUTES = get_int("DOWNLOAD_TASK_TTL_MINUTES", 30, minimum=1, maximum=24 * 60)

# 下载任务取消标志缓存：{task_id: True}，用于 report_progress 快速检查，避免逐瓦片 DB 查询
_cancelled_tasks: Dict[str, bool] = {}

# 持有取消清理任务强引用，防止 asyncio.shield 后协程在完成前被垃圾回收
_CLEANUP_TASKS: set[asyncio.Task] = set()

# 下载任务附加元数据缓存：用于生成更可读的下载文件名
# key 为 task_id，value 为元数据字典，过期后由清理逻辑移除
_download_task_metadata: Dict[str, dict] = {}


class CreateDownloadTaskRequest(BaseModel):
    """下载任务请求参数。支持「指定分辨率」与「指定瓦片层级」两种互斥模式。"""

    tile_url_template: str = Field(..., min_length=1, max_length=500)
    bbox: List[float] = Field(..., min_length=4, max_length=4)
    # resolution_m 改为可选：层级模式下由 zoom 提供；分辨率模式必填（二选一校验见路由）
    resolution_m: Optional[float] = Field(default=None, gt=0.3, le=1000)
    zoom: Optional[int] = Field(default=None, ge=0, le=MAX_ZOOM, description="指定瓦片层级（层级模式）")
    bbox_crs: str = Field(default="EPSG:4326", min_length=1, max_length=50)
    clip_to_extent: bool = Field(default=False)
    # 重采样开关：仅分辨率模式生效；关闭时写出优于目标的原始瓦片分辨率
    resample_to_target: bool = Field(default=False, description="分辨率模式下是否降采样到目标分辨率")
    basemap_name: Optional[str] = Field(default=None, max_length=100, description="前端传入的底图显示名称，用于生成可读文件名")


class DownloadTaskStatusResponse(BaseModel):
    task_id: str
    status: str
    progress: float
    message: Optional[str]
    created_at: datetime
    updated_at: datetime
    file_ready: bool
    expires_at: datetime
    expires_in_seconds: int
    is_expired: bool
    # 新增字段：瓦片数与时间估算
    tile_count: Optional[int] = None
    tiles_downloaded: Optional[int] = None
    estimated_total_seconds: Optional[int] = None
    estimated_remaining_seconds: Optional[int] = None
    # 底图名称（前端传入，用于显示与文件命名）
    basemap_name: Optional[str] = None


class DownloadTaskListResponse(BaseModel):
    tasks: List[DownloadTaskStatusResponse]


@router.post("/tasks", response_model=DownloadTaskStatusResponse)
async def create_download_task(
    payload: CreateDownloadTaskRequest,
    background_tasks: BackgroundTasks,
    _current_user: dict = Depends(require_login),
):
    """创建下载任务，并将异步拼接流程放入后台执行。"""
    # 预扣额度的回收锚点必须定义在 try 之外：若「落任务行」阶段抛异常，
    # 任务根本不存在，`_process_download_task` 的终态退款永远不会执行，
    # 已预扣的额度会静默消失。兜底分支据此退还。
    current_username = _current_user.get("username") or None
    user_role = _current_user.get("role") or ""
    quota_subject = resolve_quota_subject(
        current_username, user_role, _current_user.get("guest_uid")
    )
    pre_deducted = 0
    try:
        await _validate_tile_template_async(payload.tile_url_template)

        # 双模式互斥校验：resolution_m 与 zoom 必须恰好提供一个
        has_resolution = payload.resolution_m is not None
        has_zoom = payload.zoom is not None
        if has_resolution == has_zoom:
            raise HTTPException(
                status_code=400,
                detail="必须且只能提供 resolution_m（分辨率模式）或 zoom（瓦片层级模式）之一",
            )

        if len(payload.bbox) != 4:
            raise HTTPException(status_code=400, detail="bbox must have exactly 4 values")

        min_x, min_y, max_x, max_y = payload.bbox
        if not all(
            isinstance(v, (int, float)) and not math.isnan(v) and not math.isinf(v)
            for v in [min_x, min_y, max_x, max_y]
        ):
            raise HTTPException(status_code=400, detail="All bbox values must be finite numbers")

        crs = str(payload.bbox_crs or "").strip().upper()
        if crs not in {"EPSG:4326", "EPSG:3857", "EPSG4326", "EPSG3857", "4326", "3857"}:
            logger.warning("不支持的 CRS：%s，将按 EPSG:4326 处理", crs)

        os.makedirs(DEFAULT_OUTPUT_DIR, exist_ok=True)

        task_id = uuid.uuid4().hex
        output_path = os.path.join(DEFAULT_OUTPUT_DIR, f"{task_id}.tif")

        # 估算瓦片数与下载耗时（层级模式用 zoom，分辨率模式用 resolution_m）
        # ⚠️ 必须先转 EPSG:4326：`_estimate_tile_count` 按经纬度直接算瓦片范围，
        # 传 3857 米制坐标会被 _clamp 截到 ±180，瓦片数恒为 1 → 预扣额度严重偏低，
        # 实际下载数千片后「补扣差额」必然失败（静默配额绕过）。
        effective_zoom = payload.zoom if payload.zoom is not None else None
        bbox_4326_for_estimate = _normalize_bbox(payload.bbox, payload.bbox_crs)
        tile_count = _estimate_tile_count(bbox_4326_for_estimate, payload.resolution_m, zoom=effective_zoom)
        MAX_DOWNLOAD_TILES = 10_000
        if tile_count > MAX_DOWNLOAD_TILES:
            raise HTTPException(
                status_code=400,
                detail=f"单次下载瓦片数 {tile_count} 超过系统上限 {MAX_DOWNLOAD_TILES}，请缩小范围或降低分辨率/缩放级别",
            )
        estimated_seconds = _estimate_duration(tile_count)

        # 下载配额校验：使用统一 API 配额池，下载消耗 = ceil(tile_count / tiles_per_unit)
        # 提交时预扣估算额度，任务完成后按实际瓦片数多退少补；失败/取消时退还
        download_cost = estimate_download_cost(tile_count)
        quota_snapshot = get_user_quota_snapshot_sync(current_username, user_role, quota_subject)
        if quota_snapshot["remaining"] is not None and quota_snapshot["remaining"] < download_cost:
            raise HTTPException(
                status_code=429,
                detail={
                    "code": "DOWNLOAD_QUOTA_INSUFFICIENT",
                    "message": f"API 配额不足（需要 {download_cost}，当前剩余 {quota_snapshot['remaining']}）。请联系管理员。",
                    "cost": download_cost,
                    "remaining": quota_snapshot["remaining"],
                    "limit": quota_snapshot["limit"],
                    "used": quota_snapshot["used"],
                },
            )

        # 预扣估算额度（管理员不受配额限制，无需预扣）
        if quota_snapshot["remaining"] is not None:
            consume_result = _consume_api_quota_sync(
                current_username, user_role, quota_subject=quota_subject,
                cost=download_cost, action="download",
            )
            if not consume_result["allowed"]:
                # 扣减失败（理论上不会发生，因为已校验），回退
                logger.warning("预扣下载配额失败：用户=%s | 任务=%s", current_username, task_id)
                raise HTTPException(
                    status_code=429,
                    detail={
                        "code": "DOWNLOAD_QUOTA_INSUFFICIENT",
                        "message": "配额扣减失败，请稍后重试。",
                        "cost": download_cost,
                        "remaining": quota_snapshot["remaining"],
                    },
                )
            pre_deducted = download_cost
            logger.info(
                "预扣下载配额：用户=%s | 预扣=%d | 任务=%s | 剩余=%s",
                current_username, pre_deducted, task_id, consume_result["remaining"],
            )

        task = create_task(
            task_id,
            file_path=output_path,
            username=current_username,
            tile_count=tile_count,
            estimated_seconds=estimated_seconds,
            basemap_name=payload.basemap_name,
        )

        basemap_id = _extract_basemap_id(payload.tile_url_template)
        readable_filename = _build_readable_filename(
            basemap_id=basemap_id,
            resolution_m=payload.resolution_m,
            zoom=payload.zoom,
            created_at=task.created_at,
            basemap_name=payload.basemap_name,
        )

        _download_task_metadata[task_id] = {
            "tile_url_template": payload.tile_url_template,
            "basemap_id": basemap_id,
            "resolution_m": payload.resolution_m,
            "zoom": payload.zoom,
            "resample_to_target": payload.resample_to_target,
            "created_at": task.created_at,
            "readable_filename": readable_filename,
        }

        logger.info(
            "创建下载任务：%s | 底图：%s | CRS：%s | 模式：%s | 用户：%s | 瓦片数：%d | 预计耗时：%ds",
            task_id,
            payload.tile_url_template[:50],
            crs,
            f"z={payload.zoom}" if payload.zoom is not None else f"{payload.resolution_m}m(resample={payload.resample_to_target})",
            current_username,
            tile_count,
            estimated_seconds,
        )

        background_tasks.add_task(
            _process_download_task,
            task_id,
            payload,
            output_path,
            current_username,
            user_role,
            quota_subject,
            tile_count,
            pre_deducted,
        )

        return _build_status_response(task)

    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("创建下载任务失败：%s", str(exc))
        # 已预扣但任务行未落库：后台流程不存在，必须就地退还，否则额度静默丢失
        if pre_deducted > 0:
            try:
                _refund_api_quota_sync(
                    current_username, user_role, amount=pre_deducted, quota_subject=quota_subject,
                )
                logger.info(
                    "创建任务失败，已退还预扣配额：用户=%s | 退还=%d",
                    current_username, pre_deducted,
                )
            except Exception as refund_exc:  # 退还失败不得掩盖原始错误
                logger.error("创建任务失败后退还配额异常：%s", str(refund_exc))
        raise HTTPException(
            status_code=500,
            detail=f"Failed to create task: {str(exc)[:100]}",
        )


@router.get("/estimate-tiles")
async def estimate_tile_count(
    bbox: str = "",
    resolution_m: float = 0,
    zoom: Optional[int] = None,
    bbox_crs: str = "EPSG:4326",
    _current_user: dict = Depends(require_login),
):
    """根据 bbox 估算瓦片总数（与任务提交时使用相同算法）。

    bbox 格式："minLon,minLat,maxLon,maxLat"（`bbox_crs=EPSG:3857` 时为米制 x/y）。
    zoom 提供时按层级模式估算，否则按 resolution_m 推导层级。

    核心逻辑：估算前统一转 EPSG:4326，保证与 `create_download_task` 的
    预扣额度口径一致（否则 3857 输入会被误算成 1 片瓦片）。
    """
    try:
        parts = [float(x.strip()) for x in bbox.split(",") if x.strip()]
        if len(parts) != 4:
            raise HTTPException(status_code=400, detail="bbox 格式错误，需要 4 个数值：minLon,minLat,maxLon,maxLat")
        if zoom is None and (not resolution_m or resolution_m <= 0):
            raise HTTPException(status_code=400, detail="需提供 zoom 或有效的 resolution_m")
        effective_resolution = resolution_m if resolution_m > 0 else None
        bbox_4326 = _normalize_bbox(parts, bbox_crs)
        tile_count = _estimate_tile_count(bbox_4326, effective_resolution, zoom=zoom)
        return {"status": "success", "tile_count": tile_count}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"估算失败：{str(exc)[:100]}")


@router.get("/tasks/{task_id}")
def get_download_task(
    task_id: str,
    _current_user: dict = Depends(require_login_readonly),
):
    """查询任务状态。任何登录用户均可查询。

    前端下载进度每 500ms 自动轮询，属只读状态查询，不刷新在线活跃时间。
    """
    task = get_task(task_id)
    if task is None:
        raise HTTPException(status_code=404, detail=f"Task not found: {task_id}")
    return _build_status_response(task)


@router.post("/tasks/{task_id}/cancel")
def cancel_download_task(
    task_id: str,
    _current_user: dict = Depends(require_login),
):
    """取消下载任务。仅任务所有者或管理员可取消。"""
    task = get_task(task_id)
    if task is None:
        raise HTTPException(status_code=404, detail=f"Task not found: {task_id}")
    current_username = str(_current_user.get("username") or "").strip()
    current_role = normalize_role(_current_user.get("role"), current_username)
    task_owner = str(getattr(task, "username", "") or "").strip()
    if current_role != ROLE_ADMIN and task_owner and task_owner != current_username:
        raise HTTPException(status_code=403, detail="无权取消其他用户的下载任务")
    # 已终态的任务无需取消
    if task.status in ("success", "failed", "expired", "cancelled"):
        return {"task_id": task_id, "status": task.status, "cancelled": False}
    # 设置内存取消标志，使 report_progress 无需 DB 查询即可中止
    _cancelled_tasks[task_id] = True
    update_task(task_id, status="cancelled", message="任务已被用户取消")
    logger.info("下载任务已取消：%s", task_id)
    return {"task_id": task_id, "status": "cancelled", "cancelled": True}


@router.get("/tasks/{task_id}/file")
def download_task_file(task_id: str):
    """下载任务完成后的 GeoTIFF 文件。

    安全模型：仅需有效 task_id 即可下载，无需登录、不校验归属。
    配额在提交任务时已扣除，下载环节不再校验。
    """
    task = get_task(task_id)
    if task is None:
        raise HTTPException(status_code=404, detail=f"Task not found: {task_id}")

    expires_at, _, is_expired = _get_expiration(task)
    if is_expired:
        ttl_minutes = _get_task_ttl_minutes()
        raise HTTPException(
            status_code=410,
            detail=(
                f"Task expired on {expires_at.isoformat()}. "
                f"Tasks are kept for {ttl_minutes} minutes."
            ),
        )

    if task.status != "success":
        raise HTTPException(
            status_code=400,
            detail=f"Task is not ready. Current status: {task.status}. Message: {task.message}",
        )

    if not task.file_path or not os.path.exists(task.file_path):
        logger.error("任务 %s 的输出文件缺失：%s", task_id, task.file_path)
        raise HTTPException(
            status_code=500,
            detail="Output file not found on server. Task may have been cleaned up.",
        )

    file_size = os.path.getsize(task.file_path)
    logger.info("下载任务文件：%s | 路径：%s | 大小：%s", task_id, task.file_path, _format_file_size(file_size))

    # 优先使用创建任务时缓存的可读文件名，失败时回退到 task_id
    filename = _build_download_filename(task_id)

    # 使用 RFC 5987 编码，保证不同浏览器都能正确识别中文/特殊字符文件名
    filename_encoded = quote(filename.encode("utf-8"), safe="")
    content_disposition = f"attachment; filename*=UTF-8''{filename_encoded}"

    return FileResponse(
        task.file_path,
        media_type="image/tiff",
        filename=filename,
        headers={
            "Content-Disposition": content_disposition,
            "Cache-Control": "no-cache, no-store, must-revalidate",
            "Pragma": "no-cache",
            "Expires": "0",
        },
    )


async def _process_download_task(
    task_id: str,
    payload: CreateDownloadTaskRequest,
    output_path: str,
    current_username: Optional[str] = None,
    user_role: str = "",
    quota_subject: Optional[str] = None,
    estimated_tile_count: int = 0,
    pre_deducted: int = 0,
) -> None:
    """执行瓦片下载与 GeoTIFF 拼接，并持续更新任务状态。

    配额逻辑：提交时已预扣估算额度；任务成功后按实际瓦片数多退少补；失败/取消时退还预扣额度。
    """
    logger.info(
        "开始执行下载任务：%s | 底图：%s | CRS：%s | 模式：%s",
        task_id,
        payload.tile_url_template[:50],
        payload.bbox_crs,
        f"z={payload.zoom}" if payload.zoom is not None else f"{payload.resolution_m}m(resample={payload.resample_to_target})",
    )

    # === 执行前检查：任务已被取消则直接中止，避免无意义执行 ===
    # 注意：此处在 try 之前，必须自行退还预扣配额（其余退款路径都在下方 try/except 内）。
    existing = get_task(task_id)
    if existing and existing.status == "cancelled":
        logger.info("下载任务 %s 已被取消，跳过执行", task_id)
        if pre_deducted > 0:
            _refund_api_quota_sync(
                current_username, user_role, amount=pre_deducted, quota_subject=quota_subject,
            )
            logger.info(
                "下载任务在启动前已取消，已退还预扣配额：用户=%s | 退还=%d | 任务=%s",
                current_username, pre_deducted, task_id,
            )
        _cancelled_tasks.pop(task_id, None)
        return

    update_task_if_active(task_id, status="downloading", progress=5, message="正在下载瓦片")

    _last_progress_write = 0  # 时间戳节流，避免逐瓦片写 DB

    async def report_progress(done: int, total: int, phase: str) -> None:
        """向任务状态回写进度，并检查是否已被取消。"""
        nonlocal _last_progress_write
        # 检查内存取消标志，避免逐瓦片 DB 查询
        if _cancelled_tasks.get(task_id):
            raise asyncio.CancelledError("任务已被用户取消")
        if total <= 0:
            return
        # 时间节流：最多每 300ms 写一次 DB（远快于前端 1.5s 轮询，保证实时性）
        now = time.monotonic()
        if now - _last_progress_write < 0.3:
            return
        _last_progress_write = now
        ratio = done / total
        progress = min(95, max(5, int(ratio * 90) + 5))
        update_task_if_active(
            task_id,
            status="downloading",
            progress=progress,
            tiles_downloaded=done,
            message=f"正在下载瓦片 {done}/{total}",
        )

    try:
        # 将输入范围统一转换为 EPSG:4326，方便后续切片计算
        bbox_4326 = _normalize_bbox(payload.bbox, payload.bbox_crs)
        if not bbox_4326 or len(bbox_4326) != 4:
            raise ValueError(f"Invalid normalized bbox: {bbox_4326}")

        logger.debug("标准化后的 bbox：%s", bbox_4326)

        # resolution_m 在层级模式下为 None；tile_engine 依据 zoom 推导层级，不再用分辨率
        result = await build_geotiff_from_tiles(
            payload.tile_url_template,
            bbox_4326,
            payload.resolution_m,
            output_path,
            zoom=payload.zoom,
            resample_to_target=payload.resample_to_target,
            progress_callback=report_progress,
            progress_step=0,
        )

        downloaded_tiles = int(result.get("downloaded_tiles", 0) or 0)
        http_error_counts = dict(result.get("http_error_counts") or {})
        network_errors = int(result.get("network_errors", 0) or 0)
        upstream_message = str(result.get("upstream_message") or "")
        failed_tiles = int(result.get("failed_tiles", 0) or 0)

        resample_message = "（已重采样到目标分辨率）" if result.get("resampled") else ""
        logger.info(
            "下载完成：%s | 已下载瓦片：%d/%d | 失败瓦片：%d | 重采样：%s | 输出：%s",
            task_id,
            downloaded_tiles,
            result.get("tile_count", 0),
            failed_tiles,
            result.get("resampled", False),
            output_path,
        )

        # 若全部瓦片均未成功下载，禁止写出空白 GeoTIFF 并误报 success；
        # 统一转为上游失败异常（清理临时文件 + 返回非 200 原因 + 全额退还预扣额度）。
        if downloaded_tiles <= 0:
            raise TileDownloadUpstreamError(
                describe_tile_fetch_error(
                    http_error_counts,
                    network_errors,
                    all_failed=True,
                    upstream_message=upstream_message,
                ),
                status_counts=http_error_counts,
                network_errors=network_errors,
            )

        update_task_if_active(task_id, status="stitching", progress=96, message="正在整理 GeoTIFF")

        if not os.path.exists(output_path):
            raise FileNotFoundError(f"Output file not created: {output_path}")

        file_size = os.path.getsize(output_path)
        if file_size == 0:
            raise ValueError(f"Output file is empty: {output_path}")

        logger.info("输出文件校验通过：%s | 大小：%s", output_path, _format_file_size(file_size))

        # 按用户选择裁剪到精确范围
        clip_message = ""
        if payload.clip_to_extent:
            try:
                update_task_if_active(task_id, status="stitching", progress=98, message="正在裁剪到精确范围")
                await asyncio.to_thread(clip_geotiff_to_bbox, output_path, bbox_4326)
                clipped_size = os.path.getsize(output_path)
                clip_message = "（已裁剪到精确范围）"
                logger.info(
                    "裁剪完成：%s | 裁剪前：%s | 裁剪后：%s",
                    output_path, _format_file_size(file_size), _format_file_size(clipped_size),
                )
            except Exception as clip_exc:
                logger.warning("裁剪失败，保留原始范围：%s", str(clip_exc))
                clip_message = "（裁剪失败，保留瓦片对齐范围）"

        # 若用户在下载完成到拼接/裁剪之间触发了取消，必须在此拦截，
        # 避免把已取消的任务覆盖为 success 并漏退预扣配额。
        if _cancelled_tasks.get(task_id):
            raise asyncio.CancelledError("任务已被用户取消")

        # 下载成功：原子条件更新，避免并发取消后把 cancelled 覆盖成 success
        actual_tiles = downloaded_tiles

        partial_message = ""
        if failed_tiles > 0:
            partial_reason = describe_tile_fetch_error(
                http_error_counts,
                network_errors,
                all_failed=False,
                upstream_message=upstream_message,
            )
            partial_message = f"（部分瓦片失败：{failed_tiles} 片，{partial_reason}）"

        updated = update_task_if_active(
            task_id,
            status="success",
            progress=100,
            tiles_downloaded=actual_tiles,
            message=f"Ready{resample_message}{clip_message}{partial_message}",
        )
        if not updated:
            logger.info("下载任务 %s 在完成前已进入终态或被删除，跳过 success 覆盖并执行清理退款", task_id)
            if output_path and os.path.exists(output_path):
                try:
                    os.remove(output_path)
                except OSError:
                    pass
            if pre_deducted > 0:
                _refund_api_quota_sync(
                    current_username, user_role, amount=pre_deducted, quota_subject=quota_subject,
                )
                logger.info(
                    "下载任务并发取消/终态，已退还预扣配额：用户=%s | 退还=%d | 任务=%s",
                    current_username, pre_deducted, task_id,
                )
            _cancelled_tasks.pop(task_id, None)
            return
        _cancelled_tasks.pop(task_id, None)

        # 下载成功：按实际瓦片数多退少补
        actual_cost = estimate_download_cost(actual_tiles)
        if actual_cost <= pre_deducted:
            # 实际消耗 ≤ 预扣：退还差额（实际为 0 时全额退还）
            refund = pre_deducted - actual_cost
            if refund > 0:
                _refund_api_quota_sync(
                    current_username, user_role, amount=refund, quota_subject=quota_subject,
                )
                logger.info(
                    "下载配额多退少补（退还差额）：用户=%s | 预扣=%d | 实扣=%d | 退还=%d | 任务=%s",
                    current_username, pre_deducted, actual_cost, refund, task_id,
                )
            else:
                logger.info(
                    "下载配额扣减完成（预扣=实扣）：用户=%s | 扣除=%d | 任务=%s",
                    current_username, actual_cost, task_id,
                )
        else:
            # 实际消耗 > 预扣：补扣差额
            extra = actual_cost - pre_deducted
            consume_result = _consume_api_quota_sync(
                current_username, user_role, quota_subject=quota_subject,
                cost=extra, action="download",
            )
            if not consume_result["allowed"]:
                logger.warning(
                    "下载配额补扣失败（用户配额已耗尽）：用户=%s | 任务=%s | 应补扣=%d",
                    current_username, task_id, extra,
                )
            else:
                logger.info(
                    "下载配额多退少补（补扣差额）：用户=%s | 预扣=%d | 实扣=%d | 补扣=%d | 任务=%s",
                    current_username, pre_deducted, actual_cost, extra, task_id,
                )
    except asyncio.CancelledError:
        # 用户取消：持久化终态 cancelled、清理半成品文件、退还预扣额度
        logger.info("下载任务 %s 被用户取消，清理半成品文件", task_id)

        async def _cancel_cleanup() -> None:
            try:
                await asyncio.to_thread(update_task, task_id, status="cancelled", message="已取消")
            except Exception:
                pass
            if output_path and os.path.exists(output_path):
                try:
                    os.remove(output_path)
                except OSError:
                    pass
            if pre_deducted > 0:
                await asyncio.to_thread(
                    _refund_api_quota_sync,
                    current_username,
                    user_role,
                    amount=pre_deducted,
                    quota_subject=quota_subject,
                )
                logger.info(
                    "下载任务取消，已退还预扣配额：用户=%s | 退还=%d | 任务=%s",
                    current_username, pre_deducted, task_id,
                )

        cleanup_task = asyncio.create_task(_cancel_cleanup())
        _CLEANUP_TASKS.add(cleanup_task)
        cleanup_task.add_done_callback(_CLEANUP_TASKS.discard)
        try:
            await asyncio.shield(cleanup_task)
        finally:
            _cancelled_tasks.pop(task_id, None)
    except TileDownloadUpstreamError as exc:
        logger.warning(
            "下载任务上游异常：%s | status=%s | counts=%s | network_errors=%d | 错误：%s",
            task_id,
            exc.status_code,
            exc.status_counts,
            exc.network_errors,
            str(exc),
        )
        if output_path and os.path.exists(output_path):
            try:
                os.remove(output_path)
            except OSError:
                pass
        update_task(task_id, status="failed", progress=0, tiles_downloaded=0, message=str(exc)[:200])
        if pre_deducted > 0:
            _refund_api_quota_sync(
                current_username, user_role, amount=pre_deducted, quota_subject=quota_subject,
            )
            logger.info(
                "下载任务上游异常，已退还预扣配额：用户=%s | 退还=%d | 任务=%s",
                current_username, pre_deducted, task_id,
            )
        _cancelled_tasks.pop(task_id, None)
    except Exception as exc:
        logger.exception("下载任务失败：%s | 错误：%s", task_id, str(exc))
        if output_path and os.path.exists(output_path):
            try:
                os.remove(output_path)
            except OSError:
                pass
        error_msg = str(exc)[:200]
        update_task(task_id, status="failed", progress=0, tiles_downloaded=0, message=error_msg)
        # 任务失败：退还预扣额度
        if pre_deducted > 0:
            _refund_api_quota_sync(
                current_username, user_role, amount=pre_deducted, quota_subject=quota_subject,
            )
            logger.info("下载任务失败，已退还预扣配额：用户=%s | 退还=%d | 任务=%s", current_username, pre_deducted, task_id)
        _cancelled_tasks.pop(task_id, None)


def _build_status_response(task: DownloadTask) -> DownloadTaskStatusResponse:
    """组装适合轮询接口返回的任务状态数据。"""
    expires_at, expires_in, is_expired = _get_expiration(task)
    status = "expired" if is_expired else task.status
    file_ready = bool(status == "success" and task.file_path and os.path.exists(task.file_path))

    # 动态修正剩余时间（基于实际速率）
    # 注意：下载初期（elapsed < 10s 或 progress < 5%）速率不稳定，使用静态估算避免误导
    estimated_remaining = None
    now = datetime.now(_BEIJING_TZ)
    if task.status in ("downloading", "stitching") and task.progress > 5:
        created_at = task.created_at
        if created_at.tzinfo is None:
            created_at = created_at.replace(tzinfo=_BEIJING_TZ)
        elapsed = (now - created_at).total_seconds()
        if elapsed > 10:
            rate = task.progress / elapsed  # %/s
            estimated_remaining = max(0, int((100 - task.progress) / rate))
    elif task.estimated_seconds and task.status == "pending":
        estimated_remaining = task.estimated_seconds

    return DownloadTaskStatusResponse(
        task_id=task.id,
        status=status,
        progress=task.progress,
        message=task.message,
        created_at=task.created_at,
        updated_at=task.updated_at,
        file_ready=file_ready,
        expires_at=expires_at,
        expires_in_seconds=expires_in,
        is_expired=is_expired,
        tile_count=task.tile_count,
        tiles_downloaded=task.tiles_downloaded,
        estimated_total_seconds=task.estimated_seconds,
        estimated_remaining_seconds=estimated_remaining,
        basemap_name=task.basemap_name,
    )


@router.get("/tasks", response_model=DownloadTaskListResponse)
async def list_my_tasks(
    _current_user: dict = Depends(require_login),
):
    """获取当前用户的有效任务列表（自动过滤过期任务）"""
    username = _current_user.get("username")
    if not username:
        raise HTTPException(
            status_code=401,
            detail=_auth_error_detail("SESSION_EXPIRED", "登录状态异常，请重新登录"),
        )
    tasks = await asyncio.to_thread(_get_active_tasks_by_user, username)
    return {"tasks": [_build_status_response(t) for t in tasks]}


def _get_active_tasks_by_user(username: str) -> List[DownloadTask]:
    """获取用户未过期的有效任务"""
    ttl = _get_task_ttl_minutes()
    cutoff = datetime.now(_BEIJING_TZ) - timedelta(minutes=ttl)
    return list_active_tasks_by_user(username, cutoff)


async def _validate_tile_template_async(template: str) -> None:
    """异步入口：DNS 复判 getaddrinfo 是阻塞调用（最长约 1s），放线程池避免卡事件循环。"""
    return await asyncio.to_thread(_validate_tile_template, template)


def _validate_tile_template(template: str) -> None:
    """校验瓦片 URL 模板是否有效，且必须包含必要占位符。"""
    if not template or not isinstance(template, str):
        raise HTTPException(
            status_code=400,
            detail="tile_url_template must be a non-empty string",
        )

    required_tokens = ("{z}", "{x}", "{y}")
    missing_tokens = [token for token in required_tokens if token not in template]

    if missing_tokens:
        raise HTTPException(
            status_code=400,
            detail=f"tile_url_template must include {', '.join(required_tokens)}, but missing: {', '.join(missing_tokens)}",
        )

    if "{-y}" in template:
        logger.warning("模板使用了 {-y} 占位符，但当前版本不支持：%s", template[:50])
        raise HTTPException(
            status_code=400,
            detail="The {-y} placeholder style is not supported. Use {y} instead.",
        )

    if "{s}" in template:
        raise HTTPException(
            status_code=400,
            detail="The {s} placeholder is not supported. Provide a concrete subdomain.",
        )

    # P1-4 SSRF 加固：先在原始模板上归一协议并解析，严禁 scheme/netloc 含占位符，
    # 防止 `http://1{x}7.0.0.1/{z}/{y}` 在替换 "0" 后绕过内网/DNS 校验。
    raw_normalized = template.strip()
    if "//" not in raw_normalized.split("?", 1)[0]:
        raw_normalized = f"https://{raw_normalized.lstrip('/')}"
    elif raw_normalized.startswith("//"):
        raw_normalized = f"https:{raw_normalized}"
    parsed_template = urlparse(raw_normalized)
    if (parsed_template.scheme or "").lower() not in {"http", "https"}:
        raise HTTPException(
            status_code=400,
            detail="tile_url_template must use http:// or https:// (other schemes are not allowed)",
        )
    if "{" in (parsed_template.scheme or "") or "}" in (parsed_template.scheme or ""):
        raise HTTPException(
            status_code=400,
            detail="tile_url_template scheme must not contain placeholders",
        )
    if "{" in (parsed_template.netloc or "") or "}" in (parsed_template.netloc or ""):
        raise HTTPException(
            status_code=400,
            detail="tile_url_template host/port must not contain placeholders",
        )
    if not _DOWNLOAD_ALLOW_PRIVATE_HOSTS and is_disallowed_host(parsed_template.hostname or ""):
        logger.warning("底图下载模板指向内网/本机（未开启 DOWNLOAD_ALLOW_PRIVATE_HOSTS），已拒绝：%s", template[:80])
        raise HTTPException(
            status_code=400,
            detail="tile_url_template 指向内网或本机地址，已拒绝。",
        )
    # 域名 DNS 解析复判（fail-closed）：堵「普通域名解析到内网 IP」的 SSRF 绕过。
    if not _DOWNLOAD_ALLOW_PRIVATE_HOSTS:
        unsafe_dns, _dns_reason = resolve_host_has_private_ip(parsed_template.hostname or "")
        if unsafe_dns:
            logger.warning("底图下载模板域名解析到内网/失败（未开启 DOWNLOAD_ALLOW_PRIVATE_HOSTS），已拒绝：%s", template[:80])
            raise HTTPException(
                status_code=400,
                detail="tile_url_template 指向内网或本机地址，已拒绝。",
            )


def _normalize_bbox(bbox: List[float], bbox_crs: str) -> tuple[float, float, float, float]:
    """将边界框标准化，并在必要时转换为 EPSG:4326。"""
    if len(bbox) != 4:
        raise HTTPException(status_code=400, detail="bbox must have 4 numbers")

    min_x, min_y, max_x, max_y = bbox

    # 先保证最小值在前，避免用户传入反向范围
    if min_x > max_x:
        min_x, max_x = max_x, min_x
    if min_y > max_y:
        min_y, max_y = max_y, min_y

    crs = str(bbox_crs or "").strip().upper()
    if crs in {"EPSG:3857", "EPSG3857", "3857"}:
        return _bbox_3857_to_4326(min_x, min_y, max_x, max_y)

    # 默认按 WGS84 处理，并做范围裁剪
    min_x = _clamp(min_x, -180.0, 180.0)
    max_x = _clamp(max_x, -180.0, 180.0)
    min_y = _clamp(min_y, -MAX_LATITUDE, MAX_LATITUDE)
    max_y = _clamp(max_y, -MAX_LATITUDE, MAX_LATITUDE)
    return min_x, min_y, max_x, max_y


def _bbox_3857_to_4326(
    min_x: float,
    min_y: float,
    max_x: float,
    max_y: float,
) -> tuple[float, float, float, float]:
    """将 EPSG:3857(Web Mercator) 边界框转换为 EPSG:4326。"""
    def to_lonlat(x: float, y: float) -> tuple[float, float]:
        """将单个点从 EPSG:3857 转换为 EPSG:4326。"""
        clamped_x = _clamp(x, -WEB_MERCATOR_EXTENT, WEB_MERCATOR_EXTENT)
        clamped_y = _clamp(y, -WEB_MERCATOR_EXTENT, WEB_MERCATOR_EXTENT)
        lon = (clamped_x / WEB_MERCATOR_EXTENT) * 180.0
        lat = (180.0 / math.pi) * (
            2 * math.atan(math.exp(clamped_y / WEB_MERCATOR_EXTENT * math.pi)) - math.pi / 2
        )
        lat = _clamp(lat, -MAX_LATITUDE, MAX_LATITUDE)
        return lon, lat

    lon1, lat1 = to_lonlat(min_x, min_y)
    lon2, lat2 = to_lonlat(max_x, max_y)
    min_lon, max_lon = (lon1, lon2) if lon1 <= lon2 else (lon2, lon1)
    min_lat, max_lat = (lat1, lat2) if lat1 <= lat2 else (lat2, lat1)
    return min_lon, min_lat, max_lon, max_lat


def _estimate_tile_count(
    bbox: List[float],
    resolution_m: Optional[float],
    zoom: Optional[int] = None,
) -> int:
    """根据 bbox 估算瓦片总数。层级模式用 zoom，分辨率模式用 resolution_m 推导层级。

    Args:
        bbox: [min_lon, min_lat, max_lon, max_lat]。
        resolution_m: 期望地面分辨率（分辨率模式）。
        zoom: 指定瓦片层级（层级模式），提供时优先使用。
    """
    # 防御：本函数只接受 EPSG:4326。米制（3857）经度会被 bbox4326_to_tile_range 的
    # _clamp 截到 ±180，四个角塌缩到同一瓦片 → 瓦片数恒为 1。V3.7.28 Code Review 实测
    # 同一 3km×2km 范围误算 1 片（正确 70 片），导致预扣额度只有实际的 1/70。
    if any(abs(float(value)) > 180.0 for value in (bbox[0], bbox[2])):
        raise ValueError("_estimate_tile_count 只接受 EPSG:4326 经纬度，请先调用 _normalize_bbox 转换坐标系")

    if zoom is not None:
        effective_zoom = max(0, min(MAX_ZOOM, int(zoom)))
    elif resolution_m and resolution_m > 0:
        effective_zoom = resolution_to_zoom(resolution_m, lat_deg=(bbox[1] + bbox[3]) / 2)
    else:
        return 0
    min_x, max_x, min_y, max_y = bbox4326_to_tile_range(tuple(bbox), effective_zoom)
    return (max_x - min_x + 1) * (max_y - min_y + 1)


def _estimate_duration(tile_count: int) -> int:
    """估算下载总耗时（秒）

    模型：
      - 单瓦片下载耗时 ≈ 0.1s（含网络延迟 + 解码）
      - 并发数 = 10（MAX_CONCURRENCY）
      - 安全系数 = 1.5（应对网络波动）
      - 拼接固定开销 = 30s
    """
    download_time = (tile_count / MAX_CONCURRENCY) * 0.1 * 1.5
    return int(download_time + 30)


def _get_task_ttl_minutes() -> int:
    """从 L2 system_config 读取 TTL，fallback 到 L1 env，最终默认 30 分钟"""
    raw = _get_system_config_value_sync("download_task_ttl_minutes", "")
    if raw:
        try:
            return max(1, min(1440, int(raw)))
        except (ValueError, TypeError):
            pass
    return DEFAULT_TASK_TTL_MINUTES  # L1 env fallback


def _get_expiration(task: DownloadTask) -> tuple[datetime, int, bool]:
    """计算任务的过期时间、剩余秒数与是否过期。

    使用 updated_at（最后进度回写时间）而非 created_at 作为基准，
    保证下载中的任务每次回写进度都会续命，只有真正卡死/被遗忘的任务才会过期。
    TTL 从 L2 system_config 动态读取，管理员面板修改后立即生效。
    """
    last_active = task.updated_at if task.updated_at else task.created_at
    ttl_minutes = _get_task_ttl_minutes()
    expires_at = last_active + timedelta(minutes=ttl_minutes)
    now = datetime.now(_BEIJING_TZ)
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=_BEIJING_TZ)
    expires_in = max(0, int((expires_at - now).total_seconds()))
    return expires_at, expires_in, now >= expires_at


def _clamp(value: float, min_value: float, max_value: float) -> float:
    """将数值限制在指定区间内。"""
    return max(min_value, min(value, max_value))


def _extract_basemap_id(tile_url_template: str) -> str:
    """从瓦片请求模板中提取底图标识，优先使用请求域名。"""
    raw = str(tile_url_template or "").strip()
    if not raw:
        return "basemap"

    parsed = urlparse(raw)
    host = (parsed.hostname or parsed.netloc or "").strip()

    # 如果模板缺少协议，urlparse 可能无法正确识别域名，这里做一次补救
    if not host and raw.startswith("//"):
        parsed = urlparse(f"https:{raw}")
        host = (parsed.hostname or parsed.netloc or "").strip()

    if not host:
        # 再兜底一次：从 URL 前缀里粗略提取主机段
        match = re.match(r"^(?:https?://)?([^/?:]+)", raw, flags=re.IGNORECASE)
        if match:
            host = match.group(1).strip()

    host = host.lower()
    host = re.sub(r"[^a-z0-9.\-]+", "_", host)
    host = host.strip("._-")
    return host or "basemap"


def _format_quality_for_filename(
    resolution_m: Optional[float],
    zoom: Optional[int] = None,
) -> str:
    """格式化质量标识：层级模式用 z{N}，分辨率模式用 {N}m。"""
    if zoom is not None:
        return f"z{zoom}"
    if resolution_m is not None:
        return f"{resolution_m:g}m".replace(" ", "")
    return "basemap"


def _build_readable_filename(
    basemap_id: str,
    created_at: datetime,
    resolution_m: Optional[float] = None,
    zoom: Optional[int] = None,
    basemap_name: Optional[str] = None,
) -> str:
    """生成可读的导出文件名。优先使用前端传入的显示名称。"""
    timestamp = created_at.strftime("%m_%d_%H")
    if basemap_name:
        safe_basemap = _sanitize_filename_component(basemap_name)
    else:
        safe_basemap = _sanitize_filename_component(basemap_id)
    safe_quality = _sanitize_filename_component(_format_quality_for_filename(resolution_m, zoom))
    return f"{safe_basemap}_{safe_quality}_{timestamp}.tif"


def _sanitize_filename_component(value: str) -> str:
    """清理文件名片段中的非法或不友好字符。"""
    text = str(value or "").strip()
    text = re.sub(r"[\\/:*?\"<>|]+", "_", text)
    text = re.sub(r"\s+", "_", text)
    text = re.sub(r"_+", "_", text)
    return text.strip("._-") or "basemap"


def _build_download_filename(task_id: str) -> str:
    """根据任务元数据生成最终下载文件名。"""
    meta = _download_task_metadata.get(task_id, {})
    readable_filename = meta.get("readable_filename")
    if readable_filename:
        return readable_filename

    # 如果元数据丢失，则回退为任务 ID，确保至少可以正常下载
    return f"basemap_{task_id}.tif"


def forget_task_metadata(task_ids: Iterable[str]) -> None:
    """清理已从任务库删除的任务在进程内的缓存。

    Args:
        task_ids: 被 TTL 清理删除的任务 ID 集合。

    核心逻辑：`_download_task_metadata` 与 `_cancelled_tasks` 都是进程内字典，
    除本函数外没有回收路径。任务被清理后若不移除，进程生命周期内会无界增长
    （每个任务残留一条 URL 模板 + 文件名），长期运行后形成内存泄漏。
    """
    for task_id in task_ids:
        _download_task_metadata.pop(task_id, None)
        _cancelled_tasks.pop(task_id, None)
