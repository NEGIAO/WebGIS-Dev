# 统一符号化遗留修复：随机模板统一入口、绘制面板意图优先与胶囊圆角

- **日期与时间**：2026-12-13 19:33 开始；19:52 收口（Asia/Shanghai）
- **任务等级**：L2
- **本次版本**：V3.7.35

> **版本归并**：按用户指令，本批暂存区（原 V3.7.33–V3.7.35）已统一归并为唯一正式版本 **V3.7.33**；本日志保留原文件名与正文作追溯链，正式版本号以根 `README.md` 为准。
- **授权**：用户在当前会话明确要求「修复遗留项目；胶囊改正方形为圆角；绘制侧按面板选项而非无脑随机；统一入口随机标注模板并删除旧别名；其余按审查建议修复」。

## 问题分析

**核心症状**：上一轮统一符号化交付虽门禁全绿，但对照「原生 API 全部收敛到二次接口 + 随机模板」的业务验收标准存在四类缺口。

**根本原因**：

1. **两套并行随机机制**。`common/portrayal/importDefaults.ts` 的 `createRandomTemplatePresentation`（9 图形 + 4 标注、防连续重复）只被 Cesium 侧消费；OL 导入实际走 `ol/data-import/composables/useLayerDataImport.ts` 的 `getRandomStyle()`，后者只在 `STYLE_TEMPLATES` 键集合里 `Math.random()`，既无标注模板也无防重复，且 13 个键中含 4 个旧别名（`classic`/`warning`/`water`/`magenta`）导致权重不均。
2. **绘制侧刻意不随机**。OL `commitDrawingFeature` 与 Cesium `createHandle` 的注释均写明「尊重面板设置，不随机覆盖」，与「绘制完毕随机应用模板」的需求相反；但「无脑随机」又会覆盖用户在面板的显式选择。
3. **胶囊底板恒为直角矩形**。OL `Text.backgroundFill` 与 Cesium `LabelGraphics.showBackground` 都不提供圆角；`SymbolForge.forgePillLabel` 早已实现 DPR=2 全圆角胶囊位图，但只被 showcase 预览层使用，主链路未接入。
4. **遗留缺口**：`cesiumPresentationBridge.read()` 不读 `record.labelVisible`（旧图层 TOC 显示「开」而场景无标注）；OL 单文件 KML 直传路径无条件随机覆盖自带样式。

**受影响模块**：`common/portrayal`（类型/归一化/预设/模板/工坊）、`ol/services/portrayal`（编译器/区划）、`ol/layer`（托管样式/用户图层/注册表）、`ol/drawing`（工具注册表/高级绘制）、`ol/data-import`（导入入口）、`ol/constants/mapStyles`、`cesium/services/portrayal`（编译器/标注样式/布局/桥）、`cesium/composables/draw`。

## 修改内容

1. **胶囊圆角（双引擎）**
   - `LabelSpec` 新增 `borderRadius?: number`（0/缺省为直角；≥ 底板半高按全胶囊），`labelRanges` 登记 `[0, 999]`，`DEFAULT_LABEL` 补 `borderRadius: 0`。
   - `pill_light_card` / `pill_dark_hud` 两套胶囊模板声明 `borderRadius: 999`；`forgePillLabel` 接受 `borderRadius` 并按半高封顶，缓存键纳入该字段。
   - OL 新增 `compileOlPillLabel`（SymbolForge 位图 → `Icon`）与 `compileOlLabelAuto`（圆角走位图、否则回退原生 `Text`）；主链路 `useManagedLayerStyle` / `olDistrictStyle` / `useUserLayerActions` 改用 `compileOlLabelAuto`。`compileOlLabel` 保持原样，`.getText()` 调用方（KML 来源保留、路线步骤）不受影响。
   - Cesium 新增 `cesiumPillBillboard`；编译器在圆角胶囊适用时创建**同 owner 派生 Billboard 实体**承载底板+文字，主 Entity 不再挂直角 `LabelGraphics`；`cesiumLabelLayout` 增加 Billboard 分支（包围盒用位图真实尺寸，显隐写入 `billboard.show`）。
