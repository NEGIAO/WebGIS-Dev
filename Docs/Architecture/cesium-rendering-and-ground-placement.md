# Cesium 渲染、贴地与资源预算

本页记录当前 Cesium 场景的**四层渲染金字塔、全类型贴地策略矩阵、按需渲染调度与资源预算**权威架构（基线：V3.7.64）。历史调研与阶段验收见[统一治理方案](../TODO/2026-12-14-cesium-performance-grounding-rendering-unification-plan.md)和[实例化/合批渲染方案](../TODO/2026-12-30-cesium-instanced-rendering-pipeline-plan.md)，相关实现与修复日志见 `Docs/LLM_record/26-12/2026-12-30/`。

## 模块关系

```mermaid
flowchart TD
    Container[CesiumContainer 装配] --> Bootstrap[useCesiumBootstrap 场景生命周期]
    Bootstrap --> Camera[cameraRefreshScheduler 相机 UI 调度]
    Bootstrap --> Mode[useCesiumRenderMode 连续渲染租约]
    Container --> BatchPick[useCesiumBatchPicking 合批拾取与高亮]
    FX[云 / 风 / 流体 / 人物漫游 / 动态 CZML] --> Mode
    Bridge[cesiumPresentationBridge] --> Labels[cesiumLabelLayout 标签布局]
    Container --> Bridge
    Labels --> Scene[Scene.requestRender]
    Camera --> HUD[相机姿态 / 导航 HUD]
    Import[统一导入 / 行政区划 / TOC] --> Pipeline[vectorRenderPipeline 四层路由]
    Pipeline --> Tier1[Tier 1: Entity / GeoJsonDataSource]
    Pipeline --> Tier2[Tier 2: VectorPrimitiveBatch]
    Pipeline --> Tier3[Tier 3: ExtrudedBuildingBatch]
    Pipeline --> Tier4[Tier 4: 3D Tiles 1.1 四叉树切片]
    Import --> Ground[groundPlacementService 唯一门面]
    Ground --> Vector[vectorGroundStrategy]
    Vector --> Snapshot[sourcePlacementSnapshot 矢量原 Property 快照]
    Vector --> BldTerrain[buildingBatchTerrain 逐栋 DEM + 裙边]
    Vector --> VecTerrain[VectorPrimitiveBatch 异步点采样]
    Ground --> Tiles[tilesetGroundStrategy / tilesetTerrainFit]
    Tiles --> Leaf[tilesetLeafSampling 受限 BFS 外联展开]
    Tiles --> Conform[tilesetTerrainConform 逐顶点贴地 3.0]
    Conform --> Mat[tilesetMaterial.buildCustomShader 统一槽位]
    Ground --> Model[modelGroundStrategy 单体 GLB/GLTF]
    Provider[地形 Provider 切换] --> Ground
    Loaders[Tileset URL / 文件 / 样例 / Ion / I3S / OSM / Google] --> Budget[resourceBudget 参数单一入口]
    Budget --> Scene
    Tiles --> Scene
    Vector --> Scene
```

## 四层渲染金字塔

静态大批量数据不再一律走 `Entity` / `DataSource`，由 `vectorRenderPipeline.ts` 统一分流（交互编辑、绘制测量、CZML 时序动画与小数据集保留 `Entity` 语义）：

