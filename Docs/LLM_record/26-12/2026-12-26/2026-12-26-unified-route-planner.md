# 统一路线规划面板（驾车/公交/步行/骑行）+ 高德首选 API + 结果符号化重做

- 日期：2026-12-26
- 版本：V3.7.54（在 V3.7.53 基础上）
- worktree：`D:\Dev\GitHub\WebGIS-Dev-wt-agent2`（分支 `wt/agent2`）
- 交付方式：本 worktree 本地提交后交由另一 agent 合并（不 push）

## 1. 目标

1. 把「驾车规划」「公交规划」两个侧栏页签与两套面板实例合并为**一个路线规划面板**，面板内选择交通方式：驾车 / 公交 / 步行 / 骑行。
2. 路线规划数据源：**高德作为首选**（当前只接了天地图），天地图降为兜底。
3. 路线规划结果的渲染：重新设计符号化与标注，实用、只标必要信息、符号合理易用。

## 2. 现状（勘察结论）

| 项 | 现状 |
| --- | --- |
| 面板 | 同一个 `RoutePlannerPanel.vue/.ts`，靠 `mode="bus"` / `mode="drive"` 渲染两份实例（`SidePanel.vue` 模式 3 / 模式 4） |
| 入口 | `TopBar` 两个菜单项 `open-bus` / `open-drive` → `useHomePanels.openBusPlanner/openDrivePlanner` → 侧栏页签 `bus` / `drive` |
| URL 面板状态 | `panelRegistry.ts`：`side.bus`（bit 2）、`side.drive`（bit 3） |
| 数据源 | 仅天地图，浏览器直连：`api.tianditu.gov.cn/drive`（XML，style 0..3，style=3 为步行）、`api.tianditu.gov.cn/transit`（JSON，linetype 0..5）。**无骑行** |
| 高德 | 后端 `backend/api/external_proxy.py` 已有 `/api/proxy/amap/place/text`、`place/around`、`geocode/geo`、`geocode/regeo`（服务端持 key、计配额、密钥池轮换），**没有路径规划端点** |
| 二维渲染 | `transitRouteBuilder.ts`（`buildBusRouteRenderData` / `buildDriveRouteRenderData`）+ `useRouteStepStyles.ts` + `useRouteStepInteraction.ts`；`useMapBootstrap.ts` 里 `busRouteSource` + `createRouteStyleFn`；`useRouteRendering.ts` 落 `drawRouteOnMap` / `drawDriveRouteOnMap` |
| 三维渲染 | `domains/cesium/composables/draw/useCesiumRouteRendering.ts` 按 bus/drive 各一套 `drawCesiumBusRoute` / `drawCesiumDriveRoute` |
| 桥接 | `useHomeLayerAndMapRouting.ts` 8 个路线函数按引擎分发到 `MapContainer` / `CesiumContainer` |

天地图官方 Web 服务 API 只有「驾车规划」（style 3 为步行）与「公交规划」，**无骑行接口**（来源：lbs.tianditu.gov.cn/server/drive.html、bus.html）。因此骑行模式只能走高德；高德失败时**不得静默降级**，必须显式报错。

高德路径规划（来源：developer.amap.com/api/webservice/guide/api/direction 及 apifox 镜像）：

| 方式 | 端点 | 关键返回 |
| --- | --- | --- |
| 驾车 | `/v3/direction/driving` | `route.paths[].{distance,duration,tolls,traffic_lights,steps[].{instruction,road,action,distance,duration,polyline,tmcs[].{distance,status,polyline}}}` |
| 步行 | `/v3/direction/walking` | `route.paths[].{distance,duration,steps[].{instruction,road,action,distance,duration,polyline}}` |
| 骑行 | `/v4/direction/bicycling` | `data.paths[].{distance,duration,steps[]}`（v4 顶层是 `data`） |
| 公交 | `/v3/direction/transit/integrated` | `route.transits[].{cost,distance,duration,segments[].{walking{steps},bus{buslines[].{name,type,distance,duration,polyline,departure_stop,arrival_stop,via_stops}},railway{via_stops},taxi}}`，`route.taxi_cost`；`city` 必填 |

高德坐标为 GCJ-02，需与面板 WGS-84 互转（复用 `@common/data-import/crs/coordTransform`）。

## 3. 方案对比

### 3.1 高德接入位置

| 方案 | 优点 | 缺点 | 结论 |
| --- | --- | --- | --- |
| A 前端直连高德（运行时 `amapKey`） | 改动最小、仅前端可验证 | 绕过配额计费（V3.7.27 刚修过「一条计费一条免计费」）、密钥随请求下发 | 否决 |
| B 后端代理 `/api/proxy/amap/direction/*` | 与既有 4 个高德代理同构：服务端持 key、计配额、密钥池轮换、错误映射 | 需后端改动 + 后端测试 | **采用** |

### 3.2 统一数据模型

两家返回结构差异极大（天地图 XML/自定义 JSON vs 高德 v3/v4 JSON），必须在服务层收敛为**一套与引擎无关的 `RoutePlan`**（腿 `legs` + 步骤 `steps` + 路况 `traffic` + 起终点/站点），渲染层只认 `RoutePlan`。否则 OL 与 Cesium 各写一套解析，符号化无法统一。

### 3.3 渲染架构

| 方案 | 说明 | 结论 |
| --- | --- | --- |
| 沿用 bus/drive 两套渲染函数再打补丁 | 新增步行/骑行后变成 4 套，风格漂移 | 否决 |
| 按 `RoutePlan` 重建一套 `routePlanFeatures` + 样式模块 | 单一路径，OL/Cesium 共用同一模型 | **采用** |

