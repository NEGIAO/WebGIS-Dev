"""
Agent 流式改造单测（V3.7.7 批次 E）：delta 提取、tool_calls 流式拼装、SSE 事件帧、IP 定位缓存。
V3.7.8 增补：候选锁定外层 break、传输异常整轮重试（mock httpx.AsyncClient）。
"""

import asyncio
import json
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from api.agent_chat.upstream import (  # noqa: E402
    _assemble_stream_tool_calls,
    _build_zero_output_message,
    _ip_location_cache_get,
    _ip_location_cache_put,
    _merge_stream_tool_calls,
    _one_shot_has_output,
    _one_shot_payload_to_events,
    _parse_non_sse_payload,
    _sanitize_extra_body,
    _sanitize_temperature,
    _sse_event,
    _stream_extract_delta,
    _stream_extract_reasoning,
    _stream_has_reasoning,
    normalize_stream_mode,
)


class StreamExtractDeltaTests(unittest.TestCase):
    def test_normal_delta(self):
        chunk = {"choices": [{"delta": {"content": "你好"}}]}
        self.assertEqual(_stream_extract_delta(chunk), "你好")

    def test_missing_content_returns_empty(self):
        self.assertEqual(_stream_extract_delta({"choices": [{"delta": {}}]}), "")
        self.assertEqual(_stream_extract_delta({"choices": []}), "")
        self.assertEqual(_stream_extract_delta({}), "")
        self.assertEqual(_stream_extract_delta({"choices": [{"delta": None}]}), "")

    def test_malformed_structure_returns_empty(self):
        self.assertEqual(_stream_extract_delta({"choices": [{"delta": "not-a-dict"}]}), "")
        self.assertEqual(_stream_extract_delta(None), "")


class StreamToolCallAssemblyTests(unittest.TestCase):
    def test_multi_chunk_arguments_concatenated(self):
        acc: dict = {}
        _merge_stream_tool_calls(acc, [
            {"index": 0, "id": "call_1", "function": {"name": "flyTo", "arguments": '{"lon":'}}
        ])
        _merge_stream_tool_calls(acc, [
            {"index": 0, "function": {"arguments": " 121.5}"}}
        ])
        assembled = _assemble_stream_tool_calls(acc)
        self.assertEqual(len(assembled), 1)
        self.assertEqual(assembled[0]["id"], "call_1")
        self.assertEqual(assembled[0]["function"]["name"], "flyTo")
        self.assertEqual(assembled[0]["function"]["arguments"], '{"lon": 121.5}')

    def test_multiple_indexes_ordered(self):
        acc: dict = {}
        _merge_stream_tool_calls(acc, [{"index": 2, "id": "c", "function": {"name": "c"}}])
        _merge_stream_tool_calls(acc, [{"index": 0, "id": "a", "function": {"name": "a"}}])
        assembled = _assemble_stream_tool_calls(acc)
        self.assertEqual([t["function"]["name"] for t in assembled], ["a", "c"])

    def test_empty_and_garbage_ignored(self):
        acc: dict = {}
        _merge_stream_tool_calls(acc, [])
        _merge_stream_tool_calls(acc, ["garbage", None, {}])
        self.assertEqual(_assemble_stream_tool_calls(acc), [])


class SseEventTests(unittest.TestCase):
    def test_event_format(self):
        evt = _sse_event({"type": "delta", "delta": "中文"})
        self.assertTrue(evt.startswith("data: "))
        self.assertTrue(evt.endswith("\n\n"))
        self.assertIn("中文", evt)  # ensure_ascii=False 保留中文

    def test_roundtrip(self):
        import json
        payload = {"type": "final", "reply": "ok"}
        parsed = json.loads(_sse_event(payload)[6:-2])
        self.assertEqual(parsed, payload)


