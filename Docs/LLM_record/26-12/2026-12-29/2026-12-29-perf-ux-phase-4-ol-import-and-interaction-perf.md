# Phase 4 性能与体验优化执行日志：OL 大数据导入防冻屏、底图按需挂载与双引擎交互丝滑化

> 日期：2026-12-29
> 阶段范围：`P4.1` → `P4.5`（[`phase-4-ol-import-and-interaction-perf.md`](../../../TODO/perf-ux-2026-12/phase-4-ol-import-and-interaction-perf.md)）
> 所属总纲：[`2026-12-29-performance-ux-optimization-master-plan.md`](../../../TODO/2026-12-29-performance-ux-optimization-master-plan.md)
> 执行基线：HEAD `5686fe15f`（Phase 1 已提交）+ 索引区已暂存的 Phase 2 与 Phase 3 已验证改动（完整保留，不回退）

## 一、目标与永久锁定红线

- **目标**：依次完成 `P4.1`–`P4.5`，消除 4k–10k 要素矢量导入主线程冻结与双倍内存开销、将 OL 110+ 底图改为按需实例化并消灭 `O(N²)` 扫描、补齐卸载清理、节流 OL/Cesium 交互热路径、移除远程服务适配器与大气参数 `{ deep: true }` 监听、分帧编译 Cesium 表达、合并 KML 双次 DOM 解析、协作式 OL CRS 重声明并打通 2D↔3D 结构化零往返传输。
- **永久锁定红线（绝不修改/违背）**：
  1. `frontend/src/domains/ol/layer/composables/useTileHDRendering.ts` 默认值保持 `true`（不触碰）。
  2. `debugShowFramesPerSecond = true`、`min-enhanced.js`、`frontend/public/demo/*`、`frontend/vite.config.ts` 均不触碰。
  3. 严守前端三域隔离（`common` 不引 `ol`/`cesium`，`ol` 与 `cesium` 不互引；跨引擎传递仅位于 `frontend/src/app/`）。
  4. 保持 `FE SCC=0`、`barrels=7/7`、`TS>700 <= 23`（重点盯紧 `useCesiumDrawMeasure.ts` 现 691 行，必须 `≤ 700`）。
  5. 严禁 `CheckBundleBudget.py --update`（仅只读校验），严禁 `git push`。

## 二、分项设计与验收标准

1. **`P4.1` 矢量序列化与属性表数据集彻底惰性化（OL + Cesium）**
   - `useCreateManagedVectorLayer.ts` 停止导入即 `serializeManagedFeatures(features, name)`，改为 `features: null` + 缓存 `resolveFeatures()` 闭包（随 `source.getRevision()` / `record.revision` / `record.name` 失效）。
   - `useManagedLayerRegistry.ts` `resolveLayerRevision` 纳入 `explicitRevision` 与 `sourceRevision`，出站透传 `resolveFeatures` 而不触发执行。
   - `useMapUIEventHandlers.ts` 编辑/删除在 `features` 为 `null` 时直接依赖要素修改 + `featureCount` 更新 + `bumpLayerRevision`。
   - `layerSnapshot.ts` 在 `features` 缺失/为空时按需调用 `resolveFeatures()`。
   - `attrStoreHelpers.ts` 将行 `extent` 改为惰性 getter（导出 `getRowExtent`）；`useAttrStore.ts` 支持隐藏态延迟构建、有 `revision` 时跳过 `computeDatasetSignature`、打开/切换图层时按需 `materializeLayer`。
   - `cesiumAttrDataset.ts` 将 `extent` 与 `searchText` 均改为惰性缓存 getter。

2. **`P4.2` OL 110+ 底图 `TileLayer` 惰性创建、`O(1)` Map 查找与卸载清理**
   - `useBasemapLayerBootstrap`、`useMapBasemapInstances`、`useBasemapStateManagement`、`useBasemapSwipe`、`MapContainer.ts` 统一使用 `Map<string, any>` 消除 `O(N²)` `configs.find()`。
   - 启动期仅实例化可见预设栈图层（`item.visible === true`）；切换至未创建底图时按需实例化并挂入 `ol.Map`。
   - `MapContainer.ts` `layerList` 改 `shallowRef` 替换引用更新；合并重复启动刷新。
   - `useMapBootstrap.ts` `onUnmounted` 补齐 `overviewImagerySource` 中止与全部 `layerInstances` 销毁/释放。

3. **`P4.3` OL 坐标/点选热路径节流与 3D 绘制/拖拽 `MOUSE_MOVE` rAF 合并**
   - `useMapEventHandlers.ts` 对 `change:center`/`touchmove` 使用 rAF + `80ms` 节流与 `1e-6` 精度阈值，`moveend` 立即 flush，卸载取消；`singleclick` 无修饰键且无可见 `tileGridInfo` 层时首个有效命中即返回 `true` 早停。
   - `useCesiumDrawMeasure.ts`（严守 `≤ 700` 行）与 `drawHandleRegistry.ts` 将高频 `MOUSE_MOVE` 合并为单 rAF 帧内执行 `pickEarthPoint` + 预览/几何更新，`release`/取消/销毁时取消挂起帧（拖拽松手同步 flush 最终落点）。

4. **`P4.4` 去除远程服务适配器与大气参数 `{ deep: true }` 监听**
   - `olRemoteServiceAdapter.ts` 与 `cesiumRemoteServiceAdapter.ts` 移除 `{ deep: true }`，改为浅层摘要对比；仅显隐/透明度变化时增量更新对应图层而不触发全列表 `raiseToTop` / `reconcileLabels` / `syncLabels`。
   - `useCesiumAtmosphereAndHud.ts` 移除两个 `{ deep: true }` watch，改浅元组监听 + 属性脏值缓存 + rAF 合并写入。

