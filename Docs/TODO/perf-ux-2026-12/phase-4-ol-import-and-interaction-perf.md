# Phase 4：OL 大数据导入防冻屏、底图按需挂载与双引擎交互丝滑化

> 状态：✅ 已完成
> 所属总纲：[`../2026-12-29-performance-ux-optimization-master-plan.md`](../2026-12-29-performance-ux-optimization-master-plan.md)
> 推荐模型：`Orchestrator (Neon)` 或 `Gemini 4 Neon (High)`
> 预期收益：4k–10k 要素矢量导入消除 **300ms–2s** 主线程冻结与约 **50%** 内存开销；移动端/高刷屏平移、拖滑块、3D 绘图稳定 **60–120 FPS**

---

## 本阶段锁定红线

- **OL 主图高清渲染默认 `true`**：`frontend/src/domains/ol/layer/composables/useTileHDRendering.ts` 默认值必须严格保持 `true`，严禁改回 `false`。
- **属性表 B1–B6 契约保护**：稳定 `featureId`（`_gid` / `getId`）、视图范围筛选、搜索、CSV 双模式导出（当前视图/全部）、列宽持久化与统计字段记忆不可回退。
- **域隔离**：`domains/ol` 与 `domains/cesium` 禁止互导；跨引擎数据传递只在 `frontend/src/app/` 进行。

---

## 子任务清单

### - [x] `P4.1` 矢量要素序列化与属性表数据集构建彻底惰性化（OL + Cesium）

- **涉及文件**：
  - `frontend/src/domains/ol/layer/composables/useCreateManagedVectorLayer.ts`（L241）
  - `frontend/src/domains/ol/layer/feature/useManagedFeatureSerialization.ts`（L68-L113）
  - `frontend/src/app/composables/useHomeTocAndAttributeActions.ts`（L403-L407）
  - `frontend/src/domains/common/attribute/stores/useAttrStore.ts`（L11、L146-L162）
  - `frontend/src/domains/common/attribute/stores/attrStoreHelpers.ts`（L352-L414）
  - `frontend/src/domains/cesium/layers/toc-adapters/cesiumAttrDataset.ts`（L144-L187）
- **根因**：
  - 导入 4k–10k 要素 GeoJSON/KML/SHP 后，即便用户从不打开属性表，`useCreateManagedVectorLayer.ts:241` 也会立即同步执行 `serializeManagedFeatures(features)` 深克隆所有属性和坐标数组；紧接着 `useHomeTocAndAttributeActions.ts:403` 又无条件调用 `attrStore.syncLayers(layers)`，同步计算每一行的 `extent`、`Object.keys().sort()` + FNV-1a 全格签名哈希与列类型推断，彻底抵消了协作式解析的防卡顿效果。
  - Cesium 侧打开属性表时，`cesiumAttrDataset.ts` 也会同步逐顶点调用 `Cartographic.fromCartesian` 计算最多 5,000 实体的 `extent` 并提前拼接 `searchText`。
- **具体实施步骤**：
  1. 在 `useCreateManagedVectorLayer.ts` 中停止导入即执行全量 `serializeManagedFeatures(features)`：图层记录仅存 `featureCount` 与轻元信息（以及惰性获取器/引用真实 OL `VectorSource`），**仅在属性表打开、导出、保存项目或 2D→3D 跨引擎迁移时**按需物化行数据（带 `revision` 缓存失效）。
  2. 在 `useHomeTocAndAttributeActions.ts` 中，当 `attrStore.visible === false` 时只向 `attrStore` 同步图层元信息列表（`id`/`name`/`featureCount`/`revision`），不构建全量行数据集；当 `attrStore.visible === true` 或切换 `activeLayerId` 时才构建当前激活图层的数据集。
  3. 在 `attrStoreHelpers.ts` 中：
     - 用单调递增 `revision` 计数（叠加字段数/行数校验）取代 `computeDatasetSignature` 的全表全格排序哈希；
     - 将每行的 `extent` 改为按需惰性计算（仅在开启「视图范围筛选」或点击「定位到要素」时计算并缓存）；
     - `searchText` 保持既有惰性策略（V3.7.31）。
  4. 在 `cesiumAttrDataset.ts` 中同步将 `extent` 与 `searchText` 改为惰性计算并缓存。
  5. **边界复核**：确保几何编辑/新增删除要素/属性修改/重设源 CRS 后正确递增 `revision`；确保稳定 ID（B1）与高亮定位在惰性序列化后仍然精确。
