# Cesium GPU 合批图层三项核心能力落地（可点击交互高亮 + 平原/丘陵逐栋真地形贴地 + 按高度/用途分类设色）

- **日期**：2026-12-30
- **状态**：已完成实现与自动化验证（待浏览器真实 WebGL2 实机验收）
- **关联前序**：
  - [`2026-12-30-cesium-primitive-building-batch.md`](./2026-12-30-cesium-primitive-building-batch.md)
  - [`2026-12-30-cesium-instanced-rendering-pipeline.md`](./2026-12-30-cesium-instanced-rendering-pipeline.md)

## 一、背景与需求

Phase 1 已将 ≥200 要素的纯建筑面与通用矢量图层迁入 `Cesium.Primitive` / `GroundPrimitive` / `PointPrimitiveCollection` / `BillboardCollection` 合批管线，但在实际使用中仍存在三项核心体验缺口：

1. **交互缺口**：`extrudedBuildingBatch` 合并为单 `GeometryInstance`，无法单栋拾取、高亮与弹出 InfoBox；`vectorPrimitiveBatch` 的点/图标/线/面未挂载拾取令牌；缺乏统一的合批点击处理器。
2. **地形贴地缺口**：`vectorGroundStrategy.ts` 对 `buildingBatch` 仅用 5 点中位数做整层刚体平移，在丘陵/坡地场景必然一端埋地、一端悬空；`vectorPrimitiveBatch` 的点要素贴地仅同步调 `globe.getHeight`，未走统一异步地形采样网关 `sampleTerrainBatch`。
3. **主题色与着色缺口**：`extrudedBuildingBatch` 仅支持单色 `u_color`，关闭了背面剔除（多画约 50% 背面三角形），`cesiumPresentationBridge.ts` 只向 TOC 暴露 `extrusionFields` 而未暴露用途/类型字段，直导建筑缺乏按高度/用途自动分类设色与轻量建筑立体明暗细节。

## 二、架构设计与模块职责

严格遵守单向 DAG 与 `domains/cesium` 域边界（不新增 6 位 `#xxxxxx` 硬编码色值、所有新建/修改 `.ts` ≤ 700 行、保留 GLSL `in float batchId;` 以兼容 Cesium 1.146 `Primitive.js` 拾取注入）：

1. **`buildingBatchGeometry.ts`（扩展，纯几何层）**：
   - 在 `ExtrudedBuildingGeometryData` 增加 `baseHeights` (`Float32Array`)、`colors` (`Uint8Array` RGBA normalized)、`featureIndices` (`Float32Array`)、`vertexFlags` (`Uint8Array`: `0` 屋顶 / `1` 立面顶边 / `2` 立面底边)、`featureExtrudeHeights` (`Float32Array`)、`featureCentroids` (`Float64Array`)、`featureBounds` (`Float64Array`)。
   - 支持构建时直接透传已缓存 `baseHeights`/`skirtBottoms`/`featureColors`，并导出 `applyPerFeatureBaseHeights` 与 `applyPerFeatureColors`。
2. **`buildingBatchStyling.ts`（新增，主题分类与逐栋取色）**：
   - `buildAutoBuildingThematicPresentation`：仅对无 `webgisPresentation` sidecar 的直导大建筑图层生效。优先探测用途/类型字段（2~12 个唯一值且非空覆盖率 ≥ 40% → `unique` + `pastel` 色带）；否则若高度极差 ≥ 6m 且至少 3 个不同高度值 → `class-breaks` 5 级分位数 + `blues` 色带；否则保留确定性单色。2D→3D 传递带 `importedPresentation` 时不覆盖。
   - 复用 `@common/portrayal` 的 `buildUniqueValuesDraft`、`buildClassBreaksDraft`、`DEFAULT_OTHER_COLOR`、`resolvePresentation`，零新增 6 位十六进制字面量。
   - `computeBuildingFeatureColors`：带 CSS 颜色缓存计算 `Uint8Array(featureCount * 4)`。
3. **`buildingBatchTerrain.ts`（新增，平原 + 丘陵逐栋真地形采样）**：
   - ≤ 6000 栋：分批（每批 1500，批间 `yield` + `isStale()` 防并发过期）调用 `sampleTerrainBatch` 采样质心（跨度 > 35m 的大建筑补采 4 角取最低高程）。
   - > 6000 栋：自适应 DEM 规则网格（边长 9..65，最多 4225 点）分批采样 + 空洞邻域填补 + 双线性插值每栋质心与四角最低高程。
   - 立面底边 `skirtBottom = max(centroidH - 30, min(centroidH, minCornerH) - 5)`，陡坡不露底缝、平原贴合地表。
   - 失败/离线回退链：逐栋 `globe.getHeight` → 中心+四角 5 点中位数。
