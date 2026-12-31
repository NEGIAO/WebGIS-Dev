"""
WebGIS Backend - FastAPI 主应用入口

功能模块：
- 访客统计：地理位置统计功能 (api/statistics.py)
- 通用接口：新闻、数据处理、健康检查等

⚠️ HF 合规：瓦片纠偏/直通代理已完全迁出本仓库（开源仓 tile-proxy + VPS
vpn.negiao.cn/proxy/*）。本 Space **不得**再挂任何 /proxy/*、/tiles/* 中转路由。
坐标纠偏纯数学见 core/coord_transform.py（无网络 IO）。
瓦片下载（domains/tiles/download）与坐标往返（domains/tiles/georef）是**本地计算管线**
（抓瓦片 → rasterio 本地合成 GeoTIFF，不做第三方内容中转），两者在下方**无条件挂载**：
本地与 HF 部署共用同一份入口，因此 HF 上这两组路由是可达的。是否在 HF 侧开放属
部署方的平台政策决策——当前没有开关，若需关闭必须在此处加环境闸。
"""

import asyncio
import hashlib
import httpx
import json
import logging
import re
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
import threading as _threading
from typing import Any, Dict

from config import build_public_config, get_settings, get_str, masked_summary
from config.public import (
    get_public_config_cached_fast,
    get_public_config_payload_with_etag,
)

from core.log_sanitizer import SanitizingFormatter, sanitize_log_text
from core.time_utils import hourly_chime_task

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from api.statistics import online_presence_mirror_task, router as statistics_router
from api.location import router as location_router
from api.external_proxy import router as external_proxy_router
from api.amap_direction import router as amap_direction_router
from api.crs import RasterUploadSizeGuardMiddleware, router as crs_router
from api.auth import init_auth_storage, router as auth_router, check_smtp_configured
from api.auth.user import guest_identity_retention_task
from api.auth.session_archive import session_archive_task
from api.admin import router as admin_router
from api.api_management import router as api_management_router
from api.api_keys_management import router as api_keys_router, runtime_config_router
from api.agent_chat import router as agent_chat_router, admin_router as agent_chat_admin_router
from api.monitor import init_monitor_log_streaming, router as monitor_router
from api.spatial import router as spatial_router
from api.realtime_stats import init_broadcaster, router as realtime_stats_router, start_periodic_broadcast, stop_periodic_broadcast
from api.historical_imagery import router as historical_imagery_router
from api.webhook import router as webhook_router, shutdown_webhook_watches
from services.historical_imagery import (
    init_historical_imagery_storage,
    shutdown_historical_imagery_scheduler,
    start_historical_imagery_scheduler,
)
# 瓦片下载域（本地下载管线，非代理；只挂 download/georef，不挂任何 /proxy/*、/tiles/*）
from domains.tiles.download.download import router as download_router
from domains.tiles.georef.router import router as georef_router
from domains.tiles.georef.ai_generate_router import (
    ai_generate_admin_router as georef_ai_admin_router,
    ai_generate_router as georef_ai_router,
)
from domains.tiles.georef.pipeline_engine import cancel_all_pipeline_jobs
from domains.tiles.georef.pipeline_router import pipeline_router as georef_pipeline_router
from domains.tiles.georef.grid_router import grid_router as georef_grid_router
from domains.tiles.download.download_task import init_download_task_db
from domains.tiles.download.task_scheduler import (
    start_task_cleanup_scheduler,
    shutdown_task_cleanup_scheduler,
)

# ==================== 日志配置 ====================

_handler = logging.StreamHandler()
_log_level = getattr(logging, get_settings().log_level.upper(), logging.INFO)


class _SeqFormatter(SanitizingFormatter):
    """为每条日志记录前置全局递增序号（线程安全），方便 Docker 日志排序追踪。"""
    _counter = 0
    _lock = _threading.Lock()

    def format(self, record: logging.LogRecord) -> str:
        if not hasattr(record, "seq"):
            with self._lock:
                _SeqFormatter._counter += 1
                record.seq = _SeqFormatter._counter
        return f"[{record.seq:06d}] {super().format(record)}"


_LOG_FMT = "%(asctime)s [北京时间] - %(name)s - %(levelname)s - %(message)s"

