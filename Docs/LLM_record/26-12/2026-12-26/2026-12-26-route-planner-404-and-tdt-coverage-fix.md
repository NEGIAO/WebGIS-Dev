# 路线规划线上 404 与天地图公交「找不到起点」修复：双路径兼容回退与线网覆盖可读报错

> **日期与时间**：2026-12-26（17:40+08:00）
> **状态**：已完成（门禁 8/8、前端 typecheck / eslint / vitest 187 文件 1274 用例 / build 通过；真实浏览器 + 未部署旧 HF 后端 + 线上天地图 E2E 实测通过；包体积门禁为既有基线漂移加本次约 0.01 kB，未改基线；未 commit / 未 push）
> **关联范围**：`frontend/src/domains/ol/routing/services/amapDirection.ts`、`tiandituDirection.ts`、`frontend/tests/routing/routePreferenceMapping.test.ts`（必要时新增测试文件）

---

## 1. 用户现象与验收标准

用户反馈：`高德规划失败：后端未加载高德路径规划接口（404）：请确认后端运行的是包含本功能的分支代码并已重启服务`，附截图显示**公交 · 天地图**下（邓州市 `112.106747,32.695875` → `112.070744,32.670989`）报「天地图规划失败：天地图公交规划失败：找不到起点」，下方有「改用高德重试」按钮。

验收标准：
1. 前端在未重新部署后端的线上环境（HF Space 旧代码）也能成功调通高德驾车/公交/步行/骑行，不再报 404。
2. 后端更新为单前缀新代码后，前端自动优先走单前缀且**不多发任何请求**；从旧后端切到新后端（或反向）无需刷新页面即可自恢复。
3. 旧后端不支持 `strategy >= 10`（422）时，前端在旧路径上自动回落到 `0..9` 兼容策略且不 422；新后端路径仍用原生 `10~20` 多方案族（不浪费配额、不静默并发多次计费请求）。
4. 天地图公交 `resultCode=1/2/3/4/6` 文案说明真实原因（线网未收录/距站超 2000m），去掉与面板拼接后重复的「天地图」前缀，不再让用户误以为已解析成功的地址不存在。
5. 不 commit、不 push、不改版本号、不新增依赖；相关门禁、后端 pytest、前端 typecheck/eslint/vitest 通过。

---

## 2. 根因与线上取证（2026-12-26 17:38 实测）

### 2.1 高德 404 —— 线上 HF 后端仍是旧双前缀代码，本地新代码未部署

- 本机环境实测：
  - `127.0.0.1:7860/openapi.json` 显示本地后端已被 uvicorn reload 为最新代码：`strategy` 为 `minimum:0, maximum:20`，含 `cartype`/`ferry`；`/api/info` 中单前缀存在、双前缀不存在；`localhost:5173` 代理到本地 7860，无 token 返回 **401 `GUEST_TOKEN_REQUIRED`（非 404）**。
  - 本地 7860 `/api/auth/guest/session` 返回 **503 `GUEST_ISSUANCE_DISABLED`**（本地未配 `GUEST_TOKEN_SECRET`），与 404 无关（匿名本地访问会拿 401，已登录用户正常）。
- 线上 HF Space（`negiao-webgis.hf.space`）实测：
  - `GET /api/proxy/amap/direction/driving`（无身份或带 guest token）→ **404 `{"detail":"Not Found"}`**；
  - `GET /api/proxy/api/proxy/amap/direction/driving`（双前缀，带 guest token + 完整浏览器 UA）→ **200**（`status:"1"`，`paths` 正常）；
  - `strategy=10` 或 `strategy=14&cartype=1` 打双前缀 → **422**（旧后端 `Query(le=9)`）；`strategy=5` / `strategy=6` / `strategy=0&cartype=1&ferry=1` → **200**（多余 `cartype`/`ferry` 被 FastAPI 忽略不报错）；
  - `transit strategy=0` 打双前缀 → **200**（3 个 transits）；**用户截图的邓州 OD 对走高德公交双前缀 → 200、2 个换乘方案**。
