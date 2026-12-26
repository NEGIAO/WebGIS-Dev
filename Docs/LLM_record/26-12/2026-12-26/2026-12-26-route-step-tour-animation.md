# 导航步骤逐步演示动画（自动顺序播放 + 地图平滑缩放移动 + 2D/3D 联动）

> **日期与时间**：2026-12-26（18:35+08:00）
> **状态**：已完成（8/8 仓库门禁 + 前端 typecheck / eslint / 全量 vitest 190 文件 1304 用例 / build 全绿；包体积变化已观测记录未改基线；严格保留既有暂存区，未 git add / commit / push）
> **关联范围**：`frontend/src/domains/ol/routing/{composables/useRouteStepTour.ts, renderers/useRouteStepInteraction.ts, components/RoutePlannerPanel.{ts,vue}}`、`frontend/src/domains/cesium/{composables/draw/useCesiumRouteRendering.ts, components/CesiumContainer.ts}`、`frontend/src/app/{HomeView.ts, composables/useHomeLayerAndMapRouting.ts}`、`frontend/src/locales/{zh-CN,en-US}/misc.ts`、`Docs/Guide/frontend-structure.md`、`frontend/tests/routing/{routeStepTour,routePlannerPanelPreference}.test.ts`

---

## 1. 用户诉求与验收标准

用户希望在「导航步骤」内部添加一个功能：**按顺序从步骤 1 到步骤结束（起点 → 终点）自动演示整个导航步骤，类似动画，配合 `MapContainer` 自动进行视图缩放和移动，并可做合理优化。**

验收标准：
1. 在「导航步骤」卡片顶部提供控制条：播放/暂停/继续/重新演示主按钮、上一步、下一步、停止重置、倍速切换（`0.75×` / `1×` / `1.5×` / `2×` 循环切换，播放中即时生效），激活或完成后展示进度条、当前步数与步骤摘要。
2. 播放时按步骤 1..N 顺序自动推进，根据路段距离与倍速自适应飞行时长与停留时长（且 `dwellMs >= flyDurationMs + 450`）；遇无几何步骤不抛错中断，高亮条目后平滑推进。
3. **2D OpenLayers**：先取消上一段未结束的动画避免快切卡顿，使用舒缓视野留白缩放定位当前路段，并经 `requestAnimationFrame` 驱动经 `compileOlGeometry` 编译的蓝白导航光标沿当前步骤折线按弧长平滑移动；暂停时冻结光标，停止时清理高亮与光标。
4. **3D Cesium**：按倍速调节飞行时长并在活动步骤中点叠加蓝白贴地导航标记点；支持 `{ clear: true }` 清理活动实体。
5. 播放中列表自动 `scrollIntoView` 跟随并屏蔽鼠标悬停预览；手动点击步骤/上一步/下一步自动暂停并跳转；切方案、改参数、重新规划、卸载均通过单调序号令牌立即停止计时与动画，零泄漏。
6. 严格保留既有暂存区（不执行 `git add`/`commit`/`push`/`reset`），不改版本号，`CesiumContainer.ts` 保持 `<700` 行，无 `#hex` / emoji / 原生 `<select>` / 数字 `z-index`，触屏按钮 `>=40px`。

---

## 2. 模块设计与关键细节

1. **纯逻辑状态机 `frontend/src/domains/ol/routing/composables/useRouteStepTour.ts`**（无 OL/Cesium 依赖）：
   - `TOUR_SPEEDS = [0.75, 1, 1.5, 2]`、`computeStepTimings(distanceMeters, speed)`；
   - `useRouteStepTour({ getSteps, onEnterStep, onPause, onStop, onComplete })`：管理 `status`（`idle | playing | paused | completed`）、`speed`、`currentIndex`、单调 `tourSeq` 令牌与 `timerId`；提供 `startOrResume` / `togglePlay` / `pause` / `stop` / `stepPrev` / `stepNext` / `jumpTo` / `cycleSpeed` / `dispose`。
2. **2D OL `useRouteStepInteraction.ts`**：
   - 新增纯函数 `interpolateProjectedPolyline(coords, progress)` 按累计弧长插值；
   - `cursorStyles` 由统一符号系统编译，随 `highlightLayer` 渲染 `hlKind === 'cursor'`；
   - `zoomToRouteStep(stepIndex, options)` 支持 `{ tour, duration, dwellMs, pauseCursor, clear }`，取消上段动画并驱动光标 RAF 动画。
3. **3D Cesium `useCesiumRouteRendering.ts` & 透传链路**：
   - `flyToSphere(sphere, durationSec)` 可调时长；`zoomToRouteStep(stepIndex, options)` 支持 `{ tour, duration, pauseCursor, clear }` 并在 `tour` 时叠加导航标记点；
   - `CesiumContainer.ts`（原地修改 2 行，0 新增行数）、`useHomeLayerAndMapRouting.ts`、`HomeView.ts` 透传 `options` 参数。
4. **面板 UI `RoutePlannerPanel.{ts,vue}`**：
   - 新增 `.rp-tour` 控制条与 `.rp-tour-progress` 进度栏，步骤项加 `:data-step-index` 与播放态样式，支持自动滚动跟随；联动 `selectPlan` / `markInputsChanged` / `startPlan` / `onBeforeUnmount` 自动止停/销毁。
