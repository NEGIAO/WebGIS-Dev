# 路线规划全量 API 能力打通：途经点、高德避让区域/限行号牌/出发时间、全多方案策略族

> **日期与时间**：2026-12-26（17:55+08:00）
> **状态**：已完成（接手补齐候选方案重复标签消歧、4 处边界缺陷、结构树登记与单测；8/8 门禁 + 后端 `test_amap_direction_proxy.py` 31/31 + 前端 typecheck / eslint / routing vitest 8 文件 60 用例 / build 全绿；全量 vitest 187/188 文件、1287/1288 通过且唯一失败用例已修复重跑通过；`test_quota_status_and_boundaries.py` 2 项为本地 DB 配额差异，包体积门禁为既有漂移 + 约 0.04 kB，均未改基线；严格保留既有暂存区，未 git add / commit / push）
> **关联范围**：`backend/api/amap_direction.py`、`backend/tests/test_amap_direction_proxy.py`、`frontend/src/domains/ol/routing/{model/routePlan.ts, services/{amapDirection,tiandituDirection}.ts, utils/routePlanFeatures.ts, composables/../..（OL pick）, components/{RoutePlannerPanel.{ts,vue}, RouteWaypointEditor.{ts,vue}}} `、Cesium `cesiumRoutePlan.ts`、OL `useMapInteractionPickers.ts`、`frontend/src/locales/{zh-CN,en-US}/misc.ts`、`frontend/tests/routing/*`、`Docs/Guide/frontend-structure.md`、`Docs/Guide/backend-structure.md`

---

## 1. 用户诉求与验收标准

用户明确要求：**「API 支持什么，本系统就支持什么」，当前瓶颈是前后端没有打通所有功能，不要让系统阻碍两家 API 发挥能力；直接改代码，不用外部算力拼接模拟。**

验收标准：
1. **途经点打通**：天地图驾车 `mid`、高德驾车 `waypoints`（≤16 个）在前端面板可增删、地图选点、地名搜索、调整顺序，端到端透传到上游；返回路线穿过全部途经点并在地图上标出途经点位置。两家 API 原生不支持途经点的方式（步行 / 公交 / 骑行）不伪造分段拼接，面板只在支持的方式（驾车）开放途经点编辑。
2. **高德驾车能力全量打通**：官方 `strategy` **10~20 多方案策略族 11 个值全部可选**（此前只暴露 5 个）；`cartype`/`ferry`（已有）+ 新增**限行号牌 `province`+`number`**、**避让区域 `avoidpolygons`**（≤32 区 × ≤16 顶点、单区 ≤81 km²）。
3. **高德公交能力全量打通**：`strategy` 0/1/2/3/5 与 `nightflag`（已有）+ 新增**出发日期 `date` / 出发时间 `time`**（不设置时不携带该参数，严格遵守官方约定）；`city`/`cityd` 后端已自动补齐保留。
4. **天地图能力不浪费**：驾车 `style` 0/1/2（+`mid`）与公交 `linetype` 位掩码 1/2/4/8/15（上一批已完成）全部可用。
5. 不改手动规划原则、不自动跨源静默降级；i18n 中英文齐全；不用原生 `<select>`；触屏控件 ≥40px；新增 `.vue`/`.ts` 范式与结构树登记合规；不改版本号、不 commit / 不 push。

---

## 2. 官方能力边界与实测取证（防止臆造「伪支持」）

### 2.1 两家接口官方支持矩阵（developer.amap.com / lbs.tianditu.gov.cn 现行文档 + 实测）

