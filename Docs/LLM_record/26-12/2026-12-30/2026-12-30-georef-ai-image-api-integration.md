# AI 影像地理重建集成通用生图 API 设计与实施记录

- **日期与时间**：2026-12-30 17:30 (Asia/Shanghai)
- **需求来源**：用户希望将通用生图 API（`URL + Token + 参照图 + Prompt`）直接集成到「AI 影像地理重建（GeorefStudio）」中，重新设计第 3 步（重建）以支持三种通道（本平台提供 API / 用户自带 API / 手动到第三方平台生图回传），打通端到端流畅流程并方便用户填入 API 进行测试。

## 1. 任务目标与验收标准

1. **三通道第 3 步重构（栅格 GeoTIFF 模式）**：
   - `platform`（平台 API）：读取管理员在后台配置的 L2 生图 API（Key 仅留后端，不回传前端）。
   - `custom`（自定义 API）：用户填入 `API URL + Token +（可选）模型 / 协议 / 扩展参数`，经后端 SSRF 护栏安全转发避免浏览器 CORS 阻塞；可选本地 `localStorage` 记住配置与一键清除。
   - `manual`（手动 / 第三方平台）：保留原有「上传外部生成图 + sidecar」回注流程与推荐第三方平台提示。
   - 保留原有 `model3d`（3D Tiles）重建模式不变。
2. **通用协议适配（兼容主流生图网关与原生协议）**：
   - 自动识别并支持 `auto` / `openai_edits`（multipart `/images/edits`）/ `openai_chat`（`/chat/completions` 多模态）/ `openai_generations`（`/images/generations` JSON 图生图）/ `gemini`（`:generateContent`）/ `generic_multipart`。
   - 通用响应提取：支持原始图片二进制、OpenAI `b64_json` / `url`、Chat `images` 与 Markdown/DataURI、Gemini `inlineData` 与常见嵌套字段；若返回 URL，经逐跳 SSRF 校验下载并限制体积。
3. **一次往返自动回注与暂存**：
   - 若已带坐标元数据（第 1 步自动带入 `.georef.json`、用户补传 `.georef.json`/ZIP，或参照图 PNG 内嵌 `georef` tEXt），生图成功后后端直接执行 `restore_geotiff` 并暂存 GeoTIFF + 原始 AI 生成图，前端立即点亮「进入第 4 步矢量化（复用缓存）」「下载 GeoTIFF」「加载到地图」「下载 AI 原图」与前后对比预览。
   - 若无坐标元数据，返回生图结果（含 `image_base64` 与预览图），提示用户下载原图或补传坐标后重建。
4. **安全与平台红线合规**：
   - 严格 SSRF 校验（禁内网/回环/CGNAT/元数据 IP、DNS 实时复判、禁自动重定向、逐跳下载校验）。
   - 通道严格隔离：`custom` 绝不读取平台 Key；`platform` 忽略请求端 URL/Token。
   - 错误与日志脱敏，绝不泄露 `api_token`。
   - 全部新增/修改代码遵守 HF Space 合规红线（无代理/隧道/反爬/keep-alive/运行时下载执行）。
5. **验收标准**：
   - 后端单测（协议识别、请求构建、响应提取、SSRF 拦截、通道隔离、暂存下载/原图下载、权限 403）全绿。
   - 前端单测（参照图自动继承、提示词同步与覆盖、自定义配置保存/清除、三通道切换、生成与自动暂存联动、取消静默处理、真实编译模板零警告挂载）全绿。
   - 全仓门禁（`CheckStructureTree` / `CheckDocumentation` / `CheckConfigRegistry` / `CheckDomainDeps` / `CheckVueParadigm` / `CheckUiConventions` / `CheckVersionConsistency` / `CheckArchGuardrails` / `CheckBundleBudget`）、`check_app_import.py`、前后端 typecheck / lint / test / build 全绿。

## 2. 现状与影响模块分析

