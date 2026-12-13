# 实机验收缺陷修复：绘制随机失效、清除测量误删、样式页签目标与类型回归

- **日期与时间**：2026-12-13 20:15 开始；20:22 收口（Asia/Shanghai）
- **任务等级**：L2
- **本次版本**：V3.7.33（本批暂存区已整合为唯一正式版本，版本号不再递增）

> **版本归并**：按用户指令，本批暂存区（原 V3.7.33–V3.7.35）已统一归并为唯一正式版本 **V3.7.33**；正式版本号以根 `README.md` 为准。

## 问题分析

**核心症状**（用户实机验收反馈）：绘制随机模板完全失效；「清除测量结果」连带删除全部绘制图形；样式页签默认编辑目标停在「绘制图形」而非 TOC 选中图层。

**根本原因**：

| # | 位置 | 事实 | 后果 |
|---|---|---|---|
| R1 | `useMapDrawingActions.ts:74-75` | `drawStyleConfig` 初始即 `{...STYLE_TEMPLATES.eco_forest}`，而意图判定 `hasExplicitDrawingStyleIntent` 以 `DEFAULT_DRAWING_STYLE_PARAMS`（`getPreset('draw')`）为基准 | 初始模板色与预设默认色不同 → 未改面板也被判为「显式设置」→ 永远不随机 |
| R2 | `useDrawMeasure.ts` 基础绘制 `drawend` | 点/线/面走 `activateDrawMeasure`，与矩形/椭圆/圆/箭头的 `activateAdvancedDrawing` 是两条路径 | 上一轮只在高级绘制路径接入随机，基础路径仍恒用面板参数 → 用户观察「点线面全绿、矩形椭圆变了」 |
| R3 | `ControlsPanel.ts:364/376` | `handleClearDraw` 与 `handleClearMeasure` **emit 同一个 `'Clear'`**，OL 侧统一落到 `clearAllGraphics()`（删除全部 `sourceType==='draw'` 图层） | 「清除测量结果」删掉所有绘制图形，绘制计数归零 |
| R4 | `useLayerStore.ts:33` | `selectedEditLayerId` 初始 `'draw'`，且 `'draw'` 恒在 `editableLayers` 内，不会触发回退；TOC 选中图层从未同步到该值 | 打开样式页签恒编辑「绘制图形 (0)」 |
| R5 | `drawHandleRegistry.ts:200` | 并行会话把 `geometryLabels` 类型收紧为 `CesiumLabelEntry[]` 后，`entity.label.show` 由 `any` 变为 `Property` | 直接赋 boolean 触发 TS2322，`tsc` 失败 |

**受影响模块**：OL 绘制（基础+高级）、OL 测量清理、Cesium 绘制测量清理、Cesium 绘制句柄、layer-tree 样式页签。

## 修改内容

1. **绘制随机失效修复**：新增 `drawingPanelTouched` 写入标志（`setDrawStyle` / `updateDrawingStyleParams` 置 true），意图判定改为「标志优先 + 值比较兜底」，彻底消除初始模板色污染；基础绘制路径（点/线/面）同步接入 `createRandomTemplatePresentation` 并在随机路径开放 `autoLabel`。
2. **清除测量与清除绘制分离**：新增 `'ClearMeasure'` 事件；OL 新增 `clearMeasureResults()`（仅删 `metadata.category === 'measure'` 图层 + 释放 `measure:` 前缀 Overlay + 重置测量店），Cesium 新增 `clearMeasurements()`（仅删 `Measure*` 句柄）。`handleClearMeasure` 改发 `'ClearMeasure'`。
3. **样式页签跟随 TOC 选中图层**：`TOCStyleTab` 增加 `watch(props.selectedLayerIds)`，单选时同步 `setStyleTarget`；批量模式不覆盖。
4. **类型回归修复**：`syncLabelVisibility` 写入 `show` 时包 `ConstantProperty`。

## 修改原因

用户实机验收暴露三条路径级缺陷：随机模板在基础绘制路径完全未接入、意图判定被初始模板色污染、两个清除动作共用同一事件。均属会直接改变用户可见结果的缺陷，非风格问题。

## 影响范围

OL 基础/高级绘制成品、OL 与 Cesium 测量清理、layer-tree 样式页签默认目标、Cesium 绘制句柄显隐。不涉及后端、部署面、配置 key 与依赖。

## 解决方案

选择「显式写入标志 + 值比较兜底」而非单纯比较默认值：默认值来源有两个（`DEFAULT_DRAWING_STYLE_PARAMS` 与初始 `STYLE_TEMPLATES.eco_forest`），任何单一基准都会误判；写入标志能准确表达「用户或 TOC 是否动过绘制样式」。清除动作选择新增独立事件而非在 `clearAllGraphics` 内加条件：语义上「清测量」与「清绘制」是两个用户意图，不应共用入口。

## 性能指标

未实测。

## 测试方案

**Agent 已执行**：`tsc --noEmit` 0 报错；全量 `vitest` 42 文件 / 360 例通过；7 项门禁全绿（结构树 864=864、配置登记、文档、版本一致性 V3.7.33、UI 约定、域依赖四向 0、Vue 范式 85）；红线自查无命中。

