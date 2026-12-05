# 2026-12-05 注册页本地开发管理员凭据提示

- 日期与时间：2026-12-05 09:58
- 任务等级：L2
- 目标版本：V3.7.23（本批归并；内部迭代号原为 V3.7.25，实施时按序递增，提交前统一归并为 V3.7.23）

> **版本归并说明**：本日志所属改动与同批天地图 MVT 主题族、HF OAuth 头像修复、管理页签滚动行为一并归并为唯一版本 **V3.7.23**，详见 [CHANGELOG](../../../Guide/CHANGELOG.md)。日志内容按当时实施过程记录，不回溯改写。

## 问题分析

### 核心症状

用户反馈：Register 页（登录/注册入口）在本地开发环境或首次部署场景下，`admin` / `123456` 管理员凭据生效，但界面没有任何提示。不看 README 的使用者无从得知管理员账号如何输入。

### 根本原因

1. **后端事实**：`backend/config/load.py:318` 的 `get_admin_password()` 在 `SUPER_USER` 未配置且 `is_development`（`APP_ENV ∈ {development, dev, local, test}`）时，返回 `DEV_DEFAULT_ADMIN_PASSWORD = "123456"`（`catalog.py:977`）；生产环境无 `SUPER_USER` 则管理员登录禁用（返回空，登录接口 503）。
2. **前端缺口**：`RegisterView.vue` 登录表单的账号/密码 hint 只提示邮箱登录与游客登录，未覆盖开发环境管理员入口。
3. **关键约束**：管理员密码属 L3 绝密（生产由 `SUPER_USER` 控制），绝不能从后端下发或在生产构建中暴露。「管理员默认口令可用」这一线索本身也不应向公网暴露。

### 受影响模块

| 模块 | 文件 | 影响 |
|---|---|---|
| 前端 · 公开运行时配置 | `frontend/src/config/publicRuntime.ts` | 需导出仅在 dev 构造的凭据提示常量 |
| 前端 · 登录注册页 | `RegisterView.ts` / `.vue` | 需消费常量并在登录模式渲染 hint |
| i18n | `locales/{zh-CN,en-US}/account.ts` | 需新增不含密码明文的提示模板 |

### 候选方案对比

| 方案 | 做法 | 优点 | 缺点 | 结论 |
|---|---|---|---|---|
| A. 后端公开接口下发凭据状态 | 新增 `/api/config/public` 字段 | 前后端判定完全一致 | 向公网暴露「管理员默认口令可用」；违反 L3 绝密不外泄 | 否决 |
| B. 前端硬编码凭据 + 运行时判断 | 直接写死并渲染 | 简单 | 生产 bundle 含密码明文，可被静态分析提取 | 否决 |
| C. 前端 DEV 常量折叠 | 凭据对象仅在 `import.meta.env.DEV` 为真时构造 | 生产 bundle 经常量折叠后不含密码；无后端接口；无密钥扩散 | 前后端环境判定非严格同源（本地 dev 一般同时满足） | **采纳** |

### 选定方案

- `publicRuntime.ts` 导出 `DEV_ADMIN_HINT: { username, password } | null`：`import.meta.env.DEV ? { username: 'admin', password: '123456' } : null`。Vite 生产构建把 `import.meta.env.DEV` 折叠为 `false`，整条表达式被 tree-shake，生产 bundle 不含密码字符串。
- `RegisterView.ts` 引入并暴露 `devAdminHint`。
- `RegisterView.vue` 登录模式下，在密码输入框 hint 区追加一条 `dev-admin-hint`，通过 i18n 模板注入账号与密码占位符。
- i18n 文案模板**不含密码明文**，仅含 `{username}` / `{password}` 占位符；生产 bundle 即使包含该模板也不泄露凭据。

## 模块关系图

```mermaid
flowchart LR
    VITE["Vite 构建期常量\nimport.meta.env.DEV"] -->|dev=true| HINT["DEV_ADMIN_HINT\n{admin,123456}"]
    VITE -->|prod=false| NULL["null（tree-shake\n密码串不进 bundle）"]
    HINT --> INST["RegisterView.ts\ndevAdminHint"]
    INST --> TPL["RegisterView.vue\nv-if=login && devAdminHint"]
    I18N["i18n 模板\n{username}/{password} 占位\n无密码明文"] --> TPL
    TPL --> UI["登录页 hint\n本地开发管理员提示"]
```

