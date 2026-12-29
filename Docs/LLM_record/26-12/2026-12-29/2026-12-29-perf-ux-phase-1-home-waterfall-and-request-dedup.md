# Phase 1：首屏加载瀑布消除、请求去重与感知 UX 维护日志

- **日期**：2026-12-29
- **范围**：`Phase 1`（`P1.1`–`P1.6`），对照 [`Docs/TODO/2026-12-29-performance-ux-optimization-master-plan.md`](../../TODO/2026-12-29-performance-ux-optimization-master-plan.md) 与 [`Docs/TODO/perf-ux-2026-12/phase-1-home-waterfall-and-request-dedup.md`](../../TODO/perf-ux-2026-12/phase-1-home-waterfall-and-request-dedup.md)
- **代码基线**：V3.7.62（HEAD `8748c8c01`）

## 永久锁定红线（严格遵守）

1. **51.la 统计脚本**（`frontend/public/min-enhanced.js`）：本阶段不修改，`screenRecord: true`、`sendSpaPv: true`、`hashMode: true` 保持原样。
2. **OpenLayers 主图高清渲染**（`frontend/src/domains/ol/layer/composables/useTileHDRendering.ts`）：默认值保持 `true` 不改，仅允许对缩略 `OverviewMap` 单独禁用超采与延后挂 URL / 折叠。
3. **Cesium FPS 面板**：`debugShowFramesPerSecond = true` 在生产环境永久常开，不改动。
4. **其他红线**：不删 `frontend/public/demo/*`；不改 `frontend/vite.config.ts` 自动分包；本地严禁运行 `CheckBundleBudget.py --update`；严禁 `git push`；不触碰 HF Space 红线。
5. **入口包体积红线**：当前 `entry_closure_gzip_kb` 为 `84.23 kB`（基线 `83.96 kB`，硬上限 `84.46 kB`），严禁在 `router/index.ts`、`auth.ts`、`sessionCommit.ts`、`main.ts` 中静态导入 `runtimeMapTokens.ts`（会拉入 `axios`）。

## 根因定位与实施规划

### `P1.1` 移除 3 秒硬等遮罩并修复底图错误 15 秒挂起
- **根因**：`router/index.ts` 的 `MAP_ENGINE_LOADING_HIDE_DELAY_MS = 3000` 在首屏瓦片就绪后仍硬等 3s；`useStartupTaskScheduler.ts` 的 `waitForCriticalTileReady()` 未监听 `tileloaderror`，底图异常时卡死 15s；`useAppStore.ts` 的 `forceHideLoading()` 未复位延迟参数且 `hideLoading()` 未守卫已隐藏状态。
- **涉及文件**：`router/index.ts`、`useAppStore.ts`、`useStartupTaskScheduler.ts`、`useMapBootstrap.ts`、新增 `tests/perf/startupLoadingPerf.test.ts`。
- **方案**：`MAP_ENGINE_LOADING_HIDE_DELAY_MS` 调至 `280`；`useAppStore` 清理残留延迟状态并防御 timer 竞态；`waitForCriticalTileReady` 追踪 `tileloadstart`/`tileloadend`/`tileloaderror`，正常路径 250ms settle + `rendercomplete` + 双帧 rAF，全失败立即放行，混合失败软上限 1800ms，硬上限收紧至 6000ms。

### `P1.2` 路由守卫并行预取 `HomeView` 与 `runtimeMapTokens` + `sessionStorage` SWR 缓存
- **根因**：Vue Router `beforeEach` 阻塞 `HomeView` 与 `runtimeMapTokens` 下载；`runtimeMapTokens` 无会话级缓存。
- **涉及文件**：`auth.ts`、`runtimeMapTokens.ts`、`lazyHomeViewLoader.ts`、`router/index.ts`、`tests/basemap/firstScreenTokenRecovery.test.ts`、`tests/url-state/shareModeQueryNav.test.ts`。
- **方案**：`auth.ts` 导出 `RUNTIME_MAP_TOKENS_SESSION_KEY` 并在换号/登出时清理；`runtimeMapTokens.ts` 增加 10 分钟 TTL 的 `sessionStorage` SWR 缓存（不锁死 `hasLoadedRuntimeTokens`，保留单次失败重试契约），并监听 `SESSION_EXPIRED_EVENT` / `AUTH_CHANGED_EVENT`；`lazyHomeViewLoader.ts` 模块级 Promise 复用；`router/index.ts` 在真实导航进入 `/home` 时并行预取 `loadHomeView()` 与动态 `import('runtimeMapTokens')`（无 token 不抢发请求）。

