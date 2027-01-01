# AI 影像地理重建与影像矢量化架构（GeoTIFF / GeoJSON / 3D Tiles / Raster-to-Vector）

> 状态：**已实现并持续加固**（设计批准 2026-12-11，V3.7.28 落地；V3.7.29–V3.7.37 陆续补强；V3.7.38 扩展 2D 矢量与 3D 模型；2026-12-25 补齐影像矢量化（Raster-to-Vector）全栈闭环、5×5 圆盘去鬼影/锁角 Taubin 平滑与真实高德样本调优；2026-12-30 集成通用 AI 生图 API 并升级为「一键全流程 + 分步/第三方」双模式）

> **2026-12-31 更新（超时 ×2 对齐 · 40 分钟断点续跑 · Agent Skill · GeoTIFF 无损导出）**：
> - **超时对齐（前端 > 后端）**：`GEOREF_AI_GENERATE_TIMEOUT_SECONDS` 升至 `360s`（图片安全下载 `min(timeout, 240s)`，连接 `30s`），前端 `VITE_GEOREF_AI_REQUEST_TIMEOUT_MS=480000`；`AGENT_TIMEOUT_SECONDS` 升至 `90s`（流式读超时 `>=120s`），前端 `VITE_AGENT_REQUEST_TIMEOUT_MS=180000` 且 SSE 每块重置空闲超时；上传/导出 `360s`、常规请求 `40s`、瓦片 `30s`、能力探测 `20s`、队列等待 `30s`。
> - **40 分钟断点续跑**：新增 `pipeline_checkpoint.py`（用户隔离临时目录、原子落盘、TTL `2400s`、上限 `256MB`、零凭证存储），`raster_cache.py` 暂存 TTL 同步升至 `2400s` 并支持续期。新增 `POST /api/georef/pipeline/{job_id}/resume`，失败/超时/取消或未完成矢量化时跳过已完成阶段（从 `restore`/`vectorize` 续跑零生图 API 调用、零重复扣额）；前端 `georefPipelineSession.ts` 在 `sessionStorage` 仅保留非敏感 `jobId` 与状态，支持页面恢复及轮询退避重试（10 次）。
> - **Agent Skill 与快捷入口**：新增渐进披露 Skill（`domains/common/chat/skills/georefSkill.ts` + `georefSkillExecutor.ts`），包含 `inspect_georef_pipeline`、`run_georef_pipeline`、`resume_georef_pipeline` 与 `export_layer_tif`，全部在前端执行（严守 HF Space 红线）；`agentToolRouter` 支持多轮历史粘性（最近 4 条），`ControlsPanel` / `GeorefStudio` / `ChatMessageList` / `ChatInputBar` 提供快捷入口。
> - **GeoTIFF（`.tif`）无损导出**：新增 `rasterExportService.ts` 与 `cesiumRasterExport.ts`，打通 2D OL（`transferFile` → `transferData` → `transferBlob` → `transferUrl`）、3D Cesium（保留原始 `File`/`sourceUrl`）、TOC 右键/批量导出与 Agent `export_layer_tif`（支持 `layerId` 或暂存 `rasterId`）全链路零重采样导出。

> **2026-12-30 更新（双模式重构 · 一键全流程后端异步调度）**：`GeorefStudio` 默认入口切换为 **`auto` 一键全流程模式**（`GeorefOneClickWorkbench.vue/.ts` + `useGeorefPipeline.ts`），支持用户不下载任何中间文件，由后端 `pipeline_engine.py` / `pipeline_router.py`（`POST /api/georef/pipeline/start`、`GET /api/georef/pipeline/{job_id}`、`POST /api/georef/pipeline/{job_id}/cancel`、`GET /api/georef/staged/{raster_id}/vector`）依次执行准备影像、AI 生图（平台/自定义，仅成功后扣额）、回注暂存 GeoTIFF 与可选自动矢量化（暂存 `.geojson`，0 要素或非致命错误降级保留 GeoTIFF）。前端采用面板内实时阶段时间轴与渐进前后对比（无全屏阻塞遮罩），完成后自动显示到地图且**零强制浏览器下载**，支持按需下载或一键跳转至 `manual` 分步/第三方工作台第 4 步精调参数。

> **2026-12-30 更新（通用生图 API 集成）**：步骤 3（栅格 GeoTIFF 模式）新增 `platform`（平台后台 L2 配置）/ `custom`（用户自带 API URL + Token，经后端 SSRF 护栏转发）/ `manual`（外部平台手动上传）三通道。后端新增独立模块 `ai_generate_config.py`、`ai_generate_engine.py`、`ai_generate_router.py`（挂载 `/api/georef/{ai-config,ai-generate,staged/{id}/source-image}` 与 `/api/admin/georef/ai-config`），支持 `auto` / `openai_edits` / `openai_chat` / `openai_generations` / `gemini` / `generic_multipart` 多协议适配与一次往返自动回注暂存 GeoTIFF + 原图缓存。前端新增 `useGeorefAiGenerate.ts`、`GeorefAiGenerateWorkbench.vue/.ts`，并在 `ApiKeysManagementPanel` 新增管理员平台生图 API 配置卡片。
> 功能定位：把地图框选范围导出为**无坐标 PNG**供外部 AI/Blender/Agent 编辑（超分、要素提取、语义分割、矢量建模、三维建模），再把外部产物**无损锚定回原地理范围**：栅格 → GeoTIFF、局部 GeoJSON → RFC 7946 WGS84 GeoJSON、局部 GLB → 3D Tiles 1.1 ZIP；同时支持**纯本地影像矢量化**（带坐标 GeoTIFF 直入或 AI 分类/透明底图 ± `.georef.json` 一步直出），生成精确 RFC 7946 WGS84 GeoJSON 并按类别自动分色加载至 2D 地图与 TOC 参与属性查看和量测。
> 权威来源：本文结合「设计文档 + 实际代码 + 实测基准」整理；原始方案见 [`../TODO/archive/2026-12-11-geotiff-ai-roundtrip-plan.md`](../TODO/archive/2026-12-11-geotiff-ai-roundtrip-plan.md)，初始实施记录见 [`../LLM_record/26-12/2026-12-11/2026-12-11-geotiff-ai-roundtrip.md`](../LLM_record/26-12/2026-12-11/2026-12-11-geotiff-ai-roundtrip.md)，影像矢量化与平滑调优记录见 [`../LLM_record/26-12/2026-12-25/2026-12-25-georef-raster-to-vector.md`](../LLM_record/26-12/2026-12-25/2026-12-25-georef-raster-to-vector.md)，完整端到端应用案例与样例数据见 [`../Guide/georef-ai-cropland-demo.md`](../Guide/georef-ai-cropland-demo.md)。

---

## 1. 一句话架构

**产物内容与地理语义解耦**：本平台不接任何生图/建模/视觉 AI 模型；外部工具只改内容，平台负责空间位置与几何矢量转换。导出的 PNG 带坐标元数据副本，栅格回注用「原始幅面 ÷ 实际像素数」现算六参数；矢量与模型回注复用同一幅面不变量，分别映射到 WGS84 与 ENU→ECEF，**回注全程不重采样、不改外部产物内容**。影像矢量化作为第 4 支线打通最后一环，在纯本地零新增依赖条件下将栅格/AI 分类图提取为严格 RFC 7946 WGS84 GeoJSON，并通过唯一值 `StyleDocument` 自动分色回流至地图与 TOC。

