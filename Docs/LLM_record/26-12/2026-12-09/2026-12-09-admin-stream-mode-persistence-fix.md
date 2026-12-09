# V3.7.25 终审：管理员流式默认值链路断点修复 + 草稿死字段清理

- **日期与时间**：2026-12-09 14:24
- **任务等级**：L2（功能链路缺陷修复 + 新增回归单测 + 文档同步）
- **关联版本**：V3.7.25（本批暂存区统一归并版本，见 [CHANGELOG](../../../Guide/CHANGELOG.md)）
- **前置日志**：[流式三态与运行时判定](2026-12-09-agent-stream-mode-policy.md) · [管理员默认与用户覆盖](2026-12-09-chat-panel-stream-mode-admin-default.md) · [Code Review 收口与版本归并](2026-12-09-v3725-code-review-consolidation.md)

---

## 一、问题分析

### 1.1 核心症状

管理后台（`ApiKeysManagementPanel`）新增的「流式模式（管理员默认）」三态下拉（自动 / 强制流式 / 关闭）**保存后不生效**：

- 管理员选「关闭」→ 保存 → 只读区仍显示「自动（推荐）」；
- `/chat/config` 下发的 `provider.stream_mode` 恒为 `auto`；
- 聊天面板里用户偏好选「跟随管理员（推荐）」时，永远继承到 `auto`；
- **前端与后端均无任何报错**，接口返回 `200 success`，属典型静默失败。

### 1.2 根本原因

`frontend/src/api/backend/admin.ts` 的 `apiAdminUpdateAgentConfig()` 采用**显式字段白名单**构造 `safePayload`（只转发白名单内字段，其余一律丢弃），而 V3.7.25 新增的 `stream_mode` **未登记进白名单**：

```text
useAgentConfig.buildSavePayload()  →  payload.stream_mode = 'off'   ✅ 构造出来了
        ↓
apiAdminUpdateAgentConfig()        →  safePayload 无 stream_mode      ❌ 白名单静默丢弃
        ↓
POST /api/admin/agent/config       →  AgentConfigUpdateRequest        ❌ 未收到该字段
        ↓
db._set_agent_provider_config_sync →  rows_to_upsert 不含该键          ❌ 不落库
        ↓
system_config.agent_stream_mode    →  恒为缺省 → normalize → 'auto'
```

后端侧链路（schema / db 写入 / `/chat/config` 下发 / 前端 `normalizeAdminStreamMode` 解析）**全部正确**，唯一断点在前端这一层白名单。因此「管理员默认 + 用户覆盖」两层模型中，管理员那一层实际从未落地——批内日志「管理员默认落 `system_config.agent_stream_mode`」的结论与真实运行态不符。

### 1.3 受影响模块

| 模块 | 影响 |
|---|---|
| `frontend/src/api/backend/admin.ts` | 断点所在：白名单漏 `stream_mode` |
| `frontend/src/domains/common/chat/composables/useAgentConfig.ts` | `buildSavePayload` 构造正确，被下游丢弃 |
| `backend/api/agent_chat/{schemas,db,routes}.py` | 逻辑正确，仅因收不到字段而无从生效 |
| `frontend/.../agentConfig/{routing,streamPolicy,llmCall}.ts` | 读取链路正确，拿到恒为 `auto` |
| 管理后台 UI（`ApiKeysManagementPanel.vue`） | 控件可用但保存无效，用户无感知 |

### 1.4 顺带核实的两处事实（纠正批内结论）

1. **「前端 `stream` 布尔死字段已清理」不成立**：`git show HEAD:backend/api/agent_chat/schemas.py` 确认后端 `AgentConfigUpdateRequest` **自始就没有** `stream` 字段（非「本批删除」），前端 `useAgentConfig.ts` / `admin.ts` 至今仍转发它，只为兼容 `AdminControlPanel.vue:526-533` 那个**从未生效**的「开启 Stream」复选框。CHANGELOG 第 9 条原表述「清理前端 `stream` 布尔死字段（后端 schema 已无该字段）」已改为如实描述，死控件清理记入 TODO T15（本批按 §2.4/§2.5 不越权修改巨型文件）。
2. **草稿里的 `stream_mode` 是死字段**：`configState.defaultDraft()` 新增的 `stream_mode: 'auto'` 既不被 `saveUserConfig` 的 `backendPayload` 读取（后端 `AgentUserConfigUpdateRequest` 无此字段），也不参与 localStorage 持久化（用户偏好唯一来源是 `streamPolicy.ts` 的 `chat:streamMode:v2`），且 `loadUserConfig` 重建草稿时并不写回它——三处口径不一。

---

## 二、解决方案

### 2.1 候选方案对比

