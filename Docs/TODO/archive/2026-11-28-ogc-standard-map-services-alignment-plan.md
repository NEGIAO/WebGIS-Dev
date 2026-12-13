# OGC 标准地图服务（WMS / WMTS / MVT / XYZ）对齐方案

> 状态：🔵 **已由 [2026-11-28-ogc-map-services-complete-plan.md](./2026-11-28-ogc-map-services-complete-plan.md) 取代并实施**（V3.7.17 批次归并；本文保留为方案底稿）
>
> 任务等级：**L3**（跨 `common` / `ol` / `cesium` 多模块，推翻既有 WMTS 设计决策，涉及引擎契约与配置边界）
>
> 编制时间：2026-11-28 17:52（GMT+8）
>
> 依据：`Docs/Force_command.md` §1 / §3 / §7 / §11；调查阶段为 L0 只读盘点，本文件是实施前方案，**未改任何业务代码**。

---

## 0. 一句话目标

把当前「能拼 URL 加载部分图层」的状态，升级为**按 OGC 契约解析服务能力、参数与资源**的标准化接入：WMS/WMTS 走 GetCapabilities 驱动，XYZ/TMS 走规范模板与行列序判定，MVT 走 TileJSON + style.json 标准链路；OL 与 Cesium 能力差异显式化、可验证；后端/部署面不触碰 HF 平台红线。

---

## 1. 问题分析（阶段一产出）

### 1.1 核心症状

用户在目录里选择 WMS / WMTS / MVT / XYZ 类底图时，部分图层能显示、部分空白或参数错位；看似「服务已接入」，但同一协议在「预置定义」「用户自定义服务」「OL / Cesium」三条链路上的表现不一致。典型事实：

- 预置 WMTS 定义根本没建 `ol/source/WMTS`，而是当 XYZ 用（`frontend/src/domains/ol/tile-source/xyzSource.ts:198-200`）。
- 预置 WMS 定义只手拼 `LAYERS/STYLES/CRS|SRS`，不拉 GetCapabilities（`xyzSource.ts:206-232`）。
- MVT 服务 URL 只能人工写成 `{z}/{x}/{y}` 模板，TileJSON 里的 `tiles/vector_layers/sprite/glyphs` 未被消费；`ol/source/VectorTile` 会把 `.json` 当瓦片模板请求一次后 MVT 解码失败（本批已在定义层手工绕开，但链路仍缺标准解析）。
- Cesium 侧 WMTS 不读 Capabilities，MVT 显式 `return null`（`basemapProviderFactory.ts:475-479`）。
- `engine: ['ol']` 只是声明字段，运行时未消费；引擎隔离靠三处硬编码。

### 1.2 根本原因

1. **定义层与在线服务层两套实现分叉**：在线服务层已有较完整的 WMS/WMTS Capabilities 解析（`wms/capabilities.ts`、`xyzWmtsCapabilities.ts`、`wmtsSource.ts`），定义层却是同步轻量工厂，无法等待网络 Capabilities。
2. **历史设计决策把「简单可用」固化成「有意偏差」**：`Docs/Architecture/basemap-catalog-redesign.md §8` 明确否决「WMTS 改走标准 WMTS source」，理由是同步工厂无法拉 Capabilities、手写 tileGrid 属猜测。
3. **标准资源描述文件没有被抽象成公共契约**：Capabilities / TileJSON / style.json 的解析散落在 OL 与在线服务代码里，Cesium 无法复用。
4. **后端标准服务网关在本仓被平台红线禁止**：`backend/app.py:8-10,524-525` 明确不得挂 `/proxy/*`、`/tiles/*`；代理能力必须在外部 `tile-proxy` 仓实现，本仓只能做消费侧。

### 1.3 受影响模块

| 模块 | 路径 | 影响 |
|---|---|---|
| 公共定义 | `frontend/src/domains/common/basemap/definitions/`、`catalog/` | WMS/WMTS/MVT 元数据字段与校验 |
| 公共协议解析 | `common/basemap/wms/`、`xyzWmtsCapabilities.ts`、`wmsService.ts` | 需上升为可复用的 OGC 客户端 |
| OL 建源 | `ol/basemap/loaders/createOlSource.ts`、`ol/tile-source/*` | 定义层真标准化入口 |
| OL 图层挂载 | `ol/basemap/composables/useBasemapLayerBootstrap.ts`、`basemapLayerFactory.ts` | `serviceType/styleUrl` 缺失导致隐式兜底 |
| OL 在线服务 | `ol/services/olRemoteServiceAdapter.ts`、`ol/layer/composables/useLayerControlHandlers.ts` | Capabilities 通道统一、TOC 注册 |
| Cesium | `cesium/constants/basemapProviderFactory.ts`、`cesium/services/cesiumRemoteServiceAdapter.ts`、`cesium/composables/layers/*` | WMTS Capabilities / WMS 1.3.0 / 自定义服务识别 |
| 后端/部署 | `backend/app.py`、`config/catalog.py`、`deploy/.env.example` | **红线：不改代理路由**；只清理僵尸配置登记 |

