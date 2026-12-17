# 2026-12-17 V3.7.39 暂存区 Code Review、缺陷修复与版本统一

## 日期与时间

2026-12-17 16:30（UTC+8）

## 任务等级

L2 常规（暂存区 Code Review + 缺陷修复 + 文档/版本归并；不执行任何 Git 写操作，不暂存、不提交）

## 问题分析（核心症状 → 根本原因 → 受影响模块）

用户要求按 `Docs/Force_command.md` 对暂存区代码做 Code Review、修复潜在 Bug、同步文档与文件树，并将暂存区多次不规范的提交信息统一整合为 **V3.7.39**。审查范围：`git diff --cached`（125 文件，+2713/−1828，含原 V3.7.39 历史遗留清理与过程编号 V3.7.40 Turnstile/在线僵尸检测两批改动）。

| # | 症状 / 风险 | 根本原因 | 受影响模块 |
|---|---|---|---|
| 1 | 僵尸检测挑战发出后，若同一标签页在 30s 倒计时内产生业务 API 请求，后端仍会在超时后判僵尸并回收会话 token，误踢真实用户 | `_record_api_activity_locked` 只解除僵尸抑制、不取消 `_client_challenges` / `_challenges` 中待验证挑战；前端也没有在 ping 缺省挑战时关闭弹层 | `backend/api/realtime_stats.py`、`frontend/src/domains/common/user/composables/useRealtimeStats.ts` |
| 2 | 首页可见空闲标签页永远无法进入 5 分钟空闲判定 | `PersistentAnnouncementBar` 每 20s 轮询 `/api/announcement/current`，该端点使用 `require_api_access_or_guest_noconsume`（`touch_presence=True`），持续刷新 `_api_activity.last_api` | `backend/api/statistics.py`、`frontend/src/domains/common/shell/PersistentAnnouncementBar.ts` |
| 3 | 用户发起下载后离开页面，标签页仍持续被计在线 | 下载面板每 500ms 轮询 `GET /api/download/tasks/{task_id}`，该端点使用 `require_login`（`touch_presence=True`），持续刷新活跃时间 | `backend/domains/tiles/download/download.py`、`backend/api/auth/dependencies.py` |
| 4 | 前端在途 ping 响应可能误关刚弹出的验证弹窗；`expires_in=0` 会被兜底为 30s | 挑战创建前发出的 ping 若在 SSE `presence_verify` 之后到达且响应无 `verification`，旧逻辑直接清理状态；`Number(0) \|\| 30` 把 0 当缺省 | `frontend/src/domains/common/user/composables/useRealtimeStats.ts` |
| 5 | 暂存区版本记录碎片化：README 三处为 V3.7.40，CHANGELOG 并存 V3.7.40 / V3.7.39 两条，代码注释与 TODO 仍标 V3.7.40 | 两批改动分别按独立任务递增版本号，用户现要求整合为统一版本 V3.7.39 | `README.md`、`Docs/Guide/CHANGELOG.md`、`Docs/Architecture/identity-auth-security.md`、`Docs/TODO/*`、日志与代码注释 |

## 候选方案对比 → 选定方案

1. **挑战取消**：a) 保持超时判定，仅依赖验证弹窗阻断 UI；b) 业务 API 活动到达时由 `_record_api_activity_locked` 取消该标签页待验证挑战，并让前端在「ping 发起时间晚于本地收到挑战时间」且响应无 `verification` 时关闭弹窗（选定）。选定方案同时覆盖 SSE/无 SSE 两种下发路径与在途响应竞态，避免误踢与弹窗残留。
2. **自动轮询去标活**：a) 前端停止公告/下载轮询（影响功能）；b) 后端将只读自动轮询端点改为不写在线 tracker（选定）：`/api/announcement/current` 改用 `require_api_access_or_guest_readonly`；新增 `require_login_readonly`（`touch_presence=False`、`update_last_seen=True`）供 `GET /api/download/tasks/{task_id}` 使用；用户主动操作端点（dismiss/cancel/create/estimate）保持原依赖。
3. **版本统一**：按用户明确指令以 **V3.7.39** 为唯一正式版本：README 三处统一 V3.7.39、版本表合并为 V3.7.39 / V3.7.38 / V3.7.37 三行；CHANGELOG 将原 V3.7.40 与 V3.7.39 两条合并为单一 V3.7.39 条目并加「版本归并说明」；过程日志保留原文件名并标注归并说明；当前任务新增本审查日志。
4. **未修改项（避免越权）**：用户暂存的 `.github/workflows/pre-check.yml` 删除 CI 单元测试/前端测试步骤、`frontend/package.json` Vite 升级、`.github/traffic.json` 流量统计更新属用户既定改动，仅审查记录不擅改；其余未在本次 diff 范围的问题登记 TODO。

