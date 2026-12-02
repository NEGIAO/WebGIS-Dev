# 2026-12-02 · zh-CN 文案 emoji 图标化整改

## 日期与时间
2026-12-02 10:53

## 任务等级
L2（常规：跨 5 个 locale 命名空间 + 多个消费组件，涉及版本号、日志、门禁全流程）

## 问题分析
**核心症状**：`frontend/src/locales/zh-CN/` 下 30 处文案把 emoji 当图标用（`🔑/🤖/🧹/📍/⏳/❗/🔔/⚙️` 等），违反 `Docs/Force_command.md` §3「UI 图标规范：Vue 模板统一用 `@lucide/vue`，禁止 emoji 作图标」。

**根本原因**：i18n 文案层直接内嵌装饰性 emoji，把「文案」与「图标」两个关注点耦合在字符串里；emoji 跨平台字形不一致，且不能随 `currentColor`、`size`、`stroke-width` 适配主题与触屏档。

**受影响模块**：
- 文案层：`zh-CN/{ui,misc,search-shell,cesium-basic,admin}.ts`（5 个文件，30 处）
- 消费层：`ChatServiceStatus`、`ExtentPicker` / `CesiumExtentPicker`、`TOCPanel`、`ApiKeysManagementPanel`（需补 Lucide 图标）
- 纯文本消费层：Cesium lil-gui 按钮标签、toast / message 内容、placeholder、`apiManagement.quotaNote`（当前无引用）——只能去 emoji，不具备组件插槽

**候选方案对比**：
1. **只删 emoji，不补图标**：改动最小，但原标题 / 模式徽章 / 状态提示失去视觉标识，与仓库既有「AdminControlPanel 用 Lucide 替换 emoji」的做法不一致。
2. **i18n 插值注入组件**：在 `t()` 里放 `{icon}` 占位并渲染组件，通用但需改 i18n 核心与所有调用点，超出本次范围。
3. **文案去 emoji + 消费点按语义补 Lucide 图标**（选用）：与既有整改路径一致；浏览器可渲染组件的消费点补图标，lil-gui / toast / placeholder 等纯文本场景仅去 emoji，不臆造渲染能力。

**选定理由**：方案 3 遵守 Force_command §3 图标规范，同时不越权改造 i18n 内核；纯文本场景保持语义完整、视觉干净。

## 范围边界（先读后改的既有状态）
- 工作区已存在他人/前序会话的暂存改动：`AdminControlPanel.ts/.vue`、`en-US/admin.ts`、`zh-CN/admin.ts` 的 emoji→图标整改（envStatusTitle / mapDefaultConfig / save / resetDefault / llmConfigTitle 等）。**本次不覆盖、不回退、不代提交**，仅在 `zh-CN/admin.ts` 继续处理剩余 emoji 行。
- `en-US/` 同名 30 处 emoji 同样不合规，但用户明确指向 `zh-CN` 目录，按 §2.5 不扩大范围；记入遗留项。
- 仓库内另有硬编码 emoji 文案（`chat/composables/agentConfig/routing.ts`、`personalConfig.ts`），同样不在本次目录范围，记入遗留项。
- 箭头符号（`← → ↔ ↕`）、掩码点（`●`）与勾选符（`✓`）非 emoji，按约定保留。

## 修改计划（实施前）
1. `zh-CN/ui.ts`：2 处；`zh-CN/misc.ts`：1 处；`zh-CN/search-shell.ts`：7 处；`zh-CN/cesium-basic.ts`：7 处；`zh-CN/admin.ts`：12 处，全部改为纯文本。
2. `ChatServiceStatus.ts/.vue`：模式徽章按 `Bot / KeyRound / ShieldCheck` 动态渲染 Lucide 图标，替代原 🤖/🔑/🛡️。
3. `ExtentPicker.ts/.vue`、`CesiumExtentPicker.ts/.vue`：框选提示补 `BoxSelect` 图标，替代 🔲。
4. `TOCPanel.ts/.vue`：上传提示补 `AlertTriangle` / `Info`，替代 ❗/🔔；触屏档 glyph 同步放大。
5. `ApiKeysManagementPanel.ts/.vue`：标题、5 张密钥卡、3 个区块标题与默认 AI 状态注释补 `KeyRound / MapPinned / Bot / Globe2 / Snowflake / RefreshCcw / Settings2 / CheckCircle2 / AlertTriangle`，替代原 emoji。
6. 纯文本消费点（lil-gui status 标签、chat 欢迎词/停止/历史精简/toast、MapContainer 加载层、quotaNote）仅去 emoji，不新增组件。

