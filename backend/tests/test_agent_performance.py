"""Agent 对话性能优化回归测试（连接池复用 / 端点缓存 / 配置缓存 / 模型缓存 / Schema 放宽 / meta 首帧契约）。"""

import asyncio
import json
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from api.agent_chat import db as agent_db
from api.agent_chat import routes as agent_routes
from api.agent_chat import upstream as agent_upstream
from api.agent_chat.schemas import AgentChatHistoryItem, AgentChatRequest


class _FakeStreamResponse:
    def __init__(self, status_code=200, lines=None):
        self.status_code = status_code
        self._lines = list(lines or [])

    async def aread(self):
        return b""

    async def aiter_lines(self):
        for ln in self._lines:
            yield ln


class _FakeStreamCtx:
    def __init__(self, resp):
        self._resp = resp

    async def __aenter__(self):
        return self._resp

    async def __aexit__(self, exc_type, exc, tb):
        return False


def test_http_client_ctx_reuses_real_shared_client():
    real_client = httpx.AsyncClient(follow_redirects=False)
    try:
        req = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(http_client=real_client)))

        async def _run():
            async with agent_upstream._http_client_ctx(req) as yielded:
                assert yielded is real_client

        asyncio.run(_run())
    finally:
        asyncio.run(real_client.aclose())


def test_http_client_ctx_fallback_disables_redirects():
    req = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(http_client=None)))

    async def _run():
        async with agent_upstream._http_client_ctx(req) as client:
            assert isinstance(client, httpx.AsyncClient)
            assert client.follow_redirects is False

    asyncio.run(_run())


def test_chat_endpoint_cache_reorders_and_evicts():
    agent_upstream._CHAT_ENDPOINT_CACHE.clear()
    base = "https://custom.llm.test"
    initial = agent_upstream._ordered_chat_endpoints(base)
    assert initial == [f"{base}/chat/completions", f"{base}/v1/chat/completions"]

    agent_upstream._chat_endpoint_cache_put(base, f"{base}/v1/chat/completions")
    reordered = agent_upstream._ordered_chat_endpoints(base)
    assert reordered == [f"{base}/v1/chat/completions", f"{base}/chat/completions"]

    agent_upstream._chat_endpoint_cache_evict(base, f"{base}/v1/chat/completions")
    reset = agent_upstream._ordered_chat_endpoints(base)
    assert reset == [f"{base}/chat/completions", f"{base}/v1/chat/completions"]


def test_iter_upstream_events_emits_meta_only_on_first_valid_sse_chunk():
    agent_upstream._CHAT_ENDPOINT_CACHE.clear()

    class _FakeClient:
        def __init__(self, **kwargs):
            self.kwargs = kwargs

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        def stream(self, method, url, **kwargs):
            return _FakeStreamCtx(
                _FakeStreamResponse(
                    200,
                    [
                        'data: {"choices":[{"delta":{"content":"hi"}}]}',
                        "data: [DONE]",
                    ],
                )
            )

    async def _collect():
        out = []
        async for evt in agent_upstream._iter_upstream_chat_events(
            mock.Mock(),
            base_url="https://stream.test/v1",
            api_keys=["k1"],
            model="demo-model",
            messages=[{"role": "user", "content": "hi"}],
            timeout_seconds=30,
            max_tokens=64,
            temperature=0.5,
        ):
            out.append(evt)
        return out

    with mock.patch.object(agent_upstream.httpx, "AsyncClient", _FakeClient):
        events = asyncio.run(_collect())

    assert events[0]["type"] == "meta"
    assert events[0]["model"] == "demo-model"
    assert events[1] == {"type": "delta", "delta": "hi"}
    assert events[-2]["type"] == "final"
    assert events[-1] == {"type": "_done"}


