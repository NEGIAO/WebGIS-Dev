# 路线规划双源能力对齐：多方案策略族、方案标签、天地图位掩码与高德扩展参数

> **日期与时间**：2026-12-26（17:40+08:00）
> **状态**：已完成（前一会话 17:20 中断后由本 session 接手补齐；门禁 8/8 + 后端 792 passed / 44 subtests + 前端 typecheck / eslint / vitest 186 文件 1269 用例 / build 全绿；包体积门禁为既有漂移已取证未改基线；未 commit / 未 push / 未部署）
> **关联范围**：`frontend/src/domains/ol/routing/model/routePlan.ts`、`services/{amapDirection,tiandituDirection}.ts`、`utils/driveXmlParser.ts`、`components/RoutePlannerPanel.{ts,vue}`、`frontend/src/locales/{zh-CN,en-US}/misc.ts`、`backend/api/amap_direction.py`、`backend/tests/test_amap_direction_proxy.py`、`frontend/tests/routing/*`

---

## 1. 任务目标与验收标准

用户反馈「三个偏好没区别、高德只给一条路线、和手机 App 结果不一样」，并要求**前端面板与后端两种 API 都兼容，尽可能发挥 API 能力、不浪费**。目标：

1. **高德多方案**：驾车默认改用 **10~20 多方案策略族**（官方明确「高德地图 APP 策略也包含在内，强烈建议从此策略之中选择」），一次请求拿回多条可选路线；方案卡片显示高德自带的 `path.strategy` 标签（速度最快 / 费用最低 …），与手机一致。
2. **天地图能力不浪费**：驾车暴露其原生 3 种 style（0 最快 / 1 最短 / 2 避开高速），公交改用**位掩码 `linetype`**（第 0/1/2/3 位 = 较快捷 / 少换乘 / 少步行 / 不坐地铁），并提供「多类型」一次取回 4 组结果；`resultCode` 1~6 给出可读原因；步骤补 `streetNames` 道路名。
3. **面板与两家 API 兼容**：偏好选项按「交通方式 × 数据源」动态给出该服务商**真正支持**的偏好，切换数据源/方式时自动回落到该组合的默认偏好；高德独有能力（车辆类型 `cartype`、轮渡 `ferry`、夜班车 `nightflag`）仅在高德源下展示，天地图下隐藏。
4. **保持既有约定**：仍为**手动规划**（改参数不发请求，只标记「条件已变更」）；严格单源（不静默跨源）；不新增依赖、不改版本号、不 commit / 不 push。
5. 门禁 8/8 + 后端 `pytest` + 前端 `typecheck` / `eslint` / `vitest` / `build` 全绿。

---

## 2. 现状 / 根因与影响模块分析（已实测取证）

### 2.1 高德：策略族选错导致「只有一条」

官方文档（developer.amap.com 路径规划，2026-02-02 版）：

- `strategy` **0~9 仅返回一条**路径；**10~20 返回多条**，「高德地图 APP 策略也包含在内，强烈建议从此策略之中选择」；
- 10 = App 默认（躲避拥堵 + 路程较短 + 省时）、11 = 三条（时间最短/距离最短/躲避拥堵，官方建议用 10 代替）、12 躲避拥堵、13 不走高速、14 避免收费、15~18 组合、19 高速优先、20 躲避拥堵&高速优先；
- 0~9 单条：0 速度优先、1 费用优先、**2 常规最快（综合距离/耗时，非「距离最短」）**、3 不走快速路、4 躲避拥堵、5 多策略（不固定 1~3 条）、6~9 组合。

面板现状 `RoutePlannerPanel.ts` 的 `STRATEGY_OPTIONS.drive = {0:'fast', 2:'shortest', 4:'avoidCongestion'}` —— 全落在单条族，且标签把 2 说成「距离优先」（实为常规最快）。

