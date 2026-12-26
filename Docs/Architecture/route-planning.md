# 路径规划（驾车 / 公交 / 步行 / 骑行）架构说明
> 架构核对：2026-12-26 · V3.7.58（以当前代码为准；历史决策记录 `decisions/` 不改写；文中行号仅作导航，以符号名为准）。


日期：2026-12-26

适用范围：`frontend/src/domains/ol/routing/` 面板模块、其依赖的 `frontend/src/api/locationSearch.ts`、`frontend/src/domains/ol/routing/composables/usePlaceSearch.ts`、`frontend/src/domains/cesium/composables/draw/` 下的路线渲染器，以及后端 `backend/api/amap_direction.py`（高德路径规划代理）。

本文是长期参考文档，说明 WebGIS 中"路径规划"功能的管线划分、服务商调用与降级、结果模型、选点交互、符号化与渲染、请求取消机制，供后续维护、排错与功能扩展时对照。

## 1. 功能定位

侧边工具箱提供**一个**「路线规划」面板，面板内选择交通方式：

- **驾车 / 公交 / 步行 / 骑行**四种方式共用同一套起终点、候选方案、摘要与分腿步骤 UI。
- **数据源用户可选（高德 / 天地图，默认高德）**：面板内提供数据源分段控件，用户选定后严格按所选源请求。高德走**后端代理**（服务端持 key、计配额、密钥池轮换、错误映射），天地图由浏览器直连。
- **手动规划**：改起终点、交通方式、偏好或数据源均**不自动发起路线规划请求**，只在用户点击「开始规划」（或失败后的换源重试按钮）时请求。
- 骑行只有高德提供；天地图选骑行或高德骑行失败均显式报错，不做静默跨源切换。

起终点既可在主地图上点选，也可通过集成的**地名/POI 搜索**输入关键词选择。规划结果以 OpenLayers（或 Cesium）矢量要素绘制到地图，支持点击步骤定位、悬停预览。

**重要边界**：本功能是在线路径服务的**前端编排与可视化层**，不在本地做路网求解。路径质量、可达性、实时路况取决于上游服务商；前端只负责拼参、请求、解析、收敛为统一模型、渲染与交互。

## 2. 文件结构

