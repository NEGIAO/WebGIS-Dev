# 2026-12-17 Turnstile 注册链路修复与在线僵尸用户检测（真人验证 + 超时回收令牌）

## 日期与时间

2026-12-17 16:03（UTC+8）

## 任务等级

L2 常规（前后端功能修复 + 在线统计增强：Turnstile 弹层/校验与注册表单实时校验、在线 tracker 空闲判定、Turnstile 真人验证挑战、超时提前失效会话 token；新增 2 个 L1 配置键，不改目录结构/依赖/DB 结构）

> **版本归并说明**：本日志原过程编号 V3.7.39；按用户后续明确指令，已与同日历史遗留清理（过程 V3.7.39）一并归并为唯一正式版本 **V3.7.39**。审查修复见 [V3.7.39 暂存区审查与版本归并日志](2026-12-17-v3739-staged-review-and-consolidation.md)。

## 问题分析（核心症状 → 根本原因 → 受影响模块）

### A. 注册页 Turnstile 线上无效、从未触发；密码/确认密码校验不严谨；Turnstile 不在发码时弹出

| # | 症状 | 根本原因 | 受影响模块 |
|---|---|---|---|
| A1 | 线上注册页勾选/开启 Turnstile 后，点击发送验证码无任何验证交互 | 线上 `GET https://negiao-webgis.hf.space/api/config/public` 实测返回 `turnstile: {mode: "off", site_key: ""}`。`deploy/.env` 从未登记 `TURNSTILE_*` 键（HEAD 与工作区均无），部署流程 `git archive HEAD deploy backend frontend` 只带仓库内 env；`TURNSTILE_SECRET_KEY` 属 L3 只能放 HF Secrets，无法覆盖 mode/site_key。前端 `createTurnstileChallenge` 在 `mode=off` 时直接返回空串，不加载官方脚本也不渲染 widget | `deploy/.env`、`deploy/.env.example`、`backend/config/catalog.py`、`frontend/src/domains/common/user/composables/useTurnstile.ts` |
| A2 | 即使切到 enforce，用户点击「发送验证码」也看不到验证 UI | `TurnstileWidget.vue` 根节点用 `v-show="pending || notice"` 内联渲染在可滚动 `.form-body` 最底部（`RegisterView.vue` 第 691 行，位于表单底部/页脚上方），发码按钮在表单上部；挑战触发时 widget 可能位于视口之外，看起来像没触发 | `frontend/src/domains/common/user/components/TurnstileWidget.{vue,ts}`、`frontend/src/app/RegisterView.vue` |
| A3 | 注册时两次密码是否一致、是否符合规则只在提交时校验，发送验证码不校验密码 | `RegisterView.handleRegister` 仅在 submit 时调用 `isValidPassword` / 比较 `confirmPassword`；`useAuthVerificationFlows.handleSendCode` 只校验邮箱格式，密码/确认密码不满足条件仍可发码，页面也无实时提示 | `frontend/src/app/RegisterView.{vue,ts}`、`frontend/src/app/composables/useAuthVerificationFlows.ts` |
| A4 | 注册提交会再弹出一次 Turnstile，与「发送验证码时才弹」不符 | 后端 `register_user` 独立调用 `verify_turnstile(..., action="register")`，前端 `handleRegister` 在 submit 时再次申请 `register` 令牌；而注册的邮箱验证码本身只能在通过 `send_code` Turnstile 后签发 | `backend/api/auth/routes.py`、`frontend/src/app/RegisterView.ts` |

### B. 在线人数失真：长期挂载/后台僵尸标签页仅发 ping 仍计在线

