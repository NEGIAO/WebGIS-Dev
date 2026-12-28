# 修复登录进入首屏弱网下整个底图无法加载（需刷新恢复）

- **日期**：2026-12-28
- **状态**：已完成（本地自动化验证通过；弱网环境待手动复核）
- **类型**：Bug Fix（首屏运行时 Token 韧性 / 晚到回填与自动重试）

## 1. 背景与根因

- **用户现象**：用户登录进入首屏（`/home`）时，若网络不佳，有小概率出现整个底图（含注记与概览图）完全无法加载，重新刷新页面后恢复。
- **代码链路排查**：
  1. `useMapBootstrap.ts` 在 `onMounted` 中仅执行一次 `hydrateRuntimeMapTokens()`（调用 `loadRuntimeMapTokens()`）。
  2. `loadRuntimeMapTokens()`（`frontend/src/domains/common/services/runtimeMapTokens.ts`）发起单次 `GET /api/runtime-config/map-tokens`，**无重试**；一旦弱网下出现瞬时超时、连接重置或 5xx 错误，`.catch()` 会静默吞掉异常并返回 `EMPTY_RUNTIME_TOKENS`（`hasLoadedRuntimeTokens` 保持 `false`）。
  3. `initMap()` 随即在 `tiandituTk = ''`、`ovitalTdtkey = ''`、`henuArcgisToken = ''` 的空 token 状态下初始化地图：
     - 默认底图预设 `custom_China_Blender_preset_2`（`custom_China_Blender` + `label_tianditu`）的瓦片 URL 退化为 `?token=` / `&tk=`；
     - 概览图 `OverviewMap` URL 同样退化为 `&tk=`；
     - 若管理员或用户偏好默认底图为天地图/奥维系列，结果完全相同——全部底图瓦片请求失败。
  4. **无自愈路径**：
     - `useBasemapLayerBootstrap.ts` 与 `useBasemapSelectionWatcher.ts` 对默认底图预设跳过了超时监控与切换验证；
     - `runtimeMapTokens.ts` 没有订阅通知机制，即便后续其他组件（如 `SidePanel.ts`、`GeorefStudio.ts`、Cesium 启动）再次调用 `loadRuntimeMapTokens()` 并成功拿到 token，`MapContainer` 也不会收到通知；
     - `useRuntimeMapTokenPool.ts` 的 `applyRuntimeMapTokens()` 仅重建 `LAYER_CONFIGS` / `layerListRef` 并更新概览图，**不会重置并重建已挂载到地图上的活跃底图图层 source**；
     - 没有退避重试与 `window 'online'` 恢复监听，导致一旦首次拉取失败，整个会话周期都停留在空 token 态，只有整页刷新才会恢复。

## 2. 受影响模块与方案设计

保持最小改动面，且严格保留既有单元测试契约（`frontend/tests/audit/auditBugfixRegressions.test.ts` 要求单次 `loadRuntimeMapTokens()` 失败后不锁死、下一次调用再请求）：

1. **`frontend/src/api/backend/runtime.ts`**
   - `apiGetRuntimeMapTokens(options?: { silent?: boolean })`：支持可选 `silent` 透传给 axios（仅显式传参时传递第二参数，避免自动重试阶段重复弹出错误 toast）。
2. **`frontend/src/domains/common/services/runtimeMapTokens.ts`**
   - 新增只读状态与错误辅助：`hasLoadedRuntimeMapTokens()`、`getLastRuntimeMapTokensError()`、`isTransientRuntimeMapTokensError(error)`。
   - 新增订阅机制：`onRuntimeMapTokensUpdated(listener)`（返回取消订阅函数）。每次 `loadRuntimeMapTokens()` 成功写入服务端结果后通知全部订阅者（单订阅者异常隔离）。
   - `loadRuntimeMapTokens()` 保持单次请求语义（不破坏既有回归测试）；仅在 `silent: true` 时向 `apiGetRuntimeMapTokens` 透传 `{ silent: true }`。
   - `clearRuntimeMapTokensCache()` 同步清空 `lastLoadError`。
3. **`frontend/src/domains/ol/composables/useRuntimeMapTokenPool.ts`**
   - `applyRuntimeMapTokens(tokens = {}, options?: { rebuildActiveLayers?: boolean })`：
     - 保持默认行为兼容（未传 `rebuildActiveLayers` 或 `mapInstanceRef.value` 为空时与原行为一致）；
     - 当 `rebuildActiveLayers: true`、地图实例已存在且有任意密钥池发生变化时，找出当前活跃预设栈中依赖变化密钥池的图层，执行 `resetLayerSourceForRuntimeToken` 中断旧请求并清空旧 source，随后调用 `switchLayerById` 按新 token 重建并重新挂监控。
   - `hydrateRuntimeMapTokens(options?: { silent?: boolean; rebuildActiveLayers?: boolean })`：支持透传 `silent` 与 `rebuildActiveLayers`。
   - 导出 `applyRuntimeMapTokens` 供 `useMapBootstrap.ts` 订阅晚到 token 时调用。
