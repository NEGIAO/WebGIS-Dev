# 2026-12-10 额度体系三项修复：402 专属状态码 / admin 管理接口免扣 / 事前额度判断

- **日期与时间**：2026-12-10 15:45
- **任务等级**：L2
- **本次版本**：V3.7.27
- **触发**：用户报「地点搜索失败，请稍后重试」提示错误，要求所有扣额度处事前判断并提示登录提高额度；追加两项：admin 访问专属 API 仍扣额度（严重 bug）；429 需与上游限流区分，系统额度不足用专门状态码。

---

## 一、问题分析（事件链条）

### 1.1 症状一：地点搜索失败提示掩盖真实原因

用户额度耗尽后搜索地点，界面只显示「地点搜索失败，请稍后重试」，无任何额度提示。

静默链三处串联：

| 环节 | 位置 | 行为 |
|---|---|---|
| 传输层 | `api/backend/client.ts:233-249` | 429 分支提前 `reject`，刻意绕过全局 `showError`（V3.7.30 有意设计，避免多引擎降级链路中间失败弹红） |
| API 层 | `api/locationSearch.ts:408-411` | 识别 `isQuotaExceeded`，但只 `throw new Error('高德API配额已用完，请升级账户或稍后重试')`，文案不再提"登录" |
| 组件层 | `domains/ol/search/components/LocationSearch.ts:206-210` | catch 一刀切 `message.warning('地点搜索失败，请稍后重试')` —— **最终覆盖前两层的准确文案** |

### 1.2 症状二：admin 管理接口误扣额度（43 处）

调用链：

```
require_admin (dependencies.py:377)
  └─ require_api_access (line 226)
       ├─ _consume_api_quota_sync (line 235)  ← 每次管理操作扣 1
       └─ 额度耗尽时 429 拦截管理接口
```

`grep -rn "Depends(require_admin)"` 得到 **43 处**，分布于 `admin.py`（18 路由）、`api_keys_management.py`、`api_management.py`、`realtime_stats.py`、`statistics.py`。管理员每次打开后台面板、读写配置、查 DB 都在扣额度。

**历史决策辨析**：V3.7.26（原 V3.7.27 内部号）确立「admin 按每日 9999 正常扣减」，其语义是 **admin 调用外部 API 代理时**计入用量。管理后台 CRUD 消耗的是本地 DB，不消耗任何外部 API 额度，扣减无依据。本次不是推翻该决策，而是修正依赖复用错误。

### 1.3 症状三：429 语义混淆

| 来源 | 位置 | 现状 |
|---|---|---|
| 平台额度池耗尽 | `dependencies.py:250/334`、`agent/routes.py:164/815` | HTTP 429 + `detail.code=QUOTA_EXCEEDED` |
| 上游高德限流 | `external_proxy.py:161/266` | HTTP 429 + 字符串 detail（无 code） |
| 上游 HTTP 429 | `agent_chat/upstream.py:757/1068`、`ip_geo.py:386` | HTTP 429 |

前端只能靠 `detailCode` 区分，且瓦片链路（`tileLifecycle.ts`、`basemapProviderFactory.ts`、`tileRateLimitNotify.ts`）把 429 一律当"瓦片限流"，无法识别额度耗尽。用户明确要求：**系统额度不足用专门状态码**。

---

## 二、候选方案对比

### 2.1 专属状态码

| 方案 | 优点 | 缺点 | 选择 |
|---|---|---|---|
| HTTP 402 Payment Required | 语义贴合「额度/付费不足」；与 429 天然区分；RFC 保留码，无业务冲突 | 前后端需同步改；部分老代理对 402 处理未知 | ✅ **选定**（用户确认） |
| 403 + 专属 code | 改动小 | 与权限不足共用状态码，仍需靠 code 区分 | 否 |
| 429 + 专属 code | 零协议破坏 | 不满足用户「专门状态码」要求 | 否 |

### 2.2 admin 管理接口

