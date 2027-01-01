# 2027-01-01 Chat Panel 现代化重设计与移动端适配

> 状态：已完成实现并通过本地自动化验证（未执行 `git push`）

## 背景与根因

针对用户反馈 `chat-container`、`service-status`、`bubble assistant-bubble markdown-body` 在桌面与移动端体验不够现代、操作拥挤的问题，排查定位以下 5 处结构与样式根因：

1. **顶栏 `.chat-header` 按钮拥挤**：单行并排 6 个图标按钮，在 360px 触屏宽度下挤压标题且误触率高，低频操作（导出 Markdown、清空对话）缺乏收纳。
2. **`<ChatServiceStatus>` 下拉弹层被裁剪**：当前 `<ChatServiceStatus>` 位于 `.scroll-top-section`（`overflow-y: auto`）内部，三模式切换菜单 `.mode-menu` 容易被滚动容器裁剪。
3. **`.service-status` 两行胶囊杂乱**：堆叠就绪、模式、模型、消耗、额度两行管理后台式 pill，阅读负担重且移动端空间浪费大。
4. **`.bubble.assistant-bubble.markdown-body` 卡片嵌套冗余与移动端溢出**：
   - 助手正文被包在带阴影白卡中，叠合 `.chat-body` 左右留白（`14px + 16px` 双重内边距 ≈ 损去 60px 可用宽度）。
   - 代码块语言标签与复制按钮压在 `pre` 顶部，缺乏清晰独立顶栏和顺畅触控区。
   - `.katex-display` 数学公式块缺乏横向滚动保护，移动端易撑破气泡宽度。
5. **`ChatInputBar.vue` 缺少移动端安全区适配**：底部缺少 `env(safe-area-inset-bottom)`，触屏端仍占位显示 `Enter 发送 / Shift+Enter 换行` 提示。

## 改造方案

1. **国际化文案**：`zh-CN/search-shell.ts` 与 `en-US/search-shell.ts` 新增 `moreActions`、`openConfigShort`。
2. **`.chat-container` 与 `.chat-header`（`ChatPanelContent.ts` / `.vue`）**：
   - 将「导出」与「清空对话（保留二次点击确认安全语义）」收纳进 `MoreHorizontal` 溢出菜单；顶栏精简为：新建、历史会话（保留 `data-session-toggle="true"` 与角标）、配置、更多、关闭。
   - **结构修复**：将 `<ChatServiceStatus>` 移出 `.scroll-top-section`，直接置于 `.chat-header` 下方；仅在 `showUserConfig` 为真时渲染 `.scroll-top-section`。
   - 画布统一为简洁 `--bg-primary`，配细分割线与 `@media (pointer: coarse)` ≥40px 触控区。
3. **`.service-status` 单行现代化工具条（`ChatServiceStatus.ts` / `.vue`）**：
   - 左侧合并为统一的「状态点 + 模式 + 精简模型名 + 下拉箭头」触发器（`.mode-trigger`）；右侧仅留精简额度胶囊（额度模式/耗尽时显示）与详情折叠按钮。
   - 升级 `.mode-menu` 三选一卡片与底部快捷配置栏（`.mode-menu-footer`）；移动端（`<=700px`）改为通栏浮层（左右 10px 留边）防溢出。
   - 可折叠详情区与额度耗尽警告继续完整保留。
4. **`.bubble.assistant-bubble.markdown-body` 文档流排版（`ChatMessageList.vue`）**：
   - 助手正文去卡片化为无边框文档流（`background: transparent; box-shadow: none; padding: 2px 0;`），错误/连接态保留柔和卡片区分。
   - 优化标题层级、段落与列表呼吸感；代码块增加独立顶栏带、横向触控滚动与触屏常显复制按钮；表格与 `.katex-display` 增加 `-webkit-overflow-scrolling: touch` 横向滚动防破版。
   - 空状态 Hero 推荐指令升级为 2 列网格卡片；`assistant-actions` 允许 `meta-pills` 自然换行防挤扁操作按钮。
5. **`ChatInputBar.vue` 移动端抛光**：
   - 底部适配 `env(safe-area-inset-bottom, 0px)`，输入外壳圆角 `18px`，触屏隐藏桌面快捷键提示，保留移动端 `16px` 字号防 iOS 自动放大。

## 验收标准

- 严格遵守仓库约定：零硬编码十六进制色值、零数字 `z-index` 魔数、仅用 `@lucide/vue` 图标、触屏 ≥40px 触控目标、`.ts` ≤700 行、不执行 `git push`。
- 通过全部 8 项仓库一致性门禁（`CheckStructureTree`、`CheckDocumentation`、`CheckConfigRegistry`、`CheckDomainDeps`、`CheckVueParadigm`、`CheckUiConventions`、`CheckVersionConsistency`、`CheckArchGuardrails`）。
- 通过 `npm run typecheck`、`npx eslint <changed files> --max-warnings=0`、`npx vitest run tests/agent-config/ tests/ui/chatEnhancements.test.ts tests/ui/chatWelcomeRebuild.test.ts tests/auth/agentStream401.test.ts`。
- 回填验证结果，区分 `Automated Verified` 与 `Needs Real-Device / Manual Verification`。

## 实际变更与验证结果

### Automated Verified
- **前端检查**：
  - `npm run typecheck` → **0 errors**
  - `npx eslint src/domains/common/chat/components/ChatPanelContent.ts src/domains/common/chat/components/ChatPanelContent.vue src/domains/common/chat/components/ChatServiceStatus.ts src/domains/common/chat/components/ChatServiceStatus.vue src/domains/common/chat/components/ChatMessageList.vue src/domains/common/chat/components/ChatInputBar.vue src/locales/zh-CN/search-shell.ts src/locales/en-US/search-shell.ts --max-warnings=0` → **0 errors, 0 warnings**
  - `npx vitest run tests/agent-config/ tests/ui/chatEnhancements.test.ts tests/ui/chatWelcomeRebuild.test.ts tests/auth/agentStream401.test.ts` → **11 files / 54 passed**
- **仓库一致性门禁（8/8 全部通过）**：
  - `CheckStructureTree.py --quiet` → **1122/1122（漏登记 0、幽灵 0）**
  - `CheckDocumentation.py --quiet` → **224/224（TODO 48/48）**
  - `CheckConfigRegistry.py -q` → **通过**
  - `CheckDomainDeps.py frontend/src` → **0**
  - `CheckVueParadigm.py frontend/src` → **94 个组件全部通过**
  - `CheckUiConventions.py` → **`z-index=0`、`select=0`、`svg=12/12`、`hex=168/169`**
  - `CheckVersionConsistency.py` → **V3.7.66 一致**
  - `CheckArchGuardrails.py --quiet` → **FE/BE SCC=0、`inlineVue>150=0`、`TS>700=23/23`、`PY>850=2/2`**

### Needs Real-Device / Manual Verification
- 桌面侧栏与移动端（320px/360px/390px）实机检查 `.chat-header` 溢出菜单（导出 Markdown、清空二次点击确认不误关菜单）。
- 实机确认 `<ChatServiceStatus>` 移出 `.scroll-top-section` 后三模式切换菜单在任何视口均不被裁剪，且移动端通栏浮层左右 10px 留边正常。
- 实机验证 `.bubble.assistant-bubble.markdown-body` 去卡片化文档流、长代码横向滑动与触屏复制按钮、宽表格及块级 `.katex-display` 数学公式横向滚动不破版。
- iOS/Android 实机确认 `ChatInputBar` 底部 `env(safe-area-inset-bottom)` 留白、16px 输入不自动放大，及触屏隐藏快捷键提示文案。
