# 外部数据导入统一 Pipeline：调研与架构方案

> 状态：🔵 实施中
>
> 日期：2026-12-14（Asia/Shanghai）
>
> 任务等级：L3。用户在本会话明确全量授权后，P0–P4 主线代码与自动验证已落地；WebGL、大数据和触屏实机验收待完成。现行实现见[统一导入架构](../Architecture/unified-data-import-pipeline.md)，本页保留调研与设计依据。
>
> 依据：[强制规范](../Force_command.md)、[开发约定](../Guide/dev-conventions.md)、[现行多格式导入架构](../Architecture/multi-format-data-import.md)、[统一符号系统](../Architecture/unified-portrayal.md)。

## 1. 结论与目标

**建议建立统一的导入编排服务和引擎端口，所有外部导入入口必须经过它。** 复用现有解析器、OL/Cesium 注册器、TOC 投影和图层操作适配器；公共服务统一承担任务状态、最终结果、错误归一化、通知策略、取消及补偿协调。

本次不是简单缺一条 `message.error`：调用方认为底层已提示而吞错，底层又只有成功提示；同时，不同入口对“解析完成”“建好元数据”“真正可管理”的理解不同。单纯封装消息函数，无法保证未来入口获得兜底。

成功的判据是：**必要的数据准备和引擎初始化完成，已有注册器返回真实 ID，TOC 可寻址且基本操作端口可用**。任务注册从获取和解析之前开始；提交到图层管理后才交出成功结果。首次渲染能力另行声明，不把整个远程数据集下载完作为通用成功条件。

期望完整链路为：

`建立导入任务 → 校验/获取/解析 → 引擎准备 → 场景挂载和注册提交 → TOC 管理 → 图层健康与操作`

任何阶段失败都生成结构化结果；面向用户的导入失败由一个通知责任方反馈。没有可用图层的失败任务保留在任务结果里，不能伪装成可显隐/定位的 TOC 图层。

## 2. 证据边界与本次 404 根因

### 2.1 已执行的只读实测

2026-12-14 对用户当前 `localhost:5173` 服务发起只读 GET：

| 路径 | 实际结果 | 意义 |
|---|---|---|
| `/` | 200，HTML 为本项目页面 | 服务正在运行 |
| `/@vite/client` | 200，JavaScript | 当前端口是 Vite 开发服务 |
| `/images/icon.webp` | 200，image/webp | public 静态资源可访问 |
| `/tileset/city/tileset.json` | **404，Server: uvicorn，JSON 为 `{"detail":"Not Found"}`** | 此请求被送到了后端 |
| 本机 `frontend/public/tileset/city/tileset.json` | 文件存在，1774 字节 | 不能归因为仓库没有根文件 |

`frontend/vite.config.ts:169` 将 `/api`、`/proxy`、`/tiles`、`/monitor` 作为字符串代理键。本机 Vite 的 `dist/node/chunks/node.js:19884–19888` 对普通键执行 `url.startsWith(context)`，因此 **`/tiles` 命中了 `/tileset`**。官方 Vite 文档也明确普通键采用路径前缀匹配，`^` 开头的键按正则处理。

这是本次请求 404 的直接原因。应把后端路由改为匹配完整顶级路径段，例如配置草案 `^/tiles(?:/|\\?|$)`，并分别验证 `/tiles`、`/tiles/...`、`/tiles?x=1` 与 `/tileset/...`。采用正则时保留 URL 原样透传及百分号编码，不新增 rewrite；其它后端前缀按同一边界规则核对。非相对 base 的适配需遵守 Vite 规则。生产 `deploy/nginx.conf:110` 已使用 `^/(tiles|proxy)(/|$)`，不能把这个开发代理问题泛化为生产 Nginx 缺陷。

调研时未修改代理；获得授权后已修正代理段边界，并只读复测根请求为 **200 / application/json / 1774 字节**。开发服务已应用新配置；仍须验收子 tileset/b3dm/glb/纹理资源，根 JSON 可读不等于整套样例均可用。

### 2.2 为什么没有消息

