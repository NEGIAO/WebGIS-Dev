# 邮箱注册用户自动获取头像增强（QQ 号码头像 + Gravatar 探测）

- **日期**：2026-12-23
- **任务目标**：针对仅通过邮箱注册（未走 OAuth）导致 `users.avatar_url` 为空、缺少真实头像的用户：
  1. 对纯数字 QQ 邮箱（`<5-11 位数字>@qq.com`，如 `347194337@qq.com`）确定性生成 QQ 头像地址 `https://q1.qlogo.cn/g?b=qq&nk=<qq>&s=640`，零网络延迟；
  2. 对其他已验证邮箱（Gmail / Outlook / 163 / 126 / iCloud / 自定义域名 / 非数字 `@qq.com` 别名），在注册、绑邮或显式同步时通过短超时 `HEAD` 探测 Gravatar（`SHA-256` + `d=404`），仅当返回 HTTP 200 且 `Content-Type: image/*` 时才采用，避免破图、控制台 404 噪音及阻断后续 OAuth 头像采纳；
  3. 严格保留 `users.avatar_url` 三态契约：`NULL`=未设置/允许自动采用，`''`=用户显式改选预设头像（不再覆盖），`'https://...'`=外部头像；
  4. 为存量 `avatar_url IS NULL` 的已验证 QQ 邮箱用户在启动迁移与登录/`/me` 懒采用时自动回填；
  5. 提供 `POST /api/auth/sync-email-avatar` 与前端账号中心「偏好设置」同步按钮，允许用户显式恢复/重新同步邮箱头像；
  6. 修复 `PreferencesTab.vue` 外部头像预览图缺少 `referrerpolicy="no-referrer"` 和 `@error` 回退的问题。

## 验收标准

1. 纯数字 QQ 邮箱注册后 `users.avatar_url` 写入 `https://q1.qlogo.cn/g?b=qq&nk=<qq>&s=640`，且不发起外部 HTTP 请求；
2. 非数字 QQ 邮箱/普通邮箱若 Gravatar `HEAD` 返回 `200 image/*` 则采用 Gravatar URL；否则写回 `NULL`（而非 `''`）；
3. 保留测试域名（`example.com` / `example.org` / `example.net` / `localhost` / `invalid` / `test` 及对应后缀）跳过外部探测，确保单测零阻塞；
4. 存量 QQ 邮箱用户（`avatar_url IS NULL`）在 `init_auth_tables_sync` 及登录/`/me` 自动回填，`avatar_url = ''` 与已有 OAuth URL 均不被覆盖；
5. 用户在账号中心切换预设头像（`avatar_url = ''`）后再次登录/`/me` 不会被重置；点击「同步邮箱头像」可显式重新同步；
6. 前后端测试、类型检查、ESLint、构建及仓库一致性门禁全绿，HF Space 平台红线扫描无真阳性命中。

## 现状 / 根因与影响模块分析

- `backend/api/auth/user.py`：`_create_user_sync` 未接受/写入 `avatar_url`，邮箱注册新用户恒为 `NULL`；
- `backend/api/auth/oauth.py`：`_create_oauth_user_sync` 在 OAuth 未提供头像时直接存 `None`，未回落已验证 QQ 邮箱头像；
- `backend/api/auth/schema.py`：`users.avatar_url` 已存在三态注释约定，但缺少对存量已验证 QQ 邮箱用户的幂等回填；
- `backend/api/auth/routes.py`：`_public_user_payload` 仅规范化已有 `avatar_url` 字符串，未对 `None` 态做 QQ 派生；`register_user`、`login_user`、`get_current_user`、`bind_email` 未调用邮箱头像解析；无显式同步接口；
- `frontend/src/domains/common/user/components/tabs/PreferencesTab.vue`：外部头像预览 `<img class="third-party-avatar">` 缺失 `referrerpolicy="no-referrer"` 与 `@error` 失败隐藏回退；缺少显式「同步邮箱头像」入口；
- `frontend/src/locales/`：外部头像文案仍写死「第三方头像 / 第三方账号头像」，需统一为涵盖「第三方账号或邮箱自动获取」的外部头像文案，并补齐同步按钮与提示 i18n key。

