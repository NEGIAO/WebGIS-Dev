# Cesium 起终点统一符号系统接入与逐步演示 SVG 交通工具图标

> **日期与时间**：2026-12-26（18:45+08:00）
> **状态**：已完成（8/8 仓库门禁 + 前端 typecheck / eslint / 全量 vitest 190 文件 1307 用例 / build 全绿；包体积变化已观测记录未改基线；严格保留既有暂存区，未 git add / commit / push）
> **关联范围**：`frontend/src/assets/icons/route-tour-{drive,bus,ride,walk}.svg`、`frontend/src/domains/common/portrayal/{routeTourIcons.ts,index.ts,routeDocument.ts}`、`frontend/src/domains/ol/routing/{model/routePlan.ts,renderers/useRouteInputOverlay.ts,renderers/useRouteStepInteraction.ts,components/RoutePlannerPanel.ts}`、`frontend/src/domains/ol/{composables/useMapLayerAndRoutePipeline.ts,components/MapContainer.ts}`、`frontend/src/domains/cesium/composables/draw/{cesiumRoutePlan.ts,useCesiumRouteRendering.ts}`、`Docs/Guide/frontend-structure.md`、`frontend/tests/routing/{routeInputOverlay,routeStepTour,routePlannerPanelPreference}.test.ts`

---

## 1. 用户诉求与问题根因

用户提出两项需求：
1. **缺陷修复（Cesium 3D 交互选点无地图标注）**：在 Cesium 三维场景下点击起终点取点按钮并在地图上拾取后，面板获得了经纬度与地址，但三维地球上没有任何起终点标注；需要修复并接入 Cesium 侧统一符号系统（`createRouteStyleDocument` + `applyCesiumEntityPresentation`）。
2. **逐步演示动画视觉升级**：当前演示动画使用蓝色圆点作为光标，希望替换为更生动形象的 SVG 交通工具图标（驾车汽车、公交/轨交客车、骑行自行车、步行行人徽章），并在移动时随路段方向自动旋转。

根因分析：
- `useCesiumRouteRendering.ts` 的 `startPointPick()` 只返回 `{ lng, lat }` 坐标，不创建任何实体；
- `RouteOverlaysState` 此前只含 `{ waypoints, avoidPolygons, avoidDraft }`，缺少 `start` 与 `end`；
- `useCesiumRouteRendering.ts` 的 `syncRouteOverlays()` 手工构造 Cesium 裸实体，未接入 `applyCesiumEntityPresentation` / `disposeCesiumEntityPresentation` 与 `createRouteStyleDocument()`，也没有对应的避让区/草稿/顶点规则；
- `RoutePlannerPanel.ts` 的 `enablePick()` 设置坐标后未清理旧地址，也未在逆地理编码异步完成后再次调用 `syncOverlays()` 刷新标注文字；
- `useRouteStepInteraction.ts` 与 `useCesiumRouteRendering.ts` 的演示光标均为静态圆点，且 Cesium 端没有沿折线插值动画与航向旋转。

---

## 2. 技术方案

1. **独立矢量 SVG 图标与公共注册表**：
   - 在 `frontend/src/assets/icons/` 下新增 4 个独立矢量 SVG 文件（`route-tour-drive.svg`、`route-tour-bus.svg`、`route-tour-ride.svg`、`route-tour-walk.svg`），白边高对比度、朝正北 `0°`，规避 `.vue`/`.ts`/`.css` 内联 `<svg>` 与 `#hex` 门禁限制；
   - 新增 `frontend/src/domains/common/portrayal/routeTourIcons.ts` 导出 `RouteTourIconSpec` 与 `getRouteTourIcon(kind)`（`walk` 保持正向不旋转，其余模式随航向旋转），并从 `index.ts` 重导出。
2. **统一路线表达文档与叠加层状态扩展**：
   - 在 `routeDocument.ts` 中新增 `route-avoid-polygon`（红斜线 `hatch` 填充 + 虚线描边 + 胶囊标注）、`route-avoid-draft`（橙色点线草稿）与 `route-avoid-draft-vertex`（白底橙圈顶点编号）规则（全用 `rgb`/`rgba`）；
   - 在 `routePlan.ts` 与 `cesiumRoutePlan.ts` 的 `RouteOverlaysState` 中镜像增加可选 `start` / `end`（`RouteOverlayEndpoint`）；
   - 在 `cesiumRoutePlan.ts` 新增纯函数 `interpolateCesiumStepCoord(coords, progress)` 计算弧长插值点与顺时针自北向航向角。
