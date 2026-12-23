# 修复 2D OpenLayers 绘制圆形后地图白屏且圆形不显示

- **日期**：2026-12-23
- **现象**：在 2D 地图（OpenLayers）使用「绘制工具 → 形状 → 圆（`CircleOutline`）」拖拽绘制圆形（如在 z14 级别绘制半径 > 128m 的圆）后，图层目录已出现 `绘制_圆_7`（1 要素，可见），但整个主地图变成白色（底图与圆形均不可见）；缩放/平移后底图恢复，但圆形依然不显示。

## 根因分析

定位到完整的报错链路：

1. `frontend/src/domains/ol/drawing/composables/useAdvancedDrawing.ts`：`commitDrawingFeature` 对 `CircleOutline` 把 EPSG:3857 下的**地理半径（米）**写入 `nextParams.radius = geometry.getRadius()`（城市尺度下通常为数百至数万米），并通过 `setDrawingFeatureMetadata` 存进 `feature.set('styleParams', nextParams)`，随后 `feature.setStyle(null)` 清空要素级样式；同时 `toManagedStyleConfig(nextParams)` 也把该米制半径写入 `styleConfig.pointRadius`。
2. `frontend/src/domains/ol/layer/style/useManagedLayerStyle.ts`：渲染帧内 `buildGeometryStyle` 调用 `sourceFor(feature, item)`，见 `originalFeatureStyles` 为空且 `isDrawingStyledFeature(feature)` 为真，于是调用 `applyDrawingFeatureStyle(feature)`。
3. `frontend/src/domains/ol/drawing/composables/useDrawingFeatureStyle.ts`：
   - `createBasicDrawingStyle` 无区分地将 `p.radius`（对 `CircleOutline` 实为米制半径）作为 `pointRadius` 传入 `createStyleDocument(..., 'draw')`；
   - `buildSelectionOverlayStyles` 同理直接传入 `params.radius + 8` / `params.radius + 4` 作为 `pointRadius`。
4. `frontend/src/domains/common/portrayal/documents.ts`：`symbolRanges.pointRadius` 硬校验范围为 `[0, 128]`，任何半径 > 128m 的圆在首帧渲染即抛出 `PortrayalValidationError: pointRadius: 需为0至128的有限数值`，打断 `ol/renderer/Composite.renderFrame`（跳过后续图层合成与 `replaceChildren`），表现为整图白屏；缩放后底图重绘恢复，但圆要素每帧继续抛错导致始终无法显示。
5. 既有单测 `frontend/tests/portrayal/olPresentation.test.ts` 使用的圆半径仅为 `19`（≤ 128）且 mock 了 `createManagedVectorLayer`，未触发真实样式编译链路，因此漏检。

## 选定方案

最小侵入、三点闭环修复（不改动 `portrayal/documents.ts` 协议校验范围）：

1. `useDrawingFeatureStyle.ts`：
   - `createBasicDrawingStyle`：仅当 `drawType === 'Point'` 时传入 `pointRadius: Math.min(128, Math.max(0, p.radius))`；非点几何（包括 `CircleOutline`）不再把米制半径传给 `pointRadius`，改由 `'draw'` 预设提供合法默认值。
   - `buildSelectionOverlayStyles` & `createSelectionHighlightStyle`：传入 `drawType`，仅点要素（或未指定 `drawType` 的通用高亮）设置夹紧后的 `pointRadius`（`baseRadius <= 120`，叠加 `+8`/`+4` 不越界 `[0, 128]`），避免选中大半径圆时再次抛出 `PortrayalValidationError`。
2. `useAdvancedDrawing.ts`：`commitDrawingFeature` 构造 `managedStyleConfig` 时，非 `Point` 类型删除 `pointRadius`（与 `useGeometryEdit.ts:356` 既有写法对齐），消除 `styleConfig.pointRadius` 携带米制半径的潜在隐患。
3. `frontend/tests/portrayal/olPresentation.test.ts`：补充大半径 `CircleOutline`（如 `5000`m）回归测试，覆盖 `commitDrawingFeature`（校验 `styleConfig.pointRadius` 不存在且保留 `styleParams.radius = 5000`）、`createManagedLayerStyleFeature().buildGeometryStyle`、`applyDrawingFeatureStyle` 与 `createSelectionHighlightStyle`。

