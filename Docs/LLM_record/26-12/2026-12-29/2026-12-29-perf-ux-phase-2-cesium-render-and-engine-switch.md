# Phase 2：Cesium 3D 渲染治理、冷启动并行与引擎切换优化

> 日期：2026-12-29
> 范围：`P2.1` – `P2.6`（对应 [`Docs/TODO/perf-ux-2026-12/phase-2-cesium-render-and-engine-switch.md`](../../../TODO/perf-ux-2026-12/phase-2-cesium-render-and-engine-switch.md)）
> 总纲：[`Docs/TODO/2026-12-29-performance-ux-optimization-master-plan.md`](../../../TODO/2026-12-29-performance-ux-optimization-master-plan.md)
> 阶段状态：✅ 已完成（2026-12-29 自动化验证全绿，真机/WebGL 观感待人工复核）

## 一、永久锁定红线（绝不修改）

1. `frontend/src/domains/cesium/composables/core/useCesiumBootstrap.ts`：`viewer.scene.debugShowFramesPerSecond = true` 在生产环境永久常开，不删除、不关闭、不限制为 DEV。
2. `frontend/src/domains/ol/layer/composables/useTileHDRendering.ts`：默认值 `true` 保持不变。
3. `frontend/public/min-enhanced.js`：`screenRecord: true`、`sendSpaPv: true`、`hashMode: true` 保持不变。
4. 不触碰 `entry` 分片文件（`main.ts`、`router/index.ts`、`auth.ts`、`useAppStore.ts` 等），避免突破 `entry_closure_gzip_kb` 硬上限（当前 `84.44 kB / 84.46 kB`）。
5. 不运行 `CheckBundleBudget.py --update`（只读校验）；不执行 `git push`；不违反三域隔离与 HF Space 红线。

## 二、问题定位与逐项方案

