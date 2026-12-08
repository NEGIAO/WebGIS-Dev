# GeoJSON 导出收敛为严格 RFC 7946（含 ArcGIS Pro 导入失败定位）

- **日期与时间**：2026-12-06 13:45
- **任务等级**：L2（Bug 修复，2 个文件，约 225 行）

> **版本归并说明**：本日志所属改动与同批其余迭代（内部号 V3.7.24–V3.7.31 共 8 个）一并归并为唯一版本 **V3.7.24**，详见 [CHANGELOG](../../../Guide/CHANGELOG.md)。日志内容按当时实施过程记录，不回溯改写；文中出现的 V3.7.25–V3.7.31 均为归并前的内部迭代号。

---

## 一、问题分析

### 核心症状

用户从系统「图层导出 → GeoJSON」得到 `缓冲区_30m_1_wgs84.geojson`，QGIS 可正常打开，
ArcGIS Pro 通过 `Add data` 导入报错 `Failed to add data: <路径>`。

### 定位过程

1. **排除文件损坏**：JSON 语法合法、无 BOM、坐标纯二维、外环精确闭合。
2. **规范审计**（脚本逐项核验 RFC 7946）：仅 2 处违规 —— 根对象带 `metadata` 成员、外环顺时针。
3. **几何有效性**：885 条边两两求交，自相交 0 处；面积约 1.83 km²，属正常缓冲区。
4. **第一次修正后仍失败**：删除 `metadata`、外环绕向归一为逆时针后，`Add data` 仍报同一错误。
5. **结论修正**：文件内容不是阻塞点。Esri 官方仅为 GeoJSON 提供 **JSON To Features** 一条转换路径
   （文档明确：`.geojson` 扩展名由该工具识别，且必须指定 Geometry Type）；
   `Add data` 是通用数据源入口，不是 GeoJSON 的受支持入口。

### 根本原因（分两层，不可混淆）

| 层次 | 原因 | 状态 |
|---|---|---|
| **直接原因**（本次导入失败） | 用 `Add data` 打开 GeoJSON，入口不受支持 | 需用户改走 JSON To Features |
| **规范缺陷**（导出件质量问题） | ① 根级 `metadata` foreign member；② 外环顺时针；③ `Circle`/`GeometryCollection` 会产出非法几何 | 已修 |

### 受影响模块

`frontend/src/domains/common/layer-tree/actions/` —— 图层导出链路（CSV / TXT / GeoJSON / KML 共用）。
KML 分支未改动；CSV/TXT 分支仅因 `collectFeatureVertices` 接入归一化而间接受益。

---

## 二、修改内容

### 2.1 `exportFormatting.ts`（新增 206 行）

1. **`normalizeExportGeometry`**：递归把 `ol.geom.Circle` 离散为 64 边多边形，
   并把 `GeometryCollection` 重建为子几何已归一的新集合。
   **必须在源投影（EPSG:3857）下展开** —— 若先转 4326 再展开，`Circle.transform` 会把半径按度缩放，圆被压成椭圆。
2. **`serializeLonLatGeometry`**：按类型序列化 Point / MultiPoint / LineString / MultiLineString /
   Polygon / MultiPolygon / GeometryCollection；不支持的类型返回 `null`（调用方跳过），
   不再兜底成 `{type:'Point', coordinates:[]}`。`GeometryCollection` 输出 `geometries` 而非 `coordinates`。
3. **`normalizeGeoJsonRing`**：取整 → 去相邻重复点 → 补闭合 → 鞋带公式判面积 → 按右手定则定向；
   退化环（面积 0 或点数不足）返回 `null`。
4. **`normalizePolygonRings`**：外环必需；内环非法则丢弃该内环，不因此废掉整个面。
5. **`toGeoJsonGeometry`**：统一入口，`normalizeExportGeometry` → clone → transform → 序列化。
6. **`GEOJSON_COORD_DECIMALS = 7`**：坐标保留 7 位小数（≈1.1 cm）。
7. **`collectFeatureVertices`**：接入 `normalizeExportGeometry`，CSV/TXT 导出 Circle 不再静默丢要素。

### 2.2 `layerExportService.ts`（改 49 行）

1. GeoJSON 分支改用 `toGeoJsonGeometry`，删除四个**完全相同**的 `if` 分支死代码
   （`Circle` 与 `GeometryCollection` 的 bug 正藏在这里）。
2. 根对象只保留 `type` + `features`，移除 `metadata`。
3. `几何类型` 属性改取序列化后的真实类型，不再写 `geomType || '未知'`。
4. 全部要素被跳过时给出警告，不再导出空 FeatureCollection。

---

## 三、修改原因

原实现把业务元数据挂到 GeoJSON 根对象，并直接 `JSON.stringify` 几何的 `getCoordinates()` 结果。
QGIS / GDAL 对此宽容，Esri 系解析器明显更严，导致导出件在跨工具流转时踩坑。
同时几何分支用四个相同条件的 `if` 掩盖了 `Circle` / `GeometryCollection` / 未知类型的非法输出路径。

---

