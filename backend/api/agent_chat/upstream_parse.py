"""Normalization, envelope unwrapping, reply/tool extraction, and error parsing for upstream LLM payloads."""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Tuple

import httpx

from .constants import logger

# 三种代理模式（默认 AI / 后端代理 / 个人 Key）共用同一套请求逻辑，只差 base_url /
# api_key / model 三个从 db 读取的参数。思考开关（chat_template_kwargs / reasoning_budget /
# enable_thinking）的形状由配置本身决定、随时可切换，上游按自己支持的形状接收；
# 后端不做任何按 URL / 模型名的方言判定或形状改写，只做原样透传。
# 这里仅丢弃历史上确认无语义、必然导致 400 的脏字段（含拼写错误）。
INVALID_EXTRA_BODY_KEYS = {
    "reasoning_budge",  # common typo seen in upstream validation errors
    "budget_tokens",
    "thinking",
    "output_config",
}

# V3.7.25：思考字段归一化 SSOT。OpenAI 兼容上游对推理 token 的字段名无统一标准：
# reasoning_content（阿里云 MaaS）/ reasoning（DeepSeek 官方、OpenRouter 归一化后）
# / thinking（部分中转网关）。三处判定（诊断计数、增量透传、空响应归因）共用本表，
# 避免新增一种形状时漏改其中一处。
REASONING_DELTA_KEYS = ("reasoning_content", "reasoning", "thinking")

# V3.7.25：流式模式三态。stream 是传输层参数而非模型能力（OpenRouter 440 个模型的
# supported_parameters 无一列出 stream），故不存在「模型是否支持流式」的可查字段。
# auto = 先请求 SSE，若上游 200 但返回一次性 JSON 则同轮降级解析（不换 Key、不二次计费）；
# on = 强制 SSE，上游非 SSE 时明确报错；off = 前端直接走非流式端点（后端不参与）。
STREAM_MODES = ("auto", "on", "off")


def normalize_stream_mode(value: Any) -> str:
    """把任意输入归一化为三态流式模式，非法值回落 auto。"""
    mode = str(value or "").strip().lower()
    return mode if mode in STREAM_MODES else "auto"


def _extract_reasoning_from_mapping(mapping: Any) -> str:
    """从 delta/message 映射中按 SSOT 字段表取思考文本，取首个非空字符串。"""
    if not isinstance(mapping, dict):
        return ""
    for key in REASONING_DELTA_KEYS:
        value = mapping.get(key)
        if isinstance(value, str) and value:
            return value
    return ""