| 层级 | 适用条件 | 渲染载体 | 挂载容器 | 交互与样式 |
|---|---|---|---|---|
| **Tier 1** | `< 200` 要素且 `< 5,000` 顶点（或需逐要素编辑 / 动画） | `GeoJsonDataSource` / `Entity` | `viewer.dataSources` | 原生 `Entity` 拾取与 `cesiumEntityCompiler`（已拆出 `cesiumEntitySnapshot.ts`） |
| **Tier 2** | 静态点/线/面/混合 `≥ 200` 要素或 `≥ 5,000` 顶点 | `VectorPrimitiveBatch`（`PointPrimitiveCollection` / 共享图集 `BillboardCollection` / `GroundPolylinePrimitive` / `GroundPrimitive` / `PolylineCollection` 降级） | 点/降级线 → `scene.primitives`；贴地面/贴地线 → `scene.groundPrimitives` | `__cesiumVectorBatchPick` 拾取令牌、按不重叠外接矩形分批防 ShadowVolume 串色、异步就绪租约（含定时器重置） |
| **Tier 3** | 纯面建筑 `≥ 200` 要素且含默认高度键 | `ExtrudedBuildingBatch`（单 `Primitive` + GPU `u_extrudeScale` / `baseHeight` / `featureColor` / `featureIdx` + `CullFace.BACK`） | `scene.primitives` | 空间网格 + 3D 射线棱柱求交（`buildingBatchPicking.ts`）、微 AO 与 `fwidth` 韵律线、自动用途/高度分类设色（`buildingBatchStyling.ts`） |
| **Tier 4** | 超大体量（建筑 `≥ 20,000` 或要素 `≥ 50,000`） | 3D Tiles 1.1 四叉树 `.glb` ZIP（`baimo_tiles_engine.py` + `Scripts/geojson_to_3dtiles.py`） | `Cesium3DTileset` | 流式 LOD、`ZIP_STORED` 存二进制 GLB、保留 ENU `(E, N, U)` 基准高度与 sRGB→linear 色彩 |

通视分析视线已迁入 `Cesium.PolylineCollection`（复用可见/不可见材质，零 `Entity` 增删）。

## 全类型贴地策略矩阵（V3.7.64）

`groundPlacementService` 是宿主唯一门面；所有类型差异收敛在策略与加载器模块中，严禁单点失败关闭全局地形（仅走显式 `importTerrainFallback` 降级提示）。

| 数据类型 | 策略模块 | 贴地算法 | 复位 / 切回椭球 | 能力边界与注意事项 |
|---|---|---|---|---|
| **矢量 Entity**（GeoJSON / KML / SHP / CZML） | `vectorGroundStrategy` + `terrainClampService` + `sourcePlacementSnapshot` | SDK 加载保持 `clampToGround: false`；贴地前 WeakMap 快照原 `Property` 引用（含 `undefined`），按 250 实体分批 + 代次守卫写入 `CLAMP_TO_GROUND` / `clampToGround` | 精确恢复原 `Property`（动态 Property 原样保留，含 Z 坐标语义） | 派生表达部件（描边/胶囊标注）跳过贴地；修改外观编译器不回放旧贴地字段；动态 `heightReference` 受保护不覆写 |
| **合批建筑群**（`ExtrudedBuildingBatch`） | `buildingBatchTerrain.ts` + `extrudedBuildingBatch.ts` | `≤ 6,000` 栋分批 `sampleTerrainBatch` 采质心（跨度 `> 35 m` 补采 4 角取低）；`> 6,000` 栋自适应 DEM 规则网格（9..65，上限 4,225 点）双线性插值；立面裙边底边 `max(centroidH - 30, min(centroidH, minCornerH) - 5)`；回退链 `globe.getHeight` → 5 点中位数 | `resetTerrain()` 置 `u_terrainActive = 0` 并释放缓存高程数组，瞬时归零 | 切拉伸字段 / 分类样式时保留已烘焙高程；`≤ 30%` 有效采样不盲目改写 |
| **合批矢量**（`VectorPrimitiveBatch`） | `vectorPrimitiveBatch.ts` + `vectorGroundStrategy.ts` | 面/线由 `GroundPrimitive` / `GroundPolylinePrimitive` 原生贴地；点要素 `≤ 1,000` 且地形就绪可用 `CLAMP_TO_GROUND`，执行 `fitToTerrain()` 后走异步分批 `sampleTerrainBatch`（1,500/批，要求 `≥ 30%` 有效，失败回退 `globe.getHeight`，全失败不覆写原 Z）并置 `terrainFitted = true` | `resetTerrain()` 递增 `terrainEpoch`、清 `terrainFitted` 并还原原始 `coords` Z 值 | 切 `point-collection` ↔ `billboard-collection` 时保留 `terrainFitted` 的 `NONE` 高程语义；过期或 0 有效向门面返回失败/过期状态 |
| **3D Tiles（建筑白膜 / 城市级）** | `tilesetGroundStrategy` + `tilesetLeafSampling` + `tilesetTerrainFit` + `tilesetTerrainConform` | **贴地 3.0**：受限 BFS 展开外联子 JSON → 紧包络各向异性 ENU 网格 → 中位 `baselineOffset` 交给 `modelMatrix` 刚性平移 + 残差编码 `R32F` 纹理逐顶点位移；可选视野局域高密子网格平滑融合 | 切回椭球或 `reset` 恢复原始 `modelMatrix`、清 `conform` 状态并销毁 shader / R32F 纹理 | 见下方“逐顶点地形贴合（贴地 3.0）”三条启用判据与 `MAX_CONFORM_SPAN` 保护；`tileset.customShader` 统一归 `tilesetMaterial.buildCustomShader` 所有 |
| **3D Tiles（倾斜摄影 / 连续表面）** | 同上（自动识别跳过顶点拉平） | 底部采样极差与地形跨度同量级时自动拒绝逐顶点拉平，仅做安全基准高程配准并告警残余高差 | 恢复原始 `modelMatrix` | 不得按建筑方式压平真实连续地形/曲面 |
| **单体 GLB / GLTF** | `modelGroundStrategy` + `gltfLoader` | Entity `ModelGraphics.heightReference`（相对偏移 `> 0` → `RELATIVE_TO_GROUND`，否则 `CLAMP_TO_GROUND`） | 复位高度偏移 | 刚体放置：原点高度不等于几何底面高度；单文件打包多栋建筑的 GLB 暂不做通用拆栋逐体贴地 |

