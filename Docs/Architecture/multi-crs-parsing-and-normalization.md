# 多坐标系识别、解析与统一规范化架构

> 最后核验：2026-12-19  
> 相关文档：[统一数据导入管线](unified-data-import-pipeline.md) · [多格式数据导入](multi-format-data-import.md) · [双引擎架构](ol-cesium-dual-engine.md) · [实施日志](../LLM_record/26-12/2026-12-19/2026-12-19-multi-crs-import-normalization.md) · [大体积确认日志](../LLM_record/26-12/2026-12-19/2026-12-19-large-file-overlay-confirm.md)

---

## 1. 设计目标与规范坐标契约

系统内部**只维持一套规范坐标体系**，避免将多种投影带混入渲染层、分析层与跨引擎同步层：

| 层级 | 规范坐标系 | 说明 |
| --- | --- | --- |
| **OpenLayers 内部渲染与视图** | `EPSG:3857` | 所有矢量要素与视图统一投影至 Web Mercator |
| **标准交换层 / 中间数据** | `EPSG:4326`（RFC 7946） | 2D→3D 矢量移交、GeoJSON 导出、源几何重投影目标 |
| **Cesium 内部场景** | `EPSG:4326` | 经纬度直读；非 `4326`/`3857` GeoTIFF 优先经后端重投影为 `4326` |

所有多坐标系数据（CGCS2000 分带、西安 1980、北京 1954、UTM、HK80、TWD97、冷门国家/地方 EPSG、自定义 WKT1/WKT2/ESRI PRJ、`+proj=`）均在**导入边界**完成识别、用户确认与变换，再进入统一规范层。

---

## 2. 总体架构与执行流

```mermaid
flowchart LR
    A["用户导入 (点击/拖拽/文件夹/ZIP/KMZ)"] --> B["大体积预检 (largeFileConfirm)"]
    B -->|">= 50 MB / >= 200 MB"| C["GlobalLoading 遮罩确认"]
    C -->|"取消"| Z["CANCELLED"]
    C -->|"继续"| D["格式分发与轻量 CRS 探测"]
    B -->|"< 50 MB"| D

    D --> E{"识别优先级"}
    E --> E1["1. 人工 overrideCrs"]
    E --> E2["2. 文件声明 (.prj / GeoKeys / crs / srsName / SRID=)"]
    E --> E3["3. 坐标量级推断 (含重叠带与带号提示)"]
    E --> E4["4. 兜底 EPSG:4326 (ambiguous 告警)"]

    E1 --> F["非原生 CRS 判定 (crsConfirm)"]
    E2 --> F
    E3 --> F
    E4 --> F

    F -->|"非 4326/3857 且非手动 override"| G["GlobalLoading 遮罩确认 (展示投影/带号/椭球/风险)"]
    G -->|"取消"| Z
    G -->|"继续"| H["统一注册表 (ensureProjectionAvailable)"]
    F -->|"原生 4326/3857 或已 override"| H

    H --> H1["本地 SSOT 公式表 (crsPresets.ts)"]
    H -->|"未命中/复杂 WKT"| H2["后端本地 pyproj (POST /api/geo/crs/resolve)"]
    H2 -->|"兼容降级"| H3["GET /api/proxy/geo/epsg/{code}/proj4"]

    H1 --> I["register(proj4) 同步至 OL + proj4"]
    H2 --> I
    H3 --> I

    I --> J["矢量: reprojectGeoJSON → EPSG:4326 (+ 保留原始快照)"]
    I --> K["OL 栅格: GeoTIFFSource (loadMissingProjection)"]
    I --> L["Cesium / 2D→3D 栅格: rasterio.warp → EPSG:4326 (离线 proj4 bbox 兜底)"]

    J --> M["OL 渲染 (4326 → 3857)"]
    J --> N["Cesium 渲染 (直读 4326)"]
    K --> M
    L --> N
```

---

## 3. 核心模块职责

### 3.1 前端 CRS 核心（`frontend/src/domains/common/data-import/crs/`）

