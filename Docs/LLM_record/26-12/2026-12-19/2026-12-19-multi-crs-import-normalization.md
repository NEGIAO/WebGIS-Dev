# 多坐标系自动识别、解析与统一规范化导入设计日志

> 日期：2026-12-19  
> 类型：Bug 修复 + 架构增强（P0 + P1 + P2 全量实现）  
> 目标：系统内部维持一套规范坐标（OL=`EPSG:3857` / 交换层与 Cesium=`EPSG:4326`），在导入边界打通多种常用投影坐标系的自动识别、离线/后端 `pyproj` 解析、矢量重投影与栅格重投影（含 2D→3D）。

## 1. 问题背景与根因汇总

1. **P0-1 错误定义**：`frontend/src/domains/common/data-import/crs/crs-engine.ts` 将 `EPSG:2387–2390` 错误映射为 CGCS2000 6度带 18/21/24/27 带（`GRS80`, `x_0=18.5M–27.5M`）。经 `pyproj` 核对，真实定义为 **Xian 1980 / 3-degree Gauss-Kruger CM 126E/129E/132E/135E**。
2. **P0-2 WKT AUTHORITY 提取错误**：`crsUtils.ts` 的 `extractWktAuthorityCode()` 使用 `.find()` 取首个非地理码，易误取椭球/基准码（如 `EPSG:7019`）而非末尾外层 `PROJCS`/`PROJCRS` 码（如 `EPSG:4547`），且 `crsAware.ts` 优先调用了它。
3. **P0-3 `WKT:`/`PROJ:` 别名未同步注册到 OpenLayers**：`crs-engine.ts` 调用 `proj4.defs()` 后未调用 `ol/proj/proj4.js` 的 `register(proj4)`，`ensureProjectionAvailable()` 也不认已注册的 `WKT:`/`PROJ:` 别名。
4. **P0-4 `overrideCrs` 在归档/文件夹链路丢失**：`useLayerDataImport.ts` 与 `vectorImportPipeline.ts` 调用 `gisInlet.dispatch()` 未透传 `overrideCrs`。
5. **P0-5 同步重投影绕过异步定义查询**：`useGisLoader.ts` 与 `shpParser.ts` 未在 `reprojectGeoJSON()` 前 `await ensureProjectionAvailable()`，内置表外 EPSG 无法查询后端。
6. **P1-1 后端 `pyproj` 闲置**：`/api/proxy/geo/epsg/{code}/proj4` 仍强依赖外网 `https://epsg.io/{code}.proj4`，缺乏基于本地 `pyproj` 数据库的离线 EPSG/WKT1/WKT2/ESRI PRJ 解析接口。
7. **P1-2 多格式与推断不一致**：
   - `vectorImportPipeline.ts` CSV/WKT 硬编码 `EPSG:4326`，忽略 `overrideCrs` 与 `SRID=`/`# @crs=`；
   - 单 `.shp` 在 `vectorImportPipeline.ts` 重投影后重复探测；
   - `inferProjectionFromCoordinatesDetailed()` 注释提及 `13.5e6–15.0e6` 重叠带却未在分支中拦截；
   - 预设下拉缺少 CGCS2000 带号前缀段（`4513–4533`）、6度带（`4491–4512`）、西安80/北京54常用带、以及缺 `+towgs84` 的基准偏差提示。
8. **P1-3 OL GeoTIFF 未接管缺失投影**：`rasterLayerFactory.ts` 未设置 `loadMissingProjection: true` + `setProjectionLookup`，也不支持 `overrideCrs`。
9. **P2-1 Cesium GeoTIFF & 2D→3D 硬编码 4326/3857**：`geoTiffUtils.ts` / `geotiffLoader.ts` 仅接受 4326 和 3857，OL 的 `exportUserLayerFor3D` 对栅格直传原文件导致非 4326/3857 跨引擎必挂。

## 2. 受影响模块与改造方案