## 贴地与恢复契约

`groundPlacementService` 是宿主唯一门面；类型差异留在策略中。矢量贴地前以 `sourcePlacementSnapshot` 保存会被覆盖的原始 `Property` 引用，包括缺省 `undefined`；不能把“恢复原始高程”实现为写一组猜测默认值。快照通过 Entity 键的 WeakMap 持有，Cesium 原对象不进入 TOC 或 Vue 深响应式状态。

GeoJSON/KML/SHP 的 SDK 加载选项使用 `clampToGround:false`，避免快照之前先改写源图形；KML 预处理保留 `altitudeMode`、`gx:altitudeMode` 和 `extrude`，仅做命名空间归一与必要的坐标重投影。可逆贴地后置于统一策略。写属性前比较 `ConstantProperty.getValue()` 的常量值，避免将 Property 包装对象与 primitive 直接比较后每次重建属性；动态 Property 保留原定义。corridor、rectangle、ellipse 与 polygon 的两端高度参考均纳入快照。

矢量策略把大型实体列表分批执行；每批检查当前 provider、数据源存活与任务代次。新 fit/reset 必须使旧批次失效，移除图层后也不能有迟到写入。切回椭球地形应撤回本次贴地覆盖；恢复后的字段、含 Z 坐标的几何与源位置语义要保持一致。修改外观的编译器不得回放旧的贴地字段。

3D Tiles 以有效 terrain samples 与基底样本估算垂直位移；合法海平面高度 `0` 必须参与计算，不能把全零样本作为 provider 未就绪的哨兵。失败、不可用、过期采样由明确状态和代次判断。配准矩阵必须组合原始 `modelMatrix`，切回椭球或 reset 后恢复原始矩阵。

用户重置或通过 `setTilesetHeight` 手动改高时，先递增该 Tileset 的 fit generation，再改矩阵与高程记账，防止同一个 provider 上的迟到采样覆盖更新的操作。关闭地形直接走 reset，不依赖旧记录必须带有基底采样。采样任务失效表示后续结果不再提交，并不表示网络传输已物理取消。

导入贴地异常降级（V3.7.38）：`useCesiumDataImport` 捕获 `applyOnImport` 的结果，由 `terrain/importTerrainFallback.ts` 纯函数判定——非良性 `GROUND_REASON` 失败、矢量 `clamped === 0 && total > 0`、或 3D Tiles 结果高度 `|h| ≤ 0.01 m`（含坐标回注锁定但 `altitude_m=0`）——命中且当前仍为真实地形时，经宿主 `disableTerrain` 回调把 `activeTerrain` 切到 `ellipsoid` 并 `message.warning` 可关闭提示；随后 `terrainProviderChanged → reapplyAllOnTerrainChange` 复位 Tileset 原始矩阵与矢量 clamp。该降级不改变「合法海平面 0 m 参与配准」的采样契约，`georeferenced` 跳过配准本身、`terrain-off/deferred/stale-operation/unsupported` 与 glTF `modelHeightOffset === 0` 均不触发。

