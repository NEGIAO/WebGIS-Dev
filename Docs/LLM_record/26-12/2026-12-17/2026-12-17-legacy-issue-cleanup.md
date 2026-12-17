# 2026-12-17 历史遗留问题集中清理：云画质断言、贴地死导出与文档链接治理

## 日期与时间

2026-12-17 15:00（UTC+8）

## 任务等级

L2 常规（跨前后端与文档的历史遗留清理：修复 HEAD 存量测试失败、删除死导出、收编贴地工具导出、修正文档断链与过时配置说明、更新 TODO 台账；不动目录结构 / 依赖 / 配置架构 / DB）

> **版本说明**：HEAD 为 V3.7.38（2026-12-16）。本次为独立 L2 任务，按 Force_command §5 递增修订号至 **V3.7.39**。暂存区已有用户先前暂存的 4 个文件（`.github/traffic.json`、`.github/workflows/pre-check.yml`、`frontend/package-lock.json`、`frontend/package.json`），本次不触碰、不代提交。
>
> **第二轮（历史遗留审计）**：为响应「可能存在的历史遗留问题全部解决」，运行只读审计 Workflow（4 个并行维度：测试与配置、文档完整性、TODO 台账、代码遗留；共 60 项发现），将可在仓库内闭环的 L2 项全部实施（见「修改内容 §6」），需决策 / L3 / 实机 / 用户暂存区阻断项登记到 `Docs/TODO/bugfix-optimization-plan.md` 2026-12-17 小节。

## 问题分析（核心症状 → 根本原因 → 受影响模块）

用户要求「查看项目中可能存在的历史遗留问题并全部解决」。按 `Docs/TODO/bugfix-optimization-plan.md`（滚动修复主规划 / 顺带发现唯一登记处）、`Docs/TODO/README.md` 活跃方案与当前代码 / 测试实跑逐项核对，确认以下仍成立、可在仓库内闭环的遗留项：

| # | 症状 | 根本原因 | 受影响模块 |
|---|---|---|---|
| 1 | 全量 `npx vitest run` 固定 1 项失败：`tests/cesium/cloudRenderBudget.test.ts` 断言 `smooth.layer0Coverage = 0.28`，实际 `0.20`（743 passed / 1 failed / 744） | V3.7.36 重写三档预设时把 `smooth.layer0Coverage` 与 `balanced.layer1Coverage` 从 V3.7.35 的 `0.28` 改为 `0.20`，同批测试仍断言 `0.28`。**用户确认 `0.20` 是主动优化的观感参数**，因此修正方向为保留预设 `0.20`、更新测试断言与注释，而非回滚预设 | `frontend/src/domains/cesium/modules/cloud/cloudQualityPresets.ts`、`frontend/tests/cesium/cloudRenderBudget.test.ts` |
| 2 | `forceDataSourceClampToGround` 仍为 `export`，但 `frontend/src` 已无任何调用方（仅测试引用） | V3.7.35 贴地统一化后 `vectorGroundStrategy` 改为逐实体调用 `forceEntityClampToGround`，旧的「整数据源强制贴地」包装成为死导出；TODO「贴地统一化 P3 收尾」登记待删 | `frontend/src/domains/cesium/composables/dataImport/loaders/utils.ts`、`frontend/tests/portrayal/renderingRegressions.test.ts` |
| 3 | `terrainClampService` 仍 `export isTerrainEnabled`，约定「全局只允许 `terrainReadiness` 调用」无法由导出边界保证 | 判定函数与「唯一时序权威」分居两文件，`terrainClampService.clampDataSourceToGround` 内部也直接调用它 | `frontend/src/domains/cesium/composables/terrain/terrainClampService.ts`、`terrainReadiness.ts` |
| 4 | `frontend/README.md` 存在断链与过时配置说明：`../README.md#-架构文档` 锚点在根 README 已不存在；「🔧 环境变量」称「根目录 `.env`」并复制一份已过期的 `VITE_*` 样例，实际 env 已迁 `deploy/.env` / `deploy/.env.local`（Vite `envDir=../deploy` 按 mode 二选一） | V3.7.22 起根 README 重构去掉「架构文档」标题；配置三层改造后 env 文件统一迁入 `deploy/`，前端 README 未同步，且违反 §4「配置清单只在 .env.example + catalog.py，文档不复制清单」 | `frontend/README.md` |
| 5 | `Docs/Guide/CHANGELOG.md` 有 49 条相对链接断裂（`LLM_record/...`、`Docs/LLM_record/...`、`Architecture/...` 少 `../`；`.js` 旧路径已改 `.ts`），`Docs/TODO/archive/` 另有 5 条同类断链 | 历史条目撰写时路径基准写错 / 文件重命名后未回改；2026-12-13 审查已登记「历史相对链接断裂」为文档治理遗留，要求「仅逐项修链接目标并保持历史正文事实」 | `Docs/Guide/CHANGELOG.md`、`Docs/TODO/archive/*.md` |
| 6 | TODO 台账多处以 `- [ ]` 保留已落地项（如 `ControlsPanel` 域归属、README 版本一致性脚本、`dev:reset` 脚本、`Object.assign` 清零等），易被后续会话误判为待办 | 历次收口只改正文备注、未勾选复选框 | `Docs/TODO/bugfix-optimization-plan.md` |

