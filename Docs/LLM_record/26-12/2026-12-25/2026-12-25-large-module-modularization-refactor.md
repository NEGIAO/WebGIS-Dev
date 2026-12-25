# 前后端 15 个超大型模块零回归模块化拆分重构

- **日期与时间**：2026-12-25（Asia/Shanghai）
- **基线版本**：`V3.7.48`（commit `537f9ce5f`）→ 暂存区整批改动最终归并为 **`V3.7.49`**
- **执行约束**：严禁 `git push`；拆分阶段零行为变更、零破坏外部导入与测试契约、零门禁回退；不修改 `deploy/.env*`；新增/移动文件全部同步三大权威结构文档（`backend-structure.md`、`frontend-structure.md`、`project-structure.md`）。拆分完成后的暂存区 Code Review、缺陷修复与版本号/CHANGELOG/README 归并见 [V3.7.49 暂存区审查与版本归并日志](2026-12-25-v3749-staged-review-and-consolidation.md)。

---

## 一、任务目标与基线清单

在保持全部对外接口、路由前缀、测试 monkeypatch、原型方法、源码断言及 UI 视觉行为完全不变的前提下，拆分后端 6 个与前端 9 个超大型模块，将各核心入口压回可维护区间（约 250–580 行）。

### 后端目标（6 个，当前实测行数）
1. `backend/core/sqlite_recovery.py`（1371 行）→ 同名包 `backend/core/sqlite_recovery/`
2. `backend/api/agent_chat/upstream.py`（1855 行）→ 薄门面 + 同包 `upstream_{parse,prompt,http,stream}.py`
3. `backend/api/agent_chat/routes.py`（1498 行）→ 薄门面 + 同包 `routes_{helpers,chat,config,models}.py`
4. `backend/api/auth/routes.py`（1890 行）→ 薄门面 + 同包 `routes_{helpers,oauth,verification,session,account}.py`
5. `backend/api/statistics.py`（2016 行）→ 同名包 `backend/api/statistics/`
6. `backend/api/realtime_stats.py`（2764 行）→ 同名包 `backend/api/realtime_stats/`

### 前端目标（9 个，当前实测行数）
1. `frontend/src/app/composables/useHomeTocAndAttributeActions.ts`（1013 行）→ 拆出 4 个子 composable
2. `frontend/src/domains/ol/layer/composables/useUserLayerActions.ts`（942 行）→ 拆出 3 个子 composable
3. `frontend/src/domains/common/chat/components/ChatPanelContent.ts`（1155 行）→ 拆出 `chatStreamHelpers.ts`、`useChatOrchestrator.ts`、`useChatSessionActions.ts`
4. `frontend/src/domains/common/data-import/components/GeorefStudio.ts`（975 行）→ 拆出 `georefPromptBuilder.ts`、`useGeorefDropzone.ts`、`useGeorefRestore.ts`
5. `frontend/src/domains/ol/layer/components/LayerControlPanel.ts`（986 行）→ 拆出 3 个 composable（`.vue` 保持零改动）
6. `frontend/src/domains/cesium/modules/cloud/lib/CloudShadowPass.ts`（1057 行）→ 清理废弃注释 + 拆出 `shadowCascadeMath.ts`、`shadowPassUniforms.ts`
7. `frontend/src/domains/cesium/modules/cloud/lib/ThreeGeospatialPipeline.ts`（1492 行）→ 拆出 6 个能力子模块（不动 `Shaders/`）
8. `frontend/src/domains/common/user/components/AdminControlPanel.vue`（2487 行）→ 拆出 `admin-panel-shared.css` 与 4 个 Tab 子组件（必要时拆新增表单）
9. `frontend/src/app/LandingView.vue`（4962 行）& `LandingView.ts`（715 行）→ 拆出 `landingConfig.ts`、`useLandingObservers.ts` 及 8 个区块子组件

---

## 二、关键风险与硬护栏

