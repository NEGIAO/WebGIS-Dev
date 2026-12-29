# Phase 2：Cesium 3D 渲染治理、冷启动并行与引擎切换优化

> 状态：✅ 已完成
> 所属总纲：[`../2026-12-29-performance-ux-optimization-master-plan.md`](../2026-12-29-performance-ux-optimization-master-plan.md)
> 推荐模型：`Gemini 4 Carbon (High)` 或 `Gemini 4 Neon (Extra High)`（涉及 WebGL 按需渲染租约、相机与异步生命周期，并发边界复杂）
> 预期收益：静态 3D 空闲 GPU 占用趋近于 **0%**；消除鼠标移动双次 `gl.readPixels` 停顿；冷切 3D 提速 **40–60%**；消除 2D↔3D 视角二次跳变

---

## 本阶段锁定红线

- **Cesium FPS 面板永久常开**：`frontend/src/domains/cesium/composables/core/useCesiumBootstrap.ts` 中的 `debugShowFramesPerSecond = true` **严禁关闭、删除、改条件或包裹进 `import.meta.env.DEV`**，也不得再询问用户！
- **按需渲染一键回退**：保留 `ENABLE_REQUEST_RENDER_MODE` 开关常量，确保实机如遇异常可一行回退 `false`。
- **域隔离**：`domains/cesium` 严禁 import `domains/ol`；跨引擎协调仅放在 `frontend/src/app/`。
- **结构与架构文档同步**：完成后同步更新 `Docs/TODO/2026-12-14-cesium-performance-grounding-rendering-unification-plan.md` 与 `Docs/Architecture/cesium-rendering-and-ground-placement.md` 的按需渲染状态描述。

---

## 子任务清单

### - [x] `P2.1` 按 `hudVisible` 门控 `MOUSE_MOVE` 深度拾取，消除双次 GPU `gl.readPixels` 停顿

- **涉及文件**：
  - `frontend/src/domains/cesium/composables/interaction/useCesiumInteractions.ts`（L71-L81、L134-L186）
  - `frontend/src/domains/cesium/composables/scene/useCesiumAtmosphereAndHud.ts`（L154，`hudVisible = ref(false)`）
  - `frontend/src/domains/cesium/components/CesiumContainer.ts`
- **根因**：
  - 默认 `hudVisible === false`（坐标 HUD 根本未渲染在 DOM），但每次 `MOUSE_MOVE` 仍安排 rAF 调用 `pickCartesian()` → `pickSceneDepthPosition()`，连续执行 **`scene.pick(windowPosition)` + `scene.pickPosition(windowPosition)`**，在 Cesium/WebGL 中触发同步 `gl.readPixels` GPU→CPU 管线停顿，导致鼠标在 3D 画面上仅仅晃动就掉帧。
- **具体实施步骤**：
  1. 在 `useCesiumInteractions.ts` 接入可选的 `isCoordinateHudActive?: () => boolean`（来自 `hudVisible.value` 或显式坐标拾取回调）；当返回 `false` 时，直接早退，不安排 rAF、不调用任何 `pick` API。
  2. 当坐标 HUD 真正开启时：
     - 加 `~120ms`（约 `8 Hz`）节流；
     - 优先使用 CPU 射线 `scene.globe.pick(ray, scene)` / `camera.pickEllipsoid()`；仅在需要 3D Tiles/模型表面高度时按需降级/补充 `scene.pickPosition`，避免无条件先跑一次 `scene.pick()`。
  3. 确认组件卸载或 `hudVisible` 由 `true` 切回 `false` 时取消挂起的 rAF/节流定时器。
- **回归测试**：
  - 为 `useCesiumInteractions` 补单测：`hudVisible=false` 时连续触发 `MOUSE_MOVE` 应产生 **0 次** `scene.pick` / `scene.pickPosition` 调用；`hudVisible=true` 时受节流保护。
- **验收标准**：
  - 默认打开 3D（HUD 隐藏）移动鼠标无深度回读卡顿；开启 HUD 后坐标读数仍正常刷新。

---

### - [x] `P2.2` 补齐 5 处渲染租约 / `requestRender()` 并正式开启 `ENABLE_REQUEST_RENDER_MODE = true`

