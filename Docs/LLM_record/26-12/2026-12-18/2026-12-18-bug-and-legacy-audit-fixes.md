# 2026-12-18 Bug 与历史遗留问题审计及集中修复

## 日期与时间

2026-12-18 14:35（UTC+8）；第二/三/四批与两波并行修复回填：2026-12-18；主代理统一验证（全量 pytest/typecheck/eslint/vitest/7 门禁）：2026-12-18 18:02 实测通过

## 任务等级

L2 常规（跨前后端缺陷修复与历史遗留清理；不新增配置键、不删除/移动源码文件、不改数据库 schema；若需新增回归测试文件则同步结构树说明）

## 任务目标与验收标准

用户要求「查看项目中存在的 bug 与历史遗留问题并修复」。本轮采用两阶段只读审计（10 路并行：前端 OL / Cesium / common 三块 / 后端三块 / 遗留一致性 / 静态模式扫描）+ 逐条独立对抗验证（verifier 先尝试反驳再定性），将确认成立的缺陷按「低风险逻辑缺陷 → 安全/状态一致性 → 遗留清理」分批修复并补回归测试。

验收标准：

1. 每条修复都有明确的根因、最小改动与回归测试（或可执行验证命令）；
2. 全量后端 `pytest`、前端 `vue-tsc` / `eslint` / `vitest`、7 项仓库门禁全部通过；
3. 需要产品决策 / 实机验证 / 外部凭证的条目不在代码中擅自变更，登记到 `Docs/TODO/bugfix-optimization-plan.md` 并在日志遗留节说明；
4. 所有完成声明基于最后一次编辑后的实际命令输出。

## 问题分析（核心症状 → 根本原因 → 受影响模块）

### 第一批（已确认，直接修复）

| # | 症状 | 根本原因 | 受影响模块 |
|---|---|---|---|
| 1 | Agent 配置 `temperature=0.0` / `top_p=0.0` 被回显为默认值（1.0 / 0.95），确定性设置被静默覆盖 | `float(runtime.get("temperature") or DEFAULT)` 与 `float(provider.get("temperature") or DEFAULT)` 用真值判断，合法值 `0.0` 被当作缺省；同文件 `:139` 已用 `is not None` 但两处 user-config 响应与 `db.py` provider 回退遗漏 | `backend/api/agent_chat/routes.py`、`backend/api/agent_chat/db.py` |
| 2 | 全局 `HTTPException` 处理器丢失 `Retry-After` 等响应头，georef/登录 429 的退避约定失效 | `http_exception_handler` 重新构造 `JSONResponse` 时未透传 `exc.headers` | `backend/app.py` |
| 3 | 旧版 username 登录失败完全绕过登录节流，可无限尝试密码 | legacy 分支的三处 401 出口与成功出口未调用 `record_login_failure` / `clear_login_failures`，仅 admin 与 email 分支接入 | `backend/api/auth/routes.py` |
| 4 | 下载任务在后台 worker 启动前被取消时，预扣配额永久丢失 | `_process_download_task` 在进入 `try` 前有「已取消直接 return」的快速路径，绕过了所有退款分支；`cancel_download_task` 本身不退款 | `backend/domains/tiles/download/download.py` |
| 5 | `check_app_import.py` 门禁不保护 `domains` 包：`domains.tiles.*` 缺失/改名会被 MagicMock 桩化并误报通过 | `FIRST_PARTY` 白名单未随目录重构加入 `domains` | `backend/scripts/check_app_import.py` |
| 6 | 移动端整页缩放锁在真机上完全收不到触屏事件（双击/双指缩放未被拦截） | `touchList()` 用 `Array.isArray(event.touches)` 判断 DOM `TouchList`，真实浏览器返回 false → 永远得到空数组；测试用普通数组桩掩盖了问题 | `frontend/src/utils/mobileViewportLock.ts`、`frontend/tests/ui/mobileViewportLock.test.ts` |
| 7 | Agent 地图命令把 `null` / 空字符串坐标静默转成 `0`（飞到几内亚湾 / 错误范围） | `mapCommand/shared.ts` 的本地 `parseFiniteNumber` 直接用 `Number(value)`，缺少 `urlQueryReader.ts` 同名校验中的 null/undefined/空白字符串守卫 | `frontend/src/domains/common/chat/agent/mapCommand/shared.ts` |
| 8 | 取消无人机模型加载后 blob URL 泄漏 | `frustum.ts` 在 `fetchBlobUrlWithProgress` 之后、所有权转移之前调用 `throwIfAborted` / 模型创建，异常路径未 `revoke()` | `frontend/src/domains/cesium/modules/planar-route/utils/frustum.ts` |
| 9 | 51.la 统计 `hashMode: true` 与注释/历史修复相反，地图高频 `replaceState` 被计为 PV | V3.7.20 回归把 `hashMode` 从 `false` 改回 `true`，注释与 `querySyncScheduler.ts` 仍写「必须关闭」 | `frontend/public/min-enhanced.js` |
| 10 | `.env.example` 的 `VITE_EMERGENCY_GUEST_MODE=1` 与代码默认/生产基线 `0` 相反，按样例部署会意外开启应急游客模式 | 示例文件注释与值漂移；catalog/publicRuntime/deploy/.env 均为 0 | `deploy/.env.example` |
| 11 | 个人 Key 保存失败仍提示成功并保留乐观状态 | `personalConfig.ts` 在 `await apiAgentUpdateUserConfig` 之前就切换 `isPersonalMode` / `directConfig`，catch 只 `console.warn`，随后无条件走成功提示 | `frontend/src/domains/common/chat/composables/agentConfig/personalConfig.ts` |
| 12 | 人物漫游按 F 切换飞行后 HUD 飞行徽标不更新 | `InputSystem` 直接改 `c.isFlying`，没有回调通道；`usePlayerController` 只在 `onGroundChange` 中同步 `isFlying` | `frontend/src/domains/cesium/modules/player-controller/{playerController.ts,systems/InputSystem.ts,usePlayerController.ts}` |
| 13 | 空间分析接口无任何鉴权/配额依赖，匿名可调用 10 个 Shapely 算子（含 10 万格网渔网） | 路由创建时未接入 `require_api_access_or_guest_noconsume`；`app.py` 挂载 router 时也未声明依赖 | `backend/api/spatial/router.py` |

### 待决策 / 暂不施工（登记遗留；**A–D、F、G 已于 2026-12-18 第二波并行修复落地，仅 E 仍待拍板**）

| # | 问题 | 说明 |
|---|---|---|
| A | `/monitor/logs/stream` 日志流接口无鉴权 | **按用户拍板撤回鉴权（2026-12-18）**：所有用户可见/可订阅日志监控，不设管理员门槛，不做安全设置；相关代码与测试已还原 |
| B | `AGENT_MAX_TOKENS` 默认 65536 vs `deploy/.env` / `.env.example` 32768 | **已定口径**：catalog 65536 为默认，`.env*` 32768 作为部署显式覆盖并加注释；`dev-conventions.md` 写明「默认值以 catalog 为权威」 |
| C | `PRESENCE_IDLE_CHALLENGE_SECONDS` 1800（deploy/.env）vs 300（示例/catalog） | **已定口径**：catalog 300 为默认，调用点默认对齐加断言；`deploy/.env` 1800 为生产显式覆盖保留 |
| D | `GUEST_IDENTITY_RETENTION_DAYS` 7（catalog 默认 / `.env.example`）vs 90（代码兜底 / 游客治理方案） | **已实施**：代码兜底/任务默认/治理文档统一为 7（catalog 权威），`test_guest_l2_config.py` 断言默认一致 |
| E | `addBaseImageryLayers` 设计口径 | **仍待架构确认**：现实现只做 remote-service 适配器 / TDT 叠加 / OSM 建筑 / Google 3D Tiles / 自定义 Ion 的同步并恒返回 `true`，不直接加底图 ImageryLayer；保留「启动编排钩子」语义还是改为真实加载结果 |
| F | `coordinateFormatter` `format_1/format_2` 符号语义 | **已实施**：改为带符号小数输出（`parseCoordinate` 往返一致），`coordinateFormatter.test.ts` 7 例 |
| G | `normalizeCoordinate` 纬度越界镜像 | **已实施**：越界一律拒绝返回 null，不再镜像；顺带修复带方向小数的 dmsToDecimal 参数错位 |

> A–G 全部登记在 `Docs/TODO/bugfix-optimization-plan.md`「2026-12-18 配置口径与行为决策台账」，行内已标注实施状态（仅 E 仍待拍板）。

## 候选方案对比 → 选定方案

