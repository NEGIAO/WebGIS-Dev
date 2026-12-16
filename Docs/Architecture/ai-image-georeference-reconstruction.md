# AI 影像地理重建架构（GeoTIFF / GeoJSON / 3D Tiles 坐标回注）

> 状态：**已实现并持续加固**（设计批准 2026-12-11，V3.7.28 落地；V3.7.29–V3.7.37 陆续补强；V3.7.38 扩展 2D 矢量与 3D 模型）
> 功能定位：把地图框选范围导出为**无坐标 PNG**供外部 AI/Blender/Agent 编辑（超分、要素提取、矢量建模、三维建模），再把外部产物**无损锚定回原地理范围**：栅格 → GeoTIFF、局部 GeoJSON → RFC 7946 WGS84 GeoJSON、局部 GLB → 3D Tiles 1.1 ZIP，均可回到 2D/3D 地图参与量测与分析。
> 权威来源：本文结合「设计文档 + 实际代码」整理；原始方案见 [`../TODO/archive/2026-12-11-geotiff-ai-roundtrip-plan.md`](../TODO/archive/2026-12-11-geotiff-ai-roundtrip-plan.md)，实施记录见 [`../LLM_record/26-12/2026-12-11/2026-12-11-geotiff-ai-roundtrip.md`](../LLM_record/26-12/2026-12-11/2026-12-11-geotiff-ai-roundtrip.md)。

---

## 1. 一句话架构

**产物内容与地理语义解耦**：本平台不接任何生图/建模/矢量化模型；外部工具只改内容，平台负责位置。导出的 PNG 带坐标元数据副本，栅格回注用「原始幅面 ÷ 实际像素数」现算六参数；矢量与模型回注复用同一幅面不变量，分别映射到 WGS84 与 ENU→ECEF，**全程不重采样、不改外部产物内容**。

```
框选范围 + 底图 → 后端选 z / 裁瓦片 → PNG(tEXt) + .georef.json
      → 外部 AI / Blender / Agent 产出
      ├─ 编辑影像 (±sidecar) → restore → GeoTIFF（四角自检）
      ├─ 局部 GeoJSON + sidecar → restore-vector → RFC 7946 WGS84 GeoJSON
      └─ 局部 GLB + sidecar → restore-3d → tileset.json + model.glb 的 3D Tiles 1.1 ZIP
      → 走既有导入管线回到地图
```

---

## 2. 边界与准入

| 纳入 | 不纳入 |
|---|---|
| `/api/georef/{estimate,export,restore,restore-vector,restore-3d}` 五个端点 | 生图/建模/矢量化模型 API、密钥与模型配额 |
| TopBar 功能菜单入口 + SidePanel 独立面板（三段式向导，栅格/矢量/模型三模式） | 编辑后图层自动上地图（用户走既有数据导入） |
| PNG 内嵌 `tEXt` + `.georef.json` 双元数据通道；矢量/模型强制 `.georef.json` | 世界文件 `.pgw`、外部坐标文件猜测 |
| 复用既有底图预设、瓦片引擎、登录态、SSRF 校验、3D Tiles 导入管线 | 代理 / 纠偏 / `/proxy/*` / `/tiles/*`（平台红线，见 `tile-rectify-system.md`） |
| 导出/所有回注**不扣下载配额**，但按主体限频 | 配额扣减（用户 2026-12-11 明确决策） |

依赖：`pillow`、`rasterio`、`python-multipart`、`shapely`、`pyproj`、`numpy` 均已在 `backend/pyproject.toml`，**零新增 Python 依赖**；`app.py` 仅增加 `georef_router` 挂载，不挂 `tiles_router`。

---

## 3. 数学不变量（实现的硬约束）

| 不变量 | 说明 | 代码落点 |
|---|---|---|
| 六参数仿射 | 正北向上、无旋转：`Affine(sx, 0, x0, 0, -sy, y0)` | `georef_engine.restore_geotiff()` |
| 范围守衡 | `sx = width_m / W_actual`，`sy = height_m / H_actual`；**不能照抄源分辨率** | 同上 |
| 不重采样 | 像素逐字节保留，只写 GeoTIFF 标签；Lanczos 仅用于导出时的**降采样**（永不放大） | `export_png()` / `restore_geotiff()` |
| `PixelIsArea` | GeoKey 1025=1，tiepoint 指向左上角像素**外角** | `metadata.py`：`(x0,y0)` 定义 |
| EPSG:3857 同构 | 与瓦片金字塔同构（156543.034/2^z），不做重投影 | `plan_export()` 用 3857 幅面 |
| 四角自检 | 回读 GeoTIFF，四角偏差必须 `< 1e-6`，否则报错 | `restore_geotiff()` 尾部 |
| 矢量线性映射 | `X=x0+nx·width_m`、`Y=y0−ny·height_m`；`nx/ny` 由 `pixel` / `normalized_1` / `normalized_1000` 归一，`pyproj` 转 WGS84 | `vector_engine.restore_vector_geojson()` |
| 矢量拓扑合规 | `make_valid()` 修复并计数，`orient(sign=1.0)` 满足 RFC 7946，`properties` 与第三维 `z` 原样保留 | 同上 |
| 模型尺度修正 | `true_width_m=width_m·cos(lat_c)`、`true_height_m=height_m·cos(lat_c)`；中心/四至由投影坐标现算，不信任展示用 `bbox_4326` | `model3d_engine.restore_model3d_tileset()` |
| Blender→glTF→3D Tiles | Blender `(E,N,U)` 经默认 `+Y Up` 导出写为 glTF `(E,U,−N)`；Cesium 加载 `.glb` 自动还原 ENU，故 `root.transform` **只做 ENU→ECEF，不额外绕 X 轴旋转 90°** | 同上 + `tilesetLoader.ts` |
| 传输快照 | 元数据 `(x0,y0,width_m,height_m)` 在导出时固化，编辑后尺寸/局部坐标系变化不影响范围 | `metadata.py` v1 契约 |