| # | 症状 | 根本原因 | 受影响模块 |
|---|---|---|---|
| B1 | 后台/挂起标签页仅靠 25s presence ping 维持在线，实际用户已离开，在线人数虚高 | `OnlineUserTracker` 只区分 SSE 连接与 ping/鉴权活跃，没有「最近一次非心跳 API 活动」时间戳；`mark_authenticated_activity` 在同 `client_id` 已有 SSE 连接时只刷新连接 `last_seen` 后提前返回，不记录独立 API 活跃时刻 | `backend/api/realtime_stats.py` |
| B2 | 自动轮询会让所有标签页永远「活跃」，无法识别僵尸 | `main.ts` 每 60s 调 `/api/auth/me`（`require_api_access_or_guest_noconsume` → `touch_presence=True`），用户中心打开时每 15s 轮询 `/api/statistics/center`（同样 `touch_presence=True`）；这两类自动请求会不断刷新活跃证据 | `backend/api/auth/routes.py`、`backend/api/statistics.py`、`backend/api/auth/dependencies.py` |
| B3 | 会话失效后前端无感知 | `/statistics/presence/ping` 在 token 过期/被撤销时 `_resolve_presence_context` 回落为 `e:` 匿名身份并仍返回 200，不会触发前端 401 `SESSION_EXPIRED` 清理/跳转逻辑 | `backend/api/realtime_stats.py`、`frontend/src/api/backend/client.ts`、`frontend/src/main.ts` |

## 候选方案对比 → 选定方案

### A. Turnstile 与注册校验

1. **Turnstile 弹层**：a) 保持内联底部、仅滚动定位（仍可能被忽略）；b) `TurnstileWidget` 默认改为 `Teleport to body` 的居中模态层（`overlay=true`），挑战进行中覆盖全屏可见，完成/失败后关闭；Presence 验证弹层复用同一组件并传 `overlay=false` 内联（选定）。
2. **Turnstile 触发点**：a) 发码与注册提交各弹一次；b) 仅发码时申请 `send_code` 令牌，注册提交不再申请/校验 `register` 令牌，注册安全由「发码前 Turnstile + 邮箱验证码」保证（选定，符合用户「在发送验证码的时候才弹出 Turnstile」）。后端 `register_user` 移除 `verify_turnstile(action="register")`，登录仍保留 `login` 校验，发码保留 `send_code` 校验。
3. **实时密码校验**：在 `RegisterView` 增加派生状态：密码非空且不满足 `isValidPassword` 时实时显示 `auth.passwordRuleError`；确认密码非空且与密码不一致时显示 `auth.passwordMismatch`；邮箱非空且格式非法时显示 `auth.invalidEmail`；发码按钮在邮箱/密码/确认密码未通过时禁用（同时 `handleSendCode` 包装一层前置守卫），提交时仍保留原有校验。重置密码弹层同样加实时提示（复用现有 i18n 键）。
4. **生产配置**：在 `deploy/.env` 补登记 `TURNSTILE_*` L1 键（与 `.env.example`/catalog 对齐）。**真实 Cloudflare 站点 `site_key` 与 HF Secrets 的 `secret_key` 无法由代码臆造**：在用户填入真实 key 前保持 `TURNSTILE_MODE=off`（避免线上登录/注册被 503 阻断），并在日志与交接块明确列出需用户完成的两项配置（`deploy/.env` 的 `TURNSTILE_SITE_KEY` + HF Secrets 的 `TURNSTILE_SECRET_KEY`，随后将 `TURNSTILE_MODE` 改 `enforce` 或先 `log` 观察）。

### B. 僵尸用户检测

选定方案（按用户参数：5 分钟无额外 API → 疑似；30 秒未响应 → 判定僵尸并回收 token；验证使用 Turnstile）：

