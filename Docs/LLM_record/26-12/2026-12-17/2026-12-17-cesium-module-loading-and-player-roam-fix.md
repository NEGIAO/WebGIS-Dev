# 2026-12-17 三维模块资源加载进度遮罩与人物漫游碰撞/朝向姿态修复

> **版本归并说明（V3.7.40）**：本日志过程编号 V3.7.42 保留作追溯，正式版本号已并入 **V3.7.40**（本批暂存区唯一版本）；归并说明见 [V3.7.40 暂存区审查与版本归并日志](2026-12-17-v3740-staged-review-and-consolidation.md)。

- **日期与时间**：2026-12-17 21:30
- **任务等级**：L2 常规（目标版本：`V3.7.42`）

---

## 一、问题分析（事件逻辑链条）

### 1. Bug 1：三维模块资源加载缺乏统一进度遮罩

- **核心症状**：除体积云（`setupCloudIntegration.ts`）开启时会弹出居中 HUD 遮罩实时显示下载字节数、总大小、百分比及取消按钮外，其余三维模块在拉取静态/远程资源时无进度遮罩或仅弹普通 toast，用户无法感知下载进度，也无法在弱网/大文件场景下中止请求。
- **根本原因**：
  - `wind/useCesiumWind.ts` 直接调用裸 `fetch('./json/wind_globe.json')`（2.87 MB），无进度读取与取消信号。
  - `player-controller`（`usePlayerController.ts` / `playerController.ts` / `playerModelLoader.ts`）仅弹一条静态 toast，随后静默加载 Rapier3D WASM（~2 MB）、采样地形并调用 `Model.fromGltfAsync` 拉取 `UAL1_Standard.glb`（3.75 MB），无字节计数、阶段进度与取消能力。
  - `route-fly/firstPersonFlyController.ts` 在 `startFly()` 期间同步等待地形采样与 `drone.glb`（964 KB）装载，未接入全局加载遮罩。
  - `planar-route/composables/useKmzImport.ts` 的 `importPlanarKmzFromUrl` 裸调 `fetch(fileUrl)`；`planar-route/utils/frustum.ts` 的 `addFlyModel()` 仍引用已不存在的 `./model/CesiumDrone.gltf` 且无流式下载遮罩。
  - `fluid-simulation/FluidSimulationPanel.ts` 的 `createFluidAtScreenPosition` 仅调用无 owner、无进度条、不可取消的 `showLoading(t('loading.fluidHeights'))`。
- **受影响模块**：`domains/cesium/utils/`、`modules/wind/`、`modules/player-controller/`、`modules/route-fly/`、`modules/planar-route/`、`modules/fluid-simulation/`。

### 2. Bug 2-①：人物漫游行走模式下无法碰撞检测与站立在地面

- **核心症状**：进入人物漫游并退出飞行/处于行走模式时，角色无法踩在渲染地形或椭球地面上，物理碰撞检测失效或角色悬空/穿地。
- **根本原因**：
  1. `usePlayerController.ts` 设定 `MIN_HEIGHT = 5` 与 `floor = noTerrain ? 5 : terrainHeight + 5`，而地形碰撞体网格建立在 `0 m`（无地形）或 `terrainHeight`（有地形）处，且 `groundDistance(maxH * 4)` 射线最大长度仅 `4.32 m`（`< 5 m`）。角色下落到离地 5 m 时每帧被 `player.reset()` 强行拉回 5 m 并清零速度，永远碰不到地面碰撞体，`playerIsOnGround` 恒为 `false`。
  2. `usePlayerController.ts` 使用 `TERRAIN_HALF = 0.03` rad（约 382 km × 382 km）搭配 `resolution: 64`（单格约 6 km），在真实地形上与渲染地表偏差数十至数百米，在平坦椭球面上亦有 0.72 m 弦高差，且 `noTerrain === true` 时完全跳过动态碰撞体更新，走远后坠出碰撞网格。
  3. `PhysicsSystem.ts` 的 `terrainToTriMesh` 三角网索引顺序 `indices.push(a, d, b, b, d, e)` 在 Rapier Y-up 坐标系中法线朝下 `(0, -1, 0)`；同时未清洗 `sampleTerrain` 返回的 `undefined`/`NaN` 高程。
  4. `PhysicsSystem.moveCharacter` 未将 `this.charController.computedGrounded()` 写回 `this.onGround`，主循环缺少与 Rapier 着地状态的协同判定及自由落体终端速度上限。
