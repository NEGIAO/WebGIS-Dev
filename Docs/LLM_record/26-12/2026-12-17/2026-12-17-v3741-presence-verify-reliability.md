# V3.7.41 僵尸验证成功率修复（Turnstile 预加载 + 验证在途不误超时）（过程编号 V3.7.41，并入 V3.7.39）

> **版本归并说明**：按用户指令，暂存区整批改动统一归并为正式版本 **V3.7.39**；本文过程编号 V3.7.41 仅作追溯，正文保留当时版本表述不改写，正式版本号以根 README 为准。归并说明与总览见 [V3.7.39 暂存区审查与版本归并日志](./2026-12-17-v3739-staged-review-and-consolidation.md) 与 [CHANGELOG](../../../Guide/CHANGELOG.md)。

- **日期与时间**：2026-12-17 17:40
- **任务等级**：L2（常规：后端在线挑战状态机 + 前端弹层交互 + 测试/文档）
- **依据**：用户线上截图（剩余 1 秒 + “人机校验暂不可用，请稍后重试”）与反馈“老是失败，成功率不高”。

## 一、问题分析（实施前）

### 核心症状

- 僵尸标签页真人验证弹层经常失败：要么点击后提示“人机校验暂不可用，请稍后重试”，要么倒计时归零后被踢下线。
- 线上日志同时存在 `Turnstile verification unavailable action=send_code error_type=ConnectTimeout mode=enforce`（HF Space 访问 Cloudflare Siteverify 约 8s 超时，`TURNSTILE_FAIL_CLOSED=false` 时 fail-open 放行）。

### 根本原因

1. **Turnstile 脚本/配置在点击时才懒加载**：`TurnstileWidget` 在弹层打开时不预热 `challenges.cloudflare.com/turnstile/v0/api.js` 与 `/api/config/public`；用户点击“点击完成验证”后才开始下载脚本 + 拉配置 + 渲染 widget，而 30 秒倒计时从弹层出现即开始。国内网络下脚本加载慢或偶发失败，窗口被大量消耗，剩余 1 秒时必然失败。
2. **后端验证耗时吃掉了挑战截止时间**：`POST /api/statistics/presence/verify` 先校验截止时间，再 `await verify_turnstile(...)`（当前 HF 出网到 Cloudflare 实测 ConnectTimeout 约 8s），最后 `complete_challenge` 再次按当前时间检查 deadline。即使用户在截止前提交，8s 验证期间也会被 `expire_challenges` 扫描判定超时并回收 token，导致“明明点了还是失败”。
3. **前端倒计时在提交期间继续归零**：`PresenceVerificationModal` 的 500ms tick 在 `submitting=true` 时仍会 `markExpired()`，弹层在等待后端返回期间被关闭/清状态，用户看到“已超时”或错误。
4. **用户点击过晚**：截图中剩余 1 秒，即使脚本已加载也来不及完成挑战；属于操作时机问题，但上述 1–3 使其容错极低。

### 受影响模块

- 后端：`backend/api/realtime_stats.py`（`OnlineUserTracker` 挑战状态机与 `/statistics/presence/verify` 路由）。
- 前端：`frontend/src/domains/common/user/components/TurnstileWidget.ts`（弹层打开预热）、`frontend/src/domains/common/user/components/PresenceVerificationModal.ts`（提交期间冻结倒计时/不误判超时）。
- 测试：`backend/tests/test_online_presence.py`。
- 文档/版本：README、CHANGELOG、架构/方案文档、日志与结构树。

## 二、方案对比与选定

- **方案 A（选定）**：
  1. 弹层挂载即预热 Turnstile 脚本与公开配置（不渲染 widget、不发起挑战，保持“点击后才出现挑战”的交互与合规边界）。
  2. 后端新增挑战“验证中”状态：`begin_challenge_verification` 在用户提交时校验未过期并置 `verifying=true`，期间 `expire_challenges` 跳过该挑战；`complete_challenge` 以提交时刻 `submitted_at` 判定是否按时响应（即使 Siteverify 8s 超时后返回仍算按时）；失败/异常时 `cancel_challenge_verification` 恢复可超时状态。
  3. 前端提交期间冻结倒计时且不触发 `markExpired`；收到成功响应即成功关闭，失败则恢复倒计时/按真实剩余时间处理。
- **方案 B（不选）**：单纯延长 `PRESENCE_CHALLENGE_TIMEOUT_SECONDS` 到 60/90s——违背用户此前 30s 超时要求，且不解决 8s 验证期间被扫描回收的竞态。
- **方案 C（不选）**：把 `TURNSTILE_FAIL_CLOSED` 改 false/去掉后端校验——降低安全性，且不解决前端加载慢的问题。

### 流程关系