| 能力 | 高德参数与范围 | 天地图参数与范围 | 本次处理 |
|---|---|---|---|
| 途经点 | 仅**驾车** `waypoints`（≤16 坐标点，`lng,lat;...`）；步行 v3 / 公交 v3 / 骑行 v4 参数表均无途经点 | 驾车 `mid`（`lng,lat;...`）；公交仅 `startPosition/endPosition/lineType` | **驾车双源均支持**（前端统一 WGS-84 数组，服务层各自转 GCJ-02 或原样发 WGS-84） |
| 驾车策略 | 0~9 单条、10~20 多方案（官方强烈建议 10~20；11 返回时间/距离/拥堵三条，官方建议用 10 代替但接口合法可用） | `style` 0 最快 / 1 最短 / 2 避开高速 / 3 步行 | 高德偏好扩到 **10~20 全 11 个策略**；天地图 0/1/2 不变（3 即步行方式） |
| 避让区域 | 仅驾车 `avoidpolygons`：≤32 区，每区 3~16 顶点（四边形~十六边形），**单区面积 >81 km² 上游静默失效**；多区 `|` 分隔 | 不支持 | 高德驾车专属 UI + 前后端双重校验（顶点数、坐标范围、面积上限，超面积直接报错不静默失效） |
| 限行号牌 | 仅驾车 `province`（汉字省简称如「京」）+ `number`（去省份与标点的字母数字，大写，6~7 位） | 不支持 | 高德驾车专属 UI，成对校验与清洗，后端透传 |
| 车辆类型 / 轮渡 | 仅驾车 `cartype` 0/1/2、`ferry` 0/1 | 不支持 | 已通（保持） |
| 出发日期/时间 | 仅公交 `date`（`YYYY-MM-DD`）、`time`（`HH:MM`）——**无需设置时禁止携带** | 不支持 | 高德公交专属 UI（可清空），非空才传；后端真实日期与 `HH:MM` 校验 |
| 夜班车 / 公交策略 | 公交 `nightflag` 0/1、`strategy` 0/1/2/3/5 | 公交 `linetype` 位掩码 1/2/4/8/15 | 均已通（保持） |
| 道路聚合 `roadaggregation` | 驾车可选 `true/false`（额外返回 `roads` 聚合，不影响 `steps`） | 无 | 后端与前端请求模型支持透传（默认不传，UI 不强行加噪音开关） |
| 响应裁剪 `nosteps` | `1` 时上游返回空 `steps` | 无 | **有意不设开关**：面板依赖 `steps` 渲染分腿步骤与点击定位，清空会破坏核心交互（保护业务完整性，非规划能力阉割） |
| `origin_id` / `destination_id` | 步行等支持的**高德自家 POI ID**（提升 POI 起终点匹配精度） | 无 | 不接入：本系统联想搜索走天地图，拿到的 `id` 是天地图 ID，塞给高德会串号导致规划异常（坐标已 6 位小数精度） |

### 2.2 天地图 `mid` 实测（2026-12-26 线上 tk）

- 请求：开封 `114.307,34.797` → 郑州 `113.625,34.746`，`mid='113.980000,34.770000;113.800000,34.760000'`，`style=0`。
- 实测返回：顶层仍是单个 `<simple>`（含 **4** 个 `<item>`，跨途经点合并为连续分段）、`<distance>` **72.9 km**（全程总公里数）、`<duration>` **4853 s**（全程总秒数）、`<routelatlon>` 445 点且与途经点 1 的最短距离 **0.0**（精确穿过途经点）。
- 结论：**现有 `tiandituDirection.ts` 的驾车解析（`parseDriveRouteXml` + `pickTiandituDriveLine` + `leg.distance/duration`）天然兼容 `mid`，无需改解析器，只需把 `mid` 放进 `postObj`**；途经点标记通过请求里的 `waypoints` 写入 `leg.waypoints` 供地图渲染。

### 2.3 地图点选标记隔离（避免途经点覆盖起点标记）

- OL `useMapInteractionPickers.ts` 当前把 `type` 硬编码归一为 `type === 'end' ? 'end' : 'start'`，导致用 `startBusPointPick('waypoint')` 会覆盖地图上 `busPickType === 'start'` 的起点标记。
- 改为 `type === 'end' ? 'end' : type === 'start' || !type ? 'start' : String(type)`（对 `'start'`/`'end'` 行为 100% 不变；传 `'waypoint-0'`、`'avoid-area'` 时地图上的临时选点标记互不覆盖也不覆盖起终点）。`HomeView`/`SidePanel` 链路类型本就为 `string`/`any`，无需改动 `HomeView`/`SidePanel`。

---

## 3. 选定方案与模块拆分