> 说明：以下类别经核对**不在本轮可解范围**，保持登记不施工：需实机/GPU/触屏验收（大文件导入、贴地、Turnstile 真 key、外部 Worker、真实图源）、需用户/产品决策（baimo 白膜 CDN、HF 国内可达性、TopBar 36px 重设计、URL z 语义兜底、GLB 下沉等）、L3 架构级（结构树门禁扩展、ESLint 大版本锁定、逐体贴地 P2 等）、外部仓库/部署面（tile-proxy、Cloudflare Rocket Loader、OSM 代理）。
>
> **第二轮审计补充（60 项发现分类）**：① 已实施（L2 可闭环）：底图目录文案硬编码 i18n（#2）、前端无引用文件/死导出/兼容参数（#3/#4/#6/#7/#8/#9/#10/#11）、后端死函数与 4 处 `_iso_now` 重复（#11/#13）、`parseFiniteNumber`/`formatZParam` 与 `stripTrailingSlash`/`withTrailingSlash` 重复实现（#14）、2 个死配置键（#15）、Vitest 写盘（#13）、`MIN_PRESET_COUNT` 过期（#11）、UI 基线收紧（#10）、结构树/架构文档与 TODO 过期条目（#1/#2/#5/#9/#12/#15）、`project-structure.md` 漏登记（文档维度 #1）。② 未施工（已登记本文件/`bugfix-optimization-plan.md` 2026-12-17 节）：CI 删除测试、pre-check 未跑 `shaders:check`、`package.json` 的 `format`/`docs:index`/`protobufjs`（均位于用户暂存区）、`pytest` dev 依赖需重生成 `uv.lock`、`build:analyze` env 选择、`tests` 不在 tsconfig/lint、`CheckStructureTree` basename 比对（L3）、`HEX_RE` 3 位简写（需决策）、`.env.example` 默认值冲突（需决策）、20+ 死代理配置键（需外部确认）、在线镜像 `session_sig` P2（需线上联调）、`identifyPresentation` 内联兜底色（需主题注入方案）。

## 候选方案对比 → 选定方案

1. **云画质断言不一致**：初版按 V3.7.35 基线把预设恢复为 `0.28`；**用户明确指示 `0.20` 是其主动优化**，改为选定方案：保留预设 `0.20`，把测试断言改为 `0.20` 并在测试中加注释说明「有意区别于 V3.7.35 的 0.28，勿改回」。
2. **死导出 `forceDataSourceClampToGround`**：a) 保留导出；b) 删除包装函数并把测试改为逐实体调用 `forceEntityClampToGround`（选定）。`frontend/src` 零调用，保留只会误导新代码绕开统一策略。
3. **`isTerrainEnabled` 导出**：a) 保持现状；b) 把判定函数移入 `terrainReadiness.ts`（唯一时序权威）并由 `terrainClampService` 从该模块导入（选定）。无循环依赖（`terrainReadiness` 仅类型导入 `GroundCtx`），外部调用面从两个模块收敛为一个导出点。
4. **前端 README 过时环境变量说明**：按 §4 SSOT 删除复制清单，改为指向 `deploy/.env.example` / `deploy/.env` / `deploy/.env.local` 的说明；断链锚点改指根 README「按意图导航」（含「理解架构」入口行）。
5. **CHANGELOG / archive 断链**：只改链接目标（补 `../` / 改 `.ts` / 改 `../bugfix-optimization-plan.md`），不改正文文字与版本号；4 条目标日志在仓库中确实不存在的链接保持原样并在遗留节说明，不臆造目标。
6. **TODO 台账**：只勾选经代码/门禁实测确认已落地的项并注明证据；新增本轮收口小节。

## 影响范围

- 体积云画质测试断言改为与用户主动优化的预设一致（`smooth.layer0Coverage = 0.20`、`balanced.layer1Coverage = 0.20`），预设值本身未改动；
- Cesium 贴地工具模块的导出面与测试调用方式（行为不变）；
- 前端 README 环境变量章节、CHANGELOG 历史链接、TODO 归档方案链接与滚动规划台账（纯文档）。

## Mermaid（§2.9：≥3 文件协同）

```mermaid
flowchart LR
  subgraph 云预设
    P[cloudQualityPresets.ts<br/>保持用户优化值 0.20 不变] --> T[cloudRenderBudget.test.ts<br/>断言改为 0.20 转绿]
  end
  subgraph 贴地导出收编
    U[loaders/utils.ts<br/>删除 forceDataSourceClampToGround 导出] --> S[vectorGroundStrategy.ts<br/>forceEntityClampToGround 唯一入口]
    U --> R[renderingRegressions.test.ts<br/>改为逐实体调用]
    TR[terrainReadiness.ts<br/>isTerrainEnabled 唯一导出点] --> TC[terrainClampService.ts<br/>从 terrainReadiness 导入]
  end
  subgraph 文档治理
    FR[frontend/README.md<br/>断链 + env 说明] --> DOC[CHANGELOG.md / TODO archive<br/>链接目标修正]
    DOC --> TODO[bugfix-optimization-plan.md<br/>勾选已落地项]
  end
```