```mermaid
sequenceDiagram
    participant U as 样例按钮
    participant H as useCesiumDataOpsHandlers
    participant I as useCesiumDataImport
    participant L as tilesetSampleLoaders
    participant V as Vite proxy
    participant B as FastAPI
    U->>H: import-tileset-sample city
    H->>I: loadSampleTileset()
    I->>L: 直接调用样例 loader
    L->>V: fromUrl ./tileset/city/tileset.json
    V->>B: /tiles 前缀误匹配 /tileset
    B-->>L: 404 RequestErrorEvent
    L-->>H: Promise reject，未弹失败消息
    Note over H: catch 误认为内部已提示，吞错
    Note over I,L: loadedDataSources 尚未写入，TOC 无记录
```

可复查位置（行号为审计快照，实施前按符号重新定位）：

- `frontend/src/domains/cesium/components/CesiumToolPanel.vue:194,819` 发事件，`CesiumContainer.vue:100` 接入 handler。
- `cesium/composables/dataImport/useCesiumDataOpsHandlers.ts:87,105–109` 调用样例后空 `catch`，注释为“内部已提示”。
- `cesium/composables/dataImport/useCesiumDataImport.ts:417–421` 直连样例 loader，绕过 `loadDataFile:314–316` 的失败消息和 `loadDataFiles:325–331` 的遮罩。
- `cesium/composables/dataImport/loaders/tileset/tilesetSampleLoaders.ts:31–34` 等待 `fromUrl`，`:56` 才注册，`:66` 只有成功消息。

上述短路径均相对 `frontend/src/domains/`；第一条的完整路径单独列出。

## 3. 全链路审计结果

| 现状 / 缺口 | 代码证据（相对 `frontend/src/`） | 影响 |
|---|---|---|
| Cesium 样例、文件、目录、URL 并非同一执行边界 | `domains/cesium/composables/dataImport/useCesiumDataImport.ts:235,325,417`；`useCesiumDataOpsHandlers.ts:87` | 文件入口的 catch 覆盖不到样例和其它旁路 |
| SHP 特殊分组也绕过文件兜底 | `useCesiumDataImport.ts:361–369` 直调 `loadSHP` 后空 catch；`loaders/shpLoader.ts:99` 只有成功提示 | 部分读取或 SDK 错误会静默 |
| Cesium 重复提示、失败详情丢失 | `useCesiumDataImport.ts:311–315` 先提示再抛出再提示；`:376` 吞错，只返回成功数组 | 调用者无法识别全失败/部分成功，消息难聚合 |
| OL 成功、失败、未就绪均无明确结果 | `domains/ol/data-import/composables/useLayerDataImport.ts:240,255–269` | map 未就绪直接 return；catch 提示后吞错，上层 await 仍无法判断 |
| 入口可因容器引用缺失而无动作 | `app/composables/useHomeTocAndAttributeActions.ts:135–151` | optional 调用配合 finally，无法表达引擎不存在与失败 |
| “已导入”实际是解析 packet 数 | `domains/common/data-import/useGisLoader.ts:84–95,398`；`dataDispatcher.ts:119–124,190–195` | 不能以该数值宣告 TOC 提交成功 |
| 部分解析错误早于批次逐项捕获 | `useGisLoader.ts:321–327` 的 map 与 Promise.all | 一个损坏 payload 可提前中断其它项的结果汇总 |
| OL 空 ID 也可能被计为成功 | `useCreateManagedVectorLayer.ts:107`、`rasterLayerFactory.ts:381–382` 可返回 null；`vectorImportPipeline.ts:262–271,356–388` 未验证 ID 即计数 | 出现“提示成功但没有图层” |
| 抓取结果的导入成功提示过早 | `domains/common/data-import/components/BuildingFetchPanel.ts:339–352,357–371` | emit 上传后立即 success，未等待最终入树 |
| 在线服务注册不是加载事务 | `domains/common/basemap/remoteServices.ts:332–437` 同步写元数据、返回 ID；`domains/ol/services/olRemoteServiceAdapter.ts:255–266,308–342` 异步失败仅日志 | 服务已注册不代表 provider/source 初始化成功 |
| 共享目录不可访问与为空混淆 | `useSharedResourceLoader.ts:206–237` 失败返回 []；`layer-tree/composables/useSharedResources.ts:36–43` 当成空目录 | 用户得到错误的失败原因；单资源 fetch 已有 HTTP 检查，应复用 |
| Blob 清理只覆盖成功后的记录 | `cesium/.../loaders/tilesetLoader.ts:67–72,123,129,145` 预建 Blob，失败路径无统一回收 | 根文件/SDK 加载失败可能泄漏 Blob URL |
| 没有统一的流式加载健康回报 | Cesium 域未检出 `tileFailed` 监听；OL remote adapter 未监听 `tileloaderror` | 首次入树后的瓦片失败主要留在控制台 |
| GLB 当前确认的是 Entity 创建 | `cesium/.../loaders/gltfLoader.ts:160,178,225–245` | 网络或 GPU 加载可能晚于成功提示，外层 try/catch 无法全部覆盖 |
| 现有动作的 handled 不等于成功 | `domains/common/layer-tree/actions/unifiedActionRouter.ts:106–123` | 同步返回 true 后，异步错误仍可能发生 |

