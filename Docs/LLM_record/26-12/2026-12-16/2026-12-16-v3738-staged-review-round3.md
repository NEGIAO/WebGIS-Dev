# V3.7.38 暂存区第三轮代码审查（提交前复审）：畸形 GLB / 无效 CRS 400 归一与高德坐标流防护

## 日期与时间

- 2026-12-16 14:20–14:45（Asia/Shanghai）
- 任务等级：**L2**（暂存区只读审查 + 缺陷修复 + 回归测试 + 文档同步；沿用 2026-12-15 / 2026-12-16 两轮 V3.7.38 审查口径，不新增架构 / 依赖 / 目录，不递增版本号）
- 用户明确指令：「code reveiw 暂存区的代码；按照规范进行」——按 `Docs/Force_command.md` 对当前**暂存区**（HEAD `fb1e627e4` V3.7.37 之后、共 92 文件的整批暂存改动，V3.7.38 未提交批次）做代码审查并修复确认缺陷。**禁止任何 Git 写操作**（不 add/commit/stash/reset/checkout），全部修复只留在工作区供用户 `git diff` 复核后自行暂存提交。
- 规范依据：§0（用户当前指令优先）、§2.1（版本控制决策权归用户，禁止 Git 写操作）、§2.5（顺带发现只记录不越权）、§2.9（L2 跨文件协同附 Mermaid）、§4（SSOT）、§6（日志规范）、§7（DoD）、§8（交接块）。

## 问题分析

### 1. 审查范围与基线

暂存区 92 文件（+14932 / −203），是 V3.7.38 未提交批次的完整快照：前两轮审查（[12-15 首审](../2026-12-15/2026-12-15-v3738-staged-review-and-consolidation.md)、[12-16 终审](./2026-12-16-v3738-final-review-and-consolidation.md)）的修复已全部入暂存区，其后又叠加两批新功能（13:57「导入贴地异常自动降级」、14:05「二维视图导入三维专用数据提示」）与 14:07 的文档/版本同步。

基线验证（未改代码前）：八项静态门禁全绿；`pytest` 401 passed；`vitest` 96 文件 / 742 passed + 1 failed（HEAD 存量 `cloudRenderBudget.test.ts`）；`vue-tsc --noEmit` 通过；§11.2 红线扫描仅命中已知假阳性 `maxRayDistance`，`deploy/.env` 生产基线三项完好；`git diff --cached --check` 无空白错误。

### 2. 核心症状 → 根本原因 → 受影响模块（本轮确认并修复）

1. **畸形 GLB 触发 HTTP 500（契约要求 400）**
   - 症状：向 `POST /api/georef/restore-3d` 提交畸形 GLB（如 `meshes: ["bad"]`、`scenes: ["bad"]`、`nodes` 为对象、`attributes` 为数组、`children` 为整数、节点 `translation` 为对象 / `rotation` 为字符串、accessor `min` 含字符串或 `null`）返回 500「3D 回注失败，请稍后重试」。
   - 根因：`model3d_engine._parse_glb_enu_bounds` 只在 `visit()` 内部对节点 / 网格 / primitive / accessor 做了 `isinstance` 容错，但前置的蒙皮 / morph 校验循环（`mesh.get("primitives")`、`node.get("skin")`）、`scenes[scene_index].get("nodes")`、`attributes.get("POSITION")`、`float(lo[0])`、`_mat_from_node` 的 `np.asarray(..., dtype=float64)` 均直接调用，畸形类型抛 `AttributeError` / `TypeError`，不属于路由的 `ValueError → 400` 分支，落入 `except Exception → 500`。与 12-16 终审日志承诺的「畸形 GLB 返回 400 而非 500」及 `router.py` 的 `ValueError` 契约不一致。实测 21 组畸形输入中 11 组落入 500 级异常。
   - 受影响模块：`backend/domains/tiles/georef/model3d_engine.py`（`_parse_glb_enu_bounds`、`_mat_from_node`）。