## 常见邮箱头像接口调研结论

| 邮箱类型 | 是否存在免鉴权邮箱 → 头像接口 | 说明 |
|---|---|---|
| 纯数字 QQ 邮箱（`@qq.com`） | **有（确定性直链）** | `https://q1.qlogo.cn/g?b=qq&nk=<qq>&s=640` 或 `https://q2.qlogo.cn/headimg_dl?dst_uin=<qq>@qq.com&spec=640`，无需探测即可直接拼接 |
| 通用邮箱（Gravatar 生态） | **有（哈希 + 探测）** | `https://www.gravatar.com/avatar/<sha256(lower(email))>?s=200&d=404`，需 `HEAD` 探测 `200 + image/*` 确认用户确实配置了头像（否则 404） |
| Gmail / Outlook / 163 / 126 / iCloud / Foxmail / 非数字 `@qq.com` 别名 | **无官方免鉴权接口** | 出于隐私保护不开放按邮箱反查头像接口；Google/Microsoft 头像需走 OAuth 授权获取，或由用户自行在 Gravatar 绑定同一邮箱 |

## 选定方案与架构设计

1. **新增 `backend/api/auth/email_avatar.py`**：封装纯函数 `derive_email_avatar_url`（QQ 数字邮箱确定性派生）、`build_gravatar_avatar_url`（SHA-256 + `d=404`）、异步短超时 `probe_gravatar_avatar_url`（跳过保留测试域名）、编排函数 `resolve_email_avatar_url_async`（QQ 优先、零网络；其余可选探测 Gravatar）。
2. **数据层 `backend/api/auth/user.py` & `schema.py` & `oauth.py`**：
   - `_create_user_sync` 接收可选 `avatar_url: Optional[str] = None`，空值保持 `None`（绝不写 `''`）；
   - 新增 `_adopt_email_avatar_if_unset_sync`（仅 `WHERE id = ? AND avatar_url IS NULL`）与 `_update_user_avatar_url_sync`（供用户显式同步覆盖）；
   - `init_auth_tables_sync` 幂等回填存量 `avatar_url IS NULL` 的已验证 QQ 邮箱用户；
   - `_create_oauth_user_sync` 在 OAuth 无头像且邮箱已验证时回退 `derive_email_avatar_url`。
3. **路由层 `backend/api/auth/routes.py`**：
   - `_public_user_payload` 严格遵循三态：`None` + 已验证邮箱 → 派生 QQ URL；`''` → 保持空串；有效 URL → 规范化保留；
   - `register_user` / `bind_email` 调用 `resolve_email_avatar_url_async`；`login_user` / `get_current_user` 对 `avatar_url IS NULL` 的 QQ 用户懒采用（零网络）；
   - 新增 `POST /api/auth/sync-email-avatar`（`require_account` + 仅限 `registered` + 需已验证邮箱），允许用户随时显式重新同步。
4. **前端层**：
   - `authEndpoints.ts` / `auth.ts` 新增 `apiAuthSyncEmailAvatar`；
   - `useAccountPreferences.ts` 新增 `emailAvatarSyncing` 与 `handleSyncEmailAvatar`；
   - `FloatingAccountPanel.{ts,vue}` 透传给 `PreferencesTab`；
   - `PreferencesTab.{ts,vue}` 补齐 `referrerpolicy="no-referrer"`、`@error` 隐藏回退、外部头像加载失败保护及「同步邮箱头像」按钮（仅已验证注册用户且当前无外部头像时显示，触屏热区 ≥ 40px）；
   - 更新中英文 `account.ts` 与 `core/` 下外部头像文案及同步按钮/提示 key。