- **涉及文件**：
  - `frontend/src/domains/cesium/composables/interaction/useCesiumRenderMode.ts`（L27）
  - `frontend/src/domains/cesium/modules/route-fly/firstPersonFlyController.ts`（L404-L465）
  - `frontend/src/domains/cesium/composables/camera/useCesiumCameraEnhanced.ts`（L300-L355）
  - `frontend/src/domains/cesium/composables/draw/useCesiumDrawMeasure.ts`（L508-L524）
  - `frontend/src/domains/cesium/composables/draw/drawHandleRegistry.ts`（L500-L507）
  - `frontend/src/domains/cesium/vendors/cesium-navigation/viewModels/NavigationViewModel.ts`（L465、L567）
  - `frontend/src/domains/cesium/composables/dataImport/useCesiumDataImport.ts`（CZML/时序数据源检查）
- **根因**：
  - 既有租约管理器仅覆盖 `useCesiumRouteRendering`、`setupCloudIntegration`、`FluidSimulationPanel`、`usePlayerController`、`useCesiumWind`；剩余 5 处活跃消费者缺少租约或 `requestRender()`，阻塞了总开关开启。
- **具体实施步骤**：
  1. **`FirstPersonFlyController`**：漫游开始/恢复时调用 `acquireContinuous(viewer, 'route-fly')` 保存幂等 disposer；暂停/停止/销毁时释放。
  2. **`useCesiumCameraEnhanced`**：自定义 rAF `camera.setView` 平滑过渡期间持有 `acquireContinuous(viewer, 'camera-enhanced')`（或每帧 `scene.requestRender()`），完成/取消/销毁时必释放（`try/finally`）。
  3. **`useCesiumDrawMeasure` & `drawHandleRegistry`**：每次 `CallbackProperty` 预览点更新、顶点拖拽移动、增删顶点、取消/完成时调用 `viewer.scene.requestRender()`（注意与 `P4.3` 的 rAF 合并兼容，先确保不漏帧）。
  4. **`NavigationViewModel`**：取消 L465、L567 等处的 `notifyRepaintRequired()` 注释（或调用 `scene.requestRender()`），覆盖罗盘旋转/俯仰/归北/缩放操作。
  5. **CZML / 时序动态 DataSource**：在 `useCesiumDataImport.ts`（或独立轻量检测函数）判断加载的 `CzmlDataSource` / `DataSource` 是否包含随时间变化的属性（例如存在有效 `clock` 或非静态时间区间）；激活、可见且 `clock.shouldAnimate` 时持租约，隐藏/移除/暂停时释放，并注意避免静态 GeoJSON/KML 误持租约。
  6. 全仓再 `grep` 一次 `clock.onTick`、`preRender`、`requestAnimationFrame`、`CallbackProperty` 确认无遗漏的连续动画消费者后，将 `useCesiumRenderMode.ts:27` 的 `ENABLE_REQUEST_RENDER_MODE` 改为 `true`（保留清晰注释与一键回退路径）。
  7. 同步检查 `cesiumLabelLayout`、云/风/流体/人物漫游与 FPS 面板在按需模式下的帧刷新（**不得**关闭 `debugShowFramesPerSecond`）。
- **回归测试**：
  - 扩充 `useCesiumRenderMode` 相关单测及 5 处消费者的 acquire/release 配对与幂等释放测试（确保异常/卸载不泄漏租约计数，计数归零时恢复 `requestRenderMode = true`）。
- **验收标准**：
  - 所有租约配对测试通过；静态 3D 场景无活动租约时 `scene.requestRenderMode === true`；5 类交互均不冻结画面。

---

### - [x] `P2.3` 暂停隐藏态 3D 时钟、缓存北京时间格式化、控制 HiDPI DPR、按需挂载特效/流体、移出常驻逐帧监听

- **涉及文件**：
  - `frontend/src/domains/cesium/composables/core/useCesiumBootstrap.ts`（L171-L195、L448-L455、L514-L516）
  - `frontend/src/domains/cesium/composables/core/cesiumTimeSystem.ts`（L15-L56）
  - `frontend/src/domains/cesium/components/CesiumContainer.vue`（L39-L57）
  - `frontend/src/domains/cesium/components/CesiumAdvancedEffects.ts`（L206-L212、L257-L284、L455-L518）
  - `frontend/src/domains/cesium/composables/scene/useCesiumAtmosphereAndHud.ts`（L207-L247）
  - `frontend/src/domains/cesium/vendors/cesium-navigation/viewModels/NavigationViewModel.ts`（L75-L77）