5. **i18n 与测试**：补齐 `routing.tour.*` 中英文键；新增 `frontend/tests/routing/routeStepTour.test.ts` 并扩展 `routePlannerPanelPreference.test.ts`；同步 `Docs/Guide/frontend-structure.md`。

---

## 4. 改动文件清单

- `frontend/src/domains/ol/routing/composables/useRouteStepTour.ts`（新建）：纯 Vue 响应式逐步演示状态机（`TOUR_SPEEDS = [0.75, 1, 1.5, 2]`、`computeStepTimings` 自适应飞行与停留时长、`tourSeq` 单调令牌、自动顺序推进/暂停/继续/上下步/跳转/倍速循环/停止/销毁、无几何步骤不中断）。
- `frontend/src/domains/ol/routing/renderers/useRouteStepInteraction.ts`：新增纯函数 `interpolateProjectedPolyline`（按累计弧长插值）；`zoomToRouteStep(stepIndex, options)` 支持 `{ tour, duration, dwellMs, pauseCursor, clear }`，取消上段视图动画、采用舒缓视野留白并用 `requestAnimationFrame` 驱动经 `compileOlGeometry` 编译的蓝白光标沿折线滑行。
- `frontend/src/domains/cesium/composables/draw/useCesiumRouteRendering.ts`：`flyToSphere` 支持可变 `durationSec`；`zoomToRouteStep(stepIndex, options)` 支持 `{ tour, duration, pauseCursor, clear }`，演示模式叠加蓝白贴地导航标记点并随切步/停止清理。
- `frontend/src/domains/cesium/components/CesiumContainer.ts`（原地改 2 行，0 新增行数，保持 `<700` 行）、`frontend/src/app/composables/useHomeLayerAndMapRouting.ts`、`frontend/src/app/HomeView.ts`：透传 `options` 参数至双端 `zoomToRouteStep`。
- `frontend/src/domains/ol/routing/components/RoutePlannerPanel.{ts,vue}`：在「导航步骤」区块顶部新增 `.rp-tour` 演示控制条（播放/暂停/继续/重新演示、上一步、下一步、停止、倍速循环）及进度条与步骤摘要；播放时自动 `scrollIntoView` 跟随并屏蔽鼠标悬停预览；切方案/改参数/重新规划/卸载自动停止或销毁；触屏按钮 `>=40px`，零 `#hex`。
- `frontend/src/locales/{zh-CN,en-US}/misc.ts`：新增 `routing.tour.*` 中英文文案。
- `Docs/Guide/frontend-structure.md`：登记 `useRouteStepTour.ts` 并更新 `useRouteStepInteraction.ts` 描述。
- `frontend/tests/routing/routeStepTour.test.ts`（新建，6 用例）与 `frontend/tests/routing/routePlannerPanelPreference.test.ts`（扩至 12 用例）。

---

## 5. 实测验证结果

### Automated Verified（最后一次代码编辑后实跑，退出码 0）

- **仓库门禁 8/8 PASS**：结构树（前端 1054/1054，990 唯一；后端 205/205；TODO 46/46）、文档、配置登记、域依赖（TOTAL 0）、Vue 范式（91 组件）、UI 约定（z-index 0/0、原生 `<select>` 0/0、内联 `<svg>` 12/12、hex 169 ≤ 基线 172）、版本一致（`V3.7.57`）、架构门禁（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）。
- **前端**（`frontend/`）：
  - `npm run typecheck`：PASS（0 错误）。
  - `npx eslint src tests/routing --max-warnings=0`：PASS（0 error / 0 warning）。
  - `npx vitest run`：**190 文件 / 1304 用例全部通过**。
  - `npm run build`：PASS（8.96s）。
- **`CheckBundleBudget.py`（观测记录，未改基线）**：FAIL — `cesium_container_gzip_kb` 187.05 vs 186.20（`+0.85`，本次新增 `+0.13`）、`entry_closure_gzip_kb` 85.44 vs 85.36（`+0.08`）、`entry_js_gzip_kb` 23.88 vs 23.81（`+0.07`）、`home_view_gzip_kb` 206.49 vs 203.81（`+2.68`，本次新增 `+0.60`）、`landing_view_gzip_kb` 14.20 vs 14.20（`+0.00`）。

### Needs Real-Device / Manual Verification

- 在 2D 与 3D 浏览器页面实测一条多步骤路线：点击「逐步演示」观察自动从步骤 1 平滑缩放/移动至终点、2D 蓝白光标沿路段滑行、3D 标记点叠加与视角飞行、列表中步骤自动滚动高亮；验证暂停/继续/上一步/下一步/停止/倍速切换（`0.75×`/`1×`/`1.5×`/`2×`）；确认触屏按钮高度 `>=40px` 且窄侧栏控制条换行整齐。

---

## 6. 遗留与风险

1. 本次新增的演示控制与动画逻辑按计划未动包体积基线（`home_view_gzip_kb` 较上轮 `+0.60 kB`、`cesium_container_gzip_kb` `+0.13 kB`）。
2. 3D Cesium 侧目前在活动步骤中点叠加蓝白贴地标记点并随倍速飞行定位；若后续需要与 2D 一致的连续沿线移动光标，可在 `useCesiumRouteRendering.ts` 基于 `SampledPositionProperty` 或 RAF 增量更新标记位置。
3. 未执行 `git add` / `commit` / `push`，原有暂存区保持不变。