1. **模型 `routePlan.ts`**：
   - `RoutePreferenceId` 与 `ROUTE_PREFERENCES.drive.amap` 增加 `threeRoutes`(11)、`avoidCongestionNoHighway`(15)、`avoidTollNoHighway`(16)、`avoidCongestionToll`(17)、`avoidCongestionTollNoHighway`(18)、`avoidCongestionHighwayFirst`(20)。
   - 新增 `WaypointItem { coord: RouteCoord; address: string }`（面板编辑器用）。
   - `RouteLeg` 增可选 `waypoints?: RouteStop[]`；`RoutePlanRequest` 增 `waypoints?: RouteCoord[]`（WGS-84）、`avoidPolygons?: RouteCoord[][]`（WGS-84，结构化数组，序列化与坐标转换归服务层）、`province?: string`、`number?: string`、`date?: string`、`time?: string`、`roadaggregation?: boolean`。
2. **后端 `amap_direction.py`**：
   - `driving` 增 `waypoints`（`;` 分隔，1~16 点，逐点 `_normalize_amap_location`）、`avoidpolygons`（`|` 分区 1~32、每区 3~16 顶点，局部等距投影 Shoelace 算面积，>81 km² 抛 400，归一化 6 位小数）、`province`/`number`（同时非空才生效，只填一项抛 400；清洗空格/`·`/`-` 与省字前缀，大写后正则 `^[A-Z0-9]{5,8}$`）、`roadaggregation`（可选布尔）。
   - `transit` 增 `date`（`strptime` 真实日期验证并格式化为 `%Y-%m-%d`）、`time`（`HH:MM` 验证并零填充）。
   - 所有字符串新参数经 `_clean_query_str` 提取（非 `str` 即省略参数时的 `Query` 对象统一视为空串），**未填时不写入 `upstream_params`**，旧协程直调用例零影响。
3. **前端服务层**：
   - `amapDirection.ts`：`AMAP_DRIVE_STRATEGY_BY_PREFERENCE` 补齐 11 个 10~20 映射；`AMAP_LEGACY_DRIVE_STRATEGY_BY_PREFERENCE` 同步补旧映射（`threeRoutes`→5，`avoidCongestionNoHighway`→6，`avoidTollNoHighway`→7（官方 7=费用优先不走高速且避免收费，语义精确吻合！），`avoidCongestionToll`→8（官方 8=躲避拥堵和收费，吻合！），`avoidCongestionTollNoHighway`→9（官方 9=躲避拥堵收费不走高速，吻合！），`avoidCongestionHighwayFirst`→4）；序列化 `waypoints`/`avoidPolygons`（WGS-84→GCJ-02，去闭合重复末点）与 `province`/`number`/`date`/`time`/`roadaggregation`；高德 `leg.waypoints` 填充。文件行数控制在 <700。
   - `tiandituDirection.ts`：`kind === 'drive'` 且 `waypoints` 非空时 `postObj.mid = ...`（WGS-84 `lng,lat` 分号串，≤16 点），`leg.waypoints` 填充。
   - 渲染层：`routePlanFeatures.ts`（OL）与 `cesiumRoutePlan.ts`（Cesium）把 `leg.waypoints` 渲染为 `routeRole: 'stop'`（`stopRole: 'waypoint'`，`labelText` 取面板注入的 `stop.name`）标记，面板 `decoratePlan` 用 i18n 注入 `途经 n` 名称（渲染层零中文硬编码）。
4. **面板 UI**：
   - 新增 `RouteWaypointEditor.vue` + `RouteWaypointEditor.ts`（约 230 行 TS）：`usePlaceSearch` 联想搜索添加、地图选点添加（调 `props.startPointPick('waypoint-' + Date.now())` 后逆地理填地址）、上移/下移、删除、清空、剩余额度提示（≤16）。父面板 `@change` 接收并 `markInputsChanged()`。
   - `RoutePlannerPanel.vue`：
     - 驾车（双源）显示 `<RouteWaypointEditor>`。
     - 高德驾车追加：限行号牌（省简称 + 号牌输入）、避让区域（「地图绘制」连续点选 + 「完成/撤销/取消」+ 坐标文本粘贴添加 + 已添加区域删除列表，上限 32 区，面积 ≤81 km² 前端预检）。
     - 高德公交追加：出发日期 `<input type="date">` + 出发时间 `<input type="time">`（带清除）。
     - 全部新控件变更只 `markInputsChanged()`（手动规划）；`swapPoints` 同时反转途经点顺序；`startPlan` 校验车牌成对与参数组装后传给 `planRoutes`；`onBeforeUnmount` 停止避让绘制循环。
   - 样式：沿用 `.panel-input` / 主题变量，`@media (pointer: coarse)` 下输入框与按钮 ≥40px；`.rp-strategy` 标签用 `flex-wrap: wrap` + `flex: 1 1 76px` 容纳 11 个高德多方案标签整齐换行不溢出。新文件登记进 `Docs/Guide/frontend-structure.md`。