- 结论：单前缀修复与多方案后端只存在于本地工作区，按规则 `git push` 只能由用户执行，线上 HF 未更新。`webgis.negiao.cn`（或指向 HF 的前端）请求单前缀必 404，点击截图里的「改用高德重试」即触发该 404 文案。

### 2.2 天地图 `resultCode=1` —— 公交线网覆盖边界 + 误导性直译文案

- 用截图精确坐标直连天地图 `transit`：`busplan` 与 `busline` 均返回 `{"resultCode":1,"searchArea":2000}`；向邓州市内偏移点同样返回 1；传 `searchArea='5000'`/`10000` 均被上游忽略（响应恒为 `2000`）；南阳市区对照 OD 返回 `resultCode:0` 且有线路。
- 结论：起终点 POI 地址本身有效（截图已显示完整地址），是**天地图公交线网未覆盖/未在该 2000 米固定半径内匹配到起点站**。同坐标高德公交有 2 条方案。
- 架构约定保持：面板显式选源时**严格单源、不静默跨源降级**（改约定会破坏用户选源预期），由用户点击已提供的「改用高德重试」按钮切换（修好 404 后该按钮即可正常出高德方案）。本次把 `resultCode=1/2` 文案改为说明「公交线网未匹配到起点/终点（该区域可能未收录或距站点超 2000 米）」并引导使用下方换源按钮；同时去掉与面板 `{provider}规划失败：` 叠加后重复的「天地图」字样。

---

## 3. 选定方案

| 问题 | 方案 | 结论 |
|---|---|---|
| 旧线上后端 404 | A. 只提示用户去 push 部署（短期用户无法用）；B. 前端单前缀优先、仅在 404 时回退旧双前缀一次并缓存可用前缀（双向 404 自恢复） | **B**（404 在 FastAPI 路由匹配阶段产生、不进鉴权与扣配额依赖，**0 配额成本**；缓存后每会话最多一次 404 探测；新旧后端切换自动纠正；不违反 `git push` 归属用户约束） |
| 旧后端 `strategy>=10` 422 | A. 旧路径直接报错；B. 判定当前使用旧双路径时把驾车偏好映射为 0..9 兼容策略；C. 并发 3 个旧策略合并 | **B**（C 会 3 倍扣用户日配额，违背「不浪费 API 配额」初衷；新路径仍原生 10~20 多方案） |
| 天地图 `resultCode=1` | A. 静默跨源降级到高德；B. 准确文案 + 保留用户一键「改用高德重试」 | **B**（A 违反面板严格单源约定） |

**实施细节**：

1. `amapDirection.ts`：
   - 常量 `AMAP_DIRECTION_SINGLE_BASE = '/api/proxy/amap/direction'` 与 `AMAP_DIRECTION_LEGACY_BASE = '/api/proxy/api/proxy/amap/direction'`，模块级 `resolvedBase: string | null` 缓存。
   - 请求函数内部 `sendWithEndpointFallback(endpointKey, buildParamsForBase)`：
     - 首选 `resolvedBase ?? SINGLE_BASE`；若收到 HTTP **404** 且未尝试过另一个 base，则切换 base 重试一次；成功则写入 `resolvedBase` 缓存；若两个 base 均 404 → 抛含「后端未提供路径规划接口（404）…」的 `Error` 且保留 `status = 404`。
     - 若缓存的是 LEGACY base 但后来它返回 404（例如后端刚升级为只挂新前缀的新代码），同样触发一次切换到 SINGLE base 重试并更新缓存。
   - 当目标 base 为 `LEGACY` 时，驾车 `strategy` 使用旧后端兼容映射（`preference` → `default:0 / avoidCongestion:4 / noHighway:6 / avoidToll:1 / highwayFirst:0`，不支持的偏好→0；未传 `preference` 的旧数值夹取到 `0..9`）；`cartype`/`ferry`/`nightflag` 照常传（旧 FastAPI 忽略多余参数，已实测 200）。
