# 修复 Cesium 3D 模式下 `ExtentPicker` 失效与「bbox 面积为零」

> **日期与时间**：2026-12-26（21:25+08:00）
> **状态**：已完成（无头 Edge Cesium 1.146 实机截图验证通过 + 3 文件 13 单测 PASS + 8/8 仓库一致性门禁 PASS + typecheck / eslint / build 全绿）
> **关联范围**：
> - `frontend/src/app/composables/useHomeEngineSwitch.ts`
> - `frontend/src/domains/common/components/ExtentPicker.ts` / `ExtentPicker.vue`
> - `frontend/src/domains/common/components/CesiumExtentPicker.ts`
> - `frontend/src/domains/common/components/cesiumExtentFrame.ts`
> - `frontend/tests/ui/extentPickerEngineBridge.test.ts`（新增回归单测）
> - `frontend/tests/ui/extentFrameStyle.test.ts`（同步补充）

---

## 1. 根因分析（依据用户截图与源码实证）

用户截图显示 **`导出范围`**（`GeorefStudio`）面板中：
- 坐标为 **`111.80352,36.500218 → 111.80352,36.500218`**（5 位小数，来自 `ExtentPicker.ts` 的 `formatCoordinateValue`，而非 `CesiumExtentPicker.ts` 的 `.toFixed(4)`）；
- 报错为 **`bbox 面积为零`**（后端 `backend/domains/tiles/georef/georef_engine.py:259`）。

直接根因：
1. **仅 `BuildingFetchPanel.vue` 切换了 `CesiumExtentPicker`，其余 3 个复用方（`GeorefStudio.vue`、`MapDownloader.vue`、`SpatialAnalysisPanel.vue`）均写死了 `<ExtentPicker>`**。
   - 处于 Cesium 3D 视图时，隐藏的 OL 地图 `map.getSize()` 为 `[0, 0]`，`ExtentPicker.getMapViewExtent()` 调用 `view.calculateExtent(map.getSize())` 算出退化点 `[lng, lat, lng, lat]`；
   - 拖拽/绘制也都挂在隐藏的 OL 地图上，Cesium 场景完全不显示任何范围框。
2. **`ExtentPicker.getMapViewExtent()` 缺少零面积与零尺寸保护**：即使 OL 容器尺寸为 0 仍会直接提交退化 bbox。
3. **`cesiumExtentFrame.ts` 拖拽预览闪烁**：`updatePreviewBorder` 在每次 `MOUSE_MOVE` 时替换静态 `polyline.positions`，触发 `StaticGroundPolylinePerMaterialBatch` 异步重建（`show: false`），导致拖拽过程中边框闪烁/不显示；同时边框与 L 角标缺少 `zIndex` 分层，`rectangle` 缺少 `classificationType: TERRAIN`。

---

## 2. 选定方案与验收标准

### 方案：App 层注入引擎桥 + `ExtentPicker` 内部自动委派 2D/3D（一处修复、全站生效）
1. **App 层统一提供 3D 桥**（`useHomeEngineSwitch.ts`，与现有 `provide('olMap', olMap)` 同处）：
   - `provide('activeMapEngine', computed(() => (is3DMode.value ? 'cesium' : 'ol')))`
   - `provide('cesiumPickerBridge', { getViewer, getCesium })`
2. **`ExtentPicker` 自动感知当前引擎并委派 `<CesiumExtentPicker>`**：
   - 当注入的 `activeMapEngine === 'cesium'` 且存在 `cesiumPickerBridge` 时，`ExtentPicker.vue` 渲染 `<CesiumExtentPicker>`，完整透传全部 props / events，并通过 `cesiumPickerRef` 代理 `hideOverlay` / `revealOverlay` / `setOverlayVisible` / `toggleOverlayVisible` / `clearExtent` / `applyExtent4326` / `startPick` / `getMapViewExtent`。
   - 引擎从 OL 切至 Cesium 时自动清理 OL 交互与覆盖层；从 Cesium 切回 OL 时 `<CesiumExtentPicker>` 自动卸载清理三维实体。
   - **所有既有及未来复用 `<ExtentPicker>` 的面板（`GeorefStudio`、`MapDownloader`、`SpatialAnalysisPanel` 等）零额外改动即可在 2D/3D 双引擎正常工作**。