**实测（项目自有高德 key，开封→北京）**：strategy 0 / 2 / 4 / 5 **返回同一条**（654,323 m / 24,267 s / 过路费 295 / 14 灯 / 24 步）；strategy 10 / 11 / 12 / 19 **各返回 3 条**（654 km·24,275 s、673 km·24,782 s、709 km·26,224 s）；短途郑州→开封 strategy 10 也是 3 条（其中一条 `path.strategy=费用最低`、0 过路费）。→ 「三种模式没区别」属实，根因是策略族选错。

后端 `amap_direction.py` 的 `strategy: int = Query(default=0, ge=0, le=9)` 会把 ≥10 直接 422，必须放宽。

另：切换偏好**不会自动重规划**（V3.7.55 起手动规划），需点「开始规划」——这是用户「看起来没区别」的第二个原因，保持不变但需在交付说明里讲清。

### 2.2 天地图：linetype 语义用错 + 多结果能力被浪费

官方文档（lbs.tianditu.gov.cn/server/drive.html、bus.html）：

- 驾车 `style` 默认 0：**0 最快路线、1 最短路线、2 避开高速、3 步行**；另支持 `mid` 途经点；
- 公交 `lineType`：**按位判断规划类型，以支持同时获取多种规划结果**——第 0 位较快捷、第 1 位少换乘、第 2 位少步行、第 3 位不坐地铁；`results[]` 每个对象对应一种请求类型，`lines` 最多 5 条；`resultCode` 0 正常 / 1 找不到起点 / 2 找不到终点 / 3 规划失败 / 4 起终点 200 m 内不规划 / 5 500 m 内返回线路 / 6 参数错误。

现状问题：`TRANSIT_LINETYPE_BY_STRATEGY = {0:'1', 2:'2', 3:'3', 5:'4'}` 把位掩码当序号用（`3` 实际是「较快捷+少换乘」，且从未用到 8=不坐地铁）；`DRIVE_STYLE_BY_STRATEGY` 注释把 style 2 写成「躲避拥堵」（实为避开高速）；`resultCode` 非 0 只在 `results` 非数组时才报错，1/2/3/4/6 的原因被吞掉；步骤未取 `streetNames` 道路名。

**实测（项目自有天地图 tk）**：`linetype=1/2/4/8` 各返回 1 组（`lineType` 分别为 1/2/4/8，每组 5 条）；**`linetype=15` 返回 4 组 × 5 条**；`type=busplan` 与 `busline` 均可；驾车 style 0/1/2 结果确实不同（开封→北京 654.45 km / 650.28 km / 697.67 km）；示例 `segmentType=3` 对应地铁。

### 2.3 影响模块

服务层（两家映射与解析）、统一模型（新增偏好与标签字段）、面板（选项与新控件、方案卡片标签）、i18n、后端参数校验与单测。

---

## 3. 方案对比与选定方案

| 问题 | 方案 | 结论 |
|---|---|---|
| 偏好模型 | A. 继续用高德 strategy 数值，天地图做隐式映射；B. 引入**与服务商无关的偏好 ID**，各服务层各自映射，面板按「方式 × 数据源」只展示该源支持的偏好 | **B**（避免给天地图硬套高德语义，选项与能力一一对应） |
| 高德多方案 | A. 并发 3 次请求（0/2/4）合并；B. 单次请求 strategy=10（App 默认多方案族） | **B**（1 次配额、官方推荐、返回即多条） |
| 天地图多方案 | A. 并发 3 个 style；B. 公交用位掩码 `linetype=15` 一次取 4 组（驾车仍单 style） | **B**（1 次请求拿到多类型结果，不额外消耗配额） |
| 方案标签 | A. 面板按耗时/距离自行推断；B. 高德用上游 `path.strategy` 原文，天地图用 `lineType` 位掩码由面板按 i18n 渲染 | **B**（不臆造，上游语义优先） |
| 高德扩展参数 | A. 不暴露；B. 暴露 `cartype` / `ferry` / `nightflag`（仅高德源显示） | **B**（用户要求「别浪费 API 能力」） |
| 途经点 | 高德 `waypoints`(≤16) / 天地图 `mid` | **本次不做**（面板起终点结构需重做，属独立需求；已在 §6 记录） |

