# 2026-12-28 三维矢量数据量预检、防卡死拉伸保护与实时进度条优化

## 背景与根因

用户反馈三维导入 `邓州市.geojson` 时出现两类问题：
1. **缺少内部数据量预检与渲染/拉伸保护**：`largeFileConfirm.ts` 仅按文件字节大小（50 MB / 200 MB）提醒；对高度压缩或紧凑格式的小体积 GeoJSON / SHP，内部可能包含数万个面要素或数十万顶点，直接进入 `Cesium.GeoJsonDataSource.load` 并自动进行 `RELATIVE_TO_GROUND` 高度拉伸，极易导致标签页卡死甚至 WebGL/Cesium 崩溃。
2. **导入进度条静止为空槽（截图复现）**：
   - `GlobalLoading.vue` 对 `<progress>` 自定义了 `::-webkit-progress-bar` / `::-webkit-progress-value`，而在 `parsing` / `validating` / `preparing` 阶段 `loaded`/`total` 为空，`importProgressPercent` 返回 `undefined`，Chromium 在覆盖伪元素后会禁用原生 indeterminate 动画，使进度条显示成一条静止空槽。
   - `pipeline/service.ts` 的 `yieldToMain()` 不会 flush 待发送的 80ms 节流进度更新，导致紧随其后的同步重活阻塞了最新文案和进度值的首帧绘制。
   - `geojsonLoader.ts` / `shpLoader.ts` 在解析、预检、投影、实体创建与拉伸各环节缺少分阶段进度报告与主线程让帧。

## 设计方案

### 1. 新增三维矢量数据量预检模块 `frontend/src/domains/cesium/composables/dataImport/vectorPreflight.ts`
- `inspectGeoJsonStats(data)`：单次 O(N) 扫描统计 `featureCount`、`polygonCount`、`lineCount`、`pointCount`、`vertexCount`（安全兼容畸形坐标、单 `Feature` 与 `FeatureCollection`）。
- 三维阈值分级（针对 Cesium `GeoJsonDataSource` 实体管线）：
  - **自动拉伸安全阈值**：`CESIUM_VECTOR_MAX_AUTO_EXTRUDE_POLYGONS = 3_000`、`CESIUM_VECTOR_MAX_AUTO_EXTRUDE_VERTICES = 120_000`；超出时跳过自动拉伸（保持贴地面），并给出明确 warning 提示。
  - **风险确认阈值**：`CESIUM_VECTOR_WARN_FEATURES = 8_000`、`CESIUM_VECTOR_WARN_VERTICES = 200_000`；在 `validating` 阶段复用既有 `large-file-confirm` 遮罩卡片展示要素数与顶点数，由用户选择继续或取消。
  - **硬拒绝阈值**：`CESIUM_VECTOR_HARD_MAX_FEATURES = 50_000`、`CESIUM_VECTOR_HARD_MAX_VERTICES = 1_000_000`；在调用 `Cesium.GeoJsonDataSource.load` 之前直接抛出 `ImportPipelineError('DATA_TOO_LARGE', ...)`，避免标签页卡死崩溃，并提示抽稀、拆分或改用 3D Tiles。
- `confirmAndPreflightCesiumVector(context, input)`：执行硬拒绝 → 遮罩风险确认 → 计算 `allowAutoExtrude`。

### 2. 拉伸安全防护（`vectorExtrusion.ts` & `useCesiumLayerAdapter.ts`）
- 增加 `MAX_INTERACTIVE_EXTRUDE_POLYGONS = 10_000`、`MAX_INTERACTIVE_EXTRUDE_VERTICES = 300_000` 保护；右键菜单手动开启拉伸若超过上限则拒绝拉伸并提示风险。
- 在 `geojsonLoader.ts` 自动拉伸环节传入预检结果 `allowAutoExtrude`，超阈值时不拉伸并输出警告。

### 3. 实时进度条与管线 flush 优化
- `GlobalLoading.vue`：
  - 使用自定义 `.import-progress-bar`（`role="progressbar"` + `aria-valuenow/min/max`）替代会被 Chromium 禁用动画的 `<progress>` 伪元素；
  - 确定态（`percent !== undefined`）平滑宽度过渡 + 轻微流光（`import-sheen`）；非字节单位时补充展示百分比；
  - 不确定态（`percent === undefined`）使用 GPU `transform` 扫光动画（`import-indeterminate`），并兼容 `prefers-reduced-motion: reduce`。
  - 在 `large-file-confirm` 卡片元信息中支持展示 `detail`（如「要素 25,000 个 · 顶点 450,000 个」）。
