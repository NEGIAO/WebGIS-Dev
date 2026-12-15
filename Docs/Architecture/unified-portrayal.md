# 双引擎统一符号化与标注架构

> 现行实现。版本以[根 README](../../README.md)为准；[实施与验证记录](../LLM_record/26-12/2026-12-13/2026-12-13-unified-symbolization-labeling-implementation.md)。
>
> 默认模板视觉配方由独立模板任务维护，本架构规定调用协议、覆盖语义与资源所有权。KML/KMZ 默认保留文件表达，其它数据通过统一预设接入，避免业务组件自行创建基础样式。

## 模块关系与写入路径

```mermaid
flowchart TB
    U[TOC 符号/标注/规则编辑器] --> S[common/portrayal/service.ts]
    A[Agent set_layer_style / set_layer_label] --> S
    I[导入 / 绘制 / 测量 / 查询 / 路线] --> D[StyleDocument + 既有TOC记录]
    D --> S
    P[项目快照与跨引擎导入] --> S
    S --> R[校验 / presets / 安全规则 / resolver]
    R --> O[OL PresentationPort]
    R --> C[Cesium PresentationPort]
    O --> G[Canvas几何或WebGL属性]
    O --> L[共享source的Canvas文字层]
    C --> E[Entity编译 / 材质模板池 / 派生描边]
    C --> B[LabelGraphics + 场景标签预算]
    G --> TO[原OL图层注册与生命周期]
    L --> TO
    E --> TC[原DataSource / draw / route所有者]
    B --> TC
    T[3D Tiles材质模式/opacity合成器] --> TC
```

公共层不依赖 OL/Cesium，两个引擎互不导入。SDK 对象保留在引擎运行时，Pinia/项目文档只保存可序列化意图。图层身份复用原 TOC ID；伴随文字、外衬与描边由同一个 owner 管理，移除 owner 时统一清理。

派生对象不属于业务数据：属性表、数量与 GeoJSON/KML 导出均先经 `cesiumBusinessEntities` 过滤。表达桥还跟踪实际 EntityCollection 身份；重声明 CRS 等同 ID 集合替换必须解绑旧运行时、保留 committed 文档并重新编译，旧预览不得继续写入。

主要代码坐标：

| 职责 | 仓库路径（相对 frontend/src） |
|---|---|
| 协议、校验、合并、序列化 | `domains/common/portrayal/{types,documents}.ts` |
| 预设与来源/规则/覆盖解析 | `domains/common/portrayal/{presets,resolve,expressions}.ts` |
| 注册、事务、读回、预览与目标身份校验 | `domains/common/portrayal/service.ts` |
| 项目与独立注记 | `domains/common/portrayal/{project,annotations}.ts` |
| 编辑器与多选 | `domains/common/layer-tree/style/usePresentationEditor.ts`、`useBatchPresentationEditor.ts` |
| OL 唯一样式漏斗 | `domains/ol/layer/style/useManagedLayerStyle.ts` |
| OL 编译/注册/项目 | `domains/ol/services/portrayal/olPresentation*.ts` |
| Cesium Entity/标签/材质 | `domains/cesium/services/portrayal/cesiumEntityCompiler.ts`、`cesiumLabel*.ts`、`cesiumMaterialPool.ts` |
| Cesium 注册与项目 | `domains/cesium/services/portrayal/cesiumPresentationBridge.ts`、`cesiumProjectCodec.ts` |
| AI 工具与命令 | `domains/common/chat/agent/mapCommand/presentationCommands.ts` |

## 表达文档与优先级

`StyleDocument.schemaVersion=1`，保存预设引用、`sourcePolicy`、renderer、稀疏 symbol/label 覆盖、逐要素覆盖及便携来源 sidecar。读取有效值不会把所有默认值固化为覆盖。颜色中的 alpha 与 fill/strokeOpacity 相乘；CSS px 为点尺寸、描边与字号单位，距离为米，旋转为度。

解析顺序为：角色预设 → 来源（非 replace）→ renderer 分支 → 显式图层覆盖 → 要素覆盖 → 临时交互状态。`preserve` 时来源符号覆盖图层符号，局部要素定制仍生效；显式文字定制始终能覆盖来源文字。`merge` 允许显式字段覆盖来源；`replace` 从预设/用户意图重建。

标签以解析后的 enabled 与要素 `labelVisibility=inherit/on/off` 合成，随后受 owner 可见性、尺度/距离、遮挡、视口预算约束。属性标注优先使用要素属性；仅当整层所有要素都没有可标注属性时才以图层名兜底，混合图层中缺失属性的要素留空而不误标为图层名（`hasLabelableAttribute` / `layerHasLabelAttributes`）。选择高亮只改变图形状态，不自动开启文字。图层透明度只在一个渲染位置应用：OL 使用原生层 opacity，Cesium 从来源颜色快照重算，不重复乘。

普通文字与圆角底板具有相同的屏幕偏移语义：OL Icon 的 Y 位移取文字 offsetY 的相反数。Cesium 底板随业务实体参与布局与显隐，矩形锚点跟随当前坐标中心和顶部高度，圆角与原生标签使用同一个地形高度参考。距离范围在文档与最终编译阶段验证，避免非法逐要素覆盖延迟到场景渲染期间崩溃。

安全表达式是有界 AST，限制深度、节点数、字段名、运算和输出文本；没有 eval、Function 或任意属性链。支持单一符号、唯一值分类、数值分段及有序规则。分类默认分支与图例使用同一解析器。

## 更新与预览事务

