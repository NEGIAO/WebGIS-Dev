# 2026-12-28 三项 Bug 修复设计记录

## 背景与目标

修复用户反馈的三项缺陷：

1. **移动端符号系统模板预览适配（`.template-grid`）**：`TOCStyleTab.vue` 中符号模板网格固定为 3 列，在触屏/窄屏设备上卡片被挤压、预览与文字严重截断；`PortrayalShowcasePanel.vue` 的 `.tpl-card` 缺少 `min-width: 0`，窄屏下长名称可能撑宽网格列。
2. **三维矢量图层高度拉伸字段开放到右键菜单**：此前仅 `geojsonLoader.ts` 硬编码 `HEIGHT_PROPERTY_KEYS = ['height_m', 'height', 'HEIGHT', 'Height', 'altitude', 'elevation']` 自动拔高，未包含 `h`/`H`，且用户无法在右键菜单中按图层属性字段切换拉伸字段或取消拉伸（贴地）。
3. **Cesium 1.146 渲染崩溃 `TypeError: Cannot read properties of undefined (reading 'clone')`**：堆栈指向 `Cesium.js:5013:3664`（`Nwe` → `Dr.update`）。

## 根因分析

### 1. `.template-grid` 移动端适配
- `frontend/src/domains/common/layer-tree/components/TOCStyleTab.vue`
  - 第 781 行 `.template-grid` 定义为 `repeat(3, minmax(0, 1fr))`。
  - 第 1209 行 `@media (pointer: coarse)` 仅调整了 `.field-grid` / `.tools-grid` / `.break-controls-row` 与 `.tpl-card` 的 `min-height`，遗漏 `.template-grid` 列数降级。
  - 同时缺少 `@media (max-width: 480px)` 规则，导致桌面窄窗口 / 移动视口模拟（无 `pointer: coarse`）下仍为 3 列。
- `frontend/src/domains/common/portrayal/components/PortrayalShowcasePanel.vue`
  - 已有 `@media (pointer: coarse)` 下 2 列 `.template-grid`，但缺少 `@media (max-width: 480px)`，且 `.tpl-card` 缺少 `min-width: 0`。

### 2. 三维矢量高度拉伸字段
- `geojsonLoader.ts` 内的高度字段列表缺少 `h` / `H`（大小写不敏感优先匹配）。
- `CesiumLayerRecord`、TOC 节点、`contextMenu.ts`、`TOCTreeItem.vue/.ts`、`cesiumTocActions.ts`、`useCesiumLayerAdapter.ts` 均无拉伸字段元数据与交互通道。
- 已有 `set-material`（`ThemedSelect` 内嵌在右键菜单 `.menu-opacity-item` 行）作为成熟范式，可直接复用。

### 3. Cesium `Nwe` → `Dr.update` 崩溃
在 `frontend/public/cesium/Cesium.js` 第 5013 行定位到确切源码：
- 函数 `Nwe`（即 Cesium `Primitive.js` 的 `recomputeBoundingSpheres`）：
  ```js
  for (i = 0; i < s; ++i) {
      let b = a[i], x = e._batchTable.getBatchedAttribute(i, n, new m);
      b = r[i].clone(b), _oe(b, x, o[i]);
  }
  ```
- 同文件的三个相邻函数 `Dwe`、`poe`、`$we` 均做了 `if (!defined(instanceBoundingSpheres[i])) continue;` 守卫，唯独 `Nwe` 遗漏了判空。
- 当带 `offset` batch table 属性的图元（如 `RELATIVE_TO_GROUND` 拉伸多边形）中存在个别退化/零面积/无效几何导致 `_instanceBoundingSpheres[i]` 为 `undefined` 时，`r[i].clone(b)` 直接抛错并永久停止 Cesium 渲染循环。

## 受影响模块与方案