### 2.1 后端（本地离线 `pyproj` + `rasterio.warp`）
- **新增 `backend/core/crs_service.py`**：
  - `resolve_crs_definition(query)`：基于 `pyproj.CRS.from_user_input()` 解析 EPSG / URN / WKT1 / WKT2 / ESRI PRJ / `+proj=`（含 `ESRI` 前缀容错），输出规范化 `{ authority, code, name, proj4, wkt2, isProjected, units, areaOfUse, datumWarning }`。对西安 80（`4610`）/北京 54（`4214`）及缺少基准面转换参数的老坐标系生成 `datumWarning`。
  - `get_epsg_proj4(code)`：优先本地 `pyproj.CRS.from_epsg(code).to_proj4()`，确保无外网可用。
  - `reproject_geotiff_bytes(data, target_crs='EPSG:4326', source_crs=None)`：使用 `rasterio.io.MemoryFile` + `rasterio.warp.reproject` 将任意投影 GeoTIFF 重投影为 `EPSG:4326` 或 `EPSG:3857`，校验输出尺寸防止 OOM，保留 `nodata`、波段数、Alpha/photometric/dtype 元数据。
- **新增 `backend/api/crs.py`**（挂载到 `backend/app.py`）：
  - `POST /api/geo/crs/resolve`：纯本地元数据解析（≤16KB 输入）。
  - `POST /api/geo/raster/reproject`：multipart 上传 GeoTIFF（流式限额 100MB），返回重投影 GeoTIFF 字节及 `X-Source-CRS`/`X-Target-CRS`/`X-CRS-Name` 响应头。
- **修改 `backend/api/external_proxy.py`**：`/api/proxy/geo/epsg/{epsg_code}/proj4` 优先走本地 `get_epsg_proj4()`，未命中再回退上游 `epsg.io`。
- **新增 `backend/tests/test_crs_service.py`**：覆盖 EPSG（2387–2390、4490、4547、4527、32650、2154、2326）、WKT1/WKT2/ESRI PRJ、非法输入、基准警告以及 `rasterio` 合成投影 GeoTIFF → `EPSG:4326` / `EPSG:3857` 往返测试。

### 2.2 前端 CRS 核心收口（SSOT）
- **`frontend/src/domains/common/data-import/crs/crsPresets.ts`**：
  - 扩展预设与本地公式：修正并明确区分 **CGCS2000 3度带（中央经线 / 带号前缀）**、**CGCS2000 6度带**、**西安 80 常用 3/6 度带（2327–2390）**、**北京 54 常用 3/6 度带（2401–2442 等）**、**UTM 南北半球**、**常见地方系（EPSG:2326 香港、EPSG:3826 台湾）**。
  - 提供 `buildCrsDatumWarning(code)`（对 4610/4214 及对应投影带提示缺少七参数可能有数十米偏差）。
  - 提供 `getGroupedCrsPresets()` 供上传区与属性弹窗复用。
- **`frontend/src/domains/common/data-import/crs/crs-engine.ts`**：
  - 移除错误的 `EPSG:2387–2390` 硬编码及错误的名称猜测映射。
  - 将 `buildProj4DefForCode()` 作为唯一本地定义来源；新增 `ensureOlProjRegistered()` 确保所有 `proj4.defs()` 后同步调用 `register(proj4)`。
  - 增强 `resolveDatasetProjection()` 支持 `datumWarning` 与 `PROJ:`/`WKT:` 规范化。
- **`frontend/src/domains/common/data-import/crs/crsUtils.ts`**：
  - 修复 `extractWktAuthorityCode()`：对 `PROJCS`/`PROJCRS` 取末尾 `AUTHORITY` 码。
  - 修复 `inferProjectionFromCoordinatesDetailed()`：`13.5e6–15.0e6`（`absY <= 8.5e6`）重叠区改为 `ambiguous`，`>15.5e6` 提示候选带号 `Math.floor(x / 1e6)`。
  - `ensureProjectionAvailable()` 支持：
    1. 已注册的 `WKT:*` / `PROJ:*` 别名直接 `register(proj4)` 并返回；
    2. 任意 `+proj=` 或完整 WKT 文本优先本地注册，失败或复杂 ESRI/WKT2 自动调用后端 `POST /api/geo/crs/resolve`；
    3. EPSG 先查本地 `buildProj4DefForCode()`，未命中调 `POST /api/geo/crs/resolve`（并兼容旧 `GET /api/proxy/geo/epsg/{code}/proj4` 降级）。
    4. 增加前端内存缓存避免重复请求后端。
  - 导出 `configureOlProj4Lookup()` 将 OL `setProjectionLookup` 对接到同一套 `resolveRemoteProj4Def`。
  - 移除冗余 `COMMON_DEFS`（统一走 `buildProj4DefForCode`）。
