# 分享模式游客签发死循环修复（V3.7.18）

- **日期与时间**：2026-11-29 14:52
- **任务等级**：L2（Bug 修复，全流程）
- **本次版本**：V3.7.18

## 问题分析

**核心症状**：用户分享的 `#/home?...&s=1` 链接无法以游客身份进入。浏览器实测打开后页面停在原分享 URL，短时间内连续发出 **999+ 次** `POST /api/auth/guest/session`（全部 503），控制台累计 7727 条重试日志；用户侧感受是「链接打不开」。

**根本原因**：

1. **环境前提缺失（配置面）**：本机 `webgis-api` 容器与 `backend/.env`、`backend/.env.local`、`deploy/.env`、`deploy/.env.local` 四份 env 文件均未配置 `GUEST_TOKEN_SECRET`。`POST /api/auth/guest/session` 按 [guest_token.py](../../../../backend/api/auth/guest_token.py) 的设计返回 503 `GUEST_ISSUANCE_DISABLED`。V3.7.18（已并入 V3.7.17 批次）起，签发失败由路由守卫重定向 `/register`，不再匿名放行。
2. **守卫死循环（代码面）**：[router/index.ts](../../../../frontend/src/router/index.ts) 的 `readShareFlagFromRoute()` 在 `to.query.s` 缺失时回退读取 `window.location.hash`。守卫重定向到 `/register` 时，浏览器地址栏仍是旧分享 hash（vue-router 要等导航确认后才更新 URL），于是再次判定 `s=1` → 再签发 → 再 503 → 再重定向，形成无限循环；且该分支未限制 `to.name === 'home'`，`/register` 自身也会反复触发。

**受影响模块**：前端路由守卫（分享模式识别与游客签发入口）、游客身份服务注释语义；后端签发端点行为符合设计，无需改代码。

## 解决方案

| 方案 | 结论 |
|---|---|
| A 移除旧 hash 回退 + 分享模式仅 `/home` 生效 | **选定**：从源头消除误判，保持 V3.7.18「签发失败跳 `/register`」语义 |
| B 后端对匿名请求自动签发 | 否决：V3.7.18 已明确唯一铸造入口，自动签发会绕过限频与 `sessions` 治理 |
| C 仅加请求防抖/去重 | 否决：治标不治本，导航循环仍存在，且会吞掉真实重试 |

**实施步骤**：

1. `readShareFlagFromRoute()` 只读路由 query 与 hash 外层 `location.search`；hash 内参数已由 vue-router 解析进 `route.query`，不再读 `window.location.hash`。
2. 守卫中先计算 `isHomeRoute`，`shareModeEnabled` 仅在 `/home` 生效；移除后续重复声明。
3. 同步 `guestIdentity.ts` 中与 V3.7.18 不符的「静默降级 / 派生兜底」注释与日志文案（代码行为不变）。
4. 更新 README 三处版本、CHANGELOG、本日志；跑类型检查与门禁；浏览器复验 503 场景只跳转一次。
5. `GUEST_TOKEN_SECRET` 属 L3 绝密，按规范**不写入仓库、不在会话中扩散明文**；本地/HF 的配置作为「待用户操作」列出。

## Mermaid

```mermaid
sequenceDiagram
    participant B as 浏览器(?s=1)
    participant R as 路由守卫
    participant G as POST /auth/guest/session
    participant P as sessions 表
    participant L as /register

    B->>R: 进入 /home?s=1
    R->>R: 识别 s=1（仅 home）且无登录 token
    R->>G: 无感签发(device_id)
    alt 签发成功
        G->>P: register_guest_session(token, uid)
        G-->>R: gt1_ token + user
        R-->>B: 放行进入地图
    else 签发失败(503/429/网络)
        G-->>R: 错误
        R->>L: 重定向 /register?redirect=...
        Note over R,L: 新导航中 shareModeEnabled=false<br/>（不再读取旧 hash）→ 不再重试
    end
```

## 修改内容

1. `frontend/src/router/index.ts`
   - `readShareFlagFromRoute()`：删除 `window.location.hash` 回退，只读路由 `query` 与 hash 外层 `location.search`；hash 内参数由 vue-router 解析进 `route.query`，避免重定向期间读到旧分享 URL。
   - `router.beforeEach()`：先计算 `isHomeRoute`，`shareModeEnabled = isHomeRoute && readShareFlagFromRoute(to)`；移除后续重复的 `isHomeRoute` 声明。签到失败仍保持 V3.7.18 的 `/register` 重定向语义。
2. `frontend/src/domains/common/user/services/guestIdentity.ts`
   - 更新与 V3.7.18「无 token 不再匿名放行」不符的顶部说明、`catch` 注释、`injectGuestTokenForShareMode()` 返回值注释与失败日志文案；代码逻辑不变。