| 文件 | 职责 |
| --- | --- |
| `crsPresets.ts` | **零依赖 SSOT 定义表**：涵盖基础地理系（`4326`/`4490`/`4610`/`4214`/`3857`）、中国三大高斯-克吕格体系（CGCS2000 / 西安 1980 / 北京 1954 的 3/6 度带 × 带号前缀/中央经线四段）、区域投影（`2326` HK80、`3826` TWD97）、UTM 南北半球（`32601–32660` / `32701–32760`）；同时提供 `buildCrsDatumWarning()`。 |
| `crs-engine.ts` | 核心判定与重投影引擎：`resolveDatasetProjection()` 按 `override > .prj > KML > 预探测 > 4326` 顺序解析；`extractWktAuthorityCodeFromText()` 恒取投影 WKT 末尾外层 `AUTHORITY["EPSG", code]`（过滤 `6000–9999` 椭球/基准/单位码）；`reprojectGeoJSON()` 执行坐标变换与坏点要素级丢弃统计。 |
| `crsUtils.ts` | 检测与双端注册桥：`normalizeProjectionCode()`（支持 `EPSG:*`、`ESRI:*`、`EPSG:a+b` 复合码及 `WKT:`/`PROJ:` 别名）、`detectSridHeader()`（EWKT `SRID=xxxx;` 与 `# @crs=`/`# @srid=`）、`inferProjectionFromCoordinatesDetailed()`、`resolveCrsViaBackend()`（内存缓存）、`configureOlProj4Lookup()`（对接 OL 10 `setProjectionCodeLookup`）、`ensureProjectionAvailable()`（**确保定义同时注册进 `proj4` 与 OpenLayers**）。 |
| `crsAware.ts` | 归档与文件预检层：`detectShpProjectionFromPrj()`、`detectKmlProjectionHint()`、`detectGeoJsonProjection()`、`precheckArchiveCrs()`。复杂无码 ESRI PRJ 优先交由 `crs-engine` 或后端 `pyproj` 解析。 |
| `crsConfirm.ts` | 导入前遮罩确认：`isNativeCrs()`（仅 `4326` / `3857` / `CRS84` / `900913` 免确认）、`describeCrsForConfirm()`（生成 UTM / 高斯-克吕格 / 地方系 / WKT / 基准风险摘要）、`confirmNonNativeCrs()`（经 `waitForInput({ kind: 'crs-confirm', display: 'overlay' })` 暂停）。 |
| `sourceSnapshot.ts` | 非响应式 LRU 原始几何快照注册表（单层上限 200k 要素 / 总估算 64 MB / 24 层），支撑导入后在属性弹窗中「重设源坐标系」并按原始数值重新投影。 |
| `coordTransform.ts` | 纯数学 WGS84 ⇄ GCJ-02 非线性偏移函数（不经 `proj4`）。 |

### 3.2 导入前防护与遮罩交互

- **大体积预检**：`frontend/src/domains/common/data-import/largeFileConfirm.ts`
  - 仅读取 `size` / `byteLength` / `length`，不触发文件内容读取；
  - `≥ 50 MB` 触发 `warning`，`≥ 200 MB` 触发 `critical`（上传入口 `useFileUpload.ts` 不再硬拦截 `> 200 MB`，统一交由遮罩让用户决策）；
  - `FileSystemEntry` 目录拖拽前置无法同步读字节数时，在 `useGisLoader.ts` 解平后补做一次确认。
- **统一管线挂起协议**：`pipeline/types.ts` & `pipeline/service.ts`
  - 扩展 `ImportInputKind = 'crs-confirm' | 'large-file-confirm' | 'custom'`、`display: 'overlay' | 'modal'`、`meta?: Record<string, unknown>`；
  - 挂起期间自动暂停任务总超时与无进展超时，并释放并发槽位；
  - `useImportActivity.ts` 对 `display === 'overlay'` 的待确认任务保持在 `GlobalLoading` 遮罩中可见。