- **锁定提醒**：**`debugShowFramesPerSecond = true` 保持原样不动！**
- **具体实施步骤**：
  1. **隐藏态暂停时钟**：在 `useCesiumBootstrap.ts` 中，当 `active` 切为 `false`（用户切回 2D OL 或账号面板全屏遮蔽）时，记录原 `viewer.clock.shouldAnimate` 并将其设为 `false`（必要时结合 `useDefaultRenderLoop = false`）；恢复 `active === true` 时还原原 `shouldAnimate`。
  2. **缓存 `cesiumTimeSystem.ts` 格式化**：在 `dateFormatter` 和 `timeFormatter` 中按「整数秒（`Math.floor(epochMs / 1000)`）」或「整数天」缓存 `Intl.DateTimeFormat` 实例与格式化字符串，避免每帧重复执行 `formatToParts` + `filter`/`map`/`Object.fromEntries`。
  3. **HiDPI 分辨率封顶**：核查 `useBrowserRecommendedResolution: false`（L449）；在保留清晰度的前提下限制超高 DPR（例如 `viewer.resolutionScale = Math.min(window.devicePixelRatio || 1, 1.5)`，或按触屏/移动与 3× 屏设上限 `1.5`），避免 Retina/手机产生 4×–9× 片元着色浪费。**绝不改动 `debugShowFramesPerSecond = true`**。
  4. **按需挂载 `CesiumAdvancedEffects` 与 `FluidSimulationPanel`**：在 `CesiumContainer.vue:39-57` 中改为仅在 `cesiumReady && anyAdvancedEffectEnabled`（或首次启用特效）与 `cesiumReady && fluidPanelRequested` 时通过 `v-if` 挂载，杜绝进 3D 默认启动 80ms `setInterval`、编译 3 个 `PostProcessStage` 与常驻 `scene.preRender`（`cartesianToCartographic`）。注意保证关闭后再打开与卸载清理干净，且不影响 `CesiumToolPanel` 里的特效开关双向绑定。
  5. **移除静止态逐帧监听**：
     - 将 `updateGroundAtmosphereFade` 从 `scene.preRender` 迁至 `camera.changed`（复用 `createCameraRefreshScheduler`），且当 `groundAtmosphereAutoFade === false` 时解绑；
     - 在 `NavigationViewModel.ts:75-77` 中将 `heading` 更新迁至 `camera.changed` 并加 `1e-4` rad epsilon 判断，避免无变化也写入 Knockout observable。
- **回归测试**：
  - `cesiumTimeSystem` 同秒复用测试；`active` 切换暂停/还原 `shouldAnimate` 测试；默认未开特效/流体时不挂载相关组件与 stage 的断言。
- **验收标准**：
  - 切回 2D 后无 60–144Hz `Intl.formatToParts` 调用；默认进 3D 不编译高级后处理 shader、无 80ms interval；`debugShowFramesPerSecond` 仍为 `true`。

---

### - [x] `P2.4` 并行化 Cesium 冷启动瀑布、消除二次底图加载与遮罩闪烁

- **涉及文件**：
  - `frontend/src/domains/cesium/composables/core/useCesiumBootstrap.ts`（L302-L406、L435-L451、L544-L629）
  - `frontend/src/domains/cesium/composables/core/cesiumRuntime.ts`（L23-L31）
  - `frontend/src/domains/common/data-import/cesiumWarmup.ts`（L18、L36-L57）
  - `frontend/src/domains/cesium/composables/layers/useCesiumLayers.ts`（L291-L306）
  - `frontend/src/app/composables/useHomeEngineSwitch.ts`（L327、L358）
- **根因**：
  - `bootCesium()` 串行执行：`loadRuntimeMapTokens()` → `loadCesiumRuntime()`（5.37 MB `Cesium.js` → 串行 `widgets.css`）→ `initViewer()`（用默认底图立刻发起瓦片请求）→ `initCustomTerrain()` → `apiGetRuntimeDefaults()`（若不同于默认底图，丢弃刚发起的首批瓦片再换底图！）→ `waitForInitialSceneReady()`（等全部 `globe.tilesLoaded === true`，超时 30s）。
  - `useCesiumLayers.ts:291-306` 用 500ms `setInterval` 轮询 15s 等待 Viewer。
  - `ensureCesiumLoaded()` 与 `bootCesium()` 各自独立开关 `GlobalLoading`，导致遮罩闪一下。