```text
框选范围 + 底图 → 后端选 z / 裁瓦片 → PNG(tEXt) + .georef.json
      → 外部 AI / Blender / Agent 产出
      ├─ 编辑影像 (±sidecar) → restore → GeoTIFF（四角自检）──► 自动加载至 OL 地图
      │                                         └─ 「继续矢量化」内存直连 ──┐
      ├─ 带坐标 GeoTIFF / 分类与透明底图 (±sidecar) ◄───────────────────────┘
      │     → vectorize/inspect → vectorize → RFC 7946 WGS84 GeoJSON
      │     → 唯一值分类 StyleDocument ──► 自动分色加载至 OL 地图 + TOC
      ├─ 局部 GeoJSON + sidecar → restore-vector → RFC 7946 WGS84 GeoJSON（下载后拖入）
      └─ 局部 GLB + sidecar → restore-3d → tileset.json + model.glb 的 3D Tiles 1.1 ZIP（下载后拖入 Cesium）
```

---

## 2. 边界与准入

| 纳入 | 不纳入 |
|---|---|
| `/api/georef/{estimate,export,restore,restore-vector,restore-3d,vectorize/inspect,vectorize}` 七个端点 | 外部 AI 生图/建模/视觉 API、密钥与模型配额 |
| TopBar 功能菜单入口 + SidePanel 独立面板（三段式向导；步骤 3 为 2×2 模式网格：栅格 GeoTIFF / 影像矢量化 / 2D 矢量 / 3D 模型） | 服务端重型视觉/深度学习依赖（严禁引入 OpenCV / SciPy 以防 HF Space 镜像膨胀） |
| 栅格回注与影像矢量化自动上图（`restore-ready` → `useHomePanels.ts` → `importIntoActiveScene` → OL 地图与 TOC，矢量化自动按 `class`/`source_color` 分色） | 2D 矢量回注 / 3D Tiles 回注自动上图（由用户下载后拖入对应 2D/3D 场景） |
| PNG 内嵌 `tEXt` + `.georef.json` 双元数据通道；GeoTIFF 直入内置坐标；矢量/模型强制 `.georef.json` | 世界文件 `.pgw`、外部坐标文件猜测 |
| 复用既有底图预设、瓦片引擎、登录态、SSRF 校验、统一导入管线与 portrayal 唯一值表达 | 代理 / 纠偏 / `/proxy/*` / `/tiles/*`（平台红线，见 [`tile-rectify-system.md`](tile-rectify-system.md)） |
| 导出、全部回注与矢量化**不扣下载配额**，但写/重算端点按主体限频 | 配额扣减（用户 2026-12-11 明确决策） |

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
| 像素空间提取（GDAL） | `shapes(..., transform=Affine.identity())` 在精确像素空间完成小洞过滤、平滑、倒角还原与半宽校验，再一次性仿射变换并批量投影至 WGS84；规避 EPSG:4326 经纬度各向异性扭曲，且无 OpenCV `findContours` 像素中心语义造成的 `-0.5 px` 左上偏移与 `-1.0 px` 宽高缩水 | `vectorize_engine.vectorize_raster()` |
| 8 邻域平坦内部主色 | 6-bit 粗量化（`>> 2`）+ 8 邻域通道最大差 `<= 6` 平坦度门禁（占比 `< 15%` 或 `< 32` 样本自动回退全像元采样以兼容高噪航拍图）+ RGB 欧氏距离 `<= 11.0` 贪心归并 + 2 轮有界质心精炼（`<= 16.0`），兼顾浅色底图防吞没与清除 1–2 px 抗锯齿过渡色 | `vectorize_engine._extract_palette()` |
| 竞争背景原型归类 | 未勾选主色以 `class_id = 0` 竞争原型参与最近 RGB 欧氏距离竞争（已选色优先于同名背景色），默认 `color_tolerance = 22.0` | `vectorize_engine._build_label_map()` |
| 单值互斥与去鬼影防线 | `sieve` → 按像素面积降序竞争写入同一张 `int32 label_map`，非线状类执行半径 2 近似圆盘 `5×5` 开运算（Minkowski 分解 `H3 ⊕ V3 ⊕ Cross3` = 21 点，仅 8 次布尔切片，反扩张 $M \circ B \subseteq M$ 永不侵占他类）→ 主类优先非侵占 `3×3` 闭运算补 1 px 细缝；提取后逐分量校验 `mean_half_width = area / perimeter >= 1.8 px`（道路/线状类 `is_linear_class` 豁免开运算与条带过滤） | `vectorize_geometry.apply_exclusive_morph_clean()` / `filter_thin_ribbons()` |
| 三阶段保角平滑与小洞过滤 | `filter_small_holes` 按 `min_area_m2` 剔除碎噪点内环 → ① `simplify(0.75 px)` 去 1 px 台阶 → ② 短倒角还原（`25° < ang < 115°`, `l_mid <= 3.6 px`, 邻边 `> 3 px`，兼容 `(n-1, 0)` 环绕）+ 锁角（`< 125°` 且两侧边长 `> 3 px`）+ 2 轮等弧长截断 Taubin 保体积平滑（`λ=0.5, μ=-0.53, max_step=2.5 px`；面积坍缩 `< 25%` 回退）→ ③ 终抽稀 `simplify_px`（默认 `1.1`）+ `make_valid` | `vectorize_geometry.filter_small_holes()` / `smooth_and_simplify_pixel_geometry()` |
| 测地线量测与 RFC 7946 | 投影后 `_orient_rfc7946`（外环 CCW、内环 CW），`pyproj.Geod(ellps="WGS84")` 计算真实 `area_m2` / `perimeter_m`，写入顺序 `id`（`{class}_{seq:03d}`）、`class`、`class_cn`、`source_color`、`pixel_area`，并执行四角+中心逆投影自检 | `vectorize_engine.vectorize_raster()` |

---

## 4. 总体架构图

