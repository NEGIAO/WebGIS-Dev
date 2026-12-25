# WebGIS 安全告警审计与修复设计日志（2026-12-25）

- **日期与时间**：2026-12-25（UTC+8）
- **等级判定**：**L3**（涉及后端 SSRF 出站安全边界重构及跨前后端多模块安全修复；严格执行「先落日志设计 → 持续实施 → 验证自纠 → 回填结果 → 同步结构文档与版本号」，严禁 `git push`）
- **对应版本**：`V3.7.52`（自 `V3.7.51` 递增）

---

## 1. 任务目标与验收标准

### 1.1 任务背景
GitHub Code Scanning 共报告 311 条 open 告警（用户背景提及 312，含 Dependabot 1 条 Pillow `CVE-2026-137940` 合计 312）：
- 质量类（非安全）：250 条（`note`: 193，`warning`: 52，`error`: 5）——本轮不动。
- 安全类（Code Scanning）：61 条（`critical`: 2，`high`: 23，`medium`: 36）。
- Dependabot：1 条（`#188` Pillow `CVE-2026-137940` / `GHSA-rr9w-vmjp-9cg9`）。

### 1.2 验收标准
1. 必修 Critical SSRF ×2（`#661`, `#662`）补齐完整纵深防御：仅 `http`/`https`、拦截私网/回环/链路本地/CGNAT/云元数据（`169.254.169.254` 等）、DNS 实时解析防 rebinding（含 TCP 建连阶段 IP 绑定）、逐跳重定向校验（上限 5 跳）、响应体积（`Content-Length` + 流式 8 MiB）与超时上限钳制；保持 `deploy/.env` 中 `PROXY_ALLOW_PRIVATE_HOSTS=false`、`DOWNLOAD_ALLOW_PRIVATE_HOSTS=false` 语义不变。
2. High 安全类逐条核对数据流，真问题修复、误报说明理由不改语义。
3. Medium Log Injection ×30 在日志格式化层统一剥离 CR/LF 及 Unicode 行分隔符，不逐处修改 30 个调用点。
4. Worker `postMessage` origin ×5 判定误报不改代码；`frontend/public/cesium/` vendored 目录不动；Pillow 不升级不改代码。
5. 新增 SSRF / 日志脱敏 / 原型污染 / 动态方法调用 / URL hostname 校验回归测试；全量后端 `pytest`、前端 `typecheck` / `eslint` / `vitest` / `build`、仓库门禁（`CheckStructureTree` / `CheckDocumentation` / `CheckConfigRegistry` / `CheckDomainDeps` / `CheckVueParadigm` / `CheckUiConventions` / `CheckVersionConsistency` / `CheckArchGuardrails` / `CheckBundleBudget`）及 HF 红线自查全部通过。
6. 同步 `Docs/Guide/backend-structure.md`、`README.md` 三处、`Docs/Guide/CHANGELOG.md` 并回填本日志实测结果。

---

## 2. 全量安全告警数据流核查与判定矩阵