2. **sidecar 无效 CRS 触发 500 且回显 pyproj 内部细节**
   - 症状：sidecar 的 `crs` 为无效值（如 `EPSG:999999`、`garbage`）时，`restore-vector` 返回 400 干净文案，而 `restore-3d` 返回 500 且 `detail` 含 `proj_create: crs not found` 等内部文本。
   - 根因：`metadata.parse_metadata()` 只校验字段类型与范围，不校验 CRS 可用性；`restore_model3d_tileset()` 直接 `Transformer.from_crs(metadata.crs, "EPSG:4326")`，`pyproj.exceptions.CRSError` 是 `RuntimeError` 子类，命中路由 `except RuntimeError → 500 (detail=str(exc))`。与 `vector_engine._make_transformer()`（包为 `ValueError → 400`）不一致，也违背架构文档 §7「内部异常不回显文本（pyproj 细节只进日志）」。
   - 同源问题：影像中心投影坐标不可换算为 WGS84、中心纬度导致 `cos(lat) ≤ 0`、region 角点换算非有限或退化——均由用户上传的 sidecar / 模型决定，原为 `RuntimeError → 500`，应为输入错误 400。
   - 受影响模块：`backend/domains/tiles/georef/model3d_engine.py`（`restore_model3d_tileset`、`_region_from_local_bounds`）。

3. **高德瓦片坐标差分流奇数长度产出 NaN 坐标**
   - 症状：畸形 / 截断瓦片的坐标流为奇数长度时，`path2Coords()` 末轮读取 `poly[2m+1] === undefined` 参与加法得到 `NaN`，生成 `[lng, null]` 之类的非法 GeoJSON 坐标。
   - 根因：循环条件 `m < poly.length / 2` 未按「(I, P) 成对」语义截断（长度 2k+1 会多跑一轮）。
   - 受影响模块：`frontend/src/domains/common/data-import/parsers/amap/coords.ts`。

### 3. 复核通过、无需改动的链路（逐项核对结论）

- **Wayback 目录与瓦片网格查询**：CF Worker `/api/wayback/resolve` 对上游 404 按 HTTP 200 + `{ok:false,status:404}` 返回，与 `waybackTileStatus.ts` 的 `response.ok` / `data.ok` 解析一致；`resolveWaybackTileQuery` 改为 async 后 `querySource.resolve` 类型与 `useMapEventHandlers` 的 `await source.resolve(ctx)` 均支持；`tileCenterLonLat` 公式正确；`LayerControlPanel` 读取 `tile_url_template || xyz_url`。
- **Georef 3D Tiles 地理坐标锁定**：`fitTilesetToTerrain` / `refitTilesetToTerrain` / `applyOnImport` / `reapplyAllOnTerrainChange` / `flushPendingGroundFits` / `tilesetGroundStrategy.fit` 对 `georeferenced` 记录均跳过或返回 `GEOREFERENCED`，适配层有对应说明提示；TOC 高程滑杆经 `setTilesetHeight` 相对 `initialBaseHeight = bottomH` 左乘垂直平移，仍可用且不破坏 georef。
- **导入贴地异常降级**：`evaluateImportTerrainFallback` 对良性原因、`stale-operation`、`georeferenced` 跳过本身、逐顶点贴合 `fitResidual.conform`、glTF `modelHeightOffset=0` 均正确排除；`handleImportGroundResult` 校验 `terrainProvider` 未变、仍为真实地形、记录仍在场景中，`disableTerrain()` 返回 `true` 才提示（`ellipsoid` 已是当前地形时不重复提示）；`vectorGroundStrategy` 的 `dynamic` 计数排除时间动态实体。
- **二维导入三维专用数据提示**：`useGisLoader`（顶层 GLB/GLTF 纳入处理、包内嵌套 GLB 静默跳过、仅含模型的压缩包兜底抛 `CESIUM_ONLY`）、`dataDispatcher`（JSON 与 GLB 分支）、`archiveProcessor`（`geoJsonTasks` 记错误并跳过 packet）、`vectorImportPipeline`（JSON 分支 + ZIP 无矢量包时取 `CESIUM_ONLY` 错误）四入口口径一致；`useGisLoader.consume` 捕获 `buildSingleUploadPayload` 异常并保留 `code`。
- **高德全要素提取**：限速（瓦片 300ms / 批次 400ms）、取消（`sleep` / `fetch` / `authBatch` 均响应 `AbortSignal`）、auth 重试与 `OVERSEA_FORBIDDEN` 切换、跨瓦去重、WGS-84 裁剪、`decodeMsg` 未知 wiretype 抛错与强制推进、`BuildingFetchPanel` 与天地图多选链路同构、`estimateAmapTiles` 按变体数翻倍。
- **Georef 后端与前端其余部分**：`vector_engine` 非有限数值 / 投影溢出 / 非对象 properties 拒绝、`FeatureCollection` 非对象要素跳过；`router` 上传上限与 413/400 分支、CORS 暴露头与 `app.py` 一致；`GeorefStudio` 模式切换清空产物与警告、`*.georef.json` 不得作矢量载荷、非栅格不 `emit('restore-ready')`；`api/georef.ts` 查询参数省略 NaN/undefined。
- **校园脚本**：前两轮修复（参考底图 UV、驳岸环带、屋顶贴合、光伏点内判定、机房居中）已在暂存区；`py_compile` 通过。
- **规范合规**：新增逻辑文件均为 `.ts`；新函数均有功能 / 参数 / 返回 / 核心逻辑注释；`VITE_WAYBACK_RESOLVE_URL` 已在 `.env` / `.env.local` / `.env.example` / `catalog.py` 登记；结构树、版本三处、CHANGELOG 与 8 份过程日志齐全。