4. **`frontend/src/domains/ol/composables/useMapBasemapPipeline.ts` / `frontend/src/domains/ol/components/MapContainer.ts`**
   - 透传 `applyRuntimeMapTokens` 给 `useMapBootstrap`。
5. **`frontend/src/domains/ol/composables/useMapBootstrap.ts`**
   - `registerOverviewTokenRefresher` 回调在 `overviewImagerySource.setUrl(...)` 前先调用 `abortTileSourceRequests(overviewImagerySource)`，确保旧的空/失效 token 请求被取消。
   - 订阅 `onRuntimeMapTokensUpdated`：地图组件存活期间只要 token 加载成功（无论是本组件重试还是 `SidePanel` 等其他组件触发），立即调用 `applyRuntimeMapTokens(tokens, { rebuildActiveLayers: true })` 并停止重试监听。
   - `onMounted` 首屏水合策略：
     - 首次调用 `hydrateRuntimeMapTokens({ silent: true })`；
     - 若失败且属于瞬时错误、耗时 `< 5000ms` 且浏览器在线，延迟 `800ms` 快速重试 1 次后再进入 `initMap()`（覆盖登录瞬间的短时网络抖动，不额外等待长超时）；
     - 若 `initMap()` 时仍未成功加载 token，启动有界后台退避重试（`1500ms`、`4000ms`、`10000ms`）并监听 `window 'online'` 事件立即重试；组件卸载或加载成功后清理全部定时器与监听器；
     - 若 `initMap()` 时活跃底图依赖的 token 为空，将 `waitForCriticalTileReady` 等待上限缩短为 `3000ms`（避免 20s + 15s 长时间卡在加载遮罩上，同时留给后台重试恢复窗口）。

## 3. 验收标准

- 首次 `apiGetRuntimeMapTokens()` 瞬时失败、后续恢复时：
  - `runtimeMapTokens` 不锁死，`onRuntimeMapTokensUpdated` 被正确触发且支持注销；
  - `useRuntimeMapTokenPool.applyRuntimeMapTokens(..., { rebuildActiveLayers: true })` 正确中断旧 source、按新 token 重建活跃图层并更新概览图 URL；
  - 非瞬时错误（401/403/取消）不触发重试。
- 既有测试（`henuArcgisToken.test.ts`、`overviewRuntimeTokenSync.test.ts`、`auditBugfixRegressions.test.ts` 等）、`typecheck`、`eslint` 与仓库门禁全部通过。
- **需真机/手动验证**：弱网/限速环境下登录进入 `/home`，确认 `/api/runtime-config/map-tokens` 偶发失败后无需手动刷新即可自动重试并恢复底图、注记与概览图。

## 4. 变更文件清单

- `frontend/src/api/backend/runtime.ts`
- `frontend/src/domains/common/services/runtimeMapTokens.ts`
- `frontend/src/domains/ol/composables/useRuntimeMapTokenPool.ts`
- `frontend/src/domains/ol/composables/useMapBasemapPipeline.ts`
- `frontend/src/domains/ol/composables/useMapBootstrap.ts`
- `frontend/src/domains/ol/components/MapContainer.ts`
- `frontend/tests/basemap/firstScreenTokenRecovery.test.ts`

## 5. 验证结果

### Automated Verified

- `python Scripts/CheckStructureTree.py --quiet` → 通过（漏登记 0 · 幽灵条目 0 · 同名计数漂移 0）
- `python Scripts/CheckDomainDeps.py frontend/src` → 通过（TOTAL: 0）
- `python Scripts/CheckVueParadigm.py frontend/src` → 通过（范式化组件 92 个，全部通过）
- `python Scripts/CheckUiConventions.py` → 通过
- `python Scripts/CheckArchGuardrails.py --quiet` → 通过（FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0）
- `cd frontend && npm run typecheck` → 通过
- `cd frontend && npx eslint src/api/backend/runtime.ts src/domains/common/services/runtimeMapTokens.ts src/domains/ol/composables/useRuntimeMapTokenPool.ts src/domains/ol/composables/useMapBasemapPipeline.ts src/domains/ol/composables/useMapBootstrap.ts src/domains/ol/components/MapContainer.ts tests/basemap/firstScreenTokenRecovery.test.ts --max-warnings=0` → 通过
- `cd frontend && npx vitest run tests/basemap/firstScreenTokenRecovery.test.ts tests/basemap/henuArcgisToken.test.ts tests/basemap/overviewRuntimeTokenSync.test.ts tests/audit/auditBugfixRegressions.test.ts` → 4 files / 17 tests passed

### Needs Real-Device / Manual Verification

- 弱网/限速或登录瞬间断网重连场景下进入 `/home`，确认 `/api/runtime-config/map-tokens` 首次失败后无需刷新即可自动重试并恢复底图、注记与概览图。
