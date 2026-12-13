# GeoTIFF ↔ PNG 坐标往返（AI 影像编辑适配层）方案（L3）

> 状态：**已批准并实施完成**（2026-12-11；实施记录见 [`../LLM_record/26-12/2026-12-11/2026-12-11-geotiff-ai-roundtrip.md`](../../LLM_record/26-12/2026-12-11/2026-12-11-geotiff-ai-roundtrip.md)）
> 日期：2026-12-11
> 预期版本：V3.7.28（若并行会话已占用则顺延，以实施时根 README 当前版本 +1 为准）
> 任务等级：**L3** —— 新增后端子域与 3 个端点、新增前端组件/页签/API 层、新增跨端元数据契约，符合 Force_command §1「跨模块 / 依赖 / 新文件」判定。
>
> 参考文章：`D:\Dev\GitHub\NEGIAO.github.io\Pages\Note\md\geotiff-ai-georeference-roundtrip.md`
> 权威约束：`Docs/Force_command.md`、`Docs/Guide/dev-conventions.md`
>
> **本次不做**：接入任何生图模型 API。图像编辑由用户在 Gemini Nano Banana / GPT / 千问 / 豆包 / 腾讯混元等平台自行完成；本平台只负责「导出无坐标 PNG → 外部编辑 → 上传编辑图无损回注坐标」。
>
> **用户已确认的四项决策（2026-12-11）**：
> 1. 批准 L3 方案进入实施；
> 2. 元数据走 **PNG 内嵌 tEXt + 可选 `.georef.json`** 双通道；
> 3. **导出与还原均不计费**（不扣下载配额）——用户明确选择，覆盖原推荐口径；
> 4. UI 入口 = **TopBar 功能菜单**，面板 = **SidePanel 中的独立面板**（不是 TOC 页签）。

---

## 一、需求与判定

### 1.1 用户原始需求（要点）

1. 用户在地图上**框选范围**、**指定底图**；
2. 后端自动把该范围的底图导出为 **PNG**：分辨率既不太糊也不过度冗余，尺寸适合作为多模态模型输入；
3. 用户拿 PNG 去外部生图平台按需求编辑/生成；
4. 用户把编辑后的 **PNG/JPEG** 传回本平台，平台**无损重建坐标信息**，输出 GeoTIFF；
5. 关键约束：图像内容与地理语义解耦——**AI 只改像素，平台负责位置**。

### 1.2 数学前提（来自参考文章，必须在实现中逐条落实）

- GeoTIFF 与普通 TIFF 像素同构，差异只有 IFD 中的地理标签；CRS + 六参数构成 GIS 准入条件。
- 六参数仿射变换（正北向上、无旋转）：`(x0, sx, 0, y0, 0, -sy)`。
- **范围守衡是回注成立的充要条件**：
  `sx_new = width_m / W_actual`，`sy_new = height_m / H_actual`；
  绝不能照抄源分辨率。断言：`abs(W * sx_new - width_m) < 1e-6`。
- 回注**不得重采样**：像素逐字节保留，只写元数据。
- `PixelIsArea`（GeoKey 1025=1）下 tiepoint 指向像素外角；本次导出/回注均由 rasterio 写标准 GeoTIFF，保持该约定。
- EPSG:3857 与瓦片金字塔同构（156543.034/2^z），不做重投影，避免重采样误差。

### 1.3 范围边界

| 纳入 | 不纳入 |
|---|---|
| 新的 `/api/georef/*` 后端子域（estimate / export / restore） | 生图模型 API 调用、密钥、配额 |
| 新的 TOC 页签与向导式 UI | 编辑后的图层自动上地图（用户可走既有数据导入） |
| 元数据 sidecar（JSON）+ PNG 内嵌 tEXt 双通道 | 世界文件 `.pgw`（工程上不如单文件 GeoTIFF） |
| 复用现有瓦片抓取、配额、底图预设 | 代理 / 纠偏 / `/proxy/*` / `/tiles/*`（平台红线） |
| 双语 i18n、结构树、版本、日志、门禁 | Git 写操作（Agent 禁止） |

---

## 二、现状事实（已读代码确认，非推测）