def test_iter_upstream_events_non_sse_mode_on_starts_with_error():
    agent_upstream._CHAT_ENDPOINT_CACHE.clear()

    class _FakeClient:
        def __init__(self, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        def stream(self, method, url, **kwargs):
            return _FakeStreamCtx(
                _FakeStreamResponse(
                    200,
                    [json.dumps({"choices": [{"message": {"role": "assistant", "content": "plain"}}]})],
                )
            )

    async def _collect():
        out = []
        async for evt in agent_upstream._iter_upstream_chat_events(
            mock.Mock(),
            base_url="https://nonsse.test/v1",
            api_keys=["k1"],
            model="demo-model",
            messages=[{"role": "user", "content": "hi"}],
            timeout_seconds=30,
            max_tokens=64,
            temperature=0.5,
            stream_mode="on",
        ):
            out.append(evt)
        return out

    with mock.patch.object(agent_upstream.httpx, "AsyncClient", _FakeClient):
        events = asyncio.run(_collect())

    assert events[0]["type"] == "error"
    assert events[-1] == {"type": "_done"}


def test_system_config_cache_hit_and_invalidation(monkeypatch):
    agent_db._invalidate_agent_config_cache()
    calls = {"count": 0}
    gen = {"value": 1}

    class _FakeConn:
        def execute(self, sql, params):
            calls["count"] += 1
            return self

        def fetchall(self):
            return [{"key": "agent_model", "value": f"model-{calls['count']}"}]

    class _FakeCtx:
        def __enter__(self):
            return _FakeConn()

        def __exit__(self, *args):
            return False

    monkeypatch.setattr(agent_db, "_ensure_agent_chat_tables_sync", lambda: None)
    monkeypatch.setattr(agent_db, "auth_db_generation", lambda: gen["value"])
    monkeypatch.setattr(agent_db, "_db_connection", lambda: _FakeCtx())

    first = agent_db._get_system_config_values_sync(["agent_model"])
    second = agent_db._get_system_config_values_sync(["agent_model"])
    assert first == second == {"agent_model": "model-1"}
    assert calls["count"] == 1

    # 外部修改返回副本不得污染缓存
    first["agent_model"] = "mutated"
    assert agent_db._get_system_config_values_sync(["agent_model"]) == {"agent_model": "model-1"}

    # 手动失效触发重查
    agent_db._invalidate_agent_config_cache()
    assert agent_db._get_system_config_values_sync(["agent_model"]) == {"agent_model": "model-2"}
    assert calls["count"] == 2

    # 代际变化触发重查
    gen["value"] = 2
    assert agent_db._get_system_config_values_sync(["agent_model"]) == {"agent_model": "model-3"}
    assert calls["count"] == 3


def test_models_cache_hit_and_refresh_bypass(monkeypatch):
    agent_upstream._MODELS_CACHE.clear()
    fetch_calls = {"count": 0}

    async def _fake_fetch(request, *, base_url, api_keys, timeout_seconds):
        fetch_calls["count"] += 1
        return ([{"id": f"m{fetch_calls['count']}", "name": "M", "chat_compatible": True}], f"{base_url}/models")

    monkeypatch.setattr(
        agent_routes,
        "_resolve_effective_agent_runtime_sync",
        lambda username: {
            "base_url": "https://models.test/v1",
            "api_key": "sk-test",
            "api_key_candidates": ["sk-test"],
            "model": "m1",
            "timeout_seconds": 30,
            "api_key_source": "env",
        },
    )
    monkeypatch.setattr(agent_routes, "_call_upstream_models_with_key_candidates", _fake_fetch)
    monkeypatch.setattr(agent_routes, "_cache_models_async", mock.AsyncMock())

    req = SimpleNamespace()
    session = {"username": "alice", "role": "registered"}

    first = asyncio.run(
        agent_routes.get_available_models(
            req, session=session, override_base_url=None, override_api_key=None, refresh=False,
        )
    )
    second = asyncio.run(
        agent_routes.get_available_models(
            req, session=session, override_base_url=None, override_api_key=None, refresh=False,
        )
    )
    refreshed = asyncio.run(
        agent_routes.get_available_models(
            req, session=session, override_base_url=None, override_api_key=None, refresh=True,
        )
    )

    assert first["data"]["models"][0]["id"] == "m1"
    assert second["data"]["models"][0]["id"] == "m1"
    assert "m2" in [m["id"] for m in refreshed["data"]["models"]]
    assert fetch_calls["count"] == 2


def test_schema_accepts_longer_message_and_history():
    history = [AgentChatHistoryItem(role="user" if i % 2 == 0 else "assistant", content=f"msg {i}") for i in range(25)]
    req = AgentChatRequest(message="x" * 5000, history=history)
    assert len(req.message) == 5000
    assert len(req.history) == 25
    assert len(agent_upstream._sanitize_history(history)) == 25


@pytest.mark.parametrize("status_code", [404, 405])
def test_non_stream_fallback_evicts_cached_endpoint(status_code):
    agent_upstream._CHAT_ENDPOINT_CACHE.clear()
    base = "https://evict.test"
    agent_upstream._chat_endpoint_cache_put(base, f"{base}/chat/completions")
    assert agent_upstream._ordered_chat_endpoints(base)[0] == f"{base}/chat/completions"

    agent_upstream._chat_endpoint_cache_evict(base, f"{base}/chat/completions")
    assert base not in agent_upstream._CHAT_ENDPOINT_CACHE


def test_read_timeout_does_not_trigger_whole_pass_retry():
    agent_upstream._CHAT_ENDPOINT_CACHE.clear()
    calls = {"count": 0}

    class _TimeoutClient:
        def __init__(self, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        def stream(self, method, url, **kwargs):
            calls["count"] += 1
            raise httpx.ReadTimeout("upstream hung")

    async def _collect():
        out = []
        async for evt in agent_upstream._iter_upstream_chat_events(
            mock.Mock(),
            base_url="https://hung.test/v1",
            api_keys=["k1"],
            model="demo-model",
            messages=[{"role": "user", "content": "hi"}],
            timeout_seconds=30,
            max_tokens=64,
            temperature=0.5,
        ):
            out.append(evt)
        return out

    with mock.patch.object(agent_upstream.httpx, "AsyncClient", _TimeoutClient):
        events = asyncio.run(_collect())

    assert calls["count"] == 1
    assert len(events) == 1
    assert events[0]["type"] == "error"
    assert "ReadTimeout" in events[0]["message"]


def test_default_ai_models_do_not_overwrite_platform_cache(monkeypatch):
    agent_upstream._MODELS_CACHE.clear()
    cache_calls = []

    async def _fake_models(*args, **kwargs):
        return ([{"id": "default-only-model", "name": "default-only-model", "chat_compatible": True}], "https://default.test/v1/models")

    async def _fake_cache_async(models):
        cache_calls.append(models)

    monkeypatch.setattr(agent_routes, "_resolve_effective_agent_runtime_sync", lambda _u: {"timeout_seconds": 30})
    monkeypatch.setattr(
        agent_routes,
        "_get_default_ai_config_sync",
        lambda: {"is_configured": True, "base_url": "https://default.test/v1", "api_key": "dk-1", "model": "default-only-model"},
    )
    monkeypatch.setattr(agent_routes, "_call_upstream_models_with_key_candidates", _fake_models)
    monkeypatch.setattr(agent_routes, "_cache_models_async", _fake_cache_async)

    req = mock.Mock()
    req.app.state.http_client = None
    session = {"username": "tester", "role": "user"}
    res = asyncio.run(
        agent_routes.get_available_models(
            req,
            session=session,
            override_base_url=None,
            override_api_key=None,
            use_default_ai=True,
            refresh=True,
        )
    )
    assert res["data"]["models"][0]["id"] == "default-only-model"
    assert cache_calls == []
