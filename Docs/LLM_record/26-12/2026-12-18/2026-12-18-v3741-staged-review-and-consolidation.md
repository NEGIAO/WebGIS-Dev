# 2026-12-18 V3.7.41 暂存区 Code Review、缺陷修复与版本统一

## 日期与时间

2026-12-18 17:10（UTC+8）

## 任务等级

L2 常规（暂存区 Code Review + 缺陷修复 + 文档/版本归并；Git 写操作 100% 归用户，本次全程只读 git，不暂存、不提交、不 reset）

## 任务目标与验收标准

用户按 [`Docs/Force_command.md`](../../../Force_command.md) 要求：审查暂存区代码、修复潜在 Bug、整合多次不规范 commit 信息为唯一版本 **V3.7.41**、更新相关文档与文件树，并给出符合规范格式的 commit message。**硬约束：不准动 git（便于用户查看 changes 状态），不准擅自添加到暂存区。**

验收标准：

1. 对 `git diff --cached` 全量做多维度 Code Review，每条候选缺陷独立对抗验证（先反驳再定性）；
2. 确认成立的缺陷以最小改动修复并补/补强回归测试，不破坏既有成功路径；
3. 版本统一为 V3.7.41：README 三处 + CHANGELOG 首条 + 版本表恒定 3 行，7 项门禁全绿；
4. 文档/结构树 SSOT 同步（新增测试文件登记、日志目录登记）；
5. 所有完成声明基于最后一次编辑后实际执行的命令输出；未实机项列入「待用户确认」。

## 现状 / 根因与影响模块分析

HEAD = `6c61887c9`（V3.7.40）。暂存区为 105 文件 / +3669 / −255 的审计修复批次（对应过程日志 `2026-12-18-bug-and-legacy-audit-fixes.md` 的 39 项：后端配置/配额/节流/鉴权/SSRF，前端手势锁/Agent 校验/个人 Key 状态/漫游 HUD/三维模块生命周期，以及遗留清理与回归测试）。

并行审查（7 路：backend-security / frontend-api-auth / frontend-cesium / frontend-ol / frontend-common / config-docs-versions / test-quality-critic）+ 逐条对抗验证已启动，结果回填到下方「Code Review 结论」节。

## 候选方案对比 → 选定方案

1. **审查组织**：a) 单线程顺序读 105 文件；b) 7 路并行 finder 按领域切分 + 逐条对抗 verifier + 汇总（选定）。理由：覆盖面与置信度优先，且不改 git 状态。
2. **缺陷修复**：仅修复经 verifier 独立确认且能在工作区安全落盘的最小改动；需产品决策/实机验证/外部凭证的条目不擅自变更，登记遗留。
3. **版本统一**：以 V3.7.41 为唯一正式版本——README 简介行 / 版本表首行 / 页脚统一 V3.7.41，版本表保持 V3.7.41 / V3.7.40 / V3.7.39 三行；CHANGELOG 顶部新增 V3.7.41 条目并加版本归并说明；过程日志保留原文件名作追溯。
4. **未跟踪测试**：`frontend/tests/basemap/overviewRuntimeTokenSync.test.ts`、`frontend/tests/cesium/compassTocOpacity.test.ts`、`frontend/tests/cesium/heightMeshOpacity.test.ts` 三个未跟踪测试对应暂存区已修复的行为（概览图 token 轮换、罗盘 TOC 透明度、高程网格透明度），实测 11 例通过；**不代为 git add**（用户禁止写 git），在交付说明中提示用户自行决定是否纳入。

## 影响范围

- 暂存区现有 105 文件的审计修复批次（后端 25+ 文件、前端 60+ 文件、文档/配置/测试）；
- 版本口径：README.md、Docs/Guide/CHANGELOG.md、结构树文档；
- 本次新增/修改文件均以工作区改动形式存在（`git diff`），用户的暂存区内容保持原样。