- **遮罩渲染**：`frontend/src/domains/common/shell/GlobalLoading.ts` / `GlobalLoading.vue`
  - 通过 `activeTaskEntries` 计算属性派生 `{ task, crsPrompt, largeFilePrompt }`（模板保持纯 JS，禁止 TS 非空断言 `!`）；
  - 用户点击「取消导入」仅抛出 `ImportPipelineError('CANCELLED')`（批量导入时仅取消当前数据集，不污染已加载图层）。

### 3.3 后端离线解析与栅格重投影

| 文件 / 路由 | 职责 |
| --- | --- |
| `backend/core/crs_service.py` | 基于本地 `pyproj` PROJ SQLite 数据库实现 `parse_crs()`、`get_epsg_proj4()`、`resolve_crs_definition()`（含 `datumWarning`）；基于 `rasterio.io.MemoryFile` + `rasterio.warp.reproject` 实现 `reproject_geotiff_bytes()`（输出尺寸保护 `16384` 边长 / `64M` 像素，透传波段、NoData 与标签）。 |
| `POST /api/geo/crs/resolve`（`backend/api/crs.py`） | 纯本地元数据解析（输入上限 16 KB，零外网请求），返回 `{ authority, code, name, proj4, wkt2, isProjected, isGeographic, units, areaOfUse, datumWarning }`。 |
| `POST /api/geo/raster/reproject`（`backend/api/crs.py`） | 流式限额 100 MB 的 GeoTIFF 上传重投影，支持 `source_crs` 覆盖与 `target_crs`（`EPSG:4326` / `EPSG:3857`），返回 GeoTIFF 字节及 `X-Source-CRS` / `X-Target-CRS` / `X-Datum-Warning` 等响应头。 |
| `GET /api/proxy/geo/epsg/{epsg_code}/proj4`（`backend/api/external_proxy.py`） | 优先查询本地 `pyproj` 离线数据库，未命中时再回退上游 `epsg.io`（保持旧接口兼容）。 |

---

## 4. 中国常用 EPSG 分段与本地校验口径

以下区间均已通过后端 `pyproj` 数据库实测核对（`crsPresets.ts` 唯一维护）：

| 体系 | 椭球 | 6 度带（含带号） | 6 度带（中央经线） | 3 度带（含带号） | 3 度带（中央经线） |
| --- | --- | --- | --- | --- | --- |
| **CGCS2000** | `GRS80` | `4491–4501` | `4502–4512` | `4513–4533` | `4534–4554` |
| **西安 1980** | `IAU76` | `2327–2337` | `2338–2348` | `2349–2369` | `2370–2390` |
| **北京 1954** | `krass` | `21413–21423` | `21453–21463` | `2401–2421` | `2422–2442` |

- 常用地方系：`EPSG:2326`（Hong Kong 1980 Grid）、`EPSG:3826`（TWD97 / TM2 zone 121）。
- 历史错误备忘：旧版曾将 `EPSG:2387–2390` 误标为 CGCS2000 6 度带，已修正为**西安 1980 3 度带 CM 126°E–135°E**。

---

## 5. 各格式拦截与处理要点

| 格式 | 识别来源 | 遮罩确认时机 | 转换与渲染方式 |
| --- | --- | --- | --- |
| **GeoJSON / JSON** | `crs` 成员 → 坐标量级推断 | `reprojectGeoJSON` / `readGeoJsonCooperatively` 之前 | `overrideCrs` 透传至 `gisInlet.dispatch`；转 `4326` 后剥离 `crs` 成员并保留快照 |
| **Shapefile** | `.prj` WKT → 后端 `pyproj` → 量级推断 | 有 `.prj` 时在 `shpjs` 解析大几何体**之前**；无 `.prj` 时在 `reprojectGeoJSON` 之前 | 转换后输出 `4326`；OL 单 `.shp` 路径不再重复探测；保留原始快照 |
| **KML / KMZ** | `srsName` → 坐标量级推断 | OL `readFeatures` / Cesium XML `<coordinates>` 重投影之前 | 支持 `overrideCrs` 覆盖错误 `srsName` |
| **CSV / WKT / EWKT** | `overrideCrs` → `SRID=` / `# @crs=` → 量级推断 | `reprojectGeoJSON` / `readGeoJsonCooperatively` 之前 | `parseWktToGeoJSON` 自动剥离 `SRID=xxxx;` 前缀 |
| **GeoTIFF（OL）** | `overrideCrs` → GeoKeys（优先 `ProjectedCSTypeGeoKey`） | 仅读轻量 GeoKeys 后、瓦片解码渲染之前 | `configureOlProj4Lookup()` + `loadMissingProjection: true` + 预注册 |
| **GeoTIFF（Cesium / 2D→3D）** | `overrideCrs` → GeoKeys（`900913` 归一 `3857`） | 仅读 GeoKeys 后、后端重投影或 canvas 渲染之前 | 非 `4326`/`3857` 优先调用 `POST /api/geo/raster/reproject`；后端离线时退化为 `proj4` 包围盒近似并告警 |