4. **`buildingBatchPicking.ts`（新增，空间网格 + 3D 射线棱柱求交 + 瞬态 InfoBox 实体）**：
   - `createBuildingSpatialGrid`：自适应 2D 网格（1..64）O(1) 筛候选建筑。
   - `pickBuildingByRay`：3D ECEF 射线与屋顶平面（含孔洞 2D 点在内判定）及各立面四边形求交，取最小正参数 `t`，斜视遮挡精准；边缘未命中时回退 `fallbackCartesian` 最近质心。
   - `buildBatchPickInfoEntity`：HTML 转义并构造 `.cesium-infoBox-defaultTable` 瞬态 `Cesium.Entity`（不挂入任何 `DataSource`）。
5. **`extrudedBuildingBatch.ts`（升级）**：
   - Vertex Shader 保留 `in float batchId;`，新增 `baseHeight`、`featureColor`、`featureIdx` 属性与 `u_terrainActive`、`u_selectedFeatureIdx`、`u_highlightColor` uniform。
   - Fragment Shader 启用 `CullFace.BACK` 背面剔除，增加立面底部微 AO 渐变、`fwidth` 防闪烁楼层韵律线（仅拉伸态立面 ±3.5%）、屋顶/立面半球+太阳明暗及选中高亮融合。
   - `applyPresentation` / `fitToTerrain` / `resetTerrain` / `setSelectedFeature` / `getSelectedFeature` / `pickAtScreenPosition` / `getFeatureById` / `getFeatureByIndex`，字段重建时完整保留已烘焙地形高程、分类颜色与选中态。
6. **`vectorPrimitiveBatch.ts`（升级）**：
   - 全部 `PointPrimitive` / `Billboard` / `Polyline` / `GroundPolylinePrimitive` / `GroundPrimitive` 实例挂载 `__cesiumVectorBatchPick` 拾取令牌。
   - `setSelectedFeature` / `getSelectedFeature`（点放大描边、图标缩放、线加粗变色、贴地面/线优先 `getGeometryInstanceAttributes` 否则轻量单要素临时高亮图元）。
   - `fitToTerrain` 升级为 `async`，大批量点要素优先走 `sampleTerrainBatch` 分批采样 + `terrainEpoch` 过期取消，失败回退 `globe.getHeight`。
7. **`useCesiumBatchPicking.ts`（新增）& 容器/桥接/策略/管线接线**：
   - 接管 `viewer.screenSpaceEventHandler` 的 `LEFT_CLICK` / `LEFT_DOUBLE_CLICK`（保留并透传 Cesium 原生处理器）与 `selectedEntityChanged`，绘制/编辑/逆地理编码挂起期间让出交互。
   - 接入 `CesiumContainer.ts`（控制改动 ≤ 12 行，总行数 ≤ 700）。
   - 接入 `vectorGroundStrategy.ts`、`cesiumPresentationBridge.ts`、`vectorRenderPipeline.ts`、`geojsonLoader.ts`、`shpLoader.ts`、`useCesiumLayerAdapter.ts`。

## 三、避坑约束

- 保留 `in float batchId;`；启用背面剔除时确保屋顶 CCW、立面外法向正确。
- `CheckUiConventions.py` 基线：新代码禁止 6 位 `#xxxxxx`。
- `CheckArchGuardrails.py`：全部新建/修改 `.ts` ≤ 700 行，不修改 `cesiumEntityCompiler.ts`。
- 不碰既有暂存/未提交改动，严禁 `git push`。
- 同步更新 `Docs/Guide/frontend-structure.md`。

## 四、验收标准

1. `buildingBatch` 支持 3D 射线单栋精准拾取（含斜视遮挡、孔洞穿透、压平态命中）、`u_selectedFeatureIdx` GPU 瞬时高亮与安全转义的原生 InfoBox；`vectorBatch` 点/图标/线/面均可拾取、高亮与弹窗；工具激活时挂起拾取、非合批对象透传默认行为。
2. `buildingBatch.fitToTerrain` 与 `vectorBatch.fitToTerrain` 走 `sampleTerrainBatch`（带分批、过期作废与 `globe.getHeight` 回退），平原贴合、丘陵大跨度建筑带裙边不悬空；切换拉伸字段与样式后不丢失已烘焙高程；`resetTerrain` 瞬时归零。
3. 无 `importedPresentation` 的大建筑图层自动按用途（`unique`）或高度（`class-breaks`）生成 `StyleDocument` 并回显 TOC；2D→3D 传入 `importedPresentation` 不被覆盖；`cesiumPresentationBridge` 暴露全部属性字段并支持 `unique` / `class-breaks` / `rules` / `single` 实时切换；背面剔除开启且保留 `in float batchId;`。
4. 相关 Vitest 单测、`vue-tsc --noEmit`、ESLint `--max-warnings=0` 与全部 7 项仓级门禁 exit 0。

## 五、实施与验证结果

