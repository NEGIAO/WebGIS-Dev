# AI 影像地理重建导出上游错误分类与去重提示

- **日期**：2026-12-26
- **状态**：已完成

## 实施说明

- 为满足架构门禁 `PY>850=2/2`，将 `GeorefTileUpstreamError`、`HARD_BLOCK_STATUS_CODES`、`is_tianditu_template`、`classify_upstream_failure`、`sample_probe_coords` 抽离到独立模块 `backend/domains/tiles/georef/upstream_errors.py`，并同步登记至 `Docs/Guide/backend-structure.md`。
- `_probe_zoom_valid()` 保留返回 `bool` 的既有契约，改用可选 `stats: Optional[TileFetchStats] = None` 输出参数（与 `_fetch_tile_bytes` 风格一致），兼容已有测试 monkeypatch。

## 验证结果

### Automated Verified
- `cd backend && uv run pytest tests/test_georef_zoom_fallback.py tests/test_tile_engine_ssrf.py tests/test_georef_restore_endpoints.py -q`：`47 passed`
- `cd frontend && npm run typecheck`：通过（0 errors）
- `npx eslint src/api/georef.ts src/domains/common/data-import/composables/useGeorefExport.ts src/locales/zh-CN/misc.ts src/locales/en-US/misc.ts tests/georef/georefStudioPanel.test.ts --max-warnings=0`：通过（0 warnings, 0 errors）
- `npx vitest run tests/georef/georefStudioPanel.test.ts`：`8/8 passed`
- `python Scripts/CheckArchGuardrails.py --quiet`：通过（FE SCC=0, BE SCC=0, barrels=7/7, inlineVue>150=0, PY>850=2/2）
- `python Scripts/CheckStructureTree.py --quiet`：后端结构树 204/204，漏登记 0，幽灵条目 0
- `python Scripts/CheckDocumentation.py --quiet`：通过

### Needs Real-Device / Manual Verification
- 在 HF Space 部署后端环境下使用「天地图影像 z18」点击导出，确认后端立即短路返回 `502` + `code: GEOREF_TIANDITU_BACKEND_BLOCKED`，且前端仅弹出**一条**提示，明确告知后端无法代理天地图并建议切换其他底图（如 Google 影像）或在本地部署后使用。

## 背景与根因

用户在「AI 影像地理重建 → 1 导出」中选择 `天地图影像` `z18` 导出时，仍收到两条重复错误 toast：
- `502, 当前范围在可用缩放层级内均无有效影像（瓦片为空或仅返回「无影像」占位图），请更换范围或切换底图`
- `当前范围在可用缩放层级内均无有效影像（瓦片为空或仅返回「无影像」占位图），请更换范围或切换底图`

排查定位出两个根因：

1. **后端丢失上游真实错误原因**（`georef_engine.py` + `router.py`）：
   - `tile_engine.py` 已有 `TileFetchStats`（记录 401/403/404/418/429/5xx、网络错误、空瓦片）与 `TileDownloadUpstreamError`，但 `_probe_zoom_valid()` 调用 `_fetch_tile_bytes()` 时未传入 `stats`。
   - 因此 HF Space 等海外后端访问天地图被拦截/鉴权失败/超时时，全部被吞并成笼统的 `RuntimeError("当前范围在可用缩放层级内均无有效影像……")`，统一返回 HTTP 502，且无结构化 `code`；同时 `_resolve_valid_zoom()` 在首个层级已遭遇 401/403/418/429 或网络封禁/超时时仍盲目向下回退 5 个层级。
2. **前端双弹 toast 且未区分错误码**（`api/georef.ts` + `useGeorefExport.ts`）：
   - `apiGeorefExport` 未传 `silent: true`，导致 `backendAPI` 拦截器与 `useGeorefExport` 的 `catch` 各弹一次错误 toast。
   - `useGeorefExport` 未按 `detailCode` 解析上游失败原因，无法针对「后端无法访问天地图」明确提示切换其他底图或本地部署使用。

## 设计方案

