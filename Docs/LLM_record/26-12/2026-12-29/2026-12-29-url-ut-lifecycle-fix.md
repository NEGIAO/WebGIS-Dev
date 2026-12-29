# 2026-12-29 URL `ut` 参数全生命周期修复

- **日期与时间**：2026-12-29 18:32
- **任务等级**：L2（Bug 修复：URL `ut` 参数丢失、串身份残留与多端/分享同步缺口）
- **选定方向**：方案 A（保留 `ut` 身份标签用于访问统计分组，彻底修复写入、路由跳转、纠偏与游客复用全链路）

## 任务目标与验收标准

1. **登录后不丢失**：任意登录出口（账密登录、游客一键登录、OAuth 回调、旧账绑邮、Google One Tap、已登录访 `/register` 重定向）进入 `/home` 后，地址栏 hash 稳定携带当前真实身份对应的 `ut`（`admin` / `guest_<no>` / `registered_<display_name>`）。
2. **杜绝串身份残留**：未登录/过期访问 `#/home?ut=admin` 跳转 `/register?redirect=...` 时剥离旧 `ut`；换号登录后、刷新 `/home` 或经 `/api/auth/me` 校验后，若 URL 上存在伪造或旧账号的 `ut`，自动纠偏为当前真实身份标签。
3. **分享模式与跨标签页游客闭环**：`?s=1` 进入 `/home` 时（无论首次签发还是复用 `localStorage` 中已有 `guestToken`）均能写入正确 `ut=guest_<no>`；令牌清空/轮换时同步清除缓存的游客快照。
4. **纯函数与非主页护栏**：`buildUserTypeTag` 正确处理 `null`/`{}`、`visitor` 与非空 `guest_uid`；`syncUserRoleToUrl` 仅作用于 `/home`、幂等且经 `sanitizeUrlParams` 清洗；`FloatingAccountPanel.mergeUserPatch` 游客分支同步写回 URL 与游客快照。
5. **契约与预算不退化**：通过 `typecheck`、`eslint --max-warnings=0`、`vitest run`、`npm run build`、`CheckBundleBudget.py` 及全部仓库一致性门禁；不改变 `ut`「仅供统计分组、不参与鉴权」的安全边界。

## 根因与影响模块分析

1. **5 个登录出口在旧路由写 `ut`，随后被跳转覆盖**：`RegisterView.ts`、`OAuthCallbackView.ts`、`useAuthVerificationFlows.ts`、`useGoogleOneTapAuth.ts` 在 `/register` 或 `/oauth/callback` 上先调用 `commitLoginSession` → `syncUserRoleToUrl`（写到了旧路由），紧接着 `router.replace(resolveRedirectTarget())` 切往 `/home` 直接冲掉 `ut`。V3.7.63 将 `HomeView.vue` 的 `FloatingAccountPanel` 改为懒挂载后，此前 `onMounted` 无条件 `syncCurrentUser()` 带来的隐性补写兜底消失，Bug 彻底暴露。
2. **`?redirect=` 原样透传旧/伪造 `ut=admin`**：`router/index.ts` 三处重定向把带 `ut` 的 `to.fullPath` 原样塞入 `redirect`；`injectPositionCodeToPath` 也保留该 `ut`，导致非管理员登录回跳后继承 `ut=admin`。
3. **直达/刷新/OAuth 绑回路径未同步或纠偏 `ut`**：直接访问 `/home`、F5 刷新、落地页跳 `/home`、OAuth 绑定回调 `router.replace({ name: 'home' })` 以及 `useAuthStore.ensureValidSession()` 校验 `/api/auth/me` 后均未同步或纠偏 `ut`。
4. **分享模式（`?s=1`）时序与跨标签复用缺口**：`beforeEach` 提交导航前写 `ut` 会被后续路由提交覆盖；且当 `localStorage.webgis_guest_token` 已存在时 `ensureGuestSession` 短路返回 `{ token, user: null }`，新标签页无 `sessionStorage` 游客快照，无法写 `ut`。
5. **边界与分支遗漏**：
   - `FloatingAccountPanel.mergeUserPatch` 的游客 `else` 分支未调 `syncUserRoleToUrl`，也未持久化游客 user 快照；
   - `buildUserTypeTag` 对 `null`/`{}` 返回 `'registered'`，对 `role='visitor'` 或空 role 但有非空 `guest_uid` 落入 `registered` 分支；
   - `syncUserRoleToUrl` 未限制仅 `/home` 写入、未做幂等判断，也未调用 `sanitizeUrlParams`。

