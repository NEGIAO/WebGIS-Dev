# Phase 5 维护日志：后端低延迟、SQLite 锁与写放大治理、冷启动加速与 Nginx

- **日期与时间**：2026-12-29 16:40 (+08:00)
- **所属总纲**：[`Docs/TODO/2026-12-29-performance-ux-optimization-master-plan.md`](../../../TODO/2026-12-29-performance-ux-optimization-master-plan.md)
- **阶段子文档**：[`Docs/TODO/perf-ux-2026-12/phase-5-backend-latency-sqlite-and-nginx.md`](../../../TODO/perf-ux-2026-12/phase-5-backend-latency-sqlite-and-nginx.md)
- **范围**：`P5.1`、`P5.2`、`P5.3`、`P5.4`、`P5.5`、`P5.6`

## 1. 任务目标与验收标准

按 Phase 5 顺序逐项收口后端传输压缩与连接复用、热路径响应缓存与 ETag/304、SQLite 写放大/锁争用、外部网络阻塞、冷启动重型模块急切导入、纯 ASGI 中间件、事件循环同步 I/O 卸载、瓦片下载每跳 DNS 冗余与配额单测环境隔离。

验收标准：
1. `deploy/nginx.conf` 具备 `gzip_proxied any;`、GeoJSON/CSV MIME、`upstream backend_api { keepalive 32; }`、SSE 独立关闭缓冲与静态目录 `Cache-Control`。
2. `/api/runtime-config/map-tokens`、`/api/config/public`、`/api/historical-imagery/esri-wayback/layers`、`/api/info` 支持内存缓存 + `ETag` / `304` + `Cache-Control`，`LoggingCORSMiddleware` 设置 `max_age=86400`，`/geo/epsg/{code}/proj4` 与 Wayback probe 端点补齐 `Cache-Control`。
3. `online_presence_mirror_task` 零在线空转写入归零并采用 `IN (...)` 批查；只读依赖 `update_last_seen=False` 且 `SESSION_TOUCH_THROTTLE_SECONDS=60`；合并游客鉴权与 `/api/auth/me` 单连接；`_db_connection()` 探活按 1.5s 限频（换句柄必探活）；`sessions.token_sig` 建索引并支持旧行回填；清理 zero/redundant 查库。
4. `ip_geo` 增加 4.0s 总超时预算与 singleflight Future 异常兜底；登录与游客建会话命中缓存直用、未命中异步回填 IP-Geo 与 Gravatar；`log_visit` 未配置 Supabase 时单次 fsync、已配置时后台异步同步；高德公交起终点并行反查；`/models` single-flight、`use_default_ai=True` 跳过 runtime 解析、修复 `last_status = 0` 死代码、流关闭不 `await asyncio.shield(record_task)`。
5. 将 `rasterio`、`numpy`、`pyproj`、`shapely`、`PIL` 改为懒导入；`download_task.py` 用 stdlib `sqlite3` 替换 `sqlmodel`/`sqlalchemy`；两处 `apscheduler` 替换为轻量 `asyncio` 调度器；`lifespan()` DDL 线程化；12h 内跳过启动期 Wayback 重刷。
6. `check_startup_state` 与 `raster_upload_size_guard` 重构为纯 ASGI 中间件且维持 `LoggingCORSMiddleware` 在最外层；清除 `download.py`/`tile_engine.py`/`georef/router.py`/`statistics/endpoints.py`/`routes_helpers.py`/`admin.py`/`user.py` 的事件循环同步阻塞；瓦片下载同任务复用已校验 host（重定向与 `SafeAsyncNetworkBackend.connect_tcp()` 仍实时防重绑定）；隔离 `test_quota_status_and_boundaries.py` 2 项本地 DB 泄漏。
7. 新增 `backend/tests/test_phase5_backend_perf.py` 并同步 `Docs/Guide/backend-structure.md`；`check_app_import.py`、全量 `uv run pytest -q`、5 项 `Scripts/Check*.py` 门禁与 HF Space 红线扫描全部通过。

## 2. 启动基线（2026-12-29 本机实测）

- **`python -X importtime -c "import app"`**：`app` 累计 **1,096.9 ms**（`IMPORT_APP_MS=1743.9` 含首次进程启动及日志/配置初始化），启动链急切导入 `sqlmodel`/`sqlalchemy`、`rasterio`、`numpy`、`pyproj`、`shapely`、`PIL`、`apscheduler`。
- **`uv run pytest -q`**：`815 passed, 2 failed, 7 warnings`（2 项失败均为 `tests/test_quota_status_and_boundaries.py` 读取本地 DB `api_registered_daily_quota=100000 != 1000` 导致的环境泄漏）。
- **本机工具**：无 `nginx` CLI（仅 `docker.exe`），P5.1 做静态语法/正则/头继承人工与脚本核验。