2. **绘制侧按面板意图决定是否随机**
   - OL `drawingToolRegistry` 新增 `hasExplicitDrawingStyleIntent`（归一化后与默认参数逐项比较颜色/线宽/透明度/线型/半径）。
   - OL `commitDrawingFeature` 与 Cesium `createHandle`（新增 `hasExplicitStyleIntent`）统一策略：**面板显式改过 → 完全尊重面板；未改动 → 随机图形 + 随机标注模板**，并对随机路径开放标注能力。
3. **统一随机入口 + 删除旧别名**
   - `getRandomStyle()` 改为委托 `createRandomTemplatePresentation`（获得标注模板随机、防连续重复、均匀权重），`useLayerDataImport` 不再依赖 `styleTemplates`。
   - `STYLE_TEMPLATES` 删除 `classic`/`warning`/`water`/`magenta` 四个旧别名，`useManagedLayerRegistry` 的缺省回退改用 `eco_forest`。
4. **遗留修复**
   - `cesiumPresentationBridge.read()`：无 `record.presentation` 时以 `record.labelVisible` 作种子，避免默认模板 `enabled=false` 覆盖既有标注开关意图。
   - OL 单文件直传路径对 `kml`/`kmz` 传 `styleConfig: undefined`，交由 `createImportPresentation` 走 `preserve`。
5. **测试**：新增 2 例（胶囊圆角与回退分支、绘制面板意图判定），portrayal 套件 11 文件 / 88 例全过。

## 修改原因

用户明确要求：原生绘图/标注 API 一律收敛到二次接口；点线面绘制、标注、导入都随机应用预设模板；KML/KMZ 等自带样式文件跳过随机。同时纠正上一轮「胶囊底板是正方形」的视觉问题，并避免随机模板覆盖用户在绘制面板的显式选择。

## 影响范围

OL 托管图层标注层、行政区划标注、范围高亮标注、导入图层默认表达、2D 高级绘制成品；Cesium Entity 标注、绘制成品、标注避让布局、既有数据源的标注开关读回。不涉及后端、部署面、配置 key 与依赖。

## 解决方案

选择「统一入口 + 意图判定 + 位图承载圆角」而非「各引擎各自随机」：随机来源单一（`createRandomTemplatePresentation`）保证跨引擎一致；面板意图用**与默认值比较**而非「是否被调用」判定，避免初始化调用被误判为用户设置；圆角用 `SymbolForge` 位图而非各引擎自绘，避免 OL/Cesium 两套绘制代码与视觉漂移，且在位图不可用（无 canvas 2D）时**回退原生文字而非静默丢字**。

## 性能指标

未实测。位图路径复用 `SymbolForge` 既有 256 项 LRU 胶囊缓存；Cesium 胶囊改为派生 Billboard 实体，单图层实体数随胶囊标注线性增加（与原 LabelGraphics 数量同阶）。

## 测试方案

**Agent 已执行**：

- `npx tsc --noEmit` → 0 报错
- `npx vitest run tests/portrayal` → 11 文件 / 88 例全过
- `python Scripts/CheckStructureTree.py` → 861=861，漏登记 0
- `python Scripts/CheckDomainDeps.py frontend/src` → 四向全 0
- `python Scripts/CheckVueParadigm.py frontend/src` → 85 组件全过
- `python Scripts/CheckUiConventions.py` → 714/12/0/0 与基线一致
- `python Scripts/CheckConfigRegistry.py` / `CheckDocumentation.py` / `CheckVersionConsistency.py` → 通过
- 平台红线自查：业务代码无命中（仅 `backend/.venv` 与 `.pytest_cache` 第三方/缓存命中，属已知假阳性）

**待用户实机验证**：

1. 导入 GeoJSON/SHP → 图层应随机获得 9 套图形模板之一 + 4 套标注模板之一，连续两次导入不重复。
2. 导入 KML/KMZ → 自带图标/线型/标注保持不变（不随机）。
3. 不改绘制面板直接画点/线/面 → 成品随机模板且带胶囊标注；先在面板改颜色再画 → 成品严格使用面板颜色。
4. 胶囊标注（浅色胶囊/深色胶囊模板）底板应为**圆角**而非直角矩形，OL 与 Cesium 两侧一致。
5. 旧图层（升级前已开标注）→ TOC 标注开关与场景一致，不再出现「TOC 显示开、场景无标注」。