- `backend/domains/tiles/georef/router.py` 当前已达 **836 行**（接近 `CheckArchGuardrails.py` 850 行上限），新增路由必须拆出独立模块 `ai_generate_router.py`，保持 `router.py` 原状不超限。
- `frontend/src/domains/common/data-import/components/GeorefStudio.ts` 当前 **629 行**（接近 700 行上限），新增 AI 生图状态机与界面必须拆入 `composables/useGeorefAiGenerate.ts` 和 `components/GeorefAiGenerateWorkbench.vue/.ts`。
- `frontend/src/domains/common/user/components/ApiKeysManagementPanel.ts` 当前 **468 行**，追加管理员平台生图 API 配置卡后预计约 550 行，安全低于 700 行上限。
- 配置体系：新增 L1 `GEOREF_AI_GENERATE_TIMEOUT_SECONDS` 须同时登记 `backend/config/catalog.py` 与 `deploy/.env.example`，且调用点字面量默认值须严格为 `120`；L2 参数存入 `system_config` 表（复用 `api.auth.system_config`）。
- 暂存缓存 `raster_cache.py` 需扩展可选原图文件（`{raster_id}.src`）支持按需下载 AI 原始生成图，且共享用户隔离与 TTL/容量淘汰逻辑。
- 前端包体积：所有新增 AI 生图 API 与组件均保留在懒加载的 `GeorefStudio` 与 `ApiKeysManagementPanel` 分片内，不污染首屏闭包。

## 3. 选定方案与架构

- **后端拆分**：
  - `backend/domains/tiles/georef/ai_generate_config.py`：L2 配置存取（公开态仅暴露 `is_configured/model/protocol/api_host`）、协议归一化与 `extra_body` JSON 校验。
  - `backend/domains/tiles/georef/ai_generate_engine.py`：SSRF 校验、协议自动推断、请求构建、通用响应提取、安全下载图片 URL、Pillow 校验与缩略预览生成。
  - `backend/domains/tiles/georef/ai_generate_router.py`：挂载 `/api/georef/ai-config`、`/api/georef/ai-generate`、`/api/georef/staged/{raster_id}/source-image` 与管理员路由 `/api/admin/georef/ai-config`（独立并发信号量 4 槽，避免外部网络等待挤占本地 rasterio 计算槽位）。
  - `backend/domains/tiles/georef/raster_cache.py`：扩展可选原图持久化与 `get_staged_source_image`。
- **前端拆分**：
  - `frontend/src/api/georef.ts`：新增类型定义与 5 个 API 封装。
  - `frontend/src/domains/common/data-import/composables/useGeorefAiGenerate.ts`：管理三通道、参照图自动绑定与替换、提示词与第 2 步自动同步/手动覆盖、自定义配置本地保存/清除、请求生成与结果回写。
  - `frontend/src/domains/common/data-import/components/GeorefAiGenerateWorkbench.vue/.ts`：4 要素紧凑表单（API 配置 / 参照图 / 提示词 / 坐标元数据）与前后对比结果卡。
  - `frontend/src/domains/common/data-import/components/GeorefStudio.vue/.ts`：第 2 步增加「前往第 3 步」引导按钮；第 3 步在栅格模式下呈现三通道切换条与共享暂存 GeoTIFF 结果卡；吸底主按钮随通道智能切换。
  - `frontend/src/domains/common/user/components/ApiKeysManagementPanel.vue/.ts`：新增管理员「AI 影像重建 · 平台生图 API 配置」卡片（Key 输入沿用 `type="text"` + CSS 遮蔽避免密码管理器误填）。
- **UI 与规范约束**：零 `transition: all`、零原生 `<select>`、零内联 `<svg>`、零硬编码 6 位 hex 色值、零数字 `z-index`、触屏 `pointer: coarse` ≥40px 热区；Vue 3 类实例组件 prop getter 与 prop 严格同名。

## 4. 变更文件清单

### 后端
- `backend/config/catalog.py`：登记 L1 `GEOREF_AI_GENERATE_TIMEOUT_SECONDS`（默认 `120`）。
- `deploy/.env.example`：登记 `GEOREF_AI_GENERATE_TIMEOUT_SECONDS=120` 及 L2 `georef_image_api_*` 说明注释。
- `backend/domains/tiles/georef/ai_generate_config.py`（新增）：平台级生图 API L2 运行时配置（`system_config`）、公开脱敏视图与 `extra_body`/协议校验。
- `backend/domains/tiles/georef/raster_cache.py`：扩展可选 AI 原始生成图暂存（`{raster_id}.src`）、统一容量淘汰与 `get_staged_source_image`。
- `backend/domains/tiles/georef/ai_generate_engine.py`（新增）：SSRF 防护、多协议自动识别与请求构建、通用 JSON/二进制响应提取、逐跳安全图片下载、Pillow 校验与缩略预览生成、Token 脱敏。
- `backend/domains/tiles/georef/ai_generate_router.py`（新增）：`/api/georef/{ai-config,ai-generate,staged/{raster_id}/source-image}` 与 `/api/admin/georef/ai-config`（独立 4 槽并发信号量）。
- `backend/app.py`：挂载 `georef_ai_router` 与 `georef_ai_admin_router`。
- `backend/tests/test_georef_ai_generate.py`（新增）：协议识别、请求头/载荷构建、通用响应提取、SSRF 与重定向拦截、Token 脱敏、通道隔离、暂存原图与管理员 403 回归。