## 修改内容

### 1. 体积云画质预设保持用户优化值 0.20、修正测试断言

- `frontend/src/domains/cesium/modules/cloud/cloudQualityPresets.ts`：**保持** `smooth.layer0Coverage = 0.20`、`balanced.layer1Coverage = 0.20`（用户确认为主动优化的观感参数，不恢复 V3.7.35 的 `0.28`）。
- `frontend/tests/cesium/cloudRenderBudget.test.ts`：`smooth.layer0Coverage`、`balanced.layer1Coverage` 断言由 `0.28` 改为 `0.2`，并在用例内加注释说明「覆盖率 0.2 是用户主动优化的观感参数，有意区别于 V3.7.35 的 0.28，勿改回」。
- 过程记录：初版曾按 V3.7.35 基线把预设改为 `0.28`，用户指出 `0.20` 为主动优化后按上述方案修正。

### 2. 贴地模块导出收敛

- `frontend/src/domains/cesium/composables/dataImport/loaders/utils.ts`：删除死导出 `forceDataSourceClampToGround`（`frontend/src` 0 调用；`vectorGroundStrategy` 直接逐实体调用 `forceEntityClampToGround`）；重写 `forceEntityClampToGround` 的 JSDoc（`@param {object} entity`、`@returns {boolean}`）；更新 `raiseClampedBillboards` 上方注释中过时的调用方说明。
- `frontend/tests/portrayal/renderingRegressions.test.ts`：改导入 `forceEntityClampToGround`，两处 `forceDataSourceClampToGround(data, C)` 改为 `for (const entity of data.entities.values) forceEntityClampToGround(entity, C)`，断言不变。
- `frontend/src/domains/cesium/composables/terrain/terrainReadiness.ts`：`isTerrainEnabled` 函数体移入本模块并改为模块内非导出（保留 `instanceof` + `constructor` 兜底实现），删除对 `terrainClampService` 的反向导入；头部约定注释改为「`isTerrainEnabled` 只在本模块定义（不导出），其余模块一律经 `isTerrainReady` 判定」。
- `frontend/src/domains/cesium/composables/terrain/terrainClampService.ts`：删除 `export function isTerrainEnabled` 及其 JSDoc；新增 `import { isTerrainReady } from './terrainReadiness'`；`clampDataSourceToGround` 中 `isTerrainEnabled(viewer, Cesium)` → `isTerrainReady(viewer, Cesium)`（`isTerrainReady` 实现为 `!!isTerrainEnabled(...)`，语义一致，无循环依赖——`terrainReadiness` 只 `import type` `GroundCtx`）。

### 3. 文档断链与过时配置说明

- `frontend/README.md`：
  - 「🔧 环境变量」整段重写：删除过期「根目录 `.env`」与旧 `VITE_*` 样例块，改为说明 `VITE_*` 唯一权威清单在 `deploy/.env.example`，Vite 关闭默认 env 加载，按 mode 二选一：`mode=production`（`npm run build`）读 `deploy/.env`，其余（`npm run dev` / `build:analyze`）读 `deploy/.env.local`，并链接 `Docs/Guide/configuration.md`（与 `frontend/vite.config.ts` L54-69 / L83-120 实现一致）。
  - 架构文档段断链 `../README.md#-架构文档`（根 README 已无该标题）→ `../README.md#-按意图导航`，正文同步改为「完整跳转索引见根 README『按意图导航』」。
- `Docs/Guide/CHANGELOG.md`：修复 45 条历史相对链接（`LLM_record/...` → `../LLM_record/...`、`Docs/LLM_record/...` → `../LLM_record/...`、`Architecture/...` → `../Architecture/...`、`firstPersonFlyController.js` → `.ts`、`vite.config.js` → `.ts`），仅改链接目标，不改历史正文与版本号。余 4 条目标日志文件在仓库中不存在，保留原样。
- `Docs/TODO/archive/2026-11-30-unified-query-source-registration-plan.md`、`Docs/TODO/archive/requestrendermode-plan.md`：`](../LLM_record/` → `](../../LLM_record/`（各 2 条）；`Docs/TODO/archive/next-sprint-bugfix-and-optimization.md`：`](./bugfix-optimization-plan.md)` → `](../bugfix-optimization-plan.md)`（3 条）。

### 4. TODO 台账收口

