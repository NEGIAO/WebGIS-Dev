# Cesium 性能、贴地与渲染统一修复实施

> 日期：2026-12-14 16:25（Asia/Shanghai）
> 任务等级：L3（跨地形贴地、渲染调度与 3D Tiles 资源配置；方案先行并已获用户明确批准）
> 版本：V3.7.35（按用户本次明确指令并入统一版本；本文原过程编号 V3.7.34 仅作追溯）
> 批准方案：[Cesium 性能、贴地与渲染历史问题统一调研及修复方案](../../../TODO/2026-12-14-cesium-performance-grounding-rendering-unification-plan.md)

## 交付状态（2026-12-14 17:46 更新）

本轮确定的代码修复与文档收口已落实。用户最新明确要求“只要方案落实执行完毕就行了，给我落文档；不用测试，有另外一个 agent 正在并行 debug”。依 `Force_command.md` §0/§1 的当前用户指令优先规则，自该指示起停止测试、构建、lint、门禁复跑和新增测试工作，验证交给并行调试 Agent。本次后续只修改文档，不覆盖并行 Agent 正在修改的代码。

| 阶段 | 本轮已落实 | 仍须区别说明 |
|---|---|---|
| P0 | 仓库 city 样例现场观察、采样和 HUD 异常记录、复测口径落文档 | 独立 CPU/GPU/p50/p95、显存及前后可比基线未取得；不能标为完整性能基线验收完成 |
| P1 | 源 Property/缺省态恢复、可逆后置贴地、0m 海平面采样、250 实体分批与任务代次；最后补齐幂等赋值、拉伸参考、手动操作竞态、KML 源语义 | 最后补丁未重测；真实 KML SDK 解析与真实 terrain 数据交给并行调试核验 |
| P2 | 相机/导航刷新节流、标签 clock 生命周期、云/风/流体/玩家 Viewer 租约、导航 listener 清理及 DEV FPS | 全局按需渲染仍关闭；高级特效/独立时序实体全路径帧请求治理与开启验收尚未完成 |
| P3 | 有效 cache 参数单一入口，标准/Photorealistic 原预算保留，terrain profile 命名、旧无效参数移除 | 未实施设备分档、采样预算与真实 profile 调参，不宣称显存或流畅度提升 |
| P4 | 输入数据类别、整体配准/逐栋能力边界、真实数据与设备验收项成文 | 真实历史问题数据和对应地形尚未收到；性能/贴地实机验收由调试链路继续 |

此前 `72 files / 575 tests`、类型检查、lint、构建和门禁通过均为终审补丁之前的历史验证点。2026-12-14 18:47 统一复核在本批暂存工作区重新执行：`vue-tsc --noEmit`、`eslint src/` 均零错误，完整 `vitest run` 为 **80 files / 622 tests 全通过**（含本文新增的贴地、渲染订阅与 KML 源高度回归）；结构树/配置登记门禁通过。`npm run build` 因沙盒批量删除保护拦截 `dist/assets` 清理而未完成，**不是代码构建错误**。终审回归中的 `kmlSourceHeight.test.ts` 只检查送入 SDK 的 Blob 与加载选项，未执行真实浏览器 KmlDataSource 解析；GPU/真实地形与设备验收仍未完成。另一 Agent 的大文件导入/进度和公共 pipeline 修改不归本日志认领。

## 问题分析

### 核心症状

用户反馈 Cesium 存在卡顿、不流畅、贴地及渲染问题。本轮在代表性业务数据未提供前，先按用户决定以仓库样例建立本地基线，修复可从现有代码与回归用例确认的通用问题。不得把样例结果描述为真实业务数据已通过。

### 根本原因

代码检查发现问题由多条路径叠加：