- **回归测试**：
  - 跑 `tests/attribute/`（或全量属性表与图层导入测试）；新增断言：属性表关闭态导入 2,000 要素不触发 `buildLayerDataset` 与 `computeDatasetSignature` 全格扫描；打开属性表后数据/排序/搜索/范围筛选/CSV 导出均正确。

---

### - [x] `P4.2` OL 110+ 底图 `TileLayer` 惰性创建、`O(1)` Map 查找与卸载清理

- **涉及文件**：
  - `frontend/src/domains/ol/basemap/composables/useBasemapLayerBootstrap.ts`（L57-L105）
  - `frontend/src/domains/ol/composables/useMapBasemapInstances.ts`（L80-L95）
  - `frontend/src/domains/ol/basemap/composables/useBasemapStateManagement.ts`（L89）
  - `frontend/src/domains/ol/basemap/composables/useBasemapSelectionWatcher.ts`（L442）
  - `frontend/src/domains/ol/components/MapContainer.ts`（L305、L386-L419）
  - `frontend/src/domains/ol/composables/useMapBootstrap.ts`（L878-L900）
- **根因**：
  - 启动时预创建并挂载了 **~110+ 个底图 `TileLayer`** 到 `ol.Map`，且启动链路多次触发重复扫描刷新；`configs.find()` 嵌套在 `layerList.forEach()` 中，单次刷新高达 `O(N²) ≈ 12,100` 次比对。
  - `MapContainer.ts:305` 对 110+ 底图对象数组使用深层 `ref()` 并原地变更。
  - `useMapBootstrap.ts:878-900` 卸载时未中止在途瓦片请求、未释放活跃底图 `layerInstances` 与 `disposeStyleGroupLayer`。
- **具体实施步骤**：
  1. 在 `useBasemapLayerBootstrap`、`useMapBasemapInstances`、`useBasemapStateManagement` 统一构建 `configById = new Map(configs.map((c) => [c.id, c]))`，消灭全部 `O(N²)` `configs.find()`。
  2. 将非当前活跃预设栈的底图 `TileLayer` 改为**首次激活时按需实例化并挂入 `ol.Map`**（保留 `layerInstances` 注册与全部既有切换 API 签名不变；注意图层 `zIndex` 排序、卷帘对比与自定义 URL 底图兼容）。
  3. 合并启动期 `selectedLayer` `{ immediate: true }` 与 `bindBasemapSelectionWatcher` `{ immediate: true }` 的重复初始化，确保首屏只执行 1 次底图状态刷新。
  4. `MapContainer.ts` 中底图元数据数组评估改用 `shallowRef`，替换引用更新。
  5. 在 `useMapBootstrap.ts` `onUnmounted` 补齐：中止在途底图/概览图瓦片请求、调用 `disposeStyleGroupLayer` 与底图 source 清理。
- **回归测试**：
  - 跑 `tests/basemap/` 全量；新增断言：启动仅向 `ol.Map` 添加当前预设栈所需的底层 `TileLayer`（而非 110+ 个），切换到未创建底图时正确按需创建并维持 zIndex 顺序；卸载无泄漏。

---

### - [x] `P4.3` OL 坐标/点选热路径节流与 3D 绘制/拖拽 `MOUSE_MOVE` rAF 合并