| 方案 | 选择 |
|---|---|
| `require_admin` 改走不扣费鉴权（`require_login` + 角色校验），代理接口仍照扣 | ✅ **选定**（用户确认） |
| admin 一律豁免（含代理） | 否，推翻 V3.7.26 决策 |

### 2.3 事前额度判断

| 方案 | 优点 | 缺点 | 选择 |
|---|---|---|---|
| 全局额度 store + 统一守卫函数，所有扣费端点调用前预检 | 一次实现，覆盖全部 | 前端快照怕过期；游客 `/me` 需放行 | ✅ **选定（轻量版）** |
| 每个组件各自判断 | 无 | 重复逻辑，必然遗漏 | 否 |
| 只做事后 402 提示 | 改动最小 | 不满足「事前判断」诉求 | 否 |

**轻量版界定**：不引入复杂 store，用一个模块级 composable 缓存 `/me` 的 `quota`（游客端点本就 noconsume 可达，`LocationSearch.ts:224` 的 `isAuthenticated()` 跳过是过时逻辑），导出 `hasEnoughQuota(cost=1)` 与 `warnIfQuotaLow()`。401/402 时主动刷新，避免快照长期陈旧。

---

## 三、修改内容

### 3.1 后端

1. `backend/api/auth/constants.py`：新增 `QUOTA_EXHAUSTED_STATUS = 402` 常量（SSOT）。
2. `backend/api/auth/dependencies.py`：
   - `require_api_access` / `require_api_access_or_guest` 额度耗尽改抛 402；
   - 新增 `require_api_access_nonconsuming`（认证 + 邮箱绑定校验，不扣额度）；
   - `require_admin` 改基于新依赖做角色校验，不再扣额度。
3. `backend/api/agent_chat/routes.py`：两处配额预检（line 164/815）改 402；扣费后注释同步。
4. 上游限流端点（`external_proxy.py:161/266`、`upstream.py:757/1068`、`ip_geo.py:386`）**保持 429 不变**。

### 3.2 前端

1. `api/backend/client.ts`：新增 402 分支，置 `isQuotaExceeded=true` + `detailCode`，文案含「登录可提高额度」；不进全局 toast（与 429 一致的静默策略）。
2. `api/httpStatusMap.ts`：新增 402 映射「API 额度已用完，请登录提高额度」。
3. 新增 `domains/common/user/composables/useApiQuota.ts`（新建 `.ts`）：额度快照 + `hasEnoughQuota` + `warnIfQuotaLow`。
4. `api/locationSearch.ts`、`domains/ol/search/components/LocationSearch.ts`：catch 分流 402 → 准确文案；搜索前 `warnIfQuotaLow` 预检。
5. `domains/common/weather/composables/useWeatherData.ts`：429 分流判据扩展为「402 或 429+QUOTA_EXCEEDED」。
6. `api/download.ts`：`isQuotaExceeded` 判据 `status === 429 || status === 402`。
7. `app/composables/useAuthVerificationFlows.ts`：同上扩展。
8. `locales/{zh-CN,en-US}/*.ts`：新增额度不足提示文案（登录提高额度）。

### 3.3 版本号与文档

- README 三处 + CHANGELOG 顶部 → V3.7.27。
- 本日志。

---

## 四、Mermaid 图

```mermaid
flowchart TD
    A[客户端请求] --> B{端点鉴权依赖}
    B -->|require_api_access_or_guest| C[扣 1 额度]
    B -->|require_admin 管理接口| D[require_api_access_nonconsuming<br/>不扣额度]
    B -->|agent 对话| E[预检 + 按 usage 扣费]

    C --> F{额度是否耗尽}
    F -->|是| G["HTTP 402 + code=QUOTA_EXCEEDED<br/>系统额度不足"]
    F -->|否| H[200 正常]

    E -->|预检耗尽| G

    I[上游高德限流] --> J["HTTP 429<br/>上游限流，与额度无关"]

    G --> K[前端 client.ts 402 分支]
    K --> L[isQuotaExceeded = true]
    L --> M[消费点提示：登录提高额度]
    J --> N[消费点提示：稍后重试]
```