**受影响模块**：
- `frontend/src/domains/common/user/services/guestTokenStore.ts`
- `frontend/src/domains/common/user/services/auth.ts`
- `frontend/src/domains/common/user/services/guestIdentity.ts`
- `frontend/src/domains/common/user/stores/useAuthStore.ts`
- `frontend/src/router/index.ts`
- `frontend/src/main.ts`
- `frontend/src/domains/common/user/components/FloatingAccountPanel.ts`
- 单测：`frontend/tests/url-state/shareModeQueryNav.test.ts`、新增 `frontend/tests/auth/urlUtLifecycle.test.ts`

## 方案对比与选定方案

| 方案 | 说明 | 取舍 |
|---|---|---|
| A（选定）保留 `ut` 并修复全生命周期 | 剥离重定向旧 `ut` + 限制仅 `/home` 写入 + `localStorage` 伴随存游客 user（随 token 清理/轮换同步失效）+ `afterEach`/`AUTH_CHANGED`/守卫/`ensureValidSession`/`mergeUserPatch` 全口纠偏 | 完整保留统计分组，彻底修复丢失与串身份；入口增量控制在包预算容差内 |
| B 管理员脱敏 | 隐藏或替换 `ut=admin` | 用户明确选定 A，且不改变现有统计口径 |
| C 移除 `ut` | 全站删除并清理 URL 中 `ut` | 用户明确选定 A |

## 设计细节

1. `guestTokenStore.ts`：新增 `webgis_guest_user`（`getStoredGuestUser` / `setStoredGuestUser`），`setGuestToken` 在清空或轮换 token 时同步删除旧游客 user。
2. `auth.ts`：`buildUserTypeTag` 收敛空对象返回 `''` 并对齐 `isGuestSession` 游客判据；`syncUserRoleToUrl` 仅在 `/home` 写入、值相等时直接返回、经 `sanitizeUrlParams` 清洗并回传 boolean；`injectPositionCodeToPath` 恒定剥离旧 `ut`，仅目标为 `/home` 且存在当前会话 user 时写入当前 `ut`。
3. `guestIdentity.ts`：`ensureGuestSession` 复用现有 token 时优先从 `sessionStorage`（游客态）或 `localStorage`（`getStoredGuestUser`）恢复 user 并同步 `ut`；新签发时同步写入 `setStoredGuestUser(user)`。
4. `useAuthStore.ts`：`ensureValidSession()` 校验完成后若 `user.value` 存在则调 `syncUserRoleToUrl(user.value)` 纠偏。
5. `router/index.ts`：新增 `stripUtFromPath`，3 处重定向到 `/register` 时剥离旧 `ut`；已登录用户访问 `/register` 重定向回 `/home` 时携带当前 `ut`。
6. `main.ts`：新增 `syncHomeUserRoleToUrl()`（复用已导入模块，零新增静态依赖），在 `router.afterEach`（`to.path === '/home'`）与 `AUTH_CHANGED_EVENT`（当前路由为 `/home`）触发；无 user 快照但存在 guest token 时先读 `getStoredGuestUser()`，缺失则单飞调用 `apiAuthMe({ silent: true })` 回填并同步 `ut`。
7. `FloatingAccountPanel.ts`：`mergeUserPatch` 游客分支补写 `setStoredGuestUser`（仅在持有 guest token 时）与 `syncUserRoleToUrl(merged)`。

## 改动文件清单