- **涉及文件**：
  - `frontend/src/domains/ol/composables/useMapEventHandlers.ts`（L156、L264-L272、L329-L346）
  - `frontend/src/domains/cesium/composables/draw/useCesiumDrawMeasure.ts`（L508-L532）
  - `frontend/src/domains/cesium/composables/draw/drawHandleRegistry.ts`（L500-L507）
- **根因**：
  - OL 平移/惯性滑动/双指缩放每帧触发 `change:center` 与 `touchmove`，每次都跑 `toLonLat()` 并分配新的 `currentCoordinateRef.value = { lng, lat }`，驱动 Vue 以 60–120 Hz 重渲染底部坐标栏。
  - OL `singleclick` `forEachFeatureAtPixel` 在未按 Ctrl/Shift 时也恒返回 `false`，强行穿透检查所有重叠要素。
  - 3D 绘图/测量预览与顶点拖拽在 120–1000 Hz 高回报率鼠标下对每次原始 `MOUSE_MOVE` 同步调用 `pickEarthPoint` + 几何重算。
- **具体实施步骤**：
  1. OL `useMapEventHandlers.ts`：用 `requestAnimationFrame` + 最小间隔（例如 `80ms`）合并坐标更新，且经纬度变化低于显示精度（如 `1e-6`）时不写入 `currentCoordinateRef`。
  2. OL `singleclick`：无修饰键（`!isCtrl && !isShift`）时在命中首个非 tileGrid 优先级要素后返回 `true` 提前终止（保留原有 tileGrid 覆盖层拾取优先级！）。
  3. 3D `useCesiumDrawMeasure.ts` 与 `drawHandleRegistry.ts`：将 `MOUSE_MOVE` 回调改为仅保存最新 `endPosition` 并调度单个 rAF 帧内执行 `pickEarthPoint` + 面积/距离计算 + 实体更新（配合 `P2.2` 调用 `scene.requestRender()`）；在 `pointerup` / 取消 / 销毁时取消挂起的 rAF。
- **回归测试**：
  - 坐标更新节流单测、3D 高频 `MOUSE_MOVE` 合并为每帧 1 次拾取单测。

---

### - [x] `P4.4` 去除远程服务适配器与大气参数的 `{ deep: true }` 监听

- **涉及文件**：
  - `frontend/src/domains/ol/services/olRemoteServiceAdapter.ts`（L550-L554）
  - `frontend/src/domains/cesium/services/cesiumRemoteServiceAdapter.ts`（L469-L473）
  - `frontend/src/domains/cesium/composables/scene/useCesiumAtmosphereAndHud.ts`（L354-L367）
- **根因**：
  - 拖动某个远程服务透明度滑块时，OL/Cesium 两侧因 `{ deep: true }` 监听整个 `store.records` 数组，导致每次滑动 tick 都对**全部**远程服务执行 `reconcile()`、标签同步甚至 `viewer.imageryLayers.raiseToTop()`。
  - 大气面板单个滑块变动因两个 `{ deep: true }` watch 全量重写 20+ 个 globe/fog/skyAtmosphere 属性。
- **具体实施步骤**：
  1. 在 `olRemoteServiceAdapter.ts` 与 `cesiumRemoteServiceAdapter.ts` 改为监听浅层结构（ID 列表/顺序签名变化时才做增删与重排）；针对单个服务的显隐/透明度变化直接增量更新对应图层/子层的 `setVisible`/`setOpacity`（或 `alpha`/`show`），绝不触发全列表 `raiseToTop` 与无关标签重建。
  2. 在 `useCesiumAtmosphereAndHud.ts` 对参数做按组/按字段浅比较或脏键更新，仅写入实际变更的 Cesium 属性（必要时用 rAF 合并滑块高频更新）。
- **回归测试**：
  - 远程服务独立子层透明度回归测试；新增断言：修改单服务透明度不触发其他服务的 `raiseToTop` 或重建。

---

### - [x] `P4.5` 分帧 `cesiumEntityCompiler`、消除双次 KML DOM 解析与跨引擎零串行序列化