| 事实 | 位置 / 证据 |
|---|---|
| 瓦片下载主后端已恢复 | `backend/app.py:55` import `download_router`、`:621` `include_router`；端点 5 个 |
| 瓦片拉取 + 裁剪 + 可选重采样可复用 | `backend/domains/tiles/download/tile_engine.py`：`build_geotiff_from_tiles()`、`clip_geotiff_to_bbox()`、`resample_geotiff_to_resolution()`、`resolution_to_zoom()` |
| SSRF 与模板校验可复用 | `download.py:_validate_tile_template()`（含 `is_disallowed_host`）、`_normalize_bbox()`、`_estimate_tile_count()` |
| 配额函数可复用 | `api.auth.quota`：`estimate_download_cost / _consume_api_quota_sync / _refund_api_quota_sync / get_user_quota_snapshot_sync`；`api.auth.constants.resolve_quota_subject` |
| 依赖已齐备 | `backend/pyproject.toml` 已有 `pillow>=11.3.0`、`rasterio>=1.3.9`、`python-multipart`；**无需新增依赖** |
| 前端下载 API 客户端 | `frontend/src/api/download.ts`，基址默认跟随主后端（同源 / HF URL） |
| 前端框选组件 | `frontend/src/domains/common/components/ExtentPicker.vue/.ts`，事件 `extent-change` 给 `[minLon,minLat,maxLon,maxLat]` |
| 底图预设解析 | `MapDownloader.ts:117-137, 315-341`：`BASEMAP_OPTIONS` + `createLayerConfigs()` + `resolvePresetLayerIds()` + 运行时 token |
| 通用下载工具 | `frontend/src/domains/common/utils/browserDownload.ts`：`triggerBrowserDownload(blob, filename)` |
| TOC 页签宿主 | `TOCPanel.ts:62,115,271-275` + `TOCPanel.vue:503-511`（download 页签模式） |
| 前端请求超时 | `publicRuntime.ts:94` `BACKEND_REQUEST_TIMEOUT_MS=20000`；下载专用 `:78` 为 2000000 ms |
| 结构树门禁 | `python Scripts/CheckStructureTree.py` / `CheckConfigRegistry.py`，文件增删须同步 `frontend-structure.md` / `backend-structure.md` |

**矛盾/风险前置说明**：`Docs/Guide/frontend-structure.md:902` 仍保留「MapDownloader ⚠️ 后端 V3.6.5 已删，HF 404」的过期注释，而 V3.7.28 已恢复。该行属他人刚改动范围之外，本次**不顺手改**，记入交接块提示用户确认是否单独清理。

---

## 三、方案选型（含对比）

### 3.1 后端管线：新子域 + 同步端点（推荐） vs 扩展下载任务

| 方案 | 优点 | 缺点 |
|---|---|---|
| **A. 新 `domains/tiles/georef/` + 同步 export/restore（推荐）** | 不触碰刚恢复且已暂存的 `download.py`/任务库/调度器；无任务文件与 TTL 清理；元数据随响应返回，契约简单 | 单次请求较长，需给 export 单独超时；必须限制瓦片数 |
| B. 给 `/api/download/tasks` 加 `output_format=png` | 复用任务状态/取消/TTL | 需改任务模型、文件端点、清理器、文件名逻辑；与并行会话改动冲突面大；sidecar 生命周期复杂 |

**选 A**。export 用 `max_edge` + `MAX_EXPORT_TILES` 双上限把请求收敛到秒级；restore 完全本地计算，毫秒级。

### 3.2 元数据通道：内嵌 tEXt + sidecar JSON 双通道（推荐）

| 通道 | 作用 | 风险 |
|---|---|---|
| PNG `tEXt` 块 `georef`（Pillow `PngInfo`） | 用户只需保存一个 PNG；未经过平台重编码时可直接还原 | 生图平台重新编码会丢弃元数据 → **不可作为唯一来源** |
| `.georef.json` sidecar | 权威来源；平台输出必然丢失元数据时由用户补传 | 多一个文件，需 UI 引导 |

**决策**：导出时同时写出两种；还原时优先读上传图的 tEXt，缺失/校验失败才要求补传 sidecar。UI 明确提示「外部平台会清除内嵌信息，建议同时保存 JSON」。

### 3.3 入口（已确认）：TopBar 功能菜单 + SidePanel 独立面板

经用户确认，**不采用 TOC 页签**。实际入口链（已读代码确认）：

```
TopBar.vue 功能菜单 grid（与罗盘/建筑/公交/驾车同级）
  → TopBar.ts emit('open-georef')
  → HomeView.vue @open-georef="openGeorefPanel"
  → useHomePanels.openSidePanelTab('georef')（同时强制切回 OL 二维，ExtentPicker 依赖 provide('olMap')）
  → SidePanel.vue v-show="activeTab === 'georef'" 懒加载独立面板
```

