# 路线规划途经点仅显示最后一个与避让区域不显示修复

> **日期与时间**：2026-12-26（18:15+08:00）
> **状态**：已完成（8/8 仓库门禁 + 前端 typecheck / eslint / routing vitest 9 文件 66 用例 / build 全绿；全量 vitest 188/189 文件、1293/1294 通过，唯一失败用例为新测试缺 `map.getView` 桩，补齐后 `tests/routing` 全部通过；包体积变化已观测记录未改基线；严格保留既有暂存区，未 git add / commit / push）
> **关联范围**：`frontend/src/domains/ol/routing/{model/routePlan.ts, renderers/useRouteInputOverlay.ts, components/RoutePlannerPanel.{ts,vue}}`、`frontend/src/domains/ol/composables/{useMapEventHandlers.ts, useMapLayerAndRoutePipeline.ts}`、`frontend/src/domains/ol/components/MapContainer.ts`、`frontend/src/domains/common/portrayal/routeDocument.ts`、`frontend/src/domains/common/shell/SidePanel.{ts,vue}`、`frontend/src/domains/cesium/composables/draw/{cesiumRoutePlan.ts, useCesiumRouteRendering.ts}`、`frontend/src/domains/cesium/components/CesiumContainer.ts`、`frontend/src/app/{HomeView.{ts,vue}, composables/useHomeLayerAndMapRouting.ts}`、`frontend/src/locales/{zh-CN,en-US}/misc.ts`、`Docs/Guide/frontend-structure.md`、`frontend/tests/routing/*`

---

## 1. 用户现象与验收标准

用户反馈两个 Bug：
1. **「途径点为什么只在地图上显示最后一个？每添加一个途径点就消失了，只显示了最后一个？」**
2. **「避让区域也没有显示在地图上，没有区域符号，没有位置」**

验收标准：
1. 添加多个途经点（无论是地图选点还是地名搜索）时，地图实时显示全部途经点（1..N）及序号/名称标注；删除、调序、交换起终点、清空时同步更新；规划成功后不出现预规划点与路线图层途经点双标叠字，编辑变脏或规划失败后立即恢复显示。
2. 避让区域在绘制草稿阶段即显示带序号顶点（1 点起可见）、2 点连虚线、≥3 点半透明草稿面；完成绘制或文本粘贴后以红色斜线阴影填充 + 红色虚线边界 + 面内「避让区域 N」胶囊标注常驻地图（规划前后均可见，便于直观核对绕行结果）；文本粘贴及点击已添加区域芯片自动定位到目标多边形；撤销、取消、删除、切换方式或数据源时实时同步。
3. 二维 OpenLayers 与三维 Cesium 同签名支持 `syncRouteOverlays(state, options?)`，2D↔3D 切换后自动重放当前状态。
4. 严格保留既有暂存区（不执行 `git add`/`commit`/`push`/`reset`），不改版本号，遵守域隔离、`CesiumContainer.ts` `<700` 行及 UI 约定（无 hex、无原生 `<select>`、无数字 `z-index`、触屏 ≥40px）。

---

## 2. 根因分析

1. **途经点只显示最后一个**：
   - `RouteWaypointEditor.ts` 每次地图选点固定调用 `startPointPick('waypoint')`；
   - `useMapEventHandlers.ts` 的 `singleclick` 处理器在写入新点前会遍历 `busPickSource` 删除全部 `busPickType === 'waypoint'` 的要素，导致每添加一个途经点上一个就被删掉，且用绿色 `styles.busStart` 渲染、无序号/地址标注；
   - 通过地名搜索添加的途经点从未渲染到地图，删除/调序/清空也无法清理旧绿点。
2. **避让区域完全不在地图显示**：
   - `RoutePlannerPanel.ts` 的 `avoidPolygons` 和 `avoidDraft` 仅存于组件响应式状态，没有任何图层或 Cesium 实体承载；
   - 绘制过程中每次点击传入固定 `'avoid-area'`，同样在 `busPickSource` 中互相覆盖，既看不到草稿顶点/边线/面，也看不到已添加或文本粘贴的区域符号与位置。