| 子项 | 根因定位 | 选定方案 | 主要受影响文件 |
|---|---|---|---|
| `P2.1` | `useCesiumInteractions.ts` 在 `hudVisible === false` 时仍每次 `MOUSE_MOVE` 安排 rAF 并连续调用 `scene.pick` + `scene.pickPosition`，引发双次 `gl.readPixels` GPU 同步停顿 | 接入惰性 `isCoordinateHudActive`（绑定 `hudVisible.value`），隐藏态早退零定时/零拾取；开启态做 `120ms` 节流、移除 `MOUSE_MOVE` 中的 `scene.pick()`、仅在存在可见 3D Tileset 时单次调用 `scene.pickPosition()`，否则走 CPU `globe.pick` / `pickEllipsoid`；HUD 收起或卸载时取消挂起定时器 | `useCesiumInteractions.ts`、`CesiumContainer.ts`、`tests/cesium/interactionsPickGating.test.ts` |
| `P2.2` | `ENABLE_REQUEST_RENDER_MODE` 仍为 `false`；`FirstPersonFlyController`、`useCesiumCameraEnhanced`、`useCesiumDrawMeasure`/`drawHandleRegistry`、`drawPolygon`、`NavigationViewModel` 与时序动态 CZML DataSource 缺少连续渲染租约或 `requestRender()` | 补齐 5 类消费者的成对 `acquireContinuous`/幂等释放或 `requestRender()`；为动态/CZML DataSource 增加按可见与激活状态管理的租约；保留 `ENABLE_REQUEST_RENDER_MODE` 作为单行回退开关并切换为 `true` | `firstPersonFlyController.ts`、`useCesiumCameraEnhanced.ts`、`useCesiumDrawMeasure.ts`、`drawHandleRegistry.ts`、`drawPolygon.ts`、`NavigationViewModel.ts`、`useCesiumDataImport.ts`、`useCesiumRenderMode.ts`、`renderGovernance.test.ts`、`requestRenderConsumers.test.ts` |
| `P2.3` | 隐藏态 3D 时钟继续推进且 `cesiumTimeSystem.ts` 每帧重复 `Intl.formatToParts`；超高 DPR 屏无分辨率封顶；`CesiumAdvancedEffects` 与 `FluidSimulationPanel` 默认挂载编译 3 个 stage + 80ms interval；`updateGroundAtmosphereFade` 与罗盘 `heading` 常驻 `preRender`/`postRender` | 隐藏态暂停/恢复 `viewer.clock.shouldAnimate`（保持 `useDefaultRenderLoop=true`）；`cesiumTimeSystem` 按整秒/整天缓存；`viewer.resolutionScale = Math.min(1, 1.5 / dpr)`（保留 `debugShowFramesPerSecond = true`）；特效与流体按需 `v-if` 挂载；大气渐隐迁移至 `createCameraRefreshScheduler`，罗盘 `heading` 迁移至 `camera.changed` + `1e-4` rad epsilon | `useCesiumBootstrap.ts`、`cesiumTimeSystem.ts`、`CesiumContainer.vue`、`CesiumContainer.ts`、`useCesiumToolModules.ts`、`useCesiumAtmosphereAndHud.ts`、`NavigationViewModel.ts`、`bootstrapVisibility.test.ts`、`navigationRenderSubscriptions.test.ts`、`timeAndAtmospherePerf.test.ts` |
| `P2.4` | `bootCesium()` 串行加载 tokens → `Cesium.js` → `widgets.css` → `initViewer()` → `defaults`（引发二次换底图）；`useCesiumLayers.ts` 500ms `setInterval` 轮询 15s；`waitForInitialSceneReady` 超时 30s；`useHomeEngineSwitch` 与 `useCesiumBootstrap` 各自开关遮罩闪烁 | `cesiumRuntime.ts` 并行 `Promise.all` 加载 CSS 与 JS；`cesiumWarmup.ts` 预取 `widgets.css` 并暴露可注册预热钩子（避免 `common` 反向依赖 `cesium`）；`bootCesium()` 并行 tokens + runtime + 条件 `defaults` 并在 `initViewer()` 前确定 `initialBasemapId`；移除 `rsvcInitTimer` 改为显式回调；收紧 `waitForInitialSceneReady` 至首批视口就绪 + 8s 兜底；统一遮罩 `owner: 'cesium-boot'` | `cesiumRuntime.ts`、`cesiumWarmup.ts`、`useCesiumLayers.ts`、`useCesiumBootstrap.ts`、`useHomeEngineSwitch.ts`、`coldBootOptimization.test.ts`、`homeEngineSwitch.test.ts` |
| `P2.5` | 2D→3D 热切触发 2 次 `viewer.resize()` 与 3 次相机写入（`restoreCameraFromUrl` + `analyticH` + `correctedH`）；3D→2D 未同步 `updateSize()`；`waitForAgentMapViewReady` 用 50ms 轮询 | `resumeView({ targetView })` 单次落位并跳过冗余 `restoreCameraFromUrl` 与重复 `resize`；高度校正仅在相对偏差 `>5%` 时触发；3D→2D 在 `nextTick()` 后同步调用 `mapContainerRef.value?.updateSize?.()`；`waitForAgentMapViewReady` 改用响应式 `watch` + 超时 | `CesiumContainer.ts`、`useCesiumBootstrap.ts`、`MapContainer.ts`、`useHomeEngineSwitch.ts`、`homeEngineSwitch.test.ts` |
| `P2.6` | `cesiumLayers.records` 深层 `ref` 代理大 `sourceStyles`；`stopPresentationSync` 无差量重扫；`useCesiumBasemapSwitcher` 未接入且依赖已移除的 `readyPromise`；存在 3 处清理缺口（`abortAllDescriptorRequests`、重试未解绑 `presentation`/`labelLayout`、兜底漏删 `I3SDataProvider`） | `records` 改 `shallowRef` + `markRaw(presentation)` 并按结构/显隐指纹增量同步；`useCesiumBasemapSwitcher` 适配 Cesium 1.146（`errorEvent` + `tileLoadProgressEvent` + 超时熔断）并接入 `watch(activeBasemap)`；补齐 3 处清理 | `cesiumLayers.ts`、`cesiumLayerSync.ts`、`useCesiumLayerAdapter.ts`、`cesiumPresentationBridge.ts`、`useCesiumBasemapSwitcher.ts`、`useCesiumLayers.ts`、`useCesiumBootstrap.ts`、`CesiumContainer.ts`、`dataSourceLifecycle.ts`、`auditBugfixRegressions.test.ts`、`storeReactivityAndCleanup.test.ts` |

## 三、验收标准

### 自动化验证（Automated Verified — 待收口回填）
- `cd frontend && npm run typecheck && npx eslint src --max-warnings=0 && npx vitest run && npm run build`
- `python Scripts/CheckBundleBudget.py`（只读，`entry_closure_gzip_kb` 不突破 `84.46 kB`）
- `CheckStructureTree.py`、`CheckDocumentation.py`、`CheckConfigRegistry.py`、`CheckDomainDeps.py`、`CheckVueParadigm.py`、`CheckUiConventions.py`、`CheckVersionConsistency.py`、`CheckArchGuardrails.py` 全部通过

### 需真机 / 人工复核（Needs Real-Device / Manual Verification）
- 3D 静置 60s（无云/风/流体/漫游/动态 CZML）：GPU 占用下降、FPS 面板仍常开可见
- 开启云/风/流体/第一人称漫游/人物漫游/绘制测量/罗盘旋转/CZML 动画时无冻结
- 隐藏坐标 HUD 时鼠标移动流畅；开启 HUD 后坐标仍实时刷新
- 2D↔3D 连续往返 5 次无双跳、无黑帧、loading 遮罩无闪烁
- Retina / 3× 移动屏 DPR 1.5× 封顶清晰度与帧率平衡

## 四、实测结果

### Automated Verified（2026-12-29 终版代码后全量实跑）

