# 全栈深度体检：Bug 修复、遗留清理、性能优化与结构治理

- **日期与时间**：2026-12-24 21:40（Asia/Shanghai）
- **基线版本**：`V3.7.46`（含当前暂存区 17 个 IP/GPS 3 秒确认定位与 TOC 注册改动）
- **执行约束**：仅禁 `git push` 及远端写操作（允许本地 Git / 仓外 worktree）；保留暂存区 IP/GPS 定位确认与 TOC 语义；不修改 `deploy/.env` 生产基线；不给 `/monitor/logs/stream` 加鉴权；不删除 `frontend/stats.html` 与 `catalog.py`/`.env.example` 中已登记的 `PROXY_*` 待决策项；不改变体积云 `0.20` 覆盖率等主动视觉参数。

---

## 一、任务目标与验收标准

1. 修复 6 个并行深度审计中已实证的前后端 P0/P1/P2 缺陷、安全漏洞、并发竞态与 GPU/内存/Worker/事件监听泄漏。
2. 优化前后端关键性能瓶颈：消除事件循环阻塞、补齐 SQLite 索引与写穿缓存、复用 HTTP 连接池、削减 `/home` 启动重复请求风暴与首屏/对话包体积、为 Cesium 批量实体操作补齐 `suspendEvents()` 与逐帧复用缓冲。
3. 清理已确认零引用的死文件与安全冗余依赖（`pandas`/`python-dotenv`/`pytz`、`protobufjs`/`@loaders.gl/draco`），抽离关键过长模块的纯职责子文件，收紧 UI 约定硬编码十六进制棘轮基线。
4. 修复当前 HEAD 存在的 1 例前端单测失败（`tests/ol/largeImportWork.test.ts` 单参数 `['any', ...]` 断言漂移），并新增前后端专项回归测试。
5. 最终编辑后全绿通过：
   - 7 项仓库门禁（`CheckStructureTree.py`、`CheckDocumentation.py`、`CheckConfigRegistry.py`、`CheckDomainDeps.py`、`CheckVueParadigm.py`、`CheckUiConventions.py`、`CheckVersionConsistency.py`）与 `Scripts/tests/test_maintenance_gates.py`
   - 后端：`check_app_import.py` 与 `uv run pytest -q`
   - 前端：`check:basemap-catalog`、`check:layer-definitions`、`shaders:check`、`typecheck`、`eslint src --max-warnings=0`、`vitest run`、`npm run build`
   - HF Space 平台红线扫描（仅允许已知 `maxRayDistance` 误报）与 `deploy/.env` 基线核验。

---

## 二、现状、根因与影响模块分析

- **后端核心、认证与部署**：
  - `monitor.py:stream_logs` 缺 `request: Request` 导致 HF 日志流直接 `NameError`；本地流缺断连检查与 keep-alive，且存在日志重复广播。
  - `deploy/Dockerfile` 切回 `USER root` 后未切回 `USER user`；`deploy/nginx.conf` `client_max_body_size 64m` 拦截 64–100MB GeoTIFF，`/assets/`/`/`/`/index.html` 丢失安全响应头，存在死 `/fontawesome/` 与死瓦片代理缓存配置。
  - `location.py` 缺 `HTTPException, status` 导入且 `track_visit` 游客 `quota_subject` 口径错位。
  - 认证链路：`verification.py` 每日发码上限被过期清理与 `used=0` 条件绕过，且 `is_email_verified_for_purpose` 未 UTF-8 编码导致非 ASCII 500；`throttle.py` `_buckets` 永久泄漏；`guest_token.py` 限频上限可被 600s 绕过且归档丢失地理字段；游客续签 `sessions.username` 与规范名失配且 `last_seen_at` 永不刷新；多处将瞬态 DB 故障误报为 401；`quota.py` 预扣失败误清零剩余额度；`db.py` 存活探测与恢复激活存在锁外竞态。
  - 可观测/统计/代理：`api_management.py` 模型统计截断、分页总数返回页长、`DATE()` 时区偏移、`LIKE` 未转义；`admin.py` 未知表 500、删非游客会话未归档踢线；`statistics.py` 硬编码 4h、O(M×S) 哈希与缺索引；多处 `async def` 同步读写 SQLite 与重复创建 `httpx.AsyncClient`；CGNAT `100.64.0.0/10` 漏判与 IPv6 `%zone` URL 插值。
