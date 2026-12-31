# AI 影像重建超时加倍与断点续跑、Agent Skill 接入与快捷入口、GeoTIFF 栅格导出

- **日期与时间**：2026-12-31 10:15 (Asia/Shanghai)
- **需求来源**：
  1. 将各部分默认超时时延扩大二倍（前端请求超时须长于后端 API 超时），且多步骤某一步失败或超时后，在有效时间窗口内支持从已完成步骤继续执行，而不是完全重新开始。
  2. 将 AI 影像重建（含生图 API 与矢量化流程）接入 Agent，封装为规范化 Skill（自然语言→参数规范化→预检→主动调用完整流水线→结果回传并上屏），并增加 AI 快捷入口。
  3. 栅格 GeoTIFF（`.tif`）支持导出（修复此前仅能导入、无法导出导致 AI 重建后 `.tif` 无法导出使用的问题）。

## 1. 任务目标与验收标准

1. **默认超时扩大二倍与前后端对齐**：
   - 后端：`GEOREF_AI_GENERATE_TIMEOUT_SECONDS` 默认 `180 → 360`（上限 `900`），`AGENT_TIMEOUT_SECONDS` 默认 `45 → 90`（上限 `360`），`tile_engine.py` `DEFAULT_TIMEOUT` `20 → 40`、`MAX_TILE_TIMEOUT` `60 → 120`，`georef_engine.py` 探测 `10 → 20`（connect `5 → 10`）、导出传参 `timeout=40.0`，并发排队超时 `_GEOREF_QUEUE_TIMEOUT_SECONDS` 与 `_AI_GEN_QUEUE_TIMEOUT_SECONDS` `15 → 30`，暂存与任务 TTL `1200 → 2400` 秒（40 分钟）。
   - 前端：`VITE_BACKEND_REQUEST_TIMEOUT_MS` `20000 → 40000`，`VITE_UPLOAD_REQUEST_TIMEOUT_MS` `180000 → 360000`，新增 `VITE_GEOREF_AI_REQUEST_TIMEOUT_MS` 默认 `480000`（严格长于后端 `360s`），`VITE_AGENT_REQUEST_TIMEOUT_MS` `60000 → 180000`（长于后端 `90s` + 流式推理缓冲），`VITE_SPATIAL_ANALYSIS_TIMEOUT_MS` `30000 → 60000`，`VITE_TILE_CAPABILITIES_TIMEOUT_MS` `10000 → 20000`，`VITE_TILE_REQUEST_TIMEOUT_MS` `15000 → 30000`，`VITE_CESIUM_ASSET_ATTEMPT_TIMEOUT_MS` `10000 → 20000`；`agentChatStream` 支持按 chunk 重置空闲超时（外层封顶 `2×`）。
   - 严格同步 `backend/config/catalog.py`、`deploy/.env.example`、`deploy/.env` 与 `frontend/src/config/publicRuntime.ts`，不触碰任何平台红线键或 L3 密钥。
2. **流水线断点续跑（40 分钟窗口）**：
   - 新增独立检查点模块 `backend/domains/tiles/georef/pipeline_checkpoint.py`（用户隔离临时目录、UUID 校验、TTL 2400s、容量上限 256MB、原子写盘；**绝不保存 `api_token` 或完整自定义 `api_url`**）。
   - 在 `pipeline_engine.py` 记录 `prepare` / `generate` / `restore` 三段完成态与产物，提供 `POST /api/georef/pipeline/{job_id}/resume`：
     - 从 `generate` 续跑跳过 `prepare`；
     - 从 `restore` 续跑跳过 `prepare` 与 `generate`（**零重复生图调用、零重复扣额度**）；
     - 从 `vectorize` 续跑复用 `staged_raster_id` 并刷新 TTL（`touch_staged_raster`），失败/零要素仍保留 GeoTIFF。
   - 前端 `georefPipelineSession.ts` + `useGeorefPipeline.ts` + `GeorefPipelineProgress.{vue,ts}` 支持轮询退避容错（10 次）、刷新后自动恢复未过期任务、展示「从「{阶段}」继续」主按钮与剩余可续跑时长。