3. **Cesium 叠加层接入统一符号系统 + 动态 SVG 演示光标**：
   - `useCesiumRouteRendering.ts` 的 `syncRouteOverlays()` 改建带 `PropertyBag` 的业务实体（`start` / `end` / `waypoint` / `avoid-polygon` / `avoid-draft` / `avoid-draft-vertex`），统一调用 `applyCesiumEntityPresentation(C, viewer.entities, createRouteStyleDocument(), { entities: overlayEntities, scope: overlayScope, omitDisabledLabels: true })`；清理时先 `disposeCesiumEntityPresentation` 再删实体，杜绝派生描边/胶囊泄漏；
   - `zoomToRouteStep(stepIndex, options)` 在 `options.tour` 时经 `applyCesiumEntityPresentation` 编译 `BillboardGraphics` SVG 图标（**不传 `fillColor`**，避免 `cesiumEntityCompiler` 把多色 SVG 染成单色），并通过 `requestAnimationFrame` 驱动位置与考虑相机航向的 `rotation` 实时平滑移动。
4. **2D OpenLayers 叠加层补全起终点与防重 + SVG 演示光标**：
   - `useRouteInputOverlay.ts` 支持渲染 `start` / `end` 及其胶囊标注，并在同步/清空时顺带清空 `busPickSource`，避免与旧单点叠加重复；经 `useMapLayerAndRoutePipeline.ts` 和 `MapContainer.ts` 注入 `busPickSource`；
   - `useRouteStepInteraction.ts` 新增纯函数 `interpolateProjectedPolylineWithHeading`，使用 `getRouteTourIcon(legKind)` 编译并按 2° 量化缓存 SVG `Icon` 样式，随 RAF 更新坐标与航向角。
5. **面板联动**：
   - `RoutePlannerPanel.ts` 的 `buildOverlaysState()` 输出 `start` / `end`（已有规划且参数未改时隐藏以免与路线结果图层重复）；`enablePick()` 立即清旧地址并同步坐标标注，逆地理完成后校验点位未变更再回填地址并二次 `syncOverlays()`；逐步演示透传当前步骤 `legKind`。

---

## 3. 验收标准

1. Cesium 3D 下交互选定起终点、途经点、避让区与草稿后，全部通过 `applyCesiumEntityPresentation` + `createRouteStyleDocument()` 编译渲染；逆地理完成后标签自动更新为地址；重同步与 `reset()` 后实体集合归零无派生残留。
2. 2D 与 3D 逐步演示均渲染对应模式的彩色 SVG 交通工具图标（非单色染色，驾车/公交/骑行随航向旋转，步行保持正向），支持暂停/继续/停止彻底清理。
3. 8/8 仓库门禁脚本通过（含 `CheckStructureTree`、`CheckUiConventions`、`CheckDomainDeps`、`CheckArchGuardrails` 保持 `TS>700=23/23`），前端 `typecheck`、`eslint`、全量 `vitest` 与 `build` 全绿。
4. 严格保留既有暂存区，不执行 `git add` / `commit` / `push` / `reset`，不修改版本号与包体积基线。

---

## 4. 改动文件清单

- **独立矢量 SVG 图标（新建）**：
  - `frontend/src/assets/icons/route-tour-drive.svg`（驾车蓝色俯视小汽车，白边高对比，朝正北 0°）
  - `frontend/src/assets/icons/route-tour-bus.svg`（公交/轨交琥珀色俯视客车，白边高对比，朝正北 0°）
  - `frontend/src/assets/icons/route-tour-ride.svg`（骑行翠绿俯视自行车，白边高对比，朝正北 0°）
  - `frontend/src/assets/icons/route-tour-walk.svg`（步行青色正向圆章行人，不随航向旋转）