- **后端计算、空间、CRS、下载与 Agent**：
  - `model3d_engine.py` 节点 DAG 缺全局 `visited` 守卫，644B 畸形 GLB 即可 $O(2^N)$ 冻结事件循环（31s）；隐式根节点重访、`cos(lat)` 非 3857 误乘。
  - `aggregation.py` 平顶 Hexbin 水平/垂直错位重叠 25% 且存在未覆盖漏格；`convex_hull.py` 误用 `unary_union`；`overlay`/`buffer`/`utils` 向量化与顶点计数可优化。
  - `vector_engine.py` 在 `_project_coords` Y 轴翻转之前调用 `orient()` 导致 RFC 7946 外环全为顺时针。
  - `crs_service.py` 未限输入像素与波段数（压缩炸弹）、`_resolve_datum_shift` 忽略 `inv` 与多步 Helmert、RGBA 重投影误写 1-bit `per_dataset` 掩膜、`4326→3857` 极区塌缩。
  - `agent_chat/upstream.py` 流式解析在字符串 error / `delta: null` / 非 dict chunk 上崩溃且缓冲区无上限，`default-proxy/stream` 无 `tools` 仍传 `tool_choice="auto"`，个人 Key 污染全局模型缓存，取消断连时日志写入未 `shield`。
  - `tiles/download` 无 `MAX_DOWNLOAD_TILES` 上限、单瓦片无字节上限、坏瓦片抛异常中断整批且泄漏任务、取消与完成竞态、SQLite 缺 WAL/busy_timeout、512×512 覆盖邻瓦片、`clip_geotiff_to_bbox` 整图读入内存。
  - `tiles/georef` 同步重计算阻塞事件循环，`_probe_zoom_valid` 误拒纯色海面/沙漠瓦片。
- **前端核心、构建、路由与首屏**：
  - `router/index.ts` 用未重置的 `isInitialGisLoadComplete` 跳过 `/home` 鉴权（登出/过期后回退绕过登录）。
  - `vite.config.ts` 未合并 `process.env.VITE_*`，导致 `build:webgis-dev`/`build:webgis`/`build:posit` 静默输出 `./`。
  - `LandingView.ts` `statDisplay` 初始为空导致 `prefers-reduced-motion` 下显示 `undefined+`。
  - `openGeorefPanel`/`toggleWeatherBoardMode` 绕过 `setMapView(MAP_VIEW_OL)`；6 个 API 模块漏传 Axios `silent: true`；`useAuthVerificationFlows` 中文超时恒为 `false` 且错误弹窗易出现 `[object Object]`；`/home` 启动存在重复请求风暴；`GlobalLoading.ts` 误将 56KB CRS 预置/确认模块打入入口包。
- **前端 `domains/common`**：
  - `dataDispatcher.ts` 将预解析 GeoJSON 对象按 `.csv`/`.txt` 后缀重判导致 CSV/TXT/WKT 上传 100% 失败。
  - `useMarkdownRenderer.ts` 在 `DOMPurify.sanitize()` 之后替换 KaTeX 占位符存在属性逃逸 XSS 且 catch 未转义，且未屏蔽代码块导致 `$HOME` 破坏、静态导入 18 个 highlight.js 语言包。
  - `wms/getFeatureInfo.ts` WMS 1.3.0 + EPSG:4326 错误对调 `I`/`J` 像素坐标。
  - 暂存区：`useMessage.ts` `flushQueue` 漏 `strictDuration` 豁免、`clearAll` 未结算 `onClose`、`Message.ts` 缺双击防重、`LayerPropertiesDialog.ts` 双重 Esc 监听、`useUserLocation.ts` IP 范围缺 GCJ 转换与卸载取消。
  - `AgentExecutor.stripToolCallBlocks` 误删正常 JSON 代码块；Jenks 断档 off-by-one；`TOCPanel` 外部数据集绕过 `setExternalDataset`；WKT 导出丢圆且错挂注释；`webglRasterRenderer` 无浮点纹理必黑；`dbfParser`/`tabularParser`/`crs-engine` 等多处解析缺陷。