- **`frontend/src/domains/common/data-import/crs/crsAware.ts`**：
  - `detectProjectionFromPrjText()` 优先交由统一末尾 AUTHORITY 提取与 `crs-engine` 处理，ESRI 无码 PRJ 不再误判。

### 2.3 矢量导入全链路统一
- **`useLayerDataImport.ts`**：`gisInlet.dispatch(...)` 透传 `overrideCrs`；放行 `WKT:`/`PROJ:` 别名与自定义 `overrideCrs`；支持 GeoTIFF `overrideCrs` 传入 `createManagedRasterLayer`。
- **`vectorImportPipeline.ts`**：
  - `gisInlet.dispatch(...)` 透传 `overrideCrs`；
  - CSV / WKT 支持 `overrideCrs`、EWKT `SRID=xxxx;`、`# @crs=`/`# @srid=` 头与量级推断；
  - 单 `.shp` 去除重投影后的二次 `detectGeoJSONProjection` 探测；
  - 保留 `datumWarning` 到告警诊断。
- **`useGisLoader.ts`**：`buildSingleUploadPayload()` 在 GeoJSON 重投影前 `await ensureProjectionAvailable()`；CSV/WKT 支持 `overrideCrs` 与 `SRID=`/`# @crs=`。
- **`shpParser.ts`**：在 `reprojectGeoJSON()` 前 `await ensureProjectionAvailable(projection.sourceCrs)`（若前端未识别 `.prj` WKT，再尝试调用后端 `resolveCrsViaBackend(prjText)` 获取精确 `proj4`/`EPSG`），确保任意 EPSG 或 ESRI PRJ 都能解析并重投影到 `EPSG:4326`。

### 2.4 栅格（GeoTIFF）双端及 2D→3D
- **OL `rasterLayerFactory.ts`**：
  - 在构建 `GeoTIFFSource` 前调用 `configureOlProj4Lookup()`；
  - 传 `loadMissingProjection: true`（若传入 `overrideCrs`，先 `await ensureProjectionAvailable(overrideCrs)` 并显式传 `projection`）；
  - 探测完成后通过 `resolveSupportedProjection` 兜底。
- **Cesium `geoTiffUtils.ts` + `geotiffLoader.ts` + `useCesiumDataImport.ts`**：
  - `detectCRS()` 读取任意 `ProjectedCSTypeGeoKey` / `GeographicTypeGeoKey`（优先投影码），支持 `overrideCrs`；
  - 新增 `reprojectGeoTiffBboxTo4326()` 用 `ensureProjectionAvailable` + `proj4` 计算经纬度包围盒；
  - 对于非 `EPSG:4326`/`EPSG:3857` 栅格：若存在明显畸变/大范围/旋转或前端无法注册定义，自动调用后端 `POST /api/geo/raster/reproject` 重投影为 `EPSG:4326` GeoTIFF 后再加载（小范围近正北投影且本地能解析时也优先尝试后端重投影以消除矩形贴图偏差，后端离线时退化为 `proj4` bbox 近似并给出警告）。
  - 2D→3D 传入 GeoTIFF 后即可平滑支持任意常用投影坐标系。

### 2.5 UI 与国际化
- 更新 `TOCUploadAndSharedSection.ts/.vue`、`LayerPropertiesDialog.ts/.vue` 展示扩展后的坐标系分组（常用 / CGCS2000 3度带中央经线 / CGCS2000 3度带带号 / CGCS2000 6度带 / 西安80 / 北京54 / UTM）。
- 同步更新 `frontend/src/locales/zh-CN/ui.ts` 与 `en-US/ui.ts` 的分组文案键。