```mermaid
flowchart TD
    subgraph FE["前端（Vue 3；导出框选依赖 OpenLayers）"]
        MENU["TopBar 功能菜单 → emit('open-georef')"]
        HOME["useHomePanels.openGeorefPanel()<br/>强制切回 OL 2D（ExtentPicker 依赖 provide('olMap')）"]
        SIDE["SidePanel v-show='georef' 懒加载"]
        STUDIO["GeorefStudio.vue / .ts<br/>框选 + 底图预设 + 三段式向导<br/>步骤3：2×2 模式网格"]
        RESTORE_C["useGeorefRestore.ts<br/>栅格 / 2D矢量 / 3D模型编排<br/>缓存 lastRestoredRaster"]
        VEC_UI["GeorefVectorizeWorkbench.vue / .ts<br/>自适应双视图（透明前景 / 主色色卡）<br/>可折叠高级设置（含轮廓平滑开关）"]
        VEC_C["useGeorefVectorize.ts + georefVectorizeUtils.ts<br/>预检防竞态 / 色卡合并拆分 / 唯一值 StyleDocument"]
        API["api/georef.ts<br/>7 端点封装 · 长超时 · 进度 · multipart"]
        INBOUND["useHomePanels.handleGeorefRestored()<br/>→ importIntoActiveScene(intake, 'ol')"]
        MAP["OL 地图与 TOC 图层树<br/>唯一值分色渲染 / 属性查询 / 量测"]
    end

    subgraph BE["后端（FastAPI · 零新增依赖）"]
        R1["GET /estimate → plan_export()"]
        R2["POST /export → export_png()"]
        R3["POST /restore → restore_geotiff()"]
        R4["POST /restore-vector → restore_vector_geojson()"]
        R5["POST /restore-3d → restore_model3d_tileset()"]
        R6["POST /vectorize/inspect → inspect_raster_for_vectorize()"]
        R7["POST /vectorize → vectorize_raster()"]
        ENG["georef_engine.py"]
        VEC["vector_engine.py（Shapely + pyproj）"]
        M3D["model3d_engine.py（GLB AABB + 3D Tiles 1.1）"]
        VZ["vectorize_engine.py（GTiff/PIL 双入口 + 聚类 + 投影）"]
        VG["vectorize_geometry.py（5×5 圆盘 + 互斥 + 锁角 Taubin）"]
        META["metadata.py（GeorefMetadata v1）"]
        THR["throttle.py（按主体滑动窗口限频）"]
        TILE["domains/tiles/download/tile_engine.py"]
    end

    MENU --> HOME --> SIDE --> STUDIO
    STUDIO --> RESTORE_C
    STUDIO --> VEC_UI --> VEC_C
    RESTORE_C -->|"继续矢量化（内存直连）"| VEC_C
    RESTORE_C --> API
    VEC_C --> API
    RESTORE_C -->|"restore-ready（GeoTIFF intake）"| INBOUND
    VEC_C -->|"restore-ready（GeoJSON + unique StyleDocument）"| INBOUND
    INBOUND --> MAP
    API --> R1 --> ENG
    API --> R2 --> ENG --> TILE
    API --> R3 --> META --> ENG
    API --> R4 --> META --> VEC
    API --> R5 --> META --> M3D
    API --> R6 --> VZ
    API --> R7 --> VZ --> VG
    R2 -.-> THR
    R3 -.-> THR
    R4 -.-> THR
    R5 -.-> THR
    R7 -.-> THR
    M3D -.->|"3D Tiles ZIP"| CESIUM["Cesium 既有本地导入管线<br/>blob URL 重写 content.uri → model.glb"]
```

---

## 5. 后端设计

### 5.1 模块与职责

```text
backend/domains/tiles/georef/
├── __init__.py            # 子域出口
├── router.py              # 七个端点、Pydantic 请求模型、登录态、限频、并发闸与上传门禁
├── georef_engine.py       # plan_export / 层级探测 / PNG 导出+tEXt / GeoTIFF 回注+自检
├── vector_engine.py       # 局部 GeoJSON → RFC 7946 / Shapely 拓扑修复 + pyproj（共用投影与环序工具）
├── vectorize_engine.py    # 影像矢量化主引擎（GTiff/PIL 双入口、8 邻域平坦聚类、竞争背景、测地线量测）
├── vectorize_geometry.py  # 纯几何与形态学清洗（5×5 圆盘开运算、单值互斥、小洞/条带过滤、锁角 Taubin 平滑）
├── model3d_engine.py      # 局部 GLB → ENU/ECEF root.transform → 3D Tiles 1.1 ZIP
├── metadata.py            # GeorefMetadata v1（Pydantic）与 tEXt↔JSON 解析
└── throttle.py            # 进程内滑动窗口（按配额主体，非 IP）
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
  "metadata": { "version": 1, "crs": "EPSG:3857" },
  "info": { "zoom": 16, "planned_zoom": 17, "tile_count": 9, "downloaded_tiles": 9,
            "out_w": 1024, "out_h": 768, "native_w": 1024, "native_h": 768,
            "resolution_m": 0.28, "resampled": false }
}
```

流程：`_validate_tile_template()`（含 `{z}/{x}/{y}` 且非内网）+ `_normalize_bbox()` → `plan_export()` 选 z → `_resolve_valid_zoom()` 最多下探 5 级 → `build_geotiff_from_tiles()` + `clip_geotiff_to_bbox()` → rasterio 读 3 波段 uint8（仅缩小时 Lanczos）→ Pillow 写 PNG（`PngInfo.add_text("georef", json)`）→ 从裁剪后栅格 transform 现算 metadata 写 sidecar → `TemporaryDirectory` 自动清理。

**`POST /api/georef/restore`**（登录态，限频，`multipart/form-data`，不扣配额）

- 字段：`image`（PNG/JPEG/WebP，≤8192×8192，≤32MB）、`metadata`（可选 `.georef.json`，≤1MB）。
- 元数据源优先级：**sidecar 权威** → PNG `tEXt` 回落。
- 响应头：`Content-Disposition`、`X-Georef-Aspect-Warning: 1`、`X-Georef-Downscaled-Warning: 1`、`X-Georef-Alpha-Preserved: 1`。

**`POST /api/georef/restore-vector`**（V3.7.38，登录态，限频，不扣配额）

- `multipart/form-data`：`geojson`（≤16MB）与**必需** `metadata`（`.georef.json`，≤1MB）。
- 查询参数：`coord_space=pixel|normalized_1|normalized_1000`（默认 `pixel`）、`source_w/source_h`（可选）。
- 响应：`application/geo+json`，`Content-Disposition` 为 `{safe_stem}_restored.geojson`；`X-Georef-Feature-Count` 必有，`X-Georef-Repaired-Features` / `X-Georef-Out-Of-Bounds` 仅在 >0 时返回。

**`POST /api/georef/restore-3d`**（V3.7.38，登录态，限频，不扣配额）

- `multipart/form-data`：`model`（glTF 2.0 `.glb`，≤64MB）与**必需** `metadata`。
- 查询参数：`scale_mode=metric_enu|canvas_fit`（默认 `metric_enu`）、`altitude_m`（默认 0）、`heading_deg`（默认 0）。
- 响应：`application/zip`（`tileset.json` + `model.glb`），`X-Georef-3D-Scale-Mode` / `X-Georef-3D-Ground-Size` / `X-Georef-3D-Auto-Scale`。
- `tileset.json`：`asset.version='1.1'`、`asset.extras.georef`、`root.transform` 列主序、`boundingVolume.region` 取变换后 8 角点包络、`content.uri='model.glb'`。

**`POST /api/georef/vectorize/inspect`**（2026-12-25，登录态，独立预检频率闸默认 24 次/60 秒，不扣配额）

- `multipart/form-data`：`image`（GeoTIFF / PNG / JPEG / WebP，≤64MB，魔数严格分流）、`metadata`（可选 `.georef.json`，≤1MB）。
- 查询参数：`max_colors`（2–24，默认 12）。
- 安全解析：TIFF 魔数（`II*\x00` / `MM\x00*` / `II+\x00` / `MM\x00+`）固定以 `MemoryFile(data).open(driver="GTiff")` 打开（禁止经 Pillow 解码防 TIFF 解码风险，禁止 GDAL 自动探测 VRT/WMS），尺寸 `1..8192`、波段 `1..16`；普通图走 Pillow 白名单与 PNG 截断/像素流校验。
- 返回：