class StreamFinalDataShapeTests(unittest.TestCase):
    """final.rawData 形状契约：与非流式 data 逐字段一致（V3.7.8 回归）。"""

    def _extract(self, content_text, tool_acc=None, model="m1", usage=None):
        from api.agent_chat import upstream
        message: dict = {"role": "assistant", "content": content_text}
        if tool_acc:
            message["tool_calls"] = upstream._assemble_stream_tool_calls(tool_acc)
        return upstream._extract_reply_and_tools(
            {"choices": [{"message": message}], "model": model, "usage": usage}
        )

    def _build(self, content_text, tool_acc, model="m1", usage=None):
        from api.agent_chat import upstream
        with mock.patch.object(upstream, "_extract_reply_and_tools",
                               wraps=upstream._extract_reply_and_tools):
            return upstream, upstream._extract_reply_and_tools(
                {
                    "choices": [
                        {
                            "message": {
                                "role": "assistant",
                                "content": content_text,
                                **({"tool_calls": upstream._assemble_stream_tool_calls(tool_acc)} if tool_acc else {}),
                            }
                        }
                    ],
                    "model": model,
                    "usage": usage,
                }
            )

    def test_text_protocol_block_omits_native_tool_calls(self):
        # 文本协议（```tool_call 块）+ 无原生调用 → raw_data 不得携带空 tool_calls 数组
        nl = chr(10)
        content = "```tool_call" + nl + '{"name": "set_map_view", "arguments": {"view": "cesium"}}' + nl + "```"
        reply, tool_calls = self._extract(content)
        self.assertIn("set_map_view", reply)
        self.assertIsNone(tool_calls)  # 无原生调用 → None（前端降级文本解析可命中）

    def test_native_tool_calls_normalized(self):
        from api.agent_chat.upstream import _merge_stream_tool_calls
        acc = {}
        _merge_stream_tool_calls(acc, [
            {"index": 0, "id": "c1", "function": {"name": "set_map_view", "arguments": '{"view": "cesium"}'}}
        ])
        reply, tool_calls = self._extract("", tool_acc=acc)
        self.assertEqual(len(tool_calls), 1)
        self.assertEqual(tool_calls[0]["function"]["name"], "set_map_view")


class IpLocationCacheTests(unittest.TestCase):
    def setUp(self):
        from api.agent_chat import upstream
        upstream._IP_LOCATION_CACHE.clear()
        self.upstream = upstream

    def test_put_get_roundtrip(self):
        self.upstream._ip_location_cache_put("1.2.3.4", "来源=IP定位", now=100.0)
        hit = self.upstream._ip_location_cache_get("1.2.3.4", now=150.0)
        self.assertEqual(hit, (True, "来源=IP定位"))

    def test_fail_result_short_ttl(self):
        self.upstream._ip_location_cache_put("1.2.3.4", None, now=100.0)
        # 60s 内命中（None）
        hit = self.upstream._ip_location_cache_get("1.2.3.4", now=130.0)
        self.assertEqual(hit, (False, None))
        # 61s 后过期
        expired = self.upstream._ip_location_cache_get("1.2.3.4", now=161.0)
        self.assertIsNone(expired)

    def test_success_result_long_ttl(self):
        self.upstream._ip_location_cache_put("1.2.3.4", "ok", now=100.0)
        self.assertIsNotNone(self.upstream._ip_location_cache_get("1.2.3.4", now=100.0 + 599))
        self.assertIsNone(self.upstream._ip_location_cache_get("1.2.3.4", now=100.0 + 601))


class _FakeResponse:
    """mock 上游流式响应：status_code / aread / aiter_lines 三件套。"""

    def __init__(self, status_code=200, lines=None):
        self.status_code = status_code
        self._lines = lines or []

    async def aread(self):
        return b'{"error":"upstream broken"}'

    async def aiter_lines(self):
        for ln in self._lines:
            yield ln


class _FakeStreamCtx:
    def __init__(self, response):
        self._response = response

    async def __aenter__(self):
        return self._response

    async def __aexit__(self, exc_type, exc, tb):
        return False


