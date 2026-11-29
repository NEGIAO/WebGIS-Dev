# 2026-11-28 OGC 标准地图服务支持审计（L3 方案阶段）

- **日期与时间**：2026-11-28 17:51 – 18:05（CST）
- **任务等级**：L3（跨模块加载链 + 服务类型契约 + 可能新增测试/CI；实施前须用户批准）
- **本次版本**：审计阶段不 bump；若批准，目标版本 V3.7.26
- **任务来源**：用户要求详细调查 WMS / WMTS / MVT / XYZ 标准地图服务支持情况，按 OGC 标准补齐不足，真正实现这些服务。
- **规范裁决**：Force_command §0/§1 —— L3 必须先提交方案并取得明确批准；§11 禁止在本仓新增后端 `/proxy/*` 或 VPN/隧道能力，Capabilities 代理只能保持浏览器侧或外部已批准服务。

## 问题分析（阶段一结论，先于修改落盘）

### 现行支持矩阵

| 协议 | 定义层 | OL 2D | Cesium 3D | 标准符合度 |
|---|---|---|---|---|
| XYZ | `method:'xyz'`，`url` + 占位符 + 纠偏/代理声明 | 完整：XYZ + lifecycle + 非标准适配器 + HD/@2x | 完整：UrlTemplateImageryProvider，支持 `{s}`/zyx/tms | owl: 事实标准；`{s}` 仅天地图钉 t0，其他子域未展开；maxZoom 在 custom/adapter 路径丢失 |
| WMS | `wms:{layers,version,srs,format,styles,transparent}` | TileWMS；自定义 URL 能解析 GetCapabilities | preset/custom WMS 由 WebMapServiceImageryProvider 支持 | 缺 GetFeatureInfo；version 静态；1.3.0 CRS 分支读不存在的 `crs`；styles 被强制空；无 ImageWMS |
| WMTS | `wmts:{layer,style,matrixSet,format,version}` | **preset 假 WMTS**：直接 XYZ，丢弃 matrixSet/tileGrid；自定义 URL 才是真 WMTS | preset 走 WebMapTileServiceImageryProvider；custom 无 Cesium 注册 | P0 不符合 OGC WMTS 1.0.0：TileMatrixSet 未参与 tileGrid/CRS 校验 |
| MVT | `method:'mvt'` + `styleUrl` + `engines:['ol']` | VectorTileSource + MVT + ol-mapbox-style + 轻量样式降级 | 不支持（ad-hoc guard 跳过） | TileJSON 未解析；style 的 sources 与瓦片 URL 手工同步；fallback 丢 symbol/sprite/glyph |

### 关键代码证据

- `frontend/src/domains/common/basemap/definitions/types.ts:61-91` —— WMS/WMTS/MVT 字段与 `engines` 仅声明性。
- `frontend/src/domains/ol/tile-source/xyzSource.ts:194-204` —— `wmts` 走 `createXYZSourceFromUrl`，matrixSet/layer/style/format/version 全丢弃。
- `frontend/src/domains/ol/tile-source/wmsSource.ts:137-172` —— 自定义 WMTS 才是 `ol/source/WMTS` + `optionsFromCapabilities`。
- `frontend/src/domains/ol/layer/composables/useLayerControlHandlers.ts:138-152` —— identify 只调 ArcGIS Query，无 WMS `GetFeatureInfo`。
- `frontend/src/domains/cesium/constants/basemapProviderFactory.ts:475-479,656-659` —— MVT 显式跳过；`engines` 无通用消费者。
- `frontend/src/domains/common/basemap/catalog/types.ts:97-122` —— 目录条目无 serviceType / engines / capabilities。
- `frontend/src/domains/ol/basemap/constants/basemapResolver.ts:99-108` —— layer config 未透传 serviceType/styleUrl，bootstrap 分支靠 source 元数据兜底。
- `frontend/src/domains/common/basemap/capabilitiesProxy.ts:17-44` —— 只是 URL builder 注册表，不是后端网络层；SSRF 护栏 `backend/core/net_guard.py` 未接入 capabilities。
- `frontend/scripts/check-layer-definitions.mjs:105-112` —— 只校验 wms.layers 与 wmts.layer/matrixSet，缺版本/CRS/format/styleUrl/engines 交叉约束。
- `backend/app.py:8-9,524-525` + `backend/scripts/check_app_import.py:119-136` —— 本仓禁止 `/proxy/*` 或通用转发路由，不能在这里新增后端 Capabilities 代理。