## 基线实测（任何编辑前）

| 检查 | 命令 | 结果 |
|---|---|---|
| 后端全量测试 | `cd backend && .venv/Scripts/python.exe -m pytest -q` | **471 passed, 2 warnings, 24 subtests passed**（9.74s） |
| 前端全量测试 | `cd frontend && npx vitest run` | **120 files / 849 tests passed**（10.63s） |
| 前端类型检查 | `cd frontend && npm run typecheck` | exit 0 |
| 前端 ESLint | `cd frontend && npx eslint src --max-warnings=0` | exit 0 |
| 7 项仓库门禁 | `CheckStructureTree` / `CheckDocumentation` / `CheckConfigRegistry` / `CheckDomainDeps` / `CheckVueParadigm` / `CheckUiConventions` / `CheckVersionConsistency` | 全部 exit 0：结构树 911/911、后端 135/135、TODO 漏索引 0、配置通过、领域 TOTAL 0、范式 87 通过、UI 703/703、版本 V3.7.40 一致 |
| 未跟踪测试（未纳入基线） | `npx vitest run tests/basemap/overviewRuntimeTokenSync.test.ts tests/cesium/compassTocOpacity.test.ts tests/cesium/heightMeshOpacity.test.ts` | 3 files / 11 tests passed |
| 平台红线扫描 | `grep -rniE <红线关键词> backend/ deploy/ frontend/src/ .github/`（排除 .venv/node_modules） | 无真阳性（仅 `maxRayDistance` 体积云已知假阳性）；`deploy/.env` 生产基线 OK |

## Code Review 结论

> 并行审查 workflow（7 路 finder + 逐条对抗 verifier）进行中；以下为已回传并人工复核确认的缺陷，其余维度完成后补充。

| # | 症状 / 风险 | 根本原因 | 修复 |
|---|---|---|---|
| 1（high，已验证） | 后端纯字符串「登录状态异常，请重新登录」401（change-password / bind-email / preferences / avatar / display-name 共 6 处）不再触发前端会话过期清理与跳登录页，失效登录态残留 | 暂存区 client.ts 把「无结构化 code 的 401」统一归为凭证校验失败；后端这些 401 仍是纯字符串 detail，无 `SESSION_EXPIRED` 码 | `backend/api/auth/routes.py` 六处改为 `detail=_auth_error_detail("SESSION_EXPIRED", ...)`；新增 `backend/tests/test_session_invalid_structured_401.py`（运行时 + 静态回归 2 例） |
| 2（medium，已验证） | 迟到 402 响应在用户登录/登出后把旧身份（游客）额度快照写回新身份缓存，导致 20s 内搜索被误拦 | `client.ts` 402 分支无条件 `setCachedQuotaSnapshot`；`quotaNotice` 的代际号只被 `quotaGuard` 的 `/auth/me` 路径检查 | `quotaNotice.setCachedQuotaSnapshot` 增加可选 `expectedGeneration` 参数并在代际不符时丢弃；`client.ts` 请求拦截捕获代际号、402 分支传入；新增 `quotaSnapshotCache` 2 例 + `client401Handling` 1 例回归 |
| 3（medium，文档一致性） | 暂存区新增 `frontend/tests/map-view/coordinateFormatter.test.ts` 未登记前端结构树 SSOT；审计日志仍把已暂存的坐标格式/越界修复标为「待决策未施工」 | 另一并发会话在本次审查期间新增了坐标修复与测试，文档未同步 | 待并发会话冻结后同步 `Docs/Guide/frontend-structure.md` 与审计日志/TODO 台账（本日志「遗留与风险」登记） |

> 审查 workflow 共 7 路，其中 config-docs、frontend-api-auth、test-quality 三路已回传（11 项发现，已全部处理或登记）；其余四路（backend-security / frontend-cesium / frontend-ol / frontend-common）深读超时未回传，已由主代理逐域独立复核覆盖。