面板组件落在 **common 域** `domains/common/data-import/components/GeorefStudio.vue/.ts`：SidePanel 本身在 common 域，按 `CheckDomainDeps.py` / ESLint `no-restricted-imports`，common 不得 import `@ol/*`；组件只经 `@common/components/ExtentPicker.vue` 取地图，不直接依赖 OL。

### 3.4 配额（用户已确认）

导出与还原**均不扣下载配额**。后端不调用 `_consume_api_quota_sync` / `_refund_api_quota_sync`；`/api/georef/estimate` 仍复用 `resolution_to_zoom` 与瓦片数估算，但仅作预览。防滥用依赖既有的 `require_login`、SSRF 主机校验（`_validate_tile_template`）与 64 瓦片硬上限。

---

## 四、详细设计

### 4.1 后端文件与职责

```
backend/domains/tiles/georef/
├── __init__.py          # 子域出口
├── router.py            # /api/georef/{estimate,export,restore} 路由、请求模型、配额结算
├── georef_engine.py     # 层级选择、PNG 导出、tEXt 注入、sidecar 构造、GeoTIFF 回注与自检
└── metadata.py          # GeorefMetadata Pydantic 模型 + 解析/序列化（tEXt ↔ JSON）
```

`backend/app.py` 增 `from domains.tiles.georef.router import router as georef_router` 与 `app.include_router(georef_router)`；**不挂** `tiles_router`；不改生产基线三项 env。

### 4.2 端点契约

#### GET `/api/georef/estimate`（登录态）

| 参数 | 说明 |
|---|---|
| `bbox` | `minLon,minLat,maxLon,maxLat`，EPSG:4326 |
| `max_edge` | 目标长边像素，默认 1024，允许 512/1024/2048 |

返回：`{ zoom, tile_count, out_w, out_h, resolution_m, ground_width_m, ground_height_m, clipped }`。
与 export 共用同一个 `plan_export()`，避免预览与执行漂移。

#### POST `/api/georef/export`（登录态）

请求体：

```json
{
  "tile_url_template": "https://.../{z}/{x}/{y}.png",
  "bbox": [minLon, minLat, maxLon, maxLat],
  "bbox_crs": "EPSG:4326",
  "max_edge": 1024,
  "basemap_name": "Google Satellite"
}
```

响应（JSON，非文件流，便于前端同时落两个文件）：

```json
{
  "image_base64": "iVBORw0...",
  "image_filename": "georef_google-satellite_1024.png",
  "metadata_filename": "georef_google-satellite_1024.georef.json",
  "metadata": { /* 4.4 契约 */ },
  "info": { "zoom": 16, "tile_count": 9, "out_w": 1024, "out_h": 768, "resolution_m": 0.28 }
}
```

实现步骤：

1. `_validate_tile_template()` + `_normalize_bbox()`（复用，做 SSRF 防护）；
2. `plan_export()` 选 z：
   - `target_res = max(width_m, height_m) / max_edge`；
   - `z = resolution_to_zoom(target_res, center_lat)`（ceil → 不劣于目标）；
   - 若 `tile_count(z) > MAX_EXPORT_TILES(64)`，逐层降 z 直到达标；
   - 裁剪后原生长边 < `MIN_EXPORT_EDGE(256)` → 400「范围过大，请缩小框选」；
3. `build_geotiff_from_tiles(..., zoom=z, resample_to_target=False)` → 临时 TIFF（zoom 模式忽略 resolution_m）；
4. `clip_geotiff_to_bbox()` 得到**精确 bbox**（瓦片对齐范围不满足「同范围」）；
5. rasterio 读 3 波段 uint8，按 `out_long = min(max_edge, native_long)` 等比算 `out_w/out_h`；仅当 `out_long < native_long` 时用 `Resampling.lanczos` 降采样，**永不放大**；
6. Pillow 写 PNG（`optimize=True`），`PngInfo.add_text("georef", json.dumps(meta, ensure_ascii=False))`；
7. 从**裁剪后**栅格的 transform 现算 `x0/y0/width_m/height_m`，写 sidecar；
8. **不扣配额**（用户确认）；临时目录 `TemporaryDirectory` 自动清理。

#### POST `/api/georef/restore`（登录态，multipart/form-data）

| 字段 | 说明 |
|---|---|
| `image` | PNG/JPEG，≤ 8192×8192 |
| `metadata` | 可选 `.georef.json`；未提供时尝试读图内 tEXt |