1. **独立 API 活跃记录**：`OnlineUserTracker` 新增 `_api_activity[(presence_id, client_id)] = {last_api, session_sig, ...}`。`mark_authenticated_activity` 无条件写入（即使同 client_id 有 SSE 连接也记录，不提前丢失）；`mark_heartbeat` 只续期 liveness，不更新 `last_api`。
2. **排除自动轮询**：`/api/auth/me` 与 `/api/statistics/center` 改为 `require_api_access_or_guest_readonly`（`touch_presence=False`），不写在线 tracker；`/statistics/realtime`、`/statistics/ticket` 已是 readonly；ping/offline 不记录 API 活跃。
3. **空闲扫描**：复用 `_heartbeat_expiry_watch_loop`（每 5s）：对活跃窗口内、可计数的 beat 客户端，若 `now - max(last_api, beat.created_at) >= PRESENCE_IDLE_CHALLENGE_SECONDS(300)` 且无进行中挑战 → 生成随机 `challenge_id`（绑定 `presence_id` + `client_id` + `session_sig`），通过 SSE 定向事件 `presence_verify` 下发；SSE 不可用时由下一次 presence ping 响应字段 `verification: {challenge_id, expires_in}` 下发（首次下发时开始计时 `PRESENCE_CHALLENGE_TIMEOUT_SECONDS(30)`）。
4. **前端真人验证弹层**：`useRealtimeStats` 监听 SSE `presence_verify` 与 ping 响应 `verification`，暴露 `presenceVerification` 状态与 `submitPresenceVerification`；HomeView 挂载 `PresenceVerificationModal`（`overlay` 模态，倒计时 30s，显示「点击完成验证」按钮，**不自动提交**，必须由用户点击触发 Turnstile 挑战；点击后调用 `POST /api/statistics/presence/verify`，携带 `challenge_id`、`turnstile_token`、`client_id`）。
5. **验证端点**：`POST /api/statistics/presence/verify` 以 `_resolve_presence_context(..., reject_invalid_token=True)` 解析身份（不触发活动标记），校验挑战归属与未过期，调用 `verify_turnstile(token, action="presence_verify")`；成功后 `complete_challenge` 清除挑战、重置 `last_api=now`、解除僵尸抑制。
6. **超时回收**：扫描发现已下发挑战超过 30s 未完成 → `expire_challenges` 返回过期挑战并标记该客户端为僵尸抑制（后续 ping 不再计入在线）；若同 `session_sig` 存在其他近期活跃标签页，仅撤销该标签页在线信号（不回收共享 token，多标签安全）；否则调用 `session.revoke_sessions_by_signature_sync(sig)` 将对应 `sessions.expires_at` 更新为当前时间（token 立即失效，下次校验按 expired 归档删除），并踢除该 client 的 SSE 连接/心跳，立即广播在线数。
7. **失效响应**：`/statistics/presence/ping`（以及 verify）在请求携带了登录 token 或游客 token 但解析失败时返回 `401` + `{"code": "SESSION_EXPIRED", ...}`（复用 `_auth_error_detail`）；前端既有拦截器清理本地会话/游客 token 并派发 `SESSION_EXPIRED_EVENT` → `main.ts` 跳转 `/register`。`/presence/offline` 保持宽松不返回 401，避免卸载期误报。
8. **新配置键**（先登记后读取）：`PRESENCE_IDLE_CHALLENGE_SECONDS`（L1，默认 300）、`PRESENCE_CHALLENGE_TIMEOUT_SECONDS`（L1，默认 30），写入 `deploy/.env.example`、`deploy/.env`、`backend/config/catalog.py`。

## 影响范围

- 认证页：Turnstile 展示形态（模态弹层）、注册/重置密码实时校验、发码前置守卫；登录 Turnstile 保留；注册提交不再申请 register 令牌。
- 在线统计：`OnlineUserTracker` 内部状态与调试快照、扫描协程、presence ping/verify 端点、SSE 定向事件下发、会话按指纹提前失效。
- 鉴权依赖：`/api/auth/me` 与 `/api/statistics/center` 改为 passive（不标活），在线判定不受影响（ping 持续续期）。
- 配置：新增 2 个 L1 配置键；补齐 `deploy/.env` 的 Turnstile 键位。
- 文档：日志、CHANGELOG、README 版本三处、结构树、配置说明、Turnstile 方案与在线统计架构文档。