---

## 五、影响范围

- **改动**：`backend/api/auth/{constants,dependencies}.py`、`backend/api/agent_chat/routes.py`、`frontend/src/api/{backend/client,httpStatusMap,download,locationSearch}.ts`、`frontend/src/domains/common/user/composables/useApiQuota.ts`（新）、`frontend/src/domains/ol/search/components/LocationSearch.ts`、`frontend/src/domains/common/weather/composables/useWeatherData.ts`、`frontend/src/app/composables/useAuthVerificationFlows.ts`、`frontend/src/locales/{zh-CN,en-US}/*.ts`、README、CHANGELOG。
- **不改**：上游限流的 429 语义；`client.ts` 全局 toast 静默策略；V3.7.26 admin 代理接口按 9999 扣减。
- **协议变更**：系统额度不足由 429 改为 402 —— 前后端必须同步部署，否则旧前端不识别 402。

## 六、测试方案

### Agent 已执行

| 检查 | 结果 |
|---|---|
| 后端新增 `tests/test_quota_status_and_boundaries.py`（13 项） | ✅ 全绿 |
| 后端全量 `unittest discover` | ✅ 195 passed / 0 failed |
| `npx vue-tsc --noEmit` | ✅ 0 错误 |
| `npx eslint`（本次触碰的前端文件） | ✅ 0 问题 |
| `CheckStructureTree.py` | ✅ 795/795（漏登记 0 · 幽灵条目 0） |
| `CheckDomainDeps.py` | ✅ 0 违规 |
| `CheckConfigRegistry.py` | ✅ 通过（catalog 162 key） |
| `CheckUiConventions.py` | ✅ 四项持平基线 |
| `CheckVersionConsistency.py` | ✅ V3.7.27 · 三处一致 · 版本表 3 行 |

新增单测覆盖四类回归：① 402 detail 按角色给出不同出路（游客含「提升至 1000 次/日」、注册指向管理员、管理员指向后台）；② 预检只读且尊重 `cost`；③ `require_admin` 完全不触碰配额池（patch 成「一调用就抛错」仍能通过）；④ 按**真实注册路由**核对扣费依赖，防止后续把 `log-visit` / `map-tokens` 又挂回计费依赖。

### 待用户实机验证

1. 游客额度耗尽 → 地点搜索提示「登录可提高额度」，不再是「地点搜索失败」。
2. admin 登录 → 打开后台管理面板、读写配置 → 今日用量不增长。
3. admin 调用天气/搜索代理 → 今日用量正常扣减（V3.7.26 语义保留）。
4. DevTools 拦截返回 402 + `code=QUOTA_EXCEEDED` → 各消费点提示准确。
5. 拦截返回 429（无 code）→ 提示「上游限流稍后重试」，**不**误报额度不足。

## 七、遗留与风险

1. 前后端协议同步：402 改动需后端与前端一起部署；若只部署一端，旧前端会把 402 当普通错误（`buildHttpErrorMessage` 兜底文案）。
2. 事前额度快照非实时：多标签页共享额度时仍可能误判，故本次只做「警告」不做「拦截」，权威判定仍在后端 402。
3. 瓦片链路 429 未改（属上游限流语义），不在本次范围。

---

## 八、实施补充（计费边界与前端额度提示）

第三节方案只覆盖「402 拆分 + 管理端点免扣」。实施中发现同一根因还派生两类反向错误，一并修正，否则「该扣的没扣、不该扣的扣了」只解决一半。

### 8.1 不该扣却扣了

| 端点 | 原依赖 | 现依赖 | 为什么不该扣 |
|---|---|---|---|
| `POST /api/log-visit` | `require_api_access_or_guest` | `_noconsume` | 前端进站自动触发，只写本地统计表，无上游调用；每次进站白扣 1 次 |
| `POST /api/statistics/messages` | `require_api_access_or_guest` | `_noconsume` | 站内留言写库，无上游调用 |
| `GET /api/runtime-config/map-tokens` | `require_api_access_or_guest` | `_noconsume` | 启动期读取本地 token 配置；每次进站白扣 1 次 |
| `GET /api/runtime-config/defaults` | `require_api_access_or_guest` | `_noconsume` | 同上 |
| 全部 `require_admin` 端点（43 处） | `require_api_access` | `require_login` + 角色校验 | 管理后台 CRUD 只读写本地库/配置 |

