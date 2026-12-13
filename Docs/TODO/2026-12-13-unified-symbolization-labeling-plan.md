# 双引擎统一符号化与标注系统：现状调研及实施方案

> 状态：🔵 实施中
>
> 日期：2026-12-13（Asia/Shanghai）
>
> 任务等级：L3；用户在当前实施会话明确回复“批准并全部实施”，授权 P0–P4 主线。核心代码与自动检查已落地，实机视觉/GPU/触屏验收仍待完成；P5 为原方案可选专项，不阻塞主线。
>
> 规范：[Force_command.md](../Force_command.md)、[开发约定](../Guide/dev-conventions.md)。用户此前批准正文与方案 Mermaid 均放 Docs/TODO；本轮另有全量实施授权。默认模板视觉配方由用户分配的另一个 agent 维护，本轮负责统一协议与调用链。
>
> 本文保留原始设计依据，实际实现见[现行架构](../Architecture/unified-portrayal.md)与[实施日志](../LLM_record/26-12/2026-12-13/2026-12-13-unified-symbolization-labeling-implementation.md)。版本以[根 README](../../README.md)为准。

## 1. 结论与目标

建议建设一个**引擎无关的地图表达协议 + 统一解析服务 + OL/Cesium 各自编译适配器**，复用现有图层注册和数据源生命周期。绘制、测量、导入、TOC、选择高亮、分析与路线结果都提交同一种表达配置；引擎对象只在适配器内部生成和更新。

这里统一的是“业务表达意图、覆盖规则、可读性预设和管理方式”。OL Canvas、OL WebGL、Cesium Entity、3D Tiles、栅格服务是不同渲染目标，必须分别声明能力；不承诺像素完全一致、任意样式无损转换或一次解决三维全局文字避让。

最终应达到：

1. 调整一处默认预设，即可改善所有继承默认值的绘制、测量和结果图层；用户显式设置不被主题切换覆盖。
2. 点、线、面、文本分别可配置，也能共同组成复合符号；图形颜色修改不隐式改变文字颜色。
3. 图层/要素/测量结果的文字显隐有明确优先级，选择、刷新和测量全局开关不会意外重置用户设置。
4. 保留文件原始表达，允许用户明确覆盖、恢复；配置能序列化并恢复到相应引擎。
5. UI 和业务组件不再负责创建 `Style`、`Text`、`LabelGraphics` 或拼装材质；新能力通过协议、预设和适配器扩展。
6. 已有图层显隐、透明度、定位、移除和 TOC 注册继续闭环；派生标签/描边不成为无法管理的孤立对象。

## 2. 调研依据与证据边界

已静态审计 `frontend/src/domains/{common,ol,cesium}` 的共享样式表单、托管图层、绘制测量、选择高亮、导入、数据源显示与序列化链路；本机安装版本为 OL **10.11.0**、Cesium **1.146.0**，来自各自 `node_modules/*/package.json`。该数值是本次审计快照，不作为项目版本 SSOT。

Cesium 能力参考本机 `cesium-skills` 的原生示例，并以官方 API 为准。浏览工具返回 HTTP 400 `request_rejected`，已改用只读 HTTP 请求获取官方文档；来源链接见 §15。**本轮没有启动应用进行视觉、GPU 性能或触屏实测**。下述静态确定的控制链与需运行确认的风险分开说明。

## 3. 事件逻辑链：症状 → 原因 → 影响

用户症状是颜色与字号混乱、标注难读、设置入口割裂、各工具效果难以统一调整。根因可以归纳为：

```mermaid
flowchart LR
    A[绘制 / 测量 / 导入 / 选择 / TOC] --> B[各自组装样式及文字]
    B --> C[共享协议只有少量颜色和线宽字段]
    C --> D[原样式 / 图层样式 / 高亮 / opacity 独立改写]
    D --> E[覆盖优先级和生命周期不一致]
    E --> F[显示不统一 / 设置不生效 / 恢复丢失]
    C --> G[Canvas / WebGL / Entity 能力未统一协商]
    G --> F
```

**并非全部功能都只使用引擎默认样式**：Cesium 测量已有细致的背景、偏移和距离缩放，OL 绘制已有箭头、虚线等专用样式。主要缺口是这些能力没有通过共同协议复用，并在进入托管层时发生字段损失。