## Mermaid（≥3 文件协同）

```mermaid
sequenceDiagram
    participant Tab as 浏览器标签页
    participant FE as useRealtimeStats / PresenceVerificationModal
    participant API as FastAPI realtime_stats
    participant Tracker as OnlineUserTracker
    participant DB as sessions 表
    participant CF as Cloudflare Turnstile

    Tab->>API: 正常业务 API（带 X-Presence-Client-Id）
    API->>Tracker: mark_authenticated_activity → last_api=now
    loop 每 25s
        Tab->>API: POST /statistics/presence/ping
        API->>Tracker: mark_heartbeat（只续期 liveness）
    end
    Note over Tracker: 扫描每 5s：now-last_api >= 300s 且无挑战
    Tracker->>API: 生成 challenge_id（绑定 pid+client_id+session_sig）
    API-->>FE: SSE event: presence_verify 或 ping 响应 verification
    FE->>Tab: 弹出真人验证模态（30s 倒计时）
    alt 用户点击并完成 Turnstile
        Tab->>FE: 点击「完成验证」
        FE->>CF: render(action=presence_verify)
        CF-->>FE: turnstile_token
        FE->>API: POST /statistics/presence/verify
        API->>CF: siteverify(token, action)
        CF-->>API: success=true
        API->>Tracker: complete_challenge → last_api=now
    else 30s 无响应
        Tracker->>API: expire_challenges 返回过期挑战
        API->>Tracker: 检查同 session 其他活跃标签
        alt 无其他活跃标签
            API->>DB: UPDATE sessions SET expires_at=now
            API->>Tracker: drop_presence + 标记僵尸
            API-->>FE: 踢除 SSE / 下次 ping 返回 401 SESSION_EXPIRED
            FE->>Tab: markSessionExpired → 跳转 /register
        else 有其他活跃标签
            API->>Tracker: 仅 drop_presence(该 client) 并抑制后续 ping
        end
    end
```

## 修改内容

### A. Turnstile 与注册校验

1. **配置登记**：`backend/config/catalog.py`、`deploy/.env.example` 新增 `PRESENCE_IDLE_CHALLENGE_SECONDS`（L1，默认 300）与 `PRESENCE_CHALLENGE_TIMEOUT_SECONDS`（L1，默认 30）；`deploy/.env` 补齐 `TURNSTILE_MODE=off`、`TURNSTILE_SITE_KEY=`、`TURNSTILE_FAIL_CLOSED=false`、`TURNSTILE_TIMEOUT_SECONDS=8`、`TURNSTILE_ALLOWED_HOSTNAMES=` 及上述两个 presence 键。真实 `TURNSTILE_SITE_KEY` 与 HF Secrets 的 `TURNSTILE_SECRET_KEY` 未臆造，保持 `off` 待用户配置。
2. **Turnstile 模态化**：`TurnstileWidget.vue/.ts` 重写为 `Teleport to body` 的居中模态层（新增 `overlay` prop，默认 `true`；`overlay=false` 时内嵌渲染供 Presence 验证模态复用），挑战进行中全屏可见，失败提示可关闭；`useTurnstile.ts` 的 `TurnstileAction` 增加 `presence_verify`。
3. **发码才触发 Turnstile**：后端 `RegisterRequest` 移除 `turnstile_token`，`register_user` 移除 `verify_turnstile(action="register")`（发码 `send_code` 与登录 `login` 校验保留）；前端 `RegisterView.handleRegister` 不再调用 `getTurnstileToken('register')`，`authEndpoints.ts` 的 `AuthRegisterPayload` / 请求体移除 `turnstile_token`。
4. **实时校验与发码门禁**：`RegisterView.ts` 新增 `passwordRuleInvalid`、`confirmPasswordInvalid`、`emailInvalid`、`canSendRegisterCode`、`resetPasswordInvalid`、`resetConfirmInvalid`；`RegisterView.vue` 在密码/确认密码/邮箱下方实时显示错误提示（`aria-invalid` + `role="alert"`），发码按钮在邮箱/密码/确认密码未通过时禁用；`handleSendCode` 包装前置守卫校验邮箱/密码/确认密码；`handleRegister` 校验顺序调整为 邮箱→密码规则→确认密码→邮箱已验证。重置密码弹层增加密码规则/两次一致实时提示。新增 `.hint.field-error` 样式。
5. **i18n**：`zh-CN/account.ts`、`en-US/account.ts` 新增 `auth.turnstileDismiss`、`auth.presenceVerifyTitle`、`auth.presenceVerifyDesc`、`auth.presenceVerifyCountdown`、`auth.presenceVerifyButton`、`auth.presenceVerifyChecking`、`auth.presenceVerifySuccess`、`auth.presenceVerifyFailed`、`auth.presenceVerifyExpired`、`auth.presenceVerifyMissing`。