**实施要点**：

1. `model/routePlan.ts`：新增 `RoutePreferenceId`（default / fastest / shortest / avoidCongestion / noHighway / avoidToll / highwayFirst / quick / cheapest / lessTransfer / lessWalk / noSubway / multi）与 `ROUTE_PREFERENCES[mode][provider]` 选项表 + `defaultRoutePreference()`；`RoutePlan` 增 `label?`（上游标签原文）与 `tiandituLineType?`（位掩码）；`RoutePlanRequest` 增 `preference?` / `cartype?` / `ferry?` / `nightflag?`（保留 `strategy` 兼容旧调用）。
2. `amapDirection.ts`：偏好 → strategy 映射（驾车 default 10 / avoidCongestion 12 / noHighway 13 / avoidToll 14 / highwayFirst 19；公交 quick 0 / cheapest 1 / lessTransfer 2 / lessWalk 3 / noSubway 5；不支持的偏好回落到该方式默认值）；透传 `cartype` / `ferry`（驾车）、`nightflag`（公交）；`plan.label = path.strategy`。
3. `tiandituDirection.ts`：偏好 → style（fastest 0 / shortest 1 / noHighway 2）与 linetype 位掩码（quick 1 / lessTransfer 2 / lessWalk 4 / noSubway 8 / multi 15）；多组结果合并为多方案（按耗时升序、上限 8 条）并带 `tiandituLineType`；`resultCode` 1/2/3/4/6 显式报错、5 视为正常；步骤 `road` 取 `streetNames` / `linkStreetName`；旧 `strategy` 映射保留给未传 `preference` 的调用。
4. `driveXmlParser.ts`：`DriveSegment` 增 `streetNames` / `linkStreetName`。
5. 面板：`preference` 状态 + 按「方式 × 数据源」的选项；切换时回落默认；高德专属控件（车辆类型 / 轮渡 / 夜班车）仅高德源显示；方案卡片名称优先用 `label`（或 `tiandituLineType` 的 i18n 标签），其余指标不变；**仍为手动规划**。
6. i18n（zh-CN / en-US）：`routing.preference.*`、`routing.preferenceLabel`、`routing.cartype*`、`routing.ferry*`、`routing.nightflag*`、`routing.tdtLineType.*`；移除不再使用的 `routing.strategy.*`（确认无其它引用）。
7. 后端：驾车 `strategy` 放宽到 `0..20`，新增 `cartype`(0..2) / `ferry`(0..1)；公交新增 `nightflag`(0..1)；docstring 按官方两族语义订正（含「2 = 常规最快」）。
8. 测试：后端补 strategy 边界与新参数透传/校验；前端补偏好映射、方案标签、天地图位掩码多组与 resultCode 分支；更新受影响的既有用例。

### 3.1 接手盘点（17:22+08:00）与补充设计（先改本文档，再改代码）

**中断点盘点**（`git status` + mtime + 逐文件阅读确认，前一会话改动均保留，不回滚）：

- **已完成部分**：`routePlan.ts`（`RoutePreferenceId` / `ROUTE_PREFERENCES` / `defaultRoutePreference` / `supportsRoutePreference` / `label` / `tiandituLineType` / 新请求字段）；`amapDirection.ts` 主体（偏好→strategy、`label`、`cartype`/`ferry`/`nightflag` 透传）；`tiandituDirection.ts` 主体（偏好→style / linetype 位掩码、多组展开 + 按耗时排序 + 上限 8 + `tiandituLineType`、`resultCode` 非 0/5 报错、`streetNames` 取 `road`）；`driveXmlParser.ts`（`streetNames` / `linkStreetName`）；`RoutePlannerPanel.{ts,vue}` 主体（偏好选项、`preference` 回落、高德专属控件与显隐、方案卡名称优先级）；zh-CN / en-US `routing` i18n 键替换（`strategy`/`strategyLabel` 已移除，全仓 grep 零残留引用）。
- **未完成部分**：
  1. 后端 `backend/api/amap_direction.py` **完全未改**：驾车 `strategy` 仍为 `le=9`（前端传 10~19 会被 422！），无 `cartype` / `ferry` / `nightflag`；后端单测未补。
  2. 前端与后端测试**一个未写、未跑任何门禁 / typecheck / pytest / build**；日志 §4/§5/§6 未回填。