CRS 重声明与批句柄升格（V3.7.64）：`useCesiumLayerAdapter` 与 `cesiumPresentationBridge` 使用 `toRaw(buildingBatch || vectorBatch || entity?.entities || entity)` 作为身份令牌，保证 `vectorBatch → buildingBatch` 升格或 `redeclareLayerCrs` 后正确重绑端口并重新应用表达文档；`setExtrusionField` 异步完成后复核 `isViewerAlive(viewer)` 与记录归属，避免场景销毁或删层后泄漏图元。

### 逐顶点地形贴合（贴地 3.0）

当「整套 Tileset 共享同一底部高度、地形起伏数百米」时，刚性平移数学上无解：p75 配准必然留下一半悬空或一半埋入。`tilesetTerrainConform.ts` 用公开 API 把配准从刚体变换升级为「刚性基线 + 残差顶点位移」：

1. **受限外联子 JSON 展开与安全校验**：`tilesetLeafSampling.ts` 对根内联叶子不足的 Tileset 做受限 BFS（上限 3 层 / 20 次请求），统一 `new URL(uri, baseUrl)` 校验仅允许 `http(s):` 且与 `rootJsonUrl` 同源（跳过 `file:` 及跨源 URI），以 `visitedUrls` 去重防环并加 10s 超时中止与 `redirect: 'error'`；退化时回退根 `boundingVolume`。
2. **紧包络各向异性 ENU 网格**：基于采样足迹重居中构造矩形 ENU 网格（**保留真实跨度不内部截断**，交由 `MAX_CONFORM_SPAN = 40 km` 守卫正确拒绝超限数据），按 `50 m` 目标间距与 `16,641` 总点数预算（单轴上限 `193`）自适应生成 `cols × rows`（如镇远古城 `19.1 km × 15.5 km` 自动约 `142 × 116` / `~139 m` 间距，较旧版 `33×33` 提升约 5.7×）。
3. **分片采样、基线/残差拆分与边缘无偏填洞**：采样按 `1,500` 点/批分片调用 `sampleTerrainBatch`；仅以**有效样本**计算中位数 `baselineOffset` 交给 `tileset.modelMatrix` 刚性抬升（同步平移 `fixedToEnu` 原点相同 ECEF 向量，避免包围盒滞留地下），空洞使用**双缓冲**邻域均值补齐（含边缘 texel），仍无法补齐的无效格置为 `baselineOffset`（残差为 `0`，杜绝 `-baselineOffset` 边界坠落），编码为单通道 `R32F` 纹理并按 `clamp(uv, 0.0, 1.0) * max(res - 1.0, 0.0)` 精确对齐首尾 texel 中心。
4. **可选视野高密子网格**：传入 `region`（如「按视野贴合」）且局域小于全局 85% 时，构建 `20 m` 目标间距 / `9,409` 总点数预算的嵌套 `detailGrid`，与全局网格共享 `baselineOffset`，在顶点着色器内以边缘 `smoothstep(0.0, 0.08, detailEdge)` 平滑融合。
5. **着色器唯一所有权与异常回滚**：位移由 `tilesetMaterial.buildCustomShader` 统一合成，贴地模块只提供 uniform 与 `terrainConformDisplace()`；`tilesetTerrainFit.ts` 先写入 `tileset.modelMatrix = baselineMatrix` 再挂载包围盒外扩保护与 shader（防止 `updateTransform` 覆盖），在 `applyTilesetTerrainConform` 失败或 `syncTilesetTerrainConformShader` 抛错时回滚 `modelMatrix` 并清除残余贴合状态；`tilesetMaterial.ts` 在无材质状态的外部 Tileset 重贴合和 `disposeTilesetMaterial` 时同步销毁旧 conform shader 与 R32F 纹理，防止显存泄漏。
6. **稳定显示与包围盒外扩保护（2026-12-30 第二轮实机修复）**：
   - **前景瓦片微移误裁剪**：Cesium 1.146 默认启用 `dynamicScreenSpaceError` / `foveatedScreenSpaceError` / `cullRequestsWhileMoving` / `cullWithChildrenBounds` / `skipLevelOfDetail`，叠加 `Model3DTileContent` 关闭模型级裁剪（`cull: false`）及未位移的矮包围盒（如镇远仅 `18.9 m` 高但着色器纵向推动 `±150~250 m`），平视/微移视角会误裁整片前景瓦片。现通过 `resourceBudget.ts` 的 `STABLE_TILESET_DISPLAY_OPTIONS` / `applyStableTilesetDisplay(tileset)` 统一关闭上述 5 项动态裁剪标志（`tilesetLoader.ts` 与 `tilesetSampleLoaders.ts` 同步接入，镇远样例 `maximumScreenSpaceError` 由 `10` 收紧至 `4`），并由 `tilesetTerrainConform.ts::attachConformBoundsGuard` 在初始遍历及 `tileLoad` / `tileVisible` 回调中将 `TileOrientedBoundingBox` / `boundingSphere` 沿垂轴外扩 `max(|minRes|, |maxRes|) + 30 m`（上限 `MAX_CONFORM_DELTA`），`clearTilesetTerrainConform` 时移除监听并完整恢复原包围盒。
   - **宽外联盒曲率沉降导致的固定浮高**：`tilesetLeafSampling.ts::bvToBaseSample` 对 `box` 改取盒心底面高程（消除 2–6 km 外联盒 8 角 `minH` 受地球曲率拉低达 `-6.61 m` 的偏差）；`tilesetTerrainFit.ts` 的 `fitTilesetToTerrain` 与 `refitTilesetToTerrain` 在逐顶点贴合分支改用中位基底高 `conformBaseH = sortedPercentile(baseHs, 0.5)`（替代 `p05`），镇远样例 `bottomH` 由 `-6.01 m` 收敛至 `-1.94 m`，消除约 **4.1 m** 额外固定浮高。
   - 详细记录与回归单测见 [`2026-12-30-tileset-terrain-conform-precision.md`](../LLM_record/26-12/2026-12-30/2026-12-30-tileset-terrain-conform-precision.md)（`tilesetTerrainConform.test.ts` 已覆盖动态裁剪关闭与包围盒外扩/恢复）。