---

## 4. 总体架构图

```mermaid
flowchart TD
    subgraph FE["前端（Vue 3；导出框选依赖 OpenLayers）"]
        MENU["TopBar 功能菜单 → emit('open-georef')"]
        HOME["HomeView.openGeorefPanel()<br/>强制切回 OL 2D（ExtentPicker 依赖 provide('olMap')）"]
        SIDE["SidePanel v-show='georef' 懒加载"]
        STUDIO["GeorefStudio.vue / .ts<br/>框选 + 底图预设 + 三段式向导<br/>步骤2提示词：栅格 / 2D 矢量 / 3D Blender<br/>步骤3回注：栅格 / 矢量 / 模型"]
        API["api/georef.ts<br/>estimate / export / restore / restore-vector / restore-3d<br/>长超时 · 进度 · multipart"]
        UTIL["georefTransfer.ts · georefAspectRatio.ts<br/>georefPromptPresets.ts（tw/th 真实地面尺寸）"]
    end

    subgraph BE["后端（FastAPI）"]
        R1["GET /estimate → plan_export()"]
        R2["POST /export → plan_export → _resolve_valid_zoom → export_png"]
        R3["POST /restore → restore_geotiff"]
        R4["POST /restore-vector → restore_vector_geojson"]
        R5["POST /restore-3d → restore_model3d_tileset"]
        ENG["georef_engine.py"]
        VEC["vector_engine.py：Shapely + pyproj"]
        M3D["model3d_engine.py：GLB AABB + 3D Tiles 1.1 ZIP"]
        META["metadata.py：GeorefMetadata v1"]
        THR["throttle.py：按主体滑动窗口限频"]
        TILE["domains/tiles/download/tile_engine.py"]
    end

    MENU --> HOME --> SIDE --> STUDIO
    STUDIO --> API
    API --> R1 --> ENG
    API --> R2 --> ENG --> TILE
    API --> R3 --> META --> ENG
    API --> R4 --> META --> VEC
    API --> R5 --> META --> M3D
    R2 -.-> THR
    R3 -.-> THR
    R4 -.-> THR
    R5 -.-> THR
    R2 -.->|"不扣配额"| FREE["无配额扣减"]
    R3 -.-> FREE
    R4 -.-> FREE
    R5 -.-> FREE
    STUDIO -.->|"步骤2：外部 AI / Agent / Blender"| AI["Gemini / GPT / 千问 / 豆包 / 混元 / Blender"]
    AI -.->|"PNG / GeoJSON / GLB"| STUDIO
    M3D -.->|"3D Tiles ZIP"| IMPORT["Cesium 既有本地导入管线<br/>blob URL 重写 content.uri → model.glb"]
```

---

## 5. 后端设计

### 5.1 模块与职责

```
backend/domains/tiles/georef/
├── __init__.py          # 子域出口
├── router.py            # 五个端点、Pydantic 请求模型、登录态、限频、上传限制
├── georef_engine.py     # plan_export / 层级探测 / PNG 导出+tEXt / GeoTIFF 回注+自检
├── vector_engine.py     # 局部 GeoJSON → RFC 7946 / Shapely 拓扑修复 + pyproj
├── model3d_engine.py    # 局部 GLB → ENU/ECEF root.transform → 3D Tiles 1.1 ZIP
├── metadata.py          # GeorefMetadata v1（Pydantic）与 tEXt↔JSON 解析
└── throttle.py          # 进程内滑动窗口（按配额主体，非 IP）
```

### 5.2 端点契约

**`GET /api/georef/estimate`**（登录态，不限频）

- 参数：`bbox=minLon,minLat,maxLon,maxLat`、`max_edge∈{512,1024,1536,2048}`、`max_zoom∈[1,22]?`
- 返回：`{status, zoom, tile_count, out_w, out_h, resolution_m, ground_width_m, ground_height_m, clipped}`
- 纯算术，不请求瓦片；与 export 共用 `plan_export()`，避免预览/执行漂移。