| 类别 / 编号 | 位置 | 判定 | 核查证据与处置方式 |
|---|---|---|---|
| **Critical ×2** `py/full-ssrf` (`#661`, `#662`) | `backend/domains/tiles/download/tile_engine.py:659, 720` | **真问题（必修）** | `_fetch_tile_bytes` 虽由上层路由调用 `_validate_tile_template_async`，但引擎自身未强制校验协议/私网/DNS、未禁用或逐跳校验重定向、未防 DNS rebinding（TOCTOU）、未检查 `Content-Length` 或钳制超时上限；`georef_engine.py:_resolve_valid_zoom` 的 `AsyncClient` 同样直接传给 `_fetch_tile_bytes`。**方案**：下沉公用护栏至 `core/net_guard.py`（`SSRFBlockedError`、`resolve_public_ips`、`validate_outbound_url`、`SafeAsyncNetworkBackend`、`build_ssrf_safe_transport`），并在 `tile_engine.py` 与 `georef_engine.py` 全链路接入。 |
| **High ×1** `js/xss-through-dom` (`#384`) | `frontend/src/domains/cesium/modules/route-fly/routeSerialize.ts:86` | **误报（不改代码）** | 数据来自 `advancedControllers.ts` 本地文件选择器（`.geojson,.json,.kml,.kmz`）。`parseRouteKml` 使用 `new DOMParser().parseFromString(text, 'text/xml')` 创建游离惰性 `XMLDocument`，仅读取 `<coordinates>` 的 `textContent` 并转为有限数值 `Number` 构造 `Cesium.Cartographic`；全程不写入 `innerHTML`，不挂载到活跃 DOM。 |
| **High ×2** `js/incomplete-url-substring-sanitization` (`#417`, `#418`) | `frontend/src/domains/cesium/constants/basemapProviderFactory.ts:596`、`frontend/src/domains/common/basemap/osmTileFallback.ts:34` | **真问题/确认收紧（已修）** | 两处使用 `.includes('openstreetmap.org')` / `.includes('tile.openstreetmap.org')` 判断是否启用 OSM 降级/拦截图过滤，会被 `tile.openstreetmap.org.evil.com` 或 `https://evil.com/?u=tile.openstreetmap.org` 等伪造 URL 绕过或误匹配。**方案**：在 `osmTileFallback.ts` 用 WHATWG `new URL(...)` 解析后严格比对 `hostname`（兼容 `{s}/{z}/{x}/{y}` 占位符与 `/proxy/{target}` 代理前缀），导出 `isOpenStreetMapUrl` 供 `basemapProviderFactory.ts` 复用。 |
| **High ×4** `js/user-controlled-bypass` (`#405`–`#408`) | `frontend/src/app/OAuthCallbackView.ts:87, 109` | **误报（不改代码）** | `status` 与 `ticket` 仅驱动前端回调页 UI 状态分支与调用后端接口。真实安全边界完全在后端强制执行：`POST /api/auth/oauth/{provider}/bind/complete` 强制 `require_account` + 消费一次性 `bind` ticket + 校验 `ticket.username == session.username`（否则 403）；`POST /api/auth/oauth/login/exchange` 强制消费一次性 `login` ticket。伪造 query 参数仅触发后端 400/401/403。 |
| **High ×1** `js/unvalidated-dynamic-method-call` (`#483`) | `frontend/src/domains/common/url-state/urlParamSanitizer.ts:59` | **真问题（必修）** | `PARAM_KEEPERS` 为普通对象，URL 查询键名 `key` 由外部控制；传入 `?valueOf=1`、`?hasOwnProperty=1`、`?__proto__=1` 等键会命中 `Object.prototype` 属性并被作为函数调用导致异常。**方案**：将 `PARAM_KEEPERS` 改为 `ReadonlyMap<string, (value: string) => boolean>`，改用 `.get(key)` 精确白名单查询。 |
| **Medium ×1** `js/prototype-pollution-utility` (`#391`) | `frontend/src/domains/common/app/useLocale.ts:160` | **防御加固（必修）** | `deepMerge` 未过滤 `__proto__` / `constructor` / `prototype` 键且直接访问 `target[key]`。**方案**：显式跳过上述三键，读取 `target[key]` 前校验 `Object.prototype.hasOwnProperty.call(target, key)`，并导出 `mergeLocaleMessages` 供单测覆盖。 |
| **Medium ×30** `py/log-injection` (`#29`–`#35`, `#177`, `#280`–`#282`, `#339`, `#343`–`#345`, `#365`, `#484`, `#524`, `#526`–`#530`, `#590`, `#663`–`#666`, `#721`, `#748`, `#749`) | `ip_geo.py`(10)、`download.py`(11)、`tile_engine.py`(5)、`crs.py`(2)、`webhook.py`(1)、`request_geo.py`(1) | **真问题（统一修复）** | 外部输入/异常信息直接进入日志，若含 `\r`/`\n`/`\u2028`/`\u2029` 可伪造日志行。**方案**：新增 `backend/core/log_sanitizer.py` 提供 `sanitize_log_text` 与 `SanitizingFormatter`（覆盖 `formatMessage` 剥离控制行分隔符并还原 `record.message`，覆盖 `formatException` 转义 `\r`/`\u2028`/`\u2029` 并为异常续行加 `  | ` 缩进）；`app.py` 的 `_SeqFormatter` 继承 `SanitizingFormatter`，`api/monitor.py` 的 `_LogBroadcastHandler` 换用 `SanitizingFormatter`，一处覆盖主日志、uvicorn 与 SSE 日志广播。 |
| **Medium ×5** `js/missing-origin-check` (`#319`, `#320`, `#392`, `#393`, `#550`) | `frontend/public/cesium/Workers/*`(2)、`geoTerrainDecode.worker.ts`、`lercDecode.worker.ts`、`jsonWorker.ts` | **误报（不改代码）** | 均为 Dedicated Web Worker（无 `Window` 跨源 `postMessage` 面，`MessageEvent.origin` 恒为空串，仅接收同源主线程创建方消息）；前两项同时属 `frontend/public/cesium` vendored 目录。 |
| **High 其余：Incomplete multi-character sanitization ×5** (`#389`, `#390`, `#743`–`#745`) | `htmlAttributes.ts:23-24`、`uxInteractionClosure.test.ts:142,156,168` | **误报（不改代码）** | 抽查确认：`htmlAttributes.ts` 主路径用 `DOMParser` + `stripScriptsAndStyles` + `textContent`，正则仅为无 `DOMParser` 环境兜底且输出仅作属性纯文本（不进 `v-html`/`innerHTML`）；`uxInteractionClosure.test.ts` 为测试中剥离 Vue 模板注释检测硬编码中文。 |
| **High 其余：Bad HTML filtering regexp ×3** (`#388`, `#537`, `#720`) | `htmlAttributes.ts:23`、`Scripts/CheckDomainDeps.py:123`、`Scripts/CheckArchGuardrails.py:60` | **误报（不改代码）** | 抽查确认：`htmlAttributes.ts` 同上非安全边界 HTML 净化；两个 Python 脚本均为 CI 门禁静态解析 `.vue` `<script>` 块，无 XSS 风险。 |
| **High 其余：Weak cryptographic hash ×3** (`#150`, `#645`, `#690`) | `backend/api/auth/oauth.py:81`、`email_avatar.py:207`、`agent_chat/upstream_http.py:87` | **误报（不改代码）** | 逐处核查：`oauth.py` 为 HMAC-SHA256 签名 OAuth state；`email_avatar.py` 为 Gravatar 协议要求的邮箱 SHA-256 摘要；`upstream_http.py` 为内存模型缓存键（base_url + api_key 前 12 位摘要）。均非用户口令哈希。 |
| **High 其余：Missing regexp anchor ×2** (`#508`, `#746`) | `getFeatureInfo.ts:62`、`autoTileSource.test.ts:23` | **误报（不改代码）** | 抽查确认：`getFeatureInfo.ts` 用于匹配 WMS XML 节点 `localName`（`featuremember` 或 `*feature`）；`autoTileSource.test.ts` 为单测夹具。 |
| **High 其余：Incomplete string escaping ×1** (`#507`) | `frontend/scripts/check-layer-definitions.mjs:151` | **误报（不改代码）** | 构建检查脚本有意只将历史 Google 瓦片 URL 缺 `?` 的首个 `&` 替换为 `?`（`url.replace('&', '?')`），以正确解析查询参数，不是安全转义。 |
| **High 其余：File system race ×1** (`#333`) | `frontend/scripts/bundle-shaders.mjs:50` | **误报（不改代码）** | 本地构建期 shader bundle 同步脚本，仅读取受版本控制的仓库源码文件。 |
| **Dependabot `#188`** `CVE-2026-137940` (`GHSA-rr9w-vmjp-9cg9`) | `backend/uv.lock` (`pillow`) | **不受影响（不升级、不改代码）** | 全仓检索 `ImageMath` 零命中；后端仅使用 `PIL.Image` / `ImageOps` / `PngImagePlugin`，不调用 `PIL.ImageMath`。 |
| **质量类 ×250** + `frontend/public/cesium/**` | 全仓 | **本轮不动** | 按要求不修质量类告警；不触碰 vendored Cesium 目录。建议仓库侧在 CodeQL workflow 中配置 `paths-ignore: frontend/public/cesium/**`。 |

