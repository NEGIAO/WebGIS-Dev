# Phase 1：首屏加载瀑布消除、请求去重与感知 UX

> 状态：✅ 已完成
> 所属总纲：[`../2026-12-29-performance-ux-optimization-master-plan.md`](../2026-12-29-performance-ux-optimization-master-plan.md)
> 推荐模型：`Orchestrator (Neon)` 或 `Gemini 4 Neon (High)`
> 预期收益：`/#/home` 首屏可交互提前 **3.5–5.0 秒**；砍掉 **5–6 个**重复或无用请求；落地页 `/` 不再下载 `client-*.js`（69.78 KB / 25.74 KB gz `axios`）

---

## 本阶段锁定红线

- **OL 主图高清渲染**：`frontend/src/domains/ol/layer/composables/useTileHDRendering.ts` 默认值必须保持 **`true`**；仅允许对缩略 `OverviewMap` 单独禁用 `alwaysPickFinerZoom` 超采或延后挂载。
- **51.la 统计**：本阶段不修改 `frontend/public/min-enhanced.js`（保持 `screenRecord: true`、`sendSpaPv: true`、`hashMode: true`）。
- **既有契约保护**：不得破坏 `frontend/tests/audit/auditBugfixRegressions.test.ts` 与 `frontend/tests/basemap/firstScreenTokenRecovery.test.ts` 中「单次 `loadRuntimeMapTokens()` 失败后不锁死、下次调用重试」的契约，也不得破坏 `ui` 压缩 URL 参数三阶段恢复。
- **结构树同步**：如新增 `sharedGeolocation.ts` 等文件，必须同步登记 `Docs/Guide/frontend-structure.md`。

---

## 子任务清单

### - [x] `P1.1` 移除 3 秒硬等遮罩并修复底图错误 15 秒挂起

- **涉及文件**：
  - `frontend/src/router/index.ts`（L38、L223、L233）
  - `frontend/src/domains/common/app/stores/useAppStore.ts`（L266-L272）
  - `frontend/src/domains/ol/startup/useStartupTaskScheduler.ts`（L104-L350）
  - `frontend/src/domains/ol/composables/useMapBootstrap.ts`（L806-L816）
- **根因**：
  - `router/index.ts:38` 定义 `MAP_ENGINE_LOADING_HIDE_DELAY_MS = 3000`：`map-core-ready` 已确认首屏瓦片就绪后，全屏 `GlobalLoading` 仍强制睡眠 3 秒。
  - `useStartupTaskScheduler.ts` 中 `waitForCriticalTileReady()` 只监听 `tileloadend` + `rendercomplete`，完全忽略 `tileloaderror`；当默认底图瓦片因弱网/token 失效/海外环境报错时，启动门禁硬卡满 **15,000 ms**。
- **具体实施步骤**：
  1. 在 `useStartupTaskScheduler.ts` 中对关键底图 source 同时跟踪 `tileloadstart` / `tileloadend` / `tileloaderror` 计数（`inFlight`、`loaded`、`failed`）。
  2. 放行条件改为：
     - 正常路径：至少有 1 张瓦片 `tileloadend` 后触发一次短 settle 窗口（例如 `inFlight === 0` 或再等 250ms 即可）+ `rendercomplete` + 2× `requestAnimationFrame` 即 resolve；
     - 错误快收口：若全部在途瓦片终结为 `tileloaderror`（`loaded === 0 && failed > 0 && inFlight === 0`）或达到 `1500ms–2000ms` 错误软上限，立即 resolve 并留给后台 token 恢复机制自愈，不再硬等 15s；
     - 兜底硬上限保留但收紧（例如 token 已就绪时 `6000ms`，缺 token 时沿用已有 `3000ms`）。
  3. 将 `router/index.ts` 中 `MAP_ENGINE_LOADING_HIDE_DELAY_MS` 从 `3000` 下调至 `250`–`350` ms（或由 `useAppStore.hideLoading()` 平滑淡出过渡，避免硬等 3 秒闪烁）。
  4. 核对 `useAppStore.ts` 的 `hideLoading` 定时器在 `showLoading` 再次触发时正确 `clearTimeout`，防止新 loading 被旧延迟关闭。
