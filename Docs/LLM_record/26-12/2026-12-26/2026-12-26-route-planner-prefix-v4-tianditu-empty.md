# 路线规划三处缺陷修复：高德路由双前缀 404、骑行 v4 信封 502、天地图空结果静默直线

> **日期与时间**：2026-12-26（17:00+08:00）
> **状态**：已完成（后端 785 passed + 32 subtests、前端 typecheck/eslint/vitest 1253/build、门禁 8/8 通过；包体积门禁为既有漂移已取证；未 commit / 未 push / 未部署）
> **关联范围**：`backend/api/amap_direction.py`、`backend/api/external_proxy.py`、`backend/tests/test_amap_direction_proxy.py`、`frontend/src/domains/ol/routing/utils/driveXmlParser.ts`、`frontend/src/domains/ol/routing/services/tiandituDirection.ts`、`frontend/tests/routing/tiandituDriveGuard.test.ts`（新增）

---

## 1. 任务目标与验收标准

用户实机反馈「驾车规划出现 bug」：高德数据源报 404、天地图结果是一条起终点直线。诊断已定位三处**互相独立**的缺陷，本次一并修复：

1. **高德 404**：后端把 direction 端点注册成了 `/api/proxy/api/proxy/amap/direction/*`（父子 router 各带一次 `/api/proxy` 前缀），前端请求单前缀必然 404。修复后线上路径必须为 `/api/proxy/amap/direction/{driving,transit,walking,riding}`，且有回归测试锁死「不得出现双前缀」。
2. **骑行 502**：高德 v4 `/direction/bicycling` 返回 `data` + `errcode`/`errmsg`/`errdetail`，**没有** `status`/`info`/`infocode`；统一成功判定只认 v3 信封，导致 v4 成功响应被判失败。修复后 v4 成功响应必须通过统一通道，失败时仍按 `errcode` 走既有错误映射与密钥池重试。
3. **天地图静默直线**：天地图对部分 OD 对返回 HTTP 200 + 空 `<result></result>`（无 status、无错误码），前端既不判空，又在 `rawLine.length < 2` 时兜底成起终点直线并当成功返回（距离/耗时 0、无步骤、无任何提示）。修复后空结果/上游错误码必须**显式报错**，**禁止**再合成起终点直线；`routelatlon` 缺失但分段有几何时允许用分段拼接。
4. 不改模板/路由/文案体系，不新增依赖，不改版本号，不 commit、不 push；全部仓库门禁 + 后端 `pytest` + 前端 `typecheck`/`eslint`/`vitest`/`build` 通过。

---

## 2. 现状 / 根因与影响模块分析（已在线上取证）

### 2.1 高德 404 —— 路由前缀重复

- `backend/api/amap_direction.py:20`：`router = APIRouter(prefix="/api/proxy", tags=["external-proxy"])`，路由写 `@router.get("/amap/direction/driving")`；
- `backend/api/external_proxy.py:71`：父 `router = APIRouter(prefix="/api/proxy", ...)`；第 77 行 `router.include_router(amap_direction_router)`；
- FastAPI 拼接「父前缀 + 子前缀 + 路由路径」→ 实际注册 `/api/proxy/api/proxy/amap/direction/*`。
- **线上取证**（`https://negiao-webgis.hf.space`）：
  - `GET /api/proxy/amap/direction/driving` → **404** `{"detail":"Not Found"}`；
  - `GET /api/proxy/api/proxy/amap/direction/driving` → **401** `GUEST_TOKEN_REQUIRED`（路由存在，仅缺身份）；
  - `/openapi.json` 中 4 个 direction 端点全部为双前缀；
  - 带访客身份打双前缀：高德上游 **driving 200**（75,072 m / 18 步）、**walking 200**（66,514 m / 55 步）、**transit 200**（2 方案 / 6 段）——**高德 API 本身可用**。