| 文件 | 职责 |
|------|------|
| `domains/ol/routing/components/RoutePlannerPanel.vue` / `RoutePlannerPanel.ts` | **唯一**面板 + 编排层（Vue 模板 + TS `Instance` 类）：交通方式、数据源、起终点、途经点、避让区、限行号牌、偏好、公交出发时刻、候选方案、摘要、分腿步骤与逐步演示控制条；单条在途请求（序号 + `AbortController` + 20s 超时）；向模型注入展示文案并同步实时输入叠加层 |
| `domains/ol/routing/components/RouteWaypointEditor.vue` / `RouteWaypointEditor.ts` | 驾车途经点编辑器（搜索联想 + 地图点选添加、排序、删除、清空，≤16 个） |
| `domains/ol/routing/components/MapPointPickerCard.vue` / `MapPointPickerCard.ts` | 起终点选点卡片：地图点选按钮 + 关键词搜索下拉 |
| `domains/ol/routing/composables/usePlaceSearch.ts` | 搜索编排：400ms 防抖 + `AbortController` 中断在途请求 + 下拉高亮/键盘选择，调用 `fetchLocationResultsByService` |
| `domains/ol/routing/composables/useRouteStepTour.ts` | 逐步演示状态机（无引擎依赖）：`0.75×/1×/1.5×/2×` 倍速、自适应飞行与停留时长、单调 `tourSeq` 令牌、自动顺序推进/暂停/继续/上下步/停止/销毁 |
| `domains/ol/routing/utils/planCardLabels.ts` | 候选方案卡片标签智能消歧（重复标签结合独有主干道与最优指标，最终保证唯一） |
| `api/locationSearch.ts` | 地名/POI 搜索模块：`fetchLocationResultsByService` 统一入口；声明 WGS-84 坐标契约，透传 `signal` |
| `domains/ol/routing/model/routePlan.ts` | **与引擎无关的统一模型**：`RoutePlan` / `RouteLeg` / `RouteStep` / `RouteStop` / `RouteTrafficSegment` / `RouteOverlaysState` / `RoutePlanRequest` / `RoutePlanResult`，及 `polygonAreaKm2`、`orientRouteCoords`、`snapRouteEndpoints`（不足 2 点返回空数组，零直线兜底） |
| `domains/ol/routing/services/amapDirection.ts` | 高德路径规划：经后端代理（单/双前缀自动回退缓存），支持驾车 11 种多方案偏好及全量扩展参数、公交 `nightflag`/`date`/`time`、步行与骑行 v4；GCJ-02 ↔ WGS-84 互转，零直线兜底 |
| `domains/ol/routing/services/tiandituDirection.ts` | 天地图请求：驾车（`style` 0/1/2 + `mid` 途经点 + `pickTiandituDriveLine` 空 XML 守卫）、步行（`style` 3）、公交（`linetype` 位掩码 1/2/4/8/15）；骑行抛 `TiandituUnsupportedModeError`；零直线兜底 |
| `domains/ol/routing/services/routePlanner.ts` | 规划编排 `planRoutes`：指定 `provider` 时严格只用该源；未指定时高德优先 → 天地图降级并回传 `fallbackReason`；取消不重试；`RoutePlanError`、`isRouteRequestAborted` |
| `domains/ol/routing/utils/driveXmlParser.ts` | 天地图驾车 XML 解析：`parseDriveRouteXml`（含 `<status>` 错误节点与道路名解析） |
| `domains/ol/routing/utils/routePlanFeatures.ts` | `RoutePlan` → OpenLayers 干净业务要素（`buildRoutePlanRenderData`：仅几何 + `routeRole`/`legKind`/`labelText` 等属性，返回 `arrowRotations` 与 `stepGeometries`）与 `fitExtentToCoverage` 视野适配 |
| `domains/common/portrayal/routeDocument.ts` | 路线图层与实时叠加层默认 `StyleDocument` 覆写模板（`createRouteStyleDocument` / `mergeRouteStyleDocumentForPlan`）：预设 `default` + `sourcePolicy: 'replace'` + 互斥规则（含 `route-waypoint` / `route-avoid-polygon` / `route-avoid-draft` / `route-avoid-draft-vertex`）+ `label.field='labelText'` + 方向箭头 `featureOverrides.rotation` |
| `domains/common/portrayal/routeTourIcons.ts` + `assets/icons/route-tour-*.svg` + `assets/icons/route-arrow-*.svg` | 逐步演示 4 枚独立矢量 SVG 交通工具图标（驾车/公交/骑行朝正北 0° 自动转向；步行圆章保持正向不倒置）与 3 枚流线胶囊双人字方向箭头图标（驾车/骑行/步行朝正北 0°） |
| `domains/ol/routing/renderers/useRouteInputOverlay.ts` | OL 实时输入叠加层（起终点/途经点/红斜线避让区/草稿，经 `StyleDocument` 编译并清空旧 `busPickSource` 防重复） |
| `domains/ol/routing/renderers/useRouteStepInteraction.ts` | OL 步骤高亮与逐步演示：临时高亮层 + `interpolateProjectedPolylineWithHeading` + 2° 量化 SVG `Icon` 样式缓存 + `easeInOutSine` RAF 沿线平滑转向 |
| `domains/ol/routing/renderers/useRouteRendering.ts` | 路线绘制落地：把业务要素写入 `busRouteSource`，以 `styleConfig.presentation` 走 `addManagedLayerRecord` 常规矢量分支（共享标注层 `labelLayer` + `applyManagedLayerStyle` + `bindOlPresentation`），重绘复用同一托管记录并保留用户定制 |
| `domains/cesium/composables/draw/cesiumRoutePlan.ts` | Cesium 域内结构类型与纯函数：`buildCesiumRouteEntitySpecs`、`buildCesiumOverlayEntitySpecs`、`interpolateCesiumStepCoord`、`easeInOutSine`、`computeCesiumTourTiming`、`computeCesiumTourProgress` |
| `domains/cesium/composables/draw/useCesiumRouteRendering.ts` | Cesium 渲染器：路线业务实体登记 `route` 档案走 `cesiumPresentationBridge` 编译；实时叠加层经 `applyCesiumEntityPresentation` 编译；逐步演示使用动态 `CallbackPositionProperty` / `CallbackProperty` + `acquireContinuous` + `postRender` 实现 SVG 图标帧同步平滑移动与转向 |
| `backend/api/amap_direction.py` | 高德路径规划代理：`/api/proxy/amap/direction/{driving,transit,walking,riding}`，在 `backend/app.py` 与 `external_proxy.router` **并列挂载**（避免双 `/api/proxy` 前缀 404），含全量参数校验与 `_normalize_amap_v4_payload` |

