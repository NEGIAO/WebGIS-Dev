# V3.7.40 HF 部署版本号修复 + Turnstile 仅发码/僵尸验证内嵌化（过程编号 V3.7.40，并入 V3.7.39）

> **版本归并说明**：按用户指令，暂存区整批改动统一归并为正式版本 **V3.7.39**；本文过程编号 V3.7.40 仅作追溯，正文保留当时版本表述不改写，正式版本号以根 README 为准。归并说明与总览见 [V3.7.39 暂存区审查与版本归并日志](./2026-12-17-v3739-staged-review-and-consolidation.md) 与 [CHANGELOG](../../../Guide/CHANGELOG.md)。

- **日期与时间**：2026-12-17 16:55
- **任务等级**：L2（常规：跨前后端 + CI 部署归档 + 文档/测试，非架构级调整）
- **依据**：用户线上日志与明确指令——“cf 一个 bug 就是一直没有后端版本号，这个给我修复，纳入 hf 部署归档中”“登陆页面的人机检验不太合适，不应该全屏，应该放到发送验证码上边，通过了才可以点击发送验证码，否则无法点击”“用邮箱登陆怎么还需要 turnstile？？？？？？这个只能出现在发送验证码，和后端触发的僵尸用户验证啊”

## 一、问题分析（实施前）

### 1. 线上 `/api/config/public` 与 `/api/info` 版本号恒为 `V0.0.0`

- **核心症状**：线上 `/api/config/public` 返回 `"version": "V0.0.0"`，`/api/info` 同样为 `V0.0.0`。
- **根本原因**：`backend/app.py` 的 `_read_app_version()` 读取 `Path(__file__).resolve().parent.parent / "README.md"`，用正则 `当前版本[^\d]*(\d+\.\d+\.\d+)` 提取版本号；`deploy/Dockerfile` 已把 `README.md` 拷入 `/src/README.md` 与 `/README.md`，但 `.github/workflows/deploy.yml` 的 `sync-to-huggingface` job 在组装 Space 上下文时：
  1. `git archive HEAD deploy backend frontend` 未包含根 `README.md`；
  2. 随后 `cat > hf_deploy/README.md <<EOT ... EOT` 只写入 Hugging Face Space 的 YAML frontmatter，**没有仓库 README 正文**（`当前版本 V3.7.x` 缺失）。
  因此镜像内 `/README.md` 只有 frontmatter，正则匹配失败静默回退 `V0.0.0`；前端 Vite 构建读取的 `README.md` 同源缺失，`__APP_VERSION__` 也回退。
- **受影响模块**：`.github/workflows/deploy.yml`（HF 归档组装）、`deploy/Dockerfile`（已正确拷贝，无需改逻辑）、`backend/app.py`（版本读取逻辑正确，不改）、前端版本展示（构建期读取 README）。

### 2. 登录仍触发 Turnstile 且发码挑战为全屏模态

- **核心症状**：
  - 非游客邮箱/账号登录时前端 `handleLogin` 调用 `getTurnstileToken('login')` 并在提交前等待挑战；后端 `login_user` 对非游客调用 `verify_turnstile(action="login")`。
  - `TurnstileWidget` 默认 `overlay=true`，通过 `Teleport to body` 渲染全屏遮罩层；用户要求仅出现在发送验证码与后端僵尸验证，且发码处应内嵌在发送验证码按钮上方，验证通过后才允许点击发送验证码。
- **根本原因**：V3.7.39 及之前把登录列入 Turnstile 入口，并采用“点击时创建一次性挑战 + 全屏模态”的交互；发码按钮未绑定挑战通过状态，只绑定邮箱/密码校验。
- **受影响模块**：
  - 前端：`frontend/src/app/RegisterView.{vue,ts}`、`frontend/src/app/composables/useAuthVerificationFlows.ts`、`frontend/src/domains/common/user/components/TurnstileWidget.{vue,ts}`、`frontend/src/domains/common/user/components/PresenceVerificationModal.vue`、`frontend/src/domains/common/user/composables/useTurnstile.ts`、中英文 locales、`frontend/tests/auth/turnstile.test.ts`。
  - 后端：`backend/api/auth/routes.py`（登录移除 `verify_turnstile`）、`backend/api/auth/models.py`（`LoginRequest` 移除 `turnstile_token`）、`backend/tests/test_turnstile.py`。
  - 文档：`Docs/Architecture/identity-auth-security.md`、`Docs/TODO/2026-10-31-turnstile-auth-hardening-plan.md`、`Docs/Guide/CHANGELOG.md`、`README.md`、结构树。

### 3. 线上观察（不属本次顺手改动范围）