```mermaid
sequenceDiagram
    participant B as 后端扫描
    participant F as 前端弹层
    participant CF as Cloudflare
    B->>F: SSE/ping 下发 challenge (30s)
    Note over F: 弹层挂载即预热 api.js + /api/config/public
    F->>F: 用户点击，渲染内嵌 Turnstile
    F->>CF: 用户完成挑战，获得 token
    F->>B: POST /presence/verify (提交时刻 submitted_at)
    B->>B: begin_challenge_verification(submitted_at) 置 verifying=true
    B->>CF: Siteverify（可能 8s 超时，期间扫描跳过 verifying）
    B->>B: complete_challenge(submitted_at) 判定提交时未过期
    B-->>F: 200 ok（即使真实墙钟已过 deadline）
    F->>F: 提交期间倒计时冻结，成功后关闭弹层
```

## 三、实施步骤

1. 后端 `realtime_stats.py` 增加 `begin_challenge_verification` / `cancel_challenge_verification`，`expire_challenges` 跳过 `verifying`，`complete_challenge` 支持 `submitted_at`；路由改为 begin→verify→complete，异常释放 verifying。
2. 前端 `TurnstileWidget.ts` 懒触发模式 `onMounted` 预热 `getConfig()` 与 `loadTurnstileApi()`（失败静默，不阻塞点击重试）。
3. 前端 `PresenceVerificationModal.ts` 提交期间冻结倒计时、不 `markExpired`；失败后按真实剩余时间决定是否过期。
4. 补充后端回归测试；运行全量前后端测试、类型检查、lint 与仓库门禁。
5. 版本升至 V3.7.41，同步 README/CHANGELOG/文档/结构树。

## 四、修改内容

1. **后端挑战状态机（`backend/api/realtime_stats.py`）**
   - `OnlineUserTracker` 新增 `begin_challenge_verification(challenge_id, user_id, client_id, now)`：校验挑战归属与提交时刻是否超过 deadline，通过后置 `verifying=True`。
   - 新增 `cancel_challenge_verification(challenge_id)`：验证失败/异常时释放 `verifying`。
   - `expire_challenges` 跳过 `verifying=True` 的挑战，避免 Siteverify 8s 超时期间被扫描协程判僵尸并回收 token。
   - `complete_challenge` 新增 `submitted_at` 参数：以用户提交时刻而非当前时间判定是否按时响应；仍用当前时间重置 API 活跃/心跳。
   - `POST /api/statistics/presence/verify` 流程改为：归属/过期预检 → `begin_challenge_verification(submitted_at)` → `await verify_turnstile` → `complete_challenge(submitted_at=submitted_at)`；`except BaseException` 释放 `verifying`（含客户端断开 `CancelledError`）。
2. **前端预热（`frontend/src/domains/common/user/components/TurnstileWidget.ts`）**
   - 懒触发模式（僵尸验证弹层）`onMounted` 即调用 `getConfig()` 与 `loadTurnstileApi()` 预热公开配置和官方脚本，失败静默且不渲染 widget/不发起挑战；用户点击后直接渲染，失败时仍可再次点击重试。
3. **前端倒计时/提交保护（`frontend/src/domains/common/user/components/PresenceVerificationModal.ts`）**
   - 500ms tick 在 `submitting=true` 时冻结倒计时且不调用 `markExpired`，避免等待后端 Siteverify 时弹层被关闭。
   - Turnstile 令牌返回后刷新真实时间再校验是否仍剩余；`catch` 中刷新真实时间，仅真实过期时才 `markExpired`，否则保留错误提示供用户重试。
4. **测试（`backend/tests/test_online_presence.py`）**
   - 新增 `test_verify_submitted_before_deadline_succeeds_after_slow_siteverify`：1325 提交（deadline 1331），模拟 Siteverify 将时钟推进到 1335 并调用 `expire_challenges` 返回空，接口仍 200、不回收会话。
   - 新增 `test_verify_after_deadline_is_rejected_without_calling_turnstile`：1332 提交直接 400 且不调用 `verify_turnstile`。
5. **文档与版本**
   - `README.md` 三处升至 V3.7.41；`Docs/Guide/CHANGELOG.md` 顶部新增 V3.7.41 条目。
   - `Docs/Architecture/identity-auth-security.md`、`Docs/TODO/2026-10-31-turnstile-auth-hardening-plan.md`、`Docs/TODO/bugfix-optimization-plan.md`、`Docs/Guide/frontend-structure.md`、`Docs/Guide/project-structure.md` 同步。

## 五、修改原因与影响范围

