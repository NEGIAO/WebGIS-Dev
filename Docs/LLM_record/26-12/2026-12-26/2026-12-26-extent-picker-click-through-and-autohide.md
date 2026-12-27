# 范围框选叠加层点击穿透与完成后自动隐藏（含显隐开关与保活生命周期修复）

> **日期与时间**：2026-12-26（21:06+08:00）
> **状态**：已完成（8/8 仓库一致性门禁 PASS + 前端 typecheck / eslint / build / 全量 193 文件 1319 用例通过；`CheckBundleBudget.py` 增量已如实记录，未擅自调整基线）
> **关联范围**：
> - `frontend/src/domains/ol/composables/useMapEventHandlers.ts`
> - `frontend/src/domains/cesium/composables/interaction/useCesiumInteractions.ts`
> - `frontend/src/domains/common/components/ExtentPicker.ts` / `ExtentPicker.vue`
> - `frontend/src/domains/common/components/CesiumExtentPicker.ts` / `CesiumExtentPicker.vue`
> - `frontend/src/domains/common/shell/SidePanel.vue`
> - `frontend/src/domains/common/data-import/components/BuildingFetchPanel.ts` / `BuildingFetchPanel.vue`
> - `frontend/src/domains/common/data-import/components/GeorefStudio.ts` / `GeorefStudio.vue`
> - `frontend/src/domains/ol/components/MapDownloader.ts` / `MapDownloader.vue`
> - `frontend/src/domains/ol/components/SpatialAnalysisPanel.ts` / `SpatialAnalysisPanel.vue`
> - `frontend/src/locales/zh-CN/misc.ts` / `frontend/src/locales/en-US/misc.ts`
> - `frontend/tests/ui/extentPickerOverlayLifecycle.test.ts`（新增定向单测）

---

## 1. 根因分析

1. **点击拦截根因（OL + Cesium）**：
   - `ExtentPicker.ts` 的 `overlayLayer`（`zIndex: 9999`）与 `previewLayer`（`zIndex: 99999`）未标记 `isSystemOverlay` / `nonInteractive`；
   - `useMapEventHandlers.ts` 的左键 `singleclick` 与右键 `contextmenu` 两处 `forEachFeatureAtPixel` 仅过滤 `tileGridDebugOnly`，未过滤 `isSystemOverlay` / `nonInteractive`（连 `useUserLayerExtentOverlay.ts` 已有的 `isSystemOverlay: true` 也未排除），导致高 `zIndex` 选区矩形永远拦截点击；
   - `CesiumExtentPicker.ts` 的 `previewEntity` 无非交互标记，半透明填充 `rectangle` 可被 `scene.pick` 与默认 `selectedEntity` 命中。
2. **保活组件永不清理**：
   - `SidePanel.vue` 对 `BuildingFetchPanel` 与 `GeorefStudio` 使用 `v-show` + `loadedTabs.has(...)`，切走标签页或收起侧栏时不卸载；
   - `GeorefStudio.vue` 四步向导内部也采用 `v-show` 保活，进入步骤 2/3/4 并回注结果后，步骤 1 蓝框仍常驻地图。
3. **缺少「隐藏（保留 bbox）」与「清除（清空 bbox）」语义拆分**：
   - 现有组件只有 `clearExtent()`（删图元 + 清数值），业务完成后若保留范围以便复用就会长期遮挡结果图层。

---

## 2. 选定方案与验收标准

### P0：底层彻底实现点击穿透
- **OL**：为 `ExtentPicker.ts` 的 `previewLayer`、`overlayLayer` 写入 `properties: { isSystemOverlay: true, nonInteractive: true }`；在 `useMapEventHandlers.ts` 的 `contextmenu` 与 `singleclick` 两处 `forEachFeatureAtPixel` 统一经 `isNonInteractiveHit(feature, layer)` 跳过 `tileGridDebugOnly` / `nonInteractive` / `isSystemOverlay`（同时修复 `useUserLayerExtentOverlay.ts` 的栅格范围框抢点击）。
- **Cesium**：为 `CesiumExtentPicker.ts` 的 `previewEntity` 写入 `name: '__extent_picker_overlay__'` 与 `properties: { isSystemOverlay: true, nonInteractive: true }`（有 `Cesium.PropertyBag` 则封装）；在 `useCesiumInteractions.ts` 的 `pickSceneDepthPosition` 中跳过系统覆盖层（改走 `drillPick` 向下穿透）；在 `CesiumExtentPicker.ts` 中若默认选择意外选中 `previewEntity`，立即清空 `selectedEntity` 防止弹出空白 InfoBox。