## 影响范围

- 在线统计：`OnlineUserTracker` 活跃记录/挑战取消、只读依赖新增与 3 个自动轮询端点（公告/下载状态；`/auth/me` 与 `/statistics/center` 已在暂存区改只读）。
- 鉴权依赖：`backend/api/auth/dependencies.py` 新增 `require_login_readonly` 并从 `backend/api/auth/__init__.py` 导出。
- 前端实时统计：`useRealtimeStats` 挑战状态增加 `receivedAt` 并在 ping 缺省挑战时安全清理；`expires_in` 下限钳制。
- 文档/版本：README、CHANGELOG、架构文档、TODO 台账/索引、结构树与过程日志版本口径统一为 V3.7.39。

## Mermaid（≥3 文件协同）

```mermaid
flowchart LR
  subgraph 僵尸检测修复
    API[业务 API 请求] --> D[require_login / require_api_access]
    D --> T[OnlineUserTracker.mark_authenticated_activity]
    T --> C[_record_api_activity_locked<br/>取消 pending challenge]
    C --> P[presence/ping 响应无 verification]
    P --> FE[useRealtimeStats 清理挑战状态]
    FE --> M[PresenceVerificationModal 关闭]
  end
  subgraph 自动轮询只读
    A[PersistentAnnouncementBar 20s] --> RO1[/announcement/current<br/>require_api_access_or_guest_readonly/]
    DL[DownloadStore 500ms] --> RO2[/download/tasks/{id}<br/>require_login_readonly/]
    RO1 --> NT[不写在线 tracker / 不刷新 last_api]
    RO2 --> NT
  end
  subgraph 版本统一
    R[README 三处 V3.7.39] --> CL[CHANGELOG 单一 V3.7.39 条目]
    CL --> LOG[过程日志 + 本审查日志]
    LOG --> TREE[project-structure / frontend-structure]
  end
```

## 修改内容

### 1. 暂存区 Code Review 缺陷修复

- `backend/api/realtime_stats.py`：`_record_api_activity_locked` 在记录 `last_api`、解除僵尸抑制后，清理 `_client_challenges[(user_id, client_id)]` 对应的 `_challenges` 记录；挑战进行中产生业务 API 活动即视为真人操作，不再被旧挑战超时判僵尸。
- `frontend/src/domains/common/user/composables/useRealtimeStats.ts`：
  - 挑战状态增加 `receivedAt`；`expires_in` 解析改为 `Number.isFinite` 判定并下限钳制 1s（`0` 不再被误当缺省 30s）。
  - `_sendPresencePingOnce` 记录 `pingStartedAt`，仅当 `presenceVerification.receivedAt <= pingStartedAt` 且响应无 `verification` 时清理挑战状态，避免挑战创建前发出的在途 ping 迟到误关弹窗。
  - 注释版本号更新为 V3.7.39。