表中 `useCesiumDataImport`、`useLayerDataImport`、各 loader/factory 的重复文件名沿用各自域目录。**已确认的是这些控制流和缺失的补偿路径；尚未故障注入证明所有资源残留风险都会发生。**

补充风险：样例先 `primitives.add`、贴地后才写记录；OL vector/raster 也是先挂场再做后续注册/查询/样式绑定。中途异常可能留下半注册对象。`flyTo` 通常在提交之后，失败时应保留成功图层。已有删除异常被吞、后续继续清记录的风险登记为后续生命周期专项，本期只保证本次导入创建资源的补偿和移除订阅，不全量改写旧删除流程。

## 4. 候选方案与选型

| 方案 | 能解决什么 | 主要不足 | 判断 |
|---|---|---|---|
| 每个入口补 catch/message | 快速修补已知入口 | 新入口仍依赖记忆；计数、取消、清理仍分散 | 仅作过渡 |
| 全局异常处理或请求拦截器 | 捕获部分未处理异常、部分 HTTP 错误 | 捕不到吞掉的错误；SDK、解析、注册和后台瓦片语义不同 | 辅助诊断，不作为主兜底 |
| 单一大型 loader/TOC Store | 看似所有功能集中 | 违反领域边界；复制元数据；格式、UI、句柄与生命周期强耦合 | 不采用 |
| **公共编排 + 注册式引擎端口 + 现有管理器** | 全过程结果与补偿，双引擎可扩展 | 需要逐步迁移各入口及 loader 返回值 | **推荐** |

与符号系统类比：复用 `common/portrayal/service.ts` 的窄端口、稳定地址、结构化结果、绑定代次及失败补偿思路。导入负责产生图层和转交所有权，符号服务负责已存在图层的表达；二者互相调用既有接缝，不合并成一个超级服务。

## 5. 目标模块与责任

```mermaid
flowchart TD
    E[文件 / 拖拽 / URL / 样例 / 共享 / 抓取 / 恢复 / Agent] --> P[common data-import pipeline]
    P --> T[任务状态与结构化结果]
    P --> N[统一反馈策略]
    N --> M[既有 useMessage / 进度 / Agent 结果]
    P --> R[注册式 ImportPort]
    P --> D[既有公共解析器和 packet]
    R --> O[OL ImportPort 实现]
    R --> C[Cesium ImportPort 实现]
    O --> OR[OL managed layer registry]
    C --> CR[loadedDataSources / cesiumLayers]
    O --> RS[remoteServices 元数据和适配器]
    C --> RS
    OR --> TOC[现有 TOC 投影和动作端口]
    CR --> TOC
    RS --> TOC
    O --> H[图层健康事件]
    C --> H
    H --> N
    TOC --> A[显隐 / 透明度 / 定位 / 删除 / 样式]
```