5. **测试**：后端补 waypoints / avoidpolygons（超数量/超面积 400、正常透传）/ 车牌清洗与成对校验 / date/time 校验与缺省不传；前端补偏好全族映射、序列化与坐标系转换、天地图 `mid`、渲染 `leg.waypoints` 要素、面板新交互；既有受影响用例同步更新并实跑全量验证。

### 3.1 接手盘点、候选方案重复标签修复与边界修补

**中断点盘点（2026-12-26 18:00+08:00 接手，严格保留既有暂存区，不执行 git add/commit/push/reset，不改版本号）**：
- **已完成并验证**：后端 `backend/api/amap_direction.py` 与 `backend/tests/test_amap_direction_proxy.py`（31 passed，25 subtests passed）；前端 `routePlan.ts`、`amapDirection.ts`、`tiandituDirection.ts`、`routePlanFeatures.ts`、`cesiumRoutePlan.ts`、`useMapInteractionPickers.ts`、`RouteWaypointEditor.{ts,vue}`、`RoutePlannerPanel.{ts,vue}` 主干已落盘，typecheck 与 8/8 门禁通过。
- **未完成与发现问题**：
  1. **用户新报 Bug（「候选方案中这怎么三个都是速度最快？」）**：高德 `/v3/direction/driving` 多方案族（`strategy=10~20`）对同一请求返回的多条 `route.paths[]` 常给出相同 `path.strategy` 文案（如 `strategy=10` 三条全标「速度最快」，`strategy=14` 三条全标「费用最低」）；天地图公交同一 `lineType` 组内多条线路也共享同一 `tiandituLineType`（如 `linetype=1` 五条全标「较快捷」而盖掉了真实线路摘要 `plan.summary`）。原 `RoutePlannerPanel.ts` 的 `planCardName(plan)` 逐条返回 `plan.label` / `tiandituLineTypeLabel`，未在候选方案集合层面去重区分。
     - **修复方案**：新增纯函数模块 `frontend/src/domains/ol/routing/utils/planCardLabels.ts`，导出 `extractDistinctiveRoads(plans)` 与 `buildPlanCardNames(plans, t)`。仅在标签出现重复（`freq > 1`）时按语义消歧（单方案与原本互异标签原样保留）：公交重复优先显示 `plan.summary`（混合组保留 `${baseLabel} · ${plan.summary}`）；驾车/非公交重复组先按标签语义选出唯一胜出者保留 `baseLabel`（耗时/费用/距离各自取最优，其余取首位），组内非胜出者依次结合全局唯一最优指标（耗时最短 / 免过路费 / 过路费最低 / 距离最短 / 红绿灯最少）与最具区分度的主要道路名（`经XX路`，跳过所有方案共有干线与无名占位名），两者皆无时回退 `备选方案 {n}`；最终做一次唯一性兜底（重复追加 ` · 方案 {n}`），确保任意候选列表绝不出现重名卡片。
  2. **既有测试漂移**：`frontend/tests/routing/routePlannerPanelPreference.test.ts` 仍断言旧的 5 个高德驾车偏好，同步更新为 11 个多方案偏好并补全 `RouteWaypointEditor.vue` mock。
  3. **前端新能力单测缺失**：补齐途经点、高德 11 策略与旧端 0..9 兼容映射、避让区域、限行号牌、公交出发时间、OL/Cesium `leg.waypoints` 渲染、`planCardLabels`、`RouteWaypointEditor` 单测。
  4. **接手审查发现的 4 处细节缺陷**：
     - `RoutePlannerPanel.ts` `startAvoidDraw()`：`if (!point) continue;` 在 Cesium 右键取消或 `cancelPendingPick()` 返回 `null` 时会死循环重入取点，改为结束绘制并返回。
     - `RoutePlannerPanel.ts` `setProvider()`：从 `amap` 切到 `tianditu` 时未终止进行中的 `avoidDrawing`，补停画清理。
     - `RoutePlannerPanel.ts` `finishAvoidPolygon()` / `addAvoidFromText()`：粘贴或草稿末尾带闭合重复点时未先去闭合末点，新增 `stripClosingVertex()` 在校验前去除重合末点。
     - `RoutePlannerPanel.vue` 高德公交出发日期/时间补清空按钮（`clearTransitSchedule`）及候选方案标题 tooltip；`decoratePlan()` 途经点名称匹配改为优先按同索引校验坐标、再回退 `.find(...)`、最后回退 `途经 {n}`。