_handler.setFormatter(_SeqFormatter(_LOG_FMT))
logging.basicConfig(level=_log_level, handlers=[_handler])
logger = logging.getLogger(__name__)
# 抑制 APScheduler 的 INFO 日志（每分钟任务运行状态噪音）
logging.getLogger("apscheduler").setLevel(logging.WARNING)


def _patch_uvicorn_logging_with_seq():
    """
    在模块加载时将 uvicorn logger 的 handler 换上 _SeqFormatter，
    使 uvicorn 自有日志与 app 日志格式一致。
    """
    for _lg_name in ("uvicorn", "uvicorn.error", "uvicorn.access", "uvicorn.asgi"):
        _lg = logging.getLogger(_lg_name)
        _seq_formatter = _SeqFormatter(_LOG_FMT)
        for _h in _lg.handlers:
            _h.setFormatter(_seq_formatter)
        # 无 handler 时添加一个（uvicorn 自身可能还未配置）
        if not _lg.handlers:
            _h = logging.StreamHandler()
            _h.setFormatter(_seq_formatter)
            _lg.addHandler(_h)


_patch_uvicorn_logging_with_seq()

# ==================== 生命周期管理 ====================


def _mask_smtp_user() -> str:
    """脱敏 SMTP_USER 用于日志显示，只保留 @ 前首尾各 1 字符。"""
    smtp_user = get_settings().smtp_user
    if not smtp_user:
        return "(空)"
    if "@" in smtp_user:
        local, domain = smtp_user.split("@", 1)
        if len(local) <= 2:
            masked = local[0] + "*" * max(len(local) - 1, 1)
        else:
            masked = local[0] + "*" * (len(local) - 2) + local[-1]
        return f"{masked}@{domain}"
    return smtp_user[0] + "**" + smtp_user[-1] if len(smtp_user) > 4 else "***"


