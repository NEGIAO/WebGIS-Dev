# KML/KMZ 带符号系统导出与再导入复现

- **日期与时间**：2026-12-13 19:45 开始；20:00 收口（Asia/Shanghai）
- **任务等级**：L2（Bug 修复 + 导出能力补齐；跨 common / ol / cesium 三域多文件协同）
- **本次版本**：内部编号 V3.7.35；正式版本 **V3.7.33**（见下方版本归并说明）

> **版本归并**：按用户指令，本批暂存区（原内部编号 V3.7.33–V3.7.35）已统一归并为唯一正式版本 **V3.7.33**（SSOT 为根 `README.md`）。本 KML/KMZ 带样式导出任务即 V3.7.33 CHANGELOG 第 4 项；本日志保留原文件名与内部编号作追溯链。依据 Force_command §0（用户当前会话明确指令优先）与 §5（多会话版本撞车顺延/归并）：根 README 三处与 CHANGELOG 已由归并任务同步至 V3.7.33 并含本任务摘要，本任务不再另行升版，避免与归并冲突。

> **版本归并**：按用户指令，本批暂存区（原 V3.7.33–V3.7.35）已统一归并为唯一正式版本 **V3.7.33**；本日志保留原文件名与正文作追溯链，正式版本号以根 `README.md` 为准。

---

## 一、问题分析（阶段一产出）

### 1.1 核心症状

用户报告：TOC 图层「导出数据」为 KML/KMZ 时，**符号系统（样式）没有写进文件**：

1. 导出的 KML 再导入本系统，颜色 / 线宽 / 点形 / 标注等符号设置全部丢失，回到默认模板；
2. 第三方软件（Google Earth / QGIS / ArcGIS Earth）打开导出件看不到本系统里配置的样式；
3. TOC 目前**根本没有 KMZ 导出入口**（只有 CSV / TXT / GeoJSON / KML），无法产出「带样式资源、可跨软件共享」的 KMZ。

### 1.2 根本原因（已读代码确认）

| # | 位置 | 事实 | 后果 |
|---|---|---|---|
| R1 | `common/layer-tree/actions/exportService.ts` L74-77 | OL 侧 `new KML({ writeStyles: false, extractStyles: false })` | 导出 KML **完全不写任何 Style**，几何之外样式全丢 |
| R2 | `cesium/utils/cesiumLayerSerialization.ts` `buildKML` L397-407 | 所有 Placemark 统一引用硬编码 `#cesium-layer-style`（`ff35e0f0` / `4d35e0f0`，width 2） | 三维导出样式是**与源数据无关的固定色**，真实符号系统丢失 |
| R3 | `common/layer-tree/protocol.ts` L1 | `TOC_EXPORT_FORMATS = ['csv','txt','geojson','kml']` | 无 KMZ 格式，菜单 / 能力位 / 分发器全链路都没有 KMZ |
| R4 | 标准 KML 表达能力 | KML 2.2 的 IconStyle/LineStyle/PolyStyle/LabelStyle 只能表达颜色/宽度/填充/图标/标签缩放 | 本系统扩展符号（lineDash、pointShape、casing、fillPattern、renderer 规则、标注底板/光晕/偏移等）**无标准 KML 对应**，即使写标准样式也无法无损往返 |

**导入侧现状（并非完全空白）**：

- OL：`kmlTextHelpers.parseKmlTextToFeatures` → `applyKmlStylesToFeatures`（`kmlStyleAdapter`）已能解析标准 KML 样式并写 `_sourcePresentation`；`useCreateManagedVectorLayer` 把 `_sourcePresentation` 汇入 `presentation.sourceStyles`，且 **`styleConfig.presentation` 存在时优先采用**（L112）。
- Cesium：`kmlLoader.loadKML/loadKMZ` 走 `KmlDataSource` 原生样式，`record.presentation = createImportPresentation(...)`（preserve）；`cesiumPresentationBridge.read(id)` 优先读 `record.presentation`，`applyCesiumEntityPresentation` 按 `entity.id` 逐要素解析。
- **关键往返锚点已验证**：Placemark `id` 属性 → OL `feature.setId(id)`（`ol/format/KML.js` L552）；Cesium `createEntity` 取 Placemark `id` 为 `entity.id`（`@cesium/engine/.../KmlDataSource.js` L450-466，Document 直属 Placemark 无 context 前缀）。因此只要导出时把 Placemark id 写成原 featureId，`sourceStyles` / `featureOverrides` 的键在再导入后即可对齐。

