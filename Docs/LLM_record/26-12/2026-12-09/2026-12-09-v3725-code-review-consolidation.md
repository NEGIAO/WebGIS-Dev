# 2026-12-09 V3.7.25 暂存区终审：版本归并 + 两处潜在缺陷修复

> **版本归并说明（2026-12-09 Code Review 收口）**：按用户明确指令，本批暂存区改动（内部迭代号 V3.7.25–V3.7.28）统一归并为唯一版本 **V3.7.25**。本日志记录终审阶段新增的两处缺陷修复与文档口径收敛；前序五份过程日志保留原文件名与正文不改写，共同作为 V3.7.25 的追溯链。

- **日期与时间**：2026-12-09 14:20
- **任务等级**：L2（常规：缺陷修复 + 文档口径收敛；无目录调整、无依赖增删、无数据库结构变更）
- **审查对象**：暂存区 27 个文件（22 改 / 5 增），净增约 1390 行

---

## 一、问题分析

### 1.1 核心症状

暂存区由多轮不规范迭代（V3.7.25 三态流式模式 → V3.7.26 默认 AI 思考链路 → V3.7.27 按 URL 方言改写思考参数 → V3.7.28 撤销方言分流）叠加而成，存在两类问题：

1. **版本口径分裂**：README / CHANGELOG / 日志 / 代码注释中同时出现 V3.7.25–V3.7.28 四个版本号，无法作为单次提交交付。
2. **两处潜在缺陷**（前序轮次未发现）：
   - `reloadAgentConfig()` 在一轮刷新内重复请求 `/chat/config`；
   - 非 SSE 降级路径对「零产出的一次性响应」缺少判据，会向前端下发空 `final`。

### 1.2 根本原因

**缺陷 A（重复请求）**：V3.7.25 为读取管理员流式默认值，在 `reloadAgentConfig()` 顶部新增了一次 `/chat/config` 调用，但该函数内部原有的「个人 Key」「后端代理」两个分支**各自已有一次同类调用**，新增调用未与之合并。表现为个人 Key / 后端代理模式下同一端点每轮刷新被打 2 次，且两次响应是不同快照（额度、`service_ready` 可能不一致）。

**缺陷 B（空 final）**：`_one_shot_payload_to_events()` 无论有无正文都会合成一个 `final` 事件（`reply` 为空串），调用点未做产出判定就直接下发。一次性 JSON 响应在「推理模型把 `max_tokens` 耗尽在思维链上」或 `finish_reason=content_filter` 时正文为空，此时前端只得到一个空气泡，拿不到任何成因提示；而正常 SSE 路径在同等情形下会走 `_build_zero_output_message()` 给出可操作建议——两条路径的诊断能力不对等。

### 1.3 受影响模块

| 模块 | 文件 | 影响 |
|---|---|---|
| 前端路由状态刷新 | `agentConfig/routing.ts` | 重复网络请求、状态快照不一致 |
| 后端流式降级 | `api/agent_chat/upstream.py` | 零产出场景前端无成因提示 |
| 文档口径 | `README.md`、`CHANGELOG.md`、`Docs/TODO/`、`Docs/Guide/*-structure.md` | 版本号与结构树注释漂移 |

### 1.4 模块关系（变更后）

```mermaid
flowchart TD
    subgraph FE["前端 chat 配置层"]
        SP["streamPolicy.ts<br/>四态归一 + 两层解析"]
        RT["routing.ts<br/>reloadAgentConfig"]
        LC["llmCall.ts<br/>三通道调用"]
        CFG["/chat/config"]
        RT -->|"单次 Promise 缓存"| CFG
        RT -->|"adminStreamMode"| SP
        SP -->|"resolveStreamMode()"| LC
    end

    subgraph BE["后端 agent_chat"]
        R["routes.py<br/>三流式端点"]
        U["upstream.py<br/>_stream_upstream_chat_events"]
        P["_parse_non_sse_payload"]
        E["_one_shot_payload_to_events"]
        G{"_one_shot_has_output"}
        D["describe_empty_upstream"]
        LC -->|"stream_mode + onDelta"| R
        R --> U
        U --> P --> E --> G
        G -->|"有产出"| OK["reasoning/delta/final + [DONE]"]
        G -->|"零产出"| ERR["error(可自诊断摘要) + [DONE]"]
        G --> D
    end
```

