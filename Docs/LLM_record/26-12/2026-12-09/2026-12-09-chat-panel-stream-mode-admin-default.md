# 2026-12-09 ChatConfigPanel 流式模式：管理员默认值 + 用户覆盖

> **版本归并说明（2026-12-09 Code Review 收口）**：按用户明确指令，本批暂存区改动（V3.7.25 三态 + 原 V3.7.26 四态两层）统一归并为唯一版本 **V3.7.25**。本日志正文保留原始实施记录不改写，仅将交接块版本号口径收敛为 V3.7.25；与 [三态过程日志](./2026-12-09-agent-stream-mode-policy.md) 共同作为本版本的追溯链。CHANGELOG 归并为单条 V3.7.25。

- **日期与时间**：2026-12-09 11:45
- **任务等级**：L2（常规功能开发；复用既有 `system_config` + localStorage 两层配置范式，仅新增字段与 UI，无数据库结构变更 / 依赖增删 / 目录调整，故不升 L3）

---

## 一、问题分析

### 核心症状

用户要求在 `ChatConfigPanel.vue`（聊天侧用户 API 配置面板）增加流式模式可选配置，且「默认用管理员配置、用户也可自己选择」。现状该面板只有 API Key / Base URL / 模型 / 生成参数 / 系统提示词，**没有流式模式控件**。

### 根本原因

上一轮 V3.7.25 实现的三态流式模式存在结构性缺陷，无法支撑「管理员默认 + 用户覆盖」两层语义：

1. **三态偏好是浏览器 localStorage 单例**：`streamPolicy.ts` 的 `streamModeRef`（key `chat:streamMode:v1`）被管理后台面板与聊天调用链共用同一引用。管理员改的值只存在于管理员自己的浏览器，无法下发给其他用户。
2. **管理后台的「流式模式」下拉不是管理员配置**：`ApiKeysManagementPanel.vue` 的该下拉经 `onStreamModeChange → saveStreamMode` 写 localStorage；后端 `AgentConfigUpdateRequest` 根本没有 `stream_mode` 字段，`system_config` 也不存该值。因此「管理员配置的流式默认值」这一数据源**不存在**。
3. **缺少「跟随管理员」这一态**：三态只有 auto/on/off，`default`（继承管理员值）无从表达。

### 受影响模块

| 层 | 模块 | 影响 |
|---|---|---|
| 后端 | `constants.py` / `db.py` / `schemas.py` / `routes.py` | 新增管理员流式默认值的存储与下发 |
| 前端 | `streamPolicy.ts` / `configState.ts` / `routing.ts` / `llmCall.ts` | 四态模型 + 管理员默认解析 + 端点选择 |
| 前端 UI | `ChatConfigPanel.vue/.ts` / `ApiKeysManagementPanel.vue/.ts` | 聊天面板新增控件；管理后台下拉改为写后端 |

---

## 二、候选方案对比

| 方案 | 描述 | 评估 |
|---|---|---|
| A 沿用 localStorage 单例 | 聊天面板也绑定 `streamModeRef` | ❌ 无法区分管理员/用户两层，管理员设置只影响本机 |
| B 后端权威解析 | 前端传 `default`，后端查管理员配置；`off` 时流式 handler 内合成非流式 | ⚠️ 流式 handler 处理 off 语义扭曲，且仍走 SSE 端点，丢失非流式扣费/返回语义 |
| **C 前端解析 + 后端下发（选定）** | 管理员默认存 `system_config` 并经 `/chat/config` 下发；用户偏好四态（default/auto/on/off），`default` 解析为管理员值后再决定端点 | ✅ 复用既有两层范式，端点选择正确，改动可控，不影响配额语义 |

### 四态语义（选定）

| 态 | 来源 | 行为 |
|---|---|---|
| `default` | **用户偏好默认值** | 跟随管理员配置（`agent_stream_mode`，后端默认 auto） |
| `auto` | 用户显式覆盖 | 流式优先，上游非 SSE 同轮降级（V3.7.25 既有行为） |
| `on` | 用户显式覆盖 | 强制流式，上游非 SSE 明确报错 |
| `off` | 用户显式覆盖 | 走非流式端点 |

管理员侧 `agent_stream_mode` 仅三态 auto/on/off（不含 `default`，避免循环引用）。用户偏好 localStorage key 升 `v2`，使存量用户回到「跟随管理员」的默认语义（与模型选择 key 升版同类做法）。

---

## 三、数据流图（Mermaid）