---

## 3. 架构设计与模块规划

引入声明式输入叠加层同步通道 `syncRouteOverlays(state, options?)`（OL 与 Cesium 双端同签名，沿用 `drawRoutePlan` / `previewRouteStep` 既有桥接链路）：

1. **选点层止血**（`useMapEventHandlers.ts`）：仅 `pickType === 'start' || pickType === 'end'` 操作 `busPickSource`；`'waypoint'` / `'avoid-area'` 等类型直接 resolve 坐标，不再写互相覆盖的临时绿点。
2. **统一数据契约**（`routePlan.ts` + Cesium 侧本地镜像 `cesiumRoutePlan.ts`）：新增 `RouteOverlayWaypoint`、`RouteOverlayAvoidPolygon`、`RouteOverlaysState`。
3. **统一符号规则**（`routeDocument.ts`）：在 `buildPointRules()` 的 `route-stop` 规则之前新增 `route-waypoint` 专用规则（琥珀色填充点 + 白描边 + 标注），使规划后途经点与预规划叠加点视觉一致。
4. **OL 叠加层渲染器**（新建 `useRouteInputOverlay.ts`）：
   - 纯函数 `buildRouteInputOverlayFeatures(state)` 生成 `avoidFeatures` 与 `pointFeatures`；
   - 样式全部经 `createStyleDocument` + `resolvePresentation` + `compileOlGeometry` + `compileOlLabelAuto` 编译并按键缓存（`avoid-polygon` 红色斜线填充+虚线边+胶囊标注；`avoid-draft-*` 橙红草稿与序号顶点；`waypoint` 琥珀色点+胶囊标注）；
   - 双非 TOC 临时图层：`avoidOverlayLayer`（`Z_BAND.DATA + 295`，路线主线之下）与 `pointOverlayLayer`（`Z_BAND.DATA + 315`，路线与 `BUS_PICK` 之上）；支持 `focusCoords` 平滑定位与 `clearRouteOverlays()`。
5. **Cesium 叠加层支持**（`useCesiumRouteRendering.ts` + `CesiumContainer.ts` 仅增 2 行）：
   - 维护独立 `overlayEntities`，`syncRouteOverlays` 渲染贴地避让面/边/中心标签、草稿面/线/序号顶点、琥珀色途经点与标签；支持 `focusCoords` 飞抵；`reset()` 一并清理。
   - `PendingPickSession.type` 放宽为 `string`。
6. **跨层桥接**（`useMapLayerAndRoutePipeline.ts` → `MapContainer.ts` / `CesiumContainer.ts` → `useHomeLayerAndMapRouting.ts`（缓存 `latestRouteOverlays` 并监听 2D↔3D 与 Cesium 引用变化自动重放）→ `HomeView.{ts,vue}` → `SidePanel.{ts,vue}` → `RoutePlannerPanel.{ts,vue}`）。
7. **面板同步时机**（`RoutePlannerPanel.{ts,vue}`）：
   - 途经点在驾车模式且未处于「已有最新规划结果且未变脏」时展示（避免与路线层叠字），避让区域与草稿在高德驾车模式下始终展示；
   - 在 `onWaypointsChange` / `swapPoints` / `setMode` / `setProvider` / `startAvoidDraw`（每次落点）/ `undoAvoidVertex` / `cancelAvoidDraw` / `finishAvoidPolygon` / `removeAvoidPolygon` / `addAvoidFromText`（附 `focusCoords`）/ `startPlan`（成功隐藏预规划点、失败恢复）/ `onBeforeUnmount`（清空）统一触发同步；
   - 已添加避让区域芯片改为按钮，点击 `focusAvoidPolygon(index)` 定位到该区域。
