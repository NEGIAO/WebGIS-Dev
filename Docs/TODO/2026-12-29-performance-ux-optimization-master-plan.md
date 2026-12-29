# WebGIS 全栈性能、加载顺序、延迟与用户体验优化总纲（Master TODO）

> 状态：🟢 活跃
> 创建日期：2026-12-29 · 代码基线：V3.7.62（HEAD `8748c8c01`）
> 执行方式：**逐阶段、逐子项串行推进**（支持双 Pro 账号 5h 额度无缝接力；新对话只需读本总纲 + 当前阶段子文档即可开工）
> 阶段目录：[`perf-ux-2026-12/`](perf-ux-2026-12/)

---

## 一、永久锁定约束与硬红线（严禁反问、严禁违背）

以下决策已由用户在 2026-12-29 明确拍板，**任何后续会话与子代理严禁改动、严禁回退、严禁再次向用户确认**：

1. **串行推进与跨账号接力**：一次只推进一个阶段或连续的一小组子项，每完成一项立即更新勾选状态与交接日志，确保 5h 额度耗尽切换账号、重开对话后可零损失接续。
2. **51.la 统计脚本（`frontend/public/min-enhanced.js`）**：**保持 `screenRecord: true`、`sendSpaPv: true`、`hashMode: true` 原样不变**。仅允许将 `frontend/index.html` 的 `/min-enhanced.js` 改为相对路径 `./min-enhanced.js`，以及将两段 SDK `<script>` 的动态注入延后到 `window.load` + `requestIdleCallback` 空闲期。
3. **OpenLayers 主图高清渲染（`frontend/src/domains/ol/layer/composables/useTileHDRendering.ts`）**：**主图 `tileHDRendering` 默认值必须严格保持 `true`**（严禁改为 `false`）。仅允许对缩略 `OverviewMap` 单独禁用 `alwaysPickFinerZoom` 超采，或延后挂载/默认折叠 `OverviewMap`。
4. **Cesium FPS 面板（`frontend/src/domains/cesium/composables/core/useCesiumBootstrap.ts`）**：**`debugShowFramesPerSecond = true` 在生产环境永久常开**。严禁删除、严禁关闭、严禁包裹进 `import.meta.env.DEV`、严禁再次询问用户。
5. **仓库与平台硬红线（`AGENTS.md` / `Docs/Force_command.md`）**：
   - **严禁 `git push`**；保留用户现有未提交/已暂存变更，禁止破坏性丢弃。
   - **HF Space 零容忍红线**：禁止挂载任何 `/proxy/*` 或 `/tiles/*` 中转路由，禁止 keep-alive/防休眠、禁止将 `PROXY_ALLOW_PRIVATE_HOSTS` / `DOWNLOAD_ALLOW_PRIVATE_HOSTS` 设为 `true` 或 `PROXY_RATE_LIMIT=0`，禁止削弱 SSRF 防护（`SafeAsyncNetworkBackend` / `net_guard`）。
   - **前端架构边界**：`domains/common` 禁止 import `ol`/`cesium`；`domains/ol` 与 `domains/cesium` 禁止互导；新增逻辑文件默认 `.ts`；有效逻辑行 `>150` 的 Vue 组件遵守 `X.vue` + `X.ts` 物理分离。
   - **配置与结构树同步**：新增/删改文件必须同步 `Docs/Guide/frontend-structure.md` / `backend-structure.md` / `project-structure.md`；新增环境变量或配置 key 必须先登记 `deploy/.env.example` 与 `backend/config/catalog.py`。
   - **禁止删除 `frontend/public/demo/*`**：该目录被 `Docs/Guide/georef-ai-cropland-demo.md` 与 `frontend/tests/ui/landingFeatureDemoLink.test.ts` 引用，严禁清理。
   - **包体积基线更新仅限 CI**：本地**禁止**执行 `python Scripts/CheckBundleBudget.py --update`，仅允许只读运行 `python Scripts/CheckBundleBudget.py`。
   - **Vite 分包策略保护**：保留 `frontend/vite.config.ts` 中 rolldown 1.5 默认自动分包策略，禁止重新添加 `manualChunks` 或 `codeSplitting.groups`。

---

## 二、2026-12-29 实测基线数据

### 2.1 前端打包闭包基线（`Scripts/bundle-budget-baseline.json` 与 `frontend/dist/assets` 实测）

| 指标 / 产物 | Raw 体积 | Gzip (lvl 9) | 门禁基线 | 关键说明 |
|---|---:|---:|---:|---|
| `entry`（`index-*.js` 闭包，2 chunks） | 227.51 KB | **84.23 KB** | 83.96 KB | 入口 JS + rolldown runtime |
| `index-*.css`（全路由阻塞渲染） | **66.61 KB** | **13.73 KB** | — | 含 **58.57 KB** 仅 `/home` 使用的面板/TOC/用户中心样式 |
| `LandingView` 闭包（20 chunks） | 310.88 KB | **112.90 KB** | 113.18 KB | + `LandingView-*.css` 81.84 KB raw（12.98 KB gz） |
| `RegisterView` 闭包（22 chunks） | 362.69 KB | **131.12 KB** | — | 拉入 `client-*.js`（69.78 KB / 25.74 KB gz）；+ 34.98 KB CSS |
| `HomeView` 闭包（16 chunks） | **1,893.61 KB** | **579.22 KB** | 577.31 KB | `HomeView-*.js` **1,246.85 KB** + `OverviewMap-*.js` **331.78 KB** + CSS 67.36 KB |
| `CesiumContainer` 闭包（52 chunks） | **2,776.31 KB** | **841.37 KB** | 833.84 KB | 主分片 **637.90 KB** + `cesium-shim` 70.39 KB + `compassAnalysisSession` 89.82 KB + 外置 `public/cesium/Cesium.js` **5.37 MB** |
| 语言包异步分片（`zh-CN` / `en-US`） | 148.95 / 149.59 KB | 57.69 / 51.79 KB | — | `main.ts:85` 在全路由首屏触发下载 |
| `TOCPanel`（SidePanel 挂载 10s 后预加载） | 178.82 KB JS + 86.13 KB CSS | 48.92 + 12.76 KB | — | 用户从未展开侧栏也会下载 |