```mermaid
flowchart TD
    A[管理员在 ApiKeysManagementPanel<br/>设置流式模式] -->|保存| B[(system_config<br/>agent_stream_mode)]
    B -->|GET /chat/config<br/>provider.stream_mode| C[前端 config.adminStreamMode]
    D[用户在 ChatConfigPanel<br/>选择 default/auto/on/off] -->|saveStreamMode v2| E[(localStorage<br/>chat:streamMode:v2)]
    E --> F[config.streamMode 用户偏好]
    C --> G{resolveStreamMode<br/>用户偏好 === default ?}
    F --> G
    G -->|default| B
    G -->|auto/on/off| H[用户显式值]
    H --> I{shouldUseStream}
    I -->|off| J[非流式端点<br/>chat/completions]
    I -->|auto/on| K[流式端点<br/>* /stream + stream_mode]
    K --> L[后端流式 handler<br/>normalize_stream_mode]
```

---

## 四、修改内容

1. **后端管理员默认值存储与下发**：
   - `constants.py` 新增 `CONFIG_KEY_AGENT_STREAM_MODE="agent_stream_mode"` 与 `DEFAULT_AGENT_STREAM_MODE="auto"`（纯常量，不新增 env 项）；
   - `db.py` 的 provider config 读写新增 `stream_mode`，经 `normalize_stream_mode()` 归一化为三态；
   - `schemas.py` 的 `AgentConfigUpdateRequest` 新增 `stream_mode`；
   - `routes.py` 的 `/chat/config.provider` 新增 `stream_mode` 下发。
2. **前端四态模型**：
   - `streamPolicy.ts` 升级为四态（用户 `default/auto/on/off` + 管理员三态），新增 `resolveStreamMode()` 两层解析与 `normalizeAdminStreamMode()`，localStorage key 升 `v2`；
   - `configState.ts` 新增 `adminStreamMode` 状态；`routing.ts` 在 `reloadAgentConfig` 中读取下发值；
   - `llmCall.ts` 三通道统一用解析后的最终三态决定端点与 `stream_mode` 载荷。
3. **两个面板**：
   - `ChatConfigPanel.vue/.ts` 生成参数卡片新增流式模式下拉（四态），改动即时持久化；补 `pointer: coarse` 触屏档；
   - 管理后台 `ApiKeysManagementPanel.vue/.ts` 的流式下拉改为绑定 `agentConfigDraft.stream_mode` 随「保存参数」提交后端，不再写 localStorage 用户偏好；`useAgentConfig.ts` 补 draft 收发字段。

## 五、修改原因

用户要求聊天 API 配置面板也能选流式模式，且默认沿用管理员配置、允许个人覆盖。原实现把三态存成前后端共享的 localStorage 单例，管理后台下拉写的其实也是这个用户偏好——既没有真正的管理员数据源，也无法表达「跟随管理员」。改为两层后，管理员一处配置、全体默认生效，用户仍可按需覆盖，符合项目既有的 `personal → effective` 配置范式。

## 六、影响范围

AI 对话链路（三通道 × 流式/非流式）、用户侧 ChatConfigPanel、管理后台 ApiKeysManagementPanel、后端管理员配置下发。协议前向兼容：新增 `agent_stream_mode` 配置键与 `/chat/config.provider.stream_mode` 字段，旧前端忽略即可。

## 七、测试方案

- **Agent 已执行**：
  - 后端 import 冒烟（`from api.agent_chat import db, routes, schemas, constants, upstream`）✅ 无循环依赖；
  - 后端单测 `unittest tests.test_agent_stream`：28 项通过（含上一轮 6 项）；
  - 前端 `npm run typecheck`（vue-tsc --noEmit）：零报错；
  - 前端 `npm test`（Vitest）：31 项通过（新增 `streamPolicy.test.ts` 7 项，覆盖两层解析 / 非法回落 / 端点判定）；
  - 门禁：CheckStructureTree ✅ 793/793、CheckConfigRegistry ✅ 7 项全过；
  - 红线自查：后端禁项模式无命中、`deploy/.env` 生产基线三项未被破坏、本次前端改动无新增硬编码色值/z-index。
- **待用户实机验证**：
  1. 管理后台 → Agent 配置 → 流式模式选「强制流式」并保存；另开无痕窗口进聊天面板，流式模式应显示「跟随管理员（推荐）」且实际走强制流式。
  2. 聊天面板把流式模式改为「关闭流式」，发送一条消息——应一次性返回（非 SSE），且不走流式端点（Network 面板确认无 `/stream` 请求）。
  3. 改回「跟随管理员」，确认继承后台设置。
  4. 管理员默认改为「关闭流式」后，未覆盖的用户下次刷新即跟随关闭；已显式选 auto/on/off 的用户不受影响。