@asynccontextmanager
async def lifespan(app: FastAPI):
    """
    应用生命周期上下文管理器
    替代已废弃的 @app.on_event("startup") / @app.on_event("shutdown")
    """
    # ---- Startup ----
    logger.info("WebGIS Backend 启动...")
    # 统一配置脱敏摘要（三层模型：L1 env / L2 Admin+DB / L3 HF Secrets）
    for line in masked_summary():
        logger.info("[配置] %s", line)
    app.state.startup_error = None
    app.state.log_stream_mode = init_monitor_log_streaming()

    try:
        await init_auth_storage()
        logger.info("认证存储初始化成功")
    except Exception as e:
        logger.error("认证存储初始化失败: %s", str(e), exc_info=True)
        app.state.startup_error = f"数据库初始化失败: {str(e)}"
        # 重建可能由另一个启动任务或并发请求抢先完成。等待恢复锁后再做一次
        # 幂等确认，避免数据库已恢复但启动日志和降级状态仍永久停留。
        try:
            await init_auth_storage()
            app.state.startup_error = None
            logger.info("认证存储并发恢复完成，已退出降级启动状态")
        except Exception as retry_error:
            logger.error("认证存储启动后重试仍失败: %s", str(retry_error), exc_info=True)

    # 游客身份保留期清理（V3.7.6）：启动即清一次超期记录，此后每 24h 一轮
    app.state.guest_retention_task = asyncio.create_task(guest_identity_retention_task())
    logger.info("游客身份保留期清理任务已创建")

    # 过期会话归档清理（V3.7.12）：启动即搬一次，此后每 30min 一轮；
    # 只把 sessions 中已过期的行搬进 expired_sessions，鉴权仍只读 sessions。
    app.state.session_archive_task = asyncio.create_task(session_archive_task())
    logger.info("过期会话归档任务已创建")

    # SMTP 邮件服务配置检查
    if check_smtp_configured():
        logger.info("邮件服务已配置（SMTP: %s）", _mask_smtp_user())
    else:
        logger.warning(
            "邮件服务未配置：SMTP_USER/SMTP_PASSWORD 环境变量未设置，验证码功能不可用。"
            " 如需启用，请在环境变量中配置 SMTP_USER 和 SMTP_PASSWORD。"
        )

    try:
        await asyncio.to_thread(init_historical_imagery_storage)
        app.state.historical_imagery_scheduler = start_historical_imagery_scheduler()
    except Exception as e:
        logger.error("历史影像同步服务启动失败: %s", str(e), exc_info=True)

    # 瓦片下载域：初始化任务库 + TTL 清理调度器（本地下载管线，非代理路由）
    try:
        await asyncio.to_thread(init_download_task_db)
        app.state.task_scheduler = start_task_cleanup_scheduler()
        logger.info("瓦片下载任务库与清理调度器已启动")
    except Exception as e:
        logger.error("瓦片下载服务启动失败: %s", str(e), exc_info=True)

    # follow_redirects=False：共享 client 同时供 external_proxy / agent_upstream 使用，
    # 禁止自动跟随跳转以防 SSRF-via-redirect（V3.6.6 review）。
    # 显式长连接池参数：默认 keepalive_expiry=5s 在多轮对话间隙会丢弃 TLS 套接字，抬升 TTFB。
    app.state.http_client = httpx.AsyncClient(
        timeout=httpx.Timeout(20.0, connect=5.0),
        limits=httpx.Limits(
            max_connections=100,
            max_keepalive_connections=40,
            keepalive_expiry=60.0,
        ),
        follow_redirects=False,
    )
    logger.info("HTTP 客户端初始化完成")

    # 启动整点报时后台任务（记录启动时间，报时时展示已运行时长）
    _startup_time = datetime.now().astimezone()
    app.state.hourly_chime = asyncio.create_task(hourly_chime_task(startup_time=_startup_time))
    logger.info("整点报时后台任务已创建")

    # 初始化实时统计 SSE 广播管理器
    app.state.stats_broadcaster = init_broadcaster()
    logger.info("实时统计 SSE 广播管理器已初始化")

    # 启动定时广播任务（每 15s 推送在线统计到所有 SSE 客户端）
    start_periodic_broadcast()
    logger.info("实时统计定时广播已启动")

    # 管理员在线明细镜像表：每 10s 以 tracker 真值重建，只保留当前在线身份
    app.state.online_mirror_task = asyncio.create_task(online_presence_mirror_task())
    logger.info("管理员在线镜像维护任务已创建")

    if app.state.startup_error:
        logger.warning("应用以降级模式启动: %s", app.state.startup_error)
    else:
        logger.info("WebGIS Backend 启动完成")

    yield
    # ---- Shutdown ----
    logger.info("WebGIS Backend 关闭...")
    # 取消整点报时任务
    chime_task = getattr(app.state, "hourly_chime", None)
    if chime_task is not None:
        chime_task.cancel()
        try:
            await chime_task
        except asyncio.CancelledError:
            pass
        logger.info("整点报时后台任务已停止")

    # 取消管理员在线镜像维护任务
    mirror_task = getattr(app.state, "online_mirror_task", None)
    if mirror_task is not None:
        mirror_task.cancel()
        try:
            await mirror_task
        except asyncio.CancelledError:
            pass
        logger.info("管理员在线镜像维护任务已停止")

    # 取消游客身份保留期清理任务
    retention_task = getattr(app.state, "guest_retention_task", None)
    if retention_task is not None:
        retention_task.cancel()
        try:
            await retention_task
        except asyncio.CancelledError:
            pass
        logger.info("游客身份保留期清理任务已停止")

    # 取消过期会话归档任务
    session_archive_worker = getattr(app.state, "session_archive_task", None)
    if session_archive_worker is not None:
        session_archive_worker.cancel()
        try:
            await session_archive_worker
        except asyncio.CancelledError:
            pass
        logger.info("过期会话归档任务已停止")

    historical_scheduler = getattr(app.state, "historical_imagery_scheduler", None)
    if historical_scheduler is not None:
        try:
            if hasattr(historical_scheduler, "aclose"):
                await historical_scheduler.aclose()
            shutdown_historical_imagery_scheduler(historical_scheduler)
        except Exception as e:
            logger.warning("历史影像同步调度器关闭异常: %s", e)

    # 关闭瓦片下载 TTL 清理调度器
    task_scheduler = getattr(app.state, "task_scheduler", None)
    if task_scheduler is not None:
        try:
            if hasattr(task_scheduler, "aclose"):
                await task_scheduler.aclose()
            shutdown_task_cleanup_scheduler(task_scheduler)
        except Exception as e:
            logger.warning("瓦片下载清理调度器关闭异常: %s", e)

    # 取消运行中的 AI 影像重建一键流水线任务
    try:
        cancel_all_pipeline_jobs()
    except Exception as e:
        logger.warning("流水线任务清理异常: %s", e)

    # 优雅等待认证与 Agent 后台任务落库（IP 归属地 / Gravatar / 调用审计）
    try:
        from api.auth.routes_helpers import drain_auth_background_tasks
        await drain_auth_background_tasks()
    except Exception as e:
        logger.warning("认证后台任务收尾异常: %s", e)

    try:
        from api.agent_chat.routes import drain_agent_background_tasks
        await drain_agent_background_tasks()
    except Exception as e:
        logger.warning("Agent 后台任务收尾异常: %s", e)

    # 关闭 IP 定位服务（释放连接池，打印缓存统计）
    try:
        from services import ip_geo_service
        await ip_geo_service.close()
    except Exception as e:
        logger.warning("IP 定位服务关闭异常: %s", e)

    # 关闭认证模块级复用 HTTP 客户端
    try:
        from api.auth.email_avatar import close_gravatar_client
        await close_gravatar_client()
    except Exception as e:
        logger.warning("Gravatar 客户端关闭异常: %s", e)

    try:
        from api.auth.turnstile import close_turnstile_client
        await close_turnstile_client()
    except Exception as e:
        logger.warning("Turnstile 客户端关闭异常: %s", e)

    try:
        from api.auth.oauth_providers import close_oauth_http_client
        await close_oauth_http_client()
    except Exception as e:
        logger.warning("OAuth 客户端关闭异常: %s", e)

    try:
        from api.statistics.codec import close_supabase_client
        await close_supabase_client()
    except Exception as e:
        logger.warning("Supabase 客户端关闭异常: %s", e)

    try:
        client = getattr(app.state, "http_client", None)
        if client is not None:
            await client.aclose()
            logger.info("HTTP 客户端已关闭")
    except Exception as e:
        logger.warning("HTTP 客户端关闭异常: %s", e)

    # 停止实时统计定时广播
    stop_periodic_broadcast()
    logger.info("实时统计定时广播已停止")

    # 取消 HF Webhook Space 监视后台任务
    try:
        await shutdown_webhook_watches()
    except Exception as e:
        logger.warning("Webhook 监视任务关闭异常: %s", e)


