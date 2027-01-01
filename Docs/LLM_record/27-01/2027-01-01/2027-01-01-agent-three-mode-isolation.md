# 2027-01-01 Agent 三模式隔离、独立渠道参数与错误切换重试

> 状态：已完成实现并通过本地自动化验证（未 push，未动 `vpn.negiao.cn`）

## 背景与根因

用户明确了 `WebGIS-Dev` 实际存在三种 Agent 模式：
1. **个人直连**（用户自带 API Key）：已于前一批改为「浏览器直连优先 + CORS/网络失败自动回退 HF Space 代理」。
2. **免费共享**（`default-ai`，不扣额度）：当前接 NVIDIA 免费 API（经 HF Space 转发），易限流、排队、冷启动慢。
3. **高速额度**（`proxy`，按 token 扣额度）：当前接东京 `NEGIAO-JP` 的 `magpie` 多渠道混合（`ai.negiao.cn`，经 HF Space 转发）。

排查定位到 4 个核心耦合缺陷：
1. **`default_ai` 配置串味 Bug**：`backend/api/agent_chat/db.py` 的 `_get_default_ai_config_sync()` 强行读取了额度通道的 `CONFIG_KEY_EXTRA_BODY`，导致给 `magpie` 配置的思考开关（如 `enable_thinking`）原样灌进 NVIDIA 免费接口，触发慢思考或参数不兼容。
2. **无独立超时 / `max_tokens`，且流式读超时硬编码下限 120s**：`upstream_stream.py` 写了 `read=float(max(int(timeout_seconds), 120))`，即使免费通道设了 35s 超时，实际也会干等 2 分钟。
3. **免费渠道失败缺乏清晰引导**：免费模式遇 429 / 超时 / 报错后，只有原地重试或打开配置，无法一键切到高速额度模式重试（且不能静默自动扣额度）。
4. **三模式 UI 命名与切换割裂**：`routing.ts` 中两种托管模式均写为「经后端代理转发」，`ChatServiceStatus` 仅提供二态来回切换按钮，不易一眼分辨「免费共享 / 高速额度 / 个人直连」。

## 改造方案

1. **后端彻底拆开两个托管渠道的 L2 配置**（纯 `system_config` 键，不新增 env）：
   - `constants.py`：新增 `CONFIG_KEY_DEFAULT_AI_TIMEOUT_SECONDS`、`CONFIG_KEY_DEFAULT_AI_MAX_TOKENS`、`CONFIG_KEY_DEFAULT_AI_EXTRA_BODY`，以及默认常量 `DEFAULT_AI_TIMEOUT_SECONDS = 35`、`DEFAULT_AI_MAX_TOKENS = 16384`。
   - `db.py`：`_get_default_ai_config_sync()` 不再读取 `CONFIG_KEY_EXTRA_BODY`，改读独立的 `default_ai_*` 键（缺省 `{}` / `35` / `16384`）；`_set_default_ai_config_sync()` 支持可选写入这 3 个字段。
   - `schemas.py` / `routes_config.py` / `routes_chat.py`：补齐接口读写与回显（保持仅传 `{api_key, base_url, model}` 完全向后兼容）；`default-proxy` 与 `default-proxy/stream` 改用独立 `default_config` 的 `timeout_seconds` / `max_tokens` / `extra_body`。
   - `upstream_stream.py`：流式 `read` 超时尊重调用方 `timeout_seconds`（clamp `[10, 360]`），不再强行抬到 `120s`。
   - 管理后台默认 AI 表单同步补充这 3 个可选字段。
2. **三模式路由与 UI 清晰化（不硬编码厂商名）**：
   - `routing.ts`：新增显式 `switchRoutingMode(target: 'default-ai' | 'proxy' | 'personal')`（保留 `toggleRoutingMode()` 向后兼容），区分「免费共享 / 高速额度 / 个人直连」状态文案。
   - `ChatServiceStatus.ts` / `.vue`：升级模式胶囊为简洁的 **3 选 1 切换弹层**（无个人 Key 时点击「个人直连」引导打开配置面板；使用 Lucide 图标、主题令牌、触控区 ≥40px）。
   - 同步 `zh-CN` / `en-US` 文案。
3. **免费模式失败一键切到高速额度重试（不静默扣费）**：
   - `useChatOrchestrator.ts`：错误气泡记录发生时的 `errorMode`；新增 `handleSwitchAndRetry(msgIndex)`，切换至 `proxy` 后重发对应用户消息。
   - `ChatMessageList.vue` / `ChatPanelContent.vue`：当错误发生于 `default-ai` 且未处于 loading 时，在错误操作条提供「切到高速额度重试」按钮。

## 验收标准

- 不改动 `vpn.negiao.cn`，不执行 `git push`。
- 新增/更新后端单测（验证 `default_ai` 不再继承 `CONFIG_KEY_EXTRA_BODY`、支持独立 `timeout_seconds`/`max_tokens`/`extra_body`、流式 `read` 超时不再强制 120s）。
- 新增/更新前端单测（验证三模式文案与切换、`switchRoutingMode` 语义、不污染既有 `streamPolicy`）。
- 跑通 `pytest`、`typecheck`、`eslint`、`vitest` 及全部 8 项仓库一致性门禁。

## 实际变更与验证结果

### Automated Verified
- **后端 pytest**：
  - `test_agent_stream.py` → **49 passed**（含 `default_ai` 与 `CONFIG_KEY_EXTRA_BODY` 彻底隔离断言、自定义 `default_ai_*` 读取断言、流式 `read` 超时尊重 `timeout_seconds=35` 断言）。
  - 相关回归集（`test_agent_performance` / `test_agent_map_context` / `test_agent_config_zero_values` / `test_fullstack_audit_20261224` / `test_phase5_backend_perf`）在上一轮其余 65 条均通过（唯一失败为新增测试未局部 import `upstream`，修复后 `test_agent_stream.py` 全过 49/49）。
- **前端检查**：
  - `npm run typecheck` → **0 errors**
  - `npx eslint <本次修改的 11 个文件> --max-warnings=0` → **0 errors, 0 warnings**
  - `npx vitest run tests/agent-config/ tests/auth/agentStream401.test.ts tests/ui/chatEnhancements.test.ts tests/ui/chatWelcomeRebuild.test.ts` → **11 files / 54 passed**（含 `switchRoutingMode` 三模式切换断言）。
- **仓库一致性门禁（8/8 全部通过）**：`CheckStructureTree`（1122/1122）、`CheckDocumentation`（224/224, TODO 48/48）、`CheckConfigRegistry`、`CheckDomainDeps`（0）、`CheckVueParadigm`（94）、`CheckUiConventions`（z-index=0, hex=168/169）、`CheckVersionConsistency`（V3.7.66）、`CheckArchGuardrails`（TS>700=23/23, PY>850=2/2）。

### Needs Real-Device / Manual Verification
- 推送部署后，在管理 API `/api/admin/agent/default-ai-config` 为免费共享通道（NVIDIA）按需设置独立 `timeout_seconds`（默认 35s）、`max_tokens`（默认 16384）及 `extra_body`（默认 `{}`，不再受额度通道影响）。
- 实测聊天面板顶部模式胶囊的三模式弹层（`免费共享` / `高速额度` / `个人直连`），确认点击「个人直连」无 Key 时正确跳转配置面板，以及手机触屏 44px 行高手感。
- 模拟免费共享模式超时/429，验证错误气泡旁「切到高速额度重试」能切换至额度模式并重发原问题，且未发生静默扣额。
