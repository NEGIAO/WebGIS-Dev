# 自有 GeoTIFF 提取 `.georef.json` 与导出 PNG/ZIP 往返包

> **日期**：2026-12-26  
> **状态**：已完成（已通过全量自动化门禁、单测与构建）  
> **关联范围**：`backend/domains/tiles/georef/*`、`frontend/src/api/georef.ts`、`frontend/src/domains/common/data-import/*`、`frontend/src/locales/{zh-CN,en-US}/misc.ts`

## 1. 背景与用户场景

用户手头已有自有航拍/无人机 GeoTIFF 时，当前第 1 步只支持在线底图框选导出，缺少两条关键路径：
1. **仅提取坐标元数据（`.georef.json`）**：用户已在本地用 QGIS/Photoshop 导出 PNG 或只想快速拿到契约化的 v1 坐标文件，不希望无谓下载/解码整幅像素。
2. **自有 GeoTIFF → PNG + `.georef.json`（或推荐 ZIP 包）**：用户直接上传本地航拍 GeoTIFF，由服务端转换导出带内嵌 `georef` `tEXt` 的 PNG 与 sidecar JSON（或 ZIP），并自动同步尺寸/分辨率/范围到第 2 步提示词和第 3/4 步 `sidecarFile`，无缝衔接 AI 编辑 → 回注 GeoTIFF → 矢量化。

## 2. 技术方案

### 2.1 坐标契约边界兼容（`backend/domains/tiles/georef/metadata.py`）
- `EPSG:3857` / `EPSG:900913` 维持既有 `2 * _WEB_MERCATOR_EXTENT` 严格上限；
- 其他投影/地理坐标系（如 CGCS2000 3°/6° 带号东偏 `42,500,000`、UTM、EPSG:4326）放宽至 `1e8`，仍严格校验有限值、`right > left`、`top > bottom`、`width_m <= limit` 与 `height_m <= limit`。

### 2.2 后端提取引擎（`backend/domains/tiles/georef/geotiff_import.py`）
- 常量：`MAX_GEOTIFF_IMPORT_BYTES = 64 MB`、`MAX_NATIVE_PNG_EDGE = 4096`、`ALLOWED_TIF_EXPORT_EDGES = (0, 512, 1024, 1536, 2048, 4096)`（`0` 表示保留原生尺寸但不超 `4096px`）。
- 安全读取：校验 TIFF 魔数（`is_tiff_magic`），强制使用 `MemoryFile().open(driver="GTiff")`（禁 Pillow / VRT / WMS 自动探测）；校验宽高、波段数 `1..16`、非复数波段及内置地理参考（`ds.crs` 非空、非单位矩阵、行列式非零）。
- 旋转/斜切 GeoTIFF 处理：
  - `is_north_up = abs(b) <= 1e-9 and abs(d) <= 1e-9 and a > 0 and e < 0`；
  - 若非正北且 `include_png=False`：拒绝并提示改用「导出 PNG + 坐标 JSON」自动转正北；
  - 若非正北且 `include_png=True`：用 `rasterio.warp.calculate_default_transform` + `reproject` 在源 CRS 内自动校正为正北并按 `max_edge` 限幅输出（标记 `north_up_warped=True`）。
- 正北影像快路径：
  - `include_png=False` 时**零像素读取**，直接读取头信息生成 `GeorefMetadata`；
  - `include_png=True` 时按 `out_shape` 降采样读取并复用 `_band_to_uint8` 转换 1 波段调色板/灰度/float/uint16、3+ 波段 RGB、alpha 波段与 NoData 掩膜为 uint8 RGB/RGBA，写入 `PngInfo().add_text("georef", metadata_to_json(meta))`。
- `crs_wkt` 长度上限 `8192`，依次尝试 WKT2 → WKT1 → proj4/epsg 兜底。

### 2.3 路由端点（`POST /api/georef/from-geotiff`）
- 表单参数：`image`（UploadFile）、`include_png`（bool，默认 `True`）、`max_edge`（int，默认 `2048`）。
- 限频与并发：`include_png=False` 走 `scope="inspect"` 独立轻量桶且不占用重型并发槽；`include_png=True` 走主桶与 `_acquire_georef_slot()`。
- 文件大小上限 `64 MB`（超限 413），非 TIFF/无坐标/旋转纯 JSON 等返回 400 中文提示，500 仅留服务端脱敏日志。

### 2.4 前端接入（`useGeorefTiffSource.ts` + `GeorefStudio.vue/.ts`）
- API：在 `frontend/src/api/georef.ts` 新增 `GeorefFromTiffResult` 与 `apiGeorefFromGeoTiff`。
- Composable：新增 `frontend/src/domains/common/data-import/composables/useGeorefTiffSource.ts` 管理第 1 步来源切换（`basemap` / `localTif`）、文件校验/拖拽、导出模式（`zip` 推荐 / `png` / `jsonOnly`）、输出长边上限与提取信息展示。
- 联动：提取成功后自动同步 `bbox`、`estimate` 与第 3/4 步 `sidecarFile`，使第 2 步提示词自动采用本地 GeoTIFF 的像素尺寸、比例、分辨率与地面幅面；`exported.pngBlob` 支持 `Blob | null` 以兼容 `jsonOnly`。
- UI 与规范：仅用 `@lucide/vue` 图标、零硬编码 hex 色值、触屏 `@media (pointer: coarse)` 至少 `40px`。