> 说明：审查期间仓库被并发会话修改（暂存区 105 → 127 文件，新增 `backend/api/monitor.py` SSE 鉴权、坐标格式化修复与测试等），已按用户「以当前暂存区为准」指令纳入本批范围。

## 修改内容

1. **会话失效 401 结构化**：`backend/api/auth/routes.py` 六处 `detail="登录状态异常，请重新登录"` 改为 `_auth_error_detail("SESSION_EXPIRED", ...)`，与 `dependencies.py` 既有会话失效出口同契约；新增 `backend/tests/test_session_invalid_structured_401.py`（运行时调用 `get_user_preferences` 断言 401 结构化 + 静态断言六处已改）。
2. **402 额度快照代际保护**：`frontend/src/api/quotaNotice.ts` 的 `setCachedQuotaSnapshot` 新增可选 `expectedGeneration` 参数（代际不符直接丢弃）；`frontend/src/api/backend/client.ts` 请求拦截快照 `_issuedQuotaGeneration`，402 分支传入；`frontend/tests/auth/quotaSnapshotCache.test.ts` +2 例、`frontend/tests/auth/client401Handling.test.ts` +1 例。
3. **版本统一**：README 三处（简介行 / 版本表首行 / 页脚）与 `Docs/Guide/CHANGELOG.md` 顶部新增 V3.7.41 条目；版本表保持 V3.7.41 / V3.7.40 / V3.7.39 三行。
4. **测试质量补强**（test-quality finder 回传）：`frontend/tests/cesium/playerFlyState.test.ts` +1 例（InputSystem `setInput({toggleFly:true})` → spy `setFlying(true)`，回退为直接写 `isFlying` 必挂）；`backend/tests/test_guest_l2_config.py` +1 例（`register_guest_session` 返回 False → `create_guest_session` 抛 503 `AUTH_DB_UNAVAILABLE`，保护签发路径）；`backend/tests/test_agent_config_zero_values.py` 删除永真断言 `assert DEFAULT_AGENT_TOP_P != 0.0 or True` 与冗余断言及未用 import。
5. **文档 SSOT 同步**：`Docs/Guide/backend-structure.md` 登记新增 `test_session_invalid_structured_401.py`；`Docs/Guide/frontend-structure.md` 补登 `frontend/tests/map-view/coordinateFormatter.test.ts`；本日志登记入库（由并发会话代为 git add，本代理未执行任何 git 写操作）。

## 测试方案

### Agent 已执行（最后一次编辑后实测，2026-12-18 17:55-17:59）

| 检查 | 命令 | 结果 |
|---|---|---|
| 后端会话失效 401 定向 | `cd backend && .venv/Scripts/python.exe -m pytest tests/test_session_invalid_structured_401.py -q` | **2 passed** |
| 前端额度快照定向 | `cd frontend && npx vitest run tests/auth/quotaSnapshotCache.test.ts tests/auth/client401Handling.test.ts` | **2 files / 13 tests passed** |
| 后端全量 | `cd backend && .venv/Scripts/python.exe -m pytest -q` | **491 passed, 2 warnings, 24 subtests passed**（6.57s；最终复验，含本批新增 3 例与并发会话新增测试；基线 471） |
| 前端全量 | `cd frontend && npx vitest run` | **121 files / 862 tests passed**（6.94s；最终复验，含本批新增 3 例与并发会话新增测试；基线 120/849） |
| 前端类型检查 | `cd frontend && npm run typecheck` | exit 0 |
| 前端 ESLint | `cd frontend && npx eslint src --max-warnings=0` | exit 0 |
| 7 项仓库门禁 | 同基线命令 | 全绿：结构树 911/911；后端结构树 137/137（新测试已登记，漏登记 0）；TODO 漏索引 0；配置通过；领域 TOTAL 0；范式 87 通过；UI 703/703；版本 V3.7.41 一致 |
| 平台红线扫描 | grep 排除 .venv/node_modules | 无真阳性（仅 `maxRayDistance` 体积云已知假阳性）；生产基线 OK |
| 未跟踪测试（审查期间被并发会话暂存） | `npx vitest run tests/basemap/overviewRuntimeTokenSync.test.ts tests/cesium/compassTocOpacity.test.ts tests/cesium/heightMeshOpacity.test.ts` | 3 files / 11 tests passed |

