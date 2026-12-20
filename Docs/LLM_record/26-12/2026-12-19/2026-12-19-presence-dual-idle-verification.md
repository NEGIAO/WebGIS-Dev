# 2026-12-19 僵尸用户判定前后端协同修复（前端交互活跃度 + 前端空闲高优触发 + 可关闭确认）

- **日期与时间**：2026-12-19 21:50（UTC+8）
- **任务等级**：L2（常规：后端在线挑战状态机与公开配置 + 前端交互追踪/协同逻辑/验证弹层 + 单测与文档）
- **依据**：用户反馈当前僵尸用户验证仅靠后端 API 频率判定，误判率高且 Turnstile 在国内网络经常卡在“正在验证，请稍候…”无关闭按钮；要求前后端配合判定（点击/URL 更新等均算真人活跃），前端空闲优先级更高，且验证弹窗增加关闭按钮供用户直接确认恢复。

## 一、问题分析（实施前）

### 核心症状

1. **误判真人用户**：WebGIS 用户在前端频繁平移/缩放地图、切换视角、点击按钮、实时更新 URL（`history.replaceState`），但底图瓦片多走第三方或缓存，几乎不触发后端业务 API；后端单凭 `last_api` 空闲 5 分钟就弹出验证窗口。
2. **缺少前端空闲主动触发**：若后台挂起页面存在自动业务请求（或轮询），后端永远以为活跃，前端明明无任何人工操作却不会触发清理。
3. **Turnstile 国内不可用且无逃生通道**：截图显示弹窗停留在“正在验证，请稍候…”、按钮禁用、`UiDialog` 的 `:show-close="false"` 且 `:close-on-overlay="false"` / `:close-on-esc="false"`，国内用户遇到 Cloudflare 脚本或验证慢/失败时既关不掉也无法继续。
4. **前后端阈值可能漂移**：后端公开配置 `/api/config/public` 未下发 `PRESENCE_IDLE_CHALLENGE_SECONDS` / `PRESENCE_CHALLENGE_TIMEOUT_SECONDS`，前端无法与后端配置（如 `deploy/.env` 覆盖值 `600`）保持一致。

### 根本原因

- `backend/api/realtime_stats.py` 的 `OnlineUserTracker` 只维护 `_api_activity`，没有独立的前端用户交互活跃记录 `_client_activity`，也没有区分挑战来源（`backend_idle` vs `frontend_idle`）。
- `POST /api/statistics/presence/verify` 仅接受 Turnstile 校验模式，不支持活跃前端自动确认（`frontend_activity`）或用户显式关闭确认（`user_dismiss`）。
- 前端缺少统一的用户交互 + URL 变化监听（注意 `querySyncScheduler.ts` 提示 51.la 会劫持 `history.replaceState`，因此应通过非侵入式 `location.href` 变化比对而非 monkey-patch `replaceState`）。
- `PresenceVerificationModal` 强制禁用关闭，且在 `submitting=true` 时无取消/关闭入口。

### 受影响模块

- 后端：`backend/config/public.py`、`backend/api/realtime_stats.py`
- 前端：
  - 新增 `frontend/src/domains/common/user/composables/useUserActivity.ts`
  - 修改 `frontend/src/domains/common/user/composables/useRealtimeStats.ts`
  - 修改 `frontend/src/domains/common/user/components/PresenceVerificationModal.{vue,ts}`
  - 修改 `frontend/src/locales/{zh-CN,en-US}/account.ts`
- 测试：
  - `backend/tests/test_online_presence.py`
  - 新增 `frontend/tests/auth/presenceActivity.test.ts`
- 文档：`Docs/Guide/frontend-structure.md`、`Docs/Guide/project-structure.md`、本日志

## 二、方案设计与权衡

### 2×2 协同判定矩阵

| 后端 API 活跃 | 前端 UI/URL 活跃 | 行为 |
|---|---|---|
| 活跃 | 活跃 | 正常在线 |
| 空闲 | **活跃** | **不弹窗**：ping 携带前端活跃信息刷新 `_client_activity`；若仍收到 `backend_idle` 挑战，前端直接以 `mode="frontend_activity"` 自动确认并关闭挑战 |
| **活跃** | **空闲** | **前端高优触发**：前端达阈值时主动发送 `client_idle=true`，后端创建 `source="frontend_idle"` 挑战（不受后台业务 API 取消），立即弹出验证框 |
| **空闲** | **空闲** | 双方同时判定空闲 → 弹出验证框 |