## 3. 验收标准

- 后端新增 `tests/test_georef_from_geotiff.py` 覆盖：UTM 仅提取 JSON、16 位 RGBA/NoData 转 PNG+JSON 往返、CGCS2000 42 带号边界放行与 3857 越界拒绝、旋转 GeoTIFF 纯 JSON 拒绝与 PNG 自动转正北、非法/无坐标/非 TIFF 返回 400。
- 前端新增 `tests/georef/georefLocalTiffExport.test.ts` 覆盖 `jsonOnly` / `zip` / `png` 三种模式、状态联动与类型/大小校验。
- 全部 9 项仓库门禁（含 `CheckBundleBudget`）、后端 `pytest`、前端 `typecheck` / `eslint` / `vitest` / `build` 全部退出码 0，且 `GeorefStudio.ts <= 700` 行、`router.py <= 850` 行。

## 4. 验证结果

### Automated Verified（全部退出码 0）

- 仓库一致性门禁（9/9 通过）：
  - `python Scripts/CheckStructureTree.py --quiet`：PASS（文档条目 `1043` / 磁盘 `1043`，漏登记 `0` / 幽灵 `0` / 漂移 `0`）
  - `python Scripts/CheckDocumentation.py --quiet`：PASS（后端文档 `201` / 磁盘 `201`，TODO `46` / 漏索引 `0`）
  - `python Scripts/CheckConfigRegistry.py -q`：PASS
  - `python Scripts/CheckDomainDeps.py frontend/src`：PASS（`TOTAL: 0`）
  - `python Scripts/CheckVueParadigm.py frontend/src`：PASS（`90` 个组件全部通过；将 `GeorefStudio.ts` 的 `bindBasemapSync` / `pushBasemapToMap` 转发钩子标为 `protected` 后通过）
  - `python Scripts/CheckUiConventions.py`：PASS（`z-index: 0`, 原生 `<select>: 0`, 内联 `<svg>: 12/12`, 硬编码十六进制色值 `172/172`）
  - `python Scripts/CheckVersionConsistency.py`：PASS（`V3.7.53`）
  - `python Scripts/CheckArchGuardrails.py --quiet`：PASS（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）
  - `python Scripts/CheckBundleBudget.py`：PASS（`cesium_container_gzip_kb 185.99 <= 186.03 (-0.04)`、`entry_closure_gzip_kb 85.25 <= 85.27 (-0.02)`、`entry_js_gzip_kb 23.78 = 23.78`、`home_view_gzip_kb 205.32 <= 205.34 (-0.02)`、`landing_view_gzip_kb 13.77 = 13.77`）
- 后端：`uv run pytest -q` → `764 passed, 7 warnings, 24 subtests passed in 10.12s`；移除 `test_georef_from_geotiff.py` 未用导入后复跑 `uv run pytest -q tests/test_georef_from_geotiff.py` → `5 passed, 4 warnings in 0.86s`（覆盖 UTM 零像素提取、16 位 RGBA/NoData 转 PNG+JSON 往返、CGCS2000 42 带号边界放行与 3857 越界拒绝、旋转 GeoTIFF 纯 JSON 拒绝与 PNG 自动转正北、非法/无坐标/损坏/无效 `max_edge` 返回 400）。
- 前端（最终编辑 `zh-CN/misc.ts` 精简 `localTifNorthUpNote` 文案后实跑）：
  - `npm run typecheck`：PASS（0）
  - `npx eslint src --max-warnings=0`：PASS（0）
  - `npx vitest run`：PASS（`179` 个测试文件，`1215` 个测试全部通过，耗时 `11.28s`，含 `georefLocalTiffExport.test.ts` 4 例全过）
  - `npm run build`：PASS（`built in 10.88s`；已将 `GeorefStudio.vue` 模板 `:ref` 的 TS 断言迁至 `tiffSource.setInputEl`）

### Needs Real-Device / Manual Verification

- 真实浏览器走查第 1 步「自有 GeoTIFF」页签：上传真实航拍/无人机 GeoTIFF 分别测试「仅提取 `.georef.json`」「导出 PNG」「导出 ZIP 包（推荐）」，确认提示词（第 2 步）已同步尺寸/分辨率/地面覆盖且第 3/4 步已自动填入 `.georef.json`。
- 使用带旋转/斜切仿射参数的真实 GeoTIFF 验证自动转正北校正效果及透明边缘填充表现。
- 移动端触屏（`pointer: coarse`）核验来源切换tab、三种格式卡片与拖拽区 ≥40px 触控热区。
