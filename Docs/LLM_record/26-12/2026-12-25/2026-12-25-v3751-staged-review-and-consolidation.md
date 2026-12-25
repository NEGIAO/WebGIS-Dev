# V3.7.51 暂存区 Code Review 定点修复与版本归并

- **日期与时间**：2026-12-25 18:00（Asia/Shanghai）
- **基线版本**：`V3.7.50`（`0e185b547`）→ 目标版本：**`V3.7.51`**
- **执行约束**：不执行任何 Git 写操作（不执行 `git add` / `git commit` / `git push` / `git reset`），保持暂存区既有 30 个文件原封不动；本轮修复、回归单测、文档与 `V3.7.51` 版本号同步落盘在工作区，供用户复核后统一提交（与 `V3.7.49` 同口径）。

---

## 一、任务目标与验收标准

1. 对暂存区 30 个文件（4 项功能/修复批次）开展静态与运行时代码审查，定位真实缺陷与资源/并发/跨引擎边界风险。
2. 定点修复审查确认的 4 组代码缺陷，不引入无关重构或扩面改动。
3. 补充对应回归单元测试覆盖本轮修复路径（RGBA 虚拟金字塔降采样、后端响应头回填与越域角点容错、`Uint8Array` 402 错误体解析）。
4. 同步根 `README.md` 三处（当前版本、版本演进表首行且保持恒定 3 行、页脚）、`Docs/Guide/CHANGELOG.md` 顶部条目及 `Docs/Guide/project-structure.md` 日志索引，统一归并为 **`V3.7.51`**。
5. 最终编辑后跑通前端 `typecheck` / `eslint` / `vitest` / `build` / 目录与着色器校验、后端 `check_app_import.py` / `pytest`、9/9 仓库门禁（含 `CheckBundleBudget.py` 与 `CheckVersionConsistency.py`）、`Scripts/tests` 与 HF Space 平台红线扫描，并将实测结果回填至本日志。

---

## 二、暂存区改动汇总（30 个文件，4 项功能/修复）

1. **非标准坐标系 GeoTIFF 前后端双模重投影与智能推荐（OL 2D + Cesium 3D）**
   - 过程日志：[`2026-12-25-raster-reproject-mode-choice.md`](2026-12-25-raster-reproject-mode-choice.md)
   - 核心内容：新增 `rasterReproject.ts` 与 `confirmNonNativeRasterCrs`；`GlobalLoading` 支持双模按钮与智能推荐；OL 2D 接入后端 `EPSG:3857` 重投影与前端 `ImageStatic` 安全路径；Cesium 3D 接入控制网 `warpCanvasTo4326` 并同步 `frontendWarpSpec` 供 `rasterNoData.ts` 重渲染保持配准；后端 `/api/geo/raster/reproject` 支持 `max_pixels` 与内部金字塔。
2. **OL 栅格虚拟金字塔全幅渲染修复与后端重投影加速/超时兜底**
   - 过程日志：[`2026-12-25-ol-raster-pyramid-and-reproject-resilience.md`](2026-12-25-ol-raster-pyramid-and-reproject-resilience.md)
   - 核心内容：新增 `geotiffOverviewSource.ts` 消除无金字塔小分块 GeoTIFF 在 OL 默认 `cacheSize=512` 下的全幅纹理淘汰死循环；后端增加 `include_overviews`、`zlevel=1` 与信号量排队超时 `503`；前端默认超时收敛至 `45s`、桌面推荐阈值放宽至 `25 MB`、增加上传/计算/下载阶段进度上报与移动端大文件回退拦截。
3. **修复 `arraybuffer` / 无类型 `Blob` 响应 JSON 错误体截断**
   - 过程日志：[`2026-12-25-fix-arraybuffer-blob-error-parsing.md`](2026-12-25-fix-arraybuffer-blob-error-parsing.md)
   - 核心内容：`blobError.ts` 直接支持 `ArrayBuffer`/`ArrayBuffer.isView` 与无类型 JSON `Blob`；`api/backend/client.ts` 保留 `content-type` 与完整结构化 `detail` 供 `402` 配额快照缓存复用；`formatBackendFallbackReason` 去除尾部标点避免 `"。，"` 连用。
4. **共享资源目录树文件夹默认折叠**
   - 过程日志：[`2026-12-25-shared-resource-folders-default-collapsed.md`](2026-12-25-shared-resource-folders-default-collapsed.md)
   - 核心内容：`SharedResourceTreeItem.ts` 初始化 `expanded = ref(false)`，仅在 `[id, type]` 变化或非文件夹时重置，同 `id` 刷新保留展开态；新增 4 项行为单测。

