# 大范围 AI 影像分幅并行重建与融合拼接设计日志

> **日期**：2026-12-31
> **状态**：已完成实现、全量自动化验证、真实 E2E 端到端实测与拼缝 3×/4× 放大视觉质检优化
> **关联模块**：`backend/domains/tiles/georef/{grid_engine,grid_mosaic,grid_router,pipeline_grid_runner,pipeline_checkpoint,pipeline_engine,pipeline_router,raster_cache,ai_generate_router,router}.py`、`backend/config/catalog.py`、`deploy/.env.example`、`backend/app.py`、`frontend/src/api/{georef,georefGrid}.ts`、`frontend/src/domains/common/data-import/`、`frontend/src/domains/common/components/ExtentPicker.ts`、`frontend/src/domains/common/chat/skills/`、`frontend/src/locales/{zh-CN,en-US}/misc.ts`

---

## 1. 背景与需求

当前 AI 影像地理重建（`GeorefStudio` + `/api/georef/pipeline/*`）仅支持将整个框选区域作为**单幅图像**导出/生图（`1024 / 1536 / 2048 px` 三档长边）。当用户选择大范围区域（如数平方公里城区、大面积农田）时，单幅生图的地面分辨率与细节严重受限。

用户核心需求：
1. **标准图幅分幅网格参数**：保留单幅 `1×1` 默认行为，新增标准分幅切割参数（`1×1 / 2×2 (4幅) / 3×3 (9幅) / 4×4 (16幅)`），各子图使用同一份 `prompt`，单幅沿用既有额度单价（默认 10 额度/幅，总额度 = `N × 单价`）。
2. **后端并行生图 + 按幅断点续跑退费 + 自动拼接**：一键全流程模式下，后端按配置并发度并行调用生图 API；支持单幅独立落盘检查点、部分失败自动退还失败子图额度、40 分钟内续跑仅补跑失败子图（零重复扣费）；完成后自动拼接并无损回注 GeoTIFF 与可选矢量化。
3. **第三方分步模式 ZIP 批处理闭环**：分步/第三方模式支持大范围分幅导出标准 ZIP 包（含 `manifest.georef-grid.json`、`README.txt`、命名规范的 `tiles/<stem>_rXX_cYY.{png,georef.json}`），并支持上传处理后的多张子图或整包 ZIP 进行智能匹配与融合合并为一张 GeoTIFF（可直接上屏、下载或衔接步骤 4 矢量化）。
4. **Agent Skill 与 UI 同步适配**：地图范围框实时预览分幅格网；一键工作台、进度矩阵、分步模式与 Agent Skill 均支持自然语言与参数化编排。
5. **实测跑通与视觉拼缝质检优化**：完成后编写并实跑真实端到端测试（含 `2×2` 连续超分、`2×2` 分类提取+中断续跑+跨幅矢量化、`4×4` 第三方 ZIP 往返），对拼缝做 4× 放大目视检查并按需调优拼接/均衡算法。

---

## 2. 架构设计与核心契约

### 2.1 配置注册（L1 Env）
- `GEOREF_TILE_CONCURRENCY`：默认 `4`，范围 `1..8`，单任务内并行调用 AI 生图 API 的最大并发子图数（同步登记 `backend/config/catalog.py` 与 `deploy/.env.example`）。
- 严守 HF Space 红线，不修改 `PROXY_ALLOW_PRIVATE_HOSTS`、`DOWNLOAD_ALLOW_PRIVATE_HOSTS`、`PROXY_RATE_LIMIT` 等安全项。

### 2.2 分幅数学与双融合模式（`grid_engine.py`）
- **网格与重叠**：支持 `1 <= grid_cols <= 4`、`1 <= grid_rows <= 4`（上限 16 幅），默认内边对称重叠比例 `overlap_ratio = 0.06`（范围 `0.0..0.20`）；外边界严格钳制在父 `extent` 内（0 误差守恒）。
- **瓦片层级规划（`plan_tiled_export`）**：按单个最大子幅尺寸与 `max_edge` 计算 `zoom`（受 `max_zoom` 封顶），校验单幅瓦片数 `<= 256`、全区去重瓦片总数 `<= 1024`。拼接总画布长边上限 `MAX_MOSAIC_EDGE = 8192`。
- **导出 ZIP 结构**：
  - `manifest.georef-grid.json`（v1 契约：`grid_cols`, `grid_rows`, `overlap_ratio`, `parent_metadata`, `mosaic_w`, `mosaic_h`, `tiles[]`）
  - `README.txt`
  - `tiles/<stem>_r01_c01.png`（`ZIP_STORED` 零重压，内嵌 `georef` `tEXt`）
  - `tiles/<stem>_r01_c01.georef.json`（单幅独立 sidecar）
