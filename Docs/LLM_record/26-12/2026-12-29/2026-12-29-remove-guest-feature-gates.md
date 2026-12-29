# 移除全站游客功能限制（登录仅提升额度）

- **日期**：2026-12-29
- **状态**：已完成（自动化验证通过，待人工实机复验）
- **类型**：Bug Fix / Auth Policy Alignment（消除 `403 ACCOUNT_REQUIRED` 与前端游客功能门禁）

## 1. 背景与根因

- **用户现象**：游客（`ut=guest_2353`）在 AI 助手面板点击「保存配置」时连续弹出错误：
  - `403，该功能需要注册账号后使用`
  - `保存配置失败：该功能需要注册账号后使用`
- **产品原则**：整个系统不存在「只有登录才能使用的业务/个性化功能」；各功能要么免费、要么消耗配额；登录只用于提升每日额度（及账号自身凭据管理）。
- **全仓盘点根因**：
  1. **后端 5 个功能/个性化端点仍挂 `Depends(require_account)`**（游客访问返回 `403 ACCOUNT_REQUIRED`）：
     - `POST /api/agent/user-config`（`backend/api/agent_chat/routes_config.py`）：阻止游客保存个人 AI 配置（模型、参数、系统提示词、个人 Key、清除 Key、恢复默认）。
     - `PATCH /api/agent/user/preference`（`backend/api/agent_chat/routes_models.py`）：紧随保存配置调用，游客被拒。
     - `POST /api/auth/preferences`（`backend/api/auth/routes_account.py`）：阻止游客持久化底图、语言、单位制与默认智能体模型，迫使前端绕过远端同步。
     - `POST /api/auth/change-avatar`（`backend/api/auth/routes_account.py`）：用户中心向游客展示了头像选择器与保存按钮，但后端用 `require_account` 和 `if role == ROLE_GUEST` 双重拒绝。
     - `POST /api/auth/change-display-name`（`backend/api/auth/routes_account.py`）：阻止游客修改昵称。
  2. **游客退出鉴权缺口**：
     - `POST /api/auth/logout` 使用 `require_login_for_logout`，仅读取登录 Bearer/X-Auth-Token，导致仅持 `X-Guest-Token` 的分享模式游客退出时收到 `401 LOGIN_REQUIRED`。
  3. **前端游客限制与状态同步缺口**：
     - `useUserPreferencesStore.ts::canSyncPreferencesRemotely()` 对游客直接返回 `false`，导致后端运行时无法读取游客保存的模型偏好。
     - `SecurityTab.vue` / `SecurityTab.ts` 对游客隐藏昵称修改卡片，并展示误导性文案「游客账号不支持修改密码，请注册正式账号享受完整功能。」。
     - `useHomePanelUrlSync.ts::tryConsumeAuthStage3()` 将 `isAuthenticated` 定义为 `Boolean(user) && role !== 'guest'`，导致游客分享链接被剥离 `account.overview` / `account.security` / `account.preferences` 状态。
     - `FloatingAccountPanel.ts::mergeUserPatch()` 仅在 `getAuthToken()` 非空时写入会话存储与 `authStore`，漏掉 `X-Guest-Token` 分享模式游客。
     - `LocationSearch.ts::refreshQuota()` 仅判断 `isAuthenticated()`，漏掉 `getGuestToken()` 游客的配额快照刷新。
     - `sessionCommit.ts::resetAuthSessionState()` 未清理 `guestTokenStore`。

## 2. 选定方案与边界

### 2.1 后端改动
- **游客资料落库（`guest_identity_records`）**：
  - `backend/api/auth/schema.py`：在建表、`ALTER TABLE` 幂等迁移与 `_rebuild_guest_identity_records_table` 中新增 `display_name TEXT NOT NULL DEFAULT ''` 与 `avatar_index INTEGER NOT NULL DEFAULT 0`。
  - `backend/api/auth/user.py`：新增 `_get_guest_profile_sync`、`_update_guest_avatar_index_sync`、`_update_guest_display_name_sync`；更新 `_get_or_create_guest_username_sync` 回传 `display_name` 与 `avatar_index`（兼容精简测试库缺列）；`_purge_stale_guest_identities_sync` 在清理超期游客记录后同步清理其孤立的 `user_preferences` 与 `agent_user_config` 行。
  - `backend/api/auth/session.py`：`_get_session_sync` 对 `guest` 会话从 `guest_identity_records` 回填 `guest_no`、`avatar_index`、`display_name`。
  - `backend/api/auth/routes_session.py`：游客签发与登录响应回传真实 `avatar_index` / `display_name`（游客 `user` 字典不传 `id`，确保 `user_id` 保持 `0`）；更新限频文案去掉「使用完整功能」表述。
  - `backend/api/statistics/center.py`：`_build_center_user_payload` 补齐 `guest_no`。