## 3. 验收标准

1. `EPSG:2387–2390` 与 `pyproj` 数据库完全一致（不再错标为 CGCS2000）。
2. 带多层 `AUTHORITY` 的 WKT（如 `7019` + `4490` + `4547`）正确解析为 `EPSG:4547`。
3. 自定义 `WKT:PRJ_*` / `PROJ:*` 在 `proj4` 与 OL 中均可用，不抛“不支持”。
4. ZIP/文件夹内 GeoJSON 正确响应用户手动指定的 `overrideCrs`。
5. `useGisLoader` 与 `shpParser` 可通过后端 `pyproj` 解析内置表外 EPSG（如 `2154`、`2326`）与无 EPSG 的 ESRI PRJ。
6. CSV/WKT 支持 `SRID=`/`# @crs=` 与 `overrideCrs`。
7. OL GeoTIFF 开启 `loadMissingProjection` 并支持 `overrideCrs`；Cesium GeoTIFF 支持任意投影（`pyproj`/`rasterio` 后端重投影 + `proj4` 降级），2D→3D 栅格打通。
8. 所有相关门禁与测试通过（`pytest`、`vitest`、`typecheck`、`eslint`、仓内 Check* 脚本）。

## 5. 增量改进：非原生坐标系导入前遮罩确认机制（2026-12-19）

### 需求
当导入数据检测到**非原生支持坐标系**（即非 `EPSG:4326` 与 `EPSG:3857`）时，禁止直接启动全量解析与重投影（避免大数据量导致前端卡死）；需先解析坐标系元信息（如 UTM 带号、CGCS2000 分带、西安 80/北京 54、WKT 名称、基准转换警告等），**在现有导入加载遮罩（`GlobalLoading`）中直接弹出确认界面**，由用户决定「继续转换并导入」或「取消导入」。

### 方案
1. **复用现有导入任务管线 `waitForInput`**：
   - 在 `pipeline/types.ts` 为 `ImportInputRequest` / `ImportInputOptions` 增加可选 `kind?: 'crs-confirm' | 'custom'`、`display?: 'overlay' | 'modal'`、`meta?: Record<string, unknown>`；
   - 在 `pipeline/service.ts` 的 `update()` 与 `listImportTaskSummaries()` 中安全透传序列化元数据；
   - 在 `useImportActivity.ts` 中调整 `activeImportTasks` 过滤条件：当 `stage === 'awaiting-input'` 且存在 `display === 'overlay'` 的待确认请求时，**保留任务在 `GlobalLoading` 遮罩中显示**（原有 `modal` 类请求行为不变）。
2. **新增 `frontend/src/domains/common/data-import/crs/crsConfirm.ts`**：
   - `isNativeCrs(code)`：仅 `EPSG:4326` / `EPSG:3857` / `CRS84`（含裸数字 `4326`/`3857`）视为原生支持；
   - `describeCrsForConfirm(code, options)`：解析出易读的 `{ code, label, family, detail, confidenceLabel, datumWarning, datasetName, featureCount, fileSizeBytes }`（覆盖 UTM 南北带、CGCS2000/西安 80/北京 54 分带、HK80/TWD97、WKT 名称、`+proj=` 以及后端 `pyproj` 元数据）；
   - `confirmNonNativeCrs(context, info)`：若为原生 CRS、无交互上下文、或用户已在上传区显式 `overrideCrs` 则直接放行；否则通过 `context.waitForInput({ kind: 'crs-confirm', display: 'overlay', ... })` 暂停（自动暂停超时与并发槽位），返回确认结果，用户取消时抛出 `ImportPipelineError('CANCELLED', ...)`。
