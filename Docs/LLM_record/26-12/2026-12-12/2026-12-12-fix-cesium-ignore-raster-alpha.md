# 2026-12-12 修复三维栅格右键「忽略透明通道」：补状态字段与重算链路（V3.7.29 / L2）

## 日期与时间
2026-12-12 12:10

## 任务等级
L2（跨模块 Bug 修复：Cesium 渲染 / 元数据店 / TOC 动作 / 单测，共 ≥3 文件协同）。并入并行会话归并后的正式版本 **V3.7.29**（本项在开发期的内部迭代号为 V3.7.31，按用户明确指令不作为正式版本号）；README 三处已就位，本会话仅在 CHANGELOG V3.7.29「一、栅格背景透明」条目补记第 15 项与日志链接。

## 问题分析

### 核心症状
三维（Cesium）栅格图层右键「背景透明（NoData）」里的「忽略透明通道（按 RGB 显示）」不可用：勾选态无法回写/取消，点击后渲染与菜单都不变化。二维（OpenLayers）同项可用。

### 根本原因
二维已有完整闭环：`node.ignoreRasterAlpha` → `contextMenu.ignoreAlpha` → `toggleIgnoreAlpha()` → `setUserLayerNodata(..., ignoreAlpha)` → `metadata.applyRasterNodata(value, ignoreAlpha)` → 写回 `standardTocItem.metadata` → TOC 重建。

三维在同一批（内部迭代 V3.7.31）此前只补了「读文件 alpha 波段」，`ignoreAlpha` 整条链缺失：

1. `geoTiffUtils.renderGeoTiffToCanvas()` 恒按文件 alpha 渲染，没有 `ignoreAlpha` 参数；
2. `rasterNoData.setRasterNoData()` 只接 `nodataValue`，重算时无法告知渲染层忽略 alpha；
3. `CesiumLayerRecord` / `useCesiumLayerAdapter.syncRecords()` / `cesiumLayerNodeBuilder` 都没有 `rasterAlphaBand` 与 `ignoreRasterAlpha` 字段；
4. `contextMenu.ts` 用 `capabilities.rasterAlphaBand ?? 0` 决定是否渲染勾选项，三维恒为 0 → 菜单项根本不出现；即便手工出现，`cesiumTocActions` 的 `set-layer-nodata` 也只读 `nodataValue`，`ignoreAlpha` 被丢弃。

即：不是样式问题，是**状态字段 + 参数透传 + 渲染开关**三处同时缺失。

### 受影响模块
- 三维渲染：`geoTiffUtils.ts` / `rasterNoData.ts` / `geotiffLoader.ts`
- 元数据与动作：`cesiumLayers.ts` / `useCesiumLayerAdapter.ts` / `cesiumLayerNodeBuilder.ts` / `cesiumTocActions.ts`
- 共用 TOC 组件：`TOCTreeItem.ts` / `contextMenu.ts`（本批不改，复用现有 2D 契约）
- 测试：`frontend/tests/raster/cesiumRasterAlpha.test.ts`