- 用户贴出的线上日志显示：`TURNSTILE_SECRET_KEY=已配置`，但 HF Space 访问 `challenges.cloudflare.com/turnstile/v0/siteverify` 出现 `ConnectTimeout`（约 8s 超时）；当前 `TURNSTILE_FAIL_CLOSED=false`，enforce 模式下网络异常会 fail-open 放行。本轮只按用户指令修复版本号与 Turnstile 触发点/交互，不擅自改 `TURNSTILE_FAIL_CLOSED`（直接改 true 会在出网超时未解决前导致发码/僵尸验证 503）；该风险记录到遗留与 TODO 提示，待网络链路排查后由用户决定是否开启 fail-closed。

## 二、方案对比与选定

### 1. HF 版本号

- **方案 A（选定）**：`sync-to-huggingface` 组装时把根 `README.md` 纳入归档，并在其内容前追加 HF 要求的 YAML frontmatter，写成 `hf_deploy/README.md`。这样同一份 README 同时满足 HF Space 元数据与后端/前端版本读取。
- **方案 B（不选）**：额外写入独立 `VERSION` 文件并修改 Dockerfile/后端读取路径——引入第二版本源，违反 §4 SSOT，且要改运行时代码。
- **方案 C（不选）**：仅在 Dockerfile 内 `sed` 注入版本号——版本仍不来自 README，构建上下文与本地不一致。

### 2. Turnstile 触发点与内嵌门禁

- **方案 A（选定）**：
  - 登录（邮箱/账号/游客）完全移除 Turnstile：前端不再请求 `login` 令牌，后端 `login_user` 不再调用 `verify_turnstile`，`LoginRequest` 移除 `turnstile_token`；`TurnstileAction` 收敛为 `'send_code' | 'presence_verify'`。
  - `TurnstileWidget` 移除全屏 `Teleport`/overlay 渲染，改为始终内嵌；新增“自动门禁”模式（`auto` + `action="send_code"`），挂载即渲染内嵌挑战并持续持有令牌，`emit('update:ready')` 通知父级；暴露 `takeToken(action)` 在取走令牌后自动重建下一次挑战。
  - 发码按钮（注册、旧账号绑邮、密码重置 step1/step2 重发）统一在按钮上方内嵌挑战；按钮 `:disabled` 增加“挑战未通过”，未通过无法点击；后端保留 `send_code` 校验，防止绕过前端。
  - 僵尸验证弹层继续使用 `requestToken('presence_verify')` 懒触发模式，但组件同样内嵌展示，不再有全屏覆盖层。
- **方案 B（不选）**：保留点击后弹层/全屏挑战再回填 token——违背用户“不应该全屏、放到发送验证码上边、通过才能点击”的要求。
- **方案 C（不选）**：前端只禁用按钮但后端去掉校验——降低安全性，且用户明确“只能出现在发送验证码和僵尸验证”，后端 `send_code` 校验应保留。

### 3. 模块关系（变更后）

```mermaid
flowchart LR
    subgraph AuthPage[RegisterView 认证页]
        LoginForm[邮箱/账号登录表单] -->|无 Turnstile| LoginAPI[POST /api/auth/login]
        RegSend[注册发送验证码按钮<br/>disabled=!ready] --> Gate1[TurnstileWidget auto<br/>action=send_code 内嵌]
        BindSend[绑邮发送验证码按钮<br/>disabled=!ready] --> Gate2[TurnstileWidget auto<br/>action=send_code 内嵌]
        ResetSend[重置发码/重发按钮<br/>disabled=!ready] --> Gate3[TurnstileWidget auto<br/>action=send_code 内嵌]
        Gate1 -->|takeToken 消费并重建| Flows[useAuthVerificationFlows<br/>sendCodeWithChallenge]
        Gate2 --> Flows
        Gate3 --> Flows
        Flows --> SendCodeAPI[POST /api/auth/send-code<br/>后端 verify_turnstile action=send_code]
    end
    subgraph Presence[在线僵尸验证]
        Modal[PresenceVerificationModal] --> Lazy[TurnstileWidget 懒触发<br/>action=presence_verify 内嵌]
        Lazy --> VerifyAPI[POST /api/statistics/presence/verify<br/>verify_turnstile action=presence_verify]
    end
    subgraph Deploy[HF 部署归档]
        RepoREADME[根 README.md<br/>当前版本 V3.7.40] -->|git archive + frontmatter| SpaceREADME[hf_deploy/README.md]
        SpaceREADME --> Docker[Dockerfile COPY /README.md]
        Docker --> App[_read_app_version -> app.version]
        App --> PublicConfig[/api/config/public version/]
    end
```

