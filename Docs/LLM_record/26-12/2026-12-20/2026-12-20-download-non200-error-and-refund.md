# 2026-12-20 瓦片下载非 200 状态码识别、失败快速熔断与额度全额退还

## 元信息

- **日期与时间**：2026-12-20
- **任务等级**：L2（线上故障诊断与后端健壮性优化）
- **关联模块**：`backend/domains/tiles/download/tile_engine.py`、`backend/domains/tiles/download/download.py`、`frontend/src/domains/ol/components/MyDownloadTasks.vue`

## 问题分析

### 1. 线上天地图 `418` 实测诊断结论

对比线上 HF Space 日志、本机直连与 VPS 代理（`vpn.negiao.cn/proxy/...`）实测结果：

| 请求路径 | 携带参数与头 | 返回 | 结论 |
|---|---|---|---|
| HF Space (`negiao-webgis.hf.space`) | 有效 `tk` + `tile_engine.py` 完整浏览器头 + Referer | **`418`**（首请求即拦截） | 被天地图 WAF 拦截 |
| 本机直连 | 有效 `tk` + `tile_engine.py` 完全相同请求头 | **`200`**（`image/jpg`, 10,616 B） | 请求头与 `tk` 均有效 |
| VPS 代理（`vpn.negiao.cn/proxy/...`） | 有效 `tk` + 浏览器 UA（含/不含 Referer） | **`200`**（`image/jpg`, 10,616 B） | VPS 出口未被拦截 |
| 本机 / VPS 代理 | 无 `tk` 或无效 `tk` | **`418`**（`CloudWAF: 您的请求疑似攻击行为！`） | 触发 CloudWAF |
| 本机直连 | 有效 `tk` + 空 UA / 裸请求 | **`403`**（`code:301012` 权限类型错误） | 缺浏览器 UA 被拒 |

- 同份 HF 日志中 `ipwho.is` 返回 `429`、`ip-api.com` 返回 `403`，进一步印证 HF Space 共享机房出口 IP 信誉受限。
- **因此**：`tile_engine.py` 请求头与 `tk` 本身无误，418 源于 **HF Space 出口 IP/机房段被天地图 CloudWAF 拦截**。遵循 HF Space 平台红线，不在主后端内置代理/隧道绕行。

### 2. 日志暴露的后端缺陷

1. **全失败仍标 `success`**：24/24 瓦片全返回 `418` 时，仍写出了 `6.86 KB` 空白 GeoTIFF 并标记 `status="success"` / `message="Ready"`（虽退还了配额，但前端误报成功并下载空图）。
2. **首瓦片被拒未快速失败**：种子瓦片第 1 次就返回 `418`，仍继续并发请求全部 24 片（大图场景会发出数百/数千次无效请求）。
3. **种子瓦片失败后重复抓取**：`tile_engine.py` 原判断 `if not (seed_data is not None and x == min_x and y == min_y)`，种子失败时会再抓取一次 `(min_x, min_y)`。
4. **告警日志明文打印敏感 query 参数**：`tile_engine.py` 的 `logger.warning(..., url)` 把 `tk` / `key` 原样输出到日志。
5. **非 200 状态码信息丢失**：`_fetch_tile_bytes` 返回 `None` 吞掉了具体状态码（`401/403/404/418/429/5xx` 或网络错误），上层无法向前端说明失败原因。

## 方案设计

1. **`tile_engine.py`**：
   - 新增 `NON_RETRYABLE_STATUS_CODES = frozenset({401, 403, 418})`（鉴权/权限/WAF 拦截，不重试）。
   - 新增 `TileFetchStats` 统计非 200 状态码计数、网络错误计数、空瓦片计数，以及安全的上游错误提示摘要。
   - 新增 `TileDownloadUpstreamError` 与 `describe_tile_fetch_error()`，将状态码映射为清晰的中文失败原因（不暴露敏感 key）。
   - 新增 `_redact_url_for_log()`，在告警日志中脱敏 `tk`/`key`/`token`/`access_token`/`apikey`/`api_key`/`sig`/`signature`。
   - 种子瓦片若命中 `401`/`403`/`418`，**立即抛出 `TileDownloadUpstreamError` 快速失败**，不再请求其余瓦片，也不写出空 GeoTIFF。
   - 修复种子瓦片重复抓取：`if not (x == min_x and y == min_y)`。
   - 保持 `_fetch_tile_bytes` 与 `_fetch_tile_for_coords` 的 `stats` 为可选参数，兼容既有调用方。
   - `build_geotiff_from_tiles` 返回 dict 追加 `http_error_counts`、`network_errors`、`failed_tiles`。