## 改动文件清单

### 后端
- `backend/api/auth/email_avatar.py`（新增）：纯数字 QQ 邮箱确定性直链派生、Gravatar SHA-256 `d=404` URL 构造、短超时 `HEAD` 探测（跳过保留测试域名）、`resolve_email_avatar_url_async` 编排；
- `backend/api/auth/user.py`：`_create_user_sync` 增加可选 `avatar_url: Optional[str] = None` 并自动派生已验证 QQ 头像（空值保留 `NULL`）；新增 `_adopt_email_avatar_if_unset_sync` 与 `_update_user_avatar_url_sync`；
- `backend/api/auth/schema.py`：`init_auth_tables_sync` 幂等回填存量 `avatar_url IS NULL` 的已验证 QQ 邮箱用户；
- `backend/api/auth/oauth.py`：`_create_oauth_user_sync` 在 OAuth 无头像且邮箱已验证时回退 `derive_email_avatar_url`；
- `backend/api/auth/routes.py`：`_public_user_payload` 严格遵守三态契约；`register_user` / `bind_email` 接入 `resolve_email_avatar_url_async`；`login_user` / `get_current_user` 懒采用 QQ 头像；新增 `POST /api/auth/sync-email-avatar`；
- `backend/api/auth/__init__.py`：导出 `derive_email_avatar_url`、`build_gravatar_avatar_url`、`resolve_email_avatar_url_async`；
- `backend/tests/test_email_avatar.py`（新增）：24 项回归测试（纯函数/探测/DB 三态契约/迁移回填/显式同步与角色拦截）。

### 前端
- `frontend/src/api/backend/authEndpoints.ts` & `frontend/src/api/backend/auth.ts`：新增 `apiAuthSyncEmailAvatar`；
- `frontend/src/domains/common/user/composables/useAccountPreferences.ts`：新增 `emailAvatarSyncing` 与 `handleSyncEmailAvatar`；
- `frontend/src/domains/common/user/components/FloatingAccountPanel.ts` & `FloatingAccountPanel.vue`：透传同步状态与事件给 `PreferencesTab`；
- `frontend/src/domains/common/user/components/tabs/PreferencesTab.ts` & `PreferencesTab.vue`：补齐 `referrerpolicy="no-referrer"` 与 `@error` 隐藏回退；在注册用户已验证邮箱且当前无外部头像时提供「同步邮箱头像」按钮（含 `@media (pointer: coarse)` 40px 触屏热区）；
- `frontend/src/locales/zh-CN/account.ts`、`en-US/account.ts`、`core/zh-CN.ts`、`core/en-US.ts`：更新外部头像文案并补齐同步按钮及提示 key。

### 文档
- `Docs/Guide/backend-structure.md`：登记 `email_avatar.py` 与 `test_email_avatar.py`；
- `Docs/LLM_record/26-12/2026-12-23/2026-12-23-email-avatar-auto-resolve.md`（本日志）。

## 实测验证结果

### Automated Verified（Agent 已执行）
- 仓库门禁全部通过（exit 0）：
  - `python Scripts/CheckStructureTree.py --quiet`：920/920 漏登记 0、幽灵 0
  - `python Scripts/CheckDocumentation.py --quiet`：后端 145/145 漏登记 0、幽灵 0；TODO 46 漏索引 0
  - `python Scripts/CheckConfigRegistry.py -q`：通过（无新增配置 key）
  - `python Scripts/CheckDomainDeps.py frontend/src`：TOTAL 0
  - `python Scripts/CheckVueParadigm.py frontend/src`：89 个范式化组件全部通过
  - `python Scripts/CheckUiConventions.py`：硬错误 0，4 项棘轮均持平基线（0/0/12/606）
  - `python Scripts/CheckVersionConsistency.py`：OK `V3.7.45`
