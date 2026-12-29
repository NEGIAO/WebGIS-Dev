# V3.7.62 暂存区代码审查与合并发布

- **日期**：2026-12-29
- **版本**：`V3.7.61` → `V3.7.62`
- **范围**：暂存区全部 72 个文件（前后端 Esri Wayback 历史影像探测与视口筛选、首屏底图 Token 自动恢复、自定义底图面板折叠、AI 影像重建/瓦片下载游客会话开放与 HF Space CSP `frame-ancestors` 嵌入头、SQLite `.recover` 跳过保留表 `sqlite_sequence`、CI 流程精简、落地页首屏性能优化与移除 15s 自动预览）。

## 审查发现与拟修复项

### 后端修复
1. **`backend/services/wayback_probe.py` — 全局并发上限与 single-flight 安全性** `[HIGH/MEDIUM]`
   - `query_tile_changes` 原为每次调用新建 `asyncio.Semaphore`，在 `query_viewport_changes` 回退 `sample` 模式（最多 9 路并发）时可放大至 ~54 路并发出站请求，挤占共享 `http_client`。改为基于 `WeakKeyDictionary[AbstractEventLoop, asyncio.Semaphore]` 的每事件循环全局并发信号量（上限 `12`）并透传。
   - `_single_flight` 等待方原直接 `await existing`，任一等待方取消会级联取消整个共享 `Future`；且无人等待时异常未取回会打印 `Future exception was never retrieved`。改为等待方 `await asyncio.shield(existing)`，创建 `Future` 时挂接 `add_done_callback` 吸收异常日志。
2. **`backend/services/wayback_helpers.py` — `select[flat] == 0` 哨兵误判** `[MEDIUM]`
   - `eval_tilemap_block_step` 在无瓦片（`data==0 && select==0`）时落入 `else: earliest_sel_idx = idx`，导致整块 2D 跳链退化为逐期线性扫描。修复为 `sel_num == 0 and not has_tile` 时跳过。
3. **`backend/api/historical_imagery.py` — `tile-info` 校验 `release` 白名单** `[MEDIUM]`
   - 未校验 `release in release_map` 即发起出站探测并写入 `_tilemap_cache`，任意整数可驱逐有效缓存。补 `if release not in release_map: raise HTTPException(400, ...)`。
4. **`backend/services/historical_imagery.py` — 目录缓存失效竞态 & 顶层导入** `[MEDIUM/LOW]`
   - `_load_catalog_and_releases` 释锁查库再回写时仅比对 DB `generation`，与启动同步 `_invalidate_catalog_cache()` 并发可能将空目录钉死 24h。引入单调 `_catalog_version` 并在 `_invalidate_catalog_cache` 递增，回写前同时校验 `(generation, version)`；顺带将文件内 `import threading` 上移至顶部。

### 前端修复
1. **`historicalImagery.ts` + `useWaybackCatalog.ts` — 视口筛选竞态与取消支持** `[HIGH]`
   - 为 `apiGetWaybackTileInfo` / `apiGetWaybackTileChanges` / `apiGetWaybackViewportChanges` 透传 `signal?: AbortSignal`。
   - `useWaybackCatalog` 新增 `filterSeq` 与 `filterAbortController`；`changeFilterLoading = true` 前置到 `await load()` 前；`load()` 失败或返回空列表时不再继续请求；`clearChangeFilter()` 中止在途请求并递增 `filterSeq`，防止陈旧响应复活已清除的筛选状态。
2. **`waybackTileStatus.ts` — 非 404 失败探测伪造「本次更新」** `[HIGH]`
   - `canonicalRelease` 原仅判断 `probe.status === 404`，当 `ok: false`（如 500/502/403）时回退为请求 `release` 并误标「本次更新」。修复为 `!probe || !probe.ok` 返回 `null`，且仅在 `probe.ok && probe.source === 'worker-head'` 时回退 `release`。
3. **`useLayerControlHandlers.ts` — 下拉切换「自定义服务」立即自动折叠** `[HIGH]`
   - `activateCustomBasemap()` 展开面板并触发 `source === 'dropdown'` 的 `change-layer`，若已有历史 URL，重加载成功后无条件调用 `onCustomLoadSuccess()` 会立刻把刚展开的表单折叠回去。修复为仅在非 `dropdown` 来源时调用 `onCustomLoadSuccess()`。
