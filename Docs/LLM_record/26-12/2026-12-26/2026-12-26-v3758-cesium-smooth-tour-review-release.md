# V3.7.58：Cesium 平滑逐步演示动画修复、全量代码审查与发布文档更新

> **日期与时间**：2026-12-26（18:55+08:00）
> **状态**：已完成（8/8 仓库门禁 + `CheckBundleBudget.py` PASS + 前端 typecheck / eslint / 全量 vitest 190 文件 1309 用例 / layer-definitions / basemap-catalog / build 全绿 + 后端 `test_amap_direction_proxy.py` 31/31 通过 + §5.2 红线扫描仅已知误报）
> **关联范围**：`frontend/src/domains/cesium/composables/draw/{cesiumRoutePlan.ts,useCesiumRouteRendering.ts}`、`frontend/src/domains/ol/routing/{renderers/useRouteStepInteraction.ts,components/RoutePlannerPanel.ts,components/RouteWaypointEditor.ts}`、`frontend/src/app/data/landingConfig.ts`、`frontend/src/locales/core/{zh-CN,en-US}.ts`、`Docs/Architecture/route-planning.md`、`README.md`、`Docs/README_EN.md`、`Docs/Guide/CHANGELOG.md`、`Scripts/bundle-budget-baseline.json`、`frontend/tests/routing/{routeStepTour,routePlannerPanelPreference}.test.ts`

---

## 1. 任务目标与用户指令

用户明确指令：
1. **修复 Cesium 图标卡在中点不平滑移动的缺陷**：让 Cesium 侧彩色 SVG 交通工具图标在逐步演示时沿路线折线平滑移动并自动转向。
2. **全量代码审查与潜在缺陷修复**：对当前待提交工作区全部代码进行审查，修复发现的潜在缺陷并补回归测试。
3. **更新介绍文档与 Landing 页**：同步 `README.md`、`Docs/README_EN.md`、`LandingView`（`landingConfig.ts` + 双语 `core` 文案）、`Docs/Architecture/route-planning.md` 与 `Docs/Guide/CHANGELOG.md`，突出**高德 / 天地图双源 API 全功能实现**与**路线方案 2D/3D 逐步动画演示**两大亮点。
4. **整合发布 V3.7.58 并推送 GitHub**（用户本次明确授权 `git add -A`、`git commit` 与 `git push origin main`）。

---

## 2. 根因分析与代码审查发现

### 2.1 Cesium 演示图标只停留在路线中间、无平滑动画

- 原 `useCesiumRouteRendering.ts` 使用外部 `requestAnimationFrame` 每帧覆写 `cursorEntity.position = new C.ConstantPositionProperty(...)` 与 `billboard.rotation = new C.ConstantProperty(...)`：
  1. 频繁替换属性实例会不断触发 Cesium `definitionChanged` 与 `BillboardVisualizer` / `CLAMP_TO_GROUND` 重建；
  2. 当 `stepCoords` 不足 2 点时回退到中点静态坐标；
  3. 外部 RAF 与 Cesium 内部渲染循环相位不同步，且未申请连续渲染引用（`acquireContinuous`）；
  4. `ENABLE_REQUEST_RENDER_MODE` 为 `false` 但仍需兼容按需渲染与暂停冻结语义。
- **修复方案**：
  - 将纯缓动与时序函数（`easeInOutSine`、`computeCesiumTourTiming`、`computeCesiumTourProgress`）放入 `cesiumRoutePlan.ts`，确保 `useCesiumRouteRendering.ts` 保持 `<700` 行；
  - `useCesiumRouteRendering.ts` 改用 Cesium 原生帧同步动态属性 `CallbackPositionProperty(..., false)` + `CallbackProperty(..., false)`，叠加 `acquireContinuous(viewer, 'route-step-tour')` 与 `scene.postRender` 完成判定/自动释放；若 `stepCoords` 缺失则由 `positions` 反算经纬度作为 `animCoords`，避免卡在中点；`eyeOffset = (0, 0, -30)` 防止与高亮粗线发生深度闪烁；暂停时冻结 `frozenProgress` 并释放驱动，清理/停止/销毁时彻底解除订阅。
  - OL `useRouteStepInteraction.ts` 同步采用 `easeInOutSine` 缓动曲线，双端运动手感一致。

