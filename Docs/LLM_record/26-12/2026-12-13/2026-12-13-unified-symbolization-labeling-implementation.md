# 双引擎统一符号化与标注系统实施

- **日期与时间**：2026-12-13 16:34 开始；19:07 收口记录（Asia/Shanghai，最终检查另记）。
- **任务等级**：L3。
- **本次版本**：V3.7.34；并行模板任务已使用 V3.7.33，按 Force_command §5 顺延。当前版本 SSOT 为根 README。

> **版本归并**：按用户指令，本批暂存区（原 V3.7.33–V3.7.35）已统一归并为唯一正式版本 **V3.7.33**；本日志保留原文件名与正文作追溯链，正式版本号以根 `README.md` 为准。
- **授权**：用户明确“批准并全部实施”，包含方案架构/Mermaid与全部主线；此前已批准方案正文和图放 TODO 的目录豁免，无需再次批准。
- **最新范围约束**：KML/KMZ自动保留数据自带图形/标注样式；非KML通过预设接口。用户随后明确默认模板由另一个 agent 实施，本会话撤回自身模板选择/配方尝试，保留另一会话当前成果，专注统一架构与接线。
- **实施依据**：[批准方案](../../../TODO/2026-12-13-unified-symbolization-labeling-plan.md)、[现行架构与Mermaid](../../../Architecture/unified-portrayal.md)、[接入指南](../../../Guide/portrayal-api.md)。

## 问题分析

症状是不同导入/绘制/测量/路线各自创建SDK样式，显示难看且难以统一管理；根因是共享协议字段过少，来源/用户覆盖/高亮/opacity相互改写，两个引擎、Canvas/WebGL及测量标签的生命周期不同。原调研已在动代码前完成症状→根因→影响→候选方案比较，见[研究记录](2026-12-13-unified-symbolization-labeling-research.md)和方案§3–5。

受影响模块为common样式编辑/Agent/导入协议、OL托管图层/绘制/测量/区划路线、Cesium数据源/Entity/draw/route/3D Tiles与项目恢复。选择“中立协议+共同解析+引擎编译适配器”，复用既有TOC和数据源注册，避免新建第二套业务对象管理体系。

## 修改原因

为下游提供一个能编辑点线面与文本、统一默认引用、保留来源、可恢复且能够集中维护的接口。UI与业务只提交表达意图，SDK写入由本域编译/owner生命周期处理；能力差异公开返回，不能用默认值冒充执行成功。

## 解决方案与修改内容

1. **公共协议与服务**：StyleDocument v1，角色/模板预设引用，稀疏symbol/label与逐要素覆盖，preserve/merge/replace，可移植来源sidecar；唯一值/分段/规则与有界AST，图例共用解析器；端口注册、读回、串行事务、revision+bindingEpoch、未就绪排队/回放、失败补偿、预览与取消。预览每次从committed基线计算，修复改回原值却保留旧draft的问题。
2. **OL**：中央托管漏斗编译Canvas几何/文字与WebGL预解析属性，共源标签伴随层、预算、declutter、弱缓存/有界缓存。普通属性变化不递增Feature revision，增加source事件弱版本使分类/标签及时失效；复杂符号（含模板扩展点形）保留Canvas表达，来源KML不进入有损WebGL。同步选择/编辑状态，不通过高亮开启文字。
3. **Cesium**：Entity符号/标签、动态Property保留、材质模板池独立可变容器、描边/外衬归属owner；source alpha与图层opacity不重复乘；地形/顶部高程锚点、孔洞/凹面锚点、相机事件驱动预算/屏幕网格避让。Windows相对地形宽描边无法可靠模拟时保留native并输出诊断；诊断经bridge/service到UI。
4. **KML**：common parser去除OL import，LabelStyle/颜色/缩放转中立字段；OL原生extractStyles/showPointNames保留SDK支持范围内的图标/热点/字体/缩放/旋转/对齐，标签伴随层仅覆盖明确编辑字段。Cesium保留native来源Property，便携sidecar对schema范围限幅而不改原生对象，避免合法KML scale=0/超大线宽破坏刷新。
5. **绘制/测量/恢复**：成品入原registry/TOC，临时提示独立持有；完成测量保存类型/原值/文字意图。项目codec保存几何、稳定实体ID、单要素覆盖、来源与owner状态，CZML保存原packets；修复嵌套measurement状态被尾部默认值覆盖。2D→3D在切场景前捕获表达并按实际新owner回放。顶点编辑提交更新编译来源，后续改色不恢复旧几何。
6. **编辑与下游**：TOC读真实配置、符号/标注/规则、预览/应用/取消、恢复来源/预设、JSON与独立注记；原多选checkbox接mixed稀疏编辑，逐owner检查冲突并报告。异步文件与项目恢复捕获地址/代次防错层；AI set_layer_style/set_layer_label接到同一服务，参数白名单、数值校验及诊断返回。
7. **业务接线与资源**：区划与站点缓存共用编译器，避免每帧new Style/Text；修复#fff颜色解析。geocode与planar标签用共享Label选项；3D Tiles渐变改ENU up轴，保留既有模式/alpha合成并在移除/换模式销毁自有shader。
8. **规范与文档**：架构Mermaid/API指南、方案状态纠正为全量授权主线实施中、结构树同步、版本三处/CHANGELOG。UI门禁只对preset颜色令牌与Cesium地图SVG纹理作精确文件豁免，fixture证明不会扩散到Vue图标；基线只降至714/12/0/0。未增加依赖、配置key、后端或部署逻辑。