- **单测为何漏掉**：`backend/tests/test_amap_direction_proxy.py` 直接 `await amap_direction.proxy_amap_direction_driving(...)` 调协程并 mock `external_proxy._request_amap_json`，**从不把 router 挂进 app**，双前缀永远不暴露。
- 前端 `amapDirection.ts:425-431` 的 404 提示「请确认后端运行的是包含本功能的分支代码」属误导（线上后端有接口，只是路径错）。

### 2.2 骑行 502 —— v4 信封与 v3 成功判定不兼容

- 高德 v4 骑行返回 `data` + `errcode`/`errmsg`/`errdetail`（成功 `errcode = 0`），无 `status`/`info`/`infocode`（来源：developer.amap.com 路径规划文档、apifox 镜像 `api-14569242`）；v4 骑行另有 500 km 上限。
- `external_proxy.py:290-305` `_ensure_amap_success` 只认 `status == "1"`（+ `infocode`），`_request_amap_json:336` 也按 `status` 判成功 → v4 成功响应被判失败。
- **线上取证**：双前缀 `riding` → **502** `高德接口调用失败: 高德接口返回失败 (endpoint=direction_riding, status=unknown, infocode=unknown)`。

### 2.3 天地图直线 —— 上游空结果 + 静默兜底

用线上前端同一个 `tianditu_tk` 直连 `api.tianditu.gov.cn/drive`（style=0）复现：

| 起讫 | 距离 | 返回 |
|---|---|---|
| 开封→郑州 | ~70 km | 37,746 字符，`routelatlon` 317 点 + `simple` 18 段 ✅ |
| 通辽→沈阳 | ~400 km | 61,236 字符 ✅ |
| 开封→北京 / 开封→广州 | ~700 / ~1400 km | 188,656 / 211,248 字符 ✅ |
| 郑州→截图终点 / 截图起点→郑州 | ~1500 / ~1300 km | 225,587 / 158,640 字符 ✅ |
| 北京→南宁 | ~2300 km | 250,261 字符 ✅ |
| **通辽→柳州三江（用户截图）** | ~2400 km | **17 字节 `<result></result>`** ❌ |
| 通辽→柳州城区 / 通辽→南宁 / 北京→广州 / 哈尔滨→三亚 | 1900–3400 km | 全部 17 字节空结果 ❌ |

- **不是固定距离阈值**（北京→南宁 2300 km 可用、北京→广州 1900 km 不可用），是上游对部分 OD 对直接返回空体；成功响应里也**没有 `<status>` 节点**，只能靠「空体 / 缺 `routelatlon`」判错。
- 前端链路：`driveXmlParser.ts:34-83` 不判空 → `routeLatLon: ''` → `tiandituDirection.ts:199-204` 命中 `rawLine.length < 2` → `leg.coords = [start, end]` + `approximate = true` 且**仍当成功返回**（`distance`/`duration` 解析为 0、无步骤）；`approximate` 提示只挂在步骤上（`RoutePlannerPanel.vue:322`），此场景无步骤 → 界面零提示。
- **解析器本身没错**：短途 XML 的 `routelatlon`/`simple`/`strguide`/`streetLatLon` 全部命中（`<item id='N'>` 属性不影响 `getElementsByTagName('item')`）。

### 2.4 诊断副作用

为取证在 `negiao-webgis.hf.space` 签发 3 个访客会话（`POST /api/auth/guest/session`，4h TTL），并消耗约 13 次天地图 `drive`、4 次高德 direction 配额。

---

## 3. 方案对比与选定方案

| 问题 | 方案 | 结论 |
|---|---|---|
| 高德 404 | A. 前端改成请求双前缀；B. 后端子 router 去掉 `prefix="/api/proxy"`，由父 router 提供前缀；C. 保持子 router 自带 `/api/proxy`，改为与父 router **在 app 层并列挂载**（去掉嵌套 `include_router`） | **C**（B 会踩到下方「实施偏差」，C 同时修正对外路径与路由自省路径） |
| 骑行 502 | A. 在 `amap_direction.py` 里绕开统一通道自己请求上游；B. 统一通道加可选 `payload_transform`，由 v4 模块把 `errcode`/`errmsg` 归一化为 v3 信封 | **B**（保留密钥池轮换、配额与错误映射，v4 细节留在 v4 模块） |
| 天地图直线 | A. 保留直线兜底但加提示；B. 空结果/错误码显式报错，仅在 `routelatlon` 缺失而分段有几何时用分段拼接，**永不合成起终点直线** | **B**（用户明确要求不再出现"假成功"直线） |