| 方案 | 做法 | 评价 |
|---|---|---|
| A（选定） | `admin.ts` 白名单补 `stream_mode` + 去空白/小写归一 | 断点即在白名单，改动最小（3 行）；不改变既有白名单语义；非法值仍由后端 `Literal` 422 拦下，不擅自兜底 |
| B | 改 `apiAdminUpdateAgentConfig` 为「全量透传」 | 破坏该函数长期存在的白名单安全语义（未知字段将直达后端），越权扩大改动面 |
| C | 后端 `AgentConfigUpdateRequest` 放宽为接受任意字段 | 把前端缺陷转嫁到后端契约，且需同步放宽 pydantic `extra`，影响面更大 |

选 **A**：符合「修根因、最小改动、不改既有契约」。

### 2.2 实施步骤

1. `admin.ts`：白名单补 `stream_mode`（仅当 `!== undefined && !== null`，保持后端 `exclude_unset` 语义），值做 `.trim().toLowerCase()`；同时把 `stream` 布尔的历史死字段注释改为**如实**描述（后端自始无此字段）。
2. `configState.ts`：移除 `defaultDraft()` 中的死字段 `stream_mode`，注释写明「用户偏好统一读 `config.streamMode`（`streamPolicy.ts` SSOT）」。
3. 新增 `frontend/tests/agent-config/adminAgentConfigPayload.test.ts`：6 项载荷白名单回归（必须转发 / 大小写空白归一 / 未提供不凭空出现 / `null` 不转发 / 未知字段仍丢弃 / 旧 `stream` 兼容）。
4. 文档：`CHANGELOG.md` 第 9 条改为如实表述 + 追加第 11、12 条；`frontend-structure.md` 注释补新单测文件；TODO 追加 T15（死控件）、T16（流式配额恒扣 1 额度，**本批未引入**）。
5. 门禁与测试复跑（见第五节）。

### 2.3 变更前后数据流（Mermaid）

```mermaid
flowchart TD
    subgraph 修复前
        A1[ApiKeysManagementPanel<br/>管理员选 off] --> A2[buildSavePayload<br/>stream_mode=off]
        A2 --> A3[apiAdminUpdateAgentConfig<br/>白名单丢弃 stream_mode]
        A3 --> A4[(system_config<br/>无 agent_stream_mode)]
        A4 --> A5[/chat/config<br/>provider.stream_mode=auto]
        A5 --> A6[用户偏好=跟随管理员<br/>实际恒得 auto]
        A3 -.->|200 success 无报错| A7[管理员误以为已生效]
    end

    subgraph 修复后
        B1[ApiKeysManagementPanel<br/>管理员选 off] --> B2[buildSavePayload<br/>stream_mode=off]
        B2 --> B3[apiAdminUpdateAgentConfig<br/>白名单转发 + trim/lowercase]
        B3 --> B4[AgentConfigUpdateRequest<br/>Literal auto/on/off]
        B4 --> B5[(system_config<br/>agent_stream_mode=off)]
        B5 --> B6[/chat/config<br/>provider.stream_mode=off]
        B6 --> B7[routing.ts normalizeAdminStreamMode<br/>config.adminStreamMode=off]
        B7 --> B8[llmCall.ts resolveStreamMode<br/>跟随管理员 → off → 走非流式端点]
    end
```

---

## 三、修改内容

1. **【阻断级修复】** `admin.ts`：白名单补 `stream_mode` 并归一；修正 `stream` 死字段注释为事实描述。
2. `configState.ts`：删除 `defaultDraft()` 的死字段 `stream_mode`，补口径说明注释。
3. 新增 `frontend/tests/agent-config/adminAgentConfigPayload.test.ts`（6 项）。
4. 文档：`CHANGELOG.md`（第 9 条如实化 + 追加 11/12 条 + 日志索引）、`frontend-structure.md`（`tests/agent-config/` 注释补新单测）、`TODO/bugfix-optimization-plan.md`（T15 / T16）。

## 四、修改原因

管理员默认值是 V3.7.25「两层流式模式」的上层；上层写不进去，下层「跟随管理员」就退化为「恒等于 auto」，整条特性在运行态等于只实现了用户覆盖那一半。且失败完全静默（HTTP 200），不修则会在用户实机验证时表现为「功能没反应但没有任何报错」，排查成本高。

## 五、影响范围

- 管理员保存 Agent 配置的请求体（新增 `stream_mode` 字段，后端 `Literal` 校验）。
- `system_config.agent_stream_mode` 的写入（此前恒缺省）。
- 聊天流式端点选择：`resolveStreamMode()` 的管理员层取值；间接影响后端代理 / 默认 AI / 个人 Key 三通道走流式还是非流式端点。
- **不涉及**：后端契约（未改 schema）、`.env.example` / `catalog.py`（`agent_stream_mode` 是 L2 `system_config` 键，非 env 配置项）、部署面、平台红线项。

## 六、性能指标