1. **temperature/top_p 0.0**：a) 仅改 routes 两处；b) 同时修 `db.py` provider 回退（选定）。`_safe_parse_float` 本身对 `0.0` 正确，但传入的 fallback 先被 `or` 折叠；改为显式 `is not None` 判定，与 `routes.py:139` 同口径。
2. **HTTPException headers**：直接在两个 `JSONResponse(...)` 传 `headers=exc.headers`（选定）；不改异常处理结构、不手工合并 CORS（CORS 中间件在外层）。
3. **legacy 登录节流**：在 legacy 分支所有 401 前 `record_login_failure`，成功时 `clear_login_failures`（选定）；不调整 `check_login_allowed` 顺序。
4. **下载提前取消退款**：在 `_process_download_task` 的「已取消提前返回」分支内退款并清理 `_cancelled_tasks`（选定）；不改 `cancel_download_task`，避免与其它退款点重复退款。
5. **check_app_import**：`FIRST_PARTY` 加入 `"domains"` 并同步 docstring（选定）；不自动扫描目录，保持最小改动。
6. **TouchList**：`touchList()` 改为接受类数组（检查 `length` 后 `Array.from`），测试桩改为 `{ length, item(i), 0..n }` 形态（选定），使旧实现必挂、新实现通过。
7. **parseFiniteNumber**：在本地 helper 补 `null/undefined/空白字符串` 守卫（选定）；不改其它调用方语义。
8. **blob 泄漏**：将 `fetchBlobUrlWithProgress` 之后的整段放入 `try/finally`，仅在所有权成功交给 `flyModelBlobRevoke` 后标记转移，其余路径（含 abort、token 失效、viewer 销毁、模型创建抛错）统一 `res.revoke()`（选定）。
9. **51.la**：`hashMode: true` → `false`（选定），并加静态回归测试防止再改回。
10. **env 示例**：`VITE_EMERGENCY_GUEST_MODE=1` → `0`，注释改为「默认 0=关；仅后端下线应急时临时置 1」（选定）。
11. **个人 Key 保存**：先 `await apiAgentUpdateUserConfig`，成功后再生效本地模式/直连配置/模型存储，失败走外层 `message.error` 且不清理输入（选定）。
12. **飞行状态回调**：在 `playerController` 新增 `onFlyChange?: (flying: boolean) => void` 与 `setFlying(val)`，`InputSystem` 的 `toggleFly` 改调 `setFlying`，`usePlayerController` 订阅 `onFlyChange` 更新 `isFlying`（选定）。
13. **空间分析鉴权**：加 `Depends(require_api_access_or_guest_noconsume)`（选定）——要求有效登录或游客 token（前端拦截器已自动携带），但不消耗配额，不改变现有分享/游客使用路径；比 `require_login` 兼容，比匿名开放安全。

## 影响范围

- 后端：Agent 配置回显/流式候选轮换/调用归因、异常响应头、登录节流、OAuth bind 绑定、游客 token 签发/持久化/L2 配置/保留期、下载配额退款、import 门禁、空间分析鉴权、SSRF DNS/CGNAT 护栏、webhook 编码、historical 代际守卫、实时统计线程化；
- 前端：移动端手势锁、Agent 坐标校验与配置 draft-then-commit、无人机模型加载、个人 Key 状态、人物漫游 HUD、401 会话语义与配额快照、偏好竞态、分享模式路由、OL 底图熔断/卷帘/监测/概览图/选点/导入租约、Cesium 绘制双击/路线/浅水/流体/透明度/罗盘/重试链、数据导入编码与 CRS；
- 配置/静态资源：`deploy/.env.example`、`frontend/public/min-enhanced.js`；
- 测试：前后端新增 28 个回归测试文件 + 9 个已有测试文件补强/修改；
- 文档：本日志、`Docs/Guide/frontend-structure.md`、`Docs/Guide/backend-structure.md`、`Docs/Guide/project-structure.md`、`Docs/TODO/bugfix-optimization-plan.md`、`Docs/TODO/README.md`。

## Mermaid（≥3 文件协同）

```mermaid
flowchart LR
  subgraph 后端修复
    R[agent_chat/routes.py<br/>temperature/top_p 0.0] --> DB[agent_chat/db.py<br/>provider 回退 is-not-None]
    APP[app.py<br/>HTTPException headers] --> GEO[georef 429 Retry-After]
    AUTH[auth/routes.py<br/>legacy 登录节流]
    DL[download.py<br/>提前取消退款]
    GATE[check_app_import.py<br/>FIRST_PARTY + domains]
    SP[spatial/router.py<br/>require_api_access_or_guest_noconsume]
  end
  subgraph 前端修复
    T[mobileViewportLock.ts<br/>TouchList 类数组] --> TT[tests/ui/mobileViewportLock.test.ts]
    SH[mapCommand/shared.ts<br/>parseFiniteNumber 守卫]
    FR[frustum.ts<br/>blob revoke finally]
    PC[playerController/InputSystem/usePlayerController<br/>onFlyChange 回调]
    PCFG[personalConfig.ts<br/>先 await 后切换状态]
    MIN[min-enhanced.js<br/>hashMode false]
    ENV[deploy/.env.example<br/>VITE_EMERGENCY_GUEST_MODE=0]
  end
```

## 修改内容

### 第一批（13 项，已完成实施与自动化验证）

1. **Agent 配置 0.0 折叠**：`backend/api/agent_chat/routes.py` 两处 `effective.temperature` 改为 `is not None` 判定；`backend/api/agent_chat/db.py` 的 provider 回退（temperature/top_p）同样改为 `is not None`；新增 `backend/tests/test_agent_config_zero_values.py`（GET/POST user-config + provider 回退 3 例）。
2. **HTTPException 响应头**：`backend/app.py` 两个 `JSONResponse` 传 `headers=exc.headers`；新增 `backend/tests/test_http_exception_headers.py`（字典 detail / 字符串 detail / 无 headers 3 例）。
3. **legacy 登录节流**：`backend/api/auth/routes.py` legacy 分支两个 401 前 `record_login_failure`，成功返回前 `clear_login_failures`；新增 `backend/tests/test_login_legacy_throttle.py`（连续 5 次 401 → 第 6 次 429；成功清账号桶）。
4. **下载提前取消退款**：`backend/domains/tiles/download/download.py` 在 `_process_download_task` 的「已取消提前返回」分支内按 `pre_deducted` 退款并清理 `_cancelled_tasks`；新增 `backend/tests/test_download_cancel_refund.py`（有预扣/无预扣 2 例）。
5. **import 门禁保护 domains**：`backend/scripts/check_app_import.py` 的 `FIRST_PARTY` 加入 `domains`，docstring 同步；`Scripts/tests/test_maintenance_gates.py` 增加 `domains` 在保护名单的回归；实测 `backend/.venv/Scripts/python.exe scripts/check_app_import.py` → 138 条路由通过。
6. **移动端 TouchList**：`frontend/src/utils/mobileViewportLock.ts` 的 `touchList()` 改为按 `ArrayLike` 读取并 `Array.from`；`frontend/tests/ui/mobileViewportLock.test.ts` 的桩改为 `{ length, item(), 数字索引 }` 类数组（真实 TouchList 形态），全部原有手势用例现在都会在旧实现上失败。
7. **Agent 坐标校验**：`frontend/src/domains/common/chat/agent/mapCommand/shared.ts` 的 `parseFiniteNumber` 增加 `null/undefined/空白字符串` 守卫；新增 `frontend/tests/agent-config/mapCommandValidation.test.ts`（3 例）。
8. **无人机 blob 泄漏**：`frontend/src/domains/cesium/modules/planar-route/utils/frustum.ts` 把下载后的分支放入 `try/finally`，仅在 `flyModelBlobRevoke = res.revoke` 所有权转移后标记 `transferred`，其余路径统一 `res.revoke()`。
9. **51.la hashMode**：`frontend/public/min-enhanced.js` 的 `hashMode: true` → `false`；新增 `frontend/tests/config/analyticsHashMode.test.ts` 静态回归。
10. **应急游客样例**：`deploy/.env.example` 的 `VITE_EMERGENCY_GUEST_MODE=1` → `0`，注释改为「默认 0=关；仅后端下线时临时置 1」。
11. **个人 Key 保存状态**：`frontend/src/domains/common/chat/composables/agentConfig/personalConfig.ts` 先 `await apiAgentUpdateUserConfig` 成功后再生效 `isPersonalMode` / `directConfig` / `saveModel`，移除吞错的内部 catch，由外层 catch 提示 `保存配置失败` 且不清空输入；新增 `frontend/tests/agent-config/personalConfigSave.test.ts`（失败不切换/成功切换 2 例）。
12. **飞行 HUD 状态**：`playerController.ts` 新增 `onFlyChange` 回调与 `setFlying()`；`InputSystem.ts` 的 `toggleFly` 改调 `c.setFlying(!c.isFlying)`；`usePlayerController.ts` 订阅 `onFlyChange` 更新 `isFlying`；新增 `frontend/tests/cesium/playerFlyState.test.ts`。
13. **空间分析鉴权**：`backend/api/spatial/router.py` 增加 `Depends(require_api_access_or_guest_noconsume)`（要求有效登录/游客 token，不消耗配额）；新增 `backend/tests/test_spatial_auth.py`（依赖接线断言 + 匿名请求 401 `GUEST_TOKEN_REQUIRED`）。

### 第二批（11 项，审计 workflow 部分完成项 + 独立复核确认项，已实施）