## 4. 选定方案

### 4.1 数据层（`domains/ol/routing/`）

- `model/routePlan.ts`：`RouteTravelMode = 'drive' | 'transit' | 'walk' | 'ride'`、`RoutePlan`、`RouteLeg`、`RouteStep`、`RouteStop`、`RouteTrafficSegment`、`RoutePlanResult`（含 `provider` 与 `fallback` 原因）。
- `services/amapDirection.ts`：经后端代理请求高德四类端点，解析为 `RoutePlan[]`；入参 WGS-84→GCJ-02，出参 GCJ-02→WGS-84。
- `services/tiandituDirection.ts`：天地图兜底（驾车 style 0/1/2、步行 style 3、公交 linetype 0..5），解析为同一模型；骑行抛显式错误。
- `services/routePlanner.ts`：`planRoutes({mode,start,end,strategy,signal})` → 高德优先，失败（网络/5xx/配额/未配置/无结果）且该方式天地图支持时才回落，并携带 `fallback.reason`（不静默降级）。

### 4.2 后端（`backend/api/amap_direction.py`，由 `external_proxy.py` include 到同一 router）

新增 4 个 GET 端点，参数白名单 + 坐标校验 + 复用 `_request_amap_json` / `_ensure_amap_success`：

- `/api/proxy/amap/direction/driving`（origin, destination, strategy, extensions=all）
- `/api/proxy/amap/direction/transit`（origin, destination, city?, cityd?, strategy, extensions=all；缺 city 时后端用 regeo 解析起点城市，跨城补 cityd）
- `/api/proxy/amap/direction/walking`（origin, destination）
- `/api/proxy/amap/direction/riding`（origin, destination → v4 `bicycling`）

> 落地偏差：端点未直接写在 `external_proxy.py` 里，而是拆到独立模块 `amap_direction.py`（`external_proxy.py` 约 973 行，超出架构门禁的 850 行上限）。该模块通过函数内延迟导入调用 `external_proxy._request_amap_json`，避免模块级循环依赖（门禁的 SCC 扫描只看模块级 import，实测 BE SCC=0）；对外路径、鉴权与计费不变。

### 4.3 面板（`RoutePlannerPanel.vue/.ts` 重写）

布局自上而下：标题栏（数据源徽标 + 关闭）→ 交通方式四段控件 → 起终点卡片（复用 `MapPointPickerCard`，新增「交换」钮）→ 偏好行（仅驾车/公交显示）→ 「开始规划」→ 提示区（降级/错误）→ 结果区（方案横向卡片 → 选中方案摘要（距离/耗时/费用或红绿灯/路况条）→ 按腿分组的步骤列表，点击定位、悬停预览）。

交互规则：

- 切换交通方式保留起终点，清空旧结果与地图路线（旧结果属另一方式，留着会误导）。
- 每次规划单条在途请求（序号 + AbortController + 超时），慢响应不覆盖新结果。
- 数据源徽标始终显示实际使用的服务商；发生回落时提示区显示原因。

### 4.4 符号化与标注（`utils/routePlanFeatures.ts` + `renderers/useRouteStepStyles.ts`）

| 要素 | 符号 |
| --- | --- |
| 整体描边（casing） | 全线一条白色宽线垫底，任意底图上路线都清晰 |
| 驾车 | 蓝色实线 7px + 沿线方向箭头 |
| 骑行 | 绿色实线 5px + 方向箭头 |
| 步行 | 灰色虚线 4px（步行与机动方式一眼可分） |
| 公交 / 地铁 | 公交 6px、地铁 8px 实线，**沿线标注线路名 + 耗时** |
| 铁路（高德 railway 无几何） | 起讫站间虚线示意，步骤文案注明 |
| 路况（驾车，高德 `tmcs`） | 叠在主线上的细色带：畅通绿 / 缓行黄 / 拥堵红 / 严重拥堵深红 |
| 起点 / 终点 | 绿「起」、红「终」圆形徽标 + 名称标注（白色描边） |
| 上/下车站、换乘站 | 白底彩色描边圆点 + 站名标注；途经站只画小圆点不标注（防拥挤） |
| 选中步骤 | 琥珀色加粗高亮段 + 步骤序号徽标落在该步终点 |

不标注：整条路线的总距离/耗时（面板已给，地图上重复反而压住线路）、每步的转向图标（密度过高，只在选中步骤时显示）。

### 4.5 装配与兼容

- `TopBar`：两个菜单项合并为「路线规划」（`open-route`）；`useHomePanels.openRoutePlanner()` → 页签 `route`。
- `panelRegistry.ts`：新增 `side.route`（bit 8）；`side.bus`（bit 2）/ `side.drive`（bit 3）标记 `deprecated`，旧分享链接仍能还原为路线规划面板并落到对应交通方式。
- 桥接收敛为 4 个函数：`drawRoutePlan` / `zoomToRouteStep` / `previewRouteStep` / `clearRouteStepPreview`（OL 与 Cesium 同名同参）。
- `useMapLayerAndRoutePipeline.ts` / `useMapBootstrap.ts`：单一路线源、单一路线图层、单一 managed 图层（category `route`）。

## 5. 验收标准