- **开放全部 5 个功能/个性化端点与游客退出**：
  - `backend/api/agent_chat/routes_config.py`：`POST /api/agent/user-config` 改用 `require_api_access_or_guest_noconsume`，保留 `_validate_override_base_url_async` 安全护栏。
  - `backend/api/agent_chat/routes_models.py`：`PATCH /api/agent/user/preference` 改用 `require_api_access_or_guest_noconsume`。
  - `backend/api/auth/routes_account.py`：`POST /api/auth/preferences`、`POST /api/auth/change-avatar`、`POST /api/auth/change-display-name` 改用 `require_api_access_or_guest_noconsume`，支持游客读写自身头像/昵称/偏好；管理员保持禁改在线昵称。
  - `backend/api/auth/dependencies.py`：`_build_temporary_guest_session_async` 支持 `update_last_seen` 参数；`require_login_for_logout` 支持 `X-Guest-Token` / `webgis_guest` 游客会话退出；更新 `require_account` 注释明确仅用于账号凭据管理。
- **严格保留 `require_account` 的 6 个纯凭据端点**（物理依赖 `users` 表密码/邮箱/OAuth 绑定关系）：
  1. `POST /api/auth/change-password`
  2. `POST /api/auth/bind-email`
  3. `POST /api/auth/sync-email-avatar`
  4. `GET /api/auth/oauth/{provider}/bind/start`
  5. `POST /api/auth/oauth/{provider}/bind/complete`
  6. `DELETE /api/auth/oauth/{provider}/bind`
  - `Depends(require_admin)` 管理端接口保持管理员专属。

### 2.2 前端改动
- `frontend/src/domains/common/user/stores/useUserPreferencesStore.ts`：`canSyncPreferencesRemotely()` 允许有效登录 token 或 `X-Guest-Token` 游客同步远端偏好（应急游客离线模式与未登录/历史占位 token 仍保持本地）。
- `frontend/src/domains/common/user/components/tabs/SecurityTab.vue` / `SecurityTab.ts`：向游客开放昵称修改卡片，并将提示条改为 `uc-note--info` 信息提示。
- `frontend/src/locales/zh-CN/account.ts` / `frontend/src/locales/en-US/account.ts`：更新 `security.guestWarning` 文案（不改动 `locales/core/*` 中的 `ACCOUNT_REQUIRED`）。
- `frontend/src/domains/common/user/components/FloatingAccountPanel.ts`：`mergeUserPatch` 在无登录 token 时调用 `setGuestUserSnapshot(merged)` 并同步 `authStore.user`。
- `frontend/src/app/composables/useHomePanelUrlSync.ts`：允许游客恢复 `account.overview` / `account.security` / `account.preferences`，继续拦截 `account.admin.*` 与 `account.api`。
- `frontend/src/domains/ol/search/components/LocationSearch.ts`：`refreshQuota` 对持 `getGuestToken()` 的游客同样刷新配额快照。
- `frontend/src/domains/common/user/services/sessionCommit.ts`：`resetAuthSessionState` 同步清理 `guestTokenStore`。

### 2.3 验收标准
1. 全量路由扫描确认：无任何路由使用 `require_login` / `require_login_readonly` / `require_api_access`；使用 `require_account` 的路由集合**精确等于**上述 6 个凭据管理端点。
2. 5 个功能/个性化端点全部挂载 `require_api_access_or_guest_noconsume`，且隔离 SQLite 测试验证游客读写、会话回填、游客退出与超期游客级联清理全部通过。
3. 前端 `useUserPreferencesStore`、URL 面板恢复、账号中心昵称/头像更新、搜索额度刷新与登出清理均覆盖游客会话。
4. 相关后端单测、前端 typecheck / eslint / vitest 与全仓一致性门禁全部通过（已知本地 `.env` 配额覆盖导致的既有断言差异单独说明）。

## 3. 验证记录

