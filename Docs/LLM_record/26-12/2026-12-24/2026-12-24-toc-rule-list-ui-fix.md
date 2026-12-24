# TOC 样式编辑器「规则列表」UI 错位与视觉优化

## 背景与根因

用户反馈 TOC 样式编辑器「分类与规则」下的「规则列表」UI 严重错位重叠且交互体验差（结合截图，5 条条件规则 `0 – 24.8` ~ `113.2 – 143`）：

1. **卡片纵向压缩溢出、上下重叠**：`.rule-list` 为 `display: flex; flex-direction: column; max-height: 290px; overflow-y: auto;`，但子项 `.rule-row` 缺少 `flex: none;`（默认 `flex-shrink: 1`）。当 5 张双行 `.cond-row` 卡片总高度超过 `290px` 时，Flexbox 强行压扁每张卡片，导致 `.cond-bottom`（含 `==` 下拉与 `123` 复选框）直接溢出卡片底边并覆盖下一张卡片。同样问题也会在 `unique` / `class-breaks` 规则数增多时出现。
2. **运算符下拉撑爆网格、匹配值输入框被压没**：全局组件 `ThemedSelect` 默认 `min-width: 140px; width: 100%;`（即使 `compact` 也有 `min-width: 92px`）。在 `.cond-bottom` 的 `grid-template-columns: 62px minmax(0, 1fr) auto;` 布局中，下拉触发器强行突破 `62px` 列宽撑至 `140px`，把中间的匹配值 `<input>` 挤压到接近 `0px` 不可见；同时 `TOCStyleTab.vue` 内其他双列网格（`.field-grid`、`.break-controls-row`）中的 `ThemedSelect` 也存在窄侧栏溢出的潜在风险。
3. **表单可识别性与视觉层级薄弱**：
   - `.cond-bottom` 的匹配值输入复用透明无边框的 `.row-input`，空值时看不到输入边界与占位提示。
   - 条件规则卡片缺少细边框与「头部（色块/标题/删除）↔ 条件（运算符/值/数值）」分隔线。
   - 运算符触发器（32px 高）、色块（18px）、标题（24px）、删除按钮（22px）和原生 `[ ] 123` 复选框高度与圆角不统一，视觉凌乱。
   - 浅色/白色色块缺少柔和内描边，`+ 添加分类 / 规则` 按钮显得像厚重灰块。

## 改动方案

仅修改 `frontend/src/domains/common/layer-tree/components/TOCStyleTab.vue`（不动全局 `ThemedSelect.vue` 默认尺寸，避免影响其它页面）：

1. **修复布局溢出根因**：
   - `.rule-row` 增加 `flex: none;`，彻底消除滚动容器内卡片被压缩重叠的问题（同时覆盖 `unique` / `class-breaks` / `rules` / `other-row`）。
   - `.style-panel :deep(.themed-select)` 设置 `min-width: 0; width: 100%;`，保证本面板内所有 `ThemedSelect`（含双列 `.break-controls-row`、`.field-grid` 及条件行运算符）严格服从所在网格列宽。
   - `.rule-list` 调整为 `gap: 6px; padding: 6px; max-height: 360px;` 并补齐柔和外边框；不额外声明 `scrollbar-width` 以遵循 `theme.css` 统一滚动条规范。
