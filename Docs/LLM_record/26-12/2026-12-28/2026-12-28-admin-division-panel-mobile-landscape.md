# 2026-12-28 AdministrativeDivisionPanel 移动端与横屏塌陷修复

## 根因分析

1. **横屏宽度塌陷至 40px（关键根因）**：
   - `AdministrativeDivisionPanel.vue` 挂载在 `ControlsPanel.vue` 的 `.sidebar-shell`（`position: relative; height: 100vh;`）内，而外层 `HomeView.vue` 的 `.Control-panel` 在桌面与移动端横屏（宽度 > 768px，例如 844×390、812×375、892×412 等手机横屏）下可见且**固定宽度为 `60px`**。
   - 原样式在 `@media (max-width: 900px)` 中写了 `left: 10px; width: calc(100% - 20px);`，`100%` 相对 `.sidebar-shell`（60px）解析，导致面板被压缩成 **`40px` 宽的细条**。
2. **横屏高度塌陷与内容挤压**：
   - `.eco-district-panel` 固定 `top: 100px; bottom: 40px;`，而 `.sidebar-shell` 位于 `60px` 顶栏之下；在 320px–430px 高的手机横屏上，头部、搜索、年份与统计条（累计约 195px）无 `flex-shrink: 0`，列表区 `.eco-panel-body` 无 `min-height: 0`，导致列表区域几乎归零或头部控件被挤压。
3. **触屏命中区不足**：
   - `.eco-close-btn` 仅 `22×22px`，`.eco-input`、`.eco-retry-btn` 在 `@media (pointer: coarse)` 下未保证 `>= 40px`。

## 修复方案

仅修改 `frontend/src/domains/ol/components/AdministrativeDivisionPanel.vue`：
- 基础布局：为 `.eco-header`、`.eco-search-section`、`.eco-meta-bar` 增加 `flex-shrink: 0`；为 `.eco-panel-body` 增加 `min-height: 0; overscroll-behavior: contain; -webkit-overflow-scrolling: touch;`；为 `.eco-year-row > span` 增加 `white-space: nowrap`。
- `@media (pointer: coarse)`：`.eco-close-btn`（`40×40px`）、`.eco-input` 与 `.eco-retry-btn` 补齐 `min-height: 40px`。
- `@media (max-width: 900px)`：改为 `position: fixed`，按视口宽度与安全区计算（避开左侧 60px `.Control-panel` 与顶部 60px 导航栏），杜绝相对 `.sidebar-shell` 塌陷成 40px。
- `@media (max-height: 560px)`：横屏紧凑布局，贴合顶栏下方与底部安全区；搜索框与年份选择器合并为单行（`min-width: 0` + `132px` 年份选择，兼容中英文标签），收紧内边距以保证列表滚动区充足可视高度；采用 `100dvh` 上限避免移动浏览器地址栏遮挡。
- `@media (max-width: 768px)`：无侧边栏的窄屏下占满可用宽度（左右各留 `10px + safe-area-inset`）。

## 验收标准

- `769px–900px` 宽度的手机横屏与窄平板下不再塌陷为 40px，面板紧邻侧边栏右侧且宽度正常。
- 手机横屏短高（如 667×375、844×390、915×412）下搜索与年份同行，列表区保持足够滚动高度，不溢出或遮挡顶栏。
- `CheckUiConventions`、`CheckVueParadigm`、`typecheck`、`eslint` 通过。

## 验证结果

### Automated Verified
- `python Scripts/CheckUiConventions.py`: 通过（全部指标持平基线）
- `python Scripts/CheckVueParadigm.py frontend/src`: 通过（92 个范式化组件全部通过）
- `cd frontend && npx eslint src/domains/ol/components/AdministrativeDivisionPanel.vue --max-warnings=0`: 通过（退出码 0，0 warnings）
- `cd frontend && npm run typecheck`: 通过（退出码 0）

### Needs Real-Device / Manual Verification
- 手机横屏（如 667×375、812×375、844×390、915×412）及带刘海安全区设备打开行政区划面板，确认不再塌陷成 40px 细条，搜索与年份并排且列表可顺畅滚动。
- 平板窄竖屏（769px–900px）确认面板位于左侧 60px 侧边栏右侧且宽度正常。
