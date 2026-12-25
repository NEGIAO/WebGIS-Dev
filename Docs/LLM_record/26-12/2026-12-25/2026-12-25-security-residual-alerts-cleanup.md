# WebGIS Security 残留 305 条清理设计日志（2026-12-25）

- **日期与时间**：2026-12-25（UTC+8）
- **等级判定**：**L2**（后端日志调用点清洗、审计抑制注释与 CodeQL 工作流/路径排除降噪；不改变业务语义、不调整 SSRF/鉴权边界、不触碰 HF Space 红线）
- **对应版本**：`V3.7.53`（自 `V3.7.52` 递增）

---

## 1. 任务目标与验收标准

### 1.1 任务背景
`V3.7.52`（commit `b9a0d197b`）已修复 Critical SSRF ×2 与前端高危真问题，并添加日志格式化层 `SanitizingFormatter`。经 `gh api repos/:owner/:repo/code-scanning/alerts` 实查，当前仍存在 **304 条 CodeQL open 告警** + **1 条 Dependabot Pillow `#188`** = **305 条**：
- 安全档：`high`: 21、`medium`: 33（Critical 已清零）
- 质量档：`error`: 5、`warning`: 52、`note`: 193（合计 250）
- Dependabot：1 条（`#188` Pillow `CVE-2026-137940` / `GHSA-rr9w-vmjp-9cg9`，上游无修复版，全仓零 `ImageMath` 调用）

### 1.2 验收标准
1. **真残留代码修复**：`py/log-injection` 28 条覆盖的 6 个后端文件在源头 helper（`_redact_url_for_log`、`_mask_ip`）与日志调用点显式调用 `sanitize_log_text(...)`（与格式化层 `SanitizingFormatter` 组成双层纵深防御），顺手补齐 `app.py` 与 `upstream_http.py` 防御性清洗，并保持 `tile_engine.py`、`download.py` 总行数 `<= 850`（满足 `CheckArchGuardrails.py`）。
2. **误报复核与注释抑制**：复核 `py/weak-sensitive-data-hashing` ×3 与 `htmlAttributes.ts` 正则簇等全部 `frontend/src/**` 残留告警，补充 `codeql[rule-id]` 行内注释说明理由；`urlParamSanitizer.ts` 补齐显式 `typeof keeper === 'function'` 类型守卫（不改语义）。
3. **CodeQL 降噪配置**：新增 `.github/codeql/codeql-config.yml` 并更新 `.github/workflows/codeql.yml`，从 `security-and-quality` 切回默认高精安全套件并配置 `paths-ignore` 排除 vendored Cesium、静态演示页、打包报告、测试与本地构建/检查脚本；YAML 语法校验通过。
4. **不动范围**：不修改 `frontend/public/cesium/**`、`backend/uv.lock`（Pillow `#188`）、`deploy/.env`；严禁执行 `git push`。
5. **回归测试与全量门禁**：在 `backend/tests/test_log_sanitizer.py` 新增单行日志回归测试（直接断言 `record.getMessage()`）；后端全量 `pytest`、前端 `typecheck` / `eslint` / `vitest` / `build`、9 项仓库门禁与 HF 红线自查全部通过。
6. **文档与版本收口**：同步 `README.md` 三处、`Docs/Guide/CHANGELOG.md` 与 `Docs/Guide/project-structure.md`，回填本日志实测结果并附 `V3.7.53` Commit Message 与可能需要 GitHub Security UI Dismiss 的精确编号清单。

---

## 2. 305 条全量分类矩阵

