# 非标准坐标系 GeoTIFF 前端/后端双模重投影与智能推荐（OL 2D + Cesium 3D）

- **日期**: 2026-12-25
- **基准版本**: `V3.7.50`（不递增版本号）
- **状态**: 已完成并通过自动化验证（待真机/手工回归）

## 1. 背景与移动端崩溃根因

用户反馈在移动端导入非标准坐标系 GeoTIFF（例如 `frontend/public/ShareData/锁眼卫星_邓州_1971_11_19.tif`：`7599×2333`、1 波段 `uint8`、`EPSG:4508`、`128×128` 分块、`overviews=[]`、`nodata=255.0`、`5.95 MB`）到 2D TOC 时出现浏览器崩溃。

排查根因：
1. **OL 2D 未接入后端重投影，直接触发 `glreproj.js` WebGL1 实时重投影**：`rasterLayerFactory.ts` 将非 `EPSG:3857` GeoTIFF 直接传给 `GeoTIFFSource({ normalize: false })`。
2. **`normalize: false` + 无金字塔导致巨量瞬时内存峰值**：`normalize: false` 强制输出 `Float32Array`（RGBA 每像素 16 B），即便源数据为 `uint8`；在无金字塔且 `128×128` 小分块（1,140 个瓦片）条件下，`ol/reproj/glreproj.js` 对每个视口瓦片分配巨型 `stitchTexture`（8k+ GPU 上单瓦片可达 ~283 MB），多个并发可见瓦片叠加导致 1–2 GB 内存飙升并触发移动端标签页 OOM。
3. **OL 10 `glreproj.js` / `DataTile.js` 显存泄漏**：`releaseGLCanvas` 仅将 canvas 缩至 `1×1` 并回收到池中，未调用 `gl.deleteTexture` / `gl.deleteFramebuffer`。
4. **WebGL1 `gl.FLOAT` FBO 缺少完整性校验**：部分移动端 WebGL1 驱动对浮点 FBO 支持不完整，易出现黑屏/崩溃。

同时核对 3D Cesium 侧现状：
- `geotiffLoader.ts` 已接入 `/api/geo/raster/reproject` 后端重投影（目标 `EPSG:4326`），但在未选择或回退前端时仅重投影 bbox 而不对栅格像元本身做前端重采样（`warp`），会导致非地理投影（如 Gauss-Kruger / UTM）产生几何偏移。

## 2. 目标与验收标准

- 将非原生坐标系 GeoTIFF 的重投影选择权交给用户：提供 **前端浏览器在线解析**（`'frontend'`）与 **后端重投影**（`'backend'`）双模式，并保留取消操作。
- **智能默认推荐**：
  - 移动端（`matchMedia('(pointer: coarse)') && innerWidth <= 820` 或移动端/微信 UA）→ 默认推荐 `'backend'`（理由 `'mobile'`）。
  - 桌面端且文件大小 `> 15 MB` → 默认推荐 `'backend'`（理由 `'large-file'`）。
  - 桌面端且文件大小 `<= 15 MB` → 默认推荐 `'frontend'`（理由 `'desktop-small'`）。
- **双引擎全接入**：
  - OpenLayers 2D：支持 `'backend'`（重投影至 `EPSG:3857`，后端构建金字塔与分块）与 `'frontend'`（移动端或“无金字塔且像素 > 2M”自动走 `ImageLayer + ImageStatic` 安全路径避开 `glreproj.js`，保留小图/带金字塔大图原路径）；后端失败时告警并回退 `'frontend'`。
  - Cesium 3D：支持 `'backend'`（重投影至 `EPSG:4326`）与 `'frontend'`（非地理投影在前端通过控制网逆投影双线性重采样 `warpCanvasTo4326`，并同步保存 `frontendWarpSpec` 供 `rasterNoData.ts` 调整色带/NoData 时保持配准）；后端失败时告警并回退 `'frontend'`。
- **矢量兼容性**：保持 `confirmNonNativeCrs` 原有签名和行为 100% 不变，栅格新增 `confirmNonNativeRasterCrs`。
- **包体与边界约束**：
  - `GlobalLoading.ts` / `GlobalLoading.vue` 位于入口 chunk，仅允许 `import type` 引用 `crsConfirm.ts` 及从 `@lucide/vue` 引入 `Monitor`/`Server`，禁止引入运行时 `crsConfirm`/`rasterReproject`/`proj4`/`backendAPI`。
  - 遵循 `domains/common` / `domains/ol` / `domains/cesium` 隔离约束，不新增 6 位硬编码 hex 色值，不新增超长文件或循环依赖。
