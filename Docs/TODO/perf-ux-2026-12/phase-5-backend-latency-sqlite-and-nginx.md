# Phase 5：后端低延迟、SQLite 锁与写放大治理、冷启动加速与 Nginx

> 状态：✅ 已完成
> 所属总纲：[`../2026-12-29-performance-ux-optimization-master-plan.md`](../2026-12-29-performance-ux-optimization-master-plan.md)
> 推荐模型：`Gemini 4 Carbon (High)` 或 `Gemini 4 Neon (Extra High)`（涉及 SQLite 事务/锁/索引迁移、ASGI 中间件与 SSRF 护栏边界）
> 预期收益：HF Space 跨网 JSON 传输瘦身 **3–8×**；**8,640 次/天**空转 fsync 归零；登录/游客建会话最差 **24–32s** 外部阻塞归零；冷启动 `import app` 提速 **~43%**（本地 1,015ms→~580ms，HF 2vCPU 省 1.2–2s）

---

## 本阶段锁定红线

- **HF Space 零容忍红线**：禁止挂 `/proxy/*`、`/tiles/*` 路由，禁止 keep-alive/防休眠，禁止放松 `PROXY_ALLOW_PRIVATE_HOSTS` / `DOWNLOAD_ALLOW_PRIVATE_HOSTS` / `PROXY_RATE_LIMIT`。
- **SQLite 持久性保护**：HF 网络挂载盘上保持 `PRAGMA synchronous=FULL` **严禁关闭 fsync**；本阶段是通过消除**无意义的重复写入**来治理写放大。
- **CORS 外层顺序铁律**：`LoggingCORSMiddleware` 必须始终处在最外层，保证 `check_startup_state` 的 503 与 `raster_upload_size_guard` 的 413 依然携带精确 `Access-Control-Allow-Origin` / `-Credentials` 头。
- **SSRF 防护铁律**：保留 `SafeAsyncNetworkBackend` 实时 DNS 校验与 IP 固定，`test_tile_engine_ssrf.py`、`test_ssrf_outbound_guards.py` 与 `test_net_guard.py` 必须 100% 通过。
- **配置与结构树同步**：如有新增/删改后端文件或配置项，同步 `Docs/Guide/backend-structure.md`、`deploy/.env.example` 与 `backend/config/catalog.py`。

---

## 子任务清单

### - [x] `P5.1` 修复 `deploy/nginx.conf`（GZip 代理压缩、upstream keepalive、缓冲分流与静态缓存）

- **涉及文件**：`deploy/nginx.conf`（L53-L68、L100-L114、L148-L155）
- **根因**：
  - 开了 `gzip on;` 但漏配 `gzip_proxied any;`（Nginx 默认 `off`，边缘代理带 `Via` 头时会关闭 gzip）；`gzip_types` 缺 `application/geo+json`、`application/vnd.geo+json`、`text/csv`。
  - `location ~ ^/(api|monitor)(/|$)` 设了 `proxy_http_version 1.1` 与 `Connection ""`，但直接 `proxy_pass http://127.0.0.1:8000;` **无 `upstream` 块与 `keepalive`**，每次请求仍重建回环 TCP 连接。
  - 全局 `proxy_buffering off;` 套在所有 `/api/*` 上，慢客户端拖死单 worker uvicorn。
  - `/assets/` 以外的静态目录（`cesium/`、`cloud-atmosphere/`、`ShareData/`、`images/`、`textures/`、`avatars/`）缺 `Cache-Control`。
- **具体实施步骤**：
  1. 在 `http` 块添加 `gzip_proxied any;`，向 `gzip_types` 追加 `application/geo+json application/vnd.geo+json text/csv`。
  2. 新增 `upstream backend_api { server 127.0.0.1:8000; keepalive 32; }`，并将相关 `proxy_pass` 改为 `http://backend_api;`（保持 `proxy_http_version 1.1;` 与 `proxy_set_header Connection "";`）。
  3. 仅针对 SSE 流路径独立配置 `location ~ ^/(api/statistics/stream|monitor/logs/stream|api/agent/chat/.*/stream)$` 保留 `proxy_buffering off; proxy_read_timeout 3600s;`；普通 `/api/*` 恢复 `proxy_buffering on;`。
  4. 为非哈希静态目录添加适度缓存头（如 `cesium/` 设 `public, max-age=86400`，其余图片/纹理/数据设 `public, max-age=3600, stale-while-revalidate=86400`），注意不误伤 `index.html` 与动态 `/api/`。
