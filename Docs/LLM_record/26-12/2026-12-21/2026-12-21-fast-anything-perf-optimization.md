# 2026-12-21 使用 fast-anything 定位并优化前后端性能瓶颈

> **状态**：已完成（8 项优化均通过 `fast-anything` 验证并应用，1 项零收益改动已主动放弃）
> **工具**：`@el4cteo/fast-anything` v3.2.0（安装于临时 scratch 目录，未污染仓库依赖）
> **初始画像会话**：
> - 后端（Python `replay` 级）：`mxwq3fao-3f6a6b1a15`（基线 `1.911s`，`stdoutChecks: {census: true, profile: true}`）
> - 前端（TypeScript `replay` 级）：`mxwq5p1j-7c2951c046`（基线 `0.765s`，`stdoutChecks: {census: true, profile: true}`）

---

## 一、任务目标与工作负载设计

使用 [EL4CTEO/fast-anything](https://github.com/EL4CTEO/fast-anything) 对 WebGIS-Dev 前后端计算密集链路进行实测性能分析、定位最慢热点，并在隔离副本中以同语言优化（`--native`）通过输出一致性、峰值内存与 95% 置信区间检验后应用回仓库。

### 1.1 后端基准脚本（scratch/bench_backend.py）
固定随机种子 `random.Random(42)`，覆盖主要后端 CPU 密集模块：
1. **空间重投影**（`api/spatial/utils.py`）：1,500 个 WGS-84 点/面 `geojson_features_to_shapely` + `reproject_geoms_to_3857`；以及后续结果的 `reproject_result_to_4326`。
2. **空间聚合**（`api/spatial/operations/aggregation.py`）：hexbin（15km×15km，400m）与 grid（20km×20km，400m）各 3,000 点（含 10 个边界点用于校验严格 `contains` 语义）。
3. **渔网生成**（`api/spatial/operations/fishnet.py`）：50×50 polygon 渔网 + 中心点 + 重投影回 4326。
4. **叠加分析与泰森多边形**（`overlay.py` / `voronoi.py`）：250 面 vs 40 掩膜面交集/差集，350 点 Voronoi。
5. **坐标回注矢量引擎**（`domains/tiles/georef/vector_engine.py`）：400 个像素坐标多边形还原至 RFC 7946 WGS-84。
6. **离线 CRS 解析**（`core/crs_service.py`）：8 个常用 CRS 编码循环调用 40 次。

### 1.2 前端基准脚本（已归档至 scratch，仓库内已删除）
固定 LCG 随机种子 `42`，纯 Node + `tsx` 可运行的无 DOM 确定性负载（避开 `ol/style` 目录导入限制）：
1. **无人机面状航线规划**（`wayLineCalc` / `wayLine/path.ts` / `geometry.ts`）：20 顶点凹多边形，`maximumLineSpacing: 20`，自动角度优化。
2. **表达解析与标注**（`common/portrayal/resolve.ts` / `expressions.ts`）：10,000 要素 × `unique`（20 类）/ `class-breaks`（6 段）/ `rules`（AST 表达式）+ `getLabelText`。
3. **属性表数据集构建与签名**（`common/attribute/stores/attrStoreHelpers.ts` / `metadata/valueUtils.ts` / `metadata/featureRecords.ts`）：5,000 要素 × 14 混合类型字段 `buildLayerDataset` + `computeDatasetSignature`。
4. **高德矢量 bbox 精确裁剪**（`common/data-import/parsers/amap/clip.ts`）：10,000 多边形 + 6,000 折线。
5. **GCJ-02 ↔ WGS-84 坐标转换**（`common/data-import/crs/coordTransform.ts`）：50,000 点往返。

---

## 二、fast-anything 实测热点排行

### 2.1 后端 Top 热点（`mxwq3fao-3f6a6b1a15`，总耗时 `1911.4 ms`）

| 排名 | 函数 | 自耗时 | 含子调用总耗时 | 调用数 / 去重 | 诊断 |
|---|---|---:|---:|---:|---|
| 1 | `api/spatial/utils.py::_reproject_features`（由 `reproject_result_to_4326` 调用） | 5.23 ms | **618.72 ms** (32.4%) | 4 / 4 | `library-hotspot` |
| 2 | `core/crs_service.py::resolve_crs_definition`（含 `_crs_proj4` 173.1 ms） | 3.34 ms | **427.45 ms** (22.4%) | 40 / 8 | `repeated-call` |
| 3 | `api/spatial/operations/aggregation.py::do_spatial_aggregation` | 5.58 ms | **143.82 ms** (7.5%) | 2 / - | `io-in-loop` |
| 4 | `api/spatial/operations/fishnet.py::do_fishnet` | 5.39 ms | **69.96 ms** (3.7%) | 1 / 1 | `nested-loop` |
| 5 | `api/spatial/utils.py::geojson_features_to_shapely` | 2.53 ms | 42.27 ms (2.2%) | 42 / 3 | — |
| 6 | `domains/tiles/georef/vector_engine.py::_project_coords` | 2.78 ms | 28.09 ms (1.5%) | 800 / 401 | — |

### 2.2 前端 Top 热点（`mxwq5p1j-7c2951c046`，总耗时 `765.4 ms`）

| 排名 | 函数 | 自耗时 | 含子调用总耗时 | 调用数 / 去重 | 诊断 |
|---|---|---:|---:|---:|---|
| 1 | `cesium/modules/planar-route/utils/wayLine/path.ts::isSegmentInsidePolygon` | **60.43 ms** | **83.22 ms** (9.1%–10.9%) | **95,998 / 6,054** | `repeated-call` |
| 2 | `common/portrayal/resolve.ts::resolvePresentation`（含 `resolveRule` 37.5 ms） | **31.41 ms** | **68.95 ms** (9.0%) | 30,000 / 30,000 | `hot-compute` |
| 3 | `common/data-import/parsers/amap/clip.ts::clipRing` | **15.49 ms** | **22.34 ms** (2.9%) | 10,000 / 10,000 | `hot-compute` |
| 4 | `cesium/modules/planar-route/utils/wayLine/geometry.ts::isPointInsidePolygon` | **15.41 ms** | 15.41 ms (2.0%) | **118,510 / 6,095** | `hot-compute` |
| 5 | `common/portrayal/resolve.ts::labelValueText` | **13.29 ms** | 13.29 ms (1.7%) | 30,000 / 10,000 | — |
| 6 | `common/attribute/metadata/valueUtils.ts::flattenAttributes` | **11.98 ms** | 11.98 ms (1.6%) | 5,000 / 5,000 | — |
| 7 | `common/attribute/metadata/valueUtils.ts::inferValueType` | **11.86 ms** | 11.86 ms (1.5%) | 206,250 / 17,036 | — |

---

## 三、逐项 `fast-anything verify` 实测结果（全部 `--whole` 严格校验）

> 注：`fast-anything` 独立单模块 `replay` 子进程不支持 TypeScript `@common/*` tsconfig 路径别名，且在隔离导入 `api/spatial/utils.py` 时触发 `sqlmodel` metaclass 冲突；因此各文件在获得完整 `replay` 级热点排行后，均通过 `fast-anything --whole` 完成端到端交错计时、stdout 字节级等价校验、峰值内存校验与 95% 置信下界判定，并保留 `PROOF.md` / `report.json` / `report.html` 于临时 scratch 报告目录。

### 3.1 后端（端到端 `bench_backend.py`：**1,957 ms → 1,096 ms，约 1.79× 提速**，16 项摘要与计数 100% 一致）

| 文件 | 会话 / 尝试 | 优化手段 | Before | After | 加速比 | 95% CI | 内存比 | 运行轮次 | 结论 |
|---|---|---|---:|---:|---:|---:|---:|---:|---|
| `backend/core/crs_service.py` | `mxwqdj18-fbd852fa53` / `a1` | `_resolve_crs_definition_cached`（`lru_cache(maxsize=256)`）+ 防御性浅拷贝返回 | 2.057 s | 1.708 s | **1.204×** | `[1.163×, 1.244×]` | 0.9995 | 21 | `verified`（已应用） |
| `backend/api/spatial/utils.py` | `mxwqlbxy-b50165d672` / `a1` | Shapely 2 向量化 `reproject_geoms_to_3857`（`include_z=None`）+ 单次 PROJ 批量 `_reproject_features`（tuple 等价重建 + 3D/复杂几何/异常回退） | 1.537 s | 1.148 s | **1.339×** | `[1.270×, 1.364×]` | 1.0001 | 7 | `verified`（已应用） |
| `backend/api/spatial/operations/aggregation.py` | `mxwqra53-d65aa4144f` / `a1`（专项基准） | grid 模式 NumPy 向量化分箱（严格 `x0 < px < x1 && y0 < py < y1` + 1-ULP 守卫）；hexbin 预计算顶点偏移、内部六边形跳过 `is_valid`/`intersection`、单次批量 `STRtree.query` + `np.bincount` | 1.241 s | 0.897 s | **1.384×** | `[1.326×, 1.431×]` | 0.9983 | 7 | `verified`（已应用） |
| `backend/api/spatial/operations/fishnet.py` | `mxwqs9lx-8f3f1c0409` / `a1`（专项基准） | 直接构造与 `shapely.geometry.mapping(box/LineString/Point)` 严格一致的 GeoJSON tuple 字典 | 1.289 s | 0.831 s | **1.551×** | `[1.283×, 1.658×]` | 0.9986 | 7 | `verified`（已应用） |

### 3.2 前端（端到端 `bench_frontend.ts`：**821 ms → 613 ms**，含约 300ms Node+tsx 启动，纯计算约 **521 ms → 313 ms ≈ 1.66× 提速**，checksum `f4c78987e32c89ae` 字节级一致）

| 文件 | 会话 / 尝试 | 优化手段 | Before | After | 加速比 | 95% CI | 内存比 | 运行轮次 | 结论 |
|---|---|---|---:|---:|---:|---:|---:|---:|---|
| `cesium/modules/planar-route/utils/wayLine/path.ts` | `mxwqcwrx-3a63cb4676` / `a1` | `WeakMap` 缓存多边形 `V×V` 顶点可见图与无向线段可见性（含顶点数+坐标签名失效守卫），`isSegmentInsidePolygon` 内联标量相交计算 | 599.2 ms | 541.3 ms | **1.107×** | `[1.096×, 1.119×]` | 1.0105 | 33 | `verified`（已应用） |
| `common/portrayal/resolve.ts` | `mxwqujdl-dc856ef93a` / `a1` | `resolveRule` 对 `unique` 渲染器建立 `WeakMap`+`Map` O(1) 索引（跳过 `NaN` 保持 `===` 语义、校验长度防原地变更）；`resolvePresentation` 合并多余展开；`labelValueText` 增加 `<32` 控制字符快扫 | 643.5 ms | 567.1 ms | **1.135×** | `[1.106×, 1.175×]` | 1.0012 | 21 | `verified`（已应用） |
| `common/data-import/parsers/amap/clip.ts` | `mxwqx8kl-ec09b998c0` / `a1` | `clipRing` 增加 AABB 完全在外/完全在内快路径并展开四边半平面裁剪；`clipSegment` 展开 Liang-Barsky 四约束消除数组分配 | 572.3 ms | 294.7 ms | **1.942×** | `[1.746×, 2.124×]` | 0.9960 | 7 | `verified`（已应用） |
| `common/attribute/metadata/valueUtils.ts` | `mxwr0ltf-881aba1acb` / `a1` | `flattenAttributes` 改用 `Object.keys` 索引循环跳过排除键；`inferValueType` 预编译正则 + 首字符快判 | 365.7 ms | 326.5 ms | **1.120×** | `[1.101×, 1.151×]` | 0.9961 | 21 | `verified`（已应用） |
| `cesium/modules/planar-route/utils/wayLine/geometry.ts` | `mxwqze8z-33e54a15fa` / `a1` | 手动内联 `isPointOnSegment` 标量算术（V8 JIT 已自动内联+逃逸分析） | 320.2 ms | 323.5 ms | **0.990×** | `[0.945×, 1.063×]` | 1.0004 | 7 | `inconclusive`（**未应用**） |

---

## 四、回归测试、补充修复与门禁验收

### 4.1 新增回归测试（同步更新 `Docs/Guide/backend-structure.md`）
- `backend/tests/test_spatial_performance_parity.py`：覆盖 `reproject_geoms_to_3857` / `reproject_result_to_4326`（2D 快路径、3D Z 保留、GeometryCollection 与非法几何回退、`center_points`）、`do_spatial_aggregation`（grid 严格内部边界语义与顺序、hexbin 逐格 `Polygon.contains` 等价）、`do_fishnet`（与 `shapely.geometry.box/LineString/Point` 严格一致）、`resolve_crs_definition` 缓存拷贝隔离。
  - **测试捕获并修复 1 处真实细节**：Shapely 2 `shapely.transform(..., include_z=None)` 必须显式传入 `include_z=None`（默认 `False` 会丢弃三维 Z 坐标），已在 `backend/api/spatial/utils.py` 中两处修复并复测通过。
- `frontend/tests/cesium/planarRouteParity.test.ts`：覆盖凹多边形面状航线结果等价性与多边形原地修改时的可见图缓存失效。

### 4.2 Automated Verified
- 全仓 7 项静态门禁（全部退出 0）：
  - `CheckStructureTree.py --quiet`：918 / 918，漏登记 0，幽灵 0
  - `CheckDocumentation.py --quiet`：后端 142 / 142，TODO 46 / 46，漏索引 0
  - `CheckConfigRegistry.py -q`：通过
  - `CheckDomainDeps.py frontend/src`：TOTAL 0
  - `CheckVueParadigm.py frontend/src`：88 / 88 通过
  - `CheckUiConventions.py`：通过（硬编码十六进制色值 672 ≤ 基线 703）
  - `CheckVersionConsistency.py`：V3.7.44 一致
- 后端 `uv run pytest -q`：**551 passed, 0 failed**（6.89s，7 warnings，24 subtests passed）
- 前端 `npm run typecheck`：**通过（0 错误）**
- 前端 `npx eslint src --max-warnings=0`：**通过（0 错误、0 警告）**
- 前端 `npx vitest run`：**139 / 140 测试文件、981 / 982 用例通过**（含新增 `planarRouteParity.test.ts`）。唯一失败为既有无关文件 `frontend/public/min-enhanced.js` 中 `hashMode: true`（测试 `tests/config/analyticsHashMode.test.ts` 预期 `hashMode: false`，属仓库既有状态，本次未改动）。
- 临时基准脚本 `frontend/scripts/perf-bench-tmp.ts` 与 `perf-bench-focused-tmp.ts` 已归档至 scratch 并从仓库删除。

### 4.3 Needs Real-Device / Manual Verification
- 真实浏览器中大批量 KML/GeoJSON 矢量加载、属性表渲染、高德矢量抓取裁剪与三维无人机面状航线规划的交互帧率与视觉表现。
- 生产环境高并发空间分析请求（`/api/v1/spatial/analysis`、`resolve_crs`）的延迟与内存曲线。