### 1.3 受影响模块

- 导出：`common/layer-tree/actions/{layerExportService,exportService}.ts`、`cesium/utils/cesiumLayerSerialization.ts`、`cesium/composables/layers/useCesiumLayerAdapter.ts`
- 导入：`ol/data-import/vector/{kmlTextHelpers,vectorImportPipeline}.ts`、`ol/data-import/composables/useLayerDataImport.ts`、`cesium/composables/dataImport/loaders/kmlLoader.ts`
- 格式协议 / 菜单 / 能力位：`common/layer-tree/{protocol.ts,menu/*,components/TOCTreeItem.ts,actions/contextActionManager.ts}`、`ol/stores/layer/{layerHelpers,layerTreeBuilder}.ts`、`cesium/stores/cesiumLayerNodeBuilder.ts`、`common/basemap/remoteServiceNodeBuilder.ts`
- 符号权威：`common/portrayal/*`（StyleDocument / resolvePresentation / serializePresentation）

### 1.4 候选方案对比

| 方案 | 做法 | 结论 |
|---|---|---|
| A. 打开 OL `writeStyles:true` | 让 OL KML writer 写要素自带 Style | ❌ 托管图层样式是「style 函数 + portrayal 文档」，clone 要素拿不到逐要素解析结果；无法表达 renderer/标注细节；Cesium 侧仍是另一套，两 writer 漂移 |
| B. 仅写标准 KML 样式 | 把 resolved 符号映射成 IconStyle/LineStyle/PolyStyle/LabelStyle | ⚠️ 第三方能看色/宽/标签，但扩展符号与可编辑文档无法往返（R4），不满足「再导入复现符号设置」 |
| **C. 统一中立 writer + 标准样式 + 私有 sidecar + KMZ 图标打包（选定）** | common 新增引擎中立 KML/KMZ 导出器：逐要素 `resolvePresentation` → 标准 KML Style（第三方可读）；Document 级 `ExtendedData` 内嵌完整 `StyleDocument` JSON（本系统无损往返）；KMZ 把点符号渲染成 PNG 一并打包（第三方看到真实点形/图标） | ✅ 同时满足「第三方带样式共享」与「再导入精确复现」；OL/Cesium 共用一套 writer，符合 SSOT 与单一职责 |
| D. KML 内嵌 data-URI 图标 | 点符号 PNG 以 data URI 写进 Icon href | ❌ Google Earth 对 data URI 支持不可靠，违背「别的软件也要能打开」；改由 KMZ 携带真实 PNG，KML 仅保留标准色/缩放 |

**选定 C 的理由**：标准 KML 样式负责「跨软件可读」，私有 sidecar 负责「本系统无损可编辑往返」，KMZ 图标打包负责「点符号跨软件保真」——三层各司其职，互不替代。

### 1.5 选定方案细节

**导出契约（KML 与 KMZ 共用 doc.kml 内容）**：

1. 逐要素 `resolvePresentation(document, { featureId, properties })` 得到有效符号/标注；
2. 相同样式去重为共享 `<Style id="wg-sN">`，Placemark 以 `<styleUrl>#wg-sN</styleUrl>` 引用（标准 KML，GE/QGIS 可读）；
   - PolyStyle：fillColor+fillOpacity → AABBGGRR，`fill`/`outline` 由透明度与线宽推导；
   - LineStyle：strokeColor+strokeOpacity、width=strokeWidth；
   - IconStyle：fillColor+fillOpacity、scale=pointRadius/6、heading=rotation；KMZ 另写 PNG href + hotSpot 锚点；
   - LabelStyle：color、scale=fontSize/13（关闭时 scale=0，与导入侧 `kmlStyleToPresentation` 同口径）；
