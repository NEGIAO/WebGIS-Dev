# Agent 流式请求挂起排查（NVIDIA 模型 ReadTimeout）

- **日期**：2026-12-23
- **现象**：前端 `POST /api/agent/chat/default-proxy/stream` 一直处于 `(待处理)` / `正在连接模型...`，后端日志显示 `200` 但长期无内容返回。
- **状态**：已完成（根因已实测确认；健壮性修复已通过 81 项后端 Agent 单测）

---

## 一、实测根因

### 1.1 直接根因（上游模型本身挂起）
从 `webgis-api` 容器日志中捕获到：
- `10:37:59` 发起的请求在 `10:39:59`（整 120s）触发 `ReadTimeout`：`https://integrate.api.nvidia.com/v1/chat/completions`。
- `10:40:50` 发起的请求在 `10:42:50`（整 120s）再次触发 `ReadTimeout`。
- 随后立即触发 `all candidates failed with transport errors; retrying once (pass 1)`，又等待 120s。

在容器内隔离变量分段直连实测（不打印任何 API Key，超时 12s）：
- `nvidia/nemotron-3.5-bolt-e4b`（当前 `default_ai_model`）：
  - `A_minimal_stream`（新 client、无 `extra_body`）：`ReadTimeout after 13.30s`
  - `B_with_limits_stream`（新 client + 连接池参数）：`ReadTimeout after 13.42s`
  - `C_with_extra_body_stream`（带 `extra_body` + `max_tokens=65536`）：`ReadTimeout after 12.81s`
  - `D_minimal_nonstream`（最简非流式）：`ReadTimeout after 13.37s`
- 同网关同 Key 对照模型：
  - `qwen/qwen4-35b-a3b`：**HTTP 200（1.56s）**，正常返回 `"OK"`
  - `z-ai/glm-5.3-flash`：**HTTP 200（1.76s）**，正常返回
  - `google/gemma-3-12b-it`：HTTP 404（1.37s，当前账号未开通该模型）

结论：**并非**此前连接池/路由重构导致的故障，而是当前管理员配置的默认模型 `nvidia/nemotron-3.5-bolt-e4b` 在 NVIDIA 侧无响应超时。

### 1.2 暴露出的后端健壮性问题
1. `_iter_upstream_chat_events` 将 `httpx.ReadTimeout` 与连接复位等同对待，触发整轮传输重试（`120s × 2 = 240s` 卡死）。
2. 流式 `read` 超时下限为 `120s`，高于配置的 `agent_timeout_seconds=45s`，上游死锁时前端等待过久。
3. 三个流式端点在等待上游首包期间未发送任何 SSE 注释帧，浏览器 DevTools 一直显示 `(待处理)` 而非 `200`。

---

## 二、修复方案

- **`backend/api/agent_chat/upstream.py`**：
  - 将 `httpx.ReadTimeout` 从整轮重试（`had_transport_error = True`）中排除；仅对连接/复位类错误（`ConnectError`、`ConnectTimeout`、`RemoteProtocolError`、`ReadError`、`WriteError`、`PoolTimeout`）做整轮重试。
  - 将流式 `timeout.read` 下限由 `120s` 调整为 `60s`（`max(int(timeout_seconds), 60)`），兼顾正常思考停顿与快速失败。
- **`backend/api/agent_chat/routes.py`**：
  - 三个流式端点的 `_event_generator` 在进入上游 await 前先 `yield ": connected\n\n"`（标准 SSE 注释帧，前端按 `startsWith('data:')` 自动忽略），确保浏览器与反代立刻收到 HTTP 200 响应头而非永久 `(待处理)`。
- **`backend/tests/test_agent_performance.py`**：
  - 增加 `ReadTimeout` 不触发整轮重试的回归测试（单次超时直接返回 `error` 事件）。
- **数据库配置不擅自改动**：不修改 `default_ai_model`，将实测可用模型结果反馈给用户由其决定切换。

---

## 三、执行与验证结果

### Automated Verified（已自动化通过）

- `Set-Location backend; uv run pytest tests/test_agent_performance.py tests/test_agent_stream.py tests/test_agent_proxy_ssrf.py tests/test_agent_config_zero_values.py tests/test_agent_map_context.py -q` → **81 passed, 3 subtests passed**（含新增 `test_read_timeout_does_not_trigger_whole_pass_retry`）。
- 实测容器内隔离对比已确认：`nvidia/nemotron-3.5-bolt-e4b` 四组独立请求全部 `ReadTimeout`；同 Key 同网关 `qwen/qwen4-35b-a3b`（1.56s）与 `z-ai/glm-5.3-flash`（1.76s）均正常返回 HTTP 200。

### Needs Manual Action（待人工操作）

- 请在管理后台将「默认 AI 模型」从挂起的 `nvidia/nemotron-3.5-bolt-e4b` 切换为当前可用模型（例如 `qwen/qwen4-35b-a3b` 或 `z-ai/glm-5.3-flash`），或等待 NVIDIA 上游恢复。
- 若 `webgis-api` 容器未开启 `--reload`，重启容器后新的 `ReadTimeout` 防重试与 `: connected\n\n` 首包刷新逻辑生效。
