# AI 影像地理重建：双模式重构（一键后端调度全流程 + 分步/第三方工作台）

- 日期：2026-12-30
- 主题：`georef-oneclick-pipeline-redesign`
- 关联前置记录：`Docs/LLM_record/26-12/2026-12-30/2026-12-30-georef-ai-image-api-integration.md`

## 1. 背景与根因

上一版将通用生图 API（平台 / 自定义 / 手动上传）接入了 `GeorefStudio` 的第 3 步，但主流程交互仍然以「外部平台手工中转」为默认心智：
1. 用户即使使用本平台（或自有 API），仍被迫经历「第 1 步导出并下载 ZIP/PNG → 第 2 步切页签选方向复制 → 第 3 步再点击生图 → 第 4 步再切页签点矢量化」的 4 步人工串联；
2. 4 个步骤为了兼容第三方手动模式暴露了 20+ 个参数（导出格式、命名、提示词全文预览、sidecar 拖拽、各种阈值），普通用户在默认平台模式下操作成本过高；
3. 浏览器侧发起 30–60 秒生图请求并伴随全屏遮罩阻塞操作，缺少渐进式阶段反馈与取消控制，且容易产生多余的中间文件下载。

## 2. 双模式目标架构

将 `GeorefStudio` 升级为 **「一键全流程（默认）」 + 「分步 / 第三方平台」** 双模式，两者共享同一份 `ExtentPicker`、底图源、任务预设、生图配置（`useGeorefAiGenerate`）、暂存 GeoTIFF 与矢量化控制器（`useGeorefVectorize`）：

### 模式一：`studioMode = 'auto'`（默认 · 一键全流程）
- **零中间下载、后端异步全链路调度**：用户仅需配置 3 张去描边轻量卡片：
  1. **影像来源与范围**：在线底图框选（共享唯一 `ExtentPicker`）或上传自有 GeoTIFF；画幅与画质收纳进默认折叠的 `AccordionCard`（标题摘要展示如 `1:1 · 标准 1024`），隐藏 ZIP/PNG 导出格式冗余项；
  2. **重建任务**：9 项栅格 AI 任务网格（排除 3D Blender），自动联动 `autoVectorize`（6 类提取/分类任务默认开启，超分/风格化/地形晕渲默认关闭）与 `autoLoadToMap`（默认开启）；提示词微调、输出命名、最小面积与色彩容差折叠于 `AccordionCard`；
  3. **生图引擎**：内联切换 `平台 API`（默认若已配置，单行紧凑状态条 + `每次 {cost} 额度 · 免登录可用`）与 `自定义 API`（共用 `localStorage` 与 Token 遮蔽防密码管理器误填，平台额度 0 消耗）。
- **后端异步调度**：点击「一键运行全流程」触发 `POST /api/georef/pipeline/start`，后台任务依次执行：
  1. `prepare`：在线底图拼装裁剪（`export_png`）或自有 GeoTIFF 提取（`extract_from_geotiff`），立即产出参照图缩略图 `ref_preview_data_url`；
  2. `generate`：调用平台或自定义生图 API（`generate_image_via_api`），**仅在上游成功后扣减平台额度**，立即产出 `ai_preview_data_url`；
  3. `restore`：无损回注 GeoTIFF（`restore_geotiff`）并写入用户隔离暂存缓存 `raster_cache`（含 AI 原始图 `.src`）；
  4. `vectorize`（可选）：按任务预设自动构造 `VectorizeConfig`（或对增强类任务执行 `inspect` 智能兜底）并暂存 GeoJSON（`{raster_id}.geojson`）；0 要素或非致命 `ValueError` 时降级记录 warning 并照常交付 GeoTIFF，绝不浪费生图结果与额度。
- **非阻塞进度与结果交付**：运行期间不弹全屏遮罩，在面板内展示 4 阶段时间轴、已耗时与渐进式前后对比缩略图；吸底栏提供取消按钮。完成后按 `autoLoadToMap` 直接将主结果（有矢量则优先 GeoJSON，否则 GeoTIFF）显示到 2D OL 地图并登记 TOC，**不强弹浏览器下载**；结果卡提供按需上屏、按需下载（GeoJSON / GeoTIFF / AI 原图）与「进入分步工作台精调参数」（无缝跳至手动模式第 4 步并绑定当前 `raster_id`）。