| 模块 | 必须负责 | 边界 |
|---|---|---|
| 公共 pipeline | 任务 ID、阶段、结果、能力校验、取消/期限、异常兜底、批次汇总、反馈协调 | 不 import OL/Cesium、不存引擎对象、不另建完整图层表 |
| 公共解析/获取 | 复用 GisDispatchInput、dispatcher、CRS、archive/SHP 分组；返回 packet 与 diagnostics | 解析 packet 数改称 prepared/parsed；不是已提交数 |
| 引擎 ImportPort | 必要就绪检查、格式 driver、临时资源、挂场、已有注册器提交、补偿、健康订阅 | 用真实 SDK 和场景句柄；不弹最终成功/失败 toast |
| 既有图层 owner/registry | 唯一图层元数据、稳定 ID、操作能力、提交后的资源与订阅 | 继续作为事实来源；同 URL 更新沿用原有策略 |
| TOC | 读取已有记录并提供管理动作，投影健康标识 | 不执行下载、解析或事务，不保存第二份导入数据 |
| UI/app 装配 | 选择来源、提供 ensureScene/懒加载能力、展示结果、收集坐标 | 不把 Vue emit 当可 await 的业务回执；不直接调用底层 loader |

拟新增文件均为 TypeScript，名称在实施前按拆分粒度调整：

- `common/data-import/pipeline/{types,service,portRegistry,errors,feedback,resourceScope}.ts`：公共协议、编排、端口及策略；`taskStore.ts` 仅保存任务摘要，不缓存文件/原始错误/SDK 对象。
- `ol/data-import/services/olImportPort.ts`、`cesium/services/cesiumImportPort.ts`：各域实现并在域入口注册，注销函数绑定场景实例。
- `common/data-import/pipeline/layerHealth.ts`：共享健康事件协议/聚合；原生事件的订阅留在各引擎域。
- `app/composables/useDataImportCoordinator.ts`：装配 UI 反馈及引擎惰性就绪，不在巨型容器增加业务规则。

`engineTreePort`、`IMapEngineAdapter` 保持已有职责。`useTOCStore` 只维护额外元数据/行政树，不升级为全量注册表；目前树合成位于 OL store 的历史布局不在本期迁移。

## 6. 公共接口草案

以下为最初协议草案；最终字段以 `frontend/src/domains/common/data-import/pipeline/types.ts` 为准。复用现有文件载荷类型，原生句柄只封装在引擎域的事务对象中。

```ts
type ImportStatus = 'succeeded' | 'partial' | 'failed' | 'cancelled';
type ImportStage = 'validating' | 'fetching' | 'parsing'
  | 'preparing' | 'awaiting-input' | 'committing';

interface ImportRequest {
  scene: { id: string; engine: 'ol' | 'cesium' };
  source: ImportSource; // file/folder/url/sample/packets，判别联合
  origin: 'upload' | 'drop' | 'sample' | 'shared'
    | 'building' | 'georef' | 'restore' | 'agent' | 'transfer';
  displayName: string;
  options?: { overrideCrs?: string; flyTo?: boolean };
  feedback: FeedbackTarget; // toast/batch/inline/agent，失败总有可见出口
}

interface LayerRef {
  sceneId: string;
  engine: 'ol' | 'cesium';
  layerId: string; // 已有 registry ID
  tocNodeId: string; // 使用现有节点前缀协议，不拼新一套 ID
}

interface ImportResult {
  taskId: string;
  status: ImportStatus;
  layers: LayerRef[];
  counts: { prepared: number; committed: number; failed: number; cancelled: number };
  items: ImportItemResult[]; // 每个数据集的终态、图层和诊断
  diagnostics: ImportDiagnostic[];
}

interface ImportTaskHandle {
  taskId: string;
  result: Promise<ImportResult>; // 普通导入失败也落成结果，不以 undefined 代表成功
  cancel(): void;
  submitInput(input: { itemId: string; requestId: string; value: unknown }): Promise<void>;
}

interface ImportPort {
  engine: 'ol' | 'cesium';
  sceneId: string;
  prepare(item: ImportItem, context: ImportContext): Promise<ImportPreparation>;
  // ready 分支返回 PreparedImport；needs-input 分支暂停当前项，不能算成功
}

interface PreparedImport {
  commit(context: ImportContext): Promise<CommitReceipt>;
  rollback(): Promise<void>; // 可重复调用，仅回收本事务拥有的资源
}

// CommitReceipt 返回真实 LayerRef、初始化能力/诊断；引擎内部完成所有权转交。
declare function importData(request: ImportRequest): ImportTaskHandle;
declare function registerImportPort(port: ImportPort): () => void;
```