**`POST /api/georef/export`**（登录态，限频，不扣配额）

请求体：

```json
{
  "tile_url_template": "https://.../{z}/{x}/{y}.png",
  "bbox": [minLon, minLat, maxLon, maxLat],
  "bbox_crs": "EPSG:4326",
  "max_edge": 1024,
  "max_zoom": 18,
  "basemap_name": "Google Satellite"
}
```

响应（JSON 而非文件流，便于前端一次落两个文件）：

```json
{
  "image_base64": "iVBORw0...",
  "image_filename": "georef_google-satellite_1024.png",
  "metadata_filename": "georef_google-satellite_1024.georef.json",
  "metadata": { /* §6 */ },
  "info": { "zoom": 16, "planned_zoom": 17, "tile_count": 9, "downloaded_tiles": 9,
            "out_w": 1024, "out_h": 768, "native_w": 1024, "native_h": 768,
            "resolution_m": 0.28, "resampled": false }
}
```

流程：

1. `_validate_tile_template()`（必须含 `{z}/{x}/{y}` 且非内网）+ `_normalize_bbox()`；
2. `plan_export()` 选 z（见 §5.3）；
3. `_resolve_valid_zoom()` 从计划层级向下探测有效影像（最多 5 级）；
4. `build_geotiff_from_tiles()` + `clip_geotiff_to_bbox()` 得到精确 bbox；
5. rasterio 读 3 波段 uint8，`out_long = min(max_edge, native_long)`，仅当缩小时用 Lanczos；
6. Pillow 写 PNG（`optimize=True`），`PngInfo.add_text("georef", json)`；
7. 从**裁剪后栅格 transform 现算** `x0/y0/width_m/height_m` 写 sidecar；
8. `TemporaryDirectory` 自动清理；不扣配额。

**`POST /api/georef/restore`**（登录态，限频，`multipart/form-data`，不扣配额）

- 字段：`image`（PNG/JPEG/WebP，≤8192×8192，≤32MB）、`metadata`（可选 `.georef.json`，≤1MB）。
- 元数据源优先级：**sidecar 权威** → PNG `tEXt` 回落（外部平台重编码常丢 tEXt）。
- 流程：PNG 截断预检（仅缺 IEND 可无损补齐）→ 像素流校验 → EXIF 方向归一 → 4 波段 alpha 判定 → 现算 `sx/sy` → `Affine` + WKT 写 GTiff（LZW、≥256px 用 TILED、>20M 像素 BIGTIFF）→ 回读四角/波段自检 → 返回 `image/tiff` blob。
- 响应头：

| 头 | 含义 |
|---|---|
| `Content-Disposition` | UTF-8 编码的 `{safe_name}_restored.tif` |
| `X-Georef-Aspect-Warning: 1` | 宽高比偏差 > 2%（AI 加边框/裁切，按同范围拉伸） |
| `X-Georef-Downscaled-Warning: 1` | 输出像素低于导出像素（范围正确但细节被降采样） |
| `X-Georef-Alpha-Preserved: 1` | 检测到透明像素并以 4 波段 RGBA 保留（`ALPHA=YES`） |

#### `POST /api/georef/restore-vector`（V3.7.38，登录态，限频，不扣配额）

- `multipart/form-data`：`geojson`（`FeatureCollection` / `Feature` / 单几何，≤16MB）与**必需** `metadata`（`.georef.json`，≤1MB）。
- 查询参数：`coord_space=pixel|normalized_1|normalized_1000`（默认 `pixel`）、`source_w/source_h`（可选，默认 `meta.out_w/out_h`）。
- 流程序列：`parse_metadata()` → 归一化 Feature → `make_valid()` / `orient(sign=1.0)` → Shapely 2 批量坐标回调（`pyproj.Transformer(meta.crs → EPSG:4326, always_xy=True)`，第三维原样保留）→ 中心/四角逆投影自检（容差 `max(1e-6, 1e-12 × 坐标量级)`，避免大坐标误报）。
- 响应：`application/geo+json`，UTF-8 `Content-Disposition` 为 `{safe_stem}_restored.geojson`；`X-Georef-Feature-Count` 必有，`X-Georef-Repaired-Features` / `X-Georef-Out-Of-Bounds` 仅在 >0 时返回。
- sidecar 必填原因：GeoJSON 没有 PNG `tEXt` 通道，无法从文件本身恢复幅面契约。

#### `POST /api/georef/restore-3d`（V3.7.38，登录态，限频，不扣配额）

