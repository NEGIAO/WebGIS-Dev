# Cesium 性能、贴地与渲染历史问题统一调研及修复方案

> 状态：🔵 实施中（V3.7.64 核心治理均已落地：按需渲染 `ENABLE_REQUEST_RENDER_MODE = true`、四层渲染金字塔、`ExtrudedBuildingBatch` 逐栋真地形贴地+裙边、`VectorPrimitiveBatch` 异步贴地、3D Tiles 贴地 3.0 精修与四路审查修复；仅剩真实多设备 GPU 性能基线与陡崖/倾斜摄影实机验收待补）
> 日期：2026-12-14（2026-12-30 V3.7.64 进展回填）
> 版本基线：V3.7.35（当前对照：V3.7.64）
> 调研依据：仓库静态代码与现有测试、现存 Cesium TODO/维护记录、安装的 Cesium 1.146 类型和源码、Cesium 官方在线 API 文档。

## 结论先行

> **V3.7.64 最新进展（2026-12-30）**：原 P1–P3 关键债务已全部在当前代码中解决——① `ENABLE_REQUEST_RENDER_MODE = true` 已启用（`debugShowFramesPerSecond = true` 按用户决定生产常开）；② 大规模矢量与建筑迁入四层渲染金字塔（`vectorRenderPipeline.ts` / `VectorPrimitiveBatch` / `ExtrudedBuildingBatch` / 3D Tiles 1.1 切片引擎）；③ GeoJSON/SHP 建筑群已落地真逐栋 DEM 贴地 + 立面裙边，3D Tiles 已升级为紧包络各向异性网格 + 基线/残差拆分 + 视野高密子网格的贴地 3.0；完整现状架构见 [`cesium-rendering-and-ground-placement.md`](../Architecture/cesium-rendering-and-ground-placement.md)。

调研时的问题来自三类历史债务；以下描述为实施前发现，修复现状见紧随其后的阶段交付表：

1. **空闲渲染负载没有真正收口**：项目已有 requestRenderMode 管理器和连续渲染租约，但总开关仍为 `false`；Viewer 还总是开 FPS 调试显示。按需渲染收益因此没有进入当前实际运行路径。
2. **贴地状态不可逆且存在错误判定**：矢量贴地会覆盖部分源高度属性而不保存快照；重置只是清掉贴地标志，不能恢复数据；3D Tiles 的全零高程采样被当成“地形未就绪”，合法海平面数据会漏贴。大矢量切换地形还同步遍历并重复写实体属性，可能造成主线程尖峰。
3. **大数据质量、资源预算和真实几何限制没有统一说明**：3D Tiles 使用一个整体矩阵偏移配准，无法消除山地区域内每栋建筑的局部高差；不同来源的 SSE/缓存参数分散，部分旧参数与 Cesium 1.146 类型不匹配；用户可见的“贴地”“渲染慢”“模型漂浮/埋地”因此容易被误归为同一种问题。

建议以一个 **Cesium 体验治理批次**处理：先建立真实设备和数据规模基线，再修复可逆性与错误判定，接着分阶段开启按需渲染、清理逐帧工作、统一 3D Tiles 质量/内存策略，最后用数据类别和误差指标验收贴地。目标不是用降低画质掩盖错误，也不是把任意模型拆成碎片；数据形态本身无法满足的逐栋贴地能力要明确列为输入数据/预处理边界。

**执行决定与进度（2026-12-14）**：用户已批准 P0–P4，并选择先用仓库样例、稍后补真实问题数据；随后明确要求本 Agent 落实代码和文档，停止测试，debug 交给另一个并行 Agent。依 `Force_command.md` §0 当前用户指令优先，不再复跑测试、类型/lint、构建或门禁。此前的测试通过数只作为历史验证点，**最后终审补丁不在该验证结果内**。