- **具体实施步骤**：
  1. `cesiumRuntime.ts`：一旦 `getActiveCesiumBaseUrl()` 可确定，立即与 `Cesium.js` 并行加载 `Widgets/widgets.css`（无需等 JS 执行完才插 `<link>`）。
  2. `cesiumWarmup.ts`：空闲预热时顺带预取 `widgets.css` 与 `CesiumContainer` 分片（保持低优先级、尊重省流/弱网判断）。
  3. `useCesiumBootstrap.ts`：`bootCesium()` 改为 `Promise.all` 并行执行 `loadRuntimeMapTokens`、`loadCesiumRuntime` 以及**仅在无 URL/本地偏好时**请求 `apiGetRuntimeDefaults()`；在 `initViewer()` **之前**确定最终目标 `initialBasemapId`（优先级：`URL → localStorage → defaults → DEFAULT_BASEMAP_PRESET_ID`）与 `applyCesiumIonToken()`，彻底消灭建完即换二次底图加载。
  4. `useCesiumLayers.ts:291-306`：移除 500ms `rsvcInitTimer` 轮询，改为在 `initViewer()` 完成后直接显式触发初始化回调。
  5. `waitForInitialSceneReady`：改为首批视口关键瓦片渲染完成（或首次 `tileLoadProgressEvent` 归零 / 有限稳定帧）即 resolve，兜底超时由 30s 缩短至 `6000ms–8000ms`。
  6. `useHomeEngineSwitch.ts` 与 `useCesiumBootstrap.ts` 统一使用带 owner（如 `owner: 'cesium-boot'`）的加载遮罩，消除加载 `Cesium.js` 与初始化场景之间的短暂闪烁。
- **回归测试**：
  - 验证目标初始底图决策优先级（URL/缓存命中不额外拉 `defaults`、且 `Viewer` 构造仅建 1 次目标底图）；验证遮罩无闪断。
- **验收标准**：
  - 冷切 3D 时 `Cesium.js`、`widgets.css` 与 `map-tokens` 并行加载；非默认底图用户只触发 1 次底图瓦片加载。

---

### - [x] `P2.5` 统一 2D↔3D 切换单次相机落位、消除重复 resize 与轮询

- **涉及文件**：
  - `frontend/src/app/composables/useHomeEngineSwitch.ts`（L446-L549、L575-L591）
  - `frontend/src/domains/cesium/components/CesiumContainer.ts`（L624-L642）
  - `frontend/src/domains/cesium/composables/core/useCesiumBootstrap.ts`（L190-L200）
  - `frontend/src/domains/ol/components/MapContainer.ts`（确认 `updateSize` 导出）