`Docs/TODO/bugfix-optimization-plan.md`：
- 勾选并注明结论：P0 云画质断言不一致（已修）、贴地统一化 P3 的 `forceDataSourceClampToGround` 仍 export / `terrainClampService` 仍 export `isTerrainEnabled`（已收敛）、V3.5.17 的 `request-range-sample` 未接线与 `sampledRangeMap` 全局共享（CHANGELOG V3.5.32 已删除采样链，全仓 0 命中）、ControlsPanel 域归属（已迁 `common/shell/`）、`dev:reset`（脚本已落地）、`CheckVersionConsistency.py`（已落地并接门禁）、TOCPanel `Object.assign(this, ...)` mixin（已改逐字段赋值）、js→ts 迁移期 tsc 错误快照（`vue-tsc --noEmit` 0 错误）、V3.7.16 日志口径失实（已订正）、README 版本演进表超 3 行（已收敛，V3.7.39 批次保持 3 行）、2026-12-13 历史 CHANGELOG 相对链接（已修 45/49，余 4 条目标缺失）。
- 末尾新增「### 2026-12-17 遗留清理」小节登记本轮结果（见 §遗留与风险）。

### 5. 版本与结构树

- `README.md`：项目简介「当前版本 V3.7.38」→ `V3.7.39`；版本演进表首行插入 V3.7.39 并删除最旧的 V3.7.36 行（保持恒定 3 行）；页脚 `<sub>V3.7.39 · 开发中 · 最后更新 2026-12-17</sub>`。
- `Docs/Guide/CHANGELOG.md`：顶部新增 `### V3.7.39 (2026-12-17) — 历史遗留问题清理：体积云预设基线恢复、贴地死导出收敛与文档链接治理（L2）` 条目。
- `Docs/Guide/project-structure.md`：`Docs/LLM_record/26-12/` 树下登记 `2026-12-17/` 与 `2026-12-17-legacy-issue-cleanup.md`，并在 `26-12/` 目录摘要追加文件名。

### 6. 历史遗留审计清理（第二轮）

#### 6.1 底图目录文案 i18n

- `frontend/src/locales/zh-CN/ui.ts`、`frontend/src/locales/en-US/ui.ts`：新增顶层命名空间 `basemapCatalog`（`searchPlaceholder`、`clearSearch`、`noMatch`、`proxyTagTitle`、`twoDOnly`、`enterUrl`、`officialServices`、`customUrlPlaceholder`、`wmsLayer`、`wmtsLayer`、`enumerating`、`categories.{service,recommended,imagery,terrain,electronic,historical,vector}`、`coords.{WGS84,GCJ02,BD09,NONE,MIXED}`）。
- `frontend/src/domains/common/basemap/ui/useBasemapCatalogUi.ts`：`categoryLabel` / `coordLabel` 改走 `useLocale().t('basemapCatalog.categories.*')` / `coords.*`，`t` 返回键名（语言块未加载）时回退 `CATEGORY_LABELS` / `COORD_LABELS`。
- `frontend/src/domains/cesium/components/CesiumToolPanel.vue`：搜索占位、清空 aria、空态、3 处代理标记 `:title`、「仅二维地图」「输入 URL →」「官方影像服务」、自定义 URL 占位、WMS 图层、「（枚举中…）」全部改 `t()`。
- `frontend/src/domains/ol/layer/components/LayerControlPanel.{vue,ts}`：同类文案改 `t()`；类内新增 `public t` 字段并在构造函数注入 `useLocale().t`；WMS/WMTS 图层标签按 `detectedServiceInfo?.kind === 'wmts'` 区分 `basemapCatalog.wmtsLayer` / `wmsLayer`。

#### 6.2 前端死代码与兼容残留删除

- 删除文件：`src/domains/cesium/composables/dataImport/importUtils.ts`、`src/domains/cesium/composables/index.ts`（无引用 barrel）、`src/domains/cesium/modules/planar-route/utils/map.ts`、`src/workers/shpWorker.ts`、`src/domains/cesium/providers/terrain/util.ts`、`src/api/backend/routing.ts`、`src/api/backend/weather.ts`。
- `src/domains/cesium/composables/core/cesiumRuntime.ts`：删除 `CESIUM_CSS_URL`。
- `src/domains/cesium/modules/planar-route/wpml/actionCodec.ts`：删除尾部别名导出 `decodeActionGroupsFromWaypoint`。
- `src/workers/shpjs.d.ts`：注释指向改为 `domains/common/data-import/parsers/shpParser.ts`。
- `src/domains/cesium/composables/dataImport/dataSourceDisplay.ts`：删除未用导入与兼容转发导出 `applyEntityListOpacity`，删除死函数 `VectorStylePatch` / `applyVectorDataSourceStyle` / `setVectorLabelVisible`；`useCesiumRouteRendering.ts` 改直接从 `../dataImport/display/vectorColorScaling` 导入 `applyEntityListOpacity`。
- `src/domains/cesium/composables/dataImport/geoTiffUtils.ts`：删除 `readGdalNoData` 转发导出；`loaders/geotiffLoader.ts` 改从 `@common/data-import/rasterUtils` 导入 `parseNodataSpec` / `readGdalNoData`。
- `src/api/httpStatusMap.ts`：删除死函数 `classifyHttpStatus` / `isClientError` / `isServerError` / `isRetryable`。
- `src/domains/cesium/modules/planar-route/composables/useRouteCalc.ts`：删除死函数 `calculateRouteDuration` / `formatRouteDuration`。
- `src/domains/cesium/composables/layers/useCesiumLayers.ts`、`components/CesiumContainer.ts`：删除未用兼容选项 `backendBaseUrl` 与传参及 `BACKEND_BASE_URL` 导入。
- `src/api/backend/index.ts`、`location.ts`、`admin.ts`：移除 `weather` / `routing` 导出；删除死函数 `apiGeocode` / `apiSearchSuggest` / 已废弃 `apiGetLocationFromIP`；删除 6 个未用访问事件包装（`apiAdminListVisitEvents` / `apiAdminGetVisitEvent` / `apiAdminCreateVisitEvent` / `apiAdminUpdateVisitEvent` / `apiAdminDeleteVisitEvent` / `apiAdminSyncVisitEventToSupabase`）。
- `src/domains/ol/composables/useMapEventHandlers.ts`、`src/domains/ol/components/MapContainer.ts`：删除已废弃的 `queryRasterValueAtCoordinateRef` 接口字段、ref 创建、传参与赋值。