- `multipart/form-data`：`model`（glTF 2.0 `.glb`，magic `glTF` + version 2，≤64MB）与**必需** `metadata`。
- 查询参数：`scale_mode=metric_enu|canvas_fit`（默认 `metric_enu`）、`altitude_m`（默认 0）、`heading_deg`（默认 0）。
- 包围盒：纯 `struct` + `json` + `numpy` 解析 GLB JSON chunk 默认 scene；用 accessor `min/max` 与节点 TRS/matrix 的 8 角点求 glTF AABB，再按 `(E,U,−N) → (E,N,U)` 映射为 ENU。
- `metric_enu`：缩放恒为 1，适合 Blender 按真实米建模；`canvas_fit`：等比 `s=min(true_width_m/dx, true_height_m/dy)`、水平居中、底面 `min_z` 归零，适合图生 3D/全幅网格。两者均按 `root.transform = M_enu_to_ecef · M_heading · M_local_fit` 组合。
- 响应：`application/zip`（`tileset.json` + `model.glb` 位于根目录），`X-Georef-3D-Scale-Mode` / `X-Georef-3D-Ground-Size` / `X-Georef-3D-Auto-Scale` 暴露实际模式、真实地面尺寸与缩放倍数。
- `tileset.json`：`asset.version='1.1'`、`asset.extras.georef`（中心经纬度/模式/真实尺寸/高度/偏航/缩放）、`geometricError=max(true_width_m,true_height_m)`、`root.transform` 16 元素**列主序**、`boundingVolume.region` 由「变换后模型 8 角点经 ECEF→WGS84」求包络（弧度四至 + 椭球高区间，覆盖 heading 旋转 / `canvas_fit` 缩放 / `altitude_m` 偏移）、`refine='ADD'`、`content.uri='model.glb'`。

### 5.3 自动选层级（`plan_export` + `_resolve_valid_zoom`）

- `target_res = max(width_m, height_m) × cos(center_lat) / max_edge`（**地面分辨率**，不能直接用 3857 平面幅面）；
- `zoom = resolution_to_zoom(target_res, center_lat)`（ceil：不劣于目标档位，高档位必须真请求更细瓦片）；
- 提供 `max_zoom` 时封顶 `min(zoom, max_zoom)`（避免对只到 z18 的底图请求 z20/z21）；
- **瓦片数 > `MAX_EXPORT_TILES`（实现为 256）直接 400 要求缩小范围，不静默降清晰度**（原方案写 64，实现已放宽）；
- 输出长边 < `MIN_EXPORT_EDGE=256` → 400；
- 高 zoom 空瓦片/统一占位图探测：取最多 3 个代表坐标（单瓦片时加 1 邻片），多片 SHA-256 完全相同视为占位图，逐级下探最多 5 级；全失败 → 502/400 要求换范围或底图。

### 5.4 透明与截断的工程处理（V3.7.29–V3.7.37 加固）

- **透明底 PNG**：旧实现把 alpha 合成到白底，回注后出现白色实心块；现在只要确有非不透明像素就写 4 波段 RGBA，`ALPHA=YES` 让 GDAL 登记 `ColorInterp.alpha`；**不写 GDAL 内部 mask**（1-bit 会把半透明边缘二值化）。全不透明时仍写 3 波段，避免 25% 体积浪费。
- **截断 PNG**：`_inspect_png_truncation()` 区分“仅缺 IEND”（无损补齐）与“真实数据缺失”（明确拒绝）；`_validate_png_pixel_stream()` 防 zlib 提前结束导致的半张图。
- **安全**：`estimate` 不限频（纯算术、防抖高频调用）；`export/restore` 由 `throttle.py` 按**配额主体**（username / guest_uid，非可伪造 IP）做进程内滑动窗口，默认 12 次/60 秒，配置键 `GEOREF_RATE_LIMIT_MAX` / `GEOREF_RATE_LIMIT_WINDOW_SECONDS`，超限 429 + `Retry-After`。

### 5.5 元数据契约 v1（`.georef.json` 与 PNG tEXt 共用）

```json
{
  "version": 1,
  "crs": "EPSG:3857",
  "crs_wkt": "PROJCRS[...]",
  "x0": -9215263.8773,
  "y0": 3238443.8633,
  "width_m": 256.0,
  "height_m": 192.0,
  "out_w": 1024,
  "out_h": 768,
  "bbox_4326": [-82.7821, 27.9144, -82.7798, 27.9164],
  "basemap_name": "Google Satellite",
  "exported_at": "2026-12-11T11:30:00+08:00"
}
```

- `version` 恒为 1；`width_m/height_m > 0`；WKT ≤ 8192 字符；
- `validate_bounds()`：有限数、Web Mercator 覆盖内、幅面有效；
- `out_w/out_h` 仅为提示，**不约束还原尺寸**；`bbox_4326` 仅展示。

### 5.6 2D / 3D 坐标契约细节

**2D 局部坐标语义**：三个 `coord_space` 共享「左上原点、`+u` 向右、`+v` 向下」；`normalized_1000` 适配多模态模型常见的 0–1000 整数输出。越界判定容差 `1e-6`，只统计不裁剪，避免静默改变外部产物。非法几何先 `make_valid()`（可能拆为 MultiPolygon），再做 RFC 7946 环向归一；因此测试按角点集合而非原始顶点顺序比对。

