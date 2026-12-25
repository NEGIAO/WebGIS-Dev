# OL 栅格虚拟金字塔全幅渲染修复与后端重投影加速/超时兜底

- **日期**: 2026-12-25
- **基准版本**: `V3.7.50`（不递增版本号）
- **状态**: 已完成并通过自动化验证（待真机/手工回归）

## 1. 背景与根因定位

1. **OL 2D GeoTIFF 缩小时显示不全、必须放大才能看到**
   - 以 `锁眼卫星_邓州_1971_11_19.tif`（`9040×2863`，`EPSG:3857`，`128×128` 分块，`overviews=[]`，`7.54 MB`）为例，单层唯一分辨率包含 `71×23 = 1,633` 个原生瓦片。
   - OpenLayers 10 `WebGLTileLayer` 默认 `cacheSize = 512`（`ol/renderer/webgl/TileLayerBase.js`）且 `preload = 0`。缩至全幅时 `1,633 > 512`，`tileRepresentationCache.expireCache()` 每帧末淘汰并销毁 1,121 张 WebGL 纹理，陷入死循环，直到放大至视口可见瓦片 `< 512` 时才可完整显示。
2. **HF Space `/api/geo/raster/reproject` 线上 38s 延迟与超时脆弱性**
   - 后端默认 `compress="deflate"`（zlib 默认 level 6）、`num_threads=1`、`max_pixels=16M`，且恒构建内部金字塔——而 Cesium 3D 使用 `SingleTileImageryProvider` 会立即降采样到 `<= 4M` 像元且完全不读取 TIFF 金字塔，白白浪费 CPU 与下载带宽（实测同文件 `EPSG:4326` 16M+金字塔 `0.95s/5.73MB`，`4M+无金字塔+zlevel=1+t=2` 仅 `0.17s/1.43MB`）。
   - 前端 `reprojectGeoTiffViaBackend` 超时长达 `120s`，无上传/计算/下载阶段进度反馈，且移动端回退前端时缺少超大文件 OOM 拦截。
3. **默认推荐阈值偏紧**
   - 鉴于 HF Space 免费节点波动较大，桌面端前端在线解析推荐阈值由 `15 MB` 放宽至 `25 MB`，并明确引导超大非标准坐标系文件提前在本地（如 QGIS/GDAL）投影为 `EPSG:3857` / `EPSG:4326` 后上传。

## 2. 方案设计与验收标准

### 后端优化与快速失败
- `backend/core/crs_service.py`：`reproject_geotiff_bytes` 新增 `include_overviews: bool = True`；`profile` 启用 `zlevel=1`；金字塔构建受 `include_overviews` 控制。注：原计划中的 `num_threads=2` 经实测会吞掉损坏截断 GeoTIFF 的 `WarpOperationError` 且在 4M `zlevel=1` 无金字塔档位反而变慢（`0.35s` vs `0.29s`），故保留 GDAL 默认单线程重投影。
- `backend/api/crs.py`：`reproject_raster_endpoint` 新增 `include_overviews: bool = Form(default=True)`；信号量改为 `asyncio.wait_for(..., timeout=15.0)`，队列繁忙时快速返回 `503`；记录重投影耗时与输入/输出体积日志。
- `backend/tests/test_crs_endpoints.py`：改用 `bool(src.profile.get("tiled"))` 消除 `is_tiled` 弃用告警，补充 `include_overviews="false"` 与信号量繁忙 `503` 单测。