### 后端硬护栏
- **FastAPI 0.165.0 禁嵌套 `include_router`**：子模块不得各自新建 `APIRouter()` 再 `parent.include_router(child)`（否则 `/api/info` 与 `check_app_import.py` 会丢失父级前缀）。统一仅在主模块建唯一 `router`（`agent_chat` 为 `router` + `admin_router`），子模块通过 `register_*_routes(router)` 直接挂路由。
- **`monkeypatch` 动态穿透**：子模块调用任何可被单测 patch 的全局状态/函数/常量时，必须经门面模块动态查找（`sys.modules[...]` 或门面模块引用）；门面保留 `import httpx`、`import asyncio`、`import sqlite3`。
- **包内模块避让导出名**：`api/realtime_stats/`、`api/statistics/` 的路由模块统一命名为 `endpoints.py`（禁止 `router.py` 覆盖导出对象）。
- **单实例共享状态**：`_online_tracker`、`_stats_db_cache`、`_CHAT_ENDPOINT_CACHE`、`_MODELS_CACHE`、`_IP_LOCATION_CACHE`、`_BACKGROUND_TASKS` 等全包唯一引用。
- **源码/内省单测护栏**：
  - `backend/tests/test_agent_proxy_ssrf.py` 断言 `agent_chat_proxy` 与 `agent_chat_proxy_stream` 函数体内直接含 `enforce_host_allowlist=False`（计数 `== 2`）。
  - `backend/tests/test_session_invalid_structured_401.py` 升级为扫描 `Path(routes.__file__).parent.glob("routes*.py")`，扩大结构化 401 检查覆盖面。
  - `backend/api/realtime_stats` 保留 `_DEFAULT_COMPUTE_AND_BROADCAST_ONCE` 哨兵判定与 `_compute_snapshot` 中惰性导入 `api.statistics`。

### 前端硬护栏
- **`CheckVueParadigm.py`**：禁 `<style src="...">`；模板调用名必须在 `X.ts` 或其相对路径 import（`'./...'`/`'../...'`）中可见；公有方法保持箭头函数类字段（测试通过 `Object.create(X.prototype)` 调用的例外方法除外）；新拆展示子组件逻辑行 ≤ 150 使用 `<script setup lang="ts">` 并显式 `defineEmits`。
- **`CheckDomainDeps.py`**：严格维持 `common` 不依赖 `ol`/`cesium`、`ol` 与 `cesium` 互不依赖。
- **`CheckUiConventions.py`**：保持硬错误为 0，四项棘轮只降不增（`z_index 0`、`select 0`、`inline_svg 12`、`hardcoded_hex 435`）；存量 3 处 hex（`useUserLayerActions.ts` 2 处、`LandingView.vue` 1 处）仅平移不复制。
- **原型与源码断言单测护栏**：
  - `GeorefStudio.ts` 中 `bindBasemapSync`、`pushBasemapToMap`、`syncBasemapSelection` 必须保留在 `Instance.prototype`。
  - `LayerControlPanel.ts` 保留 `this.props.isDomestic ? 'amap' : 'nominatim'` 原文及 `LocationSearch` 动态导入回调，不动 `.vue`。
  - `CloudShadowPass.ts` 保留 10 个测试注入 `_xxx` 字段与 `_getAltitudeCorrectionOffset` 可覆写点。
  - `ThreeGeospatialPipeline.ts` 保留 `_scratch` 零 GC 复用池与测试直接调用的原型方法。
  - `LandingView.vue` 保留 `.hero-bg__rings`/`.hero-bg__ring`、`:deep(.reveal-pending)` 等跨子组件规则及 4 级 `@media` 层叠顺序，并严控首屏包体积不明显膨胀。

---

## 三、分批执行计划

- **Phase 0**：写入本设计日志（完成）。
- **Phase 1**：拆分 `sqlite_recovery.py`、`agent_chat/upstream.py`、`agent_chat/routes.py` 并运行 `check_app_import.py` 与定向 pytest。
- **Phase 2**：拆分 `auth/routes.py`、`statistics.py`、`realtime_stats.py`（并同步升级 `test_session_invalid_structured_401.py`），运行 `check_app_import.py` 与后端全量 pytest。
- **Phase 3**：拆分 `useHomeTocAndAttributeActions.ts`、`useUserLayerActions.ts`、`ChatPanelContent.ts`、`GeorefStudio.ts`、`LayerControlPanel.ts` 并运行前端门禁与测试。
- **Phase 4**：拆分 `CloudShadowPass.ts`、`ThreeGeospatialPipeline.ts` 并运行 `shaders:check` 与体积云单测。
- **Phase 5**：拆分 `AdminControlPanel.vue`、`LandingView.vue` & `LandingView.ts` 并运行全量前端门禁、测试与生产构建。
- **Phase 6**：同步 `backend-structure.md`、`frontend-structure.md`、`project-structure.md`，跑完所有 7 项仓库门禁 + `test_maintenance_gates.py` + 前后端全量检查与构建，回填精确验证结果。

