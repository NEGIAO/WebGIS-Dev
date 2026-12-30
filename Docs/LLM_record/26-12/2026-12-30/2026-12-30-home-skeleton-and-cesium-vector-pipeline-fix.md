# 首屏用户中心误现属性表骨架 + Cesium 矢量符号化与贴地管线修复日志

- **日期**：2026-12-30
- **范围**：
  - Bug 1：`HomeView` 首屏进入后首次点击用户中心按钮偶发先渲染属性表表格骨架 ~2s 再渲染用户中心面板骨架
  - Bug 2：Cesium 矢量数据符号化与贴地 pipeline 卡顿极慢、贴地误判失败并自动关闭真实地形

## 1. 根因分析

### Bug 1：首屏用户中心误现属性表骨架与异步骨架定位缺失
1. `frontend/src/app/HomeView.vue` 中的 `<AttributeTable>` 由 `defineResilientAsync(..., { variant: 'table', minHeight: 200 })` 定义，且模板上无 `v-if` 守卫（内部 `v-if="isVisible"` 位于异步 chunk 中）。首屏进入 `/home` 时即使从未点击属性表，也会立刻挂载并拉取 `AttributeTable` chunk；冷缓存/慢网下超过 `delayMs: 180ms` 即在 `.map-wrapper`（`display: flex`）内直接渲染 `table` 骨架。V3.7.63 将 `FloatingAccountPanel` 改为 `defineResilientAsync` 后，首屏点击用户中心会先看到已在途占位的属性表骨架，随后才出现用户中心面板骨架。
2. 同类缺陷：`<LogMonitor v-show="logMonitorVisible" />` 同样在首屏无条件挂载并拉取异步 chunk。
3. 定位缺失：`frontend/src/domains/common/utils/defineResilientAsync.ts` 的 `createPlaceholder` 设置了 `inheritAttrs: false` 且未显式透传 `attrs.class` 与 `attrs.style`，导致 `<FloatingAccountPanel class="home-account-panel">` 在骨架态/失败态丢失 `.home-account-panel` 的绝对定位样式，在 flex 容器中挤压地图。

### Bug 2：Cesium 矢量符号化与贴地管线卡顿、失败并自动关闭地形
1. **贴地失败并自动关闭地形的直接根因**：
   - `geojsonLoader.ts` 在发布 `loadedDataSources` 前执行 `extrudePolygonsByDefaultField`，已将建筑面的 `heightReference` / `extrudedHeightReference` 设为 `RELATIVE_TO_GROUND`（或其它数据源本身已处于贴地态）。
   - `vectorGroundStrategy.fit()` 仅统计本次发生属性写入的 `clamped`，未统计贴地完成后实际已贴地的静态业务实体数 `grounded`，导致建筑白模 / 已贴地矢量返回 `clamped: 0, total: N`。
   - `importTerrainFallback.ts` 将 `ok && total > 0 && clamped === 0` 误判为 `ground-failed`，调用 `disableTerrain()` 自动关闭真实地形并弹出告警。
2. **Cesium 1.146 贴地面告警与 `TerrainOffsetProperty` 泄漏**：
   - `terrainClampService.ts` 对非拉伸 `entity.polygon` 同时设置 `height = undefined` 与 `heightReference = CLAMP_TO_GROUND`。Cesium 1.146 `GroundGeometryUpdater._isOnTerrain` 仅依赖 `!defined(height) && !defined(extrudedHeight) && !perPositionHeight`，无 `height` 却带 `heightReference` 会触发 SDK 告警并为每个面创建监听 `scene.updateHeight` 的 `TerrainOffsetProperty`。
   - `clampEntityToGround` 漏掉了 `entity.billboard` 的 `disableDepthTestDistance = Infinity`（各 loader 中的 `raiseClampedBillboards` 在 `clampToGround: false` 阶段执行为空转）。