| 已确认现状 | 代码证据（仓库路径及审计行号） | 对设计的影响 |
|---|---|---|
| 共享表单只提交填充、描边、透明度、线宽 | `common/layer-tree/style/useStyleEditor.ts:19`、`:28`；`TOCStyleTab.ts:95` 三路分发 | 保留 UI 入口，替换载荷与分发，不另建第二个样式面板 |
| 统一地图适配器已有显隐/opacity，但无完整表达契约 | `common/map-adapter/IMapEngineAdapter.ts:17`；`engineTreePort.ts:49` 已有注册式端口 | 复用引擎选择和注册模式，另设窄职责表达端口 |
| OL 已有托管几何层与共享 source 的标签层 | `ol/layer/composables/useCreateManagedVectorLayer.ts:101`、`:206`、`:274` | 新编译器接入原漏斗，保留 ID、查询与 TOC |
| OL 归一化只留五个基础字段，文字样式固定；高级绘制参数入托管层时缩减 | `ol/layer/style/useManagedLayerStyle.ts:60`、`:96`；`ol/drawing/registry/drawingToolRegistry.ts:282` | 统一 schema 必须覆盖点符号、线型、文本，并提供旧参数转换 |
| OL 超过 5000 要素自动进入 WebGL，使用硬编码默认样式，未生成标签伴随层 | `ol/layer/composables/useCreateManagedVectorLayer.ts:9`、`:192`、`:202` | 能力按实际渲染路径判断，不能只按“OL 支持”判断 |
| OL 原始样式 WeakMap 优先于图层样式；修改图层未更新该备份 | `useCreateManagedVectorLayer.ts:141`；`useManagedLayerStyle.ts:236`；`useUserLayerActions.ts:379`、`:407` | 明确保留来源与用户覆盖的顺序，解决设置被原样式压住的链路 |
| OL 高亮另找名称字段并自行生成文字 | `ol/layer/feature/useManagedFeatureHighlight.ts:28`、`:69`、`:117` | 高亮改为临时状态，受统一标签显隐约束 |
| OL 源样式对象不进入可移植快照 | `ol/layer/feature/useManagedFeatureSerialization.ts:42`、`:49`；`useManagedLayerRegistry.ts:243` | 保存中立表达文档；不能把 WeakMap 当持久化方案 |
| OL 测量使用 DOM Overlay；完成后重建提示时移除旧 tooltip | `ol/drawing/composables/useDrawMeasure.ts:156`、`:177`、`:282`、`:299` | 静态链路显示结果标签生命周期有断点，需实机复现；持久结果与临时提示分开持有 |
| Cesium 图层样式补丁也仅四个基础字段，元数据先写再下发 | `cesium/stores/cesiumLayers.ts:94`、`:554` | 扩展 schema 与操作结果，区分待回放和已应用 |
| Cesium 标签开关只修改已有 label，不创建属性字段标签 | `cesium/composables/dataImport/dataSourceDisplay.ts:294` | 标签服务应能从属性与几何锚点创建标签，显隐接口不承担创建 |
| Cesium 绘制图层关开/重建标签不回放独立 labelVisible | `cesium/composables/draw/drawHandleRegistry.ts:138`、`:381`、`:408` | 从可序列化意图重新合成显隐，不直接将所有子对象 show 赋相同值 |
| Cesium 单条绘制样式每次从全局参数加增量构造，没有合并该条历史补丁 | `cesium/composables/draw/drawHandleRegistry.ts:203`、`:576` | 服务解析完整有效配置后下发，连续修改线宽/颜色不能重置前次定制 |
| Cesium 测量已优化，但预览、成品、路线分别硬编码文字参数 | `cesium/composables/draw/drawEntityFactory.ts:144`、`:466`；`useCesiumDrawMeasure.ts:373`；`useCesiumRouteRendering.ts:183` | 抽出角色预设，保留已有成熟效果作为起点 |
| Cesium 导入使用随机批次色、固定 markerSize | `cesium/composables/dataImport/loaders/utils.ts:30`；`geojsonLoader.ts:223` | 无来源样式时使用确定性配色；保留来源配置优先级 |
| Cesium tileset 材质模式与 opacity 已有合成器 | `cesium/composables/dataImport/dataSourceDisplay.ts:33`–`:67` | 应复用，不能按陈旧注释认定“最后操作覆盖”仍是当前实现 |

上表短路径均相对 `frontend/src/domains/`；行号随并行开发可能变化，实施前按函数名重新定位。

需优先回归的风险：`dataSourceDisplay.ts:287` 改样式后使颜色快照失效，但是否立即重新应用当前图层 opacity 需实机确认；不能把该风险写成已经复现的缺陷。现有 TODO 还记录全局测量设置重置单条标签开关、图形改色连带修改标签颜色，见[滚动规划](bugfix-optimization-plan.md)相关条目，本方案统一承接，避免重复修补。

### 3.1 增补审计：12 处已定位核心缺陷与跨域缺口

| # | 域 | 缺陷 / 缺口 | 代码位置 | 影响 |
|---|---|---|---|---|
| 1 | Cesium | 导入点图层换色失效（No-Op） | `dataSourceDisplay.ts:235-281` | GeoJSON/SHP/KML 点为 `BillboardGraphics`，仅改 `point.color` 不碰 `billboard.color` |
| 2 | Cesium | 贴地多边形 `polygon.outline` 无效 | `dataSourceDisplay.ts:242-249`、`drawPolygon.ts:356-360` | `GroundPrimitive` 不渲染 `polygon.outline*`，需派生同 owner 闭环 `Polyline` |
| 3 | Cesium | GeoJSON 拉伸高度与贴地 watcher 竞态 | `geojsonLoader.ts:242` vs `utils.ts:214` | `extrudePolygonsByHeight` 后入列触发 `forceDataSourceClampToGround` 抹掉 `height` |
| 4 | Cesium | `route` 图层在 TOC 适配器断链 | `cesiumLayers.ts:155-159` vs `useCesiumLayerAdapter.ts:402-431` | 声明支持样式/标注但未分发给 `routeFeature`（且调了不存在的 `getShapesById`） |
| 5 | Cesium | 地形遮挡与非法字段 | `useCesiumSceneFacade.ts:382-402`、`shpLoader.ts:72-90`、`drawPolygon.ts:166-179` | 逆地理编码点/字、SHP 点缺 `disableDepthTestDistance`；航线标签传非法 `clampToGround` 且缺 `FILL_AND_OUTLINE` |
| 6 | OL | 模板 ID 完全错配 | `useStyleEditor.ts:37-55` vs `mapStyles.ts:17-46` | 面板发 `eco_forest` 等 10 ID，OL 只认 4 个旧 ID，静默 return |
| 7 | OL | `originalFeatureStyles` 压死 TOC 改色 | `useManagedLayerStyle.ts:236-244`、`useUserLayerActions.ts:379-414` | `setUserLayerStyle` 未清理 WeakMap 与 `styleParams`，KML/绘制图层改色无效 |
| 8 | OL | 点标注压圆心 & 全局无 `declutter` | `useManagedLayerStyle.ts:91-106`、`useCreateManagedVectorLayer.ts:215` | `offsetY: 0` 压圆心；除 MVT 外向量标注层未开 `declutter: true`；`'draw'` 组被排除出标注开关 |
| 9 | OL | 每帧分配 `Style` + `hexToRgba` NaN + 误杀 Overlay | `DistrictManager.ts:248-292`、`useRouteStepStyles.ts:72-107`、`useDrawMeasure.ts:372` | 行政区/公交站每帧 `new Style`；`#fff` 产出 `NaN`；清测量 `getOverlays().clear()` 误删全图 Overlay |
| 10 | Common | `kmlStyleParser.ts` 跨域耦合 OL | `common/data-import/parsers/kmlStyleParser.ts:15` | 位于 `common` 却直接 `import ... from 'ol/style'`，且未解析 `<LabelStyle>` |
| 11 | Common | 样式分发绕过 `unifiedActionRouter` & 2D→3D 丢样式 | `useHomeTocAndAttributeActions.ts:419-439, 606-638` | 4 路 emit 直连容器；`import-to-3d` 仅导裸 GeoJSON 丢失全部样式与标注 |
| 12 | Common | AI Agent 零样式/标注工具 | `MapCommandBus.ts:17-37`、`agentToolsSchema.ts` | Agent 无法通过对话设置图层符号化或开关标注 |

