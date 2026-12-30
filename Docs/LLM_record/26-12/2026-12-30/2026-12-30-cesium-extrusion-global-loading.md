# Cesium 拉伸 / 取消拉伸复用全局 Loading 遮罩

- **日期**：2026-12-30
- **范围**：
  - `frontend/src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts`
  - `frontend/tests/cesium/buildingImportOpaque.test.ts`（或专项单测验证遮罩起止顺序与防重入）
- **状态**：已完成（自动化测试、类型检查、ESLint 与门禁全部通过；待浏览器实机复验遮罩呈现与取消拉伸流畅度）

---

## 一、问题与方案

用户反馈：三维矢量手动执行「拉伸 / 取消拉伸」（`setExtrusionField`）涉及全量实体属性改写、符号重编译与 Cesium 首帧几何重建，容易造成页面短暂卡顿且无反馈，应复用既有全局 loading 遮罩（`withImportMask` / `GlobalLoading`）。

### 方案
1. 复用 `@common/data-import/yieldUi` 的 `withImportMask`（内部 `showLoading(text, { timeoutMs: 0, owner, cancelable: false })` → 双 rAF 确保遮罩绘制上屏 → 执行重计算 → `hideLoading(owner)`）。
2. 在 `useCesiumLayerAdapter.ts::setExtrusionField` 中：
   - 保持只读探测（`countExtrudablePolygons` / `checkInteractiveExtrusionScale`）与大数据量风险 `confirm()` 弹窗在遮罩**之前**，避免遮罩覆盖确认框；
   - 增加 `activeExtrusionIds` 防重入保护；
   - 将 `applyVectorExtrusionField`、`presentation.sync()`、`presentation.apply(id, presentation.read(id), true)`、`viewer?.scene?.requestRender?.()` 与 `await nextPaint()` 整体包入 `withImportMask`，`owner: \`cesium-extrusion:${id}\``，`cancelable: false`（批量改写不可回滚，不提供假取消按钮）；
   - 文案区分方向：开启为「正在按字段「X」拉伸三维要素…」，关闭为「正在取消高度拉伸并恢复贴地…」。

## 二、验证结果

### 变更摘要
- `frontend/src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts`：`setExtrusionField` 引入 `withImportMask` + `nextPaint`（`@common/data-import/yieldUi`）及 `activeExtrusionIds` 防重入集合；只读探测与大数据量 `confirm()` 保持在遮罩前，批量改写、`presentation.sync()`、`presentation.apply(id, presentation.read(id), true)`、`requestRender()` 与额外 `nextPaint()` 包在 `owner: cesium-extrusion:${id}`、`cancelable: false` 的全局遮罩内。
- `frontend/tests/cesium/buildingImportOpaque.test.ts`：新增端到端用例，通过 `useAppStore` spy 验证开启/取消拉伸均显示并关闭同一全局 loading 遮罩（`timeoutMs: 0`、`cancelable: false`）、防重入拦截并发调用，并同步在纯色与原 2D 斜纹纹理间往返切换。

### Automated Verified
- `npx vitest run tests/cesium/buildingImportOpaque.test.ts`：10 passed，0 unhandled error（exit 0）。
- `npx vitest run tests/portrayal/groundPlacementStyleReplay.test.ts tests/routing/cesiumRouteTocManagement.test.ts`：14 passed（exit 0）。
- `npm run typecheck`（`vue-tsc --noEmit`）：通过（exit 0）。
- `npx eslint --max-warnings=0`（`useCesiumLayerAdapter.ts`、`buildingImportOpaque.test.ts`）：通过（exit 0，0 error / 0 warning）。
- `CheckDomainDeps.py frontend/src`（0 违规）、`CheckArchGuardrails.py --quiet`（SCC=0，`TS>700=23/23`）：全部 exit 0。

### Needs Real-Device / Manual Verification
- 浏览器中对中大规模三维矢量面右键切换「拉伸字段」（开启 ↔ 关闭），确认确认弹窗不被遮罩挡住、开始计算前全局 loading 遮罩先上屏显示对应文案、完成后自动关闭且防重复点击。