- **接手复核发现的额外缺陷 / 边界（必须在本次一并修掉）**：
  1. **天地图公交真实响应语义与旧解析冲突**（接手后实测 `type=busplan` 北京市内 OD，非文档推测）：
     - `segmentTime` 单位是**分钟**（例：`segmentDistance=810m, segmentTime=3`；`60m` 步行 `segmentTime=2`），旧代码当秒累加 → **总耗时被缩小 60 倍**、排序失真。
     - `segmentLine` 数组里的多个元素是**同起讫的可替代平行线路**（实测 `segmentType=2` 同一段内 item0=`运通126路`、item1=`375路`，起讫坐标完全相同），**不是顺序衔接的子段**！旧代码把 `lineItems` 全部拼接 → 几何折返、距离与耗时翻倍。正确做法：只取 `lineItems[0]` 作为代表线路。
     - `segmentType=4` 是**换乘段**（实测 `from=建国门站, to=建国门站`、`segmentDistance=''`、`segmentTime=2~6` 分钟、`lineName` 是**下一段**线路名）：不应单独生成一条腿（旧逻辑会把它画成 110m 的「地铁」腿），应把其换乘耗时累加进相邻（下一条）腿时长并计入总耗时。
     - 环线方向异常时上游会返回**负值** `segmentDistance=-11693.78`、`segmentTime=-1`（但 `linePoint` 173 点几何正常）：必须非负消毒——距离 ≤0 时用折线 Haversine 长度兜底；时长 ≤0 时按方式速度估算（步行 75 m/min、地铁 35 km/h、公交 20 km/h，下限 60 s），杜绝负距离/负耗时进入排序。
     - `segmentType`：实测 `1=步行`（`lineName=''`）、`2=公交`、`3=地铁/轨道`、`4=换乘段`；`kind` 判定改为 `segmentType===1 → walk`、`segmentType===3 || SUBWAY_PATTERN → subway`、其余非换乘 → `bus`；线路名兼容 `item.lineName`（实测字段）与官方文档的 `item.segmentName`（兜底）。非数组但为单对象的 `segmentLine` 也应包成 `[obj]`（旧回退 `toText(segment.segmentLine)` 会产出 `"[object Object]"`）。
     - `step.stopCount` 补 `max(0, round(segmentStationCount) - 1)`（与高德 `viaStops.length`「中间站数」口径一致，避免面板恒显示「途经 0 站」）。
  2. **天地图驾车分段拼接兜底的距离/耗时**：当走 `pickTiandituDriveLine` 分段拼接分支且 `<distance>`/`<duration>` 缺失或为 0 时，`leg.distance`/`leg.duration` 回落为各步骤距离/时长之和，避免非直线但 0 m / 0 分钟的误导摘要。
  3. **高德旧 `strategy` 数值兼容路径加范围夹取**：未传 `preference` 的旧调用若传越界 `strategy`，前端夹取到驾车 `0..20` / 公交 `0..5`，避免后端 422。
  4. **面板边界修补**：
     - `retryWithOtherProvider` 原实现直接改 `selectedProvider.value`，**漏调 `syncPreference()`**（如高德 `avoidToll` 失败后换天地图，偏好停在不受支持项）；改为走 `setProvider(other)` 再 `startPlan()`。
     - `setPreference` 增加 `supportsRoutePreference` 守卫；`setCartype`/`setFerry`/`setNightflag` 只接受合法枚举值。
     - 偏好标签精简为 ≤4 个汉字（`default` → 「推荐」/`Recommended`，`multi` → 「多类型」/`All types`，与高德 App 用词一致），避免「推荐（多方案）」「多类型（4 种全取）」在窄侧栏溢出；`.rp-strategy` 加 `flex-wrap: wrap` 防 5 个标签在窄容器横向溢出。触屏 ≥40px 高度已由 `tool-panel-theme.css` 全局 `@media (pointer: coarse) .panel-tab { min-height: 40px }` 覆盖。
  5. **后端参数校验方式**：`cartype`/`ferry`/`nightflag` 用 `Optional[int] = Query(default=None, ge=..., le=...)`，HTTP 层越界由 FastAPI 返回 **422**；显式传入时加入 `upstream_params` 透传，未传时不带该键（保持上游默认与旧请求形态）。为兼容既有单测直接 `await proxy_...(省略新参数)` 时默认值是 `Query` 描述符对象的情况，用 `isinstance(v, int) and not isinstance(v, bool)` 提取并做二次范围校验（直接协程调用越界抛 400）。后端新增基于 `TestClient` + `dependency_overrides[require_api_access_or_guest]` 的真实 HTTP 422/200 边界测试。同时订正 `amap_direction.py` 顶部「对方 include 本模块路由」过时注释与公交 `strategy` 文档（官方现行值为 0/1/2/3/5，未列 4）及驾车 0~9 / 10~20 两族完整说明。

