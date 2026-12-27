# 2026-12-27 全站音乐 Dock 状态失步与移动端地图 HUD 遮挡修复日志

## 背景与问题现象

1. **离开落地页后 Dock UI 状态冻结**：用户从 Landing 进入 `/register` 或 `/home` 后，音频本身可以正常播放和响应控制，但 Dock 的播放/暂停图标、曲名、时间进度、音色标签、进度环等 UI 状态冻结在离开 Landing 前的快照上（例如截图显示停留在 `Are You Lost (节选) 00:18 / 00:51`）。
2. **移动端地图右下角控件冲突**：在触屏（`@media (pointer: coarse)`）2D/3D 地图视图中，折叠后的悬浮唱片球与右下角竖列控件胶囊（显隐/缩放级别/主页按钮）重叠，直接盖住绿色主页按钮。

## 根因分析

1. **`useGlobalMusicEngine.ts` 缺少独立 `effectScope(true)`**：
   - `getGlobalMusicEngine()` → `createEngine()` 首次是在 `LandingHeroSection.vue` 的 `setup()` 同步上下文中调用（经由 `useHeroStatSequencer({ persistGlobal: true })`）。
   - `createEngine()` 内部的 `computed`（`isAudioActive`、`progressTickMarkers`、`formattedCurrentTime`、`formattedTotalTime`）和 `watch`（`syncBridgeSnapshot`、`isScrubbing` 自动重置）未包在 `effectScope(true)` 中，因此被 Vue 3 绑定到 `LandingHeroSection` 组件的 `EffectScope`。
   - 一旦离开 `LandingView`，`LandingHeroSection` 卸载会销毁这些 `computed` 与 `watch`；运行时音频线程与操作回调仍在执行，但 `globalMusicState` 再也收不到任何状态更新。
   - 同时 `ensureGlobalRuntime()` 中 `instance.mount(...)` 内部创建的 `stopViewWatch` 以及 `attachGlobalHeroTarget()` 中的目标监听也应显式挂在引擎独立 `scope` 下，避免随任意组件生命周期意外失效。
2. **`useMusicDockController.ts` 全局模式读取未显式隔离**：
   - 当前采用 `props.X ?? globalMusicState.X` 读取状态。改为严格基于 `isGlobalMode.value`（`props.trackId === undefined`）分支读取 `globalMusicState` 或受控 props，避免 Vue `Boolean` prop 默认值/隐式转换干扰全局模式状态同步。
3. **`GlobalMusicDock.vue` 移动端定位与媒体查询顺序问题**：
   - `MapControlsBar.vue` 与 `CesiumContainer.vue` 在 `@media (pointer: coarse)` 下将右下角控件变为竖列胶囊：`right: 10px; bottom: 30px; transform: scale(0.8); transform-origin: right bottom`（视觉范围约 `right: 10px..55px`、`bottom: 30px..165px`）。
   - `GlobalMusicDock.vue` 的 `@media (max-width: 640px)` 中 `.music-dock:not(.music-dock--topbar)` 特异性高于 `.music-dock--map-float`，把折叠态 `.music-dock--map-float.is-collapsed` 重置回 `bottom: 10px`，直接盖住绿色主页按钮；即使未折叠时的 `bottom: 76px` 仍会撞上竖列胶囊中部。
   - `@media (max-width: 640px)` 写在 `@media (pointer: coarse)` 之后，还将 `.music-dock__timbre-opt` 的 `min-height: 40px` 覆盖成 `36px`。

## 修复方案

1. `frontend/src/domains/common/music/composables/useGlobalMusicEngine.ts`：
   - 引入 `effectScope` / `EffectScope`，为 `EngineSingleton` 增加 `scope` 字段。
   - 在 `createEngine()` 中创建 `effectScope(true)`，将所有 singleton `computed` 与 `watch` 放入 `scope.run(...)`。
   - 在 `ensureGlobalRuntime()` 中使用 `engine.scope.run(() => instance.mount(...))`；在 `attachGlobalHeroTarget()` 中使用 `engine.scope.run(...)` 建立目标监听（`detachGlobalHeroTarget()` 仍显式清理）。
   - 在 `resetGlobalMusicEngineForTest()` 中释放运行时与 watch 后调用 `engine.scope.stop()`。