| # | 症状 | 根本原因 | 受影响模块 | 状态 |
|---|---|---|---|---|
| 14 | 游客 token 在 sessions 行写入失败时仍被签发（一使用即 401） | `register_guest_session` 吞掉 DB 异常返回 None，路由无条件下发 token/Cookie | `backend/api/auth/guest_token.py`、`backend/api/auth/routes.py` | 已实施（返回 bool + 503；`test_guest_identity.py`） |
| 15 | SSRF 护栏只做 host 字面量判定，域名解析到内网可绕过（`resolve_host_has_private_ip` 定义后零调用） | 出站校验只调用 `is_disallowed_host`，DNS 复判未接线 | `backend/core/net_guard.py`、`backend/api/agent_chat/utils.py`、`backend/domains/tiles/download/download.py` | 已实施（`test_ssrf_outbound_guards.py` / `test_net_guard.py`） |
| 16 | `is_private_ip` 漏判 CGNAT（100.64.0.0/10）等非全局地址 | 只检查 `is_private/is_loopback/is_link_local/is_reserved/is_multicast/is_unspecified`，未拒绝 `not ip.is_global` | `backend/core/net_guard.py` | 已实施（`test_net_guard.py`） |
| 17 | 声明为 L2 的游客配置键（TTL/签发限频/保留期）用 `get_int` 只读 env，Admin DB 覆盖无效 | `GUEST_TOKEN_TTL_HOURS` / `GUEST_ISSUE_RATE_PER_HOUR` / `GUEST_IDENTITY_RETENTION_DAYS` 读路径未走 `get_effective_int` | `backend/api/auth/guest_token.py`、`backend/api/auth/routes.py`、`backend/api/auth/user.py` | 已实施（`test_guest_l2_config.py`） |
| 18 | 任意 401（含登录密码错误、修改密码当前密码错误）都会触发 `markSessionExpired` 清会话并跳登录页 | axios 拦截器把非游客 401 一律当作会话过期，未区分结构化 `SESSION_EXPIRED/SESSION_ERROR` 与凭据校验失败 | `frontend/src/api/backend/client.ts` | 已实施（`client401Handling.test.ts`） |
| 19 | 登录/升级后 20s 内额度预检仍使用旧游客快照，可能误拦搜索 | `quotaNotice` 的 20s 缓存未在登录/登出时失效；在途请求响应也无代际隔离 | `frontend/src/api/quotaNotice.ts`、`frontend/src/api/quotaGuard.ts`、`frontend/src/domains/common/user/services/sessionCommit.ts`、`guestIdentity.ts` | 已实施（`quotaSnapshotCache.test.ts`） |
| 20 | 后端不可用时 60s 会话体检每分钟弹一次全局网络错误 toast | `main.ts` 的体检调用未带 `silent` 配置，拦截器对网络错误走全局 toast | `frontend/src/api/backend/authEndpoints.ts`、`frontend/src/main.ts` | 已实施（`authLazyBoundary.test.ts` 增 1 例） |
| 21 | 远端偏好返回会覆盖请求期间用户刚切换的语言；保存响应也会回滚在途新改动 | `loadPreferences` 使用请求前快照语言合并远端结果；`savePreferences` 用全量旧 state 合并 | `frontend/src/domains/common/user/stores/useUserPreferencesStore.ts` | 已实施（`preferencesRace.test.ts`） |
| 22 | Agent 流式聊天（原生 fetch）401 不走统一会话过期处理 | `agentChatStream` 只抛普通 Error，不解析 `detail_code` 也不调用 `markSessionExpired` | `frontend/src/api/backend/agent.ts` | 已实施（`agentStream401.test.ts`） |
| 23 | 同路由仅 query 变化进入 `/home?s=1` 时不触发分享模式游客注入 | 路由守卫的 `isRealNavigation` 提前返回位于分享模式分支之前 | `frontend/src/router/index.ts` | 已实施（`shareModeQueryNav.test.ts`） |
| 24 | 双指手势仅第一根手指落在地图内时被当作「地图内手势」放行，整页缩放未被拦截 | `pinchFromExempt` 只看 `touches[0]`，应要求全部触点都在豁免区域 | `frontend/src/utils/mobileViewportLock.ts` | 已实施（`mobileViewportLock.test.ts` 类数组桩） |

> 第二批 11 项均已落地代码与回归测试；本轮回填不重复声明测试通过，最终验证状态见「测试方案」的「验证口径分层」。
>
> 待用户决策：`/monitor/logs/stream` 鉴权恢复方式、`AGENT_MAX_TOKENS`、`PRESENCE_IDLE_CHALLENGE_SECONDS`、`GUEST_IDENTITY_RETENTION_DAYS`（catalog 7 vs 代码/方案 90）、`addBaseImageryLayers` 设计口径、`coordinateFormatter` `format_1/2` 符号——统一登记至 `Docs/TODO/bugfix-optimization-plan.md` 决策台账。

### 第三批（审计 workflow 新返回的已验证发现 + 八代理补充，15 项：13 项已实施、2 项原待决策后已按 catalog 权威口径实施）

| # | 症状 | 根本原因 | 受影响模块 | 状态 |
|---|---|---|---|---|
| 25 | OAuth 绑定 ticket 不绑定发起用户，可诱导受害者完成绑定实现账号接管 | bind 回调未把签名 state 的 username 写入 ticket，complete 直接把第三方账号绑到当前 session | `backend/api/auth/routes.py` | 已实施（`test_oauth_bind_ticket.py`） |
| 26 | 多边形主题罗盘宫位命中按圆形层带计算，边中点/顶点附近错层或盘外误命中 | `resolveCompassPalaceByPolar` 用径向距离直接分层，未使用 `getBoundaryRadiusAtAngle` | `frontend/src/domains/common/compass/services/compassHitTest.ts` | 已实施（`compassHitTestPolygon.test.ts`） |
| 27 | 公交/驾车路线重绘后 TOC 残留幽灵路线档案 | `destroyHandle` 只清实体/快照，不 `purgeRecord`，重绘生成新 id 再注册 | `frontend/src/domains/cesium/composables/draw/useCesiumRouteRendering.ts` | 已实施（destroy 时 `purgeRecord`） |
| 28 | 绘制/测量一次后 Cesium 默认双击缩放被永久移除 | `disableDefaultDoubleClick` 直接 removeInputAction，teardown 不恢复原回调 | `frontend/src/domains/cesium/composables/draw/useCesiumDrawMeasure.ts` | 已实施（暂存/恢复默认双击 action） |
| 29 | ShallowWaterOverlay 卸载时 dispose 执行两次，第二次在 `water.material` 抛 TypeError | composable 与组件各注册一次 onUnmounted 且指向同一函数 | `frontend/src/domains/cesium/modules/shallow-water/composables/useShallowWater.ts` | 已实施（幂等守卫 + 可选链） |
| 30 | 流体创建失败后已挂载的全屏天空 PostProcessStage 未摘除 | 失败路径只 `restoreScene`，未清理 `skyStage` | `frontend/src/domains/cesium/modules/fluid-simulation/FluidSimulationPanel.ts` | 已实施（失败改调 `cleanup(true)`） |
| 31 | GeoTIFF 拉伸到高程后 TOC 透明度滑杆静默失效 | `record.entity` 换成 Primitive 但 type 仍为 `tif` | `frontend/src/domains/cesium/composables/dataImport/dataSourceDisplay.ts` | 已实施（MaterialAppearance `color.a` 缩放；`heightMeshOpacity.test.ts`） |
| 32 | `?dev=1` 关闭高德 IP 定位后 zoomToUser 完全跳过 IP 回退 | 开关语义为「改用免费服务」，调用方却短路返回 null | `frontend/src/domains/common/map-view/useUserLocation.ts` | 已实施（传 `disableAmapIpLocation` 给候选构造） |
| 33 | 重新注册已隐藏的在线服务会把 visible 重置为 true | 既有记录分支用 `payload.visible ?? true` 覆盖 `existing.visible` | `frontend/src/domains/common/basemap/remoteServices.ts` | 已实施（`remoteServicePersistence.test.ts` 新增用例） |
| 34 | 坐标输入纬度越界被镜像到另一位置而经度不变 | `normalizeCoordinate` 反射纬度但不翻经度，被输入解析直接调用 | `frontend/src/domains/common/map-view/coordinateFormatter.ts` | 已实施（越界一律拒绝返回 null；`coordinateFormatter.test.ts`） |
| 35 | `format_1/format_2` 去掉坐标符号且无方向后缀，显示与复制无法还原 | 格式化只输出绝对值 | `frontend/src/domains/common/map-view/coordinateFormatter.ts` | 已实施（改为带符号输出，往返一致；`coordinateFormatter.test.ts`） |
| 36 | `api_management.py` 重复定义 `_utc_date_str`，后定义 docstring 称 UTC 实为北京时间 | 历史复制粘贴遗留 | `backend/api/api_management.py` | 已实施（删除首份重复定义 + docstring 更正） |
| 37 | `historical_imagery` 存储就绪缓存无 `auth_db_generation()` 守卫，DB 恢复后不再建表 | 一次性布尔标记 | `backend/services/historical_imagery.py` | 已实施（按代际号守卫；`test_storage_generation_and_async_guards.py`） |
| 38 | 实时统计广播在事件循环同步执行 SQLite 合并查询 | `_merge_online_tracker` 未放入 `to_thread` | `backend/api/realtime_stats.py`、`backend/api/statistics.py` | 已实施（广播与 center 两处均 `to_thread`） |
| 39 | 其余后端/前端新发现（个人 Key 代理 SSRF、SSE 零产出候选轮换、webhook 非 ASCII 比较、data-import 编码/CRS 等） | verifier 确认后并入 | 见下方第四批 | 已实施（见第四批主题表） |

### 第四批（八代理并行审计新增修复，逐主题回填，待主代理统一验证）