#### 6.3 重复工具函数收敛

- `frontend/src/domains/common/url-state/urlQueryReader.ts`：新增导出 `parseFiniteNumber` 与 `formatZParam`（唯一真源）；`app/composables/useHomeEngineSwitch.ts`、`domains/cesium/composables/layers/useCesiumUrlTracking.ts` 删除本地副本改导入；`domains/ol/composables/useMapStateHelpers.ts` 改为转发导出。
- `frontend/src/config/publicRuntime.ts`：导出 `stripTrailingSlash` / `withTrailingSlash`，删除未使用的 `TIANDITU_SEARCH_DEFAULT_BOUND`；`cesiumRemoteServiceAdapter.ts`、`olRemoteServiceAdapter.ts`、`modules/cloud/assetConfig.ts` 删除本地副本改从 `@/config/publicRuntime` 导入。

#### 6.4 后端死代码与时间工具收敛

- `backend/core/coord_transform.py`：删除 `gcj2bd` / `bd2gcj` / `wgs2bd` / `bd2wgs`，模块说明改为仅 WGS84/GCJ-02。
- `backend/core/time_utils.py`：删除 `get_local_now_str`；新增 `iso_now()`（北京时区 `+08:00` ISO 时间戳）。
- `backend/api/admin.py`、`api_keys_management.py`、`api_management.py`、`agent_chat/db.py`：删除本地 `_iso_now` / `_BEIJING_TZ` 副本，统一导入 `core.time_utils.iso_now`（`agent_chat/utils.py` 同步删除 `_iso_now`）。
- `backend/api/realtime_stats.py`：删除 `HEARTBEAT_INTERVAL_SECONDS` 与 `consume_stream_ticket` 兼容包装。
- `backend/domains/tiles/georef/metadata.py`：删除 `metadata_to_dict`。
- `backend/domains/tiles/download/download_task.py`：删除 `list_tasks_before`。
- `backend/api/agent_chat/db.py`：删除 `_delete_system_config_keys_sync`。
- `backend/api/auth/constants.py`：删除 `ADMIN_PASSWORD_ENV_NAME` / `get_oauth_backend_base_url` / `_validate_register_payload` / `_normalize_binary_flag`。
- `backend/api/spatial/utils.py`：删除 `reproject_geom` / `reproject_geoms_to_4326`。
- `backend/api/auth/oauth.py`：删除 `serialize_oauth_user_payload`。
- `backend/api/monitor.py`：删除 `_running_in_container` 及 `import os`。
- `backend/api/statistics.py`：删除 `LNG_OFFSET_SCALED` / `LAT_OFFSET_SCALED` / `LAT_MASK` / `BASE62_INDEX_MAP`。
- `backend/api/auth/guest_token.py`：删除 `_MAX_TOKEN_AGE_SECONDS`。

#### 6.5 配置键、构建脚本与门禁基线

- 注销死配置键 `WEBGIS_ASSUME_IN_CONTAINER`、`VITE_TIANDITU_SEARCH_DEFAULT_BOUND`：`backend/config/catalog.py`、`deploy/.env.example`、`deploy/.env` 同步移除（catalog 174 → 172 key，VITE 26）。
- `frontend/vite.config.ts`：`isVitestRun = !!process.env.VITEST || mode === 'test'` 时跳过 `generateShareDataManifest()` 与 `bundleShaders()`，测试不再改写已跟踪产物。
- `frontend/scripts/check-basemap-catalog.mjs`：`MIN_PRESET_COUNT` 174 → 292（与当前预设数一致）。
- `Scripts/ui-conventions-baseline.json`：`hardcoded_hex` 714 → 712。
- 文档与结构树：`Docs/Guide/frontend-structure.md` 删除已删文件条目并更新注释（907/907）；`Docs/Guide/backend-structure.md` 更新 `coord_transform` 注释；`Docs/Architecture/configuration-three-tier.md` 174 → 172；`Docs/Architecture/basemap-source-system.md` 下界 174 → 292；`Docs/TODO/plan-download-async-l2-ttl.md` 结构树 910/910 → 907/907。
- `frontend/tests/url-state/homeEngineSession.test.ts`、`homeEngineSwitch.test.ts`：`urlQueryReader` mock 改为 `importOriginal` 展开真实导出，避免新增导出被 mock 截断。