### 1.4 候选方案对比

| 方案 | 做法 | 优点 | 缺点 | 结论 |
|---|---|---|---|---|
| A 保持现状，只补几条 URL | 修个别定义 | 改动最小 | 标准链路仍缺，双引擎继续漂移 | 否决 |
| B 定义层全部改异步预解析 | 启动时批量拉 Capabilities/TileJSON | 一次到位 | 首屏阻塞、失败面大、撞 Capabilities 限流 | 否决 |
| C 公共 OGC 客户端 + 引擎适配器 | `common` 提供协议解析，OL/Cesium 各自异步消费 | 分层正确、双引擎可复用、可测 | 跨模块、工作量大 | **选定** |
| D 后端加 OGC 网关 | 本仓代理 GetCapabilities/GetTile/MVT | 前端统一 | **违反 HF 平台红线 §11.1**，不可实施 | 否决 |

### 1.5 选定方案与理由

选 **C**：把协议解析上升为 `common` 层的纯 TS 客户端，OL/Cesium 仅在各自适配器中消费；异步解析不阻塞首屏，失败时保留现有兜底；后端代理边界不动，符合平台红线。

---

## 2. 现状事实基线（调查证据）

### 2.1 支持矩阵

| 协议 | OL 预置定义 | OL 自定义服务 | Cesium | 本仓后端 |
|---|---|---|---|---|
| WMS | 手拼参数，无 Capabilities / STYLES 枚举 / GetFeatureInfo | Capabilities 解析 + 图层下拉 + XML 1.3.0 CRS（较完整） | 参数式 provider；工厂对 1.3.0 固定 `srs` | 无路由（红线） |
| WMTS | **伪支持**：当 XYZ 建源，`matrixSet/layer/style` 被忽略 | Capabilities + `optionsFromCapabilities` + 每 Identifier 独立源 | 参数式，无 Capabilities / `tileMatrixLabels`；自定义服务不识别 WMTS | 无路由（红线） |
| XYZ | 占位符、纠偏/代理、TMS `{-y}`、非标准适配器齐全 | 检测宽松（任意 `{...}`），无 TileJSON | `UrlTemplateImageryProvider`，TMS 反算/子域部分支持 | 无路由（红线） |
| MVT | styleUrl + `ol-mapbox-style` 完整；无 TileJSON 解析、无请求生命周期 | 识别 `.pbf/.mvt`，注册 source-layer | 显式拒绝，栅格降级 | 无路由（红线） |

### 2.2 必须翻转的历史结论

| 历史结论 | 出处 | 本次处理 |
|---|---|---|
| 「WMTS 改走标准 WMTS source」方案 C 被否决 | `Docs/Architecture/basemap-catalog-redesign.md §8`；`Docs/LLM_record/26-11/2026-11-27/2026-11-27-basemap-definition-refactor.md` | 本方案**重新提出** C，理由是异步解析 + 公共客户端已可行；需在实施日志中显式记录「推翻原否决」，不得静默替换 |
| WMTS 只支持 3857/GoogleMapsCompatible，4326-only 明确排除 | `Docs/LLM_record/26-11/2026-11-18/2026-11-18-wmts-protocol-and-toc-v3.7.5.md` | 补齐 `GeographicTilingScheme` / `tileMatrixLabels` 后在 UI 标明支持范围；无法支持者继续显式排除 |
| Cesium MVT 不支持 | `basemapProviderFactory.ts:475-479` 等 | ⚠️ 未验证：Cesium 1.146 官方是否内置 MVT provider；先查官方 API，若无则固化为产品决策并完善 UI 禁用 |

### 2.3 目标架构（Mermaid）