第四批由 8 路并行审计 / verifier 补充发现并经复核确认，按主题归并如下（每项均附回归测试文件）：

#### 主题 A：后端鉴权、会话与配额一致性

| 项 | 症状 → 根因 → 修复 | 文件 |
|---|---|---|
| A1 | OAuth 绑定 ticket 账号接管（同 #25） | `backend/api/auth/routes.py` |
| A2 | 游客 sessions 行写入失败仍签发 token → `register_guest_session` 返回 bool，失败 raise 503，不再下发不可用 token/Cookie | `backend/api/auth/guest_token.py`、`routes.py` |
| A3 | 游客 L2 配置（TTL/签发频控/保留期）读取绕过 Admin DB → 全部改 `get_effective_int`，清理任务每轮重读 | `guest_token.py`、`routes.py`、`user.py` |
| A4 | legacy username 登录无限重试 → 401 前 `record_login_failure`，成功 `clear_login_failures` | `auth/routes.py` |
| A5 | `HTTPException` 处理器丢 `Retry-After` → 两处 `JSONResponse` 透传 `headers=exc.headers` | `backend/app.py` |
| A6 | 空间分析匿名可调 10 个 Shapely 算子 → `/api/v1/spatial/analysis` 接入 `require_api_access_or_guest_noconsume`（不耗配额） | `backend/api/spatial/router.py` |
| A7 | 下载在 worker 启动前取消丢预扣配额 → 提前取消分支退款 + 清理 `_cancelled_tasks` | `backend/domains/tiles/download/download.py` |

#### 主题 B：后端 SSRF、配置、流式与异步

| 项 | 症状 → 根因 → 修复 | 文件 |
|---|---|---|
| B1 | 域名解析到内网绕过 SSRF 护栏 → `_validate_override_base_url` 与下载模板校验接入 `resolve_host_has_private_ip`（DNS 复判 + fail-closed 缓存） | `backend/core/net_guard.py`、`api/agent_chat/utils.py`、`domains/tiles/download/download.py` |
| B2 | CGNAT 等非全局地址漏判 → `is_private_ip` 增加 `not ip.is_global` | `backend/core/net_guard.py` |
| B3 | 个人 Key 代理端点（`/chat/proxy`、`/chat/proxy/stream`）未做 SSRF 校验 → 接入同一 `_validate_override_base_url` | `backend/api/agent_chat/routes.py` |
| B4 | Agent 调用日志 endpoint 恒为 `/api/agent/chat/completions` → `record_agent_call_safe` 增加 `endpoint` 参数，proxy/default-proxy/stream 各传真实路径 | `backend/api/agent_chat/upstream.py`、`routes.py` |
| B5 | 流式零输出干净 `[DONE]` 被 `stream_done` 锁定导致不轮换下一候选 → 锁定条件移除 `stream_done`（零输出换候选重试） | `backend/api/agent_chat/upstream.py` |
| B6 | webhook 非 ASCII secret 比较 `compare_digest` 抛 TypeError → 统一 UTF-8 bytes 比较，稳定 401 而非 500 | `backend/api/webhook.py` |
| B7 | 配置 0.0 折叠（同 #1） | `backend/api/agent_chat/routes.py`、`db.py` |
| B8 | `historical_imagery` 就绪布尔无代际守卫 → `auth_db_generation()` 代际比较 | `backend/services/historical_imagery.py` |
| B9 | 实时统计广播同步 SQLite → `await asyncio.to_thread(_merge_online_tracker, stats)`；center 统计同修 | `backend/api/realtime_stats.py`、`statistics.py` |
| B10 | `api_management.py` 重复 `_utc_date_str` → 删首份重复定义并改正 docstring（北京时间） | `backend/api/api_management.py` |
| B11 | `check_app_import.py` 门禁不保护 `domains` → `FIRST_PARTY` 加 `domains` | `backend/scripts/check_app_import.py` |

#### 主题 C：前端 API / 401 / 会话与配置 draft-then-commit

| 项 | 症状 → 根因 → 修复 | 文件 |
|---|---|---|
| C1 | axios 任意非游客 401 触发会话过期 → 仅 `SESSION_EXPIRED`/`SESSION_ERROR` 走 `markSessionExpired`；凭据错误标记 `isCredentialError` 交调用方 | `frontend/src/api/backend/client.ts` |
| C2 | Agent 原生 fetch 流式 401 不走统一过期流程 → 解析 `detail_code` + 凭据代次/新鲜度校验后调用 `markSessionExpired` | `frontend/src/api/backend/agent.ts` |
| C3 | 60s 会话体检后端不可用时每分钟弹全局 toast → `apiAuthMe({ silent: true })`（`authEndpoints.ts` 接收 config） | `authEndpoints.ts`、`main.ts` |
| C4 | 配额 20s 缓存跨身份（登录/登出）→ `quotaNotice` 增加 `snapshotGeneration`，`sessionCommit`/`guestIdentity` 清缓存，`quotaGuard` 代际隔离在途请求 | `quotaNotice.ts`、`quotaGuard.ts`、`sessionCommit.ts`、`guestIdentity.ts` |
| C5 | 远端偏好响应覆盖在途新语言切换 / 保存响应回滚新改动 → load 以当前最新本机值为准，save 只采纳本次提交字段 | `useUserPreferencesStore.ts` |
| C6 | 配置面板草稿未保存即进入代理请求（违反 draft-then-commit）→ 新增 `committedProxyOverrides` 快照，`llmCall` 只读已提交快照，保存失败不污染 | `agentConfig/configState.ts`、`llmCall.ts`、`personalConfig.ts` |
| C7 | 仅加载模型列表就悄悄改偏好/写 localStorage → 草稿兜底仅内存，不调用 `saveModel`/`apiAgentSaveModelPreference` | `personalConfig.ts` |
| C8 | 个人 Key 保存先乐观切换，失败仍提示成功 → 先 `await apiAgentUpdateUserConfig` 成功再切换；清空 Key 显式传 `clear_personal_key=true` | `personalConfig.ts` |
| C9 | 聊天会话 300ms 防抖在 pagehide 丢失 → `flushPendingPersist` 挂 `pagehide` 事件并随作用域解绑 | `useChatSession.ts` |
| C10 | Cesium 地图命令 `switch_basemap` 把 sink `undefined` 当成功 → fail-closed，仅 `true`/`{success:true}` 成功 | `chat/agent/mapCommand/cesiumAdapter.ts` |
| C11 | Agent 坐标 `null`/空串被转 0 → `parseFiniteNumber` 拦截 | `chat/agent/mapCommand/shared.ts` |

#### 主题 D：OL 底图、交互与数据导入

| 项 | 症状 → 根因 → 修复 | 文件 |
|---|---|---|
| D1 | 熔断自动回退一次性标志卡死后续手动切换 → 标志只在 watcher 入口读取清零，改为参数传递；默认预设判定改用绑定前快照；多图层 stack 按 `resolvePresetLayerIds` 解析验证句柄 | `ol/basemap/composables/useBasemapSelectionWatcher.ts` |
| D2 | 卷帘自定义 URL 依赖创建时固化 context、恢复位置未同步裁剪 → `createSource(overrides)` 支持运行时覆盖；`updateSwipePosition` 同步 0.5 / 恢复位置 | `useBasemapSwipe.ts`、`basemapResolver.ts` |
| D3 | 源替换后超时监测标志阻止重新挂监听 → 记录 monitor 的 source 判重并清理旧监听 | `useBasemapResilience.ts` |
| D4 | 概览图 token 不走 layerInstances 重建 → 注册 `overviewTokenRefresher` 单槽钩子，tk 变化同步 `setUrl`；卸载注销 | `useRuntimeMapTokenPool.ts`、`useMapBootstrap.ts` |
| D5 | 逆地理选点不取消进行中的公交选点 → 选点通道互斥（拒绝并清空 pending bus pick） | `useMapInteractionPickers.ts` |
| D6 | 非标准 XYZ 适配器丢失 `maxZoom` → 透传 `xyzOptions.maxZoom` | `tile-source/xyzSource.ts` |
| D7 | OL 归档导入 blob URL 租约疑似泄漏 → 对抗复核证明当前调用链（根 context adopt + 子 context commit）在根 scope `dispose()` 中已释放初始引用，新增用例不可区分且假设分支不可达，**撤回修复代码、保留幂等回归用例**，列为复核撤销项 | `ol/data-import/composables/useLayerDataImport.ts`、`tests/ol/importPipeline.test.ts` |
| D8 | `await` 期间组件卸载仍创建地图/监听器 → `componentUnmountedRef` 守卫 | `useMapBootstrap.ts` |
| D9 | `?dev=1` 时 IP 定位回退短路 → 改为传给候选构造的免费服务开关 | `common/map-view/useUserLocation.ts` |
| D10 | ArcGIS Web Mercator 属性纬度整体偏 −90° → 反算常数 `−180` 改 `−90` | `common/basemap/arcgisAttributeQuery.ts` |
| D11 | 投影 WKT 取第一个 EPSG AUTHORITY（椭球/基准码）→ 改取最后一个（PROJCS 码） | `common/data-import/crs/crs-engine.ts` |
| D12 | DBF `CP936`/`CP950` 等标签 TextDecoder 不识别 → WHATWG 别名归一（dbfParser + shp/encoding 同步） | `parsers/dbfParser.ts`、`parsers/shp/encoding.ts` |
| D13 | KML 短 GBK 文档被 UTF-16LE 抢占 → 评分（替换字符 + KML 标记 + 0x00 占比） | `parsers/kmlParser.ts` |
| D14 | CSV 引号内换行被截断成多条记录 → `splitCsvRecords` RFC4180 引号感知切分 | `parsers/tabularParser.ts` |
| D15 | `remoteServices` 重注册把已隐藏服务重置为 visible → 未显式传 visible 保留 `existing.visible` | `common/basemap/remoteServices.ts` |