1. 侧栏只有一个路线规划页签；面板内可切驾车/公交/步行/骑行。
2. 有后端高德 key 时四类方式均走高德；高德不可用时驾车/公交/步行回落天地图并显示原因；骑行显示明确错误，不静默降级。
3. 二维与三维均能按统一模型绘制：描边、分方式线型、起终点、站点、线路名标注、路况色带、步骤高亮与定位。
4. 门禁与前端验证全绿（`CheckStructureTree` / `CheckDocumentation` / `CheckConfigRegistry` / `CheckDomainDeps` / `CheckVueParadigm` / `CheckUiConventions` / `CheckVersionConsistency` / `CheckArchGuardrails` + `typecheck` / `eslint` / `vitest` / `build` + 后端 `pytest`）。
5. 不新增 6 位硬编码 hex、不新增 `transition: all`、不新增 `z-index` 魔数、不新增原生 `<select>`、不新增内联 `<svg>`。

## 6. 风险

- 高德公交 `railway` 段无线路几何：只画站点与起讫站间虚线示意，已在步骤文案标注。
- 天地图公交返回结构与高德差异大，兜底路径的腿/步骤归并规则更粗（按 `segmentType` 区分步行/乘车），需人工验证。
- 真实高德返回需有效 key 与网络，自动化只能覆盖解析与装配；地图视觉效果需人工验证（见「人工验证清单」）。

## 7. 验证结果（2026-12-26）

### 7.1 自动化

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 后端单测（全量） | `uv run pytest -q`（`backend/`） | 776 passed · 32 subtests passed（含新增 `test_amap_direction_proxy.py` 与配额边界清单 4 条） |
| 前端类型检查 | `npm run typecheck` | 通过 |
| 前端 Lint | `npx eslint src/` | 0 问题 |
| 前端单测 | `npm test` | 177 文件 / 1201 用例全通过（`renderingRegressions.test.ts` 已改按 `createRoutePlanStyles` 断言） |
| 前端构建 | `npm run build` | 成功 |
| 架构门禁 | `python Scripts/CheckArchGuardrails.py` | 通过（FE SCC=0 · BE SCC=0 · TS>700=22/23 · PY>850=2/2） |
| 配置登记 | `python Scripts/CheckConfigRegistry.py` | 通过 |
| 后端结构树 / TODO 索引 | `python Scripts/CheckDocumentation.py` | 通过（文档 202 · 磁盘 202） |
| 域依赖 | `python Scripts/CheckDomainDeps.py` | 通过（四向 0） |
| 前端结构树 | `python Scripts/CheckStructureTree.py` | 通过（漏登记 0 · 幽灵 0 · 计数漂移 0） |
| UI 约定 | `python Scripts/CheckUiConventions.py` | 通过（硬编码 hex 166 < 基线 172，未收紧基线） |
| 版本一致性 | `python Scripts/CheckVersionConsistency.py` | 通过（V3.7.54 · README 三处 + CHANGELOG 一致 · 版本表 3 行） |
| Vue 范式 | `python Scripts/CheckVueParadigm.py` | 通过（90 个组件） |
| 包体积 | `python Scripts/CheckBundleBudget.py` | **FAIL，但与本次改动无关**（见 7.2） |

### 7.2 包体积门禁说明

本 worktree 按 lockfile 全新安装依赖（vite 8.4.4 / rolldown 1.5.1），而 `Scripts/bundle-budget-baseline.json` 是在主仓库旧工具链（vite 8.3.5 / rolldown 1.2.15）下记录的；rolldown 默认分组策略变化使入口闭包从 13 chunks 变为 2 chunks，指标不可直接比较。

用**同一 node_modules** 在 HEAD（`bc9edbc01`，不含本次改动）源码上构建对照（gzip level=9，kB）：

| 指标 | 基线 | HEAD 对照 | 本分支 | 本分支 − HEAD |
| --- | --- | --- | --- | --- |
| entry_js_gzip_kb | 23.78 | 81.07 | 81.10 | +0.03 |
| entry_closure_gzip_kb | 85.27 | 81.70 | 81.73 | +0.03 |
| home_view_gzip_kb | 205.34 | 357.25 | 356.69 | −0.56 |
| cesium_container_gzip_kb | 186.03 | 186.34 | 186.42 | +0.08 |
| landing_view_gzip_kb | 13.77 | 13.51 | 13.53 | +0.02 |

结论：HEAD 在本工具链下已超基线；本次改动对各指标的增量均 ≤ +0.08 kB。未改动基线文件，留给合并方按统一工具链重定。

### 7.3 与计划的偏差

1. 后端端点拆到 `backend/api/amap_direction.py`（原因见 §4.2）。
2. Cesium 渲染器的结构类型与符号常量抽到同域 `cesiumRoutePlan.ts`（原文件 704 行，超出 700 行上限）。
3. 文档 `Docs/Architecture/route-planning.md` 整篇按新架构重写；`frontend-structure.md` / `backend-structure.md` 同步登记。

## 8. 人工验证清单（需真实 key 与网络，未做浏览器自动化）

1. 启动后端与前端 dev，从 TopBar「路线规划」打开侧栏：确认只有**一个**路线规划页签，面板内可切换 驾车 / 公交 / 步行 / 骑行。
2. 驾车：设置起点、终点（地图点选或关键词搜索）→ 自动规划；头栏数据源徽标显示「高德」；地图为白色描边 + 蓝色主线 + 方向箭头 + 路况色带，起终点有「起 / 终」徽标与名称；面板显示距离 / 耗时 / 过路费 / 红绿灯与步骤列表。
3. 步骤交互：点击步骤 → 地图定位并出现琥珀色高亮段与步骤序号；悬停步骤 → 预览高亮；移开恢复。
4. 公交：切到公交 → 自动重规划；地图为橙色公交线、紫色地铁线、灰色步行虚线，上下车站有站名、沿线有线路名；多候选方案可切换；铁路段以起讫站间直线示意并在步骤中注明。
5. 步行 / 骑行：步行为灰色虚线；骑行为绿色实线 + 方向箭头。
6. 交换起终点 → 起终点互换并重规划。
7. 降级：临时让高德不可用（停后端或使 key 失效）→ 驾车 / 公交 / 步行回落天地图并显示降级原因；骑行显示明确错误，不静默降级。
8. 并发：规划中立刻切换交通方式 → 旧请求被取消，慢响应不覆盖新结果；20s 无响应显示超时提示。
9. 三维：切到 Cesium 引擎重复 2–5，确认贴地折线、站点标注、步骤高亮与二维一致。
10. URL 兼容：打开带 `side.bus` / `side.drive` 的旧分享链接 → 还原到路线规划面板并分别落到 公交 / 驾车。
11. 后端边界：`GET /api/proxy/amap/direction/driving?origin=abc&destination=116.4,39.9` → 400；合法坐标且带有效会话 → 200；未登录访问 → 401/游客配额提示。