```mermaid
flowchart TB
    DEF["common/basemap/definitions/*<br/>WMS/WMTS/XYZ/MVT 元数据"] --> VAL["validate.ts<br/>字段与不变量校验"]
    VAL --> CAT["catalog/registry<br/>预设与目录 UI"]

    DEF --> RESOLVE["resolveTileUrl<br/>占位符 + 纠偏 + 静态代理声明"]
    RESOLVE --> OGC["common/basemap/ogc/*（新增）<br/>Capabilities / TileJSON / 参数归一"]

    OGC --> OLADAPT["ol 适配器<br/>createOlSource + olRemoteServiceAdapter"]
    OGC --> CEADAPT["cesium 适配器<br/>basemapProviderFactory + cesiumRemoteServiceAdapter"]

    OLADAPT --> OLLAYER["OL 图层 + layer-tree/TOC"]
    CEADAPT --> CELAYER["Cesium ImageryLayer + loadedDataSources"]

    EXT["外部 tile-proxy（另一仓）<br/>纠偏 / 二进制瓦片 / 服务发现兜底"] -. 仅消费 .-> OGC
    BACK["本仓 backend/app.py<br/>红线：禁止 /proxy/* /tiles/*"] -. 不接入 .-> OGC

    style EXT stroke-dasharray: 5 5
    style BACK stroke-dasharray: 5 5
```

---

## 3. 实施工作包（待批准后才施工）

### WP1 公共 OGC 客户端（新增 `.ts`）

- 新增 `frontend/src/domains/common/basemap/ogc/`：`capabilitiesClient.ts`、`tileJsonClient.ts`、`serviceParams.ts`、`types.ts`。
- 能力：
  - WMS `GetCapabilities`：版本协商（1.3.0 / 1.1.1）、`CRS/SRS` 与轴序、Layer 树、`STYLES` 枚举、GetMap/GetFeatureInfo 端点。
  - WMTS `GetCapabilities`：逐 Identifier 的 `TileMatrixSetLink`、`Format`、`Style`、`ResourceURL/GetTile KVP`、投影判定（3857/4326）。
  - TileJSON：`tiles` 模板、`vector_layers`、`minzoom/maxzoom`、`sprite/glyphs`。
  - 参数归一：KVP 大小写、token/key 保留、协议升级、`{-y}` / `{TILEMATRIX}` 模板语义。
- 约束：纯 TS、零 `ol`/`cesium` import、超时与取消信号、失败返回结构化结果而非静默吞掉。

### WP2 OL 定义层真标准化

- `createOlSource.ts`：WMTS 分支由「XYZ 模拟」改为异步 `new WMTS({...optionsFromCapabilities})`；同步返回占位源，异步替换时复用 `applyBasemapSourceToLayer()` 单点收口。
- `createLayerConfigs`（`basemapResolver.ts`）：补齐 `serviceType`、`styleUrl`、`wms/wmts` 元数据透传，消除 `useBasemapLayerBootstrap.ts:66,72` 的隐式依赖。
- WMS：`crs` 字段与 `STYLES` 枚举；去掉 `serverType:'geoserver'` 硬编码（`wmsSource.ts:58`）；GetFeatureInfo 候选纳入 WMS。
- MVT：TileJSON 解析 + `styleUrl` fetch 超时/外部代理兜底；MVT 源接入请求生命周期（AbortController/超时）。
- XYZ：收紧 `looksLikeXYZTemplate`（`urlUtils.ts:50-55`），`{-z}/{-x}` 语义转换，统一模板判定入口。

### WP3 Cesium 对齐

- WMTS：`WebMapTileServiceImageryProvider` 前先解析 Capabilities，传 `tileMatrixLabels` 与正确 `tilingScheme`；⚠️ 需按 Cesium 1.146 官方 API/cesium-skills 验证参数。
- WMS：工厂路径按版本动态 `crs/srs`，4326 使用 `GeographicTilingScheme`，与另两处 Cesium 路径及 OL 对齐。
- 自定义服务：Cesium 入口识别 WMTS / MVT（MVT 若官方不可行则显式禁用并提示，不静默跳过）。
- `engines` 字段：在目录投影或 UI 守卫中真正消费，替代三处硬编码。

### WP4 双引擎注册与 TOC 契约

- 新增/替换的 provider 与 source 必须先入 `loadedDataSources` / `layer-tree`；Cesium 记录 `sourceUrl`，OL 记录 serviceType 与子层。
- 保持既有 `l=1-based` 编号、`l=2=custom`、`default_basemap_index=0-based`、预设锚点与 `order` 连续 1..N **不变**。

### WP5 配置、文档与验证

- **不新增本仓后端代理路由**（红线 §11.1）；僵尸 `PROXY_*` 登记只在方案中记录，本批不清理（避免越权扩大范围）。
- 文件增删同步 `Docs/Guide/project-structure.md`；实施完成后按 L3 写日志、CHANGELOG、README 三处版本号。
- 门禁：`npm run typecheck`、`check-layer-definitions.mjs`、`check-basemap-catalog.mjs`、`CheckStructureTree.py`、`CheckConfigRegistry.py`、平台红线自查。