## 八、变更文件清单

| 文件 | 说明 |
|---|---|
| `backend/api/agent_chat/constants.py` | 新增 agent_stream_mode 配置键与默认常量 |
| `backend/api/agent_chat/db.py` | provider config 读写 stream_mode（三态归一化） |
| `backend/api/agent_chat/schemas.py` | AgentConfigUpdateRequest 新增字段 |
| `backend/api/agent_chat/routes.py` | /chat/config 下发管理员流式默认值 |
| `frontend/src/domains/common/chat/composables/agentConfig/streamPolicy.ts` | 四态 SSOT + 两层解析 + localStorage v2 |
| `frontend/src/domains/common/chat/composables/agentConfig/configState.ts` | adminStreamMode 状态 |
| `frontend/src/domains/common/chat/composables/agentConfig/routing.ts` | 读取管理员下发值 |
| `frontend/src/domains/common/chat/composables/agentConfig/llmCall.ts` | 用解析后的最终三态决定端点 |
| `frontend/src/domains/common/chat/components/ChatConfigPanel.vue/.ts` | 新增流式模式下拉 + 触屏档 |
| `frontend/src/domains/common/user/components/ApiKeysManagementPanel.vue/.ts` | 流式下拉改为写管理员配置 |
| `frontend/src/domains/common/chat/composables/useAgentConfig.ts` | draft 收发 stream_mode |
| `frontend/tests/agent-config/streamPolicy.test.ts` | 新增 7 项四态解析单测 |
| `README.md` / `Docs/Guide/CHANGELOG.md` / `Docs/Guide/frontend-structure.md` | 版本号与结构树同步 |

## 九、遗留与风险

- **用户偏好是浏览器本地**：不跨设备同步（沿用 V3.7.25「请求级参数不进数据库」决策）。若需账号级同步，须新增 `agent_user_config.stream_mode` 列（L3，另立任务）。
- **v2 升版一次性重置**：存量用户的流式偏好回到「跟随管理员」，属预期行为（与模型选择 key 升版同类）。
- **管理后台改动需点「保存参数」**：不再是选择即生效；与同卡片其它参数保持一致。
- **未实机验证**：上述 4 步留待用户在可运行环境执行，Agent 仅完成静态/单元验证。

## 十、交接块

- **本次版本**：V3.7.25（2026-12-09，按用户指令归并 V3.7.26 → V3.7.25）
- **任务等级**：L2
- **一句话结论**：聊天面板新增流式模式四态选择，建立「管理员默认（后端下发）+ 用户覆盖（本地偏好）」两层模型，修复原三态单例无法区分管理员/用户的缺陷；Code Review 收口归并全批为 V3.7.25 并修复强制流式失败重复请求缺陷。
- **改动文件**：见第八节清单（10 个代码文件 + 1 个新增单测 + 3 个文档 + 本日志）
- **日志路径**：`Docs/LLM_record/26-12/2026-12-09/2026-12-09-chat-panel-stream-mode-admin-default.md`
- **门禁结果**：CheckStructureTree ✅ 793/793 · CheckConfigRegistry ✅ 7 项 · 后端单测 ✅ 28 · 前端 typecheck ✅ · 前端单测 ✅ 31（新增 7） · 红线自查 ✅
- **待用户操作**：按第七节 4 步实机验证；自行执行 git 提交（Agent 未做任何 Git 写操作）。
- **遗留与风险**：用户偏好不跨设备；v2 升版一次性重置为跟随管理员；管理后台改动需点保存；未实机验证。
- **下一步建议**：若需账号级同步用户流式偏好，另立 L3 任务新增 `agent_user_config.stream_mode` 列并走完整流程。

**Commit message（归并后最终版，与会话交接块一致）**：
```
V3.7.25

summary:
Agent 流式模式统一规范：传输层判定 + 管理员默认 / 用户覆盖两层（Code Review 收口）

1、- 纠正 stream 属传输层参数而非模型能力；三态运行时判定上游 SSE，一次性 JSON 同轮降级解析不换 Key、不二次计费；思考字段归一三形状 SSOT
2、- 建立管理员默认（system_config 下发）+ 用户覆盖（localStorage v2 四态：跟随管理员/自动/强制流式/关闭）两层模型，resolveStreamMode 解析为最终三态；管理后台下拉改写入后端配置
3、- Code Review 修复：on 模式遇非 SSE 不再穿透候选轮换造成重复请求，改为明确报错即终止；两批改动归并为唯一版本 V3.7.25
```