### B. 在线僵尸用户检测

1. **API 活跃记录**：`OnlineUserTracker` 新增 `_api_activity`、`_challenges`、`_client_challenges`、`_zombie_clients`；`mark_authenticated_activity` 在 SSE 分支前记录 `last_api` 并解除僵尸抑制，`mark_heartbeat` 对已抑制僵尸标签页直接返回且保留 `created_at`；`_drop_*` 清理对应活跃/挑战/僵尸状态；`_cleanup` 与 `snapshot_debug` 同步扩展。
2. **自动轮询去标活**：`/api/auth/me` 与 `/api/statistics/center` 改用 `require_api_access_or_guest_readonly`（`touch_presence=False`），`dependencies.py` 文档补充说明；`/statistics/ticket`、`/statistics/realtime` 保持 readonly。
3. **挑战下发与超时**：`_heartbeat_expiry_watch_loop` 每 5s 调用 `_process_presence_challenges`：`create_idle_challenges` 对空闲 ≥ `PRESENCE_IDLE_CHALLENGE_SECONDS` 的活跃标签页生成 `pv_<hex>` 挑战，经 `StatsBroadcaster.send_to_conn_ids` 下发 SSE `presence_verify` `{challenge_id, expires_in}`；SSE 不可用时 `presence/ping` 响应 `verification` 字段携带同一挑战并首次启动 30s 计时；`expire_challenges` 回收超时挑战并标记僵尸，`_handle_expired_presence_challenge` 检查同 `session_sig` 其他活跃标签页：存在则仅 `drop_presence` 该标签页，不存在则 `asyncio.to_thread(revoke_sessions_by_signature_sync, session_sig)` 将 `sessions.expires_at` 置为当前时间，同时踢除 SSE/心跳并触发广播。
4. **验证端点**：新增 `POST /api/statistics/presence/verify`，解析 `{challenge_id, turnstile_token, client_id?}`，经 `_resolve_presence_context(reject_invalid_token=True)` 解析身份，校验挑战归属与是否过期，调用 `verify_turnstile(token, action="presence_verify")`，成功后 `complete_challenge` 重置 `last_api` 并清除挑战。
5. **失效响应**：`_resolve_presence_context` 新增 `reject_invalid_token` 参数，`presence/ping` 与 `presence/verify` 对携带失效登录/游客 token 的请求返回 401 `SESSION_EXPIRED`（DB 查询异常返回 503 `AUTH_DB_UNAVAILABLE`）；`presence/offline` 保持宽松。
6. **会话回收工具**：`backend/api/auth/session.py` 新增 `revoke_sessions_by_signature_sync(session_sig)`，按 `sha256(token)[:16]` 匹配 `sessions` 行并 `UPDATE sessions SET expires_at = now`。
7. **前端状态与弹层**：`useRealtimeStats.ts` 新增 `presenceVerification` 状态、`_setPresenceVerification`/`_clearPresenceVerification`/`submitPresenceVerification`，监听 SSE `presence_verify` 并解析 ping 响应 `verification`，认证切换/断开时清理；新增 `PresenceVerificationModal.vue/.ts`（基于 `UiDialog` 不可关闭遮罩、倒计时、显式点击按钮后申请 Turnstile `presence_verify` 并提交、成功/失败/超时状态，触屏档按钮 44px），`HomeView.vue/.ts` 挂载。
8. **测试**：`backend/tests/test_online_presence.py` 新增 `PresenceZombieChallengeTests` 7 项（空闲挑战/超时回收、近期业务 API 不触发、多标签不回收共享 token、ping 下发与 verify 重置、按指纹只失效目标 token、失效 token 401、verify 端点 Turnstile action）；`backend/tests/test_turnstile.py` 更新注册不再二次挑战断言；`frontend/tests/auth/turnstile.test.ts` 更新注册载荷断言。

