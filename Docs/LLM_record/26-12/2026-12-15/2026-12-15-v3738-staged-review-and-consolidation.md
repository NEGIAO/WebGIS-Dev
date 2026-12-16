# V3.7.38 暂存区代码审查、缺陷修复与版本归并

## 日期与时间

- 2026-12-15 20:50–22:10（Asia/Shanghai）。
- 任务等级：L2（暂存区代码审查、缺陷修复、文档/版本/文件树同步；不新增架构、不改依赖）。
- 用户明确指令：按 `Docs/Force_command.md` 审查暂存区代码；将本批多次不规范的提交信息整合为唯一版本 **V3.7.38**；修复潜在 Bug；更新相关文档与文件树；输出本次 commit message。**禁止任何 Git 写操作**（不 add/commit/stash/reset/checkout），所有修复留在工作区供用户查看 `git diff` 与提交前复核。
- 追加指令（审查期间）：用户报告「导出的 3D Tiles ZIP 拖入三维场景后模型不对（不是源数据、位置不对）」，要求检查 3D 重建/回注与导入逻辑，确保导出格式携带并保持地理坐标。
- 规范依据：§0（用户当前指令优先于 §5 的逐任务递增，并明确禁止 Git 写操作）、§2.1（版本控制决策权归用户）、§2.5（审查顺带发现只记录不越权扩大）、§2.9（L2 跨文件改动附 Mermaid 图）、§4（SSOT）、§6（日志规范）、§7（DoD）、§8（交接块）。

## 问题分析

### 核心症状 → 根本原因 → 受影响模块

1. **版本口径分散**：暂存区 39 个文件（+2573/−89）混有两条过程版本线——过程 V3.7.38「Wayback 目录职责澄清与字段语义增强」、过程 V3.7.39「AI 影像地理重建扩展至 2D 矢量与 3D Blender 模型回注」，以及未单独记日志的「Wayback 瓦片网格点击查询」；README 三处与 CHANGELOG 四行/多条目口径不一致，HEAD 为 V3.7.37。影响版本 SSOT、`__APP_VERSION__` 注入与交接导航。
2. **暂存区缺陷（逐项复核结论）**：
   - **3D Tiles region 与变换失配**：`model3d_engine.py` 原按未旋转的影像幅面四至生成 `boundingVolume.region`，未计入 `heading_deg` 旋转、`canvas_fit` 缩放与 `altitude_m` 偏移，Cesium 视锥剔除在部分视角可能裁掉整个模型。
   - **GLB 节点遍历无防御**：节点 `children` 循环引用会无限递归；非法 `scene` 负索引未归一。
   - **矢量回注非有限数值**：`json.loads` 默认接受 `NaN`/`Infinity` 常量，超大坐标投影可溢出，输出不符合 RFC 7946 的 GeoJSON。
   - **非栅格回注误触发 TIFF 自动导入**：`GeorefStudio.restoreNonRaster` 仍 `emit('restore-ready')`，app 层 `handleGeorefRestored` 固定按 `image/tiff` 导入，会把 GeoJSON/ZIP 当 GeoTIFF 加载。
   - **下载阶段进度条卡满格**：`GeorefStudio` 回注下载拿不到 `Content-Length` 时只清 `total` 不清 `fraction`，进度条沿用上传阶段的 100%。
   - **模式化文案与状态残留**：回注按钮/处理中文案不随栅格/矢量/模型模式切换；切换模式未清空上一次栅格警告（`aspectWarning`/`downscaledWarning`/`alphaPreserved`）；`GeorefStudio.vue` 缺文件尾换行。
   - **Wayback 探测计时器泄漏**：`useMapTileGridOverlay.ts` 的 8 秒 `HEAD` 探测超时计时器在请求提前结束时未清理。
   - **用户报告的 3D 导入缺陷（追加）**：`/api/georef/restore-3d` 产出的 ZIP 本身正确（`model.glb` 与源 GLB 字节一致，`root.transform` 列主序 ENU→ECEF、`region` 由变换后 8 角点 ECEF→WGS84 求包络），但 `tilesetLoader` 导入后仍按普通 3D Tiles 走 `fitTilesetToTerrain()` 与 `applyOnImport → refitTilesetToTerrain()`：以 region 最低高为基底与地形配对，把 `tileset.modelMatrix` 整体平移（或逐顶点贴合位移），**覆盖了导出时的 `altitude_m`/经纬度位姿**，地形切换时还会再次重贴——表现为拖入 ZIP 后模型偏离导出坐标/被地形「搬走」或变形。
   - **存量测试失败（非暂存引入）**：HEAD 的 `tests/cesium/cloudRenderBudget.test.ts` 期望 `smooth.layer0Coverage=0.28`，实际 `0.20`（V3.7.36 提交态已存在），全量 Vitest 1 项失败。按 §2.5 不越权改云画质参数，仅记录。

