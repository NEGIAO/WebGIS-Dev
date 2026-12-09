# 2026-12-09 Agent 流式模式统一规范（手动开关 + 运行时能力判定）

> **版本归并说明（2026-12-09 Code Review 收口）**：按用户明确指令，本批暂存区改动（V3.7.25 三态 + 原 V3.7.26 四态两层）统一归并为唯一版本 **V3.7.25**。本日志正文保留原始实施记录不改写，仅作版本号口径收敛；最终统一 Commit message 见 [四态两层日志](./2026-12-09-chat-panel-stream-mode-admin-default.md) 交接块与本次会话交接块。两日志共同作为 V3.7.25 的追溯链。

- **日期与时间**：2026-12-09 11:30
- **任务等级**：L2
- **版本**：V3.7.25（前序文档归并后顺延一个修订号）

---

## 一、问题分析

### 1.1 核心症状

用户报告：AI 代理走后端代理时，同一端点的部分模型「不支持流式输出」，表现为无逐字增量、无思考过程展示。给出待查对象：

- `base_url`: `https://openrouter.ai/api/v1`
- `model`: `meta/muse-ember-1.1:free`

### 1.2 实测事实（关键，决定方案走向）

用所给 Key 对 OpenRouter 实测（结果不写入仓库，Key 已在会话明文暴露，已提示用户轮换）：

| 项 | 实测结果 |
|---|---|
| `/api/v1/models` 全量 | 440 个模型，**没有任何一个**在 `supported_parameters` 中列出 `stream` |
| 该模型元数据 | `reasoning.mandatory=true`、支持 `reasoning`/`include_reasoning`/`reasoning_effort`、端点含 `/chat/completions` |
| `stream:true` 请求 | HTTP **403** `This model is not available in your region.`；换 `openai/gpt-4o-mini` 同样 403，`CF-RAY` 显示 HKG 出口 |

**结论 A**：`stream` 在 OpenAI 兼容协议里是**传输层参数**，不是模型能力位。OpenRouter 官方 API Reference 明确 `stream?: boolean` 属于请求 schema，响应按是否请求 stream 分为 `StreamingChoice`（`delta`）与 `NonStreamingChoice`（`message`）。因此「后端判断模型支不支持流式」这个前提本身不成立——**没有可查的能力字段**。

**结论 B**：本次无法完成该模型的 SSE 帧实测，原因是地域 403，不是模型能力。此项如实标注为 `⚠️ 未验证`，不臆造「支持/不支持」结论。

**结论 C**：用户观察到的「部分模型不流式」，根因收敛到三类，均与「能力判断」无关：
1. 上游忽略 `stream:true` 返回一次性 JSON → 后端 `data_line_count=0` 判零输出、换候选后报 error；
2. 思考增量字段名不匹配（后端只认 `delta.reasoning_content` / `delta.reasoning`）；
3. 上游 HTTP 错误（如本次 403）在 SSE 中被收成 error 事件，前端只显示「请求失败」，掩盖真实成因。

### 1.3 代码现状（已逐行核对）

| 层 | 现状 | 缺陷 |
|---|---|---|
| 前端 `ChatPanelContent.ts:593,700` | 首轮/多轮**无条件**传 `onDelta` | 用户无法关闭流式 |
| 前端 `llmCall.ts:81,116,157` | `if (onDelta)` → 走流式端点 | 开关粒度只有「有无回调」 |
| 前端 `ApiKeysManagementPanel.vue:534` | 存在 `agentConfigDraft.stream` 复选框 | **死字段**：后端 schema 无 `stream`，保存链路不携带，展示用 `agentConfig.stream`（603 行）也无数据来源 |
| 前端 `useAgentConfig.ts:57` | `DEFAULT_AGENT_CONFIG.stream = true` | 同上，从未参与请求 |
| 后端 `schemas.py` | 三个请求模型均无 `stream` 字段 | 无法接收用户意图 |
| 后端 `upstream.py:1322-1328` | `payload["stream"] = True` 硬编码 | 无手动关闭路径 |
| 后端 `upstream.py:1197-1209` | 只认 `reasoning_content` / `reasoning` | 字段归一化面窄 |

### 1.4 受影响模块

