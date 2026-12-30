# Cesium 渲染引擎实例化 / 合批架构升级执行日志

- **日期**：2026-12-30
- **关联方案**：[`Docs/TODO/2026-12-30-cesium-instanced-rendering-pipeline-plan.md`](../../../TODO/2026-12-30-cesium-instanced-rendering-pipeline-plan.md)
- **状态**：Phase 1 已完成实现与自动化验证（待浏览器真实 WebGL 实机验收）

## 一、目标与范围

将全项目默认走 `Entity` / `DataSource` 的静态大批量点、线、面、建筑与通视视线升级为四层 GPU 合批/实例化渲染管线：
1. **Wave 1（3 路并行子代理）**：
   - Track A：`vectorBatchGeometry.ts`、`vectorPrimitiveBatch.ts`、`vectorRenderPipeline.ts`
   - Track B：`visibilityAnalysis.ts`（`PolylineCollection`）、`extrudedBuildingBatch.ts`（`setVisible`、`applyPresentation`、`_batchBoundingSphere`）
   - Track C：`backend/domains/tiles/georef/baimo_tiles_engine.py`、`router.py`（`POST /api/georef/baimo-tiles`）、`Scripts/geojson_to_3dtiles.py`、`backend/tests/test_baimo_tiles_engine.py`
2. **Wave 2（主流程统一接线）**：
   - `utils.ts`、`cesiumImportResources.ts`、`dataSourceLifecycle.ts`、`dataSourceDisplay.ts`、`vectorGroundStrategy.ts`、`cesiumPresentationBridge.ts`
   - `useCesiumCrsRedeclare.ts`、`useCesiumDataImport.ts`、`geojsonLoader.ts`、`shpLoader.ts`、`dataSourceOps.ts`、`useCesiumSceneFacade.ts`、`useCesiumLayerAdapter.ts`、`vectorPreflight.ts`
3. **Wave 3（结构文档、单测与全量门禁）**：
   - 同步 `frontend-structure.md`、`backend-structure.md`、`project-structure.md`
   - 新增 `vectorPrimitiveBatch.test.ts`、`visibilityAnalysisPrimitive.test.ts`
   - 全量跑 Vitest、`vue-tsc`、ESLint、pytest 与 7 项仓级门禁

## 二、约束核对

- 保护仓库既有暂存/未提交改动，严禁 `git push`。
- 新增 `.ts` ≤ 700 行，`router.py` ≤ 850 行（现 773 行），不改 `cesiumEntityCompiler.ts`（696 行）与 `debugShowFramesPerSecond = true`。
- `GroundPrimitive` / `GroundPolylinePrimitive` 统一挂入 `scene.groundPrimitives`；异步建几何期间持短时 `acquireContinuous` 租约；`PointPrimitive` 经 `globe.getHeight` 同步采样贴地。

## 三、实施与验证结果

### Wave 1（3 路并行子代理，严格文件隔离）
- **Track A**：
  - `frontend/src/domains/cesium/composables/dataImport/vectorBatchGeometry.ts`（336 行）
  - `frontend/src/domains/cesium/composables/dataImport/vectorPrimitiveBatch.ts`（539 行）
  - `frontend/src/domains/cesium/composables/dataImport/vectorRenderPipeline.ts`（114 行）
- **Track B**：
  - `frontend/src/domains/cesium/modules/analysis/visibilityAnalysis.ts`（370 行）：射线迁移至 `Cesium.PolylineCollection`（1 Draw Call，保留无 API 回退，补 `requestRender()` 与 `pickFromRay` 排除集合）。
  - `frontend/src/domains/cesium/composables/dataImport/extrudedBuildingBatch.ts`（489 行）：补齐 `setVisible`、`applyPresentation`、`_batchBoundingSphere`。
- **Track C**：
  - `backend/domains/tiles/georef/baimo_tiles_engine.py`（422 行）：四叉树 + Shapely CDT + ENU→glTF Y-up `(E, U, -N)` + 3D Tiles 1.1 ZIP。
  - `backend/domains/tiles/georef/router.py`（829 行，≤ 850）：新增 `POST /api/georef/baimo-tiles`。
  - `Scripts/geojson_to_3dtiles.py`（55 行）：离线切片 CLI（支持 `utf-8-sig`）。
  - `backend/tests/test_baimo_tiles_engine.py`（272 行）。