### 4. 文档一致性问题（本轮同步）

- `Docs/Architecture/ai-image-georeference-reconstruction.md` §10「3D 高度基准」仍写「地形贴合仍依赖既有 Cesium 重贴管线」，与同文 §5.6「地理坐标锁定（V3.7.38 修复）」矛盾；§9 测试计数为旧值（`388 passed`、`707 例中 706 通过`、未列 `test_georef_restore_endpoints.py`）。
- `Docs/Guide/CHANGELOG.md` 的 V3.7.38 条目为「审查修复（两轮）」，未涵盖本轮修复与日志链接。

### 5. 存量问题（非暂存区引入，按 §2.5 仅记录）

- `frontend/tests/cesium/cloudRenderBudget.test.ts` 期望 `smooth.layer0Coverage=0.28`，`cloudQualityPresets.ts` 实际 `0.20`，HEAD 已存在；不越权修改云画质参数。

## 候选方案对比 → 选定方案

1. 只输出审查报告、不修代码：畸形 GLB / 无效 CRS 的 500 与内部细节回显违背已承诺的端点契约（前两轮审查日志与架构文档 §7），提交前应修复。**否决**。
2. 重写 `model3d_engine` 解析器或引入 glTF 校验库：新增依赖且超出审查范围。**否决**。
3. **选定**：保留暂存区全部架构与功能主体，只做定点修复——`model3d_engine` 容器 / 字段类型校验与输入错误统一 `ValueError → 400`、`path2Coords` 奇数长度截断；补充后端引擎 / HTTP 契约与前端坐标数学回归；同步架构文档、CHANGELOG、结构树与项目日志树；不触碰 Git 索引。

## Mermaid（§2.9：≥3 文件协同）

```mermaid
flowchart LR
    IDX[暂存区 92 文件<br/>HEAD V3.7.37] --> REV[只读复审：基线门禁/测试 + 逐链路核对]
    REV --> B1[model3d_engine：顶层容器/条目/TRS/accessor 类型校验<br/>统一 ValueError → 400]
    REV --> B2[model3d_engine：无效 CRS 与不可换算输入<br/>CRSError → ValueError 干净文案]
    REV --> F1[amap/coords.ts：path2Coords 丢弃奇数长度末尾落单值]
    B1 & B2 --> T1[backend/tests：畸形 GLB / 无效 CRS 引擎 + HTTP 400 回归]
    F1 --> T2[frontend/tests：path2Coords 奇数长度回归]
    T1 & T2 --> DOC[架构文档 §9/§10、CHANGELOG 第三轮修复、结构树、project-structure 日志登记、本日志]
    DOC --> GATE[全量 pytest / vitest / vue-tsc / ESLint / 八项门禁 / 红线扫描]
    GATE --> WT[未暂存工作区改动<br/>用户自行 git diff 复核并暂存提交]
```

## 修改内容

### 1. 后端 `backend/domains/tiles/georef/model3d_engine.py`