单次调用为 `await importData(request).result`；批量调用结果不以成功数组长度猜失败。端口缺失、就绪失败、null ID、未知异常都必须产生明确结果。格式 driver 注册在引擎域内部，每个 driver 必须满足准备、提交、回收与诊断契约。

`ImportContext` 至少提供 task/item ID、AbortSignal、场景代次和资源作用域。`ImportPreparation` 的 `needs-input` 用于 GLTF 缺坐标；输入提交继续原任务项，取消清理 Blob，不能让 `{ needsCoordInput: true }` 落入成功统计。独立的其它批次项可继续，最终批次结果等待各项终态；关闭场景或弹窗必须结束等待。

`FeedbackTarget` 是受约束的反馈路由，不开放任意 `silent: true`。默认用户操作走 toast；批次只汇总一次；inline/Agent 必须注册结果消费者，缺失则回退默认消息。后台恢复允许汇总和降低提示强度，失败仍可查看。现有 Agent 的 `silent` 通过明确的 Agent 结果消费者兼容。

## 7. 生命周期、提交与补偿

```mermaid
stateDiagram-v2
    [*] --> validating
    validating --> fetching
    fetching --> parsing
    parsing --> preparing
    preparing --> awaiting_input: 需要坐标等输入
    awaiting_input --> preparing: 提交输入
    preparing --> committing
    committing --> succeeded: 真实注册回执与管理端口就绪
    validating --> failed
    fetching --> failed
    parsing --> failed
    preparing --> failed
    committing --> failed: 补偿当前事务
    awaiting_input --> cancelled
    preparing --> cancelled
    fetching --> cancelled
    succeeded --> [*]
    failed --> [*]
    cancelled --> [*]
```

图为单数据集的主要路径；任意未提交阶段均可因取消/场景失效结束，不强制本地 packet 经过 fetching。批次的 `partial` 由子项终态计算，不作为引擎单层状态。

必须成立的不变量：

1. **任务前置**：获取、解压、JSON/CRS 解析之前即建立任务；逐数据集捕获失败。无法识别子数据集的损坏归档，以原输入项作为失败项。
2. **真实提交**：返回非空稳定 ID，已有元数据/查询/表达必要绑定完成，管理端口可寻址后才 succeeded。Cesium watcher 投影要有明确回执或有界同步校验，不能靠任意 sleep 等入树；无需依赖 DOM 节点已绘制。
3. **临时资源有 owner**：创建即加入资源作用域，逆序补偿 Blob URL、原生对象、监听、查询绑定、元数据等；不能等成功记录出现后才知道如何清理。
4. **转交所有权**：提交成功后资源归现有图层 owner，pipeline 的 finally 不能再销毁；业务图层删除时同步释放健康订阅。补偿本身失败也要记录清理诊断，保留可追踪 owner，不能无条件宣称已清空。
5. **提交窗口受保护**：挂场与注册应尽量在同一受控临界段完成，对外完成前不可交互。失败仅回退本事务；更新已有远程 URL 记录时须保存旧状态，失败恢复旧记录/句柄，不能 unregister 旧的成功图层。
6. **场景与任务代次检查**：每个关键 await 后及 commit 前后重查。取消/超时不保证 SDK 请求已停止，晚到对象必须销毁，禁止补回已删除或已切换的场景。
7. **按实际并发能力调度**：OL 的 activeOverrideCrs 当前依赖串行，迁移初期保持该约束；同 owner 更新串行，不同数据集可限并发，不能靠 URL 全局去重。重复点击可共享同一活动任务，显式再次导入/重试使用新 attempt。
8. **提交后辅助动作**：flyTo 失败、可恢复贴地失败只增加 warning，不回滚已提交的有效图层；必须的初始化失败仍失败。贴地是否必需由当前格式/用户操作声明，不能统一吞掉。
9. **截止时间按阶段**：网络可 AbortController；CPU 解析按可让步边界检查信号；不可中断的 SDK 必须有迟到隔离。用户等坐标不套用短网络超时。超时策略复用现有配置入口，新增配置按登记规范处理。
10. **结果保留有界**：任务摘要保留当前会话有限数量，释放完成任务的 File/ArrayBuffer/原始 cause/闭包；不把整个导入源复制到 Pinia 或 localStorage。