class _FakeAsyncClient:
    """按 plan 顺序返回响应或抛出异常；记录每次 stream() 的 URL。"""

    calls = []
    payloads = []
    plan = []

    def __init__(self, **kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    def stream(self, method, url, **kwargs):
        _FakeAsyncClient.calls.append(url)
        _FakeAsyncClient.payloads.append(kwargs.get("json"))
        entry = _FakeAsyncClient.plan.pop(0) if _FakeAsyncClient.plan else _FakeResponse()
        if isinstance(entry, Exception):
            raise entry
        return _FakeStreamCtx(entry)


SUCCESS_LINES = [
    'data: {"choices":[{"delta":{"content":"hello"}}]}',
    'data: {"choices":[{"delta":{"content":" world"}}]}',
    "data: [DONE]",
]


class StreamRotationRegressionTests(unittest.TestCase):
    """V3.7.8：候选锁定后终止外层轮换；传输异常整轮重试一次。"""

    def _run(self, plan, candidates):
        from api.agent_chat import upstream

        _FakeAsyncClient.calls = []
        _FakeAsyncClient.plan = list(plan)

        async def _collect():
            events = []
            gen = upstream._stream_upstream_chat_events(
                mock.Mock(),
                base_url="https://upstream.test/v1",
                api_keys=list(candidates),
                model="m1",
                messages=[{"role": "user", "content": "hi"}],
                timeout_seconds=30,
                max_tokens=64,
                temperature=0.2,
            )
            async for evt in gen:
                events.append(evt)
            return events

        with mock.patch.object(upstream.httpx, "AsyncClient", _FakeAsyncClient):
            events = asyncio.run(_collect())
        return events, list(_FakeAsyncClient.calls)

    def _parsed(self, events):
        out = []
        for e in events:
            if not e.startswith("data: "):
                continue
            body = e[6:].strip()
            out.append("[DONE]" if body == "[DONE]" else json.loads(body))
        return out

    def test_lock_stops_rotation_after_first_success(self):
        events, calls = self._run([_FakeResponse(lines=SUCCESS_LINES)], candidates=("k1", "k2"))
        # P1 回归：首候选成功后不得再请求第二候选
        self.assertEqual(len(calls), 1)
        parsed = self._parsed(events)
        deltas = [p["delta"] for p in parsed if isinstance(p, dict) and p.get("type") == "delta"]
        self.assertEqual(deltas, ["hello", " world"])  # 内容不得成倍重复
        types = [p if p == "[DONE]" else p.get("type") for p in parsed]
        self.assertIn("final", types)
        self.assertEqual(types[-1], "[DONE]")

    def test_transport_error_retries_whole_pass_then_succeeds(self):
        import httpx

        events, calls = self._run(
            [httpx.ConnectError("boom"), _FakeResponse(lines=SUCCESS_LINES)], candidates=("k1",)
        )
        # 单候选传输异常 → 整轮重试一次：共 2 次调用，最终成功
        self.assertEqual(len(calls), 2)
        parsed = self._parsed(events)
        types = [p if p == "[DONE]" else p.get("type") for p in parsed]
        self.assertIn("final", types)
        self.assertEqual(types[-1], "[DONE]")

    def test_http_failure_does_not_transport_retry(self):
        events, calls = self._run([_FakeResponse(status_code=500)], candidates=("k1",))
        # HTTP 确定性失败不整轮重试：仅 1 次调用，以 error 事件收束
        self.assertEqual(len(calls), 1)
        parsed = self._parsed(events)

    def test_zero_output_clean_done_rotates_to_next_candidate(self):
        """干净 [DONE] 零输出必须轮换下一候选（不得被 stream_done 锁定）。"""
        empty_done = [
            'data: {"choices":[{"delta":{"role":"assistant"},"finish_reason":null}]}',
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
            "data: [DONE]",
        ]
        events, calls = self._run(
            [_FakeResponse(lines=empty_done), _FakeResponse(lines=SUCCESS_LINES)],
            candidates=("k1", "k2"),
        )
        self.assertEqual(len(calls), 2)
        parsed = self._parsed(events)
        deltas = [p["delta"] for p in parsed if isinstance(p, dict) and p.get("type") == "delta"]
        self.assertEqual(deltas, ["hello", " world"])
        types = [p if p == "[DONE]" else p.get("type") for p in parsed]
        self.assertIn("final", types)
        self.assertEqual(types[-1], "[DONE]")

    def test_all_candidates_zero_output_still_reports_error(self):
        empty_done = [
            'data: {"choices":[{"delta":{"role":"assistant"},"finish_reason":null}]}',
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
            "data: [DONE]",
        ]
        events, calls = self._run(
            [_FakeResponse(lines=empty_done), _FakeResponse(lines=empty_done)],
            candidates=("k1", "k2"),
        )
        self.assertEqual(len(calls), 2)
        parsed = self._parsed(events)
        types = [p if p == "[DONE]" else p.get("type") for p in parsed]
        self.assertIn("error", types)
        self.assertNotIn("final", types)
        self.assertNotIn("[DONE]", types)
        types = [p.get("type") for p in parsed if isinstance(p, dict)]
        self.assertIn("error", types)
        self.assertNotIn("final", types)


class ReasoningModelDefenseTests(unittest.TestCase):
    """V3.7.8：思考型模型零正文防线——reasoning 检测 / temperature clamp / 精确 error 文案。"""

    def test_stream_has_reasoning_detection(self):
        self.assertTrue(_stream_has_reasoning(
            {"choices": [{"delta": {"reasoning_content": "让我想想"}}]}
        ))
        self.assertFalse(_stream_has_reasoning(
            {"choices": [{"delta": {"reasoning_content": ""}}]}
        ))
        self.assertFalse(_stream_has_reasoning({"choices": [{"delta": {"content": "正文"}}]}))
        self.assertFalse(_stream_has_reasoning({}))

    def test_sanitize_temperature_clamps(self):
        self.assertEqual(_sanitize_temperature(2.0), 1.99)   # 阿里云上开区间拒绝 2.0
        self.assertEqual(_sanitize_temperature(5.0), 1.99)
        self.assertEqual(_sanitize_temperature(1.0), 1.0)
        self.assertEqual(_sanitize_temperature(0), 0.0)
        self.assertEqual(_sanitize_temperature(-1), 0.0)
        self.assertEqual(_sanitize_temperature(None), 1.0)   # 非法输入回落默认
        self.assertEqual(_sanitize_temperature("abc"), 1.0)

    def test_zero_output_message_for_reasoning_length(self):
        msg = _build_zero_output_message("qwen4-max", 32768, "length", 208, "upstream returned empty content")
        self.assertIn("qwen4-max", msg)
        self.assertIn("32768", msg)
        self.assertIn("208", msg)
        self.assertIn("max_tokens", msg)
        self.assertIn("非思考模型", msg)

    def test_zero_output_message_fallback_keeps_last_error(self):
        # 非思考型零输出（finish=stop 或无 reasoning）维持原错误语义
        self.assertEqual(
            _build_zero_output_message("m1", 32768, "stop", 0, "upstream returned empty content"),
            "upstream returned empty content",
        )
        self.assertEqual(
            _build_zero_output_message("m1", 32768, None, 0, "upstream returned empty content"),
            "upstream returned empty content",
        )


class ReasoningStreamingTests(unittest.TestCase):
    """V3.7.8：思考增量 SSE 事件透传 + final 携带权威 reasoning 文本。"""

    def test_stream_extract_reasoning_both_field_names(self):
        self.assertEqual(_stream_extract_reasoning(
            {"choices": [{"delta": {"reasoning_content": "阿里云形状"}}]}
        ), "阿里云形状")
        self.assertEqual(_stream_extract_reasoning(
            {"choices": [{"delta": {"reasoning": "deepseek 形状"}}]}
        ), "deepseek 形状")
        self.assertEqual(_stream_extract_reasoning({"choices": [{"delta": {"content": "正文"}}]}), "")
        self.assertEqual(_stream_extract_reasoning({}), "")

    def test_reasoning_events_streamed_and_final_carries_full_text(self):
        plan_lines = [
            'data: {"choices":[{"delta":{"reasoning_content":"思考第一段"}}]}',
            'data: {"choices":[{"delta":{"reasoning_content":"思考第二段"}}]}',
            'data: {"choices":[{"delta":{"content":"正文"}}]}',
            "data: [DONE]",
        ]
        runner = StreamRotationRegressionTests()
        events, calls = runner._run(
            [_FakeResponse(lines=plan_lines)], candidates=("k1",)
        )
        out = []
        for e in events:
            if e.startswith("data: "):
                body = e[6:].strip()
                out.append("[DONE]" if body == "[DONE]" else json.loads(body))
        reasoning_events = [p for p in out if isinstance(p, dict) and p.get("type") == "reasoning"]
        self.assertEqual([r["delta"] for r in reasoning_events], ["思考第一段", "思考第二段"])
        final = next(p for p in out if isinstance(p, dict) and p.get("type") == "final")
        self.assertEqual(final["reasoning"], "思考第一段思考第二段")
        self.assertEqual(final["reply"], "正文")
        self.assertIn("ttft_ms", final)
        self.assertGreaterEqual(final["ttft_ms"], 0.0)
        types = [p if p == "[DONE]" else p.get("type") for p in out]
        self.assertEqual(types[-1], "[DONE]")

    def test_nginx_sse_location_disables_buffering_and_compression(self):
        from pathlib import Path

        nginx_conf = Path(__file__).resolve().parents[2] / "deploy" / "nginx.conf"
        text = nginx_conf.read_text(encoding="utf-8")
        self.assertIn("api/agent/chat/.*/stream", text)
        self.assertIn("gzip                      off;", text)
        self.assertIn('proxy_set_header Accept-Encoding   "";', text)
        self.assertIn("chunked_transfer_encoding on;", text)
        self.assertIn("tcp_nodelay               on;", text)
        self.assertIn('add_header X-Accel-Buffering       "no" always;', text)

    def test_default_ai_config_isolated_from_proxy_extra_body(self):
        from api.agent_chat import db as agent_db
        from api.agent_chat.constants import (
            CONFIG_KEY_DEFAULT_AI_API_KEY,
            CONFIG_KEY_DEFAULT_AI_BASE_URL,
            CONFIG_KEY_DEFAULT_AI_EXTRA_BODY,
            CONFIG_KEY_DEFAULT_AI_MAX_TOKENS,
            CONFIG_KEY_DEFAULT_AI_MODEL,
            CONFIG_KEY_DEFAULT_AI_TIMEOUT_SECONDS,
            CONFIG_KEY_EXTRA_BODY,
            DEFAULT_AI_MAX_TOKENS,
            DEFAULT_AI_TIMEOUT_SECONDS,
        )

        requested_keys = []

        def _fake_get_values(keys):
            requested_keys.extend(keys)
            return {
                CONFIG_KEY_DEFAULT_AI_API_KEY: "nv-key",
                CONFIG_KEY_DEFAULT_AI_BASE_URL: "https://integrate.api.nvidia.com/v1",
                CONFIG_KEY_DEFAULT_AI_MODEL: "meta/llama-3",
                CONFIG_KEY_EXTRA_BODY: json.dumps({"enable_thinking": True}),
            }

        with mock.patch.object(agent_db, "_ensure_agent_chat_tables_sync", lambda: None), \
             mock.patch.object(agent_db, "_get_system_config_values_sync", _fake_get_values):
            cfg = agent_db._get_default_ai_config_sync()

        self.assertNotIn(CONFIG_KEY_EXTRA_BODY, requested_keys)
        self.assertEqual(cfg["extra_body"], {})
        self.assertEqual(cfg["timeout_seconds"], DEFAULT_AI_TIMEOUT_SECONDS)
        self.assertEqual(cfg["max_tokens"], DEFAULT_AI_MAX_TOKENS)

        def _fake_get_custom(_keys):
            return {
                CONFIG_KEY_DEFAULT_AI_API_KEY: "nv-key",
                CONFIG_KEY_DEFAULT_AI_BASE_URL: "https://integrate.api.nvidia.com/v1",
                CONFIG_KEY_DEFAULT_AI_MODEL: "meta/llama-3",
                CONFIG_KEY_DEFAULT_AI_TIMEOUT_SECONDS: "25",
                CONFIG_KEY_DEFAULT_AI_MAX_TOKENS: "4096",
                CONFIG_KEY_DEFAULT_AI_EXTRA_BODY: json.dumps({"chat_template_kwargs": {"thinking": False}}),
            }

        with mock.patch.object(agent_db, "_ensure_agent_chat_tables_sync", lambda: None), \
             mock.patch.object(agent_db, "_get_system_config_values_sync", _fake_get_custom):
            cfg2 = agent_db._get_default_ai_config_sync()

        self.assertEqual(cfg2["timeout_seconds"], 25)
        self.assertEqual(cfg2["max_tokens"], 4096)
        self.assertEqual(cfg2["extra_body"], {"chat_template_kwargs": {"thinking": False}})

    def test_stream_read_timeout_respects_configured_value(self):
        from api.agent_chat import upstream as agent_upstream

        captured = {}

        class _CaptureClient:
            def __init__(self, *args, **kwargs):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *args):
                return False

            def stream(self, *args, **kwargs):
                captured["timeout"] = kwargs.get("timeout")
                resp = _FakeResponse(
                    lines=[
                        'data: {"choices":[{"delta":{"content":"ok"}}]}',
                        "data: [DONE]",
                    ]
                )

                class _CM:
                    async def __aenter__(self_cm):
                        return resp

                    async def __aexit__(self_cm, *exc):
                        return False

                return _CM()

        class _FakeReq:
            headers = {}
            app = None

        async def _run():
            out = []
            async for evt in agent_upstream._iter_upstream_chat_events(
                _FakeReq(),
                base_url="https://example.test/v1",
                api_keys=["k1"],
                model="m1",
                messages=[{"role": "user", "content": "hi"}],
                timeout_seconds=35,
                max_tokens=100,
                temperature=0.7,
            ):
                out.append(evt)
            return out

        with mock.patch.object(agent_upstream.httpx, "AsyncClient", _CaptureClient):
            asyncio.run(_run())

        self.assertEqual(captured["timeout"].read, 35.0)


