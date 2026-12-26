# 移除路径规划全部直线兜底，无真实线路时使用全局 message 提醒

> **日期与时间**：2026-12-26（18:27+08:00）
> **状态**：已完成（8/8 仓库门禁 + 前端 typecheck / eslint / 全量 vitest 189 文件 1297 用例 / build 全绿；包体积门禁未改基线已观测记录；保留既有暂存区，未 git add / commit / push）
> **关联范围**：`frontend/src/domains/ol/routing/{model/routePlan.ts, services/{amapDirection,tiandituDirection}.ts, components/RoutePlannerPanel.ts}`、`frontend/src/locales/{zh-CN,en-US}/misc.ts`、`frontend/tests/routing/{routePlanModelAndService,routePreferenceMapping,routePlannerPanelPreference}.test.ts`

---

## 1. 用户诉求与验收标准

用户反馈：**「我发现有直线兜底，如果没有线路就 message 提醒，不要用直线兜底，没有意义」**。

验收标准：
1. 模型层与两家服务商解析层**绝不为缺失或单点几何伪造起终点直线或站间直线示意**。
2. 当上游返回无路线、无真实线路几何、或高德跨城公交包含无几何铁路段时，丢弃残缺/无几何方案；若最终无任何完整可绘制方案，抛出清晰可读的错误原因。
3. `RoutePlannerPanel` 接入 `@common/shell/useMessage`，在缺起终点、号牌不完整、规划超时、无路线/无真实线路几何、绘制失败、步骤定位失败等场景通过 `message.warning(...)` 同步弹出全局提醒（并保留面板内 `errorMsg`）。
4. 清理 i18n 中「直线示意」文案残留；保持 `amapDirection.ts` / `tiandituDirection.ts` / `routePlan.ts` `<700` 行；不改版本号、保留既有暂存区、不执行 `git add`/`commit`/`push`/`reset`。

---

## 2. 全仓排查到的直线兜底清单

1. **`frontend/src/domains/ol/routing/model/routePlan.ts`**：`snapRouteEndpoints()` 在 `!result.length` 时直接返回 `[[start], [end]]`。
2. **`frontend/src/domains/ol/routing/services/amapDirection.ts`**：
   - `parseAmapPathPlan`（驾车/步行/骑行）：步骤无有效折线时（`leg.coords.length < 2`）伪造 `[[start], [end]]` 并标 `approximate = true`。
   - `parseAmapTransitPlan`（步行段）：无 `steps[].polyline` 时伪造 `[origin, destination]`。
   - `parseAmapTransitPlan`（公交/地铁段）：无 `busLine.polyline` 时伪造 `[leg.from.coord, leg.to.coord]`。
   - `parseAmapTransitPlan`（铁路段）：高德 v3 铁路段无几何，伪造 `[from.coord, to.coord]` 跨城直线并标 `approximate = true`。
3. **`frontend/src/domains/ol/routing/services/tiandituDirection.ts`**：
   - `requestTiandituTransit`：公交/地铁主干段（`segmentType === 2 || 3`）缺失 `linePoint` 时原逻辑静默跳过继续拼剩余腿，导致方案残缺或端点吸附拉出长直线。
4. **`frontend/src/domains/ol/routing/components/RoutePlannerPanel.ts`**：
   - 未接入 `useMessage()`，无路线/无真实线路几何时仅在侧栏内展示文字，没有全局 `message` 提醒。

---

## 3. 选定方案

1. `routePlan.ts`：`snapRouteEndpoints` 在 `result.length < 2` 时直接返回 `[]`。
2. `amapDirection.ts`：
   - `parseAmapPathPlan` 删除 `[start, end]` 兜底；无有效折线时保留空 `leg.coords`。
   - `parseAmapTransitPlan` 返回 `{ plan: RoutePlan | null; missingRailway: boolean; missingTransit: boolean }`：步行段删除 `[origin, destination]` 兜底；公交/地铁段从 `busLines` 优选首条有 `>=2` 点真实折线的线路，全无则标 `missingTransit = true`；铁路段删除 `[from, to]` 直线示意并标 `missingRailway = true`；若 `missingRailway || missingTransit || usableLegs.length === 0` 则返回 `plan: null`。
   - `requestAmapDirection`：公交分支过滤空方案，全空时按 `missingRailway` → `missingTransit || transits.length > 0` → 通用无方案抛出对应可读错误；驾车/步行/骑行分支过滤 `coords.length >= 2`，全空时按 `paths.length > 0` 抛「未返回可绘制的真实路线几何」或「未找到可用路线」。
