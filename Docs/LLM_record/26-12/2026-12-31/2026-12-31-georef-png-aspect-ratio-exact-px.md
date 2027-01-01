# 2026-12-31 修复后端导出 PNG 画幅像素差 1px Bug（精确比例对齐）

## 1. 问题现象与用户反馈
- 用户在指定标准比例（如 `1:1`、`4:3`、`3:4`、`16:9`、`9:16`）导出 PNG 时，后端生成的 PNG 实际像素常差 1 像素（例如 `768×767` 而非 `768×768`）。
- AI 生图模型会输出严格标准比例（如 `768×768`），导致坐标回注时发生像元比例拉伸和地理范围偏差；大范围低缩放层级下 1 像元可能对应数公里，误差显著。

## 2. 根因分析
1. **整像元裁剪污染地理范围与宽高比**：
   - `georef_engine._compose_exported_png_sync()` 先调用 `clip_geotiff_to_bbox(tif_path, bbox4326)`。
   - `clip_geotiff_to_bbox()` 对源瓦片栅格使用 `floor`/`ceil` 吸附到整像元，导致裁剪后的 `src.bounds` 在 X/Y 方向各不对称外扩 0~1 个源像元（`native_w`/`native_h` 可能出现 `768×767` 等差 1px 偏移）。
   - `_compose_exported_png_sync()` 随后**直接采用裁剪后的 `src.bounds`（`width_m`/`height_m`）和 `max(native_w, native_h)` 重算输出像素宽高**，并丢弃了 `plan_export()` 基于精确 `bbox4326` 计算的边界与尺寸；若 `(out_w, out_h) == (native_w, native_h)` 还会跳过 `reproject`，直接输出带裁剪外扩偏移的影像与元数据。
2. **输出尺寸未按标准整数比约束**：
   - `plan_export()` 与 `_compose_exported_png_sync()` 仅用 `round(out_long * dim / max_dim)` 取整；当 `bbox` 经前端 `toFixed(6)` / `mercatorToLonLat` ↔ `transform_bounds` 往返出现 0.05%~0.5% 浮点舍入漂移，或 `out_long` 不是 `max(rw, rh)` 的整数倍时，就会出现 `768×767`、`1024×767`、`1024×1023`。
3. **画幅比例参数未透传至后端**：
   - `router.py` 的 `/estimate` 与 `/export` 未接收 `aspect_ratio`；
   - `pipeline_router.py` 的 `/pipeline/start` 接收了 `aspect_ratio` 但直接丢弃（`_ = aspect_ratio`）；
   - 前端 `apiGeorefEstimate`、`apiGeorefExport`、`useGeorefExport` 与 `georefSkillExecutor` 未向 `/estimate`、`/export` 传递 `aspectRatio`。

## 3. 修复方案
1. **`backend/domains/tiles/georef/metadata.py`**：
   - 新增 `STANDARD_ASPECT_RATIOS`（`1:1`、`4:3`、`3:4`、`16:9`、`9:16`）、`parse_aspect_ratio_spec()` 与 `compute_export_dimensions()` 纯函数。
   - 规则：
     - 显式传入标准 `aspect_ratio` 且与 `bbox` 真实宽高比偏差 ≤ 5% 时，严格按整数倍 `k * rw, k * rh` 计算像素宽高（且 `<= max_edge`），保证 `out_w * rh == out_h * rw` 零误差；偏差 > 5% 时回退 `bbox` 实际比例避免静默拉伸。
     - 未传 `aspect_ratio`（`None`/`""`）时，若 `bbox` 比例距任一标准比 ≤ 0.5%，自动吸附到该标准整数比，消除浮点/序列化舍入造成的 1px 偏移。
     - 显式传 `free` 时严格基于精确 `bbox` 宽高比计算，不强制吸附。
     - 非法 `aspect_ratio` 字符串抛 `ValueError`（400）。
2. **`backend/domains/tiles/georef/georef_engine.py`**（保持 ≤ 850 行架构门禁）：
   - `plan_export()` 新增 `aspect_ratio: Optional[str] = None`，复用 `compute_export_dimensions()` 计算精确 `out_w/out_h` 并写入 `plan["aspect_ratio"]`，`resolution_m` 对齐最终输出像素口径。
   - `_compose_exported_png_sync()`：`clip_geotiff_to_bbox()` 仅保留为读取窗口加速步骤；目标地理范围严格取精确 `plan` 边界（`x0/y0/width_m/height_m`，缺失时由 `bbox4326` 现算），按 `actual_zoom` 原生分辨率调用 `compute_export_dimensions()` 计算精确 `out_w/out_h`；只要尺寸不同**或**源/目标四至偏差 > `1e-6`，一律 `reproject(..., resampling=Resampling.lanczos)` 到精确 `dst_transform`；写入 PNG 的 `metadata` 同样使用精确边界与精确像素宽高。
