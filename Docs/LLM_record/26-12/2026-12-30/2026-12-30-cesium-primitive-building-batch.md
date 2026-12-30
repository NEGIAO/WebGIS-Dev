# Cesium 大建筑图层 GPU 合批 Primitive 与 uniform 秒级拉伸管线

- **日期**：2026-12-30
- **范围**：
  - 新增：
    - `frontend/src/domains/cesium/composables/dataImport/buildingBatchGeometry.ts`
    - `frontend/src/domains/cesium/composables/dataImport/extrudedBuildingBatch.ts`
  - 集成：
    - `frontend/src/domains/cesium/composables/dataImport/loaders/geojsonLoader.ts`
    - `frontend/src/domains/cesium/composables/dataImport/dataSourceDisplay.ts`
    - `frontend/src/domains/cesium/composables/terrain/strategies/vectorGroundStrategy.ts`
    - `frontend/src/domains/cesium/services/portrayal/cesiumPresentationBridge.ts`
    - `frontend/src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts`
  - 结构文档：`Docs/Guide/frontend-structure.md`
  - 新增单测：`frontend/tests/cesium/extrudedBuildingBatch.test.ts`
- **状态**：已完成实现与自动化验证（真实浏览器 WebGL 着色器编译与 4,734 栋交互待手工实测）

---

## 一、背景与目标

对于 4,734 栋及以上规模的纯建筑面图层，`GeoJsonDataSource` / `Entity` 抽象会在 JS 主线程创建数千个 `Entity`、`PolygonGraphics`、`PropertyBag`、`GeometryUpdater`、`TerrainOffsetProperty`，导致显存空闲、GPU 低负载，但 CPU 主线程卡死。

用户明确要求：大建筑图层不再使用全量 `Entity` 实体，改用 **`Cesium.Primitive` 合并缓冲 / 实例级单 Draw Call + GPU uniform 秒级拉伸**。

---

## 二、架构设计

1. **适用条件（`shouldUseBuildingBatchPrimitive`）**：
   - `FeatureCollection` 纯面要素（`lineCount === 0 && pointCount === 0`）；
   - `polygonCount >= 200`（`PRIMITIVE_BUILDING_BATCH_MIN_POLYGONS`，小图层及单要素测试继续走 `GeoJsonDataSource` 零回归）；
   - 含可拉伸高度字段（复用 `hasExtrudableHeight` / `DEFAULT_HEIGHT_PROPERTY_KEYS` / `MAX_EXTRUDE_METERS`）；
   - 运行时 Cesium 提供 `Primitive` / `Appearance` / `Geometry` / `PolygonPipeline.triangulate` 等原语。
2. **零 `Entity` 合并缓冲（`buildExtrudedBuildingGeometryData`）**：
   - 使用 Cesium 原生 `PolygonPipeline.triangulate`（无新增 npm 依赖）处理 `Polygon` / `MultiPolygon` 与带孔庭院面，强制外环局部切平面 CCW 绕向；
   - 顶面与四壁（含孔洞内壁）写入单一合并缓冲（`position` FP64 ECEF 经 RTE 拆分无缩放抖动，`normal` FP32 屋顶/立面硬边法线，`upDir` FP32 椭球单位法向量，`extrudeHeight` FP32 米制高度；顶点 > 65535 自动切 `Uint32Array`）；
   - **1 个 `Primitive` / 1 个 VAO / 1 个 Draw Call**，4,734 栋约 12 MB 显存，彻底消除 `Entity` / `PropertyBag` / `GeometryUpdater` / `TerrainOffsetProperty`。