## 修改内容
1. `renderGeoTiffToCanvas(image, nodataValue, ignoreAlpha = false)`：忽略 alpha 时把渲染用 `alphaBandIndex` 置 -1（RGB 分支直接出 alpha=255；LA 分支跳过 `applyAlphaBandToImageData`）；返回值 `hasAlphaBand` 仍按**文件真实标签**计算，菜单可用性不受开关影响。NoData 掩膜逻辑保持不变。
2. `setRasterNoData(id, nodataValue, ignoreAlpha?)`：显式布尔值优先，缺省沿用 `record.ignoreRasterAlpha`；重算时把开关传给渲染入口，并把结果写回 `record.ignoreRasterAlpha` 与 `cache.ignoreRasterAlpha`，触发 `loadedDataSources` 整组替换以刷新 TOC。
3. `geotiffLoader.ts` 新建记录时写入 `rasterAlphaBand`（有 alpha 才 >0）与 `ignoreRasterAlpha: false`。三维默认忠实保留透明度——这是上一批用户明确要求，不复制二维「透明画布产物」启发式。
4. `useCesiumLayerAdapter.syncRecords()` 把上述两个字段透传到 `CesiumLayerRecord`；`cesiumLayers.ts` 的 Record / Adapter 接口与 `setNoData()` 同步扩参。
5. `cesiumLayerNodeBuilder.ts` 在 TOC 节点写 `rasterAlphaBand` / `ignoreRasterAlpha`；`cesiumTocActions.ts` 的 `set-layer-nodata` 读取顶层或 payload 中的 `ignoreAlpha` 一并下发。
6. `cesiumRasterAlpha.test.ts` 新增渲染层回归：忽略 alpha 时 RGBA 输出 alpha 恒 255、NoData 仍能置 0、`hasAlphaBand` 仍为 true。

## 修改原因
- 菜单勾选态必须来自 TOC 节点，节点字段缺失时 `v-if="item.alphaBand"` 恒 false，属于「功能不存在」而非「样式不对」。
- 勾选态必须与渲染重算写在同一事务里：只改 record 不重渲是假成功；只重渲不写 record 则下次右键又显示未勾选。
- 三维默认不忽略 alpha：用户已明确要求「透明值仍然是透明值」，忽略只作为用户主动选择的兜底。

## 架构链路（改动前后）

```mermaid
flowchart TD
    A[右键勾选/取消 忽略透明通道] --> B[TOCTreeItem.toggleIgnoreAlpha<br/>emit set-layer-nodata + ignoreAlpha]
    B --> C[useTreeActionDispatcher]
    C -->|cesium: 前缀| D[cesiumTocActions<br/>此前丢弃 ignoreAlpha]
    D --> E[cesiumLayers.setNoData<br/>此前只存 nodataValue]
    E --> F[adapter.setNoData<br/>此前不传 ignoreAlpha]
    F --> G[rasterNoData.setRasterNoData<br/>此前无 ignoreAlpha 参数]
    G --> H[renderGeoTiffToCanvas<br/>此前恒接文件 alpha]
    H --> I[canvas → SingleTileImageryProvider]
    E -.回写状态.-> J[CesiumLayerRecord<br/>新增 ignoreRasterAlpha / rasterAlphaBand]
    J --> K[cesiumLayerNodeBuilder → TOC 节点]
    K -.勾选态.-> A
```

## 影响范围
- 仅三维栅格（tif）的右键背景透明菜单与渲染；二维链路不动。
- 不勾「忽略透明通道」时行为与本批此前完全一致（仍读文件 alpha）。
- 没有 alpha 波段的 GeoTIFF 不显示该勾选项，行为不变。
- NoData 判定仍排除 alpha 波段；忽略 alpha 与 NoData 可叠加（NoData 仍可置 0）。

## 解决方案

| 候选 | 评价 |
|---|---|
| 三维菜单直接复用二维的 `applyRasterNodata` 闭包 | 三维没有 OL layer/style 与 standardTocItem，硬套会把 common 反过来依赖 ol，违反分层 |
| 用 `colorToAlpha` 按颜色判背景 | 会吃掉影像中真实同色地物，与既有 NoData 方案结论冲突 |
| **补三维自己的状态字段 + 参数透传 + 渲染开关（采用）** | 复用已有 TOC 契约，改动收敛在 cesium 域，二维零回归 |

## 性能指标
未实测。新增开销仅为重渲时少写一次 alpha 样本及一次布尔判断；不改变 decode 次数与 canvas 尺寸。

## 测试方案