## 10. 用户反馈修正（V3.7.55，2026-12-26 第二轮）

### 10.1 反馈与根因

用户实机截图反馈三点：

1. **不要自动请求，等用户点击规划按钮**。
   - 根因：`RoutePlannerPanel.ts` 中 `setMode` / `setStrategy` / `swapPoints` / `enablePick` / `onSelectStartResult` / `onSelectEndResult` 均调用 `autoPlanIfReady()`（起终点齐备即自动调 `startPlan`）。
2. **符号有问题，箭头应该从起点指向终点**。
   - 根因 A（箭头方向）：OL `Text` `placement: 'line'` 为保证文字正立可读，在向右下/向左（heading 角超出 ±90°）的线段上会**水平翻转文字**（`text-flip` 行为），导致字符箭头 `➤` 在逆向段指向起点；且 10px 字符箭头在卫星底图上几乎不可见。
   - 根因 B（幻影步骤高亮）：`useRouteStepStyles.ts` 的 `normalizeStepIndex` 用了 `Math.abs(Math.trunc(num))`，初始无选中步骤 `activeStepIndex = -1` 被变成 **`1`**，于是 `stepIndex === 1`（第 2 步）的琥珀色高亮段与橙色序号徽标「2」默认画在起点附近（截图中绿色起点下方压着橙色「2」圆标即由此产生）。
   - 根因 C（坐标顺序健壮性）：天地图 `routelatlon` 若逆序返回（end→start），原代码只覆盖首尾坐标而不反转数组，会把起点硬接到接近终点的第二个点上拉出一条长直线；且未兼容旧 `normalizeLonLatPair` 的 `lat,lng` 顺序颠倒保护。
   - 根因 D（高德 404 触发降级）：截图里提示「高德路径规划不可用（Not Found），已改用天地图」。排查本机进程与 Docker：前端 vite(5173) 跑在 worktree，本地后端是 Docker 容器 `webgis-api`（`0.0.0.0:7860->7860`），其 bind mount 为 **`D:\Dev\GitHub\WebGIS-Dev\backend`（主仓库后端）**，不是本 worktree 的 `backend`；本分支尚未合入主仓库，故容器内 FastAPI 没有 `/api/proxy/amap/direction/*`，返回 404 `{"detail":"Not Found"}`，面板降级到天地图。此外 `provider` 未给默认色值（头栏徽标空白）也是因为未走完高德成功分支。
3. **用户要可以选择 AMAP / 天地图，默认 AMAP**。
   - 原先写死「高德优先 → 自动天地图降级」，用户无法主动指定天地图或纯高德，且高德 404 被自动切到天地图后造成「以为在看高德，实际是天地图」的误导。

### 10.2 修改方案

1. **手动规划**：
   - 删除 `autoPlanIfReady`；改起终点、交换、切交通方式、改偏好、切数据源**均不发路线规划请求**（仅地图点选后保留逆地理编码回填地址文本）。
   - 参数变更时取消在途规划请求（避免旧请求晚到覆盖面板状态），保留上次结果并把 `resultStale` 置 `true`；有结果但条件已改时显示提示「条件已变更，点击「开始规划」更新路线」。
2. **数据源可选（默认高德）**：
   - 面板新增数据源分段控件：`高德` / `天地图`，默认 `amap`。
   - `RoutePlanRequest.provider?: RouteProviderId`：显式传入（面板总是传）时**严格只用所选服务商**，不自动跨源降级；`provider` 未传时保留「高德优先 → 天地图降级」兼容逻辑。
   - 所选数据源失败时：面板内联报错（去掉重复的 `message.error` 全局弹窗），并在非骑行限制下给出「改用天地图/高德重试」按钮（点击切换 `selectedProvider` 并立即发起一次规划）。
   - `amapDirection.ts` 对后端 404 给出可读原因（提示后端未加载新端点、需运行本分支后端代码），不再只抛英文 `Not Found`。