8. **i18n 与测试**：补齐 `avoidOverlayLabel` / `avoidFocusHint` 中英文键；新增 `frontend/tests/routing/routeInputOverlay.test.ts` 并扩展 `routePlannerPanelPreference.test.ts`；同步 `Docs/Guide/frontend-structure.md`。

---

## 4. 改动文件清单

- **选点层与统一符号规则**
  - `frontend/src/domains/ol/composables/useMapEventHandlers.ts`：`singleclick` 仅在 `pickType === 'start' || pickType === 'end'` 时读写 `busPickSource`，不再写入互相覆盖的 `'waypoint'` / `'avoid-area'` 绿点。
  - `frontend/src/domains/common/portrayal/routeDocument.ts`：在 `route-stop` 之前新增 `route-waypoint` 专用规则（琥珀色填充点 + 白描边 + 标注），与预规划途经点视觉一致。
- **叠加层模型与双端渲染器**
  - `frontend/src/domains/ol/routing/model/routePlan.ts`：新增 `RouteOverlayWaypoint`、`RouteOverlayAvoidPolygon`、`RouteOverlaysState`。
  - `frontend/src/domains/ol/routing/renderers/useRouteInputOverlay.ts`（新建）：纯函数 `buildRouteInputOverlayFeatures` + `createRouteInputOverlay`（双非 TOC 图层：`avoidOverlayLayer` `Z_BAND.DATA + 295`、`pointOverlayLayer` `Z_BAND.DATA + 315`；红色斜线填充避让面、橙红草稿面/线/序号顶点、琥珀色途经点胶囊标注；支持 `focusCoords` 平滑定位与清空）。
  - `frontend/src/domains/cesium/composables/draw/cesiumRoutePlan.ts`：本地镜像声明 `RouteOverlaysState`（遵守域隔离）。
  - `frontend/src/domains/cesium/composables/draw/useCesiumRouteRendering.ts`：`PendingPickSession.type` 放宽为 `string`；新增 `overlayEntities` / `clearOverlays()` / `syncRouteOverlays()`（贴地避让面/边/标签、草稿面/线/序号顶点、琥珀色途经点与标签、支持 `focusCoords` 飞抵）；`reset()` 一并清理。
  - `frontend/src/domains/cesium/components/CesiumContainer.ts`：新增 2 行透传声明与绑定 `syncRouteOverlays`（保持 `<700` 行）。
- **跨层桥接与面板联动**
  - `frontend/src/domains/ol/composables/useMapLayerAndRoutePipeline.ts`、`frontend/src/domains/ol/components/MapContainer.ts`：实例化并暴露 `routeInputOverlay.syncRouteOverlays`。
  - `frontend/src/app/composables/useHomeLayerAndMapRouting.ts`、`frontend/src/app/HomeView.{ts,vue}`、`frontend/src/domains/common/shell/SidePanel.{ts,vue}`：缓存 `latestRouteOverlays` 并监听 `[is3DMode, cesiumContainerRef]` 切换后自动重放，透传 `syncRouteOverlays` 至 `RoutePlannerPanel`。
  - `frontend/src/domains/ol/routing/components/RoutePlannerPanel.{ts,vue}`：在途经点增删/调序/交换、模式/数据源切换、避让区域草稿绘制（逐点）/撤销/取消/完成/删除/粘贴（带 `focusCoords`）、`startPlan` 成功（隐藏预规划途经点避免叠字、保留避让区域）与失败（恢复）、卸载（清空）全部节点同步；已添加避让区域芯片改为可点击 `focusAvoidPolygon` 定位按钮（触屏 `≥40px`）。
  - `frontend/src/locales/{zh-CN,en-US}/misc.ts`：新增 `routing.avoidOverlayLabel`、`routing.avoidFocusHint`。
