# 2026-12-26 修复侧边栏「标注」逆地理编码点位在 TOC 中标注默认关闭的问题

## 1. 背景与问题

用户在 `frontend/src/domains/common/shell/ControlsPanel.vue` 点击侧边栏「标注」工具后，系统会自动对点击位置发起逆地理编码请求获取地址信息并创建点位图层；但创建的图层在 TOC 中标注状态却是关闭的，用户还必须在 TOC 右键菜单中手动「开启标注」。

## 2. 根因分析

1. **2D（OpenLayers）链路**
   - `ControlsPanel.ts` 的 `toggleMark` 触发 `map-interaction: 'ReverseGeocodePick'`，由 `frontend/src/domains/ol/composables/useMapDrawingActions.ts` 的 `startReverseGeocodePickAndDraw()` 处理。
   - `startReverseGeocodePickAndDraw()` 虽然在 `styleConfig.presentation` 中设置了 `labelEnabled: true, labelField: '名称'`，但调用 `drawPointByCoordinatesInput(...)` 时未传 `labelVisible: true`。
   - `frontend/src/domains/ol/search/composables/useMapSearchAndCoordinateInput.ts` 中的 `drawPointByCoordinatesInput()` 计算 `const shouldLabelVisible = payload.labelVisible === true;`（默认 `false`），并将 `labelVisible: false` 传给 `createManagedVectorLayer()`。
   - `frontend/src/domains/ol/layer/composables/useCreateManagedVectorLayer.ts` 看到 `typeof labelVisible === 'boolean'` 时，执行 `mergePresentation(baseDocument, { label: { enabled: labelVisible } })`，把 `presentation.label.enabled` 强制覆盖为 `false`，导致地图与 TOC 均关闭了标注。

2. **3D（Cesium）链路（同源问题）**
   - `frontend/src/domains/cesium/composables/interaction/useCesiumSceneFacade.ts` 的 `toggleReverseGeocodePick()` 创建了 `markPresentation`（`labelEnabled: true`）并在 entity 上启用了 `label`，随后调用 `dataImport.registerExternalDataSource({ ..., presentation: markPresentation })`。
   - `frontend/src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts` 的 `watch(dataImport.loadedDataSources.value)` 向 `cesiumLayersStore.syncFromImport(...)` 投影时未透传 `presentation.label.enabled`（`labelVisible`）。
   - `frontend/src/domains/cesium/stores/cesiumLayers.ts` 新建记录时未写入 `labelVisible`，导致 `cesiumLayerNodeBuilder.ts` 输出 `labelVisible: record.labelVisible === true`（`false`），TOC 状态与实际标注不一致。

## 3. 修复方案

1. **2D（OL）**：在 `frontend/src/domains/ol/composables/useMapDrawingActions.ts` 的 `startReverseGeocodePickAndDraw()` 调用 `drawPointByCoordinatesInput` 时显式传入 `labelVisible: true`。
2. **3D（Cesium）**：
   - 在 `frontend/src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts` 的 `syncFromImport` 投影中，若 `typeof item.presentation?.label?.enabled === 'boolean'`，透传 `labelVisible: item.presentation.label.enabled`。
   - 在 `frontend/src/domains/cesium/stores/cesiumLayers.ts` 的 `syncFromImport` 参数类型及新建 `added` 记录中接收可选 `labelVisible?: boolean`，并在为布尔值时写入记录。

## 4. 验收标准

- 点击侧边栏「标注」并在地图上拾点后，2D 生成的逆地理编码标注图层在地图和 TOC 中均为标注开启状态（右键菜单显示「关闭标注」）。
- 3D 下通过 `registerExternalDataSource` 显式携带 `presentation.label.enabled: true` 的标注图层，在 TOC 元数据店中也初始化为 `labelVisible: true`。
- 不影响普通手输坐标落点（仍保持默认 `labelVisible: false`）与大批量导入图层的默认关闭策略。
- 前端 typecheck、eslint、vitest 与仓库一致性门禁脚本通过。

## 5. 变更文件

- `frontend/src/domains/ol/composables/useMapDrawingActions.ts`
- `frontend/src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts`
- `frontend/src/domains/cesium/stores/cesiumLayers.ts`

## 6. 验证结果

### Automated Verified
- `cd frontend && npm run typecheck` (`vue-tsc --noEmit`): 通过（exit code 0）
- `cd frontend && npx eslint src/domains/ol/composables/useMapDrawingActions.ts src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts src/domains/cesium/stores/cesiumLayers.ts --max-warnings=0`: 通过（exit code 0）
- `cd frontend && npx vitest run`: 通过（191 test files / 1311 tests passed）
- `python Scripts/CheckDomainDeps.py frontend/src`: 通过（0 cross-domain violations）
- `python Scripts/CheckArchGuardrails.py --quiet`: 通过（FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0）
- `python Scripts/CheckStructureTree.py --quiet`: 通过（漏登记 0 · 幽灵条目 0 · 同名计数漂移 0）

### Needs Real-Device / Manual Verification
- 2D 模式下点击侧边栏「标注」在地图拾点，确认逆地理编码后地图直接显示标注文字且 TOC 右键菜单显示「关闭标注」。
- 3D 模式下点击侧边栏「标注」在地球拾点，确认 TOC 右键菜单显示「关闭标注」且切换正常。