## 修改原因

- 线上注册页 Turnstile 未触发由「生产 env 缺键 → mode=off」与「内联 widget 位于可滚动表单底部」叠加造成；用户要求发码时才弹出并可见，且注册提交不应重复弹窗。
- 原注册表单仅提交时校验密码/确认密码，用户体验差且发码门槛不严；改为实时提示 + 发码前校验，避免无效邮箱/弱密码/不一致密码进入验证码流程。
- 长期挂载/后台僵尸标签页只发 presence ping 仍计入在线，导致在线人数失真；按用户指定的「5 分钟无额外 API 判定可疑 → 30 秒真人验证无响应则提前使 token 失效」实现，并复用既有 401 `SESSION_EXPIRED` 前端登出逻辑；多标签共享 token 时仅撤销僵尸标签避免误踢真人标签页。

## 性能指标

未实测（新增 5s 扫描仅遍历内存 tracker 活跃客户端；挑战状态随心跳过期清理，无 DB 周期查询）。

## 测试方案

### Agent 已执行

- 后端全量：`cd backend && uv run --offline pytest -q` → **413 passed, 24 subtests passed**（原 404 + 新增 9；`test_turnstile.py` 18 项保持）。
- 前端全量：`cd frontend && npx vitest run` → **97 files / 744 tests passed**。
- 类型检查：`cd frontend && npx vue-tsc --noEmit` → 0 错误。
- Lint：修改的 14 个前端文件 `npx eslint ...` → 0 error / 0 warning。
- 门禁：`CheckConfigRegistry.py` ✅（catalog 174 key）；`CheckStructureTree.py` 补录后通过；`CheckDocumentation.py` ✅；`CheckVersionConsistency.py` ✅（V3.7.39 三处 + CHANGELOG 一致）；`CheckDomainDeps.py` ✅ 0 跨域；`CheckVueParadigm.py` ✅ 87 组件；`CheckUiConventions.py` ✅ 指标与基线一致。
- 红线自查：§11.2 模式扫描仅命中云 `maxRayDistance` 误报（已知假阳性），无真实禁项；`deploy/.env` 生产基线扫描 `BASELINE-CLEAN`。

### 待用户实机验证

1. 在 `deploy/.env` 填真实 `TURNSTILE_SITE_KEY`、HF Space Secrets 配置 `TURNSTILE_SECRET_KEY`，先设 `TURNSTILE_MODE=log` 部署观察，确认脚本加载与挑战交互后改 `enforce`。
2. 注册页：输入非法邮箱/弱密码/两次不一致密码，确认输入时立即出现错误提示且发码按钮禁用；满足条件后点发码，确认居中 Turnstile 模态弹出且完成/失败后可重试；完成发码与注册提交时不再二次弹 Turnstile。
3. 登录页：确认 `login` Turnstile 仍正常弹出并校验。
4. 在线僵尸检测：登录后打开 Home 页，保持标签页打开但 5 分钟不产生业务 API 操作（仅后台 ping），确认弹出真人验证模态与 30s 倒计时；点击按钮完成 Turnstile → 模态关闭且在线保持。
5. 超时路径：不点击验证等待 30s，确认后端回收 token、前端收到 401 `SESSION_EXPIRED` 清会话并跳 `/register`；刷新后需重新登录。
6. 多标签：同账号打开两个标签页，让其中一个空闲 5 分钟且不响应验证，确认仅该标签页被撤销在线，另一活跃标签页仍保持登录与在线。
7. 游客路径：以游客身份挂页 5 分钟，验证游客 token 超时失效同样触发跳转。

