# Cesium 渲染引擎实例化 / 合批架构升级方案

> 状态：🔵 实施中
> 日期：2026-12-30
> 目标：系统审计全项目数据渲染引擎，将默认走 `Entity` / `DataSource` 的静态大批量点、线、面、建筑与通视视线升级为 **四层渲染金字塔**（`PointPrimitiveCollection` / `BillboardCollection`、`GroundPrimitive` / `GroundPolylinePrimitive` / `PolylineCollection`、`ExtrudedBuildingBatch` 自定义 uniform `Primitive`、以及后端/离线 **3D Tiles 1.1 四叉树切片**），同时保留小数据量、交互编辑与 CZML 动画的 `Entity` 语义。

---

## 一、全项目数据渲染引擎审计总览

| 渲染入口 / 模块 | 现状 | 目标管线与层级 | 本轮处置 |
|---|---|---|---|
| **GeoJSON / CSV / WKT / SHP / 2D→3D 矢量导入**<br>`geojsonLoader.ts`、`shpLoader.ts`、`useCesiumDataImport.ts` | 仅 ≥200 纯建筑面刚接入 `extrudedBuildingBatch`；SHP 全部、GeoJSON/CSV/WKT 大规模点/线/平面/混合要素均走 `Cesium.GeoJsonDataSource`（每要素 1 `Entity` + `PropertyBag` + `GeometryUpdater` + `TerrainOffsetProperty`） | **四层金字塔统一路由 `vectorRenderPipeline.ts`**（Tier 1~4） | **Phase 1 并行实施** |
| **3D 行政区划边界落图**<br>`useCesiumSceneFacade.ts` | `Cesium.GeoJsonDataSource.load(wgs84GeoJSON)`（复杂省市岸线与多岛屿常达数千~上万顶点） | 接入 `vectorRenderPipeline.ts`（≥5,000 顶点或 ≥200 要素自动走 `GroundPrimitive` 合批），小边界保留兼容 | **Phase 1 并行实施** |
| **通视分析视线渲染**<br>`modules/analysis/visibilityAnalysis.ts` | 每条视线调用 `viewer.entities.add({ polyline })`（72~720 个独立 Entity，拖滑杆全删全建） | 迁移至单一 **`Cesium.PolylineCollection`**（1 Draw Call，`removeAll()` + 批量 `add()`，零 Entity 增删，补 `requestRender()`） | **Phase 1 并行实施** |
| **超大体量建筑 → 3D Tiles 1.1 切片通道**<br>`backend/domains/tiles/georef/` + `Scripts/` | `model3d_engine.py` 仅支持单 GLB 锚定，缺少 GeoJSON 建筑群四叉树分块切片 | 新增 `baimo_tiles_engine.py`（四叉树 + `shapely.constrained_delaunay_triangles` + glTF 2.0 `.glb` + 3D Tiles 1.1 ZIP）+ `POST /api/georef/baimo-tiles` + `Scripts/geojson_to_3dtiles.py` | **Phase 1 并行实施** |
| **KML / KMZ 大批量纯静态要素 & 平面航线密集航点**<br>`kmlLoader.ts`、`modules/planar-route/` | 走 `KmlDataSource` / `CustomDataSource`（涉及 Folder stacking、Tour、NetworkLink、Overlay、交互航点编辑） | 评估剥离纯静态大点/面/线旁路合批，保留 KML 语义层 | **Phase 2 演进项** |
| **CZML 动画、标绘测量、单 GLB、罗盘、Identify、路线漫游动画、单锚点标注** | `CzmlDataSource` / 少量 `Entity` | **显式保留 `Entity`**：依赖时钟插值、`CallbackProperty` 实时预览与单对象顶点编辑，非性能瓶颈 | **显式定界保留** |
| **2D OpenLayers 侧**<br>`useCreateManagedVectorLayer.ts` | 已按阈值切换 `WebGLVectorLayer`，标注走伴随 `VectorLayer` | 核验现状合理，无需大改 | **保留** |

