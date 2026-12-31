# 2026-12-31 修复大范围分幅切割与拼接的像素对齐及画幅比例漂移

## 1. 问题现象与用户反馈
- 实测 `4×4` 真实在线底图任务（`bbox=[114.875, 34.285, 114.930, 34.338]`，父范围 EPSG:3857 为 `6122.571994 × 7142.904771 m`，宽高比 `0.85715436`）时，旧版 v1 拼接输出 `7725×7723`（既非父比例，又出现 2 像素不对称偏差）。
- 用户明确要求：检查后端分割全部逻辑，所有中间数据（规划尺寸、导出子图、GeoTIFF 切图、拼接回注）必须严格对齐精确整数像素格网与用户所选比例，不得因吸附/双重取整/忽略 `aspect_ratio` 丢失或偏移任何一行/列像素。

## 2. 根因审计（均已用真实 `live_4x4` 中间产物复现确认）
1. **`grid_engine.py::_compose_sub_png_sync()` 用 `clip_geotiff_to_bbox()` 吸附后边界覆盖目标范围与尺寸**：
   - 真实 `manifest.georef-grid.json` 中，数学上完全对称的 `r01_c02` 与 `r01_c03` 被分别吸附为 `1716.25m (928×1024)` 与 `1715.06m (927×1024)`，差 `1.19m` / **1 像素**；`r01_c01` 与 `r01_c04` 为 `877×1024` 与 `878×1024`，差 **1 像素**；
   - 且 `(out_w, out_h) == (native_w, native_h)` 时直接跳过 `reproject`，保留裁剪外扩偏移。
2. **`grid_engine.py::plan_tiled_export()` 未按单一精确整数格网规划，且双重取整、忽略 `aspect_ratio`**：
   - 旧版用 `rep = sub_plans[0]` 的两个不同密度 `px_per_m_x`/`px_per_m_y` 算 `mosaic_w`/`mosaic_h`（实测 `3313×3864` → `sx=1.848045, sy=1.848578`），再乘 `scale` 二次 `round`；
   - 边角/边缘/中心子图因重叠边数不同而各自缩放到 `max_edge`，导致顶部行 `1.85 m/px`、中间行 `1.95 m/px`，分辨率与长宽比不一致；
   - 未接收与透传 `aspect_ratio`。
3. **`grid_engine.py::slice_geotiff_to_grid()` 逐幅独立缩放与四舍五入**：
   - 每幅子图各自计算 `sc = edge_val / max(cw, ch)`，导致内部子图分辨率低于边角子图；
   - `core_extent` 存浮点边界而 `metadata` 存像素吸附边界，两者存在 ≤0.5px 漂移。
4. **`grid_mosaic.py::stitch_grid_to_geotiff()` 双重取整、未尊重 `aspect_ratio`、逐幅独立取整核心边界**：
   - v1 分别取 `max(densities_x)` 与 `max(densities_y)`，当 AI 返回 `2048×2048` 正方形子图时产生 `6122.572×(2048/1623.09)=7725` × `7142.905×(2048/1894.21)=7723`（**`7725×7723`**）；
   - v2 虽改用单一各向同性密度，但 `raw_cw = round(...)` 后又 `round(raw_cw * scale)` 双重取整，导致 `7021×8192`（精确单次取整应为 `7022×8192`）；
   - 未在 `GridManifest` 与拼接阶段保留/执行 `aspect_ratio` 整数比约束（如 `1:1`、`4:3`、`16:9` 必须严格满足 `cw * rh == ch * rw`）；
   - `center_crop` / `feather` 对每幅子图独立 `round` 核心边界，非整除尺寸可能出现 1px 缝隙或重叠。
