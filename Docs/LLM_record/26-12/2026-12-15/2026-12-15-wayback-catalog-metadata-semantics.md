# Wayback 目录接口职责澄清与字段语义增强（V3.7.38）

- **日期与时间**：2026-12-15 16:18
- **任务等级**：L2

## 问题分析

**核心症状**：
1. 文档、接口描述与 README 容易让读者误以为本系统自建/对外提供了 WMTS 服务，而实际 ESRI 官方早已发布标准 WMTS 1.0.0 Capabilities，本后端只是元数据缓存与适配层。
2. 目录 JSON 仅返回 `xyz_url`，但该 URL 的占位符顺序实际为 `{z}/{y}/{x}`（TileMatrix/TileRow/TileCol），并非通用 XYZ 的 `{z}/{x}/{y}`，外部消费方按字面理解会直接得到错位瓦片。

**根本原因**：
- 历史实现沿用了 `xyz_url` 这一命名，未显式区分占位符顺序；
- 后端接口与文档未区分「本系统内部目录适配」与「对外共享的官方 WMTS 入口」两种职责。

**受影响模块**：`backend/services/historical_imagery.py`、`backend/api/historical_imagery.py`、`backend/scripts/fetch_wayback_layers.{py,js}`、前端 Wayback 目录消费链路（`historicalImagery.ts` / `useWaybackCatalog.ts` / `LayerControlPanel.ts`）、相关文档。

## 修改内容

1. **后端目录增加字段语义**：`build_wayback_catalog()` 为每个图层输出规范字段 `tile_url_template`（`{z}/{y}/{x}` 行/列顺序）、`tile_scheme: "zyx"`，并保留 `xyz_url` 作为兼容旧消费方的同值别名；顶层增加 `wmts_capabilities_url`，指向 ESRI 官方 WMTS 1.0.0 Capabilities。
2. **同步脚本对齐**：`fetch_wayback_layers.py` / `.js` 新增 `TILE_SCHEME`、`WMTS_CAPABILITIES_URL` 常量与字段输出，`--json` 输出结构同步增强；文档注释明确占位符顺序与官方 WMTS 入口。
3. **接口描述澄清**：`GET /api/historical-imagery/esri-wayback/layers` 的 `summary` / `description` 明确「只缓存并适配 `MapServer?f=json` 元数据，不中转瓦片、不实现 WMTS」，对外共享 / ArcGIS Pro / QGIS 直接使用 `wmts_capabilities_url`。
4. **前端类型化与兼容读取**：`api/backend/historicalImagery.ts` 新增 `WaybackCatalogLayer` / `WaybackCatalogSyncState` / `WaybackCatalogResponse` 类型与 `resolveWaybackTileUrl()`（优先 `tile_url_template`，回退 `xyz_url`）；`useWaybackCatalog.ts` 去除 `any`，`findByUrl()` 同时兼容规范模板与旧别名；`LayerControlPanel.ts` 选择快照与目录项时同时写入规范字段与别名。
5. **文档同步**：`backend/README.md`、`Docs/Guide/ESRI_Wayback_Layers_List.md`、`Docs/Architecture/basemap-catalog-redesign.md`、`backend-structure.md`、`frontend-structure.md` 补充官方 WMTS 地址、`{z}/{y}/{x}` 顺序说明与「仅元数据缓存适配」定位。
6. **测试**：后端新增 `build_wayback_catalog` 字段语义与失败错误脱敏回归；前端新增 `tests/basemap/waybackCatalog.test.ts` 锁定 `resolveWaybackTileUrl` 的优先级与回退。

## 修改原因

ESRI 官方已提供标准 WMTS 服务，本系统无需也不应重复封装 WMTS 或代理瓦片；后端定位收敛为「定时同步元数据 + 适配成前端易用的目录 JSON」。同时，`{z}/{y}/{x}` 顺序若不以显式字段标注，外部消费方极易按标准 XYZ 误用，因此需要在不破坏旧字段的前提下补齐规范字段与文档说明。

## 影响范围

- 后端历史影像目录接口响应结构（新增字段，向后兼容）；
- 后端 Wayback 元数据拉取脚本 `--json` 输出；
- 前端历史影像底图列表加载与按 URL 反查快照名；
- 文档与结构树注释。

## 解决方案

```mermaid
flowchart LR
    E["ESRI MapServer?f=json"] --> S["后端每日 03:15 / 启动同步"]
    S --> DB[("SQLite 缓存")]
    DB --> C["build_wayback_catalog()"]
    C --> J["目录 JSON：tile_url_template + tile_scheme='zyx' + xyz_url 别名 + wmts_capabilities_url"]
    J --> F["前端 useWaybackCatalog / resolveWaybackTileUrl"]
    F --> M["OL / Cesium 直接加载 ESRI 瓦片"]
    J --> X["外部共享 / ArcGIS Pro / QGIS"]
    X --> W["ESRI 官方 WMTS Capabilities（非本后端）"]
```