## 3. 根因、影响模块与选定方案

1. **P5.1 (`deploy/nginx.conf`)**：补齐 `gzip_proxied any;`、`application/geo+json` / `application/vnd.geo+json` / `text/csv`、`upstream backend_api`（`keepalive 32`）；在通用 `/api|monitor` 前置 SSE 精确正则 location（`proxy_buffering off; proxy_read_timeout 3600s;`），普通 `/api` 恢复 `proxy_buffering on;`；为 `cesium/` 与其他非哈希静态目录添加 `Cache-Control` 并完整补齐 3 条安全响应头。
2. **P5.2 (`app.py`, `api_keys_management.py`, `config/public.py`, `historical_imagery.py`, `external_proxy.py`)**：为热路径增加基于 `(auth_db_generation(), api_key_cache_version())` 与目录版本号的内存缓存、强/弱 ETag、`304 Not Modified` 及 `Cache-Control`；保持直调/monkeypatch 签名完全向后兼容；CORS `max_age=86400`。
3. **P5.3 (`online_mirror.py`, `tracker.py`, `endpoints.py`, `dependencies.py`, `routes_session.py`, `db.py`, `schema.py`, `session.py`, `guest_token.py`, `oauth.py`, `routes_oauth.py`, `codec.py`, `center.py`)**：严守 `PRAGMA synchronous=FULL`；镜像任务用快照指纹跳过空转写入并用 `IN (...)` + 窗口函数批查（兼容测试表缺 `guest_uid` 列）；只读依赖传 `update_last_seen=False` 并放宽节流至 60s；游客鉴权与 `/me` 合并为单线程单连接；`_db_connection()` 探活限频 1.5s 且换句柄必探活；`sessions` 增加 `token_sig` 索引与存量回填；清理 `admin_contact`、`_get_self_stats_sync`、`exchange_oauth_login_ticket` 与 `get_online_count()` 冗余锁/查库。
4. **P5.4 (`ip_geo.py`, `request_geo.py`, `email_avatar.py`, `routes_helpers.py`, `routes_session.py`, `statistics/endpoints.py`, `amap_direction.py`, `routes_models.py`, `upstream_http.py`, `routes_chat.py`, `app.py`)**：严守 `SafeAsyncNetworkBackend` 不动；`ip_geo` 加 4s 预算 + Future 异常回调 + 零网络 cache peek；登录与游客仅同步读缓存，冷未命中后台回填（且回填校验会话未失效）；`log_visit` 单次 fsync + 异步 Supabase；高德公交起终点并行反查；`/models` 加 single-flight、`use_default_ai=True` 跳过 runtime 解析、修 `last_status` 死代码、流结束不等待审计写库（关停时优雅 drain）。
5. **P5.5 (`app.py`, `crs.py`, `crs_service.py`, `spatial/router.py`, `georef/router.py`, `tile_engine.py`, `tile_postprocess.py`, `download_task.py`, `task_scheduler.py`, `services/historical_imagery.py`)**：全量懒导入 GIS/影像重依赖（保留全部常量、安全白名单、`MAX_IMAGE_PIXELS` 与单测 monkeypatch 包装）；`download_task.py` 迁移至 stdlib `sqlite3`（保持 12 列与 SQLAlchemy 时间格式兼容）；替换两个 `BackgroundScheduler` 为轻量 `asyncio` 调度器；`lifespan()` 中 DDL 走 `to_thread`；Wayback 12h 内跳过启动全表重刷。
6. **P5.6 (`app.py`, `crs.py`, `download.py`, `tile_engine.py`, `georef/router.py`, `statistics/endpoints.py`, `routes_helpers.py`, `admin.py`, `user.py`, `test_quota_status_and_boundaries.py`, `test_phase5_backend_perf.py`)**：纯 ASGI 中间件类保持 `LoggingCORSMiddleware` 最外层（`user_middleware[0]`）；全部事件循环内同步 DB/文件/GDAL/PIL/配置读取卸载 `to_thread`；瓦片抓取复用任务内 30s 已校验 host（每跳字面量检查，重定向与底层 TCP 建连仍实时防重绑定）；单测隔离本地配额库。

## 4. 永久锁定红线核查