### 2.2 前端启动瀑布与重复请求基线

- `/#/home` 存在 **6 阶段串行瀑布**（路由守卫 `auth/me` → 两跳加载 `HomeView` → 挂载后串行等待 `map-tokens` + `defaults` → `waitForCriticalTileReady` → **`MAP_ENGINE_LOADING_HIDE_DELAY_MS = 3000` 硬等 3 秒** → 隐藏遮罩）。
- `waitForCriticalTileReady` 未监听 `tileloaderror`，底图异常时硬卡 **15,000 ms**。
- 冷启动 `/#/home` 触发 **12–14 个请求**：包含重复 `GET /api/auth/me`（2 次）、重复 `GET /api/location/ip-locate`（2 次）、双路并发 `navigator.geolocation.getCurrentPosition()`（2 次）、折叠态 `SidePanel` 强行挂载导致 2 路新闻竞速请求 + 10s 后预加载 `TOCPanel`（265 KB）、落地页 `/` 因版本检测直接拉取 `axios`/`client-*.js`（69.78 KB）。

### 2.3 2D/3D 地图引擎运行时基线

- **Cesium**：`ENABLE_REQUEST_RENDER_MODE = false`（空闲持续 60–144 FPS 满载）；5 处消费者缺租约/`requestRender()`；默认 `hudVisible === false` 仍每次 `MOUSE_MOVE` 执行 `scene.pick` + `scene.pickPosition`（双次 `gl.readPixels` GPU 同步停顿）；切回 2D 隐藏态 `clock.tick()` 仍每帧跑 2 次 `Intl.formatToParts`；`CesiumAdvancedEffects` 与 `FluidSimulationPanel` 无条件挂载并编译 3 个 `PostProcessStage` + 80ms `setInterval` + 常驻 `preRender`；冷切 3D 串行瀑布且 `initViewer()` 后才拉 `defaults` 引发二次换底图；2D→3D 切换出现 3 次相机写入 + 2 次 `viewer.resize()`；`cesiumLayers.records` 深层 `ref()` 代理海量 `sourceStyles`；`useCesiumBasemapSwitcher` 完全未接入且仍读已废弃的 `readyPromise`。
- **OpenLayers**：导入 4k–10k 要素时 `serializeManagedFeatures` + 无条件 `attrStore.syncLayers` 导致 **300ms–2s** 主线程冻结与内存翻倍；启动预实例化并挂载 **110+ 底图 `TileLayer`** 且 `configs.find()` 呈 `O(N²)`（约 12,100 次扫描/刷新）；`change:center`/`touchmove` 未节流刷新坐标；`singleclick` 无早停；`olRemoteServiceAdapter`/`cesiumRemoteServiceAdapter` 使用 `{ deep: true }` 监听整个列表。

### 2.4 后端与 Nginx 基线

- 本地 `python -X importtime -c "import app"` 实测 **1,015 ms**，其中 **~435 ms（43%）** 为重型模块启动期急切导入：`sqlmodel`+`sqlalchemy` **169.6 ms**（仅服务 1 张 12 列表）、`rasterio`+`numpy`+`pyproj` **162.5 ms**、`georef`/`PIL` **38.0 ms**、`shapely` **21.6 ms**、`apscheduler` **21.4 ms**。
- `deploy/nginx.conf` 缺失 `gzip_proxied any;`（代理带 `Via` 头时压缩被关）、缺失 `application/geo+json` 与 `text/csv` MIME、缺失 `upstream { keepalive }`、全局 `proxy_buffering off;` 拖慢单 worker uvicorn、非哈希静态目录缺失 `Cache-Control`。
- `backend/` 全局**零**正向 `Cache-Control` / `ETag` 响应头；CORS `max_age` 仅默认 600s。
- `online_presence_mirror_task` 即使 **0 人在线**也每 10 秒执行一次 `PRAGMA synchronous=FULL` 提交（**8,640 次空转 fsync/天**）并伴随 `2N+1` 查询；只读轮询依赖仍传 `update_last_seen=True`；`_db_connection()` 每次操作均探测 `sqlite_master`；`is_session_signature_active_sync` 全表扫描 + 逐行 SHA-256。
- `ip_geo_service._locate_uncached()` 4 源串行最差 **24–32s**，叠加 Gravatar 探测 **2s**，同步阻塞登录、游客建会话、访问日志与对话首 token。
- 全局堆叠 2 层 `BaseHTTPMiddleware`；瓦片下载对复用连接的同域名每瓦片重复未缓存 DNS `getaddrinfo`；下载/回注中多处 `async def` 直接调用同步 SQLite/`rasterio`/`PIL`。

