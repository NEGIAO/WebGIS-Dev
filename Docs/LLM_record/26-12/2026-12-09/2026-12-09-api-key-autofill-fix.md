# 2026-12-09 API Key 输入框自动填充导致请求持续失败修复

- **日期与时间**：2026-12-09 14:45
- **任务等级**：L2

## 一、问题分析

**核心症状**：用户报告「API Key 输入框默认不用输入，但曾经输入过后就会自动填充，导致每次请求都用错误密码、全部失败」。输入框位于 `ChatConfigPanel.vue` 的「接入凭据」卡片，placeholder 为 `sk-...（填写后启用个人 Key 模式）`。

**根本原因（三层叠加）**：

1. **浏览器密码管理器自动填充**：模板已有 `autocomplete="off"`，但主流浏览器（Chrome/Edge）对 `type="password"` 字段**忽略该值**，仍把历史输入的凭据填回输入框。`v-model` 捕获后写入 `config.userConfigDraft.api_key`。
2. **请求层无差别透传**：`agentConfig/llmCall.ts` 的后端代理分支（第 145–156 行）与 `agentConfig/personalConfig.ts` 的 `loadAvailableModels`（第 107–117 行），只要草稿 `api_key` 非空就作为 `override_api_key` 透传。自动填充的错误 Key 因此直接进入每一次请求。
3. **后端残留无法自愈**：用户清空输入框点「保存配置」时，`saveUserConfig` 的未填 Key 分支（`personalConfig.ts` 第 260–264 行）提交的 `backendPayload` **不含** `clear_personal_key`；后端 `db.py::_upsert_agent_user_config_sync` 第 232 行在 updates 缺 `api_key` 时保留旧值，运行时 `db.py` 第 668 行又令 `api_key = personal_key`（个人 Key 优先于平台 Key）。结果是：即使前端清空，后端仍持续使用已存的错误 Key，请求永久失败。

**受影响模块**：

| 层 | 文件 | 改动点 |
|---|---|---|
| 前端视图 | `ChatConfigPanel.vue` | 输入框 autocomplete 语义 + 挂载清空 |
| 前端逻辑 | `ChatConfigPanel.ts` | 新增 key 输入框 ref 与 onMounted 兜底 |
| 前端配置 | `agentConfig/personalConfig.ts` | 未填 Key 保存时提交清除标记 |
| 后端 | `agent_chat/db.py` | **不改**——`clear_personal_key` 字段已原生支持（第 254–255 行） |

## 二、候选方案对比

| 方案 | 做法 | 结论 |
|---|---|---|
| A 仅改 autocomplete | `off` → `new-password` | ❌ 不足：无法清除后端已存错误 Key，且 Safari 对 `new-password` 亦有忽略先例 |
| B 仅清后端 | 保存时提交 `clear_personal_key` | ❌ 不足：输入框视觉上仍显示错误 Key，用户无法确认状态 |
| C 视图阻断 + 后端自愈 | 输入层阻断自动填充 + 保存时清除残留 | ✅ 采用：同时覆盖「新填充」与「旧残留」，不改动请求透传设计（保留合法 override 能力） |
| D 请求层禁透传草稿 Key | 后端代理分支不再读 `draft.api_key` | ❌ 否决：破坏「代理模式下临时覆盖上游」的既有能力，超出本报告范围 |

## 三、解决方案

1. **视图层**：输入框 `autocomplete` 由 `off` 改为 `new-password`（浏览器对该值的尊重度显著高于 `off`），补 `name` 属性避免被密码管理器识别为登录凭据；新增 `ref="apiKeyInputRef"`，`onMounted` 时把 DOM `value` 强制清空——兜底密码管理器在挂载后的延迟填充。
2. **配置层**：`saveUserConfig` 未填 Key 分支向 `backendPayload` 增加 `clear_personal_key: true`，令「清空输入框 + 保存配置」与「清除个人 Key」按钮等效，后端旧 Key 被真正删除。
3. **状态一致性**：`clearPersonalKey` 原已提交清除标记，保持不变；本次修复的是「保存」路径的遗漏。

```mermaid
flowchart LR
    A[历史错误 Key] -->|浏览器密码管理器| B[输入框自动填充]
    B -->|v-model| C[draft.api_key]
    C -->|override_api_key| D[后端代理请求]
    C -->|保存配置 backendPayload 无清除标记| E[(agent_user_config.api_key)]
    E -->|runtime 个人 Key 优先| D
    D --> F[401 / 请求失败]
    G[autocomplete=new-password + onMounted 清空] -.阻断.-> B
    H[保存时 clear_personal_key] -.清除.-> E
```