启用判据（三条同时满足，否则维持「保留原始高程 + 告警」）：地形高差跨度 `> 50 m`、数据自身底部采样极差 `≤ max(8, min(30, 地形跨度×0.1))`、真实覆盖跨度 `≤ 40 km`。第二条是区分「建筑白膜」与「倾斜摄影」的关键——连续地表的底部采样极差与地形同量级，逐顶点拉平会破坏真实几何。

能力边界：位移是**中低频校正**（全局 50~200 m、视野局域可达 ~20 m），不能修正无裙边源数据在极陡崖上的斜切或下坡角露缝，也不消除瓦片间接缝；倾斜摄影与连续表面不适用。底图若为 GCJ-02（如高德影像）与 WGS84 地形/白膜存在数百米水平偏移，实测贴地须切至 WGS84 影像底图。逐栋贴合在 GeoJSON 建筑群上已通过 `ExtrudedBuildingBatch` + `buildingBatchTerrain.ts` 原生落地；对于 3D Tiles 无裙边数据仍建议数据端分块烘焙高程与裙边。

## 渲染调度与生命周期

`acquireContinuous(viewer, tag)` 返回绑定原 Viewer 的幂等释放函数；消费者保存该函数，关闭、失败和销毁时调用。不能在清理时重新 `getViewer()` 并释放到可能已替换的场景。云、风、流体和人物漫游需要逐帧推进；静态场景变化仍应显式请求新帧。

相机派生 UI 由 `cameraRefreshScheduler` 合并 `camera.changed`，限制刷新频率，`moveEnd` 立即提交最终状态。HUD 写入比较值变化；导航目标存在但相机不动时不需要每帧坐标转换。隐藏场景注销或停止派生 UI 更新，恢复时补一次当前状态。