- **后端安全与健壮性**：
  - `/api/geo/raster/reproject` 增加可选 `max_pixels` 表单参数（服务端钳制在 `[65_536, MAX_RASTER_OUTPUT_PIXELS]`）。
  - 输出栅格 `max(width, height) >= 512` 时构建内部金字塔（调色板或非 float/非 uint8 使用 `nearest`，其余使用 `average`），异常仅记 debug 日志不中断主流程。

## 3. 设计与影响范围

### 后端
- `backend/core/crs_service.py`: `reproject_geotiff_bytes` 新增 `max_pixels: Optional[int] = None` 与金字塔构建逻辑。
- `backend/api/crs.py`: `reproject_raster_endpoint` 新增可选表单字段 `max_pixels` 并透传。
- `backend/tests/test_crs_endpoints.py`: 补充金字塔与 `max_pixels` 上下界钳制单测。

### 前端公共层
- `frontend/src/domains/common/data-import/crs/rasterReproject.ts`（新增）：模式/理由类型、阈值常量、`isMobileLikeDevice`、`getRasterPreviewLimits`、`recommendRasterReprojectMode`、迁移并增强 `reprojectGeoTiffViaBackend`、纯函数 `warpImageBufferTo4326` 及 DOM 封装 `warpCanvasTo4326`。
- `frontend/src/domains/common/data-import/rasterPreview.ts`: `rasterPreviewSize` 增加可选 `limits`。
- `frontend/src/domains/common/data-import/crs/crsConfirm.ts`: `CrsConfirmInfo` 增加可选 `reprojectChoice`，新增 `confirmNonNativeRasterCrs`，保持 `confirmNonNativeCrs` 不变。
- `frontend/src/locales/core/zh-CN.ts` & `en-US.ts`: 对称新增 6 个双模重投影提示文案键。
- `frontend/src/domains/common/shell/GlobalLoading.ts` & `GlobalLoading.vue`: 支持双模按钮渲染（推荐项前置 `.primary` + 推荐徽章）、取消按钮、移动端 `>=40px` 触控高度与窄屏换行。

### 前端 2D OpenLayers
- `frontend/src/domains/ol/data-import/raster/nonGeorefTiffLayer.ts`: 支持 `maxPreviewSide`/`maxPreviewPixels`、`transferFile`/`transferUrl`、`datumWarning`。
- `frontend/src/domains/ol/data-import/raster/rasterLayerFactory.ts`: 接入 `confirmNonNativeRasterCrs`、后端 `EPSG:3857` 重投影及回退、前端安全 `ImageStatic` 绕过 `glreproj.js`、资源释放（`activeTiff?.close?.()`）。

### 前端 3D Cesium
- `frontend/src/domains/cesium/composables/dataImport/geoTiffUtils.ts`: 复用并 re-export `rasterReproject.ts` 的 `reprojectGeoTiffViaBackend` 与类型；`renderGeoTiffToCanvas` 新增可选 `previewLimits`。
- `frontend/src/domains/cesium/composables/dataImport/loaders/geotiffLoader.ts`: 接入 `confirmNonNativeRasterCrs`、后端 `maxPixels`、前端 `warpCanvasTo4326`、`frontendWarpSpec` 记录与 toast 模式提示。
- `frontend/src/domains/cesium/composables/dataImport/rasterNoData.ts`: 存在 `frontendWarpSpec` 时重渲染后先执行 `warpCanvasTo4326` 再转 Blob。

### 测试与文档
- `frontend/tests/crs/rasterReprojectMode.test.ts`（新增）：覆盖推荐规则、`confirmNonNativeRasterCrs`、`warpImageBufferTo4326`（真实 `proj4` 验证 `EPSG:4508`/`EPSG:32650`、中心像元、旋转角点透明与 `NaN`）、`reprojectGeoTiffViaBackend` 的 `max_pixels` 表单字段。
- `Docs/Guide/frontend-structure.md`: 注册 `rasterReproject.ts`。
- `Docs/Guide/project-structure.md`: 注册本日志并更新 `2026-12-25/` 计数。

## 4. 验证记录

