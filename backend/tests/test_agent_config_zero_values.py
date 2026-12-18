"""Agent 配置 temperature / top_p 显式 0.0 不被折叠为默认值的回归测试。

背景：`0.0 or DEFAULT` 在 Python 中会把合法值 0.0（确定性输出）当作缺省，
导致 GET/POST /api/agent/user-config 回显错误、provider 回退忽略管理员设置的 0.0。
"""

import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from api.agent_chat import db as agent_db
from api.agent_chat import routes as agent_routes
from api.agent_chat.schemas import AgentUserConfigUpdateRequest


def _runtime(temperature=0.0, top_p=0.0):
    return {
        "base_url": "https://example.com/v1",
        "model": "demo-model",
        "model_source": "provider",
        "model_locked": False,
        "available_models": [],
        "timeout_seconds": 45,
        "max_tokens": 1024,
        "temperature": temperature,
        "top_p": top_p,
        "api_key_source": "missing",
        "has_personal_key": False,
    }


def test_get_user_config_preserves_zero_temperature(monkeypatch):
    monkeypatch.setattr(agent_routes, "_resolve_effective_agent_runtime_sync", lambda username: _runtime())
    monkeypatch.setattr(
        agent_routes,
        "_read_agent_user_config_row_sync",
        lambda username: {"temperature": 0.0, "top_p": 0.0},
    )
    monkeypatch.setattr(
        agent_routes,
        "_get_agent_provider_config_sync",
        lambda: {"temperature": 0.0, "top_p": 0.0},
    )

    result = asyncio.run(
        agent_routes.get_agent_user_config(session={"username": "alice", "role": "registered"})
    )
    effective = result["data"]["effective"]
    personal = result["data"]["personal"]

    assert effective["temperature"] == 0.0
    assert personal["temperature"] == 0.0
    assert personal["top_p"] == 0.0


def test_update_user_config_preserves_zero_temperature(monkeypatch):
    monkeypatch.setattr(agent_routes, "_upsert_agent_user_config_sync", lambda username, updates, updated_by: {"ok": True})
    monkeypatch.setattr(agent_routes, "_resolve_effective_agent_runtime_sync", lambda username: _runtime())

    payload = AgentUserConfigUpdateRequest(temperature=0.0)
    result = asyncio.run(
        agent_routes.update_agent_user_config(
            payload=payload,
            session={"username": "alice", "role": "registered"},
        )
    )
    assert result["data"]["effective"]["temperature"] == 0.0


def test_provider_zero_temperature_is_not_collapsed_to_default(monkeypatch):
    """用户未覆盖时，provider 显式配置的 0.0 必须生效（不能回落到 DEFAULT）。"""

    class _FakeConn:
        def execute(self, *args, **kwargs):
            return self

        def fetchone(self):
            return None

    class _FakeCtx:
        def __enter__(self):
            return _FakeConn()

        def __exit__(self, *args):
            return False

    provider = {
        "base_url": "https://example.com/v1",
        "model": "demo-model",
        "available_models": [],
        "system_prompt": "",
        "timeout_seconds": 45,
        "max_tokens": 1024,
        "temperature": 0.0,
        "top_p": 0.0,
        "extra_body": None,
        "stream_mode": "auto",
    }
    monkeypatch.setattr(agent_db, "_get_agent_provider_config_sync", lambda: provider)
    monkeypatch.setattr(
        agent_db,
        "_resolve_agent_api_key_sync",
        lambda: {"key_name": "env", "key_value": "k", "key_values": ["k"], "updated_at": "", "source": "env"},
    )
    monkeypatch.setattr(agent_db, "_read_agent_user_config_row_sync", lambda username: {})
    monkeypatch.setattr(agent_db, "_db_connection", lambda: _FakeCtx())

    effective = agent_db._resolve_effective_agent_runtime_sync("alice")
    assert effective["temperature"] == 0.0
    assert effective["top_p"] == 0.0