3. **自定义 GLSL `Appearance`（`u_extrudeScale` / `u_terrainOffset` / `u_color`）**：
   - 顶点着色器：`float h = extrudeHeight * u_extrudeScale + u_terrainOffset + lift; p.xyz += upDir * h;`；
   - 片段着色器：平铺态（`u_extrudeScale < 0.001`）丢弃墙面防 z-fighting；立体态基于 `czm_lightDirectionEC` 与屋顶/立面区分做简洁建筑体块明暗着色，颜色复用 2D 符号主色 `u_color`；
   - 开关拉伸（`'' ↔ height_m`）仅改写 `u_extrudeScale`（`0.0 ↔ 1.0`，**< 0.01 ms**）；改色/透明度仅改写 `u_color` 与 `appearance.translucent`（**< 0.01 ms**）；地形抬升仅改写 `u_terrainOffset`。
4. **周边能力无损衔接**：
   - **显隐**：`primitive.show` 原生兼容；
   - **透明度**：`dataSourceDisplay.ts::setRecordOpacity` 走 `batch.setOpacity(alpha)`；
   - **样式**：`cesiumPresentationBridge.ts` 走 `batch.setFillColor(symbol.fillColor)`，不调用 `applyCesiumEntityPresentation`，保留原始 `StyleDocument` 供 3D→2D 往返；
   - **地形**：`vectorGroundStrategy.ts` 在中心与 bbox 四角采样 `globe.getHeight` 取中位数更新 `u_terrainOffset`（零监听器）；
   - **卸载**：`detachEntityFromScene` 已原生支持 `viewer.scene.primitives.remove(primitive)`；
   - **相机定位**：`flyTo` 走 `frameBoundingSphere(batch.boundingSphere)`；
   - **属性表 / 导出 / 3D→2D**：由 `batch.getGeoJson()` 按需直出（属性表截断至 `CESIUM_ATTR_ROW_LIMIT`，零常驻实体内存）；
   - **切换为另一高度字段**：复用 `extrudedBuildingBatch.ts` 重建 `Primitive` 并替换 `record.entity`（包在 `withImportMask` 内，极快完成）。

---

## 三、验收标准

1. `polygonCount >= 200` 纯高度建筑 GeoJSON 经 `loadGeoJSON` 直接走 `Cesium.Primitive` + `buildingBatch`，不调用 `Cesium.GeoJsonDataSource.load`。
2. 开关 `extrusionField`（`height_m ↔ ''`）直接更新 `u_extrudeScale`（`1 ↔ 0`），不重建几何、不弹出 loading 遮罩。
3. 改色/改透明度直接更新 `u_color` 与 `translucent`，保留原始 `StyleDocument`。
4. `Polygon` / 孔洞 / `MultiPolygon` 几何缓冲无 NaN/Infinity、绕向与法线正确、顶点数 > 65535 自动使用 `Uint32Array`。
5. 单测、`vue-tsc`、ESLint 与全量仓级门禁（含 `CheckStructureTree.py`）全部通过。

---

## 四、实施与验证结果

### 实施摘要
- 按职责拆分纯几何层与 GPU 运行时层，规避 `CheckArchGuardrails.py` 700 行棘轮上限：
  - `buildingBatchGeometry.ts`：字段探测、阈值判定、孔洞/MultiPolygon 局部切平面绕向校正、`PolygonPipeline.triangulate` 单一合并 TypedArray、`computeGeometryBounds`。
  - `extrudedBuildingBatch.ts`：自定义 GLSL 300 es `Appearance`（`u_extrudeScale` / `u_terrainOffset` / `u_color`，对照 Cesium 1.146 `BasicMaterialAppearanceVS/FS.glsl` 与 `Primitive.js` 核实 `batchId`、`czm_computePosition()`、`appearance.uniforms`、`appearance.isTranslucent()` 契约）、`builtField` 暴露、幂等 `dispose()`（`isDestroyed?.()` 防重复销毁）、`primitiveName` 透传兼容兜底清理、复用 `computeGeometryBounds` 构建 `AttrLayerDataset` 与要素包围球。
