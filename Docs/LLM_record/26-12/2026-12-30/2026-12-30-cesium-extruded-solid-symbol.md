# Cesium 三维拉伸面默认纯色渲染修复（复用 2D 主色，禁用复杂纹理/虚线）

- **日期**：2026-12-30
- **范围**：
  - `frontend/src/domains/cesium/services/portrayal/cesiumPortrayalGeometry.ts`
  - `frontend/src/domains/cesium/services/portrayal/cesiumEntityCompiler.ts`
  - `frontend/src/domains/cesium/composables/dataImport/loaders/geojsonLoader.ts`
  - `frontend/src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts`
  - `frontend/tests/portrayal/groundPlacementStyleReplay.test.ts`（补充回归单测）
- **状态**：已完成（自动化测试、类型检查、ESLint 与仓级门禁全部通过；待浏览器 2D→3D 建筑拉伸实机流畅度复验）

---

## 一、问题现象与根因

### 现象
2D 中抓取的建筑（或其他含高度字段的面图层）导入 / 转移到 3D 后，自动执行高度拉伸并复现 2D 符号系统，但复杂的 2D 符号（`fillPattern: 'dots' | 'hatch' | 'crosshatch'` 的 SVG 平铺纹理、半透明填充、`lineDash: 'dash' | 'dot' | 'dash-dot'` 虚线描边）叠加到三维拉伸体墙面与顶面时，引起大量贴图与着色计算，造成明显卡顿甚至页面崩溃。

### 根因
1. **编译入口未区分拉伸态**：`cesiumEntityCompiler.ts` 对所有面统一按 `symbol.fillPattern` 分派材质，9 套内置随机符号模板中有 5 套带非 `solid` 纹理（`eco_forest` / `alert_red` / `alert_orange` / `infra_purple` / `future_cyan`），3 套带虚线/点线；`useHomeCrossEngineTransfer.ts` → `useCesiumSceneFacade.ts::importUserData` 会将 2D 的 `StyleDocument` 原样应用到已自动拉伸的 3D 建筑上，导致每栋楼都挂载 `ImageMaterialProperty` 平铺纹理与半透明渲染路径。
2. **直导带 sidecar 的 GeoJSON 同理**：`geojsonLoader.ts` 在存在 `importedPresentation` 时绕过了 `resolveBuildingImportPresentation`（未置 `fillOpacity: 1`），随后的 `extrudePolygonsByDefaultField` 与表达编译仍会按 2D 符号渲染拉伸体。
3. **手动切换拉伸字段未重编译材质**：`useCesiumLayerAdapter.ts::setExtrusionField` 仅调用 `presentation.sync()`（只处理新增或重命名图层），不会对已注册图层重新编译 `entity.polygon.material`，因此平铺面手动开启拉伸后会残留 SVG 纹理，取消拉伸后也无法恢复 2D 符号。

---

## 二、选定方案（不改写源 `StyleDocument`，编译期按拉伸态降级）

1. **`cesiumPortrayalGeometry.ts`**：新增纯函数 `isPolygonExtruded(polygon, time)`，按 `extrudedHeight` 与 `height`（缺省 0）的绝对高差 > 0 判定三维拉伸态。
2. **`cesiumEntityCompiler.ts`**：
   - 在 `compileItem` 处理 `entity.polygon` 时判定 `extruded = isPolygonExtruded(entity.polygon, time)`；
   - 若 `extruded === true`：构建编译期生效符号 `effectiveSymbol = { ...symbol, fillPattern: 'solid', fillOpacity: 1, lineDash: 'solid', casingWidth: 0 }`；
   - 无论 `modified` 或 `source.polygon.material` 是否为 `ImageMaterialProperty`，拉伸面一律使用不透明纯色 `pooledCesiumMaterial(C, { color: symbol.fillColor, opacity: 1 })`（复用 2D 符号主色 `fillColor`，走不透明通道，绝不实例化 `ImageMaterialProperty` 与虚线材质）；
   - 将 `effectiveSymbol` 传入 `syncPolygonOutlineParts`，确保绝对高程拉伸面也不会生成虚线/点线派生描边；
   - **不修改原始 `StyleDocument`**，保障 2D→3D 符号复原、3D→2D 往返以及取消拉伸后恢复原 2D 符号均不受损。
   - 同时保持 `cesiumEntityCompiler.ts` ≤ 700 行架构门禁。