- 不触碰 `frontend/public/min-enhanced.js`、`useTileHDRendering.ts`、`useCesiumBootstrap.ts`、`frontend/public/demo/*`、`frontend/vite.config.ts`。
- 不执行 `git push` 或 `CheckBundleBudget.py --update`；不新增 `/proxy/*` 或 `/tiles/*` 中转路由；不新增防休眠/keep-alive 任务；不改动 `PROXY_ALLOW_PRIVATE_HOSTS` / `DOWNLOAD_ALLOW_PRIVATE_HOSTS` / `PROXY_RATE_LIMIT`。
- 保持 `backend/api/auth/db.py` `PRAGMA synchronous=FULL`。

## 5. 改动文件清单

- **P5.1（Nginx）**：
  - `deploy/nginx.conf`
- **P5.2（响应缓存 / ETag / 304 / CORS `max_age`）**：
  - `backend/app.py`、`backend/config/public.py`、`backend/api/api_keys_management.py`、`backend/services/historical_imagery.py`、`backend/api/historical_imagery.py`、`backend/api/external_proxy.py`
- **P5.3（SQLite 写放大、锁争用与索引）**：
  - `backend/api/auth/constants.py`、`backend/api/auth/db.py`、`backend/api/auth/schema.py`、`backend/api/auth/session.py`、`backend/api/auth/guest_token.py`、`backend/api/auth/dependencies.py`、`backend/api/auth/routes_session.py`、`backend/api/auth/routes_helpers.py`、`backend/api/auth/oauth.py`、`backend/api/auth/routes.py`、`backend/api/auth/routes_oauth.py`、`backend/api/statistics/codec.py`、`backend/api/statistics/center.py`、`backend/api/statistics/endpoints.py`、`backend/api/statistics/online_mirror.py`（修正 `_DEFAULT_STATS_DB_CONN` 脏缓存判定）、`backend/api/realtime_stats/tracker.py`、`backend/api/realtime_stats/endpoints.py`
- **P5.4（外部网络阻塞与 Agent 链路）**：
  - `backend/services/ip_geo.py`、`backend/services/request_geo.py`、`backend/api/auth/email_avatar.py`、`backend/api/auth/routes_helpers.py`、`backend/api/auth/routes_session.py`、`backend/api/statistics/endpoints.py`、`backend/api/amap_direction.py`、`backend/api/agent_chat/routes_models.py`、`backend/api/agent_chat/upstream_http.py`、`backend/api/agent_chat/routes_chat.py`、`backend/api/agent_chat/routes.py`、`backend/app.py`
- **P5.5（冷启动提速与非阻塞 `lifespan`）**：
  - `backend/core/crs_service.py`、`backend/api/crs.py`、`backend/api/spatial/router.py`、`backend/domains/tiles/download/tile_engine.py`、`backend/domains/tiles/download/tile_postprocess.py`（兼承接 `_decode_tile`/`_write_tile_array` 保持文件 ≤850 行）、`backend/domains/tiles/georef/router.py`、`backend/domains/tiles/download/download_task.py`、`backend/domains/tiles/download/task_scheduler.py`、`backend/services/historical_imagery.py`、`backend/app.py`
- **P5.6（纯 ASGI 中间件、异步卸载、瓦片 DNS 预检缓存与超长 PY 收口）**：
  - `backend/app.py`（797 行）、`backend/api/crs.py`、`backend/domains/tiles/download/download.py`（848 行）、`backend/domains/tiles/download/tile_engine.py`（746 行，`_precheck_url_literal` 限定于 `hops == 0 and validated_hosts is not None` 分支）、`backend/domains/tiles/download/tile_postprocess.py`（363 行）、`backend/domains/tiles/georef/router.py`、`backend/api/statistics/endpoints.py`、`backend/api/auth/routes_helpers.py`、`backend/api/admin.py`、`backend/api/auth/user.py`
- **测试与结构树**：
  - 新增 `backend/tests/test_phase5_backend_perf.py`（同步更新 `Docs/Guide/backend-structure.md`）
  - 更新 `backend/tests/test_realtime_stats.py`、`backend/tests/test_amap_direction_proxy.py`、`backend/tests/test_fullstack_audit_20261224.py`、`backend/tests/test_quota_status_and_boundaries.py`

> 注：工作树中既有已暂存改动（`remove-guest-feature-gates` 涉及的 `routes_config.py`/`routes_account.py`/`test_auth_boundaries.py`，以及 Phase 2/3 的 `useCesiumBootstrap.ts`/`min-enhanced.js`）均原样保留、未作回退；已核对 `git diff --cached frontend/public/min-enhanced.js` 确认 `screenRecord: true`、`sendSpaPv: true`、`hashMode: true` 保持不变。

## 6. 实测验证结果