集成位置：`domains/common/shell/SidePanel.vue` 在 `activeTab === 'route'` 时挂载**单个** `RoutePlannerPanel`，传 `initialMode` 与 5 个地图回调（含 `syncRouteOverlays`）；`domains/ol/components/MapContainer.ts` 通过 `createRouteRenderingFeature`、`createRouteStepInteraction` 与 `createRouteInputOverlay` 装配二维管线；`useHomeLayerAndMapRouting` 缓存最新 `latestRouteOverlays` 并在 2D↔3D 切换或 Cesium 延迟挂载后自动重放。

## 3. 管线总览

两家服务商的返回差异极大，服务层把它们收敛为同一套 `RoutePlan`，OL 与 Cesium 渲染层只认该模型：

```mermaid
flowchart TD
    subgraph INPUT["起终点输入"]
        PICK["地图点选<br/>→ startPointPick"]
        SEARCH["关键词搜索<br/>→ usePlaceSearch / fetchLocationResultsByService"]
    end

    PANEL["RoutePlannerPanel<br/>方式 / 双源全功能参数 / 消歧 / 逐步演示"]
    PLAN["routePlanner.planRoutes"]
    OVERLAY["syncRouteOverlays<br/>起终点 / 途经点 / 避让区 / 草稿"]
    TOUR["useRouteStepTour + routeTourIcons<br/>4 枚彩色 SVG 交通工具图标"]

    subgraph AMAP["高德（默认数据源，后端代理）"]
        A1["/api/proxy/amap/direction/*"] --> A2["amapDirection<br/>全参数 + v4 归一 + GCJ-02→WGS-84"]
    end

    subgraph TDT["天地图（可选数据源，浏览器直连）"]
        T1["drive (mid) / transit (位掩码)"] --> T2["tiandituDirection<br/>XML 守卫 / JSON 解析（零直线兜底）"]
    end

    MODEL["RoutePlan（与引擎无关，零直线兜底）"]
    OLF["OL 业务要素<br/>routePlanFeatures.ts"]
    CES["Cesium 业务实体<br/>cesiumRoutePlan.ts"]
    DOC["默认覆写 StyleDocument<br/>routeDocument.ts（统一符号系统）"]
    OL["OpenLayers：labelLayer +<br/>overlay + RAF SVG 转向动画"]
    CESIUM["Cesium：cesiumPresentationBridge +<br/>overlay + CallbackPositionProperty 动画"]

    PICK --> PANEL
    SEARCH --> PANEL
    PANEL --> OVERLAY
    OVERLAY --> DOC
    PANEL --> PLAN
    PANEL --> TOUR
    TOUR --> OL
    TOUR --> CESIUM
    PLAN --> A1
    PLAN -->|用户选择天地图（或未指定源时降级）| T1
    A2 --> MODEL
    T2 --> MODEL
    MODEL --> DOC
    MODEL --> OLF --> OL
    MODEL --> CES --> CESIUM
    DOC --> OL
    DOC --> CESIUM
```

面板通过 props 接收地图回调（绘制、缩放、预览、清除预览、取点），自身不持有地图实例，做到 UI 编排与地图渲染解耦；`useHomeLayerAndMapRouting` 按当前引擎注入 OL 或 Cesium 的同签名实现。

## 4. 统一模型（routePlan.ts）

- `RouteTravelMode = 'drive' | 'transit' | 'walk' | 'ride'`；`RouteProviderId = 'amap' | 'tianditu'`。
- `RoutePlan`：`mode` / `provider` / `distance` / `duration` / `legs[]` / `steps[]` / `traffic[]` / `start` / `end`，可选 `displayName`（面板按语言注入的图层名）、`tolls` / `cost` / `taxiCost` / `trafficLights`。
- `RouteLeg`：`kind`（`drive` / `walk` / `ride` / `bus` / `subway` / `railway`）、`lineName`、`coords`、`from` / `to` / `stops[]`、`approximate`（无几何、仅示意），可选 `displayLabel`。
- `RouteStep`：跨腿展平的步骤序列，`index` 与渲染层的 `stepIndex` 一一对应，用于点击定位与悬停预览。
- `RouteTrafficSegment`：驾车路况色带（`unknown` / `smooth` / `slow` / `congested` / `severe`）。
- 坐标全程 **WGS-84**（`[lng, lat]`）；`isValidRouteCoord` 做范围校验，`dedupeRouteCoords` / `concatLegCoords` 负责拼接去重。