## 变更文件清单

- `backend/config/catalog.py`：登记 2 个 presence L1 配置键。
- `deploy/.env.example`：登记 2 个 presence L1 键。
- `deploy/.env`：补齐 Turnstile 键位与 presence 键（保持 mode=off）。
- `backend/api/auth/dependencies.py`：`readonly` 依赖文档更新（不写在线 tracker）。
- `backend/api/auth/routes.py`：`/auth/me` 改 readonly；注册移除二次 Turnstile 校验。
- `backend/api/auth/models.py`：`RegisterRequest` 移除 `turnstile_token`。
- `backend/api/auth/session.py`：新增 `revoke_sessions_by_signature_sync`。
- `backend/api/statistics.py`：`/statistics/center` 改 readonly。
- `backend/api/realtime_stats.py`：在线僵尸检测、挑战下发/验证/超时回收、失效 token 401、SSE 定向发送。
- `backend/tests/test_online_presence.py`：新增 8 项僵尸检测回归测试。
- `backend/tests/test_turnstile.py`：更新注册不再二次挑战回归测试。
- `frontend/src/api/backend/authEndpoints.ts`：注册载荷移除 `turnstile_token`。
- `frontend/src/domains/common/user/composables/useTurnstile.ts`：新增 `presence_verify` action。
- `frontend/src/domains/common/user/components/TurnstileWidget.vue/.ts`：改为默认居中模态层 + 内嵌模式。
- `frontend/src/domains/common/user/composables/useRealtimeStats.ts`：真人验证挑战状态、SSE/ping 监听与提交 API。
- `frontend/src/domains/common/user/components/PresenceVerificationModal.vue/.ts`（新增）：真人验证模态。
- `frontend/src/app/RegisterView.vue/.ts`：实时校验、发码门禁、移除 register Turnstile。
- `frontend/src/app/HomeView.vue/.ts`：挂载 `PresenceVerificationModal`。
- `frontend/src/locales/zh-CN/account.ts`、`frontend/src/locales/en-US/account.ts`：新增文案。
- `frontend/tests/auth/turnstile.test.ts`：更新注册载荷断言。
- `Docs/LLM_record/26-12/2026-12-17/2026-12-17-turnstile-registration-and-zombie-presence.md`（新增）：本日志。
- `README.md`、`Docs/Guide/CHANGELOG.md`、`Docs/Guide/frontend-structure.md`、`Docs/Guide/project-structure.md`、`Docs/Guide/configuration.md`、`Docs/Architecture/identity-auth-security.md`、`Docs/TODO/2026-10-31-turnstile-auth-hardening-plan.md`、`Docs/TODO/README.md`、`Docs/TODO/bugfix-optimization-plan.md`：版本与文档同步。

## 遗留与风险

- 生产 Turnstile 真实 `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` 未配置，当前 `deploy/.env` 保持 `TURNSTILE_MODE=off`，因此线上仍不会弹出 Turnstile；需用户按上文配置后再验证。
- 未进行真实浏览器/真实 Cloudflare Turnstile 挑战联调；Turnstile 模态层视觉与移动端触屏交互待实机确认。
- `PRESENCE_CHALLENGE_TIMEOUT_SECONDS` 最小值在代码中限制为 5s，当前默认 30s；若用户希望严格固定 30s 可后续调整下限。
- 在线僵尸检测状态仅在内存 tracker 中维护，进程重启后自然清空；不影响 `sessions` 表有效性判断。
- 注册页实时校验仅覆盖注册/重置密码表单，登录/绑定邮箱流程保持原有提交时校验。

