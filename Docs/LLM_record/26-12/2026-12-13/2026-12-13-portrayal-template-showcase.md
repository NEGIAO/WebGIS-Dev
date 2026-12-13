# 双引擎制图级默认符号模板与标注模板设计及实机预览（任务一）

- **日期与时间**：2026-12-13 17:45
- **任务等级**：L2（常规功能开发，含新增模块、双引擎渲染器、预览面板、单测与门禁；不替换既有业务代码）
- **版本**：V3.7.33

## 1. 问题分析（事件逻辑链）

- **核心症状**：系统现有默认符号配方（`presets.ts` 仅含单色简陋圆点与无外衬单线）及绘制/导入随机配色在浅色电子地图与深色卫星影像底图下均缺乏制图层次；标注缺少统一的中英文混排安全字体栈、点外缘安全偏移规范及胶囊/光晕对照配方；同时 `TOCStyleTab` 展示的色板缩略缺少对应的「点 + 线 + 面」复合符号与真实双引擎实机对比入口。
- **根本原因**：
  1. `common/portrayal/` 虽已建立中立协议与 `PresentationService`，但尚未沉淀面向业务的高清晰度点符号工坊（Canvas 2D `SymbolForge`）、9 套制图级复合符号模板与 4 套标准标注组合模板。
  2. 双引擎（OpenLayers 10 与 Cesium 1.146）缺少可独立加载、一键切换与并排验收的实景预览场景，难以在替换业务代码前直观检验浅/深底图下的点、线、面、外衬线、虚线与标注偏移效果。
- **受影响模块**：
  - `frontend/src/domains/common/portrayal/`（新增符号工坊、9 套复合模板、4 套标注模板、跨引擎预览端口及测试样例构造器，零破坏既有契约）
  - `frontend/src/domains/ol/services/portrayal/`（新增 OL 10 模板实景渲染器并接入托管图层 TOC）
  - `frontend/src/domains/cesium/services/portrayal/`（新增 Cesium 1.146 模板实景渲染器并接入 `loadedDataSources` TOC）
  - `frontend/src/domains/common/layer-tree/components/TOCStyleTab.{vue,ts}`（增加一键打开预览面板的入口按钮）
  - `frontend/src/locales/{zh-CN,en-US}/portrayal.ts`（补充预览面板中英文文案）

## 2. 解决方案与架构设计

### 2.1 候选方案对比

| 方案 | 优点 | 缺点 | 结论 |
|---|---|---|---|
| 在 `TOCStyleTab` 内直接用静态 CSS/SVG 模拟预览 | 开发快 | 无法检验 OL 10 Canvas 与 Cesium 1.146 真实渲染、贴地描边、距离衰减与底图叠加效果 | 不采用 |
| 独立路由页面新建空白地图预览 | 隔离度高 | 无法直接使用主场景真实 285 底图预设（浅色电子图/深色影像）与 TOC 显隐/透明度/定位闭环 | 不采用 |
| **中立模板库 + Canvas 2D `SymbolForge` + 双引擎注册式预览端口 + 浮窗控制条** | 严格遵守领域单向依赖；双引擎真实渲染且入 TOC；不替换既有业务代码；支持实时切换底图与 4 套标注模板 | 需分别实现 OL/Cesium 两个轻量渲染适配器 | **采用** |

### 2.2 模块交互与数据流（Mermaid）

```mermaid
flowchart TB
    subgraph Common[common/portrayal（引擎无关）]
        SF[symbolForge.ts\nDPR=2 Canvas 2D 点符号工坊]
        ST[symbolTemplates.ts\n9 套点线面复合模板 + 4 套标注模板]
        SP[showcasePort.ts\n预览端口注册表 + 3×3 WGS-84 实景样板]
        UI[PortrayalShowcasePanel.vue/.ts\n非阻塞浮窗预览控制器]
    end

    subgraph TOC[TOCStyleTab]
        BTN[一键打开「符号模板预览」]
    end

    subgraph OL[ol/services/portrayal]
        OLR[olTemplateShowcase.ts\nOL 10 Icon/Stroke Casing/Fill/Text]
        OLTOC[createManagedVectorLayer → OL TOC]
    end

    subgraph Cesium[cesium/services/portrayal]
        CSR[cesiumTemplateShowcase.ts\nCesium 1.146 Billboard/Polyline Casing/Polygon/Label]
        CSTOC[CustomDataSource → loadedDataSources TOC]
    end

    BTN --> UI
    UI --> SP
    ST --> SF
    UI --> SF
    SP -->|engine=openlayers| OLR
    SP -->|engine=cesium| CSR
    ST --> OLR
    SF --> OLR
    OLR --> OLTOC
    ST --> CSR
    SF --> CSR
    CSR --> CSTOC
```