## 5. 服务商接入

### 5.1 高德（首选）

前端 `amapDirection.ts` 走 `backendAPI`（`silent: true`，透传 `signal`）调用后端代理，**不直连高德**——与既有的高德 POI / 地理编码代理同构，密钥不出服务端。

| 方式 | 后端端点 | 高德上游 | 备注 |
|------|----------|----------|------|
| 驾车 | `/api/proxy/amap/direction/driving` | `/v3/direction/driving` | `strategy` 0..20（面板默认使用 10~20 多方案族全部 11 种偏好），固定 `extensions=all`（拿分段 polyline 与 `tmcs` 路况）；支持 `cartype`（0/1/2）、`ferry`（0/1）、`waypoints`（≤16）、`avoidpolygons`（≤32 区 / 3~16 顶点 / 单区 ≤81 km² 预检）、`province`/`number` 限行号牌与 `roadaggregation` |
| 公交 | `/api/proxy/amap/direction/transit` | `/v3/direction/transit/integrated` | `strategy` 0/1/2/3/5；`city` 必填，缺省时后端用逆地理编码补齐，跨城才带 `cityd`；支持 `nightflag`、`date`（`YYYY-MM-DD`）与 `time`（`HH:MM`） |
| 步行 | `/api/proxy/amap/direction/walking` | `/v3/direction/walking` | — |
| 骑行 | `/api/proxy/amap/direction/riding` | `/v4/direction/bicycling` | v4 顶层字段为 `data`，代理层经 `_normalize_amap_v4_payload` 归一化 `errcode`/`errmsg` 信封 |

后端处理（在 `app.py` 与 `external_proxy.router` **并列挂载**，避免曾因嵌套导致的 `/api/proxy/api/proxy/...` 双前缀 404；前端 `amapDirection.ts` 保留单/双前缀自动回退缓存，旧后端自动回落 `strategy 0..9`）：

1. `_normalize_amap_location`：只接受 `lng,lat`，格式或范围非法直接 **400**，合法则规范到 6 位小数；
2. `_resolve_amap_city_code`：逆地理编码取 `citycode`，解析失败返回 **502**，不猜城市；
3. 四个端点均依赖 `require_api_access_or_guest`，复用 `external_proxy` 的高德 key 池与错误映射，并在代理层预检 `waypoints`、`avoidpolygons`（≤81 km²）、限行号牌及 `date`/`time`。

前端解析要点：

- 公交按 `segments` 生成 walk / bus / subway 腿；地铁判定正则 `/地铁|轨道交通|轻轨|有轨电车|磁悬浮|市域|城际/`；线路名去掉尾部括号段；
- **严格零直线兜底**：高德驾车/步行/骑行无有效折线、公交或铁路段缺少真实几何时一律丢弃或显式报错，绝不用起讫点直线冒充真实线路；
- 高德坐标为 GCJ-02，用 `@common/data-import/crs/coordTransform` 的 `wgs84ToGcj02` / `gcj02ToWgs84` 与内部 WGS-84 互转。

### 5.2 天地图（可选数据源）

`tiandituDirection.ts` 保持浏览器直连：驾车 `drive?type=search`（XML，`style` 0 最快 / 1 最短 / 2 避开高速 / 3 步行，支持原生 `mid` 途经点 ≤16 个）、公交 `transit?type=busplan`（JSON，`linetype` **位掩码**：1 较快捷 / 2 少换乘 / 4 少步行 / 8 不坐地铁 / 15 四种全取；高德 strategy 0/2/3/5 映射到 1/2/4/8）。**无骑行接口**，骑行请求直接抛 `TiandituUnsupportedModeError`。

解析健壮性：`parseTiandituLinePoint` 兼容 `lat,lng` 顺序颠倒（`|首| ≤ 90 且 |次| > 90` 时交换）；`pickTiandituDriveLine` 拦截上游错误码与空 `<result></result>` 假成功；公交主干段缺失 `linePoint` 时丢弃残缺方案（零直线兜底）；`orientRouteCoords` 比较折线首末点到 from/to 的距离和，再用 `snapRouteEndpoints` 在阈值内吸附（不足 2 点直接返回空数组）。