**实施要点**：

1. `amap_direction.py`：router **保持** `prefix="/api/proxy"`（改为与 `external_proxy.router` 在 app 层并列挂载，见 §3.1）；新增 `_normalize_amap_v4_payload()`（`errcode` 为 `0`/`"0"` → `status="1"`；否则 `status="0"` + `infocode=errcode` + `info=errmsg|errdetail`；已含 `status` 或无 `errcode` 的载荷原样返回）；本地 `_request_amap_json` 包装与 riding 端点透传 `payload_transform`。
2. `external_proxy.py`：删除嵌套 `router.include_router(amap_direction_router)`；`_request_amap_json` 增可选关键字参数 `payload_transform`（`Callable[[Dict[str, Any]], Dict[str, Any]]`），每次上游返回后、状态判定前应用；其余逻辑（密钥池重试、`_ensure_amap_success`、`_amap_error_status_code`）不变。文件改后仍 ≤850 行（架构门禁 PY 棘轮，实测 2/2）。
3. `app.py`：新增 `from api.amap_direction import router as amap_direction_router` 与 `app.include_router(amap_direction_router)` + 日志行。
4. 后端测试：现有 fake 改收 `**kwargs`；新增「真实 app 的 OpenAPI 与注册路由表均为单前缀、无 `/api/proxy/api/proxy`」「v4 成功载荷经统一通道不再 502」「v4 失败载荷映射出 `infocode`/`info` 与 403」「v3 载荷不被改写」「riding 端点确实透传 transform、v3 端点不传」。
5. `driveXmlParser.ts`：`DriveResult` 增 `statusCode` / `statusMessage`（读 `<status><code>` / `<status><msg>`，缺失为空串），其余解析不变。
6. `tiandituDirection.ts`：新增导出纯函数 `pickTiandituDriveLine(parsed, stepCoords)`——上游错误码 → 抛错；`routelatlon` ≥2 点 → 直接用；否则用分段坐标拼接；仍 <2 点 → 抛「天地图未返回路线（上游返回空结果…）」。`requestTiandituDrive` 改为先建步骤再取线，**删除起终点直线兜底与 `approximate = true`**。
7. 前端新增 `frontend/tests/routing/tiandituDriveGuard.test.ts`（node 环境无 `DOMParser`，只测纯函数）：空结果报错、错误码透出、`routelatlon` 直用、分段拼接。

**不改动**：前端路由/模板/i18n、`routePlanner.ts` 降级策略（`provider` 显式时本就严格单源 + 面板提供「改用另一源重试」）、Amap 侧 `approximate`（铁路无几何等既有语义）、版本号与 CHANGELOG。

### 3.1 实施偏差（先改代码后发现原方案 B 有坑，已调整）

原方案 B（子 router 去掉 prefix）落地后，后端全量 `pytest` 出现 **4 个 subtest 失败**：
`tests/test_quota_status_and_boundaries.py::RouteDependencyBoundaryTests::test_upstream_billable_endpoints_consume_quota`
对 `/api/proxy/amap/direction/{driving,transit,walking,riding}` 报「路由未注册」。

根因（读码 + 实测确认）：