### 2.2 代码审查发现并一并修复的潜在缺陷

1. **`useRouteStepInteraction.ts`（`selectedStyles` / `previewStyles`）与 `useCesiumRouteRendering.ts`（`selectedStrokeColor`）缺少 `schemaVersion: 1`**：`documents.ts` 仅在 `schemaVersion: 1` 时读取 `symbolOverrides`，此前会静默忽略 `strokeWidth` 等覆盖值；统一补齐 `schemaVersion: 1`。
2. **`RoutePlannerPanel.ts` 的 `enablePick()` 互斥取消与避让绘制竞态**：用户切换起点/终点选点时旧 Promise 以「上一次选点已取消」reject，会误写入 `errorMsg` 并提前清空新 `pickMode`；新增 `endpointPickSeq` 单调序号、进入时先取消进行中的避让绘制、忽略取消类异常、卸载时递增序号作废挂起回调。
3. **`RouteWaypointEditor.ts` 的 `addViaMapPick()` 卸载后异步回填**：逆地理编码返回后未再次校验 `seq !== this.pickSeq`，组件卸载中可能向父级抛出过期 `change` 事件；补齐守卫。

---

## 3. 验收标准

1. Cesium `zoomToRouteStep(stepIndex, { tour: true, ... })` 使用动态 `CallbackPositionProperty` / `CallbackProperty` 随时间从起点平滑缓动移向终点并转向，`pauseCursor` 冻结位置，`clear` / `reset` 完整清理并释放 `acquireContinuous` 与 `postRender`。
2. `useCesiumRouteRendering.ts` 保持 `<700` 行，全仓 `TS>700=23/23`。
3. `README.md` 三处版本锚点 + `Docs/Guide/CHANGELOG.md` 顶部全部对齐 `V3.7.58`，版本演进表保持恒定 3 行。
4. `README.md`、`Docs/README_EN.md`、`LandingView` 与 `Docs/Architecture/route-planning.md` 均准确反映双源全功能 API 与 2D/3D 路线动画演示能力。
5. 8/8 仓库门禁、`npm run typecheck`、`npx eslint src tests/routing --max-warnings=0`、全量 `npx vitest run`、`npm run check:layer-definitions`、`npm run check:basemap-catalog`、`npm run build`、`CheckBundleBudget.py`（基线同步后）与后端 `test_amap_direction_proxy.py` 通过，且 §5.2 HF Space 红线扫描无真阳性命中。
6. 全量暂存、按规范提交 `V3.7.58` 并推送 `origin/main`。

---

## 4. 改动文件清单

- **Cesium 平滑逐步演示动画与纯函数拆分**：
  - `frontend/src/domains/cesium/composables/draw/cesiumRoutePlan.ts`：新增 `buildCesiumOverlayEntitySpecs`、`easeInOutSine`、`computeCesiumTourTiming`、`computeCesiumTourProgress`。
  - `frontend/src/domains/cesium/composables/draw/useCesiumRouteRendering.ts`（669 行，`<700`）：改用 Cesium 原生动态 `CallbackPositionProperty` / `CallbackProperty` + `acquireContinuous` + `scene.postRender` 实现帧同步沿线平滑移动、航向旋转与暂停冻结；`stepCoords` 缺失时由 `positions` 经 `cartesianToLngLat` 正确反算 `[lng, lat]` 兜底；`eyeOffset = (0, 0, -30)` 避免深度闪烁；修复 `selectedStrokeColor()` 缺少 `schemaVersion: 1` 及 `let entity: any;` 告警。
- **OpenLayers 缓动与审查修复**：
  - `frontend/src/domains/ol/routing/renderers/useRouteStepInteraction.ts`：补齐 `selectedStyles` / `previewStyles` 的 `schemaVersion: 1`；RAF 动画接入 `easeInOutSine` 缓动。
  - `frontend/src/domains/ol/routing/components/RoutePlannerPanel.ts`：新增 `endpointPickSeq` 单调序号、`enablePick()` 先取消进行中的避让绘制、忽略取消类异常、卸载递增序号防竞态。
  - `frontend/src/domains/ol/routing/components/RouteWaypointEditor.ts`：逆地理编码完成后校验 `seq !== this.pickSeq` 防卸载后发出过期 `change`。