---

## 二、修改内容

### 2.1 缺陷 A：`/chat/config` 单次请求（前端）

`routing.ts` 的 `reloadAgentConfig()` 内新增局部 `loadChatConfig()`，缓存 **Promise** 而非结果：

- 三个调用点（顶部管理员默认值、个人 Key 额度、后端代理状态）共用同一 Promise，一轮刷新恒为 1 次请求。
- 缓存失败态：被拒绝的 Promise 同样被缓存，个人 Key 分支沿用 `try/catch` 吞掉、后端代理分支沿用「抛给外层」——**错误语义与改动前逐分支一致**，未顺手改变失败行为。
- 管理员三态继续复用 `normalizeAdminStreamMode()`（SSOT），未新增硬编码数组。

### 2.2 缺陷 B：非 SSE 降级零产出判定（后端）

新增 `_one_shot_has_output(events)`：仅当事件序列含 `delta` / `reasoning`，或 `final` 携带非空 `reply` / `reasoning` / `rawData.tool_calls` 时判为有产出。

调用点改为：零产出时不发 `final`，直接产出 `error` 事件（消息取 `describe_empty_upstream(one_shot)`，可区分 `finish_reason=length` / `content_filter` / 空 choices 并给出「调大 max_tokens」等建议）+ `[DONE]` 后返回，不换 Key、不二次请求。

### 2.3 管理员保存载荷白名单漏登记（终审补入）

> 完整分析见专项日志：[管理员流式默认值链路断点修复](./2026-12-09-admin-stream-mode-persistence-fix.md)。本节仅登记其在终审中的位置与验证结论。

`apiAdminUpdateAgentConfig()`（`frontend/src/api/backend/admin.ts`）是**显式字段白名单**：不在白名单里的字段一律静默丢弃。V3.7.25 新增的管理员流式默认值 `stream_mode` 未登记，后果是管理后台选「自动 / 强制流式 / 关闭」保存后后端**永远收不到**，`system_config.agent_stream_mode` 恒为默认 `auto`，整条「管理员默认 → 用户跟随」链路形同虚设，且前端无任何报错。

修复：白名单补登记 `stream_mode`，仅做去空白 + 小写归一（与后端 `Literal["auto","on","off"]` 对齐），非法值交由后端 422 拦下，不擅自兜底成合法值；旧 `stream` 布尔继续转发并注明其为历史死字段（后端 schema 自始无此字段，由 pydantic 按 extra 忽略）。新增 `frontend/tests/agent-config/adminAgentConfigPayload.test.ts` 6 项白名单回归（入载、归一、未提供不凭空出现、null 不转发、未知字段仍丢弃、旧布尔兼容）。

### 2.4 版本口径收敛（文档）

- `Docs/TODO/bugfix-optimization-plan.md`：小节标题与正文的 `V3.7.27` → `V3.7.25`。
- `Docs/Guide/CHANGELOG.md`：日志链接补入本日志；「五份过程日志」改为「各过程日志」（避免新增日志后计数失效）；单测数量按实测改为「后端 41 项」；新增第 10 条记录本次两处缺陷。
- `Docs/Guide/backend-structure.md`：`test_agent_stream.py` 注释补 V3.7.25 覆盖面（流式三态、非 SSE 降级与零产出诊断、思考字段 SSOT、extra_body 透传）。

---

## 三、修改原因

| 改动 | 动机 |
|---|---|
| 单次请求 | 消除同一端点重复请求与快照不一致；首屏刷新少 1 次 RTT |
| 零产出判据 | 与正常 SSE 路径诊断能力对齐，避免「空气泡 + 无成因」的不可诊断态 |
| 版本收敛 | 单次提交只对应一个版本号；代码注释与 CHANGELOG 不得残留未交付的内部迭代号 |

---

## 四、影响范围