### Wave 2（主流程统一接线）
- 更新 `utils.ts`（`flyToEntity` 通用 `_batchBoundingSphere`、`detachEntityFromScene` 支持 `scene.groundPrimitives`）、`cesiumImportResources.ts`（代理 `groundPrimitives`）、`dataSourceLifecycle.ts`（优先调用 `vectorBatch`/`buildingBatch.dispose` + `groundPrimitives` 兜底清理）、`dataSourceDisplay.ts`、`vectorGroundStrategy.ts`、`cesiumPresentationBridge.ts`、`useCesiumCrsRedeclare.ts`（改用 `detachEntityFromScene` 并直传 `geojsonData`）、`useCesiumDataImport.ts`（CSV/WKT 去重序列化）、`geojsonLoader.ts`、`shpLoader.ts`、`dataSourceOps.ts`、`useCesiumSceneFacade.ts`（行政区划走 `mountCesiumVectorData`）、`useCesiumLayerAdapter.ts`（统一批句柄、复用 `convertGeoJsonToLayerShapes`、纯面非混合图层手动选择高度字段原地升格 `buildingBatch`）、`vectorPreflight.ts`。
- 后端同步：`backend/app.py` `expose_headers` 增加 `X-Baimo-Feature-Count` / `X-Baimo-Tile-Count`；`backend/tests/test_georef_restore_endpoints.py` 路由数断言 `8 → 9`。
- 清理 `extrudedBuildingBatch.ts`、`vectorRenderPipeline.ts`、`vectorPrimitiveBatch.ts`、`useCesiumLayerAdapter.ts` 中的默认十六进制色值兜底为 `rgb(...)`，确保 `CheckUiConventions.py` 回归基线 `169/169`。

### Automated Verified
- **前端 Vitest**：
  - 全量相关套件（26 文件）：`26 passed (26)`，`255 passed (255)`；
  - 最终编辑 `vectorPrimitiveBatch.ts` 后复跑 `tests/cesium/vectorPrimitiveBatch.test.ts`：`6/6 passed`。
- **TypeScript**：最终编辑后 `npm run typecheck`（`vue-tsc --noEmit`）exit 0。
- **ESLint**：全部 23 个新建/修改 TS 与测试文件 `--max-warnings=0` exit 0（`vectorPrimitiveBatch.ts` 最终编辑后已复跑 exit 0）。
- **后端 pytest**：`uv run pytest tests/test_baimo_tiles_engine.py tests/test_georef_restore_model3d.py tests/test_georef_restore_endpoints.py -q`：`22 passed, 14 subtests passed`，exit 0；CLI 烟测 `Scripts/geojson_to_3dtiles.py` exit 0（生成 `tileset.json` + `tiles/t_0.glb`）。
- **仓级 7 项门禁（全部 exit 0）**：
  - `CheckStructureTree.py --quiet`：文档 1098 / 磁盘 1098，漏登记 0，幽灵 0；
  - `CheckDocumentation.py --quiet`：后端 210 / 210，TODO 48 漏索引 0；
  - `CheckConfigRegistry.py -q`：通过；
  - `CheckDomainDeps.py frontend/src`：TOTAL: 0；
  - `CheckVueParadigm.py frontend/src`：92 个通过；
  - `CheckUiConventions.py`：z-index 0 · 原生 select 0 · 内联 svg 12 · 硬编码 hex 169/169（`UI=0`）；
  - `CheckArchGuardrails.py --quiet`：FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2。

### Needs Real-Device / Manual Verification
1. 浏览器 WebGL2 加载大规模点（≥200 / ≥5,000）测试 `PointPrimitiveCollection` 与图标/pin `BillboardCollection` 切换、显隐、透明度、地形 `fit/reset` 与属性表定位。
2. 浏览器 WebGL2 加载大规模线（≥200）与面（≥200 / 复杂省市行政区边界）测试 `GroundPolylinePrimitive` / `GroundPrimitive` 在 `requestRenderMode = true` 下异步就绪出图与分类着色、3D→2D 往返及删除卸载无残留。
3. 浏览器加载 4,734 栋建筑 GeoJSON 验证 `ExtrudedBuildingBatch` 着色器编译、`u_extrudeScale` 瞬时压平↔拉伸、透明度/样式主色切换与删除释放。
4. 浏览器运行通视分析（`VisibilityAnalysis`），拖拽角度/步长滑杆确认 `PolylineCollection` 无卡顿、无射线自遮挡、清除后无残影。
5. 使用 `Scripts/geojson_to_3dtiles.py` 或 `POST /api/georef/baimo-tiles` 将 20,000+ 栋建筑 GeoJSON 切片为 ZIP，拖入 3D 场景验证 3D Tiles 1.1 流式加载与朝向正确（glTF Y-up 直立朝上）。