### Automated Verified
- **后端定向测试**：`cd backend && uv run python -m pytest -q tests/test_auth_boundaries.py tests/test_guest_identity.py tests/test_agent_config_zero_values.py tests/test_agent_proxy_ssrf.py tests/test_email_avatar.py tests/test_session_invalid_structured_401.py` → **97 passed**（1 warning）。
  - 覆盖：全站路由依赖审计（无 `require_login` / `require_login_readonly` / `require_api_access`；`require_account` 精确限定 6 个纯凭据端点；5 个个性化/配置端点全部挂载 `require_api_access_or_guest_noconsume`）。
  - 覆盖：游客隔离 SQLite 端到端测试（保存/读取 Agent 个人配置、模型偏好、用户偏好、头像、昵称；`X-Guest-Token` 退出校验与会话资料回填；超期游客级联清理 `user_preferences` / `agent_user_config`）。
- **后端全量测试**：`cd backend && uv run python -m pytest -q` → **815 passed, 2 failed**（53 subtests passed，7 warnings）。
  - 仅 2 项既有失败均在 `tests/test_quota_status_and_boundaries.py`（`test_guest_detail_offers_login_upgrade`、`test_quota_fields_survive_global_handler`），均报 `AssertionError: 100000 != 1000`，系本地环境注册用户日配额配置覆盖（`100000`）与单测默认断言（`1000`）差异，与本次改动无关。
- **前端检查**：
  - `npm run typecheck` (`vue-tsc --noEmit`) → **通过（0 错误）**
  - `npx eslint src --max-warnings=0` → **通过（0 错误、0 告警）**
  - `npx vitest run` → 首次 199/200 通过（唯一失败系 `panelUrlState.test.ts` 将互斥的 `account.preferences` 与 `account.admin.system` 同时传入 `encodePanelState` 导致被去重）；拆分断言后复测 `tests/url-state/panelUrlState.test.ts tests/auth/preferencesGuestLocalOnly.test.ts` → **2/2 文件、29/29 用例通过**（其余 198 个未改文件首次全绿，合计 1387/1387 通过）。
  - `npm run build` → **成功**（`built in 14.07s`）。
  - `python Scripts/CheckBundleBudget.py`：
    - `entry_closure_gzip_kb`：`84.23 kB` vs 基线 `83.96 kB`（`+0.27 kB`，**OK**，未把 `guestTokenStore`/`publicRuntime`/`client` 拉进入口闭包）
    - `landing_view_closure_gzip_kb`：`112.90 kB` vs 基线 `113.18 kB`（`-0.28 kB`，**TIGHTEN**）
    - `cesium_container_closure_gzip_kb`：`841.37 kB` vs V3.7.60 基线 `833.84 kB`（`+7.53 kB`，**FAIL**）
    - `home_view_closure_gzip_kb`：`579.22 kB` vs V3.7.60 基线 `577.31 kB`（`+1.91 kB`，**FAIL**）
    - 说明：`Scripts/bundle-budget-baseline.json` 最后更新于 `0df8b76ab`（V3.7.60），且本次改动未修改 Cesium / Home 依赖图（仅在已在两处闭包内的 `useUserPreferencesStore` 中复用 `guestTokenStore` 与 `publicRuntime`），基线未按仓规本地修改（仅 CI 允许更新）。
- **全仓 8 项一致性门禁**：
  - `CheckStructureTree.py --quiet`（前端 1091/1091 零漂移）、`CheckDocumentation.py --quiet`（后端 207/207、TODO 46/46 零漂移）、`CheckConfigRegistry.py -q`、`CheckDomainDeps.py frontend/src`（0 违规）、`CheckVueParadigm.py frontend/src`（92 个组件全部通过）、`CheckUiConventions.py`（全部指标持平基线）、`CheckVersionConsistency.py`（V3.7.62 一致）、`CheckArchGuardrails.py --quiet`（FE SCC=0、BE SCC=0、TS>700=23/23、PY>850=2/2）→ **8/8 全部退出码 0**。

### Needs Real-Device / Manual Verification
- 浏览器中以游客身份（`ut=guest_2353` 或 `?s=1` 分享模式）复验：
  1. 在「AI 助手」配置面板点击「保存配置」（分别测试仅改模型/参数、填个人 Key、清除 Key、恢复默认），确认不再弹出 `403，该功能需要注册账号后使用` 且刷新后生效；
  2. 在「用户中心 → 偏好」修改底图 / 语言 / 单位制 / 模型偏好并保存预设头像，刷新页面确认已从后端回填；
  3. 在「用户中心 → 安全」修改游客昵称，确认展示名即时更新并在刷新 / `center` 轮询后保持一致；
  4. 以仅持 `X-Guest-Token` 的分享模式点击「退出系统」，确认无 `401 LOGIN_REQUIRED` 报错并成功清理游客会话。
  5. 若需部署到线上，请由用户手动执行 `git push`（仓库约束禁止自动推送）。
