# 修复 Cesium 导入合批图层只进 TOC 不渲染缺陷

- **日期**：2026-12-30
- **状态**：已完成修复与自动化验证（待浏览器真实 WebGL2 复测）
- **关联前序**：
  - [`2026-12-30-cesium-batch-picking-terrain-thematic.md`](./2026-12-30-cesium-batch-picking-terrain-thematic.md)
  - [`2026-12-30-cesium-instanced-rendering-pipeline.md`](./2026-12-30-cesium-instanced-rendering-pipeline.md)

## 一、故障现象

进入 Cesium 场景后导入矢量/建筑数据，图层成功进入 TOC 目录，但三维画面未渲染任何要素；反复导入多次后偶发显示。

## 二、根因链（源码逐行确认）

1. **主根因（致命）：暂存代理 `wrappedViewer` 在 `context.commit()` 后反杀新建/替换图元**
   - `useCesiumDataImport.ts::importItem` 创建 `createCesiumImportResources(context, viewer, Cesium)` 暂存代理 `wrappedViewer`；其 `scene.primitives.add` / `groundPrimitives.add` 会对每次调用执行 `own(handle) -> context.defer(() => cleanupHandle(handle))`。
   - `context.commit(refs)` 触发 `scope.transfer()` 将 `ImportResourceScope.state` 设为 `'transferred'`；`resourceScope.ts:11` 对 `'transferred'` 状态下新登记的 `defer` **立即执行清理**（移除并 `destroy` 图元）。
   - `createExtrudedBuildingBatch` 与 `createVectorPrimitiveBatch` 永久闭包捕获了 `wrappedViewer`。提交后触发的 `applyOnImport` → `fitToTerrain` → `replacePrimitive()`、`presentation.sync()` → `applyPresentation` → `replacePrimitive()`、或 `vectorPrimitiveBatch` 后续创建 collection / `highlightPrim` 时，新图元在 `wrappedViewer.scene.primitives.add()` 瞬间即被销毁，同时 `replacePrimitive` 又销毁了旧图元——场景归零、TOC 仍在。
   - `vectorPrimitiveBatch` 将 `wrappedViewer` 而非真 `viewer` 传入 `acquireContinuous(...)`，使按需渲染租约的 `WeakMap` 键与真 `viewer` 脱节，异步 `GroundPrimitive` 可能在就绪前卡死于 `requestRenderMode = true`。
   - 偶发显示的原因：前几次导入的地形/样式回调落在 `commit()` 之后将图元销毁，直到某次竞态或地形降级关闭跳过提交后 `replacePrimitive()` 才侥幸存活。
2. **次级根因：`buildingBatch.replacePrimitive()` 后 `record.entity` 指向已销毁旧图元**
   - `fitToTerrain` / `applyPresentation` 替换 `batch.primitive` 后未同步更新 `record.entity`，导致 `flyToDataSource` 等路径操作已销毁句柄。
3. **次级根因：缺首帧 `requestRender()` 与首帧冗余 `applyPresentation` 重建**
   - `createExtrudedBuildingBatch` 挂载后与 `importItem` `afterCommit()` 后未显式补帧 `requestRender()`；
   - `cesiumPresentationBridge.sync()` 对刚挂载完成的批次立刻以同一份 `StyleDocument` 重复触发 `applyPresentation`。

## 三、修复方案

1. **`cesiumImportResources.ts`**：
   - 新增私有 `RAW_VIEWER_SYMBOL` 与 `proxyContexts` `WeakMap`，不改变 `ImportResourceScope` 或 `wrappedViewer.scene.primitives.add` 的既有契约；
   - 导出 `unwrapImportViewer(viewer)`（还原真 `viewer`）与 `registerImportRollback(viewer, cleanup)`（提交前取消/异常时整批回滚，提交后 `transfer()` 放行）。