- 后端：
  - `uv run pytest tests/test_email_avatar.py tests/test_oauth_avatar_url.py -v`：**31 passed, 1 warning in 0.67s**
  - `uv run pytest -q`：**588 passed, 7 warnings, 24 subtests passed in 6.84s**
  - `uv run python scripts/check_app_import.py`：`import app` 通过，路由断言通过（共 141 条，无 `/proxy/*` 与 `/tiles/*` 瓦片中转）
- 前端：
  - `npm run typecheck`：exit 0
  - `npx eslint src --max-warnings=0`：exit 0
  - `npx vitest run`：**141 passed (141) · 988 passed (988)**（8.72s）
  - `npm run build`：exit 0（built in 10.52s）
- HF Space 平台红线扫描（Python 正则对齐 `Force_command.md` §5.2）：本次涉及目录仅命中已知误报 `maxRayDistance`（`cesium-module-1.ts`）；`deploy/.env` 基线 `ENV-BASELINE-CLEAN`。

### Needs Real-Device / Manual Verification（待用户确认）
- 真实浏览器访问已登录的 `347194337@qq.com` 账号，确认 `q1.qlogo.cn` 头像在账号浮标、面板头部及偏好设置预览中正常加载，且切回预设头像并刷新后不会被重置；
- 在偏好设置页点击「同步邮箱头像」，确认可重新恢复 QQ 头像；
- 真实网络环境下验证已绑定 Gravatar 的非 QQ 邮箱注册/同步是否能正确探测命中（若服务器所在网络访问 `www.gravatar.com` 超时，将静默回退为 `NULL` 不阻塞流程）。

## 遗留与风险

- QQ `q1.qlogo.cn` 属腾讯非官方稳定公开接口，若未来腾讯变更策略或返回默认企鹅图，前端 `FloatingAccountPanel` 与 `PreferencesTab` 已具备 `referrerpolicy="no-referrer"` 与 `@error` 自动回退能力；
- 海外/HF Space 或国内网络访问 `www.gravatar.com` 存在偶发延迟，已限制 `HEAD` 探测超时 2.0s 且异常静默吞没，不会拖慢或阻断注册流程。

---

## 补充需求与方案更新（GitHub 登录头像优先级与随机兜底）

### 需求目标与验收标准
针对通过 GitHub 登录（或已绑定 GitHub）的用户，确立三级头像优先级：**纯数字 QQ 邮箱头像 > GitHub 头像 > 随机系统预设头像（0–11 共 12 套）**。

1. GitHub 登录/自动注册时，若主已验证邮箱为纯数字 `@qq.com`，`users.avatar_url` 优先写入 QQ 头像 `https://q1.qlogo.cn/g?b=qq&nk=<qq>&s=640`，而 `oauth_accounts.avatar_url` 仍保留 GitHub 原始头像 URL；
2. 存量已绑定 GitHub 且 `users.avatar_url` 为 `avatars*.githubusercontent.com` 的已验证 QQ 邮箱用户，在 `init_auth_tables_sync` 启动迁移、GitHub 重登及邮箱登录/`/me` 时自动升级为 QQ 头像（使用 `WHERE id = ? AND avatar_url = ?` 原子条件，绝不覆盖 `''` 显式放弃态及 Google/HF/Gravatar/自定义头像）；
3. `POST` / `GET` 返回的用户对象中，`user.avatar_url` 始终按优先级输出，`user.avatar_fallback_url` 在主头像为 QQ 且用户绑定了 GitHub 账号时携带 GitHub 原始头像 URL（`avatar_url == ''` 显式放弃态下为空串），保持 `_public_user_payload` 纯函数无隐藏 DB 查询；
4. 前端 `FloatingAccountPanel` 与 `PreferencesTab` 支持三级加载失败回退：**QQ 头像 → GitHub 兜底头像 → 预设系统头像**；
5. `_create_oauth_user_sync` 不再硬编码 `avatar_index = 0`，改为 `secrets.randbelow(MAX_AVATAR_INDEX + 1)` 随机分配 0–11 之一作为最终稳定兜底（Google / Hugging Face 同步受益，且保留 Google / HF 原头像优先级高于 QQ，仅在无 provider 头像时回落 QQ）；
6. 严格维持 `users.avatar_url == ''` 显式放弃态不被任何自动流程覆盖。

