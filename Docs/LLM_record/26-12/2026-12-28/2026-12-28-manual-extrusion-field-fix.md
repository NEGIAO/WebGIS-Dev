# 2026-12-28 三维矢量默认跳过自动拉伸后手动指定拉伸字段修复

## 问题与根因

用户反馈：「默认不拉伸后，就无法指定拉伸字段进行拉伸了，用户主动的行为要满足」（截图显示右键菜单「拉伸字段」下拉为 `不拉伸（贴地）` / `height`）。

排查整条链路（`TOCTreeItem.vue/.ts` → `cesiumTocActions.ts` → `cesiumLayers.ts` → `useCesiumLayerAdapter.ts` → `vectorExtrusion.ts` → `cesiumEntityCompiler.ts`）发现以下问题：

1. **交互式拉伸属性写入顺序导致大量无效轮廓重建**：
   - `vectorExtrusion.ts` 的 `applyVectorExtrusionField` 原先按 `height = 0` → `extrudedHeight = H` → `perPositionHeight = false` → `heightReference = RELATIVE_TO_GROUND` → `extrudedHeightReference = RELATIVE_TO_GROUND` 的顺序逐个赋值。
   - 在 `cesiumEntityCompiler.ts` 的 `polygon.definitionChanged` 监听下，前 3 次赋值时 `terrainReference` 仍为 `false`，每个面都会连续触发多次派生 `:portrayal:outline:*` 折线重建，直到第 4 次赋值才删除折线并切回原生 `polygon.outline = true`；大数据量（数千~上万面）下极易卡死。
2. **`syncPolygonOutlineParts` 缺少 `terrainReference` 稳态短路**：
   - 已处于原生描边态且无派生折线时，重复的 `extrudedHeight` / `extrudedHeightReference` 属性写入仍会重复写 `outline` / `outlineColor` / `outlineWidth`。
3. **右键菜单未在切换拉伸字段后关闭**：
   - `TOCTreeItem.ts` 的 `handleExtrusionFieldChange` 派发异步 `data-set-extrusion-field` 后未关闭上下文菜单；当大数据量触发 `confirm()` 时，旧菜单滞留在弹窗下方且下拉仍显示 `不拉伸（贴地）`。
4. **用户确认后缺少让帧提示与 0 匹配防御**：
   - `useCesiumLayerAdapter.ts` 的 `setExtrusionField` 在大面图层用户确认继续拉伸后同步执行批量变更，未先提示与让帧，也未在 `normalizedField !== '' && count === 0` 时诚实返回 `false` 并提示原因。
5. **同时说明**：此前早期版本（`10:25`）曾在 `useCesiumLayerAdapter.ts` 对 `> 10,000` 面做硬拒绝 `return false`（工作区于 `11:17` 已改为 `confirm()` 风险确认放行）；本次把全链路闭环彻底修顺并补齐端到端单测。

## 修复方案

1. `frontend/src/domains/cesium/composables/dataImport/vectorExtrusion.ts`：
   - 拉伸时先写入 `heightReference = RELATIVE_TO_GROUND`、`extrudedHeightReference = RELATIVE_TO_GROUND`、`perPositionHeight = false`，再写 `height = 0` 与 `extrudedHeight = heightMeters`，确保首个几何属性变化即处于 `terrainReference === true` 稳态。
   - 还原贴地时先清空 `extrudedHeight` / `height` 再设置 `CLAMP_TO_GROUND` 与 `extrudedHeightReference = undefined`。
2. `frontend/src/domains/cesium/services/portrayal/cesiumEntityCompiler.ts`：
   - `syncPolygonOutlineParts` 在 `topRing.terrainReference === true` 且无既有派生折线、且 `polygon.outline` 已为 `true` 时直接短路返回（同时保留诊断只在编译入口报告一次的语义）。
3. `frontend/src/domains/common/layer-tree/components/TOCTreeItem.ts`：
   - `handleExtrusionFieldChange` 在派发动作后调用 `this.closeContextMenu()`，避免菜单遮挡地图或滞留在 `confirm()` 弹窗后。
4. `frontend/src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts`：
   - 确认继续拉伸后先让出一帧（`await new Promise((resolve) => setTimeout(resolve, 0))`）确保确认框正常关闭后再执行批量拉伸；
   - 若 `normalizedField !== '' && count === 0`，提示未找到 `(0, 1500]` 范围内的有效正高度值并返回 `false`，不谎报成功。
5. 补充端到端回归单测（`frontend/tests/cesium/buildingImportOpaque.test.ts` 与 `frontend/tests/portrayal/groundPlacementStyleReplay.test.ts`）。

## 验收标准

1. 默认因大数据量跳过自动拉伸的图层（`extrusionField: ''`），用户在右键菜单选择 `height` 并（如超风险阈值）在确认框点击「继续拉伸」后，实体成功按 `height` 拉伸，`record.extrusionField` 更新为 `'height'`。
2. 拉伸切换不再在单个面实体上触发多余的临时 `:portrayal:outline:*` 折线重建。
3. 用户点击取消时保持贴地不拉伸。
4. `typecheck`、`eslint`、相关 Vitest 单测及架构门禁全部通过。

## 补充排查与二次修复

- **发现真实遗漏 Bug（`LayerPanel.ts`）**：`TOCTreeItem.ts:334` 已对 Teleport 到 `body` 的 `.themed-select-menu` 做了 `pointerdown` 豁免，但 `LayerPanel.ts:154` 仍存在一份独立的 `window.addEventListener('pointerdown')`，点击下拉选项 `height` 时未豁免 `.themed-select-menu`，会直接在 `pointerdown` 阶段把 `.toc-context-menu` 设为 `style.display = 'none'`。已补齐同等豁免。
- **消除静默 `return false`**：在 `cesiumLayers.ts` 与 `useCesiumLayerAdapter.ts` 的 `setExtrusionField` 缺记录/缺适配器/缺实体句柄分支补齐 `console.warn` 与用户提示 `message.warning`，便于精准定位任何运行时异常。

## 验证结果

### Automated Verified
- `python Scripts/CheckArchGuardrails.py --quiet`: 通过（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）
- `python Scripts/CheckDomainDeps.py frontend/src`: 通过（TOTAL: 0）
- `cd frontend && npm run typecheck`: 通过（退出码 0）
- `cd frontend && npx eslint`（变更文件含 `LayerPanel.ts`、`cesiumLayers.ts`、`useCesiumLayerAdapter.ts`）: 通过（退出码 0，0 warnings）
- `cd frontend && npx vitest run`（3 组相关测试套件）: `3 passed / 19 passed`
  - `tests/portrayal/groundPlacementStyleReplay.test.ts` (7 tests)
  - `tests/cesium/buildingImportOpaque.test.ts` (6 tests)
  - `tests/cesium/vectorPreflight.test.ts` (6 tests)

### Needs Real-Device / Manual Verification
- 实测加载默认跳过自动拉伸的大型建筑 GeoJSON（如 `邓州市.geojson`），右键选择「拉伸字段 → `height`」：确认旧菜单立即收起，超过风险阈值时弹出确认框，点击「继续拉伸」后确认框先退出并正确拉伸全部有效建筑；切回「不拉伸（贴地）」后恢复贴地并保留贴合的轮廓线。