---

## 4. 关键交互（Mermaid）

### 4.1 WMTS Capabilities 到双引擎注册

```mermaid
sequenceDiagram
    participant U as 用户/定义
    participant P as common OGC 客户端
    participant X as 外部 tile-proxy（仅兜底）
    participant O as ol 适配器
    participant C as cesium 适配器
    participant T as TOC / loadedDataSources

    U->>P: Capabilities URL / wmts 元数据
    P->>P: 版本协商 + 命名空间安全解析
    P->>X: 直连失败时按既有契约代理重试
    P-->>O: layer/style/matrixSet/format/projection
    P-->>C: 同上 + tileMatrixLabels
    O->>T: 每 Identifier 独立 Source + layer-tree 注册
    C->>T: 每 Identifier 独立 ImageryLayer + loadedDataSources
    Note over O,C: 4326-only 使用 GeographicTilingScheme；不支持者显式排除
```

### 4.2 MVT TileJSON / style.json 解析

```mermaid
flowchart LR
    A["定义 styleUrl / 用户输入 .pbf/.mvt"] --> B{"是 TileJSON 地址?"}
    B -- 是 --> C["解析 tiles / vector_layers / sprite / glyphs"]
    B -- 否 --> D["解析 style.json sources[].url"]
    D --> C
    C --> E["OL VectorTileSource（直连模板）<br/>+ applyStyle({updateSource:false})"]
    C -. "Cesium 官方可行?" .-> F{"⚠️ 未验证"}
    F -- 否 --> G["显式禁用 + UI 提示，栅格降级"]
    E --> H["source-layer 子层入 TOC"]
```

### 4.3 代理边界（红线）

```mermaid
flowchart TD
    R["OGC 请求需要代理/纠偏"] --> S{"本仓 backend?"}
    S -- 是 --> X["❌ 禁止：/proxy/* /tiles/*（HF §11.1）"]
    S -- 否 --> V["✅ 外部 tile-proxy（另一仓）<br/>本仓仅按既有契约消费"]
```

---

## 5. 验收标准（DoD，实施后逐项核对）

- [ ] WMS：定义层与自定义层均能读 Capabilities，`CRS/SRS` 按版本正确，STYLES 可选择，GetFeatureInfo 可用或明确标注不支持。
- [ ] WMTS：定义层不再走 XYZ 模拟；逐 Identifier 独立源；3857/4326 矩阵集判定正确；历史否决结论在日志中被显式推翻。
- [ ] XYZ：模板判定收紧，TMS `{-y}` 与 WMTS KVP 模板归一；不误判普通 URL。
- [ ] MVT：TileJSON 自动解析；styleUrl 超时/兜底；Cesium 结论有官方依据或明确禁用。
- [ ] 双引擎新增服务均先入 TOC / `loadedDataSources`；`engines` 真正生效。
- [ ] `l` 编号、预设锚点、`order` 连续性、默认底图不变。
- [ ] typecheck + 三个底图门禁 + 两个项目门禁 + 平台红线自查全绿。
- [ ] L3 日志、CHANGELOG、README 三处版本号、结构树同步完成。

---

## 6. 遗留与风险（实施前已知）

1. ⚠️ Cesium 1.146 MVT 官方支持未验证；skill 中仅有第三方 `CesiumVectorTile.js` 示例，不能直接当官方 API 使用（`Force_command.md §9/§11`）。
2. 4326-only WMTS 的 `tileMatrixLabels` / `GeographicTilingScheme` 组合需实机验证，文档中现有排除逻辑不能直接删除。
3. `PROXY_*` 大量配置键在后端零消费者；本方案不清理，需另立任务，避免越权。
4. Capabilities / TileJSON 拉取会新增外部请求；必须有超时、缓存与失败降级，禁止阻塞首屏。
5. 外部 `tile-proxy` 实现不在本仓，代理兜底链路无法本地核验，验证结论必须区分「本仓已执行」与「用户实机验证」。

---

## 7. 批准检查点

> 本文件仅到方案为止。**用户明确回复“批准实施”后**，才允许进入 WP1–WP5；实施完成后按 L3 补齐版本号、日志、CHANGELOG、结构树与门禁。
>
> 若用户选择缩小范围（例如只做 OL 不做 Cesium），须在本文件状态行改为「🔵 实施中」并记录范围裁剪理由，不得默认全量施工。