### OGC 对照基线

1. **WMS 1.3.0（OGC 06-042r7）**：强制 `GetCapabilities`；`GetMap` 必需 `VERSION/SERVICE/REQUEST/LAYERS/STYLES/CRS/BBOX/WIDTH/HEIGHT/FORMAT`；`GetFeatureInfo` 为可选查询操作，需 `QUERY_LAYERS/INFO_FORMAT/I/J`（1.3.0）或 `X/Y`（1.1.1）。1.3.0 用 `CRS` 且 BBOX 轴序依 CRS 定义（EPSG:4326 为 lat,lon）。
2. **WMTS 1.0.0（OGC 07-057r7）**：`GetCapabilities` / `GetTile` 必需，`GetFeatureInfo` 可选；核心是 TileMatrixSet（TileMatrix/TileRow/TileCol/ScaleDenominator/TopLeftCorner/MatrixWidth/Height）；编码支持 KVP 与 RESTful。当前 preset 把 WMTS 当 XYZ，是根本性不符。
3. **OGC API – Tiles**：Tileset / TileMatrixSet / Tile 资源；MVT 客户端应由 TileJSON/Tileset 元数据解析 tile URL 与 vector_layers，而不是手写 URL 与样式分离。当前 CARTO 的临时方案即手工同步风险。
4. **XYZ**：非 OGC 标准，但事实标准要求 `{z}/{x}/{y}` 模板、子域展开、`@2x`/PixelRatio、maxZoom/overzoom 与 TMS/Y-up 明确化。当前子域/最大缩放处理不完整。

### 根本障碍

- **架构性**：定义层把 WMS/WMTS 当 metadata，但 OL 加载器把它们压回 XYZ，导致标准语义丢失。
- **契约性**：`engines` / `serviceType` / `styleUrl` / capabilities 元数据没有贯通到目录与 layer config。
- **合规性**：本仓不能新增后端代理；Capabilities 探测必须继续浏览器侧或外部服务，安全护栏需在前端补 TTL/大小/限流。

## 修改内容（拟议，未实施）

见方案文档 `Docs/TODO/2026-11-28-ogc-map-services-complete-plan.md`。本阶段只产出分析与方案。

## 修改原因

用户明确要求「真正实现这些标准地图服务」；现有 WMTS 假实现与 WMS 无查询是功能性缺口，不是文档问题，须按 L3 流程整改。

## 影响范围（预计）

`common/basemap/definitions/{types,validate,index,resolveTileUrl}.ts`、`ol/basemap/loaders/createOlSource.ts`、`ol/tile-source/{xyzSource,wmsSource,wmtsSource}.ts`、`ol/basemap/constants/basemapResolver.ts`、`ol/basemap/composables/basemapLayerFactory.ts`、`ol/layer/composables/useLayerControlHandlers.ts`、`cesium/constants/basemapProviderFactory.ts`、`cesium/composables/layers/useCesiumLayers.ts`、`common/basemap/catalog/*`、`common/basemap/capabilitiesProxy.ts`、`frontend/scripts/check-layer-definitions.mjs`、CI 与测试目录。

## 解决方案

```mermaid
flowchart LR
    DEF["定义层<br/>method + ogc metadata"] --> VAL["validate + gate<br/>OGC 必需字段"]
    VAL --> OLW["OL：真 WMTS / TileWMS / MVT / XYZ"]
    VAL --> CEW["Cesium：WMTS/WMS/XYZ<br/>MVT 显式不支持"]
    CAP["浏览器 Capabilities<br/>TTL + 大小 + 限流"] --> OLW
    CAP --> CEW
    CAT["目录 serviceType/engines<br/>能力徽标"] --> UI["统一自定义服务表单"]
```