3. **重投影前精准拦截点**：
   - `shpParser.ts`：先解析 `.prj`（必要时查后端 `pyproj`）→ **在 `shp()` 解析大几何体之前**触发确认（无 `.prj` 时在 `reprojectGeoJSON` 之前确认）；
   - `useGisLoader.ts`：GeoJSON / CSV / WKT 在 `reprojectGeoJSON()` 前确认，且对 `CANCELLED` 仅跳过当前条目；
   - `vectorImportPipeline.ts`：直传 GeoJSON、CSV/WKT 在 `readGeoJsonCooperatively` 前确认，并透传 `importContext`；
   - `kmlTextHelpers.ts` & `cesium/loaders/kmlLoader.ts`：在 XML/要素重投影前确认；
   - `ol/raster/rasterLayerFactory.ts`：在 `GeoTIFFSource` 解码渲染前基于 GeoKeys 确认；
   - `cesium/loaders/geojsonLoader.ts` & `cesium/loaders/geotiffLoader.ts`：在重投影 / 后端 `rasterio.warp` 前确认。
4. **`GlobalLoading.vue` / `GlobalLoading.ts`**：
   - 内嵌 `crs-confirm` 交互卡片（`pointer-events: auto`、符合 `@lucide/vue` 图标规范、主题 token、`@media (pointer: coarse)` ≥40px 触控热区），展示识别到的坐标系详情、数据规模提示、基准警告（如有）及「继续转换并导入」/「取消导入」按钮。
   - 同步更新 `zh-CN/ui.ts` 与 `en-US/ui.ts` 文案。

### 验收标准
1. `EPSG:4326` / `EPSG:3857` 数据静默导入，无额外确认。
2. 非原生 CRS（如 UTM `EPSG:32650`、CGCS2000 `EPSG:4547`、西安 80 `EPSG:2387`、自定义 WKT）导入时立即暂停在 `GlobalLoading` 遮罩中，未提前执行重投影。
3. 遮罩正确显示解析后的坐标系信息（类型、带号/中央经线、椭球、数据量与基准风险提示）。
4. 点击「继续转换并导入」恢复任务并完成重投影；点击「取消导入」干净取消且不污染地图或冻结页面。
5. 自动化测试覆盖 `isNativeCrs`、`describeCrsForConfirm` 与 `waitForInput` 确认/取消状态机。

---

## 6. 增量改进：打通 `ESRI:*` 与 `EPSG:a+b` 复合码（2026-12-19）

- 前端 `normalizeProjectionCode()` / `normalizeCrs()` / `extractWktAuthorityCodeFromText()` / `ensureProjectionAvailable()` / `crsAware.ts` / `shpParser.ts` / `crsConfirm.ts` 统一支持：
  - `ESRI:xxxx`、`ESRI/xxxx`、`urn:ogc:def:crs:ESRI::xxxx`、`AUTHORITY["ESRI","xxxx"]`
  - `EPSG:a+b` 复合码（如 `EPSG:4326+5773`、`EPSG:32650+5773`）与 `urn:ogc:def:crs:EPSG::4326+5773`
- 后端 `backend/core/crs_service.py`：修复 `_extract_epsg_code()` 在复合 URN（如 `urn:ogc:def:crs:EPSG::4326+5773`）下误截断 `+5773` 的边界。
- `crsConfirm.ts` 为 `ESRI:*` 与 `EPSG:a+b` 提供清晰类型与说明（复合码提示“仅变换水平坐标，高程 Z 值原样保留”）。

---

## 4. 验证记录

