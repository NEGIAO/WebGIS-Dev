# 范围框选基础功能失灵与延迟渲染修复（2D OL / 3D Cesium）

- **日期**：2026-12-30
- **范围**：
  - `frontend/src/domains/common/components/cesiumExtentFrame.ts`
  - `frontend/src/domains/common/components/CesiumExtentPicker.ts`
  - `frontend/src/domains/common/components/ExtentPicker.ts`
  - `frontend/tests/ui/extentPickerOverlayLifecycle.test.ts`（补充回归单测）
- **状态**：已完成（自动化门禁、类型检查、ESLint、7 组 72 条单测全部通过；待真机/浏览器交互复验）

---

## 一、问题现象

用户在 `BuildingFetchPanel`「抓取范围（WGS-84 经纬度）」区域反馈：
- 四个基础按钮（`重新框选`、`当前视图`、`隐藏/显示范围框`、`清除`）经常性失灵或点击无反应；
- 延迟非常高，常常需要移动屏幕后范围框才会出现或刷新。

---

## 二、根因分析（全链路排查）

### 1. Cesium 3D（`CesiumExtentPicker.ts` + `cesiumExtentFrame.ts`）

1. **`requestRenderMode = true` 下异步贴地图元未驱动刷新（直接导致「必须移动屏幕才显示」）**：
   - `ENABLE_REQUEST_RENDER_MODE = true`（`useCesiumRenderMode.ts`）。
   - 范围取景框使用了 `classificationType: TERRAIN` 的矩形、`clampToGround: true` 的折线与 `CLAMP_TO_GROUND` 标牌；这类贴地图元在 Cesium 内跨多帧异步构建。
   - 现有 `safeCesiumRequestRender()` 只调用一次 `scene.requestRender()`，既未推进 `viewer.dataSourceDisplay.update(viewer.clock.currentTime)`，也未在随后几帧继续泵送 `requestRender()`。相机静止时（点击「当前视图」「显示/隐藏范围框」「清除」或抬起鼠标提交框选），单帧渲染在图元就绪前就已结束，导致画面卡住直到用户拖动屏幕。
2. **拾取态卡死与交互冲突（直接导致「经常性失灵 / 点击无效」）**：
   - `startPick()` 仅在 `viewer.scene.canvas` 上监听 `LEFT_UP`；若拖拽后在画布外（如右侧面板或窗口外）松开鼠标，`LEFT_UP` 永不触发，`picking` 恒为 `true`（`重新框选` 按钮永久禁用）、相机旋转永久锁死。
   - 未监听 `Escape` 与右键取消拾取。
   - 仅禁用了 `controller.enableRotate`，未同步保存/禁用 `enableTranslate` 与 `enableTilt`，倾斜/2D/哥伦布视图下拖拽会带动相机平移或俯仰。
3. **地形与倾斜视角下拾取/视图范围失败**：
   - `pickScreenBoxLonLat()` 仅调用 `camera.pickEllipsoid`，地形高差或大倾角下会偏移或返回 `null`。
   - `readCesiumViewExtent()` 仅依赖 `camera.computeViewRectangle`，视角看到地平线或跨日期变更线时直接返回 `null`；且 `getMapViewExtent()` 在 `!viewer || !Cesium` 时静默 return 无任何提示。
4. **陈旧实体引用未重建**：
   - `syncOverlayVisibility()` 仅判断 `!this.previewEntity`，若外部 `entities.removeAll()` 或切换重建过图层，引用虽非空但已不在 `viewer.entities` 中，点击「显示范围框」只会修改幽灵实体 `show = true`。

### 2. OpenLayers 2D（`ExtentPicker.ts`）

1. **`DragBox` 短点击/取消导致 `picking` 永久卡死**：
   - `DragBox` 在拖拽距离 `< 8px` 时派发的是 `boxcancel` 而非 `boxend`（已读 `node_modules/ol/interaction/DragBox.js` 确认）。`ExtentPicker.ts` 未监听 `boxcancel` 也未监听 `Escape`，导致一次轻点后 `picking` 恒为 `true`、按钮永久禁用，且 `startPick()` 已提前调用 `clearOverlayLayer()` 清掉了旧范围框。
2. **覆盖层分离检查与即时重绘**：
   - `syncOverlayVisibility()` 未校验 `this.overlayLayer` 是否仍在 `map.getLayers()` 中；且添加/显隐/移除图层后未显式调用 `map.render?.()` 确保下一帧立即刷新。
   - `getMapViewExtent()` 在 `!map` 时静默 return 无提示。

---

## 三、选定方案（最小闭环、零破坏现有契约）

### `cesiumExtentFrame.ts`
- 新增 `flushCesiumExtentRender(viewer, frames = 10)`：
  - 按 `viewer` 维度用 `WeakMap` 维护**单实例有界 `postRender` 泵**（绝不叠加重复监听，归零或销毁自动摘除）；
  - 立即执行 `viewer.dataSourceDisplay?.update?.(viewer.clock?.currentTime)` + `viewer.scene?.requestRender?.()`；
  - 后续在 `postRender` 最多再泵送 `frames` 帧（确保异步贴地图元编译并上屏，静止零常驻 GPU 开销）。
- 新增 `cancelCesiumExtentRenderPump(viewer)` 供组件卸载清理。
- `pickScreenBoxLonLat()` 优先 `camera.getPickRay` + `scene.globe.pick`（函数存在且返回有效坐标时），否则回退 `camera.pickEllipsoid`。
- `readCesiumViewExtent()` 在 `computeViewRectangle` 失效时回退多点采样视口地表（角点 + 视口中下部），形成合法正向包围盒。
- `disposeExtentPickHandler()` 支持还原 `enableRotate` / `enableTranslate` / `enableTilt` 快照对象（兼容旧 boolean 参数）。