- 本地 FastAPI **0.165.0** 的 `include_router()` 只往 `router.routes` 追加延迟占位 `_IncludedRouter`（真正展开在首次匹配/构建 effective context 时）；`app.py:722 _iter_registered_routes` 与 `scripts/check_app_import.py:134 _iter_routes` 递归展开占位时**只取子 router 自身的 `route.path`，不合成父 router 前缀**。
- 因此改动前：子 router 自带 `/api/proxy` → 自省路径恰好等于期望的单前缀，**配额边界测试是"蒙对"的**（线上真实路径是双前缀，`/api/info` 也在撒谎）；改动后子 router 路径变成 `/amap/direction/*` → 自省路径既不等于期望值也不等于真实路径，测试失败。
- 验证：`app.openapi()["paths"]`（会合成前缀）在方案 B 下**已经是正确的单前缀**，说明服务路径没问题，坏的是「路由自省」。

**调整结论（方案 C）**：保持子 router 自带 `prefix="/api/proxy"`，把 `external_proxy.py` 里的嵌套 `router.include_router(amap_direction_router)` 去掉，改为在 `app.py` 与 `external_proxy_router` **并列** `app.include_router(amap_direction_router)`。这样：

- 服务路径 = `/api/proxy/amap/direction/*`（单前缀，`app.openapi()` 实测 4 条、零双前缀）；
- 自省路径（`_iter_registered_routes` / `_iter_routes` / `/api/info`）与真实路径一致，配额边界测试恢复通过；
- 鉴权与计费依赖（`require_api_access_or_guest`）挂在各自端点上，行为不变；
- 回归测试改为直接读**真实 app**（OpenAPI + 注册路由表双断言），不再用临时 `FastAPI()` 挂载，避免再次与真实装配脱节。

---

## 4. 改动文件清单（实施后回填）

- **后端**
  - `backend/api/amap_direction.py`：router 保持 `prefix="/api/proxy"` 并注明「与 external_proxy 在 app 层并列挂载」；新增 `_normalize_amap_v4_payload()`（v4 `errcode`/`errmsg` → v3 `status`/`info`/`infocode`）；本地 `_request_amap_json` 包装新增可选 `payload_transform` 并透传；riding 端点传入该 transform（docstring 同步）。
  - `backend/api/external_proxy.py`：删除嵌套 `include_router`（改为注释说明 V3.7.58 并列挂载）；`_request_amap_json` 新增可选关键字参数 `payload_transform`，在每次上游返回后、状态判定/密钥池重试前应用；`typing` 增 `Callable`。
  - `backend/app.py`：新增 `from api.amap_direction import router as amap_direction_router` 与 `app.include_router(amap_direction_router)` + 日志行。
  - `backend/tests/test_amap_direction_proxy.py`：现有 fake 改收 `**kwargs`；新增 `RouterMountTests`（真实 app：OpenAPI 单前缀 + 无 `/api/proxy/api/proxy` + 注册路由表一致）与 `V4EnvelopeTests`（成功/失败归一化、v3 原样返回、统一通道接受 v4 成功、v4 失败映射 403、riding 透传 transform、v3 端点不传 transform）。
- **前端**
  - `frontend/src/domains/ol/routing/utils/driveXmlParser.ts`：`DriveResult` 增 `statusCode` / `statusMessage`（读 `<status><code>` / `<status><msg>`，成功响应无该节点时为空串），其余解析不变。
  - `frontend/src/domains/ol/routing/services/tiandituDirection.ts`：新增导出纯函数 `pickTiandituDriveLine(parsed, stepCoords)`（错误码抛错 → `routelatlon` 直用 → 分段拼接 → 仍不足 2 点抛「天地图未返回路线…」）；`requestTiandituDrive` 改为先建步骤再取线，**删除起终点直线兜底与 `approximate = true`**。
  - `frontend/tests/routing/tiandituDriveGuard.test.ts`（新增，7 用例）：空结果报错、单点不兜底、错误码透出、`status=0` 不误报、`routelatlon` 直用、分段拼接、`lat,lng` 颠倒兼容。
- **文档**：本日志。
- **未改动**：版本号（保持 `V3.7.57`）、`README.md` / `CHANGELOG.md`、前端路由/模板/i18n、`routePlanner.ts`；**未 commit、未 push、未加入暂存区**。

---

## 5. 实测验证结果（实施后回填）

### Automated Verified（最后一次编辑后实跑，退出码 0）

