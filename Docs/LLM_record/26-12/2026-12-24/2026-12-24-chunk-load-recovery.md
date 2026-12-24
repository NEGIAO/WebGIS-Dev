# 发版后旧分片 404 与动态导入失败整页恢复（V3.7.48）

- 日期：2026-12-24
- 状态：已完成（自动验证通过；CF 缓存规则与真机复现待人工操作）

## 1. 现象与根因

用户截图（生产 `https://webgis.negiao.cn` 控制台）：

- 反复出现 `Failed to load resource: the server responded with a status of 404` → `/assets/key-round-0QPMFJUx.js`；
- `Uncaught (in promise) TypeError: Failed to fetch dynamically imported module: https://webgis.negiao.cn/assets/RegisterView-CL6_0Bws.js`，调用栈落在旧入口 `useViewTransitionNavigation-ChaQUqLy.js`；
- 页面表现为点击「注册 / 登录」无任何反应，控制台持续报错。

### 1.1 实测证据（2026-12-24 23:41–23:42 GMT+8）

1. `GET https://webgis.negiao.cn/` 引用 `assets/index-QCT-HH_R.js`（V3.7.47 CI 构建；提交时间 23:33:41，Pages 发布窗口约 23:38–23:40，与截图 23:40:59 吻合）。
2. 该入口 chunk 引用 `./RegisterView-CL6_0Bws.js`、`./key-round-0QPMFJUx.js`、`./useViewTransitionNavigation-ChaQUqLy.js`；发布完成后三者均已返回 200（`cf-cache-status: HIT`）。
3. 但**缺失资源（404）响应带长缓存头并被 Cloudflare 缓存**：
   - `GET /assets/useViewTransitionNavigation-ChaQUgLy.js`（旧 hash）→ `HTTP 404`、`Cache-Control: max-age=31536000`、`cf-cache-status: HIT`、`Age: 22`，响应体即仓库 `frontend/public/404.html`（1092 字节，与 `dist/404.html` 逐字节一致）；
   - `GET /assets/__nope_test__.js` → 同样 `HTTP 404` + `Cache-Control: max-age=31536000` + `cf-cache-status: HIT`。
4. 生产入口：`negiao.github.io/WebGIS-Dev/` 301 → `webgis.negiao.cn`（仓库自定义域），响应头 `Server: cloudflare`，说明为 GitHub Pages 源站 + Cloudflare 代理；`/assets/*` 的 1 年缓存由 CF 缓存规则/区域设置施加，且对 404 同样生效。
5. `frontend` 构建产物中 Vite 预加载助手（`preload-helper-*.js`）在 modulepreload / CSS 预加载或动态 `import()` 失败时会派发可取消的 `vite:preloadError` 事件，但全仓库无任何监听；路由也未注册 `router.onError` 分片恢复。

### 1.2 根因链

1. **发版替换整站哈希分片**：GitHub Pages 每次发布整体替换产物，旧 hash 分片消失；Pages 边缘传播窗口内（或持有旧 index.html 的标签页）请求新/旧分片会拿到 404。
2. **404 被长缓存**：404 响应带 `Cache-Control: max-age=31536000`，Cloudflare 边缘（`cf-cache-status: HIT`）与浏览器 HTTP 缓存均会把该分片 URL 的 404 钉住；一次失败后即使源站文件已就绪，同一 URL 仍持续 404。
3. **前端零恢复**：
   - `useViewTransitionNavigation` 的 `catch` 对失败导航**再次 `router.push(to)`**，第二次动态导入必然同样 404，且该 Promise 无人捕获 → 控制台 `Uncaught (in promise) TypeError`，点击无反馈；
   - `useRoutePrefetch.warmChunk()` 失败后重置缓存并吞掉错误，用户每次 hover/点击都会重新请求已被 404 污染的分片（截图里 `key-round-*.js` 的 20+ 次 404 即来自 RegisterView 的依赖预加载）；
   - `main.ts` 的 `router.isReady().finally(...)` 在初始导航因分片失败 reject 时也没有 catch，会额外产生未捕获拒绝。

## 2. 修复方案

### 2.1 前端：受保护的整页恢复（仓库内可落地、可单测）

新增 `frontend/src/utils/chunkLoadRecovery.ts`：

- `isChunkLoadError(error)`：识别 Chromium / Firefox / Safari 的动态导入失败文案、`Unable to preload CSS` 与 `ChunkLoadError`。
- `recoverFromChunkLoadError(error, options)`：
  - 非分片错误 / 离线（`navigator.onLine === false`）/ 本页已发起过重载 → `'skipped'`；
  - 用 `sessionStorage['webgis:chunk-recovery-at']` 记录上次自动恢复时间，保护窗口 30s 内再次失败 → `'blocked'`（不重载，避免分片持续 404 或 404 已被浏览器缓存时无限刷新循环）；
  - 存储不可用（隐私模式等无法持久化保护时间戳）→ `'blocked'`，不做无保护重载；
  - 否则写入时间戳并整页重载；若有失败导航的目标路由（`to.fullPath`），先用 `history.replaceState` 把 `#<target>` 写入地址（不触发 `hashchange` / 路由跳转），重载后直接落在目标页（如 `/register`）。