## 4. 候选方案比较

| 方案 | 优点 | 代价与限制 | 结论 |
|---|---|---|---|
| 各工具继续补参数和默认值 | 局部改善快 | 继续重复、覆盖与持久化问题不消失 | 只用于迁移期间兼容 |
| 封装一个直接操作两引擎的大型工具类 | 表面调用统一 | 容易混入 SDK、数据源管理和 UI，破坏领域边界，长期难维护 | 不采用 |
| 全量使用 Mapbox Style / SLD 作为系统协议 | 有生态与现成格式 | Cesium 无同等执行器；测量状态、Entity 高程语义仍需自建；首期转换成本高 | 保留将来导入导出子集 |
| **中立表达协议 + 样式解析 + 分引擎编译 + 既有注册接缝** | 统一语义、可测试、可渐进迁移，差异可诊断 | 需要明确覆盖顺序、能力矩阵与版本迁移 | **推荐** |

第一期不新增依赖。现有 OL、Cesium、Vue/Pinia 足以完成基础能力；`ol-mapbox-style` 继续服务已有底图链路，不扩为 Cesium 总协议。

## 5. 架构与职责

```mermaid
flowchart TB
    subgraph Consumers[调用方]
        UI[TOC / 属性与样式面板]
        Tools[绘制 / 测量 / 选择与编辑]
        Data[导入 / 查询 / 分析 / 路线]
    end
    subgraph Common[common：只依赖中立协议]
        API[PresentationService：读写 / 预览 / 校验 / 操作结果]
        Spec[StyleDocument + LabelSpec + RendererSpec]
        Resolve[解析器：来源基线 / 预设 / 覆盖 / 状态]
        Profiles[角色预设与地图表达令牌]
        Meta[按数据集保存表达元数据与 revision]
        Port[PresentationPort 注册表：按场景实例寻址]
    end
    subgraph OL[ol 域]
        OC[Canvas / WebGL 编译器]
        OLLabel[Canvas 标签伴随层]
        OLManaged[现有托管图层注册与生命周期]
    end
    subgraph Cesium[cesium 域]
        CC[Entity 编译器与受限 Tiles 样式适配]
        CL[Label / 派生描边对象]
        CD[现有 loadedDataSources / draw registry / groundPlacement]
    end
    UI --> API
    Tools --> API
    Data --> API
    API --> Spec
    API --> Resolve
    Profiles --> Resolve
    Meta <--> API
    Resolve --> Port
    OC -.注册能力与处理器.-> Port
    CC -.注册能力与处理器.-> Port
    Port --> OC --> OLManaged
    OC --> OLLabel --> OLManaged
    Port --> CC --> CD
    CC --> CL --> CD
```

以上模块均为拟建职责，并非当前新增文件。`common` 不 import `@ol/*`、`@cesium-domain/*` 或任一 SDK 类；两个引擎互不 import。装配在现有引擎域入口与 app 编排层完成。引擎 SDK 对象留在各域的 Map/WeakMap，绝不进入 Pinia 的深响应式 state。

表达服务不接管几何绘制、测量计算、投影转换、数据导入解析、TOC 树和 groundPlacement 的职责。现有加载器**先注册数据源**，随后绑定表达；服务只记录绑定及渲染部件所有权。标签层、辅助描边、选择态对象是原图层的内部渲染部件，跟随 owner 显隐、定位和移除，不重复注册成独立业务数据。

建议模块落点（均为拟建，具体拆分以单一职责为准）：

| 位置 | 职责 |
|---|---|
| `common/portrayal/types.ts`、`contracts.ts` | JSON 表达类型、目标引用、能力、操作结果、端口契约 |
| `common/portrayal/utils/` | 校验、默认值解析、补丁合并、规则求值、旧版本迁移等纯函数 |
| `common/portrayal/presets/` | 角色预设与地图表达令牌；**HD Canvas 符号工坊 `SymbolForge`**（DPR=2、LRU 缓存，产出水滴针/徽标/几何标记/胶囊标牌供双引擎共享消费） |
| `common/portrayal/services/` | 端口注册、表达事务、预览会话、序列化入口；**样式/标注分发收敛进 `unifiedActionRouter`** |
| `common/portrayal/stores/` | 可序列化表达文档与 revision，通过 action 维护 |
| `common/portrayal/composables/` | 面板读取、能力驱动控件、预览/应用/取消编排 |
| `ol/services/portrayal/` | Canvas/WebGL 编译、标签布局、现有托管层桥接 |
| `cesium/services/portrayal/` | Entity/受限 Tiles 编译、标签锚点、派生对象及清理 |

新增逻辑一律 `.ts`；不向巨型容器堆业务逻辑。`IMapEngineAdapter` 保持地图基础动作职责，表达使用独立端口；沿用其 active engine 信息，但**不仅用 active engine 寻址**，避免后台异步任务命中切换后的场景。

## 6. 协议草案与调用方式

下列 TypeScript 仅展示拟议公共契约，尚未编译或实现，不是已存在的 API。

```ts
type TargetRef = {
  sceneId: string;
  engine: 'openlayers' | 'cesium';
  layerId: string;        // 内部稳定 ID；TOC 前缀在边界转换
  featureId?: string;    // 复用现有 FeatureKey 约定
};

interface StyleDocument {
  schemaVersion: 1;
  preset: { id: string; version: number; mode: 'follow' | 'pinned' };
  sourcePolicy: 'preserve' | 'merge' | 'replace';
  renderer: RendererSpec;
  symbolOverrides: SymbolPatch;
  label: LabelPatch;
  featureOverrides: Record<string, PresentationOverride>;
  extensions?: { ol?: OlExtension; cesium?: CesiumExtension };
}

interface PresentationApi {
  getCapabilities(target: TargetRef): TargetCapabilities;
  getPresentation(target: TargetRef): PresentationSnapshot;
  updatePresentation(request: UpdatePresentationRequest): Promise<ApplyResult>;
  setLabelVisibility(target: TargetRef, value: 'inherit' | 'on' | 'off'): Promise<ApplyResult>;
  setFeatureState(target: TargetRef, state: FeatureVisualState): void;
  beginPreview(target: TargetRef): PreviewSession;
}
```