- **验收标准**：
  - 若本机有 `nginx` 或 docker 可跑 `nginx -t` 校验语法；人工核查配置匹配与 SSE/API 路径分流无遗漏。

---

### - [x] `P5.2` 热路径内存缓存、`Cache-Control` / `ETag` / `304` 与 CORS `max_age=86400`

- **涉及文件**：
  - `backend/app.py`（L508-L544、L717-L723、L753-L789）
  - `backend/api/api_keys_management.py`（L202-L286、L831-L876）
  - `backend/config/public.py`（L25-L60）
  - `backend/api/historical_imagery.py`（L76-L175）
  - `backend/api/external_proxy.py`（L678-L711）
- **根因**：
  - `/api/runtime-config/map-tokens` 绕过 `_candidates_cache`，每次进 `/home` 都抢全局 SQLite 锁查库且无缓存头。
  - `/api/config/public` 同步在事件循环查库且无缓存/ETag。
  - `/api/historical-imagery/esri-wayback/layers`（每日更新约 50–80 KB）使用 `def` 走线程池且无 `ETag`/`Cache-Control`。
  - `/api/proxy/geo/epsg/{code}/proj4` 与 `/api/info` 无缓存头且后者每次遍历排序全部 120+ 路由。
  - `LoggingCORSMiddleware` 缺 `max_age`（默认 600s），跨源每 10 分钟重复发 `OPTIONS` 预检。
- **具体实施步骤**：
  1. `app.py` `LoggingCORSMiddleware` 增加 `max_age=86400`。
  2. `api_keys_management.py` 缓存组装后的 runtime map-tokens 响应与弱/强 ETag（绑定 `invalidate_api_key_cache()` 与 `auth_db_generation()` 失效），支持 `If-None-Match` 返回 `304`，附 `Cache-Control: private, max-age=300`。
  3. `config/public.py` + `app.py`: 按 `(auth_db_generation(), api_key_cache_version)` 缓存 `build_public_config()`（冷算走 `asyncio.to_thread`），附 `ETag` 与 `Cache-Control: public, max-age=60, stale-while-revalidate=300`。
  4. `historical_imagery.py`：`list_esri_wayback_layers` 改 `async def`（内存缓存命中零线程池切换），返回 `ETag`（来自版本/`updated_at`）+ `Cache-Control: public, max-age=3600, stale-while-revalidate=86400`；probe 端点补 `Cache-Control: public, max-age=3600`。
  5. `external_proxy.py`：`/geo/epsg/{code}/proj4` 补 `Cache-Control: private, max-age=86400`（或 `public` 若纯静态离线查询）。
  6. `app.py` `/api/info` 启动后首次构建并缓存路由清单，附 `Cache-Control: public, max-age=3600`。
- **回归测试**：
  - 核查/补充缓存失效单测（Admin 更新 Key 后 `map-tokens` 与 `config/public` 立即返回新内容与新 ETag），以及 `304 Not Modified`、`OPTIONS` `Access-Control-Max-Age: 86400` 断言。

---

### - [x] `P5.3` 根治 SQLite 写放大、空转 fsync 风暴与锁争用

- **涉及文件**：
  - `backend/api/statistics/online_mirror.py`（L18、L121-L183、L217-L314）
  - `backend/api/realtime_stats/tracker.py`
  - `backend/api/auth/dependencies.py`（L130-L142、L245-L250、L322-L358）
  - `backend/api/auth/routes_session.py`（L345-L391）
  - `backend/api/auth/db.py`（L456-L481）
  - `backend/api/auth/schema.py`、`backend/api/auth/session.py`（L244-L270、L296-L339）
  - `backend/api/realtime_stats/endpoints.py`（L103、L225、L319、L387）
  - 零散冗余：`backend/api/statistics/codec.py`（L246-L254）、`backend/api/statistics/center.py`（L216-L225）、`backend/api/auth/routes_oauth.py`（L161-L170）
