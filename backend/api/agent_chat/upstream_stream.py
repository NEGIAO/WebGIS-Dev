"""SSE streaming parsing, tool-call assembly, non-SSE fallback, and event iterator."""

from __future__ import annotations

import asyncio
import inspect
import json
import sys
import time
from typing import Any, AsyncGenerator, Dict, List, Optional

import httpx
from fastapi import Request

from .constants import logger
from .upstream_http import (
    _chat_endpoint_cache_evict,
    _chat_endpoint_cache_put,
    _normalize_key_candidates,
)
from .upstream_parse import (
    _extract_assistant_reply,
    _extract_reasoning_from_mapping,
    _extract_tool_calls,
    _sanitize_extra_body,
    _sanitize_temperature,
    _unwrap_chat_envelope,
    describe_empty_upstream,
    normalize_stream_mode,
)


def _upstream():
    return sys.modules["api.agent_chat.upstream"]


def _stream_extract_delta(chunk: Dict[str, Any]) -> str:
    """从 OpenAI 兼容流式 chunk 中提取内容增量；结构不合规时返回空串。"""
    try:
        choices = chunk.get("choices") or []
        if not choices:
            return ""
        delta = choices[0].get("delta") or {}
        return str(delta.get("content") or "")
    except (AttributeError, TypeError):
        return ""


def _stream_delta_mapping(chunk: Dict[str, Any]) -> Dict[str, Any]:
    """取流式 chunk 首个 choice 的 delta 映射；结构不合规时返回空字典。"""
    try:
        choices = chunk.get("choices") or []
        if not choices:
            return {}
        delta = choices[0].get("delta")
        return delta if isinstance(delta, dict) else {}
    except (AttributeError, TypeError):
        return {}


def _stream_has_reasoning(chunk: Dict[str, Any]) -> bool:
    """V3.7.25：检测流式 chunk 是否携带思考增量，字段表统一走 REASONING_DELTA_KEYS。"""
    return bool(_extract_reasoning_from_mapping(_stream_delta_mapping(chunk)).strip())


def _stream_extract_reasoning(chunk: Dict[str, Any]) -> str:
    """V3.7.25：提取思考增量（reasoning_content / reasoning / thinking 三形状）。"""
    return _extract_reasoning_from_mapping(_stream_delta_mapping(chunk))


def _build_zero_output_message(
    model: str,
    max_tokens: int,
    finish: Optional[str],
    reasoning_count: int,
    last_error: str,
) -> str:
    """V3.7.8：零输出错误的用户可读消息——思考型模型 finish=length 时给出精确成因与建议。"""
    if finish == "length" and reasoning_count > 0:
        return (
            f"模型 {model} 的思考过程耗尽了 token 预算（max_tokens={max_tokens}），"
            f"正文未生成（思考块 {reasoning_count} 个）。请调大 max_tokens，或换用非思考模型后重试。"
        )
    return last_error


def _extract_stream_delta_fields(chunk: Dict[str, Any]) -> tuple[Optional[Dict[str, Any]], Dict[str, Any], str, str]:
    """单趟解包流式 chunk 的 first_choice / delta_obj / content / reasoning，避免循环内重复寻址。"""
    try:
        choices = chunk.get("choices") or []
        if not choices or not isinstance(choices[0], dict):
            return None, {}, "", ""
        first_choice = choices[0]
        delta_obj = first_choice.get("delta")
        if not isinstance(delta_obj, dict):
            return first_choice, {}, "", ""
        content = str(delta_obj.get("content") or "")
        reasoning = _extract_reasoning_from_mapping(delta_obj)
        return first_choice, delta_obj, content, reasoning
    except (AttributeError, TypeError):
        return None, {}, "", ""


def _merge_stream_tool_calls(
    acc: Dict[int, Dict[str, Any]], delta_tool_calls: Optional[List[Dict[str, Any]]]
) -> None:
    """把流式 chunk 里的 tool_calls 增量按 index 合并进累加器（列表累积，避免 O(N²) 字符串拷贝）。"""
    for tc in delta_tool_calls or []:
        if not isinstance(tc, dict):
            continue
        fn = tc.get("function") or {}
        if not tc.get("id") and not fn.get("name") and not fn.get("arguments"):
            continue
        try:
            index = int(tc.get("index") or 0)
        except (TypeError, ValueError):
            index = 0
        slot = acc.setdefault(index, {"id": "", "name_parts": [], "arg_parts": []})
        if tc.get("id"):
            slot["id"] = str(tc["id"])
        if fn.get("name"):
            slot.setdefault("name_parts", []).append(str(fn["name"]))
        if fn.get("arguments"):
            slot.setdefault("arg_parts", []).append(str(fn["arguments"]))