注册前置的含义是“所有加载路径先接受注册生命周期管理，再开展业务交互”，并不要求在无法读取数据时伪造成功图层。任务预登记与最终图层提交是两件事。

## 8. 错误与通知策略

`ImportDiagnostic` 至少含 `code / stage / taskId / itemId / severity / messageKey / params / httpStatus? / resource?`。原始 cause 留在短期诊断上下文，面向用户输出可理解原因和下一步；显示 URL、日志摘要及 Agent 结果去除 token、签名等凭证。

| 分类 | 用户反馈例子 | 策略 |
|---|---|---|
| HTTP 404 | “腾讯建筑高度导入失败：资源不存在（HTTP 404），请检查地址或样例资源。” | 默认不自动重试 |
| 401 / 403 | 未授权 / 无访问权限 | 不循环重试；引导核对访问凭证/权限 |
| 429 / 5xx | 请求过多 / 服务暂不可用 | 可恢复获取阶段有限重试，尊重可读的 Retry-After；不得重复提交 |
| NETWORK | 网络请求失败，请检查网络与服务可访问性 | 浏览器未提供状态时保留未知，不武断标成 CORS |
| TIMEOUT | 获取数据超时，可重试 | 主动取消不归此类；隔离迟到成功 |
| PARSE / CRS / EMPTY_DATA / UNSUPPORTED_FORMAT | 数据无法解析 / 坐标系不支持 / 无可用要素 / 不支持此格式 | 保留现有可恢复警告和源坐标系建议 |
| ENGINE_NOT_READY / PORT_MISSING | 地图未就绪 / 当前视图不支持该导入 | 不直接 return，不报成功 |
| REGISTER_FAILED | 数据准备完成，但图层注册失败 | 执行补偿，不生成成功提示 |
| UNKNOWN | 导入失败，请重试或查看详情 | 所有非 Error 抛出也有兜底，保留原始原因 |
| 用户取消 / 场景失效 | 已取消 / 当前场景已切换 | 作为受控退出，不弹红色失败 |

通知规则：

- 最终成功/失败只由公共反馈责任方发送，按 `taskId + itemId + attempt` 去重；底层 loader/解析器返回 diagnostics，不直接决定最终 toast。
- `useMessage` 现有一秒文本去重与有限队列仍作为显示机制，不能代替任务去重或持久结果。复用 `notifyBatch` 展示摘要，详细失败保存在现有上传结果/任务详情出口。
- 批次显示“成功 2 项，失败 1 项”，失败项带名称/原因；完整失败为 error，部分失败为 warning；用户取消单列，不混成错误。
- 建筑抓取等前置步骤可显示“抓取完成，正在导入”，最终“导入完成”只在真实提交后显示。
- 迁移单一入口时同时移走其上下层终态消息，避免新 wrapper 与旧 message 双报；旧 parser 的 `notified` 仅临时兼容，不成为新公共契约。

## 9. 首次初始化与运行期健康

**任务终态与图层健康分开。** 已提交图层后来某瓦片失败，保留可操作图层，并更新健康/警告，不重新发“导入失败”或删除用户图层。

| 数据类型 | 能确认什么 | 必须补的观察 |
|---|---|---|
| 内存矢量/本地解析结果 | 解析成功、图层创建、注册与管理能力 | 后续样式/操作失败沿既有 adapter 处理 |
| 3D Tiles | `fromUrl` 完成 tileset 初始化，可注册 | `tileFailed` 聚合内容失败；`initialTilesLoaded` 仅代表初始视图，不代表全部资源 |
| WMS/WMTS/MVT/XYZ | 能力/样式必要请求、source/provider 初始化及挂载 | 后续 `tileloaderror`、provider error；隐藏/视野外图层不应因没有请求被判超时 |
| Entity GLB/GLTF | 当前实现只确认 Entity/ModelGraphics 已创建 | 无公共的 `entity.model.errorEvent`；不能声称 wrapper 已捕获全部模型加载失败 |