### 坐标量级推断规则（`inferProjectionFromCoordinatesDetailed`）

- `|x| ≤ 180` 且 `|y| ≤ 90` → `EPSG:4326`（`high`）
- `|x| < 1e6` → 无带号平面坐标（`ambiguous`）
- `13.5e6 ≤ |x| ≤ 15.0e6` 且 `|y| ≤ 8.5e6` → 与 6 度带 13/14 带重叠（`ambiguous`）
- `1e6 ≤ |x| ≤ 15.5e6` 且 `|y| ≤ 8.5e6` → `EPSG:3857`（`medium`）
- `15.5e6 < |x| ≤ 46e6` → 疑似带号前缀平面坐标，提示候选带号 `Math.floor(|x| / 1e6)`（`ambiguous`）

---

## 6. 当前能力边界与后续演进方向

当前连着后端时可解析**绝大多数标准 EPSG**（含冷门国家/地方网格、Lambert/Albers、StatePlane 英制单位、极区球面投影、复合 CRS、`ESRI:*` 等），但仍存在以下明确边界：

1. **中国加密偏移系（`GCJ-02` / `BD-09`）**：非 EPSG 标准投影；目前仅 2D 右键菜单支持 `WGS84 ⇄ GCJ-02`，导入入口尚未接入 `GCJ-02` / `BD-09` 自动纠偏。
2. **七参数 / 格网高精度基准转换**：`to_proj4()` 可能丢失部分 PROJ 精密基准格网信息；西安 80 / 北京 54（数十至百米级）及 OSGB36 / NAD27 / GDA94↔GDA2020 等在前端 `proj4` 下仅作近似转换（已对老基准弹出 `datumWarning`）。
3. **前端 `proj4.js` 未实现的冷门投影算子**：极少数特殊投影即使后端解析成功，前端执行 `proj4(...)` 仍可能失败。
4. **垂直 / 复合高程基准**：如 `EPSG:4326+5773`、`EPSG:5555`，前后端已可识别并直通 `pyproj` 解析，但当前仅变换水平 `(x, y)`，**Z 值原样透传**（已在确认卡片注明）。
5. **无声明工程独立坐标 / 严格 `(lat, lon)` 轴序**：前者需人工指定；后者需显式轴序交换机制。

**推荐后续演进顺序**：① 导入期接入 `GCJ-02` / `BD-09`；② 新增后端 `pyproj.Transformer` 矢量重投影兜底接口（解决精密七参数/格网与冷门算子）。

---

## 7. 自动化测试

- 后端：[test_crs_service.py](../../backend/tests/test_crs_service.py)（覆盖 EPSG 2387–2390/4547/4527/4490/2326/3826/2154、WKT1/ESRI PRJ、URN、`+proj=`、基准警告、`rasterio` GeoTIFF `4547 → 4326/3857` 往返）。
- 前端：[multiCrsImport.test.ts](../../frontend/tests/crs/multiCrsImport.test.ts)（覆盖预设修正、WKT 末尾 `AUTHORITY` 提取、自定义别名同步注册到 OL、重叠带与带号推断、`SRID=`/EWKT、`crsConfirm` 遮罩确认/取消状态机）及 [largeFileConfirm.test.ts](../../frontend/tests/data-import/largeFileConfirm.test.ts)。