- `backend/api/statistics.py`：`GET /api/announcement/current` 改用 `require_api_access_or_guest_readonly`（20s 自动轮询不刷新活跃时间）。
- `backend/api/auth/dependencies.py` / `backend/api/auth/__init__.py`：新增并导出 `require_login_readonly`（`touch_presence=False`、`update_last_seen=True`）。
- `backend/domains/tiles/download/download.py`：`GET /api/download/tasks/{task_id}` 改用 `require_login_readonly`（500ms 进度轮询不刷新活跃时间）。
- `frontend/src/domains/common/user/components/PresenceVerificationModal.ts`：注释版本号更新为 V3.7.39。
- 测试补充：
  - `backend/tests/test_online_presence.py`：新增 `test_business_api_activity_cancels_pending_challenge`（挑战进行中业务 API 活动取消挑战、超时不回收、不进入僵尸集合），`PresenceZombieChallengeTests` 共 8 项。
  - `backend/tests/test_realtime_stats.py`：新增 `test_login_readonly_dependency_does_not_mark_presence`（对照 `require_login` 仍标活）。
  - 同步更新 `test_online_presence.py` 内版本注释。

### 2. 版本统一为 V3.7.39

- `README.md`：项目简介 `V3.7.40` → `V3.7.39`；版本演进表合并原 V3.7.40/V3.7.39 为单一 **V3.7.39** 行并恢复 **V3.7.37** 行（保持 V3.7.39 / V3.7.38 / V3.7.37 三行）；页脚更新 V3.7.39。
- `Docs/Guide/CHANGELOG.md`：删除 V3.7.40 独立条目，与 V3.7.39 合并为单一 `### V3.7.39 (2026-12-17) — 历史遗留清理 + Turnstile 注册修复 + 在线僵尸用户检测（L2；本批暂存区整合为唯一版本）`，含版本归并说明、三份日志链接与本轮 Code Review 修复内容。
- `Docs/Architecture/identity-auth-security.md`、`Docs/TODO/2026-10-31-turnstile-auth-hardening-plan.md`、`Docs/TODO/README.md`、`Docs/TODO/bugfix-optimization-plan.md`：本批改动版本标注 V3.7.40 → V3.7.39，并在 TODO 滚动规划补充本轮审查修复条目。
- `Docs/LLM_record/26-12/2026-12-17/2026-12-17-turnstile-registration-and-zombie-presence.md`：增加版本归并说明，正文过程编号统一 V3.7.39，测试计数同步为后端 413（原 404 + 新增 9）。
- `Docs/Guide/project-structure.md`：登记本审查日志文件；`Docs/Guide/frontend-structure.md` 已在本批暂存改动中登记 `PresenceVerificationModal.{vue,ts}`、TurnstileWidget/useRealtimeStats 注释与已删文件移除，本轮核对无需新增文件条目。

### 3. 审查未改动但已确认的暂存项

- `.github/workflows/pre-check.yml`：删除 `Scripts/tests` 单测、前端 `eslint tests` 与 `npm run test` 步骤（注释说明改为本地推送前执行、让 bot PR 通过检查）；属用户暂存决策，本轮未改动，建议后续在 CI 恢复至少 `vitest run` 或明确依赖本地门禁。
- `frontend/package.json` / `package-lock.json`：Vite `^8.3.5` → `^8.4.4` 及锁文件联动，构建/测试已验证可用。
- `.github/traffic.json`：流量统计例行更新，无需代码改动。
- 死代码删除、工具函数收敛、i18n、配置键注销等其余暂存改动已逐项核对引用（`rg` 零残留），行为不变。

## 修改原因

- 暂存区在线僵尸检测存在 3 类会破坏真实判定/误踢用户的缺陷：待验证挑战不随业务活动取消、公告 20s 与下载 500ms 自动轮询持续刷新活跃时间、前端在途 ping 竞态与 `expires_in=0` 兜底。均在提交前修复并补回归测试，避免上线后「真实用户被回收 token」或「僵尸永不触发」。
- 暂存区由多批任务累积，版本号分散为 V3.7.40/V3.7.39 且与 HEAD（V3.7.38）无法形成单一发布版本；按用户指令统一为 V3.7.39，并同步 README/CHANGELOG/文档/日志，保证版本 SSOT 与构建注入 `__APP_VERSION__` 一致。

## 性能指标

未实测（本轮仅新增一次字典查找与删除；只读依赖不改变 DB 查询次数）。

## 测试方案

### Agent 已执行