- **受影响模块**：`modules/player-controller/usePlayerController.ts`、`playerController.ts`、`systems/PhysicsSystem.ts`、`utils/terrainHelper.ts`。

### 3. Bug 2-②：第三人称下人物方向错误且移动时姿态僵直不动

- **核心症状**：第三人称按下 WASD 方向键时，角色虽然向对应方向位移，但模型朝向与按键方向错位，且始终保持初始微倾/静止姿势，不播放行走/奔跑动画。
- **根本原因**：
  1. `utils/frame.ts` 的 `composeModelMatrixLookAt` 将按**行**排布的基向量矩阵 `[right.x, fwd.x, up.x, ...]` 传给**列主序**方法 `Matrix3.fromArray`，构造出了转置矩阵 $R^T$，导致人物局部朝向在水平面与俯仰方向发生镜像反转。
  2. `playerController.ts` 初始化第三人称相机轨道角 `this.cam.theta = this.yaw + (facingOffset ?? 0) + Math.PI` 时错误叠加了模型局部轴修正角 `facingOffset`，且默认 `rotateY: -Math.PI / 2`，使人物正面与相机视线初始偏移 90°。
  3. 因 Bug 2-① 导致 `playerIsOnGround` 恒为 `false`，`AnimationSystem.setAnimationByPressed()` 的地面动画分支永远无法进入；同时 `AnimationSystem.ts` 将 `animateWhilePaused: true` 误传入 `activeAnimations.add()` 单条参数（Cesium 1.146 需挂在 `model.activeAnimations` 集合上），且无权重混合支持的伪 crossfade 逻辑在快速按键切换时会出现动画泄漏或误删当前激活动画。
- **受影响模块**：`modules/player-controller/utils/frame.ts`、`playerController.ts`、`playerDefaults.ts`、`usePlayerController.ts`、`systems/AnimationSystem.ts`。

---

## 二、架构与数据流（Mermaid）

```mermaid
flowchart LR
    subgraph Modules["Cesium 功能模块"]
        W["Wind 风场<br/>wind_globe.json"]
        P["Player 人物漫游<br/>UAL1_Standard.glb + Rapier"]
        R["RouteFly 路线漫游<br/>drone.glb + 采样"]
        PL["PlanarRoute 面状航线<br/>KMZ + drone.glb"]
        FL["Fluid 流体淹没<br/>区域高程采样"]
    end

    Loader["moduleResourceLoader.ts<br/>createModuleLoadingSession<br/>fetchBlobUrlWithProgress"]
    AssetFetch["cloud/lib/assetFetch.ts<br/>fetchArrayBufferWithProgress<br/>fetchBlobWithProgress"]
    HUD["@common/ui/loading<br/>GlobalLoading.vue<br/>实时字节 / 百分比 / 可取消"]

    W --> Loader
    P --> Loader
    R --> Loader
    PL --> Loader
    FL --> HUD
    Loader --> AssetFetch
    Loader --> HUD
```

```mermaid
flowchart TD
    Input["InputSystem (WASD/Shift/Space)"] --> Ctrl["playerController.updatePlayer"]
    Ctrl -->|"ENU 位移 (velE, velN, velU)"| Phys["PhysicsSystem.moveCharacter<br/>Rapier KinematicCharacterController"]
    Phys -->|"computedGrounded + terrainToTriMesh(+Y 法线)"| Ground["着地判定 & 防穿地兜底"]
    Ground --> Anim["AnimationSystem<br/>activeAnimations.animateWhilePaused=true<br/>单活跃 runtime 干净切换"]
    Ctrl -->|"列主序 Matrix3.fromArray [right, fwd, up] + facingOffset"| Frame["LocalFrame.composeModelMatrixLookAt"]
    Frame --> Model["Cesium.Model.modelMatrix & 骨骼动画"]
```

---

## 三、候选方案对比与选定方案