流程：读取图像 bytes → rasterio `MemoryFile` 解码（4 波段去 alpha、单波段复制为 RGB，**不重采样**）→ 从 meta 取 `W_actual/H_actual` 现算 `sx/sy` → `Affine(sx,0,x0,0,-sy,y0)` + `crs_wkt` 写 GTiff（`COMPRESS=LZW`、`TILED=YES`、`BIGTIFF=IF_SAFER`）→ 回读断言四角偏差 < 1e-6 → 以 `image/tiff` blob 返回。

**宽高比守卫**：若编辑图与元数据 `out_w/out_h` 的比例偏差 > 2%，仍执行回注（尺寸变化是允许的），但响应头 `X-Georef-Aspect-Warning: 1`，前端给出醒目提示「模型可能加边框/裁切，位置会按同范围拉伸」。

### 4.3 文件交互与数据流（Mermaid）

```mermaid
flowchart TD
    MENU["TopBar 功能菜单 → open-georef"]
    PANEL["HomeView.openGeorefPanel → SidePanel 'georef'<br/>独立面板（强制切回 OL）"]

    subgraph FE["前端 domains/common/data-import/components/GeorefStudio.vue + .ts"]
        P1["ExtentPicker 框选<br/>basemap 预设选择"]
        P2["步骤1 导出 PNG<br/>api/georef.ts"]
        P3["步骤2 外部平台编辑<br/>提示词 + 平台引导"]
        P4["步骤3 上传编辑图 + 可选 sidecar<br/>api/georef.ts"]
    end

    subgraph BE["后端 domains/tiles/georef/"]
        R1["GET /estimate<br/>plan_export()"]
        R2["POST /export<br/>router.py"]
        E1["georef_engine.plan_export<br/>选 z / 限瓦片 / 定尺寸"]
        E2["tile_engine.build_geotiff_from_tiles<br/>clip_geotiff_to_bbox"]
        E3["PNG + tEXt + .georef.json<br/>metadata.py"]
        R3["POST /restore<br/>router.py"]
        E4["内存解码 → 现算 sx/sy<br/>写 GeoTIFF → 四角自检"]
    end

    MENU --> PANEL --> P1
    P1 --> P2
    P2 --> R2 --> R1 --> E1
    E1 --> E2 --> E3 --> R2
    R2 -->|"JSON: base64 PNG + meta"| P2
    P2 -->|"触发浏览器下载 PNG / JSON"| P3
    P3 -->|"用户在 Gemini/GPT/千问/豆包/混元 编辑"| P4
    P4 --> R3 --> E4 --> R3
    R3 -->|"GeoTIFF blob"| P4

    E2 -.->|"httpx 直连瓦片模板"| T["第三方瓦片源"]
    R2 -.->|"不扣配额（用户确认）"| FREE["无配额扣减"]
    R3 -.-> FREE
```

### 4.4 元数据契约 `.georef.json`（v1）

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

语义：`(x0, y0)` 为左上角像素**外角**；`width_m/height_m` 是固定不变量；还原时 `sx = width_m / W_actual`，`sy = height_m / H_actual`。Pydantic 校验：有限数、正数、范围在 Web Mercator 覆盖内、版本恒为 1、WKT 长度上限 8k。

### 4.5 前端文件与职责

```
frontend/src/api/georef.ts                              # 3 个端点的类型化封装（export 用长超时）
frontend/src/domains/common/data-import/utils/georefTransfer.ts    # 纯函数：base64→Blob、sidecar Blob、文件名、File→文本
frontend/src/domains/common/data-import/utils/basemapTemplate.ts   # 通用底图模板解析（MapDownloader 与新面板共用）
frontend/src/domains/common/data-import/components/GeorefStudio.vue # 视图 + scoped 样式（三段式向导）
frontend/src/domains/common/data-import/components/GeorefStudio.ts  # 实例层：框选/预设/导出/还原编排
frontend/src/domains/ol/components/MapDownloader.ts     # 仅改 import：改用 basemapTemplate.ts（最小 diff）
frontend/src/domains/common/shell/TopBar.vue / .ts      # 功能菜单新增入口 + emit('open-georef')
frontend/src/app/HomeView.vue                          # @open-georef 绑定
frontend/src/app/composables/useHomePanels.ts          # openGeorefPanel()：切回 OL + 打开 'georef' 页签
frontend/src/domains/common/shell/SidePanel.vue / .ts  # 懒加载 + v-show 独立面板
frontend/src/locales/{zh-CN,en-US}/ui.ts               # topbar.georefStudio
frontend/src/locales/{zh-CN,en-US}/misc.ts             # georef.* 文案（含提示词模板）
```