- **涉及文件**：
  - `frontend/src/domains/cesium/services/portrayal/cesiumEntityCompiler.ts`（L327-L460）
  - `frontend/src/domains/cesium/composables/dataImport/loaders/kmlLoader.ts`（L96-L140）
  - `frontend/src/domains/ol/layer/composables/useLayerCrsRedeclare.ts`（L106-L117）
  - `frontend/src/domains/ol/layer/style/useManagedLayerStyle.ts`（L242-L246）
  - `frontend/src/app/composables/useHomeCrossEngineTransfer.ts`（L24-L175）
- **根因**：
  - `cesiumEntityCompiler.ts` 同步全量编译所有实体且逐要素跑 `JSON.stringify(portableBaseline) !== JSON.stringify(source.portable.symbol)`。
  - `kmlLoader.ts` 将同一份大 KML 字符串用 `DOMParser` 解析了两次（`reprojectKmlToWgs84` 与 `parseKmlPolygonStackingRanks`）。
  - OL `useLayerCrsRedeclare.ts` 使用同步 `readFeatures()`，未复用协作式 `readGeoJsonCooperatively`。
  - `useManagedLayerStyle.ts` 在标注缓存键中使用 `JSON.stringify([text, effective])` 与全属性浅拷贝。
  - `useHomeCrossEngineTransfer.ts` 在 2D↔3D 传递大矢量时同步做 `JSON.stringify` → `File` → `JSON.parse`，产生主线程卡顿与双倍内存尖峰。
- **具体实施步骤**：
  1. `cesiumEntityCompiler.ts`：用浅层键值对比函数替代 `JSON.stringify` 比较；对大实体集（如 `>250`）按每批 250 个协作式分帧（附代次取消守卫，防止切图/再改样式时旧批覆盖新批）。
  2. `kmlLoader.ts`：只调用 1 次 `DOMParser().parseFromString()`，把已解析的 `Document` 传入重投影与叠放权重解析。
  3. `useLayerCrsRedeclare.ts`：复用已有 `readGeoJsonCooperatively` 替代同步 `new GeoJSON().readFeatures()`。
  4. `useManagedLayerStyle.ts`：改用拼接标量指纹键替代 `JSON.stringify`，避免无谓 `feature.getProperties()` 全拷贝（仅读目标标注字段 `feature.get(field)`）。
  5. `useHomeCrossEngineTransfer.ts`：优先传递结构化 GeoJSON 对象引用（绕过同步 `JSON.stringify` → `File` → `JSON.parse` 往返；仅当目标 loader 确实只收文本且数据极大时走现有 Worker 序列化）。
- **回归测试**：
  - 跑 `portrayal`、`kml`、`crs`、`crossEngine` 相关单测；新增 KML 单次解析断言、`cesiumEntityCompiler` 浅比较等价性与取消竞态断言。

---

## 本阶段验证命令（Windows PowerShell 5.1）

```powershell
cd frontend
npm run typecheck; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npx eslint src --max-warnings=0; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npx vitest run; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm run build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
cd ..

python Scripts/CheckBundleBudget.py; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckStructureTree.py --quiet; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckDocumentation.py --quiet; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckDomainDeps.py frontend/src; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckVueParadigm.py frontend/src; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckArchGuardrails.py --quiet; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

## 需人工 / 真机复核项

- [ ] 导入 4,207 面大疆限飞区 KML / 大型 GeoJSON：导入尾段无明显冻屏；打开属性表后排序、搜索、视图筛选、CSV 导出正确
- [ ] OL 主图 `tileHDRendering=true` 保持高清；底图快速切换与卸载无异常
- [ ] 移动端平移/双指缩放与远程服务透明度拖拽流畅；3D 绘制预览在高刷新率鼠标下跟手
- [ ] 2D↔3D 传递大矢量图层无白屏卡顿，样式与标注保留一致