**3D 坐标链**：

```
Blender Z-up (E,N,U)
  -- 默认 +Y Up 导出 --> glTF (E,U,-N)
  -- Cesium 3D Tiles 自动转换 --> (E,N,U)
  -- root.transform --> ECEF 地点原点
```

不再叠加额外的 X 轴 90° 旋转，否则会把北向误当高度。`center_lon/center_lat` 由 `meta.crs → EPSG:4326` 现算；`boundingVolume.region` 按 `root.transform` 变换后的 8 个局部角点经 `EPSG:4978 → EPSG:4979` 求包络（heading 旋转、`canvas_fit` 缩放或 `altitude_m` 偏移后模型会偏离原始幅面，若沿用未旋转幅面四至，Cesium 视锥剔除可能在部分视角裁掉模型）；`altitude_m` 是相对椭球面的权威高度偏移，生成端不硬编码地形高程。

**本地 ZIP 导入闭环**：`tilesetLoader.ts` 将 ZIP 内 `tileset.json` 与 `model.glb` 全部映射为 blob URL，`rewriteTilesetContentUrls()` 同时处理 `content.url` 与 `content.uri` 且不按扩展名过滤，因此 `content.uri='model.glb'` 会被改写为 blob URL；3D Tiles 1.1 的 `.glb` 可直接被 Cesium 1.146 加载。回注产物的 `asset.extras.georef` 作为识别标记，导入时记录 `materialMode='none'` 并跳过白膜贴图覆盖，保留 Blender/AI 原始材质；普通 tileset 仍走 `baimo`。

**地理坐标锁定（V3.7.38 修复）**：`asset.extras.georef` 同时表示 `root.transform` 已是导出时的精确 WGS84/椭球高位姿，**不得再被地形自动配准改写**。`fitTilesetToTerrain()` 识别 georef 后直接返回（不采样地形、不改 `modelMatrix`、不做逐顶点贴合，`tilesetGeo.bottomH` 取 region 最低椭球高），记录写 `georeferenced: true`；`refitTilesetToTerrain()` 对 `record.georeferenced` 直接返回 `false`，贴地门面 `applyOnImport()` / `reapplyAllOnTerrainChange()` / `flushPendingGroundFits()` 对 georeferenced 记录直接跳过（不入队、不计失败、不弹「贴合失败」提示），显式「贴合地形」经 `tilesetGroundStrategy.fit()` 返回 `GROUND_REASON.GEOREFERENCED`（适配层提示「已按导出坐标锚定，不再参与地形自动配准」）。因此导入自动贴地、地形切换重贴与手动「贴合地形」都不会移动模型；此前 `fitTilesetToTerrain()` 会把回注模型按「地形高程 − 基底高程」整体平移甚至逐顶点位移，导致拖入 Cesium 后模型偏离导出坐标。需要微调时仍可使用 TOC 高程滑杆（相对原始位姿左乘垂直平移，不破坏 georef）。

---

## 6. 前端设计

### 6.1 入口与状态链（实际代码）

```
TopBar.vue 功能菜单 → TopBar.ts emit('open-georef') + activate-feature('georef')
  → HomeView.vue @open-georef="openGeorefPanel"
  → useHomePanels.openGeorefPanel()：强制切回 OL 2D + openSidePanelTab('georef') + activeFeature
  → SidePanel.vue v-show="activeTab === 'georef'" 懒加载
  → GeorefStudio.vue/.ts（common 域，不 import @ol/*；只经 ExtentPicker 取地图）
```

**为什么强制切回 OL**：`ExtentPicker` 依赖 `provide('olMap')`，Cesium 3D 下不可用。

### 6.2 文件与职责