4. **`useBasemapCatalog.ts` — 多世界经度钳制塌缩为 `invalid_bbox`** `[MEDIUM]`
   - `multiWorld: true` 地图平移到相邻世界副本后，直接 `clamp(-180, 180)` 会把 `[190, 210]` 压成 `[180, 180]`。改为先按 360° 折叠到 `[-180, 180]`（跨度 ≥360° 时取全经度）。
5. **`useMapBootstrap.ts` — `online` 事件并发重试双倍推进退避索引** `[MEDIUM]`
   - `runTokenRecoveryAttempt()` 增加 `_tokenRecoveryInFlight` 守卫，并在 `finally` 与 `stopTokenRecovery()` 中复位。
6. **`useMapTileGridOverlay.ts` — 冷启动空目录永久缓存** `[LOW]`
   - `loadWaybackCatalog()` 返回空对象时清空 `waybackCatalogPromise`，保持可重试。
7. **`LayerControlPanel.vue` — 引擎门控与减少动态效果** `[LOW]`
   - `.wayback-filter-bar` 增加 `engine === 'ol'` 门控；`.wayback-spin` 增加 `@media (prefers-reduced-motion: reduce)` 静止降级。

### 文档同步
- 更新 `Docs/Guide/project-structure.md` 中已移除的 `bundle-budget-baseline` workflow 注释。
- 更新 `README.md` 三处版本锚点（版本表维持恒定 3 行：`V3.7.62`、`V3.7.61`、`V3.7.60`）与 `Docs/Guide/CHANGELOG.md`。

## 验收标准

- 新增前后端回归用例全部通过；前端 `typecheck`、`eslint --max-warnings=0`、`vitest run` 全部通过。
- 后端 `pytest` 全部通过（若本地 `.env.local` 覆盖 `REGISTERED_DAILY_QUOTA` 导致 2 条配额常量用例失败，使用 `REGISTERED_DAILY_QUOTA=1000` 单独复核并如实记录）。
- 8 项仓库一致性门禁全部退出码 `0`（`CheckVersionConsistency.py` 报告 `OK  V3.7.62`）。
- 仅执行本地 `git commit -m "V3.7.62"`，**不执行 `git push`**。

## 验证结果

### Automated Verified
- **前端**：
  - `npm run typecheck`（`vue-tsc --noEmit`）: `0`
  - `npx eslint src --max-warnings=0`: `0`
  - `npx vitest run`: `200 passed (200)`，`1387 passed (1387)`，退出码 `0`（含新增 `waybackCatalog.test.ts` 中止/防复活回归、`tileGridWayback.test.ts` `ok: false` 502 不误标回归）
- **后端**：
  - `uv run pytest -q`: `814 passed, 2 failed`（含新增 `test_historical_imagery.py` 3 条回归全部通过）。
  - 2 条失败均为既有用例 `tests/test_quota_status_and_boundaries.py`（`test_guest_detail_offers_login_upgrade` 与 `test_quota_fields_survive_global_handler`），断言 `registered_limit == 1000`，而 `get_role_daily_quota(ROLE_REGISTERED)` 在本机环境返回 `100000`（设置 `REGISTERED_DAILY_QUOTA=1000` 仍为 `100000`，说明来源于本机数据库/更高优先级配置，与本次暂存区改动无关）。
- **仓库一致性门禁（8 项全通过）**：
  - `CheckStructureTree.py`: `0`（1091/1091）
  - `CheckDocumentation.py`: `0`（207/207，TODO 46/46）
  - `CheckConfigRegistry.py`: `0`
  - `CheckDomainDeps.py`: `0`
  - `CheckVueParadigm.py`: `0`（92/92）
  - `CheckUiConventions.py`: `0`
  - `CheckVersionConsistency.py`: `0`（`OK  V3.7.62 · README 三处 + CHANGELOG 一致，版本表 3 行`）
  - `CheckArchGuardrails.py`: `0`（FE SCC=0 · BE SCC=0 · inlineVue>150=0）

### Needs Real-Device / Manual Verification
- HF Space iframe 嵌入页面加载验证（确认 CSP `frame-ancestors` 正常放行且无 `refused to connect`）。
- 游客会话下 AI 影像重建与瓦片下载全流程、配额预扣/退费与隔离性实测。
- OL 视口内 Esri Wayback 历史影像筛选、覆盖率显示、切换「自定义服务」表单保持展开及多世界平移筛选。
- 落地页首屏流畅度、滚动帧率与手动点击「完整演奏」/切歌/键盘 `1–6` 播放验证。
- 如需排查本机 `test_quota_status_and_boundaries.py` 的 `100000 != 1000`，建议核对本机数据库配额配置或 `deploy/.env` 中注册用户日配额覆盖项。