5. **`P4.5` 分帧 `cesiumEntityCompiler`、单次 KML DOM 解析与跨引擎零串行序列化**
   - `cesiumEntityCompiler.ts` 用零分配 `symbolsEqual` 替代 `JSON.stringify`；大实体集（`>250`）在提供 `onAsyncBatchComplete` 时首帧编译 250 条并分帧续编（带 `compileEpoch` 取消守卫）。
   - `utils.ts` + `kmlLoader.ts` `parseKmlPolygonStackingRanks` 支持接收已解析 `Document`，`prepareKmlText` 仅调用 1 次 `DOMParser`。
   - `useLayerCrsRedeclare.ts` 复用 `readGeoJsonCooperatively`。
   - `useManagedLayerStyle.ts` 用标量指纹键替代 `JSON.stringify([text, effective])`，单字段模式直读 `feature.get(field)`。
   - 2D↔3D 跨引擎传递直传结构化 GeoJSON 对象（绕过 `JSON.stringify` → `File` → `JSON.parse` 往返）。

## 三、实测验证结果

### Automated Verified

- **类型检查与 Lint**：`cd frontend; npm run typecheck` 通过；`npx eslint src --max-warnings=0` 通过。
  - 期间自主修复 4 处 TS 报错：`kmlLoader.ts` `loadKMZ` 漏解构 `xmlDoc`、`layerSnapshot.ts` `features`/`reduce` 显式类型标注、`MapContainer.ts` `globalThis.Map` 避让 `import type Map`、`useManagedLayerStyle.ts` 对齐真实 `LabelSpec` 字段（`borderColor`/`borderWidth`/`borderRadius`/`padding`/`paddingX`/`paddingY`/`repeat`/`maxLength`/`declutter`）。
- **单元测试**：`npx vitest run` **211/211 文件、1442/1442 用例全绿**（15.51s），含新增 [phase4PerfOptimizations.test.ts](../../../../frontend/tests/perf/phase4PerfOptimizations.test.ts)。
  - 首轮跑测自主捕获并修复 3 类问题：① `tests/portrayal/olLayerNameLabels.test.ts` 发现 `olRemoteServiceAdapter`/`cesiumRemoteServiceAdapter` 浅摘要 `labelSig` 漏含子层 `label`/`title` 导致子层重命名跳过标签重建（已两端同步补齐）；② `tests/cesium/kmlSourceHeight.test.ts` 在 Node 无 `DOMParser` 环境抛 `ReferenceError`（已为 `kmlLoader.ts` 与 `utils.ts` 补 `typeof DOMParser === 'function'` 守卫）；③ 修正 `phase4PerfOptimizations.test.ts` 测试桩（`XYZ` 源、注释剥离、`name.children: []`）。
- **生产构建**：`npm run build` 通过（11.78s）。
- **包体积门禁（只读 `python Scripts/CheckBundleBudget.py`，未执行 `--update`）**：**PASS（5/5 全为 `TIGHTEN`）**：
  - `cesium_container_closure_gzip_kb`：`711.18 kB` · 基线 `833.84 kB`（`−122.66`，`TIGHTEN`）
  - `entry_closure_gzip_kb`：`81.73 kB` · 基线 `83.96 kB`（`−2.23`，`TIGHTEN`）
  - `entry_js_gzip_kb`：`81.09 kB` · 基线 `83.33 kB`（`−2.24`，`TIGHTEN`）
  - `home_view_closure_gzip_kb`：`514.67 kB` · 基线 `577.31 kB`（`−62.64`，`TIGHTEN`）
  - `landing_view_closure_gzip_kb`：`110.52 kB` · 基线 `113.18 kB`（`−2.66`，`TIGHTEN`）
- **全部 8 项仓库门禁 PASS**：
  - `CheckStructureTree.py --quiet`：FE 1093/1093 · BE 207/207 · TODO 47/47（零漏登/零幽灵）
  - `CheckDocumentation.py --quiet`：PASS
  - `CheckConfigRegistry.py -q`：PASS
  - `CheckDomainDeps.py frontend/src`：`TOTAL: 0`
  - `CheckVueParadigm.py frontend/src`：92/92 PASS
  - `CheckUiConventions.py`：PASS（z-index 0 / select 0 / svg 12 / hex 169）
  - `CheckVersionConsistency.py`：`V3.7.62` OK
  - `CheckArchGuardrails.py --quiet`：`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`
- **行数与永久锁定红线复核**：
  - `useCesiumDrawMeasure.ts`：**684 行**（≤ 700）；`useCesiumDataImport.ts`：**679 行**（≤ 700）。
  - `useTileHDRendering.ts`：`git diff HEAD` 为空（默认值仍为 `true`）。
  - `useCesiumBootstrap.ts:495`：`viewer.scene.debugShowFramesPerSecond = true;` 原样保留。
  - `min-enhanced.js`：`hashMode: true`、`screenRecord: true`、`sendSpaPv: true` 原样保留。
  - `frontend/public/demo/*` 与 `frontend/vite.config.ts`：`git status -s` 为空。

### Needs Real-Device / Manual Verification

- [ ] 导入 4,207 面大疆限飞区 KML / 大型 GeoJSON：导入尾段无明显冻屏；打开属性表后排序、搜索、视图范围筛选与 CSV 双模式导出均正确。
- [ ] OL 主图 `tileHDRendering=true` 保持高清；底图快速切换、卷帘对比及组件卸载无残留泄漏。
- [ ] 移动端平移/双指缩放与远程服务透明度拖拽流畅；3D 绘制预览与顶点拖拽在高回报率鼠标下跟手。
- [ ] 2D↔3D 互导大矢量图层无白屏卡顿，样式与标注保持一致。