```mermaid
sequenceDiagram
    participant UI as 调用方
    participant S as PresentationService
    participant P as 引擎端口
    UI->>S: get(target)
    S-->>UI: document + resolved + revision + bindingEpoch + capabilities
    UI->>S: update(target, sparsePatch, expectedRevision, expectedBindingEpoch)
    S->>S: 同owner排队 / 校验 / 合成完整候选
    S->>P: prepare(候选)
    S->>S: 再查owner存续与代次
    S->>P: apply(完整文档)
    alt 应用成功
        S->>S: 提交revision与便携来源
        S-->>UI: applied + diagnostics
    else 应用失败
        S->>P: 恢复上次committed文档
        S-->>UI: APPLY_FAILED / RECOVERY_FAILED
    end
```

预览具有独立会话，只渲染不提交。每次 update 的补丁均相对开始时的 committed 文档，支持用户把字段改回原值；commit 后才持久化。较新提交、移除、同名场景重建都会使旧预览失效。编辑器异步读文件前捕获地址、revision 和 bindingEpoch，切层后不向新目标写入。项目恢复可停止后续图层与样式提交，已在运行的 loader 仍由引擎生命周期处理。

多选以独立 owner 事务逐层应用，仅传播明确修改；mixed 字段需明确勾选统一。结果逐项返回，跨层操作不承诺原子回滚。

## 两个引擎的实现边界

| 路径 | 实现与限制 |
|---|---|
| OL Canvas | 复合 Style、点形/图标、线型/外衬/图案、字段/沿线文本；feature弱缓存与文字有界缓存 |
| OL WebGL | ≥1000 要素且样式可等价表达时走 WebGLVector：原生 KML Style 经 `nativeOlStylesToSymbol` 转中立字段，preserve/merge 可走原生快速路径（replace 或存在 `sourceStyles` sidecar 时回退统一解析），预解析逐要素属性同步 GPU 输入；`portrayal_*` 仅作运行时通道，从标注/属性表/查询/能力字段/KML 导出中排除；复杂符号转 Canvas，source/ID/TOC 不变 |
| Cesium Entity | point/billboard、纯色/虚线/纹理材质、字段标签、内洞/凹面锚点、派生宽描边；来源动态 Property 保留；KML/KMZ 导入默认关闭标注，`omitDisabledLabels` 在关闭态跳过标签实体与布局候选 |
| Cesium 标签布局 | 相机变化节流、候选预算、优先级与屏幕网格避让；关闭/隐藏/超额前置拒绝、按层版本缓存有序候选、静态几何锚点缓存（动态 position 不缓存）与视口经纬度快速拒绝；动态文字按时钟更新；沿线排字明确不支持 |
| Cesium 材质池 | 有界静态模板，每个 owner 获得独立可变容器，防止透明度改写其它层；动态材质不入池 |
| 3D Tiles | 延用材质模式/alpha合成，渐变使用局部 ENU 高度；自有 CustomShader 在移除/换模式时销毁。没有伪造 Entity标签/任意规则端口 |
| 栅格/远程图层 | 不提供不可执行的通用矢量样式能力；沿用已有服务/栅格设置 |

普通椭球高程/拉伸面的派生描边跟随顶部高程。相对地形高程未取得采样契约时，保留原生描边并返回诊断，Windows 可能只有 1px。ENU 渐变范围根据包围球估算，非逐建筑精确最高/最低值。

## 导入、绘制、测量与恢复

KML/KMZ 在原引擎支持范围内直接保留原生图标、填充、线、字体、缩放、旋转、偏移及显隐；中立解析负责 sidecar 与可编辑字段。`common/data-import/parsers/kmlStyleParser.ts` 不再依赖 OL；SDK 转换在 OL adapter。`LabelStyle scale=0` 作为关闭意图保存。格式扩展与动态材质无法保证跨引擎无损转换。

普通文件导入通过 `createImportPresentation` 取得预设引用。默认模板选择与视觉配方由独立任务维护，业务调用方只传文件格式、身份和显式覆盖；不得再复制配色表。

完成的测量进入既有托管层/绘制注册表，携带测量类型、数值及标签意图；临时提示 Overlay 单独持有，禁止清空整张地图的 overlays。绘制默认项只控制以后新建的图形，已完成图形按具体 layerId 编辑。

OL 箭头的头部/渐宽轮廓属于工具几何语义，replace 策略仍保留，并按当前几何重建；单要素面板编辑写回权威 presentation。绘制随机选择根据显式操作标志或相对默认值的差异判断，不能以非空参数对象代替用户意图。标签通道始终可用，初始显隐由 document.label.enabled 决定，便于后续 TOC 开关。

样式 JSON 只保存表达；项目 JSON 通过各引擎 codec 同时保存可支持的几何、来源、测量数据和 owner 状态。恢复经原 loader/registry 注册，不能只靠 StyleDocument 复原几何。2D→3D 导入在卸载 OL 场景前捕获表达，通过真实新建 Cesium owner 应用，保留要素稳定 ID；3D→2D 导入经 `exportTo2D` 投递保真 GeoJSON（保留来源 Feature id 与纯业务属性）或 GeoTIFF 原始文件，再由公共二维导入管线落层。没有自动账户云同步或任意外部资源打包。

## 维护与验证

新增消费者优先调用[接入指南](../Guide/portrayal-api.md)，新增字段需同时维护 schema、能力、两个编译器及有效验证。不得把引擎不支持的字段标成 native，也不得用默认值冒充已应用值。

CPU 基准使用固定数据测试解析、重新编译与缓存命中，命令见实施日志。CPU 结果不代表 GPU 帧率、字体可读性、浏览器避让质量或真实地形遮挡。实机矩阵与未验证项保留在[方案收口记录](../TODO/2026-12-13-unified-symbolization-labeling-plan.md)，不以单元测试替代。
