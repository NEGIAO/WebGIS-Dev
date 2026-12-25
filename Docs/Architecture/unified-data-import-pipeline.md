# 外部数据导入统一 Pipeline

核对日期：2026-12-14。接口以 `frontend/src/domains/common/data-import/pipeline/types.ts` 为准；设计依据见[调研方案](../TODO/2026-12-14-unified-data-import-pipeline-plan.md)。

## 入口与依赖

用户发起的上传、共享资源、建筑抓取和 Georef 还原（含栅格回注与携带唯一值分类 `StyleDocument` 的单文件影像矢量化 GeoJSON `ImportIntake`）均使用 `common/data-import/importIntake.ts` 的 `importIntoActiveScene`；Home 由 `useDataImportCoordinator` 管理 loading。`executeImport` 通过实例场景端口调用引擎实现，不让 common 引用 OL/Cesium SDK。

```mermaid
flowchart TD
    U[上传 / 拖拽 / 共享 / 抓取 / Georef] --> I[importIntoActiveScene]
    S[Cesium 样例 / URL / Ion / 目录] --> P[pipeline executeImport]
    I --> P
    P --> R[注册式场景 ImportPort]
    R --> O[OL useLayerDataImport]
    R --> C[Cesium useCesiumDataImport]
    O --> OR[既有 managed registry]
    C --> CR[loadedDataSources 与 TOC ack]
    W[在线服务 / 自定义 URL] --> RS[remoteServiceImport]
    RS --> P
    RS --> ST[双引擎 source/provider staging]
    ST --> RM[remoteServices 元数据提交]
    OR --> T[现有 TOC / 图层操作 / 表达]
    CR --> T
    RM --> T
    P --> N[统一终态反馈与有界摘要]
    T --> H[owner 健康事件]
    H --> N
    N --> UI[useMessage 与 TOC 最近导入记录]
```

现有 OL/Cesium 元数据和操作适配器继续作为图层事实来源；任务摘要最多 60 条，不持有源文件、SDK 对象或原始错误。TOC 上传区显示最近 8 条任务及健康告警；不需要伪造失败图层。同步 `handled:true` 或 Vue emit 不是业务成功回执。

## 契约与提交边界

`executeImport(request)` 返回 `ImportResult`；交互任务可用 `startImport` 的 handle，按 `taskId/itemId/requestId` 提交输入和取消。结果区分 `succeeded / partial / failed / cancelled`，只有真实注册引用可计成功。驱动的 legacy message 会被收集为诊断，最终反馈由公共服务统一发布。

```mermaid
sequenceDiagram
    participant UI as 入口
    participant P as Pipeline
    participant D as 引擎实现
    participant R as 图层Owner与TOC
    UI->>P: 建立任务
    P->>D: 获取 / 解析 / 准备
    D->>P: 逐项defer登记资源
    alt 准备或注册失败
        P->>D: 逆序补偿
        P-->>UI: failed / partial + 一次反馈
    else 管理注册确认成功
        D->>R: 发布图层并确认管理端口
        D->>P: context.commit真实LayerRef
        Note over P,R: 同步线性化点：所有权转交
        D->>D: 可选相机定位
        P-->>UI: 终态结果
    end
```

commit 前取消、超时、场景代次失效会补偿；SDK 不能中断时，迟到资源仍立即清理。commit 后取消不撤销已交给图层 owner 的对象；可选定位失败成为 warning。`ImportResourceScope` 的转交只包含 commit 前登记的资源，提交后新 defer 立即回收，不允许辅助动作偷偷创建无 owner 的长期对象。

`runItem` 为数据集建立独立作用域。缺失坐标时暂停网络 deadline，弹窗校验失败保持等待；模型加载失败保留原项、坐标和 Blob，生成新 requestId 后重试。OL 当前共享 CRS 状态保持串行，取消后底层不可中断解析结束前拒绝第二次导入，迟到结果不得提交。

## 引擎实现与资源

