# 2026-12-26 修复 Cesium 贴地标注被地球/地形深度测试部分遮挡与裁切

## 1. 背景与现象

用户在 Cesium 三维视图（俯视山东省滨州区域，约 Z9 / ~260km 高度）中反馈标注文字出现局部被遮挡、显示不全（左侧「起 山东省滨…」与右侧单字「区」可见，中间字符完全缺失并伴随斜向裁切）。

## 2. 根因定位（已用自托管 Cesium 1.132 无头 Chrome 复现证实）

1. **运行态 Cesium 版本差异**：`frontend/node_modules/cesium` 为 `1.146.0`，但运行态由 `cesium-shim.ts` 加载的 `frontend/public/cesium/Cesium.js` 实际为 **`Version 1.132`**。
2. **Cesium 1.132 贴地标签深度测试裁切机理**：
   - 当 `globe.depthTestAgainstTerrain = true`（`terrainManager.ts:166` 在非 `ellipsoid` 地形下默认开启）且贴地标注使用 `heightReference: CLAMP_TO_GROUND` + `disableDepthTestDistance: 0` 时：
     - `BillboardCollection` 的 `OPAQUE`（`depthTest: LESS, depthMask: true`）与 `TRANSLUCENT`（`depthTest: LESS`）渲染通道会把**整个标签锚点**的常数对数深度（`gl_Position.z`）与**每个偏移字形像素下方**的地球椭球/地形深度进行逐片元硬件比较；
     - 即使在完全平坦的 `EllipsoidTerrainProvider`（零高程起伏）上，由于 `pixelOffset` 将字形在屏幕空间偏移，椭球曲率/瓦片弦误差与地形高低起伏都会让部分字形片元深度落后于地球表面，从而被硬件深度测试直接丢弃，表现为**字符在中间或一侧突然中断、斜向切掉**。
   - **无头 Chrome 复现结果**（直接加载 `frontend/public/cesium/Cesium.js` 1.132 + `EllipsoidTerrainProvider` + `depthTestAgainstTerrain = true` + 260km 俯视）：
     - `disableDepthTestDistance: 0`：标注被裁切成「起山、」，其余字符全部消失；
     - `disableDepthTestDistance: Number.POSITIVE_INFINITY`：全部字符完整清晰显示。
3. **代码侧三处违背既定贴地防裁切契约的缺口**（对比 `terrainClampService.ts:78-87`、`cesiumEntityCompiler.ts:284`、`raiseClampedBillboards()` 均已对贴地点/广告牌/标注置 `disableDepthTestDistance = Infinity`）：
   - `frontend/src/domains/cesium/services/portrayal/cesiumLabelStyle.ts`（第 42、80 行）：`cesiumLabelOptions` 与 `cesiumPillBillboard` 仅判断 `label.depthTest ? 0 : Number.POSITIVE_INFINITY`，忽略了 `clamp === true`（`CLAMP_TO_GROUND`）。而 `DEFAULT_LABEL.depthTest` 为 `true`（`presets.ts:24`，`cesiumPresentation.test.ts:319` 明确断言），因此 `routeDocument.ts` 等继承 `default` 预设的贴地标注与 `buildLabelVisibilityPatch` 保留 `depthTest: true` 的标注全部落入 `disableDepthTestDistance: 0`。
   - `frontend/src/domains/cesium/services/portrayal/cesiumEntityCompiler.ts`（第 387 行）：`preserveSourceLabel` 分支直接 `source.label.clone()`，当 KML/KMZ 源贴地标注未设置 `disableDepthTestDistance` 或为 `0` 时同样会被裁切。
   - `frontend/src/domains/cesium/services/portrayal/cesiumTemplateShowcase.ts`（第 147、186、334 行）：三处 `CLAMP_TO_GROUND` 的胶囊标牌、文字标注与点图标硬编码了 `disableDepthTestDistance: 0`。

## 3. 修复方案

1. **`cesiumLabelStyle.ts`**：在 `cesiumLabelOptions` 与 `cesiumPillBillboard` 中改为 `disableDepthTestDistance: clamp || !label.depthTest ? Number.POSITIVE_INFINITY : 0`。
   - `CLAMP_TO_GROUND`（`clamp === true`）统一关闭硬件深度测试，根除地球曲率与地形裁切；
   - 非贴地（`clamp === false`）三维浮动标注仍尊重 `label.depthTest`；
   - 不修改 `DEFAULT_LABEL.depthTest`（保留既有契约测试）及 `cesiumLabelLayout.ts` 的 `EllipsoidalOccluder` 背面地平线剔除。