- **具体实施步骤**：
  1. **消除 `online_presence_mirror_task` 8,640 次/天 空转 fsync**：在 `OnlineUserTracker` 维护单调脏签名/版本号（含在线身份与会话集合哈希）；仅当状态相对上次落库确实变化时才执行 SQLite 写入；同时将逐用户 `2N+1` 查询改为批量 `IN (...)` 查询（严守 `online_mirror` 必须为有效 `sessions` 子集的契约）。
  2. **只读依赖禁止写 `last_seen_at`**：`require_login_readonly` 与 `require_api_access_or_guest_readonly` 改为传 `update_last_seen=False`（避免 `/auth/me`、`/statistics/center`、`/announcement/current`、`/download/tasks/{id}` 轮询每 15s 触发 fsync）；将 `SESSION_TOUCH_THROTTLE_SECONDS` 从 `15` 提高到 `60`（`ONLINE_WINDOW_MINUTES=5` 仍有 5× 裕度）。
  3. **合并游客鉴权与 `/api/auth/me` 多次锁/查库**：
     - 将 `_build_temporary_guest_session_async` 合并为 1 个线程化单连接 helper（仅查 `sessions` 1 次 + `guest_identity_records` 1 次）；
     - 将 `GET /api/auth/me` 合并为 1 次 `asyncio.to_thread` + 单连接，复用 `_get_session_sync` 已取回的用户字段（不再重查 `users`），并预取 `_public_user_payload` 所需信息。
  4. **`_db_connection()` 探活限频**：在每个线程本地连接记录上次 `SELECT name FROM sqlite_master LIMIT 1` 时间戳，间隔 `< 1.0s–2.0s` 时跳过重复探测（真实执行期损坏仍由 `_SelfHealingConnection.execute()` 捕获恢复；代际切换仍立即重建）。
  5. **`sessions.token_sig` 索引**：在 `schema.py` 幂等迁移增加 `token_sig TEXT` 列及索引，创建会话时同步写入 SHA-256 签名；对存量旧行提供一次性/惰性回填；`is_session_signature_active_sync` 与 `revoke_sessions_by_signature_sync` 改走索引 `O(1)` 查找；移除 `statistics_heartbeat` 中已在依赖校验过同 token 后的重复扫描。
  6. **零散冗余**：`_get_admin_contact_sync` 走缓存 `_get_system_config_value_sync`；`_get_self_stats_sync` 复用 `session` 已有 `created_at`；`exchange_oauth_login_ticket` 改单主键查询替代 3 次循环查询；`statistics_presence_ping` 避免每次触发全量 `prune_stale_connections_with_ids` 双锁。
- **回归测试**：
  - 跑 `test_online_presence.py`、`test_realtime_stats.py`、`test_auth_boundaries.py`、`test_conn_reuse.py`、`test_db_transient_corruption.py`、`test_guest_identity.py`、`test_session_expiry.py`、`test_backend_perf_optimizations.py`、`test_r2_backend_perf_and_concurrency.py`；补测空在线连续两轮零 DB 写、只读依赖零 `UPDATE sessions`、`token_sig` 吊销与旧行回填。

---

### - [x] `P5.4` 解除登录、游客建会话、访问日志、公交与 AI 对话的外部网络阻塞

- **涉及文件**：
  - `backend/services/ip_geo.py`（L201-L255）
  - `backend/api/auth/routes_helpers.py`（L131、L236）
  - `backend/api/auth/routes_session.py`（L130、L303）
  - `backend/api/statistics/endpoints.py`（L78、L175-L217）
  - `backend/api/amap_direction.py`（L397-L404）
  - `backend/api/agent_chat/routes_models.py`（L53-L155）
  - `backend/api/agent_chat/upstream_http.py`（L495、L513）
  - `backend/api/agent_chat/routes_chat.py`（L226、L428-L701、L770）