- **公共符号协议与注册表**：
  - `frontend/src/domains/common/portrayal/routeTourIcons.ts`（新建）与 `index.ts`（重导出）：导出 `RouteTourIconSpec` 与 `getRouteTourIcon(kind)`。
  - `frontend/src/domains/common/portrayal/routeDocument.ts`：新增 `route-avoid-polygon`（斜线 `hatch` 填充 + 虚线红边 + 胶囊标注）、`route-avoid-draft`（橙色点线草稿）与 `route-avoid-draft-vertex`（白底橙圈编号顶点）规则（全部 `rgb`/`rgba`）。
- **数据模型与纯函数**：
  - `frontend/src/domains/ol/routing/model/routePlan.ts` & `frontend/src/domains/cesium/composables/draw/cesiumRoutePlan.ts`：`RouteOverlaysState` 镜像扩展可选 `start` / `end`（`RouteOverlayEndpoint`）；`cesiumRoutePlan.ts` 新增纯函数 `interpolateCesiumStepCoord(coords, progress)`。
- **Cesium 渲染与统一符号接入**：
  - `frontend/src/domains/cesium/composables/draw/useCesiumRouteRendering.ts`（677 行，`<700`）：`syncRouteOverlays` 改为构建带 `PropertyBag` 的业务实体（`start` / `end` / `waypoint` / `avoid-polygon` / `avoid-draft` / `avoid-draft-vertex`）并经 `applyCesiumEntityPresentation(C, viewer.entities, createRouteStyleDocument(), { entities: overlayEntities, scope: overlayScope, omitDisabledLabels: true })` 编译，清理先调用 `disposeCesiumEntityPresentation`；`zoomToRouteStep` 的 `options.tour` 改用 `applyCesiumEntityPresentation` 编译彩色 SVG `BillboardGraphics`（带 `schemaVersion: 1` 且不传 `fillColor` 防单色染色），通过 `requestAnimationFrame` 驱动位置与考虑相机航向的旋转动画。
- **OpenLayers 渲染与去重**：
  - `frontend/src/domains/ol/routing/renderers/useRouteInputOverlay.ts`：新增 `start` / `end` 及其胶囊标注样式；修复 `compileOverlayStyles` 缺少 `schemaVersion: 1` 导致 `symbolOverrides` 被忽略的既有缺陷；同步/清空时顺带清空 `busPickSource` 防重复圆点。
  - `frontend/src/domains/ol/composables/useMapLayerAndRoutePipeline.ts` 与 `frontend/src/domains/ol/components/MapContainer.ts`：向 `createRouteInputOverlay` 透传 `busPickSource`。
  - `frontend/src/domains/ol/routing/renderers/useRouteStepInteraction.ts`：新增纯函数 `interpolateProjectedPolylineWithHeading`；演示光标改为按 2° 量化的 SVG `Icon` 样式缓存（补齐 `schemaVersion: 1`），随 RAF 更新坐标与航向角。
- **面板与文档/测试**：
  - `frontend/src/domains/ol/routing/components/RoutePlannerPanel.ts`：`buildOverlaysState()` 输出 `start` / `end`（已有规划且参数未改时隐藏）；`enablePick()` 立即清旧地址并同步坐标标注，逆地理返回后校验点位未变更再回填地址并二次 `syncOverlays()`；`onBeforeUnmount` 传 `start: null, end: null`；逐步演示透传当前步骤 `legKind`。
  - `Docs/Guide/frontend-structure.md`：登记 `assets/icons/*.svg`（4 个）与 `routeTourIcons.ts`。
  - `frontend/tests/routing/routeInputOverlay.test.ts`（6 用例）、`routeStepTour.test.ts`（7 用例）、`routePlannerPanelPreference.test.ts`（13 用例）：改用真实 `C.CustomDataSource` 校验 Cesium 编译与清理零泄漏，验证 OL/Cesium 彩色 SVG 图标、航向角插值与逆地理二次同步。

---

## 5. 实测验证结果

### 执行过程中发现并修复的问题