3. 文档
   - `README.md`：项目简介、版本演进表首行、页脚三处更新为 V3.7.18；版本演进表补足 3 行（V3.7.18 / V3.7.17 / V3.7.16）。
   - `Docs/Guide/CHANGELOG.md`：顶部新增 V3.7.18 条目。
   - 本日志。

## 修改原因

- 用户分享的 `s=1` 链接无法以游客进入，且实测出现 999+ 次 503 请求风暴；需同时修正环境前提说明与守卫死循环。
- 根因是旧 hash 回退在重定向期间读到过期分享标记，并非 vue-router 解析错误；最小修复应落在「分享模式判定」这一处，而不是给请求加防抖或改后端签发策略。
- 保持 V3.7.18 的唯一铸造入口与 `sessions` 治理不变：签发失败仍跳 `/register`，不恢复匿名放行。

## 影响范围

- 分享模式（`s=1`）路由识别与游客令牌签发入口。
- 已登录用户打开分享链接的路径不变（持有 auth token 时不触发游客签发）。
- 不涉及后端接口契约、数据库结构、底图链路与登录/注册流程。

## 性能指标

未实测（非性能专项）。定性收益：签发失败场景下，单页请求数由 999+ 次（无限重试）收敛为 1 次；控制台不再产生重试风暴，导航可正常完成。

## 测试方案

### Agent 已执行

- 环境前提核实：直接 `curl -X POST http://127.0.0.1:7860/api/auth/guest/session` → `HTTP 503` + `GUEST_ISSUANCE_DISABLED`；容器与四份 env 文件均无 `GUEST_TOKEN_SECRET`。
- 浏览器（chrome-devtools，隔离上下文）打开分享链接：
  - 修复前：页面停在 `#/home?...&s=1`，999+ 次 `POST /api/auth/guest/session [503]`，控制台 7727 条日志。
  - 修复后：仅 1 次 503，URL 变为 `#/register?redirect=/home?...`，无循环；`performance` 统计的签发请求数为 1。
- `npx vue-tsc --noEmit`：0 错误。
- `npx eslint src/router/index.ts src/domains/common/user/services/guestIdentity.ts`：通过。
- `python Scripts/CheckStructureTree.py`：文档条目 771 / 磁盘文件 771，漏登记 0、多余 0。
- `python Scripts/CheckConfigRegistry.py`：7 项全部通过（catalog 161 key，前端 VITE_ 12 个）。
- 平台红线自查：`rg` 扫描仅命中 Cesium 云 shader 的 `maxRayDistance`（`xray` 子串，已知假阳性），无其他禁项；`deploy/.env` 生产基线三条未被破坏。

### 待用户实机验证

1. 本地与 HF Space 分别配置 L3 `GUEST_TOKEN_SECRET`（随机 32+ 字符）并重启后端。
2. 清除浏览器 `localStorage` 中的 `webgis_guest_token`（模拟新访客），打开分享链接：预期一次 `POST /api/auth/guest/session` 200，`localStorage` 出现 `webgis_guest_token`，URL 保持 `#/home?...&s=1` 并进入地图。
3. 管理员在 `sessions` 表删除该游客行后刷新：预期 401 `SESSION_EXPIRED` → `/register`。
4. 已登录用户打开同一分享链接：预期保持登录，不签发游客 token。
5. 分享给他人时使用部署域名（localhost 链接仅本机可达）。

## 变更文件清单

- `frontend/src/router/index.ts`：分享模式判定改为仅 `/home` 生效，移除旧 hash 回退。
- `frontend/src/domains/common/user/services/guestIdentity.ts`：同步 V3.7.18 语义的注释与日志文案。
- `README.md`：版本三处更新 + 版本演进表补足 3 行。
- `Docs/Guide/CHANGELOG.md`：新增 V3.7.18 条目。
- `Docs/LLM_record/26-11/2026-11-29/2026-11-29-share-mode-guest-issuance-loop-fix.md`：本日志。

## 遗留与风险

- `GUEST_TOKEN_SECRET` 未配置时，分享链接按设计跳转 `/register`，无法以游客进入；本地与 HF 需分别配置。该 key 属 L3，本次按规范未写入仓库、未在会话中展示明文。
- 分享按钮使用当前 `window.location.href` 生成链接，从 localhost 分享给他人仍不可访问（域名问题，非本次代码缺陷）。
- 本次实机复验只覆盖「签发失败 → 单次跳转」路径；成功签发路径需配置密钥后按上述步骤复验。
- `EMERGENCY_GUEST_MODE` 应急开关仍为签发旁路，本次不调整（已在既有日志记录）。