### 前端
- `frontend/src/api/georef.ts`：新增生图 API 类型与 5 个请求函数（`apiGeorefAiConfig`、`apiGeorefAiGenerate`、`apiGeorefDownloadStagedSourceImage`、`apiAdminGetGeorefAiConfig`、`apiAdminUpdateGeorefAiConfig`）。
- `frontend/src/domains/common/data-import/composables/useGeorefAiGenerate.ts`（新增）：三通道状态机、第 1 步参照图自动继承与替换、第 2 步提示词自动同步与手动覆盖、自定义配置 `localStorage` 记住/清除、一次往返生成与自动回注暂存、静默取消。
- `frontend/src/domains/common/data-import/components/GeorefAiGenerateWorkbench.vue/.ts`（新增）：4 要素配置工作台（API 配置 / 参照图 / 提示词 / 坐标元数据）与前后对比结果卡（`setRefInput` 避免模板内 TS 类型断言）。
- `frontend/src/domains/common/data-import/components/GeorefStudio.vue/.ts`（651 行 < 700）：第 2 步新增「前往第 3 步」引导按钮；第 3 步栅格模式集成 `platform / custom / manual` 三通道切换条；`<input ref="sidecarInput">` 常驻挂载供全通道共享；吸底主按钮随通道智能切换。
- `frontend/src/domains/common/user/components/ApiKeysManagementPanel.vue/.ts`（599 行 < 700）：新增管理员「AI 影像重建 · 平台生图 API 配置」卡片（Key 采用 `type="text"` + CSS 遮蔽）。
- `frontend/src/locales/{zh-CN,en-US}/{misc,admin}.ts`：补齐全部双语文案。
- `frontend/tests/georef/georefAiGenerate.test.ts`（新增）与 `frontend/tests/georef/georefStudioPanel.test.ts`（更新 mock）。

### 文档
- `Docs/Guide/backend-structure.md`、`Docs/Guide/frontend-structure.md`、`Docs/Architecture/ai-image-georeference-reconstruction.md`。

## 5. 实测验证结果

### 自动化验证（本轮改动均已通过）
- `backend`: `uv run python scripts/check_app_import.py` → `[OK] import app 通过（桩三方：无）`，157 条路由无 `/proxy/*` 或 `/tiles/*`。
- `backend`: `uv run pytest -q --basetemp <scratch>` → **`860 passed, 7 warnings, 53 subtests passed in 13.58s`**（注：直接不带 `--basetemp` 运行会因 Windows 默认临时目录 `pytest-of-NEGIAO` 权限被拒导致 33 个 `tmp_path` fixture setup `WinError 5`）。
- `frontend`: `npm run typecheck` → **0 错误**。
- `frontend`: `npx eslint src --max-warnings=0` → **0 错误 / 0 警告**。
- `frontend`: `npx vitest run tests/georef` → **`9 passed (9 files), 49 passed (49 tests)`**（含 `georefAiGenerate.test.ts` 与 `georefStudioPanel.test.ts`，零 Vue 警告）。
- `frontend`: `npm run build` → **PASS (`built in 10.04s`)**；懒加载分片 `GeorefStudio-CvRl51PU.js` = `148.23 kB` / gzip `37.11 kB`。
- 入口包泄露检查：`index--PGxqSn9.js`（87.08 kB gzip）与 `rolldown-runtime`（0.64 kB gzip）均不含 `aiChannelPlatform` / `georefAiTitle` / `aiGenerateAndRestoreBtn` / `georef_image_api`。
- 仓库门禁：
  - `CheckDocumentation.py` → 后端 214/214、TODO 48/48，漏登记 0、幽灵 0。
  - `CheckConfigRegistry.py -q` → 全部通过。
  - `CheckDomainDeps.py frontend/src` → `TOTAL: 0`。
  - `CheckVueParadigm.py frontend/src` → `91/91` 全部通过。
  - `CheckVersionConsistency.py` → `OK V3.7.64`。
  - `CheckArchGuardrails.py --quiet` → `FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`。
