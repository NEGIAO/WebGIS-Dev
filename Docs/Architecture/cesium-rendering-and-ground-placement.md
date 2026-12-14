# Cesium 渲染、贴地与资源预算

本页记录当前 Cesium 场景的性能治理边界和模块职责。调研与阶段验收见[已批准方案](../TODO/2026-12-14-cesium-performance-grounding-rendering-unification-plan.md)，实施记录与验证范围见[实施日志](../LLM_record/26-12/2026-12-14/2026-12-14-cesium-performance-grounding-rendering-implementation.md)。

2026-12-14 交付约定：本轮代码实施与文档收口已完成；用户明确要求停止测试，由另一个并行 Agent 负责 debug。本页说明实现契约；最终运行验证、真实数据与多设备性能结论由该调试任务回填。

## 模块关系

```mermaid
flowchart TD
    Container[CesiumContainer 装配] --> Bootstrap[useCesiumBootstrap 场景生命周期]
    Bootstrap --> Camera[cameraRefreshScheduler 相机 UI 调度]
    Bootstrap --> Mode[useCesiumRenderMode 连续渲染租约]
    FX[云 / 风 / 流体 / 人物漫游] --> Mode
    Bridge[cesiumPresentationBridge] --> Labels[cesiumLabelLayout 标签布局]
    Container --> Bridge
    Labels --> Scene[Scene.requestRender]
    Camera --> HUD[相机姿态 / 导航 HUD]
    Import[统一导入 / TOC 操作] --> Ground[groundPlacementService]
    Ground --> Vector[vectorGroundStrategy]
    Vector --> Snapshot[sourcePlacementSnapshot 按 Entity 弱键保存原 Property]
    Ground --> Tiles[tilesetGroundStrategy / tilesetTerrainFit]
    Ground --> Model[modelGroundStrategy]
    Provider[地形 Provider 切换] --> Ground
    Loaders[Tileset URL / 文件 / 样例 / Ion / I3S / OSM / Google] --> Budget[resourceBudget 参数单一入口]
    Budget --> Scene
    Tiles --> Scene
    Vector --> Scene
```

## 贴地与恢复

`groundPlacementService` 是宿主唯一门面；类型差异留在策略中。矢量贴地前以 `sourcePlacementSnapshot` 保存会被覆盖的原始 `Property` 引用，包括缺省 `undefined`；不能把“恢复原始高程”实现为写一组猜测默认值。快照通过 Entity 键的 WeakMap 持有，Cesium 原对象不进入 TOC 或 Vue 深响应式状态。

GeoJSON/KML/SHP 的 SDK 加载选项使用 `clampToGround:false`，避免快照之前先改写源图形；KML 预处理保留 `altitudeMode`、`gx:altitudeMode` 和 `extrude`，仅做命名空间归一与必要的坐标重投影。可逆贴地后置于统一策略。写属性前比较 `ConstantProperty.getValue()` 的常量值，避免将 Property 包装对象与 primitive 直接比较后每次重建属性；动态 Property 保留原定义。corridor、rectangle、ellipse 与 polygon 的两端高度参考均纳入快照。

矢量策略把大型实体列表分批执行；每批检查当前 provider、数据源存活与任务代次。新 fit/reset 必须使旧批次失效，移除图层后也不能有迟到写入。切回椭球地形应撤回本次贴地覆盖；恢复后的字段、含 Z 坐标的几何与源位置语义要保持一致。修改外观的编译器不得回放旧的贴地字段。

3D Tiles 以有效 terrain samples 与基底样本估算单一垂直位移；合法海平面高度 `0` 必须参与计算，不能把全零样本作为 provider 未就绪的哨兵。失败、不可用、过期采样由明确状态和代次判断。配准矩阵必须组合原始 `modelMatrix`，切回椭球或 reset 后恢复原始矩阵。

用户重置或通过 `setTilesetHeight` 手动改高时，先递增该 Tileset 的 fit generation，再改矩阵与高程记账，防止同一个 provider 上的迟到采样覆盖更新的操作。关闭地形直接走 reset，不依赖旧记录必须带有基底采样。采样任务失效表示后续结果不再提交，并不表示网络传输已物理取消。

单体 GLB 是刚体放置：原点高度不等于几何底面高度。一个 Tileset 的根矩阵无法表达不同建筑在起伏地形中的每栋独立位移。连续倾斜摄影也不宜按建筑方式拉平顶点。真实数据需先核验 CRS、垂直基准、原点、采样密度与残余误差，再决定全局配准、局部区域配准或数据预处理；不使用私有 GPU/瓦片字段承诺通用逐栋贴地。

