# V3.7.47 暂存区 Code Review 全量修复与版本归并

- **日期与时间**：2026-12-24 23:16（Asia/Shanghai）
- **基线版本**：`V3.7.46`（HEAD `1ca83cad1`）→ 归并目标版本：**`V3.7.47`**
- **执行约束**：严格不执行 `git push` 及远端写操作；保留暂存区全部既有有效改动；采用互不重叠文件域的并行子代理执行修复并统一收口验证。

---

## 一、任务目标与验收标准

1. 修复 V3.7.47 暂存区 408 文件并行 Code Review 中确认的全部 **P0（1 项）**、**P1（11 项，含版本号升至 `V3.7.47`）**、**P2（36 项）** 与可执行 **Note**（含魔数/类型守卫、注释清理与测试补强）。
2. 将暂存区全部改动统一归并为正式版本 **`V3.7.47`**：同步根 `README.md` 三处（版本演进表恒定 3 行：`V3.7.47` / `V3.7.46` / `V3.7.45`）、`Docs/Guide/CHANGELOG.md` 顶部条目及 `Docs/Guide/project-structure.md` 的 `2026-12-24` 日志索引（补齐 7 篇既有日志与本日志）。
3. 补齐对应前后端回归测试，确保修复可自动化验证。
4. 最终编辑后全绿通过：
   - 7 项仓库一致性门禁（`CheckStructureTree.py`、`CheckDocumentation.py`、`CheckConfigRegistry.py`、`CheckDomainDeps.py`、`CheckVueParadigm.py`、`CheckUiConventions.py`、`CheckVersionConsistency.py`）
   - 后端：`uv run python scripts/check_app_import.py` 与 `uv run pytest -q`
   - 前端：`npm run check:basemap-catalog`、`npm run check:layer-definitions`、`npm run shaders:check`、`npm run typecheck`、`npx eslint src --max-warnings=0`、`npx vitest run`、`npm run build`
   - HF Space 平台红线检查与 `deploy/.env` 基线核验。

---

## 二、分层修复方案（按互不重叠文件域并行执行）

### 批次 A：后端核心、认证、统计、代理、CRS（`backend/api/{admin,statistics,monitor,crs,location}.py`、`backend/services/ip_geo.py`、`backend/core/crs_service.py`、`backend/api/auth/{db,email_avatar,turnstile,password}.py`、`backend/app.py`）
- **[P0]** `admin.py`：`_archive_and_delete_sessions_sync` 改用 `built["sql"]` / `built["values"]`，并捕获 `sqlite3.IntegrityError`/`OperationalError` 映射为 409/400。
- **[P1]** `statistics.py`：`admin_list_visit_events` 与 `_list_visit_tracking_events_sync` 共享 `_build_visit_events_where(...)`，统一 `username = ?` 与 `_normalize_coord_source` / `_normalize_geo_permission`。
- **[P1]** `ip_geo.py`：`singleflight` 增加 `except asyncio.CancelledError:`（`future.cancel()` 后重抛），避免 leader 取消后等待者永久挂起；`clear_cache()` 清空 `_neg_cache`。
- **[P1]** `statistics.py`：`SupabaseClient` 消除每请求泄漏的惰性 `_client`（恢复 `async with httpx.AsyncClient(...)` 或共享生命周期关闭）。
- **[P2]** `email_avatar.py` & `turnstile.py`：模块级 `httpx.AsyncClient` 绑定创建事件循环，并提供 async close 在 `app.py` lifespan shutdown 关闭。
- **[P2]** `admin.py`：修改/删除 `system_config`、`api_keys`、`api_key_backups` 后调用 `invalidate_system_config_cache()` / `invalidate_api_key_cache()`；`_update_admin_contact_sync` 复用 `_set_system_config_value_sync`。
- **[P2]** `crs_service.py`：`_HELMERT_STEP_RE` 兼容 `proj=helmert` 前/中/后的 `\+?inv`。
- **[P2]** `monitor.py`：收紧 stdout 去重正则为 `_SeqFormatter` 时间戳完整前缀，避免误丢普通 `[123456] ...` 日志。
- **[P2]** `auth/db.py`：明确记录并校验锁序不变量（`_recovery_lock` 先于 `_db_access_lock`，`with _db_connection():` 禁止嵌套重入）。
- **[Note]** `auth/password.py`：对 4 段 `pbkdf2_sha256` 的迭代次数增加合理上限防篡改行卡死线程；`api/crs.py` 413 早退关闭上传文件；`backend/api/location.py` 在返回 `extent` 时显式携带 `coordSystem`。