## 影响范围与并行协调

全程沿用原TOC/datasource owner；普通visible/opacity/flyTo/remove仍由旧接口管理。SDK对象不进入公共store。工作区初始已有大量staged改动，另一独立会话持续更新默认模板、SymbolForge、预览与相关业务样式；本日志文件清单包含当前统一表达协同交付，重叠模板内容归独立任务，未重写其日志。

本Agent未执行git add/commit/push/stash/reset/checkout/rebase等Git写操作。观察到另会话持续更新index，本轮只读status/diff/ls-files，不将其行为归为本Agent执行。

## 性能指标

基准命令（Node v24.11.1，Windows，Intel Core i7-12700H）：

```powershell
cd frontend
npx vitest bench tests/portrayal/performance.bench.ts --run --disableConsoleIntercept --reporter=verbose
```

2026-12-13 19:04实测：25轮+框架校准（记录样本26），同固定输入，仅CPU。下表不是旧版本前后对比；fresh和cached为同实现不同路径成本，避免伪造历史基线。

| 要素数 | 纯解析 p50/p95 ms | 每次重新编译OL p50/p95 ms | 缓存Style调用 p50/p95 ms |
|---|---|---|---|
| 1,000 | 0.591 / 1.361 | 1.542 / 3.462 | 2.451 / 5.018 |
| 10,000 | 4.544 / 6.274 | 17.220 / 25.476 | 8.543 / 12.738 |

缓存耗时含托管层双通道函数调用，1k样本有JIT/调度波动；不宣称所有规模缓存都更快。没有包含DOM字体、Canvas绘制、GPU上传、完整scene更新、地形请求、首个有效画面、帧时间或内存趋势。方案1k<100ms/10k<300ms为整层实机目标，**尚未实测验收**；20次挂载移除只通过所有权/集合回归，不代表GPU内存增长测试。

## 测试方案与实际记录

| Agent已执行 | 待用户实机验证 |
|---|---|
| 真实OL Feature/Layer/Style、真实Cesium Entity/Property/CZML与codec回归；覆盖事务/并发/预览/恢复/来源/opacity/稳定ID | 导入包含Icon/Line/Poly/LabelStyle的KML/KMZ；确认原图标/字形/缩放与scale=0，编辑字色不改图形，关闭文字不被选择重新打开 |
| 单元与集成测试、vue-tsc、生产构建、ESLint、结构/配置/依赖/范式/文档/UI/版本门禁，最终数量见下方收尾记录 | 非KML模板由独立任务验收；1k/10k点线面分类、5000阈值前后/复杂符号Canvas回退、帧率与标签预算 |
| CPU benchmark命令与可重跑文件 | 双引擎绘制完成/编辑顶点/重测/全局开关、隐藏opacity后项目导出/清空/恢复、2D→3D传递 |
| 浏览工具请求官方API；部分请求返回HTTP400，已参考本机SDK源码及此前成功核验来源 | Windows宽描边、真实地形遮挡、高程面/拉伸体文字、相对地形诊断；iOS Safari真机触屏≥40px与面板滚动 |

