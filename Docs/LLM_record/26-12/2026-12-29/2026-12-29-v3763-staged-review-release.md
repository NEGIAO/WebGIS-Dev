# V3.7.63 暂存区全量代码审查与发布记录

- **日期与时间**：2026-12-29 17:20 (+08:00)
- **目标版本**：`V3.7.63`
- **审查范围**：暂存区全部 212 个变更文件（包含 `remove-guest-feature-gates`、Phase 1–5 性能/加载/渲染/后端优化及 `.github/traffic.json`）
- **关联专题日志**：
  - [`2026-12-29-remove-guest-feature-gates.md`](2026-12-29-remove-guest-feature-gates.md)
  - [`2026-12-29-perf-ux-phase-1-home-waterfall-and-request-dedup.md`](2026-12-29-perf-ux-phase-1-home-waterfall-and-request-dedup.md)
  - [`2026-12-29-perf-ux-phase-2-cesium-render-and-engine-switch.md`](2026-12-29-perf-ux-phase-2-cesium-render-and-engine-switch.md)
  - [`2026-12-29-perf-ux-phase-3-bundle-css-and-assets-slim.md`](2026-12-29-perf-ux-phase-3-bundle-css-and-assets-slim.md)
  - [`2026-12-29-perf-ux-phase-4-ol-import-and-interaction-perf.md`](2026-12-29-perf-ux-phase-4-ol-import-and-interaction-perf.md)
  - [`2026-12-29-perf-ux-phase-5-backend-latency-sqlite-and-nginx.md`](2026-12-29-perf-ux-phase-5-backend-latency-sqlite-and-nginx.md)

## 1. 任务目标与验收标准

按仓库规范（`Docs/Force_command.md`）对 212 个暂存文件执行四路并行对抗式代码审查，修复全部确认的潜在 Bug，补齐回归测试，并将版本统一合并升至 **`V3.7.63`**。

验收标准：
1. 修复全部 4 路审查发现的 CRITICAL / HIGH / MEDIUM / LOW 真实缺陷（保持既有架构边界与永久锁定红线不动）。
2. 补齐针对性前后端回归测试，确保不弱化既有测试断言。
3. 同步 `README.md` 三处（简介行、恒定 3 行版本表、页脚）与 `Docs/Guide/CHANGELOG.md` 首条至 `V3.7.63`。
4. 全栈验证全绿：前端 `typecheck` / `eslint --max-warnings=0` / `vitest run` / `build`；后端 `check_app_import.py` / `-X importtime` / `uv run pytest -q`；全部 9 项 `Scripts/Check*.py` 门禁（含只读 `CheckBundleBudget.py`）与 HF Space 平台红线扫描。
5. 回填实测结果（严格区分 `Automated Verified` 与 `Needs Real-Device / Manual Verification`），输出可直接使用的本地 `V3.7.63` commit message（不执行 `git commit` / `git push`）。

## 2. 四路审查发现与根因汇总

