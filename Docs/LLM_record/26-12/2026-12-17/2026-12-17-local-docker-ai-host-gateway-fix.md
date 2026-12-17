# 2026-12-17 本地 Docker AI 助手宿主网关联调修复

> **版本归并说明（V3.7.40）**：本日志保留过程编号 V3.7.40 作追溯，正式版本号已按用户指令统一归并为 **V3.7.40**（本批暂存区唯一版本）。

## 日期与时间

2026-12-17 18:20（UTC+8）

## 任务等级

L2 常规（本地开发配置 + 后端安全护栏判定 + 测试/文档同步）

## 问题分析（核心症状 → 根本原因 → 受影响模块）

- **核心症状**：本地 AI 助手填写个人 Key（`magpie`）、Base URL `http://127.0.0.1:3425/v1`、模型 `workbuddy-ai/hy4flash-free` 后，先报 `400 override_base_url 必须使用 https://（明文 http 会在链路上暴露 API Key）`，打开开关后又报 `请求失败：ConnectError: All connection attempts failed`。模型列表加载同样失败。
- **根本原因 1（400）**：`backend/api/agent_chat/utils.py::_validate_override_base_url` 规定 http 明文仅当 `AGENT_ALLOW_INSECURE_BASE_URL=true` 且 host 为回环地址时放行；`deploy/.env.local` 缺少该 key（含显式 false/未配置时走 catalog 默认 false），故请求在保存配置与模型列表加载阶段即被拒绝。
- **根本原因 2（502 ConnectError）**：本地后端实际由 `webgis-api` Docker 容器提供（`docker ps`: `negiao/webgis:latest`，`0.0.0.0:7860->7860/tcp`），容器内 `127.0.0.1:3425` 指向容器自身而非宿主。经容器内 `uv run python -c "httpx.get(...)"` 实测：`http://127.0.0.1:3425/v1/models` → `ConnectError [Errno 111] Connection refused`，`http://host.docker.internal:3425/v1/models` → 200。
- **根本原因 3（host alias 被护栏拒绝）**：`core.net_guard.is_loopback_host` 仅识别 `localhost` / 本机 IP 字面量，未识别 Docker Desktop 的宿主别名 `host.docker.internal`，导致换成正确地址后仍无法通过「http 明文仅限回环」判定。
- **受影响模块**：本地开发配置 `deploy/.env.local`、后端出站安全护栏 `core/net_guard.py`、Agent 配置写入与模型列表/聊天端点、后端结构树、版本文档；生产环境与 `deploy/.env` 不受影响。

## 修改内容

1. `deploy/.env.local`：新增（显式打开）`AGENT_ALLOW_INSECURE_BASE_URL=true`，并注释说明 Docker 后端须用 `host.docker.internal` 指向宿主网关；生产 `deploy/.env`、`deploy/.env.example` 保持 false。
2. `backend/core/net_guard.py`：`LOCAL_HOSTNAMES` 增加 `host.docker.internal`，使 `is_loopback_host()` 与 `is_disallowed_host()` 将其按回环 host 处理；`normalize_host()` 的大小写/尾点归一一并生效（`HOST.DOCKER.INTERNAL.` 亦可识别）。
3. `backend/tests/test_net_guard.py`（新增）：验证 `host.docker.internal` 与大小写/尾点形式被识别为回环，外部域名 `example.com` 不被误放行。
4. 文档同步：`README.md` 三处与版本表升至 V3.7.40；`Docs/Guide/CHANGELOG.md` 增加 V3.7.40 条目；`Docs/Guide/backend-structure.md` 结构树登记新增测试文件。

## 修改原因

- 用户本地开发模式的 AI 助手个人 Key 链路完全不可用（保存配置 400、聊天 502），需要最小范围修复且不能削弱生产安全基线。
- `.env.local` 是本地开发配置 SSOT；`host.docker.internal` 是 Docker Desktop 标准宿主别名；在已有 `AGENT_ALLOW_INSECURE_BASE_URL=true` 条件下将其归入回环语义，与既有「明文 http 仅限回环」设计一致，不扩大公网 http 放行面。

## 影响范围

- 鉴权：个人 Agent 配置写入仍为账号级（`require_account`），游客继续 403 `ACCOUNT_REQUIRED`。
- 出站安全：https 强制、成对 Key 校验、私网 IP/本机名拦截、DNS 复判、可选 host 白名单均不变；`host.docker.internal` 仅被识别为回环，非外形域名 `example.com` 不会获得 http 放行。
- 部署：`deploy/.env`（生产）与 `.env.example` 默认值保持 `AGENT_ALLOW_INSECURE_BASE_URL=false`，HF / Docker 生产行为不变。

## 解决方案

- 方案 A（采用）：`.env.local` 打开本地开关 + `net_guard` 识别 Docker 宿主别名，配合用户把 Base URL 改为 `http://host.docker.internal:3425/v1`。最小改动、语义清晰、可回归。
- 方案 B（不选）：全局放宽 `_validate_override_base_url` 允许任意 http。会削弱生产 fail-closed 安全设计，违反 Force_command 安全基线。
- 方案 C（不选）：改用宿主机直接跑后端。与用户既有 Docker 开发工作流不符，改动面大。