结论：此前「打开一次地图首页」在用户什么都没做的情况下就消耗 **2 次**额度（log-visit + map-tokens），管理员进后台再逐次扣。

### 8.2 该扣却没扣

| 端点 | 原依赖 | 现依赖 | 说明 |
|---|---|---|---|
| `POST /api/v1/location/reverse` | `resolve_optional_session` | `require_api_access_or_guest` | 与 `/api/proxy/amap/geocode/regeo` 调用同一高德上游，却完全不扣费 |
| `POST /api/v1/location/ip-locate` | `resolve_optional_session` | `require_api_access_or_guest` | 默认走高德 IP 定位（`prefer_free_service=false`），属上游计费调用 |

`POST /api/v1/location/track-visit` 保持 `resolve_optional_session`：它由登录页（`RegisterView`）在**无 token** 时调用，且只写访问事件，既不计费也不应被 402 拦。

### 8.3 预检与前端提示（对应「所有扣额度处都要事前判断」）

- 后端：新增 `_precheck_api_quota_sync`（只读），`require_api_access` / `require_api_access_or_guest` 先预检再扣减；预检不足直接 402，不再「先递增再回滚」。扣减侧原子封顶保留为并发兜底，撞顶同样返回 402（语义一致）。
- 前端新增两个模块：
  - `api/quotaNotice.ts`：402 detail → 按角色组装文案，10s 节流 + `duration:0` 常驻；同时缓存权威快照。
  - `api/quotaGuard.ts`：`/auth/me` 快照 20s 缓存 + `ensureApiQuota(cost)`，供交互入口做前置判断。
- 接入点：`LocationSearch.runSearch` 搜索前 `ensureApiQuota()`（额度不足直接中止并提示，不发注定被拦的请求）；`client.ts` 402 分支集中提示并回填快照；`useUserLocation` 的额度 toast 收敛到 `notifyQuotaExhausted`（避免同一次失败两条不同文案）；`handleApiError` 区分 402（额度）与 429（限流）。
- 不再重复提示：`LocationSearch` catch 在 `isQuotaExceeded` 时跳过「地点搜索失败，请稍后重试」；`locationSearch.ts` 重抛时保留 `isQuotaExceeded` 标记。

### 8.4 429 的边界（明确不改）

`external_proxy.py:161/266`（高德 infocode 限流）、`agent_chat/upstream.py:757/1068`、`ip_geo.py` 的上游 429 全部保持原样——它们是「稍后重试可恢复」，与额度无关。前端 `httpStatusMap` 的 429 文案同步改为「请求过于频繁，请稍后重试」，402 为「API 额度已用完，登录可提升额度」。

### 8.5 风险与取舍

1. **`ip-locate` 变为计费**：进站自动定位会消耗 1 次额度（此前为 0）。调用方已传 `silent:true`，额度耗尽时静默降级不打扰用户；若希望完全免费，可把 `prefer_free_service` 置 true 走 ip-api/ipapi。
2. **游客可见性**：`LocationSearch.refreshQuota` 仍只对登录用户刷新（避免无 token 游客触发 401 toast），游客的额度判断由 `ensureApiQuota` 承担（`/auth/me` 对持 guest token 的游客可达）。
3. **前后端需同步部署**：旧前端不识别 402，会退化为通用错误文案。

### 8.6 实施中发现的第三个缺陷：全局异常处理器丢弃结构化字段

实机首测截图显示提示为「今日 API 调用额度已用完（**?/?**）。请明日再试，或联系管理员提升额度」——数字与角色都丢了。