---

## 4. 改动文件清单（实施后回填）

> 说明：严格保留此前已在暂存区的上一批改动（`git add` / `commit` / `push` / `reset` 均未执行）；以下为本任务（含中断前已落盘主干 + 本次接手修复与补测）涉及的全部文件。

- **后端**
  - `backend/api/amap_direction.py`：驾车新增 `waypoints`（1..16）、`avoidpolygons`（1..32 区 × 3..16 顶点，局部等距投影 Shoelace 面积 ≤81 km² 预检）、`province`+`number`（成对校验与清洗）、`roadaggregation`（布尔透传）；公交新增 `date`（真实 `YYYY-MM-DD` 校验）、`time`（`HH:MM` 零填充校验）；新增 `_clean_query_str`，缺省不写入 `upstream_params`。
  - `backend/tests/test_amap_direction_proxy.py`：新增 `DirectionFullCapabilityTests` 覆盖上述参数正常透传、缺省不传、越界/超面积/半填 400 与 OpenAPI/HTTP 校验。
- **前端模型、服务与工具**
  - `frontend/src/domains/ol/routing/model/routePlan.ts`：`RoutePreferenceId` 与 `ROUTE_PREFERENCES.drive.amap` 扩充至 10~20 全 11 个多方案策略；新增 `WaypointItem`、`MAX_ROUTE_WAYPOINTS`/`MAX_AVOID_POLYGONS`/`MIN_AVOID_POLYGON_VERTICES`/`MAX_AVOID_POLYGON_VERTICES`/`MAX_AVOID_POLYGON_AREA_KM2`、`polygonAreaKm2`；`RouteLeg` 增 `waypoints?`；`RoutePlanRequest` 增 `waypoints?`/`avoidPolygons?`/`province?`/`number?`/`date?`/`time?`/`roadaggregation?`。
  - `frontend/src/domains/ol/routing/services/amapDirection.ts`：补齐 11 个多方案策略（10~20）及旧双前缀兼容 0..9 映射；WGS-84→GCJ-02 序列化 `waypoints` / `avoidPolygons`（去闭合末点）；透传成对清洗后的 `province`/`number`、`roadaggregation` 及公交非空 `date`/`time`；驾车填充 `leg.waypoints`。
  - `frontend/src/domains/ol/routing/services/tiandituDirection.ts`：驾车 `waypoints`（≤16，WGS-84）映射为 `postObj.mid` 并填充 `leg.waypoints`（步行不传）。
  - `frontend/src/domains/ol/routing/utils/planCardLabels.ts`（**本次新建**）：纯函数 `extractDistinctiveRoads` 与 `buildPlanCardNames`，解决多方案重复标签（「三个都是速度最快」及天地图公交同组重复「较快捷」）问题；单方案与互异标签原样保留，最终唯一性兜底确保永不重名。