`RendererSpec`、`LabelSpec/LabelPatch`、`PresentationOverride` 等在实施阶段定义为明确的可辨识联合类型，拒绝靠 `any` 或任意 JS 函数穿透引擎。`StyleDocument` 保存配置意图，**不保存补齐默认值后的完整 resolved spec**：`renderer` 保存选中的渲染规则及显式参数，`symbolOverrides` 和 `label` 是图层级稀疏覆盖，省略字段继续继承；`featureOverrides` 保存要素级稀疏覆盖。`getPresentation` 分别返回原文档和只读有效值，UI 只提交用户实际修改的字段，防止读出默认值再全量写回使 `follow` 失效。目标协议至少包含：

| 类别 | 建议字段与语义 |
|---|---|
| 点符号 | circle/规则形状/icon；尺寸、填充、描边、锚点、旋转、位移；复合 marker 后续扩展 |
| 线符号 | 多层 stroke（如道路外衬线+主线）、颜色、宽度、线帽/连接、实/虚线、箭头与端点语义 |
| 面符号 | fill、opacity、外/内环描边；纹理/斜线填充列扩展能力；不能默认假定 Cesium 全支持 |
| 文本 | 字段/安全表达式、空值策略、格式、font、size、weight、fill、halo、背景、padding、offset、anchor、placement、优先级、密度预算、尺度/距离、遮挡策略 |
| 渲染器 | 首期 single；后续 unique-value、class-breaks、ordered-rules；都需要明确 default symbol |
| 状态 | hover、selected、editing、sketch、invalid；独立临时配置，不持久化当前选中状态 |
| 来源与扩展 | 保留来源可识别样式、中立化映射诊断；Cesium 高程、距离衰减等在显式扩展里，不污染共享字段 |

单位统一为 CSS px（符号尺寸、文字和偏移）、米（地面长度、距离和高程）、角度 degree（协议层；适配器转引擎单位），颜色序列化用经过校验的 RGBA。`point.sizePx` 定义为直径，旧 `pointRadius` 转换时乘 2。偏移明确屏幕 x 向右、y 向下，角度明确正方向和参考轴。虚线先提供 `solid/dash/dot/dash-dot` 语义预设，自定义数组按能力处理，不能将 OL 数组直接等同 Cesium 的 16 位 dashPattern。

文字来源至少有三种：属性字段、业务提供的测量格式化值、用户注记文本。测量数值及单位仍由测量模块维护，表达层只控制格式和显示；切换外观不能改变测量算法、精度与结果。

锚点也属于契约：点按符号外缘偏移；线提供长度中点/端点或二维沿线候选；面采用位于面内的点，不能简单取包围盒中心而落在孔洞或面外。MultiGeometry 明确按整体或分部件标注、重复抑制及每要素数量上限。候选位置由引擎适配器复用既有几何能力计算，不在 UI 重做投影。三维锚点遵守原高程/贴地权威入口，几何或地形变化时失效重算。

用户独立注记需要独立的可序列化记录（稳定 ID、owner、WGS-84 空间锚点、文本、表达配置），通过现有绘制/数据源注册入 TOC；它不依赖某个属性字段是否存在。屏幕像素偏移与空间锚点分开存储，避免缩放后位置错误。富 HTML 注记、引线和手工避让编辑器不纳入首期。

操作结果需要 `applied / queued / rejected` 主状态、`native / emulated` 字段能力、实际应用值、字段诊断和 revision。未知目标、场景未就绪、字段无效、版本冲突、能力不足必须返回明确 code。已有图层操作 `LayerActionResult` 可做边界兼容，不可将内部失败吞成 `true`。

调用示意：先读取目标配置与能力，再提交基于该 revision 的补丁；例如对绘制面修改 fill，对文字单独修改 halo/field。**省略字段表示不修改，显式 reset 表示删除覆盖并重新继承**；`false`、`0`、空字符串不能被 truthy 判断误当成缺省。颜色表单的百分比只在 UI 边界转换，不进入持久协议。

## 7. 样式解析、透明度及显隐规则

### 7.1 基础样式及覆盖

解析分两步，不能靠反复修改引擎当前颜色叠加：

1. 根据角色预设得到缺省值，套用来源可识别表达作为基线；没有来源值才用预设补齐。
2. 依 `sourcePolicy`、渲染规则、图层显式覆盖、要素显式覆盖解析基础样式，最后叠加临时状态。

策略定义：`preserve` 保持来源外观，图层公共 opacity/visibility 仍生效；用户提交外观修改时 UI 必须转换为 `merge` 或明确告知来源保护。`merge` 仅以显式字段覆盖来源，未配置字段保留；`replace` 用用户 renderer/preset 整体替换来源表达，但保留原始来源便于恢复。来源不能永远压过用户已选择的覆盖策略。

状态叠加只改其声明的字段。退出选中状态后重新解析**当前**基础样式，不能恢复旧对象快照，避免选中期间改色在取消选择后丢失。高亮默认只强调图形，不自行打开被用户关闭的文字。

预设引用带版本：`follow` 随预设升级，仅影响继承字段；`pinned` 保持引用版本。显式颜色不会随着 UI 主题变化。地图表达令牌独立于 CSS 面板令牌，由中立主题描述提供浅色底图/影像底图的配方，避免 Canvas/Cesium 读取 CSS 字符串失败。

### 7.2 透明度

对单一最终样式，颜色基线 alpha 在解析后只计算一次：

`最终 alpha = 已解析符号 alpha × 要素 opacity × 图层 opacity × 父级 opacity`

没有某一层 opacity 时按 1 计算。来源 alpha 已包含在“已解析符号 alpha”中，不重复乘。标签默认跟随图层/要素 opacity，允许明确配置独立策略。修改 opacity 的多次往返必须始终从基线重算；改颜色、材质或重新编译后重新应用当前 opacity。已存在的 tileset mode+alpha 合成器保留为目标适配实现。

