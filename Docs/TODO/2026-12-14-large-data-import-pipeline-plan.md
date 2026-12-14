# 大数据导入 Pipeline 增强方案

> 状态：🔵 实施中
>
> 公共进度与调度、双引擎性能修复、轻量样例和居中遮罩已实施并自动验证；最终 UI/触屏外观与各类真实大数据验收待人工执行。实现与限制见[现行架构](../Architecture/unified-data-import-pipeline.md)和[日志](../LLM_record/26-12/2026-12-14/2026-12-14-large-data-import-pipeline.md)。

日期：2026-12-14（Asia/Shanghai）。任务等级：L3。用户已在当前会话授权综合调研、统一修复和性能增强；在既有统一 pipeline 上实施，不另建注册体系。保留工作区已有修改，不执行 Git 写操作。

用户最终补充：禁止 computer-use/浏览器操作，后续只做代码测试/debug；移除失效武汉建筑与大型广西大学模型样例入口，替换为 public 中无人机和人物模型；优化窄菜单换行和进度界面，保留居中全局遮罩及遮罩内阶段文案，撤销浮动进度面板。此前浏览器验证记录仅作为历史证据，不继续浏览器操作；大模型未下载保存到仓库，无本地大文件可删。

## 症状、根因与范围

用户提供的远程校园 GLB 约 32 MB，下载与 SDK 准备阶段没有连续反馈。现有公共任务只提供阶段和终态；上传 coordinator、OL、Cesium 各自操纵同一布尔遮罩，样例和 URL 入口又未必经过遮罩。文件批次无界并行扩大解析和 GPU 资源峰值；固定两分钟 deadline 会误杀仍在传输的大数据。OL 统计色带会先解码整幅 TIFF，Cesium TIFF 按原尺寸解码和建 canvas，矢量整批转换也会长时间占用主线程。

影响：公共 pipeline/来源获取、全局 loading 与 TOC 活动、OL 解析与注册、Cesium 模型/栅格/批次。既有 registry、TOC adapter 和 commit 所有权边界继续复用。

## 方案比较与选择

只给 GLB 补遮罩无法覆盖其它入口；给所有 SDK 伪造百分比会误导用户；预下载后改 Blob URL 会破坏 glTF 相对资源。因此选择公共任务契约提供真实阶段进度、原生不可观测阶段使用不定进度，下载 helper 与引擎 Resource 实例适配结合；限制并发和分块主线程任务，栅格采用明确的统计/预览预算。

```mermaid
flowchart TD
    E[上传 / URL / 样例 / 在线服务 / 共享] --> P[统一任务与有界调度]
    P --> F[可取消流式获取 / 字节进度]
    F --> D[引擎 driver / 分块解析 / 栅格预算]
    D --> C[真实注册 / TOC ack / commit]
    P --> S[轻量任务摘要 / 节流更新]
    D --> S
    S --> U[全局导入反馈 / TOC / 取消]
    C --> H[既有图层 owner 与健康]
```

## 实施契约

- `ImportContext.reportProgress` 接收 stage、message、loaded、total、unit；摘要只保存脱敏标量，切换阶段清除旧百分比，未知总量不伪造百分比。高频进度限频发布，阶段和终态立即发布。
- `ImportRequest.activity` 区分 foreground/background；默认前台，Agent/inline/恢复默认后台。所有 running 任务在活动列表可见；等待用户输入时不遮住输入框。
- 公共下载工具使用 Fetch reader、AbortSignal、HTTP 检查和实际字节数；Content-Length 不可信或压缩时不假定总量。不额外发 HEAD，不重复下载。
- 限制同时执行任务与同场景重任务，批次逐项处理；排队与输入等待暂停 deadline。明确绝对时间上限与停滞 deadline，实际进展刷新停滞时间。
- OL 按批转换要素、按项解析、及时转交/回收 Blob；TIFF 初始统计限制样本，估计范围不裁掉真实极值。
- Cesium GLB 只读头与 JSON chunk 提取坐标，通过实例 Resource 保留相对资源基址；批次串行，TIFF 首屏预览限制像素。成功仍须 ready、真实注册和 TOC ack。

## 验收与边界

契约测试覆盖阶段重置、未知长度、取消流读取、进度节流、排队取消、停滞与绝对超时、晚到结果与资源释放；引擎测试覆盖大 GLB 元数据读取预算、相对资源、批次并发、矢量分批和 TIFF 预算。运行类型检查、相关与全量测试、构建、ESLint 和仓库门禁。对用户 URL 做实际 HTTP 测量，并尝试浏览器验收；未执行的 WebGL/触屏检查明确列出。

单个同步 JSON.parse、SDK 内部 GPU 工作仍不可完全抢占，不承诺任意数据规模恒定帧率；不把原始模型自动改为 3D Tiles，不改变原数据精度。后续结论与实际结果进入实施日志和现行架构文档。