3. **栅格 GeoTIFF（`.tif`）导出闭环（2D OL + 3D Cesium + 批量 + Agent）**：
   - 公共无损导出服务 `rasterExportService.ts`（优先 `transferFile` → `transferData` → `transferBlob` → `transferUrl`）。
   - TOC 协议/能力/菜单/批量过滤全链路加入 `tif`（`TOC_EXPORT_FORMATS`、`EXPORT_TIF`、`BATCH_EXPORT_TIF`、`canExportTIF`），栅格图层仅显示 GeoTIFF 导出，矢量图层不显示。
   - 2D OL（`rasterLayerFactory.ts` / `nonGeorefTiffLayer.ts` / `layerExportService.ts` / `useMapContainerActions.ts`）与 3D Cesium（`cesiumRasterExport.ts` / `cesiumLayerNodeBuilder.ts` / `useCesiumLayerAdapter.ts`）均打通 `.tif` 无损导出。
4. **AI 影像重建 Agent Skill 与快捷入口**：
   - 新增 `georefSkill.ts`（渐进披露：触发词、`GEOREF_SKILL_TOOLS`、`EXPORT_TIF_TOOL`、`GEOREF_SKILL_PROMPT`）与 `georefSkillExecutor.ts`（纯前端执行，严守 HF Space 合规红线，后端不执行任何 LLM 工具）。
   - 工具：`inspect_georef_pipeline`、`run_georef_pipeline`、`resume_georef_pipeline`、`export_layer_tif`。
   - `selectToolsForMessage(userMsg, history?)` 支持结合最近 4 条历史保持多轮参数澄清期间工具不丢失；`AgentExecutor` 与 `useChatOrchestrator` 支持中止信号与实时阶段进度回传。
   - 快捷入口：`ControlsPanel` 左侧坞增加 AI 助手快捷入口、`GeorefStudio` 增加「AI 对话式引导重建」入口（携带当前范围/预设/续跑任务上下文）、`ChatMessageList` 新增影像重建引导卡、`ChatInputBar` 新增「AI 影像解译与重建」技能快捷弹层。

## 2. 现状、根因与影响模块分析

- **超时根因**：当前生图后端 `180s` 与前端上传 `180s` 几乎等长，一旦上游接近 180s 或叠加 COS 下载与回注 GeoTIFF，前端 Axios 会先于后端取消；`agentChatStream` 为固定总时长 `60s`，推理模型长思考/工具多轮极易中断；`useGeorefPipeline` 轮询仅允许 3 次瞬时失败。
- **无法续跑根因**：`PipelineJob` 未持久化各阶段中间产物，任意阶段超时/失败均须重头执行并重耗额度；刷新页面也会丢失 `jobId`。
- **无法导出 `.tif` 根因**：`protocol.ts` 的 `TOC_EXPORT_FORMATS` 缺少 `tif`，`factory.ts`、`layerHelpers.ts`、`cesiumLayerNodeBuilder.ts` 均对栅格硬关闭 `exportLayerData`，`layerExportService.ts` 与 `useCesiumLayerAdapter.ts` 仅处理矢量格式。
- **Agent 缺口**：`agentCapabilityRegistry` / `agentToolsSchema` / `GISCommander` 尚未接入影像重建流水线工具与栅格 `.tif` 导出工具。
- **架构约束守卫**：`agentToolsSchema.ts`（708 行）与 `useCesiumLayerAdapter.ts` 已在棘轮基线中，不得膨胀；`GeorefStudio.ts`（676）、`useGeorefPipeline.ts`（678）、`GISCommander.ts`（619）、`api/georef.ts`（637）、`pipeline_engine.py`（698）须通过拆分配套模块维持在阈值以内（TS ≤700，PY ≤850）。

## 3. 选定方案与理由