- **前端 `domains/ol`**：
  - `wmtsSource.ts`/`xyzSource.ts` 3857 原点正负号错误（`+20037508`）与 4326 分辨率放大 256 倍。
  - `styleGroup` (`ol/layer/Group`) 在刷新/校验/熔断/释放/卷帘下全面故障。
  - `useRouteRendering.ts` 路径注册冻结动态高亮样式且破坏后续路径。
  - 暂存区：`syncUserLocationManagedLayer` 逆地理延迟返回复活已删空图层。
  - `originalStylesByFeature` 永久泄漏、`removeUserLayer` 与 `useMapBootstrap` 卸载未释放 WebGL 层与 `olRemoteServiceAdapter`、`useMapEventHandlers` 失效 `postrender` 逐帧空跑、`refreshAllBasemapSourcesForHD` 误拉 ~110 个隐藏底图、`buildLabelOnlyStyle` 无缓存、多处监听/竞态与 `multiWorld` 越界经度。
- **前端 `domains/cesium`**：
  - `kmlLoader.ts` 直接 `import { transform } from 'ol/proj'`（跨域违规）。
  - `Wind2D`/`index.mjs` 双重销毁崩溃并泄漏全屏 Framebuffer/Texture/VAO。
  - `rasterHeightMesh.ts` `Uint16Array` 溢出、南北翻转、1px 除零 NaN。
  - `customIonLayer.ts` 直接把 `Promise` 赋给 `viewer.scene.terrainProvider`。
  - `basemapProviderFactory.ts` 丢弃 `normalizeSubdomainRange` 转换后的 URL。
  - `decodeWorkerPool.ts` 销毁不 reject Promise 且残留空数组导致重造泄漏 Worker。
  - `FirstPersonFlyController`/`useShallowWater`/`usePlayerController`/`planar-route`/`fluid-simulation`/`useCesiumCameraEnhanced`/`useCesiumHeightSampler`/`CesiumToolPanel`/`tilesetTerrainFit`/`cloud`/批量 `suspendEvents()` 等大量泄漏、竞态与逐帧分配。

---

## 三、选定方案与分阶段实施计划

- **Phase 1**：后端核心、认证、安全、部署、SQLite 索引、写穿缓存与 HTTP 连接池（`monitor.py`, `app.py`, `Dockerfile`, `nginx.conf`, `location.py`, `time_utils.py`, `net_guard.py`, `auth/*`, `system_config.py`, `api_keys_management.py`, `historical_imagery.py`, `api_management.py`, `admin.py`, `statistics.py`, `realtime_stats.py`, `webhook.py`, `catalog.py`）。
- **Phase 2**：后端计算、空间、CRS、下载、georef 与 Agent 流式（`model3d_engine.py`, `vector_engine.py`, `georef/{router,georef_engine}.py`, `spatial/*`, `crs_service.py`, `api/crs.py`, `agent_chat/*`, `tiles/download/*`, `tiles/infra/*`）。
- **Phase 3**：前端基线修复（`largeImportWork.test.ts`）、路由鉴权、构建 env、LandingView、API 静默与取消、i18n、启动请求风暴与入口包瘦身。
- **Phase 4**：`domains/common` P0/P1/暂存区修复、Markdown 拆分与 XSS 修复、性能与去重。
- **Phase 5**：`domains/ol` P0/P1/暂存区修复、WebGL/适配器销毁、样式缓存、死代码清理与表达式拆分。
- **Phase 6**：`domains/cesium` P0/P1 修复、Worker/GPU/生命周期安全、批量 `suspendEvents()` 与逐帧零分配优化。
- **Phase 7**：清理已验证零引用死文件（11 个）、移除确认无用依赖、收紧 UI 硬编码 hex 基线并同步三大结构文档。
- **Phase 8**：编写前后端专项回归测试，跑全套门禁/测试/构建/红线扫描并回填实测量化结果。