| 维度 | 方案 A（仅各模块各自调用 `showLoading`） | 方案 B（抽离共享 `moduleResourceLoader.ts` 复用 `assetFetch`）【选定】 |
|---|---|---|
| 代码复用与一致性 | 各模块重复写 `AbortController`、流式读取、`blobUrl` 生命周期与阶段文案 | 统一由 `createModuleLoadingSession` + `fetchBlobUrlWithProgress` 管理，语义与体积云 HUD 对齐且保持 owner 隔离 |
| 对体积云回归风险 | 低 | 无侵入：直接重导出 `cloud/lib/assetFetch.ts`，不改动 `assetFetch.ts` 原实现，现有体积云测试零风险 |
| `frame.ts` 矩阵修复 | 改用 `Matrix3.fromRowMajorArray` | 直接传列主序参数给 `Matrix3.fromArray([right.x, right.y, right.z, fwd.x, fwd.y, fwd.z, up.x, up.y, up.z])`，兼容任意 Cesium 版本/测试桩 |

---

## 四、修改内容

1. **抽离共享模块加载遮罩工具**（`frontend/src/domains/cesium/utils/moduleResourceLoader.ts`）：
   - 复用并重导出 `modules/cloud/lib/assetFetch.ts` 的 `fetchArrayBufferWithProgress`、`fetchBlobWithProgress`、`isAbortError`、`throwIfAborted`。
   - 新增 `createModuleLoadingSession`（按 `owner` 隔离，统一驱动 `showLoading`/`setLoadingProgressDetail`/`hideLoading`，支持实时字节、进度条、非网络阶段标签切换与可取消 `AbortController`）与 `fetchBlobUrlWithProgress`（流式下载后生成带 `basePath` 的可释放 `blobUrl`）。
2. **三维各模块接入统一资源加载遮罩**：
   - 全球风场（`wind/useCesiumWind.ts`）：流式加载 `./json/wind_globe.json` 并展示字节与解析阶段进度，支持取消及并发代次隔离。
   - 人物漫游（`player-controller/types.ts`、`playerModelLoader.ts`、`gltfGeometry.ts`、`playerController.ts`、`usePlayerController.ts`）：移除静态 toast，全链路接入 HUD 遮罩，覆盖模块加载、Rapier3D 初始化、地形碰撞采样及 `UAL1_Standard.glb` 字节流式下载，支持随时取消并清理半成品资源。
   - 路线漫游（`route-fly/firstPersonFlyController.ts`）：`startFly()` 展示高程采样、`drone.glb` 流式下载（含本地缓存与 `revoke`）与 CZML 装载进度，支持取消。
   - 面状航线（`planar-route/composables/useKmzImport.ts`、`utils/frustum.ts`）：远端 KMZ 下载接入进度遮罩；`addFlyModel()` 将失效 `./model/CesiumDrone.gltf` 修正为 `./glb/drone.glb` 并接入流式下载遮罩与 `blobUrl` 释放。
   - 流体淹没（`fluid-simulation/FluidSimulationPanel.ts`）：升级为带 `owner: 'cesium-fluid'`、阶段进度与取消按钮的 HUD 遮罩。
3. **修复人物漫游行走碰撞与地面站立（Bug 2-①）**：
   - `terrainHelper.ts`：显式排除 `EllipsoidTerrainProvider`。
   - `PhysicsSystem.ts`：`moveCharacter` 写回 `this.onGround = this.charController.computedGrounded()`；`terrainToTriMesh` 清洗 `undefined`/`NaN` 高程，并将网格索引修正为 `indices.push(a, b, d, b, e, d)` 使三角面法线严格朝 `+Y`。
   - `playerController.ts`：为自由落体增加终端速度钳制，并在 `moveCharacter` 后同步 Rapier `this.physics.onGround`。
   - `usePlayerController.ts`：移除阻挡落地的 `MIN_HEIGHT = 5` / `floor = terrainHeight + 5`，改用基于真实米制半径的 `buildTerrainColliderRect`（真实地形 1 km×1 km / 椭球面 2 km×2 km）、`-3 m` 防穿地兜底、飞行退出/出圈动态重建碰撞体及 `terrainProviderChanged` 监听。