### Automated Verified
- **后端测试**：`cd backend && uv run pytest -q` → **501 passed, 0 failed**（含新增 `tests/test_crs_service.py` 19 例：EPSG 2387–2390/4547/4527/4490/2326/3826/2154、WKT1 ESRI PRJ、URN、`+proj=`、基准警告、`rasterio` GeoTIFF 4547→4326/3857 往返）。
- **后端启动与路由断言**：`cd backend && uv run python scripts/check_app_import.py` → `[OK] import app 通过`，140 条路由，无 `/proxy/*` 与 `/tiles/*` 瓦片中转。
- **前端新增 CRS 专项测试**：`cd frontend && npx vitest run tests/crs/multiCrsImport.test.ts` → **9 passed, 0 failed**（含 `EPSG:2387–2390` 修正、CGCS2000/西安80/北京54/地方系预设、WKT 末尾 AUTHORITY 提取、`WKT:PRJ_*` 别名同步注册到 OL、`13.5M–15.0M` 重叠带歧义、`>15.5M` 带号提示、`SRID=`/`# @crs=` 与 EWKT 解析）。
- **前端类型检查**：`cd frontend && npm run typecheck` → **exit 0**（已修复 OL 10 API 名 `setProjectionCodeLookup` 与 `vectorImportPipeline.ts` 导入遗漏）。
- **前端改动文件 ESLint**：`npx eslint ... --max-warnings=0` → **exit 0**（0 error / 0 warning）。
- **全仓门禁**：
  - `python Scripts/CheckDocumentation.py --quiet` → **后端结构树 139/139，漏登记 0**；TODO 索引 46/46。
  - `python Scripts/CheckConfigRegistry.py -q` → 通过。
  - `python Scripts/CheckDomainDeps.py frontend/src` → **TOTAL: 0**（无跨域违规）。
  - `python Scripts/CheckVueParadigm.py frontend/src` → 通过。
  - `python Scripts/CheckUiConventions.py` → 通过。
  - `python Scripts/CheckVersionConsistency.py` → 通过。
- **已知非本次引入问题（仅记录，未改动无关文件）**：
  - `python Scripts/CheckStructureTree.py` 存在 3 条既有漏登记：`AccordionCard.ts`、`AccordionCard.vue`、`blenderFrameCamera.ts`。
  - `cd frontend && npx vitest run`（116/122 文件通过，865/878 测试通过），失败集中在既有 `tests/config/analyticsHashMode.test.ts` 与 `tests/portrayal/*`（共 6 文件 13 用例，均与本次 CRS 改动无关）。

- **增量验证（遮罩确认机制）**：
  - `npx vitest run tests/crs/multiCrsImport.test.ts tests/data-import/importActivity.test.ts tests/ol/importPipeline.test.ts tests/data-import/gisIntake.test.ts tests/ol/largeImportWork.test.ts` → **5 文件 33 用例全部通过**（含 `isNativeCrs`、`describeCrsForConfirm` 与 `waitForInput({ display: 'overlay' })` 确认/取消状态机）。
  - `npm run typecheck` → **exit 0**。
  - `npx eslint ... --max-warnings=0`（18 个改动文件）→ **exit 0**。
  - `CheckDomainDeps.py`（TOTAL: 0）、`CheckVueParadigm.py`（通过）、`CheckUiConventions.py`（通过，硬编码十六进制色值仍为 700 ≤ 703）。
  - 已补录 `crsConfirm.ts` 到 `Docs/Guide/frontend-structure.md`。

- **增量验证（`ESRI:*` 与 `EPSG:a+b` 复合码）**：
  - `cd backend && uv run pytest -q tests/test_crs_service.py` → **19 passed, 0 failed**（已修复复合 URN `urn:ogc:def:crs:EPSG::4326+5773` 在 `pyproj` 解析前的归一化）。
  - `cd frontend && npx vitest run tests/crs/multiCrsImport.test.ts` → **13 passed, 0 failed**。
  - `cd frontend && npm run typecheck` → **exit 0**。
  - `npx eslint ... --max-warnings=0` → **exit 0**。

### Needs Real-Device / Manual Verification
- 实际拖入含 CGCS2000（如 `EPSG:4547`、`EPSG:4527`）、西安 80（`EPSG:2387`）、UTM（`EPSG:32650`）与无 `.prj` 平面坐标的真实 SHP/GeoJSON/ZIP/GeoTIFF 样本，核对 OL 底图落位与 2D→3D 切换后 Cesium 落位。
- 在离线/断网后端环境下验证本地表命中；在连接后端环境下验证冷门 EPSG（如 `EPSG:2154`）与大范围旋转 GeoTIFF 的 `rasterio.warp` 重投影效果。