### Agent 已执行
| 项 | 命令 / 方式 | 结果 |
|---|---|---|
| 前端单测 | `npx vitest run tests/raster` | **25 passed**（原 23 + 本批新增 2 例：忽略 alpha 后 alpha=255 / NoData 仍排除 alpha） |
| 类型检查 | `npx vue-tsc --noEmit` | 0 错误 |
| Lint | `npx eslint`（本次 8 个改动文件） | 0 问题 |
| 门禁 | `CheckStructureTree` / `CheckConfigRegistry` / `CheckVersionConsistency` / `CheckDomainDeps` / `CheckVueParadigm` | 801/801 漏登记 0 · catalog 164 · `OK V3.7.29` · 跨域依赖 0 · 76 组件，全部通过 |
| 平台红线 | 禁项模式串扫 `backend/ deploy/ frontend/src/ .github/`；`deploy/.env` 生产基线三项 | 仅体积云 `maxRayDistance` / `raymarch` 已知假阳性；生产基线零命中 |

> 说明：`renderGeoTiffToCanvas()` 需要 DOM `document.createElement`，当前 vitest 为 node 环境，故在 HTTP/画布层未新增单测；新增 2 例锁定其依赖的纯函数契约（alpha=-1 时不接文件 alpha、NoData 判定仍用显式 `nodataBandCount`），画布层留待实机验证。

### 待用户实机验证
1. 3D 导入坐标回注产物（4 波段 RGBA）→ 右键「背景透明（NoData）」→ 出现「忽略透明通道」且默认未勾选。
2. 勾选 → 原透明区按 RGB 显示，菜单项变为勾选态；再次点击 → 取消勾选，透明区恢复透明。
3. 设置 NoData=0 后再切换忽略开关 → NoData 掩膜仍在，只有文件 alpha 被忽略。
4. 2D 同图层重复上述操作，行为与改动前一致。

## 变更文件清单
- `frontend/src/domains/cesium/composables/dataImport/geoTiffUtils.ts` —— `renderGeoTiffToCanvas` 增 `ignoreAlpha`；`renderRawInterleavedToImageData` 增 `nodataBandCount`；`hasAlphaBand` 仍按文件标签返回。
- `frontend/src/domains/cesium/composables/dataImport/rasterNoData.ts` —— `setRasterNoData` 增 `ignoreAlpha` 并写回 record/cache。
- `frontend/src/domains/cesium/composables/dataImport/loaders/geotiffLoader.ts` —— 导入 record 写 `rasterAlphaBand` / `ignoreRasterAlpha: false`。
- `frontend/src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts` —— 同步 record 字段、透传 `ignoreAlpha`。
- `frontend/src/domains/cesium/stores/cesiumLayers.ts` —— Record / Adapter 接口与 `setNoData` 扩参并回写勾选态。
- `frontend/src/domains/cesium/stores/cesiumLayerNodeBuilder.ts` —— TOC 节点暴露 alpha 波段与勾选态。
- `frontend/src/domains/cesium/layers/toc-adapters/cesiumTocActions.ts` —— `set-layer-nodata` 透传 `ignoreAlpha`。
- `frontend/src/domains/ol/composables/useMapBootstrap.ts` —— 补充修复：Action Router 的 OL handler 不再丢弃 `ignoreAlpha`（二维勾选态无法取消的最后一公里）。
- `frontend/tests/raster/cesiumRasterAlpha.test.ts` —— 新增 2 例忽略开关回归。
- `Docs/Guide/CHANGELOG.md` + 本日志 —— V3.7.29 条目补记与验证记录。

## 遗留与风险
1. 三维不自动检测「透明画布 + RGB 仍有影像」的退化产物，需用户手动勾选；这是按上一批用户决策刻意保持的口径。
2. 2 波段 LA 忽略 alpha 后，色带渲染仍走 `singleBandRaster`；若后续要支持 LA 高程网格，需要再定义「忽略 alpha 是否影响高程采样」的口径。
3. 本修复并入用户归并后的 V3.7.29 同批，未另起版本号；过程日志中的 V3.7.31 仅为开发期内部迭代号，按归并说明不作为正式版本。