- **方案对比**：
  - 自建 WMTS 封装：需长期维护 Capabilities 生成与瓦片转发，违反 HF Space 红线且与 ESRI 官方能力重复，放弃；
  - 仅返回原始 `f=json`：非标准 XYZ 顺序问题依旧存在，前端与外部消费方都要自行解析，放弃；
  - **选定方案**：后端保持纯元数据缓存适配，目录 JSON 显式标注 `tile_url_template` / `tile_scheme`，并附带官方 WMTS Capabilities 地址供对外共享。
- **实施步骤**：先改后端常量与目录构建 → 接口描述与脚本 → 前端类型与读取逻辑 → 文档与结构树 → 测试与门禁。

## 性能指标

未实测（纯元数据字段调整，无性能相关改动）。

## 测试方案

**Agent 已执行**：
- 后端：`backend/.venv/Scripts/python.exe -m pytest tests/test_historical_imagery.py -q` → 4 passed；
- 前端：`npm run typecheck` → 通过；`npx eslint src/api/backend/historicalImagery.ts src/domains/common/basemap/useWaybackCatalog.ts src/domains/ol/layer/components/LayerControlPanel.ts` → 0 错误；
- 前端测试：`npx vitest run tests/basemap/waybackCatalog.test.ts tests/basemap/basemapAdapterBinding.test.ts tests/basemap/basemapPanelBinding.test.ts` → 3 files / 23 tests passed；
- 门禁：`CheckStructureTree.py`（901/901）、`CheckConfigRegistry.py`（173 key）、`CheckDocumentation.py`、`CheckDomainDeps.py`、`CheckVersionConsistency.py`、`CheckUiConventions.py`、`CheckVueParadigm.py` 全部通过；`git diff --check` 无空白错误；平台红线扫描仅命中已知误报 `maxRayDistance`，`deploy/.env` 生产基线未破坏。

**待用户实机验证**：
1. 启动后端与前端，展开历史影像 → ESRI Wayback 列表正常加载，选择任一快照后底图标题能按 URL 反查显示快照日期；
2. 访问 `/api/historical-imagery/esri-wayback/layers`（或 Swagger），确认每个图层同时含 `tile_url_template`、`tile_scheme: "zyx"`、`xyz_url`，顶层含 `wmts_capabilities_url`；
3. 用 ArcGIS Pro / QGIS 加载官方 WMTS Capabilities 地址，确认图层 `WB_<year>_R<nn>` 可正常出图。

## 变更文件清单

- `backend/scripts/fetch_wayback_layers.py`：新增 `TILE_SCHEME` / `WMTS_CAPABILITIES_URL` 常量与 `--json` 字段输出，注释澄清 `{z}/{y}/{x}` 顺序
- `backend/scripts/fetch_wayback_layers.js`：同步常量、注释与 `--json` 输出
- `backend/services/historical_imagery.py`：新增 `build_wayback_catalog()`，输出 `tile_url_template` / `tile_scheme` / `xyz_url` 别名与 `wmts_capabilities_url`
- `backend/api/historical_imagery.py`：路由 `summary` / `description` 明确仅元数据缓存适配、不实现 WMTS
- `backend/tests/test_historical_imagery.py`：新增目录字段语义与失败错误脱敏测试
- `backend/README.md`：历史影像路由说明补充官方 WMTS 入口与职责边界
- `frontend/src/api/backend/historicalImagery.ts`：新增目录类型与 `resolveWaybackTileUrl()`，接口返回类型化
- `frontend/src/domains/common/basemap/useWaybackCatalog.ts`：去除 `any`，经 `resolveWaybackTileUrl()` 读取模板，`findByUrl()` 兼容旧别名
- `frontend/src/domains/ol/layer/components/LayerControlPanel.ts`：选择快照/目录项时同时写入 `tile_url_template` 与 `xyz_url`
- `frontend/tests/basemap/waybackCatalog.test.ts`：新增 `resolveWaybackTileUrl` 回归测试
- `Docs/Guide/ESRI_Wayback_Layers_List.md`：补充官方 WMTS Capabilities、占位符顺序与元数据源说明
- `Docs/Architecture/basemap-catalog-redesign.md`：历史影像章节补充职责边界与字段语义
- `Docs/Guide/backend-structure.md`：同步 api/service/scripts/test 注释
- `Docs/Guide/frontend-structure.md`：同步 `historicalImagery.ts` / `useWaybackCatalog.ts` 注释
- `README.md`：版本号三处更新为 V3.7.38
- `Docs/Guide/CHANGELOG.md`：追加 V3.7.38 条目
- `Docs/Guide/project-structure.md`：登记本日志

## 遗留与风险

- 用户此前列出的可选第 3 项（移除 `category-imagery.ts` 中硬编码的 Wayback 兜底条目 `26334`）未在本次「1、2」确认范围内，未改动；如需清理可另行安排。
- `xyz_url` 字段为兼容旧消费方保留，后续可在确认无外部依赖后评估弃用。
- 本次未执行任何提交/暂存等 Git 写操作，所有改动保留在工作区等待用户审阅；测试运行自动重生成的 `frontend/public/ShareData/manifest.json` 已还原至 HEAD 字节，避免无关改动混入。