- `installChunkLoadRecovery(router, options)`：同时监听 `window` 的 `vite:preloadError` 与 `router.onError`；`'blocked'` 时回调 `onBlocked` 提示用户强制刷新。

接入：

- `frontend/src/main.ts`：挂载前安装 `installChunkLoadRecovery(router, { onBlocked })`，`onBlocked` 通过全局 `useMessage()` 弹出中英文提示（新增 `common.chunkLoadRecoveryBlocked`）；顺带为 `router.isReady()`、`SESSION_EXPIRED` 的 `router.replace('/register')` 与 `autoLocationMark` 动态导入补 `.catch()`，避免分片失败时产生未捕获 Promise 拒绝。
- `frontend/src/app/composables/useViewTransitionNavigation.ts`：`catch (error)` 中若 `isChunkLoadError(error)` 直接返回，不再二次 `router.push`（整页恢复由全局 `router.onError` 触发）；其余过渡异常的二次跳转也包 `try/catch`，不再向上抛未捕获拒绝。

### 2.2 部署侧（需在 Cloudflare 控制台操作，仓库外）

代码只能保证「失败后自动恢复一次 + 失败时给出明确提示」，**404 被 1 年缓存**的根因在生产 CF 规则：

- 在匹配 `/assets/*` 的 Cache Rule 中，为 Edge TTL 增加 **Status Code TTL**：404（或 4xx 段）设为 `0`（no-cache）或 `-1`（no-store），仅保留 200/206 的 1 年长缓存；这样 404 不再被 CF 边缘与浏览器长期钉死（`0`/`-1` 会覆盖响应里的 `Cache-Control: max-age=31536000`）。
- 发布后清理 CF 缓存中已污染的 `/assets/*` 404 条目（Purge Cache）。
- 已命中浏览器 1 年 404 缓存的客户端需硬刷新（Ctrl+F5）一次；V3.7.48 发布后分片 hash 全部变化，旧被污染 URL 不再被请求，正常刷新即可恢复。

## 3. 验收标准

1. 动态导入失败（`vite:preloadError` 或 `router.onError`）触发一次整页重载，并把失败导航的目标路由带入 hash；保护窗口内再次失败不重载并弹出提示。
2. 离线、非分片错误、本页重复错误不触发重载。
3. `useViewTransitionNavigation` 在分片失败时只发起一次 `router.push`，且不再抛出未捕获拒绝。
4. `frontend/tests/app/chunkLoadRecovery.test.ts` 全绿；`npm run typecheck`、`npx eslint src --max-warnings=0`、全量 `npx vitest run` 与仓库门禁通过。

## 4. 验证结果

### Automated Verified（最后一次编辑后实跑通过）

- **新增单测** `frontend/tests/app/chunkLoadRecovery.test.ts`：12 用例全绿（错误文案识别、非分片错误跳过、离线跳过且不消耗保护窗口、存储不可用 blocked、同页并发只重载一次、重载后新页面窗口内 blocked / 过期后可再恢复、默认重载写入 hash 并忽略不安全 targetPath、`vite:preloadError` 监听与卸载、`router.onError` 传递 `to.fullPath` 与 blocked 提示、非分片路由错误仍 `console.error`、真实 `vue-router` 懒加载路由组件失败触发恢复、`useViewTransitionNavigation` 分片失败仅 push 一次且不拒绝、非分片过渡失败仍重试）。
- **前端全量测试**：`npx vitest run` → **148 files / 1057 passed**（较基线 147 / 1045 新增 1 文件 12 用例）。
- **类型与 lint**：`npm run typecheck`（`vue-tsc --noEmit`）0 错；`npx eslint src --max-warnings=0` 退出 0。
- **构建验证**：`npx vite build --outDir <系统临时目录>` 退出 0；产物入口 `index-CcrmBUhy.js` 含 `webgis:chunk-recovery-at` 保护键与 `vite:preloadError` 监听，未改动任何受版本控制文件。
- **仓库门禁（全部 exit 0）**：`CheckStructureTree.py` 910/910（漏 0 · 幽灵 0）、`CheckDocumentation.py` 后端 148/148 + TODO 46 漏索引 0、`CheckConfigRegistry.py`、`CheckDomainDeps.py` `TOTAL: 0`、`CheckVueParadigm.py` 89 个全过、`CheckUiConventions.py` 基线持平（z-index 0 · select 0 · inline svg 12 · hardcoded hex 435）、`CheckVersionConsistency.py` → `OK V3.7.48 · README 三处 + CHANGELOG 一致，版本表 3 行`。

### Needs Real-Device / Manual Verification

- 生产发布窗口 / 旧标签页场景：动态路由分片 404 时自动整页重载并落到目标路由；保护窗口内再次失败弹出「请强制刷新」提示。
- 在 Cloudflare 控制台为 `/assets/*` Cache Rule 配置 404 的 Status Code TTL（`0` 或 `-1`）并清理已污染的 404 缓存；此前已缓存 404 的浏览器需硬刷新一次。
- 断网状态下点击懒加载入口不触发刷新循环，恢复联网后可正常加载。