1. 按需渲染租约管理器存在，但总开关仍关闭；静态场景继续经过连续渲染路径。总开关的开放必须以已登记消费者生命周期、场景变化请求新帧及可回退验证为前提。
2. 矢量贴地会覆盖部分高度、逐顶点高度、贴地参考等源属性，既有 reset 不能恢复属性对象及原先缺省状态；地形提供器切回椭球时也跳过部分类型。
3. 3D Tiles 贴合逻辑把全部采样高度为零当作 terrain 未就绪；海平面零高程属于有效样本，数值本身不能表示采样状态。
4. 地形切换逐实体重写图元属性可能拉长主线程任务；动态标签、HUD 与导航回调包含无条件逐帧遍历/响应式写入。
5. 若干 Tileset 构造点配置分散；样例存在与 Cesium 1.146 声明不匹配的旧内存配置字段。

### 受影响模块

- `frontend/src/domains/cesium/composables/dataImport/loaders/`：矢量原始属性恢复、Tileset 地形贴合、3D Tiles 加载预算。
- `frontend/src/domains/cesium/composables/terrain/`：贴地策略生命周期和 terrain provider 变更。
- `frontend/src/domains/cesium/composables/interaction/` 及标签、HUD、导航消费者：按需渲染租约、帧请求及逐帧工作。
- `frontend/tests/`：属性往返、零高程、过期任务与渲染调度回归。
- `Docs/TODO/`、`Docs/Guide/` 与 Cesium 前端文件树：实施状态、支持边界、版本摘要和新增文件路径。

### 候选方案对比与选型

- **高程恢复**：A) reset 猜测默认值；B) 对每个 Entity 保存将被改写的原始 Cesium Property 引用及字段缺省状态，重复贴地不覆盖首份快照，reset 精确恢复。选 B，避免丢失源数据坐标语义。
- **海平面采样**：A) 根据高程数值推断 provider 未就绪；B) 依赖有效样本比例、异常/请求状态与 provider/记录代次，允许有效零高程。选 B，零值作为合法地形高度处理。
- **大图层更新**：A) 继续一次同步遍历；B) 只写实际变化值，按有界批次让出浏览器帧并检查代次/实体存活，旧操作失效后不再写回。选 B，降低单个主线程长任务并保护快速切地形的最终状态。
- **空闲渲染**：A) 直接打开总开关；B) 先修订消费者的渲染租约归属、listener/timer 生命周期和显式请求新帧，再保留全局开关为可回退状态。选 B；本轮是否开放默认开关由实际基线和覆盖证据决定，不以推测替代验证。
- **Tileset 内存字段**：A) 保留旧字段并假设有效；B) 使用 Cesium 1.146 公共 `cacheBytes` / `maximumCacheOverflowBytes` 并集中受控配置。选 B，并记录 profile 与不能视作硬 GPU 上限的限制。

## 批准与实施范围

用户已明确回复“批准，按 P0–P4 分阶段实施”，并选择“先用仓库样例建基线，稍后补真实数据”。实施顺序为：P0 基线/诊断；P1 贴地可逆与海平面有效性；P2 渲染租约/逐帧工作治理；P3 Tileset 配置预算；P4 真实数据与设备验收。各阶段的真实指标按实际采集结果记录；缺失数据或实机能力如实标为未验证。

本任务严禁执行任何 Git 写操作或变更暂存区。L3 方案已先行记录并登记，用户明确批准后才开始本日志分析中列明的代码实现。

## P0 仓库样例基线（实施前观察）