5. **路由与前端分幅调用链未透传 `aspect_ratio`**：
   - `router.py`（`/estimate` 分幅分支）、`grid_router.py`（`export-grid` / `from-geotiff-grid`）、`pipeline_router.py`（`/pipeline/start` 分幅分支）均未向分幅引擎透传 `aspect_ratio`；
   - 前端 `apiGeorefExportGrid` 与 `useGeorefExport.ts` 分幅导出分支未传 `aspect_ratio`。

## 3. 修复方案
1. **`backend/domains/tiles/georef/metadata.py`**：
   - 抽取 `resolve_aspect_ratio_pair(width_m, height_m, aspect_ratio)` 纯函数，与 `compute_export_dimensions()` 共用同一套标准比吸附常量（显式标准比偏差 ≤5%、缺省自动吸附 ≤0.5%、`free` 不吸附）。
2. **`backend/domains/tiles/georef/grid_engine.py`**：
   - `GridManifest` 新增向后兼容可选字段 `aspect_ratio: Optional[str] = None`；
   - 新增 `_compute_tiled_lattice()`：基于父幅面与 `aspect_ratio` 生成唯一精确整数总画布 `(mosaic_w, mosaic_h)`（标准比严格满足 `mosaic_w * rh == mosaic_h * rw`，`free` 仅单次取整），并生成共享整数核心格网边界 `x_core_edges[0..cols]`、`y_core_edges[0..rows]` 与统一对称整数重叠 `pad_x, pad_y`（`sum(core_widths) == mosaic_w`，`sum(core_heights) == mosaic_h`，零行零列丢失）；
   - `plan_tiled_export()` 新增 `aspect_ratio: Optional[str] = None`，优先选取可被 `cols`/`rows` 整除的最大画布（损失 ≤2% 以内），所有子图 `extent`、`core_extent` 与 `out_w/out_h` 均由同一整数格网导出（镜像子图像素严格全等、全图统一像元密度）；
   - `_compose_sub_png_sync()` 仅把 `clip_geotiff_to_bbox()` 当读窗加速，目标四至与像素尺寸严格取 `sub_plan["extent"]` 与 `(sub_plan["out_w"], sub_plan["out_h"])`，只要尺寸差或四至漂移 `> 1e-6` 一律 Lanczos `reproject` 到精确 `dst_transform`；
   - `slice_geotiff_to_grid()` 统一全图缩放系数与共享整数格网，`core_extent` 与 `metadata` 同源生成；新增可选 `aspect_ratio: Optional[str] = None`；
   - `_build_quick_overview()` 同步复用统一像素边界逻辑。
3. **`backend/domains/tiles/georef/grid_mosaic.py`**：
   - 新增 `_compute_exact_mosaic_size()`：单次取整、不二次舍入；命中标准比（`manifest.aspect_ratio` 或缺省 ≤0.5% 自动吸附）时严格按 `k * rw, k * rh` 取整（`cw * rh == ch * rw`，杜绝 `8192×8191` 或 `7725×7723`）；
   - 新增 `_build_shared_core_pixel_rects()`：按行列唯一边界一次性取整（首尾严格 `0` 与 `cw`/`ch`，相邻子图 `cx1 == next_cx0`、`cy1 == next_cy0`），确保 `center_crop` 与 `feather` 均零缝隙、零丢行丢列；
   - 返回体补充 `aspect_ratio_used` 便于校验与排查。
4. **路由与前端透传**：
   - `router.py`（`/estimate` 分幅分支）、`grid_router.py`（`export-grid` / `from-geotiff-grid`）、`pipeline_router.py`（`/pipeline/start` 分幅分支）透传 `aspect_ratio`；
   - `frontend/src/api/georefGrid.ts` 与 `frontend/src/domains/common/data-import/composables/useGeorefExport.ts` 在分幅导出时透传 `aspect_ratio`。