### 5.3 服务商选择策略（routePlanner.ts）

- **显式指定 `request.provider`（面板总是传，默认 `'amap'`）**：严格调用所选服务商，**不自动跨源降级**：
  - `amap`：只请求后端高德代理，成功返回 `{ plans, provider: 'amap', fallbackReason: null }`；失败抛 `RoutePlanError(reason, reason, null)`，面板内联报错并展示「改用天地图重试」按钮（由用户点击后切换数据源重试；骑行不展示该按钮，因为天地图无骑行接口）。
  - `tianditu`：只请求天地图，骑行直接报错；其他方式失败时面板报错并展示「改用高德重试」按钮。
- **未指定 `request.provider`（兼容路径）**：高德优先 → 失败（非取消）回落天地图并回传 `fallbackReason`；骑行不降级。
- 任何情况下用户取消（`AbortError` / `CanceledError`）都直接抛出，**不触发降级或重试**。
- **排错提示**：若高德路径规划返回 HTTP 404，说明当前后端进程（或线上 Space）尚未包含 `backend/api/amap_direction.py`，`amapDirection.ts` 会抛出明确的中文说明而非英文 `Not Found`。本地 docker `webgis-api` 默认 bind mount 主仓库 `D:\Dev\GitHub\WebGIS-Dev\backend`，在分支合并前需在 worktree 启动本地后端（或让容器挂载 worktree backend）才能调通高德新端点。

## 6. 选点交互

`MapPointPickerCard.vue` / `MapPointPickerCard.ts` 是起终点输入卡片，提供两条输入路径：

### 6.1 地图点选

点击"设置起点/终点"按钮进入取点态，`RoutePlannerPanel` 通过 props 调用父级注入的 `startPointPick(type)`（OL 由 `MapContainer` 捕获单击坐标，Cesium 由 `useCesiumRouteRendering.startPointPick` 捕获），返回 `{ lng, lat }`。面板随后调用 `locationToAddress` 做逆地理编码回填地址文本（失败则置空，不阻断主流程）。

### 6.2 关键词搜索

搜索逻辑由 `usePlaceSearch.ts` 统一封装：卡片为起点/终点各创建一个 composable 实例（`startSearch` / `endSearch`），输入框 `@input` 调用 `onInput()`：

1. `clearTimeout` 重置 **400ms 防抖**定时器；
2. 立即 `abortController.abort()` 中断仍在飞行的上一次请求；
3. 延时后 `runSearch()` 新建 `AbortController`。

`runSearch()` 调用 `fetchLocationResultsByService(...)`，将结果填入下拉列表；捕获到 `AbortError` 时静默返回（避免乱序覆盖）。下拉支持 ↑/↓ 键高亮、Enter 选中、`mousedown` 选中，选中后经 `onSelect` 回调写回 `{ lng, lat, address }`。

`locationSearch.ts` 的 `searchWithTianditu` 拼装天地图 `v2/search` 请求：

```
https://api.tianditu.gov.cn/v2/search?postStr=<encoded JSON>&type=query&tk=<token>
postStr: { keyWord, level: 12, mapBound, queryType: 1, start, count }
```

未传 `mapBound` 时回退到中国大约范围 `73.5,18.2,135.0,53.5`。模块头部注释明确**坐标契约**：天地图与 Nominatim 直接返回 WGS-84，高德 POI 的 GCJ-02 会经 `gcj02ToWgs84` 转换，上层始终拿到 WGS-84。

## 7. 面板交互