---

## 二、四层渲染金字塔架构

```mermaid
flowchart TD
    A["GeoJSON / CSV / WKT / SHP / 行政区边界"] --> B{"vectorRenderPipeline.ts\n统一路由"}
    B -->|"建筑 >= 20,000 或 要素 >= 50,000"| C["Tier 4: 推荐/切片为 3D Tiles 1.1\n(baimo_tiles_engine.py / geojson_to_3dtiles.py)"]
    B -->|"纯面建筑 >= 200 且含默认高度键"| D["Tier 3: ExtrudedBuildingBatch\n单一 Primitive + GPU u_extrudeScale uniform"]
    B -->|"静态点/线/面/混合 >= 200 要素或 >= 5,000 顶点"| E["Tier 2: VectorPrimitiveBatch\n(零 Entity 双容器管理)"]
    B -->|"< 200 要素且 < 5,000 顶点"| F["Tier 1: GeoJsonDataSource / Entity\n(保留逐要素编辑与复合符号)"]
    E --> E1["点: PointPrimitiveCollection\n或共享图集 BillboardCollection"]
    E --> E2["线: GroundPolylinePrimitive\n(降级 PolylineCollection)"]
    E --> E3["面: GroundPrimitive\n(单色 uniform / 分类 PerInstanceColor)"]
```

### 关键 Cesium 1.146 契约与防坑设计
1. **双容器隔离**：`GroundPrimitive` / `GroundPolylinePrimitive` 必须挂载于 **`viewer.scene.groundPrimitives`**，不可挂入 `viewer.scene.primitives`；混合图层在 `VectorPrimitiveBatch` 内同时管理 `primitivesCollection`（点/降级线）与 `groundCollection`（贴地面/贴地线），并在 `detachEntityFromScene`、`cesiumImportResources`、`dataSourceLifecycle` 补齐 `groundPrimitives` 支持。
2. **`requestRenderMode = true` 异步就绪租约**：`GroundPrimitive` / `GroundPolylinePrimitive` 默认 `asynchronous: true`（Web Worker 建几何）。每次新增异步图元时申请短时 `acquireContinuous` 租约，监听 `postRender` 待全部 `ready === true`（或 10s 超时 / `dispose()`）后释放，防止按需渲染静态停帧。
3. **`PointPrimitive` 无 `heightReference`**：地形贴合由保存的 `Float64Array` 坐标同步查 `globe.getHeight` 刷新点位（抬升 0.5m 防埋入），`reset` 还原原始高度。
4. **`Billboard` 贴地回调控制**：点要素超过 `1000` 个时不使用逐点 `CLAMP_TO_GROUND`（防海量 `scene.updateHeight` 监听），改用 `NONE` + 批量地形采样；≤ 1000 点且地形就绪时启用 `CLAMP_TO_GROUND`。
5. **glTF 2.0 坐标系**：`baimo_tiles_engine.py` 严格执行 ENU `(E, N, U)` → glTF Y-up `(E, U, -N)`（位置与法向同步映射，行列式 `+1`），不伪造 `asset.extras.georef`（留给 AI/Blender 单模型专用）。
6. **体积与门禁约束**：新增 `.ts` 严格 ≤ 700 行，`backend/domains/tiles/georef/router.py` 严格 ≤ 850 行；不修改 `cesiumEntityCompiler.ts`（696 行）；严禁改动 `debugShowFramesPerSecond = true`。

---

## 三、分阶段 TODO 清单

### Phase 1：本轮并行落地（Wave 1 并行 + Wave 2 集成 + Wave 3 验证）