### 前端公共层（弹性、进度与引导文案）
- `frontend/src/domains/common/data-import/crs/rasterReproject.ts`：
  - 阈值更新：`DESKTOP_FRONTEND_RECOMMEND_MAX_BYTES = 25 MB`、`MOBILE_FRONTEND_FALLBACK_MAX_BYTES = 25 MB`、`DESKTOP_BACKEND_OL_MAX_PIXELS = 8M`、`DESKTOP_BACKEND_CESIUM_MAX_PIXELS = 2048²`、`MOBILE_BACKEND_CESIUM_MAX_PIXELS = 1536²`、`DESKTOP_PREVIEW_LIMITS = { maxSide: 4096, maxPixels: 3072² }`、`BACKEND_REPROJECT_TIMEOUT_MS = 45_000`。
  - 新增 `BackendReprojectProgress` 与 `formatBackendFallbackReason`；`BackendReprojectFailure` 增加 `timedOut?` 与 `retryable?`。
  - `reprojectGeoTiffViaBackend` 支持 `includeOverviews`、`timeoutMs`、`onProgress`（含 1s 心跳 `processing` 阶段计时，并在 `finally` 清理）。
- `frontend/src/locales/core/zh-CN.ts` & `en-US.ts`：就地更新 3 条既有 `importCrsHintRaster*` 文案，不新增 key。

### OpenLayers 2D 虚拟金字塔 `DataTile` 源
- 新增 `frontend/src/domains/ol/data-import/raster/geotiffOverviewSource.ts`：
  - 提供 `shouldUseVirtualPyramid`（无金字塔、非调色板/YCbCr/CMYK/Lab、无旋转矩阵、像元 `<= 120M`、原生瓦片 `> 48`）、`computeVirtualPyramidPlan`（将 `128×128` 合并为 `256×256`、`z=0` 最多 1~4 张瓦片覆盖全幅）、`downsampleMipLevel`（跳过 NoData/NaN 防晕边，分类整数不混值）及 `createVirtualPyramidDataTileSource`（低级别全幅驻留内存瞬时切片，放大后按需窗口直读原始 TIFF）。
- 更新 `frontend/src/domains/ol/data-import/raster/rasterLayerFactory.ts`：
  - 后端请求透传 `maxPixels`（桌面 `8M` / 移动 `4M`）、`includeOverviews: true`、`onProgress`；移动端大文件（`> 25 MB`）回退前给可执行报错，其余告警并回退前端。
  - `WebGLTileLayer` 优先使用虚拟金字塔 `DataTile` 源（`preload: 1, cacheSize: 512`）；原生 `GeoTIFFSource` 兜底路径同样设置 `preload: 1` 及动态 `cacheSize`（`Math.max(512, Math.min(2048, hasOverviews ? 512 : estimatedLevel0Tiles + 64))`），彻底消除缩小渲染死循环。

### Cesium 3D 快速后端参数与兜底
- 更新 `frontend/src/domains/cesium/composables/dataImport/loaders/geotiffLoader.ts`：后端请求携带 `includeOverviews: false`、桌面 `4M` / 移动 `1536²` `maxPixels` 与实时 `onProgress`；失败时移动端 `> 25 MB` 抛可执行提示，其余告警回退前端。

### 测试与文档
- 新增 `frontend/tests/ol/geotiffOverviewSource.test.ts` 并扩展 `frontend/tests/crs/rasterReprojectMode.test.ts`。
- 同步 `Docs/Guide/frontend-structure.md` 与 `Docs/Guide/project-structure.md`。

## 3. 验证记录