4. **修复第三人称人物朝向与姿态动画（Bug 2-②）**：
   - `utils/frame.ts`：将 `composeModelMatrixLookAt` 传入 `Matrix3.fromArray` 的数组更正为列主序 `[right.x, right.y, right.z, fwd.x, fwd.y, fwd.z, up.x, up.y, up.z]`，消除矩阵转置导致的镜像翻转。
   - `playerController.ts` / `playerDefaults.ts` / `usePlayerController.ts`：移除 `cam.theta` 中误加的 `facingOffset`、`rotateY` 默认归 `0` 并由启动时 `camera.heading` 推导初始朝向。
   - `systems/AnimationSystem.ts`：在 `model.activeAnimations` 集合层面设置 `animateWhilePaused = true`；移除有状态泄漏风险的伪 crossfade，改为单 `activeRuntime` 干净替换；兼容 `localStopTime`，哈希纳入 `isFirstPerson` 并在离地/落地时重置 `lastInputHash`。

---

## 五、修改原因

1. 提升大体积三维资源（JSON/GLB/KMZ/WASM/高程）加载的可观测性与可控性，避免用户误以为界面卡死。
2. 修复人物漫游物理地面碰撞失效、穿地/悬空、第三人称朝向镜像错乱与动画僵直问题，使行走模式可用、观感自然。

---

## 六、影响范围

- 前端 Cesium 工具模块资源加载生命周期与全局 HUD 遮罩（owner 隔离，不影响 2D 引擎与体积云原有流程）。
- 前端 Cesium 人物漫游物理、局部坐标转换、相机初始方位角与骨骼动画系统。

---

## 七、测试方案

### Agent 已执行

- **类型检查**：`Push-Location frontend; npm run typecheck`（`vue-tsc --noEmit`）→ **0 错误**。
- **ESLint 检查**：对本次新增及修改的 18 个 `.ts` 文件执行 `npx eslint ...` → **0 错误、0 警告**。
- **定向回归测试**：`npx vitest run tests/cesium/moduleResourceLoader.test.ts tests/cesium/playerControllerFixes.test.ts` → **2 files / 9 tests 全部通过**（`moduleResourceLoader` 5 项、`playerControllerFixes` 4 项）；`cloudIntegrationLifecycle.test.ts`（11 项）与 `cloudPipeline.test.ts`（7 项）均通过。
- **全量前端测试**：`npm test`（`vitest run`）→ **100 files / 767 tests 全部通过**。
- **仓库门禁（5 项全绿）**：
  - `python Scripts/CheckStructureTree.py` → `文档条目 911 · 磁盘文件 911 · 漏登记 0 · 幽灵条目 0`
  - `python Scripts/CheckConfigRegistry.py` → `配置登记门禁全部通过`
  - `python Scripts/CheckDomainDeps.py frontend/src` → `TOTAL: 0`
  - `python Scripts/CheckVueParadigm.py frontend/src` → `范式化组件：87 个 全部通过`
  - `python Scripts/CheckVersionConsistency.py` → `OK V3.7.42 · README 三处 + CHANGELOG 一致，版本表 3 行`
- **§11.2 平台红线自查**：`git grep` 扫描 `backend/ deploy/ frontend/src/ .github/` 仅命中已知假阳性 `maxRayDistance`（体积云采样参数）；`deploy/.env` 生产基线检查无命中（exit 1），全绿通过。

### 待用户实机验证

1. 在三维视图中依次开启「全球风场」「人物漫游」「路线漫游（绘制并起飞）」「面状航线」「流体淹没选点」，确认均弹出居中 HUD 遮罩并实时展示下载字节数、阶段、百分比进度条及「取消」按钮，点击取消可干净中止而不报错。
2. 启动人物漫游（第三人称行走模式），在平坦椭球底图与开启地形的山区两种场景下测试：角色下落至地面后稳定站立于地表，按 W/A/S/D 人物正面朝向移动方向旋转、播放走/跑动画、Space 跳跃落地正常，斜坡可爬升、撞坡/落差碰撞正常。

---

## 八、变更文件清单