- **手动规划**：面板内任何输入变化（交通方式、数据源、偏好、起终点交换、地图点选、搜索选点）**都不会发起路线规划请求**。只有点击「开始规划」按钮才调用 `planRoutes`（另：规划失败后用户主动点击「改用 X 重试」会先切换数据源再立即发起一次规划）。
- **参数变更标记**：输入变化时取消在途规划请求、清空旧错误；若面板已有上次结果，则保留结果并显示「条件已变更，点击「开始规划」更新路线」，避免误把旧路线当成新条件的结果。
- **交通方式**：四段切换（驾车 / 公交 / 步行 / 骑行），切换时保留起终点，偏好重置为该方式默认项。
- **数据源**：两段切换（高德 / 天地图），默认高德；头栏徽标显示当前数据源。
- **偏好**：驾车 0 速度优先 / 2 距离优先 / 4 躲避拥堵；公交 0 最快捷 / 2 少换乘 / 3 少步行 / 5 不乘地铁；步行与骑行无偏好。
- **单条在途请求**：请求序号 + `AbortController` + 20s 超时，慢响应不覆盖新结果；规划中按钮禁用。
- **候选方案与消歧**：多方案时默认选中第 1 个，点击切换本地重绘；`planCardLabels.ts` 在出现同名标签（如三条均标「速度最快」）时结合独有主干道与最优耗时/费用/距离/红绿灯指标自动消歧。
- **实时输入叠加层**：起终点、全部途经点、红斜线避让区与避让绘制草稿在 OL/Cesium 双端统一经 `syncRouteOverlays` + `StyleDocument` 渲染；交互选点后先展示坐标并在逆地理返回后自动刷新为地址（`endpointPickSeq` 令牌防范互斥取消误报）。
- **逐步动画演示（2D & 3D）**：`useRouteStepTour.ts` 在「导航步骤」顶部提供播放 / 暂停 / 继续 / 重新演示 / 上一步 / 下一步 / 停止 / 倍速（`0.75×`~`2×`）控制条与进度栏，按路段距离与倍速自适应飞行与停留时长并自动 `scrollIntoView` 跟随；2D OL 使用 `requestAnimationFrame` + `easeInOutSine` 驱动 2° 量化缓存的彩色 SVG `Icon` 沿线转向；3D Cesium 使用原生动态 `CallbackPositionProperty` / `CallbackProperty` + `acquireContinuous` + `scene.postRender` + `easeInOutSine` 驱动彩色 SVG `BillboardGraphics`（不传 `fillColor` 防单色染色，步行徽章保持正向不倒置）帧同步平滑移动并考虑相机航向自动旋转。
- **错误提醒**：无起终点、号牌不完整、缺失真实路线几何失败与绘制失败均经全局 `useMessage().warning()` 提醒用户。
- **摘要**：距离、耗时，以及按方式出现的过路费 / 红绿灯 / 票价 / 打车参考；驾车有路况时显示路况图例。
- **分腿步骤**：按腿分组，点击定位（`zoomToRouteStep`），悬停预览（`previewRouteStep` / `clearRouteStepPreview`）。
- **文案注入**：图层名、起终点徽标、腿标签由面板按当前语言写入模型，渲染层不硬编码中文。

## 8. 路线渲染（纳入统一符号系统）

路线结果图层**不持有独立样式引擎**，完全走仓库统一符号系统（`StyleDocument` + `PresentationService`），因此用户可在 TOC 右键「样式设置」（或 TOC「样式」页签选择该图层）进行与导入矢量图层完全一致的符号/标注编辑与切换（预设切换、单一符号 / 唯一值分类 / 规则渲染器切换、逐规则颜色/线宽/外衬/点形/虚线编辑、标注字段与开关），并可保存到项目快照与带样式导出；Agent 的 `set_layer_style` / `set_layer_label` 同样可直接作用于路线图层。

### 8.1 默认覆写模板（`routeDocument.ts`）

`createRouteStyleDocument` 以预设 `default` 为底，`sourcePolicy: 'replace'`，`symbolOverrides: {}`（避免全局覆盖压过规则），`label: { enabled: true, field: 'labelText' }`，`renderer.type: 'rules'` 共 22 条互斥规则（均带中文 `title` 供规则编辑器展示）：