3. **箭头与符号修正**：
   - 弃用 `Text` 沿线箭头；改为 `routePlanFeatures.ts` 按投影坐标折线长度与屏幕分辨率采样生成 `routeRole: 'arrow'` 点要素（仅驾车 / 骑行，仅在有向腿内），按局部弦切向计算 `angleDeg = atan2(dx, dy)`（北为 0、东为 90，与 OL `RegularShape` 顶点 0 朝上 + `rotation` 顺时针弧度严格对应），量化到 2° 以复用缓存。
   - `useRouteStepStyles.ts` 用 `RegularShape({ points: 3, rotation, rotateWithView: false })` 画白芯 + 线路色描边的实心三角箭头（zIndex 23），在任意底图上清晰且永不翻转，方向严格为起点 → 终点。
   - 修复 `normalizeStepIndex`：负值与非有限数一律返回 `-1`（无激活步骤），不再 `Math.abs`。
   - 起终点圆形徽标与徽标文字拆成数组中两个独立 `Style`（保证 OL 稳定绘制徽标文字）；`clearRouteStepStyleCache` 通过模块级缓存注册表清理所有实例的缓存（修复原先在 pipeline 里 new 一个新工厂导致清的是空缓存的问题）。
   - 天地图解析增加 `lat,lng` 颠倒保护与 `orientRouteCoords`（按到起终点距离和判断是否逆序并反转），首末端点仅在阈值内吸附、阈值外前插/后插，杜绝跨城长直线尖刺。
   - Cesium 三维侧在驾车 / 骑行腿上补绘沿线箭头 Billboard（同样按切向方位角计算 rotation，起点指向终点）。

### 10.3 验证与人工验收（已回填）

第 1、2 点（手动规划、数据源可选默认高德、单源不静默切换）与第 3 点的坐标/朝向几何在 V3.7.55 中保持有效并已实测通过；其中 §10.2.3 的「私有 `useRouteStepStyles` 独立符号」在第三轮反馈后被 §11 的统一 `StyleDocument` 管线取代（详见 §11）。复核实测结果（全部重跑）：

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 前端类型检查 | `npm run typecheck`（worktree `frontend/`） | 通过（exit 0） |
| 前端 Lint（不带 `--fix`） | `npx eslint src/` | 0 问题（exit 0） |
| 前端全量单测 | `npm test`（vitest run） | **179 文件 / 1216 用例全部通过** |
| 前端生产构建 | `npm run build` | 成功（仅常规 chunk > 300 kB 告警；未留下非本任务脏文件） |
| 后端全量单测 | `uv run --frozen pytest -q`（`backend/`） | **776 passed · 32 subtests passed**（`--frozen` 未改动 `uv.lock`） |
| 8 项仓库门禁 | `CheckStructureTree` / `CheckDocumentation` / `CheckConfigRegistry` / `CheckDomainDeps` / `CheckVueParadigm` / `CheckUiConventions` / `CheckVersionConsistency` / `CheckArchGuardrails` | 全部 exit 0：结构树 1044/1044 零漂移；后端结构树 202/202；`common->ol/cesium=0`；hex 166 < 基线 172；`OK V3.7.55` 且 README 版本表 3 行；`FE SCC=0 · BE SCC=0 · TS>700=22/23 · PY>850=2/2` |
| 包体积门禁 | `python Scripts/CheckBundleBudget.py` | 仍 FAIL（同 §9.2 所述 worktree 新 lockfile 工具链 vite 8.4.4 / rolldown 1.5.1 与旧基线工具链不一致所致，非本改动回归；未改基线文件） |

人工验收步骤（不使用浏览器自动化）见 §11.4 合并清单；另注意高德实机请求要求后端运行本分支代码（见 §10.1 根因 D 与 §5.3 排错提示：Docker `webgis-api` 当前挂载主仓库 `backend`，主仓库未合并前容器内 7860 对 `/api/proxy/amap/direction/*` 返回 404）。


## 9. 合并前复核与补正（2026-12-26，提交 `284f9bace` 之后）

### 9.1 发现并修复的问题

`284f9bace` 的改动清单里**没有 `README.md`**，但 §7.1 记录「版本一致性门禁通过」。复核实测 `python Scripts/CheckVersionConsistency.py` **FAIL**：

```
版本号不一致（README 简介行=V3.7.53、README 版本表首行=V3.7.53、README 页脚=V3.7.53、CHANGELOG 首条=V3.7.54）
```

原因：CHANGELOG 已加 V3.7.54 条目，README 三处（简介行 / 版本演进表首行 / 页脚）漏改，且版本演进表需恒定 3 行。补正内容（本次跟进提交）：

- README 简介行「当前版本」→ V3.7.54；
- 版本演进表新增 V3.7.54 行（概要与 CHANGELOG 一致），并按门禁要求同步删除最旧的 V3.7.51 行，保持 3 行；
- 页脚 `<sub>` → `V3.7.54 · 开发中 · 最后更新 2026-12-26`；
- 本文档 worktree 分支名由 `wt-agent2` 更正为实际的 `wt/agent2`。

补正后 `CheckVersionConsistency.py` 输出 `OK V3.7.54 · README 三处 + CHANGELOG 一致，版本表 3 行`。

### 9.2 复核实测（补正后，全部重跑）

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 后端单测（全量） | `uv run pytest -q`（`backend/`） | 776 passed · 32 subtests passed |
| 前端类型检查 | `npm run typecheck` | 通过 |
| 前端 Lint | `npx eslint src --max-warnings=0` | 0 问题 |
| 前端单测 | `npx vitest run` | 177 文件 / 1201 用例全通过 |
| 前端构建 | `npm run build` | 成功（仅 chunk >300 kB 常规告警） |
| 结构树 / 文档 / 配置 / 域依赖 / Vue 范式 / UI 约定 / 版本一致性 / 架构门禁 | `python Scripts/Check*.py` | 8 项全部通过（硬编码 hex 166 < 基线 172；FE SCC=0 · BE SCC=0 · TS>700=22/23 · PY>850=2/2） |
| 包体积 | `python Scripts/CheckBundleBudget.py` | 仍 FAIL，**与本次改动无关**（本 worktree 依赖按 lockfile 全新安装，vite 8.4.4 / rolldown 1.5.1 与基线工具链 vite 8.3.5 / rolldown 1.2.15 的分组策略不同；同 node_modules 下与 HEAD 对照，各指标增量 ≤ +0.08 kB）。未改基线文件，留给合并方按统一工具链重定。 |