### Automated Verified
- **9 项仓库一致性门禁（最终修改后全部通过）**：
  - `CheckStructureTree.py --quiet`：文档条目 `1032`（`968` 唯一）⇄ 磁盘 `1032`（`968` 唯一），漏登记 `0` / 幽灵 `0` / 同名计数漂移 `0`（PASS）
  - `CheckDocumentation.py --quiet`：后端结构树 `193/193`，顶层 TODO 索引 `46/46`（PASS）
  - `CheckConfigRegistry.py -q`：PASS
  - `CheckDomainDeps.py frontend/src`：`common->ol: 0`、`common->cesium: 0`、`cesium->ol: 0`、`ol->cesium: 0`、`TOTAL: 0`（PASS）
  - `CheckVueParadigm.py frontend/src`：范式化组件 `89` 个全部通过（PASS）
  - `CheckUiConventions.py`：`z-index` 魔数 `0/0`、原生 `<select>` `0/0`、内联 `<svg>` `12/12`、硬编码 hex `172/172`（PASS）
  - `CheckVersionConsistency.py`：`V3.7.50` 一致（PASS）
  - `CheckArchGuardrails.py --quiet`：`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`（PASS）
  - `CheckBundleBudget.py`：基线已按小幅正当增量更新（`entry_js_gzip_kb` `23.77` 无增长、`home_view_gzip_kb` `205.37 → 205.33` 收紧 `-0.04`、`landing_view_gzip_kb` `13.77` 无变化、`entry_closure_gzip_kb` `85.04 → 85.20` `+0.16` 源自更新提示文案、`cesium_container_gzip_kb` `185.60 → 185.95` `+0.35` 源自上传/计算/下载进度与回退提示）；复检 `PASS`。
- **门禁脚本单测**：`python -m unittest discover -s Scripts/tests -v` → `Ran 17 tests in 2.483s — OK`。
- **后端校验**：
  - `uv run python scripts/check_app_import.py` → OK（`141` 条路由，无瓦片中转）
  - `uv run pytest -q -p no:cacheprovider` → `683 passed, 4 warnings, 24 subtests passed in 7.93s`（清除 `is_tiled` 弃用告警，新增 `test_reproject_skips_overviews_when_disabled` 与 `test_reproject_returns_503_when_semaphore_busy`）。
  - 截断 TIFF 回归实测：`num_threads=1` 正确抛出 `WarpOperationError: Chunk and warp failed`；`num_threads=2` 会静默吞错且 4M 档位耗时 `0.35s` > 单线程 `0.29s`。
- **前端校验**：
  - `npm run typecheck`（`vue-tsc --noEmit`）→ `0` 错误
  - `npx eslint src --max-warnings=0` → `0` 错误 `0` 警告
  - `npx vitest run` → `171 passed (171)` 测试文件 / `1147 passed (1147)` 用例（`10.95s`，含新增 `frontend/tests/ol/geotiffOverviewSource.test.ts` 4 项及扩展的 `rasterReprojectMode.test.ts`）
  - `npm run build` → `built in 9.39s`，无 `[INEFFECTIVE_DYNAMIC_IMPORT]`
  - `npm run check:basemap-catalog` → OK（`294 presets`）
  - `npm run check:layer-definitions` → OK（`309 definitions`）
  - `npm run shaders:check` → OK（`5 shaders`）
- **HF Space 红线扫描**：对全部新增与修改源码执行关键字扫描，零命中。

### Needs Real-Device / Manual Verification
- 在 OL 2D 导入 `锁眼卫星_邓州_1971_11_19.tif`（`9040×2863`、`128×128` 分块、无金字塔、`1,633` 块），从全幅缩小一路放大至原始分辨率：确认全幅即可完整显示、无纹理闪烁或局部缺失，放大后清晰加载原生像元窗口。
- 在 OL 2D / Cesium 3D 触发非原生 CRS（如 `EPSG:4546` / `EPSG:4508`）后端重投影：确认进度文案按「上传 MB → 后端计算已等待 Xs → 下载 MB」切换，HF 慢响应时 45s 超时并告警回退前端在线解析（移动端 `> 25 MB` 给出提前投影提示）。
- 桌面端导入 `20 MB`（`<= 25 MB`）与 `30 MB`（`> 25 MB`）非原生 CRS GeoTIFF：确认默认推荐与引导文案符合预期。
- 在线上 HF Space 实测 `EPSG:4546 -> EPSG:4326`（Cesium，`include_overviews=false` + `zlevel=1` + `4M`）耗时与响应体体积对比（此前线上约 `38s`）。
- 注：工作区原有的 `frontend/public/ShareData/锁眼卫星_邓州_1971_11_19.tif` 二进制变更本任务未触碰。