## 三、实施步骤

1. 修改 `.github/workflows/deploy.yml`：归档包含根 `README.md`，HF frontmatter 与仓库 README 正文合并写入 `hf_deploy/README.md`。
2. 后端：移除登录 Turnstile 校验与 `LoginRequest.turnstile_token`，保留 `send_code` 与 `presence_verify` 校验；更新 `backend/tests/test_turnstile.py`。
3. 前端：
   - `useTurnstile.ts` 新增持久化门禁控制器 `createTurnstileGate`；保留一次性挑战供僵尸验证使用；`TurnstileAction` 收敛。
   - `TurnstileWidget.{vue,ts}` 移除 overlay/Teleport，支持 `auto` 内嵌门禁模式、`update:ready` 事件、`takeToken/reset`；保持懒触发 `requestToken` 供僵尸弹层使用。
   - `RegisterView.{vue,ts}`：移除登录 Turnstile；注册/绑邮/重置发码按钮上方内嵌挑战并绑定 ready 门禁；`getTurnstileToken` 改为从当前激活的发码 widget `takeToken`；移除全屏宿主。
   - `PresenceVerificationModal.vue` 去掉 `:overlay="false"` 参数。
   - locales 增加 `auth.turnstileRetry`；更新 `frontend/tests/auth/turnstile.test.ts` 并新增 gate 生命周期/门禁用例。
4. 文档与版本：README 三处 + CHANGELOG 升至 V3.7.40；更新架构/计划文档、结构树（无新增文件，仅注释同步若有）、TODO 记录线上 Turnstile ConnectTimeout 风险。
5. 运行前后端测试、类型检查、lint、全部门禁与红线自查。

## 四、修改内容

1. **HF 部署归档版本号**
   - `.github/workflows/deploy.yml`：`git archive HEAD README.md deploy backend frontend` 纳入根 README；组装 Space 时先备份归档 README，写入 HF frontmatter 后追加仓库 README 正文再删除临时文件，使 `hf_deploy/README.md` 同时满足 HF 元数据与 `_read_app_version()` / Vite 版本正则读取；同步更新注释。
   - `deploy/Dockerfile`、`deploy/Dockerfile.dockerignore` 已具备 `/README.md` 拷贝与白名单，无需改动。
2. **登录移除 Turnstile**
   - `backend/api/auth/routes.py`：`login_user` 删除非游客 `verify_turnstile(action="login")` 调用，补充说明注释；`send_verification_code` 的 `send_code` 校验保留。
   - `backend/api/auth/models.py`：`LoginRequest` 删除 `turnstile_token` 字段。
   - `frontend/src/app/RegisterView.ts`：`handleLogin` 删除 `getTurnstileToken('login')` 与 `payload.turnstile_token`；仅游客仍附带 `guest_device_id`。
   - `frontend/src/domains/common/user/composables/useTurnstile.ts`：`TurnstileAction` 收敛为 `'send_code' | 'presence_verify'`。
3. **发码内嵌门禁**
   - `useTurnstile.ts`：新增 `TurnstileGateStatus` 与 `createTurnstileGate`，持久持有令牌、`takeToken` 消费后重建、`reset` 重试、过期/错误/超时清空、off/log/enforce 兼容；保留 `createTurnstileChallenge` 供僵尸验证懒触发。
   - `TurnstileWidget.ts/.vue`：删除 `overlay` 属性、`Teleport to body` 全屏遮罩/卡片/关闭按钮与相关 CSS；新增 `auto`、`action`、`timeoutMs` 属性与 `update:ready` 事件；`auto` 模式挂载即渲染并暴露 `takeToken/reset/getToken`，懒触发模式继续暴露 `requestToken`；新增错误重试按钮与触屏档样式。
   - `RegisterView.vue/.ts`：注册发码、旧账号绑邮发码、密码重置 step1 发码与 step2 重发按钮上方各挂 `TurnstileWidget auto action="send_code"`；新增 `registerTurnstileReady` / `bindTurnstileReady` / `resetTurnstileReady`，按钮 `:disabled` 绑定未通过状态；`canSendRegisterCode` 纳入 `registerTurnstileReady`；`getTurnstileToken` 改为按当前激活表单取 widget 的 `takeToken('send_code')`；重置/绑邮打开关闭时清理 ready；移除页面底部旧宿主。
   - `PresenceVerificationModal.vue`：移除 `:overlay="false"`（组件已无 overlay）。
   - `frontend/src/locales/zh-CN/account.ts`、`en-US/account.ts`：新增 `auth.turnstileRetry`。
   - `RegisterView.vue` 样式：`.resend-btn:hover:not(:disabled)` 与 `.resend-btn:disabled`。
