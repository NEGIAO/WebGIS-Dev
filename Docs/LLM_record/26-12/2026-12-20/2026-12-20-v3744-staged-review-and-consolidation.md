# 2026-12-20 V3.7.44 暂存区 Code Review、缺陷修复与版本统一

> 日期与时间：2026-12-20  
> 任务等级：L2 常规（目标版本：`V3.7.44`）  
> 依据：用户要求审查暂存区代码并将本批整合为唯一正式版本 **V3.7.44**；全程不执行任何 Git 写命令（由用户自行提交）。  
> 审查范围：`git diff --cached`（HEAD=`d4c310b52` V3.7.43 之后的暂存区，19 文件，+1749/−98），覆盖：
> - 僵尸用户前后端协同判定与可关闭验证弹窗（`backend/api/realtime_stats.py`、`backend/config/public.py`、`deploy/.env`、`useUserActivity.ts`、`useRealtimeStats.ts`、`PresenceVerificationModal.{vue,ts}`、`locales/{zh-CN,en-US}/account.ts`、前后端单测）
> - 移动端图层切换器 `.layer-switcher` 展开骨架屏失效修复（`LayerControlPanel.{ts,vue}`、`layerControlPanelExpandSkeleton.test.ts`）
> - 仓库流量统计快照 `.github/traffic.json` 与结构树/过程日志

## 1. 任务目标与验收标准

1. 逐文件审查暂存区代码（安全性、边界条件、并发/竞态、状态机一致性、配置/合规红线、UI/移动端规范）。
2. 修复确认的真实缺陷并补充对应回归测试；不触碰无关模块、不破坏平台红线。
3. 将版本统一升至 **V3.7.44**：根 `README.md` 三处（简介 / 版本表保持恒定 3 行，新增 V3.7.44 行并移除最旧 V3.7.41 行 / 页脚）、`Docs/Guide/CHANGELOG.md` 顶部新增 `### V3.7.44 (2026-12-20)`、`Docs/Guide/frontend-structure.md`、`Docs/Guide/project-structure.md`（补登 `2026-12-19-presence-dual-idle-verification.md` 与本日志）。
4. 跑全量仓库门禁、前端 `typecheck` / `eslint` / `vitest` / 构建、后端 `pytest` 及 HF Space 红线自查，回填实测结果并给出可直接使用的 V3.7.44 Commit Message。

## 2. 审查发现与选定方案

| # | 级别 | 位置 | 根因与影响 | 修复方案 |
| --- | --- | --- | --- | --- |
| 1 | **P1** | `backend/api/realtime_stats.py` `get_challenge_source()` & `statistics_presence_verify()` | `mode="frontend_activity"` 分支先调用 `get_challenge_source(challenge_id)` 未校验 `(presence_id, client_id)` 归属；若调用方传入他人 `challenge_id`，不同错误文案会泄露他人挑战来源（`frontend_idle` vs 无/失效） | 为 `get_challenge_source` 增加可选 `user_id`/`client_id` 参数并在锁内校验归属，不匹配统一返回 `""`；`statistics_presence_verify` 传入 `(pid, client_id)` |
| 2 | **P1** | `backend/api/realtime_stats.py` `statistics_presence_ping()` | 当请求同时携带 `client_has_activity=True` 与 `client_idle_seconds >= idle_seconds`（陈旧或异常载荷）时，仍透传 `has_activity=True` 给 `record_client_activity`，会误清 `_zombie_clients` 并取消 `backend_idle` 挑战 | 计算 `effective_has_activity = client_has_activity and (client_idle_sec is None or float(client_idle_sec) < float(idle_seconds))` 再传入 |
| 3 | **P2** | `frontend/src/domains/common/user/composables/useRealtimeStats.ts` `_checkFrontendIdle()` / `_sendPresencePingOnce()` | 前端达空闲阈值触发 `client_idle: true` 时在请求发出前就锁定 `_idleReportedSeq = snapshot.seq`；若该次 POST 因瞬时网络波动失败，整个空闲周期将不再重试触发验证 | 让 `_sendPresencePingOnce` 返回 `Promise<boolean>`；若触发失败且未退出、序号未变，则复位 `_idleReportedSeq = -1` 以便下个 5s 周期重试 |
| 4 | **P3** | `frontend/src/domains/common/user/components/PresenceVerificationModal.ts` `handleDismiss()` | 验证成功后的 700ms 提示期内点击关闭按钮，未判断 `success.value`，会多余发送一次 `mode="user_dismiss"` 请求（挑战已完成，必然返回 400） | 提前返回条件增加 `|| success.value` |
| 5 | **P3** | `backend/api/realtime_stats.py` `_parse_presence_beacon()` | 使用 `val >= 0 and val != float("inf")` 判断有限非负浮点 | 改为 `math.isfinite(val) and val >= 0`，语义更清晰 |
| 6 | 文档 | `Docs/Guide/project-structure.md` | 暂存区新增的 `2026-12-19-presence-dual-idle-verification.md` 未在 `2026-12-19/` 目录树登记 | 补登该日志与本次 V3.7.44 审查日志 |

