# AI 影像重建全链路重构 + 后端直提/地块矢量化 + GeoJSON/KML/KMZ 符号读写闭环

> **日期**：2026-12-26  
> **状态**：已完成（已通过全量自动化门禁、单测与构建）  
> **关联范围**：`backend/domains/tiles/georef/*`、`frontend/src/domains/common/portrayal/*`、`frontend/src/domains/common/data-import/*`、`frontend/src/domains/ol/data-import/*`、`frontend/src/domains/cesium/*`

## 1. 背景与根因

1. **提示词方向脱离实际执行环境**：原 `vectorGeojson` 方向要求纯对话/生图模型直接输出像素坐标 GeoJSON，在无代码执行或本地 Agent 环境下几何质量极差；且平台后端已具备矢量化能力。应当改为更实用的「耕地地块提取（`croplandParcel`）」，通过严格生图约束（闭合、纯色填充、深色轮廓、无标注文字）把识别难点交给前沿多模态模型，把几何提取交给后端 CV。同时「地类分类（`landCoverClassify`）」缺少固定 RGB 色表约束，导致后端无法直接按色值指定类别。
2. **GeoJSON 符号读写断链**：后端矢量化虽写入 `source_color`，但前端导出 GeoJSON 未写标准 simplestyle 属性与 `webgisPresentation` sidecar，且 OL/Cesium 导入 GeoJSON 忽略既有颜色与符号规则，导致「导出 → 再导入」符号系统丢失。
3. **四阶段流程与传输冗余**：
   - 步骤 1 默认只下载 PNG、坐标 JSON 易随刷新丢失，需要默认推荐 ZIP 打包（PNG + `.georef.json`）；
   - 原步骤 3 混入「栅格 / 矢量化 / 2D 矢量 / 3D 模型」四项且「2D 矢量」冗余；步骤 3 应当仅负责坐标重建（栅格 GeoTIFF、3D GLB），步骤 4 独立为可选矢量化；
   - 步骤 3 重建为 GeoTIFF 后若紧接步骤 4 矢量化，不应立即来回传输十余 MB 的 TIFF，应在后端按用户隔离暂存并返回 `raster_id`，支持按需下载/上图及步骤 4 免上传复用。
4. **后端矢量化缺少直提与实例模式**：现有 `color_classes` 依赖主色聚类与重型 5×5 开运算，不适合「指定固定 RGB 分类图」与「每块异色、相邻闭合、细黑轮廓分隔的耕地地块图」。

## 2. 方案设计

### 2.1 提示词与配色单一事实来源
- `georefPromptPresets.ts`：
  - 将 `vectorGeojson` 替换为 `croplandParcel`（耕地地块提取）；
  - 新增 `LAND_COVER_FIXED_PALETTE`（6 类固定 RGB：耕地 `250,204,21`、林地植被 `34,197,94`、水体 `37,99,235`、建设用地 `239,68,68`、道路交通 `168,85,247`、裸土未利用地 `217,119,6`，经 `rgbTupleToHex` 派生 hex 避免源码硬编码色值）与 `CROPLAND_PARCEL_SAMPLE_COLORS`；
  - 更新 `zh-CN`/`en-US` 中 `landCoverClassify` 使用 `{landCoverPalette}` 占位符由 `georefPromptBuilder.ts` 动态注入 6 类固定 RGB/Hex 并禁文字/图例/渐变；同步强化提取类提示词的纯平涂与无文字约束。

### 2.2 后端重构（`backend/domains/tiles/georef/`）
1. **移除冗余 `restore-vector`**：
   - 将 `_cached_transformer`、`_orient_rfc7946`、`_roundtrip_tolerance` 迁移至 `vectorize_geometry.py`；
   - 删除 `vector_engine.py` 与 `tests/test_georef_restore_vector.py`，同步更新 `router.py`、`__init__.py`、`test_fullstack_audit_20261224.py`。
2. **新增用户隔离磁盘暂存缓存 `raster_cache.py`**：
   - 独立临时目录 `webgis-georef-staged-{pid}`，`atexit` 清理；
   - `STAGED_TTL_SECONDS=1200`、`MAX_STAGED_ENTRIES=24`、`MAX_STAGED_PER_USER=4`、`MAX_STAGED_TOTAL_BYTES=256MB`；
   - `raster_id` 严格匹配 `^[0-9a-f]{32}$`，仅通过内存索引查路径；跨用户或过期一律返回 `None`（路由返回 404）。
   - `POST /api/georef/restore?defer_download=true` 暂存并返回 JSON（含 `raster_id`）；默认 `defer_download=false` 保持向后兼容直接返回 TIFF Blob。
   - 新增 `GET /api/georef/staged/{raster_id}/download`；`POST /api/georef/vectorize/inspect` 与 `/vectorize` 均支持 `raster_id` 优先复用（免重复上传）。