- 后端全量：`cd backend && uv run --offline pytest -q` → **413 passed, 24 subtests passed**（原 411 + 2 项新增回归）。
- 前端全量：`cd frontend && npx vitest run` → **97 files / 744 tests passed**。
- 类型检查：`cd frontend && npx vue-tsc --noEmit` → 0 错误。
- Lint：本轮修改前端文件 `npx eslint ...` → 0 error / 0 warning。
- 门禁：`CheckStructureTree.py`、`CheckDocumentation.py`、`CheckConfigRegistry.py`、`CheckVersionConsistency.py`、`CheckDomainDeps.py`、`CheckVueParadigm.py`、`CheckUiConventions.py` 全部通过（结果见交接块）。
- 平台红线 §11.2 扫描：仅命中云 `maxRayDistance` 已知假阳性；`deploy/.env` 生产基线 `BASELINE-CLEAN`。

### 待用户实机验证

1. 配置真实 `TURNSTILE_SITE_KEY`（`deploy/.env`）与 `TURNSTILE_SECRET_KEY`（HF Secrets）后，先 `TURNSTILE_MODE=log` 观察再切 `enforce`。
2. 注册页实时校验与发码居中 Turnstile 模态；注册提交不再二次弹出 Turnstile；登录 Turnstile 保留。
3. 登录后停留在 Home 页 5 分钟不操作（不点击地图/工具/API），确认弹出真人验证倒计时；点击完成验证后关闭并保持在线；等待 30s 不点击确认踢回 `/register`。
4. 挑战弹窗出现后通过正常业务操作触发 API（若界面可操作）确认挑战被取消且不会被回收 token。
5. 打开下载面板发起长耗时下载后挂机 >5 分钟，确认不会因 500ms 状态轮询被持续计在线（仍按 5 分钟空闲规则弹验证）。
6. 多标签同账号：一个标签页空闲不响应、另一个持续操作，确认仅空闲标签页被撤销在线且共享 token 不被回收。

## 变更文件清单

本轮审查改动（相对暂存区为工作区未暂存改动）：

- `backend/api/realtime_stats.py`：业务 API 活动取消待验证挑战。
- `backend/api/statistics.py`：`/announcement/current` 改只读依赖。
- `backend/api/auth/dependencies.py`、`backend/api/auth/__init__.py`：新增并导出 `require_login_readonly`。
- `backend/domains/tiles/download/download.py`：下载任务状态查询改只读登录依赖。
- `backend/tests/test_online_presence.py`：新增挑战取消回归、版本注释更新。
- `backend/tests/test_realtime_stats.py`：新增只读登录依赖回归。
- `frontend/src/domains/common/user/composables/useRealtimeStats.ts`：`receivedAt` 竞态保护、`expires_in` 钳制、ping 缺省挑战清理、版本注释。
- `frontend/src/domains/common/user/components/PresenceVerificationModal.ts`：版本注释。
- `README.md`、`Docs/Guide/CHANGELOG.md`：版本统一 V3.7.39（README 三处 + CHANGELOG 合并条目）。
- `Docs/Architecture/identity-auth-security.md`、`Docs/TODO/2026-10-31-turnstile-auth-hardening-plan.md`、`Docs/TODO/README.md`、`Docs/TODO/bugfix-optimization-plan.md`：版本口径与审查修复登记。
- `Docs/LLM_record/26-12/2026-12-17/2026-12-17-turnstile-registration-and-zombie-presence.md`：版本归并说明与测试计数更新。
- `Docs/Guide/project-structure.md`：登记本审查日志。
- `Docs/LLM_record/26-12/2026-12-17/2026-12-17-v3739-staged-review-and-consolidation.md`（新增）：本日志。

## 遗留与风险

- 真实 Turnstile 站点 key/secret 仍未配置（`deploy/.env` 保持 `TURNSTILE_MODE=off`），真实挑战联调待用户完成。
- 自动轮询只读化覆盖公告、下载状态、`/auth/me`、用户中心、统计实时；若后续新增自动轮询端点仍须使用 readonly 依赖，否则会再次刷新僵尸检测活跃时间。
- 用户暂存的 CI workflow 移除了单元测试步骤，属既定决策未改；建议后续评估是否恢复。
- `PresenceVerificationModal` 的视觉/触屏与 30s 倒计时实机体验待用户验证。
- 未执行任何 Git 写操作；暂存区保持用户原状态，本轮改动仅落工作区。