- `largeFileConfirm.ts`：`LargeFileConfirmInfo` 增加可选 `detail`、`featureCount`、`vertexCount` 字段。
- `pipeline/service.ts`：`yieldToMain()` 在让帧前若存在待发 `progressNotification` 立即 `update(false)` flush，确保最新阶段与进度条在重操作前真正绘制到屏幕。
- `geojsonLoader.ts` / `shpLoader.ts`：
  - 优化流程为 `parsing`（带字节进度）→ `validating`（内部规模预检 + CRS 检查/重投影）→ `preparing`（创建实体 / 叠放 / 拉伸，每阶段上报进度并 `yieldToMain()`）→ `committing`。

## 验收标准

1. 超出硬限的 GeoJSON / SHP 在进入 `GeoJsonDataSource.load` 前被 `DATA_TOO_LARGE` 提前拒绝；超出警告阈值的暂停在遮罩确认卡片并展示要素数/顶点数。
2. 超出自动拉伸阈值的面数据不再自动拔高并提示用户；手动右键拉伸超过互动上限时拒绝执行并提示。
3. 导入进度条在确定态与不确定态均实时可见、动画流畅，`yieldToMain()` 前的进度更新能立即 flush 到 UI。
4. 相关单测、`typecheck`、`eslint` 及架构/结构树门禁全部通过。

## 验证结果

### Automated Verified
- `python Scripts/CheckStructureTree.py --quiet`: 通过（1090 条目，漏登记 0，幽灵条目 0）
- `python Scripts/CheckDomainDeps.py frontend/src`: 通过（TOTAL: 0）
- `python Scripts/CheckVueParadigm.py frontend/src`: 通过（92 个范式化组件全部通过）
- `python Scripts/CheckUiConventions.py`: 通过（全部指标持平基线）
- `python Scripts/CheckArchGuardrails.py --quiet`: 通过（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）
- `cd frontend && npm run typecheck`: 通过（退出码 0）
- `cd frontend && npx eslint`（变更文件）: 通过（退出码 0，0 warnings）
- `cd frontend && npx vitest run`（6 组测试套件）: `6 passed / 51 passed`
  - `tests/cesium/vectorPreflight.test.ts` (6 tests)
  - `tests/cesium/buildingImportOpaque.test.ts` (6 tests)
  - `tests/cesium/importPipeline.test.ts` (23 tests)
  - `tests/data-import/largeFileConfirm.test.ts` (7 tests)
  - `tests/data-import/importActivity.test.ts` (6 tests)
  - `tests/ol/largeFileConfirmDispatch.test.ts` (3 tests)

### Needs Real-Device / Manual Verification
- 实测导入 `邓州市.geojson`（及其他大规模 GeoJSON / SHP）：确认导入遮罩进度条在解析/预检/创建实体/贴地拉伸各阶段实时移动且不再显示空暗绿条。
- 实测小体积但高密度要素/顶点的 GeoJSON / SHP：超过警告/高危阈值时弹出含要素数/顶点数及风险说明的遮罩确认卡（可选择继续导入或取消）；超过自动拉伸阈值时默认保持贴地并提示可在右键菜单手动开启。
- 在三维大面图层右键切换拉伸字段，确认超过阈值时弹出风险确认框，点击「继续拉伸」可正常执行拉伸，点击「取消」则不修改图层。

## 后续调整（2026-12-28）
- 移除写死禁止逻辑（导入 `DATA_TOO_LARGE` 硬拒绝与右键拉伸直接 `return false`），统一改为明确提示卡顿/崩溃风险后由用户选择是否继续：
  - `vectorPreflight.ts`：超 `50,000` 要素 / `1,000,000` 顶点时改为 `severity: 'critical'` 遮罩确认卡；自动拉伸超限提示改为引导用户可在右键菜单「拉伸字段」中确认后手动开启。
  - `vectorExtrusion.ts` / `useCesiumLayerAdapter.ts` / `cesiumLayerTypes.ts` / `cesiumLayers.ts` / `cesiumTocActions.ts`：右键手动拉伸超阈值时调用 `@common/ui/confirm` 弹窗询问用户，「继续拉伸」即放行执行。
- 复检：`eslint`（变更文件）0 errors / 0 warnings、`vitest`（`vectorPreflight.test.ts` + `buildingImportOpaque.test.ts`）12/12 通过、`npm run typecheck` 通过。