| 业务 `routeRole` | 默认符号覆写（`StyleDocument`） | 默认标注（取属性 `labelText`） |
|------|------|--------|
| `leg`（`legKind` = drive / ride / walk） | 驾车蓝 7px 白外衬；骑行绿 5px 白外衬；步行灰虚线 4px 白外衬 | 默认关闭（规则 `labelVisibility: 'off'`，可在规则编辑器改开） |
| `leg`（`legKind` = bus / subway / railway） | 公交橙 6px；地铁紫 8px；铁路深灰 `dash-dot` 5px（均带白外衬，由编译器自动生成外衬/派生外衬） | 线中点标注 `labelText`（线路名，面板注入 `displayLabel`） |
| `arrow`（驾车 / 骑行 / 纯步行方案，Point） | 流线胶囊双人字方向箭头 SVG（`route-arrow-{drive,ride,walk}.svg`，`iconUrl` + `iconSize`）；逐要素朝向写 `featureOverrides[id].symbol.rotation`（顺时针自北向度数） | 关闭 |
| `traffic`（驾车路况叠加，Line） | `trafficLevel` 规则：畅通绿 / 缓行黄 / 拥堵红 / 严重拥堵深红 / 未知灰，宽 4px 无外衬 | 关闭 |
| `via`（途经站，Point） | 小圆点（半径 3.5px） | 关闭（防拥挤） |
| `stop`（上/下车站与换乘站，Point） | 白底橙边圆点（同坐标上下车合并为 board / alight / transfer） | 站名（`offsetY: -18`） |
| `start` / `end`（起终点，Point） | 起点绿、终点红圆形（半径 7px + 白边 2px） | `起 名称` / `终 名称`（写入 `labelText`） |

关键约束（均有单测/编译管线保证）：
- **方向箭头清晰且不随视角漂移**：不用 OL `Text` `placement: 'line'` 字符箭头（会被正立规则翻转）或等边三角形，改用 `SymbolSpec.iconUrl` 指向 `route-arrow-{drive,ride,walk}.svg` 流线胶囊双人字箭头 + `featureOverrides.rotation`（不设 `symbolOverrides.fillColor` 防 Cesium 单色染色）。OL `useRouteRendering` 传入 `{ mapSize }` 由 `fitExtent` 估算目标分辨率避免全国缩放下退化为单箭头；Cesium `sampleLegArrowBearings` 对市内/城际路段按对数曲线均匀分布 1–12 个箭头，并在 `cesiumPresentationBridge` 仅对 `route-arrow-*` 包装 `CallbackProperty(() => (Number(viewer.camera?.heading) || 0) + baseRad, false)` 以对齐三维旋转视角（规避 `alignedAxis` GLSL 除零 NaN）。纯步行方案（`plan.mode === 'walk'`）亦绘制灰蓝方向箭头，驾车/公交内的短步行接驳段保持无箭头。
- **不写 `label.placement: 'line'`**：Cesium `linePlacement` 能力为 `unsupported`，若在规则里写 `placement: 'line'`，`updatePresentation` 会因 `CAPABILITY_UNSUPPORTED` 拒绝用户在三维对该图层的任何后续编辑。默认 `'point'` 在 OL（`getCoordinateAt(0.5)`）与 Cesium（线锚点）下都落在线中点，双端一致且用户编辑不被拒。
- **无步骤脏要素污染业务图层**：步骤几何不进路线业务图层，也不再画 `stepEnd` 序号圆标；默认不会误在起点旁压橙色「2」徽标。

### 8.2 OpenLayers

- `buildRoutePlanRenderData(plan, { resolution })` 产出按底到顶顺序排列的业务 `Point` / `LineString`（每条均 `feature.setId(稳定ID)`，不挂 feature Style），写入 `busRouteSource`。
- `useRouteRendering` 以 `type: 'route'`、`sourceType: 'search'`、`metadata: { category: 'route' }` 注册托管记录，并传 `styleConfig: { presentation: doc }`——`addManagedLayerRecord` 因此走**常规矢量分支**：创建共享同一 `VectorSource` 的 `labelLayer`（带 `portrayal-labels` declutter）、执行 `applyManagedLayerStyle`、执行 `bindOlPresentation`（向 `PresentationService` 注册表达端口）。
- 托管图层记录落到 TOC「路线」分组（`useLayerStore` `layerBuckets` 识别 `metadata.category === 'route'`）；`layerTreeBuilder` 对路线分组开放 `actions.style` 与 `actions.label`（保持 `calcGeometry` / `edit` 关闭）。
- 重绘新方案时，读取 `getPresentation(target).document`（最新已提交文档），经 `mergeRouteStyleDocumentForPlan` 只替换 `route-arrow-` 前缀的旋转覆盖，保留用户在 TOC 改过的 `preset` / `renderer` / `symbolOverrides` / `label`，随后调 `applyManagedLayerStyle` 与 `refreshPresentation` 同步。
- 步骤定位 / 悬停（`useRouteStepInteraction`）：从内存 `stepGeometries` 取该步投影坐标，画到独立临时高亮 VectorLayer（`zIndex` 紧贴路线层上方），样式由 `createStyleDocument({ symbolOverrides: { strokeWidth } })` 在 `state: 'selected'` 下 `compileOlGeometry` 编译，并 `fitExtentToCoverage` 缩放到该步范围；默认未选中时临时高亮层为空且隐藏。