3. **符号化与贴地竞态 + 重复重建 + `O(K^2)` `GroundPrimitive` 重建风暴**：
   - `useCesiumDataImport.ts` 的贴地 `watch` 使用 `{ flush: 'post' }`，晚于 `useCesiumLayerAdapter.ts` 的 `presentation.sync()`（`flush: 'pre'`），造成先编非贴地轮廓线、后翻贴地的重复重建；且 `vectorGroundStrategy` 未挂起 `polygonOutlineSync`，单面多次触发 `syncPolygonOutlineParts`（内部对环 0 重复计算且贴地环仍做 `Cartographic.fromCartesian` + `Cartesian3.fromRadians` 往返）。
   - 两边分帧批次均为 `250`，在同一 `dataSource.entities` 上交错 `resumeEvents()`，引发 Cesium `StaticGroundGeometryBatch` / `StaticGroundPolylineBatch` 反复丢弃重建；`vectorGroundStrategy` 也未排除派生表达实体。
   - `applyGroundStackingZIndex` 策略 B 将扁平无 Folder 的 GeoJSON/SHP 强拆成 64 个 `zIndex` 桶，打碎 `GroundPrimitive` 批处理并压住 `zIndex: 2` 的派生轮廓线。
   - 5/9 随机模板带 `fillPattern`，`cesiumEntityCompiler.ts` 逐面新建 `ImageMaterialProperty` 并重复生成 SVG dataURL；`resolveBuildingImportPresentation` 未强制建筑白模 `fillPattern: 'solid'`。
   - `cesiumPresentationBridge.ts` 在 `opacity === 1` 时仍全量调用 `applyVectorDataSourceOpacity(..., 1)`，再次改写颜色并触发 `definitionChanged`。

## 2. 受影响模块与修复方案

### Bug 1
- `frontend/src/domains/common/utils/defineResilientAsync.ts`：保留 `inheritAttrs: false`，仅将 `attrs.class` / `attrs.style` 显式透传至骨架与失败态根节点。
- `frontend/src/app/HomeView.ts`：通过 `useAttrStore` 新增 `hasOpenedAttributeTable` / `isAttributeTableOpen` / `shouldMountAttributeTable`，以及 `LogMonitor` 的 `hasOpenedLogMonitor` / `shouldMountLogMonitor`；保持不静态引入 `FloatingAccountPanel` / `MagicCursor`。
- `frontend/src/app/HomeView.vue`：`<AttributeTable>` 增 `v-if="shouldMountAttributeTable"` 与 `class="home-attribute-table-host"`；`<LogMonitor>` 增 `v-if="shouldMountLogMonitor"` 保留 `v-show="logMonitorVisible"`；补齐 `.home-account-panel` 与 `.home-attribute-table-host` 骨架/占位定位样式（含移动端规则）。

### Bug 2
- `frontend/src/domains/cesium/composables/terrain/terrainClampService.ts`：
  - `entity.billboard` 贴地补齐 `disableDepthTestDistance = Number.POSITIVE_INFINITY`（仅原值 `undefined`/`0`）。
  - 非拉伸 `entity.polygon` 不再写 `heightReference = CLAMP_TO_GROUND`，清空 `heightReference` 为 `undefined`（保留 `corridor`/`rectangle`/`ellipse` 既有行为）。
  - 新增纯函数 `isEntityGrounded(Cesium, entity)` 判断静态实体贴地终态。
- `frontend/src/domains/cesium/services/portrayal/cesiumPortrayalGeometry.ts`：
  - 增加连续近重合顶点去重（`equalsEpsilon(..., 1e-6)`）与必要闭环辅助；
  - 新增 `polygonOutlineRings(C, polygon, time)`，对 `terrainReference` 直接早退、对 `ground` 跳过经纬度往返；`polygonOutlineRing` 复用相同逻辑。
- `frontend/src/domains/cesium/services/portrayal/cesiumMaterialPool.ts`：
  - 新增 `pooledCesiumPatternMaterial`，按 `(fillPattern, fillColor, fillOpacity, strokeColor)` 缓存共享 `image` 与 `repeat` `ConstantProperty`（上限 128）。
- `frontend/src/domains/cesium/services/portrayal/cesiumEntityCompiler.ts`：
  - 导出 `isGeneratedPortrayalEntity`；
  - `setPolygonOutlineSyncSuspended(suspended, options?)` 支持挂起期脏实体收集并在 `flush: true` 时单次同步；
  - `syncPolygonOutlineParts` 改用 `polygonTopSurface` + `polygonOutlineRings`，跳过 `< 2` 点环，贴地轮廓 `zIndex` 对齐 `polygon.zIndex + 1`（无值保持 `2`）；
  - `fillPattern !== 'solid'` 改用 `pooledCesiumPatternMaterial`；
  - `COMPILE_BATCH_SIZE` 由 `250` 提至 `1500`。
- `frontend/src/domains/cesium/services/portrayal/cesiumPresentationBridge.ts`：
  - 仅在 `effectiveOpacity < 1` 时调用 `applyVectorDataSourceOpacity`。
- `frontend/src/domains/cesium/composables/terrain/strategies/vectorGroundStrategy.ts`：
  - `ENTITY_BATCH_SIZE` 由 `250` 提至 `2000`；
  - 过滤 `isGeneratedPortrayalEntity` 仅处理业务实体；
  - 批处理内挂起派生轮廓同步并在 `resumeEvents()` 前 `flush: true`；
  - 同时统计并回传 `clamped`（本次写入数）与 `grounded`（贴地终态数）。