## 修改原因

1. HEAD 存量测试失败（744 项中 1 项失败）根因是测试断言（V3.7.35 的 `0.28`）落后于预设值（用户主动优化的 `0.20`）；经用户确认后以预设为准修正测试，既不回退用户调参又让全量测试转绿。
2. `forceDataSourceClampToGround` 与 `isTerrainEnabled` 是贴地统一化 P3 登记的导出面清理项，TODO 已明确可删/可收敛，只是未执行；保留死导出会诱导后续代码绕开 `vectorGroundStrategy` 的逐实体策略与 `terrainReadiness` 的唯一时序权威。
3. `frontend/README.md` 的环境变量段与 V3.7.22+ 实际架构不符（env 已迁 `deploy/`、根 README 标题已改），且复制 `VITE_*` 清单违反 Force_command §4 SSOT；CHANGELOG 与归档方案的相对链接断裂是 2026-12-13 审查已登记的文档治理遗留，按「仅修链接目标、保持历史正文事实」原则逐条修复。
4. TODO 台账里大量已落地条目仍为 `- [ ]`，后续会话容易重复核对或误判为待办；只勾选经代码/门禁实测确认的条目并写清证据。

## 解决方案（实施步骤）

1. 读取 `Docs/Force_command.md` 全文，确认 L2 流程、§2 硬边界（禁止 Git 写操作、禁止越权、禁止臆造、禁止谎报验证）与 §5 版本规则。
2. 基线核验：记录 HEAD `da2122cc2`（V3.7.38）、暂存区 4 个用户文件；跑基线门禁（全绿）与全量测试（1 failed | 743 passed）。
3. 云预设：`git show 5c36a6b6b` / `git show f6825a94f` 对比 V3.7.35→V3.7.36 差异，初版恢复 `smooth.layer0Coverage` / `balanced.layer1Coverage = 0.28`；用户明确 `0.20` 是主动优化后，预设恢复 `0.20` 不变，测试断言与注释改为 `0.20`。
4. 贴地导出：`grep` 确认 `forceDataSourceClampToGround` 在 `frontend/src` 0 调用、`isTerrainEnabled` 仅 `terrainClampService` 内部与 `terrainReadiness` 使用；删除/迁移后跑相关测试与 `vue-tsc`。
5. 文档：逐条枚举 `frontend/README.md`、`Docs/Guide/CHANGELOG.md`、`Docs/TODO/archive/*.md` 的相对链接，解析目标是否存在，用脚本批量修前缀/扩展名并复核剩余项；重写前端 README 环境变量段。
6. 台账：逐项对照代码/门禁证据勾选 `Docs/TODO/bugfix-optimization-plan.md` 过期复选框，末尾新增本轮小节。
7. 版本与结构树：按 §5 同步 README 三处 + CHANGELOG 首条；`project-structure.md` 登记日志目录。
8. 回归：全量 vitest / vue-tsc / eslint / backend pytest / 全部门禁 / `git diff --check` / §11.2 红线扫描。

## 性能指标

未实测（无运行时性能相关改动；云覆盖率参数恢复为用户确认的 V3.7.35 观感基线）。

## 测试方案

### Agent 已执行

| 检查 | 命令 | 结果 |
|---|---|---|
| 前端定向回归 | `npx vitest run tests/cesium/cloudRenderBudget.test.ts tests/portrayal/renderingRegressions.test.ts` | 2 文件 14 项全部通过（修复前 cloudRenderBudget 1 项失败） |
| 前端全量测试 | `cd frontend && npx vitest run` | **97 files / 744 tests 全部通过**（修复前 743 passed / 1 failed；第二轮清理后复跑仍 97/744） |
| 类型检查 | `cd frontend && npx vue-tsc --noEmit` | exit 0（第二轮清理后复跑 exit 0） |
| ESLint | `cd frontend && node node_modules/eslint/bin/eslint.js src tests --max-warnings=0` | exit 0（第二轮清理后复跑 exit 0） |
| 后端测试 | `cd backend && uv run --offline pytest -q` | 404 passed, 2 warnings, 24 subtests passed（第二轮后端删死代码后复跑仍 404 passed） |
| 结构树门禁 | `python Scripts/CheckStructureTree.py` | 文档 907 · 磁盘 907 · 漏登记 0 · 幽灵 0（第二轮删除 7 个无引用前端文件后由 910 降至 907） |
| 文档门禁 | `python Scripts/CheckDocumentation.py` | 后端结构树 124/124 · TODO 索引 44 漏索引 0 |
| 配置登记门禁 | `python Scripts/CheckConfigRegistry.py` | catalog 172 key · 前端 VITE_ 26 · 通过（第二轮注销 2 个死 key 后由 174/27 降至 172/26） |
| 版本一致性 | `python Scripts/CheckVersionConsistency.py` | OK V3.7.39 · README 三处 + CHANGELOG 一致，版本表 3 行 |
| 领域依赖 | `python Scripts/CheckDomainDeps.py` | common↔cesium/ol 0 |
| Vue 范式 | `python Scripts/CheckVueParadigm.py` | 86 个范式化组件全部通过 |
| UI 约定 | `python Scripts/CheckUiConventions.py` | 通过（硬编码十六进制色值 712，第二轮基线由 714 收紧到 712） |
| 空白/换行 | `git diff --check` | exit 0（仅 Git 的 LF/CRLF 提示，工作区文件均为 LF，与 HEAD blob 一致） |
| §11.2 红线扫描 | 红线 1–8 合并扫描 `backend/ deploy/ frontend/src/ .github/` | 41 处命中全部为 `xray` ← `maxRayDistance`（体积云 raymarch 参数，Force_command §11.2 已列明假阳性），无真实禁项 |
| §11.2 生产基线 | `rg "ALLOW_PRIVATE_HOSTS=true\|ALLOWED_HOSTS=\*\|RATE_LIMIT=0" deploy/.env` | 无命中（BASELINE-CLEAN） |
| 链接校验 | 脚本解析 CHANGELOG 相对链接 | 修复前 49 条断裂 → 修复后 4 条（目标日志文件确实不存在）；`Docs/TODO/archive/` 断链清零 |