```json
{
  "status": "success",
  "width": 2225,
  "height": 2226,
  "source_format": "geotiff",
  "has_georef": true,
  "georef_source": "geotiff",
  "crs": "EPSG:3857",
  "bbox_4326": [114.29, 34.81, 114.30, 34.82],
  "pixel_size_m": [0.4909, 0.4885],
  "has_alpha": false,
  "transparent_ratio": 0.0,
  "suggested_mode": "color_classes",
  "palette": [{ "hex": "#dce9ef", "rgb": [220, 233, 239], "ratio": 0.3679, "pixel_count": 1821922 }]
}
```

**`POST /api/georef/vectorize`**（2026-12-25，登录态，限频，不扣配额）

- `multipart/form-data`：`image`（≤64MB）、`metadata`（可选 ≤1MB）、`config`（必填 JSON 字符串，≤64KB，经 `VectorizeConfig` Pydantic 严格校验）。
- 核心配置项：`mode`（`"alpha" | "color_classes"`）、`alpha_threshold`（1–255，默认 128）、`alpha_class_id`/`alpha_class_cn`/`alpha_color`、`classes`（支持多色合并为同一语义类，≤32 组）、`background_colors`（≤64 个未勾选主色，作 `class_id=0` 竞争原型）、`color_tolerance`（默认 `22.0`，1–200）、`morph_clean`（默认 `true`）、`smooth_contour`（默认 `true`）、`keep_holes`（默认 `true`）、`min_area_m2`（默认 `5.0`）、`simplify_px`（默认 `1.1`，0–20）、`connectivity`（`4 | 8`，默认 `8`）。
- 输出：标准 `application/geo+json`，每要素 `properties` 含 `id`（`{class}_{seq:03d}`）、`class`、`class_cn`、`source_color`、`area_m2`、`perimeter_m`、`pixel_area`；最大要素数 `20,000`。
- 响应头：

| 头 | 含义 |
|---|---|
| `Content-Disposition` | UTF-8 编码的 `{safe_name}_vectorized.geojson` |
| `X-Georef-Feature-Count` | 输出要素总数 |
| `X-Georef-Repaired-Features` | 拓扑自动修复次数（仅 >0 时返回） |
| `X-Georef-Vectorize-Mode` | 实际提取模式（`alpha` / `color_classes`） |
| `X-Georef-Vectorize-Total-Area` | 测地线总面积（m²，保留 2 位小数） |
| `X-Georef-Vectorize-Classes` | URL 编码 JSON 类别统计（前 16 类、名称截断 32 字符且编码后严格 ≤3072 字节：`class`/`class_cn`/`color`/`count`/`area_m2`；超长或缺失时前端自动由 GeoJSON body 兜底） |

### 5.3 自动选层级（`plan_export` + `_resolve_valid_zoom`）

- `target_res = max(width_m, height_m) × cos(center_lat) / max_edge`（**地面分辨率**）；
- `zoom = resolution_to_zoom(target_res, center_lat)`（ceil）；提供 `max_zoom` 时封顶 `min(zoom, max_zoom)`；
- 瓦片数 > `MAX_EXPORT_TILES`（256）直接 400；输出长边 < `MIN_EXPORT_EDGE=256` → 400；
- 高 zoom 空瓦片/占位图探测：取最多 3 个代表坐标（单瓦片加 1 邻片），多片 SHA-256 相同视为占位图，逐级下探最多 5 级。

### 5.4 透明与截断的工程处理（V3.7.29–V3.7.37 加固）

- **透明底 PNG**：有非不透明像素时写 4 波段 RGBA，`ALPHA=YES` 登记 `ColorInterp.alpha`；**不写 GDAL 1-bit 内部 mask**（避免半透明边缘二值化）。全不透明仍写 3 波段。
- **截断 PNG**：`_inspect_png_truncation()` 区分“仅缺 IEND”（无损补齐）与“真实数据缺失”（明确拒绝）；`_validate_png_pixel_stream()` 拦截半截像素流。
- **限流与并发超时**：`estimate` 免限频；`vectorize/inspect` 走独立预检滑动窗口（`subject:inspect`，默认 `max(2×MAX, 24)` 次/60 秒）；其余 5 个重算/写端点走 `throttle.py` 主窗口（默认 12 次/60 秒，配置键 `GEOREF_RATE_LIMIT_MAX` / `GEOREF_RATE_LIMIT_WINDOW_SECONDS`，超限 429 + `Retry-After`）；重算信号量 `_GEOREF_SEMAPHORE` 排队 15 秒超时快速返回 503。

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

- `version` 恒为 1；`width_m/height_m > 0`；WKT ≤ 8192 字符；`out_w/out_h` 仅作提示；`bbox_4326` 仅作展示。

### 5.6 2D / 3D 坐标契约细节

**2D 局部坐标语义**：三个 `coord_space` 共享「左上原点、`+u` 向右、`+v` 向下」；`normalized_1000` 适配多模态模型 0–1000 整数输出。越界只统计不裁剪，非法几何先 `make_valid()` 再做 RFC 7946 环向归一。

**3D 坐标链**：`Blender Z-up (E,N,U)` → 默认 `+Y Up` 导出为 `glTF (E,U,-N)` → Cesium 3D Tiles 自动还原 `(E,N,U)` → `root.transform` 仅做 `ENU→ECEF`（不额外绕 X 轴转 90°）。`boundingVolume.region` 取变换后 8 角点经 `EPSG:4978 → EPSG:4979` 求包络。

**地理坐标锁定（V3.7.38 修复）**：`asset.extras.georef` 标记该 tileset 保留原始材质（`materialMode='none'`）且记录 `georeferenced: true`，导入自动贴地、地形切换重贴与手动「贴合地形」均直接跳过（不改 `modelMatrix`、不弹失败提示），需要微调时仅通过 TOC 高程滑杆垂直平移。

### 5.7 影像矢量化算法管线与真实高德样本调优沉淀（2026-12-25）

```mermaid
flowchart LR
    IN["双入口影像<br/>GeoTIFF（driver=GTiff）<br/>或 PNG/JPEG/WebP ± sidecar"]
    PAL["预检：8 邻域平坦度门禁<br/>6-bit 量化 + 距离 ≤ 11.0 聚类<br/>（高噪图自动回退全像元）"]
    CLS["单值 label_map 分类<br/>alpha 阈值 或 RGB 最近原型<br/>（未勾选主色 = class 0 竞争）"]
    MORPH["互斥形态学清洗<br/>sieve → 主类优先 5×5 圆盘开运算<br/>→ 非侵占 3×3 闭运算<br/>（道路/线状类豁免开运算）"]
    SHAPES["像素空间 shapes()<br/>Affine.identity()"]
    HOLE["小洞过滤 / 去洞<br/>filter_small_holes(min_area_m2)"]
    SMOOTH["三阶段锁角平滑<br/>① simplify(0.75px)<br/>② 倒角还原 + 等弧长 Taubin<br/>③ simplify(1.1px) + make_valid"]
    RIBBON["细长条带过滤<br/>area/perimeter ≥ 1.8px<br/>（道路/线状类豁免）"]
    OUT["批量仿射 + WGS84 投影<br/>_orient_rfc7946 + Geod 量测<br/>顺序 id + 逆投影自检"]

    IN --> PAL -.->|"色卡选择/合并"| CLS
    IN --> CLS
    CLS --> MORPH --> SHAPES --> HOLE --> SMOOTH --> RIBBON --> OUT
```