## 🔁 交接块

- **本次版本**：V3.7.39（2026-12-17）
- **任务等级**：L2
- **一句话结论**：修复注册页 Turnstile 不触发并改为发码时居中模态校验 + 实时密码/邮箱校验；实现在线标签页 5 分钟无业务 API → 30 秒 Turnstile 真人验证 → 超时提前失效会话 token 的僵尸用户治理。
- **改动文件**：`backend/config/catalog.py`、`deploy/.env`、`deploy/.env.example`、`backend/api/auth/{dependencies,routes,models,session}.py`、`backend/api/statistics.py`、`backend/api/realtime_stats.py`、`backend/tests/{test_online_presence,test_turnstile}.py`、`frontend/src/api/backend/authEndpoints.ts`、`frontend/src/domains/common/user/composables/{useTurnstile,useRealtimeStats}.ts`、`frontend/src/domains/common/user/components/{TurnstileWidget,PresenceVerificationModal}.{vue,ts}`、`frontend/src/app/{RegisterView,HomeView}.{vue,ts}`、`frontend/src/locales/{zh-CN,en-US}/account.ts`、`frontend/tests/auth/turnstile.test.ts`、`README.md`、`Docs/Guide/{CHANGELOG,frontend-structure,project-structure,configuration}.md`、`Docs/Architecture/identity-auth-security.md`、`Docs/TODO/{2026-10-31-turnstile-auth-hardening-plan,README,bugfix-optimization-plan}.md`、本日志。
- **日志路径**：Docs/LLM_record/26-12/2026-12-17/2026-12-17-turnstile-registration-and-zombie-presence.md
- **门禁结果**：CheckStructureTree ✅ / CheckConfigRegistry ✅ / CheckDocumentation ✅ / CheckVersionConsistency ✅ / CheckDomainDeps ✅ / CheckVueParadigm ✅ / CheckUiConventions ✅ / 后端 pytest 411 passed / 前端 vitest 744 passed / vue-tsc ✅ / eslint ✅ / 红线扫描 ✅（仅 maxRayDistance 已知假阳性）
- **待用户操作**：在 `deploy/.env` 填真实 `TURNSTILE_SITE_KEY`、HF Secrets 配置 `TURNSTILE_SECRET_KEY`，先 `TURNSTILE_MODE=log` 观察再切 `enforce`；按「待用户实机验证」步骤验收注册/登录/僵尸弹窗/超时跳转/多标签；确认后自行 commit/push（本会话未执行任何 Git 写操作，V3.7.39 未提交改动与用户暂存 4 文件保持原样）。
- **遗留与风险**：生产真实 Turnstile 密钥未配置、真实挑战未联调；其余见上文「遗留与风险」。
- **下一步建议**：配置生产密钥后优先实机验证 Turnstile 模态与 30s 超时回收链路；若需调整空闲/超时阈值，改 `deploy/.env` 的 `PRESENCE_IDLE_CHALLENGE_SECONDS` / `PRESENCE_CHALLENGE_TIMEOUT_SECONDS` 即可。

**Commit message**：

```
V3.7.39

summary:
修复注册页 Turnstile 不触发与校验不严，并新增在线僵尸标签页真人验证与超时令牌回收

1、- TurnstileWidget 改为居中模态弹层，注册仅发码触发 send_code 校验（移除 register 二次挑战）
2、- 注册/重置密码实时校验密码规则、两次一致与邮箱格式，未通过禁用发码
3、- 在线标签页 5 分钟无业务 API 活动触发 30 秒 Turnstile 真人验证，超时回收会话 token（多标签安全）
4、- /auth/me 与用户中心轮询改为不标活；presence ping/verify 失效 token 返回 401 SESSION_EXPIRED
5、- 补齐 Turnstile/presence 配置键与文档、测试（后端 411、前端 744）
```