---

## 三、审查基线扫描结论

- **仓库一致性门禁**：审查前 8/9 通过（`CheckStructureTree`、`CheckDocumentation`、`CheckConfigRegistry`、`CheckDomainDeps`、`CheckVueParadigm`、`CheckUiConventions`、`CheckVersionConsistency`=`V3.7.50`、`CheckArchGuardrails`）；`CheckBundleBudget.py` 报告 `entry_closure_gzip_kb: 85.21 > 85.20 kB (+0.01)`、`home_view_gzip_kb: 205.33 < 205.34 kB (-0.01)`。
- **测试基线**：后端 `uv run pytest -q -p no:cacheprovider` → `683 passed, 4 warnings, 24 subtests passed`；前端 `npm run typecheck`、`npx eslint src --max-warnings=0`、`npx vitest run`（审查中途纳入 `SharedResourceTreeItem` 改动后 `173` 文件 / `1156` 用例）均通过。
- **HF Space 红线扫描**：零真阳性违规，仅已知误报（`maxRayDistance` / `maxRayDist`）。

---

## 四、本轮确认的 4 组缺陷与选定修复方案

1. **[P1 · OL] `rasterLayerFactory.ts` & `nonGeorefTiffLayer.ts` — URL 体积回填、移动端回退保护、二次下载与句柄/跨引擎字段闭环**
   - **根因**：① `sourceBytesHint` 在 URL/ShareData 场景下为 `undefined`，导致后端失败回退时移动端 `> 25 MB` 保护被绕过且回退前端 `ImageStatic` 时会再次 `fetch` 同一 URL；② `activeTiff` 仅在部分分支调用 `close()`，取消/异常及标准 `GeoTIFFSource` 销档路径存在句柄未回收风险；③ `createVirtualPyramidDataTileSource` 未传入 `alphaBandIndex`；④ 两处 `createNonGeorefTiffLayer` 调用与 `nonGeorefTiffLayer.ts` 未透传 `transferData`，且 `nonGeorefTiffLayer.ts` 内部 `tiff` 句柄未闭环关闭。
   - **方案**：`sourceBytesHint` 改为可更新变量，打开 `activeTiff` 后回填 `activeTiff?.source?.fileSize`，`fetch(activeUrl)` 后同步 `uploadFile.size`，回退判定采用 `uploadFile.size || sourceBytesHint || 0`，回退前端时复用 `activeBlob = uploadFile`（保留 `activeUrl`）；双方新增幂等 `closeActiveTiff` / `closeTiff` 并通过 `importContext?.defer` + `disposeResources` + `catch` 闭环回收；透传 `alphaBandIndex` 与 `transferData`。

2. **[P1 · OL] `geotiffOverviewSource.ts` — RGBA/LA 虚拟金字塔降采样透明黑边晕边与 Alpha 误判 NoData**
   - **根因**：`downsampleMipLevel` 未区分 alpha 波段，导致透明像元参与 RGB 均值引发黑边晕边，且 alpha 波段被误纳入 `allMatchNodata` 判断；越界/空白瓦片 `fillVal` 未将 alpha 通道置 `0`。
   - **方案**：`downsampleMipLevel` 新增可选第 6 参数 `alphaBandIndex: number | null = null`（1-based）；NoData 判定仅检查数据波段；`continuous` 模式对数据波段做 alpha 预乘加权均值并输出 `alphaWeightSum / validCount`，离散模式优先选首个 `alpha > 0` 有效像元；`CreateVirtualPyramidSourceParams` 新增 `alphaBandIndex?: number | null`，越界/空白瓦片与 `readRasters` 的 `fillValue` 对 alpha 通道填 `0`。

3. **[P1 · Cesium] `geotiffLoader.ts` & `rasterNoData.ts` — 取消错误码失真、移动端像素上限漂移与画布资源回收**
   - **根因**：① `geotiffLoader.ts` 中 `warped.aborted` 抛出普通 `Error`，导致 `normalizeImportError` 误判为 `UNKNOWN` 而非 `CANCELLED`；② `rasterNoData.ts` 未在非 `warpSpec` 场景传入 `getRasterPreviewLimits()`，移动端重渲染会放大至桌面默认上限；且 `warpCanvasTo4326` 前未先检查取消/销档、未防御性注册 `proj4` 定义、未在提前退出/异常路径释放未接管 `canvas` 缓冲。
   - **方案**：`geotiffLoader.ts` 抛出 `ImportPipelineError('CANCELLED', ...)`；`rasterNoData.ts` 回退 `getRasterPreviewLimits()`，在 `warpCanvasTo4326` 前执行 `isSuperseded()/isRemoved()/!isViewerAlive(viewer)` 与 `await ensureProjectionAvailable(warpSpec.sourceCrs)`，并在未接管退出/报错时清零 `canvas.width/height`。