- **具体实施步骤**：
  1. **IP-Geo 总预算与 Future 异常兜底**：在 `ip_geo.py` 给 `_locate_uncached()` 加上总超时上限（如 `asyncio.wait_for(..., timeout=4.0)`，或短超时对冲并发）避免 4 源串行拖 24–32s；为 singleflight `Future`（L201）挂 `add_done_callback` 防止 `Future exception was never retrieved` 告警。
  2. **登录/游客建会话非阻塞化**：`login_user` 与 `create_guest_session` 先同步读 `ip_geo_service` **内存缓存**；命中直接入库，未命中立即返回会话/token，在后台异步任务（追踪并安全吞错/日志）解析 IP 归属地与 Gravatar 头像后回填 `sessions`/`users`（注意检查会话是否已被撤销再更新）。
  3. **`log_visit` 单次 fsync + 异步 Supabase**：未配置 Supabase 时在 `_record_visit_bundle_sync` 直接写 `supabase_sync_status="skipped"`（消除第 2 次 fsync）；已配置时将外部 `supabase.insert` 与状态回写移至 FastAPI `BackgroundTasks`。
  4. **高德公交并行反查**：`amap_direction.py:397-404` 起终点均缺城市码时改 `asyncio.gather()` 并行请求。
  5. **Agent 链路优化与 bug 修复**：
     - `routes_models.py`：`/models` 缓存未命中加 single-flight、`use_default_ai=True` 时跳过 `_resolve_effective_agent_runtime_sync`、消除每次写偏好时的无守卫 `CREATE TABLE IF NOT EXISTS`；
     - `upstream_http.py:495,513`：修复 `last_status = 0` 但判断 `if last_status is None:` 的死代码（改为 `if not last_status:` 或初始化 `None`），让 404 正确返回明确文案而非 `HTTP 0`；
     - `routes_chat.py:428-701`：流式 `finally:` 中已登记 `_BACKGROUND_TASKS` 的 `_record_agent_call_safe` 不再 `await asyncio.shield(record_task)` 阻塞流结束（确保进程关闭时优雅等待任务，不丢统计）。
- **回归测试**：
  - 跑 `test_request_geo.py`、`test_email_avatar.py`、`test_statistics_supabase.py`、`test_amap_direction_proxy.py`、`test_agent_performance.py`、`test_agent_stream.py`；补测慢 IP-Geo 下登录/游客秒回、404 `/models` 文案、单 fsync `log_visit`。

---

### - [x] `P5.5` 后端冷启动提速 ~43% 与非阻塞 `lifespan`

- **涉及文件**：
  - `backend/app.py`（L37-L62、L179-L186）
  - `backend/api/crs.py`（L25-L33）
  - `backend/core/crs_service.py`（L26-L34）
  - `backend/api/spatial/router.py`、`backend/api/spatial/utils.py`
  - `backend/domains/tiles/georef/router.py`
  - `backend/domains/tiles/download/download_task.py`（L29-L42）
  - `backend/domains/tiles/download/task_scheduler.py`
  - `backend/services/historical_imagery.py`（L382-L394）
- **实测依据**：`import app` 总计 1,015ms，其中急切导入 `sqlmodel`+`sqlalchemy`（170ms）、`rasterio`+`numpy`+`pyproj`（163ms）、`georef`/`PIL`（38ms）、`shapely`（22ms）、`apscheduler`（21ms）占 43%。
- **具体实施步骤**：
  1. 将 `rasterio`、`numpy`、`pyproj`、`shapely`、`PIL` 移至首次调用业务函数内部懒导入（保持所有异常类型、Pillow 安全白名单与 `MAX_IMAGE_PIXELS` 锁定逻辑不变！）。
  2. 将 `download_task.py` 中仅服务 1 张 12 列表的 `sqlmodel` 替换为标准库 `sqlite3`（**严格保持表名、列名、默认值、TTL 迁移与既有返回对象契约兼容**；确认所有调用点与单测零破坏；`pyproject.toml` 暂留或视依赖使用情况单独审慎评估）。
  3. `app.py` `lifespan()` 中用 `asyncio.to_thread` 包装 `init_historical_imagery_storage()` 与 `init_download_task_db()`。
  4. `historical_imagery.py:390-394`：启动时检查 `historical_imagery_sync_state`，若 `status='success'` 且 `layer_count > 0` 且距今 `< 12h`，跳过启动期立即全表拉取重刷（保留后续每日定时调度，或无缓存时延后 15–30s 异步启动）。
  5. 评估将两个 `BackgroundScheduler`（`historical_imagery`、`task_scheduler`）替换为轻量 `asyncio.create_task` 循环（若收益/改动可控则一并收敛，去除 `apscheduler` 启动耗时与多余线程池）。
- **验证方法**：
  - 前后各跑一次 `python -X importtime -c "import app"` 对比总毫秒数并写入日志；
  - 跑 `python backend/scripts/check_app_import.py` 与全量 `download` / `georef` / `crs` / `spatial` / `historical_imagery` pytest。

---