---

## 四、验收标准与结果回填

### 4.1 拆分前后行数对比

| 领域 | 模块路径 | 拆分前 | 拆分后（入口/门面） | 拆出文件数（不含入口） |
|---|---|---:|---:|---:|
| 后端 | `backend/core/sqlite_recovery.py` → `backend/core/sqlite_recovery/__init__.py` | 1371 | 92 | 6 |
| 后端 | `backend/api/agent_chat/upstream.py` | 1855 | 159 | 4 |
| 后端 | `backend/api/agent_chat/routes.py` | 1498 | 117 | 4 |
| 后端 | `backend/api/auth/routes.py` | 1890 | 205 | 5 |
| 后端 | `backend/api/statistics.py` → `backend/api/statistics/__init__.py` | 2016 | 206 | 8 |
| 后端 | `backend/api/realtime_stats.py` → `backend/api/realtime_stats/__init__.py` | 2764 | 162 | 6 |
| 前端 | `frontend/src/app/composables/useHomeTocAndAttributeActions.ts` | 1013 | 489 | 4 |
| 前端 | `frontend/src/domains/ol/layer/composables/useUserLayerActions.ts` | 942 | 366 | 3 |
| 前端 | `frontend/src/domains/common/chat/components/ChatPanelContent.ts` | 1155 | 362 | 3 |
| 前端 | `frontend/src/domains/common/data-import/components/GeorefStudio.ts` | 975 | 635 | 3 |
| 前端 | `frontend/src/domains/ol/layer/components/LayerControlPanel.ts` | 986 | 589 | 3 |
| 前端 | `frontend/src/domains/cesium/modules/cloud/lib/CloudShadowPass.ts` | 1057 | 571 | 2 |
| 前端 | `frontend/src/domains/cesium/modules/cloud/lib/ThreeGeospatialPipeline.ts` | 1492 | 759 | 6 |
| 前端 | `frontend/src/domains/common/user/components/AdminControlPanel.vue` | 2487 | 295 | 6（含共享 CSS） |
| 前端 | `frontend/src/domains/common/user/components/AdminControlPanel.ts` | 239 | 214 | — |
| 前端 | `frontend/src/app/LandingView.vue` | 4962 | 356 | 8（区块子组件） |
| 前端 | `frontend/src/app/LandingView.ts` | 715 | 375 | 2（配置 + 观察器） |

> 说明：
> - `backend/tests/test_session_invalid_structured_401.py` 同步升级为扫描 `Path(routes.__file__).parent.glob("routes*.py")`，无业务断言修改。
> - `AdminSystemTab.vue` 与 `AdminAgentTab.vue` 数字输入事件采用与 Vue `v-model.number`（`looseToNumber`）一致的 `parseFloat` 解析语义，保持清空输入时回传空串的行为等价。
> - 4 个体积云文件（`ThreeGeospatialPipeline.ts`、`cloudPipelineUniforms.ts`、`pipelineParams.ts`、`shadowPassUniforms.ts`）保留原文件的 `/* eslint-disable no-constant-binary-expression */`，避免改变 `Number(x) ?? fallback` 的既有运行时行为。
> - 同步清理 `CloudShadowPass.ts` 中 65 行已废弃注释代码块（原 L253–317）与多余空行。

### 4.2 新增包 / 子模块清单