- **回归测试**：
  - 为 `useStartupTaskScheduler` 新增或扩展单测，覆盖：① 正常 `tileloadend` 快放行；② 全 `tileloaderror` 在错误窗口快速收口不挂 15s；③ 组件卸载清理事件监听器与定时器。
  - 为 `useAppStore` / 遮罩延迟清理补断言（`show → hide(延迟) → show` 不误关新遮罩）。
- **验收标准**：
  - `grep -n "MAP_ENGINE_LOADING_HIDE_DELAY_MS" frontend/src/router/index.ts` 不再为 `3000`。
  - 全 `tileloaderror` 场景下 `waitForCriticalTileReady` 在 ≤2s 内 resolve。

---

### - [x] `P1.2` 路由守卫并行预取 `HomeView` 与 `runtimeMapTokens` + `sessionStorage` SWR 缓存

- **涉及文件**：
  - `frontend/src/router/index.ts`（L33、L154-L235）
  - `frontend/src/router/lazyHomeViewLoader.ts`
  - `frontend/src/domains/common/services/runtimeMapTokens.ts`
  - 检查登出/401 清理点：`frontend/src/domains/common/user/services/auth.ts` 或调用 `clearRuntimeMapTokensCache()` 的位置
- **根因**：
  - Vue Router 5.4.0 中 `beforeGuards`（`authNavigationGuard`）在懒加载组件 `import()` **之前**执行，因此 `await authStore.ensureValidSession()`（`GET /api/auth/me`）或 `injectGuestTokenForShareMode()`（`POST /api/auth/guest/session`）完全阻塞了 `HomeView`（1.89 MB raw / 579 KB gz）及 CSS 的下载，且两跳 `lazyHomeViewLoader.js → HomeView.vue` 加剧串行延迟。
  - `runtimeMapTokens.ts` 无持久化会话缓存，刷新 `/#/home` 或同标签再次进入都要重新等一次后端 RTT。
- **具体实施步骤**：
  1. 在 `runtimeMapTokens.ts` 增加轻量 `sessionStorage` 缓存（key 例如 `webgis_runtime_map_tokens_v1`，TTL `10 * 60 * 1000` ms，含 `ts` 与 `tokens` 字段）：
     - 读写用 `try/catch` 兜底（无痕/禁存储静默降级）；
     - 暴露 `hydrateRuntimeMapTokensFromSession()`（仅内存尚未加载且 sessionStorage 未过期时同步填充初始值，标记 `fromCache` 而非锁定网络刷新，或按 SWR 先供 `initMap()` 立即起图、后台静默拉取最新值并经 `onRuntimeMapTokensUpdated` 热更新变更池）；
     - `clearRuntimeMapTokensCache()` 同步清除 `sessionStorage` 键，确保登出/切号/401 不串号；
     - **严禁**破坏 `loadRuntimeMapTokens()` 单次失败不锁死、下一次调用重发请求的既有契约。
  2. 在 `router/index.ts` 的 `authNavigationGuard` 中，一旦判定目标为 `/home`（`isHomeRoute`）：
     - 立即 fire-and-forget 启动 `void import('./lazyHomeViewLoader').then((m) => m.loadHomeView()).catch(() => undefined)`（与 `ensureValidSession()` 并行下载 chunk；注意捕获异常避免 unhandledrejection，且不改变 `lazyHomeViewLoader` 自身重试逻辑）；
     - 若本地已存在 Bearer token（`Boolean(getAuthToken())`），并行启动 `void loadRuntimeMapTokens({ silent: true }).catch(() => undefined)`；无 token（需先签发游客）时不要抢跑发无凭证请求，等签发后再拉。
  3. 确认 `loadHomeView()` 有模块级 Promise 复用，避免守卫预取与路由真正 resolve 触发两次加载。