- **鉴权 / 配额**：`/chat/config` 请求次数减少，`applyQuota()` 入参与原先同源（同一份响应），配额语义不变。
- **流式链路**：`auto` 模式下零产出的一次性响应由「空 final」变为「error + 成因」，前端错误气泡展示逻辑复用既有分支，无新增 UI。
- **非流式链路**：未改动。
- **配置面**：未新增 env / `system_config` 键；`agent_stream_mode` 沿用 L2 键，`CheckConfigRegistry.py` 通过。
- **数据库**：无结构变更。

---

## 五、解决方案

### 5.1 方案对比（缺陷 A）

| 方案 | 做法 | 评价 |
|---|---|---|
| A. 顶部一次性请求 + 结果变量传递 | 在 `reloadAgentConfig` 顶部取一次，用局部变量传给分支 | 可行，但需改动分支内原有 `try/catch` 结构，且失败态无法复用 |
| **B. 局部 Promise 缓存（选用）** | `loadChatConfig()` 惰性建 Promise，三个调用点复用 | 改动集中在 3 行调用点，失败语义天然保留（Promise 拒绝可被各调用点分别 catch） |
| C. 提升到 Pinia / 全局 store | 集中管理 chat config | 超出本批范围，属架构级（L3） |

### 5.2 方案对比（缺陷 B）

| 方案 | 做法 | 评价 |
|---|---|---|
| A. 照常发空 final | 不改 | ❌ 前端空气泡、无成因，问题被隐藏 |
| **B. 零产出直接报 error（选用）** | `_one_shot_has_output()` 判定 + `describe_empty_upstream()` | 与正常路径诊断口径一致，改动局限在降级分支 |
| C. 零产出时轮换候选 Key | `continue` 到下一候选 | ❌ 空正文属模型侧确定性结果，换 Key 只会重复计费 |

### 5.3 实施步骤

1. 复现与定位：grep 确认 `routing.ts` 三处调用点；比对正常 SSE 路径的 `_build_zero_output_message` 与降级路径的 final 构造。
2. 后端先改：新增 `_one_shot_has_output()`，接入降级分支；补 2 项单测（判据单测 + 端到端零产出回归）。
3. 前端后改：`loadChatConfig()` Promise 缓存替换三处调用。
4. 文档收口：CHANGELOG / TODO / structure 注释。
5. 门禁与测试：结构树、配置登记、后端单测、前端 typecheck + 单测。

---

## 六、性能指标

未实测。定性影响：个人 Key / 后端代理模式下每轮 `reloadAgentConfig()` 少 1 次 `/chat/config` 往返（本地/局域网可忽略，弱网下为首屏可见收益）。

---

## 七、测试方案

### Agent 已执行

| 项 | 命令 | 结果 |
|---|---|---|
| 后端流式单测 | `backend/.venv/Scripts/python.exe -m pytest tests/test_agent_stream.py -q` | **41 passed**（原 39 + 本次 2 项） |
| 后端全量单测 | `backend/.venv/Scripts/python.exe -m pytest -q` | **220 passed / 1 failed**；唯一失败为既有无关项 `test_webhook_helpers.py::test_shutdown_webhook_watches_noop_when_idle`（缺 `@pytest.mark.asyncio`，已记 TODO T14），本批未引入新失败 |
| 前端类型检查 | `npm run typecheck`（vue-tsc --noEmit） | 通过，无输出 |
| 前端单测 | `npm test`（vitest run） | **8 文件 / 37 项全绿** |
| 结构树门禁 | `python Scripts/CheckStructureTree.py` | 793 条目 = 793 文件，漏登记 0 / 幽灵 0 |
| 配置登记门禁 | `python Scripts/CheckConfigRegistry.py` | B1–B4、F1–F3 全通过（catalog 162 key、VITE_ 13 个） |
| 平台红线 1–8 | 模式串扫描 `backend/`、`deploy/`、`frontend/src/`、`.github/` | `backend/`、`deploy/`、`.github/` 零命中；`frontend/src/` 8 处命中经逐条核对全为体积云 raymarch 的 `u_maxRayDistance`（`xray` 子串），属规范 §11.2 已登记的假阳性 |
| 平台红线 9 | `deploy/.env` 检查 `ALLOW_PRIVATE_HOSTS=true` / `ALLOWED_HOSTS=*` / `RATE_LIMIT=0` | 零命中，生产基线未被破坏 |