- 新增 `_numeric_vec(value, default, label)`：节点 `translation` / `scale` / `rotation` 必须是等长有限数值数组（`null` 取默认值），否则 `ValueError`。
- `_mat_from_node()`：`matrix` 存在时必须是长度 16 的有限数值数组（原实现长度不符会静默退化为单位矩阵），否则 `ValueError`；TRS 经 `_numeric_vec` 校验。
- `_parse_glb_enu_bounds()`：
  - `nodes` / `meshes` / `accessors` / `scenes` 若存在必须为数组，否则 `ValueError`；
  - `extensionsUsed` 仅按数组判定；蒙皮 / morph 校验循环跳过非对象条目，`primitives` / `targets` 按数组判定；
  - `scene` 非整数按 0 处理；`scenes[scene_index]` 必须为对象，`scene.nodes` 若存在必须为数组；
  - `visit()` 内 `attributes` 必须为对象，accessor `min` / `max` 的 `float()` 转换包 `try/except (TypeError, ValueError)` 并校验有限性，`children` 按数组判定。
- `restore_model3d_tileset()`：`Transformer.from_crs(metadata.crs, "EPSG:4326")` 与中心点换算包 `try/except` → `ValueError("坐标元数据 CRS 无法转换到 WGS84：{crs}")`（不拼接 pyproj 异常文本）；中心不可换算、`cos(lat) ≤ 0` 改为 `ValueError`。
- `_region_from_local_bounds()`：角点换算非有限、region 退化改为 `ValueError`（均为输入 / 模型决定）；保留 `ENU→ECEF 矩阵非有限 / 非正交`、`root.transform 非有限` 为 `RuntimeError`（服务端不变量）。

### 2. 前端 `frontend/src/domains/common/data-import/parsers/amap/coords.ts`

- `path2Coords()`：非数组或长度 `< 2` 直接返回 `[]`；循环条件改为 `2 * m + 1 < poly.length`，奇数长度坐标流丢弃末尾落单值，不再产出 NaN 坐标。

### 3. 回归测试

- `backend/tests/test_georef_restore_model3d.py`：新增 `test_malformed_glb_shapes_raise_value_error_not_attribute_error`（11 组畸形 GLB 子用例均 `ValueError`）与 `test_invalid_sidecar_crs_rejected_as_value_error`。
- `backend/tests/test_georef_restore_endpoints.py`：新增 `test_restore_3d_returns_400_for_malformed_glb_and_invalid_crs`（畸形 GLB 与无效 CRS sidecar 均返回 400，且不出现 `proj_create` 内部文本）。
- `frontend/tests/data-import/amapVectorFetcher.test.ts`：新增「奇数长度坐标流不产出 NaN」用例（15 用例）。

### 4. 文档同步

- `Docs/Architecture/ai-image-georeference-reconstruction.md`：§9 后端单测补列 `test_georef_restore_endpoints.py` 并更新计数（404 passed / 743 passed + 1 HEAD 存量失败）；§10「3D 高度基准」行改为「回注产物锁定导出坐标（`georeferenced`），不参与导入自动贴地与地形切换重贴，微调用 TOC 高程滑杆」。
- `Docs/Guide/CHANGELOG.md`：V3.7.38 条目「审查修复（两轮）」→「审查修复（三轮）」，追加第三轮修复摘要与日志链接；版本归并说明补第三轮日志链接。
- `Docs/Guide/backend-structure.md`：`model3d_engine.py` 注释补「畸形容器/TRS 字段统一 400、无效 CRS 归一 400」；`test_georef_restore_model3d.py` / `test_georef_restore_endpoints.py` 注释补充对应回归。
- `Docs/Guide/frontend-structure.md`：`amap/coords.ts` 注释补「奇数长度丢弃末尾落单值」；V3.7.38 回归清单补 `amapVectorFetcher.test.ts`。
- `Docs/Guide/project-structure.md`：登记本审查日志。

## 修改原因

- `restore-3d` 面向外部 AI / 工具产物，畸形 GLB 与无效 sidecar 属客户端输入错误；返回 500 会误导用户以为服务故障，回显 pyproj 内部文本还违反「内部异常不回显」的安全约定，并与 `restore-vector` 的 400 行为不一致。
- 高德瓦片是外部数据，截断 / 畸形坐标流若产出 NaN 坐标，会让下游 GeoJSON 序列化为 `null` 坐标并被导入管线接受，属于数据正确性缺陷。
- 架构文档是「AI 影像地理重建」的权威说明，其 §10 与 §5.6 对 3D 回注是否参与地形配准的表述互相矛盾，提交前应消除。

