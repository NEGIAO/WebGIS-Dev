# 唯一值分类高基数（>60 / >256）渲染截断修复

- **日期**：2026-12-30
- **触发样本**：`C:\Users\NEGIAO\Desktop\测试数据\geojson\县.geojson`（EPSG:4490 / CGCS2000，2891 条要素，字段 `区县名` 含 2853 个唯一值）

## 1. 现象与根因

用户对投影转换后的全国县级 GeoJSON 执行「唯一值分类」渲染时，仅前 60 个县被赋予彩色填充，其余 2793 个县全部落入默认灰色（`#94a3b8`）。

经排查，存在两处硬编码上限及两处高基数性能瓶颈：

1. **草稿生成截断**（`frontend/src/domains/common/portrayal/classification.ts`）：
   - `buildUniqueRuleDrafts` 默认 `maxClasses = 60`，且硬上限钳制为 `Math.min(256, ...)`；
   - `usePresentationEditor.ts` 调用时未传 `maxClasses`，导致 2853 个唯一值被直接截断为 60 条规则。
2. **文档校验上限**（`frontend/src/domains/common/portrayal/documents.ts`）：
   - `normalizeRenderer` 对 `renderer.type === 'unique'` 校验 `input.values.length > 256` 并抛出 `PortrayalValidationError('renderer', '无效分类规则')`（对比 `featureOverrides` 已允许 `100000`）。
3. **图例构建 O(N²) 克隆**（`frontend/src/domains/common/portrayal/layout.ts`）：
   - `buildLegend` 在循环内为每条规则调用 `mergePresentation(document, ...)` → `JSON.parse(JSON.stringify(document))`，当规则数达到 2853 时会产生 800 万级对象克隆，严重卡顿主线程。
4. **规则列表 DOM 全量渲染**（`frontend/src/domains/common/layer-tree/components/TOCStyleTab.vue`）：
   - `v-for` 直接渲染全部 `presentation.rules.value`，2853 条包含 `<input type="color">` 和 `<input type="text">` 的规则行会导致面板渲染卡顿。

## 2. 方案设计

- 导出共享常量 `MAX_UNIQUE_CLASSES = 50000`（`classification.ts`），作为 `buildUniqueRuleDrafts` 的默认值与硬上限，同时在 `documents.ts` 的 `normalizeRenderer` 中复用该常量，保持前后端/校验与草稿一致。
- 保留 `buildUniqueRuleDrafts(..., { maxClasses })` 的显式入参语义，不破坏 `buildingBatchStyling.ts` 与现有单测对较小 `maxClasses` 截断的预期。
- 优化 `layout.ts` 的 `buildLegend()`：预先构造一次 `single` 文档，循环内浅拷贝 `symbolOverrides` 并调用 `resolvePresentation`，将复杂度从 O(N²) 降至 O(N)。
- 在 `TOCStyleTab.ts` / `TOCStyleTab.vue` 中为规则列表增加轻量分页展示（默认渲染前 60 条，提供「显示更多（剩余 N 条）」按钮），**完整 2853 条规则仍全部保留并参与地图渲染与提交**，仅避免 DOM 节点爆炸；切换分类字段或模式时自动重置为 60 条。
- 同步中英文文案 `locales/zh-CN/portrayal.ts` 与 `locales/en-US/portrayal.ts`。

## 3. 验收标准

- `buildUniqueRuleDrafts` 在未指定 `maxClasses` 时可完整生成 2853+ 个唯一值规则，`truncated === false`。
- `normalizeRenderer` / `createStyleDocument` 接受 2853+ 条 `unique` 规则且 `resolvePresentation` 正确命中每一项。
- `buildLegend` 处理 3000 条规则无明显卡顿。
- `classification.test.ts` 与相关 portrayal 单测、typecheck、eslint、仓库一致性门禁全部通过。

## 4. 验证记录

### Automated Verified