### 候选方案与选择

- 仅改 README 版本号：无法清除 CHANGELOG 归属分裂与上述缺陷，舍弃。
- 重写暂存架构或新增「通用 3D 导出格式」：超出审查范围且风险高，舍弃（回注格式已由 `GeorefMetadata v1` + 3D Tiles 1.1 ZIP 承载地理坐标）。
- 选定：保留全部暂存架构与代码主体，仅修审查证实的缺陷；版本口径按 SSOT 收敛为 V3.7.38 单一正式条目；georef 3D Tiles 导入后**锁定地理坐标**、不再参与地形自动配准；同步架构/结构树/过程日志说明并新增本审查日志；不触碰 Git 索引。

```mermaid
flowchart LR
    IDX[暂存区索引 39 文件] --> REVIEW[只读审查 + 定点修复（工作区）]
    REVIEW --> FIX1[3D region 角点包络 / GLB 循环保护 / 矢量非有限拒绝]
    REVIEW --> FIX2[GeorefStudio 进度·文案·事件 / Wayback 计时器]
    USER[用户追加：ZIP 拖入后模型不对] --> FIX3[georef 3D Tiles 锁定地理坐标<br/>跳过地形自动配准/重贴]
    REVIEW --> DOC[README / CHANGELOG / 架构 / 结构树 / 过程日志版本注记 / 本日志]
    DOC --> SSOT[README 唯一版本 V3.7.38]
    SSOT --> GATE[类型 / 测试 / lint / 结构 / 配置 / 版本 / 红线]
    FIX1 --> WT[未暂存工作区改动 + 未跟踪审查日志]
    FIX2 --> WT
    FIX3 --> WT
    WT -.用户自行复核与 add.-> USER2[用户提交 V3.7.38]
```

## 修改内容

### 1. 代码审查修复（仅工作区）

1. `backend/domains/tiles/georef/model3d_engine.py`：
   - 新增 `_region_from_local_bounds()`：把模型局部 ENU 包围盒 8 角点经 `root_transform` 变换到 ECEF 再转 EPSG:4979，返回 `[west,south,east,north,min_h,max_h]`（弧度 + 椭球高），覆盖 heading / `canvas_fit` / `altitude_m`；非有限或退化时抛错。
   - GLB 节点遍历加祖先链 `frozenset` 防循环引用；非法 `scene` 负索引归一为 0。
   - 恢复 `m_enu = _enu_to_ecef_matrix(lon_c, lat_c, altitude_m)` 参与 `root_transform = m_enu @ m_heading @ m_local`。
2. `backend/domains/tiles/georef/vector_engine.py`：`json.loads(..., parse_constant=_reject_non_finite)` 拒绝 `NaN`/`Infinity`；投影前后与经纬度均做 `math.isfinite` 校验。
3. `backend/domains/tiles/georef/router.py`、`backend/app.py`：注释版本号对齐 V3.7.38。
4. `frontend/src/domains/common/data-import/components/GeorefStudio.ts`：
   - `restoreNonRaster` 不再 `emit('restore-ready')`（仅栅格回注触发 GeoTIFF 自动导入）。
   - 抽公共 `reportRestoreProgress(owner, fileSize)`，下载阶段无总量时 `fraction` 重置为 0。
   - 新增 `restoreBtnLabel`（按模式切换按钮文案）；`onRestoreModeChange` 清空栅格警告；非栅格处理中文案独立。