3. `tiandituDirection.ts`：`segmentLine` 优先取首条有 `>=2` 点真实 `linePoint` 的项；仅 `segmentType === 1`（极短步行）缺几何时保留耗时跳过，`segmentType === 2 || 3` 主干段缺几何时丢弃当前残缺方案并标记；若最终 `plans.length === 0` 则按是否丢弃过残缺方案抛出明确错误。
4. `RoutePlannerPanel.ts`：注入 `useMessage()` 与 `notifyError(text)`，统一在各报错/无路线/无几何/超时/绘制失败/步骤定位失败分支同步触发 `message.warning(text)`；同步更新 `zh-CN/en-US` 的 `routing.approximateHint` 文案去掉直线示意措辞。
5. 单测：更新 `routePlanModelAndService.test.ts`、`routePreferenceMapping.test.ts`、`routePlannerPanelPreference.test.ts`，验证空几何不再返回直线、无真实几何/铁路段显式报错、全局 `message.warning` 被调用。

---

## 4. 改动文件清单

- `frontend/src/domains/ol/routing/model/routePlan.ts`：`snapRouteEndpoints` 传入 `<2` 点时返回 `[]`，不再伪造起终点直线。
- `frontend/src/domains/ol/routing/services/amapDirection.ts`：移除 `parseAmapPathPlan` 驾车/步行/骑行 `[start, end]` 兜底、`parseAmapTransitPlan` 步行 `[origin, destination]`、公交/地铁 `[from, to]` 及铁路 `[from, to]` 直线兜底；`busLines` 优选首条有真实折线的线路；存在无几何主干段/铁路段时返回 `plan: null`；全空时分别抛出铁路几何缺失、真实线路几何缺失或未找到可用路线等明确错误。
- `frontend/src/domains/ol/routing/services/tiandituDirection.ts`：公交 `segmentLine` 优选首条有真实折线的项；`segmentType === 2 || 3` 缺失 `linePoint` 时丢弃残缺方案（仅保留极短步行 `segmentType === 1` 耗时合并）；全空时抛出真实线路几何缺失或未找到可用公交方案错误。
- `frontend/src/domains/ol/routing/components/RoutePlannerPanel.ts`：接入 `useMessage()`，新增 `notifyError(text)`，在缺起终点、号牌不完整、规划超时、规划失败/无真实几何、绘制失败、步骤定位失败分支同步弹出全局 `message.warning(...)`。
- `frontend/src/locales/zh-CN/misc.ts`、`frontend/src/locales/en-US/misc.ts`：`routing.approximateHint` 移除「直线示意」措辞，改为「该段暂无线路几何」/「No line geometry for this leg」。
- `frontend/tests/routing/routePlanModelAndService.test.ts`、`routePreferenceMapping.test.ts`、`routePlannerPanelPreference.test.ts`：补齐空/单点 `snapRouteEndpoints`、高德驾车/步行/公交/铁路缺几何报错、混合保留完整方案、天地图公交主干段缺几何丢弃与极短步行耗时保留、以及面板 `message.warning` 提醒单测。

---

## 5. 实测验证结果

### Automated Verified（最后一次代码编辑后实跑，退出码 0）

- **仓库门禁 8/8 PASS**：结构树（前端 1053/1053，后端 205/205，TODO 46/46）、文档、配置登记、域依赖（TOTAL 0）、Vue 范式（91 组件）、UI 约定（z-index 0/0、原生 `<select>` 0/0、内联 `<svg>` 12/12、hex 169 ≤ 基线 172）、版本一致（`V3.7.57`）、架构门禁（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）。
- **前端**（`frontend/`）：
  - `npm run typecheck`：PASS（0 错误）。
  - `npx eslint src tests/routing --max-warnings=0`：PASS（0 error / 0 warning）。
  - `npx vitest run`：**189 文件 / 1297 用例全部通过**。
  - `npm run build`：PASS（5112 modules transformed，11.41s）。
- **`CheckBundleBudget.py`（观测记录，未改基线）**：FAIL — `cesium_container_gzip_kb` 186.92 vs 186.20（`+0.72`）、`entry_closure_gzip_kb` 85.43 vs 85.36（`+0.07`）、`entry_js_gzip_kb` 23.87 vs 23.81（`+0.06`）、`home_view_gzip_kb` 205.89 vs 203.81（`+2.08`）、`landing_view_gzip_kb` 14.20 vs 14.20（`+0.00`）（均系上一轮 `useRouteInputOverlay` 静态挂入管线，本次移除兜底后反而略降 `0.01~0.03 kB`）。

### Needs Real-Device / Manual Verification

- 在浏览器中实测高德跨城含铁路公交 OD、或上游缺失 `polyline`/`linePoint` 的响应场景：确认不再绘制任何直线，面板显示原因且全局 `message` 顶部弹出 warning 提醒。

---

## 6. 遗留与风险

1. 高德 v3 跨城公交铁路段上游本身不提供线路折线；按用户明确要求不再画站间直线示意，因此含铁路段的跨城方案会被过滤并在无其它公交方案时给出明确提示（建议改用驾车或其它数据源）。
2. `git add` / `commit` / `push` 均未执行，原有暂存区保留不动。