### 批次 B：后端引擎、Agent、空间、下载、配准与回归测试（`backend/api/agent_chat/`、`backend/api/spatial/`、`backend/domains/tiles/`、`backend/tests/test_fullstack_audit_20261224.py`）
- **[P2]** `georef_engine.py`：`_probe_zoom_valid` 拒绝全透明（alpha max = 0，含透明 `P` 模式）空瓦片。
- **[P2]** `georef/router.py`：`content_type` 去参数后，无论 `content_type` 为何均执行 `_has_valid_image_magic(image_bytes)`。
- **[P2]** `download.py`：`except asyncio.CancelledError:` 使用强引用 Task + `asyncio.shield` 保障状态更新与配额退还完成；`finally` 清理 `_cancelled_tasks`。
- **[P2]** `download.py`：`update_task` 完成写入改为条件更新（不覆盖 `cancelled`/`failed`/`expired`），消除 cancel-vs-complete 竞态。
- **[P2]** `agent_chat/routes.py`：3 处 `asyncio.shield(_record_agent_call_safe(...))` 改用显式 Task 注册进 `_BACKGROUND_TASKS`（`done_callback` 清理）。
- **[P2]** `agent_chat/upstream.py`：非 SSE 缓冲按 UTF-8 字节计数，超限置 `non_sse_truncated` 并显式报错而非静默截断 JSON。
- **[P2]** `tile_engine.py`：非 `uint8` 多波段数组缩放改用逐波段 `Image.fromarray(data[i])`，避免 `TypeError`。
- **[P2]** `buffer.py` & `multi_ring_buffer.py`：恢复 `quad_segs=64` 与原 `resolution=64` 几何精度等价（保留性能与行为一致），并补充 `math.isfinite` 校验。
- **[P2]** `model3d_engine.py`：用 `pyproj.CRS.from_user_input` 判断 EPSG:3857（覆盖 `900913`/`urn:ogc:...`/WKT）以决定 `cos(lat)` 缩放。
- **[Note]** `agent_chat/db.py` & `routes.py`：支持 `extra_body: null` 显式清空，并补齐 `update_agent_user_config` 的 `data.effective` 字段（`top_p`/`extra_body`）。
- **[Test]** 强化 `test_fullstack_audit_20261224.py`（补 `admin` 删除 `sessions`、`statistics` COUNT 语义一致、`ip_geo` 取消、`georef_engine` 透明瓦片、`download` 取消退额/竞态、`buffer`/`multi_ring_buffer`、真实 payload `tool_choice` 断言）。

### 批次 C：前端核心 API、配置、应用层与测试（`frontend/src/api/`、`frontend/src/app/`、`frontend/vite.config.ts`、`frontend/tests/`）
- **[P1]** `api/backend/agent.ts`：`clearTimeout(timeoutId)` 与 `removeEventListener('abort', onExternalAbort)` 移入 SSE 流读取 `finally` 块，并在读取异常中将 `timedOut` 转为 `status = 408`；同时在 `onExternalAbort` 中取消 `reader`。
- **[P1]** `api/backend/agent.ts`：402 解析回退 `j?.message`、展开 `quotaPayload` 本体（保留 `limit/used/remaining/role`），并在请求前捕获 `getQuotaSnapshotGeneration()` 传入 `setCachedQuotaSnapshot`。
- **[P2]** `api/backend/runtime.ts`：增加并发序列号/promise 归属守卫，防止 `force: true` 与旧请求竞态回写旧缓存。
- **[P2]** `RegisterView.ts` & `useGoogleOneTapAuth.ts`：429（`error?.isUpstreamRateLimited`）补齐 toast 提示。
- **[P2]** `api/backend/agent.ts`：`apiAgentUpdateUserConfig` 改为 `payload.xxx !== undefined`，避免显式 `undefined` 误清空字段。
- **[P2]** `frontend/vite.config.ts`：`mergeProcessViteEnv` 跳过空字符串 `""` 覆盖文件默认值。
- **[Note]** `api/backend/client.ts` 复用 `isAbortOrCancelError`；`api/quotaNotice.ts` 直接读 `useLocale().language`；`HomeView.vue` 对齐 `@set-layer-color-ramp` 缩进。