- **回归测试**：
  - 扩展 `frontend/tests/basemap/firstScreenTokenRecovery.test.ts`：覆盖 sessionStorage SWR 读取、过期忽略、`clearRuntimeMapTokensCache()` 清理、以及既有单次失败重试契约。
  - 验证路由守卫单测：进 `/home` 时不会因未登录抢发无 token 的 `/map-tokens`，失败时无未捕获 Promise 拒绝。
- **验收标准**：
  - 已有 token 刷新 `/#/home` 时，Network 中 `HomeView-*.js`、`map-tokens` 与 `/api/auth/me` 并发发出，而非串行瀑布。
  - 登出后 `sessionStorage` 中不再残留缓存 token。

---

### - [x] `P1.3` 解除 `initMap()` 对 `apiGetRuntimeDefaults()` 的无效阻塞、延迟缩略图与 `CompassManager`

- **涉及文件**：
  - `frontend/src/domains/ol/composables/useMapBootstrap.ts`（L449-L510、L570、L741-L796）
  - `frontend/src/domains/ol/basemap/composables/basemapLayerFactory.ts`（L402-L409）
  - `frontend/src/domains/common/basemap/definitions/basemapPresets.ts`（只读核对默认预设底层依赖）
- **根因**：
  - `useMapBootstrap.ts:741-745` 无论 URL 是否带 `?l=`/`?layer=`/`?layerId=`、无论 `readCachedPreferredBasemap()` 是否命中，都强制 `await Promise.all([hydrateRuntimeMapTokens(), apiGetRuntimeDefaults()])` 才调用 `initMap()`；而 L773-L791 在已有 URL/缓存偏好时直接丢弃了 `defaultsRes`。
  - 默认预设 `custom_China_Blender_preset_2` 底层 `custom_China_Blender` 与注记 `label_tianditu` 依赖 token；若内存/sessionStorage 已有 token 或底层不依赖 token，可直接 `initMap()` 并由 `onRuntimeMapTokensUpdated` 热更新。
  - `OverviewMap` 以 `collapsed: false` 启动，首屏就拉取第 3 路并发天地图瓦片且继承主图 `alwaysPickFinerZoom`（4× 瓦片）。
  - `initMap()` 内 L570 急切执行 `import('@common/compass/services/CompassManager')`，即使 `compassStore.enabled === false`。
- **具体实施步骤**：
  1. 在 `useMapBootstrap.ts:741-796` 先判定 `hasExplicitLayerParam` 与 `cachedPreferred = readCachedPreferredBasemap()`：
     - 若二者任一有效：**完全跳过**阻塞式 `apiGetRuntimeDefaults()`；
     - 仅当二者皆无时才拉取 `apiGetRuntimeDefaults()`（并给短等待预算或兜底默认预设，后台拿到不同服务端默认值且用户尚未手动切底图时再应用）。
  2. 当 `hasLoadedRuntimeTokens()` 或 `hydrateRuntimeMapTokensFromSession()` 已命中缓存，或者目标底图栈底层图层不依赖运行时 token 时，**立即进入 `initMap()`**，后台静默刷新 token 后交由现有 `onRuntimeMapTokensUpdated` → `applyRuntimeMapTokens(tokens, { rebuildActiveLayers: true })` 无缝热更新。
  3. **OverviewMap 瘦身与避让**（不动主图 `tileHDRendering = true`！）：
     - 给 `buildRasterBasemapSource` / `createLayerSource` 增加可选参数（例如 `{ disableHDOversampling?: boolean }`），仅在 `OverviewMap` 缩略图实例化时传 `true`；主图仍严格保持 `tileHDRendering` 默认 `true`。
     - 将 `OverviewMap` 初始设为 `collapsed: true`（移动端必折叠）或在 `map-core-ready` 之后再挂入 `overviewImagerySource` URL，避免首屏抢占主图瓦片并发连接槽位；确保 `overviewRuntimeTokenSync` 回归测试全绿。
  4. 将 `useMapBootstrap.ts:570` 的 `CompassManager` 动态导入改为仅在 `compassStore.enabled === true` 时触发（或通过 `watch(() => compassStore.enabled, ...)` 按需加载，注意卸载清理）。