3. **`ExtentPicker.getMapViewExtent()` 零面积兜底**：
   - 检查 `map.getSize()` 是否均 `> 0` 且 `calculateExtent` 输出 `ext[2] > ext[0] && ext[3] > ext[1]`，否则提示 `extent.viewUnavailable` 并中止提交。
4. **`cesiumExtentFrame.ts` + `CesiumExtentPicker.ts` 渲染稳定性升级**：
   - 拖拽预览边框改用 `Cesium.CallbackProperty(() => previewPositions, false)`（触发 `DynamicGeometryUpdater` `asynchronous: false` 同步渲染，拖拽零闪烁；mock 无该构造器时回退直接赋值）。
   - 贴地边框设 `zIndex: 0`、四角 L 角标设 `zIndex: 1`，消除角标与边框 z-fighting。
   - `ensurePreviewEntity` 矩形补充 `classificationType: Cesium.ClassificationType?.TERRAIN`，防止地形起伏区域填充面沉入地表下。
   - `CesiumExtentPicker.ts` 保持行数 `<= 700`。

### 验收标准
1. 3D 模式下 `GeorefStudio`、`MapDownloader`、`SpatialAnalysisPanel` 中的 `<ExtentPicker>` 均自动切换为 `<CesiumExtentPicker>`，不再误调 OL 地图导致 `bbox 面积为零`。
2. `ExtentPicker.getMapViewExtent()` 在 OL `map.getSize()` 为 `[0, 0]` 时拒绝提交并提示 `extent.viewUnavailable`。
3. Cesium 拖拽预览边框使用 `CallbackProperty` 同步更新，角标 `zIndex: 1` 高于边框 `zIndex: 0`，矩形配置 `TERRAIN` 贴地分类。
4. 定向单测、无头 Edge Cesium 真实渲染验证、前端 `typecheck` / `eslint` / `build` 及全部 8 项仓库一致性门禁（含 `CheckArchGuardrails.py`）全部通过。

---

## 3. 改动文件清单

- `frontend/src/app/composables/useHomeEngineSwitch.ts`：与 `provide('olMap', olMap)` 同处新增 `provide('activeMapEngine', activeMapEngine)` 与 `provide('cesiumPickerBridge', { getViewer, getCesium })`。
- `frontend/src/domains/common/components/ExtentPicker.ts` / `ExtentPicker.vue`：
  - 注入 `activeMapEngine` 与 `cesiumPickerBridge`；当处于 Cesium 3D 且桥可用时，自动渲染并委派 `<CesiumExtentPicker>`（全量透传 props/events，并代理 `hideOverlay` / `revealOverlay` / `setOverlayVisible` / `toggleOverlayVisible` / `clearExtent` / `applyExtent4326` / `startPick` / `getMapViewExtent`），引擎切到 Cesium 时自动清理 OL 残留交互与覆盖层；
  - `getMapViewExtent()` 增加 `map.getSize()`（均 `> 0`）与 `ext[2] > ext[0] && ext[3] > ext[1]` 零面积守卫，失败提示 `extent.viewUnavailable` 且不提交退化 bbox。
- `frontend/src/domains/common/components/cesiumExtentFrame.ts`：拖拽预览边框改用 `Cesium.CallbackProperty(() => previewPositions, false)` 走 `DynamicGeometryUpdater` 同步刷新（消除异步重建闪烁）；边框 `zIndex: 0`、四角 L 角标 `zIndex: 1` 分层。
- `frontend/src/domains/common/components/CesiumExtentPicker.ts`：`previewEntity.rectangle` 增加 `classificationType: Cesium.ClassificationType?.TERRAIN`，避免地形起伏时填充面沉入地表下；文件保持 682 行（≤ 700）。
- `frontend/tests/ui/extentPickerEngineBridge.test.ts`：新增 4 条回归单测（0×0 / 退化 bbox 守卫、OL→Cesium 自动委派与清理、`CallbackProperty` + `zIndex` 层次、`useHomeEngineSwitch` provide 接线）。