### 2.3 9 套制图级复合符号模板与 4 套标注组合设计

- **9 套点+线+面模板**（色板主色与 `TOCStyleTab` 所见即所得一致）：
  1. `eco_forest`（生态绿 · 徽标 `badge:leaf` + 实线白衬 + 22% 透出面）
  2. `hydro_blue`（水系蓝 · 水滴针 `pin` + 宽实线浅蓝衬 + 26% 透出面）
  3. `alert_red`（预警红 · 徽标 `badge:alert` + 虚线白衬 + 20% 虚边面）
  4. `alert_orange`（风险橙 · 菱形 `diamond` + 点划线暖白衬 + 22% 透出面）
  5. `road_traffic`（交通黄 · 圆点 `dot` + 深棕高对比外衬宽线 + 24% 透出面）
  6. `infra_purple`（设施紫 · 徽标 `badge:node` + 虚线白衬 + 20% 透出面）
  7. `urban_gray`（工业灰 · 菱形 `diamond` + 点划线白衬 + 24% 透出面）
  8. `future_cyan`（科技青 · 光晕圆点 `dot` + 实线冰青衬 + 22% 透出面）
  9. `land_brown`（土地褐 · 水滴针 `pin` + 点线暖白衬 + 22% 透出面）
- **4 套标注组合模板**（中英混排安全字体栈 `"Inter", "Segoe UI", "Roboto", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif`，点标注偏移按符号外缘动态计算，严禁压圆心）：
  1. `carto_light_halo`：浅色电子图标准光晕（深岩灰字 + 3px 纯白光晕）
  2. `imagery_dark_halo`：深色影像高对比光晕（亮白字 + 3.5px 深墨蓝光晕）
  3. `pill_light_card`：浅色磨砂胶囊卡片（深色字 + 92% 白底 + 1px 细边框 + 4×9px 内边距）
  4. `pill_dark_hud`：深色影像 HUD 胶囊（亮白字 + 86% 深岩蓝底 + 1px 浅边 + 4×9px 内边距）

## 3. 修改内容

1. **新增高清晰度 Canvas 2D 点符号工坊（`common/portrayal/symbolForge.ts`）**：支持 `dot`（光晕圆点）、`pin`（水滴针，底部针尖锚点）、`diamond`（切面菱形）、`badge`（圆角徽标 + `leaf`/`alert`/`node` 矢量图元）四类形态，DPR=2 离屏渲染带高对比描边、外光晕与微投影，内置 128 项有界 LRU 缓存与无 DOM 安全降级。
2. **新增 9 套制图级「点+线+面」复合符号模板与 4 套标准标注模板（`common/portrayal/symbolTemplates.ts`）**：
   - 9 套复合模板（`eco_forest` / `hydro_blue` / `alert_red` / `alert_orange` / `road_traffic` / `infra_purple` / `urban_gray` / `future_cyan` / `land_brown`）主色与 `TOCStyleTab` 色板完全一致，明确高对比描边、外衬线（casing）、实/虚/点/点划线规范、20%–26% 透底面填充透明度与点符号形态；
   - 4 套标注组合（`carto_light_halo` / `imagery_dark_halo` / `pill_light_card` / `pill_dark_hud`）采用中英混排安全字体栈（`Inter / Segoe UI / Roboto / PingFang SC / Microsoft YaHei / Noto Sans CJK SC`），覆盖浅色电子图与深色卫星影像，提供 `computeSafePointLabelOffset` 严格按点外缘偏移（严禁压圆心）。