上式描述最终像素的**合成语义**，不是要求把所有因子写进材质。适配器负责分配因子：OL 已通过 `layer.setOpacity` / group opacity 应用的图层、父级因子，不再烘焙进 Style alpha；Cesium 的 DataSource/Entity/tileset 则按各自通道组合。标签伴随层与几何层接收同一 owner 意图，但各自只应用一次。同一个因子只能在一个渲染位置生效，禁止服务先乘一次、旧显示模块再乘一次。

时间动态材质、CZML Property、自定义 shader 不得通过取当前时刻的值就永久转成常量；保留原生动态通道，支持的覆盖通过包装/组合实现，无法支持则反馈限制，不能破坏时间轴后宣称统一。

### 7.3 标注显隐与分类

有效标签可见 = owner 图层可见 ∧ 要素可见 ∧ 解析后的标签开关 ∧ 角色总开关 ∧ 时间/尺度条件 ∧ 布局结果 ∧ 引擎遮挡策略。

标签开关在预设→图层→要素/测量结果层级按最近显式值解析，`inherit/on/off` 三态。角色总开关可临时隐藏全部测量结果，重新开启时回放各结果覆盖，**不改写单条 off**。内容更新、重测和刷新标签也必须回放该状态。

三类文本不能混成一个总开关：**业务字段标签、用户独立注记、测量结果标签**。底图注记又是另一类：栅格瓦片中已经烘焙的文字无法逐要素隐藏，只有供应商提供分离注记层时才能整体切换；矢量底图样式由现有底图链路管理。

尺度条件优先复用 `common/utils/viewScale` 的 canonical 转换；不直接用 OL zoom 对比 Cesium camera height。三维倾斜视图尺度随位置变化，公共尺度门限按约定参考点近似，精确可见距离由 Cesium 原生条件另行限制并暴露差异。

## 8. 更新事务、生命周期与持久化

```mermaid
sequenceDiagram
    participant Caller as TOC / 绘制 / 导入调用方
    participant S as PresentationService
    participant P as 引擎表达端口
    participant R as 已注册图层及内部部件
    participant M as 表达元数据
    Caller->>S: target + patch + expectedRevision
    S->>S: schema / 能力 / 覆盖 / revision 校验
    S->>P: prepare(resolvedSpec, sceneEpoch)
    P-->>S: 编译计划与诊断
    alt 可应用
        S->>P: apply(plan)
        P->>R: 差量更新符号和标签
        P-->>S: 成功与实际值
        S->>M: action 提交文档与新 revision
        S-->>Caller: applied + diagnostics
    else 目标或能力不满足
        S-->>Caller: rejected + 具体字段原因
    end
```

失败时保留旧已应用配置；一次操作涉及多部件时由适配器补偿恢复，并在恢复失败时报告真实状态。需要在场景未挂载时保存设置，必须显式进入 `queued`，记录 desiredRevision/appliedRevision，挂载后按文档回放，不能假称场景已经改变。快速拖动颜色滑块合并渲染更新，但提交 revision 和用户撤销边界明确。

同一逻辑数据集的写事务串行执行，校验到提交覆盖整个事务；异步 `prepare` 返回后、`apply` 前以及提交前重检 revision、sceneEpoch 与目标是否存在。并发用户补丁按其 expectedRevision 返回冲突，不能后完成者悄悄覆盖先完成者。已被新请求替代或场景销毁的旧任务只丢弃其资源，不恢复旧快照；补偿也只能作用于仍由本事务持有的 appliedRevision，避免回滚较新的成功修改。

预览使用独立 session：应用前不覆盖 committed 文档；取消重算当前 committed 文档；场景切换、图层删除或 revision 冲突终止预览。图标加载等异步结果携带 `sceneEpoch + layerId + styleRevision`，过期结果丢弃，不能在已删除图层上复活标签。

引擎切换只在两个已绑定的数据呈现之间回放同一份表达文档。**本项目目前不能假设所有 OL 数据天然已复制到 Cesium**；数据跨引擎加载、同一逻辑 datasetId 与引擎 layerId 的映射由现有导入/注册链路提供，无几何对应关系时明确提示“该数据尚未在此场景加载”，不偷偷重建数据层。

持久化扩展现有图层快照：保存 `schemaVersion`、预设引用、renderer/label、featureOverrides、可识别 source-style sidecar、来源诊断以及稳定 featureId。旧 `styleConfig`、`styleParams`、`labelVisible` 经迁移器读入，首期保留旧读兼容，禁止一次性删除旧字段。GeoJSON 标准本身不承载完整渲染协议：通用数据导出与项目表达配置分开，项目导出可带 sidecar；KML/CZML 原始表达保留并记录转换损失。缺少原始文件/稳定 ID 的历史记录无法凭空恢复，应保留兼容外观并提示限制。

测量结果分层交付：P2 负责当前场景/会话内的成品所有权和标签意图；P3 为项目快照保存几何、测量类型、原始数值、单位/格式设置、标签覆盖及对应表达文档，恢复时仍经原测量/注册模块重建。**仅保存 StyleDocument 不能恢复测量结果本身**。不在本轮新增账户云同步或跨设备数据库；普通页面刷新只有在项目快照/既有持久化入口已接入时才能恢复，不宣称当前 reset 流程天然支持。

删除图层时清理所属标签、辅助线、图标资源、缓存与事件监听；清某个测量结果只清其 owner，不再全局移除所有 Overlay。重复绑定/回放保持幂等，不重复注册 TOC 和查询源。

## 9. 双引擎能力矩阵与边界

以下为拟议策略，`模拟` 必须经过视觉和性能验收后才对 UI 开放；`原生` 也需实现编译与参数校验。