### 2.1 后端核心、认证、统计、Agent 与 Nginx（Track 1）
1. **[CRITICAL] `backend/api/auth/dependencies.py`**：`_build_temporary_guest_session_async` 的 `ON CONFLICT(guest_uid) DO UPDATE` 分支使用 `cur.lastrowid`；线程复用 SQLite 连接时冲突更新不会重置 `lastrowid`，可能读到先前其他插入的陈旧 rowid，导致跨游客劫持 `sessions.username`。同时缺少旧表缺列 `OperationalError` 回退、内存 `sess["username"]` 规范化及 `display_name`/`avatar_index` 在新建/冲突/慢路径的回填。
2. **[HIGH] `backend/api/agent_chat/routes_models.py`**：`/models` singleflight 的 leader 被取消（`CancelledError`）时未 resolve `fut`，导致并发等待方永久挂起至网关超时；且等待方也会重复调度 `_cache_models_async`。
3. **[HIGH] `backend/api/statistics/online_mirror.py`**：单条与批量 `_batch_load_mirror_lookups_sync` 均未读取 `guest_identity_records.display_name`，覆盖了游客自定义昵称。
4. **[MEDIUM] `backend/api/statistics/online_mirror.py` & `backend/api/admin.py`**：脏缓存指纹剔除 `last_heartbeat_at`/`refreshed_at` 且无最大跳写周期，导致持续在线用户心跳冻结；管理端直改 `admin_online_presence` 未调用 `reset_online_mirror_cache()`。
5. **[MEDIUM] `backend/api/auth/db.py`**：1.5s 探活限频跳过外部已关闭连接检测，需在 `_SelfHealingConnection.close()` 标记 `_closed = True` 并在快路径立即重建。
6. **[MEDIUM] `backend/api/api_keys_management.py` & `backend/config/public.py`**：`_get_api_key_candidates_sync` 与 `_get_l2_feature_flags_sync` 回填缓存前未校验 `_api_key_cache_version`，存在并发写竞态毒化缓存。
7. **[LOW] `backend/api/auth/user.py` & `deploy/nginx.conf`**：`_purge_stale_guest_identities_sync` 删除关联偏好/配置需限定 `guest_` 前缀并按 500 分批；Nginx 4 个辅助代理块补 `proxy_set_header Host $host;`。

### 2.2 后端 GIS、瓦片下载、调度器与单测（Track 2）
1. **[HIGH] `backend/domains/tiles/download/task_scheduler.py`、`backend/services/historical_imagery.py`、`backend/app.py`**：异步调度句柄 `shutdown()` 后 `running` 仍可能为 `True`、跨事件循环复用失效任务、跨线程 `cancel()` 非线程安全且 `lifespan()` 未 `await` 取消完成。
2. **[MEDIUM] `backend/services/historical_imagery.py`**：每日 03:15 调度受单调/墙钟漂移或 03:14 启动影响可能同日 60s 内双触发，需记录 `last_sync_date` 并在唤醒后补足剩余等待。
3. **[MEDIUM] `backend/domains/tiles/download/download_task.py`**：`_dt_to_sql` 零微秒时省略 `.000000` 影响 SQLite 字符串字典序比较；`delete_expired_tasks_sync` 缺 `BEGIN IMMEDIATE` 防多 worker TOCTOU；`update_task*` 尊重显式传入 `updated_at`（或仅未传时默认当前时间）。
4. **[MEDIUM] `backend/domains/tiles/download/tile_engine.py`**：`_precheck_url_literal` 未对齐 `validate_outbound_url` 的全部控制字符、`ValueError`、`port`、`normalize_host` 与去 `#fragment` 规范化，且在 `_DOWNLOAD_ALLOW_PRIVATE_HOSTS=True` 时仍写入 `validated_hosts`。
5. **[MEDIUM] `backend/api/crs.py`**：Latin-1 上标数字 `Content-Length` 触发 `isdigit()`→`int()` 500、`chunked` 无 `Content-Length` 上传绕过前置 413 守卫、`test_crs_endpoints.py` 未覆盖纯 ASGI 类。
6. **[MEDIUM] 事件循环首次重库懒导入**：`api/crs.py`、`domains/tiles/georef/router.py`、`domains/tiles/download/tile_engine.py` 将 `CRSError`/`RasterioError`/`plan_export`/`VectorizeConfig`/`tile_range_to_raster_info` 首次导入下沉至 worker 线程。
7. **[LOW] `backend/tests/test_phase5_backend_perf.py`**：清理单测改为 patch `task_scheduler._get_task_ttl_minutes` 以脱离本地 DB。

