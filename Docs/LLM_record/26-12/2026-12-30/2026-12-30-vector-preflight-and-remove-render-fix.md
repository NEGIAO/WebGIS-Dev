# 更新三维矢量预检弹窗文案/阈值与修复 Cesium 移除图层不立即重绘

- **日期**：2026-12-30
- **问题**：
  1. 22.1 MB / 19,952 栋高德建筑 GeoJSON 导入时仍弹出“文件体积较大”标题与旧 Entity 时代重复文案（“三维矢量渲染可能较慢或导致卡顿”出现两次），未区分 GPU 合批管线与旧 Entity 路径。
  2. Cesium 启用 `requestRenderMode = true` 后，移除图层（`removeDataSource`、`clearGooglePhotorealistic3DTilesLayer`、`clearTdtBoundaryLayer`、`clearTdtTextLabelLayer`、`clearCustomIonLayer`）未调用 `viewer.scene.requestRender()`，导致必须移动地图才刷新画面。
- **范围**：
  - `frontend/src/domains/common/data-import/largeFileConfirm.ts`（支持可选 `title`）
  - `frontend/src/domains/common/shell/GlobalLoading.vue`（优先渲染 `fileInfo.title`）
  - `frontend/src/domains/cesium/composables/dataImport/vectorPreflight.ts`（新增 `pipeline` 分层阈值与清晰文案，去除重复提示）
  - `frontend/src/domains/cesium/composables/dataImport/loaders/geojsonLoader.ts`（传入 `pipeline`）
  - `frontend/src/domains/cesium/composables/dataImport/loaders/shpLoader.ts`（传入 `pipeline`）
  - `frontend/src/domains/cesium/composables/dataImport/dataSourceLifecycle.ts`（`removeDataSource` 补 `requestRender()`）
  - `frontend/src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts`（`remove` 补 `requestRender()`）
  - `frontend/src/domains/cesium/composables/layers/overlayTilesets.ts`（`clearGooglePhotorealistic3DTilesLayer` 补 `requestRender()`）
  - `frontend/src/domains/cesium/composables/layers/tdtOverlays.ts`（`clearTdtBoundaryLayer` / `clearTdtTextLabelLayer` 补 `requestRender()`）
  - `frontend/src/domains/cesium/composables/layers/customIonLayer.ts`（`clearCustomIonLayer` 补 `requestRender()`）
  - 单测：`frontend/tests/cesium/vectorPreflight.test.ts` 与 `frontend/tests/cesium/dataSourceLifecycleRender.test.ts`（或并入 `vectorPrimitiveBatch.test.ts`）

## 验证结果

### Automated Verified
- **Vitest**：`tests/cesium/vectorPreflight.test.ts`、`tests/cesium/vectorPrimitiveBatch.test.ts`、`tests/cesium/extrudedBuildingBatch.test.ts`、`tests/data-import/largeFileConfirm.test.ts` → **4 files / 28 tests passed**（exit 0），覆盖 GPU 合批 19,952 栋静默放行并自动拉伸、25,000 要素弹准确标题与去重文案、`removeDataSource` 触发 `viewer.scene.requestRender()`。
- **ESLint**：全部 11 个修改文件 `--max-warnings=0` → **exit 0**。
- **仓级门禁**：`CheckStructureTree.py`（`STRUCT=0`，1102/1102）、`CheckDomainDeps.py`（`TOTAL: 0`）、`CheckVueParadigm.py`（92/92，`VUE=0`）、`CheckUiConventions.py`（169/169，`UI=0`）、`CheckArchGuardrails.py`（`ARCH=0`）。
- **TypeScript (`vue-tsc --noEmit`)**：本次修改的 11 个文件 **0 错误**；全仓输出存在 3 条外部并行新增/改动文件的既有错误（未触碰：`CesiumContainer.ts:623`、`buildingBatchPicking.ts:197`、`useCesiumBatchPicking.ts:11`）。

### Needs Real-Device / Manual Verification
1. 浏览器重新导入 19,952 栋高德建筑 GeoJSON：确认不再误弹“文件体积较大”，直接进入 GPU 合批加载与拉伸。
2. 浏览器移除任意导入图层、Google 3D Tiles、TDT 边界/注记层或 Custom Ion 层：无需拖动地图即刻从画面消失。