- **超时分层**：后端单步与总上限统一 ×2；前端同步请求超时严格大于后端超时（如 `480s > 360s`、`180s > 90s`），流式 SSE 按空闲窗口续命。
- **断点续跑**：独立磁盘检查点模块 `pipeline_checkpoint.py` 复用 `raster_cache.py` 临时目录安全模型，严格隔离用户且零凭证落盘，确保前端与 Agent 共享同一份可续跑任务状态（`georefPipelineSession.ts`）。
- **栅格导出**：公共 `rasterExportService.ts` 统一处理 File/ArrayBuffer/Blob/URL 四种源，不引入任何 `ol`/`cesium` 依赖，严格符合领域隔离门禁。
- **Agent Skill**：严格遵循平台现有 `agentCapabilityRegistry` + `agentToolsSchema` 渐进披露模式，在前端 `georefSkillExecutor.ts` 中调用现有 `/api/georef/*` 接口与 `importIntoActiveScene` 登记 TOC，零后端工具执行、零密钥进出 LLM。

## 4. 验收标准

- 后端：`check_app_import.py` 与全量 `pytest` 通过（含断点续跑、防重复扣费、超时常量、权限/过期校验）。
- 前端：`typecheck`、`eslint --max-warnings=0`、专项与相关单测（`tests/georef`、`tests/chat`、`tests/layer-tree`）、`npm run build` 全部通过。
- 门禁：`CheckConfigRegistry`、`CheckDocumentation`、`CheckDomainDeps`、`CheckVueParadigm`、`CheckArchGuardrails`、`CheckVersionConsistency` 全绿；`CheckStructureTree`、`CheckUiConventions`、`CheckBundleBudget` 对本次改动零新增违规。
- HF Space 红线扫描无真阳性命中，`deploy/.env` 生产红线基线未破坏。

## 5. 改动文件清单（实施完成后回填）

### 后端
- `backend/config/catalog.py`（超时 ×2 登记，新增 `VITE_GEOREF_AI_REQUEST_TIMEOUT_MS` 默认 `480000`）
- `deploy/.env.example`、`deploy/.env`（同步超时键；红线键保持 `PROXY_ALLOW_PRIVATE_HOSTS=false`、`DOWNLOAD_ALLOW_PRIVATE_HOSTS=false`、`PROXY_RATE_LIMIT=600`）
- `backend/domains/tiles/georef/ai_generate_engine.py`、`ai_generate_router.py`、`georef_engine.py`、`router.py`
- `backend/domains/tiles/download/tile_engine.py`
- `backend/api/agent_chat/{constants,schemas,db,upstream_http,upstream_stream}.py`
- `backend/domains/tiles/georef/raster_cache.py`（`STAGED_TTL_SECONDS=2400`，新增 `touch_staged_raster`）
- **新增** `backend/domains/tiles/georef/pipeline_checkpoint.py`（40min 用户隔离检查点、原子落盘、256MB 上限、零凭证存储）
- `backend/domains/tiles/georef/pipeline_engine.py`、`pipeline_router.py`（新增 `POST /api/georef/pipeline/{job_id}/resume`）
- `backend/tests/test_georef_pipeline.py`、`backend/tests/test_georef_ai_generate.py`