2. **`extrudedBuildingBatch.ts` 与 `vectorPrimitiveBatch.ts`**：
   - 入口立即 `const rawViewer = unwrapImportViewer(viewer)`，后续所有 `primitives`、`groundPrimitives`、`requestRender` 与 `acquireContinuous` 一律使用真 `rawViewer`；
   - 挂载完成返回前调用 `registerImportRollback(viewer, () => handle.dispose())` 保障提交前回滚无泄漏；
   - 缓存 `lastAppliedDoc` 跳过同文档同透明度的首帧冗余重建；`createExtrudedBuildingBatch` 挂载后补调 `requestRender()`。
3. **句柄同步与补帧**：
   - `vectorGroundStrategy.ts`、`useCesiumLayerAdapter.ts`（`commit` 回调）同步更新 `record.entity = batch.primitive`；
   - `dataSourceOps.ts::flyToDataSource` 优先读取 `record.buildingBatch?.primitive || record.vectorBatch?.primitive || record.entity`；
   - `useCesiumDataImport.ts::importItem` 在 `await owned.afterCommit();` 后显式补调 `viewer.scene?.requestRender?.()`。

## 四、验收标准

1. 经真实 `executeImport` + `createCesiumImportResources` + `context.commit()` 挂载 `buildingBatch` 后，依次执行 `fitToTerrain`、`applyPresentation`（分类设色）、`setExtrusionField`，`realViewer.scene.primitives` 始终存活 1 个未销毁 `batch.primitive`；提交前抛错取消时自动清理无泄漏。
2. 经同样生命周期挂载 `vectorBatch` 后，提交后的 `applyPresentation`、`setSelectedFeature` 高亮图元均存活于 `realViewer.scene.groundPrimitives`；异步租约绑定真 `realViewer`。
3. 相关 Vitest 套件、`vue-tsc --noEmit`、ESLint `--max-warnings=0` 与仓级 7 项门禁全部 exit 0。

## 五、验证结果

### Automated Verified
- **Vitest**（8 组回归套件）：`8 passed (8)`，`88 passed (88)`（3.21s），含 `buildingBatchInteractiveTerrainThematic.test.ts` 新增的两条真实 `executeImport + createCesiumImportResources + commit()` 生命周期回归用例（提交后 `fitToTerrain` / `applyPresentation` / `setExtrusionField` / 高亮图元全部存活、提交前失败自动回滚无泄漏、异步 `GroundPrimitive` 租约绑定真 `realViewer`），以及既有 `importPipeline.test.ts`（23/23）、`r2PipelineStateMachine.test.ts`（4/4）、`extrudedBuildingBatch.test.ts`、`vectorPrimitiveBatch.test.ts`、`buildingImportOpaque.test.ts`、`terrainGroundPlacement.test.ts`、`importTerrainFallback.test.ts`。
- **TypeScript**：`npm run typecheck` → `TYPECHECK_EXIT=0`。
- **ESLint**：全部 8 个修改的 `.ts` 与测试文件 `--max-warnings=0` → `ESLINT_EXIT=0`。
- **仓级 7 项门禁（全部 exit 0）**：
  - `CheckStructureTree.py --quiet`：文档条目 1102 / 磁盘文件 1102，漏登记 0，幽灵 0（`TREE=0`）；
  - `CheckDocumentation.py --quiet`：后端 210 / 210，TODO 48 漏索引 0（`DOC=0`）；
  - `CheckConfigRegistry.py -q`：`CFG=0`；
  - `CheckDomainDeps.py frontend/src`：TOTAL: 0（`DEPS=0`）；
  - `CheckVueParadigm.py frontend/src`：92 个通过（`VUE=0`）；
  - `CheckUiConventions.py`：z-index 0 · 原生 `<select>` 0 · 内联 `<svg>` 12 · 硬编码 hex 169/169（`UI=0`）；
  - `CheckArchGuardrails.py --quiet`：FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2（`ARCH=0`）。

### Needs Real-Device / Manual Verification
1. 进入 Cesium 后首次直接导入建筑 GeoJSON（含 ≥200 栋）、通用大点/线/面矢量，验证**第一次导入**即稳定出图、无需重复导入。
2. 连续切换真实地形（贴地 `fitToTerrain`）、TOC 分类样式与拉伸字段，确认图元不消失且双击/右键定位飞向当前有效 `primitive`。
3. 导入中途取消或触发错误，确认场景无残留图元。