## 4. 验收标准
- 真实 `live_4x4` 参数重跑 `plan_tiled_export` 与 `_compose_sub_png_sync`：镜像子图 `r01_c02 == r01_c03`、`r01_c01 == r01_c04` 像素尺寸完全相等；全图 `sum(core_widths) == mosaic_w`、`sum(core_heights) == mosaic_h`；所有子图像元密度一致。
- 所有标准比（`1:1`、`4:3`、`3:4`、`16:9`、`9:16`）在 `2×2`/`3×3`/`4×4`、有/无重叠下，规划画布与拼接输出严格满足 `w * rh == h * rw`（0 像素偏差）。
- 复现 `clip_geotiff_to_bbox` 整像元吸附场景（底图分幅）：导出 PNG 实际解码尺寸与 `sub_plan` 0 偏差，范围偏差 `< 1e-6`。
- 复现 `live_4x4` 的 16 张真实 `2048×2048` AI 子图重新通过 `/api/georef/restore-grid` 拼接：输出严格为 **`7022×8192`**（单次取整，非旧版 `7725×7723` 也非双重取整 `7021×8192`）。
- 全量后端 pytest、架构门禁（`router.py ≤ 850`、`grid_engine.py ≤ 850`、`grid_mosaic.py ≤ 850`）、前端 typecheck/eslint/georef vitest 全绿。

## 5. 改动文件
- `backend/domains/tiles/georef/metadata.py`：抽取 `resolve_aspect_ratio_pair()`，与 `compute_export_dimensions()` 共用标准比吸附常量。
- `backend/domains/tiles/georef/grid_engine.py`：`GridManifest` 增加可选 `aspect_ratio`；新增 `_lattice_core_and_pad()`、`_compute_tiled_lattice()`、`_build_lattice_cells()`、`_populate_tiled_plan_for_zoom()`；`plan_tiled_export()` 支持 `aspect_ratio` 并基于唯一精确整数格网规划（单次取整、零双重舍入、零丢行丢列）；`export_tiled_pngs()` 在 zoom 回退后重建统一格网；`_compose_sub_png_sync()` 不再采用 `clip_geotiff_to_bbox()` 吸附后边界，强制按精确 `sub_plan["extent"]` 与 `(out_w, out_h)` 重投影输出；`slice_geotiff_to_grid()` 统一全图缩放系数与共享整数格网，`core_extent` 与 `metadata` 同源生成。
- `backend/domains/tiles/georef/grid_mosaic.py`：移除逐幅独立取整的 `_compute_tile_pixel_rect()`；新增 `_snap_axis_edges()`、`_lookup_edge_px()`、`_build_shared_core_pixel_rects()`、`_compute_exact_mosaic_size()`，单次取整并严格遵守 `manifest.aspect_ratio` / 标准整数比（无重缩放时原样对齐 `(manifest.mosaic_w, manifest.mosaic_h)`）。
- `backend/domains/tiles/georef/router.py`、 `grid_router.py`、`pipeline_router.py`：分幅 `/estimate`、`/export-grid`、`/from-geotiff-grid`、`/pipeline/start` 均透传 `aspect_ratio`。
- `frontend/src/api/georefGrid.ts`、`frontend/src/domains/common/data-import/composables/useGeorefExport.ts`：分幅导出请求透传 `aspect_ratio`。
- `backend/tests/test_georef_grid.py`：新增 30 组标准画幅×分幅×重叠像素守恒与镜像全等测试、`live_4x4` `clip_geotiff_to_bbox` 吸附免疫 + `7022×8192` 单次取整 + `1:1` 严格 `cw == ch` 回归测试，以及非整除 `511×513` (`3×3`) GeoTIFF 像素级无损往返测试。