### - [x] `P5.6` 纯 ASGI 中间件、清除事件循环同步阻塞、瓦片 DNS 冗余与测试环境泄漏排查

- **涉及文件**：
  - `backend/app.py`（L422-L490）
  - `backend/api/crs.py`（L67-L84）
  - `backend/domains/tiles/download/download.py`（L192-L734）
  - `backend/domains/tiles/download/tile_engine.py`（L390、L766）
  - `backend/domains/tiles/georef/router.py`（L276）
  - `backend/api/auth/routes_helpers.py`（L161-L265）
  - `backend/api/statistics/endpoints.py`（L290）
  - `backend/api/admin.py`（L815）、`backend/api/auth/user.py`（L582）
  - 复核：`backend/tests/test_quota_status_and_boundaries.py`
- **具体实施步骤**：
  1. 将 `check_startup_state` 与 `raster_upload_size_guard` 从 `@app.middleware("http")`（`BaseHTTPMiddleware`）重构为纯 ASGI 中间件类（`__call__(self, scope, receive, send)`），非 `http` 作用域直接透传，正常路径零额外任务与内存流开销，SSE 流直通；**严格维持 `LoggingCORSMiddleware` 在最外层**（先测试 503/413 依然带 CORS 头）。
  2. 将 `async def` 内的同步 I/O / CPU 阻塞调用迁入 `asyncio.to_thread`：
     - `download.py`：`get_task`/`update_task`/`update_task_if_active`/配额预扣退还/`estimate_download_cost`/`os.path.exists`/`os.remove`；
     - `tile_engine.py:390`：`rasterio.open(output_path)`；
     - `georef/router.py:276`：`_read_embedded_metadata(image_bytes)`（高达 32 MB）；
     - `routes_helpers.py` / `statistics/endpoints.py`：预先在 worker 批量取回 `admin_avatar_index` 与 `guest_no` 再调用 `_public_user_payload`；
     - `admin.py:815` / `user.py:582`：`get_effective_int()` 移至 `to_thread` 或缓存读。
  3. `tile_engine.py:766`：已启用 `SafeAsyncNetworkBackend` 在每次真实 `connect_tcp()` 校验 DNS 并固定公网 IP；保留每跳协议/字面量校验（`_precheck_template_literal`），并对**同任务内非重定向同 host** 做短时（如 30s）已校验缓存，避免 10,000 张复用连接瓦片重复触发 10,000 次 `getaddrinfo`（**SSRF 重绑定防护绝不弱化**）。
  4. 排查并说明/隔离 `backend/tests/test_quota_status_and_boundaries.py` 在 2026-12-28/29 日志中提及的 2 项本地 DB/配置泄漏失败（`registered_limit: 100000 != 1000`），仅在测试隔离层面修复（勿改真实生产配额配置）。
- **回归测试**：
  - `test_cors_middleware.py`、`test_crs_endpoints.py`、`test_tile_engine_ssrf.py`、`test_ssrf_outbound_guards.py`、`test_net_guard.py`、`test_georef_pillow_hardening.py`、`test_download_boundaries.py`、`test_quota_status_and_boundaries.py` 全绿。

---

## 本阶段验证命令（Windows PowerShell 5.1）

```powershell
# 1. 后端 import 门禁与冷启动耗时对比
cd backend
uv run python scripts/check_app_import.py; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
uv run pytest -q; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
cd ..

# 2. 仓库一致性门禁
python Scripts/CheckStructureTree.py --quiet; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckDocumentation.py --quiet; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckConfigRegistry.py -q; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckVersionConsistency.py; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
python Scripts/CheckArchGuardrails.py --quiet; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

## 需人工 / 线上部署复核项

- [ ] HF Space 部署后实测响应头：JSON/GeoJSON 含 `Content-Encoding: gzip`、`ETag`、`Cache-Control`；`OPTIONS` 预检含 `Access-Control-Max-Age: 86400`
- [ ] SSE（`/api/statistics/stream`、`/monitor/logs/stream`、Agent 流式对话）实时吐字不被 Nginx 缓冲
- [ ] 冷 IP 登录、游客签发、访问日志响应延迟显著降低，后台 10 分钟后查看 `sessions.ip_city` 已正常异步回填
- [ ] 空闲 0 人在线时观察数据库文件 mtime 不再每 10s 变化；Admin 在线列表仍实时准确