5. `frontend/src/domains/common/data-import/components/GeorefStudio.vue`：按钮用 `{{ restoreBtnLabel }}`；补文件尾换行。
6. `frontend/src/api/georef.ts`：三处回注 API 的进度回调抽公共 `createRestoreProgressHandlers`。
7. `frontend/src/domains/ol/composables/useMapTileGridOverlay.ts`：Wayback `HEAD` 探测计时器改 `try/catch/finally` 清理。
8. `frontend/src/locales/{zh-CN,en-US}/misc.ts`：新增 `restoreBtnVector`、`restoreBtnModel3d`、`restoreProcessingNonRaster`。
9. `frontend/src/domains/cesium/composables/dataImport/loaders/tilesetLoader.ts`：识别 `asset.extras.georef` 保留原始材质（`materialMode='none'`），记录 `georeferenced` 标记；本地 `tileset.json` 路径同样解析根 JSON 并应用同一判定。
10. **georef 3D Tiles 地理坐标锁定（用户报告 bug 修复）**：
    - `loaders/tileset/tilesetTerrainFit.ts`：新增 `isGeoreferencedTileset(rootJson)`；`fitTilesetToTerrain()` 对 georef 提前返回（不采样地形、不改 `modelMatrix`、不做逐顶点贴合，`tilesetGeo.bottomH` 取 region 最低椭球高，`baseSamples: []`）；`refitTilesetToTerrain()` 对 `record.georeferenced` 直接返回 `false`。
    - `terrain/groundPlacementCapabilities.ts`：新增 `GROUND_REASON.GEOREFERENCED`。
    - `terrain/groundPlacementService.ts`：`applyOnImport()` 对 georeferenced 记录直接返回 `GEOREFERENCED`（不入队），`reapplyAllOnTerrainChange()` 与 `flushPendingGroundFits()` 跳过 georeferenced 记录（不随地形切换重配准、不计失败、不弹「贴合失败」提示）。
    - `terrain/strategies/tilesetGroundStrategy.ts`：`fit()` 对 `record.georeferenced` 返回 `groundFail(GROUND_REASON.GEOREFERENCED)`，导入自动贴地、地形切换重贴与手动「贴合地形」均不移动模型；`reset`/高程滑杆仍可用（相对原始位姿平移，不破坏 georef）。
    - `layers/useCesiumLayerAdapter.ts` + `locales/{zh-CN,en-US}/cesium-basic.ts`：`fitToTerrain`/`fitToTerrainInView` 对 `georeferenced` 给出说明提示 `cesium.terrainFitGeoreferenced`。
11. 回归测试：
    - `backend/tests/test_georef_restore_model3d.py`：region 覆盖变换后角点（45° heading + 10m 高度）、循环节点图不无限递归。
    - `backend/tests/test_georef_restore_vector.py`：`NaN` 常量与 `1e308` 溢出拒绝。
    - `frontend/tests/cesium/georefTilesetImport.test.ts`：ZIP 内 `.glb` 改写与材质分支、本地 `tileset.json` georef 判定、`georeferenced` 标记、普通 tileset 仍走白膜。
    - `frontend/tests/cesium/tilesetTerrainFitSafety.test.ts`：georef 产物 `fitTilesetToTerrain` 不改 `modelMatrix` 且不采样地形；`refitTilesetToTerrain` 返回 `false`；策略返回 `georeferenced`。
    - `frontend/tests/cesium/terrainGroundPlacement.test.ts`：georeferenced 记录 `applyOnImport` 不入队、`reapplyAllOnTerrainChange` 不计失败且不采样地形、位姿不变。
    - `frontend/tests/ol/tileGridWayback.test.ts`（暂存区既有）：Wayback 瓦片中心经纬度换算。

### 2. 版本归并为 V3.7.38