---

## 三、阶段总览与全局进度看板

### 推荐串行顺序

```mermaid
flowchart LR
    P1["Phase 1\n首屏瀑布消除\n与请求去重"] --> P2["Phase 2\nCesium 渲染治理\n与引擎切换"]
    P2 --> P3["Phase 3\n包体积/CSS/资源\n深度瘦身"]
    P3 --> P4["Phase 4\nOL 大数据导入\n与交互丝滑化"]
    P4 --> P5["Phase 5\n后端延迟/SQLite\n冷启动与 Nginx"]
```

> 排序理由：Phase 1–2 直接解决最明显的“进图卡 3–5 秒、鼠标移动卡 3D、切引擎视角跳变、GPU 空转”；Phase 3–4 进一步削减传输字节与大矢量导入冻屏（且把 `App.vue`/`HomeView.vue`/`MapContainer.ts` 的冲突风险彻底串行隔离）；Phase 5 集中收口后端跨网 RTT、SQLite 锁风暴与 Nginx 传输。

### 阶段状态与模型建议表

| 阶段 | 子文档 | 状态 | 子项数 | 推荐模型 | 核心收益 |
|---|---|:---:|:---:|---|---|
| **Phase 1** | [`phase-1-home-waterfall-and-request-dedup.md`](perf-ux-2026-12/phase-1-home-waterfall-and-request-dedup.md) | ✅ 已完成 | 6（`P1.1`–`P1.6`） | `Orchestrator (Neon)` 或 `Gemini 4 Neon (High)` | `/home` 可交互快 3.5–5.0s；砍 5–6 重复/无用请求；`/` 去 `axios` |
| **Phase 2** | [`phase-2-cesium-render-and-engine-switch.md`](perf-ux-2026-12/phase-2-cesium-render-and-engine-switch.md) | ✅ 已完成 | 6（`P2.1`–`P2.6`） | `Gemini 4 Carbon (High)` 或 `Gemini 4 Neon (Extra High)` | 空闲 GPU→0%；消鼠标双 GPU 停顿；冷切 3D 快 40–60%；消视角跳变 |
| **Phase 3** | [`phase-3-bundle-css-and-assets-slim.md`](perf-ux-2026-12/phase-3-bundle-css-and-assets-slim.md) | ✅ 已完成 | 5（`P3.1`–`P3.5`） | `Orchestrator (Neon)` 或 `Gemini 4 Neon (High)` | `HomeView` 减 150–250 KB gz；`Cesium` 减 180–250 KB raw；阻塞 CSS −68% |
| **Phase 4** | [`phase-4-ol-import-and-interaction-perf.md`](perf-ux-2026-12/phase-4-ol-import-and-interaction-perf.md) | ✅ 已完成 | 5（`P4.1`–`P4.5`） | `Orchestrator (Neon)` 或 `Gemini 4 Neon (High)` | 4k–10k 要素导入消 300ms–2s 冻屏；内存减半；平移/滑块稳 60–120 FPS |
| **Phase 5** | [`phase-5-backend-latency-sqlite-and-nginx.md`](perf-ux-2026-12/phase-5-backend-latency-sqlite-and-nginx.md) | ✅ 已完成 | 6（`P5.1`–`P5.6`） | `Gemini 4 Carbon (High)` 或 `Gemini 4 Neon (Extra High)` | 跨网 JSON 减 3–8×；8,640 空转 fsync→0；登录阻塞 24–32s→0；冷启 −43% |

### 全量 28 子项快速勾选看板

#### Phase 1：首屏加载瀑布消除、请求去重与感知 UX
- [x] `P1.1` 移除 3s 硬等遮罩（`MAP_ENGINE_LOADING_HIDE_DELAY_MS`）并修复 `waitForCriticalTileReady` 15s 错误挂起
- [x] `P1.2` 路由守卫并行预取 `HomeView` 与 `runtimeMapTokens`，并增加 `sessionStorage` 短期 SWR 缓存
- [x] `P1.3` 解除 `initMap()` 对 `apiGetRuntimeDefaults()` 的无效阻塞；`OverviewMap` 折叠/延后并禁用缩略图超采（主图保持 `tileHDRendering=true`）；延迟加载 `CompassManager`
- [x] `P1.4` 消灭重复 `GET /api/auth/me`、去重 `GET /api/location/ip-locate`、共享单次并发 GPS Promise
- [x] `P1.5` 停止在折叠态强行挂载 `SidePanel`（仅预取模块，展开/URL 恢复时再挂载），消除新闻双请求与 10s `TOCPanel` 预加载
- [x] `P1.6` 延后非关键后台请求（公告/SSE），`useAppVersionCheck` 改原生 `fetch` + 空闲执行，让 `/` 脱离 `axios`