2. **`download.py`**：
   - 捕获 `TileDownloadUpstreamError`：清理临时输出文件、更新任务 `status="failed"` + `progress=0` + `tiles_downloaded=0` + 清晰 `message`、全额退还 `pre_deducted` 配额。
   - `downloaded_tiles == 0` 时：清理空白 `.tif`，按 `describe_tile_fetch_error` 组装异常 `message`，置为 `failed` 并全额退还 `pre_deducted`。
   - 部分成功（`downloaded_tiles > 0` 且存在非 200/网络错误）：仍标 `success` 并按 `actual_tiles` 结算，但在 `message` 追加简要提示（如 `（部分瓦片失败：4 片，HTTP 429）`）。
   - 通用异常分支也顺手清理残留输出文件。
3. **`MyDownloadTasks.vue`**：
   - 任务卡片在 `status === 'failed' && task.message` 时展示失败原因文本（使用现有主题 token），与进度坞保持一致。

## 验收标准

- 种子瓦片返回 `401`/`403`/`418` 时只发起 1 次 HTTP 请求，任务置 `failed`、`file_ready=false`、返回对应中文错误原因、不生成空白 `.tif`、全额退还预扣额度。
- 种子瓦片返回 `404` 时不重复请求 `(min_x, min_y)`；若最终 `downloaded_tiles == 0`，任务置 `failed` 并全额退还额度。
- 部分成功时仍返回 `success`，消息中包含失败片数与主状态码，配额按实际下载瓦片数结算。
- 告警日志不再打印 `tk`/`key` 明文。
- 相关 pytest、typecheck、eslint、仓库门禁脚本全部通过。

## 验证结果

### Automated Verified

- 后端定向回归：`cd backend && uv run pytest tests/test_download_non200_error.py tests/test_download_cancel_refund.py tests/test_download_quota_estimate.py -q` → **15 passed**（1.02s）。
- 后端全量回归：`cd backend && uv run pytest -q` → **546 passed, 7 warnings, 24 subtests passed**（5.55s）。
- 前端类型检查与 lint：`cd frontend && npm run typecheck && npx eslint src/domains/ol/components/MyDownloadTasks.vue --max-warnings=0` → **退出码 0，零报错零告警**。
- 仓库一致性门禁（同步 `Docs/Guide/backend-structure.md` 后复跑）：
  - `python Scripts/CheckStructureTree.py --quiet` → 文档 918 / 磁盘 918 / 漏登记 0 / 幽灵 0
  - `python Scripts/CheckDocumentation.py --quiet` → 后端结构树 141 / 141 / 漏登记 0 / 幽灵 0；TODO 索引 46 / 漏索引 0
  - `python Scripts/CheckConfigRegistry.py -q` → 通过
  - `python Scripts/CheckDomainDeps.py frontend/src` → TOTAL 0
  - `python Scripts/CheckVueParadigm.py frontend/src` → 范式化组件 88 个，全部通过
  - `python Scripts/CheckUiConventions.py` → 通过（硬编码色值 672 ≤ 基线 703）
  - `python Scripts/CheckVersionConsistency.py` → OK `V3.7.44`

### Needs Real-Device / Manual Verification

- 部署到 HF Space 后再次发起天地图影像下载任务：预期首片返回 `418` 后**立即停止**（不再发剩余 23 片请求），任务状态为 `failed`、`file_ready=false`、不生成空白 `.tif`、前端进度坞与「我的任务」卡片均显示中文 `HTTP 418` 拦截原因，且预扣额度全额退还。
- 部署后验证后端告警日志中天地图 `tk` / 高德 `key` 已脱敏为 `***`（如仍看到 `httpx` INFO 原始 URL，建议在生产环境把 `httpx` logger 级别调至 `WARNING` 并轮换此前贴入会话的 `tk`/`key`）。
- 本机 SSH 代理端口 `127.0.0.1:3090` 测试时未监听，未能 `ssh Azure-NEGIAO` 登录 VPS；但已通过公网 `https://vpn.negiao.cn/proxy/...` 端到端验证 VPS 代理链路本身返回 `200 OK`。

## 变更文件清单（实际）

- `backend/domains/tiles/download/tile_engine.py`
- `backend/domains/tiles/download/download.py`
- `backend/tests/test_download_non200_error.py`（新增）
- `frontend/src/domains/ol/components/MyDownloadTasks.vue`
- `Docs/Guide/backend-structure.md`
- `Docs/LLM_record/26-12/2026-12-20/2026-12-20-download-non200-error-and-refund.md`（新增）