### 前端
- `frontend/src/config/publicRuntime.ts`、`frontend/src/api/backend/agent.ts`、`frontend/src/api/georef.ts`
- **新增** `frontend/src/domains/common/data-import/utils/georefPipelineSession.ts`
- **新增** `frontend/src/domains/common/data-import/composables/georefPipelineHelpers.ts`
- `frontend/src/domains/common/data-import/composables/useGeorefPipeline.ts`
- `frontend/src/domains/common/data-import/components/GeorefPipelineProgress.{ts,vue}`
- `frontend/src/domains/common/data-import/components/GeorefStudio.{ts,vue}`
- **新增** `frontend/src/domains/common/layer-tree/actions/rasterExportService.ts`
- **新增** `frontend/src/domains/cesium/utils/cesiumRasterExport.ts`
- `frontend/src/domains/common/layer-tree/{protocol.ts,factory.ts,menu/types.ts,menu/contextMenu.ts,actions/contextActionManager.ts,actions/layerExportService.ts,components/TOCTreeItem.ts,stores/layer/layerHelpers.ts,stores/layer/layerTreeBuilder.ts}`
- `frontend/src/domains/ol/data-import/raster/{rasterLayerFactory.ts,nonGeorefTiffLayer.ts}`
- `frontend/src/domains/ol/composables/useMapContainerActions.ts`、`frontend/src/domains/ol/components/MapContainer.ts`
- `frontend/src/domains/cesium/stores/cesiumLayerNodeBuilder.ts`、`frontend/src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts`
- **新增** `frontend/src/domains/common/chat/skills/{georefSkill.ts,georefSkillExecutor.ts}`
- `frontend/src/domains/common/chat/constants/{agentCapabilityRegistry.ts,agentToolsSchema.ts,agentToolRouter.ts}`
- `frontend/src/domains/common/chat/agent/{AgentExecutor.ts,MapCommandBus.ts,mapCommand/olAdapter.ts,mapCommand/cesiumAdapter.ts}`
- `frontend/src/domains/common/chat/composables/{chatIntentFallback.ts,chatStreamHelpers.ts,useAgentMapContext.ts,useChatOrchestrator.ts}`
- `frontend/src/domains/common/chat/components/{ChatPanelContent.ts,ChatPanelContent.vue,ChatInputBar.ts,ChatInputBar.vue,ChatMessageList.ts}`
- `frontend/src/domains/common/shell/ControlsPanel.ts`
- `frontend/src/app/composables/{homeEngineViewBridge.ts,useHomeEngineSwitch.ts}`
- `frontend/src/domains/common/command-bus/GISCommander.ts`
- `frontend/src/locales/{zh-CN,en-US}/{misc.ts,search-shell.ts,ui.ts}`
- `frontend/tests/georef/{georefPipeline.test.ts,georefRestoreTimeout.test.ts}`
- **新增** `frontend/tests/chat/georefSkill.test.ts`、`frontend/tests/layer-tree/rasterTifExport.test.ts`

### 文档
- `Docs/Guide/backend-structure.md`
- `Docs/Guide/frontend-structure.md`
- `Docs/Architecture/ai-image-georeference-reconstruction.md`

## 6. 实测验证结果（实施完成后回填）

### Automated Verified（全部在最终代码修改后实跑）
- **后端导入与路由校验**：`cd backend && uv run python scripts/check_app_import.py` → `[OK] import app 通过（桩三方：无）` · `[OK] 路由断言通过（共 162 条，无 /proxy/* 与 /tiles/* 瓦片中转）`
- **后端全量单测**：`uv run pytest -q --basetemp .../scratch/pytest` → **`869 passed, 7 warnings, 53 subtests passed in 11.98s`**（含 40min TTL、`prepare→generate→restore→vectorize` 逐段续跑零重复扣费、跨用户 404、运行中 409、过期 410、自定义凭证不落盘、`timeout=360/240` 断言）
- **前端类型检查**：`npm run typecheck` → exit `0`
- **前端 Lint**：`npx eslint src --max-warnings=0` → exit `0`
- **前端定向测试**：`npx vitest run tests/georef tests/chat tests/layer-tree` → **`22 files / 98 tests passed`**（exit `0`）
- **前端生产构建**：`npm run build` → exit `0`；产物分片校验 `resume_georef_pipeline` / `georefSkillExecutor` / `exportGeorefRasterById` 仅存在于懒加载分片 `ChatPanelContent-fkPUP7vN.js`，未泄漏至入口或落地页。
- **仓内一致性门禁**：
  - `CheckConfigRegistry.py -q` → exit `0`（配置登记门禁全部通过）
  - `CheckDocumentation.py --quiet` → exit `0`（后端结构树 218/218 漏 0 幽灵 0；TODO 48/48 漏 0）
  - `CheckDomainDeps.py frontend/src` → exit `0`（`TOTAL: 0`）
  - `CheckVueParadigm.py frontend/src` → exit `0`（93 个范式化组件全部通过）
  - `CheckArchGuardrails.py --quiet` → exit `0`（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）
  - `CheckVersionConsistency.py` → exit `0`（`V3.7.64` 一致）
  - `CheckStructureTree.py` → 本次暂存变更集内统一弹层重构引入的漂移（`+ overlayDialog.ts`、`- UiConfirmHost.{ts,vue}`、`- UiDialog.{ts,vue}`），已在 V3.7.65 审查收口中同步修复至退出码 `0`。
  - `CheckUiConventions.py` → 仅存 HEAD 既有漂移（`GlobalLoading.vue`、`NotFoundView.vue` 等），本次改动文件零违规。
  - `CheckBundleBudget.py` → `cesium_container_closure_gzip_kb` `750.18 kB`（基线 `833.84 kB`，`-83.66`）、`home_view_closure_gzip_kb` `520.71 kB`（基线 `577.31 kB`，`-56.60`）；`entry_closure_gzip_kb` `87.72 kB`（改动前 HEAD 基线 `87.71 kB`，`+0.01 kB`，既有回退相对 `83.96 kB`）、`landing_view_closure_gzip_kb` `115.94 kB`（改动前 HEAD 基线 `115.92 kB`，`+0.02 kB`，既有回退相对 `113.18 kB`）。