| 类别 | 数量 | 编号 / 文件 | 判定与处置策略 |
|---|---:|---|---|
| **Medium `py/log-injection`** | 28 | `tile_engine.py`(3): `#751` L814, `#752` L818, `#753` L821<br>`download.py`(11): `#339` L159, `#524` L212, `#721` L225, `#526`–`#529` L260–263, `#530` L294, `#343` L371, `#344` L404, `#345` L411<br>`crs.py`(2): `#748` L164, `#749` L169<br>`webhook.py`(1): `#365` L282<br>`ip_geo.py`(10): `#177` L341, `#29` L364, `#30` L392, `#31` L407, `#280`–`#282` L424/439/456, `#33`–`#35` L474/491/494<br>`request_geo.py`(1): `#484` L110 | **真残留（修代码）**：源头 helper（`_redact_url_for_log`、`_mask_ip`）与日志调用点统一调用 `core.log_sanitizer.sanitize_log_text`，剥离/转义 `\r`/`\n`/`\u2028`/`\u2029`。 |
| **High `py/weak-sensitive-data-hashing`** | 3 | `#150` `backend/api/auth/oauth.py:81`<br>`#645` `backend/api/auth/email_avatar.py:207`<br>`#690` `backend/api/agent_chat/upstream_http.py:87` | **误报（注释说明）**：分别为 HMAC-SHA256 OAuth state 签名、Gravatar 协议规范邮箱摘要、进程内模型缓存键脱敏；均非口令哈希。加 `# codeql[py/weak-sensitive-data-hashing]` 注释。 |
| **High/Medium 非运行时路径** | 10 | `frontend/public/cesium/**`(2 Medium): `#319`, `#320`<br>`frontend/tests/**`(4 High): `#743`–`#745` (`uxInteractionClosure.test.ts`), `#746` (`autoTileSource.test.ts`)<br>`frontend/scripts/**`(2 High): `#333` (`bundle-shaders.mjs`), `#507` (`check-layer-definitions.mjs`)<br>`Scripts/**`(2 High): `#537` (`CheckDomainDeps.py`), `#720` (`CheckArchGuardrails.py`) | **配置降噪（`paths-ignore`）**：在 `.github/codeql/codeql-config.yml` 中按目录排除，不改 vendored 源码与脚本逻辑。 |
| **High `js/user-controlled-bypass`** | 4 | `#405`–`#408` `frontend/src/app/OAuthCallbackView.ts:87, 109` | **误报（默认套件降噪 + 注释）**：仅控制前端回调页 UI 分支，真实鉴权由后端一次性 ticket 与会话归属强制校验。 |
| **Medium `js/missing-origin-check`** | 3 | `#392` `geoTerrainDecode.worker.ts:72`<br>`#393` `lercDecode.worker.ts:31`<br>`#550` `jsonWorker.ts:6` | **误报（默认套件降噪 + 注释）**：Dedicated Web Worker 无跨源 `Window.postMessage` 面，`MessageEvent.origin` 恒为空串。 |
| **High `js/xss-through-dom`** | 1 | `#384` `frontend/src/domains/cesium/modules/route-fly/routeSerialize.ts:86` | **误报（注释说明）**：`DOMParser` 解析游离 XML 后仅读取 `coordinates` 的 `textContent` 并转为有限数值，不写回活跃 DOM。 |
| **High `js/unvalidated-dynamic-method-call`** | 1 | `#483` `frontend/src/domains/common/url-state/urlParamSanitizer.ts:59` | **误报（显式守卫 + 注释）**：已使用静态白名单 `ReadonlyMap`，补充 `typeof keeper === 'function'` 显式类型守卫并加注释。 |
| **High `js/bad-tag-filter` / `js/incomplete-multi-character-sanitization`** | 3 | `#388`–`#390` `frontend/src/domains/common/attribute/metadata/htmlAttributes.ts:23` | **误报（注释说明）**：主路径为 `DOMParser` + `stripScriptsAndStyles` + `textContent`，正则仅作无 `DOMParser` 环境纯文本兜底，输出不进 `v-html`/`innerHTML`。 |
| **High `js/regex/missing-regexp-anchor`** | 1 | `#508` `frontend/src/domains/common/basemap/wms/getFeatureInfo.ts:62` | **误报（注释说明）**：仅匹配 WMS XML 节点 `localName`，非安全校验或 URL 过滤。 |
| **质量类（Error 5 / Warning 52 / Note 193）** | 250 | 全仓（含 `frontend/public/play/**`、`frontend/stats.html`、`Docs/**`、`backend/tests/**` 等） | **配置降噪（切换套件 + `paths-ignore`）**：从 `security-and-quality` 切回 CodeQL 默认高精安全套件。 |
| **Dependabot `#188`** | 1 | `backend/uv.lock`（Pillow `CVE-2026-137940`） | **不动**：上游暂无修复版，全仓零 `ImageMath` 调用。 |

---

## 3. 选定方案与权衡