### `CesiumExtentPicker.ts`
- 全部可视化变更路径（提交框选、拖拽更新、`当前视图`、隐藏/显示范围框、清除、`watch(active)`、`watch(showOverlay)`）统一走 `flushCesiumExtentRender()`（拖拽中 `frames = 4`，提交/显隐/清除 `frames = 10`）。
- `startPick()`：
  - 保存并禁用 `enableRotate` / `enableTranslate` / `enableTilt`；
  - 挂载 `window` `mouseup` / `pointerup` / `blur` / `keydown(Escape)` 安全兜底与 `RIGHT_CLICK` 取消（`mouseup`/`pointerup` 使用 `setTimeout(0)` 让画布 `LEFT_UP` 优先处理，仅当仍处于 `picking` 时提交 `lastDragBbox` 或取消并恢复原范围框）；
  - `finishPick()` 统一清理上述监听并恢复相机控制。
- `syncOverlayVisibility()` 校验 `previewEntity` 与 `frame.entities` 是否仍存在于 `viewer.entities`，缺失时自动重建。
- `getMapViewExtent()` 在 `!this.isViewerReady(viewer) || !Cesium` 时给出 `extent.viewUnavailable` 提示。
- `onUnmounted()` 调用 `cancelCesiumExtentRenderPump()`。

### `ExtentPicker.ts`
- `startPick()`：
  - 先暂隐旧覆盖层（不立刻销毁），监听 `boxcancel` 与 `window` `keydown(Escape)`，取消时退出拾取并恢复原覆盖层；
  - 在 `cleanupInteraction()` 中清理 `Escape` 监听。
- `syncOverlayVisibility()` 校验 `overlayLayer` 是否仍在 `map.getLayers()` 中，缺失时重建，并调用 `map.render?.()`；`showExtentOverlay` / `clearOverlayLayer` 同样触发 `map.render?.()`。
- `getMapViewExtent()` 在 `!map` 时给出 `extent.viewUnavailable` 提示。

---

## 四、验收标准

1. **Cesium 3D**：
   - `flushCesiumExtentRender` 同步推进 `dataSourceDisplay.update` 并有界泵送多帧（无重复监听、归零自动解绑）。
   - `LEFT_UP` 丢失（画布外松开）/ `Escape` / 右键均能退出 `picking` 并恢复相机控制与原范围框。
   - 倾斜/地平线视角下 `readCesiumViewExtent` 可通过视口采样返回有效范围。
   - 外部移除实体后 `revealOverlay()` 自动重建并刷新渲染。
2. **OpenLayers 2D**：
   - 轻点 `< 8px` 触发 `boxcancel` 或按 `Escape` 后自动退出 `picking` 并恢复旧范围框。
   - 外部移除图层后 `revealOverlay()` 自动重建并调用 `map.render()`。
3. 全部既有与新增单测、`typecheck`、`eslint` 及仓级门禁通过；不触碰无关文件，不执行 `git push`。

---

## 五、执行与验证结果

### Automated Verified（已自动化通过）

1. **仓级门禁（退出码全部为 0）**：
   - `python Scripts/CheckStructureTree.py --quiet` → 通过
   - `python Scripts/CheckDocumentation.py --quiet` → 通过
   - `python Scripts/CheckDomainDeps.py frontend/src` → `TOTAL: 0`
   - `python Scripts/CheckVueParadigm.py frontend/src` → 92 个范式化组件全部通过
   - `python Scripts/CheckUiConventions.py` → 通过（`hardcoded_hex: 169`、`inline_svg: 12`、`select: 0`、`z_index: 0`）
   - `python Scripts/CheckArchGuardrails.py --quiet` → 通过（将相机控制锁、窗口兜底、事件绑定、TOC 候选加载及实体存活校验抽入 `cesiumExtentFrame.ts`，`CesiumExtentPicker.ts` 保持 689 行，`TS>700=23/23`）
2. **前端检查与测试（`frontend/`）**：
   - `npm run typecheck` → **exit 0**
   - `npx eslint src/domains/common/components/cesiumExtentFrame.ts src/domains/common/components/CesiumExtentPicker.ts src/domains/common/components/ExtentPicker.ts --max-warnings=0` → **exit 0**
   - `npx vitest run tests/ui/extentPickerOverlayLifecycle.test.ts tests/ui/extentPickerEngineBridge.test.ts tests/ui/cesiumExtentAspectLock.test.ts tests/ui/extentFrameStyle.test.ts tests/extent/` → **7 test files / 72 tests passed**

### Needs Real-Device / Manual Verification（待人工 / 浏览器复验）

- 在 3D Cesium 静止相机下依次点击「当前视图」「隐藏/显示范围框」「清除」「重新框选」，确认范围框无需移动屏幕即可即时显示/消失，且拖拽期间无明显卡顿。
- 在 3D 倾斜视角（可见地平线）下点击「当前视图」，以及拖拽后移到右侧面板松开鼠标 / 按 `Esc` / 右键取消，确认不会卡死在 `picking` 态且相机控制恢复正常。
- 在 2D OpenLayers 下轻点 `< 8px` 或按 `Esc` 取消框选，确认按钮恢复可点且旧范围框自动恢复。