- **文档、落地页、版本与基线同步**：
  - `frontend/src/app/data/landingConfig.ts`、`frontend/src/locales/core/{zh-CN,en-US}.ts`：升级 `feature6`（「双源全功能路径规划与动画演示」）双语文案与能力标签。
  - `Docs/Architecture/route-planning.md`：更新至 V3.7.58（双源全功能参数、并列挂载修复、实时叠加层、零直线兜底、消歧与 2D/3D 动画架构图）。
  - `README.md`（简介 + 演进表恒定 3 行 + 页脚升至 `V3.7.58`，特色表新增双源全功能路径规划与动画演示行）、`Docs/README_EN.md`、`Docs/Guide/CHANGELOG.md`（顶部新增 `V3.7.58` 条目）。
  - `Scripts/bundle-budget-baseline.json`：随 V3.7.58 发布同步新基线。
- **测试扩展**：
  - `frontend/tests/routing/routeStepTour.test.ts`（新增 `easeInOutSine` / `computeCesiumTourTiming` / `computeCesiumTourProgress` 与 Cesium 动态 `CallbackPositionProperty` 平滑推进及暂停冻结校验）。
  - `frontend/tests/routing/routePlannerPanelPreference.test.ts`（新增 `enablePick` 互斥竞态回归测试）。

---

## 5. 实测验证结果

### Automated Verified（最后一次代码编辑后实跑）

- **前端检查与构建**（`frontend/`）：
  - `npm run typecheck`：PASS（0 错误；途中捕获并修复 `cartesianToLngLat` 返回 `{ lng, lat }` 而非 `[lng, lat]` 的真实 bug）。
  - `npx eslint src tests/routing --max-warnings=0`：PASS（0 error / 0 warning）。
  - `npx vitest run`：**190 文件 / 1309 用例全部通过**（EXIT 0）。
  - `npm run check:layer-definitions`：PASS（EXIT 0）。
  - `npm run check:basemap-catalog`：PASS（EXIT 0）。
  - `npm run build`：PASS（9.78s）。
- **包体积门禁（同步基线后）**：`CheckBundleBudget.py` PASS（EXIT 0）— `cesium_container_gzip_kb` `186.20→188.09 kB`（`+1.89`）、`entry_closure_gzip_kb` `85.36→86.02 kB`（`+0.66`）、`entry_js_gzip_kb` `23.81→23.87 kB`（`+0.06`）、`home_view_gzip_kb` `203.81→208.62 kB`（`+4.81`）、`landing_view_gzip_kb` `14.20 kB`（`+0.00`）。
- **后端测试**（`backend/`）：
  - `uv run pytest tests/test_amap_direction_proxy.py -q`：**31 passed, 25 subtests passed**（EXIT 0）。
  - `uv run pytest -q`：**796 passed, 53 subtests passed**；仅 2 例 `tests/test_quota_status_and_boundaries.py` 失败（本地 SQLite L2 `system_config` 将 `registered_limit` 覆写为 `100000` 而非测试预期的 `1000`，与本次改动无关，未触碰本地开发库）。
- **HF Space §5.2 红线扫描**（`backend/`, `deploy/`, `frontend/src/`, `.github/`）：38 处命中全部为已知误报 `maxRayDistance` / `maxRayDist`（体积云 shader 与参数中的 `xRay` 子串）；`deploy/.env` 违规项 `0`。
- **仓库一致性门禁 8/8 PASS**（见收口复跑确认）。

### Needs Real-Device / Manual Verification

- 在浏览器 3D Cesium 场景下启动驾车/公交/骑行/步行「逐步演示」，肉眼确认彩色 SVG 交通工具图标不再停在路线中点，而是随视野飞入平滑缓入缓出地从步骤起点移动到终点并实时转向、无深度闪烁；确认暂停时冻结在当前位置、继续时正常推进、停止时彻底清理。
- 在 Landing 落地页中英文环境下检查 `feature6` 卡片标题、描述、标签行与「直达面板体验」按钮换行与触屏热区表现。

---

## 6. 遗留与风险

1. 本地开发 SQLite 数据库的 `system_config` 覆盖导致 `test_quota_status_and_boundaries.py` 2 例断言失败（CI 使用干净 DB 无此问题）。
2. V3.7.58 已同步 `Scripts/bundle-budget-baseline.json`，后续若继续扩容路由面板可考虑将 SVG 或编辑器组件进一步按需拆包。