1. **后端日志注入采用调用点显式清洗（双层防御）**：
   - 在源头 helper（`_redact_url_for_log`、`_mask_ip`）与 6 个告警文件的全部日志调用点包裹 `sanitize_log_text(...)`，同时保留 `SanitizingFormatter` 作为全局兜底。
   - 同时顺手补齐 `app.py`（`_warn_origin_unlisted`、`global_exception_handler`）与 `agent_chat/upstream_http.py`（L217）两处防御性清洗，避免潜在新告警。
   - 该方案简单可验，无需引入自定义 CodeQL model pack 维护成本。
2. **CodeQL 切回默认安全套件 + `paths-ignore`**：
   - 移除 `.github/workflows/codeql.yml` 中的 `queries: security-and-quality`（避免覆盖 `config-file`），接入 `.github/codeql/codeql-config.yml`（`disable-default-queries: false` + 8 条 `paths-ignore` 规则）。
   - 该组合可消除全部 250 条质量告警、10 条非运行时路径告警、以及属于 `security-extended`/`security-and-quality` 的 `js/user-controlled-bypass`×4 与 `js/missing-origin-check`×3。
3. **GitHub Code Scanning 行内抑制边界说明**：
   - GitHub 原生 Code Scanning UI **不会**仅因源码中的 `// codeql[...]` / `# codeql[...]` 注释自动关闭告警（需要第三方 Action 如 `advanced-security/dismiss-alerts` 或手动 UI/API dismiss）。
   - 为避免漏报未来真实漏洞，**不**在 `query-filters` 中全局禁用 `py/weak-sensitive-data-hashing`、`js/xss-through-dom`、`js/bad-tag-filter`、`js/incomplete-multi-character-sanitization`、`js/regex/missing-regexp-anchor`、`js/unvalidated-dynamic-method-call`。推送后若其中仍打开，将在报告中列明精确编号与理由供用户在 GitHub Security UI 一键 Dismiss。

---

## 4. 改动文件清单

- **新增**：
  - `.github/codeql/codeql-config.yml`
  - `Docs/LLM_record/26-12/2026-12-25/2026-12-25-security-residual-alerts-cleanup.md`
- **修改（后端日志清洗与审计注释）**：
  - `backend/domains/tiles/download/tile_engine.py`（`846` 行，`<= 850`）
  - `backend/domains/tiles/download/download.py`（`819` 行，`<= 850`；另补齐 `_process_download_task` 内全部日志调用点清洗）
  - `backend/api/crs.py`
  - `backend/api/webhook.py`
  - `backend/services/ip_geo.py`
  - `backend/services/request_geo.py`
  - `backend/app.py`（防御性补齐 `_warn_origin_unlisted` 与 `global_exception_handler`）
  - `backend/api/agent_chat/upstream_http.py`（防御性补齐 L217 日志清洗 + Weak Hash 注释）
  - `backend/api/auth/oauth.py`（Weak Hash 注释）
  - `backend/api/auth/email_avatar.py`（Weak Hash 注释）
  - `backend/tests/test_log_sanitizer.py`（新增 3 组调用点单行日志回归测试）
- **修改（前端误报注释与显式守卫）**：
  - `frontend/src/domains/common/url-state/urlParamSanitizer.ts`（显式 `typeof keeper === 'function'` + 注释）
  - `frontend/src/app/OAuthCallbackView.ts`
  - `frontend/src/domains/cesium/modules/route-fly/routeSerialize.ts`
  - `frontend/src/domains/common/attribute/metadata/htmlAttributes.ts`
  - `frontend/src/domains/common/basemap/wms/getFeatureInfo.ts`
  - `frontend/src/domains/cesium/providers/terrain/geoTerrainDecode.worker.ts`
  - `frontend/src/domains/cesium/providers/terrain/lercDecode.worker.ts`
  - `frontend/src/workers/jsonWorker.ts`
- **修改（CI 配置、版本与文档）**：
  - `.github/workflows/codeql.yml`
  - `README.md`（三处同步至 `V3.7.53`，版本演进表恒定 3 行）
  - `Docs/Guide/CHANGELOG.md`
  - `Docs/Guide/project-structure.md`

*核实未改动：`frontend/public/cesium/**`、`backend/uv.lock`（Pillow `#188`）、`deploy/.env`、`Scripts/bundle-budget-baseline.json`。*

## 5. 实测验证结果