UI 约束（Force_command §2/§3 + dev-conventions）：
- 图标用 `@lucide/vue`（如 `Images` / `Upload` / `Download` / `Clipboard`），**禁 emoji、禁新增内联 `<svg>`**（棘轮门禁）；
- 面板去描边 + 双层投影，复用 `--shadow-*`/`--panel-shadow`/`--toc-shadow-*`，禁 `transition: all`；
- `pointer: coarse` 下按钮 ≥40px；面板 `min-width: 0`；`z-index` 只用 `--z-*`；
- 不新增原生 `<select>`（用 `ThemedSelect`）；确认用 `@common/ui/confirm`；
- 提示词文案明确写「保持画布比例 / 不加边框图例水印 / 不旋转平移裁切 / 只改目标像素」。

### 4.6 无新增配置键 / 无新增依赖

- 上限常量写在 `georef_engine.py` 模块顶部：`MAX_EXPORT_TILES=64`、`MIN_EXPORT_EDGE=256`、`MAX_IMAGE_EDGE=8192`、`DEFAULT_MAX_EDGE=1024`。
- 复用 `DOWNLOAD_REQUEST_TIMEOUT_MS` 作 export 超时；restore 用 `BACKEND_REQUEST_TIMEOUT_MS`。
- Pillow / rasterio / python-multipart 已在 `backend/pyproject.toml`，无需改依赖或部署面。

---

## 五、实施步骤（批准后执行）

1. 新建后端 `domains/tiles/georef/` 四个文件：`plan_export` / `export_png` / `restore_geotiff` / 元数据模型与路由；`app.py` 接线。
2. 后端自检：`py_compile`；`check_app_import.py`；用本地假瓦片服务跑通 3 个端点，断言四角偏差为 0、restore 前后像素 MD5 一致、tEXt 可被解析。
3. 新建前端 API/util/component 五个文件，抽出 `basemapTemplate.ts` 并最小改动 `MapDownloader.ts`。
4. `TopBar` / `HomeView` / `useHomePanels` / `SidePanel` 接入独立面板；双语 i18n。
5. `vue-tsc --noEmit` + `eslint`（仅改动文件）+ `CheckStructureTree.py` + `CheckConfigRegistry.py`。
6. 收尾：结构树（前端 + 后端）、README 三处版本、CHANGELOG、L3 日志（含本 Mermaid 图审查）、交接块。
7. 全程不执行任何 Git 写操作。

---

## 六、测试方案

| Agent 可执行 | 待用户实机验证 |
|---|---|
| `py_compile` / `check_app_import.py` | 起本地前后端，框选小范围导出，检查 PNG 视觉与尺寸 |
| 假瓦片服务：estimate/export/restore 端到端 | 用 Gemini/GPT/千问/豆包/混元处理 PNG 后回传，检查叠加位置 |
| 断言 `abs(W*sx-width_m) < 1e-6`、四角偏差 0、像素 MD5 一致 | tEXt 被平台清除后，补传 sidecar 的还原路径 |
| tEXt 注入/解析、sidecar 校验失败分支（400） | 宽高比变化 >2% 的提示是否符合预期 |
| `vue-tsc` / `eslint` / 结构树 / 配置门禁 | 移动端触屏档（`pointer: coarse`）按钮可达性 |

---

## 七、风险与遗留

| 风险 | 缓解 |
|---|---|
| 外部平台重编码丢元数据 | sidecar 权威通道 + UI 明确提示保存 JSON |
| AI 加边框/改构图 | 提示词硬约束 + 宽高比守卫提示；几何正确性仍由范围守衡保证 |
| 大范围导出请求超时 | 64 瓦片上限 + 前端长超时 + 过低分辨率直接 400 |
| 免费导出被滥用 | 用户已确认免费；保留 `require_login`、SSRF 主机校验与 64 瓦片上限兜底 |
| 与并行会话冲突 | 不修改其正在改的 `download.py`/`app.py` 逻辑区（仅加一行 router import/include），收尾前重读 README/CHANGELOG/结构树 |
| HF 部署面 | 新路由属本地计算非代理；不挂 `tiles_router`，不改生产基线三项 env |

---

## 八、用户决策记录（2026-12-11 已确认）

1. **L3 方案**：批准实施（Force_command §1 前置条件已满足）。
2. **元数据通道**：PNG 内嵌 tEXt + 可选 sidecar JSON 双通道。
3. **配额口径**：导出与还原**均免费**，不扣下载配额。
4. **入口**：TopBar 功能菜单入口 + SidePanel 独立面板（非 TOC 页签）。