- **后端（36 个新增包内文件/子模块）**
  - `backend/core/sqlite_recovery/`：`__init__.py`(92)、`models.py`(81)、`validation.py`(146)、`bundle_io.py`(133)、`sql_ops.py`(73)、`activation.py`(501)、`orchestrator.py`(550)
  - `backend/api/agent_chat/`：`upstream_parse.py`(307)、`upstream_prompt.py`(321)、`upstream_http.py`(595)、`upstream_stream.py`(564)、`routes_helpers.py`(110)、`routes_chat.py`(823)、`routes_config.py`(286)、`routes_models.py`(293)
  - `backend/api/auth/`：`routes_helpers.py`(276)、`routes_oauth.py`(232)、`routes_verification.py`(271)、`routes_session.py`(419)、`routes_account.py`(541)
  - `backend/api/statistics/`：`__init__.py`(206)、`models.py`(96)、`codec.py`(213)、`visits.py`(420)、`center.py`(171)、`realtime.py`(162)、`online_mirror.py`(364)、`endpoints.py`(382)、`endpoints_admin.py`(248)
  - `backend/api/realtime_stats/`：`__init__.py`(162)、`constants.py`(145)、`tracker_challenges.py`(515)、`tracker.py`(793)、`broadcaster.py`(379)、`tickets.py`(133)、`endpoints.py`(537)
- **前端（40 个新增文件）**
  - `frontend/src/app/composables/`：`useHomeDistrictActions.ts`(86)、`useHomeRasterAndExtentActions.ts`(175)、`useHomeCrossEngineTransfer.ts`(182)、`useHomeVisitLogger.ts`(117)、`useLandingObservers.ts`(184)
  - `frontend/src/app/data/`：`landingConfig.ts`(135)
  - `frontend/src/app/components/landing/`：`LandingNavbar.vue`(582)、`LandingMobileMenu.vue`(477)、`LandingHeroSection.vue`(888)、`LandingFeaturesSection.vue`(627)、`LandingTechSection.vue`(397)、`LandingOssSection.vue`(370)、`LandingCtaSection.vue`(303)、`LandingFooter.vue`(435)
  - `frontend/src/domains/ol/layer/composables/`：`useUserLayerExtentOverlay.ts`(341)、`useUserLayerRasterActions.ts`(111)、`useUserLayerStyleAndMeasure.ts`(139)、`useLayerPanelExpand.ts`(115)、`useLayerManagerAnchor.ts`(124)、`useLayerContextAndDrag.ts`(311)
  - `frontend/src/domains/common/chat/composables/`：`chatStreamHelpers.ts`(186)、`useChatOrchestrator.ts`(658)、`useChatSessionActions.ts`(132)
  - `frontend/src/domains/common/data-import/utils/`：`georefPromptBuilder.ts`(112)
  - `frontend/src/domains/common/data-import/composables/`：`useGeorefDropzone.ts`(128)、`useGeorefRestore.ts`(270)
  - `frontend/src/domains/cesium/modules/cloud/lib/`：`shadowCascadeMath.ts`(264)、`shadowPassUniforms.ts`(85)、`pipelineParams.ts`(123)、`cloudTextureLoader.ts`(134)、`cloudPipelineUniforms.ts`(228)、`cloudBsmBlit.ts`(77)、`cloudTaaHistory.ts`(77)、`cloudDebugGui.ts`(79)
  - `frontend/src/domains/common/user/components/admin/`：`admin-panel-shared.css`(1232)、`AdminOverviewTab.vue`(120)、`AdminSystemTab.vue`(233)、`AdminAgentTab.vue`(317)、`AdminDatabaseTab.vue`(493)、`AdminDatabaseInsertForm.vue`(81)

### 4.3 Automated Verified（全部在最终代码改动后实测通过）

- **仓库一致性门禁（7/7 + 维护门禁单测）**
  - `python Scripts/CheckStructureTree.py --quiet` → `文档条目 950 · 磁盘文件 950 · 漏登记 0 · 幽灵条目 0`
  - `python Scripts/CheckDocumentation.py --quiet` → `文档 181 · 磁盘 181 · 漏登记 0 · 幽灵条目 0`、`顶层方案 46 · 漏索引 0`
  - `python Scripts/CheckConfigRegistry.py -q` → `配置登记门禁全部通过`
  - `python Scripts/CheckDomainDeps.py frontend/src` → `TOTAL: 0`
  - `python Scripts/CheckVueParadigm.py frontend/src` → `范式化组件：89 个 · 全部通过`
  - `python Scripts/CheckUiConventions.py` → `z-index 0 / 原生 <select> 0 / 内联 <svg> 12 / 硬编码十六进制色值 435`（与基线完全持平，零回退）
  - `python Scripts/CheckVersionConsistency.py` → `OK V3.7.48 · README 三处 + CHANGELOG 一致，版本表 3 行`
  - `python -m pytest Scripts/tests/test_maintenance_gates.py -q` → `13 passed, 11 subtests passed in 1.37s`