| 能力 | OL Canvas | OL WebGL | Cesium Entity | 处理策略 |
|---|---|---|---|---|
| 基础点、线、面颜色/尺寸 | 原生 | 独立 flat-style 编译 | 原生，按 geometry 类型 | 不共用 SDK Style 对象 |
| 复合线/外衬线 | 多 Style 原生 | 按实际 flat style 子集确认 | 多 polyline 模拟 | 共享 owner，预算限制部件数 |
| 面宽描边与孔洞 | 原生 | 按能力验证 | Windows `outlineWidth` 有限制 | 必要时外环/内环派生 polyline，跟随高程与显隐 |
| 文本字体、光晕、背景、偏移 | 原生，部分仅点布局 | WebGL 文本不支持 | 原生 LabelGraphics | WebGL 配 Canvas 标签伴随层及数量预算 |
| 沿线排字/重复文字 | Text 原生 | 伴随 Canvas | 无对应基础 LabelGraphics 能力 | 首期仅单锚点标签或拒绝该 placement，反馈差异 |
| 标注碰撞避让 | declutter 分组/顺序 | 伴随层实现 | 无等价通用内置系统 | 首期距离、预算与优先级过滤；全局屏幕布局另立阶段 |
| 聚类 | 专用 cluster source | 另行评估 | EntityCluster | 与避让分别命名、配置和验收 |
| 虚线 | dash array | 支持子集确认 | dashLength + bit pattern | 共享语义预设，自定义不可保证无损 |
| 屏幕/距离控制 | resolution/scale | 渲染路径适配 | distanceDisplayCondition/NearFarScalar | 统一意图，保留距离扩展 |
| 排序 | layer/style zIndex + renderOrder | 不等同 Canvas | 深度与部分 ground zIndex | 不暴露一个虚假的全局 zIndex |
| 贴地/高程/遮挡 | 地图平面语义 | 地图平面语义 | 原生但有组合限制 | 复用 groundPlacement；默认不全局穿透地形 |

其它目标单独处理：

- **3D Tiles**：先复用现有颜色/显隐/材质模式/opacity 合成；按 feature metadata 支持条件样式。普通建筑 tileset 不承诺通用 `labelText`，需要可用属性与空间锚点后生成独立归属标签；官方相关字段只针对实验性 Vector tile 点特征。
- **WMS/WMTS/ArcGIS MapServer**：图片中的符号和标签由服务器决定；接口只暴露服务实际支持的 style/styleName 等能力。没有服务端支持就不能提供本地逐要素符号编辑。FeatureServer/WFS 获取要素后才能走矢量表达。
- **MVT/矢量底图**：沿用现有 `ol-mapbox-style`/styleGroup，后续通过桥接读取/提交支持的子集；不为统一而第一期替换完整底图样式。
- **栅格**：颜色拉伸、色带、NoData 是栅格 renderer 子域，沿用现有实现。统一服务可提供能力入口，但不是把栅格伪装成面符号。
- **glTF、动态 CZML、粒子、特效与自定义 shader**：保留专用呈现通道；仅把确实支持的 opacity/visibility/label 等纳入共同接口。

## 10. 默认视觉配方与编辑体验

需要先规定视觉角色，再统一代码。建议以下作为首批评审起点，数值属于**待实机验收的设计值**：

| 角色 | 默认配方 |
|---|---|
| 普通点 | 直径 10px、1.5px 高对比描边；图标按指定锚点缩放，避免默认大头针遮图 |
| 普通线 | 2px 主线；影像底图按需增加 1–2px 外衬线；虚线和箭头仅在有语义时启用 |
| 普通面 | 填充 alpha 0.18–0.30、1.5px 边界，保证底图内容可辨 |
| 字段标签 | 13px 中等字重、2–3px 对比 halo、点符号外偏移；空值不显示，长文省略/换行策略明确 |
| 测量结果 | 13px、稳定单位格式、适量背景与 padding；绘制中提示弱于最终结果，数值随模块更新 |
| 选中/编辑 | 通过线宽、外衬/控制点和状态色表达；不只靠颜色区分，不擅自增加文字 |
| 导入无样式 | 按稳定 datasetId/分类键确定颜色，相同输入重复导入保持配色可预测 |

中文 font fallback 必须覆盖本机常见中文字体与 sans-serif；加载完成后才截取视觉基线。标签不以全部设置 `disableDepthTestDistance=Infinity` 解决可见性，允许仅选中项临时提高可读性；深度测试、贴地和距离衰减分别配置。

TOC 原样式页签演进为“符号 / 标注 / 规则”三个配置区，仍是一个入口。切换目标先读其真实配置和能力，不能把默认表单反写目标；多选时显示 mixed 态。提供预览、应用、取消、恢复来源、恢复默认，明确作用于整层/选中要素/以后新建图形。后两者不能悄悄互相覆盖。

新增控件遵守现有 `UiDialog`、`ThemedSelect`、Lucide、UI 令牌和 `pointer: coarse` ≥40px 触达目标；移动面板 `min-width: 0`。样式 swatch 和图例由同一 resolved spec 生成，先做小型预览，完整图例布局后续扩展。

## 11. 分阶段迁移与可交付范围

每阶段先完成文档、再落代码、门禁、实机验收；L3 实施须获本方案批准。以下工期是**单人有效开发日粗估，未实测，不含外部图源等待和全局三维避让专项**。