| 文件 | 职责 |
|---|---|
| `frontend/src/api/georef.ts` | 5 端点类型化封装；export 用 `DOWNLOAD_REQUEST_TIMEOUT_MS`，三个回注端点用 `UPLOAD_REQUEST_TIMEOUT_MS`；FormData 时强制 `Content-Type: null` 让浏览器生成 boundary；矢量/模型查询参数分别携带 `coord_space`/`source_w|h` 与 `scale_mode`/`altitude_m`/`heading_deg` |
| `domains/common/data-import/components/GeorefStudio.vue/.ts` | 三段式向导视图 + 实例层：框选、底图预设、estimate 防抖 350ms、栅格/矢量/模型三模式切换、导出/还原编排、进度与警告提示、sidecar 自动回填与回注摘要 |
| `domains/common/data-import/utils/georefTransfer.ts` | `base64ToBlob` / `metadataToBlob` / `safeFileName` / `readFileAsText` / `filenameFromDisposition` |
| `domains/common/data-import/utils/georefAspectRatio.ts` | 1:1 / 9:16 / 3:4 / 4:3 / 16:9 / free 预设，锚定/居中适配 3857 extent，预期输出尺寸 |
| `domains/common/data-import/utils/georefPromptPresets.ts` | 10 个提示词方向（原 8 个栅格 + `vectorGeojson` + `model3dBlender`）；1–5 条硬约束恒定，第 6 条按方向切换；3D 模板注入纬度修正后的 `{tw}/{th}` |
| `domains/cesium/composables/dataImport/loaders/tilesetLoader.ts` | 本地 ZIP/目录/本地 `tileset.json` 3D Tiles 导入；识别 `asset.extras.georef` 保留原始材质并记录 `georeferenced: true`（锁定导出坐标，不参与地形自动配准），普通数据仍套白膜；配合 `tilesetPath.ts` 重写 `.glb` 的 `content.uri` |
| `domains/cesium/composables/dataImport/loaders/tileset/tilesetTerrainFit.ts`、`domains/cesium/composables/terrain/strategies/tilesetGroundStrategy.ts` | georef 识别（`isGeoreferencedTileset`）：`fitTilesetToTerrain` 提前返回不改位姿、`refitTilesetToTerrain` 对 `record.georeferenced` 返回 `false`、策略返回 `GROUND_REASON.GEOREFERENCED`，地形切换/自动贴地/手动贴合均不覆盖导出坐标 |
| `domains/common/shell/TopBar.*`、`app/HomeView.vue`、`app/composables/useHomePanels.ts`、`shell/SidePanel.*` | 入口与面板宿主 |
| `locales/{zh-CN,en-US}/ui.ts`、`misc.ts` | `topbar.georefStudio` 与 `georef.*` 双语文案 |

### 6.3 三段式工作流

1. **导出**：框选范围（ExtentPicker）→ 选底图预设/自定义模板 → 选长边档位（1024 标准 / 1536 高清 / 2048 超清；512 仅 API 兼容）→ 选宽高比 → `estimate` 预览 → `exportPng()` 下载 PNG + 自动落 `.georef.json`。
2. **外部处理**：按任务切换提示词方向；栅格编辑保持画布比例、不加边框/图例/水印、不旋转/平移/裁切；`vectorGeojson` 约束左上原点的局部像素坐标与 RFC 7946 结构（建筑附 `class`/`name`/`height`）；`model3dBlender` 注入 `{tw}×{th}` 米制参考平面、METERS 单位、`+X` 东/`+Y` 北/`+Z` 上、地面 Z=0、Apply All Transforms 与默认 `+Y Up` 导出。平台不调用任何外部模型。
3. **回注**：步骤 3 选择「栅格影像 / 2D 矢量 / 3D 模型」→ 接受 `.png/.jpg/.webp`、`.geojson/.json`、`.glb`；矢量/模型必须附 `.georef.json`（导出后自动回填），并可配置 `coord_space` 或 `scale_mode`/`altitude_m`/`heading_deg` → 触发对应端点并下载 `.tif` / `_restored.geojson` / `_3dtiles.zip`（按钮与处理中文案随模式切换）；展示要素数/修复数/越界数或地面尺寸/缩放比摘要，3D ZIP 提示可直接拖入 Cesium 导入。**只有栅格回注会 `emit('restore-ready')` 由 app 层按 GeoTIFF 自动上图**；矢量/模型不触发该事件（`handleGeorefRestored` 固定以 `image/tiff` 导入），由用户按提示拖入地图/三维场景。

前端状态：`exported`、`editedFile`、`sidecarFile`、`sidecarAutoFilled`、`restoreMode`、`coordSpace`、`scaleMode`、`altitudeM`、`headingDeg`、`restoreSummary`、`aspectWarning`、`downscaledWarning`、`alphaPreserved`、`progressText` 等；`canExport/canRestore` 由有效范围、模板、模式对应的文件齐备与 `isBusy` 计算。切换回注模式会清空已选产物与上一次栅格回注的警告，防止把 PNG 提交给矢量/模型端点。三种回注共用 `reportRestoreProgress()`：上传缺 `total` 时用本地文件大小兜底，下载缺 `Content-Length` 时把进度条重置为 0。

---

## 7. 配额、限流与安全

| 维度 | 策略 |
|---|---|
| 下载配额 | 导出与三个回注端点**均不扣**（用户决策）；不调用 `_consume_api_quota_sync` / `_refund_api_quota_sync` |
| 频率闸 | `export/restore/restore-vector/restore-3d` 按主体 12 次/60 秒（可配置），`estimate` 豁免；进程内滑动窗口，多 worker 需换共享存储 |
| 登录 | 五端点均 `Depends(require_login)` |
| SSRF | 仅 `export` 需要瓦片模板；`_validate_tile_template()` 校验 `{z}/{x}/{y}` 且主机非内网；回注端点不访问外网 |
| 上传 | 图片 ≤32MB / ≤8192px、GeoJSON ≤16MB、GLB ≤64MB、sidecar ≤1MB；回注 sidecar 必填 |
| CORS | `backend/app.py` 的 `expose_headers` 显式暴露新增 `X-Georef-Feature-Count` / `X-Georef-Repaired-Features` / `X-Georef-Out-Of-Bounds` / `X-Georef-3D-Scale-Mode` / `X-Georef-3D-Ground-Size` / `X-Georef-3D-Auto-Scale` |
| 错误 | 内部异常不回显文本（PIL/rasterio/Shapely/pyproj 细节只进日志），统一 400/413/429/500/502 |