### `P1.3` 解除 `initMap()` 对 `apiGetRuntimeDefaults()` 的无效阻塞、延迟缩略图与 `CompassManager`
- **根因**：URL 或本地偏好命中时仍阻塞等待 `apiGetRuntimeDefaults()`；`OverviewMap` 默认展开且继承 `alwaysPickFinerZoom` 超采；`CompassManager` 在未启用罗盘时仍急切动态加载。
- **涉及文件**：`basemapLayerFactory.ts`、`CompassManager.ts`、`useMapBootstrap.ts`、`tests/basemap/overviewRuntimeTokenSync.test.ts`、`tests/perf/startupLoadingPerf.test.ts`。
- **方案**：`buildRasterBasemapSource` 增加 `{ disableHDOversampling?: boolean }` 仅供 `OverviewMap` 使用；`OverviewMap` 默认折叠且延后至 `map-core-ready` 或首次点击展开时挂 URL；URL/本地偏好命中时跳过 `apiGetRuntimeDefaults()`，否则 250ms 短预算竞速；已有 token 或活跃底图不依赖 token 时直接 `initMap()` 并后台 SWR 刷新；`CompassManager.init({ restoreFromUrl?: boolean })` 支持按需激活时跳过 URL 覆盖关停，仅在启用或 URL 含罗盘参数时加载。

### `P1.4` 消灭启动期重复 `auth/me`、重复 `ip-locate` 与双路并发 GPS
- **根因**：`FloatingAccountPanel` 闭合态挂载仍无条件调 `apiAuthMe()`；`fetchIpLocationCandidate` 无在途去重与成功缓存；访问日志与 `useUserLocation` 并发调用 `navigator.geolocation.getCurrentPosition()`。
- **涉及文件**：`FloatingAccountPanel.ts`、`autoLocationMark.ts`、新增 `sharedGeolocation.ts`、`useHomeVisitLogger.ts`、`useUserLocation.ts`、`Docs/Guide/frontend-structure.md`、新增 `tests/perf/startupRequestDedup.test.ts`。
- **方案**：`FloatingAccountPanel` 仅在打开态或缺失用户信息时拉取 `auth/me`，打开面板时仍刷新；`fetchIpLocationCandidate` 增加 in-flight 去重与 60s 成功结果缓存（失败不缓存）；新增 `sharedGeolocation.ts`（`WeakMap<object, Bucket>` 隔离测试 stub）共享单次并发定位 Promise 并保留各自超时语义。

### `P1.5` 停止在折叠态强行挂载 `SidePanel`（消除双新闻请求与 10s `TOCPanel` 预加载）
- **根因**：`handleMapCoreReady()` 无条件置 `shouldLoadSidePanel = true`，导致折叠态仍拉取双路新闻并 10s 后预加载 `TOCPanel`。
- **涉及文件**：`useHomeLayerAndMapRouting.ts`、`HomeView.ts`、`HomeView.vue`、`useHomePanels.ts`、`SidePanel.ts`、新增 `tests/perf/sidePanelLazyMount.test.ts`。
- **方案**：折叠态就绪后仅空闲预取 `loadSidePanelModule()`，不挂载组件；`HomeView.vue` 在未挂载时渲染纯令牌风格的可点击展开手柄按钮；`useHomePanels.ts` 监听 `!isSidePanelCollapsed` 确保任何展开入口均立即挂载；`SidePanel.ts` 增加可见态防御，仅展开后启动新闻请求、轮询与 `TOCPanel` 预加载。