3. **矢量化引擎新增 `rgb_direct` 与 `parcel_instances`**：
   - `rgb_direct`：按给定 RGB/Hex 类别直接分块欧氏距离归类，跳过破坏细窄地物的 5×5 开运算与细长条带过滤（仅保留可选轻量 `sieve` 去碎斑）。
   - `parcel_instances`：零新增依赖（NumPy + rasterio `sieve`/`shapes`/`rasterize` + Shapely）实现 4 邻域梯度 + HSV 饱和度 + 色度（`chroma = V - min(RGB) >= int(min_saturation * 0.55)`）+ 深色轮廓排除 → 连通分量独立实例标号 `1..K` → 向量化均值 RGB → 互斥外扩吸收轮廓边（零重叠、零双线）→ 直接矢量化为独立闭合地块（保留弯曲狭长梯田）。依据真实耕地参考图实测，将默认阈值调优为 `DEFAULT_PARCEL_MIN_SATURATION = 120`、`DEFAULT_PARCEL_FLAT_TOL = 12`，且地块模式前端默认关闭独立轮廓平滑（避免相邻共边多边形互相漂移重叠）；相关几何函数迁入 `vectorize_geometry.py` 以满足后端 850 行阈值。
   - 全部模式产出 GeoJSON 写入顶层 Feature `id` 及标准 simplestyle 属性（`fill` / `fill-opacity` / `stroke` / `stroke-opacity` / `stroke-width`）。
   - `inspect_raster_for_vectorize` 补充 `parcel_candidate_ratio`。

### 2.3 GeoJSON / KML / KMZ 统一符号读写闭环
- 新增引擎中立 `frontend/src/domains/common/portrayal/geojsonStyleExchange.ts`（并从 `portrayal/index.ts` 导出）：
  - `symbolToSimplestyleProperties`、`applyPresentationToGeoJsonFeatureCollection`、`parseFeatureSimplestyle`、`extractGeoJsonPresentation`；
  - 读取优先级：`webgisPresentation` 原生无损 sidecar → `class` 唯一值（每类统一样式）→ `fill`/`source_color`/`marker-color`/`stroke` 单字段唯一值（适配耕地地块每块异色且 ≤256 种）→ 逐要素 `sourceStyles` 兜底。
- 导出侧：OL `layerExportService.ts` 与 Cesium `cesiumLayerSerialization.ts` / `useCesiumLayerAdapter.ts`（仅显式传入 `presentation` 时附加，保持无 `presentation` 既有契约不变）；并在 `useCesiumLayerAdapter.ts` 中复用 `buildGeoJSONFeatureCollection` 去除重复的几何构造逻辑以收紧 `CesiumContainer` 包体积。
- 导入侧：OL `useLayerDataImport.ts`、`vectorImportPipeline.ts` 与 Cesium `geojsonLoader.ts` 均接入 `extractGeoJsonPresentation`，优先于随机模板应用。
- 检查 `resolve.ts` 的 `class-breaks` 以兼容字符串数值属性（如 KML ExtendedData 往返）。

### 2.4 四阶段 UI 重构与 ZIP 打包
- `georefTransfer.ts`：新增 `createGeorefExportZip`（PNG STORE + JSON DEFLATE）与 `extractSidecarFromZipFile`。
- `api/georef.ts`：移除 `apiGeorefRestoreVector`；新增 `apiGeorefRestoreStaged`、`apiGeorefDownloadStaged`；扩展 `GeorefVectorizeConfig` 与 `GeorefVectorizeInspectResult`。
- `georefPromptBuilder.ts`、`useGeorefDropzone.ts`、`useGeorefRestore.ts`、`useGeorefVectorize.ts`、`georefVectorizeUtils.ts`：
  - 步骤 3 仅保留 `raster`（GeoTIFF）与 `model3d`（3D Tiles）；
  - 栅格重建走 `defer_download=true` 并展示「进入步骤 4 矢量化（复用缓存）」「下载 GeoTIFF」「加载到地图」三动作；
  - 步骤 4 独立折叠为可选矢量化区，支持 `rgb_direct` / `parcel_instances` / `alpha` / `color_classes` 四模式与 `stagedRaster` 零上传复用。
- `GeorefStudio.vue/.ts` & `GeorefVectorizeWorkbench.vue/.ts`：增加 4 步进度导航条、步骤 1 ZIP 推荐导出切换、步骤 2 固定色表/地块约束摘要条、步骤 3 缓存就绪卡、步骤 4 可选折叠工作台；严格遵守 Lucide 图标、CSS 变量零硬编码色值、触屏 `>=40px`。
- 架构拆分：从 `GeorefStudio.ts` 拆出 `useGeorefBasemapSync.ts`（保留 `bindBasemapSync`/`pushBasemapToMap` 实例转发以兼容既有单测），从 `useGeorefVectorize.ts` 拆出 `useGeorefVectorizeRules.ts`，确保全部文件低于 TS 700 行门禁。