- **后端验证**
  - `cd backend && uv run python scripts/check_app_import.py` → `[OK] import app 通过（桩三方：无）`，`[OK] 路由断言通过（共 141 条，无 /proxy/* 与 /tiles/* 瓦片中转）`
  - `cd backend && uv run pytest -q -p no:cacheprovider` → `647 passed, 3 warnings, 24 subtests passed in 6.68s`
- **前端验证**
  - `npm run check:basemap-catalog` → `OK 294 presets, 20 AMAP + 30 Google combos, 28 recommended`
  - `npm run check:layer-definitions` → `OK 309 definitions, orders 1..309, stacks resolve`
  - `npm run shaders:check` → `校验通过:5 个 shader 的 bundle 与 public 镜像均一致`
  - `npm run typecheck` → `vue-tsc --noEmit` 0 错误
  - `npx eslint src --max-warnings=0` → 0 错误、0 警告
  - `npx vitest run` → `Test Files 148 passed (148) / Tests 1057 passed (1057)`（8.19s）
  - `npm run build` → `built in 8.34s`
    - 入口 chunk：`dist/assets/index-DmNzqBSk.js` = `179.48 kB`（175.27 KiB / 179479 B，gzip `60.03 kB`）
    - 入口样式：`dist/assets/index-DfUiayVj.css` = `62.98 kB`（61.51 KiB / 62985 B）
    - 相对 V3.7.47 基线（`~177.72 kB` JS / `~62.99 kB` CSS）增幅仅约 `+1.76 kB` JS / `-0.01 kB` CSS，远低于 `+15 kB` 护栏。

### 4.4 Needs Real-Device / Manual Verification

- **落地页（`LandingView`）**：桌面/平板/手机三端视觉回归（透明→玻璃导航过渡、轨道环纹样 `useRingPatternStyle` 注入、`:deep(.reveal-pending)` 入场动效、`#features`/`#tech`/`#oss` 锚点定位与 scroll spy、4 级媒体查询层叠及移动端全屏两级菜单）。
- **管理后台（`AdminControlPanel`）**：四个页签 `v-show` 切换保留草稿状态、`@container admin-panel` 容器查询在浮窗与宽屏切换、系统配置数字输入清空与保存、数据表单元格行内编辑聚焦/JSON 行展开编辑/新增记录表单。
- **AI 助手（`ChatPanelContent`）**：流式响应 RAF 合帧、思考与正文分离展示、多轮工具调用与停止生成、会话新建/切换/重命名/双击确认删除与清空、导出 Markdown。
- **影像坐标往返（`GeorefStudio`）**：底图预设与地图引擎双向绑定、拖拽/原生选文件校验、导出 PNG 与 sidecar 自动回填、栅格/矢量/模型三模式回注进度与提示。
- **图层控制面板（`LayerControlPanel`）**：移动端默认折叠与双帧展开骨架屏、管理器浮层锚定与 ResizeObserver 对齐、右键菜单与 URL 子菜单延迟关闭、桌面拖拽与触屏长按/手柄拖拽排序。
- **Cesium 体积云（`ThreeGeospatialPipeline` + `CloudShadowPass`）**：不同质量预设切换分辨率不销毁地面云影、相机移动/太阳变化/云飘移时 BSM 阴影连续同步与 `terrain` 高度基准一致。

### 4.5 后续可选跟进

- `backend/api/agent_chat/routes_chat.py`（823 行）与 `backend/api/realtime_stats/tracker.py`（793 行）虽已从原 1498/2764 行显著压降，后续如再扩展功能可继续按需细拆。
- 全量代码尚未提交与推送（严格遵守不执行 `git push` 的约定），由用户复核工作区后决定本地提交策略。
- V3.7.49 暂存区 Code Review 发现并修复 1 项 P1（`AdminControlPanel.ts` 新增回调未写入 `ref.value` 导致模型配置/新增记录输入失效），版本归并与复核结果见 [审查日志](2026-12-25-v3749-staged-review-and-consolidation.md)。