---

## 8. 数据流与时序

```mermaid
sequenceDiagram
    participant U as 用户
    participant F as GeorefStudio
    participant B as /api/georef
    participant T as 瓦片源
    participant A as 外部 AI / Blender
    participant C as Cesium 导入管线

    U->>F: 框选范围 / 选底图 / 档位
    F->>B: GET /estimate (bbox, max_edge, max_zoom)
    B-->>F: zoom / tile_count / out_w/out_h / resolution_m / ground_width_m(3857)
    U->>F: 点击导出
    F->>B: POST /export (模板, bbox, max_edge, max_zoom)
    B->>T: 抓取计划层级的瓦片（探测有效性）
    T-->>B: PNG/JPEG 瓦片
    B->>B: 裁剪 → PNG+tEXt → sidecar
    B-->>F: JSON(base64 PNG + metadata + info)
    F-->>U: 下载 PNG + .georef.json

    alt 栅格编辑
        U->>A: 通用/超分/提取提示词 + PNG
        A-->>U: 编辑图（tEXt 常被清除）
        U->>F: 上传编辑图 ± sidecar
        F->>B: POST /restore
        B->>B: 现算 sx/sy → GeoTIFF → 四角自检
        B-->>F: image/tiff + 警告头
    else 2D 矢量提取
        U->>A: vectorGeojson 提示词（像素尺寸 + RFC 7946）
        A-->>U: 局部坐标 GeoJSON
        U->>F: 上传 GeoJSON + 必需 sidecar
        F->>B: POST /restore-vector?coord_space=...
        B->>B: 拓扑修复 → 投影 WGS84 → 逆投影自检
        B-->>F: application/geo+json + 质量头
    else 3D Blender 建模
        U->>A: model3dBlender 提示词（{tw}/{th} 米制平面）
        A-->>U: 局部 GLB（+Y Up）
        U->>F: 上传 GLB + 必需 sidecar
        F->>B: POST /restore-3d?scale_mode=...
        B->>B: GLB AABB → ENU/ECEF → 3D Tiles 1.1 ZIP
        B-->>F: application/zip + 地面尺寸头
        F-->>U: 下载 _3dtiles.zip → 拖入 Cesium
        U->>C: 本地 ZIP 导入
        C->>C: content.uri=model.glb → blob URL；georef 标记保留原始材质
    end
```

> 三条分支共用同一段 `GeorefMetadata v1`，因此幅面、左上角外角与 EPSG:3857 金字塔对齐是跨类型一致性的根，而不是各引擎各自的约定。

---

## 9. 测试与门禁

| 层 | 项目 |
|---|---|
| 后端单测 | `backend/tests/test_georef_throttle.py`（限流/身份隔离）、`test_georef_restore_alpha.py`（RGBA/alpha 登记/半透明不被二值化）、`test_georef_restore_truncated.py`（缺 IEND 补齐、缺 IDAT 拒绝）、`test_georef_zoom_fallback.py`（层级回退）、`test_georef_restore_vector.py`（三种坐标空间/拓扑修复/Z/properties/越界/逆投影自检）、`test_georef_restore_model3d.py`（GLB 夹具/metric_enu/canvas_fit/cos(lat)/ECEF 正交/region/畸形容器与 TRS/无效 CRS 均 400）、`test_georef_restore_endpoints.py`（HTTP 契约：sidecar 必填、400/413、下载文件名、统计头与 CORS、畸形 GLB / 无效 CRS 返回 400） |
| 后端门禁 | `python -m py_compile`、`pytest`（backend venv：404 passed）、`check_app_import.py`（137 条路由，无 `/proxy/*` 与 `/tiles/*`）、`CheckStructureTree.py` / `CheckConfigRegistry.py` |
| 前端单测 | `georefPromptPresets.test.ts`（双语键/占位符/`{tw}/{th}` 插值）、`georefRestoreTimeout.test.ts`（超时与进度）、`georefRestoreExtensions.test.ts`（新端点参数/超时/进度）、`georefTilesetImport.test.ts`（ZIP 内 `.glb` URI 重写 + georef 原始材质）、`importTerrainFallback.test.ts`（贴地异常降级判定与集成）；相关用例全过 |
| 前端门禁 | `vue-tsc --noEmit`、改动文件 ESLint、`vitest run` 相关用例全过；全量 744 例中 743 通过，唯一失败为 HEAD 存量 `cloudRenderBudget.layer0Coverage` 断言（0.28 → 实际 0.2），与本任务无关，已在 V3.7.37 审查日志记录 |
| 端到端 | 假瓦片服务跑 estimate/export/restore；矢量断言角点投影误差 `< 1e-6`、环向合规；模型断言 1.1 结构、`region` 与中心位置；像素字节守恒与 tEXt 仍按旧用例验收 |
| 实机 | 三条分支分别回注并拖入地图；3D Tiles 地形开/关两态、Blender 原始材质、tEXt 丢失补传 sidecar、宽高比/降采样/透明提示；移动端 `pointer: coarse` 按钮可达性 |