| 阶段 | 本轮交付 | 未完成/交接边界 |
|---|---|---|
| P0 | 镇远 city 样例局部观察与测量限制落文档；两点基底采样估算位移 +822.5m、残余高差 293m | HUD 自报 129–144 FPS 后台会变成 0 FPS，不能充当可靠 CPU/GPU/p50/p95 或前后对照基线 |
| P1 | 矢量原始 Property/缺省态恢复、后置可逆 clamp、0m 有效采样、分批/代次保护；补齐 KML 高程语义、ConstantProperty 幂等、三类拉伸参考与 reset/slider 竞态 | 最后补丁和真实 KML SDK/地形解析未重测，由并行 Agent debug |
| P2 | 相机/导航事件合并、标签 clock 生命周期、连续渲染租约、导航 listener 清理、鼠标拾取门控、隐藏态时钟暂停、HiDPI DPR 封顶、特效/流体懒挂载、并正式开启 `ENABLE_REQUEST_RENDER_MODE = true`（保留一键回退开关）；`debugShowFramesPerSecond = true` 按用户决定在生产环境永久常开 | 真实设备/WebGL 空闲 GPU 与帧率实测待人工复核 |
| P3 | Tileset/terrain 参数入口统一、旧无效字段清除，保留原有有效缓存/SSE/terrain 数值 | 没有设备分档与采样预算调优，也无内存/帧时改善实测结论 |
| P4 | 数据能力边界、残余误差解释与交接验收项成文 | 等真实问题数据、地形和目标设备，由并行调试/后续数据任务完成 |

本次实施日志：[代码变更、未重测清单与交接边界](../LLM_record/26-12/2026-12-14/2026-12-14-cesium-performance-grounding-rendering-implementation.md)。本轮实施已交付不等于原提案所有性能目标已验收，因此方案保留“实施中”，不虚标归档。

## 调研范围与方法

- 容器与 Viewer 初始化：`CesiumContainer.ts`、`useCesiumBootstrap.ts`、`CesiumAdvancedEffects.ts`。
- 渲染模式与逐帧任务：`useCesiumRenderMode.ts`、云/风/流体/漫游、场景 HUD 与 FPS 监视。
- 地形与贴地：`groundPlacementService.ts`、三种 ground strategy、`terrainSampling.ts`、`terrainClampService.ts`、`tilesetTerrainFit.ts`、各格式 loaders。
- 3D Tiles / GLB / 实体和图元的显存、LOD、导入规模与管理闭环。
- 已有历史方案：requestRenderMode 按需渲染方案、3D Tiles 大面积贴合方案、逐体地形贴合搁置方案，以及本批次 Cesium 导入、地形重贴和模型就绪改动。
- 外部 API 只按 Cesium 官方当前 ref-doc 核验；具体落地前仍以仓库安装的 Cesium 1.146 本地声明和运行实测复核，避免把跨版本签名或内部字段当成契约。

## Mermaid：当前调用关系与修复边界

```mermaid
flowchart TD
    UI[Home / CesiumContainer / TOC] --> VIEWER[Viewer 与 Scene 初始化]
    VIEWER --> MODE[连续渲染租约 / requestRenderMode]
    VIEWER --> FRAME[postRender / preRender / HUD / 特效 / FPS]
    MODE --> FRAME
    IMPORT[文件 / URL / 样例导入] --> SOURCE[Cesium DataSource / Model / 3D Tiles]
    SOURCE --> TOC[loadedDataSources + Cesium TOC adapter]
    TERRAIN[地形 Provider 切换] --> SAMPLING[terrainSampling + tileset 基底采样]
    TOC --> GROUND[groundPlacement 门面与策略]
    SAMPLING --> GROUND
    GROUND --> ENTITY[矢量 / GLB 原始高度语义]
    GROUND --> TILE[Tileset 整体 modelMatrix 与残余误差]
    PROFILE[本地测量 / 真实设备与数据矩阵] --> MODE
    PROFILE --> FRAME
    PROFILE --> SAMPLING
    PROFILE --> TILE
```

## 已核实的问题与判断