- `npx vitest run tests/portrayal/`：20 passed / 201 passed（含新增的 2853 个县级唯一值端到端分类、文档校验、`resolvePresentation` 命中末项与 `buildLegend` 回归用例）。
- `npm run typecheck` (`vue-tsc --noEmit`)：通过（0 错误）。
- `npx eslint <modified files> --max-warnings=0`：通过（0 错误 / 0 警告）。
- `python Scripts/CheckDomainDeps.py frontend/src`：`TOTAL: 0`，通过。
- `python Scripts/CheckVueParadigm.py frontend/src`：92 个范式化组件全部通过。
- `python Scripts/CheckUiConventions.py`：UI 约定门禁通过。

### Needs Real-Device / Manual Verification

- 在浏览器中导入 `C:\Users\NEGIAO\Desktop\测试数据\geojson\县.geojson` 并执行投影转换后，切换「样式 → 唯一值 → 区县名」，确认 2853 类全部正常着色（不再只有前 60 类有颜色），且规则列表默认只渲染前 60 行、点击「显示更多 / 显示全部」可流畅展开。

## 5. 后续修复：3D 组合符号轮廓偏移与分类填充外接矩形串色

### 5.1 Entity 路径贴地切换重建派生轮廓（`cesiumEntityCompiler.ts`）

- 现象：面从非贴地（如 `height: 0`）切换为贴地后，原地改写 `part.polyline.clampToGround` 无法保证 Cesium `PolylineVisualizer` 切换几何 updater，导致面贴合地形而轮廓停留在椭球面产生视差偏移。
- 修复：仅在 `clampToGround` 语义与有效 `classificationType`（缺失时按 `ClassificationType.BOTH` 对齐）均未变化时原地更新；发生变化时销毁并重建派生折线，并显式写入 `classificationType`。

### 5.2 GPU 合批 `GroundPrimitive` 重叠外接矩形串色（`vectorPrimitiveBatch.ts`）

- **根因**（经 Cesium 1.146 `ClassificationPrimitive` 与 `ShadowVolumeAppearanceFS` 源码确认）：
  - `vectorPrimitiveBatch.ts` 的 `buildPolygons()` 将全部 3,577 个县级面实例塞入**单个** `Cesium.GroundPrimitive`；
  - 单个 `GroundPrimitive` 内所有实例共享同一个 stencil 通道（所有多边形并集标记 `stencil != 0`）；
  - 颜色通道（`depthTest: false`, `stencilTest: NOT_EQUAL 0`, `zPass: ZERO`）下，`ShadowVolumeAppearanceFS` 的 `CULL_FRAGMENTS` 仅按每个实例的**轴对齐外接矩形 `boundingRectangle`**（`uv.x`/`uv.y` ∈ `(0, 1)`）裁剪，**不按真实多边形轮廓裁剪**；
  - 当相邻或凹形多边形的 `boundingRectangle` 重叠时，实例颜色会溢出到邻居多边形区域，沿经纬度直线裁切填充并出现「方块化」错位，而 `GroundPolylinePrimitive` 轮廓线保持正确。
  - Cesium 原生 `StaticGroundGeometryColorBatch` 通过按不重叠 `boundingRectangle` 分批创建多个 `GroundPrimitive` 规避该问题。对 `县.geojson`（3,577 个面环部分）实测只需 **8** 个不重叠批次即可覆盖全部数据。
- **方案**：
  - 在 `vectorBatchGeometry.ts` 新增纯函数 `partitionNonOverlappingRectBatches`（扫描线 O(N log N) 不重叠矩形分批，处理跨日期变更线与安全 padding `1e-6` rad）；
  - 在 `vectorPrimitiveBatch.ts` 中将 `polyObj` 改为 `polyObjs: any[]`，按 `geometry.rectangle`（回退 `poly.outer` 弧度包围盒）分批创建独立 `GroundPrimitive`（每批独立 `appearance`，防止销毁时互相污染），并将 `MAX_OUTLINE_POLYGONS` 从 `3000` 提至 `5000`；
  - 重建面批次时若轮廓线走复用分支，通过 `groundCollection?.raiseToTop?.(outlineObj)` 保持轮廓线绘制在填充上方；
  - `setOpacity` 与 `dispose` 遍历全部 `polyObjs`。