## 门禁结果
- `Scripts/CheckStructureTree.py` ✅（801/801）
- `Scripts/CheckConfigRegistry.py` ✅（catalog 164 key · 前端 VITE_ 13）
- `Scripts/CheckVersionConsistency.py` ✅（V3.7.29 · README 三处 + CHANGELOG 一致，版本表 3 行）
- `Scripts/CheckDomainDeps.py` ✅（0 跨域依赖）· `Scripts/CheckVueParadigm.py` ✅（76 组件）
- 平台红线自查 ✅（体积云已知假阳性）· 生产基线三项零命中 ✅
- Git 写操作：未执行任何 Git 写操作 ✅

---

## 补充修复（12:16）：二维「忽略透明通道」同样卡在最后一公里（L2，同一版本）

### 症状
用户截图确认：右键菜单里的「忽略透明通道（按 RGB 显示）」已勾选，点击后无法取消。截图对应的是**二维** OL 栅格路径，不是上文的三维路径。

### 根本原因
二维动作在 `useHomeTocAndAttributeActions` → `dispatchLayerAction` → OL handler 的最后一跳被截断：

```ts
setUserLayerNodata: ({ layerId, nodataValue }) => setUserLayerNodata({ layerId, nodataValue })
```

`registerEngineHandlers('ol', ...)` 的包装函数只解构了两个字段，`ignoreAlpha` 被丢弃；`useUserLayerActions.setUserLayerNodata()` 收到 `undefined` 即按「保持现状」处理，于是菜单勾选态与渲染都不变。此前只核对了 TOC → dispatcher → HomeView → `useUserLayerActions`，遗漏了 Action Router 的注册包装层。

### 修复
- `useMapBootstrap.ts` 的 handler 签名与调用补上 `ignoreAlpha`，与 `useUserLayerActions` 的三参契约对齐。
- `MapContainer` / facade 均为 `...args` 透传，无需改动。

### 验证
- 全仓检索 `setUserLayerNodata` 调用点，确认仅此一处存在字段截断；修复后 `ignoreAlpha` 从 TOC 事件到 `applyRasterNodata` 全链路无断点。
- `npx eslint src/domains/ol/composables/useMapBootstrap.ts` → 0 问题。
- 12:12 时点基线：`npx vue-tsc --noEmit` 0 错误、`npx vitest run tests/raster` 25 passed。
- **12:18 当前工作区状态**：并行的二维渲染重构正在改 `rasterLayerFactory.ts`（删除 `buildRasterColorExpression`、尚未同步调用点），导致 `vue-tsc` 报 2 处 `TS2304`，`vitest run tests/raster` 7 例失败。两项均归属该并行会话的未完成改动，非本修复引入；按「禁止越权扩大范围」未代改，待其完成后需重跑全量验证。

## 补充修复（12:25）：取消「高透明占比自动忽略 alpha」默认值（L2，同一版本）

### 症状
用户两张实机图确认：第一张（右键菜单勾选「忽略透明通道」）把 alpha=0 像素底下保存的 RGB（灰色原影像）整幅显示出来，边缘还有灰白毛边；第二张（取消勾选、按文件 alpha 显示）只有绿色水体、背景透明，才是正确结果。

### 根本原因
`evaluateAlphaLayout()` 的启发式判据「透明占比 ≥90% 且透明区 RGB 亮度标准差 ≥6」只说明**透明区里存了 RGB 内容**，并不能证明这些 RGB 是应当显示的影像。AI 产物常把原影像完整保留在 RGB、只用 alpha 标出要素——本例正是如此。系统在导入时据此把 `displayState.ignoreAlpha` 默认设为 `true`，等于替用户擅自决定「按 RGB 显示」，于是透明遮罩被整幅揭开，出现第一张的灰底与毛边。