### `P1.6` 延后非关键后台请求并让落地页 `/` 脱离 `axios`（`client-*.js`）
- **根因**：`useAppVersionCheck.ts` 经 `apiGetPublicConfig` 拉入 `axios`/`client-*.js`；`main.ts` 在 `/` 同步触发远端偏好拉取；公告轮询与 SSE 建连在首屏与关键瓦片抢连接。
- **涉及文件**：`useAppVersionCheck.ts`、`useUserPreferencesStore.ts`、`main.ts`、`PersistentAnnouncementBar.ts`、`useHomeLayerAndMapRouting.ts`、`HomeView.ts`、`HomeView.vue`、`tests/version-check/useAppVersionCheck.test.ts`、新增 `tests/perf/deferredBackgroundRequests.test.ts`。
- **方案**：`useAppVersionCheck.ts` 改用原生 `fetch(backendUrl('/api/config/public'))` + 8s `AbortController`；`userPreferencesStore.bootstrap({ deferRemote: true })` 在 `/` 仅同步读本地缓存，非 `/` 路由空闲后拉远端；`checkAppVersionStale()` 延后到 `requestIdleCallback`；`PersistentAnnouncementBar` 与 `sseReconnect()` 延后到 `map-core-ready` 或 3000ms 兜底触发。

## 验收标准

1. `MAP_ENGINE_LOADING_HIDE_DELAY_MS` 为 `280`；全 `tileloaderror` 下 `waitForCriticalTileReady` 立即 resolve，混合失败 ≤ 1.8s。
2. 已有 Bearer token 进入 `/home` 时并行预取 `HomeView` 与 `runtimeMapTokens`；登出/过期/换号清理 `sessionStorage` 缓存；无 token 不抢发请求。
3. URL 或本地偏好命中时不阻塞等待 `defaults`；主图 `useTileHDRendering.ts` 未改动（默认 `true`）；`OverviewMap` 折叠、延后挂 URL 且禁用超采；未启用罗盘时不加载 `CompassManager`。
4. 冷启动 `/#/home` 中 `auth/me`、`ip-locate`、`getCurrentPosition` 各最多触发 1 次。
5. 折叠态静置 15s 无新闻请求、无 `TOCPanel` 下载；展开及 URL `ui` 参数恢复正常。
6. 构建产物 `useAppVersionCheck-*.js` 不依赖 `client-*.js` 或 `runtime-*.js`；`/` 空闲前不触发 `axios` 偏好请求。
7. 全量 `typecheck`、`eslint --max-warnings=0`、`vitest run`、`npm run build`、只读 `CheckBundleBudget.py` 与全部 `Scripts/Check*.py` 门禁通过（或如实记录 HEAD 既有基线漂移）。

## 验证结果

### Automated Verified
- **Frontend 类型与 Lint**：
  - `npm run typecheck` (`vue-tsc --noEmit`)：退出码 `0`（最终 `src/` 改动后在 `task-288` 实跑通过）
  - `npx eslint src --max-warnings=0`：退出码 `0`（最终 `src/` 改动后在 `task-288` 实跑通过）
- **Frontend 单元测试（Vitest）**：
  - 全量 `npx vitest run`（`task-288`）：203/204 files、1407/1408 tests passed；唯一失败为新增用例 `tests/url-state/shareModeQueryNav.test.ts` 断言了 `toBe(true)` 而 mock `ensureValidSession` 返回 `false`（正确行为是 `{ name: 'register', query: { redirect: '/home' } }`）。
  - 修正该断言后复跑 `npx vitest run tests/url-state/shareModeQueryNav.test.ts`（`task-293`）：`1 passed (1)`，`8 passed (8)`，退出码 `0`。合计 **204/204 test files、1408/1408 tests 全部通过**。