### 影响模块
- `backend/api/auth/email_avatar.py`：新增 `is_github_avatar_url`（精确匹配 `avatars\d*\.githubusercontent\.com`）；
- `backend/api/auth/user.py`：`_adopt_email_avatar_if_unset_sync` 增加可选 `replace_if_github_url`，原子支持从 GitHub 头像升级至 QQ 头像；
- `backend/api/auth/schema.py`：`init_auth_tables_sync` 回填查询扩展至 `avatar_url IS NULL OR avatar_url != ''`，对 `NULL` 或命中 `is_github_avatar_url` 的已验证 QQ 用户升级至 QQ 头像；
- `backend/api/auth/oauth.py`：新增 `_resolve_oauth_user_avatar_url`、`get_github_avatar_url_sync`；`_create_oauth_user_sync` 使用 `secrets.randbelow(MAX_AVATAR_INDEX + 1)` 随机分配 `avatar_index`；`_adopt_oauth_avatar_if_unset_sync` 接入 QQ > GitHub 优先级；
- `backend/api/auth/routes.py`：`_public_user_payload` 增加 `fallback_avatar_url` 入参与输出；新增 `_resolve_user_avatar_fallback_sync` 在 `_build_login_response` / `get_current_user` / `sync_email_avatar` / `change_display_name` 注入 GitHub 兜底头像；`login_user` 与 `get_current_user` 懒升级存量 GitHub QQ 用户；
- `backend/api/auth/__init__.py`：导出 `is_github_avatar_url`；
- `frontend/src/domains/common/user/composables/useAccountPreferences.ts` & `components/FloatingAccountPanel.ts` & `components/tabs/PreferencesTab.{ts,vue}`：接入 `avatar_fallback_url` 二级回退状态与 `@error` 链式降级；
- `backend/tests/test_email_avatar.py`：覆盖 `is_github_avatar_url`、GitHub 新建/重登/绑定 QQ 优先、随机 `avatar_index`、存量 GitHub 升级与 Google/HF/opt-out 保护、`avatar_fallback_url` 输出契约。

### 补充需求验证结果（GitHub 优先级与随机兜底）

#### Automated Verified（Agent 已执行）
- 仓库一致性门禁全部通过（exit 0）：
  - `CheckStructureTree.py --quiet`：920/920 漏登记 0、幽灵 0
  - `CheckDocumentation.py --quiet`：后端 145/145 漏登记 0、幽灵 0；TODO 46 漏索引 0
  - `CheckConfigRegistry.py -q`：通过（无新增配置 key）
  - `CheckDomainDeps.py frontend/src`：TOTAL 0
  - `CheckVueParadigm.py frontend/src`：89 个范式化组件全部通过
  - `CheckUiConventions.py`：硬错误 0，4 项棘轮均持平基线（0/0/12/606）
  - `CheckVersionConsistency.py`：OK `V3.7.45`
- 后端：
  - `uv run pytest tests/test_email_avatar.py tests/test_oauth_avatar_url.py tests/test_oauth_bind_ticket.py -v`：**48 passed, 1 warning in 0.78s**
  - `uv run pytest -q`：**600 passed, 7 warnings, 24 subtests passed in 6.09s**
  - `uv run python scripts/check_app_import.py`：`import app` 通过，路由断言通过（共 141 条，无 `/proxy/*` 与 `/tiles/*` 瓦片中转）