---

## 四、实际改动清单与验证结果

### 4.1 分批改动清单（原隔离 worktree 批次提交对象留存于本地，现已整合暂存至 `1ca83cad1` 之上并归并至 `V3.7.47`，未 `git push`）

1. **检查点 `75730e91f`（前半程：后端 + 前端核心 + `domains/common` P0/P1 + `domains/ol` P0-1）**：
   - 后端 Phase 1 + Phase 2：安全/认证/限流/配额/统计/代理/空间/CRS/下载/georef（含 `export_png` 线程池化）/Agent SSE 流式解析修复与性能治理。
   - 前端核心与构建：`router/index.ts` 登出/过期重置鉴权、`vite.config.ts` 合并 `process.env.VITE_*`、`LandingView.ts` `statDisplay` 初始值、`openGeorefPanel`/`toggleWeatherBoardMode` 走 `setMapView`、6 个 API 模块补齐 Axios `silent: true` 与 `isAbortOrCancelError`、i18n 与启动重复请求治理、`GlobalLoading.ts` 入口包解耦、`largeImportWork.test.ts` 基线修复。
   - `domains/common` 绝大部分 P0/P1/暂存区修复；`domains/ol` P0-1（`wmtsSource.ts`/`xyzSource.ts` 原点与 EPSG:4326 分辨率）。
2. **`wt-common` → `1216ffeab`（合入 `9f63608d9`，23 文件 `+195/-225`）+ 主工作区补漏**：
   - 修复 `useMarkdownRenderer.ts` `looksLikeHtml` 正则触发的 `CheckUiConventions.py` `inline_svg` 假回退（`13 → 12`）。
   - 补齐 `BuildingFetchPanel` / `GeorefStudio` 卸载取消与守卫、`useAdminTable` 清 `searchTimer`、`useRealtimeStats` 轮询 `fetchedAt` 提前打点 + `PresenceVerificationModal` 700ms 成功态、`htmlAttributes` 表头跳过与嵌套对象序列化、`remoteServices` `safeDecodeURIComponent`、`usePresentationEditor` `Number.isFinite`、`personalConfig` `loadModelsSeq` 序守卫、`archiveProcessor`/`decompressFile`/`dataDispatcher` 嵌套深度与解压总量上限及 `useGisLoader` 解压后大文件确认、剩余 6 处下载统一到 `browserDownload.ts`、`useChatStore` 清理 0 调用 `toolCallHistory` 死代码、`useTOCStore` 大数组 `markRaw`、主工作区补齐 `useAmapBuildingFetch.ts:startVectorFetch` 局部 `AbortController` 守卫；修复 `AgentExecutor.ts:262` `const` ESLint 问题。
   - *说明*：`portrayal/documents.ts` 稀疏覆盖 `nearDistance < farDistance` 校验未改，因 `tests/portrayal/cesiumPresentation.test.ts` 显式断言 `mergePresentation()` 允许并由 `applyCesiumEntityPresentation()` 以 `APPLY_FAILED` 拒绝。
3. **`wt-ol` → `3090bfb0c`（合入 `c70bf5c74`，61 文件 `+1248/-1202`）**：
   - 完成 `styleGroup`（`ol/layer/Group`）全链路（刷新/容灾校验/异步取消与子源释放/卷帘叶层挂载）、路线动态样式保留与禁编辑、`syncUserLocationManagedLayer` `metadataOnly` 守卫与 `Circle` 离散化、`originalStylesByFeature` 泄漏清理、WebGL/`olRemoteServiceAdapter`/`mapInstance`/`extentOverlay` 销毁、`useLayerControlHandlers` 销毁与工具互斥、`tileGridOverlay` `reset` vs `dispose`、栅格点击排序/删 `willReadFrequently`/passive `touchmove`、WebGL 高亮刷新、`buildLabelOnlyStyle` 等样式缓存与 `markRaw`、`DistrictManager`、`useDrawMeasure`、`useMapUIEventHandlers`、`refreshAllBasemapSourcesForHD`、`vectorTileStyleAdapter`、`useBasemapSwipe`、`multiWorld` 经度归一化、`attributeTableCsv` 复用 `browserDownload` 及死代码清理（保留 `createSelectionHighlightStyle` 与 `onCesiumOverlayToggle` 因单测/模板在用）。