#### Phase 2：Cesium 3D 渲染治理、冷启动并行与引擎切换优化
- [x] `P2.1` 按 `hudVisible` 门控 `MOUSE_MOVE` 深度拾取并节流/优先 CPU `globe.pick`，消除双次 GPU `gl.readPixels` 停顿
- [x] `P2.2` 补齐 5 处连续渲染租约/`requestRender()` 并正式开启 `ENABLE_REQUEST_RENDER_MODE = true`（保留一键回退开关）
- [x] `P2.3` 切回 2D 暂停 3D `clock.shouldAnimate`、按整秒缓存北京时间格式化、限制 HiDPI `resolutionScale`、按需挂载特效/流体、移出常驻 `preRender`/`postRender`（**保留 `debugShowFramesPerSecond = true`**）
- [x] `P2.4` 并行化 `bootCesium()`（tokens + runtime/CSS + 条件 defaults）并在 `initViewer()` 前确定初始底图；消除 500ms 轮询、缩短首屏就绪等待、统一遮罩 owner
- [x] `P2.5` 统一 2D↔3D 引擎切换单次相机落位、消除重复 `viewer.resize()`、3D→2D 同步 `updateSize()`、去掉 50ms 轮询
- [x] `P2.6` `cesiumLayers.records` 改 `shallowRef` + `markRaw(presentation)`；接通并按 Cesium 1.146 更新 `useCesiumBasemapSwitcher`；补齐重试/卸载资源清理

#### Phase 3：包体积瘦身、CSS 拆分、资源提示与资产清理
- [x] `P3.1` 将 4 份仅 `/home` 使用的全局 CSS（58.57 KB）从 `App.vue` 迁出至 `HomeView.vue` 与 `FloatingAccountPanel.vue`
- [x] `P3.2` 拆解 `HomeView` 静态闭包：异步 `FloatingAccountPanel`/`MagicCursor`，斩断 `proj4`/`WKT`/导出器/`@ol/tile-source` 桶/远端格式/闲置管线
- [x] `P3.3` 拆解 `CesiumContainer` 静态闭包：异步罗盘/解释面板/控制台面板、7 类格式 loader 与 `GeoTerrainProvider` 按需加载
- [x] `P3.4` `index.html` 去除全局 `d-bg2_1.png` preload、转 WebP、补 `preconnect`/`dns-prefetch`、清理 3 张无引用死图（320 KB）、补 `_headers` 缓存头、修 `./min-enhanced.js` 并延后 SDK 注入（**保持 `screenRecord: true` 等不变**）
- [x] `P3.5` 精简同步 `locales/core`（导入文案迁异步包）、`/register` 移除静态 `axios` 链并升级空闲预热至 `HomeView`

#### Phase 4：OL 大数据导入防冻屏、底图按需挂载与双引擎交互丝滑化
- [x] `P4.1` 矢量要素序列化与属性表数据集构建彻底惰性化（OL + Cesium），以 `revision` 替代全格哈希、延后计算 `extent`
- [x] `P4.2` OL 110+ 底图 `TileLayer` 改为首次激活惰性创建，全局 `configs.find()` 改 `O(1)` `Map`，补齐卸载时请求中止与图层销毁
- [x] `P4.3` OL `change:center`/`touchmove` 坐标更新节流与 `singleclick` 非多选早停；3D 绘制预览与顶点拖拽 `MOUSE_MOVE` 做 rAF 合并
- [x] `P4.4` 去除 `olRemoteServiceAdapter`、`cesiumRemoteServiceAdapter` 与大气参数的 `{ deep: true }` 监听器，改精细化差异更新
- [x] `P4.5` `cesiumEntityCompiler` 分帧并去逐要素 `JSON.stringify`；`kmlLoader` 消除双次 `DOMParser`；OL CRS 重声明协作分片；去样式缓存 `JSON.stringify`；跨引擎矢量传输免同步序列化往返

#### Phase 5：后端低延迟、SQLite 锁与写放大治理、冷启动加速与 Nginx
- [x] `P5.1` 修复 `deploy/nginx.conf`：`gzip_proxied any;` + GeoJSON/CSV MIME、`upstream keepalive`、SSE 独立关闭缓冲、静态目录 `Cache-Control`
- [x] `P5.2` 热路径内存缓存 + `Cache-Control`/`ETag`/`304` + CORS `max_age=86400`（`map-tokens`/`config/public`/Wayback/EPSG/`/api/info`）
- [x] `P5.3` 根治 SQLite 写放大与锁争用：镜像任务脏标记跳过空转写 + `IN` 批查、只读依赖 `update_last_seen=False`、合并游客与 `/me` 单连接、`sqlite_master` 探测限频、`sessions.token_sig` 索引与零散冗余清理
- [x] `P5.4` 解除登录/游客/访问/公交/AI 关键路径外部网络阻塞：IP-Geo/Gravatar 命中直用未命中异步回填、IP-Geo 超时预算与单飞回调、`log_visit` 单 fsync、高德起终点并行、`/agent/models` 单飞与流关闭异步写审计
- [x] `P5.5` 后端冷启动提速 ~43% 与非阻塞 `lifespan`：懒导入 `rasterio`/`pyproj`/`shapely`/`numpy`/`PIL`、用 stdlib `sqlite3` 替换 `download_task.py` 的 `sqlmodel`、`lifespan` DDL 线程化、12h 内跳过启动期 Wayback 重刷
- [x] `P5.6` 两处 `BaseHTTPMiddleware` 转纯 ASGI（严守 CORS 最外层顺序）、补齐 `async def` 内同步阻塞 `asyncio.to_thread`、消除瓦片下载每瓦片重复 DNS `getaddrinfo`、复核 `test_quota_status_and_boundaries.py` 2 项本地环境泄漏用例