## 修改内容

1. `frontend/src/config/publicRuntime.ts`：新增 `DEV_ADMIN_HINT`，仅 `import.meta.env.DEV` 为真时构造凭据对象。
2. `frontend/src/app/RegisterView.ts`：引入并暴露 `devAdminHint`。
3. `frontend/src/app/RegisterView.vue`：登录模式密码 hint 区追加 `dev-admin-hint`（`v-if="mode === 'login' && devAdminHint"`），并加品牌色样式区分。
4. `frontend/src/locales/zh-CN/account.ts` / `en-US/account.ts`：新增 `auth.devAdminNote` 模板（仅占位符）。

## 修改原因

消除本地开发管理员凭据的知识壁垒，不看 README 也能登录管理后台；同时不牺牲生产环境安全。

## 影响范围

仅登录页在开发构建下的展示文案。生产构建行为、后端鉴权逻辑、环境变量配置均无变化。

## 解决方案

采纳方案 C（DEV 常量折叠），详见上文候选方案对比与模块关系图。

## 性能指标

未实测（构建期常量，零运行时开销）。

## 测试方案

**Agent 已执行**：
- `npm run typecheck`（vue-tsc --noEmit）— 0 错误
- `npx eslint`（5 个改动文件）— 0 error
- `npm run build`（vite build）— 通过
- 产物安全断言：`grep` 生产 bundle — `devAdminHint=null`，`RegisterView` chunk 中 `123456` 出现 0 次，i18n chunk 仅含 `{username}` / `{password}` 占位符
- `python Scripts/CheckStructureTree.py` — 781/781
- `python Scripts/CheckConfigRegistry.py` — B1–B4 / F1–F3 全绿

**待用户实机验证**：
1. `npm run dev` 打开登录页，密码框下方应出现「本地开发环境：管理员账号 admin，密码 123456…」提示
2. 切换到注册模式，该提示应消失
3. 生产构建产物打开登录页，不应出现该提示

## 变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/config/publicRuntime.ts` | 新增 dev-only 凭据提示常量 |
| `frontend/src/app/RegisterView.ts` | 引入并暴露 devAdminHint |
| `frontend/src/app/RegisterView.vue` | 追加 hint 渲染与样式 |
| `frontend/src/locales/zh-CN/account.ts` | 新增中文提示模板 |
| `frontend/src/locales/en-US/account.ts` | 新增英文提示模板 |
| `README.md` | 版本号三处更新（本批归并为 V3.7.23） |
| `Docs/Guide/CHANGELOG.md` | 顶部追加 V3.7.23 条目（本批归并） |
| `Docs/LLM_record/26-12/2026-12-05/2026-12-05-dev-admin-login-hint.md` | 本文 |

## 遗留与风险

- 后端 `APP_ENV` 与前端 `import.meta.env.DEV` 非严格同源：若本地以 build 产物连开发后端，提示不会出现（安全降级，可接受）。
- 生产环境若管理员密码被自定义为其它值，本提示不会出现，符合预期。
- 提示文案中的「123456」与后端 `DEV_DEFAULT_ADMIN_PASSWORD`（catalog.py:977）耦合，若将来改默认值需同步两处。

## 零散修补（L1，同日后续）

用户反馈原提示文案过长、过于像「密码说明」。精简调整：

- zh-CN：`本地开发环境：管理员账号 {username}，密码 {password}（仅开发模式提示…）` → `本地开发管理员：{username} / {password}`
- en-US：`Local development: admin account {username}, password {password} (dev mode only…)` → `Local dev admin: {username} / {password}`
- 移除 `.dev-admin-hint` 的品牌色强调与模板 class，回归普通 hint 的低调样式（本批 Code Review 复核时补齐：模板 class 与对应 CSS 规则已实际删除）

验证：typecheck / eslint / build 全绿；产物安全断言复核仍成立（`devAdminHint=null`、chunk 内 `123456` 出现 0 次、i18n 仅占位符）。版本不变（仍归并于 V3.7.23）。