4. **`wt-cesium` → `c8998429f`（合入 `60a35cfb0`，98 文件 `+2248/-1138`，含新增 `utils/viewerGuard.ts`）**：
   - 移除 `kmlLoader.ts` 的 `ol/proj` 依赖实现域隔离零违规；修复 `Wind2D`/`index.mjs` 双重销毁与 VAO 泄漏、`rasterHeightMesh` `Uint32Array`/南北翻转/1px 守卫、`customIonLayer` `await` 地形与矩阵序、`basemapProviderFactory` `normalizedUrl`、`DecodeWorkerPool` 销毁 reject 与防重建；修复 `route-fly`/`exportFormat`、`shallow-water`、`player-controller`、`planar-route`、`fluid-simulation`、`useCesiumCameraEnhanced`、`useCesiumHeightSampler`、`CesiumToolPanel` `'data'` 白名单、`useCesiumBootstrap`/`NavigationViewModel`、`terrainManager`、`tilesetTerrainFit`、`useCesiumCrsRedeclare`、`arcgisIdentify`/`overlayTilesets`/`tdtOverlays`、体积云销毁守卫与逐帧缓冲复用（未动 `0.20` 覆盖率参数）、`dataSourceLifecycle`/`cesiumLayers`、`useCesiumDrawMeasure`/`drawHandleRegistry`/`drawMeasureCalc` 及 9 处批量 `entities.suspendEvents()`/`resumeEvents()`。
   - *说明*：`useCesiumModelManager.addModel()` TOC 注册与 `useCesiumInteractions.ts` 悬停 `scene.pick` 暂保持原状以避免改变既有容器/UX 契约。
5. **主工作区统一收口**：
   - 删除 11 个零引用死文件（`common/app/home/*` 4 个、`planar-route/utils/frustum.ts`、`planar-route/wpml/{constants,types}.ts`、`layer-tree/actions/exportService.ts`、`api/ipLocation.ts`、`ol/composables/useTileSourceFactory.ts`、`assets/logo.svg`）并移除空目录与失效 re-export（保留 `frontend/stats.html`）。
   - 移除 `backend/pyproject.toml` 中 `pandas`/`pytz`/`python-dotenv`（`uv lock && uv sync` 卸载 `pandas`/`python-dateutil`/`pytz`/`six`）；移除 `frontend/package.json` 中 `protobufjs`/`@loaders.gl/draco` 及 `allowScripts["protobufjs@7.6.5"]` 并同步更新 `package-lock.json`。
   - 清理 `backend/domains/tiles/infra/http_headers.py` 的 UTF-8 BOM（恢复 `CheckConfigRegistry.py` 全绿）。
   - 常规 UI 硬编码十六进制色值替换为主题令牌（保留图表/罗盘/品牌商标/霓虹艺术页/色板），并执行 `CheckUiConventions.py --update`。
   - 新增回归测试：`backend/tests/test_fullstack_audit_20261224.py`（11 用例）与 `frontend/tests/audit/fullstackAudit20261224.test.ts`（12 用例）；同步更新 `Docs/Guide/frontend-structure.md` 与 `Docs/Guide/backend-structure.md`。

### 4.2 关键量化前后对比

| 指标 | 基线（审计报告 / 检查点前） | 收口实测 | 变化 |
| --- | ---: | ---: | --- |
| 入口 JS `dist/assets/index-*.js` | 180.8 kB（检查点约 185 kB） | 177.72 kB（gzip 59.42 kB） | ↓ |
| 入口 CSS `dist/assets/index-*.css` | 120.0 kB | 62.99 kB（zlib gzip 12.14 kB） | ↓ -47.5% |
| UI 门禁 `hardcoded_hex` | 503 | 435 | ↓ -68 |
| UI 门禁 `inline_svg` | 12（检查点曾误报 13） | 12 | = 基线恢复 |
| 后端 `pytest` 通过数 | 625 | 636（+11 体检回归） | 0 失败 |
| 前端 `vitest` 通过数 | 146 文件 / 1026（基线曾 1 例失败） | 147 文件 / 1038（+12 体检回归） | 0 失败 |