3. **`backend/domains/tiles/georef/router.py` & `pipeline_router.py`**：
   - `/estimate`、`/export`、`/pipeline/start` 均透传 `aspect_ratio` 给 `plan_export()`。
4. **前端透传**：
   - `frontend/src/api/georef.ts`：`apiGeorefEstimate` 与 `apiGeorefExport` 支持可选 `aspect_ratio`。
   - `frontend/src/domains/common/data-import/composables/useGeorefExport.ts` 与 `frontend/src/domains/common/chat/skills/georefSkillExecutor.ts`：向 `/estimate` 与 `/export` 透传当前 `aspectRatio`。

## 4. 验收标准
- `1:1`、`4:3`、`3:4`、`16:9`、`9:16` 在 `1024/1536/2048` 档及 zoom 回退（如 `out_long ≈ 768`）下，`out_w * rh == out_h * rw` 严格成立。
- 复现 `clip_geotiff_to_bbox` 整像元吸附产生 `768×767` 的场景：修复后导出 PNG 实际解码尺寸严格为 `768×768`，`metadata.extent()` 与请求 `bbox` 的 EPSG:3857 范围误差 `< 1e-6`，回注 `restore_geotiff` 后 `aspect_warning=False` 且 `sx == sy`。
- `free` 模式不受强制吸附影响，且同样消除 `clip_geotiff_to_bbox` 边界偏移。
- 后端 pytest、架构门禁、前端 typecheck/eslint/相关 vitest 全绿。

## 5. 改动文件
- `backend/domains/tiles/georef/metadata.py`：新增 `STANDARD_ASPECT_RATIOS`、`parse_aspect_ratio_spec()`、`compute_export_dimensions()`。
- `backend/domains/tiles/georef/georef_engine.py`：`plan_export()` 支持 `aspect_ratio` 并复用 `compute_export_dimensions()`；`_compose_exported_png_sync()` 不再使用 `clip_geotiff_to_bbox()` 整像元吸附后的 `src.bounds`，改为按精确 `plan` 四至与 `actual_zoom` 下的精确像素宽高重投影输出（尺寸差或边界漂移 > `1e-6` 均执行 Lanczos 重投影）。
- `backend/domains/tiles/georef/router.py`：`/api/georef/estimate` 与 `/api/georef/export` 接收并透传 `aspect_ratio`。
- `backend/domains/tiles/georef/pipeline_router.py`：`/api/georef/pipeline/start` 透传 `aspect_ratio` 给 `plan_export()`。
- `frontend/src/api/georef.ts`：`apiGeorefEstimate`、`apiGeorefExport` 增加可选 `aspect_ratio` 参数。
- `frontend/src/domains/common/data-import/composables/useGeorefExport.ts`：向 `/estimate` 与 `/export` 透传 `aspectRatioId.value`。
- `frontend/src/domains/common/chat/skills/georefSkillExecutor.ts`：向 `apiGeorefEstimate` 透传 `aspectRatio`。
- `backend/tests/test_georef_aspect_ratio.py`：新增回归测试（复现 `768×767` 整像元吸附 bug、验证 5 种标准比 × 三档清晰度、zoom 回退、浮点漂移自动吸附、`free` 模式、非法值 400、路由透传及回注 `sx == sy` 零偏移）。

## 6. 验证结果
### Automated Verified
- 后端 pytest（`test_georef_aspect_ratio.py`、`test_georef_zoom_fallback.py`、`test_georef_pipeline.py`、`test_georef_restore_endpoints.py`、`test_georef_restore_alpha.py`、`test_georef_from_geotiff.py`）：**50 passed**；另 2 条导入 `app.py` 的 CORS 测试失败（`test_cors_exposes_new_georef_headers`、`test_cors_exposes_alpha_preserved_header`），根因是主会话并发编辑中的 `grid_engine.py:72` 存在 `ImportError: cannot import name '_classify_upstream_failure' from 'domains.tiles.georef.upstream_errors'`，与本次修复无关。
- `CheckDomainDeps.py frontend/src`：`TOTAL: 0`。
- `CheckArchGuardrails.py --quiet`：`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23`；`georef_engine.py` 未超限（非空行 760）；唯一 FAIL 为主会话并发编辑中的 `grid_engine.py (1115)`，未越权修改。
- 前端：`npm run typecheck` 通过、`npx eslint src/api/georef.ts src/domains/common/data-import/composables/useGeorefExport.ts src/domains/common/chat/skills/georefSkillExecutor.ts --max-warnings=0` 通过、`npx vitest run tests/georef tests/chat/georefSkill.test.ts` **11 files / 56 tests passed**。

### Needs Real-Device / Manual Verification
- 实际在线底图导出 `1:1` / `4:3` / `16:9` PNG 后检查下载图像宽高比与 AI 生图回注后在 QGIS 中的边界对齐情况。