## 四、影响范围

- 图层导出 → GeoJSON（主要）
- 图层导出 → CSV / TXT（仅 Circle 图层的顶点展开行为变化：由「丢要素」变为「正常导出」）
- KML 导出：**未改动**
- 未触及：鉴权、底图链路、数据库、URL 参数、场景数据注册

---

## 五、解决方案

| 方案 | 评价 |
|---|---|
| 仅删除 `metadata` | 不足以解决导入失败，且未覆盖几何合法性 |
| 保留 `metadata`，改用第三方库（如 `@turf/rewind`） | 引入新依赖，与「不新增依赖」倾向冲突；且仍需处理 Circle |
| **收敛到单一序列化函数 + 严格 RFC 7946 输出（选用）** | 无新依赖，一处收口，可单测；规范符合性可脚本审计 |

实施步骤：先审计确认违规面 → 抽出纯函数（可测）→ 改分支调用 → 脚本复验 → 门禁。

---

## 六、性能指标

- 导出文件体积：85174 B → 72024 B（**-15.4%**），源于坐标精度由 16~17 位有效数字收敛到 7 位小数。
- 逐点偏差：≤ 5.5 mm（纯取整误差，7 位小数理论误差 1e-7/2 度 ≈ 5.5 mm）。
- 渲染 / 加载性能：未实测。

---

## 七、测试方案

### Agent 已执行

| 项目 | 结果 |
|---|---|
| RFC 7946 逐项审计（根成员 / 环闭合 / 绕向 / 位置维度 / 重复点） | 修复后 **0 违规** |
| 自相交检测（885 条边两两求交） | **0 处** |
| 临时 vitest 用例 5 项（顺时针→逆时针、内环→顺时针、Circle→Polygon、GeometryCollection 用 `geometries`、取整去重） | **5/5 通过**，用例已删除 |
| `npx vue-tsc --noEmit` | **0 错误** |
| `npx eslint <2 files>` | **0 问题** |
| `python Scripts/CheckDomainDeps.py` | **0 违规** |
| `python Scripts/CheckStructureTree.py` | **781/781，漏登记 0，幽灵条目 0** |
| `python Scripts/CheckConfigRegistry.py` | 见第八节（未涉及配置 key） |

### 待用户实机验证

1. ArcGIS Pro → `分析` → `工具` → **JSON To Features**：
   - 输入 `E:\Google\probe_minimal.geojson`，几何类型选 **Polygon** → 预期生成 1 个面要素。
2. 若第 1 步通过，再试 `E:\Google\buffer_30m_1_pro.geojson`（ASCII 字段名）→ 预期属性字段完整。
3. 回到系统重新导出一次 GeoJSON，确认根对象只含 `type` / `features`，且外环逆时针。
4. 用 QGIS 复验修复后文件，确认几何位置与面积未变。

---

## 八、变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/common/layer-tree/actions/exportFormatting.ts` | 新增 GeoJSON 序列化纯函数族 + Circle/GeometryCollection 归一 |
| `frontend/src/domains/common/layer-tree/actions/layerExportService.ts` | GeoJSON 分支改用 `toGeoJsonGeometry`，移除根级 `metadata` |

> 仓库外产出（不纳入版本控制）：`E:\Google\缓冲区_30m_1_wgs84_fixed.geojson`、
> `buffer_30m_1_wgs84.geojson` / `.json`、`probe_minimal.geojson`、`buffer_30m_1_pro.geojson`。

---

## 九、遗留与风险

1. **⚠️ 已自报：前期结论存在未验证断言。**
   首次定位时把「根级 `metadata` 导致 ArcGIS Pro 拒绝」当作既定事实写入代码注释，
   实际删除后仍失败。代码注释已改为「规范合规 + 防御性修正，不能单独解决导入失败」，
   本日志记录该次误判以正视听。属 §2.6「禁止臆造事实」的边界情形，后续凡涉及第三方工具行为
   一律先标注「⚠️ 未验证」。
2. **`Add data` 失败的确切内部判据未取得**。本次结论基于 Esri 官方文档（GeoJSON 仅由
   JSON To Features 承接）与实测复现，未拿到 ArcGIS Pro 的具体错误码。
3. **字段名风险未消除**：原属性 `_analysisType` / `_gid` 以下划线开头，违反 ArcGIS
   「字段名须以字母开头」规则。已产出 `buffer_30m_1_pro.geojson` 作为规避版本，
   但**导出代码本身未做字段名清洗** —— 是否要在导出时自动规范化字段名，需用户决策。
4. **导出仍硬编码 `EPSG:3857 → EPSG:4326`**。当前图层几何恒存于 3857，故成立；
   若后续引入非 3857 图层，此假设会失效。属既有约束，本次未改。
5. **跨反子午线多边形**的绕向判定用平面鞋带公式，会失效。本项目数据范围不涉及，未处理。
6. 顺带发现但**未修改**（按 §2.5 不越权）：`export.geojson` 等历史导出件同样带根级
   `generator` / `copyright` / `timestamp` foreign member；如后续要统一治理，建议单独立项。