前端：`api/backend/agent.ts`、`composables/agentConfig/{configState,llmCall}.ts`、`components/ApiKeysManagementPanel.vue`、locale `admin.ts`。
后端：`api/agent_chat/{schemas,upstream,routes}.py`、`tests/test_agent_stream.py`。

---

## 二、统一规范设计（本次引入的 SSOT）

### 2.1 命名与取值

新增 `streamMode`（后端 snake_case `stream_mode`），三态：

| 值 | 语义 | 行为 |
|---|---|---|
| `auto`（默认） | 运行时能力判定 | 先按流式请求；若上游 200 但返回非 SSE（一次性 JSON），**自动同轮降级**为一次性响应解析，不换 Key、不二次计费 |
| `on` | 手动强制流式 | 恒 `stream:true`；上游非 SSE → 明确报错，不静默降级 |
| `off` | 手动强制非流式 | 前端不走 `/stream` 端点，直接走非流式端点 |

**优先级**：用户显式 `on/off` > `auto`。`auto` 是「探测式判定」而非「模型名查表」——因为协议层不存在可查表。

### 2.2 为什么不在 `/models` 里加 `supports_stream`

1. 实测 440 个模型无一有 `stream` 参数，`supported_parameters` 无法提供该信号；
2. 按模型名硬编码白/黑名单会随上游版本漂移，且同一模型在不同 provider 表现不同（本次 403 即地域相关）；
3. 唯一可靠的判据是**本次请求上游实际返回什么**，故判定放在流式读取循环内，零额外请求、零额外配额消耗。

### 2.3 运行时降级判定规则（后端）

在 `_stream_upstream_chat_events` 读取首个响应帧时判定：

- 若读到 `data:` 前缀 → SSE 流式，走现行逐帧逻辑；
- 若 200 且首帧为完整 JSON（无 `data:` 前缀）→ 上游忽略 stream：
  - `auto` → 解析该 JSON 为一次性响应，产出单个 delta + final + `[DONE]`，记 `stream_fallback=non_sse` 日志；
  - `on` → 产出 error 事件，说明「上游未返回 SSE」。

### 2.4 思考字段归一化（SSOT）

统一常量 `REASONING_DELTA_KEYS = ("reasoning_content", "reasoning", "thinking")`，供 `_stream_has_reasoning` / `_stream_extract_reasoning` 与非流式 `describe_empty_upstream` 共用，消除多处重复判断。

### 2.5 传输层配置说明

- `stream_mode` 属**请求级偏好**，存前端 `localStorage`（键 `chat:streamMode:v1`），不进数据库、不进 `.env`、不进 `catalog.py`——因此**不触发配置登记门禁**。
- 三通道（default-proxy / proxy / completions）请求体统一携带 `stream_mode`；后端 schema 以 `Literal["auto","on","off"]` 约束，非法值回落 `auto`。

---

### 2.6 文件协同关系（L2 多文件改动，Mermaid 图）

```mermaid
flowchart TD
    UI["ApiKeysManagementPanel.vue/.ts<br/>三态下拉 → streamModeRef"]
    POLICY["streamPolicy.ts（SSOT）<br/>auto/on/off + localStorage"]
    STATE["configState.ts<br/>config.streamMode 共享引用"]
    CALL["llmCall.ts<br/>shouldUseStream 判定"]
    BODY["agent.ts<br/>三 body builder 带 stream_mode"]
    ROUTE["routes.py 三 /stream 端点<br/>透传 stream_mode"]
    UP["upstream.py<br/>流式循环 + 非SSE降级 + 思考字段SSOT"]
    SCHEMA["schemas.py<br/>stream_mode Literal"]

    UI --> POLICY
    POLICY --> STATE --> CALL
    CALL --> BODY --> ROUTE
    ROUTE --> UP
    ROUTE -.校验.-> SCHEMA
```

## 三、候选方案对比

| 方案 | 做法 | 优点 | 缺点 | 结论 |
|---|---|---|---|---|
| A. 模型能力表 | `/models` 加 `supports_stream` 字段 | 前端直观 | 实测无信号源；需硬编码名单，必然漂移 | ❌ 否决 |
| B. 主动探测请求 | 发一次 `max_tokens=1` 探测流 | 判定准确 | 额外请求；后端代理通道已证实「到后端即扣配额」，探测必浪费额度 | ❌ 否决 |
| C. 请求内自适应降级 + 三态手动 | 首帧判 SSE/JSON，auto 同轮降级 | 零额外配额、随上游实时变化、用户可覆盖 | 需改流式循环 | ✅ 采用 |