Cesium 官方 `RequestErrorEvent` 可含 `statusCode`；但 `tileFailed` 的公开载荷只有 URL/message，本机实现也未传原始 cause。错误协议必须允许 `httpStatus` 缺省，不能从每个流式事件保证精确 404 分类。OL image/tile 事件同样不保证 HTTP 状态。

GLB 最终闭环建议单列迁移阶段：采用可 await 的官方 `Model.fromGltfAsync` Primitive 加载及公开事件，同时补齐既有 TOC、表达/标注、重定位、导出和删除契约；在这些能力未验证前不能直接替换现有 Entity 路线。过渡返回 `readiness: created`，UI 用“已创建，模型加载中”而非“加载成功”，该格式的真正加载兜底仍明确待完成。

健康按 owner/source revision 聚合，首次有意义的故障提示一次，后续更新计数并限频；恢复可清除告警，源更新后旧事件无效。删除/卸载即注销，避免迟到 toast。初版使用现有消息与 TOC 状态位，不新增独立大型任务中心。

## 10. 分期实施与迁移清单

| 阶段 | 范围 | 验收出口 |
|---|---|---|
| **P0 最小闭环** | 修 Vite 代理段边界；建立最小请求/结果/错误/通知契约；city 和其余 Cesium 样例经同一执行边界 | 404/未知错误均提示一次；有效样例真实入树；相机失败不反判；不再保留“内部已提示”的无保证空 catch |
| **P1 本地与共享导入** | 文件/文件夹/拖拽、SHP 分组、ZIP/KMZ、共享 fetch、Georef、建筑结果；覆盖获取解析阶段；OL/Cesium 返回真实 ID、逐项事务和批次结果 | 空 ID 不能成功、损坏一项仍有其它项结果、Blob/对象回收、GLTF 等输入状态正确 |
| **P2 服务与后台入口** | URL/在线服务、自定义服务、恢复/深链、2D→3D、Agent；remote metadata 提交与 provider 初始化回执；同 URL 更新补偿 | 不早报成功；后台汇总可见；失败更新保留旧图层；引擎切换无幽灵记录 |
| **P3 运行期及模型闭环** | 3D Tiles/OL source 健康聚合；GLB 官方异步加载路线迁移及能力补齐 | 后续瓦片失败有一条可理解告警；模型网络失败可观测；删除/重试无迟到事件 |
| **P4 接入约束与收尾** | 收紧公共导出/禁止 UI 直调 loader；废弃旧 silent/undefined 成功约定；契约与静态门禁；更新架构/指南 | 新功能只需注册来源/driver 与能力，自动获得结果、反馈和回收；存量旁路清单归零 |

每阶段只授权其已审查范围，不把 P0 完成描述为全链路完成。P0 可以小批实施，但错误规范与所有权边界从开始沿用最终方案，避免临时 message wrapper 变成永久第二套接口。

入口迁移必须覆盖：TOC 上传、地图拖拽、共享资源下载、建筑/天地图抓取、Georef 还原、Cesium 样例/Ion/I3S/目录/远程 GLB、在线服务、自定义 URL、持久化/URL 恢复、Agent 数据加载、2D→3D。绘制/测量等**内部场景成品**继续使用已有 owner 注册器；若复用新提交原语也不能被误判为外部下载，不在本期强行重写全部绘制工具。

## 11. 防遗漏机制与验收矩阵

统一接口必须是强制通道，不能只靠开发者记得调用：

1. UI/app 入口只调用 coordinator/importData；移除对应底层 loader 的公共 barrel 导出。引擎内部由白名单 driver 调 native API，保留注册器自身合法写入。
2. 扩展登记必须提供支持来源/格式、引擎能力、准备/提交/回收契约、就绪语义；漏端口直接报明确失败，不 optional return。
3. ESLint/定向扫描约束组件直接 import loaders、直接写 loadedDataSources、将 emit 后立即 message.success 当作导入完成；按明确目录和符号执行，不能粗暴禁止全部 SDK/注册写入。
4. 接入时先覆盖最小行为契约，避免只测试“调用了某个函数”。迁移期旁路清单随阶段销项，门禁棘轮逐步收紧。