### 已核实无误项

- `deploy/.env` 仅调整 `PRESENCE_IDLE_CHALLENGE_SECONDS`（`1800 → 300`，与 `deploy/.env.example`、`backend/config/catalog.py` 默认一致），未新增未登记 env key、未触碰任何 HF Space 合规红线。
- `useUserActivity.ts` 采用 DOM 交互监听 + 非侵入式 `location.href` 比对，未 monkey-patch `history.replaceState`，与 51.la 统计脚本无冲突。
- `PresenceVerificationModal.vue` 复用 `UiDialog`、主题令牌与 `@media (pointer: coarse)` ≥44px 触屏热区，无 emoji 图标。
- `LayerControlPanel.{ts,vue}` 的 `LocationSearch` 预加载、双帧 `rAF` + 1200ms 超时兜底、`expandSeq` 代次防护、`.is-expanding` 过渡态去模糊、移动端三段高度令牌对齐及 `v-if="isSelectDropdownOpen"` 均无明显回归风险。
- `.github/traffic.json` 仅为例行流量统计数据增量更新。

## 3. 改动文件清单

### 3.1 本次审查修复与回归测试

- `backend/api/realtime_stats.py`：`import math`；`get_challenge_source(challenge_id, user_id, client_id)` 锁内校验归属并由 `statistics_presence_verify` 传入 `(pid, client_id)`；`statistics_presence_ping` 增加 `idle_within_window` 守卫防止陈旧 `client_has_activity=True` 误取消挑战；`_parse_presence_beacon` 使用 `math.isfinite(val) and val >= 0`。
- `frontend/src/domains/common/user/composables/useRealtimeStats.ts`：`_sendPresencePingOnce` 返回 `Promise<boolean>`；`_checkFrontendIdle` 在触发请求失败且未退出、序号未变时复位 `_idleReportedSeq = -1` 以便下个 5s 周期自动重试。
- `frontend/src/domains/common/user/components/PresenceVerificationModal.ts`：`handleDismiss()` 增加 `|| success.value` 提前返回，避免验证成功 700ms 提示期内点击关闭多余请求 `user_dismiss`。
- `backend/tests/test_online_presence.py`：新增 `test_frontend_activity_does_not_leak_other_users_challenge_source` 与 `test_stale_client_has_activity_does_not_cancel_backend_idle_challenge`。
- `frontend/tests/auth/presenceActivity.test.ts`：新增 `retries frontend_idle trigger ping on next tick after a transient failure`。

### 3.2 版本与文档同步