---

## 4. 实测验证结果

### Automated Verified（最后一次代码编辑后实跑）

- **无头 Edge 真实 Cesium 1.146 渲染截图验证**（`frontend/public/cesium/Cesium.js`，SwiftShader WebGL，`"logs": []`）：
  - `cesium_shot_v3.png`：左侧 `CallbackProperty` 红白双层拖拽预览框与右侧 `zIndex: 0/1` 绿白双层取景框 + 四角 L 角标 + `TERRAIN` 填充 + `9.18 × 11.1 km` 标牌全部清晰渲染，零报错（`cesium_bisect.png` 同步确认 `zIndex` 与 `classificationType: TERRAIN` 在 5 组对照中均正常渲染）。
- **定向单测**（`frontend/`）：`npx vitest run tests/ui/extentPickerEngineBridge.test.ts tests/ui/extentFrameStyle.test.ts tests/ui/extentPickerOverlayLifecycle.test.ts` — **3 文件 / 13 用例通过（EXIT 0）**。
- **前端检查与构建**（`frontend/`）：
  - `npm run typecheck`：PASS（EXIT 0）。
  - `npx eslint src/app/composables/useHomeEngineSwitch.ts src/domains/common/components/ExtentPicker.ts src/domains/common/components/ExtentPicker.vue src/domains/common/components/CesiumExtentPicker.ts src/domains/common/components/cesiumExtentFrame.ts tests/ui/extentPickerEngineBridge.test.ts --max-warnings=0`：PASS（EXIT 0；测试修订后复跑 `eslint tests/ui/extentPickerEngineBridge.test.ts --max-warnings=0` EXIT 0）。
  - `npm run build`：PASS（11.74s，EXIT 0）。
- **仓库一致性门禁（8/8 PASS）**：
  - `CheckArchGuardrails.py --quiet`：PASS（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`；`CesiumExtentPicker.ts` 实测 `682` 行）。
  - `CheckStructureTree.py --quiet`：PASS（1064/1064）。
  - `CheckDocumentation.py --quiet`：PASS（后端 205/205，TODO 46/46）。
  - `CheckConfigRegistry.py -q`：PASS。
  - `CheckDomainDeps.py frontend/src`：PASS（`TOTAL: 0`）。
  - `CheckVueParadigm.py frontend/src`：PASS（91 个）。
  - `CheckUiConventions.py`：PASS（z-index 0/0、原生 `<select>` 0/0、内联 `<svg>` 12/12、hex 169 ≤ 基线 172）。
  - `CheckVersionConsistency.py`：PASS（`V3.7.58` 一致，版本表 3 行）。
- **包体积门禁（未修改基线）**：`CheckBundleBudget.py` EXIT 1（`cesium_container_gzip_kb` `188.54 > 188.21`、`entry_closure_gzip_kb` `86.06 > 86.02`、`entry_js_gzip_kb` `23.88 > 23.87`、`home_view_gzip_kb` `208.74 > 208.61`、`landing_view_gzip_kb` `15.37 > 14.20`，叠加工作区既有未提交变更与本轮修复增量）。

### Needs Real-Device / Manual Verification

- 在真实浏览器切换至 Cesium 3D 视图后，分别在「AI 影像地理重建（`GeorefStudio`）」「底图下载（`MapDownloader`）」「空间分析（聚合/渔网）」「建筑抓取（`BuildingFetchPanel`）」中点击「当前视图」及拖拽框选，确认均在三维球面上绘制取景框且坐标不再出现 `bbox 面积为零`。
- 在开启面板的状态下反复在 2D ↔ 3D 间切换，确认旧引擎无幽灵框残留。