4. **测试**
   - `backend/tests/test_turnstile.py`：动作改为 `send_code` / `presence_verify`；路由接线测试只测 `send_code`；新增 `test_password_login_does_not_request_turnstile`；游客测试改名保持不请求挑战。
   - `frontend/tests/auth/turnstile.test.ts`：动作更新；新增 `send-code inline gate` 5 项（off 直接 ready、令牌持有/消费重建、过期清空/reset 恢复、log 观察模式、超时/销毁清理）。
5. **文档与版本**
   - `README.md` 三处升 V3.7.40（简介行、版本表演进首行并删最旧 V3.7.37、页脚）；`Docs/Guide/CHANGELOG.md` 顶部新增 V3.7.40 条目。
   - `Docs/Architecture/identity-auth-security.md`、`Docs/Architecture/2026-12-12-auth-and-remote-sublayer-boundaries.md`、`Docs/TODO/2026-10-31-turnstile-auth-hardening-plan.md`、`Docs/TODO/README.md`、`Docs/TODO/bugfix-optimization-plan.md`、`Docs/Guide/frontend-structure.md`、`Docs/Guide/project-structure.md` 同步。

## 五、修改原因与影响范围

- **修改原因**：线上 HF 部署因归档 README 被覆盖为仅 frontmatter 导致版本号 `V0.0.0`；登录页出现用户不期望的 Turnstile 且为全屏模态；发码按钮未与挑战通过状态绑定，用户明确要求仅发码与僵尸验证使用 Turnstile、发码按钮上方内嵌且通过后才可点击。
- **影响范围**：HF 部署归档（`.github/workflows/deploy.yml`）；后端认证登录请求模型/路由与 Turnstile 测试；前端认证页注册/登录/绑邮/重置流程、Turnstile 组件与 composable、僵尸验证弹层、中英文案；文档与版本记录。未新增配置键、未改数据库结构、未改在线统计后端逻辑。

## 六、测试方案

### Agent 已执行

- `cd frontend && npx vitest run tests/auth/turnstile.test.ts` → 1 file / 14 tests passed。
- `cd frontend && npx vue-tsc --noEmit` → 0 errors（首轮发现 `TurnstileWidget.ts` `configPromise` 可空类型报错，改为 `return configPromise!` 后复跑通过）。
- `cd frontend && npx eslint src tests --max-warnings=0` → 0 warnings / 0 errors。
- `cd frontend && npx vitest run` → 97 files / 749 tests passed。
- `cd backend && PYTHONPATH=. uv run --offline python -m pytest -q` → 413 passed + 24 subtests passed（2 条既有第三方弃用 warning）。
- `python Scripts/CheckVersionConsistency.py --verbose` → V3.7.40 三处 + CHANGELOG 一致，版本表 3 行。
- `python Scripts/CheckConfigRegistry.py` → 通过（catalog 174 key · 前端 VITE 26 个）。
- `python Scripts/CheckStructureTree.py` → 909/909；`CheckDocumentation.py`、`CheckDomainDeps.py`、`CheckVueParadigm.py`、`CheckUiConventions.py` 全部通过（z-index 0、select 0、svg 12、hex 712 持平）。
- 红线扫描 §11.2：仅命中 `maxRayDistance` 已知假阳性（`xray` 子串），无红线 1–8 违禁项；红线 9 生产基线检查 `BASELINE-CLEAN`。
- 模拟 HF 归档组装（临时目录执行相同 shell 逻辑）：`hf_deploy/README.md` 顶部为 HF frontmatter、正文保留仓库 README，正则成功提取 `V3.7.39`（当前 HEAD 版本；提交 V3.7.40 后 `git archive HEAD` 将提取 `V3.7.40`）。
- `python -c "import yaml; yaml.safe_load(...)"` → `deploy.yml YAML OK`。

### 待用户实机验证

1. 提交并推送后重新触发 GitHub Actions `deploy.yml`，确认 HF Space 构建日志 `Assemble HF Space context` 生成 `hf_deploy/README.md` 含「当前版本 V3.7.40」；部署后访问 `https://negiao-webgis.hf.space/api/config/public` 与 `/api/info`，`version` 应为 `V3.7.40`（不再是 `V0.0.0`），前端页面版本号同步。
2. 登录页邮箱/账号/游客登录：不应出现任何 Turnstile 组件或 `login` 挑战；直接凭账号密码提交。
3. 注册页：未完成按钮上方 Turnstile 时“发送验证码”禁用；完成挑战后按钮可点；点击后挑战重建，倒计时结束后需新挑战通过才可重发。旧账号绑邮与忘记密码弹层 step1/重发同样验证。
4. 后端触发僵尸验证弹层：点击按钮后内嵌 Turnstile（`presence_verify`）完成提交，不应出现全屏遮罩。
5. 线上仍需观察 HF Space 访问 Cloudflare Siteverify 是否仍 `ConnectTimeout`；若仍超时且 `TURNSTILE_FAIL_CLOSED=false`，发码会等待约 8s 后 fail-open 放行，僵尸验证同样受影响（见遗留与风险）。