3. **新增跨引擎预览端口注册表与 3×3 WGS-84 样板生成器（`common/portrayal/showcasePort.ts`）**：固定 9 组 27 要素（每组含多边形 + 折线 + 点 + 中英文/数值标注），保证双引擎在相同地理坐标下同源呈现。
4. **实现 OpenLayers 10 与 Cesium 1.146 真实底层渲染器**：
   - `ol/services/portrayal/olTemplateShowcase.ts`：使用 OL 10 原生 `Icon`、双层 `Stroke`（casing + main）、透底 `Fill` 与 `Text`（光晕、背景填充、细边框与内边距），通过 `createManagedVectorLayer` 入 OL TOC，并在 `useMapLayerAndRoutePipeline.ts` 挂载注销。
   - `cesium/services/portrayal/cesiumTemplateShowcase.ts`：使用 Cesium 1.146 原生 `CustomDataSource`、`BillboardGraphics`、贴地双层 `PolylineGraphics`（zIndex 分层外衬线与 16 位虚线模式）、`PolygonGraphics` 透底填充 + 派生闭环描边、`LabelGraphics`（`FILL_AND_OUTLINE` + `backgroundPadding` + `scaleByDistance`），注册进 `loadedDataSources`（`type: 'geojson'`）入 Cesium TOC，并在 `useCesiumLayerAdapter.ts` 挂载注销。
5. **新增系统内一键预览控制器 UI 与入口**：新增 `PortrayalShowcasePanel.{vue,ts}` 非阻塞浮窗控制器，在 `TOCStyleTab.{vue,ts}` 顶部增加「符号模板预览」按钮并补齐双语国际化；新增 `tests/portrayal/symbolTemplates.test.ts` 4 例单测。

## 4. 修改原因

先完成双引擎制图级默认符号模板与标注模板的设计、真实底层渲染与系统内一键实机预览，待用户实机验收并批准后再进入任务二（全量排查与业务替换），避免盲目改写业务代码造成视觉返工。

## 5. 影响范围

- 仅增量扩展 `common/portrayal/`、`ol/services/portrayal/`、`cesium/services/portrayal/` 与 `TOCStyleTab` 预览入口；**不替换任何既有绘制、测量、导入、路线等业务代码**。

## 6. 性能指标

未实测（Canvas 2D 点符号工坊采用 DPR=2 + 128 项有界 LRU 缓存，预览样板固定 9 组 27 个要素，零常驻每帧重绘）。

## 7. 测试方案

- **Agent 已执行**：
  - `npx vitest run tests/portrayal`：6 个测试文件、40 项测试全部通过（含新增 `symbolTemplates.test.ts` 4 项）。
  - `npm run typecheck`（`vue-tsc --noEmit`）：退出码 0，零类型错误。
  - `python Scripts/CheckStructureTree.py`：退出码 0（853/853，漏登记 0，幽灵条目 0）。
  - `python Scripts/CheckConfigRegistry.py`：退出码 0，全部通过。
  - `python Scripts/CheckVersionConsistency.py`：退出码 0（`V3.7.33` README 三处 + CHANGELOG 一致）。
  - `python Scripts/CheckDomainDeps.py frontend/src`：退出码 0（`TOTAL: 0`，零跨域泄漏）。
  - `python Scripts/CheckVueParadigm.py frontend/src`：退出码 0（85 个范式化组件全部通过）。
  - `python Scripts/CheckUiConventions.py`：本任务新增与改动文件**零违规**（无 `z-index` 魔数、无原生 `<select>`、无内联 `<svg>`、无硬编码六位十六进制、无 `transition: all`）；仓库全局存在既有存量基线偏移（内联 `<svg>` 12→14、硬编码色值 761→763，来自既有 `Auth*` / `HomeView` / `LandingView` 等非本次任务范围文件，按 §2.5 未顺手改写）。
  - 平台红线自查（§11.2）：本次涉及的 `portrayal` 目录全绿（`REDLINE-CLEAN`）。