## 修改内容
1. **文案层**：`zh-CN/{ui,misc,search-shell,cesium-basic,admin}.ts` 共 30 处 emoji 清除，全部改为中文纯文本；箭头 / 掩码点 / 勾选符等非 emoji 符号保留。
2. **AI 模式徽章**：`ChatServiceStatus.ts` 新增 `modeIcon` computed（`Bot / KeyRound / ShieldCheck`），`.vue` 以 `<component :is>` 渲染；原 🤖/🔑/🛡️ 从文案移除。
3. **框选提示**：`ExtentPicker` 与 `CesiumExtentPicker` 的 `.ts/.vue` 补 `BoxSelect`，替代 🔲 提示图标。
4. **上传提示**：`TOCPanel` 补 `AlertTriangle / Info`，替代 ❗/🔔；`.upload-crs-tip span` 由 block 改 flex 对齐。
5. **API 密钥面板**：`ApiKeysManagementPanel` 补 `KeyRound / MapPinned / Bot / Globe2 / Snowflake / RefreshCcw / Settings2 / CheckCircle2 / AlertTriangle`，覆盖标题、5 张密钥卡、3 个区块标题与默认 AI 配置两态注释。
6. **移动端基线**：上述新增图标均写入 `@media (pointer: coarse)` glyph 放大档（ChatServiceStatus、两个 Picker、TOCPanel、ApiKeysManagementPanel）。
7. **版本收尾**：根 README 与 `Docs/README_EN.md` 三处同步 V3.7.24；CHANGELOG 顶部追加条目。

## 修改原因
`Force_command.md` §3 明确禁止 emoji 作图标（跨平台字形不一致、无法继承 `currentColor`、无法用 `size` / `stroke-width` 控制）。既有 AdminControlPanel 已按 Lucide 路径整改，本次把同一规范推广到 zh-CN 文案层及其消费点，保持图标语义可维护、主题自适应。

## 影响范围
- i18n 文案：zh-CN 的 5 个命名空间文件（不改键名与层级，不改 en-US）。
- Vue 消费层：chat 状态栏（common/chat）、双引擎框选组件（common/components）、图层目录上传区（common/layer-tree）、API 密钥管理（common/user）。
- 纯文本消费层：Cesium lil-gui 分析按钮标签、chat 欢迎词 / placeholder / 停止与历史精简消息、MapContainer 加载层、未引用的 `apiManagement.quotaNote`。
- 文档层：README 中英文、CHANGELOG、本日志。

## 解决方案
按「文案去装饰 → 消费点按渲染能力补图标」两段式处理：Vue 模板可挂组件的位置补 Lucide；lil-gui / toast / placeholder 等纯文本通道只保留干净文案。图标导出名已在 `@lucide/vue` 1.61.0 的 `lucide-vue.d.ts` 中逐一核对。跨文件关系如下（供审查）：

```mermaid
flowchart TB
    subgraph Before[改造前]
        A1["zh-CN locale 字符串内嵌 emoji"] --> A2["Vue 模板 t() 直接渲染"]
        A1 --> A3["lil-gui / toast / placeholder 原样输出"]
    end
    subgraph After[改造后]
        B1["zh-CN locale = 纯文本"] --> B2["Vue 模板: Lucide 图标 + t() 文本"]
        B1 --> B3["lil-gui / toast / placeholder: 纯文本"]
        B2 --> C1["ChatServiceStatus: Bot / KeyRound / ShieldCheck"]
        B2 --> C2["ExtentPicker × 2: BoxSelect"]
        B2 --> C3["TOCPanel: AlertTriangle / Info"]
        B2 --> C4["ApiKeysManagementPanel: 9 类图标"]
    end
    Before --> After
```

## 性能指标
不涉及（纯文案与图标渲染调整，无可比对前后性能数据）。

## 测试方案
### Agent 已执行
1. 字符级扫描 `frontend/src/locales/zh-CN/*.ts`：emoji 命中 **0**（仅余 `← → ↔ ↕ ● ✓` 等非 emoji 符号）。
2. `npm run typecheck`（`vue-tsc --noEmit`）：**通过**，退出码 0。
3. `python Scripts/CheckStructureTree.py`：文档条目 781 / 磁盘文件 781，漏登记 0、幽灵条目 0，**通过**。
4. `python Scripts/CheckConfigRegistry.py`：B1–B4 / F1–F3 全绿，**通过**。
5. 平台红线自查：除已知假阳性 `xray`（`maxRayDistance` / `raymarch` 体积云参数）外无命中；`deploy/.env` 三项生产基线未命中。本任务未触后端 / 部署面，仍按 §11.2 执行留痕。
6. `git status --short`：未执行任何 Git 写操作；前序会话的暂存改动保持原样。