### 待用户实机验证

1. **体积云观感**：3D 体积云 `smooth` / `balanced` 档保持用户优化后的覆盖率 `0.20` 不变（本次仅更新测试断言，不改观感参数），无需额外实机确认。
2. **贴地行为抽测**：3D 导入 GeoJSON/KML 矢量、地形切换与高程滑杆操作正常（本次仅收敛导出面，行为应无变化）。
3. **前端 README 环境变量段**：在本地 `npm run dev` / `npm run build` 时确认实际读取 `deploy/.env.local` / `deploy/.env`，与文档描述一致。

## 变更文件清单

| 文件 | 变更 |
|---|---|
| `frontend/tests/cesium/cloudRenderBudget.test.ts` | `smooth.layer0Coverage` / `balanced.layer1Coverage` 断言 `0.28` → `0.2` 并加「用户主动优化，勿改回」注释（预设文件未改动） |
| `frontend/src/domains/cesium/composables/dataImport/loaders/utils.ts` | 删除死导出 `forceDataSourceClampToGround`，改写 JSDoc/注释 |
| `frontend/src/domains/cesium/composables/terrain/terrainClampService.ts` | 删除 `export isTerrainEnabled`，改经 `isTerrainReady` 判定 |
| `frontend/src/domains/cesium/composables/terrain/terrainReadiness.ts` | 接收 `isTerrainEnabled` 为非导出内部函数，去除反向导入 |
| `frontend/tests/portrayal/renderingRegressions.test.ts` | 改导入并调用 `forceEntityClampToGround`（逐 Entity） |
| `frontend/README.md` | 环境变量段重写（SSOT）+ 架构文档断链修复 |
| `README.md` | 版本号 V3.7.38 → V3.7.39（简介 / 版本演进表首行 / 页脚） |
| `Docs/Guide/CHANGELOG.md` | 新增 V3.7.39 条目；修复 45 条历史相对链接 |
| `Docs/Guide/project-structure.md` | 登记 `2026-12-17/` 日志目录与文件 |
| `Docs/TODO/bugfix-optimization-plan.md` | 勾选过期条目并注明证据；新增 2026-12-17 清理小节 |
| `Docs/TODO/archive/2026-11-30-unified-query-source-registration-plan.md` | 修复 2 条相对链接 |
| `Docs/TODO/archive/requestrendermode-plan.md` | 修复 2 条相对链接 |
| `Docs/TODO/archive/next-sprint-bugfix-and-optimization.md` | 修复 3 条相对链接 |
| `Docs/LLM_record/26-12/2026-12-17/2026-12-17-legacy-issue-cleanup.md` | 本日志（新增） |
| `frontend/src/locales/{zh-CN,en-US}/ui.ts`、`domains/common/basemap/ui/useBasemapCatalogUi.ts`、`domains/cesium/components/CesiumToolPanel.vue`、`domains/ol/layer/components/LayerControlPanel.{vue,ts}` | 底图目录文案 i18n（`basemapCatalog` 命名空间） |
| `frontend/src/domains/cesium/composables/{core/cesiumRuntime.ts,dataImport/dataSourceDisplay.ts,dataImport/geoTiffUtils.ts,dataImport/loaders/geotiffLoader.ts,draw/useCesiumRouteRendering.ts,layers/useCesiumLayers.ts,layers/useCesiumUrlTracking.ts,index.ts(删)}`、`dataImport/importUtils.ts(删)`、`modules/planar-route/{composables/useRouteCalc.ts,utils/map.ts(删),wpml/actionCodec.ts}`、`providers/terrain/util.ts(删)`、`components/CesiumContainer.ts`、`workers/{shpWorker.ts(删),shpjs.d.ts}`、`api/httpStatusMap.ts`、`api/backend/{index.ts,location.ts,admin.ts,routing.ts(删),weather.ts(删)}` | 前端死代码 / 死导出 / 兼容参数清理 |
| `frontend/src/app/composables/useHomeEngineSwitch.ts`、`domains/common/url-state/urlQueryReader.ts`、`domains/ol/composables/{useMapEventHandlers.ts,useMapStateHelpers.ts}`、`domains/ol/components/MapContainer.ts`、`config/publicRuntime.ts`、`domains/cesium/services/cesiumRemoteServiceAdapter.ts`、`domains/ol/services/olRemoteServiceAdapter.ts`、`domains/cesium/modules/cloud/assetConfig.ts` | 重复工具函数收敛 + OL 废弃字段删除 |
| `frontend/tests/url-state/{homeEngineSession,homeEngineSwitch}.test.ts` | `urlQueryReader` mock 展开真实导出 |
| `frontend/vite.config.ts`、`frontend/scripts/check-basemap-catalog.mjs`、`Scripts/ui-conventions-baseline.json` | Vitest 跳过写盘；`MIN_PRESET_COUNT` 292；UI 基线 712 |
| `backend/core/{coord_transform.py,time_utils.py}`、`backend/api/{admin.py,api_keys_management.py,api_management.py,realtime_stats.py,monitor.py,statistics.py}`、`backend/api/agent_chat/{db.py,utils.py}`、`backend/api/auth/{constants.py,oauth.py,guest_token.py}`、`backend/api/spatial/utils.py`、`backend/domains/tiles/{georef/metadata.py,download/download_task.py}` | 后端死函数删除 + `iso_now()` 统一 |
| `backend/config/catalog.py`、`deploy/.env.example`、`deploy/.env` | 注销 2 个死配置键（174 → 172） |
| `Docs/Guide/{frontend-structure.md,backend-structure.md}`、`Docs/Architecture/{configuration-three-tier.md,basemap-source-system.md}`、`Docs/TODO/{bugfix-optimization-plan.md,plan-download-async-l2-ttl.md}`、`Docs/Guide/CHANGELOG.md`、`README.md` | 计数与登记同步 |