2. `tiandituDirection.ts`：更新 `TIANDITU_TRANSIT_ERRORS` 文案（不带「天地图公交规划失败」重复前缀），`resultCode` 未在表中的兜底文案保持简洁可读。
3. 测试：`routePreferenceMapping.test.ts` 更新 `resultCode` 文案断言，新增独立测试文件 `amapEndpointFallback.test.ts`（用 `vi.resetModules()` + 动态 import 隔离模块级前缀缓存），覆盖前缀缓存与双向自恢复。

---

## 4. 改动文件清单（实施后回填）

- `frontend/src/domains/ol/routing/services/amapDirection.ts`
  - 拆出 `AMAP_SINGLE_BASE`（`/api/proxy/amap/direction`）与 `AMAP_LEGACY_BASE`（`/api/proxy/api/proxy/amap/direction`）+ 后缀表 `AMAP_DIRECTION_SUFFIX` + 模块级缓存 `resolvedDirectionBase`。
  - 新增 `requestAmapEndpoint`：优先已缓存/单前缀；仅遇 HTTP 404 时静默切换另一前缀重试一次（`silent: true` 不弹全局 toast；404 为路由级失败不触发配额依赖）；两者均 404 才抛带 `status = 404` 的明确错误；任一前缀成功即写入缓存，后续请求直达（每会话最多一次 404 探测，且后端新旧切换时自动纠正缓存）。
  - `buildAmapDirectionParams` / `resolveAmapStrategy` 增 `isLegacyEndpoint`：旧路径下驾车偏好映射为 `0..9` 兼容策略（`default/highwayFirst→0`、`avoidCongestion→4`、`noHighway→6`、`avoidToll→1`），旧数值 `strategy` 夹取到 `0..9`，避免旧后端 422；`cartype`/`ferry`/`nightflag` 照常传（旧后端忽略不报错，新后端透传）。
- `frontend/src/domains/ol/routing/services/tiandituDirection.ts`：`TIANDITU_TRANSIT_ERRORS` 改为说明线网未收录 / 2000 米站点检索半径原因并引导改用高德，去掉与外层重复的「天地图公交规划失败」前缀；未列 code 兜底文案同步去重。
- 测试与文档：
  - 新增 `frontend/tests/routing/amapEndpointFallback.test.ts`（5 用例）。
  - 更新 `routePreferenceMapping.test.ts`（`resultCode` 新文案断言）、`routePlanModelAndService.test.ts`（双 404 调用次数 1→2，断言不跨源降级 `fetchMock` 0 次不变）。
  - `Docs/Guide/frontend-structure.md` 同步 `amapDirection.ts` 注释说明；本日志。

## 5. 实测验证结果（实施后回填）

### Automated Verified（最后一次代码编辑后实跑，退出码 0）

- 仓库门禁 **8/8 PASS**：结构树 1049/1049（后端 205/205）、文档、配置登记、域依赖 TOTAL=0、Vue 范式 90 组件、UI 约定（hex 169<172）、版本一致 `V3.7.57`、架构门禁（SCC=0、TS>700=23/23、PY>850=2/2）。
- 前端（`frontend/`）：
  - `npm run typecheck`：PASS；`npx eslint src --max-warnings=0`：PASS（0 problem）。
  - `npx vitest run`：**187 文件 / 1274 用例全部通过**（上一轮 186/1269 → 净增 1 文件 / 5 用例）。
  - `npm run build`：PASS（built in 22.71s，无新增 git 脏文件）。
  - `CheckBundleBudget.py`：FAIL（既有基线漂移未消除）：`entry_closure 85.44 vs 85.36 (+0.08)`、`entry_js 23.88 vs 23.81 (+0.07)`、`home_view 203.86 vs 203.81 (+0.05)`。对照上一轮修复前已测得的干净 HEAD 量级（`+0.07 / +0.06~0.07 / +0.05`），本次 `amapDirection.ts` 回退逻辑仅使入口共享 chunk 增加约 **0.01 kB** gzip（`entry_closure` 85.43→85.44、`entry_js` 23.87→23.88）；基线未改。