- `frontend/src/domains/cesium/utils/moduleResourceLoader.ts`：新增共享模块加载遮罩会话与 `fetchBlobUrlWithProgress` 工具。
- `frontend/src/domains/cesium/modules/wind/useCesiumWind.ts`：全球风场 `wind_globe.json` 接入实时字节进度遮罩与取消支持。
- `frontend/src/domains/cesium/modules/route-fly/firstPersonFlyController.ts`：路线漫游 `startFly` 接入高程采样与 `drone.glb` 下载进度遮罩及取消清理。
- `frontend/src/domains/cesium/modules/planar-route/composables/useKmzImport.ts`：远端 KMZ 下载接入字节进度遮罩与取消支持。
- `frontend/src/domains/cesium/modules/planar-route/utils/frustum.ts`：修正无人机模型路径为 `./glb/drone.glb` 并接入进度遮罩与 `blobUrl` 释放。
- `frontend/src/domains/cesium/modules/fluid-simulation/FluidSimulationPanel.ts`：流体采样与管线构建接入带 `owner` 与取消按钮的进度遮罩。
- `frontend/src/domains/cesium/modules/player-controller/types.ts`：扩展 `PlayerControllerOptions` 进度与取消信号回调字段。
- `frontend/src/domains/cesium/modules/player-controller/utils/playerModelLoader.ts`：使用 `fetchBlobUrlWithProgress` 下载人物 GLB 并上报实时字节进度。
- `frontend/src/domains/cesium/modules/player-controller/utils/gltfGeometry.ts`：`loadGltfGeometry` 支持流式进度与取消信号。
- `frontend/src/domains/cesium/modules/player-controller/utils/terrainHelper.ts`：显式排除 `EllipsoidTerrainProvider`。
- `frontend/src/domains/cesium/modules/player-controller/utils/frame.ts`：修复 `composeModelMatrixLookAt` 传给 `Matrix3.fromArray` 的列主序排布。
- `frontend/src/domains/cesium/modules/player-controller/systems/PhysicsSystem.ts`：同步 `computedGrounded()`，修复 `terrainToTriMesh` `+Y` 法线绕序并清洗非有限高程。
- `frontend/src/domains/cesium/modules/player-controller/systems/AnimationSystem.ts`：修正 `activeAnimations.animateWhilePaused = true` 与单活跃 `activeRuntime` 干净切换。
- `frontend/src/domains/cesium/modules/player-controller/playerDefaults.ts`：将默认 `rotateY` 修正为 `0`。
- `frontend/src/domains/cesium/modules/player-controller/playerController.ts`：修复 `cam.theta` 初始角、加入自由落体终端速度钳制、同步 `onGround` 及加载取消清理。
- `frontend/src/domains/cesium/modules/player-controller/usePlayerController.ts`：接入 HUD 进度遮罩，修复地面碰撞矩形、移除 +5 m 强拉回、增加飞行退出与地形切换碰撞重建。
- `frontend/tests/cesium/moduleResourceLoader.test.ts`：新增模块加载遮罩与风场取消回归测试（5 项）。
- `frontend/tests/cesium/playerControllerFixes.test.ts`：新增人物朝向矩阵、动画切换、地形三角网法线与地形检测回归测试（4 项）。
- `Docs/Guide/frontend-structure.md`：登记新增文件 `moduleResourceLoader.ts`。
- `README.md`：三处版本号更新为 `V3.7.42`。
- `Docs/Guide/CHANGELOG.md`：顶部新增 `V3.7.42` 变更记录。
- `Docs/LLM_record/26-12/2026-12-17/2026-12-17-cesium-module-loading-and-player-roam-fix.md`：本次修复分析、Mermaid 图、测试与变更清单日志。

---

## 九、遗留与风险

- **真机/WebGL/Rapier 运行时验证待完成**：Vitest 运行在 Node 环境（Rapier3D 物理引擎步进、Cesium WebGL 模型矩阵渲染与真实地形服务瓦片加载效果无法在无浏览器环境中实测），需用户在本地 dev 环境按第七节「待用户实机验证」逐项验收。
- **Cesium `Model.fromGltfAsync` 阶段耗时**：GLB 经流式 fetch 转为 `blob:` URL 后，Cesium 仍需短暂异步解析与上传 GPU 纹理，期间进度条停留在高进度阶段直到 `readyEvent` 触发并关闭遮罩。