---

## 4. 改动文件清单（实施后回填）

> 说明：本任务与上一任务（`2026-12-26-route-planner-prefix-v4-tianditu-empty.md`，已在暂存区）有部分文件重叠；以下为本任务完成后工作区的最终职责归属。原有暂存状态未改动（部分重叠文件在 git 中呈 `MM`：暂存区是上一任务快照，工作区叠加本任务改动），未执行任何 `git add` / `commit` / `push`。

- **模型与前端服务**
  - `frontend/src/domains/ol/routing/model/routePlan.ts`：新增 `RoutePreferenceId` / `ROUTE_PREFERENCE_IDS` / `isRoutePreferenceId` / `ROUTE_PREFERENCES`（按「方式 × 数据源」声明支持项）/ `defaultRoutePreference` / `supportsRoutePreference`；`RoutePlan` 增 `label?`、`tiandituLineType?`；`RoutePlanRequest` 增 `preference?` / `cartype?` / `ferry?` / `nightflag?`（保留 `strategy` 兼容旧调用）。
  - `frontend/src/domains/ol/routing/services/amapDirection.ts`：偏好→strategy 映射（驾车走 10/12/13/14/19 多方案族、公交 0/1/2/3/5，不支持偏好回落默认）；`plan.label = path.strategy`；驾车透传 `cartype`/`ferry`、公交透传 `nightflag`；未传 `preference` 的旧数值 `strategy` 夹取到 0..20 / 0..5 防 422。
  - `frontend/src/domains/ol/routing/services/tiandituDirection.ts`：偏好/旧 strategy → style（0/1/2）与 `linetype` 位掩码（1/2/4/8/15，订正旧 `3→3`、`5→4` 误用）；`resultCode` 1/2/3/4/6 可读报错、0/5 放行；多组展开合并（`tiandituLineType`、按耗时升序、上限 8、id 唯一）；驾车步骤 `road` 取 `streetNames || linkStreetName`，`distance/duration` 缺失时按步骤汇总兜底；**公交真实响应语义修正**（`segmentLine` 只取首条平行替代线、`segmentTime` 分钟→秒、`segmentType=4` 换乘段不单独成腿且耗时并入下一段、`segmentType=3` 判地铁、负 `segmentDistance`/`segmentTime` 用折线长度与速度估算消毒、`segmentStationCount-1` 填 `stopCount`、单对象 `segmentLine` 兼容）。