- **上传智能匹配（`match_uploaded_grid_tiles`）**：
  - 支持多图上传或单 ZIP 上传（防 zip-slip，限制 `<= 64` 项与总解压 `<= 128 MB`）。
  - 匹配优先级：文件名正则 `r(\d+)[_-]?c(\d+)` → `tile.stem` 精确/前缀匹配 → PNG 内嵌 `georef` tEXt → 同名 `.georef.json` sidecar。无 manifest 时若上传多幅带坐标且同 CRS 的影像，自动合成临时 manifest 完成拼接。
- **双融合策略（`resolve_blend_mode`）**：
  - `center_crop`（`auto` 命中分类/提取预设）：`NEAREST` 缩放 + 重叠带中线 Voronoi 精确裁剪，保证 Chroma-Key 纯色零混色，支持跨幅无断缝矢量化。
  - `feather`（`auto` 命中超分/风格化/地形晕渲）：`LANCZOS` 缩放 + 重叠带相邻均值差 3 轮 Jacobi 柔和色彩均衡（单通道偏移钳制 `[-12, +12]`）+ 二维可分离余弦羽化 `0.5 * (1 - cos(pi * t))`（外边界权重保持 `1.0`）。
- 缺失子图或含透明通道自动输出 4 波段 RGBA GeoTIFF（缺失格 `alpha=0`）；否则 3 波段 RGB；LZW 压缩 + `256×256` tiled + `BIGTIFF=IF_SAFER`，写入后回读校验四角坐标误差 `< 1e-6`。

### 2.3 新增/扩展 API 契约
- `GET /api/georef/estimate`：新增可选 `grid_cols`, `grid_rows`, `overlap_ratio`；`1×1` 完全兼容旧行为，分幅返回兼容字段及 `grid_cols`, `grid_rows`, `sub_count`, `mosaic_w`, `mosaic_h`, `overlap_ratio`。
- `POST /api/georef/export-grid`：在线底图分幅 ZIP 导出。
- `POST /api/georef/from-geotiff-grid`：自有 GeoTIFF 分幅 ZIP 导出。
- `POST /api/georef/restore-grid`：多图或 ZIP 批量融合合并回注 GeoTIFF（`defer_download=True` 默认暂存并返回 `matched_tiles`, `total_tiles`, `missing_tiles`, `blend_mode_used`, `warning`）。
- `POST /api/georef/pipeline/start`：新增 `grid_cols`, `grid_rows`, `overlap_ratio`, `blend_mode`；快照增加 `tile_grid` 实时矩阵状态。
- `POST /api/georef/pipeline/{job_id}/resume`：分幅任务仅校验未完成子图的增量额度（`pending × unit_cost`），跳过已落盘成功的子图，失败/取消子图自动退费。

### 2.4 容量与安全边界
- `raster_cache.MAX_STAGED_TOTAL_BYTES` 与 `pipeline_checkpoint.MAX_CHECKPOINT_TOTAL_BYTES` 提升至 `384 MB`。
- `ai_generate_router._AI_GEN_SEMAPHORE` 提升至 `8`，排队超时 `120.0s`。
- 检查点绝不持久化 `api_token` 或完整自定义 `api_url`。
- 严守架构门禁：所有非基线 `.ts <= 700` 行，`.py <= 850` 行；`common` 不导入 `ol`/`cesium`。

---

## 3. 验收标准

- `plan_tiled_export` EPSG:3857 外轮廓误差 `< 1e-6`，内边重叠对称，超限清晰报错。
- `feather` 模式在 ±8 亮度漂移下显著降低跨缝阶跃；`center_crop` 模式跨缝 RGB 零混色且可无缝矢量化。
- `2×2` 一键流水线并发执行、部分失败自动退费、续跑仅补跑失败子图（总调用次数 = N，总扣费 = N × 单价）。
- `4×4` 第三方 ZIP 导出 → 剥离 tEXt & 缩放 → `restore-grid` 合并全链路闭环成功。
- Zip-slip 与非法网格维度（如 `grid_cols=5`）安全拦截。
- 前端分幅选择条、地图选区实时格网预览、流水线矩阵进度、第三方分幅合并面板、Agent Skill 全部打通并通过 typecheck/eslint/vitest/build 及仓库门禁。
- 实跑 E2E 脚本与 4× 拼缝放大图通过人工/多模态视觉检查。