- 前端：
  - `npm run typecheck`：exit 0
  - `npx eslint src --max-warnings=0`：exit 0
  - `npx vitest run`：**141 passed (141) · 988 passed (988)**（8.00s）
  - `npm run build`：exit 0（built in 8.13s）
- HF Space 平台红线自查：`REDLINE-CLEAN`、`ENV-BASELINE-CLEAN`。

#### Needs Real-Device / Manual Verification（待用户确认）
- 真实浏览器使用绑定纯数字 `@qq.com` 邮箱的 GitHub 账号登录，确认优先展示 QQ 头像，且当 QQ 图片加载失败（如屏蔽 `q1.qlogo.cn`）时依次降级为 GitHub 头像、预设头像；
- 新建 GitHub OAuth 账号时确认 `avatar_index` 从 0–11 随机分配，且切换到预设头像（`avatar_url = ''`）后再用 GitHub 登录不会被覆盖；
- 验证 Google / Hugging Face 绑定 QQ 邮箱时仍保留各自 provider 原头像。

---

## 综合优化：Gravatar 使用时机与统一头像优先级收口

### 现状问题
1. **缺少探测缓存**：每次 `probe_gravatar_avatar_url` 都直连 `www.gravatar.com`，无正/负结果缓存，无 `use_cache=False` 刷新开关；
2. **低频路径覆盖不全**：
   - OAuth 登录（GitHub/Google/HF）在 provider 无头像且邮箱为非 QQ 时未异步探测 Gravatar；
   - 存量 `avatar_url IS NULL` 的非 QQ 邮箱用户登录时未探测 Gravatar；
   - `bind_email` 若用户已有 GitHub 头像会白白探测 Gravatar（违反 GitHub > Gravatar），且绑定 QQ 邮箱时未传 `replace_if_url` 升级 GitHub 头像；
3. **优先级未完全收口**：
   - `user` 若先靠 Gravatar 获得头像，后续绑定/登录 GitHub（或 Google/HF）时未被升级（违反 OAuth Provider > Gravatar）；
   - `_resolve_user_avatar_fallback_sync` 仅在主头像为 QQ 时提供 GitHub 兜底，未覆盖 Gravatar 加载失败的场景；
   - `login_user` 与 `get_current_user` 存在重复的头像升级代码。

### 统一优先级矩阵（单源契约）
| 优先级 | 来源 | 触发时机 | 网络开销 |
|:---:|---|---|---|
| 0 | 用户显式预设头像（`avatar_url = ''`） | 用户在偏好设置点击保存头像 | 无（所有自动路径均不覆盖，仅显式同步可替换） |
| 1 | 纯数字 QQ 邮箱头像 | 注册 / 绑邮 / 邮箱及 OAuth 登录 / `/me` / 启动迁移 / 显式同步 | 零网络（可替换 `NULL`、`GitHub`、`Gravatar`） |
| 2 | OAuth Provider 头像（Google / HF > QQ > GitHub > Gravatar） | OAuth 注册 / 重登 / 绑定 | 零网络（可替换 `NULL`、`Gravatar`） |
| 3 | Gravatar（SHA-256 + `d=404` `HEAD`） | **仅低频事件**：注册、绑邮（`avatar_url IS NULL`）、邮箱登录（`avatar_url IS NULL`）、OAuth 登录（provider 无头像且非 QQ）、显式同步（`use_cache=False`） | 2.0s 短超时 + 有界 LRU TTL 缓存（命中 24h / 404 1h / 网络异常 5m，上限 512，**`/me` 与启动迁移零网络**） |
| 4 | 12 套系统预设头像（`0..11`） | 新建 OAuth 随机 `secrets.randbelow(12)`；邮箱注册取表单选择；浏览器 `@error` 最终兜底 | 无 |