- **文档与测试**
  - `Docs/Guide/frontend-structure.md`：登记 `useRouteInputOverlay.ts`。
  - `frontend/tests/routing/routeInputOverlay.test.ts`（新建，5 用例）：OL 要素构建（空状态/多途经点/闭合避让面/草稿 1-2-3 点）、`routeDocument` `route-waypoint` 规则、`useMapEventHandlers` 仅起终点写 `busPickSource`、Cesium `syncRouteOverlays` 与 `reset()` 清理。
  - `frontend/tests/routing/routePlannerPanelPreference.test.ts`（扩至 10 用例）：覆盖连续添加 3 个途经点全量推送、交换反转、草稿逐点推送、撤销/完成、文本粘贴与芯片定位 `focusCoords`、规划成功隐藏预规划点并保留避让区、变脏恢复、切源/切模式显隐。

---

## 5. 实测验证结果

### Automated Verified（最后一次代码编辑后实跑）

- **仓库门禁 8/8 PASS**（退出码 0）：结构树（前端 1053/1053，989 唯一；后端 205/205；TODO 46/46）、文档、配置登记、域依赖（TOTAL 0）、Vue 范式（91 组件）、UI 约定（z-index 0/0、原生 `<select>` 0/0、内联 `<svg>` 12/12、hex 169 ≤ 基线 172）、版本一致（`V3.7.57`）、架构门禁（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）。
- **前端**（`frontend/`）：
  - `npm run typecheck`：PASS（0 错误）。
  - `npx eslint src tests/routing --max-warnings=0`：PASS（修改测试桩后再次跑 `tests/routing/routeInputOverlay.test.ts` 亦为 0 error / 0 warning）。
  - 全量 `npx vitest run`：修复 `routeInputOverlay.test.ts` 缺 `map.getView` 测试桩前 **188/189 文件、1293/1294 用例通过**（唯一失败为该测试桩）；补齐后重跑 `npx vitest run tests/routing`：**9 文件 / 66 用例全部通过**。
  - `npm run build`：PASS（5112 modules transformed，11.07s）。
- **`CheckBundleBudget.py`（观测记录，未改基线）**：FAIL — `cesium_container_gzip_kb` 186.93 vs 186.20（`+0.73`）、`home_view_gzip_kb` 205.92 vs 203.81（`+2.11`，因 `useRouteInputOverlay.ts` 随 `useMapLayerAndRoutePipeline.ts` 静态打入 `HomeView`）、`entry_closure_gzip_kb` 85.43 vs 85.36（`+0.07`）、`entry_js_gzip_kb` 23.87 vs 23.81（`+0.06`）、`landing_view_gzip_kb` 14.20 vs 14.20（`+0.00`）。

### Needs Real-Device / Manual Verification

- 浏览器 2D 与 3D 实机验证：
  - 驾车连续通过地图选点与搜索添加 3 个以上途经点：确认全部保留且带「途经 n · 地址」标注，删除/调序/交换/清空实时更新，规划成功后无双标叠字且编辑参数后立即恢复；
  - 高德驾车避让区域：地图点击第 1 点即出序号顶点、2 点虚线、3+ 点草稿面，撤销/取消/完成实时更新；完成后红色斜线填充面 + 虚线边 +「避让区域 n」胶囊标注常驻地图（规划后可直观核对路线绕行）；文本粘贴与点击芯片平滑定位；2D↔3D 切换后叠加层自动重放；
  - 触屏端确认避让区域芯片定位按钮与删除按钮高度均 ≥40px。

---

## 6. 遗留与风险

1. `home_view_gzip_kb`（`+2.11 kB`）与 `cesium_container_gzip_kb`（`+0.73 kB`）源于新增双端叠加层渲染逻辑静态挂入管线；后续若要压回包体积预算，可把 `useRouteInputOverlay.ts` 改为在首次收到非空 `state` 时动态 `import()`。本次未改动基线文件。
2. 未执行 `git add` / `commit` / `push`，原有暂存区保持不变，提交前请连同本次新增/修改文件一并核对暂存。
