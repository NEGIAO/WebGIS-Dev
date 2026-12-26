# AI 影像地理重建矢量化：全图无缝分区模式（消除类别间白缝）

- **日期**：2026-12-26
- **状态**：已完成

## 实施说明

- 无缝分区模式下 `extract_seamless_geometries()` 强制 `keep_holes=True`（因岛洞本身是另一类别的独立面，移除内环会导致母面覆盖岛面产生重叠）。
- 将 `is_seamless_partition_active`、`assign_class_labels_chunked`、`sieve_seamless_label_map`、`extract_seamless_geometries` 均集中于 `backend/domains/tiles/georef/vectorize_seamless.py`，并登记至 `Docs/Guide/backend-structure.md`，保持 `vectorize_engine.py` 严格满足 `PY>850=2/2` 架构门禁。

## 验证结果

### Automated Verified
- `cd backend && uv run pytest tests/test_georef_vectorize.py -q`：`18 passed`
  - 新增 `test_rgb_direct_seamless_partition_eliminates_gaps_and_overlaps`：6 类 + 2px 抗锯齿过渡色带 + 嵌套岛洞 + 1px 孤立杂点 + `smooth_contour=True, simplify_px=0.8`，断言 `sym_diff.area <= full_poly.area * 1e-9` 且 `abs(union.area - sum_area) <= union.area * 1e-9` 且全部 `is_valid`。
- `cd frontend && npm run typecheck`：通过（0 errors）
- `npx eslint ... --max-warnings=0`：通过（0 warnings, 0 errors）
- `npx vitest run tests/georef/georefVectorizeWorkflow.test.ts tests/georef/georefStudioPanel.test.ts`：`19/19 passed`（新增 `landCoverClassify` 预设开启 `seamless: true`、单类提取预设保持 `false` 断言）。
- `python Scripts/CheckArchGuardrails.py --quiet`：通过（FE SCC=0, BE SCC=0, barrels=7/7, inlineVue>150=0, PY>850=2/2）
- `python Scripts/CheckStructureTree.py --quiet`：后端结构树 205/205，漏登记 0，幽灵条目 0
- `python Scripts/CheckDocumentation.py --quiet` / `CheckDomainDeps.py` / `CheckVueParadigm.py` / `CheckUiConventions.py`：全部通过

### Needs Real-Device / Manual Verification
- 使用用户上传的 6 类 AI 土地利用分类图重新执行「AI 影像地理重建 → 4 矢量化」（确认高级设置中「无缝全图分区」已自动勾选），放大至 `1:1,318` 观察黄/红、绿/红、蓝/绿、紫/黄及橙色斑块边界，确认白色细缝彻底消失。

## 背景与根因

用户使用「土地利用分类（6 类）」预设生成无缝全图分类图后，点击矢量化得到的结果在相邻类别边界（黄/红、绿/红、蓝/绿、紫/黄等）普遍出现白色细缝。

排查定位出三处叠加根因：

1. **前端缺少无缝分区语义参数**（`useGeorefVectorize.ts` + `georefVectorizeUtils.ts` + `api/georef.ts`）：
   - `landCoverClassify` 预设仅下发 `mode: 'rgb_direct'`、`color_tolerance: 32`、`morph_clean: false`、`smooth_contour: true`、`simplify_px: 0.8`，未表达「6 类共同无缝划分全图、无背景类」的语义。
2. **像素分类容差硬截断产生边界空隙**（`vectorize_engine.py` `_build_label_map`）：
   - 抗锯齿/JPEG 压缩产生的 1–2 px 过渡色（如蓝绿交界）到任一类别欧氏距离均 > 32，被 `min_dist_sq <= tol_sq` 置为 `0`（背景空隙）。
3. **逐要素独立平滑与抽稀撕裂共享边界**（`vectorize_engine.py` `vectorize_raster`）：
   - 每个面要素单独执行 `smooth_ring_taubin` + `simplify(simplify_px)`，相邻多边形的共享边被两次独立处理、拐角锁定与顶点数不一致，拉出白色缝隙与轻微重叠。
   - 同时，在 `shapes()` 之后按 `min_area_m2` 跳过碎面也会在母多边形内部留下白洞。

## 设计方案