def _assemble_stream_tool_calls(acc: Dict[int, Dict[str, Any]]) -> List[Dict[str, Any]]:
    """把流式累加的 tool_calls 拼装成与非流式响应一致的 message.tool_calls 结构。"""
    assembled: List[Dict[str, Any]] = []
    for index in sorted(acc):
        slot = acc[index]
        fn_legacy = slot.get("function") or {}
        name_val = "".join(slot["name_parts"]) if "name_parts" in slot else (fn_legacy.get("name") or "")
        args_val = "".join(slot["arg_parts"]) if "arg_parts" in slot else (fn_legacy.get("arguments") or "")
        assembled.append(
            {
                "id": slot.get("id") or f"call_{index}",
                "type": "function",
                "function": {
                    "name": name_val,
                    "arguments": args_val,
                },
            }
        )
    return assembled


def _sse_event(data: Dict[str, Any]) -> str:
    """构造单条 SSE 事件帧（data: <json>\n\n），ensure_ascii=False 保留中文。"""
    return f"data: {json.dumps(data, ensure_ascii=False)}\n\n"


def _parse_non_sse_payload(raw_lines: List[str]) -> Optional[Dict[str, Any]]:
    """在上游未发任何 data: 帧时，把累积原始行解析为一次性 JSON 响应。"""
    text = "".join(str(line or "") for line in raw_lines).strip()
    if not text:
        return None
    try:
        payload = json.loads(text)
    except (json.JSONDecodeError, ValueError):
        return None
    if not isinstance(payload, dict):
        return None
    inner = _unwrap_chat_envelope(payload)
    choices = inner.get("choices")
    if not isinstance(choices, list) or not choices:
        return None
    first = choices[0]
    if not isinstance(first, dict):
        return None
    return payload if isinstance(first.get("message"), dict) else None


def _one_shot_payload_to_events(payload: Dict[str, Any], model: str) -> List[Dict[str, Any]]:
    """把一次性 JSON 响应合成为与流式同构的 SSE 事件列表（auto 模式降级用）。"""
    inner = _unwrap_chat_envelope(payload) if isinstance(payload, dict) else {}
    choices = inner.get("choices") if isinstance(inner.get("choices"), list) else []
    message = {}
    if choices and isinstance(choices[0], dict):
        candidate = choices[0].get("message")
        if isinstance(candidate, dict):
            message = candidate
    reply_text = _extract_assistant_reply(payload)
    reasoning_text = _extract_reasoning_from_mapping(message)
    tool_calls = _extract_tool_calls(payload)

    events: List[Dict[str, Any]] = []
    if reasoning_text:
        events.append({"type": "reasoning", "delta": reasoning_text})
    if reply_text:
        events.append({"type": "delta", "delta": reply_text})

    raw_data: Dict[str, Any] = {
        "choices": [{"message": {"role": "assistant", "content": reply_text, **({"tool_calls": tool_calls} if tool_calls else {})}}],
        "model": str(inner.get("model") or model),
        "usage": inner.get("usage") if isinstance(inner.get("usage"), dict) else None,
    }
    final_reply, normalized_tool_calls = _upstream()._extract_reply_and_tools(raw_data)
    final_event: Dict[str, Any] = {
        "type": "final",
        "reply": final_reply,
        "rawData": {"reply": final_reply, "model": str(inner.get("model") or model), "usage": raw_data["usage"]},
        "model": str(inner.get("model") or model),
        "usage": raw_data["usage"],
    }
    if normalized_tool_calls:
        final_event["rawData"]["tool_calls"] = normalized_tool_calls
    if reasoning_text:
        final_event["reasoning"] = reasoning_text
    events.append(final_event)
    return events


def _one_shot_has_output(events: List[Dict[str, Any]]) -> bool:
    """判定一次性响应合成的事件序列是否含可展示产出（思考 / 正文 / 工具调用）。"""
    for evt in events:
        if not isinstance(evt, dict):
            continue
        if evt.get("type") in ("delta", "reasoning"):
            return True
        if evt.get("type") == "final":
            raw = evt.get("rawData") if isinstance(evt.get("rawData"), dict) else {}
            if evt.get("reply") or evt.get("reasoning") or raw.get("tool_calls"):
                return True
    return False