---

## 3. 选定修复方案与架构设计

### 3.1 后端 SSRF 纵深防御（`core/net_guard.py` + `infra/net_guard.py` + `tile_engine.py` + `georef_engine.py`）
1. **单点复用**：遵循仓库「全仓只有一份 SSRF 实现」原则，在 `backend/core/net_guard.py` 新增：
   - `SSRFBlockedError(ValueError)`：护栏拦截专用异常。
   - `resolve_public_ips(hostname)`：**无缓存实时**解析（规避 60s DNS 缓存滞后与 rebinding 窗口），要求全部 A/AAAA 记录均为公网全局单播地址（拒私网/回环/链路本地/元数据/CGNAT/组播/未指定/IPv4-mapped 私网/zone-id），解析失败或结果为空按 fail-closed 抛出 `SSRFBlockedError`。
   - `validate_outbound_url(url, *, allow_private_hosts=False, resolver=None)`：拒绝控制字符、非 `http`/`https` 协议、非法端口、空主机；剥离 fragment；`allow_private_hosts=False` 时强制字面量 + 实时 DNS 双检。
   - `SafeAsyncNetworkBackend(httpcore.AsyncNetworkBackend)`：在 `connect_tcp` 建连前一刻再次调用 `resolver` 并直接把已校验的公网 IP 字面量传给底层 `AnyIOBackend.connect_tcp`，而 `httpcore` 在 `start_tls` 仍使用原始域名做 SNI 与证书校验，彻底消除 DNS rebinding TOCTOU；`connect_unix_socket` 恒拒绝。
   - `build_ssrf_safe_transport(...)`：构建 `trust_env=allow_private_hosts` 且挂载 `SafeAsyncNetworkBackend` 的 `httpx.AsyncHTTPTransport`。