# ==================== FastAPI 应用初始化 ====================


def _read_app_version() -> str:
    """从仓库根 README.md 提取当前版本号（与前端 __APP_VERSION__ 同源）。"""
    readme_path = Path(__file__).resolve().parent.parent / "README.md"
    try:
        content = readme_path.read_text(encoding="utf-8")
        match = re.search(r"当前版本[^\d]*(\d+\.\d+\.\d+)", content)
        if match:
            return f"V{match[1]}"
    except Exception:
        pass
    return "V0.0.0"


app = FastAPI(
    title="WebGIS Backend",
    description="WebGIS 后端 API 服务",
    version=_read_app_version(),
    lifespan=lifespan,
)

# ==================== CORS 中间件配置 ====================

# CORS 来源白名单经统一 loader 读取（L1 key: CORS_ALLOWED_ORIGINS，逗号分隔）。
# 留空 = 拒绝全部跨源请求（fail-closed），同源访问不受影响；不再回退通配 "*"。
# 理由：通配 + allow_credentials 会让任意站点都能携带凭据调用本服务。真正的权限边界
# 在 require_admin 的服务端会话校验，但不该主动放弃这层浏览器侧约束。
# 注意：CORS 只约束浏览器，挡不住 curl / Postman / 本地脚本直连，它不是鉴权。
_cors_raw = get_str("CORS_ALLOWED_ORIGINS", "")
_cors_origins = [item.strip().rstrip("/") for item in _cors_raw.split(",") if item.strip()]
if not _cors_origins:
    logger.warning(
        "CORS_ALLOWED_ORIGINS 未配置：所有跨源请求将被浏览器拒绝（同源不受影响）。"
        "请在前端来源白名单中登记域名后重启服务。"
    )