- **HF Space 红线与 diff 扫描**：`git diff --unified=0` 新增行对红线关键词与 `transition: all` / 硬编码 hex / `<svg>` / `<select>` 零命中；`deploy/.env` 与 `deploy/.env.example` 红线键未改动。

### Needs Real-Device / Manual Verification
- 真实上游生图 API 长耗时（>180s 至 ~360s）端到端调用与主动断网/超时后点击「从「…」续跑」核验不重复扣费。
- 真实浏览器中通过 `ControlsPanel` AI 入口、`GeorefStudio`「AI 对话重建」入口、`ChatMessageList` 引导卡与 `ChatInputBar` 技能弹层走完自然语言→预检→流水线上屏全流程，核对工具胶囊实时进度与亮/暗主题、移动端 `pointer: coarse` ≥40px 触控区。
- 真实导入 2D OL 与 3D Cesium GeoTIFF 图层后在 TOC 右键菜单导出 `.tif` 并用 QGIS/GDAL 核对 CRS 与像元无损一致。

## 7. 遗留与风险（实施完成后回填）

- **既有 HEAD 漂移（未在本次无关范围改动）**：
  - `CheckStructureTree.py`：`overlayDialog.ts` 未登记，`UiConfirmHost.{ts,vue}` 与 `UiDialog.{ts,vue}` 为幽灵条目。
  - `CheckUiConventions.py`：`GlobalLoading.vue`、`NotFoundView.vue`、`AuthDecorBackground.vue`、`AuthGlobeStage.vue`、`LilGuiControls.ts` 等既有回退。
  - `CheckBundleBudget.py`：`entry_closure_gzip_kb`（87.71→87.72 kB）与 `landing_view_closure_gzip_kb`（115.92→115.94 kB）的既有超基线状态源自此前提交 `8c5aab43`（本次 `ControlsPanel` 仅触发事件不导入 chat/georef，增量仅 +0.01~0.02 kB）。
- **多 worker 限频与检查点范围**：`pipeline_checkpoint.py` 沿用进程内索引与临时目录（对齐当前单进程部署）；如后续扩展多 worker 需迁移至共享存储。
- **调试中发现并修复的两处细节**：
  - `GEOREF_SKILL_TRIGGERS` 补充自然语言提取短语（如“建筑轮廓”“提取耕地”“影像解译”），避免多轮对话漏匹配。
  - `test_georef_pipeline.py` 中游客主体键实测为 `guest_uid_a`（而非 `guest:guest_uid_a`），已修正 fixture 重置键并验证限频与检查点隔离。