### 后端
1. `backend/domains/tiles/georef/georef_engine.py`：
   - 新增结构化异常 `GeorefTileUpstreamError(RuntimeError)`（含 `code`、`upstream_status`、`retryable`）。
   - 新增 `_is_tianditu_template(url)`（匹配 `tianditu.gov.cn` / `tianditu.com` 主机名）与 `_classify_upstream_failure(url, status_counts, network_errors, empty_tiles)`：
     - 401 / 403 / 418 / 429：天地图返回 `GEOREF_TIANDITU_BACKEND_BLOCKED`；其他底图返回 `GEOREF_UPSTREAM_BLOCKED`。
     - 网络错误/超时（且无非 404 状态码）：天地图返回 `GEOREF_TIANDITU_BACKEND_BLOCKED`；其他底图返回 `GEOREF_UPSTREAM_UNREACHABLE`。
     - 5xx / 其他异常状态码：返回 `GEOREF_UPSTREAM_ERROR`。
     - 纯空瓦片 / 404 / 占位图：返回 `GEOREF_NO_IMAGERY`。
   - `_probe_zoom_valid()` 接入 `TileFetchStats` 并返回 `(valid, stats)`。
   - `_resolve_valid_zoom()` 在遇到不可重试的鉴权/拦截状态码（401/403/418/429）或整层网络失败时立即短路抛错，不再浪费 5 层回退探测。
   - `export_png()` 捕获 `TileDownloadUpstreamError` 并统一转换为 `GeorefTileUpstreamError`。
2. `backend/domains/tiles/georef/router.py`：
   - `/api/georef/export` 捕获 `GeorefTileUpstreamError`，返回结构化 `detail: { code, message, retryable, upstream_status? }`：
     - `GEOREF_UPSTREAM_UNREACHABLE` → HTTP `504`
     - `GEOREF_UPSTREAM_BLOCKED`（429） → HTTP `429`
     - `GEOREF_NO_IMAGERY` → HTTP `422`
     - `GEOREF_TIANDITU_BACKEND_BLOCKED` / `GEOREF_UPSTREAM_BLOCKED` / `GEOREF_UPSTREAM_ERROR` → HTTP `502`

### 前端
1. `frontend/src/api/georef.ts`：
   - `apiGeorefExport` 配置 `silent: true`，交由调用方统一弹出一条精确提示，消除重复 toast。
2. `frontend/src/domains/common/data-import/composables/useGeorefExport.ts`：
   - 新增 `resolveGeorefExportErrorMessage(error, t)` 按 `error.detailCode` 解析结构化原因并映射本地化文案。
3. `frontend/src/locales/zh-CN/misc.ts` 与 `en-US/misc.ts`：
   - 新增 `georef.errTiandituBackendBlocked`、`georef.errUpstreamBlocked`、`georef.errUpstreamUnreachable`、`georef.errNoImagery`。

## 验收标准

- 天地图瓦片被后端拦截（403/418/429/401）或网络超时时，立即短路返回 `502` + `code=GEOREF_TIANDITU_BACKEND_BLOCKED`（不再盲目回退 5 层）。
- 非天地图 404/占位图返回 `422` + `code=GEOREF_NO_IMAGERY`；非天地图网络超时返回 `504` + `code=GEOREF_UPSTREAM_UNREACHABLE`；非天地图 403/418 返回 `502` + `code=GEOREF_UPSTREAM_BLOCKED`。
- 前端仅弹出**一条**明确错误 toast，针对天地图后端受限清晰建议切换其他底图（如 Google 影像）或在本地部署后使用。
- 后端 pytest、前端 typecheck / eslint / vitest 与仓库一致性检查全部通过。

## 涉及文件

- `backend/domains/tiles/georef/georef_engine.py`
- `backend/domains/tiles/georef/router.py`
- `backend/tests/test_georef_zoom_fallback.py`
- `frontend/src/api/georef.ts`
- `frontend/src/domains/common/data-import/composables/useGeorefExport.ts`
- `frontend/src/locales/zh-CN/misc.ts`
- `frontend/src/locales/en-US/misc.ts`
- `frontend/tests/georef/georefStudioPanel.test.ts`