### 批次 D：前端 `domains/common`（`useUserLocation.ts`、`webglRasterRenderer.ts`、`Message.ts`、`classification.ts`、`usePresentationEditor.ts`、`rasterColorRamp.ts`、`decompressFile.ts`、`decompressor.ts`、`archiveProcessor.ts`、`useMarkdownRenderer.ts`、`AgentExecutor.ts`、`TOCStyleTab.vue`）
- **[P1]** `useUserLocation.ts`（含 `autoLocationMark.ts` 如涉及）：抽取 `normalizeIpExtentToWgs84(extent, coordSystem)`，统一按 `coordSystem === 'gcj02'` 判断，避免二次纠偏。
- **[P1]** `useUserLocation.ts`：将 `activeLocateController` 移入 composable 实例作用域，防止多实例卸载误杀。
- **[P1]** `webglRasterRenderer.ts`：无浮点纹理回退时处理非有限极值与 `max === min` 常量波段（尤其不透明 alpha=255 不坍缩为 0）。
- **[P2]** `Message.ts`：关闭收缩动画期（`isCollapsing`）不回退显示完整 `msg.duration`。
- **[P2]** `classification.ts` & `usePresentationEditor.ts`：保留/还原布尔唯一值类型，修复 `countRuleMatches` 与 `literal()` 匹配为 0；消除 `defaultRuleColorDirty` 粘性状态并在 `clearRules` 重置，对齐 UI 默认色展示与实际 `defaultSymbol` 语义。
- **[P2]** `classification.ts`：`computeJenksBreaks` 对输入减去首项偏移（或 Welford 递推），消除大偏移小方差数值的灾难性相消。
- **[P2]** `rasterColorRamp.ts`：`GRAYSCALE_KEYWORD_RE`（至少含显式 `hillshade`/`gray`/`grey`/`黑白`/`灰度`/`全色`/`锁眼`）优先于 `ELEVATION_KEYWORD_RE`；补全 `kh-4a`/`kh-4b`、`dem30m` 匹配；`sampleRasterRampRgb` 增加 `!Number.isFinite(t)` 守卫。
- **[P2]** `decompressFile.ts` / `decompressor.ts` / `archiveProcessor.ts`：解压前先预检声明的 `uncompressedSize` 剩余预算（保留解压后实测兜底），统一嵌套深度上限常量。
- **[P2]** `useMarkdownRenderer.ts`：流式未闭合 ```` ``` ```` 遮蔽、占位符碰撞防护、移除死分支 `if (mapped === 'html')`、加固非 DOM 兜底切分逻辑。
- **[P2]** `AgentExecutor.ts`：`stripToolCallBlocks` 未闭合 `{` 时推进 `cursor = openIdx + 1` 而非 `break`，并兼容顶层工具调用 JSON 数组避免残留 `[, ]`。
- **[P2]** `TOCStyleTab.vue`：`@media (pointer: coarse)` 下 `.swatch-picker` 扩至 ≥40px 触屏热区，替换 `.mode-pill:hover` 硬编码 `rgba(255, 255, 255, 0.55)`。

### 批次 E：前端 `domains/ol`（`nonGeorefTiffLayer.ts`、`rasterLayerFactory.ts`、`RoutePlannerPanel.ts`、`useDrawingFeatureStyle.ts`、`useMapSwipe.ts`）
- **[P1]** `nonGeorefTiffLayer.ts`：增加 `disposed` 标志与 `redrawSeq += 1`，修复卸载期异步重绘泄漏 Blob URL；换源时调用 `prevSource?.dispose?.()`。
- **[P2]** `nonGeorefTiffLayer.ts`：向 `createRasterSampler` 与 `createExtentRasterSampler` 传入 `alphaBandIndex`。
- **[P2]** `nonGeorefTiffLayer.ts`：`applyRasterNodata` / `applyRasterColorRamp` 在异步重绘失败时回滚状态。
- **[P2]** `RoutePlannerPanel.ts`：区分 15s 超时与主动取消，超时时提示错误并更新 `debug.status = 'error'`。
- **[P2]** `useDrawingFeatureStyle.ts`：`createBattleArrowStyle` 增加 `geometry !== cachedGeometry` 校验。
- **[P2]** `useMapSwipe.ts`：监听 `LayerGroup` 集合 `add`/`remove` 事件以动态挂载/卸载异步 `styleGroup` 叶层卷帘裁切。
- **[Note]** `nonGeorefTiffLayer.ts` & `rasterLayerFactory.ts`：`readPhotometricInterpretation` 防止 `Number('')`/`Number([])` 误转为 `0`。

### 批次 F：前端 `domains/cesium`（`dataSourceLifecycle.ts`、`ThreeGeospatialPipeline.ts`、`kmlLoader.ts`、`rasterHeightMesh.ts`、`customIonLayer.ts`、`basemapProviderFactory.ts`、`modules/player-controller/index.ts`）
- **[P1]** `dataSourceLifecycle.ts`：`clearAllDataSources` 开头 `if (!viewer)` 改为 `if (!isViewerAlive(viewer))`（统一走 `revokeBlobUrl`），移除 L177-192 重复清理块。
- **[P2]** `ThreeGeospatialPipeline.ts`：`_taaUpdateVP()` 首次捕获时将 `prevVP` 克隆为 `curVP`（或保持 `null`），避免重开 `temporalEnabled` 首帧喂入全零矩阵。
- **[P2]** `kmlLoader.ts`：使用 `crs-engine` 归一化后的 CRS 编码并将 `proj4(...)` 放入 `try/catch`。
- **[P2]** `rasterHeightMesh.ts`：最北行（`row === rows - 1`）对齐 `srcY = 0`，消除非整除高度 1px 偏移。
- **[P2]** `customIonLayer.ts`：`applyTerrain` 恢复分支前增加 `loadIdAtClear !== customIonTilesetLoadId || !isViewerAlive(...)` 守卫。
- **[Note]** `basemapProviderFactory.ts`：`descriptor.subdomains?.length ? descriptor.subdomains : rangeSubdomains`；清理 `player-controller/index.ts:9` 过期 `@loaders.gl/draco` 注释。

### 批次 G：部署注释、日志文档与 `V3.7.47` 版本归并
- `deploy/Dockerfile`：移除 L14、L36 过期 `/proxy/*`、`/tiles/*` 注释。
- `deploy/nginx.conf`：修正 L31-35 安全响应头作用域与瓦片段注释。
- `Docs/LLM_record/26-12/2026-12-24/2026-12-24-fullstack-deep-audit-quality-perf-refactor.md`：修正 L5 旧 Git 约束表述与 §4.1 当前暂存状态说明。
- `Docs/LLM_record/26-12/2026-12-24/2026-12-24-raster-color-ramp-grayscale.md`：更新状态并修正「13 条」→「14 条」。
- `Docs/Guide/project-structure.md`：补登 7 篇既有 `2026-12-24` 日志及本日志。
- `README.md`（三处 + 恒定 3 行版本演进表）与 `Docs/Guide/CHANGELOG.md`（新增 `V3.7.47` 条目）。

---

## 三、修复执行与验证结果

> 执行说明：7 个并行子代理中，后端引擎/Agent 与前端 `domains/common` 两批因额度耗尽中断，其已落地的部分经主对话逐项核对，缺口与回归由主对话补齐；并修复了修复引入的 3 项问题：`download.py` 改用 `update_task_if_active` 后同步更新 3 个下载单测的 monkeypatch、`kmlLoader.ts` 转换器类型、`decompressor.ts` JSZip `_data` 类型断言。

### Automated Verified（最后一次编辑后实跑通过）
- **7 项仓库门禁（全部 exit 0）**：`CheckVersionConsistency.py` → `OK V3.7.47 · README 三处 + CHANGELOG 一致，版本表 3 行`；`CheckStructureTree.py`（909/909，漏 0）、`CheckDocumentation.py`（148/148，TODO 46）、`CheckConfigRegistry.py`、`CheckDomainDeps.py`（`TOTAL: 0`）、`CheckVueParadigm.py`（89 个全过）、`CheckUiConventions.py`（`z-index 0 · select 0 · inline_svg 12 · hardcoded_hex 435`，持平基线）。
- **后端**：`uv run python scripts/check_app_import.py` → 通过（141 条路由，无 `/proxy/*`、`/tiles/*`）；`uv run pytest -q` → **647 passed, 3 warnings, 24 subtests passed**。
- **前端**：`check:basemap-catalog`（294 presets）、`check:layer-definitions`（309 definitions）、`shaders:check` 均通过；`npm run typecheck` 0 错；`npx eslint src --max-warnings=0` 退出 0；`npx vitest run` → **147 files / 1045 passed**；`npm run build` 退出 0（7.82s）。

### Needs Real-Device / Manual Verification
- 管理员后台删除 `sessions` 行（含游客）后踢线与归档；访问事件列表按用户名/来源筛选后分页总数。
- SSE 流式对话中途点击停止、402 额度耗尽提示文案；IP/GPS 3 秒确认移动与 WGS-84 IP 范围无二次纠偏。
- 无浮点纹理设备上带不透明 alpha 的 GeoTIFF；锁眼影像默认黑白与 TOC 色带切换；非地理参考 TIFF 卸载期间改 NoData。
- 异步 `styleGroup` 矢量瓦片底图卷帘、路线规划 15s 超时提示；Cesium 清空数据源与切换地形。