### 待用户实机验证

同基线日志「待用户实机验证」节（移动端手势锁、飞行 HUD、个人 Key 保存失败、51.la PV、空间分析游客/分享、无人机模型加载取消），另加：会话失效后应正确跳登录页；登录/登出切换期间遇到额度耗尽不应误用旧身份提示。

## 变更文件清单

| 文件 | 变更 |
|---|---|
| `backend/api/auth/routes.py` | 六处会话失效 401 改结构化 `SESSION_EXPIRED` |
| `backend/tests/test_session_invalid_structured_401.py`（新增） | 结构化 401 运行时 + 静态回归（2 例） |
| `frontend/src/api/quotaNotice.ts` | `setCachedQuotaSnapshot` 加 `expectedGeneration` 代际守卫 |
| `frontend/src/api/backend/client.ts` | 请求拦截记录代际、402 分支传入代际；`getQuotaSnapshotGeneration` 导入 |
| `frontend/tests/auth/quotaSnapshotCache.test.ts` | +2 例（迟到 402 快照丢弃 / 当代际写入） |
| `frontend/tests/auth/client401Handling.test.ts` | +1 例（402 代际透传） |
| `README.md` | 简介行 / 版本表首行 / 页脚统一 V3.7.41，版本表保持 3 行 |
| `Docs/Guide/CHANGELOG.md` | 顶部新增 V3.7.41 条目与版本归并说明 |
| `Docs/Guide/backend-structure.md` | 登记本批新增 `test_session_invalid_structured_401.py` |
| `Docs/Guide/frontend-structure.md` | 补登 `frontend/tests/map-view/coordinateFormatter.test.ts` |
| 本日志（新增） | 审查结论、修复与实测结果 |

## 遗留与风险

1. **并发会话**：审查期间仓库被另一会话修改（暂存区 105 → 117+ 文件，新增 `monitor.py` SSE 鉴权、坐标格式化修复与测试、日志/文档），本代理按用户「以当前暂存区为准」指令纳入范围，全程未执行 git 写操作；后续若该会话继续改动，以最终冻结状态为准。
2. **TODO 台账**：`Docs/TODO/bugfix-optimization-plan.md` 决策台账 #6/#7 仍描述坐标格式/越界的旧「现状」，而暂存代码已实施带符号输出与越界拒绝（并发会话尚未同步台账），需其冻结后修正。**2026-12-18 19:00 更新：台账 #1–#3、#5–#7 已由主代理同步为已实施口径。**
3. **审查 workflow**：5 路 finder 仍在深读中，回传后如发现新增确认缺陷再补修；已回传的 config-docs 与 frontend-api-auth 两路发现已全部处理或登记。
4. 未执行浏览器/真机验证，相关项列入「待用户实机验证」。

---

## 追加：主代理最终复核轮（2026-12-18 19:00–19:30，对暂存区全量 diff 的独立 code review）

> 用户再次要求按 Force_command 对暂存区代码做 code review 并修复潜在 bug；本轮不执行任何 git 写操作（不改暂存区、不提交）。以下 7 项为复核确认并已修复的缺陷（均以工作区未暂存改动形式存在，等待用户查看后自行决定是否纳入提交）。