2. **`domains/tiles/infra/net_guard.py`**：转接导出上述 5 个新符号。
3. **`domains/tiles/download/tile_engine.py`**：
   - 读取 `_DOWNLOAD_ALLOW_PRIVATE_HOSTS = get_bool("DOWNLOAD_ALLOW_PRIVATE_HOSTS", False)`。
   - 增加 `MAX_TILE_BYTES = 8 * 1024 * 1024`、`MAX_REDIRECTS = 5`、`MAX_TILE_TIMEOUT = 60.0`、`_REDIRECT_STATUS_CODES = {301, 302, 303, 307, 308}`。
   - `build_geotiff_from_tiles`：入口预检模板协议与字面量、钳制超时 `[1.0, 60.0]`、强制 `follow_redirects=False`、`trust_env=_DOWNLOAD_ALLOW_PRIVATE_HOSTS`、`transport=build_ssrf_safe_transport(...)`。
   - `_fetch_tile_bytes`：抽取 `_perform_single_tile_request` 统一 `stream`/`get` 分支（同时维持文件行数 `< 850` 满足 `CheckArchGuardrails`）；逐跳重定向循环（最多 5 跳），每一跳发出前调用 `_validate_tile_url_async` 并按该跳 URL 重新生成防盗链 Referer；遇到 `200` 先校验 `Content-Length` 再做流式/整包字节上限截断；遇 `SSRFBlockedError` 或嵌套在 `httpx.RequestError` 内的 `SSRFBlockedError` 立即上抛，不重试。
4. **`domains/tiles/georef/georef_engine.py`**：`_resolve_valid_zoom` 使用 `follow_redirects=False`、`trust_env=_DOWNLOAD_ALLOW_PRIVATE_HOSTS`、`timeout=httpx.Timeout(10.0, connect=5.0)`、`transport=build_ssrf_safe_transport(...)`。