### 关键设计点

1. **单一配置源**：`build_public_config()` 新增 `presence: { idle_challenge_seconds, challenge_timeout_seconds }`（复用既有 L1 键 `PRESENCE_IDLE_CHALLENGE_SECONDS` / `PRESENCE_CHALLENGE_TIMEOUT_SECONDS`，不新增 env 键）；前端默认 300s / 30s，启动后拉取公开配置同步。
2. **非侵入式前端活跃追踪（`useUserActivity.ts`）**：
   - 监听 `pointerdown`、`click`、`keydown`、`wheel`、`touchstart`（`passive: true, capture: true`，节流 1s）以及 `hashchange`、`popstate`。
   - 定期/上报前比对 `window.location.href` 变化，捕获所有 `history.replaceState` 地图视角/状态 URL 更新，**不 monkey-patch `history.replaceState`**，避免与 51.la 统计脚本冲突。
   - 暴露 `getIdleSeconds()`、`recordActivity(reason)`、`checkUrlChanged()`、`getActivitySnapshot()`、`start()`、`stop()`。
3. **后端挑战来源与多模式确认**：
   - `OnlineUserTracker` 新增 `_client_activity[(pid, client_id)]`，`create_idle_challenges` 基线改为 `max(last_api, last_client_activity, created_at)`。
   - 新增 `record_client_activity(...)`（仅在 `client_has_activity` 或 `client_idle_seconds < idle_seconds` 时调用，刷新 `_client_activity` 并取消 `backend_idle` 挑战）。
   - 新增 `create_client_idle_challenge(...)`（`source="frontend_idle"`，幂等、不因 `last_api` 阻塞、立即标记已下发并启动 30s 倒计时）。
   - `_record_api_activity_locked` 仅取消 `source != "frontend_idle"` 的待办挑战，避免后台轮询误取消前端空闲验证。
   - `POST /api/statistics/presence/verify` 支持 `mode`：
     - `turnstile`（默认，向后兼容）：校验 Turnstile 令牌。
     - `frontend_activity`：仅用于 `source != "frontend_idle"` 的挑战（或服务端验证通过）；免 Turnstile 直接完成挑战并记录来源。
     - `user_dismiss`：用户显式点击弹窗关闭按钮/“我仍在操作”，即使此前 `verifying=True`（Turnstile 卡住）也允许立即解除并重置活跃时间。
   - `snapshot_debug()` 补充 `client_activity_age_seconds` 及挑战的 `source` 字段，方便管理员排查各路径占比。
4. **验证弹窗逃生通道（`PresenceVerificationModal`）**：
   - 开启 `UiDialog` `:show-close="true"` 与 `:close-on-esc="true"`（保持 `:close-on-overlay="false"` 防误触），绑定 `@close="handleDismiss"`。
   - 新增次按钮“我仍在操作”（触屏档 ≥44px），在 `submitting=true`（Turnstile 卡住）时**右上角 `×` 与次按钮仍可点击**，点击后立即取消前端等待状态（用请求序号屏蔽迟到的 Turnstile 响应）、调用 `mode="user_dismiss"` 通知后端并重置本地活跃时间。
   - 保留原“点击完成验证”（Turnstile）主按钮；30s 无任何操作仍按原逻辑超时撤销会话并登出。

### 安全权衡说明（向用户透明披露）

- 允许 `frontend_activity` 自动确认及前端关闭按钮直接恢复，优先保障国内真实 WebGIS 用户体验与避免误踢；副作用是纯自动化脚本若主动伪造 `client_has_activity` 或直接调用 `mode="user_dismiss"` 可绕过 Turnstile。后端仍保留身份/标签页/挑战归属/过期校验、ping 节流（1次/5s）与日志/快照 `source` 可观测性；真正挂机无响应的标签页仍会在 30s 超时后回收令牌。