### 2.3 前端应用壳、公共域与 OpenLayers（Track 3）
1. **[CRITICAL] `useCesiumSceneFacade.ts` & `useCesiumDataImport.ts`**：2D→3D 矢量直传 `{ content: geojsonObj, name }` 被 `importUserData`（仅读 `resources`）静默丢弃；且 `useCesiumDataImport.ts:488` 误把裸 `ArrayBuffer` 当作 GeoJSON 对象。
2. **[CRITICAL] `useMapBasemapInstances.ts`、`useRuntimeMapTokenPool.ts`、`useBasemapStateManagement.ts`、`useBasemapSwipe.ts`**：`applyRuntimeMapTokens` 原地 `splice` 不改数组引用与长度，导致 `configMapCache` 及 setup 期静态快照永久持有空/旧 Token。
3. **[CRITICAL] `useUserLayerStyleAndMeasure.ts` & `olPresentationBinding.ts`**：`features: null` 惰性化导致 `calcLayerGeometry` 把图层清空为 `[]`/`featureCount = 0`，并使 `olPresentationCapabilities` 生成空 `fields: []`。
4. **[CRITICAL] `MapContainer.ts`**：`layerList` 改 `shallowRef` 导致 `LayerControlPanel.vue` 显隐/拖拽排序/透明度原地修改失活，改回 `ref`。
5. **[HIGH] `useMapEventHandlers.ts`**：检查了不存在的属性名 `tileGridDebugLayer`/`isTileGridOverlay`，应为 `tileGridDebugOverlay`。
6. **[HIGH] `useStartupTaskScheduler.ts`**：`waitForCriticalTileReady` 在首张边角瓦片报错且 `inFlight === 0` 时过早撤除遮罩。
7. **[HIGH] `useMapBootstrap.ts`**：`canStartImmediately` 在 `resolveDefaultsWithBudget()` 前计算，可能竞态请求空 Token 默认底图。
8. **[HIGH] `main.ts`**：`scheduleRemotePreferencesSync()` 在未登录访问 `/register` 时消耗一次性标记，登录后不再拉取远端偏好。
9. **[MEDIUM/LOW]**：`FloatingAccountPanel.ts` 首次懒挂载双发请求与切换账号残留旧字段；`TurnstileWidget.ts` 裸 `fetch` 缺超时导致 `inflightTurnstileConfig` 永久锁死；`sharedGeolocation.ts` 忽视 `maximumAge: 0` 与挂起 Promise 毒化；`useLayerCrsRedeclare.ts` 缺异步序号与删层守卫；`useMapLayerAndRoutePipeline.ts` 捕获懒导入失败提示。

### 2.4 前端 Cesium 3D 与引擎切换（Track 4）
1. **[HIGH] `useHomeEngineSwitch.ts`**：直接打开 3D 斜视 URL 或后退恢复时被硬编码俯视 `targetView` 覆盖 `cv`/`heading`/`pitch`/`roll`；`waitForAgentMapViewReady('cesium')` 监听普通闭包变量导致冷切 3D 硬等 10s。
2. **[HIGH] `cesiumEntityCompiler.ts` & `cesiumPresentationBridge.ts`**：`symbol.strokeWidth = undefined` 使 `symbolsEqual` 误判全量面/点不相等；分帧首帧将截断 250 条 `sourceStyles` 写库且完成时不 `deps.commit`；`resetViewerBindings()` 未取消在途分帧 rAF 且 `step()` 缺销毁守卫。
3. **[HIGH] `useCesiumDataImport.ts` & `useCesiumLayerAdapter.ts`**：TOC 显隐切换未调用 `dynamicLeases.sync()`，导致时序 CZML 隐藏泄漏租约、重显动画冻结。
4. **[HIGH] `NavigationViewModel.ts` & `useCesiumBootstrap.ts`**：指南针迁至 `camera.changed` 但默认 `percentageChanged=0.5` 且缺 `moveEnd`，小角度旋转不更新航向。
5. **[HIGH] `useCesiumAtmosphereAndHud.ts`**：浅元组 watch 遗漏 3 个地面大气渐隐控制项，关掉渐隐后卡在关闭/变暗态，且 `cesiumReady` / `scheduleAtmosApply` 未补调 `updateGroundAtmosphereFade()`。
6. **[HIGH] `useCesiumBasemapSwitcher.ts` & `useCesiumLayers.ts`**：局部/空闲底图在 `tilesLoaded === true` 时误触发 5s 熔断且全站无重置入口导致 UI/URL/场景脱节。
7. **[MEDIUM/LOW]**：补齐 `useCesiumCompass`、`terrainManager`、`firstPersonFlyController`、`useCesiumLayerAdapter.resetTerrainFit` 的 `requestRender()`；`useCesiumInteractions` 3D Tileset 分支保留 `isNonInteractivePick` 守卫；`useCesiumToolModules` 修复 `immediate: true` TDZ；`kmlLoader` 区分 `null`/`undefined` 并防 Node 抛错；`useCesiumBootstrap` 隐藏态屏蔽 3D toast；`cesiumTimeSystem` 1992 年前跳过固定 UTC+8 快路径；`useCesiumCrsRedeclare` 动态导入纳入 `try/catch`。