def _cors_headers_for(request: Request) -> Dict[str, str]:
    """
    为「位于 CORSMiddleware 之外」的响应补 CORS 头。

    只有 `ServerErrorMiddleware`（兜底 500）处在 CORS 层之外：它在异常穿出
    所有中间件后才生成响应，CORSMiddleware 已经退栈，因此响应不带任何
    `Access-Control-*`。浏览器会把 500 误报成 CORS 失败，掩盖真实故障。

    这里按白名单回显精确 Origin（不能用 `*`：携带凭据的请求不接受通配）。
    """
    origin = request.headers.get("origin")
    if not origin:
        return {}
    if origin not in _cors_origins:
        return {}
    return {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Credentials": "true",
        "Vary": "Origin",
    }


# 已告警过的未登记来源：CORS 拒绝此前只在浏览器控制台可见，服务端零信号，
# 排查时无从判断「是后端没放行」还是「后端根本没收到请求」。这里每个来源只告警一次。
_warned_unknown_origins: set[str] = set()
_WARNED_ORIGINS_MAX = 512


def _warn_origin_unlisted(origin: str, detail: str) -> None:
    """未登记来源被 CORS 拒绝时，在服务端留一条可检索的告警（每来源仅一次，有界防内存膨胀）。"""
    if not origin or origin in _cors_origins or origin in _warned_unknown_origins:
        return
    if len(_warned_unknown_origins) >= _WARNED_ORIGINS_MAX:
        return
    _warned_unknown_origins.add(origin)
    logger.warning(
        "CORS 拒绝了未登记来源 %s（%s）：响应不会带 Access-Control-Allow-Origin，"
        "浏览器将报 CORS 失败。如需放行，请把该来源加入 CORS_ALLOWED_ORIGINS 后重启服务。",
        sanitize_log_text(origin),
        sanitize_log_text(detail),
    )


class LoggingCORSMiddleware(CORSMiddleware):
    """
    在 Starlette CORSMiddleware 之上补一条「来源被拒」的服务端告警。

    必要性：预检被拒时浏览器不会发出真实请求，服务端除本层外没有任何代码会被执行，
    因此 CORS 失败在日志里完全不可见——本次线上缺陷正是这样被误判为「前端问题」。
    仅覆写预检路径（拒绝只发生在那里）；若上游改名该方法，本覆写自动失效且不影响功能。
    """

    def preflight_response(self, request_headers):  # type: ignore[override]
        response = super().preflight_response(request_headers)
        if response.status_code == 400:
            _warn_origin_unlisted(
                request_headers.get("origin") or "",
                "OPTIONS 预检被拒",
            )
        return response


# ==================== 启动状态检查中间件（纯 ASGI，零 BaseHTTPMiddleware 开销）====================

_STARTUP_ALLOWLIST = frozenset({
    "/", "/health", "/docs", "/redoc", "/openapi.json",
    "/api/info", "/api/webhook", "/monitor/logs/stream", "/monitor/logs/config",
})
_SERVICE_UNAVAILABLE_CONTENT = {"code": 503, "message": "服务暂时不可用，请稍后重试", "data": None}


class StartupStateMiddleware:
    """确保认证存储已初始化，并在降级模式下尝试自动恢复。

    纯 ASGI 实现：非 http 作用域直通、OPTIONS 预检直通、SSE 流零任务包装缓冲。
    动态读取模块级 `init_auth_storage`，保留单测 monkeypatch 兼容。
    """

    def __init__(self, asgi_app):
        self.app = asgi_app

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return

        path = scope.get("path") or ""
        method = str(scope.get("method") or "").upper()
        if path in _STARTUP_ALLOWLIST or method == "OPTIONS":
            await self.app(scope, receive, send)
            return

        state = scope.get("app").state if scope.get("app") is not None else app.state
        degraded = bool(getattr(state, "startup_error", None))
        try:
            await init_auth_storage()
            if degraded:
                logger.info("数据库自动恢复成功，清除降级状态")
                state.startup_error = None
        except Exception as err:
            logger.error("数据库自动恢复失败: %s" if degraded else "认证存储检查失败: %s", str(err), exc_info=True)
            await JSONResponse(status_code=503, content=_SERVICE_UNAVAILABLE_CONTENT)(scope, receive, send)
            return

        await self.app(scope, receive, send)