## 性能指标

未实测（标准服务实现与门禁修复，不涉及性能调优）。

## 测试方案

### Agent 已执行（审计阶段）

- 四组只读审计：OL 加载链、Cesium 与目录、后端/门禁/测试、OGC 规范对照。
- 未改文件；未执行 git 写操作。

### Agent 已执行（用户批准 C 全量后）

- 定义层 OGC 元数据与双重校验（types/validate/check-layer-definitions）。
- OL 真 WMTS（3857/4326 + 显式 tileMatrixSet）、WMS GetFeatureInfo（1.1.1/1.3.0 轴序）、MVT TileJSON 解析、XYZ 子域/maxZoom、Capabilities TTL/大小上限。
- 目录/Cesium `serviceType`/`engines` 贯通、结构化服务表单、Cesium 自定义 WMTS KVP Provider。
- 新增 Vitest 3 项 WMS GetFeatureInfo URL 契约测试；接入 `pre-check.yml`。
- `vue-tsc` 0 错误；`check:layer-definitions` OK（235，order 1..235）；`check:basemap-catalog` OK（214 presets）；`npm test` 3/3；结构树 770/770、配置登记、跨域依赖全绿；后端 69 passed。
- `check_app_import.py` 在 backend venv 下 import app 通过但路由断言失败（23 条，缺 `/api/auth/login`），属既有环境问题，与本次前端/OGC 改动无关。

### 待用户实机验证

1. 真 WMTS：公开 OGC WMTS（如 NASA GIBS）图层可见、缩放/矩阵集正确。
2. WMS GetFeatureInfo：1.1.1 与 1.3.0 各一服务，点击返回要素属性。
3. MVT：CARTO/OpenFreeMap 样式与瓦片一致；TileJSON 自动解析生效。
4. XYZ：`{s}` 子域展开、`@2x`、maxZoom、TMS/Y-up 与 404 不刷屏。
5. 自定义服务表单显式参数覆盖自动探测。

## 变更文件清单

- `common/basemap/definitions/{types,validate}.ts`、`scripts/check-layer-definitions.mjs`——OGC 元数据契约与校验
- `ol/tile-source/{wmtsSource,xyzSource,urlUtils}.ts`、`ol/basemap/loaders/createOlSource.ts`——真 WMTS / MVT TileJSON / XYZ 子域与 maxZoom
- `common/basemap/wms/{getFeatureInfo.ts,capabilities.ts,types.ts,transport.ts}`、`wmsService.ts`、`remoteServices.ts`——GetFeatureInfo、版本/CRS 协商、Capabilities TTL/大小
- `ol/layer/composables/{useLayerControlHandlers,useLayerCustomWmsAndSearch}.ts`、`ol/layer/components/LayerControlPanel.{ts,vue}`——结构化服务表单、点查候选、目录徽标
- `cesium/services/cesiumRemoteServiceAdapter.ts`、`cesium/components/CesiumToolPanel.ts`——WMTS KVP Provider 与 engines 通用过滤
- `frontend/package.json`、`tests/ogc/getFeatureInfo.test.ts`、`.github/workflows/pre-check.yml`——Vitest 与 CI
- `README.md`、`Docs/Guide/{CHANGELOG,frontend-structure,project-structure}.md`、`Docs/Architecture/basemap-source-system.md`、`Docs/TODO/2026-11-28-ogc-map-services-complete-plan.md`、本日志

## 遗留与风险

1. Capabilities 代理仍为浏览器侧 + 外部服务；本仓未新增后端 `/proxy/*`（§11）。
2. 真 WMTS 改造可能改变既有 preset 渲染行为，需实机回归。
3. 非 3857 矩阵集按显式 `tileMatrixSet` 或 4326 标准网格支持；未知矩阵集退化为 3857 近似并告警。
4. `check_app_import.py` 路由断言失败属既有环境问题，需另行排查。
