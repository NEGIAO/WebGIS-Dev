# Cesium 拉伸取消按钮缺失与 4,734 建筑性能卡顿根治

- **日期**：2026-12-30
- **范围**：
  - `frontend/src/domains/cesium/composables/dataImport/vectorExtrusion.ts`
  - `frontend/src/domains/cesium/composables/dataImport/loaders/geojsonLoader.ts`
  - `frontend/src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts`
  - `frontend/src/domains/cesium/services/portrayal/cesiumMaterialPool.ts`
  - `frontend/src/domains/cesium/services/portrayal/cesiumEntityCompiler.ts`
  - 回归测试：`frontend/tests/cesium/buildingImportOpaque.test.ts`、`frontend/tests/portrayal/groundPlacementStyleReplay.test.ts`
- **状态**：已完成（自动化测试、类型检查、ESLint 与仓级门禁全部通过；待用户浏览器实机 4,734 栋建筑拉伸/取消与流畅度复验）

---

## 一、问题现象（用户实机截图：4,734 要素）

1. **遮罩没有取消按钮**：此前 `setExtrusionField` 传入 `cancelable: false`，用户点击拉伸后既无进度也无法取消。
2. **4,734 栋建筑拉伸与渲染严重卡顿**（截图显示 `N/A MS N/A FPS (throttled)`，原图元为绿色圆点纹理平铺面）：
   - 核查 Cesium 1.146 `TerrainOffsetProperty.js` + `StaticGeometryColorBatch.js` + 业务代码后定位 5 个真实根因：
     1. **无真实地形时仍强制写入 `RELATIVE_TO_GROUND`**：4,734 栋建筑全部构造 `TerrainOffsetProperty`（9,468 个场景监听器 + 4,734 次 `scene.updateHeight` 回调），且 `StaticGeometryColorBatch` 将全部 4,734 个 updater 归入每帧遍历的 `updatersWithAttributes`，无法走纯静态批处理；
     2. **`clearParts` 在 `collection.suspendEvents()` 之外执行**：移除 4,734 个派生轮廓实体触发 4,734 次独立 `collectionChanged` 事件进入 `GeometryVisualizer`；
     3. **大批量拉伸面仍启用原生 `polygon.outline = true`**：Cesium 额外构造 4,734 份 3D `PolygonOutlineGeometry` 与 `StaticOutlineGeometryBatch`，几何构建、Worker 序列化与显存直接翻倍；
     4. **`applyVectorExtrusionField` 全同步且无切片/无取消/重复分配 `ConstantProperty`**：一次主线程循环写入 4,734 × 5 = 23,670 次属性并创建大量冗余 `ConstantProperty`；
     5. **`cesiumEntityCompiler.ts` 热路径冗余分配**：单符号且标签关闭时仍对 4,734 个实体调用 `entity.properties.getValue(time)`，`restore()` 无条件 `cloneMaterial` 后又立刻覆写材质，且对大批量拉伸面挂 4,734 个 `definitionChanged` 监听。

---

## 二、选定方案

1. **`vectorExtrusion.ts`**：
   - 新增 `applyVectorExtrusionFieldAsync`（切片 `chunkSize = 400`、`await yieldSlice()`、实时 `onProgress(done, total)`、`AbortSignal` 取消时按轻量快照回滚已改动实体，并在 `suspendEvents()` 内执行）；
   - `applyVectorExtrusionField` 与异步版共享同一批 `ConstantProperty` 实例（`zeroProp` / `falseProp` / `relGroundProp` / `clampGroundProp`），跳过未变化属性写入；
   - 新增可选参数 `useGroundReference?: boolean`（缺省 `true` 兼容全部既有调用与单测；传入 `false` 时在椭球地形下置 `heightReference/extrudedHeightReference = undefined`，让 4,734 栋楼合批进单个静态 GPU `Primitive`，零 `TerrainOffsetProperty` 与零每帧属性更新；后续开启真实地形时 `ensureTerrainRefitWatcher` → `vectorGroundStrategy.fit()` 自动升级为 `RELATIVE_TO_GROUND`）。
2. **`geojsonLoader.ts`**：自动拉伸调用传入 `useGroundReference: isTerrainReady(viewer, Cesium)`，直导/转 3D 时同样命中静态批处理快路径。
3. **`useCesiumLayerAdapter.ts::setExtrusionField`**：
   - 改为 `cancelable: true` + `progress: 0` + 实时 `setLoadingProgress` / `setLoadingProgressDetail`；
   - `signal` 传入 `applyVectorExtrusionFieldAsync`，取消时回滚恢复原状、提示「已取消拉伸操作并恢复原状」并关闭遮罩；
   - 传入 `useGroundReference: isTerrainReady(viewer, Cesium)`。