# ==================== 中间件注册顺序（纯 ASGI）====================
# Starlette add_middleware 是 user_middleware.insert(0, ...)，最后注册位于最外层：
#   请求 → LoggingCORSMiddleware → RasterUploadSizeGuardMiddleware → StartupStateMiddleware → 路由
# 确保降级 503 与超限 413 均携带精确 Access-Control-Allow-Origin / -Credentials 头；
# 唯一在外的是 ServerErrorMiddleware，其 CORS 头由 global_exception_handler 补齐。
app.add_middleware(StartupStateMiddleware)
app.add_middleware(RasterUploadSizeGuardMiddleware)
app.add_middleware(
    LoggingCORSMiddleware,
    allow_origins=_cors_origins,
    # SSE（EventSource withCredentials）与 presence beacon 要求恒开，故白名单须为精确来源。
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    max_age=86400,
    # V3.7.28/29/38：显式暴露业务响应头（下载文件名、回注告警/统计与 429 Retry-After），否则跨源 JS 读为 null。
    expose_headers=[
        "Content-Disposition", "Retry-After",
        "X-Georef-Aspect-Warning", "X-Georef-Downscaled-Warning", "X-Georef-Alpha-Preserved",
        "X-Georef-Feature-Count", "X-Georef-Repaired-Features", "X-Georef-Out-Of-Bounds",
        "X-Georef-3D-Scale-Mode", "X-Georef-3D-Ground-Size", "X-Georef-3D-Auto-Scale",
        "X-Georef-Vectorize-Mode", "X-Georef-Vectorize-Total-Area", "X-Georef-Vectorize-Classes",
        "X-Baimo-Feature-Count", "X-Baimo-Tile-Count",
    ],
)


# ==================== 全局异常处理器 ====================


@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    """捕获所有未处理的异常，返回统一错误响应格式。"""
    error_type = type(exc).__name__
    error_detail = str(exc)[:500]
    logger.error(
        "未处理异常 [%s %s]: %s: %s",
        sanitize_log_text(request.method), sanitize_log_text(request.url.path), sanitize_log_text(error_type), sanitize_log_text(error_detail),
        exc_info=True,
    )
    content: dict[str, Any] = {
        "code": 500,
        "message": "内部服务器错误",
        "data": None,
    }
    if get_settings().is_development:
        content["error_type"] = error_type
        content["detail"] = error_detail
    return JSONResponse(
        status_code=500,
        content=content,
        # ServerErrorMiddleware 处于 CORS 层之外，此响应不会经过 CORSMiddleware，
        # 必须自行补头，否则前端只能看到 CORS 报错而看不到 500 本身。
        headers=_cors_headers_for(request),
    )


@app.exception_handler(HTTPException)
async def http_exception_handler(request: Request, exc: HTTPException):
    """将 HTTPException 也包装为统一响应格式"""
    # 保留原始 detail 结构（可能是字符串或字典），不要 str() 破坏结构化数据
    detail = exc.detail
    if isinstance(detail, dict):
        # detail 是结构化字典（如 {"code": "SESSION_EXPIRED", "message": "..."}）：
        # 透传 message，并单独保留业务 code（detail_code）供前端差异化处理（会话过期/游客不足/邮箱绑定等）。
        #
        # V3.7.27：除 code/message 外的业务字段必须原样保留（放在 detail 下）。
        # 此前只取 code+message，把 402 配额响应里的 limit/used/role/can_upgrade
        # 全部丢弃，前端只能显示「今日 API 调用额度已用完（?/?）」——用户看不出
        # 用掉多少、还能不能自助提升。无额外字段的旧错误体（仅 code+message）
        # 不会多出 detail 键，保持既有契约不变。
        extra_detail = {
            key: value
            for key, value in detail.items()
            if key not in ("code", "message")
        }
        content = {
            "code": exc.status_code,
            "detail_code": str(detail.get("code") or ""),
            "message": detail.get("message", str(detail)),
            "data": None,
        }
        if extra_detail:
            content["detail"] = extra_detail
        # 透传领域代码附加的响应头（如 429 的 Retry-After）；CORS 由外层中间件补齐
        return JSONResponse(status_code=exc.status_code, content=content, headers=exc.headers)
    # detail 是字符串，直接作为 message
    return JSONResponse(
        status_code=exc.status_code,
        content={"code": exc.status_code, "message": str(detail), "data": None},
        headers=exc.headers,
    )