## 七、变更文件清单

- `.github/workflows/deploy.yml` — HF Space 归档纳入 README 并保留仓库 README 正文于 frontmatter 后。
- `backend/api/auth/routes.py` — 登录移除 `verify_turnstile(action="login")`。
- `backend/api/auth/models.py` — `LoginRequest` 移除 `turnstile_token`。
- `backend/tests/test_turnstile.py` — 动作/路由接线测试更新 + 登录不请求 Turnstile 回归。
- `frontend/src/app/RegisterView.ts` — 登录去 Turnstile；三处发码门禁 ready 状态与 `takeToken` 取令牌。
- `frontend/src/app/RegisterView.vue` — 发码按钮上方内嵌 Turnstile 宿主、按钮 disabled 绑定、重发按钮禁用样式。
- `frontend/src/domains/common/user/composables/useTurnstile.ts` — 动作收敛 + `createTurnstileGate` 内嵌门禁控制器。
- `frontend/src/domains/common/user/components/TurnstileWidget.ts` — `auto` 门禁模式、事件与暴露方法；移除 overlay。
- `frontend/src/domains/common/user/components/TurnstileWidget.vue` — 内嵌视图、重试按钮、触屏档；移除全屏 Teleport/遮罩。
- `frontend/src/domains/common/user/components/PresenceVerificationModal.vue` — 移除 `:overlay="false"`。
- `frontend/src/locales/zh-CN/account.ts`、`frontend/src/locales/en-US/account.ts` — 新增 `auth.turnstileRetry`。
- `frontend/tests/auth/turnstile.test.ts` — 门禁生命周期与动作更新测试。
- `README.md`、`Docs/Guide/CHANGELOG.md` — V3.7.40 版本三处与变更记录。
- `Docs/Architecture/identity-auth-security.md`、`Docs/Architecture/2026-12-12-auth-and-remote-sublayer-boundaries.md` — Turnstile 触发点与内嵌门禁架构同步。
- `Docs/TODO/2026-10-31-turnstile-auth-hardening-plan.md`、`Docs/TODO/README.md`、`Docs/TODO/bugfix-optimization-plan.md` — 方案入口/状态/测试计数与线上风险登记。
- `Docs/Guide/frontend-structure.md`、`Docs/Guide/project-structure.md` — 组件注释与日志树同步。
- `Docs/LLM_record/26-12/2026-12-17/2026-12-17-v3740-hf-version-and-turnstile-inline.md` — 本日志。

## 八、性能指标

未实测（非性能任务；Turnstile 门禁在发码前完成，不增加请求链路延迟，网络超时仍受既有 `TURNSTILE_TIMEOUT_SECONDS` 控制）。

## 九、遗留与风险

- **线上 Turnstile Siteverify `ConnectTimeout`（未解决，需外部排查）**：用户提供的生产日志显示 HF Space 到 `challenges.cloudflare.com/turnstile/v0/siteverify` 约 8s 超时；`TURNSTILE_MODE=enforce`、`TURNSTILE_FAIL_CLOSED=false` 时网络异常会 fail-open 放行（发码与僵尸验证均受影响）。本轮未擅自改 `TURNSTILE_FAIL_CLOSED=true`（否则超时期间发码/僵尸验证将直接 503）；已登记到 `Docs/TODO/bugfix-optimization-plan.md` 与 Turnstile 方案待办，待确认 HF 出网可达性后再决策。
- **部署生效前提**：版本号修复依赖 `.github/workflows/deploy.yml` 随提交进入 `main` 后触发 `sync-to-huggingface`；本地模拟因 HEAD 仍为 V3.7.39 只验证了提取机制，提交 V3.7.40 后应提取 V3.7.40。
- **未进行真实 Cloudflare 挑战与真机触屏验证**：自动化测试注入 widget 边界，未在真实浏览器中完成 Turnstile 挑战/邮件发送；需用户按上文实机步骤验收。
- **遗留小项**：`auth.turnstileDismiss` 文案在移除全屏关闭按钮后暂无引用（保留不影响功能，后续可随文案清理处理）。