标签布局按 owner 保存动态性分类，只在存在动态候选且引擎活跃时订阅时钟；静态标签响应相机和内容变更。隐藏引擎停止布局和动态时钟订阅。timer、相机和 clock listener 必须跟随布局器销毁。

当前全局 `ENABLE_REQUEST_RENDER_MODE` **已于 2026-12-29（Phase 2 `P2.2`）正式切换为 `true`**（仍保留为导出常量作为单行回退开关）。除既有云/风/流体/人物漫游外，已补齐 `FirstPersonFlyController`（`route-fly`）、`useCesiumCameraEnhanced`（`camera-enhanced`）、`NavigationViewModel`（`navigation-orbit` 及旋转 `requestRender`）、`useCesiumDrawMeasure`/`drawHandleRegistry`/`drawPolygon` 显式 `requestRender()`，以及 `useCesiumDataImport` 可见激活时序/CZML 数据源租约。Cesium 内置 `debugShowFramesPerSecond = true` 按用户锁定决策在生产环境永久常开；开启按需渲染后，空闲低 FPS 仅表示省电而非卡顿，交互与动态租约激活时会立即回升。

同时完成以下渲染与启动治理：
- 坐标拾取（`useCesiumInteractions`）在 `hudVisible === false` 时完全跳过，开启后按 120ms 节流、优先 CPU `globe.pick`/`pickEllipsoid`，仅在存在可见 3D Tileset 时单次执行 `scene.pickPosition`；
- 隐藏态（切回 2D）暂停并还原 `viewer.clock.shouldAnimate`（保持 `useDefaultRenderLoop = true` 自愈不改）；`cesiumTimeSystem` 按整秒/整天缓存 `Intl.DateTimeFormat.formatToParts`；
- 保留 `useBrowserRecommendedResolution: false` 并将 `viewer.resolutionScale` 限制为 `Math.min(1, 1.5 / devicePixelRatio)`（有效 DPR 封顶 1.5×）；
- `CesiumAdvancedEffects` 与 `FluidSimulationPanel` 改为按需 `v-if` 挂载；`updateGroundAtmosphereFade` 与 `NavigationViewModel` 航向同步迁移至 `camera.changed` 调度（带 `1e-4` rad epsilon）。

真机/独立 WebGL 空闲 60s GPU 与功耗、各动态特性无冻结与 DPR 1.5× 清晰度仍需人工复核。

## 资源预算单一入口

`resourceBudget.ts` 统一 Tileset 构造选项；`withCesiumTilesetResourceBudget` 保留合法调用方覆盖，丢弃 Cesium 1.146 不支持的旧 `maximumMemoryUsage`。标准 profile 保持安装版有效默认 `512 MiB cache + 512 MiB overflow`；Google Photorealistic 保留已有 `1536 MiB + 512 MiB`。另导出 `STABLE_TILESET_DISPLAY_OPTIONS` 与 `applyStableTilesetDisplay(tileset)`，统一关闭 `dynamicScreenSpaceError` / `foveatedScreenSpaceError` / `cullRequestsWhileMoving` / `cullWithChildrenBounds` / `skipLevelOfDetail`，防止本地/样例/逐顶点贴合 Tileset 在微移或贴近地面视角时被误裁剪消失；样例 `镇远古城` `maximumScreenSpaceError` 为 `4`。

该阶段是参数统一与安装版本兼容性治理，尚无降低显存占用或提高流畅度的实测结论，设备质量分档和采样预算调优尚未实施。

Terrain Globe 的 `tileCacheSize` 是 tile 数量，Tileset 的 `cacheBytes` 是字节预算，两者不能混用。ArcGIS 的静止/移动 SSE 和缓存、其它 terrain 的原值分别以命名 profile 维护。Tileset cache 是 Cesium 用于 LOD 的估算内存预算，不是整个浏览器或 GPU 的硬内存上限；纹理、影像、地形、特效及导入 ZIP/Blob 还有额外开销。

## 测量口径

每次记录数据规模、文件/服务类型、CRS/垂直基准、provider、相机位置、viewport、DPR、特效与标注开关、冷/热缓存。分别测稳态空闲、相机移动、数据加载、地形切换和图层删除；CPU/GPU/长任务与 p50/p95 需要常规浏览器工具及真实设备采集。