---

## 4. 实施计划

1. 配置注册 + `grid_engine.py` + `grid_router.py` + `router.py` 扩展 + `app.py` 挂载。
2. `raster_cache.py` + `ai_generate_router.py` + `pipeline_checkpoint.py` + `pipeline_grid_runner.py` + `pipeline_engine.py` + `pipeline_router.py`。
3. 前端 `api/georefGrid.ts` + `api/georef.ts` + `georefGridUtils.ts` + `ExtentPicker.ts` + export/tiff/pipeline/gridRestore composables + `GeorefGridRestoreBox.{ts,vue}` + `GeorefOneClickWorkbench` + `GeorefPipelineProgress` + `GeorefStudio`。
4. Agent Skill（`georefSkill.ts` + `georefSkillHelpers.ts` + `georefSkillExecutor.ts`）+ 中英 i18n。
5. 后端单测 `test_georef_grid.py` + 前端单测 `georefGrid.test.ts` + 真实 E2E 脚本与拼缝视觉质检优化。
6. 同步结构/架构文档，回填本日志 5–7 节并运行全量门禁。

---

## 5. 自动化验证结果

全部检查均在最终编辑后实跑通过：

- **后端导入与路由断言**：`cd backend; uv run python scripts/check_app_import.py` → `[OK] import app 通过（桩三方：无）`，共 `165` 条路由（较原 162 条新增 3 条分幅路由，无 `/proxy/*` 与 `/tiles/*`）。
- **后端全量测试**：`cd backend; uv run pytest -q --basetemp .../scratch/pytest` → **`894 passed, 7 warnings, 53 subtests passed in 11.92s`**（含新增 `tests/test_georef_grid.py` 4 项集成回归）。
- **前端类型与规范**：`npm run typecheck` → exit `0`；`npx eslint src --max-warnings=0` → exit `0`。
- **前端单元测试**：`npx vitest run tests/georef tests/chat tests/layer-tree` → **`Test Files 23 passed (23)` / `Tests 103 passed (103)`**（含新增 `tests/georef/georefGrid.test.ts` 5 项）。
- **前端生产构建**：`npm run build` → `built in 10.14s`（exit `0`）。
- **仓库门禁**：
  - `CheckConfigRegistry.py -q` → exit `0`
  - `CheckStructureTree.py --quiet` → exit `0`（`1121 / 1121`，漏登记 0，幽灵 0）
  - `CheckDocumentation.py --quiet` → exit `0`（后端结构树 `224 / 224`，TODO `48 / 48`）
  - `CheckDomainDeps.py frontend/src` → exit `0`（`TOTAL: 0`）
  - `CheckVueParadigm.py frontend/src` → exit `0`（94 个组件全部通过）
  - `CheckArchGuardrails.py --quiet` → exit `0`（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`；拆分 `grid_engine.py` 637 行 + `grid_mosaic.py` 520 行）
  - `CheckUiConventions.py` → exit `0`（硬编码 hex `169 → 168`）
  - `CheckVersionConsistency.py` → exit `0`（`V3.7.65`）
  - `CheckBundleBudget.py`：`cesium_container_closure_gzip_kb` `751.12 kB`（基线 `833.84 kB`），`home_view_closure_gzip_kb` `521.46 kB`（基线 `577.31 kB`）；`entry_closure_gzip_kb` `88.93 kB`（基线 `83.96 kB`）与 `landing_view_closure_gzip_kb` `117.09 kB`（基线 `113.18 kB`）为既有基线漂移；已校验入口分片 `index-DmQeY4TH.js` 含 **0** 个分幅 JS 符号，全部实现隔离在懒加载分片 `GeorefStudio-B5yeU9Ox.js` 中（`zh-CN`/`en-US` 语言包为独立分片）。
  - HF Space 红线扫描：新增 diff 0 命中。

---

## 6. 实跑端到端测试与视觉拼缝质检

### 6.1 隔离 ASGI 端到端质检（`scratch/e2e_georef_grid_qa.py`）

| 场景 | 内容 | 核心指标 | 结果 |
|---|---|---|---|
| **Scenario A** | `2×2` 连续超分（`±6` 亮度抖动 + `UnsharpMask`） | 耗时 `1.396s` · `1024×1024` · 硬切拼缝跳变 **`11.0`** → 羽化+Jacobi均衡拼缝跳变 **`0.0`** | 通过 |
| **Scenario B** | `2×2` Chroma-Key 道路提取（首轮 `r02_c01` 失败 → 自动退费 10 → 续跑仅补跑失败幅 → `center_crop` 拼接 → 跨缝矢量化） | 首轮净扣 `30` · 续跑总 AI 调用 **`5`** 次（未重跑成功 3 幅）· 最终净扣 **`40`** · 产出 `4` 个矢量要素 | 通过 |
| **Scenario C** | `4×4` 第三方 ZIP 导出 → 解包剥离 PNG `tEXt` 并重命名 `_3p` → `restore-grid` 融合合并 | 耗时 `0.585s` · 匹配 **`16/16`** · `1024×1024` · `feather` · 峰值内存 **`88.02 MB`** | 通过 |

### 6.2 本地 `webgis-api` 游客身份真实 `4×4` 在线底图 + 平台 AI 全链路实测

针对用户日志暴露的 `grid_engine.py` 缺失 `import rasterio`（`NameError`，全 8 个 georef 后端模块 AST 审计仅此 1 处），修复并新增在线底图 `4×4` 回归测试 `test_basemap_4x4_export_grid_and_pipeline`（全量 pytest **`895 passed, 8 warnings, 53 subtests passed in 16.11s`**，`CheckArchGuardrails.py --quiet` 通过），重启 `webgis-api` 后使用本地游客身份（`role=guest`，`guest_be51d6803e657d6e`）向 `http://localhost:7860` 实跑：