- **回归测试**：
  - 扩展 `tests/basemap/overviewRuntimeTokenSync.test.ts` 与 `tests/basemap/firstScreenTokenRecovery.test.ts`：验证主图 `tileHDRendering` 默认仍为 `true`、`OverviewMap` 不抢跑/不超采、URL/缓存偏好命中时不阻塞等待 `defaults`。
- **验收标准**：
  - URL 带 `?l=` 或有本地底图偏好时，`/home` 启动不再阻塞等待 `GET /api/runtime-config/defaults`。
  - 默认未启用罗盘时，启动期间不加载 `CompassManager` chunk。

---

### - [x] `P1.4` 消灭启动期重复 `auth/me`、重复 `ip-locate` 与双路并发 GPS

- **涉及文件**：
  - `frontend/src/domains/common/user/components/FloatingAccountPanel.ts`（L464-L465、L578-L580）
  - `frontend/src/domains/common/map-view/services/autoLocationMark.ts`（L64-L103）
  - 新增 `frontend/src/domains/common/map-view/services/sharedGeolocation.ts`（同步登记 `Docs/Guide/frontend-structure.md`）
  - `frontend/src/app/composables/useHomeVisitLogger.ts`（L47）
  - `frontend/src/domains/common/map-view/useUserLocation.ts`（L297）
- **根因**：
  - 路由守卫刚完成 `authStore.ensureValidSession()`（`/api/auth/me`），`FloatingAccountPanel.onMounted()` 即使面板处于关闭态也无条件再次调用 `syncCurrentUser()` → `apiAuthMe()`。
  - `main.ts`（`markIpLocationFromBackend`）和 `useUserLocation.ts`（`zoomToUser`）同时调 `fetchIpLocationCandidate('')`，而该函数没有 in-flight 去重或短期缓存，导致发 2 次 `GET /api/location/ip-locate`。
  - `handleMapCoreReady()` → `executeVisitLogAsync()`（`timeout: 3500`）与 `runDeferredStartupTasks()` → `zoomToUser()`（`timeout: 5000`）几乎同时调用 `navigator.geolocation.getCurrentPosition()`，产生 2 路竞争的高精度 GPS 请求。
- **具体实施步骤**：
  1. `FloatingAccountPanel.ts`：`onMounted()` 中优先用 `authStore.user || getAuthUser()` 初始化展示态；仅当 `props.open`（或用户打开面板）**或** `authStore.user` 缺失时才发 `apiAuthMe()`。注意保留「用户主动打开账号面板时刷新最新额度/邮箱绑定态」的行为。
  2. `autoLocationMark.ts`：在 `fetchIpLocationCandidate(ip, preferFreeService)` 内增加 `Map<string, Promise<...>>` 在途去重和短期成功结果缓存（例如 TTL `60s`，key = `${ip || ''}|${preferFreeService ? '1' : '0'}`；失败不缓存，避免锁死重试；暴露测试用清理函数或仅缓存成功项）。
  3. 新建 `domains/common/map-view/services/sharedGeolocation.ts`：封装 `requestSharedBrowserPosition(options)`，在相同精度等级且处于短窗口（如进行中或 `maximumAge: 15000`）内复用同一个 `Promise<GeolocationPosition>`（失败不缓存，释放 in-flight 引用）；`useHomeVisitLogger.ts` 与 `useUserLocation.ts` 改为调用此共享函数（各自仍可独立处理自身超时兜底，不互相吞掉错误）。
  4. 同步登记 `sharedGeolocation.ts` 到 `Docs/Guide/frontend-structure.md`。