---

## 四、修改内容

### 后端
1. `upstream.py` 新增 SSOT 常量与函数：`REASONING_DELTA_KEYS`（三形状）、`STREAM_MODES`、`normalize_stream_mode()`、`_extract_reasoning_from_mapping()`、`_parse_non_sse_payload()`、`_one_shot_payload_to_events()`、`_stream_delta_mapping()`。
2. `_stream_upstream_chat_events` 新增 `stream_mode` 参数；流式循环累积非 `data:` 原始行，零 data 帧时按模式分流：auto 同轮降级（合成 reasoning/delta/final + `[DONE]`，final 带 `stream_fallback=non_sse`，随后 `return` 避免重复 final），on 产出明确 error 提示切「自动」。
3. 三处思考判定（诊断计数、增量透传、空响应归因 `describe_empty_upstream`）统一走 SSOT 函数。
4. `schemas.py` 三个请求模型加 `stream_mode: Literal["auto","on","off"]`。
5. `routes.py` 三个 `/stream` 端点透传 `payload.stream_mode or "auto"`。

### 前端
6. 新增 `agentConfig/streamPolicy.ts`：三态类型、归一化、localStorage（`chat:streamMode:v1`）、模块级共享 `streamModeRef`、`shouldUseStream()`、中文标签。
7. `configState.ts`：`defaultDraft()` 加 `stream_mode`，reactive 状态加 `streamMode: streamModeRef`（共享引用，面板改动即时生效）。
8. `llmCall.ts`：三处 `if (onDelta)` 改为 `if (onDelta && shouldUseStream(config.streamMode))`，三个 payload 统一带 `stream_mode`。
9. `agent.ts`：三个 body builder 透传 `stream_mode`。
10. `ApiKeysManagementPanel.vue/.ts`：死 Stream 复选框改三态下拉（绑定共享状态，`@change` 即持久化），只读展示区同步改为流式模式标签；补 `.config-hint` 样式（currentColor + opacity，无新增硬编码色值）。

## 五、影响范围

AI 对话链路（三通道 × 流式/非流式）、用户配置面板、后端 SSE 事件协议（前向兼容：final 新增 `stream_fallback` 诊断字段，旧前端忽略即可）。`stream_mode` 为请求级参数 + localStorage 偏好，不进数据库、不进配置表，因此未触发配置登记变更。

## 六、测试方案

### Agent 已执行
- 后端单测：`./.venv/Scripts/python.exe -m unittest tests.test_agent_stream -v` → **28 项全绿**（含本次新增 6 项：`StreamModePolicyTests` 4 项、`ReasoningKeyNormalizationTests` 2 项）。
- 前端类型检查：`npm run typecheck`（vue-tsc --noEmit）→ **零报错**。
- 前端单测：`npm test`（vitest run）→ **6 文件 / 24 项全绿**。
- 门禁：`CheckStructureTree.py` 793/793 漏登记 0 幽灵 0；`CheckConfigRegistry.py` 7 项全通过。
- 红线自查：后端禁项模式无命中；`deploy/.env` 生产基线三项未破坏；本次前端新增行无硬编码色值与 z-index。

### 待用户实机验证
1. 配置面板把流式模式设为「关闭」，发一条消息 → 预期：一次性返回，无逐字增量；Network 面板请求打到 `/api/agent/chat/completions`（非 `/stream`）。
2. 设为「自动」，用一个忽略 `stream:true` 的 OpenAI 兼容端点（或 mock 一次性 JSON 响应）→ 预期：正常得到完整回答，后端日志出现 `[agent-stream] non-SSE fallback applied (mode=auto)`，无报错气泡。
3. 设为「强制流式」，对上述端点发消息 → 预期：明确提示「上游未返回 SSE 流…请改为自动或关闭」。
4. 在可访问 OpenRouter 的地区用 `meta/muse-ember-1.1:free` 发消息 → 预期：思考块逐字显示（该模型 `reasoning.mandatory=true`），并确认思考字段被正确识别。