- **根因**：
  - 热切 2D→3D 时：`resumeView()` 调 `viewer.resize()` (#1) + `restoreCameraFromUrl()`（写相机 #1）→ `{ flush: 'post' }` watch 调 `viewer.resize()` (#2) → `useHomeEngineSwitch` 再 `nextTick()` 写 `analyticH`（写相机 #2）→ 再 `nextTick()` 跑 `globe.pick` 写 `correctedH`（写相机 #3）。引发肉眼可见的视角“双跳”及大量中间 LOD 瓦片请求作废。
  - 3D→2D 时未同步调 `mapContainerRef.value?.updateSize?.()`，需等异步 `ResizeObserver`。
  - `waitForAgentMapViewReady` 用 `50ms` `setTimeout` 轮询。
- **具体实施步骤**：
  1. 切换 2D→3D 前一次性算好目标姿态 `targetView`，传给 `cesiumContainerRef.resumeView({ targetView })`；传了 `targetView` 时跳过冗余 `restoreCameraFromUrl()`，并统一由一处执行 `viewer.resize()`（去重 #1 与 #2）。
  2. 高度校正：仅当 `globe.pick` 实际采样与 `analyticH` 偏差超过阈值（例如 `>5%`）时才执行 1 次修正，避免无意义二次 `setView`。
  3. 3D→2D 返回时，在 `is3DMode.value = false` + `nextTick()` 后同步调用 `mapContainerRef.value?.updateSize?.()`。
  4. 将 `waitForAgentMapViewReady` 的 50ms 轮询改为响应式 `watch` + 超时 Promise。
- **回归测试**：
  - 扩展引擎切换单测：断言 `resumeView({ targetView })` 仅执行 1 次 `resize` 且不触发冗余 `restoreCameraFromUrl`；断言 3D→2D 调 `updateSize()`。
- **验收标准**：
  - 热切 2D↔3D 视角无双跳、无 2D 首帧拉伸闪烁。

---

### - [x] `P2.6` 浅层化 `cesiumLayers` 响应式、接通底图熔断器并补齐清理泄漏

- **涉及文件**：
  - `frontend/src/domains/cesium/stores/cesiumLayers.ts`（L39、L96、L152、L272、L349-L385）
  - `frontend/src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts`（L127-L140、L305-L315）
  - `frontend/src/domains/cesium/composables/layers/useCesiumLayers.ts`（L243-L283、L600-L622）
  - `frontend/src/domains/cesium/composables/layers/useCesiumBasemapSwitcher.ts`（L127-L130）
  - `frontend/src/domains/cesium/composables/core/useCesiumBootstrap.ts`（L242-L300）
  - `frontend/src/domains/cesium/composables/dataImport/dataSourceLifecycle.ts`（L186-L198）
- **根因**：
  - `cesiumLayers.records` 用深层 `ref()`，将海量 `presentation.sourceStyles` 全部包成 Vue Proxy；每次改显隐/透明度/标签都全量重扫 `stopPresentationSync` 与 `projectImportSource`。
  - `useCesiumBasemapSwitcher` 实例化后 **0 调用方**，且仍检查 Cesium 1.104+ 已废弃移除的 `provider.ready` / `provider.readyPromise`（项目运行 Cesium 1.146）。
  - 清理缺口：`resetCesiumViewerForRetry()` 未释放 `presentation`/`cesiumLabelLayout` 监听器；`cleanupLayers()` 未调 `abortAllDescriptorRequests()`；`clearAllDataSources()` 兜底循环漏判 `I3SDataProvider`。
- **具体实施步骤**：
  1. 对齐 OL 实践（`useLayerStore.ts`），将 `cesiumLayers.records` 改为 `shallowRef<CesiumLayerRecord[]>([])`，写入时对 `presentation` 等大对象做 `markRaw()`，确保每次更新仍替换数组引用以触发视图响应；在 `useCesiumLayerAdapter.ts` 中仅针对变化记录 ID 做增量同步（不重扫未变动图层）。
  2. 更新 `useCesiumBasemapSwitcher.ts` 适配 Cesium 1.146 的 provider 就绪语义（移除 `readyPromise` 依赖，基于 `errorEvent` 与瓦片失败计数/超时熔断），并在 `useCesiumLayers.ts` 的 `watch(activeBasemap)` 中改为走 `basemapSwitcher.switchBasemap()`（保留原有底图切换回执与取消竞态保护）。
  3. 补齐 3 处清理：`cleanupLayers()` 调用 `abortAllDescriptorRequests()`；`resetCesiumViewerForRetry()` 销毁旧 `presentation`/`labelLayout` 订阅；`clearAllDataSources()` 兜底循环补 `I3SDataProvider` 移除分支。
- **回归测试**：
  - `cesiumLayers` 浅层代理断言（`isProxy(record.presentation) === false` 且显隐/样式变更仍正确触发更新）；`useCesiumBasemapSwitcher` 失败回退单测（不读 `readyPromise`）；卸载/重试清理断言。
- **验收标准**：
  - 大图层下 3D TOC 开关显隐/标注顺畅无滞后；底图错误可触发熔断降级。

---

## 本阶段验证命令（Windows PowerShell 5.1）

```powershell
cd frontend
npm run typecheck; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npx eslint src --max-warnings=0; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npx vitest run; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm run build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
cd ..

python Scripts/CheckBundleBudget.py; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckStructureTree.py --quiet; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckDocumentation.py --quiet; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckDomainDeps.py frontend/src; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckVueParadigm.py frontend/src; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckUiConventions.py; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckArchGuardrails.py --quiet; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

## 需人工 / 真机复核项

- [ ] 3D 静置 60s（无云/风/流体/漫游/动态 CZML）：GPU 占用明显下降、风扇平稳、**FPS 面板仍常开可见**
- [ ] 开启云/风/流体/第一人称漫游/人物漫游/绘制测量/罗盘旋转/CZML 动画时无画面冻结
- [ ] 隐藏坐标 HUD 时移动鼠标流畅；开启 HUD 后坐标仍实时刷新
- [ ] 2D↔3D 连续往返 5 次无双跳、无黑帧、无内存/监听器异常飙升