#### 主题 E：Cesium 生命周期 / 图层 / 罗盘 / 特效

| 项 | 症状 → 根因 → 修复 | 文件 |
|---|---|---|
| E1 | 绘制/测量结束不恢复 Cesium 默认双击 → 暂存原 `LEFT_DOUBLE_CLICK` action，teardown/取消恢复（幂等，已在交互期间被重注册则不覆盖） | `cesium/composables/draw/useCesiumDrawMeasure.ts` |
| E2 | 路线重绘 TOC 幽灵档案 → `destroyHandle` 调用 `purgeRecord` | `cesium/composables/draw/useCesiumRouteRendering.ts` |
| E3 | ShallowWater 二次 dispose 抛 TypeError → 幂等守卫 + `water?.material?.dispose()` | `shallow-water/composables/useShallowWater.ts` |
| E4 | 流体创建失败残留全屏天空 PostProcessStage → 失败路径改调 `cleanup(true)` | `fluid-simulation/FluidSimulationPanel.ts` |
| E5 | GeoTIFF 拉伸高程后透明度失效 → `setHeightMeshOpacity` 缩放 `MaterialAppearance.material.uniforms.color.a`（保持 baseAlpha + 换新 Color 引用） | `cesium/composables/dataImport/dataSourceDisplay.ts` |
| E6 | 罗盘 TOC 删除后本地 entity 幽灵、透明度滑杆对 imagery 记录无效 → watch `loadedDataSources` 清 entity；记录附带 `setOpacity` 回调回写 compassStore | `cesium/composables/compass/useCesiumCompass.ts`、`dataSourceDisplay.ts` |
| E7 | viewer 重试链 capabilities builder 未重注册 / terrain watcher 布尔守卫不重挂 → 暴露 `registerCapabilitiesProxyBuilder` 在 initViewer 幂等调用；watcher 按 viewer 身份判重并可重挂 | `useCesiumLayers.ts`、`useCesiumBootstrap.ts`、`useCesiumDataImport.ts` |
| E8 | Cesium 样式 `<link>` 加载失败未摘除导致后续重试短路 → `onerror` 先 `link.remove()` | `cesium/composables/core/cesiumRuntime.ts` |
| E9 | 多边形罗盘宫位命中错层 → 按 `getBoundaryRadiusAtAngle` 逐层求交，含旋转与天池内边界 | `common/compass/services/compassHitTest.ts` |
| E10 | 无人机模型取消加载 blob URL 泄漏 → `try/finally` + `transferred` 标志统一 `revoke`（同 #8） | `cesium/modules/planar-route/utils/frustum.ts` |

#### 主题 F：移动端手势 / 路由 / 配置静态回归

| 项 | 症状 → 根因 → 修复 | 文件 |
|---|---|---|
| F1 | 真实 DOM `TouchList` 非数组 → `touchList()` 按 `ArrayLike` 读取并 `Array.from` | `frontend/src/utils/mobileViewportLock.ts` |
| F2 | 双指仅第一指在豁免区即放行 → `touches.every(isExempt)` | `frontend/src/utils/mobileViewportLock.ts` |
| F3 | `/home?s=1` 纯 query 导航跳过分享注入 → 分享模式分支移到 `isRealNavigation` 早退之前，并导出 `authNavigationGuard` | `frontend/src/router/index.ts` |
| F4 | 51.la `hashMode: true` 虚增 PV → 改 `false` + 静态回归 | `frontend/public/min-enhanced.js` |
| F5 | `.env.example` 应急游客默认与基线相反 → `VITE_EMERGENCY_GUEST_MODE=0` 并修注释 | `deploy/.env.example` |

## 修改原因

- 第一批 13 项均为独立对抗验证（verifier 读当前代码复现）确认的真实缺陷：其中空间分析匿名重计算、legacy 登录无节流、移动端缩放锁真机失效属安全/核心体验问题；temperature 0.0、个人 Key 假成功、下载取消丢配额、Retry-After 丢失属状态/契约一致性问题；其余为回归（51.la hashMode、应急游客样例、`domains` 门禁盲区）与资源/状态泄漏。
- 第二批 11 项、第三批 15 项（含原 2 项待决策项，已按 catalog 权威口径落地）与第四批主题 A–F 为并行审计 workflow / 八路代理补充发现并经 verifier 复核确认：核心为 401 语义误清会话、游客 token 持久化失败仍签发、SSRF DNS 绕过与个人 Key 代理未护栏、OAuth bind 账号接管、Agent 配置 draft-then-commit 违背、Cesium 生命周期/资源清理、OL 底图状态机与数据导入编码等。
- 均采用最小、可回归的改法，不改变既有成功路径与配置键集合；需决策项未擅改，统一登记 TODO 台账。

## 解决方案（实施步骤）

1. 基线记录：HEAD `6c61887c9`（V3.7.40），工作区干净；基线门禁全绿，后端 417 passed + 24 subtests，前端 102 files / 780 tests。
2. 逐项按上表选定方案实施第一批 13 项修复，每项补充/更新回归测试。
3. 运行定向测试 → 全量后端 pytest → 前端 typecheck / eslint / vitest → 7 项门禁 → 红线扫描。
4. 等待审计 workflow 剩余 7 路完成，按 verifier 结论并入第二批修复（11 项）与第三批（15 项），并由八路并行代理补充第四批主题 A–F；需决策/实机项登记 TODO 与本日志遗留节。
5. 回填本日志「修改内容 / 测试方案 / 变更文件清单 / 遗留与风险」，同步 `frontend-structure.md`（新增测试目录注解）、`backend-structure.md`（新增测试条目）、`project-structure.md`、`bugfix-optimization-plan.md`（2026-12-18 决策台账）；全局验证交由主代理统一执行。

## 测试方案

> **验证口径分层**：① Automated Verified = 已有实际命令输出记录的检查；② 待主代理统一验证 = 第二批/第三批/第四批新增/修改测试已落盘但本日志回填时未由本代理重新执行；③ Needs Real-Device / Manual Verification = 自动化无法覆盖的真机/人工/外部凭证项。

### Automated Verified（已有实测记录）

#### 第一批（2026-12-18 14:45-14:47，第一批实施代理执行）

| 检查 | 命令 | 结果 |
|---|---|---|
| 后端新增定向测试 | `cd backend && .venv/Scripts/python.exe -m pytest tests/test_agent_config_zero_values.py tests/test_http_exception_headers.py tests/test_login_legacy_throttle.py tests/test_download_cancel_refund.py tests/test_spatial_auth.py -q` | **12 passed**（1.03s） |
| 后端全量测试 | `cd backend && .venv/Scripts/python.exe -m pytest -q` | **429 passed, 2 warnings, 24 subtests passed**（4.15s；基线 417 passed + 12 新增） |
| import app 门禁 | `cd backend && .venv/Scripts/python.exe scripts/check_app_import.py` | `[OK] import app 通过（桩三方：无）` · 路由断言 138 条通过 |
| 前端定向测试 | `cd frontend && npx vitest run tests/ui/mobileViewportLock.test.ts tests/config/analyticsHashMode.test.ts tests/agent-config/mapCommandValidation.test.ts tests/agent-config/personalConfigSave.test.ts tests/cesium/playerFlyState.test.ts` | **5 files / 17 tests passed** |
| 前端类型检查 | `cd frontend && npm run typecheck` | exit 0（`vue-tsc --noEmit` 无输出） |
| 前端 ESLint | `cd frontend && npx eslint src --max-warnings=0` | exit 0（无输出） |
| 前端全量测试 | `cd frontend && npx vitest run` | **106 files / 787 tests passed**（6.61s；基线 102 files / 780 tests + 4 新增文件 7 例） |
| 维护门禁 fixture | `python -m unittest Scripts.tests.test_maintenance_gates -v` | **13 tests OK**（新增 `domains` 保护 1 例） |
| 仓库 7 项门禁 | `CheckStructureTree --quiet` / `CheckDocumentation --quiet` / `CheckConfigRegistry -q` / `CheckDomainDeps frontend/src` / `CheckVueParadigm frontend/src` / `CheckUiConventions` / `CheckVersionConsistency` | 全部 exit 0：结构树 911/911；后端结构树 130/130 + TODO 46 漏索引 0；配置通过；领域 TOTAL 0；范式 87 个通过；UI 通过；版本 V3.7.40 一致 |

> 注：`CheckVersionConsistency.py` 不接受 `--quiet` 参数（基线探测发现），按其默认参数运行通过。

#### 并行会话基线（引用，非本回填代理执行）