## 七、变更文件清单

| 文件 | 说明 |
|---|---|
| `backend/api/agent_chat/upstream.py` | 流式模式参数、非 SSE 降级、思考字段 SSOT |
| `backend/api/agent_chat/schemas.py` | 三请求模型加 `stream_mode` 字段 |
| `backend/api/agent_chat/routes.py` | 三 `/stream` 端点透传模式 |
| `backend/tests/test_agent_stream.py` | 新增 6 项单测 |
| `frontend/src/api/backend/agent.ts` | 三 body builder 透传 `stream_mode` |
| `frontend/src/domains/common/chat/composables/agentConfig/streamPolicy.ts` | 新增：三态规范 SSOT |
| `frontend/src/domains/common/chat/composables/agentConfig/configState.ts` | 共享流式模式状态 |
| `frontend/src/domains/common/chat/composables/agentConfig/llmCall.ts` | 按模式决定是否走流式端点 |
| `frontend/src/domains/common/user/components/ApiKeysManagementPanel.vue` | 三态下拉 + 样式 + 展示 |
| `frontend/src/domains/common/user/components/ApiKeysManagementPanel.ts` | 暴露共享状态与变更方法 |
| `README.md` / `Docs/Guide/CHANGELOG.md` / `Docs/Guide/frontend-structure.md` | 版本号 + 条目 + 结构树 |
| 本日志 | 分析、方案、测试与交接 |

## 八、遗留与风险

1. `meta/muse-ember-1.1:free` 的 SSE 帧未经实测（地域 403），思考字段归一化按协议通用形状设计，需用户在可访问地区复验。
2. 用户 API Key 已在会话明文暴露，必须轮换。
3. 上游 403 属于地域策略，本次仅在 error 文案中明确透出，不做任何绕过（平台红线）。

## 九、交接块

- **本次版本**：V3.7.25（2026-12-09）
- **任务等级**：L2
- **一句话结论**：纠正「stream 是模型能力」的错误前提，落地三态流式模式（手动开关 + auto 运行时判定 + 非 SSE 同轮降级），思考字段归一为三形状 SSOT。
- **改动文件**：见第七节清单（10 个代码文件 + 3 个文档 + 本日志）
- **日志路径**：`Docs/LLM_record/26-12/2026-12-09/2026-12-09-agent-stream-mode-policy.md`
- **门禁结果**：CheckStructureTree ✅（793/793） / CheckConfigRegistry ✅（7 项全过） / 后端单测 ✅ 28 项 / 前端 typecheck ✅ / 前端单测 ✅ 24 项 / 红线自查 ✅
- **待用户操作**：① **轮换已泄露的 OpenRouter API Key**；② 按第六节 4 步实机验证（重点在可访问 OpenRouter 的地区复验该思考模型）；③ 自行执行 git 提交（Agent 未做任何 Git 写操作）。
- **遗留与风险**：`meta/muse-ember-1.1:free` 的 SSE/思考流未实测（地域 403，`⚠️ 未验证`）；思考字段三形状按协议通用形状设计，若上游用第四种字段名需扩展 `REASONING_DELTA_KEYS`。
- **下一步建议**：若实测发现新思考字段名，在 `backend/api/agent_chat/upstream.py` 顶部 `REASONING_DELTA_KEYS` 追加一项并补一条单测即可（SSOT 已收敛，无需改三处）。

**Commit message（历史中间版本，已被归并后的最终版取代）**：
```
V3.7.25

summary:
Agent 流式模式统一规范（手动三态 + 运行时能力判定）

1、- 新增「自动/强制流式/关闭」三态，配置面板可选并 localStorage 持久化，修复原 Stream 死字段
2、- auto 模式运行时判定上游 SSE：一次性 JSON 同轮降级解析，不换 Key 不二次计费；on 模式明确报错
3、- 思考字段归一为 reasoning_content/reasoning/thinking SSOT，三处判定共用

```
> ⚠️ 提交时请使用归并后的最终版（见 `2026-12-09-chat-panel-stream-mode-admin-default.md` 交接块或本次会话交接块），勿用上述中间版本。