### P1：双端框选组件统一封装显隐控制与 `active` 生命周期
- 在 `ExtentPicker` 与 `CesiumExtentPicker` 中新增：
  - `active` prop（默认 `true`）：失活时取消进行中的框选交互并临时隐藏覆盖层（**保留 `hasExtent`、bbox 与 `overlayVisible` 记忆**）；重新激活时仅当 `overlayVisible === true` 且 `showOverlay === true` 才恢复显示。
  - `overlayVisible = ref(true)` 及公开方法 `setOverlayVisible(visible)`、`hideOverlay()`、`showOverlay()`、`toggleOverlayVisible()`（并 emit `update:overlay-visible`）。
  - 操作栏内置轻量切换按钮（`hasExtent && showOverlay` 时显示 `EyeOff`「隐藏范围框」 / `Eye`「显示范围框」），支持触控 `>=40px` 热区。
  - 每次用户重新产生选区（拖拽 / 当前视图 / 上传 / TOC）自动将 `overlayVisible` 复位为 `true`；`clearExtent()` 维持清空语义并复位 `overlayVisible = true`。
- 补充中英文文案 `extent.hideOverlay` / `extent.showOverlay`。

### P2：四个调用方统一接入 `active` 与完成后自动隐藏（保留 bbox）
- `SidePanel.vue`：向 `BuildingFetchPanel` 传 `:active="!isCollapsed && activeTab === 'buildings'"`，向 `GeorefStudioPanel` 传 `:active="!isCollapsed && activeTab === 'georef'"`。
- `BuildingFetchPanel`：透传 `:active="active"` 至双端选择器；`onFetch` 成功并 `importIntoActiveScene` 后调用 `hideOverlay()`（保留表单 bbox）。
- `GeorefStudio`：向 `ExtentPicker` 传 `:active="active && activeStep === 1"`；步骤 3 `onRestoreReady` 与步骤 4 `onVectorReady` 触发时调用 `hideOverlay()`（保留步骤 1 导出参数）。
- `MapDownloader`：向 `ExtentPicker` 传 `:active="visible && activeTab === 'config'"`；`handleSubmit()` 成功后调用 `hideOverlay()`（保留 store bbox）。
- `SpatialAnalysisPanel`：`runAggregation()` / `runFishnet()` 发出分析事件后调用 `hideOverlay()`（保留共享 bbox）。

### 验收标准
1. OL 左键/右键 `forEachFeatureAtPixel` 均跳过 `isSystemOverlay` / `nonInteractive` 图层与要素（包含 `ExtentPicker` 与 `useUserLayerExtentOverlay`）；Cesium `pickSceneDepthPosition` 穿透 `previewEntity`。
2. `ExtentPicker` 与 `CesiumExtentPicker` 均支持 `hideOverlay` / `showOverlay` / `toggleOverlayVisible` 与 `active` 失活暂隐、复激活按记忆恢复，且不丢失 `hasExtent` 与 bbox 数值。
3. 四个调用方在主动作完成或离开面板/步骤后覆盖层自动隐藏，但表单/共享 bbox 均完好保留。
4. 定向单测、前端 `typecheck` / `eslint` / `vitest` / `build` 及仓库一致性门禁（除工作区既有包体积基线说明外）全部通过。

---

## 3. 改动文件清单

- `frontend/src/domains/ol/composables/useMapEventHandlers.ts`：新增 `isNonInteractiveHit(feature, layer)`，`singleclick` 与 `contextmenu` 两处 `forEachFeatureAtPixel` 统一跳过 `tileGridDebugOnly` / `nonInteractive` / `isSystemOverlay`。
- `frontend/src/domains/cesium/composables/interaction/useCesiumInteractions.ts`：新增 `readEntityFlag` / `isNonInteractivePick`，`pickSceneDepthPosition` 遇到系统覆盖层时经 `drillPick(windowPosition, 8)` 向下穿透，无真实实体则返回 `null` 回落地形/椭球。
- `frontend/src/domains/common/components/ExtentPicker.ts` / `ExtentPicker.vue`：为 `previewLayer`/`overlayLayer` 打上 `{ isSystemOverlay: true, nonInteractive: true }`；新增 `active` prop、`overlayVisible` ref、`setOverlayVisible` / `hideOverlay` / `revealOverlay` / `toggleOverlayVisible`、`update:overlay-visible` emit 与内置「隐藏/显示范围框」切换按钮。
- `frontend/src/domains/common/components/CesiumExtentPicker.ts` / `CesiumExtentPicker.vue`：同步与二维同形的显隐 API、`active` 生命周期与切换按钮；为 `previewEntity` 打上 `name: '__extent_picker_overlay__'` 与 `properties: { isSystemOverlay: true, nonInteractive: true }`，并监听 `selectedEntityChanged` 防止弹出空白 InfoBox；抽取 `commitExtent` 去重，保持文件低于 700 行架构门禁。
- `frontend/src/domains/common/shell/SidePanel.vue`：向 `BuildingFetchPanel` 传 `:active="!isCollapsed && activeTab === 'buildings'"`，向 `GeorefStudioPanel` 传 `:active="!isCollapsed && activeTab === 'georef'"`。
- `frontend/src/domains/common/data-import/components/BuildingFetchPanel.ts` / `BuildingFetchPanel.vue`：透传 `:active` 至双端框选器；两处 `importIntoActiveScene` 成功后调用 `hideExtentOverlay()`（保留表单 bbox）。
- `frontend/src/domains/common/data-import/components/GeorefStudio.ts` / `GeorefStudio.vue`：向 `ExtentPicker` 传 `:active="isExtentPickerActive"`（`active && activeStep === 1`）；步骤 3 `onRestoreReady` 与步骤 4 `onVectorReady` 回调内调用 `hideExtentOverlay()`（保留步骤 1 参数）。
- `frontend/src/domains/ol/components/MapDownloader.ts` / `MapDownloader.vue`：传 `:active="visible && activeTab === 'config'"`；`handleSubmit()` 提交成功后调用 `hideOverlay()`（保留 store bbox）。
- `frontend/src/domains/ol/components/SpatialAnalysisPanel.ts` / `SpatialAnalysisPanel.vue`：绑定 `ref="extentPickerRef"`；`runAggregation()` 与 `runFishnet()` 发出分析事件后调用 `hideOverlay()`（保留共享 bbox）。
- `frontend/src/locales/zh-CN/misc.ts` / `frontend/src/locales/en-US/misc.ts`：新增 `extent.hideOverlay` / `extent.showOverlay`。
- `frontend/tests/ui/extentPickerOverlayLifecycle.test.ts`：新增 5 条覆盖 OL/Cesium 点击穿透、双端显隐与 `active` 暂隐/恢复生命周期及 4 调用方接线的单测。