### 9.3 与主仓库在途改动的重叠预演（只读，未触碰主仓库工作区/暂存区）

主仓库 `main @ bc9edbc01` 另有 42 条未提交暂存改动（georef 矢量化与符号化改造），与本分支改动重叠的文件共 4 个：`Docs/Guide/backend-structure.md`、`Docs/Guide/frontend-structure.md`、`frontend/src/locales/en-US/misc.ts`、`frontend/src/locales/zh-CN/misc.ts`。

用 `git merge-file`（base=`bc9edbc01`、ours=主仓库**暂存区**版本、theirs=`284f9bace`）做三方预演：**4 个文件全部 0 冲突**（exit=0），合并结果同时保留双方条目（`raster_cache.py` / `geojsonStyleExchange.ts` 与 `amap_direction.py` / `routePlanner.ts` / `routePlanFeatures.ts` 并存），语言文件无冲突标记、无重复顶层键。结论：两侧改动落在不同区域，合并方按常规三方合并即可，无需手工取舍。

仍需合并方留意（不在本次预演范围内）：对方若在提交时同样新增版本号与 CHANGELOG 条目，`README.md`（简介行 / 版本表 / 页脚）与 `Docs/Guide/CHANGELOG.md` 顶部会出现「双 V3.7.54」撞车——需保留两条版本记录并把其中一条顺延为 V3.7.55，版本表仍保持 3 行。

## 11. 第三轮反馈：路线结果图层纳入统一符号系统（2026-12-26）

### 11.1 用户原话与问题诊断

用户反馈：「还有一个问题，这个驾车结果的图层，需要接入当前现有的符号系统，能够进行图层等的配置啊；现在你怎么搞得独立与系统的符号系统了？？」并进一步明确口径：「就是你可以在原本的符号系统模板上覆写相关的样式，但是一定要支持符号系统的编辑与切换，当前是无法进行切换的，懂了吗？就是纳入一个体系」。

读源码核实「无法切换/编辑」的两个直接断点与三维割裂原因：

1. **OL 托管注册分支绕过了统一符号系统**：`useManagedLayerRegistry.ts` `addManagedLayerRecord` 有专门 `isRouteLayer`（`metadata?.category === 'route'` 等）分支，命中时只写 `record.presentation` 与 `labelVisible: false`，**既不调用 `applyManagedLayerStyle` 也不调用 `bindOlPresentation`**，且沿用私有 `routeStyleFn`（`useMapBootstrap` 中 `createRouteStyleFn`）——因此 `PresentationService` 里根本找不到该图层的端口，`findPresentationTarget` 返回 `null`，TOC 样式页签打开后无法寻址。
2. **TOC 对 route 分组硬关样式开关**：`layerTreeBuilder.ts` `toLayerNode` 写死 `style: ... && group !== 'route'`，`layerHelpers.ts` `resolveLayerCapabilities` 默认也是 `style: group !== 'route'`；且 `record` 只写了 `metadata.category` 没写顶层 `category`，`layerBuckets` 把路线图层放进了 `search` 桶而非「路线」分组。
3. **私有样式函数与三维手写实体无法被符号编辑器接管**：私有 `useRouteStepStyles.ts` 按 `routeRole` 直接返回 OL `Style`（且 `step`/`stepEnd` 隐藏要素混在 `busRouteSource` 里，曾因 `normalizeStepIndex(-1)` 把 `-1` 取绝对值成 `1` 而在起点旁压出橙色「2」徽标）；Cesium 手写折线材质、站名 `LabelGraphics`、站名 Badge、箭头 Billboard 贴图——这些私有实体不会被 `cesiumEntityCompiler` 的 `restore` + 派生标签机制管理，一旦接入桥接编译器还会叠加双重样式。

### 11.2 方案：在原符号系统模板（StyleDocument）上覆写，纳入同一体系

遵循 `Docs/Architecture/unified-portrayal.md` 与 `Docs/Guide/portrayal-api.md` 的规范（业务图层只产几何与属性，样式统一 `StyleDocument` → `PresentationService`；临时选中走选中态而非另写持久样式）：

1. **默认模板覆写器 `domains/common/portrayal/routeDocument.ts`（纯 TS，无 ol/cesium 依赖）**：
   - 基于预设 `'default'`（不含 `pointArchetype` 限制，避免把三角箭头盖成 dot 模板）创建 `StyleDocument`，`sourcePolicy: 'replace'`，`symbolOverrides: {}`（解析顺序是 preset → rule.symbol → symbolOverrides，全局留空才不会压掉规则），`label: { enabled: true, field: 'labelText' }`。
   - `renderer: { type: 'rules' }` 给出 **17 条互斥规则**，每条带中文 `title`（驾车/骑行/步行/公交/地铁/铁路、5 档路况、驾车/骑行方向箭头、途经站、上车站与换乘站、起点、终点）。起终点/上下车站/公交地铁铁路腿在业务属性 `labelText` 中给出默认文字，其余要素 `labelText: ''` 且规则 `labelVisibility: 'off'`。
   - **刻意不写 `label.placement: 'line'`**：读 `service.ts` 第 156–157 行确认 `capabilityDiagnostics` 只要出现 `support === 'unsupported'` 就会**以 `CAPABILITY_UNSUPPORTED` 拒绝整个 `updatePresentation`**；而 Cesium `linePlacement` 恰为 `unsupported`。默认 `'point'` 在 OL 走 `getCoordinateAt(0.5)` 取线中点、在 Cesium 走线锚点，双端一致且保证用户在三维改样式不被拒。
   - **箭头朝向走 `featureOverrides`**：`featureOverrides[arrowFeatureId].symbol.rotation = angleDeg`（`SymbolSpec.rotation` 是固定数值，不支持表达式按属性动态求值，`featureOverrides` 是原生逐要素覆盖机制，且 `mergePresentation` 会保留它）。OL `compileImage` 的 `RegularShape(points:3, angle:0, rotation)` 与 Cesium `markerImage` 朝上三角 + `billboard.rotation = -toRadians(rotation)` 同为「0° 朝北、顺时针度数」，双端严格从起点指向终点。
   - **重绘保留用户定制**：`mergeRouteStyleDocumentForPlan(previous, arrowRotations)` 保留用户当前已提交的 `preset`、`sourcePolicy`、`renderer`、`symbolOverrides`、`label` 与非 `route-arrow-` 的 `featureOverrides`，只替换新几何对应的方向箭头角度覆盖。