3. Placemark `id` = 原 featureId（无 id 时 `f-{序号}`），保证往返键对齐；Placemark 直属 Document（不套 Folder，避免 Cesium context 前缀改写 id）；
4. Document 级 `<ExtendedData><Data name="webgisPresentation"><value>{StyleDocument JSON}</value></Data></ExtendedData>`，JSON 经 `serializePresentation` 产出、XML 转义；
5. KMZ：`doc.kml` + `images/symbol-N.png`（Canvas 渲染点符号：circle/square/triangle/diamond/star 镜像 OL RegularShape 语义；dot/pin/diamond/badge 复用 `SymbolForge.forgePointSymbol`；data/blob 图标解字节打包；http(s) 图标保留外链）。JSZip 打包（依赖已存在）。

**导入契约**：

- 解析 KML 文本时提取 `webgisPresentation` sidecar → `deserializePresentation` 得 StyleDocument；
- OL：经 WeakMap 随 features 传递，`createManagedVectorLayer` 以 `styleConfig.presentation` 注入（既有优先路径）；
- Cesium：`record.presentation = sidecar ?? createImportPresentation(...)`，bridge 既有链路逐要素应用；
- 无 sidecar 的普通 KML/KMZ：完全走既有标准样式导入路径，行为不变。

**第三方保真边界（如实告知）**：线/面的颜色、宽度、填充、标签色/字号、点图标（KMZ）跨软件精确；lineDash/casing/fillPattern/renderer 规则等扩展符号标准 KML 无法表达，第三方按纯色近似显示，**本系统再导入经 sidecar 精确复现**。

### 1.6 模块关系与数据流（Mermaid）

```mermaid
flowchart TD
    subgraph TOC["TOC 右键 / 批量菜单"]
        MENU["contextMenu + protocol<br/>新增 KMZ 格式与能力位"]
        DISP["commandDispatcher<br/>export-* / batch-export-*"]
    end

    subgraph OL["OL 导出链"]
        LES["layerExportService<br/>kml / kmz 分支"]
        NORM1["OL 要素 → GeoJSON 几何<br/>+ featureId + properties"]
    end

    subgraph CES["Cesium 导出链"]
        ADP["useCesiumLayerAdapter.exportData"]
        SER["cesiumLayerSerialization<br/>collectEntityShapes(+featureId)"]
        NORM2["shapes → GeoJSON 几何<br/>+ featureId + properties"]
    end

    subgraph COMMON["common 中立导出器（新增）"]
        RES["resolvePresentation<br/>逐要素有效符号"]
        STD["标准 KML Style<br/>Icon/Line/Poly/Label"]
        SIDE["ExtendedData sidecar<br/>StyleDocument JSON"]
        ICON["symbolIcon / SymbolForge<br/>点符号 PNG（KMZ）"]
        WR["styledKmlExport<br/>buildStyledKmlDocument"]
        ZIP["JSZip → doc.kml + images/*.png"]
    end

    MENU --> DISP
    DISP -->|2D| LES --> NORM1 --> WR
    DISP -->|3D| ADP --> SER --> NORM2 --> WR
    WR --> RES --> STD
    WR --> SIDE
    WR --> ICON
    STD --> KML[".kml 下载"]
    SIDE --> KML
    STD --> ZIP
    SIDE --> ZIP
    ICON --> ZIP --> KMZ[".kmz 下载"]

    subgraph IMPORT["再导入（复现）"]
        PARSE["OL kmlTextHelpers / Cesium kmlLoader"]
        EXTRACT["提取 webgisPresentation<br/>deserializePresentation"]
        OLDOC["styleConfig.presentation<br/>→ managed layer"]
        CESDOC["record.presentation<br/>→ presentation bridge"]
    end

    KML --> PARSE
    KMZ --> PARSE
    PARSE --> EXTRACT
    EXTRACT -->|OL| OLDOC
    EXTRACT -->|Cesium| CESDOC
```