- UI 约定差异核查：本轮 diff 内零 `transition: all` / 零原生 `<select>` / 零内联 `<svg>` / 零新增 6 位 hex / 零数字 `z-index`。
- HF Space 红线扫描：仅命中既有体积云 `maxRayDistance` 已知假阳性，`deploy/.env` 基线 `ENV-BASELINE-CLEAN`。

### 基线既有问题（均源自前置提交 `8c5aab43 debug:常规bug修复`，与本任务无关）
- `CheckStructureTree.py`：`overlayDialog.ts` 未登记，`UiConfirmHost.{ts,vue}` 与 `UiDialog.{ts,vue}` 已删未移出文档。
- `CheckUiConventions.py`：`GlobalLoading.vue` 新增原生 `<select>`、1 处 `<svg>`、6 处硬编码 hex（均不在本轮改动文件内）。
- `CheckBundleBudget.py`：`home_view_closure_gzip_kb` 518.21 kB（较基线 -59.10 kB）、`cesium_container_closure_gzip_kb` 747.70 kB（较基线 -86.14 kB）；`entry_closure_gzip_kb` 87.72 kB（+3.76）与 `landing_view_closure_gzip_kb` 115.92 kB（+2.74）超出基线。
- 全量 `vitest run`（219 文件 / 1515 用例）：其余 2 个失败文件为 `tests/cesium/georefTilesetImport.test.ts`（mock 缺 `DEFAULT_GEOREF_TILESET_BRIGHTNESS`）与 `tests/ui/uxInteractionClosure.test.ts`（`CesiumDataImportDialog.vue` 精简为占位组件），均属 `8c5aab43` 引入。

### 待用户实机 / 人工验证
- 填入真实第三方生图 API（如 OpenAI 兼容或 Gemini 协议）端到端测试出图、自动回注、加载到地图与第 4 步矢量化。
- 管理员在后台配置平台生图 API 后复测 `platform` 通道与密钥隔离。
- 真实浏览器视觉验收亮/暗主题与移动端 `pointer: coarse` ≥40px 触控区。

## 6. 遗留与风险

- 暂存缓存 `raster_cache.py` 仍为单进程临时目录；若多 worker 横向扩容需迁移共享对象/Redis 缓存。
- 自定义 API 配置若勾选「在当前浏览器记住」，API Token 会明文保存在当前浏览器 `localStorage`（仅便于用户本地测试），界面已提供「清除」按钮与不勾选开关。
- 部分小众第三方网关若使用非标准字段名，可通过协议下拉切换 `generic_multipart` 或在高级参数中补充 `extra_body` JSON 适配。
- 实施过程中修正 1 处模板编译问题：`GeorefAiGenerateWorkbench.vue` 内联 `:ref` 含 TS 类型断言导致 Vite 生产构建报 `PARSE_ERROR`，已改为 `controller.setRefInput` 方法绑定并通过构建与编译模板单测。

## 7. 追加更新：Magpie（`ai.negiao.cn`）对齐、免登录扣额度与实测全链路打通（2026-12-30 17:48）