同日 17:10 的并行 V3.7.41 暂存区审查日志（`2026-12-18-v3741-staged-review-and-consolidation.md`）记录：后端全量 471 passed + 24 subtests，前端全量 120 files / 849 tests，typecheck / eslint / 7 项门禁全绿，3 个未跟踪测试 11 例通过。该基线覆盖当时全部暂存改动；本回填只改 Docs，不改变测试结果。详细后续审查结论见该日志。

### 主代理统一验证（第二批 / 第三批 / 第四批新增与修改的自动化测试）——已实测通过

| 范围 | 测试文件 | 状态 |
|---|---|---|
| 后端鉴权/SSRF/游客/配置 | `test_guest_l2_config.py`、`test_oauth_bind_ticket.py`、`test_agent_proxy_ssrf.py`、`test_ssrf_outbound_guards.py`、`test_storage_generation_and_async_guards.py`、`test_net_guard.py`、`test_guest_identity.py`、`test_agent_stream.py`、`test_webhook_helpers.py` | ✅ 随全量 `pytest -q` 通过 |
| 前端 401/会话/配额/配置 | `client401Handling.test.ts`、`agentStream401.test.ts`、`preferencesRace.test.ts`、`quotaSnapshotCache.test.ts`、`proxyCommittedOverrides.test.ts`、`authLazyBoundary.test.ts`、`coordinateFormatter.test.ts` | ✅ 随全量 `vitest run` 通过 |
| 前端 OL/Cesium/数据导入 | `switchBasemapResult.test.ts`、`compassHitTestPolygon.test.ts`、`compassTocOpacity.test.ts`、`heightMeshOpacity.test.ts`、`basemapCircuitAutoFallback.test.ts`、`mapInteractionPickers.test.ts`、`overviewRuntimeTokenSync.test.ts`、`parserEncodingRegression.test.ts`、`remoteServicePersistence.test.ts`、`ol/importPipeline.test.ts` | ✅ 随全量 `vitest run` 通过 |
| 前端路由/手势/URL | `shareModeQueryNav.test.ts`、`mobileViewportLock.test.ts` | ✅ 随全量 `vitest run` 通过 |
| 全量回归 + 文档门禁 | 后端 `pytest -q` → **491 passed, 24 subtests passed**；前端 `npm run typecheck` / `eslint src --max-warnings=0` → exit 0；`vitest run` → **121 files / 862 tests passed**；7 项仓库门禁 → 全部 exit 0（结构树 911/911、后端结构树 137/137、配置登记通过、域依赖 TOTAL 0、Vue 范式 87、UI 约定通过、版本 V3.7.41）；`unittest Scripts.tests.test_maintenance_gates` → 13 OK；`scripts/check_app_import.py`（backend cwd）→ import app 通过（桩三方：无） | ✅ **主代理最终实测**（2026-12-18 18:02） |
| 日志监控鉴权撤回后的最终复验 | 后端 `pytest -q` → **478 passed, 24 subtests passed**（撤回删除 `test_monitor_auth.py` 14 例）；前端 `npm run typecheck` / `eslint src --max-warnings=0` → exit 0；`vitest run` → **121 files / 864 tests passed**；7 项仓库门禁 → 全部通过（结构树 911/911、后端结构树 136/136、TODO 46、配置登记通过、域依赖 TOTAL 0、Vue 范式 87、UI 约定 703/703、版本 V3.7.41） | ✅ **主代理复验**（2026-12-18 日志监控鉴权撤回后） |

### Needs Real-Device / Manual Verification（待用户/真机）

1. **移动端缩放锁与双指**：Android Chrome / iOS Safari/微信真机双击文字与双指缩放应被拦截；一指地图 + 一指页面时整页缩放也应被拦截；地图画布与输入框内手势仍正常。
2. **人物漫游飞行 HUD**：进入漫游按 F 切换飞行，面板飞行徽标应实时切换（HUD 绑定的 `playerController.isFlying`）。
3. **个人 Key 保存/清空**：无效 Key/Base URL 点击保存应出现「保存配置失败」且不切换模式、不清空输入；清空输入框保存后后端旧 Key 应被清除；仅加载模型列表不得改写账号偏好。
4. **配置 draft-then-commit**：修改模型/参数/URL 但未点保存时，下一次对话请求不应携带未保存 override。
5. **51.la 统计**：线上部署后确认地图平移/缩放不再虚增 PV（hashMode 关闭）。
6. **空间分析游客/分享模式**：`?s=1` 分享模式与登录用户应仍可正常使用空间分析；未持有任何 token 的匿名请求应返回 401。
7. **无人机模型加载取消**：面状航线加载无人机模型时点击取消后重试，不再累积 blob URL。
8. **401 会话语义**：错误密码登录/修改密码输错当前密码不应清会话或跳 `/register`；真实会话过期应正常弹窗并跳转；Agent 流式聊天会话过期同样处理；分享链接 `/home?s=1` 纯 query 切换应自动注入游客身份。
9. **Cesium 实机生命周期**：含真实 WebGL 场景——绘制/测量结束后默认双击缩放恢复；路线重绘后 TOC 无幽灵条目；ShallowWater 卸载无二次 dispose 报错；流体创建失败无残留全屏天空后处理；GeoTIFF 拉伸高程后 TOC 透明度生效；罗盘多边形宫位点选准确、TOC 删除/透明度生效；viewer 重试链底图/terrain watcher 重挂正常；Cesium 样式加载失败后可重试。
10. **OL 实机**：底图熔断自动回退后立即手动切换可再次触发熔断提示；卷帘拖拽/刷新恢复位置与裁剪一致；概览图随主图 token 轮换；逆地理/公交/天气选点互斥；自定义 XYZ 服务 maxZoom 生效；ArcGIS 属性查询纬度正确；`?dev=1` 时仍允许 IP 定位回退。
11. **数据导入**：GBK/CP936 DBF/KML、含引号内换行的 CSV、投影 WKT 文件在浏览器真实解码与导入正确。
12. **OAuth 绑定安全**：绑定回调用其它账号的 ticket 应被 403 拒绝；正常绑定流程不受影响。
13. **SSRF/Webhook 外部联调**：公网域名解析到内网的 override/下载模板应 400；含非 ASCII 的 webhook secret 投递应稳定 401 而非 500；真实 API Key 下零输出流应轮换下一候选。

## 变更文件清单

| 文件 | 变更 |
|---|---|
| `backend/api/agent_chat/routes.py` | 两处 `effective.temperature` 改为 `is not None` 判定 |
| `backend/api/agent_chat/db.py` | provider `temperature` / `top_p` 回退改为 `is not None` 判定 |
| `backend/app.py` | `http_exception_handler` 两个 `JSONResponse` 透传 `headers=exc.headers` |
| `backend/api/auth/routes.py` | legacy username 登录分支接入 `record_login_failure` / `clear_login_failures` |
| `backend/domains/tiles/download/download.py` | `_process_download_task` 启动前取消分支退款 + 清理 `_cancelled_tasks` |
| `backend/scripts/check_app_import.py` | `FIRST_PARTY` 加入 `domains`，docstring 同步 |
| `backend/api/spatial/router.py` | `/api/v1/spatial/analysis` 增加 `Depends(require_api_access_or_guest_noconsume)` |
| `backend/tests/test_agent_config_zero_values.py`（新增） | Agent 配置 0.0 回归（3 例） |
| `backend/tests/test_http_exception_headers.py`（新增） | HTTPException headers 透传回归（3 例） |
| `backend/tests/test_login_legacy_throttle.py`（新增） | legacy 登录节流回归（2 例） |
| `backend/tests/test_download_cancel_refund.py`（新增） | 下载提前取消退款回归（2 例） |
| `backend/tests/test_spatial_auth.py`（新增） | 空间分析鉴权回归（2 例） |
| `Scripts/tests/test_maintenance_gates.py` | 新增 `domains` 第一方保护断言（1 例） |
| `frontend/src/utils/mobileViewportLock.ts` | `touchList()` 支持 DOM TouchList 类数组 |
| `frontend/tests/ui/mobileViewportLock.test.ts` | 测试桩改为 TouchList 类数组形态 |
| `frontend/src/domains/common/chat/agent/mapCommand/shared.ts` | `parseFiniteNumber` 拦截 null/undefined/空白字符串 |
| `frontend/tests/agent-config/mapCommandValidation.test.ts`（新增） | 坐标/bbox 校验回归（3 例） |
| `frontend/src/domains/cesium/modules/planar-route/utils/frustum.ts` | 无人机模型 blob 所有权转移前异常路径统一 revoke |
| `frontend/public/min-enhanced.js` | `hashMode: false` |
| `frontend/tests/config/analyticsHashMode.test.ts`（新增） | 51.la hashMode 静态回归（1 例） |
| `deploy/.env.example` | `VITE_EMERGENCY_GUEST_MODE=0` 与注释修正 |
| `frontend/src/domains/common/chat/composables/agentConfig/personalConfig.ts` | 先 await 后端保存成功再切换本地模式，失败提示错误 |
| `frontend/tests/agent-config/personalConfigSave.test.ts`（新增） | 个人 Key 保存状态回归（2 例） |
| `frontend/src/domains/cesium/modules/player-controller/playerController.ts` | 新增 `onFlyChange` 回调与 `setFlying()` |
| `frontend/src/domains/cesium/modules/player-controller/systems/InputSystem.ts` | `toggleFly` 改调 `c.setFlying` |
| `frontend/src/domains/cesium/modules/player-controller/usePlayerController.ts` | 订阅 `onFlyChange` 同步 `isFlying` |
| `frontend/tests/cesium/playerFlyState.test.ts`（新增） | `setFlying` 回调回归（1 例） |
| `Docs/Guide/backend-structure.md` | 登记 10 个新增后端测试文件（含 `test_agent_stream.py` / `test_guest_identity.py` / `test_webhook_helpers.py` 批注补强） |
| `Docs/Guide/project-structure.md` | 登记 `2026-12-18/` 日志目录与文件 |
| `Docs/LLM_record/26-12/2026-12-18/2026-12-18-bug-and-legacy-audit-fixes.md`（新增） | 本日志 |