4. **[P2 · 后端与前端公共层] `backend/api/crs.py`、`client.ts`、`rasterReproject.ts`**
   - **根因**：① `backend/api/crs.py` 使用 `asyncio.wait_for(_raster_warp_semaphore.acquire(), ...)` 在 Python 3.12 下存在子 Task 与同 tick `release()` 竞争导致信号量名额泄漏风险；② `client.ts` 对 `ArrayBuffer.isView` 未走二进制错误体解析分支，与 `blobError.ts` 能力不一致；③ `rasterReproject.ts` 成功返回未优先读取响应头 `x-source-crs`，`warpImageBufferTo4326` 未对单个越域角点 `forward`/`inverse` 抛错容错，`warpCanvasTo4326` 构造 `ImageData` 时整块复制 `warped.rgba` 增加峰值内存。
   - **方案**：`backend/api/crs.py` 改用 Python 3.12 原生 `async with asyncio.timeout(...)` 并捕获 `TimeoutError`；`client.ts` 支持 `ArrayBuffer.isView(rawData)`；`rasterReproject.ts` 优先解码 `x-source-crs`、包裹 `converter.forward`/`inverse` 为 `try/catch`、并用零拷贝 `Uint8ClampedArray(buffer, byteOffset, byteLength)` 构造 `ImageData`。

---

## 五、改动文件清单

### 代码与测试修复（本轮新增改动）
- `frontend/src/domains/ol/data-import/raster/rasterLayerFactory.ts`
- `frontend/src/domains/ol/data-import/raster/nonGeorefTiffLayer.ts`
- `frontend/src/domains/ol/data-import/raster/geotiffOverviewSource.ts`
- `frontend/src/domains/cesium/composables/dataImport/loaders/geotiffLoader.ts`
- `frontend/src/domains/cesium/composables/dataImport/rasterNoData.ts`
- `backend/api/crs.py`
- `frontend/src/api/backend/client.ts`
- `frontend/src/domains/common/data-import/crs/rasterReproject.ts`
- `frontend/tests/ol/geotiffOverviewSource.test.ts`（+1 用例）
- `frontend/tests/crs/rasterReprojectMode.test.ts`（+1 用例）
- `frontend/tests/auth/blobErrorParsing.test.ts`（+1 用例）

### 文档、基线与版本同步
- `README.md`（三处同步为 `V3.7.51`，版本表保持 3 行：`V3.7.51` / `V3.7.50` / `V3.7.49`）
- `Docs/Guide/CHANGELOG.md`（新增 `V3.7.51` 顶部条目）
- `Docs/Guide/project-structure.md`（登记本日志，`2026-12-25/` 共 `15 篇`）
- `Scripts/bundle-budget-baseline.json`（按本轮正当小幅增量更新并复检 `PASS`）
- `Docs/LLM_record/26-12/2026-12-25/2026-12-25-v3751-staged-review-and-consolidation.md`（本日志）

---

## 六、实测验证结果

### Automated Verified
- **仓库一致性门禁（9/9 通过）**：
  - `python Scripts/CheckStructureTree.py --quiet` → `文档条目 1032(968 唯一) · 磁盘文件 1032(968 唯一) · 漏登记 0 · 幽灵条目 0 · 同名计数漂移 0`
  - `python Scripts/CheckDocumentation.py --quiet` → `文档 193 · 磁盘 193 · 漏登记 0 · 幽灵条目 0`、`顶层方案 46 · 漏索引 0`
  - `python Scripts/CheckConfigRegistry.py -q` → `配置登记门禁全部通过`
  - `python Scripts/CheckDomainDeps.py frontend/src` → `common->ol: 0 · common->cesium: 0 · cesium->ol: 0 · ol->cesium: 0 · TOTAL: 0`
  - `python Scripts/CheckVueParadigm.py frontend/src` → `范式化组件：89 个 · 全部通过`
  - `python Scripts/CheckUiConventions.py` → `z-index 0/0 · 原生 <select> 0/0 · 内联 <svg> 12/12 · 硬编码十六进制色值 172/172`
  - `python Scripts/CheckVersionConsistency.py` → `OK V3.7.51 · README 三处 + CHANGELOG 一致，版本表 3 行`
  - `python Scripts/CheckArchGuardrails.py --quiet` → `FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`
  - `python Scripts/CheckBundleBudget.py` → 更新基线后复检 `PASS`（`cesium_container_gzip_kb` `185.96 → 186.02 kB`, `+0.06` 源自 `ImportPipelineError`/`getRasterPreviewLimits`/`ensureProjectionAvailable` 与画布回收；`entry_closure_gzip_kb` `85.20 → 85.21 kB`, `+0.01`；`entry_js_gzip_kb` `23.77 → 23.78 kB`, `+0.01` 源自 `V3.7.51` 版本字串与既有 `+0.01` 漂移；`home_view_gzip_kb` `205.34 kB`；`landing_view_gzip_kb` `13.77 kB`；入口闭包仍为 `13 chunks`）