- **回归测试**：
  - 新建或补充单测：`fetchIpLocationCandidate` 并发 2 次只发 1 次底层请求、失败后下次重发；`sharedGeolocation` 并发 2 次只调 1 次 `navigator.geolocation.getCurrentPosition`；`FloatingAccountPanel` 关闭态挂载且 `authStore.user` 存在时不触发重复 `apiAuthMe`。
- **验收标准**：
  - `/#/home` 单次冷加载中 `/api/auth/me`、`/api/location/ip-locate`、`getCurrentPosition` 各最多 1 次。

---

### - [x] `P1.5` 停止在折叠态强行挂载 `SidePanel`（消除双新闻请求与 10s `TOCPanel` 预加载）

- **涉及文件**：
  - `frontend/src/app/composables/useHomeLayerAndMapRouting.ts`（L424）
  - `frontend/src/app/composables/useLazyModules.ts`（L82-L93）
  - `frontend/src/app/composables/useHomePanels.ts`（L46 附近核对折叠/URL 恢复逻辑）
  - `frontend/src/domains/common/shell/SidePanel.ts`（L363-L388、L515-L550）
- **根因**：
  - `handleMapCoreReady()` 无条件设置 `shouldLoadSidePanel.value = true`，而 `isSidePanelCollapsed` 默认 `true`。
  - 一旦挂载，`SidePanel.onMounted()` 立即并发请求 `https://news.orz.ai/...` 与 `https://vpn.negiao.cn/proxy/news.orz.ai/...` 并启动 10 分钟定时轮询，且 10s 后自动 `preloadToolboxPanel()` 下载 `TOCPanel`（178.82 KB JS + 86.13 KB CSS）。
- **具体实施步骤**：
  1. 在 `useHomeLayerAndMapRouting.ts:424` 的 `handleMapCoreReady()` 中：
     - 如果当前 `isSidePanelCollapsed.value === false`（例如 URL `ui` 参数要求展开侧栏），照常设置 `shouldLoadSidePanel.value = true`；
     - 如果当前处于折叠态，仅在 `requestIdleCallback`（降级 `setTimeout(..., 1500)`）里调用现有的 `loadSidePanelModule()` 预取 JS chunk，**不挂载组件**。
  2. 在 `useHomePanels.ts`（或监听 `!isSidePanelCollapsed`）中，确保用户第一次点击展开侧栏或 URL 恢复打开侧栏内部面板时，立即置 `shouldLoadSidePanel.value = true` 并等待挂载后响应指令（如切到指定 tab）。
  3. 在 `SidePanel.ts` 中加防御：仅在非折叠可见态才启动新闻请求与 10min 定时器及 10s `TOCPanel` 预加载（或在首次真正展开时触发一次）。
  4. **重点核对**：确认 `useHomePanelUrlSync.ts` 与 `2026-12-18-ui-panel-url-state-plan.md` 中 URL 携带 `SidePanel` 子面板打开状态时，仍能正确挂载并恢复对应 tab/panel。
- **回归测试**：
  - 核对并运行 `tests/ui/` 中与 `SidePanel`、`panelUrlSync` 相关的所有测试；补测折叠态进图不发起新闻请求、展开后正常挂载拉取。
- **验收标准**：
  - 默认折叠态进入 `/#/home` 静置 15 秒：无 `news.orz.ai` 请求、无 `vpn.negiao.cn/proxy/news.orz.ai` 请求、无 `TOCPanel-*.js` 下载。
  - 点击展开侧栏或带 `ui` 参数分享链接进入时，`SidePanel` 功能完全正常。

---

### - [x] `P1.6` 延后非关键后台请求并让落地页 `/` 脱离 `axios`（`client-*.js`）

- **涉及文件**：
  - `frontend/src/main.ts`（L87-L88、L112-L124）
  - `frontend/src/domains/common/app/useAppVersionCheck.ts`（L16、L96）
  - `frontend/src/domains/common/shell/PersistentAnnouncementBar.ts`（L74-L81）
  - `frontend/src/app/composables/useHomeLayerAndMapRouting.ts`（L455）