### 第二批 / 第三批 / 第四批（补登，108 个变更条目中的其余文件）

#### 后端源码（第二批 / 第三批 / 第四批）

| 文件 | 变更 |
|---|---|
| `backend/api/agent_chat/upstream.py` | `record_agent_call_safe` 增加 `endpoint` 参数；流式锁定条件移除 `stream_done`（零输出轮换候选） |
| `backend/api/agent_chat/routes.py` | 4 个端点传入真实 `endpoint`；`/chat/proxy` 与 `/chat/proxy/stream` 接入 `_validate_override_base_url` SSRF 护栏 |
| `backend/api/agent_chat/utils.py` | `_validate_override_base_url` 增加 `resolve_host_has_private_ip` DNS 复判（fail-closed） |
| `backend/api/api_management.py` | 删除重复 `_utc_date_str` 定义，保留北京时区版本并修正 docstring |
| `backend/api/auth/guest_token.py` | `register_guest_session` 返回 `bool`；TTL 改 `get_effective_int` |
| `backend/api/auth/routes.py` | OAuth bind ticket 携带/校验 state username；游客签发限频/TTL 改 `get_effective_int`；持久化失败 503；legacy 节流（同第一批） |
| `backend/api/auth/user.py` | 游客保留期清理每轮循环内 `get_effective_int` 重读 |
| `backend/api/realtime_stats.py` | 广播前 `_merge_online_tracker` 改 `await asyncio.to_thread` |
| `backend/api/statistics.py` | center 统计的 `_merge_online_tracker` 改 `asyncio.to_thread` |
| `backend/api/webhook.py` | secret 比较编码为 UTF-8 bytes，避免非 ASCII 抛 TypeError 500 |
| `backend/core/net_guard.py` | `is_private_ip` 增加 `not ip.is_global`（覆盖 CGNAT 等非全局地址） |
| `backend/domains/tiles/download/download.py` | `_validate_tile_template` 增加 DNS 解析复判（fail-closed） |
| `backend/services/historical_imagery.py` | `_storage_ready` 改为 `auth_db_generation()` 代际守卫 |
| `backend/tests/test_agent_proxy_ssrf.py`（新增） | 个人 Key 代理端点 SSRF 拒绝内网/解析到内网域名 + 接受公网 + endpoint 归因（4 例） |
| `backend/tests/test_guest_l2_config.py`（新增） | 游客 TTL/限频/保留期走 `get_effective_int` 且每轮重读（3 例） |
| `backend/tests/test_oauth_bind_ticket.py`（新增） | OAuth bind ticket 用户名绑定与不匹配 403 回归 |
| `backend/tests/test_ssrf_outbound_guards.py`（新增） | override_base_url 与下载模板 DNS SSRF 复判/fail-closed 回归 |
| `backend/tests/test_storage_generation_and_async_guards.py`（新增） | historical 代际守卫 / 实时统计 to_thread / `_utc_date_str` 单一定义（3 例） |
| `backend/tests/test_net_guard.py` | 增加 CGNAT 与 DNS 解析复判/fail-closed 缓存用例 |
| `backend/tests/test_guest_identity.py` | 补 `register_guest_session` 失败返回 False 用例 |
| `backend/tests/test_agent_stream.py` | 补零输出干净 `[DONE]` 轮换下一候选、全候选零输出报错用例 |
| `backend/tests/test_webhook_helpers.py` | 补非 ASCII secret 错配返回 401 而非 500 用例 |
| `backend/tests/test_oauth_bind_ticket.py` / 其余新增测试（见第一批清单） | 同第一批表 |

#### 前端源码（第二批 / 第三批 / 第四批）

| 文件 | 变更 |
|---|---|
| `frontend/src/api/backend/client.ts` | 仅结构化 `SESSION_EXPIRED/SESSION_ERROR` 触发 `markSessionExpired`，其余 401 标 `isCredentialError` |
| `frontend/src/api/backend/agent.ts` | 流式 401 解析 `detail_code` + 凭据新鲜度校验后走统一会话过期 |
| `frontend/src/api/backend/authEndpoints.ts` | `apiAuthMe(config?)` 透传请求配置 |
| `frontend/src/api/quotaNotice.ts` | 增加 `snapshotGeneration` 代际与 `getQuotaSnapshotGeneration` |
| `frontend/src/api/quotaGuard.ts` | 在途请求按代际隔离，迟到响应不写回新身份缓存 |
| `frontend/src/main.ts` | 60s 会话体检 `apiAuthMe({ silent: true })` |
| `frontend/src/router/index.ts` | 分享模式注入移到 `isRealNavigation` 早退前；导出 `authNavigationGuard` |
| `frontend/src/domains/common/user/services/sessionCommit.ts` | 登录提交/重置会话清配额快照 |
| `frontend/src/domains/common/user/services/guestIdentity.ts` | 新游客身份/重置清配额快照 |
| `frontend/src/domains/common/user/stores/useUserPreferencesStore.ts` | 偏好 load/save 竞态保护（最新本机语言/仅提交字段） |
| `frontend/src/domains/common/chat/composables/agentConfig/configState.ts` | 新增 `CommittedProxyOverrides` 已提交快照 |
| `frontend/src/domains/common/chat/composables/agentConfig/llmCall.ts` | 代理请求只读已提交快照，不读面板草稿 |
| `frontend/src/domains/common/chat/composables/agentConfig/personalConfig.ts` | 加载模型不改偏好；保存先 await 后切换 + `clear_personal_key`；重建已提交快照 |
| `frontend/src/domains/common/chat/composables/useChatSession.ts` | `pagehide` 时同步 flush 防抖持久化 |
| `frontend/src/domains/common/chat/agent/mapCommand/cesiumAdapter.ts` | `switch_basemap` 结果 fail-closed（仅 true/`{success:true}` 成功） |
| `frontend/src/domains/common/basemap/arcgisAttributeQuery.ts` | Web Mercator 转纬度常数 `−180` → `−90` |
| `frontend/src/domains/common/basemap/remoteServices.ts` | 未显式传 visible 时保留 `existing.visible` |
| `frontend/src/domains/common/compass/services/compassHitTest.ts` | 多边形罗盘按真实边界逐层求交 |
| `frontend/src/domains/common/data-import/crs/crs-engine.ts` | 投影 WKT 取最后一个 EPSG AUTHORITY（PROJCS 码） |
| `frontend/src/domains/common/data-import/parsers/dbfParser.ts` | CP936/CP950 等 WHATWG 编码别名归一 + TextDecoder 解码 |
| `frontend/src/domains/common/data-import/parsers/kmlParser.ts` | KML 编码选择改为替换字符 + 标记 + 0x00 占比评分 |
| `frontend/src/domains/common/data-import/parsers/shp/encoding.ts` | CPY/DBF LDID 编码提示归一为 WHATWG 标签 |
| `frontend/src/domains/common/data-import/parsers/tabularParser.ts` | 新增 `splitCsvRecords` 引号感知切分（RFC4180 换行） |
| `frontend/src/domains/common/map-view/useUserLocation.ts` | `?dev=1` 改传 `fetchIpLocationCandidate(ip, disableAmapIpLocation)`，不短路 IP 定位 |
| `frontend/src/domains/ol/basemap/composables/useBasemapSelectionWatcher.ts` | 熔断一次性标志改为参数；default preset 快照；多图层 stack 解析验证句柄 |
| `frontend/src/domains/ol/basemap/composables/useBasemapSwipe.ts` | 自定义 URL 运行时 context 覆盖；恢复/启用同步 `updateSwipePosition` |
| `frontend/src/domains/ol/basemap/constants/basemapResolver.ts` | `createSource(overrides?)` 支持运行时 context 覆盖 |
| `frontend/src/domains/ol/basemap/resilience/useBasemapResilience.ts` | 超时监测按 source 身份判重并清理旧监听 |
| `frontend/src/domains/ol/composables/useMapBootstrap.ts` | 概览图 source 独立持有 + token 刷新钩子注册/注销；卸载守卫 |
| `frontend/src/domains/ol/composables/useMapInteractionPickers.ts` | 逆地理选点拒绝并清空待处理公交 pick |
| `frontend/src/domains/ol/composables/useRuntimeMapTokenPool.ts` | 新增 `registerOverviewTokenRefresher` 单槽钩子 |
| `frontend/src/domains/ol/data-import/composables/useLayerDataImport.ts` | 归档租约复核撤销：当前调用链由根 scope `dispose()` 释放初始引用，撤掉不可达分支改动 |
| `frontend/src/domains/ol/tile-source/xyzSource.ts` | 非标准适配器透传 `maxZoom` |
| `frontend/src/domains/cesium/composables/compass/useCesiumCompass.ts` | watch loadedDataSources 清幽灵 entity；记录 `setOpacity` 回调 |
| `frontend/src/domains/cesium/composables/core/cesiumRuntime.ts` | 样式 link 加载失败 `link.remove()` 允许重试 |
| `frontend/src/domains/cesium/composables/core/useCesiumBootstrap.ts` | initViewer 后重注册 `registerCapabilitiesProxyBuilder` |
| `frontend/src/domains/cesium/composables/dataImport/dataSourceDisplay.ts` | 高程网格 Primitive 透明度（MaterialAppearance color.a）；记录 `setOpacity` 分发 |
| `frontend/src/domains/cesium/composables/dataImport/useCesiumDataImport.ts` | terrain watcher 按 viewer 身份判重并重挂 |
| `frontend/src/domains/cesium/composables/draw/useCesiumDrawMeasure.ts` | 暂存/恢复默认 `LEFT_DOUBLE_CLICK` 回调 |
| `frontend/src/domains/cesium/composables/draw/useCesiumRouteRendering.ts` | `destroyHandle` 增加 `purgeRecord` 清理 TOC 幽灵档案 |
| `frontend/src/domains/cesium/composables/layers/useCesiumLayers.ts` | 暴露 `registerCapabilitiesProxyBuilder`；`handleCustomBasemapSubmit` 返回 true/false |
| `frontend/src/domains/cesium/modules/fluid-simulation/FluidSimulationPanel.ts` | 创建失败路径改调 `cleanup(true)` 摘除天空 PostProcessStage |
| `frontend/src/domains/cesium/modules/shallow-water/composables/useShallowWater.ts` | dispose 幂等守卫 + `water?.material?.dispose()` |
| `frontend/src/utils/mobileViewportLock.ts` | 双指豁免改为 `touches.every(isExempt)`（TouchList 类数组见第一批） |

