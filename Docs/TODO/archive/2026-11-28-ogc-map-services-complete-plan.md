# OGC 标准地图服务补齐方案（WMS / WMTS / MVT / XYZ）

> 状态：🟢 **用户已批准 C 全量方案并实施（L3）** — 2026-11-28 18:10
> 目标版本：V3.7.26（V3.7.25 为实施前基线）
> 审计日志：[2026-11-28-ogc-map-services-audit](../../LLM_record/26-11/2026-11-28/2026-11-28-ogc-map-services-audit.md)
> 原则：按 OGC WMS 1.3.0 / WMTS 1.0.0 / OGC API – Tiles 对齐；**不新增本仓后端 `/proxy/*` 或通用转发**（Force_command §11）。

## 1. 目标

把当前「把 WMS/WMTS 元数据压成 XYZ」的实现，改为按服务类型走真正的 OGC 加载路径；补齐 WMS `GetFeatureInfo`、WMTS TileMatrixSet、MVT TileJSON 契约、XYZ 子域/maxZoom；让目录 UI 与门禁能表达并校验这些能力。

## 2. 当前结论摘要

| 服务 | 现状 | 缺口等级 |
|---|---|---|
| XYZ | 可用，但 `{s}` 仅天地图钉 t0；custom/adapter 丢 maxZoom；TMS/Y-up 未统一 | P1 |
| WMS | TileWMS 可用；Capabilities 探测可用；1.3.0 CRS 字段死分支；styles 强制空；无 GetFeatureInfo | P0 |
| WMTS | preset 走 XYZ，**不是 OGC WMTS**；自定义 URL 才是真 WMTS；matrixSet/tileGrid/CRS 未参与 | P0 |
| MVT | OL 可用；Cesium 不支持；TileJSON/style sources 手工同步；fallback 丢 symbol/sprite/glyph | P1 |

## 3. 方案分层

### P0 — 必须做（真正的标准服务）

#### P0-1 定义层 OGC 元数据契约

- 文件：`common/basemap/definitions/types.ts`、`validate.ts`、`index.ts`
- 改动：
  - WMS 增 `infoFormat` / `featureCount` / `crs`（1.3.0）/ `version` 枚举；删死字段或落地。
  - WMTS 增 `capabilitiesUrl` / `serviceUrl` / `restfulTemplate` / `yOriginTop` / `dimensions`；`matrixSet` 成为 `method:'wmts'` 必需。
  - MVT 增 `tileJsonUrl`（可选）与 `sourceLayer`；`styleUrl` 成为 `method:'mvt'` 必需。
  - 所有服务增 `serviceType` 显式值（与 `method` 对齐）与 `engines` 强制：`mvt` 必须 `['ol']`。
  - `validate.ts` 与 `check-layer-definitions.mjs` 同步强校验（必需字段、枚举、URL 模板）。
- 兼容：现有 `wms` / `wmts` 内联对象保持字段名，不推翻现有 preset。

#### P0-2 OL 真 WMTS

- 文件：`ol/tile-source/wmtsSource.ts`（已有真 WMTS 能力）、`xyzSource.ts`、`createOlSource.ts`、`basemapLayerFactory.ts`
- 改动：
  1. 新增 `createWmtsSourceAsync(definition, ctx)`：优先 `wmts.capabilitiesUrl` → `GetCapabilities` → `optionsFromCapabilities`；无 capabilities 时用 `wmts` 元数据构造 `ol/tilegrid/WMTS` + `ol/source/WMTS`。
  2. `method:'wmts'` 不再走 `createXYZSourceFromUrl`；仅当显式声明 `wmts.getTileTemplate` 且带完整 `{TileMatrix}/{TileRow}/{TileCol}` 时允许 XYZ fallback，并在控制台警告「非完整 WMTS」。
  3. TileMatrixSet 的 `ScaleDenominator` / `TopLeftCorner` / `MatrixWidth` / `MatrixHeight` 必须参与 tileGrid；默认仅 `GoogleMapsCompatible` / `EPSG:3857`，其它矩阵集走 P2。
  4. `basemapLayerFactory` 接受异步 source 结果，保留现有 lifecycle 包装与高清瓦片策略。
- 风险：部分现有「WMTS」preset 实际是 GetTile URL 模板，改造后需确认 provider 是否提供 Capabilities；无 Capabilities 的走显式模板 fallback。

#### P0-3 WMS GetFeatureInfo

- 文件：`ol/layer/composables/useLayerControlHandlers.ts`、`common/basemap/wms/arcgisRest.ts`、`common/basemap/remoteServices.ts`、相关 types
- 改动：
  - identify 候选从 `kind === 'arcgis'` 扩展到 `kind === 'wms'`。
  - WMS 分支调用 `TileWMS.getFeatureInfoUrl(coordinate, resolution, projection, { INFO_FORMAT, FEATURE_COUNT, QUERY_LAYERS })`；1.1.1 用 `X/Y`，1.3.0 用 `I/J`，由 OL 按版本处理。
  - `styles` / `version` / `crs` / `transparent` 从定义与 capabilities 透传，不再强制空。
  - 返回文本/JSON/HTML 统一走现有 markdown/HTML 渲染白名单，不新增 XSS 面。
- 验收：1.1.1 与 1.3.0 各一公开 WMS，点击能返回要素信息。