- `README.md`：项目简介、版本演进表首行、页脚三处统一 V3.7.38（2026-12-15）；版本表保持 3 行；首行摘要覆盖 Wayback 目录语义、Wayback 瓦片网格查询、Georef 2D/3D 回注、审查修复（含 georef 3D 导入锁定地理坐标）。
- `Docs/Guide/CHANGELOG.md`：删除过程 V3.7.39 与旧 V3.7.38 条目，合并为单一 `V3.7.38 (2026-12-15)` 正式条目，附「版本归并说明」（HEAD 为 V3.7.37，过程日志保留原文件名与正文作追溯），并链接两份过程日志与本审查日志。
- 过程日志版本注记：`2026-12-15-georef-vector-and-model3d-restore.md` 头部版本改为「V3.7.38（过程编号 V3.7.39，并入 V3.7.38）」、流程图标题与文档清单对齐 V3.7.38、遗留风险第 2 条更新为「导入锁定 root.transform、不参与地形自动配准」；不改写正文实施记录。
- 说明：工作区另有后续任务追加的 V3.7.39「校园 LOD2.5 建模脚本」条目与 `Scripts/campus_fine_3d.py`（未暂存/未跟踪），位于 V3.7.38 之上，不属本批暂存区审查范围。

### 3. 文档与文件树同步

- `Docs/Guide/backend-structure.md`：更新 `model3d_engine.py` / `vector_engine.py` 注释与测试说明，版本号对齐。
- `Docs/Guide/frontend-structure.md`：更新 `tilesetLoader.ts` / `tilesetTerrainFit.ts` / `tilesetGroundStrategy.ts` / `groundPlacementCapabilities.ts` 条目（georef 锁定语义与 `georeferenced` 原因码），补充 V3.7.38 回归测试清单。
- `Docs/Guide/project-structure.md`：更新 2026-12-15 日志目录摘要（含本审查日志）。
- `Docs/Architecture/ai-image-georeference-reconstruction.md`：更新 §5.6 region 包络说明、新增「地理坐标锁定（V3.7.38 修复）」段、§6.2 文件职责表（tilesetLoader + tilesetTerrainFit/tilesetGroundStrategy）、状态与事件说明。
- `Docs/Architecture/basemap-catalog-redesign.md`：补充 OL 瓦片网格 Wayback 查询链路。

## 修改原因

- 版本口径必须单一：上一批暂存区已按同一规则归并过（V3.7.36、V3.7.37），本批继续沿用「一次提交只对应一个正式修订号」。
- 暂存区包含 Wayback 语义与 Georef 2D/3D 两条独立功能线，文档需覆盖全部用户可见变化，不能只留过程编号。
- 3D 回注是本批唯一「导出格式 + 导入管线」闭环能力，导出坐标若在导入时被地形配准覆盖，则「带地理坐标的 3D 数据」承诺失效，属必须在提交前修复的正确性缺陷。
- 非栅格回注误触发 TIFF 导入、进度条卡满格、非有限坐标输出非法 GeoJSON 等均会直接破坏回注体验或数据合规性。

## 影响范围

- 后端：`domains/tiles/georef/`（model3d_engine / vector_engine / router 注释）、`app.py` 注释、两组引擎单测。
- 前端坐标回注：`api/georef.ts`、`GeorefStudio.vue/.ts`、`georefPromptPresets.ts`、`locales/{zh-CN,en-US}/misc.ts`。
- 前端 3D 导入与贴地：`tilesetLoader.ts`、`tilesetTerrainFit.ts`、`groundPlacementCapabilities.ts`、`tilesetGroundStrategy.ts`、`useCesiumLayerAdapter.ts`、`locales/{zh-CN,en-US}/cesium-basic.ts`。
- Wayback：`historical_imagery.py`、`useWaybackCatalog.ts`、`tileGridMath.ts`、`useMapTileGridOverlay.ts`、`LayerControlPanel.ts`、`api/backend/historicalImagery.ts`、`fetch_wayback_layers.{py,js}`。
- 文档：README、CHANGELOG、backend/frontend/project 结构树、两份架构文档、过程日志注记、本审查日志。
- 未触及数据库、依赖版本、部署配置与 Git 索引。

## 解决方案