glTF/GLB 继续沿用既有模型 offset/height-reference 策略；本轮的源 Property 快照精确恢复承诺针对矢量 Entity，不把模型高度偏移复位表述为所有模型的 absolute/relative 语义已无损往返。

## 渲染调度与生命周期

`acquireContinuous(viewer, tag)` 返回绑定原 Viewer 的幂等释放函数；消费者保存该函数，关闭、失败和销毁时调用。不能在清理时重新 `getViewer()` 并释放到可能已替换的场景。云、风、流体和人物漫游需要逐帧推进；静态场景变化仍应显式请求新帧。

相机派生 UI 由 `cameraRefreshScheduler` 合并 `camera.changed`，限制刷新频率，`moveEnd` 立即提交最终状态。HUD 写入比较值变化；导航目标存在但相机不动时不需要每帧坐标转换。隐藏场景注销或停止派生 UI 更新，恢复时补一次当前状态。

标签布局按 owner 保存动态性分类，只在存在动态候选且引擎活跃时订阅时钟；静态标签响应相机和内容变更。隐藏引擎停止布局和动态时钟订阅。timer、相机和 clock listener 必须跟随布局器销毁。

当前全局 `ENABLE_REQUEST_RENDER_MODE` **仍为 false**。本轮完成消费者和无条件工作治理，不用自动化样例的 HUD 帧率替代开启门槛：route-fly、动态 Entity、时间光照与第三方导航插件等仍需公开 API 生命周期核验和真实 WebGL 场景验收。生产不默认显示 Cesium 内置 FPS 字样；开发与用户显式诊断入口继续可用。

此次没有将整套场景改为按需绘制，也没有改写高级特效与大气渐隐所有 `preRender` 路径。后续启用时仍需盘点独立 CZML/CallbackProperty、绘制预览与特效的帧请求。RouteFly 跟随会改变相机，通常能触发新帧，不能仅因它订阅 clock 就断言其会冻结。

## 资源预算单一入口

`resourceBudget.ts` 统一 Tileset 构造选项；`withCesiumTilesetResourceBudget` 保留合法调用方覆盖，丢弃 Cesium 1.146 不支持的旧 `maximumMemoryUsage`。标准 profile 保持安装版有效默认 `512 MiB cache + 512 MiB overflow`；Google Photorealistic 保留已有 `1536 MiB + 512 MiB`。既有 SSE 和地形细节数值在没有可靠 P0 对比数据前不调整。

该阶段是参数统一与安装版本兼容性治理，尚无降低显存占用或提高流畅度的实测结论，设备质量分档和采样预算调优尚未实施。

Terrain Globe 的 `tileCacheSize` 是 tile 数量，Tileset 的 `cacheBytes` 是字节预算，两者不能混用。ArcGIS 的静止/移动 SSE 和缓存、其它 terrain 的原值分别以命名 profile 维护。Tileset cache 是 Cesium 用于 LOD 的估算内存预算，不是整个浏览器或 GPU 的硬内存上限；纹理、影像、地形、特效及导入 ZIP/Blob 还有额外开销。

## 测量口径

每次记录数据规模、文件/服务类型、CRS/垂直基准、provider、相机位置、viewport、DPR、特效与标注开关、冷/热缓存。分别测稳态空闲、相机移动、数据加载、地形切换和图层删除；CPU/GPU/长任务与 p50/p95 需要常规浏览器工具及真实设备采集。

Cesium HUD 在后台测试页面可出现 0 FPS 与高刷新率之间的波动；不以它独自证明性能改善。Vitest 只能验证属性可逆、代次隔离、资源租约和配置覆盖等确定性契约，不能证明用户 GPU 的流畅度或功耗。

P0 目前仅有样例局部观察，没有可靠 CPU/GPU、p50/p95 和修改前后对照基线。最后一轮 ConstantProperty 去重、拉伸图形快照补全、Tileset 手动操作竞态及 KML 源语义修正依用户最新要求未重测；日志中的早期通过结果不能代表最终工作区已经通过，调试由并行 Agent 继续。

## 官方 API 依据

- [Scene 的按需渲染](https://cesium.com/learn/cesiumjs/ref-doc/Scene.html)：`requestRenderMode` / `requestRender` 与时间变化参数。
- [Cesium3DTileset 构造和缓存](https://cesium.com/learn/cesiumjs/ref-doc/Cesium3DTileset.html)：SSE、byte cache、估算瓦片内存及动态加载状态。
- [Model](https://cesium.com/learn/cesiumjs/ref-doc/Model.html)：公开异步加载与模型状态。
- [Terrain sampling](https://cesium.com/learn/cesiumjs/ref-doc/global.html#sampleTerrainMostDetailed)：地形高程采样能力与 provider 条件。