- **待用户实机验证**：
  1. 在 2D（OpenLayers）模式下打开左侧图层树（TOC）→「样式」页签 → 点击「符号模板预览」按钮。
  2. 点击「加载 9 套实景对比」，确认地图自动定位至 3×3 样板矩阵，左侧 TOC 出现「符号模板实景预览（9套）」图层，支持显隐/透明度/定位/移除。
  3. 切换 4 套标注模板（浅底光晕 / 影像光晕 / 浅色胶囊 / 深色胶囊）并切换浅色电子底图与深色卫星影像，检查点符号高清度、外衬线层次、面透明度与标注外缘偏移（无压圆心）。
  4. 切换至 3D（Cesium）模式，重复步骤 1–3，检查 3D 贴地多边形派生描边、双层外衬线、DPR=2 广告牌点符号、距离衰减标注及 TOC 管理闭环。

## 8. 变更文件清单

- `frontend/src/domains/common/portrayal/symbolForge.ts`（新增）：DPR=2 Canvas 2D 高清晰度点符号工坊（4 类形态 + LRU 缓存）
- `frontend/src/domains/common/portrayal/symbolTemplates.ts`（新增）：9 套制图级点线面复合符号模板、4 套标注模板与点外缘安全偏移计算
- `frontend/src/domains/common/portrayal/showcasePort.ts`（新增）：双引擎预览端口注册表与 3×3 WGS-84 样板生成器
- `frontend/src/domains/common/portrayal/index.ts`（修改）：导出新增符号工坊、模板与预览端口模块
- `frontend/src/domains/common/portrayal/components/PortrayalShowcasePanel.vue`（新增）：非阻塞双引擎实景预览浮窗视图与样式
- `frontend/src/domains/common/portrayal/components/PortrayalShowcasePanel.ts`（新增）：非阻塞双引擎实景预览浮窗逻辑实例
- `frontend/src/domains/ol/services/portrayal/olTemplateShowcase.ts`（新增）：OpenLayers 10 9+4 模板真实渲染器与 OL TOC 注册
- `frontend/src/domains/ol/composables/useMapLayerAndRoutePipeline.ts`（修改）：挂载与卸载 OL 预览端口
- `frontend/src/domains/cesium/services/portrayal/cesiumTemplateShowcase.ts`（新增）：Cesium 1.146 9+4 模板真实渲染器与 Cesium TOC 注册
- `frontend/src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts`（修改）：挂载与卸载 Cesium 预览端口
- `frontend/src/domains/common/layer-tree/components/TOCStyleTab.vue`（修改）：顶部增加「符号模板预览」一键入口按钮并挂载浮窗
- `frontend/src/domains/common/layer-tree/components/TOCStyleTab.ts`（修改）：绑定预览浮窗开关状态与打开动作
- `frontend/src/locales/zh-CN/portrayal.ts`（修改）：补充预览控制器中文文案
- `frontend/src/locales/en-US/portrayal.ts`（修改）：补充预览控制器英文文案
- `frontend/tests/portrayal/symbolTemplates.test.ts`（新增）：9 套模板色板一致性、4 套标注、点外缘安全偏移与预览端口单测
- `README.md`（修改）：三处版本号同步至 V3.7.33
- `Docs/Guide/CHANGELOG.md`（修改）：顶部追加 V3.7.33 版本记录
- `Docs/Guide/frontend-structure.md`（修改）：同步补录 portrayal 相关目录与新增文件树条目
- `Docs/LLM_record/26-12/2026-12-13/2026-12-13-portrayal-template-showcase.md`（新增）：本轮 L2 维护日志与 Mermaid 架构图

## 9. 遗留与风险

- 本次仅交付任务一（模板库 + 双引擎实景预览），既有绘制/测量/导入业务默认值与 `TOCStyleTab` 10 色板替换留待任务二执行。
- Cesium 原生 `LabelGraphics` 背景为矩形填充（无圆角与 1px 独立边框），`pill_light_card` / `pill_dark_hud` 在 Cesium 中以原生 `showBackground` + `backgroundPadding` + `outlineWidth` 呈现；若实机评审需要三维也完全圆角带细边框，可在任务二扩展 Canvas 标牌模式。