```mermaid
flowchart LR
    UI["前端交互 / URL 变化<br/>(useUserActivity)"] -->|ping 携带 client_idle / has_activity| BE["FastAPI realtime_stats"]
    API["业务 API 活动"] --> BE
    BE -->|"backend_idle 挑战"| FE["useRealtimeStats"]
    UI -->|"idle >= 阈值<br/>(client_idle=true 高优)"| BE
    BE -->|"frontend_idle 挑战"| FE
    FE -->|"backend_idle 且前端仍活跃"| AUTO["auto-ack: mode=frontend_activity"]
    AUTO --> BE
    FE -->|"frontend_idle 或 双方都空闲"| MODAL["PresenceVerificationModal"]
    MODAL -->|"Turnstile 成功"| VER["mode=turnstile"]
    MODAL -->|"点击 × / 我仍在操作"| DIS["mode=user_dismiss"]
    MODAL -->|"30s 无响应"| EXP["后端撤销会话 + 401 登出"]
    VER --> BE
    DIS --> BE
```

## 三、实施步骤

1. 更新 `backend/config/public.py` 输出 `presence` 配置，更新 `backend/api/realtime_stats.py` 实现前后端协同判定与多模式验证。
2. 新增 `frontend/src/domains/common/user/composables/useUserActivity.ts`。
3. 更新 `frontend/src/domains/common/user/composables/useRealtimeStats.ts` 接入公开配置同步、活跃度上报、前端空闲主动触发、后端挑战自动确认与 `dismissPresenceVerification`。
4. 更新 `PresenceVerificationModal.{vue,ts}` 与 `zh-CN/en-US` `account.ts` 增加关闭按钮、“我仍在操作”按钮及卡住时随时可关闭逻辑。
5. 补充后端与前端单元测试并跑全量验证与仓库门禁；同步结构树文档并回填本日志。

## 四、验收标准

- 后端单测覆盖：前端活跃免触发/取消 `backend_idle`、`frontend_idle` 高优创建且不被业务 API 取消、`mode="frontend_activity"` 仅取消 `backend_idle`、`mode="user_dismiss"` 在 `verifying=True` 时仍能成功解除并重置活跃、既有 Turnstile 慢响应/超时用例保持全绿、公开配置返回 `presence` 字段。
- 前端单测覆盖：`useUserActivity` 点击/按键/滚轮/URL 变化（含 `replaceState` 变化比对）与空闲计算、`useRealtimeStats` 对 `backend_idle` 自动确认而不弹窗、对 `frontend_idle` 主动触发与弹窗、关闭/我仍在操作调用 `user_dismiss` 并屏蔽迟到响应。
- 全部仓库门禁、`vue-tsc`、`eslint`、`vitest`、`pytest` 通过。

## 五、实施结果（已验证回填）

### 实际修改文件清单

- `backend/config/public.py` — `build_public_config()` 新增 `presence: { idle_challenge_seconds, challenge_timeout_seconds }`（复用既有 L1 配置键，无新增 env 键）。
- `backend/api/realtime_stats.py` —
  - `OnlineUserTracker` 新增 `_client_activity`、`_record_client_activity_locked` / `record_client_activity`、`create_client_idle_challenge`、`get_challenge_source`。
  - `create_idle_challenges` 基线升级为 `max(last_api, last_client_activity, created_at)` 并标记 `source="backend_idle"`；`challenge_for_client` 与 SSE `presence_verify` payload 增加 `source`。
  - `_record_api_activity_locked` 与 `_record_client_activity_locked` 仅取消 `source != "frontend_idle"` 的待办挑战，避免后台 API 或 routine ping 误取消前端主动空闲验证。
  - `POST /api/statistics/presence/ping` 解析 `client_has_activity` / `client_idle_seconds` / `client_activity_reason` / `client_idle`（`client_idle=true` 不受 5s 心跳节流阻塞，立即创建 `frontend_idle` 挑战并返回）。
  - `POST /api/statistics/presence/verify` 支持 `mode="turnstile"`（默认）/ `"frontend_activity"`（仅用于 `backend_idle` 挑战）/ `"user_dismiss"`（即使 `verifying=True` 也立即解除）。
  - `snapshot_debug()` 增加 `client_activity_age_seconds` 及挑战 `source` 字段。