## 3. 永久锁定红线核查

- `frontend/public/min-enhanced.js` 保持 `screenRecord: true`、`sendSpaPv: true`、`hashMode: true` 原样不变。
- `frontend/src/domains/ol/layer/composables/useTileHDRendering.ts` 默认 `true` 不变。
- `frontend/src/domains/cesium/composables/core/useCesiumBootstrap.ts` 保持 `debugShowFramesPerSecond = true` 生产常开。
- 不删 `frontend/public/demo/*`、不改 `frontend/vite.config.ts`、不跑 `CheckBundleBudget.py --update`、不执行 `git commit` / `git push`、保持 `PRAGMA synchronous=FULL` 与 HF Space 红线合规。

## 4. 方案要点

按 Track 1+2（后端）→ Track 3（前端公共/OL）→ Track 4（Cesium/切换）顺序最小化根因修复，保留全部既有 monkeypatch 接缝与文件行数门禁（非基线 `.py ≤ 850`、`.ts ≤ 700`）；修复完成后补齐回归测试、升级 `V3.7.63` 并运行全栈门禁。

## 5. 改动文件清单

- **后端核心 / 认证 / 统计 / Nginx（10 个）**：
  - `backend/api/auth/dependencies.py`、`backend/api/auth/db.py`、`backend/api/auth/user.py`
  - `backend/api/agent_chat/routes_models.py`、`backend/api/statistics/online_mirror.py`、`backend/api/admin.py`
  - `backend/api/api_keys_management.py`、`backend/config/public.py`、`backend/app.py`、`deploy/nginx.conf`
- **后端 GIS / 瓦片 / 调度（6 个）**：
  - `backend/api/crs.py`、`backend/domains/tiles/download/download_task.py`、`backend/domains/tiles/download/task_scheduler.py`
  - `backend/domains/tiles/download/tile_engine.py`、`backend/domains/tiles/georef/router.py`、`backend/services/historical_imagery.py`
- **前端公共域 / 应用壳 / OL（17 个）**：
  - `frontend/src/main.ts`、`frontend/src/app/composables/useHomeEngineSwitch.ts`
  - `frontend/src/domains/common/map-view/services/sharedGeolocation.ts`、`frontend/src/domains/common/user/components/FloatingAccountPanel.ts`、`frontend/src/domains/common/user/components/TurnstileWidget.ts`
  - `frontend/src/domains/ol/basemap/composables/useBasemapStateManagement.ts`、`frontend/src/domains/ol/basemap/composables/useBasemapSwipe.ts`、`frontend/src/domains/ol/components/MapContainer.ts`
  - `frontend/src/domains/ol/composables/useMapBasemapInstances.ts`、`frontend/src/domains/ol/composables/useMapBootstrap.ts`、`frontend/src/domains/ol/composables/useMapEventHandlers.ts`
  - `frontend/src/domains/ol/composables/useMapLayerAndRoutePipeline.ts`、`frontend/src/domains/ol/composables/useRuntimeMapTokenPool.ts`、`frontend/src/domains/ol/layer/composables/useLayerCrsRedeclare.ts`
  - `frontend/src/domains/ol/layer/composables/useUserLayerStyleAndMeasure.ts`、`frontend/src/domains/ol/services/portrayal/olPresentationBinding.ts`、`frontend/src/domains/ol/startup/useStartupTaskScheduler.ts`