### 模式二：`studioMode = 'manual'`（分步 / 第三方平台）
完整保留原有 4 步独立向导（1 导出 → 2 提示词 → 3 重建 [平台/自定义/手动上传/3D模型] → 4 矢量化），供第三方平台手工出图、逐项参数精调或 3D Tiles 锚定使用。

## 3. 后端契约与安全不变量

- `backend/domains/tiles/georef/raster_cache.py`：扩展 `StagedRasterRecord` 增加 `vector_path` / `vector_filename` / `vector_bytes`，并入 `total_disk_bytes` 淘汰计数与清理；新增 `put_staged_vector` 与 `get_staged_vector`（校验 UUID、归属主体与 TTL）。
- `backend/domains/tiles/georef/pipeline_engine.py`：内存异步任务表（TTL 1200s、全局上限 64、全局活跃并发 6、单用户活跃 1），**严禁在 `PipelineJob` 保存 `api_token` 或完整自定义 `api_url`**；阶段 2 结束后立即清空局部 token 变量；异常文本经 `_redact_token` 脱敏。
- `backend/domains/tiles/georef/pipeline_router.py`（挂载于 `backend/app.py` 并在 lifespan shutdown 调用 `cancel_all_pipeline_jobs`）：
  - `POST /api/georef/pipeline/start`（免登录可用，复用 `require_api_access_or_guest_noconsume`；入队前同步完成限频、活跃任务上限、瓦片模板 SSRF、`plan_export` 范围上限、GeoTIFF 魔数/尺寸、自定义 URL SSRF、平台未配置 `503` 与只读配额预检 `402 QUOTA_EXCEEDED`）
  - `GET /api/georef/pipeline/{job_id}`（轻量轮询，严格按 `owner_subject` 隔离，越权/过期返回 `404`）
  - `POST /api/georef/pipeline/{job_id}/cancel`（按 `owner_subject` 隔离取消）
  - `GET /api/georef/staged/{raster_id}/vector`（按 `owner_subject` 隔离下载暂存 GeoJSON）
- 严守 HF Space 红线、不引入任何 `/proxy/*` 或 `/tiles/*` 路由、不泄露密钥、不执行 `git push`。

## 4. 变更文件范围

- 后端：`raster_cache.py`、`pipeline_engine.py`（新增）、`pipeline_router.py`（新增）、`backend/app.py`、`backend/tests/test_georef_pipeline.py`（新增）
- 前端：`frontend/src/api/georef.ts`、`georefPromptPresets.ts`、`georefPromptBuilder.ts`、`useGeorefPipeline.ts`（新增）、`GeorefOneClickWorkbench.ts` & `.vue`（新增）、`GeorefStudio.ts` & `.vue`、`frontend/src/locales/{zh-CN,en-US}/misc.ts`、`frontend/tests/georef/georefPipeline.test.ts`（新增）、`frontend/tests/georef/georefStudioPanel.test.ts`
- 文档：`Docs/Guide/backend-structure.md`、`Docs/Guide/frontend-structure.md`、`Docs/Architecture/ai-image-georeference-reconstruction.md`

## 5. 验收标准

- 后端：`check_app_import.py` 通过；`test_georef_pipeline.py` 覆盖底图/本地 GeoTIFF 全链路、增强预设跳过与自动回退、402 预检零扣费、失败零扣费、自定义模式零扣费与 SSRF 拦截、跨用户 404 隔离、取消任务、第 4 步零要素降级交付；全量 `pytest` 通过。
- 前端：`typecheck`、`eslint --max-warnings=0`、`vitest run tests/georef tests/basemap/basemapPanelBinding.test.ts tests/ui/extentPickerOverlayLifecycle.test.ts`、`npm run build` 均通过，且 `GeorefOneClickWorkbench` 留在 `GeorefStudio` 懒加载 chunk 中不泄漏进首屏入口。
- 门禁：`CheckDocumentation`、`CheckConfigRegistry`、`CheckDomainDeps`、`CheckVueParadigm`、`CheckArchGuardrails`、`CheckVersionConsistency` 全绿；`CheckUiConventions` 与 `CheckStructureTree` 对本次新增/修改文件零新增违规。
- 实测边界：严格区分「自动化验证已通过」与「待真实浏览器/移动端/在线底图网络实测」。

