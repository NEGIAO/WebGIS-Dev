# Cesium 路径规划结果图层 TOC 注册、管理与清除链路修复

> **日期与时间**：2026-12-26（19:45+08:00）
> **状态**：已完成（8/8 结构/文档/配置/域依赖/范式/UI/版本/架构门禁 PASS + 前端 typecheck / eslint / 全量 vitest 191 文件 1311 用例 / build 全绿；`CheckBundleBudget.py` 观测小幅波动未改暂存区基线）
> **关联范围**：`frontend/src/domains/cesium/layers/toc-adapters/registerCesiumTreePort.ts`、`frontend/src/domains/cesium/components/CesiumContainer.ts`、`frontend/src/domains/cesium/stores/cesiumLayers.ts`、`frontend/src/domains/cesium/composables/draw/useCesiumRouteRendering.ts`、`frontend/src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts`、`frontend/tests/routing/cesiumRouteTocManagement.test.ts`

---

## 1. 问题现象

在 Cesium 3D 视图下完成路径规划后，路线结果图层在 TOC 中的注册、管理与清除存在多处断裂，导致无法正常完成查看属性表、导出/复制坐标、导入到 2D、完整隐藏/显示以及彻底清除等一系列操作。

---

## 2. 根因分析

1. **`registerCesiumTreePort.ts` 一次性模块标志过于脆弱**：使用模块级 `let registered = false;` 拦截重复注册且仅在 `CesiumContainer.ts` 顶层执行一次；一旦发生热更新或端口重置，`cesium:` 引擎端口不会被重新注册到 `engineTreePort`，导致 `useLayerStore().layerTree` 丢失整个三维数据分组。
2. **元数据与查询源注册不完整（`cesiumLayers.ts` / `useCesiumRouteRendering.ts`）**：`registerDrawing()` 未接收并存储 `featureCount`（TOC 节点无要素计数徽标，属性弹窗显示 `—`），也未在建档/销档/移除时同步注册与注销 `querySource`（`cesium:<id>`）。
3. **`routeFeature` 缺少 `getShapesById`（`useCesiumRouteRendering.ts` / `useCesiumLayerAdapter.ts:180`）**：`collectLayerShapes(id)` 调用 `routeFeature.getShapesById?.(id) || []`，但 `useCesiumRouteRendering.ts` 未导出该方法，导致复制坐标、导出 CSV/TXT/GeoJSON/KML/KMZ、导入到 2D 与 Agent 无头导出全部失败或报无坐标。
4. **属性表与要素定位忽略路线/绘制托管层（`useCesiumLayerAdapter.ts:226-265`）**：`showAttributeTable(id)` 与 `focusAttributeFeature(entityId)` 仅查 `loadedDataSources`（`findImportRecord`），未覆盖 `routeFeature` / `drawMeasureFeature` 托管实体，且 `openedAttrDatasetIds` 清理只监听 `loadedDataSources` 而未监听 `cesiumLayersStore.records`。
5. **清除与显隐控制不完整（`useCesiumRouteRendering.ts` / `useCesiumLayerAdapter.ts`）**：
   - `removeHandle(id)` 未调用 `clearOverlays()`，从 TOC 移除路线或清空「三维数据」分组后仍残留起终点/途经点/避让区/草稿叠加实体；
   - `setVisible(id, visible)` 仅切换 `handle.entities`，未同步隐藏/显示步骤高亮 `activeEntities`、悬停预览 `previewEntities` 与演示光标 `cursorEntity`（隐藏时也未暂停动画）；
   - `adapter.setVisible()` 在执行实际显隐切换前先调用了 `presentation.scheduleLayout()`，导致标签布局时机提前。

---

## 3. 修复方案与验收标准

### 修复方案
- `registerCesiumTreePort.ts`：改用 `getEngineTreePort(CESIUM_NODE_PREFIX)` 判断是否已注册；`CesiumContainer.ts` 在 `Instance` 构造阶段补充调用 `registerCesiumTreePort()`。
- `cesiumLayers.ts`：抽取 `registerRecordQuerySource(record)` 供 `syncFromImport` 与 `registerDrawing` 复用；`registerDrawing` 新增可选 `featureCount?: number` 并登记 `querySource`；`purgeRecord` 与 `remove` 的 `MANAGED_CATEGORIES` 分支同步注销 `querySource`。
- `useCesiumRouteRendering.ts`：`drawRoutePlan` 传入 `handle.entities.length` 作为 `featureCount`；`removeHandle` 同步 `clearOverlays()`；`setVisible` 覆盖主实体、高亮、预览与光标（隐藏时 `stopCursorAnimation()`）；导出 `getShapesById(id)`。
- `useCesiumLayerAdapter.ts`：新增 `resolveLayerEntities(id)` 统一读取路线/绘制/导入实体；`collectLayerShapes` 增加 `routeFeature.getEntitiesById` 兜底；`showAttributeTable` 与 `focusAttributeFeature` 接入 `resolveLayerEntities`；监听 `cesiumLayersStore.records` 清理已销档图层的 `openedAttrDatasetIds`；`adapter.setVisible` 将 `presentation.scheduleLayout()` 移至实际显隐变更之后。
- 新增回归测试 `frontend/tests/routing/cesiumRouteTocManagement.test.ts` 端到端覆盖端口重注册、建档入树、显隐联动、属性表打开、几何导出/导入 2D 与清除（含 `folder-clear-layers`）。