## 验收标准

1. 绘制半径为 `5000`m（> 128m）的 `CircleOutline` 时，`styleConfig.pointRadius` 为 `undefined`，`buildGeometryStyle` / `applyDrawingFeatureStyle` / `createSelectionHighlightStyle` 均不抛出 `PortrayalValidationError` 并产出有效 OL `Style`；
2. 既有点/线/面/箭头与随机模板测试全部继续通过；
3. 前端 `typecheck`、`eslint`、`vitest`、`build` 与仓库门禁脚本全绿。

## 改动文件清单

- `frontend/src/domains/ol/drawing/composables/useDrawingFeatureStyle.ts`：
  - `createBasicDrawingStyle` 仅对 `Point` 传递夹紧后的 `pointRadius`（`[0, 128]`），避免 `CircleOutline` 的地理半径（米）传入 portrayal `pointRadius` 触发 `PortrayalValidationError`；
  - `buildSelectionOverlayStyles` 与 `createSelectionHighlightStyle` 透传 `drawType`，仅对点要素/通用高亮设置夹紧后的 `pointRadius`（`base <= 120`）。
- `frontend/src/domains/ol/drawing/composables/useAdvancedDrawing.ts`：`commitDrawingFeature` 生成 `managedStyleConfig` 时，非 `Point` 类型移除 `pointRadius`（与 `useGeometryEdit.ts:356` 一致）。
- `frontend/tests/portrayal/olPresentation.test.ts`：新增大半径 `CircleOutline`（`5000m`）回归用例，验证 `styleConfig.pointRadius === undefined` 且 `buildGeometryStyle` / `applyDrawingFeatureStyle` / `createSelectionHighlightStyle` 均正常产出 OL `Style`。
- `Docs/LLM_record/26-12/2026-12-23/2026-12-23-fix-ol-circle-white-screen.md`（本日志）。

## 实测验证结果

### Automated Verified（Agent 已执行）
- 仓库门禁全部通过（exit 0）：
  - `CheckStructureTree.py --quiet`：920/920 漏登记 0、幽灵 0
  - `CheckDocumentation.py --quiet`：后端 145/145 漏登记 0、幽灵 0；TODO 46 漏索引 0
  - `CheckDomainDeps.py frontend/src`：TOTAL 0
  - `CheckVueParadigm.py frontend/src`：89 个范式化组件全部通过
  - `CheckUiConventions.py`：硬错误 0，4 项棘轮均持平基线（0/0/12/606）
  - `CheckVersionConsistency.py`：OK `V3.7.45`
- 前端：
  - `npx vitest run tests/portrayal/olPresentation.test.ts`：**28 passed (28)**
  - `npm run typecheck`：exit 0
  - `npx eslint src --max-warnings=0`：exit 0
  - `npx vitest run`：**141 passed (141) · 989 passed (989)**（10.27s）
  - `npm run build`：exit 0（built in 13.26s）

### Needs Real-Device / Manual Verification（待用户确认）
- 在 2D 地图 z14（如郑州 `114.296615, 34.826638`）使用「绘制工具 → 形状 → 圆」拖拽绘制大半径圆形，确认底图不再白屏、圆形正常渲染且无控制台 `PortrayalValidationError`；
- 切换到「选择编辑」点击该圆，确认高亮描边正常显示。

## 遗留与风险

- 顺带发现一个独立的编辑交互细节（未在本轮顺手改动）：`SelectEdit` 选中 `CircleOutline` 后，若用户通过 `DrawPanel` 调整边线颜色，面板的 `styleForm.radius` 默认值为像素级（`2..40`），可能会经 `updateSelectedDrawingStyle` 将圆的米制半径误改为小值；如需修复可另开任务解耦圆几何半径与点符号半径字段。