### 修复
- `rasterLayerFactory.ts` 与 `nonGeorefTiffLayer.ts` 的 `displayState.ignoreAlpha` 初始值一律为 `false`：**默认忠实按文件 alpha 显示**。
- `alphaLayout.shouldIgnoreAlpha` 保留为**提示信号**而非默认值：检测到高透明占比时只提示用户「若看不到影像，可右键勾选忽略透明通道」，不再自动改写渲染。
- 用户主动勾选仍然生效，作为需要看 RGB 底图时的兜底开关。

### 取舍
自动默认忽略了「少点击一次」的便利，但会静默改变文件的透明语义，且在本例中明显失真；按用户明确反馈，正确性优先。三维侧本来就没有复刻该启发式，本次二维口径与三维对齐。

### 验证（12:29）
- `npx vue-tsc --noEmit` → 0 错误（并行重构已收敛调用点）。
- 本会话改动文件 `npx eslint src/domains/ol/data-import/raster/nonGeorefTiffLayer.ts src/domains/ol/composables/useMapBootstrap.ts` → 0 问题。
- `npx vitest run tests/raster` → 25 passed / 2 failed。2 例失败均在 `rasterNodataStyle.test.ts`，归属并行会话新增的 source 级渲染重构（`buildRasterSourceOpts` 3 波段 bands 行为、`buildSingleBandColorExpression` 等值掩膜顺序），不是本次默认开关修复引入；按「不顺手扩大范围」未代改。

## 零散修补（12:32 / L1）
- 两条透明画布提示文案精简为一句：`该 TIF 有 {x}% 全透明像元（AI 透明画布），已按文件透明度显示。若只看到少量要素，右键「背景透明（NoData）」→ 勾选「忽略透明通道」可看 RGB。`
- 修改文件：`rasterLayerFactory.ts`、`nonGeorefTiffLayer.ts`。不涉及版本号、不改逻辑。

## 补充修复（12:35）：彻底删除透明画布检测与提示（L2，同一版本）

### 症状
用户反馈：即使提示已精简，**这个警告本身就不该出现**。源文件带 alpha 波段，按文件透明度正常渲染即可；QGIS 不会就「多少像元透明」弹提示，因为那不是异常。

### 根本原因
`evaluateAlphaLayout()` / `sampleAlphaLayout()` 是在「AI 透明画布产物可能导致看不到影像」的假设上加的启发式。实机证明该假设不成立：透明比例高是源文件的正常语义，不是错误状态；额外采样既消耗 decode 时间，又产生误导性提示和菜单里的「96.8% 透明」红字。

### 修复
- `rasterLayerFactory.ts`：删除 `sampleAlphaLayout()`、`evaluateAlphaLayout()` 导入及调用，`alphaTransparentRatio` 固定为 0（菜单不再显示比例提示），删除整段警告。
- `nonGeorefTiffLayer.ts`：同样删除 `evaluateAlphaLayout()` 导入/调用与警告，`alphaTransparentRatio` 固定为 0。
- `ignoreAlpha` 手动开关保留：默认 false（按文件 alpha 显示），用户主动勾选时才按 RGB 显示。
- `evaluateAlphaLayout()` 在 `common/data-import/rasterUtils.ts` 中保留为公共工具与单测对象，但**不再被导入链路调用**；不删公共 API，避免影响其它潜在消费方。

### 取舍
遵循「正常渲染不提示」原则：alpha 是数据的一部分，不是需要解释的异常。与 QGIS 行为对齐，减少一次全图缩放采样开销。

### 验证（12:37）
- `npx vue-tsc --noEmit` → 0 错误。
- `npx eslint`（本次两个渲染文件）→ 0 问题。
- `npx vitest run tests/raster` → **37 passed**（并行会话的 source 级渲染重构已收尾，此前 2 例失败一并转绿）。
- 全仓检索确认 `evaluateAlphaLayout` / `sampleAlphaLayout` 不再被这两个导入链路调用；`alphaTransparentRatio` 固定 0，右键菜单也不再显示「96.8% 透明」红字。