- `frontend/src/domains/common/user/services/guestTokenStore.ts`：新增 `webgis_guest_user`（`getStoredGuestUser` / `setStoredGuestUser`）；`setGuestToken` 在清空或轮换 token 时同步删除旧游客快照。
- `frontend/src/domains/common/user/services/auth.ts`：`buildUserTypeTag` 对空对象/`null`/`undefined` 返回 `''` 并对齐 `visitor` / 非空 `guest_uid` 游客判据；`syncUserRoleToUrl` 仅在 `/home` 写入、值一致时跳过、调用 `sanitizeUrlParams` 并返回 `boolean`；`injectPositionCodeToPath` 恒定剥离旧 `ut`，仅目标为 `/home` 且存在当前会话 user 时补写当前 `ut`。
- `frontend/src/domains/common/user/services/guestIdentity.ts`：`ensureGuestSession` 新签发时落 `setStoredGuestUser(user)`；复用已有 `guestToken` 时优先从 `sessionStorage` 游客快照或 `localStorage` 缓存恢复 user 并纠偏 URL `ut`。
- `frontend/src/domains/common/user/stores/useAuthStore.ts`：`ensureValidSession()` 校验 `/api/auth/me` 成功后调用 `syncUserRoleToUrl(user.value)` 纠偏。
- `frontend/src/router/index.ts`：新增 `stripUtFromPath`，3 处重定向到 `/register` 均剥离旧 `ut`；已登录访问 `/register` 重定向回 `/home` 时携带当前 `ut`。
- `frontend/src/main.ts`：新增 `syncHomeUserRoleToUrl()`（零新增静态依赖），在 `router.afterEach`（`to.path === '/home'`）与 `AUTH_CHANGED_EVENT`（当前路由为 `/home`）触发；无 user 但有 `guestToken` 时优先读 `getStoredGuestUser()`，缺失则单飞调用 `apiAuthMe({ silent: true })` 回填并同步 `ut`。
- `frontend/src/domains/common/user/components/FloatingAccountPanel.ts`：`mergeUserPatch` 游客分支补写 `setStoredGuestUser`（仅在持有 `guestToken` 时）并调用 `syncUserRoleToUrl(merged)`。
- `frontend/tests/url-state/shareModeQueryNav.test.ts`：补充 `buildUserTypeTag` mock 与 3 条 `ut` 重定向回归用例（11/11 通过）。
- `frontend/tests/auth/urlUtLifecycle.test.ts`：新增 7 条全生命周期单元测试（7/7 通过）。
- `Docs/Guide/frontend-structure.md`：末尾补充本次回归测试登记。

## 实测验证结果

### Agent 已执行

| 检查 | 结果 |
|---|---|
| `cd frontend; npm run typecheck` | 通过（`vue-tsc --noEmit`，退出码 0，0 错误） |
| `cd frontend; npx eslint src --max-warnings=0` | 通过（退出码 0，0 警告 0 错误） |
| `cd frontend; npx vitest run` | 通过（`212 passed (212)` 文件，`1454 passed (1454)` 用例，耗时 `14.87s`；含 `urlUtLifecycle.test.ts` 7/7、`shareModeQueryNav.test.ts` 11/11、`quotaSnapshotCache.test.ts` 7/7、`startupRequestDedup.test.ts` 3/3） |
| `cd frontend; npm run build` | 通过（`✓ built in 13.29s`） |
| `python Scripts/CheckBundleBudget.py` | `PASS`（`entry_closure_gzip_kb` 82.21 / 基线 83.96 `-1.75`；`entry_js_gzip_kb` 81.58 / 83.33；`landing_view_closure_gzip_kb` 110.94 / 113.18；`home_view_closure_gzip_kb` 515.62 / 577.31；`cesium_container_closure_gzip_kb` 712.98 / 833.84） |
| `CheckStructureTree.py --quiet` | 通过（退出码 0，1093/1093 零漂移） |
| `CheckDocumentation.py --quiet` | 通过（退出码 0，后端 208/208，TODO 47/47） |
| `CheckConfigRegistry.py -q` | 通过（退出码 0） |
| `CheckDomainDeps.py frontend/src` | 通过（退出码 0，TOTAL: 0） |
| `CheckVueParadigm.py frontend/src` | 通过（退出码 0，92 个范式化组件全过） |
| `CheckUiConventions.py` | 通过（退出码 0，无退化） |
| `CheckVersionConsistency.py` | 通过（退出码 0，V3.7.63） |
| `CheckArchGuardrails.py --quiet` | 通过（退出码 0，FE/BE SCC=0） |

### 待用户实机验证

1. 管理员 / 注册用户 / 游客登录后进入 `/home`，确认地址栏 hash 保留正确 `ut` 且刷新、拖动地图、2D/3D 切换不丢失。
2. 未登录访问 `#/home?ut=admin&lng=116`，跳转登录页时 `redirect` 不含 `ut=admin`；使用普通账号/游客登录后地址栏纠偏为真实身份 `ut`。
3. 分享链接 `#/home?s=1` 新开标签页复用游客 token 时，地址栏仍显示 `ut=guest_<no>`；点击分享按钮复制出的链接仍不含 `ut`。

## 遗留与风险

- `ut` 设计边界保持不变：位于 URL hash，可被客户端手工伪造，**仅用于访问统计分组与人工排查，不参与前后端鉴权**；管理员直接复制 URL、截屏或公开只读的 51.la 统计页仍可能出现 `ut=admin` 字符串（如未来需要脱敏可切到方案 B/C）。
- 存量历史浏览器若仅有 `webgis_guest_token` 而尚无 `webgis_guest_user`，首次进 `/home` 会发一次静默单飞 `GET /api/auth/me` 回填并落盘；之后跨标签页复用零请求。
- 本次改动仅在前端，未触及 `backend/`、`deploy/` 与配置登记项，未执行 `git push`。
