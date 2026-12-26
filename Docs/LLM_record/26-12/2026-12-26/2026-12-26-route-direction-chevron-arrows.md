# 路线方向指示升级：流线胶囊双人字箭头 SVG 与双端密度/朝向优化

> **日期与时间**：2026-12-26（19:27+08:00）
> **状态**：已完成（9/9 门禁含 `CheckBundleBudget.py` PASS + 前端 typecheck / eslint / 全量 vitest 190 文件 1309 用例 / build 全绿）
> **关联范围**：`frontend/src/assets/icons/route-arrow-{drive,ride,walk}.svg`、`frontend/src/domains/common/portrayal/routeDocument.ts`、`frontend/src/domains/ol/routing/{utils/routePlanFeatures.ts,renderers/useRouteRendering.ts}`、`frontend/src/domains/cesium/{composables/draw/cesiumRoutePlan.ts,services/portrayal/cesiumPresentationBridge.ts}`、`Docs/Guide/frontend-structure.md`、`Docs/Architecture/route-planning.md`、`Scripts/bundle-budget-baseline.json`、`frontend/tests/routing/{routeUnifiedStyle,routePlanModelAndService}.test.ts`

---

## 1. 用户诉求与问题分析

用户反馈：**「三角形太鸡肋了，能不能把起点到终点的三角形改为方向箭头或者别的形式，好看且直观的」**。

排查发现现有方案存在视觉与行为双重短板：
1. **符号辨识度弱**：`routeDocument.ts` 当前使用白芯描边等边三角（`pointShape: 'triangle'`），方向指向感弱且在底图与主线上不够醒目。
2. **Cesium 市内/短程路线仅 1 个箭头**：`cesiumRoutePlan.ts` 的 `sampleLegArrowBearings` 使用 `Math.round(totalKm / 50)`，导致所有 `<75 km` 的路线都只生成 1 个箭头。
3. **OL 缩放前分辨率导致密度失真**：`useRouteRendering.ts` 在 `view.fit` 之前传入 `map.getView().getResolution()` 给 `buildRoutePlanRenderData`，从全国视野规划市内路线时往往只生成 1 个箭头。
4. **Cesium 旋转视角后箭头漂移**：静态 `billboard.rotation` 只按正北计算，未补偿三维相机 `heading`，用户旋转地球后箭头与道路切线脱节。
5. **纯步行方案缺少方向指示**：此前仅驾车/骑行段输出箭头；纯步行方案（`plan.mode === 'walk'`）同样需要直观方向箭头（驾车/公交方案中的短步行接驳段继续保持清爽不加箭头）。

---

## 2. 选定方案与验收标准

### 选定方案
1. **3 枚流线胶囊双人字箭头 SVG（朝正北 `0°`）**：在 `frontend/src/assets/icons/` 新建 `route-arrow-drive.svg`（蓝渐变）、`route-arrow-ride.svg`（绿渐变）、`route-arrow-walk.svg`（灰蓝渐变），纯矢量无 `<filter>`，白边高对比 + 微投影底 + 前亮后淡（72%）双前进人字纹 `⌃⌃`。
2. **统一 `StyleDocument` 规则切换**：`routeDocument.ts` 静态 ES 导入 3 枚 SVG，将 `arrowSymbol` 切换为 `iconUrl` + `iconSize`（不设 `symbolOverrides.fillColor`，保留 Cesium 多色纹理不被单色染色），补齐 `route-arrow-walk` 规则；全部颜色保持 `rgb(...)`。
3. **OL 目标分辨率估算与步行支持**：`buildRoutePlanRenderData` 支持 `{ mapSize }`，在未显式传 `resolution` 时按 `fitExtent` 与 `0.72` 覆盖率估算 `view.fit` 后分辨率；`useRouteRendering.ts` 改传 `{ mapSize: map.getSize?.() }`；纯步行方案（`plan.mode === 'walk'`）生成步行方向箭头。
4. **Cesium 密度优化、步行支持与相机航向对齐**：`sampleLegArrowBearings` 下限调至 `0.08 km`，按对数曲线平滑分布 1–12 个箭头；`buildCesiumRouteEntitySpecs` 支持纯步行方案；`cesiumPresentationBridge.ts` 仅对 `route-arrow-*` 包装 `CallbackProperty(() => (Number(viewer.camera?.heading) || 0) + baseRad, false)`，规避 `alignedAxis` GLSL 除零 NaN 风险，同时保持 `cesiumEntityCompiler.ts` 通用且 `useCesiumRouteRendering.ts` 不增行。

### 验收标准
1. 2D/3D 路线方向箭头统一解析为安全、非空、互不相同的 `route-arrow-{drive,ride,walk}.svg` 图标，标注保持关闭，Cesium 端 `billboard.color` 保持白色不染色且随 `viewer.camera.heading` 实时对齐。
2. 市内 5 km 路线在 Cesium 端生成 `≥4` 个均匀分布箭头；OL 传 `{ mapSize }` 时对 ~21 km 路线生成 `≥3` 个箭头；纯步行方案生成步行箭头，驾车方案中的短步行接驳段不生成箭头。
3. 定向测试、前端 `typecheck` / `eslint` / 全量 `vitest` / `build`、全部 9 项仓库一致性门禁（含同步后的 `CheckBundleBudget.py`）通过，且不改版本号、不执行 `git commit` / `git push`。

---

## 3. 改动文件清单

- **独立矢量 SVG 图标（新建）**：
  - `frontend/src/assets/icons/route-arrow-drive.svg`（蓝渐变流线胶囊双人字箭头，朝正北 `0°`）
  - `frontend/src/assets/icons/route-arrow-ride.svg`（绿渐变流线胶囊双人字箭头，朝正北 `0°`）
  - `frontend/src/assets/icons/route-arrow-walk.svg`（灰蓝渐变流线胶囊双人字箭头，朝正北 `0°`）