- **用户需求**：对齐 `magpie` 代理的生图 API（`https://ai.negiao.cn/v1/images/edits`，`workbuddy-ai/hy-image-3.5`），「生图只需要耗费用户额度，不要求登录」，并实测第 1 → 2 → 3 → 4 步全链路。
- **增量改动**：
  - `backend/config/catalog.py`、`deploy/.env.example`：`GEOREF_AI_GENERATE_TIMEOUT_SECONDS` 默认上调至 `180`；新增 L2 `GEOREF_AI_QUOTA_COST`（默认 `10`）。
  - `backend/domains/tiles/georef/ai_generate_config.py`：新增 `get_georef_ai_quota_cost_sync()` 与 `quota_cost` 字段存取/公开透出（`1..1000`）。
  - `backend/domains/tiles/georef/ai_generate_engine.py`：`openai_edits` 默认附带 `n="1"`，支持平台 `extra_body["size"]` 兜底且允许请求显式 `size` 覆盖；COS 图片下载超时上调至 `min(timeout_seconds, 120)`；`_get_timeout_seconds` 默认值对齐 `180`。
  - `backend/domains/tiles/georef/ai_generate_router.py`：保持 `require_api_access_or_guest_noconsume`（免登录游客可用）；`platform` 模式调用上游前执行只读配额预检（不足立即返回 `402 QUOTA_EXCEEDED`），上游**成功后**才扣减 `quota_cost`（失败绝不扣费）；`custom` 模式零平台扣费。
  - `frontend/src/api/georef.ts`、`useGeorefAiGenerate.ts`、`GeorefAiGenerateWorkbench.vue`、`ApiKeysManagementPanel.{ts,vue}` 与双语词条：平台卡片展示「每次 {cost} 额度 · 免登录可用」与可选 `size` 覆盖输入；成功同步 `setCachedQuotaSnapshot`；`402` 走 `notifyQuotaExhausted` 且不双弹 toast；后台新增「每次生图消耗额度」配置项。
  - 单测：`backend/tests/test_georef_ai_generate.py` 与 `frontend/tests/georef/georefAiGenerate.test.ts` 覆盖 402 预检、游客扣费、失败免扣、自定义免扣、`n=1` 与 `size` 优先级。
- **真实 Magpie 端到端实测结果（免登录游客会话，独立临时 SQLite）**：
  - 管理端配置 `POST /api/admin/georef/ai-config`（`https://ai.negiao.cn/v1/images/edits` / `workbuddy-ai/hy-image-3.5` / `openai_edits` / `extra_body={"size":"2048x2048","n":"1"}` / `quota_cost=10`）→ **HTTP 200**；游客 `GET /api/georef/ai-config` 仅返回 `is_configured/model/protocol/api_host/quota_cost`，无密钥泄露。
  - 第 1 步 `GET /api/georef/estimate` → **HTTP 200**（`z18` / `49` 瓦片 / `1536×1536` / `~0.52 m/px`）；本机直连导出 `gac-geo.googlecnapps.club` 超时 `504 GEOREF_UPSTREAM_UNREACHABLE`，后续步骤使用实有第 1 步导出包 `E:\Google\georef_3_1535.png` + `.georef.json` 继续验证。
  - 第 2 步：`croplandParcel` 提示词（675 字符，1:1）。
  - 第 3 步（真实调用 `ai.negiao.cn`）`POST /api/georef/ai-generate` → **HTTP 200（28.8s）**：`protocol_used=openai_edits`，安全拉取腾讯云 COS 香港 `2048×2048` RGB PNG（5.98 MB），自动回注暂存 GeoTIFF（9.69 MB，`raster_id=0c3fa7f42f5544618f07804b398d1128`），四角误差 **`0.00000396°`**（< 0.45 m），无宽高比/降采样告警；游客配额正确扣为 `used=10, remaining=90`。`/staged/{id}/download` 与 `/staged/{id}/source-image` 均 HTTP 200。
  - 第 4 步（零上传 `raster_id` 复用）：`/vectorize/inspect` HTTP 200（`2048×2048`, `EPSG:3857`, `parcel_ratio=0.2755`, 12 色）；`/vectorize`（`parcel_instances`）HTTP 200，提取 **129 个耕地多边形**，测地线总面积 **`277,131.84 m²`**，拓扑修复 `0`。
  - 配额耗尽校验：`used=95, remaining=5, cost=10` 时 `POST /api/georef/ai-generate` → **HTTP 402（0.02s）** `QUOTA_EXCEEDED`，未触达上游。
- **二次全量回归**：
  - 仓库门禁：`CheckConfigRegistry`、`CheckDocumentation`、`CheckDomainDeps`、`CheckVueParadigm`、`CheckArchGuardrails` 全绿。
  - 后端：`check_app_import.py` 通过（157 条路由，无桩）；`uv run pytest -q --basetemp <scratch>` **`861 passed, 7 warnings, 53 subtests passed in 11.10s`**。
  - 前端：`npm run typecheck`、`npx eslint src --max-warnings=0`、`npx vitest run tests/georef`（`9 files / 49 passed`）、`npm run build`（`built in 9.60s`）全绿。
- **待用户实机确认**：
  - 在管理员后台实际写入 `ai.negiao.cn` 配置与 `sk-magpie-key-*` 后，通过浏览器打开「AI 影像地理重建」点击验证 UI 展示、地图自动加载与亮/暗/移动端体验。