### 计划改动文件
- `backend/api/auth/email_avatar.py`：新增 `is_gravatar_avatar_url`、有界线程安全 TTL 缓存（以 SHA-256 为键不存明文邮箱）、`use_cache` 开关与 `clear_gravatar_probe_cache`；
- `backend/api/auth/user.py`：`_adopt_email_avatar_if_unset_sync` 参数收敛为 `replace_if_url`（仅允许替换 GitHub 或 Gravatar URL）；
- `backend/api/auth/schema.py`：启动回填同步支持 `Gravatar → QQ` 升级（零网络）；
- `backend/api/auth/oauth.py`：新增 `enrich_oauth_profile_avatar_async`（仅无 provider 头像且非 QQ 已验证邮箱时探测 Gravatar）；`_resolve_oauth_user_avatar_url` 支持回落 `email_avatar_url`；`_adopt_oauth_avatar_if_unset_sync` 支持 `Gravatar → QQ / OAuth Provider` 升级；`resolve_oauth_login_user_sync` 同步刷新 `oauth_accounts.avatar_url` 避免二级兜底滞后；
- `backend/api/auth/routes.py`：抽离 `_ensure_email_avatar_async` 统一收口 `login_user`（允许 Gravatar）、`get_current_user`（禁 Gravatar）、`bind_email`（允许 Gravatar）；OAuth 登录与 Google One Tap 接入 `enrich_oauth_profile_avatar_async`；`sync_email_avatar` 使用 `use_cache=False` 强制刷新；`_resolve_user_avatar_fallback_sync` 在 QQ 或 Gravatar 主头像下均附带已绑定 GitHub 兜底；
- `backend/api/auth/__init__.py`：导出 `is_gravatar_avatar_url`；
- `backend/tests/test_email_avatar.py` & `Docs/Guide/backend-structure.md`：补充缓存/TTL/异常短缓存/Gravatar→GitHub 升级/OAuth 无头像回落 Gravatar/bind_email 不冗余探测/Gravatar 失败回退 GitHub 等测试与注释。

### 综合优化验证结果

#### Automated Verified（Agent 已执行）
- 仓库一致性门禁全部通过（exit 0）：
  - `CheckStructureTree.py --quiet`：920/920 漏登记 0、幽灵 0
  - `CheckDocumentation.py --quiet`：后端 145/145 漏登记 0、幽灵 0；TODO 46 漏索引 0
  - `CheckConfigRegistry.py -q`：通过（无新增配置 key）
  - `CheckDomainDeps.py frontend/src`：TOTAL 0
  - `CheckVueParadigm.py frontend/src`：89 个范式化组件全部通过
  - `CheckUiConventions.py`：硬错误 0，4 项棘轮均持平基线（0/0/12/606）
  - `CheckVersionConsistency.py`：OK `V3.7.45`
- 后端（在 `resolve_oauth_login_user_sync` 修复 `oauth_accounts.avatar_url` 刷新后复跑）：
  - `uv run pytest tests/test_email_avatar.py tests/test_oauth_avatar_url.py tests/test_oauth_bind_ticket.py -v`：**57 passed, 1 warning in 0.86s**
  - `uv run pytest -q`：**609 passed, 7 warnings, 24 subtests passed in 6.11s**
  - `uv run python scripts/check_app_import.py`：`import app` 通过，路由断言通过（共 141 条，无 `/proxy/*` 与 `/tiles/*` 瓦片中转）
- HF Space 平台红线自查：`REDLINE-CLEAN`、`ENV-BASELINE-CLEAN`。
- 前端本轮未改动（上一轮 `typecheck` / `eslint` / `vitest 988/988` / `build` 已全绿）。

#### 实施中发现并修正的问题
- 单测 `test_oauth_enrich_and_gravatar_upgrade_priority` 捕获：`resolve_oauth_login_user_sync` 命中已绑定账号时未同步刷新 `oauth_accounts.avatar_url`，导致首次无头像、重登有头像时二级兜底为空；已补齐非空变更时更新 `oauth_accounts.avatar_url` 与 `updated_at` 并复跑全绿。