- **修改原因**：线上实测僵尸验证成功率低；截图显示剩余 1 秒且“人机校验暂不可用”。根因是 Turnstile 脚本/配置点击后才加载、后端 Siteverify 8s 超时期间挑战被扫描回收/二次判过期、前端提交期间倒计时继续归零关闭弹层。
- **影响范围**：后端在线挑战状态机与 `/api/statistics/presence/verify`；前端僵尸验证弹层与 TurnstileWidget 懒触发预热；不改变 30s 挑战默认配置、不改变 `TURNSTILE_FAIL_CLOSED`、不改变发码门禁与登录流程。

## 六、测试方案

### Agent 已执行

- `cd backend && PYTHONPATH=. uv run --offline python -m pytest -q` → **415 passed + 24 subtests passed**（含新增 2 项僵尸验证回归；2 条既有第三方弃用 warning）。
- `cd frontend && npx vue-tsc --noEmit` → 0 errors。
- `cd frontend && npx eslint src tests --max-warnings=0` → 0 warnings / 0 errors。
- `cd frontend && npx vitest run` → **97 files / 749 tests passed**。
- `python Scripts/CheckVersionConsistency.py --verbose` → V3.7.41 三处 + CHANGELOG 一致，版本表 3 行。
- `python Scripts/CheckStructureTree.py` → 909/909；`CheckDocumentation.py`、`CheckConfigRegistry.py`、`CheckDomainDeps.py`、`CheckVueParadigm.py`、`CheckUiConventions.py` 全部通过。
- 红线扫描 §11.2：仅命中 `maxRayDistance` 已知假阳性；生产基线 `BASELINE-CLEAN`。

### 待用户实机验证

1. 提交并推送触发 HF 重新部署，确认 `/api/config/public` 版本为 `V3.7.41`。
2. 登录后保持 `#/home` 前台，等约 5 分钟弹层出现后**尽早点击**“点击完成验证”；验证期间倒计时应冻结、按钮显示“正在验证…”，即使后端 Siteverify 约 8s 超时后返回也应成功关闭弹层并保持在线（日志不应出现该 client 的僵尸判定/401）。
3. 另测：弹层出现后 30 秒内完全不点击，仍应正常超时判定僵尸并 401 登出（保持原 30s 语义）。
4. 检查 Network：弹层打开时 `challenges.cloudflare.com/turnstile/v0/api.js` 与 `/api/config/public` 是否已提前请求；点击后 `/api/statistics/presence/verify` 是否返回 200。

## 七、变更文件清单

- `backend/api/realtime_stats.py` — 挑战 verifying 状态、提交时刻判定、路由 begin/verify/complete 与异常释放。
- `backend/tests/test_online_presence.py` — 新增 2 项慢 Siteverify/超时提交回归。
- `frontend/src/domains/common/user/components/TurnstileWidget.ts` — 懒触发模式挂载预热配置与 Turnstile 脚本。
- `frontend/src/domains/common/user/components/PresenceVerificationModal.ts` — 提交期间冻结倒计时、不误过期，返回后按真实时间判定。
- `README.md`、`Docs/Guide/CHANGELOG.md` — V3.7.41 版本与变更记录。
- `Docs/Architecture/identity-auth-security.md`、`Docs/TODO/2026-10-31-turnstile-auth-hardening-plan.md`、`Docs/TODO/bugfix-optimization-plan.md`、`Docs/Guide/frontend-structure.md`、`Docs/Guide/project-structure.md` — 架构/方案/待办/结构树同步。
- `Docs/LLM_record/26-12/2026-12-17/2026-12-17-v3741-presence-verify-reliability.md` — 本日志。

## 八、性能指标

未实测；新增逻辑仅一次布尔状态写入与一次时间戳比较，无额外网络/数据库开销。前端弹层预热将 Turnstile 脚本与配置请求提前到弹层打开时，不增加用户点击后的阻塞。

## 九、遗留与风险

- **HF 出网到 Cloudflare Siteverify 仍 `ConnectTimeout`（约 8s）**：本轮保证按时提交不会因 8s 校验耗时被误判超时，但用户点击后仍需等待约 8s（`TURNSTILE_FAIL_CLOSED=false` fail-open 返回）。根治需排查 HF Space 出网链路；在链路未解决前不建议直接开启 `TURNSTILE_FAIL_CLOSED=true`（会导致发码/僵尸验证 503）。
- **用户操作时机**：30 秒倒计时内需尽早点击；剩余 1 秒才点击时脚本/挑战仍可能来不及完成，属于操作时机而非本次代码缺陷。
- **真实 Cloudflare 挑战与真机触屏**：自动化测试注入 widget 边界，未在真实浏览器完成挑战；需用户实机验收。
- **验证中挑战永不回收的极端风险**：`verify_turnstile` 自身有超时上限（默认 8s，最大 30s），`except BaseException` 释放 `verifying`；若进程异常退出则内存挑战随进程消失，无持久化残留。