# ==================== 路由挂载 ====================


# ⚠️ 禁止挂载任何 /proxy/*、/tiles/*、external 中转（HF 政策）。
# 瓦片纠偏见开源仓 tile-proxy；部署于 VPS vpn.negiao.cn/proxy/*

# 挂载认证路由
app.include_router(auth_router)
logger.info("已注册认证路由")

# 挂载访客统计路由
app.include_router(statistics_router)
logger.info("已注册访客统计路由")

# 挂载位置服务路由
app.include_router(location_router)
logger.info("已注册位置服务路由")

# 挂载外部服务代理路由（高德/Nominatim/EPSG/IP）
app.include_router(external_proxy_router)
logger.info("已注册外部服务代理路由")

# 挂载高德路径规划代理路由（与 external_proxy 并列挂载，避免 /api/proxy 前缀重复）
app.include_router(amap_direction_router)
logger.info("已注册高德路径规划代理路由")

# 挂载本地 CRS 解析与 GeoTIFF 重投影路由（纯本地 pyproj + rasterio 计算）
app.include_router(crs_router)
logger.info("已注册本地 CRS 与栅格重投影路由")

# 挂载管理员路由
app.include_router(admin_router)
logger.info("已注册管理员路由")

# 挂载 API 管理路由
app.include_router(api_management_router)
logger.info("已注册 API 管理路由")

# 挂载 API 密钥管理路由
app.include_router(api_keys_router)
logger.info("已注册 API 密钥管理路由")

# 挂载前端运行时配置路由
app.include_router(runtime_config_router)
logger.info("已注册运行时配置路由")

# 挂载 Agent 对话路由
app.include_router(agent_chat_router)
app.include_router(agent_chat_admin_router)
logger.info("已注册 Agent 对话路由")

# 挂载监控路由
app.include_router(monitor_router)
logger.info("已注册监控路由")

# 挂载空间分析路由
app.include_router(spatial_router)
logger.info("已注册空间分析路由")

# 挂载实时统计 SSE 路由
app.include_router(realtime_stats_router)
logger.info("已注册实时统计 SSE 路由")

# 挂载历史影像元数据目录路由
app.include_router(historical_imagery_router)
logger.info("已注册历史影像目录路由")

# 挂载 Hugging Face Hub Webhook 接收路由
app.include_router(webhook_router)
logger.info("已注册 HF Webhook 接收路由")

# 挂载瓦片下载路由（本地下载管线：httpx 直连瓦片 + rasterio 合成，非代理中转）
app.include_router(download_router)
logger.info("已注册瓦片下载路由")

# 挂载坐标往返路由（PNG 导出 / 回注 GeoTIFF；本地计算，不扣配额、非代理中转）
app.include_router(georef_router)
app.include_router(georef_ai_router)
app.include_router(georef_ai_admin_router)
app.include_router(georef_pipeline_router)
app.include_router(georef_grid_router)
logger.info("已注册坐标往返、AI 生图、一键流水线与分幅拼接路由")

# --- 功能：健康检查 ---
@app.get("/")
@app.get("/health")
async def health_check():
    """功能：健康检查接口，用于探活与部署监控。"""
    return {"status": "healthy", "message": "WebGIS Backend is Running!"}


def _etag_matches(if_none_match: str | None, etag: str) -> bool:
    """RFC 9110 If-None-Match 弱比较（支持逗号分隔多值、* 与 W/ 前缀）。"""
    if not if_none_match or not etag:
        return False
    norm_target = etag.strip().removeprefix("W/").strip()
    tokens = (p.strip() for p in if_none_match.split(","))
    return any(t == "*" or t.removeprefix("W/").strip() == norm_target for t in tokens if t)


# --- 功能：公开运行时配置 ---
_DEFAULT_BUILD_PUBLIC_CONFIG = build_public_config