- **后端**
  - `uv run --frozen pytest -q`（`backend/`）：**785 passed · 32 subtests passed**（方案 B 阶段曾出现 4 个配额边界 subtest 失败，调整为方案 C 后全绿；`--frozen` 未改 `uv.lock`）。
  - `uv run --frozen python scripts/check_app_import.py`：`[OK] import app 通过` · `[OK] 路由断言通过（共 148 条，无 /proxy/* 与 /tiles/* 瓦片中转）`。
  - 本地 app 实测：`app.openapi()` 中 direction 路径为 `/api/proxy/amap/direction/{driving,riding,transit,walking}`，`/api/proxy/api/proxy` 计数 **0**；`_iter_registered_routes(app.routes)` 展开后的 path 与之一致。
- **前端**（`frontend/`）
  - `npm run typecheck`：PASS
  - `npx eslint src --max-warnings=0`：PASS（0 problem）
  - `npx vitest run`：**184 文件 / 1253 用例全部通过**（较改动前 184/1251 新增 7 用例，另有 Landing 修复留下的 5 用例）
  - `npm run build`：PASS
- **仓库门禁 8/8 PASS**：`CheckStructureTree`（1049/1049 零漂移）· `CheckDocumentation`（后端 205/205 · TODO 46）· `CheckConfigRegistry` · `CheckDomainDeps`（四向 0）· `CheckVueParadigm`（90 组件）· `CheckUiConventions`（hex 169 < 基线 172，未收紧）· `CheckVersionConsistency`（`OK V3.7.57`）· `CheckArchGuardrails`（`FE SCC=0 · BE SCC=0 · PY>850=2/2`）。
- **`CheckBundleBudget.py`：FAIL —— 与本次改动无关的既有漂移**（本会话早前已用 `git stash` 在干净 HEAD 上复测同量级失败：`entry_closure +0.07`、`entry_js +0.07`、`home_view +0.05~0.06`、`cesium ±0.01`）。**未**更新基线。

### Needs Real-Device / Manual Verification（未实机运行）

1. **后端重新部署到 HF Space 后**（本次未 push、未部署）：
   - `GET /api/proxy/amap/direction/driving`（单前缀）应从 404 变为 200/401（401 = 仅缺访客身份）；
   - 驾车 / 步行 / 公交走通；**骑行**应从 502 变为 200（v4 信封已归一化），超 500 km 时应显示高德错误而非 502 unknown。
2. **天地图空结果**：复现坐标（通辽 122.201799,43.323367 → 柳州三江 109.055970,25.740432）应**不再出现起终点直线**，而是面板内联报错「天地图未返回路线（上游返回空结果…）」并给出「改用高德重试」按钮；短途（如开封→郑州）仍应正常出线路与步骤。
3. 建议同时复核 `/api/info` 中 4 个 direction 端点路径已显示为单前缀（自省与真实路径一致）。

---

## 6. 遗留与风险（实施后回填）

1. **需重新部署后端才生效**：线上 `negiao-webgis.hf.space` 仍是旧代码（双前缀 + v4 502 + 天地图静默直线），本次**未 push**；部署前线上症状不变。
2. **行为变更（预期）**：天地图"空结果"从"假成功直线"变为显式报错；用户会看到错误提示而不是直线。若上游对某类 OD 对长期返回空体，需靠高德兜底（面板已提供一键换源）。
3. **v4 骑行 500 km 上限**：高德 v4 骑行最大支持 500 km，跨省长途会返回上游错误（现在会带 `errmsg`/`errcode` 映射后的可读错误，不再是 502 unknown）。
4. **包体积门禁既有漂移**未处理（同上，未改基线）。
5. **UI 约定棘轮提示**：硬编码 hex 169 < 基线 172，可 `--update` 收紧（与本次无关，未执行）。
6. **诊断副作用**：取证阶段在 `negiao-webgis.hf.space` 签发 3 个访客会话，并消耗约 13 次天地图 `drive`、4 次高德 direction 配额。