| 阶段 | 范围与迁移接缝 | 独立交付与退出条件 | 粗估 |
|---|---|---|---|
| P0 契约与基线 | 固定 schema、单位、覆盖、能力、目标 ID、source policy；建立中立 presets/resolver、旧四/五字段迁移、**HD Canvas `SymbolForge`**；采集测试样例及当前画面 | 纯函数与 `SymbolForge` 单元测试通过，字段与接口可评审；不迁移所有消费者 | 1–2 日 |
| P1-A OL 闭环与 TOC 面板 | OL 托管样式漏斗（LRU 缓存、`declutter: true`、点外偏移）；修复 `originalFeatureStyles` 压色、模板 ID 错配、`'draw'` 标注开关；TOC 样式页签升级「符号/标注」并支持回填与 `unifiedActionRouter` 分发 | 2D 点线面经统一 API 编辑生效；关闭文字不受高亮影响；失败可见 | 2–3 日 |
| P1-B Cesium 闭环与缺陷修复 | Cesium `CesiumPortrayalPort`、共享 Material 池、贴地多边形派生描边线、动态属性标注；修复导入点 `billboard.color` 换色、拉伸与贴地竞态、`route` 断链、地形遮挡缺口 | 3D 点线面与属性标注经统一 API 编辑生效；不破坏现有显隐/透明度/定位/移除与 3D Tiles 合成 | 2–3 日 |
| P2 绘制/测量/交互 | drawingToolRegistry、drawEntityFactory、预览与成品参数迁移；测量结果持久注册；临时 Overlay 单独持有（禁 `getOverlays().clear()`）；状态组合与逐结果开关 | 完成/编辑/重测/全局开关/取消选择不丢外观或标签意图；现有高级绘制无回退 | 3–5 日 |
| P3 导入、恢复与大数据 | **`kmlStyleParser` 剥离 `ol/style` 改为中立输出** + GeoJSON simplestyle；**2D→3D `import-to-3d` 携带 `StyleDocument`**；项目快照恢复；WebGL 编译+有预算的 Canvas 标签 | 5000 阈值前后样式语义不突变；`common->ol` 零泄漏；来源保留/覆盖/恢复可验 | 3–5 日 |
| P4 规则、专题与 Agent 接入 | unique/class-break/规则、安全表达式、基于 `SymbolForge` 的紧凑图例；路线（含 3D 步行虚线）、查询、行政区与分析结果；3D Tiles ENU 高度渐变；**`MapCommandBus` / `AGENT_TOOLS` 新增双引擎 `set_layer_style` & `set_layer_label`** | 同一字段分类在支持的目标一致；主要业务入口无独立基础样式组装；AI 对话可控图样式与标注 | 4–7 日 |
| P5 可选专项 | 三维全局标签布局、纹理填充、复杂复合符号、海量密集标签/SLD或Mapbox子集转换 | 另有数据规模、质量目标、性能基线与方案，不阻塞 P0–P4 | 另估 |

原建议先实施 P0–P1；用户现已授权全部主线，P0–P4 已按领域并行推进。14–24 日仅为原设计估算，实际实现与验证以日志为准。

兼容策略是把旧入口变为薄转发，按模块逐批迁移；保留旧读与旧预设，在新路径不满足必要能力时明确拒绝/回退已标记的兼容路径。不能因为存在兼容路径就允许新组件继续复制 SDK 基础样式。删除旧实现前先列文件范围，取得对应授权，不顺手清理其它模块。

## 12. 性能与资源策略

- 静态符号按文档 revision、renderer 分支、状态、渲染路径、主题/profile 版本缓存；文字缓存还包含文本、font、halo、背景、布局和尺度桶，不能仅按文本键缓存。可变 SDK 对象不可跨要素误共享污染。
- 不在每帧/每次样式函数调用里重复 clone、创建字体背景或解析颜色；字段依赖改变才使相应结果失效。文字内容过多时限制缓存容量，图层删除显式释放 Map、GPU/图片资源和监听器。
- 大数据几何与文字独立预算；标签候选先按视口/尺度/重要性裁剪，再布局。WebGL 标签伴随层不能无条件复制全量几何，也不能假定 10 万标签可读。
- Cesium 静态表达使用常量属性和差量更新，批量更新合理 suspend/resume collection events；`requestRender` 在确有场景变化时触发，不为样式服务新增常驻每帧刷新。动态 Property 保留原时间更新逻辑。
- 图标 URL 通过既有资源加载链，校验协议与尺寸，处理 CORS/失效/回收；不接受任意 HTML 标签内容。表达式只允许有限的 get/literal/比较/逻辑/match/数值分段/格式化，限制深度和输出长度，不使用 `eval/new Function`。

正式预算在 P0 采集指定设备基线后冻结。初始验收目标：同设备相同视图下，1k 要素普通样式更新 p95 <100ms；10k 简单要素更新 p95 <300ms；静态相机无持续编译；连续20次挂载/移除无持续增长的资源持有。以上是**目标，当前未实测**。记录编译/应用分段耗时、首个有效画面、帧时间、候选/显示标签数、内存与派生部件数；未达标需调整预算或能力声明，不能仅报告平均 FPS。

## 13. 验收与测试矩阵

本节是后续实施测试计划，本轮仅执行文档/配置门禁，不代表下面测试已通过。

| 类别 | 关键用例与预期 |
|---|---|
| 解析纯函数 | source preserve/merge/replace；0/false/null/reset；预设 follow/pinned；单值、分类缺值、分段边界；多次 opacity 往返不衰减；稀疏覆盖不固化继承值 |
| 适配契约 | 目标不存在/未就绪/过期/类型不支持返回真实结果；应用失败不提交已应用 revision；同revision并发请求不丢更新；异步prepare后删除/切场景不写回；旧任务取消不回滚新修改 |
| 图形覆盖 | Point/MultiPoint、Line/MultiLine、Polygon/MultiPolygon（含孔洞）；图标、虚线、外衬、多层、混合几何；不支持的高程/纹理组合明确诊断 |
| 标注 | 中文、英文、长文本、空值、0、缺字段；字段改选不残留旧字；图形改色不改字色；关闭标签后 hover/select/edit 不重新打开 |
| 测量 | 距离/面积结果保留；单条 off 经全局 off→on、重测、选中恢复仍 off；临时 tooltip 不成为永久标签；清测量不移除其它 Overlay |
| 导入 | 无样式 GeoJSON/SHP、simplestyle、KML inline/StyleMap/icon；保留/覆盖/恢复；不支持节点有记录；CZML 动态值不被常量化 |
| 透明度 | opacity=.5→改色→改文字→重建→opacity=1；与 source alpha、父级opacity组合正确且每因子只乘一次；标签伴随层不重复衰减；tiles 模式切换/恢复基线正常 |
| 持久化 | 旧记录迁移、新文档 round-trip、无效/未来 schema 拒绝或只读保留；稳定 featureId；OL→Cesium→OL 在已绑定数据上保留语义 |
| 大数据 | 4999/5000/5001/10k/100k 点线面按目标能力测试；可见标签预算；WebGL与Canvas切换后不出现默认颜色突变 |
| 生命周期 | 预览取消/图层删除/场景销毁/异步图标晚到/反复切换；标签、描边与主对象共同显隐移除；无重复 TOC |
| 实机视觉 | Windows Chrome/Edge 检查面宽描边；浅色/深色影像；2D缩放与3D俯视/倾斜/贴地/遮挡；触屏布局、iOS Safari 真机 |