| 条件 | 观察结果 |
|---|---|
| 页面与运行方式 | 本地 Vite `http://127.0.0.1:5173/`，访客场景；样例截图视窗为 `1195×633`，设备 DPR 未取得 |
| 样例/场景 | 加载“镇远市建筑 3D Tiles”，使用高德影像与天地图地形；约等候 15 秒后画面显示山地地形及白色建筑，HUD 缩放级别从 5 到 15。等待期间未使用独立计时器记录准确加载时长 |
| HUD | 初始页面短暂观察到 `1004–1007 ms`、`0 FPS`；加载样例并稳定后连续观察到 `6.80–6.94 ms`、`143–144 FPS`。随后 20 秒空闲报 `6.94 ms / 129 FPS`，下个 20 秒观察段报约 `1000.80 ms / 0 FPS`。这种冲突说明 HUD/后台页面可见态不稳定；读数均为自报而非独立 profiler 帧时 |
| 贴地诊断 | console warn 表示叶子 Tileset 仅 2 个、参与配对采样 2 点；估算区域高差 `293 m`，根据 p75 施加 `+822.5 m` 配准位移，诊断最大悬空 `293 m`。这是样例当前有限采样和原诊断算法的估算告警，不等价于测量屏幕上的逐栋真实误差；暴露出需要以更多基准点/残余误差核验的风险 |
| 浏览器控制台 | 样例加载未见 error；收到上表中的贴地采样、配准及大气渐隐 warn。告警不代表 Cesium/WebGL 链路错误，也不等于无错误 |
| 自动测量限制 | 浏览器测试沙箱的页面 evaluate 不暴露 `performance` 与 `requestAnimationFrame`；第一次探测 canvas 方法也不受支持。因此未取得独立帧时、CPU、GPU、瓦片稳定或显存数据 |
| 基线结论 | 当前可复核基线包括 HUD 自报稳态帧率、显示区域及样例贴地诊断。因为页面测量隔离、刷新率封顶、没有准确加载计时或设备 DPR，该结果只作为同环境重复观察参考；CPU/GPU/主线程长任务和可信 p50/p95 仍需常规浏览器 Performance 面板/任务管理器采集 |

基线指标的用户实测步骤：在同一设备与视窗/DPR 下对样例 city Tileset、drone GLB、UAL1 Standard GLB 分别做加载及稳定后 60 秒空闲、固定视点操作后静置、快速地形切换；以浏览器 Performance 和任务管理器采集 CPU/长任务/帧时，以 Cesium 公开 Tileset 指标采集瓦片内存估算，并记录水印为当前运行版本。真实历史问题数据与 terrain provider 待用户后续提供。

## 修改内容

1. **贴地恢复与任务取消**：新增 Entity-keyed WeakMap placement snapshots，保存被写入字段的 Cesium Property 引用和缺省态；GeoJSON/KML/SHP load 改为不在导入时先 clamp，待 TOC 生命周期开始后由统一策略应用可逆贴地。值没变化不重复赋值；切 terrain 时矢量 fit/reset 每批最多 250 Entity 让帧并检查 provider、数据源登记和策略 generation。关闭地形对矢量/模型执行 awaited reset；TOC store/adapter 完整等待。Tileset 移除“海拔全0=未就绪”的 sentinel，Terrain 网关以实际有效采样结果判定，过期 fit 不覆盖新状态。
2. **渲染工作治理**：连续渲染 lease 的 acquire 返回捕获原 Viewer 的幂等 disposer，迁移云、风、流体和玩家漫游消费者；相机派生 UI 改为 `camera.changed` 合并与 `moveEnd` 终态刷新，导航目标不再每个 `preRender` 重算角度/距离；标签按 owner 缓存动态性，静态标签不订 clock，隐藏引擎释放 clock/布局并在恢复时补画。Cesium 内置 FPS/帧耗时面板按用户要求线上常开，便于实时观察状态；第三方导航 view model destroy 时明确释放 `postRender` handler，比例尺关闭时不注册活动回调。
3. **资源预算入口**：新增 Tileset/terrain 命名 profile 与 resolver，覆盖标准 Cesium 1.146 `cacheBytes`/overflow 默认、保留 Google Photorealistic 既有较大缓存和合法调用覆盖；删除两个样例传递的无效 `maximumMemoryUsage: 5120`。现有 3D Tiles SSE、Google cache、Terrain Globe SSE/cache 值保持不变，避免缺乏 profile 证据时暗中降画质。
4. **当前行为边界**：`ENABLE_REQUEST_RENDER_MODE` 默认仍 `false`。时序回调可能仅修改 Cesium 状态但没有请求新帧；RouteFly 跟随通常靠相机变化触发 redraw，独立 CZML/CallbackProperty、绘制 preview、插件的动态内容还要继续核验，不能凭静态样例就默认切换全局运行模式。
5. **终审补充修复（未重测）**：统一静态 Property 赋值去重，实际比较 ConstantProperty 值而非包装对象与 primitive；补齐 corridor/rectangle/ellipse 的 `extrudedHeightReference` 源快照；reset 和 `setTilesetHeight` 先作废在途 fit，地形关闭不要求外部 Tileset 记录必须有采样；KML 文本不再剥除 `altitudeMode` / `gx:altitudeMode` / `extrude`。这些修正属于同一批准范围的正确性补漏，运行调试交给并行 Agent。