### 4.3 自动化已验证（均在最终编辑后实测通过）

- **7 项仓库门禁 + 维护单测**：
  - `python Scripts/CheckStructureTree.py --quiet` → 通过（909 / 909，漏 0 / 幽灵 0）
  - `python Scripts/CheckDocumentation.py --quiet` → 通过（后端 148 / 148，TODO 46 / 0）
  - `python Scripts/CheckConfigRegistry.py -q` → 通过（移除 `http_headers.py` BOM 后 0 违规）
  - `python Scripts/CheckDomainDeps.py frontend/src` → 通过（`common->ol: 0`、`common->cesium: 0`、`cesium->ol: 0`、`ol->cesium: 0`，`TOTAL: 0`）
  - `python Scripts/CheckVueParadigm.py frontend/src` → 通过（89 个范式化组件全过）
  - `python Scripts/CheckUiConventions.py` → 通过（`z_index 0/0`、`select 0/0`、`inline_svg 12/12`、`hardcoded_hex 435/435`）
  - `python Scripts/CheckVersionConsistency.py` → 通过（`V3.7.46`）
  - `python -m pytest Scripts/tests/test_maintenance_gates.py -q` → `13 passed, 11 subtests passed in 1.26s`
- **后端**：
  - `uv run python scripts/check_app_import.py` → 通过（141 条路由，无 `/proxy/*` 与 `/tiles/*` 中转）
  - `uv run pytest -q -p no:cacheprovider` → `636 passed, 2 warnings, 24 subtests passed in 7.36s`
- **前端**：
  - `npm run check:basemap-catalog` → 通过（294 presets，20 AMAP + 30 Google，28 recommended）
  - `npm run check:layer-definitions` → 通过（309 definitions，orders 1..309）
  - `npm run shaders:check` → 通过（5 个 shader bundle 与 public 镜像一致）
  - `npm run typecheck` → 通过（0 错）
  - `npx eslint src --max-warnings=0` → 通过（0 错 0 警告）
  - `npx vitest run` → `Test Files 147 passed (147)`、`Tests 1038 passed (1038)`（10.24s）
  - `npm run build` → 通过（10.61s；`index-Dh0XShFu.js` 177.72 kB、`index-DfUiayVj.css` 62.99 kB）
- **HF Space 平台红线与环境基线**：
  - 禁词扫描：`REDLINE TOTAL=40 NON_RAY=0`（全部命中已知误报 `maxRayDistance` / `maxRayDist`）
  - `deploy/.env`：`git diff 87c7970d4 -- deploy/.env` 为空（`ENV_DIFF_LEN=0`），无开放代理/零限流项

### 4.4 需真机 / 手动复验

- 真实浏览器 / 移动端（iOS Safari、Android Chrome）下 IP/GPS 3s 确认弹窗交互、切换 2D↔3D 并发取消、下载与属性表 CSV 大文件落盘。
- 真实 WebGL2 环境下：`styleGroup` 矢量瓦片底图切换/卷帘/熔断、GeoTIFF 无 `OES_texture_float` 回退与 300×300+ 高程网格起伏方向、Wind2D / 体积云 / 浅水 / 流体 / 第一人称漫游 / 玩家漫游反复启停与显存释放。
- 线上部署前核验：`build:webgis-dev` / `build:webgis` 子路径产物 `base` 路径与 Docker 非 root 运行权限（`deploy/Dockerfile`）、Nginx 100MB GeoTIFF 上传与安全响应头。
- 后续独立重构项（本批未强拆）：`useCesiumModelManager.addModel()` 接入 TOC、超过 600 行的超大型组件/模块拆分、`sass-embedded` 单文件迁移及 `frontend/stats.html` / `PROXY_*` 待决策项。