- **验证结果**：
  - `npx vitest run tests/cesium/vectorPrimitiveBatch.test.ts tests/portrayal/`：21 passed / 210 passed（含新增 `partitionNonOverlappingRectBatches` 单元测试与 L 形嵌套/共边多边形分类分批回归测试）。
  - `npm run typecheck` (`vue-tsc --noEmit`)：通过（0 错误）。
  - `npx eslint src/domains/cesium/composables/dataImport/vectorBatchGeometry.ts src/domains/cesium/composables/dataImport/vectorPrimitiveBatch.ts tests/cesium/vectorPrimitiveBatch.test.ts --max-warnings=0`：通过（0 错误 / 0 警告）。
  - `python Scripts/CheckDomainDeps.py frontend/src`：`TOTAL: 0`，通过。
  - **Needs Real-Device / Manual Verification**：请在浏览器刷新后重新在 3D 中加载 `县.geojson`（或 2D→3D 导入）并应用唯一值分类，放大检查各个区县填充是否严格贴合轮廓线、无方块化串色或缺失。

## 6. 同类问题全库排查与集中修复

对 `portrayal` / `cesium` / `ol` / `layer-tree` 全路径扫描了 `GroundPrimitive` / `ClassificationPrimitive` 实例化、分类上限、O(N²) 循环与 `clampToGround` 原地修改，共发现并修复 4 处同类问题（`geojsonStyleExchange.ts` 的 256 阈值有显式单测保护，属有意兜底 `sourceStyles`，保持不动；`heightLimitAnalysis.ts` 仅含单个实例，无串色风险）：

1. **`vectorPrimitiveBatch.ts` — 分类广告牌点忽略类别配色与 `setOpacity` 覆盖色相**：`buildPoints` 在 `billboard-collection` 分支此前仅用 `base` 生成一张 SVG 并将 `color` 硬编码为白色，`setOpacity` 也重置为白色。现按类别缓存 forged SVG 图像（同色系复用），分类 `iconUrl` 保留类别着色并在 `setOpacity` 后维持色相。
2. **`vectorPrimitiveBatch.ts` — `single` + `featureOverrides` 被忽略**：`isClassified()` 此前只判断 `doc.renderer.type !== 'single'`，导致单符号图层上的逐要素覆盖色失效。现同时检查 `Object.keys(doc.featureOverrides || {}).length > 0`。
3. **`usePresentationEditor.ts` — `buildRenderer()` O(N²) 查找**：`unique` / `class-breaks` / `rules` 三个分支均在 `.map()` 内调用 `baseline.findIndex(...)`（2853 类约 814 万次比较）。现改为预先构建 `baselineIndexById` `Map` 实现 O(N) 构建。
4. **`cesiumEntityCompiler.ts` — 折线 `casing` 外衬线贴地切换未重建**：外衬线此前直接复用 `entity.polyline.clampToGround` 属性且缺少 `classificationType` 与相对 `zIndex`（固定 `-1`）。现监听 `clampToGround` / `classificationType` / `zIndex` 变化自动销毁并重建外衬线，保持 `ownerZ - 1` 的叠放关系。

### 验证结果

- `npx vitest run tests/portrayal/ tests/cesium/vectorPrimitiveBatch.test.ts tests/cesium/buildingBatchInteractiveTerrainThematic.test.ts`：22 passed / 220 passed（新增分类广告牌着色/透明度保留、`single + featureOverrides` 及折线外衬线贴地切换回归用例）。
- `npm run typecheck` (`vue-tsc --noEmit`)：通过（0 错误）。
- `npx eslint <all modified files> --max-warnings=0`：通过（0 错误 / 0 警告）。
- `CheckDomainDeps.py`（`TOTAL: 0`）/ `CheckVueParadigm.py`（92 个范式化组件全部通过）/ `CheckUiConventions.py`：全部通过。
