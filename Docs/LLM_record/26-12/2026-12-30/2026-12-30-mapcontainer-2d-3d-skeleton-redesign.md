# MapContainer 骨架屏极简收束（桌面端 + 移动端适配）

- **日期**：2026-12-30
- **范围**：按用户反馈移除过度设计的 2D/3D 全视口装饰骨架 `MapViewportSkeleton.vue` 与 `defineResilientAsync.ts` 重型构建器（首屏/3D 切换已有 `GlobalLoading` 全局遮罩缓冲），仅保留极简的 `LayerControlPanel` 单块扫光占位并适配桌面端与移动端。

## 1. 修订原因
- 初版方案新建了约 580 行的 `MapViewportSkeleton.vue` 并在 `defineResilientAsync.ts` 中塞入复杂 DOM 骨架树（`'map'` 与双态 `'map-control'`），在已有 `GlobalLoading` 全局遮罩缓冲的前提下显得过于复杂且徒增体积。
- 实际只需要把 `LayerControlPanel` 的异步占位从文档型骨架改为极简矩形/胶囊扫光块，并做好桌面与移动端位置/尺寸适配即可。

## 2. 极简最终方案
1. **删除与回退重型代码**：
   - 删除 `frontend/src/domains/common/shell/MapViewportSkeleton.vue`，并同步移除 `Docs/Guide/frontend-structure.md` 中对应条目。
   - 回退 `frontend/src/app/HomeView.ts` 中本轮新增的 `MapViewportSkeleton` 引入/注册、`isCesiumLoading`、`isCesiumSceneReady`、`showMapViewportSkeleton` 及 `handleCesiumReady`/`handleCesiumLoadFailed` 包装（完整保留首轮 `AttributeTable` 与 `LogMonitor` 按需挂载修复）。
   - 回退 `frontend/src/app/HomeView.vue` 中本轮新增的 `<template #fallback>`、`<transition name="map-skeleton-fade">` 及 `.map-skeleton-fade-*` 样式（完整保留首轮定位类与 `v-if` 守卫）。
2. **极简 `'map-control'` 占位**：
   - `frontend/src/domains/common/utils/defineResilientAsync.ts`：移除 `buildMapSkeleton` 与复杂版 `buildMapControlSkeleton`；`SkeletonVariant` 收束为 `'panel' | 'chat' | 'cards' | 'table' | 'list' | 'map-control'`；`buildMapControlSkeleton()` 仅返回单个 `.sk.sk-map-control` `span` 扫光块。
   - `frontend/src/domains/ol/components/MapContainer.ts`：保留 `LayerControlPanel` 的 `minHeight: 36, variant: 'map-control'`。
   - `frontend/src/domains/ol/components/MapContainer.vue`：保留 `class="map-layer-control-host"`，仅保留极简宿主 CSS（桌面 `320×112px` 圆角 `16px`；`<= 768px` 收束为右上角 `112×36px` 胶囊 `border-radius: 999px`；`<= 380px` 限宽防碰鹰眼图；零 `<svg>`、零 6 位 hex、零数字 `z-index`）。
3. **测试收束**：
   - 更新 `frontend/tests/ui/homeAsyncSkeletonGuards.test.ts`，保留首轮守卫测试，改为断言 `variant: 'map-control'` 仅渲染单一 `.sk-map-control` 节点、`MapContainer` 接入极简桌面/移动端样式且 `HomeView` 不再引用 `MapViewportSkeleton`。

## 3. 验证结果

### Automated Verified
- **仓库静态门禁（7/8 通过；1 项被无关并发修改文件阻塞）**：
  - `python Scripts/CheckStructureTree.py --quiet`：通过（文档 1093 / 磁盘 1093，漏登记 0，幽灵条目 0，同名计数漂移 0）
  - `python Scripts/CheckDocumentation.py --quiet`：通过（后端结构树 208/208，TODO 索引 47/47）
  - `python Scripts/CheckConfigRegistry.py -q`：通过
  - `python Scripts/CheckDomainDeps.py frontend/src`：通过（`TOTAL: 0`）
  - `python Scripts/CheckVueParadigm.py frontend/src`：通过（92 个组件全部通过）
  - `python Scripts/CheckUiConventions.py`：通过（`z-index=0` / 原生 `<select>=0` / 内联 `<svg>=12` / 十六进制色值=169）
  - `python Scripts/CheckVersionConsistency.py`：通过（`V3.7.63`）
  - `python Scripts/CheckArchGuardrails.py --quiet`：退出码 1，`TS>700=24/23`——仅由未触碰的无关并发修改文件 `frontend/src/domains/common/components/CesiumExtentPicker.ts`（701 行）触发；本任务涉及文件无新增越界。
- **前端类型检查**：`npm run typecheck`（`vue-tsc --noEmit`）通过（exit 0）。
- **前端 ESLint（改动范围）**：`npx eslint src/app/HomeView.ts src/app/HomeView.vue src/domains/ol/components/MapContainer.ts src/domains/ol/components/MapContainer.vue src/domains/common/utils/defineResilientAsync.ts --max-warnings=0` 通过（exit 0）。
- **前端单元测试**：`npx vitest run tests/ui/homeAsyncSkeletonGuards.test.ts tests/perf/phase3BundleSlimGuards.test.ts tests/cesium/importTerrainFallback.test.ts tests/cesium/terrainGroundPlacement.test.ts tests/portrayal/groundPlacementStyleReplay.test.ts tests/cesium/buildingImportOpaque.test.ts` 通过（`6 passed (6)`，`57 passed (57)`，exit 0）。
  - 已知无关工作区既有报错（未触碰、未修复）：此前全量检查中 `frontend/src/domains/common/components/cesiumExtentFrame.ts:66:9`（ESLint `prefer-const`）与 `frontend/tests/ui/extentPickerOverlayLifecycle.test.ts`（`ReferenceError: document is not defined`）均为无关并行改动导致，本次保持原样未动。

### Needs Real-Device / Manual Verification
- 桌面端（`> 768px`）与移动端（`<= 768px`、`<= 380px`）弱网/限速下刷新 `/home`，确认 `LayerControlPanel` 极简扫光占位分别呈现右上角 `320×112px` 圆角块与 `112×36px` 胶囊且不遮挡鹰眼图。
- 切换 2D/3D 模式确认无多余全屏装饰骨架叠加在 `GlobalLoading` 遮罩之上。