### 1. 移动端 `.template-grid`
- `TOCStyleTab.vue`：在 `@media (pointer: coarse)` 中将 `.template-grid` 改为 2 列并适当放宽间距、预览区高度与字号；补充 `@media (max-width: 480px)` 2 列适配。
- `PortrayalShowcasePanel.vue`：`.tpl-card` 增加 `min-width: 0`，补充 `@media (max-width: 480px)` 下 `.template-grid` 2 列适配。

### 2. 三维矢量高度拉伸字段右键菜单
- 新增共享纯函数模块 `frontend/src/domains/cesium/composables/dataImport/vectorExtrusion.ts`：
  - `DEFAULT_HEIGHT_PROPERTY_KEYS` 覆盖 `height_m`、`height`、`h`、`elevation`、`altitude`（大小写不敏感优先匹配）。
  - `MAX_EXTRUDE_METERS = 1500`（与现有行为一致）。
  - `hasExtrudableHeight(geojsonData)`、`pickDefaultExtrusionField(dataSource, Cesium)`、`detectExtrusionFields(dataSource, Cesium)`（按默认优先级在前、其余正数值字段字母序在后）、`applyVectorExtrusionField(dataSource, Cesium, field)`（`field === ''` 时恢复贴地，有效数值按 `RELATIVE_TO_GROUND` 从 0 拉伸至字段值，缺失/非法要素回落贴地）。
  - 使用 `WeakMap` 缓存实体集合扫描结果（按实体数失效），避免 Vue 同步时重复遍历大图层。
- `geojsonLoader.ts`：复用 `vectorExtrusion.ts`，默认按 `height_m` / `height` / `h` / `elevation` / `altitude`（不区分大小写）自动拔高，并将 `extrusionField`、`extrusionFields` 写入返回记录。
- `frontend/src/domains/common/layer-tree/protocol.ts`：新增 `TOC_MENU_COMMANDS.EXTRUSION_FIELD = 'set-extrusion-field'`。
- `frontend/src/domains/common/layer-tree/menu/types.ts`：`TocMenuCapabilities` / `TocMenuNode` 新增 `canSetExtrusionField`、`extrusionField`、`extrusionFields`。
- `frontend/src/domains/common/layer-tree/menu/contextMenu.ts`：在 `threeD` 组内渲染「拉伸字段」下拉选项（首项为 `不拉伸（贴地）`）。
- `frontend/src/domains/common/layer-tree/components/TOCTreeItem.vue` & `TOCTreeItem.ts`：复用 `menu-opacity-item` + `ThemedSelect` 渲染与触发 `data-set-extrusion-field` 事件。
- `frontend/src/domains/cesium/stores/cesiumLayerTypes.ts`、`cesiumLayers.ts`、`cesiumLayerNodeBuilder.ts`、`cesiumTocActions.ts`、`useCesiumLayerAdapter.ts`：打通元数据存储、同步、节点能力声明、动作分发及场景应用（应用后同步 `presentation.sync()` 与 `requestRender()`）。

### 3. Cesium `Primitive` 边界球修复
- 参照既有 `composables/core/billboardReuseFix.ts` 范式，新增 `frontend/src/domains/cesium/composables/core/primitiveBoundingSphereFix.ts`：
  - 幂等包装 `Cesium.Primitive.prototype.update`。
  - 仅在 `_recomputeBoundingSpheres` 为真、存在 `offset` 属性索引且 `_instanceBoundingSpheres` 含空值时介入。
  - 在 `COMBINED -> COMPLETE` 或已 `COMPLETE` 状态下安全跳过原生 `Nwe`，由守卫版重算逻辑跳过 `!Cesium.defined(r[i])` 项、合并有效球体、投影至 2D（非 `scene3DOnly`）并调用 `Primitive._updateBoundingVolumes`。
  - 若图元尚未完成（`_geometries` 仍存在）或当前隐藏（`!this.show`），恢复 `_recomputeBoundingSpheres = true` 以待后续帧安全重算。