- **前端 Cesium 3D（17 个）**：
  - `frontend/src/domains/cesium/composables/compass/useCesiumCompass.ts`、`frontend/src/domains/cesium/composables/core/cesiumTimeSystem.ts`、`frontend/src/domains/cesium/composables/core/useCesiumBootstrap.ts`
  - `frontend/src/domains/cesium/composables/dataImport/loaders/kmlLoader.ts`、`frontend/src/domains/cesium/composables/dataImport/useCesiumCrsRedeclare.ts`、`frontend/src/domains/cesium/composables/dataImport/useCesiumDataImport.ts`
  - `frontend/src/domains/cesium/composables/interaction/useCesiumInteractions.ts`、`frontend/src/domains/cesium/composables/interaction/useCesiumSceneFacade.ts`、`frontend/src/domains/cesium/composables/layers/terrainManager.ts`
  - `frontend/src/domains/cesium/composables/layers/useCesiumBasemapSwitcher.ts`、`frontend/src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts`、`frontend/src/domains/cesium/composables/scene/useCesiumAtmosphereAndHud.ts`
  - `frontend/src/domains/cesium/composables/toolModules/useCesiumToolModules.ts`、`frontend/src/domains/cesium/modules/route-fly/firstPersonFlyController.ts`
  - `frontend/src/domains/cesium/services/portrayal/cesiumEntityCompiler.ts`、`frontend/src/domains/cesium/services/portrayal/cesiumPresentationBridge.ts`、`frontend/src/domains/cesium/vendors/cesium-navigation/viewModels/NavigationViewModel.ts`
- **回归测试（5 个）**：
  - `backend/tests/test_crs_endpoints.py`、`backend/tests/test_phase5_backend_perf.py`
  - `frontend/tests/perf/phase4PerfOptimizations.test.ts`、`frontend/tests/ui/extentPickerOverlayLifecycle.test.ts`、`frontend/tests/url-state/homeEngineSwitch.test.ts`
- **版本与发布文档（3 个）**：
  - `README.md`、`Docs/Guide/CHANGELOG.md`、`Docs/LLM_record/26-12/2026-12-29/2026-12-29-v3763-staged-review-release.md`

## 6. 实测验证结果

### Automated Verified（全部在最终编辑后实跑通过）

- **前端全量验证**（`frontend/`）：
  - `npm run typecheck`（`vue-tsc --noEmit`）：通过（0 错误）
  - `npx eslint src --max-warnings=0`：通过（0 错误、0 告警）
  - `npx vitest run`：**211 passed (211)，1444 passed (1444)**（13.30s）
  - `npm run build`：通过（`built in 12.67s`）
- **包体积门禁只读校验**（`python Scripts/CheckBundleBudget.py`，未执行 `--update`）：
  - `PASS`（5/5 全部 `TIGHTEN`）：
    - `cesium_container_closure_gzip_kb`：`712.50 kB`（基线 `833.84 kB`，`−121.34`）
    - `entry_closure_gzip_kb`：`81.82 kB`（基线 `83.96 kB`，`−2.14`）
    - `entry_js_gzip_kb`：`81.18 kB`（基线 `83.33 kB`，`−2.15`）
    - `home_view_closure_gzip_kb`：`515.19 kB`（基线 `577.31 kB`，`−62.12`）
    - `landing_view_closure_gzip_kb`：`110.55 kB`（基线 `113.18 kB`，`−2.63`）