浏览器工具因无法验证当前URL而停止（原提示要求停止该Computer Use），已关闭活动，未重试/绕过，因此**没有浏览器视觉截图、GPU或真机验收结果**。这不是自动审批拒绝，不申请新的代码批准。

官方核验链接：[Cesium CustomShader](https://cesium.com/learn/cesiumjs/ref-doc/CustomShader.html)、[PolygonGraphics](https://cesium.com/learn/cesiumjs/ref-doc/PolygonGraphics.html)、[Ellipsoid](https://cesium.com/learn/cesiumjs/ref-doc/Ellipsoid.html)、[OL KML](https://openlayers.org/en/latest/apidoc/module-ol_format_KML-KML.html)。具体API同本地1.146/OL10已安装源码对照。

## 遗留与风险

- 主线功能代码与自动检查完成，保留实施中状态跟踪视觉/GPU/真机验收；不能声称像素一致或完整显示质量已验收。
- P5原为另立专项：SLD/Mapbox子集转换、严格全局3D排版、海量复杂符号没有作为本轮已完成能力。基础纹理与预算避让已提供，按emulated声明。
- 3D Tiles继续原材质/alpha模式合成与ENU修复，没有通用Entity标签/任意metadata规则注册端口。渐变上下界来自包围球估算。栅格/远程服务不伪造矢量样式能力。
- 相对地形宽描边缺少地形采样契约，回退原生并诊断；地形高度布局估算与真实GPU遮挡存在差异。
- KML原生扩展、动态材质和跨引擎来源仅在支持子集内便携保存，不保证无损。GeoJSON项目几何不能重建所有KML高程/时间/自定义材质语义；CZML有原packets时可恢复时间轴。
- 项目取消不能中止已启动loader；后续提交停止，已建资源遵守其原owner生命周期。跨层批量逐项提交，不承诺原子回滚。
- 默认模板与预览由独立任务持续修改，本轮保留其成果且未重新设计；后续接入以公共schema为准，视觉问题交该任务验收。

## 变更文件清单

以下为当前统一表达协同交付的仓库相对路径（包括独立模板任务重叠文件，逐项注明用途）；更早已提交文件不在清单。构建重写的同内容产物未当作业务变更。

- `Docs/Architecture/unified-portrayal.md` — 架构/方案/日志/结构与版本记录；模板日志归独立任务。
- `Docs/Guide/CHANGELOG.md` — 架构/方案/日志/结构与版本记录；模板日志归独立任务。
- `Docs/Guide/frontend-structure.md` — 架构/方案/日志/结构与版本记录；模板日志归独立任务。
- `Docs/Guide/portrayal-api.md` — 架构/方案/日志/结构与版本记录；模板日志归独立任务。
- `Docs/Guide/project-structure.md` — 架构/方案/日志/结构与版本记录；模板日志归独立任务。
- `Docs/LLM_record/26-12/2026-12-13/2026-12-13-portrayal-template-showcase.md` — 公共模板/角色/预览接入；视觉配方由独立模板任务维护，本轮保持其成果。
- `Docs/LLM_record/26-12/2026-12-13/2026-12-13-unified-symbolization-labeling-implementation.md` — 架构/方案/日志/结构与版本记录；模板日志归独立任务。
- `Docs/TODO/2026-12-13-unified-symbolization-labeling-plan.md` — 架构/方案/日志/结构与版本记录；模板日志归独立任务。
- `Docs/TODO/README.md` — 架构/方案/日志/结构与版本记录；模板日志归独立任务。
- `README.md` — 简介、版本表和页脚三处版本同步。
- `Scripts/CheckUiConventions.py` — UI地图资产精确豁免、fixture或只降不增基线。
- `Scripts/tests/test_maintenance_gates.py` — UI地图资产精确豁免、fixture或只降不增基线。
- `Scripts/ui-conventions-baseline.json` — UI地图资产精确豁免、fixture或只降不增基线。
- `frontend/src/app/composables/useHomeTocAndAttributeActions.ts` — 已有业务/场景入口接入统一符号/文本服务，保留注册与生命周期。
- `frontend/src/domains/cesium/composables/dataImport/dataSourceDisplay.ts` — 导入来源/显示/透明度/生命周期与统一表达接线。
- `frontend/src/domains/cesium/composables/dataImport/dataSourceLifecycle.ts` — 导入来源/显示/透明度/生命周期与统一表达接线。
- `frontend/src/domains/cesium/composables/dataImport/dataSourceOps.ts` — 导入来源/显示/透明度/生命周期与统一表达接线。
- `frontend/src/domains/cesium/composables/dataImport/display/vectorColorScaling.ts` — 导入来源/显示/透明度/生命周期与统一表达接线。
- `frontend/src/domains/cesium/composables/dataImport/loaders/czmlLoader.ts` — 导入来源/显示/透明度/生命周期与统一表达接线。
- `frontend/src/domains/cesium/composables/dataImport/loaders/geojsonLoader.ts` — 导入来源/显示/透明度/生命周期与统一表达接线。
- `frontend/src/domains/cesium/composables/dataImport/loaders/kmlLoader.ts` — 导入来源/显示/透明度/生命周期与统一表达接线。
- `frontend/src/domains/cesium/composables/dataImport/loaders/shpLoader.ts` — 导入来源/显示/透明度/生命周期与统一表达接线。
- `frontend/src/domains/cesium/composables/dataImport/loaders/tileset/tilesetMaterial.ts` — 导入来源/显示/透明度/生命周期与统一表达接线。
- `frontend/src/domains/cesium/composables/dataImport/loaders/utils.ts` — 导入来源/显示/透明度/生命周期与统一表达接线。
- `frontend/src/domains/cesium/composables/dataImport/useCesiumDataOpsHandlers.ts` — 导入来源/显示/透明度/生命周期与统一表达接线。
- `frontend/src/domains/cesium/composables/draw/drawEntityFactory.ts` — 绘制测量的样式/标签/成品/临时资源与恢复接线。
- `frontend/src/domains/cesium/composables/draw/drawHandleRegistry.ts` — 绘制测量的样式/标签/成品/临时资源与恢复接线。
- `frontend/src/domains/cesium/composables/draw/useCesiumDrawMeasure.ts` — 绘制测量的样式/标签/成品/临时资源与恢复接线。
- `frontend/src/domains/cesium/composables/draw/useCesiumRouteRendering.ts` — 绘制测量的样式/标签/成品/临时资源与恢复接线。
- `frontend/src/domains/cesium/composables/interaction/useCesiumSceneFacade.ts` — 已有业务/场景入口接入统一符号/文本服务，保留注册与生命周期。
- `frontend/src/domains/cesium/composables/layers/arcgisIdentify.ts` — 已有业务/场景入口接入统一符号/文本服务，保留注册与生命周期。
- `frontend/src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts` — 已有业务/场景入口接入统一符号/文本服务，保留注册与生命周期。
- `frontend/src/domains/cesium/modules/analysis/heightLimitAnalysis.ts` — 已有业务/场景入口接入统一符号/文本服务，保留注册与生命周期。
- `frontend/src/domains/cesium/modules/analysis/visibilityAnalysis.ts` — 已有业务/场景入口接入统一符号/文本服务，保留注册与生命周期。
- `frontend/src/domains/cesium/modules/planar-route/utils/drawPolygon.ts` — 已有业务/场景入口接入统一符号/文本服务，保留注册与生命周期。
- `frontend/src/domains/cesium/modules/route-fly/firstPersonFlyController.ts` — 已有业务/场景入口接入统一符号/文本服务，保留注册与生命周期。
- `frontend/src/domains/cesium/modules/route-fly/routeFlyTimelineAndIo.ts` — 已有业务/场景入口接入统一符号/文本服务，保留注册与生命周期。
- `frontend/src/domains/cesium/services/portrayal/cesiumDrawSnapshot.ts` — 本引擎表达编译、注册、所有权或项目恢复。
- `frontend/src/domains/cesium/services/portrayal/cesiumEntityCompiler.ts` — 本引擎表达编译、注册、所有权或项目恢复。
- `frontend/src/domains/cesium/services/portrayal/cesiumLabelLayout.ts` — 本引擎表达编译、注册、所有权或项目恢复。
- `frontend/src/domains/cesium/services/portrayal/cesiumLabelStyle.ts` — 本引擎表达编译、注册、所有权或项目恢复。
- `frontend/src/domains/cesium/services/portrayal/cesiumMaterialPool.ts` — 本引擎表达编译、注册、所有权或项目恢复。
- `frontend/src/domains/cesium/services/portrayal/cesiumPortrayalGeometry.ts` — 本引擎表达编译、注册、所有权或项目恢复。
- `frontend/src/domains/cesium/services/portrayal/cesiumPresentationBridge.ts` — 本引擎表达编译、注册、所有权或项目恢复。
- `frontend/src/domains/cesium/services/portrayal/cesiumProjectCodec.ts` — 本引擎表达编译、注册、所有权或项目恢复。
- `frontend/src/domains/cesium/services/portrayal/cesiumTemplateShowcase.ts` — 公共模板/角色/预览接入；视觉配方由独立模板任务维护，本轮保持其成果。
- `frontend/src/domains/cesium/stores/cesiumLayers.ts` — 已有业务/场景入口接入统一符号/文本服务，保留注册与生命周期。
- `frontend/src/domains/cesium/stores/useDrawMeasureStore.ts` — 已有业务/场景入口接入统一符号/文本服务，保留注册与生命周期。
- `frontend/src/domains/common/chat/agent/AgentExecutor.ts` — AI样式/标签白名单工具经统一表达事务路由。
- `frontend/src/domains/common/chat/agent/MapCommandBus.ts` — AI样式/标签白名单工具经统一表达事务路由。
- `frontend/src/domains/common/chat/agent/mapCommand/cesiumAdapter.ts` — AI样式/标签白名单工具经统一表达事务路由。
- `frontend/src/domains/common/chat/agent/mapCommand/olAdapter.ts` — AI样式/标签白名单工具经统一表达事务路由。
- `frontend/src/domains/common/chat/agent/mapCommand/presentationCommands.ts` — AI样式/标签白名单工具经统一表达事务路由。
- `frontend/src/domains/common/chat/composables/chatIntentFallback.ts` — AI样式/标签白名单工具经统一表达事务路由。
- `frontend/src/domains/common/chat/constants/agentCapabilityRegistry.ts` — AI样式/标签白名单工具经统一表达事务路由。
- `frontend/src/domains/common/chat/constants/agentToolsSchema.ts` — AI样式/标签白名单工具经统一表达事务路由。
- `frontend/src/domains/common/command-bus/GISCommander.ts` — AI样式/标签白名单工具经统一表达事务路由。
- `frontend/src/domains/common/components/CesiumExtentPicker.ts` — 已有业务/场景入口接入统一符号/文本服务，保留注册与生命周期。
- `frontend/src/domains/common/components/ExtentPicker.ts` — 已有业务/场景入口接入统一符号/文本服务，保留注册与生命周期。
- `frontend/src/domains/common/data-import/parsers/kmlStyleParser.ts` — 导入来源/显示/透明度/生命周期与统一表达接线。
- `frontend/src/domains/common/layer-tree/components/TOCPanel.vue` — TOC配置读回、符号/标注/规则、多选与异步编辑。
- `frontend/src/domains/common/layer-tree/components/TOCStyleTab.ts` — TOC配置读回、符号/标注/规则、多选与异步编辑。
- `frontend/src/domains/common/layer-tree/components/TOCStyleTab.vue` — TOC配置读回、符号/标注/规则、多选与异步编辑。
- `frontend/src/domains/common/layer-tree/style/useBatchPresentationEditor.ts` — TOC配置读回、符号/标注/规则、多选与异步编辑。
- `frontend/src/domains/common/layer-tree/style/usePresentationEditor.ts` — TOC配置读回、符号/标注/规则、多选与异步编辑。
- `frontend/src/domains/common/layer-tree/style/useStyleEditor.ts` — TOC配置读回、符号/标注/规则、多选与异步编辑。
- `frontend/src/domains/common/portrayal/annotations.ts` — 中立表达协议、解析、事务、能力或项目/注记接口。
- `frontend/src/domains/common/portrayal/components/PortrayalShowcasePanel.ts` — 公共模板/角色/预览接入；视觉配方由独立模板任务维护，本轮保持其成果。
- `frontend/src/domains/common/portrayal/components/PortrayalShowcasePanel.vue` — 公共模板/角色/预览接入；视觉配方由独立模板任务维护，本轮保持其成果。
- `frontend/src/domains/common/portrayal/documents.ts` — 中立表达协议、解析、事务、能力或项目/注记接口。
- `frontend/src/domains/common/portrayal/expressions.ts` — 中立表达协议、解析、事务、能力或项目/注记接口。
- `frontend/src/domains/common/portrayal/importDefaults.ts` — 公共模板/角色/预览接入；视觉配方由独立模板任务维护，本轮保持其成果。
- `frontend/src/domains/common/portrayal/index.ts` — 中立表达协议、解析、事务、能力或项目/注记接口。
- `frontend/src/domains/common/portrayal/layout.ts` — 中立表达协议、解析、事务、能力或项目/注记接口。
- `frontend/src/domains/common/portrayal/presets.ts` — 公共模板/角色/预览接入；视觉配方由独立模板任务维护，本轮保持其成果。
- `frontend/src/domains/common/portrayal/project.ts` — 中立表达协议、解析、事务、能力或项目/注记接口。
- `frontend/src/domains/common/portrayal/resolve.ts` — 中立表达协议、解析、事务、能力或项目/注记接口。
- `frontend/src/domains/common/portrayal/service.ts` — 中立表达协议、解析、事务、能力或项目/注记接口。
- `frontend/src/domains/common/portrayal/showcasePort.ts` — 公共模板/角色/预览接入；视觉配方由独立模板任务维护，本轮保持其成果。
- `frontend/src/domains/common/portrayal/symbolForge.ts` — 公共模板/角色/预览接入；视觉配方由独立模板任务维护，本轮保持其成果。
- `frontend/src/domains/common/portrayal/symbolTemplates.ts` — 公共模板/角色/预览接入；视觉配方由独立模板任务维护，本轮保持其成果。
- `frontend/src/domains/common/portrayal/types.ts` — 中立表达协议、解析、事务、能力或项目/注记接口。
- `frontend/src/domains/ol/composables/useMapBootstrap.ts` — 已有业务/场景入口接入统一符号/文本服务，保留注册与生命周期。
- `frontend/src/domains/ol/composables/useMapDrawingActions.ts` — 已有业务/场景入口接入统一符号/文本服务，保留注册与生命周期。
- `frontend/src/domains/ol/composables/useMapLayerAndRoutePipeline.ts` — 已有业务/场景入口接入统一符号/文本服务，保留注册与生命周期。
- `frontend/src/domains/ol/constants/mapStyles.ts` — 公共模板/角色/预览接入；视觉配方由独立模板任务维护，本轮保持其成果。
- `frontend/src/domains/ol/data-import/vector/kmlStyleAdapter.ts` — 导入来源/显示/透明度/生命周期与统一表达接线。
- `frontend/src/domains/ol/data-import/vector/kmlTextHelpers.ts` — 导入来源/显示/透明度/生命周期与统一表达接线。
- `frontend/src/domains/ol/data-import/vector/vectorImportPipeline.ts` — 导入来源/显示/透明度/生命周期与统一表达接线。
- `frontend/src/domains/ol/drawing/composables/useAdvancedDrawing.ts` — 绘制测量的样式/标签/成品/临时资源与恢复接线。
- `frontend/src/domains/ol/drawing/composables/useDrawMeasure.ts` — 绘制测量的样式/标签/成品/临时资源与恢复接线。
- `frontend/src/domains/ol/drawing/composables/useDrawingFeatureStyle.ts` — 绘制测量的样式/标签/成品/临时资源与恢复接线。
- `frontend/src/domains/ol/drawing/composables/useGeometryEdit.ts` — 绘制测量的样式/标签/成品/临时资源与恢复接线。
- `frontend/src/domains/ol/drawing/composables/useOwnedOverlayRegistry.ts` — 绘制测量的样式/标签/成品/临时资源与恢复接线。
- `frontend/src/domains/ol/drawing/registry/drawingToolRegistry.ts` — 绘制测量的样式/标签/成品/临时资源与恢复接线。
- `frontend/src/domains/ol/layer/composables/useCreateManagedVectorLayer.ts` — 已有业务/场景入口接入统一符号/文本服务，保留注册与生命周期。
- `frontend/src/domains/ol/layer/composables/useManagedLayerRegistry.ts` — 已有业务/场景入口接入统一符号/文本服务，保留注册与生命周期。
- `frontend/src/domains/ol/layer/composables/useUserLayerActions.ts` — 已有业务/场景入口接入统一符号/文本服务，保留注册与生命周期。
- `frontend/src/domains/ol/layer/feature/useManagedFeatureHighlight.ts` — 已有业务/场景入口接入统一符号/文本服务，保留注册与生命周期。
- `frontend/src/domains/ol/layer/feature/useManagedFeatureOperations.ts` — 已有业务/场景入口接入统一符号/文本服务，保留注册与生命周期。
- `frontend/src/domains/ol/layer/feature/useManagedFeatureSerialization.ts` — 已有业务/场景入口接入统一符号/文本服务，保留注册与生命周期。
- `frontend/src/domains/ol/layer/style/useManagedLayerStyle.ts` — 已有业务/场景入口接入统一符号/文本服务，保留注册与生命周期。
- `frontend/src/domains/ol/routing/renderers/useRouteStepStyles.ts` — 已有业务/场景入口接入统一符号/文本服务，保留注册与生命周期。
- `frontend/src/domains/ol/search/composables/useMapSearchAndCoordinateInput.ts` — 已有业务/场景入口接入统一符号/文本服务，保留注册与生命周期。
- `frontend/src/domains/ol/services/DistrictManager.ts` — 已有业务/场景入口接入统一符号/文本服务，保留注册与生命周期。
- `frontend/src/domains/ol/services/portrayal/olDistrictStyle.ts` — 本引擎表达编译、注册、所有权或项目恢复。
- `frontend/src/domains/ol/services/portrayal/olPresentationBinding.ts` — 本引擎表达编译、注册、所有权或项目恢复。
- `frontend/src/domains/ol/services/portrayal/olPresentationCompiler.ts` — 本引擎表达编译、注册、所有权或项目恢复。
- `frontend/src/domains/ol/services/portrayal/olPresentationProject.ts` — 本引擎表达编译、注册、所有权或项目恢复。
- `frontend/src/domains/ol/services/portrayal/olTemplateShowcase.ts` — 公共模板/角色/预览接入；视觉配方由独立模板任务维护，本轮保持其成果。
- `frontend/src/locales/en-US.ts` — 表达编辑/能力/批量操作相关双语文案。
- `frontend/src/locales/en-US/portrayal.ts` — 表达编辑/能力/批量操作相关双语文案。
- `frontend/src/locales/zh-CN.ts` — 表达编辑/能力/批量操作相关双语文案。
- `frontend/src/locales/zh-CN/portrayal.ts` — 表达编辑/能力/批量操作相关双语文案。
- `frontend/tests/portrayal/agentPresentation.test.ts` — 统一表达真实不变量/SDK/恢复/性能验证；模板专用测试由独立任务维护。
- `frontend/tests/portrayal/cesiumPresentation.test.ts` — 统一表达真实不变量/SDK/恢复/性能验证；模板专用测试由独立任务维护。
- `frontend/tests/portrayal/cesiumRegistry.test.ts` — 统一表达真实不变量/SDK/恢复/性能验证；模板专用测试由独立任务维护。
- `frontend/tests/portrayal/corePresentation.test.ts` — 统一表达真实不变量/SDK/恢复/性能验证；模板专用测试由独立任务维护。
- `frontend/tests/portrayal/crossEngineAndAsyncEditor.test.ts` — 统一表达真实不变量/SDK/恢复/性能验证；模板专用测试由独立任务维护。
- `frontend/tests/portrayal/kmlPresentation.test.ts` — 统一表达真实不变量/SDK/恢复/性能验证；模板专用测试由独立任务维护。
- `frontend/tests/portrayal/olPresentation.test.ts` — 统一表达真实不变量/SDK/恢复/性能验证；模板专用测试由独立任务维护。
- `frontend/tests/portrayal/performance.bench.ts` — 统一表达真实不变量/SDK/恢复/性能验证；模板专用测试由独立任务维护。
- `frontend/tests/portrayal/projectAndEditor.test.ts` — 统一表达真实不变量/SDK/恢复/性能验证；模板专用测试由独立任务维护。
- `frontend/tests/portrayal/renderingRegressions.test.ts` — 统一表达真实不变量/SDK/恢复/性能验证；模板专用测试由独立任务维护。
- `frontend/tests/portrayal/servicePresentation.test.ts` — 统一表达真实不变量/SDK/恢复/性能验证；模板专用测试由独立任务维护。
- `frontend/tests/portrayal/symbolTemplates.test.ts` — 统一表达真实不变量/SDK/恢复/性能验证；模板专用测试由独立任务维护。

## 最终收尾检查

待最后一轮结果回填。