| 优先级 | 发现 | 证据与影响 | 判断 / 建议 |
|---|---|---|---|
| P1 | 按需渲染开关与消费者覆盖（2026-12-29 已开启） | 已补齐 `FirstPersonFlyController`、`useCesiumCameraEnhanced`、`useCesiumDrawMeasure`/`drawHandleRegistry`、`drawPolygon`、`NavigationViewModel` 及可见动态 `CZML`/时序数据源的连续渲染租约或 `requestRender()`，正式将 `ENABLE_REQUEST_RENDER_MODE` 切换为 `true`（保留单行回退开关）。内置 `debugShowFramesPerSecond = true` 按用户锁定决策在生产环境永久常开。 | 已启用按需渲染（可一行回退 `false`）；仍需真机/独立 WebGL 实测静止 60s GPU 与各动态消费者无冻结。([Scene](https://cesium.com/learn/cesiumjs/ref-doc/Scene.html)、[显式渲染说明](https://cesium.com/blog/2018/01/24/cesium-scene-rendering-performance/)) |
| P1 | 矢量“恢复原始高程”会丢源语义 | **已修**：GeoJSON/KML/SHP 加载不先用 `clampToGround` 改写源 Graphics；Entity 的原始 `Property` 对象及缺省 `undefined` 由 WeakMap 快照；每 250 Entity 合批 fit/reset，provider、owner 与代次守卫阻止旧批次覆盖；reset adapter/store 异步端到端等待。 | `terrainGroundPlacement`/样式回放自动化已覆盖 XYZ 几何、高度、默认值、CallbackProperty 身份、属性样式替换和 600 实体 stale cancel。真实数据 datum/地形仍归 P4。 |
| P1 | 合法的海平面地形会被误判未就绪 | **已修**：移除“样本全为 0 即未就绪”的 Sentinel；有效样本比例/采样失败/Provider 代次决定可用性，零值正常进入 Tileset 分位配准；同一 Tileset 的采样任务有 generation guard。Cesium sampleTerrainMostDetailed 的官方契约将失败样本标为 `undefined` 或拒绝 Promise，并非通过高程数值判 ready。 | 真实 `0m` × 16m 非零 Tileset 底座回归成功下沉 `16m`，并验证无效/过期样本不误写；真实海平面地形服务待 P4。([terrain sampling](https://cesium.com/learn/cesiumjs/ref-doc/global.html#sampleTerrainMostDetailed)) |
| P1 | 大矢量切换地形可能造成主线程长任务 | **实现已改**：贴地属性只在值实际变化时赋值；每 250 Entity 让出一帧并在继续前校验 provider/record membership/generation；跨记录补贴也逐层 yield。 | 未对真实 1k/10k/100k 数据运行 Performance profiler；端到端时延与 p95 帧时待真实数据测量，不以 600 单测 fixture 推算用户数据性能。 |
| P1 | Tileset 全零采样 sentinel 与地形误差相混 | 除海平面问题外，当前 fit 采用有限底座采样，再以 p75 对整个 Tileset 做单一垂直平移；V3.7.36 起新增残差跨度/覆盖率保护与逐顶点贴合兜底（`tilesetTerrainConform.ts`），底部平坦的建筑类数据可逐顶点贴合，倾斜摄影/超覆盖范围仍保留原始高程并告警。 | 把“整体偏移”和“逐建筑/逐节点贴合”作为不同能力。残余 span 大时报告数据局限；按视野/用户选区局部 fit 仅限定估算样本，不改变整幅位移，且仍校验视野外残差。不能把 p75 调成 p100 当成完全贴地。 |
| P1 | Tileset 内存和 SSE 参数分散，旧字段疑似无效 | **P3 已修**：所有本地/样例/URL/Ion/I3S/OSM/Google tileset 入口统一经过 `resourceBudget.ts`；清除无效 `maximumMemoryUsage: 5120`；标准 profile 保持 Cesium 1.146 有效默认 `512+512 MiB`，Photorealistic 保留 `1536+512 MiB`。Terrain tile count 与 Tileset bytes 分开命名；既有 SSE/cache 细节值不改。 | 单测验证覆盖优先、错误值 fallback、保留其他 Cesium options；没有显存实测，预算仅是 tileset LOD 缓存值而非整个 GPU 上限。([Cesium3DTileset](https://cesium.com/learn/cesiumjs/ref-doc/Cesium3DTileset.html)) |
| P2 | 持续渲染下每帧更新 UI 派生数据 | `useCesiumBootstrap.ts` 有 `postRender` 相机姿态/瓦片层级同步；大气渐隐有 `preRender` listener。即使当前没有活动动画，逐帧工作值得按事件变化门控或降采样。 | 先 Flame Chart 核实 CPU 贡献；姿态改为相机变化监听或 5–10 Hz 采样，值未变化不写 Vue ref；大气过渡结束后移除或停更逐帧监听。所有 listener 用 disposer/可见态收口。 |
| P2 | 标签、相机派生 UI 与第三方导航存在多余每帧/监听工作 | **已修当前宿主代码**：静态标签由相机/内容事件触发布局，动态标签只在可见 owner 下订 clock，隐藏态停止；相机姿态 10Hz 合并、导航目标相机变化更新并比较值；Viewer owning lease disposer 幂等。内嵌 Navigation 的 `postRender` disposer 在 destroy 时解绑，未启用 DistanceLegend 不订阅。FPS overlay 线上常开（用户要求实时可见）。 | `ENABLE_REQUEST_RENDER_MODE` 已于 V3.7.63 切换为 `true`（保留单行回退开关），并补齐 `VectorPrimitiveBatch` 异步就绪租约（V3.7.64）；真机空闲 GPU 与各动态特性仍需人工复核。完整边界记录见[当前态架构](../Architecture/cesium-rendering-and-ground-placement.md)。 |
| P2 | Terrain LOD 常驻高细节/大缓存 | `terrainManager.ts:145–169` ArcGIS 地形使用 SSE 3、缓存 1000，其他源恢复 SSE 2、缓存 100；相机移动暂时放宽到 SSE 6。越低 SSE 越积极细分；精细地形会增加移动设备和大区域的请求/内存成本。 | 与官方 Globe 参数对齐，以冷/热视角、地形源和设备 profile 量测后决定动态策略；这是可测质量选择，不能仅凭参数值判定缺陷。 |
| P2 | 高 DPR 渲染与全屏特效需要纳入设备预算 | Viewer 使用 `useBrowserRecommendedResolution:false` 保留 DPR 分辨率；云开启后有云影 + 云两个后处理 stage（不再接管原生天空）与逐帧 BSM 同步，`CloudRenderBudget` 以像素预算与自适应分辨率约束云通道；流体激活也设置 resolutionScale=1、MSAA=4。 | 比较不同 DPR/特效 profile 的 GPU pass 成本；按需提供质量档，不开特效时不要把它混同为基础 Cesium 性能。 |
| P2 | 地形采样量可能放大加载峰值 | Tileset fit 对叶子包围体采样（最多 256 个基底点），后续地形范围采样会构建至 `48×48` 的 ENU 网格；`sampleTerrainMostDetailed` 会按所需最高地形层级取数。多个 Tileset/快速切地形会增加请求和解析量。 | 这项是静态代码估算出的热点，需 profiler 验证实际瓦片去重/请求数。为任务建采样预算、合批去重、取消/过期隔离和可视等待反馈；最高精度采样只用于确有必要的交互。([terrain sampling API](https://cesium.com/learn/cesiumjs/ref-doc/global.html)) |
| P2 | 旧逐体贴地提案包含不稳妥的实现假设 | `2026-11-08-per-model-terrain-clamp-plan.md` 提案依赖 `_sceneGraph`、tile 私有树字段、GPU Buffer 读写及自定义顶点位移；文档自身标记为搁置并要求真实数据/GPU 验证。 | **不应直接照旧方案施工**。使用公开、稳定的层/模型 API 或输入预处理；若用户要求任意合批 mesh 自动拆栋，应先证明分类元数据、瓦片边界、拾取/包围体/样式/资源回收再立项。官方 Primitive 文档指出 batching 对静态数据有显著性能收益，拆散重建可能反向退化。([Primitive](https://cesium.com/learn/cesiumjs/ref-doc/Primitive.html)) |

### 贴地的硬边界（统一对用户的承诺口径）

- **矢量点/线/面**：按要素类型和源高度语义选择 clamp 或 preserve；“恢复原始高程”必须可逆，测地地形切换后由 Cesium 的贴地表达自然跟随。
- **单体 GLB/GLTF**：可以将整个模型视作刚体，以锚点贴合并保持相对内部几何；模型原点在中心时不能把“原点贴地”等同“模型底面贴地”。相对地形高度和椭球绝对高度必须区分。
- **GeoJSON / SHP 合批建筑群（V3.7.64 已突破）**：通过 `ExtrudedBuildingBatch` + `buildingBatchTerrain.ts` 实现逐栋真实地形采样（`≤ 6,000` 栋分批质心/四角，`> 6,000` 栋自适应 DEM 规则网格双线性插值）+ 防悬空立面裙边，切换拉伸字段与分类样式保留已烘焙高程。
- **3D Tiles / 合批 GLB 内含多栋独立建筑**：3D Tiles 已通过「贴地 3.0」（紧包络各向异性网格 + 基线 `modelMatrix` 抬升 + 残差 `R32F` 逐顶点位移 + 视野高密子网格）覆盖城市级建筑白膜，无裙边源数据在极陡崖处仍存在物理边界；单文件打包多栋建筑的任意 GLB 仍维持刚体边界，不以私有缓冲字段承诺通用拆栋。
- **倾斜摄影/连续表面**：不能按建筑方式把顶点拉到地面；先验证数据本身的垂直基准、全局定位与 terrain datum。允许的方案是整体/低频基准校正，并在质量信息中公开残余误差。

## 批准的统一实施阶段（原目标，完成状态以上表为准）

每阶段单独可回退；阶段 0、1 不降画质。阶段 2 的画质参数只有 profile 实测后定值。

| 阶段 | 目标 | 主要工作 | 放行条件 |
|---|---|---|---|
| **P0：基线与诊断** | 把“卡顿”变成可定位的耗时 | 本地-only 诊断：帧时 p50/p95、静止时帧数与 CPU、Tileset 当前/峰值内存估计、pending/processing tiles、首屏/数据导入/地形切换时长、采样点数/用时、活动连续渲染 lease。标清地图/相机/特效/数据集。 | 不写后端，不采集个人数据；同数据同视图可复跑；交付前后对比表。 |
| **P1：贴地正确性与代次安全** | 修复已核实的数据破坏/误判 | 每图层贴地源快照；原始坐标和语义可恢复；删除 0 高程就绪 sentinel；采样/provider 切换代次校验；切换地形时值变更才写、长列表可分帧。 | 原始→地形 A→地形 B→椭球→reset 多轮后源坐标完全一致；海平面零高程场景能 fit；切换期间无旧任务覆盖。 |
| **P2：渲染治理** | 降低静止场景成本，不损失交互流畅度 | 门控 label `clock.onTick` 扫描、postRender Vue 更新、导航目标 preRender；检查全部 `acquireContinuous/releaseContinuous` 配对；按需帧变更补齐 `requestRender()`；总开关可回退，先 dev 再分场景实测。 | 空闲 CPU/GPU 与帧请求明显下降；相机、导入、WebGL ready、时间光照、静态/动态标签和特效开关无冻结/黑帧。 |
| **P3：数据与质量预算** | 大数据卡顿有明确 QoS，而非无界缓存 | 统一地形/3D Tiles 构造器；根据真实业务 profile 设置 Terrain/Tileset SSE、`cacheBytes`、overflow、foveated/dynamic SSE；导入和地形 fit 控制解析/采样预算；静态批量图元尽量保留 batch，重型特效显式开关并测成本。 | 低/中/高设备 profile 下帧时、内存、请求数有对比，质量差异有验收阈值；图层删除/切换释放资源。 |
| **P4：数据治理与体验收口** | 处理引擎无法推断的数据错误 | 诊断数据坐标/垂直基准与 Tileset 残余误差；残余超阈值提供明确提示；按输入类别决定支持/限制/建议预处理；完整双引擎验收矩阵。 | 公共样例、真实问题数据与多设备通过；未支持的“任意合批模型逐栋贴地”明确说明，不再静默承诺。 |

### 先验诊断矩阵

对每个测试数据记录：文件/服务、要素数或 Tileset tile 数、纹理尺寸、原始 CRS/垂直基准、地形 provider、起始视角与相机高度、地形是否已热缓存、设备/浏览器/DPR。否则不同条件的 FPS 和贴地误差不可比较。

| 场景 | 操作 | 指标 |
|---|---|---|
| S0 空闲 | 进入 3D、等 tiles 稳定、鼠标静置 60 秒；有/无特效、有/无动态标签分别跑 | 帧数、CPU、GPU、功耗/温度、活跃 lease、label layout ms、idle p95；另测 3D 隐藏态 Clock/listener CPU |
| S1 相机 | 固定 3D Tiles 视角，连续旋转/缩放/平移；停止后看边缘 tiles 补载 | 帧时 p50/p95、输入停手到细节稳定时间、请求数、tile queue |
| S2 Tileset | 本地 city、外部白膜、倾斜摄影分别冷/热加载及漫游 2 分钟 | 首次可见/稳定时长、SSE、`totalMemoryUsageInBytes`、GPU 进程显存、失败/重复请求 |
| S3 矢量规模 | 1k/10k/100k 点线面 GeoJSON；含 3D 高度、拉伸面、KML absolute | 导入时长、首帧、地形切换 p95、主线程 long task、绘制/标注开关成本、reset 值差 |
| S4 地形往返 | 椭球↔真实地形 A↔真实地形 B 连续切换 5 次，包含零高程/高差区；分别用 1k/10k/100k 矢量规模 | fit time、采样数、offset/residual、原值恢复误差、主线程任务峰值、race/过期任务计数 |
| S5 组合压力 | 地形 + 城市 tileset + 多矢量 + 一个 GLB；逐个开云/风/流体/漫游 | lease 计数、帧时/CPU/GPU、内存峰值、关闭后是否回到 idle baseline |
| S6 资源生命周期 | 重复导入/删除、切引擎/返回、开关地形、退出场景 | WebGL context loss、监听器/实体/primitive/Blob/terrain queue 是否增长 |

设备至少覆盖：桌面集显、桌面独显、当前主流手机；同一场景固定 viewport 和 DPR。真实硬件/数据不足时标记“未验证”，不以 Vitest 或 F12 模拟替代。

### 建议验收门槛（P0 测完后锁定）

- 静止无动画场景应停止持续全帧提交；与当前基线相比 idle CPU 至少下降 30%（若基线已低，以不回归功耗/CPU并减少渲染帧为准）。
- 相机交互不得新增可感知断帧；对同设备基线，交互 p95 帧时不恶化超过 10%，加载稳定时间不恶化超过 15%。若设备未达到 30 FPS，按实际起始基线和可感知输入延迟定义修复目标。
- 地形切换须无卡死：1k 要素端到端 ≤ 300 ms；10k/100k 先以当前数据测基线，目标分帧处理、单个主线程任务 < 50 ms，而不是宣称总工作能在 50 ms 完成。
- 贴地恢复后源属性/位姿误差：矢量图元坐标及高度参考精确等于导入快照；整体 Tileset 矩阵误差在浮点精度内；海平面高程 0 不触发“地形未就绪”。
- 性能参数变化需要质量边界：视野中心细节按设计保持，边缘/远处允许经 SSE 降低；不可把帧率改善建立在无记录的全局降精度上。

以上阈值是**提案起点**；第一次基线若显示不适用，应在实施日志中调整理由，再作为验收基准，不能事后为了“过线”改目标。

## 候选方案比较

| 方向 | 方案 | 优点 | 风险 / 结论 |
|---|---|---|---|
| 静态渲染 | A. 维持连续渲染；B. 用现有租约启用按需渲染，连续动效声明 lease | B 直接消除 idle frame 工作且已有管理器和大部分 `requestRender` 站点 | 漏 lease/requestRender 会冻结特性；选择 B，先补消费者盘点、转场和自动化回归再启用 |
| 贴地恢复 | A. reset 写一组猜测默认值；B. 每图层存被覆盖源属性快照 | B 保护 GeoJSON/KML/CZML 的原语义，可逆 | 快照必须脱离 Vue proxy、随记录删除而释放；选择 B |
| 海平面采样 | A. 用“高度全零”推断未就绪；B. 用样本有效率、Provider 代次/错误和显式 ready 状态 | B 不把合法地形数值当状态 | provider 可能在返回有效但粗糙 0 高程时仍未最终就绪；通过真实 terrain 和 provider 契约定义，选择 B |
| 多栋刚体贴地 | A. 自研 WebGL buffer/瓦片私有字段修改；B. 保持单体刚体、支持可靠分块/特征的官方路径或数据预处理 | B 不破坏 Tileset batching、包围体、拾取、LOD、样式与 GPU 资源共享 | 无可拆分元数据的合批 GLB 无通用逐栋保证；选择 B，并把能力限制说清楚 |
| 画质/内存 | A. 一套常量 SSE/cache；B. 实测后分低/平衡/高档并记录设备/场景 | B 能匹配移动/桌面和小/大数据 | 档位增加组合测试成本；选择 B，默认档位保留可回退 |

## 批准时的实施文件面（实际变更见实施日志）

- 渲染：`composables/interaction/useCesiumRenderMode.ts`、`composables/core/useCesiumBootstrap.ts`、`components/CesiumAdvancedEffects.ts`、连续渲染消费者及相关测试。
- 贴地：`composables/dataImport/loaders/utils.ts`、`composables/terrain/groundPlacementService.ts`、`strategies/vectorGroundStrategy.ts`、`dataImport/loaders/tileset/tilesetTerrainFit.ts`、`terrainSampling.ts` 与 round-trip tests。
- 资源预算：`dataImport/loaders/tileset/tilesetSampleLoaders.ts`、远程/Cesium adapter 与 overlay loader；统一 SSE/cache 单一策略入口，增加内存/LOD 指标测试。
- 文档：实施日志、Cesium 架构/数据导入说明、`Docs/TODO/bugfix-optimization-plan.md` 销项/后续及 `frontend-structure.md`（仅新增文件时改树）。代码变更完成后按规范统一版本记录。

不建议在第一批扩大到 Cesium 大组件搬迁、Three.js 特效重写、换地形服务商、依赖升级或后端部署面；这些会引入新变量，破坏本轮历史债务的对比基线。

## 后续 P4 需补充的数据

目前可直接复跑的仓库样例包括 `frontend/public/tileset/city/`、`drone.glb`、`UAL1_Standard.glb`；但它们不能替代你反馈过的**卡顿/漂浮/埋地真实数据**。进入 P0 后需要至少 2 份代表性数据：

1. 真实出问题的 3D Tiles（白膜/建筑或倾斜摄影之一）及其真实地形 provider；
2. 含 3D coordinates/absolute altitude 的矢量图层，最好再有含多栋建筑的 GLB。

如果不方便直接放入仓库，可以在本机提供可访问路径，仅用于本地 profile；日志只记录匿名化尺寸、要素数、格式、CRS/垂直基准和基准指标，不复制数据或密钥。

## 官方资料与版本核验点

- [Scene requestRenderMode / maximumRenderTimeChange](https://cesium.com/learn/cesiumjs/ref-doc/Scene.html)：按需渲染能降低静态场景负载，但应用须为非自动感知的场景改动请求新帧。
- [Cesium explicit rendering guide](https://cesium.com/blog/2018/01/24/cesium-scene-rendering-performance/)：官方旧基准实验 idle CPU 有显著下降；数字只说明方向，不作为本项目保证值。
- [Cesium3DTileset options](https://cesium.com/learn/cesiumjs/ref-doc/Cesium3DTileset.html)：SSE、`cacheBytes` / overflow、动态/注视点 SSE、tiles 状态和估计内存；参数在不同 3D Tiles 内容下应实测。
- [Terrain sampling](https://cesium.com/learn/cesiumjs/ref-doc/global.html)：MostDetailed 按可用最高 terrain LOD 取样；它是地形 provider 的高程采样，不等同当前屏幕内 3D Tiles 深度 clamp。
- [Primitive](https://cesium.com/learn/cesiumjs/ref-doc/Primitive.html)：静态 geometry batching 可显著改善性能，支持批量实例和按实例拾取。
- [Model](https://cesium.com/learn/cesiumjs/ref-doc/Model.html)：官方 GLB/GLTF 入口为 `Model.fromGltfAsync`；仓库已采用，重点应放在成本测量和取消/渲染就绪闭环。

## 已批准的实施边界

1. 用户已批准按 P0→P4 分阶段实施；以可回退、先证据后调参为原则。
2. 暂按“普通矢量与单模型恢复精确；整体 Tileset 做整体配准并报告残余误差；合批多建筑逐栋贴地要求可分割数据”的能力边界设计。真实数据可能促成新的方案，但不以私有 GPU/瓦片字段直接宣称通用支持。
3. P0 先用仓库样例；用户真实问题数据和地形源后续补充。未收到前，该部分结论标注“未验证”。