## 变更文件清单

- `frontend/src/domains/common/portrayal/types.ts` — `LabelSpec` 新增 `borderRadius`
- `frontend/src/domains/common/portrayal/documents.ts` — `labelRanges` 登记 `borderRadius`
- `frontend/src/domains/common/portrayal/presets.ts` — `DEFAULT_LABEL` 补 `borderRadius: 0`
- `frontend/src/domains/common/portrayal/symbolTemplates.ts` — 两套胶囊模板声明 `borderRadius: 999`
- `frontend/src/domains/common/portrayal/symbolForge.ts` — `forgePillLabel` 接受 `borderRadius`（半高封顶 + 缓存键）
- `frontend/src/domains/ol/services/portrayal/olPresentationCompiler.ts` — 新增 `compileOlPillLabel` / `compileOlLabelAuto`
- `frontend/src/domains/ol/services/portrayal/olDistrictStyle.ts` — 区划标注改用 `compileOlLabelAuto`
- `frontend/src/domains/ol/layer/style/useManagedLayerStyle.ts` — 托管标注层改用 `compileOlLabelAuto`
- `frontend/src/domains/ol/layer/composables/useUserLayerActions.ts` — 范围高亮标注改用 `compileOlLabelAuto`
- `frontend/src/domains/ol/drawing/registry/drawingToolRegistry.ts` — 新增 `hasExplicitDrawingStyleIntent`
- `frontend/src/domains/ol/drawing/composables/useAdvancedDrawing.ts` — 绘制成品按面板意图决定随机
- `frontend/src/domains/ol/data-import/composables/useLayerDataImport.ts` — 随机入口统一 + 单文件 KML 豁免
- `frontend/src/domains/ol/constants/mapStyles.ts` — 删除 4 个旧别名
- `frontend/src/domains/ol/layer/composables/useManagedLayerRegistry.ts` — 缺省回退改 `eco_forest`
- `frontend/src/domains/cesium/services/portrayal/cesiumLabelStyle.ts` — 新增 `cesiumPillBillboard`
- `frontend/src/domains/cesium/services/portrayal/cesiumEntityCompiler.ts` — 圆角胶囊派生 Billboard + labels 条目扩展
- `frontend/src/domains/cesium/services/portrayal/cesiumLabelLayout.ts` — Billboard 分支与位图包围盒
- `frontend/src/domains/cesium/services/portrayal/cesiumPresentationBridge.ts` — `labelVisible` 种子迁移
- `frontend/src/domains/cesium/composables/draw/drawHandleRegistry.ts` — 新增 `hasExplicitStyleIntent` + 按意图随机
- `frontend/tests/portrayal/olPresentation.test.ts` — 胶囊圆角/回退 + 面板意图判定
- `frontend/tests/portrayal/symbolTemplates.test.ts` — 胶囊模板 `borderRadius` 断言
- `Docs/LLM_record/26-12/2026-12-13/2026-12-13-portrayal-random-template-and-pill-radius.md` — 本日志

## 遗留与风险

- **Cesium 胶囊改为派生 Billboard 实体**：实体数随标注数增加；`entityLabelAnchor` 对派生实体走 `position` 分支（已复用主 Entity 锚点），实机贴地/拉伸场景需复验。
- **沿线排字（`placement: 'line'`）不适用胶囊位图**，仍为直角原生文字，属能力边界而非缺陷。
- **`STYLE_TEMPLATES` 旧别名已删除**：若有外部脚本依赖 `classic`/`warning`/`water`/`magenta` 键将失效（仓内已全部改用模板 ID）。
- OL 侧仍有 17 处原生样式直调（箭头/风羽/军标自定义 renderer、`ExtentPicker`、KML 来源保留、`compassCanvasStyle`），属特殊几何或来源保真路径，**未在本次收敛**；是否纳入统一接口需另立任务。
- 未执行任何 Git 写操作。