#### P0-4 能力与引擎元数据贯通

- 文件：`common/basemap/catalog/types.ts` / `registry.ts`、`ol/basemap/constants/basemapResolver.ts`、`ol/basemap/composables/useBasemapLayerBootstrap.ts`、`cesium/components/CesiumToolPanel.ts`
- 改动：
  - `BasemapCatalogEntry` 增 `serviceType` / `engines` / `supportsQuery` / `supportsOpacity`。
  - layer config 透传 `serviceType` / `styleUrl` / `engines`，删除靠 `source.get('styleUrl')` 兜底的隐式行为。
  - 用通用 `engines.includes('cesium')` 过滤替代 `tags.includes('vector')` 等 adhoc 判断。
- 验收：目录显示协议徽标；MVT/quadkey/MFF 不出现在 Cesium 可选列表。

### P1 — 完整对齐

1. **WMS 版本/CRS 协商**：从 GetCapabilities 取 `Layer CRS`、`Format`、`Styles`；1.3.0 `crs` 字段落地；保留 1.1.1 `srs` 兼容。
2. **MVT TileJSON 契约**：`resolveVectorTileUrl` 通用解析 TileJSON 的 `tiles[0]` 与 `vector_layers`；`styleUrl` 的 `sources[].url` 与瓦片 URL 对齐；CARTO 版本戳从 TileJSON 取而非硬编码。
3. **MVT 样式增强**：ol-mapbox-style 保真渲染；fallback 编译器补 `symbol` / `text` / sprite / glyph 支持或明确禁用提示。
4. **XYZ 健壮性**：`{s}` / `{a-c}` 子域展开；`maxZoom` / `tilePixelRatio` 贯通 custom/adapter；TMS/Y-up 显式字段；404 overzoom clamp。
5. **Capabilities 安全**：前端加 TTL 缓存（如 WMS 5 min / WMTS 10 min）、响应体上限、单 URL 并发去重、退避；不新增后端路由。

### P2 — 扩展与工程化

1. WMTS 非 3857 矩阵集（EPSG:4326）、RESTful `TileMatrixSetPrefix`、维度（time/dim）参数。
2. Cesium 自定义 WMTS 注册路径；WMTS `GetFeatureInfo`。
3. 统一自定义服务表单：显式 WMS layers/styles/version/CRS、WMTS layer/matrixSet/format/style、XYZ template/yScheme、MVT styleUrl/sourceLayer。
4. 测试与 CI：引入 Vitest（devDependency，需单独确认）或保留脚本化 fixture；把 `check:layer-definitions` / `check:basemap-catalog` 接入 `pre-check.yml`；补 `net_guard` 与 OGC 解析单测。

## 4. 明确不做

- 不在本仓新增后端 `/api/proxy/*`、Capabilities 代理路由、VPN/隧道/Cloudflare Worker 转发能力（§11）。
- 不迁移 `Docs/Architecture/decisions/` 历史决策。
- 不把 OGC 服务 key 迁到运行时 token 池（用户已确认底图 URL 可明文）。

## 5. 依赖与配置影响

- **P0/P1**：使用现有 `ol/source/WMTS`、`ol/tilegrid/WMTS`、`ol/source/TileWMS`、`ol-mapbox-style`；**无需新增运行时依赖**。
- **P2 测试**：若引入 Vitest，属 devDependency 新增，需用户单独确认；也可先用 Node 脚本 fixture 不引入依赖。
- **配置**：拟新增前端 Capabilities TTL/大小上限常量（代码常量即可）；若复用后端 `PROXY_*` 护栏，仅在外仓服务实现，本仓不改配置架构。

## 6. 验证计划

1. 真 WMTS：EOX / NASA GIBS GetCapabilities → tileGrid → GetTile 回归；检查 zoom 0..18 与 4326 矩阵集（P2）。
2. WMS：1.1.1 / 1.3.0 各一服务，验证 GetMap + GetFeatureInfo + styles + transparent。
3. MVT：CARTO（TileJSON + style）+ OpenFreeMap，验证 symbol/text 显示与无样式降级。
4. XYZ：子域展开、`@2x`、maxZoom、TMS 翻转、404 不刷屏。
5. 门禁：负例（缺 `wmts.matrixSet`、缺 `mvt.styleUrl`、`engines` 为空）必须失败。
6. 全量：`vue-tsc`、两个 check 脚本、结构树/配置/跨域、平台红线 §11。

## 7. 风险与回滚

- 真 WMTS 改造可能改变既有 preset 渲染；逐条比对截图/瓦片 URL 后再切。
- GetFeatureInfo 只对声明可查询且提供 `INFO_FORMAT` 的图层启用。
- 后端能力边界不变，Capabilities 安全仍依赖浏览器侧与外部服务；本仓不承接 SSRF 责任。
- 回滚点：保留 `wmts.getTileTemplate` fallback 与旧 XYZ 路径开关，可一键关闭新加载器。

## 8. 批准请求

请选择实施范围：
- **A（推荐）P0 + P1**：先做到真正符合 OGC 的核心链路，风险可控。
- **B 仅 P0**：只修真 WMTS / WMS GetFeatureInfo / 元数据贯通。
- **C 全量 P0 + P1 + P2**：含非 3857、结构化表单、测试/CI 与 devDependency。
- **D 暂不实施**：只保留审计报告。
