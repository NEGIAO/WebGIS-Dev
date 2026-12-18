"""HF Webhook 接收与告警辅助函数单元测试（不依赖完整 app 启动）。"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from starlette.datastructures import Headers

from api.webhook import (
    FAILURE_STAGES,
    _configured_space_id,
    _event_summary,
    _extract_stage,
    _provided_secret,
    _watch_space_id,
    _webhook_secret,
    _SPACE_ID_RE,
    shutdown_webhook_watches,
)


class _FakeReq:
    def __init__(self, headers):
        self.headers = Headers(headers)


def test_webhook_secret_type():
    assert isinstance(_webhook_secret(), str)


def test_provided_secret_from_headers_and_bearer():
    assert _provided_secret(_FakeReq({"x-webhook-secret": "abc"})) == "abc"
    assert _provided_secret(_FakeReq({"x-huggingface-secret": "abc"})) == "abc"
    assert _provided_secret(_FakeReq({"authorization": "Bearer abc"})) == "abc"
    assert _provided_secret(_FakeReq({})) == ""


def test_non_ascii_secret_mismatch_returns_401_not_500():
    """compare_digest 对非 ASCII str 会抛 TypeError；编码为 bytes 后应稳定返回 401。"""
    import asyncio
    from unittest import mock
    from api import webhook

    class _Req:
        # HTTP 头在 Starlette 中按 latin-1 解析；用 é/ü 等非 ASCII 拉丁字符模拟非 ASCII 投递头
        headers = Headers({"x-webhook-secret": "clé-erronée"})

        class url:  # noqa: N801 - 镜像 Starlette URL 的 .path 属性
            path = "/api/webhook"

    with mock.patch.object(webhook, "_webhook_secret", return_value="clé-correcte"):
        response = asyncio.run(webhook.webhook_receive(_Req()))

    assert response.status_code == 401


def test_event_summary_hf_repo_shape():
    summary = _event_summary(
        {
            "event": {
                "action": "update",
                "scope": "repo",
                "repo": {"type": "space", "name": "NEGIAO/WebGIS"},
            }
        }
    )
    assert "action=update" in summary
    assert "NEGIAO/WebGIS" in summary


def test_watch_space_id_ignores_payload_repo():
    """监视目标只读配置，不信任 payload 中的 repo 名。"""
    payload = {
        "event": {
            "action": "update",
            "repo": {"type": "space", "name": "Someone/OtherSpace"},
        }
    }
    assert _watch_space_id(payload) == _configured_space_id()
    assert _watch_space_id(None) == _configured_space_id()
    assert "/" in _watch_space_id(None)
    assert _SPACE_ID_RE.match(_watch_space_id(None))


def test_space_id_regex_rejects_injection():
    assert not _SPACE_ID_RE.match('"><img src=x onerror=alert(1)>')
    assert not _SPACE_ID_RE.match("foo/bar/../etc")
    assert _SPACE_ID_RE.match("NEGIAO/WebGIS")


def test_extract_stage_and_failure_set():
    assert _extract_stage({"runtime": {"stage": "BUILD_ERROR"}}) == "BUILD_ERROR"
    assert _extract_stage({"stage": "RUNNING"}) == "RUNNING"
    assert _extract_stage({}) == ""
    assert "BUILD_ERROR" in FAILURE_STAGES
    assert "RUNTIME_ERROR" in FAILURE_STAGES
    assert "RUNNING" not in FAILURE_STAGES


async def _shutdown_webhook_watches_noop_when_idle():
    """关闭钩子在无任务时应安全返回（协程本体）。

    V3.7.25 T14 修复：本函数原名 `test_...` 且为 `async def`，pytest 会把它当用例收集，
    而仓库未启用 pytest-asyncio（`backend/pyproject.toml` 无 `[tool.pytest.ini_options]`
    asyncio_mode 配置），于是报 `async def functions are not natively supported`，
    是全量后端测试里唯一的失败项。改为「非 test 前缀的协程 + 同步包装用例」后，
    不依赖任何异步插件即可在任意环境稳定通过。
    """
    await shutdown_webhook_watches()


def test_shutdown_webhook_watches_noop_when_idle():
    """关闭钩子在无任务时应安全返回（同步包装，asyncio.run 驱动协程）。"""
    import asyncio

    asyncio.run(_shutdown_webhook_watches_noop_when_idle())


if __name__ == "__main__":
    import asyncio

    test_webhook_secret_type()
    test_provided_secret_from_headers_and_bearer()
    test_event_summary_hf_repo_shape()
    test_watch_space_id_ignores_payload_repo()
    test_space_id_regex_rejects_injection()
    test_extract_stage_and_failure_set()
    asyncio.run(_shutdown_webhook_watches_noop_when_idle())
    print("webhook unit checks OK")