**核心调优依据（均为实测数据驱动）**：
1. **浅色底图防吞没（高德校园实测）**：校园底色 `#DCE9EF` 与建筑 `#EFF1EC` 的 RGB 欧氏距离仅 `20.8`，外背景 `#FCF9F2` 与建筑距离仅 `16.4`。早期 5-bit 量化 + 归并阈值 `28` 会将建筑直接并入背景；收紧为 **6-bit 量化 + 阈值 `11.0` + 未勾选色 `class_id=0` 竞争原型 + 默认 `color_tolerance=22.0`** 后建筑完整独立保留。
2. **8 邻域平坦度主色提取**：全像元采样会把 1–2 px 抗锯齿过渡色（`#d0e5b6` / `#dceae1` / `#d7e8cc`）混入主色卡，未勾选时甚至会抢占 `12,469 px` 真实绿地边界。增加 `max_diff <= 6` 平坦度门禁（占比 `< 15%` 或 `< 32` 样本自动回退全像元）后，过渡幽灵色彻底清零。
3. **等弧长截断 Taubin 与短倒角还原**：`5×5` 圆盘开运算会削掉建筑 90° 直角 1 px 倒角，而标准无权 Taubin 在「长直边（33 px）邻接短边（1.4 px）」时会把拐点拽偏造成 >10% 面积误差。通过 `_snap_chamfered_corners`（正确处理首尾 `(n-1, 0)` 环绕）还原直角，并对邻点向量执行 `max_step = 2.5 px` 等弧长截断后再跑 2 轮 Taubin（`λ=0.5, μ=-0.53`），做到**直角利落、斜线与弯道丝滑、面积保真**。
4. **细碎孔洞过滤与道路豁免**：`color_tolerance` 收紧至 `14.0` 时运动场白色分道线会击穿出 `43` 个噪点小洞；引入 `filter_small_holes`（阈值由 `min_area_m2` 折算像素面积）后归零且完整保留 `12/12` 真实建筑天井。显式道路/线状类（按英文词元与中文关键字匹配 `road`/`street`/`道路` 等，避免 `broad`/`outline` 误匹配）豁免开运算与条带过滤。

**真实 `2225×2226` 高德纠偏底图对标基准**（`EPSG:3857`, `~0.49 m/px`, 对比 OpenCV `findContours` 参考产物 128 要素）：

| 指标 | 优化前 / 参考产物 | 现行引擎实测 |
|---|---|---|
| 自动主色色卡 | 12 色（混入 `#d0e5b6` / `#dceae1` / `#d7e8cc` 过渡色） | **9 色纯内部填色**（过渡色清零，自动背景 `['#dce9ef', '#fcf9f2', '#efe2cf']`） |
| 空间对齐基准 | 参考产物 93.1%–97.7% 落整数格点（相对 GDAL 偏左上 `0.5 px`、宽高缩水 `1.0 px`） | **GDAL `PixelIsArea` 外角精确对齐**（建筑对齐后中位 Hausdorff `1.59 px`） |
| 建筑锐利直角 / 短毛刺边（`<3 px`） | 参考产物：`164` 直角 / `174` 短毛刺边 | **`331` 直角 / `20` 短毛刺边** |
| `tol=22.0` 全类要素 / IoU | `128 / 128`（`water 97.1%` / `green 97.9%` / `sports 97.8%` / `building 96.4%`） | **`128 / 128`（`water 97.12%` / `green 97.87%` / `sports 98.07%` / `building 96.48%`）** |
| `tol=14.0` `sports` 噪点孔洞 | `43` 个（被分道线击穿） | **`0` 个（IoU 升至 `98.52%`；`water 97.85%` / `green 98.38%` / `building 96.53%`）** |
| 建筑天井保留 / 要素顺序 `id` | `12 / 12` / 有 `water_001` 等 | **`12 / 12` / 有 `building_001`, `green_001`, ...** |

**合成场景前后量化对比**（`EPSG:3857`, `1 m/px`）：

| 场景 | 原始输出（无清洗/平滑） | 旧管线（`sieve+close3x3` + 裸 `simplify=1.0`） | 现行管线（`5×5` 开运算 + 条带过滤 + 锁角 Taubin + `simplify=1.1`） |
|---|---|---|---|
| 1–2 px 抗锯齿包边场景 | 5 要素（含包边鬼影） | 5 要素（3 个鬼影条带） | **2 要素（0 鬼影，无重叠）** |
| 45° 斜边三角形 `tri45` | 142 顶点 / 141 处 90° 台阶 | 4 顶点 / 1 处 90° 台阶 / 误差 0.00% | **5 顶点 / 0 处 90° 台阶 / 误差 0.62%** |
| 圆形地物 `circle_r32` | 156 顶点 / 156 处 90° 台阶 | 24 顶点 / 0 处 90° 台阶 / 误差 1.06% | **16 顶点 / 0 处 90° 台阶 / 误差 1.72%** |
| S 形弯曲河道 `river_sbend` | 334 顶点 / 334 处 90° 台阶 | 33 顶点 / 1 处 90° 台阶 / 误差 0.68% | **23 顶点 / 0 处 90° 台阶 / 误差 0.41%** |
| 正交建筑 `rect_35x40` | 4 顶点 / 0 处 90° 台阶 | 4 顶点 / 0 处 90° 台阶 / 误差 0.00% | **4 顶点 / 0 处 90° 台阶 / 误差 0.00%** |

---

## 6. 前端设计

### 6.1 入口与状态链

```text
TopBar.vue 功能菜单 → emit('open-georef') + activate-feature('georef')
  → HomeView.vue → useHomePanels.openGeorefPanel()：强制切回 OL 2D + 打开 sidePanel 'georef'
  → SidePanel.vue v-show="activeTab === 'georef'" 懒加载
  → GeorefStudio.vue/.ts（common 域，严禁 import @ol/* 或 @cesium/*）
      ├─ useGeorefRestore.ts（栅格 / 2D 矢量 / 3D 模型）
      └─ GeorefVectorizeWorkbench.vue/.ts + useGeorefVectorize.ts（影像矢量化）
  → emit('restore-ready', { blob, filename, kind, presentation, intake })
  → useHomePanels.handleGeorefRestored() → importIntoActiveScene(payload.intake, 'ol')
```

### 6.2 文件与职责