#### 前端测试与文档（第二批 / 第三批 / 第四批）

| 文件 | 变更 |
|---|---|
| `frontend/tests/agent-config/proxyCommittedOverrides.test.ts`（新增） | 草稿未保存不进请求、保存成功/失败/恢复默认快照（4 例） |
| `frontend/tests/auth/agentStream401.test.ts`（新增） | 流式 401 会话失效/凭据错误/旧 token/游客不足（4 例） |
| `frontend/tests/auth/client401Handling.test.ts`（新增） | axios 401 密码错误不清理会话、结构化失效清理（5 例） |
| `frontend/tests/auth/preferencesRace.test.ts`（新增） | 偏好 load/save 在途竞态（2 例） |
| `frontend/tests/auth/quotaSnapshotCache.test.ts`（新增） | 配额缓存登录/重置失效、代际在途响应（5 例） |
| `frontend/tests/basemap/overviewRuntimeTokenSync.test.ts`（新增） | 概览图 token 刷新钩子/轮换通知（3 例） |
| `frontend/tests/cesium/compassTocOpacity.test.ts`（新增） | 罗盘 TOC 透明度回写 compassStore（3 例） |
| `frontend/tests/cesium/heightMeshOpacity.test.ts`（新增） | 高程网格透明度 MaterialAppearance color.a（5 例） |
| `frontend/tests/cesium/switchBasemapResult.test.ts`（新增） | `switch_basemap` sink 返回语义 fail-closed（5 例） |
| `frontend/tests/compass/compassHitTestPolygon.test.ts`（新增） | 多边形罗盘宫位命中回归（7 例） |
| `frontend/tests/data-import/parserEncodingRegression.test.ts`（新增） | Web Mercator 纬度、WKT 投影码、GBK KML、CSV 换行、DBF 编码（5 例） |
| `frontend/tests/ol/basemapCircuitAutoFallback.test.ts`（新增） | 熔断自动回退一次性标记（2 例） |
| `frontend/tests/ol/mapInteractionPickers.test.ts`（新增） | 选点通道互斥（2 例） |
| `frontend/tests/url-state/shareModeQueryNav.test.ts`（新增） | `/home?s=1` 纯 query 分享模式注入（5 例） |
| `frontend/tests/auth/authLazyBoundary.test.ts` | 补 `apiAuthMe({silent:true})` 透传用例 |
| `frontend/tests/basemap/remoteServicePersistence.test.ts` | 补隐藏服务重注册保留 visible 用例 |
| `frontend/tests/ol/importPipeline.test.ts` | 补 commit 后删除图层回收归档 blob URL 用例 |
| `frontend/tests/ui/mobileViewportLock.test.ts` | 桩改类数组 TouchList（同第一批） |
| `Docs/Guide/frontend-structure.md` | 回填本批新增前端测试文件目录注解 |
| `Docs/Guide/backend-structure.md` | 回填本批新增后端测试文件目录注解 |
| `Docs/Guide/project-structure.md` | 登记 `2026-12-18/` 日志目录与文件 |
| `Docs/TODO/bugfix-optimization-plan.md` | 新增 2026-12-18 配置口径与行为决策台账 |

> 说明：以上为审计修复批次变更的补登（第二批回填时 `git status --porcelain` 为 108 条；后续第二波 5 组并行修复、主代理收尾与并行 V3.7.41 审查使最终暂存区为 128 文件 / +5313 / −376，增量文件含 `backend/api/monitor.py`、`backend/tests/test_monitor_auth.py`、`frontend/src/domains/ol/components/LogMonitor.ts`、`frontend/src/domains/common/shell/TopBar.ts`/`TopBar.vue`/`ControlsPanel.ts`、`frontend/src/domains/common/map-view/coordinateFormatter.ts`、`frontend/tests/map-view/coordinateFormatter.test.ts`、`Docs/Architecture/utility-tools.md`、`Docs/Architecture/account-system-ai-quota.md`、`Docs/TODO/guest-identity-governance-plan.md` 等）；第一批表中已列文件不重复。`Docs/LLM_record/26-12/2026-12-18/2026-12-18-v3741-staged-review-and-consolidation.md` 为并行 V3.7.41 审查日志（另一任务产出），不计入本日志修复清单。
> 2026-12-18 后续更新：用户拍板撤回日志监控管理员鉴权（所有用户均可见/可订阅，不做安全设置）——`backend/api/monitor.py`、`frontend/src/domains/ol/components/LogMonitor.ts`、`frontend/src/domains/common/shell/TopBar.ts`/`TopBar.vue`/`ControlsPanel.ts` 已恢复 HEAD 内容，`backend/tests/test_monitor_auth.py` 已删除，`logMonitorAdminOnly` i18n key 已移除；暂存区索引仍保留此前 `git add` 的旧版本，待用户自行重新暂存后提交。

## 遗留与风险

1. **待用户决策**（见前文「待决策 / 暂不施工」表与 `Docs/TODO/bugfix-optimization-plan.md`「2026-12-18 配置口径与行为决策台账」）：
   - **已按 catalog 权威口径落地**（不再待拍板）：`GUEST_IDENTITY_RETENTION_DAYS` 统一 7（代码兜底/任务默认/治理文档对齐）；`AGENT_MAX_TOKENS` 默认 65536（`.env*` 32768 为部署覆盖并加注释）；`PRESENCE_IDLE_CHALLENGE_SECONDS` 默认 300（调用点与 catalog 对齐断言）；`/monitor/logs/stream` 鉴权按用户拍板撤回（全员可见，不做安全设置）；`coordinateFormatter` `format_1/2` 带符号输出与越界拒绝（`normalizeCoordinate` 不再镜像）。
   - 仍待拍板：`addBaseImageryLayers` 启动编排钩子 vs 真实加载结果语义（见决策台账 #4）。
2. **主代理统一验证已完成（2026-12-18 18:02 实测）**：后端 `pytest -q` 491 passed / 24 subtests；前端 `vue-tsc --noEmit` 与 `eslint src --max-warnings=0` exit 0；`vitest run` 121 files / 862 tests passed；7 项仓库门禁全绿；`unittest Scripts.tests.test_maintenance_gates` 13 OK；`check_app_import.py` 通过；HF 红线扫描无违规（仅既有配置键定义/注释，无新增代理/隧道/keepalive）。
3. **对抗复核撤销项**：OL 归档导入 blob URL 租约（原审计 confirmed）经独立复核证明当前调用链（根 context adopt + 子 context commit）在根 scope `dispose()` 已释放初始引用，修复分支不可达且新增用例无区分力 → 已撤回源码改动，保留幂等回归用例；`cesiumAdapter.switchBasemap` fail-closed 回归已由 sink 显式返回 boolean 修复并通过 `tests/cesium` 180 用例。
4. **Needs Real-Device / Manual Verification**：见「测试方案」节 13 项清单；自动化单测不能替代真机手势、真实 WebGL 生命周期、真实图源、外部 API Key 与 OAuth 联调。
5. **未跟踪/暂存状态**：全部改动（含并行代理与主代理收尾）已由主代理 `git add -A` 纳入暂存区（128 files，+5313/−376）；本批次未执行任何 Git 写提交命令（commit/push 归用户）。
6. **并行一致性**：本日志回填期间存在并行 V3.7.41 审查与文档更新（`2026-12-18-v3741-staged-review-and-consolidation.md`）；两份日志均已登记于 `project-structure.md`。