根因在 `app.py::http_exception_handler`：它只取 `detail.code` 与 `detail.message` 重新组装响应体，其余字段一律丢弃。402 的 `limit/used/role/can_upgrade/registered_limit` 因此到不了前端，`buildQuotaExhaustedText` 只能退化成 `?/?`，角色也判不出来（游客被误显示成「联系管理员」）。

修法：
1. 处理器把「除 code/message 外的业务字段」原样放进 `detail` 键（无额外字段的旧错误体不会多出该键，契约不变）；
2. 前端 `QuotaSnapshot` 增加 `message` 兜底：结构化字段缺失时直接复用后端原文，宁可少一句「怎么提升」，也不显示 `(?/?)`；
3. 展示口径钳制 `used = min(used, limit)`：管理员下调额度后历史 calls 可能大于新 limit，直接显示「1500/1000」会让人以为系统算错。

新增 3 项单测锁定该契约：402 字段必须穿过处理器、旧错误体不得多出 `detail` 键、`used` 钳制生效。

---

## 九、修改原因

1. **额度语义不可读**：用户只能看到「地点搜索失败」「（?/?）」这类与真实原因无关的文案，无法判断是网络、参数、还是额度，于是反复重试，反而加速消耗。
2. **计费口径失真**：进站埋点与运行时配置白扣（每次进站 2 次），逆地理/IP 定位免扣，admin 管理操作扣费——「今日额度」既不反映真实上游成本，也无法作为运营依据。
3. **错误处理混淆**：额度耗尽与上游限流同为 429，前端必须靠 `detail.code` 猜；瓦片链路更是把 429 一律当限流，永远识别不出额度耗尽。
4. **无自助恢复路径**：游客不知道「登录能提额」，注册用户不知道「找管理员」，管理员不知道「去后台调」——提示语必须按角色给出不同出路。

## 十、性能指标

| 项 | 变更前 | 变更后 | 说明 |
|---|---|---|---|
| 单次计费请求 DB 连接数 | 1 | 2（预检 SELECT + 扣减 UPSERT） | 以 SQLite 单连接开销计，属可接受权衡；换来「额度不足不写库」 |
| 被拦截请求的写放大 | 每次拦截 1 次 UPSERT + 1 次回滚 UPDATE | 0 次写 | 预检在写之前返回 402 |
| 地点搜索 `/auth/me` 次数 | 1（仅 finally） | 1（finally 强制刷新；前置预检命中 20s 缓存） | 预检与刷新共用同一缓存，未翻倍 |
| 额度提示重复弹窗 | 同一次失败最多 3 条（拦截器 + 组件 + 面板） | 1 条（`quotaNotice` 10s 节流） | 并发请求（天气一次取点 3 个）也只弹一次 |

未做真实网络下的端到端时延测量（本机无浏览器自动化环境），上述为代码路径与请求计数口径。

## 十一、变更文件清单