2. `frontend/src/domains/common/music/composables/useMusicDockController.ts`：
   - 将 `isPlaying`、`isLoading`、`trackId`、`trackTitle`、`timbreMode`、`progress`、`formattedCurrentTime`、`formattedTotalTime`、`currentSectionLabel`、`launchOrigin` 全部改为显式 `isGlobalMode.value ? ... : ...` 分支。
3. `frontend/src/domains/common/music/components/GlobalMusicDock.vue`：
   - 非触屏窄屏桌面 `.music-dock--map-float` 抬高至 `right: max(12px, ...); bottom: max(92px, calc(env(safe-area-inset-bottom, 0px) + 92px))`，避开 OL（`8..54px`）与 Cesium（`35..81px`）横向坐标条。
   - 在 `@media (max-width: 640px)` 中仅对 `.music-dock--landing-float` 设置 `bottom: max(10px, env(safe-area-inset-bottom, 0px))`，不再覆盖 `.music-dock--map-float`，移除旧的 `.music-dock--map-float:not(.is-collapsed)` `76px` 规则。
   - 将 `@media (pointer: coarse)` 移到 `@media (max-width: 640px)` 之后，保留 `>= 40px` 触控热区，并设置 `.music-dock.music-dock--map-float` 锚定在竖列胶囊正上方：`right: max(10px, env(safe-area-inset-right, 0px)); bottom: max(180px, calc(env(safe-area-inset-bottom, 0px) + 178px))`。
4. `frontend/tests/ui/landingStatItems.test.ts`：
   - 新增真实组件卸载回归测试：挂载调用 `useHeroStatSequencer({ persistGlobal: true })` 的 `HeroStub`，开启播放并等待运行时挂载后卸载 `HeroStub`，再以**无 props**方式挂载真实 `GlobalMusicDock`，验证播放/暂停、切歌、音色切换、时间与进度环更新、关闭全部双向同步。
   - 新增 `GlobalMusicDock.vue` 样式顺序与移动端避让断言。

## 验收结果

### Automated Verified
- `cd frontend; npm run typecheck` → 通过（0 error）
- `cd frontend; npx eslint src --max-warnings=0` → 通过（0 warning / 0 error）
- `cd frontend; npx vitest run tests/ui/landingStatItems.test.ts` → `1 passed (1)`, `17 passed (17)`（含真实组件卸载后无 props `GlobalMusicDock` 状态同步回归测试与移动端 CSS 顺序/避让断言）
- `cd frontend; npx vitest run` → `Test Files 197 passed (197)`, `Tests 1350 passed (1350)`
- `cd frontend; npm run build` → 通过（`built in 14.62s`）
- 8 项仓库静态门禁全部通过（exit 0，未修改 `Scripts/bundle-budget-baseline.json`）：
  - `CheckStructureTree.py --quiet` → 文档 1083 / 磁盘 1083（漏登记 0，幽灵 0，同名计数漂移 0）
  - `CheckDocumentation.py --quiet` → 后端 205/205，TODO 索引 46/46
  - `CheckConfigRegistry.py -q` → 通过
  - `CheckDomainDeps.py frontend/src` → `TOTAL: 0`
  - `CheckVueParadigm.py frontend/src` → 92 个范式化组件全部通过
  - `CheckUiConventions.py` → z-index 0 / 原生 select 0 / 内联 svg 12 / 十六进制色值 169（均持平基线）
  - `CheckVersionConsistency.py` → OK `V3.7.59`
  - `CheckArchGuardrails.py --quiet` → `FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`

### Needs Real-Device / Manual Verification
- 桌面端从 Landing 开启琴音后跳转到 `/register` 与 `/home`，验证顶栏 Dock 实时更新播放/暂停、曲名、时间、音色、进度环及切歌/关闭。
- 移动端/触屏真机（2D OpenLayers 与 3D Cesium）验证折叠态琴音球与展开态胶囊位于右下角竖列控件正上方且无遮挡，音色菜单项可轻松点按（`>= 40px`）。