## 四、修改内容

- `ChatConfigPanel.vue`：API Key 输入框 autocomplete 语义与 name 属性；新增 ref。
- `ChatConfigPanel.ts`：新增 `apiKeyInputRef` 与 `onMounted` 清空逻辑。
- `personalConfig.ts`：未填 Key 保存分支提交 `clear_personal_key: true`。

## 五、修改原因

修复「输入框自动填充历史错误 Key 导致请求持续失败」的用户报告问题；同时补齐后端清除路径的遗漏，使前端清空操作能真正生效。

## 六、影响范围

- Agent 对话的「接入凭据」配置面板（个人 Key 模式入口）。
- 三种路由模式：默认 AI、后端代理不受输入层改动影响；个人 Key 模式的保存行为新增清除标记（仅在未填 Key 时）。
- 后端 DB schema、请求协议字段均无变更。

## 七、性能指标

未实测（本项为表单行为修正，不涉及渲染或网络热路径；挂载时仅多一次同步赋值与一次 DOM 清空）。

## 八、测试方案

**Agent 已执行**：

- `tsc --noEmit` 类型检查（若沙盒依赖可用）。
- UI 约定门禁、结构树门禁、配置登记门禁。
- 逐行审查 `clear_personal_key` 在 `db.py` 的既有处理，确认无需后端改动。

**待用户实机验证**：

1. 打开 AI 对话设置面板 → 展开「接入凭据」，确认 API Key 输入框为空（不再自动填充历史 Key）。
2. 若此前曾保存过错误 Key：清空输入框后点「保存配置」，随后发一条消息，确认请求不再携带旧 Key、恢复正常。
3. 主动点「清除个人 Key」按钮，确认状态提示切换为后端代理模式。

## 九、变更文件清单

| 路径 | 说明 |
|---|---|
| `frontend/src/domains/common/chat/components/ChatConfigPanel.vue` | 输入框 autocomplete/name/ref 调整 |
| `frontend/src/domains/common/chat/components/ChatConfigPanel.ts` | 挂载时清空 DOM value 的兜底逻辑 |
| `frontend/src/domains/common/chat/composables/agentConfig/personalConfig.ts` | 未填 Key 保存时提交 clear_personal_key |
| `README.md` | 版本号 V3.7.26（三处） |
| `Docs/Guide/CHANGELOG.md` | 追加 V3.7.26 条目 |

## 十、遗留与风险

- **状态不一致（未改动）**：刷新页面后 `isPersonalMode` 初始为 `false`，但后端 DB 若仍存个人 Key，`runtime` 会优先用它，前端显示「后端代理模式」而实际走个人 Key。本次通过「保存时清除」缓解，彻底修复需引入启动时 `has_personal_key` 同步，属独立 L2 任务。
- **浏览器差异**：`autocomplete="new-password"` 在主流 Chromium 有效，Safari 有个别忽略先例；DOM 清空兜底覆盖挂载后填充，但极端场景（用户手动触发密码管理器填充）仍需用户主动清除。
- **工作区已有他人改动**：`backend/app.py`、`registerCesiumTreePort.ts`、`LayerControlPanel.vue` 的既有修改与本次任务无关，未触碰。

## 十一、交接块

- **本次版本**：V3.7.26（2026-12-09）
- **任务等级**：L2
- **一句话结论**：阻断 API Key 输入框的浏览器自动填充，并让「清空 + 保存」真正清除后端残留 Key，修复历史错误 Key 导致的请求持续失败。
- **改动文件**：见第八节。
- **日志路径**：`Docs/LLM_record/26-12/2026-12-09/2026-12-09-api-key-autofill-fix.md`
- **门禁结果**：CheckStructureTree ✅（文档 793 / 磁盘 793 / 漏 0 / 幽灵 0）· CheckConfigRegistry ✅（B1–B4 / F1–F3 全通过）· CheckUiConventions ✅（z-index 84=84 / 原生 select 19=19 / 内联 svg 65=65 / 硬编码色值 990=990）· `vue-tsc --noEmit` ✅（0 错误）。
- **待用户操作**：实机验证第 1–3 步；若后端仍有残留 Key，点一次「清除个人 Key」。
- **遗留与风险**：见第九节。
- **下一步建议**：若用户仍遇自动填充，迁移输入框到非凭据语义控件或引入启动时 `has_personal_key` 同步。
