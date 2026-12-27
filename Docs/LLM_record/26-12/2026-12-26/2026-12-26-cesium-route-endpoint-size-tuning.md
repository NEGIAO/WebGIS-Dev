# 路线起终点符号尺寸缩小调优（2D/3D 统一比例协调）

> **日期与时间**：2026-12-26（19:42+08:00）
> **状态**：已完成（9/9 门禁含 `CheckBundleBudget.py` PASS + 前端 typecheck / eslint / 全量 vitest 190 文件 1309 用例 / build 全绿）
> **关联范围**：`frontend/src/domains/common/portrayal/routeDocument.ts`、`frontend/src/domains/ol/routing/renderers/useRouteInputOverlay.ts`、`Docs/Architecture/route-planning.md`、`frontend/tests/routing/routeInputOverlay.test.ts`

---

## 1. 用户诉求与根因分析

用户反馈：**「cesium侧的两个起终点太大了，符号搞小一些」**。

根因：
- `routeDocument.ts` 中 `route-start` / `route-end` 使用 `pointRadius: 12` 与 `strokeWidth: 3`。
- Cesium 贴地点经 `cesiumEntityCompiler.ts` + `PointVisualizer`（`CLAMP_TO_GROUND` → `createBillboardPointCallback`）渲染时，`pixelSize = pointRadius * 2 = 24`，且 `outlineWidth = 3` **向外双侧叠加**，最终实际渲染直径达 `24 + 2 × 3 = 30 px`，相对于 `7 px`（含外衬 `11 px`）主线与流线箭头明显偏大。

---

## 2. 选定方案与验收标准

### 选定方案
在统一表达模板 `routeDocument.ts` 中同步收紧起终点、途经点与上下车站尺寸（保持严格单调层级 `via < stop < waypoint < start/end`），并让 OL 输入叠加层 `useRouteInputOverlay.ts` 保持视觉一致：
- `route-start` / `route-end`：`pointRadius: 12 → 7`，`strokeWidth: 3 → 2`，`label.offsetY: -22 → -16`（Cesium：`pixelSize: 24 → 14`，含描边总直径 `30 px → 18 px`，直径 -40% / 面积 -64%）。
- `route-waypoint`：`pointRadius: 8 → 6`，`strokeWidth: 2.5 → 2`，`label.offsetY: -18 → -15`（Cesium：总直径 `22 px → 16 px`）。
- `route-stop`：`pointRadius: 6 → 5`，`strokeWidth: 2.5 → 2`，`label.offsetY: -18 → -14`（Cesium：总直径 `18 px → 14 px`）。
- `useRouteInputOverlay.ts`：`start`/`end` 调为 `pointRadius: 7, strokeWidth: 2, offsetY: -18`；`waypoint` 调为 `pointRadius: 6, strokeWidth: 2, offsetY: -16`。

### 验收标准
1. Cesium 端 `route-overlay-start` / `route-overlay-end` 编译后 `pixelSize === 14`、`outlineWidth === 2`；`routeDocument.ts` 解析出 `start`/`end` 半径为 `7`、`waypoint` 为 `6`、`stop` 为 `5`。
2. `Docs/Architecture/route-planning.md` 同步更新为 `半径 7px + 白边 2px`。
3. 定向单测、前端 `typecheck` / `eslint` / 全量 `vitest` / `build` 与 9 项仓库一致性门禁全部通过（不改版本号，不执行 `git commit` / `git push`）。

---

## 3. 改动文件清单

- `frontend/src/domains/common/portrayal/routeDocument.ts`：`route-start`/`route-end` 调为 `pointRadius: 7, strokeWidth: 2, label.offsetY: -16`；`route-waypoint` 调为 `pointRadius: 6, strokeWidth: 2, label.offsetY: -15`；`route-stop` 调为 `pointRadius: 5, strokeWidth: 2, label.offsetY: -14`。
- `frontend/src/domains/ol/routing/renderers/useRouteInputOverlay.ts`：`start`/`end` 调为 `pointRadius: 7, strokeWidth: 2, offsetY: -18`；`waypoint` 调为 `pointRadius: 6, strokeWidth: 2, offsetY: -16`。
- `Docs/Architecture/route-planning.md`：起终点规格同步为 `半径 7px + 白边 2px`。
- `frontend/tests/routing/routeInputOverlay.test.ts`：更新 `waypoint`（`6`/`2`）、`stop`（`5`）、`start`/`end`（`7`/`2` 且严格大于 `waypoint`）及 Cesium `pixelSize === 14`、`outlineWidth === 2` 断言。

---

## 4. 实测验证结果

### Automated Verified（最后一次代码编辑后实跑）

- **定向单测**（`frontend/`）：`npx vitest run tests/routing/routeInputOverlay.test.ts tests/routing/routeUnifiedStyle.test.ts tests/routing/routePlanModelAndService.test.ts` — 3 文件 / 22 用例通过（EXIT 0）。
- **前端检查与构建**（`frontend/`）：
  - `npm run typecheck`：PASS（EXIT 0）。
  - `npx eslint src tests/routing --max-warnings=0`：PASS（EXIT 0）。
  - `npx vitest run`：PASS（190 文件 / 1309 用例通过，EXIT 0）。
  - `npm run build`：PASS（14.15s，EXIT 0）。
- **仓库一致性门禁（9/9 PASS，未修改包体积基线）**：
  - `CheckStructureTree.py --quiet`：PASS（1062/1062）。
  - `CheckDocumentation.py --quiet`：PASS（后端 205/205，TODO 46/46）。
  - `CheckConfigRegistry.py -q`：PASS。
  - `CheckDomainDeps.py frontend/src`：PASS（`TOTAL: 0`）。
  - `CheckVueParadigm.py frontend/src`：PASS（91 组件）。
  - `CheckUiConventions.py`：PASS（z-index 0/0、原生 `<select>` 0/0、内联 `<svg>` 12/12、hex 169 ≤ 基线 172）。
  - `CheckVersionConsistency.py`：PASS（`V3.7.58` 一致，版本表 3 行）。
  - `CheckArchGuardrails.py --quiet`：PASS（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）。
  - `CheckBundleBudget.py`：PASS（`cesium_container_gzip_kb` `188.21 kB` =、`entry_closure_gzip_kb` `86.02 kB` =、`entry_js_gzip_kb` `23.87 kB` =、`home_view_gzip_kb` `208.60 kB` `-0.01 TIGHTEN`、`landing_view_gzip_kb` `14.20 kB` =）。

### Needs Real-Device / Manual Verification

- 在浏览器 Cesium 3D 与 OpenLayers 2D 视图下分别检查起终点、途经点与公交/地铁站点：确认起终点圆点大小与路线主线及流线双人字箭头比例协调，且标注偏移不遮挡圆点。