## 6. 验证结果回填

### Automated Verified（自动化验证已通过）
- **后端导入与路由断言**：`cd backend; uv run python scripts/check_app_import.py` → `[OK] import app 通过（桩三方：无）`，共 161 条路由，无 `/proxy/*` 或 `/tiles/*` 瓦片中转。
- **后端测试**：
  - 专项：`uv run pytest tests/test_georef_pipeline.py tests/test_georef_ai_generate.py -q --basetemp <scratch>` → `22 passed, 2 warnings in 1.25s`。
  - 全量：`uv run pytest -q --basetemp <scratch>` → **`867 passed, 7 warnings, 53 subtests passed in 12.32s`**。
- **前端检查与构建**：
  - `npm run typecheck` → 0 errors。
  - `npx eslint src --max-warnings=0` → 0 errors / 0 warnings（已修复 `GeorefOneClickWorkbench.ts` 中 `Circle` 保留字重命名为 `CircleIcon`）。
  - `npx vitest run tests/georef tests/basemap/basemapPanelBinding.test.ts tests/ui/extentPickerOverlayLifecycle.test.ts` → **`12 files / 66 passed in 1.27s`**（`georefPipeline.test.ts` 3/3、`georefStudioPanel.test.ts` 8/8、零新增 Vue warning）。
  - `npm run build` → PASS (`built in 10.39s`)；分包核查：`ENTRY=index-wycR5S33.js (240.4 KB)` 为 `ENTRY-CLEAN-NO-LEAK`，`pipeline/start` 位于独立 API 懒分片 `georef-3mxQ79iU.js`，`oc-preset-grid` 位于懒分片 `GeorefStudio-Bprun9jX.js (187.8 KB)`。
- **仓库门禁**：
  - `CheckDocumentation.py --quiet` → PASS（后端结构树 `217/217` 漏登记 0 / 幽灵 0；TODO 索引 `48/48`）。
  - `CheckConfigRegistry.py -q` → PASS。
  - `CheckDomainDeps.py frontend/src` → PASS（`TOTAL: 0`）。
  - `CheckVueParadigm.py frontend/src` → PASS（`92/92`）。
  - `CheckArchGuardrails.py --quiet` → PASS（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`；`GeorefStudio.ts` 为 687 行）。
  - `CheckVersionConsistency.py` → PASS（`OK V3.7.64`）。
  - 敏感信息与 UI 规范扫描：本次全部新增/修改文件 `NO-SECRET-LEAKED`，`GeorefOneClickWorkbench.{vue,ts}` 与 `useGeorefPipeline.ts` 零 `transition: all` / 原生 `<select>` / 内联 `<svg>` / 6 位十六进制色值 / 数字 `z-index`（`GeorefStudio.vue` 仅含 3 处存量 `--color-warning-dark` 回退色）。
- **既有关联仓内漂移（来自 HEAD `8c5aab43`，非本次引入，未越界改动）**：
  - `CheckStructureTree.py`：`overlayDialog.ts` 漏登记及 `UiConfirmHost.{ts,vue}`、`UiDialog.{ts,vue}` 幽灵条目。
  - `CheckUiConventions.py`：`GlobalLoading.vue` 原生 `<select>`、`NotFoundView.vue` 等存量内联 `<svg>` 与硬编码色值。

### Needs Real-Device / Manual Verification（待人工/真机/线上环境复核）
- 当前环境变量未设置 `MG_KEY`，本次未重复发起真实 Magpie (`ai.negiao.cn`) 线上扣费调用；真实一键全流程需在管理后台填好 Magpie API 后从浏览器端发起联调（含在线底图出口网络、生图返回、自动显示上屏与按需下载）。
- 视觉与交互人工核对：桌面端/深色蓝绿主题对比度、渐进式对比预览排版、取消运行响应、以及移动端真机 `@media (pointer: coarse)` ≥40px 触控目标体验。
- 本地变更未执行 `git push`，需由用户自行审核并推送。