class StreamModePolicyTests(unittest.TestCase):
    """V3.7.25：流式模式三态归一 + 运行时非 SSE 降级判定。"""

    def test_normalize_stream_mode(self):
        self.assertEqual(normalize_stream_mode("auto"), "auto")
        self.assertEqual(normalize_stream_mode("ON"), "on")
        self.assertEqual(normalize_stream_mode(" off "), "off")
        self.assertEqual(normalize_stream_mode(None), "auto")
        self.assertEqual(normalize_stream_mode("bogus"), "auto")
        self.assertEqual(normalize_stream_mode(123), "auto")

    def test_parse_non_sse_payload_one_shot(self):
        payload = {"choices": [{"message": {"role": "assistant", "content": "你好"}}]}
        line = json.dumps(payload, ensure_ascii=False)
        self.assertEqual(_parse_non_sse_payload([line]), payload)
        self.assertEqual(_parse_non_sse_payload(["{", '"choices": [{"message": {}}]', "}"]),
                         {"choices": [{"message": {}}]})

    def test_parse_non_sse_payload_rejects_delta_and_junk(self):
        # 增量块（delta）不得判为非 SSE，避免误伤正常流
        delta_chunk = json.dumps({"choices": [{"delta": {"content": "hi"}}]})
        self.assertIsNone(_parse_non_sse_payload([delta_chunk]))
        self.assertIsNone(_parse_non_sse_payload(["not-json"]))
        self.assertIsNone(_parse_non_sse_payload([]))
        self.assertIsNone(_parse_non_sse_payload([json.dumps({"choices": []})]))

    def test_one_shot_events_shape(self):
        payload = {
            "model": "meta/muse-ember-1.1:free",
            "choices": [{"message": {"role": "assistant", "reasoning_content": "让我想想", "content": "答案"}}],
            "usage": {"prompt_tokens": 10, "completion_tokens": 5},
        }
        events = _one_shot_payload_to_events(payload, "fallback-model")
        self.assertEqual([e["type"] for e in events], ["reasoning", "delta", "final"])
        self.assertEqual(events[0]["delta"], "让我想想")
        self.assertEqual(events[1]["delta"], "答案")
        final = events[2]
        self.assertEqual(final["reply"], "答案")
        self.assertEqual(final["reasoning"], "让我想想")
        self.assertEqual(final["rawData"]["usage"], {"prompt_tokens": 10, "completion_tokens": 5})
        self.assertNotIn("tool_calls", final["rawData"])  # 空工具 call 不得无中生有

    def test_one_shot_has_output_guard(self):
        """降级路径的产出判据：正文 / 思考 / 工具调用任一存在才算有产出。"""
        content = _one_shot_payload_to_events({"choices": [{"message": {"content": "答案"}}]}, "m")
        self.assertTrue(_one_shot_has_output(content))

        empty = _one_shot_payload_to_events(
            {"choices": [{"finish_reason": "length", "message": {"content": ""}}]}, "m"
        )
        self.assertFalse(_one_shot_has_output(empty))

        tool_only = _one_shot_payload_to_events({
            "choices": [{"message": {"content": "", "tool_calls": [
                {"id": "c1", "type": "function", "function": {"name": "f", "arguments": "{}"}},
            ]}}],
        }, "m")
        self.assertTrue(_one_shot_has_output(tool_only))