- [x] **P1.1** 新建 `vectorBatchGeometry.ts`（四层策略判定、要素提取、共享 `AttrLayerDataset`、`LayerShape` 与包围球工具）
- [x] **P1.2** 新建 `vectorPrimitiveBatch.ts`（`PointPrimitiveCollection` / 共享图集 `BillboardCollection` / `GroundPolylinePrimitive` / `GroundPrimitive` / `PolylineCollection` 降级 / 异步就绪租约 / 地形采样 / 分类着色）
- [x] **P1.3** 新建 `vectorRenderPipeline.ts`（统一分流入口 `mountCesiumVectorData`）
- [x] **P1.4** 升级 `visibilityAnalysis.ts` 射线至 `Cesium.PolylineCollection`（保留无 API 时回退）
- [x] **P1.5** 扩展 `extrudedBuildingBatch.ts`：`setVisible`、`applyPresentation`、`_batchBoundingSphere`
- [x] **P1.6** 新建后端 `baimo_tiles_engine.py`、挂载 `POST /api/georef/baimo-tiles`、新建离线 CLI `Scripts/geojson_to_3dtiles.py` 与后端单测 `test_baimo_tiles_engine.py`
- [x] **P1.7** 接线 `utils.ts`、`cesiumImportResources.ts`、`dataSourceLifecycle.ts`、`dataSourceDisplay.ts`、`vectorGroundStrategy.ts`、`cesiumPresentationBridge.ts`
- [x] **P1.8** 接线 `useCesiumCrsRedeclare.ts`、`useCesiumDataImport.ts`（CSV/WKT 去重序列化）、`geojsonLoader.ts`、`shpLoader.ts`、`dataSourceOps.ts`、`useCesiumSceneFacade.ts`（行政区划）、`useCesiumLayerAdapter.ts`（统一批句柄 + 手动升格拉伸）、`vectorPreflight.ts`
- [x] **P1.9** 同步结构文档（`frontend-structure.md` / `backend-structure.md` / `project-structure.md`），新增 `vectorPrimitiveBatch.test.ts` 与 `visibilityAnalysisPrimitive.test.ts`，完成全量验证并回填日志

### Phase 2：后续演进项（本轮仅建档，不改代码）

- [ ] **P2.1** `kmlLoader.ts` 纯静态大批量 KML/KMZ 旁路合批（保留 Folder stacking、Tour、NetworkLink 与 GroundOverlay 回退）
- [ ] **P2.2** `modules/planar-route/` 密集航点与扫描线改为 `PointPrimitiveCollection` + `PolylineCollection`（交互拖拽时切回编辑句柄）
- [ ] **P2.3** 前端面板直连 `POST /api/georef/baimo-tiles` 一键将超大 GeoJSON 建筑群转为 3D Tiles 1.1 并挂载预览
- [ ] **P2.4** `vectorPrimitiveBatch.ts` 增加按视口聚簇 / 屏幕空间标签抽稀（大点集开启标注时的 GPU 友好方案）

---

## 四、验收命令

```powershell
# 前端定向测试
cd frontend; npx vitest run tests/cesium/vectorPrimitiveBatch.test.ts tests/cesium/extrudedBuildingBatch.test.ts tests/cesium/visibilityAnalysisPrimitive.test.ts tests/cesium/buildingImportOpaque.test.ts tests/cesium/terrainGroundPlacement.test.ts tests/cesium/importTerrainFallback.test.ts tests/portrayal
# 前端类型检查与 ESLint
cd frontend; npm run typecheck; npx eslint --max-warnings=0 <all touched ts/test files>
# 后端定向测试
cd backend; uv run pytest tests/test_baimo_tiles_engine.py tests/test_georef_restore_model3d.py tests/test_georef_restore_endpoints.py -q
# 仓级一致性门禁
python Scripts/CheckStructureTree.py --quiet
python Scripts/CheckDocumentation.py --quiet
python Scripts/CheckConfigRegistry.py -q
python Scripts/CheckDomainDeps.py frontend/src
python Scripts/CheckVueParadigm.py frontend/src
python Scripts/CheckUiConventions.py
python Scripts/CheckArchGuardrails.py --quiet
```
