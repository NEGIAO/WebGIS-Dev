"""个人 Key 代理端点 SSRF 护栏与 Agent 调用日志端点归因回归。

修复前：/api/agent/chat/proxy 与 /api/agent/chat/proxy/stream 直接使用
payload.base_url 向任意地址 POST；_record_agent_call_safe 恒写死
/api/agent/chat/completions，六个通道的调用日志端点无法区分。
"""

import asyncio
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import pytest
from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from api.agent_chat import routes, upstream
from api.agent_chat import utils as agent_utils
from api.agent_chat.schemas import AgentChatProxyRequest


def _payload(base_url: str) -> AgentChatProxyRequest:
    return AgentChatProxyRequest(
        message="hi",
        api_key="sk-personal-test",
        base_url=base_url,
        model="demo-model",
        location_context="Shanghai",
    )


_SESSION = {"username": "guest_abc", "role": "guest", "guest_uid": "guest_abc"}


def _fake_request() -> SimpleNamespace:
    return SimpleNamespace(
        headers={},
        client=SimpleNamespace(host="127.0.0.1"),
        url=SimpleNamespace(path="/api/agent/chat/proxy"),
    )


@pytest.mark.parametrize(
    "base_url",
    [
        "http://127.0.0.1:8080/v1",
        "https://10.0.0.8/v1",
        "https://169.254.169.254/latest/meta-data",
        "https://192.168.1.10/v1",
        "https://[::1]/v1",
    ],
)
def test_proxy_endpoints_reject_loopback_and_private_base_urls(base_url):
    with pytest.raises(HTTPException) as exc:
        asyncio.run(routes.agent_chat_proxy(_payload(base_url), _fake_request(), _SESSION))
    assert exc.value.status_code == 400

    with pytest.raises(HTTPException) as exc_stream:
        asyncio.run(routes.agent_chat_proxy_stream(_payload(base_url), _fake_request(), _SESSION))
    assert exc_stream.value.status_code == 400


def test_proxy_endpoints_allow_public_host_when_platform_allowlist_is_set():
    """个人 Key 接任意公网服务商：平台 override 白名单不应误伤该通道。

    直接断言两个 handler 调用的校验入口：个人 Key 通道传 enforce_host_allowlist=False，
    平台 override 通道保持默认 True；不必真正进入上游出站。
    """
    import inspect

    src = inspect.getsource(routes.agent_chat_proxy) + inspect.getsource(routes.agent_chat_proxy_stream)
    assert src.count("enforce_host_allowlist=False") == 2

    with mock.patch.object(agent_utils, "AGENT_ALLOWED_BASE_URL_HOSTS", ["platform-llm.example.com"]), \
         mock.patch.object(agent_utils, "resolve_host_has_private_ip", return_value=(False, "公网")):
        # 个人 Key 通道：非白名单公网主机应通过 URL 校验（不 400）
        assert agent_utils._validate_override_base_url(
            "https://personal-llm.example.com/v1", has_override_key=True, enforce_host_allowlist=False
        )
        # 平台 override 通道：同一主机仍被白名单拒绝
        with pytest.raises(HTTPException) as exc:
            agent_utils._validate_override_base_url(
                "https://personal-llm.example.com/v1", has_override_key=True
            )
        assert exc.value.status_code == 400


def test_proxy_endpoints_reject_domain_resolving_to_private_ip():
    with mock.patch.object(
        agent_utils, "resolve_host_has_private_ip", return_value=(True, "解析后判定")
    ) as dns_mock:
        with pytest.raises(HTTPException) as exc:
            asyncio.run(
                routes.agent_chat_proxy(
                    _payload("https://evil.example.com/v1"), _fake_request(), _SESSION
                )
            )
        assert exc.value.status_code == 400
        assert "内网" in exc.value.detail
        dns_mock.assert_called_once_with("evil.example.com")

        with pytest.raises(HTTPException) as exc_stream:
            asyncio.run(
                routes.agent_chat_proxy_stream(
                    _payload("https://evil.example.com/v1"), _fake_request(), _SESSION
                )
            )
        assert exc_stream.value.status_code == 400


def test_proxy_endpoint_accepts_public_domain(monkeypatch):
    monkeypatch.setattr(
        agent_utils, "resolve_host_has_private_ip", lambda host: (False, "解析后判定")
    )
    upstream_mock = mock.AsyncMock(
        return_value={"choices": [{"message": {"role": "assistant", "content": "pong"}}]}
    )
    record_mock = mock.AsyncMock()
    monkeypatch.setattr(routes, "_call_upstream_chat", upstream_mock)
    monkeypatch.setattr(routes, "_record_agent_call_safe", record_mock)

    result = asyncio.run(
        routes.agent_chat_proxy(_payload("https://api.example.com/v1/"), _fake_request(), _SESSION)
    )

    assert result["status"] == "success"
    assert result["data"]["reply"] == "pong"
    call_kwargs = upstream_mock.call_args.kwargs
    assert call_kwargs["base_url"] == "https://api.example.com/v1"
    assert record_mock.await_args.kwargs["endpoint"] == "/api/agent/chat/proxy"


def test_record_agent_call_safe_forwards_endpoint(monkeypatch):
    recorded = {}

    async def _fake_record(**kwargs):
        recorded.update(kwargs)

    monkeypatch.setattr(upstream, "record_api_call", _fake_record)
    asyncio.run(
        upstream._record_agent_call_safe(
            username="alice",
            role="registered",
            status_code=200,
            elapsed_ms=12.5,
            request_params="{}",
            endpoint="/api/agent/chat/default-proxy/stream",
        )
    )
    assert recorded["endpoint"] == "/api/agent/chat/default-proxy/stream"
    assert recorded["username"] == "alice"