## 修改原因

把分散多年的 Cesium 卡顿与贴地问题转化为可复跑的诊断路径，并先修复能从项目代码证据确认的高程可逆性、渲染资源生命周期和无效参数问题；减少将测量工具故障误判成真实渲染性能的风险。

## 影响范围

当前只涉及前端 Cesium 的场景绘制、terrain sampling/fit、实体高度属性、Tileset 缓存预算及对应文档。未计划改动后端、部署面、配置 registry、第三方依赖版本或用户数据。

## 解决方案与步骤

1. 已检查项目强制规范、Cesium skill、方案文档、Cesium 1.146 类型、现有代码与测试；按事件逻辑链分析后获取 L3 用户批准。
2. P0 记录仓库样例现场可观测值及浏览器自动测量能力边界。
3. P1 用实体源属性快照恢复原始高程；接受合法零高程并保证旧 terrain 任务不会覆盖新 provider 的结果；控制大实体列表单任务时长。
4. P2 对连续渲染消费者清理场景句柄与侦听器；消除静态标签/静止相机逐帧工作及冗余响应式更新；验证按需模式所需的帧请求。提交时记录总开关是否保持关闭及理由。
5. P3 统一公共 Tileset 细节/缓存参数入口，以安装版 Cesium 1.146 声明为准，给出兼容默认值及可验证调用路径。
6. 更新 Cesium 当前态/遗留 TODO、前端结构树和 V3.7.35 变更摘要；此前已运行的检查记为历史验证点。用户最新免测指示后不再重跑，最终调试由并行 Agent 负责。

## 性能指标

实施前镇远市样例在 `1195×633` 页面观察到 Cesium HUD 自报稳定 `6.80–6.94 ms / 143–144 FPS`，20 秒分段曾报告 `129 FPS` 后又变为 `0 FPS / 1000.80 ms`。贴地诊断仅有 2 个叶子基准点，按 p75 整体上移 `822.5 m`，估算区域残余高差 `293 m`。HUD 读数受后台页面显示/限帧波动影响，贴地 residual 是旧算法估算且样本稀疏；没有独立 profiler CPU/GPU/p50/p95、内存采样、稳定加载计时。代码实施后没有在相同独立 profile 环境重新测取，不宣称性能数字改善；真实性能未实测。可证实的收益只有取消同步长批写的实现形态、避免静态场景无条件 UI/标签回调、清除无效缓存字段。正确性自动回归已验证源 Property round-trip、海平面 0m 配准、迟到任务失效。

## 测试方案

### Agent 已执行（终审补丁之前的历史验证点）

以下结果只对当时工作区成立。其后 ConstantProperty 幂等、拉伸图形快照、Tileset reset/slider 竞态和 KML 语义补丁没有复跑；不把下面的通过数当作最终状态。