> 工具说明：当前 shell 无 `rg`，`rg ... || echo REDLINE-CLEAN` 会因命令缺失而误报「全绿」；本次改用 Grep 工具逐目录核对，结论以逐条命中来源为准。

### 待用户实机验证

1. **重复请求消除**：浏览器 DevTools → Network 过滤 `chat/config`，切换到「后端代理」模式后触发一次配置刷新，确认该端点只出现 1 条请求（改动前为 2 条）。
2. **零产出降级**：将管理员 `agent_extra_body` 配为开启思考、`max_tokens` 调到极小（如 32），流式模式选「自动」，向上游发一条需要长思考的提问。预期：出现错误气泡并含 `max_tokens` 相关建议，**不出现空白助手气泡**。
3. **回归确认**：流式模式四态（跟随管理员 / 自动 / 强制流式 / 关闭）各发一条普通提问，确认正文与思考过程均正常渲染。

---

## 八、变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/common/chat/composables/agentConfig/routing.ts` | `/chat/config` 改为单次 Promise 缓存，三调用点复用；管理员三态归一化保留 |
| `frontend/src/api/backend/admin.ts` | 保存载荷白名单补登记 `stream_mode`（否则管理员默认值永远存不进后端）；旧 `stream` 布尔注明为历史死字段 |
| `frontend/tests/agent-config/adminAgentConfigPayload.test.ts` | 新增 6 项白名单回归单测 |
| `backend/api/agent_chat/upstream.py` | 新增 `_one_shot_has_output()`；非 SSE 降级零产出改报可自诊断 error |
| `backend/tests/test_agent_stream.py` | 新增 2 项单测（产出判据、零产出端到端）；`_run()` 支持自定义响应行 |
| `Docs/Guide/CHANGELOG.md` | 日志链接补入、计数口径修正、新增第 10 条 |
| `Docs/Guide/backend-structure.md` | `test_agent_stream.py` 注释补 V3.7.25 覆盖面 |
| `Docs/Guide/project-structure.md` | `26-12/` 主题说明与自身变更记录补 V3.7.25 行 |
| `Docs/TODO/bugfix-optimization-plan.md` | 顺带发现小节版本号 V3.7.27 → V3.7.25 |
| `Docs/LLM_record/26-12/2026-12-09/2026-12-09-v3725-code-review-consolidation.md` | 本日志 |

---

## 九、遗留与风险

1. **`_sanitize_extra_body` 丢弃 `thinking` 键**：`REASONING_DELTA_KEYS` 把 `thinking` 视为合法**响应**字段，而请求侧仍将 `thinking` 列入 `INVALID_EXTRA_BODY_KEYS` 统一丢弃。对 OpenAI 兼容上游（含当前 NVIDIA NIM，严格校验未知顶层字段）这是正确保护；但若将来接入 Anthropic 形状网关（`{"thinking":{"type":"enabled","budget_tokens":N}}` 为合法请求参数），该键会被静默丢弃。**本批未改**：属配置面语义决策，需与上游选型一并评估，已记入本节备查。
2. **`meta/muse-ember-1.1:free` SSE 帧仍未实测**：我方出口被 OpenRouter 地域拦截（HTTP 403），`auto` 降级分支的真实上游行为仅有单测覆盖，标 `⚠️ 未验证`。
3. **`AdminControlPanel.vue` 仍绑定 `agentConfigDraft.stream`**：该文件不在本批暂存区，按 §2.4/§2.5 未越权改动，后端 schema 已无 `stream` 字段，该绑定为纯 UI 死字段。
4. **全量后端测试 1 项无关失败**：`test_webhook_helpers.py::test_shutdown_webhook_watches_noop_when_idle` 缺 `@pytest.mark.asyncio`，已记入 `Docs/TODO/bugfix-optimization-plan.md`（T14），本批未修。