1. **新增后端无缝拓扑共享弧模块 `backend/domains/tiles/georef/vectorize_seamless.py`**（同步登记 `Docs/Guide/backend-structure.md`，保持 `vectorize_engine.py` 低于 `PY>850` 门禁）：
   - `sieve_seamless_label_map()`：按 `min_area_m2` / 像素面积在像素空间执行 `sieve(mask=opaque_mask, connectivity=4)`，让碎斑被邻接主类吞并而非挖洞。
   - `extract_seamless_geometries()`：
     - 用 `shapes(connectivity=4)` 提取整数格点环；
     - 展开共线单位边并构建无向邻接图，识别度 ≠ 2 的拓扑节点与图像四角为锁定节点；
     - 将所有外环与内环拆解为唯一规范化无向弧（含无节点闭环岛洞统一旋转定序）；
     - 每条唯一弧**仅平滑与抽稀一次**（端点严格固定，开弧采用受限位移平滑 + `LineString.simplify`，闭环采用锁角平滑 + 保拓扑抽稀），两侧多边形共享同一套反向顶点坐标；
     - 若某多边形重组后非法，则将其关联的所有弧同步回退为原始格点弧并迭代复检，**保证零缝隙、零重叠、100% 合法几何**。
2. **后端契约与引擎接入**（`backend/domains/tiles/georef/vectorize_engine.py`）：
   - `VectorizeConfig` 新增 `seamless: bool = False`。
   - 当 `config.seamless` 为 `True` 且 `mode in ("rgb_direct", "color_classes")` 且 `len(config.classes) >= 2` 且 `not config.background_colors` 时：
     - `_build_label_map()` 对所有不透明像素按最近类别原型分配，不做容差置 `0`；
     - `vectorize_raster()` 走 `sieve_seamless_label_map()` + `extract_seamless_geometries()`，且不在 `shapes()` 后因 `min_area_m2` 丢弃多边形挖洞。
   - 单目标 Chroma-Key 提取（如仅提道路/建筑/水体/植被）保持 `seamless=False`，行为不变。
3. **前端参数、预设联动与 UI 开关**：
   - `frontend/src/api/georef.ts`：`GeorefVectorizeConfig` 新增 `seamless?: boolean`。
   - `frontend/src/domains/common/data-import/utils/georefVectorizeUtils.ts`：`buildVectorizeConfigPayload` 透传 `seamless`。
   - `frontend/src/domains/common/data-import/composables/useGeorefVectorize.ts`：新增 `seamless` ref；`landCoverClassify` 预设自动置 `true`，其余预设置 `false`。
   - `frontend/src/domains/common/data-import/components/GeorefVectorizeWorkbench.vue` 与中英文 locale：高级设置区新增「无缝全图分区」开关与说明。

## 验收标准

- 双色/六色无缝测试图（含 2 px 抗锯齿过渡色带与孤立岛洞）：启用 `seamless=True` 后：
  - 所有不透明像素 100% 被分配，总矢量化面积等于影像面积（零白缝、零重叠、对称差面积 ≈ 0）；
  - 含 `smooth_contour=True` 和 `simplify_px > 0` 时，相邻多边形共享边界仍严格零缝隙、零重叠；
  - 所有输出要素几何 `is_valid`。
- 前端 `landCoverClassify` 预设提交请求载荷中含 `seamless: true`；单类提取预设含 `seamless: false`。
- 前后端相关测试、typecheck、eslint 与仓库门禁全部通过。

## 涉及文件

- `backend/domains/tiles/georef/vectorize_seamless.py`（新增）
- `backend/domains/tiles/georef/vectorize_engine.py`
- `Docs/Guide/backend-structure.md`
- `backend/tests/test_georef_vectorize.py`
- `frontend/src/api/georef.ts`
- `frontend/src/domains/common/data-import/utils/georefVectorizeUtils.ts`
- `frontend/src/domains/common/data-import/composables/useGeorefVectorize.ts`
- `frontend/src/domains/common/data-import/components/GeorefVectorizeWorkbench.vue`
- `frontend/src/locales/zh-CN/misc.ts`
- `frontend/src/locales/en-US/misc.ts`
- `frontend/tests/georef/georefVectorizeWorkflow.test.ts`