2. **`cesiumEntityCompiler.ts`**：在 `preserveSourceLabel && clamp` 分支，若 `disableDepthTestDistance` 为常量且未设置或为 `0`，补齐为 `new C.ConstantProperty(Number.POSITIVE_INFINITY)`（不覆盖动态属性或显式正距离）。
3. **`cesiumTemplateShowcase.ts`**：将第 147、186、334 行的 `disableDepthTestDistance: 0` 改为 `Number.POSITIVE_INFINITY`。
4. **回归测试**：在 `frontend/tests/portrayal/cesiumPresentation.test.ts` 新增断言，验证贴地 `LabelGraphics` / `PillBillboard` / `preserveSourceLabel` 在 `depthTest: true` 下仍输出 `disableDepthTestDistance: Infinity`，而非贴地标注仍按 `label.depthTest` 返回 `0`。

## 4. 验收标准

- 贴地（`clamp = true`）的原生 `LabelGraphics`、圆角胶囊 `Billboard`、`preserveSourceLabel` 与模板预览层均设 `disableDepthTestDistance = Number.POSITIVE_INFINITY`。
- 非贴地（`clamp = false`）且 `label.depthTest = true` 的标注仍保持 `disableDepthTestDistance = 0`。
- `DEFAULT_LABEL.depthTest` 仍为 `true`。
- 前端 `typecheck`、`eslint`、`vitest`、仓库门禁与自托管 Cesium 1.132 无头 Chrome 复现对比验证通过。

## 5. 变更文件

- `frontend/src/domains/cesium/services/portrayal/cesiumLabelStyle.ts`
- `frontend/src/domains/cesium/services/portrayal/cesiumEntityCompiler.ts`
- `frontend/src/domains/cesium/services/portrayal/cesiumTemplateShowcase.ts`
- `frontend/tests/portrayal/cesiumPresentation.test.ts`

## 6. 验证结果

### Automated Verified
- 无头 Chrome 复现（加载自托管 `frontend/public/cesium/Cesium.js` 1.132 + `EllipsoidTerrainProvider` + `depthTestAgainstTerrain = true` + 260km 俯视）：
  - 修复前行为（`disableDepthTestDistance: 0`）：标注被裁切为「起山、」，其余字符完全丢失；
  - 修复后行为（`disableDepthTestDistance: Number.POSITIVE_INFINITY`）：完整文本「起 山东省滨州市无棣县棣新六路12号滨城区」全部正常显示。
- `cd frontend && npm run typecheck` (`vue-tsc --noEmit`)：通过（exit code 0）
- `cd frontend && npx eslint src/domains/cesium/services/portrayal/cesiumLabelStyle.ts src/domains/cesium/services/portrayal/cesiumEntityCompiler.ts src/domains/cesium/services/portrayal/cesiumTemplateShowcase.ts tests/portrayal/cesiumPresentation.test.ts --max-warnings=0`：通过（exit code 0）
- `cd frontend && npx vitest run`：通过（191 test files / 1312 tests passed，含新增回归用例 `clamped labels, pills, and preserved source labels disable hardware depth test to avoid Cesium 1.132 clipping`）
- `python Scripts/CheckDomainDeps.py frontend/src`：通过（0 跨域违规）
- `python Scripts/CheckArchGuardrails.py --quiet`：通过（FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23）
- `python Scripts/CheckStructureTree.py --quiet`：通过（1062/1062，漏登记 0 · 幽灵条目 0 · 同名计数漂移 0）
- `python Scripts/CheckDocumentation.py --quiet`：通过（后端结构树 205/205 · TODO 索引 46/46）

### Needs Real-Device / Manual Verification
- 3D 模式下在山东省滨州等区域查看路线起终点、逆地理编码标注、绘制标注及模板预览层：开启地形（`depthTestAgainstTerrain = true`）并缩放/俯视/倾斜视角，确认标注文字不再出现局部缺字或斜向裁切，且转到地球背面时仍由 `EllipsoidalOccluder` 正常隐藏。
- 顺带发现（本次未改动）：`useCesiumSceneFacade.ts` 中 `toggleReverseGeocodePick()` 的 `markPresentation` 未传 `labelField: '地址'` 或 `labelText: label`，`cesiumPresentationBridge.sync()` 后自动字段挑选会命中 `properties.来源`（`逆地理编码标注`），如需一并修复请另行确认。