> 第二轮未触碰用户已暂存的 4 个文件（`.github/traffic.json`、`.github/workflows/pre-check.yml`、`frontend/package-lock.json`、`frontend/package.json`）；未执行任何 Git 写操作。

## 遗留与风险

1. **CHANGELOG 4 条链接目标缺失**（保留原样，不臆造）：`../LLM_record/26-07/2026-07-29/2026-07-29-task3-common-domain-migration.md`、`../LLM_record/26-07/2026-07-29/2026-07-29-v3496-frontend-domains-phase9.md`、`../LLM_record/26-07-24/2026-07-24-cloud-performance-optimization.md`、`../LLM_record/26-07/26-07-23/2026-07-23-terrain-clamping-arcgis-optimization.md`；如需彻底清零，需用户确认是补写缺失日志还是将链接改为纯文本。
2. **仍需真机/用户决策/外部条件的 TODO 项未动**：贴地统一化实机回归、注册自检 `console.warn` 升级断言（设计取舍）、baimo 白膜 CDN 依赖去向（产品决策）、模型升降级语义（L3）、结构树门禁扩展（L3）、`CheckUiConventions` 基线可 `--update` 收紧至 712（本轮未改样式，未动基线文件）、`dev-guide.md` 可补「重命名/移动源文件后 `npm run dev:reset`」提示。
3. **云画质参数**：`smooth.layer0Coverage` 与 `balanced.layer1Coverage` 保持用户主动优化的 `0.20`，测试断言已同步，不再列为待实机确认项。
4. **版本号**：V3.7.38 的「版本归并说明」中曾把「V3.7.39」用作校园 LOD2.5 脚本的过程编号（已并入 V3.7.38）；本次按 §5 以 HEAD V3.7.38 递增得 V3.7.39，属正式版本号，过程编号仅作追溯，无冲突。
5. **第二轮审计未施工项（均已登记 `Docs/TODO/bugfix-optimization-plan.md` 2026-12-17 小节）**：CI 删除测试与未跑 `shaders:check`、`package.json` 的 `format`/`docs:index`/`protobufjs`（用户暂存区，不触碰）；`pytest`/`pytest-asyncio`/`ruff` dev 依赖需补 `pyproject.toml` 并联网重生成 `uv.lock`；`build:analyze` 读 `.env.local`；`tests` 不在 `tsconfig.json` include / lint 范围；`CheckStructureTree` basename 比对（L3）；`HEX_RE` 未计 3 位简写色值（需决策）；`.env.example` 默认值冲突 `VITE_EMERGENCY_GUEST_MODE` / `AGENT_MAX_TOKENS`（需决策）；20+ 死代理配置键（需确认外部 tile-proxy 不依赖）；在线镜像 `session_sig` 校验 P2（需线上联调）；`identifyPresentation.ts` 内联兜底色（需主题注入方案）；`Docs/Guide/CHANGELOG.md` 4 条历史链接目标文件缺失（不臆造）。