## 测试方案

### Agent 已执行

- `backend/tests/test_net_guard.py`：先写失败测试（RED：`is_loopback_host("host.docker.internal")` 返回 False），再修改 `net_guard.py`（GREEN：2 passed）。
- 后端全量：`APP_ENV=development PYTHONPATH=. uv run --offline python -m pytest -q` → **417 passed + 24 subtests passed**。
- 门禁：`CheckVersionConsistency` ✅ V3.7.40 三处一致 / `CheckStructureTree` ✅ / `CheckDocumentation` ✅ 125/125 / `CheckConfigRegistry` ✅ / `CheckDomainDeps` ✅ / `CheckVueParadigm` ✅ / `CheckUiConventions` ✅。
- 容器内外网实测（只读诊断）：容器内 `127.0.0.1:3425` ConnectError；`host.docker.internal:3425` 200。
- 端到端 HTTP 实测（管理员账号本地会话）：
  - `POST /api/agent/user-config` `{base_url: http://host.docker.internal:3425/v1, api_key: magpie, model: workbuddy-ai/hy4flash-free}` → 200，`api_key_source=user-personal`。
  - `GET /api/agent/models` 同覆盖参数 → 200，`source=upstream`（模型列表正常加载）。
  - `POST /api/agent/chat/completions` 同覆盖参数 + `message=ping` → 200，模型 `workbuddy-ai/hy4flash-free` 正常回复。
- **未重跑前端 Vitest/typecheck**（本轮未改前端源码）。

### 待用户实机验证

- 刷新前端 AI 助手设置面板，Base URL 填 `http://host.docker.internal:3425/v1`，API Key 填 `magpie`，模型选 `workbuddy-ai/hy4flash-free`，保存后发起对话。
- 确认模型列表不再报 400，聊天不再报 `ConnectError`。

## 变更文件清单

| 文件 | 说明 |
|---|---|
| `deploy/.env.local` | 本地 AI 助手调试开关与 Docker 宿主网关注释 |
| `backend/core/net_guard.py` | `LOCAL_HOSTNAMES` 增加 `host.docker.internal` |
| `backend/tests/test_net_guard.py` | 新增回环 host 判定回归测试 |
| `Docs/Guide/backend-structure.md` | 结构树登记新增测试文件 |
| `README.md` | 版本号三处 + 版本表升至 V3.7.40 |
| `Docs/Guide/CHANGELOG.md` | 新增 V3.7.40 条目 |
| 本日志 | 完整问题分析、实施与验证记录 |

## 遗留与风险

- 前端 `personalConfig.ts` 在后端保存失败时仍乐观设置“个人 Key 已启用”并清空 Key 输入框（游客 403 或模型列表失败时状态显示不准确），属独立前端状态一致性问题，**未在本任务内修改**；建议后续单独 L2 修复。
- `host.docker.internal` 进入 `LOCAL_HOSTNAMES` 属于回环语义扩展；仅在 `AGENT_ALLOW_INSECURE_BASE_URL=true`（默认 false）时影响 http 明文放行，生产默认行为不变。
- 本轮未改生产配置与部署工作流，未执行 Git 写操作。

## 🔁 交接块

- **本次版本**：V3.7.40（2026-12-17）
- **任务等级**：L2
- **一句话结论**：修复本地 Docker 开发模式 AI 助手无法连接宿主网关的问题，400 护栏与 502 ConnectError 均消失，端到端实测 200。
- **改动文件**：见「变更文件清单」。
- **日志路径**：Docs/LLM_record/26-12/2026-12-17/2026-12-17-local-docker-ai-host-gateway-fix.md
- **门禁结果**：版本 ✅ / 结构树 ✅ / 文档 ✅ / 配置登记 ✅ / 域依赖 ✅ / Vue 范式 ✅ / UI 约定 ✅；后端 pytest 417 passed + 24 subtests。
- **待用户操作**：前端 AI 助手设置中把 Base URL 改为 `http://host.docker.internal:3425/v1` 并重新保存（若自动回填仍是旧值）；刷新页面后验证对话。
- **遗留与风险**：前端个人 Key 保存失败后的乐观状态显示待修；生产配置未变；未执行 Git 写操作。
- **下一步建议**：若用户希望彻底消除“个人 Key 已启用”误显示，按 V3.7.41 单独修复 `personalConfig.ts` 的保存失败回滚。

**Commit message**：

```text
V3.7.40

summary:
修复本地 Docker 开发模式 AI 助手无法连接宿主 OpenAI 兼容网关

1、- deploy/.env.local 开启 AGENT_ALLOW_INSECURE_BASE_URL 并注释 Docker 宿主网关用法，生产 .env 保持 false
2、- core/net_guard 将 host.docker.internal 识别为回环 host，允许本地 http 网关通过成对 Key 安全护栏
3、- 新增 test_net_guard.py 回环 host 回归（先 RED 后 GREEN），后端全量 417 passed + 24 subtests
4、- README/CHANGELOG/后端结构树同步 V3.7.40，端到端实测 user-config/models/chat 均 200
```