| 文件 | 职责 |
|---|---|
| `frontend/src/api/georef.ts` | 7 端点类型化封装（新增 `apiGeorefVectorizeInspect`、`apiGeorefVectorize`）；export 用 `DOWNLOAD_REQUEST_TIMEOUT_MS`，回注/矢量化用 `UPLOAD_REQUEST_TIMEOUT_MS`；FormData 置 `Content-Type: null`；inspect 支持 `AbortSignal` |
| `domains/common/data-import/components/GeorefStudio.vue/.ts` | 三段式向导壳层：框选、底图预设、estimate 防抖 350ms、步骤 3 2×2 模式网格、栅格回注摘要卡（「继续矢量化」一键直连）、Step 1 自动 sidecar 与 Step 2 提示词预设联动 |
| `domains/common/data-import/components/GeorefVectorizeWorkbench.vue/.ts` | 影像矢量化工作台（`X.vue` + `X.ts` 分离）：坐标/尺寸状态条、自适应双视图（透明前景极简表单 / 交互式色卡勾选、占比条、改名、合并 `ThemedSelect` 与拆分色片）、可折叠高级设置（含「轮廓平滑」开关、`simplifyPx` `step=0.1`）与结果统计卡 |
| `domains/common/data-import/composables/useGeorefRestore.ts` | 4 模式状态机，缓存 `lastRestoredRaster` 供「继续矢量化」零重复拖拽，并在懒分片内构造栅格 `ImportIntake` |
| `domains/common/data-import/composables/useGeorefVectorize.ts` | 矢量化状态机：`AbortController` + 递增序号防竞态预检、透明/多色自动切换、`withImportMask` 上传/下载双阶段进度、响应头缺失兜底解析与唯一值 `StyleDocument` `ImportIntake` 构造 |
| `domains/common/data-import/utils/georefVectorizeUtils.ts` | 纯工具（零地图引擎依赖、零硬编码 6 位 hex，兜底复用 `DEFAULT_OTHER_COLOR`）：色组初始化/合并/拆分、配置组装（`DEFAULT_VECTORIZE_COLOR_TOLERANCE = 22`、`DEFAULT_VECTORIZE_SIMPLIFY_PX = 1.1`、`smooth_contour` 默认 `true`）、响应头解析、唯一值 `StyleDocument` 构造与面积格式化 |
| `domains/common/data-import/utils/georefPromptBuilder.ts` | `GeorefRestoreMode = 'raster' \| 'vectorize' \| 'vector' \| 'model3d'` 与文件类型/体积（64MB GeoTIFF/PNG/JPEG/WebP）校验 |
| `domains/common/data-import/gisUploadPayload.ts` | `GisDispatchInput` 扩展可选 `presentation?: StyleDocument` |
| `domains/common/data-import/utils/georefTransfer.ts`、`georefAspectRatio.ts`、`georefPromptPresets.ts` | 下载/Base64 工具、画布比例适配与 10 个双语提示词方向（含 `{tw}/{th}`） |
| `domains/cesium/composables/dataImport/loaders/tilesetLoader.ts`、`tilesetTerrainFit.ts`、`tilesetGroundStrategy.ts` | 3D Tiles 1.1 ZIP 本地导入、`asset.extras.georef` 原始材质保留与地理坐标锁定 |
| `app/composables/useHomePanels.ts`、`locales/{zh-CN,en-US}/misc.ts` | `handleGeorefRestored` 纯 3 行透传委托；全量双语文案 |

### 6.3 三段式工作流与 Step 3 重构

1. **导出**：框选范围（`ExtentPicker`）→ 选底图预设/自定义模板 → 选长边档位 → 选宽高比 → `estimate` 预览 → `exportPng()` 下载 PNG + 自动落 `.georef.json`（并自动继承至矢量化与回注侧）。
2. **外部处理**：按任务切换 10 类提示词预设；选择道路/建筑/水体/植被提取预设时，自动同步为矢量化透明前景模式的默认语义类别键与中文名。
3. **回注 / 矢量化（2×2 分段网格）**：
   - **栅格 GeoTIFF**：编辑图 ± sidecar → 生成并下载 `.tif` + 自动加载 OL；摘要卡提供**「继续矢量化」**一键按钮，直接将内存 GeoTIFF（及 sidecar）载入矢量化工作台。
   - **影像矢量化**：拖入带坐标 GeoTIFF 或普通图 ± sidecar 自动调用 `/vectorize/inspect`；`has_alpha=true` 自动切至透明前景极简视图，否则切至交互式主色色卡工作台（勾选/改名/归并到同类/拆分色片，未勾选色自动作为竞争背景）；高级设置可调 `最小面积`、`简化容差（默认 1.1，step 0.1）`、`色彩容差（默认 22）`、`连通性（4/8）`、`形态学去噪`、`轮廓平滑`、`保留内环空洞`；提交后触发浏览器下载并自动分色上图。
   - **2D 矢量 / 3D 模型**：需附 `.georef.json`，分别输出 `_restored.geojson` / `_3dtiles.zip` 并展示质量摘要。

### 6.4 唯一值自动分色回流与工程约束（坑点沉淀）

1. **单文件导入与 `presentation` 生效路径**：在 `useLayerDataImport.ts` 中，传递 `resources: [File]` 会进入 `importDispatchedPackets` 并被 `getRandomStyle()` 覆盖；必须以单文件 `{ content: blob, type: 'geojson', name, origin: 'georef', presentation }` 传入 `importIntoActiveScene`，才能完整保留唯一值分类样式、TOC 分色与点击属性查询。
2. **防 `symbolOverrides` 遮盖规则色**：`portrayal/resolve.ts` 会在 `rule.symbol` 之后执行 `Object.assign(symbol, document.symbolOverrides)`，因此 `buildVectorizedPresentation` 必须保持 `symbolOverrides: {}`，把 `fillColor` / `strokeColor` / `fillOpacity: 1` / `strokeOpacity: 1` / `strokeWidth` 写入每条 `renderer.values[i].symbol` 与 `defaultSymbol`（默认不透明纯色还原），并将 `label: { enabled: false, field: 'class_cn' }` 预绑定以便在 TOC 一键开启中文标签。响应头缺失 `X-Georef-Vectorize-Classes` 时，由 `buildVectorizedPresentationFromGeoJsonText` 从 GeoJSON body 兜底推导。
3. **首屏包体积收口**：`ImportIntake` 与 GeoJSON 兜底逻辑全部收口在懒加载 `GeorefStudio` 分片（`useGeorefRestore.ts` / `useGeorefVectorize.ts`）内构造，`useHomePanels.ts` 的 `handleGeorefRestored` 仅做 2D 视图兜底切回与纯透传委托（零新增静态导入），保证 `home_view_gzip_kb` 严格低于基线。
4. **Vue 3 `X.vue` + `X.ts` 类实例组件 getter 陷阱**：Vue 3 运行时代理用 `hasOwn(setupState, key)` 查属性，无法命中 ES6 原型 getter，随后回退查 `props`。因此在类实例组件中暴露 prop 的 getter 必须与 prop **严格同名**（`get controller()`、`get disabled()`），严禁改名为 `get ctrl()` / `get isDisabled()`（曾导致首次渲染 `subTree === null` 与级联更新崩溃，已加真实编译模板挂载回归测试守护）。

---

## 7. 配额、限流与安全