## 影响范围

- 后端 Georef 3D 回注引擎 `model3d_engine.py`（异常类型与错误文案；合法 GLB 的数值结果不变，`metric_enu` / `canvas_fit` / `heading` / `altitude` 与 region 计算逻辑未动）。
- 后端 Georef 单测与 HTTP 契约测试。
- 前端高德解析 `amap/coords.ts` 的 `path2Coords`（合法偶数长度坐标流结果逐位不变）。
- 文档：架构文档、CHANGELOG、后端 / 前端结构树、项目结构树日志登记、本日志。
- 未触及 Git 索引、依赖、数据库、部署配置、`/proxy/*`、`/tiles/*`、HF 部署基线。

## 解决方案

1. 先跑八项门禁、全量 pytest / vitest、`vue-tsc`、ESLint、红线扫描与 `git diff --cached --check` 建立基线；逐文件阅读暂存区 diff（重点复核两轮审查修复是否已入暂存区，以及其后新增的「导入贴地异常降级」「二维导入三维专用数据提示」两批）。
2. 对疑点先构造最小复现：用 21 组畸形 GLB 直接探测 `_parse_glb_enu_bounds` / `restore_model3d_tileset` 的异常类型，用 `pyproj` 确认 `CRSError` 继承关系，确认 500 路径后做最小修复。
3. 修复后补充引擎级与 HTTP 级回归断言；前端 `path2Coords` 补奇数长度用例。
4. 同步文档与结构树，复跑全部门禁与测试，`git diff --check` 与红线扫描确认无新增问题。
5. 全程未执行任何 Git 写操作，暂存区索引保持用户原状，修复留在工作区未暂存改动。

## 性能指标

未实测。本次修复均为输入校验分支（GLB 解析前置 `isinstance` 检查、`path2Coords` 循环边界），不改变合法数据的计算路径与复杂度；无运行时性能回归。

## 测试方案

### Agent 已执行

- 畸形 GLB 探针（`backend/.venv` 直接调用 `_parse_glb_enu_bounds` / `restore_model3d_tileset`）：修复前 11/21 组抛 `AttributeError`（500 级），修复后全部为 `ValueError`（400）或安全跳过；无效 CRS 由 `CRSError(RuntimeError)` 变为 `ValueError`。
- 定向回归：`pytest backend/tests/test_georef_restore_model3d.py backend/tests/test_georef_restore_endpoints.py backend/tests/test_georef_restore_vector.py -q`：**24 passed, 14 subtests passed**。
- 全量后端：`backend/.venv/Scripts/python.exe -m pytest backend/tests -q`：**404 passed**, 24 subtests passed（原 401 + 新增 3）。
- 定向前端：`npx vitest run tests/data-import/amapVectorFetcher.test.ts`：**15 passed**。
- 全量前端：`npx vitest run`：**96 文件通过 / 1 文件失败（97），743 passed / 1 failed（744）**；唯一失败为 HEAD 存量 `tests/cesium/cloudRenderBudget.test.ts` 的 `smooth.layer0Coverage`（期望 0.28、实际 0.20），非本批引入，按 §2.5 仅记录。
- `npx vue-tsc --noEmit`：通过（0 error）。
- ESLint（改动与新增前端源文件）：0 error / 0 warning。
- 门禁：`CheckStructureTree.py` ✅（910/910）、`CheckConfigRegistry.py` ✅（catalog 174 key · 前端 VITE 27 个）、`CheckVersionConsistency.py` ✅（V3.7.38 三处一致、版本表 3 行）、`CheckDocumentation.py` ✅（后端树 124/124 · TODO 44/0）、`CheckDomainDeps.py` ✅（TOTAL 0）、`CheckUiConventions.py` ✅、`CheckVueParadigm.py` ✅（86 组件）、`backend/scripts/check_app_import.py` ✅（137 路由，无 `/proxy/*` 与 `/tiles/*`）。
- `node --check backend/scripts/fetch_wayback_layers.js`、`python -m py_compile`（`campus_fine_3d.py` 与 georef 引擎 / 路由 / 服务）：通过。
- 平台红线（§11.2）：`git grep` 模式串仅命中已知假阳性 `maxRayDistance`（体积云 raymarch 参数）；`deploy/.env` 生产基线 `PROXY_ALLOW_PRIVATE_HOSTS=false` / `DOWNLOAD_ALLOW_PRIVATE_HOSTS=false` / `PROXY_RATE_LIMIT=600` 完好。
- `git diff --cached --check` 无空白错误；`git diff --check`（工作区）无空白错误。
- 未执行任何 Git 写操作；暂存区索引保持用户原状。