class NonSseModeRegressionTests(unittest.TestCase):
    """CR 修复回归：上游忽略 stream 返回一次性 JSON 时，auto 降级 / on 报错，两者都不得重复请求。"""

    NON_SSE_LINE = json.dumps({
        "model": "m1",
        "choices": [{"message": {"role": "assistant", "content": "一次性答案"}}],
    })

    def _run(self, mode, candidates=("k1", "k2"), line=None):
        from api.agent_chat import upstream

        _FakeAsyncClient.calls = []
        _FakeAsyncClient.plan = [_FakeResponse(lines=[line or self.NON_SSE_LINE])]

        async def _collect():
            events = []
            gen = upstream._stream_upstream_chat_events(
                mock.Mock(),
                base_url="https://upstream.test/v1",
                api_keys=list(candidates),
                model="m1",
                messages=[{"role": "user", "content": "hi"}],
                timeout_seconds=30,
                max_tokens=64,
                temperature=0.2,
                stream_mode=mode,
            )
            async for evt in gen:
                events.append(evt)
            return events

        with mock.patch.object(upstream.httpx, "AsyncClient", _FakeAsyncClient):
            events = asyncio.run(_collect())
        parsed = []
        for e in events:
            body = e[6:].strip() if e.startswith("data: ") else e.strip()
            parsed.append("[DONE]" if body == "[DONE]" else json.loads(body))
        return parsed, list(_FakeAsyncClient.calls)

    def test_on_mode_non_sse_errors_once_without_retry(self):
        # CR-1：原实现 break 穿透到候选轮换，会对同一上游重复请求；修复后应单次请求 + error 即终止
        events, calls = self._run("on")
        self.assertEqual(len(calls), 1, calls)
        self.assertEqual(events[0]["type"], "error")
        self.assertIn("强制流式", events[0]["message"])
        self.assertEqual(events[-1], "[DONE]")

    def test_auto_mode_non_sse_falls_back_once_without_retry(self):
        events, calls = self._run("auto")
        self.assertEqual(len(calls), 1, calls)
        final = next(e for e in events if isinstance(e, dict) and e.get("type") == "final")
        self.assertEqual(final["stream_fallback"], "non_sse")
        self.assertEqual(final["reply"], "一次性答案")
        self.assertEqual(events[-1], "[DONE]")

    def test_auto_mode_zero_content_one_shot_reports_cause(self):
        """CR-2：一次性响应零正文（推理耗尽 max_tokens）不得发出空 final，
        应报出可自诊断的原因摘要，避免前端只得到空气泡。"""
        zero_line = json.dumps({
            "model": "m1",
            "choices": [{"finish_reason": "length", "message": {"role": "assistant", "content": ""}}],
            "usage": {"completion_tokens": 64},
        })
        events, calls = self._run("auto", line=zero_line)
        self.assertEqual(len(calls), 1, calls)
        self.assertEqual(events[0]["type"], "error")
        self.assertIn("max_tokens", events[0]["message"])
        self.assertFalse(any(isinstance(e, dict) and e.get("type") == "final" for e in events))
        self.assertEqual(events[-1], "[DONE]")