- **Frontend 构建与验收核查**：
  - `npm run build`：退出码 `0`（`11.79s`，5157 modules transformed）
  - `frontend/dist/assets/useAppVersionCheck-kT7Ad90e.js`：仅静态引用 `./index-Bu-I-Psd.js`，**零**引用 `client-*.js` 或 `runtime-*.js`
  - `frontend/src/router/index.ts`：`MAP_ENGINE_LOADING_HIDE_DELAY_MS = 280`
  - 锁定文件核查：`useTileHDRendering.ts`、`min-enhanced.js`、`vite.config.ts` 均未改动（`git diff` 为空）
- **只读包体积门禁（`python Scripts/CheckBundleBudget.py`，未加 `--update`）**：
  | 指标 | 优化前（HEAD `8748c8c01`） | 优化后（Phase 1） | 增量 | 基线 | 结论 |
  |---|---:|---:|---:|---:|---|
  | `entry_closure_gzip_kb` | 84.23 kB | **84.44 kB** | +0.21 kB | 83.96 kB | `OK`（+0.48 ≤ ±0.50） |
  | `entry_js_gzip_kb`（告警） | 83.60 kB | 83.81 kB | +0.21 kB | 83.33 kB | `WARN`（不阻断） |
  | `landing_view_closure_gzip_kb` | 112.90 kB | **113.10 kB** | +0.20 kB | 113.18 kB | `TIGHTEN`（-0.08） |
  | `home_view_closure_gzip_kb` | 579.22 kB | 581.92 kB | +2.70 kB | 577.31 kB | `FAIL`（HEAD 既有基线漂移 +1.91；本轮增幅待 Phase 3 瘦身收口） |
  | `cesium_container_closure_gzip_kb` | 841.37 kB | 844.16 kB | +2.79 kB | 833.84 kB | `FAIL`（HEAD 既有基线漂移 +7.53；本轮增幅待 Phase 3 瘦身收口） |
  > 过程说明：首次构建时 `entry_closure_gzip_kb` 为 `84.52 kB`（超硬上限 `0.06 kB`）；已通过将 `runtimeMapTokens` 预取迁入 `lazyHomeViewLoader.ts::preloadHomeEntry`、合并 `main.ts::runWhenIdle`、去除 `auth.ts` 冗余 `try/catch` 将 `entry_closure_gzip_kb` 压回 `84.44 kB`（`OK`）。
- **仓库一致性门禁**：
  - `python Scripts/CheckStructureTree.py --quiet`：`0`（前端 1092/1092 · 后端 207/207 · TODO 47 · 漏登记 0 · 幽灵条目 0）
  - `python Scripts/CheckDocumentation.py --quiet`：`0`
  - `python Scripts/CheckConfigRegistry.py -q`：`0`
  - `python Scripts/CheckDomainDeps.py frontend/src`：`0`（`TOTAL: 0`）
  - `python Scripts/CheckVueParadigm.py frontend/src`：`0`（92 个组件全部通过）
  - `python Scripts/CheckUiConventions.py`：`0`（z-index=0 · 原生 select=0 · 内联 svg=12 · 硬编码十六进制=169，与基线持平）
  - `python Scripts/CheckVersionConsistency.py`：`0`（V3.7.62）
  - `python Scripts/CheckArchGuardrails.py --quiet`：`0`（FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0）

### Needs Real-Device / Manual Verification
- [ ] 弱网/限速 3G 下冷进 `/#/home`：遮罩在首屏瓦片出来后平滑消退（无 3s 硬等、底图全失败时 ≤2s 不卡死 15s）
- [ ] 已登录用户刷新 `/#/home`：无重复 `auth/me`、无重复 `ip-locate`、无双路 GPS 授权弹窗
- [ ] 默认折叠态进图：无新闻请求与 `TOCPanel` 下载；点击展开与 URL `ui` 参数直达侧栏均正常
- [ ] 主图 OL 缩放保持高清（`tileHDRendering=true` 未被误改），`OverviewMap` 展开后仍可随 token 刷新
- [ ] 落地页 `/` 空闲前 Network 面板无 `client-*.js` 与 `/api/auth/preferences` 请求；非 `/` 路由及空闲期版本检查正常