- 阅读 Cesium 1.146 本地声明/源码并核对 [Scene](https://cesium.com/learn/cesiumjs/ref-doc/Scene.html)、[Cesium3DTileset](https://cesium.com/learn/cesiumjs/ref-doc/Cesium3DTileset.html)、[sampleTerrainMostDetailed](https://cesium.com/learn/cesiumjs/ref-doc/global.html#sampleTerrainMostDetailed) 和 [Model.fromGltfAsync](https://cesium.com/learn/cesiumjs/ref-doc/Model.html#static-fromGltfAsync) 官方文档；关键参数/行为与本地安装版复核。
- 本地 3D 访客页面加载镇远 city Tileset，等待约 15s 后观察画面和 HUD；在测试浏览器 evaluate 无 `performance` / `requestAnimationFrame` API，因此 HUD 之外的帧时无法独立测取。浏览器日志观察到以上贴地配准告警。
- Cesium targeted tests：terrain roundtrip/style replay/rendering regressions **3 files / 24 tests passed**；资源预算 + import pipeline + render governance **3 files / 28 tests passed**；Navigation subscription lifecycle **3 tests passed**。
- 前端完整 Vitest：**72 files / 575 tests passed**。
- `npm run typecheck`：通过；全目录无修复模式 ESLint `node node_modules/eslint/bin/eslint.js src/ tests/`：通过；`npm run build`：通过，输出既有大块提示（Rapier 4.34MB 等）。
- 仓库门禁：`CheckStructureTree.py`、`CheckConfigRegistry.py`、`CheckDocumentation.py`、`CheckVersionConsistency.py`、`CheckDomainDeps.py`、`CheckVueParadigm.py`、`CheckUiConventions.py` 均通过。
- Force_command §11.2 红线扫描命中仅是 Cesium 云 shader 参数 `maxRayDistance` 与无大小写区分 pattern `xray` 的已知误报；逐条检查为 `maxRayDistance`，无禁用软件/代理/防休眠逻辑；`deploy/.env` 生产危险值检查无匹配。

### 已交给并行调试 Agent 的验证范围

- 对照本节 P0 步骤运行 city Tileset、两个 GLB 与矢量 1k/10k/100k 规模；验证 60 秒空闲、视角交互、Tileset 冷/热加载、地形反复切换时的 FPS/帧时/CPU/GPU/内存。
- 以真实问题数据与实际 terrain provider 重做 P4：包含真实 3D Tiles、含 Z 值的矢量与合批多建筑模型；检查 datum、CRS、terrain 误差和各类失败/告警。
- 在常见手机/集显/独显上检查相机交互、标签、工具面板、地形切换、隐藏/恢复场景以及所有逐帧特效的最终画面。
- 终审未执行回归：同值 fit 不发 `definitionChanged`、三类拉伸 Graphics 双参考恢复、pending fit 后 reset/slider 的最终状态、无采样 Tileset 关地形、真实 KML absolute/relative/extrude 往返；已有测试草稿与此清单交给并行 Agent，自用户免测指示后本 Agent 不再补测或修改测试。

## 变更文件清单

- 新增 `Docs/Architecture/cesium-rendering-and-ground-placement.md`；更新 `Docs/TODO/2026-12-14-cesium-performance-grounding-rendering-unification-plan.md`、`Docs/TODO/README.md`、`Docs/TODO/bugfix-optimization-plan.md`、`Docs/Guide/frontend-structure.md`、`Docs/Guide/project-structure.md`、`Docs/Guide/CHANGELOG.md`、根 `README.md`，同步 Cesium 当前架构、剩余 P4、结构树和 V3.7.35 摘要。
- Cesium P1 贴地：新增 `frontend/src/domains/cesium/composables/terrain/sourcePlacementSnapshot.ts`；修改 `terrain/groundPlacementCapabilities.ts`、`terrain/terrainClampService.ts`、`terrain/groundPlacementService.ts`、`terrain/strategies/vectorGroundStrategy.ts`、`dataImport/loaders/utils.ts`、`dataImport/loaders/geojsonLoader.ts`、`dataImport/loaders/kmlLoader.ts`、`dataImport/loaders/shpLoader.ts`、`dataImport/loaders/tileset/tilesetTerrainFit.ts`、`terrain/terrainSampling.ts`、`composables/layers/useCesiumLayerAdapter.ts`、`stores/cesiumLayers.ts`、`layers/toc-adapters/cesiumTocActions.ts`。新增/更新 `frontend/tests/cesium/terrainGroundPlacement.test.ts` 与 `frontend/tests/portrayal/groundPlacementStyleReplay.test.ts`。
- Cesium P2 渲染：新增 `frontend/src/domains/cesium/composables/interaction/cameraRefreshScheduler.ts`；修改 `composables/interaction/useCesiumRenderMode.ts`、`composables/core/useCesiumBootstrap.ts`、`services/portrayal/cesiumLabelLayout.ts`、`services/portrayal/cesiumPresentationBridge.ts`、`modules/player-controller/usePlayerController.ts`、`modules/cloud/setupCloudIntegration.ts`、`modules/wind/useCesiumWind.ts`、`modules/fluid-simulation/FluidSimulationPanel.ts`、`frontend/src/domains/cesium/vendors/cesium-navigation/viewModels/NavigationViewModel.ts`、`DistanceLegendViewModel.ts`；新增 `frontend/tests/cesium/renderGovernance.test.ts`、`navigationRenderSubscriptions.test.ts`。
- Cesium P3 预算：新增 `frontend/src/domains/cesium/composables/resourceBudget.ts`；修改 `composables/dataImport/loaders/tileset/tilesetSampleLoaders.ts`、`composables/dataImport/loaders/tilesetLoader.ts`、`composables/dataImport/useCesiumDataImport.ts`、`composables/layers/overlayTilesets.ts`、`layers/layerUtils.ts`、`layers/customIonLayer.ts`、`layers/terrainManager.ts`、`frontend/tests/cesium/importPipeline.test.ts`；新增 `frontend/tests/cesium/resourceBudget.test.ts`。
- 终审补丁另涉及 `frontend/src/domains/cesium/composables/dataImport/dataSourceOps.ts`（手动滑杆取消旧 fit），并新增 `frontend/tests/cesium/kmlSourceHeight.test.ts`（SDK 输入边界回归草稿，未执行）。P1 已列文件中的 utils/source snapshot/terrain clamp/tileset strategy/service/KML loader 与 terrainGroundPlacement 测试同时补齐对应边界。

上述源码清单中从 `terrain/`、`dataImport/`、`composables/` 等开始的路径均以 `frontend/src/domains/cesium/` 为上下文；仅表示本批实施责任范围，不替代文件树。并行 Agent 后续改动以其自身日志为准。

## 遗留与风险

- 用户真实地形和问题数据尚未给出，P4 保留未验证。
- 当前浏览器 HUD 显示 0 FPS/约 1 秒帧时，但其余自动页面测量 API 不可用；不能据此断言渲染通路是否阻塞，也不能据此量化改善。
- 合批 Tileset 的根矩阵只能做整体平移/配准，不能保证多栋不同局部海拔的建筑同时逐栋贴合。
- 任意 GPU/热量/功耗与大规模数据表现必须在用户设备采集；Vitest 不替代 WebGL 实机验收。
- 本批矢量源属性快照不代表单体 GLB/GLTF 的 absolute/relative height reference 已无损往返；模型 offset reset 继续沿用原有策略，列入 P4。
- 最后终审代码及并行调试新增代码未由本 Agent 复验；依据用户当前明确指示，收尾不追加检查。

## 交接与交付定义

- 本批统一版本为 V3.7.35（过程编号 V3.7.34 仅作追溯），根 README 三处版本一致，CHANGELOG、现行架构与结构树已同步本批职责范围。
- 架构 Mermaid 见[当前态文档](../../../Architecture/cesium-rendering-and-ground-placement.md)，作为交付审阅材料；用户已批准原 L3 方案，未新增审批等待。
- 未执行 `git add/commit/reset/stash/checkout/push` 等 Git 写操作；本 Agent 不调整其它 Agent 或用户维护的暂存状态。
- 本轮实施与文档整理已交付；完整原提案仍保留真实数据、完整性能基线、按需模式启用及设备调优的未完成边界，不以文档状态变更替代结果。