- OL：工厂和 registry 在建档期间登记补偿，null ID 不得成功；parser 的 prepared 数不作为 committed 数。归档图标 URL 由 lease 计数，取走 parser 缓存所有权后交给成功 owner，最后一个 owner 移除才释放。
- Cesium：每项使用 SDK/场景 facade 和暂存记录，资源创建即有补偿，TOC binding 回执验证通过后 commit；清空、隐藏或卸载取消未提交任务，迟到 SDK 结果立即销毁。隐藏的 `v-show` 容器同时注销导入端口，恢复显示时重新注册。保留旧容器、Agent 和项目恢复所需 record 兼容桥，公共调用返回统一结果。
- GLB/GLTF：新路径使用公开 `Model.fromGltfAsync`、`readyEvent/errorEvent`，等待渲染真正 ready 再报成功；Primitive 的显隐、颜色/透明度、高程、定位和重定位保持闭环。模型不被伪造为 GeoJSON，项目快照明确记录需要原始源。
- 在线服务：`remoteServiceImport` 先准备候选 source/provider，再交换场景和 metadata/query/持久化，commit 后释放旧句柄；失败恢复旧记录与句柄。按共享 URL 修订号阻止跨引擎旧任务覆盖新来源。现有同步注册保留供持久化元数据恢复，adapter 初始化及后续错误进入健康反馈。

## 错误、反馈和运行期健康

`normalizeImportError` 接受 SDK `statusCode`、HTTP/axios 状态、Error.cause 和任意抛出值；无法读取状态时保持未知。默认失败有 toast；显式 inline/Agent consumer 成功接收结果可承接反馈，消费者缺失或异常时回退默认消息。URL 查询凭证、基本认证和 Bearer 在显示/摘要前脱敏。

Cesium `tileFailed` 只有 URL/message，不承诺 HTTP 码；OL tile/image/provider 错误同理。健康记录按 scene+engine+owner 标识，首个有意义错误提示，后续计数聚合；换源、删除和卸载释放旧监听。初始 provider/source 创建成功不等于下载完所有瓦片；隐藏或视野外图层不会因为没有请求而假超时。

## 新功能接入

1. UI 通过 `importIntoActiveScene` 提交载荷。来源获取可用 `deferred-upload`，使 fetch 和注册属于同一任务；不在 emit 后立即报导入成功。
2. 引擎域注册实例级 ImportPort；驱动在任何 await 后检查当前任务，在分配资源时 defer，验证稳定图层引用并 commit。
3. 原生健康事件交给 `registerLayerHealth`，删除 owner 时释放；SDK 句柄不进入公共 store。
4. `frontend/scripts/importPipelineRule.ts` 约束 app/组件静态或动态导入原生 loaders、原生模型/tileset 加载、直接改写或 push loadedDataSources。引擎内部合法 driver 继续独立实现；新增调用必须有失败与清理契约测试。

## 大数据进度、调度与处理预算

`ImportContext.reportProgress({stage, message, loaded, total, unit})` 描述当前数据项的当前阶段；`total` 未知时显示不定进度，换项/换阶段清掉旧计数。下载 100% 不表示解析、GPU 准备或注册完成。公共摘要只保存脱敏标量，高频进度最多约每 80 ms 发布一次，阶段与终态即时发布；已结束任务忽略迟到回调。`yieldToMain()` 在让出主线程前后检查取消。

```mermaid
flowchart LR
    E[所有外部导入入口] --> Q[排队 / 最多两项重任务]
    Q --> L[场景代次独占]
    L --> F[获取 / 流式字节进度]
    F --> W[解析 / Worker / 分批 / 分窗]
    W --> R[引擎准备 / 真实注册 / TOC ack]
    R --> C[commit / 图层owner]
    F --> S[阶段摘要]
    W --> S
    R --> S
    S --> U[原全局居中遮罩 / TOC / 取消]
    L --> I[等待输入 / 归还全局名额]
    I --> Q
```

调度按场景端口代次隔离，最多两项重处理全局并行、同一场景独占，最多 32 项排队。排队与用户输入等待暂停期限；输入等待保留场景锁保护 CRS/弹窗上下文，同时归还全局处理名额，输入后重新排队继续。取消立即返回结果，原生不可中断工作仍保留场景锁直到退出，迟到资源沿原补偿机制清理。端口替换的新代次不被旧代次场景锁拦住。默认总执行上限 30 分钟、连续无可观测进度上限 120 秒；`timeoutMs` 和 `idleTimeoutMs` 可覆盖，实际计数推进刷新停滞时间，重复心跳不刷新。