- **根因**：
  - `main.ts:112-124` 在 `router.isReady()` 后立即 microtask 动态引入 `useAppVersionCheck`，而后者导入 `apiGetPublicConfig` → `backend/client.ts`（69.78 KB / 25.74 KB gz `axios`），导致 `/` 落地页首屏期间抢带宽下载 `axios` 并请求 `/api/config/public`。
  - `main.ts:87-88` 在 `/` 上也立即执行 `userPreferencesStore.bootstrap()`，已登录用户回访落地页时会额外触发 `authEndpoints` + `client.ts` + `GET /api/auth/preferences`。
  - `/#/home` 挂载期立即请求 `/api/announcements/current`（20s 轮询）并立即启动 `useRealtimeStats`（`ticket` + `EventSource` + `presence/ping`），与关键底图瓦片争抢连接。
- **具体实施步骤**：
  1. 修改 `useAppVersionCheck.ts`：用原生 `fetch` + `publicRuntime.ts` 的 API URL 拼装 helper（**禁止硬编码域名**）替代 `apiGetPublicConfig`（保留超时 `AbortController`、JSON 结构兼容与原有比较/缓存逻辑），彻底切断对 `@/api/backend/client.ts` 的依赖。
  2. 修改 `main.ts:112-124`：将 `checkAppVersionStale()` 延后到 `requestIdleCallback`（timeout `4000`，降级 `setTimeout(..., 2500)`）。
  3. 对 `userPreferencesStore.bootstrap()`：本地 `localStorage` 偏好仍同步读取以免闪主题/语言；仅将**远端** `GET /api/auth/preferences` 同步延后至非 `/` 路由或空闲回调（`requestIdleCallback`）。
  4. `PersistentAnnouncementBar.ts` 与 `useHomeLayerAndMapRouting.ts:455`（`sseReconnect`）：支持延后至 `map-core-ready` 事件触发后再启动（附带例如 `3000ms` 兜底定时器防止底图极慢时公告/统计永不启动），且组件卸载时清理定时器。
- **回归测试**：
  - 检查 `useAppVersionCheck` 既有单测并补原生 `fetch` 与异常降级断言；跑 `useHomeLayerAndMapRouting` / `realtimeStats` / `announcement` 相关测试。
- **验收标准**：
  - 构建产物 `frontend/dist/assets/useAppVersionCheck-*.js` 不再静态依赖 `client-*.js`。
  - `/` 落地页首屏网络面板在 idle 前不再出现 `client-*.js` 或 `/api/config/public`（若游客/未登录）。

---

## 本阶段验证命令（Windows PowerShell 5.1）

```powershell
# 1. 前端类型、Lint、单测
cd frontend
npm run typecheck; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npx eslint src --max-warnings=0; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npx vitest run; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm run build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
cd ..

# 2. 只读包体积与仓库一致性门禁（禁止加 --update）
python Scripts/CheckBundleBudget.py; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckStructureTree.py --quiet; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckDocumentation.py --quiet; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckConfigRegistry.py -q; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckDomainDeps.py frontend/src; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckVueParadigm.py frontend/src; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckUiConventions.py; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckVersionConsistency.py; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckArchGuardrails.py --quiet; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

## 需人工 / 真机复核项（完成后回填至日志 `Needs Real-Device / Manual Verification`）

- [ ] 弱网/限速 3G 下冷进 `/#/home`：遮罩在首屏瓦片出来后平滑消退（无 3s 硬等、底图全失败时 ≤2s 不卡死 15s）
- [ ] 已登录用户刷新 `/#/home`：无重复 `auth/me`、无重复 `ip-locate`、无双路 GPS 授权弹窗
- [ ] 默认折叠态进图：无新闻请求与 `TOCPanel` 下载；点击展开与 URL `ui` 参数直达侧栏均正常
- [ ] 主图 OL 缩放保持高清（`tileHDRendering=true` 未被误改），`OverviewMap` 展开后仍可随 token 刷新