- **统一表达规则与文档**：
  - `frontend/src/domains/common/portrayal/routeDocument.ts`：静态 ES 导入 3 枚 SVG，将 `arrowSymbol` 从 `pointShape: 'triangle'` 切换为 `iconUrl` + `iconSize`（不设 `fillColor` 防 Cesium 单色染色），新增 `route-arrow-walk` 规则（全部颜色保持 `rgb(...)`）。
  - `Docs/Guide/frontend-structure.md`：登记新增的 3 枚 `route-arrow-*.svg`。
  - `Docs/Architecture/route-planning.md`：更新箭头符号、规则数（22 条）、双端密度/步行策略与 Cesium 相机航向对齐说明。
- **双端箭头采样与朝向对齐**：
  - `frontend/src/domains/ol/routing/utils/routePlanFeatures.ts`：扩展 `{ resolution?, mapSize? }`，先构建 `legFeatures` 填充 `fitExtent`，未显式传 `resolution` 时按 `0.72` 覆盖率估算 `view.fit` 后分辨率；纯步行方案（`plan.mode === 'walk'`）亦输出方向箭头。
  - `frontend/src/domains/ol/routing/renderers/useRouteRendering.ts`：改传 `{ mapSize: map.getSize?.() }`，修复全国缩放下规划市内路线退化为单箭头的问题。
  - `frontend/src/domains/cesium/composables/draw/cesiumRoutePlan.ts`：`sampleLegArrowBearings` 下限改为 `0.08 km`，按对数曲线在 `[10%, 90%]` 均匀分布 1–12 个箭头；`buildCesiumRouteEntitySpecs` 支持纯步行方案。
  - `frontend/src/domains/cesium/services/portrayal/cesiumPresentationBridge.ts`：在路由编译分支仅对 `route-arrow-*` 将 `billboard.rotation` 包装为 `CallbackProperty(() => (Number(viewer.camera?.heading) || 0) + baseRad, false)`，实时对齐三维旋转视角并避免 `alignedAxis` GLSL 除零 NaN。
- **基线与测试**：
  - `Scripts/bundle-budget-baseline.json`：同步本次构建基线（`cesium_container_gzip_kb` `188.08 → 188.21 kB` `+0.13 kB`，`entry_js_gzip_kb` `23.88 → 23.87 kB` `-0.01 kB`，`home_view_gzip_kb` `208.62 → 208.61 kB` `-0.01 kB`）。
  - `frontend/tests/routing/routeUnifiedStyle.test.ts`：校验 3 种模式箭头均解析为安全且互不相同的 `iconUrl`、`iconSize >= 20`、标注关闭，且 Cesium 端 `billboard.color` 保持白色不染色。
  - `frontend/tests/routing/routePlanModelAndService.test.ts`：stub 全局 `Image` 校验 OL `Icon` 编译与旋转，补充 `{ mapSize }` 密度、Cesium 市内 5 km 密度与纯步行方案双端箭头断言。

---

## 4. 实测验证结果

### Automated Verified（最后一次代码编辑后实跑）

- **定向单测**（`frontend/`）：`npx vitest run tests/routing/routePlanModelAndService.test.ts tests/routing/routeUnifiedStyle.test.ts tests/routing/routeStepTour.test.ts` — 3 文件 / 24 用例全部通过（EXIT 0）。
- **前端检查与构建**（`frontend/`）：
  - `npm run typecheck`：PASS（EXIT 0）。
  - `npx eslint src tests/routing --max-warnings=0`：PASS（EXIT 0）。
  - `npx vitest run`：PASS（190 文件 / 1309 用例全部通过，EXIT 0）。
  - `npm run build`：PASS（13.16s，EXIT 0）。
- **仓库一致性门禁（9/9 PASS）**：
  - `CheckStructureTree.py --quiet`：PASS（文档条目 1062 / 磁盘文件 1062，漏登记 0，幽灵 0）。
  - `CheckDocumentation.py --quiet`：PASS（后端文档 205 / 磁盘 205，TODO 46/46）。
  - `CheckConfigRegistry.py -q`：PASS。
  - `CheckDomainDeps.py frontend/src`：PASS（`TOTAL: 0`）。
  - `CheckVueParadigm.py frontend/src`：PASS（91 组件全部通过）。
  - `CheckUiConventions.py`：PASS（z-index 0/0、原生 `<select>` 0/0、内联 `<svg>` 12/12、hex 169 ≤ 基线 172）。
  - `CheckVersionConsistency.py`：PASS（`V3.7.58` 一致，版本表 3 行）。
  - `CheckArchGuardrails.py --quiet`：PASS（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）。
  - `CheckBundleBudget.py`：同步基线后 PASS（`cesium_container_gzip_kb` `188.21 kB`、`entry_closure_gzip_kb` `86.02 kB`、`entry_js_gzip_kb` `23.87 kB`、`home_view_gzip_kb` `208.61 kB`、`landing_view_gzip_kb` `14.20 kB`）。

### Needs Real-Device / Manual Verification

- 在浏览器 2D OpenLayers 与 3D Cesium 视图下分别规划驾车（市内短程与城际长程）、骑行、纯步行路线：
  - 目视确认流线胶囊双人字箭头在浅色/卫星底图与主线上清晰醒目、色彩饱满（无单色染色），前亮后淡方向感明确；
  - 确认 3D Cesium 下拖拽旋转地球视角时，箭头朝向始终贴合道路切线方向；
  - 确认驾车/公交方案中的短步行接驳段不额外拥挤箭头，纯步行方案正常显示灰蓝方向箭头。