未实测（本次为字段转发缺陷修复，不涉及热路径算法）。

## 七、测试方案

### Agent 已执行

| 项 | 结果 |
|---|---|
| `python Scripts/CheckStructureTree.py` | ✅ 文档条目 793 · 磁盘文件 793 · 漏登记 0 · 幽灵条目 0 |
| `python Scripts/CheckConfigRegistry.py` | ✅ 七项全通过（catalog 162 key） |
| `npx vue-tsc --noEmit`（`npm run typecheck`） | ✅ 0 错误 |
| `npx vitest run tests/agent-config` | ✅ 13 passed（`streamPolicy` 7 + 新增 `adminAgentConfigPayload` 6） |
| `pytest tests/test_agent_stream.py`（`D:\MiniConda\python.exe`） | ✅ 41 passed |
| 平台红线自查（§11.2，扫描 `backend/` `deploy/` `frontend/src/` `.github/` 共 938 文件） | ✅ 仅命中 §11.2 已登记的已知假阳性 `xray` → `maxRayDistance`（体积云 raymarch 参数，25 处均在 `domains/cesium/**/cloud*`）；`deploy/.env` 生产基线未被破坏 |
| 静态核对：`git show HEAD:backend/api/agent_chat/schemas.py` | ✅ 确认后端自始无 `stream` 字段（修正批内结论） |

> 说明：本机默认 `python`（沙盒运行时）无 `fastapi` / `pytest`，后端测试改用 `D:\MiniConda\python.exe` 执行。

### 待用户实机验证

1. 管理后台 → API 密钥管理 → Agent 参数 → 「流式模式（管理员默认）」选 **关闭** → 保存参数。
   - 预期：只读区显示「关闭流式」（修复前恒显示「自动（推荐）」）。
2. 浏览器 Network 面板看 `POST /api/admin/agent/config` 请求体 → 预期含 `"stream_mode": "off"`。
3. 聊天面板「流式模式」选 **跟随管理员（推荐）** → 预期整段回复一次性出现（非流式）。
4. 管理员改回 **自动**，用户偏好选 **强制流式** → 预期用户覆盖优先，仍走 SSE。
5. 可选：`GET /api/agent/chat/config` 响应 `data.provider.stream_mode` 与后台所选一致。

## 八、变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/api/backend/admin.ts` | 白名单补 `stream_mode`（阻断级修复）+ 死字段注释如实化 |
| `frontend/src/domains/common/chat/composables/agentConfig/configState.ts` | 移除 `defaultDraft()` 死字段 `stream_mode` |
| `frontend/tests/agent-config/adminAgentConfigPayload.test.ts` | 新增：载荷白名单 6 项回归 |
| `Docs/Guide/CHANGELOG.md` | 第 9 条如实化；追加第 11、12 条；日志索引补本篇 |
| `Docs/Guide/frontend-structure.md` | `tests/agent-config/` 注释补新单测文件 |
| `Docs/TODO/bugfix-optimization-plan.md` | 追加 T15（死控件）、T16（流式配额恒扣 1） |
| `Docs/LLM_record/26-12/2026-12-09/2026-12-09-admin-stream-mode-persistence-fix.md` | 本日志 |

## 九、遗留与风险

1. **T15 死控件未清理**：`AdminControlPanel.vue` 的「开启 Stream」复选框仍存在且仍不生效（历史遗留，非本批引入）；清理需改 2500+ 行巨型文件，按 §2.4/§2.5 记 TODO 不顺手改。
2. **T16 流式配额恒扣 1 额度**（本批未引入）：`final` 事件把 `usage` 放在 `rawData.usage`、顶层无 `usage`，而路由读顶层 → `total_tokens=0` → `cost=1`。本次新增的非 SSE 降级 `final` 沿用同一形状，故降级路径同样按 1 计费，**不存在「降级漏计费」**。计费语义变更需用户确认后独立实施。
3. **`stream_mode` 非法值策略**：前端只做 trim/lowercase，非法值（如 `'yes'`）交后端 `Literal` 422 拦下——刻意不在前端兜底成合法值，避免「管理员误输入被静默改成 auto」再次无声失败。若产品更希望「非法即回落 auto」，需前后端一起改口径。
4. **`_sanitize_extra_body` 仍丢弃顶层 `thinking`**：若未来上游要求以顶层 `thinking` 传推理预算（Anthropic 原生形状），需重新评估该脏键清单；当前丢弃依据为历史 400 报错，未做上游能力探测。
5. **并发写入提醒**：本次会话期间检测到另一并行会话正在编辑 `upstream.py` / `test_agent_stream.py` / `routing.ts` / `CHANGELOG.md` / `TODO` 等文件，本会话只改动了与其实时无重叠的 `admin.ts` / `configState.ts` 及文档条目，避免互相覆盖；并行会话的后续改动请以 `git status` 为准复核。