- **前端面板与文案**
  - `frontend/src/domains/ol/routing/components/RoutePlannerPanel.ts`：`preference` / `cartype` / `ferry` / `nightflag` 状态与 setter（带合法性与支持性守卫）；`preferenceOptions` 按「方式 × 数据源」计算；切换方式/数据源 `syncPreference` 回落；高德专属控件 `showAmapDriveExtras` / `showAmapTransitExtras` 仅在对应源+方式显示；`planCards` 名称优先级 `label → tiandituLineType 位掩码 i18n 标签 → summary`；`startPlan` 传 `preference` 与扩展参数（仍手动规划）；`retryWithOtherProvider` 改为走 `setProvider` 保证换源同步回落偏好。
  - `frontend/src/domains/ol/routing/components/RoutePlannerPanel.vue`：偏好组绑定 `preferenceOptions` / `preference` / `setPreference`（`aria-label` 用 `routing.preferenceLabel`）；新增车辆类型、轮渡、夜班车三组 `.rp-provider-select` 分段按钮（仅对应高德源显示）；`.rp-strategy` 加 `flex-wrap: wrap` 与 `min-width: 0` 防 5 个标签窄栏溢出；触屏 ≥40px 由全局 `.panel-tab` 规则覆盖。
  - `frontend/src/locales/zh-CN/misc.ts` / `en-US/misc.ts`：新增 `routing.preferenceLabel`、`routing.preference.*`（13 项，`default` 精简为「推荐」/`Recommended`，`multi` 精简为「多类型」/`All types`）、`cartype*`、`ferry*`、`nightflag*`、`tdtLineType.*`；移除已无引用的 `routing.strategyLabel` 与 `routing.strategy.*`（全仓 grep 确认 0 引用）。
- **后端**
  - `backend/api/amap_direction.py`：驾车 `strategy` 放宽 `ge=0, le=20`，新增 `cartype`（0..2）/`ferry`（0..1）；公交新增 `nightflag`（0..1）；三者均 `Query(default=None, ge/le)`——显式传入才写入 `upstream_params`（保持未传时上游默认与旧请求形态），新增 `_optional_upstream_int` 兼容直接协程调用省略参数（`Query` 描述符对象）并对直接调用越界抛 400；订正 `strategy` 两族官方文档（含「2 = 常规最快非距离最短」）、公交官方值 `0/1/2/3/5`、模块顶部并列挂载说明。
- **测试（新增 / 扩充）**
  - `backend/tests/test_amap_direction_proxy.py`：新增 `DirectionExtendedParamsTests`（透传/省略不传/直接协程越界 400）与 `DirectionHttpBoundaryTests`（`TestClient` + `dependency_overrides` 实测 `strategy` 0/10/20→200、-1/21→422，`cartype`/`ferry`/`nightflag` 边界 422），并订正文件头第 5 条过时说明。
  - `frontend/tests/routing/routePreferenceMapping.test.ts`（新增，11 用例）：偏好模型矩阵、高德偏好→strategy / 多路径 `label` / `cartype`/`ferry`/`nightflag` 作用域 / 旧 strategy 夹取、天地图 style/linetype 位掩码（含旧 strategy 订正）/`resultCode` 1/2/3/4/5/6 / 多组排序截断 id 唯一 / 真实公交分段语义（平行替代线、分钟转秒、换乘段合并、负值消毒、`segmentType=3` 地铁、`stopCount`）/ 单对象 `segmentLine`。
  - `frontend/tests/routing/routePlannerPanelPreference.test.ts`（新增，5 用例）：面板偏好随方式/数据源回落与守卫、高德专属控件显隐、专属参数枚举守卫、方案卡名称优先级、`startPlan` 请求参数与手动规划约束、`retryWithOtherProvider` 换源偏好同步。
- **文档**
  - `Docs/Guide/frontend-structure.md` / `backend-structure.md`：同步 routing 目录与 `amap_direction.py` / `test_amap_direction_proxy.py` 说明文字（仅注释描述，文件名与结构未变）。
  - 本日志。未改动版本号（保持 `V3.7.57`）、`README.md`、`CHANGELOG.md`、依赖与锁文件、`routePlanner.ts` 严格单源策略。

---

## 5. 实测验证结果（实施后回填）

### Automated Verified（最后一次代码编辑后实跑，退出码 0）