| 维度 | 策略 |
|---|---|
| 下载配额 | 全部 7 个 `/api/georef/*` 端点**均不扣配额** |
| 频率闸与并发 | `estimate` 免限频；`vectorize/inspect` 走独立预检窗口（默认 24 次/60 秒）；其余 5 端点走 `throttle.py` 主窗口（默认 12 次/60 秒，`GEOREF_RATE_LIMIT_MAX` / `GEOREF_RATE_LIMIT_WINDOW_SECONDS`，超限 429 + `Retry-After`）；重 CPU 计算均经 `_GEOREF_SEMAPHORE`（15 秒排队超时→503）与 `run_in_threadpool` |
| 鉴权与 SSRF | 全部 8 个端点均 `Depends(require_api_access_or_guest_noconsume)`（登录用户或有效游客会话均可免登录调用，**不扣配额**，按 `username`/`guest_uid` 做限频与暂存 GeoTIFF 隔离）；仅 `export` 校验瓦片模板与非内网主机；其余端点纯本地计算不访问外网 |
| 上传体积与解码安全 | 回注图片 ≤32MB（≤8192px）、GeoJSON ≤16MB、GLB ≤64MB、矢量化影像 ≤64MB（≤8192px、≤16 波段）、sidecar ≤1MB、矢量化 `config` ≤64KB；全部采用 `read(LIMIT + 1)` 门禁；GeoTIFF 按魔数固定 `driver="GTiff"`，杜绝 VRT/WMS 驱动注入与 Pillow TIFF 解码风险 |
| CORS | `backend/app.py` 的 `expose_headers` 显式暴露：`Content-Disposition`、`X-Georef-Aspect-Warning`、`X-Georef-Downscaled-Warning`、`X-Georef-Alpha-Preserved`、`X-Georef-Feature-Count`、`X-Georef-Repaired-Features`、`X-Georef-Out-Of-Bounds`、`X-Georef-3D-Scale-Mode`、`X-Georef-3D-Ground-Size`、`X-Georef-3D-Auto-Scale`、`X-Georef-Vectorize-Mode`、`X-Georef-Vectorize-Total-Area`、`X-Georef-Vectorize-Classes`、`Retry-After` |
| 错误脱敏 | 内部异常（PIL / rasterio / Shapely / pyproj / `/vsimem` 路径）仅记服务端日志，统一返回干净 400/413/429/500/502 文案 |

---

## 8. 数据流与时序

```mermaid
sequenceDiagram
    participant U as 用户
    participant F as GeorefStudio
    participant B as /api/georef
    participant T as 瓦片源
    participant A as "外部 AI / Blender"
    participant O as "OL 地图与 TOC"
    participant C as "Cesium 导入管线"

    U->>F: 框选范围 / 选底图 / 档位
    F->>B: "GET /estimate (bbox, max_edge, max_zoom)"
    B-->>F: "zoom / tile_count / out_w/out_h / resolution_m"
    U->>F: 点击导出
    F->>B: "POST /export"
    B->>T: 抓取瓦片并探测有效性
    T-->>B: PNG/JPEG 瓦片
    B-->>F: "JSON(base64 PNG + metadata + info)"
    F-->>U: 下载 PNG + .georef.json

    alt 栅格编辑
        U->>A: 提示词 + PNG
        A-->>U: 编辑图
        U->>F: 上传编辑图 ± sidecar
        F->>B: POST /restore
        B-->>F: "image/tiff + 警告头"
        F->>O: "restore-ready → importIntoActiveScene（自动上图）"
        U->>F: "可选：点击「继续矢量化」内存直连"
    else "影像矢量化（GeoTIFF 直入 / 分类或透明底图）"
        U->>F: 拖入 GeoTIFF 或 AI 产物（或从栅格回注直连）
        F->>B: "POST /vectorize/inspect"
        B-->>F: "crs / has_alpha / 8 邻域平坦主色色卡"
        U->>F: 确认模式 / 合并色卡 / 高级参数
        F->>B: "POST /vectorize (image, sidecar?, config)"
        B-->>F: "application/geo+json + X-Georef-Vectorize-*"
        F-->>U: 触发浏览器下载 GeoJSON
        F->>O: "restore-ready（唯一值 StyleDocument）→ 自动分色加载 + TOC"
    else 2D 矢量提取
        U->>A: vectorGeojson 提示词
        A-->>U: 局部坐标 GeoJSON
        U->>F: 上传 GeoJSON + 必需 sidecar
        F->>B: "POST /restore-vector?coord_space=..."
        B-->>F: "application/geo+json + 质量头"
    else 3D Blender 建模
        U->>A: model3dBlender 提示词
        A-->>U: 局部 GLB
        U->>F: 上传 GLB + 必需 sidecar
        F->>B: "POST /restore-3d?scale_mode=..."
        B-->>F: "application/zip + 地面尺寸头"
        U->>C: 拖入 _3dtiles.zip（保留原始材质与锁定坐标）
    end
```

---

## 9. 测试与门禁（最新实测）

| 层 | 覆盖与最新状态 |
|---|---|
| 后端矢量化单测 | `backend/tests/test_georef_vectorize.py`：GeoTIFF 3857/4326 直入、PNG+sidecar/内嵌 `tEXt`、高德浅色底图防吞没、Alpha 提取与拒不透明、多色合并与内环空洞 RFC 7946 环序、抗锯齿包边消除与无重叠、条带过滤与道路豁免、45° 斜边/圆形/正交建筑平滑精度、单值互斥防双线、8 邻域平坦度与高噪回退、小噪点孔洞过滤与顺序 `id`、HTTP 契约/VRT/400/413/500 脱敏/CORS 暴露 |
| 后端其他单测 | `test_georef_throttle.py`、`test_georef_restore_alpha.py`、`test_georef_restore_truncated.py`、`test_georef_zoom_fallback.py`、`test_georef_restore_vector.py`、`test_georef_restore_model3d.py`、`test_georef_restore_endpoints.py`、`test_georef_pillow_hardening.py` |
| 后端全量结果 | `uv run pytest -q` → **`759 passed, 4 warnings, 24 subtests passed in 8.98s`** |
| 前端矢量化单测 | `frontend/tests/georef/georefVectorizeApi.test.ts`（multipart/AbortSignal/进度/响应头解析）、`georefVectorizeWorkflow.test.ts`（色卡合并拆分、`background_colors` + 容差 22、`simplify_px=1.1` + `smooth_contour`、唯一值 `StyleDocument`、头缺失兜底、真实编译模板挂载/更新零警告回归） |
| 前端其他单测 | `georefPromptPresets.test.ts`、`georefRestoreTimeout.test.ts`、`georefRestoreExtensions.test.ts`、`georefTilesetImport.test.ts`、`importTerrainFallback.test.ts` |
| 前端全量结果 | `npm run typecheck`（0 错）、`npx eslint src --max-warnings=0`（0 警告）、`npx vitest run`（**`176 files / 1170 tests passed`**）、`npm run build`（`GeorefStudio` 69.46 kB / gzip 19.40 kB） |
| 仓内门禁 | `CheckStructureTree.py`（1036/1036）、`CheckDocumentation.py`（后端 200/200、TODO 46/46）、`CheckConfigRegistry.py`、`CheckDomainDeps.py`（TOTAL: 0）、`CheckVueParadigm.py`（90/90）、`CheckUiConventions.py`（0/0/12/172）、`CheckArchGuardrails.py`（FE/BE SCC=0, PY>850=2/2）、`CheckBundleBudget.py`（**PASS**：`home_view_gzip_kb 205.25 kB` vs 基线 `205.34 kB`） |
| 待实机人工验收 | 真实浏览器上传高德 GeoTIFF 目视核对 9 色色卡、轮廓平滑度与建筑直角、属性表 `id`/测地线量测、TOC `class_cn` 标签开关、亮/暗主题与移动端 `pointer: coarse` ≥40px 触控区；以及 3D Tiles 1.1 在 Cesium 1.146 下的实景渲染 |