---

## 四、跨账号 / 新对话执行与交接协议（Agent 必读 SOP）

任何接手本优化队列的新会话，必须严格按以下 7 步执行：

1. **先读上下文**：完整阅读本总纲（重点核对 `§一 永久锁定约束` 和 `§五 跨会话交接日志`）以及当前目标阶段子文档。
2. **核查仓库现场**：运行 `git status -s` 与 `git log -n 5 --oneline`，尊重用户未提交修改，绝不回滚他人改动。
3. **Doc-First 前置日志**：改业务代码前，先新建 `Docs/LLM_record/YY-MM/YYYY-MM-DD/YYYY-MM-DD-<topic>.md`，写明本轮子项、根因/代码定位、选定方案与验收标准，禁止“边想边改”。
4. **按子项顺序连续执行**：一次推进指定阶段或连续子项；遇到编译/类型/Lint/单测/门禁失败自主排查修复至全绿。若发现原计划行号漂移或前提有误，先更新子文档说明再改码。
5. **证据化验证**：按当前阶段子文档的验证命令实跑全量相关测试、类型检查、Lint、构建（前端改码跑 `npm run build` + 只读 `python Scripts/CheckBundleBudget.py`）和仓库门禁；严格区分 `Automated Verified` 与 `Needs Real-Device / Manual Verification`。
6. **回填全部进度与交接信息**：
   - 将已完成子项在**阶段子文档**与**本总纲 `§三`** 中同步改为 `[x]`，并更新阶段状态（`⬜ 待开始` / `🔵 实施中` / `✅ 已完成`）；
   - 如新增/删除/移动文件，同步 `frontend-structure.md` / `backend-structure.md` / `project-structure.md`；
   - 在**本总纲 `§五 跨会话交接日志`** 末尾追加一行（日期、完成项、实测结果、下一步精确起点、遗留注意事项、日志链接）；
   - 回填本次 `Docs/LLM_record/...` 实测结果。
7. **额度切换 / 中途停顿规则**：若预计无法完成整个阶段，务必把**当前正在做的单个子项**完整收口并验证通过后再停；禁止留半成品或损坏的测试状态。停下前同步勾选进度与 `§五 交接日志`，写明「下一步精确起点：`Px.y`」，并给出可直接本地提交的 commit message（**绝不执行 `git push`**）。

---

## 五、跨会话交接日志（Handover Log）