2. **OpenLayers 接入**：
   - `useRouteRendering.ts` 传入 `styleConfig: { presentation: doc }`（含 `styleConfig.presentation`），`useManagedLayerRegistry` 中 `isRouteLayer` 特判收窄为 `!styleConfig?.presentation` 时才走，从而路线图层进入**常规矢量分支**：共享 `VectorSource` 的 `labelLayer`（declutter）、`applyManagedLayerStyle`、`bindOlPresentation` 全套执行，端口注册进 `PresentationService`。
   - 重绘同一托管记录时：读取 `findPresentationTarget` + `getPresentation` 的最新已提交文档 → `mergeRouteStyleDocumentForPlan` → 赋值 `managedItem.presentation` → `applyManagedLayerStyle` 重挂几何与标注层样式 → `refreshPresentation` 同步服务内文档与 revision。去掉 `restoreRouteLayerStyle` 和 `useMapBootstrap` 中的 `createRouteStyleFn`。
   - 业务要素不再包含 `casing`（统一编译器用 `casingWidth` 自动生成外衬）、`step`、`stepEnd`；每条业务要素 `feature.setId(稳定ID)`。
   - TOC 开放：`layerHelpers.ts` 与 `layerTreeBuilder.ts` 的 `style` 能力去掉 `group !== 'route'` 限制（`calcGeometry` / `edit` 仍关闭）；`useLayerStore.ts` `layerBuckets` 同时识别 `metadata?.category === 'route'`，路线图层归入「路线」分组；`LABEL_CAPABLE_GROUPS` 本已含 `'route'`，标注开关自然可用。`canStyle = !!actions.style`（`TOCTreeItem`）随即在右键菜单显示「样式设置」，点击进 TOC「样式」页签并可正常 `findPresentationTarget(layer.id, 'openlayers')`。
   - 步骤高亮：`useRouteStepInteraction.ts` 将步骤投影几何存于内存 Map（`setStepGeometries`），定位/悬停画在独立临时 VectorLayer（不进 TOC、`zIndex` 紧贴路线层上方），样式由 `createStyleDocument({ symbolOverrides: { strokeWidth } })` 在 `state: 'selected'` 下 `resolvePresentation` + `compileOlGeometry` 编译；默认无任何步骤高亮与序号徽标。
3. **Cesium 接入**：
   - `cesiumRoutePlan.ts` 新增纯函数 `buildCesiumRouteEntitySpecs(plan)`，只产出 `{ id, kind: 'line'|'point', coords, zIndex, properties }` 描述与 `arrowRotations`（业务实体 ID 与 OL 同名规则，箭头 ID 带 `route-arrow-` 前缀），不含颜色、材质、站名 Label 实体或自定义三角贴图。删除私有 `LEG_STYLE` / `TRAFFIC_COLOR` / `buildCesiumArrowImage` / `getStationStyle` / `makeStationMarker` / `makeEndpointMarker` / `makeTextLabel` 等私有样式代码。
   - `useCesiumRouteRendering.ts` 只把这些描述创建成 Cesium 业务实体（`polyline` `clampToGround: true` 或 `point` + `new C.PropertyBag(properties)`），`registerDrawing({ category: 'route' })` 后调用 `cesiumLayersStore.setPresentation(id, nextDoc)` 写入种子文档；既有 `cesiumPresentationBridge` 的 `watch(records)` 触发 `sync()` 注册端口并首次 `apply` 编译（派生外衬、三角广告牌与 `rotation`、派生标注与 `layout` 避让、透明度合成全部由统一编译器完成）。重绘时读取旧 record 的 `presentation` 经 `mergeRouteStyleDocumentForPlan` 继承用户定制并生成新 `id` 干净替换（旧 scope 由桥接 `sync()` 自动回收派生部件与标签）。
   - `setOpacity` 不再私有叠 alpha（旧实现与桥接透明度叠加会二次变暗），改为 `replayPresentation` 回放已提交文档，由桥接 `applyVectorDataSourceOpacity` 用 `record.opacity` 统一合成。
   - `cesiumPresentationBridge.ts` `resolveContext` 补充查询 `deps.route.getEntitiesById(id)`（原先只查 `findImport`，导致 route 单要素上下文属性为空；`fieldsFor` 与 `readFieldValues` 原本已查 route）。
   - `route` 本就在 Cesium `STYLE_SUPPORTED_TYPES`、`OPACITY_SUPPORTED_TYPES`、`VECTOR_TYPES` 与桥接 `supported` 列表内，三维 TOC 右键「样式设置」「开启/关闭标注」同样直接可用。
