# Agent 回复界面重构与自动滚底修复

- **日期**：2026-12-23
- **范围**：`frontend/src/domains/common/chat/components/ChatMessageList.{ts,vue}`、`frontend/src/domains/common/chat/components/ChatPanelContent.ts`
- **状态**：已完成（自动化门禁与测试全部通过，待人工/真机复验）

---

## 一、截图反馈与根因分析

### 1.1 回复界面“奇怪/割裂”的根因
用户截图中一次「定位到南京师范大学」的工具调用对话被拆成了三段互不隶属的视觉块：
1. **重复 `AI 助手` 头栏**：第 1 轮（仅返回工具调用）与第 2 轮（最终文本回复）各自渲染了一套头像 + `AI 助手` + `qwen3.8-max` + `10:49`。
2. **思考框永久展开**：`ChatMessageList.vue` 中 `:open="((!msg.content && !!msg.streamingState) || (!msg.content && !msg.isError)) || undefined"` 导致纯工具轮（`content === ''` 且已完成）在结束后仍永久保持 `已思考 0.9s` 展开状态。
3. **悬空的空操作条**：中间轮没有正文，却依然渲染了独立的复制按钮和 `3.1s 5118 tok` 元信息行，夹在思考框和工具执行栏之间。
4. **过程块过度厚重**：思考框、蓝色左粗条工具栏（像警告横幅）与正文白卡各自满宽堆叠、圆角与阴影不统一，缺乏“同一回合内的步骤 → 正文”主次层次。

### 1.2 无法自动下滑到底部（停在顶部）的根因
1. **CSS `scroll-behavior: smooth` 与粘底检测竞态**：`.chat-body` 启用了全局平滑滚动，`scrollTop = scrollHeight` 触发异步动画；下一帧流式增量触发 `isNearBottom()` 时动画尚未抵达底部，被误判为“用户主动上翻”，从而彻底停止跟随并弹出回到底部悬浮钮。
2. **缺少 `isPinnedToBottom` 状态与 `ResizeObserver`**：仅靠 `scrollHeight - scrollTop - clientHeight < 80` 猜测用户意图，在 `heroMode → 对话态` 切换、Markdown 异步加载撑高、工具卡片展开、或面板 `v-show` 恢复显示时极易丢失粘底；组件挂载和切回 `chat` 页签时也未强制置底。

---

## 二、选定方案（零存储结构变更，100% 向后兼容）

### 2.1 统一回合视觉编排（纯 `computed` 派生的 `turnMeta`，不改 `messages` 数组）
- 连续的 `assistant` / `toolStatus` 消息合并为同一逻辑回合：
  - **头栏仅在回合首条消息渲染一次**（模型名取回合内最新非空模型）。
  - **过程步骤（思考 / 工具）采用统一轻量化可折叠胶囊**：
    - 思考块**仅在实时流式思考/无正文阶段自动展开**，流结束或工具完成立即自动折叠为单行 `已思考 0.9s ⌄`。
    - 工具栏去掉生硬的蓝色粗左条警告样式，改为柔和圆角步骤胶囊；单工具调用时直接展示真实动作名（如 `定位到 "南京师范大学"`）而非泛化的 `已执行 1 项地图操作`。
    - 同一回合内的步骤与正文以左侧细导轨线/紧凑间距（`6px`）串联，回合之间保持 `16px` 呼吸间距。
  - **空正文中间轮不再渲染独立复制按钮、重新生成和碎片化耗时**。
  - **底部操作条与汇总元信息仅在回合末尾渲染一次**（聚合整回合总耗时与总 token）。

### 2.2 确定性粘底自动滚动（Sticky Auto-Scroll）
- 移除 `.chat-body` 上的 `scroll-behavior: smooth`：程序化跟随一律瞬时置底，仅用户点击“回到底部”悬浮钮时使用平滑滚动。
- 引入显式 `isPinnedToBottom` + `lastScrollTop` + `isProgrammaticScroll`：仅在用户真实向上滚动（非程序滚动、非底部附近）时解除粘底；滚回底部附近 48px 内自动恢复粘底。
- 在 `.chat-body-inner` 上挂载 `ResizeObserver`（卸载时 `disconnect`）：内容在流式增量、工具完成、Markdown/KaTeX 异步渲染、面板切换显隐时一旦撑高，只要 `isPinnedToBottom === true` 即刻贴底。
- 在 `onMounted`、会话引用切换（`watch(() => props.messages)`）、Markdown 就绪、发送消息、切回 `chat` 页签时触发置底；`ChatPanelContent.ts` 调用 `scrollToLatest(false)`（瞬时）避免动画竞态。

---

## 三、受影响文件与验收标准

- **修改**：
  - `frontend/src/domains/common/chat/components/ChatMessageList.ts`
  - `frontend/src/domains/common/chat/components/ChatMessageList.vue`
  - `frontend/src/domains/common/chat/components/ChatPanelContent.ts`
- **验收**：
  - 7 项仓库门禁全部通过（`hardcoded_hex` ≤ 606、Vue 范式通过）。
  - 前端 `npm run typecheck`、`npx eslint src/domains/common/chat --max-warnings=0`、相关 `vitest` 全绿。
  - 人工复验：多步工具调用回合只出现一个 `AI 助手` 头栏与底部操作条，中间思考框完成后自动折叠；发送/流式/切回 tab 时始终自动平滑跟随到底部，主动上翻阅读时不抢滚。

---

## 四、执行与验证结果

### Automated Verified
- **7 项仓库一致性门禁**（仓库根目录运行，全部 exit 0）：
  - `CheckStructureTree.py --quiet`：文档条目 `920` · 磁盘文件 `920` · 漏登记 `0` · 幽灵条目 `0`
  - `CheckDocumentation.py --quiet`：后端结构树 `143/143` · TODO 索引 `46`（漏索引 `0`）
  - `CheckConfigRegistry.py -q`：配置登记门禁全部通过
  - `CheckDomainDeps.py frontend/src`：`TOTAL: 0`
  - `CheckVueParadigm.py frontend/src`：范式化组件 `89` 个全部通过
  - `CheckUiConventions.py`：`z-index: 0/0`、`select: 0/0`、`inline_svg: 12/12`、`hardcoded_hex: 606/606`
  - `CheckVersionConsistency.py`：`V3.7.44` 一致
- **前端检查**（`frontend/` 目录执行，全部 exit 0）：
  - `npm run typecheck`（`vue-tsc --noEmit`）：通过（`TSC:0`）
  - `npx eslint src/domains/common/chat --max-warnings=0`：0 errors / 0 warnings（`ESLINT:0`）
  - `npx vitest run`：`141` 个测试文件 / `988` 条用例全部通过（`8.53s`）

### Needs Real-Device / Manual Verification
- 真实多步工具调用回合（如「定位到南京师范大学」）在绿/蓝两套主题下的视觉验收：确认仅显示单个 `AI 助手` 头栏与底部操作栏，中间轮思考胶囊完成后自动收起，单工具胶囊直接展示真实动作名。
- 自动滚底体验：长流式输出、从 `heroMode` 发起对话、切换会话、切离并切回 `chat` 页签时均自动贴底；主动上翻阅读时不抢滚且出现悬浮按钮，点击悬浮按钮平滑回底。
- 移动端真机（`@media (pointer: coarse)`）：确认步骤胶囊与操作按钮触控尺寸达标、软键盘弹出/收起时视口与滚底表现正常。
