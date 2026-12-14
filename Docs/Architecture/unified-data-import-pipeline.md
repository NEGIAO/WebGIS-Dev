# 外部数据导入统一 Pipeline

核对日期：2026-12-14。接口以 `frontend/src/domains/common/data-import/pipeline/types.ts` 为准；设计依据见[调研方案](../TODO/2026-12-14-unified-data-import-pipeline-plan.md)。

## 入口与依赖

用户发起的上传、共享资源、建筑抓取和 Georef 还原使用 `common/data-import/importIntake.ts` 的 `importIntoActiveScene`；Home 由 `useDataImportCoordinator` 管理 loading。`executeImport` 通过实例场景端口调用引擎实现，不让 common 引用 OL/Cesium SDK。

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

开发代理使用 `scripts/devProxyRules.ts` 完整路径段匹配，避免 `/tiles` 截获 `/tileset`；本地 city 根请求已只读验证为 200。

本轮自动验证及限制见[实施日志](../LLM_record/26-12/2026-12-14/2026-12-14-unified-data-import-pipeline.md)。真实 WebGL、大文件、远程源与触屏仍需实机验收；浏览器工具初始化失败，不能将构建和单测等同于视觉验收。