- **后端全量验证**（`backend/`）：
  - `uv run python scripts/check_app_import.py`：`[OK] import app 通过（桩三方：无）`；`[OK] 路由断言通过（共 151 条，无 /proxy/* 与 /tiles/* 瓦片中转）`
  - `IMPORT_APP_MS`：`549.7 ms`（较 Phase 5 前基线 `1,743.9 ms` 降幅 **−68.5%**）
  - `uv run python -X importtime -c "import app"`：`app` 累计 `585,283 us`（`585.3 ms`，较基线 `1,096.9 ms` 降幅 **−46.6%**）；8 个重型库命中数 `0`
  - `uv run pytest -q`：**833 passed, 7 warnings, 53 subtests passed**（11.62s）
- **全仓 8 项静态一致性门禁**（根目录执行，均 exit 0）：
  - `CheckStructureTree.py --quiet`：FE `1093(1029 唯一)`、漏登记 `0`、幽灵 `0`
  - `CheckDocumentation.py --quiet`：BE `208` / TODO `47`、漏登记 `0`、幽灵 `0`
  - `CheckConfigRegistry.py -q`：通过
  - `CheckDomainDeps.py frontend/src`：`TOTAL: 0`
  - `CheckVueParadigm.py frontend/src`：`92` 个组件全部通过
  - `CheckUiConventions.py`：全部指标持平基线（`z-index=0`、`select=0`、`svg=12`、`hex=169`）
  - `CheckVersionConsistency.py`：`OK  V3.7.63 · README 三处 + CHANGELOG 一致，版本表 3 行`
  - `CheckArchGuardrails.py --quiet`：`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`
- **HF Space 平台红线与永久锁定项核查**：
  - 关键字扫描 `REDLINE_HITS=4`（均为已知误报：`frontend/src/locales/*/cesium-module-1.ts` 中 `maxRayDistance` / `maxRayDistanceTip`），`ENV_REDLINE_HITS=0`。
  - `min-enhanced.js` 含 `screenRecord: true`、`sendSpaPv: true`、`hashMode: true`（`51la: True`）；`useCesiumBootstrap.ts` 含 `debugShowFramesPerSecond = true`（`cesium_fps: True`）；`useTileHDRendering.ts`、`frontend/public/demo/*`、`frontend/vite.config.ts` 均未改动。

### Needs Real-Device / Manual Verification

- [ ] Docker / HF Space 部署时执行 `nginx -t` 并实测响应头（JSON/GeoJSON `Content-Encoding: gzip`、`ETag`/`304`、`Cache-Control`、`OPTIONS` `Access-Control-Max-Age: 86400`），验证 SSE 流实时吐字不被缓冲、冷 IP 异步回填及空闲 0 人在线时 SQLite 文件 `mtime` 静止。
- [ ] 真机与浏览器复核游客 AI 配置/昵称/头像/偏好/退出全流程、2D→3D 结构化矢量传输、OL 大 KML 导入与计算几何/符号字段选择器。
- [ ] 真机复核 Cesium 按需渲染静置 GPU 占用、斜视 3D 分享链接直开、罗盘小角度拖拽同步、地面大气渐隐开关与 3D Tileset 下取景框叠加层穿透。
- [ ] 推送后按需由 CI 收紧 `Scripts/bundle-budget-baseline.json`（本地按红线未执行 `--update`）。

## 7. 遗留与风险

1. **既有非阻塞告警**：`pytest` 保留 7 条依赖/预期测例告警（`anyio CallSpec2`、`starlette TestClient httpx2`、4 条 `rasterio NotGeoreferencedWarning`、1 条预期 `DecompressionBombWarning`）；Vite 构建保留既有 barrel 引发的 `INEFFECTIVE_DYNAMIC_IMPORT` 提示（未破坏 `barrels=7/7`）。
2. **工作区状态说明**：本轮四路审查修复与 `V3.7.63` 版本更新当前以未暂存改动叠加在原有 212 个已暂存文件之上，供你审阅后执行 `git add -A` 合并提交；按规范未执行 `git commit` 与 `git push`。
