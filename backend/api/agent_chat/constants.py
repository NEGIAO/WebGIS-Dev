"""
Agent Chat 模块常量、配置键名。

L1 默认经统一 loader（config）读取，可被根 .env 调整；
运行时以 L2（Admin + system_config）覆盖为准，见 db.py。
"""

import logging
from typing import Any, List

from config import get_bool, get_float, get_int, get_settings, get_str

logger = logging.getLogger(__name__)

AGENT_API_KEY_PRIMARY = "agent_api_key"

DEFAULT_AGENT_BASE_URL = get_settings().agent_base_url
DEFAULT_AGENT_MODEL = get_settings().agent_model
DEFAULT_AGENT_SYSTEM_PROMPT = get_str(
    "AGENT_SYSTEM_PROMPT",
    "You are the WebGIS assistant. Reply in concise Chinese unless the user asks for another language.",
).strip()
DEFAULT_AGENT_TIMEOUT_SECONDS = get_int("AGENT_TIMEOUT_SECONDS", 90, minimum=5, maximum=360)
# V3.7.8：思考型模型（qwen4-max / deepseek-v4.1 等）思考+正文共享 max_tokens 预算，
# 32768 对重度推理偏紧——默认与上限同步上调（配额折算按实际 usage，无资费风险）
DEFAULT_AGENT_MAX_TOKENS = get_int("AGENT_MAX_TOKENS", 65536, minimum=1, maximum=131072)
DEFAULT_AGENT_TEMPERATURE = get_float("AGENT_TEMPERATURE", 1.0, minimum=0.0, maximum=2.0)
DEFAULT_AGENT_TOP_P = get_float("AGENT_TOP_P", 0.95, minimum=0.0, maximum=1.0)
DEFAULT_AGENT_EXTRA_BODY = {}

# 调用方 override_base_url 安全护栏（详见 Docs/TODO/archive/agent-override-key-leak-plan.md）：
# 白名单留空 = 不限制服务商域名（保留「个人 Key 接任意 OpenAI 兼容服务商」能力），
# 但成对 Key 校验与私网/回环拒绝恒生效，二者不受本开关影响。
AGENT_ALLOWED_BASE_URL_HOSTS: List[str] = [
    piece.strip().lower().rstrip(".")
    for piece in str(get_str("AGENT_ALLOWED_BASE_URL_HOSTS", "") or "").replace(";", ",").split(",")
    if piece.strip()
]
AGENT_ALLOW_INSECURE_BASE_URL = get_bool("AGENT_ALLOW_INSECURE_BASE_URL")

CONFIG_KEY_BASE_URL = "agent_base_url"
CONFIG_KEY_MODEL = "agent_model"
CONFIG_KEY_AVAILABLE_MODELS = "agent_available_models"
CONFIG_KEY_SYSTEM_PROMPT = "agent_system_prompt"
CONFIG_KEY_TIMEOUT_SECONDS = "agent_timeout_seconds"
CONFIG_KEY_MAX_TOKENS = "agent_max_tokens"
CONFIG_KEY_TEMPERATURE = "agent_temperature"
CONFIG_KEY_TOP_P = "agent_top_p"
CONFIG_KEY_EXTRA_BODY = "agent_extra_body"
# V3.7.25：管理员侧流式默认值（user 偏好为 default 时继承此值）。
# 纯常量而非 get_str：该值是 system_config L2 键，不新增 env 配置项。
CONFIG_KEY_AGENT_STREAM_MODE = "agent_stream_mode"

# 默认 AI 专属配置键（管理员配置，前端默认使用的免费共享通道）
# 独立于额度通道（agent_*），严禁继承 magpie 的 extra_body / timeout / max_tokens
CONFIG_KEY_DEFAULT_AI_API_KEY = "default_ai_api_key"
CONFIG_KEY_DEFAULT_AI_BASE_URL = "default_ai_base_url"
CONFIG_KEY_DEFAULT_AI_MODEL = "default_ai_model"
CONFIG_KEY_DEFAULT_AI_TIMEOUT_SECONDS = "default_ai_timeout_seconds"
CONFIG_KEY_DEFAULT_AI_MAX_TOKENS = "default_ai_max_tokens"
CONFIG_KEY_DEFAULT_AI_EXTRA_BODY = "default_ai_extra_body"

# 免费共享通道专用默认值：较短超时避免限流/排队时干等 2 分钟
DEFAULT_AI_TIMEOUT_SECONDS = 35
DEFAULT_AI_MAX_TOKENS = 16384

USER_CONFIG_TABLE = "agent_user_config"