Cesium HUD 在后台测试页面可出现 0 FPS 与高刷新率之间的波动；不以它独自证明性能改善。Vitest 只能验证属性可逆、代次隔离、资源租约和配置覆盖等确定性契约，不能证明用户 GPU 的流畅度或功耗。

P0 目前仅有样例局部观察，没有可靠 CPU/GPU、p50/p95 和修改前后对照基线。最后一轮 ConstantProperty 去重、拉伸图形快照补全、Tileset 手动操作竞态及 KML 源语义修正依用户最新要求未重测；日志中的早期通过结果不能代表最终工作区已经通过，调试由并行 Agent 继续。

## 体积云：像素预算与云影同步

**像素预算是流畅档的关键约束。** Viewer 关闭 `useBrowserRecommendedResolution` 保留 DPR：2× DPR 的 1080p 屏实际绘制 3840×2160 ≈ 830 万像素，按 0.55 缩放仍有 250 万像素进入 raymarch，这是「流畅档也卡」的主因。`CloudRenderBudget` 因此维护两条约束取更严者：质量档给出的分辨率上限，以及 `pixelBudget` 换算出的像素上限（`sqrt(budget / drawingBufferPixels)`）。像素预算触顶时暂停自适应降采样，避免窗口放大后突然变糊。

**云影必须跟随云场漂移，而不是跟随时间源。** 旧实现把风/演化偏移排除在 BSM 内容签名之外，靠 `clockElapsedSeconds` 差值兜底：时钟暂停、倍率为 0 或时间轴拖动时差值为 0，主云仍随风漂移而地面云影钉在原地，只在相机跳变时整块弹入。现在 `CloudShadowPass.updateDynamicParams` 对偏移本身做阈值检测（半个天气 texel，约 1e-5），跨过阈值即置脏，并在下一个 `bsmUpdateInterval` 边界重绘，与时间源解耦；相机位移超过 20 km 时额外强制重绘，避免级联窗口过期。BSM 内容（snap 窗口、太阳方向、天气偏移、参数）与相机连续位移解耦，因此未跳变帧跳过整张 atlas raymarch 仍然安全。

云影质量与 `shadowFar` 直接相关：512² 图集切 4 级联时，`shadowFar=30 km` 的远级联 texel 约 150 m，量化跳变肉眼可见。最终三档预设（对齐 V3.7.35 观感）采用 `shadowFar` 25/30/45 km、`shadowMapSize` 512/512/1024 与 `shadowPcfTaps` 4/4/8，并叠加 Resolve 时域解析、cascade 边界钳制与相机/云场同步刷新；总体 GPU 成本再由像素预算与自适应分辨率控制。

**采样数不得改变光学厚度，观感参数按档位分层（V3.7.36）。** 旧实现 `stepSize = minSecondaryStepSize / iterCount` 使太阳方向积分总长度随采样数指数增长（ic=1 → 100 m，ic=6 → 1050 m）：`maxStepsToSun` 与 `mipLevel` 这两个纯画质参数同时抬高了光学厚度，`exp(-od)` 随之塌陷，于是档位越高、分辨率越高，厚云越黑。现在改为**总长度恒定、只改变采样密度**（`stepSize = rayDistance·(r−1)/(r^ic−1)`），亮度与采样数、mip 解耦。`secondaryRayDistance` 作为观感参数按档位取 200/340/440 m；`sunIntensity`（40/20/20）、`cloudExposure`（2.2/3.0/3.0）、`multiScatteringOctaves`（1/6/6）以 V3.7.35 分层观感为基线，其中均衡档由原 18/2.8/2 修正为与极致一致的光照/曝光/多散射阶数（原值在固定太阳积分长度下厚云自阴影几乎全黑），仅保留更低采样、85% 分辨率与 340 m 积分长度作为性能档位差异。像素预算、自适应分辨率与云影同步修复保持不变。`shadowLengthEnabled` 三档默认关闭。