1. 逐文件阅读 `git diff --cached`（39 文件）与两份过程日志，按「Wayback → Georef 2D/3D → Cesium 导入」三条链路核对数据流与边界条件。
2. 对每个疑点先构造最小复现（单测或数值推演），确认后再做最小范围修复；新增/补充回归断言锁定关键修复。
3. 针对用户报告的 3D 问题，按 Cesium 1.146 源码核对 `root.transform` / `region` / glTF Y-up 语义，并用 `pyproj` 对真实 `campus_fine_3d.glb` 做数值验证（`model.glb` 字节一致、局部 (100E,0N,10U) 落在中心以东 99.89m、椭球高 10.001m），确认导出端正确后把修复定位在导入端地形自动配准。
4. 版本归并严格按 SSOT：README 三处 + CHANGELOG 首条一致，过程日志只加版本注记不改正文。
5. 运行全部静态门禁与测试；对 HEAD 存量失败单独记录，不混入本次修复。

## 性能指标

未实测。本次审查修复仅纠正正确性与边界行为，未引入新的性能回归路径；georef 3D Tiles 跳过地形配准后还省去一次导入期地形采样。暂存区原功能无性能改动。

## 测试方案

### Agent 已执行

- 数值验证（`campus_fine_3d.glb` + 构造 `GeorefMetadata`）：`metric_enu` / `canvas_fit` 两种模式下 ZIP 内 `model.glb` 与源文件字节一致；`tileset.json` 的 `asset.version=1.1`、`extras.georef`、`root.transform` 列主序、`boundingVolume.region` 弧度四至与椭球高区间、`refine=ADD`、`content.uri=model.glb` 均正确；局部点 ENU 偏移换算与预期一致。
- `vue-tsc --noEmit`：通过。
- 改动文件 ESLint：0 error / 0 warning。
- 定向回归：`npx vitest run tests/cesium/georefTilesetImport.test.ts tests/cesium/tilesetTerrainFitSafety.test.ts tests/cesium/terrainGroundPlacement.test.ts`：3 文件 33 测试通过。
- 全量 `npx vitest run`：93 文件通过 / 1 文件失败（94），713 测试通过 / 1 失败（714）；唯一失败为 HEAD 存量 `tests/cesium/cloudRenderBudget.test.ts` 的 `smooth.layer0Coverage` 期望 0.28 实际 0.20，与本批无关。
- 后端 `backend/.venv/Scripts/python.exe -m pytest -q`：391 passed，8 warnings（shapely `shapely.ops.transform` 弃用告警，存量），10 subtests passed。
- 门禁：`CheckStructureTree.py` ✅（901/901）、`CheckConfigRegistry.py` ✅、`CheckVersionConsistency.py` ✅（README 三处 + CHANGELOG 一致，版本表 3 行）、`CheckDocumentation.py` ✅、`CheckDomainDeps.py` ✅（TOTAL 0）、`CheckUiConventions.py` ✅、`CheckVueParadigm.py` ✅、`backend/scripts/check_app_import.py` ✅（137 路由，无 `/proxy/*` 与 `/tiles/*`）；`git diff --check` 无空白问题；§11.2 红线扫描无新增命中。

### 待用户实机验证

1. 将 GeorefStudio 3D 模式回注得到的 `_3dtiles.zip` 拖入三维场景（**开启真实地形**）：模型应精确落在导出经纬度与 `altitude_m` 高度，不再被地形抬高/下沉或变形；TOC 材质为「原始材质」；点击「贴合地形」应提示已锁定地理坐标；高程滑杆仍可微调。
2. 地形切换（椭球 ↔ 真实地形）：回注模型位姿保持不变。
3. 矢量回注 GeoJSON、栅格回注 GeoTIFF 各自下载与自动上图行为；切换三种模式时按钮/处理中文案与警告清空。
4. Wayback 图层网格点击查询：快照日期、上线日期/更新状态与官方查询链接。

## 变更文件清单

本次审查在工作区新增/修改（均未 `git add`，与暂存区既有改动叠加）：