---

## 10. 已知限制与风险

| 限制 | 缓解 |
|---|---|
| AI 平台重编码丢 PNG tEXt | `.georef.json` 为权威通道；UI 自动回填并支持手动补传 |
| AI 加边框/改构图/降采样 | 提示词硬约束 + `X-Georef-Aspect-Warning` / `X-Georef-Downscaled-Warning` 提示 |
| 高频纹理航拍/卫星图色彩连续 | 平坦像素占比 `< 15%` 或 `< 32` 时自动回退全像元采样；复杂地类建议先经 AI 语义分割成平涂色再矢量化 |
| 极细非道路线状要素被去噪滤除 | 默认 `5×5` 开运算与 `mean_half_width < 1.8 px` 仅豁免道路/线状语义类（`road`/`street`/`道路` 等）；提取非道路细要素时可关闭「形态学去噪」或按线状命名 |
| 多阴影地类被拆成多个色卡 | 工作台支持多选合并归入同一语义类别（及点击色片拆回），输出统一 `class` |
| 矢量化要素数硬上限 `20,000` | 超限返回 400 提示提高最小面积阈值、启用去噪或收紧色彩容差 |
| 多 worker 限频一致性 | `throttle.py` 为进程内滑动窗口；横向扩容需替换为共享存储（如 Redis） |
| 3D 高度基准与静态 AABB | `altitude_m` 相对椭球面，`georeferenced: true` 锁定坐标禁自动贴地；拒绝含蒙皮/morph/实例化的 GLB |

---

## 11. 关键代码索引

| 主题 | 路径 |
|---|---|
| 七个端点与上传/并发门禁 | `backend/domains/tiles/georef/router.py` |
| 选 z / 导出 / 栅格回注 | `backend/domains/tiles/georef/georef_engine.py` |
| 2D 矢量回注与共享投影/环序工具 | `backend/domains/tiles/georef/vector_engine.py` |
| 影像矢量化主引擎 | `backend/domains/tiles/georef/vectorize_engine.py` |
| 形态学清洗 / 小洞与条带过滤 / 锁角 Taubin 平滑 | `backend/domains/tiles/georef/vectorize_geometry.py` |
| 3D 模型回注 | `backend/domains/tiles/georef/model3d_engine.py` |
| 元数据契约与限频 | `backend/domains/tiles/georef/metadata.py`、`throttle.py` |
| 路由挂载与 CORS `expose_headers` | `backend/app.py` |
| 前端 7 端点 API 封装 | `frontend/src/api/georef.ts` |
| 向导主壳层（2×2 模式与一键直连） | `frontend/src/domains/common/data-import/components/GeorefStudio.vue/.ts` |
| 影像矢量化工作台 UI | `frontend/src/domains/common/data-import/components/GeorefVectorizeWorkbench.vue/.ts` |
| 回注与矢量化状态机 | `frontend/src/domains/common/data-import/composables/useGeorefRestore.ts`、`useGeorefVectorize.ts` |
| 色卡工具、配置组装与唯一值 `StyleDocument` | `frontend/src/domains/common/data-import/utils/georefVectorizeUtils.ts` |
| 模式校验 / 提示词预设 / 传输与比例工具 | `frontend/src/domains/common/data-import/utils/georefPromptBuilder.ts`、`georefPromptPresets.ts`、`georefTransfer.ts`、`georefAspectRatio.ts` |
| 导入载荷扩展与自动回流入口 | `frontend/src/domains/common/data-import/gisUploadPayload.ts`、`frontend/src/app/composables/useHomePanels.ts` |
| 3D Tiles 本地导入与坐标锁定 | `frontend/src/domains/cesium/composables/dataImport/loaders/tilesetLoader.ts`、`tileset/tilesetTerrainFit.ts`、`terrain/strategies/tilesetGroundStrategy.ts` |
| 权威目录树 | `Docs/Guide/backend-structure.md`、`Docs/Guide/frontend-structure.md` |

> 阅读顺序建议：先看本文 §3 数学不变量与 §5.7 矢量化调优沉淀 → §6 前端工作流与坑点 → 后端 `router.py` / `vectorize_engine.py` / `vectorize_geometry.py` → 前端 `useGeorefVectorize.ts` / `georefVectorizeUtils.ts` / `GeorefVectorizeWorkbench.vue/.ts`。

---

## 12. 大范围分幅并行重建与第三方 ZIP 批处理（2026-12-31）

针对大范围高精重建场景，在保留单幅 `1×1` 契约的前提下扩展标准图幅切分（`1×1 / 2×2 / 3×3 / 4×4`，上限 16 幅）：

- **内边对称重叠与坐标守恒（`grid_engine.py`）**：仅对相邻内边外扩 `overlap_ratio`（默认 `6%`，范围 `0%..20%`），外轮廓严格钳制在父 `extent` 内（回读偏差 `< 1e-6`）；全区去重瓦片上限 `1024`，拼接画布长边上限 `8192`。
- **双融合策略**：
  - `center_crop`（`auto` 命中分类/Chroma-Key 提取预设）：`NEAREST` 缩放 + 重叠带中线 Voronoi 精确裁剪，保证跨缝纯色零混色与连续矢量化；
  - `feather`（`auto` 命中超分/风格化/地形晕渲）：`LANCZOS` 缩放 + 8 轮 Jacobi 重叠区均值差柔和色彩均衡（单通道钳制 `[-12, +12]`）+ 二维可分离余弦羽化（外边界权重恒 `1.0`）。透明通道使用独立几何权重 `acc_w_geom` 归一化，保留半透明边缘。
- **一键全流程并行调度（`pipeline_grid_runner.py`）**：单任务内按 `GEOREF_TILE_CONCURRENCY`（默认 `9`，范围 `1..16`）并发波次调用生图 API（同 `prompt`），瞬时上游错误（429/502/503/504）自动退避重试 1 次；单幅成功立即落盘断点检查点；部分失败自动退还失败/未执行子图预扣额度，40 分钟窗口内续跑仅补跑未完成子图（零重复扣费）；`raster_cache` 与 `pipeline_checkpoint` 总容量上限均为 `384 MB`。
- **第三方分步 ZIP 闭环（`grid_router.py`）**：`POST /api/georef/export-grid` 与 `POST /api/georef/from-geotiff-grid` 导出含 `manifest.georef-grid.json`、`README.txt` 与 `tiles/<stem>_rXX_cYY.{png,georef.json}` 的标准 ZIP 包；`POST /api/georef/restore-grid` 支持多图/整包 ZIP 上传（防 zip-slip，≤64 文件 / ≤128 MB），按 `rXX_cYY` 正则 → stem → 内嵌 tEXt → sidecar 智能匹配融合合并为 GeoTIFF。
- **前端与 Agent Skill**：`ExtentPicker` 叠加虚线分幅格网预览；`GeorefOneClickWorkbench`、`GeorefPipelineProgress`（实时 `R×C` 矩阵）、`GeorefStudio` + `GeorefGridRestoreBox` 及 `georefSkill` 均已打通。