1. **`createStyleDocument` 缺少 `schemaVersion: 1` 导致 `symbolOverrides` 被静默忽略**：实测 `applyCesiumEntityPresentation` 与 `compileOlGeometry` 时发现 `documents.ts` 仅在 `input.schemaVersion === 1` 时读取 `input.symbolOverrides`，否则读取顶层字段；已在 `useCesiumRouteRendering.ts`、`useRouteStepInteraction.ts` 与 `useRouteInputOverlay.ts` 三处补齐 `schemaVersion: 1`。
2. **`routePlannerPanelPreference.test.ts` 浮点舍入断言**：`(114.223895).toFixed(5)` 在 IEEE-754 下为 `"114.22389"`，已修正断言预期。
3. **`routeStepTour.test.ts` Node 环境缺少全局 `Image`**：补充 `vi.stubGlobal('Image', ...)` 桩对象，使 `ol/style/Icon` 得以真实编译。

### Automated Verified（最后一次代码编辑后实跑，退出码 0）

- **仓库门禁 8/8 PASS**：
  - `CheckStructureTree.py`：`文档条目 1059(995 唯一) · 磁盘文件 1059(995 唯一) · 漏登记 0 · 幽灵条目 0 · 同名计数漂移 0`（PASS）
  - `CheckDocumentation.py`：`后端结构树 205/205 · TODO 索引 46/46`（PASS，回填本日志后已复跑）
  - `CheckConfigRegistry.py`：PASS
  - `CheckDomainDeps.py`：`TOTAL: 0`（PASS）
  - `CheckVueParadigm.py`：`范式化组件：91 个`，全部通过（PASS）
  - `CheckUiConventions.py`：`z-index 0/0 · <select> 0/0 · <svg> 12/12 · hex 169 ≤ 基线 172`（PASS）
  - `CheckVersionConsistency.py`：`V3.7.57` 一致（PASS）
  - `CheckArchGuardrails.py`：`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`（PASS；`useCesiumRouteRendering.ts` = 677 行，`CesiumContainer.ts` = 689 行未改）
- **前端检查**（`frontend/`）：
  - `npm run typecheck`：PASS（0 错误，生产代码未在修复后变动）
  - `npx eslint src tests/routing --max-warnings=0`：PASS（0 error / 0 warning）；修正测试桩后复跑 `npx eslint tests/routing --max-warnings=0`：PASS
  - `npx vitest run`：**190 文件 / 1307 用例全部通过**（EXIT 0）
  - `npm run build`：PASS（9.12s，生产代码未在修复后变动）
- **`CheckBundleBudget.py`（观测记录，未改基线）**：FAIL — `cesium_container_gzip_kb` 187.62 vs 186.20（`+1.42`）、`entry_closure_gzip_kb` 85.44 vs 85.36（`+0.08`）、`entry_js_gzip_kb` 23.88 vs 23.81（`+0.07`）、`home_view_gzip_kb` 208.60 vs 203.81（`+4.79`）、`landing_view_gzip_kb` 14.20 vs 14.20（`+0.00`）。

### Needs Real-Device / Manual Verification

- 在 Cesium 3D 模式下点击起终点十字取点按钮拾取地点：确认地球表面出现绿色起点圆点/标签与红色终点圆点/标签，且逆地理返回后标签由经纬度刷新为街道地址；验证途经点、红斜线避让区及草稿顶点样式与清理。
- 在 2D 与 3D 下分别开启驾车、公交、骑行、步行的「逐步演示」：确认彩色 SVG 交通工具图标在卫星底图/浅色底图上清晰可见、无单色染色；驾车/公交/骑行沿弯道正确朝向并随 3D 相机旋转保持对齐，步行图标保持正向不倒置；验证暂停/继续/停止与卸载彻底清理。

---

## 6. 遗留与风险

1. 本次新增 SVG 图标与 Cesium 统一编译逻辑后包体积有小幅增长（`home_view_gzip_kb` 206.49→208.60 kB、`cesium_container_gzip_kb` 187.05→187.62 kB），按约束未改动包体积基线。
2. 既有的 `useRouteStepInteraction.ts` 内部高亮线 `selectedStyles`/`previewStyles` 与 `useCesiumRouteRendering.ts` 的 `selectedStrokeColor()` 未在本次范围改动；如后续需让其 `strokeWidth` 严格按覆盖值生效，可同步检查 `schemaVersion: 1`。
3. 未执行 `git add` / `commit` / `push` / `reset`，原有暂存区保持完整不变。