class ReasoningKeyNormalizationTests(unittest.TestCase):
    """V3.7.25：三种思考字段名统一识别（SSOT 字段表）。"""

    def test_all_three_keys_detected(self):
        for key in ("reasoning_content", "reasoning", "thinking"):
            chunk = {"choices": [{"delta": {key: "思考"}}]}
            self.assertTrue(_stream_has_reasoning(chunk), key)
            self.assertEqual(_stream_extract_reasoning(chunk), "思考", key)

    def test_precedence_and_non_string(self):
        chunk = {"choices": [{"delta": {"reasoning": "次选", "thinking": "首选"}}]}
        # SSOT 顺序：reasoning_content > reasoning > thinking
        self.assertEqual(_stream_extract_reasoning(chunk), "次选")
        self.assertFalse(_stream_has_reasoning(
            {"choices": [{"delta": {"reasoning_content": 123}}]}
        ))


class ThinkingExtraBodyPassthroughTests(unittest.TestCase):
    """V3.7.25：三种代理模式共用同一套逻辑，思考参数按配置原样透传，不做 URL 方言分流。"""

    def test_nested_config_passthrough(self):
        raw = {"chat_template_kwargs": {"enable_thinking": True}, "reasoning_budget": 16384}
        self.assertEqual(_sanitize_extra_body(raw), raw)

    def test_top_level_config_passthrough(self):
        self.assertEqual(_sanitize_extra_body({"enable_thinking": True}), {"enable_thinking": True})

    def test_top_level_false_passthrough(self):
        self.assertEqual(_sanitize_extra_body({"enable_thinking": False}), {"enable_thinking": False})

    def test_custom_and_nested_keys_preserved(self):
        raw = {"custom_field": "value", "chat_template_kwargs": {"enable_thinking": False, "clear_thinking": False}}
        self.assertEqual(_sanitize_extra_body(raw), raw)

    def test_mixed_shapes_passthrough(self):
        raw = {"chat_template_kwargs": {"enable_thinking": True}, "enable_thinking": False, "reasoning_budget": 100}
        self.assertEqual(_sanitize_extra_body(raw), raw)

    def test_invalid_keys_dropped(self):
        raw = {"reasoning_budge": 1, "budget_tokens": 2, "thinking": {}, "output_config": {}, "safe": 1}
        self.assertEqual(_sanitize_extra_body(raw), {"safe": 1})

    def test_non_dict_returns_empty(self):
        self.assertEqual(_sanitize_extra_body(None), {})
        self.assertEqual(_sanitize_extra_body("not-a-dict"), {})

    def test_stream_payload_preserves_config_shape(self):
        """流式端点：NVIDIA 嵌套配置原样进 payload，不改写、不提升顶层。"""
        from api.agent_chat import upstream

        _FakeAsyncClient.calls = []
        _FakeAsyncClient.payloads = []
        _FakeAsyncClient.plan = [_FakeResponse(lines=SUCCESS_LINES)]

        async def _collect():
            gen = upstream._stream_upstream_chat_events(
                mock.Mock(),
                base_url="https://integrate.api.nvidia.com/v1",
                api_keys=["test-key"],
                model="nvidia/nemotron-3.5-bolt-e4b",
                messages=[{"role": "user", "content": "hi"}],
                timeout_seconds=30,
                max_tokens=64,
                temperature=0.2,
                extra_body={"chat_template_kwargs": {"enable_thinking": True}, "reasoning_budget": 16384},
            )
            async for _ in gen:
                pass

        with mock.patch.object(upstream.httpx, "AsyncClient", _FakeAsyncClient):
            asyncio.run(_collect())

        self.assertTrue(_FakeAsyncClient.payloads)
        payload = _FakeAsyncClient.payloads[0]
        self.assertEqual(payload.get("chat_template_kwargs"), {"enable_thinking": True})
        self.assertEqual(payload.get("reasoning_budget"), 16384)
        self.assertNotIn("enable_thinking", payload)

    def test_stream_payload_preserves_top_level_shape(self):
        """同一个端点换成顶层 enable_thinking 配置也原样进 payload（配置可随时切换）。"""
        from api.agent_chat import upstream

        _FakeAsyncClient.calls = []
        _FakeAsyncClient.payloads = []
        _FakeAsyncClient.plan = [_FakeResponse(lines=SUCCESS_LINES)]

        async def _collect():
            gen = upstream._stream_upstream_chat_events(
                mock.Mock(),
                base_url="https://dashscope.aliyuncs.com/compatible-mode/v1",
                api_keys=["test-key"],
                model="qwen3-max",
                messages=[{"role": "user", "content": "hi"}],
                timeout_seconds=30,
                max_tokens=64,
                temperature=0.2,
                extra_body={"enable_thinking": True},
            )
            async for _ in gen:
                pass

        with mock.patch.object(upstream.httpx, "AsyncClient", _FakeAsyncClient):
            asyncio.run(_collect())

        self.assertTrue(_FakeAsyncClient.payloads)
        payload = _FakeAsyncClient.payloads[0]
        self.assertEqual(payload.get("enable_thinking"), True)
        self.assertNotIn("chat_template_kwargs", payload)