### 3.2 日志格式化层统一防注入
- 新增 `backend/core/log_sanitizer.py`：`sanitize_log_text` + `SanitizingFormatter`。
- `backend/app.py`：`_SeqFormatter` 继承 `SanitizingFormatter`（覆盖主日志与 uvicorn 全部 logger）。
- `backend/api/monitor.py`：`_LogBroadcastHandler` 使用 `SanitizingFormatter`（覆盖本地 SSE 实时日志流）。

### 3.3 前端三项修复
- `frontend/src/domains/common/app/useLocale.ts`：`deepMerge` 过滤 `__proto__`/`constructor`/`prototype` 并用 `Object.prototype.hasOwnProperty.call` 读取 `target[key]`；导出 `mergeLocaleMessages`。
- `frontend/src/domains/common/url-state/urlParamSanitizer.ts`：`PARAM_KEEPERS` 改为 `ReadonlyMap`，使用 `.get(key)`。
- `frontend/src/domains/common/basemap/osmTileFallback.ts` 与 `basemapProviderFactory.ts`：WHATWG `URL` 解析后比对 `hostname`（兼容模板占位符与 `/proxy/` 前缀），保持 `basemapProviderFactory.ts` 行数不超基线 733。

---

## 4. 改动文件清单
- 新增：
  - `backend/core/log_sanitizer.py`
  - `backend/tests/test_tile_engine_ssrf.py`
  - `backend/tests/test_log_sanitizer.py`
  - `frontend/tests/security/securityFixes.test.ts`
  - `Docs/LLM_record/26-12/2026-12-25/2026-12-25-security-alerts-audit-and-fix.md`
- 修改：
  - `backend/core/net_guard.py`
  - `backend/domains/tiles/infra/net_guard.py`
  - `backend/domains/tiles/download/tile_engine.py`（总行数 `844`，低于 `PY_MAX_LINES=850`）
  - `backend/domains/tiles/georef/georef_engine.py`
  - `backend/app.py`
  - `backend/api/monitor.py`
  - `backend/tests/test_download_non200_error.py`
  - `frontend/src/domains/common/app/useLocale.ts`
  - `frontend/src/domains/common/url-state/urlParamSanitizer.ts`
  - `frontend/src/domains/common/basemap/osmTileFallback.ts`
  - `frontend/src/domains/cesium/constants/basemapProviderFactory.ts`（总行数保持 `733`，未突破基线）
  - `frontend/tests/url-state/panelUrlState.test.ts`
  - `Scripts/bundle-budget-baseline.json`（`cesium_container_gzip_kb` `186.02→186.03 kB`，`entry_closure_gzip_kb` `85.21→85.27 kB`）
  - `Docs/Guide/backend-structure.md`
  - `Docs/Guide/CHANGELOG.md`
  - `README.md`（三处同步为 `V3.7.52`，版本演进表恒定 3 行）

*确认未改动：`frontend/public/cesium/**`、`deploy/.env`、`backend/uv.lock`（Pillow）及 250 条质量类告警。*

## 5. 实测验证结果
### 5.1 Automated Verified
- 后端定向安全测试（`uv run python -m pytest tests/test_tile_engine_ssrf.py tests/test_log_sanitizer.py tests/test_net_guard.py tests/test_ssrf_outbound_guards.py tests/test_download_boundaries.py tests/test_download_non200_error.py -q`）：**80 passed, 1 warning (1.21s)**。
  - 首轮曾发现 2 处：① `CONFIG_CATALOG["PROXY_ALLOW_PRIVATE_HOSTS"]["default"]` 为布尔 `False` 而非字符串 `"false"`；② `tile_engine._perform_single_tile_request` 包装 `httpx.Response` 时丢弃了单测 `_FakeResponse.json()`。已立即修正并在复跑中全绿。