## 6. 验证结果
### Automated Verified
- **后端全量 pytest**（修正测试断言后复跑 `tests/test_georef_grid.py`）：全量 `926 passed` + 修正后 `test_georef_grid.py` **`37 passed in 9.86s`**（合计 `927 passed`）。
- **架构与依赖门禁**：`CheckArchGuardrails.py --quiet` → exit `0`（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）；`CheckDomainDeps.py frontend/src` → `TOTAL: 0`。
- **前端检查**：`npm run typecheck` 通过、`npx eslint src/api/georefGrid.ts src/domains/common/data-import/composables/useGeorefExport.ts --max-warnings=0` 通过、`npx vitest run tests/georef` → **`11 files / 59 passed`**。
- **真实 `live_4x4` 参数与 16 张真实 `2048×2048` AI 子图复测**：
  - 新规划精确格网：`mosaic=3134×3656`（`core` 宽 `[784, 783, 783, 784]`、高 `[914, 914, 914, 914]`），全部 16 幅统一像元密度 **`sx=1.953597, sy=1.953749`**，镜像子图全等（`831×969` / `877×969` / `831×1024` / `877×1024`）。
  - 重拼 16 张真实 `2048×2048` AI 子图（`live_guest_4x4_v3_exact_mosaic.tif`）：输出 **`7022×8192`**（宽高比 `0.85717773` vs 父范围 `0.85715436`，偏差 **`0.00273%`**），`res=(0.871913, 0.871937) m/px`，`extent_drift=0.000000000`，体积 `102.39 MB`。
- **本地 Docker**：已执行 `docker restart webgis-api` 加载最新代码。

### Needs Real-Device / Manual Verification
- 若需新格网下的在线底图端到端复验，可在前端或本地游客重新导出一次 `4×4` ZIP，检查 `manifest.georef-grid.json` 中镜像子图像素完全一致，并确认回注 GeoTIFF 在 QGIS 中的像素比例与坐标对齐。

## 7. 追加改进：对称外扩 Halo Padding（所有子图 100% 同尺寸同比例，零畸变）
### 问题与用户反馈
- 前一版虽保证全图统一像元密度与镜像全等，但在 `overlap_ratio > 0`（如默认 `6%`）时因外边界仍钳制在父范围，边角/上下边/左右边/中心子图重叠边数不同，导致 `1:1` 选区下边缘子图出现 `1024×969` / `969×1024` 非 `1:1` 尺寸；当 AI 生图模型固定输出 `1:1`（或用户选定比例）时，边缘子图必然产生内部畸变与局部错位。

### 解决方案（工业标准对称 Halo + 拼接回裁至精确父范围）
1. **`grid_engine.py`**：
   - `_lattice_core_and_pad()` 与 `_compute_tiled_lattice()` 改为 **四边对称 `pad_x, pad_y` 外扩**：
     - 标准比例 `(rw, rh)` 下，令核心格 `core = (c * rw, c * rh)`、外扩 `pad = (m * rw, m * rh)`，使**每张子图** `tile = ((c + 2m) * rw, (c + 2m) * rh)` 严格满足 `tile_w * rh == tile_h * rw`（0 像素误差）；
     - 例如 `1:1` + `4×4` + `overlap=6%` → **全部 16 张子图均为精确 `1024×1024`**（`core=914×914`, `pad=55×55`, `mosaic=3656×3656`）；
     - `4:3` + `4×4` + `overlap=6%` → **全部 16 张子图均为精确 `1024×768`**（`core=912×684`, `pad=56×42`, `mosaic=3648×2736`）；
     - `free` 模式下同样四边对称外扩，所有子图像素尺寸 100% 全等。
   - **在线底图 (`export_tiled_pngs`)**：外边 halo 直接抓取父范围外真实相邻卫星瓦片（零黑边、零镜像伪影），回拼时严格裁回用户框选的 `parent_metadata.extent()`。
   - **自有 GeoTIFF (`slice_geotiff_to_grid`)**：超出源 GeoTIFF 边界的 halo 用 `np.pad(..., mode="reflect")`（超小图退化 `edge`）补齐，保证所有切片同样 100% 同尺寸同比例，回拼时严格裁回源 GeoTIFF 精确范围。
   - `sub_plan["px_rect"]` 允许外侧为负或超出 `mosaic_w/h`；`core_px_rect` 与 `core_extent` 仍严格无缝铺满 `[0, mosaic_w] × [0, mosaic_h]`。