## 10. 实机反馈修补（2026-12-13 18:05）

- **问题 1（Cesium 侧 4 套标注模板点击无法实时预览）**：
  - 根因：① `useCesiumLayerAdapter` 在 Cesium `Viewer` 尚未完成异步初始化时即注册 `cesiumTemplateShowcase`，`PortrayalShowcasePanel` 的 `isEngineReady` 缓存为 `false` 且点击标注时在未加载状态下静默 return；② `cesiumTemplateShowcase.updateShowcase` 在 `suspendEvents()` 内清空并重建同名实体且未同步调用 `viewer.dataSourceDisplay.update(clock.currentTime)`，在 `requestRenderMode: true` 下未能立即刷新 `LabelVisualizer`。
  - 修复：`PortrayalShowcasePanel` 改为点击时实时读取 `getPortrayalShowcasePort(activeEngine)`，未加载时点击任意标注/字体方案自动加载并定位；`cesiumTemplateShowcase.ts` 新增 `updateLabelsInPlace` 原地刷新 `entity.label` 并调用 `flushCesiumRender`（`dataSourceDisplay.update` + `scene.requestRender`）。
- **问题 2（标注字号偏小且 4 套模板共用同一字体）**：
  - 扩展 `CARTOGRAPHIC_FONT_PRESETS` 4 套中英混排系统安全字体栈：**现代黑体（`sans`）**、**制图宋体（`serif`）**、**人文楷体（`kai`）**、**等宽数据体（`mono`）**；
  - 4 套标注模板分别默认搭配不同字体且主字号放大至 **15–16px**（线标注 **13.5–14.5px**，Cesium `scaleByDistance` 调整为 `1.08 → 0.72`）；
  - 预览浮窗新增「4 套标注字体方案（自由混搭）」独立切换区，支持任意组合实时预览。
- **问题 3（浅色/深色胶囊在双引擎下呈直角方块）**：
  - 根因：OL `ol/style/Text` 的 `backgroundFill` 与 Cesium `LabelGraphics` 的 `showBackground` 原生均只支持直角矩形，不支持圆角半径。
  - 修复：在 `symbolForge.ts` 新增 `forgePillLabel()`（DPR=2 Canvas 2D 全圆角胶囊 `radius = pillH / 2` + 1px 细边框 + 微投影 + 256 项 LRU 缓存）；`olTemplateShowcase.ts` 对胶囊模板改用 `Icon` + `displacement: [offsetX, -offsetY]`；`cesiumTemplateShowcase.ts` 对胶囊模板改用圆角 `BillboardGraphics`（点要素派生 `:label-pill` 独立广告牌实体），支持与光晕模式无缝实时切换。
- **问题 4（Cesium 3D 近大远小/屏幕遮挡避让失效 + 扩充新罗马/英文常用字体）**：
  - 根因：原 `scaleByDistance` 区间 `(1500, 350000)` 跨度过大，导致 4km 样板区内远近几乎 1:1 等大，且 `disableDepthTestDistance: POSITIVE_INFINITY` + 无屏幕避让导致 27 个标注在倾斜视角下相互盖死。
  - 修复：① 收紧 `scaleByDistance` 至 `NearFarScalar(1500, 1.08, 16000, 0.52)` 并在样板点/标注/胶囊同步启用深度测试（`eyeOffset: (0,0,-4)`）；② `cesiumTemplateShowcase.ts` 新增 `runShowcaseDeclutter()` 并监听 `viewer.camera.changed`，按「点 > 线 > 面」优先级与**相机距离近前远后**排序，自动隐藏与近处重叠的远处/低优先级标注；③ 扩大 3×3 样板间距至 `0.022° × 0.016°`；④ `CARTOGRAPHIC_FONT_PRESETS` 扩充至 6 套（新增 **Times New Roman 新罗马** 与 **Arial / Helvetica 英文无衬线**）。