### 实施摘要
- **新增模块**：
  - `frontend/src/domains/cesium/composables/dataImport/buildingBatchStyling.ts`
  - `frontend/src/domains/cesium/composables/dataImport/buildingBatchTerrain.ts`
  - `frontend/src/domains/cesium/composables/dataImport/buildingBatchPicking.ts`
  - `frontend/src/domains/cesium/composables/interaction/useCesiumBatchPicking.ts`
  - `frontend/tests/cesium/buildingBatchInteractiveTerrainThematic.test.ts`
- **升级与接线**：
  - `buildingBatchGeometry.ts`、`extrudedBuildingBatch.ts`（保留 `in float batchId;`，启用 `CullFace.BACK` 背面剔除，新增逐顶点 `baseHeight`/`featureColor`/`featureIdx` 与 `u_terrainActive`/`u_selectedFeatureIdx`/`u_highlightColor`、微 AO 与 `fwidth` 防闪烁楼层韵律线）
  - `vectorPrimitiveBatch.ts`（全几何挂载 `__cesiumVectorBatchPick` 拾取令牌、`setSelectedFeature` 高亮/还原、异步 `sampleTerrainBatch` 逐点贴地 + `terrainEpoch` 取消）
  - `vectorRenderPipeline.ts`、`geojsonLoader.ts`、`shpLoader.ts`、`vectorGroundStrategy.ts`、`cesiumPresentationBridge.ts`、`useCesiumLayerAdapter.ts`、`CesiumContainer.ts`、`drawHandleRegistry.ts`（`isEditing(id?: any)` 支持无参查询全局编辑态）
  - 结构文档同步：`Docs/Guide/frontend-structure.md`
  - 既有单测适配：`extrudedBuildingBatch.test.ts`、`vectorPrimitiveBatch.test.ts`
- **修复的 3 处类型/lint 细节**：
  - `useCesiumBatchPicking.ts`：`frameBoundingSphere` 改为从 `../camera/blenderFrameCamera` 导入；
  - `buildingBatchPicking.ts` / `extrudedBuildingBatch.ts`：移除未使用的 `featureBounds` 传入字段；
  - `drawHandleRegistry.ts`：`isEditing(id?: any)` 改为可选参数，未传 `id` 时返回 `!!editSession`。

### Automated Verified
- **Vitest**：
  - 首轮全量相关套件（26 文件）：`26 passed (26)`，`259 passed (259)`（3.88s）；
  - 修复上述 3 处类型/lint 后复跑 `tests/cesium/extrudedBuildingBatch.test.ts`、`tests/cesium/vectorPrimitiveBatch.test.ts`、`tests/cesium/buildingBatchInteractiveTerrainThematic.test.ts`：`3 passed (3)`，`18 passed (18)`（1.68s）。
- **TypeScript**：最终编辑后 `npm run typecheck`（`vue-tsc --noEmit`）`TYPECHECK_EXIT=0`。
- **ESLint**：全部 17 个新建/修改 TS 与测试文件（含最终修复后的 4 个文件）`--max-warnings=0` `ESLINT_EXIT=0`。
- **仓级 7 项门禁（全部 exit 0）**：
  - `CheckStructureTree.py --quiet`：文档条目 1102 / 磁盘文件 1102，漏登记 0，幽灵 0（`TREE=0`）；
  - `CheckDocumentation.py --quiet`：后端 210 / 210，TODO 48 漏索引 0（`DOC=0`）；
  - `CheckConfigRegistry.py -q`：`CFG=0`；
  - `CheckDomainDeps.py frontend/src`：TOTAL: 0（`DEPS=0`）；
  - `CheckVueParadigm.py frontend/src`：92 个通过（`VUE=0`）；
  - `CheckUiConventions.py`：z-index 0 · 原生 `<select>` 0 · 内联 `<svg>` 12 · 硬编码 hex 169/169（`UI=0`）；
  - `CheckArchGuardrails.py --quiet`：FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2（`ARCH=0`）。

### Needs Real-Device / Manual Verification
1. 浏览器 WebGL2 加载真实 4,734 栋建筑 GeoJSON 验证着色器编译（含 `CullFace.BACK` 无缺面/穿帮、`in float batchId;` 兼容拾取通道、微 AO 与远景 `fwidth` 楼层韵律线无闪烁）。
2. 鼠标点击/双击合批建筑（斜视高楼遮挡、庭院孔洞穿透、压平态点击）与合批点/图标/线/面，验证 GPU 瞬时高亮、原生 InfoBox 属性卡片主题化展示、关闭卡片自动清除高亮、绘制/编辑模式下挂起拾取。
3. 在平原与起伏丘陵地形下开关真实地形，验证逐栋 `baseHeight` 贴合与大跨度坡地裙边不悬空、切换拉伸字段/分类样式后不丢失地形高程、`resetTerrain` 瞬时归零。
4. 验证直导含用途或高度差异的大建筑图层自动分类设色并在 TOC 样式面板回显全部属性字段（`unique` / `class-breaks` / `rules` / `single` 实时切换），以及 2D→3D 传递带 `webgisPresentation` sidecar 时不被自动主题色覆盖。