| 日期 | 会话摘要（阶段 / 子项） | 自动化验证结果 | 下一步精确起点 | 遗留 / 注意事项 | 日志链接 |
|---|---|---|---|---|---|
| 2026-12-29 | 完成三路只读深度审计，建立 Master TODO + 5 份阶段详尽子文档，锁定 3 项用户决策口径 | 文档与仓库门禁通过（建档会话） | **`P1.1`**（Phase 1） | 严守 51.la `screenRecord: true`、OL 主图 `tileHDRendering=true`、Cesium `debugShowFramesPerSecond=true` 三项锁定决策 | 本总纲 |
| 2026-12-29 | 完成 **Phase 1（`P1.1`–`P1.6`）**：去 3s 遮罩硬等与 15s 错误挂起；路由并行预取 + `sessionStorage` token SWR 缓存；跳过无效 `defaults` 阻塞、折叠/延后并免超采 `OverviewMap`、懒加载 `CompassManager`；去重 `auth/me`、`ip-locate` 与并发 GPS（新增 `sharedGeolocation.ts`）；折叠态不挂载 `SidePanel`；`useAppVersionCheck` 改原生 `fetch` 并延后公告/SSE/远端偏好 | `typecheck`/`eslint --max-warnings=0`/Vitest（204 files, 1408 tests）/`build` 及全部 8 项 `Check*.py` 门禁通过；`entry` 闭包 `84.44 kB`（`OK`）、`landing` `113.10 kB`（`TIGHTEN`）；`useAppVersionCheck` 零 `client`/`runtime` 依赖 | **`P2.1`**（Phase 2） | `home_view`（`579.22→581.92 kB` vs `577.31`）与 `cesium_container`（`841.37→844.16 kB` vs `833.84`）存在 HEAD 既有基线漂移 + Phase 1 SWR/去重逻辑小幅增量，留待 Phase 3 深度瘦身一并压回基线；严守 3 项永久锁定红线（`useTileHDRendering.ts`/`min-enhanced.js`/`debugShowFramesPerSecond` 均未改）；未执行 `git push` 与 `--update` | [`2026-12-29-perf-ux-phase-1-home-waterfall-and-request-dedup.md`](../LLM_record/26-12/2026-12-29/2026-12-29-perf-ux-phase-1-home-waterfall-and-request-dedup.md) |
| 2026-12-29 | 完成 **Phase 2（`P2.1`–`P2.6`）**：`useCesiumInteractions` 按 `hudVisible` 门控并 120ms 节流/去 `MOUSE_MOVE` `scene.pick`；补齐 5 类连续渲染租约/显式 `requestRender()` 与时序 CZML 租约并开启 `ENABLE_REQUEST_RENDER_MODE = true`（保留单行回退）；隐藏态暂停/还原 `clock.shouldAnimate`、`cesiumTimeSystem` 整秒/整天缓存、DPR 1.5× 封顶、特效/流体懒挂载、大气渐隐与罗盘航向迁至 `camera.changed`；`bootCesium` 并行 tokens/runtime/CSS/条件 defaults 并在 `initViewer` 前确定底图、删 500ms 轮询、8s 视口就绪、统一 `owner: 'cesium-boot'`；2D→3D 单次 `targetView` + `skipResize` + 5% 高度容差、3D→2D 同步 `updateSize()`、去 50ms 轮询；`cesiumLayers.records` 改 `shallowRef` + `markRaw` + 差量同步、适配 Cesium 1.146 `useCesiumBasemapSwitcher`（`errorEvent`+`tileLoadProgressEvent`）并补齐 3 处清理泄漏；拆移辅助逻辑保 `CesiumContainer.ts`（684）/`useCesiumDataImport.ts`（700）/`useCesiumDrawMeasure.ts`（691）≤700 行 | `typecheck`/`eslint --max-warnings=0`/Vitest（209 files, 1431 tests）/`build`（9.87s）及全部 8 项 `Check*.py` 门禁通过（`TS>700=23/23`、`TOTAL: 0`）；`entry` 闭包 `84.43 kB`（`OK`）、`landing` `113.12 kB`（`TIGHTEN`） | **`P3.1`**（Phase 3：前端打包分块减重、CSS 拆分与首屏/3D 资产瘦身） | `CheckBundleBudget.py` 只读校验中 `home_view`（`582.43 kB` vs `577.31`，+5.12）与 `cesium_container`（`846.53 kB` vs `833.84`，+12.69）为既有漂移叠加 Phase 1–2 运行时治理增量，将于 Phase 3（`P3.2`/`P3.3`）统一压回基线；严守 `debugShowFramesPerSecond = true`、`useTileHDRendering.ts`、`min-enhanced.js` 永久锁定红线；同步更新 `2026-12-14` 方案与 `cesium-rendering-and-ground-placement.md`；真机 60s 静置 GPU、各动态消费者无冻结及 2D↔3D 往返观感待人工复核；未执行 `git push` 与 `--update` | [`2026-12-29-perf-ux-phase-2-cesium-render-and-engine-switch.md`](../LLM_record/26-12/2026-12-29/2026-12-29-perf-ux-phase-2-cesium-render-and-engine-switch.md) |
| 2026-12-29 | 完成 **Phase 3（`P3.1`–`P3.5` + 追加深挖收口）**：从 `App.vue` 拆出 4 份 `/home` 与账号中心 CSS 至 `HomeView.vue`/`FloatingAccountPanel.vue`；懒加载 `FloatingAccountPanel`/`MagicCursor`/`FengShuiCompassSvg`/`PalaceExplanationPanel`/`CesiumToolPanel`，拆出 `vectorLayerGuard.ts` 并对 OL 空间分析/路线渲染/导出/CRS 重声明/远端 WMTS/MVT 与 Cesium 7 类 loader/`GeoTerrainProvider`/`useCesiumCrsRedeclare`/`rasterNoData`/`styledKmlExport` 全面异步化，OL 静态调用方切 `@ol/tile-source/*` 深导入并保留 barrel（`barrels=7/7`）；`d-bg2_1.png` 转无损 RGBA WebP（64,260→53,156 B），删 3 张死图（~320 KB），`index.html` 去 preload + 补 `preconnect`/`dns-prefetch` + `./min-enhanced.js`，`_headers` 补缓存头，`min-enhanced.js` 延后至 `window.load` 空闲注入（保留 3 项锁定开关）；`locales/core` 迁出 `importCrs*`/`importLarge*` 至异步 `misc.common`；`RegisterView` 动态导入 `apiLocationTrackVisit` 并预热 `loadHomeView()`，`TurnstileWidget` 改原生 `fetch` 脱离 `axios`；补 `phase3BundleSlimGuards.test.ts` | `typecheck`/`eslint --max-warnings=0`/Vitest（210 files, 1437 tests）/`build`（15.31s）及全部 8 项 `Check*.py` 门禁通过；只读 `CheckBundleBudget.py` **PASS 且 5/5 全为 `TIGHTEN`**：`entry` `81.73 kB`（−2.23）、`landing` `110.52 kB`（−2.66）、`home_view` `511.75 kB`（−65.56）、`cesium_container` `706.99 kB`（−126.85，25 chunks）；`index-*.css` `66.61→32.26 KB raw`（−51.6%）；`RegisterView` `362.69→284.57 KB raw`（零 `axios`） | **`P4.1`**（Phase 4：OL 大数据导入防冻屏、底图按需挂载与双引擎交互丝滑化） | `CesiumContainer` 已彻底移除 `compassAnalysisSession`/`lil-gui`/`pako`/`proj4`/`crs-engine`；`HomeView` 静态分片仍含 `ol/format/WMTSCapabilities` 动态加载引用（因 `wmtsSource.ts` 由 `createOlSource.ts` 静态引用，保留非致命提示且不破坏 `barrels=7/7`）；严守 `useTileHDRendering.ts`、`debugShowFramesPerSecond = true`、`min-enhanced.js`、`demo/*` 红线；样式视觉、子路径统计上报及 3D 各格式/导出待真机复核；提示用户由 CI 收紧 `bundle-budget-baseline.json`；未执行 `git push` 与 `--update` | [`2026-12-29-perf-ux-phase-3-bundle-css-and-assets-slim.md`](../LLM_record/26-12/2026-12-29/2026-12-29-perf-ux-phase-3-bundle-css-and-assets-slim.md) |
| 2026-12-29 | 完成 **Phase 4（`P4.1`–`P4.5`）**：OL `useCreateManagedVectorLayer` 改 `features: null` + 缓存 `resolveFeatures()` 惰性序列化，`useManagedLayerRegistry` 纳入 `explicitRevision`/`sourceRevision`，`useAttrStore` 隐藏态延迟构建、有 `revision` 跳过全表哈希、行 `extent` 与 Cesium `extent`/`searchText` 惰性 getter；OL 110+ 底图改为启动仅实例化可见预设栈 + `O(1)` Map 查找 + `shallowRef` `layerList` + 合并启动重复刷新 + `onUnmounted` 补齐底图/概览图请求中止与销毁；OL 坐标更新 rAF+80ms 节流（`moveend` flush）与无修饰键 `singleclick` 早停，3D 绘制/顶点拖拽 `MOUSE_MOVE` 合并单 rAF（松手 flush）；移除 `olRemoteServiceAdapter`/`cesiumRemoteServiceAdapter`/`useCesiumAtmosphereAndHud` 全部 `{ deep: true }` 监听（增量更新显隐透明度跳过 `raiseToTop` 与标签重建，修复子层重命名 `labelSig` 漏项）；`cesiumEntityCompiler` 零分配 `symbolsEqual` + 250 批分帧编译（`compileEpoch` 取消守卫），`kmlLoader` 单次 `DOMParser` 解析并补 Node 环境守卫，OL CRS 重声明切协作式分片，标注样式键去 `JSON.stringify` 并单字段直读，2D↔3D 跨引擎矢量直传结构化 GeoJSON 对象免序列化往返；补 `phase4PerfOptimizations.test.ts` | `typecheck`/`eslint --max-warnings=0`/Vitest（211 files, 1442 tests）/`build`（11.78s）及全部 8 项 `Check*.py` 门禁通过（`TS>700=23/23`、`TOTAL: 0`）；只读 `CheckBundleBudget.py` **PASS（5/5 全为 `TIGHTEN`）**：`entry` `81.73 kB`、`landing` `110.52 kB`、`home_view` `514.67 kB`、`cesium_container` `711.18 kB`；`useCesiumDrawMeasure.ts` 684 行 / `useCesiumDataImport.ts` 679 行 | **`P5.1`**（Phase 5：后端低延迟、SQLite 锁与写放大治理、冷启动加速与 Nginx） | 严守 `useTileHDRendering.ts`（默认 `true`）、`debugShowFramesPerSecond = true`、`min-enhanced.js`、`demo/*`、`vite.config.ts` 永久红线；无新增 `src/` 文件，结构树维持 FE 1093/1093；大 KML 4,207 面导入体感、属性表全流程、移动端平移/滑块、3D 高回报率鼠标拖拽及 2D↔3D 大矢量传输待真机复核；未执行 `git push` 与 `--update` | [`2026-12-29-perf-ux-phase-4-ol-import-and-interaction-perf.md`](../LLM_record/26-12/2026-12-29/2026-12-29-perf-ux-phase-4-ol-import-and-interaction-perf.md) |
| 2026-12-29 | 完成 **Phase 5（`P5.1`–`P5.6`）**：`deploy/nginx.conf` 补 `gzip_proxied any;` + GeoJSON/CSV MIME、`upstream backend_api { keepalive 32; }`、SSE 独立关闭缓冲与非哈希静态目录 `Cache-Control`；`map-tokens`/`config/public`/Wayback/`/api/info`/EPSG 补内存缓存与 `ETag`/`304`/`Cache-Control`，CORS `max_age=86400`；`online_mirror` 修正 `_DEFAULT_STATS_DB_CONN` 脏比对缓存实现 0 人在线零开库/零 fsync + `IN (...)`/窗口函数批查，只读依赖 `update_last_seen=False` + 60s 节流，游客与 `/me` 合并单连接，`_db_connection` 1.5s 探活限频，`sessions.token_sig` 索引与惰性回填，OAuth 单主键查票；`ip_geo` 4s 总预算 + singleflight 异常回调，登录/游客缓存直用未命中异步回填 IP-Geo/Gravatar，`log_visit` 单 fsync + 后台 Supabase，高德起终点并行，`/models` single-flight + `use_default_ai=True` 跳过 runtime + 修 404 死代码 + 流关闭异步写审计；懒导入 `rasterio`/`numpy`/`pyproj`/`shapely`/`PIL`，`download_task.py` 迁移 stdlib `sqlite3`，双 `apscheduler` 改轻量 `asyncio` 调度器，`lifespan` DDL 线程化，12h 跳过启动期 Wayback 重刷；两处 `BaseHTTPMiddleware` 转纯 ASGI（CORS 最外层），清除 `download`/`tile_engine`/`georef`/`statistics`/`routes_helpers`/`admin`/`user` 同步阻塞，瓦片下载非重定向同 host 30s 预检缓存（保留 `hops>0` 全校验与 `SafeAsyncNetworkBackend` 实时防重绑定），隔离 `test_quota_status_and_boundaries.py` 2 项本地 DB 泄漏；收口 `app.py`（797）/`download.py`（848）/`tile_engine.py`（746，迁 `_decode_tile`/`_write_tile_array` 至 `tile_postprocess.py` 363 行）至 ≤850 行；新增 `test_phase5_backend_perf.py` 并同步 `backend-structure.md` | `check_app_import.py` **PASS**（151 路由，0 桩三方，无 `/proxy/*` 与 `/tiles/*`）；`IMPORT_APP_MS` **1,743.9→516.6 ms（−70.4%）**，`-X importtime` `app` 累计 **1,096.9→608.8 ms（−44.5%，8 个重型库 0 命中）**；全量 `uv run pytest -q` **828 passed, 7 warnings, 53 subtests passed**（10.21s）；5 项仓库门禁全过（FE 1093 / BE 208 / TODO 47、`PY>850=2/2`、`BE SCC=0`、`V3.7.62`）；HF Space 红线扫描仅 4 处已知误报 `maxRayDistance*`、`ENV_REDLINE_HITS=0` | **全量 Phase 1–5（28/28）已完成；下一步：人工/线上部署复核与本地提交** | 本机无 `nginx` CLI（仅静态校验），需在线上/容器复核 `nginx -t`、gzip/`ETag`/`Cache-Control`/`Access-Control-Max-Age` 响应头、SSE 实时吐字、冷 IP 异步回填及 0 人在线 DB `mtime` 静止；保留既有 `min-enhanced.js`（已核对锁定 51.la 字段未变）与 `useCesiumBootstrap.ts` 暂存改动及 `remove-guest-feature-gates` 暂存改动；未执行 `git push` 与 `--update` | [`2026-12-29-perf-ux-phase-5-backend-latency-sqlite-and-nginx.md`](../LLM_record/26-12/2026-12-29/2026-12-29-perf-ux-phase-5-backend-latency-sqlite-and-nginx.md) |