- 在 `frontend/src/domains/cesium/composables/core/cesiumRuntime.ts` 中调用 `installPrimitiveBoundingSphereFix(Cesium)`。

## 验收标准

1. `TOCStyleTab.vue` 与 `PortrayalShowcasePanel.vue` 在 `@media (pointer: coarse)` 与窄屏（`<= 480px`）下 `.template-grid` 均为 2 列，卡片不溢出。
2. `hasExtrudableHeight` 与默认拉伸字段检测均支持 `height_m`、`height`、`h`、`elevation`、`altitude`（大小写不敏感）；右键菜单对含可用数值字段的三维矢量面图层展示「拉伸字段」下拉（含「不拉伸（贴地）」），切换后场景立即重算拉伸/贴地并更新 `presentation.sync()`。
3. 当 `Cesium.Primitive._instanceBoundingSpheres` 含 `undefined` 且存在 `offset` 属性时，`update()` 不再抛 `Cannot read properties of undefined (reading 'clone')`，并正确为有效实例更新边界球。
4. 相关 Vitest 单测、类型检查、ESLint 及仓库一致性门禁全部通过；同步更新 `Docs/Guide/frontend-structure.md`。

## 实施补充

- `cesiumLayers.ts` 新增拉伸字段元数据同步后达 722 行，触发 `CheckArchGuardrails` 的 `TS>700` 基线门禁（24/23）。已将差量同步纯函数拆分至 `frontend/src/domains/cesium/stores/cesiumLayerSync.ts`，`cesiumLayers.ts` 回落至 700 行以内，并同步更新 `Docs/Guide/frontend-structure.md`。

## 验证结果

### Automated Verified
- `python Scripts/CheckStructureTree.py --quiet`: 通过（1089 条目，漏登记 0，幽灵条目 0）
- `python Scripts/CheckDocumentation.py --quiet`: 通过（后端 205，TODO 46）
- `python Scripts/CheckDomainDeps.py frontend/src`: 通过（TOTAL: 0）
- `python Scripts/CheckVueParadigm.py frontend/src`: 通过（92 个范式化组件全部通过）
- `python Scripts/CheckUiConventions.py`: 通过（全部指标持平基线）
- `python Scripts/CheckArchGuardrails.py --quiet`: 通过（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）
- `cd frontend && npm run typecheck`: 通过（退出码 0）
- `cd frontend && npx eslint src --max-warnings=0`: 首次检查后修复 `cesiumLayers.ts` 未用导入，二次定向 `eslint` 通过（退出码 0，0 warnings）
- `cd frontend && npx vitest run`（8 个相关测试文件）: 全部通过（61/61 tests），含新增：
  - `tests/cesium/buildingImportOpaque.test.ts`：`h`/`H` 默认字段识别、`detectExtrusionFields` / `pickDefaultExtrusionField` / `applyVectorExtrusionField`、右键菜单 `set-extrusion-field` 项、`handleCesiumLayerTreeAction` 分流及 `reconcileImportedRecords` 保留用户所选 `''` 状态
  - `tests/cesium/primitiveBoundingSphereFix.test.ts`：`undefined` 实例边界球跳过、隐藏图元延迟重算及重复安装幂等

### Needs Real-Device / Manual Verification
- 移动设备 / 窄屏真机打开图层样式面板与模板演示浮窗，确认 `.template-grid` 2 列卡片视觉、触控点击及长文案截断正常。
- 在三维场景中导入含 `height`、`h` 及自定义数值字段的矢量面图层（GeoJSON / SHP / KML），通过右键菜单「拉伸字段」在默认字段、其他字段与「不拉伸（贴地）」间切换，观察体块拉伸、地形贴合与描边更新。
- 在线上曾经复现 `TypeError: Cannot read properties of undefined (reading 'clone')` 的同一批三维面数据/地形组合下操作视角与缩放，确认 Cesium 渲染循环不再停止。