4. **`cesiumMaterialPool.ts`**：新增 `isSameConstantColorMaterial(C, material, cssColor, alpha, time)` 判定，跳过同色材质重复写入。
5. **`cesiumEntityCompiler.ts`**（严格保持 ≤ 700 行）：
   - 将 `clearParts(collection, state)` 移入 `collection.suspendEvents()` / `finally { collection.resumeEvents(); }`；
   - 大批量阈值 `LARGE_EXTRUDE_OUTLINE_THRESHOLD = 300`：当本次编译包含 ≥ 300 个拉伸面时，拉伸面置 `polygon.outline = false`、跳过派生轮廓与 `definitionChanged` 监听；
   - `needsProperties` 为 `false`（单符号、无 `featureOverrides`、未开标注）时跳过 `entity.properties.getValue(time)`；
   - 拉伸面已有同色常量 `ColorMaterialProperty` 时不重复覆写 `entity.polygon.material`，并在 `restore()` 中按需跳过 `cloneMaterial`。

---

## 三、验收标准

1. `setExtrusionField` 遮罩显示真实可点击取消按钮与实时进度（`cancelable: true`、`progress: 0..1`）；取消后中止剩余切片并回滚已改写实体。
2. 椭球地形（无真实地形）下拉伸建筑不挂载 `heightReference`/`extrudedHeightReference`；真实地形开启时仍保留 `RELATIVE_TO_GROUND`。
3. 拉伸面数 ≥ 300 时 `polygon.outline` 为 `false`、无派生描边与 `definitionChanged` 监听；< 300 时保持原有轮廓行为。
4. `clearParts` 仅触发合并后的单次集合事件；`cesiumEntityCompiler.ts` ≤ 700 行。
5. 单测、`vue-tsc`、ESLint 与仓级门禁全部通过。

---

## 四、实施与验证结果

### 变更摘要
- `vectorExtrusion.ts`：新增分片异步 `applyVectorExtrusionFieldAsync`（`chunkSize = 400`、`await yieldSlice()`、实时 `onProgress`、取消时逆序回滚快照）；同步/异步均复用共享 `ConstantProperty` 实例并跳过未变化属性写入（`key in polygon && current === rawValue`，兼容无初始键的测试替身）；新增 `useGroundReference?: boolean`（缺省 `true`）。
- `useCesiumLayerAdapter.ts::setExtrusionField`：改为 `cancelable: true`、`progress: 0` 与实时 `setLoadingProgress` / `setLoadingProgressDetail`；接入 `AbortSignal` 取消与回滚提示；按 `isTerrainReady(viewer, Cesium)` 传递 `useGroundReference`，无真实地形时省略 `RELATIVE_TO_GROUND` 走纯静态 GPU 合批（后续切到真实地形时由 `vectorGroundStrategy.fit()` 自动升级）。
- `geojsonLoader.ts`：保持既有导入期 `RELATIVE_TO_GROUND` 行为不变（复跑 `terrainGroundPlacement.test.ts` 验证其为既有体块跟随地形契约；导入期本就仅对 ≤ 3,000 面自动拉伸）。
- `cesiumMaterialPool.ts`：新增 `isSameConstantColorMaterial` 判定，避免重复写入同色纯色材质。
- `cesiumEntityCompiler.ts`（696 行，≤ 700）：`clearParts` 移入 `collection.suspendEvents()`；≥ 300 个拉伸面时置 `polygon.outline = false`、跳过派生轮廓与 `definitionChanged` 监听；单符号且关闭标注时跳过 `entity.properties.getValue(time)`；`restore()` 按需跳过 `cloneMaterial`；同色常量纯色材质跳过覆写。
- 测试更新：`buildingImportOpaque.test.ts` 验证 `cancelable: true` + `progress: 0` + 椭球快路径 + `applyVectorExtrusionFieldAsync` 取消回滚；`groundPlacementStyleReplay.test.ts` 验证 ≥ 300 拉伸面跳过原生 outline 且 `clearParts` 仅发 1 次集合事件。

### Automated Verified
- `npx vitest run tests/portrayal tests/cesium/buildingImportOpaque.test.ts tests/cesium/terrainGroundPlacement.test.ts tests/cesium/importTerrainFallback.test.ts tests/routing/cesiumRouteTocManagement.test.ts`：首轮 242/244（暴露 `writePropIfChanged` 漏写空替身键与 `geojsonLoader` 地形跟随契约）；修复两处后复跑 `buildingImportOpaque.test.ts` / `terrainGroundPlacement.test.ts` / `groundPlacementStyleReplay.test.ts` **44/44 passed**（exit 0，其余 21 个测试文件首轮全绿）。
- `npm run typecheck`（`vue-tsc --noEmit`）：通过（exit 0）。
- `npx eslint --max-warnings=0`（7 个改动文件；修复 `useCesiumLayerAdapter.ts` `no-useless-assignment` 后通过）：exit 0。
- 仓级门禁：`CheckStructureTree.py --quiet`（1093/1093）、`CheckDocumentation.py --quiet`（208/208，TODO 47/0）、`CheckDomainDeps.py frontend/src`（0 违规）、`CheckVueParadigm.py frontend/src`（92 个全部通过）、`CheckArchGuardrails.py --quiet`（SCC=0，`TS>700=23/23`）全部 exit 0。

### Needs Real-Device / Manual Verification
- 实机复现截图中的 4,734 栋建筑图层（无真实地形 & 有真实地形两种模式）：确认遮罩出现可点击「取消」按钮与实时进度条、取消后立刻停止并回滚恢复原状、拉伸后流畅度与 FPS 显著提升。
