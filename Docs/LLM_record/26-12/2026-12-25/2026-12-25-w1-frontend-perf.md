# W1 前端性能（包体积门禁、入口按需加载、泄漏与响应式开销）

## W1-A：包体积棘轮门禁 + 入口静态依赖瘦身
- **目标**：建立 `Scripts/CheckBundleBudget.py` 棘轮门禁，并将入口 JS（及闭包）gzip 体积相比基线下降 ≥15%。
- **基线**（Python gzip level 9 实测）：
  - `entry_js_gzip_kb`：`57.68 kB`（`index-*.js`，raw `175.27 kB`）
  - `entry_closure_gzip_kb`：`122.46 kB`（16 chunks，raw `336.19 kB`）
  - `home_view_gzip_kb`：`276.71 kB`（`HomeView-*.js`）
  - `landing_view_gzip_kb`：`13.74 kB`（`LandingView-*.js`）
  - `cesium_container_gzip_kb`：`208.90 kB`（`CesiumContainer-*.js`）
- **决策与方案**：
  1. 选项：A) 仅调整 rollup chunk 分组；B) 切断入口静态引用链 + 建立棘轮门禁。
     选择：B。
     理由与回滚：Vite 8/rolldown 手工分包易把应用代码混入第三方 chunk（已有注释实证），切断真实静态引用才能真正减少首屏下载；异常可按单提交 `git revert`。
  2. 4 刀入口瘦身：`basemapUrlBounds.ts` 替代 `basemapPresets.ts`；`main.ts` 动态导入 `apiAuthMe` 与 `useAppVersionCheck`；`importActivityBridge.ts` 解除 `GlobalLoading` → `pipeline/service.ts` 静态链；`App.vue` 懒挂载 `UiConfirmHost`；`HomeView` 懒挂载 `PresenceVerificationModal`。
- **验收**：`CheckBundleBudget.py` 接入 CI/清单并全绿，入口 JS/闭包 gzip 显著下降 ≥15%，新增 `entryLazyBoundary.test.ts` 与门禁单测通过。
- **改后数据与结果（Automated Verified）**：
  - `entry_js_gzip_kb`：`57.68 kB` → **`23.48 kB`**（`-34.20 kB`, **`-59.3%`**）
  - `entry_closure_gzip_kb`：`122.46 kB`（16 chunks）→ **`84.38 kB`**（13 chunks，`-38.08 kB`, **`-31.1%`**）
  - `home_view_gzip_kb`：`276.71 kB` → **`275.98 kB`**（`-0.73 kB`）
  - `landing_view_gzip_kb`：`13.74 kB` → `13.77 kB`（`+0.03 kB`，hash/导入表重排噪声，已通过 `--update --allow-increase` 重定严格基线）
  - `cesium_container_gzip_kb`：`208.90 kB` → `208.93 kB`（`+0.03 kB`，`importActivityBridge` 导入表噪声，同上）
  - 门禁：`CheckStructureTree` 952/952、`CheckDocumentation` 181/181 + TODO 46/46、`CheckConfigRegistry`、`CheckDomainDeps` 0、`CheckVueParadigm` 89、`CheckUiConventions`、`CheckVersionConsistency`、`CheckBundleBudget`、`Scripts/tests` 14 passed；前端 `typecheck`/`eslint --max-warnings=0`/`vitest` 149 files 1060 passed/`build`/`check:layer-definitions`/`check:basemap-catalog` 全绿。
  - **待真机验证**：首次调用 `confirm()` / 首次触发 `presence_verify` 异步挂载弹窗在弱网移动端的加载观感。

## W1-B：泄漏与响应式开销修复
- **目标**：修复 4 处经证实的监听器/定时器泄漏或冗余响应式代理开销，每处附测试与改前→改后量化数据。
- **问题与方案**：
  1. `mobileControls.ts`：`destroy()` 未解绑触摸/按钮监听器（仅解绑 `lookAreaEl` pointer 事件）；改用统一 `unbindFns` 登记并在 `destroy()` 全量释放。
  2. `useRealtimeStats.ts`：`_bindOfflineBeacon()` 匿名监听未在 `disconnect()` 卸载、`_authResyncTimer` 未跟踪清理、EventSource 退出未解绑监听与回调；改为具名监听、跟踪定时器并在 `disconnect()`/`_disconnect()` 全量释放。
  3. `useLayerStore.ts` + `layerHelpers.ts` + `useHomePanels.ts`：`userLayers`/`overview`/`handlers`/`baseLayers` 深代理 + `features` 未 `markRaw` + 5 次冗余 `.filter()`；改为 `shallowRef` + `markRaw(features)` + 单趟 `layerBuckets` 分桶。
  4. `useCesiumUrlTracking.ts` + `useMarkdownRenderer.ts`：`bindCameraViewSync` 重复绑定前先执行 `cleanupCameraViewSync()` 防重绑泄漏；代码复制按钮用 `WeakMap` 取消重复点击旧定时器并补测试卸载钩子。
- **验收**：`frontend/tests/perf/leakAndReactivityFixes.test.ts` 全绿，附 5000 要素 `syncLayers + layerTree` 改前/改后耗时对比。
- **改后数据与结果（Automated Verified）**：
  - 10×5,000 要素全量遍历 × 5 轮：`218.10 ms` → **`9.65 ms`**（**22.6× 加速, `-95.6%`**）；`userLayers` / `features` 非深代理 (`isReactive === false`)，5 次 `.filter()` 收敛为单趟 `layerBuckets`。
  - `MobileControls.destroy()` 全量移除 `init()` 绑定的 ≥20 个 DOM 监听并复位 `isLookDown` / `lookPointerId`。
  - `useRealtimeStats.disconnect()` 移除 `pagehide` / `beforeunload` / `visibilitychange` / `online` / `pageshow` / `AUTH_CHANGED_EVENT`、清理 `_authResyncTimer` 与 EventSource 监听。
  - `useCesiumUrlTracking.bindCameraViewSync()` 重绑前先注销旧监听；`useMarkdownRenderer` 用 `WeakMap` 取消重复点击旧定时器并补 `resetGlobalCopyListenerForTest()`。
  - `home_view_gzip_kb`：`275.98` → `276.13 kB`（`+0.15 kB`，清理逻辑与分桶代码开销，仍较 W1-A 基线 `276.71 kB` 低 `0.58 kB`；基线已通过 `--update --allow-increase` 重定）。
  - **待真机验证**：移动端漫游摇杆退出后无残留触控拦截；反复 2D↔3D 切换长时运行 GPU/内存曲线。