| 必测场景 | 必须观察到的行为 |
|---|---|
| city 根 JSON 404；throw 字符串/null；500；无法获取状态的网络失败 | 正确失败结果，恰好一次有意义反馈，无成功消息和新图层 |
| Vite `/tiles`、子路径、查询、百分号编码与 `/tileset` | 后端段正确代理；静态 tileset 不进后端；开发服务重启后实测资源 |
| JSON/CRS/归档损坏、空数据、不支持格式、map/端口缺失 | 无静默 return；结果包含来源和阶段 |
| SDK 对象创建后注册失败；样式/查询绑定失败 | 本事务场景对象、记录、Blob、监听均回收，旧图层保留 |
| 同 URL 更新后新 provider 失败 | 旧记录/选择/顺序/句柄可继续操作，不被补偿误删 |
| 取消/超时/切场景后 SDK 晚到完成 | 不补回旧图层，不弹迟到成功；资源释放 |
| GLTF 缺坐标、提交重试、取消 | 等输入不算成功，状态与资源正确，未取消任务能恢复 |
| 三项中解析失败一项、注册失败一项 | 一项成功保留，失败原因逐项可查，计数不使用 packets.length |
| 提交成功但 flyTo 失败 | 图层保留，结果成功并附 warning |
| 3D Tiles 后续内容失败、OL tile/image 错误风暴 | 按图层聚合健康警告，状态未知时不臆造 HTTP 码，删除后不再通知 |
| 并发导入/重复点击/显式重试 | 不重复提交，不互串 CRS；显式新任务不被 URL 去重吞掉 |
| TOC 显隐/透明度/定位/移除；模型重定位；Tiles 高程/材质；表达回放 | 既有能力闭环，新增端口没有产生不可管理对象 |
| Agent、后台恢复、inline 出口 | 失败必有对应结果消费者；不重复 toast，不无声失败 |

已有 remoteServicePersistence、remoteSublayerRendering、portrayal 事务等测试可作为回归基础，但它们不等于导入失败契约覆盖。实施时按阶段运行相关 Vitest、`npm run typecheck`、`npm run build`，并执行结构/配置/域依赖/文档/版本门禁；涉及 UI 再按规范验收触屏。无需为本次文档编写实现镜像测试。

本轮实际验证限于代码审计、上述只读 HTTP、官方资料及文档门禁；未点击导入、未运行 WebGL/GPU 或移动端验证。未给出未经测量的性能承诺；后续观察大归档内存、主线程让步和重复导入/删除后的资源数量。

## 12. 官方资料与待决策边界

- [Vite server.proxy](https://vite.dev/config/server-options#server-proxy)：普通前缀与正则代理规则。
- [Cesium3DTileset](https://cesium.com/learn/cesiumjs/ref-doc/Cesium3DTileset.html)：fromUrl、tileFailed、initialTilesLoaded 的能力边界。
- [Cesium RequestErrorEvent](https://cesium.com/learn/cesiumjs/ref-doc/RequestErrorEvent.html)：HTTP statusCode 可选字段。
- [OL VectorSource](https://openlayers.org/en/latest/apidoc/module-ol_source_Vector-VectorSource.html)：featuresloaderror 等事件；自定义 loader 的回调纪律仍由实现保证。
- [MDN Using Fetch](https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch)：HTTP 404 不自动 reject，需检查 response.ok；AbortController 与取消。

官方浏览工具返回 400 `request_rejected`，本轮通过只读 HTTP 获取上述官方页面；另核对本机已安装的 Vite/Cesium 源码，没有基于印象臆造 SDK 事件。

用户已明确批准按本方案全量实施，当前无需再次批准。复审后补齐了输入请求寻址、commit 线性化分界、新服务先准备再交换、GLB 真正 ready/error 以及从初期启用防旁路规则。P0–P4 的代码与测试状态、实际 API 及验收限制以[现行架构](../Architecture/unified-data-import-pipeline.md)和[实施日志](../LLM_record/26-12/2026-12-14/2026-12-14-unified-data-import-pipeline.md)为准。