- **类型检查**：`cd frontend && npm run typecheck` → 通过（0 error）
- **代码规范**：`cd frontend && npx eslint src --max-warnings=0` → 通过（0 error / 0 warning）
- **单元测试**：`cd frontend && npx vitest run` → **209 / 209** 文件、**1431 / 1431** 用例全部通过（12.36s）
  - 新增：`tests/cesium/interactionsPickGating.test.ts`（5）、`tests/cesium/requestRenderConsumers.test.ts`（5）、`tests/cesium/timeAndAtmospherePerf.test.ts`（2）、`tests/cesium/coldBootOptimization.test.ts`（3）、`tests/cesium/storeReactivityAndCleanup.test.ts`（4）
  - 更新：`tests/cesium/renderGovernance.test.ts`、`tests/cesium/bootstrapVisibility.test.ts`、`tests/cesium/navigationRenderSubscriptions.test.ts`、`tests/url-state/homeEngineSwitch.test.ts`、`tests/audit/auditBugfixRegressions.test.ts`、`tests/ui/extentPickerOverlayLifecycle.test.ts`
- **生产构建**：`cd frontend && npm run build` → 通过（9.87s，5157 modules）
- **包体积门禁（只读 `python Scripts/CheckBundleBudget.py`，未执行 `--update`）**：
  - `entry_closure_gzip_kb`：`84.43 kB` vs 基线 `83.96 kB`（`+0.47 kB`，**OK**）
  - `landing_view_closure_gzip_kb`：`113.12 kB` vs 基线 `113.18 kB`（`-0.06 kB`，**TIGHTEN**）
  - `entry_js_gzip_kb`：`83.80 kB` vs 基线 `83.33 kB`（`+0.47 kB`，告警指标不阻断）
  - `home_view_closure_gzip_kb`：`582.43 kB` vs 基线 `577.31 kB`（`+5.12 kB`，Phase 3 `P3.2` 目标压回）
  - `cesium_container_closure_gzip_kb`：`846.53 kB` vs 基线 `833.84 kB`（`+12.69 kB`，Phase 3 `P3.3` 目标压回）
- **仓库门禁（全部 PASS）**：
  - `CheckStructureTree.py --quiet`：前端 1092/1092、后端 207/207、TODO 索引 47/47（0 漏登 / 0 幽灵）
  - `CheckDocumentation.py --quiet`：通过
  - `CheckConfigRegistry.py -q`：通过
  - `CheckDomainDeps.py frontend/src`：`common->ol: 0`、`common->cesium: 0`、`cesium->ol: 0`、`ol->cesium: 0`（`TOTAL: 0`）
  - `CheckVueParadigm.py frontend/src`：92/92 全部通过
  - `CheckUiConventions.py`：0 z-index 魔数 / 0 原生 `<select>` / 12 内联 SVG / 169 硬编码色值（均与基线持平）
  - `CheckVersionConsistency.py`：OK `V3.7.62`
  - `CheckArchGuardrails.py --quiet`：`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`（已将 `CesiumContainer.ts` 收敛至 684 行、`useCesiumDataImport.ts` 700 行、`useCesiumDrawMeasure.ts` 691 行）
- **锁定红线复核**：`debugShowFramesPerSecond = true` 原样保留（`coldBootOptimization.test.ts` 断言通过）；`useTileHDRendering.ts`、`min-enhanced.js`、`vite.config.ts`、`public/demo/*` 均未触碰；未执行 `git push` 与 `--update`。

### Needs Real-Device / Manual Verification
- [ ] 3D 静置 60s（无云/风/流体/漫游/动态 CZML）：GPU 占用下降、风扇平稳、**FPS 面板常开可见**
- [ ] 开启云/风/流体/第一人称漫游/人物漫游/绘制测量/罗盘旋转/CZML 动画时无画面冻结
- [ ] 隐藏坐标 HUD 时移动鼠标流畅；开启 HUD 后坐标与 3D Tileset 高程读数实时刷新
- [ ] 2D↔3D 连续往返 5 次无双跳、无黑帧、loading 遮罩过渡无闪烁
- [ ] Retina / 3× 移动屏 DPR 1.5× 封顶清晰度与帧率平衡

## 五、过程中发现并修复的问题

1. `useCesiumBootstrap.ts` 迁移 `updateGroundAtmosphereFade` 到 `createCameraRefreshScheduler` 时初版误调 `.flush()`（实际 API 为 `.refresh()`），由 `coldBootOptimization.test.ts` 捕获并立即修正。
2. `tests/ui/extentPickerOverlayLifecycle.test.ts` 断言了旧版 `MOUSE_MOVE` 必调 `scene.pick()`，已同步更新为 `P2.1` 语义（不调 `scene.pick`/`scene.pickPosition`，直接 CPU `globe.pick` 穿透叠加层）。
3. `CheckArchGuardrails.py` 检出 3 个 TS 文件超过 700 行：将动态数据源租约追踪迁入 `dataSourceLifecycle.ts`、将目标视角落位迁入 `useCesiumUrlTracking.ts` 并合并 `CesiumContainer.ts` 工作集注册助手、精简 `useCesiumDrawMeasure.ts` 辅助函数，全部回归至 ≤700 行（`TS>700=23/23`）。