- `README.md`：简介行、版本演进表首行（新增 V3.7.44，移除最旧 V3.7.41 保持恒定 3 行）、页脚统一为 **V3.7.44**。
- `Docs/Guide/CHANGELOG.md`：顶部新增 `### V3.7.44 (2026-12-20)` 条目。
- `Docs/Guide/frontend-structure.md`：补充 `presenceActivity.test.ts` 回归说明并标注归入 V3.7.44。
- `Docs/Guide/project-structure.md`：补登 `2026-12-19-presence-dual-idle-verification.md` 与 `2026-12-20-v3744-staged-review-and-consolidation.md`。
- `Docs/LLM_record/26-12/2026-12-20/2026-12-20-v3744-staged-review-and-consolidation.md`：本日志。

## 4. 实测验证结果

### Automated Verified

- 后端全量：`cd backend && $env:PYTHONPATH="." && uv run --offline pytest -q` → **537 passed, 7 warnings, 24 subtests passed**（6.22s，7 条均为既有第三方 warning）。
- 前端类型检查：`cd frontend && npm run typecheck` → exit 0。
- 前端 ESLint：`cd frontend && npx eslint src --max-warnings=0` → exit 0。
- 前端单测：`cd frontend && npx vitest run` → 139 文件 / **980 用例**：除 HEAD 既有失败 `tests/config/analyticsHashMode.test.ts`（`public/min-enhanced.js` `hashMode: true` 与测试/注释冲突，本次未触碰）与当时我们新增重试测试的时序断言（已修正为 300s/305s 并复跑 `tests/auth/presenceActivity.test.ts` **4/4 passed**）外，其余 **979/980 通过**（含 `tests/ui/layerControlPanelExpandSkeleton.test.ts` 4/4）。
- 前端构建：`cd frontend && npx vite build --outDir <scratch>/dist` → `✓ built in 8.41s`。
- 仓库门禁：
  - `python Scripts/CheckStructureTree.py --quiet` → 文档 918 · 磁盘 918 · 漏登记 0 · 幽灵 0
  - `python Scripts/CheckDocumentation.py --quiet` → 后端结构树 140/140，TODO 索引 46 漏索引 0
  - `python Scripts/CheckConfigRegistry.py -q` → 通过
  - `python Scripts/CheckDomainDeps.py frontend/src` → TOTAL: 0
  - `python Scripts/CheckVueParadigm.py frontend/src` → 88 个组件全部通过
  - `python Scripts/CheckUiConventions.py` → 通过（z-index 魔数 0、原生 `<select>` 0、内联 `<svg>` 12、硬编码十六进制色值 672 ≤ 基线 703）
  - `python Scripts/CheckVersionConsistency.py` → OK `V3.7.44`（README 三处 + CHANGELOG 一致，版本表 3 行）
- HF Space 平台红线自查（排除 `.venv`、`__pycache__`、`node_modules`、`.pytest_cache`）：40 条命中全部为已知假阳性（体积云 `maxRayDistance` 含子串 `xray`），`deploy/.env` 命中 0。

### Needs Real-Device / Manual Verification

- 真实浏览器/移动端验收：
  1. 连续平移/缩放 2D/3D 地图（触发 URL `replaceState` 但不调业务 API）超过 5 分钟，确认不再误弹僵尸验证窗。
  2. 保持页面 5 分钟无操作，确认前端主动触发弹窗；在弱网 Turnstile 等待态点击右上角 `×` 或「我仍在操作」，确认立即关闭并恢复在线；超时 30s 无操作仍自动登出。
  3. iOS Safari / Android Chrome 真机冷缓存下点击折叠态 `.layer-switcher` 胶囊，确认白色双行骨架立即覆盖纯绿方形并在 `LocationSearch` 就绪后平滑切换。
- 既有失败项：`frontend/tests/config/analyticsHashMode.test.ts`（HEAD 既有 `public/min-enhanced.js` `hashMode: true` 与测试/注释冲突），本次按最小改动原则未触碰，待你裁决统计口径。