- **前端渲染、地图取点与面板 UI**
  - `frontend/src/domains/ol/routing/utils/routePlanFeatures.ts` / `frontend/src/domains/cesium/composables/draw/cesiumRoutePlan.ts`：将 `leg.waypoints` 输出为 `routeRole: 'stop'`、`stopRole: 'waypoint'` 标记，名称由面板按 i18n 注入。
  - `frontend/src/domains/ol/composables/useMapInteractionPickers.ts`：`startBusPointPick` 保留非 `'start'`/`'end'` 标记类型（如 `'waypoint'`、`'avoid-area'`），避免临时选点标记覆盖起点标记。
  - `frontend/src/domains/ol/routing/components/RouteWaypointEditor.{ts,vue}`（新增组件）：驾车途经点编辑器（搜索联想 + 地图选点 + 逆地理回填、上移/下移、单项删除、清空、16 个上限守卫、触屏 ≥40px）。
  - `frontend/src/domains/ol/routing/components/RoutePlannerPanel.{ts,vue}`：接入 `RouteWaypointEditor`（驾车双源）、限行号牌输入、避让区域地图连续点选绘制与坐标文本粘贴、高德公交出发日期/时间输入与清空按钮（`clearTransitSchedule`）；接手接入 `buildPlanCardNames` 并修复 `startAvoidDraw` 返回 `null` 死循环、`setProvider` 停画清理、`stripClosingVertex` 闭合环去末点、途经点按索引优先匹配与候选卡片 `title` tooltip。
  - `frontend/src/locales/{zh-CN,en-US}/misc.ts`：补齐途经点、11 策略、号牌、避让区域、公交出发日期/时间、`transitScheduleClear`、`planViaRoad`、`planAltIndex`、`planTag.*` 中英文键。
- **文档与测试**
  - `Docs/Guide/backend-structure.md`、`Docs/Guide/frontend-structure.md`：登记 `RouteWaypointEditor.{vue,ts}` 与 `planCardLabels.ts` 并同步各文件职责注释。
  - `frontend/tests/routing/routePlannerPanelPreference.test.ts`：同步 11 个高德驾车偏好断言，补 `RouteWaypointEditor.vue` mock 及途经点、号牌成对校验、避让绘制/粘贴/切源停画、`null` 退出不死循环、公交日期/时间清空、重复「速度最快」消歧用例。
  - `frontend/tests/routing/routePreferenceMapping.test.ts`：补高德 11 策略、驾车新参数 WGS-84→GCJ-02/闭合环去末点/号牌单填不发/公交 `date`/`time`、天地图 `mid` 与 `leg.waypoints` 用例。
  - `frontend/tests/routing/amapEndpointFallback.test.ts`：补新增 6 个驾车偏好在旧双前缀下的 0..9 兼容映射断言。
  - `frontend/tests/routing/routePlanModelAndService.test.ts`：补 `polygonAreaKm2` 精度与 OL/Cesium `leg.waypoints` 渲染一致用例。
  - `frontend/tests/routing/planCardLabelsAndWaypoints.test.ts`（**本次新建**）：覆盖 `buildPlanCardNames`、`extractDistinctiveRoads`（含截图同数据复现）及 `RouteWaypointEditor` 实例层全交互。

---

## 5. 实测验证结果

### Automated Verified（最后一次代码编辑后实跑）

- **仓库一致性门禁 8/8 PASS**（`CheckStructureTree`、`CheckDocumentation`、`CheckConfigRegistry`、`CheckDomainDeps`、`CheckVueParadigm`、`CheckUiConventions`、`CheckVersionConsistency`、`CheckArchGuardrails` 均返回退出码 0）：
  - 前端结构树 1052/1052（988 唯一，漏登 0 / 幽灵 0 / 漂移 0）；后端结构树 205/205；TODO 索引 46/46。
  - 域依赖 `TOTAL: 0`；Vue 范式 91 个组件全过；UI 约定通过（z-index 0/0、原生 `<select>` 0/0、内联 `<svg>` 12/12、hex 169 ≤ 基线 172）；版本号保持 `V3.7.57`；架构门禁 `FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`。
- **后端**（`backend/`）：
  - `uv run pytest tests/test_amap_direction_proxy.py -q`：**31 passed, 25 subtests passed**（退出码 0）。
  - `uv run --frozen python scripts/check_app_import.py`：`import app 通过`；`路由断言通过（共 148 条）`（退出码 0）。
  - `uv run --frozen pytest -q`：**796 passed, 53 subtests passed, 2 failed**。仅有的 2 项失败均为 `tests/test_quota_status_and_boundaries.py`（`registered_limit` 期望 `1000` 实得 `100000`），系本地 SQLite L2 `system_config` 配额设置覆盖默认值所致，与本任务改动无关，未修改测试或数据库。
