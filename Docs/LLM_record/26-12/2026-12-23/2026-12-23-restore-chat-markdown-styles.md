# 恢复 Chat 对话原始字体栈与排版字号（保留优化效果）

- **日期**：2026-12-23
- **范围**：`frontend/src/domains/common/chat/components/ChatPanelContent.vue`、`frontend/src/domains/common/chat/components/ChatMessageList.vue`
- **状态**：已完成（自动化门禁与测试全部通过，待人工视觉复验）

---

## 一、用户反馈与根因定位

对比用户上传的两张截图与 `HEAD` 代码：
- **根本原因**：`ChatPanelContent.vue` 根容器 `.chat-container` 在前序重构中将 `font-family` 从：
  ```css
  -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif
  ```
  改为了 `var(--font-base)`（`'PingFang SC', 'Microsoft YaHei', ...`）。在 Windows 下，`--font-base` 将**英文、数字与标点也强制落入 `Microsoft YaHei`**（变宽发软），而原字体栈会让英文/数字使用清晰的 `Segoe UI`、中文回退 `Microsoft YaHei UI`。
- **附带字号/等宽栈偏移**（`ChatMessageList.vue`）：
  - `.bubble` 由 `0.93em` 被改为 `13.5px`；
  - `.think-content` 由 `font-size: 0.95em; line-height: 1.6;` 被改为 `12px / 1.58`；
  - `.markdown-body` 的 `h1`–`h4` 由 `1.4em / 1.25em / 1.15em / 1em` 被缩为 `1.3em / 1.15em / 1.04em / 0.98em`；
  - `code:not(pre code)`、`table`、`.code-block-wrapper pre`、`.code-lang-badge` 的字号与 `ui-monospace` 等宽字体栈被替换。

---

## 二、修订方案（精准恢复字体，保留全部优化效果）

用户明确要求「主要是字体要改回来，你优化的效果可以保留」（并已撤回上一轮对 `.markdown-body` 配色/卡片的整体回退），因此本次仅恢复字体与字号栈：
1. `ChatPanelContent.vue`：`.chat-container` 的 `font-family` 恢复为 `-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif`。
2. `ChatMessageList.vue`：
   - `.bubble` 恢复 `font-size: 0.93em;`；
   - `.think-content` 恢复 `font-size: 0.95em; line-height: 1.6;`；
   - `.markdown-body` 恢复 `h1`–`h4` 原始字号（`1.4em / 1.25em / 1.15em / 1em`）、`table` 字号 `0.92em`、`code:not(pre code)` 字号 `0.9em`、`.code-block-wrapper pre` 字号 `0.88em`，以及 `code/pre/code-lang-badge` 的原始 `ui-monospace, SFMono-Regular, Menlo, ...` 等宽字体栈。
3. **保留不变**：统一回合头/底栏、自动折叠思考胶囊、单工具步骤胶囊、粘底自动滚动、软阴影白卡、主题令牌配色（`hardcoded_hex` 维持 `606`）、`useMarkdownRenderer.ts` 代码复制按钮修复、双击确认与居中 Hero 快捷胶囊。

---

## 三、验收标准

- 7 项仓库一致性门禁全部 exit 0（`hardcoded_hex` 保持 `606` 不回退）。
- 前端 `npm run typecheck`、`npx eslint src/domains/common/chat --max-warnings=0`、`npx vitest run tests/ui/chatEnhancements.test.ts tests/ui/chatWelcomeRebuild.test.ts` 全绿。
- 人工复验：Windows 下中英文与坐标数字恢复 `Segoe UI` + `Microsoft YaHei UI` 清晰观感，同时新回合头/底栏、步骤胶囊、自动折叠与自动滚底效果均保留。

---

## 四、执行与验证结果

### Automated Verified
- **7 项仓库一致性门禁（全部 exit 0）**：
  - `CheckStructureTree.py --quiet`：`920/920`（漏登记 `0`、幽灵 `0`）
  - `CheckDocumentation.py --quiet`：后端结构树 `143/143` · TODO `46`（漏索引 `0`）
  - `CheckConfigRegistry.py -q`：通过
  - `CheckDomainDeps.py frontend/src`：`TOTAL: 0`
  - `CheckVueParadigm.py frontend/src`：`89` 个组件全部通过
  - `CheckUiConventions.py`：`z-index: 0/0`、`select: 0/0`、`inline_svg: 12/12`、`hardcoded_hex: 606/606`（未改动基线）
  - `CheckVersionConsistency.py`：`V3.7.44` 一致
- **前端校验（`frontend/` 目录，全部 exit 0）**：
  - `npm run typecheck`（`vue-tsc --noEmit`）：通过（`TSC:0`）
  - `npx eslint src/domains/common/chat --max-warnings=0`：0 errors / 0 warnings（`ESLINT:0`）
  - `npx vitest run tests/ui/chatEnhancements.test.ts tests/ui/chatWelcomeRebuild.test.ts`：`2 passed (2)`、`11 passed (11)`（`VITEST:0`）

### Needs Real-Device / Manual Verification
- 刷新页面后对比 Windows 下英文、数字与坐标文本（`OpenLayers 2D`、`118.906132°E` 等）是否恢复清晰的系统字体（`Segoe UI` + `Microsoft YaHei UI`）。
- 确认统一回合头/底栏、自动折叠思考胶囊、工具步骤胶囊、软阴影白卡与自动滚底效果均完整保留。