- `frontend/src/domains/common/user/composables/useUserActivity.ts`（新增） — 监听 `pointerdown`/`click`/`keydown`/`wheel`/`touchstart`/`hashchange`/`popstate` 并以非侵入式 `location.href` 增量比对捕获 `history.replaceState` 地图 URL 更新（不 monkey-patch `replaceState`，避免与 51.la 统计冲突）。
- `frontend/src/domains/common/user/composables/useRealtimeStats.ts` — 同步 `/api/config/public` 的 `presence.idle_challenge_seconds`；ping 携带前端活跃信息；每 5s 检查前端空闲并在达阈值时主动上报 `client_idle: true`（每空闲周期仅一次）；收到 `backend_idle` 且前端窗口内有活动时自动调用 `mode="frontend_activity"` 不弹窗；新增 `dismissPresenceVerification` 立即关闭弹窗并上报 `mode="user_dismiss"`。
- `frontend/src/domains/common/user/components/PresenceVerificationModal.{vue,ts}` — 启用右上角关闭按钮（`:show-close="true"`）与 Esc 关闭（`:close-on-esc="true"`），新增次按钮「我仍在操作（关闭继续）」；Turnstile 提交等待中（`submitting=true`）仍允许随时关闭，并通过 `attemptSeq` 屏蔽迟到响应。
- `frontend/src/locales/{zh-CN,en-US}/account.ts` — 更新 `presenceVerifyDesc` 并新增 `presenceVerifyDismiss`。
- `backend/tests/test_online_presence.py` — 新增 3 项回归（前端活跃免触发与 auto-ack、前端空闲高优触发且支持 `verifying` 中 `user_dismiss`、公开配置含 `presence`）。
- `frontend/tests/auth/presenceActivity.test.ts`（新增） — 3 项前端单测（交互与非侵入 URL 追踪、`backend_idle` 自动确认、`frontend_idle` 主动触发与立即关闭）。
- `Docs/Guide/frontend-structure.md` — 登记 `useUserActivity.ts` 并更新 `useRealtimeStats.ts` 说明。

### Automated Verified

- 后端全量：`PYTHONPATH=. uv run --offline pytest -q` → **535 passed, 24 subtests passed**（7 条既有第三方 warning）。
- 前端类型检查：`npm run typecheck` (`vue-tsc --noEmit`) → **通过（0 错误）**。
- 前端 Lint：`eslint`（本次改动及新增文件，`--max-warnings=0`）→ **通过（0 error / 0 warning）**。
- 前端单测：`npx vitest run tests/auth/presenceActivity.test.ts tests/auth/turnstile.test.ts` → **2 files / 17 passed**。
- 前端全量单测：`npx vitest run` → 136 files / 973 passed；本次改动修复后重跑目标用例通过；另发现 1 项与本任务无关的既有失败 `tests/config/analyticsHashMode.test.ts`（当前工作区 `frontend/public/min-enhanced.js` 为 `hashMode: true`，未触碰该文件）。
- 仓库门禁：
  - `CheckStructureTree.py --quiet` → 文档 918 / 磁盘 918（漏登记 0、幽灵 0）；后端 140/140；TODO 46/46。
  - `CheckDocumentation.py --quiet`、`CheckConfigRegistry.py -q`、`CheckDomainDeps.py frontend/src`（TOTAL 0）、`CheckVueParadigm.py frontend/src`（88 组件）、`CheckUiConventions.py`、`CheckVersionConsistency.py`（V3.7.43）全部通过。

### Needs Real-Device / Manual Verification

1. 真实浏览器中连续平移/缩放 2D/3D 地图 5~10 分钟（触发 URL `replaceState` 更新但不调用业务 API），确认不再弹出「请确认您仍在操作」。
2. 保持页面 5 分钟不做任何点击/按键/滚轮/URL 变化（或临时把 `PRESENCE_IDLE_CHALLENGE_SECONDS` 调小为 60 实测），确认前端主动触发弹窗。
3. 在国内网络 Turnstile 停留在「正在验证，请稍候…」时，点击右上角 `×` 或「我仍在操作（关闭继续）」确认能立即关闭弹窗并保持登录在线。
4. 弹窗出现后 30 秒不做任何操作，确认仍按超时撤销会话并自动跳转登录页。
