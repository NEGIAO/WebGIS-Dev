# W2-A 后端性能与稳健性优化

- **目标**：建立可重复运行的 `Scripts/BenchmarkBackend.py` 基准脚本，对 4 个热点路径完成量化优化（p50/p95 或事件循环阻塞/内存），严格遵守 HF Space 红线与配置登记规范。
- **基线**（`Scripts/BenchmarkBackend.py` 改前实测）：
  - `tracker`：`heartbeat` p50/p95 `0.612/1.115 ms`、`reconnect` p50/p95 `0.629/1.168 ms`、`api_activity` p50/p95 `0.006/0.013 ms`、`broadcast_200` p50/p95 `0.112/0.172 ms`
  - `tile_download`（64 瓦片）：总耗时 `186.12 ms`、事件循环阻塞 max `14.289 ms`
  - `sqlite`：`visit_write (3-tx)` p50/p95 `8.808/12.199 ms`、`announcement_read` p50/p95 `0.043/0.055 ms`、`global_stats_uncached` p50/p95 `1.495/1.726 ms`、`visit_list` p50/p95 `0.490/0.652 ms`
  - `agent_sse`（500 条 SSE 行）：p50/p95 `0.747/1.134 ms`
- **决策与方案**：
  1. `OnlineUserTracker`：新增 `_client_conns` / `_client_beat_pids` 二级索引（O(1) 替代 O(U)/O(C) 全表扫描）与未跨越在线/压制边界时的 fast-path（跳过双次 `_online_names_locked` 集合构建）。
  2. `tile_engine.build_geotiff_from_tiles`：`rasterio.open` / `_write_tile_array` / `dst.close()` 全部通过 `asyncio.to_thread` 移出事件循环（单文件 `asyncio.Lock` 保证线程安全），配置显式 `httpx.Limits` 与 `Timeout`。
  3. SQLite 读写与缓存：`_try_connect` 增加 `PRAGMA temp_store=MEMORY`、`cache_size=-8000`（保持 `DELETE` + `synchronous=FULL` 不变）；`schema.py` 增加 4 个热点复合索引；`visits.py` 新增单事务 `_record_visit_bundle_sync`（保留测试 monkeypatch 兼容）；`center.py` 新增代际感知 30s 活跃公告缓存并在管理员发布/修改时失效。
  4. HTTP 连接池复用：`oauth.py` 与 `statistics/codec.py`（`SupabaseClient`）采用事件循环绑定连接池（对齐 `turnstile.py` 模式，保留 `httpx.AsyncClient` 测试补丁兼容），在 `app.py` lifespan 统一关闭。
- **验收**：≥3 个热点路径有量化改善、`backend/tests/test_backend_perf_optimizations.py` 与全量 pytest 通过、HF 红线扫描无真阳性命中。
- **改后数据与结果（Automated Verified）**：
  - `OnlineUserTracker.heartbeat`：p50 `0.583 → 0.004 ms` (**145×**), p95 `0.676 → 0.006 ms` (**113×**)
  - `OnlineUserTracker.reconnect`：p50 `0.597 → 0.004 ms` (**149×**), p95 `0.684 → 0.006 ms` (**114×**)
  - `OnlineUserTracker.api_activity`：p50 `0.005 → 0.002 ms`, p95 `0.011 → 0.004 ms` (**2.75×**)
  - `StatsBroadcaster.broadcast(200)`：p95 `0.142 → 0.118 ms`
  - `SQLite visit_write`（3-tx → 单事务）：p50 `8.147 → 3.455 ms` (**`-57.6%`**), p95 `12.018 → 5.086 ms` (**`-57.7%`**)
  - `SQLite announcement_read`（缓存命中）：p50 `0.044 → 0.000 ms`, p95 `0.052 → 0.001 ms` (**52×**)
  - `SQLite global_stats_uncached`：p50 `1.443 → 1.368 ms`, p95 `1.758 → 1.666 ms`
  - `tile_download`（64 瓦片）loop stall max：`13.379 → 12.959 ms`（GDAL I/O 已全量移入线程池，取消/异常正确关闭句柄）
  - `agent_sse`（500 行）：p95 `1.134 → 0.998 ms`
  - 门禁与测试：`uv run pytest -q` **650 passed, 24 subtests**；8/8 仓库门禁通过；HF 红线扫描仅命中体积云 `maxRayDistance` 已知误报，`deploy/.env` 0 命中。
  - **待真机/线上验证**：HF Space `/data` 网络盘实际 `visit_write` fsync 延迟与多并发长连接 TLS 复用效果。