- 后端全量测试（`uv run python -m pytest -q`）：**724 passed, 4 warnings, 24 subtests passed (11.50s)**。
- 前端类型检查（`npm run typecheck` / `vue-tsc --noEmit`）：**通过（exit 0）**。
- 前端 ESLint（`npx eslint src --max-warnings=0`）：**通过（0 warnings, exit 0）**。
- 前端全量单测（`npx vitest run`）：**174 test files passed (174), 1162 tests passed (1162) (8.82s)**（含新增 `tests/security/securityFixes.test.ts` 2 例与 `tests/url-state/panelUrlState.test.ts` 23 例）。
- 前端构建（`npm run build`）：**通过（built in 8.88s, exit 0）**。
- 仓库门禁脚本（从仓库根执行）：
  - `CheckStructureTree.py --quiet`：文档条目 `1032` / 磁盘 `1032`，漂移 `0`（PASS）
  - `CheckDocumentation.py --quiet`：后端结构树 `196/196`，TODO 索引 `46/46`，漂移 `0`（PASS）
  - `CheckConfigRegistry.py -q`：PASS
  - `CheckDomainDeps.py frontend/src`：`TOTAL: 0`（PASS）
  - `CheckVueParadigm.py frontend/src`：89 个范式化组件全部通过（PASS）
  - `CheckUiConventions.py`：`z-index=0 / select=0 / svg=12 / hex=172`（PASS）
  - `CheckVersionConsistency.py`：`OK V3.7.52 · README 三处 + CHANGELOG 一致，版本表 3 行`（PASS）
  - `CheckArchGuardrails.py --quiet`：`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`（PASS）
  - `CheckBundleBudget.py`：因 `useLocale.ts`/`urlParamSanitizer.ts`/`osmTileFallback.ts` 安全校验增加 `cesium_container_gzip_kb +0.01 kB`（`186.02→186.03`）与 `entry_closure_gzip_kb +0.06 kB`（`85.21→85.27`），其余指标 `+0.00 kB`；经 `--update --allow-increase` 更新基线后复跑 **PASS（exit 0）**。
- HF Space 平台红线自查（`Force_command.md` §5.2）：
  - `backend/`、`deploy/`、`frontend/src/`、`.github/` 正则扫描命中 38 处，全部为已知假阳性 `xRay`（体积云 `maxRayDistance` 参数/shader/文案）；无新增红线词。
  - `deploy/.env` 核实：`PROXY_ALLOW_PRIVATE_HOSTS=false`、`DOWNLOAD_ALLOW_PRIVATE_HOSTS=false`、`PROXY_RATE_LIMIT=600`，`BAD_ENV_LINES=[]`。

### 5.2 Needs Real-Device / Manual Verification
- 线上部署后真实网络环境下的公开瓦片下载（含 HTTPS 302 跳转、IP 绑定 TLS SNI 握手）与 SSE 监控日志流展示效果。
- GitHub 仓库侧配置 CodeQL workflow 排除 `frontend/public/cesium/**`，以及在 GitHub Security 界面按本报告理由手动 Dismiss 已核实的误报项（如需）。

## 6. 遗留与风险
- **BLOCKED / 外部依赖**：Dependabot `#188` Pillow `CVE-2026-137940`（`GHSA-rr9w-vmjp-9cg9`）上游暂无修复版本；本仓库零 `ImageMath` 调用，当前不受影响，待上游发版后再随依赖更新处理。
- **`frontend/public/cesium/**`**：按规范不修改 vendored 产物，建议后续在 `.github/workflows/` CodeQL 配置中添加 `paths-ignore`。
- **CodeQL 静态数据流告警**：`py/full-ssrf` 与 `py/log-injection` 已通过运行时纵深防御与统一格式化层彻底收敛，但由于 CodeQL 对自定义 `SafeAsyncNetworkBackend` / `SanitizingFormatter` 语义未必自动认定为内置 sanitizer，推送后部分告警可能需在 GitHub Security UI 审阅确认。
- **未执行 `git push`**：严格遵守仓库红线，由用户审阅后自行推送。