**云体自阴影面必须有天空补光。** 阴影面的可见亮度只由两项决定：多次散射级数 `Σ 0.5^i·phase(g_i)·exp(-od/2^i)` 与天空半球补光项 `skyColor·(1/4π)·skyGradient·skyLightScale`。前者在 od≈20~40 时随阶数收敛到很小的值（3 阶 ≈0.012，6 阶 ≈0.045），后者与 od 无关、是真正的亮度地板。`skyLightScale` 默认取 V3.7.35 管线的 1.0，云体自阴影面由多次散射与天空辐照自然提亮；该值仍作为「天空补光」滑杆暴露在面板光照分组供微调。

**近地平线云层必须可见（采样预算从云层入口起算）。** `u_maxRayDistance` 是**进入云层后**的 raymarch 采样预算，不是相机到云层的距离上限；射线远界取场景深度（天空取足够大的远界），先通过云层球壳求交空跳到云层入口，再按 `入口 + maxRayDistance` 限定云内预算。远处淡出同样按「云内散射前沿 − 云层入口」的云内深度计算（与 `distFadeStart/End`、`maxRayDistance` 同量级），不再按相机绝对距离裁切——否则相机高于云层时近地平线云层入口可达 100~250 km，会被整体抹掉形成一圈无云带。云层采样 mip 随相机距离增长（`rayDist * 3e-5`），进入远处云层时步长按 `max(minStepSize, rayDist * 0.002)` 放粗，远处云自动用更粗的天气/细节纹理与更大的步长，呈现低质量但连续模糊的观感，同时避免地平线像素消耗与近景相同的步数。

## 体积云与原生天空：只追加云影与云，不接管天空

**Cesium 原生天空/大气/光照始终归 Cesium 所有。** 体积云管线不再关闭 `scene.skyAtmosphere` / `scene.skyBox`、不改 `backgroundColor`、不关闭 Tellux 大气，也不再提供自定义天空后处理 stage。管线阶段链收缩为 `NativeSky → CloudGroundShadow → Cloud`：

- `AtmospherePostProcess` 以 `createStage: false` 只加载 Bruneton LUT 供体积云光照查询，不加载 sky shader、不注册 stage；
- `AerialPerspectiveEffect` 以 `shadowOnly: true` 运行，只采样 BSM 并输出 `originalColor.rgb * shade`（`cloudGroundShadowShader.ts`，保留 `u_cloudShadowFloor` 地面漫射地板），不做 `GetSkyRadianceToPoint` 与 tonemap；
- 外部模块（大气面板、高级特效、HUD、洪水模拟）不再需要 `isCloudPipelineActive` 门控；体积云与原生地面大气也不再互斥。

因此开启体积云后，黄昏/晨晓等 Cesium 原生天空与光照效果保持完整，云体亮度由 V3.7.35 风格预设参数与原生 tonemap 共同决定。

## 官方 API 依据

2026-12-14 后续已实施云通道质量分档、自适应分辨率、深度感知重建、持续云影同步及大范围刚性配准拒绝保护。云通道与云影的早期改动见[云画质与云影实施记录](../LLM_record/26-12/2026-12-14/2026-12-14-cloud-quality-shadow-and-terrain-safety.md)；逐顶点贴合、像素预算与偏移驱动的云影刷新见[逐顶点贴合与云预算实施记录](../LLM_record/26-12/2026-12-14/2026-12-14-tileset-terrain-conform-and-cloud-budget.md)。上文早期未实测说明不代表这些新增代码未运行检查；真实山区数据的逐栋源高程重建及用户硬件性能对照仍未完成。

- [Scene 的按需渲染](https://cesium.com/learn/cesiumjs/ref-doc/Scene.html)：`requestRenderMode` / `requestRender` 与时间变化参数。
- [Cesium3DTileset 构造和缓存](https://cesium.com/learn/cesiumjs/ref-doc/Cesium3DTileset.html)：SSE、byte cache、估算瓦片内存及动态加载状态。
- [Model](https://cesium.com/learn/cesiumjs/ref-doc/Model.html)：公开异步加载与模型状态。
- [Terrain sampling](https://cesium.com/learn/cesiumjs/ref-doc/global.html#sampleTerrainMostDetailed)：地形高程采样能力与 provider 条件。