- **仓库门禁 8/8 PASS**（仓库根目录依次实跑）：
  - `CheckStructureTree.py --quiet`：前端树 1049/1049（985 唯一）漏登 0 / 幽灵 0 / 漂移 0；后端 205/205；TODO 索引 46 漏索引 0。
  - `CheckDocumentation.py --quiet`：PASS。
  - `CheckConfigRegistry.py -q`：全部通过。
  - `CheckDomainDeps.py frontend/src`：common→ol 0、common→cesium 0、cesium→ol 0、ol→cesium 0、TOTAL 0。
  - `CheckVueParadigm.py frontend/src`：90 个组件全部通过。
  - `CheckUiConventions.py`：通过（z-index 0/0、`<select>` 0/0、内联 svg 12/12、hex 169 < 基线 172）。
  - `CheckVersionConsistency.py`：`OK V3.7.57`（未改版本号）。
  - `CheckArchGuardrails.py --quiet`：`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`。
- **后端**（`backend/`，`--frozen` 未动 `uv.lock`）
  - `uv run --frozen pytest -q`：**792 passed, 44 subtests passed**（上一任务基线为 785 passed / 32 subtests → 净增 7 用例 + 12 子用例）。
  - `uv run --frozen python scripts/check_app_import.py`：`import app 通过`；`路由断言通过（共 148 条，无 /proxy/* 与 /tiles/* 瓦片中转）`。
- **前端**（`frontend/`）
  - `npm run typecheck`：PASS。
  - `npx eslint src --max-warnings=0`：PASS（0 problem；未用 `npm run lint` 的 `--fix` 避免卷入无关文件）。
  - `npx vitest run`：**186 文件 / 1269 用例全部通过**（上一任务基线 184 文件 / 1253 用例 → 净增 2 文件 / 16 用例，与新增测试数精确一致）。
  - `npm run build`：PASS（5107 modules transformed；构建脚本未产生未预期 git diff）。
- **`CheckBundleBudget.py`：FAIL —— 既有基线漂移，非本任务引入**：实测 `entry_closure 85.43 vs 85.36 (+0.07)`、`entry_js 23.87 vs 23.81 (+0.06)`、`home_view 203.86 vs 203.81 (+0.05)`，`cesium_container` 与 `landing_view` `+0.00`。与上一任务在干净 HEAD 上用 `git stash` 实测的同量级失败（`+0.07 / +0.07 / +0.05~0.06`）完全一致；本任务面板代码经 `registerDomainPanelLoader` 动态导入，不在入口 chunk。**未**更新基线。

### 真实上游抽检验证（非 mock，仅打印非密钥事实）

- **天地图驾车 XML**（开封→郑州，`style=1`）：`<simple><item>` 实测含 `streetNames`、`linkStreetName`、`lastStreetName` 等标签；首段 `streetNames=''`、`linkStreetName='集英街'` → 证明 `streetNames || linkStreetName` 兜底取值确有必要且字段命中。
- **天地图公交**（北京 OD，`linetype=15`）：返回 4 组（`lineType` 1/2/4/8）× 5 条；实测确认 `segmentTime` 为分钟、`segmentLine` 多元素为平行替代线（`运通126路`/`375路` 同起讫）、`segmentType=4` 为同站换乘段（`segmentDistance=''`）、环线 `segmentDistance=-11693.78` / `segmentTime=-1` 但 `linePoint` 173 点正常 —— 全部已转化为服务层消毒规则与单测夹具。
- **高德 `/v3/direction/driving` 直连上游**（Web 服务 key）：
  - `strategy=10` → `status=1`，返回 **3 条** `paths`（上游标签 `速度最快` ×3）；
  - `strategy=14&cartype=1&ferry=1` → `status=1`，返回 **3 条** `paths`（标签 `费用最低` ×3）→ 证明 `10~20` 多方案族与 `cartype`/`ferry` 同传上游兼容，且后端放宽到 `0..20` 后即可用。

### Needs Real-Device / Manual Verification（未在浏览器实机点验）

