# 自定义底图面板支持折叠并适配移动端

- **日期**：2026-12-28
- **状态**：已完成（本地自动化验证全部通过；真实移动端与横屏交互待手动复核）
- **类型**：UX Enhancement（`LayerControlPanel` 自定义底图表单可折叠 + 移动端触控/横屏适配）

## 1. 任务目标与验收标准

用户反馈 `LayerControlPanel.vue` 中 `v-if="selectedLayer === 'custom'"` 的 `.custom-url-wrapper` 面板常驻展开、遮挡地图视线，尤其在移动端与选择历史影像（Wayback）时碍事。

验收标准：
1. `.custom-url-wrapper` 顶部标题栏支持点击折叠/展开（语义化 `<button>` + `:aria-expanded` + `aria-controls` + `@lucide/vue` 旋转箭头）。
2. 智能初始与联动状态：
   - 已有 `customMapUrl`（如已选 Wayback 快照或恢复会话）时默认**折叠**；空 URL 时默认**展开**。
   - 通过目录选择 Wayback 快照（`selectHistoricalSnapshot`）时自动**折叠**。
   - 点击「WMS/WMTS/MVT/XYZ · 输入 URL」（`activateCustomBasemap`）或切至 `custom` 且 URL 为空时自动**展开**并聚焦输入框。
   - 折叠态仍显示紧凑单行标题与徽标，用户可随时点开修改。
3. 移动端与横屏适配：
   - `@media (pointer: coarse)` 下折叠头部按钮 `min-height: 40px`，折叠态整块紧凑贴合不浪费纵向空间。
   - 窄屏/横屏矮屏下展开态允许内部纵向滚动（`overflow-y: auto`）且保持 `min-width: 0`，避免遮满整屏或横向溢出。
   - 严守 UI 规范：无硬编码 hex、无 `transition: all`、仅用 `@lucide/vue` 图标、中英双语 i18n。
4. `npm run typecheck`、改动文件 `eslint --max-warnings=0`、`CheckUiConventions`、`CheckVueParadigm`、`CheckDomainDeps` 与 `CheckArchGuardrails` 全部通过。

## 2. 影响模块与方案

- `frontend/src/domains/ol/layer/components/LayerControlPanel.ts`：
  - 新增 `isCustomPanelCollapsed: Ref<boolean>`、`toggleCustomPanelCollapse()`。
  - 按 `customMapUrl` 初始值设定默认折叠态；联动 `selectHistoricalSnapshot`（收起）、`activateCustomBasemap`（展开+聚焦）及 `selectedLayer` watcher（切到空 custom 时自动展开）。
- `frontend/src/domains/ol/layer/components/LayerControlPanel.vue`：
  - 将 `.custom-url-head` 改为全宽按钮，承载折叠图标与无障碍属性；主体表单包入 `v-show="!isCustomPanelCollapsed"` 的 `.custom-url-body`。
  - 补充桌面折叠态紧凑样式、`@media (pointer: coarse)` ≥40px 触控热区、窄屏/横屏展开态可滚动约束。
- `frontend/src/locales/zh-CN/ui.ts`、`frontend/src/locales/en-US/ui.ts`：
  - 新增 `layer.collapseCustomService`、`layer.expandCustomService`。

- **追加优化（2026-12-28）**：成功加载自定义底图后自动折叠面板
  - 在 `useLayerControlHandlers.ts` 的 `loadCustomMap` 成功分支（含 1.5s 去重缓存命中成功态）触发可选回调 `onCustomLoadSuccess`。
  - 在 `MapContainer.ts` 维护递增序号 `customLoadSuccessSeq` 并经 `MapContainer.vue` 传入 `LayerControlPanel` 的 `customLoadSuccessSeq` prop。
  - `LayerControlPanel.ts` 监听 `customLoadSuccessSeq`（`> 0` 时自动置 `isCustomPanelCollapsed = true`），加载失败时保持展开以便修正 URL 或 OGC 参数；同时移除 `selectHistoricalSnapshot` 的抢跑折叠，统一以「真实加载成功」为准。

## 3. 变更文件清单

- `frontend/src/domains/ol/layer/composables/useLayerControlHandlers.ts`
- `frontend/src/domains/ol/components/MapContainer.ts`
- `frontend/src/domains/ol/components/MapContainer.vue`
- `frontend/src/domains/ol/layer/components/LayerControlPanel.ts`
- `frontend/src/domains/ol/layer/components/LayerControlPanel.vue`
- `frontend/src/locales/zh-CN/ui.ts`
- `frontend/src/locales/en-US/ui.ts`

## 4. 验证结果

### Automated Verified

- `cd frontend && npm run typecheck` → 通过
- `cd frontend && npx eslint src/domains/ol/layer/composables/useLayerControlHandlers.ts src/domains/ol/components/MapContainer.ts src/domains/ol/components/MapContainer.vue src/domains/ol/layer/components/LayerControlPanel.ts src/domains/ol/layer/components/LayerControlPanel.vue src/locales/zh-CN/ui.ts src/locales/en-US/ui.ts --max-warnings=0` → 通过
- `python Scripts/CheckUiConventions.py` → 通过（z-index=0, select=0, svg=12, hex=169）
- `python Scripts/CheckVueParadigm.py frontend/src` → 通过（92 个组件）
- `python Scripts/CheckDomainDeps.py frontend/src` → 通过（TOTAL: 0）
- `python Scripts/CheckArchGuardrails.py --quiet` → 通过（SCC=0 · TS>700=23/23 · PY>850=2/2）

### Needs Real-Device / Manual Verification

- 桌面与移动端竖屏/横屏下：
  1. 输入有效自定义 XYZ/WMS/WMTS/MVT URL 或选择 Wayback 快照，**加载成功**后自动收起为紧凑单行；
  2. 输入无效或不可达 URL 点击加载，**加载失败**时面板保持展开以便修正；
  3. 对已加载成功的同一地址再次点「加载」，仍能自动收起；
  4. 点击标题栏可手动展开/收起，移动端触控热区 ≥40px，展开态内部滚动无横向溢出。