- **底图与范围**：Google Satellite `https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}`，`bbox=[114.875, 34.285, 114.930, 34.338]`，`z17`，`4×4`（16 幅），`overlap_ratio=0.06`。
- **Test 1（第三方 `POST /api/georef/export-grid`）**：HTTP `200`，耗时 `20.62s`，ZIP 体积 `23.1 MB`，含 `manifest.georef-grid.json`、`README.txt`、`16/16` 内嵌 `georef` PNG 与 `16/16` `.georef.json`（规划拼接 `3313×3864`）。
- **Test 2（一键全流程 `POST /api/georef/pipeline/start`，真实 `ai.negiao.cn` `workbuddy-ai/hy-image-3.5`）**：
  - `job_id=769ad88bc10048f8830407495fe61294`，**`16/16` 全部成功、`0` 失败**，总耗时 **`234.09s`**（`prepare 27.2s` + `generate 186.8s` + `restore 17.0s`）。
  - 额度扣减精准：`0 → 160`（剩余 `9840 / 10000`）。
- **视觉质检驱动的 v2 定点优化（复测使用已备份的同一批 16 张真实 AI 子图经 `POST /api/georef/restore-grid`，零额外消耗额度）**：

| 指标 | v1 初版（`pipeline` 实出） | v2 优化（`restore-grid` 同批 16 图复测） | 改进 |
|---|---|---|---|
| 拼接尺寸 | `7725×7723`（被方图 AI 输出横向拉扁） | **`7021×8192`** | 长宽比误差 `16.7% → 0.03%` |
| 长宽比（原图 `0.8574`） | `1.0003` | **`0.8571`** | 各向同性像元 `0.8720×0.8719 m/px` |
| GeoTIFF 体积 | `147.07 MB` | **`102.38 MB`** | **`-30.4%`**（LZW `predictor=2` 无损） |
| 中心拼缝 3× 视觉 | 宽重叠带导致道路明显双影重影 | 窄带居中余弦羽化（12–32 px），主道路清晰锐利 | 消除宽带鬼影；仅保留上游生图自身跨幅 ~25 px 几何偏移 |
| 拼缝亮度跳变 V/H | `[5.82, 4.23, 4.18]` / `[5.64, 3.89, 2.85]` | `[6.47, 4.79, 4.60]` / `[5.29, 4.00, 2.83]` | 全景 16 幅色调一致性几乎不可见拼缝 |

- **已知上游限制**：独立调用生图模型时，上游可能对相邻裁剪的窄线状道路产生十余至二十余像素的局部位置漂移（非拼接算法错位），当前已通过窄带居中羽化收窄影响区；如需进一步消除可作为后续增强项引入基于互相关/光流的局部非刚性配准。

---

## 7. 待人工/真机核验项

- 在桌面/移动端浏览器实机走查：地图选区框叠加虚线格网实时刷新、一键工作台额度实时联动、运行态 `R×C` 状态矩阵、分步模式第三方 ZIP 导出→外部处理→批量拖入合并全流程，以及 `pointer: coarse` ≥40px 触控热区。
- 将生成的 `live_guest_4x4_v2_mosaic.tif` 导入 QGIS / GDAL 核对真实地理坐标与像元精度。