1. **必须先重启/重新部署后端，高德多方案才在线上生效**：线上 HF Space 仍是旧后端（`strategy le=9`），未部署前前端传 `strategy=10/12/13/14/19` 会被线上后端 **422**（面板会内联报错并提供「改用天地图重试」）。本地重启后端即可立即可用。
2. **面板交互实机检查**（本地起后端 + 前端 dev）：
   - 驾车·高德：5 个偏好（推荐/躲避拥堵/不走高速/避免收费/高速优先）+ 车辆类型 + 轮渡；点击「开始规划」一次返回多条卡片（标题为上游策略标签，距离/耗时/过路费不同）。
   - 驾车·天地图：3 个偏好（最快/最短/不走高速），无车辆类型/轮渡控件；style 0/1/2 切换后点「开始规划」路线有差异，步骤显示道路名。
   - 公交·天地图：含「多类型」与「不乘地铁」；`linetype=15` 一次取回多组标签（较快捷 / 少换乘 / 少步行 / 不坐地铁），按耗时排序且不超过 8 条；地铁段显示中间站数；总耗时包含换乘耗时。
   - 公交·高德：含「最经济」等 5 个策略 + 夜班车开关；天地图下这些高德专属控件隐藏。
   - 改任一参数只出现「条件已变更」提示、不自动发请求；失败后「改用另一源重试」会切源、回落该源默认偏好并立即重规划；窄侧栏（≤320px）与触屏（≥40px 按钮高度）下 5 个偏好标签不横向溢出。

---

## 6. 遗留与风险（实施后回填）

1. **后端部署依赖（最重要）**：前端已按 10~20 多方案族与扩展参数发请求，线上生效以 HF Space 后端更新为前提（本次未 push、未部署）。本地使用必须重启本地 FastAPI。
2. **手动规划保持不动**：修改偏好/方式/数据源/车辆类型等只标「条件已变更」，需再点「开始规划」——这是 V3.7.55 起的既定交互，用户感知「切换没反应」时需说明先点按钮。
3. **上游标签原文特性（实测）**：高德 `path.strategy` 在同一 strategy 族的多条结果里**可能给出相同文案**（实测 `strategy=10` 三条均为「速度最快」、`strategy=14` 三条均为「费用最低」），但各条的距离/耗时/过路费/红绿灯不同，卡片序号与指标仍可区分；且该标签是上游中文原文，英文界面下也按方案 B「上游语义优先」原样展示（不臆造英文翻译映射）。`plan.summary`（各腿摘要）保留在模型中未删，后续若需副标题可直接取用。
4. **天地图公交耗时为上游估算口径**：`segmentTime` 分钟包含上游估算的候车/步行折算（如 60m 出站步行给 2 分钟），并非纯在途行驶时间；`segmentType=4` 换乘段不单独成腿而并入相邻腿时长，因此地铁腿的展示时长会包含换乘耗时（总行程耗时准确），属预期取舍。上游负 `segmentDistance`/`segmentTime` 为上游环线数据缺陷，已做非负几何/速度估算兜底。
5. **天地图驾车部分长途 OD 上游空体**：沿用上一任务的显式报错（不再画起终点假直线）+「改用高德重试」按钮，本任务未改变该策略。
6. **未暴露项**：天地图驾车 `mid` 与高德 `waypoints`（≤16 途经点）本次明确不做（需重做起终点面板结构，见 §3 表）；`cartype` 新能源牌照限行等更细参数未展开。
7. **既有门禁基线未动**：包体积门禁入口/首页既有漂移（+0.05~0.07 kB）与 UI hex 棘轮可收紧项（172→169）均非本任务范围，未改基线文件。
8. **诊断副作用**：接手复核时为读取运行时 `map-tokens` 共新签发 4 个访客会话（`POST /api/auth/guest/session`，4h TTL，noconsume）；消耗约 3 次天地图 `transit`、1 次天地图 `drive` 配额（浏览器直连天地图），并用上游 key 直连测试 2 次高德 `/v3/direction/driving`（不消耗本站用户配额）。