- `backend/domains/tiles/georef/model3d_engine.py` — 变换后角点求 region、GLB 循环保护、scene 索引归一。
- `backend/domains/tiles/georef/vector_engine.py` — 非有限数值拒绝。
- `backend/domains/tiles/georef/router.py`、`backend/app.py` — 版本注释对齐。
- `backend/tests/test_georef_restore_model3d.py`、`backend/tests/test_georef_restore_vector.py` — 回归用例。
- `frontend/src/api/georef.ts` — 公共进度处理器。
- `frontend/src/domains/common/data-import/components/GeorefStudio.ts`、`GeorefStudio.vue` — 非栅格不触发 `restore-ready`、进度/文案/警告修复、尾换行。
- `frontend/src/domains/ol/composables/useMapTileGridOverlay.ts` — 探测计时器 `finally` 清理。
- `frontend/src/domains/cesium/composables/dataImport/loaders/tilesetLoader.ts` — georef 判定前置、`georeferenced` 记录标记、本地 `tileset.json` 根 JSON 解析。
- `frontend/src/domains/cesium/composables/dataImport/loaders/tileset/tilesetTerrainFit.ts` — `isGeoreferencedTileset`、fit/refit 跳过 georef。
- `frontend/src/domains/cesium/composables/terrain/groundPlacementCapabilities.ts` — `GROUND_REASON.GEOREFERENCED`。
- `frontend/src/domains/cesium/composables/terrain/groundPlacementService.ts` — 贴地门面跳过 georeferenced 记录。
- `frontend/src/domains/cesium/composables/terrain/strategies/tilesetGroundStrategy.ts` — georeferenced 记录拒绝配准。
- `frontend/src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts` — `georeferenced` 提示分支。
- `frontend/src/locales/{zh-CN,en-US}/misc.ts`、`cesium-basic.ts` — 新增文案。
- `frontend/tests/cesium/georefTilesetImport.test.ts`、`frontend/tests/cesium/tilesetTerrainFitSafety.test.ts`、`frontend/tests/cesium/terrainGroundPlacement.test.ts` — 回归用例。
- `README.md`、`Docs/Guide/CHANGELOG.md`、`Docs/Guide/{backend,frontend,project}-structure.md`、`Docs/Architecture/ai-image-georeference-reconstruction.md`、`Docs/Architecture/basemap-catalog-redesign.md`、`Docs/LLM_record/26-12/2026-12-15/2026-12-15-georef-vector-and-model3d-restore.md` — 版本归并、文档与文件树同步。
- `Docs/LLM_record/26-12/2026-12-15/2026-12-15-v3738-staged-review-and-consolidation.md` — 本审查日志（未跟踪）。

暂存区既有 39 个文件的改动与实施细节见两份过程日志：
[Wayback 目录接口职责澄清与字段语义增强](./2026-12-15-wayback-catalog-metadata-semantics.md) ·
[Georef 2D/3D 坐标回注扩展](./2026-12-15-georef-vector-and-model3d-restore.md)。

## 遗留与风险

- **HEAD 存量测试失败**：`frontend/tests/cesium/cloudRenderBudget.test.ts` 的 `smooth.layer0Coverage` 断言（0.28）与 `cloudQualityPresets.ts`（0.20）不一致，非暂存区引入；按 §2.5 仅记录，需云画质负责人确认以哪一侧为准。
- **实机未验收**：沙盒未运行浏览器，回注 ZIP 在真实地形下的落位/材质、地形切换行为、Wayback 网格查询视觉需用户按上述清单实机验证。
- **`canvas_fit` 缩放语义**：按「真实地面尺寸（纬度修正后）等比适配画布」计算，模型 AABB 大于幅面时会被等比缩小（如 `campus_fine_3d.glb` 自动缩放 0.891）；若源模型已按真实米制建模应选 `metric_enu`（默认）。
- **`heading_deg` 方向约定**：绕 ENU 天向轴逆时针为正（数学正向），界面未显式标注方向，后续可在文案中补充。
- **3D 导出入口**：TOC「导出数据」仅覆盖矢量与 GeoTIFF；回注 3D Tiles 的地理坐标格式即 `/api/georef/restore-3d` 产出的 ZIP（含 `root.transform`/`region`/原始 `model.glb`），如需从三维场景反向导出 georef ZIP 需另立需求。
- 本审查未执行任何 Git 写操作，未触碰暂存区；工作区改动与暂存区叠加状态由用户自行 `git diff` 复核后决定是否 `git add`。