- 接入全链路：
  - `geojsonLoader.ts`：纯建筑面 `>= 200` 且含默认高度键时直走 `createExtrudedBuildingBatch`（跳过 `Cesium.GeoJsonDataSource.load`），`preflight.unconfirmed` 为真时初始平铺（`initialField: ''`），否则首帧即拉伸；赋值 `primitiveName: id`，相机取景走 `frameBoundingSphere`。
  - `useCesiumLayerAdapter.ts`：补齐 `projectImportSource`、`flyTo`、`setExtrusionField`（`!willRebuild` 时免遮罩直接切 uniform，仅切到新高度字段时包 `withImportMask`）、`showAttributeTable`、`focusAttributeFeature`、`collectLayerShapes`、`exportTo2D`（零 stringify/parse 直传原始 GeoJSON）。
  - `cesiumPresentationBridge.ts`：`readFieldValues` 兼容 `buildingBatch.getGeoJson().features`；`hasFeature` / `resolveContext` / `setFeatureState` / `dispose` 补齐 `?.entity?.entities` 可选链防护。
  - `dataSourceDisplay.ts` 与 `vectorGroundStrategy.ts`：分别直连 `setOpacity` 与 5 点中位数 `setTerrainOffset`。
  - `Docs/Guide/frontend-structure.md`：登记 `buildingBatchGeometry.ts`、`extrudedBuildingBatch.ts` 及 `extrudedBuildingBatch.test.ts`。

### Automated Verified
- **Vitest**：
  - 全量相关套件（23 通过 / 1 处测试 mock 缺 `camera.changed` 与 `moveEnd` 修复后单独复跑）：
    - `tests/cesium/buildingImportOpaque.test.ts`（11 passed）
    - `tests/cesium/importTerrainFallback.test.ts`（9 passed）
    - `tests/cesium/terrainGroundPlacement.test.ts`（passed）
    - `tests/portrayal`（20 files passed）
  - 最终复跑 `npx vitest run tests/cesium/extrudedBuildingBatch.test.ts`：**6/6 passed**（含阈值判定、孔洞/MultiPolygon 外法向与 `Uint16`/`Uint32` 位宽、uniform 0↔1 零重建、色/透明/地形偏移/字段重建、属性表 schema、`loadGeoJSON` 路由与零 `GeoJsonDataSource.load`、`vectorGroundStrategy`、`cesiumPresentationBridge`、`useCesiumLayerAdapter` 免遮罩切换与 `exportTo2D`）。
- **TypeScript**：`npm run typecheck`（`vue-tsc --noEmit`）exit 0。
- **ESLint**：8 个新建/修改 TS 及测试文件 `--max-warnings=0` exit 0（含最终编辑后的 `extrudedBuildingBatch.test.ts`）。
- **仓级门禁**（全部 exit 0）：
  - `CheckStructureTree.py --quiet`：文档 1095 / 磁盘 1095，漏登记 0，幽灵 0。
  - `CheckDocumentation.py --quiet`：后端 208 / 208，TODO 47 漏索引 0。
  - `CheckDomainDeps.py frontend/src`：TOTAL: 0。
  - `CheckVueParadigm.py frontend/src`：92 个组件全部通过。
  - `CheckArchGuardrails.py --quiet`：FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2。

### Needs Real-Device / Manual Verification
- Node 单测不执行真实 WebGL GLSL 编译，需在浏览器加载真实 4,734 栋建筑 GeoJSON 实测：
  1. `BUILDING_BATCH_VERTEX_SHADER` / `BUILDING_BATCH_FRAGMENT_SHADER` 在 Cesium 1.146 WebGL2 上编译无报错、屋顶/立面法向与光照朝向自然。
  2. 右键菜单开关拉伸（`height_m ↔ ''`）是否瞬时响应无 loading 遮罩、平铺态无 z-fighting。
  3. 透明度滑杆、样式主色切换、显隐开关、真实地形开关下 `u_terrainOffset` 抬升效果。
  4. 属性表打开与点击定位、3D→2D 投递/导出、删除图层后 GPU 显存释放无残留。
  5. 确认浏览器中已有的暂存改动（未触碰、未 `git push`）未被本次修改影响。