3. **`geojsonLoader.ts`**：存在 `importedPresentation` 且 `hasExtrudableHeight(geojsonData)` 为真时，首帧 `GeoJsonDataSource.load` 的 `fill` 同步使用 `alpha = 1`，避免首帧先走半透明通道再被表达编译覆盖。
4. **`useCesiumLayerAdapter.ts`**：在 `setExtrusionField` 完成 `applyVectorExtrusionField` 并更新 `record.extrusionField` 后，补充调用 `presentation.apply(id, presentation.read(id), true)`（`preview = true`，不覆盖已提交文档），使手动开启拉伸立即切换为纯色、取消拉伸立即恢复 2D 复合符号。

---

## 三、验收标准

1. 含 `fillPattern: 'dots' | 'hatch' | 'crosshatch'`、`fillOpacity < 1`、`lineDash: 'dash'` 的 2D 符号应用到拉伸面时，编译结果为不透明纯色 `ColorMaterialProperty`（RGB 等于 2D `fillColor`、alpha = 1），无 `ImageMaterialProperty`、无 `PolylineDashMaterialProperty`。
2. `StyleDocument` 原始字段不被篡改；同一图层取消拉伸后重编译可恢复原 2D `fillPattern` / `fillOpacity` / `lineDash`。
3. 混合图层中仅拉伸面降级为纯色，未拉伸贴地面继续保留完整 2D 符号。
4. 相关 Vitest 单测、`vue-tsc`、ESLint 及仓级门禁全部通过（含 `cesiumEntityCompiler.ts` ≤ 700 行约束）。

---

## 四、实施与验证结果

### 变更摘要
- `cesiumPortrayalGeometry.ts`：新增 `isPolygonExtruded(polygon, time)`（按 `extrudedHeight` 与 `height` 的绝对高差 > 0 判定拉伸态）。
- `cesiumEntityCompiler.ts`：拉伸面统一使用 `effectiveSymbol = { ...symbol, fillPattern: 'solid', fillOpacity: 1, lineDash: 'solid', casingWidth: 0 }`；无论 `modified` 或 `sourcePolicy: 'preserve'` 携带 `ImageMaterialProperty`，均输出不透明纯色 `pooledCesiumMaterial(C, { color: symbol.fillColor, opacity: 1 })`（仅未改动的动态非恒定 `ColorMaterialProperty` 保持原样），且绝对高程拉伸面的派生描边同样强制实线材质。原始 `StyleDocument` 不被修改。
- `geojsonLoader.ts`：含 `importedPresentation` 且 `hasExtrudableHeight(geojsonData)` 为真时，首帧 `fill` 直接置 `alpha = 1`，避免首帧半透明抖动。
- `useCesiumLayerAdapter.ts`：`setExtrusionField` 写入并 `presentation.sync()` 后，补充调用 `presentation.apply(id, presentation.read(id), true)`（`preview = true`），使手动开启拉伸即时切为纯色、关闭拉伸即时恢复原 2D 复合符号。
- `groundPlacementStyleReplay.test.ts`：新增 2 条回归用例，覆盖混合图层中拉伸面降级为不透明纯色且复用 2D 主色、未拉伸面保持纹理、`StyleDocument` 未被改写、取消拉伸后恢复原 2D 纹理/虚线符号，以及 `sourcePolicy: 'preserve'` 源 `ImageMaterialProperty` 降级。

### Automated Verified
- `npx vitest run tests/portrayal tests/cesium/buildingImportOpaque.test.ts tests/cesium/terrainGroundPlacement.test.ts tests/cesium/importTerrainFallback.test.ts`：23 个测试文件 / **238 passed**（exit 0）。
- `npm run typecheck`（`vue-tsc --noEmit`）：通过（exit 0）。
- `npx eslint --max-warnings=0`（5 个改动文件）：通过（exit 0，0 error / 0 warning）。
- 仓级门禁：`CheckStructureTree.py --quiet`（1093/1093）、`CheckDocumentation.py --quiet`（208/208，TODO 47/0）、`CheckDomainDeps.py frontend/src`（0 违规）、`CheckVueParadigm.py frontend/src`（92 个全部通过）、`CheckArchGuardrails.py --quiet`（SCC=0，`TS>700=23/23`）全部 exit 0。

### Needs Real-Device / Manual Verification
- 2D 中抓取建筑图层（带斜纹/点阵/虚线随机模板）后通过「导入到 3D」转入 Cesium，核对体块按 2D 主色以纯色不透明渲染、无贴图/虚线卡顿；在 3D TOC 右键切换拉伸字段（开启 ↔ 关闭），确认开启切纯色、关闭恢复原 2D 复合符号，导出回 2D 保留原符号系统。