### 8.3 Cesium

`useCesiumRouteRendering.ts` 消费同一 `RoutePlan`（结构类型在 `cesiumRoutePlan.ts` 本地声明）：

- 只把 `buildCesiumRouteEntitySpecs` 产出的业务描述转换为 Cesium 业务实体（`polyline` 带 `clampToGround: true` 或 `point`，均附 `new C.PropertyBag(properties)`，不创建任何私有标签/徽标/箭头贴图实体），登记进 `handle.entities` 作为 `getEntitiesById(id)` 数据源。
- `registerDrawing({ id, name, category: 'route' })` 建档后调用 `cesiumLayersStore.setPresentation(id, nextDoc)` 写入种子 `StyleDocument`，由既有 `cesiumPresentationBridge` 在 `sync()` 注册端口并调用 `applyCesiumEntityPresentation` 统一编译线宽/材质/派生外衬/点形/方向箭头广告牌（含相机 `heading` 实时对齐）与派生标注，并交 `layout.setLayer` 做标签避让；透明度由桥接 `applyVectorDataSourceOpacity` 统一合成（`setOpacity` 调 `replayPresentation` 回放当前文档）。
- `route` 已在 `STYLE_SUPPORTED_TYPES` / `OPACITY_SUPPORTED_TYPES` / `VECTOR_TYPES` 与桥接 `supported` 列表内，TOC 右键「样式设置」与「开启/关闭标注」在三维同样可用。
- 步骤选中 / 悬停高亮使用独立临时地面线实体（`activeEntities` / `previewEntities`，不属于 `handle.entities`），颜色取自统一 `StyleDocument` 的 `selected` 状态色，移除图层或重绘时清理。

## 9. Token、配额与请求取消

- **高德**：key 在服务端，前端不接触；四个端点均走 `require_api_access_or_guest`，受调用配额约束，纳入计费端点清单。
- **天地图**：token 由 `SidePanel` 以 `tiandituToken` 下发给面板与选点卡片；仅降级路径使用。
- **请求取消**：
  - 地名搜索：`usePlaceSearch` 每个实例各自持有 `AbortController`，新输入先 `abort()` 旧请求，`AbortError` 静默忽略；
  - 规划请求：面板维护单条在途请求（序号 + `AbortController` + 20s 超时），新请求会取消旧请求；取消**不触发降级**。
- **网络错误兜底**：高德代理的非 2xx 由 `backendAPI` 抛出 `apiError`（`silent: true` 不弹全局提示），由面板展示两家失败原因；天地图失败按原有网络层提示处理。

## 10. 面板位与 URL 状态

- TopBar 菜单项合并为「路线规划」（`open-route`）；`useHomePanels` 提供 `routeInitialMode` 与 `openRoutePlanner(mode?)`。
- URL 面板位：新增 `side.route`（bit 8）；`side.bus`（bit 2）/ `side.drive`（bit 3）标记为 `deprecated`——**解码仍接受**（历史链接还原为 `route` 页签，`side.bus` → 公交、`side.drive` → 驾车），**编码不再写出**。

## 11. 局限与升级方向

**现有局限：**

1. 天地图无骑行接口，骑行在高德不可用时没有兜底，只能显式报错。
2. 铁路段或缺失真实折线的公交段（高德 / 天地图）不伪造直线，仅能给出明确提醒并引导换源或调整起终点。
3. 公交票价、打车参考依赖高德返回，天地图降级结果没有这些字段。
4. 统一符号编译器在 Cesium 对贴地折线的材质、点/方向箭头广告牌与标签锚点由其通用编译实现决定（标签统一为点/线中点锚点文字，不支持 OL 式沿线排字）。
5. 在线依赖：路径质量与可用性完全依赖上游服务，无本地路网兜底；`v2/search` 默认 `mapBound` 为全国范围，未利用当前视图缩小搜索域。

**升级方向：**

1. 搜索 `mapBound` 接入当前地图视图范围，提高地名命中相关性。
2. 缓存最近一次规划结果，弱网下先展示旧结果再刷新。
3. 视需求支持跨步连贯轨迹回放与路线 GPX/GeoJSON 导出。