| 路径 | 说明 |
|---|---|
| `backend/api/auth/constants.py` | 新增 `STATUS_QUOTA_EXHAUSTED=402` |
| `backend/api/auth/quota.py` | 新增 `quota_exceeded_detail` / `_precheck_api_quota_sync`；展示口径 `used=min(used,limit)` |
| `backend/api/auth/dependencies.py` | 计费依赖改为「预检 → 扣减」；`require_admin` 改免扣 |
| `backend/api/auth/__init__.py` | 门面导出新增 402 常量、预检、detail 构造 |
| `backend/api/agent_chat/routes.py` | 两处配额预检 429 → 402 |
| `backend/api/statistics.py` | `log-visit` / 站内留言改免扣 |
| `backend/api/api_keys_management.py` | `runtime-config/{map-tokens,defaults}` 改免扣 |
| `backend/api/location.py` | `ip-locate` / `reverse` 补扣（402） |
| `backend/app.py` | 全局异常处理器保留结构化业务字段于 `detail` |
| `backend/tests/test_quota_status_and_boundaries.py` | 新增 16 项回归单测 |
| `frontend/src/api/quotaNotice.ts` | 新增：额度提示文案/节流/快照缓存 |
| `frontend/src/api/quotaGuard.ts` | 新增：`/auth/me` 快照 + `ensureApiQuota()` |
| `frontend/src/api/backend/client.ts` | 402 分支（结构化配额 + 统一提示）、429 收敛为限流、`handleApiError` 分流 |
| `frontend/src/api/httpStatusMap.ts` | 402/429 文案校正 |
| `frontend/src/api/locationSearch.ts` | 重抛保留 `isQuotaExceeded` 标记 |
| `frontend/src/api/download.ts` | 下载链路识别 402 |
| `frontend/src/domains/ol/search/components/LocationSearch.ts` | 搜索前置预检、加载态前置、额度耗尽不叠加泛化文案、刷新共用快照 |
| `frontend/src/domains/common/weather/composables/useWeatherData.ts` | 402 判据 + 去重弹窗 |
| `frontend/src/domains/common/map-view/useUserLocation.ts` | 额度 toast 收敛到统一出口 |
| `frontend/src/locales/{zh-CN,en-US}/misc.ts` | 新增 `apiQuota.*` 四/五条文案 |
| `frontend/src/app/RegisterView.vue` | 登录/注册/找回/绑定表单补 `autocomplete`（浏览器密码管理器与一次性验证码语义） |
| `Docs/Guide/frontend-structure.md` | 登记 `quotaGuard.ts` / `quotaNotice.ts` |
| `Docs/Guide/backend-structure.md` | 更新 `quota.py` / `dependencies.py` 注释、登记新测试文件 |
| `Docs/Demo/README.md` | 演示页收敛为 `Demo.zip` 后的目录说明同步 |
| `Docs/Guide/CHANGELOG.md` / `README.md` | V3.7.27 条目与三处版本号 |

## 十二、平台红线自查（§11.2）

| 项 | 结果 |
|---|---|
| 红线 1–8 模式串扫描 | `backend/`、`deploy/`、`.github/` **零命中**；`frontend/src/` 命中全部为 `maxRayDistance` / `u_maxRayDistance`（体积云 raymarch 参数，`xray` 子串），属 §11.2 已登记假阳性 |
| 红线 9 生产基线 | `deploy/.env`：`PROXY_ALLOW_PRIVATE_HOSTS=false`、`DOWNLOAD_ALLOW_PRIVATE_HOSTS=false`、`PROXY_RATE_LIMIT=600` —— 未被触碰 |
| 本机 `rg` 缺失 | 已改用等价 ripgrep 检索（排除 `node_modules` / `.venv`），非「命令不存在导致假绿」 |

### 8.7 暂存区 Code Review 修复（第二轮）

对整批暂存改动做逐文件审查，又发现并修掉 3 个由本次新增代码引入的缺陷：

| # | 缺陷 | 触发路径 | 修法 |
|---|---|---|---|
| 1 | 预检路径把「提升额度」渲染成「提升至 — 次/日」 | `ensureApiQuota()` 用 `/auth/me` 快照，其中没有 `registered_limit`，而文案模板强制插值 | 新增 `apiQuota.guestHintGeneric`（不承诺具体数字），仅在拿到 `registered_limit` 时才用带数字的文案 |
| 2 | 一次搜索打两次 `/auth/me` | 前置预检走 `quotaGuard` 缓存，`refreshQuota` 又直接调 `apiAuthMe()`，两者不共享 | `refreshQuota` 改走 `fetchQuotaSnapshot(true)`，强制刷新同时写回共享缓存 |
| 3 | 预检期间界面无加载反馈 | `ensureApiQuota()` 是网络请求，但 `loading` 在它之后才置位 | `loading` 提到预检之前，失败分支复位 |

同时复核确认：`Docs/Demo/README.md` 在 20 个 HTML 被归档为 `Demo.zip` 后已失效（仍写着「本目录有 20 个 html」），已同步为归档口径，并核实压缩包实际内容为 709 条目 / 解压 257.5 MB（含 `data/` 与 `textures/`）。