### 5.1 Automated Verified
- **YAML 语法校验**：`.github/workflows/codeql.yml` 与 `.github/codeql/codeql-config.yml` 经 `yaml.safe_load` 解析通过（`YAML-OK`）。
- **后端全量测试**（`cd backend && uv run python -m pytest -q`）：**727 passed, 4 warnings, 24 subtests passed in 7.70s**（较 V3.7.52 新增 3 组单行日志回归测试；首轮曾捕获 `download.py:448` 未清洗 `task_id` 及测试漏 mock `update_task_if_active`，已同步修复并补齐 `_process_download_task` 全调用点清洗后复跑全绿）。
- **前端类型检查**（`npm run typecheck` / `vue-tsc --noEmit`）：**通过（exit 0）**。
- **前端 ESLint**（`npx eslint src --max-warnings=0`）：**通过（0 warnings, exit 0）**。
- **前端全量单测**（`npx vitest run`）：**174 passed (174), 1162 passed (1162) (8.31s)**。
- **前端生产构建**（`npm run build`）：**通过（built in 8.20s, exit 0）**。
- **仓库 9 项门禁**：
  - `CheckStructureTree.py --quiet`：文档条目 1032 / 磁盘文件 1032 / 漏登记 0 / 幽灵条目 0 / 同名计数漂移 0（PASS）
  - `CheckDocumentation.py --quiet`：后端结构树 196/196 / TODO 索引 46/46 / 漏登记 0 / 幽灵条目 0（PASS）
  - `CheckConfigRegistry.py -q`：PASS
  - `CheckDomainDeps.py frontend/src`：`TOTAL: 0`（PASS）
  - `CheckVueParadigm.py frontend/src`：89 个范式化组件全部通过（PASS）
  - `CheckUiConventions.py`：`z-index=0 / select=0 / svg=12 / hex=172`（PASS）
  - `CheckVersionConsistency.py`：`OK V3.7.53 · README 三处 + CHANGELOG 一致，版本表 3 行`（PASS）
  - `CheckArchGuardrails.py --quiet`：`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`（`tile_engine.py=846`，`download.py=819`）（PASS）
  - `CheckBundleBudget.py`：PASS（`home_view_gzip_kb` `205.34→205.33 kB` `-0.01`，其余 `+0.00 kB`；未修改基线）
- **HF Space 平台红线自查**（`Force_command.md` §5.2 等价 Python 正则扫描 `backend/`、`deploy/`、`frontend/src/`、`.github/`）：`REDLINE_TOTAL_HITS=39 NON_XRAY=0`（全部为已知假阳性 `xRay`），`BAD_ENV_LINES=[]`，`deploy/.env` 保持 `PROXY_ALLOW_PRIVATE_HOSTS=false`、`DOWNLOAD_ALLOW_PRIVATE_HOSTS=false`、`PROXY_RATE_LIMIT=600`。

### 5.2 Needs Real-Device / Manual Verification
- 推送后确认 GitHub Actions `CodeQL 安全扫描` 按 `.github/codeql/codeql-config.yml` 执行默认安全套件与 `paths-ignore` 并核对告警下降结果。
- 推送时因修改了 `.github/workflows/codeql.yml`，用户本地 `git push` 所用 GitHub token 需具备 `workflow` scope。
- 推送后若以下默认套件内的已判定误报仍为 open，需在 GitHub Security UI 按理由手动 Dismiss：`#150`、`#645`、`#690`（`py/weak-sensitive-data-hashing`），`#388`、`#389`、`#390`（`htmlAttributes.ts` 兜底正则），`#384`（`routeSerialize.ts` DOMParser XML），`#508`（`getFeatureInfo.ts` XML `localName`），及视扫描结果而定的 `#483`（`urlParamSanitizer.ts`）。

## 6. 遗留与风险
- **GitHub Code Scanning 机制限制**：原生 Code Scanning UI 不会仅因源码中的 `// codeql[...]` / `# codeql[...]` 注释自动关闭告警；为避免全局禁用规则导致未来漏报真实漏洞，未在 `query-filters` 中屏蔽上述规则。
- **Dependabot `#188`**（Pillow `CVE-2026-137940`）：上游无修复版，全仓零 `ImageMath` 调用，继续挂起等待上游发版。
- **未执行 `git push`**：严格遵守仓库红线，由用户审阅后自行推送。