2. **重做条件规则卡片（`.cond-row`）视觉与交互**：
   - 卡片容器采用 `1px solid rgba(var(--shadow-rgb), 0.07)` 细边框 + `9px` 圆角 + `8px` 内边距，支持 hover / focus-within 品牌色轻描边高亮。
   - 顶部 `.cond-top`：统一 `20px` 圆角色块（内描边 `inset` 确保纯白色块清晰可见）、`26px` 标题输入、`24px` 删除按钮。
   - 底部 `.cond-bottom`：顶部以 `1px solid rgba(var(--shadow-rgb), 0.06)` 细分隔线区分层级；三列 `66px minmax(0, 1fr) auto`，统一 `28px` 控件高度与 `6px` 圆角：
     - 运算符：`<ThemedSelect class="cond-op-select" compact ... />`，居中加粗等宽数字对齐，下拉弹层宽度与 66px 触发器自然匹配（足以完整容纳 `==`/`!=`/`<=`/`>=`）。
     - 匹配值：新增独立 `.cond-value-input`，显式边框 + 清晰占位符 + 聚焦光环 + `:inputmode="rule.numeric ? 'decimal' : 'text'"`。
     - 数值开关：由裸原生复选框升级为 `.numeric-chip` 胶囊开关（保留真实 `<input type="checkbox">`、`title`、`aria-label` 与 `focus-within` 键盘焦点环），勾选后切换品牌浅底高亮态。
3. **统一 `unique` / `class-breaks` / `other-row` / 添加按钮细节**：
   - `.rule-row` 统一 `min-height: 36px; padding: 5px 8px; border-radius: 8px;` 及轻边框高亮；`.row-num` 补齐 `26px` 高与细边框；`.other-row` 用虚线弱化；`.add-rule-btn` 改为柔和品牌虚线操作按钮。
   - 补齐 `@media (pointer: coarse)` ≥ 40px 触屏热区（`.cond-op-select :deep(.themed-select-trigger)`、`.cond-value-input`、`.numeric-chip`、`.row-del`、`.add-rule-btn` 等）与 `@media (prefers-reduced-motion: reduce)`。

## 验收标准

- 所有规则模式下（含 5 条及以上 `.cond-row`）卡片不再压缩、不溢出、不重叠，滚动流畅。
- `.cond-bottom` 中 `运算符` / `匹配值输入框` / `123 数值开关` 三列完整可见、等高对齐，匹配值输入框可正常输入。
- `CheckStructureTree.py`、`CheckDocumentation.py`、`CheckDomainDeps.py`、`CheckVueParadigm.py`、`CheckUiConventions.py`、`CheckVersionConsistency.py` 全部通过。
- 前端 `npm run typecheck`、`npx eslint src/domains/common/layer-tree/components/TOCStyleTab.vue --max-warnings=0` 与相关 `vitest` 测试通过。
- 实机 / 浏览器视觉检查留待确认（如本地启动前端服务后验收）。

## 验证结果

### Automated Verified
- **仓库一致性门禁**（全部退出码 0）：
  - `python Scripts/CheckStructureTree.py --quiet`：文档条目 916 / 磁盘文件 916，漏登记 0，幽灵条目 0
  - `python Scripts/CheckDocumentation.py --quiet`：后端 147 / 147，TODO 索引 46 / 漏索引 0
  - `python Scripts/CheckDomainDeps.py frontend/src`：TOTAL 0
  - `python Scripts/CheckVueParadigm.py frontend/src`：89 个范式化组件全部通过
  - `python Scripts/CheckUiConventions.py`：通过（`z-index=0`、原生 `<select>=0`、内联 `<svg>=12`、硬编码十六进制色值 `503=503`）
  - `python Scripts/CheckVersionConsistency.py`：OK（V3.7.46）
- **前端检查**（全部退出码 0）：
  - `npm run typecheck`（`vue-tsc --noEmit`）：通过
  - `npx eslint src/domains/common/layer-tree/components/TOCStyleTab.vue --max-warnings=0`：通过
  - `npx vitest run tests/layer-tree tests/portrayal`：27 个测试文件、212 个用例全部通过

### Needs Real-Device / Manual Verification
- 在浏览器打开任意矢量图层 → 样式面板 → 「分类与规则」→「条件」模式（5 条及以上规则）：
  - 确认卡片不再压扁重叠、滚动顺畅，头部与条件行分隔清晰。
  - 确认运算符下拉框宽度整齐匹配 `66px`、`匹配值` 输入框边界与占位符清晰可见且可正常输入、`123` 数值胶囊开关点击切换高亮态正常。
  - 确认「唯一值」「数值分级」列表及触屏热区（≥ 40px）表现正常。