- 本轮未改后端 `.py`，未重复跑后端 pytest（上一轮后端基线为 792 passed / 44 subtests 全绿）。

### Real-Browser + Live Backend / Upstream E2E（真实 Chrome 浏览器内执行，非 mock）

在 `http://localhost:5173` 页面（加载本地最新 TS 模块）中通过动态 import 调用最新 `planRoutes` / `backendAPI`，将 `backendAPI.defaults.baseURL` 指向**线上未重新部署的旧后端 `https://negiao-webgis.hf.space`** 并设置真实签发的 `X-Guest-Token`：

1. **截图精确 OD（邓州 `112.106747,32.695875` → `112.070744,32.670989`）选天地图公交**：真实直连天地图返回 `resultCode=1`，面板链路错误文本为：
   `天地图规划失败：公交线网未匹配到起点（该区域公交线网可能未被天地图收录，或起点距其公交站点超过 2000 米），建议改用高德公交`（外层 `天地图规划失败：` 由面板拼接，原因清晰无歧义）。
2. **同一组 OD 改用高德公交（等价于点击截图中的「改用高德重试」）**：`ok=true`、`provider='amap'`、返回 **5 条公交换乘方案**（距离 7978 / 6307 / 9513 / 7512 / 8915 m，耗时约 48~54 分钟）——过程中单前缀 404 被静默吸收并走旧双前缀成功。
3. **高德驾车默认偏好（新代码 `default` 在新后端本应对应 `strategy=10`）打在旧 HF 后端**：自动回退到旧兼容策略 `0`，`ok=true`、返回 **77,907 m** 路线、标签「速度最快」，无 404、无 422。

## 6. 遗留与风险

1. **必须让这份前端改动进入下次部署才在线上页面生效**：线上 `webgis.negiao.cn` 静态包仍是旧前端，线上 HF Space 后端也仍是旧路由。用户 push / 部署前端后，前端即可在旧 HF 后端上正常出高德方案；后续 push / 部署后端后又会自动走单前缀原生 `strategy=10~20` 多方案与 `cartype/ferry/nightflag`（无需再改前端）。
2. **回退旧路径期间的能力折衷（仅旧后端、过渡期）**：旧 HF 后端限制 `strategy<=9` 且不处理 `cartype/ferry/nightflag`，因此只要仍回退在旧双前缀路径上，驾车一次返回单条兼容策略路线、车辆类型/轮渡/夜班车参数不生效；部署新后端后自动恢复全部原生能力（前端会话内检测到缓存旧路径 404 会自动切回单前缀，最迟新开页面/刷新生效）。
3. **本地后端 7860 的游客签发配置**：本机 `127.0.0.1:7860` 已是单前缀最新代码，但 `.env` 未配 `GUEST_TOKEN_SECRET`（`POST /api/auth/guest/session` 返回 503 `GUEST_ISSUANCE_DISABLED`）——本地匿名访客调用受保护接口会 401（非 404）；本地开发要么登录本地账号，要么在 `deploy/.env` 配好 `GUEST_TOKEN_SECRET` 后重启本地后端。
4. **天地图县级市公交覆盖**：邓州市等县域 OD 天地图公交上游仍返回 `resultCode=1`，保持严格单源不自动跨源；用户点「改用高德重试」即可拿到高德方案（已实测 5 条）。
5. **Git 暂存区状态提醒**：本次修复过程中有外部操作把上一轮文件加入了暂存区；本轮 404/文案修复的增量（`amapDirection.ts`、`tiandituDirection.ts` 的工作区最新修改，以及未跟踪的 `amapEndpointFallback.test.ts`、本日志、`routePlanModelAndService.test.ts` 修改）尚未全部暂存。提交/推送前需将这些文件一并 `git add`，否则会漏掉本次 404 修复。