def _sanitize_extra_body(extra_body: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """原样透传 extra_body，仅丢弃确认无语义的脏字段。"""
    if not isinstance(extra_body, dict):
        return {}

    sanitized: Dict[str, Any] = {}
    dropped_keys: List[str] = []

    for raw_key, value in extra_body.items():
        key = str(raw_key or "").strip()
        if not key:
            continue
        if key in INVALID_EXTRA_BODY_KEYS:
            dropped_keys.append(key)
            continue
        sanitized[key] = value

    if dropped_keys:
        logger.info("Dropped unsupported agent extra_body keys: %s", ", ".join(sorted(set(dropped_keys))))

    return sanitized


def _sanitize_temperature(value: Any) -> float:
    """V3.7.8：temperature 统一 clamp 到 [0, 1.99]。"""
    try:
        v = float(value)
    except (TypeError, ValueError):
        return 1.0
    return max(0.0, min(v, 1.99))


def _coerce_content_text(raw: Any) -> str:
    if isinstance(raw, str):
        return raw

    if isinstance(raw, list):
        fragments: List[str] = []
        for piece in raw:
            if isinstance(piece, str):
                if piece.strip():
                    fragments.append(piece)
                continue

            if isinstance(piece, dict):
                text_value = str(piece.get("text") or piece.get("content") or "").strip()
                if text_value:
                    fragments.append(text_value)
        return "\n".join(fragments).strip()

    return ""


# 常见网关包装层：真正的 OpenAI 响应可能被包在 data / result / response / output 里
_CHAT_ENVELOPE_KEYS = ("data", "result", "response", "output")


def _unwrap_chat_envelope(payload: Dict[str, Any], depth: int = 0) -> Dict[str, Any]:
    """剥离网关包装层，返回真正含 choices 的那一层。"""
    if not isinstance(payload, dict):
        return {}
    if isinstance(payload.get("choices"), list):
        return payload
    if depth >= 3:
        return payload

    for key in _CHAT_ENVELOPE_KEYS:
        inner = payload.get(key)
        if isinstance(inner, dict):
            unwrapped = _unwrap_chat_envelope(inner, depth + 1)
            if isinstance(unwrapped.get("choices"), list):
                return unwrapped
    return payload


def _extract_assistant_reply(payload: Dict[str, Any]) -> str:
    payload = _unwrap_chat_envelope(payload)
    choices = payload.get("choices")
    if isinstance(choices, list) and choices:
        first = choices[0] if isinstance(choices[0], dict) else {}
        message_data = first.get("message") if isinstance(first, dict) else None

        if isinstance(message_data, dict):
            text = _coerce_content_text(message_data.get("content"))
            if text:
                return text

        delta_data = first.get("delta") if isinstance(first, dict) else None
        if isinstance(delta_data, dict):
            text = _coerce_content_text(delta_data.get("content"))
            if text:
                return text

        text = _coerce_content_text(first.get("text") if isinstance(first, dict) else "")
        if text:
            return text

    output_text = _coerce_content_text(payload.get("output_text"))
    if output_text:
        return output_text

    direct_text = _coerce_content_text(payload.get("text"))
    if direct_text:
        return direct_text

    return ""


def _extract_tool_calls(payload: Dict[str, Any]) -> Optional[List[Dict[str, Any]]]:
    """从上游 LLM 响应中提取 tool_calls（OpenAI Function Calling 格式）。"""
    payload = _unwrap_chat_envelope(payload)
    choices = payload.get("choices")
    if not isinstance(choices, list) or not choices:
        return None

    first = choices[0] if isinstance(choices[0], dict) else {}
    message_data = first.get("message") if isinstance(first, dict) else None
    if not isinstance(message_data, dict):
        return None

    raw_tool_calls = message_data.get("tool_calls")
    if not isinstance(raw_tool_calls, list) or not raw_tool_calls:
        return None

    # 标准化 tool_calls 格式，过滤无效条目
    result = []
    for tc in raw_tool_calls:
        if not isinstance(tc, dict):
            continue
        func = tc.get("function", {})
        tc_id = str(tc.get("id") or "").strip()
        tc_name = str(func.get("name") or "").strip()
        # 过滤空 id 或空 name 的无效 tool_call
        if not tc_id or not tc_name:
            logger.warning("Skipping invalid tool_call: id=%r, name=%r", tc_id, tc_name)
            continue
        result.append({
            "id": tc_id,
            "type": str(tc.get("type") or "function"),
            "function": {
                "name": tc_name,
                "arguments": str(func.get("arguments") or "{}"),
            },
        })

    return result if result else None


def _extract_reply_and_tools(payload: Dict[str, Any]) -> Tuple[str, Optional[List[Dict[str, Any]]]]:
    """从上游 LLM 响应中同时提取文本回复和 tool_calls。"""
    reply = _extract_assistant_reply(payload)
    tool_calls = _extract_tool_calls(payload)
    return reply, tool_calls


def describe_empty_upstream(payload: Any) -> str:
    """上游返回 200 但取不到内容时，生成可自诊断的原因摘要。"""
    if not isinstance(payload, dict):
        return f"上游响应不是 JSON 对象（实际类型 {type(payload).__name__}）。"

    inner = _unwrap_chat_envelope(payload)
    choices = inner.get("choices")
    choice_count = len(choices) if isinstance(choices, list) else 0

    finish_reason = ""
    content_repr = "缺失"
    reasoning_len = 0
    if choice_count:
        first = choices[0] if isinstance(choices[0], dict) else {}
        finish_reason = str(first.get("finish_reason") or "")
        message = first.get("message") if isinstance(first.get("message"), dict) else {}
        raw_content = message.get("content")
        if raw_content is None:
            content_repr = "null"
        elif isinstance(raw_content, str):
            content_repr = "空字符串(len=0)" if not raw_content else f"len={len(raw_content)}"
        else:
            content_repr = type(raw_content).__name__
        reasoning = _extract_reasoning_from_mapping(message)
        if isinstance(reasoning, str):
            reasoning_len = len(reasoning)

    usage = inner.get("usage") if isinstance(inner.get("usage"), dict) else {}
    completion_tokens = usage.get("completion_tokens", "?")

    facts = (
        f"choices={choice_count}；finish_reason={finish_reason or '-'}；"
        f"content={content_repr}；reasoning_len={reasoning_len}；"
        f"completion_tokens={completion_tokens}；顶层键={sorted(payload.keys())[:8]}"
    )

    if finish_reason == "length":
        hint = "推理过程耗尽了 max_tokens，正文未产出。请调大 max_tokens，或改用非推理模型。"
    elif finish_reason == "content_filter":
        hint = "上游内容安全策略拦截了本次回复，请调整提问内容。"
    elif choice_count == 0:
        hint = "上游未返回任何 choices：通常是 base_url / model 与上游不匹配，或网关内部报错。"
    elif reasoning_len > 0 and content_repr in ("null", "空字符串(len=0)"):
        hint = "上游只返回了 reasoning_content（推理过程），没有正文：请换用非推理模型或调大 max_tokens。"
    elif content_repr == "缺失":
        hint = "上游响应缺少 message.content，可能不是 OpenAI 兼容的 chat/completions 结构。"
    else:
        hint = "上游返回了空内容，请检查模型是否支持 chat/completions 以及 extra_body 是否被上游忽略。"

    return f"上游响应诊断：{facts}。{hint}"


def _safe_json(response: httpx.Response) -> Any:
    """尽力把响应体解析成 JSON；解析失败返回 None（错误分支不应因解析再抛一次）。"""
    try:
        return response.json()
    except Exception:
        return None


# 这些原文等于没说：FastAPI 的默认 404 体就是 {"detail": "Not Found"}
_GENERIC_NOT_FOUND_MESSAGES = {
    "not found",
    "404 not found",
    "the requested url was not found on the server.",
    "the requested resource was not found.",
}


def _extract_error_message(payload: Any, limit: int = 120) -> str:
    """从上游错误响应里取出「一句人话」。"""
    if isinstance(payload, str):
        text = payload.strip()
        return text[:limit] if text else ""
    if not isinstance(payload, dict):
        return ""

    candidates: List[Any] = []
    err = payload.get("error")
    if isinstance(err, dict):
        candidates.extend([err.get("message"), err.get("detail")])
    elif isinstance(err, str):
        candidates.append(err)

    # detail 必须排在 title 之前：NVIDIA 的 title 恒为 "Not Found"
    candidates.extend([payload.get("message"), payload.get("detail"), payload.get("title")])

    errors = payload.get("errors")
    if isinstance(errors, list):
        for item in errors[:2]:
            if isinstance(item, dict):
                candidates.extend([item.get("message"), item.get("detail")])
            elif isinstance(item, str):
                candidates.append(item)

    for candidate in candidates:
        text = str(candidate or "").strip()
        if text:
            return text[:limit]
    return ""