- **门禁脚本单测**：`python -m unittest discover -s Scripts/tests -v` → `Ran 17 tests in 3.130s — OK`
- **后端校验**：
  - `uv run python scripts/check_app_import.py` → `[OK] import app 通过（桩三方：无）`、`[OK] 路由断言通过（共 141 条，无 /proxy/* 与 /tiles/* 瓦片中转）`
  - `uv run pytest -q -p no:cacheprovider` → `683 passed, 4 warnings, 24 subtests passed in 8.85s`
- **前端校验**：
  - `npm run typecheck`（`vue-tsc --noEmit`）→ 退出码 `0`
  - `npx eslint src --max-warnings=0` → 退出码 `0`
  - `npx vitest run --reporter=dot` → `Test Files 173 passed (173) / Tests 1159 passed (1159)`（`11.14s`；注：首轮运行中新增 `rasterReprojectMode.test.ts` 用例因 `outWidth=16` 下首像元 `(110.03125, 30.96875)` 未落入原抛出区间 `lon<110.02 && lat>30.98`，修正断言阈值至 `lon<110.05 && lat>30.95` 后全量重跑通过）
  - `npm run build` → `built in 9.26s`，退出码 `0`
  - `npm run check:basemap-catalog` → `OK 294 presets, 20 AMAP + 30 Google combos, 28 recommended`
  - `npm run check:layer-definitions` → `OK 309 definitions, orders 1..309, stacks resolve`
  - `npm run shaders:check` → `校验通过:5 个 shader 的 bundle 与 public 镜像均一致`
- **HF Space 平台红线扫描**：`backend/`（排除 `.venv`）、`deploy/`、`frontend/src/`、`.github/` 共命中 `38` 处已知误报（`maxRayDistance`/`maxRayDist`），`NON_MAXRAY_HITS=0`（`REDLINE-CLEAN`）；`deploy/.env` 存在且零违规命中。
- **Git 状态说明**：本任务未执行任何 Git 写操作；执行期间检测到工作区已有外部进程暂存了 33 个文件（`Scripts/bundle-budget-baseline.json` 与 `frontend/tests/crs/rasterReprojectMode.test.ts` 含工作区未暂存增量 `MM`/`AM`），请在提交前核对并一并暂存提交。

### Needs Real-Device / Manual Verification
- **OL 2D 虚拟金字塔与透明边缘**：导入无金字塔小分块灰度/锁眼影像（如 `锁眼卫星_邓州_1971_11_19.tif`）与带 alpha 的 RGBA/LA GeoTIFF，从全幅缩放至原生分辨率，确认全幅即完整显示、无纹理淘汰闪烁、透明边缘无黑边晕边且放大窗口清晰。
- **URL/ShareData 后端重投影与回退**：移动端从共享资源加载 `> 25 MB` 非原生 CRS GeoTIFF 并触发后端失败/超时，确认正确命中移动端 `> 25 MB` 保护且小图回退前端时不再二次 `fetch` 同一 URL；确认 `2D → 3D` 互导在 `ImageStatic`/非地理参考路径下携带源数据正常导入。
- **Cesium 3D 双模重投影与 NoData/色带重渲染**：验证取消后端重投影提示为取消态而非未知错误；移动端与桌面端选择「前端在线解析」导入投影 CRS GeoTIFF 后切换 NoData / 色带，确认与 `record.rectangle` 保持配准且不放大至桌面默认像素上限。
- **402 错误解析与 HF Space 实测**：在线触发 `402 QUOTA_EXCEEDED` 时确认提示为干净文案（无截断 JSON 及 `"。，"`）且额度缓存正常更新；在线对比 HF Space `include_overviews=false` + `zlevel=1` 响应耗时与体积。
- **共享资源目录树**：浏览器首次打开 TOC「共享资源」及点击刷新后，确认文件夹默认折叠（含嵌套子文件夹）、点击可展开/收起。