**待用户实机验证**：

1. 不改面板画点/线/面 → 三次成品各不相同且带胶囊标注（此前恒为同一套绿色）。
2. 画圆（CircleOutline）→ 随机模板。
3. 先改面板颜色再画 → 严格面板颜色；此后继续绘制保持面板样式。
4. 「清除测量结果」→ 只删测量标牌，绘制图形与绘制计数不变。
5. TOC 选中某图层后打开样式页签 → 默认编辑目标即该图层。

## 变更文件清单

- `frontend/src/domains/ol/composables/useMapDrawingActions.ts` — 新增 `drawingPanelTouched` 标志并注入两个绘制模块；处理 `'ClearMeasure'`
- `frontend/src/domains/ol/drawing/composables/useAdvancedDrawing.ts` — 意图判定改用标志优先
- `frontend/src/domains/ol/drawing/composables/useDrawMeasure.ts` — 基础绘制接入随机模板；新增 `clearMeasureResults()`
- `frontend/src/domains/ol/layer-tree/…`（`TOCStyleTab.ts`）— 跟随 TOC 单选图层
- `frontend/src/domains/common/shell/ControlsPanel.ts` — `handleClearMeasure` 改发 `'ClearMeasure'`
- `frontend/src/domains/cesium/composables/draw/drawHandleRegistry.ts` — 新增 `clearMeasurements()`；修复 `show` 类型回归
- `frontend/src/domains/cesium/composables/draw/useCesiumDrawMeasure.ts` — 处理 `'ClearMeasure'`
- `frontend/src/domains/cesium/services/portrayal/cesiumEntityCompiler.ts` — 合并 `entity.name` 进解析属性
- `frontend/src/domains/cesium/composables/dataImport/loaders/kmlLoader.ts` — KML/KMZ 无 sidecar 时清空标注字段走自动回退
- `frontend/src/domains/ol/data-import/vector/vectorImportPipeline.ts` — 无 sidecar 时把实际标注字段写入表达
- `frontend/src/domains/ol/data-import/composables/useLayerDataImport.ts` — 同上（直传路径）

## 追加修复：KML/KMZ 标注文本解析失败（第二轮）

**症状**：建筑图层开标注无文字，设固定文本才出标注。KML/KMZ 的样式、属性与坐标写在同一 Placemark 内，标注文本取不到。

**根因**（已读代码确认）：

| # | 位置 | 事实 |
|---|---|---|
| K1 | `cesiumEntityCompiler.ts` | `Cesium.KmlDataSource` 把 `<name>` 放在 `entity.name`，**不在 `entity.properties`**；标注取值只查 properties，`field='name'` 恒空 |
| K2 | `vectorImportPipeline.ts` / `useLayerDataImport.ts` | `pickFeatureLabelField` 选出的 `labelField` **只写进 `metadata`**，从未写入 `presentation.label.field`；KML 恒用 preset 的 `field='name'`，名称位于 ExtendedData 其它键时恒空 |
| K3 | 设计约束 | `getLabelText` 的「field 命中空不回退」是**有意设计**（`corePresentation.test.ts:73` 断言「缺字段不错误回退」），不可改语义 |

**修复**：Cesium 合并 `entity.name` 进解析属性；OL 两条导入路径在**无 sidecar** 时把 `labelField` 写入表达；Cesium KML/KMZ 无 sidecar 时清空 `field` 交由自动回退字段列表。**有 sidecar 时一律尊重 sidecar**，保证导出件再导入的样式往返可复现。

## 遗留与风险

以下为用户反馈但**本轮未修复**，需进一步信息或另立任务：

- **preserve 图层面板回填**：编辑 KML/KMZ（preserve）图层时表单显示预设值（#2980b9 / 24% / 生态绿高亮）而非来源值（红色不透明）。需明确产品语义：表单应显示「来源代表样式」还是「用户覆盖层」。
- **预览与应用渲染不一致**：z15.3 预览为直角白矩形并重叠，应用后放大到 z16 才变圆角胶囊。需排查预览路径是否走了 `compileOlLabel` 而非 `compileOlLabelAuto`，以及 declutter 是否在预览态生效。
- **批量应用只改一层**：多选 mixed 提示正确，但批量应用后只有首个图层变化。需用户提供批量应用后的 `outcomes` 提示内容（成功/失败码）以定位是 `expectedRevision` 校验失败还是 `generation` 中断。
- **KMZ 导出「含 0 个图标」**：`renderPointSymbolIcon` 对 http(s)/blob 图标返回 null，需确认该 KMZ 的点符号是 archetype 还是 iconUrl。
- **绘制偶发巨大白填充盖满全图**：未复现，需用户提供触发时的工具类型与缩放级别。
- **跨引擎切换**：切 Cesium 后导入图层与标注未出现；切回 2D 提示「已清除所有导入数据」但图层仍在。需另立任务排查 2D→3D 传递与提示时机。
- 未执行任何 Git 写操作。