前台任务自动驱动原有居中全局遮罩，文件名、阶段、真实计数和取消都在遮罩内；旧首屏 loading 与导入任务生命周期独立，互不关闭。`activity: background` 或 Agent/inline/恢复入口只保留 TOC 记录。等待输入时不显示该项遮罩，避免盖住坐标弹框。TOC 优先保留仍运行任务，再补最近历史。

`fetchImportArrayBuffer` 只下载一次，HTTP 非成功显式失败，取消会中止 fetch/reader。压缩或缺少可信长度时不假造总量；已知长度且不超过 64 MiB 时单一缓冲接收，未知长度/更大响应按块收集再合并，不根据任意长度头无限预分配。GLB 的实例 `Resource` 只接管根文件下载，保留原 URL、clone/derived 行为与相对纹理路径，不改全局 SDK。坐标元数据只读 GLB 20 字节头和 JSON chunk，不复制整包 BIN；模型仍等公开 ready/error 后提交。大 GeoJSON/CZML/GLB JSON chunk 通过临时 JSON Worker 读取和解析，取消即 terminate，完成即释放；最终对象仍需占用内存。

| 路径 | 当前性能措施 | 能力边界 |
|---|---|---|
| OL/通用文件夹与归档 | 逐项解析消费，Blob 即时纳入补偿；解析缓存注册后释放；GeoJSON 不再 stringify/parse 往返 | 归档展开仍持有包内资源；单个 ZIP 解压、SHP/KML/CSV 部分 SDK/同步解析不可抢占 |
| OL FeatureCollection | 每 256 要素转换/重投影后让步与检查取消 | 单个特别复杂的几何仍可能长时间执行 |
| OL 地参单波段 TIFF | 初始色带最多 16 个 64×64 窗口、65,536 个输出样本；原图按需瓦片 | TIFF 压缩 strip/tile 的实际解码与网络范围由文件布局决定；估计色带不裁掉真实极值 |
| OL 非地参 TIFF | 与 Cesium 共用 2048² 像素/4096 边长预算；多光谱预览只读 RGB；RGBA 转换分批让步 | 范围仍按原尺寸，查询按源文件单像素窗口返回原始各波段；显示预览经过重采样 |
| Cesium TIFF | `fromBlob`、最长边 4096、预览至多 2048² 输出像素，复用 common 分源窗口读取；原 File 保留 | 预览有重采样，源数据不改变；巨大压缩 strip 仍可能产生较大解码内存 |
| Cesium 多文件 | 同批逐项准备/提交，GeoJSON/SHP/CZML 阶段让步，大 KML 高度统计避免 spread 参数溢出 | SDK 内部实体构建、纹理解码/GPU 上传仍不可完全抢占 |

示例菜单末两项现在为本地 `glb/drone.glb`（964,012 字节）与 `glb/player/UAL1_Standard.glb`（3,749,364 字节），两个菜单共享相同 pipeline 路径。失效武汉端点与大型广西大学样例链接已移除，历史 `baimo/gxu` 事件映射到轻量替代物。

本轮[方案](../TODO/2026-12-14-large-data-import-pipeline-plan.md)与[日志](../LLM_record/26-12/2026-12-14/2026-12-14-large-data-import-pipeline.md)记录验证与残余限制。用户最终要求只做代码测试/debug，因此最终遮罩/菜单外观、触屏和真实 GPU 性能不记为已验收。

开发代理使用 `scripts/devProxyRules.ts` 完整路径段匹配，避免 `/tiles` 截获 `/tileset`；本地 city 根请求已只读验证为 200。

最初自动验证及限制见[实施日志](../LLM_record/26-12/2026-12-14/2026-12-14-unified-data-import-pipeline.md)，最新大数据增强见上节链接。构建和单测不能代替视觉/GPU与触屏实机验收。
