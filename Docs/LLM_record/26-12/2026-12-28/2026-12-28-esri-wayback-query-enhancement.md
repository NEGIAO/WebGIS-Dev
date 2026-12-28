# 增强 ESRI Wayback 历史影像查询能力（借鉴 GEHi）

- **日期**：2026-12-28
- **状态**：已完成（本地自动化验证全部通过；真实浏览器交互与线上上游连通待手动复核）
- **类型**：Feature Enhancement（历史影像元数据查询 / 变更检测 / 真实拍摄日期）

## 1. 任务目标与验收标准

借鉴 [P-Coke/GEHi](https://github.com/P-Coke/GEHi) 的 Esri World Imagery Wayback 查询设计思路，在不违反平台红线（不中转瓦片、不引入代理池、不接 Google Earth `khmdb` 私有协议）的前提下，全面增强本项目的 ESRI Wayback 历史影像查询能力：

1. **目录元数据升级**：同步源优先使用官方 `waybackconfig.json`，入库每期的 `metadata_layer_url`（向后兼容旧 `MapServer?f=json` `Selection` 数组回退与既有 SQLite 表平滑迁移）。
2. **真实拍摄日期与传感器元数据**：通过官方 `tilemap` 确定 `canonical_release`，并查询对应 `metadataLayerUrl/{layer_id}/query`，获取真实卫星拍摄日期（`SRC_DATE` / `SRC_DATE2`）、供应商/传感器（`NICE_DESC` / `NICE_NAME` / `SRC_DESC`）、地面分辨率（`SRC_RES`）及定位精度（`SRC_ACC`）。
3. **局部真实更新探测（跳链 + 2D 块查询）**：
   - 单点/单瓦片：实现 GEHi 的 **并行推测分段跳链（Parallel Speculative Segment Skip-Chain）**，只返回该瓦片真正发生影像更新的期数。
   - 视口范围：实现 **2D bundle 对齐块探测**（按 ArcGIS 128×128 边界切分、单块上限 32×32、最多 4 块；超界回退最多 9 个代表瓦片采样），计算每个变更版本的 `changed_tiles`、`sampled_tiles` 与 `coverage_ratio`。
   - 工程护栏：严格 Esri HTTPS 白名单校验（防 SSRF）、`http://` → `https://` 规范化、Single-Flight 并发合并、有界内存 TTL 缓存与 404 短负缓存、高层级（`z >= 18`）空覆盖剪枝；上游超时或错误不缓存为空。
4. **前端集成**：
   - 瓦片网格点击查询（`useMapTileGridOverlay.ts`）：优先调后端 `tile-info`（并异步补 `changes` 变更期数统计），展示真实拍摄日期、来源/传感器、分辨率、精度与变更期数；后端不可用时平滑回退到既有 CF Worker `/api/wayback/resolve`。
   - 底图目录树（`LayerControlPanel.vue` + `useWaybackCatalog.ts`）：在 `ESRI Wayback` 分组内提供「仅看当前视图有更新」筛选操作与状态提示，支持按当前地图范围调用 `viewport-changes` 并展示每期覆盖率/一键恢复全部快照。
   - 日期匹配工具（`waybackDateMatch.ts`）：迁移 `exact` / `on_or_before` / `on_or_after` / `closest` + `maxDiffDays` 纯函数，供后续时间轴复用。
5. **验收标准**：
   - 后端单测覆盖 `waybackconfig.json` 解析、SQLite 列迁移、URL 白名单、跳链/分段跳链、2D 块探测、元数据解析及路由参数校验；`check_app_import.py` 与 `uv run pytest -q` 全绿。
   - 前端 `typecheck`、`eslint --max-warnings=0`、`vitest run` 与仓库门禁脚本（结构树/文档/配置/域依赖/Vue 范式/UI 规范/架构护栏）全部通过。
   - 真实浏览器点击 Wayback 瓦片及点击「筛选当前视图更新」列为待用户实机复核。

## 2. 现状与影响模块分析

- **现有后端**：
  - `backend/scripts/fetch_wayback_layers.py` 仅拉取 `MapServer?f=json` 的 `Selection` 数组，缺少 `metadataLayerUrl`。
  - `backend/services/historical_imagery.py` 的 `historical_imagery_layers` 表无 `metadata_layer_url` 列；`build_wayback_catalog` 输出兼容旧前端的 `tile_url_template` / `tile_scheme='zyx'` / `xyz_url`。
  - `backend/api/historical_imagery.py` 仅暴露 `GET /api/historical-imagery/esri-wayback/layers`。
- **现有前端**：
  - `frontend/src/api/backend/historicalImagery.ts` 仅定义目录接口。
  - `frontend/src/domains/common/basemap/useWaybackCatalog.ts` 加载全量 ~200 期快照，无法按位置过滤真实变更期数。
  - `frontend/src/domains/ol/composables/waybackTileStatus.ts` 仅调 CF Worker 做 HEAD 追 301 获取 `canonical_release`。
  - `frontend/src/domains/ol/composables/useMapTileGridOverlay.ts` 点击 Wayback 瓦片时明确提示“无法提供真实拍摄日期”。

## 3. 选定方案与模块拆分

1. **后端脚本与目录服务**：
   - `backend/scripts/fetch_wayback_layers.py`：新增 `WAYBACK_CONFIG_URL`、`normalize_wayback_url()`、`parse_wayback_config_entries()`，保留既有 `parse_entries()` / `SOURCE_URL` / CLI 兼容性。
   - `backend/services/historical_imagery.py`：`init_historical_imagery_storage()` 幂等补充 `metadata_layer_url` 列；`fetch_wayback_entries()` 优先拉 `waybackconfig.json`（实测 200 期，键为 `release_num`，含 `itemTitle`/`itemURL`/`metadataLayerUrl`/`layerIdentifier`），失败回退旧 `Selection`；新增内存缓存的 `get_wayback_release_list()` 与 `get_wayback_release_map()` 供探测服务零 SQL 往返读取。
2. **后端探测服务 `backend/services/wayback_probe.py`（新增）**：
   - 严格 HTTPS/443 域名与路径白名单（仅允许 `wayback.maptiles.arcgis.com` 与 `metadata.maptiles.arcgis.com`）。
   - `asyncio` Single-Flight + 有界 TTL 缓存（含 404 短负缓存）。
   - 实现 `resolve_tile_info()`、`query_tile_changes()`、`query_viewport_changes()`；复用宿主 `app.state.http_client`（`follow_redirects=False`）。
3. **后端路由 `backend/api/historical_imagery.py`**：
   - 保留 `/esri-wayback/layers`，新增：
     - `GET /api/historical-imagery/esri-wayback/tile-info?release=&z=&x=&y=`
     - `GET /api/historical-imagery/esri-wayback/changes?z=&x=&y=`（或 `lon=&lat=&z=`）
     - `GET /api/historical-imagery/esri-wayback/viewport-changes?bbox=W,S,E,N&z=`
   - 严格校验 `z` ∈ `0..23`、`x`/`y` ∈ `0..2^z-1`、`bbox` 合法范围，均只返回元数据 JSON，不中转瓦片。
4. **前端接口、纯函数与 UI**：
   - `frontend/src/api/backend/historicalImagery.ts`：新增类型与三个查询方法。
   - `frontend/src/domains/common/basemap/waybackDateMatch.ts`（新增）：`selectWaybackRelease()` 与日期差纯函数。
   - `frontend/src/domains/common/basemap/useWaybackCatalog.ts`：增加视口/点位变更筛选状态与方法，`dynamicEntries` 在筛选激活时仅保留有变化的期数并附带覆盖率描述。
   - `frontend/src/domains/ol/composables/waybackTileStatus.ts`：新增 `parseWaybackTileCoords()` 与 `fetchWaybackTileInsight()`（后端优先，CF Worker 兜底）。
   - `frontend/src/domains/ol/composables/useMapTileGridOverlay.ts`：接入 `fetchWaybackTileInsight()` 与 `apiGetWaybackTileChanges()`，展示真实拍摄日期、来源/传感器、分辨率、定位精度与变更期数。
   - `frontend/src/domains/ol/layer/composables/useBasemapCatalog.ts`、`LayerControlPanel.ts`、`LayerControlPanel.vue`、`locales/zh-CN/ui.ts`、`locales/en-US/ui.ts`：在 `ESRI Wayback` 分组内新增紧凑的「筛选当前视图更新」工具栏（`@lucide/vue` 图标、主题令牌、`@media (pointer: coarse)` ≥40px 热区）。
5. **文档与测试**：
   - 同步 `Docs/Guide/backend-structure.md`、`Docs/Guide/frontend-structure.md`。
   - 扩展 `backend/tests/test_historical_imagery.py`、`frontend/tests/ol/tileGridWayback.test.ts`、`frontend/tests/basemap/waybackCatalog.test.ts`。

## 4. 变更文件清单

- 后端：
  - `backend/scripts/fetch_wayback_layers.py`（新增 `WAYBACK_CONFIG_URL`、`WAYBACK_TILEMAP_BASE_URL`、`normalize_wayback_url()`、`parse_wayback_config_entries()`）
  - `backend/services/historical_imagery.py`（幂等补充 `metadata_layer_url` 列；优先同步 `waybackconfig.json` 并在失败时回退旧 `Selection`；新增内存缓存 `get_wayback_release_list()` / `get_wayback_release_map()`；catalog 每项补充 `has_metadata`）
  - `backend/services/wayback_helpers.py`（新增：严格 HTTPS/443 白名单校验、Web Mercator 数学、`build_aoi_tilemap_blocks`、元数据解析、`eval_tilemap_step` / `eval_tilemap_block_step` / `partition_remaining_segments` 纯函数）
  - `backend/services/wayback_probe.py`（新增：有界 TTL 缓存 + 404 短负缓存 + Single-Flight、`resolve_tile_info`、`query_tile_changes` 并行推测分段跳链、`query_viewport_changes` 2D 块覆盖率探测与采样回退）
  - `backend/api/historical_imagery.py`（新增 `/esri-wayback/tile-info`、`/esri-wayback/changes`、`/esri-wayback/viewport-changes` 只读元数据端点与参数校验）
  - `backend/tests/test_historical_imagery.py`（扩展离线单测覆盖解析、迁移、白名单、跳链、块探测与 HTTP 路由校验）
- 前端：
  - `frontend/src/api/backend/historicalImagery.ts`（新增类型与 `apiGetWaybackTileInfo` / `apiGetWaybackTileChanges` / `apiGetWaybackViewportChanges`）
  - `frontend/src/domains/common/basemap/waybackDateMatch.ts`（新增：`selectWaybackRelease` 四种日期匹配策略与 `maxDiffDays`）
  - `frontend/src/domains/common/basemap/useWaybackCatalog.ts`（新增 `applyViewChangeFilter` / `clearChangeFilter` / 变更覆盖率展示）
  - `frontend/src/domains/ol/composables/waybackTileStatus.ts`（新增 `parseWaybackTileCoords`、`fetchWaybackTileInsight`、`buildWaybackTileGridExtraFields`，后端优先 + CF Worker 回退）
  - `frontend/src/domains/ol/composables/useMapTileGridOverlay.ts`（接入 `buildWaybackTileGridExtraFields`，保持低于 700 行护栏）
  - `frontend/src/domains/ol/layer/composables/useBasemapCatalog.ts`（新增 `filterWaybackByView` 转换 OL 视口到 WGS84 并透传筛选状态）
  - `frontend/src/domains/ol/layer/components/LayerControlPanel.ts` & `LayerControlPanel.vue`（在 `ESRI Wayback` 分组内新增「仅看当前视图有更新」筛选条，遵循主题令牌、`@lucide/vue` 图标与 ≥40px 触屏热区）
  - `frontend/src/locales/zh-CN/ui.ts` & `frontend/src/locales/en-US/ui.ts`（新增 `basemapCatalog.waybackFilter*` i18n 文案）
  - `frontend/tests/basemap/waybackCatalog.test.ts` & `frontend/tests/ol/tileGridWayback.test.ts`（补充单测）
- 文档：
  - `Docs/Guide/backend-structure.md`
  - `Docs/Guide/frontend-structure.md`

## 5. 验证结果

### Automated Verified

- 仓库门禁（全部 exit 0）：
  - `python Scripts/CheckStructureTree.py --quiet` → 通过（漏登记 0 · 幽灵条目 0 · 同名计数漂移 0）
  - `python Scripts/CheckDocumentation.py --quiet` → 通过（后端 207/207 · TODO 46/46）
  - `python Scripts/CheckConfigRegistry.py -q` → 通过
  - `python Scripts/CheckDomainDeps.py frontend/src` → 通过（TOTAL: 0）
  - `python Scripts/CheckVueParadigm.py frontend/src` → 通过（范式化组件 92 个）
  - `python Scripts/CheckUiConventions.py` → 通过（硬编码十六进制色值 169 = 基线 169）
  - `python Scripts/CheckVersionConsistency.py` → 通过（V3.7.61）
  - `python Scripts/CheckArchGuardrails.py --quiet` → 通过（FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2）
- 后端：
  - `cd backend && uv run python scripts/check_app_import.py` → 通过（151 条路由，无 `/proxy/*` 与 `/tiles/*` 瓦片中转）
  - `cd backend && uv run pytest tests/test_historical_imagery.py tests/test_storage_generation_and_async_guards.py -q` → `15 passed`
  - HF Space 红线关键词扫描（本次改动后端文件）→ 0 命中
- 前端：
  - `cd frontend && npm run typecheck` → 通过
  - `cd frontend && npx eslint <本次改动全部 TS/Vue/test 文件> --max-warnings=0` → 通过
  - `cd frontend && npx vitest run tests/basemap/waybackCatalog.test.ts tests/ol/tileGridWayback.test.ts` → `2 files / 14 tests passed`

### Needs Real-Device / Manual Verification

- 重启本地/线上后端并等待启动同步（从 `waybackconfig.json` 写入 `metadata_layer_url`），验证 SQLite 库自动迁移完成且新同步 200 期快照。
- 浏览器打开二维地图并切换至任意 ESRI Wayback 历史快照：
  1. 开启瓦片网格，点击瓦片编号标签，确认弹窗展示「实际拍摄日期 / 影像来源 / 影像分辨率 / 定位精度 / 本位置变更期数」。
  2. 在底图选择器展开「历史影像 → ESRI Wayback」，点击「仅看当前视图有更新」，确认筛选后列表仅保留有变更期数且标注覆盖率百分比，点击「显示全部」可恢复完整目录。
- 移动端触屏下确认「仅看当前视图有更新 / 显示全部」按钮热区舒适（≥40px）且无横向溢出。