---

## 六、通用启动 Prompt（直接复制开新对话）

### 模板 1：标准阶段执行 / 跨账号自动接力（推荐）

```text
请严格执行 WebGIS 全栈性能与体验优化队列中的下一批任务。

【目标范围】
- 填具体阶段，如：`Phase 1`（或 `自动接力` —— 读取总纲 `§三` 与 `§五 跨会话交接日志`，从「下一步精确起点」开始执行该阶段剩余全部未勾选子项）。

【必读文档】
1. `Docs/TODO/2026-12-29-performance-ux-optimization-master-plan.md`（重点遵守 `§一 永久锁定约束与硬红线` 与 `§四 交接 SOP`）
2. 对应的阶段子文档 `Docs/TODO/perf-ux-2026-12/phase-*.md`

【永久锁定约束（不要反问、不要改动）】
- 51.la (`frontend/public/min-enhanced.js`) 保持 `screenRecord: true`、`sendSpaPv: true`、`hashMode: true` 原样不变。
- OpenLayers 主图 `tileHDRendering` (`useTileHDRendering.ts`) 默认值保持 `true`（仅可关闭或延后缩略 `OverviewMap` 超采）。
- Cesium `debugShowFramesPerSecond = true` 在生产环境永久常开，不要关闭/删掉/限制为 DEV，也不要再问我。
- 不删 `frontend/public/demo/*`；本地绝不跑 `CheckBundleBudget.py --update`；绝不 `git push`；不违反 HF Space 红线。

【执行要求】
1. 先检查 `git status -s` 与 `git log -n 5 --oneline`，尊重现有未提交更改。
2. 遵守 Doc-First：改码前先写 `Docs/LLM_record/YY-MM/YYYY-MM-DD/YYYY-MM-DD-<topic>.md`。
3. 逐子项串行实施，遇到测试/类型/Lint/门禁报错自主修复到全绿；前端改动按阶段文档要求核对领域隔离、结构树与只读包体积门禁。
4. 完成后同步更新：阶段子文档勾选、Master 总纲 `§三` 勾选与阶段状态、Master 总纲 `§五 跨会话交接日志`（明确写出下一步精确起点 `Px.y`）、相关 `*-structure.md` 以及维护日志验证结果。
5. 若本轮时间/额度紧张，请确保当前子项完整收口且所有已改代码测试全绿后再停下交接。最后区分 `Automated Verified` 与 `Needs Real-Device / Manual Verification`，并给出建议的本地 commit message。
```

### 模板 2：单子项 / 小批次精准推进（省额度或精细验收）

```text
请从 WebGIS 性能与体验优化队列中，仅执行以下子项：`<例如：P2.1、P2.2>`（完成后立即收口交接，不往后多做）。

必读：
- `Docs/TODO/2026-12-29-performance-ux-optimization-master-plan.md`（严守 `§一` 全部锁定约束）
- 对应 `Docs/TODO/perf-ux-2026-12/phase-*.md` 中指定子项的完整说明

执行要求：
1. 先写 `Docs/LLM_record/YY-MM/YYYY-MM-DD/YYYY-MM-DD-<topic>.md`，再动代码。
2. 仅修改指定子项涉及文件，保持最小改动面与既有测试契约。
3. 跑完相关单测、`typecheck`/`eslint`（或 `pytest`）及仓库 `Scripts/Check*.py` 门禁。
4. 更新阶段子文档、Master 总纲勾选状态与 `§五 跨会话交接日志`（写明下一个子项 ID），回填日志验证结果，不执行 `git push`。
```