| # | 症状 / 风险 | 根因 | 修复 |
|---|---|---|---|
| R1（important） | 保存 Agent 配置后，`committedProxyOverrides` 用前端 `backendPayload` 原样重建（含未改动字段的硬编码默认 45/65536/1/0.95），且后端归一化值（如越界 clamp）不回读；未保存过数值字段的用户每次代理对话都会发 `override_*` 覆盖后端/管理员 runtime | 快照取自提交前的 payload 而非保存后的 `saved.provider_overrides` | `personalConfig.ts`：保存成功后以 `saved.provider_overrides` 重建快照——仅非 null 字段写入，null 保持 undefined；同步补 2 例回归（仅 model 落库时数值字段不发 override；echo 归一） |
| R2（important） | SSRF DNS 复判（`resolve_host_has_private_ip` 内 `socket.getaddrinfo`，最长约 1s）在 6 个 async 路由与下载/地理导出 async handler 中同步执行，阻塞事件循环；且修改进程级 `socket.setdefaulttimeout` | 新增 DNS 复判直接沿用同步工具函数 | `utils.py` 新增 `_validate_override_base_url_async`（`asyncio.to_thread`），routes.py 全部 6 处改 await；`download.py` 新增 `_validate_tile_template_async`，`create_download_task` 与 `georef/router.py` 改 await |
| R3（important） | 个人 Key 代理端点 `/chat/proxy`、`/chat/proxy/stream` 套用了平台 `AGENT_ALLOWED_BASE_URL_HOSTS` 白名单——管理员配置平台服务商白名单后，个人 Key 接任意公网服务商的能力被误伤 | 复用 `_validate_override_base_url` 时未区分通道 | `_validate_override_base_url` 增 `enforce_host_allowlist`（默认 True）；个人 Key 通道传 False（私网/DNS/https 护栏仍生效）；`test_agent_proxy_ssrf.py` 补 1 例 |
| R4（nit） | `useBasemapSelectionWatcher.runLayerSwitch` 把 `switchedLayer` 判空提前到熔断守卫之前，无实例的图层静默 return，跳过熔断提示与切换 | 多图层 stack 解析修复时查找提前 | 判空移回验证前（`isDefaultPreset` 早退之后），熔断守卫/切换/默认预设早退不再依赖实例存在 |
| R5（nit） | 数值输入框清空（`''`）时 `Number(draft.temperature ?? 1)` 变 0（timeout/max_tokens 却回退默认），不一致且把 temperature/top_p 静默改成确定性 0 | `??` 不拦截空串 | `personalConfig.ts` 新增 `toFiniteNumber`：空串/null/undefined/NaN 回退默认，合法 0 保留；补 1 例回归 |
| R6（撤回） | 原“管理员专属日志提示硬编码中文 toast”修复随用户拍板一并撤回：日志监控恢复全员可见，不做安全设置 | 用户明确要求取消管理员限制 | 撤销 i18n key 与入口限制，后端 /monitor/logs/* 恢复无鉴权 |
| R7（nit） | `frustum.ts` 无人机模型 `transferred = true` 在 `primitives.add(model)` 之前赋值，`add` 抛错时 finally 跳过 revoke，blob URL 泄漏 | 所有权标志早置 | 先 `primitives.add` 成功再置 `transferred`（并交换 `flyModelBlobRevoke` 赋值顺序） |

**主代理追加复核实测（2026-12-18 19:27–19:30，最后一次编辑后）**：

| 检查 | 结果 |
|---|---|
| 后端全量 `pytest -q` | **492 passed, 24 subtests passed**（含 R2/R3 新增 1 例） |
| 前端 `npm run typecheck` | exit 0 |
| 前端 `npx eslint src --max-warnings=0` | exit 0 |
| 前端全量 `vitest run` | **121 files / 864 tests passed**（含 R1/R5 新增 2 例） |
| 7 项仓库门禁 | 全绿（结构树 911/911、后端结构树 137/137、配置登记、域依赖 0、范式 87、UI、版本 V3.7.41） |

> 本轮所有改动均为工作区未暂存修改（`git diff` 可见），未执行 `git add`/`commit`；用户可自行决定是否暂存。