### 验收标准
1. 保留现有暂存区改动，不执行 `git commit` / `git push` / `git reset`。
2. `cesiumLayers.ts`、`useCesiumRouteRendering.ts` 与 `CesiumContainer.ts` 均保持 `<700` 行（`CheckArchGuardrails.py` 保持 `TS>700=23/23`）。
3. 新增及既有定向单测、前端 `typecheck` / `eslint` / 全量 `vitest` / `build`、仓库一致性门禁全部通过。

---

## 4. 改动文件清单

- `frontend/src/domains/cesium/layers/toc-adapters/registerCesiumTreePort.ts`：改用 `getEngineTreePort(CESIUM_NODE_PREFIX)` 幂等判断，避免热更新或端口复位后 `cesium:` 端口永久失联。
- `frontend/src/domains/cesium/components/CesiumContainer.ts`（690 行，`<700`）：在 `Instance` 构造阶段补充调用 `registerCesiumTreePort()`。
- `frontend/src/domains/cesium/stores/cesiumLayers.ts`（685 行，`<700`）：抽取 `registerRecordQuerySource(record)` 供 `syncFromImport` 与 `registerDrawing` 复用；`registerDrawing` 接收可选 `featureCount?: number` 并同步注册 `querySource`；`purgeRecord` 与 `remove`（`MANAGED_CATEGORIES` 分支）同步注销 `querySource`。
- `frontend/src/domains/cesium/composables/draw/useCesiumRouteRendering.ts`（676 行，`<700`）：`drawRoutePlan` 写入 `featureCount: handle.entities.length`；`removeHandle` 补齐 `clearOverlays()`；`setVisible` 覆盖主实体、高亮、预览与光标（隐藏时 `stopCursorAnimation()`）；导出 `getShapesById(id)`。
- `frontend/src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts`：新增 `resolveLayerEntities(id)` 统一解析路线/绘制/导入实体；`collectLayerShapes` 增加 `routeFeature.getEntitiesById` 兜底；`showAttributeTable` 与 `focusAttributeFeature` 支持路线/绘制托管层；将 `openedAttrDatasetIds` 清理迁至同时监听 `cesiumLayersStore.records` 与 `loadedDataSources` 的 watcher；`adapter.setVisible` 将 `presentation.scheduleLayout()` 移至实际显隐更新之后。
- `frontend/tests/routing/cesiumRouteTocManagement.test.ts`（新建）：端到端覆盖端口复位重注册、建档入树（含 `featureCount`）、显隐联动与动画暂停、属性表打开、`getShapesById`/`exportGeoJsonText`/`exportTo2D`、`remove-layer` 及组头 `folder-clear-layers` 全链路彻底清除。

---

## 5. 实测验证结果

### Automated Verified（最后一次代码编辑后实跑）

- **定向单测**（`frontend/`）：`npx vitest run tests/routing/cesiumRouteTocManagement.test.ts tests/routing/routeUnifiedStyle.test.ts tests/routing/routeStepTour.test.ts tests/cesium/tocRegistrationContract.test.ts tests/layer-tree/cesiumTocSelection.test.ts` — 5 文件 / 19 用例通过（EXIT 0）。
- **前端检查与构建**（`frontend/`）：
  - `npm run typecheck`：PASS（EXIT 0）。
  - `npx eslint src tests/routing --max-warnings=0`：PASS（EXIT 0，0 error / 0 warning）。
  - `npx vitest run`：PASS（**191 文件 / 1311 用例全部通过**，EXIT 0）。
  - `npm run build`：PASS（14.06s，EXIT 0）。
- **仓库一致性门禁（8/8 PASS）**：
  - `CheckStructureTree.py --quiet`：PASS（1062/1062，漏登记 0，幽灵 0）。
  - `CheckDocumentation.py --quiet`：PASS（后端文档 205/205，TODO 46/46）。
  - `CheckConfigRegistry.py -q`：PASS。
  - `CheckDomainDeps.py frontend/src`：PASS（`TOTAL: 0`）。
  - `CheckVueParadigm.py frontend/src`：PASS（91 组件）。
  - `CheckUiConventions.py`：PASS（z-index 0/0、原生 `<select>` 0/0、内联 `<svg>` 12/12、hex 169 ≤ 基线 172）。
  - `CheckVersionConsistency.py`：PASS（`V3.7.58` 一致，版本表 3 行）。
  - `CheckArchGuardrails.py --quiet`：PASS（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`；`cesiumLayers.ts` 685 行、`useCesiumRouteRendering.ts` 676 行、`CesiumContainer.ts` 690 行）。
- **`CheckBundleBudget.py`（观测记录，未改动暂存区基线）**：FAIL — `cesium_container_gzip_kb` `188.29 vs 188.21 kB (+0.08)`、`entry_closure_gzip_kb` `86.03 vs 86.02 kB (+0.01)`、`entry_js_gzip_kb` `23.88 vs 23.87 kB (+0.01)`、`home_view_gzip_kb` `208.61 vs 208.61 kB (+0.00)`、`landing_view_gzip_kb` `14.21 vs 14.20 kB (+0.01)`。因工作区已存在其他并行任务对 `Scripts/bundle-budget-baseline.json` 的暂存改动，本轮按约束未覆盖基线；合并收口时可统一同步。

### Needs Real-Device / Manual Verification

- 在浏览器 Cesium 3D 视图下规划一条路线，打开「工具箱 / 图层」面板确认「三维数据 (1)」下出现该路线节点与要素计数徽标；依次实测显隐开关（含演示光标与高亮线）、打开属性表、复制坐标/导出 GeoJSON、导入到 2D、单条移除与组头「清空全部数据」（确认起终点/途经点/避让区/路线与光标全部清除且 TOC 分组消失）。