---

## 10. 已知限制与风险

| 限制 | 缓解 |
|---|---|
| AI 平台重编码丢 PNG tEXt | `.georef.json` 为权威通道；UI 明确提示同时保存 JSON，并支持自动回填/手动补传 |
| AI 加边框/改构图 | 提示词硬约束 + 宽高比 >2% 警告头；几何仍按同范围守恒 |
| AI 输出低于导出像素 | `X-Georef-Downscaled-Warning` 提示细节丢失，范围仍正确 |
| 高 zoom 无影像/占位图 | 采样探测 + 最多 5 级下探；全失败明确报错 |
| 大范围导出失败 | 256 瓦片上限 + 长超时 + 低于 256px 直接 400 |
| 免费端点滥用 | 登录 + SSRF + 限频（无配额扣减是用户决策） |
| 多 worker 部署 | 限频为进程内状态；扩容需改共享存储（如 Redis） |
| 高 DPI/移动网络 | 前端分段超时与上传/下载进度反馈；`Content-Type: null` 修复 multipart 边界 |
| 矢量拓扑被自动修复 | `make_valid()` 可能改变顶点顺序或拆分几何；通过 `X-Georef-Repaired-Features` 如实告知，不静默声称零修改 |
| 局部坐标空间约定错误 | `coord_space` 默认 `pixel`；模型输出归一化坐标时必须显式切换，越界只统计不裁剪，便于回查 |
| GLB 仅解析 accessor 边界 | `metric_enu` / `canvas_fit` 按节点 TRS/matrix 的保守 AABB 计算，不读取顶点流；蒙皮 / morph target / `EXT_mesh_gpu_instancing` 会在运行时改写顶点，静态 AABB 无法保证 region 覆盖，故生成端直接拒绝并要求先烘焙变换；极端非均匀父级缩放仍建议以真实渲染复核 |
| 3D 高度基准 | `altitude_m` 相对椭球面；回注产物记录 `georeferenced: true`，导入自动贴地、地形切换重贴与手动「贴合地形」均被拒绝，不依赖也不改写既有 Cesium 地形配准管线；需要微调时用 TOC 高程滑杆（相对原始位姿垂直平移）；不要在服务端写死地形高程 |
| 3D Tiles 1.1 实机验证 | 单测已覆盖 ZIP 解压、`content.uri='model.glb'` 重写与 georef 材质分支；Cesium 1.146 真机渲染/贴地与 Blender 产物仍需人工验收 |

---

## 11. 关键代码索引

| 主题 | 路径 |
|---|---|
| 五个端点 | `backend/domains/tiles/georef/router.py` |
| 选 z / 导出 / 栅格回注 | `backend/domains/tiles/georef/georef_engine.py`：`plan_export()`、`_resolve_valid_zoom()`、`export_png()`、`restore_geotiff()` |
| 矢量回注 | `backend/domains/tiles/georef/vector_engine.py`：`restore_vector_geojson()` |
| 3D 模型回注 | `backend/domains/tiles/georef/model3d_engine.py`：`restore_model3d_tileset()` |
| 元数据契约 | `backend/domains/tiles/georef/metadata.py`：`GeorefMetadata` / `parse_metadata()` |
| 限频 | `backend/domains/tiles/georef/throttle.py` |
| 路由挂载与 CORS | `backend/app.py`（`georef_router`、`expose_headers`） |
| 前端 API | `frontend/src/api/georef.ts` |
| 前端面板 | `frontend/src/domains/common/data-import/components/GeorefStudio.vue/.ts` |
| 前端工具 | `frontend/src/domains/common/data-import/utils/georefTransfer.ts`、`georefAspectRatio.ts`、`georefPromptPresets.ts` |
| 3D Tiles 本地导入 | `frontend/src/domains/cesium/composables/dataImport/loaders/tilesetLoader.ts`、`tileset/tilesetPath.ts` |
| 入口 | `frontend/src/domains/common/shell/TopBar.*`、`frontend/src/app/HomeView.vue`、`useHomePanels.ts`、`SidePanel.*` |
| 结构说明 | `Docs/Guide/backend-structure.md`、`Docs/Guide/frontend-structure.md` |

> 阅读顺序建议：先看本文 §3 数学不变量与 §5.6 坐标契约 → §6 三段式工作流 → 后端 `router.py` / `vector_engine.py` / `model3d_engine.py` → `metadata.py` → 前端 `GeorefStudio.ts` → `tilesetLoader.ts`。