### 待用户实机验证
1. AI 助手底部状态条：分别进入默认 AI / 个人 Key / 后端代理三模式，确认徽章显示机器人 / 钥匙 / 盾牌图标，文案无 emoji，点击交换行为不变。
2. 在线底图导出 / 框选面板：触发框选，确认提示行左侧为方框选择图标、文案无 🔲；二维与三维两侧均检查。
3. 图层目录上传区：确认文件大小与格式提示分别带警告 / 信息图标，窄屏不换行挤压。
4. 管理员 → API 密钥管理：标题、5 张密钥卡、备用 Token 池、Agent 对话参数、默认 AI 专属配置标题及两态注释的图标正确；配置 / 未配置切换时 `CheckCircle2` 与 `AlertTriangle` 正确替换。
5. 三维分析面板：通视 / 限高按钮不再显示 emoji（lil-gui 无组件插槽，保留纯文本属预期）。
6. 触屏设备（`pointer: coarse`）：新增图标 glyph 放大生效、文字不被挤压；整页缩小类问题必须真机复验，F12 不算通过。

## 变更文件清单
| 路径 | 说明 |
|---|---|
| `frontend/src/locales/zh-CN/ui.ts` | 上传文件大小 / 格式提示去 emoji |
| `frontend/src/locales/zh-CN/misc.ts` | 框选提示去 emoji |
| `frontend/src/locales/zh-CN/search-shell.ts` | 欢迎词 / placeholder / 停止 / 历史精简 / 三种模式标签去 emoji |
| `frontend/src/locales/zh-CN/cesium-basic.ts` | 7 个分析按钮标签去 emoji |
| `frontend/src/locales/zh-CN/admin.ts` | 12 处密钥管理文案去 emoji（既有暂存的前 5 处改动保留） |
| `frontend/src/domains/common/chat/components/ChatServiceStatus.ts/.vue` | modeIcon computed + 动态 Lucide 图标 + 触屏 glyph |
| `frontend/src/domains/common/components/ExtentPicker.ts/.vue` | BoxSelect 提示图标 + flex 对齐 + 触屏 glyph |
| `frontend/src/domains/common/components/CesiumExtentPicker.ts/.vue` | 同上（Cesium 镜像） |
| `frontend/src/domains/common/layer-tree/components/TOCPanel.ts/.vue` | AlertTriangle / Info 上传提示图标 + 触屏 glyph |
| `frontend/src/domains/common/user/components/ApiKeysManagementPanel.ts/.vue` | 9 类图标覆盖标题 / 卡片 / 区块 / 状态注释 + 触屏 glyph |
| `README.md` / `Docs/README_EN.md` | 版本三处同步 V3.7.24 |
| `Docs/Guide/CHANGELOG.md` | 追加 V3.7.24 条目 |
| `Docs/LLM_record/26-12/2026-12-02/2026-12-02-zh-cn-emoji-to-lucide-icons.md` | 本日志（新建） |

## 遗留与风险
1. `en-US/` 同名 30 处 emoji 同样不合规，但用户仅指定 `zh-CN`，本次未改；中英文界面视觉暂不一致，建议后续单独任务同步。
2. 仓库内另有硬编码 emoji 文案：`chat/composables/agentConfig/routing.ts:187`、`chat/composables/agentConfig/personalConfig.ts:81`，不在本次目录范围。
3. `apiManagement.quotaNote` / `quotaNoteSuffix` 当前无代码引用，仅清理文案；疑似死文案，未越权删除。
4. lil-gui / toast / placeholder 无组件插槽，相关位置只去 emoji 未补图标；如需图标须改造渲染层，超出本次范围。
5. 工作区既有暂存改动（`AdminControlPanel.ts/.vue`、`en-US/admin.ts`、`zh-CN/admin.ts` 前序 hunks）未覆盖、未回退、未代提交；提交顺序由用户决定。
6. 图标导出名已按 `@lucide/vue` 1.61.0 核对且 `vue-tsc` 通过，但尚未做浏览器实机渲染验证；交互与触屏观感待用户按上面清单确认。