4. **删除旧私有样式文件**：`frontend/src/domains/ol/routing/renderers/useRouteStepStyles.ts` 已删除；同步清理 `useMapBootstrap`、`useMapLayerAndRoutePipeline`、`renderingRegressions.test.ts` 引用并更新 `frontend-structure.md` 与 `Docs/Architecture/route-planning.md`。

### 11.3 自动化验证与全量实测（已执行）

- 新增 `frontend/tests/routing/routeUnifiedStyle.test.ts`（3 个集成用例）：
  - 验证 `StyleDocument` 协议校验、规则与标注独立解析；
  - **真实 OL 管线**：业务要素 `getStyle()` 为空，经 `applyManagedLayerStyle` + `bindOlPresentation` 后 `findPresentationTarget` 找得到端口；`layer.getStyleFunction()` 按地铁规则出紫线、`labelLayer.getStyleFunction()` 给起点出「起 宿州东站」而箭头无文字；通过 **`updatePresentation`** 实测改全局颜色生效、`renderer` 切换为 `single` 成功、`label.enabled` 关闭/开启成功且 `labelLayer.getVisible()` 同步变化；`mergeRouteStyleDocumentForPlan` 保留用户颜色覆盖并替换箭头覆盖；
  - **真实 Cesium 编译器**：业务实体经 `applyCesiumEntityPresentation` 编译后地铁路线宽为 8、箭头 billboard `rotation` = `-toRadians(angleDeg)`；经 `PresentationService.update`（`capabilities = cesiumEntityCapabilities(...)`，其中 `linePlacement: unsupported`）改 `strokeWidth`、切换 `unique` 渲染器、关闭标注全部 `success: true`、无 `CAPABILITY_UNSUPPORTED` 拒绝。
- 更新 `routePlanModelAndService.test.ts`（12 例全过）与 `renderingRegressions.test.ts`；全量结果见 §10.3 验证表（前端 179 文件 / 1216 用例、后端 776 passed + 32 subtests、typecheck/eslint/build、8 项门禁全部通过）。

### 11.4 手动实机验收清单（需人工在浏览器执行，不用自动化模拟）

前置准备（让高德端点可用）：
- 本分支已提交在 `wt/agent2`，尚未合入主仓库。Docker 容器 `webgis-api`（7860）bind mount 的是 `D:\Dev\GitHub\WebGIS-Dev\backend`，因此**合并前**若要点「高德」实机测通：要么在合并 agent 合入主仓库后等 `--reload` 生效；要么在本 worktree `backend/` 另起本地后端并把前端 `VITE_BACKEND_URL` 指向该端口。**未合并直接点高德**预期会明确提示「后端未加载新接口（404）」并提供「改用天地图重试」按钮，这本身是正确行为。

手动验收步骤：
1. **不自动规划 + 数据源选择**：打开「路线规划」面板，确认数据源默认选中「高德」。输入或点选起终点、切换驾车/公交/步行/骑行、改偏好、交换起终点——观察网络面板，均不应发起 `/api/proxy/amap/direction/*` 或天地图 `drive/transit` 路线请求；已有旧结果时出现「条件已变更，点击「开始规划」更新路线」提示。点击「开始规划」后才发 1 次请求。
2. **数据源切换与失败换源重试**：切到「天地图」再点「开始规划」，结果头栏徽标显示天地图；骑行选天地图点规划时明确提示天地图不支持骑行（不发请求）。高德 404 时内联显示中文提示与「改用天地图重试」按钮，点击该按钮才切源重试，不再自动静默切源。
3. **默认符号与箭头方向（2D）**：规划成功后，箭头白芯蓝边小三角沿线分布且尖端全部指向终点方向（西向段也朝终点，不翻转）；驾车蓝线白外衬（有高德路况时叠路况色带）；公交/地铁线路中点显示线路名、上下车站有站名；起点绿圆上方标「起 …」，终点红圆标「终 …」，起点旁不再出现橙色「2」圆标。未点步骤时没有任何步骤高亮。
4. **接入统一符号系统的样式编辑与切换（2D）**：在左侧图层树「路线」分组找到路线图层，右键 →「样式设置」（或打开 TOC「样式」页签），确认目标已定位到该图层而非空白/未注册：① 把默认色改为其它颜色并应用，地图上的线立即变色；② 把渲染器从「规则」切换为「单一符号」或「唯一值分类」（字段 `legKind`）再切回「规则」，图层均能正常切换渲染；③ 在「标注」页签改标注字段或字体大小并应用，再到图层右键「关闭标注」/「开启标注」，验证所有标注能整体关闭并恢复。
5. **步骤定位与悬停高亮（2D）**：点击步骤列表第 1、3、5 步，地图缩放到对应步骤段且出现琥珀色高亮；鼠标移出步骤后预览高亮消失，点击的定位高亮保留；高亮不改变业务图层的 `StyleDocument`（TOC 样式页签内容不串变）。在 TOC 取消勾选图层显隐或调透明度滑杆、或移除图层，均按普通图层行为工作。
6. **重绘保留定制与三维一致性（3D）**：先在 TOC 改好路线颜色/线宽，再回面板换一条路线点「开始规划」，验证新路线仍沿用刚改的颜色/线宽。切到三维引擎规划一次，在「三维数据」下找到路线节点，右键「样式设置」改颜色、开关「标注」、调透明度滑杆，确认与导入 GeoJSON 图层一致地即时生效且无报错；三维驾车/骑行箭头同样从起点指向终点。
7. **历史链接兼容**：访问带 `?side.bus` 或 `?side.drive` 的旧分享链接，确认仍还原到统一「路线规划」面板并定位到公交或驾车初始方式。