@app.get("/api/config/public")
async def get_public_config(request: Request, response: Response):
    """功能：下发前端可安全消费的公开配置（非密值 + 功能可用性布尔，无任何 secret 明文）。"""
    cache_control = "public, max-age=60, stale-while-revalidate=300"
    if build_public_config is _DEFAULT_BUILD_PUBLIC_CONFIG:
        cached = get_public_config_cached_fast(app.version)
        if cached is not None:
            payload, etag = cached
        else:
            payload, etag = await asyncio.to_thread(get_public_config_payload_with_etag, app.version)
    else:
        data = await asyncio.to_thread(build_public_config)
        data["version"] = app.version
        payload = {"code": 200, "message": "success", "data": data}
        raw = json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        etag = f'"{hashlib.sha256(raw).hexdigest()[:16]}"'

    if _etag_matches(request.headers.get("if-none-match"), etag):
        return Response(status_code=304, headers={"ETag": etag, "Cache-Control": cache_control})
    response.headers["ETag"] = etag
    response.headers["Cache-Control"] = cache_control
    return payload

# --- 信息接口 ---
_api_info_cache_lock = _threading.Lock()
_api_info_cache: Dict[str, Any] = {"key": None, "payload": None, "etag": ""}


def _iter_registered_routes(routes):
    """展开 FastAPI 的延迟路由占位（`_IncludedRouter`）。

    FastAPI 0.165 起 `include_router()` 不再把子路由平铺进 `app.routes`，
    而是追加 `_IncludedRouter` 占位（仅持有 `original_router`），真正展开发生在
    首次匹配/构建 effective context 时。因此直接遍历 `app.routes` 只能看到
    十几个占位对象、拿不到 `path` / `methods` / `endpoint`：
      - `/api/info` 的接口清单会退化为「23 条 + 一堆无 path 项」；
      - `scripts/check_app_import.py` 的核心路由断言会误报缺失。
    本函数递归展开占位，兼容新旧 FastAPI（旧版子路由本就平铺，走同一分支）。
    """
    for route in routes:
        original = getattr(route, "original_router", None)
        if original is not None and getattr(original, "routes", None):
            yield from _iter_registered_routes(original.routes)
            continue
        nested = getattr(route, "routes", None)
        if isinstance(nested, list) and nested and not hasattr(route, "endpoint"):
            yield from _iter_registered_routes(nested)
            continue
        if hasattr(route, "endpoint") and hasattr(route, "path"):
            yield route


@app.get("/api/info")
async def get_api_info(request: Request, response: Response):
    """
    功能：动态扫描全量接口并提取函数注释（按路由数与版本缓存）。
    """
    cache_control = "public, max-age=3600"
    cache_key = (len(app.routes), app.version)
    with _api_info_cache_lock:
        if _api_info_cache["key"] == cache_key and _api_info_cache["payload"] is not None:
            payload = _api_info_cache["payload"]
            etag = str(_api_info_cache["etag"])
        else:
            payload = None
            etag = ""

    if payload is None:
        api_list = []

        # 遍历 FastAPI 注册的所有路由（含延迟展开的 _IncludedRouter 占位）
        for route in _iter_registered_routes(app.routes):
            if hasattr(route, "endpoint") and hasattr(route, "path"):
                description = (route.endpoint.__doc__ or "暂无说明").strip().split("\n")[0]
                if route.path in ["/openapi.json", "/docs", "/redoc"]:
                    continue
                methods = sorted(route.methods - {"HEAD", "OPTIONS"}) if route.methods else []
                api_list.append({
                    "path": route.path,
                    "methods": methods,
                    "description": description,
                })

        api_list.sort(key=lambda x: x["path"])
        payload = {
            "name": "WebGIS Backend",
            "version": app.version,
            "description": "WebGIS 后端 API 服务",
            "total_endpoints": len(api_list),
            "endpoints": api_list,
        }
        raw = json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        etag = f'"{hashlib.sha256(raw).hexdigest()[:16]}"'
        with _api_info_cache_lock:
            _api_info_cache["key"] = cache_key
            _api_info_cache["payload"] = payload
            _api_info_cache["etag"] = etag

    if _etag_matches(request.headers.get("if-none-match"), etag):
        return Response(status_code=304, headers={"ETag": etag, "Cache-Control": cache_control})
    response.headers["ETag"] = etag
    response.headers["Cache-Control"] = cache_control
    return payload
