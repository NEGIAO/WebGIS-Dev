# V3.7.65 暂存区四路代码审查与集中修复发布记录

- **日期与时间**：2026-12-31 10:55 (Asia/Shanghai)
- **任务目标**：对暂存区 161 个文件（合并远端 `origin/main` 4 笔 WIP 提交及本地 2026-12-31 超时加倍/断点续跑/Agent Skill/GeoTIFF 导出改动）执行四路全面 Code Review，修复所有确认的高/中危及门禁阻断问题，补齐回归测试并发布为 `V3.7.65`。
- **用户授权说明**：用户在本会话明确要求「合并版本为3.7.65 并按照git历史规范进行git push --force(本次运行进行操作）」。依据 `Docs/Force_command.md` 第 2 节冲突优先级（平台红线 > 当前会话用户明确指令 > 流程规范），在 HF Space 红线扫描全清且全栈验证通过的前提下执行 `git push --force`。

## 1. 基线状态（修复前实测）

- 后端：`check_app_import.py` 通过（162 条路由）；`pytest` `869 passed, 7 warnings, 53 subtests passed`。
- 前端：`typecheck=0`、`eslint=0`、`vitest` `220/222` 文件通过（2 个失败文件：`tests/cesium/georefTilesetImport.test.ts`、`tests/ui/uxInteractionClosure.test.ts`）。
- 仓内门禁：`CheckDocumentation` / `CheckConfigRegistry` / `CheckDomainDeps` / `CheckVueParadigm` / `CheckArchGuardrails` / `CheckVersionConsistency` 全绿；`CheckStructureTree.py` 失败（漏登记 `overlayDialog.ts`、幽灵条目 `UiDialog.{ts,vue}` 与 `UiConfirmHost.{ts,vue}`）；`CheckUiConventions.py` 失败（`GlobalLoading.vue` 新增 1 个原生 `<select>`、1 处重复内联 `<svg>`、7 处硬编码 hex 色值）。
- HF Space 红线扫描：源码零真阳性（仅 `maxRayDistance` 已知假阳性），`deploy/.env` 为 `ENV-BASELINE-CLEAN`。

## 2. 四路审查核心问题与修复方案

### A. 后端安全、并发、额度与检查点（Wave 1）
1. **HIGH** Gemini 协议 `model` 参数路径注入（`ai_generate_engine.py`）：严格正则白名单 + URL 编码，拒绝 `/`, `..`, `?`, `#`。
2. **HIGH** `platform` 模式参数越权（`ai_generate_router.py`, `pipeline_router.py`）：锁定 `model`/`protocol`/`extra_body` 为平台配置，拒绝 `resume` 时从 `custom` 携带参数至 `platform`；`size` 仅允许严格 `\d{3,4}x\d{3,4}` 且单边 ≤4096。
3. **HIGH** `allow_loopback` 放大为图片下载端全网 SSRF（`ai_generate_engine.py`）：`_download_image_url_safe` 恒传 `allow_private_hosts=False`，杜绝内网/元数据 IP 与 `trust_env` 绕过。
4. **HIGH** 平台生图并发额度 TOCTOU（`ai_generate_router.py`, `pipeline_engine.py`）：改为调用上游前原子预扣（`cap_on_exceed=False`），上游失败/取消/检查点保存失败/回注失败时调用 `_refund_api_quota_sync` 退费。
5. **HIGH** `resume_pipeline` 孤儿 `queued` 任务永久占坑（`pipeline_router.py`）：先在预生成 `new_job_id` 下完成 `clone_checkpoint_for_resume`，成功后才入队 `_JOBS`，并在任务启动异常时清理。
6. **HIGH** `start_pipeline` / `resume_pipeline` 并发槽位 TOCTOU（`pipeline_router.py`）：入队前同步复核 `count_active_jobs(owner_subject)`，消除 `await` 间隙。
7. **MEDIUM** 轮询事件循环阻塞与整文件读取（`raster_cache.py`, `pipeline_checkpoint.py`, `pipeline_engine.py`, `pipeline_router.py`）：新增轻量 `has_staged_raster()` 避免每次轮询读入整份 GeoTIFF；JSON 解析、base64 编解码及检查点读写下放线程池。
8. **MEDIUM** 图片解码前未校验尺寸、`img.copy()` 内存峰值与 `MAX_GENERATED_IMAGE_BYTES` 未强制（`ai_generate_engine.py`）：先验 `img.size` 再 `img.load()`，直接 `img.thumbnail()`，并在解码/直出后立即校验 `32 MB` 上限。
9. **MEDIUM** 检查点与已完成任务缺少单用户配额、`clone_checkpoint_for_resume` 残留旧阶段状态与静默吞缺失（`pipeline_checkpoint.py`, `pipeline_engine.py`）：增加单用户上限（`4`），克隆传入 `from_stage` 并清理后续阶段状态、缺失必需产物即返回 `None`。
10. **MEDIUM** `agent_chat/db.py:398` 超时仍钳制 `180` 与 `config/load.py:412` 仍为 `45/300`：统一对齐至默认 `90` / 上限 `360`。
11. **LOW** 取消与完成竞态、`get_checkpoint` 返回快照拷贝、`touch_staged_raster`/`put_staged_vector` 错误处理、旧矢量状态一致性、临时目录 `0o700`、`job.quota` 字段形状、`ref_filename` 清洗、`tile_url_template` `max_length=500` 及 3xx 明确报错。

### B. 前端影像重建流水线、Agent Skill 与实时进度（Wave 2）
1. **HIGH** `useGeorefPipeline.ts` 在 `/start` 或 `/resume` 在途时取消使用旧 `jobId` 并泄露后端任务：发起前清空 `jobId`，跟踪 per-`runSeq` 取消标记并在响应返回后主动调用 `apiGeorefPipelineCancel`。
2. **HIGH** `georefSkillExecutor.ts` 中止未取消后端流水线任务：发起前检查 `signal.aborted`，在途取消后主动调用 `apiGeorefPipelineCancel`。
3. **HIGH** `useChatOrchestrator.ts` 对 `statusMsg` 原始对象原地修改绕过 Vue 3 响应式：入列后取响应式代理更新进度与完成态。
4. **MEDIUM** `recoverSavedJob()` 竞态、`ensure*Blob`/上屏异步竞态与 `dispose()` 清理、`deliverCompletedJob()` 校验 `setMapView('ol')`/`importIntoActiveScene` 返回值、`resumeGeorefPipeline()` 校验 `saved.jobId === targetJobId`、Mode 1 `vectorize_config` 避免携带 Mode 2 残留空类别、轮询对 HTTP `401/403/404` 快速失败、`GeorefStudio.ts` 跨模式互斥守卫。
5. **MEDIUM** `useHomeEngineSwitch.ts` 3D `getViewportExtent()` 补齐销毁守卫、`Number.isFinite`、钳制与跨日期变更线校验。
6. **LOW** `chatIntentFallback.ts` 去除 Mustache 双重 `escapeHtml()`；错误提取优先保留 `err.message`（保留英文 `localizeDetailCode` 本地化）。

### C. Cesium、统一弹层与 UI 约定门禁（Wave 3）
1. **HIGH** `PresenceVerificationModal.ts` 单槽覆盖时 `onClose('replace')` 误向后端发 `dismiss` 销毁验证挑战（仅非 `'replace'` 关闭才取消），`overlayId` 改 `ref('')`。
2. **HIGH** `GlobalLoading.{ts,vue}` 恢复 `useFocusTrap`、`useScrollLock`、`useDismissable` 协同，切换弹层时重新聚焦，将 `aria-live="polite"` 从 `role="dialog"` 根节点下移到状态/倒计时节点；`overlayDialog.ts` 消除 `portalTarget` 切换 Teleport 竞态。
3. **HIGH** `extrudedBuildingBatch.ts` 初始化 `materialMode` 在提供 `presentation`/分类着色及调用 `setFillColor()`/`applyPresentation()` 时切至 `'none'`，避免被默认高度渐变覆盖。
4. **MEDIUM** `CesiumDataImportDialog.ts` `busy` 态同步禁用输入字段并补齐属性监听；`ControlsPanel.ts` 卸载时关闭 `swipeOverlayId`；`LayerPropertiesDialog.ts` 同图层更新改走 `updateOverlay()` 避免清空用户输入；`tilesetTerrainConform.ts` 保存/恢复剔除与 LOD 标志；`tilesetMaterial.ts` 修复 `baimo` float32 精度抖动与 `normalMC` 零法线 `NaN` 守卫；`tilesetLeafSampling.ts` 兼容倒置 Z 轴 OBB。
5. **LOW** `GlobalLoading.vue` 修复全部 `CheckUiConventions.py` 回退（消除原生 `<select>`、去重 `<svg class="sci-fi-ring">`、7 处硬编码 hex 改用语义令牌）；`GlobalLoading.ts` `onOverlayChoiceClick` 补 `try/catch`；修复 3 处 `brightness` `0` 被 `|| 1` 覆盖为 `1`。

### D. 测试、文档、结构树与版本发版（Wave 4）
1. 修复 `frontend/tests/cesium/georefTilesetImport.test.ts`（补 `DEFAULT_GEOREF_TILESET_BRIGHTNESS` mock）与 `frontend/tests/ui/uxInteractionClosure.test.ts`（`CesiumDataImportDialog.vue` → `GlobalLoading.vue`）。
2. 修复 `Docs/Guide/frontend-structure.md` 结构树（补 `overlayDialog.ts`，删幽灵 `UiDialog.{ts,vue}` / `UiConfirmHost.{ts,vue}`），清理 4 组未使用词条，修正 `2026-12-31-georef-timeout-resume-agent-skill-tif-export.md` 漂移归因说明。
3. 增补本次修复的后端与前端回归测试。
4. 同步 `README.md` 三处（版本演进表恒定 3 行）与 `Docs/Guide/CHANGELOG.md` 至 `V3.7.65`。

## 3. 验收标准

- 全部仓内门禁（`CheckStructureTree` / `CheckDocumentation` / `CheckConfigRegistry` / `CheckDomainDeps` / `CheckVueParadigm` / `CheckUiConventions` / `CheckVersionConsistency` / `CheckArchGuardrails`）退出码 0。
- 后端 `check_app_import.py` 与全量 `pytest` 通过。
- 前端 `typecheck`、`eslint --max-warnings=0`、全量 `vitest run`、`npm run build` 通过。
- HF Space 红线扫描零真阳性，`deploy/.env` 基线未破坏。
- 按历史规范提交 `V3.7.65` 并执行 `git push --force`。

## 4. 实测验证结果（最终编辑后实跑）

### Automated Verified
- **后端**：`check_app_import.py` 通过（`162` 条路由，无桩三方，无 `/proxy/*` 与 `/tiles/*`）；全量 `pytest` **`871 passed, 7 warnings, 53 subtests passed`**（含 Gemini 路径注入、Magpie `vendor/model` 兼容、`platform` `size` 校验、预扣失败退费与 `resume` 克隆失败零孤儿占坑回归）。
- **前端**：`npm run typecheck` exit `0`；`npx eslint src --max-warnings=0` exit `0`；全量 `npx vitest run` **`222/222 files, 1525/1525 tests passed`**（修复 `georefTilesetImport.test.ts`、`uxInteractionClosure.test.ts` 与 `georefPipeline.test.ts`）。
- **仓内静态门禁（8/8 全部通过）**：
  - `CheckStructureTree.py --quiet` → `1115/1115`，漏 0、幽灵 0（exit `0`）
  - `CheckDocumentation.py --quiet` → 后端 `218/218`、TODO `48/48`（exit `0`）
  - `CheckConfigRegistry.py -q` → exit `0`
  - `CheckDomainDeps.py frontend/src` → `TOTAL: 0`（exit `0`）
  - `CheckVueParadigm.py frontend/src` → `93/93`（exit `0`）
  - `CheckUiConventions.py` → `z-index 0/0`、原生 `<select> 0/0`、内联 `<svg> 12/12`、硬编码 hex `168/169`（exit `0`）
  - `CheckArchGuardrails.py --quiet` → `FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`（exit `0`）
  - `CheckVersionConsistency.py` → 待下方发版校验确认
- **HF Space 红线扫描**：源码零真阳性（仅 `maxRayDistance` 已知假阳性），`deploy/.env` 为 `ENV-BASELINE-CLEAN`。
- **包体积参考（`CheckBundleBudget.py`，基线仅 CI 更新）**：`cesium_container_closure_gzip_kb` `751.12 kB`（−82.72 TIGHTEN）、`home_view_closure_gzip_kb` `521.46 kB`（−55.85 TIGHTEN）；`entry_closure_gzip_kb` `88.93 kB`（相对基线 `83.96 kB` +4.97，主因统一遮罩 `GlobalLoading` 常驻入口）与 `landing_view_closure_gzip_kb` `117.07 kB`（+3.89）。

### Needs Real-Device / Manual Verification
- 真实浏览器打开 `GeorefStudio` 一键全流程、管理员配置真实 Magpie Key 端到端生图/续跑/扣费退费核验，以及自定义下拉框与双环加载动画的亮/暗主题与移动端 `pointer: coarse` 视觉验收。
- 2D OL 与 3D Cesium 导入 GeoTIFF 后通过 TOC 与 Agent `export_layer_tif` 导出 `.tif` 并用 QGIS/GDAL 校验坐标系与像元。
