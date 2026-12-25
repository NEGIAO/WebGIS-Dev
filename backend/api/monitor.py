"""
日志流监控：
- local：广播本进程 Python logging（无需 Token，适合本地开发）
- hf：代理 Hugging Face Space 运行日志（需 LOG，适合线上部署）

模式由 WEBGIS_LOG_STREAM_MODE 或运行环境自动选择，详见 effective_log_stream_mode()。
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import sys
import threading
from datetime import datetime
from typing import Literal, Set

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse

from config import get_bool, get_settings, get_str
from core.log_sanitizer import SanitizingFormatter

logger = logging.getLogger(__name__)

router = APIRouter(
    prefix="/monitor",
    tags=["系统监控"],
)

def _hf_run_logs_url() -> str:
    """读取 HF 运行日志端点（L1，可随 Space 路径调整）。"""
    return get_str("HF_RUN_LOGS_URL")


def _hf_build_logs_url() -> str:
    """读取 HF 构建日志端点（L1，可随 Space 路径调整）。"""
    return get_str("HF_BUILD_LOGS_URL")

# ---------- 本地日志广播（多订阅者）----------

_subscribers: Set[asyncio.Queue[str]] = set()
_subscriber_thread_lock = threading.Lock()
_loop_ref: asyncio.AbstractEventLoop | None = None
_broadcast_handler: logging.Handler | None = None
_handler_attached = False

SUBSCRIBER_QUEUE_MAX = 800
# 精确匹配 app.py 中 _SeqFormatter 的前缀格式，避免误吞普通 "[123456] ..." 输出
_SEQ_LOG_LINE_RE = re.compile(
    r"^\[\d{6}\] \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{3} \[北京时间\]"
)


def _LOG_token() -> str:
    """监控日志流访问令牌（L3，HF Secrets：LOG）。"""
    return get_str("LOG", "")


def _sse_escape_data(line: str) -> str:
    return line.replace("\r\n", " ").replace("\n", " ").replace("\r", " ")


def _running_on_huggingface_space() -> bool:
    """Spaces 运行时通常会注入与 Space 相关的环境变量（具体以平台为准）。"""
    if get_str("SPACE_REPO_NAME", "") or get_str("SPACE_AUTHOR_NAME", ""):
        return True
    if get_bool("WEBGIS_ASSUME_HF_SPACE", False):
        return True
    return False


def effective_log_stream_mode() -> Literal["local", "hf"]:
    """
    - WEBGIS_LOG_STREAM_MODE=local|hf|auto（默认 auto）
    - auto：在检测到 Hugging Face Space 环境时用 hf，否则 local
    """
    raw = get_str("WEBGIS_LOG_STREAM_MODE", "auto").lower()
    if raw == "local":
        return "local"
    if raw == "hf":
        return "hf"
    return "hf" if _running_on_huggingface_space() else "local"


def init_monitor_log_streaming() -> Literal["local", "hf"]:
    """
    在 FastAPI startup（async 内）调用：记录模式，并在 local 模式下挂载 logging Handler。
    """
    global _loop_ref

    mode = effective_log_stream_mode()
    try:
        _loop_ref = asyncio.get_running_loop()
    except RuntimeError:
        _loop_ref = None

    # Always try to ensure we have broadcast handlers in local mode.
    # The handler will fallback to synchronous fanout if no running event loop.
    if mode == "local":
        _ensure_broadcast_handler()

    logger.info("WebGIS 日志流模式: %s", mode)
    return mode


def _fanout_line(line: str) -> None:
    # 注意：此函数处于日志广播热路径，except 静默吞没是故意的——
    # 在 log handler 内部再次 logger.debug() 会导致递归。
    # 序号已在 _SeqFormatter 中添加到 line 上，此处直接透传给订阅者。
    for q in list(_subscribers):
        try:
            q.put_nowait(line)
        except asyncio.QueueFull:
            try:
                q.get_nowait()
            except asyncio.QueueEmpty:
                pass
            try:
                q.put_nowait(line)
            except Exception:
                pass  # 热路径：静默防递归
        except Exception:
            pass  # 热路径：静默防递归


def _schedule_fanout(line: str) -> None:
    loop = _loop_ref
    if loop is None or not loop.is_running():
        # No running loop - fallback to direct fanout on current thread
        try:
            _fanout_line(line)
        except Exception:
            pass
        return
    loop.call_soon_threadsafe(_fanout_line, line)


class _LogBroadcastHandler(logging.Handler):
    def emit(self, record: logging.LogRecord) -> None:
        try:
            msg = self.format(record)
            # Prefer scheduling via event loop when available, otherwise fanout synchronously.
            loop = _loop_ref
            if loop is not None and loop.is_running():
                _schedule_fanout(msg)
            else:
                try:
                    _fanout_line(msg)
                except Exception:
                    pass  # 热路径：在 log handler 内部，静默防递归
        except Exception:
            self.handleError(record)


def _ensure_broadcast_handler() -> None:
    global _broadcast_handler, _handler_attached
    if _handler_attached:
        return
    handler = _LogBroadcastHandler()
    # 安全：日志级别由配置控制，避免生产环境泄露敏感数据
    handler.setLevel(getattr(logging, get_settings().log_level.upper(), logging.INFO))
    handler.setFormatter(
        SanitizingFormatter("%(asctime)s - %(name)s - %(levelname)s - %(message)s")
    )
    root = logging.getLogger()
    root.addHandler(handler)
    _broadcast_handler = handler
    _handler_attached = True
    logger.info("已启用本地日志广播（logging → SSE）")
    # Also attach to common server loggers (uvicorn/gunicorn/hypercorn) which may not
    # propagate to root or may run with different logger configurations inside containers.
    common_logger_names = [
        "uvicorn",
        "uvicorn.error",
        "uvicorn.access",
        "gunicorn.error",
        "gunicorn.access",
        "hypercorn.error",
        "hypercorn.access",
    ]
    for name in common_logger_names:
        try:
            lg = logging.getLogger(name)
            if not lg.propagate and not any(isinstance(h, _LogBroadcastHandler) for h in lg.handlers):
                lg.addHandler(handler)
        except Exception:
            logger.debug("附加日志广播 handler 到 %s 失败", name, exc_info=True)

    # Intercept stdout/stderr so that prints and other direct writes are also streamed.
    # Keep originals to avoid disrupting other behavior.
    try:
        global _orig_stdout, _orig_stderr, _stdout_interceptor_attached
        if not globals().get("_stdout_interceptor_attached", False):
            _orig_stdout = sys.stdout
            _orig_stderr = sys.stderr

            class _StdoutInterceptor:
                def __init__(self, orig):
                    self.orig = orig
                    self._buf = ""
                    self._lock = threading.Lock()

                def write(self, s):
                    try:
                        self.orig.write(s)
                    except Exception:
                        pass
                    try:
                        with self._lock:
                            self._buf += str(s or "")
                            lines = []
                            while "\n" in self._buf:
                                line, self._buf = self._buf.split("\n", 1)
                                if line:
                                    lines.append(line)
                        for line in lines:
                            # 跳过已由 _SeqFormatter + logging handler 广播的格式化日志行，防止本地模式 2x~3x 重复推送
                            if _SEQ_LOG_LINE_RE.match(line):
                                continue
                            _schedule_fanout(line)
                    except Exception:
                        pass

                def flush(self):
                    try:
                        self.orig.flush()
                    except Exception:
                        pass

                def isatty(self):
                    try:
                        return self.orig.isatty()
                    except Exception:
                        return False

                def __getattr__(self, name):
                    return getattr(self.orig, name)

            sys.stdout = _StdoutInterceptor(_orig_stdout)
            sys.stderr = _StdoutInterceptor(_orig_stderr)
            _stdout_interceptor_attached = True
            logger.info("已拦截 stdout/stderr，用于日志流广播（container friendly）")
    except Exception:
        logger.exception("初始化 stdout/stderr 拦截失败")


async def _register_subscriber() -> asyncio.Queue[str]:
    q: asyncio.Queue[str] = asyncio.Queue(maxsize=SUBSCRIBER_QUEUE_MAX)
    with _subscriber_thread_lock:
        _subscribers.add(q)
    return q


async def _unregister_subscriber(q: asyncio.Queue[str]) -> None:
    with _subscriber_thread_lock:
        _subscribers.discard(q)


@router.get("/logs/config")
async def logs_stream_config():
    """供前端展示当前日志来源（本进程 / Space 代理）。"""
    mode = effective_log_stream_mode()
    return {
        "source": mode,
        "hf": mode == "hf",
        "local": mode == "local",
    }


@router.get("/logs/stream")
async def stream_logs(
    request: Request,
    type: str = "run",  # 接收前端传来的 type 参数 (run/build)
):
    # 此端点代理 Hugging Face Space 运行日志，HF LOG Token 已在服务端配置，
    # 无需前端额外鉴权（EventSource 也不支持自定义 Authorization 头）。
    mode = effective_log_stream_mode()

    # 1. 本地开发模式：直接广播本进程日志，不区分 run/build
    if mode == "local":
        return StreamingResponse(
            _local_log_generator(request),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "X-Accel-Buffering": "no",
            },
        )

    # 2. 线上模式：检查 Token
    token = _LOG_token()
    if not token:
        raise HTTPException(status_code=503, detail="未配置 LOG Token")

    # 根据前端选择动态切换 HF Endpoint[cite: 4]
    target_url = _hf_build_logs_url() if type == "build" else _hf_run_logs_url()

    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "text/event-stream",
    }

    async def hf_generator():
        try:
            async with httpx.AsyncClient(timeout=None, follow_redirects=True) as client:
                async with client.stream("GET", target_url, headers=headers) as response:
                    if response.status_code == 401:
                        yield "data: [error] Token 校验失败，请检查 Secret 是否为 hf_ 开头\n\n"
                        return

                    async for line in response.aiter_lines():
                        if await request.is_disconnected():
                            break
                        if not line:
                            continue
                        # SSE 帧行带 `data: ` 前缀（HF 日志 API 帧格式），先剥离再尝试 JSON 解析，
                        # 否则 json.loads 必失败、原样透传 → 前端拿到 `data: {json}` 字符串无法解析
                        payload = line
                        if payload.startswith("data:"):
                            payload = payload[5:].lstrip()
                        # 尝试解析 JSON 并转换顶层 timestamp 为本地时间（Docker 时区）
                        # 注意：仅处理顶层字段，嵌套 timestamp 不转换（当前 HF 日志格式为扁平结构）
                        try:
                            obj = json.loads(payload)
                            if "timestamp" in obj:
                                obj["timestamp"] = _convert_utc_to_local(obj["timestamp"])
                            payload = json.dumps(obj, ensure_ascii=False)
                        except json.JSONDecodeError:
                            pass  # 非 JSON 行保持原样
                        yield f"data: {_sse_escape_data(payload)}\n\n"
        except Exception as e:
            yield f"data: [proxy error] {str(e)}\n\n"

    return StreamingResponse(
        hf_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no", # 禁用代理缓存，确保日志实时
        }
    )


def _convert_utc_to_local(ts_str: str) -> str:
    """将 ISO UTC 时间戳转为本地时间（Docker 容器时区）"""
    try:
        dt = datetime.fromisoformat(ts_str.replace("Z", "+00:00"))
        local = dt.astimezone()  # 无参数 = 系统本地时区（Docker 设置为 Asia/Shanghai）
        return local.isoformat()
    except Exception:
        return ts_str


async def _local_log_generator(request: Request):
    q = await _register_subscriber()
    try:
        yield "data: [monitor] source=local (本进程 logging)\n\n"
        while True:
            if await request.is_disconnected():
                break
            try:
                line = await asyncio.wait_for(q.get(), timeout=15.0)
                yield f"data: {_sse_escape_data(line)}\n\n"
            except asyncio.TimeoutError:
                yield ": keep-alive\n\n"
    finally:
        await _unregister_subscriber(q)