## 🔁 交接块

- **本次版本**：V3.7.39（2026-12-17）
- **任务等级**：L2
- **一句话结论**：完成暂存区 125 文件 Code Review，修复僵尸检测挑战取消/自动轮询标活/前端竞态 3 类缺陷并补齐回归，暂存区版本记录统一归并为 V3.7.39。
- **改动文件**：`backend/api/realtime_stats.py`、`backend/api/statistics.py`、`backend/api/auth/dependencies.py`、`backend/api/auth/__init__.py`、`backend/domains/tiles/download/download.py`、`backend/tests/test_online_presence.py`、`backend/tests/test_realtime_stats.py`、`frontend/src/domains/common/user/composables/useRealtimeStats.ts`、`frontend/src/domains/common/user/components/PresenceVerificationModal.ts`、`README.md`、`Docs/Guide/CHANGELOG.md`、`Docs/Guide/project-structure.md`、`Docs/Architecture/identity-auth-security.md`、`Docs/TODO/2026-10-31-turnstile-auth-hardening-plan.md`、`Docs/TODO/README.md`、`Docs/TODO/bugfix-optimization-plan.md`、`Docs/LLM_record/26-12/2026-12-17/2026-12-17-turnstile-registration-and-zombie-presence.md`、`Docs/LLM_record/26-12/2026-12-17/2026-12-17-v3739-staged-review-and-consolidation.md`。
- **日志路径**：Docs/LLM_record/26-12/2026-12-17/2026-12-17-v3739-staged-review-and-consolidation.md
- **门禁结果**：CheckStructureTree ✅ / CheckConfigRegistry ✅ / CheckDocumentation ✅ / CheckVersionConsistency ✅（V3.7.39 三处 + CHANGELOG 一致）/ CheckDomainDeps ✅ / CheckVueParadigm ✅ / CheckUiConventions ✅ / 后端 pytest 413 passed / 前端 vitest 744 passed / vue-tsc ✅ / eslint ✅ / 红线扫描 ✅
- **待用户操作**：检查工作区未暂存改动（本轮修复未执行 `git add`），确认后自行暂存并提交；配置真实 Turnstile key/secret 后按「待用户实机验证」回归。
- **遗留与风险**：真实 Turnstile 未联调；CI workflow 移除单测步骤未改；其余见上文。
- **下一步建议**：提交后优先实机验证僵尸验证弹窗与 30s 超时链路；后续新增自动轮询端点统一使用 `require_*_readonly` 依赖。

**Commit message**：

```
V3.7.39

summary:
整合历史遗留清理与 Turnstile/在线僵尸检测为统一版本，并修复暂存区审查发现的在线判定缺陷

1、- 历史遗留清理：云画质测试断言对齐用户优化值 0.2、贴地死导出与工具函数收敛、底图目录 i18n、前后端死代码与重复实现清理、死配置键注销（catalog 174→172）及文档/链接/TODO 台账治理
2、- Turnstile 注册修复：Widget 改居中模态层、注册仅发码校验 send_code（移除 register 二次挑战）、注册/重置密码实时校验与发码门禁、补齐 TURNSTILE_* 键位
3、- 在线僵尸检测：5 分钟无业务 API 活动触发 30 秒 Turnstile 真人验证、超时回收会话 token（多标签安全）、失效 token 返回 401 SESSION_EXPIRED、自动轮询端点改为只读不标活
4、- 暂存区 Code Review 修复：业务 API 活动取消待验证挑战并同步关闭前端弹层（含在途 ping 竞态与 expires_in 下限）、公告/下载状态轮询新增只读依赖
5、- 文档与测试同步：README/CHANGELOG/架构/TODO/结构树统一 V3.7.39，后端 413、前端 744 全量通过
```
