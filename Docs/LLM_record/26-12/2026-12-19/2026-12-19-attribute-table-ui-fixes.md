# 图层属性表（AttributeTable）UI 与交互 Bug 修复日志

> 日期：2026-12-19  
> 范围：`frontend/src/domains/ol/layer/components/AttributeTable.vue`、`AttributeTable.ts`、`frontend/src/domains/common/attribute/stores/useAttrStore.ts`

## 1. 排查发现的问题清单

### 视觉 / 图标损坏（高优）
1. **`@lucide/vue` 线型图标被旧 CSS 的 `fill: currentColor` / `stroke: none` 破坏**：
   - `.pro-header-icon`（标题表格图标）设了 `fill: currentColor` → 渲染为实心色块；
   - `.win-btn svg`（最小化/关闭窗口按钮）设了 `stroke: none; fill: white;` → **完全隐形看不见**；
   - `.icon-check`（视图筛选复选框对勾）设了 `fill: var(--brand-accent)` → 渲染异常；
   - `.pro-icon-field`（工具栏全部图标）设了 `fill: currentColor` → 渲染为实心色块；
   - `.header-sort-caret svg`（表头排序箭头）设了 `fill: currentColor` → 渲染异常；
   - `.row-act svg`（行内定位与删除按钮）设了 `fill: currentColor` → 渲染为实心色块。
2. **清除搜索按钮使用裸字符 `×`**，未统一使用 `@lucide/vue` `<X>` 图标。
3. **大量硬编码浅色色值（`#fff`、`#f4f6f5`、`#fafbfa`、`#46504a` 等）**，在深色主题下会出现刺眼白底与对比度失效，需统一改用主题 CSS 变量（`--bg-primary` / `--bg-secondary` / `--bg-hover` / `--bg-brand-light` / `--border-light` / `--text-primary` / `--text-secondary` / `--text-muted`）。

### 布局 / 交互 / 无障碍 Bug（高优）
4. **列宽拖拽热区被裁剪**：`.cell` 设了 `overflow: hidden`，而 `.col-resize-grip` 为 `right: -5px; width: 10px`，导致右侧一半热区被裁切。改为 `right: 0; width: 8px`。
5. **最小化时八向缩放锚点仍可交互**：最小化到 36px 标题栏时 `.resize-grip` 未隐藏。改为 `v-show="!isMinimized"`。
6. **窗口按钮光标错误**：`.win-btn` 使用了 `cursor: default`，应为 `cursor: pointer`。
7. **只读模式（`readonly`，3D 实体）下工具栏「删除选中」按钮仍可见可点**：行内删除按钮已有 `v-if="!readonly"`，工具栏漏加。
8. **右侧操作列未固定**：宽表横向滚动时「定位/删除」滚出可视区。改为 `position: sticky; right: 0` 并同步斑马纹/选中/悬停背景；左侧 OID 固定列同样补齐斑马纹/悬停背景一致性。
9. **字段设置面板高度固定 `210px` 且缺横向滚动**：窗口缩到最小高度 `280px` 时把主数据表压到 0 高；窄屏时表格横向溢出。改为 `max-height: min(210px, 45%)` + `.pro-field-grid` `overflow: auto`。
10. **`.pro-toggle` 使用 `display: none` 隐藏原生 checkbox**：导致键盘无法聚焦、无障碍失效。改为 visually-hidden 并补齐 `:focus-visible` 焦点环。
11. **触控热区不足**：`@media (pointer: coarse)` 下 `.pro-toolbar-btn`、`.win-btn`、`.row-act`、`.pro-search-clear` 不足 40px。
12. **标题栏缺少双击最小化/恢复**。

### 状态与编辑 Bug
13. **单元格单击即弹输入框，与行选中/双击缩放冲突**：改为双击数据单元格进入编辑（`@dblclick.stop`），单击仅选中高亮，避免误触编辑框；同时补上 `readonly` 鼠标态与 `commitCellEdit` 的 `target.columnKey === field.key` 校验，防止快速切换单元格写错字段。
14. **统计无有效数值时显示 `0.00` 误导用户**：改为 `—`。
15. **`stopColResize` 恢复光标用 `'auto'`**：改为 `''`，避免覆盖外部光标状态。
16. **`useAttrStore.setFieldAlias` 强制 `alias || fieldKey`**：导致用户在字段面板无法清空输入框重新输入别名。改为保留真实字符串（显示/导出侧本身已有 `field.alias || field.key` 回退）。
17. **窄表无数据时或 `colResize` 异常时，`grid-template-columns` 与容器右缘留白/标题不齐**：为 `.pro-tr` 与 `.pro-th-group` 保证 `min-width: 100%`。

## 2. 验证结果

### Automated Verified
- **Vue 模板纯 JS 编译校验**：`AttributeTable.vue` 通过 `vue/compiler-sfc` + `new Function(...)` 校验。
- **前端类型检查**：`cd frontend && npm run typecheck` → **exit 0**。
- **ESLint**：`npx eslint src/domains/ol/layer/components/AttributeTable.ts src/domains/ol/layer/components/AttributeTable.vue src/domains/common/attribute/stores/useAttrStore.ts --max-warnings=0` → **exit 0**。
- **单元测试**：`npx vitest run tests/attribute/attrStoreP24.test.ts tests/layer-tree/styleEditableTargets.test.ts` → **2 文件 11 用例全部通过**。
- **仓库门禁**：
  - `python Scripts/CheckVueParadigm.py frontend/src` → 通过。
  - `python Scripts/CheckUiConventions.py` → 通过（硬编码十六进制色值从基线 703 降至 **672**）。

### Needs Real-Device / Manual Verification
- 浏览器实际打开图层属性表（含浅色/深色主题、宽表横向滚动、窄窗口缩放、字段设置展开、单元格双击编辑、3D 只读模式、最小化/恢复），核对全部图标、固定列与触控热区表现。