### Automated Verified
- **9 项仓库一致性门禁（最终修改后全部通过）**：
  - `CheckStructureTree.py --quiet`：文档条目 `1031`（`967` 唯一）⇄ 磁盘 `1031`（`967` 唯一），漏登记 `0` / 幽灵 `0` / 同名计数漂移 `0`（PASS）
  - `CheckDocumentation.py --quiet`：后端结构树 `193/193`，顶层 TODO 索引 `46/46`（PASS）
  - `CheckConfigRegistry.py -q`：PASS
  - `CheckDomainDeps.py frontend/src`：`common->ol: 0`、`common->cesium: 0`、`cesium->ol: 0`、`ol->cesium: 0`、`TOTAL: 0`（PASS）
  - `CheckVueParadigm.py frontend/src`：范式化组件 `89` 个全部通过（PASS）
  - `CheckUiConventions.py`：`z-index` 魔数 `0/0`、原生 `<select>` `0/0`、内联 `<svg>` `12/12`、硬编码 hex `172/172`（PASS）
  - `CheckVersionConsistency.py`：`V3.7.50` 一致（PASS）
  - `CheckArchGuardrails.py --quiet`：`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`（PASS）
  - `CheckBundleBudget.py`：基线已按正当小幅增量更新（`entry_js_gzip_kb` `23.27 → 23.77`，`+0.50 kB` 源自 `GlobalLoading` 双模按钮与 `Monitor`/`Server` 图标；`entry_closure_gzip_kb` `84.16 → 85.04`，`+0.88 kB` 含 `core` 6 条双语提示文案；`cesium_container_gzip_kb` `185.68 → 185.60`、`home_view_gzip_kb` `205.38 → 205.37`、`landing_view_gzip_kb` `13.77`），入口闭包 13 个分片零引入 `crsConfirm`/`rasterReproject`/`proj4`/`backendAPI`；复检 `PASS`。
- **门禁脚本单测**：`python -m unittest discover -s Scripts/tests -v` → `Ran 17 tests in 2.601s — OK`。
- **后端校验**：
  - `uv run python scripts/check_app_import.py` → OK（`141` 条路由，无瓦片中转）
  - `uv run pytest -q -p no:cacheprovider` → `681 passed, 5 warnings, 24 subtests passed in 8.21s`（含新增 `test_reproject_builds_overviews_and_tiles_for_large_output`、`test_reproject_clamps_max_pixels_parameter`）
- **前端校验**：
  - `npm run typecheck`（`vue-tsc --noEmit`）→ `0` 错误
  - `npx eslint src --max-warnings=0` → `0` 错误 `0` 警告
  - `npx vitest run` → `170 passed (170)` 测试文件 / `1142 passed (1142)` 用例（`9.73s`，含新增 `frontend/tests/crs/rasterReprojectMode.test.ts` 5 项测试）
  - `npm run build` → `built in 8.88s`，无 `[INEFFECTIVE_DYNAMIC_IMPORT]`
  - `npm run check:basemap-catalog` → OK（`294 presets`）
  - `npm run check:layer-definitions` → OK（`309 definitions`）
  - `npm run shaders:check` → OK（`5 shaders`）
- **HF Space 红线扫描**：对全部新增与修改源码执行关键字扫描，零命中。
- **中途修正记录**：
  1. `rasterLayerFactory.ts` 先判定 `if (warped.file)` 再判定 `else if (warped.aborted)` 以满足 `BackendReprojectResult` 联合类型收窄，并消除 2 处 ESLint `no-useless-assignment`。
  2. `rasterReprojectMode.test.ts` 修正 `crsPresets.ts` 导出名为 `buildProj4DefForCode`，并将 `EPSG:4508` 测试包围盒东坐标从带带号前缀修正为无前缀区间 `[100_000, 900_000]`。
  3. `GlobalLoading.vue` `.crs-rec-badge` 背景色改用 `rgba(0, 0, 0, 0.18)`，避免引用未定义的 `--brand-primary-dark-rgb`。

### Needs Real-Device / Manual Verification
- 移动端（iOS Safari / 微信内置浏览器 / Android Chrome）导入非标准 CRS GeoTIFF（如 `EPSG:4508` 锁眼影像）：确认卡片默认推荐「后端重投影」且触控按钮高度 `>= 40px`、可正常换行；分别实测选择「后端重投影」与「前端在线解析」均不崩溃且位置准确。
- 桌面端导入 `<= 15 MB` 与 `> 15 MB` 非标准 CRS GeoTIFF：确认推荐项按体积阈值正确切换（`<= 15 MB` 推荐前端在线解析，`> 15 MB` 推荐后端重投影）。
- Cesium 3D 下选择「前端在线解析」导入投影 CRS GeoTIFF，并右键调整 NoData / 切换单波段色带，确认影像几何范围与 `record.rectangle` 保持配准一致。
- 断网/后端不可用场景下，在 OL 2D 与 Cesium 3D 选择「后端重投影」：确认出现回退告警并平滑切换至前端在线解析。
- 2D ↔ 3D 跨引擎图层互导（分别在前端安全 `ImageStatic` 路径与后端重投影路径后互导）。
- 注：工作区存在预先未由本任务修改的 `frontend/public/ShareData/锁眼卫星_邓州_1971_11_19.tif` 二进制变更（`6238184 -> 7909762 bytes`），本任务未触碰该文件。