### 待用户实机验证

1. GeorefStudio 3D 模式回注正常 GLB：仍返回 200 与 3D Tiles ZIP（合法输入无回归）；将 sidecar 的 `crs` 改为无效值再回注，应提示 400 干净文案（不再 500 / 不出现 pyproj 内部文本）。
2. 高德全量矢量抓取（尤其 `all`）与二维拖入坐标重建 ZIP / GLB 的三维视图提示：延续前两轮待验证项，确认实机行为正常。
3. 由用户自行 `git diff` 复核本次工作区修复（5 个代码 / 测试文件 + 文档）并 `git add` / `git commit`（commit message 见交接块）。

## 变更文件清单

本次复审在工作区修改（均未 `git add`，叠加在用户暂存区之上）：

- `backend/domains/tiles/georef/model3d_engine.py` — 畸形 GLB 容器 / 条目 / TRS / accessor 类型校验统一 `ValueError`；无效 sidecar CRS 与不可换算输入归一为 `ValueError` 干净文案。
- `backend/tests/test_georef_restore_model3d.py` — 11 组畸形 GLB 子用例 + 无效 CRS 回归。
- `backend/tests/test_georef_restore_endpoints.py` — `restore-3d` 畸形 GLB / 无效 CRS 返回 400 的 HTTP 契约回归。
- `frontend/src/domains/common/data-import/parsers/amap/coords.ts` — `path2Coords` 丢弃奇数长度末尾落单值、非数组 / 过短早退。
- `frontend/tests/data-import/amapVectorFetcher.test.ts` — `path2Coords` 奇数长度不产出 NaN 回归。
- `Docs/Architecture/ai-image-georeference-reconstruction.md` — §9 测试清单 / 计数更新、§10 3D 高度基准行修正。
- `Docs/Guide/CHANGELOG.md` — V3.7.38 条目改为「审查修复（三轮）」，追加第三轮修复摘要与日志链接。
- `Docs/Guide/backend-structure.md`、`Docs/Guide/frontend-structure.md`、`Docs/Guide/project-structure.md` — 注释补充、回归清单与本日志登记。
- `Docs/LLM_record/26-12/2026-12-16/2026-12-16-v3738-staged-review-round3.md` — 本审查日志（新增，未跟踪）。

暂存区原有 92 文件改动保持原样，详见各过程日志与前两轮审查日志。

## 遗留与风险

- **HEAD 存量测试失败**：`frontend/tests/cesium/cloudRenderBudget.test.ts` 的 `smooth.layer0Coverage` 断言（0.28）与 `cloudQualityPresets.ts`（0.20）不一致，非本批引入，按 §2.5 仅记录；需云画质负责人确认以哪一侧为准。
- **实机未验收**：沙盒未运行浏览器 / Blender / 真实高德与地形服务；前两轮遗留的实机验证项（校园脚本重建、高德五层抓取、Georef 回注与 3D Tiles 落位、Wayback 查询、导入贴地降级提示、二维三维专用数据提示）仍需用户按各日志清单确认。
- **导入贴地降级为启发式**：真实海平面 0 m 的 3D Tiles、以及仅含 `box` / `model` / `cylinder` 等 `clampEntityToGround` 未覆盖实体类型的静态矢量（如部分 CZML）会命中降级并关闭真实地形；已由 `importTerrainFallback.ts` 注释与单测固定为可接受取舍，后续如需收紧可在矢量策略中区分「不支持贴地的实体类型」。
- **高德 `geometryKey` 仅覆盖 Point / LineString / Polygon / MultiLineString**：`decode.ts` 只产出前三种，内部链路安全；`dedupeAmapFeatures` 若被外部传入 MultiPolygon 会因 `g.coordinates[0]` 层级不同而异常，暂未改动，留待有真实需求时扩展。
- **工作区与暂存区叠加**：本次复审修复为未暂存改动，用户需自行复核并 `git add` 后提交；未执行任何 Git 写操作。