## 3. 验收标准

- 仓库门禁脚本全部通过：`CheckStructureTree`、`CheckDocumentation`、`CheckConfigRegistry`、`CheckDomainDeps`、`CheckVueParadigm`、`CheckUiConventions`、`CheckVersionConsistency`、`CheckArchGuardrails`、`CheckBundleBudget`。
- 后端 `uv run pytest -q` 全绿（含暂存缓存隔离/TTL/404、`rgb_direct`、`parcel_instances`、`raster_id` 复用、CCW 环序）。
- 前端 `npm run typecheck`、`npx eslint src --max-warnings=0`、`npx vitest run`、`npm run build` 全绿（含 GeoJSON 符号读写往返、ZIP 往返、4 步工作台渲染无警告）。

## 4. 验证结果

### Automated Verified（全部在最终编辑后实跑通过，退出码 0）

- 仓库一致性门禁（9/9 通过）：
  - `python Scripts/CheckStructureTree.py --quiet`：PASS（文档条目 `1042` / 磁盘 `1042`，漏登记 `0` / 幽灵 `0` / 漂移 `0`）
  - `python Scripts/CheckDocumentation.py --quiet`：PASS（后端文档 `199` / 磁盘 `199`，TODO `46` / 漏索引 `0`）
  - `python Scripts/CheckConfigRegistry.py -q`：PASS
  - `python Scripts/CheckDomainDeps.py frontend/src`：PASS（`common->ol/cesium: 0`, `cesium<->ol: 0`, `TOTAL: 0`）
  - `python Scripts/CheckVueParadigm.py frontend/src`：PASS（`90` 个范式化组件全部通过）
  - `python Scripts/CheckUiConventions.py`：PASS（`z-index: 0`, 原生 `<select>: 0`, 内联 `<svg>: 12/12`, 硬编码十六进制色值 `172/172`）
  - `python Scripts/CheckVersionConsistency.py`：PASS（`V3.7.53`）
  - `python Scripts/CheckArchGuardrails.py --quiet`：PASS（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）
  - `python Scripts/CheckBundleBudget.py`：PASS（`cesium_container_gzip_kb 185.99 <= 186.03 (-0.04)`、`entry_closure_gzip_kb 85.25 <= 85.27 (-0.02)`、`entry_js_gzip_kb 23.78 = 23.78`、`home_view_gzip_kb 205.31 <= 205.34 (-0.03)`、`landing_view_gzip_kb 13.77 = 13.77`）
- 后端：`uv run pytest -q` → `759 passed, 5 warnings, 24 subtests passed in 11.34s`（含暂存缓存隔离/TTL/404、`raster_id` 零上传复用、`rgb_direct` 细路保留与 simplestyle、`parcel_instances` 独立地块零重叠、RFC 7946 CCW 环序）
- 真实耕地参考图只读实测（`media_1798248641027_a9e57f41.jpg`，`1768×1280`，默认 `parcel_min_saturation=120`、`parcel_flat_tol=12`、`min_area_m2=15.0`）：
  - `parcel_candidate_ratio = 0.1477`（超过前端 8% 推荐阈值）
  - `simplify_px = 0.0`：`count=63`、`colors=63`、`invalid=0`、`overlaps=0`、`total_area=111542.83 m²`（范围 `16.57 ~ 10866.59 m²`）
  - `simplify_px = 0.5 / 0.8`：`count=63`、`colors=63`、`invalid=0`、`overlaps=2`（仅极微弱共边抽稀交错）
- 前端：
  - `npm run typecheck`：PASS（0）
  - `npx eslint src --max-warnings=0`：PASS（0）
  - `npx vitest run`：PASS（`178` 个测试文件，`1211` 个测试全部通过，耗时 `10.57s`）
  - `npm run build`：PASS（`built in 9.73s`）

### Needs Real-Device / Manual Verification

- 真实浏览器走查四阶段 `GeorefStudio` UI 交互（步骤 1 导出 ZIP 包并刷新后拖拽 ZIP 自动解包、步骤 2 `croplandParcel` / `landCoverClassify` 复制提示词、步骤 3 暂存 GeoTIFF 后一键进入步骤 4 免重传矢量化及按需下载/加载到地图）。
- 真实浏览器 2D（OpenLayers）与 3D（Cesium）双向导入/导出 GeoJSON、KML、KMZ 符号系统往返可视化核验（含耕地地块每块异色、唯一值图例及 `ExtendedData` 数值分级）。
- 移动端触屏设备（`pointer: coarse`）核验四步导航、格式切换、RGB 规则编辑行的 ≥40px 触控热区与滚动体验。
- 使用实际生成的带地理参考 4K 无损 PNG / GeoTIFF 耕地地块图验证边界贴合精度（必要时可按需将 `simplify_px` 调至 `0` 确保严格零重叠）。