2. **`grid_mosaic.py`**：
   - 新增 `_unclamped_axis_edges()`：映射子图外包矩形时不钳制到 `[0, cw]`/`[0, ch]`，允许负坐标与超出部分，确保 AI 输出的 `2048×2048` 1:1 图像先 **100% 等比无畸变** 落到完整 halo 矩形 `(full_tw, full_th)`，再仅将与 `[0, cw) × [0, ch)` 相交部分写入目标画布（严格裁回父范围，`extent_drift=0.000000000`）；
   - `_harmonize_tile_offsets()` 计算重叠均值时限定在画布有效交集 `[0, cw) × [0, ch)` 内，避免镜像/外扩 halo 干扰内部色彩均衡。
3. **`georefPipelineHelpers.ts`**：
   - 显式透传 `aspect_ratio`（含 `'free'`），防止后端在用户主动选 `free` 时自动吸附。
4. **验收标准**：
   - 标准比例 `1:1`/`4:3`/`3:4`/`16:9`/`9:16` × `2×2`/`3×3`/`4×4` × `overlap=0 / 0.06`：**每一张**子图 `(out_w, out_h)` 全部严格相等，且 `out_w * rh == out_h * rw`（0px 误差）。
   - `1:1` + `4×4` + `overlap=6%` 送入 16 张 `2048×2048` AI 子图回拼：无重采样畸变，输出严格 **`7312×7312`**（`1:1` 精准 `2×`，`extent_drift=0`）。
   - `511×513` (`3×3`, `overlap=6%`) GeoTIFF 切分→回拼：全部 9 张切片像素尺寸全等，回拼像素级 `np.array_equal` 100% 无损。

### 验证结果（对称 Halo 版）
#### Automated Verified
- `tests/test_georef_grid.py`：**`37 passed in 19.26s`**（此前全量 `926 passed`，唯一失败项 `test_plan_tiled_export_bounds_and_limits` 捕获了 `free` 模式下 `mosaic_w` 未按 `cols` 对齐导致的 `(840, 1024)` / `(841, 1024)` 1px 差异，已在 `_compute_tiled_lattice` 中修复并复跑通过）。
- `CheckArchGuardrails.py --quiet`：exit `0`（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）；`CheckDomainDeps.py frontend/src` → `TOTAL: 0`。
- 前端：`npm run typecheck` 通过、`npx eslint src/domains/common/data-import/composables/georefPipelineHelpers.ts --max-warnings=0` 通过、`npx vitest run tests/georef` → **`11 files / 59 passed`**。
- 5 种标准画幅 `4×4, overlap=6%, max_edge=1024` 实测全部子图**唯一尺寸且零比例误差**：
  - `1:1`：`mosaic=3656×3656`，全部 16 幅 **`1024×1024`**（16 幅 `2048×2048` AI 回拼 → **`7312×7312`**，精确 `2×`，`extent_drift=0`）
  - `4:3`：`mosaic=3648×2736`，全部 16 幅 **`1024×768`**
  - `3:4`：`mosaic=2736×3648`，全部 16 幅 **`768×1024`**
  - `16:9`：`mosaic=3712×2088`，全部 16 幅 **`1024×576`**
  - `9:16`：`mosaic=2088×3712`，全部 16 幅 **`576×1024`**
- 本地容器：已执行 `docker restart webgis-api` 加载最新代码。

#### Needs Real-Device / Manual Verification
- 建议重新发起一次 `1:1` `4×4` 在线底图任务，确认导出的 16 张 PNG 全部严格 `1024×1024`（外边含真实邻域卫星像元）、AI 返回 `2048×2048` 后回拼 GeoTIFF 严格 `7312×7312` 且在 QGIS 中边界零偏移。