class FinalUsageTopLevelTests(unittest.TestCase):
    """V3.7.25 T16：final 事件必须带顶层 usage。

    回归背景：`routes.agent_chat_completions_stream` 按 `evt_data.get("usage")`（顶层）折算配额，
    而上游此前只把 usage 放在 `rawData.usage` 内 → 恒得 {} → total_tokens=0 → 流式一律只扣
    最低 1 额度，与「按流式累计 usage 折算」的注释语义不符。两条产出路径（正常 SSE 与非 SSE
    降级）都必须补发顶层 usage。
    """

    def test_stream_final_carries_top_level_usage(self):
        from api.agent_chat import upstream

        _FakeAsyncClient.calls = []
        _FakeAsyncClient.plan = [_FakeResponse(lines=[
            'data: {"choices":[{"delta":{"content":"hello"}}]}',
            'data: {"choices":[{"delta":{}}],"usage":{"prompt_tokens":11,"completion_tokens":7,"total_tokens":18}}',
            "data: [DONE]",
        ])]

        async def _collect():
            events = []
            gen = upstream._stream_upstream_chat_events(
                mock.Mock(),
                base_url="https://upstream.test/v1",
                api_keys=["k1"],
                model="m1",
                messages=[{"role": "user", "content": "hi"}],
                timeout_seconds=30,
                max_tokens=64,
                temperature=0.2,
            )
            async for evt in gen:
                events.append(evt)
            return events

        with mock.patch.object(upstream.httpx, "AsyncClient", _FakeAsyncClient):
            events = asyncio.run(_collect())

        parsed = [
            json.loads(e[6:].strip())
            for e in events
            if e.startswith("data: ") and e[6:].strip() != "[DONE]"
        ]
        final = next(p for p in parsed if p.get("type") == "final")
        self.assertEqual(final["usage"], {"prompt_tokens": 11, "completion_tokens": 7, "total_tokens": 18})
        # 顶层与 rawData 内保持同源，避免两处口径再次分叉
        self.assertEqual(final["rawData"]["usage"], final["usage"])

    def test_one_shot_final_carries_top_level_usage(self):
        payload = {
            "model": "m1",
            "choices": [{"message": {"role": "assistant", "content": "答案"}}],
            "usage": {"prompt_tokens": 3, "completion_tokens": 4, "total_tokens": 7},
        }
        events = _one_shot_payload_to_events(payload, "fallback-model")
        final = events[-1]
        self.assertEqual(final["type"], "final")
        self.assertEqual(final["usage"], {"prompt_tokens": 3, "completion_tokens": 4, "total_tokens": 7})
        self.assertEqual(final["rawData"]["usage"], final["usage"])

    def test_usage_absent_stays_none(self):
        """上游不给 usage 时顶层为 None，由路由兜底成 {} → 按最低 1 额度计费，不得抛错。"""
        events = _one_shot_payload_to_events({"choices": [{"message": {"content": "x"}}]}, "m")
        self.assertIsNone(events[-1]["usage"])


if __name__ == "__main__":
    unittest.main()