- `frontend/src/domains/cesium/composables/terrain/importTerrainFallback.ts`：
  - 矢量降级判定优先使用 `detail.grounded`（缺省回退 `detail.clamped`）。
- `frontend/src/domains/cesium/composables/dataImport/useCesiumDataImport.ts`：
  - `loadedDataSources` 贴地 `watch` 由 `{ flush: 'post' }` 改为 `{ flush: 'pre' }`，使其先于 `useCesiumLayerAdapter` 的表达编译执行。
- `frontend/src/domains/cesium/composables/dataImport/loaders/geojsonLoader.ts`：
  - `resolveBuildingImportPresentation` 强制 `fillPattern: 'solid'`。
- `frontend/src/domains/cesium/composables/dataImport/loaders/utils.ts`：
  - `applyGroundStackingZIndex` 保留多 Folder `ranks`（策略 A），移除扁平单层强拆 64 桶（策略 B）。

## 3. 验收标准与回归测试计划
- 新增 `frontend/tests/ui/homeAsyncSkeletonGuards.test.ts`
- 扩展 `frontend/tests/cesium/importTerrainFallback.test.ts`
- 扩展 `frontend/tests/cesium/terrainGroundPlacement.test.ts`
- 扩展 `frontend/tests/portrayal/groundPlacementStyleReplay.test.ts`
- 扩展 `frontend/tests/cesium/buildingImportOpaque.test.ts`
- 全量仓库静态门禁、前端 `typecheck`、`eslint --max-warnings=0`、`vitest run` 全部通过。

## 4. 验证结果

### Automated Verified
- **8/8 仓库静态门禁通过**（最终编辑后均通过）：
  - `python Scripts/CheckStructureTree.py --quiet`：`文档条目 1093(1029 唯一) · 磁盘文件 1093(1029 唯一) · 漏登记 0 · 幽灵条目 0 · 同名计数漂移 0`
  - `python Scripts/CheckDocumentation.py --quiet`：`后端 208/208 · TODO 47/漏索引 0`
  - `python Scripts/CheckConfigRegistry.py -q`：通过
  - `python Scripts/CheckDomainDeps.py frontend/src`：`TOTAL: 0`
  - `python Scripts/CheckVueParadigm.py frontend/src`：`92 个全部通过`
  - `python Scripts/CheckUiConventions.py`：`z-index=0 · native select=0 · inline svg=12 · hex=169`
  - `python Scripts/CheckVersionConsistency.py`：`OK V3.7.63`
  - `python Scripts/CheckArchGuardrails.py --quiet`：`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`（`cesiumEntityCompiler.ts` 收敛至 `693` 行）
- **前端构建前检查与测试全绿**（最终编辑后执行）：
  - `cd frontend && npm run typecheck`：通过（0 错误）
  - `cd frontend && npx eslint src --max-warnings=0`：通过（0 警告 0 错误）
  - `cd frontend && npx vitest run`：`213 passed (213)`，`1460 passed (1460)`（耗时 `13.09s`）
- **本次修改引起的回归与调整记录**：
  - `cesiumEntityCompiler.ts` 初改后 `732` 行触发 700 行架构门禁，压缩格式后降至 `693` 行并通过。
  - `frontend/tests/cesium/terrainGroundPlacement.test.ts` 原批次用例硬编码旧批量 `250`（`600` 实体断言 `249/250`），已同步更新为 `2200` 实体断言 `1999/2000` 并通过。
  - `frontend/tests/ui/homeAsyncSkeletonGuards.test.ts` 初版模拟宿主 `comment` 节点无 `parent` 且假定时器下仅等待 2 个微任务，修复后通过（测试内 `rejectPending` 触发的 Vue `Unhandled error during execution of async component loader` 警告为 `defineAsyncComponent` 正常错误流输出）。

### Needs Real-Device / Manual Verification
- 弱网 / 冷缓存下首屏进入 `/home` 后立即点击顶栏用户中心按钮：确认不再出现属性表表格骨架，且用户中心面板骨架正确锚定在 `.home-account-panel` 位置（不挤压地图），桌面与窄屏（≤768px）表现正常。
- Cesium 3D 开启真实地形（天地图 / ArcGIS / Cesium World）后导入小范围及中等规模 GeoJSON / SHP / KML（含带 `height_m` 建筑白模、普通面、线、点图标）：确认加载流畅度显著改善、无 `heightReference` 告警、矢量正确贴地且不误关闭真实地形、KML 多 Folder 描边未被填充面遮挡。
- 未运行 `npm run build` / `CheckBundleBudget.py` 与后端 `pytest`（本次仅改前端源码与测试，未涉及后端或新增依赖）。