---

## 二、修改内容

1. **新增引擎中立 KML 样式交换模块** `common/portrayal/kmlStyleExchange.ts`：CSS 颜色↔KML AABBGGRR、`buildKmlStyleInnerXml`（Icon/Line/Poly/Label）、Document 级 sidecar 写入/提取（`buildPresentationSidecarXml` / `extractKmlPresentationDocument`）、导入管线 WeakMap 传递（`rememberKmlPresentation` / `takeKmlPresentation`）。
2. **新增点符号 PNG 渲染** `common/portrayal/symbolIcon.ts`：archetype 复用 `SymbolForge`（参数与 OL 编译器一致），基础点形 Canvas 镜像 OL RegularShape；无 DOM 安全降级。
3. **新增统一带样式导出器** `common/layer-tree/actions/styledKmlExport.ts`：逐要素 `resolvePresentation` → 标准 Style 按 XML 去重共享 → Placemark id=featureId → sidecar；`exportFeaturesAsStyledKml`（单文件）/ `exportFeaturesAsStyledKmz`（JSZip 打包 doc.kml + images/*.png）。
4. **OL 导出接线** `layerExportService.ts`：kml/kmz 分支归一要素（GeoJSON+featureId+属性）+ 读 portrayal 快照，改走统一导出器；新增 kmz 格式白名单。
5. **Cesium 导出接线**：`cesiumLayerSerialization.ts` 的 `LayerShape` 增 `featureId` 并在 `collectEntityShapes` 各分支写入；`useCesiumLayerAdapter.exportData` 拦截 kml/kmz 走统一导出器。
6. **导入复现接线**：OL `kmlTextHelpers` 提取 sidecar 登记 → `vectorImportPipeline` 与 `useLayerDataImport` 以 `styleConfig.presentation` 注入；Cesium `kmlLoader` 以 sidecar 优先写 `record.presentation`。
7. **KMZ 菜单/能力位全链路**：`protocol.ts`（格式+命令）、`contextMenu.ts`（菜单项）、`menu/types.ts`、`TOCTreeItem.ts`、`contextActionManager.ts`、`layerHelpers.ts`、`layerTreeBuilder.ts`、`cesiumLayerNodeBuilder.ts`、`remoteServiceNodeBuilder.ts` 增 `canExportKMZ` / `EXPORT_KMZ` / `BATCH_EXPORT_KMZ`。
8. **portrayal 出口** `index.ts` re-export 新模块；新增往返单测 `tests/portrayal/kmlStyledExport.test.ts`（7 例）。

## 三、修改原因

见 §1.2 根因 R1–R4：导出丢样式（R1/R2）、无 KMZ（R3）、扩展符号无标准 KML 表达（R4）。用户明确要求「导出写入符号系统 + 再导入复现 + 第三方可打开带样式文件」。

## 四、影响范围

TOC 导出菜单与能力位、OL/Cesium 矢量导出、KML/KMZ 导入表达注入、portrayal 往返序列化。不涉及鉴权 / 底图链路 / 数据库 / 配置 key / 部署面。

## 五、解决方案

见 §1.4–1.6（方案 C：统一中立 writer + 标准样式 + 私有 sidecar + KMZ 图标打包）。

## 六、性能指标

非性能专项任务，未实测。导出沿用既有 >2MB 体积提示；KMZ 图标按样式去重渲染并有界缓存。

## 七、测试方案

（实施后补全：Agent 已执行 / 待用户实机验证 两栏）

## 八、变更文件清单

（实施后补全）

## 九、遗留与风险

（实施后补全）