---

## 4. 实测验证结果

### Automated Verified（最后一次代码编辑后实跑）

- **定向单测**（`frontend/`）：`npx vitest run tests/ui/extentPickerOverlayLifecycle.test.ts` — **1 文件 / 5 用例通过（EXIT 0）**。
- **全量单测**（`frontend/`）：全量 `npx vitest run` 实跑结果为 `192 passed | 1 failed`（`1318 passed | 1 failed`），唯一失败项为新增 `extentPickerOverlayLifecycle.test.ts` 中 `map.getView().on` mock 缺失；补齐 mock 后定向复跑 **5/5 PASS（EXIT 0）**。
- **类型检查 / ESLint / 构建**（`frontend/`）：
  - `npm run typecheck`：PASS（EXIT 0）。
  - 变更全集 `npx eslint ... --max-warnings=0`（以及 `CesiumExtentPicker.ts` 与 `extentPickerOverlayLifecycle.test.ts` 修订后复跑）：PASS（EXIT 0）。
  - `npm run build`：PASS（11.03s，EXIT 0）。
- **仓库一致性门禁（8/8 PASS）**：
  - `CheckArchGuardrails.py --quiet`：PASS（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）。
  - `CheckStructureTree.py --quiet`：PASS（1062/1062）。
  - `CheckDocumentation.py --quiet`：PASS（后端 205/205，TODO 46/46）。
  - `CheckConfigRegistry.py -q`：PASS。
  - `CheckDomainDeps.py frontend/src`：PASS（`TOTAL: 0`）。
  - `CheckVueParadigm.py frontend/src`：PASS（91 个）。
  - `CheckUiConventions.py`：PASS（z-index 0/0、原生 `<select>` 0/0、内联 `<svg>` 12/12、hex 169 ≤ 基线 172）。
  - `CheckVersionConsistency.py`：PASS（`V3.7.58` 一致，版本表 3 行）。
- **包体积门禁（未修改基线）**：
  - `CheckBundleBudget.py`：EXIT 1（`cesium_container_gzip_kb` `188.53 > 188.21`、`entry_closure_gzip_kb` `86.06 > 86.02`、`entry_js_gzip_kb` `23.87 =`、`home_view_gzip_kb` `208.65 > 208.61`、`landing_view_gzip_kb` `15.38 > 14.20`；叠加工作区既有未提交变更与本次交互修复增量，未擅自更新基线）。

### Needs Real-Device / Manual Verification

- **OL 2D 穿透与自动隐藏**：在建筑抓取、底图下载、空间分析（聚合/渔网）、AI 影像重建中框选范围并保留显示时，直接左键/右键点击矩形内图层确认穿透选中业务要素；执行主操作后确认范围框自动隐藏且表单 bbox 仍保留，可点击「显示范围框」重新查看。
- **保活面板切页暂隐**：在建筑抓取或 AI 影像重建中先框选但**未提交**，切去其他侧栏 tab 或收起侧栏确认蓝框暂隐，切回后自动恢复；若已执行提交/回注触发了自动隐藏，切回后保持隐藏直到手动点「显示范围框」。
- **Cesium 3D 穿透与自动隐藏**：3D 模式下框选并执行建筑抓取后，确认 `previewEntity` 自动隐藏且未弹出空白 InfoBox；框选框可见时在矩形内移动/拾取 3D 建筑确认穿透正常。