### Automated Verified（本机最终编辑后实跑通过）

- **导入与路由门禁**（`backend/` 执行 `uv run python scripts/check_app_import.py`）：
  - `[OK] import app 通过（桩三方：无）`
  - `[OK] 路由断言通过（共 151 条，无 /proxy/* 与 /tiles/* 瓦片中转）`
- **冷启动耗时对比**（`backend/` 实测）：
  - `IMPORT_APP_MS`：`1,743.9 ms` → **`516.6 ms`**（**−70.4%**）
  - `uv run python -X importtime -c "import app"` 中 `app` 累计耗时：`1,096.9 ms` → **`608.8 ms`**（`608,783 us`，**−44.5%**）
  - 启动导入链中 `sqlmodel`、`sqlalchemy`、`rasterio`、`numpy`、`pyproj`、`shapely`、`PIL`、`apscheduler` 命中数：**`0`**
- **后端全量测试**（`backend/` 执行 `uv run pytest -q`）：
  - 基线：`815 passed, 2 failed, 7 warnings`
  - 最终：**`828 passed, 7 warnings, 53 subtests passed in 10.21s`**（0 失败；含 `test_log_sanitizer.py`、`test_tile_engine_ssrf.py`、`test_quota_status_and_boundaries.py`、`test_phase5_backend_perf.py` 全绿）
- **仓库 5 项一致性门禁**（根目录执行，均 exit 0）：
  - `CheckStructureTree.py --quiet`：FE `1093(1029 唯一)` / BE `208` / TODO `47`，漏登记 `0`、幽灵 `0`
  - `CheckDocumentation.py --quiet`：PASS
  - `CheckConfigRegistry.py -q`：配置登记门禁全部通过
  - `CheckVersionConsistency.py`：OK `V3.7.62`
  - `CheckArchGuardrails.py --quiet`：`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`（`app.py=797`、`download.py=848`、`tile_engine.py=746`、`tile_postprocess.py=363`）
- **HF Space 平台红线扫描**（覆盖 `backend/`、`deploy/`、`frontend/src/`、`.github/`）：
  - `REDLINE_HITS=4`（均为已知误报：`frontend/src/locales/*/cesium-module-1.ts` 中的 `maxRayDistance` / `maxRayDistanceTip`）
  - `ENV_REDLINE_HITS=0`
- **Nginx 静态校验**：括号 17 对闭合、SSE 正则位于通用 `/api|monitor` 之前、非哈希静态目录补齐 3 条安全响应头。

### Needs Real-Device / Manual Verification

- [ ] 本机无 `nginx` CLI（仅 `docker.exe`），需在容器/HF Space 部署时执行 `nginx -t` 并实测响应头（JSON/GeoJSON 含 `Content-Encoding: gzip`、`ETag`、`Cache-Control`；跨源 `OPTIONS` 预检含 `Access-Control-Max-Age: 86400`）。
- [ ] HF Space 线上验证 SSE（`/api/statistics/stream`、`/monitor/logs/stream`、Agent 流式对话）实时吐字不被 Nginx 缓冲。
- [ ] 冷 IP 登录、游客签发、访问日志响应延迟实测，后台异步回填后核查 `sessions.ip_city` 已正常写入。
- [ ] 空闲 0 人在线时观察 SQLite 数据库文件 `mtime` 不再每 10s 变化；Admin 在线列表仍实时准确。

## 7. 遗留与风险

1. **过程问题已闭环**：首次全量 pytest 暴露 3 项问题（`tile_engine._precheck_url_literal` 对 `validated_hosts=None` 的早检、`online_mirror` 误将 `codec._db_connection` 与 `auth.db._db_connection` 做身份比较、`_Client404.__init__` 缺失）；首次 `CheckArchGuardrails.py` 暴露 `app.py`（873）/`download.py`（859）/`tile_engine.py`（896）超 850 行，均已修复并通过全量重验。
2. **线上部署依赖项**：`deploy/nginx.conf` 变更需在 Docker/HF Space 构建时由 `nginx -t` 最终确认；未改动 `backend/pyproject.toml` 中的 `sqlmodel`/`apscheduler` 依赖声明（后续如需进一步瘦身镜像体积可单独评估移除）。
3. **测试告警（非新增）**：`pytest` 保留 7 条既有依赖/测例告警（`anyio CallSpec2`、`starlette TestClient httpx2`、4 条 `rasterio NotGeoreferencedWarning`、1 条预期 `DecompressionBombWarning`）。
4. **本地提交提示**：未执行 `git push` 与 `CheckBundleBudget.py --update`。