async def _iter_upstream_chat_events(
    request: Request,
    *,
    base_url: str,
    api_keys: List[str],
    model: str,
    messages: List[Dict[str, str]],
    timeout_seconds: int,
    max_tokens: int,
    temperature: float,
    top_p: Optional[float] = None,
    extra_body: Optional[Dict[str, Any]] = None,
    tools: Optional[List[Dict[str, Any]]] = None,
    tool_choice: Optional[str] = None,
    stream_mode: str = "auto",
) -> AsyncGenerator[Dict[str, Any], None]:
    """流式调用上游 /chat/completions 并产出结构化事件 dict（单趟零重复 JSON 解析）。"""
    up = _upstream()
    candidates = _normalize_key_candidates(api_keys)
    if not candidates:
        yield {"type": "error", "message": "Agent key is not configured on backend. Please contact admin."}
        return

    mode = normalize_stream_mode(stream_mode)

    normalized_base = str(base_url or "").strip().rstrip("/")
    endpoints = up._ordered_chat_endpoints(normalized_base)

    payload: Dict[str, Any] = {
        "model": model,
        "messages": messages,
        "stream": True,
        "max_tokens": int(max_tokens),
        "temperature": _sanitize_temperature(temperature),
    }
    if top_p is not None:
        payload["top_p"] = float(top_p)
    sanitized_extra_body = _sanitize_extra_body(extra_body)
    for k, v in (sanitized_extra_body or {}).items():
        if not k or k in {"model", "messages", "max_tokens", "temperature", "api_key", "tools", "tool_choice", "stream", "stream_options"}:
            continue
        if isinstance(payload.get(k), dict) and isinstance(v, dict):
            merged = dict(payload.get(k))
            merged.update(v)
            payload[k] = merged
        else:
            payload[k] = v
    if tools and isinstance(tools, list) and len(tools) > 0:
        payload["tools"] = tools
        payload["tool_choice"] = tool_choice if tool_choice is not None else "auto"

    # 尊重各渠道独立配置的超时（不再强行抬高至 120s），避免免费慢渠道限流/排队时长时间挂起
    read_timeout = max(10.0, min(float(int(timeout_seconds)), 360.0))
    timeout = httpx.Timeout(
        connect=min(10.0, read_timeout),
        read=read_timeout,
        write=10.0,
        pool=10.0,
    )

    is_disconnected_fn = getattr(request, "is_disconnected", None)
    can_check_disconnect = inspect.iscoroutinefunction(is_disconnected_fn)

    content_parts: List[str] = []
    reasoning_parts: List[str] = []
    tool_acc: Dict[int, Dict[str, Any]] = {}
    usage_acc: Optional[Dict[str, Any]] = None
    committed = False
    meta_emitted = False
    last_error = "upstream returned empty content"
    last_zero_output: Optional[Dict[str, Any]] = None
    emitted_any = False
    stream_started_at = time.perf_counter()
    ttft_ms: Optional[float] = None

    _MAX_TRANSPORT_RETRY_PASSES = 1
    had_transport_error = False

    async with up._http_client_ctx(request, timeout) as client:
        for pass_index in range(_MAX_TRANSPORT_RETRY_PASSES + 1):
            had_transport_error = False
            stream_locked = False

            for api_key in candidates:
                headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
                for endpoint in endpoints:
                    stream_broke = False
                    try:
                        async with client.stream(
                            "POST",
                            endpoint,
                            json=payload,
                            headers=headers,
                            timeout=timeout,
                        ) as resp:
                            if resp.status_code != 200:
                                if hasattr(resp, "aiter_bytes"):
                                    err_buf = bytearray()
                                    async for chunk_bytes in resp.aiter_bytes():
                                        remaining = 16 * 1024 - len(err_buf)
                                        if remaining <= 0:
                                            break
                                        err_buf.extend(chunk_bytes[:remaining])
                                    body_text = err_buf.decode("utf-8", errors="ignore")[:300]
                                else:
                                    raw_err = await resp.aread()
                                    body_text = bytes(raw_err or b"")[: 16 * 1024].decode("utf-8", errors="ignore")[:300]
                                last_error = f"HTTP {resp.status_code}: {body_text}"
                                logger.warning("[agent-stream] candidate failed: %s %s", endpoint, last_error)
                                if resp.status_code in (404, 405):
                                    if "model" not in body_text.lower():
                                        _chat_endpoint_cache_evict(normalized_base, endpoint)
                                    continue
                                if resp.status_code in (401, 403, 429):
                                    break
                                if 400 <= resp.status_code < 500:
                                    yield {"type": "error", "message": last_error}
                                    return
                                continue

                            _chat_endpoint_cache_put(normalized_base, endpoint)
                            raw_line_count = data_line_count = parsed_count = 0
                            reasoning_count = 0
                            first_data_preview = ""
                            last_finish_reason = None
                            stream_done = False
                            non_sse_buffer: List[str] = []
                            non_sse_bytes = 0
                            non_sse_truncated = False
                            async for raw_line in resp.aiter_lines():
                                raw_line_count += 1
                                if can_check_disconnect and raw_line_count % 16 == 0:
                                    if await is_disconnected_fn():
                                        raise asyncio.CancelledError()
                                line = raw_line.strip()
                                if not line.startswith("data:"):
                                    if line and data_line_count == 0:
                                        line_bytes = len(line.encode("utf-8"))
                                        if not non_sse_truncated and non_sse_bytes + line_bytes <= 1_048_576:
                                            non_sse_buffer.append(line)
                                            non_sse_bytes += line_bytes
                                        else:
                                            non_sse_truncated = True
                                    continue
                                data_line_count += 1
                                data_str = line[5:].strip()
                                if data_str == "[DONE]":
                                    stream_done = True
                                    break
                                if not first_data_preview:
                                    first_data_preview = data_str
                                try:
                                    chunk = json.loads(data_str)
                                except json.JSONDecodeError:
                                    continue
                                if not isinstance(chunk, dict):
                                    continue
                                parsed_count += 1
                                if chunk.get("error"):
                                    err_val = chunk.get("error")
                                    last_error = str(
                                        err_val.get("message") if isinstance(err_val, dict) else err_val
                                    )
                                    stream_broke = True
                                    break
                                if not meta_emitted:
                                    meta_emitted = True
                                    yield {"type": "meta", "model": model, "stream_mode": mode}
                                if isinstance(chunk.get("usage"), dict):
                                    usage_acc = chunk["usage"]
                                first_choice, delta_obj, delta, reasoning_delta = _extract_stream_delta_fields(chunk)
                                if first_choice and first_choice.get("finish_reason"):
                                    last_finish_reason = first_choice.get("finish_reason")
                                if first_choice and reasoning_delta.strip():
                                    reasoning_count += 1
                                if reasoning_delta:
                                    if ttft_ms is None:
                                        ttft_ms = round((time.perf_counter() - stream_started_at) * 1000.0, 1)
                                    reasoning_parts.append(reasoning_delta)
                                    emitted_any = True
                                    yield {"type": "reasoning", "delta": reasoning_delta}
                                if delta:
                                    if ttft_ms is None:
                                        ttft_ms = round((time.perf_counter() - stream_started_at) * 1000.0, 1)
                                    content_parts.append(delta)
                                    committed = True
                                    emitted_any = True
                                    yield {"type": "delta", "delta": delta}
                                if delta_obj:
                                    _merge_stream_tool_calls(tool_acc, delta_obj.get("tool_calls"))

                            if data_line_count == 0 and non_sse_truncated and not committed and not emitted_any:
                                logger.warning("[agent-stream] non-SSE payload exceeded 1 MiB limit: %s", endpoint)
                                yield {"type": "error", "message": "上游返回的非流式响应过大（超过 1MB），已中止解析。"}
                                yield {"type": "_done"}
                                return

                            if data_line_count == 0 and non_sse_buffer and not committed and not emitted_any:
                                one_shot = _parse_non_sse_payload(non_sse_buffer)
                                if one_shot is not None:
                                    if mode == "on":
                                        message = (
                                            "上游未返回 SSE 流（忽略了 stream=true），"
                                            "当前为强制流式模式。请将流式模式改为「自动」或「关闭」。"
                                        )
                                        logger.warning("[agent-stream] non-SSE response under mode=on: %s", endpoint)
                                        yield {"type": "error", "message": message}
                                        yield {"type": "_done"}
                                        return
                                    fallback_events = _one_shot_payload_to_events(one_shot, model)
                                    if not _one_shot_has_output(fallback_events):
                                        logger.warning(
                                            "[agent-stream] non-SSE fallback produced no content: %s | %s",
                                            endpoint, describe_empty_upstream(one_shot),
                                        )
                                        yield {
                                            "type": "error",
                                            "message": describe_empty_upstream(one_shot),
                                        }
                                        yield {"type": "_done"}
                                        return
                                    logger.info(
                                        "[agent-stream] non-SSE fallback applied (mode=auto): %s | preview=%r",
                                        endpoint, "".join(non_sse_buffer)[:120],
                                    )
                                    fallback_ttft_ms = round((time.perf_counter() - stream_started_at) * 1000.0, 1)
                                    for fallback_evt in fallback_events:
                                        if fallback_evt.get("type") == "final":
                                            fallback_evt["stream_fallback"] = "non_sse"
                                            fallback_evt["ttft_ms"] = fallback_ttft_ms
                                        yield fallback_evt
                                    yield {"type": "_done"}
                                    return

                            if not committed and not tool_acc:
                                logger.warning(
                                    "[agent-stream] candidate produced nothing: %s | lines=%d data=%d "
                                    "parsed=%d done=%s broke=%s finish=%s reasoning=%d max_tokens=%d "
                                    "first_data=%r | last_error=%s",
                                    endpoint, raw_line_count, data_line_count, parsed_count,
                                    stream_done, stream_broke, last_finish_reason, reasoning_count,
                                    payload.get("max_tokens"),
                                    first_data_preview[:120], last_error[:160],
                                )
                                last_zero_output = {
                                    "finish": last_finish_reason,
                                    "reasoning": reasoning_count,
                                    "endpoint": endpoint,
                                }
                            if stream_broke and not committed and not emitted_any:
                                continue
                            if committed or tool_acc or emitted_any:
                                stream_locked = True
                                break
                            continue
                    except httpx.HTTPError as exc:
                        last_error = f"{type(exc).__name__}: {exc}"
                        logger.warning("[agent-stream] candidate error: %s %s", endpoint, last_error)
                        if committed or emitted_any:
                            yield {"type": "error", "message": f"流式中断：{last_error}"}
                            return
                        if not isinstance(exc, httpx.ReadTimeout):
                            had_transport_error = True
                        continue

                if stream_locked:
                    break

            if committed or tool_acc or emitted_any:
                break
            if not had_transport_error:
                break
            if pass_index < _MAX_TRANSPORT_RETRY_PASSES:
                logger.warning(
                    "[agent-stream] all candidates failed with transport errors; retrying once (pass %d)",
                    pass_index + 1,
                )

    if committed or tool_acc:
        content_text = "".join(content_parts)
        tool_calls = _assemble_stream_tool_calls(tool_acc)
        raw_data = {
            "choices": [
                {
                    "message": {
                        "role": "assistant",
                        "content": content_text,
                        **({"tool_calls": tool_calls} if tool_calls else {}),
                    }
                }
            ],
            "model": model,
            "usage": usage_acc,
        }
        reply_text, normalized_tool_calls = up._extract_reply_and_tools(raw_data)
        final_data: Dict[str, Any] = {
            "reply": reply_text,
            "model": model,
            "usage": usage_acc,
        }
        if normalized_tool_calls:
            final_data["tool_calls"] = normalized_tool_calls
        final_event: Dict[str, Any] = {
            "type": "final",
            "reply": reply_text,
            "rawData": final_data,
            "model": model,
            "usage": usage_acc,
        }
        if reasoning_parts:
            final_event["reasoning"] = "".join(reasoning_parts)
        if ttft_ms is not None:
            final_event["ttft_ms"] = ttft_ms
        yield final_event
        yield {"type": "_done"}
    else:
        message = last_error
        if last_zero_output:
            message = _build_zero_output_message(
                model,
                int(payload.get("max_tokens") or 0),
                last_zero_output.get("finish"),
                last_zero_output.get("reasoning", 0),
                last_error,
            )
        yield {"type": "error", "message": message}


async def _stream_upstream_chat_events(
    request: Request,
    *,
    base_url: str,
    api_keys: List[str],
    model: str,
    messages: List[Dict[str, str]],
    timeout_seconds: int,
    max_tokens: int,
    temperature: float,
    top_p: Optional[float] = None,
    extra_body: Optional[Dict[str, Any]] = None,
    tools: Optional[List[Dict[str, Any]]] = None,
    tool_choice: Optional[str] = None,
    stream_mode: str = "auto",
) -> AsyncGenerator[str, None]:
    """SSE 字符串薄封装（保持既有测试与调用签名 100% 兼容）。"""
    async for evt in _iter_upstream_chat_events(
        request,
        base_url=base_url,
        api_keys=api_keys,
        model=model,
        messages=messages,
        timeout_seconds=timeout_seconds,
        max_tokens=max_tokens,
        temperature=temperature,
        top_p=top_p,
        extra_body=extra_body,
        tools=tools,
        tool_choice=tool_choice,
        stream_mode=stream_mode,
    ):
        if evt.get("type") == "_done":
            yield "data: [DONE]\n\n"
        else:
            yield _sse_event(evt)