- **前端**（`frontend/`，最终编辑后重跑全部退出码 0）：
  - `npm run typecheck`：PASS（0 错误）。
  - `npx eslint src tests/routing --max-warnings=0`：PASS（修复了 `planCardLabels.ts` 中 1 处 `no-useless-assignment` 后 0 error / 0 warning）。
  - `npx vitest run tests/routing`：**8 文件 / 60 用例全部通过**（`planCardLabelsAndWaypoints` 8、`routePlannerPanelPreference` 9、`routePreferenceMapping` 12、`routePlanModelAndService` 13、`amapEndpointFallback` 5、`tiandituDriveGuard` 7、`routePlannerEdgeCases` 3、`routeUnifiedStyle` 3）。此前全量 `npx vitest run`（188 文件 / 1288 用例）仅 `routePlannerPanelPreference.test.ts` 的 1 处 mock 翻译未插值 `{n}` 失败（其余 187 文件 / 1287 用例全绿），修复该 mock 后已重跑 `tests/routing` 全绿。
  - `npm run build`：PASS（5111 modules transformed，10.71s）。
- **`CheckBundleBudget.py`（观测记录，未改基线）**：FAIL — `cesium_container_gzip_kb` 186.24 vs 186.20（`+0.04`，因 `cesiumRoutePlan.ts` 增 `waypoints` 支持）、`entry_closure_gzip_kb` 85.44 vs 85.36（`+0.08`）、`entry_js_gzip_kb` 23.88 vs 23.81（`+0.07`）、`home_view_gzip_kb` 203.86 vs 203.81（`+0.05`）、`landing_view_gzip_kb` 14.20 vs 14.20（`+0.00`）。

### Needs Real-Device / Manual Verification

1. **后端部署前提**：线上 HF Space 仍需部署最新 `backend/api/amap_direction.py` 后，高德 10~20 策略、`waypoints`、`avoidpolygons`、`province`/`number`、公交 `date`/`time` 才在线上生效（本地重启后端即可用）。
2. **浏览器实机检查**：
   - 驾车·高德长途规划（如触发 3 条全标「速度最快」的 OD）：确认候选卡片不再出现 3 个「速度最快」，而是按主干高速 / 最优指标区分展示，悬停可见完整 `title`。
   - 驾车·双源途经点：搜索添加、地图选点添加、上移/下移、交换起终点同步反转、清空及地图上途经点标注不覆盖起点标记。
   - 高德驾车限行号牌半填拦截、成对透传；避让区域地图连续点选绘制（含撤销/完成/右键取消）、文本粘贴闭合环与超 81 km² 报错提示。
   - 高德公交出发日期/时刻选择与右侧清空按钮；切换数据源时自动停止避让绘制。
   - 触屏端确认新按钮与输入框高度 ≥40px，11 个策略标签在窄侧栏换行整齐无横向溢出。

---

## 6. 遗留与风险

1. **部署依赖**：按仓库规则未执行 `git add` / `commit` / `push`，用户提交并部署前需注意暂存区与工作区均含路线规划改动，避免遗漏未暂存或未跟踪文件。
2. **候选方案标签消歧边界**：高德 `path.strategy` 与天地图公交同组 `lineType` 重复时由前端在集合层消歧；若上游某条方案完全没有道路名且非任何全局唯一最优指标，则回退 `备选方案 {n}`（英语 `Alternative {n}`）。
3. **Cesium 选点语义差异**：`useCesiumRouteRendering.ts` 的 `startPointPick` 仅用于返回点击坐标，未区分 `'waypoint'`/`'avoid-area'` 独立临时标记；右键取消返回 `null` 后已由面板侧 `startAvoidDraw` 正确退出避免死循环。
4. **本地测试环境差异**：`backend/tests/test_quota_status_and_boundaries.py` 2 项失败来自本地 DB 配额配置（`100000`），而非代码回归；`CheckBundleBudget.py` 为既有入口/首页基线漂移叠加本次 Cesium `waypoints` 约 `+0.04 kB`，未擅自更新基线。