单元测试围绕覆盖规则、迁移、事务和资源所有权等真实不变量；适配器集成测试验证实际 SDK 对象与注册结果，不仅检查“某函数被调用”。视觉回归使用固定数据、视口、字体、时间和地形状态的样例截图；GPU差异采取容差并人工确认可读性，验收标准是语义一致、可读、差异可解释。

实施门禁包含现有类型检查、相关 Vitest、`CheckStructureTree.py`、`CheckConfigRegistry.py`、`CheckDomainDeps.py`、`CheckDocumentation.py`；涉及组件时再跑 Vue 范式/UI 门禁，版本检查与红线自查按规范执行。持续构建与全量回归按阶段影响范围安排，不为纯文档改动谎报功能验证。

## 14. 风险、决策与批准范围

| 风险/决策 | 推荐处理 |
|---|---|
| 共用协议变成全部 SDK 的交集，能力退化 | 核心协议+受限扩展+按目标能力，保留 OL 已有高级绘制及 Cesium 动态通道 |
| 统一过程反而覆盖来源样式 | sourcePolicy 与基线可逆，迁移前保存样例，preserve 不暗中变 replace |
| 分散模块都可改材质导致再次互写 | 业务入口只交元数据；SDK写入集中到适配器；迁移结束后加领域/定向扫描约束 |
| 新服务与 TOC/LayerStore 两份状态漂移 | 表达文档单一权威，旧字段只做兼容投影；visible/opacity仍由既有owner管理，表达服务订阅其变化，不另起第二份真相 |
| 所有权、ID和引擎切换错配 | dataset→engine binding 显式维护，场景 epoch 隔离，沿用 FeatureKey与TOC边界常量 |
| 图标/复杂标签导致内存及GPU开销 | 有界缓存、候选预算、资源回收、P0性能基线；复杂布局单独评估 |

已确定的推荐决策：保留现有注册体系；新逻辑 TypeScript；不引入新依赖；首期不替换底图与栅格系统；保留来源/显式覆盖/状态分层；三维避让与复杂符号进入可选阶段。

用户已按 [Force_command §1、§3](../Force_command.md) 批准架构、Mermaid 与全部主线实施，不需要再次请求代码批准。后续待办是验证与明确列出的可选专项。

### 14.1 实施与验收收口

| 阶段 | 已实现 | 待验或边界 |
|---|---|---|
| P0 | 中立schema/预设接口、迁移/解析、安全表达式、能力、端口/事务、JSON；SymbolForge/模板由独立任务维护 | 模板审美、固定画面基线由模板任务与实机验收负责 |
| P1 | 双引擎编译/注册、TOC读回与编辑、KML来源、描边/动态Property、材质池、显隐/透明度 | 原生不支持沿线三维排字；相对地形宽描边返回诊断 |
| P2 | 绘制默认/成品分离、测量元数据/项目恢复、临时提示所有权、状态与单要素显隐 | 真正完成/重测/取消/编辑视觉链仍需实机 |
| P3 | KML中立解析与原生保真、2D→3D携带表达、项目codec、WebGL属性/Canvas文字与复杂符号回退 | 原生材质与格式扩展跨引擎只能保存支持子集；10k GPU与挂载移除内存趋势未实测 |
| P4 | 分类/分段/规则、图例、Agent双工具、行政区与路线缓存、ENU渐变、多选mixed编辑 | 3D Tiles继续既有模式合成，没有把不支持的Entity标签/任意规则伪装为通用能力；图例为基础色块 |
| P5 可选 | 已提供基础预算/屏幕避让与简单图案 | SLD/Mapbox子集转换、严格全局3D排版、海量复杂符号专项尚未实施，沿用原专项边界 |

浏览器工具曾因无法校验当前URL而停止，本会话没有绕过该检查。因此不能把脚本通过当成双引擎视觉、GPU或iOS真机验收完成；本方案保留“实施中”以便跟踪这部分验收。

## 15. 官方资料（本轮核验）

| 来源 | 支撑结论 |
|---|---|
| [OL VectorLayer](https://openlayers.org/en/latest/apidoc/module-ol_layer_Vector-VectorLayer.html)、[Style](https://openlayers.org/en/latest/apidoc/module-ol_style_Style-Style.html) | 样式函数、renderOrder、declutter分组和排序 |
| [OL Text](https://openlayers.org/en/latest/apidoc/module-ol_style_Text-Text.html) | 光晕/背景、沿线 placement/repeat 及 point background 的限制 |
| [OL FlatStyle](https://openlayers.org/en/latest/apidoc/module-ol_style_flat.html) | Canvas/WebGL样式边界；WebGL不支持text style |
| [OL KML](https://openlayers.org/en/latest/apidoc/module-ol_format_KML-KML.html) | extractStyles/showPointNames及格式支持 |
| [Cesium LabelGraphics](https://cesium.com/learn/cesiumjs/ref-doc/LabelGraphics.html) | font/outline/background/offset、高程与距离/深度测试 |
| [Cesium EntityCluster](https://cesium.com/learn/cesiumjs/ref-doc/EntityCluster.html) | 聚类行为与范围，不等于通用标注排布 |
| [Cesium PolylineGraphics](https://cesium.com/learn/cesiumjs/ref-doc/PolylineGraphics.html)、[PolylineDashMaterialProperty](https://cesium.com/learn/cesiumjs/ref-doc/PolylineDashMaterialProperty.html) | 像素线宽、贴地zIndex和16位虚线模式 |
| [Cesium PolygonGraphics](https://cesium.com/learn/cesiumjs/ref-doc/PolygonGraphics.html) | Windows忽略outlineWidth等平台限制 |
| [Cesium GeoJsonDataSource](https://cesium.com/learn/cesiumjs/ref-doc/GeoJsonDataSource.html)、[KmlDataSource](https://cesium.com/learn/cesiumjs/ref-doc/KmlDataSource.html) | simplestyle、来源缺省样式、KML支持子集及unsupported事件 |
| [Cesium3DTileStyle](https://cesium.com/learn/cesiumjs/ref-doc/Cesium3DTileStyle.html) | color/show/pointSize规则与Vector tile标签实验性边界 |
