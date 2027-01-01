# 更新日志（CHANGELOG）

> 📌 本文件由根 [README](../../README.md) 的「版本演进」章节拆分而来，记录项目完整版本历史。最新版本摘要见 README「版本演进」章节。返回 [README 首页](../../README.md)。

---

## 版本记录

### V3.7.66 (2027-01-01) — 大范围分幅并行 AI 影像重建、高德 MVT 底图与暂存区审查修复

- **分幅重建**：新增 grid_engine/grid_mosaic/pipeline_grid_runner/grid_router，支持最多 4×4 分幅并行生图、断点续跑仅补跑失败幅、失败幅自动退费。
- **审查修复**：`MAX_URL_LAYER_NUMBER` 同步为 307（新增 13 个高德 MVT 预设，修复 vitest 失败）；`GEOREF_TILE_CONCURRENCY` 默认值统一为 9（1–16）；`grid_mosaic` 校验清单画布与子图尺寸上限，防止恶意清单导致内存放大。

### V3.7.65 (2026-12-31) — AI 影像重建通用生图 API 与一键流水线、40min 断点续跑、Agent Skill、GeoTIFF 无损导出、统一弹层重构与四路审查收口

> 审查与发布记录见 [2026-12-31-v3765-staged-review-release.md](../LLM_record/26-12/2026-12-31/2026-12-31-v3765-staged-review-release.md)；专题日志见 `Docs/LLM_record/26-12/2026-12-30/` 与 [2026-12-31-georef-timeout-resume-agent-skill-tif-export.md](../LLM_record/26-12/2026-12-31/2026-12-31-georef-timeout-resume-agent-skill-tif-export.md)。

- **AI 影像重建通用生图 API 与一键全流程异步流水线**：后端新增 `ai_generate_{config,engine,router}.py`（兼容 `auto` / `openai_edits` / `openai_chat` / `openai_generations` / `gemini` / `generic_multipart`，严格 SSRF 与平台/自定义通道隔离、免登录游客额度计费与管理员后台配置）及 `pipeline_{checkpoint,engine,router}.py`（`prepare→generate→restore→vectorize` 异步调度、40 分钟用户隔离磁盘检查点、零凭证落盘与 `POST /api/georef/pipeline/{job_id}/resume` 逐段续跑零重复扣费）；前端重构 `GeorefStudio` 为「一键全流程（默认） + 分步/第三方」双模式，新增 `GeorefOneClickWorkbench`、`GeorefPipelineProgress`、`GeorefAiGenerateWorkbench` 与三步引导/自动折叠聚焦体验。
- **全链路默认超时 ×2 与前后端对齐**：后端 `GEOREF_AI_GENERATE_TIMEOUT_SECONDS=360`、`AGENT_TIMEOUT_SECONDS=90`、`STAGED_TTL_SECONDS=2400`、`tile_engine` `DEFAULT_TIMEOUT=40`；前端新增 `VITE_GEOREF_AI_REQUEST_TIMEOUT_MS=480000` 并上调 `VITE_BACKEND_REQUEST_TIMEOUT_MS=40000`、`VITE_UPLOAD_REQUEST_TIMEOUT_MS=360000`、`VITE_AGENT_REQUEST_TIMEOUT_MS=180000`，流式 SSE 支持按 chunk 重置空闲超时。
- **Agent Skill 接入与 GeoTIFF 栅格导出闭环**：新增 `georefSkill.ts` / `georefSkillExecutor.ts`（100% 前端执行，提供 `inspect_georef_pipeline`、`run_georef_pipeline`、`resume_georef_pipeline`、`export_layer_tif`）与 `ControlsPanel` / `GeorefStudio` / `ChatInputBar` 快捷入口；新增 `rasterExportService.ts` 与 `cesiumRasterExport.ts`，打通 2D OL 与 3D Cesium 图层树 `.tif` 无损导出。
- **统一遮罩弹层重构与资源整理**：删除旧 `UiDialog.{ts,vue}` 与 `UiConfirmHost.{ts,vue}`，收敛至 `overlayDialog.ts` + `GlobalLoading.{ts,vue}`；`ShareData` 移除 `HENU_暗黑风格.tif` 并修正 `building7.png` 为标准 512×512 PNG；Cesium 3D Tiles 材质与贴地边界保护进一步精修。
- **本次四路审查集中修复**：
  - 后端安全/并发/额度：Gemini URL 模型名禁用 `/` 防路径注入（保留 OpenAI 兼容模型 `vendor/model`）；`platform` 模式锁定 `model`/`protocol`/`extra_body`（`size` 白名单）且禁止 `custom→platform` 续跑继承；`_download_image_url_safe` 恒传 `allow_private_hosts=False` 防止 `allow_loopback` 放大为内网/元数据 SSRF；平台生图改为调用前原子预扣（`cap_on_exceed=False`）并在失败/取消/保存检查点失败时退费，回注失败仍返回已付费 AI 原图；`resume_pipeline` 先克隆再入队消除孤儿占坑，入队前同步复核并发槽位消除 TOCTOU；新增轻量 `has_staged_raster()` 并下放检查点/JSON/base64 耗时操作至线程池；图片先验 `img.size` 再 `img.load()` 并强制 `32MB` 输出上限；增加检查点与已完成任务单用户上限（`4`）并在 `clone_checkpoint_for_resume` 清理后续阶段陈旧状态；对齐 `agent_chat/db.py:398`（上限 `360`）与 `config/load.py:412`（默认 `90`/上限 `360`）；补齐临时目录 `0o700`、取消与完成竞态守卫、`touch_staged_raster`/`put_staged_vector` 异常处理与 `tile_url_template` `max_length=500`。
  - 前端流水线/Skill/Cesium/UI：`useGeorefPipeline.ts` 与 `georefSkillExecutor.ts` 修复在途 `/start`、`/resume` 取消泄露后端任务与 `recoverSavedJob`/Blob 异步竞态，轮询对 HTTP `401/403/404` 快速失败，`deliverCompletedJob` 校验上屏结果，`resumeGeorefPipeline` 核对 `saved.jobId`；`useChatOrchestrator.ts` 通过响应式代理写入流式进度；`georefPipelineHelpers.ts` 校验 Step 4 选集防空类别覆盖预设；`GeorefStudio.ts` 补跨模式互斥；`useHomeEngineSwitch.ts` 3D `getViewportExtent()` 补销毁/有限值/跨日期变更线守卫；`chatIntentFallback.ts` 去双重 `escapeHtml()`；`PresenceVerificationModal.ts` 忽略 `onClose('replace')` 误取消并修复 Teleport 竞态；`GlobalLoading.{ts,vue}` 恢复 `useFocusTrap`/`useScrollLock`、切换重聚焦、下移 `aria-live` 并修复全部 `CheckUiConventions` 回退（自定义下拉消除原生 `<select>`、CSS 双环消除重复 `<svg>`、7 处硬编码 hex 转主题色且总基线 169→168）；`ControlsPanel.ts` 卸载关卷帘弹层、`LayerPropertiesDialog.ts` 避免响应更新清空 CRS 输入、`CesiumDataImportDialog.ts` `busy` 禁用字段；`extrudedBuildingBatch.ts` 修复默认 `gradient` 覆盖分类设色；`tilesetMaterial.ts` 修复 `baimo` float32 精度抖动与零法线 `NaN`；`tilesetTerrainConform.ts` 恢复剔除/LOD 标记；`tilesetLeafSampling.ts` 兼容倒置 Z 轴 OBB；修复 3 处 `brightness` `0` 被 `|| 1` 覆盖。
  - 测试与门禁：修复 `georefTilesetImport.test.ts` 与 `uxInteractionClosure.test.ts`；同步 `Docs/Guide/frontend-structure.md` 结构树与清理 4 组未使用词条；精简 `georefSkillExecutor.ts`/`useGeorefPipeline.ts` 恢复 `CheckArchGuardrails` 全绿；增补后端安全/并发/孤儿任务回归用例。

### V3.7.64 (2026-12-30) — Cesium 四层渲染金字塔、逐栋真地形贴地与贴地 3.0 精修、后端 3D Tiles 1.1 切片引擎、架构文档更新与四路审查收口

> 审查与发布记录见 [2026-12-30-v3764-staged-review-release.md](../LLM_record/26-12/2026-12-30/2026-12-30-v3764-staged-review-release.md)；专题日志见 `Docs/LLM_record/26-12/2026-12-30/` 与 [url-ut-lifecycle-fix](../LLM_record/26-12/2026-12-29/2026-12-29-url-ut-lifecycle-fix.md)；权威贴地与渲染架构见 [cesium-rendering-and-ground-placement.md](../Architecture/cesium-rendering-and-ground-placement.md)。

- **Cesium 四层渲染金字塔与合批架构**：
  - 新增统一分流管线 `vectorRenderPipeline.ts` 与 `VectorPrimitiveBatch`（`PointPrimitiveCollection` / 共享图集 `BillboardCollection` / `GroundPolylinePrimitive` / `GroundPrimitive` / `PolylineCollection` 降级，双容器挂载 `scene.primitives` / `scene.groundPrimitives`、不重叠矩形分批防 ShadowVolume 串色与异步就绪租约）。
  - 新增 `ExtrudedBuildingBatch`（单 `Primitive` + GPU `u_extrudeScale` 拉伸、`CullFace.BACK`、微 AO 与 `fwidth` 楼层韵律线），补齐空间网格 + 3D 射线棱柱单栋拾取高亮（`buildingBatchPicking.ts` + `useCesiumBatchPicking.ts`）、自动用途/高度分类设色（`buildingBatchStyling.ts`）以及平原/丘陵逐栋真地形贴地 + 防悬空裙边（`buildingBatchTerrain.ts`）。
  - 通视分析视线迁入 `Cesium.PolylineCollection`（复用可见/不可见材质，零 `Entity` 增删）。
- **后端 3D Tiles 1.1 四叉树切片引擎**：新增 `backend/domains/tiles/georef/baimo_tiles_engine.py`、`POST /api/georef/baimo-tiles` 与离线 CLI `Scripts/geojson_to_3dtiles.py`，输出 glTF 2.0 `.glb` + 3D Tiles 1.1 ZIP。
- **3D Tiles 逐顶点地形贴合 3.0 精修与文档全面更新**：`tilesetLeafSampling.ts` 受限 BFS 展开外联子 JSON，`tilesetTerrainConform.ts` 升级紧包络各向异性 ENU 网格、基线/残差拆分（`modelMatrix` 抬升 + `R32F` 残差纹理、修正 UV 公式消除半像素错位）与视野局域高密子网格平滑融合；全面同步 `cesium-rendering-and-ground-placement.md`、`2026-08-22-clamp-to-ground-strategy.md` 与三份历史贴地 TODO 方案及 `Docs/TODO/README.md`。
- **其余体验与修复合入**：高基数唯一值支持、URL `ut` 身份参数生命周期修复、`HomeView`/`MapContainer` 2D/3D 骨架屏、`ExtentPicker`/`CesiumExtentPicker` 叠加层生命周期与 `UiDialog` 标题色修复、建筑抓取精简属性字段与流量统计同步。
- **本次四路审查集中修复**：
  - 后端与脚本：`router.py` 将 `utf-8-sig` 解码、`json.loads` 与切片一并移入信号量保护的线程池并早释缓冲、捕获 `RecursionError` 返回 400；`baimo_tiles_engine.py` 补 `MAX_TOTAL_VERTICES=2_000_000`、保留 `(E, N, U)` 地球曲率基准 `base_u`、跨 ±180° 经度展开、`.glb` 改 `ZIP_STORED` 流式写入、sRGB→linear 色彩与静态错误文案、`shapely.prepare`、`Polygon` 异常保护、`_extract_height` 大小写防遮蔽与线程局部 `pyproj.Transformer`；`Scripts/geojson_to_3dtiles.py` 补同路径与友好退出码守卫。
  - Cesium 合批与地形/图层/表达：拆分 `vectorBatchHelpers.ts`（`vectorPrimitiveBatch.ts` 765→649 行）与 `cesiumEntitySnapshot.ts`（`cesiumEntityCompiler.ts` 739→618 行）恢复 `CheckArchGuardrails` 全绿；`buildingBatchPicking` 斜视/仰视补相机原点候选；`vectorPrimitiveBatch` 补 `terrainFitted` 切模式保 `NONE`、30% 有效采样阈值与零有效保原 Z、重置异步超时定时器、销毁守卫与 `setOpacity` 高亮重放；`extrudedBuildingBatch` 补销毁守卫与 `resetTerrain` 释缓存；`useCesiumBatchPicking` 空检 `getPickRay` 并清匹配 `selectedEntity`；`tilesetLeafSampling` 统一 `new URL` 严格同源 `http(s)` 校验、`visitedUrls` 防环与 10s 超时/`redirect: 'error'`；`tilesetTerrainConform` 改仅用有效样本算 `baselineOffset`、双缓冲含边缘填洞、解除 `MAX_CONFORM_SPAN` 死代码钳制并按 1,500 点分片采样；`tilesetMaterial` 与 `tilesetTerrainFit` 补外部 Tileset shader 销毁与异常回滚；`useCesiumLayerAdapter` / `cesiumPresentationBridge` 改用批句柄令牌重绑并复核异步 `isViewerAlive`；`vectorGroundStrategy` 识别过期/0 有效、`terrainClampService` 保护动态 `heightReference`、`cesiumEntityCompiler` 修复非 Color/Image 材质恢复与可重入挂起计数、`cesiumPortrayalGeometry` 先投影再比对、`cesiumMaterialPool` 命中刷新 LRU、`cesiumLabelLayout` 空椭球体守卫、`dataSourceLifecycle` 死 viewer 批句柄销毁、`geojsonLoader` 对齐 `allowAutoExtrude`、CSV/WKT `rawBytes` 预检及 `useCesiumCrsRedeclare` 免冗余序列化。
  - 前端公共/认证/符号/UI：`guestIdentity` / `main` / `FloatingAccountPanel` 补 `getAuthToken()` 保护与 `AUTH_CHANGED_EVENT` 写入顺序；`auth` / `RegisterView` / `router` 拒绝 `//` 与 `/\` 开放重定向并保留 `#hash`；`classification` 阻止空白数值规则匹配 `0`；`usePresentationEditor` 非 `single` 短路 `legend` 并以字段级对比替代 `JSON.stringify(rules)`；`TOCStyleTab` `showAllRules` 上限 `500` 防假死；`cesiumExtentFrame` / `ExtentPicker` capture 阶段拦截 `Escape` 防关父弹窗、`CesiumExtentPicker` 卸载清理旧 `activeViewer`；`tdtBuildingTopology` 补 `Number.isFinite`。
- **测试与门禁**：`CheckUiConventions` 将 SVG 豁免精确迁至 `cesiumEntitySnapshot.ts`；同步 `Docs/Guide/frontend-structure.md`；补齐后端 `test_baimo_tiles_engine.py`（7 条回归）与前端 `vectorPrimitiveBatch.test.ts` 回归用例。

### V3.7.63 (2026-12-29) — 全站游客功能解禁、全栈 5 阶段性能/加载/渲染/后端深度优化与暂存区四路审查收口

> 审查与发布记录见 [2026-12-29-v3763-staged-review-release.md](../LLM_record/26-12/2026-12-29/2026-12-29-v3763-staged-review-release.md)；游客解禁与 5 阶段专题记录见 [remove-guest-feature-gates](../LLM_record/26-12/2026-12-29/2026-12-29-remove-guest-feature-gates.md) 与同目录 `2026-12-29-perf-ux-phase-1..5-*.md`。

- **全站游客功能解禁（登录仅提升额度）**：游客资料库 `guest_identity_records` 新增 `display_name` / `avatar_index` 迁移与回填，开放 `POST /api/agent/user-config`、`PATCH /api/agent/user/preference`、`POST /api/auth/{preferences,change-avatar,change-display-name}` 与 `X-Guest-Token` 退出；`require_account` 精确限定 6 个纯凭据端点；前端 `useUserPreferencesStore`、`SecurityTab`、`FloatingAccountPanel`、`LocationSearch` 与 `useHomePanelUrlSync` 全面打通游客会话。
- **Phase 1–5 全栈性能与体验优化（28/28 子项）**：
  - Phase 1（首屏瀑布与请求去重）：移除 3s 遮罩硬等与 15s 错误挂起；路由并行预取 + `sessionStorage` Token SWR；`OverviewMap` 折叠/延后并免超采（主图保持 `tileHDRendering=true`）；去重 `auth/me`、`ip-locate` 与并发 GPS；折叠态不挂载 `SidePanel`；`useAppVersionCheck` 改原生 `fetch`。
  - Phase 2（Cesium 渲染与切换）：`hudVisible` 门控与 120ms 节流；开启 `ENABLE_REQUEST_RENDER_MODE = true`（保留 `debugShowFramesPerSecond = true` 生产常开）；隐藏态停表、整秒/整天缓存、DPR 1.5× 封顶、特效/流体按需挂载；并行 `bootCesium()` 与单次落位切换；`cesiumLayers.records` 改 `shallowRef` + `markRaw` 并适配 Cesium 1.146 切图器。
  - Phase 3（包体积与资源瘦身）：4 份 `/home` CSS 从 `App.vue` 迁出（`index-*.css` 66.61→32.26 KB raw）；拆解 `HomeView`/`CesiumContainer`/`RegisterView` 静态闭包（`TurnstileWidget` 改原生 `fetch`）；`d-bg2_1.png` 转 WebP、删 3 张死图、`_headers` 补缓存头；`min-enhanced.js` 改 `./` 相对路径并延后至 `window.load` 空闲注入（保留 `screenRecord`/`sendSpaPv`/`hashMode` 原样）。
  - Phase 4（OL 大数据与交互）：要素序列化与属性表惰性化；110+ 底图按需建层与 `O(1)` 查找；坐标 rAF+80ms 节流与 3D 绘制拖拽 rAF 合并；移除 3 处 `{ deep: true }` 监听；`cesiumEntityCompiler` 分帧编译、KML 单次解析、OL CRS 协作分片与跨引擎直传 GeoJSON。
  - Phase 5（后端低延迟、SQLite 与 Nginx）：`deploy/nginx.conf` 补 `gzip_proxied any;` + GeoJSON/CSV MIME、`upstream backend_api` keepalive 与 SSE 独立缓冲分流；热路径内存缓存 + `ETag`/`304`/CORS `max_age=86400`；0 人在线镜像零空转 fsync、只读依赖 `update_last_seen=False`、`sessions.token_sig` 索引、OAuth 单主键查票；`ip_geo` 4s 预算 + 异步回填、`log_visit` 单 fsync、高德并行反查、Agent `/models` 单飞与 404 修复；重库懒导入、`download_task.py` 迁 stdlib `sqlite3`、轻量 `asyncio` 调度器使冷启动大幅提速；两处 `BaseHTTPMiddleware` 转纯 ASGI（CORS 最外层）并复用 30s 瓦片 host 预检。
- **本次四路审查集中修复**：
  - 后端：`dependencies.py` 移除 `ON CONFLICT DO UPDATE` 对陈旧 `lastrowid` 的依赖（根治跨游客劫持）并补旧表回退与资料回填；`routes_models.py` singleflight 捕获 `CancelledError` 防等待方挂死并仅 leader 写缓存；`online_mirror.py` 保留游客自定义昵称并补 60s 活跃心跳刷新，`admin.py` 直改表联动失效；`db.py` `_SelfHealingConnection.close()` 立即标记并安全退出 `with`；`task_scheduler.py` / `historical_imagery.py` / `app.py` 补异步句柄 `_stopped`/跨循环/跨线程取消、`aclose()` 与每日 03:15 防双触发；`download_task.py` `_dt_to_sql` 固定 26 位、`delete_expired_tasks_sync` 加 `BEGIN IMMEDIATE` 并尊重显式 `updated_at`；`tile_engine.py` `_precheck_url_literal` 全量对齐 URL 安全校验并在允许私网时禁用缓存；`api/crs.py` 修上标数字 `Content-Length` 500、`chunked` 上传 413 穿透拦截，并将重库首次导入移入线程池（含 `georef/router.py`、`tile_engine.py`）；`user.py` 清理限定 `guest_` 前缀并 500 分批；Nginx 辅助代理块补 `Host $host`。
  - 前端：`useCesiumSceneFacade.ts` 与 `useCesiumDataImport.ts` 打通 2D→3D 结构化 GeoJSON 直传并拒绝裸 `ArrayBuffer`；`useMapBasemapInstances.ts`、`useRuntimeMapTokenPool.ts`、`useBasemapStateManagement.ts`、`useBasemapSwipe.ts` 修复原地 `splice` 导致的 Token 缓存永久陈旧；`useUserLayerStyleAndMeasure.ts` 与 `olPresentationBinding.ts` 修复 `features: null` 计算几何清空与字段列表为空；`MapContainer.ts` `layerList` 恢复 `ref` 保障图层面板响应式；修复 `useMapEventHandlers.ts` 网格层属性名、`useStartupTaskScheduler.ts` 首张错误瓦片早退、`useMapBootstrap.ts` 默认底图 Token 竞态、`main.ts` 未登录访问 `/register` 误耗偏好同步标记、`FloatingAccountPanel.ts` 懒挂载双发请求与切号残留、`TurnstileWidget.ts` 超时、`sharedGeolocation.ts` `maximumAge: 0` 与挂起毒化、`useLayerCrsRedeclare.ts` 序号与删层守卫及 `useMapLayerAndRoutePipeline.ts` 懒导入异常提示。
  - Cesium 与引擎切换：`useHomeEngineSwitch.ts` 保留既有 3D 斜视 URL 姿态并修复 `waitForAgentMapViewReady` 监听就绪 ref；`cesiumEntityCompiler.ts` & `cesiumPresentationBridge.ts` 忽略 `undefined` 键/递归比较对象、完成分帧后再持久化 `sourceStyles` 并补销毁守卫与 `clearTimeout`；`useCesiumLayerAdapter.ts` 显隐联动 `syncDynamicRenderLeases` 与 `resetTerrainFit` 渲染请求；`NavigationViewModel.ts` + `useCesiumBootstrap.ts` 降 `percentageChanged=0.005` 并补 `moveEnd`；`useCesiumAtmosphereAndHud.ts` 补全 3 项地面大气渐隐监听；`useCesiumBasemapSwitcher.ts` 消除局部/已就绪底图误熔断并允许重选恢复；补齐罗盘/地形/漫游 `requestRender()`、`useCesiumInteractions` 3D Tileset 非交互层过滤、`useCesiumToolModules` TDZ、`kmlLoader` 容错、`useCesiumBootstrap` 隐藏态静音 toast、`cesiumTimeSystem` 1992 年前 DST 兼容与 `useCesiumCrsRedeclare` 错误捕获。
- **测试与文档**：补齐 `test_phase5_backend_perf.py`、`test_crs_endpoints.py`、`homeEngineSwitch.test.ts`、`extentPickerOverlayLifecycle.test.ts` 与 `phase4PerfOptimizations.test.ts` 回归用例；同步 `README.md` 三处（版本表恒定 3 行）、`Docs/Guide/CHANGELOG.md` 至 `V3.7.63`。

### V3.7.62 (2026-12-29) — Esri Wayback 真实变更探测与视口筛选、首屏底图 Token 自动恢复、游客开放 AI 影像重建/瓦片下载、HF CSP 嵌入修复、SQLite 恢复加固、落地页性能优化及审查收口

> 审查与发布记录见 [2026-12-29-v3762-staged-review-release.md](../LLM_record/26-12/2026-12-29/2026-12-29-v3762-staged-review-release.md)；落地页优化记录见 [2026-12-29-landing-perf-remove-15s-autoplay.md](../LLM_record/26-12/2026-12-29/2026-12-29-landing-perf-remove-15s-autoplay.md)；其余专题日志见 `Docs/LLM_record/26-12/2026-12-28/`。

- **Esri Wayback 历史影像真实变更探测与视口筛选**：新增后端 `wayback_helpers.py`、`wayback_probe.py` 与 `/api/historical-imagery/esri-wayback/{tile-info,changes,viewport-changes}`（tilemap 跳链、128×128 2D 块探测与拍摄元数据查询，严格域名/路径白名单且禁止重定向）；前端扩展 `historicalImagery.ts`、`useWaybackCatalog.ts`、`waybackDateMatch.ts`、`waybackTileStatus.ts` 与 `LayerControlPanel.vue`，支持按当前视口筛选更新期数、展示变更覆盖率与实际拍摄日期。
- **首屏底图 Token 自动恢复与自定义底图面板交互**：`useMapBootstrap.ts` 增加首屏底图 Token 缺失时的有界退避重试与 `online` 恢复监听，`useRuntimeMapTokenPool.ts` 支持动态到达后重建受影响图层；`LayerControlPanel` 新增自定义底图 URL 折叠态与成功加载后收起体验。
- **游客会话开放与 HF Space 嵌入修复**：`backend/domains/tiles/georef/router.py` 与 `download.py` 改为 `require_api_access_or_guest_noconsume` / `require_api_access_or_guest_readonly`（仅接受 DB 校验的有效游客会话，保留按主体限频、暂存隔离与配额预扣退费）；`deploy/nginx.conf` 以 `Content-Security-Policy: frame-ancestors 'self' https://huggingface.co https://*.hf.space` 替代 `X-Frame-Options: SAMEORIGIN`，修复 HF Space iframe 嵌入被拒。
- **SQLite 恢复与 CI 流程调整**：`backend/core/sqlite_recovery/` 新增 `sanitize_recover_sql`，在 `.recover` 导入前注释保留表 `sqlite_sequence` DDL 并保留 `DELETE`/`INSERT` 计数；精简移除 `.github/workflows/bundle-budget-baseline.yml` 与 `pre-check.yml` 包体积门禁步骤，并将 `traffic-counter.yml` 定时调整至 `0 21 * * *`（北京时间凌晨 5 点）。
- **落地页首屏性能优化与移除 15s 自动预览**：移除 `useHeroStatSequencer.ts` / `useGlobalMusicEngine.ts` 的 15s 自动视觉预览逻辑，改为严格用户主动触发；`LandingHeroSection` 移除 `.hero-bg` 9s Ken Burns 整层缩放；`heroRingMeteorRenderer` DPR 封顶 `1.5`、`maxBacking` 下调至 `1024/768/512`，空闲回调放宽至 `400ms`；`LandingCtaSection` 以径向渐变替代 `filter: blur(70px)` 并补离屏动画暂停；`LandingFeaturesSection` 去常驻 `will-change` 并统一懒加载预览图；折叠以下各区块补 `content-visibility: auto`；`LandingNavbar` 滚动毛玻璃减重至 `blur(8px)` 并在触控端回退浅底；`useLandingObservers` 去重 `statDisplay` 帧更新。
- **本次审查修复**：
  - 后端：`wayback_probe.py` 引入按事件循环复用的全局并发信号量（上限 `12`）并透传至采样路径，`_singleflight` 等待方使用 `asyncio.shield` 并挂接异常回收回调；`wayback_helpers.py` 跳过 `select == 0 && data == 0` 空瓦片哨兵防止跳链退化为线性扫描；`api/historical_imagery.py` 在 `tile-info` 中校验 `release in release_map`；`services/historical_imagery.py` 增加 `_catalog_version` 防止冷启动空读覆盖刚同步的目录，并将 `import threading` 移至顶部。
  - 前端：`historicalImagery.ts` 透传 `AbortSignal`，`useWaybackCatalog.ts` 新增 `filterSeq` 与 `AbortController` 防止清除后陈旧响应复活筛选态并前置 `changeFilterLoading`；`waybackTileStatus.ts` 修复非 404 失败探测（`ok: false`）误标「本次更新」；`useLayerControlHandlers.ts` 仅在非 `dropdown` 来源调用 `onCustomLoadSuccess()`，避免展开自定义面板时立刻自动折叠；`useBasemapCatalog.ts` 修复 `multiWorld` 经度直接钳制塌缩为 `invalid_bbox`；`useMapBootstrap.ts` 补 `_tokenRecoveryInFlight` 防止 `online` 并发双倍推进退避；`useMapTileGridOverlay.ts` 空目录不永久缓存；`LayerControlPanel.vue` 视口筛选条补 `engine === 'ol'` 门控及 `.wayback-spin` 的 `prefers-reduced-motion` 降级。
- **测试与文档**：新增/补充 `test_historical_imagery.py`（未知 release 400、`select==0` 哨兵、`singleflight` 取消隔离）、`waybackCatalog.test.ts`（在途筛选中止与陈旧响应丢弃）、`tileGridWayback.test.ts`（`ok:false` 502 不误标）及 `landingStatItems.test.ts`；同步 `README.md` 三处、`Docs/Guide/CHANGELOG.md`、`Docs/Guide/project-structure.md`。

### V3.7.61 (2026-12-28) — HF Space 复用 CI 预构建同源 dist、Cesium 边界球崩溃补丁、三维矢量高度拉伸字段与内部规模预检及审查收口

> 审查与集中修复记录见 [2026-12-28-v3761-staged-review-fixes.md](../LLM_record/26-12/2026-12-28/2026-12-28-v3761-staged-review-fixes.md)。

- **HF Space 复用 GitHub Actions 预构建同源 `dist`**：新增 `deploy/Dockerfile.hf` 与 `deploy/Dockerfile.hf.dockerignore`（白名单仅 `backend/`、`dist/`、`deploy/`、`README.md`），CI 在 `build` job 内用 `VITE_BACKEND_URL=/` 构建第二份 `dist` 并上传 `dist-fullstack` artifact，`sync-to-huggingface` 直接推送预构建产物，HF 侧不再执行前端构建（构建耗时 ~12 分钟 → 秒级）；HF README 以 frontmatter + 仓库 README 正文拼接，保留「当前版本 Vx.y.z」供后端 `_read_app_version()` 读取。
- **Cesium 1.146 边界球崩溃运行时补丁**：新增 `primitiveBoundingSphereFix.ts`，包裹 `Primitive.prototype.update` 并在存在 `undefined` 实例边界球时暂缓原生 `recomputeBoundingSpheres`，改为安全重算（逐行对齐引擎原生东/西半球分桶、`GeometryOffsetAttribute` TOP/ALL 语义与 `projectTo2D`）。
- **三维矢量高度拉伸字段**：新增 `vectorExtrusion.ts`（默认高度键探测、字段排序、`countExtrudablePolygons` 只读探测、批量拉伸/还原）与 `vectorPreflight.ts`（内部要素/顶点规模预检，超过阈值改为说明风险并由用户选择、默认跳过自动拉伸）；导入期自动拉伸 + 右键菜单「拉伸字段」手动切换/关闭，切换后轮廓与填充保持在同一表面。
- **导入体验**：导入进度条由 `<progress>` 改为 `div` 细条（跨浏览器内边距一致），大文件确认卡片支持矢量规模明细与自定义风险文案。
- **移动端/横屏适配**：修复手机横屏下行政区划面板塌陷成 40px 细条（`position: fixed` 视口定位 + 内部滚动）、`PortrayalShowcasePanel` 窄屏不可见、`TOCStyleTab` 拉伸字段下拉点击选项误关菜单。
- **本次审查修复**：拉伸字段无有效值时先只读探测，失败不再先改场景再报错；批量拉伸期间挂起派生轮廓同步（`polygon.definitionChanged` 不受 `suspendEvents` 抑制），恢复后统一 `presentation.sync()` 重建一次；无导入上下文时预检不再静默放行（`unconfirmed` 降级为不自动拉伸并告警）；默认高度键改为全量扫描（其余字段采样上限 2000），修复稀疏高度字段漏检；`build` job 的 fullstack 步骤加 `grep -q` 守卫与 `continue-on-error`，恢复「HF 侧失败不阻塞 Pages」隔离；边界球补丁在未就绪分支一律保留脏标记、无有效球时不再 forceUpdate 刷新陈旧边界体，并打印一次性拦截日志；`.themed-select-menu` 的 pointerdown 豁免收窄为「触发器位于 `.toc-context-menu` 内」的共享纯函数；`AdministrativeDivisionPanel` 的 `max-height: 560px` 断点补 `and (pointer: coarse)`；`cesiumLayerSync` 回落已消失的拉伸字段；`setExtrusionField` 补 `isViewerAlive` 守卫。
- **测试与文档**：新增/扩展 `vectorPreflight.test.ts`、`primitiveBoundingSphereFix.test.ts`、`buildingImportOpaque.test.ts`、`groundPlacementStyleReplay.test.ts`；同步 `README.md` 三处、`Docs/Guide/CHANGELOG.md`、`Docs/Guide/project-structure.md`、`Docs/Guide/frontend-structure.md`。

### V3.7.60 (2026-12-27) — 全站常驻琴音播放器与多曲目/多音色升级、包体积门禁 CI 基线与 Node 24 工具链锁步

> 合并审查与发布记录见 [2026-12-27-v3760-staged-review-release.md](../LLM_record/26-12/2026-12-27/2026-12-27-v3760-staged-review-release.md)；包体积门禁与 Node 24 升级见 [2026-12-27-bundle-budget-ci-baseline.md](../LLM_record/26-12/2026-12-27/2026-12-27-bundle-budget-ci-baseline.md)、[2026-12-27-node24-upgrade-and-worktree-merge.md](../LLM_record/26-12/2026-12-27/2026-12-27-node24-upgrade-and-worktree-merge.md)；音乐域其余设计/修复日志见 `Docs/LLM_record/26-12/2026-12-27/`。

- **全站常驻琴音播放器与音乐领域重构**：音乐相关文件统一收拢至 `frontend/src/domains/common/music/`（`components/`、`composables/`、`services/synth/`、`data/scores/`），新增三首钢琴曲目（默认《Are You Lost》20 小节节选、《Merry Christmas Mr. Lawrence》5 页 104 小节、《我好想你》完整版）与 7 档统一音色（默认/清透钢琴/晶莹钢琴/温润钢琴/八音盒/风琴/吉他）；全站播放器跨路由/跨标签保持播放，桌面端停靠 TopBar、窄屏/地图页自动悬浮避让，支持 Landing/Register → TopBar 彗星轨迹滑翔与 `GlobalLoading` 退场后延后起飞；补全 iOS `audioSession.type = 'playback'` 与静音 WAV 锚点外放兜底、触控点击暂停自动演奏、Message 吐司避让 TopBar 内嵌播放器，首屏完整演奏/runtime/synth/Dock 严格按需分包并在 hover/focus 意图预热。
- **本次审查修复**：关闭全站播放器后 15s 纯视觉预览从第 0 步重新开始并重挂 `visibilitychange`/外部点击监听；runtime/synth 动态导入失败时回收幽灵播放态（`hasActivatedAudio`/Dock/iOS 会话/launchOrigin）；风琴循环缓冲按缓冲长度整数周期量化消除 2.4s 循环点爆音；节拍调度器 timer 与 hardware lookahead 互斥避免挂起恢复叠音；Dock 异步轨迹与到达脉冲增加卸载守卫；`musicPreload` 任一预热失败允许重试；`CheckBundleBudget.py --update` 拒绝静默移除已登记硬指标并补回归用例。
- **包体积门禁本地/CI 基线根治**：定位 PR #115 门禁失败根因为本地陈旧 `node_modules`（vite 8.3.5 / rolldown 1.2.15）与 lockfile（vite 8.4.4 / rolldown 1.5.1）分包策略不同；硬指标改为分包归属无关的入口/路由静态闭包 gzip（`entry_closure` / `landing_view_closure` / `home_view_closure` / `cesium_container_closure`），`entry_js` 单分片降级为告警指标并引入 ±0.5 kB 跨平台容差；`--update` 仅允许 `CI=true`，新增 `.github/workflows/bundle-budget-baseline.yml` 作为基线唯一更新入口；基线重定：`entry_closure_gzip_kb` 83.96、`home_view_closure_gzip_kb` 577.31、`landing_view_closure_gzip_kb` 113.18、`cesium_container_closure_gzip_kb` 833.84、`entry_js_gzip_kb` 83.33（告警）。
- **Node 24 工具链锁步**：`frontend/.nvmrc` 锁定 `24`，`frontend/package.json` 新增 `engines.node`（`>=24 <25`）与 `packageManager`（`npm@11.18.0`），新增 `frontend/.npmrc`（`engine-strict=true`）；`pre-check.yml`、`deploy.yml`、`bundle-budget-baseline.yml` 统一 `node-version-file: frontend/.nvmrc` 与 `npm ci`（移除 `npm ci || npm install` 静默回退）；`vite.config.ts` 构建/启动前校验已安装 vite/rolldown/terser 与 lockfile 一致、Node 主版本满足 engines，不一致直接报错提示 `npm ci`；`rollupOptions` 更名 `rolldownOptions` 并保留 rolldown 默认自动分包。
- **51.la 监控 CORS 修复**：`frontend/public/min-enhanced.js` 动态加载 `sdk.51.la/perf/js-sdk-perf.min.js` 时不再强制 `crossOrigin="anonymous"`，避免 CDN 边缘缺 ACAO 头被 CORS 拦截；补回归断言。
- **测试与文档**：`Scripts/tests/test_maintenance_gates.py` 新增本地 `--update` 拒绝、CI 收紧、真实增长拦截、告警指标不阻断、硬指标缺失基线/更新拒绝移除等回归；`frontend/tests/ui/landingStatItems.test.ts` 覆盖三曲/音色/全站 Dock/预览恢复；同步 `README.md` 三处、`AGENTS.md`、`dev-conventions.md`、`project-structure.md`、`frontend-structure.md`、`frontend/README.md`、`Docs/Architecture/cicd-pipeline.md`、`Docs/Architecture/system-architecture.md`。

### V3.7.59 (2026-12-27) — 2D/3D 路线与范围取景框升级、Cesium 渲染/TOC 闭环修复、落地页首屏 15s 预览与按需分包 GPU/移动端适配及全面审查修复

> 合并审查与发布记录见 [2026-12-27-v3759-staged-review-release.md](../LLM_record/26-12/2026-12-27/2026-12-27-v3759-staged-review-release.md)；首屏 15s 预览与 GPU 优化见 [2026-12-27-landing-hero-15s-preview-ondemand-gpu.md](../LLM_record/26-12/2026-12-27/2026-12-27-landing-hero-15s-preview-ondemand-gpu.md)；其余 20 份功能与修复设计日志见 `Docs/LLM_record/26-12/2026-12-26/` 与 `Docs/LLM_record/26-12/2026-12-27/`。

- **2D / 3D 路线规划体验增强与修复**：
  - 新增驾车/骑行/步行 3 枚流线胶囊双人字方向箭头 SVG（`route-arrow-{drive,ride,walk}.svg`），双端统一采样密度、朝向角与纯步行方案箭头展示，调优起终点符号尺寸比例。
  - 修复 Cesium 路线逐步演示 `Cartesian3.fromDegrees` 参数位错位崩溃；打通 Cesium 路线结果图层 TOC 注册、显隐、透明度、定位、属性表、导出/导入 2D 与清除（含组头清空）全链路；`registerCesiumTreePort.ts` 兼容 HMR/重置后重注册。
- **2D / 3D 范围框选与取景框升级**：
  - 新增共享色板助手 `extentFrameStyle.ts` 与 `cesiumExtentFrame.ts`，升级高对比测绘取景框（双层边框、四角 L 角标、尺寸标牌），大范围 3D 取景框改用 `ArcType.RHUMB` 与边框对齐。
  - `ExtentPicker` 自动桥接 Cesium 3D 视图；统一 EPSG:3857 投影空间画幅比例锁定；支持叠加层点击穿透、完成自动隐藏、显隐开关与面板保活生命周期。
- **Cesium 场景渲染与交互修复**：
  - 修复贴地标注被地球/地形深度测试裁切；修复 `CesiumAdvancedEffects` setup 保留前缀警告并强化 `CheckVueParadigm.py`（覆盖 `private`/`protected` 前缀属性）；修复侧边栏逆地理标注 TOC 默认开启；`useCesiumEffectsChart` 修复销毁后 `echartsModule` 为空隐患；含操作按钮的 `Message` 支持点击正文收起。
- **落地页首屏交互、15s 预览、按需分包与 GPU / 移动端优化**：
  - 首屏升级为 6 枚核心亮点卡片（新增 Cloudflare，双语 `landing.techDesc` 同步「八项 / Eight」）、三环指南针流星 `<canvas>`（`useHeroRingMeteors` + `heroRingMeteorRenderer`）及双曲完整曲调编排（`heroMelodyScores` + `heroStatSequencerRuntime` + `heroStatSynth` + 键盘 `1–6` 演奏模式）。
  - 首屏默认静音且仅运行内联紧凑 15s 单次视觉主题预览（演完即静息、离屏暂停），完整演奏运行时、合成器与 `HeroPlayProgress.vue` 严格用户触发按需分包；移除 `background-position` 动画、`filter: blur(...)`、`filter: brightness(...)`、动态 `will-change` 与每拍 `.stat-pulse` DOM 销毁重建，改用纯合成器 `transform`/`opacity` 与常驻交替关键帧。
- **代码审查集中修复与移动端/iOS Safari 加固**：
  - Common/OL/Shell：修复 `extentTocSources.test.ts` 正则误判；打通 `SidePanel → TOCPanel → MapDownloader` `active` 透传消除折叠保活泄漏；`BuildingFetchPanel` 合规弹窗迁移至 `UiDialog`（补焦点陷阱/Esc/滚动锁/触屏 ≥40px）并恢复隐藏态虚线样式；`CesiumExtentPicker` 缓存 `activeViewer`、守卫 `isDestroyed()`、改用拖拽 `CallbackProperty` 与 `requestRender()`、修复 `startPick` 状态失步与懒重建；`cesiumExtentFrame` 标牌贴地与等地面长度角标；`ExtentPicker` 缓存帧样式与统一隐藏原生拖拽框；`georefAspectRatio` 对齐 `±85°` Y 边界；`Message` 防御性点击守卫与 `padding-top`；`routePlanFeatures` 去二次投影并校验 `Number.isFinite`；收窄 `extentPickerRef` 类型。
  - Cesium：`cesiumPresentationBridge` 销毁守卫；`cesiumTemplateShowcase` `disableDepthTestDistance` 改 `100_000` 并补 `EllipsoidalOccluder` 地平线背面剔除；`CesiumAdvancedEffects` 复位 `lastAtmoHeight`、守卫 `requestSceneRender`/stage 销毁与关闭借用 `ambientOcclusion`；`cesiumEntityCompiler` 补纯标注 KML `CLAMP_TO_GROUND`；`useCesiumLayerAdapter` + `cesiumLayers` 统一 `labelVisible` 投影、精确匹配 query matcher、动态读取改名并停止 import watch；`useCesiumInteractions` 传 `time` + `try/catch` + 覆盖层直返 `null`；`useCesiumRouteRendering` 隐藏态屏蔽悬停预览、`reset()` 移除实体与统一 `String(id)`；`useCesiumEffectsChart` viewer 销毁后停止采样。
  - Landing/GPU/移动端：修复硬件时钟负 `leadMs` 回绕 ~100%、`buildLawrenceFullScore` 力度/延音丢失、iOS `interrupted`/`closed` 音频恢复、总输出 `muteHeroSynth`/`cutHeroSynthTail` 与复音上限；三层流星 `<canvas>` 移出 `.hero-bg__ring` 改为平级单层旋转并去 `border-radius: 50%`、卸载释放 backing store；在 `@media (hover: none), (pointer: coarse)` 与 `≤768px` 关闭 `.hero-bg__grid::before`（避开 iPad/横屏 iOS `-webkit-mask + transform`）与 `.hero-bg__blob` 动画；`HeroPlayProgress` 补 `@lostpointercapture`、`focus()`、`≤480px` 独占整行滑块、thumb 防裁切、对比度与降级动效；`useHeroStatSequencer` 修复弱网取消/失败回滚竞态；`LandingHeroSection` 补 `is-pulsing--alt` 连点脉冲、`aria-busy` 加载态、`aria-live` 作用域收窄、`--shadow-rgb` 令牌、`prefers-reduced-motion` 与 `onStatPointerMove` RAF 节流；`LandingFeaturesSection` 触屏常显直达入口与 `scale` 代替 `font-size` 过渡；`LandingTechSection` 窄屏换行与 `scale` 过渡；`useLandingObservers` 改 `Set` 管理 RAF、绑对 `disconnectReveal` 与安全更新文本节点；`LandingView` Esc 关菜单补 `preventDefault()`。
  - 基线同步：收紧 `Scripts/ui-conventions-baseline.json`（`hardcoded_hex` `172 → 169`）；同步 `Scripts/bundle-budget-baseline.json`（gzip level=9 / 入口闭包 13 chunks：`cesium_container_gzip_kb` `188.21→188.57 kB`、`entry_closure_gzip_kb` `86.02→86.65 kB`、`entry_js_gzip_kb` `23.87→23.89 kB`、`home_view_gzip_kb` `208.61→208.73 kB`、`landing_view_gzip_kb` `14.20→19.79 kB`；`HeroPlayProgress`/`heroStatSequencerRuntime`/`heroStatSynth`/`heroRingMeteorRenderer` 均已拆为独立按需异步分片）。

### V3.7.58 (2026-12-26) — 双源全功能路线规划、统一符号实时叠加层、零直线兜底、2D/3D 彩色 SVG 交通工具平滑逐步演示动画与文档/落地页同步

> 设计、审查与整合记录见 [2026-12-26-v3758-cesium-smooth-tour-review-release.md](../LLM_record/26-12/2026-12-26/2026-12-26-v3758-cesium-smooth-tour-review-release.md)、[2026-12-26-cesium-endpoints-and-svg-tour-icons.md](../LLM_record/26-12/2026-12-26/2026-12-26-cesium-endpoints-and-svg-tour-icons.md)、[2026-12-26-route-step-tour-animation.md](../LLM_record/26-12/2026-12-26/2026-12-26-route-step-tour-animation.md)、[2026-12-26-route-no-straight-line-fallback.md](../LLM_record/26-12/2026-12-26/2026-12-26-route-no-straight-line-fallback.md)、[2026-12-26-route-waypoints-avoid-overlay-fix.md](../LLM_record/26-12/2026-12-26/2026-12-26-route-waypoints-avoid-overlay-fix.md)、[2026-12-26-route-planner-full-api-capabilities.md](../LLM_record/26-12/2026-12-26/2026-12-26-route-planner-full-api-capabilities.md)、[2026-12-26-route-planner-dual-provider-capability.md](../LLM_record/26-12/2026-12-26/2026-12-26-route-planner-dual-provider-capability.md)、[2026-12-26-route-planner-prefix-v4-tianditu-empty.md](../LLM_record/26-12/2026-12-26/2026-12-26-route-planner-prefix-v4-tianditu-empty.md) 与 [2026-12-26-route-planner-404-and-tdt-coverage-fix.md](../LLM_record/26-12/2026-12-26/2026-12-26-route-planner-404-and-tdt-coverage-fix.md)。架构说明同步更新 [route-planning.md](../Architecture/route-planning.md)。

- **双源全功能 API 与代理路由修复**：
  - `backend/api/amap_direction.py` 改为由 `backend/app.py` 与 `external_proxy.router` 并列挂载，修复曾因双 `/api/proxy` 前缀导致的 404；前端 `amapDirection.ts` 支持单/双前缀自动回退（会话缓存）并兼容旧后端策略映射；新增 `_normalize_amap_v4_payload` 归一化高德骑行 v4 响应信封。
  - 全面开放高德驾车 11 种多方案偏好（`strategy` 10~20）、车型（`cartype`）、轮渡（`ferry`）、途经点（`waypoints`，≤16）、避让区域（`avoidpolygons`，≤32 区 / 3~16 顶点 / 单区 ≤81 km² 预检）、限行号牌（`province`/`number`）与 `roadaggregation`，以及公交偏好（0/1/2/3/5）、夜班车（`nightflag`）与出发时刻（`date`/`time`）；天地图同步支持驾车 `mid` 途经点、空 XML 结果守卫 `pickTiandituDriveLine` 与公交 `linetype` 位掩码（1/2/4/8/15）。
  - 新增 `RouteWaypointEditor.{vue,ts}` 与 `planCardLabels.ts`（重复候选方案智能消歧，结合独有主干道与最优指标标签消除全显示「速度最快」）。
- **严格零直线兜底与统一消息提醒**：
  - 移除 `routePlan.ts`、`amapDirection.ts`、`tiandituDirection.ts` 全部 5 处起终点/站间直线兜底逻辑；上游缺失真实几何时显式丢弃或报错，并在 `RoutePlannerPanel.ts` 经全局 `useMessage().warning()` 提醒用户。
- **2D / 3D 统一符号实时输入叠加层**：
  - `RouteOverlaysState` 镜像扩展 `start` / `end`，`routeDocument.ts` 新增 `route-avoid-polygon`（红斜线 `hatch` + 虚线描边 + 胶囊标注）、`route-avoid-draft` 与 `route-avoid-draft-vertex` 规则（纯 `rgb`/`rgba`）。
  - Cesium `useCesiumRouteRendering.ts` + `cesiumRoutePlan.ts`（`buildCesiumOverlayEntitySpecs`）全面接入 `applyCesiumEntityPresentation` / `disposeCesiumEntityPresentation`；OL `useRouteInputOverlay.ts` 同步渲染起终点胶囊并清空 `busPickSource` 防重复圆点；`RoutePlannerPanel.ts` 在逆地理完成后校验点位未变更再二次 `syncOverlays()` 刷新地址。
- **2D / 3D 彩色 SVG 交通工具平滑逐步演示动画**：
  - 新增 `useRouteStepTour.ts` 逐步演示状态机（播放/暂停/继续/重新演示/上下步/停止/倍速 `0.75×`~`2×`、自适应飞行与停留时长、自动滚动跟随）及 `frontend/src/assets/icons/route-tour-{drive,bus,ride,walk}.svg` + `routeTourIcons.ts` 图标注册表（步行徽章保持正向不旋转）。
  - 2D OL `useRouteStepInteraction.ts` 按 2° 量化缓存 SVG `Icon` 样式并以 `easeInOutSine` + `requestAnimationFrame` 驱动位置与航向角；3D Cesium `useCesiumRouteRendering.ts` 修复图标卡在中点不动的缺陷，改为基于原生动态 `CallbackPositionProperty` / `CallbackProperty` + `acquireContinuous` + `scene.postRender` + `easeInOutSine`（缺失 `stepCoords` 时由 `positions` 反算）实现帧同步平滑移动、转向与暂停冻结，且编译 SVG 时不传 `fillColor` 避免单色染色。
- **代码审查修复、文档/落地页更新与包体积基线**：
  - 补齐 `createStyleDocument` 传入 `symbolOverrides` 时的 `schemaVersion: 1`（`useCesiumRouteRendering.ts`、`useRouteStepInteraction.ts`、`useRouteInputOverlay.ts`），修复 `RoutePlannerPanel.enablePick()` 互斥取消误报与避让绘制冲突，修复 `RouteWaypointEditor.addViaMapPick()` 卸载后异步回填竞态；`useCesiumRouteRendering.ts` 抽出纯描述构建逻辑至 `cesiumRoutePlan.ts`，保持 `<700` 行。
  - 更新 `README.md`、`Docs/README_EN.md`、`LandingView`（`landingConfig.ts` + 双语 `core` 文案）与 `Docs/Architecture/route-planning.md`，突出双源全功能 API 与 2D/3D 动画演示亮点；同步更新 `Scripts/bundle-budget-baseline.json`（gzip level=9 / 入口闭包 13 chunks）：`cesium_container_gzip_kb` `186.20→188.09 kB`（`+1.89`）、`entry_closure_gzip_kb` `85.36→86.02 kB`（`+0.66`）、`entry_js_gzip_kb` `23.81→23.87 kB`（`+0.06`）、`home_view_gzip_kb` `203.81→208.62 kB`（`+4.81`）、`landing_view_gzip_kb` `14.20 kB`（`+0.00`）。

### V3.7.57 (2026-12-26) — 导出上游错误结构化分类、矢量化无缝全图分区、z19 前期拦截、全局遮罩统一取消、OL 选中要素置顶与落地页直达面板

> 审查与整合记录见 [2026-12-26-v3757-review-integration.md](../LLM_record/26-12/2026-12-26/2026-12-26-v3757-review-integration.md)；各功能设计与验证记录见同目录 [georef-upstream-error-classification](../LLM_record/26-12/2026-12-26/2026-12-26-georef-upstream-error-classification.md)、[georef-vectorize-seamless](../LLM_record/26-12/2026-12-26/2026-12-26-georef-vectorize-seamless.md)、[georef-z19-early-intercept](../LLM_record/26-12/2026-12-26/2026-12-26-georef-z19-early-intercept.md)、[global-loading-unified-cancel](../LLM_record/26-12/2026-12-26/2026-12-26-global-loading-unified-cancel.md) 与 [ol-selected-feature-zindex](../LLM_record/26-12/2026-12-26/2026-12-26-ol-selected-feature-zindex.md)。

- **导出上游错误结构化分类与单条精准提示**：
  - 新增 `backend/domains/tiles/georef/upstream_errors.py`（`GeorefTileUpstreamError` / `HARD_BLOCK_STATUS_CODES` / `is_tianditu_template` / `classify_upstream_failure` / `sample_probe_coords`）；`georef_engine._probe_zoom_valid()` 经可选 `stats` 回传 `TileFetchStats`，`_resolve_valid_zoom()` 遇 401/403/418/429 或整层网络失败立即短路（不再盲目回退 5 层），`export_png()` 将 `TileDownloadUpstreamError` 统一转换为结构化异常。
  - `router.py` `/api/georef/export` 按 `code` 映射 HTTP：`GEOREF_UPSTREAM_UNREACHABLE→504`、`GEOREF_UPSTREAM_BLOCKED(429)→429`、`GEOREF_NO_IMAGERY→422`、其余 `→502`，`detail` 返回 `{code, message, retryable, upstream_status?}`。
  - 前端 `apiGeorefExport` 改 `silent: true`，`useGeorefExport` 新增 `resolveGeorefExportErrorMessage()` 按 `detailCode` 映射中英文文案，消除拦截器与业务层双弹 toast。
- **矢量化无缝全图分区（消除相邻类别白缝）**：
  - 新增 `backend/domains/tiles/georef/vectorize_seamless.py`：`sieve_seamless_label_map()` 在像素空间用 4 邻域 sieve 让碎斑并入邻接主类；`extract_seamless_geometries()` 将整数格点环拆解为唯一规范化无向弧（含无节点闭环岛洞），每条弧仅平滑/抽稀一次且两侧反向复用同一坐标序列，任一多边形重组失效则同步回退原始格点弧。`VectorizeConfig.seamless` 仅在 `rgb_direct` / `color_classes` 且 ≥2 类且无背景色时生效，强制 `keep_holes=True` 且不再按 `min_area_m2` 挖洞。
  - 前端 `GeorefVectorizeConfig.seamless` 透传，`landCoverClassify` 预设自动开启（同时置 `smoothContour=true`），单类提取预设保持关闭；`GeorefVectorizeWorkbench` 高级设置新增「无缝全图分区」开关与中英文说明。
- **导出 z19 前期拦截与 Google 影像一键切换**：
  - `useGeorefExport` 新增 `GEOREF_DEFAULT_IMAGERY_MAX_ZOOM=18`、`isGoogleImageryPreset()`、`getGeorefPresetSupportedZoom()` 与 `isZoomUnsupported` / `zoomUnsupportedMessage`；`canExport` 与 `exportPng()` 入口双重拦截，不再请求 `/api/georef/export`。
  - `GeorefStudio` 新增 `recommendedGooglePreset` / `switchToGoogleBasemap`；预估区 `z{z}` 徽章 `is-warn` 高亮并展示 `.gs-zoom-guard` 拦截卡片（触屏 ≥40px）。
- **全局加载/下载遮罩统一取消按钮**：
  - `GlobalLoading.vue` 移除进度行内弱对比 `.import-cancel`，在 `.hud-text-container` 底部新增统一 `.loading-cancel-bar` / `.loading-cancel-btn`（主题令牌、`focus-visible`、触屏 ≥40px）；`GlobalLoading.ts` 新增 `canCancelGenericLoading` 并让 `Escape` 同时支持取消可取消的通用遮罩。
  - `yieldUi.withImportMask()` 内置 `AbortController`：`run(signal)` 签名（零参回调完全兼容）、可选 `signal` / `cancelable` / `onCancel`，`nextPaint()` 期间取消直接抛 `AbortError`；`georefTransfer.isGeorefAbortError()` 供各 composable 静默吞掉用户取消；`api/georef.ts` 6 个请求函数补 `signal`，`RoutePlannerPanel.beginRouteRequest` 补 `cancelable: true, onCancel`。
- **OpenLayers 点击高亮要素置顶**：
  - `useManagedLayerStyle.buildGeometryStyle()` 对 `state !== 'normal'` 的整组 Style 统一 `setZIndex(9000 + index)`（hover）/ `10000 + index`（selected），覆盖 `arrow` / `preserve` / `merge` / `standard` 四分支并保持内部叠序，取消选中后随 feature revision 失效自动恢复。
- **落地页直达面板、文档外链与部署清单**：
  - `landingConfig.ts` 为 13 张特色卡片新增 `tryQuery`（OL 用 `z` 层级、Cesium 用相机高度），`LandingView.ts` / `LandingFeaturesSection.vue` 渲染站内「直达面板体验」胶囊按钮并与 GitHub 案例外链并存；`README.md` 与 `Docs/README_EN.md` 同步线上直达链接。
  - `.github/workflows/deploy.yml` 两个 HF 推送 job 补 `git lfs track "*.zip"`（案例演示压缩包），同步 `Scripts/bundle-budget-baseline.json`。
- **审查修复**：
  - 修复本次 `_probe_zoom_valid(stats=…)` 改动遗漏的两处测试契约（`tests/test_georef_pillow_hardening.py`、`tests/test_fullstack_audit_20261224.py` 的 `fake_fetch` 补 `stats=None`），后端 `uv run pytest -q` 恢复全绿。
  - 订正 `2026-12-26-ol-selected-feature-zindex.md`「涉及文件」中并不存在的 `frontend/tests/ol/managedFeatureHighlightZIndex.test.ts`。

### V3.7.56 (2026-12-26) — AI 影像重建第 4 步暂存 GeoTIFF 复用修复、耕地地块提取应用案例 Demo 与多端直达链接接入

> 修复与文档记录见 [2026-12-26-georef-step4-staged-reuse-fix.md](../LLM_record/26-12/2026-12-26/2026-12-26-georef-step4-staged-reuse-fix.md) 与 [2026-12-26-georef-cropland-demo-doc-and-links.md](../LLM_record/26-12/2026-12-26/2026-12-26-georef-cropland-demo-doc-and-links.md)。

- **AI 影像重建第 4 步暂存 GeoTIFF 自动衔接与显式复用入口**：
  - `GeorefStudio.{ts,vue}` 新增 `availableStep3StagedRaster`、`reuseStep3StagedRaster`、`onDismissStagedRaster` 与 `syncStep3StagedIntoStep4()`：通过「下一步」、顶部「4 矢量化」tab 或键盘切换进入第 4 步自动衔接并预检（`continueToVectorize()` 去重不重复触发 `inspect`）；第 3 步重算生成新 `rasterId` 时自动升级；尊重用户点击「改用本地文件」的退出记忆且不覆盖已选本地文件。
  - `GeorefVectorizeWorkbench.{ts,vue}` 新增 `availableStagedRaster` prop 与 `use-staged` / `clear-staged` emits，未绑定时在「影像输入与预检」卡片顶部展示显式「复用第 3 步 GeoTIFF」主按钮卡片（适配 `@media (pointer: coarse)` ≥40px 触屏热区）；对称补齐中英文 `georef.stagedAvailableTitle`、`georef.stagedReuseBtn`。
  - `frontend/tests/georef/georefStudioPanel.test.ts` 新增自动衔接、去重预检、退出记忆、本地文件保护、新 `rasterId` 自动升级与复用按钮渲染回归测试。
- **耕地地块提取应用案例 Demo 与 5 份样例数据**：
  - 新增 `Docs/Guide/georef-ai-cropland-demo.md`，引用 `frontend/public/demo/` 全部 5 份实测数据（`01_Tianditu_Z18_1024.zip`、`02_Gemini_Super_Resolution.jpeg`、`03_Gemini_Parcel_Extraction.jpeg`、`04_Vectorization.geojson`、`demo.png`），记录真实坐标参数、217 个闭合耕地地块 / `38,389.00 m²` 统计结果、`parcel_001` 属性示例及快速复现步骤。
  - 接入腾讯会议录制教程视频（`https://meeting.tencent.com/crm/NQ8R4yyp1a`）与线上直达面板链接（`https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.xG`，按分享规范剔除 `ut`/`loc`/旧 `v=`），同步更新 `README.md`、`Docs/README_EN.md`、`Docs/Guide/project-structure.md` 与 `Docs/Architecture/ai-image-georeference-reconstruction.md`。
- **LandingView 特色卡片 GitHub 案例文档外链与包体积基线**：
  - `frontend/src/app/data/landingConfig.ts`、`LandingView.ts`、`LandingFeaturesSection.vue` 与 `locales/core/{zh-CN,en-US}.ts` 为 `feature12`（「AI 影像地理重建」）新增指向 GitHub 案例文档的双语胶囊外链按钮，复用 `GITHUB_PAGE_URL`、`BrandIcon` 与 `ExternalLink`。
  - 新增 `frontend/tests/ui/landingFeatureDemoLink.test.ts`（配置、双语键、文档与 5 份样例文件存在性及外链渲染回归）。
  - 同步更新 `Scripts/bundle-budget-baseline.json`：`landing_view_gzip_kb` `13.78→13.92 kB`（`+0.14`）、`entry_closure_gzip_kb` `85.27→85.32 kB`（`+0.05`）、`entry_js_gzip_kb` `23.79 kB`（`+0.00`）、`home_view_gzip_kb` `203.79 kB`（`+0.00`）、`cesium_container_gzip_kb` `186.20→186.19 kB`（`-0.01`）。

### V3.7.55 (2026-12-26) — 统一路线规划面板（驾车/公交/步行/骑行）、高德路径规划代理、手动触发与数据源可选（默认高德）及路线结果图层纳入统一符号系统

> 设计、反馈修正与本地合并记录见 [2026-12-26-unified-route-planner.md](../LLM_record/26-12/2026-12-26/2026-12-26-unified-route-planner.md) 与 [2026-12-26-v3754-v3755-worktree-merge.md](../LLM_record/26-12/2026-12-26/2026-12-26-v3754-v3755-worktree-merge.md)。架构说明同步更新 [route-planning.md](../Architecture/route-planning.md)。

- **面板合并与手动点击规划**：
  - 原「驾车规划」「公交规划」两个 `RoutePlannerPanel` 实例合并为统一「路线规划」面板（`SidePanel.vue` 页签 `route`），面板内四段交通方式：驾车 / 公交 / 步行 / 骑行；Layout 为头栏（数据源徽标）→ 交通方式 → 数据源选择 → 起终点卡片 + 交换钮 → 偏好分段 + 开始规划 → 降级/错误提示 → 候选方案 → 摘要指标 + 路况图例 → 按腿分组步骤列表（点击定位、悬停预览）。
  - TopBar 两个菜单项合并为「路线规划」（`open-route`）；URL 面板位新增 `side.route`（bit 8），`side.bus` / `side.drive` 标记废弃但解码仍兼容还原。
  - **手动触发**：切换交通方式、改偏好、交换起终点、地图点选、搜索选点、切换数据源均不发起路线规划请求；参数变更取消在途请求（单条序号 + `AbortController` + 20s 超时），保留上次结果并提示「条件已变更，点击「开始规划」更新路线」，仅点击「开始规划」（或失败后换源重试按钮）发起规划。
- **高德路径规划代理与可选数据源（默认高德）**：
  - 新增 `backend/api/amap_direction.py`（由 `external_proxy.py` include 到同一 router）：`/api/proxy/amap/direction/{driving,transit,walking,riding}`，均走 `require_api_access_or_guest` 并复用统一高德 key 池与错误映射；坐标范围校验 400（规范 6 位小数），驾车固定 `extensions=all` 获取路段 `tmcs` 路况，公交缺省 `city` 时逆地理编码补齐（跨城带 `cityd`，失败 502），骑行走 v4 `/direction/bicycling`。
  - 前端面板新增 `高德` / `天地图` 分段选择（默认 `amap`）；`RoutePlanRequest.provider` 显式指定时严格单源不静默跨源降级，内联报错并提供「改用天地图 / 高德重试」按钮；`provider` 未传时保留「高德优先 → 天地图降级」兼容逻辑。
  - 高德代理返回 404 时给出明确中文提示（后端未加载新端点），不再仅显示英文 `Not Found`。
  - 新增 `backend/tests/test_amap_direction_proxy.py`，并在 `test_quota_status_and_boundaries.py` 登记 4 条计费端点。
- **统一模型与统一符号系统（支持 TOC 编辑与切换）**：
  - 新增引擎无关 `model/routePlan.ts`、`utils/routePlanFeatures.ts` 与 Cesium 域 `cesiumRoutePlan.ts`，删除 `utils/transitRouteBuilder.ts` 与私有样式模块 `useRouteStepStyles.ts`；文案由面板按当前语言注入模型。
  - 新增 `domains/common/portrayal/routeDocument.ts`：在预设 `default` 上用 `StyleDocument` 覆写 `renderer.rules`（17 条带中文标题互斥规则）、`label.field = 'labelText'` 与箭头 `featureOverrides.rotation`（`sourcePolicy: 'replace'`、`symbolOverrides: {}`），刻意不写 `label.placement: 'line'` 以兼容三维能力校验。
  - OL 路线图层改走 `addManagedLayerRecord` 常规矢量分支（共享 `labelLayer` + `applyManagedLayerStyle` + `bindOlPresentation`），归入 TOC「路线」分组并开放 `actions.style` 与右键「样式设置」；Cesium 业务实体（`polyline`/`point` + `PropertyBag`）经 `cesiumLayersStore.setPresentation` 交 `cesiumPresentationBridge` + `applyCesiumEntityPresentation` 统一编译，桥接 `resolveContext` 补查路线业务实体。
  - 重绘新方案经 `mergeRouteStyleDocumentForPlan` 保留用户在 TOC 已提交的样式与标注定制，仅替换 `route-arrow-` 前缀角度覆盖。
- **箭头方向、步骤高亮与天地图健壮性修正**：
  - 方向箭头改用 `SymbolSpec.pointShape = 'triangle'` + `featureOverrides.rotation`（按投影折线局部切线角 `atan2(dx, dy)` 计算，0° 朝北、顺时针为正），OL 与 Cesium 同约定严格从起点指向终点，杜绝字符箭头翻转。
  - 步骤选中/悬停高亮移出业务图层，改走不进 TOC 的临时高亮层（OL）与临时高亮实体（Cesium），颜色取自统一 `StyleDocument` 的 `selected` 状态，消除默认误高亮第 2 步并在起点旁压橙色序号「2」的缺陷。
  - 天地图折线增加 `lat,lng` 顺序颠倒保护与 `orientRouteCoords` / `snapRouteEndpoints` 方向定向、公交 `linetype` 显式映射。
- **回归测试与包体积基线**：
  - 新增 `frontend/tests/routing/routeUnifiedStyle.test.ts` 与 `routePlanModelAndService.test.ts`，更新 `renderingRegressions.test.ts`；同步 `Docs/Architecture/route-planning.md`、`Docs/Guide/frontend-structure.md`、`Docs/Guide/backend-structure.md`。
  - 合并后前端包体积基线同步更新（`Scripts/bundle-budget-baseline.json`，gzip level=9 / 入口闭包 13 chunks）：`cesium_container_gzip_kb` `186.03→186.20 kB`（`+0.17`）、`entry_js_gzip_kb` `23.78→23.79 kB`（`+0.01`）、`landing_view_gzip_kb` `13.77→13.78 kB`（`+0.01`）、`entry_closure_gzip_kb` `85.27 kB`（`+0.00`）、`home_view_gzip_kb` `205.34→203.79 kB`（`-1.55`）。

### V3.7.54 (2026-12-26) — AI 影像地理重建全链路重构、自有 GeoTIFF 往返、Chroma-Key 提示词规范、面板四步向导 UI 重构与 GeoJSON/KML/KMZ 符号读写闭环

> 本版本整合 2026-12-26 四个内聚批次，过程设计与验证记录见 [全链路矢量化与符号读写闭环](../LLM_record/26-12/2026-12-26/2026-12-26-georef-vectorize-symbology-overhaul.md)、[自有 GeoTIFF 往返导出](../LLM_record/26-12/2026-12-26/2026-12-26-georef-local-geotiff-export.md)、[Chroma-Key 提示词工程润色](../LLM_record/26-12/2026-12-26/2026-12-26-georef-extraction-prompt-polish.md) 与 [GeorefStudio 面板 UI 与交互架构重构](../LLM_record/26-12/2026-12-26/2026-12-26-georef-panel-ui-refactor.md)。

- **后端矢量化与用户隔离暂存缓存重构**：
  - 移除冗余 `restore-vector` 与 `vector_engine.py`（将 CRS 往返与 RFC 7946 环序共享工具迁至 `vectorize_geometry.py`），同步更新 `router.py`、`__init__.py`、`test_fullstack_audit_20261224.py` 与 `test_georef_restore_endpoints.py`。
  - 新增 `backend/domains/tiles/georef/raster_cache.py`：独立临时目录按用户隔离暂存重建 GeoTIFF（TTL 20min、上限 24 条 / 每用户 4 条 / 256 MB、`atexit` 清理），`POST /api/georef/restore?defer_download=true` 返回 `raster_id` 供 `GET /api/georef/staged/{raster_id}/download` 按需下载与 `/vectorize/inspect`、`/vectorize` 零上传复用（默认 `defer_download=false` 保持向后兼容）。
  - `vectorize_engine.py` 新增 `rgb_direct`（指定 RGB/Hex 分块直提，跳过 5×5 开运算保细窄地物）与 `parcel_instances`（零新增依赖 HSV 饱和度/色度/梯度连通分量 + 互斥外扩吸收轮廓边提取独立闭合地块），全模式统一输出顶层 Feature `id` 与 simplestyle 属性；`inspect` 补充 `parcel_candidate_ratio`。
- **自有 GeoTIFF 提取 `.georef.json` 与导出 PNG/ZIP 往返包**：
  - 新增 `backend/domains/tiles/georef/geotiff_import.py` 与 `POST /api/georef/from-geotiff`（`64 MB` 上限、TIFF 魔数与 `MemoryFile(driver="GTiff")` 安全读取）：支持 `include_png=false` 零像素快路径提取坐标元数据、正北影像降采样转 RGB/RGBA 并内嵌 `georef` `tEXt`、非正北旋转 GeoTIFF 在 `include_png=true` 时自动校正转正北（纯 JSON 模式拒收并提示）。
  - `metadata.py` 对 `EPSG:3857`/`900913` 维持严格 Web Mercator 上限，对 CGCS2000 带号/UTM/4326 等坐标系放宽至 `1e8` 边界校验。
  - 前端新增 `apiGeorefFromGeoTiff` 与 `useGeorefTiffSource.ts`，支持 `zip`（推荐）/ `png` / `jsonOnly` 模式并自动同步 `bbox`、`estimate` 与第 3/4 步 `sidecarFile`；`georefTransfer.ts` 新增 ZIP 打包与拖拽自动解包提取 `.georef.json`。
- **提示词工程与 Chroma-Key 原位平涂规范**：
  - `georefPromptPresets.ts` 以 `croplandParcel`（耕地地块提取）替换 `vectorGeojson`，建立 `LAND_COVER_FIXED_PALETTE`（6 类地类固定 RGB）与 4 类单类高反差霓虹平涂色表（道路品红、建筑玫红、水体纯亮青、植被荧光翠绿）单一事实来源，通过 `rgbTupleToHex` 派生 hex。
  - 引入 5 类模式专属规则 `promptModeRule.{preserve,overlay,segment,stylize,model3d}` 消除旧版光照/阴影/「其余保持原样」自相矛盾，彻底弃用易触发伪透明棋盘格的 `alpha = 0` 默认提示词；选中单类提取预设时自动联动步骤 4 为 `rgb_direct`（`colorTolerance=32`、`morphClean=false`、`simplifyPx=0.8`）。
- **GeoJSON / KML / KMZ 统一符号读写闭环**：
  - 新增引擎中立 `frontend/src/domains/common/portrayal/geojsonStyleExchange.ts`（`webgisPresentation` 原生无损 sidecar → `class` 唯一值 → 颜色字段唯一值 ≤256 种 → 逐要素 `sourceStyles` 兜底），打通 OL（`layerExportService.ts` / `useLayerDataImport.ts` / `vectorImportPipeline.ts`）与 Cesium（`cesiumLayerSerialization.ts` / `useCesiumLayerAdapter.ts` / `geojsonLoader.ts`）导出导入符号往返。
  - `resolve.ts` 的 `class-breaks` 兼容字符串数值属性（如 KML `ExtendedData` 往返）。
- **面板 UI 与交互架构重构**：
  - `GeorefStudio.{vue,ts}` 对齐共享 `.panel-shell` / `.panel-header-bar` / `.panel-surface` / `.panel-tabs` / `AccordionCard` 体系，升级为固定渐变头 + 4 步 `role="tablist"` 向导条（键盘导航）+ 上下文胶囊条 + `v-show` 保活滚动体 + 吸底动作坞。
  - `GeorefVectorizeWorkbench.{vue,ts}` 新增 `hideActionBar` prop、统一三卡结构、`AccordionCard` 高级设置与填充轨滑杆。
  - 拆出 `useGeorefExport.ts`、`useGeorefBasemapSync.ts`、`useGeorefVectorizeRules.ts`（严守 TS 700 行棘轮）；新增 `georefLocalTiffExport.test.ts`、`georefStudioPanel.test.ts`、`geojsonStyleExchange.test.ts` 并同步前后端结构树。

### V3.7.53 (2026-12-25) — 暂存区三路整合：Security & Quality 治理、AI 影像地理重建矢量化闭环、三源建筑拓扑内核升级及 Code Review 修复（L2；本批暂存区整合为唯一版本）

> **版本归并说明**：HEAD（V3.7.52 `b9a0d197b`）之后暂存区的 72 个文件（三大主题批次）与本轮三路并行 Code Review 缺陷修复、Landing 首页说明文案同步统一归并为唯一正式版本 **V3.7.53**。过程日志见 [安全残留清理](../LLM_record/26-12/2026-12-25/2026-12-25-security-residual-alerts-cleanup.md)、[Pillow #188 审计加固](../LLM_record/26-12/2026-12-25/2026-12-25-pillow-dependabot-188-audit-and-hardening.md)、[AI 影像矢量化闭环](../LLM_record/26-12/2026-12-25/2026-12-25-georef-raster-to-vector.md)、[三源矢量瓦片拓扑升级](../LLM_record/26-12/2026-12-25/2026-12-25-vector-tile-topology-upgrade.md) 与 [V3.7.53 暂存区三路并行审查与归并日志](../LLM_record/26-12/2026-12-25/2026-12-25-v3753-staged-review-and-consolidation.md)。

- **Security & Quality 治理与 Pillow Dependabot `#188` 加固**：
  - 后端 28 处 `py/log-injection` 残留调用点（`tile_engine.py`、`download.py`、`crs.py`、`webhook.py`、`ip_geo.py`、`request_geo.py`）及 `app.py`、`upstream_http.py` 显式接入 `sanitize_log_text`；复核 3 处 Weak Hash 与前端 7 个文件误报并补充 `codeql[...]` 理由注释，`urlParamSanitizer.ts` 补齐 `typeof keeper === 'function'` 显式守卫。
  - 新增 `.github/codeql/codeql-config.yml` 并切回 CodeQL 默认高精安全套件（配置 `paths-ignore` 排除 vendored Cesium、演示页、打包报告、测试与脚本），同步更新 `.github/workflows/codeql.yml`。
  - 核实 Pillow `CVE-2026-137940`（`ImageMath`）全仓零命中；在 `georef_engine.py` 显式锁定 `Image.MAX_IMAGE_PIXELS = 8192²`、为 `restore_geotiff` / `_probe_zoom_valid` / `_read_embedded_metadata` 添加解码格式白名单与 `MAX_PROBE_TILE_EDGE = 4096` 尺寸门禁，并新增 `test_georef_pillow_hardening.py`。
- **AI 影像地理重建闭环（Raster-to-Vector 与自动分色回流）及 Landing 文案同步**：
  - 后端新增 `vectorize_engine.py`、`vectorize_geometry.py` 及 `/api/georef/vectorize/inspect`、`/api/georef/vectorize`（零新增依赖），支持 GeoTIFF 直入与 PNG±sidecar/内嵌 tEXt、8 邻域平坦主色聚类（6-bit 量化 + 竞争背景原型）、5×5 近似圆盘开运算去包边鬼影、细长条带过滤、锁角等弧长截断 Taubin 亚像素轮廓平滑、噪点小孔滤除、RFC 7946 环序、测地线面积/周长与顺序 `id`，并在 `app.py` 暴露对应 CORS 头。
  - 前端升级 `GeorefStudio` Step 3 为 2×2 模式网格（新增「影像矢量化」与「继续矢量化」一键流转），新增 `GeorefVectorizeWorkbench.vue/.ts`、`useGeorefVectorize.ts` 与 `georefVectorizeUtils.ts`，输出不透明唯一值 `StyleDocument` 自动分色回流地图与 TOC，且将构造逻辑收口至懒加载分片严守首屏包体积基线。
  - 同步更新 Landing 首页中英文说明文案（`locales/core/{zh-CN,en-US}.ts` `landing.feature12Desc`）、根 `README.md` 与 `Docs/Architecture/ai-image-georeference-reconstruction.md`，完整反映「导出瓦片 → AI 加工 → 栅格/2D/3D 坐标回注 → 影像矢量化 RFC 7946 GeoJSON 自动分色上图」全闭环。
- **建筑数据抓取逻辑优化与共享平面拓扑引擎升级（高德 / 腾讯 / 天地图）**：
  - 新增纯 TS 零依赖平面几何内核 `parsers/topology/{planarRing,planarBoolean}.ts`（原点平移鞋带面积、180° 折返毛刺剥离、孔感知 `planarOp` 布尔运算、`cwFromBack` 尖点转向与 `splitRingCycles` 环分解、SoS 半平面多环裁剪、RFC 7946 绕向规范化与严格重叠审计）及高德全局 `(R, N)` 整数格网拓扑模块 `parsers/amap/topology.ts`。
  - 天地图（`tdtBuildingTopology.ts`、`tdt/topology/*`）、腾讯（`tencentBuildingFetcher.ts`，同步 `TX_TILE_VERSION = 2271`、修复双闭合点与跨瓦近重复/裙楼塔楼审计）与高德（`amap/{coords,clip,decode,fetch}`、`amapBuildingFetcher.ts`、`useAmapBuildingFetch.ts` 支持 `MultiPolygon`）全面迁移至全局整数格网优先处理 + 单次边界转 WGS-84。
- **V3.7.53 暂存区三路并行 Code Review 定点修复**：
  - **安全与限流**：`log_sanitizer.py` 放宽入参类型为 `object` 并补齐 `\x1b`/`\x85`/`\x0b`/`\x0c`/`\x00` 控制字符转义；补齐 `router.py`（`ValidationError`）、`georef_engine.py`、`vectorize_engine.py`、`email_avatar.py` 日志调用点清洗及 `download.py` URL 密钥脱敏；`/vectorize/inspect` 接入独立预检频率闸（`2×` 额度），全部 6 个重算端点信号量增加 `15s` 超时→`503`；`X-Georef-Vectorize-Classes` 严格限长 `<= 3072` 字节防反代 502；`_read_embedded_metadata` 补齐 `8193..11585` 告警区间尺寸拒收；修正 `test_georef_pillow_hardening.py` 恒真断言；`OAuthCallbackView.ts` 收紧 `!redirect.startsWith('//')`；`codeql.yml` 排除 `!backend/tests/**`。
  - **AI 影像重建闭环**：`vectorize_engine.py` 修复 `uint16`/浮点全不透明 Alpha 塌陷、`nodata` 拉伸污染、1 波段调色板 `colormap` 丢失、复数波段拒绝、逐波段读取控内存峰值及旋转 GeoTIFF `array_bounds`；`vectorize_geometry.py` 修复英文道路类豁免、Polsby-Popper 紧致度防误杀小方体与 Taubin 孔洞平滑非法回退；前端修复 `A→vectorize→B` 残留 `editedFile`、合并后拆分 `class_id` 冲突、空要素静默警告不误下载/报红、3D 下完成回注自动切回 2D OL、清空容差兜底与 `AbortSignal` 回收。
  - **建筑抓取与平面拓扑**：`planarBoolean.ts` 修复 `clipRingHalfPlane` 死区跳过致奇数交点崩溃与 `t=1` 1-ULP SoS 漂移，修复 `planarOp`/`isRingSimple` 在 WGS-84 度尺度下的硬编码像素容差与 3×3 邻格交点归并，新增 `clipPolygonToRect` 内部快路径；`planarRing.ts` 新增孔感知 `interiorPointOfPoly` 消除孔内岛假阳性与同洞重合假阴性，阻断外环退化提升内洞、`NaN` 透传与闭合点漂移；全链路（`planarOp`、高德/腾讯/天地图）接入 bbox/1D x-sweep 剪枝与 `stitchAmapRegions` 顶点数保护/元数据回填；修复 `tdtBuildingTopology.ts` `hasOverlap` 守卫、`amapBuildingFetcher.ts` gzip 背压与帧边界守卫及双源可中止 `sleep`。

### V3.7.52 (2026-12-25) — 安全告警深度审计与真问题修复：SSRF 纵深防御（防 DNS rebinding 与逐跳重定向校验）、日志格式化层防注入、前端原型污染/动态方法/URL hostname 加固（L3）

> 审计与设计日志见 [2026-12-25-security-alerts-audit-and-fix.md](../LLM_record/26-12/2026-12-25/2026-12-25-security-alerts-audit-and-fix.md)。本轮仅修复真安全问题，不动 250 条质量类告警、`frontend/public/cesium/` vendored 目录及无修复版的 Pillow `CVE-2026-137940`（已核实全仓零 `ImageMath` 调用）。

- **后端 SSRF 纵深防御（Critical `py/full-ssrf` `#661`, `#662`）**：
  - `backend/core/net_guard.py` 新增 `SSRFBlockedError`、无缓存实时公网 DNS 校验 `resolve_public_ips`（拒私网/回环/链路本地/CGNAT/云元数据 `169.254.169.254`/IPv4-mapped 私网/zone-id，解析失败或为空 fail-closed）、`validate_outbound_url`（仅 `http`/`https`、拒控制字符与 netloc 反斜杠）、`SafeAsyncNetworkBackend`（TCP 建连阶段实时解析并直接绑定已校验公网 IP，`httpcore` TLS SNI 仍保留原域名，堵 DNS rebinding；拒绝 Unix socket）与 `build_ssrf_safe_transport`（`trust_env=allow_private_hosts`），经 `domains/tiles/infra/net_guard.py` 转接导出。
  - `backend/domains/tiles/download/tile_engine.py` 强制 `follow_redirects=False`、逐跳重定向校验（上限 `MAX_REDIRECTS=5`）、`trust_env=_DOWNLOAD_ALLOW_PRIVATE_HOSTS`、`Content-Length` 与流式 8 MiB 体积上限及超时上限钳制（`[1.0, 60.0]`s），遇 `SSRFBlockedError` 或嵌套在 `httpx.RequestError` 中的重绑定拦截立即上抛且不重试；同步加固 `georef_engine.py:_resolve_valid_zoom` 的 `AsyncClient`。
  - 保持 `deploy/.env` 中 `PROXY_ALLOW_PRIVATE_HOSTS=false`、`DOWNLOAD_ALLOW_PRIVATE_HOSTS=false` 语义不变。
- **后端日志格式化层统一防注入（Medium `py/log-injection` ×30）**：
  - 新增 `backend/core/log_sanitizer.py`（`sanitize_log_text` + `SanitizingFormatter`），统一在 `formatMessage` 转义 `\r`/`\n`/`\u2028`/`\u2029` 并还原 `record.message`，在 `formatException` 转义行分隔符并为非缩进续行加 `  | ` 前缀；`app.py` 的 `_SeqFormatter` 继承 `SanitizingFormatter`、`api/monitor.py` 的 `_LogBroadcastHandler` 换用 `SanitizingFormatter`，覆盖主日志、uvicorn 与本地 SSE 日志广播。
- **前端真问题修复与防御加固**：
  - `frontend/src/domains/common/app/useLocale.ts`（`#391`）：`deepMerge` 显式拒绝 `__proto__`/`constructor`/`prototype` 键并使用 `Object.prototype.hasOwnProperty.call` 读取自有属性，导出 `mergeLocaleMessages`。
  - `frontend/src/domains/common/url-state/urlParamSanitizer.ts`（`#483`）：`PARAM_KEEPERS` 改为 `ReadonlyMap` 白名单（`.get(key)`），消除外部查询参数触发 `Object.prototype` 属性动态调用的风险。
  - `frontend/src/domains/common/basemap/osmTileFallback.ts` / `basemapProviderFactory.ts`（`#417`, `#418`）：改用 WHATWG `new URL(...)` 解析后严格比对 `hostname`（兼容 `{s}/{z}/{x}/{y}` 占位符与 `/proxy/` 代理前缀），导出 `isOpenStreetMapUrl` 并消除子串伪造风险。
- **回归测试与文档同步**：
  - 新增 `backend/tests/test_tile_engine_ssrf.py`、`backend/tests/test_log_sanitizer.py` 与 `frontend/tests/security/securityFixes.test.ts`；更新 `test_download_non200_error.py` 与 `panelUrlState.test.ts`；同步 `Docs/Guide/backend-structure.md`；`Scripts/bundle-budget-baseline.json` 同步微调（`cesium_container_gzip_kb` `186.02→186.03 kB`、`entry_closure_gzip_kb` `85.21→85.27 kB`）。

### V3.7.51 (2026-12-25) — 暂存区整批整合：非原生 GeoTIFF 双模重投影、OL 虚拟金字塔与后端加速、二进制错误体解析、共享资源目录默认折叠及 Code Review 修复（L2；本批暂存区整合为唯一版本）

> **版本归并说明**：HEAD（V3.7.50 `0e185b547`）之后暂存区的 30 个文件（4 项功能/修复批次）与本轮 Code Review 定点修复统一归并为唯一正式版本 **V3.7.51**。过程日志见 [双模重投影](../LLM_record/26-12/2026-12-25/2026-12-25-raster-reproject-mode-choice.md)、[OL 虚拟金字塔与重投影弹性](../LLM_record/26-12/2026-12-25/2026-12-25-ol-raster-pyramid-and-reproject-resilience.md)、[二进制错误体解析修复](../LLM_record/26-12/2026-12-25/2026-12-25-fix-arraybuffer-blob-error-parsing.md)、[共享资源文件夹默认折叠](../LLM_record/26-12/2026-12-25/2026-12-25-shared-resource-folders-default-collapsed.md) 与 [V3.7.51 暂存区审查与版本归并日志](../LLM_record/26-12/2026-12-25/2026-12-25-v3751-staged-review-and-consolidation.md)。

- **非标准坐标系 GeoTIFF 前后端双模重投影与智能推荐（OL 2D + Cesium 3D）**：
  - 新增 `rasterReproject.ts` 与 `confirmNonNativeRasterCrs`；`GlobalLoading` 支持双模按钮（推荐项前置与徽章、取消按钮、移动端 `>=40px` 触控高度），保持入口闭包零引入 `proj4` / `rasterReproject` / `backendAPI`。
  - 移动端或桌面 `> 25 MB` 默认推荐后端重投影，桌面 `<= 25 MB` 默认推荐前端在线解析；OL 2D 接入后端 `EPSG:3857` 与前端 `ImageStatic` 安全路径避开 `glreproj.js` 峰值 OOM；Cesium 3D 接入控制网 `warpCanvasTo4326` 并记录 `frontendWarpSpec` 供 `rasterNoData.ts` 重渲染保持配准。
  - 后端 `/api/geo/raster/reproject` 新增 `max_pixels` 表单参数（服务端钳制 `[65_536, MAX_RASTER_OUTPUT_PIXELS]`）与大图内部金字塔构建。
- **OL 栅格虚拟金字塔全幅渲染修复与后端重投影加速/超时兜底**：
  - 新增 `geotiffOverviewSource.ts`，为无金字塔小分块 GeoTIFF 构建内存概览 + 按需窗口直读的 `DataTile` 虚拟金字塔源，消除 OL 默认 `cacheSize=512` 下的全幅纹理淘汰死循环；原生 `GeoTIFFSource` 兜底同步动态 `cacheSize`。
  - 后端新增 `include_overviews`（Cesium 传 `false`）、`zlevel=1` 与信号量排队 `15s` 超时快速返回 `503`；前端默认超时收敛至 `45s`，增加上传/计算/下载阶段进度上报与移动端 `> 25 MB` 回退保护。
- **修复 `arraybuffer` / 无类型 `Blob` JSON 错误体截断与共享资源目录默认折叠**：
  - `blobError.ts` 直接支持 `ArrayBuffer`/`ArrayBuffer.isView` 与无类型 JSON `Blob`；`api/backend/client.ts` 保留 `content-type` 与完整结构化 `detail` 供 `402` 配额快照缓存复用；`formatBackendFallbackReason` 去除尾部标点避免 `"。，"` 连用。
  - `SharedResourceTreeItem.ts` 文件夹节点初始化默认折叠，仅在 `[id, type]` 变化或非文件夹时重置，同 `id` 刷新保留展开态。
- **V3.7.51 暂存区 Code Review 定点修复**：
  - `rasterLayerFactory.ts` / `nonGeorefTiffLayer.ts`：回填 `activeTiff.source.fileSize` 与 `fetch` 后 `uploadFile.size`，修复 URL 场景移动端 `> 25 MB` 回退保护绕过与二次下载；闭环 `activeTiff`/`tiff` 句柄回收；透传 `alphaBandIndex` 与 `transferData`。
  - `geotiffOverviewSource.ts`：RGBA/LA `downsampleMipLevel` 改用 alpha 预乘加权均值并仅对数据波段判定 NoData，越界/填充瓦片与 `readRasters` `fillValue` 将 alpha 置 `0`，消除透明黑边晕边。
  - `geotiffLoader.ts` / `rasterNoData.ts`：`warped.aborted` 改抛 `ImportPipelineError('CANCELLED', ...)`；非 `warpSpec` 重渲染回退 `getRasterPreviewLimits()`，重投影前补齐取消/销档守卫与 `ensureProjectionAvailable`，并在未接管退出/报错时清零画布像素缓冲。
  - `backend/api/crs.py` / `client.ts` / `rasterReproject.ts`：信号量等待改用 Python 3.12 原生 `async with asyncio.timeout(...)` 防名额泄漏；`client.ts` 补齐 `ArrayBuffer.isView` 分支；`reprojectGeoTiffViaBackend` 优先回填 `x-source-crs` 响应头，`warpImageBufferTo4326` 容错单个越域角点抛错，`warpCanvasTo4326` 改用零拷贝 `Uint8ClampedArray` 视图构造 `ImageData`。

### V3.7.50 (2026-12-25) — 暂存区整批整合：两轮全栈深度工程优化（性能/架构门禁/UI 面板 URL 状态/主题令牌与 i18n/盲区单测）与 Code Review 修复（L2；本批暂存区整合为唯一版本）

> **版本归并说明**：HEAD（V3.7.49 `1a7bd36a2`）之后的全部 13 个过程提交（Round 1 `W1-A`–`W5-A` 共 8 个 + Round 2 `R2-W1`–`R2-W5` 共 5 个）软重置至暂存区并统一归并为唯一正式版本 **V3.7.50**。过程实施日志见 [优化台账](../LLM_record/26-12/2026-12-25/2026-12-25-optimization-ledger.md)、[W1 前端性能](../LLM_record/26-12/2026-12-25/2026-12-25-w1-frontend-perf.md)、[W2 后端性能](../LLM_record/26-12/2026-12-25/2026-12-25-w2-backend-perf.md)、[W3 架构门禁](../LLM_record/26-12/2026-12-25/2026-12-25-w3-architecture-guardrails.md)、[W4 交互体验](../LLM_record/26-12/2026-12-25/2026-12-25-w4-ux-interaction.md)、[W5 质量闭环](../LLM_record/26-12/2026-12-25/2026-12-25-w5-quality-closure.md) 与 [R2 深度优化](../LLM_record/26-12/2026-12-25/2026-12-25-r2-engineering-optimization.md)；本次暂存区 Code Review 与缺陷修复见 [V3.7.50 暂存区审查与版本归并日志](../LLM_record/26-12/2026-12-25/2026-12-25-v3750-staged-review-and-consolidation.md)。

- **前端性能瘦身、包体积棘轮门禁与泄漏/响应式修复（W1-A / W1-B / R2-W1）**：
  - 新增 `Scripts/CheckBundleBudget.py` 与 `Scripts/bundle-budget-baseline.json`（接入 CI、`AGENTS.md`、`dev-conventions.md`）；拆分 `basemapUrlBounds.ts`、`importActivityBridge.ts`，收敛 `@/api/backend` 桶导入并按需加载 `apiAuthMe`、`useAppVersionCheck`、`UiConfirmHost`、`PresenceVerificationModal`、`cesiumLayers`、`LayerControlPanel`、`CompassManager`、`DistrictManager` 等模块；消除 `[INEFFECTIVE_DYNAMIC_IMPORT]` 警告。
  - 包体积基线：`entry_js_gzip_kb` `57.68→23.27 kB`（`-59.7%`）、`entry_closure_gzip_kb` `122.46→84.16 kB`（`-31.3%`，`16→13 chunks`）、`home_view_gzip_kb` `276.71→205.38 kB`（`-25.8%`）、`cesium_container_gzip_kb` `208.90→185.68 kB`（`-11.1%`）、`landing_view_gzip_kb` `13.77 kB`（注：本轮 4 处审查修复与版本字串更新使 `entry_js`/`entry_closure` 浮动 `+0.01 kB`、`home_view` `+0.10 kB`，已重定棘轮基线）。
  - 修复 7 处监听/定时器/计算路径（`mobileControls.ts`、`useRealtimeStats.ts`、`useCesiumUrlTracking.ts`、`useMarkdownRenderer.ts`、`LogMonitor.ts`、`tilesetLoader.ts`、`useCesiumDataOpsHandlers.ts`、`AttributeTable.ts`）；`useLayerStore.ts` 改用 `shallowRef` + `markRaw` + 单趟 `layerBuckets`，10×5,000 要素遍历耗时 `218.10→9.65 ms`（`22.6×`）。
- **后端热点性能与并发稳健性（W2-A / R2-W2）**：
  - 新增 `Scripts/BenchmarkBackend.py`；`OnlineUserTracker` 引入 `_client_conns`/`_client_beat_pids` 二级索引与未跨边界快路径（heartbeat/reconnect p95 `0.68→0.006 ms`，约 `114×`）。
  - SQLite 维持 `journal_mode=DELETE` 与 `synchronous=FULL`，新增 `temp_store=MEMORY`、`cache_size=-8000` 与 4 条热点索引；访问记录改为单事务 `_record_visit_bundle_sync`（visit 写 p95 `12.018→5.086 ms`，`-57.7%`）；`admin_overview.py` 合并 5 条 COUNT 为单标量子查询并加 5s 代际感知缓存（p95 `0.288→0.002 ms`，`144×`）；公告（30s、`52×`）与近期留言（15s、`50×`）增加代际感知缓存及写穿/改表失效。
  - `agent_chat/upstream_stream.py` 改为列表累积 O(N) 工具参数拼接（p95 `3.806→2.759 ms`、峰值 `-22.7%`）；`tile_engine` GDAL open/write/close 与 `download.py` 任务创建/300ms 节流进度写库卸载 `asyncio.to_thread`；`oauth_providers`/`supabase` HTTP 客户端连接池复用并在 `app.py` lifespan 统一关闭。
- **架构防腐蚀、模块拆分与门禁强化（W3-A / W3-B / R2-W3 / W5-A）**：
  - 打破前端 2 处循环依赖（`FE SCC 2→0`、`BE SCC 0`），零引擎依赖图层 store 迁至 `common/layer-tree/stores/`，物理删除 `src/stores/index.ts` 与 `src/utils/index.ts`。
  - 新增 `Scripts/CheckArchGuardrails.py`（CI 门禁）与基线文件；升级 `Scripts/CheckStructureTree.py` 同名文件计数漂移校验；`Scripts/CheckConfigRegistry.py` 纳入 `get_effective_*` 与 `[B5]` 字面量默认值一致性硬阻断。
  - 按职责拆分后端 3 模块（`tile_postprocess.py`、`download_helpers.py`、`oauth_providers.py`）与前端 6+1 模块（`useRealtimePresence.ts`、`homeEngineViewBridge.ts`、`gisCommanderSearch.ts`、`remoteServicePersistence.ts`、`useServiceFeatureIdentify.ts`、`compassIdentifyGuard.ts`、`cesiumLayerTypes.ts`），`TS>700: 28→23`、`PY>850: 5→2`。
- **交互体验、UI 面板 URL 压缩状态与盲区测试（W4-A / W4-B / W5-A / R2-W4 / R2-W5）**：
  - 落地 UI 面板树状 ID（`panelRegistry.ts`）、Base62+4-bit XOR 编解码（`panelCodec.ts`）、跨域 `PanelPort`（`panelPort.ts`）、`usePanelUrlStore.ts`、`useHomePanelUrlSync.ts` 及三期扩展（`cesium.mod.*` bits `44..53`、`float.ol*` 引擎过滤、`onPanelUrlEvent` 统一出口）。
  - 新增 `themeTokens.ts` 与 `theme.css` 语义令牌，零扩表豁免迁移 25 个文件，`hardcoded_hex` `435→319→172`（`-60.5%`）；11 个高频面板补齐 `@media (pointer: coarse)` `≥40px` 触控目标，Top 15 面板补 132 个显式 `type="button"` / `aria-label` / Escape 关闭，22 个 `.vue` 模板硬编码中文清零并对称补齐中英文语言包。
  - 收口 W5-A 拍板项（`addBaseImageryLayers` 改 `void`、修复 WMS/WMTS `GetCapabilities` 抢先判定、`statistics_heartbeat` `session_sig` 活跃校验、移除失效 `docs:index`），补齐 W5-A 与 R2-W5 共 12 个盲区单测文件并对账 `Docs/TODO/README.md`。
- **V3.7.50 暂存区 Code Review 修复**：
  - `frontend/src/domains/common/url-state/stores/usePanelUrlStore.ts`：新增 `clearByPrefix(prefix, options)`，供关闭控制台及跨引擎切换原子清理。
  - `frontend/src/domains/common/user/components/FloatingAccountPanel.ts`：`watch([this.isOpen, this.activeMenu], ...)`，修复打开面板停留在默认/原页签时不写 URL `ui`（P1）。
  - `frontend/src/domains/cesium/components/CesiumToolPanel.ts`：`applyCesiumClaim` / `applyCesiumModClaim` 命中时发射 `update:open` 自动展开控制台，关闭时改用 `clearByPrefix('cesium.')` 清除残留 `cesium.mod.*`（P1）。
  - `frontend/src/app/composables/useHomePanelUrlSync.ts`：Stage 3 增加 `authStore.isAuthChecking` 守卫与 `role !== 'guest'` 排除，同时监听 `[() => authStore.user, () => authStore.isAuthChecking]`；新增 `is3DMode` 监听在 2D↔3D 切换时清理另一引擎残留 `float.ol*` / `cesium.*`（P1/P2）。
  - `backend/api/realtime_stats/tracker.py`：`_can_skip_online_diff_locked` 增加 `device_presence_id` 校验，避免 `u:*` 携带同设备游客 ID 更新心跳时漏发抑制广播（P2）。
  - 补充前后端回归测试（`panelUrlState.test.ts` +2 例、`test_backend_perf_optimizations.py` +1 例），同步 `Docs/Guide/project-structure.md` 登记 `2026-12-25/` 共 10 篇日志与优化台账归并说明。

### V3.7.49 (2026-12-25) — 暂存区整批整合：前后端 15 个超大型模块零回归模块化拆分与 Code Review 修复（L2；本批暂存区整合为唯一版本）

> **版本归并说明**：HEAD（V3.7.48 `537f9ce5f`）之后暂存区的全部改动（多次过程提交）统一归并为唯一正式版本 **V3.7.49**；过程日志保留原文件名作追溯。模块化拆分实施见 [拆分日志](../LLM_record/26-12/2026-12-25/2026-12-25-large-module-modularization-refactor.md)，本次暂存区 Code Review、缺陷修复与版本归并见 [V3.7.49 暂存区审查与版本归并日志](../LLM_record/26-12/2026-12-25/2026-12-25-v3749-staged-review-and-consolidation.md)。

- **后端 6 个超大型模块拆包 / 拆子模块（保持路由、导出符号与单测 monkeypatch 缝不变）**：
  - `backend/core/sqlite_recovery.py`（1371 行）→ 包 `backend/core/sqlite_recovery/`（`models/validation/bundle_io/sql_ops/activation/orchestrator`），`.dump/.recover` 重试循环抽为 `_attempt_logical_rebuild`。
  - `backend/api/agent_chat/upstream.py`（1855 行）→ 门面 + `upstream_{parse,prompt,http,stream}.py`（连接池/端点与模型缓存单实例，动态解析 `httpx`、`record_api_call`、`_http_client_ctx` 等可补丁符号）。
  - `backend/api/agent_chat/routes.py`（1498 行）→ 门面 + `routes_{helpers,chat,config,models}.py`（顶层唯一 `router`/`admin_router` + `_BACKGROUND_TASKS` 强引用集合）。
  - `backend/api/auth/routes.py`（1890 行）→ 门面 + `routes_{helpers,oauth,verification,session,account}.py`。
  - `backend/api/statistics.py`（2016 行）→ 包 `backend/api/statistics/`（`models/codec/visits/center/realtime/online_mirror/endpoints/endpoints_admin`）。
  - `backend/api/realtime_stats.py`（2764 行）→ 包 `backend/api/realtime_stats/`（`constants/tracker_challenges/tracker/broadcaster/tickets/endpoints`，`OnlineUserTracker` 挑战逻辑以 Mixin 拆出）。
  - `backend/tests/test_session_invalid_structured_401.py` 扩展扫描同包 `routes*.py`，不改变业务断言。
- **前端 9 个超大型模块拆分（模板/逻辑/样式等价，保持原型方法、原型测试与视觉行为不变）**：
  - `LandingView.vue`（4962 行）/`LandingView.ts`（715 行）→ 8 个 `components/landing/Landing*.vue` 区块组件 + `data/landingConfig.ts` + `composables/useLandingObservers.ts`，保留 `:deep()` 共享原子类与 4 级媒体查询层叠。
  - `AdminControlPanel.vue`（2487 行）→ 4 个 Tab 子组件与 `AdminDatabaseInsertForm.vue`，共享样式收敛为 `admin/admin-panel-shared.css`（作用域限定 `.admin-layout`）。
  - `ChatPanelContent.ts`（1155 行）→ `chatStreamHelpers.ts`、`useChatOrchestrator.ts`、`useChatSessionActions.ts`。
  - `GeorefStudio.ts`（975 行）→ `georefPromptBuilder.ts`、`useGeorefDropzone.ts`、`useGeorefRestore.ts`，保留 `bindBasemapSync`/`pushBasemapToMap`/`syncBasemapSelection` 原型方法。
  - `LayerControlPanel.ts`（986 行）→ `useLayerPanelExpand.ts`、`useLayerManagerAnchor.ts`、`useLayerContextAndDrag.ts`（`.vue` 零改动）。
  - `useUserLayerActions.ts`（942 行）→ `useUserLayerExtentOverlay.ts`、`useUserLayerRasterActions.ts`、`useUserLayerStyleAndMeasure.ts`。
  - `useHomeTocAndAttributeActions.ts`（1013 行）→ `useHomeDistrictActions.ts`、`useHomeRasterAndExtentActions.ts`、`useHomeCrossEngineTransfer.ts`、`useHomeVisitLogger.ts`。
  - `CloudShadowPass.ts`（1057 行）→ 清理废弃注释 + `shadowCascadeMath.ts`、`shadowPassUniforms.ts`。
  - `ThreeGeospatialPipeline.ts`（1492 行）→ `pipelineParams.ts`、`cloudTextureLoader.ts`、`cloudPipelineUniforms.ts`、`cloudBsmBlit.ts`、`cloudTaaHistory.ts`、`cloudDebugGui.ts`。
  - 同步 `backend-structure.md`、`frontend-structure.md`、`project-structure.md` 登记全部新增文件。
- **V3.7.49 暂存区 Code Review 修复（P1）**：
  - `frontend/src/domains/common/user/components/AdminControlPanel.ts`：拆分新增的 `updateAgentDraftField` 与 `updateInsertField` 误将值直接写到 `Ref` 实例（`(this.settings.agentConfigDraft as Record<string, any>)[key] = value` / `(this.table.insertRowData as Record<string, any>)[colName] = value`），未写入 `.value`；导致「模型与地图」页签全部输入不更新且保存读取旧草稿、数据管理「新增记录」输入不生效。已改为写入 `.value` 并补充注释。
  - Review 核验：后端 6 模块拆分前后顶层符号 0 缺失、路由集合完全一致（16/26/15/7）、函数体差异仅门面动态解析与 `_attempt_logical_rebuild` 等价抽取；前端 9 模块导出键、生命周期清理与组件通信复核通过。
- **版本与文档**：根 `README.md` 三处更新至 `V3.7.49`（版本演进表保持 3 行：V3.7.49 / V3.7.48 / V3.7.47）、本 CHANGELOG 顶部条目与 `project-structure.md` 登记 2026-12-25 两篇日志；既有拆分日志更正版本归并说明。

### V3.7.48 (2026-12-24) — 发版后旧分片 404 / 动态导入失败整页恢复（L2）

- **问题与根因**：见 [实施日志](../LLM_record/26-12/2026-12-24/2026-12-24-chunk-load-recovery.md)。生产 `webgis.negiao.cn`（GitHub Pages 自定义域 + Cloudflare 代理）发版窗口内请求新哈希分片返回 404，且 404 响应带 `Cache-Control: max-age=31536000` 被 CF 边缘（`cf-cache-status: HIT`）与浏览器长缓存；前端无任何分片失败恢复，`useViewTransitionNavigation` 二次 `router.push` 抛出 `Uncaught (in promise) TypeError: Failed to fetch dynamically imported module`，点击注册入口无反应。
- **前端**：新增 `frontend/src/utils/chunkLoadRecovery.ts`（`isChunkLoadError` / `recoverFromChunkLoadError` / `installChunkLoadRecovery`）并接入 `main.ts`：监听 `vite:preloadError` 与 `router.onError`，分片失败时写入保护时间戳并把失败导航目标路由写入 hash 后整页重载；30s 窗口内再次失败不循环刷新并提示强制刷新（新增 `common.chunkLoadRecoveryBlocked` 中英文文案）；离线 / 非分片错误 / 存储不可用不触发重载。`useViewTransitionNavigation.ts` 分片失败直接返回不再二次 push，其余二次跳转加 `try/catch`；`main.ts` 为 `router.isReady()`、会话过期 `router.replace` 与 `autoLocationMark` 懒加载补 `.catch()`。
- **测试与文档**：新增 `frontend/tests/app/chunkLoadRecovery.test.ts`（12 用例：错误识别、保护窗口 / 离线 / 存储不可用、默认重载写 hash、`vite:preloadError` / `router.onError`、真实 vue-router 懒加载路由失败、视图过渡导航不二次 push）；同步 `frontend-structure.md`、`project-structure.md`。

### V3.7.47 (2026-12-24) — 暂存区整批整合：全栈深度体检治理、IP/GPS 3 秒确认定位入 TOC、单波段栅格 14 色带、DBF 中文修复、TOC 分类规则重设计、高德旧版 style=7 与 Code Review 全量修复（L2；本批暂存区整合为唯一版本）

> **版本归并说明**：HEAD（V3.7.46 `1ca83cad1`）之后暂存区的全部改动统一归并为唯一正式版本 **V3.7.47**；过程日志保留原文件名作追溯。本次暂存区 Code Review 与全量修复见 [V3.7.47 暂存区审查与版本归并日志](../LLM_record/26-12/2026-12-24/2026-12-24-v3747-staged-review-and-consolidation.md)。

- **全栈深度体检：Bug 修复、遗留清理、性能优化与结构治理**：见 [实施日志](../LLM_record/26-12/2026-12-24/2026-12-24-fullstack-deep-audit-quality-perf-refactor.md)。
  - **后端**：修复 `monitor.py` 断连检测/keep-alive/重复推送、`Dockerfile` 切回 `USER user`、`nginx.conf` 上传上限放宽至 `105m` 与安全响应头补齐；加固认证/限流/配额/会话（`verification.py` 日限额与 UTF-8 比较、`throttle.py`/`guest_token.py` 限频清理、游客 `sessions.username` 与 `last_seen_at`、DB 故障 503 vs 401、`quota.py` 预扣不没收余额、CGNAT 与 IPv6 zone-ID 拦截）；修复 `model3d_engine.py` DAG `visited` 防 DoS、`vector_engine.py` 投影后 RFC 7946 环序、`aggregation.py` 平顶六边形密铺、`crs_service.py` 像素/波段上限与极区钳制、`agent_chat` SSE 容错与缓存隔离、`tiles/download` 配额/字节上限与取消清理、`tiles/georef` 线程池化与并发限流；新增 SQLite 热点索引并清理 `pandas`/`pytz`/`python-dotenv`。
  - **前端**：修复 `router/index.ts` 登出/过期重置鉴权、`vite.config.ts` 合并 `process.env.VITE_*`、6 个 API 模块 `silent: true` 与 `isAbortOrCancelError`、`LandingView` 初始统计展示；修复 `dataDispatcher` 预解析 GeoJSON 重判、`useMarkdownRenderer` DOM 文本节点回代防 XSS 与 highlight.js 按需懒加载、`AgentExecutor` 工具块提取、OL `wmtsSource`/`xyzSource` 原点与 4326 分辨率、`styleGroup` 全链路与路线动态样式保护；修复 Cesium `kmlLoader` 移除 `ol/proj` 域隔离、`Wind2D` 双重销毁与 VAO、`rasterHeightMesh` `Uint32Array`/翻转、`customIonLayer` 异步地形恢复、`basemapProviderFactory` 归一化 URL、`decodeWorkerPool` 销毁 reject 及 13 处批量 `suspendEvents()`；清理 11 个零引用死文件及 `protobufjs`/`@loaders.gl/draco`，收紧 UI `hardcoded_hex` 基线 `503 → 435`。
- **IP/GPS 自动定位改为 3 秒询问确认移动视图并自动加入 TOC**：见 [实施日志](../LLM_record/26-12/2026-12-24/2026-12-24-ip-gps-locate-confirm-toc.md)。吐司岛支持严格 `strictDuration` 倒计时与按钮行（豁免 burst 压缩与错峰顺延）；自动定位先将位置写入地图与 TOC「二维数据 → 定位图层」，再弹出 3s 询问吐司（允许移动 / 暂不），超时或未同意不劫持视图。
- **单波段栅格 14 色带选择与锁眼影像默认黑白渲染**：见 [实施日志](../LLM_record/26-12/2026-12-24/2026-12-24-raster-color-ramp-grayscale.md)。新增 `rasterColorRamp.ts` SSOT（14 条色带），2D/3D 接入默认色带自动识别（锁眼历史影像默认 `grayscale`）与 TOC 右键菜单即时切换（与 NoData 互不覆盖）；修复大图单值 `NoData` 生成单参数 `['any', ...]` 触发的 OL 白屏；收录配准样例 `锁眼卫星_邓州_1971_11_19.tif`（`7599×2333`, `nodata=255`）。
- **Shapefile DBF 中文属性乱码修复**：见 [实施日志](../LLM_record/26-12/2026-12-24/2026-12-24-shp-dbf-encoding-fix.md)。送入 `shpjs` 前经 `resolveShpjsCpgEncoding` 归一 `CP936`/LDID（如 `0x4d → GBK`）并合成 UTF-8 `.cpg`；无 `.cpg` 且出现 `\uFFFD` 时自动以 GBK 重解择优。
- **TOC「分类与规则」重设计与规则列表 UI 修复**：见 [分类重设计](../LLM_record/26-12/2026-12-24/2026-12-24-toc-classification-rules-redesign.md) 与 [规则列表修复](../LLM_record/26-12/2026-12-24/2026-12-24-toc-rule-list-ui-fix.md)。新增引擎中立 `readFieldValues` 端口与纯函数分类引擎 `classification.ts`（定性/顺序/发散色带、唯一值、分位数/等间距/Jenks 分级）；四段式模式切换与紧凑规则表；修复滚动容器内 `.rule-row` 压缩重叠与 `ThemedSelect` 撑爆网格问题。
- **新增高德旧版电子底图（`style=7`）并收录常用推荐**：见 [实施日志](../LLM_record/26-12/2026-12-24/2026-12-24-amap-old-style7-basemap.md)。追加 `vector_amap_old_style7_gcj`（order 308）与 `vector_amap_old_style7_wgs`（order 309，走 VPS `/proxy/gcj2wgs/`），保持既有 `l` 编号不漂移。
- **协作规范与统计更新**：`AGENTS.md` / `Force_command.md` / `dev-conventions.md` / `bot-pr-playbook.md` 放开本地 Git 与仓外隔离 worktree 协作（严格保留仅禁 `git push` 与远端写操作）；`.github/traffic.json` 更新至 2026-12-21。
- **V3.7.47 暂存区 Code Review 全量修复**：
  - **后端**：修复 `admin.py` 删除 `sessions` 必现 `KeyError: 'clause'`（P0）与管理员改删 `system_config`/`api_keys` 漏清缓存；修复 `statistics.py` 访问事件 `total` COUNT 语义失配与 `SupabaseClient` 每请求泄漏（P1）；修复 `ip_geo.py` singleflight 在 leader 取消时挂死等待者（P1）；`email_avatar.py`/`turnstile.py` 客户端补齐事件循环绑定与 shutdown 关闭；收紧 `monitor.py` 日志去重正则、`crs_service.py` Helmert `inv` 解析、`auth/password.py` 迭代上限、`auth/db.py` 锁序注释与 `api/crs.py` `finally` 关闭文件；修复 `georef_engine.py` 透明空瓦片误判、`georef/router.py` 无条件魔数校验、`download.py` 取消退额 `shield` 与 cancel-vs-complete 条件更新、`agent_chat/routes.py` `shield` 强引用 Task 与 `extra_body: null` 清空、`upstream.py` 非 SSE UTF-8 字节计数与截断报错、`tile_engine.py` 非 `uint8` 缩放、`buffer`/`multi_ring_buffer` 恢复 `quad_segs=64` 与有限值校验、`model3d_engine.py` CRS 识别 Web Mercator。
  - **前端**：修复 `agent.ts` SSE 流中止/超时提前清理及 402 响应解析契约对齐（P1）；修复 `runtime.ts` `force: true` 并发旧覆盖、`RegisterView`/`useGoogleOneTapAuth` 429 提示、`vite.config.ts` 跳过空串覆盖；修复 `useUserLocation.ts` 统一 `coordSystem` 纠偏与实例级 `AbortController`、`webglRasterRenderer.ts` 常量波段/alpha 归零（P1）；修复 `Message.ts` 收缩期倒计时回跳、`classification.ts`/`usePresentationEditor.ts` 布尔唯一值/Jenks 稳定性/粘性脏标志、`rasterColorRamp.ts` 灰度优先与 `NaN`、`decompress*` 解压前预算预检、`useMarkdownRenderer.ts` 未闭合围栏与碰撞防护、`AgentExecutor.ts` 数组/未闭合 `{`、`TOCStyleTab.vue` 触屏色块热区；修复 `nonGeorefTiffLayer.ts` 卸载期异步重绘泄漏（P1）及 `alphaBandIndex`/失败回滚、`RoutePlannerPanel.ts` 超时提示、`useDrawingFeatureStyle.ts` 几何身份缓存、`useMapSwipe.ts` 动态 `LayerGroup` 监听；修复 `dataSourceLifecycle.ts` `isViewerAlive` 守卫时机（P1）、`ThreeGeospatialPipeline.ts` TAA `prevVP`、`kmlLoader.ts` 归一化 CRS、`rasterHeightMesh.ts` 边界像素与 `customIonLayer.ts` `loadIdAtClear` 守卫。
  - **文档与测试**：修正 `Dockerfile`/`nginx.conf` 过期注释与过程日志状态/计数，补登 `project-structure.md` 8 篇 `2026-12-24` 日志并补齐前后端专项回归测试。

### V3.7.46 (2026-12-24) — 暂存区整批整合：邮箱头像自动解析与优先级收口、OL 大圆白屏修复、河南大学 ArcGIS Token L2 池化、深度体检安全/性能/UI 收口与死文件清理（L2；本批暂存区整合为唯一版本）

> **版本归并说明**：HEAD（V3.7.45 `399462d2b`）之后暂存区的全部 138 个文件改动统一归并为唯一正式版本 **V3.7.46**；过程日志保留原文件名作追溯。本次暂存区 Code Review 与缺陷修复见 [V3.7.46 暂存区审查与版本归并日志](../LLM_record/26-12/2026-12-24/2026-12-24-v3746-staged-review-and-consolidation.md)。

- **邮箱注册/OAuth 头像自动解析与统一优先级收口**：见 [实施日志](../LLM_record/26-12/2026-12-23/2026-12-23-email-avatar-auto-resolve.md)。新增 `backend/api/auth/email_avatar.py`，支持纯数字 QQ 邮箱确定性直链（零网络）与 Gravatar（SHA-256 + `d=404` 短超时 `HEAD` 探测 + 有界 LRU TTL 缓存，跳过保留测试域名）；统一三态契约与优先级（显式预设 `''` > QQ > OAuth Provider > Gravatar > 随机 12 套预设），启动迁移与登录/`/me` 懒采用自动升级，OAuth 重登同步刷新 `oauth_accounts.avatar_url`；新增 `POST /api/auth/sync-email-avatar`（带 per-user 冷却、`use_cache=False`）与前端偏好设置同步按钮、`referrerpolicy="no-referrer"` 与三级 `@error` 回退（主头像 → GitHub 兜底 → 预设头像）；更新中英文 `account.ts` / `core/` 文案并新增 `backend/tests/test_email_avatar.py`。
- **修复 2D OpenLayers 绘制大半径圆形白屏且圆形不显示**：见 [实施日志](../LLM_record/26-12/2026-12-23/2026-12-23-fix-ol-circle-white-screen.md)。`useDrawingFeatureStyle.ts` 仅对 `Point` 传递夹紧后的 `pointRadius`（`[0, 128]`）并同步约束选中高亮叠加半径（`base <= 120`）；`useAdvancedDrawing.ts` 对非 `Point` 要素移除 `styleConfig.pointRadius`，避免 `CircleOutline` 米制半径触发 `PortrayalValidationError` 打断帧合成；`olPresentation.test.ts` 新增 5000m 大半径圆回归测试。
- **`custom_China_Blender` 底图 ArcGIS Token 迁移至 L2 动态密钥池**：见 [实施日志](../LLM_record/26-12/2026-12-24/2026-12-24-henu-arcgis-token-l2.md)。移除源码硬编码 token，替换为 `{henuArcgisToken}` + `needsContext: ['henuArcgisToken']`；全链路接入 `api_keys`、`GET /api/runtime-config/map-tokens`、`runtimeMapTokens.ts`、OL/Cesium 容灾轮换、`MapDownloader`、`GeorefStudio` 与管理员 `ApiKeysManagementPanel`（中英文 i18n）；登记 `deploy/.env.example` 并新增前后端回归测试 `henuArcgisToken.test.ts`、`test_henu_arcgis_token.py`。
- **深度体检安全加固、并发治理、性能优化与 UI 令牌收口**：见 [实施日志](../LLM_record/26-12/2026-12-24/2026-12-24-deep-audit-bugfix-and-perf.md)。
  - **后端**：Google One Tap `email_verified` 严格布尔解析、`iss`/`exp` 校验与 OAuth HTTP/JSON 异常处理；瓦片下载模板 SSRF 校验拒绝 scheme/netloc 含占位符与 `{s}` 并改纯字面量替换，取消任务增加所有者/管理员校验，GDAL 裁剪与重采样移出事件循环并清理异常临时文件，定时清理僵尸非终态任务；注册验证码绑定并消费，登录节流改 `_extract_identity_ip`，密码与游客严格校验入线程池，绑定邮箱区分 `IntegrityError`（409）；`OnlineUserTracker.snapshot_debug` 锁内快照与 O(1) 快路径、SSE 票据上限与活跃校验、广播串行化与首帧直推队列、游客统计纳入 10s 缓存、`_StdoutInterceptor` 加锁与断连检测、生产全局异常脱敏；Agent 鉴权重试与流式错误分类修复、断连最低配额扣减、`GET /models` 与 `PATCH /user/preference` 护栏加固；高德定位空列表兜底、`net_guard` DNS 缓存加锁与 monotonic、密钥备用池单事务原子增删与批量查询、`admin.py` `NULL` WHERE 与容错、`spatial_analysis` 改同步 `def`。
  - **前端与构建**：`main.ts` 动态导入 `autoLocationMark`（首屏入口包 −62.03 kB / −23.55 kB gzip），`vite.config.ts` 在 Vitest 下禁用 `vueDevTools()`；`useCesiumBasemapSwitcher.isCircuitOpen` 改 `ref` 并加 `validationSeq`，`useCesiumLayers` / `useCesiumBootstrap` 补清理与按栈消耗 token，`useCesiumInteractions` 鼠标移动 rAF 合帧，`gltfLoader` / `dataSourceLifecycle` / `comm.ts` 补空值与释放；`runtimeMapTokens` 失败不锁死且 `force:true` 不混入旧缓存；`ChatPanelContent` 同步置 `isLoading` 防双发、隔离配置刷新异常，`agentChatStream` 身份头隔离、CRLF/EOF flush 与释放 reader；OL/通用层多项清理与竞态守卫、补充 `cesium.drawMeasure.toast.coordsCopied`；清理未定义 CSS 变量与冗余 hex，UI 约定基线由 `606` 收紧至 `503`；新增 `test_audit_security_and_reliability.py`、`auditBugfixRegressions.test.ts` 并消除测试噪声告警。
- **清理 6 个无引用前端死文件与例行维护**：见 [实施日志](../LLM_record/26-12/2026-12-24/2026-12-24-cleanup-dead-files.md)。删除 `useCesiumFrameRate.ts`、`useCesiumBeautify.ts`、`actionCodec.ts`、`orientedShoot.ts`、`tifUtils.ts`、`tiffWorker.ts` 并同步 `frontend-structure.md`、`cesium-3d-effects.md`、`cesium-planar-route.md`；`frontend/package.json` 升级 `axios` 至 `^1.22.0`；`.github/traffic.json` 更新至 2026-12-20；`local_tiles_preset` 调整为「自定义瓦片」并叠加 `imagery_tianditu`；`TopBar.ts` 快捷定位 `51Area` 图层索引更新为 `12`。
- **暂存区 Code Review 修复（V3.7.46 审查）**：
  - `frontend/src/domains/common/data-import/components/GeorefStudio.ts`：`refreshEstimate` 的 `finally` 增加 `seq === this.estimateSeq` 守卫，防止过期请求提前清除新请求 loading 状态。
  - `frontend/src/domains/ol/data-import/raster/nonGeorefTiffLayer.ts`：引入 `activePngUrl` 跟踪当前活跃预览 Blob URL，在 `applyRasterNodata` 替换源及 `disposeResources` 卸载时正确释放旧 ObjectURL。
  - `backend/api/auth/routes.py`：`sync_email_avatar` 的 `not_found` 分支补齐 `fallback_avatar_url`，与全站 `_public_user_payload` 响应契约对齐。
  - `frontend/src/domains/common/basemap/definitions/{basemapPresets,category-recommended}.ts`：补齐 `local_tiles_preset.stack` 逗号空格并同步推荐表注释为 `[imagery_tianditu, local_tiles]`。
  - `Docs/Guide/project-structure.md`：补登 `2026-12-23`（2 篇）与 `2026-12-24`（4 篇）`LLM_record` 日志索引。

### V3.7.45 (2026-12-23) — 暂存区整批整合：下载非 200 熔断退额、全链路性能优化、AI 对话全栈升级与 UI 视觉优化（L2；本批暂存区整合为唯一版本）

> **版本归并说明**：HEAD（V3.7.44 `7aab00576`）之后暂存区的全部 82 个文件改动统一归并为唯一正式版本 **V3.7.45**；过程日志保留原文件名作追溯。本次暂存区 Code Review 与缺陷修复见 [V3.7.45 暂存区审查与版本归并日志](../LLM_record/26-12/2026-12-23/2026-12-23-v3745-staged-review-and-consolidation.md)。

- **底图下载非 200 状态码识别、快速熔断与全额退还配额**：见 [实施日志](../LLM_record/26-12/2026-12-20/2026-12-20-download-non200-error-and-refund.md)。`tile_engine.py` 新增 `TileFetchStats`、`TileDownloadUpstreamError`、日志 URL 敏感参数脱敏与中文错误原因汇总；种子瓦片命中 `401/403/418` 立即快速失败且不再重复抓取种子坐标；`download.py` 对 `downloaded_tiles <= 0` 禁止写出空白 GeoTIFF，清理临时文件并返回失败原因、全额退还预扣额度，部分失败附摘要提示；`MyDownloadTasks.vue` 展示失败任务原因；新增 `backend/tests/test_download_non200_error.py`。
- **前后端全链路性能优化（fast-anything）**：见 [实施日志](../LLM_record/26-12/2026-12-21/2026-12-21-fast-anything-perf-optimization.md)。后端向量化 `spatial/utils.py` 批量重投影、`aggregation.py` 方形网格 numpy 分桶与六边形批量 `STRtree` 统计、`fishnet.py` 直出 GeoJSON 字典、`crs_service.py` bounded LRU 缓存（返回拷贝隔离）；前端优化 `planar-route/utils/wayLine/path.ts` 多边形可见图与线段缓存、`valueUtils.ts` 类型推断与拍平、`amap/clip.ts` Liang-Barsky/Sutherland-Hodgman 裁剪与 AABB 快路径、`portrayal/resolve.ts` 唯一值 `WeakMap` 索引；`basemapPresets.ts` 迁入 `common/basemap/definitions/`（`custom_China_Blender_preset_2` 注记切 `Omap_label`）并同步引用；新增 `test_spatial_performance_parity.py` 与 `planarRouteParity.test.ts`。
- **仓库审计修复与构建/统计口径**：见 [实施日志](../LLM_record/26-12/2026-12-21/2026-12-21-repo-audit-bugfixes.md)。`backend/api/auth/db.py` 连接存活探测由 `SELECT 1` 改为 `SELECT name FROM sqlite_master LIMIT 1`（适配 SQLite 3.45+ 检出损坏头）；`backend/pyproject.toml` 拆分 `dev` 依赖组、`deploy/Dockerfile` 切为 `uv sync --no-cache --no-dev`；`frontend/public/min-enhanced.js` 保持 `hashMode: true` 并同步 `analyticsHashMode.test.ts`；`multiCrsImport.test.ts` 显式隔离测试语言环境；`.github/traffic.json` 更新至 2026-12-19。
- **落地页 MOTE 3D 星球沙盒入口**：见 [实施日志](../LLM_record/26-12/2026-12-22/2026-12-22-landing-mote-planet-entry.md)。新增纯静态沙盒 `frontend/public/play/mote/index.html` 并在 `LandingView.{ts,vue}` 与 `locales/core/{zh-CN,en-US}.ts` 挂接页脚入口图标。
- **AI 对话全栈优化、多会话抽屉、ReadTimeout 健壮性与 UI 恢复**：见 [全栈优化](../LLM_record/26-12/2026-12-23/2026-12-23-agent-chat-fullstack-optimization.md)、[ReadTimeout 排查](../LLM_record/26-12/2026-12-23/2026-12-23-agent-stream-readtimeout-fix.md)、[回复 UI 与自动滚动](../LLM_record/26-12/2026-12-23/2026-12-23-chat-reply-ui-and-autoscroll.md)、[Markdown 样式恢复](../LLM_record/26-12/2026-12-23/2026-12-23-restore-chat-markdown-styles.md)、[双击确认与胶囊恢复](../LLM_record/26-12/2026-12-23/2026-12-23-chat-confirm-and-hero-chips-restore.md)。后端复用长连接池（`keepalive_expiry=60s`）、端点探测与模型列表内存缓存（支持 `?refresh=true`）、`system_config` 代际缓存、`_iter_upstream_chat_events` 单趟结构化事件、`httpx.ReadTimeout` 不触发整轮重试、流式首帧 `: connected`、`message` 放宽至 8000 / `history` 30、IP 定位跳过私网并收紧超时；前端新增 `ChatSessionDrawer.{ts,vue}`、RAF 合帧流式写入、确定性粘底滚动、逻辑回合分组、编辑重发/错误一键重试、402 `isQuotaExceeded` 区分、预算式上下文窗口、代码块复制按钮修复、清空/删除双击 toast 确认与空态 Hero 居中胶囊恢复；补充中英 `search-shell.ts` 与 `test_agent_performance.py`、`chatEnhancements.test.ts`。
- **通用对话框视觉升级**：见 [实施日志](../LLM_record/26-12/2026-12-23/2026-12-23-ui-dialog-visual-upgrade.md)。`UiDialog.{ts,vue}` 支持 `subtitle`/`tone`/`layer`/`#icon` 语义插槽，`UiConfirmHost.{ts,vue}` 升级 `modal-high` 与语气图标；`Scripts/ui-conventions-baseline.json` 硬编码色值基线由 `703` 收紧至 `606`。
- **暂存区 Code Review 修复（V3.7.45 审查）**：
  - `backend/api/spatial/utils.py`：`_collect_xy_recursive` 增加有限数值类型校验（排除 `bool`/`str`/`None`），防止单条畸形坐标 Feature 打挂整批重投影；新增 `test_reproject_features_non_numeric_coords_fallback_isolated`。
  - `backend/api/spatial/operations/aggregation.py`：方形网格向量化分桶补充对称上界 1-ULP 修正（`over_x` / `over_y`），防止极端浮点舍入误丢点。
  - `backend/api/agent_chat/routes.py`：`get_available_models` 缓存写入条件增加 `and not use_default_ai`，防止默认 AI 模型列表污染全局平台回退缓存；新增 `test_default_ai_models_do_not_overwrite_platform_cache`。
  - 同步 `Docs/Architecture/basemap-catalog-redesign.md` 与 `basemap-source-system.md` 中 `basemapPresets.ts` 迁移路径，修正 `ChatPanelContent.ts` 顶部过期的 `confirm()` 注释。

### V3.7.44 (2026-12-20) — 暂存区整批整合：僵尸用户双侧协同验证、移动端图层切换器骨架修复与 Code Review 修复（L2；本批暂存区整合为唯一版本）

> **版本归并说明**：HEAD（V3.7.43 `d4c310b52`）之后暂存区的整批改动统一归并为唯一正式版本 **V3.7.44**；过程日志保留原文件名作追溯。本次暂存区 Code Review 与缺陷修复见 [V3.7.44 暂存区审查与版本归并日志](../LLM_record/26-12/2026-12-20/2026-12-20-v3744-staged-review-and-consolidation.md)。

- **僵尸用户前后端协同判定与可关闭验证弹窗**：见 [实施日志](../LLM_record/26-12/2026-12-19/2026-12-19-presence-dual-idle-verification.md)。
  - **后端状态机与公开配置**：`backend/config/public.py` 的 `build_public_config()` 新增 `presence: { idle_challenge_seconds, challenge_timeout_seconds }`（复用既有 L1 配置键，无新增 env key）；`backend/api/realtime_stats.py` 新增 `_client_activity` 记录前端真实交互，升级空闲基线为 `max(last_api, last_client_activity, created_at)` 并区分 `source`（`backend_idle` / `frontend_idle`）；`/api/statistics/presence/ping` 支持上报前端活跃信息与高优 `client_idle: true`（不受后台业务 API 取消）；`/api/statistics/presence/verify` 支持 `turnstile`（默认）/ `frontend_activity`（仅用于 `backend_idle` 静默确认）/ `user_dismiss`（即使 `verifying=True` 仍可立即解除）；`snapshot_debug()` 补充 `client_activity_age_seconds` 与挑战 `source`；`deploy/.env` 将 `PRESENCE_IDLE_CHALLENGE_SECONDS` 由 `1800` 对齐默认 `300`。
  - **前端追踪与逃生通道**：新增 `useUserActivity.ts`（监听 `pointerdown`/`click`/`keydown`/`wheel`/`touchstart`/`hashchange`/`popstate` 并以非侵入式 `location.href` 增量比对捕获 `history.replaceState`，不劫持 `replaceState` 避免与 51.la 统计冲突）；`useRealtimeStats.ts` 同步公开配置阈值、ping 附带活跃快照、每 5s 检查前端空闲并高优触发 `frontend_idle`、对 `backend_idle` 在前端活跃时自动确认不弹窗；`PresenceVerificationModal.{vue,ts}` 启用右上角关闭钮与 Esc 关闭、新增次按钮「我仍在操作（关闭继续）」（触屏 ≥44px），在 Turnstile 等待中仍可立即解除并用 `attemptSeq` 屏蔽迟到响应；同步 `zh-CN`/`en-US` `account.ts` 文案。
- **移动端图层切换器（`.layer-switcher`）展开纯绿块与骨架屏失效修复**：见 [实施日志](../LLM_record/26-12/2026-12-20/2026-12-20-layer-switcher-mobile-expand-skeleton-fix.md)。`LayerControlPanel.ts` 抽取 `loadLocationSearchModule()` / `preloadLocationSearch()`（在折叠胶囊 `pointerdown` 与点击展开时立即预加载），将 `togglePanelCollapse()` 由单次 `rAF + setTimeout(0)` 改为等待连续两帧 `rAF` + 分片就绪（1200ms 超时兜底）并用 `expandSeq` 防护快速折叠/卸载；`LayerControlPanel.vue` 在 `.is-expanding` 过渡态临时关闭 `backdrop-filter`，对齐移动端三段骨架高度（`34/33/40px`）与窄屏宽度弹性，为 `LocationSearch` 超时兜底提供单行白底 `.async-skeleton` 样式，并将 `#basemap-select-dropdown` 由 `v-show` 改为 `v-if` 减少展开瞬间 DOM 构建开销；新增 `tests/ui/layerControlPanelExpandSkeleton.test.ts`。
- **暂存区 Code Review 修复（V3.7.44 审查）**：
  - `backend/api/realtime_stats.py`：`get_challenge_source()` 增加 `(user_id, client_id)` 归属校验并在 `statistics_presence_verify` 传入，防止越权探知他人挑战来源；`statistics_presence_ping` 增加 `idle_within_window` 守卫，陈旧/异常的 `client_has_activity=True` + `client_idle_seconds >= 阈值` 不再误取消 `backend_idle` 挑战；`_parse_presence_beacon` 改用 `math.isfinite(val) and val >= 0`。
  - `frontend/src/domains/common/user/composables/useRealtimeStats.ts`：`_sendPresencePingOnce` 返回 `Promise<boolean>`，前端主动触发 `client_idle: true` 请求遇瞬时网络失败时复位 `_idleReportedSeq = -1`，下个 5s 周期自动重试。
  - `frontend/src/domains/common/user/components/PresenceVerificationModal.ts`：`handleDismiss()` 增加 `|| success.value` 提前返回，避免在验证成功 700ms 提示期内点击关闭多余请求 `user_dismiss`。
  - 扩充 `backend/tests/test_online_presence.py`（越权不泄露来源 + 陈旧 `client_has_activity` 不取消挑战）与 `frontend/tests/auth/presenceActivity.test.ts`（`frontend_idle` 瞬时失败自动重试）。
- **其他**：`.github/traffic.json` 更新至 2026-12-16 例行流量统计快照；`Docs/Guide/project-structure.md` 补登 `2026-12-19-presence-dual-idle-verification.md` 与 `2026-12-20-v3744-staged-review-and-consolidation.md`。

### V3.7.43 (2026-12-19) — 暂存区整批整合：落地页版本徽章与多坐标系功能卡、英文 i18n 补全、游客偏好 403、切 3D 相机贴脸修复与全面评审（L2；本批暂存区整合为唯一版本）

> **版本归并说明**：HEAD（V3.7.42 `d0a4fedc6`）之后暂存区的整批改动（落地页首屏版本徽章与第 13 张多坐标系功能卡、英文界面残留中文与游客偏好 403 修复、切 3D 相机贴脸修复、V3.7.42 批次全面评审修复及后续补审修复）统一归并为唯一正式版本 **V3.7.43**；过程日志保留原文件名作追溯。本次暂存区 Code Review、补充缺陷修复与版本归并见 [V3.7.43 暂存区审查与版本归并日志](../LLM_record/26-12/2026-12-19/2026-12-19-v3743-staged-review-and-consolidation.md)。

- **落地页首屏版本徽章与多坐标系功能卡**：`config/appVersion.ts` 新增 `readUrlAppVersion()` / `isFallbackVersion()`——URL 根 search `?v=` 作为候选来源，与缓存 / Worker / 远端 README 同走「只更新不回退」闸门，退化值 `V0.0.0` 不展示；Hero eyebrow 胶囊内嵌版本徽章（页脚「已迭代至」同源）。核心功能 12 → 13 卡：末尾新增「多坐标系支持」通栏宽卡（3 列 21 格 / 2 列 16 格恰好铺满，带能力标签行），≤1024px 的末卡跨列复位规则随之移除。见 [实施日志](../LLM_record/26-12/2026-12-19/2026-12-19-landing-hero-version-and-multi-crs-feature.md)。
- **英文 i18n 补全 / 游客偏好 403 / 切 3D 相机贴脸修复 + V3.7.42 批次全面评审**：见 [实施日志](../LLM_record/26-12/2026-12-19/2026-12-19-en-i18n-guest-403-3d-mirror-framing-and-v3742-review.md)。
  - **英文界面残留中文**：地名搜索框 placeholder / 提交按钮 / 服务源标签与说明接通 `search.*`；2D 图层面板约 40 处 `title` / `aria-label` / 占位符 / 右键菜单文案接入 `layer.*` 中英键；3D 地形选项 / overlay 标签 / 官方底图前缀接入 `layer.*`（**底图目录名称保持中文定义层动态维护，不做英文同步**，避免随 285+ 预设与 307 条定义膨胀维护成本与包体）；AI 欢迎语带 `isWelcome` 标记并在语言切换时重建全部会话（历史消息回退中英特征短语判定）；HTTP 拦截器 / `httpStatusMap` 英文状态描述 + core `apiErrors.*`（含 `ACCOUNT_REQUIRED` 等结构化错误码本地化），非原生 CRS 确认卡片正文与基准警告接入 core `common.importCrs*`。
  - **游客偏好 403**：`useUserPreferencesStore` 新增 `canSyncPreferencesRemotely()`（仅登录账号），游客 / 未登录偏好只存本机——`loadPreferences` 不再用远端默认值覆盖本机，`savePreferences` / `setLanguagePreference` 不再发账号级 `POST /auth/preferences`；登录后的语言回写改为 `silent: true` 后台静默。
  - **切 3D 贴脸（z=80.04）**：新增 `viewScale/mirrorFraming.ts`——按 Cesium 视口长边 60° 视场角推真实垂直视场角参与镜像换算，并施加 1000 m 最小取景跨度下限（低于下限时清掉尺度校正目标，避免把相机拉回贴脸距离）；顶栏 2D→3D 跳转同口径；3D→2D 解析回退同步使用真实视场角。
  - **评审修复（后端 CRS P0/P1）**：`/api/geo/raster/reproject` 上传内容强制 GeoTIFF（TIFF 魔数嗅探 + `open(driver="GTiff")`，VRT/WMS 等引用本地文件或外部 URL 的格式一律 400）；`RasterioError` 映射 400 且不回显内部路径；声明超限的 `Content-Length` 在 ASGI 中间件层直接 413；重投影并发 `BoundedSemaphore(2)`、输出像元上限收紧到 16M；`proj4` 补齐 EPSG 数据库 Helmert 基准转换（如 HK80 `+towgs84`，客户端与服务端栅格结果一致）；`datumWarning` 识别全零 `TOWGS84` 占位与裸 PROJ 串；调色板色表与内部掩膜随重投影保留；新增 `tests/test_crs_endpoints.py` 与 12+ 服务级用例。
  - **评审修复（Cesium 域）**：后端重投影请求补 `Content-Type: null`（FormData 不再被 JSON 序列化）并读 `response.data` / `X-Datum-Warning`（此前该功能恒返回 null 属死代码）；后端失败时投影坐标系直接报错、仅地理坐标系允许包围盒近似；`frameRectangle` 对全球范围（球心在地心）回退矩形适配；`flyToBoundingSphere` 纳入导入相机延迟契约（提交后才定位）；纯模型实体回退 `viewer.flyTo`、向下挤出按 min/max 绝对高度采样；`detectCRS` 遇 user-defined 投影码不再误判为地理坐标系。
  - **评审修复（导入管线 / 前端 CRS 引擎）**：拖拽目录（FileSystemEntry）在大文件确认前只读 `entry.file()` 元数据测体积（`measureUploadPayload`），不再先读完/解压再询问；大文件高危档只看最大单文件（大量小文件仅警告）；`GlobalLoading` 待确认卡片移出 `aria-busy` 并聚焦主按钮 + Esc 跳过，卡片标点/配色改用文案与主题令牌；批量导入中被跳过的数据集单列「跳过」不再计入失败；CRS 确认按钮文案改为「跳过此数据集」；歧义 GeoJSON 与 SHP 一致阻断并提示手动指定；WKT 顶层 AUTHORITY / WKT2 `ID` 只认最外层 CRS 节点；UTM by-name 兼容 `UTM zone 48N` / `UTM_Zone_48S`；`CRS:84` / `EPSG:900913/102100/102113` 归一并视为原生；`+proj=` 源串不再被整体大写；后端 CRS 解析瞬时失败不再整会话缓存；上传徽标改为「≥50 MB 提醒」并清理死键。
  - **补审修复（图层树 + 共享 UI、属性表 + 二维域、遗留 P3）**：`useLandingGithubAndVersion` 拆分 `remoteVersion`（单调可缓存）与只读 `urlVersion`，修复 URL `?v=` 候选被后续缓存/README 降回且被写入 localStorage；DMS 坐标粘贴不再吞下一个坐标的方向词；`LayerPropertiesDialog` 全量 i18n（`layer.properties.*`）；8 处触屏目标补齐 40px；样式模板标签改用 `portrayal.*`；`forgePillLabel` 圆角半径钳制；共享资源计数含嵌套文件；折叠上传卡仅文件拖入展开；落地页 Cesium 版本 `1.132` → `1.146`。二维域：文件夹/ZIP/KMZ 不再重复弹大文件确认（由 dispatch 统一确认）；取消导入不再报失败；GeoTIFF GeoKeys 优先取有效投影码并避免 `getView()` 挂起；CRS 来源标签本地化、KML `srsName` 记为 declared；只读属性表双击恢复缩放、窗口按钮双击不冒泡；`LocationSearch` 占位/服务源改为 own computed 字段修复「搜索占位消失」。遗留 P3：分类栅格重采样（非 8 位整型多波段改最近邻）、`# @crs=`/`# @srid=` 头不再写入要素属性、SHP `.prj` 权威码失败先回退本地 WKT、overlay 输入对不可渲染类型/后台任务 `INPUT_INVALID` 拒绝。
  - **文档**：README「特色」表新增「多坐标系支持」条目并在「按意图检索」补多坐标系架构文档链接；底图目录名称保持中文动态维护（不做英文同步）。
- **暂存区复审修复（V3.7.43 审查）**：`canSyncPreferencesRemotely()` / `isGuestSession()` 改为按 `role` 与非空 `guest_uid` 判定游客（后端账号 payload 恒带 `guest_uid: ""`，原 `=== undefined` 判据会让登录账号被误判为游客而完全停止远端偏好同步），并补 `guestSessionDetection.test.ts`；WKT 顶层 AUTHORITY / `ID` 扫描器加入引号状态机并修复括号深度提前结束，名称 / `REMARK` 引号内伪 `ID["EPSG",...]` 不再误判；CSV/TXT 歧义平面坐标与 GeoJSON / SHP 一致阻断并提示手动指定；`measureUploadPayload` 支持 `{ name, content/file }` 包装对象且单条目 `entry.file()` 失败不中断整体测量；`reproject_geotiff_bytes` 内部掩膜目标数组改零初始化，整型 0 为真实值时把掩膜写回输出 GeoTIFF（不再静默丢弃）；GeoTIFF 旧句柄关闭容错；裸数字 `900913/102100/102113` 归一 `EPSG:3857`；准备阶段错误优先保留详细 `message` 不再被通用 `userMessage` 覆盖；3D GeoTIFF 后端重投影前始终在加载遮罩确认一次（含手动指定源坐标系）；导入进度统一按输入文件字节上报并显示 `B/KB/MB/GB` 文件单位（栅格预览/范围采样、矢量要素转换、数据集批量解析、3D Tiles 解压等全部改为字节口径，非字节计数不再渲染裸数字）；同步修复 `vectorImportPipeline` CSV/WKT 歧义坐标只告警遗留项。配套新增 / 扩充前后端回归用例。

### V3.7.42 (2026-12-19) — 暂存区整批整合：多坐标系导入规范化、大文件确认与 UI 重构（L2；本批暂存区整合为唯一版本）

> **版本归并说明**：HEAD（V3.7.41）之后暂存区的多次提交整批（多坐标系导入、大文件遮罩确认、属性表 UI 修复及相关重构）统一归并为唯一正式版本 **V3.7.42**；过程日志保留原文件名作追溯。本次审查见 [V3.7.42 暂存区审查与版本归并日志](../LLM_record/26-12/2026-12-19/2026-12-19-v3742-staged-review-and-consolidation.md)。

- **多坐标系识别与规范化**：后端新增 `core/crs_service.py` + `api/crs.py`，纯本地 pyproj/rasterio（无外网）提供 `POST /api/geo/crs/resolve`（EPSG/URN/WKT1/WKT2/ESRI PRJ/`+proj=`）与 `POST /api/geo/raster/reproject`（GeoTIFF→EPSG:4326/3857，输出尺寸与 100 MB 上传上限护栏），`/proxy/epsg` 优先本地库；前端 `crs-engine` / `crsPresets` / `crsUtils` 重写（西安 80、北京 54、CGCS2000 高斯-克吕格、UTM、地方系，WKT 别名注册到 OL，`SRID=`/`# @crs=` 头），SHP/GeoJSON/KML/GeoTIFF/表格各加载器统一走重投影；非 4326/3857 数据导入前在 `GlobalLoading` 遮罩确认（`crsConfirm.ts`），并给出七参数缺失的基准偏差提示；GeoTIFF `detectCRS` 返回规范 `EPSG:xxxx`。
- **大文件导入确认**：新增 `largeFileConfirm.ts`，≥50 MB 警告、≥200 MB 高危，沿用 `waitForInput({ display: 'overlay' })` 暂停并支持取消；拖拽目录解平后补测体积。
- **属性表与 UI 修复/重构**：修复 `@lucide/vue` 图标被旧 `fill/stroke` CSS 破坏、列宽拖拽热区被裁剪、最小化后缩放锚点仍可交互、单击误入编辑（改双击）、操作列固定、字段面板高度/滚动、触控 40px 热区与 `readonly` 工具栏；`useAttrStore.setFieldAlias` 允许清空别名；新增 `AccordionCard` 原语并重构 TOC 样式页、上传/共享区、地图下载面板与图层控制面板；`GlobalLoading` 增加 CRS/大文件确认卡片。
- **制图与相机**：符号模板重设计（净面/斜纹/网格、默认描边 1 / 填充 0.72）、6 套制图字体随机、标注默认模板随机预设；新增 `blenderFrameCamera.ts`（Blender Numpad `.` 风格取景）并接入路线渲染、绘制句柄、图层与远程服务适配。
- **本批 Code Review 修复**：CRS 解析/GeoTIFF 重投影接口改用 `run_in_threadpool`，避免 CPU 密集计算冻结事件循环；校准因符号默认值/模板重设计失效的 `tests/portrayal/*` 回归断言与 Canvas 桩（12 例）；结构树补登记 `AccordionCard` 与 `blenderFrameCamera`。
- **已知遗留**：`tests/config/analyticsHashMode.test.ts` 在 HEAD 即失败（`public/min-enhanced.js` `hashMode: true` 与注释/测试冲突），待用户裁决统计口径。

### V3.7.41 (2026-12-18) — 暂存区整批整合：Bug 与历史遗留问题集中审计修复（L2；本批暂存区整合为唯一版本）

> **版本归并说明**：按用户本次明确指令，HEAD（V3.7.40 `6c61887c9`）之后暂存区的整批改动（Bug 与历史遗留问题审计修复，过程日志 `2026-12-18-bug-and-legacy-audit-fixes.md` 记录 39 项）统一归并为唯一正式版本 **V3.7.41**。过程日志保留原文件名作追溯，正式版本号一律以根 README 为准；本次暂存区 Code Review、补充缺陷修复与版本归并见 [V3.7.41 暂存区审查与版本归并日志](../LLM_record/26-12/2026-12-18/2026-12-18-v3741-staged-review-and-consolidation.md)。

- **后端缺陷与安全修复**：Agent 配置 `temperature` / `top_p` 显式 `0.0` 不再被折叠为默认值（`routes.py` / `db.py`）；统一 `HTTPException` 处理器透传 `Retry-After` 等响应头；旧版 username 登录分支接入失败计数与成功清零的节流；游客 token 在 sessions 行落库失败时不再签发（503 `AUTH_DB_UNAVAILABLE`）；下载任务启动前取消退还预扣配额；OAuth 绑定 ticket 携带签名 state 的用户名并与当前会话校验，堵账号接管；游客 TTL / 签发限频 / 保留期改走 L2 `get_effective_int`（保留期默认对齐 catalog 7 天）；SSRF 域名 DNS 解析复判（fail-closed，异步线程池执行不阻塞事件循环）与 CGNAT / 非全局 IP 拦截；空间分析接口要求登录/游客身份（不消耗配额）；个人 Key 代理端点 SSRF 护栏（私网/DNS/https 生效，不套平台 override 主机白名单）、webhook 非 ASCII 比较、realtime 统计线程化、historical_imagery 代际守卫、`check_app_import` 保护 `domains` 第一方包；配置默认值按 catalog 权威口径统一（`AGENT_MAX_TOKENS` 默认 65536、`PRESENCE_IDLE_CHALLENGE_SECONDS` 默认 300，`.env` 显式覆盖保留）。配套新增与扩充后端回归测试。日志：[Bug 与历史遗留问题审计及集中修复](../LLM_record/26-12/2026-12-18/2026-12-18-bug-and-legacy-audit-fixes.md)。
- **前端缺陷与状态一致性修复**：axios 拦截器细分 401 语义（会话失效 vs 凭证校验失败 vs 游客权限不足），原生 fetch 流式聊天 401 同步接入；额度快照缓存登录/登出失效、会话体检静默化；偏好加载不再覆盖请求期间的用户语言切换；分享模式 query-only 导航触发游客注入；移动端 TouchList 类数组真机缩放锁修复与双指豁免收紧；Agent 坐标 `null`/空白校验；个人 Key 保存「先落库再切换状态」并补 `draft-then-commit` 已提交代理 override 快照；飞行 HUD 状态回调；罗盘 TOC / 高程网格透明度回写；概览图天地图 tk 轮换同步、重绘幽灵路线与双击缩放恢复、ShallowWater 双重 dispose、天空 Stage 清理；data-import 编码/CRS 解析回归；坐标格式 `format_1/format_2` 保留符号与越界输入拒绝（不再静默镜像）；`hashMode=false` 修复 51.la PV 虚增；`.env.example` 应急游客示例与代码默认对齐为 `0`。配套新增与扩充前端回归测试。

### V3.7.40 (2026-12-17) — 暂存区批量整合：本地 Docker AI 网关、移动端缩放锁、三维模块加载进度与人物漫游修复、地名搜索折叠/高德默认/UI 重构（L2；本批暂存区整合为唯一版本）

> **版本归并说明**：按用户本次明确指令，HEAD（V3.7.39）之后暂存区的整批改动（原过程编号 V3.7.40 本地 Docker AI 宿主网关联调、V3.7.41 移动端整页缩放锁、V3.7.42 三维模块资源加载进度遮罩与人物漫游碰撞/朝向姿态修复、V3.7.43 地名搜索选中自动折叠、V3.7.44 地名搜索默认高德 API 与 UI 现代化改造）统一归并为唯一正式版本 **V3.7.40**。各过程日志保留原文件名作追溯，正式版本号一律以根 README 为准；暂存区 Code Review 与版本归并见 [V3.7.40 暂存区审查与版本归并日志](../LLM_record/26-12/2026-12-17/2026-12-17-v3740-staged-review-and-consolidation.md)。

- **本地 Docker AI 助手宿主网关联调（原过程 V3.7.40）**：`deploy/.env.local` 开启 `AGENT_ALLOW_INSECURE_BASE_URL=true` 并注明 Docker 容器内 `127.0.0.1` 指向自身、宿主网关应写 `http://host.docker.internal:3425/v1`；`backend/core/net_guard.py` 将 `host.docker.internal` 纳入 `LOCAL_HOSTNAMES`（仅影响「http 明文仅限回环」判定，生产 `.env` 保持 `AGENT_ALLOW_INSECURE_BASE_URL=false` 与 https/私网/白名单护栏）；新增 `backend/tests/test_net_guard.py`（回环识别、大小写/尾点归一、外部域名不误放行）。日志：[本地 Docker AI 宿主网关联调修复](../LLM_record/26-12/2026-12-17/2026-12-17-local-docker-ai-host-gateway-fix.md)。
- **移动端整页缩放锁（原过程 V3.7.41）**：`frontend/index.html` viewport 固定 `initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover`；新增 `frontend/src/utils/mobileViewportLock.ts`（仅 `(pointer: coarse)` 安装，非被动 `touchstart/touchmove/touchend` 拦截双击与双指整页缩放，并以 `gesturestart/gesturechange` 兜底 iOS Safari；地图画布与表单控件豁免、单指滚动不拦截），`main.ts` 在应用挂载前安装一次；新增 `frontend/tests/ui/mobileViewportLock.test.ts`。日志：[移动端整页缩放锁](../LLM_record/26-12/2026-12-17/2026-12-17-mobile-page-zoom-lock.md)。
- **三维模块资源加载进度遮罩（原过程 V3.7.42 前半）**：新增 `frontend/src/domains/cesium/utils/moduleResourceLoader.ts`（复用 `cloud/lib/assetFetch.ts`，提供 `createModuleLoadingSession` 与 `fetchBlobUrlWithProgress`），把风场 `wind_globe.json`、人物漫游（Rapier3D + `UAL1_Standard.glb`）、路线漫游（`drone.glb` + 高程采样）、面状航线（远端 KMZ + 飞行模型，并修正失效路径 `./model/CesiumDrone.gltf` → `./glb/drone.glb`）与流体淹没接入全局 HUD 实时字节/阶段进度、owner 隔离与可取消生命周期；新增 `frontend/tests/cesium/moduleResourceLoader.test.ts`。
- **人物漫游碰撞与朝向/动画修复（原过程 V3.7.42 后半）**：`usePlayerController.ts` 移除每帧 +5 m 强制拉回，改为 -3 m 防穿地兜底并同步 `computedGrounded()` 与 `terrainProviderChanged` 动态碰撞网格（真实地形 1 km×1 km / 椭球面 2 km×2 km，清洗非有限高程）；`PhysicsSystem.terrainToTriMesh` 索引翻转为 Rapier +Y 法线；`frame.ts` 修正 `Matrix3.fromArray` 列主序与 `facingOffset` 方向；`playerDefaults.ts` / `playerController.ts` 修正朝向角与相机 `theta`、按相机朝向初始化 yaw；`AnimationSystem.ts` 将 `animateWhilePaused` 提升到 `activeAnimations` 集合层并改为单活跃 `activeRuntime` 替换、动画切换不再泄漏或误删；新增 `frontend/tests/cesium/playerControllerFixes.test.ts`。日志：[三维模块资源加载进度遮罩与人物漫游碰撞/朝向姿态修复](../LLM_record/26-12/2026-12-17/2026-12-17-cesium-module-loading-and-player-roam-fix.md)。
- **地名搜索折叠、默认高德与 UI 重构（原过程 V3.7.43 + V3.7.44）**：`LocationSearch` 默认搜索源改为高德（`amap`，海外 `nominatim`），`LayerControlPanel` 新增 `defaultSearchService` 透传并置首「高德（推荐）」；选中任一结果后自动折叠剩余结果并移出搜索框焦点、保留关键词与本地结果缓存，再次聚焦/点击搜索框无感重展（零网络请求、零二次扣费）；补充一键清空 `×`、`Esc` 收起、捕获阶段 `pointerdown`/`focusin` 全局外部收起与手动折叠按钮；搜索条拆为清空 + 服务源胶囊（含简介与勾选菜单）+ 搜索执行钮，结果区收敛为单张去描边分层投影白卡 `.search-results-card`（消除 9 处硬编码 hex，`Scripts/ui-conventions-baseline.json` 712→703）；`zh-CN` / `en-US` 补 `clearKeywords` / `providerMenuTitle` / `switchProvider` / `collapseResults` / `emptyHint` / `resultCount` / `copyIdShort`；`frontend/tests/ol/locationSearchCollapse.test.ts` 扩至 8 项。日志：[地名搜索选中结果自动折叠与再聚焦展开](../LLM_record/26-12/2026-12-17/2026-12-17-location-search-auto-collapse.md)、[地名搜索默认高德 API 同步、全局失焦收起与 UI 现代化改造](../LLM_record/26-12/2026-12-17/2026-12-17-location-search-amap-default-and-ui-redesign.md)。
- **暂存区 Code Review 修复（本次审查）**：① `moduleResourceLoader` 引入 owner 会话令牌，同 owner 新会话接管后旧会话不再关闭新遮罩、不再写入过期进度；② `usePlayerController.startPlayer` 增加加载期重入守卫，避免双触发并发下载与初始化；③ `playerController.destroy` 在 Viewer 已销毁时容错，`init` 清理异常不再掩盖取消原因，`loadAndConfigurePlayerModel` 就绪失败/取消时移除已挂入场景的模型；④ `AnimationSystem` 主动切换动画先解绑 runtime 再 remove，避免 `animationRemoved` 被误判为一次性动画自然播完而触发嵌套切换；⑤ `LocationSearch` 增加检索代次，清空/新检索后丢弃过期响应且不提前复位新请求 `loading`；⑥ `firstPersonFlyController.startFly` 加载期重入守卫与取消瞬间 Blob URL 释放；⑦ `mobileViewportLock` 补 iOS `gesturestart`/`gesturechange` 拦截；⑧ `deploy/.env` 在线僵尸检测空闲阈值 `PRESENCE_IDLE_CHALLENGE_SECONDS` 300→1800 并同步安全架构文档，`deploy/.env.local` 补文件尾换行。
- **回归**：前端全量 `101 files / 777 tests` 通过，`vue-tsc --noEmit` 与 ESLint 零错误；后端 `backend/tests/test_net_guard.py` 通过；门禁 CheckStructureTree / CheckConfigRegistry / CheckDocumentation / CheckDomainDeps / CheckUiConventions / CheckVersionConsistency / CheckVueParadigm 全绿（待用户实机验收 WebGL/Rapier 漫游、移动端触屏与浏览器视觉）。

### V3.7.39 (2026-12-17) — 历史遗留清理 + Turnstile 入口收敛/发码内嵌门禁 + HF 版本号修复 + 在线僵尸检测与验证可靠性（L2；本批暂存区整合为唯一版本）

> **版本归并说明**：按用户本次明确指令，HEAD（V3.7.38）之后暂存区的整批改动（原过程编号 V3.7.39 历史遗留清理、V3.7.40 Turnstile/在线僵尸检测/HF 版本号与内嵌门禁、V3.7.41 僵尸验证可靠性修复）统一归并为唯一正式版本 **V3.7.39**。各过程日志保留原文件名作追溯，正式版本号一律以根 README 为准；暂存区 Code Review 与版本归并见 [V3.7.39 暂存区审查与版本归并日志](../LLM_record/26-12/2026-12-17/2026-12-17-v3739-staged-review-and-consolidation.md)，后续修复过程见 [HF 版本号修复与 Turnstile 内嵌门禁](../LLM_record/26-12/2026-12-17/2026-12-17-v3740-hf-version-and-turnstile-inline.md) 与 [僵尸验证成功率修复](../LLM_record/26-12/2026-12-17/2026-12-17-v3741-presence-verify-reliability.md)。

**历史遗留清理（原过程 V3.7.39）**：

- **体积云测试断言对齐**：`cloudQualityPresets.ts` 的 `smooth.layer0Coverage` / `balanced.layer1Coverage` 为 `0.20`（用户主动优化的观感参数），`cloudRenderBudget.test.ts` 仍断言 V3.7.35 的 `0.28` 导致 HEAD 固定 1 项失败；保留预设值不变，将断言改为 `0.2` 并加注释说明勿改回。
- **贴地模块导出收敛**：删除 `loaders/utils.ts` 中只剩测试引用的死导出 `forceDataSourceClampToGround`（策略实际调用 `forceEntityClampToGround`），`renderingRegressions.test.ts` 改为逐 Entity 断言 `forceEntityClampToGround`；`isTerrainEnabled` 函数体移入 `terrainReadiness.ts` 并改为模块内非导出，`terrainClampService.ts` 改经 `isTerrainReady(viewer, Cesium)` 判定，对外语义不变。
- **底图目录 i18n**：`zh-CN/ui.ts` 与 `en-US/ui.ts` 新增 `basemapCatalog` 命名空间（搜索占位、清空、无匹配、代理标记提示、仅二维、输入 URL、官方影像服务、自定义 URL 占位、WMS/WMTS 图层、枚举中、分类与坐标系标签），`CesiumToolPanel.vue`、`LayerControlPanel.{vue,ts}`、`useBasemapCatalogUi.ts` 全部改走 `t()`，中英文案同步。
- **死代码与重复实现清理**：删除无引用前端文件 `dataImport/importUtils.ts`、`cesium/composables/index.ts`、`planar-route/utils/map.ts`、`workers/shpWorker.ts`、`providers/terrain/util.ts`、`api/backend/routing.ts`、`api/backend/weather.ts`；删除死导出/死函数 `CESIUM_CSS_URL`、`decodeActionGroupsFromWaypoint` 别名、`applyEntityListOpacity`/`createStyleDocument`/`applyCesiumEntityPresentation`/`invalidateVectorColorSnapshots` 在 `dataSourceDisplay.ts` 的未用导入与 `VectorStylePatch`/`applyVectorDataSourceStyle`/`setVectorLabelVisible`、`geoTiffUtils.readGdalNoData` 转发导出、`httpStatusMap` 的 `classifyHttpStatus`/`isClientError`/`isServerError`/`isRetryable`、`useRouteCalc` 的 `calculateRouteDuration`/`formatRouteDuration`、`api/backend/location.ts` 的 `apiGeocode`/`apiSearchSuggest`/`apiGetLocationFromIP`、`api/backend/admin.ts` 6 个未用访问事件包装、`useCesiumLayers` 的 `backendBaseUrl` 兼容参数、OL 侧已废弃的 `queryRasterValueAtCoordinateRef`；后端删除 `coord_transform` 的 BD-09 互转 4 函数、`realtime_stats` 的 `HEARTBEAT_INTERVAL_SECONDS` 与 `consume_stream_ticket` 兼容包装、`time_utils.get_local_now_str`（新增统一 `iso_now()` 北京时区时间戳，`admin.py` / `api_keys_management.py` / `api_management.py` / `agent_chat/db.py` 四处本地 `_iso_now` 收敛到它）、`georef/metadata.metadata_to_dict`、`download_task.list_tasks_before`、`agent_chat/db._delete_system_config_keys_sync`、`auth/constants` 的 `ADMIN_PASSWORD_ENV_NAME`/`get_oauth_backend_base_url`/`_validate_register_payload`/`_normalize_binary_flag`、`spatial/utils` 的 `reproject_geom`/`reproject_geoms_to_4326`、`oauth.serialize_oauth_user_payload`、`monitor._running_in_container`、`statistics` 4 个坐标混淆常量、`guest_token._MAX_TOKEN_AGE_SECONDS`。重复实现收敛：`parseFiniteNumber`/`formatZParam` 唯一真源在 `common/url-state/urlQueryReader.ts`（`useHomeEngineSwitch` / `useCesiumUrlTracking` / `useMapStateHelpers` 改导入）；`stripTrailingSlash`/`withTrailingSlash` 唯一真源在 `config/publicRuntime.ts`（Cesium/OL 远端适配器与云 `assetConfig` 改导入）。
- **配置键注销与门禁**：删除代码零引用的 `WEBGIS_ASSUME_IN_CONTAINER`、`VITE_TIANDITU_SEARCH_DEFAULT_BOUND`（`deploy/.env.example`、`deploy/.env`、`backend/config/catalog.py` 同步移除，catalog 174 → 172 key）；`vite.config.ts` 在 Vitest 运行时跳过 `generateShareDataManifest()` / `bundleShaders()`，避免测试改写已跟踪产物；`check-basemap-catalog.mjs` 的 `MIN_PRESET_COUNT` 174 → 292；UI 约定基线收紧 714 → 712；结构树文档同步删除文件与注释（`frontend-structure.md` 907/907）。
- **文档链接与台账治理**：`frontend/README.md` 环境变量段改为说明 Vite 禁用默认加载、生产构建读 `deploy/.env`、开发读 `deploy/.env.local`（键清单只指向 `deploy/.env.example` + `Docs/Guide/configuration.md`），修复「架构文档」断链为根 README「按意图导航」；`Docs/Guide/CHANGELOG.md` 修复 45 条历史相对链接（仅改前缀/扩展名，4 条目标日志不存在的保留原样）；`Docs/TODO/archive/` 3 份方案修复 5 条相对链接；`Docs/TODO/bugfix-optimization-plan.md` 核对收口已解决的过期条目并新增 2026-12-17 清理登记。

**Turnstile 入口收敛、发码内嵌门禁与 HF 版本号修复（原过程 V3.7.40/V3.7.41）**：按用户明确要求，人机校验只保留发送验证码（`send_code`）与后端僵尸标签页验证（`presence_verify`）两类入口——后端 `login_user` 不再调用 `verify_turnstile`、`LoginRequest` 移除 `turnstile_token`，前端 `handleLogin` 不再请求 `login` 令牌，`TurnstileAction` 收敛为 `'send_code' | 'presence_verify'`；注册提交不再申请/校验 `register` 令牌（`RegisterRequest` 无 `turnstile_token`，`register_user` 不调用 `verify_turnstile`）。`TurnstileWidget` 移除 `Teleport to body` 全屏模态/overlay 与关闭按钮，改为始终内嵌；`useTurnstile.ts` 新增 `createTurnstileGate` 持久门禁控制器（挂载渲染并持有令牌、`update:ready` 状态、`takeToken` 消费后自动重建、过期/错误/超时清空令牌、`reset` 重试、off/log/enforce 兼容）。`RegisterView` 在注册发码、旧账号绑邮发码、密码重置 step1 发码与 step2 重发按钮上方分别内嵌 `auto` 门禁 widget，按钮 `:disabled` 增加挑战未通过条件（注册 `canSendRegisterCode` 纳入 `registerTurnstileReady`），未通过无法点击；同时增加密码规则/两次密码一致/邮箱格式实时校验与重置弹层实时提示。僵尸验证弹层继续懒触发 `presence_verify` 并内嵌展示；弹层挂载即预热 `/api/config/public` 与 Turnstile 官方脚本（不渲染挑战），提交期间冻结倒计时且不触发过期关闭。新增中英文 `auth.turnstileRetry` 文案与 `.resend-btn:disabled` 样式；`deploy/.env` 补齐 `TURNSTILE_*` L1 键位。HF 部署归档修复：`.github/workflows/deploy.yml` 的 `sync-to-huggingface` 归档补齐根 `README.md`，组装 Space 时把 HF 要求的 YAML frontmatter 追加在仓库 README 正文之前写入 `hf_deploy/README.md`（此前只写 frontmatter 且 `git archive` 未包含 README，导致容器内 `/README.md` 无「当前版本 Vx.y.z」，后端 `_read_app_version()` 与前端 Vite 版本注入均回退 `V0.0.0`）；`deploy/Dockerfile` 既有 `COPY README.md` 与 `.dockerignore` 白名单无需改动。线上已知风险：HF Space 访问 `challenges.cloudflare.com/turnstile/v0/siteverify` 出现 `ConnectTimeout`（约 8s），当前 `TURNSTILE_FAIL_CLOSED=false` 时 fail-open 放行；该风险已登记 TODO，待出网链路排查后再决定是否开启 fail-closed。

**在线僵尸用户检测与验证可靠性（原过程 V3.7.40/V3.7.41）**：`OnlineUserTracker` 新增 `_api_activity`（记录标签页最近业务 API 活跃）、挑战状态与僵尸抑制集合；`mark_authenticated_activity` 始终记录活跃（不因 SSE 连接提前返回）并取消该标签页待验证挑战，`mark_heartbeat` 只续期在线心跳且被抑制的僵尸标签页不得重新计入在线；`/api/auth/me`、`/api/statistics/center`、`/api/announcement/current` 与下载任务状态轮询改用只读依赖（`touch_presence=False`，新增 `require_login_readonly`），避免自动轮询抵消空闲判定。扫描协程每 5s 检查活跃标签页：`now - max(last_api, beat.created_at) >= PRESENCE_IDLE_CHALLENGE_SECONDS(300)` 时生成 `challenge_id` 并经 SSE `presence_verify` 定向下发，SSE 不可用时由下一次 `presence/ping` 响应 `verification` 字段下发（首次下发启动 `PRESENCE_CHALLENGE_TIMEOUT_SECONDS(30)` 倒计时）。新增 `POST /api/statistics/presence/verify`（`challenge_id` + `turnstile_token`，`verify_turnstile(action="presence_verify")`，成功后清除挑战并重置 `last_api`）。验证可靠性修复：后端新增 `begin_challenge_verification` / `cancel_challenge_verification`，`/statistics/presence/verify` 在调用 Siteverify 前置 `verifying=true`，`expire_challenges` 跳过验证中挑战，`complete_challenge` 按提交时刻 `submitted_at` 判定按时响应（Siteverify 约 8s 超时后返回仍可成功），失败/异常/取消释放 `verifying`；前端弹层提交期间冻结倒计时且不误触发过期关闭，Turnstile 令牌返回后按真实剩余时间校验。超时未响应判定僵尸：踢除该标签页 SSE/心跳并抑制后续 ping；若同 `session_sig` 无其他近期活跃标签页，调用 `session.revoke_sessions_by_signature_sync` 将对应 `sessions.expires_at` 更新为当前时间使 token 立即失效（多标签共享 token 仅撤销僵尸标签页）；`presence/ping`/`verify` 对携带失效登录或游客 token 的请求返回 401 `SESSION_EXPIRED`，前端既有拦截器清理会话并跳 `/register`。前端 `useRealtimeStats` 监听 SSE/`ping` 挑战并暴露 `submitPresenceVerification`（ping 缺省挑战时仅在请求晚于本地收到挑战时清理弹层，避免在途响应竞态），`HomeView` 挂载 `PresenceVerificationModal`（30s 倒计时 + 显式「点击完成验证」按钮，不自动提交，点击后唤起 Turnstile `presence_verify`）；新增 `PRESENCE_IDLE_CHALLENGE_SECONDS` / `PRESENCE_CHALLENGE_TIMEOUT_SECONDS` L1 配置键（`.env.example`、`deploy/.env`、`catalog.py`）；后端 `test_online_presence.py` 新增 10 项僵尸挑战/多标签安全/令牌回收/失效 401/验证端点/业务活动取消挑战/慢 Siteverify 与超时提交回归，`test_realtime_stats.py` 新增只读登录依赖回归，`test_turnstile.py` 更新为 18 项（含登录不请求 Turnstile 回归），前端 `turnstile.test.ts` 更新为 14 项（含 5 项内嵌门禁生命周期测试）。

实施记录：[2026-12-17 遗留问题清理](../LLM_record/26-12/2026-12-17/2026-12-17-legacy-issue-cleanup.md) · [2026-12-17 Turnstile 注册链路修复与在线僵尸用户检测](../LLM_record/26-12/2026-12-17/2026-12-17-turnstile-registration-and-zombie-presence.md) · [2026-12-17 暂存区审查与版本归并](../LLM_record/26-12/2026-12-17/2026-12-17-v3739-staged-review-and-consolidation.md) · [2026-12-17 HF 版本号修复与 Turnstile 内嵌门禁](../LLM_record/26-12/2026-12-17/2026-12-17-v3740-hf-version-and-turnstile-inline.md) · [2026-12-17 僵尸验证成功率修复](../LLM_record/26-12/2026-12-17/2026-12-17-v3741-presence-verify-reliability.md)

### V3.7.38 (2026-12-16) — Wayback 语义与瓦片网格查询、Georef 2D/3D 坐标回注、校园 LOD2.5 建模脚本、高德全要素提取与暂存区审查（L2；本批暂存区整合为唯一版本）

> **版本归并说明**：按用户本次明确指令，HEAD（V3.7.37）之后的整批暂存改动（过程编号 V3.7.38「Wayback 语义 + Georef 2D/3D」、V3.7.39「校园 LOD2.5 脚本」、V3.7.40「高德全要素提取」仅作追溯）统一归并为唯一正式版本 **V3.7.38**。过程日志保留原文件名与正文作追溯，正式版本号一律以根 README 为准；三轮审查、缺陷修复与整合见 [V3.7.38 首次审查与归并日志](../LLM_record/26-12/2026-12-15/2026-12-15-v3738-staged-review-and-consolidation.md)、[V3.7.38 终审与版本归并日志](../LLM_record/26-12/2026-12-16/2026-12-16-v3738-final-review-and-consolidation.md) 与 [V3.7.38 提交前复审日志（第三轮）](../LLM_record/26-12/2026-12-16/2026-12-16-v3738-staged-review-round3.md)。

**Wayback 目录接口职责澄清与字段语义增强**：明确后端 `/api/historical-imagery/esri-wayback/layers` 仅缓存并适配 ESRI `MapServer?f=json` 元数据，不中转瓦片、不自建 WMTS；目录响应顶层新增 `wmts_capabilities_url`（ESRI 官方 WMTS 1.0.0 Capabilities，对外共享 / ArcGIS Pro / QGIS 直接使用）。每个图层新增规范字段 `tile_url_template` 与 `tile_scheme: "zyx"`，显式标注占位符顺序为 `{z}/{y}/{x}`（TileMatrix/TileRow/TileCol，非标准 XYZ `{z}/{x}/{y}`）；`xyz_url` 保留为兼容旧消费方的同值别名。同步增强 `fetch_wayback_layers.{py,js}` 的常量与 `--json` 输出（两端顶层统一含 `url_template` / `tile_scheme` / `wmts_capabilities_url`）；前端 `api/backend/historicalImagery.ts` 新增目录类型与 `resolveWaybackTileUrl()`，`useWaybackCatalog.ts` / `LayerControlPanel.ts` 统一经其读取模板并兼容旧别名；更新 `backend/README.md`、`ESRI_Wayback_Layers_List.md`、`basemap-catalog-redesign.md` 与前后端结构树注释，补充后端目录语义与前端读取回归测试。

**Wayback 瓦片网格点击查询**：OL 瓦片网格覆盖层（`useMapTileGridOverlay.ts`）识别 Wayback 瓦片 URL 中的 release 号，经系统自身后端目录映射「快照日期（整版发布日期）」；瓦片最终跳转探测统一走 CF Worker `negiao-api` 的 `GET /api/wayback/resolve?tile=<urlencoded>`（白名单主机/路径防 SSRF，6s 回源 + 300s 边缘缓存），得到「上线版本」与「上线日期 / 更新状态」；浏览器不直连 ESRI 源站，避免 CORS 拦截导致功能静默失效，Worker 不可用时明确显示「边缘探测暂不可用」，404 仍降级为「查询不到」。`tileGridMath.ts` 新增 `tileCenterLonLat()` 计算标准 XYZ 瓦片中心经纬度，生成带 `mapCenter` / `mode=explore` / `active=<release>` 的官方 Wayback 查询链接，并附「真实拍摄日期需在官方页面按位置查询」的限制说明。配置键 `VITE_WAYBACK_RESOLVE_URL` 已同步登记 `deploy/.env`、`deploy/.env.local`、`deploy/.env.example` 与 `backend/config/catalog.py`。

**AI 影像地理重建扩展至 2D 矢量与 3D Blender 模型回注**：在既有 `GeorefStudio`「导出 PNG + `.georef.json` → 外部处理 → 回注」闭环上补齐两类产物。后端新增 `POST /api/georef/restore-vector`：把局部 `pixel` / `normalized_1` / `normalized_1000` 坐标 GeoJSON 经 Shapely 拓扑修复与 RFC 7946 环向归一、`pyproj` 投影还原为标准 WGS84 GeoJSON，保留 `properties` 与第三维 `z`，返回要素/修复/越界统计头并做 `< 1e-6` 逆投影自检。新增 `POST /api/georef/restore-3d`：纯 Python 解析 GLB JSON chunk 的 accessor 边界与节点 TRS/matrix，按 `cos(lat)` 修正真实地面尺寸、`metric_enu` / `canvas_fit` 组合 `root.transform = M_enu_to_ecef · M_heading · M_local_fit`，产出含 `tileset.json` + `model.glb` 的 3D Tiles 1.1 ZIP；Blender `(E,N,U)` → glTF `(E,U,−N)` → Cesium 自动还原 ENU，禁止重复绕 X 轴 90° 旋转。两端点均沿用 `GeorefMetadata v1`、登录态与按主体限频，不扣下载配额、不新增 Python 依赖、不引入 `/proxy/*` 或 `/tiles/*` 路由。

前端 `GeorefStudio` 步骤 2 增加 `vectorGeojson` / `model3dBlender` 提示词预设，3D 模板动态注入纬度修正后的 `{tw}/{th}` 米制参考平面；步骤 3 以栅格/矢量/模型三模式统一回注入口，分别配置 `coord_space` 或 `scale_mode`/`altitude_m`/`heading_deg`、自动下载并展示要素或地面尺寸摘要，中英文案同步补齐。Cesium 本地 3D Tiles ZIP 导入核验并补齐 `.glb` 支持：`content.uri` 由 `rewriteTilesetContentUrls()` 改写为 blob URL，识别 `asset.extras.georef` 后保留 Blender/AI 原始材质（`materialMode='none'`），普通数据仍走白膜。

**校园正射影像 LOD2.5 精细三维建模脚本与 GLB 直出**：新增 `Scripts/campus_fine_3d.py`：以 2047×2048 影像、`1241.80 m × 1242.29 m` 真实地面跨度与 `(1023.5,1024.0)` 中心原点为唯一空间契约，`px_to_enu()` 统一驱动所有几何。脚本先打印关键建筑像素级定位核对表（角点取亮色屋顶边界，避开北/西北阴影），可选读取 `campus_fine_local.geojson` 覆盖内置坐标，随后模块化构建西侧回字形主楼（中庭采光顶 + 两层基座 + 窗带/女儿墙/设备间）、北侧非对称三角综合楼（退台/金属中脊/采光带/百叶）、东侧梳状四翼教学楼（连廊/光伏）、西南 64 段圆柱礼堂（阶梯环层/48 根竖格栅/微拱穹顶/螺旋坡道），以及北环与东北/西北/南湖以南组团、南侧宿舍、东侧 8 栋高层、中央同心圆广场、仪仗广场、三湖驳岸与 4 座微拱桥、两座标准田径场（分道线/禁区线/红黄蓝阶梯看台/悬挑顶棚）、蓝红球场与围网。材质全部为标准 Principled BSDF，无未烘焙程序化节点；GLB 为 glTF 2.0、`export_yup=True`、无 Draco、无临时参考面残留，并附 `verify_topdown.png` 顶视叠合验证图与像素核对表。实机运行记录见校园脚本过程日志；本次终审修复其参考底图 UV 翻转、湖岸整面遮挡水面、屋顶设备间/光伏悬空与旋转屋面光伏越界等缺陷（详见下方审查修复）。

**高德矢量瓦片全要素提取**：将参考脚本 `Pages/Note/resources/amap-full-reverse/amap_vector_fetch.mjs` 的五层全要素解析能力完整移植为浏览器 TypeScript 模块：新增 `parsers/amapVectorLayers.ts`（poi/road/region/building/transit 五层字典 + 选择归一化 + 数据变体映射）与 `parsers/amap/`（`pbf.ts` schema 驱动 protobuf 解码与未知字段全捕获、`coords.ts` 瓦片内坐标→GCJ-02、`clip.ts` WGS-84 bbox 点/线/面精确裁剪、`styleMap.ts` + `amapStyleClassMap.json` 官方样式 2.0.2.45 映射、`decode.ts` 帧解包与五层统一 GeoJSON 出口、`fetch.ts` 双变体抓取/重试/限速/裁剪/跨瓦去重/统计）及统一入口 `parsers/amapVectorFetcher.ts`。解析输出统一 GCJ-02→WGS-84 纠偏（复用 `crs/coordTransform`），保留全字段属性（含未知 fN 字段）并补充 `keySrc/mainKeyWire/subKeyWire` 键补全标记、`region_class` 区域分类、`poi_class` 联合分类与样式派生字段；POI 走 `type=2` 数据变体、其余层走 `type=1`，双变体自动去重。`useAmapBuildingFetch.ts` 新增 `selectedLayers / vectorResult / startVectorFetch / buildVectorImportFiles / downloadVectorResult` 增量 API（老 `startFetch` 建筑单层链路零改动），估算口径按选中图层的数据变体数翻倍；`BuildingFetchPanel` 将「矢量图层多选 + 分层结果明细 + 多文件入库 + 分层下载」从天地图专属泛化为 `isVectorSource`（天地图/高德共用），高德 tab 默认仅选建筑 `building`，标题/说明/空选集提示按源切换并同步中英文案。

**审查修复（三轮）**：首轮修复 3D Tiles `boundingVolume.region` 未计入 heading 旋转 / `canvas_fit` 缩放 / `altitude_m` 偏移（改为变换后 8 角点经 ECEF→WGS84 求包络）、GLB 节点遍历循环引用与非法 `scene` 负索引、矢量回注 `NaN`/`Infinity` 与投影溢出、**回注 3D Tiles 导入锁定地理坐标**（`fitTilesetToTerrain()` 识别 `asset.extras.georef` 后提前返回，记录 `georeferenced: true`，`refitTilesetToTerrain()` / `tilesetGroundStrategy.fit()` / 贴地门面拒绝重贴并跳过自动配准，修复拖入 ZIP 后模型被地形配准搬走或变形）、非栅格回注不再 `emit('restore-ready')` 误触发 GeoTIFF 导入、下载缺 `Content-Length` 时进度条重置、回注按钮/处理中文案随模式切换、Wayback 探测计时器 `finally` 清理、Shapely 2 批量 transform 与逆投影容差自适应、GLB 蒙皮/morph/`EXT_mesh_gpu_instancing` 显式拒绝、新增端点 HTTP 契约测试。终审补充修复：① `VITE_WAYBACK_RESOLVE_URL` 按登记前置流程补齐 `deploy/.env`、`.env.local`、`.env.example` 与 `backend/config/catalog.py`，`CheckConfigRegistry.py` 全绿；② 校园脚本 `add_temporary_reference_plane` 修正参考影像 UV 上下翻转、`build_water_and_bridges` 驳岸改用 `ring_between_polys_px` 环带（原整面填充在 z=0.18 完全盖住 z=0.05 水面）、屋顶设备间/光伏高度由悬空 1.1 m 改为贴合屋面板、`pv_boxes_on_poly` 新增四角点内判定避免旋转/斜向屋面光伏伸出轮廓、电梯机房改为屋面居中放置；③ `vector_engine` 校验 `Feature.properties` 必须为对象或 null（null 归一 `{}`，其余 400 拒绝），`model3d_engine` 拒绝负 POSITION accessor 索引（Python 负索引回绕）与非整数节点索引；④ `GeorefStudio` 拒绝将 `*.georef.json` 误当矢量载荷并清理上次回注摘要，`waybackTileStatus` 正确区分 `status: null`，`fetch_wayback_layers.py --json` 与 JS 版顶层字段对齐；⑤ 高德实机反馈修复：`amap/decode.ts` gzip 解包改用 `Blob.stream().pipeThrough(new DecompressionStream('gzip'))`，解决 `await writer.write()` 在解压输出 >64KB 时因 TransformStream 背压永久挂起（瓦片已下载但进度停在 0/0、取消无法中断），`amap/pbf.ts` 对不支持 wiretype 抛错并在 `msg` 强制推进避免异常瓦片死循环，抓取开始即上报总进度。新增/补充后端与前端回归测试。第三轮（提交前暂存区复审）补充：① `model3d_engine` 对畸形 GLB 的顶层容器（`nodes`/`meshes`/`accessors`/`scenes` 非数组）、非对象条目、非数组 `children`/`primitives`/`attributes`、非数值或非有限 TRS / `matrix` / accessor `min`/`max` 统一抛 `ValueError`（HTTP 400 而非 500）；无效 sidecar CRS 由 `pyproj.CRSError`（RuntimeError）归一为 `ValueError` 干净文案，与 `restore-vector` 一致且不回显内部细节；② `amap/coords.ts` 的 `path2Coords` 丢弃奇数长度坐标流末尾落单值，避免畸形 / 截断瓦片产出 NaN 坐标；③ 新增后端引擎 / HTTP 400 与前端坐标数学回归，架构文档 §9/§10 与结构树同步。

**导入贴地异常自动降级（实机反馈修复）**：新增 `terrain/importTerrainFallback.ts` 纯函数判定（非良性 `GROUND_REASON` 失败、矢量 `clamped === 0 && total > 0 && total > dynamic`、3D Tiles 结果高度 `|h| ≤ 0.01 m`；排除 `georeferenced` 跳过配准本身、`terrain-off/deferred/stale-operation/unsupported` 良性原因、逐顶点贴合 `fitResidual.conform` 与 glTF `modelHeightOffset === 0` 正常贴地语义）。`vectorGroundStrategy` 的 fit detail 增加 `dynamic` 计数以排除 CZML 轨迹等时间动态实体。`useCesiumDataImport` 捕获 `applyOnImport` 的 Promise 结果（含异常兜底），仅当当前仍为真实地形、`terrainProvider` 未变化且记录仍在场景时，经 `CesiumContainer` 注入的 `disableTerrain` 回调把 `activeTerrain` 切到 `ellipsoid`（同步工具栏地形选择，既有 `terrainProviderChanged → reapplyAllOnTerrainChange` 自动复位 3D Tiles 原始矩阵与矢量 clamp），并 `message.warning` 可关闭提示 8 秒；补充 `frontend/tests/cesium/importTerrainFallback.test.ts` 回归（8 用例）。

**二维视图导入三维专用数据提示（实机反馈修复）**：新增 `data-import/threeDOnlyData.ts` 识别 3D Tiles 根 JSON（`asset` + `root`）、坐标重建标记（`asset.extras.georef`，与 Cesium `isGeoreferencedTileset` 同口径）、`tileset.json` 文件名与 `.glb/.gltf`，统一构造 `code = CESIUM_ONLY` 错误与「仅支持三维场景加载，请切换到三维视图后拖入浏览」提示；`useGisLoader.buildSingleUploadPayload`（JSON 读取后与 GLB/GLTF）、`dataDispatcher`（JSON/GLB 分支）、`archiveProcessor`（`geoJsonTasks` 归档包）与 OL `vectorImportPipeline`（JSON/ZIP 分支）全部接入守卫，顶层 GLB/GLTF 纳入处理并给出提示、同批含 `tileset.json` 时由 3D Tiles 提示统一代表整个数据包、包内嵌套 GLB 仍静默跳过；修复二维拖入坐标重建 ZIP 时 `tileset.json` 被当作 GeoJSON 解析抛出 `Unsupported GeoJSON type: undefined` 的问题；补充 `frontend/tests/data-import/threeDOnlyImport.test.ts` 回归（4 用例）。

实施记录：[Wayback 目录接口职责澄清与字段语义增强](../LLM_record/26-12/2026-12-15/2026-12-15-wayback-catalog-metadata-semantics.md) · [Georef 2D/3D 坐标回注扩展](../LLM_record/26-12/2026-12-15/2026-12-15-georef-vector-and-model3d-restore.md) · [校园 LOD2.5 建模脚本](../LLM_record/26-12/2026-12-15/2026-12-15-campus-fine-3d-blender-script.md) · [高德全要素提取](../LLM_record/26-12/2026-12-16/2026-12-16-amap-full-vector-fetch.md) · [导入贴地异常自动降级](../LLM_record/26-12/2026-12-16/2026-12-16-import-terrain-fallback.md) · [二维导入三维数据提示](../LLM_record/26-12/2026-12-16/2026-12-16-3d-only-import-hint-in-2d.md) · [首次审查与归并](../LLM_record/26-12/2026-12-15/2026-12-15-v3738-staged-review-and-consolidation.md) · [终审与版本归并](../LLM_record/26-12/2026-12-16/2026-12-16-v3738-final-review-and-consolidation.md) · [提交前复审（第三轮）](../LLM_record/26-12/2026-12-16/2026-12-16-v3738-staged-review-round3.md) · 架构：[AI 影像地理重建](../Architecture/ai-image-georeference-reconstruction.md)

### V3.7.37 (2026-12-15) — 标注兜底与大批量 KML 性能治理、OL WebGL 大数据渲染、跨引擎 2D↔3D 导入与进度/回注体验（L2；本批暂存区整合为唯一版本）

> **版本归并说明**：按用户本次明确指令，HEAD（V3.7.36）之后的整批暂存改动（过程编号 V3.7.37 / V3.7.38 / V3.7.39 / V3.7.40 仅作追溯）统一归并为唯一正式版本 **V3.7.37**。过程日志保留原文件名与正文，正式版本号一律以根 README 为准；终审、缺陷修复与整合见 [V3.7.37 暂存区审查与归并日志](../LLM_record/26-12/2026-12-15/2026-12-15-v3737-staged-review-and-consolidation.md)。

**TOC 标注图层名兜底修复**：公共标注解析新增图层级判据 `hasLabelableAttribute` / `layerHasLabelAttributes`，`getLabelText` 增加 `hasLabelAttributes` 选项；混合数据（部分要素有可标注属性）中缺失要素留空不显示标注，仅整层所有数据都无标注属性时才用图层名兜底（并继续跟随 TOC 重命名）。OL 优先读取导入元数据 `metadata.labelField`，否则按数据源 revision 缓存扫描；Cesium 在 apply 阶段对整批 prepared 要素属性求并集判定，单锚点标签按属性判据决定兜底。同步中英文文案。

**大批量 KML/KMZ 默认关闭标注与双引擎标注热路径**：OL 移除 KML「有 name 即默认显示」特判，KML/KMZ 表达未显式设置时补 `label.enabled: false`（显式 `labelVisible`、sidecar 显式开启、搜索/测量/注记/模板/项目恢复等例外保持）；Cesium `kmlLoader.ts` 与 `cesiumPresentationBridge.ts` 同样默认关闭。Cesium `cesiumEntityCompiler.ts` 新增 `omitDisabledLabels` 关闭态跳过文字计算、不创建标签实体与布局候选，开启时重建；`cesiumLabelLayout.ts` 先拒绝关闭/宿主隐藏/超额/来源隐藏再投影，按层版本缓存有序候选、静态几何锚点缓存（动态 position 不入缓存）并按相机视口经纬度快速拒绝。OL `useManagedLayerStyle.ts` 整层标注属性缓存改 WeakMap、全零优先级免全量排序、预算前置粗筛（有规则/要素覆盖时不粗筛）、关闭态 early return。

**大 KML 导入与视口标注性能**：OL `kmlStyleAdapter.ts` 对 ≥1000 要素 KML 跳过二次 XML 解析与逐要素 StyleDocument 编译，保留 OL KML 原生 Style；`useManagedLayerStyle.ts` 的 `sourceFor` 在要素进入视口编译时惰性提取 `_sourcePresentation` 并兼容原生样式函数；`useCreateManagedVectorLayer.ts` KML 备份同步标记 `_kmlSource`。`useManagedFeatureSerialization.ts` 剔除 `_`/`$`/`portrayal_*` 内部属性并 `markRaw` 快照；`useFeatureStyleStore.originalStylesByFeature` 改 `shallowRef(new Map())`。实测大 KML 解析 918–953ms → 466–468ms，属性快照构建 199–238ms → 85ms。

**OL 大数据矢量 GPU 渲染通道**：`olPresentationCompiler.ts` 的 flat 属性从 `_portrayal*` 改为 `portrayal_*`，避免 OL 生成 `a_prop__xxx` 触发 GLSL 双下划线保留字错误；新增 `nativeOlStylesToSymbol` 将 KML 原生 Style 转为中立符号字段，非点要素忽略默认图钉 Icon，点图标/虚线/多描边/图案回退 Canvas。`useCreateManagedVectorLayer.ts` GPU 阈值 5000→1000，备份循环转换原生样式并记录 `_nativeWebGLStyles`，允许 `preserve` 来源进入 `WebGLVectorLayer`（排除绘制顺序/复杂符号），大图层导入不再 eager 提取 sidecar。`useManagedLayerStyle.ts` WebGL 属性解析新增原生样式快速路径（仅非 replace 且无 sourceStyles sidecar）、文档指纹跳过标注开关等无关全量重算、`setFeatureState` 单要素刷新、`readDocument` 缓存；`portrayal_*` 同步从标注/属性查询/能力字段/KML 导出中排除。实测（Chrome，4207 面）：原生样式转换 3ms、属性填充 9–13ms、GPU 帧 0.4–1ms（Canvas 约 6ms/帧）。

**跨引擎 2D↔3D 导入与拖拽**：OL→3D 新增 `exportUserLayerFor3D`（矢量 GeoJSON；GeoTIFF 原始文件/字节/URL，非地理参考兜底拒绝），TOC「导入到 3D」对地理配准 GeoTIFF 开放并支持把 OL 图层拖到三维容器；远程 GeoTIFF URL 经 `fetchFileWithLoadingProgress` 带统一遮罩字节进度/取消下载。3D→2D 新增 `cesiumLayers.exportTo2D` 与 `useCesiumLayerAdapter.exportTo2D`（矢量无头序列化为保真 GeoJSON：保留来源 Feature id 与纯业务属性；GeoTIFF 回注原始 File），TOC 新增「导入到 2D」、Cesium 节点按 `canTransferTo2D` 标记可拖拽并支持拖到二维容器；新增 `GisDropOverlay` 双引擎统一 HUD 覆盖层、`dragPayload.ts` 跨容器内存载荷、`useGisDropZone` 图层拖拽落点，`useLayerDataImport` 接收三维侧中立表达。

**统一 loading 遮罩结构化进度**：`useAppStore` 新增 `loadingProgressDetail` / `setLoadingProgressDetail`，`GlobalLoading.vue` 展示阶段标签、`已加载 / 总量 (百分比)`、说明与进度条；`progressFormat.ts` 抽出进度/字节格式化纯函数（`useImportActivity` 复用重导出）；体积云资源加载、坐标回注上传/下载、GeoTIFF 导出进度接入；`withImportMask` 支持 owner/progress/progressDetail/cancelable。

**坐标回注超时与进度**：新增 `VITE_UPLOAD_REQUEST_TIMEOUT_MS`（默认 180000ms，登记于 `deploy/.env`、`.env.example` 与 `backend/config/catalog.py`）；`apiGeorefRestore` 改用该超时并上报上传/下载阶段字节进度；`GeorefStudio.ts` 上传阶段以本地文件大小兜底总量、下载阶段无 Content-Length 时重置进度条。

**其他与审查修复**：更新 GeovisEarth 图新底图访问 token；审查补齐 `VITE_UPLOAD_REQUEST_TIMEOUT_MS` 配置登记、WebGL 内部属性隔离、原生快速路径 replace/sidecar 防护、标注预算覆盖守卫、`metadata.labelField` 判据、Cesium 动态锚点缓存、拖放接受条件、3D→2D GeoJSON 保真、文件句柄校验、读流取消与下载进度重置，新增回归测试。门禁与类型检查通过；全量测试除 HEAD 存量云画质 `layer0Coverage` 断言外通过（详见审查日志）。

实施记录：[TOC 标注兜底](../LLM_record/26-12/2026-12-15/2026-12-15-fix-toc-label-layer-name-fallback.md) · [大批量 KML 标注性能](../LLM_record/26-12/2026-12-15/2026-12-15-fix-large-kml-label-performance.md) · [KML 导入与视口性能](../LLM_record/26-12/2026-12-15/2026-12-15-optimize-kml-import-and-viewport-labels.md) · [GPU WebGL 渲染](../LLM_record/26-12/2026-12-15/2026-12-15-gpu-webgl-large-vector-rendering.md) · [V3.7.37 审查与归并](../LLM_record/26-12/2026-12-15/2026-12-15-v3737-staged-review-and-consolidation.md)

### V3.7.36 (2026-12-15) — 3D Tiles 逐顶点贴地、体积云深度驱动渲染与原生天空恢复（L3；本批暂存区整合为唯一版本）

> **版本归并说明**：按用户本次明确指令，HEAD 之后的整批暂存改动（过程编号 V3.7.36 / V3.7.37 / V3.7.38 / V3.7.39 仅作追溯）统一归并为唯一正式版本 **V3.7.36**，HEAD 为 V3.7.35。过程日志保留原文件名与正文，正式版本号一律以根 README 为准；终审、缺陷修复与整合见 [V3.7.36 暂存区审查与归并日志](../LLM_record/26-12/2026-12-15/2026-12-15-v3736-staged-review-and-consolidation.md)。

**3D Tiles 逐顶点地形贴合（贴地 3.0）**：新增 `tilesetTerrainConform.ts`——按包围球足迹构建 ENU 网格采样地面高程，把「地形高程 − 数据底部高程」编码为 R32F 位移纹理（手工双线性 + 邻域空洞补齐），通过 `Cesium3DTileset.customShader` 顶点着色器沿当地法线逐顶点位移（`transpose(mat3(czm_model))` 适配瓦片 RTC/朝向）。启用判据要求数据底部近似平坦（区分建筑白膜与倾斜摄影）、地形跨度 > 50 m、覆盖 ≤ 40 km；`tileset.customShader` 由 `tilesetMaterial.buildCustomShader` 的 `conform` 参数统一合成，避免材质切换丢弃贴地结果；切地形重建网格，切回椭球或 reset 时释放纹理并重建 shader。整体配准同步加固：叶子基底采样改为「中心 + 四角」足迹探测并保持 256 点预算；残差跨度 > 50 m 不再自动平移整幅数据，改为尝试逐顶点贴合，失败则保留原始高程并返回结构化原因（terrain-relief / insufficient-region-samples / insufficient-terrain-samples / offset-out-of-range）；按视野估算同时核验视野外残差且不再静默回退全域估算；滑杆范围诊断采样受同一 256 点预算约束；菜单改称「按视野估算整体高程」并补齐双语提示。

**体积云渲染预算与重建**：新增 `CloudRenderBudget`（`pixelBudget` 1.1M/2.0M/3.6M 像素上限 + 帧间隔自适应 30/60 FPS，像素预算触顶时暂停自适应降采样）；拆分模式改用 `cloudReconstructionShader` 做 3×3 深度感知重建并含远距兜底；BSM/Resolve/Blit 统一经 `shadowGlState.beginShadowDraw` 隔离 VAO、采样器、纹理绑定与光栅状态；BSM 偏移阈值脏标记（1e-5）与相机 >20 km 强制重绘取代时钟差值，太阳基缓存、球心修正与近远面进入缓存签名，Resolve 增加 cascade tile 边界钳制与历史越界丢弃；修复 RGBA8 云影编码缩放（200→0.02 饱和问题）、resolve 禁用时回退原始阴影、blit 失败不发布新矩阵；新增 `groundShadowFloor` 地面云影漫射地板（0.3）。

**体积云射线、天空分类与观感**：`atmosphereShaders.ts` 与 `aerialPerspectiveEffect.frag` 天空/地面判定改为深度二元（有深度=几何、无深度=天空，ε=1e-7），删除椭球等角线阈值、黑带救援与 limb 分支二次天光叠加；`cloudFragmentShader.ts` 删除 rayIntersectsGround / getIntersections / getRayNearFar 等椭球分类，射线区间改为纯深度驱动（远界取场景深度/天空远界，低/高于云层直接跳球壳边界）；`maxRayDistance` 改为**云层入口后的采样预算**（相机到云层入口不再被截断，近地平线云层入口可达 100~250 km），淡出改按云内散射深度计算，采样 mip 随相机距离增长、进入远处云层时步长按距离放粗，恢复地平线附近的低质量模糊云层；固定太阳方向积分总长度（`secondaryRayDistance` 三档 200/340/440 m，只改采样密度）并按 V3.7.35 分层观感重写三档预设（`sunIntensity` 40/20/20、`cloudExposure` 2.2/3.0/3.0、`multiScatteringOctaves` 1/6/6、`maxSteps` 144/220/340、`cloudResolutionScale` 0.67/0.85/1.0、`skyLightScale` 1.0、`jitterStrength` 1.0）；其中均衡档由原 18/2.8/2 修正为与极致一致的光照/曝光/多散射阶数，修复厚云自阴影几乎全黑、观感劣于流畅/极致的问题，仅保留更低采样、85% 分辨率与 340 m 积分长度作为性能档位差异；新增「天空补光」滑杆、细节按 mip 渐退、薄边平滑与固定 STBN 切片；`applyAerialPerspective` 透射率与 inscatter 使用同一强度缩放。

**恢复 Cesium 原生天空/大气/光照**：管线阶段链收缩为 `NativeSky → CloudGroundShadow → Cloud`。`AtmospherePostProcess` 新增 `createStage:false` 只加载 Bruneton LUT 供云光照；`AerialPerspectiveEffect` 新增 `shadowOnly` 模式，使用 `cloudGroundShadowShader.ts` 只乘 BSM 地面云影（保留 `u_cloudShadowFloor`，不做空中透视/tonemap）；删除天空快照/接管/Tellux 关闭逻辑，`cesiumAtmosphere.ts`、`CesiumAdvancedEffects.ts`、`useCesiumAtmosphereAndHud.ts`、`FluidSimulationPanel.ts` 移除 `isCloudPipelineActive` 门控，`fxState.ts` 移除体积云与地面大气互斥，云面板移除自定义天空/曝光/groundAerialScale 控件；Cesium 内置 FPS/帧耗时面板线上常开。

**资源加载、全局遮罩与交互**：新增 `assetFetch.ts`（流式字节进度 + AbortSignal）并接入云 LUT/3D 纹理/2D 贴图加载，管线 init 支持进度/取消、LUT 分配失败回收、`createCloudAtmosphere` 失败销毁半成品；`setupCloudIntegration` 增加代次校验/取消/迟到实例回收/光晕并发去重与预算监听；全局 loading 遮罩支持 owner 隔离、实时进度条与取消按钮，WMS 元数据解析、Cesium Ion 资产加载、空间分析请求统一接入（取消中止请求、并发轮次隔离），Ion 取消后停止后续加载器尝试；云面板按「云层与风 / 光照与色调 / 云影与光效 / 高级渲染预算」分组并记住折叠状态，新增自动平衡画质/目标帧率控件；导入提示移除重复 message。

**审查修复**：并发参数变化重复弹出「体积云已就绪」；WMS 元数据解析 / 空间分析 / Ion 加载共享遮罩与轮次的取消竞态；资产分片拼接按实际字节长度而非 Content-Length；初始参数遗漏 `secondaryRayDistance` / `skyLightScale` / `groundShadowFloor`；主云 `maxSteps` 与太阳采样上限钳制（修复 >8 阶积分长度截断）；逐顶点贴合成功清除 `fitResidual.reason`。

实施记录：[逐顶点贴合与云预算/云影](../LLM_record/26-12/2026-12-14/2026-12-14-tileset-terrain-conform-and-cloud-budget.md) · [云画质/云影/贴地安全](../LLM_record/26-12/2026-12-14/2026-12-14-cloud-quality-shadow-and-terrain-safety.md) · [地平线深度分类](../LLM_record/26-12/2026-12-14/2026-12-14-cloud-horizon-depth-first-classification.md) · [三档观感回归与原生天空](../LLM_record/26-12/2026-12-15/2026-12-15-cloud-preset-v3735-and-native-sky.md)。架构：[Cesium 渲染、贴地与资源预算](../Architecture/cesium-rendering-and-ground-placement.md)。

### V3.7.35 (2026-12-14) — 大数据导入性能治理与 Cesium 贴地/渲染统一（L3；本批暂存区整合为唯一版本）

> **版本归并说明**：按用户本次明确指令，HEAD 之后的整批暂存改动（过程编号 V3.7.35 / V3.7.36 / V3.7.37 / V3.7.38 / V3.7.39 等仅作追溯）统一归并为唯一正式版本 **V3.7.35**，HEAD 为 V3.7.34。过程日志保留原文件名与正文，正式版本号一律以根 README 为准；终审与整合见 [V3.7.35 暂存区审查与归并日志](../LLM_record/26-12/2026-12-14/2026-12-14-v3735-staged-review-and-consolidation.md)。

公共 pipeline 提供阶段进度、真实字节/要素计数、取消、前后台活动和有界调度；所有前台入口复用居中 HUD。排队/坐标输入等待暂停期限，输入等待保留场景独占并归还全局处理名额；取消后原生解析退出前不启动同场景新重任务，批次超时不重复统计根协调项。大 JSON 使用可终止 Worker，GLB 根资源单次流式下载并保持相对路径、元数据只读头与 JSON chunk；OL 要素/重投影分批，归档逐项消费并补齐 Blob 补偿，栅格统计与 Cesium 预览采用明确预算。武汉失效端点与广西大学大型样例入口替换为本地无人机/人物模型，样例菜单修复宽度和视口避让。

Cesium 侧保留源高程并由统一矢量策略可逆贴地：Entity 弱键快照原始 Property 与缺省态，贴地/恢复每 250 实体让帧并校验 provider 与数据源代次；0 m 海平面按有效高程处理，手动 reset/滑杆使旧 fit 失效，拉伸 corridor/rectangle/ellipse 补齐双参考恢复，KML 不再剥除 altitudeMode/extrude。相机/导航刷新改事件合并与去重，静态标签不订阅 clock、隐藏引擎暂停布局，连续渲染租约捕获 Viewer 并幂等释放，导航监听在销毁时解绑，Cesium 内置 FPS/帧耗时面板按用户要求线上常开以实时观察状态；3D Tiles 缓存预算收敛到 1.146 的 `cacheBytes` / `maximumCacheOverflowBytes`，移除无效旧参数。

方案：[大数据导入增强](../TODO/2026-12-14-large-data-import-pipeline-plan.md) · [Cesium 分阶段治理](../TODO/2026-12-14-cesium-performance-grounding-rendering-unification-plan.md)；架构：[统一导入](../Architecture/unified-data-import-pipeline.md) · [Cesium 渲染、贴地与资源预算](../Architecture/cesium-rendering-and-ground-placement.md)；完整文件、测试与性能边界：[导入实施日志](../LLM_record/26-12/2026-12-14/2026-12-14-large-data-import-pipeline.md) · [Cesium 实施日志](../LLM_record/26-12/2026-12-14/2026-12-14-cesium-performance-grounding-rendering-implementation.md)。代码验证：`vue-tsc --noEmit`、`eslint src/` 零错误，80 文件 / 622 测试通过，结构树/配置门禁通过；构建因沙盒批量删除保护未完成。最终 UI/触屏外观、GPU/真实地形与真实数据矩阵未验收；SDK 内部同步解析及巨大 TIFF 压缩块不承诺完全可抢占。

### V3.7.34 (2026-12-14) — 外部数据导入统一 Pipeline、双引擎会话收口与标注口径治理（L2/L3）

> **版本归并说明**：按用户明确指令，本批暂存区全部改动（原内部版本 V3.7.34 / V3.7.35 / V3.7.36 / V3.7.37 / V3.7.38 五个分散条目）统一归并为唯一正式版本 **V3.7.34**——HEAD 为 V3.7.33。过程日志保留原文件名与正文，仅作追溯链；正式版本号一律以根 README 为准。发布前终审与整合见 [整合日志](../LLM_record/26-12/2026-12-14/2026-12-14-v3734-staged-review-and-consolidation.md)。

日志：[统一导入调研、实施与验证](../LLM_record/26-12/2026-12-14/2026-12-14-unified-data-import-pipeline.md) · [标注默认关闭](../LLM_record/26-12/2026-12-14/2026-12-14-default-labels-off.md) · [搜索结果标注例外](../LLM_record/26-12/2026-12-14/2026-12-14-search-result-labels-default-on.md) · [建筑白模不透明样式](../LLM_record/26-12/2026-12-14/2026-12-14-building-white-model-opaque-import.md) · [预览图精简](../LLM_record/26-12/2026-12-14/2026-12-14-landing-preview-image-slim.md) · [双引擎会话与地形贴地](../LLM_record/26-12/2026-12-14/2026-12-14-engine-session-and-terrain-ground-placement.md) · [TOC 转移与样式重放](../LLM_record/26-12/2026-12-14/2026-12-14-toc-transfer-ground-placement-style-replay.md) · [图层名标注回退](../LLM_record/26-12/2026-12-14/2026-12-14-layer-label-name-fallback.md)。架构：[统一导入 Pipeline](../Architecture/unified-data-import-pipeline.md)；方案：[已授权实施与实机验收清单](../TODO/2026-12-14-unified-data-import-pipeline-plan.md)。

1. **统一导入生命周期（核心）**：新增引擎无关 `domains/common/data-import/pipeline/`——任务编排、逐项回执、结构化错误与脱敏、唯一终态反馈、资源补偿作用域、取消/期限/输入续传、场景代次校验与有界摘要；SDK 对象与源文件不进入公共状态。OL 与 Cesium 的样例、文件、目录、URL/Ion、共享/抓取/Georef 入口全部改走 `importIntake` → 引擎端口；只有拿到真实注册 ID 并经 TOC 管理确认后才算成功，解析条数不再冒充导入条数。
2. **失败兜底与补偿**：提交前失败只回收当前项并保留其它可导入项；提交后相机定位失败降级为 warning 且保留图层；GLB/GLTF 改用官方 `Model.fromGltfAsync` 与公开 ready/error，真实就绪才成功；归档 Blob URL 由 parser 显式 `take` 后交图层 lease，按 owner 引用计数释放，连续导入不回收仍在使用的 URL；迟到 SDK 结果在代次失效后立即销毁。
3. **在线服务安全替换**：`remoteServiceImport` 先 stage 新 source/provider，再交换场景与元数据/查询/持久化；失败保留旧图层与旧地址，成功后释放旧句柄；共享 URL 修订号隔离双引擎竞争。同时修复开发代理：Vite 后端代理改按完整路径段匹配，`/tiles` 不再截获 `/tileset`（原先样例请求被误转发到 FastAPI 返回 404）。
4. **图层健康与 TOC 反馈**：瓦片/provider 运行期错误按 `scene/engine/owner` 聚合，删除即注销；复用现有 TOC 上传区展示最近导入任务、取消、失败详情与健康告警，未新建独立任务中心。
5. **双引擎会话与贴地**：2D↔3D 切换保留已建场景，纯往返时原样还原二维视点（消除 OL zoom ⇄ Cesium 高度反复换算的高度漂移）；引擎切换请求按最新目标收敛，不再争用冻结窗口。真实地形切换后由门面统一重贴（3D Tiles 重配准、矢量补 clamp、glTF 相对地形），关闭地形恢复原始高程。
6. **标注口径治理**：`createTemplatePresentation` 不再把模板携带的 `enabled: true` 泄漏为新建图层默认值，`createRandomTemplatePresentation` 缺省关闭标注；绘制/行政区划/导入统一默认关闭，测量结果、独立注记、逆地理编码拾点、模板展示与项目恢复保留开启。搜索结果点图层作为性能例外显式 `labelEnabled: true` 恢复首屏可辨；`getLabelText` 增加图层名实时兜底，属性空值不再出现无字标签。
7. **建筑白模样式回归**：含 `height_m` 等可拉伸属性的建筑数据改走 `deterministicColor(file.name)` 不透明随机色，`mergePresentation` 覆盖 fill/stroke alpha=1，presentation 结构保留（样式页仍可编辑）；普通面数据仍走统一符号化，直接抓取与 2D→3D 转移两条路径共用同一判定。
8. **落地页与版本单一来源**：`georef-ai-preview.webp` 压缩至 540×313 / 28.2 KB，删除零引用 `preview.webp` 与 `preview-800.webp`，移除 `srcset`/`sizes` 只保留单档 `src`，合计减少约 223 KB 部署体积。新增 `config/appVersion.ts` 以**构建期 `__APP_VERSION__`（源自 README）为基线**，远端 README / Worker / localStorage 仅在新版本时覆盖，不再单独硬编码版本号。
9. **防旁路与验证**：ESLint 新增入口约束（禁止 app/组件直调原生外部 loader、动态绕过、直接赋值或 push `loadedDataSources`）。全量 68 文件 552 测试、`vue-tsc --noEmit` 0 错误、`eslint src` **0 error / 0 warning**、生产构建通过（有既有大 chunk 提示），结构/配置/文档/领域/Vue/UI/版本门禁全部通过。WebGL/GPU、真实地形、大文件与触屏真机验收保留待办，清单见 [全功能人工验收方案](../TODO/2026-12-14-v3734-acceptance-test-plan.md)。
10. **遗留清零**：① `loadCustomMap` 还原 `kind` / `detail` / `url` 返回契约（重构时被丢弃，`customLoadResult` 消费方曾拿不到识别类型）；② `remoteServiceImport` 的补偿守卫改名 `recordPublished` 并写明「publish 后、commit 前」的分界语义，确认其为必要补偿而非冗余；③ `styledKmlExport` 清除 `no-useless-assignment` 并去掉两处非空断言，全仓 lint 归零；④ 共享资源空态文案 `public/ShareDate` → `public/ShareData`（中英双语）。
11. **首轮人工验收缺陷修复**：① 样例失败不再只给通用文案——`Cesium3DTileset.fromUrl` 失败统一带出「样例名 + 地址 + 状态码」（实测 baimo 远端 **403**），并修正其 `rootJsonUrl` 误指本地路径导致贴地采样退化；`normalizeImportError` 兜底串改为拼接错误类型/错误码/资源地址。② 美国摄影测量样例原用 `destination: boundingSphere.center` 把相机放进模型内部（高度掉到 11.62 m 黑屏），改为按包围球半径后退定位，全部样例补 `Math.max(1, …)` 半径下限。③ 本地 city 样例节点名由遗留的「腾讯建筑高度」更正为「镇远古城」。④ 2D↔3D 尺度校正改为以**解析高度**为基准测量与求解，消除 `curH × (targetG / measured)` 乘性反馈造成的 714.96 / 1244.69 高度累积漂移。⑤ 在线服务同地址重复提交按签名去重（进行中复用 Promise、1.5 s 内复用成功结果），修复「成功提示弹两次 + 导入记录两条」。⑥ 在线服务提交前补端点探测（仅 xyz / non-standard-xyz / vector-tile，仅网络层失败才拒绝），修复语法合法但主机不存在时注册出的幽灵节点。⑦ 验收方案 J5 预期修正：导入图层与绘制成果不跨刷新持久化，属既有设计。
12. **暂存区终审修复**：WMTS Capabilities 取消现在会中止本任务的请求，缓存只保留成功解析文档，失败重试不再复用挂起 Promise；WMS 元数据解析失败明确返回失败并保留现有服务；Cesium 隐藏时注销导入端口并中止未提交任务，迟到 SDK 资源仍被清理。新增 2D/3D 取消、重试与旧图层保留回归。

### V3.7.33 (2026-12-13) — 双引擎统一符号化与标注系统（含模板库、导出回路、TOC 编辑目标枚举与遗留修复，L2/L3）

> **版本归并说明**：按用户明确指令，本批暂存区全部改动（原内部版本 V3.7.33 / V3.7.34 / V3.7.35 三个分散条目）统一归并为唯一正式版本 **V3.7.33**——HEAD 为 V3.7.32。过程日志保留原文件名与正文，仅作追溯链；正式版本号一律以根 README 为准。发布前终审与整合见 [整合日志](../LLM_record/26-12/2026-12-13/2026-12-13-v3733-staged-review-and-consolidation.md)。

日志：[模板库与实景预览](../LLM_record/26-12/2026-12-13/2026-12-13-portrayal-template-showcase.md) · [统一表达主线](../LLM_record/26-12/2026-12-13/2026-12-13-unified-symbolization-labeling-implementation.md) · [随机模板与胶囊圆角](../LLM_record/26-12/2026-12-13/2026-12-13-portrayal-random-template-and-pill-radius.md) · [KML/KMZ 带样式导出](../LLM_record/26-12/2026-12-13/2026-12-13-kml-kmz-styled-export-roundtrip.md) · [编辑目标 TOC 枚举](../LLM_record/26-12/2026-12-13/2026-12-13-style-target-toc-enumeration.md) · [空边框色校验](../LLM_record/26-12/2026-12-13/2026-12-13-empty-border-color-validation.md) · [配方保留与 TOC 单击跟随](../LLM_record/26-12/2026-12-13/2026-12-13-label-recipe-and-toc-follow.md) · [Cesium 点击同步与双引擎枚举](../LLM_record/26-12/2026-12-13/2026-12-13-cesium-toc-select-and-engine-filtered-targets.md)。架构：[unified-portrayal](../Architecture/unified-portrayal.md)；接入：[portrayal-api](portrayal-api.md)。

1. **统一表达协议与双引擎编译**：引擎无关 `StyleDocument`、稀疏覆盖、来源策略（preserve/merge/replace）、有界规则与表达式、端口注册与串行事务（revision / bindingEpoch / 预览取消补偿）；OL Canvas/WebGL 与 Cesium Entity/材质池编译，TOC 符号·标注·规则编辑、多选 mixed、项目与独立注记、AI 双工具 `set_layer_style` / `set_layer_label`。
2. **模板库与预设**：DPR=2 Canvas `SymbolForge`、9 套点线面复合符号模板 + 4 套中英混排标注模板、点外缘安全偏移；双引擎 3×3 实景对比与 TOC 一键预览浮窗。
3. **随机模板统一入口**：OL/Cesium 导入统一走 `createRandomTemplatePresentation`（图形 + 标注模板、防连续重复）；绘制侧按面板显式意图决定「尊重面板或随机」；KML/KMZ/CZML 自带样式跳过随机；胶囊标注底板由直角改圆角（OL `Icon` / Cesium 派生 `Billboard`，位图不可用时回退原生文字）。
4. **KML/KMZ 带符号系统导出回路**：标准 KML 样式 XML（IconStyle/LineStyle/PolyStyle/LabelStyle）+ Document 级 `StyleDocument` sidecar + KMZ 点符号 PNG 资源，新增 KMZ 导出入口，第三方软件可见样式，本系统再导入可精确复现；颜色往返保留自身 alpha（transparent/短 alpha/HSL/现代 rgb 记法），已烘焙图标用白色调制避免二次调色变暗，图标读取失败拒绝整次导出。
5. **样式页签编辑目标 TOC 枚举**（原 V3.7.34）：移除虚拟 `绘制图形 (0)` 占位，新增 `collectStyleEditableLayerNodes` 由 `layerTree` 中 `actions.style === true` 节点生成编辑目标，空 TOC 显示空态；`usePresentationEditor` / `useBatchPresentationEditor` 去除 `'draw'` 特判，双语 `drawScope` 换为 `noEditableLayers`，跟随与批量寻址同步收敛。
6. **非胶囊标注模板空边框色校验**（原 V3.7.35）：`borderColor: ''` 作为「无边框」合法值放行，校验层仅对 `borderColor` 接受空串、其它颜色字段继续严格校验，服务层不再返回 `VALIDATION_FAILED`，覆盖样式页签模板、右键标注开关、KML/KMZ 回放等全部写入路径。
7. **独立注记表达式清除**：注记复用图层标签配置时清除继承的 `expression`（置 null），避免其优先于本次请求的固定文字求值导致注记显示错误。
8. **实机验收尾巴修复**：标注开关补丁改为「当前文档配方优先、模板仅兜底缺失字段」（`buildLabelVisibilityPatch`），关开标注不再把胶囊底板/圆角/字体冲成固定光晕配方，样式页与右键两条链路共用；TOC 单击活动层提升为 `useLayerStore.activeTocLayerId`，样式页按编辑目标列表校验后跟随，纯单击无需打开属性表即可切换目标，批量模式仍不切换。[过程日志](../LLM_record/26-12/2026-12-13/2026-12-13-label-recipe-and-toc-follow.md)；复测发现「点图层名」被 `.row-label` 的 `@click.stop` 拦截、`handleLabelClick` 对 layer 节点未发事件导致跟随失效，补发 `layer-selected` 后换选名字即时跟随（folder 触屏语义不变）。[真因日志](../LLM_record/26-12/2026-12-13/2026-12-13-b3-label-click-root-cause.md)
9. **Cesium 点击同步与编辑目标按引擎收敛**：`cesiumTocActions` 的 `layer-selected` 从「2D 专属吞掉」改为透传，3D 节点单击经通用链写 `activeTocLayerId`，样式页编辑目标即时跟随（flyTo 仍走 `view-layer`）；`useLayerStore` 新增 `styleEngine`（由 `is3DMode` / URL `view=` 同步），`editableLayers` 在 `actions.style` 之上按 `cesium:` 前缀过滤——2D 视图只列 2D、3D 视图只列 `[3D]`，切换时清掉跨引擎残留目标；补 Cesium 动作透传与双引擎枚举回归。[过程日志](../LLM_record/26-12/2026-12-13/2026-12-13-cesium-toc-select-and-engine-filtered-targets.md)
10. **遗留修复与验证**：Cesium 读回 `record.labelVisible` 种子（修 TOC 显示开而场景无标注）；OL 单文件 KML/KMZ 直传不再被随机覆盖；OL 文字 `offsetY` 方向、Cesium 派生实体污染导出/属性表、桥绑定旧 EntityCollection、矩形标签锚点、TOC 规则数值类型与过滤表达式保留、OL 箭头 replace 退化、高级绘制 presentation 同步等审查疑点逐一修复并补回归；结构树/日志/版本三处同步，门禁通过，全量单测 410/410、`vue-tsc --noEmit` 0 错误。

### V3.7.32 (2026-12-13) — 范围来源统一、影像往返增强、双引擎联动、架构/UI 清理与审查修复（L2/L3）

> **版本归并说明**：按用户明确指令，本批暂存区全部改动（原内部版本 V3.7.32–V3.7.40，共 9 次并行迭代）统一归并为唯一正式版本 **V3.7.32**——HEAD 为 V3.7.31。过程日志保留原内部编号与正文，仅作追溯链；正式版本号一律以根 README 为准。发布前终审与整合见 [终审日志](../LLM_record/26-12/2026-12-13/2026-12-13-v3732-final-review-and-release-consolidation.md)。

日志：[暂存审查与整合](../LLM_record/26-12/2026-12-13/2026-12-13-v3732-staged-review-and-consolidation.md) · [范围来源统一](../LLM_record/26-12/2026-12-13/2026-12-13-extent-source-unification.md) · [边框落层命令分派修复](../LLM_record/26-12/2026-12-13/2026-12-13-fix-export-extent-layer-command.md) · [边框落层事件转发修复](../LLM_record/26-12/2026-12-13/2026-12-13-fix-extent-layer-event-forwarding.md) · [tocWired 模板可见性修复](../LLM_record/26-12/2026-12-13/2026-12-13-fix-extent-picker-toc-wired.md) · [统一符号化与标注调研](../LLM_record/26-12/2026-12-13/2026-12-13-unified-symbolization-labeling-research.md)。

1. **范围来源统一（ExtentPicker 四来源）**：共享选择器扩展为框选 / 当前视图 / 上传边界文件（GeoJSON/KML/KMZ/SHP 及伴生文件、含 shp 的 zip）/ 从图层取范围，二三维对齐且**任何来源都绘制选区**；新增 `extentFromFile.ts` / `extentMetrics.ts` / `extentSourceRegistry.ts` / `extentFromLayers.ts` 纯函数模块；「从图层取范围」最终由选择器经 `olMap` 自枚举（`managedLayerId` 口径 + 要素几何优先 + 量级自适应投影），修复 provide 转发静默失效、透明菜单与 `tocWired` 原型 getter 模板不可见；「当前视图」自由比例内缩 92% 不贴死四至；范围度量（跨度/约 km/比例缩略框）下沉共用。[过程日志](../LLM_record/26-12/2026-12-13/2026-12-13-extent-source-unification.md)
2. **边框加入图层树（影像右键菜单）**：新增 `EXPORT_EXTENT_LAYER` 命令，把影像/瓦片范围固化为面图层经 `addUserDataLayer` 入 TOC（可显隐/样式/导出）；`computeLayerExtent()` 统一「显示边框 / 边框落层 / 从图层取范围」三处口径；修复命令被 `export-*` 兜底误判为 CSV、SidePanel emits 契约缺失导致事件丢失两处断点。[命令分派](../LLM_record/26-12/2026-12-13/2026-12-13-fix-export-extent-layer-command.md)、[事件转发](../LLM_record/26-12/2026-12-13/2026-12-13-fix-extent-layer-event-forwarding.md)
3. **坐标往返与提示词**：新增超分、道路、建筑、水体、植被、语义分割、风格化和地形晕渲 8 个方向，点击切换并复制，补齐双语与触屏交互；共享目录新增河南大学道路提取 GeoTIFF。[过程日志](../LLM_record/26-12/2026-12-13/2026-12-13-georef-prompt-presets.md)
4. **面板底图双向联动**：接通 OL/Cesium adapter 与容器的写入、读取和外部广播（`getBasemap` / `setBasemap` 失败拒绝 / `notifyExternalBasemapChange`），使 Georef/地图下载面板跟随地图底图并可主动切换；修复回灌、初始化与失败假成功问题，避免选择漂移。[过程日志](../LLM_record/26-12/2026-12-13/2026-12-13-basemap-panel-bidirectional-binding.md)
5. **Cesium 类型与导出**：以官方声明替代全量 any，修复航线、分析和导航的类型/私有 API 守卫；补齐 AI 三维 GeoJSON 无头导出，保留 billboard 点、多边形内洞及嵌套岛，并拒绝非法几何；工具能力描述同步双引擎。[过程日志](../LLM_record/26-12/2026-12-13/2026-12-13-l3-architecture-cleanup.md)
6. **共享面板与 TOC**：ControlsPanel 迁入 common/shell，引擎子面板全部经 domainPanelRegistry 注入；消除动态 Object.assign 混入，拆分上传共享区和样式页签（v-show 保活），修复切页签重置 CRS/共享扫描/样式表单的问题。
7. **UI 与资源清理**：下线 Font Awesome/BootCDN 与过时字体脚本，使用 Lucide/BrandIcon；收编 --ctp-* 令牌、清理重复动画及未用静态资产，统一路径工具与坐标 HUD 双语。[图标日志](../LLM_record/26-12/2026-12-13/2026-12-13-ui-icons-and-tokens-cleanup.md)、[资源日志](../LLM_record/26-12/2026-12-13/2026-12-13-code-and-asset-cleanup.md)
8. **PNG 截断回注**：仅缺 IEND 的输入补齐后严格解码，真正缺数据时提示重新上传；补齐无 IDAT 的头部截断判定，尺寸门禁后以 64 KiB 有界 zlib 校验拒绝半张图/缺校验尾/超量扫描行，并验证 RGB/RGBA 像素与地理范围不变。[过程日志](../LLM_record/26-12/2026-12-13/2026-12-13-georef-restore-truncated-png.md)
9. **文档治理与调研**：核销已落地技术债、归档过时 TODO（archive 28 篇 + 旧路径转向页），修正迁移后引用、开发指引及前后端/Docs 文件树；英文入口链接到版本 SSOT；交付 OL/Cesium 统一符号化与标注系统调研评审稿（中立协议/分引擎编译/能力矩阵/P0–P5 迁移，含 Mermaid，**待批准实施**）。[对账日志](../LLM_record/26-12/2026-12-13/2026-12-13-docs-and-todo-reconciliation.md)、[评审稿](../TODO/2026-12-13-unified-symbolization-labeling-plan.md)
10. **发布终审修复**：全量复核暂存 diff 后修复「从图层取范围」诊断快照残留——`buildExtentSourcesFromMap` 在无地图/无图层提前返回时未清零模块级 `lastExtentDiagnostics`，空态诊断行会显示与当前状态矛盾的受管/无范围计数；补 1 例回归。另修正 `extentFromFile.ts` 注释与函数粘连的格式缺陷。[终审日志](../LLM_record/26-12/2026-12-13/2026-12-13-v3732-final-review-and-release-consolidation.md)

### V3.7.31 (2026-12-13) — 双面板 UI 重构、技术债清理、属性表 P2-4 与首屏主包瘦身（L2）

> **版本归并说明**：按用户明确指令，本批暂存区全部改动（原内部版本 V3.7.31–V3.7.33，共 3 次并行迭代）统一归并为唯一正式版本 **V3.7.31**——HEAD 为 V3.7.30，本版即下一个正式修订号。过程日志保留原文件名与正文，仅作追溯链；正式版本号一律以根 README 为准。

日志：[底图浮层深色半透玻璃与一体化白卡重构](../LLM_record/26-12/2026-12-13/2026-12-13-layer-switcher-ui-redesign.md) · [Cesium 3D 高级控制台全页签 UI 重构](../LLM_record/26-12/2026-12-13/2026-12-13-cesium-tool-panel-ui-redesign.md) · [技术债清理、门禁补盲、属性表 P2-4 与主包瘦身](../LLM_record/26-12/2026-12-13/2026-12-13-backlog-p1-p2-batch-and-bundle-slim.md) · [暂存区批次 Review 与版本归并](../LLM_record/26-12/2026-12-13/2026-12-13-staged-batch-review-and-version-merge.md)

1. **底图浮层（`LayerControlPanel`）深色半透玻璃与一体化白卡**：`LocationSearch` 与底图选择器合并为顶部通栏白卡（`.switcher-card-stack`），选择器占满全宽、不再把底图名截断成 `29 Chi...`，搜出结果时自动拆分为独立圆角白卡；`.layer-switcher` 改基于 `--brand-primary-dark-rgb` 的半透主题渐变 + `backdrop-filter: blur(16px) saturate(150%)`，绿/蓝主题联动并按「外圆角 = 内圆角 + 内距」对齐同心圆角；底部工具条桌面/移动端同构（`.switcher-toolbar`），高清渲染改 `HD` 徽标、经纬线改 `Globe`（与 `Grid2X2` 瓦片网格区分），激活态去 `#38bdf8` 改白底主题深色胶囊；窄屏保留鹰眼避让与 ≥40px 触控命中区。
2. **Cesium 3D 高级控制台（`CesiumToolPanel` + `LilGuiControls`）全页签重构**：`.ctp-header` 升级为品牌渐变横幅 + `24px` 经纬网格纹理；页签栏更名 `.ctp-tabs` 消除与 `tool-panel-theme.css` `.panel-tabs` 同名串扰；场景概览格由 `<div>` 改语义化 `<button>` 并支持一键跳转「图层 / 模块」对应分组（`jumpToSection`）；四页签统一去常驻描边改分层投影，叠加层开关修复激活变墨绿圆点、`LilGuiControls` 去除双层套框；补齐 `≤420px` 窄屏换行护栏与 `prefers-reduced-motion` 降级。
3. **后端告警清零与配置门禁 F2 补盲**：`agent_chat/schemas.py`、`tiles/download/download.py` 将 Pydantic V1 `min_items`/`max_items` 换为 `min_length`/`max_length`，`test_realtime_stats.py` 改用 `content=`，`backend/pyproject.toml` 固定 `asyncio_default_fixture_loop_scope`；`Scripts/CheckConfigRegistry.py` 新增 `--root`，补齐 `publicRuntime.ts` 经 `positiveNumberEnv`/`csvEnv`/`boolEnv`/`strEnv` 传入的 `VITE_*` 字面量提取并同步扫描 `vite.config.ts`（纳管 `VITE_` 键 `13 → 25`），`Scripts/tests/test_maintenance_gates.py` 新增 2 项阻断回归。
4. **属性表（`AttributeTable`）P2-4 性能与体验**：`attrStoreHelpers.ts` 新增 `getRowSearchText()` 惰性物化检索文本，`computeDatasetSignature()` 改直接哈希 `featureId`/`geometryType`/`properties`；新增列宽 `localStorage` 持久化（`webgis_attr_col_widths_v1`，50 图层 LRU，`[80, 600]` 钳制，拖拽中不落盘、松手一次性写回）；工具栏接入 `UiPopover` + `UiMenu` 支持「导出当前视图 / 导出全部行」双模式；新增 `tests/attribute/attrStoreP24.test.ts` 4 例单测（含 `layerId` 主键回归）。
5. **`HomeView` 首屏主包拆包瘦身**：`basemapLayerFactory.ts`、`vectorTileStyleAdapter.ts`、`olRemoteServiceAdapter.ts` 将 `ol-mapbox-style` 改动态 `import()`；`MapContainer` 将 `FengShuiCompassSvg` / `PalaceExplanationPanel` / `MapSwipeController`、`ControlsPanel` 将 `AdministrativeDivisionPanel` 改异步按需挂载并补 `v-if`；`HomeView.ts`/`MapContainer.ts`/`AttributeTable.ts` 移除 `@/stores` 聚合桶改直导。`HomeView-*.js` 自 `1,278.02 kB` 降至 `908.74 kB`（gzip `353.31 → 265.27 kB`）。
6. **自定义远程服务刷新语义与 Code Review 收口**：自定义 XYZ/MVT 刷新恢复后默认在 TOC 保持隐藏（`visible: false`，避免自动叠加遮挡地图与发起无意义瓦片请求），由用户按需显隐；Review 修复三处潜在缺陷——列宽持久化改以 `layerId` 为主键（原按图层名导致同名图层串用列宽、重命名即丢失）、列宽拖拽补 `pointercancel` 兜底（触屏中断不再残留 `col-resize` 光标且确保落盘）、`.overview-tile` 由 `<div>` 转 `<button>` 后补 `font: inherit` 恢复字体继承；`README` 首页配图改为 `georef-ai-preview.webp`（370 KB → 115 KB）并统一为 4×2 预览表。
7. **TODO 对账与 UI 基线收紧**：`bugfix-optimization-plan.md` 销项 `_get_user_today_usage_sync`（V3.7.26 已修）、`CheckConfigRegistry F2` 与 `P2-4` 已落地项；执行 `CheckUiConventions.py --update` 将硬编码色值基线由 `841` 收紧至 `819`（两轮：`841 → 827 → 819`）。

### V3.7.30 (2026-12-12) — 遗留集中收口、影像坐标往返增强、Turnstile 加固与 UI 原语对齐（L2/L3）

> **版本归并说明**：按用户明确指令，本批暂存区全部改动（原内部版本 V3.7.30–V3.7.32，共 3 次迭代）统一归并为唯一正式版本 **V3.7.30**——HEAD 为 V3.7.29，本版即下一个正式修订号。过程日志与方案文档保留原文件名与正文，仅作追溯链；正式版本号一律以根 README 为准。

日志：[遗留收口与暂存区 Code Review](../LLM_record/26-12/2026-12-12/2026-12-12-legacy-backlog-closeout-and-review.md) · [坐标往返框选宽高比预设与提示词动态注入](../LLM_record/26-12/2026-12-12/2026-12-12-georef-aspect-ratio-presets.md) · [遗留第二批实施与验证](../LLM_record/26-12/2026-12-12/2026-12-12-legacy-todo-followthrough.md) · 架构：[天地图矢量属性保留与派生字段对齐](../Architecture/2026-12-12-tdt-properties-alignment.md) · [认证与远程子层边界](../Architecture/2026-12-12-auth-and-remote-sublayer-boundaries.md) · 方案：[遗留任务集中收口方案](../TODO/2026-12-12-legacy-backlog-closeout-plan.md) · [第二批实施清单](../TODO/2026-12-12-legacy-todo-followthrough-plan.md)

1. **安全、认证与 CI 门禁对齐**：删除与 `Force_command.md` 冲突的 `.github/workflows/dependabot-automerge.yml`，恢复 `.github/dependabot.yml` 忽略 `minor`/`patch`（仅跟 `major` 与安全更新）；`.github/workflows/pre-check.yml` 接入 7 项自定义仓库门禁（结构树、文档完整路径与 TODO 索引、配置登记、域依赖、Vue 范式、UI 约定、版本一致性），新增 9 项门禁 fixture 回归，并执行零告警 ESLint 与 vue-tsc。后端 `email_service.py` 改为 465 隐式 `SMTP_SSL`、25/80/587 强制 `starttls()` fail-closed，新增 `test_email_service_tls.py`；修复 `test_db_transient_corruption.py` 并发测试缺 `check_same_thread=False` 的假绿。完成 Turnstile `off`/`log`/`enforce` 前后端链路、运行时公开配置、一次性挑战生命周期及忘记密码弹层内宿主，并补齐发码独立 IP 窗口（`SEND_CODE_IP_MAX_REQUESTS`/`SEND_CODE_IP_WINDOW_SECONDS`）。
2. **AI 影像地理重建增强与图层边框**：正式包装为「AI 影像地理重建」（同步更新首页非对称双主卡展示、TopBar 入口与 README 4×2 预览表）；在 `georefAspectRatio.ts` 新增 `1:1`、`9:16`、`3:4`、`4:3`、`16:9` 与 `free` 六档比例预设及 `EPSG:3857` 几何换算纯函数；为 `ExtentPicker` 新增向后兼容可选 prop `aspectRatio`；`GeorefStudio` 新增比例单选网格与动态提示词注入。后端 `georef_engine.py` 新增 `max_zoom` 封顶与 `_resolve_valid_zoom` 高缩放层级空瓦片/占位图自动探测回退（`test_georef_zoom_fallback.py`）。OL 图层树新增栅格/瓦片图层地理边框切换（`toggleUserLayerExtent`）。
3. **天地图矢量全属性保留与派生对齐**：`tdt/decode.ts` 在 CE 数字化前留存 `rawProps` 快照；`tdt/topology/props.ts` 新增 `mergeRawProperties`（按顺序首个非 `null/undefined` 优先，`0/false/""` 保留）；`builders.ts` 让 CE/AP/CK/BM 全链路保留原始字段，修复 CK/BM 几何去重吞属性及 `respt` 挂名回填顺序问题。
4. **OL 行政区划、z-index 带分离、自定义远程服务与子层透明度**：新增 `administrativeDivisionSearch.ts` 并为 `fiveLevelDistrictClient.ts` 接入 `AbortSignal`，支持 ≥2 字符服务端跨级搜索与 `lng,lat` 点查；`zIndexBands.ts` 拆分出 `BASEMAP (0~49)` 与 `BASEMAP_SWIPE (50~99)`，消除与 `REMOTE_SERVICES (100~149)` 的重叠；`remoteServices.ts` 实现自定义 XYZ/MVT 刷新后自动恢复 TOC 注册并默认隐藏（`visible: false`，避免启动自动发瓦片请求或遮挡地图，由用户在 TOC 按需点击显示或移除），补齐 WMS/WMTS/ArcGIS 独立子层透明度与 WMS 按初始 `LAYERS` 对齐的样式映射。引擎切换增加真实编排回归（`homeEngineSwitch.test.ts`）与有效视图选择（`resolveOlViewForConversion.ts`）。
5. **UI 原语层扩建、`<select>` 清零与 P3 迁移**：新增 `useAnchoredPosition.ts`、`selectOptions.ts`、`UiEmpty`、`UiMenu`、`UiPopover`、`UiTabs`，升级 `ThemedSelect`，替换全仓剩余 19 处原生 `<select>`；修复 `zh-CN/admin.ts` 乱码词条、`TOCPanel.vue` CRS 选项分隔符、`TOCTreeItem.ts` 全局指针捕获放行 `.themed-select-menu`；完成 UI P3 分类迁移（数值 `z-index` 82→0、内联 SVG 61→58），并在 Code Review 收尾中将 `HomeView.vue` 硬编码色值替换为主题 CSS 变量（843→839）。
6. **跨域依赖归零、门面拆分与 TODO / 结构树收口**：新增 `domainPanelRegistry.ts` 由 `app/HomeView.ts` 注入懒加载 loader，消除 `common→ol` 与 `ol→cesium` 反向引用；`auth.ts` 改为轻量类型门面、`authEndpoints.ts` 按需加载以消除认证混用导入告警；更新 `Docs/TODO/README.md` 及历史方案状态、归档 3 份已完成方案至 `Docs/TODO/archive/`，同步 `frontend-structure.md` / `backend-structure.md` / `project-structure.md`（补登 `test_georef_zoom_fallback.py`）。

### V3.7.29 (2026-12-12) — 栅格背景透明（NoData）+ 坐标回注保留 PNG 透明通道 + 移动端图层面板修复 + 坐标文件自动回填（L2）

> **版本归并说明**：按用户明确指令，本批暂存区全部改动（内部迭代号 V3.7.29–V3.7.31，共 3 次迭代）统一归并为唯一版本 **V3.7.29**——HEAD 为 V3.7.28，本版即下一个正式修订号。过程日志保留原文件名与正文不改写，仅在文首补记归并说明作为追溯链；日志正文里出现的 V3.7.29–V3.7.31 均为当时的内部迭代号，**不代表已发布版本**（正式版本号一律以根 README 为准）。

日志：[栅格 NoData 与回注透明保留](../LLM_record/26-12/2026-12-12/2026-12-12-raster-nodata-transparency.md) · [修复回注响应头遗留 nodata 读取](../LLM_record/26-12/2026-12-12/2026-12-12-fix-georef-restore-nodata-keyerror.md) · [三维接回文件 alpha 波段](../LLM_record/26-12/2026-12-12/2026-12-12-cesium-raster-alpha-band.md) · [修复三维忽略透明通道](../LLM_record/26-12/2026-12-12/2026-12-12-fix-cesium-ignore-raster-alpha.md) · [移动端面板溢出修复](../LLM_record/26-12/2026-12-11/2026-12-11-fix-mobile-layer-panel-overflow.md) · [坐标文件自动回填](../LLM_record/26-12/2026-12-11/2026-12-11-georef-sidecar-autofill.md) · [本批归并与 Code Review](../LLM_record/26-12/2026-12-12/2026-12-12-v3730-batch-consolidation-and-review.md) · [暂存区 Code Review 与 V3.7.29 归并](../LLM_record/26-12/2026-12-12/2026-12-12-v3729-staged-code-review.md) · [暂存区 Code Review：全黑与 NoData 解析修复](../LLM_record/26-12/2026-12-12/2026-12-12-raster-nodata-code-review-fixes.md)

#### 一、栅格背景透明（NoData）与坐标回注透明保留

1. **症状**：导入的 TIF 里 `0` / `255` 这类背景值被当成正常像素渲染成黑/白实心块；系统没有任何入口把某个值声明为背景。坐标往返更严重——AI 输出的透明底 PNG 回注后，alpha 被合成到白底，透明区直接变成一块白斑，且无法还原。
2. **根因（渲染侧）**：单波段路径本来就有 NoData 掩膜（`style.color` 的 `case` 分支），但**多波段完全没有**：`convertToRGB: 'auto'` + 无 `style` 时由 OL 默认着色器直通 RGB，既不看 GDAL NoData，也没有用户可改的入口。更隐蔽的是：一旦给多波段补上显式 `style`，OL 自动挂接的 alpha 通道（`color.a = getBandValue(nodataBandIndex)`）就会失效——两件事必须同时做对，否则「设了 NoData 但透明没了」。
3. **根因（回注侧）**：`restore_geotiff()` 里 `canvas.paste(rgba, mask=rgba.getchannel("A"))` 把 alpha 合成到白底，只写 3 波段 RGB。透明信息在第一步就被丢弃，之后无论前端怎么渲染都救不回来。
4. **新增右键菜单**：TOC 图层右键 → 「背景透明（NoData）」，菜单内嵌输入（支持单值 / 多值 / 连续区间，见第 16 条；含 `0` / `255` 两个常用值一键试、留空=清除）。只在栅格图层出现（`actions.nodata`），改完立即重算渲染并回写 TOC 显示当前规格。
5. **多波段统一 `normalize: false` + 显式颜色缩放（「整幅全黑」的根因修正）**：第一版用自定义 `style.color` 表达透明度，实机导入后整幅全黑。根因是**归一化口径不一致**——`normalize: true` 下 OL 把 tile 数据写成 `Uint8Array`，`['band', n]` 返回的是**已归一化的 0~1**，而样式又按 0~255 口径写 `['/', ['band', n], 255]`，结果恒约 0.002 → 黑。现改为：source 一律 `normalize: false`（`['band', n]` 拿到原始值，NoData 比较是精确整数比较），颜色缩放由 `resolveBandBounds()` 按数据类型值域（uint8 → 0~255、int16 → -32768~32767、float → 0~1）在表达式里显式完成。代价是单/多波段都必须给显式 style（OL 默认 style 在原始值域下会溢出成白/黑），换来的是「一个值域口径」贯穿 NoData 判定与颜色渲染。
6. **多波段掩膜语义是「所有数据波段同时命中」**：逐波段求「是否命中规格」，再取 `all`。用「任一命中」会把纯红像素（G=B=0）整片判成背景——这是这类功能最典型的视觉事故。
7. **回注改为 4 波段 RGBA**：只要 PNG 有 alpha 且**确有**非不透明像元，就写 `count=4` + `photometric=RGB` + `ALPHA=YES`（GDAL 把第 4 波段登记为 `ColorInterp.alpha`），并保留 0~255 的真实 alpha 值；alpha 全 255 时仍写 3 波段（不给普通照片白付 25% 体积）。**不写 GDAL 内部 mask**：GTiff 的内部 mask 会被压成 1 bit，半透明软边缘会被削平成 0/255，而 alpha 波段能保住原值。
8. **为什么这样就够**：OL 的 `GeoTIFFSource` 在「4 波段 + 无 mask」时 `bandCount=4`、`nodataBandIndex` 未定义，纹理按 `gl.RGBA` 上传，默认 style 直接用第 4 通道做 alpha 合成——透明区导入后仍然是透明，且软边缘不被削平。已用 geotiff.js 实测回读：`spp=4`、`ExtraSamples=[2]`、`PhotometricInterpretation=2`、无 nodata。
9. **配套**：新增响应头 `X-Georef-Alpha-Preserved`（并加入 CORS `expose_headers`，否则跨源下前端读到 `null`，属静默降级）；面板据此显示「已识别透明背景」提示。非地理参考栅格改 NoData 时重绘预览并整体换 `ImageStatic` 源（OL 的 `ImageStatic` 没有 `setUrl`）。
10. **顺带修掉的隐患**：① `buildRgbaFromBands` 的分块渲染进度文案引用了不存在的 `name`（>400 万像素的非地理参考图一进分块就抛 `ReferenceError`）；② 采样器闭包捕获创建期的 NoData 值，改值后点选仍报旧值——改为读取可变容器。
11. **实机反馈修正——「导入后什么都没有」**：Gemini 这类平台被要求「框选要素并上色」时，产物常是**透明画布 + 只在被标注要素处不透明**的 PNG（实测样例 96.8% 像元 `alpha=0`，只剩几条深绿水系）。忠实保留 alpha 的结果就是「地图上几乎什么都没有」。新增 `evaluateAlphaLayout()`：透明占比 ≥90% **且**透明区 RGB 仍有影像内容（亮度标准差 ≥6，纯色衬底不算）时，**默认按 RGB 显示**并弹一条可关闭的说明提示（附一键改回的路径）；同时右键菜单新增「忽略透明通道（按 RGB 显示）」勾选项与「96.8% 透明」提示，用户可随时来回切换。**该默认值已回退**——实机验证自动忽略会把透明区底下那层低对比度灰层整幅揭开，反而更奇怪，现一律默认按文件 alpha 显示（详见第 15 条末段）。检测只对 ≤500 万像元的影像做（AI 回注产物长边 ≤2048，而 geotiff.js 的 `width/height` 重采样会先全量解码，不能对两万见方的正射影像开这个口子）。
12. **验证**：`vue-tsc --noEmit` 0 错误、`eslint` 0 问题；新增前端单测 13 例（source 选项形状 + 单波段色带掩膜 + 退化产物判定，`npx vitest run tests/raster`）与后端回归 6 例（`pytest tests/test_georef_restore_alpha.py`，覆盖透明/不透明/RGB/半透明/透明像素 RGB 不被改写/路由响应头契约）全部通过；结构树 / 域依赖 / 范式 / 配置登记 / UI 约定（色值 976↓）/ 版本一致性全绿。
13. **修复回注 500（同批收尾）**：路由层仍按上一版 nodata 方案读 `result["nodata"]`，而引擎改为只返回 `alpha_preserved` / `transparent_ratio` / `band_count`，导致 GeoTIFF 明明写成功却在组装响应头时抛 `KeyError: 'nodata'`、HTTP 500。删除该遗留响应头块并修正 alpha 注释（第 4 波段是 GDAL alpha，不是 1-bit 内部 mask），透明底回注恢复 200 且 `X-Georef-Alpha-Preserved` 可被前端读取；新增 HTTP 层回归 1 例，`pytest tests/test_georef_restore_alpha.py` 6/6 通过（含原引擎 5 例）。
14. **三维接回文件 alpha 波段（同批收尾）**：Cesium 侧 `renderGeoTiffToCanvas()` 此前只取前 3 个样本作颜色、alpha 恒为 255，回注产物在 3D 里透明区会退化成实心色块。新增 `readAlphaBandIndex()`（`ExtraSamples` 含 1/2 且波段数为 4 或 2）与 `applyAlphaBandToImageData()`，alpha 原样取自文件波段；NoData 判定同步改为**只比数据波段**（alpha 不参与「全部波段都等于」），与二维口径一致。附带修正：geotiff.js 的 `fileDirectory` 字段是延迟解析的，直接属性访问恒为 `undefined`，原光度解释读取使「调色板 / CMYK / YCbCr 走 `readRGB()`」分支永不命中，改为 `getValue()`。新增 12 例单测（`npx vitest run tests/raster` 共 23 passed）。
15. **修复三维「忽略透明通道」勾选态（同批收尾）**：三维虽已能读文件 alpha，但 `ignoreAlpha` 整条链缺失——`CesiumLayerRecord` / TOC 节点无 `rasterAlphaBand` 与 `ignoreRasterAlpha` 字段（菜单 `v-if="item.alphaBand"` 恒 false），`cesiumTocActions` 丢弃 `ignoreAlpha`，`renderGeoTiffToCanvas()` 也没有忽略开关。补齐字段透传（store → adapter → dataImport → renderer）并把勾选态写回 record 触发 TOC 刷新；忽略时 alpha 恒 255，但 NoData 仍只比数据波段（新增 `nodataBandCount` 形参，避免 alpha 被重新算进「全波段同值」）。三维默认仍忠实保留透明度，是否忽略由用户主动勾选。**同批另修二维最后一公里**：`useMapBootstrap` 注册到 Action Router 的 `setUserLayerNodata` 包装此前只解构 `layerId` / `nodataValue`，把 `ignoreAlpha` 丢掉，导致二维菜单同样点了不取消；现与三参契约对齐。**实机图反馈后追加**：取消二维「透明占比 ≥90% 且透明区 RGB 有内容 → 自动忽略 alpha」的默认值，二维/非地理参考两条路径一律默认忠实按文件 alpha 显示；该信号只保留为提示，用户想看 RGB 底图再主动勾选——此前自动忽略会把 AI 产物透明区底下保存的灰色原影像整幅揭开，出现灰底与灰白毛边。**最终按用户要求删净提示**：移除 `sampleAlphaLayout()` / `evaluateAlphaLayout()` 在两条导入链路的调用与透明占比警告，正常读取 alpha 不再弹「96.8% 透明」提示。
16. **最终形态（按用户口径收敛）**：用户明确「有透明波段就自动读取；没有的话就指定 NoData 值」，据此把方案收敛为两条规则——① **有 alpha 波段自动按 alpha 显示**，不需要任何开关；② **没有 alpha 才用 NoData**，且 NoData 输入升级为**规格文本**：单值 `5`、多值 `0,255`、连续区间 `0-10`（`~` / `..` 同义）、可混写 `0,255,100-120`。规格由 `parseNodataSpec()` 统一解析（负数区间 `-10--5` 不会被拆成两个单值；非法写法**报错而非静默丢弃**），匹配由 `nodataSpecMatchesAll()` 保证「所有数据波段都命中」。配套**删除「忽略透明通道」整条链路**（菜单勾选项、`ignoreAlpha` 参数、`bands` 裁剪、二维/三维字段透传），因为该开关在「有 alpha 自动读」之后没有任何使用场景。改 NoData 现在**只换 style**：不重建 source、不重载瓦片、无并发重入，输入即所见。`vue-tsc --noEmit` 0 错误、改动文件 eslint 0 问题；`vitest run tests/raster` 44 passed、`vitest run` 全量 81 passed。
17. **暂存区 Code Review 修复（本版收尾，不 +1 修订号）**：按 §0 优先级 1（本批已由用户明确指令归并为唯一版本 V3.7.29），本次修复并入本条目不新开版本。
    ① **阻断级：三/四波段 TIF 整幅全黑**。`buildMultibandColorExpression()` 把颜色缩放到 0~1 后传给 `['color', r, g, b, a]`，而 OL 编译 GLSL 时会把 r/g/b **再除以 255**（`vec4(r / 255.0, …)`，alpha 不除）→ 8 位值 169 变成 169/255/255 ≈ 0.0026 → 量化后为 0。修复：缩放目标改为 **0~255**，编译后每个通道只除一次（单波段色带用的是 0~255 字面量，故一直正常，与实机现象吻合）。
    ② **`parseNodataSpec()` 拒绝指数写法**：GDAL 把 float32 NoData 写成 `-3.4028234663852886e+38`，number 经 `String()` 往返必然指数化，早期正则一律报错 → 调用方丢弃规格 → float 影像「声明了 NoData 却没生效」。单值正则已扩展（区间仍不支持指数，避免与「两个单值」歧义）。
    ③ **二维 `GDAL_NODATA` 截尾**：`getGDALNoData()` 无条件截掉最后一个字符（`-9999` → `-999`）。读取器下沉到 `@common/data-import/rasterUtils` 并二维/三维共用。
    ④ **不可表达字面量显式化**：`|v| ≥ 1e21` 的字面量在 JS 里必然是指数写法，写进 style 会让着色器编译失败（整幅消失），故只能跳过；原注释谎称「source 级掩膜仍生效」而该机制已删。现改为导入期 `console.warn`、改值期直接抛 `NODATA_APPLY_FAILED`，根治方案记 TODO **P0-6**（改回 source 级 `nodata`）。
    验证：新增 GLSL 编译断言 3 例（直接调 OL `buildExpression` 断言「每通道只除一次」）+ `readGdalNoData` 4 例 + 指数写法用例；`vitest run tests/raster` **53 passed**、`vitest run` **84 passed**、`vue-tsc --noEmit` 0 错误、`pytest tests/test_georef_restore_alpha.py` 8 passed、六项门禁全绿。

#### 二、移动端图层面板修复

1. **根因**：窄屏（`max-width:768px` 或 `pointer:coarse`）下 `.layer-switcher` 用**固定 `height: calc(...)` = 125px** 把三行压平。搜索出结果后 `LocationSearch` 插入结果列表（`max-height:210px`）+ 扣费条 + 分页，内容约 330px；`flex` 子项的 `min-height:auto` 不允许收缩到内容以下，`.main-row`（`flex:1; min-height:0`）被压到 0，于是**分页与工具行溢出到面板背景之外**。面板没有 `overflow:hidden`，两者直接画在地图上——工具行本身只有 `rgba(255,255,255,.12)` 的浅色蒙层，离开深色底就成了「透明」。
2. **修复**：`height` → **`min-height`**。三行 + 间距 + 内距之和恰好等于 125px，故常态外观逐像素不变，有结果时自然长高；`.is-collapsed` 补 `min-height: 0`（否则折叠胶囊被托到 125px）。V3.7.25 的令牌体系保留，`height:auto` 的 `:has()` 兜底规则保留为显式声明。
3. **面板不出屏**：`LocationSearch` 新增触屏媒体查询，结果列表 `max-height: min(210px, 32vh)`；否则长列表会把面板顶出屏幕下沿（横屏 `max-height:500px` 也命中同一档）。
4. **顺带修对比度**：分页页码默认 `#4f6157`（为浅底设计），而本组件只在深绿面板里使用，实测几乎读不出——由宿主 `.layer-switcher :deep(.page-text)` 改为 `rgba(255,255,255,.86)`，不动子组件默认值。分页按钮同时补到 ≥40px 触屏目标（原约 26px 高）。
5. **验证**：用最小复现页（复刻面板 CSS + 390×844 移动视口）在 Chrome 中前后截图对比——修复前面板背景在扣费条处截断、结果列表/分页/工具行悬在地图条纹上；修复后三者全部落在连续深色面板内，页码清晰可读。`vue-tsc` 0 错误、`eslint` 0 问题、UI 约定门禁色值仍 976↓、版本一致性恢复通过。
#### 三、坐标文件自动回填

1. **导出即回填**：`exportPng()` 成功后，把本次导出的 `.georef.json` 以 `File` 形式写入第 3 步的「坐标文件」输入，用户不再需要「下载 sidecar → 再手动选回来」两步。元数据本来就在内存里（`metadataToBlob` 的产物），此前却要求用户先落盘再上传，属纯流程冗余；而外部平台重编码会清掉 PNG 内嵌 `tEXt`，漏做这一步会直接让回注 400。
2. **覆盖策略**：仅在「空位」或「上次也是自动回填」时覆盖。用户手动选过的文件代表明确意图（例如要拿旧坐标回注新图），不能被一次导出悄悄替换；移除文件或手动重选即清除「自动」状态与提示。
3. **防静默错位**：自动回填的提示文案带上本次导出的 `{w}×{h}` 与 WGS84 范围。若用户导出两次（换档位或改框选）后拿前一次的图回注，侧栏元数据已属于另一次导出，范围不一致会造成静默错位——把尺寸与 bbox 写进提示即可一眼对照。
4. **文案**：新增 `georef.sidecarAutoFilled`（中英，带 `{w}`/`{h}`/`{box}` 占位符）；`sidecarHint` 由「请同时保存此文件，还原时可补传」改为「本次会话已自动带入，仅刷新页面/换设备时才需下载补传」，与新行为一致。
5. **验证**：`vue-tsc --noEmit` 0 错误、`eslint` 0 问题、`georef.*` 中英键 50/50 对齐（无缺键/多余键）、结构树 800/800 / 配置登记 164 key / 域依赖 0 / 范式 76 / UI 约定（色值 976↓）/ 版本一致性全绿。

#### 四、本批 Code Review 修复与归并收尾（V3.7.29）

1. **NoData 失败不再静默**：统一动作路由新增 `dispatchLayerActionAsync(action) → { handled, result, error }`——同步版只回答「是否被消费」，异步处理器的结果与 rejection 都被压进 `lastDispatchError` + `console.warn`，调用方无从判断。`handleSetLayerNodata` 改用它，`result.success === false` 或未消费时 `message.error`（`NODATA_INVALID` / `NODATA_APPLY_FAILED` / `NOT_RASTER` / `LAYER_NOT_FOUND` 全部有提示），不再出现「点了没反应也不报错」。
2. **非法 NoData 输入不再静默清除**：分发层原先把非有限数值兜底成 `null`（null = 清除），会把用户已调好的背景值悄悄抹掉；现在改为 `message.warning` + 终止。菜单输入框同步由 `type="number" step="any"` 改为 `type="text" inputmode="decimal"`——`number` 输入框会先把非法文本清空，用户只会看到「值被清掉了」；触屏档的输入框 / 应用按钮 / 常用值胶囊 / 勾选行统一补到 ≥40px。
3. **2 波段（LA / 双波段数据）预览拉伸区间修正**：`buildRgbaFromBands` 在非 RGB 时三通道都取第 1 波段，但 G/B 用了**第 2 波段**的 min/max 做拉伸，灰度被按另一个波段（可能是 alpha）的量级重映射 → 颜色整体跑偏；现改为非 RGB 时三通道统一用第 1 波段自己的统计。
4. **回注接口不再回显内部异常文本**：导出 / 回注两处 500 由 `detail=f"...：{str(exc)[:120]}"` 改为通用文案 + `logger.exception`；`Image.open` 的异常不再拼进 `ValueError`。尺寸校验同时**前置到解码之前**（`Image.open` 只读文件头，像素尚未进内存），`DecompressionBombError` 单独报错，`MemoryError` / `KeyboardInterrupt` 不再被降级成业务错误；回读校验新增「波段数一致」与「第 4 波段已登记为 alpha」两条断言。
5. **三维 NoData 的重入与失败一致性**：新增 `rasterNoData.ts`——per-id 重入令牌（连点只让最后一次落地）、await 前取好图层句柄、await 后校验「令牌未过期 / 记录未销档 / 图层仍在 `imageryLayers` 内」、整段 try/catch + `finally` 回收未被接管的 Blob URL（防泄漏）；`cesiumLayers.setNoData` 改 async，**只有 adapter 返回 `true` 才回写** `nodataValue` / `ignoreRasterAlpha`；`geoTiffUtils.ts` 补 LA（`spp===2` 且文件带 alpha）分支，灰度 + alpha 不套高程色带。
6. **移动端分页不再溢出**：`LocationSearch.vue` 的 `.pagination` 补 `flex-wrap: wrap`——面板在窄屏下会收缩，不换行时三个子项会被挤到容器外。
7. **验证**（归并后的最终状态）：`vue-tsc --noEmit` exit 0；`eslint src tests` exit 0；`npx vitest run` **10 files / 81 passed**（`tests/raster` 44 例）；后端 `pytest tests/test_georef_restore_alpha.py tests/test_georef_throttle.py tests/test_cors_middleware.py` **19 passed**；版本一致性 OK V3.7.29 / 结构树 801=801 / 配置登记 164 key / 域依赖 0 / 范式 76 / UI 约定（84·19·63·976 全部持平或低于基线）全绿；平台红线 §11.2 自查仅命中已知假阳性（`xray` → 体积云 `maxRayDistance`），`deploy/.env` 生产基线未被触碰。
8. **两条链路的收尾合并**：本会话（review/加固）与并行会话（二维渲染重构）最终收敛到同一套口径，收尾时完成三件事——① **三维侧同步删除 `ignoreAlpha`**：`cesiumTocActions` / `useCesiumLayerAdapter` / `cesiumLayers` / `cesiumLayerNodeBuilder` / `rasterNoData` / `geoTiffUtils` 全链路清空，`renderGeoTiffToCanvas(image, nodataSpec)` 只收规格；② **三维 NoData 支持多值/区间**：原实现 `Number(nodataValue)` 会把 `0,255` 判成非法并静默拒绝，现改为 `parseNodataSpec` + `nodataSpecMatchesAll`，`geoTiffUtils` 的 4 处 `isNoDataValue` 全部换掉；③ **测试同步**：`tests/raster/rasterNodataStyle.test.ts` 与 `cesiumRasterAlpha.test.ts` 改断言到新契约（`setNoData(id, '0,255')`、`specOf()` 辅助），`tests/raster` 44 例全绿。侧发现（非地理参考预览未接入 LA alpha、`/estimate` 与 `_read_embedded_metadata` 仍回显异常片段、`rasterAlphaBand` 在二维已无消费方）已记入 [bugfix-optimization-plan.md](../TODO/bugfix-optimization-plan.md)。

#### 五、遗留 Bug 修复（本版收尾，按用户要求把侧发现全部落地，不 +1 修订号）

1. **P0-6 float32 影像 NoData 静默失效**：OL 的 `numberToGlsl` 只对不含 `.` 的字符串追加 `.0`，故 `1e-7` 会被拼成非法 GLSL `1e-7.0`，但 `-3.4028234663852886e+38` 尾数带 `.` 会原样输出、是合法 GLSL 字面量。旧 `isGlslSafeNumber` 用 `/e/i` 一刀切，误杀 float32 哨兵 → 二维 float 影像声明的 NoData 完全无效。判据改为与 OL 一致，哨兵现在生成「所有数据波段都命中」掩膜；新增 GLSL 编译断言验证字面量可编译。
2. **非地理参考预览忽略 LA（2 波段）alpha**：alpha 判据下沉为 `rasterUtils.detectAlphaBandIndex` SSOT（ExtraSamples 1/2 且波段数 4/2，不按波段数猜）；Worker 透传 `alphaBandIndex`，小文件 / Worker 两条路径都算出 alpha 统计并传给 `buildRgbaFromBands`；RGB+NIR 四波段无 alpha 时不再把 NIR 当透明度。新增 6 例判据单测。
3. **后端两处异常回显**：`_read_embedded_metadata` 的 PIL 解码异常、`/estimate` 的兜底异常不再拼进响应 detail，统一改通用文案 + `logger.exception`；新增 HTTP 层回归 1 例锁定内部路径不泄露。
4. **三维 NoData 异步时序**：`cesiumTocActions` 的 `set-layer-nodata` 分支改为 `void Promise.resolve(...).catch(...)` 消费异步结果，消除未处理 rejection（分发器保持同步 boolean 契约）。
5. **死字段与测试补齐**：删除三维侧只写不读的 `rasterAlphaBand`（5 处，全仓 0 命中）；把重入令牌 / Blob 回收抽成纯函数 `createNoDataRunGuard` / `shouldRevokeBlobUrl` 并补 3 例单测；修正 `rasterLayerFactory` 悬空且过时的 JSDoc。
6. **验证**：`vue-tsc --noEmit` 0 错误；改动文件 eslint 0 问题；`vitest run` **10 files / 100 passed**（`tests/raster` 63 例）；后端 `pytest tests/test_georef_restore_alpha.py` **9 passed**；版本一致性 OK V3.7.29 / 结构树 801=801 / 配置 164 key / 域依赖 0 / 范式 76 / UI 约定全绿；平台红线 §11.2 自查禁项 0 命中、生产基线未被触碰。

### V3.7.28 (2026-12-11) — 在线人数统计加固 + 瓦片下载回主后端 + GeoTIFF ↔ PNG 坐标往返（L2/L3）

> **版本归并说明**：按用户明确指令，本批暂存区全部改动（内部迭代号 V3.7.28–V3.7.37，共 10 次迭代）统一归并为唯一版本 **V3.7.28**——HEAD 为 V3.7.27，本版即下一个正式修订号。10 篇过程日志保留原文件名与正文不改写，仅作追溯链；日志正文里出现的 V3.7.29–V3.7.37 均为当时的内部迭代号，**不代表已发布版本**（历史批次 V3.7.20 / V3.7.24 同样借用过这两个号段作内部编号，正式版本号一律以根 README 为准）。
> **合规边界**：本批恢复的是**本地下载管线**——后端 `httpx` 直连瓦片模板、`rasterio` 在本地合成 GeoTIFF，不是代理中转；**不恢复** `/proxy/*`、`/tiles/*` 纠偏/直通代理（平台红线禁项）。`download_router` 与 `georef_router` 由 `backend/app.py` **无条件挂载**（本地与 HF 共用同一份入口），因此 HF 上这两组路由是可达的；是否开放属部署方的平台政策决策，当前**没有**环境开关。

日志：[在线人数统计加固](../LLM_record/26-12/2026-12-10/2026-12-10-online-presence-hardening.md) · [恢复瓦片下载后端与双模式增强](../LLM_record/26-12/2026-12-11/2026-12-11-restore-tile-download.md) · [影像坐标往返](../LLM_record/26-12/2026-12-11/2026-12-11-geotiff-ai-roundtrip.md) · [导出画质三档](../LLM_record/26-12/2026-12-11/2026-12-11-export-quality-tiers.md) · [拖拽上传与自定义文件名](../LLM_record/26-12/2026-12-11/2026-12-11-georef-dropzone-and-filename.md) · [修复回注上传 422](../LLM_record/26-12/2026-12-11/2026-12-11-fix-georef-restore-422.md) · [高档位真实提清 / 错误回显 / 自动加载](../LLM_record/26-12/2026-12-11/2026-12-11-georef-tier-zoom-and-autoload.md) · [提示词补默认任务](../LLM_record/26-12/2026-12-11/2026-12-11-prompt-default-task.md) · [blob 错误体解析位置](../LLM_record/26-12/2026-12-11/2026-12-11-fix-blob-error-interceptor.md) · [导出与重建进度反馈](../LLM_record/26-12/2026-12-11/2026-12-11-georef-progress-feedback.md) · [本批归并与 Code Review](../LLM_record/26-12/2026-12-11/2026-12-11-v3728-batch-consolidation.md)
方案：[下载回主后端增强](../TODO/2026-12-11-download-backend-restore-enhance-plan.md) · [坐标往返](../TODO/2026-12-11-geotiff-ai-roundtrip-plan.md)

#### 一、在线人数统计加固：口径一致性 + 隐私 + 防刷

> **口径变更日期：2026-12-10**。本版起 `online_by_role`（DB 版）由**会话数**改为**身份数**，`online_users`（DB 版）排除游客，历史截图/导出数据不可直接比较。

1. **`touch_connection` 从死代码接线**：此前定义后从未被调用，`sse_conn_age_seconds` 实际恒等于心跳年龄，「SSE 连接还在但客户端已不应答」无法观测。现在 keep-alive 与事件写出各调用一次，但**只刷新 `last_write`（服务端写出证据）**，与 `last_seen`（客户端心跳证据）分离：后者仍是 TTL 剔除与在线判定的唯一依据，V3.7.11「半开连接不得被写出动作无限保活」的结论不回退。调试快照同步拆为 `sse_conn_age_seconds`（写出年龄）与 `sse_heartbeat_age_seconds`（心跳年龄）。
2. **在线用户名名单不再公开**：`/api/statistics/realtime` 与 `/api/statistics/center` 均以 `include_userlist=False` 合并，响应中不再出现 `realtime_online_userlist`（含真实用户名）；仅 `/api/statistics/admin/online-debug` 保留名单。已全仓检索确认前端从未消费该字段，无 UI 影响。
3. **`/presence/ping` 入口节流**：按「身份 + 标签页」做 1 次/5s 内存节流，并对同一身份加 8 个标签页的硬上限（防 `client_id` 轮换绕过）。超限请求只返回当前在线数，不写 tracker、不触发广播（响应新增 `throttled` 字段）。前端实际 25s 一次，正常用户不会命中。**维度必须是「身份 + 标签页」而非仅身份**：只按身份节流会让后开的标签页永远落在先开标签页的 5s 窗口内、永远写不进自己的心跳，先开标签页一关就整人掉线（关一个页签 → 在线数归零）。
4. **SSE ticket 设备 ID 落到连接记录**：后端把设备派生键落到每条 conn 记录（此前仅 `u:` 身份保留），`mark_heartbeat` 亦在缺失时回填。前端无需改动——`backendAPI` 拦截器早已为 ticket 请求附带 `X-Guest-Device-Id` 头，走查询参数反而会把浏览器稳定标识写进 URL 与访问日志。
5. **在线 SQL 补 4 小时会话硬闸**：在线统计的两条查询（`COUNT(*)` 会话数 + `DISTINCT (username, role)` 身份行）统一加 `created_at > now-4h`。此前 4h 硬闸只在 `_get_session_sync` 读路径生效，旧版 72h token 在「最后一次心跳后 5 分钟内无请求」时会被统计侧一直计入在线。
6. **口径一致性（P1）**：新增 `online_login`（= admin + registered）与 `online_guest`，与 `online_users` 保持「总数 = 注册 + 游客」不变（只增不改）；用户中心总览 KPI 与速览胶囊展示「注册 N · 游客 z」（管理员并入注册一侧，前端不单列管理员档——管理员是权限而非用户类型；副行不写「注册用户」全称，避免与相邻的「注册用户」KPI 撞名）；DB 版改为**单一身份源**——`SELECT DISTINCT (username, role)` 去重后按 `normalize_role` 归一，`online_users` / `online_guests` / `online_by_role` 三者由同一份映射派生（多标签只计 1 人，遗留游客即使 username 不带 `guest_` 前缀也归入游客档，恒等关系不可破）；旧 `online_guests_db`（`guest_identity_records` 窗口计数）改名 `online_guest_records_db` 以免与新 guest 口径混用。
7. **兜底心跳打标**：`mark_authenticated_activity` 写入的 beat 带 `fallback=True`，与显式 ping 区分，调试快照新增 `fallback_only_presence_ids`——SSE 被企业代理拦截的用户仍计入在线（覆盖率不牺牲），但「是否真正 ping 过」可判。
8. **快照缓存不再被 merge 污染**：`_get_realtime_global_stats_sync` 此前把缓存本体返回出去，`_merge_online_tracker` 就地改写 `online_users` / `online_by_role` 为 tracker 口径，导致 10s TTL 内下一次命中把 tracker 数当成 DB 数回填进 `*_db` 字段（实测：2 个去重用户 → 命中后变 0）。现缓存与返回值各存独立副本。

#### 二、瓦片下载回归主后端

1. **后端下载域恢复（10 文件）**：从 `tiles-full-v3.6.18` 取回 `domains/tiles/download/{download,download_task,tile_engine,task_scheduler}.py` + `infra/{http_headers,net_guard}.py` + 各级 `__init__.py`，`app.py` 挂 `download_router` 并在 lifespan 初始化任务库与 TTL 清理调度器。依赖（rasterio / numpy / httpx / sqlmodel / apscheduler）、配额函数、4 个配置 key、前端面板与 i18n 在 main 上本就保留，缺失的只是后端瓦片域本身。
2. **双模式 API**：`POST /api/download/tasks` 新增 `zoom`（指定瓦片层级）与 `resample_to_target`（可选重采样），与 `resolution_m` 互斥二选一；`GET /estimate-tiles` 同步支持 `zoom`。分辨率模式口径为**中心纬度地面分辨率** `z = ceil(log2(R0·cos(lat)/resolution_m))`，保证请求层级实际分辨率优于期望（实测 5m→z15 实际 3.67m/px、10m→z14 实际 7.34m/px）。`clip_to_extent=true` 时按精确 4326 bbox 裁剪；无论裁剪与重采样如何选择，请求的瓦片数与配额完全相同。
3. **下载基址回归主后端**：清除 `deploy/.env` 与 `.env.local` 的 `VITE_DOWNLOAD_SERVICE_URL=https://gis.negiao.cn:8443`（临时节点已停用，留着会把请求导向错误端口），`DOWNLOAD_SERVICE_BASE_URL` 改为跟随 `VITE_BACKEND_URL`——本地 dev 走同源 `/api/download/*`（vite proxy → 7860），线上走 HF URL；`USE_REMOTE_SERVICE=false` 复用 `backendAPI` 以携带登录态。同步修正 `publicRuntime.ts` / `api/download.ts` / `MapDownloader.ts` 注释与中英 README、backend README、catalog.py、download-service.md 的过时说明。
4. **下载面板 UI 重构**：`MapDownloader` 增加「分辨率 / 瓦片层级」分段控件与重采样开关，新增进度坞（后端任务、前端可视化传输、提交失败三态收敛到同一处）与配额条（实时消耗、剩余额度、超额预警），文件名按模式输出 `z{N}` 或 `{N}m`。

#### 三、GeoTIFF ↔ PNG 坐标往返

1. **坐标往返后端**：新增 `domains/tiles/georef/{router,georef_engine,metadata}.py` 与 `.georef.json` v1 契约，复用下载域的瓦片拼装、精确裁剪与 SSRF 模板校验，**不复用也不触碰配额与任务库**（按用户 2026-12-11 决策，estimate / export / restore 均不扣配额）。`estimate` 预览层级与输出尺寸；`export` 拼装 → 裁剪 → 必要时 lanczos 降采样 → Pillow 写 RGB PNG 并把坐标写进 `tEXt` 块，响应 JSON 同时返回 base64 PNG 与 sidecar；`restore` 按 `sx = width_m / W_actual`、`sy = height_m / H_actual` 现算分辨率，rasterio 只写 GeoTIFF 标签不重采样，回读断言四角偏差 < 1e-6。
2. **坐标往返前端**：TopBar 功能菜单新增入口 → `HomeView.openGeorefPanel()`（框选依赖 `olMap`，故强制切回二维）→ SidePanel 懒加载独立面板（非 TOC 页签）。`GeorefStudio` 为三段式向导：框选与底图预设、estimate 预览、PNG + sidecar 下载、外部平台引导与可复制的硬约束提示词、编辑图回注；上传区支持拖拽/点击/键盘三种入口并统一校验（图片 PNG/JPEG/WebP ≤32MB、sidecar `.json` ≤1MB），输出名可自定义且只在前端下载环节生效。抽出 `basemapTemplate.ts` 与下载面板共用，新增 `georefTransfer.ts` 与 `api/georef.ts`，双语 i18n 补齐 `georef.*` 与 `topbar.georefStudio`。
3. **画质三档与真实提清**：UI 由原始像素改为语义化三档——标准 1024 px（默认）/ 高清 1536 px / 超清 2048 px，512 仅保留 API 兼容。`plan_export()` 改用地面分辨率（3857 米 × cos(lat) ÷ 像素）选层，修复纬度约 35° 时少算约 18%、高档位少请求一层瓦片的问题；`MAX_EXPORT_TILES` 提升到 256，超限**直接报错要求缩小框选，不再静默降 z**。用户真实范围实测：标准 z17/30 片/824×1024、高清 z18/88 片/1236×1536、超清 z18/88 片/1648×2048。
4. **错误回显两处根因**：① `apiGeorefRestore()` 复用共享 `backendAPI` 时默认带 `Content-Type: application/json`，axios 1.20 会把 FormData 整体 `JSON.stringify` 导致文件字段丢失、后端 422；置 `headers: { 'Content-Type': null }` 让浏览器生成 multipart boundary。② blob 错误体解析原写在响应 `onFulfilled`，而 axios 对 4xx/5xx 直接 reject，那段是死代码；改到 `onRejected` 中 `await readErrorPayload()` 回填 `{detail, detail_code}`，原始二进制留在 `error.response.originalData`——所有 blob/arraybuffer 类错误请求均受益。
5. **还原后自动加载与告警**：`GeorefStudio` 上抛 `restore-ready` → `SidePanel` → `HomeView` → app 层复用 `mapContainerRef.addUserDataLayer()`，由该管线内部完成视野缩放与 TOC 登记（common 域不得反向 import ol）。新增降采样警示（编辑图像素低于原始 PNG）与宽高比变化警示（`X-Georef-Aspect-Warning` / `X-Georef-Downscaled-Warning`），自动加载失败回落到「请通过数据导入手动加载」提示。

#### 四、本批 Code Review 补修

**首轮（暂存区既有改动内）**：

1. 用户主动取消传输被错误拦截器改写成通用 `Error` 并弹「网络异常」toast、`code` 丢失，`MapDownloader` 无法区分「已取消」与「真失败」——`onRejected` 顶部放行 `CanceledError` 原样抛出。
2. `create_download_task` 与 `/estimate-tiles` 直接用原始 bbox 估算瓦片数，`EPSG:3857` 米制范围被裁到 ±180 而恒算 1 片（实测同一范围误算 1 片 vs 正确 70 片），预扣额度严重偏低且「补扣差额」必然失败——现统一先转 4326 再估算、`_estimate_tile_count` 增加非 4326 输入直接 `ValueError` 的防御，前端估算接口同步带 `bbox_crs`。
3. `_download_task_metadata` / `_cancelled_tasks` 两个进程内字典无回收路径，TTL 清理后仍残留每条任务的 URL 模板与文件名——新增 `forget_task_metadata()` 由清理调度器同步移除。
4. `domains/tiles/__init__.py` 的包说明与 PEP 562 惰性导出仍描述已迁出的纠偏/直通代理子域（`_router` / `routes_rectify` / `proxy_shared` / `cache_cleanup`），访问即 `ModuleNotFoundError`——改写为实际的 `download` / `georef` / `infra` 布局。
5. **`/api/georef/{export,restore}` 无配额也无频率闸**——单次 `export` 最多抓 256 片瓦片、`restore` 要解码 8192px 图片，登录账号可无限刷，等同免费瓦片抓取 / 图片解码服务。新增 `georef/throttle.py` 进程内滑动窗口（`GEOREF_RATE_LIMIT_MAX=12` / `GEOREF_RATE_LIMIT_WINDOW_SECONDS=60`，按配额主体计数，被拒请求不写窗口以免重试滚雪球），超限返回 429 + `Retry-After` + `code=GEOREF_RATE_LIMITED`；`estimate` 因前端框选防抖高频调用而不限流。
6. 删除已成死代码的 `parseBlobError()`——axios 对 4xx 直接 reject，`onFulfilled` 的 blob 错误分支永不执行，只保留 2xx 直通。
7. `MapDownloader` 层级模式下文件名仍拼分辨率（`5m`），改为按模式输出 `z{N}`；`Content-Disposition` 解码失败会连已下载完成的文件一起丢弃，改为回落到自生成文件名。
8. `GeorefStudio` 在运行时 token 为空时直接跳过底图配置构建，导致 OSM / 高德 / 星图等**免 token 底图全部消失**、预设列表只剩「自定义 URL」——改为首次必构建、并由 `basemapTemplate` 的空令牌检测（`&tk=` / `?key=`）排除缺 token 的源。
9. 还原后的降采样警示同时弹 toast 与内联常驻、同文案出现两次——移除 toast 只保留内联。

**二轮（本版归并时复审新增，5 项）**：

10. **单波段瓦片会终止整个下载任务**：`_decode_tile()` 用 `if colormap is not None` 判断「有无调色板」，但 `dataset.colormap(1)` 在无调色板时**抛 `ValueError: NULL color table`**（实测），不是返回 `None`。种子瓦片在 try 之外、批量瓦片只捕获 `CancelledError`，因此任何灰度瓦片源（1 波段且无 palette）会让任务直接 failed，且错误信息与「瓦片抓取失败」混淆。改为显式 `try/except ValueError` 兜住，按灰度保留后由 `_write_tile_array` 复制成 3 波段。
11. **「留空输出名」永远失效**：`GeorefStudio.outputBase` 直接调 `safeFileName()`，而该函数对空串返回兜底值 `georef`，于是 `outputBase` 恒为真——用户不填名称时 PNG 恒被命名为 `georef.png`、sidecar 恒为 `georef.georef.json`、回注产物恒为 `georef.tif`，后端生成的可读文件名（含底图名与尺寸）与 `Content-Disposition` 全部被丢弃，与「留空回落后端生成名」的设计相反。改为空输入返回空串，由调用方回落。
12. **跨域读不到业务响应头**：CORS 中间件未声明 `expose_headers`，浏览器只放行 CORS 安全列表内的响应头，JS 读到的是 `null`（不报错、静默降级）。受影响：`Content-Disposition`（下载/回注文件名）、`X-Georef-Aspect-Warning` / `X-Georef-Downscaled-Warning`（回注构图与降采样告警，生产环境恒不触发）、`Retry-After`（429 节流等待秒数）。现于 `app.py` 统一声明这四个头。
13. **上传体积上限失效 + 预扣额度可能静默丢失**：`/api/georef/restore` 用 `await image.read()` 整读后才判 32MB，超大请求会先顶满内存（该端点不扣配额，仅靠频率闸兜底）；sidecar 侧此前完全不限量。改为 `read(上限+1)` 限量读，超限即 413 / 400。同时 `create_download_task` 的 `pre_deducted` 原先定义在 try 内部，若「落任务行」阶段抛异常，任务不存在、后台终态退款永不执行，已扣额度静默消失——现提到 try 外并在兜底分支退还。
14. **文档与代码矛盾（合规相关）**：`app.py` 无条件挂载 `download_router` / `georef_router`，但 `app.py` 头注释、`domains/tiles/__init__.py`、`backend/README.md`、`Docs/Guide/backend-structure.md`、`Docs/Architecture/download-service.md`、`check_app_import.py` 六处均声称「HF 部署基线不挂 `download_router`」。该表述会误导后续会话以为 HF 上该路由不可达。现统一改为事实口径：两组路由随 `app.py` 无条件挂载，HF 上可达，是否开放属部署方政策决策、当前无开关。同时修正 `download-service.md` 中已失效的段落（基址仍是 `gis.negiao.cn:8443`、缺双模式契约、CORS 暴露头、节点到期/证书续期），补登 `georef/throttle.py` 到包目录树，并清掉 `frontend-structure.md` 里「MapDownloader ⚠️ 后端 V3.6.5 已删，HF 404」的过期注释。

#### 五、门禁与验证

1. `check_app_import.py` 从 `FORBIDDEN_PATH_PREFIXES` 移除 `/api/download`（保留 `/proxy/*`、`/tiles/*`）并修正头注释；`import app` 通过（135 条路由，下载与坐标往返路由均已注册，无中转路由）；后端 `py_compile` 全通过。
2. 后端单测 **218 passed**（新增 8 项：3 项锁定「估算前必须归一化到 EPSG:4326」、5 项锁定限流窗口语义）。
3. 本地假瓦片服务端到端验证三模式产物与 restore 前后像素数组 MD5 一致、四角偏差 `0.000000000`；单波段瓦片路径由 `_decode_tile` 的异常兜底覆盖（复审修复项 10）。
4. 前端 `vue-tsc --noEmit` 0 错误、`eslint` 0 问题；vitest 37 passed。
5. 五门禁全绿：结构树 800/800、配置登记 164 key、域依赖 0、范式组件 76、版本一致性（README 三处 + CHANGELOG + 版本表 3 行）。
6. UI 棘轮：`MapDownloader.vue` 字面色值全部改用令牌（`var(--bg-primary)`、`var(--text-on-brand)`，并在 `theme.css` 登记 `--state-success-bg` / `--state-success-gradient` / `--state-danger-bg`），硬编码色值由 1005 回落到 **976**（基线 990）。
7. 平台红线自查两条命令无命中（仅 `maxRayDistance` 已知误报）。

### V3.7.27 (2026-12-10) — 额度体系：402 专属状态码 + 管理端点免扣 + 计费边界校正（L2）

日志：[额度体系三项修复](../LLM_record/26-12/2026-12-10/2026-12-10-quota-402-split-and-admin-exemption.md)

1. **额度耗尽改用专属状态码 402**：此前平台额度耗尽与上游限流（高德 infocode 限流、LLM 上游 429）共用 HTTP 429，前端只能靠 `detail.code` 猜，猜错就把「额度没了」提示成「请求过于频繁」或反之。现平台额度耗尽统一返回 **402 Payment Required** + 结构化 detail（`code/limit/used/remaining/role/can_upgrade/registered_limit`），429 仅保留限流语义；`external_proxy`、`agent_chat/upstream`、`ip_geo` 的上游 429 一律不动。
2. **管理端点不再误扣额度**：`require_admin` 原委托 `require_api_access`，管理员每刷一次后台列表（数据库浏览、配额配置、API Key 状态、在线调试）都扣 1 次额度。现改为 `require_login` + 角色校验，不触碰配额池；admin 调用搜索/天气/LLM/下载等**真实上游**接口仍按 V3.7.26 语义计入用量（不推翻该决策，只修正依赖复用错误）。
3. **计费边界校正（双向）**：不该扣的改免扣——进站埋点 `POST /api/log-visit`、站内留言 `POST /api/statistics/messages`、启动期配置 `GET /api/runtime-config/{map-tokens,defaults}`（每次进站白扣 2 次额度的根因）；该扣的补上——`POST /api/v1/location/{reverse,ip-locate}` 此前挂可选鉴权完全不扣费，与 `/api/proxy/amap/geocode/regeo` 形成「同一能力两条路径、一条计费一条免计费」的漏洞。
4. **计费前置预检**：新增只读 `_precheck_api_quota_sync`，计费依赖先判断额度是否够用再落库扣减（不足直接 402，避免「先递增再回滚」的无谓写入）；扣减侧原子封顶保留，作为并发兜底。
5. **前端统一额度提示**：新增 `api/quotaNotice.ts`（按 `limit/used` 10s 节流 + 常驻展示 + 按角色给「登录提额 / 明日再试 / 后台调额」不同出路）与 `api/quotaGuard.ts`（`/auth/me` 快照 20s 缓存 + `ensureApiQuota()` 前置判断）。搜索链路接入前置预检，额度耗尽不再显示「地点搜索失败，请稍后重试」；`useUserLocation` / 天气面板的重复额度 toast 收敛到同一出口；`handleApiError` 区分 402（额度，warning 常驻）与 429（限流，warning 6s）。
6. **修复错误体字段丢失（实机首测暴露）**：`app.py::http_exception_handler` 原先只取 `code` + `message`，把 402 的 `limit/used/role/can_upgrade` 全部丢弃，前端只能显示「今日 API 调用额度已用完（?/?）」。现处理器保留除 `code/message` 外的业务字段于 `detail` 键（无额外字段的旧错误体不新增键，契约不变）；前端增加后端原文兜底；展示口径 `used = min(used, limit)` 避免「1500/1000」。
7. **验证**：后端全量 198 passed（新增 16 项：402 detail 文案、预检只读、`require_admin` 不触碰配额池、并发撞顶仍 402、按真实注册路由核对扣费依赖、402 字段穿过全局处理器、旧错误体不多出 `detail` 键、`used` 钳制）；前端 `vue-tsc` 0 错误、ESLint 0 问题、vitest 37 passed；结构树 795/795、域依赖 0、配置登记、UI 约定、版本一致性四门禁全绿。

### V3.7.26 (2026-12-09) — 暂存区批次统一 Code Review 收口（L2）

> **版本归并说明**：按用户明确指令，本批暂存区改动（内部迭代号 V3.7.26 / V3.7.27）统一归并为唯一版本 **V3.7.26**。前序过程日志保留原文件名与正文不改写，仅作追溯链。

日志：[API Key 自动填充修复](../LLM_record/26-12/2026-12-09/2026-12-09-api-key-autofill-fix.md) · [管理员配额扣减修复](../LLM_record/26-12/2026-12-09/2026-12-09-admin-quota-deduction-fix.md) · [TODO 全量核实](../LLM_record/26-12/2026-12-09/2026-12-09-todo-reconciliation-audit.md) · [本批 Code Review 终审](../LLM_record/26-12/2026-12-09/2026-12-09-v3726-staged-code-review.md)

1. **API Key 自动回填**：输入框改 `new-password` + 独立 `name`，挂载后清空非个人 Key 模式草稿值；「保存配置」未填 Key 时提交 `clear_personal_key: true`，清除后端残留旧 Key。
2. **管理员配额**：移除映射层 `None` 与扣减层提前返回两处豁免，admin 按每日 9999（L2 `api_admin_daily_quota` 可配）正常扣减；修复 `get_role_daily_quota` 二次归一化把 admin 降级为 registered 的隐藏缺陷；管理面板新增管理员卡片与编辑项。
3. **今日用量口径**：`_get_user_today_usage_sync` 先解析身份，游客经 `guest_identity_records` 映射回 `guest_uid` 后查询 `api_usage_daily`，修正游客用量恒 0 与限额口径错配。
4. **后端版本与路由**：`/api/info` 的 `version` 改 `app.version`（与 `/api/config/public` 同源）；新增 `_iter_registered_routes()` 展开 FastAPI 0.165 的 `_IncludedRouter` 占位，`check_app_import.py` 同步修正，恢复 126 条真实路由可见。
5. **前端工程收口**：OL 桶导入改子路径并加 ESLint `no-restricted-imports` 禁令；`DEFAULT_OL_ZOOM` 单点定义；新增 `npm run dev:reset`（清 Vite 预构建缓存后 `--force` 启动）。
6. **终审修复**：① 版本一致性门禁失败（README 版本表 4 行）→ 归并后恒 3 行；② `test_admin_quota` 扣减用例读真实 L2 配置，本机已存 999 导致 2 项失败 → mock 配置读取隔离；③ `dev:reset` 未触发 `predev` 端口守卫 → 补 `predev:reset`。
7. **TODO 全量核实**：`bugfix-optimization-plan.md` 由「193 未勾 / 102 已勾」核实为「159 未勾 / 138 已勾」，逐项补代码级核验依据；文末新增「已修复 / 待完成 / 需决策」三分类（10 项待用户决策、8 项待 L3 批准），并新增 `Scripts/CheckVersionConsistency.py` 防版本 SSOT 再次漂移。
7. **验证**：终审实测后端全量 182 passed、前端 8 文件 37 项、结构树 793/793、配置登记、UI 约定、版本一致性四门禁、`vue-tsc`、`eslint src`、`vite build`、`check_app_import`（126 条路由）与平台红线自查全绿。

### V3.7.25 (2026-12-09) — Agent 流式模式统一规范 + 默认 AI 思考链路 + Code Review 收口（L2）

> **版本归并说明**：按用户明确指令，本批暂存区全部改动（内部迭代号 V3.7.25–V3.7.28）统一归并为唯一版本 **V3.7.25**。各过程日志保留原文件名与内容不迁移、不改写，仅作版本号口径收敛，作为追溯链。

日志：[三态与运行时判定](../LLM_record/26-12/2026-12-09/2026-12-09-agent-stream-mode-policy.md) · [管理员默认与用户覆盖](../LLM_record/26-12/2026-12-09/2026-12-09-chat-panel-stream-mode-admin-default.md) · [默认 AI 思考开关链路](../LLM_record/26-12/2026-12-09/2026-12-09-default-ai-thinking-switch-fix.md) · [思考参数方言尝试（已被原样透传取代）](../LLM_record/26-12/2026-12-09/2026-12-09-thinking-param-dialect-fix.md) · [原样透传修复](../LLM_record/26-12/2026-12-09/2026-12-09-extra-body-passthrough.md) · [Code Review 收口与版本归并](../LLM_record/26-12/2026-12-09/2026-12-09-v3725-code-review-consolidation.md) · [管理员默认值链路断点修复](../LLM_record/26-12/2026-12-09/2026-12-09-admin-stream-mode-persistence-fix.md) · [遗留项全量清零](../LLM_record/26-12/2026-12-09/2026-12-09-v3725-legacy-debt-full-fix.md)

1. **纠正前提**：`stream` 是 OpenAI 兼容协议的传输层参数，不是模型能力位——实测 OpenRouter 440 个模型的 `supported_parameters` 无一列出 `stream`，故「后端按模型判断支不支持流式」在协议层不存在可查字段。
2. **两层流式模式**：管理员默认落 `system_config.agent_stream_mode`（三态 auto/on/off，经 `/chat/config.provider.stream_mode` 下发），用户覆盖存 localStorage（`chat:streamMode:v2` 四态：跟随管理员 / 自动 / 强制流式 / 关闭）；`resolveStreamMode()` 把两层解析为最终三态再决定端点，修复原三态单例无法区分管理员/用户、Stream 复选框死字段的缺陷。
3. **auto 运行时判定**：后端流式循环在零 `data:` 帧时尝试把上游原始行解析为一次性 JSON（首 choice 带 `message` 而非 `delta`），成功则同轮降级为同构 SSE 事件序列（final 附 `stream_fallback=non_sse`），不换 Key、不二次计费；`off` 模式前端直接走非流式端点。
4. **思考字段归一化 SSOT**：新增 `REASONING_DELTA_KEYS`（reasoning_content / reasoning / thinking），诊断计数、增量透传、空响应归因三处共用同一函数，消除重复判断；前端三通道 body builder 统一透传 `stream_mode`；补 7 项前端 + 6 项后端单测。
5. **Code Review 修复**：`on` 模式遇上游非 SSE 时原实现 `break` 只跳出 `aiter_lines()` 内层循环、穿透到候选轮换 `continue`，导致同一上游被重复请求；改为直接产出 error 事件并终止，符合强制流式「明确报错、不重试」语义。
6. **实测边界如实标注**：`meta/muse-ember-1.1:free` 的 SSE 帧因我方出口被 OpenRouter 地域拦截（HTTP 403，连 gpt-4o-mini 同样 403）未能实测，日志标 `⚠️ 未验证`；后端全量单测终态 `224 passed / 0 failed`（原唯一失败项已随 T14 修复），前端 typecheck 0 错误、37 项单测全绿。
7. **默认 AI 思考链路补齐**：管理员把思考开关存在 `system_config.agent_extra_body`，默认 AI 两个端点此前恒用空常量、从不读取，导致该模式思考消失；现 `db._get_default_ai_config_sync` 读取解析 `extra_body`，前端空对象不覆盖管理员配置，**流式 UI 与用户/管理员四态选择能力原样保留**。
8. **思考参数回归配置原样透传**：三种代理模式（默认 AI / 后端代理 / 个人 Key）本就是同一套代码、只差 base_url / api_key / model 三个 db 参数。曾按 URL 判定「上游方言」改写思考参数形状，属把临时上游固化为代码分支的错误设计，已整体撤销；`_sanitize_extra_body` 现只丢已知脏键（`reasoning_budge` / `budget_tokens` / `thinking` / `output_config`），其余原样透传、配置随时可切。真实 NVIDIA 上游实测 200 + 思考 669 字符。
9. **本轮 Code Review 收口**：`stream` 布尔死字段已彻底清除（见第 13 条）；`useAgentConfig` / `routing` 的管理员三态解析统一复用 `normalizeAdminStreamMode` SSOT，消除重复硬编码数组与未归一化赋值；后端三流式端点默认值改走 `normalize_stream_mode`、删除死常量 `DEFAULT_AGENT_STREAM_MODE`。
10. **终审补修两处潜在缺陷**：① `reloadAgentConfig()` 一轮刷新内重复请求 `/chat/config`（个人 Key 与后端代理模式各 2 次：顶部取管理员流式默认值 1 次 + 分支 1 次），改为单次 Promise 缓存并共享给三个分支，失败同样缓存以保持原有 try/catch 语义；② 非 SSE 降级路径原按「事件非空」判定产出，一次性响应零正文（推理耗尽 `max_tokens`、`content_filter`）时会下发空 `final`，前端只得到空气泡且看不到成因，改为经 `_one_shot_has_output()` 判定后报出 `describe_empty_upstream()` 的可自诊断摘要，补 2 项后端回归单测。
11. **管理员默认值链路断点修复（阻断级）**：`apiAdminUpdateAgentConfig()` 是显式字段白名单，V3.7.25 新增的 `stream_mode` 未登记即被静默丢弃——管理后台选「自动 / 强制流式 / 关闭」保存后后端永远收不到，`system_config.agent_stream_mode` 恒为默认 `auto`，前端也无任何报错，「用户偏好=跟随管理员」整条链路形同虚设。现补入白名单并做去空白 + 小写归一（后端 `Literal` 只认小写），新增 6 项载荷白名单回归单测（`adminAgentConfigPayload.test.ts`：必须转发 / 归一 / 未提供不凭空出现 / 未知字段仍丢弃 / 旧 `stream` 不得转发）。
12. **草稿死字段清理**：`defaultDraft()` 里的 `stream_mode: 'auto'` 既不被 `saveUserConfig` 的 `backendPayload` 读取（后端 `AgentUserConfigUpdateRequest` 无此字段），也不参与 localStorage 持久化（用户偏好唯一来源是 `streamPolicy.ts` 的 `chat:streamMode:v2`），且 `loadUserConfig` 重建草稿时并不写回它——三处口径不一，留着会误导后续维护者以为「草稿里的 `stream_mode` 是生效值」，故移除并注明用户偏好统一读 `config.streamMode`。
13. **「开启 Stream」死控件彻底清除（原 TODO T15）**：`git show HEAD:backend/api/agent_chat/schemas.py` 证明后端 `AgentConfigUpdateRequest` **自始就没有** `stream` 字段，`AdminControlPanel.vue` 那个「开启 Stream 流式增量响应」复选框自上线起从未生效（勾选/取消不改变任何行为）。现已删除该 `switch-row`、删除 `useAgentConfig` 的 `stream` 接口字段/默认值/hydrate/载荷四处、删除 `admin.ts` 的 `stream` 转发、删除 `locales/{zh-CN,en-US}/admin.ts` 的 `streamOn` / `streamOff`（已无引用）；真正的开关是 API 密钥管理里的「流式模式（管理员默认）」三态下拉。
14. **流式配额按实际 usage 折算（原 TODO T16，计费语义修正）**：上游 `final` 事件此前只把 `usage` 放在 `rawData.usage` 内、顶层无该键，而 `routes.agent_chat_completions_stream` 读的是顶层 → 恒得 `{}` → `total_tokens=0` → 无论回复多长一律只扣最低 1 额度，与「按流式累计 usage 折算」的注释语义不符。现正常 SSE 与非 SSE 降级两条路径的 `final` 事件均补发顶层 `usage`（与 `rawData.usage` 同源），路由同时兜底读 `rawData.usage`（兼容旧形状/其他产出方），上游不给 usage 时仍按最低 1 额度。补 3 项后端单测（流式 final 带顶层 usage / 降级 final 带顶层 usage / 缺失时为 None 不抛错）。
15. **后端唯一失败用例修复（原 TODO T14）**：`test_webhook_helpers.py` 的 `async def test_shutdown_webhook_watches_noop_when_idle` 被 pytest 当用例收集，而仓库未配置 pytest-asyncio（`backend/pyproject.toml` 无 `[tool.pytest.ini_options]`），报 `async def functions are not natively supported`，是全量测试里唯一失败项。改为「非 `test_` 前缀协程 + 同步包装用例（`asyncio.run` 驱动）」，不引入任何异步插件依赖；全量由 `220 passed / 1 failed` 变为 **`224 passed / 0 failed`**。
16. **UI 约定门禁转绿（本批新增违规 + 检测器误报一并修）**：① 本批在 `ChatConfigPanel.vue` 与 `ApiKeysManagementPanel.vue` 各新增 1 处原生 `<select>`，使 `CheckUiConventions` 的「原生 `<select>`」棘轮由 19 涨到 21 **门禁失败**——两处均改为项目原语 `ThemedSelect`（自带 combobox/listbox 键盘可访问性与触屏档 ≥40px 触达区），并删除随之失效的 `.cfg-select` 样式；② 检测器 T12 误报修复：`scan()` 原只跳过行首 `*` / `/*` / `//`，CSS 块注释内以 `·` 开头的续行与 `.vue` 模板 `<!-- -->` 里的文案都会被当成代码，改为维护「CSS 块注释 / HTML 注释 / 行注释」状态机（行注释不改变块注释状态，避免 `// … /proxy/*` 把后续整段吞成注释造成漏判），并按修正后的真实计数收紧基线（z-index 89→84、内联 svg 66→65、硬编码色值 1037→990、原生 select 保持 19）。门禁终态通过。
17. **底图 token 失效风险（原 TODO T13）已核实并标注**：`category-terrain.ts` 的 China Blender 底图 URL 带河南大学 ArcGIS Enterprise token，2026-12-09 实测 z=3/x=6/y=3 返回 **HTTP 200 · image/png**（token 仍有效，有效期由服务端策略决定、不可从代码侧判定）。已在定义处写明失效表现（瓦片静默 404、底图空白无报错）、排查入口（Network 面板看 tile 状态码）与两条处置路径（重新签发 token / 改自有后端代理——后者需新增端点并涉及 SSRF 白名单与限频，属独立 L2/L3 任务，本批未做）。

### V3.7.24 (2026-12-06 ~ 2026-12-08) — UI 原语层 + 骨架屏体系 + 工具面板对齐 + 五面板与顶栏功能菜单 UI 重构 + GeoJSON 严格合规（L2/L3）

> **版本归并说明**：按用户明确指令，本批暂存区全部改动（内部迭代号 V3.7.24–V3.7.31 共 8 个）统一归并为唯一版本 **V3.7.24**。各过程日志保留原文件名与内容不迁移、不改写，仅在文首补记归并说明，作为追溯链。归并收口后追加的「顶栏功能菜单 UI 重构」「空间分析面板 UI 重构」按同一口径并入 V3.7.24，不新起修订号。
>
> 方案与日志：[GeoJSON 导出](../LLM_record/26-12/2026-12-06/2026-12-06-geojson-export-rfc7946.md) · [骨架屏体系](../LLM_record/26-12/2026-12-08/2026-12-08-skeleton-screen-system.md) · [UI 原语层方案](../TODO/2026-12-08-ui-primitives-plan.md) / [日志](../LLM_record/26-12/2026-12-08/2026-12-08-ui-primitives-p0.md) · [工具面板方案](../TODO/2026-12-08-sidepanel-ui-alignment-plan.md) / [日志](../LLM_record/26-12/2026-12-08/2026-12-08-sidepanel-ui-alignment.md) · [天气面板 UI](../LLM_record/26-12/2026-12-08/2026-12-08-weather-panel-ui-refactor.md) · [天气地图取点](../LLM_record/26-12/2026-12-08/2026-12-08-weather-map-pick-query.md) · [天气 429 防护](../LLM_record/26-12/2026-12-08/2026-12-08-weather-429-guard.md) · [路线规划面板](../LLM_record/26-12/2026-12-08/2026-12-08-route-planner-ui-refactor.md) · [罗盘控制面板](../LLM_record/26-12/2026-12-08/2026-12-08-compass-panel-ui-refactor.md) · [建筑抓取面板](../LLM_record/26-12/2026-12-08/2026-12-08-building-fetch-panel-ui-refactor.md) · [顶栏功能菜单](../LLM_record/26-12/2026-12-08/2026-12-08-topbar-menu-ui-refactor.md) · [空间分析面板](../LLM_record/26-12/2026-12-08/2026-12-08-spatial-analysis-panel-ui-refactor.md)

#### 一、GeoJSON 导出收敛为严格 RFC 7946

1. **根对象去 `metadata`**：原实现额外写入 `crs` / `sourceLayerId` / `sourceLayerName` / `featureCount` / `generatedAt`。RFC 7946 §6.1 视其为 foreign member，GDAL / QGIS 静默忽略，Esri 系解析器更严。坐标系信息已逐要素落在 `坐标系` 属性，溯源信息由文件名承载。
2. **外环绕向归一**：新增 `normalizeGeoJsonRing`，按 §3.1.6 右手定则强制外环逆时针、内环顺时针；同时补闭合、去取整后产生的相邻重复点、剔除退化环。
3. **修复非法几何输出**：原 `Circle` 会导出 `{"type":"Circle","coordinates":[x,y,r]}`、`GeometryCollection` 会导出 `coordinates: []`、未知类型兜底成 `{type:'Point',coordinates:[]}`。新增 `normalizeExportGeometry` 在源投影（3857）下把 Circle 离散为 64 边多边形再转换，`GeometryCollection` 改用 `geometries`。
4. **删除死分支**：GeoJSON 分支原四个 `if` 条件互斥但函数体完全相同，`Circle` / `GeometryCollection` 的缺陷正藏于此。
5. **精度与体积**：坐标统一保留 7 位小数，样例文件 85174 B → 72024 B（-15.4%），逐点偏差 ≤ 5.5 mm。
6. **CSV / TXT 连带修复**：`collectFeatureVertices` 接入同一归一化，Circle 图层导出折点不再静默丢要素。
7. **排查结论 · ArcGIS Pro 导入失败**：`Add data` 不是 GeoJSON 的受支持入口，Esri 官方仅为 GeoJSON 提供 **JSON To Features** 一条转换路径；文件本身经审计无 RFC 违规、无自相交、环精确闭合，QGIS 可正常打开，删除 `metadata` 后 `Add data` 仍报同一错误，故**内容非阻塞点**——此结论在日志中记录为一次误判修正。

#### 二、骨架屏体系化落地

1. **新增 `assets/skeleton.css`**：`.sk` 基元（底色 + 扫光）+ 形态修饰符（`sk-line` / `sk-line-sm` / `sk-line-lg` / `sk-bar` / `sk-pill` / `sk-square` / `sk-circle`）+ 宽度工具类 + 组合容器（`sk-stack` / `sk-row` / `sk-card` / `sk-panel` / `sk-table`）。颜色走 `rgba(var(--shadow-rgb, 20, 45, 25), …)`，绿/蓝主题自动换调，不引入中性黑灰阶；`var()` 带兜底色，令牌缺失时仍可见。
2. **扫光与降级**：`::after` 白带只做 `translateX`，不参与布局；`prefers-reduced-motion: reduce` 下停动画、隐藏高光，退化为静态灰块。
3. **`defineResilientAsync` 增加 `variant`**（`panel` / `chat` / `cards` / `table` / `list`）：21 处懒加载面板的占位从「一块灰矩形 + 居中文字」升级为**复刻目标结构**的骨架，行高与卡片数预占，首屏不再塌陷。布局用内联样式（组件样式分片失败时仍成立），观感走全局 `.sk` 类。
4. **面板加载态改造（10 处）**：新闻流（8 条新闻卡骨架，25 条列表不再一次性撑开面板）；AI 对话（`chat` 形态 + 模型下拉 3 行骨架，原本点开是空白）；天气看板（`useWeatherData.hasRequested` + `isInitialLoading`，并修复骨架让位后图表实例未创建的连带缺陷——`ensureChartInstances` 在数据到达后补调一次）；工具箱共享资源（扫描中按资源树行高预占 3 行）；用户中心（总览私有 `.skeleton`/keyframes 迁到全局基元，类名 `ov-sk-*` 防撞名；API 管理 4 张表、管理后台行记录改用 `sk-table`，列数取真实列数、封顶 6）；地图周边（下载任务 3 张任务卡、POI 搜索 3 行结果骨架）。
5. **文案与清理**：新增 `admin.loadingRows`、`search.searching` 两组中英文案供骨架 `aria-label` 使用；删除随改造失效的 `.loading-state` / `.spinner` / `@keyframes spin` / `.loading-dot-pulse` 等死样式。

#### 三、UI 原语层 P0：对话框 / 确认服务 / 行为 hook + 约定门禁

1. **行为层 3 个 hook**：`useFocusTrap`（Tab/Shift+Tab 首尾循环、`[data-autofocus]` 优先的初始焦点、`focusin` 逃逸拉回、关闭时归还焦点）；`useScrollLock`（引用计数 + 滚动条宽度补偿 + 原内联值还原 + 卸载兜底释放）；`useDismissable`（模块级层级栈保证 Esc 只关最顶层、`pointerdown` 捕获 + `composedPath()` 判定外部点击以兼容 Shadow DOM）。
2. **`UiDialog`**：Teleport + `role="dialog"` + `aria-modal` + `aria-labelledby`，三档尺寸（440/560/760）、`header`/`footer` 插槽、`padded` 开关；无描边（环状阴影定界）、复用 `--panel-shadow`、`prefers-reduced-motion` 降级、`pointer: coarse` 关闭按钮 40px。
3. **`confirm()`**：Promise API + 模块级单例 + 全局宿主（`App.vue` 挂载一次）；重复调用先取消上一个未决 Promise，避免调用方永久挂起；默认焦点落「取消」。`ui` 命名空间新增 `dialog` 段（title/confirm/cancel/close，中英各一）。
4. **6 套确认框收敛为 1 套**：`useKmzImport`（KMZ 导入替换）、`AttributeTable.deleteFeatureRow`（删除要素）由 `window.confirm` 改为 `await confirm({ danger: true })`，后者 await 后补校验一次 `readonly`；`useAdminTable` / `AdminControlPanel`、`ApiKeysManagementPanel` 删除自绘弹窗的状态、Esc 监听、生命周期兜底、模板与样式（`requestDeleteConfirm` / `requestConfirm` 签名不变，调用点零改动）；`LayerPropertiesDialog` 外壳替换为 `UiDialog`，保留品牌渐变头部，删除 2 个 keyframes 与嵌套滚动容器。合计消除 2 处 `z-index: 1000` 魔数与 2 处 `1px` 描边。
5. **唯一豁免**：`useMapSearchAndCoordinateInput` 保留同步 `window.confirm`（`ui-confirm-exempt`）——异步确认会丢失用户手势，导致随后 `window.open` 被弹窗拦截。
6. **门禁 `Scripts/CheckUiConventions.py`**：硬错误 `window.confirm/alert`（支持豁免、注释行不参与判定）与 `transition: all`；棘轮指标 `z-index` 魔数 / 原生 `<select>` / 内联 `<svg>` / 硬编码色值，超基线即失败，`--update` 收紧。`dev-conventions.md` 新增「UI 原语约定」7 条作为门禁文档依据。

#### 四、工具面板共享骨架与五面板迁移

1. **根因**：`tools-menu` 下四个工具面板 UI 偏移是**结构性而非色值性**——建筑抓取用「整条品牌渐变头 + 白卡容器 + 双列字段栅格 + 统一按钮族」，其余四家是「白底小徽章 + 散落控件」，四套私有头栏类名互不相干（`txb-header` / `panel-header` / `panel-head` / `weather-toolbar`）。补色值无法解决，必须重构模板骨架。
2. **新增 `assets/tool-panel-theme.css`**：把建筑抓取范式提炼为 `panel-*` 通用类（头栏 / 白卡容器 / 分段控件 / 字段栅格 / 行内输入条 / 按钮三态 / 进度 / 状态），全部消费 `theme.css` 与 `toc-theme.css` 既有令牌，不新增第四套；`App.vue` 引入顺序排在两者之后。
3. **五面板迁移**：风水罗盘白底徽章头 → 渐变横幅 + 关闭钮，`seg/seg-btn` → `panel-tabs/panel-tab`，`field-block` → `panel-field`，硬编码色（`#1c62b9` 等 9 处）全清；公交 / 驾车移除私有 `--accent-gradient` 与径向渐变背景，保留 `--accent-*` 作为模式语义，硬编码色改令牌，副标题硬编码英文改 `routing.busSubtitle` / `routing.driveSubtitle`；天气看板头栏统一、`refresh` 降为头栏次级动作、补齐 close 契约（`emits: []` → `['close']`）并由 `SidePanel.vue` 接线回到热点新闻 tab；建筑抓取 `txb-*` 骨架类迁为 `panel-*`（视觉零变化，保留凭证遮蔽 / 图层多选 / 合规弹窗 / 高德 tab 语义绿），并在后续迭代中进一步重构为四分区（见第五节）。
4. **接口边界**：面板↔宿主统一 `emits: ['close']`；业务能力接口（路线回调 / Cesium viewer / token）不强行抽象——无语义对应关系，硬凑会造假接口。

#### 五、建筑白模抓取面板 UI 重构

1. **根因**：头栏之下一个 `.panel-card` 里平铺 14 个块，「从哪抓 / 抓哪里 / 抓什么 / 抓取与结果」四类语义混在一张卡；合规声明（抓取的前置条件）排在抓取按钮与结果**之后**；级别用原生 `<select>`；天地图 20 层多选是虚线框里的两列 checkbox 列表；腾讯无需凭证却渲染了一个「填了也不生效、格式不符还会中止抓取」的输入框；另有高德 tab 硬编码 `#f0fdf4` / `#15803d` 与对话框遮罩 `rgba(15, 23, 42, 0.46)` / `#ffffff` 回退。
2. **四分区**：`.panel-card` 外壳 → 「数据源 / 范围 / 矢量图层（仅天地图）/ 抓取与结果」四个共享 `.panel-surface`，小节标题用 `.panel-surface-title` + 6px 品牌圆点；面板底色改极淡品牌晕染；`.txb-layers` 虚线框与 `.txb-compliance` 描边框两套私有容器语言删除。
3. **任务流归位**：合规块前移到抓取按钮上方（弱底）；估算 → 动作 → 进度（含百分比）→ 错误 → 结果（分层明细改双列、计数右对齐）依次排在同一分区内；免责声明扁平置底。
4. **控件改造**：级别原生 `<select>` → 共享 `.panel-tabs` 分段（`role="group"` + `aria-pressed`），高德保留固定 z14 说明胶囊；20 层多选 → 芯片栅格（层码徽标 + 中文名，勾选框保留在 DOM 仅视觉隐藏）+ 全选开关行 + 「已选 N / 20」计数胶囊；源 tab 去掉不完整的 `role="tablist"`，三源统一共享 active 样式并靠图标区分。
5. **减法**：腾讯源不再渲染凭证输入框（同时删除两个失效 i18n 键 `sourceCredential` / `sourceCredentialTencentPlaceholder`）。
6. **令牌化与子组件对齐**：高德 tab 硬编码绿、对话框遮罩 / 背景回退全部回令牌；共享 `ExtentPicker` 在面板内用 `:deep()` 对齐（去描边、品牌 / 中性 / 危险三色、30px 高），组件本身零改动（空间分析、底图下载两个消费方不受影响）。
7. **自适应**：`container-type` + `@container (max-width: 280px)` 源分段隐藏图标；面板自身成为滚动容器（`overscroll-behavior: contain` + `scrollbar-gutter: stable`）；`.bf-surface > *` 与经纬度栅格 `min-width` 清零，修掉 270px 档输入框溢出面板的既有缺陷；`pointer: coarse` 命中区 ≥40px；`prefers-reduced-motion` 关动画。

#### 六、天气看板：单表面层次 + 地图交互式取点 + 429 防护

1. **单表面层次**：面板内 9 个区块原为「白底 + 1px 描边 + 12px 圆角」，底色双径向绿光斑与白卡抢色，布局按宽面板假设设计（图表双列、预报表格 `min-width: 940px`），而侧栏默认宽度只有视口 30%（1440 屏 ≈ 432px）。共享骨架补 `.panel-surface` / `.panel-disclosure` / `.panel-surface-title` 三个原语（全部消费既有令牌，未新增第四套投影）；卡片 9 → 4；预报 10 列横向滚动表格 → 响应式行列表（`≥560px` 容器切「日期左列 + 昼/夜并排」）；接口元信息 8 项 + 实况全字段 9 项收进 `<details>` 默认收起。顺带删除一条永不生效的规则（容器不能给自身设样式）。
2. **地图交互式取点**：链路两端早已存在、中间断线——OL `singleclick` 已抛 `map-click` 却无消费者，天气侧已 watch `weatherStore.mapPointTrigger` 并实现「逆地理编码 → adcode → 天气双请求」，但 `setMapPointTrigger` 全项目零调用。本次补生产者接线：`useMapInteractionPickers` 新增 `startWeatherPointPick` / `cancelWeatherPointPick`，三条选点通道互斥（后启动者 reject 先启动者）；`singleclick` 职责链在逆地理编码之后插入天气分支，命中即 `return`，不触发要素属性查询与栅格点查；点击处打独立 `VectorLayer` 定位标记（`Z_BAND.DATA + 320`，与 `busPickLayer` 同构，**不进图层树 TOC**——临时交互产物）；能力桥接 `MapContainer → useHomeLayerAndMapRouting → HomeView → SidePanel → WeatherChartPanel`，3D 下显式拒绝（天气看板恒为 2D）；查询区收敛为「地图选点 / 城市名称」两段；`useWeatherData` 新增 `isResolvingLocation`（逆地理编码异步期间既无数据也无 `isBusy`，面板需独立判据）与 `resolveAdcodeByLonLat` 的 `notify` 选项（主动取点失败提示，地图联动保持静默）；面板卸载强制取消取点并清标记，避免地图停在「等待点击」且点击被天气通道吞掉。
3. **429 防护**：取点把操作成本从「手输 6 位 adcode」降为零，频率随之上升。核查确认一次取点**固定消耗 3 次后端配额**（regeo ×1 + weather base/all ×2，`require_api_access_or_guest` 在 handler 前即扣费），而 429 在整条链路上**完全静默**（`client.ts` 429 分支提前 reject 绕过 `showError`，`weather.ts` 仅 `console.warn`，`loadWeatherByAdcode` catch 全部吞掉），用户表现为「点了地图界面不动」。本次区分「平台额度耗尽」（`detailCode=QUOTA_EXCEEDED`，当日不可恢复）与「上游限流」（同为 429 但可稍后重试）并分别提示，替换误导性的「请换个位置再试」；新增 `isQuotaBlocked` + 查询区常驻说明条（一次性 toast 会被当成「自己点错位置」而忽略），耗尽后取点与城市名入口均禁用，且不持久化（避免次日额度恢复仍被锁死）；解析在途时**直接丢弃**新取点请求而非 abort——请求一旦到达后端配额已落库，abort 只释放浏览器连接槽位，「不发」是纯前端唯一能真正减少配额消耗的手段。纯前端，`backend/` 与 `deploy/` 零改动。

#### 七、路线规划面板（公交 / 驾车）UI 重构

1. **根因**：结构性而非色值性——起终点区「双按钮 + 双列坐标卡」4 块并排，把侧栏默认 30%（1440 屏 ≈ 432px）下的搜索框压到不足 190px；结果区候选路线 / 分段步骤左右双栏且用**视口断点**（侧栏宽度由 `sidePanelRatio` 决定，与视口无固定关系）；`.panel-card → .result-pane → .result-card → .seg-tag` 四层常驻描边；同一面板三套强调色（头栏品牌绿 / 驾车 `--info` 蓝 / 取点卡硬编码 `#1f6a3f`·`#2563eb`）；调试信息夹在表单与结果之间。
2. **起终点**：`MapPointPickerCard` 改为单列两行（左侧轨线串起起点实心点 / 终点空心点 + 标签 + 搜索框 + 地图取点钮 + 地址 / 坐标），取点态改行内提示 + 输入框语义态绿环，颜色全部回 `theme.css` 令牌；props / emits / 搜索逻辑不变。
3. **策略与主操作**：原生 `<select>` → `.panel-tabs` 分段（`aria-pressed`），选项文案去掉接口编号前缀；主按钮整行宽，忙碌态图标旋转。
4. **结果区**：去掉 `.panel-card` 外壳与双栏 `.planner-main`，改共享 `.panel-surface`——公交 = 候选路线 + 分段步骤时间轴；驾车 = 总耗时 / 总距离指标块 + 导航步骤时间轴（节点环色跟随地图分段配色）；空态与错误分列，不再互相顶替。
5. **调试信息**：`panel-disclosure` 折叠区移到面板末尾，默认收起。
6. **窄侧栏优先**：宽度自适应改走 `@container route-planner`——`≥640px` 公交结果左右分栏，`≤320px` 策略分段 2×2、概览单列；`pointer: coarse` 下主按钮 ≥40px、结果行 ≥44px。

#### 八、风水罗盘控制面板 UI 重构

1. **根因**：头栏之下一个 `.panel-card` 平铺 10 个控件块，开关 / 外观 / 位置三类语义混在一张卡；主题这一纯视觉属性用原生 `<select>`（要先点开才看得到）；传感器权限、配置加载 / 错误三枚胶囊堆在卡片最底部，与主体分离；另有 `rgba(255,255,255,…)` / `#ffffff` 硬编码与五组状态色 `rgba()`。
2. **四分区**：`.panel-card` 外壳 → 「显示 / 主题 / 尺寸与外观 / 位置」四个共享 `.panel-surface`，小节标题用 `.panel-surface-title` + 6px 品牌圆点；未启用分区整体降透明度。
3. **主题色板直选**：原生 `<select>` → 5 枚色板按钮（迷你盘面：底色 = `line.borderColor`、内环 = `line.scaleColor`、指针 = `line.scaleHighlightColor`，与地图盘面同源，经 `getCompassThemeIndex` 取主题配置，不会过期）；`role="group"` + `aria-pressed`，加载中整组禁用并显示旋转 `LoaderCircle`。未使用仓库里已过期的 `svg/themes/images/*.png` 预览图。
4. **状态归位**：传感器权限 → 「硬件朝向同步」开关下方说明行；配置加载 → 主题标题右侧；配置错误 → 主题区下方共享 `.panel-error`。
5. **控件与文案**：私有 `.join-bar` 全部删除，坐标改带可见标签的双列 `.panel-input`；「应用坐标」/「GPS」改共享 `.panel-btn` 等宽并排；模式分段文案缩短为「地理实体 / 设备 HUD」并补图标；滑杆补 `:focus-visible` 焦点环。
6. **自适应**：`container-type` + `@container (max-width: 370px)` 主题色板 5 列 → 3 列；`scrollbar-gutter: stable` + `overscroll-behavior: contain`；`pointer: coarse` 命中区 ≥40px；`prefers-reduced-motion` 关动画。

#### 九、顶栏功能菜单 UI 重构

1. **根因**：结构性而非色值性——「分析工具 / 路线规划」两个分区各只有 2 项，标题密度高于内容；工具项与开关项是透明底幽灵按钮，整张菜单没有可读的分组块面；开关项状态点排在图标左侧（`圆点 → 图标 → 文案`），与其它项不对齐且随文案长度错位；主操作「图层管理」只是淡绿条，缺少入口语义；容器仍是 `1px` 描边 + `rgba(255,255,255,0.96)` 硬编码底色 + 手写投影。
2. **分区合并**：「分析工具 / 路线规划」合并为单个 2×2「工具」栅格；`topbar.sectionTools` 文案改为「工具 / Tools」，删除失效键 `topbar.sectionRoute`（全库检索零引用）。
3. **入口卡与表面化**：「图层管理」改为渐变图标瓦片 + 标题 + 右箭头，仍是全菜单唯一强调块；工具项与开关项统一弱底圆角瓦片（悬停转品牌淡底）；常用地点改胶囊；彩蛋「鸡汤」保持最弱一级。
4. **状态点右移**：开关项改为 `图标 → 文案 → 状态点`，两点成列对齐并补 `aria-pressed`。
5. **容器令牌化（仅 `.tools-menu` 作用域）**：去描边、圆角 16px、底色 `color-mix(--bg-primary 96%)`、投影改 `--shadow-float`；宽度 `280px` → `min(320px, calc(100vw - 24px))`，6 字标签（返回地图视图 / 关闭日志监控）不再吃紧。
6. **可达性**：头栏新增关闭钮（新增 `topbar.closeMenu` 中英键）；触发按钮补 `aria-expanded` + `aria-haspopup`；菜单补 `role="dialog"` + `aria-label`；新增 Esc 收起（与点击空白处等价，同时作用于两个菜单）；统一 `:focus-visible` 焦点环；`pointer: coarse` 命中区 ≥40px；`prefers-reduced-motion` 关动画。共享 `.menu-*` 类零改动，「屏幕特效」菜单视觉不变。

#### 十、空间分析面板 UI 重构

1. **根因**：用户反馈「操作逻辑不顺、是竖向的」，核对后确认是结构性问题——8 个工具竖排成约 450px 的长列表，参数区排在列表**之后**（点完工具要往下滚才看得到），每个字段又是「标签在上控件在下」的单列纵排，执行按钮随参数多少上下漂移。
2. **工具轨横向化**：8 行竖排列表 → 4×2 横向瓦片（图标在上、短名在下，新增 `spatial.toolsShort.*`），列表高度 450px → 约 136px；全名与说明改在参数区顶部一行显示。
3. **参数行内化**：字段统一为「标签在左 88px + 控件在右」；「目标图层」的点要素约束改用标签下的次级小字（新增 `spatial.pointOnly`），不再断字换行。
4. **底部固定动作栏**：8 个执行按钮收敛为 1 个（按当前工具派发），结果条紧贴按钮上方，提示条置于最底部——「选工具 → 填参数 → 执行」三段位置恒定，任何工具都不必滚动找按钮。
5. **字段共享**：目标图层下拉由 6 处合并为 1 处（原生 `<select>` 7 → 3）；空间聚合与渔网**共用同一份 BBox 与同一个 `ExtentPicker`**，切换工具不必重新框选（8 个 ref → 4 个、4 个回调 → 2 个）。
6. **控件与令牌**：叠加方式 / 网格类型 / 几何类型改共享 `.panel-tabs` 分段；输入与下拉改共享 `.panel-input` / `.panel-select`；BBox 四宫格补可见标签；8 个工具硬编码色与必填星号 `#e74c3c` 删除；容器去描边、圆角 16px、`--shadow-float`；共享 `ExtentPicker` 仅用 `:deep()` 对齐，组件本身零改动。
7. **宽度与自适应**：220px → `min(320px, calc(100vw - 80px))`（扣除宿主 `left: 68px` 偏移，窄屏不溢出）；`@container` ≤280px 工具轨 4 → 3 列、≤220px 2 列且字段转纵排；`pointer: coarse` 命中区 ≥40px；`prefers-reduced-motion` 关动画。
8. **可达性与文案**：工具瓦片补 `aria-pressed`、结果条补 `role="status"`、统一 `:focus-visible` 焦点环；删除 5 个失效键（`convexHullTarget` / `multiRingTarget` / `simplifyTarget` / `voronoiTarget` / `aggregateTarget`，全库检索零引用），`multiRingDistance` 去掉重复的「逗号分隔」说明。**`analysis` / `close` 事件契约与各载荷字段不变。**

#### 十一、批次 Code Review 修复（本版收口时补，10 项）

1. **`WeatherChartPanel` 关闭钮取到不存在的 i18n 键**：原写 `t('close')`，全库无根级 `close` 键，`getMessage` 会回退成字面量 `close`（提示气泡与读屏文案双语下均显示英文 `close`）。改为 `t('common.close')`。
2. **`useDismissable` 的 Esc 会吃掉内层键盘事件**：原实现于 `document` 捕获阶段 `stopPropagation()`，事件到不了内层控件——`ThemedSelect` 下拉打开时按 Esc，下拉关不掉、弹层反被关掉；且同一节点上的其它捕获监听不受 `stopPropagation` 约束。改为冒泡阶段监听 + `defaultPrevented` 判定。
3. **`useFocusTrap` 把 `tabindex="-1"` 元素算进 Tab 循环**：并集选择器里 `button:not([disabled])` 会命中 `tabindex="-1"` 的按钮。补 `tabIndex < 0` 过滤。
4. **`ApiManagementPanel` 四处骨架 `aria-label` 硬编码中文**：英文界面下读屏仍读中文。补 `apiManagement.loading{UserStats,EndpointStats,Logs,Quota}` 中英四键并改为 `t(...)`。
5. **`exportFormatting.ts` / `layerExportService.ts` 文件尾为孤立 `CR`**：git 记为「末尾无换行」，与全仓 LF 不一致。已归一为 `\n`。
6. **`UiDialog` 的 `closeOnEsc` 只在注册时读取一次**：原把 `props.closeOnEsc` 作为布尔传给 `useDismissable({ escape })`，`register()` 时决定是否挂 `keydown`，运行期改 prop 不生效。`useDismissable` 的 `escape` / `outside` 扩展为 `boolean | (() => boolean)`，监听恒定挂载、事件内经 `resolvePolicy()` 求值；`UiDialog` 改传 `escape: () => this.props.closeOnEsc`。（原第 6 项「`submitQuery()` 原型方法」已随地图交互式取点方案移除该方法，不再作为本批变更项。）
7. **`defineResilientAsync` 承诺了一个从未存在的「点击重试」入口**：失败态把 `onClick` / `onKeydown` / `role="button"` / `tabindex` 全部写进了 `style` 对象（Vue 只把 `style` 里的键当 CSS 属性，事件与 ARIA 属性一律不生效），且 `defineAsyncComponent` 只向 `errorComponent` 注入 `{ error }`、**从不注入 `retry`**——`props.retry` 恒为 `null`，整个分支永不执行。已删除该假入口与死 prop，失败态改为静态 `role="alert"` 文案（`common.loadFailed`），并在注释中写明真实自愈边界：`loadWithRetry` 3 次尝试 + 线性退避，耗尽后需刷新页面。
8. **`useFocusTrap` 缺少层级隔离，嵌套弹层会无限抢焦点**：`useDismissable` 有 `layerStack` 而焦点陷阱没有，确认框压在对话框上时两者互相把焦点拉回自己（A 看到焦点落在 B 内 → 拉回 A → B 看到落在 A 内 → 拉回 B），形成 `focusin` 死循环，表现为界面卡死。补模块级 `trapStack`，只有栈顶处理 Tab 与 `focusin`；卸载时同步出栈，避免栈顶停在一个已销毁的陷阱上。
9. **`MapPointPickerCard` 新增 `z-index: 1` 触发 UI 门禁回退**：`.pp-rail::after` 在 DOM 顺序上晚于 `.pp-marker`，连接线会盖住圆点，原实现用 `z-index` 抬起圆点。改为 `::before`（生成盒先于子节点绘制），圆点天然压线，魔数删除，`z-index` 棘轮指标回到基线。
10. **骨架 `aria-label` 硬编码中文**：`createSkeletonTree` 的 `aria-label: '内容加载中'` 在英文界面下仍读中文，与同批 `AdminControlPanel` / `LocationSearch` 的做法不一致。改为 `translate('common.loading')`（`translate` 在 render 期读取 `messages` ref，切换语言会重渲染）；`locales/core` 中英同步补 `common.loadFailed`。

> **门禁归属更正**：`CheckUiConventions` 的 `z-index` 回退（90 → 91）曾在 V3.7.27 / V3.7.30 两份日志中被归到 `app/HomeView.vue`（该文件 5 处魔数为存量，非本批引入）。逐文件比对 HEAD 与工作区后确认真正的新增项在 `MapPointPickerCard.vue`，即第 9 项。该脚本的失败明细固定打印「全仓前 5 处」而非「新增处」，易致误判，已在交接块记为工具待改进项。

#### 十一·补、用户中心全 tab 统一 + 终审修复（工作区批次并入 V3.7.24）

> 用户中心（账号浮窗）重构在工作区曾以内部号 V3.7.25 推进（README 三处 + 一份过程日志），按本次「统一为 V3.7.24」指令并入本条，不新起修订号。

1. **用户中心共享原语层**：新增 `assets/user-center-theme.css`（`uc-*` 前缀），概览 / 偏好 / 安全三个 tab 与 API 管理、密钥管理、管理后台收敛到同一套卡片、指标条、设置行、按钮族、输入组与空态；去描边 + `--shadow-float` 双层投影，`pointer: coarse` 触屏档与 `prefers-reduced-motion` 降级齐备；缩小态（浮窗）与放大态（全屏）靠容器查询共用一套版式。
2. **结构树一致性与门禁误报修复**：核实 `user-center-theme.css` 已登记进 `frontend-structure.md`（`CheckStructureTree` 792/792 通过，工作区曾因并发写入短暂显示 791/792）；该文件第 14 行注释原文含 `transition: all` 字面量，`CheckUiConventions` 仅跳过 `*`/`/*`/`//` 开头的行，未识别 `·` 列表符号的 CSS 注释块，导致误报硬错误。已将注释措辞改为不含该字面量的等价表述（检测器缺陷另记 TODO，不在本批扩大范围）。
3. **终审复核**：全量 `vue-tsc --noEmit` 0 错误（前序日志所记 `AdminControlPanel.vue` 15 条错误已随工作区后续改写消除）；模板调用方法与 store API 逐一核对，无臆造；i18n 新增键（`common.loadFailed`、`dialog.*`、`weather.quota*`）中英双语齐全；README 版本演进表恢复恒定 3 行。

#### 十二、验证测试

- **Agent 已执行**：`vue-tsc --noEmit` 首轮 0 错误（最终复跑的 15 条错误全部来自并行会话未暂存的 `AdminControlPanel.vue` 改写，非本批改动）；`CheckStructureTree.py` 791/791（漏登记 0 · 幽灵条目 0）；`CheckConfigRegistry.py` B1–B4 / F1–F3 全通过（catalog 162 key · 前端 VITE_ 13 个）；`CheckDomainDeps.py` common→ol / common→cesium / cesium→ol / ol→cesium 四向 0 违规；`CheckVueParadigm.py` 75/75；`CheckUiConventions.py` 通过（`z-index` 90 = 基线 90、原生 `<select>` 24 = 24、内联 `<svg>` 70 = 70、硬编码色值 1046 = 1046）；`ESLint` 对改动目录零告警；i18n 键全量校验（64 个改动文件、0 缺失，`zh-CN` / `en-US` 各 2283 键完全对齐）；`panel-*` / `sk-*` 类名全部有定义（唯一未命中项位于 HTML 注释内，属误报）。
- **空间分析面板补充复验（归并后追加）**：`vue-tsc --noEmit` 0 错误；`ESLint`（面板 `.vue` / `.ts` + 中英 `ui.ts`）0 problem；`CheckVueParadigm.py` 75/75；`CheckStructureTree.py` 792/792（本批补登 `user-center-theme.css`）；`CheckConfigRegistry.py` 全通过；`CheckUiConventions.py` 基线已收紧为 `z-index` 89 / 原生 `<select>` 19 / 内联 `<svg>` 66 / 硬编码色值 1037（工作区 `user-center-theme.css` 以令牌为主，实测色值进一步降至 1031，属下降非回退）。离线 SSR 预览覆盖 11 个状态 × 3 档宽度（340 / 270 / 200）逐态核验。
- **终审复验（V3.7.24 统一后）**：`vue-tsc --noEmit` 0 错误；`CheckStructureTree.py` 792/792；`CheckConfigRegistry.py` B1–B4 / F1–F3 全通过；`CheckUiConventions.py` 四项指标均 ≤ 基线硬错误 0。
- **待用户实机验证**：五个工具面板在桌面与触屏下的头栏 / 字段对齐；顶栏功能菜单 320px 宽度、关闭钮与 Esc 收起、开关状态点右对齐；天气关闭按钮回到新闻 tab；建筑抓取视觉零回归（四分区 / 芯片栅格 / 270px 档输入框）；公交 / 驾车模式色区分；对话框 Tab 循环、Esc 关闭、嵌套确认框（对话框内触发删除确认）焦点不抖动；确认框在管理后台删除、密钥删除、要素删除三处的文案与默认焦点；骨架屏在慢网（DevTools 3G）下的高度稳定性；天气取点四态（空闲 / 等待点击 / 解析中 / 配额耗尽）；路线规划在 320px 窄侧栏下的分段与时间轴；罗盘主题色板 5 → 3 列换行；空间分析八个工具逐一执行、聚合与渔网共用已框选范围、叠加分析同图层报错、英文界面短名与「Point features only」、窄屏不溢出左侧控件轨。
- 未执行任何 Git 写操作。

### V3.7.23 (2026-12-05) — 天地图 MVT 主题族 + HF OAuth 头像修复 + 登录页开发提示 + 管理页签滚动行为（L2）

> **版本归并说明**：按用户明确指令，本批暂存区全部改动（内部迭代号 V3.7.23–V3.7.25 共 3 个）统一归并为唯一版本 **V3.7.23**。四份过程日志保留原文件名与内容不迁移、不改写，仅在文首补记归并说明，作为追溯链。
>
> 日志：[天地图 MVT 主题族](../LLM_record/26-12/2026-12-05/2026-12-05-tianditu-mvt-theme-family.md) · [HF 头像 URL 归一化](../LLM_record/26-12/2026-12-05/2026-12-05-fix-hf-oauth-avatar-url.md) · [管理页签取消 sticky](../LLM_record/26-12/2026-12-05/2026-12-05-unsticky-admin-tabs.md) · [开发管理员提示](../LLM_record/26-12/2026-12-05/2026-12-05-dev-admin-login-hint.md)

#### 一、底图 · 天地图 MVT 主题族（OL 2D / Cesium 降级）

1. **新增 4 种主题定义**：`category-vector.ts` 追加 `vector_tianditu_mvt_amap` / `_default` / `_google` / `_dark`（order 304–307），与既有 `vector_tianditu_mvt`（科技深蓝）共用同一 MVT 瓦片源 `.../tdt-mvt/mvt/{z}/{x}/{y}`，仅 `styleUrl` 不同；命名统一为「天地图矢量(MVT·风格名)」，描述补全风格语义。
2. **预设追加**：`basemapPresets.ts` 末尾追加 4 条预设（URL `l` 编号 289–292），遵守「新增只能追加到末尾」的编号冻结约束，既有 1–288 编号不变；`vector_tianditu_mvt_preset` 标签同步为「天地图MVT(科技深蓝)」。
3. **精选清单**：`category-recommended.ts` 补入「官方默认」「高德素雅」两款，精选区共 3 款 MVT 主题。
4. **Cesium 降级改为前缀规则**：`basemapProviderFactory.ts` 以 `isTiandituMvtLayerId()` + `resolveCesiumFallbackSourceIds()` 取代原 `CESIUM_SOURCE_FALLBACK_MAP` 单条硬编码；主题族任一成员在 3D 端自动降级为 `vector_tianditu + label_tianditu`，后续新增主题无需再改代码。

#### 二、认证 · HF OAuth 头像 URL 未补全修复（后端）

1. **根因**：HF `whoami-v2` 的 `avatarUrl` 返回相对路径（官方 SDK 测试用例即为 `/avatars/xxx.svg`），原实现原样落库；前端头像消费点只接受 `^https?://`，导致第三方头像始终回退到预设图。
2. **写入层归一化**：新增 `_normalize_avatar_url` / `_huggingface_base_url` 纯工具函数，HF 相对路径按站点基址补全为绝对 URL；Google/GitHub 接入协议白名单校验；HF 基址从已登记的 `HUGGINGFACE_OAUTH_PROFILE_URL` 推导，未新增配置 key。
3. **读取层兜底**：`_public_user_payload` 输出前对存量 `/avatars/` 相对路径按 HF 基址补全，无需数据库迁移，旧账号（如 id=88）即时生效。
4. **协议白名单不降级**：裸相对路径与 `javascript:` / `data:` 等伪协议一律置空，维持前端防线。
5. **回归测试**：新增 `tests/test_oauth_avatar_url.py` 7 项测试，覆盖相对/绝对 URL、自定义基址、伪协议拦截与 Google 头像保留；文件自插 `sys.path`，与其余测试一致可在任意 cwd 直接运行。

#### 三、登录页 · 本地开发管理员凭据提示（前端）

1. **用户反馈**：本地开发或首次部署时 `admin` / `123456` 管理员凭据生效，但登录页无提示，不看 README 的使用者无从得知。
2. **安全设计**：拒绝后端接口下发凭据状态（会向公网暴露「默认口令可用」线索）与运行时硬编码，改用 `import.meta.env.DEV` 构建期常量折叠——生产构建中凭据对象被 tree-shake，密码串不进 bundle。
3. **实现**：`publicRuntime.ts` 导出 `DEV_ADMIN_HINT`（仅 dev 构造 `{username,password}`）；`RegisterView.vue` 登录模式密码 hint 区追加一条普通 `.hint` 提示（不额外强调品牌色）；i18n 模板仅含 `{username}` / `{password}` 占位符，无密码明文。
4. **首屏 i18n 补齐**：`locales/core/{zh-CN,en-US}.ts` 同步登记 `auth.devAdminNote`。core 包承担登录页首屏渲染，缺失该 key 会在完整语言包异步合并前闪现原始 key。
5. **文案一致性**：zh-CN / en-US 同步移除「旧用户可暂用原用户名」措辞，两语言仅提示输入邮箱，消除同一表单的跨语言指引分歧。

#### 四、用户中心 · 管理后台页签恢复随滚动隐藏

1. **用户反馈**：用户中心「管理后台页签」（概览与环境 / 系统配置 / 模型与地图 / 数据管理）在滚动面板内容时被 sticky 置顶常驻，用户期望页签随内容一起向上滑出视野。
2. **修复**：移除 `AdminControlPanel.vue` 中 `.tabs-nav` 的 `position: sticky` / `top: 0` / `z-index: 2`；保留 `overflow-x: auto` 供窄面板横向滚动，`flex-shrink: 0` 防止页签被压缩。
3. **范围控制**：`.rows-info-bar` 与 `.data-table thead` 的 sticky 属局部表格内滚动，未改动；`ApiManagementPanel.vue` 的 `.tabs-nav` 原本就无 sticky，未改动。
4. **历史决策覆盖**：V3.7.22 曾为「长表格可达性」加入页签常驻，本次按用户当前指令（§0 优先级最高）回滚该行为。

#### 五、文档与口径修正

1. **底图数量口径重算**：README 与架构文档原写「214 底图预设 / 235 条图层定义」已长期漂移，按实际重算为 **292 条预设（含 7 个 hidden 编号占位）→ 可见 285 条**、**307 条图层定义**；`check-layer-definitions` / `check-basemap-catalog` 均以实际数量为准，故一并校正文档。
2. **MVT 瓦片模板统一**：`vector_tianditu_mvt` / `_amap` 两条定义原被改为带 `.pbf` 后缀，与其余 3 个主题及历史 tilejson 契约（`.../mvt/{z}/{x}/{y}`）不一致，本次统一回无扩展名形式，避免同源不同路径导致部分主题 404。
3. **结构树**：`frontend-structure.md` 的 `category-vector.ts` 条数注释 42 → 46，并补记 MVT 主题族；`project-structure.md` 的 26-12 月度摘要补入本批主题。

**验证**：`vue-tsc --noEmit` 0 错误；`eslint`（11 个改动文件）0 error；`vite build` 通过，生产 bundle 中 `devAdminHint=null` 且 `123456` 零命中；`unittest discover` 150 项全绿（含新增 7 项）；`check-layer-definitions` 307 条 order 1..307 连续、preset stack 全解析；`check-basemap-catalog` 292 预设全通过；结构树门禁 781/781；配置登记门禁 B1–B4 / F1–F3 全绿。实机验证待用户确认：5 种 MVT 主题切换、HF 头像显示、dev 登录页提示、管理页签随滚动隐藏。

### V3.7.22 (2026-12-02) — 文档体系重构 + 全站 emoji 图标化 + 用户中心视觉与弹层修复（L2）

> **版本归并说明**：按用户明确指令，本批暂存区所有改动（内部迭代号 V3.7.22–V3.7.27 共 6 个）统一归并为唯一版本 **V3.7.22**。各过程日志保留原文件名与内容不迁移、不改写，作为追溯链。
>
> 日志：[README 重构](../LLM_record/26-12/2026-12-01/2026-12-01-readme-restructure.md) · [关联文档同步](../LLM_record/26-12/2026-12-01/2026-12-01-linked-docs-sync.md) · [zh-CN 图标化](../LLM_record/26-12/2026-12-02/2026-12-02-zh-cn-emoji-to-lucide-icons.md) · [en-US 与天气图标](../LLM_record/26-12/2026-12-02/2026-12-02-emoji-sweep-en-us-and-icons.md) · [ThemedSelect 弹层](../LLM_record/26-12/2026-12-02/2026-12-02-themed-select-teleport-fix.md) · [管理后台视觉](../LLM_record/26-12/2026-12-02/2026-12-02-weather-icon-and-admin-ui-polish.md) · [管理后台布局](../LLM_record/26-12/2026-12-02/2026-12-02-admin-panel-visual-refresh.md)

#### 一、文档体系重构（README / 英文版 / 关联文档）

1. **根 README 信息架构重构**：删除首屏 9 枚技术徽章与 7 项 51.la 指标，改为「标题 + 一句话定位 + 在线演示 / 快速开始 / 文档导航」开场；4 张能力表（31 行）压缩为「特别之处」5 条 + 模块全景 3 行；30 项目录改「按意图导航」8 行；架构 Mermaid 图与 API / 域名表改为指向 `Docs/Architecture/` 既有权威文件，消除半复制；约 650 行 → 242 行，30 个 `Docs/` 相对链接逐条验证存在。
2. **英文 README 重写**：`Docs/README_EN.md` 原停留 V3.6.42（2026-11-07），落后 20+ 版本；按中文版结构与代码事实完整重写，597 → 274 行，技术栈徽章、能力描述、功能预览、已知限制、版本演进全部对齐，31 个 Docs 相对链接验证有效。
3. **后端说明文档纠错**：`backend/README.md` 原声称含 Google 瓦片代理、通用 `/proxy/*`、GCJ-02 纠偏与 `/api/download/*` 四处已迁出能力；据 `backend/api/` 实际路由核实后重写能力清单为 15 组 `/api/*`，历史 API 示例以 HTML 注释保留追溯，第 7 节「裸 uvicorn」改为 Docker 运行。
4. **前端说明文档纠错**：`frontend/README.md` 的 Node 18+ → 20 LTS+、npm 9+ → 10+、AI 助手「三层降级」→ 三种 Key 模式；中英文「八大功能架构」措辞统一为「架构文档」。
5. **Guide 文档纠错**：`faq.md` 技术栈据 `package.json` / `pyproject.toml` 全量更新（Vite 8.3 / OL 10.11 / Cesium 1.146 / Vue 3.5.44 / Rapier 0.21 等），Q&A 中「直接运行 Uvicorn」「导入格式」修正；`handover.md` 基线版本 V3.4.46 硬编码改为指向根 README 的 SSOT 写法。
6. **架构文档 SSOT 修正**：`Architecture/agent-capability-system.md` 硬编码「现行版本 V3.7.17」改为指向根 README 项目简介行，与其余架构文档一致。

#### 二、全站 emoji 图标化（zh-CN → en-US → 硬编码与模板符号）

7. **zh-CN 文案去 emoji（30 处）**：`zh-CN/{ui,misc,search-shell,cesium-basic,admin}.ts` 装饰性 emoji 全部清理为纯文本；箭头 / 掩码点 / 勾选符等非 emoji 符号保留。
8. **zh-CN 消费点补 Lucide 图标**：`ChatServiceStatus` 模式徽章按路由模式渲染 `Bot / KeyRound / ShieldCheck`；`ExtentPicker` 与 `CesiumExtentPicker` 框选提示补 `BoxSelect / CircleCheck`；`TOCPanel` 上传提示补 `AlertTriangle / Info`、扫描态 `⏳ → Loader2`（新增 `toc-spin`）；`ApiKeysManagementPanel` 标题、5 张密钥卡、3 个区块标题及默认 AI 状态补 9 类图标。
9. **en-US 文案去 emoji（28 处）**：`locales/en-US/{admin,cesium-basic,misc,search-shell,ui}.ts` 清理 19 类 emoji；API 密钥等消费点图标由组件侧渲染，文案去 emoji 即自动获得图标。
10. **硬编码 UI 字符串（12 处）**：聊天编排完成 / 重复调用中止 / 步数上限提示、Agent 模型加载提示、路由配置提示、Cesium 通视与限高状态文案、路线错误行；Markdown 导出把状态符改为「成功 / 失败 / 进行中」文字。
11. **模板符号 → Lucide（8 处）**：罗盘释义面板 `✕ → X`、`⬛ → Moon`、`✦ → Sparkles`；属性表列头 `✓ → Check`。
12. **后端与脚本**：`email_service.py` 邮件模板去掉标题 `🌍` 与有效期提示 `⏰`；`fetch_wayback_layers.{js,py}` 与 `CheckConfigRegistry.py` 的控制台输出去 emoji（邮件客户端与终端字体回退差异最大）。
13. **保留项**：注释内 emoji、八卦卦象字符（`☷☳☲☱☰☴☵☶`）、箭头与勾选符等非 emoji 符号不改；Cesium lil-gui 按钮标签等无插槽的纯文本场景仅去 emoji，不臆造渲染能力。

#### 三、天气图标改为 Vue Component

14. **string → Component**：`WEATHER_ICON_MAP` 改为 `Record<string, Component>`（18 项映射 Sun / CloudSun / CloudRain / CloudSnow / CloudFog / Wind / Tornado 等），新增 `DEFAULT_WEATHER_ICON` 与 `RAIN_FOCUS_ICONS`；`weatherIcon` prop 改 `PropType<Component>`；实况卡片、降雨聚焦、7 日预报三处渲染改 `<component :is>`；`weather.liveCurrent` 中英双语去掉 `{icon}` 占位。
15. **文本插值泄漏修复**：`WeatherLiveCards.vue` 的 `{{ hit.icon }}` 仍按字符串插值，页面直接输出 `(props, { slots }) => h(Icon, …)` 函数源码；改为 `<component :is="hit.icon" :size="12" />`，并补 inline-flex 对齐与 svg 不收缩。

#### 四、用户中心与共享控件

16. **ThemedSelect 弹层裁切修复**：菜单由组件内 `position: absolute` 改为 `<Teleport to="body">` + `position: fixed`，按触发按钮 rect 计算坐标；下方空间不足时翻转到上方，左右夹取到视口内，首帧先落估算坐标避免闪烁；外部点击判定同时排除触发根与 Teleport 菜单；`scroll` / `resize` 捕获阶段跟随重定位（菜单自身滚动除外）；`z-index: 10000`（高于全屏用户中心 5001），补 `overscroll-behavior: contain`。
17. **弹层高度自适应**：渲染后按真实内容高度（`scrollHeight`，不受 `max-height` 截断）精修坐标；视口过矮时把菜单高度压到可用空间内并选空间更大的一侧——否则夹取 `top` 会把菜单顶回触发按钮上方形成遮挡。
18. **管理后台视觉重构**：页签改单行分段控件（白底 + `--shadow-float`，选中态品牌色浅底胶囊）；KPI 由 `minmax(210px)` 竖排改 2×2（`minmax(160px)`）；`.section-box` / `.env-grid` 去嵌套盒子改「小标题 + 发丝线 + 分隔线列表」；卡片去常驻描边改 16px 圆角 + `--shadow-float` + hover 抬升；`admin-body` 加极淡品牌顶光 + 浅灰底；表单控件统一 40px 高 / 8px 圆角。
19. **API 管理页签同源改造**：5 个页签由「渐变卡片 + `::after` 指示条 + `repeat(5, minmax(148px,1fr))`」改为同款分段控件，布局改 `flex: 1 1 auto` + `min-width: max-content` + 轨道横向滚动（390px 约 3.7 项可见，被截断项即滚动提示）；新增 `selectTabAndReveal()` 让选中项自动滚入视野；页签补 `title` 供桌面悬停查看全名。
20. **容器查询替代视口断点**：`.api-management-container` 加 `container-type: inline-size` + `container-name: api-panel`，三处 `@media` 改 `@container api-panel`——用户中心是弹窗面板，视口宽 ≠ 面板宽，原断点在「宽视口 + 窄面板」时不触发，5 段被等分压成「配…」。
21. **面板头部与筛选条**：`.panel-header` 标题降至 15px/700；搜索框改带 Lucide `Search` 图标的 `.search-field`；输入框与 ThemedSelect 统一 40px 高 / 8px 圆角 / `--border-light` 描边 + 品牌聚焦环；`<label>统计天数：</label>` 改 `.filter-label` 并去全角冒号；`.btn-refresh` 去渐变改品牌实色；配额 / 模型统计 / 调用日志三个页签共用同一套规则。
22. **数据管理工具栏三行控制带**：窄容器按「表选择 + 操作图标 / 搜索 / 翻页」三行网格排布，文字降为视觉隐藏（`aria-label` 保留可访问名），点击区 40px 见方；导出按钮由翻页组移入操作组；翻页三段合为分段控件。
23. **滚动归属统一**：`.admin-layout` 由 `height: 100%` + `overflow: hidden` 改为 `height: auto` + `min-height: 100%` + `overflow: visible`，`.admin-body` 去自建滚动与内边距，滚动统一交给宿主 `.panel-body`；`FloatingAccountPanel` 的 `.panel-body` 内边距 16/18 → 10/10。
24. **页签常驻修复**：滚动改由宿主承担后页签会随内容滚出视野，长表格 / 长配置页失去唯一导航入口；`.tabs-nav` 补 `position: sticky` + `top: 0`，恢复重构前「页签常驻」的可达性。
25. **触屏基线**：新增图标均写入 `@media (pointer: coarse)` glyph 放大档；触屏下禁用卡片 hover 粘滞抬升，避免点击后长期处于浮起态。

**验证**：`vue-tsc --noEmit` 0 错误；`eslint` 0 error；`vite build` 通过；结构树门禁 781/781、配置登记门禁 B1–B4 / F1–F3 全绿；平台红线自查无命中。实机验证待用户确认天气面板、用户中心各页签与下拉弹层。

### V3.7.21 (2026-12-01) — 五级行政区划扩展 + 标注链路架构收敛 + 图层几何量算（L3）

> **版本归并说明**：按用户明确指令，本批暂存区所有改动（内部迭代号 V3.7.21–V3.7.28 共 8 个）统一归并为唯一版本 **V3.7.21**。各过程日志保留原文件名与内容不迁移、不改写，作为追溯链。
>
> 方案：[五级行政区划](../TODO/2026-11-30-five-level-administrative-divisions-plan.md) · [几何量算](../TODO/2026-12-01-layer-geometry-metrics-plan.md) · 架构：[图层动作分发](../Architecture/layer-action-dispatch.md)

#### 一、五级行政区划扩展（省 / 市 / 县 / 乡镇 / 村）

1. **数据源与代理**：逆向并实测 `map.ruiduobao.com` 五级树 / 按需 gson / SSE 搜索 / 坐标落区接口；在 CF Worker `negiao-api` 新增 `/api/district/{tree,geojson,search,point}`，统一信封、有限重试、剥离 PostGIS WKB `geom` 冗余属性并按级设边缘缓存。源站无 CORS，前端不直连；HF Space 零改动。
2. **前端数据层**：新增 `common/district/{fiveLevelDistrictTypes,fiveLevelDistrictClient}.ts`，`VITE_DISTRICT_FIVE_LEVEL_BASE_URL` 按「登记 → 读取 → 门禁」顺序落地；提供 6/12 位层级判定、五级树、矢量、搜索与落区四类方法，统一超时与信封校验。
3. **五级树**：行政区划面板新增年份选择（2023/2021/2018/2017/2010），省市县静态骨架保留、展开时懒加载乡镇与村；树节点显示加载态与失败态（失败可再次展开重试）。面板搜索框仍为已加载节点的本地过滤；跨层级搜索与坐标落区 API 已封装，UI 接线待后续（TODO T6）。
4. **双引擎加载**：OL `DistrictManager` 与 Cesium scene facade 均支持 12 位 adcode；乡镇/村可能返回点或面，两端均按 feature 实际 geometry 类型自适应样式（点用圆点、面用描边填充）；行政区新增查询源注册并在移除时注销，全部入 TOC。**坐标系按源分流**：阿里云 DataV（GCJ-02）执行 GCJ-02→WGS-84，ruiduobao gson 本身已是 WGS-84（源站零转换 + WKB SRID 4326）原样透传，避免二次转换造成约 500m 偏移。
5. **年份贯通**：`districtYear` 此前只驱动五级树，矢量加载固定 `year=2023`；现树 / 矢量 / Cesium 读取同一 store 状态，消除「树显示 2018、图层仍是 2023」。
6. **层级判定改按 adcode**：静态树此前按深度标注层级，直辖市的区县（北京市→东城区）与省直辖县级市会被误标为「市」，使 tree 查询带错 `level`；改用 `districtLevelOf` 判定，父级名称按节点自身 level 取。静态骨架的 `childrenLoaded` 按实际子级初始化，展开省/市不再重复请求 Worker 并覆盖静态树。
7. **搜索态懒加载**：`filterTreeNodes` 搜索时生成节点**副本**，`load-children` 写入副本导致子节点在关键词变化后丢失、`childrenLoaded` 永不置位；改为回到原树定位规范节点再写入。搜索态自动展开不再展开「未加载」的懒加载节点，避免一次关键词变更对 Worker 打出上百请求。
8. **虚拟聚合节点**：上游把「市辖区」（如 `410201`）当县级条目返回，但它无 DataV 边界（实测 404）也无下级乡镇；「省直辖/自治区直辖县级行政区划」（`419000` / `659000`）同属无边界聚合。现于数据层剔除「市辖区」，并把上述聚合节点标记 `selectable: false` 降级为分组（点击只展开、不派发选中），其真实下级仍可加载。
9. **契约与健壮性**：新增 `DistrictGeoJsonEnvelope` 描述 Worker 顶层要素统计，客户端移除 3 处 `as any`；层级顺序、单复数映射、年份常量收为数据契约常量；`getEnvelope` 补非 JSON 响应与相对基址兜底，错误信息携带路由路径。

#### 二、标注能力：从三条路径收敛为一条

10. **三套并行分发机制**：统一动作路由（`dispatchLayerAction`）、引擎树端口（`dispatchToEngineTree`，仅批量）、容器直调（`mapContainerRef.xxx`）并存。标注开关是**唯一绕过前两者、直调二维容器**的能力：三维处理器表里根本没有该方法 → 三维标注必然失效；区划又靠 Home 层 `sourceType` 特判续命，形成第三条路径。
11. **处理器表覆盖注册**：`registerEngineHandlers` 后注册者整体覆盖先注册表，多个组合函数分别补充方法时会静默丢方法，表现为「某动作时灵时不灵，取决于挂载顺序」。改为**合并注册**。
12. **能力裁决三处维护**：分组白名单在 `resolveLayerCapabilities`（`search|upload`）与 `toLayerNode`（`search|upload|district`）各写一份；`TOCTreeItem` 又用 `isValidLabel(图层名)` 做二次门禁——而标注文本实际来自**要素属性**，与图层名无关。抽出 `LABEL_CAPABLE_GROUPS` + `isLabelGroupCapable` 单一入口，删除图层名门禁；WebGL 大数据图层（无独立标注层）仍不开放。
13. **引擎硬编码**：显隐/透明度/重命名/定位/移除均写死 `engine: 'ol'`，三维节点被派给二维处理器。新增 `resolveActionEngine(layerId)` 按节点前缀判定，五处调用统一替换。
14. **区划标注机制错配**：区划名称与几何共用 `DistrictManager` 同一个 `style` 函数，**没有独立 `labelLayer`**；走通用托管通道会因 `labelLayer` 为空而执行 `layer.setStyle(buildManagedLayerStyle(...))`，既控制不了文字显隐，又用默认样式覆盖了区划专用配色与逐要素名称。现由 `DistrictManager` 自持 `districtLabelVisible` 状态、style 函数按状态分流，区划差异下沉到二维处理器内部。
15. **状态回写（只能关、不能开）**：`tocStore.upsertLayerMeta` 按**字段白名单**重建记录，`labelVisible` 未登记 → 标注状态被静默丢弃 → TOC 节点恒读到「已显示」→ 每次点击都算出 `visible: false`。现将 `labelVisible` 纳入白名单（未传时回落上次值），并对白名单外入参**显式告警**。
16. **五级取景尺度**：原 `DISTRICT_POINT_ZOOM.town = 13` 与 `DISTRICT_FIT_MAX_ZOOM.county = 13` 重合，而乡镇/村常为 Point（extent 退化只能走固定 zoom），使点状乡镇与县级面落在同一 zoom。现改为面尺度上限 省 9 / 市 12 / 县 14 / 镇 16 / 村 18，点尺度 省 6 / 市 9 / 县 12 / 镇 15 / 村 17，Cesium 最小取景 300km / 90km / 30km / 8km / 2.5km，并写入「**任一级点尺度必须严格大于上一级面尺度上限**」的次序约束。

#### 三、图层几何属性计算（面积 / 长度）

17. **能力缺口**：TOC 右键菜单没有几何量算入口，面要素取不到面积、线要素取不到长度。
18. **纯量算模块（common 域）**：新增 `common/geometry/geometryMetrics.ts` —— 球面多边形面积（Chamberlain–Duquette 球面盈余，与 `ol/sphere.getArea` 同源，外环减内环）+ Haversine 长度/周长 + 顶点数；支持 `Polygon / MultiPolygon / LineString / MultiLineString / Point / MultiPoint / GeometryCollection`。半径取 6371008.8 m 与 OL 默认椭球一致。**不 import ol / cesium**，为 3D 复用留通道。
19. **字段契约单一真相源**：`GEOMETRY_FIELDS` 集中定义 `面积(平方米)` / `面积(亩)` / `面积(平方千米)` / `周长(米)` / `长度(米)` / `长度(千米)` / `顶点数`；按几何类型**只写适用字段**，避免整列空白。
20. **入口与贯通**：新增命令 `CALC_GEOMETRY`、能力 `canCalcGeometry`、菜单项「计算几何属性」（紧随「打开属性表」，图标 `Calculator`）；成功后**自动打开属性表**。重复点击为重算覆盖，不产生同义重复列。
21. **坐标系错用（数值错误）**：`serializeManagedFeature` 存的是 `geometry.getCoordinates()`，即**地图投影米制坐标**；直接当经纬度喂给球面算法会导致面积/长度全部失真。新增 `ol/layer/feature/useLayerGeometryMeasure.ts`，按几何自身投影（非硬编码 3857）转 WGS-84 后复用 common 算法，`Circle` 按真实地面半径离散为 64 边形。
22. **只写快照、未写活要素（查询窗口看不到）**：识别面板/查询属性窗口的 `querySource.resolve` 读的是 `feature.getProperties()`，而量算只写了 `layer.features` 序列化快照 → 属性表有列、点击要素却看不到。现同时写两处：活要素 `feature.set()`（查询窗口）+ 重建序列化数组（属性表，`resolveLayerRevision` 依赖数组引用变化）。
23. **Cesium 未开放**：三维矢量导入为只读、`entity.properties` 无批量回写通道，接入会产出「表里改了、场景没变」的假成功，故 `calcGeometry` 显式置 `false`，接入条件见方案 3.6。

#### 四、TOC 与其他

24. **TOC 图标与菜单**：补 `calc-geometry` 的 `MENU_ICONS` 精确映射（`Calculator`），修复该项图标位留白。
25. **瓦片网格配色（用户指定）**：调试网格线与 L 形角标由青白改为警示红（`rgba(165,13,13,.4)` / `rgb(226,3,3)`），同步修正与之矛盾的样式注释。
26. **文档 SSOT**：新增 `Docs/Architecture/layer-action-dispatch.md`（图层动作分发唯一权威）与两份方案文档；`frontend-structure.md` 补 `common/district/`、`common/geometry/`、`ol/layer/feature/useLayerGeometryMeasure.ts`；`project-structure.md` 补 `26-12/` 日志目录与新方案。

**影响**：行政区划面板与五级树、OL/Cesium 边界加载与取景、TOC 全部单层动作的引擎路由、标注开关（2D / 3D / 区划统一）、图层几何量算、属性表与识别面板、瓦片网格调试层、配置登记（新增 `VITE_DISTRICT_FIVE_LEVEL_BASE_URL`）与 Worker 外部仓库。后端业务代码、数据库与部署面零改动。

**待用户操作**：在 `workers/github-stats` 执行 `wrangler deploy` 后五级数据才可用；实机验证步骤见各日志。

### V3.7.20 (2026-11-30) — 暂存区批次统一：瓦片网格可视化 + 统一查询注册契约 + Code Review 修复（L2）

> **版本归并说明**：按用户明确指令，本批暂存区所有改动（V3.7.20–V3.7.30 共 11 个内部迭代号）统一归并为唯一版本 **V3.7.20**。各过程日志保留原文件名与内容不迁移、不改写，作为追溯链。

> 本次审查：[2026-11-30-staged-code-review-v3.7.20.md](../LLM_record/26-11/2026-11-30/2026-11-30-staged-code-review-v3.7.20.md) · 方案：[2026-11-30-unified-query-source-registration-plan.md](../TODO/archive/2026-11-30-unified-query-source-registration-plan.md) · 过程日志：[瓦片网格](../LLM_record/26-11/2026-11-30/2026-11-30-tile-grid-overlay.md) · [高清层级](../LLM_record/26-11/2026-11-30/2026-11-30-tile-grid-hd-level-and-label-style.md) · [标签视觉](../LLM_record/26-11/2026-11-30/2026-11-30-tile-grid-label-visual-polish.md) · [线段精修](../LLM_record/26-11/2026-11-30/2026-11-30-tile-grid-line-style-refinement.md) · [工具行排序](../LLM_record/26-11/2026-11-30/2026-11-30-layer-toolbar-order-and-hover-labels.md) · [像元宽度探测](../LLM_record/26-11/2026-11-30/2026-11-30-tile-grid-pixel-width-detection-fix.md) · [标签与 URL](../LLM_record/26-11/2026-11-30/2026-11-30-tile-grid-label-info-url.md) · [无效载荷审计](../LLM_record/26-11/2026-11-30/2026-11-30-query-panel-invalid-payload-audit.md) · [统一注册契约](../LLM_record/26-11/2026-11-30/2026-11-30-unified-query-source-registration.md) · [兼容桥清理](../LLM_record/26-11/2026-11-30/2026-11-30-query-bridge-cleanup.md) · [注册回归修复](../LLM_record/26-11/2026-11-30/2026-11-30-query-source-registration-regression-fix.md) · [矢量注册补漏](../LLM_record/26-11/2026-11-30/2026-11-30-vector-layer-query-registration-fix.md)

#### 一、OL 瓦片网格调试覆盖层

1. 图层面板新增「瓦片网格」开关（Lucide `Grid2X2`）：按实际请求层级绘制标准 XYZ 分割线，逐瓦片标注 `z/x/y` 与 `m/px`；高清渲染开启且非整数 zoom 时按 `z+1` 计算。
2. 逻辑拆为纯计算 `tileGridMath.ts` 与 OL 控制器 `useMapTileGridOverlay.ts`，事件 rAF 节流，开关关闭/地图重置/组件卸载时统一解绑；网格层属系统调试覆盖层，不入 TOC。
3. 标签两行分离（编号白色 10px / 分辨率青色 9px），无底色描边文字 + 亮青 L 形角标，网格线裁切到当前视野；标签携带瓦片编号、实际层级、像元宽度、地面分辨率与真实请求 URL。
4. 像元宽度以实测瓦片图像宽度优先，`getTilePixelRatio × 256` 回退；补主动探测与 `add/remove`、`change:source`、`change:visible` 监听。

#### 二、统一查询注册契约与事件链

5. 新增 `common/data-protocol/querySource.ts`：注册期声明查询能力，点击期统一 `matchQuerySource → resolve → query-result` 信封；未注册对象不弹面板。用户矢量/栅格、在线服务、瓦片网格、Cesium 数据源、矢量瓦片均纳入注册，删除时同步注销。
6. 移除 `feature-selected` / `service-feature-query` 双事件与面板旧载荷分支；绘图、测量、在线服务、用户图层动作统一由 `createSystemEnvelope` 产出信封，属性表联动走 `syncQueryResultSelection(envelope)`。
7. 无效载荷统一校验：无业务属性要素补 `要素ID / 图层名称 / 经度 / 纬度`，栅格空采样不再 emit，在线服务空属性给出可读提示；面板来源标签不再残留。
8. TOC 图层点击恢复图层信息面板；用户图层 matcher 支持 source 一致性匹配，覆盖标注子图层。

#### 三、本次 Code Review 修复

9. 修复栅格点查未传地图投影导致 EPSG:4326 数据无法重投影采样；修复栅格兜底忽略可见性与叠序（隐藏图层不再抢答，取最上层）。
10. 修复重命名后来源名陈旧、瓦片像元宽度探测因 `getTile` 传入字符串投影而静默失效、瓦片地址因坐标数组多余的 dpr 元素导致子域漂移、开关早于地图初始化时网格不出现、切源后旧监听与回退宽度残留、角标误用红色。
11. 修复非法查询信封仍联动属性表、`queryEnvelope` 弱类型、Cesium 豁免记录被误注销、`clearAllGraphics` 兜底路径查询源泄漏、过期内部字段黑名单、`remoteServices.ts` import 位置破坏 JSDoc；恢复触屏档按钮 ≥40px 触达区与横向滚动兜底。
12. 修复普通矢量图层查询源漏注册：`createManagedVectorLayer`（共享资源/上传/绘制图层建档路径）与 `addManagedLayerRecord` 共用 `registerManagedVectorQuerySource`；此前该路径直接 push `userDataLayers`，导致地图点击与 TOC 查询均找不到注册源。
13. 补充审查再修 4 处：`remoteServices.ts` 的函数顺序使 `registerRemoteService` 的 JSDoc 错绑到新函数；矢量瓦片查询源无 `definitionId` 时共用 `basemap:vector-tile` id 互相覆盖、且图层替换/卷帘清理时不注销；瓦片网格标签样式缓存按瓦片编号无上限累积；查询解析异常被空 `catch` 静默吞掉。另将面板信封入口收敛为真实类型并校验来源字段。

**影响**：OL 图层面板工具行与瓦片网格覆盖层、全链路属性查询面板与 TOC 联动；底图请求策略与后端零改动。实机验证待用户执行。

### V3.7.19 (2026-11-30) — 暂存区批次统一：图层面板移动端重构 + 分享/统计口径修正（L2）

> **版本归并说明**：按用户明确指令，本批暂存区所有改动（V3.7.19–V3.7.26 共 8 个内部迭代号）统一归并为唯一版本 **V3.7.19**。各过程日志保留原文件名与内容不迁移、不改写，作为追溯链。

> 日志：[图层面板折叠按钮](../LLM_record/26-11/2026-11-29/2026-11-29-layer-switcher-collapse-button.md) · [51.la 统计口径](../LLM_record/26-11/2026-11-30/2026-11-30-51la-pageview-statistics-scope.md) · [分享链接](../LLM_record/26-11/2026-11-30/2026-11-30-share-button-copy-view-url.md) · [UI 精修](../LLM_record/26-11/2026-11-30/2026-11-30-layer-switcher-mobile-ui-polish.md) · [紧凑化](../LLM_record/26-11/2026-11-30/2026-11-30-layer-switcher-mobile-compact.md) · [默认折叠与控件对齐](../LLM_record/26-11/2026-11-30/2026-11-30-mobile-default-collapse-and-control-alignment.md) · [工具行重构](../LLM_record/26-11/2026-11-30/2026-11-30-layer-switcher-mobile-toolbar-refactor.md)。

#### 一、图层面板移动端重构

**问题**：原面板常驻右上角占据视野、无收起手段；三轮移动端精修后仍有 390px 下工具栏溢出、行高与面板高度各写各的（改任一行静默溢出）、窄屏可横向滚动把最后一枚按钮推出可点区、激活态硬编码天蓝与绿主题撞色等问题；实机截图另反馈第三行图标偏大、高亮块通高如「白砖」。

**修复**：
1. 新增 `isPanelCollapsed` 状态与 `togglePanelCollapse()`：收起时整面板缩为胶囊（图层图标 + 当前底图名 + `ChevronsLeft`），同步关闭底图下拉、图层管理器、右键菜单、URL 子菜单；移动端按 `matchMedia('(max-width: 768px), (pointer: coarse)')` 构造期默认折叠。展开态在 `controls-row` 末尾留单个 `ChevronsRight` 图标收起钮。
2. 引入设计令牌 `--ls-pad / --ls-gap / --ls-row-search / --ls-row-basemap / --ls-row-tools / --ls-panel-radius / --ls-card-radius`；面板总高由三行 + 两道间距 + 上下内距 `calc` 推导（=125px，与鹰眼图齐平），改任一行总高自动跟随。
3. 三行显式高 33 / 32 / 40；工具行 `flex + space-evenly` 均布、显式 40px 触控行、取消 `overflow-x`；`controls-row` 用 `display:contents` 让三枚嵌套按钮与 HD 同级均布。图标按图形密度校准线宽（1.8/1.7/2.2/2.0），实机反馈后收至 16px（收起 15px），高亮块改 `padding:4px + background-clip:content-box` 内缩 32px 色块并恢复基线天蓝 `#38bdf8`；圆角统一面板 12 / 卡 8 / 工具行与按钮 10 / 搜索按钮 8。
4. 底图触发器改原生 `<button>` 并补 `aria-expanded` / `aria-controls`，HD、图层、经纬线、重置、收起各钮补 `aria-label` / `aria-pressed` 与 `:focus-visible`；窄屏「经纬线」文字隐藏为纯图标。
5. **Code Review 修复**：恢复窄屏 `:has(.custom-url-wrapper)` / `:has(.cesium-overlay-toggles)` 的 `height:auto` 规则——V3.7.25 令牌化时误删，会使自定义底图或 3D 叠加开关展开时内容溢出 125px 面板。
6. OL `MapControlsBar` 与 Cesium `coordinate-display` 触屏档缩放锚点由 `right center` 改为 `right bottom`：右缘恒 10px，视觉底边钉在 `bottom:30px` 与比例尺齐平（原 `right center` 底边上移约 15px）。

#### 二、分享链接与统计口径

7. `TopBar.handleShareView()` 改为只把「当前视图链接 + `s=1`」写入剪贴板：删除 `resolvePlaceLabel()` 逆地理编码与 `syncShareFlagInCurrentUrl()`（不再改写分享者地址栏），保留私有参数剥离与底图层号归一化；剪贴板权限被拒时 `execCommand` 兜底。清理 `shareText` / `sharePlaceFallback` / `shareResolving` 三个死键。
8. `min-enhanced.js` 的 `LA.init({ hashMode: false })`：51.la 不再劫持 `history.replaceState`，地图状态写回不再被计为 PV；`querySyncScheduler.ts` 文件头补防回退注释。展示层与 Worker 未改。

#### 三、底图与依赖

9. Cesium WMS 按版本选 CRS 参数名：1.3.0 用 `crs`、1.1.1 用 `srs`，并透传 `dimensions`（键名大写）；修正在 PRESET 中 NASA 海岸线专题层被不透明影像底座遮盖的叠序（`stack` 语义为「底 → 顶」）。
10. `backend/uv.lock` 的 `httpx` 由 0.28.1 升至 0.29.0（仍满足 `pyproject.toml` 的 `httpx>=0.24.0` 约束，未改依赖声明）。

**影响**：前端 OL/Cesium 图层面板触屏表现、TopBar 分享、统计口径与 WMS 请求参数；后端业务代码、数据源注册零改动。异常态第 5 枚按钮在 320px 下约 32px，属有意识降级。

**验证**：六项门禁见日志；浏览器实测未完成（本地无游客令牌链路 / DevTools profile 占用），不声称已视觉复核，需用户设备模式与真机确认。

### V3.7.18 (2026-11-29) — 暂存区批次统一：版本过期提醒 + 底图扩充与叠序修复（L2）

> **版本归并说明**：按用户明确指令，本批暂存区所有改动（版本过期提醒、底图预设叠序与注记修复、NASA/NOAA/EUMETSAT/Thunderforest/Tracestrack 等新增图层）统一归并为唯一版本 **V3.7.18**。各过程日志保留原文件名与内容不迁移、不改写，作为追溯链。
> 日志：[版本过期提醒](../LLM_record/26-11/2026-11-29/2026-11-29-version-staleness-notice.md) · [底图预设叠序与注记修复](../LLM_record/26-11/2026-11-29/2026-11-29-basemap-preset-stack-order-fix.md) · [Stadia 矢量样式源核对](../LLM_record/26-11/2026-11-29/2026-11-29-stadia-vector-style-source-mismatch.md)。

#### 一、底图扩充、预设叠序与注记修复

**问题**：21 条 NASA/OSM 专题叠加预设的 `stack` 把专题层写在影像底座之前。stack 语义为「底 → 顶」（OL 激活列表反转、Cesium 依次 `addImageryProvider`），导致透明专题层被不透明底座遮盖；原注释误将 `order` 当作 zIndex 依据（实际仅用于目录排序与 URL `l` 编号）。另外，新增批次给矢量瓦片及自带注记的栅格底图无差别追加 `label_nasa_reference`，会叠出双套标注。

**修复**：受影响预设统一改为 `[底座, 专题/叠加, 注记]`，覆盖 NASA 地形/生态 7 条、海洋/大气 7 条、2026-11-29 新增 NOAA/EUMETSAT/OSM 路线 7 条；同步重写注释，明确 stack 底 → 顶且 `order` 不参与 zIndex。另按「底图是否自带注记」移除 9 条冗余注记：OSM France/HOT、Mella 国家、德国 basemap.de、TopPlusOpen、荷兰 PDOK、日本 GSI、Maptoolkit 夏日/徒步矢量（Maptoolkit 样式实测含 36/41 个文字图层，EOX 地形浅色实测无文字故保留注记）。纯数据改动，双引擎共用，无接口/配置/编号变化。

**验证**：`vue-tsc --noEmit` 0 错误；ESLint 通过；`check:basemap-catalog` 288 presets、`check:layer-definitions` 303 条栈引用全部解析；CheckStructureTree 772/772、CheckConfigRegistry 七项通过；栈序断言 21/21、注记策略断言本批 22 条全通过；Maptoolkit 样式 JSON 与 EOX/Mella 样本瓦片已实测核对。实页切换预设待用户复验。

#### 二、版本过期提醒

**问题**：用户长期开着旧标签页时不知道后台已部署新版本；URL 的 `?v=` 是只写展示参数、无人比对；后端版本号在容器里因缺 README 恒回退 `V0.0.0`，不具备供数能力。

**修复**：
1. **后端版本源修复**：`deploy/Dockerfile` 运行时阶段复用 web-build 已拷入的 `/src/README.md` → `/README.md`，`_read_app_version()` 得以读到真实版本（与前端 `__APP_VERSION__` 同源）。
2. **公开配置供数**：`/api/config/public` 的 `data` 增加 `version`（取 FastAPI `app.version`）；无新端点、无新配置 key，不触碰 `.env.example` / `catalog.py`。
3. **前端过期检查**：新增 `domains/common/app/useAppVersionCheck.ts`，数字分段比较 `__APP_VERSION__` 与后端下发版本（规避 `V3.7.9 > V3.7.17` 的字符串误判），远端更高时用 `useMessage().warning` 弹持久提示；同一远端版本在 sessionStorage 内只提醒一次，网络失败/版本回退一律静默。
4. **接入与文案**：`main.ts` 在 message 宿主就位后调用检查；zh-CN / en-US 的 `misc.versionCheck.staleNotice` 提供双语提示。

**验证**：`vue-tsc --noEmit` 0 错误；`vitest run tests/version-check/useAppVersionCheck.test.ts` 4/4 通过（含 9 vs 17 数字分段回归）；实机刷新验证待用户执行。

### V3.7.17 (2026-11-29) — 暂存区批次统一 Code Review 修复（L3）

> **版本归并说明**：按用户明确指令，本批暂存区 V3.7.17–V3.7.37 共 21 个内部迭代号（另含一度误写为独立版本的「分享模式游客签发死循环修复」）统一归并至 **V3.7.17**，README / CHANGELOG / 架构文档 / 结构树均只以 V3.7.17 为当前版本。下方 `#### 子项` 保留原始标题与内容作为追溯链，不再作为独立版本；过程日志保留原文件名与内容不迁移、不改写。

#### 本批 Code Review 修复

1. **URL 底图编号契约**：7 个已删除预设改为 `hidden` 占位保留原数组槽位，恢复 115 个后续预设的 1-based `l` 编号；目录树/搜索/Agent 清单过滤占位；`check-basemap-catalog.mjs` 新增跨区间编号锚点，防止后续删除再次漂移。
2. **OGC 高级参数生效**：`handleLayerChange` 此前丢弃 `ogcOptions`，导致 WMS STYLES/VERSION/CRS/GetFeatureInfo、WMTS matrixSet/style/format、XYZ yScheme 与服务类型选择全部无效；现完整透传，并支持强制服务类型与显式行序。
3. **URL 实时同步节流**：`querySyncScheduler` 以 150ms 最小间隔替代逐帧写入，规避浏览器 `history.replaceState` 频率限制导致的“实时几秒→冻结几秒→恢复”循环；终态写入推进节流窗口，抑制写入不占配额。
4. **WMS GetFeatureInfo**：保留端点鉴权参数；EPSG:3857 声明下先投影度范围；1.3.0 + EPSG:4326 按 lat,lon 轴序计算 I/J。
5. **WMTS URL 构造**：OL 侧 KVP 端点移除残留瓦片占位符并正确区分 KVP/REST；Cesium 侧带查询串端点改用 `&` 追加，避免鉴权参数被吞。
6. **OGC 图层枚举**：Capabilities 探测失败也结束 loading，选择框不再永久停留「枚举中…」。
7. **CI 门禁**：Node 20 升级为 Node 22，匹配 Vitest 5 的引擎要求。
8. **分享模式游客签发死循环**：`s=1` 仅在 `/home` 生效，移除旧 hash 回退；签发失败由 999+ 次重试收敛为单次并干净跳转 `/register`。需配置 L3 `GUEST_TOKEN_SECRET`，日志：[2026-11-29-share-mode-guest-issuance-loop-fix](../LLM_record/26-11/2026-11-29/2026-11-29-share-mode-guest-issuance-loop-fix.md)。
9. **二次 Code Review 收口（本次）**：修复 WMS 1.3.0 + EPSG:4326 的 I/J 像素换算（此前点击被钳制到地图角落）、自定义 WMS 被误判为 ArcGIS 导致 GetFeatureInfo 失效、样式图层组在栅格换源时调用 `setSource` 抛错、已停用预设的 URL 编号解析为空底图（现回退默认）、窄屏 `min-width` 挤占鹰眼图与真机触屏命中区被 36px 覆盖。新增 2 组 Vitest 回归断言，累计 5 文件 20 项通过；`vue-tsc --noEmit` 0 错误。本次日志：[2026-11-29-staged-code-review-v3.7.17](../LLM_record/26-11/2026-11-29/2026-11-29-staged-code-review-v3.7.17.md)。

#### 子项 V3.7.37 · 字体 CDN 404 修复（L1）

> 日志：[2026-11-29-stadia-vector-style-source-mismatch](../LLM_record/26-11/2026-11-29/2026-11-29-stadia-vector-style-source-mismatch.md)。

**问题**：用户 Network 面板出现三条 `@fontsource/.../700.css`、`400.css`、`400-italic.css` 请求失败。源头是 `ol-mapbox-style` 的自动字体加载把样式里的字体栈（如 `pt-sans-bold, inter`）当成单一字体名拼出无效 CDN 路径。

**修复**：在 `applyStyle()` / `apply()` 选项中传入 `webfonts: 'data:text/css,'`，用空 CSS 替代外部 @fontsource 模板，标注回退本地系统字体，不再产生无效网络请求。

**验证**：eslint / 类型检查通过；CheckStructureTree / CheckConfigRegistry / CheckVueParadigm 通过；图层定义门禁因外部并发的 preset/定义改动报五个 stack 引用未定义图层（TODO T3，非本任务改动）；Network 面板待用户复验。

#### 子项 V3.7.36 · Hillshade 独立合成（L2）

> 日志：[2026-11-29-stadia-vector-style-source-mismatch](../LLM_record/26-11/2026-11-29/2026-11-29-stadia-vector-style-source-mismatch.md)。

**问题**：用户提供 Mapbox GL 正确渲染图，OL 侧仍无地形阴影。`ol-mapbox-style.apply()` 对全部 source 一次性 `Promise.all`，任一 source finalize 失败会拖累 hillshade 层。

**修复**：新增 `splitHillshadeStyle()`，把 hillshade 层及其依赖的 `raster-dem` 源拆出，单独 `apply()` 到图层组；基础样式剔除 hillshade 后并行合成；两者都完成后按官方样式层级把 hillshade 插回原索引。仅当图层组整体为空才降级单源。

**验证**：eslint / 类型 / 门禁见日志；实页复验待用户执行。

#### 子项 V3.7.35 · 多源样式部分合成保护（L2）

> 日志：[2026-11-29-stadia-vector-style-source-mismatch](../LLM_record/26-11/2026-11-29/2026-11-29-stadia-vector-style-source-mismatch.md)。

**问题**：用户提供官方同区域对比图（hillshade 明显），当前 195 仍无山体阴影。`ol-mapbox-style.apply()` 按 source 分批 finalize，任一 source 失败即整体 reject；旧降级逻辑清空整个 Group，把已合成的 hillshade 一并抹掉。

**修复**：`createStyleGroupBasemapLayer()` 的失败处理改为：Group 已有子图层则保留部分合成结果并重断言显示属性，只有 Group 为空才降级单源矢量图层。

**验证**：`eslint` exit 0；排除外部并发改动文件后 `vue-tsc --noEmit` exit 0；CheckStructureTree 771/771、CheckConfigRegistry 七项、CheckVueParadigm 73 组件、图层定义门禁 235 条均通过。实页复验待用户执行。

#### 子项 V3.7.34 · 多源样式元数据透传修复（L2）

> 日志：[2026-11-29-stadia-vector-style-source-mismatch](../LLM_record/26-11/2026-11-29/2026-11-29-stadia-vector-style-source-mismatch.md)。

**问题**：用户实页截图显示 195 Stadia 地形仍是矢量面/水系 + 白底，没有 hillshade，V3.7.33 的多源合成未生效。

**根因**：`useBasemapLayerBootstrap.ts` 以 `serviceType === 'vector-tile'` 判断是否直接创建矢量图层，但定义层给出的 `serviceType` 是 `mvt`，实际走 `createBasemapLayerFromSource()` 分支；`styleUrl` / `styleSource` / `styleGroup` / `definitionId` 只写在未命中的分支 options 里，导致 `createVectorTileBasemapLayer()` 收不到 `styleGroup`，退回单源 `applyStyle` 路径。

**修复**：两个分支共用同一 `layerOptions`，样式元数据对 `createBasemapLayerFromSource()` 分支同样可见。

**验证**：`eslint` exit 0；排除外部并发改动文件后 `vue-tsc --noEmit` exit 0；CheckStructureTree 771/771、CheckConfigRegistry 七项、CheckVueParadigm 73 组件、图层定义门禁 235 条均通过。实页复验待用户执行。

#### 子项 V3.7.33 · Stadia 多源样式完整合成（L3）

> 方案：[basemap-multisource-style-plan](../Architecture/basemap-multisource-style-plan.md)；延续日志：[2026-11-29-stadia-vector-style-source-mismatch](../LLM_record/26-11/2026-11-29/2026-11-29-stadia-vector-style-source-mismatch.md)。

**问题**：V3.7.32 仅绑定主源，191/192 的 `global_landcover_v1`、195 的 `terrarium` hillshade 与 `stamen_null` 仍未渲染；194/195 靠 `style=` 查询参数绕过「同 URL 重复定义」门禁。

**修复**：定义层新增 `styleGroup`，OL 侧以 `ol/layer/Group + apply(group, styleUrl)` 让官方库按样式 JSON 自动合成全部子图层（含栅格 DEM hillshade 与 symbol），失败时降级回单源矢量路径；换源重建继承 styleGroup 元数据并标记旧组停用。图层定义门禁对 MVT 改为按「URL + styleUrl」判重，194/195 去掉 `style=` 参数。Watercolor 保持电子底图栅格分类（设计澄清，不回迁）。

**验证**：`eslint` 0 错误；排除工作区外部并发改动文件后 `vue-tsc --noEmit` exit 0（该文件 TS6133 已记入 TODO T2）；图层定义门禁 235 条连续；CheckStructureTree / CheckConfigRegistry / CheckVueParadigm 见日志。浏览器实页复验待用户执行。

#### 子项 V3.7.32 · Stadia 矢量样式源错配修复（L2）

> 日志：[2026-11-29-stadia-vector-style-source-mismatch](../LLM_record/26-11/2026-11-29/2026-11-29-stadia-vector-style-source-mismatch.md)。

**问题**：八条 Stadia 底图中 Alidade Bright / Outdoors / Stamen Terrain 不出图，Stamen Toner 样式错误；Watercolor 的官方样式实际是 raster 源，却被登记为 MVT。

**根因**：`applyStyle()` 未显式指定 `source` 时选取样式中第一个矢量源；多源样式选中 `global_landcover_v1`，与瓦片 `openmaptiles` 源不匹配。Stamen 系列实际使用 `stamen-omt` 源，当前 URL 仍写 `openmaptiles`。

**修复**：定义层新增 `styleSource`，贯通到 OL source 与样式适配器，并作为 `applyStyle({ source })` 的显式绑定；降级编译器按同源过滤。修正 Stamen 主源 URL；Watercolor 改回官方栅格 JPG 并迁至电子底图分类（id/order/preset 引用不变）。多源样式的附加 landcover / hillshade 暂不渲染，已记入日志遗留项。

**验证**：远端八个 style JSON 与 `stamen-omt` TileJSON 已核查；`eslint` 0 错误；`vue-tsc --noEmit` exit 0；图层定义门禁 235 条连续、CheckStructureTree 770/770、CheckConfigRegistry 七项通过、CheckVueParadigm 73 组件通过。浏览器实页复验待用户执行。

#### 子项 V3.7.31 · 底图浮层主题色面板与视觉规范对齐（L2）

> 日志：[2026-11-29-layer-switcher-glass-redesign](../LLM_record/26-11/2026-11-29/2026-11-29-layer-switcher-glass-redesign.md)。

**问题**：底图浮层配色与全站视觉语言割裂，面板/目录弹层/分组卡使用常驻 1px 描边违反视觉层次规范；触屏下自定义表单控件仅 32–34px；展开目录被右下角地图控件压盖；深色面板上标签与图标对比不足。

**修复**：`layer-switcher` 回归主题底色 `var(--brand-primary-dark)`（绿/蓝主题自动联动），深底统一浅字白图标（标签 #f0f0f0、图标钮白/半透明白底、激活态白色内环、Cesium overlay 浅色），自定义瓦片卡改 `--bg-brand-light` 浅色分组；搜索输入与按钮合并为 #DDDDDD 一体化搜索条 + 渐变 CTA；面板与目录弹层 `border` 环状阴影化、分组卡去描边；触屏档加载按钮 40px、输入壳 44px、高级参数控件 40px；移动端面板收窄避让左上鹰眼图；目录展开时面板抬到 `--z-popover` 修复层叠遮挡。二次迭代：面板定宽 320px、HD 按钮归入控制钮组、目录搜索吸顶 + 选中项品牌色左标、触屏图标钮/搜索目标统一 40px。

**验证**：`eslint` 0 错误；`vue-tsc --noEmit` exit 0；三门禁全通过；chrome-devtools 桌面 1440 / 触屏 390 两档核对计算样式与命中区（搜索 40px / 图标钮 40px / 输入壳 44px），截图确认默认、目录展开、自定义卡五态；真机复验待用户执行。

**后续迭代**：移动端面板与左上鹰眼图等高（固定 125px，展开态用 `:has()` 自动增高），搜索 32 / 触发器 36 / 图标钮 36 三行压入；搜索条与底图选择器拼成一张白色卡片（细线分隔、聚焦独立浮起），图标行改为 HD 在左、图层/经纬线在右；窄屏选择器回显「底图」前缀（桌面由独立标签承担、不重复）；HD 激活色恢复 `#38BDF8`，标签/触发器字号恢复 14px、编号恢复纯绿无底片；修复 HD 钮独立占行导致的面板溢出；`MapContainer.vue` 比例尺窄屏纵向留白重排（顶部 16 / 底部 12 / 文字 -11），文字距顶 5.8、色条距底 12.8。移动端实测面板 242.4×125 无溢出、白卡无缝拼接；360px 窄屏选择器无溢出；桌面规则未动；真机复验待用户执行。

#### 子项 V3.7.30 · 低频入口瘦身与精选条目对齐修复（L2）

> 日志：[2026-11-28-low-frequency-entry-alignment-fix](../LLM_record/26-11/2026-11-28/2026-11-28-low-frequency-entry-alignment-fix.md)。

**问题**：用户反馈高级参数入口仍太大（低频功能），且精选底图条目被「单独居中」，与其它分类左对齐不一致。

**修复**：高级入口去掉徽标，说明移入 `title`，高度 40→30px（触屏 36px），字体/箭头/圆点同步缩小。精选条目的服务类型徽标原复用 `entry-coord-tag`（带 `margin-left:auto`），导致名称被挤到中间；拆出独立 `.entry-service-tag` 后恢复左对齐，坐标徽标仍右对齐。

**验证**：`vue-tsc` 0 错误；静态核查 class 职责分离；`dist-preview3` 构建成功。精选对齐修复后未再截图（Not verified）。临时构建目录不应提交。

#### 子项 V3.7.29 · 折叠入口视觉重构（L2）

> 日志：[2026-11-28-ogc-advanced-summary-redesign](../LLM_record/26-11/2026-11-28/2026-11-28-ogc-advanced-summary-redesign.md)。

**问题**：V3.7.28 的 summary 在真实地图顶栏下呈绿底绿字，对比度与层级不足；箭头缺少独立命中区与状态容器。

**修复**：按 make-interfaces-feel-better 做 full review 后重构：中性白底卡片 + `--text-primary` 深色标题 + 中性徽标；24×24 独立箭头容器，hover/open 才少量使用品牌色；补 `:focus-visible` 2px 描边，精确限定过渡属性；内联网格样式迁入 scoped CSS。运行逻辑零变化。

**验证**：`vue-tsc` 0 错误；结构树 770/770；Vite 构建成功；浏览器实机截图核对默认态与展开态均符合预期。临时构建目录 `dist-preview2/` 不应提交。

#### 子项 V3.7.28 · 高级参数折叠入口 UI 重设计（L2）

> 日志：[2026-11-28-ogc-advanced-summary-ui](../LLM_record/26-11/2026-11-28/2026-11-28-ogc-advanced-summary-ui.md)。

**问题**：`<summary>` 入口缺少层级与可点击感，原生/旧图标状态不统一，hover/focus/open 反馈不足。

**修复**：改为「品牌圆点 + 高级参数 + 仅特殊服务徽标 + ChevronDown」三段式；补 `:focus-visible` 描边、hover 浅底、open 态边框/背景、箭头 180° 旋转与按下 `scale: 0.96`；外 12px / 内 8px 同心圆角，触屏 44px 命中区；移除内联网格样式。运行逻辑与载荷零变化。

**验证**：`vue-tsc` 0 错误；静态检查（无 `transition: all`、stroke 2、focus 环、触屏命中区）通过；浏览器逐态动画未回放（Not verified）。

#### 子项 V3.7.27 · 自定义底图表单收敛（L2）

> 日志：[2026-11-28-custom-service-ui-simplify](../LLM_record/26-11/2026-11-28/2026-11-28-custom-service-ui-simplify.md)。

**问题**：V3.7.26 暴露 9 个 OGC 高级参数，普通用户实际只需 URL 与可选样式 URL，首屏认知负担过高。

**修复**：默认只保留服务地址与样式地址输入框；高级参数收入 `<details>` 折叠区（默认关闭），文案改为「高级设置（仅特殊服务需要）」。保留全部自动探测与空值默认语义，运行逻辑零变化；局部样式沿用品牌变量与 150ms 精确属性过渡。

**验证**：`vue-tsc` 0 错误；高级字段绑定与空值语义静态复核通过；浏览器逐态动画未回放（Not verified）。

#### 子项 V3.7.26 · OGC 标准地图服务补齐（WMS / WMTS / MVT / XYZ，L3）

> 方案：[2026-11-28-ogc-map-services-complete-plan](../TODO/2026-11-28-ogc-map-services-complete-plan.md)；日志：[2026-11-28-ogc-map-services-audit](../LLM_record/26-11/2026-11-28/2026-11-28-ogc-map-services-audit.md)。

**问题**：WMTS preset 被压成 XYZ，未使用 TileMatrixSet；WMS 无 GetFeatureInfo，1.3.0 CRS 字段为死分支；MVT 未解析 TileJSON；XYZ 子域/maxZoom/TMS 处理不完整；目录与 Cesium 未按 `engines` 通用过滤。

**修复**：
1. 定义层补 OGC 元数据：WMS `crs/infoFormat/featureCount`、WMTS `capabilitiesUrl/tileMatrixSet/dimensions/yOriginTop`、MVT `tileJsonUrl/sourceLayer`，并加启动/脚本双重校验。
2. OL 真 WMTS：`createWmtsSourceFromDefinition` 生成 tileGrid 与 `ol/source/WMTS`，支持 3857/4326 与显式矩阵集；不再把 preset 压成 XYZ。
3. WMS `GetFeatureInfo`：支持 1.1.1 `X/Y` 与 1.3.0 `I/J`（EPSG:4326 轴序），从 Capabilities 解析输出格式，注册表 WMS 服务可点查。
4. 元数据贯通：目录条目与 layer config 透传 `serviceType/engines/styleUrl/tileJsonUrl`，Cesium 用通用 `engines` 过滤；Cesium 自定义 WMTS 走原生 Provider。
5. MVT TileJSON 通用解析、XYZ 子域展开与 maxZoom 贯通；Capabilities 加 TTL 与响应体上限。
6. 结构化自定义服务表单（服务类型 / STYLES / VERSION / CRS / INFO_FORMAT / TileMatrixSet / Y 方案）；新增 Vitest 单测并接入 pre-check CI。

**验证**：`vue-tsc` 0 错误；layer-definitions / basemap-catalog 门禁通过；`npm test` 3/3 通过；结构树/配置/跨域/后端路由门禁通过；平台红线 §11 未新增禁项。

#### 子项 V3.7.25 · CARTO Basemaps 全量接入（7 栅格 + 6 矢量，L2）

> 日志：[2026-11-28-carto-basemaps-full-integration](../LLM_record/26-11/2026-11-28/2026-11-28-carto-basemaps-full-integration.md)。V3.7.24 已被并发会话占用，按 §5 顺延。

**问题**：既有 5 条 CARTO 栅格定义未带 key，缺 2 种官方栅格变体，且无 CARTO 矢量瓦片；原矢量条目误用 tileJSON 地址而非 MVT 模板，OL 无法加载。

**修复**：按官方文档接入 7 种栅格 PNG + 6 种 MapLibre 矢量样式（用户确认 key 可明文写 URL）。矢量 URL 改用官方 tileJSON 解析出的版本化 MVT 模板 `v/20261118-01/.../{z}/{x}/{y}.mvt?key=…&style=…`，`styleUrl` 指向对应官方 style JSON。新增 8 个 CARTO 预设，定义数 196→203、预设数 177→182。

**验证**：7 个栅格样例均 200 image/png；6 个 style JSON 均 200；MVT 样例 200 application/x-protobuf；`vue-tsc` 0 错误；`check:layer-definitions` OK（203，order 1..203）；`check:basemap-catalog` OK（182 presets）。

#### 子项 V3.7.24 · 删除重复的 Google 标准电子(WGS) 预设（L2）

> 日志：[2026-11-28-remove-duplicate-google-standard-wgs](../LLM_record/26-11/2026-11-28/2026-11-28-remove-duplicate-google-standard-wgs.md)。V3.7.23 已被同会话前一任务占用，顺延。

**问题**：用户指出「19 谷歌电子地图」与「119 标准电子」重复。

**根因**：两者同为 Google `lyrs=m` 标准电子样式；#119 的 WGS 纠偏能力已由 #161「Google标准电子(WGS)」覆盖，且 #119 的 stack 定义无其他引用。反之 #19 被语义规则（`tileIntentPresets.ts`）、意图兜底（`chatIntentFallback.ts`）与精选清单（`category-recommended.ts`）引用，不可删除。

**修复**：删除 `vector_google_combo_standard_wgs_preset` 与 `vector_google_combo_standard_wgs` 定义（原 order 62）。门禁随即拦截：`vector_google_combo_standard_gcj` 按硬约束必须配有同 URL 的 WGS 派生版，故同组删除其预设（#118）与定义（原 order 61），避免留下孤立 GCJ 条目。其后定义 order 顺延恢复 1..196；预设护栏 179→177、Google 组合数 30→28（GCJ/WGS 各 15→14）；计数文档同步为 196 定义 / 177 预设。

**契约变更**：预设数组顺序即 URL `l` 编号，删除点后编号前移一位。

**验证**：见过程日志「测试方案」章节。

#### 子项 V3.7.23 · Stadia 户外底图分类纠正（L2）

> 日志：[2026-11-28-stadia-outdoors-category-fix](../LLM_record/26-11/2026-11-28/2026-11-28-stadia-outdoors-category-fix.md)。V3.7.22 已被同会话前一任务占用，顺延。

**问题**：底图目录把「Stadia户外」归入地形底图，用户指出应为电子地图类。

**根因**：源定义 `terrain_outdoors` 的 `catalogCategory` 显式写为 `terrain`；`taxonomy.ts` 地形正则含 `terrain`，该 id 以 `terrain_` 开头，缺省推断同样误判。

**修复**：定义从 `category-terrain.ts` 迁入 `category-electronic.ts`（order 179 不变）并改 `catalogCategory: 'electronic'`；`CATEGORY_OVERRIDES` 精确覆盖 `terrain_outdoors[_preset]`，不删除全局 terrain 规则（Mapbox 户外等仍为地形）；结构树计数同步（地形 39→38、电子 117→118）。

**验证**：见过程日志「测试方案」章节。

#### 子项 V3.7.22 · 删除重复的 Google 山体阴影预设（L2）

> 日志：[2026-11-28-remove-duplicate-google-hillshade-preset](../LLM_record/26-11/2026-11-28/2026-11-28-remove-duplicate-google-hillshade-preset.md)。V3.7.21 已被同会话前一任务占用，顺延。

**问题**：「山体」与「PB山体阴影」两条目录项的 URL 完全相同。

**根因**：两个预设 `terrain_google_preset` 与 `vector_google_combo_pb_hillshade_wgs_preset` 都指向同一个定义 `vector_google_combo_pb_hillshade_wgs`，属预设层重复登记；该定义还被另外两个组合预设引用，不能删定义。

**修复**：删除泛化的 `terrain_google_preset`，保留 id 与 stack 对应、命名更精确的「PB山体阴影」；预设护栏 180→179；README 与两篇现行态架构文档计数同步。定义仍为 198 条，order 不变。

**契约变更**：预设数组顺序即 URL `l` 编号，删除后其后预设编号前移一位。

**验证**：见过程日志「测试方案」章节。

#### 子项 V3.7.21 · 删除失效底图 USGS影像地形（L2）

> 日志：[2026-11-28-remove-usgs-imagery-topo](../LLM_record/26-11/2026-11-28/2026-11-28-remove-usgs-imagery-topo.md)。V3.7.20 已被同会话前一任务占用，顺延。

**问题**：用户反馈「USGS影像地形」底图已失效，要求删除。

**修复**：删除 `imagery_usgs_topo` 定义（原 order 154）与 `imagery_usgs_topo_preset` 预设；其后 45 条定义 order 整体 -1，恢复 1..198 连续；预设数量护栏由 181 下调为 180；README、结构树、交接文档与两篇现行态架构文档的数量同步。USGS 影像 / USGS 地形图两条保留。

**契约变更**：预设数组顺序即 URL `l` 参数编号，删除后其后的预设编号整体前移一位，历史 `?l=` 链接可能指向相邻底图。

**验证**：见过程日志「测试方案」章节。

#### 子项 V3.7.20 · Stamen 水彩底图分类纠正（L2）

> 日志：[2026-11-28-stamen-watercolor-category-fix](../LLM_record/26-11/2026-11-28/2026-11-28-stamen-watercolor-category-fix.md)。V3.7.19 已被同会话前一任务占用，顺延。

**问题**：底图目录把「Stamen水彩」及其预设归入影像底图，用户指出应为电子底图。

**根因**：源定义 `theme_stamen_watercolor` 的 `catalogCategory` 显式写为 `imagery`，registry 优先采用该字段。`taxonomy.ts` 的推断规则对 `theme_` 前缀本就会返回 `electronic`，故无需新增覆盖。

**修复**：定义从 `category-imagery.ts` 迁入 `category-electronic.ts`（order 145 不变）并改 `catalogCategory: 'electronic'`，与同系列 Stamen Toner 对齐；结构树计数同步（影像 30→29、电子 116→117）。

**验证**：见过程日志「测试方案」章节。

#### 子项 V3.7.19 · MapTiler 海洋底图分类纠正（L2）

> 日志：[2026-11-28-maptiler-ocean-category-fix](../LLM_record/26-11/2026-11-28/2026-11-28-maptiler-ocean-category-fix.md)。V3.7.18 已被并发会话占用，按 Force_command §5 顺延。

**问题**：底图目录中「MapTiler海洋」及其预设被归入影像底图；`ocean-v4` 实为电子专题样式，应归电子底图。

**根因**：源定义 `theme_maptiler_ocean` 的 `catalogCategory` 显式写为 `imagery`（registry 优先采用）；`taxonomy.ts` 影像正则含 `ocean`，先于 `theme_` 电子规则命中，双重误判。

**修复**：定义从 `category-imagery.ts` 迁入 `category-electronic.ts` 并改 `catalogCategory: 'electronic'`（order 144 不变）；新增 `CATEGORY_OVERRIDES` 精确覆盖 `theme_maptiler_ocean[_preset]`，保留 ESRI Ocean 等真影像的 ocean 规则；同步结构树分类条目计数（影像 31→30、电子 115→116）。

**验证**：见过程日志「测试方案」章节。

#### 子项 V3.7.18 · 架构文档按实际代码全量核对（L2）

> 日志：[2026-11-28-architecture-docs-audit](../LLM_record/26-11/2026-11-28/2026-11-28-architecture-docs-audit.md)。V3.7.17 已被并发会话占用，按 Force_command §5 顺延。

**问题**：24 篇现行态架构文档存在过时 SSOT（仍引用已删除的 `basemapConfig.ts` / `group-1~4.ts`）、错误数量（205 定义 / 92 预设 / 146 key）、相反流程（无 token 自动铸造游客）、过时能力（3D 不支持 GeoTIFF、Cesium 无可见性/透明度）与旧日期。

**修复**：四组只读审计后原地回写现行态文档，`decisions/` 历史记录不改写。统一加 `V3.7.17 / 2026-11-29` 核对标记；`basemap-source-system.md` 按 `common/basemap` SSOT 全量重写；鉴权游客、3D GeoTIFF/CSV/TXT/WKT、Cesium 图层能力、Agent schema/提示词、配置键数、域名表、Node 22、下载节点、README 与三份 Guide 结构文档逐项对齐代码。

**验证**：`vue-tsc` 0 错误；basemap-catalog 181 OK；layer-definitions 199 OK；结构树 769/769、配置登记、跨域依赖、平台红线 9 全绿。

#### 子项 V3.7.17 · 聊天空回复字面 HTML 标签泄漏修复（L2）

**问题**：用户实机截图显示，AI 助手空回复气泡把 `<p>（未返回有效内容）</p>` 当作字面文本展示，思考过程块正常。

**根因**：`useMarkdownRenderer.ts` 的 `sanitizeHtml()` 在 DOMPurify 未就绪 / 动态 import 失败时走 fail-closed 转义兜底，但传入的是 `marked.parse()` 已生成的 HTML（`<p>…</p>`），导致结构标签被转义为可见字符。

**修复**：`sanitizeHtml(html, plainFallback?)` 降级时改传原始纯文本重新转义；marked 回答路径与 think 路径均传入原文。不降低 XSS 防护级别，仍不放行未消毒 HTML。

**验证**：见 [过程日志](../LLM_record/26-11/2026-11-28/2026-11-28-chat-empty-reply-html-leak.md)。

### V3.7.16 (2026-11-28) — 底图定义层重构与暂存区批次统一（本批统一版本，L3）

> **历史归并说明**：上一批（V3.7.16）曾把当时的内部号 V3.7.17–V3.7.39 归并至 V3.7.16；本批依用户新指令以 **V3.7.17** 为唯一统一版本，与此历史结论不冲突。

**问题**：暂存区积累 24 次不规范迭代：底图定义散落 OL 域且 URL 与工厂双写，OL/Cesium 元数据两份副本；目录分类靠位置规则推断；纠偏/代理与原始版本大量缺失；鉴权与在线镜像存在匿名通道与幽灵会话；多次 code review 发现重复 id、坐标系误标与启动校验漏洞；版本与文档曾被拆成多个中间号（历史批次问题，本批已按用户指令统一为 V3.7.17）。

**统一修复**：

1. **定义层 SSOT**：205→199 条 `TileLayerDefinition` 迁入 `common/basemap/definitions/`（六类分片 + `index`/`validate`/`resolveTileUrl`/`types`），原始 URL + `method`/`correction`/`proxy`/`engines` 单一声明，零引擎依赖；删除 OL 侧 `basemapConfig.ts`、`basemapCore.ts` 与 `group-1~4.ts`。`catalog/` 统一分类/服务商/坐标元数据，`catalog/index.ts` 显式触发登记，避免加载顺序导致元数据退化。
2. **双引擎共用**：OL `loaders/createOlSource.ts` + `nonStandardAdapters.ts`（含 Bing quadkey），Cesium `basemapProviderFactory.ts` 共用同一定义；Bing 因缺 quadkey 适配器标 `engines:['ol']`。
3. **目录与 UI**：两级分类树、服务商分区样式、proxy/纠偏徽标、精选底图显式清单、搜索与 Wayback 编号哨兵治理、图层管理激活置顶与移动端对齐、下拉溢出与滚动条瘦身为最终形态。
4. **图源补全与纠偏**：AMAP/Google 参数实测分类纠偏；补齐原始/纠偏成对矩阵（含百度 BD09 原始版）；新增 Bing/Mapbox/MapTiler/CARTO/USGS/OpenSeaMap/OpenRailwayMap/NASA 等 19 条高频公共源；修复 VIIRS 矩阵集、Bing 道路坐标系、GeoQ/图新重复定义。
5. **鉴权与统计**：废除无 token 匿名游客通道，DB 故障严格三态返回 503；在线镜像收敛为有效 session 子集并按 token 指纹匹配；删除 `statistics.py` 不可达旧镜像块；修正撤销 token 测试目标。
6. **代理治理**：新增 `VITE_TILE_AUTO_PROXY_ENABLED`（默认 `0`），关闭直连超时隐式走 VPS；`always` 显式模式、定义级 `correction`/`proxy:'proxy'`、OSM 社区镜像保持不变。
7. **本批 Code Review 收口**：合并 6 组同 URL/同元数据重复定义并重编号 1..199；`check-layer-definitions` 新增重复 payload、枚举值、`correction→coord` 不变量与解析漏读校验；`check-basemap-migration` 移除硬编码 174；5 条天地图定义补 `needsContext:['tiandituTk']`；结构树/配置文档同步。
8. **遗留 S1–S4 清零**：22 个缺失 `VITE_*` 键补登 `backend/config/catalog.py`，规范与门禁口径一致；两篇架构文档改指 `resolveTileUrl` / `basemap-catalog-redesign.md`；游客 session 显式输出 `is_temporary=false` / `temporary_credential=""`；`check-basemap-catalog` 改为数量下界 + 首部锚点。配置注释中的红线措辞已中性化；既有 `vpn.negiao.cn` 域名值未改，需用户另行决策。

**过程日志（仅追溯，不改写）**：[定义重构](../LLM_record/26-11/2026-11-27/2026-11-27-basemap-definition-refactor.md)、[目录 UI 批次](../LLM_record/26-11/2026-11-27/2026-11-27-basemap-catalog-ui-batch-retro.md)、[staged review](../LLM_record/26-11/2026-11-28/2026-11-28-staged-review-fixes.md)、[旧分类清理](../LLM_record/26-11/2026-11-28/2026-11-28-basemap-legacy-cleanup.md)、[在线镜像](../LLM_record/26-11/2026-11-28/2026-11-28-online-mirror-session-subset.md)、[匿名通道](../LLM_record/26-11/2026-11-28/2026-11-28-no-anonymous-token.md)、[架构文档](../LLM_record/26-11/2026-11-28/2026-11-28-basemap-architecture-doc-refresh.md)、[Code Review](../LLM_record/26-11/2026-11-28/2026-11-28-code-review-bugfixes.md)、[精选清单](../LLM_record/26-11/2026-11-28/2026-11-28-recommended-basemap-explicit.md)、[面板优化](../LLM_record/26-11/2026-11-28/2026-11-28-layer-manager-polish-and-activation-pin.md)、[滚动条](../LLM_record/26-11/2026-11-28/2026-11-28-dropdown-scrollbar-slim.md)、[AMAP/Google 实测](../LLM_record/26-11/2026-11-28/2026-11-28-amap-google-tile-definition-audit.md)、[落地页卡片](../LLM_record/26-11/2026-11-28/2026-11-28-landing-feature-cards.md)、[矩阵补齐](../LLM_record/26-11/2026-11-28/2026-11-28-basemap-variant-completeness.md)、[常用底图](../LLM_record/26-11/2026-11-28/2026-11-28-common-basemap-coverage.md)、[order/图新修正](../TODO/archive/2026-11-28-tile-order-and-tuxin-correction-fix.md)、[VIIRS](../LLM_record/26-11/2026-11-28/2026-11-28-viirs-tilematrixset-fix.md)、[id/Bing 坐标](../LLM_record/26-11/2026-11-28/2026-11-28-duplicate-id-and-bing-coord-fix.md)、[GeoQ id](../LLM_record/26-11/2026-11-28/2026-11-28-geoq-duplicate-id-fix.md)、[自动代理开关](../LLM_record/26-11/2026-11-28/2026-11-28-tile-auto-proxy-switch.md)。其余 7 份过程日志按同目录文件名追溯。

**验证**：`vue-tsc --noEmit` 0 错误；`check:basemap-catalog` OK（181 presets）；`check:layer-definitions` OK（199 definitions，order 1..199，重复 payload/枚举/纠偏不变量门禁通过）；`check:basemap-migration` 显式 NOT RUN（HEAD 115 条 ≠ 当前 199 条，退出码 2，非通过）；后端 `test_guest_identity.py` + `test_realtime_stats.py` 69 passed；结构树 769/769、配置登记、跨域依赖、平台红线自查全绿。

### V3.7.15 (2026-11-27) — Agent 能力系统整合（本批统一版本）

> **版本号归并（2026-11-27）**：V3.7.16 ~ V3.7.30 十五条记录所记为**同一批未提交工作**的逐次增量开发（内部迭代号）。按用户「暂存区的代码是多次不规范的 commit 信息，需要整合为一个统一的版本：V3.7.15」的指令，十五条合并为单条 **V3.7.15**，曾用中间版本号（V3.7.16 ~ V3.7.30）自本条起废弃；功能与修复内容、发布日期、结论均不变，仅版本号表述归一。分主题的原始过程记录保留在 `Docs/LLM_record/26-11/`，不迁移、不改写。

本批整合内容包括以下主题（按开发顺序）：

1. **瓦片语义预设与工具瘦身**：新增 19 条高德/Google 切片语义规则表（`tileIntentPresets.ts`），自然语言→presetId/URL 本地解析，禁止模型自行拼接 `ltype/apistyle/scl`；System Prompt 传输改走专用 `system_prompt` 字段（上限 16,000）。20 个工具按意图分发（工具载荷闲聊降 76%）。
2. **底图快捷命令**：聊天输入栏新增图层按钮，18 条高德/Google 切片预设一键切换（本地解析 + 直接执行，零 LLM 调用）。修复「谷歌代理卫星」建议词失败。
3. **提示词自主判断与交互协议**：能力边界描述方式改为「给判断依据、放手推理」，不写死步骤；同时完整保留罗盘三段式交互协议（启用→点卦象→自动回传分析）——区分「客观机制必须写清」与「决策交给模型」。
4. **渲染修复**：表格内 `** 加粗**`、流式左边界、跨对误配三类瑕疵修复（逐行状态机两两配对）。
5. **能力架构文档**：全面调查并新增 [`agent-capability-system.md`](../Architecture/agent-capability-system.md)，反映能力定义 SSOT、20 工具全景、多轮编排、后端三通道、渲染管线。
6. **System Prompt 传输缺口修复**：默认 AI / 后端代理通道此前未把前端 `system_prompt` 写入请求体，模型实际使用后端一句英文默认提示词；补齐后 V3.7.17 起的提示词优化才真正生效。
7. **身份与安全**：游客身份 IP 改为 XFF 最右侧公网跳（修复 HF 部署下全站撞桶）；后端追加客户端不可覆盖的安全底线段。
8. **Code Review 全修**：暂存区 92 文件审查发现阻断 2 / 重要 4 / 一般 10 共 16 项，逐项修复——CSS `transition` 简写语法 89 处、README 演进表规范化、高德默认底图统一 WGS 纠偏版、罗盘 Cesium 六档半径补回、宫位知识指引常驻注入、快捷命令回执不污染 LLM 历史、请求竞态守卫、规则校验接线等。

验证：20 项回归断言全过；typecheck 0 错误；后端测试 12 passed + 3 subtests；结构树、配置登记、Vue 范式三门禁全绿；平台红线自查无命中。

### V3.7.14 (2026-11-26) — 统一 IP 地理中枢 · 会话持久化城市 · 暂存区 Code Review 修复 · 架构文档核查（L3）

> **版本归并（2026-11-26）**：按用户明确指令，将同一批暂存区工作（L3 统一中枢 · 会话持久化城市 + L2 暂存区代码审查修复）统一整合为单一版本 **V3.7.14**；过程日志保留不迁移、不改写，本条为唯一版本入口。L3 方案文档：[ip-city-persistence-plan](../TODO/2026-11-26-ip-city-persistence-plan.md)。同日架构文档全量核查更新（原拟 V3.7.15）亦按用户明确指令并入本条，不单独升号；核查与 Code Review 日志：[architecture-docs-audit](../LLM_record/26-11/2026-11-26/2026-11-26-architecture-docs-audit.md)。

**问题与修复**：含 IP 的表（sessions、expired_sessions）没有城市字段，IP 解析逻辑分散在多处各自调用；随后对暂存区做代码审查，发现 2 项 High 与多项 Medium 问题，本条一并修复。

1. **统一中枢**：新增 `services/request_geo.py`，提供 `get_request_geo(request)`（请求级缓存挂 request.state）与 `resolve_ip_geo(ip)`（无 request 版本）；私网 IP 在中枢层直接跳过，零外部请求；解析失败静默留空。
2. **业务端点惰性取用**：不挂全局中间件——`app.py` 中间件不再 `await` IP 地理服务（CORS / 健康检查 / OPTIONS 白名单跳过）；由 `ip-locate` / `track-visit` / 签发路径按需取用，进程级 TTL 缓存保证一个 IP 只解析一次。
3. **会话落库**：`sessions` / `expired_sessions` 增加 `ip_city/ip_region/ip_country`（幂等 ALTER）；账号与游客签发时复用中枢结果写入；归档搬运同步新列。
4. **多处复用**：在线表镜像优先读 sessions 城市（回退 `visit_tracking_events`，保留经纬度）；`fetch_geolocation` 改经中枢；注册页与 proxy 无 request 上下文时用中枢的 IP 版本。
5. **IP 服务说明**：四级降级——高德（需 key，中国 IP）→ ipwho.is → ip-api.com → ipapi.co，自带 TTL 缓存与私网跳过。
6. **位置统计架构文档**：新增 [user-location-statistics](../Architecture/user-location-statistics.md)，梳理 GPS/IP 采集、`p` 短码（前后端同算法）、两套访问追踪端点与七张地理字段表的完整链路。
7. **修复架构文档标注的 3 处不一致**：① `/location/ip-locate` 与 `/location/track-visit` 改走 `request_geo` 中枢（全仓 IP 解析单一入口）；② `track-visit` 改写 `visit_tracking_events`，旧只写不读的 `visit_tracking` 表停写保留；③ `gps_timestamp` 统一服务端 UTC+8，忽略前端上报值。日志：[location-inconsistencies-fix](../LLM_record/26-11/2026-11-26/2026-11-26-location-inconsistencies-fix.md)
8. **删除死表 + 修复 5 个 bug**：删除无读取方的 `visit_tracking` 表（1282 行，已备份）；修复 ① `Number(null)=0` 导致 IP 坐标变 (0,0) ② IP 坐标被误标 `loc=gps` ③ visit log 擦除 `loc=ip` ④ `prefer_free_service` 开关失效 ⑤ 用昵称查登录名导致改昵称后城市为空。日志：[location-bugs-fix](../LLM_record/26-11/2026-11-26/2026-11-26-location-bugs-fix.md)
9. **空结果显式状态**：`RequestGeo` 新增 `resolved`；私网/非法/失败为 `False` 但保留 `ip` 供审计，`ip-locate` / `fetch_geolocation` 不再误报成功。
10. **IP 同源与缓存分维**：`track-visit` 落库 IP 统一用中枢校验后的 `geo.ip`；`ip_geo` 缓存键加入 `amap/free` 维度，`prefer_amap=False` 不再拿到高德预热结果。
11. **来源标注与测试**：在线表 `coord_source` 跟随访问事件实际坐标来源，无事件时回退 IP；源码字符串断言替换为行为回归测试；debug 日志 IP 脱敏。日志：[staged-code-review-fixes](../LLM_record/26-11/2026-11-26/2026-11-26-staged-code-review-fixes.md)
12. **架构文档全量核查（以代码为准）**：`Docs/Architecture/` 25 份逐份核实、24 份修订（1 份核实准确未改）。核心双引擎视角同步改归 canonical resolution + 射线实测 + Precision 校正；坐标规范 §28–30 模块树改为 10 个 `.ts`、5 个函数改名、任务书改为实现现状；底图门面拆分 / `l` 1-based / 94 预设 / 删除 FallbackManager 降级；配置权威 `deploy/.env.example`（146 key）+ `catalog.py`（139 key）；token 4 池 + 批量拉取。日志：[architecture-docs-audit](../LLM_record/26-11/2026-11-26/2026-11-26-architecture-docs-audit.md)
13. **Cesium / 数据 / 身份文档对齐**：风场改为 vendored `WindLayer` + GFS U/V，云三档 + `sampler3D` + `ShadowResolvePass`，图层模型/能力矩阵/端口注册/清档策略按代码重写；路径规划双面板合并为单一 `RoutePlannerPanel`；身份口径更新为 sessionStorage、fail-closed `LOGIN_REQUIRED`、XFF 末跳 + 签名 guest token、4h、18 接口；3 份 `decisions/` 保留历史正文并加落地状态注记。
14. **版本 SSOT 与 Code Review**：硬编码版本基线改为链接 README，外部仓事实标 ⚠️ 未核验；复核修正 6 处事实偏差（臆造的 `CloudManager` 初始化流程、env 覆盖方向、guest token 存储媒介、云参数映射归属、球面迭代次数、容灾提示文案）。

**验证**：中枢单测 4/4、行为回归 10/10、全量 pytest 184 passed / 1 既有失败（`test_shutdown_webhook_watches_noop_when_idle`，async 插件配置问题，与本次无关）、`vue-tsc`/`eslint src/` 0 错误、门禁全绿、生产构建成功（前序会话执行）。架构文档部分：25 份 Markdown 围栏配对全通过、结构树/配置门禁双绿、平台红线扫描通过（纯文档任务无需实机验证）。日志：[ip-city-persistence](../LLM_record/26-11/2026-11-26/2026-11-26-ip-city-persistence.md)

### V3.7.13 (2026-11-25) — URL 参数治理 · 会话签发收敛 · 在线统计治理 · 身份唯一性

> **版本归并（2026-11-25）**：按用户明确指令，将暂存区全部过程日志（URL 参数清理、版本注入、定位标记、分享文本化、会话签发架构收敛、在线人数治理、身份唯一性等）统一整合为单一版本 **V3.7.13**；过程日志保留不迁移、不改写，本条为唯一版本入口。L3 方案文档：[auth-issuance-architecture-plan](../TODO/2026-11-25-auth-issuance-architecture-plan.md)。

**问题与修复**：访问首页时地址栏不携带版本信息，缓存标识与人工排查缺乏直接可见的版本线索；URL 中还常出现 `s=0&loc=0&p=0` 占位值与重复 `v` 参数。

1. **复用构建期版本注入**：新增 `@common/url-state/appVersionQuery`，从 `__APP_VERSION__`（`vite.config.ts` 由 README「当前版本」正则提取）解析纯数字版本（`V3.7.13` → `3.7.13`），以 `history.replaceState` 写入 URL search 的 `v` 参数：`webgis.negiao.cn` → `webgis.negiao.cn/?v=3.7.13#/`。日志：[url-version-query](../LLM_record/26-11/2026-11-25/2026-11-25-url-version-query.md)
2. **幂等与兼容**：版本一致时不改 URL；保留其余 search 参数与 hash 全部内容，不影响 hash 内的 s/p/loc/ut 分享与鉴权参数。
3. **不污染历史与路由**：用 `replaceState` 而非 `router.replace`，不新增历史记录条目、不触发路由守卫重建。
4. **URL 占位参数清理**：新增 `@common/url-state/urlParamSanitizer`，按参数语义剔除占位值：`s` 仅 `'1'` 保留、`loc` 仅 `'gps'`/`'ip'` 保留、`p`/`cs` 仅非空且非 `'0'` 保留；数值参数 `lng`/`lat`/`z`/`l` 的合法 `0` 保留。覆盖 `useMapState`（移除 s/loc/p 必填门槛）、首页 TOC 定位动作、`userLocationMath`、`auth.ts`、分享链接 `TopBar` 全部写入出口；读取端仍兼容旧链接占位值。日志：[url-placeholder-params](../LLM_record/26-11/2026-11-25/2026-11-25-url-placeholder-params.md)
5. **修复版本参数 v 被复制进 hash**：切换 Cesium 后 `?v=…#/home?v=…` 重复出现——`useCesiumUrlTracking` 与罗盘 `urlState` 的"search 补缺"把 `v` 并入快照后经 `router.replace` 写回 hash。新增 `SEARCH_ONLY_QUERY_KEYS`（仅根 search 参数）在两处补缺时跳过，并在入口注入时顺带清理 hash 内残留旧 `v`。日志：[url-version-duplicate-in-hash](../LLM_record/26-11/2026-11-25/2026-11-25-url-version-duplicate-in-hash.md)
6. **实现进入系统自动定位标记 loc=ip**：此前 IP 定位标记只在用户手动触发且 `extent` 存在时发生，而后端 `ip-locate` 成功返回 `latitude`/`longitude`、`extent` 为 null，导致 `loc=ip` 实际不可达。将 `useUserLocation` 中既有的 IP 请求/坐标转换/精度估算迁移为共享函数 `fetchIpLocationCandidate`（三路业务同源，全仓仅一处直接调 `apiLocationIpLocate`），入口非阻塞调用，成功即复用既有 `markLocationSuccessFlagInUrl('ip')` 标记（无 p 编码）；GPS 授权仍由既有流程覆盖为 `loc=gps`，GPS 优先逻辑不变，两者失败则不写 loc。日志：[loc-ip-auto-mark](../LLM_record/26-11/2026-11-25/2026-11-25-loc-ip-auto-mark.md)
7. **分享按钮改为复制说明文本 + URL**：移除不兼容的 `navigator.share` 分支；点击后从分享 URL 的 `lng/lat` 复用高德逆地理编码（`apiReverseGeocode`）解析具体地名，生成"我在 NEGIAO's WebGIS 中分享了一处地点：{place}…{url}"文本并复制，弹 message 提醒。地名 API 失败按"定位上下文 → 经纬度文本 → 兜底词"三级降级，不阻断分享。日志：[share-copy-text](../LLM_record/26-11/2026-11-25/2026-11-25-share-copy-text.md)
8. **修复落地页被写入 loc=ip**：入口自动定位原在 `main.ts` 顶层无条件触发，落地页（`/`）也被写入 `#/?loc=ip`。改为 `router.afterEach` 仅在进入 `/home` 时触发，`markIpLocationFromBackend` 与 `markLocationSuccessFlagInUrl` 均增加非 `/home` 短路防御。日志：[loc-mark-on-landing-page](../LLM_record/26-11/2026-11-25/2026-11-25-loc-mark-on-landing-page.md)
9. **修复在线镜像 display_name 与用户中心不一致**：注册/管理员分支原取 `sessions.username`（登录名），用户中心取 `users.display_name`（昵称）——改为联查 `users` 取昵称、空值回退 username；游客分支原取可能残留旧值的 `guest_identity_records.username`（如 `user_1133`），改为复用 `_guest_visible_username(id)` 生成 `guest_<id>`（如 `guest_1134`），与用户中心 `getUserDisplayName` 及 URL `ut=guest_<id>` 同口径。补单测断言，真实库双分支实测通过。日志：[online-mirror-display-name](../LLM_record/26-11/2026-11-25/2026-11-25-online-mirror-display-name.md)
10. **在线表私有网关 IP 展示层过滤**：HF/Docker 容器未注入公网 XFF 时，`_extract_client_ip` 回落到容器网关 IP（10.16.x.x / 172.19.0.1），在线表误显示为访客 IP。按用户选定方案，只在 `admin_online_presence` 展示写入时过滤私有/回环/保留 IP 为 `unknown`，不改鉴权/身份派生/限频核心逻辑。日志：[online-ip-private-gateway](../LLM_record/26-11/2026-11-25/2026-11-25-online-ip-private-gateway.md)
11. **修复在线人数长期虚报（Plan B）**：根因是容器网关私网 IP + 测试残留的非标准 device_id（`vt-test-device` / `guest_<hex>`）被当作真实游客计入在线，并靠 25s 心跳长期挂在线表。新增组合判据——私网网关 IP 且 device_id 非标准 `gd_` 格式时归入不可数 `e:`；标准 `gd_`（前端真实浏览器生成，含 clone 项目连线上库的用户）与公网用户一律保留。不按 IP 一刀切，不误伤任何真实用户；注册/管理员不受影响。日志：[online-count-inflation-fix](../LLM_record/26-11/2026-11-25/2026-11-25-online-count-inflation-fix.md)
12. **会话签发架构收敛（L3）**：删除 `main.ts` 顶层 `ensureGuestSession()`；游客身份匿名签发只发生在 `/home` 守卫内的分享模式与应急游客模式两条合法路径，普通游客访问 /home 仍按既有 requiresAuth 语义重定向 register。landing 根目录纯展示，零签发零验证零心跳（已核实 LandingView 不挂载账户面板）；后端鉴权/限频/配额/签发端点语义零改动。日志：[auth-issuance-architecture](../LLM_record/26-11/2026-11-25/2026-11-25-auth-issuance-architecture.md)
13. **URL ut 标签改用展示名**：`buildUserTypeTag` 的 registered 分支原取 `username`，OAuth 账号带唯一性 hash（如 `negiao_033f72`）不适合展示；改为优先经温和清洗（去控制字符/压缩空白/限长 32）的 `display_name`、空值回退 username。全仓确认 ut 无消费方（仅展示标签），不影响鉴权与统计。日志：[ut-display-name](../LLM_record/26-11/2026-11-25/2026-11-25-ut-display-name.md)
14. **Google One Tap FedCM 兼容**：核查确认 `?v=` 前缀非根因（origin 校验不涉及 path/query/hash），真正问题是 `prompt()` 回调用了 FedCM 下失效的 `isNotDisplayed/isSkippedMoment/getSkippedReason`（GSI 迁移警告源头）；移除失效 status API 调用改为空回调（用户关闭/取消属正常行为，注册页已有显式登录兜底）。`use_fedcm_for_prompt` 经官方 reference 确认已 Deprecated 被忽略，未采用。日志：[google-onetap-fedcm](../LLM_record/26-11/2026-11-25/2026-11-25-google-onetap-fedcm.md)
15. **同一身份全局唯一 token（单端登录）**：`supersede_sessions_locked` 账号分支原按 `username+IP+UA`（同设备）去重，导致同一 admin 在不同浏览器/网络各留一枚 token。改为按 `username` 全局去重（admin/registered 新签发必作废旧 token）；游客按 `guest_uid` 口径不变，三类身份统一。旧 token 归档到 `expired_sessions` 保留排查依据。日志：[single-session-per-identity](../LLM_record/26-11/2026-11-25/2026-11-25-single-session-per-identity.md)
16. **暂存区 code review 与版本合并**：解决 CHANGELOG 中未解决的 Git 合并冲突标记；将 V3.7.14 条目合并进 V3.7.13（本条为单一版本入口），README 三处版本与代码注释、日志版本统一为 3.7.13。日志：[code-review-version-merge](../LLM_record/26-11/2026-11-25/2026-11-25-code-review-version-merge.md)

**为何不用日期**：同日多次发版日期相同、缓存破坏失效，且无法与 CHANGELOG 对应；版本号随 L2/L3 每次发版 +1，天然满足缓存刷新与追溯。

**验证**：版本提取纯函数 6/6、清洗规则 8/8、v 剔除与 search 合并过滤 5/5、`vue-tsc --noEmit` 0 错误、门禁 4 项全绿、生产构建成功。

### V3.7.12 (2026-11-25) — 三类身份会话统一 · 会话归档 · 在线统计治理 · URL 身份标签细化 · 管理端控件主题化

> **版本归并（2026-11-25）**：按用户明确指令，将暂存区中多次不规范提交对应的过程日志（含原 V3.7.13 会话归档批次、URL 身份标签批次）统一整合为单一版本 **V3.7.12**；过程日志保留不迁移、不改写，本条为唯一版本入口。

> **升级影响（务必阅读）**：旧版本签发的游客 token 没有 `sessions` 行，部署后首次请求会返回 401 `SESSION_EXPIRED` 并强制回 `/register` 一次，重新进入即自动签发新身份。该行为是「4h 到期不静默续签」设计的既定结果，非故障。

**问题与修复**：

1. **SSE 幽灵连接与在线人数震荡**：在线口径收敛为“带 client_id 的显式心跳/API 活跃”：取消 `_default` liveness、SSE 写出不再刷新存活、迟到 SSE 清理按 `conn_id` 精准撤销、心跳窗口 90s→150s 容纳后台标签页节流；只读统计端点不再反向标活，前端加 generation/时序守卫、30s 对账、即时 ping 与静默重连；新增 `admin_online_presence` 镜像表与管理员在线明细接口（每 10s 动态维护，仅保留当前在线身份及 IP/设备/身份信息）。日志：[fix-sse-ghost-presence](../LLM_record/26-11/2026-11-25/2026-11-25-fix-sse-ghost-presence.md)
2. **管理员接口返回真实敏感值**：按用户明确指令，管理员 DB 行与 API key 状态/详情不再掩码，便于直接管理密钥；`reveal` 保留为兼容别名。日志：[restore-admin-plaintext-values](../LLM_record/26-11/2026-11-25/2026-11-25-restore-admin-plaintext-values.md)
3. **三类身份会话过期统一提示与跳转**：admin / registered / guest 一律签发并检测 session，过期/被删统一弹「会话过期，请重新登陆」并强制回 `/register`；过期登录 token 不再静默降级游客，前端 60s 周期体检兜底长期停留场景；并发 401 做 3s 合并。日志：[fix-session-expired-unified-redirect](../LLM_record/26-11/2026-11-25/2026-11-25-fix-session-expired-unified-redirect.md)
4. **三类身份会话统一到 sessions 表**：游客 token 签发即写入 `sessions`（role=guest），验签按 token 查表；管理员在同一张表删行即让 admin / registered / guest 会话失效并返回 401，前端同步清游客 token，避免续签绕过。日志：[fix-guest-session-admin-revoke](../LLM_record/26-11/2026-11-25/2026-11-25-fix-guest-session-admin-revoke.md)
5. **用户中心管理控件去浏览器原生化**：删除确认（数据库行、API 密钥/备份）改系统主题弹窗；数据表/分页/底图/统计天数/偏好设置等原生 `<select>` 全量替换为自绘 `ThemedSelect`，样式与主题统一。日志：[fix-admin-native-controls](../LLM_record/26-11/2026-11-25/2026-11-25-fix-admin-native-controls.md)
6. **Code Review 修复**：DB 查询异常不再被误判为 token 过期而集体踢下线；游客 session 登记写入 `guest_device_id`，管理员删除游客记录时按设备派生 presence_id 精确撤销在线；游客在线镜像在缺少 `guest_identity_records` 时回查 `sessions` 补全 IP/设备/UA。日志：[code-review-version-v3.7.12](../LLM_record/26-11/2026-11-25/2026-11-25-code-review-version-v3.7.12.md)
7. **会话只增不减**：新增 `expired_sessions` 归档表；签发新 token 时按身份取代旧 token（游客按 `guest_uid`、账号按 `username + IP + UA` 同设备），过期/注销/被撤销的会话先归档再删除；`app.py` 新增每 30 分钟一轮的清理任务（单轮上限 1000 行）。`sessions` 表因此稳定在「当前有效会话」规模，历史可按 `archive_reason` 回源。日志：[session-archive-online-roles](../LLM_record/26-11/2026-11-25/2026-11-25-session-archive-online-roles.md)
8. **游客在线靠隐式搭车**：`presence/ping` 新增已验签游客 token（`X-Guest-Token`）解析，三类身份同口径计入在线，与是否游客无关；前端 presence 请求在无 Bearer 时附带游客 token，不再依赖 `/auth/me` 轮询保活。
9. **在线角色靠字符串猜**：tracker 记录身份真实 role，`online_by_role` 按 admin / registered / guest 真实分类（废除 `pid == "u:admin"` 判断）；`online_sessions` 恢复 sessions 表原义，实时在线数另开 `online_sessions_presence`。
10. **游客 token 可穿账号级端点**：新增 `require_account`（`require_login` + 拒绝 guest，403 `ACCOUNT_REQUIRED`），覆盖 OAuth 绑定/解绑、改密、改头像、改昵称、绑邮箱、偏好、个人 Agent 配置；注销仍允许游客清理身份。
11. **确认弹窗 Promise 挂起**：管理面板与 API Key 面板在组件卸载时释放未决确认，Esc 视为取消；分页选项改 computed，切语言即时生效。
12. **两套下拉实现**：`ThemedSelect` 升级为可访问组件（combobox/listbox ARIA、↑↓/Home/End/Enter/Space/Esc、高亮滚动跟随、触屏 ≥40px），管理面板三处内联 `.custom-select` 改用该组件并删除约 80 行重复样式；移除重复的 `idx_sessions_guest_uid` 索引、修正 legacy heartbeat 过期 docstring。
13. **游客 username 统一为可读序号**：数据库 `guest_identity_records.username` / `sessions.username` 由 `guest_<hex16>` 改为 `guest_<id>`，与用户中心 `guest_no` 展示同口径；采用懒迁移逐行改写，不做全表 UPDATE；`guest_uid` 作为 token 验签 / presence / 配额稳定主键保持不变。
14. **URL 身份标签细化**：URL hash 的 `ut` 参数由三类角色名改为可区分标识——`admin`（全局唯一、不附加）、`guest_<guest_no>`（缺失回退 username 数字 id）、`registered_<username>`；新增纯函数 `buildUserTypeTag` 统一构造。日志：[url-ut-identity-labels](../LLM_record/26-11/2026-11-25/2026-11-25-url-ut-identity-labels.md)
15. **游客签发补齐 URL 同步**：`ensureGuestSession` 此前只写本地身份快照、不更新 `ut`，签发成功后补调 `syncUserRoleToUrl`，使游客访问也能按 `guest_<id>` 分组统计；分享链接排除名单保持不变（`ut` 不进入分享 URL）。

> `ut` 位于 URL hash，不上送服务器、不参与鉴权，取值变化无权限风险。

**验证**：后端 `test_session_expiry` + `test_guest_identity` + `test_realtime_stats` + 隔离 SQLite 迁移验证全通过；全量 pytest 171 passed / 1 个既有异步标记失败（与本版本无关）；vue-tsc 0、ESLint 0、结构树 751/751、Vue 范式与配置登记通过、生产构建成功；URL 标签构造纯函数 7/7 通过。

### V3.7.11 (2026-11-24) — Agent 任务闭环 · 配额提示 · 工具预算 · 罗盘半径自适应

> **版本归并（2026-11-25）**：按用户明确指令，将暂存区的 V3.7.11 ~ V3.7.18 合并为单条 **V3.7.11**；中间版本号自本条起废弃，过程日志保留不迁移、不改写。

**问题与修复**：

1. **指定地点风水分析提前停止**：新增“定位 → 启用罗盘 → 提示用户点击卦象”的完成契约；工具结果不再复用 `[工具调用已执行]` 占位文案；重复签名加入 view 维度。日志：[fix-agent-fengshui-task-completion](../LLM_record/26-11/2026-11-24/2026-11-24-fix-agent-fengshui-task-completion.md)
2. **额度耗尽提示不清晰**：明确为 WebGIS 平台 API 额度（guest 100/日、注册 1000/日，管理员可调），耗尽后停止调用工具并建议登录/注册。日志：[agent-quota-exhausted-notice](../LLM_record/26-11/2026-11-24/2026-11-24-agent-quota-exhausted-notice.md)、[clarify-webgis-quota-semantics](../LLM_record/26-11/2026-11-24/2026-11-24-clarify-webgis-quota-semantics.md)
3. **工具调用预算**：单轮最多 10 次工具，作为用户体验与防循环的产品策略；运行时上限同步为 10。日志：[raise-agent-tool-round-limit](../LLM_record/26-11/2026-11-24/2026-11-24-raise-agent-tool-round-limit.md)、[agent-tool-round-budget-prompt](../LLM_record/26-11/2026-11-24/2026-11-24-agent-tool-round-budget-prompt.md)
4. **罗盘半径自适应**：AgentMapContextV1 新增 `compassRadiusHintMeters`，按 OL zoom / Cesium cameraHeight 推荐半径；工具上限 100 km → 2,000 km，全档位上调。日志：[agent-compass-radius-by-zoom](../LLM_record/26-11/2026-11-24/2026-11-24-agent-compass-radius-by-zoom.md)、[scale-up-agent-compass-radius](../LLM_record/26-11/2026-11-24/2026-11-24-scale-up-agent-compass-radius.md)
5. **其他同批改动**：Supabase 访客同步 payload 单测、SQLite 恢复增强、会话/游客 token 4h 上限、在线 presence 去重、导出下载失败语义修正、traffic workflow 补记漏算日期。日志：[supabase-visit-payload-tests](../LLM_record/26-11/2026-11-24/2026-11-24-supabase-visit-payload-tests.md)

**验证**：vue-tsc 0、ESLint 0、后端相关单测 44/44、结构树 749/749、生产构建成功；平台红线仅命中已知 `maxRayDistance` 假阳性，生产基线通过。

### V3.7.10 (2026-11-24) — 罗盘全链路增强 · Agent 工具扩展 · 双引擎修复 · Code Review 收口

> **版本归并（2026-11-24）**：本条对应同一批未提交工作，暂存时曾被逐次记为 V3.7.10 ~ V3.7.37。
> 按用户「整合为一个统一的版本 V3.7.10」的明确指令（Force_command §0 优先级 1），28 个分段合并为单条 **V3.7.10**；
> 中间版本号自本条起废弃，功能内容与结论不变。`Docs/LLM_record/26-11/2026-11-24/` 下的过程日志保留原编号不迁移、不改写，仅供追溯。

**需求与背景**：3D 视图此前没有风水罗盘；2D 罗盘在主题形状、角度、宫位命中、URL 分享、宫位问答等方面存在多处缺陷；
Agent 缺少地名解析与罗盘控制能力；3D 坐标/AOI 导入与 solo_layer 指令存在双引擎断点。

**实现要点**：

1. **3D 罗盘与双引擎共用内核**：新增 `useCesiumCompass.ts`（贴地 polygon + ImageMaterialProperty、点选定位、宫位拾取、`loadedDataSources` 登记）与 HUD wrapper；
   抽出 `compassCanvasGeometry.ts` / `compassHitTest.ts` / `drawCompassTexture.ts`，2D Canvas、3D 贴地纹理与 SVG 共用同一套层带、边界与宫位命中规则；
   3D 距离/方位用 `EllipsoidGeodesic.surfaceDistance/startHeading`，2D 用像素距离与屏幕方位角。
2. **罗盘视觉与角度校正**：polygon 层边界、分隔线端点与宫格路径统一按真实边界半径求交；方位文字 `startAngle` 修正 337.5°；
   五主题逐层核对先天卦数、八卦、九星、二十四山、二十四天星与透地六十龙；翡翠境（jade-realm）主题重做；五份宫位解释 JSON 同步校正。
3. **罗盘交互与参数**：宫位命中不准与 3D 高亮缺失修复；半径支持 km 手动输入（滑杆保留，store 层钳制 100 m ~ 20,000 km，触屏目标 ≥40px）；
   罗盘操作在 2D 与 3D 均让路于属性点查，避免宫位面板与 InfoBox 同时弹出。
4. **罗盘 URL 短码**：`cs` 空值/脏值不再写成 `(0,0,0)` 假码，关闭后清理历史遗留 key；半径位宽 23→28 bit（上限 500 km→20,000 km，新增 `r.` V2 前缀）；
   追加 3 bit 主题编号（`t.` V3 前缀，五主题 0~4），旧链接兼容；3D 侧补 `p` 位置码恢复并修复相机同步把已删 `cs` 写回的竞态。
5. **Agent 能力扩展**：新增 `reverse_geocode` / `geocode` 双向地理编码只读工具（高德 → 天地图/Nominatim 降级，坐标统一 WGS-84）；
   新增 `enable_compass` 工具与一次性区域分析会话（5 分钟过期、双面板实例只消费一次）；
   空状态新增「分析当前范围的风水条件」建议词；调用罗盘后用户点卦象即自动回传带地名/坐标/半径的追问。
6. **对话与图层指令**：宫位面板「问 AI 解释宫位」桥接聊天侧栏与待发送队列；系统提示明确罗盘内置问答属产品咨询，消除模型拒答；
   3D `solo_layer` 补齐白名单/adapter sink/宿主注入；Markdown 表格与引用样式迁至非 scoped 块，`breaks: true` 修复分行被吞与表格溢出。
7. **2D 图层显示带**：注记瓦片带 600→150，下沉到数据几何之下；新增 `allocateBasemapZIndex()`，只对可见项带内分配，避免全量列表偏移越带；相关注释同步。
8. **双引擎数据导入**：抽出 `coordinateImportPayload.ts` 纯函数，3D 侧复用统一导入管线完成坐标落点与高德 AOI JSON 手绘面，并飞行定位；修正导入失败仍回报成功的假阳性。
9. **本次 Code Review 修复**：预置提问在配额耗尽时不再被消费，恢复后自动补发；系统提示中 solo_layer 的「仅 2D」描述与 3D 支持对齐；
   半径钳制下沉到 store；3D ArcGIS 点查加入罗盘让路守卫。

**过程日志（按主题）**：

- [add-compass-theme-to-cs-code](../LLM_record/26-11/2026-11-24/2026-11-24-add-compass-theme-to-cs-code.md)
- [agent-accept-compass-questions](../LLM_record/26-11/2026-11-24/2026-11-24-agent-accept-compass-questions.md)
- [agent-geocoding-tools](../LLM_record/26-11/2026-11-24/2026-11-24-agent-geocoding-tools.md)
- [compass-area-analysis-flow](../LLM_record/26-11/2026-11-24/2026-11-24-compass-area-analysis-flow.md)
- [compass-palace-agent-bridge](../LLM_record/26-11/2026-11-24/2026-11-24-compass-palace-agent-bridge.md)
- [compass-prompt-geo-context](../LLM_record/26-11/2026-11-24/2026-11-24-compass-prompt-geo-context.md)
- [compass-radius-km-input](../LLM_record/26-11/2026-11-24/2026-11-24-compass-radius-km-input.md)
- [compass-theme-angle-audit](../LLM_record/26-11/2026-11-24/2026-11-24-compass-theme-angle-audit.md)
- [feat-cesium-compass](../LLM_record/26-11/2026-11-24/2026-11-24-feat-cesium-compass.md)
- [fix-3d-coordinate-aoi-import](../LLM_record/26-11/2026-11-24/2026-11-24-fix-3d-coordinate-aoi-import.md)
- [fix-agent-solo-layer-3d](../LLM_record/26-11/2026-11-24/2026-11-24-fix-agent-solo-layer-3d.md)
- [fix-cesium-url-position-code](../LLM_record/26-11/2026-11-24/2026-11-24-fix-cesium-url-position-code.md)
- [fix-cesium-url-stale-query](../LLM_record/26-11/2026-11-24/2026-11-24-fix-cesium-url-stale-query.md)
- [fix-chat-markdown-rendering](../LLM_record/26-11/2026-11-24/2026-11-24-fix-chat-markdown-rendering.md)
- [fix-chat-table-overflow](../LLM_record/26-11/2026-11-24/2026-11-24-fix-chat-table-overflow.md)
- [fix-compass-both-modes](../LLM_record/26-11/2026-11-24/2026-11-24-fix-compass-both-modes.md)
- [fix-compass-cs-url-residue](../LLM_record/26-11/2026-11-24/2026-11-24-fix-compass-cs-url-residue.md)
- [fix-compass-direction-startangle](../LLM_record/26-11/2026-11-24/2026-11-24-fix-compass-direction-startangle.md)
- [fix-compass-explanations](../LLM_record/26-11/2026-11-24/2026-11-24-fix-compass-explanations.md)
- [fix-compass-identify-popup](../LLM_record/26-11/2026-11-24/2026-11-24-fix-compass-identify-popup.md)
- [fix-compass-palace-hit-highlight](../LLM_record/26-11/2026-11-24/2026-11-24-fix-compass-palace-hit-highlight.md)
- [fix-compass-polygon-canvas-style](../LLM_record/26-11/2026-11-24/2026-11-24-fix-compass-polygon-canvas-style.md)
- [fix-compass-polygon-divider-alignment](../LLM_record/26-11/2026-11-24/2026-11-24-fix-compass-polygon-divider-alignment.md)
- [fix-compass-polygon-divider-radius](../LLM_record/26-11/2026-11-24/2026-11-24-fix-compass-polygon-divider-radius.md)
- [fix-compass-theme-layer-angles](../LLM_record/26-11/2026-11-24/2026-11-24-fix-compass-theme-layer-angles.md)
- [fix-compass-url-radius-range](../LLM_record/26-11/2026-11-24/2026-11-24-fix-compass-url-radius-range.md)
- [ol-label-band-below-data](../LLM_record/26-11/2026-11-24/2026-11-24-ol-label-band-below-data.md)
- [redesign-jade-realm-theme](../LLM_record/26-11/2026-11-24/2026-11-24-redesign-jade-realm-theme.md)
- [v3710-staged-code-review-consolidation](../LLM_record/26-11/2026-11-24/2026-11-24-v3710-staged-code-review-consolidation.md)
- [v3710-staged-code-review-consolidation](../LLM_record/26-11/2026-11-24/2026-11-24-v3710-staged-code-review-consolidation.md)

**验证**：各主题日志记录了类型检查、ESLint、构建、门禁与实机步骤；本次收口的门禁与类型检查结果见新增 Code Review 日志。

### V3.7.9 (2026-11-23) — Agent 工具能力扩展（7 → 17）+ 多轮编排 + 全链路修复

> 方案 [2026-11-23-agent-tool-expansion-plan](../TODO/2026-11-23-agent-tool-expansion-plan.md)（L3，含架构 Mermaid）
> 过程日志 7 篇：[layer-tools](../LLM_record/26-11/2026-11-23/2026-11-23-feat-agent-layer-tools.md) ·
> [ol-measure](../LLM_record/26-11/2026-11-23/2026-11-23-fix-ol-measure-result-not-persisted.md) ·
> [default-channel-prompt](../LLM_record/26-11/2026-11-23/2026-11-23-fix-default-channel-drops-system-prompt.md) ·
> [export-to-file](../LLM_record/26-11/2026-11-23/2026-11-23-fix-export-returns-text-not-file.md) ·
> [remove-layer](../LLM_record/26-11/2026-11-23/2026-11-23-feat-remove-layer-and-fix-followup-prompt.md) ·
> [multi-round](../LLM_record/26-11/2026-11-23/2026-11-23-feat-multi-round-tool-orchestration.md) ·
> [code-review](../LLM_record/26-11/2026-11-23/2026-11-23-review-agent-tool-chain.md)

**背景**：Agent 只有 7 个视图类工具，图层管理、测量结果等已实现能力未暴露；更关键的是图层 5 个操作函数
返回 `void` 且静默失败，Agent 判断不了成败，会把失败当成功回传（「已调成 30%」而地图没变）。

**A. 底座：图层操作契约化**
1. 新增跨引擎 `LayerActionResult{success, code, message, layerId}` 与 `layerActionOk/Failed`（`map-adapter/types.ts`），
   放 common 层避免 OL/Cesium 反向依赖 Agent 域。
2. `useUserLayerActions` 的 `setUserLayerVisibility` / `setUserLayerOpacity` / `soloUserLayer` / `removeUserLayer`
   改为返回结构化结果；`zoomToUserLayer` 改 `async` 并 `await getView()`，无可用范围返回 `EXTENT_UNAVAILABLE`。
3. `cesiumLayers` 的 `setVisible` / `setOpacity` / `flyTo` / `remove` 同样返回结构化结果，
   区分 `LAYER_NOT_FOUND` / `OPACITY_UNSUPPORTED` / `ADAPTER_NOT_READY`；3D 删除附 `sceneApplied`（场景未挂载时只删记录）。

**B. 新增 10 个工具（7 → 17）**
1. 只读 4：`get_map_state` / `list_layers` / `get_layer_info` / `get_measure_result`。经 `agentMapRuntimeBridge`
   聚合（2D 按 `managedLayerId` 过滤 OL 图层、3D 读 `cesiumLayers.records`），**不走命令总线、零画布副作用**。
2. 变更 4：`set_layer_visibility` / `set_layer_opacity` / `zoom_to_layer`（双引擎）、`solo_layer`（仅 2D）。
3. 导出 1：`export_layer_geojson` —— `mode=download`（默认）导出**全部**要素并触发浏览器下载、结果只回文件名与要素数；
   `inline` 返回截断文本（≤500 要素 + 60k 字符，进 LLM 再截 6k）；下载被拦降级 `OK_INLINE_FALLBACK`。
4. 删除 1：`remove_layer`（双引擎），删除**前**记录 `name`/`featureCount` 并回带；
   提示词强制「先 list_layers 确认、多候选先问清、删完说出名称与要素数」，不设 `confirm` 参数（模型会直接传 true）。
5. `COMMAND_SPECS` 6 → 12 条，`supportedViews` 显式声明：3D 调 `solo_layer`/`export_layer_geojson`
   返回 `COMMAND_UNSUPPORTED_FOR_VIEW` 而非静默降级。
6. `mapCommand/shared.ts` 新增 `normalizeLayerIdArg` / `toMapCommandResult`（**fail-closed**：sink 无结构化返回判失败）/
   `truncateGeoJsonFeatures` / `countGeoJsonFeatures` / `downloadTextFile`。

**C. 多轮工具编排**
1. 由「一轮工具 + 一轮总结」改为 `while` 循环（`MAX_TOOL_ROUNDS=4`）：每轮带完整 systemPrompt + tools，
   `nextCalls` 非空则执行工具并继续，为空则落地总结。
2. 原实现第二轮只做 `stripToolCallBlocks` + 落地文本，**从不检查再次出现的 `tool_calls`**，
   模型请求的第二步被清掉 —— `list_layers → remove_layer` 这类参数依赖的串行任务永远停在第一步。
3. 三道护栏：轮次上限（超限提示「任务可能尚未完成」）、`stableToolSignature` 重复调用检测（键序递归排序，
   原 `JSON.stringify` 对参数键顺序敏感会绕过）、单轮 LLM 异常/配额降级。

**D. 默认通道提示词链路**
1. `AgentChatRequest` 缺 `system_prompt` 字段，前端 `buildSystemPromptWithTools()` 构建的工具清单、
   选型规则与「先取 id」约束被 Pydantic **静默丢弃**（直接继承 `BaseModel`，无 `extra="forbid"`）。
2. `/chat/default-proxy` 与其 stream 端点又硬编码 `DEFAULT_AGENT_SYSTEM_PROMPT`（仅一句通用角色），
   与 `proxy/stream` 行为不一致。现补字段并改为「前端提示词优先、缺失回退默认」。
3. 第二轮 `systemPrompt: ''` 一并修复（原会导致只回「操作完成」或空回复 → 前端回退显示工具摘要）。

**E. 其他修复**
1. 2D 测量结果原本只写 tooltip DOM、`drawend` 后几何被丢弃 → 新增 `useOlMeasureStore`，
   `drawend` 落库（数值与 tooltip **同源**，不做 EPSG:4326 换算以免模型与屏幕数字不一致），
   `clearAllGraphics` 同步 `reset()`；`getMeasureResult` 支持双引擎并「当前引擎 → 另一引擎」兜底，返回 `view` 标明来源。
2. `detectGISIntent` 的搜索正则会抢走图层意图（「看看有哪些图层」→ 兜底成 `search_and_zoom("有哪些图层")`），
   现对含「图层/layer」的消息跳过正则兜底，交给 LLM 的 Function Calling。
3. `formatToolResultForLLM` 的 `extraKeys` 补齐 `layers` / `layer` / `hiddenLayers` / `downloaded` / `filename` /
   `name` / `deleted` / `sceneApplied` 等 14 个字段，并对 `geojson` 做 6000 字符二级截断。

**红线（明确不暴露）**：删除之外的破坏性批量操作、任意 URL 加载（无域名白名单 = SSRF 出口、
与 `proxy-ssrf-hardening-plan.md` 冲突）、直接文件写入、地图截图（跨域瓦片污染 canvas）、
路径规划（消耗天地图 token 配额，且 `api/backend/routing.ts` 为零调用死代码）。

**验证**：`vue-tsc --noEmit` 0 报错；`eslint`（变更文件）0 warning；`vite build` 成功（4765 modules）；
结构树 740/740 零漂移；配置登记门禁全绿；把**真实** `MapCommandBus` 编译为 CJS 注入 mock adapter，
跑 29 项路由断言（双引擎路由 / 引擎能力拦截 / 参数透传 / 异常归一 / 未知命令 / 白名单条数）**全通过**。
**未实机验证**：图层操作的地图真实效果、导出文件落盘、多轮编排是否出现两张工具卡片 —— 需浏览器确认。

### V3.7.8 (2026-11-22) — AI 对话三通道全量流式 · 思考过程展示 · 数据库撕裂防线四层 · 展示与配置修缮

> **版本号归并（2026-11-22）**：本条整合同一批未提交工作的全部增量——曾用号 V3.7.8（展示修复两例）～ V3.7.15（思考过程展示）
> 共八个子批次，按用户「整合为一个统一的版本：V3.7.8」的指令归并为单条 **V3.7.8**；曾用中间号自本条起废弃，
> 代码注释版本字样已统一改写。分主题过程记录保留在 `Docs/LLM_record/26-11/2026-11-22/` 十一份日志，不迁移、不改写。
> （批次 E/F 的文档曾并入 V3.7.7 (2026-11-22) 条目，随本次整合移入本条，该条目恢复其已提交形态。）

> **一句话**：① AI 对话三通道（默认 AI / 个人 Key / 后端代理）全量 SSE 流式 + 思考过程实时展示（DeepSeek 式）；
> ② HF /data 网络盘撕裂读防线四层（执行期重试 → 进程内串行化 → 耗尽触发恢复 → 持久损坏保全不变）；
> ③ 思考型模型零正文与 temperature 兼容修复；④ 状态栏折叠控件、展示修缮、灵动岛黑点修复、max_tokens 上调。

**A. AI 对话三通道全量流式 + IP 定位缓存（体验）** —— 日志 [agent-streaming](../LLM_record/26-11/2026-11-21/2026-11-22-agent-streaming.md)、[agent-streaming-all-channels](../LLM_record/26-11/2026-11-21/2026-11-22-agent-streaming-all-channels.md)：
1. 新增三个 SSE 流式端点（`/chat/default-proxy/stream`、`/chat/proxy/stream`、`/chat/completions/stream`）——key×端点候选轮换（首个 delta 前静默切换）、final 事件携带与非流式结构一致的 rawData（前端工具链路无感）、非流式端点全部保留（兼容层）。
2. **perf**：IP 定位 TTL 缓存（成功 600s / 失败 60s）——消除每条消息最多 8s 的定位等待。
3. 前端 `agentChatStream` fetch SSE 消费器 + `llmCall` onDelta/signal 接线 + 渐进渲染 + 停止生成 AbortController 真中断；游客签名身份随流式请求携带（X-Guest-Token 修正）。

**B. 思考过程流式展示（体验，参考 DeepSeek/ChatGPT）** —— 日志 [feat-reasoning-streaming-display](../LLM_record/26-11/2026-11-22/2026-11-22-feat-reasoning-streaming-display.md)：
1. `_stream_extract_reasoning`（兼容 reasoning_content/reasoning 双字段名）；思考增量以新 SSE 事件 `{"type":"reasoning"}` 透传；final 事件携带权威完整 `reasoning` 文本；`emitted_any` 门控——思考或正文一旦流出即锁定候选，杜绝轮换/重试导致的思考重复。
2. 前端 think-panel 复用渲染：思考中自动展开实时增长（呼吸动画）→ 正文到达自动折叠 → 点开回看；三通道 onReasoning 接线。
3. **max_tokens 默认 32768→65536、上限→131072**（思考+正文共享预算）；**预算链共修复 8 处限制**：schemas.py 4 处校验上限（422 实报）、db.py 写入/读取侧 3 处 `_safe_parse_int(..., 32768)`（保存 65536 被静默压回 32768 的真凶——成功 toast + 数值回跳）、运行时 clamp、config catalog 登记默认、AdminControlPanel/ChatConfigPanel 输入框全链路对齐。

**C. 展示修复两例** —— 日志 [fix-tool-result-raw-display](../LLM_record/26-11/2026-11-22/2026-11-22-fix-tool-result-raw-display.md)、[fix-toolcall-block-streaming-remnant](../LLM_record/26-11/2026-11-22/2026-11-22-fix-toolcall-block-streaming-remnant.md)：
1. JSON 载荷直出：空回复/失败回退误用 LLM 专用摘要（`{"code":"OK",...}` 直出）→ 新增 `formatToolResultForUser` 用户版摘要 + 复用流式占位气泡。
2. ```tool_call 块残留：纯块回复清洗为空跳过覆盖 → 落定无条件覆盖清洗结果；第二轮展示前同样清洗。

**D. 数据库撕裂防线四层（可靠性，HF /data 网络盘）** —— 日志 [fix-transient-corruption-execute-retry](../LLM_record/26-11/2026-11-22/2026-11-22-fix-transient-corruption-execute-retry.md)、[fix-db-access-serialization](../LLM_record/26-11/2026-11-22/2026-11-22-fix-db-access-serialization.md)、[fix-exhaustion-triggers-recovery](../LLM_record/26-11/2026-11-22/2026-11-22-fix-exhaustion-triggers-recovery.md)：
1. 第一层（执行期重试）：`_SelfHealingConnection` 只读语句遇损坏类错误退避重试（3 次/0.15s 递增）+ 重试 WARNING 可观测——全部 `get_auth_db_connection()` 调用方零改动受益。
2. 第二层（进程内串行化）：连接 with 块全程持 `_db_access_lock`（提交在锁内），读与写提交物理互斥；`location.py` 唯一非 with 写路径同步改标准块。
3. 第三层（耗尽触发恢复）：损坏重试耗尽复位 `_auth_storage_ready` → 下一次借出以新鲜句柄 quick_check——真损坏重建、瞬态换新句柄立即恢复（页级损坏时 SELECT 1 探测仍通过、恢复分支原本永不触发的缺口补齐）。
4. 第四层（既有持久损坏 archive+rebuild 保全）不变；生产验证：0×500 窗口、撕裂爆发被吸收、三次重建数据零丢失。

**E. 流式候选轮换 P1 修复 + 零输出诊断 + 传输重试（可靠性）** —— 日志 [fix-stream-rotation-and-transport-retry](../LLM_record/26-11/2026-11-22/2026-11-22-fix-stream-rotation-and-transport-retry.md)：
1. `stream_locked` 根治多候选重复请求/重复计费/内容成倍重复（P1，3 个 mock httpx 回归测试）。
2. 候选零输出诊断（行数/解析数/finish/reasoning/max_tokens/首行预览）——「empty content」四种子因可在日志定位。
3. 全部候选传输层异常失败 → 整轮重试一次（HTTP/空流不重试）；撤销冗余 secret `SMTP_Reply`。

**F. 思考型模型零正文根治 + temperature 兼容（可用性）** —— 日志 [fix-reasoning-model-empty-content](../LLM_record/26-11/2026-11-22/2026-11-22-fix-reasoning-model-empty-content.md)：
1. 零正文 + finish=length + reasoning>0 → error 消息精确化（模型名/max_tokens 值/思考块数/调大建议），替代含糊的「empty content」。
2. `_sanitize_temperature` clamp [0, 1.99]——阿里云上开区间拒绝 2.0（生产 400×3 实证），NVIDIA 下行为差异可忽略。

**G. 状态栏简洁/详情折叠控件（体验）** —— 日志 [fix-chat-status-compact-toggle](../LLM_record/26-11/2026-11-22/2026-11-22-fix-chat-status-compact-toggle.md)：
1. 默认简洁模式仅「就绪+模式」徽章一行；详情展开/收起偏好持久化（localStorage）；额度耗尽警告不受折叠影响。
2. 触屏档 40×40px 目标（pointer: coarse）+ aria 全套；配置面板补 Extra Body（高级，JSON）字段——自备端点的思考开关等上游参数注入通道（保存时校验）。

**H. 灵动岛空态黑点修复（UI）** —— 日志 [fix-toast-empty-island-pixel](../LLM_record/26-11/2026-11-22/2026-11-22-fix-toast-empty-island-pixel.md)：Toast 全部离场后岛体背景/边框/阴影收敛为 0，消除顶部中央 1px 黑点残留（并行会话修复，并入本版本）。

**I. 思考块长文本自动跟随滚动（体验）** —— 日志 [fix-think-content-autoscroll](../LLM_record/26-11/2026-11-22/2026-11-22-fix-think-content-autoscroll.md)：
1. 症状：思考型模型推理中，思考块内文本持续增长但内层可滚动区始终停在顶部，最新思考溢出 360px 可视区不可见。
2. 根因：`.think-content` 自身即滚动容器（`max-height: 360px; overflow-y: auto`），而 `ChatMessageList.scrollToBottom()` 只写外层 `.chat-body` 的 `scrollTop`；内层高度固定使外层高度不变（外层早已贴底），内层 `scrollTop` 全程为 0——滚动目标选错了一层。
3. 修复：`.think-content` 以函数式 ref 登记进 `Instance.thinkBodies`；`scrollToBottom` 改两阶段——**同步阶段**（DOM 未更新）采样各容器「是否已贴底」→ `nextTick` 后按采样结果写 `scrollTop`，判据基于增量前旧高度，「一次灌入 400px」不会被误判为用户上翻。
4. 智能跟随：距底 > `THINK_FOLLOW_PX`(24px) 判定用户主动回看即不跟随，滚回底部后下次增量自动恢复；首次出现的容器无条件贴底（`thinkPrimed`）。「回到底部」悬浮钮改走新增 `scrollToLatest()`，外层与内层一并强制到底。

**J. Markdown 渲染 XSS 缺口收敛（安全）** —— 日志 [fix-markdown-xss-sanitize-gap](../LLM_record/26-11/2026-11-22/2026-11-22-fix-markdown-xss-sanitize-gap.md)：
1. 缺口一：`renderAnswerHtml` 的 `looksLikeHtml()` 分支原为「原始 HTML 直接透传」，完全绕过 DOMPurify——LLM 输出（可被 prompt 注入操纵）或工具结果回显中的 `<img onerror>` / `<svg onload>` 可直通 `v-html`。
2. 缺口二：三处 `else { html = parsed }` 在 DOMPurify 尚未加载完成的首屏窗口期放行未消毒 HTML；`renderThinkHtml` 同样存在。
3. 修复：新增统一出口 `sanitizeHtml()`（**fail-closed**）——净化库就绪则按 `PURIFY_CONFIG` 白名单消毒，未就绪或抛错则降级为纯文本转义，绝不放行原始 HTML；`looksLikeHtml` 分支与 `renderThinkHtml` 全部改为走该出口。
4. 复核结论：另两处 `v-html` 数据源本就安全——灵动岛 Toast 逐字符 `escapeHtml`、后台表格单元格 `highlightText` 全片段 `escapeHtmlText`；`vue/no-v-html` 静态告警在已净化位置以块级注释精确豁免并注明依据。

**验证汇总**：后端全量 pytest 129 passed（流式域 22 + db 域 13 + 回归套件；1 个 pytest-asyncio 既有环境项）；vue-tsc/eslint 0 问题；结构树/配置登记门禁通过；红线扫描仅已知假阳性。安全面：Markdown 渲染三入口（answer / think / 原始 HTML）统一过 DOMPurify，`<img onerror>` 等载荷经白名单过滤。实机验证：思考模型对话全链路（思考实时可见→正文折叠→工具调用→二轮总结）、思考块长文本滚动跟随、多 key 无重复、撕裂窗口收敛 1×500、管理面保存 65536。

### V3.7.7 (2026-11-22) — SQLite 连接复用 · 登录会话统一出口 · 异步组件批量加固 · P0 连接关闭自愈 · AI 对话三通道全量流式

> **版本号归并（2026-11-22）**：三批性能稳定治理与 P0 热修（曾用号 V3.7.7 / V3.7.8 / V3.7.9）为**同一批未提交工作**的增量序列，
> 按用户「这个版本才是 3.7.7」的指令归并为单条 **V3.7.7**；曾用中间号自本条起废弃，本批代码注释与文档版本字样已统一改写
> （历史提交中的旧 V3.7.7 字样属 V3.7.1 归并语义，不涉本条）。分主题过程记录保留在 `Docs/LLM_record/26-11/2026-11-21/` 与
> `2026-11-22-hotfix-closed-conn.md` 四份日志，不迁移、不改写。

> **一句话**：① SQLite 线程本地连接复用 + 代际失效计数器 + 四处热路径 DDL 守卫（高频端点每请求省 4–36 次 PRAGMA 磁盘往返）；
> ② `sessionCommit.ts` 登录会话唯一出口（5 处散点 + mergeUserPatch 收拢，authStore 回填全链路生效；登出清残留）；
> ③ 14 处裸 `defineAsyncComponent` 加固为 `defineResilientAsync`（分片失败占位 + 可点重试，消灭「面板永久空白」）；
> ④ P0：`historical_imagery` 4 处 `closing()` 关闭共享连接致全站登录 500，根修 + 快路径 closed/not-a-database 自愈重建（防御纵深）。

**A. SQLite 线程本地连接复用（性能）**：
1. `db.py`：线程本地缓存 + `SELECT 1` 存活探测 + 代际计数器（恢复/重建推进，所有线程丢弃旧库文件连接）；`auth_db_generation()` 导出。
2. 四处热路径 DDL（api_keys ×9 / agent_chat ×8 / api_log ×3 / location）接入代际守卫，修复 location「库重建后误跳 DDL」隐患。
3. `location.py` finally `close` → 显式 `rollback`（共享连接不再由调用方关闭）。实施前审计：98 个开启函数、全部 with 块**零嵌套**、`.close()` 仅 3 处（已处理）。
4. **验证**：新增 5 单测（复用/代际丢弃/线程隔离/损坏转恢复/非损坏抛出）+ 相关域 86/86 全绿。

**B. 登录会话统一出口（收口）**：
1. 新增 `sessionCommit.ts`：`commitLoginSession(token, user)`（sessionStorage + URL 角色 + authStore 回填）与 `resetAuthSessionState()`（登出清残留）。
2. 5 处登录出口（RegisterView×2 / OAuth / OneTap / 绑定邮箱）+ `mergeUserPatch` 全部收拢；`forceBackToLogin` 清 authStore 残留身份。
3. **验证**：vue-tsc/eslint 0 问题；登录面文件 `setAuthSession` 直调归零。实机三步（三登录路径即时身份正确 / 换号无残留 / 绑定续接）待用户执行。

**C. 异步组件批量加固（可用性）**：
1. 14 处裸 `defineAsyncComponent` → `defineResilientAsync`（占位 + 可点重试 + 超时反馈），覆盖 LogMonitor/属性表/水面特效/绘制测量四面板/侧栏六面板/MapDownloader；1 处有意保留（HomeView SidePanel 对象形态自带 onError 自愈）。
2. **验证**：vue-tsc/eslint 0 问题；实机两步（断网面板占位可重试 / 3D 水面特效正常）待用户执行。

**D. P0 紧急修复：closing 关闭共享连接 → 全站登录 500（部署事故，含 V3.7.9 分类扩展增补）** —— 日志 [2026-11-22-hotfix-closed-conn](../LLM_record/26-11/2026-11-21/2026-11-22-hotfix-closed-conn.md)：
1. **事故**：批次 A 部署后，`services/historical_imagery.py` 4 处 `contextlib.closing(get_auth_db_connection())` 退出时关闭共享线程本地连接，`ProgrammingError("Cannot operate on a closed database")` 不走自愈分支直接 500，登录/`/auth/me`/访问追踪大面积不可用；`closing()` 无 `.close()` 字面量**绕过了批次 A 的 close 审计**（审计失误已如实复盘）。
2. **fix（P0）**：4 处改 `with get_auth_db_connection() as conn:`（sqlite3 连接的 with = 事务语义，不关闭共享连接）；移除 `closing` 导入。
3. **fix（防御纵深）**：db.py 快路径 `ProgrammingError` + "closed" 分支 → 丢弃旧连接自愈重建，未来任何外部关闭点从 500 降级为一次重建；连接契约「调用方禁止关闭」写入 db.py 注释（dev-conventions 增补为待办）。
4. **增补（V3.7.9 语义，同事故序列）**：部署恢复后 1 秒瞬态 500——`file is not a database` 不含 malformed/corrupt 字样被分类器放过；已将「not a database」纳入损坏类消息全集转恢复分支。启动时库损坏（事故遗留损伤）被恢复机制完整重建 **16816 行数据零丢失**。
5. **验证**：新增 2 回归单测（外部 close 自愈 / not-a-database 转恢复）+ 相关域 95/96（唯一失败为本机缺 pytest-asyncio 既有环境项）；全仓 `closing(` 清零；HF 日志实证事故与恢复全程。
6. **P0 追加（实机反馈）**：流式 final 事件 rawData 曾误用原始上游 choices 形状且携带空 `tool_calls: []`，前端工具调用双模式解析被空数组短路、文本协议降级永不触发（工具调用以气泡展示而永不执行）；已改用与非流式同一提取器 `_extract_reply_and_tools` 归一化，`tool_calls` 仅在有值时存在 + 回归单测，实机回归通过。

### V3.7.7 (2026-11-21) — SQLite 连接复用 · 登录会话统一出口 · 异步组件批量加固

> **一句话**：性能与稳定治理 + AI 对话三通道全量流式体验——① SQLite 线程本地连接复用 + 代际失效计数器 + 四处热路径 DDL 守卫（高频端点每请求省 4–36 次 PRAGMA 磁盘往返）；② 新增 `sessionCommit.ts` 登录会话唯一出口（5 处散点 + mergeUserPatch 收拢，authStore 回填全链路生效；登出走 resetAuthSessionState 清残留）；③ 14 处裸 `defineAsyncComponent` 批量加固为 `defineResilientAsync`（分片失败占位 + 可点重试，消灭「面板永久空白」）。日志：[SQLite 连接复用](../LLM_record/26-11/2026-11-21/2026-11-21-sqlite-conn-reuse.md)、[登录收拢](../LLM_record/26-11/2026-11-21/2026-11-21-login-session-commit.md)、[异步组件加固](../LLM_record/26-11/2026-11-21/2026-11-21-resilient-async-batch.md)。

**A. SQLite 线程本地连接复用（性能）**：
1. `db.py`：线程本地缓存 + `SELECT 1` 存活探测 + 代际计数器（恢复/重建推进，所有线程丢弃旧库文件连接）；`auth_db_generation()` 导出。
2. 四处热路径 DDL（api_keys ×9 / agent_chat ×8 / api_log ×3 / location）接入代际守卫，修复 location「库重建后误跳 DDL」隐患。
3. `location.py` finally `close` → 显式 `rollback`（共享连接不再由调用方关闭）。实施前审计：98 个开启函数、全部 with 块**零嵌套**、`.close()` 仅 3 处（已处理）。
4. **验证**：新增 5 单测（复用/代际丢弃/线程隔离/损坏转恢复/非损坏抛出）+ 相关域 86/86 全绿。

**B. 登录会话统一出口（收口）**：
1. 新增 `sessionCommit.ts`：`commitLoginSession(token, user)`（sessionStorage + URL 角色 + authStore 回填）与 `resetAuthSessionState()`（登出清残留）。
2. 5 处登录出口（RegisterView×2 / OAuth / OneTap / 绑定邮箱）+ `mergeUserPatch` 全部收拢；`forceBackToLogin` 清 authStore 残留身份。
3. **验证**：vue-tsc/eslint 0 问题；登录面文件 `setAuthSession` 直调归零。实机三步（三登录路径即时身份正确 / 换号无残留 / 绑定续接）待用户执行。

**C. 异步组件批量加固（可用性）**：
1. 14 处裸 `defineAsyncComponent` → `defineResilientAsync`（占位 + 可点重试 + 超时反馈），覆盖 LogMonitor/属性表/水面特效/绘制测量四面板/侧栏六面板/MapDownloader；1 处有意保留（HomeView SidePanel 对象形态自带 onError 自愈）。
2. **验证**：vue-tsc/eslint 0 问题；实机两步（断网面板占位可重试 / 3D 水面特效正常）待用户执行。

**E. AI 对话流式改造 + IP 定位缓存（体验）** —— 日志 [2026-11-22-agent-streaming](../LLM_record/26-11/2026-11-21/2026-11-22-agent-streaming.md)：
1. **feat（体验）**：新增 `POST /api/agent/chat/default-proxy/stream`（SSE）——key×端点候选轮换（首个 delta 前静默切换）、delta 转发、tool_calls 流式拼装、终态 `final` 事件携带与非流式结构一致的 rawData（前端工具链路无感）。
2. **perf**：IP 定位 TTL 缓存（成功 600s / 失败 60s）——同一 IP 10 分钟内不重复外呼高德，消除每条消息最多 8s 的定位等待。
3. **feat（前端）**：`defaultProxyChatStream` fetch SSE 消费器；`callLLM` 增加 onDelta/signal；第一轮对话渐进渲染（delta 直写消息列表）；「停止生成」AbortController 真正断开上游。
4. **验证**：新增 9 单测（delta 提取/工具调用多块拼装/空增量跳过/SSE 帧/IP 缓存 TTL）+ 相关域 99/99 全绿；vue-tsc/eslint 0 问题；红线零命中。实机五步（首字秒回/工具对话/停止断流/定位缓存/流式 TTFB）待用户执行。

**F. 三通道全量流式（体验补全）** —— 日志 [2026-11-22-agent-streaming-all-channels](../LLM_record/26-11/2026-11-21/2026-11-22-agent-streaming-all-channels.md)：
1. **feat**：`/chat/proxy/stream`（个人 Key，不消耗平台配额）与 `/chat/completions/stream`（后端代理，配额语义与非流式一致：预检 429 建连前 + 流后按实际 usage 折算扣费，缺失按最低 1 额度封底）。
2. **feat**：`_stream_upstream_chat_events` final 事件携带上游 usage；前端 `agentChatStream` 泛化（final 捕获 quota/cost）+ 三通道薄委托 + 第二轮（工具后续回复）渐进渲染。
3. **验证**：相关域 105/106（唯一失败为本机缺 pytest-asyncio 既有环境项）；vue-tsc/eslint 0 问题。实机五步（三模式首字秒回 / 配额折算 / 停止断流 / 工具对话 / 停止后重发无串扰）待用户执行。

### V3.7.6 (2026-11-21) — 游客身份治理（L3） · 管理面敏感值掩码 · 管理员首进 UI 修复

> **版本号归并（2026-11-21）**：首进修复（曾用号 V3.7.6）/ 游客身份治理（曾用号 V3.7.7）/ 管理面掩码（曾用号 V3.7.7）三条记录为**同一批未提交工作**的三次增量，按用户「本次版本为 3.7.6」的指令归并为单条 **V3.7.6**；曾用中间号 V3.7.7 / V3.7.7 自本条起废弃，本批代码注释与文档中的版本字样已统一改写（历史提交中的旧 V3.7.7 字样属 V3.7.1 归并语义，不涉本条）。分主题过程记录保留在 `Docs/LLM_record/26-11/2026-11-21/` 三份日志，不迁移、不改写。

> **一句话**：三批安全与体验治理打包落地——① `require_login` 恢复 fail-closed 并建立服务端签发的游客身份体系（配额不可再伪造）；② 管理面（密钥状态/表浏览器）不再下发密钥与令牌明文，改按需 reveal 拉取；③ 修复管理员 SPA 登录后首次进用户中心缺失管理 UI。

**A. 游客身份治理（L3，曾用号 V3.7.7）** —— 方案 [TODO/guest-identity-governance-plan.md](../TODO/guest-identity-governance-plan.md)，日志 [guest-identity-governance](../LLM_record/26-11/2026-11-21/2026-11-21-guest-identity-governance.md)：

1. **fix（安全）**：`require_login` 删除 `?s=1` / `X-Share-Mode` / `X-Guest-Device-Id` 游客兜底分支（fail-open → fail-closed），无 token 一律 401 `LOGIN_REQUIRED`；游客可达端点显式声明 `require_api_access_or_guest_noconsume`（读端点不扣配额，避免 15s 轮询刷爆游客额度）。
2. **feat**：`guest_token.py` —— `gt1_` 前缀 HMAC-SHA256 token（TTL `GUEST_TOKEN_TTL_HOURS`=24h）+ 进程内滑动窗口签发限频（`GUEST_ISSUE_RATE_PER_HOUR`=6/h，键刻意不含 device_id，持 token 续期不计）。
3. **feat**：`POST /api/auth/guest/session` —— 携有效 token 续期同身份，否则限频后新签发（有 device_id 沿用历史命名空间保统计连续、无则 IP+UA 桶）；响应镜像登录结构 + 尽力而为 `SameSite=None` Cookie（生产跨站不可靠，主通道为响应体 token + `X-Guest-Token` 头）；`GUEST_TOKEN_SECRET` 未配置 → 503 降级派生桶（可用性优先）。
4. **fix**：`_derive_uid_from_ip_ua`（`H(末跳IP|UA)`）+ `_extract_identity_ip`（取 XFF 末跳，不读客户端可写的 `X-Client-IP`/首跳）；`_build_guest_uid` 保留给在线 presence 去重并加限用警告；游客快速登录（user/user）配额桶同步收敛。
5. **feat**：`guest_identity_records` 90 天保留期清理（`GUEST_IDENTITY_RETENTION_DAYS`，启动 + 每 24h 后台任务，取消安全）。
6. **feat（前端）**：`guestTokenStore.ts`（token 本地存储叶子模块）+ `guestIdentity.ts`（`ensureGuestSession` 预签发 / 分享模式真实签发，废除本地伪 token `guest_<ts>_<dev>` 铸造）；`client.ts` 无登录态附加 `X-Guest-Token`、401 分支兼容 `LOGIN_REQUIRED`；`main.ts` 非阻塞预签发。
7. **chore**：4 个配置 key 登记（L3 `GUEST_TOKEN_SECRET` / L2 TTL·限频·保留期）；结构树补录 4 个新文件。
8. **验证**：新增 15 单测（签发/验签/篡改/过期/降级/限频隔离/派生确定性/purge）+ 相关域 40 测试全绿；`vue-tsc` 0 错误；双门禁 738/738、catalog 138 key 全绿；§11.2 红线仅命中已知假阳性 `maxRayDistance`。实机八步清单待用户执行（见日志）。

**B. 管理面敏感值掩码（曾用号 V3.7.7）** —— 日志 [admin-secret-masking](../LLM_record/26-11/2026-11-21/2026-11-21-admin-secret-masking.md)：

1. **feat**：`core/secret_masking.py` —— `mask_secret`（前4后4、≤8 位整体打码、空值返空保「未配置」语义）、`is_sensitive_column`（精确集 + token/password/secret/credential/key_value 子串，大小写不敏感）、`mask_sensitive_row`、`assert_no_masked_writeback`。
2. **fix（安全）**：`GET /api/admin/api-keys/status`、`GET /{key_name}`、`GET /api/admin/db/table/{t}/rows` 的 `key_value` / `token` / `password_hash` 等敏感列改掩码下发，常态暴露面（反代日志/DevTools/截屏）收敛。
3. **feat**：`GET /api/admin/api-keys/{key_name}/reveal`（仅管理员）—— 明文逐 key 显式拉取，请求本身即审计信号；Code Review 修补：面板对未配置密钥不再打 `/reveal`（旧守卫在异步化时丢失致 404 未捕获）。
4. **fix**：表浏览器 `_insert_row_sync` / `_update_rows_sync` 增掩码占位值回写拦截（400）——防 UI 把掩码读值误当明文保存、把真实密钥覆盖为 `sk-ab****xy`。
5. **feat（前端）**：`apiAdminRevealApiKey`；`ApiKeysManagementPanel` 明文按需缓存（随状态重载失效）、`toggleReveal`/`copyKey` 走 reveal、`displayKeyValue` 兼容历史明文形态兜底掩码；中英 `apiKeys.revealFailed` 文案。
6. **docs**：核验销项 [P1] 损坏恢复锁外竞态——当前代码损坏检查已在 `_recovery_lock` 内（RLock 双保险）；`.dump`「行式导入丢换行」为过时描述（现行 `_import_sql` 将整个 dump 经 sqlite3 CLI stdin 导入，无 Python 行切分路径）。
7. **验证**：新增 10 单测（掩码形态/列判定/行掩码不就地改/回写拦截四态）+ 相关域 30 测试全绿；vue-tsc / eslint 0 问题；双门禁全绿；红线扫描除已知假阳性外零命中。实机五步清单待用户执行（见日志）。

**C. 管理员登录后首次进用户中心缺管理 UI（本号原生批次）** —— 日志 [fix-admin-panel-first-entry](../LLM_record/26-11/2026-11-21/2026-11-21-fix-admin-panel-first-entry.md)：

1. **修复**：`FloatingAccountPanel.ts` `isAdmin` 判定源改为「面板本地 user（挂载期 `/auth/me` 与 center 轮询持续合并，SPA 会话内最新）优先、`authStore.user` 兜底」，管理员 SPA 登录后首次进入用户中心管理 UI 立即出现，无需整页刷新。
2. **修复**：`mergeUserPatch` 回填 `authStore.user`，全局身份 store 在面板挂载/轮询时自动愈合；「身份变化重置 adminDenied」watch 在 store 从未被守卫填充的场景下也能正常触发。
3. **后端权威裁决不变**：进入管理页签仍需 `apiAdminOverview` 403 探活，`adminDenied` 收回机制保留；前端可见性判定仅为 UI 引导，不构成权限放大。
4. **遗留**：5 处登录成功点（RegisterView×2 / OAuthCallbackView / OneTap / 验证流程）回填 `authStore.user`（消除「登录完成 → 面板首载 `/auth/me`」间的秒级窗口）记入 `Docs/TODO/bugfix-optimization-plan.md` 后续跟进。
5. **验证**：`vue-tsc --noEmit` 修复前后各一次、对比零新增报错；`CheckStructureTree.py` / `CheckConfigRegistry.py` 全绿；实机五步清单（游客浏览→登录→不刷新进用户中心 / 普通用户无页签 / 换号不残留 / OAuth 与 OneTap 复验）待用户执行。

**D. 移除前端启动关键路径的第三方 IP 服务依赖（本号原生批次）** —— 日志 [remove-ipify-critical-path](../LLM_record/26-11/2026-11-21/2026-11-21-remove-ipify-critical-path.md)：

1. **fix（可用性）**：删除 `client.ts` 的 api.ipify.org 获取链与请求拦截器 `X-Client-IP` 附加——广告拦截插件普遍封禁 ipify（`ERR_BLOCKED_BY_CLIENT` 常驻红色请求），国内访问慢导致 30s 负缓存过期后每 30s 首请求空等 3s。
2. **fix**：`useUserLocation.ts` 删除两处 `await getPublicIp()` 预热；公网 IP 语义转由后端 `_extract_client_ip` 回落 **XFF 反代真实末跳**承担（展示/审计/IP 国别/IP 定位更准且零第三方依赖），后端零改动。
3. **遗留**：「国内无法访问」主因是 HF Space 后端国内可达性（bugfix-plan 已登记的 L3 决策项：多活/中转/降级），待用户拍板另行立项。

### V3.7.5 (2026-11-18) — 暂存区整合：MVT + FOUC + 51.la + WMS/WMTS 协议与 TOC 多子层控制

> **一句话**：将多次未整合的暂存改动归一为单一版本，新增 OpenLayers MVT 矢量瓦片、FOUC 加载屏、51.la 监控/报表，同时完成自定义 WMTS Capabilities 图层枚举、WMS/WMTS/MVT/XYZ 协议兼容修正与 WMTS 子图层多选/独立显隐/拖拽排序。详见 [暂存区审查日志](../LLM_record/26-11/2026-11-17/2026-11-17-staged-code-review-v3.7.4.md)、[版本号归一日志](../LLM_record/26-11/2026-11-18/2026-11-18-staged-version-v3.7.5.md)、[WMTS 图层下拉过程记录](../LLM_record/26-11/2026-11-18/2026-11-18-wmts-capabilities-layer-picker-v3.7.6.md)、[本次多子层日志](../LLM_record/26-11/2026-11-18/2026-11-18-wmts-protocol-and-toc-v3.7.5.md)。

1. **Code Review 修复 4 处**：
   - `scripts/subset-fontawesome.py` 的 `--check` 默认模式把「字体走 CDN、size=0」误判为 MISSING（实测退出码 1）→ 按模式分支校验；
   - 同脚本 docstring 声称「@font-face 指向子集文件」与已撤回的 CDN 方案矛盾 → 改为准确描述；
   - `index.html` 的 `<title>` 与 og:title / twitter:title / 首屏 h1 文案三处不一致 → 统一为「三维地理信息可视化平台」；
   - CSS 模板注释「全项目唯一修饰类 fa-spin」与脚本 MODIFIERS 集合矛盾 → 措辞更正并重生 CSS。
2. **SEO 收录修复**：新增 `public/sitemap.xml`（仅首页，hash 路由下 fragment 不被索引）、`public/robots.txt`（搜索爬虫 Allow / AI 训练禁入）、`public/404.html`（hash 路由跳转兜底）；`index.html` 补 description / canonical / OG / Twitter 卡片与首屏静态兜底内容，解决 GSC「URL is unknown to Google」。
3. **Font Awesome 样式瘦身**：官方 `all.min.css` 102KB → 在用 51 图标的 3.6KB 规则表（`src/assets/fontawesome-subset.css`，由 `npm run fonts:subset` 生成）；字体文件实测自托管慢于 BootCDN，保留 CDN 加载并用 `@font-face` 覆盖把 `font-display: block` 改为 `swap`（Lighthouse Font display 项 1080ms）。
4. **预览图响应式**：`LandingView` 按显示尺寸出 540w / 800w 两档（原 1996×1156 / 95KB → 24KB / 45KB），`sizes` 对齐容器 `min(68%, 540px)`；移除 `fetchpriority=high`（实测 LCP 元素为 CSS 装饰环而非本图）。
5. **依赖 patch 升级**：`backend/uv.lock` 中 fastapi 0.162.4→0.162.5、python-multipart 0.0.32→0.0.33，均在 `pyproject.toml` 约束内，来自 Dependabot 自动合并。
6. **文档与门禁**：README 三处版本 + CHANGELOG + 结构树同步；`tsc` / `eslint` / `build` / 结构树 736/736 / 配置登记全绿。
7. **51.la 应用性能监控接入**：`public/min-enhanced.js` 新增 `LingQue.Monitor` 初始化（应用 ID `3RqgbbZKGnrTOJ2i`，`sendSuspicious: true` 可疑脚本上报；因站点为 hash 路由 SPA 显式开启 `sendSpaPv: true` 保证切页 PV 上报）；动态 script 异步加载保持非阻塞，与既有流量统计（不同 ID）并存。实测两 SDK 均 HTTP 200、`LingQue.Monitor` 初始化成功。
8. **51.la 完整报表外链**：README 徽章区、landing footer 第 4 枚快捷入口（Lucide `ChartArea`）、用户中心「全站实时」第三方数据行三处均加入只读分享页 `https://v6.51.la/s/mgk5Bj40SftrO77`；双语文案同步，外链统一 `target="_blank" rel="noopener noreferrer"`；用户中心新增 Font Awesome `fa-arrow-up-right-from-square` 图标（子集 CSS 已重生）。
9. **OpenLayers 矢量瓦片(MVT)支持（仅 2D）**：自定义底图面板新增「MapLibre 样式 URL」输入框，MVT 注册进「在线服务」TOC（单服务节点 + 子层 = style 的 `source-layer`，可单独勾选显隐）；`olRemoteServiceAdapter` 用 `VectorTileLayer` + `applyStyle` 渲染并按勾选过滤 source-layer；`remoteServices` 新增 `vector-tile` kind / `styleUrl` 字段 / 默认全选与签名；`resolveVectorTileUrl` 修复 OpenFreeMap planet 无版本戳返回空瓦片问题（改写为官方 `/planet/latest/` 稳定别名，自动跟随最新版本、零网络请求），`looksLikeVectorTileUrl` 增 `/mvt/ /vector/ /pbf/` 路径特征以兼容无扩展名的二次封装 MVT（天地图）；Cesium 端不渲染 MVT 并显式跳过，避免误拼 ArcGIS export URL。
10. **FOUC 首屏加载屏**：`index.html` 内联 Critical CSS，把 `#app` 的 SEO 静态兜底内容渲染为品牌化居中加载屏（logo/标题/spinner），Vue mount 时由 `<RouterView/>` 整体替换；SEO 文本视觉隐藏但保留 DOM，`<noscript>` 恢复普通文档流；logo 白色圆形衬底 + `object-fit: contain` 保证 512×409 原图等比完整显示不被裁剪。
11. **WMTS Capabilities 图层下拉**：自定义底图输入框可直接接收 `WMTSCapabilities.xml`，自动枚举 4326-only 以外可加载图层并以下拉切换；命名空间 XML、逐层 TileMatrixSet/Format/Style 和 GetTile KVP 端点均按图层解析，EOX 过程记录曾实测 `s2cloudless-2024_3857` GetTile HTTP 200、`image/jpeg`。
12. **四类协议兼容补齐**：WMS/WMTS Capabilities 保留 token/key 等鉴权参数并读取独立 GetMap/GetTile 端点；WMS XML 兼容命名空间与 1.3.0 CRS；WMS query 直链在具备 `info.layers` 时注册 TOC；XYZ/TMS 识别 `{-y}`；OpenFreeMap `/planet/latest/` 改写仅限 `tiles.openfreemap.org`。
13. **WMTS 多子层控制**：移除注册表 WMTS 单选特判，TOC 开放子层拖拽；`selectedIds + layerOrder` 直接表达用户选择与视觉顺序。GetTile 不拼接多层，每个 Identifier 在 OL / Cesium 中独立建源并分别使用自己的 Style、Format、TileMatrixSet、SRS；服务隐藏、全部取消或删除时卸载旧图层并停止后续新请求。
14. **验证**：WMTS 注册表探针验证多选、逐层参数隔离、单个子层取消、拖拽与空选择；相关 ESLint、`vue-tsc --noEmit`、`vite build` 通过；结构树 736/736、配置登记、Vue 范式与领域依赖门禁全绿。按用户要求多子层修复未执行浏览器模拟，实机出图与请求行为由用户按维护日志步骤复验。

### 版本说明
> V3.7.3 号段曾在 2026-11-14 作为同一批未提交工作的中间号使用并归并至 V3.7.1（见下方归并注记）；本批暂存整合版本曾标记为 V3.7.4，2026-11-18 按用户明确指令统一调整为 **V3.7.5**（不复用已归并号段），仅代表本次整合成果，不回滚历史归并结论。
>
> **版本号归并（2026-11-18）**：自定义 WMTS Capabilities 与多子层 TOC 修复在同一批未提交工作中曾临时使用 V3.7.6 / V3.7.6。按用户「本次版本 3.7.5」指令，统一归并至 **V3.7.5**，不再占用更高号段；过程日志保留原始记录名，仅作追溯。

### V3.7.2 (2026-11-14) — 修复 OpenLayers 加载 OSM 标准瓦片 403（双引擎 Referrer 策略归一）

> **一句话**：站点响应头下发 `Referrer-Policy: same-origin`，`fetch()` 未显式声明策略时会继承该文档策略，导致 OL 的瓦片请求跨源时完全不带 Referer，被 OSM Tile Usage Policy 判定为未授权抓取并返回「Access blocked」；Cesium 侧此前已显式注入 `referrerPolicy` 故不受影响，形成「修好 3D 就坏 2D」的跷跷板。本次将 OSM 官方模板、德国镜像与拦截占位图字节特征收敛为单一真源，OL 侧显式声明 Referrer 策略并补齐拦截假图识别，两引擎恢复共存。详见 [维护日志](../LLM_record/26-11/2026-11-14/2026-11-14-fix-ol-osm-403-referrer-policy.md)。

1. **根因定位**：
   - `webgis.negiao.cn` 响应头为 `Referrer-Policy: same-origin`（仓库内未设置，来自边缘配置）；`fetch()` 不传 `referrerPolicy` 时继承文档策略，故 OL 侧 `requestTileAsBlobUrl` 的跨源请求**不带 Referer**，命中 OSM 的反抓取策略；
   - Cesium 侧 `wrapProviderWithFetchFallback` 已显式传 `referrerPolicy: 'origin-when-cross-origin'`，因此同一时刻仍然可用 —— 两侧策略不一致即「修一个坏一个」的成因；
   - 二次伤害：自建代理出口 IP 历史上曾被 OSM 封禁，代理会返回 **HTTP 200 + 6987 字节「403 Access blocked」占位图**，OL 仅凭 `resp.ok` 无法识别，会把拦截图当作正常瓦片渲染。
2. **单一真源收敛**：新增 `@common/basemap/osmTileFallback.ts`，集中定义 OSM 官方瓦片模板、德国社区镜像 origin、拦截占位图字节特征与 URL 判定/镜像改写；Cesium 侧删除本地 `6987` 魔数与镜像字面量改为引用该模块，杜绝两引擎再次漂移。
3. **OL 侧修复**：`requestTileAsBlobUrl` 显式声明 `referrerPolicy: 'origin-when-cross-origin'`（恢复浏览器 https→https 的默认 Referer 语义，不受页面级策略摆动影响）；OSM 请求增加拦截占位图丢弃；降级顺序调整为**直连 → 德国镜像 → 自建代理**（镜像前置，因代理出口 IP 已知更可能被封禁）。
4. **未改动 Cesium 降级顺序**：保持既有「直连 → 代理 → 镜像」，仅做常量去重，避免引入新回归。
5. **门禁**：`vue-tsc --noEmit` 0 错误、`eslint src/` 0 error、`vite build` 通过、`CheckStructureTree` 735/735、`CheckConfigRegistry` / `CheckVueParadigm` / `CheckDomainDeps` 全通过。

---

### V3.7.1 (2026-11-14) — Vue 组件二元分离收官 · 跨引擎适配器契约 · 实时在线统计精度治理 · 三维底图容灾与性能瘦身

> **一句话**：将 10 份外置 `.scss` 全部回迁 `.vue` 内联样式、72/72 含脚本组件统一「`X.vue` 视图层 + `X.ts` 实例层」二元分离、10 个超 700 行业务模块按功能域拆分；同期完成实时在线统计的 `conn_id` 粒度重构与游客身份归一（单人在线不再虚高）、Cesium OSM 瓦片 403 三级容灾、`@common/map-adapter` 跨引擎适配器契约与双适配器原型、境外挂死脚本与 8.78 MB 冗余产物清理，并修复 `engineTreePort` 端口表非响应式导致的三维绘制成品「入店不入树」回归。详见 [V3.7.1 收口与整合日志](../LLM_record/26-11/2026-11-14/2026-11-14-v371-review-and-consolidation.md)。

1. **Vue 组件范式收口与样式内聚（组件层）**：
   - 纠正「`<style>` 外置为 `.scss`」的设计偏差：`HomeView`、`LandingView`、`CesiumContainer`、`CesiumToolPanel`、`TOCPanel`、`ApiManagementPanel`、`LogMonitor`、`MapContainer`、`AttributeTable` 共 9 个组件的 10 份外置 `.scss`（含 1 份全局样式）完整回迁 `.vue` 内联块，`styles/` 目录与 `Scripts/ExtractVueStyles.py` 一并删除；SCSS 专有语法同步降级为原生 CSS 嵌套，`vite build` 验证解析通过。
   - 其余 36 个 `<script setup>` 组件全部剥离为同名 `.ts`（`defineComponent` + `export class Instance`），全仓 73 个 `.vue` 中 72 个含脚本组件统一为 `<script lang="ts" src="./X.ts">`，仅无脚本纯视图 `AuthGlobeStage.vue` 例外。
   - `Scripts/CheckVueParadigm.py` 增加「禁止 `<style src="...">` 外置样式代理」门禁；`Guide/dev-conventions.md`、`Guide/vue-component-template.md` 与 `TODO/2026-11-13-vue-component-refactor-plan.md` 同步修正。
2. **超长业务模块按功能域拆分（本次涉及的 10 个模块拆分后均 < 700 行）**：
   - 按职责拆出 `drawHandleRegistry`、`imageryProviderBuilders`、`fluidRenderPrimitives`、`routeFlyTimelineAndIo`、`planarControllerSetup`、`playerModelLoader`、`tilesetSampleLoaders`、`tilesetLeafSampling`、`useHomeTocAndAttributeActions`、`useMapBasemapInstances` 等子模块，宿主文件改为再导出以保持既有导入路径不变；拆分前逐函数核对迁移完整性。
3. **实时在线统计精度治理（前后端）**：
   - `OnlineUserTracker` 由「身份引用计数」升级为 `conn_id` 粒度：同标签 `client_id` 重连原子接管、单标签关闭不误杀同用户其余页签、`_heartbeat_expiry_watch_loop` 剔除陈旧连接时同步 `evict_conn_ids` 回收广播队列。
   - 修复 SSE 探活阻断性缺陷：`statistics_stream` 超时分支遗漏 `await request.is_disconnected()`（未 await 的协程对象布尔恒真）导致连接每 10s 必断并遗留 90s 幽灵心跳。
   - 游客身份归一：`presence_id_from_fields` 在存在 `guest_device_id` 时一律按设备指纹派生 `g:` 主键，`ticket` / `heartbeat` / `offline` / 鉴权依赖与注销入口统一透传 `X-Guest-Device-Id`；同浏览器已登录 `u:` 活跃时压制其游客身份，单人开多页不再计为 2。
   - 卸载信令加固：`pagehide` / `beforeunload` 改用 CORS 简单类型 `text/plain` 的 `sendBeacon`（零预检）并主动关闭 `EventSource`；切号前串行等待旧会话 `offline` 落库；注销接入不标活的 `require_login_for_logout`，删除会话时按 `session_signature` 精准剔除在线信号。
   - 回归单测：`test_realtime_stats.py` 新增 10 组用例（多标签单关、身份接管、同浏览器压制、按会话指纹剔除、连接超时剔除、`await` 探活与 keep-alive、Beacon JSON body 解析），全量 24/24 通过。
4. **三维底图 OSM 403 容灾链路**：
   - Cesium 原生 `Resource` 无法指定 `referrerPolicy`，重写 `requestImage` 改用 `fetch(..., { referrerPolicy: 'origin-when-cross-origin' })`，并以 `createImageBitmapFromBlob` / `Image` 双路径解码保证纹理翻转对齐。
   - 建立「直连优先 → 后端 `/proxy` 兜底 → `tile.openstreetmap.de` 社区镜像」三级链路，识别历史 6987 字节「403 Access blocked」假图；结合 `AbortController` 与 `request.cancelFunction` 在视锥离开/底图切换时秒级断开。
   - 官方 `createDefaultImageryProviderViewModels` 的 OpenStreetMap 选项注入同一拦截器；OL 侧 `group-4.ts` 的 `vector_osm` 补齐 `prioritizeTileSourceRequest` 包装。
5. **性能专项（P0 / P1）与 P2 架构蓝图**：
   - 下线 `min-enhanced.js` 中 51.la 国际 SDK、MapMyVisitors 与 Google Analytics（国内不可达挂起 30s、占用关键连接槽位），脚本由 180 行瘦身至 34 行；仅保留国内合规节点。
   - 物理删除 `public/cesium/index.cjs` 与 `index.js`（无任何模块引用），发布包减重 **8.78 MB**；`@turf/turf` 改为具名按需导入，触发 tree-shaking。
   - 交付《P2 跨引擎 UI 解耦统一架构设计蓝图》（Mermaid 拓扑 + `IMapEngineAdapter` 契约 + 三阶段路线），作为下一步实施依据。
6. **跨引擎适配器 Phase 1 原型**：
   - 新增 `@common/map-adapter`：`IMapEngineAdapter` 契约、`EngineCapabilities` 能力矩阵、`MapCommandBus` 命令总线、`useMapEngineAdapter` 注册中心（`shallowReactive` 端口表）。
   - 落地 `OpenLayersAdapter` 与 `CesiumAdapter` 原型，在 `MapContainer` / `CesiumContainer` 内注册与卸载，`useHomeEngineSwitch` 切换时联动 `setActiveEngineType`；命令总线加「仅活跃引擎响应」守卫，避免一次 `camera:flyTo` 同时驱动两个底座。
   - `CheckDomainDeps.py` 四项跨域依赖均为 0。
7. **回归修复与门禁收口**：
   - `engineTreePort` 端口表由 `new Map()` 改为 `shallowReactive(new Map())`：三维端口随懒加载 `CesiumContainer` 注册、晚于 TOC computed 首次求值，普通 Map 使 computed 永久丢失依赖追踪，侧栏绘制 / 测量 / 路线成品「入店不入树」；改为响应式后一处修复覆盖全部消费方。
   - 门禁：`vue-tsc --noEmit` 0 错误、`eslint src/` 0 error、`vite build` 通过、`CheckStructureTree` 734/734、`CheckConfigRegistry` 全绿、`CheckVueParadigm` 72/72、`CheckDomainDeps` 全 0、后端实时统计单测 24/24。

---

### V3.7.0 (2026-11-14) — 前端全面从 JavaScript 过渡到 TypeScript 严格模式 + Vue 组件范式化架构升级 + 全仓 Code Review 收口

> **一句话**：前端彻底告别旧 JavaScript（业务 `.js` 文件归零，全量 636 个 `.ts` + 1 个 `.mts` + 73 个 `.vue`），开启 `tsconfig.json` 完整严格编译模式（`strict: true` / `noImplicitAny: true`），完成 36 个复杂 Vue 组件「`X.vue` 视图层 + `X.ts` `class Instance` 实例层」物理分离、7 个巨型组件样式外置、8 类通用能力 composable 沉淀、23 处跨域依赖清零，并修复全仓 Code Review 检出的潜在运行时 Bug 与后端降级 503 掩盖 CORS 预检缺陷。

#### ① 前端 JS → TS 全面迁移与严格模式（`strict: true`）全量 0 错误收口

1. **业务 `.js` 全面清零与全量 `.vue` TypeScript 化**：
   - 删除冗余的 `frontend/jsconfig.json`；`frontend/src/` 下全部业务源码完成 `.js → .ts` 迁移（636 个 `.ts` + 1 个 `.mts` + 73 个 `.vue`），并将剩余 34 个内联 `<script setup>` 的 `.vue` 组件全部升级为 `<script setup lang="ts">`（全仓 73 个 `.vue` 组件中 36 个为 `<script lang="ts" src="./X.ts">`、36 个为 `<script setup lang="ts">`、1 个 `AuthGlobeStage.vue` 为无脚本纯视图组件），仅 `public/` 静态资源目录保留第三方 WebWorker 脚本（`lerc-wasm.js` / `tiff-worker.js`）。
   - `frontend/tsconfig.json` 开启完整严格模式开关：`"strict": true`、`"noImplicitAny": true`、`"noUnusedLocals": true`、`"noUnusedParameters": true`、`"noImplicitReturns": true`、`"noFallthroughCasesInSwitch": true`，清零全仓 **2,122 条 `.ts` 严格模式诊断 + 253 条 `.vue` 内联脚本严格模式诊断**。
2. **模块类型声明与路由类型增强**：
   - 新增 `frontend/src/shims-modules.d.ts`，为 `three`、`three/addons/*`、`lerc`、`pako/lib/inflate.js` 及构建脚本 `.mjs` 提供完整模块声明。
   - `frontend/src/router/index.ts` 新增 `declare module 'vue-router' { interface RouteMeta { requiresAuth?: boolean; skipAuthCheck?: boolean } }` 模块增强，为路由守卫与辅助函数补齐 `RouteLocationNormalized` 强类型注解。
   - `frontend/src/cesium-shim.ts` 补齐 `window.CESIUM_BASE_URL` 与 `knockout.track` 交叉类型声明。
3. **迁移期批处理缺陷与类型冲突深度修复**：
   - **修复 6 处正则批处理撕裂参数标识符的阻断级 Bug**：`tilesetTerrainFit.ts`（`p: anyairs` → `pairs: any[]`）、`firstPersonFlyController.ts`（`degree: anys` → `degrees: any`）、`arcgisAttributeQuery.ts`（`p: anyath` → `path: any`）、`tdt/topology/geometry.ts`（`r: anyings` → `rings: any`）、`useBasemapResilience.ts`（`layer: anyId` → `layerId: any`）、`useFeatureStyleStore.ts`（`feature: anyKey` → `featureKey: any`）。
   - **修正 9 个文件中 `: any[]` 机械错标导致的真实类型冲突**：恢复 `useCesiumCameraEnhanced.ts`、`useCesiumBeautify.ts`、`cesium-navigation/core/Utils.ts`、`DistanceLegendViewModel.ts`、`Magic/useDelaunay.ts`、`Magic/useFluid.ts`、`Magic/useSingularity.ts`、`Magic/useWave.ts`、`nonGeorefTiffLayer.ts` 中 DOM / Canvas / Cesium / 计时器 / 数值变量的真实类型。
   - **补齐核心业务接口契约**：涵盖 `api/backend/auth.ts`（`AuthRegisterPayload`）、`useChatAgentConfig.ts` / `agentConfig/routing.ts`（`ChatAgentConfigDeps` / `RoutingMethodDeps`）、`useCesiumHeightSampler.ts`（`PlainCartographic` 及 4 个采样选项接口）、`useLayerControlHandlers.ts`（3 个图层控制载荷接口）、`tdtBuildingTopology.ts` 拓扑切割类型等。

#### ② Vue 组件工程化范式重构与巨型文件解耦

1. **视图层与实例层物理分离（36 个组件）**：
   - 建立「`X.vue`（纯 `<template>` + `<style>` + 单行 `<script lang="ts" src="./X.ts">`）+ `X.ts`（`defineComponent` 桥接 `class Instance`）」标准范式，配套规范文档 `Docs/Guide/vue-component-template.md` 与重构计划 `Docs/TODO/2026-11-13-vue-component-refactor-plan.md`。
   - 统一类组件 `public emit!: SetupContext<EmitsType>['emit']` 强类型声明与 `Object.assign(this, ...)` 组合式能力返回类型交集（如 `AdminControlPanel`、`LayerControlPanel`、`TOCPanel`）。
2. **8 类跨组件通用能力层落地 `domains/common/composables/`**：
   - `useRequestToken.ts`（请求竞态令牌）、`useTimerRegistry.ts`（定时器/帧回调统一托管）、`usePanelDragResize.ts`（面板拖拽与八向缩放）、`useVirtualRows.ts`（定高行虚拟滚动窗口）、`useCellEditing.ts`（单元格就地编辑状态机）、`useDragSort.ts`（拖拽排序状态机）、`useAnchoredMenu.ts`（锚点弹层视口定位）、`useLongPress.ts`（触摸长按识别）。
3. **7 个巨型组件样式外置（`styles/*.scss`）与主容器管线拆分**：
   - `LandingView.vue`（4749→868 行）、`CesiumToolPanel.vue`（2277→854 行）、`TOCPanel.vue`（2046→621 行）、`AttributeTable.vue`（1695→594 行）、`MapContainer.vue`（2942→2181 行）、`CesiumContainer.vue`（3226→2539 行）、`HomeView.vue`（2866→2377 行）。
   - 进一步按职责拆分 `useLandingGithubAndVersion.ts`、`useMapBasemapPipeline.ts`、`useMapLayerAndRoutePipeline.ts` 等管线 composable。

#### ③ 领域边界治理：23 处跨域依赖全部清零

- **模块上移 `common`**：`useStyleEditor`、`AmapAoiInjectDialog.vue`、`useAttrStore` + `attrStoreHelpers`、`useLayerMetadataNormalization` + `metadata/*`、`coordinateInputHandler` + `usePositionCodeTool`、`useBasemapUrlMapping` 全部迁入 `domains/common/`。
- **协议常量与注册式端口解耦**：`CESIUM_NODE_PREFIX` 收敛至 `common/layer-tree/protocol.ts`；新增 `common/layer-tree/engineTreePort.ts`（Cesium 侧通过 `registerCesiumTreePort.ts` 注入实现）与 `common/basemap/catalogProjection.ts`（底图目录纯查询投影），使 `common`、`ol`、`cesium` 彻底解除双向硬编码耦合。
- **长效门禁**：`eslint.config.js` 配置按域 `no-restricted-imports`，并新增 `Scripts/CheckDomainDeps.py`、`Scripts/CheckVueParadigm.py`、`Scripts/SyncStructureTree.py`、`Scripts/ExtractVueStyles.py` 四个自动化门禁与工具脚本。

#### ④ 全仓 Code Review 潜在 Bug 修复（运行时与交互隐患）

1. **`class Instance` 原型方法与 `this` 绑定缺陷修复**：
   - `LocationSearch.ts`：`public resolvePoiId(item: any)` 原为原型方法，而 Vue 3 `PublicInstanceProxyHandlers` 对 `setup()` 返回对象仅代理自有属性（`hasOwn`），导致模板渲染搜索结果时抛 `TypeError: _ctx.resolvePoiId is not a function`；已改为自有箭头属性 `public resolvePoiId = (item: any) => ...`。
   - `CesiumToolPanel.ts`：`private persistUiState()` 原为原型方法，直接作为回调传给 `watch(..., this.persistUiState)` 时丢失 `this` 上下文导致 UI 状态持久化静默失效；已改为箭头属性 `private persistUiState = () => ...`。
   - `feng-shui-compass-svg.ts`：28 个模板调用方法改为箭头函数类字段，修复模板 render proxy 下 `.value` 解包不一致问题。
2. **Vue 3 保留前缀与组件/模板契约修复**：
   - `useGeocoding.ts` / `TOCPanel.ts`（`_clearGeocodeInput` → `clearGeocodeInput`）与 `RegisterView.ts`（`_fillGuestAccount` → `fillGuestAccount`）：消除 Vue 3 对 `setup()` 返回 `_` 前缀公开属性的保留字警告。
   - `LayerPropertiesDialog.vue`：补齐 `@lucide/vue` 的 `Ruler` 图标导入，消除切换要素测量标签时的 `Failed to resolve component: Ruler` 告警。
   - `LayerControlPanel.vue` / `SpatialAnalysisPanel.vue` / `CesiumToolPanel.vue`：移除 SFC 模板内非法 TS `as` 断言（修复浏览器 `SyntaxError: Unexpected identifier 'as'`），修正 `<component :is>` 局部图标解析及 `<Link>` 原生标签名冲突（改为 `LinkIcon`）。
   - `CheckVueParadigm.py`：新增 `2.5` 门禁规则，长期禁止 `class Instance` 声明 `_`/`$` 前缀的 `public` 属性或原型 `public` 方法。
3. **路由与 URL 状态同步日志降噪**：
   - 移除 `useUrlParamStore.ts` 与 `router/index.ts` 中在每次地图 `moveend` 同步 URL 查询参数时触发的 `console.warn` 调试输出，消除浏览器控制台高频堆栈刷屏。

#### ⑤ 后端跨源预检（CORS）与降级 503 掩盖修复

- `backend/app.py`：① 将 `CORSMiddleware` 注册移至 `check_startup_state` 之后（匹配 Starlette `insert(0)` 最外层语义）；② `check_startup_state` 对 `OPTIONS` 预检请求直接放行，不依赖数据库存储初始化；③ `global_exception_handler` 通过 `_cors_headers_for(request)` 为兜底 500 响应补齐 CORS 头；④ 新增 `LoggingCORSMiddleware` 记录非白名单来源预检拒绝日志。
- 新增 `backend/tests/test_cors_middleware.py`（6 个单元测试用例），后端 `python -m unittest discover -s tests` 全量 31 项测试通过。

#### ⑥ 验证结果

| 检查项 | 结果 |
|---|---|
| `npx tsc --noEmit` | **0 错误** |
| `npx vue-tsc --noEmit` | **0 错误**（自 2,122 条严格模式错误清零） |
| `npx eslint src/ --quiet` | **0 错误** |
| `python Scripts/CheckStructureTree.py` | **通过**（文档条目 687 · 磁盘文件 687 · 漏登记 0 · 幽灵条目 0） |
| `python Scripts/CheckConfigRegistry.py` | **通过**（7 项全绿） |
| `python Scripts/CheckVueParadigm.py frontend/src` | **通过**（36 个范式化组件全部自洽） |
| `python Scripts/CheckDomainDeps.py frontend/src` | **通过**（4 类跨域违规均为 0） |
| `python -m unittest discover -s backend/tests` | **通过**（31 项单测全绿） |

详见维护日志 [`Docs/LLM_record/26-11/2026-11-14/2026-11-14-fix-js-ts-migration-errors.md`](../LLM_record/26-11/2026-11-14/2026-11-14-fix-js-ts-migration-errors.md)。

---

### V3.6.45 (2026-11-13) — 三维白模 + TOC 菜单可达性与导出项收敛 + 暂存区 JS→TS 与文件瘦身

> **一句话**：三维矢量导入改纯色白模；TOC 菜单加视口约束并修复「导入到 3D」；InfoBox 高度自适应；导出补齐属性且可原样回读；菜单四个导出项收敛为「导出数据」子菜单；暂存区 14 个 JS 逻辑文件全部转 TS，并把超 500 行的文件按职责拆分。

#### ① 三维导入默认样式改为白模口径

| 文件 | 改动 |
|---|---|
| `loaders/utils.js` | 新增 `pickVectorImportColors(Cesium)`：5 色板按批次随机取一，`fill / stroke / markerColor` 同色且 alpha=1 |
| `loaders/geojsonLoader.js` | `fill` 由 `#3ddc84` + `withAlpha(0.3)` 改为随机纯色；`markerSize` 24 不变 |
| `loaders/shpLoader.js` | 由 `#ffcc00` + `withAlpha(0.25)` 改为同一口径；`markerSize` 20 不变 |

> **为什么去掉透明度**：半透明填充在建筑密集区会互相透色，相邻体块边界糊成一片，读不出「白模」的体块关系；透明度本身已由图层面板的透明度滑杆（`dataSourceDisplay.js`）按图层实时调整，导入默认值不应预设半透明。
> 建筑抓取产物（`天地图建筑白模_*.geojson`）经 `importUserData → loadDataFiles → loadGeoJSON` 入库，因此同批生效；`extrudePolygonsByHeight` 的高度属性拉伸逻辑未改动。

#### ② 移动端 TOC 菜单底部命令不可达

**根因**：`.toc-context-menu` 为 `position: fixed` 且**无高度约束**；`normalizeMenuPosition()` 只做「越界平移」——当菜单本身高于视口时 `viewportHeight - rect.height - gap` 为负，`Math.max(gap, 负数)` 只能把菜单贴到顶部，溢出部分仍在视口外，底部 action 永远点不到。触屏档此前只限制了 `max-width`。

**修法**：

- 容器加 `max-height: calc(100vh - 16px)`（兜底）与 `max-height: calc(100dvh - 16px)`（跟随移动端可视区）+ `overflow-y: auto` + `overscroll-behavior: contain` + `-webkit-overflow-scrolling: touch` —— 菜单超高时手指在菜单内上下拖动即可看全；
- 触屏档再扣 `env(safe-area-inset-bottom)`，避免最后一项被 Home Indicator 压住；
- 定位计算改用 `window.visualViewport?.height ?? innerHeight`（地址栏收放 / 软键盘时更准），并在注释中写明「上移对高于视口的菜单无效，溢出交给滚动」。

#### ③ 图层「导入到 3D」改为自动切换并导入

**根因**：`handleImportOlLayerTo3D` 在 `!is3DMode || !cesiumContainerRef` 时只弹「请先切换到 3D 视图，再导入该图层」并 return —— 菜单动作的语义是「导入到 3D」，却把切换视图的负担交回用户。

**修法**：

- 快照仍**先于**切换获取（`exportUserLayerGeoJSON` 只依赖 OL 侧受管图层），避免「切过去又失败」白切一次视图；
- 未在 3D 时 `await setMapView(MAP_VIEW_CESIUM)`，失败则提示「3D 视图加载失败」；
- 切换成功后 `await waitForAgentMapViewReady(MAP_VIEW_CESIUM, { timeoutMs: 30000 })` —— `setMapView` 只等到 Cesium **组件模块**加载完，viewer 由 `CesiumContainer` 挂载后异步创建（影像/地形首帧资源），不等就绪直接 `importUserData` 会抛错；该轮询幂等，已在 3D 时也会立即返回；
- 超时未就绪则提示「3D 视图尚未就绪，请稍后重试」，此时已切到 3D，用户再点一次即可直接导入。
#### ④ InfoBox 属性卡片高度自适应

**根因**：Cesium 的 `InfoBox.css` 与 `InfoBox.js` **都没有**给 `.cesium-infoBox-iframe` 设高度，iframe 因此落回 HTML 元素默认的 **150px**；内容超出时在 iframe 内部滚动。卡片外层 `.cesium-infoBox` 同样没有 `height` —— 所以「高度固定」不是项目样式写的，而是浏览器对 iframe 的默认值。

**修法**（`composables/core/useCesiumInfoBoxTheme.js`，与既有主题注入同职责，不新建文件）：

| 机制 | 作用 |
|---|---|
| `syncFrameHeight()` | 读 `contentDocument` 的 `scrollHeight`（documentElement / body 取大值），回写 `frame.style.height`；上限 `min(内容高度, 视口 × 60%)`，超出部分仍由 iframe 内部滚动承载 |
| `MutationObserver`（iframe body） | 描述异步写入 / 表格展开时重算 |
| `ResizeObserver`（iframe） | **只对宽度变化**重算（宽度决定换行）；忽略高度变化，避免「写高度 → 触发 observer → 再写高度」的自激循环 |
| `load` 统一收尾 | 注入主题 + 重绑内容监听 + 重算高度；`cleanup` 中逐一 `disconnect` 并移除 `load` / `resize` 监听 |
| 注入样式补 `html, body { overflow-x: hidden }` | 长表格不产生横向滚动条 |

**边界**：`bodyless`（无描述）时 iframe 为 `display:none`，跳过测量；上限按 `visualViewport.height` 计算，移动端地址栏收放时更准。
#### ⑤ 图层数据导出补齐属性（CSV / TXT / GeoJSON / KML）

**根因：2D 与 3D 是两套独立导出链路，各有一处丢字段。**

| 链路 | 文件 | 原行为 |
|---|---|---|
| 2D | `layer-tree/actions/layerExportService.js` | **CSV / TXT 只输出 8 个固定列**（ID/经度/纬度/名称/几何类型/部件/环/点序号），要素属性全部丢弃；GeoJSON 已全量、KML 走 OL writer 写 `ExtendedData`（核对 OL 10.11 源码：非保留键无条件写入） |
| 3D | `cesium/utils/cesiumLayerSerialization.ts` | `LayerShape` 只有 `type + lonLats`，**CSV / TXT / GeoJSON / KML 四种格式全部只输出几何**，`entity.properties` 从未被读取 |

**修法：**

- **2D**：CSV / TXT 改为「8 个固定列 + 全部要素属性的并集列」（首次出现顺序；`name / 名称 / ID / geometry` 与固定列去重）；对象值 JSON 化、`null` 空串；TXT 额外把制表符 / 换行压成空格防错列。
- **3D**：`LayerShape` 新增 `properties`（已字符串化）；`collectEntityShapes` 逐实体读取（`resolveValue` 兼容 PropertyBag / 动态属性 / 普通对象），四个 builder 分别输出：
  - CSV：前四列 `shape,seq,lng,lat` 不变，其后追加属性并集（含逗号 / 引号转义）；
  - TXT：块头后追加 `# @键=值` 注释行（保持「块内全是坐标」的既有约定）；
  - GeoJSON：业务属性先铺、元信息后覆盖；
  - KML：`<ExtendedData><Data name="…"><value>…</value></Data>`（XML 转义）。
- 无属性时四种格式输出与改动前逐字一致（向后兼容）。
#### ⑥ 导出标准化与「导出 → 导入」闭环

**用户反馈**：导出的 CSV / TXT 无法再导入本系统（提示「文件解析失败」），且 TXT 是纯坐标文本，外部工具也不认。

**根因（三处）**：

| # | 位置 | 事实 |
|---|---|---|
| 1 | 2D `layerExportService.js` | CSV 表头为中文固定列（`ID,经度,纬度,名称,几何类型,部件,环,点序号`），TXT 是纯坐标文本 |
| 2 | 3D `cesiumLayerSerialization.ts` | CSV 表头为 `shape,seq,lng,lat`，TXT 是分块坐标文本 |
| 3 | **导入侧** | 2D 与 3D **都没有 CSV / TXT 分支**：`dataDispatcher` / `getNormalizedUploadType` / `useCesiumDataImport` 均未覆盖；2D 的 `buildSingleUploadPayload` 对 csv/txt 直接返回 `null`（静默丢弃） |

**修法**：

- **导出标准化**（2D 与 3D 共用同一列契约，导出侧与解析器互为契约）：
  - CSV：`id,lng,lat,name,geometry_type,part,ring,vertex,<业务属性列…>`；QGIS / ArcGIS / Excel 按 `lng` / `lat` 可直接识别为经纬度列；
  - TXT：改为 **WKT**（OGC 标准文本，QGIS / ArcGIS / PostGIS 可读），属性以 `# @键=值` 注释行附在几何之前；
  - GeoJSON / KML 本就是标准格式，未改。
- **导入闭环**：新增 `parsers/tabularParser.ts`（`parseCsvToGeoJSON` / `parseWktToGeoJSON`），并接到四条路径：
  - 共用分派 `dataDispatcher.dispatchGisData`：CSV / WKT → `geojson` packet，复用既有重投影与入库链路；
  - `vectorUtils.getNormalizedUploadType` 与 `useGisLoader.isSupportedExt` 白名单；
  - 2D 直传 `parseUploadedVector` 与单文件载荷 `buildSingleUploadPayload`（原为返回 `null` 静默丢弃）；
  - 3D `useCesiumDataImport.loadDataFile`：转 GeoJSON 后复用 `loadGeoJSON`（沿用白模配色、贴地与 TOC 登记）。
- **文件选择器修复**：`TOCPanel` 的 `accept="."`（非法值，原完整列表被注释）改回完整列表并补 `.csv,.txt,.wkt`；3D 面板 `supportedFormats` 同步。

**解析器能力**：CSV 支持引号内逗号 / BOM / 中文列名别名（经度/纬度/名称/几何类型/部件/环/点序号）；WKT 支持 `POINT / MULTIPOINT / LINESTRING / MULTILINESTRING / POLYGON / MULTIPOLYGON`、跨行几何、`# @k=v` 注释属性。
#### 验证

| 项 | 结果 |
|---|---|
| `pickVectorImportColors` 单测（30 次抽样） | 5 色全部出现、`fill.alpha === 1`、三色引用一致 |
| 半透明残留扫描 | `withAlpha` 仅剩图层透明度滑杆与绘制工具，导入默认样式 0 残留 |
| ESLint（4 文件） | 0 problems |
| Vue SFC 模板编译 | `TOCTreeItem.vue` 通过 |
| 图层导入到 3D | ESLint / tsc / `HomeView` 模板编译 | 0 problems / 0 报错 / 通过；旧提示「请先切换到 3D」已移除 |
| InfoBox 高度自适应 | ESLint + 监听器成对性静态检查 | 0 problems；6 个新函数各定义 1 次；`load`/`resize` 增删成对、Observer 均 `disconnect` |
| 导出属性完整性 | Node 直跑 `cesiumLayerSerialization.ts` + rolldown 打包 `layerExportService.js` | 3D：CSV 表头 `shape,seq,lng,lat,height_m,floors,name,extra,A6`、KML `ExtendedData` 命中、GeoJSON `properties.height_m="32.5"`、TXT `# @height_m=32.5`；2D：属性列并集含 `height_m/floors/A6/_layer` 且排除 `name/名称/geometry`，对象值 JSON 化 |
| 导出 → 导入闭环 | Node 直跑 `cesiumLayerSerialization.ts` + `tabularParser.ts` | 3D 导出 2 个 shape（polygon + point）→ CSV / WKT 各回读 2 个要素，几何类型与 `height_m` / `name` 全部一致；CSV 引号内逗号、BOM、跨行 WKT、MULTIPOINT 均通过 |
| 门禁 | `CheckStructureTree` 527/527；`CheckConfigRegistry` 全绿 |
| 待用户实机 | 3D 导入建筑 GeoJSON 看体块是否不透明且颜色随机；手机 TOC 打开数据图层菜单，手指上下拖动确认底部 action 可达；2D 下对图层点「导入到 3D」应自动切视图并落图，无需手动切换；3D 点选要素看 InfoBox 高度是否随属性条目数变化（少则贴合、多则封顶 60vh 并内部滚动）；导出 2D 与 3D 的建筑图层各一份 CSV/KML，确认 `height_m`/`floors` 等字段在列头或 ExtendedData 中；把导出的 CSV 与 TXT 重新拖入导入区，应能生成同名图层且属性完整 |

#### 遗留

- 点要素（billboard）与线要素共用同一色：一色到底便于识别批次，但同批次内点线面无法再按类型分色；如需分色另开。
- 贴地服务（`terrainClampService`）对 polygon 设 `heightReference=CLAMP_TO_GROUND`，与 `extrudedHeight` 的共存行为未在本次验证；若实机发现建筑未拉伸，属既有的贴地/拉伸交互问题，另开处理。

---

#### ⑦ 四格式平铺改子菜单

| 文件 | 改动 |
|---|---|
| `layer-tree/protocol.ts` | 新增容器命令 key `EXPORT_SUBMENU` / `BATCH_EXPORT_SUBMENU` |
| `layer-tree/menu/contextMenu.ts` | 新增 `EXPORT_FORMAT_SPECS`（格式 → 能力开关 → 图层/批量命令 key，两处共用一份）+ `buildExportSubmenuChildren()`；图层编辑区 4 项 → 1 个「导出数据」+ 4 子项；批量区 4 项 → 1 个「批量导出数据 (n)」+ 4 子项 |
| `layer-tree/components/TOCTreeItem.vue` | 新增分组项渲染分支（父项 + `ChevronRight` 旋转 + `aria-expanded`）、`openSubmenuKey` 单展开态、`toggleSubmenu()` 及其视口补偿 |
| `layer-tree/menu/commandDispatcher.ts` | 容器 key 在 `export-` / `batch-export-` 前缀判定**之前**返回空事件 |

**为何选就地展开（手风琴）而非右侧浮层**：菜单容器是 `overflow-y: auto` 的滚动区（V3.6.45 为移动端可达性所加），绝对定位浮层会被裁切；触屏无 hover，浮层触发不成立。手风琴复用容器既有 `max-height` / 44px 触屏规则，桌面与真机行为一致。

**必须拦截容器 key**：`export-submenu` 命中 `startsWith('export-')`、`batch-export-submenu` 命中 `startsWith('batch-export-')`，若走到分发尾部会被 `resolveTocExportFormatFromCommand` 兜底成 **csv**——表现为「点一下分组标题就静默导出了 CSV」。

#### ⑧ 展开后的视口补偿

展开使菜单变高：`nextTick` 内重跑 `normalizeMenuPosition()` 重新贴边，再由 `ensureSubmenuVisible()` **只调菜单自身 `scrollTop`** 把新增子项滚入可视区（不用 `scrollIntoView`，避免连带滚动页面）。打开与关闭菜单均重置 `openSubmenuKey`，防止上次展开态把菜单撑高。

> **文案同步**：`locales/zh-CN.ts` / `en-US.ts` 的「复制坐标失败」提示改为指向「导出数据 → CSV」——旧提示引用的「导出坐标」已不是菜单项名。

> 导出实现、命令 key、文件名与内容均未改动——子项沿用改造前的 `export-csv/txt/geojson/kml` 与 `batch-export-*`，仅入口层级变化。详见[日志](../LLM_record/26-11/2026-11-13/2026-11-13-toc-export-submenu.md)。

#### ⑨ 暂存区 JS→TS 与超长文件拆分（本批统一整理）

**约束**：库/逻辑文件单文件不超过 500 行；暂存区 JS 一律转 TS。据此处理 26 个暂存文件中的 17 个 js/ts。

| 处理 | 文件（拆分后） | 说明 |
|---|---|---|
| 重命名 .js→.ts | `layer-tree/{protocol,menu/contextMenu,menu/commandDispatcher,actions/layerExportService}`、`data-import/{dataDispatcher,vectorUtils}`、`cesium/.../loaders/{geojsonLoader,shpLoader,utils}`、`core/useCesiumInfoBoxTheme`、`ol/.../useLayerDataImport`、`cesium/.../useCesiumDataImport` | 补齐显式 `.js` 导入后缀；对外导出签名不变 |
| 拆分（原 501 行） | `actions/exportFormatting.ts` + `layerExportService.ts` | 纯格式化/下载函数下沉，服务只保留图层定位与格式分支 |
| 拆分（原 904 行） | `dataImport/{gltfReposition,rasterHeightMesh,dataSourceLifecycle,dataSourceOps}.ts` + `useCesiumDataImport.ts` | 工厂注入闭包依赖，主入口只留状态、地形监听与格式分派 |
| 拆分（原 1772 行） | `ol/data-import/raster/{rasterSamplers,rasterLayerFactory,nonGeorefTiffLayer}.ts`、`ol/data-import/vector/{kmlTextHelpers,vectorImportPipeline}.ts` + `useLayerDataImport.ts` | 栅格采样/图层构造/TIFF 兜底/KML 预处理/矢量管线分离；`activeOverrideCrs`、`importInFlight` 仍由主入口独占 |
| 拆分（原 2396/2179 行） | `locales/zh-CN.ts` + `locales/zh-CN/*.ts`（8 片）、`locales/en-US.ts` + `locales/en-US/*.ts`（8 片） | 按命名空间分片，入口仅做合并；AST 切分，键路径零改动 |

**等价性**：新旧语言包经 esbuild 打包后逐键比对——键集合、值、层级一致（仅键顺序变化）；拆分类模块用 `tsc --noEmit` 捕获漏注入的闭包变量，生产构建通过。详见[日志](../LLM_record/26-11/2026-11-13/2026-11-13-js-ts-refactor-and-500line-split.md)。

#### ⑩ 全项目超长逻辑库按职责拆分（>600 行）

**口径**：单文件 ≤600 行且职责单一不动；>600 行且混有多种职责才拆，拆分产物应各自可独立描述与复用（一般 150~600 行）。**不为凑行数制造几十行的碎片**——早期两处「500+24/32」的拆法已回退。

| 原文件 | 行数 | 拆分结果 |
|---|---|---|
| `common/basemap/wmsService.js` | 993 | `wmsService.ts`(147，编排+缓存) + `wms/arcgisRest.ts`(415) + `wms/capabilities.ts`(237) + `wms/urlDetect.ts`(125) + `wms/transport.ts`(114) + `wms/types.ts`(58) + `wms/geoBbox.ts`(47) |
| `ol/basemap/constants/basemapConfig.ts` | 1960 | `basemapCore.ts`(172) + `definitions/group-1..4.ts`(453/447/444/395) + 入口聚合(129) |
| `common/url-state/crypto.js` | 531 | `crypto.ts`(9，显式 re-export 8 个公开函数) + `codec/positions.ts`(296) + `codec/cesiumPose.ts`(280) |
| `cesium/…/dataImport/dataSourceDisplay.js` | 519 | `dataSourceDisplay.ts`(293) + `display/vectorColorScaling.ts`(233) |
| `locales/core.js` | 572 | `core/zh-CN.ts`(290) + `core/en-US.ts`(285) + `core/index.ts`(12) |
| `common/command-bus/GISCommander.js` | 513 | 单文件 519 行（私有逻辑不外移） |
| `cesium/…/draw/useCesiumRouteRendering.js` | 511 | 单文件 514 行（同上） |
| `common/weather/composables/useWeatherCharts.js` | 886 | `useWeatherCharts.ts`(122，装配) + `charts/runtime.ts`(267) + `charts/windChart.ts`(252) + `charts/layoutMetrics.ts`(214) + `charts/trendChart.ts`(171) |
| `ol/layer/composables/useLayerMetadataNormalization.js` | 870 | `useLayerMetadataNormalization.ts`(48，入口) + `metadata/{htmlAttributes 254, featureRecords 232, layerSnapshot 147, valueUtils 135, geometry 119}` |
| `cesium/composables/toolModules/useCesiumToolModules.js` | 812 | `useCesiumToolModules.ts`(238，装配+路由) + `advancedControllers.ts`(398) + `fxState.ts`(352) |
| `common/chat/composables/useChatAgentConfig.js` | 776 | `useChatAgentConfig.ts`(46，装配) + `agentConfig/{personalConfig 355, routing 198, configState 151, llmCall 134}` |
| `common/data-import/parsers/tdtVectorFetcher.js` | 800 | `tdtVectorFetcher.ts`(29，入口) + `tdt/{tileMath 58, pbf 391, decode 250, fetch 86}` |
| `common/data-import/parsers/tdtVectorTopology.js` | 789 | `tdtVectorTopology.ts`(26，入口) + `tdt/topology/{builders 346, rings 222, geometry 142, props 56}` |
| `cesium/modules/planar-route/utils/wayLineCalc.ts` | 840 | `wayLineCalc.ts`(84，入口) + `wayLine/{scan 343, path 256, geometry 221}` |
| `cesium/modules/planar-route/utils/planarKmzExport.ts` | 746 | `planarKmzExport.ts`(44，入口) + `kmz/{document 493, routeData 222, types 52}` |
| `cesium/modules/planar-route/planarRouteController.ts` | 1163 | `planarRouteController.ts`(736，壳) + `composables/usePolygonAreaEditor.ts`(280) + `utils/planarRoutePlanner.ts`(209) + `utils/planarRouteKmzIO.ts`(188) |
| `cesium/modules/planar-route/utils/planarKmzImport.ts` | 693 | `planarKmzImport.ts`(579) + `utils/kmz/xml.ts`(125，XML 导航原语) |
| `cesium/modules/player-controller/playerController.ts` | 867 | `playerController.ts`(773) + `systems/DebugColliderSystem.ts`(144，碰撞线框三件套) |
| `cesium/modules/player-controller/systems/PhysicsSystem.ts` | 775 | `PhysicsSystem.ts`(644) + `systems/physicsDebugGeometry.ts`(157，调试几何纯函数) |
| `common/data-import/parsers/shpParser.ts` | 694 | `shpParser.ts`(292) + `shp/{datasets 91, encoding 97, geoValidation 120, dbfAttributes 98}` |
| `common/chat/agent/mapCommandAdapters.js` | 674 | **JS→TS**：`mapCommandAdapters.ts`(9，re-export 入口) + `mapCommand/{shared 249, olAdapter 276, cesiumAdapter 347}`（校验函数运行时对拍 ALL EQUAL） |
| `common/map-view/useUserLocation.js` | 671 | **JS→TS**：`useUserLocation.ts`(570) + `userLocationMath.ts`(171，定位纯函数) |
| `ol/search/composables/useMapSearchAndCoordinateInput.js` | 654 | **JS→TS**：`useMapSearchAndCoordinateInput.ts`(628) + `aoiFeatureHelpers.ts`(59) |
| `ol/stores/useAttrStore.ts` | 718 | `useAttrStore.ts`(409，Pinia 状态) + `attrStoreHelpers.ts`(303，类型+几何范围/签名/字段配置/行构建纯函数) |
| `cesium/modules/shallow-water/composables/useShallowWater.js` | 695 | **JS→TS**：`useShallowWater.ts`(609) + `lightning.ts`(173，闪电子系统类：闪络几何/节奏/曝光脉冲) |
| `ol/composables/useMapState.js` | 1186 | **JS→TS**：`useMapState.ts`(910，URL 同步/图层切换/视图动画编排) + `useMapStateHelpers.ts`(100) + `useMapDecorations.ts`(242，经纬网+中心点) |
| `common/compass/services/CompassManager.ts` | 1245 | `CompassManager.ts`(663，生命周期/事件/URL 同步薄壳) + `compassDrawUtils.ts`(182) + `compassCanvasStyle.ts`(440，原生 Canvas 渲染样式) |
| `cesium/modules/route-fly/firstPersonFlyController.js` | 1067 | **JS→TS**：`firstPersonFlyController.ts`(1045，类字段收拢声明) + `routeSerialize.ts`(98，KML 构建/JSON・KML 解析纯函数) |
| `cesium/modules/cloud/lib/CloudShadowPass.js` | 1095 | **JS→TS**：`CloudShadowPass.ts`(997) + `shadowMath.ts`(211，正交相机/矩阵求逆/测地偏移等 9 个纯数学函数) |
| `cesium/…/AtmosphereFromThreeGeospatial/AtmospherePostProcess.js` | 1071 | **JS→TS**：`AtmospherePostProcess.ts`(576) + `atmosphereShaders.ts`(551，GLSL 组装层：BSM 采样/丁达尔/Bruneton 拼接) |
| `cesium/composables/draw/useCesiumDrawMeasure.js` | 1423 | **JS→TS**：`useCesiumDrawMeasure.ts`(1137，三态状态机/句柄表/顶点编辑) + `drawMeasureCalc.ts`(354，测地线/面积/载荷组装工厂，测量开关 getter 注入) |
| `cesium/composables/dataImport/loaders/tilesetLoader.js` | 1665 | **JS→TS**：`tilesetLoader.ts`(627，加载入口+样例+目录 fallback) + `tileset/{tilesetPath 111, tilesetTerrainFit 747, tilesetMaterial 212}`（fit/refit 经入口再导出，对外契约不变） |
| `cesium/modules/fluid-simulation/fluidRuntime.js` | 1721 | **JS→TS**：`fluidRuntime.ts`(1089，闭包工厂内 FluidRenderer/CustomPrimitive/RenderUtil/高度偏移矩阵) + `fluid/fluidShaders.ts`(491，Command+BufferA-D+renderShaderSource 纯 GLSL) + `fluid/atmosphereShader.ts`(191，大气雾片元源)；着色器串零插值、字节级搬迁 |
| `cesium/modules/cloud/lib/ThreeGeospatialPipeline.js` | 2156 | **JS→TS**：`ThreeGeospatialPipeline.ts`(1397，管线类 48 字段收拢；BSM/TAA 因 uniform 写入顺序红线有意保留类内) + `cloudFragmentShader.ts`(820，Bruneton 集成片元源 + WebGL 编译工具) |
| `cesium/composables/layers/useCesiumLayers.js` | 2328 | **JS→TS**：`useCesiumLayers.ts`(938，底图/在线服务/装配编排，返回面 22 键零变化) + `i3sWebMercator.ts`(252) + `terrainManager.ts`(272) + `customIonLayer.ts`(637) + `overlayTilesets.ts`(243) + `tdtOverlays.ts`(150) + `arcgisIdentify.ts`(191)；新旧 esbuild 打包 API 对拍 **ALL EQUAL** |
| 560~640 判断区间 7 件（逐个判定） | 624/622/614/595/576/574/560 | **全部职责单一，只 JS→TS 不拆**：`usePlayerController.ts`、`cloudModule.ts`、`kmlStyleParser.ts`、`useCesiumCameraEnhanced.ts`、`useWeatherData.ts`、`useLayerControlHandlers.ts`、`useMarkdownRenderer.ts`（签名注解/类字段收拢/元组断言，零逻辑改动） |

**等价性做法**：可运行的新旧实现各自打包后跑同一组用例逐字符比对（`wmsService` 的 11 个导出符号与全部分支输出一致；`crypto` 的位置/罗盘/相机/位姿编解码一致；语言包逐键一致；`mapCommandAdapters` 校验函数逐参数一致；`useCesiumLayers` 的 22 键返回面 + 10 项初始值 + 6 项行为探针一致）；XML/DOM 类无法在 Node 运行的部分，用「原函数逐行覆盖检查」确认逻辑行零丢失（`wmsService` 45 个函数仅签名行与类型标注差异；`planarRouteController`/`shpParser` 的未命中行全部是补 `export` 前缀的声明行）。


### V3.6.44 (2026-11-11) — 修复天地图 MVT 矢量底图切换无法渲染缺陷（OpenLayers 2D 引擎）

> **一句话**：彻底解决从其他底图动态切换至天地图 MVT 矢量底图时无法渲染的缺陷（刷新正常、切换白屏）。引导期按 `serviceType === 'vector-tile'` 原生实例化 `VectorTileLayer`，消除类型错配与图层置换开销；同时修复图层置换闭包变量未同步导致的可见性丢失与层叠错乱。详见维护日志 [`Docs/LLM_record/26-11/2026-11-11/2026-11-11-fix-mvt-basemap-switch.md`](../LLM_record/26-11/2026-11-11/2026-11-11-fix-mvt-basemap-switch.md)。

- **底图引导期原生矢量类型匹配**：
  - `useBasemapLayerBootstrap.js`：对不可见底图初始化时，依据 `config.serviceType === 'vector-tile'` 直接创建 `VectorTileLayer`（挂载 `styleUrl` 配置），避免因 `source=null` 错误回退为普通 `TileLayer` 占位，消除后续切换时的图层跨类型强制置换开销。
- **图层状态管理与实例引用同步**：
  - `useMapState.js`：在 `refreshLayerInstances` 中，`ensureLayerSourceById` 执行后立即将循环引用 `layer` 重同步为最新实例；修复此前因局部闭包变量指向已被从 Map 中注销的旧 `TileLayer`，导致新建的 `VectorTileLayer` 遗留 `visible=false` 且 zIndex/opacity 未生效的缺陷。
- **图层工厂挂载能力加固**：
  - `basemapLayerFactory.js`：`applyBasemapSourceToLayer` 支持可选透传 `visible`、`zIndex`、`opacity`，并在同类型轻量重设源（`setSource`）时，对存在 `styleUrl` 的矢量源自动触发 `applyVectorTileServerStyleAsync` 样式编译。

### V3.6.43 (2026-11-10) — 天地图标准 MVT 矢量底图接入（OpenLayers 2D 引擎）

> **一句话**：在 OpenLayers 2D 底图系统中正式接入天地图标准 OGC/Mapbox MVT 矢量瓦片，集成 `ol-mapbox-style` 渲染全部 529 个 Mapbox GL 图层（含背景色、线面与符号避让），提供高保真矢量底衬与高清注记叠加。详见维护日志 [`Docs/LLM_record/26-11/2026-11-10/2026-11-10-tianditu-mvt-openlayers.md`](../LLM_record/26-11/2026-11-10/2026-11-10-tianditu-mvt-openlayers.md)。

- **SSOT 底图配置与预设**：
  - `basemapConfig.ts`：在矢量分组新增 `vector_tianditu_mvt` 定义，绑定标准 MVT 切片端点 `https://vpn.negiao.cn/tdt-mvt/mvt/{z}/{x}/{y}` 与样式表 `https://vpn.negiao.cn/tdt-mvt/style.json`；
  - `basemapPresets.ts`：在「天地图系列」追加 `vector_tianditu_mvt_preset`（`stack: ['vector_tianditu_mvt', 'label_tianditu_vector']`），实现矢量底衬 + 官方中文注记组合。
- **图层工厂与全量样式渲染**：
  - `basemapLayerFactory.js`：`createVectorTileBasemapLayer` 开启 `declutter: true` 启用注记符号避让，支持透传显式 `styleUrl`；
  - `vectorTileStyleAdapter.js`：引入 `ol-mapbox-style`，优先提取 `background` 图层颜色刷上海蓝色背景（消除镂空透明），全量编译 529 个图层样式；异常时安全降级至内置通用几何样式；
  - `basemapProviderFactory.ts`：在 Cesium 侧建立 `CESIUM_SOURCE_FALLBACK_MAP` 智能映射，遇到 `vector_tianditu_mvt` 时平滑回退至经典天地图栅格矢量（`vector_tianditu` + `label_tianditu`），保证三维地球无报错白屏。

### V3.6.42 (2026-11-05) — 天地图矢量抓取清单扩至 20 层 + 图层语义修正

> **一句话**：官方样式审计（487 样式层 → 73 源层，9 城 z4~z18 实测）完成后，把前端天地图图层字典由 12 码扩到 20 码（与 CLI `tdt_vector_fetch.mjs` 的 `DEFAULT_LAYERS` 严格对齐），补齐 8 类图斑与对应拓扑分派，并修正 5 条被实测推翻的旧语义。

#### 背景

前端 `tdtVectorLayers.js` 仍是初版 12 码，且语义停留在旧逆向结论：

| 旧描述 | 实测结论 |
|---|---|
| `AP` 区级行政区划面 | 4 城 × z12~17 面积中位 **0.7~3 公顷**（区级为 10~500 km²，差 3~4 个量级），是街区/地块单元 |
| `BI` 的 `B1` 区划码 | POI 分类码（6 位），官方样式按 B1 分支配图标（1701xx 医院 / 150101 银行 / 1900xx 政府） |
| `CK` 土地利用/绿地面 | 绿地/植被覆盖面（样式填 `#CEEAD6`），`S8` 按图层分表，与 BM 数值可重叠但语义不同 |
| `BV` 行政区画面 | 国/省/市多级混装，低 zoom 含 `JAPAN/CHINA/KOREA` 等外国面 |
| `AA` 的 `A6` | 数据生产批次码（北京道路=440300/440100，全国建筑恒 3103xx），**不是行政区** |

同时 `BA/AN/AR/AW/AF/CA/BN/AX` 八层在面板上无法勾选。

#### 改动

| 文件 | 改动 |
|---|---|
| `frontend/src/domains/common/data-import/parsers/tdtVectorLayers.js` | `ALL_TDT_VECTOR_LAYERS` 12 → 20（顺序同 CLI `DEFAULT_LAYERS`）；补 8 条 `TDT_VECTOR_LAYER_META`；修正 `AP/BI/CK/BM/BV/AA/CE` 的 label/desc/keys；「全部图层（N 层）」改为按数组长度计算 |
| `frontend/src/domains/common/data-import/parsers/tdtVectorTopology.js` | 点层分派 `BI/AD/respt` → `BI/AD/respt/AF/CA/BN/AX`；面层直出 `BV` → `BV/AR`；`topoPoints` 新增 AF/BN/AX 去重键（名称+坐标，防重名误合） |
| `frontend/src/domains/common/data-import/components/TencentBuildingPanel.vue` | 两处「12 层」注释改为按字典动态表述（不影响运行） |

> 只改字典不改拓扑分派 = 勾了也出不了数据（新点层会被 `topoLines` 的 `type!==1` 丢弃，`AR` 多边形同理），因此两文件必须同改。

#### 验证

| 项 | 结果 |
|---|---|
| 字典模块 | 20 层 / 21 个选项（含 all）/ 元数据无缺 / `normalizeTdtLayerSelection('all')`=20、`('ba,af')`→`BA,AF` |
| 拓扑合成用例 | `AF/BN/AX` → `Point`、`AR` → `Polygon`、`BA` → `LineString`，`_tile` 正常落属性 |
| 门禁 | `CheckStructureTree.py` 526/526（漏登记 0、幽灵条目 0）；`CheckConfigRegistry.py` 全通过 |
| 待用户实机 | 面板天地图 tab 勾选新层跑一次抓取，确认 `layerStats` 出现对应层且几何类型正确 |

#### 提交前整合（2026-11-07）

> 暂存区 8 个文件经独立 code review：字典 20/20 元数据齐备、`normalizeTdtLayerSelection` 与 21 个选项正常；拓扑合成用例 `AF/CA/BN/AX→Point`、`AR→Polygon`、`BA→LineString` 全部通过；ESLint 0 problems、`CheckStructureTree` 526/526、`CheckConfigRegistry` 全绿。
> 同时按用户指令把全仓历史整合条目、规范与代码注释中记述的**曾用中间版本号**统一归并为 `V3.6.42`，并同步 `Docs/README_EN.md` 的版本声明与演进表（原停 V3.6.33）。详见维护日志 `Docs/LLM_record/26-11/2026-11-07/2026-11-07-v3.6.42-stage-review-merge.md`。

#### 遗留

- 前端 `topoTdtVectorLayers` 的 `CE/AP` 仍只输出 `height_m/floors/A6/name`（未透传 `Z5/I8` 等原始键），与 CLI 已修的全量透传不一致 —— 已记入 `Docs/TODO/bugfix-optimization-plan.md`。
- 面板可选集为 20 码默认集；如需低 zoom 基线层（`CC` 国道省道等），需另加分组 UI，不在本次范围。

---

### V3.6.41 (2026-11-05) — 过渡首次卡顿修复（预取 + 门控）｜MineMap 注记图层 + 图新 token 轮换

> **一句话**：`startViewTransition` 的回调期间浏览器冻结旧快照，而首次点击时回调内要先等「路由守卫的会话校验」和「注册页 36 KB JS + 35.6 KB CSS 的惰性 chunk」。把这两项挪到点击之前，并在未就绪时优雅降级为普通跳转。

#### 根因

| 回调内的串行依赖 | 说明 |
|---|---|
| 会话校验 | `router/index.js:181` 的 `await authStore.ensureValidSession()`；已登录用户会 `import('@/api/backend/auth')` + `GET /api/auth/me`。落地页从不触发该校验，首次导航必然现取 |
| 注册页 chunk | `router/index.js:6` 的惰性 import；构建产物 36 KB JS（gzip 9.87 KB）+ 35.6 KB CSS（gzip 6.67 KB），点击时才取、才解析 |

两条依赖都在被冻结的那一帧里等待，所以"第一次卡、第二次不卡"——第二次 chunk 已进模块缓存、`validatedToken` 已置位。

#### 修法（三层）

| 层 | 实现 |
|---|---|
| **A 空闲预取** | 新增 `composables/useRoutePrefetch.ts`：落地页 `onMounted` → `armRegisterPrefetch()`，在 `requestIdleCallback`（3s 超时兜底）里预取 chunk；卸载时取消。**不做会话校验**，避免落地页出现鉴权副作用 |
| **B 意图预取** | 三个入口绑定 `pointerenter` / `focusin` / `touchstart.passive` → `prefetchRegisterRoute({ withSession: true })`，顺带完成会话校验 |
| **C 就绪门控** | `useViewTransitionNavigation` 新增 `ready?: () => boolean`；未就绪时**不启动过渡**，直接 `router.push`——宁可这次没有动画，也不给冻结帧 |

就绪判据：`chunkReady && (!getAuthToken() || sessionChecked)`（游客只差 chunk）。

#### 边界

- `navigator.connection.saveData` 为真时完全不预取；
- 预取失败静默，不标记就绪，下次触发重试；
- 移动端 `touchstart → click` 只有约 100ms，首次点击通常走降级（无形变但不卡）。

#### 验证（Agent 已执行）

ESLint 0 problems；`tsc --noEmit` 本模块无报错；`vite build` 通过且 `RegisterView` 仍为独立 chunk（未被拉进入口）；浏览器实测：落地页空闲后确实发出 `RegisterView.vue` 及其 scoped CSS 请求；`isRegisterRouteReady()` 初始 `false`、预取后 `true`；点击后 `startViewTransition` 调用 1 次且正常进入 `#/register`。门控的"未就绪"分支依据静态审查（本地模块解析过快，未构造出该运行时态）。

#### 同版并入：MineMap 注记图层 + 图新 token 轮换

> 同一暂存批次里的另一项改动（日志：[2026-11-03-minedata-label-basemap.md](../LLM_record/26-11/2026-11-03/2026-11-03-minedata-label-basemap.md)），按用户「合并为版本 3.6.41」指令并入本版本。

| 项 | 内容 |
|---|---|
| 新增图层 | `label_minedata`（MineMap / 四维图新标准标注）。实测 z≤18（z≥19 返回 404）；同网格与「经 gcj2wgs 重采样的高德注记」比对，杭州站东向差约 25 px（z13 ≈ 480 m），判定为 **GCJ-02 加偏源**，故走 `gcj2wgsProxyUrl` 逐瓦片纠偏（`url` 与 `createSource` 两处同改） |
| 新增预设 | `label_minedata_preset`，**追加在 `BASEMAP_PRESETS` 末尾**——`?l=` 是 1-based 索引契约，插在中间会改变既有预设编号、破坏已分享链接 |
| token 轮换 | 图新（GeovisEarth）`cia` / `img` / `vec` 三个图层的 token 同步替换，全仓无旧值残留 |
| 代码复查修正 | 该注记图层原先漏了 `withSkipHighResTile(...)`，与其他注记图层（`amap_label` / `tianditu_ibo_w` / 图新 `cia`）不一致；已补齐，避免非整数 zoom 时注记取上层瓦片、文字被缩小 |

#### 遗留

1. 空闲预取会多下载约 16.5 KB（gzip），已用 `saveData` 跳过省流用户；
2. 意图预取中的会话校验失败会清理本地会话——本就是点击时的结果，只是提前到 hover；
3. 新增到 `/register` 的入口需同样接 `warmRegisterOnIntent`。

### V3.6.40 (2026-11-02 ~ 11-03 整合发布) — iOS 装饰层黑块修复 + 首屏交互升级 + 安全/质量收口

> **整合说明**：V3.6.39 之后的多轮未提交改动按 Force_command §5 整合为单一版本发布，不再占用中间版本号。分期细节见 `Docs/LLM_record/26-11/2026-11-02/` 与 `26-11/2026-11-03/` 三份日志。
> **一句话**：黑块根因是环上的**公转点**——「整块透明 + 圆形裁剪 + 绕圆心自转」的纯装饰层被 iOS WebKit 整块栅格化成黑色；手机 ≤768px 隐藏、iPad 按能力判据隐藏、桌面公转照旧。同批收口：首屏悬停加速与跨页形变、下载失败提示退化、管理端密钥框自动填充、ESLint 存量 30 条、失效图源/字体残留、底图下载节点假成功。

#### 1. iOS 首屏黑块：真机二分与修法（核心）

| # | 变量 | 结果 |
|---|---|---|
| 1 | 换图源（WebP → 量化 PNG） | 仍黑 |
| 2 | 换承载（伪元素背景 → `<img>`） | 仍黑 |
| 3 | 去掉 `opacity` | 仍黑 |
| 4 | 移动端只留一张 PNG | 仍黑 |
| 5 | 移动端单张 PNG 静止 | 仍黑 |
| 6 | 三张 PNG 恢复旋转 + 环线置透明 | **正常** |
| 7 | 加回 `1px dashed` 环线 | **正常** |
| 8 | 加回两个公转点 | **又黑** ← 锁定 |
| 9 | 点从 `::after` 拆成兄弟节点（只留一层旋转） | **仍黑** |

前五项动的都是"只带一层旋转"的图层，所以怎么改都没用；第 6、7 项证明环的 transform 与边框绘制都无害；第 9 项说明关键不在层数，而在「整块透明 + 圆角裁剪 + 绕圆心旋转」这类图层结构本身。

**修法：仅移动端隐藏** —— ≤768px 下 `.hero-bg__ring--outer::after` / `--mid::after { display: none }`（该层不参与渲染即不触发合成缺陷）；桌面两公转点与 69s / 62s 差速动画完全不变。顺带修掉外环纹样残留的 `--ring-dim-a: 0.15` 双值 `background-size`（恢复 `opacity: 0.85` + 单值）。文档沉淀：`Architecture/ios-safari-rendering-pitfalls.md`（新增，判据/9 次对照/排查手册）+ `dev-conventions.md` 强制规范第 16 条与「动效与合成约束」节。

#### 2. 认证页同构缺陷收口（iPad）

`.auth-decor__ring--outer::after` 与落地页黑块同构；认证页 ≤768px 整层关闭覆盖手机，**iPad（>768px）不走该分支**。新增 `@supports (-webkit-touch-callout: none)` 隐藏两点——判据经 caniuse/MDN 查证：该属性仅 iOS/iPadOS WebKit 解析，桌面 Safari 3.1–26.6 与 Chrome/Firefox 全部不支持，桌面零影响。真机二分实验 9 已证拆兄弟节点无效，故不走结构性改造；若 iPad 真机仍黑，按 dev-conventions 第 16 条升级为非旋转画法（SVG `stroke-dashoffset`）。同步订正 11-02 日志遗留节中与实验 9 矛盾的表述。

#### 3. 首屏交互升级（悬停加速 + 跨页形变 + 面板扫光）

| 项 | 实现 |
|---|---|
| 悬停加速 | 新增 `useSpinBoost.ts`：对已有 CSS 动画改 `playbackRate`（4× 起手、1.5/s 线性递增、16× 封顶、指数平滑跟随、页面隐藏归位），按动画名 `ring-spin` / `auth-orbit` 过滤。改 duration 会按「已过时间/新时长」重算进度导致跳帧，playbackRate 当前角度连续 |
| 跨页形变 | 新增 `useViewTransitionNavigation.ts`：`document.startViewTransition` 包 `router.push` + `nextTick`，装饰层挂同名 `hero-decor`、按钮→表单卡挂 `auth-card` 共享元素形变；不支持 / `prefers-reduced-motion` / Save-Data / `deviceMemory<4GB` / 2G / 低刷新率六类条件降级为普通跳转 |
| 面板扫光 | HomeView 展开 SidePanel 时放一次 `panel-sheen` 渐变扫光（560ms，`prefers-reduced-motion` 关闭）——面板宽度由 `sidePanelRatio` 异步驱动，整页快照会与之打架，故不用 View Transitions |

#### 4. 下载失败文案退化修复（blob 错误体解析）

文件下载走 `responseType: 'blob'`，失败体同样是 Blob，`api/download.js` 按 JSON 通道读 `resp.data.detail` 恒为 `undefined`，提示退化为 `Request failed with status code 4xx`。新增 `api/blobError.ts` 的 `readErrorPayload(data, status)`：JSON Blob → 读文本解析 `detail` / `detail_code`；非 JSON Blob → 取前 200 字符；普通 JSON → 同契约；异常退回状态码文案（只读不抛）。主站 `client.js` 与下载节点客户端共用同一实现，MIME 判定放宽到 `/json/i`（覆盖 `application/problem+json`）。

#### 5. 管理端密钥框自动填充硬化（安全）

`ApiKeysManagementPanel.vue` 的「默认 AI API Key」原为 `type="password"`：Chrome 密码管理器对 password 字段忽略 `autocomplete`，会把本 origin 保存的登录密码填入，管理员点「保存」即写进 L2 密钥表（V3.6.32 同源事故）。改为 `type="text"` + `-webkit-text-security: disc` 遮蔽，补齐 `autocomplete="off"` / `autocorrect` / `autocapitalize` / `spellcheck="false"` 与 `data-lpignore` / `data-1p-ignore` / `data-bwignore`，写法与 `TencentBuildingPanel.vue` 凭证框一致。

#### 6. ESLint 存量 30 条 → 0（19 文件）

ESLint 10.13.0 将 `no-useless-assignment` / `preserve-caught-error` 纳入 recommended，存量代码告警恒红。逐处确认后手工修复：23 条死初始化值删除（规则保证初始值从未被读，行为等价；`useSpatialAnalysis` 的 `featuresB` 初始值被真实读取故保留）；4 条新抛 Error 补 `cause`（含 `.catch()` 回调之后仍处外层 catch 作用域的一处）；解构未用参数 `backendBaseUrl: _backendBaseUrl` 保键名显式化；`if (Boolean(value))` → `if (value)`；`AdminControlPanel` 的 v-html 就地 disable（`highlightCell` 已转义 + 自产标签）。`eslint src` 此后可作 CI 棘轮基线（接入 workflow 属部署面，另行批准）。

#### 7. 无效产物清理与底图下载节点停用

- **`frontend/public/fontawesome/` 删除**（6 文件，-396 KB）：V3.6.35 自托管、回退 CDN 后零引用，但 `public/` 会被原样拷进 `dist/`；`index.html` 注释补记。
- **纹样图源合并为单张 PNG**：`d-bg2_1.webp` + `d-bg2_1-mobile.webp` → `d-bg2_1.png`（移动端加强版实测与桌面版字节一致），少一次请求与一条同断点 `@media` 覆盖；`index.html` 预加载同步改 PNG。
- **底图下载节点停用**：`deploy/.env` / `.env.local` 自 V3.6.28 配置的 `VITE_DOWNLOAD_SERVICE_URL=https://gis.negiao.cn:8443` 近期变为存活（health OK、任务可创建）但瓦片抓取永远拿不到结果，前端表现为「提交成功却永无数据」。清空配置回落至已删模块的 HF 后端，恢复「404 明确报错」；注释记录一键恢复方法。产物核对节点地址 0 命中。

#### 8. 文档纠错（三处）

- `Architecture/tile-rectify-system.md` §2：删除「天地图属 GCJ-02」失实描述——天地图发布 CGCS2000（与 WGS84 差异 < 1 m），直连 `t{0-7}.tianditu.gov.cn` 携带 `tk`，从未经 `gcj2wgs` 代理；补「代码对照」段。
- `Guide/handover.md` §8：tsc 存量错误结论更正为实测 0 错误。
- `Guide/frontend-structure.md`：登记 `blobError.ts` / `useSpinBoost.ts` / `useViewTransitionNavigation.ts`，纹样图源注释同步为 PNG 单图源。

#### 9. 新增底图标注源：MineMap 注记（GCJ-02 纠偏接入）

| 项 | 结论（实测） |
|---|---|
| 瓦片可用性 | z=5 / 13 / 18 均 200 + `image/png`；**z=19 / 20 返回 404** → `maxZoom: 18` |
| 坐标基准 | **GCJ-02 加偏**：同网格（z13/x6830/y3373）与「经 `gcj2wgs` 重采样到 WGS84 的高德注记」比对，共同地标「杭州站」横向差 ~25 px（≈480 m），与 GCJ 偏移量级/方向一致 → 与高德/腾讯/谷歌中国同样走逐瓦片纠偏 |
| 接入点 | `LAYER_SOURCE_DEFINITIONS` 新增 `label_minedata`（`category: 'label'`，自动进 LABEL z 分带、下载面板自动排除）+ `BASEMAP_PRESETS` **末尾**追加纯注记 preset（`?l=N` 为 1-based 索引契约，插中间会破坏已分享链接） |
| 回退路径 | 若实机确认源其实无偏，去掉 `basemapConfig.ts` 中两处 `gcj2wgsProxyUrl(...)` 包裹即可（注释已标注） |

#### 10. 验证（Agent 已执行）

`eslint src` **0 problems**（此前 30 条 / 23 文件）；`tsc --noEmit` 0 错误；`CheckStructureTree` 525:525；`CheckConfigRegistry` 7 项全通过；`npm run build` 成功，产物核对：`dist/fontawesome/` 不存在、`webkit-touch-callout` 规则进入认证页 CSS、`gis.negiao.cn:8443` 0 命中、纹样 PNG 预加载为 png。**待用户实机验证**：iPad Safari/Chrome 登录页（无金点、无黑块）、桌面三浏览器装饰回归、底图下载提交出现 404 明确报错、Landing→注册页形变过渡（支持的浏览器）。
#### ① CORS 白名单显式化

`app.py` 原在 `CORS_ALLOWED_ORIGINS` 为空时回退 `["*"]`，配合 `allow_credentials=True` 等于任意站点都能携带凭据调用接口。改为：空值 → 空列表（拒绝全部跨源，同源不受影响）并输出 warning；`deploy/.env` 显式登记 9 个前端来源（正式域名、GitHub Pages 全路径、CF Pages 与 Posit/HF Static 镜像），`.env.example` 与 `catalog.py` 描述同步。

**边界**：CORS 只约束浏览器，`curl` / Postman / 服务端脚本不受限，它不是鉴权。

#### ② 管理入口改由后端判定

`FloatingAccountPanel` 原用 `getAuthUser()`（sessionStorage 缓存）判定 `isAdmin`，该缓存可被用户手工改写，会出现「界面像管理员、接口全 403」的分裂状态。改为：

- `isAdmin` 读 `useAuthStore().user.role`——该值仅由 `/api/auth/me` 响应写入；
- 切换到管理页签前调用 `apiAdminOverview()` 探活，返回 **403** 即置 `adminDenied`、回退总览并提示；返回 **401** 交由全局拦截器跳登录；
- 身份变化（重新登录/切换账号）时重置 `adminDenied`，避免一次 403 永久锁死入口。

#### ③ 登录失败节流（新增 `auth/throttle.py`）

`/login` 原对管理员分支只做一次 `hmac.compare_digest`，无失败计数、无锁定；而 `admin` 用户名固定、`SUPER_USER` 为单一静态口令。新增进程内滑动窗口：

| 维度 | 阈值 | 锁定时长 | 说明 |
|---|---|---|---|
| 账号 | 5 次失败 / 60 秒 | 60 秒 | **主约束**，账号名无法伪造 |
| IP | 30 次失败 / 60 秒 | 60 秒 | 次级约束，压制单源撞库 |

超限返回 `429` + `Retry-After` + 业务码 `LOGIN_THROTTLED`；成功登录清空账号维度计数。四个阈值经 `LOGIN_THROTTLE_ACCOUNT_MAX_FAILURES` / `LOGIN_THROTTLE_IP_MAX_FAILURES` / `LOGIN_THROTTLE_WINDOW_SECONDS` / `LOGIN_THROTTLE_LOCK_SECONDS` 配置（启动时读取，改后需重启）。

### V3.6.39 (2026-11-02) — 鉴权加固：CORS 白名单、管理入口后端判定、登录失败节流（含文档整合）

> **一句话**：把「谁能看到管理入口」「谁能反复试密码」「哪些站点能调接口」三件事，从前端约定收回到服务端判定，并补一份鉴权链路架构文档。
>
> **整合说明**：本版合并同日迭代中的 4 个中间版本（曾用号已统一归并至 V3.6.42）为单一版本。中间两次围绕 `ut` 的改动（先移除、后新增 `utt`）**均已回滚**，最终 `ut` 与 V3.6.38 保持一致。

#### ① CORS 白名单显式化

**为何账号维度优先**：客户端 IP 取自 `X-Client-IP` / `X-Forwarded-For`，`curl -H "X-Client-IP: ..."` 即可逐次轮换；只按 IP 限流等于没有限流。

#### ④ 客户端 IP 提取加固

`_extract_client_ip` 新增 `_first_valid_ip`：非法值（垃圾串、`ip:port`、注入内容）直接丢弃并回退下一来源；函数注释明确它**不是信任边界**，鉴权与限流不得只依赖其结果。

#### ⑤ 新增架构文档

`Docs/Architecture/identity-auth-security.md`：登录时序图 + 逐请求鉴权分层图（2 张 Mermaid），信任边界表、管理员四条硬约束、9 项威胁的「控制 → 残留」对照、反爬强度评估（含 3 个已知缺口）。与 `account-system-ai-quota.md` 的边界：本文只讲链路与安全属性，角色与配额以该文为准。

#### ⑥ 传输层约束：线上仅 HTTPS，后端容器拒绝一切显式 http 请求

**文档**：`identity-auth-security.md` §7 把「传输层」拆为前端与后端两行，并补 §7.1 / §7.2——

- 301 只挡住第二次请求，首个明文请求仍可被劫持重定向、注入 JS 读取 `sessionStorage`，因此「只允许 HTTPS」必须配 HSTS 才算完整（CF 开启路径、`includeSubDomains` 波及面、HSTS 生效后本地 hosts 复现失效的预期副作用）；
- 后端容器内 uvicorn 只监听 `127.0.0.1:8000` 明文，无法自行提供 TLS，"禁止 HTTP"只能落成「拒绝声称自己不是 HTTPS 的请求」。

**代码**：`deploy/nginx.conf`

1. server 级新增 `if ($http_x_forwarded_proto ~* "^http$") { return 403; }`，覆盖全部 location（含静态资源）；不带该头的请求放行，容器内健康检查与同机调用不受影响；
2. 修正一处隐患：原 `proxy_set_header X-Forwarded-Proto $scheme` 会把该头**覆盖成恒为 `http`**（nginx 自身只监听明文），真实协议信息被抹掉；改为透传边缘下发的 `$http_x_forwarded_proto`。

已用容器校验配置：`docker run --rm ... nginx -t` → `syntax is ok` / `test is successful`。

#### ⑦ 落地页核心功能卡 hover：掠光（与技术栈卡区分）

`.feature-card` 此前只有「上浮 3px + 顶部渐变线 + 序号放大」。补扫光时不照搬技术栈卡，而是同一族的另一档节奏：

| | 技术栈卡 `.tech-layer::after` | 功能卡 `.feature-card::after` |
|---|---|---|
| 形态 | 从左侧填充并停留（`scaleX 0→1`） | 40% 宽的斜向掠光扫过即散 |
| 时长 | 0.8s，有终态 | 0.6s，结束后 `opacity: 0` |
| 理由 | 3 张大卡，承载「链路」叙事，节奏沉 | 11 张小卡，密度高，整片填充会笨重且雷同 |

调色板与角度（100deg、品牌 + 金）保持同源，并附 `prefers-reduced-motion` 降级。

#### ⑧ 按钮悬停加速背景旋转（停留越久越快）

首屏「立即体验 / GitHub 源码」与底部「开始使用」hover 时，背景同心环从 **4×** 起手，并按停留时长持续加速，**16× 封顶**（约 8 秒到顶）；移开后回落 1×。以 130s 的环为例：常速 130s/圈 → 起手 32s/圈 → 封顶 8s/圈。

实现要点（新增 `app/composables/useSpinBoost.ts`）：

- **改 `playbackRate` 而不是 `animation-duration`**：改时长会让浏览器按「已过时间 / 新时长」重算进度，元素瞬间跳到另一个角度（肉眼闪一下）；倍速只改推进速度，当前角度连续；
- **按钮与背景环是兄弟分支**，CSS `:hover` 跨不过去；且「越停越快」要按时间求值，纯 CSS 做不到；
- 速度模型：`target = min(16, 4 + 1.5 × 停留秒数)`，再用帧率无关的指数平滑跟随（`τ = 73ms`），保证起手不跳；
- `getAnimations({ subtree: true })` 按动画名 `ring-spin` 过滤，只影响环的旋转，不牵动网格漂移与光斑呼吸；
- `prefers-reduced-motion: reduce` 不介入；键盘 `focusin/focusout` 同样触发；
- 页面切到后台时强制归位，避免 rAF 被压到 1fps 后倍速卡在高位；
- **认证页复用**：「确认登录」按钮 hover/focus 时，通过 `boost` prop 驱动装饰层，加速**双轨 PNG 圆环**（`.auth-decor__ring--outer/mid/core` 的 `auth-orbit` 自转，90s/130s/180s 与 120s/150s/210s 两轨）；每轨三环必须同步提速，只提外环会把「综合圆环」撕开。

#### ⑨ 轨道环纹样改为单图源

`useRingPatternStyle` 原先维护「桌面版 + 移动端 alpha 加强版」两张图，并在注入样式里附带一条 `@media (max-width: 768px)` 覆盖。实测两张图字节完全一致（md5 相同），移动端分支只是把同一个 URL 又声明了一遍。

- 删除 `RING_PATTERN_MOBILE_FILE`、`breakpoint` 选项与注入样式的 `@media` 块；
- 注入结果由「1 条规则 + 1 条断点覆盖」降为 1 条规则（浏览器实测 `textContent` 只剩一条，无 `@media`）；
- 断点差异改由各页 SFC 的透明度分档与环边框承担，`LandingView` 的移动端注释同步改写。

#### ⑩ 三个入口的跨页形变（共享元素 Morph）

导航「登录」、首屏「立即体验」、底部「开始使用」统一接入 `document.startViewTransition`，两段形变叠加：

| 形变对象 | 旧 → 新 | 时长 |
|---|---|---|
| 装饰层 | `.hero-bg` → `.auth-decor`（同名 `hero-decor`） | 620ms |
| 表单卡 | **被点击的按钮** → 注册页 `.container`（同名 `auth-card`） | 组 680ms / 旧 220ms / 新 680ms |

- 按钮的 `view-transition-name` 在点击瞬间由脚本挂上、动画结束还原，三个入口因此都能作为形变起点，同页也不会出现重名；
- 旧快照（小按钮）要被放大数倍，220ms 就退场以免长时间显示糊图；新卡片淡入拉长到 680ms，读作「按钮化开成卡片」——这是 Web 上最接近 PPT Morph 的近似：浏览器只插值快照的位置与尺度，不会重排内容；
- 入场动画抑制：目标页读到 `sessionStorage` 标记后跳过 `.fade-in`，否则新快照是一张几乎透明的卡片；
- 三处入口由 `<router-link>` 改为 `<a href="#/register">`，保留中键与 ⌘/Ctrl 点击开新标签；
- **设备能力门控**：`canAnimateViewTransition()` 统一判断——不支持该 API / `prefers-reduced-motion` / `Save-Data` / `deviceMemory < 4` / 2G 及 slow-2g 网络 / `(update: slow)` 任一命中即不启动过渡，直接跳转，功能不受影响；
- 实测：三个入口分别点击，`startViewTransition` 各调用 1 次，`auth-card` 均正确落在被点元素上；目标页 `.container` 计算值为 `auth-card`，且未挂 `fade-in`。

#### ⑪ 侧栏展开扫光（Home）

折叠开关展开时，面板从左向右扫过一道品牌 + 金的水洗（560ms），与落地页卡片的 hover 掠光同一套语汇。

- 实现落在 `SidePanel.vue`：`.info-panel::after` + `.is-revealing` 触发 `panel-sheen`，只动 `transform/opacity`，不参与布局；`HomeView` 只负责置 `revealing` 并在 620ms 后复位；
- **没有用 View Transitions**：面板宽度由 `sidePanelRatio` 与懒加载共同驱动，尺寸会异步落定（实测点击后宽度滞留约 1s），整页快照会与这种延迟打架；CSS 扫光不依赖布局，稳定；
- `prefers-reduced-motion: reduce` 下不播放。

#### ⑫ 试错记录：为什么最终没有改 `ut`

| 尝试 | 结论 |
|---|---|
| 移除 `ut`（原 V3.6.39） | 误判。`ut` 是统计分组与人工排查的真实用途，删除等于砍掉观测手段 |
| 新增 `utt` = `sha256(令牌)[:12]` + 回查接口（原 V3.6.40） | 无效。统计上报的 URL 由客户端完全可控（`window.location` / 采集端均可构造），URL 内的任何标记都无法证明身份 |
| 最终 | `ut` 保持原样，仅在注释中标注「仅统计、不参与鉴权」；改由服务端会话与登录审计承担身份判断 |

> 完整日志：[Docs/LLM_record/26-11/2026-11-02/2026-11-02-v3.6.39-consolidated.md](../LLM_record/26-11/2026-11-02/2026-11-02-v3.6.39-consolidated.md)

### V3.6.38 (2026-11-01) — 整合发布：V3.6.38–V3.6.42 十三项改动合并为单一版本

> **一句话**：将 2026-11-01 当天零散提交的 13 个版本（V3.6.38–V3.6.42）整合为单一发布版本 V3.6.38，消除「一次小改动升一个版本号」带来的版本号通胀与日志碎片；功能与修复内容完全保留，仅统一版本号与发布叙事。原 12 份独立 `LLM_record` 日志合并为本文件 `Docs/LLM_record/26-11/2026-11-01/2026-11-01-v3.6.38-consolidated.md`。

#### ① 用户中心「数据管理」页容器查询适配（原 V3.6.38）
修复断点维度错配：`.account-panel` 宽度恒为 `min(430px, 96vw)` 与视口无关，适配规则却写在 `@media (max-width: 768px)` 里，桌面 1920px 下永不触发，导致导出 CSV / 下一页按钮被 `.card{overflow:hidden}` 裁掉且不可滚动。改为 `.admin-layout` 加 `container-type: inline-size` + `container-name: admin-panel`，换两级容器查询（≤640px 卡片头部竖排/双列降单列/工具栏三组竖排/页码独占末行；≤440px 页签 2×2 网格零滚动/内边距与行号列压缩/表格加密度），并用真实编译 CSS 三态截图验证 before→after。

#### ② Cesium TOC 动作补全 + 属性表复用 2D 组件（原 V3.6.39）
打通三维右键菜单「列得出、点了没反应」的三条寻址链路最后一跳：补 `commandDispatcher` 的 `layerId`（17 个 adapter 方法全部可达）、把 `cesium:*` 记录 id 补入 `availableLayerIds`（多选/批量菜单出现）、批量分支先于单节点前缀判定并按前缀拆分 2D/3D 下发。属性表面向：删除私有 `CesiumAttributeTableDialog.vue`，三维实体经新增 `cesiumAttrDataset.js` 转 `AttrLayerDataset` 注入统一 `attrStore`（列取并集、字段类型采样推断、逐实体 extent、5000 行上限），`useAttrStore` 新增 `externalDatasetIds` 豁免剪枝 + `setExternalDataset`/`dropExternalDataset` 生命周期回收；3D 下经 `readonly` prop 自然降级为只读（禁改值/删要素）。

#### ③ 透明度全类型覆盖 + 属性表定位回归 + Agent 404/502 可诊断（原 V3.6.40）
`OPACITY_SUPPORTED_TYPES` 补 `route`，受管记录 `supportsOpacity` 恒 true，适配器加路线分流，复用矢量类「原始色快照 × 系数」机制（路线基线不同直接赋值会逐次衰减），至此 12 种图层全可调透明度；属性表面板回归 `.map-wrapper` 内修正定位偏移（原压住左侧图层栏）；`/chat/completions` 改双候选端点兜底（404/405 自动重试 `/v1` 前缀）并带实际路径与 `AGENT_BASE_URL` 指引，网络层失败补异常类型与首行原因。

#### ④ Cesium 透明度滑杆「一动就卡死」根治（原 V3.6.41）
三处性能缺陷并发修复：3D Tiles 着色器重编译（主因，改 `u_alpha` uniform 零编译，仅跨半透明边界/换材质才重建并用 `WeakMap` 记录状态）+ store 整体换数组冗余（删 `records.value=[...records.value]` 并加 `if (record.opacity===clamped) return` 短路）+ 矢量类每帧全量遍历（叠 90ms 节流且定时器保证末值必达）。

#### ⑤ Agent「upstream returned empty content」自诊断 + 网关包装层解包（原 V3.6.42）
新增 `_unwrap_chat_envelope` 按 `data`/`result`/`response`/`output` 递归剥离最多 3 层网关包装（含 tool_calls 路径，否则工具调用也被误判为空）；新增 `describe_empty_upstream` 回显 `choices` 数、`finish_reason`、`content` 类型/长度、`reasoning_content` 长度、`completion_tokens`、顶层键，并给五种典型成因（`length`/`content_filter`/空 choices/仅 reasoning/缺 message.content）可执行提示。三处调用点接入，6 组真实样本验证。

#### ⑥ AI 对话面板三处 UI 重排（原 V3.6.42）
状态条由 3~5 行「标签:值」纵向堆叠改为一行横向 pill 组（`flex-wrap`，信息项一一对应，长文案降级为 `title`）；消息区 `.chat-body-wrap` 统一底色、加顶部渐隐（仅 `scrollTop>4`）、稳住 `scrollbar-gutter`、留白 14→32px、Hero 首屏收回留白；输入栏 `footer-hint` 改常驻 13px + 默认透明、hover/聚焦淡入、移动端按钮 34→38px、字号 16px 规避 iOS 聚焦缩放。新增 `chat.readyShort`/`chat.notReadyShort` i18n 键。

#### ⑦ 状态条固定 3+2 分组 + 上游错误文案精简与 404 归因修正（原 V3.6.42）
状态条改显式两行 DOM（就绪/模式/模型 + 消耗/额度），分组由结构决定非排版巧合；404 误报修复：新增 `_extract_error_message` 兼容 OpenAI/NVIDIA/FastAPI/`errors[]`/纯字符串五形态（`detail` 优先于 `title`），且上游给了原文即以原文为准、仅取不到才疑路径；`{"detail":"Not Found"}` 同义反复识别为非回答回落路径提示；文案按场景 16~84 字符；404 已指向 model 时不再重试下一候选避免覆盖真因。

#### ⑧ POI 透明度失效 + 贴地图标被地形裁切 + 要素数量谎报 0（原 V3.6.42）
新增 `VECTOR_COLOR_DEFAULTS` 在属性缺失时按 Cesium 隐式默认色建快照后照常缩放（改「只失效改写的 5 个颜色键」避免越拖越淡）；新增 `raiseClampedBillboards` 仅对 `CLAMP_TO_GROUND` 广告牌设 `disableDepthTestDistance=Infinity` 解决斜视裁切；`featureCount` 由 `CesiumContainer` 从 `entities.values.length` 回填（无实体语义留 `undefined`、面板显示「—」）。

#### ⑨ 落地页「去边框化」重设计 + iOS 旋转遮罩黑块修复（原 V3.6.42）
导航栏重做（全条仅一颗实心登录钮，余无边框幽灵态，圆角统一 6px，首屏透明滚动后浮出玻璃底与发丝线）；中部锚点改 `grid-template-columns: minmax(0,1fr) auto minmax(0,1fr)` 真居中；品牌区去挤压、移动端收 Star 钮进全屏菜单；整页 `border:1px solid` 由 20→2 处；iOS 旋转遮罩黑块：`-webkit-mask` 图层禁参与 transform（徽牌改染色、光晕停自转）。

#### ⑩ 视觉设计纪律入宪（原 V3.6.42）
从落地页重设计提炼为项目级设计纪律：`Force_command.md` §3 新增 8 条视觉约束（去边框化三件套/单一强调源/一种强调手段/圆角 6·999 两档/有形状者不描边/次级按钮浮实对比/控件尺寸字重恒定/过渡禁 all）与 4 条布局渲染硬约束（精确居中 grid 模板、断点由内容实测、`-webkit-mask` 禁 transform、去描边后复查对比度），并明确表单/语义态描边为例外；细则落 `dev-conventions.md`。

#### ⑪ RegisterView 视觉语言重构（原 V3.6.42）
首个按 V3.6.42 纪律落地的页面：新增 `--shadow-rgb` 令牌；主卡片去描边改三层投影；`.mode-btn.active` 由实心绿块改 iOS 分段控件（全页只留提交钮一处实心绿）；次级按钮统一「白面+轻投影」；头像选中态改环状外扩阴影（几何零位移）；`transition:all` 7 处清零；保留表单/语义态描边例外。

#### ⑫ SidePanel 视觉重构 + 跨主题硬编码色板归位（原 V3.6.42）
修三类实质缺陷：主题色污染（蓝底/青色藏在绿主题、5 处硬编码绿、暖粉灰渐变起点全收敛 `--brand-*`）、对比度不达标（绿底绿字/手柄悬停/金银铜序号/小字 `--text-muted`→`--text-secondary`）、层级误用（折叠手柄 `z-index` 由 `--z-toast` 改回 `--z-float`）；样式侧 `.info-panel` 改双层冷调投影、`.news-logo` 去渐变文字、平台胶囊去描边、过渡清零。

#### ⑬ 视觉纪律 Phase 0 门禁 + 令牌 + TopBar 菜单重组织（原 V3.6.42）
量化 73 个 SFC 存量（`border:1px solid` 296 / `transition:all` 104 / 中性黑投影 137 / 渐变文字 7 / 硬编码 hex 993）；新增 `Scripts/CheckVisualDiscipline.py` 棘轮门禁（R1 `transition:all`、R2 `background-clip:text`、R3 `box-shadow` 裸 `rgba(0,0,0)`），基线存 `visual-discipline-baseline.json`；新增 `--shadow-float`/`--shadow-float-hover` 合成投影令牌；TopBar 菜单重组织为六分区（主操作/分析工具/路线规划/视图调试/常用地点/彩蛋），移除 `menu-divider`，新增 `sectionTools`/`sectionRoute`/`sectionView` i18n 键（顶栏导航/标题/账号按钮未动）。

> 整合说明：上述 ⑬ 项原为 13 个独立版本（V3.6.38–V3.6.42，同日 2026-11-01 零散提交）。本次整合仅统一版本号与发布叙事，功能/修复内容与各文件改动完全保留；逐版本原始记录见合并前的 12 份 `Docs/LLM_record/26-11/2026-11-01/2026-11-01-*.md`（已合并入 `2026-11-01-v3.6.38-consolidated.md`）。

### V3.6.37 (2026-11-01) — 单版本整合：HF 推送 LFS 字体修复 + 规范 §12 机器人 PR 处置 + 文档组织治理

> **整合说明**：本条由原三个独立编号（V3.6.37 / V3.6.38 / V3.6.39）合并而来。三段工作同属**一次未发布**的改动批次，按「每个 L2/L3 任务 +1 修订号」拆成三个只差数十分钟、且都未单独发布的版本，反而降低版本历史的可读性。合并后本条为 **V3.6.37**，下一版本自 V3.6.38 起。

> **为何不是三个号**：`Force_command.md` §5 的「+1 修订号」服务于「一次发布一个语义单元」。本次三段改动在同一天、同一批未推送改动内完成，对外只构成一次发布，拆号会让 CHANGELOG 出现三个无法对应任何线上版本的条目。

#### ① 修复 Hugging Face 推送被拒：字体二进制未走 LFS

> **背景**：V3.6.36 提交后，`deploy-frontend-to-hf` 在最后一步被 HF 拒收：
> `Your push was rejected because it contains binary files`，指名
> `fontawesome/webfonts/fa-brands-400.woff2` 与 `fa-solid-900.woff2`。
> 排查确认不是「这两个文件有问题」，而是**整类字体文件从未被 LFS 覆盖**：两个 HF 推送任务
> （`deploy-frontend-to-hf` → Space `NEGIAO/Web`；`sync-to-huggingface` → Space `NEGIAO/WebGIS`）
> 的 `git lfs track` 白名单是逐次踩坑补出来的（`.wasm`、`.gif` 均为事后追加），始终没有字体扩展名。

> **量化影响**：
> - 静态站任务：`frontend/dist` 内共 671 个二进制文件，其中 **64 个字体文件未被追踪**（24 `woff2` + 20 `woff` + 20 `ttf`，合计 1.3 MB）。
> - 全栈任务：`git archive` 出的 `deploy/backend/frontend` 中 **5 个 `woff2` 未被追踪**（`public/fontawesome/webfonts/` 4 个 + `src/assets/fonts/noto-serif-sc-700.woff2`）。
> - 远端只列出 2 个文件，是因为 HF 的 `Offending files` 只展示超阈值（约 100 KB）的样本；`fa-regular-400.woff2`（24 KB）与 KaTeX 字体（≤ 62 KB）同样不合规，只是未被列出——**按远端列表逐个补文件会漏**。

> **改动**：
> 1. `deploy-frontend-to-hf` 的 LFS 白名单补 `*.woff2` / `*.woff` / `*.ttf` / `*.otf` / `*.eot`，并注释说明「漏配会让整次 push 被拒，且远端只列样本文件」。
> 2. `sync-to-huggingface` 的 `Track large binaries with LFS` 同步补同一组扩展名。
> 3. 两个任务在 `git add` 之后、`git commit` 之前新增**二进制兜底校验**：`git diff --cached --numstat` 中仍为 `-` 的条目即「未经 LFS 转换的裸 blob」，打印文件名并以 `::error::` 失败。
>    判定依据是 LFS 的工作原理——`git add` 时 clean filter 会把匹配文件替换成 ASCII 指针，因此**仍被 git 判为二进制的必然没被 LFS 接管**。

> **为何不用 `git lfs migrate` / 改写历史**：两个 HF 仓库都是 CI 每次 `git init` 新建、`--force` 推送的临时仓库，不存在历史包袱；只需在源头补全追踪规则，下一次推送即全量覆盖。

> **验证**：
> - `yaml.safe_load` 解析通过，5 个 job 结构完整，两个任务内 `git lfs track` 与校验片段均已就位。
> - 用本机 `git-lfs 3.7.0` 在临时仓库做双场景回归：不加字体规则 → 校验命中并列出 2 个 `woff2`；加规则后 → 校验通过，索引内文件变为 `version https://git-lfs.github.com/spec/v1` 指针（`size 150124`）。
> - 覆盖率静态复核：job1 未覆盖二进制 **64 → 0**，job2 **5 → 0**。
> - 门禁：`CheckStructureTree.py` / `CheckConfigRegistry.py` 均通过（本次不涉及 `frontend/src` 与配置 key）。

> **完整记录**：[`2026-11-01-hf-binary-lfs-fonts.md`](../LLM_record/26-11/2026-11-01/2026-11-01-hf-binary-lfs-fonts.md)

#### ② 新增规范 §12：线上机器人 PR 处置（本地 GitHub CLI）

> **背景**：仓库的依赖升级由 Dependabot 自动开 PR（`.github/dependabot.yml` 仅保留 major，weekly；安全更新不受 schedule 约束，随时可能新增）。但 `Force_command.md` 全文只写了 §2.1「禁止 Git 写操作」，禁止清单是枚举式的（`commit` / `push` / `stash` / `reset` / `checkout --` / `rebase` / 改分支），**未显式覆盖 PR 合并**，也未定义「什么情况下可以合、由谁授权、合并后要不要升版本」。

> **问题（三处空白）**：
> 1. **权限灰区**：`gh pr merge` 会写远端 `main`，按字面不在 §2.1 枚举内，按精神应受管辖。Agent 可能各自解释，一次误操作即污染主干。
> 2. **判定标准缺失**：无客观准入条件，major 破坏性升级可能被当作补丁直接合并。
> 3. **版本/日志归属不明**：为一次依赖合并升版本号会污染版本历史语义（版本号应对应「本项目做了什么」），但不升又怕违规。
>
> **方案**：新增 §12「线上机器人 PR 处置（GitHub CLI）」，含 8 个小节——事实基线 / 权限三分 / 五步只读核查 / 合并准入六条件 / 授权与执行 / 版本号与日志归属 / 本节禁止事项 / 常见故障对照。

> **关键决策（均有实测依据，非推断）**：
> - **权限三分**：只读（`pr list` / `pr view` / `pr checks` / `pr diff` / `gh repo view` / `gh api` GET）随时可做；合并须**逐次显式授权**（用户说出「合并 #n」），授权不跨会话、不跨 PR 继承；`--auto` / `--admin` / `pr checkout` / `pr review` / `pr close` / `pr comment` / `gh api` 写方法**一律禁止**。
> - **`gh pr checkout` 判为禁止**的依据：它切换本地工作区分支，直接落在 §2.1「改分支」的禁止范围内。这一条是原规范未覆盖的缝隙。
> - **`--delete-branch` 必须显式给出**：实测 `gh repo view --json deleteBranchOnMerge` 返回 `false`，不带该旗标会导致 `dependabot/*` 远端分支残留。
> - **合并不升版本、不写独立日志**：机器人 PR 内容非 Agent 产出；仅当合并后需改代码适配（如 major 致构建失败）时，适配部分按 L2 走全流程。§1 分级表下补注记说明此例外不计入 L0–L3 代码任务。
> - **锁文件风险单列**：`uv.lock` 的 `revision` 变动代表生成它的 uv 版本漂移，会连带重解析 marker 与依赖树，diff 远超版本号本身；明令禁止在本地跑 `uv lock` 重生成（会再改一次并制造二次冲突）。该结论来自实测 PR #46（`revision 3 → 5`，且 `click-plugins` 等 marker 被改写）。

> **同步范围**：§2.1 第 1 条补交叉引用（PR 合并同属禁止，唯一出口为 §12.5）；§1 补分级注记；`Docs/Guide/dev-conventions.md`「强制规范（摘要）」补第 14 条（§10 要求摘要必须与权威版同步）。

> **验证**：`gh` 2.95.0 实测通过——`--author "app/dependabot"` 过滤有效、`pr checks --required/--watch/--fail-fast` 旗标存在、`pr merge --squash --delete-branch` 旗标存在、`repo view --json squashMergeAllowed,deleteBranchOnMerge` 返回有效。未对 #45 / #46 执行任何合并（本次未获授权）。

#### ③ 文档组织治理：按生命周期分区 + TODO 索引化 + Force_command 精炼

> **背景**：仓库代码组织健康（前端 domain-first + barrel、后端五层分离），但**文档组织失序**：`Docs/TODO/` 23 个文件平铺无索引、13 个无状态字段、4 套命名并存；`Docs/Architecture/` 把「现行架构」「历史重构记录」「未实施方案」三类混放；`Docs/Guide/` 内含一份 plan；`Force_command.md` 虽规定了全部行为边界，却**不含项目全貌**，与其「单文件交付给 Agent 即可了解项目」的定位不符。

> **量化诊断（实测，非估计）**：
> - `Docs/Demo/` 占 **260 MB / 701 文件**（381 `.b3dm` + 285 `.json` + 13 `.glb`），实为演示样例而非文档；其中 `data/`、`textures/` 已被 `.gitignore` 排除。
> - `Scripts/UpdateReadmeTree.py` 为**孤儿脚本**：默认输出 `FileTree.md`，该文件早已不存在，README 也已改为纯链接（§4 SSOT 要求「README 不放树」）。误用会重新生成第二棵树，制造 SSOT 冲突。
> - `Docs/Guide/project-structure.md` 的 TODO 段**只列了 7/23 个文件**，且其中 2 个已实施、1 个已自我声明归档 —— 结构树本身先于被描述对象漂移。
> - `Force_command.md` 各节行数：§3 40 行（含 30 行技术细节）、§11.2 33 行、§12 112 行（占全文 28%）。

> **方案（L3，用户四项决策全部按推荐项批准）**：
> 1. **文档按生命周期分区**：新建 `Docs/Architecture/decisions/`，收 3 篇日期命名历史重构记录（`2026-08-02-basemap-ssot-refactor` / `2026-08-20-unified-basemap-selection` / `2026-08-22-clamp-to-ground-strategy`）；`Architecture/` 顶层只留现行态。未实施的 `tencent-building-import-plan.md`、`2026-10-25-tileset-large-area-terrain-fit-plan.md` 从 Architecture 迁回 `TODO/`（方案属待办，不属架构）。
> 2. **TODO 索引化**：新建 `Docs/TODO/README.md`，定义六态状态机（活跃 / 待批准 / 实施中 / 搁置 / 已完成 / 待人工确认）+ 全量状态表 + 归档规则。8 篇经**代码存在性核验**确认已落地的方案迁 `archive/`，连同本次两篇方案共 10 篇。`ol2cesium.md`（2113 行《双引擎坐标转换实现规范》）迁 `Architecture/ol-cesium-coordinate-transform-spec.md` —— 它是规范，不是待办。
> 3. **Force_command 精炼**：新增 **§0.5 项目速览**（是什么 / 六层技术栈表 / 三个必须先建立的概念 / 必读四件套）；§3 的移动端基线 5 条 + Cesium 标准契约 4 条 + OL 对齐 + 验收合计约 30 行迁入 `dev-conventions.md` 新增「场景数据与移动端契约」节；§11.2 四条 `rg` 合并为一条（模式串本就重复 §11.1 的禁项枚举）；§12 的 12.3 命令清单与 12.8 故障表拆至 `Guide/bot-pr-playbook.md`。
> 4. **语义声明**：新建 `Docs/Demo/README.md`，声明该目录为演示样例而非文档、`data/`+`textures/` 需本地自备、以及**为何不迁移**（20 个 HTML 以相对路径引用数据，迁移必断链；且数据已 gitignore，迁移对仓库体积零收益）。
> 5. **孤儿脚本归档**：`Scripts/UpdateReadmeTree.py` → `Scripts/archive/`，文件头加废弃说明（§2.4 只迁移不删除）。

> **两个反直觉的核查结论（写入 `TODO/README.md` 备查）**：
> - **`✅` 标记不可作归档依据**：`2026-10-31-turnstile-auth-hardening-plan.md` 有 4 处 `✅`，但 `grep -ril turnstile frontend/src backend` 返回 **0 个文件** —— 那些 `✅` 是**设计决策标记**（「选定」「排除游客」），方案实际未实施。故改用「代码存在性」为最高权重判据，`✅` 仅作辅助。
> - **不改 TODO 文件名**：4 套命名虽乱，但 23 个文件被 CHANGELOG、结构树、各期日志引用 40+ 处，改名会让历史引用全部失效（历史日志按 §6 不可改写）。用索引解决「找不到」，成本远低于改名。

> **修正的既有缺陷**：
> - `Force_command.md` §3 中「Cesium 标准契约」「OL 侧」「验收」三条被**错误缩进在「移动端基线」之下**（语义上应属「数据源注册前置」），本次重排。
> - §4 SSOT 表写明「技术分层约定 → `dev-conventions.md`｜**本文件不复制**」，但 §3 内联了 30 行技术约定 —— 规范**自相矛盾**。本次以 §4 为准迁出，并在 `dev-conventions.md` 头部改为「技术约定的权威版本是本文件」，解除两文件互相指认的循环。
> - 全库引用修复 **30 处**：`README.md` 5 处、`README_EN.md` 5 处、`CHANGELOG.md` 10 处、`project-structure.md` 全量重写、`handover.md` / `configuration.md` / `configuration-three-tier.md` 各 1 处、`bugfix-optimization-plan.md` 4 处、其余 TODO 2 处，以及 **2 处后端代码注释**（`backend/api/agent_chat/constants.py`、`utils.py`，纯注释路径，无逻辑改动）。

> **关于「更精炼」的诚实说明**：`Force_command.md` 行数 **399 → 402**，并未减少。§0.5 新增约 35 行（补齐缺失的项目全貌），§3 / §11.2 / §12 合计压缩约 32 行。方案原定「≤340 行」目标**未达成**，原因是「补全貌」与「减行数」方向相反 —— 本次选择优先补全貌。实际收益不在行数，而在**职责纯度**：规范不再承载技术细节与操作手册，两类内容各归其位（`dev-conventions.md` / `bot-pr-playbook.md`），后续修改不再需要同步两个文件。

> **验证**：`CheckStructureTree.py` 通过（522 条目 / 0 漏登记 / 0 幽灵）—— 但该门禁**仅覆盖 `frontend-structure.md` ⇄ `frontend/src`**，本次对 `project-structure.md` 的重写属人工核对，覆盖缺口已记入 TODO；`CheckConfigRegistry.py` 通过（未新增配置 key）；红线自查 §11.2 四项全绿。`gh` / 代码逻辑未改动，无运行时验证需求。

> **本次整合复核（code review）追加验证**：
> - **unborn HEAD 前提成立**：两个 HF 推送任务均为 `git init` 后无提交，兜底校验在其上执行 `git diff --cached`。已在临时空仓库实测——文本返回 `1	0	a.txt`、二进制返回 `-	-	b.bin`，awk 过滤准确，`git diff --cached` 不会因 HEAD 未诞生而报错。
> - **兜底校验不会误报**：`git ls-files deploy backend frontend` 的二进制扩展名（png / jpg / webp / b3dm / bin / wasm / woff2 / kmz / kml）全部落在 LFS 规则内，全栈包无未覆盖二进制。
> - **文档链接完整性**：对 14 个改动文档做 Markdown 内链扫描，修复 1 处断链（`handover.md` 指向已迁移的旧平铺日志目录 `26-07-26/`），另修正 2 处架构文档中的同类失效路径；5 个跨文档锚点全部命中。
> - **门禁**：`CheckStructureTree.py` / `CheckConfigRegistry.py` 均通过。

### V3.6.36 (2026-10-31) — Agent 能力扩展：天气工具 / 底图映射 / 搜索链路修复 / 结果落 TOC

> **背景**：本次把 5 批未提交、版本号互相叠压的改动（原 3.6.36 ~ 3.6.40）整合为单一版本 V3.6.36。各批的原始问题：
> ① **天气不可用**：`api/weather.js` → 后端 `/api/proxy/amap/weather` 数据层早已存在，但 `AGENT_TOOLS` 白名单只有 6 个地图工具、系统提示词未提天气、`TOOL_REGISTRY` 未注册，模型「不知道自己能查天气」。
> ② **底图切了却空白**：关键词映射按对象插入顺序首次命中即返回，「谷歌」抢先截胡「谷歌代理卫星」；而国内直连 Google / OSM 会「切换成功但满屏空白」。
> ③ **ESLint 满屏报红**：ESLint 升级至 10.13 后 `js.configs.recommended` 新增 `preserve-caught-error` / `no-useless-assignment` 且为 `error`，存量代码写于规则之前（基线 55 条 / 26 文件）。
> ④ **搜索弹 400 且总落北京**：`/v3/geocode/geo` 只做「地址 → 坐标」，传「餐馆」这类类目词必现 `ENGINE_RESPONSE_DATA_ERROR(30001)`；`/v3/place/text` 无位置偏置，搜「餐馆」返回全国首条（实测北京西单火锅店）。
> ⑤ **搜索不留痕**：命中后地图只是「跳过去」，结果不在地图上留下任何痕迹，图层树里也拿不到。

> **改动**：
> 1. **天气工具**：`AGENT_TOOLS` 新增只读工具 `get_weather`（`city` 必填，`type` = `base` 实况 / `all` 未来 4 天）；`AgentExecutor.TOOL_REGISTRY` 注册 `get_weather → getWeather`；`GISCommander.getWeather()` 走「城市名 → adcode → 逆地理编码兜底 → `apiWeather` → 归一化」；`formatToolResultForLLM` 的 `extraKeys` 补 `weather` 结构化字段；`getToolDisplayName` / `summarizeAction` 补天气分支。
> 2. **底图映射**：`chatIntentFallback` 的映射表改为**按关键词长度降序**匹配（最长优先），并把「谷歌 / OSM / 高德」系一律指向代理版（`*_Backend_Proxy_preset` / `*_wgs_preset`）；需要直连原版时用「谷歌原版」「高德原版」等显式关键词。
> 3. **提示词瘦身**：删掉 91 条全量预设目录（与 `switch_basemap` 的 `enum` 完全重复），改为 10 条常用清单并压缩各节，8.6k → 1.4k 字符（-83%）；`switch_basemap` 的 `url` 通道恢复为一等能力（写明「上游地址去掉协议接在 `/proxy/` 之后」）。
> 4. **ESLint 存量**：`api/locationSearch.js` 三路搜索的 19 处 `throw new Error(...)` 补 `{ cause: error }`，`parseTiandituResponse` 去掉 `let rawList = []` 无用初始值；`api/backend/client.js` 去掉 `message` 预置文案与恒无读取点的 `isQuotaExceeded` 标记（连带展开恒真的 `if (!isQuotaExceeded)` 包裹）。
> 5. **搜索修复**：后端新增 `/api/proxy/amap/place/around`（`location` 必填，`radius` ≤ 50000，`offset` ≤ 25，`sortrule` = distance / weight），`/amap/place/text` 补 `citylimit` 透传；前端新增 `searchWithAmapAround()`（入参 WGS-84 → 请求前转 GCJ-02 → 返回再转回）；`GISCommander.searchAndZoom` 改为四级降级并全部锚定当前视图中心：**地理编码 → 周边检索（5km，无结果放宽 50km）→ 城市限定文本 → 全国文本 → Nominatim**，「附近 / 周边」等意图词先剥离再检索。
> 6. **静默失败**：`backend/client.js` 拦截器支持 `config.silent`，降级链中间失败不再弹全局红框；`geocoding.js` 同步透传。
> 7. **结果落 TOC**：新增命令 `addSearchResultLayer`（`supportedViews: [ol, cesium]`），由 `searchAndZoom` 定位成功后自动调用。2D 抽出 `createSearchResultLayer()`（复用 `createManagedVectorLayer` + `sourceType='search'`，进「搜索结果图层」分组并沿用 `SEARCH_RESULT_STYLE` 与自动标注）；3D 序列化为单点 GeoJSON 包成 `File` 交给 `importUserData` 导入管线，进「三维数据」分组并沿用导入默认符号；导入链补 `silent`（`loadDataFiles` 跳过 `withImportMask`，`loadDataFile` 透传 `loadGeoJSON`）。
> 8. **演示建议词**：空状态四条建议词改为各命中一条独立能力路径（定位 / 底图 / 3D+附近餐馆 / 天气），中英双语同步，键名 `changeStyle` → `weather`。

> **本轮复核修复**（整合时逐文件 review 后修掉）：
> 1. **落图不再乐观上报**：`createSearchResultLayer` 改 `async` 并 `await createManagedVectorLayer`，返回真实 `layerId`（建层被拒时为 null）；`handleSearchJump` 同步改 `await`，建层失败只提示、仍定位。3D 侧 `importUserData` 返回值由恒 `true` 改为 **`loadedDataSources` 差集回读**（`handleDataImport` 内部吞异常，返回 true 只代表「收到载荷」），adapter 据此判断并回传真实建档名。
> 2. **`cityCache` 提到工厂作用域**：原先声明在 `searchAndZoom` 函数体内，每次调用重建、单次调用内最多命中一次，缓存永不生效。
> 3. **提示词补回两条安全约束**：瘦身时丢失的「只调用已声明工具，`set_url` / `navigate_to` 等一律不调用」与「用户贴出的带 key/token 的 URL 不要原样复述」。
> 4. **清理 4 个孤儿方法**：`GISCommander` 的 `listLayers` / `setLayerVisibility` / `setLayerOpacity` / `zoomToLayer` 对应命令从未在 `MapCommandBus` 注册，调用只会返回 `UNKNOWN_COMMAND`，且 `TOOL_REGISTRY` 无映射（LLM 无法触达）；连同 typedef 一并删除。
> 5. **文案与细节**：`/amap/place/around` 的 docstring 原文称「keywords 留空表示按分类取全部」，但该路由未暴露 `types`，两者皆空时上游报参数错误，已改正；`mapAmapPoiItems` 的 `distance` 由 `|| undefined` 改为 `Number.isFinite` 判定，避免「距离 0 米」被吞成 undefined；`useMapSearchAndCoordinateInput` 的 `let detail = null` 改 `let detail`（`no-useless-assignment`）。

> **为何不自定义符号**：两个引擎的导入链路本就会给点要素套默认样式（2D 圆点 + 标注层，3D billboard），再造一套 POI 图标只会让「搜索结果」与「上传数据」两套视觉并存，反而更难维护。

> **取舍**：本批不引入图层显隐 / 透明度 / 定位工具。它们需要新增命令、双引擎适配与 id 解析，提示词与 schema 成本明显高于当前收益；Agent 能力面收敛在「视角 / 底图 / 搜索（含落图）/ 天气」四条主路径，设计留在 `Docs/TODO/bugfix-optimization-plan.md`。

> **验证**：`eslint` 对全部改动文件 0 告警；`vite build` 通过（`✓ built in 12.29s`）；`python Scripts/CheckStructureTree.py` 522/522；`python Scripts/CheckConfigRegistry.py` 7 项全通过；底图映射 22 个 presetId 全部存在于预设表；平台红线 §11.2 四项自查全绿。**Agent 工具链未做实机联调**（需后端代理 + 高德 Key + 登录态），已列入待用户实机验证。

> **完整记录**：
> - [`2026-10-31-agent-weather-tool-and-demo-suggestions.md`](../LLM_record/26-10/2026-10-31/2026-10-31-agent-weather-tool-and-demo-suggestions.md)（天气工具 + 建议词）
> - [`2026-10-31-eslint-locationsearch-caught-error.md`](../LLM_record/26-10/2026-10-31/2026-10-31-eslint-locationsearch-caught-error.md)（ESLint 存量）
> - [`2026-10-31-v3.6.36-consolidation-and-review.md`](../LLM_record/26-10/2026-10-31/2026-10-31-v3.6.36-consolidation-and-review.md)（版本整合 + 逐文件复核 + 本轮修复）

### V3.6.35 (2026-10-31) — 首屏 LCP 预加载 + RegisterView 按需加载

> **背景**：Chrome DevTools MCP 对落地页的追踪显示，LCP 元素为环纹背景图 `d-bg2_1.webp`，其 69.8% 的 LCP 时间耗在「资源加载延迟」——该图由 `useRingPatternStyle.ts` 运行时注入为 CSS background，初始 HTML 不可发现，浏览器只能等 JS 执行后才发起请求；同时 `RegisterView` 被静态导入路由，把 2600+ 行组件与 `api/backend`→`axios` 拉入首屏关键链。

> **改动**：
> 1. `frontend/index.html` 新增两张环纹图的 `preload`（桌面 / 移动断点二选一），带 `fetchpriority="high"`、`type="image/webp"`。
> 2. `frontend/src/router/index.js` 的 `RegisterView` 改为 `() => import('../app/RegisterView.vue')`。
> 3. `frontend/src/app/composables/useRingPatternStyle.ts` 图源同步 `.png` → `.webp`。
> 4. `frontend/index.html` **移除失效的 `icon.webp` `preload`**：该 preload 因 `credentials` mode 与 favicon 实际请求不匹配，反而产生一次冗余请求并触发控制台告警；移除后 `icon.webp` 由 3 次请求降为同源 HTTP 缓存共享（favicon / LandingView logo / TopBar / RegisterView 共用同一资源，缓存复用）。
> 5. `frontend/index.html` **移除落地页无条件加载的 Google GSI 静态 `<script>`**：原 `<head>` 内 `accounts.google.com/gsi/client` 会让落地页 / 地图页等无关页面也去连第三方源（国内不可达，白占连接槽并拖 `load`）；改由 `RegisterView.vue` 的 `ensureGsiScript()` 在登录 / 注册页**按需注入**（组件内已具备 `GSI_SCRIPT_SRC` + 防重复注入逻辑）。`vite.config.js` 的 `googleGsiPlugin` 仍按 `VITE_GOOGLE_OAUTH_CLIENT_ID` 决定是否保留 `gsi:start/gsi:end` 区块，二者不冲突。
> 6. `frontend/src/app/LandingView.vue` 落地页英雄图（feature 卡片 `preview.webp`）**去除 `loading="lazy"` + 加 `fetchpriority="high"` + 补 `width="1996" height="769"`**：原 `lazy` 使其排在全部 JS 模块之后才请求，改为高优先级 eager 后首屏更早可见，并消除懒加载缺宽高告警。

> **实测（生产构建 + `vite preview`，Chrome DevTools MCP）**：
> - Slow 4G + CPU 4×：LCP 3471 ms → 2793 ms（-678 ms），资源加载延迟 2728 ms → 594 ms，图片请求发起 2731 ms → 598 ms，优先级 Low → High。
> - 入口 chunk：187.8 kB / 61.3 kB gzip → 98.7 kB / 34.0 kB gzip（-44.5%）。
> - 未节流：LCP 255 ms → 247 ms，资源加载延迟 95 ms → 5 ms。

> **补充：本地 dev 冷加载复测（2026-10-31 二次测试，Chrome DevTools MCP 对 `http://localhost:5173`）**：
> - 落地页 `accounts.google.com/gsi/client` 请求数 `1 → 0`（`hasGsiScriptTag=false`），首屏 `resourceCount 107 → 80`。
> - 英雄图 `preview.webp` 请求发起由「排在全部 JS 模块之后」提前至 `≈390 ms`（eager + `fetchpriority=high`）。
> - 控制台 `Lazy-loaded images should have explicit dimensions` issue `2 → 1`：已为 starChart 补 `width="800" height="450"`；剩余 1 项为 Chrome 对 `width:100%;height:auto` 响应式懒加载图的已知误报（属性已显式存在，浏览器按 800×450 推导 `aspect-ratio` 预留空间，无 CLS）。
> - LCP / FCP 在 dev（非打包）模式下未被探针捕获，不具生产代表性；生产口径 LCP 见上方构建实测。

> **遗留**：优化后渲染延迟升至 1608 ms（Slow 4G + CPU 4×），主线程 JS 成为新瓶颈；GTM 184.6 kB / 65 ms 与 Google 系脚本对国内用户仍有可用性风险，留待后续评估。另，落地页 `js.users.51.la/22001747.js`（国际版 51.la 脚本）稳定返回 403、偶发 503，属外部统计依赖问题，非本次改动引入，建议后续评估是否移除国际版脚本或统一改用国内版。

### V3.6.34 (2026-10-31) — 整合多次不规范提交为单一版本：首屏打包优化 + TIF 按需加载 + 移动端信息层级收敛

> **整合说明**：同日暂存区曾被逐次记为 V3.6.34 / V3.6.35 / V3.6.36 三个版本，而 HEAD 实际停留在 V3.6.33。按 Force_command §5「同一批次不得拆成多个版本号」，整合为单一版本 V3.6.34。包含三条工作线：① 首屏打包与依赖加载优化（构建链根治 + 异步组件韧性）；② TIF/GeoTIFF 解码依赖按需加载（geotiff 309 kB 不再进入首屏）；③ 移动端信息层级收敛 + Cesium 控制条与 OL 全面对齐。

> **背景**：移动端首屏偏慢，且进入 OL 后出现「数据已到、界面没加载」——地点搜索框整块空白（含 `<search-icon>`）、账号中心总览只有数据没有图标与布局，且不会自愈。排查发现两件事同源：产物被切成 108 个 chunk，且分包边界错误，入口被迫引用巨型 blob，按需组件又没有任何失败兜底。
> 同一批次中，用户还在 dev 环境观察到进入 OL 后即请求 `geotiff`(~309 kB)，源于 `tifUtils.js` 顶层静态导入与 `ol/source` 桶导入；已按需下沉。

> **A · 构建链：移除失效的手工 `manualChunks`**：该策略（20 余个 `vendor-*` 命名分组）在 Vite 6/Rollup 下成立，但项目已升到 **Vite 8 + rolldown**，分组语义不同——多个 manual 分组被合并，且**应用模块被塞进以第三方库命名的 chunk**。可复现证据：`vendor-geotiff-*.js`（591 kB）内部同时含 `api/backend/admin.js` 等应用模块，`vendor-lucide-*.js`（120 kB）装的其实是 Vue 运行时 + 图标，而 `vendor-vue` 里只剩 vue-router。后果是入口 chunk 静态 `import` 了这个 591 kB blob —— 落地页白下载约 218 kB（gzip）栅格解析代码。改交 rolldown 默认分组后入口不再含该 blob。同时删除已失效的 `modulePreload.resolveDependencies` 白名单（默认分组不再产出 `vendor-*` 名字）与随之无用的 `isNodeModulePackage` 辅助函数。

> **B · 首屏 store 深导入**：`main.js` / `LandingView.vue` / `RegisterView.vue` / `GlobalLoading.vue` 均从 `stores/index.ts` 聚合桶取 store，而该桶以 `export *` 汇总 14 个 store（含 OL / chat / data-import 域）；`export *` 对含副作用的模块无法 tree-shake，整张 store 图被拖进入口。四处改深导入后入口 chunk 由 167.66 kB 降至 111.19 kB（gzip 49.32 → 32.60 kB）。

> **C · API 层移出首屏**：`useAuthStore` / `useUserPreferencesStore` 静态导入 `@/api/backend`，而该路径是 `export *` 桶（13 个 API 模块 + axios 实例与拦截器副作用），整层随入口打包。三处调用点改为在「已登录」分支内 `await import('@/api/backend/auth')`——`ensureValidSession` 无 token 时提前 return、偏好 `bootstrap` 无 token 时同样提前 return，故登录页/注册页首屏根本不会触发，axios 因此退出首屏预加载图。

> **D · 异步组件韧性（修 UI 空白）**：新增 `@common/utils/defineResilientAsync.ts`——包装 `defineAsyncComponent`，补「占位 / 线性退避重试（默认 2 次）/ 超时兜底」，且**占位块用内联样式渲染**，避免样式分片同时失败时兜底 UI 一起消失。应用于账号中心五个分页（`OverviewTab` / `SecurityTab` / `PreferencesTab` / `AdminControlPanel` / `ApiManagementPanel`）与图层面板地点搜索框。裸写法在分片请求挂起时该区域永久空白、无占位无重试，这正是「总览只有数据没有界面」「搜索图标缺失」的直接成因。

> **E · 量化结果**（同一份源码，构建产物实测）：首屏 gzip 传输约 **365 kB → 120 kB**（入口 63.03 kB + 预加载 57 kB；原为入口 49.32 + 预加载 92 + 入口静态引用的 geotiff 218 + planar-route 6）。代价是 chunk 数 108 → 约 152，按需请求扇出略增，对首屏无影响。
> **验证**：`npx vite build` 成功；`npx tsc --noEmit` 0 错；ESLint 改动 9 个文件 0 problems；`CheckStructureTree` 522/522（漏登记 0、幽灵 0）；`CheckConfigRegistry` B1~B4 / F1~F3 全通过（catalog 130 key）。
> **未覆盖**：Font Awesome 仍以 `media="print"` 交换方式从 `cdn.bootcdn.net` 异步加载（36 处用法，集中在落地页 / 注册页 / 账号中心），它是首屏唯一的跨域 CSS 依赖，也是账号中心图标丢失的另一条潜在路径，迁移到 lucide 需逐处核对视觉，已记入 TODO；未做浏览器实机验证（本机无 Chromium/Playwright），首屏时序需用户实机复验。
> 完整记录：[`2026-10-31-bundle-firstscreen-perf.md`](../LLM_record/26-10/2026-10-31/2026-10-31-bundle-firstscreen-perf.md)

> **F · 根因一（模块级静态导入）**：`tifUtils.js` 在模块顶层静态导入 `geotiff`(~309 kB) / `ol/source/DataTile` / `ol/layer/WebGLTile` / `ol/source/GeoTIFF`，但这四个依赖只服务于 `loadTifDirect` / `createTIFWebGLLayer` / `createRemoteGeoTIFFLayer` 三个函数；而该文件的唯一实际使用方 `useLayerDataImport` 只用到 `loadTifInWorker` 与 `isLargeFile` —— 前者把解码丢进 Web Worker（`workers/tiffWorker.js` 自带 geotiff），后者只是比较文件大小，**都不需要上述依赖**。于是「图层显隐」这条完全不碰 TIF 的路径被迫下载整套栅格解码器。

> **G · 根因二（ol 桶导入，dev 暴露）**：修复根因一后 dev 环境仍在 ~680 ms 请求 geotiff。定位到 `olRemoteServiceAdapter.js` 的 `import { XYZ } from 'ol/source'` —— `ol/source` 是桶入口：生产构建能 tree-shake，但 **dev 下 Vite 把整个 `ol/source` 预打包成一个 deps 文件**（`ol_source.js`），其中包含 `ol/source/GeoTIFF` → 静态引入 geotiff。而该适配器由 `MapContainer.vue:235` 静态导入，`MapContainer` 正是进入 OL 即挂载的组件，因此请求出现在首屏 680 ms 处。改为 `import XYZ from 'ol/source/XYZ.js'` 子路径后，dev 预打包不再产出 `ol_source.js` 桶分片，`ol_source_XYZ.js` 中 GeoTIFF 引用为 0。

> **H · 处置**：四个导入全部下沉到函数内 `await import()`。`loadTifDirect` 本为 async；`createTIFWebGLLayer` / `createRemoteGeoTIFFLayer` 随之转 async（仓库内**无调用点**，`getDefaultTifStyle` 亦无外部调用），签名变化不影响现有代码，已在 JSDoc 标注「后续启用需 await」。未删除任何函数 —— 三者属既有能力储备，按 §2.4 保留。

> **I · 验证**：产物中 `geotiff` 仅被 `GeoTIFF-*.js`（OL GeoTIFF source 分片）与各编解码分片静态引用，而 `GeoTIFF-*.js` **无任何静态引用方**，只由 `useLayerDataImport` 内 `createRemoteGeoTIFFLayer` 的动态 import 可达；`index.html` 预加载图不含 geotiff。`useLayerDataImport` 分片静态依赖由「含 geotiff」变为「Feature / HomeView / Source / Text / Vector / compileUtil / crsAware / intersectsextent / preload-helper / proj / shpParser / tilecoord」，无 geotiff。dev 侧另以 `vite optimize --force` 重建预打包验证：`ol_source.js` 桶分片不再产出，`ol_source_GeoTIFF.js` 仅被其 `.js` 后缀变体引用，`ol_source_XYZ.js` 内 GeoTIFF 引用为 0。

> **J · 附带核查**：同步扫描其余重库的静态绑定情况 —— `three` / `lil-gui` 仅 Cesium 模块引用，`shpjs` 仅 Worker 引用，`echarts` / `highlight.js` / `marked` 无静态引用，`proj4` 分片仅 1 kB（薄封装）。**本轮仅 geotiff 属真正的「重库被静态绑定」**。
> **验证**：`npx vite build` 成功；`npx tsc --noEmit` 0 错；ESLint 改动文件 0 problems。
> **未覆盖**：dev 环境需用户刷新验证（`node_modules/.vite/deps/` 为 Vite 预打包产物，改动后需重启 dev server 或等待依赖重新优化）；未做真实 TIF 导入回归（本机无法上传文件验证 `loadTifDirect` 路径）。
> 完整记录：[`2026-10-31-geotiff-lazy-load.md`](../LLM_record/26-10/2026-10-31/2026-10-31-geotiff-lazy-load.md)

> **K · OL 控制条**：`MapControlsBar.vue` 新增坐标显示开关（`Eye`/`EyeOff`）：桌面默认显示、触屏默认收起，桌面 28×28px / 触屏 40×40px，两端均可切换。关闭态隐藏坐标区；触屏隐藏时保持右侧竖列，展开时恢复桌面式横向一行（坐标文本窄屏省略、分隔线转竖向）。格式菜单在触屏下清除固定 `min-width`，改为 `min(280px, calc(100vw - 48px))`，避免窄屏横向溢出。

> **L · Cesium 控制条对齐 OL**：`CesiumContainer.vue` 由「单一坐标 HUD」改为与 `MapControlsBar` 逐项同构的控制条 —— 顺序为 显隐开关 → 坐标胶囊 → 瓦片级别圆牌 → 竖发丝分隔线 → 主页圆钮。开关为同款 `Eye`/`EyeOff`（桌面 28×28px / 触屏 40×40px），桌面默认展开、触屏默认收起，两端均可切换。视觉基线统一到 OL：外壳改浅色玻璃（`rgba(255,255,255,.92)` + `blur(12px)`、`rgba(--brand-primary-rgb,.22)` 描边、`--toc-shadow-md` + 内高光），数据区改为内层品牌色胶囊（`rgba(--brand-primary-rgb,.06)`、`border-radius: 9999px`），数值统一 `JetBrains Mono` 13px/600/`.03em`，并补 `Copy` 提示图标（桌面悬停浮现、触屏常显）。媒体查询由 `max-width: 767px` 改为 `pointer: coarse`。

> **M · Cesium 信息收敛与新增控制项**：触屏只渲染「经度, 纬度, 海拔」单行（新增 `mobileCoordinateText`，复制文本同步分支），桌面仍保留「位置 / 姿态 / 相机海拔」三组。新增瓦片请求级别 `displayTileZoom`：由 `cesiumHeightToOlZoom({ height, viewportHeight, fovY })`（`@common/utils/viewScale` canonical 逆变换）把相机离地高度反解为 OL zoom，取整规则与 OL `displayZoom` 一致（z<4 取 `round`、z≥4 取 `ceil`），在既有 `scene.postRender` 内量化 0.1 级后写回以避免逐帧渲染；新增主页按钮 `handleHomeClick` → `flyToHome(1.2)`（复用 `useCesiumSceneActions`）。触屏收起态为右侧竖列，展开坐标时 `coord-open` 切回横向一行，分隔线随之由横线转竖线。

> **N · 落地页关闭钮**：`LandingView.vue` 将 `×` 文本替换为 lucide `X` SVG，按 GitHub 式设置 `padding: 0; font-size: 0; line-height: 0` + `svg { display: block }`，消除 iOS 文本基线导致的偏移；触屏档图标放大到 20px。

> **O · TOC 逐级展开**：`TOCTreeItem.vue` 新增 `searchActive` prop 与触屏本地展开态 `mobileExpanded`（默认 `false`），点击文件夹行、行标题或箭头逐级展开；桌面端仍写回 store，搜索时沿用 `filterTree` 强制展开的 `node.expanded`，命中项保持可见。`LayerPanel.vue` 透传搜索态。

> **P · i18n**：新增 `mapControls.toggleCoord`、`cesium.expandCoordHud`、`cesium.collapseCoordHud`、`cesium.homeTip` 中英键。
> **验证**：ESLint 改动文件 0 problems；`vite build` 成功（默认写 `dist/` 被本机 safe-delete 守卫拦截，改用 `--outDir .verify-build-1` 验证后删除）；`CheckStructureTree` 521/521（漏登记 0、幽灵 0）；`CheckConfigRegistry` B1~B4 / F1~F3 全通过（catalog 130 key）；未执行 `tsc --noEmit`（本次未新增 `.ts` 文件）。
> **未覆盖**：TOC 触屏展开态为组件本地状态，面板常驻导致关闭再打开不重置；未做 iOS 真机验证（沙箱无 WebKit）；未做浏览器截图验证（本机无 Chromium），两套控制条的像素级一致性待用户实机比对；Cesium 主页按钮只实现单击复位，故使用独立文案 `cesium.homeTip` 而非复用 OL 的「单击复位 / 双击定位」。
> 完整记录：[`2026-10-31-mobile-info-collapse.md`](../LLM_record/26-10/2026-10-31/2026-10-31-mobile-info-collapse.md)

> **验证**：`npx vite build` 成功；`npx tsc --noEmit` 0 错；ESLint 改动 9 个文件 0 problems；`CheckStructureTree` 522/522（漏登记 0、幽灵 0）；`CheckConfigRegistry` B1~B4 / F1~F3 全通过（catalog 130 key）。
> **未覆盖**：Font Awesome 仍以 `media="print"` 交换方式从 `cdn.bootcdn.net` 异步加载（36 处用法，集中在落地页 / 注册页 / 账号中心），它是首屏唯一的跨域 CSS 依赖，也是账号中心图标丢失的另一条潜在路径，迁移到 lucide 需逐处核对视觉，已记入 TODO；未做浏览器实机验证（本机无 Chromium/Playwright），首屏时序需用户实机复验。
> 完整记录：[`2026-10-31-bundle-firstscreen-perf.md`](../LLM_record/26-10/2026-10-31/2026-10-31-bundle-firstscreen-perf.md)
> **验证**：`npx vite build` 成功；`npx tsc --noEmit` 0 错；ESLint 改动文件 0 problems。
> **未覆盖**：dev 环境需用户刷新验证（`node_modules/.vite/deps/` 为 Vite 预打包产物，改动后需重启 dev server 或等待依赖重新优化）；未做真实 TIF 导入回归（本机无法上传文件验证 `loadTifDirect` 路径）。
> 完整记录：[`2026-10-31-geotiff-lazy-load.md`](../LLM_record/26-10/2026-10-31/2026-10-31-geotiff-lazy-load.md)
> **验证**：ESLint 改动文件 0 problems；`vite build` 成功（默认写 `dist/` 被本机 safe-delete 守卫拦截，改用 `--outDir .verify-build-1` 验证后删除）；`CheckStructureTree` 521/521（漏登记 0、幽灵 0）；`CheckConfigRegistry` B1~B4 / F1~F3 全通过（catalog 130 key）；未执行 `tsc --noEmit`（本次未新增 `.ts` 文件）。
> **未覆盖**：TOC 触屏展开态为组件本地状态，面板常驻导致关闭再打开不重置；未做 iOS 真机验证（沙箱无 WebKit）；未做浏览器截图验证（本机无 Chromium），两套控制条的像素级一致性待用户实机比对；Cesium 主页按钮只实现单击复位，故使用独立文案 `cesium.homeTip` 而非复用 OL 的「单击复位 / 双击定位」。
> 完整记录：[`2026-10-31-mobile-info-collapse.md`](../LLM_record/26-10/2026-10-31/2026-10-31-mobile-info-collapse.md)

> **未覆盖**：Font Awesome 仍以 `media="print"` 交换方式从 `cdn.bootcdn.net` 异步加载（36 处用法，集中在落地页 / 注册页 / 账号中心），它是首屏唯一的跨域 CSS 依赖，也是账号中心图标丢失的另一条潜在路径，迁移到 lucide 需逐处核对视觉，已记入 TODO；未做浏览器实机验证（本机无 Chromium/Playwright），首屏时序需用户实机复验。
> 完整记录：[`2026-10-31-bundle-firstscreen-perf.md`](../LLM_record/26-10/2026-10-31/2026-10-31-bundle-firstscreen-perf.md)
> **未覆盖**：dev 环境需用户刷新验证（`node_modules/.vite/deps/` 为 Vite 预打包产物，改动后需重启 dev server 或等待依赖重新优化）；未做真实 TIF 导入回归（本机无法上传文件验证 `loadTifDirect` 路径）。
> 完整记录：[`2026-10-31-geotiff-lazy-load.md`](../LLM_record/26-10/2026-10-31/2026-10-31-geotiff-lazy-load.md)
> **未覆盖**：TOC 触屏展开态为组件本地状态，面板常驻导致关闭再打开不重置；未做 iOS 真机验证（沙箱无 WebKit）；未做浏览器截图验证（本机无 Chromium），两套控制条的像素级一致性待用户实机比对；Cesium 主页按钮只实现单击复位，故使用独立文案 `cesium.homeTip` 而非复用 OL 的「单击复位 / 双击定位」。
> 完整记录：[`2026-10-31-mobile-info-collapse.md`](../LLM_record/26-10/2026-10-31/2026-10-31-mobile-info-collapse.md)

> 完整记录：[`2026-10-31-bundle-firstscreen-perf.md`](../LLM_record/26-10/2026-10-31/2026-10-31-bundle-firstscreen-perf.md)
> 完整记录：[`2026-10-31-geotiff-lazy-load.md`](../LLM_record/26-10/2026-10-31/2026-10-31-geotiff-lazy-load.md)
> 完整记录：[`2026-10-31-mobile-info-collapse.md`](../LLM_record/26-10/2026-10-31/2026-10-31-mobile-info-collapse.md)

### V3.6.33 (2026-10-30) — 非标准瓦片在线纠偏文案回填 + Cesium 浮层与原生控件主题统一

> **背景**：本版合并同日两条工作线。其一，GCJ-02 / BD-09 瓦片在线纠偏是本项目底图链路的核心能力（国内合规图源无一发布 WGS-84 瓦片，直接贴图会整城错位），但 2026-09-15 该能力整包迁出本仓后，只更新了架构文档与「已知限制」，从未回填对外介绍文案 —— 落地页 10 张功能卡与两份 README 的核心能力表都只有「GCJ-02 纠偏」五个字，BD-09 完全缺席。其二，三维域仍以「独立暗色身份」为设计前提，与全站浅色玻璃语言分裂成两套，且绿/蓝主题切换对 Cesium 侧完全无效。
> **A · 落地页**：`FEATURES` 新增第 11 张卡 `feature11`（`Crosshair` 图标，与「建筑白模」同为整行宽卡），中英文案落 `locales/core.js`（中英双段同文件）。选「新增卡」而非「并入底图源卡」：纠偏是作用于所有底图请求的基础设施，没有独立 UI 面板，若继续依附于底图源一行，会重演「按面板盘点功能」的盲区。网格行数已核算 —— `grid-column: 1 / -1` 只写在 `min-width: 1025px` 内，2 列断点下宽卡本就退化为普通卡，故 11 卡在 3 列（4+8+3+3=18 格）与 2 列（主卡整行 + 10 卡）下均为 6 行且铺满，**未改动任何 CSS 规则**，仅订正三处已失效的行数注释。
> **B · README**：`README.md` 与 `Docs/README_EN.md` 的「核心能力 · 地图内核」各新增一行，写明「服务端逐瓦片重采样 → 输出与标准 XYZ 网格对齐的 256×256 影像 → 前端按普通底图加载、双引擎零改造」，并标注百度侧为跨网格重投影、另提供反向 `wgs2gcj` / `wgs2bd` 与通用直通代理。
> **C · 失实措辞订正**：两份 README 的「已知限制」原写「`tile-rectify-system.md` 为历史设计稿」，而该文档自述「只保留业务说明与接入契约」，仍是权威接入来源；改为「实现已迁出本仓、能力仍在线」，并补上 `tile-proxy` / `vpn.negiao.cn/proxy/*` 与「HF Space 禁止挂载 `/proxy/*`」的原因，避免读者误判能力已下线。
> **D · README_EN 断档回填**：英文版版本表首行为 V3.6.31，缺 V3.6.32。因本次需在同表插入 V3.6.33，为不留可见断档，一并补齐 V3.6.32 英文摘要，表仍保持 3 行。
> **E · 新增「OSM代理」底图**：为缓解 OSM 官方瓦片在境内间歇不可达（README「已知限制」既有条目），新增 `osm_Backend_Proxy` 走 `vpn.negiao.cn/proxy` 统一瓦片代理，上游 `tile.openstreetmap.org/{z}/{x}/{y}.png`，`maxZoom: 19`（OSM 官方上限，不设会在 z20+ 反复请求 404）。图层定义插在 `google_Backend_Proxy` 之后，预设 `osm_Backend_Proxy_preset` 插在 `google_Backend_Proxy_preset`（后端代理谷歌）之后；Cesium 描述符由 `getDescriptorById` 自动派生，未改。**副作用（已获用户确认）**：预设数组下标即 `?l=` 编号与后台 `default_basemap_index`，插入第 12 项后其后 79 项编号整体 +1，已分享链接与管理员默认底图需重新选定。数量同步 90→91 预设 / 106→107 图层定义（英文版滞后的 96 一并校准为 107）。**⚠️ 上线前实测：该条当前不可用** —— 2026-10-30 实测 `vpn.negiao.cn/proxy/tile.openstreetmap.org/*` 返回 256×256「403 Access blocked」提示图：HTTP 仍为 200（代理不校验内容），响应头 `Age: 16` + `last-modified` 为请求前 16 秒，证明是上游实时拦截而非本地缓存；且代理对其同样下发 `Cache-Control: max-age=604800`，错误图会在边缘留存 7 天。同期 `tile.openstreetmap.de` 经同一代理返回真实瓦片（37512 B / 27989 B）。根因是 OSM 基金会瓦片使用政策拒绝单一出口 IP 的批量转发。用户决定保留官方源，故本条以「已知不可用」状态入库，后续需代理侧按政策修正 UA 与限速，或改用镜像 / 自托管。已记入 `Docs/TODO/bugfix-optimization-plan.md`。
> **F · Cesium 浮层与原生控件主题统一**：`cesium-tool-theme.css` 升到 v4 —— `--ctp-*` 全族由暗海军蓝 / Catppuccin 青绿改为「浅玻璃 + 品牌主题」，`-rgb` 三元组与实色一律**别名指向 `--brand-*`**，使用处（200+ 个 `rgba(var(--ctp-x-rgb), α)`）零改动即完成换肤。三维面板 `CesiumToolPanel` 展开宽度 380→520px（`.compact` 仍 380px，`compactMode` 默认收起，折叠按钮改 `Maximize2`/`Minimize2` 双态），删除文件后半段约 230 行与前半段同名同值的**重复 CSS**，模块卡 / 选项卡 / overlay 卡全部改白底 + 品牌色，`.module-card-body` 去掉卡片内滚动改由外层统一滚动。Cesium **原生控件**（工具栏、Geocoder、Animation、Timeline、BaseLayerPicker）因 `widgets.css` 运行时注入晚于组件 CSS，统一用 `:global()` + `!important` 覆写为「白底 + 品牌实色」（不用半透明玻璃 —— 层级叠加后发灰失真）；性能胶囊重绘（FPS 固定蓝、MS 用 `--brand-gold-dark`、throttled 用红）。`cesium-navigation.css` 重写比例尺 / 罗盘 / 缩放栏，并删除文件末尾整块「高对比度深色主题覆盖」。**InfoBox** 正文在独立 iframe 内、父页 CSS 无法穿透，故新建 `useCesiumInfoBoxTheme.js`：读取父页计算后的令牌拼成 CSS 写入 iframe `<head>`，监听 `load`（Cesium 每次设置描述都 `document.open/write/close` 整篇重写 iframe 文档）与 `data-theme` 变化（`MutationObserver`）重新注入，使正文随绿/蓝主题联动；`identifyPresentation.js` 同步补 `cesium-identify-*` 类名钩子与深色内联兜底。**坐标显示**由 `pointer-events: none` 的只读文本改为可点击复制的按钮，结构化为「位置 / 姿态 / 相机海拔」三组（桌面横排、移动端纵排）。
> **G · 移动端与交互修复**：① iOS 图标塌陷 —— lucide 输出的 SVG 作为 flex 子项默认 `flex-shrink: 1`，且部分图标只有 CSS 尺寸没有无单位 `width`/`height` 属性，补固有尺寸并全局 `svg.lucide { flex: none }`，`TOCPanel` 另补 `line-height: 0` 修正 WebKit 行盒基线偏移；② **落地页汉堡按钮在 iOS 上塌成一个小点** —— 该按钮是 `<button>` + 纵向 flex，三条横线（`<span>`）只给了 `height: 2px`、宽度依赖交叉轴 `stretch`，而 **WebKit 的 UA 样式表给 `<button>` 预置了 `align-items: center`**（Chromium 没有），iOS 上三条横线宽度因此退化为 0。按 GitHub 标记「自带显式固有尺寸」的思路，给按钮补 `align-items: stretch`、给横线补 `width: 100%` + `flex: none`（两条互为冗余，任一条生效即可复原）；已脚本排查全仓「`<button>` 内含 ≥2 个空 `<span>`」仅此 1 处，属孤例；③ 侧栏折叠手柄在移动端点按缩成 30px —— 桌面 `.toggle-handle:hover { width: 30px }` 特异性高于移动端基准 80px，在媒体查询内补 `:hover/:active` 覆盖；④ 移动端语言切换激活态退化为扁线 —— `.lang-btn` 纵向内边距为 0，改 `align-self: stretch` + 最小宽度 46px + 实心品牌渐变胶囊；⑤ OL 控制条移动端改右侧竖向图标条并隐藏坐标区，Cesium 导航控件移动端档位由 `scale(0.8)` 改为罗盘 0.9 / 缩放栏 1.2；⑥ 图层面板「URL 操作」子菜单指针穿缝即消失 —— 子菜单改用 `left: 100%` / `right: 100%` 贴父项边缘消灭缝隙，关闭改为 220ms 延迟 + 进入即取消，并在卸载时清理定时器。
> **验证**：`eslint` 0 problems、`tsc --noEmit` 0 错、`vite build` ✓ 11.28s；`CheckStructureTree` 521/521、`CheckConfigRegistry` 7 项全通过；29 个改动文件行尾全部 CRLF（裸 LF 0）；无后端与配置改动，平台红线四项不适用（未触碰 `backend/`、`deploy/` 中任何代理/中转代码）。新增 `useCesiumInfoBoxTheme.js` 为 `.js` 而非 `.ts` 的动机：所属目录 `composables/core/` 与消费方 `CesiumContainer.vue` 均为 JS，且操作对象是运行时动态加载、类型为 `any` 的 Cesium viewer，转 `.ts` 只得到 `any` 泛化而无类型收益。
> **未覆盖**：未实机验证 `vpn.negiao.cn/proxy/*` 当前可用性（文案按「能力存在」表述，依据为架构文档与前端既有调用）；未做 iOS 真机验证（沙箱无 WebKit）；坐标 HUD 的可见数据标签与数值仍为中文（需先改结构化坐标），已记入 `Docs/TODO/bugfix-optimization-plan.md`；`Docs/README_EN.md` 技术栈数字（OL 10.5 / Cesium 1.132）仍滞后于中文版，属既有漂移，本次不动。
> 完整记录：[`2026-10-30-tile-rectify-docs.md`](../LLM_record/26-10/2026-10-30/2026-10-30-tile-rectify-docs.md) · [`2026-10-30-cesium-ui-light-theme.md`](../LLM_record/26-10/2026-10-30/2026-10-30-cesium-ui-light-theme.md)

### V3.6.32 (2026-10-29) — 建筑抓取临时凭证框加固（登录密码被浏览器自动填充并外发修复）

> **问题**：用户在 DevTools 中看到两条请求的凭据字段里是自己**登录密码** —— `https://jsapi.amap.com/web/init?key=…` 与 `https://tile0.tianditu.gov.cn/vts?t=vt&pk=…&tk=…`。排查确认数据库侧无恙（`api_keys.amap_key` 32 位 `90…`、`tianditu_tk` 32 位 `b8…`，互不相同且非该密码），污染发生在前端：建筑抓取面板的「临时凭证」输入框使用 `type="password"`，而 Chrome 密码管理器**对 password 字段忽略 `autocomplete="off"`**，会把本站点（`webgis.negiao.cn`）保存的登录凭据自动填入。凭据库按 origin 索引、与会话身份无关，因此**游客态下被填入的仍是管理员密码**；该值再经 `inputKey || L2` 的短路优先级当作临时凭证，明文拼进两家第三方的 GET query（天地图按瓦片逐请求，0.2° 范围量级达千次）。
> **A · 自动填充切断**：输入框由 `type="password"` 改为 `type="text"` + `-webkit-text-security: disc` 遮蔽 —— 密码管理器只识别 password 字段，改类型后彻底不再命中；同时补齐 `autocomplete="off"`、每源唯一 `name`（`map-source-credential-<source>`）、`autocorrect` / `autocapitalize` / `spellcheck` 关闭，以及 LastPass / 1Password / Bitwarden 的 `data-lpignore` / `data-1p-ignore` / `data-bwignore` 标记。Firefox 不支持该 CSS 属性，凭证退化为明文显示，属可接受降级（本就是用户自己输入的值）。
> **B · 三源凭据分离**：原实现是**一个** `sourceCredential` ref 供腾讯 / 高德 / 天地图三个 tab 共用，切 tab 不重置 —— 即使不误填密码，天地图的 tk 也会被当作高德 key 发出去。现改为 `credentials` reactive（`tencent` / `amap` / `tianditu` 三份独立草稿）+ 带 setter 的 `computed` 代理，输入框仍只有一个，但每个源各自留存自己的值。
> **C · 格式闸门**：提交前校验非空凭证必须是 24~64 位字母数字（高德 key 与天地图 tk 实测均为 32 位），不符即中止并提示，不再把可疑串发往第三方；留空仍走管理端 L2，`useAmapBuildingFetch` / `useTdtBuildingFetch` 的 `inputKey` / `inputTk` 覆盖能力按用户要求保留。
> **D · 未改动的部分**：`api_keys` 表结构、`runtimeMapTokens` 缓存与轮换逻辑、两个 fetcher 的 URL 拼装均未改 —— 事故链路只在前端输入层与优先级短路这一处。新增 i18n 键 `err_credential_format`（中英各一）。
> **验证**：ESLint 5 个改动文件 0 problems；`vite build` 通过（4412 modules / 12.67s）；`CheckStructureTree` 520/520（漏登记 0、幽灵条目 0）；`CheckConfigRegistry` 全绿（catalog 130 key）；平台红线 R1~R4 全绿（本机无 `rg`，改用 `grep -riE` 等价执行；R2 的 36 处命中全为 `xRay` 子串误报，与 V3.6.31 记录一致）。
> **未覆盖**：`ApiKeysManagementPanel.vue` 的「默认 AI API Key」仍是 `type="password"` 且未加 `autocomplete`，同类风险已记入 `Docs/TODO/bugfix-optimization-plan.md`；天地图 tk 仍不可避免以 query 形式出现（服务端强制要求），本次只保证不再有非 tk 值流入。

### V3.6.31 (2026-10-28) — 数据导入支持任意投影坐标系（人工声明 + 判定修正 + 缺 CRS 不静默 + 导入后可重设）

> **问题**：导入链路此前只能正确处理 EPSG:4326。三条断点：① 打包/3D 链路调用 `resolveDatasetProjection({ targetCrs })` 时一个入参都没传，`sourceCrs` 恒为 4326，重投影分支永不执行；② 2D 侧虽有检测，但量级判据是「x、y 落在 ±20037508 内即 Web 墨卡托」，而 4326 区间被它完全包含、高斯-克吕格的米制坐标同样落在其中 —— 于是**所有平面数据都被判成 3857**，再按墨卡托反算直接落到境外（示例：`(528700, 3402800)` → 约 4.7°E / 29.4°N）；③ 没有任何人工声明入口，文章里「不确定就问生产方」那一步在界面上无处填写。对照 mapshaper 源码（`src/crs/`、`commands/mapshaper-proj.mjs`）后进一步确认：它的核心约定是「CRS 是数据集元数据、投影是显式动作、缺 CRS 直接拒绝」，而我们的兜底过于宽松。
> **A · 人工声明**：上传区新增「源坐标系」下拉 —— 自动识别 / WGS84 / CGCS2000 / Web 墨卡托 / CGCS2000 三度带 21 个中央经线 / UTM 中国带号 43~53 / 自定义 EPSG 或 `+proj=` 串。2D 与 3D 共用同一入口（`TOCPanel` 上传区），值随载荷 `overrideCrs` 一路透传到两条管线，优先级高于 `.prj`、KML `srsName` 与 GeoJSON `crs` 成员。2D 侧因 `resolveSupportedProjection` 有 7 处调用点，改用「进入导入时赋值 + `finally` 清空」的作用域变量，避免逐层加参污染每个解析分支。
> **B · 显式存疑**：量级推断重写为三段判定 —— 度（|x|≤180 且 |y|≤90）→ 4326；米制且 |x| < 1e6（无带号 GK/UTM 东坐标 300k~700k）→ `ambiguous`；米制且 1e6 ≤ |x| ≤ 15.5e6、|y| ≤ 8.5e6（中国境内墨卡托东坐标 8.1e6~15.0e6）→ 3857；其余 → `ambiguous`。`resolveDatasetProjection` 输出新增 `confidence / ambiguous / hint`，歧义时导入结果给出「疑似平面坐标，请指定带号或 EPSG」，不再静默按 4326 或 3857 处理。缺 `.prj` 的 SHP 走同一判据：判为平面坐标即抛出可操作错误——与 mapshaper 的 `stop()` 同构，**宁可失败，不可错位**。
> **C · 本地带号生成**：新增 `crs/crsPresets.ts`，按 EPSG 公式生成 CGCS2000 高斯-克吕格四段区间 —— 3 度带中央经线 4534~4554、3 度带带号 4513~4533（`x_0 = 带号×1e6 + 500000`）、6 度带中央经线 4502~4512、6 度带带号 4491~4501；另覆盖 UTM 32601~32760 共 120 带。公式与 `lon_0 / x_0` 已用 epsg.io 的 4534 / 4547 / 4513 / 4491 / 4512 五个条目逐条核对。相比原方案「运行时经后端 `/api/proxy/geo/epsg` 拉取」，本地生成零网络往返、离线与内网部署同样可用；后端代理保留为任意 EPSG 的兜底，`ensureCrsDef` 与 `ensureProjectionAvailable` 统一走这一入口。
> **D · 3D 链路与 PROJ 串**：`geojsonLoader` 在 `Cesium.GeoJsonDataSource.load` 之前完成探测与重投影，并在转换后**剥离 `crs` 成员** —— 否则 Cesium 会按声明再解释一次，3857 数据被二次偏移。自定义输入支持 `+proj=…`：新增 `isProj4String()` / `projDefinitionAlias()`（FNV-1a → `PROJ:xxxxxxxx`），三处入口统一支持。**踩坑**：`normalizeCrs()` 会把编码整体大写，而别名是小写散列，导致 `proj4.defs()` 查不到，修正为「前缀大写 + 散列小写」。
> **E · 逐要素降级**：`reprojectGeoJSON` 增加 `onInvalid` 选项 —— 坐标非有限、或目标为 4326 时超出 ±180/±90 视为该点无效；含无效点的**要素整体丢弃**（不留半条几何），统计进 `ReprojectStats` 并由调用方提示「N 个要素落在有效范围外，已跳过」。范围校验只在目标为 4326 时启用（3857 坐标本身上千万）。
> **F · 导入后可重设源坐标系**：新增 `crs/sourceSnapshot.ts` —— 在重投影**之前**留存原始几何（非响应式，按要素数与估算体积双重淘汰，单图层上限 20 万要素）。SHP 经 `onSourceGeometry` 回调交出、GeoJSON 直接留存原始对象，图层 id 确定后登记。属性对话框新增「重设源坐标系」区块，应用即按原始数值重新投影、替换要素、回写 `sourceCrs`，要素 ID 规则与导入路径一致，快照可反复改判。**刻意不做「基于已投影坐标反推」**——那对本就错误的坐标系也能算出合法经纬度，只会把错误藏得更深，因此无快照时明确拒绝并提示重新导入。
> **G · 直传与 KML**：`parseUploadedFeatures` → `parseUploadedVector`，返回 `{ features, snapshot }`，单文件直传因此也有了 `sourceCrs` 与快照；2D（`parseKmlTextToFeatures`）与 3D（`prepareKmlText`，含 KMZ）把人工指定的优先级提到 `srsName` / 包内声明之前——部分导出工具会按投影坐标写数值却仍标 WGS84。
> **H · SHP sidecar 分组修复**：`groupShpDatasets` 原先「目录 + 主干」精确配名且无归一化，大小写 / Unicode 规范化差异会让 `.dbf/.shx/.prj` 被拆到无 `.shp` 的组里丢弃，表现为「文件在却报缺失」；现改为 NFC + 小写归一，并在「整批仅一个 `.shp`」时兜底合并孤儿 sidecar，未匹配项改为点名列出实际文件名。
> **I · 提交前审查修复**：① KML 的「手动指定未生效」告警在 KML 支持 override 之后已不成立，移除以免误导；② 「重设源坐标系」改用异步 `ensureProjectionAvailable`，与导入路径能力对齐（同步 `ensureCrsDef` 只认内置表，任意 EPSG 会直接失败，形成「能导入却不能重设」的断层）；③ 重设后清空 `labelStyleCache`，避免旧 feature 键强引用滞留；④ packet 元数据的 `sourceCrs` 改为优先取引擎判定结果，而非文件里的声明值。
> **验证**：ESLint（全批改动文件）0 problems，提交前对再次修改的 3 个文件复核仍为 0；`tsc --noEmit` 本批文件 0 报错；`CheckStructureTree` 519/519；`CheckConfigRegistry` 全绿；平台红线 R1~R4 全绿（R2 的 36 处命中均为 `maxRayDistance` 子串误报）。Node 直跑模块断言（临时脚本，未入库）：CM 114 → `EPSG:4547`、带号前缀 → `EPSG:4526`、6 度带 CM 117 → `EPSG:4509`；ESRI PRJ 首点 `(37904406.586, 3923989.974)` → `115.4483, 35.3633`（与 EPSG:4525 一致）；`3857.geojson` 首点 → `112.0562, 3.8375`；混入极端点 → `{droppedFeatures:1, invalidPoints:1}`、剩余 1 要素；无 `.prj` → `confidence: default`。
> **J · 建筑抓取恢复真实数据源署名**：界面上的 `建筑1 / 建筑2 / 矢量瓦片` 恢复为 **腾讯 / 高德 / 天地图** —— 三者分属商业平台（腾讯位置服务、高德开放平台）与国家平台（国家地理信息公共服务平台），此前的匿名化是为规避合规风险，现按实际来源署名。同步写明实现边界：**前端只做了腾讯、高德的建筑层级（CE）抓取解析，天地图做了 12 类图层全量解析**；三者共用同一套瓦片解码与几何装配链路，放开图层过滤即可对腾讯、高德做全量解析。落地三处：① 落地页功能卡（`landing.feature10Desc`）写明平台归属与可扩展性；② 抓取面板三个 tab 的描述补运营主体与实现程度；③ README 合规声明的「界面标识」列改为与 UI 一致的短标签，并明确上述边界。
> **K · 提交前二轮审查（2026-10-29）**：① **范围收敛** —— 回退 28 个与本任务无关的 ESLint 10 机械修复（`let x = 默认值` → `let x;`、`new Error(msg, { cause })`、`Boolean(v)` → `v`）与工作流生成的 `.github/traffic.json`，功能提交只保留 CRS 与数据源署名两块；`.workbuddy/` 加入 `.gitignore`（此前只忽略 `.workbuddy-ai`，导致 Agent 记忆文件被 `git add` 进仓库）。② **`reprojectGeoJSON` 重复计数** —— 单 `Feature` 路径中 `applyToFeature` 已自增 `droppedFeatures`，外层又加一次，1 个坏要素会报「2 个」。③ **快照生命周期闭环** —— `forgetSourceSnapshot` 接入 `useUserLayerActions.removeUserLayer`，图层移除即释放原始几何；`clearSourceSnapshots` 改为诊断专用并订正注释。④ **导入串行化** —— `activeOverrideCrs` 原先只靠注释假设「导入是串行的」，并发导入会互相覆盖并在先结束者的 `finally` 中被提前清空；改为 `importInFlight` 显式闸门，第二次导入直接提示而非共享状态。同时在 `HomeView.handleUploadData` 增加外层闸门：导入遮罩是布尔量而非引用计数，并发时后者的 `hideLoading` 会把先跑者的遮罩关掉，且 Cesium 侧没有内层闸门。⑤ **3D 重投影补齐兜底** —— `geojsonLoader` 先经 `ensureProjectionAvailable` 注册（含后端 `/api/proxy/geo/epsg` 兜底），解决「2D 能导入、3D 直接失败」的能力断层；新增 `onInvalid` 与「转换后无有效要素」判定，不再静默加载空数据源。⑥ **拖拽导入透传坐标系** —— `useGisDropZone` 新增 `getOverrideCrs`，拖到上传区与点击上传行为一致（拖到地图上无该下拉，仍为自动识别）。
> **L · 三维侧补齐「重设源坐标系」（2026-10-29）**：`geojsonLoader` 在重投影前留存原始几何（新增 `rememberSnapshot` 开关，供重建时跳过重复登记以免临时 id 挤占快照 LRU），属性弹窗的重设入口因此对三维 GeoJSON 同样出现。重建**不写第二套数据源装配**，而是把快照重新包成 `File` 走一遍 `loadGeoJSON` —— 贴地、拔高、叠放定序、样式初值全部复用导入路径，避免两条链路行为漂移；旧句柄在新数据源就位后才卸载，中途失败原图层完好。图层 id / 名称 / TOC 位置保持不变，显隐与透明度由元数据店按 id 保留、并在重建后重新下发（新句柄初始态恒为「显示 / 不透明」，不下发会让隐藏过的图层重新出现）。三维侧仅 GeoJSON 留存快照：KML 的坐标在解析期已由 `srsName` 变换、SHP 已按 `.prj` / override 走完，都不存在「原始数值另有归属」。属性弹窗的快照键改为「引擎侧 id」——三维节点带 `cesium:` 前缀，在 common 层以字面量剥除，不反向 import cesium 域常量。另把 `Docs/README_EN.md` 从 V3.6.22 补到 V3.6.31（此前落后 9 个版本）。
> **M · 重建反馈收敛 + 快照 LRU 修正（2026-10-29）**：① `loadGeoJSON` 新增 `silent` 选项（不弹「加载成功」、不飞相机），供「重设源坐标系」重建时复用 —— 原先一次重建会出现两条成功提示、相机被同一动作拽两次；静默后由 `useCesiumCrsRedeclare` 在句柄换完后统一给一次定位与一条提示。② `crs/sourceSnapshot` 的淘汰语义由「最早登记」改为**真 LRU**：`getSourceSnapshot` 读即续命，登记时先 `delete` 再 `set`（Map 对已存在键只更新值、保留原插入位置，不先删则续命无效）。③ 条目上限 12 → 24 —— 2D 与 3D 共用同一注册表，同一份数据两引擎各导入一次占两格；真正硬约束仍是 64MB 估算体积。④ 「要素数超限被拒」与「条目数 / 体积达上限淘汰」两处补 `console.warn`：此前「重设入口为何没出现」是纯静默，无从排查。
> **未覆盖**：CSV / GPX / CZML 未接入；三维侧仅 GeoJSON 可重设坐标系（SHP / KML 需重传）；快照随刷新清空；属性面板显示 `WKT:PRJ_xxxx` 别名而非人可读投影名。

### V3.6.30 (2026-10-28) — 51.la 全站访客数据接入（含「数据更新于」时间戳）+ 依赖版本与 README 徽章校准

> 同一次交付周期内的两类改动：① 第三方访客数据落到前端两处展示位，并消费 Worker 新增的 `updatedAt`；② 按 lockfile 实校正 README 顶部徽章与技术栈表。
> 完整记录：[`2026-10-28-visitor-stats-51la.md`](../LLM_record/26-10/2026-10-28/2026-10-28-visitor-stats-51la.md)（症状 / 根因 / 方案对比 / 模块关系图 / 文件清单 / DoD / 遗留）。

#### 一、51.la 访客数据

> **架构约定**：51.la 访客数据的回源与解析由 Cloudflare Worker 承接（`GET https://api.negiao.cn/api/51la`，边缘缓存 300s，顶层 `schemaVersion/label/message/updatedAt` 同时满足 shields.io endpoint 契约），前端只消费结构化 JSON。由此确立：**凡第三方数据接口一律封装在 CF Worker，不混入 WebGIS-Dev 或主页站点**（免费、与业务后端隔离、天然带缓存）；HF Space 仍禁止任何第三方中转。文档同步 `system-architecture.md`（域名全景新增「边缘数据接口域名」）与 `deployment-relationship.md`。
> **前端分层**：新增 `domains/common/app/visitorStats.ts`，只保留三件跨组件复用的**事实**——接口地址、数字格式（千分位 / 过亿降级）、时间格式；不持状态、不缓存，取数（8s 超时、失败静默返回 `null`）与渲染权留在组件。落地页页脚展示 7 项指标；账号总览只取今日 UV / 今日 PV / 总 PV，并与后端口径**分行**展示，避免被读成同一指标的两个数值。
> **「数据更新于」时间戳**：Worker 在响应顶层新增 `updatedAt`（ISO 8601 带 `+08:00`，与 `meta.fetchedAt` 同值 = 最近一次回源抓取时刻）。取数返回值由 `metrics` 扩展为 `{ metrics, updatedAt }`，三处展示：落地页页脚（`footer-visitor__stamp`）、用户中心（`realtime-third__stamp`）、README 数据表首行；前端统一格式化为 `MM-DD HH:mm`。
> **为什么三处都要写时间**：Worker 缓存 300s，数字天然最多滞后 5 分钟；不标注会被读者当成实时值，标了则「今日访问量不逐秒跳动」也一并有了合理解释。
> **时区选择**：接口时间固定北京时间，前端用 `new Date()` 按**访客本地时区**渲染（海外用户读自己的时钟）；数据滞后上限仅 5 分钟，跨天歧义可忽略，故省略年份。
> **i18n**：`landing.visitor*`（core.js：7 项指标 + 标题 + `visitorUpdatedAt: '数据更新于 {time}'`）、`overview.dataUpdatedAt`（zh-CN / en-US），走 `t(path, params)` 的 `{time}` 插值。

#### 二、README 徽章与依赖版本校准

> **问题**：顶部徽章停在 Vite 6.2 / OpenLayers 10.5 / Cesium 1.132 / Rapier 0.14，技术栈表还写 Pinia 2.3 / Vue Router 4.6 / Three.js 0.185，与 `package-lock.json` 实际解析结果相差 1~2 个大版本。
> **实测值**（`package-lock.json`）：vue 3.5.44 / vite 8.3.5 / ol 10.11.0 / cesium 1.146.0 / @dimforge/rapier3d-compat 0.21.0 / pinia 4.1.0 / vue-router 5.4.0 / three 0.186.1 / echarts 6.1.0；FastAPI 仍取 `pyproject.toml` 下界 `>=0.100.0`，徽章 `0.100+` 保持不变。
> **Node 引擎要求同步纠正**：原文「Vite 6 要求 Node 18+」→「Vite 8 要求 `^20.19.0 || >=22.12.0`」，依据为 `node_modules/vite/package.json` 的 `engines` 字段（非推测）。
> **未改项**：`frontend/package.json` 的 `version` 仍为 `2.0.0`；该字段属既有已知限制（真实版本以 README / CHANGELOG 为准），本次不动，避免与「版本号单一事实源在 README」的原则冲突。

#### 三、README 顶部徽章分区（交付后调整）

> **问题**：顶部原本是「技术栈徽章 + GitHub 仓库徽章」两行平铺，站点访问数据被放在文末 `## 📊 全站访问数据（实时）` 的八行表格里 —— 读者要滚到页尾才看得到，且与 Stars / Forks 等仓库指标混排时无从分辨口径。同时 `Total Clones` / `Unique Cloners` 两枚徽章长期无人关注（clone 数受 CI 与镜像影响，不反映真实使用）。
> **改法**：删除文末章节与对应 TOC 条目，把 7 项指标上移为顶部 `<table align="center">`（7 列 × 2 行：标签行 + 徽章行），`updatedAt` 因 ISO 串约 300px、塞进表格会把列宽拉失衡，单列于表格下方并附 `<br />` 说明。顶部由此形成三个可辨区块：技术栈（行内徽章）→ 站点访问（表格）→ 仓库指标（行内徽章）。
> **口径可见化**：首版把「统计的是部署站点页面访问」写在 HTML 注释里，页面上根本看不见，读者只能靠域名猜。表格上方补一行可见标题（`🌐 站点访问数据 · 51.la · 实时`）与一句定义：统计对象是**部署后的网页**（`webgis.negiao.cn` 等访问域名）的页面访问量，**不是**本 GitHub 仓库的访问 / 克隆量，也不含 API 调用与爬虫抓取，且与站内页脚、账号总览同口径。
> **为什么用表格**：徽章本身是一条无分隔的横排，两类口径混在一起时只能靠颜色猜；表格天然带列对齐与浅边框，能同时提供「分组」与「字段名」两个信息，且不需要额外图片或分隔符。
> **删除项**：`Total Clones`、`Unique Cloners`；同时移除重复的 shields endpoint「总访问量」徽章（已由表格内 `metrics.totalPv` 承担），`views` / `last-commit` / `stars` / `forks` 保留。`.github/traffic.json` 与 `traffic-counter` 工作流未动 —— 该文件仍被 CI 更新，只是不再有徽章消费，属可清理但不在本次范围的遗留项。


> **验证**：`eslint` 0 problems（7 个改动文件）；`tsc --noEmit` 全项目 0 error；`vite build` 通过（14.4s，仅存量 chunk 体积提示；输出至临时目录以避开沙箱对 `dist` 的批量删除限制）；`CheckStructureTree` 516/516 无漂移；`CheckConfigRegistry` B1~B4 + F1~F3 全绿。

### V3.6.29 (2026-10-27) — 认证页装饰体系重构（双轨三环 + 线框地球 + 流星）+ 构建告警清零

> 本版本**合并同一批次的三项改动**（过程中曾分别记为 3.6.29 / 3.6.30 / 3.6.31，按「同一批次不得拆成多个版本号」统一计入 V3.6.29）。
> 完整记录：
> - [`2026-10-26-register-auth-decor-background.md`](../LLM_record/26-10/2026-10-26/2026-10-26-register-auth-decor-background.md)（认证页装饰层）
> - [`2026-10-26-build-warning-fixes.md`](../LLM_record/26-10/2026-10-26/2026-10-26-build-warning-fixes.md)（构建告警）
> - [`2026-10-27-register-globe-stage.md`](../LLM_record/26-10/2026-10-27/2026-10-27-register-globe-stage.md)（线框地球）

#### 一、认证页装饰层：`AuthDecorBackground` + `useRingPatternStyle`

> **背景**：`RegisterView` 此前只有 28px 经纬网 + 两枚模糊光斑（`.register-bg`），与 Landing 首屏的六层装饰形成质感断崖；而 Landing 的装饰层全部内联在 5204 行的 `LandingView.vue` 内，第二处使用只能复制。
> **共享层**：新增 `app/composables/useRingPatternStyle.ts`，把「纹样 PNG 路径派生 + 文档级 `<style>` 注入/移除」提升为参数化 composable（`styleId` / `scope` / `ringClass` / `breakpoint`）。`LandingView` 同步迁移，`styleId` 与选择器保持原值，注入结果与改造前逐字符一致（已截图回归）。
> **装饰层**：新增 `app/components/AuthDecorBackground.vue`，8 层结构 —— 底纹渐变 / 经纬网 / 等高线×2（`repeating-radial-gradient` + 径向 mask）/ 散点与点位（16 层渐变一次绘制）/ 天光 / 双轨 / 动态 SVG / 光斑×3。
> **与 Landing 的差异**（刻意不同构）：Landing 是三环**同心**、以文案为中心；认证页是两条**椭圆轨道**，环心分居卡片两侧（33%/52%、67%/46%）、环径不等（780/700）、倾角相反（-13°/+11°）、旋转相对逆向，卡片落在两轨交会处。
> **三环综合圆环**：每轨内部再套「外 / 中 / 核」三环（100% / 70.8% / 43.75%，沿用 Landing 960:680:420 的比例），三环共用同一张 PNG，但 `background-size` 分别 124% / 96% / 90%，花边因此落在三个不同半径上，叠成"外圈贴边、中圈内收、核心环收紧"的综合圆环；三环异速异向旋转，不锁死成刚体。
> **动态 SVG**：① 两条虚线轨迹（`stroke-dashoffset` 正/反向流动，2.6s / 3.4s）；② 三处定位脉冲（`transform: scale` + `opacity`，4.4s、错峰 1.6s）；③ 自绘星座（`pathLength="1"` 归一化 + `dashoffset 1→0`，三线错峰起笔后节点呼吸）；④ 可动宇航员（线稿 + 宽面罩 + 玻璃内环；躯干三段式漂浮、自转 -3°~+5°）。
> **移动端**：`≤768px` 时卡片改为全屏（`padding:0 / max-width:100% / min-height:100dvh`），不透明卡片会 100% 覆盖装饰层，故整层 `display:none`，避免无意义合成开销。
> **实现约束**：① 倾角与自转必须分属「外壳 / 内环」两层，否则 `@keyframes` 的 `transform` 会覆盖静态倾角；② 纹样只能用 `background-image`，不能用 `mask`（iOS Safari 在持续旋转的父元素内会把遮罩层栅格化成黑环）；③ SVG 扩散环必须 `transform-box: fill-box`，否则按视口原点缩放会被甩出画面。

#### 二、构建告警清零

> **① `:deep` 落在非 scoped 样式块**（唯一的功能缺陷）：`ChatMessageList.vue` 有两个 `<style>`，第二个是非 scoped（专为 `v-html` 注入的 Markdown 服务）。移动端触控规则被写进该块，而 `:deep()` 只在 scoped 编译期被改写 —— 非 scoped 块原样输出，lightningcss 报 `'deep' is not a recognized pseudo-class`，浏览器按未知伪类处理、**整条规则被丢弃**（≤700px 时聊天操作按钮的 18px 图标从未生效）。改为 `.chat-body-wrap .action-btn svg`。
> **② `INEFFECTIVE_DYNAMIC_IMPORT` ×2**：`CesiumContainer` 卸载时用 `import()` 调两个地形 provider 的 Worker 池清理函数，但 `useCesiumLayers` 已静态 import 同两个模块 → 动态引入无法单独成 chunk，产物里留下两个 0.09 kB 空壳。改为顶部静态导入 + 直接调用。
> **③ `envFile` 弃用**：`vite.config.js` 的 `envFile: false` 改为 Vite 8 官方替代 `envDir: false`（语义同为"不自动加载 .env"）。模块级 `envDir` 常量仍指向 `deploy/`，供 `selectiveEnvPlugin` 内部的 `parseEnvFile` 使用，与 Vite 选项互不影响。
> **④ 注释纠偏**：`manualChunks` 中 `vendor-rapier` 注释原写"~300KB"，实测 4.34 MB / gzip 1.67 MB —— compat 版把 wasm 以 base64 内联（约原始 wasm 的 1.33 倍）。该 chunk 仅在 `PhysicsSystem` 动态 import 且列于 `SKIP_PRELOAD_CHUNKS`，不进首屏；换非 compat 版属依赖变更，按 §1 归 L3，需先出方案。

#### 三、注册页线框地球：`AuthGlobeStage`

> **来源**：发现某第三方站点基于本项目 3.6.* 二次开发，认证页加了一颗会转的线框地球（类名前缀 `gis-`）。本次只借鉴其动效语言，不改本页单列居中布局。
> **新增组件**：`app/components/AuthGlobeStage.vue`，纯 CSS/SVG，零 JS 零依赖。线框球体 / conic 扫掠光 / 三层脉冲环 / 倾斜轨道 + 卫星 / 大气层 / 九道流星 / 动效降级。
> **伪 3D 自转**：经线 = `rx` 递减（94/62/30）而 `ry` 恒 94 的椭圆（`rx/R ≈ cos 经度`），整组旋转即成立；**纬线不转、只 ±5° 慢摆** —— 经纬同速旋转会被读成"一块旋转的网格布"，一静一动才让平面读作球体。
> **浅色底适配**：原站是深蓝渐变 + 白线 alpha 0.13~0.35，本页底色 `--bg-secondary` 下白线不可见；线稿全部改 `rgba(var(--brand-primary-rgb), α)`，金色只留给卫星，绿蓝双主题自动联动。整层透明度另由 `--globe-opacity` 单一开关收敛。
> **差速体系**：扫掠光 6s / 卫星 13s / 轨道虚线环 20s / 纬线摆动 30s / 经线 32s，五个周期两两不等。卫星与虚线环必须拆成两个自转层，同层则刚性绑定、永远同速。
> **流星**：九道短线按「近 / 中 / 远」三档分粗细与亮度，每道仅在自己周期的前 15% 可见；"随机"靠位置、形态、**周期（3.8~6.7s 两两不等）** 三个维度同时变化 —— 统一周期会被眼睛识别出节拍。
> **构图**：`left: 9%` + `bottom: 0` + `translateX(-50%)`，直径 `min(230px, 24vw, 40vh)`，球底贴屏幕底边；`≤1100px` 沿用同一锚点收至 `min(200px, 26vw, 34vh)`，`≤768px` 整层关闭。**注意**不能用 `translate(-50%, -50%)`：`bottom` 已把底边贴底，`-50%` 的纵向位移会再上推半个球径。
> **层级**：`<AuthGlobeStage />` 挂在 `<AuthDecorBackground />` **之前** —— 两者同为 `z-index:0`，同层由 DOM 顺序定前后；地球在后、宇航员在前，避免 1.62 倍直径的轨道环压过人物。
> **宇航员改造**：脚下多了地球后，原 `rgba(255,255,255,.78)` 半透明白会与球体线稿糊成一片，填充改不透明 `#fff`；四肢是开放路径（`fill:none`）无法填实，用 `drop-shadow(0 0 1.2px #fff)` 做白色包边，再叠一层落地投影分离前后景。
> **轨道可感知性**：`border: 1px dashed` 绕该直径约 280 段，20s 一圈时高频图案产生频闪混叠、肉眼读作静止；且虚线若画在只有静态倾角的父级上，内层怎么转它都不会动。改为自转层上的 `repeating-conic-gradient`（36 段 / 10° 周期）+ `closest-side` 掩膜卡 1.3px 环带。
> **同类问题横扫**：认证页 A 轨中环 / 核心环、Landing 首屏中环 / 核心环原为 `solid`，正圆实线旋转在视觉上等于静止，低 alpha 又让点线本身看不见 —— 统一改 `dashed` / `dotted` 并相应提高 alpha。**规律：正圆上只有"沿圆周分布的不连续特征"能被眼睛捕捉。**
> **星座防顶部裁切**：SVG 用 `viewBox 1440×900` + `preserveAspectRatio="slice"` 铺满，宽高比 > 1.6 时上下各裁掉 `(900 − 720 / 宽高比) / 2` 个 viewBox 单位；星座顶部节点在 `y=74`，21:9 下直接变负。按 `min-aspect-ratio` 分三档给 `.auth-decor__constellation` 加 `translateY` 补偿。

> **验证**：`eslint` 0 problems；`vite build` 通过（仅剩 chunk 体积提示）；`CheckStructureTree` 515/515 无漂移；`CheckConfigRegistry` 全绿。

### V3.6.28 (2026-10-26) — 瓦片下载能力迁至独立节点（腾讯云临时方案，走 8443 端口）

> 方案与实测详见 `Docs/Architecture/download-service.md`。

> **背景**：V3.6.5 起 HF Space 因平台政策删除 `backend/domains/tiles/download/` 与 `/proxy/*`，下载入口失效（调用返回 404）。现由**腾讯云临时节点**承接下载能力——该机器为活动赠送、**有效期一个月**、内存较大，仅用于验证与过渡。
> **职责划分**：`vpn.negiao.cn`（香港 VPS）只做**瓦片纠偏/直通代理**；`gis.negiao.cn`（腾讯云）只做**下载任务接口**。两者互不承担对方职责。
> **前端**：新增 `VITE_DOWNLOAD_SERVICE_URL`（`src/config/publicRuntime.ts` 的 `DOWNLOAD_SERVICE_BASE_URL`），`src/api/download.js` 据此在「远端节点」与「本机后端」之间切换 axios 实例；`MapDownloader.vue` 的 `buildDownloadUrl` 同步改用该基址。两条路径方法/路径/请求体一致，未配置时回落本机。
> **端口为何是 8443**：`negiao.cn` 未做 ICP 备案，托管在 Cloudflare（仅 DNS）。子域指向大陆服务器时，**443 会在 SNI 层被拦截**（带 `SNI=gis.negiao.cn` 的请求 100% RST，6/6；无 SNI 的纯 IP + Host 头 100% 200），而 **8443 不触发该拦截**（实测 3/3 → 200，约 0.65s）。因此采用 `https://gis.negiao.cn:8443`。
> **实测（8443 全链路）**：`estimate-tiles` → `{"status":"success","tile_count":24}`；建任务 → 轮询 `pending→downloading→success`；取文件 → `200 image/tiff` 951 B（魔数 `II*\0` 合法 GeoTIFF）；`content-disposition: attachment; filename*=UTF-8''v3628-verify_200m_10_26_11.tif`；CORS 反射 `https://webgis.negiao.cn` + `Expose-Headers: Content-Disposition, Content-Length`。
> **注意**：Cloudflare **橙云代理不能替代 8443**——CF 回源必带原域名 SNI，`--resolve` 实验已 3/3 复现失败（预期 522/525）；`Flexible` 模式走 HTTP 回源，同样被 Host 层拦截。
> **临时性风险**：节点为一个月免费资源，到期需迁移；正解是完成 ICP 备案或把下载服务并入香港 VPS。
> **验证**：`tsc --noEmit` 0 error、`eslint` 0 problems、双门禁通过。

### V3.6.27 (2026-10-25) — 船舶网海图改走通用代理 + Dependabot 策略收敛（只收 major）

> 本版本**合并同日两项独立改动**（过程中曾分别记为 3.6.27 / 3.6.28，按「同一批次不得拆成多个版本号」统一计入 V3.6.27）。
> 过程记录：
> - `Docs/LLM_record/26-10/2026-10-25/2026-10-25-ships66-proxy-removal.md`（专用海图端点下线）
> - `Docs/LLM_record/26-10/2026-10-25/2026-10-25-dependabot-pr-policy.md`（Dependabot 只收 major）

#### ① 船舶网海图改走通用代理（删除专用 ships66 端点）

> **动机**：`/tiles/ships66/{z}/{x}/{y}.png` 是为单一底图做的专用代理，收益极低、维护成本高（需要独立上游模板配置 + nginx location + systemd env，任一漏配即整条链路静默失效）。通用 `/proxy/{上游URL}` 已能原样代理该上游，无需专设端点。
> **前端**：`basemapConfig.ts` 的 `ships66` 预设由 `backendTilesUrl('ships66/{z}/{x}/{y}.png')` 改为 `tileProxyUrl('http://g3.ships66.com/maps/one/{z}/{x}/{y}.png')`，即 `https://vpn.negiao.cn/proxy/http://g3.ships66.com/maps/one/{z}/{x}/{y}.png`。上游仅支持 http，故显式写 `http://`（代理侧按原样透传协议）。
> **删除死代码**：`publicRuntime.ts` 的 `backendTilesUrl()`（仅 ships66 使用）一并移除，避免留下指向已下线端点的 helper。
> **后端（tile-proxy 仓库 + vpn 部署副本）**：删除 `routes_passthrough.py` 的专用海图路由（69/70 行）与随之失效的 `get_str` 导入、`domains/tiles/__init__.py` 文档串；删除 `docs/configuration.md` 的 `SHIPS66_TILE_URL_TEMPLATE` 条目与 `.env.example` 示例。
> **部署面（vpn.negiao.cn）**：移除 `ops/tile-proxy.service` 的 `Environment=SHIPS66_TILE_URL_TEMPLATE`、移除 `ops/nginx-vpn.negiao.cn` 的 `location /tiles/`（该 location 今日刚加，专用端点下线后即无用）。
> **验证**：通用代理线上实测 3/3 → `200 image/png`（4469B，约 0.45s），源站直连与经本机 nginx 均 200；前端 `tsc` 0 error、`eslint` 0 problems、构建通过。
> **注意**：`/tiles/ships66/...` 现在返回 404（端点已下线），前端需发布 V3.6.27 后才切到新路径。

#### ② Dependabot 策略收敛：只收 major 大版本更新 + 机器人不合并 main 核查

> **动机**：用户明确「只接收大版本（major）依赖更新 PR，minor/patch 一律不发，否则每天刷消息」。V3.6.26 已用 ignore 屏蔽 minor/patch，本次任务核查确认该策略正确，并补齐「机器人不合并进 main」的保证与证据。
> **时间线证据**：V3.6.25（12:21）曾用 groups 归组，但安全更新不受 schedule 约束，12:26/12:27 安全 PR #42/#43 仍被创建 → groups 压不住每日噪音；V3.6.26（14:27）改 ignore 一刀切后才根治。
> **核查结论（gh CLI）**：`allow_auto_merge=false`、rulesets 为空、分支保护无 required checks、无 auto-merge workflow；历史依赖 PR #33/#34/#35 合并 actor 均为账号本人（人工点击）→ 仓库层面机器人无法自动合入 main。唯一不可经 API 核查的是 Copilot coding agent 的 auto-merge 开关（需网页确认关闭）。
> **修改**：① 保留两处 `ignore`（version-update:semver-minor/patch），只允许 major 更新出 PR；② 头部注释补充「不合并、不推 main」核查证据与 Copilot 关闭指引；③ 整理 6 条残留 dependabot 远程分支的清理命令（见日志交接块）。
> **验证**：`CheckStructureTree.py` / `CheckConfigRegistry.py` 门禁通过、平台红线自查全绿；下一次 weekly 调度（周一 09:00 Asia/Shanghai）实机观察确认只有 major 出 PR。

### V3.6.26 (2026-10-25) — 3D Tiles 贴地三项修复（沉入地形 / GLB 高程 / 大面积优化）+ 图层动作可诊断性

> 本版本**合并同日三项独立修复**（过程中曾分别记为 3.6.26 / 3.6.27 / 3.6.28，为避免同日多次递增，统一计入 V3.6.26）。
> 过程记录：
> - `Docs/LLM_record/26-10/2026-10-25/2026-10-25-tileset-sink-and-toc-actions.md`（3D Tiles 沉入地形 + 图层动作可诊断性）
> - `Docs/LLM_record/26-10/2026-10-25/2026-10-25-gltf-height-offset-fix.md`（GLB 高程滑杆修复）
> - `Docs/LLM_record/26-10/2026-10-25/2026-10-25-tileset-large-area-fit.md`（大面积 / 大起伏贴地优化 P0 + P1）

#### ① 3D Tiles 沉到地形以下修复 + 图层动作可诊断性

> 过程见 `Docs/LLM_record/26-10/2026-10-25/2026-10-25-tileset-sink-and-toc-actions.md`。
> **现象**：三维数据（3D Tiles）导入后，① 瓦片集沉到地形以下；② TOC 里透明度、高程滑杆等 action 拉动后场景无任何变化。
> **根因分析（贴地）**：`estimateTerrainOffset` 把 `sampleTerrainBatch` 的返回**无条件**当作真实地形。地形瓦片尚未就绪的窗口期（刚切换地形、自定义 provider 首帧、`mostDetailed` 回落到椭球占位），整批采样会返回 0 高程；此时若数据基底明显不在地表 0（倾斜摄影常见底部 50 m+），中位偏移 `est.offset = 0 − baseH` 为负，`buildVerticalTranslation` 就把整栋模型**下压**到真实地表以下。这解释了「导入后沉到地形下面」。
> **修复**：`estimateTerrainOffset` 增加防御判据——**全部采样 ≈ 0 且基底显著非 0（>1 m）→ 视为采样不可用**，`return null`，调用方据此保持数据原始位置并给出可操作提示（地形就绪后用「贴合地形」或高程滑杆手动校正），而不是施加一个破坏性的负向平移。
> **关于「action 无效」**：逐段核验了 TOC → `useTreeActionDispatcher` → `handleCesiumLayerTreeAction`（`cesium:` 前缀剥离正确）→ `cesiumLayers` store（`3dtiles` 在 `OPACITY_SUPPORTED_TYPES` 内、记录由 `syncFromImport` 建档）→ 容器 adapter（setup 期注册、`findImportRecord` 命中）→ `setRecordOpacity` / `setTilesetHeight`，**静态链路完整、无断点**。据此判断「action 无效」很可能是**瓦片集沉在地形下不可见**造成的感知问题（对不可见对象改透明度自然看不到反馈）；若修复后仍复现，则为运行时状态问题，见下条。
> **可诊断性加固（§2.8 禁止静默降级）**：`cesiumLayers.setVisible / setOpacity / setBaseHeight` 与容器 `setBaseHeight` 原本在「记录缺失 / adapter 未注册 / 类型不支持透明度」时静默 `return`，现全部改为 `console.warn` 并带上 id 与类型。这样一旦链路在运行期断开，控制台会直接指出断点（`找不到记录` / `adapter 未注册` / `该类型不支持透明度` / `找不到句柄记录`），无需盲猜。
> **顺带清理**：`fitTilesetToTerrain` 与 `refitTilesetToTerrain` 各有一处**重复的 `console.warn` 块**与**重复赋值**（`offset` / `terrainElevation` 连续赋值两次），为历史编辑残留，已合并；`refitTilesetToTerrain` 的 `let offset = 0 / let terrainElevation = null` 初值属死赋值（椭球分支提前 return），已改为无初值声明，消除该文件 2 个 ESLint `no-useless-assignment` error。
> **验证**：`tsc --noEmit` 0 error；`eslint`（cesiumLayers / tilesetLoader / CesiumContainer）0 problems；`vite build` 4401 modules 通过。**贴地效果与 TOC 交互需真机复验**，Agent 侧无法构造地形未就绪窗口。

#### ② GLB 高程滑杆修复（`ModelGraphics` 无 `height` 属性）

> 过程见 `Docs/LLM_record/26-10/2026-10-25/2026-10-25-gltf-height-offset-fix.md`。
> **现象**：TOC 中拖动 GLB 图层的高程滑杆，模型无任何位移。
> **根因（实测证据）**：Cesium `ModelGraphics` **没有 `height` 属性**。在本仓库实际使用的 Cesium 1.146 构建（`public/cesium/Cesium.js`）中解析该类体，属性集只有 `heightReference` / `heightReferenceSubscription`，**不存在 `height` / `heightSubscription`**。历史实现 `setModelHeightOffset` 写的是：
> ```js
> entity.model.heightReference = RELATIVE_TO_GROUND;
> entity.model.height = offset;   // ← 非 schema 字段，Cesium 从不读取
> ```
> 于是只有 `heightReference` 生效（把模型从 CLAMP 切成 RELATIVE_TO_GROUND），而 `height` 被静默丢弃 → 滑杆拖动零位移。
> **补充背景**：重构前该滑杆走 `handleDataSetHeight → dataImport.setTilesetHeight`，而 `setTilesetHeight` 内部 `if (record.type !== '3dtiles') return`，**GLB 从一开始就没有可用的高程通道**。V3.6.24 的贴地统一化补了 `modelGroundStrategy`，但落到同一个无效属性上。
> **修复**：高度改写进 **position 的 z 分量**，由 `heightReference` 解释语义——`RELATIVE_TO_GROUND` 时 z = 离地高度（随地形起伏跟随，可整体抬升），`CLAMP_TO_GROUND` 时 z 被忽略（模型原点贴地）。保留负值以兑现能力表 `offsetRange: {min:-20,max:200}` 的下沉区间。
> **配套修正**：
> ① 首次调用**自愈式**记录 `record.modelBaseHeight`（取当前 position 高度），作为 `reset` 的恢复基准——避免把语义高度 50 m 的模型重置到 0，且无需改 3 条加载路径；
> ② `loadGLTF` / `loadGltfFromUrl` 建档时写入 `modelHeightOffset` 与 `modelBaseHeight`，使 TOC 滑杆初值等于导入语义高度（此前恒为 0，首次拖动会跳变）；
> ③ `modelGroundStrategy.fit` 在偏移未知时改传 `null`（= 恢复原始高度）而非 `0`——原实现会在导入期把语义高度 50 m 的模型直接压到地面。
> **验证**：`tsc --noEmit` 0 error；`eslint`（gltfLoader / modelGroundStrategy）0 problems；`vite build` 通过；全仓已无 `model.height =` 写入残留。**模型位移效果需真机复验**。

#### ③ 大面积 / 大起伏贴地优化（P0 + P1）

> 方案见 `Docs/TODO/2026-10-25-tileset-large-area-terrain-fit-plan.md`；过程见 `Docs/LLM_record/26-10/2026-10-25/2026-10-25-tileset-large-area-fit.md`。
> **问题**：大面积（城市级）且地形起伏大的区域，3D Tiles 贴地后局部悬空、局部埋入。
> **根因**：不是算法写错，而是**目标函数选错**。当前取 `d = 地形 − 基底` 的**中位数**作为整块刚性平移量。单一平移在数学上无法同时满足「不嵌入」与「不悬空」——二者下界由 `d` 的跨度决定；中位数最小化平均绝对误差，把误差均分两侧，于是**一半基底埋在坡里**。模拟（10 km²、高差约 400 m、256 采样点，`d` 跨度 343 m）：p50 → 嵌入率 **50%**、最大埋深 **147.8 m**；p75 → 25% / 83.7 m；p90 → 10.2% / 64.8 m；`max`（零嵌入）→ 0% 但最大悬空 343 m（观感更差）。
> **P0 目标函数修正**：`estimateTerrainOffset` 改为**面积加权分位数**，默认 **p75**（人眼对「被埋」远比对「略悬空」敏感）；`bvToBaseSample` 为 region / box / sphere 三路采样补充**水平足迹面积**权重，避免高密度小瓦片拉偏分位；新增**残余高差画像** `fitResidual`（跨度 / 嵌入率 / 最大埋深 / 最大悬空 / 是否区域化），跨度 > 50 m 时主动 toast 告知「单一平移无法完全贴合，可用『贴合到当前视野』分区校正」——把算法固有局限显式告知，而不是让用户误以为「没贴好」。残余画像随记录持久化（导入期 7 处 + record 字段）。
> **P1 区域化贴合（新能力）**：TOC 右键新增 **「贴合到当前视野」**。`estimateTerrainOffset` 支持 `region` 过滤，只对视野内的基底采样求偏移（命中 < 8 点则退回整幅并告警）；链路为 `contextMenu → commandDispatcher('terrain-fit-view') → cesiumTocActions → cesiumLayers.fitToTerrainInView → adapter → camera.computeViewRectangle → GroundCtx.region → tilesetGroundStrategy → refitTilesetToTerrain`。仅对 `3dtiles` 开放（`actions.fitTerrainInView`）。
> **为什么 P1 是关键**：用户对大面积数据的真实诉求通常是「当前关注的那一片贴合」。采样范围收敛后 `d` 跨度从 343 m 降到该区实际高差（通常 < 50 m），现有估算已足够；且不改渲染架构、复用现成滑杆，风险最低。
> **验证**：`tsc --noEmit` 0 error；`eslint`（10 个改动文件）0 problems；`vite build` 4401 modules 通过。**贴地效果与右键入口需真机复验**。
> **未做**：P2（分区多 tileset 实例）与 P3（离线切分）保留在方案文档，P2 需先实测「N 份实例是否重复驻留瓦片」再决定。

#### ④ 线上白屏修复：Jekyll 丢弃 `_` 开头的 chunk

> 过程见 `Docs/LLM_record/26-10/2026-10-25/2026-10-25-gh-pages-underscore-chunk-404.md`。
> **现象**：`https://www.negiao.cn/WebGIS/index.html` 打开白屏，`assets/_plugin-vue_export-helper-DgLP3hnZ.js` 返回 `404 (Not Found)`。
> **定位（线上实测）**：同一次构建的 `index-*.js` / `vendor-vue-*.js` / `rolldown-runtime-*.js` 全部 200，**唯独文件名以 `_` 开头的那一个 404**——排除版本错配与上传不全。
> **根因**：站点由 GitHub Pages 托管，默认以 **Jekyll** 构建，而 Jekyll 的 `EntryFilter` 会排除所有 `.` / `_` 开头的文件。唯一能关闭该行为的是**仓库根目录**的 `.nojekyll`，而 `deploy.yml` 写的是 `touch "$TARGET_DIR/.nojekyll"`（子目录无效）。`@vitejs/plugin-vue` 为异步 SFC 生成的 helper 正好以 `_` 开头，被静默丢弃。
> **为何现在才炸**：该 helper 是否单独成 chunk 取决于 Rollup 的共享判定，近期新增懒加载组件后才首次拆出。
> **与路由无关**：路由为 `createWebHashHistory`，`base` 为 `./`，子目录部署本就正确；白屏是入口 chunk 依赖 404 的表象。
> **修复**：① 构建侧 `chunkFileNames` 剥掉 chunk 名前导下划线（实测 `_plugin-vue_export-helper-DgLP3hnZ.js` → `plugin-vue_export-helper-DgLP3hnZ.js`，内容哈希不变），从产物层面根治、跨托管平台通用；② 新增 `frontend/public/.nojekyll` 随构建输出；③ `deploy.yml` 在 pages 仓库**根目录**补 `touch .nojekyll`（保留子目录那份作兼容）。
> **验证**：产物 `assets/` 已无 `_` 开头文件；`index.html` 与入口 chunk 内的全部引用逐一比对存在性，缺失 0；workflow YAML 语法通过。

### V3.6.25 (2026-10-25) — Cesium 懒加载重试修复 + OL↔Cesium 首次切换视野错乱修复 + 代码审查加固

> **版本归并说明**：本批次在暂存区曾被逐次记为 `V3.6.25 / V3.6.26 / V3.6.27` 三个版本号，而 V3.6.24 已独立提交发布——即这些改动属于 V3.6.24 之后的同一批未提交工作。按 Force_command §5「同一批次不得拆成多个版本号」并经用户明确指示「整合为统一的 V3.6.25」，本次归并为**单一版本 V3.6.25**。过程记录原样保留在 `Docs/LLM_record/` 中，不回溯改写历史日志。
>
> 过程记录：
> - `Docs/LLM_record/26-10/2026-10-25/2026-10-25-cesium-lazy-import-retry-fix.md`（懒加载重试分支修复 + dev 缓存过期诊断）
> - `Docs/LLM_record/26-10/2026-10-25/2026-10-25-cesium-view-convert-on-first-open.md`（视图转换三处时序/语义缺陷）
> - `Docs/LLM_record/26-10/2026-10-25/2026-10-25-v3.6.25-staged-consolidation.md`（本次归并 + 代码审查 + 加固）

#### 一、Cesium 懒加载重试分支必然失败（`app/composables/useLazyModules.ts`）

> **症状**：切 3D 时控制台报 `Unknown variable dynamic import: ../domains/cesium/components/CesiumContainer.vue?t=1792898003654`，且**只在首次加载已失败时出现**。
> **根因**：重试用 `import(\`…CesiumContainer.vue?t=${Date.now()}\`)` 拼接**运行时变量 specifier**，Vite 的动态导入分析只接受字符串字面量——dev 期直接抛错，构建产物里该路径亦不存在，于是每次瞬态失败都被升级为**不可恢复的硬失败**。原注释「dev server 忽略查询参数后仍能找到 chunk」的前提不成立：问题不在查询参数，而在 specifier 无法静态分析。
> **修复**：抽出唯一的 `loadCesiumContainer()`（静态字面量），重试循环 `attempt 0..maxRetries` 复用同一 specifier——失败的模块不进浏览器模块表，重新 import 会真实重发请求，「破缓存」本属伪需求；瞬态判据补齐 Firefox / Safari / 通用 `NetworkError` 措辞；新增 `150ms × n` 退避给 dev server 重启留恢复窗口；非瞬态错误立即上抛不浪费等待。
> **诊断结论**：修复后仍复现的瞬态失败**不是代码缺陷**，而是 dev 环境状态——① 模块图过期（dev server 在 4 个文件 `.js→.ts` 重命名前已启动，缓存的旧路径 404）；② `.vite/deps` 预构建缓存早于 lockfile 变更，触发 full-reload 使进行中的动态 import 作废。恢复方式：清 `node_modules/.vite` 后 `npm run dev -- --force`。

#### 二、OL→Cesium 首次切换视野错乱（`app/HomeView.vue`、`ol/components/MapContainer.vue`）

> **背景**：用户反馈「OL 初始进入是全国范围，进入 Cesium 后视图缩放级别完全不对，且第一次打开时总是有问题」。先用真实代码实测换算公式（zoom 4 → 7,514 km、zoom 9 → 235 km、zoom 17 → 917 m）确认**公式无误**，问题全在**语义与时序**。两种方向相反的故障并存，触发条件同为「首次进入时 OL 尚未稳定」。
> **故障一 · 过远**：换算输入取自未稳定的实时视图。`applyDeferredUrlParams` 在 Phase 5 才应用 URL 参数且用 500ms 动画，此前实时视图仍是 `INITIAL_VIEW.zoom = 4`；且 `markInitialRestoreApplied()` 在动画**开始时**即置位，「恢复已标记完成」≠「视图已到位」，动画中途读到的是插值 zoom。实测目标 zoom=9 时按默认 zoom=4 换算得 7,514,323 m（偏 **32 倍**）、目标 zoom=12 时偏 **256 倍**。修复：`MapContainer` 暴露 `isStartupViewSettled()`（启动恢复已处理 + 无动画/交互）；未稳定时改以 URL 自带的 OL 语义参数换算——URL 是本次导航的权威输入，不依赖任何初始化时序，因此无需「等初始化完成再切换」而阻塞 0.5~3 秒。
> **故障二 · 过近**：`is3DMode` 在 `await ensureCesiumLoaded()` **之后**才置 true，而 OL 的同步开关是 `:url-sync-enabled="!is3DMode"`，于是整个冷加载窗口内 OL 仍在同步态；`syncUrlFromMap` 用 `buildQuery` 写出 `view=ol & z=<缩放级别>` 覆盖刚写入的米制 z，Cesium 起来后把 `z=4` 当作 4 米相机高度 → 贴地街区级。冷加载窗口最长，故「第一次打开必现」。修复：新增 `isEngineSwitching` 标志，切换窗口内冻结 OL 写回；用独立标志而非提前置 `is3DMode`，避免加载失败时残留 3D 态。
> **故障三 · 回滚污染**：加载失败时只把 `view` 改回 `ol`、保留米制 `z`，写出「`view=ol` + `z=4417358.84`」混合态；下次 `validateViewZ` 按 OL 缩放级别（0~30）校验把该 z 判非法置 `null`，`getValidCoordinateParams` 随之回落硬编码 `z: 17`，视野整体失真。修复：切换前捕获 `getCurrentQuerySnapshot` 快照，失败时以快照无损还原（不依赖任何换算）。
> **已知未闭环**：历史污染链接（`view=cesium&z=4.00&cv=…`）不会自动纠正（`cv` 存在时无法用启发式判定 z 语义），需手动缩放一次或删掉 URL 的 `z`；`z: 17` 硬编码兜底与 `MIN_CAMERA_HEIGHT = 1` 偏宽松两项已记 TODO。

#### 三、本次归并的代码审查与加固（三处潜在缺陷）

> ① **URL 语义误读**（`buildCesiumQueryPatchFromOl`）：新增的 URL 兜底把 `z` 无条件当作 OL 缩放级别。若 URL 本身已是 `view=cesium`（启动直达 3D、或对同一视图的重复请求），其 `z` 是**米制高度**——小值（如 `z=20`）会被换算成数百米并写入 `lastOlToCesiumTarget`，随后 Precision 校正环按错误目标把相机推离原位。修复：入口先判 `getCurrentMapView() === cesium`，直接透传 URL 米制 z 并清空校正目标。
> ② **切换标志异常泄漏**（`setMapView`）：`isEngineSwitching` 原为手工置位/复位，而切换流程含多次 `await`（router.replace / 分块加载 / Precision 校正环），任一处抛异常都会让标志永久为 `true`，导致 OL 的 URL 写回长期失效。修复：拆为 `runMapViewSwitch`（纯流程）+ `setMapView`（`try/finally` 保证复位）。
> ③ **地图实例未就绪被误判为「已稳定」**（`MapContainer.isStartupViewSettled`）：地图尚未创建时 `getView()` 为 `undefined`，原实现返回 `true`，调用方因此放弃 URL 兜底并退到默认相机高度——恰是「过远」故障的成因之一。修复：实例不存在时返回 `false`。

#### 四、依赖与 CI 配置（并入本版本的依赖治理）

> **新增 `.github/dependabot.yml`**：此前仓库无此文件，仅靠 GitHub 的 security updates 被动触发，版本更新与安全更新混在一起，且 uv 生态因 `requires-python` 配置错误长期解析失败（见本版本归属的 Pillow 修复）。
> **并入 6 个 Dependabot PR**：#36 后端组（fastapi 0.159.1 / pandas 3.0.6 / python-multipart 0.0.32 等 9 项）、#37 前端组（cesium 1.146 / ol 10.11 / three 0.186 / vue 3.5.44 等 19 项）、#38 `rollup-plugin-visualizer` 7.1.1、#39 `@eslint/js` 10.0.1、#40 pinia 4.1.0、#41 vue-router 5.4.0。
> **连带升级构建链**：`vue-router@5` 的 peer 要求 `vite ^7.3 || ^8`，故 vite 6.4.5 → **8.3.5**（打包器由 rollup 切换为 **rolldown**）、`@vitejs/plugin-vue` 6.0.10、`vite-plugin-vue-devtools` 8.2.1。
> **适配 Vite 8 的压缩器**：`minify: 'esbuild'` 在 Vite 8 已失效（esbuild 不再内置），而 oxc 压缩器不支持 `drop`（实测产物残留 35 处 `console.log`）——改用 Vite 8 仍原生支持的 **terser**，配 `terserOptions.compress.drop_console/drop_debugger`，并移除顶层已失效的 `esbuild:` 选项；新增 devDependency `terser ^5.51.2`。
> **修复 peer 冲突**：`@loaders.gl/draco` 未随 core/gltf 升级，`4.4.3` 要求 `core ~4.4.0`，已对齐至 `^4.5.4`。
> **更新策略调整（降噪）**：Dependabot 的 **security updates 不受 schedule 约束**——收录新 advisory 即开 PR，表现为「每天冒几个 PR」。故策略改为 **只跟 major**：`ignore` 掉所有依赖的 `semver-minor` / `semver-patch`，`open-pull-requests-limit` 降至 3，并移除原 minor/patch 归组。
> ⚠️ **代价**：`ignore` 对 version-updates 与 security-updates 同时生效，minor/patch 级安全补丁不再自动出 PR，需定期人工复查 `security/dependabot`；若需恢复，删掉两处 `ignore` 块即可。同时 0.x 包（katex 0.19、lil-gui 0.21、@dimforge/rapier3d-compat 0.21 等）的 minor 更新也会被一并抑制。

#### 验证

> `tsc --noEmit` **0 error**；`eslint`（HomeView / MapContainer / useLazyModules）**0 problems**（MapContainer:1716 `no-useless-assignment` 为既有问题，非本次引入，已记 TODO）；`vite build` **4401 modules** 通过；`CheckStructureTree.py` / `CheckConfigRegistry.py` 双门禁通过；§11.2 平台红线四条自查全绿。
> **未做**：浏览器级运行时验证（项目无前端测试，本机 playwright 不可用），重试生效与视野换算属「静态推断 + 构建验证」，需用户实机复验。

### V3.6.24 (2026-10-25) — Cesium 绘制/测量完整化 + 贴地统一化 + 图层样式与 TOC 能力对齐 + TS 迁移

> **版本归并说明**：本批次在暂存区曾被逐次记为 `V3.6.24 / V3.6.25 / V3.6.26 / V3.6.27 / V3.6.28` 五个版本号，而 HEAD 实际停留在 `V3.6.23`——即五份改动从未分开发版，属于同一批未提交工作。按 Force_command §5「一次 L2/L3 任务 +1 修订号、同日不合并」的反向要求（同一批次不得拆成多个版本号），并经用户明确指示「整合为一个统一的版本 V3.6.24」，本次归并为**单一版本 V3.6.24**。各阶段的过程记录仍按原样保留在 `Docs/LLM_record/` 中，不回溯改写历史日志。
>
> 过程记录：
> - `Docs/LLM_record/26-10/2026-10-25/2026-10-25-cesium-draw-measure-full-migration.md`（绘制/测量迁移、样式编辑、地形贴合、贴地统一化）
> - `Docs/LLM_record/26-10/2026-10-25/2026-10-25-ts-first-dod-gate.md`（TS 优先纳入 DoD）
> - `Docs/LLM_record/26-10/2026-10-25/2026-10-25-v3.6.24-staged-consolidation.md`（本次归并 + 审查修复 + TS 迁移）
> - 方案：`Docs/TODO/archive/cesium-ground-placement-unification-plan.md`

#### 一、绘制 / 测量完整化（三维侧对齐 Demo 全能力）

> **背景**：3D 侧绘制/测量停留在引擎感知迁移 P0 的最小实现（点 / 线 / 面 + 测距 / 测面），矩形、圆、测高距、方位角在 3D 一律降级 toast；测量开关、结果读数、样式控制在 3D 完全缺失。本次以 `Docs/Demo/draw_manager.html` 为功能基准完整迁移。
> **类型扩展**：`Point | LineString | Polygon | Rectangle | Circle | MeasureDistance | MeasureArea | MeasureHeight | MeasureAzimuth` 共 9 种交互类型；OL 侧 `CircleOutline` 经别名归一为 `Circle`，HomeView 的引擎路由对两套命名无感。
> **三态交互状态机**：`multi`（逐点，双击 / 右击 / 面板「完成」结束）、`anchor`（首点定锚 + 移动预览 + 次点确认，矩形 / 圆）、`two-point`（两点即完成，测高距 / 方位角）。
> **测量开关**：`measure / showArea / showPerimeter` 三档；总开关关闭 = 纯绘制；改开关对既有成品即时重算标注，无需重绘。
> **引擎感知面板**：`ControlsPanel` 新增 `engine` prop，3D 下绘制 / 测量子面板切换为 `CesiumDrawMeasurePanel`（`variant=draw|measure` 双形态），2D 保持 OL `DrawPanel` / `MeasurePanel` 零改动；面板只写 Pinia store + emit 动作，动作经 HomeView 统一裁决后转发。
> **新增能力**：结果读数（面积 / 周长 / 长度 / 半径 / 东西·南北跨度 / 垂直·水平·斜距 / 方位角 / 起终点高程）、测量记录（上限 20 条，清图不清记录）、GeoJSON 导出、坐标复制、样式即时回放（填充色 / 透明度 / 边线色 / 宽度 / 顶点）。
> **测量口径**：测距沿用 `EllipsoidGeodesic.surfaceDistance`，测面 ENU 等距投影 shoelace；矩形跨度、圆环、方位角、面积重心落 `utils/drawGeometry.ts`（零 Cesium 依赖，便于 tsc 与单测）；单位格式化复用 `@common/map-view/units`（尊重用户 metric/imperial 偏好），未复制 Demo 的格式化函数。

#### 二、Cesium 图层样式编辑 + TOC 右键能力对齐 OL

> **背景**：侧栏「样式」页签只列 OL 图层，三维图层无法改样式；三维节点右键仅有「查看 / 缩放 / 移除 / 重命名 / 透明度 / 高程 / 材质 / 重定位 / 拉伸」，而 OL 节点有样式、标注、复制坐标、导出等多组动作。
> **样式编辑**：`useLayerStore.editableLayers` 增列可着色的三维记录（id 形如 `cesium:<recordId>`，名称带 `[3D]` 前缀）；`TOCPanel.applyStyle/applyTemplate` 按 id 前缀三路分流；新增 `update-cesium-layer-style` 事件经 `SidePanel → HomeView → CesiumContainer.updateCesiumLayerStyle` 落到元数据店 `setStyle`。着色分两条实现：绘制成品走管理器 `updateStyleById`（按 id 定向，不污染后续绘制默认样式），导入矢量走 `applyVectorDataSourceStyle`（逐实体换色，只替换纯色材质，虚线/箭头/贴图保留原语义；换色后主动失效透明度快照，避免「改色后拖透明度又跳回旧色」）。
> **修复回放缺陷**：`drawEntityFactory.applyStyleToHandle` 原实现只写线宽、颜色始终回放建档时快照，导致「改颜色被静默吞掉」。改为写入当前样式并同步回写描述表 `hexColor/baseAlpha`，保证后续透明度按新基色重算。
> **TOC 右键扩展**：`cesiumLayerNodeBuilder` 按类型语义开放 `style / label / copyCoordinates / exportLayerData(CSV/TXT/GeoJSON/KML) / soloEvent`，保留 `setHeight / setMaterial / reposition / stretchHeight`；`cesiumLayers` 新增 `setStyle / setLabelVisible / solo / copyCoordinates / exportData / fitToTerrain / resetTerrainFit / requestAttributeTable / editFeature` 与 `isCesiumStyleSupportedType / isCesiumVectorType` 判据；`cesiumTocActions` 补齐对应分支。
> **修复动作被吞**：`cesiumTocActions` 原 `default: true` 会把 `cesium:` 节点的一切新动作（含 `set-style-target`、批量操作）静默吞掉——改为 `return false` 交回通用分发器，这是「右键没反应」的根因之一。
> **新增工具**：`utils/cesiumLayerSerialization.ts`（实体 → GeoJSON/CSV/TXT/KML，动态属性按当前时刻取值）、`utils/browserIo.ts`（剪贴板兜底 + 文件落盘）。

#### 三、三维地形贴合 + 属性表 / 要素编辑 / KML 导出

> **背景（用户痛点）**：Cesium 默认开启地形，且 `globe.depthTestAgainstTerrain = true`，任何低于地表的图元都**不可见**。排查发现矢量 / glTF / 3D Tiles 各自已有贴地机制，真正的缺口有两处：
> ① **地形异步就绪窗口**——导入发生在地形 provider 仍是 `EllipsoidTerrainProvider` 时，`clampToGround` 不产生任何效果，图元停在椭球 0 高程；`terrainProviderChanged` 监听原先只重贴 3D Tiles，**不补做矢量**，于是整批矢量被地形挡住；
> ② **glTF 原点在几何中心**——`CLAMP_TO_GROUND` 把模型原点钉在地表，中心原点的模型必然「半截入土」。
> **地形贴合统一动作**：按类型分派——矢量走实体级 `clampToGround`（幂等）、3D Tiles 走既有基底采样配准、glTF 走 `RELATIVE_TO_GROUND + 偏移`；`resetGroundPlacement` 反向恢复（矢量取消 clamp、3D Tiles `modelMatrix` 复位、glTF 回 CLAMP_TO_GROUND）。TOC 右键新增「贴合地形 / 恢复原始高程」，`tif/imagery` 无高程语义不显示。
> **glTF 高程滑杆**：`setHeight` 能力开放给 glTF，`setBaseHeight` 分流到「相对地形偏移」（值域 −20~200），解决中心原点模型埋地。
> **属性表**：`CesiumAttributeTableDialog.vue` 只读表格 + 关键词搜索 + 100 行/页分页 + 行点击 `flyTo` 要素；数据由 `collectEntityProperties` 从 `entity.properties` 提取（5000 行上限，动态属性按当前时刻取值）。刻意不做可编辑态——3D 侧没有属性写回通道，编辑会造成静默丢失。
> **要素编辑**：绘制成品支持顶点拖拽（`startVertexEdit`），拖拽期间锁相机，`LEFT_UP` 提交并重算面积 / 周长 / 长度、刷新标注、回写面板读数；测高距 / 方位角 / 矩形 / 圆含派生几何暂不开放（判据统一为 `drawMeasureSpec.EDITABLE_TYPES`）；导入矢量为只读并明确提示。
> **KML 导出**：`buildKML` 输出 KML 2.2（Placemark + 统一样式，XML 转义），`canExportKML` 对矢量类开放。

#### 四、贴地逻辑统一化（L3 架构重构）

> **重构前审计**：`clampToGround` 63 处 / 12 文件、`heightReference` 40 处 / 10 文件，合计 **103 处直写、14 个文件**；贴地入口函数 **8 个**（`isTerrainEnabled` / `clampEntityToGround` / `clampDataSourceToGround` / `forceDataSourceClampToGround` / `fitTilesetToTerrain` / `refitTilesetToTerrain` / `fitLayerToTerrain` / `setModelHeightOffset`），语义重叠、实现各异。
> **根因**：① 贴地是「加载的副作用」而非一等公民；② 能力判据散落 4 处；③ 时序无人统管（地形未就绪时静默返回 0）；④ 自动入口与手动入口是两套代码；⑤ 无能力自描述。
> **四层架构**：
> - `groundPlacementCapabilities.ts`（纯数据，零依赖）—— **能力单一事实来源**，含 `GROUND_MODE/REASON`、能力表、`VECTOR_GROUND_LOAD_OPTIONS`；
> - `groundPlacementRegistry.ts` —— 类型 → 策略注册表，策略只提供行为，能力从能力表取；`findMissingStrategies()` 供启动自检；
> - `groundPlacementService.ts` —— **唯一门面**：`applyOnImport / fit / reset / setOffset / getOffset / reapplyAllOnTerrainChange / flushPending`；
> - `terrainReadiness.ts` —— **唯一时序权威**：地形就绪判定 + 按 recordId 去重的补做队列，全局仅此一处调用 `isTerrainEnabled`。
> **三个策略**：`vectorGroundStrategy`（geojson/kml/kmz/czml/shp/wayline）、`tilesetGroundStrategy`（3D Tiles，只编排不重写内部配准）、`modelGroundStrategy`（glTF 相对地形 + 偏移）。`draw/route` 标 `mode: none`（自身已贴地，不参与导入链路）。
> **调用方收敛**：`useCesiumDataImport` 改为监听 `loadedDataSources` 新增记录后统一 `applyOnImport`；`terrainProviderChanged` 改为 `reapplyAllOnTerrainChange` + 清队列；4 个 loader 的 `clampToGround: true` 改为消费 `VECTOR_GROUND_LOAD_OPTIONS`；`cesiumLayerNodeBuilder` 的 `fitTerrain / resetTerrain / setHeight / heightRange / baseHeight` 全部改读 `getGroundCapability`；容器 adapter 的 `setBaseHeight` 由类型分支改为门面调用。
> **顺带修复**：`setBaseHeight` 的 glTF 分支曾回调 `cesiumLayersStore.setBaseHeight`，与 store → adapter 调用链形成**无限递归**，随统一入口一并消除。
> **删除**：`terrainFitService.js`（被门面取代）、`cesiumLayers.isCesiumTerrainFitType`（第二份类型白名单）。

#### 五、规范补强：TS 优先纳入 DoD 门禁

> **背景**：用户要求「新增一条约束：新增逻辑代码优先使用 TS」。核查发现该约束**已存在**于 §2 硬边界第 11 条，若再追加同义条目将违反 §4 单一事实来源原则。
> **真实缺口**：① 该约束只写在硬边界里，未进 §7 DoD 收尾清单——DoD 只校验「新增 `.ts` 未引入 `tsc` 报错」，**不校验**「新建 `.js` 是否已说明动机」，约束无执行闭环；② `Guide/dev-conventions.md` 摘要第 9 条仍写作「独立 `.js` / `.ts` 文件」，方向与 §2.11 相反。
> **处置**：`Force_command.md` §7 DoD 增加检查项「新建逻辑文件已默认 `.ts`；确需新建 `.js` 逻辑文件时，交接块已写明动机（判据见 §2 第 11 条）」；`Guide/dev-conventions.md` 第 9 条改为 TS 优先表述。

#### 六、本次归并的 TypeScript 迁移

> **范围**：暂存区中**新增**的 4 个 `.js` 逻辑模块全部转为 `.ts`，从本版本起遵从「新建逻辑代码默认 TypeScript」：
> - `composables/draw/drawMeasureSpec.js → .ts`（新增 `DrawType / MeasureType / ShapeType / InteractionModel / TypeMeta` 等类型；`EDITABLE_TYPES` 收敛至此作为唯一判据）
> - `composables/draw/drawEntityFactory.js → .ts`（新增 `DrawPayload / StyledDescriptor / DrawHandle / MeasureOptions` 接口，`DrawStyleParams` 复用 store 类型避免第二份定义）
> - `utils/browserIo.js → .ts`（显式函数签名 + JSDoc 参数类型）
> - `utils/cesiumLayerSerialization.js → .ts`（新增 `LayerShape / SerializeMeta / SerializedExport / PropertyRow / PropertyTable`）
> **例外（保留 `.js`）**：`Docs/Demo/DrawManager.js` 是 `draw_manager.html` 通过 `<script src>` 直载的演示脚本，无构建链路、无法模块化，属 §2.11 明列例外；转为 `.ts` 会使 Demo 失效或需引入额外编译步骤。

#### 七、本次归并审查发现并修复的缺陷

> ① **透明度非法值导致整层「消失」**：`useCesiumDrawMeasure.setOpacity` 原用 `Number(opacity) || 0`，`undefined` / `NaN` 会被折算成 0（全透明）；改为非法值回落 1，并对 `drawEntityFactory` 的 `baseAlpha` 统一做有限性兜底（`baseAlpha` 为 `undefined` 时 `withAlpha(NaN)` 会让实体整片不可见）。
> ② **矢量线色改不动**：`applyVectorDataSourceStyle` 判定「纯色材质」时只认 `ColorMaterialProperty`，而 GeoJSON / KML 载入后的 `polyline.material` 常是裸 `Color` 实例，导致这类图层改色被静默跳过；补上 `instanceof Cesium.Color` 分支。
> ③ **TOC「编辑要素」出现在不支持的类型上**：原判据只有 `category === 'draw'`，矩形 / 圆 / 测高距 / 方位角同样命中，点开必然提示「不支持」。`CesiumLayerRecord` 新增 `shapeType` 字段承载具体几何类型，节点能力位改读 `drawMeasureSpec.EDITABLE_TYPES`，与管理器共用同一份判据。
> ④ **`_rsvcSetHeight` 悬空引用**：`setBaseHeight` 改走门面后删除该变量，全文件已无残留引用（已核验 0 处）。

#### 验证

> `tsc --noEmit` **0 error**；`eslint`（draw / terrain / dataImport / stores / toc-adapters / locales / 新增组件）**0 problems**；`vite build` **4277 modules** 通过；`CheckStructureTree.py`（512 条目 / 512 文件 / 漏登记 0 / 幽灵 0）与 `CheckConfigRegistry.py`（B1–B4 + F1–F3 全通过）双门禁通过；§11.2 平台红线四条自查全绿。
> 场景交互（贴地、顶点拖拽、属性表定位、样式即时生效、坐标导出）**需真机复验**，Agent 侧未做真机验证。

### V3.6.23 (2026-10-22) — README 全量核对与事实修正（纯文档版）

> 完整逐跳核对过程见 `Docs/LLM_record/26-10/2026-10-22/2026-10-22-readme-sync-review.md`；以下为归档摘要。

> **背景**：README 数月未系统性核对，期间积累大量小功能与结构变更。本次逐节对照代码实测，修正所有与实际不符的表述。
> **关键修复——版本号机器读取源恢复**：`frontend/vite.config.js` 构建时以正则 `/当前版本[^\d]*(\d+\.\d+\.\d+)/` 从 README「项目简介」行提取 `__APP_VERSION__`，而本轮大改后的 README 把该行「（当前版本 V3.6.22）」标识改丢了——不报错、静默回退 `V0.0.0`，前端版本展示会失真。已按 Force_command §5 恢复该行格式。
> **事实修正清单**（每项均经代码实测）：
> ① 底图源：「96 个图层定义」→ 实测 `LAYER_SOURCE_DEFINITIONS` 106 个唯一 id（90 个预设不变）；
> ② 账号体系：补 Hugging Face OAuth（`auth/constants.py` `SUPPORTED_OAUTH_PROVIDERS = {google, github, huggingface}`，注册页三按钮齐备）；
> ③ 侧栏标签页：修正为实际 8 个——`info` 默认页即新闻热榜（SidePanel.vue 模板实测），原列表把「信息」与「新闻热榜」并列为两个；
> ④ 本地开发镜像：Docker Hub 实测存在 `V3.5`（2026-08-03）与 `latest`（2026-08-23）两个标签，原文只提 V3.5；
> ⑤ 已知限制「单元测试尚未引入」更正：`backend/tests/` 已有 6 个 unittest 文件（Agent 上下文 / 配置加载 / 历史影像 / 实时统计 / SQLite 恢复 / Webhook），前端仍无；
> ⑥ 规模速览：i18n 命名空间 27 → 30（zh-CN.js 顶层块实测），Docs 篇目 548 → 549（含本次新增日志）。
> **复核确认无误的表述**：空间分析 8 算子（overlay 一文件承载交/并/差三集合运算，对外 8 算子 10 类型）、90 预设、前后端文件与行数（511/18.5万、70/2.15万）、15 组后端路由、22 个新闻平台（cls 上游 504）、9 类绘制工具、三维分析双实现、技术栈版本徽章、域名映射与代理分层说明。
> 验证：门禁 `CheckStructureTree.py` / `CheckConfigRegistry.py` 通过；纯文档改动，未触碰任何代码。

### V3.6.22 (2026-10-20) — Cesium 人物漫游对齐上游 0.2.1 + 审查加固

> 完整逐跳分析见 `Docs/LLM_record/26-10/2026-10-20/2026-10-20-cesium-player-controller-upstream-opt.md`；以下为归档摘要。

> **一、局部系重锚（rebase，核心）**
> 本地 player-controller 迁移自 `hh-hang/cesium-player-controller`（Cesium 版，最新 0.2.1），此前长期未跟进。远距离漫游时 Rapier 局部坐标随锚点距离增大（f32 精度下降 → 站立/碰撞抖动），固定锚点的局部 Up 也会与真实竖直偏离（重力方向失真）。新增 `PhysicsSystem.rebase(newAnchorEcef)`：以玩家当前位置重锚，点/向量经「旧 Rapier → 旧 ENU → ECEF → 新 Rapier」变换，所有刚体（含 kinematic next 位姿、dynamic 线/角速度）与无父级静态 trimesh collider 均保持 ECEF 位置不变；角色胶囊重锚后复位为竖直朝上。`playerController` 新增 `physicsRebaseDistance`（默认 10000m，Infinity 关闭）+ `maybeRebase()` 每帧判定，并公开 `rebase()/setRebaseDistance()/getRebaseDistance()`；`types.ts` 增 `rebaseDistance?`。
> **二、静态碰撞线框变换感知**
> 原 `buildStaticDebugLinesEcef` 直接用原始顶点转 ECEF、忽略 collider 自身（及父级）平移/旋转，重锚后线框会错位。改为叠加世界变换后再转 ECEF。
> **三、贴地修正与竖直速度解耦**
> 原逻辑 `velU = (snapH - dist) / delta` 直接注入贴地速度，在台阶/坡度上产生速度尖峰 → 上下弹跳。改为独立位移 `groundCorrectionU`、`velU = 0`：小落差按 `stepSmoothFactor(12)` 渐进贴合，大落差一次到位；落地仍按 `landingDamping` 软着陆。`physics.step()` 移到帧首，先提交上一帧运动学目标再做地面检测。
> **四、物理步长与地形重建**
> `step(delta?)` 同步 `world.timestep`，动态刚体在变帧率下一致；新增 `replaceStaticColliders` 原子替换（先解析新地形再替换旧碰撞体），消除 `clear→add` 异步空窗期角色坠落；若新碰撞源全部解析失败则保留旧碰撞体。
> **五、审查修复（本轮 code review 发现即改）**
> `setEnableZoom(true)` 原会同时开启 Cesium 原生 dolly 与自定义滚轮 → 双重缩放，改为原生 dolly 始终关闭（与上游一致）；`getCameraDirEnu` 去掉每帧 `Matrix4.inverse`，改用 ENU 正交基列向量点积（数值验证误差 4.4e-16）；删除死字段 `decelBase`；`PhysicsSystem.destroy()` 补清 `kinematicBySource`/`activeKinematicSource`；`playerController.destroy()` 调 `animation.reset()`；`switchPlayerModel` 胶囊随 scale 同步并 `updateCharacterShape`；`waitForModelReady` reject 携带 Error；新增 `setFirstPersonCameraOffset`。
> 验证：改动文件 tsc 0 error、eslint 0；rebase 仿射往返最大 ECEF 误差 1.1e-9 m（父级/已重锚两种用例）；`python Scripts/CheckStructureTree.py` / `CheckConfigRegistry.py` 通过（详见日志）。

### V3.6.21 (2026-10-19) — Cesium 导入体验 bug 修复包 + GLB 地理保真 + 落地页环章缓旋 + 审查修复

> 完整逐跳分析见 `Docs/LLM_record/26-10/2026-10-19/2026-10-19-import-dialog-bugfix-geofidelity.md`；以下为归档摘要。

> **一、Cesium GLTF 坐标弹窗交互修复（CesiumDataImportDialog.vue / CesiumContainer.vue / useCesiumDataImport.js）**
> 现象链（实测复现 + 逐跳核验）：① 弹窗仅靠遮罩 `@click.self` 取消——关闭顶部错误通知堆栈、误触地图极易把已填坐标静默丢掉；② 坐标提交后加载成功前弹窗即关闭：加载失败则"文件没了、弹窗也没了"，需重新拖拽导入；③ 多文件批量导入遇到第二个 GLB 时，第二个文件的 blob 撤销旧提示都没有，实质是"后到者无声废除先到者"；④ busy 状态无任何防线，可连点确认按钮重复提交。
> 修复：去掉 `@click.self` 静默取消，改 Esc 键显式取消（visible watch 挂/卸 window keydown，`onBeforeUnmount` 清理）；新增 `busy` / `loadError` props——坐标提交后 `gltfLoading` 冻结输入与按钮（确认钮转"加载中…"），失败仅记录 `gltfLoadError`，弹窗保持打开、输入保留、行内 `.dialog-load-error` 展示可重试；多文件冲突改为撤销**新**文件 blob + `message.info` 提示先确认，返回 `{ skipped: true }` 标记（三个调用方均不消费返回值，无下游影响）；Esc 在 busy 中忽略防孤儿加载；警示行 emoji（⚠️）按图标规范换 `@lucide/vue` `TriangleAlert`。`CesiumContainer.vue` 同步接线 `:busy` / `:load-error`。
> **二、重定位失败数据保全（useCesiumDataImport.confirmGltfReposition）**
> 原 finally 无条件 `repositionTarget.value = null`：加载失败弹窗关闭、且旧实体已被移除的情况是一笔勾销。改为：失败保留 repositionTarget；入参前置校验、`swapped` 位跟踪"新模型是否已成功替换"——未替换则把旧实体（Entity 路径回挂 `viewer.entities.add`，图元路径回挂 `scene.primitives.add`，原来只做图元路径）原样挂回；替换成功后失败不回滚（防旧新双份挂载）。`cancelPendingGltf` 顺带清 `gltfLoadError`。
> **三、双引擎导入入口统一 GlobalLoading 遮罩（新文件 yieldUi.js）**
> 背景：导入管线大任务必须留在主线程（DOMParser / OL readFeatures / Cesium KmlDataSource.load），重活开跑时遮罩常未上屏，用户观感"卡死无任何提示"。`yieldUi.js` 提供 `nextPaint()`（双 rAF 让遮罩完成一次合成）、`yieldSlice()`（setTimeout(0) 协作让步）、`withImportMask(text, run)`（showLoading(timeoutMs=0) → 双 rAF → 重活 → finally hideLoading；遮罩 `pointer-events:none` 仅提示不锁交互）。Cesium 侧 `loadDataFiles`（拖拽 / 面板 / 3D Tiles ZIP 三入口，ops-handler 同步改路由）与 OL 侧 `addUserDataLayer`（拆出 `importUploadInternal`，进度条 error 反馈在内核、用户级 message 收口在外层：不支持投影的 `notified` 幂等 + 通用"文件解析失败"都保留）全链路覆盖。
> **四、GLB 最小像素尺寸改地理保真（gltfLoader.js / useCesiumModelManager.js）**
> `minimumPixelSize: 64` 恒显在"国家尺度都看得见、缩放不变"与人眼感知不符，且树/设备一类小模型远看本就应不可见。gltfLoader 取消默认 minimumPixelSize；模型管理器默认改 0（`options.minimumPixelSize > 0` 才下发），屏幕恒显标记类模型由调用方显式传参开启（planar-route `frustum.ts` ≥48 / 飞行控制器 32~200 等既有显式调用不受影响）。
> **五、落地页环章 hover 缓旋（SectionTitle.vue）**
> 印章式节头 hover 时虚线外环以 60s 一圈极缓开转（`seal-turn` keyframes，仅 `prefers-reduced-motion: no-preference` 生效），平时静止。
> **六、审查修复（本轮 code review 发现即改）**
> useLayerDataImport `importUploadInternal` try 块整体缩进回正；CesiumContainer 重复注释删除；ops 面板注释与实现对齐（loadDataFile → loadDataFiles 命中真实代码）。
> 验证：改动文件 ESLint 0 error；`npm run build` 全量通过；`python Scripts/CheckStructureTree.py` / `CheckConfigRegistry.py` 通过（详见日志）。

### V3.6.20 (2026-10-17) — 暂存区多批次归并：TOC 重命名链修复 + 区划图层字段修复 + 游客序号 guest_no + 落地页南师大风格重构 + 主卡预览图 + 属性弹窗/TopBar UI 重写 + 审查修复

> 版本注：本版由同日多个会话的暂存批次归并而成（含原拟 V3.6.21 主卡预览图批次），统一记档为 V3.6.20。

> **一、图层管理右键「重命名」失效，无法真正应用（逻辑链路修复）**
> 现象：TOC 图层行右键「重命名」（或双击行名）输入新名称回车后，改名不生效/随后被还原；导出文件名、属性表标题等仍为旧名。
> 链路排查（逐跳静态核验 + 真实 TOCPanel/store 探针）：入口菜单 `buildContextMenuItems`（contextMenu.js 无条件挂 RENAME）→ `TOCTreeItem.handleMenuCommand` 特判 rename 走行内编辑（不经 commandDispatcher）→ `commitRename` → `emitAction('rename-layer', {layerId, newName})` → `LayerPanel.handleTreeAction` 透传 → `TOCPanel.handleLayerTreeAction`（cesium/rsvc/context 分流器均不拦截 rename-layer，到达 193 行显式分支）→ `emit('rename-layer')` → `SidePanel` 透传 → `HomeView.handleRenameLayer`。事件链本身完好；探针（真实 TOCPanel + 真实 store）证明 store 侧改名与树/DOM 刷新均正常。
> 根因：`handleRenameLayer` 只调 `layerStore.renameLayer()`——本仓唯一的「只改 store、不经过地图侧」的图层变更：
>   ① 地图侧托管记录 `MapContainer.userDataLayers[].name` 不变，导出/属性表/属性弹窗等地图侧消费方仍读旧名；
>   ② 任何其他图层操作（显隐/透明度/样式/排序/标注/坐标转换/要素编辑）都会触发 `emitUserLayersChange()` 广播 → `HomeView.handleUserLayersChange` 用旧名 layers 整体替换 → `TOCPanel watch(props.userLayers)` → `syncUserLayers` → store 被冲回旧名——即「重命名无法真正应用」。
>   另：区划（district-boundary）节点名称存于 tocStore 元数据、不在 store.userLayers，旧实现静默无操作。
> 修复（与可见性/透明度同构的单一事实源模式）：
> - `MapContainer.vue` 新增 `renameUserLayer(layerId, newName)`：命中托管记录即改 `name`（含 `standardTocItem`/`metadata.standardTocItem` 的 name）并 `emitUserLayersChange()` 回流；挂入 `defineExpose` 与 `registerEngineHandlers('ol', …)` 处理器表（ActionRouter 可按引擎分发）；
> - `HomeView.handleRenameLayer` 改走 `dispatchLayerAction({ method:'renameUserLayer', payload, engine:'ol' })`，地图未就绪/无托管记录（返回 false）时降级 `layerStore.renameLayer` 兜底；区划节点走 `tocStore.upsertLayerMeta({ id, name })`；
> - cesium:* 三维节点由上游 `cesiumTocActions` 消费（`cesiumStore.rename`），本就正常，不在本链路。
> 验证：改动两文件 ESLint 0 error、`vue/compiler-sfc` 编译通过（bindings 完整）；命名回流后 `resolveLayerRevision` 因 name 变化递增 revision，下游 attrStore 同步重建。
> **二、图层属性弹窗 UI 重写（LayerPropertiesDialog.vue）**
> 按项目设计令牌体系重写：140° 品牌渐变头部 + ::after 经纬网格纹理、36px 图标 chip、圆形关闭钮；hero 区图层名 + 几何/来源/格式徽章；三栏统计卡（要素数量/可见性状态点/透明度渐变进度条）；明细区两列 `lp-row`（ID/几何/CRS/中心经纬/范围 WSEN，等宽字体 + 虚线分隔 + 斑马纹）；空态兜底。z-index 由 `--z-toast` 改 `--z-modal`，新增 Esc 关闭与 480px 窄屏适配。props/emits 与全部数据绑定不变。

> **三、顶部导航栏背景重设计（TopBar.vue）**
> 原 `.top-bar` 为 `--brand-primary` 单色平涂，视觉单调。收敛版重设计（初版"四层叠加"经试错后简化定档）：
> - 基底：160° `--brand-primary → --brand-primary-dark` 品牌渐变 + 左上柔光（radial 椭圆 `--brand-accent-light-rgb` 20%）；
> - 经纬纹理：30px 细网格 + 150px 主网格双规格（::before，`z-index:-1` 绘制于背景之上、内容之下，不干预浮动菜单堆叠），96° 线性 mask 向右渐隐；
> - 收边：`border-bottom` 白 14% + 双向内阴影（顶白高光 / 底黑压暗）+ 0 2px 10px 外投影；
> - 导航按钮由扁平白 12% 改竖向微渐变玻璃面（顶部内高光 + 细描边 + 下投影，hover 提亮 + 上浮 1px），菜单展开态 `.is-open` 按压变实；`.account-btn` 品牌强调色玻璃、`.magic-btn` 琥珀微光，与普通按钮区分层级。全部色彩经 theme.css 令牌派生，绿/蓝主题自动联动；无动画、无布局变化（移动端媒体查询不受影响）。改动文件 ESLint 0 error、SFC 编译通过。

> **四、行政区划图层被误判"不是矢量图层"（字段约定修复）**
> 现象：加载行政区划图层后，右键「WGS-84 => GCJ-02 / GCJ-02 => WGS-84」坐标转换报「该图层不是矢量图层，无法进行坐标转换」；坐标导出同样报错。
> 根因：地图侧托管记录的统一约定是 OL 图层实例存 `layer` 字段（`useManagedLayerRegistry.addManagedLayerRecord`；`isVectorManagedLayer`、坐标转换、导出、可见性、样式等消费方全部读 `.layer`），而 `DistrictManager.syncManagedLayerRecord` 历史版本误存为 `_layer` → `isVectorManagedLayer` 取空 → 判非矢量。`useGeometryEdit` 此前已为此打过 `layer || _layer` 兼容补丁，属同一字段漂移的第三处暴露点。
> 修复：`DistrictManager.ts` 记录字段迁移 `_layer` → `layer`，并在重新同步（previousRecord 扩散）时清理历史 `_layer`；`useGeometryEdit` 注释同步更新（兜底保留）。区划记录 `metadata.crs='wgs84'`，转换方向判定与要素序列化链路本就完备，字段对齐后即通。
> 一并修复：区划图层的坐标导出（CSV/TXT/GeoJSON/KML）、几何编辑、样式设置、「导入到 3D」（`exportUserLayerGeoJSON` 同読 `.layer`）均由此前的静默失败恢复可用。
> 验证：改动文件 ESLint 0 error、esbuild 语法通过、全项目 `tsc --noEmit` 零错误。

> **五、落地页首屏健壮性与布局修复（LandingView.vue）**
> ① `.hero-section` 同时使用 `overflow: hidden`（裁光斑所需）与 `justify-content: center`：内容高于容器时（横屏手机/矮窗口/开 devtools）flex 居中把顶部溢出并被裁，标题不可见。改为 `.hero-inner` 的 `margin: auto` 安全居中（溢出时 margin 归零、从顶部排布）。
> ② `min-height: calc(100dvh - 80px)` 为魔法数，实际导航栏高约 71px，首屏恒差 9px 不满。`.content` 改纵向 flex + `.hero-section { flex: 1 }`，精确填充剩余视口（保留原 min-height 作兜底）。
> ③ features 10 卡在桌面 3 列下 3+3+3+1 末行孤卡左挂：`:last-child` 居中（≤1024px 重置，该处 2 列恰满 5 行）。
> ④ 键盘可及性：新增落地页全局 `a/button:focus-visible` 轮廓（原仅语言切换器有）。
> 验证：ESLint 0 error、SFC 编译通过（bindings 76、样式括号配平）。

> **六、落地页导航栏充实：中部锚点导航 + GitHub Star 快捷入口（LandingView.vue）**
> 现象：导航栏仅「品牌区（左）+ 操作区（右）」两段，中部大面积留白，观感空；首屏之下无页面内导航手段，长页只能靠滚轮。
> 改造（中部由空转实）：
> - 新增 `.nav-links` 锚点组（核心功能 / 技术栈 / 开源认可，`v-for` 驱动 `NAV_ANCHORS`），对应三 section 补 `id="features" / "tech" / "oss"`；
> - `.brand` 与 `.nav-actions` 各设 `flex: 1`（actions 端 `justify-content: flex-end`），中部锚点组随之精确居中——`space-between` 在两侧实际宽度不等时会偏心；
> - `.nav-actions` 前置 GitHub Star 胶囊（`.nav-github`：图标 + `formattedStars`），把落地页最醒目的社交证明从 OSS 区提到导航层；
> - **hash 路由陷阱**：本项目为 `createWebHashHistory()`，原生 `href="#features"` 会被 router 解析为路径跳转，故页内定位一律 `<button>` + `scrollIntoView`，由 `.landing-container` 既有的 `scroll-behavior: smooth` 承接丝滑滚动；
> - scroll spy：`IntersectionObserver`（root 为视口，rootMargin `-84px 0px -55% 0px` 带状区）驱动 `.nav-link.active`，与 CSS `scroll-margin-top: calc(var(--landing-navbar-h) + 12px)`、script `NAV_SCROLL_OFFSET = 84` 三处同源派生；`onBeforeUnmount` disconnect；
> - 响应式：≤1024px 隐藏锚点组（平板放不下，区块仍可滚动到达）；≤480px Star 胶囊仅留图标（数字在 Hero/OSS 区另有展示位）；
> - 可及性：`nav` 带 `aria-label`，active 项 `aria-current="true"`；i18n 补齐 navFeatures/navTech/navOss/navAria/navGithubAria 中英文 5 键。
> - 滚动条定制：`.landing-container` 弃用浏览器默认滚动条，改品牌令牌驱动的双通道方案——Chromium/WebKit 走 `::-webkit-scrollbar*`（14px 槽 + `border:4px transparent`/`background-clip:content-box` 内缩 Pill，静默 16% → hover 40% → 悬停滑块 62% → 拖拽品牌深色四级提亮，隐藏轨道端箭头按钮）；Firefox 走标准 `scrollbar-width: thin` + `scrollbar-color` 兜底；reduced-motion 下停用 0.25s 提亮过渡。色彩全部派生自 theme.css 令牌（绿/蓝双主题联动），技法与 AttributeTable `.pro-scroll-area` 同源。
>
> **七、品牌徽牌承托底重设计（LandingView / RegisterView `.brand-badge`）**
> 用户诉求：logo 为纯白复杂图形（实测 `icon.webp`：RGBA 512×409、四角全透明、65.8% 像素透明、不透明像素均值 RGB 255/255/255，即实心白线稿；十字形内部镂空，GIS 字样/地球弧线靠底色透出），原徽牌为单层 `#4caf50→#2e7d32` 平涂，白线稿对比度仅 2.8~5.1:1（WCAG 实测），细线溶进底色呈灰绿模糊团，观感"纯绿很突兀"。
> **迭代过程（两次试错后定档）**：① 先改"深墨三层叠色"（155° 斜高光 12% + 黑压暗 55%~72% + 140° 品牌渐变），对比度虽升至 7.9~18.4:1，但被用户评为"白不白、黑不黑，还不如原来的"——根因是**纯白线稿放在任何中间调彩色块上都会发糊**，压暗只是把"糊"从亮端搬到暗端；② 据此放弃"色块"思路，改为**无底牌单色 logo**。
> 定档（方案A · 无底牌单色 logo）：
> - 彻底不做色块：CSS `mask` 取 logo 自身 alpha 通道作遮罩，`background-color: var(--brand-primary-dark)` 把纯白线稿"染"成品牌深绿，直接落在浅色玻璃导航上——无色块即无突兀源，绿/蓝主题随令牌联动；
> - 遮罩 url 经内联 CSS 变量 `--brand-logo` 传入（与 `public/images/icon.webp` 同源同缓存），Safari 需 `-webkit-mask` 前缀、标准 `mask` 置后覆盖；
> - 牌面即图形：LandingView 42×42 纯遮罩（无 padding/圆角/阴影）；该处 logo 本就 `alt=""`（装饰性），div 直接 `aria-hidden`；
> - **RegisterView 按用户定夺改为「无底衬 + 白 logo 原色」**：该页头部本身即 140° 品牌绿渐变（`.form-header`），白 logo 原色直放即成立，故既不做 mask 染色也不加色块；同时去掉 padding，线稿可见尺寸 28×22 → 40×32（+43%），`alt="NEGIAO's WebGIS"` 语义保留在 img 上；
> 顺带修复 RegisterView 真 bug：原 `.brand-badge` 背景写 `linear-gradient(140deg, var(--brand-primary-dark) 0%, var(--brand-primary-darker) 100%)`，而 **`--brand-primary-darker` 全仓（frontend/src、frontend/public、index.html）从未定义**——按 CSS 规范，`var()` 引用未定义自定义属性会使该声明 invalid at computed-value time 而**被整体丢弃**，徽牌实际无背景、白 logo 直贴亮绿 `.form-header`。现已不再引用该令牌，源码无残留。
> 用户将继续试戴其余方向（B 白牌 + 深灰 logo / C 墨牌 + 白 logo / D 品牌色牌 + 白 logo），每项均为遮罩或滤镜级小改，按用户逐次定档后再补记。
> 品牌区文字配色同步（LandingView 导航）：`.brand-title` 由 `--text-primary`(#333) 改 `--brand-primary-dark`，与单色徽牌形成一条品牌绿主线；`.brand-subtitle` 由 `--text-muted`(#999，12px 仅 2.8:1、不达 WCAG AA) 提档到 `--text-secondary`(#666 ≈ 5.7:1)，可读性达标仍居次要层级。RegisterView 品牌文字在绿头部上为白字，不受影响。
> 徽牌 hover 微倾斜（LandingView + RegisterView 两处，对齐 TopBar 手法）：`.brand-badge:hover` 改为 `rotate(-10deg) scale(1.1)`，`transition: transform 0.3s`——与 `TopBar.vue` 的 `.logo-link:hover .logo-icon` 完全同一套。**迭代记录**：先后试过整圈 `rotate(360deg)` 与 `perspective(420px) rotateY(360deg)` Y 轴 3D 翻转，均被评"效果不好"（小徽牌上整圈旋转太闹），最终收敛到 TopBar 的轻微倾斜。`will-change: transform` 只在 hover 期间挂载；两处均有 `prefers-reduced-motion: reduce` 守卫（LandingView 并入既有块，RegisterView 就近新增块）。
> 验证：两文件 ESLint 0 error、`vue/compiler-sfc` 编译通过（LandingView bindings 84 / 样式括号 181/181，RegisterView bindings 130 / 143/143）；PIL 实测 logo 通道与 alpha 分布；离线按 CSS 语义合成渲染确认染色后单色 logo 在绿/蓝双主题下均清晰可辨。

> **八、游客展示序号 guest_no（后端 + 前端全链）**
> 需求：游客身份此前展示为后端确定性派生的 `guest_<hex16>` 匿名串（对用户无意义的长哈希），改为库内真实序号。
> 后端：`_get_or_create_guest_username_sync` 返回值由 `str` 改为 `{username, no}`（`no` = `guest_identity_records.id` 自增真序号，建表即有该列）；新增 `_get_guest_no_sync` 按 guest_uid 现查；`_public_user_payload` 恒带 `guest_no` 字段（仅 guest 角色取值，优先显式传入，否则按 session.guest_uid 兜底查库）；两处调用方（dependencies.py 临时会话、routes.py 登录分支）均已适配 dict 返回。**审查补修**：临时游客会话与 `_build_login_response`（新增可选入参）现把查得的 `guest_no` 注入会话对象（仅内存传递，sessions 表不加列），原先"优先显式传入"的快速路径是永不命中的死代码、游客 payload 每次都同步回查库。
> 前端：`getUserDisplayName` 对未设昵称的游客展示 `guest_<序号>`——优先后端 `guest_no`，旧会话（本地存的登录态无该字段）按 guest_uid DJB2 哈希取 1..999 稳定兜底；识别两类匿名形态（「Guest」本地兜底会话 / `guest_<hex6+>` 后端派生）。
> i18n 顺带补齐：admin 面板 `loadAgentFailed` / `saveAgentFailed` / `streamOn` 三键原先只有模板引用、无定义，toast/开关会原样渲染 key 名——中英文成对补上。
> 验证：后端调用方全量 grep 无遗漏（含 `__init__.py` 再导出）；schema 自增列确认存在。

> **九、落地页南师大风格重构（LandingView + SectionTitle + 字体）**
> 14 条借鉴清单（方案见 `Docs/TODO/2026-10-17-landing-njnu-14-items-plan.md`）中的落地部分：
> - 新增 `SectionTitle.vue` 节标题三件套（印章 + 衬线标题 + 罗盘水印），features/tech/oss 三节复用；
> - Hero 统计条数字滚动（IO 触发 + rAF easeOutCubic，reduced-motion/无 IO 直接终值常显）、三环轨道纹样（`njnu-media/d-bg2_1.png` 作 mask 染品牌金，三环异径异速反向 + 差速公转点；移动端换 alpha 加强版 `d-bg2_1-mobile.png` 应对设备像素栅格化衰减）；
> - 技术栈由一行徽章改三层架构卡（渲染/服务/交付，每层职责文案走 i18n 中英 14 键）；核心功能 10 卡改序号章 + 主次卡版式（主卡跨 2 列 2 行、第 10 卡跨整行）；
> - 移动端全屏两级菜单（栏目→子项，子项为真实锚点；浅色纸面 + 品牌封边，滚动锁定 + Esc 关闭）；右侧轨道式 scrollspy 导航（与锚点组共用 activeAnchor）；
> - 页脚双层云海光带；`heroSubtitle` 拆 Lead/Tail 双键（句号处 `<br>`，不引 v-html）；导航层 aria 文案补齐 5 键（汉堡钮按展开态切换 open/close 文案）；
> - 自托管思源宋体子集（`noto-serif-sc-700.woff2`，16.7KB，122 字符定制子集覆盖落地页标题用字）——不走 Google Fonts CDN，国内稳定；入 `--font-serif` 栈（Times New Roman 之后、Songti/SimSun 之前），无系统宋体的 Android/Windows 保住宋体标题观感。
> 验证：i18n 键 57 个逐一核对中英双块全存在；四个 Observer（stats/features/reveal/anchor）+ rAF + keydown 监听均在 onBeforeUnmount 清理。

> **十、落地页主卡嵌入产品预览图（原拟 V3.6.21，归并入本版）**
> `feature1` 主卡（2D/3D 双引擎）桌面跨 2 列 2 行，文本 `max-width:42ch` 后右侧大面积留白。主卡模板 `v-if="feature.hero"` 条件渲染 `<img>`（`preview.webp` 1995×1155/230K，`loading=lazy + decoding=async`），其它 9 卡 DOM 零变化；`previewUrl` 经 ASSET_BASE_URL 派生（子路径部署兼容）；定稿版不分栏——文案保持纵向流，裸图（无背景/边框/圆角/阴影）贴卡片右下角按原比放大，四周白色径向渐变柔化硬边，`margin-bottom` 留图位禁区防压字，卡片 `min-height` 兜底防溢出；装饰性配图不可选中/拖拽/不抢指针。
> 详见维护日志 `Docs/LLM_record/26-10/2026-10-17/2026-10-17-landing-hero-card-preview.md`。

> **十一、整版审查修复（本次 code review 发现）**
> ① **字体绝对路径 404**：`@font-face` 引用 `/fonts/noto-serif-sc-700.woff2`（public + 绝对路径）——vite base 默认 `'./'`，GitHub Pages 子路径部署（/WebGIS/）下绝对路径不被打包器改写必 404，字体静默失效。改为 `src/assets/fonts/` + 相对路径 `./fonts/...`（经 Vite 打包随 base 改写），并删除 public 旧副本。
> ② **轨道环 mask 同源问题**：样式内 `url('/images/njnu-media/d-bg2_1*.png')` 同样子路径 404，mask 失效会让三环退化成整块金色圆面盖住首屏。改为 script 经 ASSET_BASE_URL 派生 URL + `<style>` 内 `v-bind()` 注入。
> ③ **自托管字体未入字体栈**：`@font-face` 声明了 Noto Serif SC 但无任何 font-family 栈引用它（死字体，宋体标题设计意图落空）。插入 `--font-serif` 栈。
> ④ **触屏档缺失**：落地页本批新增的导航四件套（汉堡/Star/语言/登录）窄屏锁 34px，不达移动端基线 ≥40px。补 `@media (pointer: coarse)` 档：四件套同提 40px 保持基线对齐，全屏菜单子项 ≥44px，≤480px 方形图标钮同步放大；TopBar 因 6 钮窄屏放不下 40px 暂未跟进（记 TODO）。
> ⑤ **ActionRouter 异步错误状态陈旧**：handler 返回 Promise 成功时不清 `lastDispatchError`，旧失败会误导后续诊断提示。改 `then/catch` 双分支清理。
> ⑥ KMZ 包内附带资源（如 ArcGIS 弹窗 .xsl 模板）静默跳过不再计入"不支持文件"告警（`decompressor.ts` 增 `nested` 标记）；图新系列底图 preset 更名"星图"。
> ⑦ 新增 `ui-panel-theme.css` 通用面板模板（提取自用户中心/LayerPropertiesDialog 的设计基因：白色面板 + 品牌渐变横幅 + 经纬网格），App.vue 全局引入，供后续面板统一观感。
> ⑧ **审查复核与文档一致性**（第三场全量复核）：README「70+ 图源」与实际不符（`LAYER_SOURCE_DEFINITIONS` 109 条定义、实体图源约 90，落地页本批已改 80+），两处统一为 80+；全量复核未发现需新修代码的缺陷（后端 guest_no 链、KMZ nested 标记、LandingView 50 个 i18n 键、CSS 令牌定义、法律页装饰层均核验通过）；门禁全量重跑通过（结构树 496/496、配置登记 7 项、tsc 0 错误、ESLint 0 error、红线四条 CLEAN）。详见维护日志补录二。

### V3.6.19 (2026-10-16) — URL 底图参数延迟修复 + 矢量多面图层叠放定序（2D/3D）+ 移除假删除修复

> 版本注：V3.6.18 已保留给瓦片下载分支（不在 main），main 线本次为 V3.6.19。

> **一、分享链接 `l` 参数指定底图近 10s 才生效（启动链路修复）**
> 现象：URL（如 `#/home?l=4&lng=…&lat=…&z=…`）指定底图后，页面先用默认底图渲染，近 10s 后才自动切换到指定底图。用户最初怀疑「相关 JS 逻辑未载入」——排除：JS 与参数解析均在 setup 阶段完成，非懒加载问题。
> 根因：路由为 **hash 模式**（`createWebHashHistory`，参数位于 `#` 之后），而 `MapContainer.vue` onMounted 判断「URL 是否显式指定底图」用的是 `new URLSearchParams(window.location.search)`——hash 模式下 `location.search` **恒为空串**，`hasExplicitLayerParam` 恒为 false。于是 setup 阶段已按 URL 设好的 `selectedLayer`（正确的 l 对应底图）在 onMounted 被「用户偏好默认底图 / 管理员全局默认底图」**覆盖**，`initMap` 与 immediate watcher 应用的都是默认底图；URL 底图只能等 `waitForCriticalTileReady()`（关键瓦片就绪等待，默认底图慢/被限流时逼近 15s 兜底）结束后，才在 Phase 5 `applyDeferredUrlParams()` → `flyToView({ l })` 里被纠正——整体表现为近 10s 延迟。
> 修复：显式底图参数检测改走统一读取器 `getCurrentQuerySnapshot()`（`@common/url-state/urlQueryReader`：hash query 优先、`window.location.search` 兜底），同时识别 `l` / `layer` / `layerId` 三个键。修复后 URL 显式指定 l 时跳过默认底图覆盖，`initMap` 内 immediate watcher（`createBasemapSelectionWatcher`，`immediate: true`）即在 `switchLayerById` 中同步完成切换，URL 底图在首帧前生效；`waitForCriticalTileReady` 随之等待正确底图的首屏瓦片。

> **二、KMZ/KML 多面数据图层叠放顺序颠倒（贴地定序修复）**
> 现象：一个 KMZ 内多个面图层（如 HENU.kmz：建筑/体育/水体/绿地/居住区/学校 7 个 Folder run + 线层）加载后叠放颠倒——后解析的「地块」大范围面覆盖建筑等顶部图层，而正确语义应为基底先画、顶部图层后画。
> 机制（本地 Cesium 1.132 bundle 实证）：`GroundPrimitiveBatcher` 把（材质, zIndex）相同的几何合并进**同一个** `GroundPrimitive`，批内等高三角形 depth-test **先写入者胜出**；`OrderedGroundPrimitiveCollection` 按 zIndex 分桶、桶间升序渲染，**zIndex 越大越靠上**。所有面 zIndex 默认相同时绘制顺序退化为实体集合顺序，导致后写入的大面压住先写入的面。
> 修复（`dataImport/loaders/utils.js` 新增两个函数，kml/geojson/shp 三个 loader 在 `forceDataSourceClampToGround` 之后调用）：
> - `parseKmlPolygonStackingRanks(kmlText)`：DOMParser 文档序遍历，统计含 `<Polygon>` 或 `<LineString>` 的 Placemark（MultiGeometry 内亦可，纯点不参），按「最内层 Folder 名」划分 run——Folder 变化即开新 run，rank 沿文档单调不减（规避正则按 `</Folder>` 非贪婪匹配把嵌套结构误判为并列文件夹的问题）；
> - `applyGroundStackingZIndex(dataSource, buckets=64, ranks)`：策略 A（ranks 与地面实体数对齐，线/面同体系）`zIndex = (buckets-1) - floor((rank+1)/(maxRank+2)*buckets)`，文档首 Folder 最高在顶；策略 B（无 ranks 回退）按面实体序号 `floor(index/total*buckets)` 文档升序（扁平层不反转）。单一 run/单面时不改写 zIndex，避免跨数据源定序副作用。
> 验证（真实 `C:\Users\NEGIAO\Desktop\HENU.kmz`，doc.kml 3.1MB）：1016 个地面 Placemark（613 线 + 403 面）→ 8 个 run → zIndex 带 **56/49/42/35/28/21/14/7**，道路最顶、学校垫底，与 2D 一致。改动文件 ESLint 全绿。
> **三、2D OL 链路同文件叠放颠倒（根因级修复）**
> 现象：同一 HENU.kmz 在 2D 同样被大面覆盖；此前多轮数组重排（包倒序/面积降序/分组倒序）日志显示执行但视觉无变化。
> 根因（OL 源码）：`VectorSource.getFeatures()` 文档注明 random order（RBush 空间序），Canvas 渲染仅当图层设 `renderOrder` 才排序——数组顺序到不了渲染器。
> 修复：`applyKmlDrawOrder`（Folder 分组，文档末组序号 0，存要素自有属性 `_drawRank`，不污染属性表/导出）+ 建层时条件 `renderOrder`（仅有序号图层启用）。8 组自底向上 = 学校 → 居住区 → 绿地 → 水体 → 体育红 → 体育绿 → 建筑 → line_Clip，与 QGIS 图例语义一致（GDAL `findLayers` 文档序编号，索引小在上）。
> **四、图层移除“假删除”**
> `HomeView.handleRemoveLayer` 丢弃分发返回值、无条件删 store，导致分发失败时 TOC 条目消失而地图图层残留。改为以分发结果为准，失败则告警返回。
> Code review 记录：2D/3D 定序曾方向相反（3D 初版文档在前者 zIndex 最小且道路线无 zIndex），V3.6.19 已统一为 QGIS 语义（策略 A 反转 + 线要素同体系），待 3D 实机验证，详见日志。

### V3.6.17 (2026-10-14) — 暂存区多批次归并：天地图矢量全量抓取 + 矢量瓦片 0 要素修复 + AP 拓扑修复 + 建筑抓取合规强化 + 裁剪多环化

> **归并说明**：本条为暂存区多批次改动的**单一版本归并**（用户 P1 指令定版 V3.6.17）。原分列的 `V3.6.15` / `V3.6.18` / `V3.6.19` 条目与 2026-10-13 的 `V3.6.17` 条目已**全部并入本条**，内容无删减。
> 归并理由：这些改动同处一个暂存区、链路强耦合（解码 → 分层拓扑 → hook → 面板 → 文案），拆成多版本无法独立回滚；且历史版本号在 README / CHANGELOG / git commit 之间已互相漂移（commit `V3.6.16` 实际发布的是 V3.6.14）。

> **一、天地图全量矢量抓取（12 层）**
> 天地图 tab 更名「矢量瓦片」，新增 12 层多选勾选（含全选 / 全不选；空选禁抓并提示，不再静默回退全量）；
> 新建 `parsers/tdtVectorLayers.js`（码 → 中文含义 → 关键属性 → 拓扑策略的唯一字典）、
> `parsers/tdtVectorFetcher.js`（浏览器版全量解码：XOR 还原 + 标准/前导/裸层三编码 + Value 整数族 + ClosePath 修复 + 洞嵌套）、
> `parsers/tdtVectorTopology.js`（分层拓扑：CE 按 elemid 合 / AP 按 objectid 合 / CK·BM 按 S8 分组连通融合 / BV 原样直出 / 点层 buffer 保留 + 同 id 去重 / 线层逐段核心裁剪 + 属性键去重 / 残余重叠洞感知审计；Union 面积守恒失败回退）；
> `useTdtBuildingFetch` 新增 `startVectorFetch` + 分层出包/下载（老 `startFetch` 零回归）；面板分层结果明细 + 分层多 File 入库；中英各新增 53 个文案键。腾讯/高德 tab 零触碰。

> **二、矢量瓦片「全层 0 要素」修复（解码链对齐 mjs）**
> 根因三处：① 旧解码器几何链只做 f1 嵌套下降、**从不直读命令流**（真实瓦片 f1 几何即 MoveTo2 / LineTo3 / ClosePath7 + zigzag 差分命令流），致所有标准层 0 要素；② 前导层从 `body`（= `raw.slice(5)`）而非 `raw` 解析，入口错位恒丢；③ `ringArea` 公式尾项误写 `x_i`，致面积守恒校验全链失真。
> `tdtVectorFetcher.js` 按权威 `tdt_vector_fetch.mjs` 逐函数重写（splitFields / parseTop / detectLayers / parseCommands / findCommands / parseValue 整数族 / parsePreambleLayer / parseBareBlock / decodeTileFull），`tdtVectorTopology.js` 逐规则重写。

> **三、AP 拓扑缺陷修复（核心裁剪恢复 + 裁剪环洁净 + 分层审计）**
> 实机导出的 AP（区级行政区划面）GeoJSON 存在 8/35 非法几何（自相交）、7 个叠片 MultiPolygon、52 处环内重复点、28/35 误报 `_topo_review`。源瓦片数据经实测干净，缺陷全在处理链：
> ① **前端移植丢失瓦片核心裁剪**（致命）：`mergeIdPolygons` 只裁 buffer 盒 `[-82,4178]`、未裁核心 `[0,4096]`，跨瓦同 id 片段在 164 单位接缝带内互相重叠，`unionRings` 的 even-odd 进出判定对重叠输入失效（实测仅 91.8% 面积），被 99% 守恒闸门拦下 → 8/8 跨瓦要素全部 `union_fallback`，重叠片段原样输出为 MultiPolygon 叠片 → 自相交。恢复核心裁剪后 `union=8 fallback=0`。
> ② **Sutherland–Hodgman 裁剪插入重复顶点**（两仓库共有）：`(i+1)%len` 环形遍历遇上已闭合环（首 == 尾）会把首点再计入一次，**每个输出环必多 1 个零长边**（实测 51 环 → 52 处）。入口开环化 + 出口去零长边后归零。
> ③ **分层数据被平面语义审计误报**（两仓库共有）：AP 是区级行政区划面（分层），实测 24 组重叠**全部为纯包含**（大区含小区，33 个小要素两两互不相交）。审计新增 `allowContainment`，AP 跳过纯包含、只报部分重叠；CE/CK/BM 严格语义不变。
> 同步修复权威实现 `NEGIAO.github.io` 的 `tdt_vector_fetch.mjs`（裁剪洁净 + 审计分层）。
> **另修复两处暂存代码缺陷**：CE 的 `A6` 行政区划码被误数字化为 Number（会丢前导零、与 mjs 产生类型漂移）；CE 的 `elemid` 正则硬校验会静默丢弃不合形状的整栋建筑（改为「有值就用、无值给唯一合成 id」，既不丢数据也不错误合并）。

> **四、建筑抓取合规强化与匿名展示**
> 建筑抓取前端展示由具体来源名改为「建筑1 / 建筑2 / 矢量瓦片」；新增合规勾选（必勾）+ 首次抓取弹窗确认（会话级记忆 `sessionStorage`）；错误与提示文案同步改为匿名表达；README 增补「建筑抓取合规声明（必读）」，明确授权边界、禁止批量采集与再分发、禁止绕过权限控制。

> **五、裁剪多环化（CE 10 个自相交几何，两仓库同修）**
> CE（建筑面）1311 个要素里有 10 个几何非法（`Self-intersection` / `Ring Self-intersection`）。经 9 块真实 z16 瓦片离线复跑，权威 `tdt_vector_fetch.mjs` 与前端产出的非法几何**数量、elemid、原因字符串完全相同**——缺陷在权威实现里，不是前端回归。逐环定位后拆成两类子因：
> ① **裁剪侧 7 个（本次修复）**：`clipRingToRect` / `clipRingToTile` 用的是**单环 Sutherland–Hodgman**，当一个环被瓦片边切成 k>1 块时它只能输出 1 个环，于是用一条沿裁剪线的退化桥把各块串起来；这条桥与各块自身的贴边段**重叠**，环沿同一条线被走了两遍，形成零宽走廊 → 自相交。最小复现 `elemid=31000001382289@54883_26774`：原始 21 点环沿瓦片上边 `y=0` 上下穿插 4 次（交点 x=2040.333 / 2071.375 / 2114.080 / 2139），裁剪后被并成 1 个 11 点自相交环，其中 `y=0` 上 `x∈[2071.375, 2114.080]` 被走了两遍。
> ② **源数据侧 3 个（上游缺陷，未修）**：`31000001379373` / `31010102329187` / `31010102329194` 的环**完全落在瓦片核心内部**，两级裁剪一个点都没改动；把瓦片原始解码环单独导出后用 GEOS 校验，确认这 3 个**在源瓦片里就已经自相交**，属天地图切片自带缺陷，不在本管线可控范围，按 §2.5 只记不改。
> 修法：新增 `clipRingToRectMulti` / `clipRingHalfPlane`——按半平面逐边裁剪，把内侧子链（入口→出口）逐条收集，交点**沿裁剪线排序后两两配对**得到需补的弦，再从任一未消费子链出发沿弦链式前进（落到入口正向走、落到出口反向走）闭合成环；被切开的 k 块自然得到 k 个合法环，U 形连通块也能正确串成一个环。两仓库同步改，所有调用方（`mergeIdPolygons` / `bufferClippedRingsOf` / `fuseByS8` / `mergeTdtBuildings`）改为按「环数组」消费；`tdtVectorTopology.js` 内原重复的 `clipRingToRect` 实现删除，统一走 `tdtBuildingTopology.js`。

> **验证（Agent 已执行）**：以 9 块真实 z16 瓦片（x 54883–54885 / y 26774–26776）离线复跑权威 mjs 与前端**完整链路**（解码 → 分层拓扑），**12 层要素数与统计逐层一致**——BI 341 / BV 9 / CE 1311（union=42 fallback=0 review=32）/ CK 19（fused=10 fallback=1 clipped=4）/ BM 2 / BK 7 / AA 1408（clipped=111）/ AB 88 / AP 35（union=8）/ AD 5 / AM 8 / respt 0；11 层几何 union 面积差 **0.0000%**、仅 mjs 差 / 仅前端差 ≤ **0.000017%**；CE / CK / BM / AP **顶点多重集逐点一致（0 差异）**。CE 非法几何 **10 → 3**（残留 3 个为上游源数据缺陷，逐条 elemid 与原因字符串与 mjs 一致），全层面积 Δ **−0.0000056%**（1311 要素、elemid 集合不变）；AP 专项回归 **35/35**（含 D2 多环化 5 条）、mjs selftest **11/11**（含 D2 多环化 4 条）、既有解码一致性 20/20、拓扑行为 14/14；i18n 静态键完整性 1852 键、暂存文件 0 缺失；ESLint 全绿；双门禁通过（结构树 494/494、配置登记全通过）；§11.2 四条红线全部 CLEAN。

> **日志**：[`2026-10-14-staged-review-v3.6.17.md`](../LLM_record/26-10/2026-10-14/2026-10-14-staged-review-v3.6.17.md)（本次归并与 code review）
> 分项日志：[`2026-10-14-tdt-full-vector-fetch.md`](../LLM_record/26-10/2026-10-14/2026-10-14-tdt-full-vector-fetch.md) ／ [`2026-10-14-tdt-vector-decode-fix.md`](../LLM_record/26-10/2026-10-14/2026-10-14-tdt-vector-decode-fix.md) ／ [`2026-10-14-tdt-ap-topology-fix.md`](../LLM_record/26-10/2026-10-14/2026-10-14-tdt-ap-topology-fix.md) ／ [`2026-10-14-tdt-clip-multiring.md`](../LLM_record/26-10/2026-10-14/2026-10-14-tdt-clip-multiring.md)

### V3.6.14 (2026-10-13) — 天地图建筑权限与拓扑修复

> 天地图抓取面板新增临时 tk 输入，用户输入优先且不会保存；留空时使用管理端 `tianditu_tk`。VTS 返回 `301010` 时显示“没有矢量瓦片权限”的明确提示，不再伪装成空结果。
>
> 新增无第三方依赖的 `tdtBuildingTopology.js`：将同一 `elemid` 的跨瓦片片段转为全局整数瓦片坐标，完成边相交拆分、内外侧判断、公共反向边消除和闭环追踪；只处理跨瓦片接缝窄带，Union 失败回退原始片段。
>
> 日志：[`2026-10-13-tianditu-building-review.md`](../LLM_record/26-10/2026-10-13/2026-10-13-tianditu-building-review.md)

### V3.6.13 (2026-10-13) — 二维图层导入 3D

> TOC 非栅格行右键新增「导入到 3D」：OL 序列化 GeoJSON 文本（WGS-84 + 原属性）→ 包 File → 既有 Cesium `importUserData` 通道（自动建档进三维分组 + 按高度拔高）；2D 未切 3D / 空要素时明示降级，不替用户做视图决策；栅格无此项。
> 同支持**拖放**：二维行拖到三维画布松手即导入（独立 `application/x-webgis-layer` 类型，与排序 `text/plain`、文件 `files` 三通道互不干扰；`cesium:/rsvc:` 静默忽略）。
>
> 日志：[`2026-10-13-import-to-3d.md`](../LLM_record/26-10/2026-10-13/2026-10-13-import-to-3d.md)

### V3.6.12 (2026-10-12) — 建筑抓取双源（腾讯/高德）

> 演示 key 实测：`init` 活，`get_tile` oversea=0 报 11000、oversea=1 报域名白名单 10006，0 栋——**不可用**，不设兜底；明文从未进仓库。
>
> **新增** `useAmapBuildingFetch`（与腾讯版同形状状态机；高德格网估算；key 取管理端 L2 `amap_key`，缺 key 报 `key_required`；打包同剥离 `crs`）。面板顶部腾讯/高德切换（抓取中禁用；切源重置级别）+ 腾讯 z16–18 / 高德锁死 z14（实测仅 z14 含楼栋层）+ 范围上限分源（腾讯 0.05° / 高德 0.2°）+ 整瓦片外扩按框选裁剪（跨边楼保留）；入库/拔高链路对高德输出同样生效。
>
> 日志：[`2026-10-10-building-dualsource.md`](../LLM_record/26-10/2026-10-10/2026-10-10-building-dualsource.md) ·
> 观察项修复：[`2026-10-12-building-review-fixes.md`](../LLM_record/26-10/2026-10-12/2026-10-12-building-review-fixes.md)（高德返回裁剪后包；双 picker 接清除；抓取器代理立约；英文免责统一逆向口径）

### V3.6.11 (2026-10-10) — 腾讯建筑白模抓取入库（整合版）

> 本批暂存区整合为单版本（Review 记录见本条日志；分步过程日志另见 4 篇 topic 日志）。
>
> **入口与面板**：TopBar 功能菜单新增「建筑抓取」（`open-buildings` + `activate-feature`），`HomeView.openBuildingsPanel` 打开 SidePanel 新懒加载页签；`data-import/useTencentBuildingFetch.js`（范围校验/量估算/进度+取消/包 File）+ `data-import/components/TencentBuildingPanel.vue`（双引擎框选/级别/进度/自动入库/下载，品牌主题 + Lucide）。
> **双引擎框选**：2D 复用 `ExtentPicker`（DragBox），3D 新建镜像 `CesiumExtentPicker`（左键拖拽 + `pickEllipsoid`，拾取期禁用旋转、红预览/蓝覆盖）；手动输入保留。
> **入库与拔高**：结果包 `.geojson` File 走既有 `upload-data` 通道，2D/3D 自动进 TOC 对应分组（零新 type、零配置 key）；打包剥离非标准顶层 `crs`（Cesium 否则抛 `crs.properties is undefined`，源码为据）；Cesium 按高度属性置 `height=0 + extrudedHeight`，无高度保持贴地。
> **文案与首页**：`topbar.buildings` + `shell.buildings` 中英（含重键修复）；落地页核心功能 +1 卡。
>
> 方案：[`tencent-building-import-plan.md`](../TODO/tencent-building-import-plan.md) ·
> 日志：[`2026-10-10-staged-review-v3611.md`](../LLM_record/26-10/2026-10-10/2026-10-10-staged-review-v3611.md)

### V3.6.10 (2026-10-10) — 图层触摸拖拽排序真实现

> 前情：移动端手柄按设计隐藏（`v-if="!isTouchDevice"`），排序只能逐级置顶/置底。
>
> **实现**（`LayerControlPanel.vue`，父组件零改）：手柄三端常显；手柄发起式触摸拖拽状态机（`touchDragActive/Index/DropIndex` + `layerListRef` 行中点落点 + `touchcancel` 兜底），与长按菜单/列表滚动互斥（单指手柄起点+位移>10px=拖拽，行内静止500ms=菜单，行内滑动=滚动）；提交与桌面同形 `{type:'reorder',dragIndex,dropIndex}`，复用 `useLayerControlHandlers:517-530` 语义；`.touch-drop-target` 插入线 + 手柄 `touch-action:none` + 粗指针手柄 18px。
>
> 日志：[`2026-10-10-touch-drag-sort.md`](../LLM_record/26-10/2026-10-10/2026-10-10-touch-drag-sort.md)

### V3.6.9 (2026-10-10) — 图层浮层全部图标修复

> V3.6.8 收编头/眼 4 处后，用户指认 `drag-handle`（`GripVertical 12px`）依然小，本次把剩余 10 处全部按同范式收编。
>
> **模板基线**：`12→14`（下拉箭头/年份×2/手柄/子菜单箭头）、`13→14`（经纬线/重置）、`14→16`（HD/控制行 Layers/加载勾）。
> **CSS 单源**：`.icon-toggle svg 16px`、三箭头 `14px`、加载勾 `16px`、手柄 `inline-flex + 14px`。
> **双条件扩展**：主行钮 `30px`/图标 `19px`、三箭头 `16px`、加载勾 `18px`；手柄系桌面专属（`v-if="!isTouchDevice"` 不变），不进放大的块。
>
> 日志：[`2026-10-10-fix-all-layer-icons.md`](../LLM_record/26-10/2026-10-10/2026-10-10-fix-all-layer-icons.md)

### V3.6.8 (2026-10-10) — 图层浮层图标移动端根本修复

> **根因**：行为按触摸切（`isTouchDevice`）、样式只按宽度切（`max-width:768px`），F12 窄窗无触摸与真机/平板触摸必然走不同分支；另有模板 `:size` 与 CSS 双源、面板头无 `gap`/可压缩、关闭钮仅 22px。
>
> **修复**（`LayerControlPanel.vue`）：模板基线 `Layers/X/Eye 13-15→16`；CSS 单源锁定桌面基线（头 16/眼 18）；新增 `@media (max-width:768px),(pointer:coarse)` 统一放大（眼 20/按钮 32、关闭 30/图标 18、浮层 240px/60vh）；面板头补 `gap:8px` + `svg flex-shrink:0`。
>
> 日志：[`2026-10-10-fix-layer-icons-mobile.md`](../LLM_record/26-10/2026-10-10/2026-10-10-fix-layer-icons-mobile.md)

### V3.6.7 (2026-09-19) — OL 比例尺/鹰眼主题化 + 瓦片生命周期加固 + 侧栏壳层

> **主题一 · OL 控件主题化**：`MapContainer.vue` 引入 `ol/ol.css` 与地图同 chunk；ScaleLine `bar+text`，浅白绿玻璃 HUD（主题 token），左中右刻度动态定位；OverviewMap/折叠按钮同主题。View `minZoom=1` / `maxZoom=22` / `multiWorld=true`；缩放显示低层级 `round`、中高层 `ceil`。
>
> **主题二 · 瓦片生命周期**：`tileLifecycle.ts` 幂等 `prioritizeTileSourceRequest`（防二次包装）；动态 AbortController + 单瓦片超时组合 signal；epoch 请求始末双检；代理 URL 改为 `/proxy/{host+path}` 并复用 `publicRuntime.tileProxyUrl`；toast 仅在代理真正成功后弹出。`xyzSource` 去掉 XYZ 二次包装。
>
> **主题三 · SidePanel 壳层**：`info-panel-shell` / `info-panel` 分层，折叠手柄可伸出且不参与圆角裁切；Review 修复：多余 `</div>`、移动端收起时手柄随 shell 被推出屏（改为只下移内容面板 + 手柄贴底可点）。
>
> **Review 修复**：鹰眼按钮默认底色恢复浅白绿渐变；`canProxyTileUrl` 对非绝对 `TILE_PROXY_BASE_URL` 不再整段判定失败；比例尺末端标注注释与 `top` 对齐。
>
> 日志：[`2026-09-19-staged-review-v367.md`](../LLM_record/26-09/2026-09-19/2026-09-19-staged-review-v367.md)

### V3.6.6 (2026-09-18) — 在线 presence + external_proxy 恢复 + OL 标注夹心 + 下载搁置标注

> **主题一 · 在线人数 presence（恒显示 2）**：tracker/ticket 改稳定 `presence_id`（`u:`/`g:`/`e:`）；无 device_id 的临时身份**不计入在线**；游客名由 `guest_uid` 派生；SSE TTL 75s + 关页 offline beacon + 页面打开时断线 presence ping（非 HF 防休眠）；`online_users` 统一 tracker；`GET /api/statistics/admin/online-debug`。
> **Review 修复**：注册用户 presence 恒 `u:name`（session 残留 device_id 不再吞成 `g:`）；`require_login` 在携带无效 Authorization 时**不再**因恒发 `X-Guest-Device-Id` 静默降级为临时游客；登录用户 offline beacon 改走带 Authorization 的 keepalive fetch；共享 `http_client` 显式 `follow_redirects=False`。
>
> **主题二 · external_proxy 恢复**：V3.6.5 同批误删 `/api/proxy`（高德/Nominatim/EPSG/IP JSON API），前端 404。自 `1b731917^` 恢复并在 `app.py` 重新挂载。JSON API 代理与已迁出的瓦片中转分离；在 HF Space 上仍属第三方中转政策灰区，是否继续部署由用户决策。
>
> **主题三 · OL 数据标注夹心（geometry + label 双层）**：`zIndexBands` 调整为 **数据几何 DATA=200 < 瓦片标注 LABEL=600 < 数据标注 DATA_LABEL=700**；托管矢量层 Canvas 路径拆成 geometry/label 双层共源；feature 级样式备份后 `setStyle(null)`，几何层还原去 Text 的原样式，标注层只画文字；高亮/TOC 显隐/透明度/zIndex 同步 labelLayer。
>
> **主题四 · 底图下载搁置标注**：前端 `download.js` / MapDownloader / MyDownloadTasks / useDownloadStore 注明后端模块已删、接口 404；代码位置见 [`plan-download-feature-git-marker.md`](../TODO/plan-download-feature-git-marker.md)（本地 tag `tile-download-last`）。
>
> **其他**：TopBar 中国快捷定位 layer 22→26；README 补充本地开发默认管理员（`SUPER_USER` 未配置时）说明。
>
> 日志：[`2026-09-18-online-presence-identity-fix.md`](../LLM_record/26-09/2026-09-18/2026-09-18-online-presence-identity-fix.md) ·
> [`2026-09-15-tile-proxy-vps-migration.md`](../LLM_record/26-09/2026-09-15/2026-09-15-tile-proxy-vps-migration.md)（proxy 回滚追加）

### V3.6.5 (2026-09-15) — 瓦片纠偏迁出本仓（HF 合规 + 开源独立）

> **HF 政策**：Space 禁止第三方内容中转。本仓删除 `backend/domains/**`、瓦片测试/脚本与 `core/http_headers.py`（`api/external_proxy.py` 误删后已于 V3.6.6 恢复）。
> **保留**：`core/coord_transform.py`（纯坐标）、`core/net_guard.py`（agent SSRF，非公开代理）。
> **迁出位置**：开源仓 `tile-proxy`；线上 `https://vpn.negiao.cn/proxy/*`（VPS `vpn.negiao.cn` → `src/backend/tile-proxy/`）。
> 前端 `VITE_TILE_PROXY_BASE_URL=https://vpn.negiao.cn`；`VITE_BACKEND_URL` 仍为 HF Space。
> 架构说明：[`tile-rectify-system.md`](../Architecture/tile-rectify-system.md)
> 日志：[`2026-09-15-tile-proxy-vps-migration.md`](../LLM_record/26-09/2026-09-15/2026-09-15-tile-proxy-vps-migration.md)

### V3.6.4 (2026-09-12) — 瓦片域高聚合 + 磁盘缓存自动清理

> SSRF 护栏与出站头实现迁入 `domains/tiles/infra/`；`core/net_guard`、`core/http_headers` 改为兼容 re-export。
> 新增 `GCJRE_CACHE` 按龄（7 天）+ 按容量（2GB）周期清理（默认每小时；`GCJRE_CACHE_*` 三维可关）。
> `/proxy/*`、`/tiles/*`、下载接口 URL 与行为不变。迁移说明见 `domains/tiles/__init__.py`。
> 日志：[`2026-09-12-tiles-domain-cohesion.md`](../LLM_record/26-09/2026-09-12/2026-09-12-tiles-domain-cohesion.md)

### V3.6.3 (2026-09-12) — 远程 GLB 数据源契约 + TOC 规范 + 瓦片 429 提醒

> **统一本批变更**（远程 GLB / TOC 契约审计 / 限流 toast / Worker 已迁出说明 / Force_command 数据源注册前置）。
>
> **要点**：远程 GLB 经 `dataImport.loadRemoteGlb` 注册，record 含 `sourceUrl`；TOC 显隐/透明度/定位/重定位/移除对齐；KMZ 透明度与 wayline 标签补齐；OL/Cesium 瓦片 429 toast；Force_command §3 增加数据源注册前置。
>
> 日志：
> [`2026-09-12-toc-datasource-contract-audit.md`](../LLM_record/26-09/2026-09-12/2026-09-12-toc-datasource-contract-audit.md) ·
> [`2026-09-12-proxy-rate-limit-l2.md`](../LLM_record/26-09/2026-09-12/2026-09-12-proxy-rate-limit-l2.md)

### V3.6.2 (2026-09-12) — 瓦片代理限流改为 L2 管理员可配

> **动机**：`/proxy/gcj2wgs` 等纠偏瓦片在浏览高峰大量 429，原 `PROXY_RATE_LIMIT` 为 L1 进程启动时读取，
> 改 env 需重建镜像。升为 L2，管理员面板即时调整。
>
> **改动**：catalog `PROXY_RATE_LIMIT` → L2（**默认 600**）；`proxy_shared` 每请求 `get_effective_int` 读取
> （DB `proxy_rate_limit` > env > 默认 600）；`GET/POST /api/admin/config/proxy-rate-limit`；
> 管理面板「瓦片代理限流」（0=不限流）；`deploy/.env` / `.env.example` 基线 **600（>0，§11.1.9）**。
>
> **规范说明**：Force_command §11.1.9 禁止生产 `deploy/.env` 将 `PROXY_RATE_LIMIT` 置 0，
> 且该节用户口头要求不得豁免。运行时管理员可设 0（操作选择）；仓库生产基线保持 >0。
> 日志：[`Docs/LLM_record/26-09/2026-09-12/2026-09-12-proxy-rate-limit-l2.md`](../LLM_record/26-09/2026-09-12/2026-09-12-proxy-rate-limit-l2.md)。

### V3.6.1 (2026-09-12) — HF Hub Webhook 告警 + Cesium 移动端导航/欢迎语

> **统一版本**（webhook L2 + 前端 debug 归并，避免与 origin `dd9b47ba` 双轨）：
> 补齐 `/api/webhook`（修 HF 连续 404 禁用），ACK 后后台轮询 Space `runtime.stage`，
> `BUILD_ERROR`/`RUNTIME_ERROR` 经 SMTP 告警；前端恢复欢迎语、Cesium 导航控件移动端 scale 适配。
>
> 完整分析、方案对比、Mermaid、测试与红线自查见
> [`Docs/LLM_record/26-09/2026-09-12/2026-09-12-hf-webhook-build-alert.md`](../LLM_record/26-09/2026-09-12/2026-09-12-hf-webhook-build-alert.md)。
>
> 配置新增：L3 `HF_WEBHOOK_SECRET`；L1 `HF_ALERT_EMAIL` / `HF_WATCH_SPACE_ID`（已同步 catalog + env）。
> **待用户操作**：`git pull --ff-only` 后 commit + push；HF Webhooks 重新启用；按需配 `HF_ALERT_EMAIL`。

### V3.6.0 (2026-09-11) — HF 后端恢复全量还原 + Worker 贪吃蛇代理

> **1、HF 封号应急全量还原**（对照 `492ca839` 逐项）：`deploy/.env` + `.env.local`
> `VITE_EMERGENCY_GUEST_MODE` 置 0；`LandingView.vue` 3 处入口回 `/register`；
> `client.js` 删除后端不可达负缓存（正常时期单次抖动不应熔断 30s）；
> `publicRuntime.ts` flag 缺省归零 + `catalog.py` 同步；flag 读取代码与 key 登记保留
> （批准的未来应急手段）。**保活全套明确不恢复**（§11 红线：封号原因，再犯不再复审）。
>
> **2、Worker 新增贪吃蛇动画代理**：`/api/snake` + `/api/snake-dark`（固定上游
> `raw.githubusercontent.com/NEGIAO/NEGIAO/output`，边缘缓存 6 小时，与 chart 共用
> 图片代理 helper）；NEGIAO.github.io 首页三处 URL 切 `api.negiao.cn`（站外仓库，
> 另行提交）；贪吃蛇改 JS 跟随站内 `data-theme`（`<picture>` 只认系统主题，
> MutationObserver 监听切换）。线上实测双路由 200 + 117KB 真图。
>
> **3、README 整理**：演示入口恢复原文（去应急括号，链接回到根域名）；
> 版本演进区 Star History 图表块经 review 确认删除（用户明确）。
> 日志：`Docs/LLM_record/26-09/2026-09-11/2026-09-11-code-review-v360.md`。
> 注：`84b95f52`（已 push，标题亦为 V3.5.38，HF 合规整改）与本仓 V3.5.38 行同号
> 共存系历史遗留（用户接受），自本版起以 V3.6.0 消解歧义。

### V3.5.38 (2026-09-10) — 落地页开源认可区 + Cloudflare Worker 边缘数据接口

> **动机**：个人预推免面试（9.16）在即，项目将放入简历，落地页需要实时展示社区认可
> （Stars/Forks/Star History）且在国内网络下稳定可达；版本号以根 README 为唯一来源，落地页动态跟随。
>
> **1、落地页「开源认可」区**（`frontend/src/app/LandingView.vue`）：Hero 首屏新增 Stars/Forks
> 实时 pills（含实时/缓存状态呼吸灯）；技术栈下方新增独立区块——大数字 Stars/Forks +
> 数据更新日期 + 白底 Star History 趋势图（限宽 760px 居中，`loading="lazy"`，点击跳交互版）+
> 项目渊源说明（本科课程实践 → 持续迭代）与 README 动态版本号（`{version}` 插值，抓不到时
> fallback 无版本号文案）。中英文案补进 `src/locales/core.js` 首屏同步包。
> 数据链路三级兜底：**本地缓存秒开 → Worker（8s 超时）→ 直连 GitHub → 占位**，失败永不白屏。
>
> **2、Cloudflare Worker 边缘接口**（新增 `workers/github-stats/`）：`GET /api/stats`
> 返回 `{ stars, forks, updatedAt, version, repo, fetchedAt }`（一次请求拿全量，边缘缓存 10 分钟）；
> `GET /api/chart` 代理 star-history 趋势图 SVG（边缘缓存 6 小时）；cron 每 15 分钟暖缓存；
> `GITHUB_TOKEN` 走 wrangler secret（限额 60/h → 5000/h）；自定义域名 `api.negiao.cn`。
> 版本号解析与前端同构三档：①"当前版本 Vx.y.z"声明 → ②版本演进表首行 → ③页脚 `<sub>`。
>
> **3、配置接线**（L1 非密）：`deploy/.env` + `.env.local` + `.env.example` 新增
> `VITE_GITHUB_STATS_WORKER_URL`（`frontend/src/config/publicRuntime.ts` 统一导出
> `GITHUB_STATS_WORKER_URL`，为空自动降级直连）；`backend/config/catalog.py` 同步登记。
> 验证：线上实测 29 stars / 10 forks，`/api/stats` 与 `/api/chart` 均为 200 且命中边缘缓存；
> `npm run build` 通过，产物含新域名；双门禁通过。
> 日志：`Docs/LLM_record/26-09/2026-09-10/2026-09-10-landing-github-stats-worker.md`。
>
> 另含开源认可区标题下求 Star/Fork 引导条（无框独立条，不嵌卡片；
> Star 主按钮直达仓库，Fork 次按钮直达 fork 页；初版实心绿渐变过重已推翻重做）。

### V3.5.37 (2026-09-03) — 百度纠偏代理上线 + 接缝修复 + 瓦片域重组（多批次归并单一版本）

> 本版本为 2026-09-02→09-03 期间多批次暂存工作经整合 Code Review 后归并的**单一版本**
> （用户明确指令压合，豁免版本号规范"不合并"条款，仅本次生效）。
> 最终落点：`backend/domains/tiles/` 瓦片域（纠偏/直通代理路由 + 底图下载 + 纠偏底座库）与
> `backend/core/` 横切基础能力；URL 与行为零变化。
>
> **1、百度 BD-09 纠偏代理上线**：百度 BD09MC 并非精确球面墨卡托，而是 JS API v2.0 的
> LL2MC/MC2LL 分段多项式拟合（北京地区球面公式系统性偏差 x≈+15km/y≈−23km，z16 天安门实测偏西北约 12km）。
> 新增 BD 瓦片网格数学（居中原点、Y 轴向上、`res=2^(18-z)`，`z_bd≈z_out+1` 跨网格对齐）与
> `/proxy/bd2wgs`、`/proxy/wgs2bd` 路由（内存 TTL 缓存 + 异常分级，注册于通用代理之前）；
> Referer 白名单新增 `bdimg.com`；前端新增 `bd2wgsProxyUrl`（索引契约注释）、百度底图预设与图层。
> 验证：z16 双模板地标对齐 + 双向 E2E 目视确认。
> 日志：`Docs/LLM_record/26-09/2026-09-02/2026-09-02-bd09-tile-proxy.md`。
>
> **2、bd/gcj 相邻瓦片拼接缝修复**：根因为轴对齐 box 近似（bd：四角取极值压扁倾斜平行四边形，
> 角点偏差达 0.88 源像素，相邻瓦片共享边误差反相关）与 `int()` 截断 256 窗口拷贝
> （gcj：达 1px 量化误差 + 约 −0.5px 系统偏移）。双向改用精确四角 QUAD 透视重采样
> （共用 `_quad_warp`；bd 用 BICUBIC，gcj 用 BILINEAR，一行可切 NEAREST），共享边端点 bit 级一致；
> 旧函数标记 deprecated 保留；磁盘输出分类升版（`bd2wgs2`/`wgs2bd2`/`gcj2wgs2`/`wgs2gcj2`），源缓存复用。
> 验证：合成网格线 0 错位，z16 天安门 2×2 白路贯通，gcj 真实瓦片锐度保留约九成。
>
> **3、后端瓦片域重组**：`bd|gcj_rectify` → `tile_rectify/{common,gcj,bd}`（依赖铁律 `bd → common ← gcj`），
> 再归入 `backend/domains/tiles/{rectify,download,routes_rectify,routes_passthrough,proxy_shared}`；
> `api/proxy.py`（738 行）按节拆分（AST 校验逐字一致）；`download_xyz/`、`utils/`（→`core/`）原样下沉；
> `tests/tiles/` 分组 + 路由顺序回归测试；`config/` 搬迁取消（保持顶层干净小包）。
> 附带修复：`api/location.py` 漏改旧 import（Docker 启动崩溃根因）、`get_cache_dir` 硬编码父级误指
> （改按 `pyproject.toml` 向上查找）、2 处 stale 注释与 docstring 路径 + 门禁脚本 typo。
> 验证：新包重算逐字节一致，`pytest` 42 passed，双门禁通过，`import app` 全量门禁脚本固化。
> 日志：`2026-09-03-backend-tile-rectify-reorg.md`、`2026-09-03-backend-tiles-domain-phase1.md`、
> `2026-09-03-backend-startup-fix-phase2.md`、`2026-09-03-backend-import-gate-closeout.md`（均在
> `Docs/LLM_record/26-09/2026-09-03/` 下），方案：`Docs/TODO/backend-reorg-plan.md`。

### V3.5.36 (2026-08-29) — 首页/登录页 Cesium.js 抢跑加载修复

> **症状**：访问落地页 `/#/` 时 Network 立即出现约 6MB 的 `cesium/Cesium.js` 请求，`map-core-ready` 后的延迟预热策略完全失效。**根因**：`cesium-shim.js` 模块顶层以 IIFE 立即注入 Cesium CDN `<script>`（`import 即下载`），而 Rollup 把 shim 与入口启动链所需的 `publicRuntime` 配置（后端地址/超时/OAuth client id）以及 `@cesium-extends` 一并归入 `vendor-planar-route` chunk——入口为拿配置静态加载该 chunk 时，chunk 求值即执行注入副作用。**修复**：注入重构为显式幂等 `ensureCesiumLoaded()`（`window.Cesium` 已在直接 resolve；重复调用返回同一 `cesiumReady`），模块求值零副作用、对 chunk 归属免疫；`loadCesiumRuntime()`（切 3D 时显式触发+等待）与 `scheduleCesiumWarmup()`（预热）改为显式调用；预热延迟 10s → **6s**。涉及 `cesium-shim.js`、`domains/cesium/composables/core/cesiumRuntime.js`、`domains/common/data-import/cesiumWarmup.js`、`cesium.d.ts`、`app/HomeView.vue`（注释）。验证：构建后新产物中顶层注入调用已消失（`appendChild(r)}e(0)})();` → 函数内封装），入口 chunk 零 Cesium 请求路径；日志 `Docs/LLM_record/26-08/2026-08-29/2026-08-29-fix-landing-cesium-eager-load.md`。

### V3.5.35 (2026-08-29) — 暂存区多批次归并：体积云天际线白闪修复 + 云↔大气互斥 + 天空旁路封堵 + 工具面板下拉白底白字修复 + 全项目同类排查 + 散项修复

> 本版本为暂存区多批次不规范提交（原临时编号 V3.5.35~36，含未记录散项）经整合 Code Review 后归并的**单一版本**。审查日志：`Docs/LLM_record/26-08/2026-08-29/2026-08-29-code-review-staged-v3535.md`；分项分析：`2026-08-29-fix-cloud-sky-flicker-mutex.md`、`2026-08-29-fix-ctp-select-dropdown-ui.md`、`2026-08-28-fix-atmosphere-autofade-dependency.md`。

> **1、根因修复——体积云天际线白屏闪烁**：开启体积云后近地面/天际线掠射带白屏闪烁。根因为启动时 `scene.backgroundColor = WHITE` + `skyBox.show=false` 与 Bruneton 管线（three-geospatial 移植）的黑太空设计假设冲突——掠射带 `eyePos.z` 深度抖动使 `hasScene`/`isSky` 帧间翻转，天空辉光与白底透传交替即白闪；其"天际线黑带救援"（`lum<0.04`）在白背景下永不命中。修复：管线启用时快照并压黑 `backgroundColor`，关闭/卸载时恢复（`setupCloudIntegration.js`）。排查要点："操控大气面板就不闪"是红鲱鱼——真实机制为 `applyBaseAtmosphereParams` 副作用重开 skyBox 把白背景换暗；首版"双地面大气叠加"假设被实测证伪（互斥逻辑保留，属独立行为规范）。

> **2、体积云↔地面大气双向互斥**：两套大气模型同时渲染同一批地面像素属架构性双重渲染。规则：开体积云 → 记录并关闭原生地面大气（面板同步熄灭）；关体积云 → 恢复开启前状态；手动开地面大气 → 自动关闭体积云。Tellux 主开关（启用路径硬写 `showGroundAtmosphere=true`）纳入同一互斥；`updateGroundAtmosphereFade` preRender 回调对旁路直写逐帧兜底压制。

> **3、天空状态旁路封堵**：新增 `isCloudPipelineActive(viewer)` 查询接口（WeakSet，管线就绪/销毁/失败同步注册注销），穷举门控原生天空 show 写入点——大气面板 `applyBaseAtmosphereParams`（skyBox）、`cesiumAtmosphere.js` 三函数（configureSolarLighting/configureRealisticAtmosphere/restoreRealisticAtmosphere）、Tellux 恢复路径（CesiumAdvancedEffects）、洪水模拟 prepareScene/restoreScene（FluidSimulationPanel）。未来新增写原生天空状态的代码前必须先查该接口。**整合 Review 补强两处**：① `FluidSimulationPanel.restoreScene` 的 `showGroundAtmosphere` 快照恢复原无门控（与同函数 skyAtmosphere 守卫不对称）——洪水模拟运行期间开启体积云后结束模拟，会把快照旧值写回重开地面大气（依赖逐帧兜底存在单帧双大气窗口），已补 `!isCloudPipelineActive(viewer)` 门控；② WeakSet 注册时序提前——原在 `createCloudAtmosphere` 纹理加载（4×8MB 可达数秒）完成后才注册，加载窗口期门控失效（白闪可复现），提前至 `applySkyOwnedByPipeline` 之前使所有权即刻生效；并修复 disposed 路径（加载中关闭/卸载）WeakSet 残留 + 天空状态停留接管态 + 连续渲染计数泄漏。

> **4、修复大气高度渐隐前提依赖缺失**：`groundAtmosphereAutoFade` 依赖 `showGroundAtmosphere` 开启，但控件未设依赖——地面大气关闭后渐隐开关与两档高度滑杆仍可操作。修复：渐隐开关补 `disabled: showGroundAtmosphere === false`，两滑杆 disabled 改为双重条件。

> **5、修复 Cesium 工具面板下拉列表白底白字（option 弹出层 UI 接线）**：暗色浮层中下拉展开后 `<option>` 弹出层为浏览器默认白底，文字继承面板浅色字（`--ctp-text`）→ 白底白字不可读。涉及两类来源：① 模板级原生 `<select>`（WMS 图层选择器、远程 3D 服务类型）；② modules 模块卡片内嵌下拉——`LilGuiControls.vue` 内 lil-gui 运行时注入的 `<select class="lil-selector">`（全部 `type:'select'` 控件，Cinematic FX/流体面板复用）。修复：select 声明 `color-scheme: dark`；新增 option 配色块——暗底 `--ctp-option-bg`（激活主题预留悬空令牌）+ 浅色字 `--ctp-text`，hover/checked 复用「深绿选中族」令牌；模板级 select 另有 `.is-embedded` 嵌入亮色态回退白底深字。**全项目同类排查**：13 文件 22 处原生 select 逐一核验，其余均处亮色宿主（深色字）无同类缺陷，无新增修复项。

> **6、Chat 个人 Key 模式模型选择修复**：① reload 优先级修正——旧逻辑把 `pool[0]` 排在 `dc.model` 之前，localStorage 为空时 reload 用列表第一项覆盖用户已保存/刚选的模型，改为「已保存选择 → dc.model → 首个可聊模型」三级优先；② 个人 Key 模式补 `saveModel` 持久化（按模式隔离存储，与默认 AI 模式同口径），此前漏写导致 reload 永远走兜底链。

> **7、TOC 关闭按钮图标化 + 分享文案 emoji 清理**：TOCPanel 关闭按钮由文字按钮改为 Lucide `X` 图标（新增 `.toc-icon-btn` 样式，符合 UI 图标规范）；`shareCopied` 中英文文案移除 emoji 前缀（toast 文案规范化）。

> **涉及文件**：`frontend/src/domains/cesium/modules/cloud/{setupCloudIntegration,index,cloudQualityPresets}.js`、`modules/cloud/lib/ThreeGeospatialPipeline.js`（排查注释）、`modules/fluid-simulation/FluidSimulationPanel.vue`、`composables/toolModules/{useCesiumToolModules,atmosphereModule}.js`、`components/{CesiumContainer,CesiumAdvancedEffects,CesiumToolPanel,LilGuiControls}.vue`、`composables/scene/cesiumAtmosphere.js`、`domains/common/chat/composables/useChatAgentConfig.js`、`domains/common/layer-tree/components/TOCPanel.vue`、`locales/{zh-CN,en-US}.js`。

### V3.5.34 (2026-08-28) — 大气渲染修复与增强 + HENU 矢量瓦片全链修复 + Chat 配置面板改版

> 本版本为暂存区多批次不规范提交（原临时编号 V3.5.34~35）经整合 Code Review 后归并的**单一版本**。审查日志：`Docs/LLM_record/26-08/2026-08-28/2026-08-28-code-review-staged-v3534.md`；分项分析：`2026-08-28-fix-skyatmosphere-lightintensity.md`、`2026-08-28-fix-henu-vectortile-layer-type-mismatch.md`、`2026-08-28-feat-vectortile-server-style.md`。

> **1、修复天空大气光强参数失效**：Cesium 1.121（2024-09 大气系统统一重构）将 `SkyAtmosphere.lightIntensity` 更名为 `atmosphereLightIntensity`（引擎默认值 50）。项目使用 Cesium 1.132，`CesiumContainer.vue` 的 `applyBaseAtmosphereParams` 仍写旧属性名，且赋值前有 `if ('lightIntensity' in sky)` 防御检查——旧属性在实例上不存在，赋值被**静默跳过**（无报错），实际光强一直停留在引擎默认 50。修复：优先写入 `atmosphereLightIntensity` 并保留旧属性名 `else if` 兼容回退（支持 Cesium < 1.121）；`atmosphereModule.js` 滑杆上限 30 → 100（引擎默认 50 高于原上限）。修复后参数真实生效，配置默认值 16 低于引擎默认 50，光晕比失效期间略暗属预期；调到 >50 可获得更亮光晕。

> **2、修复 HENU 边界矢量瓦片在 OL 中渲染空白**：图层类型与 source 类型错配——启动引导期不可见图层以 `createRasterBasemapLayer(null)` 创建为 **TileLayer** 占位；切换挂载时 `useMapState.js` 的 `ensureLayerSourceById` 用 `cfg.createSource()` 产出 **VectorTileSource** 后直接 `layer.setSource()`——OL 的 TileLayer 渲染器只能消费 image 瓦片，VectorTileSource 的要素瓦片无 image 可画，导致**有网络请求、无画面**（网络/数据层因素已实测排除：瓦片 200、合法 MVT、无 gzip、CORS 正常、512px 网格吻合）。同型隐患存在于 `refreshAllBasemapSourcesForHD()`，且其"本系统暂无矢量瓦片、一律跳过 VectorTile"分支属错误假设。修复：① `basemapLayerFactory.js` 新增共享助手 `applyBasemapSourceToLayer()`——类型一致轻量 `setSource`，不一致按旧图层 visible/zIndex/opacity 经 `createBasemapLayerFromSource` 重建图层实例，调用方负责 `map.removeLayer/addLayer` 替换并同步 instanceMap；② `ensureLayerSourceById` 接入助手；③ `refreshAllBasemapSourcesForHD` 移除矢量跳过分支、接入助手并新增 `mapInstanceRef` 注入（MapContainer 同步传参）。

> **3、新增矢量瓦片服务端样式适配器（零依赖）**：矢量瓦片可加载后仍用通用兜底样式，未应用 ArcGIS 下发的 Mapbox 样式。新增 `vectorTileStyleAdapter.js`（项目无 ol-mapbox-style，不新增依赖）：从瓦片 URL 模板推导 `resources/styles/root.json`，编译为 OL StyleFunction（line/fill/circle 基础 paint + 最小 filter 表达式；symbol/text 与 paint 表达式明确降级），`createVectorTileBasemapLayer` 创建后异步拉取应用——成功前/失败时保持兜底样式渐进增强，未命中要素回退兜底保证不丢。HENU 边界渲染为"黑主线+紫晕线+浅色宽晕"，未定国界为虚线。**整合 Review 补强**：filter `==/!=` 改宽松相等（MVT 属性常以 string 编码，如 `_symbol: "0"` vs 数值 0，对齐 Mapbox legacy 语义）；`line-dasharray` 仅接受全有限数值数组常量，表达式形态安全忽略防 NaN 污染 Stroke。

> **4、新增地面大气相机高度渐隐 + 大气光强链路收敛**：地面大气按相机高度 smoothstep 渐隐（低于下限全关：市/城乡/建筑尺度；高于上限全开：省/国家级），`applyAtmosphereParams` 与渐隐共用 `computeGroundAtmosphereBaseIntensity()` 同一基准（基础滑块值 + Tellux 月光增益）。**整合 Review 修复两处**：① preRender 帧回调节流条件 `fadeStep < 0.002 && factor !== 0` 在低空视角（factor 恒 0）永不成立，导致每帧写属性 + `requestRender()`，把 requestRenderMode 按需渲染打回连续渲染——改为"系数未显著变化纯读返回，仅从正系数首次落到 0 强制落盘"，恢复空闲零开销；② 光强硬钳位 `Math.min(base + moonBoost, 12.0)` 在滑杆默认值提到 16（max 25）后把 12 以上行程静默吞掉——钳位下限改为随基准值抬升 `Math.max(base, 12.0)`，月光增益仍受软顶控制。另：`initViewer` 设 `useBrowserRecommendedResolution: false` 按物理像素渲染（Windows 125%/150% 缩放下瓦片不再被拉伸发虚；HiDPI 交互期填充成本上升，已有 requestRenderMode 按需渲染兜底）；`cesiumAtmosphere.js` 写实天空大气光强 12→20；大气面板补 hue/saturation/brightness shift 与天空大气光强/亮度/饱和度/瑞利标高滑杆（i18n 双语）。

> **5、Chat 配置面板改版**：四卡片（接入凭据/模型/生成参数/系统提示词）支持折叠（默认仅展开"模型"），`ChatPanelContent` 顶部滚动区封顶 max-height 55% 防止展开后挤占消息区；模型下拉改为独立过滤词 `modelQuery`（不再拿常驻的 draft.model 当过滤词），模型选择改为"仅改草稿、点保存设置后生效"语义（`defaultAIModel` 为默认 AI 模式实际请求模型源；v2 存储 key 使历史脏数据一次性失效）；`resetProviderOverrides` 修复默认 AI 模式误清 `directConfig`（存管理员 base_url/model）与后端代理模式重置形同未做（三处"上次选择"来源全清）。

> **涉及文件**：`frontend/src/domains/cesium/components/CesiumContainer.vue`、`frontend/src/domains/cesium/composables/scene/cesiumAtmosphere.js`、`frontend/src/domains/cesium/composables/toolModules/atmosphereModule.js`、`frontend/src/domains/cesium/composables/toolModules/useCesiumToolModules.js`、`frontend/src/domains/ol/basemap/composables/basemapLayerFactory.js`、`frontend/src/domains/ol/basemap/composables/vectorTileStyleAdapter.js`（新增）、`frontend/src/domains/ol/basemap/composables/useBasemapStateManagement.js`、`frontend/src/domains/ol/composables/useMapState.js`、`frontend/src/domains/ol/components/MapContainer.vue`、`frontend/src/domains/common/chat/components/ChatConfigPanel.vue`、`frontend/src/domains/common/chat/components/ChatPanelContent.vue`、`frontend/src/domains/common/chat/composables/useChatAgentConfig.js`、`frontend/src/locales/zh-CN.js`、`frontend/src/locales/en-US.js`。

### V3.5.33 (2026-08-27) — 全项目审查离散缺陷集中修复

> 本版本为 2026-08-27 四维全项目 Code Review（后端安全 / 前端质量 / 性能泄漏 / V3.5.30~32 回归风险）的离散缺陷集中修复，多会话产出归并为单一版本。完整分析：`Docs/LLM_record/26-08/2026-08-27/2026-08-27-full-project-code-review-and-fixes.md`。结构性重构（大文件拆分、API /api/v1 前缀迁移、TS strict、连接池）单独评估不在此列。

> 1、回归修复（V3.5.30~32 引入）：① TOCPanel 绘制页入口 `handleInteraction` 固定驱动 OL 地图 → 委托引擎感知的 `handleControlsMapInteraction`，HomeView 九个公交/驾车桥接统一 `callCesiumBridge()`（容器未就绪显式 reject，消除"静默成功"误判）；② viewer 重试重建后 TOC 僵尸档案——useCesiumDrawMeasure/useCesiumRouteRendering 的 reset() 补 purgeRecord 清档；③ unifiedActionRouter 检测 thenable 并 `.catch` 包装，异步 rejection 不再逃逸也不再被误记"已处理"；④ useChatSession 移除 sessions 深度 watch（流式期间逐字深遍历 + 全量 JSON.stringify 卡顿），改 11 个离散变更点显式 schedulePersist，ChatPanelContent 在流结束边界（完成/出错/停止）通知；onScopeDispose 时 pending 防抖先同步 flush 再清理（防关闭面板丢最近改动）；⑤ AttributeTable / MapDownloader 改 defineAsyncComponent 异步加载，移出首屏 chunk。
> 2、安全加固：① location.py 私有符号导入消除——新增公开鉴权依赖 `resolve_optional_session()`（auth/dependencies.py），删除本地重复实现；② DEV_DEFAULT_ADMIN_PASSWORD 单源 config/catalog.py。（管理端数据浏览器维持现状：admin 即最高权限，允许对任意表增删改，未引入表级写白名单）
> 3、性能与正确性：① loadedDataSources/wind2D 改 shallowRef（消除 Cesium 原生句柄双身份，写入点均为整组替换已核实安全）；② CesiumAdvancedEffects preRender uniform 变更检测门控（fog/HBAO/tiltShift/atmosphere 各自缓存上次值，requestRenderMode 下相机静止不再反复写入打断脏检查）；③ finishInteraction 成品落盘 try/catch 回滚半成品实体；detachEntityFromScene 地形分支补 Cesium 构造器守卫；clearAllDataSources 回退分支补可观测 warn；文件夹清空 toast 文案改为进行时语义（i18n 双语同步）。
> 4、单源收敛：① 新增 common/utils/datetime.js（parseDateValue/formatDateTime/formatTimeShort/formatDateEpoch），六处重复日期格式化全部接入薄包装并保留各自回退语义；② 新增 common/utils/mapDefaults.js（DEFAULT_SEARCH_ZOOM/MAX_SEARCH_ZOOM），GISCommander/useMapState.locateAddress/chatIntentFallback/agentToolsSchema 四处 zoom=16 魔法数字统一；③ compat.js nadir 公式委托 cesiumScale.js 单源。
> 5、死代码清理（均经零引用验证）：GeoWTFS.js(1053 行)、universalAmapParser(298)、MapEasterEgg.vue(285)、vectorWorkerUtils(128)、interactionHandlers(31)、useDataManager(341)、routeService(3)、loadTiandituSdk(95) 及 frontend/.tmp-test/*.mjs 调试脚本 ×4。

### V3.5.31 (2026-08-26) — 统一图层管理 P0~P2 全链落地 + OL↔Cesium 视图尺度系统

> 本版本整合原多批次中间提交（曾临时编号 V3.5.31~V3.5.34）为单一版本。计划文档：Docs/TODO/archive/unified-layer-management-refactor-plan.md（L3，用户批准执行）、Docs/Architecture/ol-cesium-coordinate-transform-spec.md。

### V3.5.32 (2026-08-27) — 统一图层管理 P0~P2 全链落地与 OL↔Cesium 视图尺度系统（引擎感知迁移）

> 本版本落实 P0~P2 同时执行：绘制/测量引擎化、常用地点引擎化、公交/驾车规划引擎化；死代码清理；版本文档 SSOT 收敛至 V3.5.32。

> 1、绘制/测量：新增 useCesiumDrawMeasure.js 管理器，ScreenSpaceEventHandler 交互（点/线/面/测距/测面/清空/撤销），EllipsoidGeodesic 表面距离+ENU shoelace 面积，成品实体贴地（点 heightReference/polyline clampToGround/地面多边形）+测量结果标签，TOC 建档 category='draw' 进「三维数据」分组；HomeView 3处 handler 引擎分支；i18n 双语提示
> 2、常用地点：handleTopBarJumpView 引擎分支，3D 下用 olZoomToCesiumHeight 把 OL z 换算为 Cesium 相机高度，l 参数同步 activeBasemap.value；纯视口跳转，无 TOC 注册需求
> 3、公交/驾车规划：新增 useCesiumRouteRendering.js，解析天地图 route/payload 结果（纯函数，不导入 @ol），贴地折线（步行段细线+低透明度、驾车段实线brand色），站点点+label，步骤定位/预览/清理，注册 category='route' 进「三维数据」分组；SidePanel/RoutesPlannerPanel 9个桥接函数按引擎注入对应实现；startPointPick Promise 语义对齐

> 4、修复（渲染崩溃级）：`useCesiumDrawMeasure.js#updatePreviewText` 曾把 `Cartesian3` 点集误当 OpenLayers 的 `[lng,lat,h]` 数组下标访问（`positions[0][0]` 等全为 `undefined`），`Cartesian3.fromDegrees(NaN,…)` 生成 NaN position 预览 Label，导致 Cesium 渲染视锥裁剪 `createPotentiallyVisibleSet` 抛 `RangeError: Invalid array length` 停止渲染；已改为按 Cartesian3 `x/y/z` 语义计算点/线/面预览锚点并做有限性校验。

> 5、修复（数据同步级）：TOC 移除数据源后 Cesium 场景不同步移除——`registerExternalDataSource` type 缺省 `'3dtiles'`，Ion 影像（ImageryLayer）/Ion 地形（TerrainProvider）注册时未传 type 被错记，删除时按字符串分派走 `primitives.remove(...)` 静默 no-op，而 loadedDataSources 已无条件删档 → watch → syncFromImport 删 TOC 记录，形成「TOC 已删档、场景仍渲染」不同步；新增 `loaders/utils.js#detachEntityFromScene` 对象级宿主探测卸载（entities/dataSources/imageryLayers/primitives 的 contains 引用比较分派 + TerrainProvider 特判复位椭球地形），`removeDataSource` / `clearAllDataSources` 探测优先、未命中回退 type 分支；注册处补准确 type（'imagery'/'terrain'）；配套 TYPE_LABELS（影像/地形）、OPACITY_SUPPORTED_TYPES+'imagery'、setRecordOpacity case 'imagery'。

> 6、修复（绘制/测量标注残留，用户复测定位）：① `useCesiumDrawMeasure.js#cancelActive` 只清理 `active.sketch` 与事件句柄，独立创建的 `active.previewLabel`（预览 Label 实体）从未摘除——每次绘制/测量交互都向 viewer.entities 泄漏一个不入任何句柄表的孤儿实体，且 updatePreviewText 每帧把其 position 静态化，所有 TOC 移除/清空链路均无法触达 → 已在 cancelActive 显式移除并置 null；② 绘制管理器 removeHandle 增加删除回执强校验（remove 返回值 + contains 兜底判定，幸存实体二次强制移除并 console.warn），useCesiumRouteRendering.removeHandle 同款对齐——把「链路已走完但场景仍显示」从静默降级为显式可观测告警。

> 7、整合会话 Code Review（暂存区多批次归并为 V3.5.32 单一版本）：① 根 README「项目简介·当前版本」仍停留 V3.5.31（vite 构建自此行正则提取 `__APP_VERSION__`）→ 同步 V3.5.32；② frontend-structure.md 结构树 scenePicker.js 画在 composables 层级且注释张冠李戴（其真实职责是 pickEarthPoint 场景取点，非坐标串解析）→ 归位 draw/ 目录并修正注释，toolModules 注释恢复通顺表述；③ `activateInteraction('Clear')` 只清成品句柄表不终止进行中交互（sketch/handler 存活，清空后继续点击会向场景追加脏数据）→ Clear 分支先 cancelActive 再 clearAllDrawings；④ 双击结束绘制前 Cesium 先派发两次 LEFT_CLICK 致末端重复点（测距虚高、线面赘点，右击结束无此现象）→ 新增 clickPixels 屏幕像素记录，finishInteraction 对末两点 ≤3px 像素间距去重；⑤ TODO 方案文档状态行「待用户批准」与现实矛盾 → 更新为已实施并附裁决结论。

> <!--
> 待后续补充：
> - capabilitiesProxy 兜底逻辑
> - WMS 默认全选语义
> - 文件夹级清空图层
> - viewer 销毁链 creditDisplay 补丁
> -->

#### 二、视图尺度系统补缺（P0/P1/P2）

- **viewScale/ 八模块**：解析模型+射线实测 Precision 校正；修复射线实测双重解包、compat 层旧签名丢失(mapSize/cesiumFovy/clamp)、校正环绝对容差失真三处缺陷
- **OPACITY_SUPPORTED_TYPES**：新增 draw；route 材质透明度基线在创建时固化，暂不开放
- **MANAGED_CATEGORIES**：draw / route 类记录由管理器句柄表驱动生命周期，不随 loadedDataSources 变化被清除
- **registerDrawing / remove / purgeRecord**：新增/修正引擎感知路由记录生命周期管理

#### 一、统一图层管理架构（P0/P1）
- **P0-1 引擎状态贯通**：HomeView → SidePanel → TOCPanel 新增 active-engine prop 链（'ol' | 'cesium'），TOC 首次感知当前引擎。
- **P0-2 zoom 按引擎分发**：zoomViaEngine 支持优先引擎参数——3D 模式下在线服务定位走 cesiumRemoteAdapter.flyTo，不再误飞 v-show 隐藏的 OL 地图；失败自动回退另一引擎。
- **P0-3 identify 常驻绑定确认**：rsvcInitTimer 轮询 + 无早退守卫已由前置批次落地（本轮核验）。
- **P0-4 :L: 复合 id 移除：跳过** —— 与现状路由协议冲突，依赖「子图层独立记录」专项先行，见 remote-service-sublayer-independent-layers-plan.md。
- **P1 统一 Action Router**：新增 common/layer-tree/actions/unifiedActionRouter.js（registerEngineHandlers / unregisterEngineHandlers / dispatchLayerAction），MapContainer 与 CesiumContainer 各自注册处理器并在 onUnmounted 反注册；HomeView 四个高频 handler（显隐/透明度/移除/定位）切换按引擎路由。
- **同批审查修复**：CesiumContainer adapter 调用签名修正（ops 处理器为对象解构签名，位置传参导致调用空转）；TOCTreeItem drag/drop 载荷变更兼容（contextActionManager 与 rsvc 分流器补 targetId ?? layerId 兼容读取）。

#### 二、统一图层管理拆分与收编（P2 两批次）
- **组合式函数产出**：useGeocoding.js（坐标三件套/地理编码+逆编码属性拼装/AOI 对话框状态机）、useTreeActionDispatcher.js（树动作分发+多选集递归/分块+拖拽排序委托）、useFileUpload.js（上传触发+200MB 校验+进度视图）、useSharedResources.js（共享资源扫描/加载包装）。
- **TOCPanel 宿主接线**：2977 → 2327 行瘦身 22%；dispatcher 暴露 syncUserLayers 由宿主 watch 转调保持原同步语义。
- **死代码清理**：LayerPanel 删 7 个死 props、TOCPanel 删 3 个死 emits（show-layer-properties 改经 dispatcher 直写 uiState）、SidePanel 删 4 个死事件中继（request/clear-download-extent 等，MapDownloader 实际不发出）。
- **文件夹级「清空图层」全类型接入**：protocol 新增 FOLDER_CLEAR_LAYERS；contextMenu 文件夹分支渲染危险项；remoteServiceTocActions（组头=注销全部/单服务=注销该服务）、cesiumTocActions、TOCPanel 普通分组三路消费；三大分组组头补 actions.remove 能力声明。
- **子图层叶子「取消叠加」升级为「移除」**：remoteServices 新增 removeRemoteServiceSublayer（sublayers/selectedIds/layerOrder 三处剔除，删至最后一个自动注销）；effectiveSelectedIds 消费端唯一入口——WMS/ArcGIS 动态服务默认全选语义 + 存量空选记录自愈（selectionTouched 触碰标记）。
- **三维数据收编统一 TOC**：CesiumToolPanel data tab 只留导入（删除「已加载数据列表」整块 UI 与无人消费的 request-range-sample 采样链）；管理动作全部走 TOC 右键菜单——「调整高程」（菜单内嵌滑杆，范围=基座高±100m）、「材质模式」（五选一下拉）、「调整位置」（GLTF 重定位复用既有坐标弹窗）、「拉伸至高程」（GeoTIFF）；cesiumLayers store 补 baseHeight/heightRange/materialMode 建档与 setBaseHeight/setMaterialMode/requestReposition/requestStretchHeight 双向回写；syncFromImport 投影高程初值回退链。
- **i18n**：补齐 layer.nothingToClear / layer.folderCleared 中英文案。

#### 三、OL↔Cesium 视图尺度系统（Canonical Ground Resolution）
- **模块化架构**：common/utils/viewScale/ 八模块——constants（常量 SSOT）/ precision / webMercator / openlayersScale / cesiumScale / conversion / compat / browserAdapter + index 桶式入口；旧 viewScaleConverter.js 降级为兼容再导出 shim。
- **解析模型**：nadir 精确式 G=2h·tan(fovY/2)/vh；任意 pitch 斜距近似及逆变换；正俯视球面弦长闭式解 measureNadirSphereChord + 一次比例迭代将平面/球面系统差压至 ULP 级。
- **射线测量（Precision）**：pickRay→globe.pick 相邻像素距离采样（中心+四邻候选回退），Terrain 自动生效；solveCameraHeightBinary 二分求解供 Terrain 场景数值收敛；模式切换结束做一次比例校正消除曲率系统差。
- **HomeView 接入**：buildCesiumQueryPatchFromOl → convertOlViewToCesium（earthModel:'sphere'）；syncOlFromCesiumPayload → convertCesiumViewToOl（注入射线实测优先）；URL z 序列化三处统一保留两位小数（米级高度精度充裕，URL 简洁；中间换算全程全精度，仅序列化端量化）；负零归一化杜绝 '-0.00'。
- **启动白屏修复**：constants.js 补齐 MIN_CESIUM_HEIGHT/MAX_CESIUM_HEIGHT/MIN_OL_ZOOM/MAX_OL_ZOOM 兼容导出，修复 ESM 具名导出缺失导致的 main.js SyntaxError。
- **OL→Cesium 极近视角修复**：切引擎时换算失败不再残留 OL 缩放级别 z——useMapViewUrlState 无条件写入默认相机高度 + buildCesiumQueryPatchFromOl 失败兜底米制补丁。
- **验收**：z=4 往返 400 轮 max|Δzoom|=0（6dp 序列化下字符串级恒等；后按用户裁决收敛为 2dp 序列化，量化误差 ≤ 半米级高度 / 0.005 级 zoom，视觉无感）；小数 zoom（5.32/8.716/12.00453）×20 轮稳定；详见[维护日志](../LLM_record/26-08/26-08-26/2026-08-26-ol-cesium-z4-roundtrip-acceptance.md)。

#### 四、整合会话 Code Review 修复（本批次）
- **P1 射线实测双重解包**：HomeView.syncOlFromCesiumPayload 对 cesiumContainerRef.measureGroundResolution()（已返回 number）再取 `.groundResolution` 恒为 undefined → 3D→OL Precision 链路完全失效，静默退化为解析模型。已去除多余解包。
- **P1 compat 层旧签名回归**：viewScale 模块化后 olZoomToCesiumHeight 仅认 viewportHeight/fovY，而 mapCommandAdapters.js 仍传 mapSize/cesiumFovy/clamp → 视口高度恒回落 768、Cesium 实际 fovy 被忽略、clamp 失效。compat.js 补齐三个旧参数别名支持并恢复严格互逆（cesiumHeightToOlZoom 同步改走带纬度钳制的 groundResolutionToWebMercatorResolution）。Node 实测新旧两签名往返均零漂移。
- **P2 Precision 校正环容差失真**：setMapView 校正判定 nearlyEqual(measured, targetG, 1, 1e-6) 的绝对容差 1 m/px 在近距视角（G≈0.1~1 m/px）会吞掉全部校正需求，改为纯相对判定（1e-9, 1e-6）。
- **P2 SSOT 死代码清理**：删除 viewScale/canonicalScale.js——全仓零引用且与 conversion.js 存在同名导出（canonicalScaleToCesiumView/OlView），双事实源隐患。
- **P3**：precision.js 钳制函数改用 constants SSOT 边界（值不变）；useCesiumToolModules showGroundAtmosphere 注释与取值对齐（false=关闭）。

---

### V3.5.30 (2026-08-25) — 在线服务子图层独立管理与双引擎点击查询

> 本版本整合了 V3.5.30~V3.5.38 多个中间版本的在线服务功能开发，统一为一个提交。

- **WMS/ArcGIS/XYZ/WMTS 四协议统一注册 TOC**：新增 remoteServices 注册表（会话态）+ remoteServiceNodeBuilder（TOC 节点构建）+ remoteServiceTocActions（TOC 动作分流），支持服务 folder + 子图层叶子两级树结构。
- **ArcGIS 动态服务拆分渲染**：每个勾选子图层独立 export 请求（客户端 zIndex 控制叠放，拖拽即时生效）；`usesPerSublayerRequests` 判定 + `renderOrderedIds`/`visualOrderedSublayerIds` 视觉序。
- **点击查询弃用 identify 改用 query**：`/{layerId}/query` 精确点查替代 `/identify`（消除 top/all 语义歧义）；按视觉叠放序取第一个有要素的子层展示。
- **属性表精确拉取**：右键打开属性表按子层 `/{layerId}/query?outFields=*&returnGeometry=false` 拉取，字段别名映射、esri 类型转换、多子层合并含「子图层」来源列。
- **Cesium 适配器**：per-sublayer split 渲染 + viewer 就绪自愈挂载 + 常驻点击查询监听 + restack 方向修正。
- **OL adapter**：per-sublayer split 渲染 + splitZIndex 子带内排序 + custom 底图实例退位（渲染收口注册表）+ 地图就绪补挂 watch。
- **TOC 集成**：buildRemoteServiceGroup 注入 layerStore.layerTree；handleRemoteServiceTreeAction 分流器直调注册表；LayerPanel rsvc folder 显隐原样上抛。
- **会话态生命周期**：注册表不做 localStorage 持久化，刷新即清（对齐 cesiumLayers 容器卸载即清档模式）。

### V3.5.29 及更早

### V3.5.38 (2026-08-25) — 在线服务注册表 Code Review 修复与优化

- **背景**：对暂存区「在线服务 XYZ/WMTS 统一接入」批次（V3.5.36/37）全面 Code Review，发现 2 个 P0 功能缺陷、4 个 P1 及多项结构问题。
- **P0 修复**：① `computeLayersParam` 排除式分支 `kind !== 'wms'` 使 WMTS 记录误入 ArcGIS 分支被加 `show:` 前缀 → 双引擎 WMTS 渲染全失效；改为按 kind 显式枚举（arcgis export 才用 `show:` 语法），新增 kind 默认安全兜底。② Cesium zyx「占位符换位」基于对 UrlTemplateImageryProvider 具名替换机制的错误认知 → 换位反而破坏 `{z}/{y}/{x}` 模板致瓦片错位；删除换位逻辑原样传入。
- **P1 修复**：③ Cesium restack 循环方向修正为头→尾（后注册者居上），与 OL zIndex 正向映射语义对齐。④ WMS「全不勾」语义裁决为空 LAYERS（不复活初始组合），修正字段注释矛盾。⑤ 结构树门禁补录 7 个漏登记文件至 frontend-structure.md 并跑至绿。⑥ 版本号治理：V3.5.35 下两条「同日补充」追认为 V3.5.36/V3.5.37 独立条目。
- **结构优化（SSOT 收敛）**：`parseRsvcNodeId`（节点 id 协议解析）、`renderSignature`（渲染签名）、`RSVC_GROUP_NODE_ID`(分组 id) 下沉 remoteServices.ts 唯一实现——此前 id 解析三处重复、签名双份复制、常量双导出 + LayerPanel 字面量硬编码；双 adapter dispose 补 `unregisterRsvcEngineApi` 反注册消除引擎切换 stale closure；zoomTo 入参语义纯净化（serviceId 不再剥前缀）；detectTileYScheme 正则 Annex B 遗留写法 `[^]` → `[\s\S]`。
- **验证**：vite build 通过；CheckStructureTree / CheckConfigRegistry 双门禁绿。
- **日志**：[2026-08-25-remote-service-code-review-fixes](../LLM_record/26-08/2026-08-25/2026-08-25-remote-service-code-review-fixes.md)

### V3.5.37 (2026-08-25) — 在线服务 XYZ/WMTS 统一接入 TOC（追认）

> 原记录于 V3.5.35「同日补充 3」，按版本号规范（每个 L2 任务独立 +1 修订号）追认为独立版本。

- **内容**：kind 扩展至四协议（`wms|arcgis|xyz|wmts`），新增纯 JS 解析模块 `xyzWmtsCapabilities.js`（行序判定 + WMTS Capabilities 解析）；OL/Cesium 双 adapter 各增 xyz/wmts 分支（OL WMTS 走异步建源 + 矩阵集投影三级匹配）；loadCustomMap 扩展注册分支并抽取 custom 实例退位复用函数；随 Cesium 渲染端落地移除引擎过滤及 `activeTocEngine` 死代码；清理调试残留 probe_check.ts 与根目录 nul。
- **日志**：[2026-08-25-remote-service-xyz-wmts-toc](../LLM_record/26-08/2026-08-25/2026-08-25-remote-service-xyz-wmts-toc.md)
- **同日补充**：WMS queryable 提取缺失 + GetFeatureInfo 未实现双断点修复（identify 链路扩展）。见 [2026-08-25-fix-remote-service-query-preserve](../LLM_record/26-08/2026-08-25/2026-08-25-fix-remote-service-query-preserve.md)；OL adapter 补 viewer 就绪自愈 watch。

### V3.5.36 (2026-08-25) — 在线服务 TOC 架构加固（追认）

> 原记录于 V3.5.35「同日补充 2」，按版本号规范（每个 L2 任务独立 +1 修订号）追认为独立版本。

- **内容**：① 消除双通道重复渲染——WMS/ArcGIS 注册成功后 custom 底图实例退位，渲染统一收口注册表 adapter；② OL adapter 地图就绪补挂 watch；③ 新增 `activeTocEngine` 引擎过滤（V3.5.37 已随 Cesium 落地移除）；④ 函数签名格式修复。
- **日志**：[2026-08-25-remote-service-toc-architecture-fixes](../LLM_record/26-08/2026-08-25/2026-08-25-remote-service-toc-architecture-fixes.md)

### V3.5.35 (2026-08-25) — 图层面板层叠顺序反向修复

- **背景**：图层控制面板中，列表顶部的底图/叠加图层在地图上反而被压在最底层，拖拽排序/右键"移到顶部"的实际渲染效果与面板显示顺序相反。
- **根因**：两套 zIndex 分配语义不一致——TOC 数据托管图层（`refreshUserLayerZIndex`）用 `Z_BAND.DATA + (N - 1 - index)` 反向映射（index 0 = 顶部 = 最高 z，正确）；而底图/叠加列表面板的 `refreshLayerInstances`（useMapState.js）与 `initializeBasemapLayers`（useBasemapLayerBootstrap.js）用 `zBand + index` 正向映射，且面板 `v-for` 直接按数组序渲染、"移到顶部"即 `dropIndex: 0`，UI 语义与 z 语义相反 → 层叠颠倒。
- **方案**：两处统一改为 `zBand + (list.length - 1 - index)` 反向映射，面板顶部 = 带内最高 zIndex = 地图最上层。显示带方案（zIndexBands.js SSOT：底图带 0~199 / 卷帘偏移 150~199 / 数据带 200~799 / 标注带 800~899 / 系统带 900+）不变，常规底图 z 上界仍为 N-1，不侵入卷帘带。
- **验证**：多底图叠加时面板顶部层压盖最上；右键置顶/置底、拖拽排序实时跟随；TOC 数据图层排序、卷帘左右层级、标注恒顶于数据层等回归行为不变。
- **日志**：[2026-08-25-fix-basemap-panel-zorder-reverse](../LLM_record/26-08/2026-08-25/2026-08-25-fix-basemap-panel-zorder-reverse.md)
- **同日补充**：修复 HomeView.vue 对 `remoteServices.ts` 的具名导入错误（`setRemoteServiceVisibility` → 实际导出 `setRemoteServiceVisible`），消除启动期 ESM SyntaxError 白屏。日志见 [2026-08-25-fix-homeview-import-name-mismatch](../LLM_record/26-08/2026-08-25/2026-08-25-fix-homeview-import-name-mismatch.md)。同日的在线服务架构加固与 XYZ/WMTS 接入已独立为 V3.5.36/V3.5.37 条目。

### V3.5.34 (2026-08-24) — GeoServer 探索部署整体移除

- **背景**：GeoServer（V3.5.31~33 累计三层迭代：并入镜像 → 反代加固 → NPE 修复）经实际试用判定不符合当前需求——现有 FastAPI + OL 直连架构已覆盖数据服务场景，而 GeoServer 带来镜像 +700MB、JVM 常驻、HF ephemeral 数据持久化三重负担。
- **内容**：`deploy/Dockerfile` 删除 geoserver-dist 阶段、Tomcat/OpenJDK 拷贝、RemoteIpValve 注入与 start.sh 两个后台子壳，apt 移除 unzip/libfreetype6/fontconfig/fonts-dejavu-core；`deploy/nginx.conf` 删除 /geoserver 分流段与 X-Forwarded map 归一化块。保留 server 级安全响应头等通用加固。
- **回溯指引**：探索结论（COG/PostGIS 外部化形态建议、REST 配置接口完整对象图要求等）见 V3.5.31~33 各日志；重建时推荐直接采用外部化形态。

### V3.5.33 (2026-08-24) — GeoServer 状态页 NPE 修复：废除手写预置 global.xml

- **背景**：HF/本地部署访问 `/geoserver/web/` 服务器状态页报 `WicketRuntimeException`，根因 `NullPointerException: Cannot invoke "org.geoserver.config.JAIInfo.getJAI()" because "jaiInfo" is null`。
- **根因**（已核对 GeoServer 2.26.2 源码）：deploy/Dockerfile 构建期预置的极简 `data_dir/global.xml`（仅 `<proxyBase>`）被启动时直接加载、不再生成默认配置；XStream 反序列化走 Unsafe 实例化（绕过构造器与字段初始化器），缺失节点即为 null，而 `GeoServerInfoImpl.readResolve()` 只回填 `settings` 不回填 `jai`/`coverageAccess` → StatusPanel 渲染必崩。
- **方案**：
  - 删除预置 global.xml 的 printf 行，空 data_dir 交由 GeoServer 首启自生成完整默认配置；原位置补警示注释禁止未来再手写预置。
  - start.sh Proxy Base 注入改为「GET 完整 settings.xml → sed 改 `<proxyBaseUrl>` → PUT 整体回传」——直接 PUT 部分 payload 因配置对象图缺失被拒绝（实测 500）；整体回传保留完整对象图并触发全量持久化。Proxy Base 兜底链路不变（请求探测 + REST 注入）。
  - （同日补充）apt 运行时依赖补 `libfreetype6`/`fontconfig`/`fonts-dejavu-core`：slim 基础镜像缺 libfreetype，状态页字体枚举触发 `libfontmanager.so` 加载即抛 `UnsatisfiedLinkError`（global.xml 修复后实测暴露）。
- **验证**：start.sh 提取片段 `sh -n` 通过；Dockerfile `docker build --check` 无警告；待重建镜像后实测状态页渲染、容器内 global.xml 含 `<jai>`/`<coverageAccess>` 完整节点、proxyBaseUrl 注入日志。
- **日志**：[2026-08-24-geoserver-global-xml-npe-fix](../LLM_record/26-08/2026-08-24/2026-08-24-geoserver-global-xml-npe-fix.md)

### V3.5.32 (2026-08-24) — GeoServer 反代链路加固：Nginx 协议归一化转发 + 安全头 + Proxy Base URL 启动自动注入

- **背景**：V3.5.31 将 GeoServer 并入全栈镜像后，HF 边缘终结 TLS、容器内 nginx 收到明文 HTTP，`/geoserver/` 段若透传 `$scheme`（或硬编码 https 牺牲本地调试）都会让 GeoServer 生成的重定向/表单/Capabilities 在线资源协议错误；且数据目录 ephemeral，后台手改 Proxy Base URL 重启即丢失。
- **方案**：
  - `deploy/nginx.conf`：http 块新增 `map $http_x_forwarded_proto/$http_x_forwarded_port` 归一化（有头采信边缘代理的 https/443，无头回落本机值，HF 生产与本地 compose 仿真双兼容）；`/geoserver/` 段改传 `$forwarded_proto` 并补 `X-Forwarded-Host $host`；段内显式补齐三条安全响应头（nosniff / SAMEORIGIN / Referrer-Policy，对冲 add_header 继承失效）。
  - `deploy/Dockerfile`（start.sh）：新增后台注入子壳——就绪探测（轮询 `/geoserver/rest/about/version.json`，最长 ~150s）后经 REST API `PUT /rest/settings` 写入 `proxyBaseUrl=https://negiao-webgis.hf.space/geoserver`；支持 `GEOSERVER_PUBLIC_URL` / `GEOSERVER_ADMIN_USER` / `GEOSERVER_ADMIN_PASSWORD` 覆盖，失败仅记日志不阻塞主服务。
- **关键裁定**：「Nginx 层强制 HTTPS」以语义强制落地（协议头归一化 + Proxy Base URL 固化 https），不做全局 301——否则会打挂容器内 `curl http://127.0.0.1:7860/health` 健康检查与本地 http 调试。
- **验证**：nginx:1.27-alpine `nginx -t` 通过（syntax ok / test successful）；start.sh 片段 `sh -n` 通过；待实机验证 Proxy Base URL 回显与安全头。
- **日志**：[2026-08-24-geoserver-proxy-base-url](../LLM_record/26-08/2026-08-24/2026-08-24-geoserver-proxy-base-url.md)

### V3.5.31 (2026-08-24) — GeoServer 并入全栈镜像（探索部署）

> 注：本条目为补录（上任务日志声称已追加但文件中缺失，V3.5.32 任务时发现并修复）。

- **内容**：`deploy/Dockerfile` 新增 `geoserver-dist` 多阶段源——直接 `COPY --from docker.osgeo.org/geoserver:2.26.2` 取用 Tomcat + geoserver webapp + OpenJDK17，结构性规避 bin-zip 下载在部分构建环境的 DNS 污染/损坏包问题；start.sh 第三服务 catalina 后台启动（堆 256m~1g，日志 `/tmp/geoserver.log`）；`deploy/nginx.conf` 新增 `location = /geoserver` 301 与 `location ^~ /geoserver/` 反代 `127.0.0.1:8080`。原前端/FastAPI 行为零变化；数据目录暂 ephemeral（Space 重建即重置，探索期接受）。
- **日志**：[2026-08-24-geoserver-hf-deploy](../LLM_record/26-08/2026-08-24/2026-08-24-geoserver-hf-deploy.md)

### V3.5.29 补充 — nginx 瓦片磁盘缓存 (2026-08-24)
 — nginx 瓦片磁盘缓存

- **背景**：`/proxy/gcj2wgs`、`/proxy/wgs2gcj` 纠偏接口与 `/proxy/{url}`、`/tiles/ships66` 瓦片代理每次浏览地图均穿透 FastAPI；后端内部缓存仅免重算，请求仍占用 Python 进程。多人访问场景下热点区域重复回源。
- **方案**（失效策略三选一，用户选定短 TTL 自愈）：`deploy/nginx.conf` http 块新增 `proxy_cache_path /tmp/nginx_cache/tiles`（2GB LRU、7 天 inactive）；透传段按缓存性拆分——`/tiles/ /proxy/` 走 `proxy_cache tiles`（仅缓存 200、TTL 1h、`proxy_ignore_headers Cache-Control Expires` 保证确定性、`proxy_buffering on`、新增 `X-Cache` 观测头），`/api/ /monitor/` 维持 SSE 关缓冲不缓存。
- **关键核验**：三个代理接口路由实测自 `backend/api/proxy.py:415-587`（全 GET 幂等）；proxy.py:422 的 `Cache-Control: no-cache` 为发往上游的请求头，不影响 nginx 缓存决策。
- **日志**：[2026-08-24-nginx-tile-cache](../LLM_record/26-08/2026-08-24/2026-08-24-nginx-tile-cache.md)
- **验证**：nginx:1.27-alpine `nginx -t` 通过；待实机验证 X-Cache HIT 与纠偏参数变更 ≤1h 自愈。

### V3.5.29 (2026-08-23 ~ 08-24) — 部署架构重组 Code Review 与修复：deploy/ 收敛链路对齐 + P0 构建期 env 路径修复

- **背景**：暂存区完成部署架构重组（L3 已批准方案）——`backend/Dockerfile`/`backend/docker-compose.yml` 删除，新建全栈单容器 `deploy/Dockerfile`（nginx 前端静态 + FastAPI 同容器，单端口 7860，HF Space 与本地同源）；根 `.env`/`.env.local`/`.env.example` 迁入 `deploy/`；门禁脚本归档 `Scripts/`；`LocalDev.bat` 全容器化（Node 工具链不再必需）。本版本对该暂存变更做全面 Code Review 并修复发现的问题。
- **审查结论**（nginx 透传段与后端路由实测吻合 ✅、compose env 挂载经 load.py 三级回退验证通过 ✅）：
  - **P0**：`deploy/Dockerfile` 构建期 `COPY deploy/.env /src/.env`，但 vite `selectiveEnvPlugin` 的 envDir 固定解析 `<frontend>/../deploy`（容器内 `/src/deploy/.env`）——路径错位使构建期 env 读空，前端 API 基址回落 `http://localhost:7860` 硬编码默认值，HF 线上全部 API 请求必挂。已改为 `COPY deploy/.env /src/deploy/.env` 并同步 sed 路径。
  - **P1**：vite.config.js 新增的 `VITE_DEV_PROXY_TARGET` / `VITE_WATCH_USEPOLLING` / `VITE_WATCH_INTERVAL` 未登记 → 违反配置门禁 F2。已在 `deploy/.env.example` 补登记（dev server 运行时开关段），CheckConfigRegistry 恢复全绿。
  - **P1**：README「双轨部署」仍引用已删除的 `backend/Dockerfile`（手动构建命令必失败）且描述过时的 subtree 部署。已改写为 git archive 组装 + 单容器镜像手动等价命令。
  - **P2**：CI「Assemble HF Space context」只拷 `Dockerfile` 未拷 `Dockerfile.dockerignore` —— BuildKit 按 `<Dockerfile路径>.dockerignore` 配对，缺配对则白名单失效，`stats.html`(1.7MB)、`tileset/`(33MB) 等噪音全部进入 HF 构建上下文。已补拷。
  - **P3**：`LocalDev.bat` 死代码清理：`ERR_NODE`/`ERR_NPM`/`ERR_NPM_INSTALL` 无引用 goto 标签删除、重复 `FRONTEND_DIR` 赋值合并、「root .env」过时提示文案更正为 deploy/。
- **文档同步**（subtree→git archive、根 .env→deploy/.env 全量对齐）：[project-structure.md](../../Docs/Guide/project-structure.md) 补 `Write-Color.ps1` 条目；[backend-structure.md](../../Docs/Guide/backend-structure.md) 死条目（.dockerignore/Dockerfile/docker-compose/env 三件）已随重组移除；[cicd-pipeline.md](../../Docs/Architecture/cicd-pipeline.md) Job 5 改写为全栈单容器部署流程 + 时序图更新；[deployment-relationship.md](../../Docs/Architecture/deployment-relationship.md) 与 [system-architecture.md](../../Docs/Architecture/system-architecture.md) 部署来源矩阵更新；[configuration-three-tier.md](../../Docs/Architecture/configuration-three-tier.md) Mermaid 图 env 路径与门禁脚本路径更新；[Force_command.md](../../Docs/Force_command.md) 门禁命令与配置 key 登记路径更新为 Scripts/ + deploy/。
- **验证**：
  - Agent 已执行：`python Scripts/CheckConfigRegistry.py` ✅（catalog 122 key · VITE 使用 12 个，F2 修复后 7 项全绿）；`python Scripts/CheckStructureTree.py` ✅（459=459，0 缺 0 多）；nginx 透传段 vs 后端路由逐段核对（/api /proxy /tiles /monitor + /health /docs /redoc /openapi.json 全部存在）✅。
  - 待用户实机验证：① 本地 `docker compose -f deploy/docker-compose.yml up -d --build` 构建成功且 http://localhost:5173 HMR 正常、http://localhost:8080（--profile prod）页面 API 正常；② push main 后观察 GitHub Actions 五 Job 全绿、HF Space 构建成功且 https://negiao-webgis.hf.space 页面 API 基址为同源相对路径（浏览器 DevTools Network 无 localhost:7860 请求）。
- 维护日志：[2026-08-23-deploy-restructure-code-review](../LLM_record/26-08/2026-08-23/2026-08-23-deploy-restructure-code-review.md)。

### V3.5.28 (2026-08-23) — 全站 UI 设计语言统一：ESRI 式图层交互 + 组件合并 + 浅色玻璃拟态换肤

- **问题**：多会话并行迭代导致各面板 UI 风格割裂——文字字符充当图标（`▾ ▸ ▼ × ••• ▶ ⋮⋮ ok`）违反图标规范且跨平台渲染不一致；LayerControlPanel 深绿容器内白字输入框深浅混杂；行政区划树存在暗色主题残留色值；路线规划双面板 90% 代码重复；大量组件未引用已有的 toc-theme/theme 设计令牌。
- **重构**（纯展示层，业务逻辑零改动）：
  - **图层管理族**：[TOCTreeItem](../../frontend/src/domains/common/layer-tree/components/TOCTreeItem.vue) 参考 ESRI ArcGIS——checkbox 显隐改行右侧 Eye/EyeOff 开关（文件夹半选降透明度）、新增类型/拖拽把手图标、隐藏行整行淡化、右键菜单 20+ 命令全量 lucide 图标化、激活态强调条改伪元素消除布局抖动；[TOCPanel](../../frontend/src/domains/common/layer-tree/components/TOCPanel.vue) Tab 改 `--active-index` 驱动的滑动胶囊，绘制面板重构为磁贴工具格 + 一体式 join-bar 输入条，样式面板改色卡磁贴 + 渐变填充滑杆；LayerPanel/SharedResourceTreeItem 同构对齐。
  - **路线规划合并**：BusPlannerPanel + DrivingPlannerPanel → [RoutePlannerPanel](../../frontend/src/domains/ol/routing/components/RoutePlannerPanel.vue) 单组件 `mode="bus"|"drive"` 双触发（SidePanel 两 Tab 各渲染一实例）；差异收敛为配置（策略选项/按钮文案/debug 字段子集/结果区形态）；驾车配色接入全局 `--info/--info-rgb` 功能色令牌；对外回调 prop 名保持不变，仅消费方 SidePanel 调整取点函数名为 `start-point-pick`。
  - **天气看板**：主面板渐变徽章头部 + 一体式查询条（刷新忙碌旋转动画）；LiveCards/ForecastTable 硬编码绿色全量令牌化、元信息去边框盒、预报表去网格线改行分隔 hover 高亮。
  - **罗盘面板**：自绘拨动开关、模式分段控件、滑杆渐变填充 + m/km 智能格式化、颜色卡与状态 chip 圆点。
  - **地图浮层**：[LayerControlPanel](../../frontend/src/domains/ol/layer/components/LayerControlPanel.vue) 深绿容器→浅色玻璃拟态并恢复紧凑两行布局，全部文字字符图标化，图层显隐改眼睛开关，Cesium overlay 改 mini switch；[MapControlsBar](../../frontend/src/domains/ol/components/MapControlsBar.vue) 同步浅色换肤，内联 SVG→Copy/ChevronRight/House，主页按钮升级渐变实底圆钮（涟漪保留）；LocationSearch 图标 Search→Crosshair 并去除硬编码色。
  - **设计令牌**：`--brand-gradient` 绿主题调亮为同色系 `#5ec773→#35a44f`（蓝主题 `#64b5f6→#1e88e5`），全仓 12 处引用一次性受益。
  - **路线漫游新模块**：新增 [RouteFly](../../frontend/src/domains/cesium/modules/route-fly/firstPersonFlyController.ts)——手绘贴地线路（预览直连防掉帧、定稿 clampToGround 真贴地）加入统一图层管理，相机沿线路第一/第三人称漫游（表面三级采样 + CZML 累积距离时间轴 + lookAt 跟随），经 lil-gui 声明式控件接入 CesiumToolPanel 卡片体系，与人物漫游时钟互斥；支持路线 JSON/KML/KMZ 三格式导入导出；方案文档获批后实施。
- **暂存区附带审查**（非本会话产物）：① 后端 Docker 瘦身三件套（移除 libgdal-dev/libgeos-dev/libgl1、supabase 依赖、.dockerignore 加 data/），已验证 backend 无任何 `import supabase`；② 体积云/shader 全链路——bundle-shaders.mjs 再生脚本逻辑健全，vite 求值期自动再生 + CI 门禁接线正确，**实跑 `shaders:check` 通过（5 个 shader 三副本零漂移）**，AtmospherePostProcess 曝光分支修复与 frag 地形感知分类均与文档一致。⚠️ 镜像构建与 GLSL 渲染观感待实机验证。
- **验证**：`npm run lint` 全绿；`CheckStructureTree.py` ✅ 457=457；vue-tsc 抽查无新增报错。实机待回归：图层树显隐/菜单、公交驾车全流程、天气/罗盘/底图控制条交互、后端瘦身镜像 build+启动。
- 维护日志：[2026-08-23-ui-unify-code-review](../LLM_record/26-08/2026-08-23/2026-08-23-ui-unify-code-review.md)。

### V3.5.27 追加批次 (2026-08-22) — 体积云与 shader 三项修复（原编号 V3.5.30 / 29 / 28，按用户裁决并入本条）

> 编号说明：以下三项因历史提交信息不规范，统一并入 V3.5.27 追加批次；各项维护日志链接保留可溯。

#### ① 体积云空中透视地形感知分类（原 V3.5.30）— 地平线黄雾带按真实地形轮廓收敛

- **问题**：V3.5.28 生效后的遗留观感缺陷——`aerialPerspectiveEffect.frag` 的地面/天空分类以「视线是否前向擦入海平面椭球（hitBottom）」为核心判据，隐含"地平线=理想平滑椭圆边"。开启地形后真实地平线高低起伏：①山脊之间的天空缝隙、切角以下的掠射视线照样会在远处擦入椭球，被强算「相机→椭球切点/远平面重建点」的全路径散射（掠射段 inscatter 过饱和呈暖黄），形成贴着理想椭圆边的**黄雾带**——盖住山脚，半透明云叠上显黄；②深度清空像素的散射终点经远平面重建后被 `ClampRadius` 顶到大气层顶，积分值无界放大。
- **修复**（仅 [aerialPerspectiveEffect.frag](../../frontend/src/domains/cesium/modules/cloud/lib/AtmosphereFromThreeGeospatial/Shaders/aerialPerspectiveEffect.frag) 分类块，BSM 云影/丁达尔链路零改动）：
  - 深度清空判定 `DEPTH_SKY_EPS` 1e-4 → **1e-7**（与体积云 stage 的 `DEPTH_SKY` 对齐；`czm_readDepth` 已做对数深度反转，任何有限距离几何都可靠 < 1-ε，远距地形不再落入"近似天空"灰区）；
  - 分类改为**深度优先三问**：① 深度非清空 ⇒ 真实几何一律地面管线（终点=深度重建点；旧 `SHELL_SKY_DEPTH_SLOP` 宽带透传删除）；② 深度清空且射线不碰椭球 ⇒ 山脊间纯天空，透传；③ 深度清空但射线命中椭球 ⇒ 掠射大气段，散射终点钳到 bottom 球**近交点**（有界临边辉光，等价原生行星渲染的地平线表现；该锚点不参与 BSM 地面云影防粘屏）。
- **验证**：bundle/public 镜像/dist 三处同步确认（vite 求值期自动再生）；`vite build` 通过；双门禁通过。实机待回归：开地形看山缝天空无黄带、山脚无雾墙、云不泛黄；关地形场景与贴地平线升降无回归。
- 维护日志：[2026-08-22-cloud-aerial-terrain-aware-classification](../LLM_record/26-08/2026-08-22/2026-08-22-cloud-aerial-terrain-aware-classification.md)。

#### ② shader bundle 漂移防护自动化（原 V3.5.29）— vite 求值期自动再生 + CI 门禁

- **问题**：V3.5.28 遗留风险——bundle 再生仍靠手动执行 `node frontend/scripts/bundle-shaders.mjs`，改 `Shaders/` 源文件后忘跑脚本会复现同类漂移（且 public fetch 回退镜像也需手动同步，同属机制缺口）。
- **修复**（三道防线，全部围绕「让忘跑不可能」）：
  - **自动再生**：[bundle-shaders.mjs](../../frontend/scripts/bundle-shaders.mjs) 重构为可导出模块 `bundleShaders()`，挂载 [vite.config.js](../../frontend/vite.config.ts) 配置求值期（照 `generateShareDataManifest` 先例）——`dev` / `build` / `build:*` 启动即自动同步，产物确定性无 git 噪声；
  - **脚本增强**：新增 `--check` 校验模式（只读比对 bundle + 镜像与真源，漂移列明细并 exit 1）；写模式下顺带同步 `public/cloud-atmosphere/shaders/` 镜像并清理真源已删除的陈旧副本；比对前统一 CRLF→LF，免受 checkout 行尾转换干扰；
  - **门禁拦截**：`package.json` 新增 `shaders` / `shaders:check` 脚本；[deploy.yml](../../.github/workflows/deploy.yml) 在 Install 依赖之后、Build 之前插入 `npm run shaders:check` 步骤，把已提交的漂移拦截在部署前。
- **验证**：`--check` 通过；人为污染 bundle 与镜像后 `--check` 正确 exit 1 并列出两处漂移；重跑再生精确还原；`vite build` 通过且构建期自动再生幂等（git 无额外 diff）；dist 内 aerial frag 已含 Fix A/B/C 修复态。
- 维护日志：[2026-08-22-cloud-shader-bundle-auto-guard](../LLM_record/26-08/2026-08-22/2026-08-22-cloud-shader-bundle-auto-guard.md)。

#### ③ 体积云 shader 副本漂移修复（原 V3.5.28）— 补建 bundle 再生脚本 + 重同步

- **问题**：上一版（V3.5.27 时段内同日会话）的空中透视白蒙版修复（`compositeAerialDisplay` 统一 OETF 出口 + 分类带收窄 + 曝光按分支施加）**未生效**——用户实测症状依旧。根因是副本漂移：shader 运行时唯一真源为内联 `bundledShaders.js`（`shaderLoader.js` bundle 优先命中，fetch 仅回退），而其头部声明的再生脚本 `scripts/bundle-shaders.mjs` 在仓库中不存在，导致 `Shaders/aerialPerspectiveEffect.frag` 源文件的修复无法同步进运行时加载的旧 bundle。
- **修复**：
  - 新增 [frontend/scripts/bundle-shaders.mjs](../../frontend/scripts/bundle-shaders.mjs)：递归打包 `lib/AtmosphereFromThreeGeospatial/Shaders/` 全部 glsl/frag（CRLF→LF、JSON 转义安全写入），banner 更新为真实脚本路径与真源标注；
  - 执行重生成 `bundledShaders.js`（5 shader 全量重建，diff 校验 aerial frag 与源逐字节一致）；
  - 同步 `public/cloud-atmosphere/shaders/` 镜像 5 文件。
- **验证**：node 动态 import 校验 key 完整 + 双向 diff 通过；实机渲染表现待用户回归（交界无灰白带 / scale=0 恒等 / 升降无闪烁）。
- 维护日志：[2026-08-22-cloud-shader-bundle-drift-fix](../LLM_record/26-08/2026-08-22/2026-08-22-cloud-shader-bundle-drift-fix.md)（含前置修复日志 [2026-08-22-aerial-perspective-white-veil](../LLM_record/26-08/2026-08-22/2026-08-22-aerial-perspective-white-veil.md)）。

### V3.5.27 (2026-08-20~22) — 面状航线模块迁移：toolPanel 模块卡片直驱 + 全量 i18n

> 2026-08-20~22 的三轮会话增量（浮层整页方案 → 无头控制器重构 → 启动崩溃修复与本地化）按用户范式指示收敛为单一版本 V3.5.27。

#### 一、模块迁入与接入层重构（原 V3.5.30 浮层方案 → 本版收敛）

- **源工程迁入**：独立工程 `planar-wayline`（面状航线规划：测区绘制 / 弓字形航线 / 五向倾斜 / AGL 仿地 / DJI WPMZ-KMZ 导入导出）全量复制至 `frontend/src/domains/cesium/modules/planar-route/`，Cesium 导入适配为 CDN shim 默认 Proxy（15 文件 `import * as Cesium` → `import Cesium from 'cesium'`；`cesium.d.ts` 补默认导出）。
- **接入形态收敛**：初版「全屏浮层 + Element Plus 整页搬运」按用户指示重做为 toolPanel 原生范式——新增 `toolModules/PlanarRouteModule.js`（lil-gui 声明式控件：采集方式/高度模式/航高/速度/云台俯仰角/主航线角度/重叠率/拍照触发/航线名/五向切换 + 4 动作按钮），新增无头运行时 `planarRouteController.ts`（≈900 行：起飞点拾取专用 handler、测区绘制/顶点拖拽/右键删除自管理 DOM、规划编排、KMZ 导入导出、destroy 全量清理，`emitState()` 快照回流驱动卡片）；Element Plus / gsap 依赖整体移除（消息走 `useMessage`、确认弹窗 `window.confirm`、文件选择动态 input、保存命名面板 text 控件），vendor-element-plus chunk（gzip 252KB）消失。
- **共享宿主 Viewer**：复用唯一 Viewer 实例，不建第二个 WebGL 上下文；起飞点拾取用模块自有 `ScreenSpaceEventHandler` 隔离宿主左键逻辑。
- 方案文档：[TODO/2026-08-20-planar-route-migration-proposal.md](../TODO/2026-08-20-planar-route-migration-proposal.md)，维护日志：[2026-08-20 迁移](../LLM_record/26-08/2026-08-20/2026-08-20-migrate-planar-route.md)、[2026-08-22 面板集成](../LLM_record/26-08/2026-08-22/2026-08-22-planar-route-panel-integration.md)，架构说明：[Architecture/cesium-planar-route.md](../Architecture/cesium-planar-route.md)。

#### 二、启动期 Cesium 求值崩溃修复

- `planarConfig.ts` / `utils/comm.ts` 位于启动静态加载链（被 `useCesiumToolModules.js` 静态引用），顶层 `import Cesium from 'cesium'` 使 `Cesium.Cartesian3.fromDegrees(...)` 在 CDN 就绪前求值，cesium-shim 抛 `[cesium-shim] window.Cesium 未就绪` 导致整个 3D 页打不开。修复：类型改 `import type { Cartesian3 }`，兜底经纬度常量改运行时惰性转换（`PLANAR_FALLBACK_POSITION_DEGREES`），`createTextCanvas` 函数体内取 `window.Cesium`。
- `global.d.ts` 补 `window.Cesium: any` 声明。

#### 三、全量本地化（≈150 key）

- 模块卡片/控件/选项/提示/动作、规划计算错误文案（33 条）、KMZ 导入导出文案（26 条）、实体名、测区边长单位、拾取提示、自相交警告条、导入 warnings 全部接 `cesium.module.planarRoute.*` 双语言包；`wpml/actionCodec.ts` 中文为 KMZ 文件格式载荷（司空生态约定）不做 i18n。

#### 四、构建与分包

- 新增依赖仅 `@turf/turf` 与 `@cesium-extends/subscriber`；`vendor-planar-route` 独立懒加载 chunk（turf/@cesium-extends，gzip ≈14.5KB）+ `planarRouteController` 动态 import chunk（88KB/gzip 24.7KB），均不入入口预加载清单。
- 验证：tsc 0 报错、eslint 模块目录 0 error 0 warning、vite build 通过、CheckStructureTree 458/458、CheckConfigRegistry 通过。

#### 五、统一图层管理接入（KMZ 导入可管理）

- 新增数据类型 `wayline`：元数据店透明度白名单放行（复用矢量 per-entity alpha 缩放）、数据页签卡片图标/标签 i18n。
- 控制器 `onWorkingSetChange` 生命周期钩子：首次生成有效航线（含 KMZ 导入回填）时以固定 id `planar_route_working` 将托管数据源注册进 loadedDataSources → 自动建档，支持 显隐/透明度/重命名/定位(flyTo)/移除；清除全部或控制器销毁时注销。
- 外部删除联动：adapter.remove 的 wayline 分支先调 `detachForExternalRemoval()` 复位控制器内部状态再走通用移除销毁句柄，避免悬空引用；下次交互重建全新数据源。
- 起飞点实体（startPoint / air_start_point）收敛写入托管 DataSource（原先散落 viewer.entities 不受显隐控制）。

#### 六、体积云空中透视（aerialStageEnabled）天际线白蒙版修复

- **根因三层叠加**：Stage1 直通地面被误乘曝光（sRGB 被抬亮）；aerial 分类宽带 0.014 把大片远地表误判为天空走二次 OETF（灰白蒙版带）；aerial 分支线性 inscatter 直加 sRGB 且无 tonemap 出口（近地平线饱和发白 + 交界缝）。
- **修复**：曝光按分支施加（直通=1.0）；新增 `compositeAerialDisplay` 统一「pow2.2 线性化→合成→mix(scale)→ACES+gamma」出口（scale=0 严格恒等）；分类参数与上游对齐收窄（0.0016 / -0.01），旧宽带防闪理由已因出口统一而消失。
- 详见[维护日志](../LLM_record/26-08/2026-08-22/2026-08-22-aerial-perspective-white-veil.md)。

### V3.5.26 (2026-08-22) — 综合版本：Cesium 本地化自托管 + 贴地策略统一重构 + 首屏 Loading 过渡 + 暂存区审查收敛

> 2026-08-22 的三轮暂存增量（原 V3.5.26 / V3.5.27 / V3.5.28）按用户指令合并收敛为单一版本 V3.5.26。下列小节以原版本号标注，供追溯。

#### 一、首屏 Loading 遮罩过早消失白屏修复（原 V3.5.26）

- **全链路排查**：确认遮罩生命周期为 router.beforeEach（Loading Relay）→ MapContainer.onMounted → `waitForCriticalTileReady()` → `map-core-ready` → HomeView `settleMapCoreLoading()` → `hideLoading()`；白屏根因是就绪门槛只等 1 张底图瓦片（tileloadend + rendercomplete + 双 rAF），第一张瓦片到位即隐藏遮罩，其余视口瓦片仍在加载。
- **hideDelayMs 过渡机制**：`useAppStore.showLoading` options 新增 `hideDelayMs` 隐藏延迟——`hideLoading()` 被调用后推迟该时长才真正隐藏（幂等定时器），15s 自动兜底超时走 `forceHideLoading` 不受拖延；`minDurationMs` 最短持续时间作为同轮实验的姊妹机制一并落地并与 hideDelayMs **可链式叠加**。未传参数的调用点行为完全不变。
- 首屏链路（/home 直达与 register→home 重定向）生产参数 **1000ms** 过渡缓冲。
- 详见[维护日志](../LLM_record/26-08/2026-08-22/2026-08-22-loading-overlay-premature-hide.md)。

#### 二、Cesium 本地化自托管 + Bruneton 天空单位修复 + 审查收敛（原 V3.5.27）

- **Cesium 主库本地化**：新增 devDependency `cesium@1.132`，`Build/Cesium/`（21MB）拷贝至 `frontend/public/cesium/` 随站点部署；`publicRuntime.ts` 以 `CESIUM_ASSET_BASE_URLS`（默认 `{BASE_URL}/cesium/`，env 可覆写）替代原 jsDelivr→BootCDN→unpkg 公共 CDN 候选链，BootCDN 因 2023 投毒前科彻底移除；`cesium-shim.js` 加载回退机制保留，Workers/Assets/Widgets 子资源继续跟随 `window.CESIUM_BASE_URL` 同源解析。
- **云大气资源死代码清理**：`assetPaths.js` 删除永不执行的 jsDelivr 分支、包名常量与废弃 API `getDefaultAssetPaths`（运行时实际路径由 `assetConfig.resolveWebgisCloudAssetPaths` 提供 `public/cloud-atmosphere/` 本地资源）。
- **Bug 修复：BSM 开启档天空变黑**——`AtmospherePostProcess.marchShadowLengthAtm` 以 km 累计却错误 `/METER_TO_LENGTH_UNIT` 放大 1000 倍，Bruneton 光柱分支中 `r_p` 被 ClampRadius 钉在大气层顶，散射≈0 → 均衡/极致档整片天空变黑；流畅档因 BSM 默认关闭幸免。修复为直接返回 km 值。
- **流畅档云影观感对齐**：手动开启 BSM 时阴影过黑过硬，预设参数对齐均衡档：`bsmGroundScale 0.18→0.12`、`shadowPcfTaps 1→4`、`shadowResolveEnabled false→true`。
- **Cesium 默认地形统一**：移除 `useCesiumLayers.js` 中 `import.meta.env.DEV ? 'ellipsoid' : 'tianditu'` 分支，本地开发与部署环境统一默认天地图世界地形（token 缺失仍自动降级平面并提示）。
- **Cesium 主脚本空闲预热**：新增 `cesiumWarmup.js`，首屏 map-core-ready 后延迟 10s 再等浏览器 idle 后台预载 ~6MB 主脚本，切换 3D 秒开；`saveData`/2G 自动跳过。
- **配置登记同步**：`.env.example` 的 `VITE_CESIUM_CDN_*` 两 key 更名为 `VITE_CESIUM_ASSET_*` 并更新缺省值。
- **静态资源基址统一相对化（多处部署兼容）**：`ASSET_BASE_URL` 源头重定义为保留 `BASE_URL` 原始形态（'./' 保持相对），修复 `./` 构建下 ShareData / cloud-atmosphere / adcode 树 / 静态图标等 10 处消费方产出绝对路径、子路径部署 404 的问题；已核验全部消费模式兼容尾斜杠形态。
- 详见[维护日志](../LLM_record/26-08/2026-08-22/2026-08-22-cesium-selfhost-and-review.md)。

#### 三、贴地策略统一重构：全面收敛官方 clampToGround（原 V3.5.28）

- **矢量数据全链路官方化**：geojson/kml/kmz/shp 统一在 `DataSource.load` 期显式 `clampToGround: true`（实证本地 Cesium 1.132 中 KmlDataSource 与 GeoJsonDataSource 该项默认均为 false，KML 湖泊面因此被埋入地下 70m）；面/线走 GroundPrimitive、点自动 heightReference，地形切换由 Cesium 自动跟随。删除加载后自定义补贴地 pass 与 terrainProviderChanged 矢量重贴监听。
- **危险兜底移除**：GLTF 数据导入采样失败不再「关闭全局地形」。
- **glTF/模型 Entity 化**：数据导入与模型管理器两条模型路径统一改用 Entity ModelGraphics + `heightReference`（语义高度 > 0 → RELATIVE_TO_GROUND 保留离地意图，否则 CLAMP_TO_GROUND 贴合地表），姿态统一 ENU 四元数；重定位/移除/清空/flyTo/透明度五条链路同步适配 Entity 句柄；非均匀缩放 {x,y,z} 退化等比并告警。方案文档中「维持采样抬升 + Entity 化立项 TODO」的中期裁决被第四轮迭代取代，以本条为准。
- **采样网关收敛**：新建 `terrain/terrainSampling.js` 合并三套并存实现（availability 首选 mostDetailed，层级阶梯仅作未知 provider 兜底），移除 `_bottomLevel` 私有字段依赖；`terrainClampService.js` 收敛为 CZML 实体贴地唯一入口（原 loaders/clampToGround.js 删除）。
- 方案文档：[Architecture/decisions/2026-08-22-clamp-to-ground-strategy.md](../Architecture/decisions/2026-08-22-clamp-to-ground-strategy.md)，详见[维护日志](../LLM_record/26-08/2026-08-22/2026-08-22-clamp-to-ground-strategy.md)。

#### 四、暂存区终审修复（本次合并会话）

- **清空全部数据的 glTF 残留**：`clearAllDataSources` 仍按 primitive 移除 Entity 模型（静默 no-op），与已修的 `removeDataSource` 不一致——补齐 entities/primitives 分型移除。
- **透明度滑杆对 Entity 模型失效**：`setRecordOpacity` 的 gltf 分支对 Entity 直接赋 `.color` 是无效属性——分型写入 `entity.model.color`（ModelGraphics）/ 原路径（历史 primitive）。
- **Loading 双延迟机制叠加缺陷**：最短持续时间到期回调直接 `forceHideLoading` 会绕过 hideDelayMs——改为链式重入 `hideLoading()`。
- **采样网关空命名空间防御**：`sampleTerrainBatch` 显式层级兜底前补 `!Cesium` 守卫。

### V3.5.25 (2026-08-20~21) — 综合版本：双引擎底图统一契约 + 实时在线零轮询重构 + 历史影像后端 + 审查修复

> 2026-08-20~21 的三轮暂存增量（原 V3.5.25 / V3.5.26 / V3.5.27）按用户指令合并收敛为单一版本 V3.5.25。下列小节以原版本号标注，供追溯。
> 综合审查与收敛过程见 [V3.5.25 暂存区整合与代码审查](../LLM_record/26-08/2026-08-21/2026-08-21-v3.5.25-consolidated-code-review.md)。

#### 一、双引擎底图统一契约（原 V3.5.27 收敛 + 原 V3.5.25 主题一）：1-based `l` · 固定 custom · 共享运行时 store

- **公开 `l` 统一为 1-based 数字**：OL、Cesium、分享链接、快捷位置与 Agent 上下文使用同一套映射；`l=1` 为本地瓦片，`l=2` 固定为 custom/Wayback，拒绝 `l=custom` 等字符值；管理员 `default_basemap_index` 等内部数组访问保持 0-based 不变。
- **统一底图身份**：ESRI Wayback 快照不再动态注册 ID，统一使用固定 `custom` 身份表示，具体快照由其 XYZ URL 区分；旧 `layerId` 与 `l=1&customUrl=...` 链接仍可读取，后续 URL 写回与分享链接自动清理历史字段。
- **实际 URL 独立于路由（SSOT）**：新增 `useSharedCustomBasemapUrl.ts` 作为 OL/Cesium 共用的运行时唯一状态源；用户输入与系统选择的 Wayback URL 都写入同一共享 `ref`，不进入路由 query，也不经过组件 prop/event 双向绑定中转。
- **跨会话恢复**：最近一次有效 custom URL 通过 `localStorage`（`webgis_custom_basemap_url`，兼容旧 Cesium key）持久化；无 URL 的 custom 选择不会被反序列化为可恢复图层。
- **热更新闭环**：共享 URL 变化时，当前处于 custom 的 OL 会重建 source，Cesium 会强制重建 imagery provider；重复提交同一 Cesium URL 仍可主动强制刷新。
- **卷帘对比**：移除 custom 拒绝硬编码；左右比较项可分别携带独立 custom URL 并持久化恢复，支持对比两张动态影像。
- **历史影像 UI**：Sentinel/Wayback 按年份折叠，Wayback 条目只显示 `YYYY-MM-DD`，不再将每个快照加入底图注册表。
- 详见[维护日志](../LLM_record/26-08/2026-08-20/2026-08-20-shared-custom-basemap.md)与[架构说明](../Architecture/decisions/2026-08-20-unified-basemap-selection.md)。

#### 二、实时在线统计零轮询重构（原 V3.5.25 主题二；后端全权统计 + 事件驱动广播）

- **在线判定完全由后端承担**：`OnlineUserTracker` 以 SSE 连接引用计数为主信号（`mark_connection` / `drop_connection`，同身份多标签页只计一人）；SSE 不可达期间以"普通鉴权 API 请求搭车刷新的活跃记录"为兜底信号——前端不再发送任何心跳/轮询请求。
- **事件驱动广播**：连接/断开/活跃过期即刻触发推送，经 1s 合并窗口防风暴；保底周期广播放宽至 30s；DB 快照保留单层 10s 缓存。
- **过期扫描协程**：每 5s 扫描兜底活跃记录，过期即刻剔除并广播，消除下线显示的长静默期。
- **半开连接快速感知**：stream 生成器空闲期以 `request.is_disconnected()` 读路径探测断开，不再单纯依赖写失败。
- **游客身份去 IP**：`guest_uid` 种子仅含稳定设备 ID，网络切换（WiFi↔蜂窝）不再把同一访客拆成多个在线身份；缺失设备 ID 时退化为一次性随机身份。
- **前端瘦身**：删除心跳定时器与 visibilitychange 心跳补发，仅保留 SSE 永久指数退避重连、回前台 rAF 积压合并与重连触发；`/statistics/heartbeat` 端点向后兼容保留。
- **SSE 客户端兼容修复**：ticket/heartbeat 兼容 Axios 已解包与原始响应结构，EventSource 使用后端绝对基址；连接 generation 隔离过期 ticket 与旧连接回调。
- 详见[维护日志](../LLM_record/26-08/2026-08-21/2026-08-21-realtime-online-zero-polling.md)。

#### 三、暂存区审查问题修复（原 V3.5.26）：在线信号隔离 · Wayback 可恢复加载 · 北京时间展示

- **在线追踪信号隔离**：普通鉴权活跃仅在身份没有 SSE 连接时刷新兜底记录；`/statistics/heartbeat` 改为显式写入断线心跳，避免健康 SSE 期间的普通 API 请求在连接断开后继续保活 90 秒。
- **在线 tracker 回归测试**：新增健康 SSE + 普通鉴权 + 断开即时下线、显式降级心跳保活及公共活跃入口路由测试。
- **Wayback 目录可恢复加载**：首次请求失败或启动同步尚未完成返回空目录时不再永久标记为已加载，重新进入 ESRI 页签即可重试。
- **Wayback 北京时间展示**：更新时间固定按 `Asia/Shanghai` 格式化，避免凌晨 03:15 同步记录经 UTC 转换后显示为前一天。
- **文档一致性**：首屏关键瓦片超时统一为与代码一致的 15 秒。
- 详见[维护日志](../LLM_record/26-08/2026-08-21/2026-08-21-v3.5.26-review-bugfixes.md)。

#### 四、首屏调度优化与特性增强（原 V3.5.25 主题三）

- **`useStartupTaskScheduler.js`**：`waitForCriticalTileReady` 改版为 tileloadend + rendercomplete + 双帧 rAF 确认，超时 15s（原 3s 不够），确保首屏关键瓦片真正渲染完成才隐藏 loading。
- **`useBasemapSwipe.js`**：移除 `custom` 拒绝硬编码，支持左右 custom URL 分别加载对比。
- **`useMapState.js`**：URL 参数新增 `layerId` + `customUrl` 序列化，保留 `l` 兼容。
- **`useCesiumUrlTracking.js`**：适配统一 `deserializeBasemapSelection` / `serializeBasemapSelection` 契约，`syncCameraViewToUrl` 写入 `customUrl`。
- **`ControlsPanel.vue`**：二次点击收起侧边栏 + 卷帘 custom URL 输入框 + `toggle-tab` 事件。
- **`SidePanel.vue`**：工具箱预加载 10s 延迟。
- **`FloatingAccountPanel.vue`**：轮询启停绑定面板开合（`setOpen` 联动 `startCenterPolling`/`stopCenterPolling`）。
- **`PersistentAnnouncementBar.vue`**：页面可见性变化启停轮询。
- **`CesiumContainer.vue`**：`sharedCustomBasemapUrl` 双向绑定 + `customXyzBasemapUrl` watch 重建 source。
- **`HomeView.vue`**：`sharedCustomBasemapUrl` 单一状态 + `handleControlsToggleTab`/`handleControlsToggleToolboxTab` 二次点击收起 + `buildCesiumQueryPatchFromOl`/`buildOlQueryPatchFromCesium` 同步 `layerId`/`customUrl`。
- **`basemapConfig.ts`**：ESRI 影像图 URL 换为 `wayback-a.maptiles.arcgis.com` 域名（arcgisonline 被墙）。
- **`basemapRegistry.ts`**：新增双引擎底图选择规范化/URL 序列化/年份分组纯函数。
- **`useLayerControlHandlers.js`**：`handleLayerChange` 支持 `source: 'catalog'` + 处理 custom URL 切换。
- **`LayerControlPanel.vue`**：历史影像年份折叠 UI（Sentinel + ESRI Wayback 双页签）+ 懒加载目录。
- **`useSwipeConfigStore.ts`**：扩展 `leftCustomUrl`/`rightCustomUrl` 持久化。

#### 五、历史影像后端（ESRI Wayback 同步/调度/API）（原 V3.5.25 主题四）

- **`services/historical_imagery.py`**：元数据表创建、ESRI 目录拉取与原子替换、调度器（03:15 北京时每日 + 启动即时同步）；SQLite 连接均显式关闭，公开同步状态仅返回脱敏错误文案。
- **`api/historical_imagery.py`**：`/api/historical-imagery/esri-wayback/layers` 使用同步路由读取缓存，由 FastAPI 在线程池执行，避免同步 SQLite 阻塞事件循环。
- **`api/statistics.py`**：`_get_realtime_global_stats_sync` 加 10s 缓存。
- **`scripts/fetch_wayback_layers.py`**：ESRI 目录拉取 CLI 工具（`--json`/`--code`/`--urls`）。
- **`scripts/fetch_wayback_layers.js`**：Node.js 版 CLI 工具。
- **`tests/test_historical_imagery.py`**：`_normalize_entries` 单元测试。
- **`app.py`**：启动时初始化历史影像存储 + 调度器 + 路由注册。

### V3.5.24 (2026-08-19~20) — 综合版本：出站浏览器特征头泛化 · 图层 zIndex 分带治理 · 数据导入统一贴地 · 密钥池化增强 · 瓦片代理泛化

> 2026-08-19~20 的八个增量（原 V3.5.24–V3.5.31，多次不规范 commit 的暂存结果）按用户指示合并为单一版本 V3.5.24。下列小节以原版本号标注，供追溯。

#### 一、运行时密钥池失败自动轮换（备用 key 闭环，原 V3.5.31）

- **背景**：V3.5.30 奥维 tdtkey 池化交付时，失败自动轮换列为后续增强（原方案决策 2）——备用 key
  只能面板手动维护/切换，与「设置备用 key 就是为了主 key 挂了自动顶上」的意图不符。
- **方案**：把天地图专用的容灾轮换泛化为通用密钥池轮换：
  - `basemapConfig.ts` 新增 SSOT 判定函数 `resolveRuntimeTokenPoolKey`——依据图层 `needsContext`
    声明解析所属密钥池（`tianditu_tk` / `ovital_tdtkey`），杜绝字符串猜测（`opentopomap` 等
    含 `omap` 子串的图源不会误判为奥维）；
  - `useRuntimeMapTokenPool.js`：`retryTiandituLayersWithNextToken` → 泛化
    `retryRuntimeTokenLayersWithNextToken`。先解析失败图层/预设涉及的全部密钥池（直接图层命中
    优先，预设展开栈内去重；`useBasemapSelectionWatcher` 传的是预设 ID），逐池 `markRuntimeMapTokenFailed`
    轮换备用 key，任一切换成功即重置受影响图层 source → 重建当前底图 → 恢复超时监控并 toast 提示；
    池内仅 1 个 key 时返回未切换，不产生死循环；
  - 覆盖两条失败路径：`monitorLayerTimeout` 连续 3 错/服务无响应，以及手动切换底图验证失败；
  - Cesium boot 失败重试：`maxRetryCount` 纳入 `ovitalTdtkeys` 长度；底图栈含奥维图层且底图加载失败时
    依次轮换天地图 → 奥维 → Cesium Ion token；
  - MapContainer 两处引用同步改名。
- 详见[日志](../LLM_record/26-08/2026-08-20/2026-08-20-ovital-tdtkey-failover.md)。

#### 二、奥维 tdtkey L2 密钥池化（原 V3.5.30）

- **根因**：奥维注记（`Omap_label`）与奥维等高线（`terrain_omap_contour`）的 `tdtkey` 硬编码在
  `basemapConfig.ts`（同一 key 4 处字面量）；奥维服务防范性强、key 频繁失效变更，每次变更需改代码
  重新部署，期间被 30+ 预设栈引用的奥维注记全部失效。
- **方案**：新增 `ovital_tdtkey` L2 密钥池，完整复用天地图 `tianditu_tk` 既有链路
  （api_keys 表 + 备用池 → `/api/runtime-config/map-tokens` → 前端运行时 token 池）：
  - 后端：`ALLOWED_API_KEYS` / `FRONTEND_RUNTIME_KEYS` 增加 `ovital_tdtkey`，map-tokens 下发
    主 key + 备用池 + is_set；
  - 前端运行时池：`runtimeMapTokens.js` 增加 `ovitalTdtkey` 归一化 / 轮换 / 清缓存；
  - 底图配置：新增 `buildOvitalUrl` 帮助函数，两图源 url 模板改 `{ovitalTdtkey}` 占位符（Cesium
    消费），createSource 运行时注入（OL 消费），**删除全部硬编码 key**；
  - 注入链：`createLayerConfigs(tiandituTk, ovitalTdtkey, customUrl)` 签名扩展，
    MapContainer / useRuntimeMapTokenPool / MapDownloader / CesiumContainer / useCesiumLayers /
    basemapProviderFactory 同步携带；
  - 管理员面板：天地图密钥卡片之后新增「奥维 TDT Key」卡片（含备用池、状态、删除），保存后自动
    清缓存、全站生效；
  - i18n zh-CN/en-US 文案 + `.env.example` [L2] 段登记说明。
- 详见[日志](../LLM_record/26-08/2026-08-20/2026-08-20-ovital-tdtkey-l2.md)。

#### 三、导入数据统一贴地（借鉴 drawPolygon 贴地方案，原 V3.5.29）

- **根因**：KML/KMZ/CZML 加载器未对点/线/面实体施加任何贴地属性；Cesium 域代码无一处
  `heightReference`——开启地形后数据高度 0 落在椭球面，被地形埋没不可见。GeoJSON/SHP
  虽有 `clampToGround: true`，但未补 `disableDepthTestDistance`，地形/3D Tiles 起伏下
  点与标注仍可能被深度测试遮蔽；地形切换监听只处理 3D Tiles，不管矢量数据源。
- **修复**：新增 `loaders/clampToGround.js` 统一贴地工具（借鉴 `drawPolygon.ts` 属性组合）：
  - 先判断地形是否开启（terrainProvider 非 EllipsoidTerrainProvider）；开启才贴地，
    关闭保持数据原始绝对高度；
  - 点/标注 → `heightReference: CLAMP_TO_GROUND` + `disableDepthTestDistance: Infinity`；
    线 → `polyline.clampToGround: true`；面 → `perPositionHeight: false` +
    `heightReference: CLAMP_TO_GROUND`；billboard/corridor/rectangle/ellipse/model 同类处理；
  - 幂等（已贴地不重复改）、已设置非 NONE 高度引用（自带海拔语义）不覆盖、
    时间动态实体（CZML 采样轨迹）自动跳过；
  - KML/KMZ/CZML/GeoJSON/SHP 五个加载器统一接入；
  - `useCesiumDataImport` 地形切换监听扩展：开启/切换地形后矢量数据源自动补贴地。
- 详见[日志](../LLM_record/26-08/2026-08-20/2026-08-20-unify-data-clamp-to-ground.md)。

#### 四、修复 KMZ/KML 标注不显示 + 数据层标注层级上移（原 V3.5.28）

- **根因**（node + esbuild 打包真实模块实证）：KMZ 数据（HENU 系列等 OSM 导出）的
  Placemark `<name>` 大量为 "NULL"（HENU道路 108/108、HENU建筑 58/116），回退链缺陷：
  - `styleUrl` 等元数据字段被当标签 → 显示 `#LineStyle00` 垃圾 ID；
  - 首个要素标签为空时污染 `__empty__` 样式缓存 → 后续要素全部无标注；
  - URL 编码图层名未解码即校验 → 回退链最后一环失效。
- **修复**（`useManagedLayerStyle.js`）：标签回退排除元数据字段（新增
  `IGNORED_LABEL_KEYS`）、空标签不写缓存、图层名先 `decodeURIComponent` 再校验。
- **标注层级**（`zIndexBands.js`）：`Z_BAND.LABEL 800 → 100`（标注瓦片带 100~149，
  底图之上、数据之下；底图带收敛 0~99，卷帘对比带 150~199 不变）——数据层标注文字
  不再被标注瓦片遮挡。
- 详见[日志](../LLM_record/26-08/2026-08-19/2026-08-19-fix-kmz-label-render-and-zindex.md)。

#### 五、修复 TOC 标注开关失效（图层名误判闸门移除，原 V3.5.27）

- **根因**：`TOCTreeItem.vue` 用 `isValidLabel(图层名, 100)` 作为标注菜单显示闸门——
  URL 编码名（%XX>60%）、"无/未知"开头名被误判无效 → 标注菜单项消失；而标注内容实际
  来自要素属性字段，与图层名无关（渲染侧已有校验）。
- **修复**：`canToggleLabel` 改为仅 `!!actions.label`（只看图层能力），移除误加的
  图层名校验与不再使用的 import。
- **连带**：`useLayerOperations.ts` 标注方法名 `toggleLayerLabelVisibility` →
  `setUserLayerLabelVisibility`（对齐 MapContainer 暴露面，消除潜在静默失效）。
- 详见[日志](../LLM_record/26-08/2026-08-19/2026-08-19-fix-toc-label-toggle.md)。

#### 六、TOC 拖拽顺序覆写图层 zIndex（统一数据带 + 跨类型排序生效，原 V3.5.26）

- **统一数据带**（`zIndexBands.js`）：删除 RASTER/VECTOR/DRAW/ROUTE 类型带与
  `Z_BAND_SIZE`，新增 `Z_BAND.DATA = 200`（容量 600，200~799）；保留
  BASEMAP / DISTRICT / LABEL / SYSTEM。
- **TOC 全序覆写**（`useManagedLayerRegistry.js`）：删除 `resolveUserLayerZBand` 与
  `isRasterUploadLayer` 依赖；`refreshUserLayerZIndex` 改为
  `zIndex = DATA + (N - 1 - index)`——TOC 顶部图层（index 0）zIndex 最高、最先显示，
  跨类型拖拽（TIF/矢量/KML）完全生效。
- **创建值与固定层接入**：`useLayerDataImport.js` / `useCreateManagedVectorLayer.js`
  创建 zIndex 接入 `Z_BAND.DATA`；`MapContainer.vue` Z_INDEX 常量从 DATA 带派生
  （搜索点 +150 / 绘制临时 +200 / 路线 +300 / 起终点 +310，数值不变）。
- **根治遗留风险**：跨带溢出（同类型 >100 层）与未知 sourceType 兜底——随类型带
  删除一并消除。
- 详见[日志](../LLM_record/26-08/2026-08-19/2026-08-19-fix-toc-reorder-override-zindex.md)。

#### 七、图层 zIndex 分带治理（标注 > 数据 > 底图 系统级不变量，原 V3.5.25）

- **SSOT 常量**（新增 `frontend/src/domains/ol/layer/zIndexBands.js`）：`Z_BAND` 八显示带
  （底图 0~199 / 栅格 200 / 矢量 300 / 绘制 400 / 路线 500 / 区划 600 / 标注 800 / 系统 900+）、
  `Z_BAND_SIZE=100`、`Z_BASEMAP_SWIPE_OFFSET=150`（卷帘对比层预留带）。
- **统一分散赋值**：底图刷新/组合切换（`useMapState.js`，两条路径同一公式，label 感知）、
  初始化 bootstrap（与刷新同构）、卷帘（`useBasemapSwipe.js`）、工厂默认值
  （`basemapLayerFactory.js`）→ 一律由带常量派生。
- **数据图层按类型分带**：`useManagedLayerRegistry.js` 新增 `resolveUserLayerZBand`
  （区划→DISTRICT、路线→ROUTE、绘制→DRAW、TIF 上传→RASTER、其余→VECTOR）；
  TIF（`useLayerDataImport.js`）与托管矢量（`useCreateManagedVectorLayer.js`）删除本地裸常量。
- **系统层接入**：`MapContainer.vue` Z_INDEX 常量、`DistrictManager.ts` 区划层、经纬网/中心点。
- **修复**：切换底图组合遮挡数据、打开图层管理后数据置顶的不一致；标注瓦片图层恒顶于数据层、
  数据层恒顶于底图瓦片。
- 详见[日志](../LLM_record/26-08/2026-08-19/2026-08-19-fix-layer-zindex-bands.md)。

#### 八、瓦片代理三接口出站请求头泛化（浏览器特征对齐 + 天地图企业域名防盗链，原 V3.5.24）

- **泛化核心**（`backend/utils/http_headers.py`）：新增 `SEC_CH_UA`（与
  `BROWSER_USER_AGENT` 的 Chrome/126 版本号严格一致，反爬交叉校验 UA 与 sec-ch-ua）、
  `DEFAULT_BROWSER_HEADERS` 完整浏览器特征集（`Accept: */*`、`Accept-Encoding` 含
  br/zstd、`sec-ch-ua*`、`Sec-Fetch-*` 共 10 项）、`build_browser_headers()` 与
  `build_browser_headers_no_br()` 两版本；`REFERER_BY_DOMAIN` 新增天地图企业域名
  `map-world.com.cn`（`omap.map-world.com.cn` 等子域全覆盖）。
- **通用代理**（`backend/api/proxy.py`）：默认头换浏览器特征集（`PROXY_USER_AGENT`
  保留为 UA 可配置覆盖）；透传集合扩展 Accept-Encoding / Sec-Fetch-* / sec-ch-ua*，
  **UA 仅 `Mozilla/` 前缀（真浏览器）透传**，脚本强制浏览器 UA。
- **纠偏代理**（`backend/gcj_rectify/fetch.py`）：`fetch_tile` 显式合并浏览器特征头
  （no_br 版，本面需 httpx 解压响应体，广告 br/zstd 而无 brotli/zstandard 解码库会
  抛 DecodingError）+ 白名单 Referer。
- 详见[日志](../LLM_record/26-08/2026-08-19/2026-08-19-enhance-proxy-browser-headers.md)。

### V3.5.23 (2026-08-17~19) — 综合版本：Google 水系图层 · 瓦片解析通用化 · KML/KMZ 符号链路修复 · Sentinel-2 无云影像 · 管理后台移动端适配 · 出站浏览器特征头共享化

> 2026-08-17~19 的六个增量（原 V3.5.23–V3.5.28，多次不规范 commit 的暂存结果）按用户指示合并为单一版本 V3.5.23，分日志收敛为一份综合日志。

#### 一、Google 水系图层（纠偏叠加，原 V3.5.23）

- **图层定义**：`basemapConfig.ts` 新增 `imagery_google_water`（名称「Google水系(WGS)」，category=imagery / group=影像）。上游为 Google `lyrs=m`（道路图）瓦片，经 `apistyle=s.t:0|p.v:off,s.t:6|p.v:on` 过滤——关闭陆地（type 0）、仅保留水系特征（type 6），产出透明底的水系叠加瓦片；URL 通过 `gcj2wgsProxyUrl()` 由 `VITE_TILE_PROXY_BASE_URL` 派生（生产 = `https://negiao-webgis.hf.space/proxy/gcj2wgs/...`），完成 GCJ-02 → WGS-84 纠偏。沿用既有 `vector_Google_clean` 的 `%7C` 编码惯例；用户原始 URL 中的 `&&hl=zh-CN` 归一为单 `&`。
- **预设**：`basemapPresets.ts` 末尾追加 `imagery_google_water_preset`「Google影像水系」，stack = `['imagery_google', 'imagery_google_water']`（底部 Google 卫星影像 + 顶部水系叠加），末尾追加保证 URL 参数 `l` 的既有索引不变；默认预设（China Blender2）不动。
- **SSOT 联动**：Cesium 描述符由 `getDescriptorById()` 自动派生，零额外维护；图层管理面板由 `LAYER_SOURCE_DEFINITIONS` 驱动自动出现。
- 详见[日志](../LLM_record/26-08/2026-08-18/2026-08-18-add-google-water-layer.md)。

#### 二、瓦片解析通用化 + 出站浏览器特征头共享化（原 V3.5.24 / V3.5.25）

- **Google pb 风格 URL 修复**：`/proxy/gcj2wgs/` 与 `/proxy/wgs2gcj/` 无法代理 Google `maps/vt` 瓦片（如 `https://www.google.com/maps/vt/pb=!1m4!1m3!1i10!2i500!3i800!2m1!1e6`），此前一律返回 400。根因：`parse_tile_url` 的 path 模式用「每路径段只取第一个数字 + 取末 3 段」识别 x/y/z，而 pb 格式把 z/x/y 以 `!1i10!2i500!3i800` 前缀式内嵌在**同一个** path 段中——段内首数字是前缀标记（`!1m4` 的 4），解析必然失败。
- **通用化方案**（不针对任何单一服务）：path 模式重写为「**全路径数字 token 扫描**」——`re.finditer` 取整条路径全部数字（含字符区间 spans），枚举全部有序三元组 (i<j<k)，zxy 序优先、其次 xyz 序做合法性校验（z≤30 且 x,y ≤ 2^z-1），合法候选中取 **x+y 最大**者（真实瓦片坐标量级必大于样式/版本等尾随参数数字，可同时兼容 `/z/x/y` 切片、`x{y}` 内嵌与 pb 前缀式）。重建改为按字符区间倒序替换，`! = { }` 等特殊字符零 urlencode 干扰。
- **注意**：pb 的 `!1i/!2i/!3i` 前缀自带数字 1/2/3 混入 token 流，真实三元组并非相邻 token，故必须枚举全部三元组而非仅连续三连（实现中已踩坑验证）。
- **测试**：`backend/tests/test_url_template.py` 扩至 9 用例：内嵌多数字（pb 风格）、尾随垃圾数字、内嵌 xyz 序、用户报告 URL 端到端、format/query/path 三模式回归、无 xyz 报错。全量后端 34 个测试通过。
- **天地图 418 修复**：`download_xyz/tile_engine.py` 注入浏览器 UA + 天地图 Referer 防盗链头，418 反爬拦截不再重试直接放弃。
- **出站浏览器特征头共享化**：新增 `backend/utils/http_headers.py`（`BROWSER_USER_AGENT` 常量 + `REFERER_BY_DOMAIN` 白名单 + `referer_headers_for()`），`download_xyz` / `gcj_rectify` / `api.proxy` 三瓦片出站面共用；`api/proxy.py` 的 `_build_proxy_request_headers` 改为按上游域名白名单附加 Referer（白名单源不透传客户端 Referer）。
- **download_xyz 内网放行开关**：新增 `DOWNLOAD_ALLOW_PRIVATE_HOSTS` 配置（默认 false），与 `/proxy` 面的 `PROXY_ALLOW_PRIVATE_HOSTS` 解耦，避免共用配置互相影响。
- 详见[日志1](../LLM_record/26-08/2026-08-18/2026-08-18-fix-proxy-google-pb-url.md) · [日志2](../LLM_record/26-08/2026-08-17/2026-08-17-tianditu-418-download-fix.md) · [日志3](../LLM_record/26-08/2026-08-17/2026-08-17-shared-outbound-browser-headers.md) · [日志4](../LLM_record/26-08/2026-08-17/2026-08-17-download-xyz-private-host-allowlist.md)。

#### 三、KML/KMZ 符号解析链路修复（原 V3.5.25）

- **编码探测加固（本轮最大发现）**：`textDecoder.js` 与 `useKmzLoader.js` 的编码判定
  原为「U+FFFD 替换字符最少」，但**任意字节流按 UTF-16 解码永不产生替换字符**——
  GBK 中文 KML/KMZ 被系统性误判为 UTF-16LE 而乱码（符号/样式全灭）。改为：
  BOM 权威判定（UTF-8/UTF-16LE/UTF-16BE）+ 无 BOM 打分制（U+FFFD 重罚 ×10000 +
  C0 控制字符罚分 + 字节级 0x00 支撑校验——真 UTF-16 的 ASCII 标记必然产生 0x00，
  LE 在奇位、BE 在偶位，据此排除单字节编码误读并区分无 BOM 字节序）。
- **KML 加载重构**：`kmlLoader.js` 不再把 blob URL 直接交给 `Cesium.KmlDataSource`
  （其内部固定 UTF-8 读取），改为 ArrayBuffer → 多编码解码 → 文本 Blob 加载；
- **KMZ 统一手动管线**：`extractKmlFromKmz(rewriteResourceBlobUrls=true)`——
  doc.kml 智能选择 + 多编码解码 + 内嵌资源 href **全量**重写为 blob URL
  （原实现仅重写图片且无容错；新 `lookupZipEntry` 三级容错：精确 → 大小写不敏感 →
  URL 解码，兼容 `./`、`../`、反斜杠、`%20` 等变体）；删除损坏的 `loadKMZFallback`
  （其字段名/返回结构全错，触发必崩 TypeError）与「原生优先」双路径；重写产生的
  blob URL 登记 `record.blobUrls`，由移除/清空数据源时统一回收；
- **`normalizePath` 修复**：`/^\.\/?/` → `/^\.\//`，`../x` 前缀不再被剥成 `./x`
  （上跳相对路径解析错位的共享缺陷，2D 管线同受益）；
- **TOC**：`TYPE_LABELS` 补 `kmz: 'KMZ'`，三维数据分组格式标签正常化。
- 详见[日志](../LLM_record/26-08/2026-08-18/2026-08-18-fix-kml-kmz-symbol-parsing.md)。

#### 四、Sentinel-2 无云年度影像图层与预设（原 V3.5.26）

- **新增 10 个 Sentinel-2 无云年度图层**（`imagery_s2_cloudless_2016` ~ `_2025`，EOX tiles.maps.eox.at WMTS 公开服务零 token）：2016 对应官方聚合层 `s2cloudless_3857`（Capabilities 标题即 "Sentinel-2 cloudless layer for 2016"，经实测 2016 无独立年度层，400 验证），2017~2025 对应年度层 `s2cloudless-YYYY_3857`（Capabilities 逐层验证 200）；URL 采用 `{z}/{x}/{y}` 模板直连（GoogleMapsCompatible 矩阵集）。
- **图层生成器收敛**：10 个年度条目结构相同，`basemapConfig.ts` 新增 `buildS2CloudlessDef(year)` 生成器 + `EOX_WMTS_URL(layer)` 模板函数，url 与 createSource 共用同一模板串，杜绝两字段漂移（文件内已有 buildTiandituUrl 等函数先例）。
- **新增 10 个底图预设**（`imagery_s2_cloudless_YYYY_preset`，label「Sentinel无云YYYY」，stack = 年度图层 + `label_tianditu` 注记叠加），追加在 `BASEMAP_PRESETS` 尾部，既有 l 索引编号不受影响。
- 详见[日志](../LLM_record/26-08/2026-08-18/2026-08-18-add-sentinel-cloudless-layers.md)。

#### 五、管理后台移动端适配（原 V3.5.27 / V3.5.28）

- **顶部 Tab 移动端点按无效修复**：`AdminControlPanel.vue` 的 `onTabsNavDragStart` 在 `touchstart` 上无条件 `e.preventDefault()`——移动端浏览器在 touchstart 被阻止后不再派发合成 click，按钮 `@click` 永远不触发（桌面端 mousedown 的 preventDefault 不吞 click，故仅移动端中招）。改为位移阈值（10px）判定 + 捕获阶段 click 处理器吞掉拖拽残留 click；`.tab-btn` 由 `flex: 1 1 0; min-width: 0` 改为 `flex: 1 1 auto; min-width: 180px`（移动端 ≤768px 为 150px），窄屏可横向滑动、文字不再截断。
- **「数据管理」子页移动端 UI 适配**：`.db-toolbar` 的 `flex-wrap` 对「单组自身即超宽」的子分组无效——切表/统计/分页三个分组各自单行排布（如分页组 select+上一页+页码+下一页+导出 ≈ 320px+），375px 手机扣外层 padding 后可用宽度仅约 287px，必然横向溢出被裁切。`@media (max-width: 768px)` 内新增：工具栏改竖排堆叠；切表下拉弹性撑满行宽；搜索框独占一行；页码信息居中成行；导出按钮独占一行靠右；卡片头（标题+刷新表）改纵向堆叠；表格容器 `max-height` 改 60vh（原固定 480px）。`#admin-panel-database` 前缀限定 card-header 规则只作用于本子页；桌面端样式零改动。
- 详见[日志1](../LLM_record/26-08/2026-08-19/2026-08-19-fix-admin-tabs-mobile.md) · [日志2](../LLM_record/26-08/2026-08-19/2026-08-19-fix-admin-database-tab-mobile.md)。

#### 六、顺带

- **HF 日志流 SSE 双重 data 前缀修复**：`backend/api/monitor.py` 的 `stream_logs` 在 SSE 帧行带 `data: ` 前缀时先剥离再尝试 JSON 解析，否则 `json.loads` 必失败、原样透传导致前端拿到 `data: {json}` 字符串无法解析。
- **注册页确认登录按钮**：`RegisterView.vue` 的「确认登录」按钮由 `type="button"` + `@click="handleSubmit"` 改为 `type="submit"`（表单原生提交，消除重复触发风险）。
- **图层管理面板下拉高度**：`LayerControlPanel.vue` 下拉菜单 `max-height` 450px → 480px（适配新增底图预设数量）。
- **底图注记切换**：`basemapPresets.ts` 多个预设的注记图层由 `label_tianditu` 切换为 `Omap_label`（奥维注记，`basemapConfig.ts` 新增 `Omap_label` 图层定义 + `terrain_omap_contour` 奥维等高线图层 + `imagery_tianditu_omap_contour_preset` 天地图影像+等高线预设）。
- 详见[日志](../LLM_record/26-08/2026-08-17/2026-08-17-hf-log-stream-double-data-prefix.md)。

### V3.5.22 (2026-08-17) — 综合版本：首屏语言跟随浏览器 · 注册/法务页返回首页 · Hugging Face OAuth 接入 · L3 状态监控自动化 · 商标图标规范化

> 2026-08-16~17 的十个增量（原 V3.5.22–V3.5.31，多次不规范 commit 的暂存结果）按用户指示合并为单一版本 V3.5.22，分日志收敛为一份综合日志。

#### 一、语言体系：首屏跟随浏览器默认（detectSystemLanguage SSOT 三连）

- **首屏语言**：全新访客初始语言由硬编码 `zh-CN` 改为检测浏览器默认语言（`navigator.language` 以 `zh` 开头 → `zh-CN`，其它/异常 → `en-US`）；`useLocale.js` 新增导出 `detectSystemLanguage()`，`readInitialLanguage` 无存储值走检测（兜底 `zh-CN` → `en-US`）；偏好 store `DEFAULT_PREFERENCES.language` 与 `applyRuntimePreferences` 兜底同步改用检测（消除 `main.js` bootstrap 覆盖初始检测）；用户显式切换与登录偏好回写优先级不变；LandingView 零改动（SSOT 统一供给）。
- **空值/脏值收口**：远端空语言不再归 `zh-CN`；`normalizeLocaleLanguage` 非 `zh-CN`/`en-US`（空/缺失/历史脏数据如 `'fr'`）= 未设置有效偏好 → `detectSystemLanguage()`；偏好表单草稿初始值与 props default 跟随系统；删除冗余 `normalizePreferenceLanguage`，localStorage 脏 key / 远端脏数据 / 表单本地归一三链路行为统一。

#### 二、注册页 / 法务页导航闭环

- **注册页返回首页**：头部右侧操作区（语言切换器左侧）新增 34px 圆形房子图标按钮（lucide `Home` + `landing.backHome` 双语键，core 首屏即命中）；品牌区（logo + 标题）保留可点为隐藏强化入口；设计迭代 V1 独立 pill → V2 仅品牌区可点 → V3 右侧图标按钮（现行）。
- **品牌区显示修复**：`auth.appPurpose` 副标题单行截断 → 最多 2 行完整显示（`-webkit-line-clamp: 2`）；标题 ≤768px 17→16px。
- **法务页出口**：`/terms`、`/privacy` 顶部新增「返回首页 → /」+ 分隔符（flex 布局），与既有「返回登录页面」并排。

#### 三、Hugging Face OAuth 登录接入（L3，用户会话内明确指令豁免「先交方案批准」流程）

- **后端 HF provider**：`oauth.py` 新增 `huggingface` 分支——授权端点 `https://huggingface.co/oauth/authorize`、scope `openid profile email`；token 交换走 `Authorization: Basic base64(client_id:client_secret)` 头（HF 官方契约，Google/GitHub 保持 form 传参不变）；资料经 `https://huggingface.co/api/whoami-v2` 获取，`id` 为改名持久标识（存 `oauth_accounts.provider_user_id`）；`routes.py` ticket 试探列表 +huggingface。
- **配置登记**：catalog 新增 L1 端点（`HUGGINGFACE_OAUTH_REDIRECT_URI/AUTH_URL/TOKEN_URL/PROFILE_URL`）+ L3 `HUGGINGFACE_OAUTH_CLIENT_ID/SECRET`（`.env.example` 留空）；`load.py`/`public.py`/`admin.py` 同步（`features.oauth_huggingface` + 管理员环境密钥状态卡片）。
- **前端三入口**：注册页「使用 Hugging Face 继续」按钮、账号中心 OAuth 绑定/解绑列表、Landing CTA pill；`api/backend/auth.js` 四个 OAuth 函数 provider 白名单放开；i18n 三文件同步。
- **HF emailVerified 例外**：HF 注册强制邮箱验证，以「email 存在」作为已验证判据（`emailVerified` 字段仅反映隐私设置，false/缺失不再拦截自动注册/绑定，方向经用户确认）；Google/GitHub 严格规则不变；email 缺失仍走下游统一拦截。
- **文档**：`oauth-deployment.md` 新增「HF OAuth App 申请」章节（Redirect URI 逐字符一致、scope 必须勾 email）+ Secrets/排错表/安全要点；`configuration.md` / `handover.md` / 三份 structure / `README_EN.md` 特性文案同步。数据库零变更（provider 为 TEXT 无 CHECK 约束）。

#### 四、L3 状态监控自动化（catalog 元数据驱动，零手动维护）

- `catalog.py` L3 key 元数据新增 `status_label`（分组显示名：Google OAuth / GitHub OAuth / Hugging Face OAuth / SMTP / SUPABASE）/ `status_exclude`（Supabase 4 个历史兼容名仅登记不监控）+ `iter_l3_status_groups()`（无 label 且 L3 的 key 独立成组：SUPER_USER / OAUTH_STATE_SECRET / SMTP_REPLY / LOG）；`load.py` 新增 `l3_status_flags()`（组已配置 = 组内全部 key 非空，LOG 无 Settings 字段兜底 `get_str`）。
- `masked_summary`（启动日志 `[L3]`）与 `admin.py` `_get_l3_env_status`（管理员面板 API）改为自动遍历（9 组，含 Hugging Face OAuth）；前端 `AdminControlPanel.vue` 删除 `L3_STATUS_LABELS` 硬编码（本次 HF 漏加根因），直接遍历后端 `{label: bool}`（Python dict 保序）；zh-CN/en-US 死 i18n 键 `admin.envKeys.*` 清理。
- 新增 L3 key 只需在 catalog 登记即自动出现在两处监控。

#### 五、商标图标规范化

- **Google 官方四色 G**：FA 6.4.0 的 `fa-google` 为 2015 年前旧版单色字形 → Google 官方四色 SVG（蓝 `#4285F4` / 红 `#EA4335` / 黄 `#FBBC05` / 绿 `#34A853`，2015 起标准版，Wikimedia Commons Google LLC 官方文件）；注册页 OAuth 按钮（16px）与 Landing CTA pill（14px）两处同步，path 自带色值，CSS 只控尺寸。
- **HF 官方彩色 logo**：Simple Icons 单色笑脸 → 官方品牌资产彩色版——新增 `frontend/public/images/hf-logo.svg`（官方 `huggingface/brand-assets` 数据集，256×256；官方托管域本机访问受限，用户手动下载入库）；三处入口（注册页按钮 16px / 账号中心绑定列表 15px / Landing CTA pill 14px）改 `<img>` 引用（`ASSET_BASE_URL` 解析，与 icon.webp 同策略），CSS 删除 `fill: #ffd21e` 单色染色。

#### 六、顺带

- `frontend/vite.config.js`：dev server `allowedHosts` 白名单加 `demo.negiao.cn / negiao.cn / webgis.negiao.cn / localhost / 127.0.0.1`（内网穿透 ngrok/frp/Cloudflare Tunnel、局域网与移动端调试）。

- 验证：后端 `py_compile` 通过（V3.5.27 7 文件 + V3.5.29 4 文件 + V3.5.28 1 文件）；`tsc --noEmit` 通过（语言四任务）；ESLint 前端改动文件零告警；`l3_status_flags()` 实跑 9 组全 false（空环境）+ 组语义验证（GOOGLE 仅 ID → false，ID+SECRET 齐 → true）；双门禁通过（配置 121 key / 结构树 427 条目 0 漂移）。

详见 [综合变更日志](../LLM_record/26-08/2026-08-16/2026-08-16-v3.5.22-consolidated.md)。

### V3.5.21 (2026-08-16) — 综合版本：管理面板数据表格增强 · Agent 底图能力开放 · CyclOSM 骑行底图 · Landing/注册页 Lucide 迁移

> 2026-08-15 的九个增量（原 V3.5.21–V3.5.29，多次不规范 commit 的暂存结果）按用户指示合并为单一版本 V3.5.21，分日志收敛为一份综合日志。

#### 一、管理面板数据表格增强（`backend/api/admin.py` + `AdminControlPanel.vue`）

- **分页 + 总数**：rows 接口响应 `data` 扩展为 `{ rows, total }`（COUNT 与 SELECT 共用 WHERE）；前端分页器（上一页/页码/下一页）+ page size（30/100/200/全部，「全部」前端 200 行/次循环拉取）。
- **跨页搜索**：`search` 参数全列 `LIKE ? ESCAPE` 过滤（`%`/`_`/`\` 转义，参数化防注入）；前端 300ms 防抖回第 1 页；CSV 导出携带搜索词（导出即当前搜索结果）。
- **跨页排序**：`sort_key`/`sort_dir`，列名命中 `PRAGMA table_info` 真实列集合（白名单防注入，ORDER BY 无法参数化绑定列名），非法回退 `rowid DESC`；切表自动重置。
- **加载竞态**：请求序号 `rowRequestSeq` 丢弃过期响应（快速翻页/防抖期间旧结果不覆盖新结果）。
- **行号列 + 浏览区间信息条**：首列连续序号（按页偏移）；sticky 信息条「第 X-Y 行 / 共 N 行」；行展开编辑保留行号列。
- **搜索命中高亮**：单元格先 HTML 转义再按命中区间包 `<mark>`（防 XSS、大小写不敏感、多段命中）+ 命中整行弱高亮。
- **CSV 全量导出**：循环拉全量 → UTF-8 BOM CSV → Blob 下载；i18n 新增分页/搜索/区间键（zh-CN / en-US）。

#### 二、Agent 底图能力开放（L3 方案均经用户批准）

- **url 通道**：`switch_basemap` 参数 `presetId | url` 二选一；url 复用 `normalizeCustomXyzUrl` 校验（强制 `{z}/{x}/{y}`、协议 http/https；token 类 query 允许，提示词警示私有密钥可见性）；`HomeView.vue` `setBasemap` 分流注入 OL/Cesium 既有 custom 链。
- **自主构造公开源**：系统提示词授权按意图自行构造免密钥 XYZ（附 OSM / Esri（{z}/{y}/{x} 倒序提示）/ CARTO / OpenTopoMap 参考 + 失败换源重试指导）。
- **预设目录全量动态派生**：`agentMapPresets.js` 废除 38 项手写白名单，从 `basemapPresets.ts` 全量派生（76 项、无黑名单），`formatAgentBasemapPresetCatalog()` 按语义分组（天地图/图新/Google/高德/腾讯/Mapbox/Yandex/MapTiler/ESRI/OSM 系/GeoQ/地形/程序槽位/本地瓦片），新增底图零维护同步；token 密钥仍由运行时注入。
- **回显适配**：`useAgentMapContext.js` / `chatIntentFallback.js` 支持 url 摘要显示（HTML 转义）。

#### 三、CyclOSM 骑行底图

- `basemapConfig.ts` 新增 `vector_cyclosm` 图源（`https://{a-c}.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png`，xyz + `prioritizeTileSourceRequest`）；`basemapPresets.ts` 注册 `vector_cyclosm_preset`；Cesium 复用通用 xyz 分支（子域自动展开）；Agent 目录自动收录。

#### 四、Landing/注册页 Lucide 迁移与 OneTap 修复

- `LandingView.vue` / `RegisterView.vue` 全部 FontAwesome 图标迁移 `@lucide/vue`（26 + 30 处，含三态图标、`Loader2` + `spin` keyframes）；品牌图标（Google/GitHub/VueJS/Docker）Lucide 无对应保留 FontAwesome（批准例外）；清除 `✅` emoji 前缀；CTA 新增登录方式 pill（`landing.ctaMethods` 等双语键）；Hero 统计「20+」→「70+」（README/core.js 同步）。
- `initGoogleOneTap` 改 async + `waitForGsi()`（200ms 轮询 / 5s 超时），修复 GSI 脚本慢载时 OneTap 静默失效。

#### 五、`.env` OAuth Client ID 分级调整

- 后端 `GOOGLE_OAUTH_CLIENT_ID` 清空（生产值转 HF Secrets，不入仓）；前端 `VITE_GOOGLE_OAUTH_CLIENT_ID` 更新为新 App ID；两 key 均已在 `.env.example` 与 `catalog.py` 登记。

#### 验证与遗留

- 验证：`vite build` / `tsc --noEmit` / `py_compile admin.py` / 双门禁通过（各原会话 + 整合会话复跑）。
- 遗留：SQL dump 导出待决策（已记 TODO）；url 通道 token 可见性（用户已接受）；受限源失败靠结构化错误 + 换源兜底；Cesium custom 注入返回 void 无法反馈失败；第三方社区源无 SLA。

详见 [综合日志](../LLM_record/26-08/2026-08-16/2026-08-16-v3.5.21-consolidated.md)。

### V3.5.20 (2026-08-15) — 宣传主页（LandingView）补全：中英文切换 · 品牌 logo · 滚动修复；注册页 Landing 同源背景；正式域名 webgis.negiao.cn 接入

#### 宣传主页（`frontend/src/app/LandingView.vue`）

- **中英文切换**：全量文案迁移至 i18n（新增 `landing.*` 双语键，入 `locales/core.js`——根路径首屏页须随首包同步加载）；导航栏增加与注册页同款「中文 / EN」切换器，走 `useUserPreferencesStore.setLanguagePreference` 全局偏好（与账号中心同开关）。
- **品牌 logo**：顶部品牌徽章由 FontAwesome 图标替换为 `public/images/icon.webp`（与 TopBar / favicon 同一资源，经 `ASSET_BASE_URL` 解析）。
- **滚动修复**：根因 `App.vue` 全局 `html, body { overflow: hidden }`（全屏地图布局）裁切了超出视口的内容；`landing-container` 改为 `height: 100dvh + overflow-y: auto` 自持滚动容器，sticky 导航与长页面滚动恢复正常。
- **结构优化**：9 张功能卡与 Hero 统计条收敛为数据驱动 `v-for`（图标 + i18n key），消除近似模板重复。

#### 注册页（`frontend/src/app/RegisterView.vue`）

- 新增 Landing 同源背景装饰层（`register-bg`：经纬网格 + 品牌色/强调色光晕，与 hero-bg 同一视觉语言），桌面/移动端均生效；卡片 `z-index` 提升以保持可读性。

#### 其他

- 代码无文件增删；结构树补录 `LandingView.vue` 登记（上会话创建时遗漏，门禁拦截后补齐）；`tsc --noEmit` 零报错。

#### 正式域名接入（webgis.negiao.cn 全链路落档）

- **UI 入口**：LandingView 页脚新增「个人主页」（`https://www.negiao.cn`）与「正式站点」（`https://webgis.negiao.cn`）链接，配 `landing.homepage` / `landing.officialSite` 双语键（入 core.js）；注册页品牌徽章同步 Logo 化（`images/icon.webp`，深绿渐变托底）。
- **配置默认值**：`backend/config/catalog.py` 的 `FRONTEND_URL_PROD` 更新为 `https://webgis.negiao.cn`（OAuth 前端回跳/派生基址随之后移）；根 `.env` 的 `FRONTEND_PUBLIC_URL` 同步。
- **文档落档**：`README.md` / `Docs/README_EN.md` 在线演示链接、域名拓扑表（新增正式域名行）、托管表前端部署列、作者行（个人主页链接）；`oauth-deployment.md`（Homepage URL + 内建默认值 + 变量示例）、`configuration.md`（部署示例两处）、`deployment-relationship.md`（WebGIS 前端域名表 7→8 行）、`account-system-ai-quota.md`（已注册域名列表 + 域名计数）。

详见 [本次日志](../LLM_record/26-08/2026-08-15/2026-08-15-landing-i18n-scroll-background.md) · [正式域名日志](../LLM_record/26-08/2026-08-15/2026-08-15-official-domain-webgis-negiao-cn.md)。
### V3.5.19 (2026-08-12) — 综合版本：实时在线统计体系（心跳模型）· 时区 UTC+8 修正 · IP 定位加固

> 暂存区多轮未提交改动（旧版本号 V3.5.19~27 + V3.4.63 遗留时区/IP 改动）按用户指示合并为单一版本 V3.5.19，代码注释、日志、README/CHANGELOG 全部收敛。

#### 实时在线统计（核心，最终形态 = 心跳模型）

- **心跳模型**：前端每 5s POST `/api/statistics/heartbeat`（身份 = 登录 username / 游客 device_id 派生 uid，同身份多标签去重），后端 15s 窗口内有心跳 = 在线，停心跳（下线/断网/关页）自动剔除，每 15s 广播人数。删除「请求活跃 ∪ SSE 连接保活」双信号、断开宽限、offline 上报等全部补丁。
- **SSE 推送通道**：一次性短时 ticket 鉴权（`/api/statistics/ticket` → `/api/statistics/stream`），完整 token 不再进 URL；登录与游客均可建立，连接/断开不影响在线判定。
- **游客接入**：未登录访客恒发 `X-Guest-Device-Id`（sessionStorage 每标签独立），guest allow 放行；`statistics.py` 的 `_merge_online_tracker` 使 center/realtime 轮询与 SSE 广播口径一致（含游客），游客侧在线数真实可见。
- **前端**：`useRealtimeStats.js` 模块级单例（HomeView 挂载全局启用），5s 心跳 + `visibilitychange` 前台补发 + SSE 消费；心跳定时器幂等（重连不累积，review 修复项）。
- **鉴权收口**：`_extract_token` 不再接受 query token。

#### 时区修正（V3.4.63 遗留，归并）

- 全站时间由 UTC 改为北京时间（UTC+8）：`auth/db.py`（`_utc_now`/`_iso`/`_parse_iso`/迁移备份命名）、`admin.py`、`api_management.py`、`api_keys_management.py`、`agent_chat/utils.py`、`api/location.py`、`download_xyz/*`、`utils/sqlite_maintenance.py`、`utils/sqlite_recovery.py`；`sessions.last_seen_at` 触活节流 60s→15s 适配实时推送。

#### IP 定位加固（V3.4.63 遗留，归并）

- `_extract_client_ip` 优先信任前端 `X-Client-IP`（前端 ipify 取公网 IP，3s 超时 + 30s 负缓存）；
- 私有 IP 检测（`_is_private_ip`），Docker 网关/内网 IP 直接跳过定位或返回 400；
- 定位服务新增 ipwho.is 优先（免费、HTTPS、不屏蔽数据中心 IP）；配置 `IP_GEO_IPWHO_ENDPOINT` 已登记。

#### 其他

- 端点变更：新增 `/api/statistics/heartbeat`、`ticket`、`stream`；删除 `/api/statistics/disconnect`（前后端需同步发布）。
- 结构树、README、CHANGELOG、综合日志同步。

详见 [综合日志](../LLM_record/26-08/2026-08-12/2026-08-12-v3.5.19-consolidated.md)。

### V3.5.18 (2026-08-12) — 综合版本：Emoji→Lucide 图标迁移 · 管理面板数据表格化重构 · KaTeX 数学公式渲染 · 代码审查修复

> 暂存区多次改动合并为单一版本（含 Code Review 修复）。

#### 前端 — Emoji → Lucide 图标迁移

- 12 个 Vue 组件统一将模板中的 emoji 图标替换为 `@lucide/vue` 组件：`AdminControlPanel.vue`、`ApiManagementPanel.vue`、`ApiKeysManagementPanel.vue`、`TOCPanel.vue`、`Message.vue`、`NavTargetPicker.vue`、`PlayerGuidePanel.vue`、`HomeView.vue`、`AdministrativeDivisionPanel.vue`、`MapSwipeController.vue`。
- 规范写入 `Force_command.md` 第 3 节「实施」：UI 图标统一使用 `@lucide/vue`，禁止使用 emoji。

#### 前端 — AdminControlPanel 数据管理重构

- 数据表展示从行卡片改为**表格**（`.data-table`），支持表头排序（点击切换 asc/desc）+ 关键字搜索过滤。
- 新增**单元格行内编辑**：点击单元格直接进入编辑态，Enter 保存 / Esc 取消。
- 新增行展开 JSON 编辑模式（与单元格编辑互斥）。
- 新增行从 JSON textarea 改为**表单插入**（每列一个 input），支持展开/收起。
- 图标从 emoji 改为 Lucide 组件（LayoutDashboard/Settings/Bot/Database）。

#### 前端 — ApiManagementPanel 统计增强

- 端点统计表和日志表均新增**表头排序**（通用 `createSortedComputed` 工厂函数）。
- 图标从 emoji 改为 Lucide 组件（BarChart3/Link2/ScrollText/Settings/KeyRound）。

#### 前端 — Markdown 数学公式渲染

- `useMarkdownRenderer.js` 集成 **KaTeX**：支持行内 `$...$` 与块级 `$$...$$` 公式渲染。
- 占位符策略：marked 解析前提取公式 → 解析后用 KaTeX 渲染回代（避免 marked 破坏 LaTeX 语法）。
- **安全修复**：移除 `trust: true` 配置；KaTeX 输出标签加入 DOMPurify 白名单（math/semantics/mrow 等）。
- **并发修复**：将模块级 `mathStore`/`mathCounter` 改为每次渲染独立的 `createMathContext()`，避免并发渲染时数据互相覆盖。
- `ChatMessageList.vue`：代码块样式从 scoped 迁移至非 scoped `<style>` 块（v-html 注入的 `.code-block-wrapper` 无法携带 `data-v-xxx` 属性，scoped 选择器链断裂）。
- `package.json` / `package-lock.json`：新增 `katex@^0.16.11` 依赖。

#### 前端 — 聊天配置按路由模式隔离

- `useChatAgentConfig.js`：localStorage 键名按路由模式隔离（默认 AI / 个人 Key / 代理三套 key），避免跨模式模型误用。
- 默认 AI 模式保存模型不再写入全局账号偏好（`preferred_agent_model`），避免污染后端代理模式的模型选择。

#### 前端 — 新闻功能降级链路加固

- `SidePanel.vue`：`fetchNews` 直连失败后走代理时，使用**独立 AbortController**（原共享 controller 导致超时窗口不足）。
- HTTP 非 ok 响应也纳入降级判断（原只有网络错误才降级）。

#### 前端 — Code Review 问题修复

- `AdminControlPanel.vue`：修复 v-for 中 `ref="cellInputRef"` 只引用最后一个元素的问题（改为函数 ref `:ref="setCellInputRef"`）。
- `AdminControlPanel.vue`：添加单元格编辑与行展开编辑的互斥逻辑（行展开模式下禁止单元格编辑）。
- `AdminControlPanel.vue`：agent tab 图标从 `Globe` 改为 `Bot`（语义更准确）。
- `FloatingAccountPanel.vue`：移除点击外部关闭面板的逻辑，改为显式 X 按钮关闭。

#### 文档

- `Force_command.md`：新增「UI 图标规范」条款（禁止使用 emoji，统一使用 Lucide 组件）。
- 根 `README.md`：三处版本号更新（V3.5.17 → V3.5.18）。
- `Docs/Guide/CHANGELOG.md`：追加 V3.5.18 完整条目。

---

### V3.5.17 (2026-08-11) — 综合版本：Agent 模式大改（免费默认 AI + 路由模式隔离）· 管理面板升级 · 模型调用统计 · Cesium 贴地重构

> 暂存区多次不规范改动合并为单一版本（Review + Bug 修复 + 文档合并，详见[合并关账日志](../LLM_record/26-08/2026-08-11/2026-08-11-v3.5.17-consolidated-review.md)；其中「配置保存跨模式污染修复」见[专项日志](../LLM_record/26-08/2026-08-11/2026-08-11-fix-chatconfig-model-mode-scoped.md)）。

#### 前端 — Agent 对话路由模式重构

- **默认 AI 免费化**（前后端一致）：后端 `/chat/default-proxy` 移除配额预检与按 token 扣费，改为免费服务（`quota: null, cost: 0`）；前端默认 AI 模式不显示消耗、不判定配额耗尽、不拦截发送、状态条显示「免费（不扣额度）」（新增 `chat.freeQuota` i18n）。
- **个人 Key 模式独立判定**：新增 `isPersonalMode`（仅用户主动填写个人 api_key+base_url 才算），展示层与通道判定解耦，默认 AI 不再被误判为直连。
- **配置保存按路由模式隔离**（修复跨模式污染）：默认 AI 模式保存模型只写 `defaultAIModel` + localStorage + 账号偏好，不再写入后端个人配置（`agent_user_config`）；不再清空 `directConfig`；状态条展示实际请求模型；`loadAvailableModels` 恢复该模式上次选择；`syncDraftFromDirectConfig` 草稿对齐 `defaultAIModel`。
- **Review 回归修复**：`callLLM` 默认 AI 分支恢复 `finalModel = defaultAIModel || dc.model`（此前重构后请求永远用管理员默认模型，面板选择失效）；`ChatConfigPanel.pickModel` 恢复按模式写入（默认 AI → defaultAIModel / 个人 Key → directConfig.model）。
- `ChatServiceStatus.vue`：三模式状态展示重构（默认 AI=免费、个人 Key=不消耗平台配额、代理=消耗+额度）。
- `ChatPanelContent.vue`：发送/刷新配额/消耗累计的判定全部改为按 `isDefaultAIMode`/`isPersonalMode` 分流。

#### 前端 — 管理控制台升级

- `AdminControlPanel.vue`：整段重写（模板 1403 行）——顶部 Tab 支持拖拽/横向滚动定位；数据表行内 JSON 编辑（替代 window.prompt）；页脚状态指示；`useAgentConfig` 统一装配（Agent 配置表单）。

#### 前端/后端 — API 用量统计

- 后端 `api_management.py`：新增 `/api-management/usage/by-model`（管理员），按 `request_params` 中 base_url+model 维度聚合调用/成功/错误/响应耗时/最后使用时间；三通道（completions/default-proxy/proxy）的 `request_params` 均含 model+base_url。
- 前端 `api/backend/admin.js` 新增 `apiAdminApiUsageByModel`；`ApiManagementPanel.vue` 端点统计 Tab 改为「模型调用统计」（Base URL/模型列），用户配额表新增用户名搜索 + 表头排序。

#### 前端 — Cesium 贴地链路重构

- `buildVerticalTranslation` 改为按模型中心径向向量平移（弃用经纬度两点相减，修复非标准投影/精度问题）；`setTilesetHeight` 增加 `_originMatrix` 基准复合（首次调整缓存含贴地偏移的基准矩阵，后续左乘平移，避免累积漂移与右乘导致的斜移）。
- `fitTilesetToTerrain`/`refitTilesetToTerrain`：取消 2m 死区改**积极贴地**（中位偏移直接施加）；椭球地形（无真实地形）不再强制拉回 0 海拔（数据自带海拔即真实位置）；修正量超限仍跳过。
- `CesiumToolPanel.vue`：高程滑杆范围改造——新增基于采样回填的 `sampledRangeMap`（`request-range-sample` 事件 + `setSampledRange`），兜底策略最小下限 -10m；`emitSetHeight` 按范围 clamp。
- 新增武汉建筑白膜样例（`loadSampleBaimoTileset`，`3dtiles.negiao.cc.cd/baimo`CDN）+ 场景/数据双菜单入口（`sampleBaimo` i18n）。

#### 文档 / 依赖 / 其他

- 新增演示页 `Docs/Demo/first_person_fly.html`（Vue3 + Cesium 第一人称漫游，纯 CDN 无密钥）。
- `dompurify` 3.4.11 → 3.4.13（Dependabot）。
- `floatingaccountpanel.vue`：全屏模式 Tab 导航改 nowrap（修复换行挤压）；`useCesiumSceneActions` 移除未使用的 `message` 参数；`.github/traffic.json` 自动统计更新。

### V3.5.16 (2026-08-08) — 综合版本：远程 3D 服务 · 材质修复 · 透明度诊断 · UI 统一 · 开发体验

> 综合版本：聚合 4 项 L2 任务——远程 3D 服务加载（Ion/I3S/3D Tiles）+ 数据源统一注册；场景 Tab「加载 3D 模型」→ 下拉菜单（与 Data Tab 同范式）；3D Tiles 材质模式 5 项 Bug 修复；数据源透明度链路加固与诊断；以及若干未单独开版本的改动（HomeView Cesium 感知路由、vite 开发服务器代理配置、.env.local 后端 URL 相对路径化）。详见各[日志](../LLM_record/26-08/2026-08-08/)。

#### 前端 — 远程 3D 服务加载 + 数据源统一注册

- `cesium-shim.js`：新增 `I3SDataProvider` 垫片导出。
- `composables/layers/useCesiumLayers.js`：新增 `loadCustomUrl3DTiles(type, url)` 统一处理 Ion/I3S/3D Tiles 三种远程加载；加载成功后调用 `dataImport.registerExternalDataSource()` 注册到统一列表；Ion 影像/地形加载器成功后同样注册到数据源列表；远程加载的 primitive 通过 `isRemoteServiceLoad` 标志走 `show` 属性切换（避免销毁重建）。
- `composables/dataImport/useCesiumDataImport.js`：新增 `registerExternalDataSource({ name, entity, ... })`，返回唯一 ID；高度偏移操作优先使用 `record.tileset`（I3S 等复合 primitive 的内部 tileset 引用）。
- `composables/dataImport/loaders/tilesetLoader.js`：新增 `loadSampleIonTileset`（Ion Asset 5115505 河南大学）+ `loadSampleI3sTileset`（Ion Asset 354759 美国摄影测量数据）；`fitTilesetToTerrain` 改为 `export` 供 useCesiumLayers 复用。
- `composables/dataImport/useCesiumDataOpsHandlers.js`：`handleImportTilesetSample` 按 `payload.type` 分发（city / ion / i3s / discreteLOD）。
- `components/CesiumToolPanel.vue`：样例数据按钮改为下拉菜单（Teleport + position: fixed 避免 HMR __vnode 错误）；新增「远程 3D 服务」卡片（类型选择 + URL 输入 + 加载按钮）移至数据 Tab；图层 Tab Ion 卡片移除（功能已整合到远程服务卡片）。
- `components/CesiumContainer.vue`：装配顺序调整（heightSampler → dataImport → useCesiumLayers），修复依赖注入顺序。
- `locales/zh-CN.js` / `en-US.js`：新增 `sampleDataTitle` / `sampleCity` / `sampleIon` / `sampleI3s` / `remoteService*` i18n key。

#### 前端 — 场景 Tab 3D 模型下拉菜单

- `composables/dataImport/loaders/tilesetLoader.js`：新增 `loadSampleDiscreteLODTileset`，加载 Cesium 官方 TilesetWithDiscreteLOD 样例（GitHub 远程 tileset.json），flyTo 定位。
- `composables/dataImport/useCesiumDataImport.js`：导入并导出 `loadSampleDiscreteLODTileset`。
- `components/CesiumToolPanel.vue`：场景 Tab 在 `quick-actions` 中新增「加载 3D 模型」下拉菜单（4 项：city / ion / i3s / discreteLOD），复用 Data Tab 同范式样式。
- `composables/toolModules/sceneModule.js`：移除 `tileset` 动作定义。
- `composables/toolModules/useCesiumToolModules.js`：移除 scene.tileset 映射。
- `composables/camera/useCesiumSceneActions.js`：移除已无调用者的 `loadCustomTileset` 函数。
- `locales/zh-CN.js` / `en-US.js`：新增 `sampleLod` / `load3DModel` i18n key。

#### 前端 — 3D Tiles 材质模式 5 项 Bug 修复

- `tilesetLoader.js` — `buildHeightStyle`：`isNaN()` 非 3D Tiles Styling 合法函数，替换为 `has_property('height')` 兜底，移除无效 `=== undefined` 检查。
- `tilesetLoader.js` — `buildCustomShader` (gradient)：硬编码 `bottomHeight=560, topHeight=750` 改为从 `tileset.boundingSphere` 动态计算；`positionMC.z` 改为 `positionWC.z`（世界坐标）；添加 `lightingModel: UNLIT` 使颜色不受光照影响。
- `tilesetLoader.js` — `applyTilesetMaterial`：向 `buildCustomShader` 传递包围球信息 `bsInfo`。
- `tilesetLoader.js` — `loadTilesetFromFileMap` / `loadTilesetJSON`：加载时应用默认 `baimo` 材质并设置 `record.materialMode = 'baimo'`，与 UI 默认值一致。
- `dataSourceDisplay.js` — `getTilesetState`：接受可选 `record` 参数，首次创建状态时从 `record.materialMode` 初始化 mode，alpha 优先读 `record.opacity`，避免透明度操作将材质重置为 `'none'`。
- `dataSourceDisplay.js` — `setTilesetMaterialMode` / `setRecordOpacity`：传入 `record` 给 `getTilesetState`；实体访问优先使用 `record.tileset`（I3S 等复合 primitive）。

#### 前端 — 数据源透明度链路加固与诊断

- `stores/cesiumLayers.ts` — `setOpacity`：记录缺失 / adapter 未注册时显式 `console.warn`（原静默 return）。
- `components/CesiumContainer.vue` — adapter `setVisible` / `setOpacity`：句柄记录缺失 / Cesium 命名空间未就绪时显式 `console.warn`。
- `dataSourceDisplay.js` — `getTilesetState`：初始 alpha 优先读 `record.opacity`（有限数时），与统一图层元数据对齐。

#### 前端 — HomeView Cesium 感知路由

- `app/HomeView.vue`：`isMarkModeActive` 改为根据 `is3DMode` 自动切换 OL/Cesium 容器引用；`handleControlsMapInteraction` 中 `ReverseGeocodePick` 类型根据当前视图路由到 OL 或 Cesium；`handleControlsDistrictSelect` 根据 `is3DMode` 决定调用 OL 或 Cesium 的 `focusDistrictByAdcode`。
- `components/CesiumContainer.vue`：新增 `focusDistrictByAdcode`（根据 adcode 加载行政区边界到 Cesium 场景，数据源与 OL 端一致）+ `toggleReverseGeocodePick`（逆地理编码标注模式，单击地球自动逆地理编码并放置标注点）；`defineExpose` 暴露这两个方法。

#### 前端 — 开发体验优化

- `vite.config.js`：代码格式化（2-space → 4-space 缩进）；新增 `server.host: '0.0.0.0'`、`server.cors: true`、`/api` 代理到本地 Docker 后端（`http://127.0.0.1:7860`），支持局域网移动端调试。
- `.env.local`：`VITE_BACKEND_URL` / `VITE_TILE_PROXY_BASE_URL` 从绝对 URL 改为相对路径 `/api`（配合 vite 代理，后端无需再配置跨域）。
- `composables/layers/useCesiumLayers.js`：`activeTerrain` 默认值改为 `import.meta.env.DEV ? 'ellipsoid' : 'tianditu'`（本地开发不再默认加载天地图地形，提升开发启动速度）。

#### 前端 — 其他

- `frontend/public/images/`：删除 9 个首页图片文件（四楼逃生图/地学楼/地球日活动/地学与环境学院入口/地学与环境学院标志牌/学部大会/楼单侧/年级大会/教育部重点实验室），减小仓库打包体积。
- `frontend/src/app/HomeView.vue`：首页图片引用同步清理。

#### 杂项

- `.github/traffic.json`：流量统计自动更新（2026-08-05 数据）。

### V3.5.15 (2026-08-06 ~ 2026-08-07) — Code Review 整改 · 下载链路 · 配额提示 · 自定义 Ion · 默认模型 · 大目录容错

> 综合版本：基于暂存区全面 Code Review 的 P1/P2 整改（下载链路、Chat 配额、后端兜底），新增自定义 Cesium Ion 资源加载 UI（自动识别 imagery/terrain/3D Tiles）+ 高度偏移滑块，默认样例模型更换为河南大学摄影测量数据（Ion asset 5115505，原始材质），本地 4351 文件目录 File System Access API 容错，WMTS 大写占位符兼容。详见[日志](../LLM_record/26-08/2026-08-07/2026-08-07-v3.5.15-consolidated.md)。

#### 前端 — 下载链路

- `locales/zh-CN.js` / `en-US.js`：补充缺失的 `mapDownload.quotaInsufficient` 配额不足文案。
- `data-import/stores/useDownloadStore.ts`：`applyTaskResponse` 回填 `basemap_name`；清理 `markDownloaded` / `downloadedAt` 死代码；`dispose()` 内清除 `estimateTileTimer` 防泄漏。
- `ol/components/MapDownloader.vue`：`browserManagedDownload` 改用 `triggerUrlDownload`（隐藏锚点），避免 watch 非用户手势上下文下 `window.open` 被 Chrome 弹窗拦截，保证浏览器托管下载在 Chrome 下载栏可见进度；bbox watch 去重双估算（仅保留 `estimatedTileCount` watch 触发配额估算）。

#### 前端 — Chat 配额提示

- `chat/components/ChatPanelContent.vue`：第二轮 LLM 调用 catch 区分 `isQuotaExceeded`（提示 + 刷新配额）与其他错误（静默降级为成功摘要），消除 429 被吞为 false success；`dispatchSend` 开头重置 `lastCallCost`，避免跨请求残留。
- `chat/composables/useChatAgentConfig.js`：引入 `useLocale`，默认 AI 模式额度耗尽提示由硬编码中文改为 `t('chat.quotaExhaustedHint')` i18n key。

#### 前端 — 杂项

- `map-view/useUserLocation.js`：定位失败 `message.error` 补 `!silent` 门禁，与成功 toast 对称。
- `user/components/AdminControlPanel.vue`：`handleSaveAgentTokensPerUnit` 加 `loadingAgentTokensPerUnit` 门禁，避免加载与保存竞争。
- `ol/routing/components/BusPlannerPanel.vue`：删除空 `if (!isNetworkError)` 死条件分支。

#### 后端

- `Dockerfile`：entrypoint 改用 `sudo /usr/sbin/cron` 启动 cron 守护进程，修复非 root `user` 下 `cron` 静默失败（sudoers 规则已存在但未使用）。
- `api/api_management.py`：`_ensure_api_log_table_sync` 兜底创建 `api_usage_daily` 表，避免该模块先于 auth 初始化时查询报错。
- `api/agent_chat/routes.py`：`_get_agent_tokens_per_unit` 在 system_config 无记录时回退到 `get_int("AGENT_TOKENS_PER_UNIT")`（env/catalog 默认），移除写死的 `DEFAULT_AGENT_TOKENS_PER_UNIT` 常量。

#### 前端 — 自定义 Cesium Ion 资源
- `CesiumToolPanel.vue`：新增自定义 Ion Asset ID 输入 UI（输入框 + 提交按钮 + 当前状态显示 + 高度偏移滑块 -500~+500m）。
- `useCesiumLayers.js`：`ensureCustomIonLayer()` 三阶段自动识别（3D Tiles → 地形 → 影像），默认值 `'5115505'`，叠加模式（不隐藏底图，影像 alpha=0.7）；`handleCustomIonAssetSubmit` 修复 overlay 已开启时切换 asset 不触发 reload 的 bug；`clearCustomIonLayer` 地形回退改为恢复 `activeTerrain` 对应 Provider。

#### 前端 — 默认样例模型
- `tilesetLoader.js`：`loadSampleTileset` 从本地 `public/tileset/city/tileset.json` 改为 `fromIonAssetId(5115505)`，默认材质 `'none'`（原始纹理）；补充 `rootJsonUrl` 传入 `fitTilesetToTerrain` 提升贴地精度。

#### 前端 — 本地大目录容错
- `tilesetLoader.js`：`readDirRecursive` 双层 try-catch（单文件失败跳过不中断）；`importTilesetFromDirectoryNative` 部分收集成功时继续加载；`NotFoundError` 不弹窗；精简诊断日志（4 条 → 1 条汇总）。

#### 前端 — WMTS 兼容
- `basemapProviderFactory.ts`：WMTS 大写占位符转换（`{TILEMATRIX}`→`{z}`、`{TILEROW}`→`{y}`、`{TILECOL}`→`{x}`）；`{s}` 默认子域名从字母 `['a','b','c']` 改为数字 `['0','1','2']`（适配天地图/OSM/高德等主流服务）。

#### 前端 — Code Review 整改
- `tilesetLoader.js`：移除诊断性 blob URL 拦截器（`installBlobUrlInterceptor` / `installBlobImageInterceptor` / `installBlobFetchInterceptor`）及全局 `window.fetch` 替换。
- `useCesiumDataImport.js`：移除已废弃的 `_restoreResourceFetches` 清理逻辑。
- `useCesiumLayers.js`：移除 `customIonHeightOffset` watch 中冗余的 `originMatrix` 双处设置。
- `README.md`：修复「作者与托管」标题行尾多余空格。

### V3.5.14 (2026-08-06) — 综合版本：Agent 配额体系 · 配额池统计 · 下载增强 · 保活运维 · 错误处理重构

> 本版本由若干次未标注版本的提交记录 soft reset 后合并整理而成，统一归入单一版本 V3.5.14。核心：Agent Chat 扣费时序修复（仅成功调用按 token 扣额，杜绝双重/失败扣费）；统一配额池超限封顶（不再整单回滚白送）；tokens_per_unit 管理员配置；前端额度展示对齐；配额池按用户统计；下载任务底图名称；HF Space 双向保活；console.error → message 错误处理重构 + 结构化 detail_code 透传。详见[综合日志](../LLM_record/26-08/2026-08-06/2026-08-06-v3.5.14-consolidated.md)。

#### 后端

- `api/auth/dependencies.py`：抽出鉴权核心 `_authenticate_login_or_guest`，新增 `require_api_access_or_guest_noconsume`（认证但不消耗配额）；`__init__.py` 导出。
- `api/auth/quota.py`：超限策略由「整单回滚 + allowed=False」改为「封顶到每日限额」（`calls = daily_limit`，`used=limit / remaining=0`）：本次照常交付、下次请求被配额预检 429 拦截，杜绝「余额不足仍可继续请求」白送。
- `api/agent_chat/routes.py`：`/chat/completions`、`/chat/default-proxy`、`/chat/proxy` 三功能端点改 noconsume 依赖，保留只读配额预检 + 上游**真正成功后**按 token 折算 `agent_cost` 扣费（`max(1, ceil(total_tokens/tokens_per_unit))`），个人 Key 直连不消耗平台配额；四个只读状态端点（config/user-config/models/update_pref）改 noconsume，消除 require_login 的游客回归；扣费补传 `quota_subject`（修复游客扣费主体错位）；`_get_agent_tokens_per_unit` 异步读 system_config。
- `api/admin.py`：新增 `GET/POST /api/admin/config/agent-tokens-per-unit` 端点 + `UpdateAgentTokensPerUnitRequest`（ge=100, le=100000）。
- `api/api_management.py`：新增 `GET /api-management/usage/quota-by-user` 端点 + `_get_quota_usage_by_user_sync`（总消耗/今日消耗/活跃天数/最后使用）。
- `download_xyz/download.py`：补回 `clip_geotiff_to_bbox` import（消除 NameError 静默失败）；新增 `_format_file_size` 可读文件大小。
- `download_xyz/download_task.py`：`DownloadTask` 新增 `basemap_name` 列（TEXT，迁移自动补齐）。
- `api/keepalive.py`：**新增** 双向保活模块——接收端 `POST/GET /api/heartbeat` + `GET /api/keepalive/ping`；asyncio 发送端随机 180~360s 模拟真实用户请求对端，随机 UA 池。
- `app.py`：全局异常处理器 dict-detail 分支保留业务 `code` → 输出独立 `detail_code` 字段，修复前端 401/403/429 特判失效。
- `Dockerfile`：uvicorn 增加 `--no-access-log`。
- `config/catalog.py` / `.env.example`：登记 `AGENT_TOKENS_PER_UNIT`（默认 1000，L2，非密钥）。

#### 前端

- `api/backend/client.js`：错误提取兜底 `data.detail_code` / `data.message`；`parseBlobError` 补 `json?.detail_code`；错误 toast 格式「状态码 + 结构化 message」。
- `api/backend/admin.js`：`apiAdminGet/UpdateAgentTokensPerUnit`、`apiAdminQuotaUsageByUser`。
- `chat/useChatAgentConfig.js`：默认 AI 分支加载用户配额/读取响应 `cost`；`quotaExhausted` 仅个人 Key 直连返回 false。
- `chat/ChatServiceStatus.vue`：默认 AI 模式展示本次消耗/今日额度；`quotaExhausted` 红色警示 + 一次性 warning toast。
- `chat/ChatPanelContent.vue`：`sendDisabled`/`dispatchSend` 覆盖默认 AI 模式；`lastCallCost` 按后端各轮 `cost` 汇总；切回 chat tab 5s 节流刷新配额。
- `user/AdminControlPanel.vue`：新增「Agent 配额折算」配置 UI。
- `user/ApiManagementPanel.vue`：「用户统计」改读 `apiAdminQuotaUsageByUser`（总消耗/今日消耗/活跃天数/最后使用）。
- `ol/MapDownloader.vue`：自定义底图名称 + 瓦片估算 + 进度显示；`ol/MyDownloadTasks.vue`：底图名称徽标。
- `search/LocationSearch.vue`：搜索配额条接入 i18n。
- **console.error → message 重构（65 处）**：无用户提示路径补 `message.error/warning` toast（useStartupViewResolver、auth.js、MagicCursor、LogMonitor、TOCTreeItem、basemapProviderFactory、kmlStyleParser、shpParser、useLayerDataImport、useShallowWater、useCesiumModelManager、useUserLocation 等）；A/B 类与 vendored/GPU 代码仅注释。
- **ESLint 清理（17 处归零）**：未使用 catch 参数 `^_` 重命名；`useSharedResourceLoader.ts` 删死变量 `message` 并移除无意义 try/catch；`playerController.ts` 移除裸重抛。
- `locales/zh-CN.js` / `en-US.js`：`agentTokensPerUnit*`、`chat.lastCostLabel/noCostYet`、`search.lastSearch/remaining` 等 key。

#### 文档与门禁

- `Docs/Architecture/keepalive-hf-space.md`：**新增** 双向保活架构（Mermaid）。
- `CheckConfigRegistry.py`：后端扫描排除目录新增 `tests`（单元测试直接操作 `os.environ` 属测试写法而非业务裸读）。

---

### V3.5.13 (2026-08-05) — 下载系统综合改动（异步化 + 配额 + 账号绑定 + TTL 动态配置）

> 🏗️ **架构级改动**：下载系统全面升级——移除 download_token（改用会话认证 Blob 下载）；统一 API 配额池（下载消耗=ceil(tile_count/tiles_per_unit)，预扣+多退少补）；任务绑定账号体系（"我的任务"列表）；TTL 从 L1 env 升级为 L2 数据库配置（管理员面板动态可调，基于 updated_at 续命）；前端新增 MyDownloadTasks 组件与过期提示；axios 拦截器增加 blob 错误解析。

#### 后端：下载令牌移除

- `backend/download_xyz/download.py`：删除令牌生成/验证/缓存全部逻辑（`_generate_download_token`、`_validate_download_token`、`_create_download_token_for_task`、`_download_tokens`）；`download_task_file` 端点移除 `token` 参数；`DownloadTaskStatusResponse` 移除 `download_token` 字段

#### 后端：统一 API 配额池

- `backend/api/auth/quota.py`：重构 `_consume_api_quota_sync` 支持 `cost` 参数和 `action` 标识；新增 `estimate_download_cost(tile_count)` 函数；新增 `_refund_api_quota_sync()` 退还配额
- `backend/download_xyz/download.py`：`create_download_task` 提交前校验配额并预扣估算额度；`_process_download_task` 成功时按实际瓦片数多退少补；失败/取消时全额退还
- `backend/api/auth/constants.py`：`get_role_daily_quota` 从 L2 system_config 读取配额，fallback 到硬编码常量

#### 后端：TTL 动态配置 + 账号绑定

- `backend/download_xyz/download.py`：新增 `_get_task_ttl_minutes()`（L2 → L1 → 30 三级 fallback）；`_get_expiration()` 基于 `updated_at` 续命；新增 `GET /api/download/tasks` 列表接口
- `backend/download_xyz/download_task.py`：`DownloadTask` 模型新增 `username`/`tile_count`/`tiles_downloaded`/`estimated_seconds` 字段；新增 `list_active_tasks_by_user()`；新增 SQLite 迁移逻辑（幂等安全）
- `backend/download_xyz/task_scheduler.py`：清理逻辑修正（仅清理终态任务，动态读取 TTL）
- `backend/api/admin.py`：新增 `GET/POST /api/admin/config/download-ttl` 和 `GET/POST /api/admin/config/api-quota` 端点

#### 后端：时间估算

- `backend/download_xyz/download.py`：新增 `_estimate_tile_count()` 和 `_estimate_duration()`；`DownloadTaskStatusResponse` 新增 `tile_count`/`tiles_downloaded`/`estimated_total_seconds`/`estimated_remaining_seconds` 字段；新增 `GET /api/download/estimate-tiles` 端点

#### 前端：下载任务 UI

- `frontend/src/api/download.js`：新增 `apiDownloadListMyTasks()` 和 `apiEstimateTileCount()` 函数
- `frontend/src/domains/common/data-import/stores/useDownloadStore.ts`：新增 `myTasks`/`loadingMyTasks` + `fetchMyTasks()`/`refreshTaskStatus()`；新增 `estimatedTileCount` + `updateEstimatedTileCount()`；删除 `downloadToken`
- `frontend/src/domains/ol/components/MyDownloadTasks.vue`：**新增**独立「我的任务」组件（任务列表 + 进度条 + 过期提示 + 复制/查看/下载/取消操作）
- `frontend/src/domains/ol/components/MapDownloader.vue`：重构下载流程（认证 Blob 下载替代 token URL）；新增「我的任务」面板集成；配额实时刷新；blob 错误解析

#### 前端：权限与错误处理

- `frontend/src/api/backend/client.js`：拦截器增加 blob 响应状态码检查；新增 `parseBlobError()` 函数（解析 Blob 中的 JSON 错误）；429 错误增加 `detailCode` 区分（`DOWNLOAD_QUOTA_INSUFFICIENT`）

#### 前端：管理员面板

- `frontend/src/domains/common/user/components/AdminControlPanel.vue`：新增 TTL 配置输入框 + 保存功能
- `frontend/src/domains/common/user/components/ApiManagementPanel.vue`：配额 tab 从只读升级为可编辑（统一 API 额度池）

#### 前端：公共工具

- `frontend/src/domains/common/utils/clipboard.ts`：**新增** `copyToClipboard` 工具函数

#### i18n + 结构树 + Code Review

- 中英文新增 `mapDownload.*`（myTasks / refreshList / noTasks / expiresIn / remainingApprox 等）；新增 `admin.*`（downloadTtlLabel / downloadTtlSaveSuccess 等）
- `Docs/Guide/frontend-structure.md`：补录 compass themes/images 下 4 个 PNG 预览图
- `CheckStructureTree.py`：修复 cesium-navigation/svgPaths 目录的虚假幽灵告警
- 全项目 Code Review：配置读取合规（无裸 os.getenv / 散落 import.meta.env）、无硬编码密钥、无 console.log 残留

### V3.5.12 (2026-08-04) — 代理瓦片缓存 + 日志重构 + 下载取消 + 缩放修正 + Star History

> 🏗️ **综合改动**：本次版本合并 5 项独立改动——后端纠偏瓦片新增内存 TTL 缓存；日志系统重构为序号化 + 本地时区；下载任务支持前端取消；地图缩放级别显示与高清渲染开关同步；GitHub 工作流替换为 Star History 图表。

#### 后端：代理瓦片内存 TTL 缓存

- `backend/api/proxy.py`：新增 `_TileCacheEntry` dataclass + `_TileCache` 类（TTL 过期惰性淘汰 + 满员批量清理 + 命中率统计）。**仅纠偏端点（`/proxy/gcj2wgs/`、`/proxy/wgs2gcj/`）集成内存缓存**——命中时跳过纠偏计算（省 CPU）；ships66 / 通用代理保持纯中转（设计决策：ships66 访问概率极低；`/proxy/{url}` 用途杂，缓存非瓦片响应风险大于收益）
- `backend/config/catalog.py`：新增 `PROXY_TILE_CACHE_TTL_SECONDS`（默认 300s）、`PROXY_TILE_CACHE_MAX_SIZE`（默认 100000）
- `.env.example` / `.env` / `.env.local`：同步登记（生产环境用户配置为 600s/200000 条）

#### 后端：日志系统重构（序号化 + 本地时区）

- `backend/app.py`：删除 `BeijingTimeFormatter`，新增 `_SeqFormatter`（线程安全的全局递增序号 `[000001]` 前缀，方便 Docker 日志排序追踪）；uvicorn logger 同步补丁；shutdown 阶段每个资源独立 try/except 异常隔离
- `backend/utils/time_utils.py`：`BeijingTimeFormatter` / `get_beijing_now` / `get_beijing_now_str` 全部移除，替换为 `get_local_now()` / `get_local_now_str()`（Docker 容器本地时区 `Asia/Shanghai`）；`hourly_chime_task` 新增 `startup_time` 参数，报时日志展示已运行时长
- `backend/api/monitor.py`：HF 日志代理新增 `_convert_utc_to_local()` 将 UTC 时间戳转为本地时间；移除 `BeijingTimeFormatter` 改用标准 `logging.Formatter`

#### 后端：下载任务可取消

- `backend/download_xyz/download.py`：新增 `POST /api/download/tasks/{id}/cancel` 端点；`_process_download_task` 执行前检查取消状态；`report_progress` 每次回写前检查取消状态并抛 `CancelledError`；捕获后清理半成品文件
- `backend/download_xyz/tile_engine.py`：`build_geotiff_from_tiles` 捕获 `CancelledError` 后先取消所有未完成的子任务，等待全部结束再向上传播
- `backend/download_xyz/task_scheduler.py`：`cleanup_expired_tasks` 新增轻量预判（`SELECT ... LIMIT 1`），无过期任务时跳过全量查询
- `frontend/src/api/download.js`：新增 `apiDownloadCancelTask(taskId)` 函数
- `frontend/src/domains/common/data-import/stores/useDownloadStore.ts`：`dispose()` / `resetTask()` 时调用取消端点通知后端中止

#### 前端：缩放级别显示修正

- `frontend/src/domains/ol/components/MapControlsBar.vue`：新增 `displayZoom` 计算属性，统一使用 `Math.ceil(zoom)` 显示，与实际加载的高清瓦片级别一致
- `frontend/src/domains/ol/composables/useMapEventHandlers.js`：`change:resolution` 回调跟随 `tileHDRendering` 开关——开启时 `Math.ceil`（高清上层），关闭时 `Math.floor`（默认下层）
- `frontend/src/domains/ol/components/MapContainer.vue`：总览图源包裹 `buildRasterBasemapSource()`，与底图配置 SSOT 对齐

#### 前端：LogMonitor SSE JSON 解析

- `frontend/src/domains/ol/components/LogMonitor.vue`：`onmessage` 新增 JSON 解析分支（后端 SSE data 为 `{"data":"...","timestamp":"..."}` 格式），提取 `data` 字段显示；非 JSON 行保持原样

#### 其他

- `.github/workflows/traffic-counter.yml`：移除原流量统计工作流（151 行），替换为 Star History 图表生成（`seladb/star-history-action`），每日 UTC 0 点自动生成明暗双图
- `frontend/index.html`：GitHub 链接修正为 `https://github.com/NEGIAO`
- `frontend/stats.html`：清理构建产物中的注释分隔符
- `README.md`：新增 Star History 图表章节 + 版本演进表更新

### V3.5.11 (2026-08-04) — Code Review 修复批次 + amap runtime token + 配额可编辑 + 视图切换白屏修复

> 🏗️ **架构 + 修复**：前端分层架构合规化——common→ol 跨层违规从 19 处降至 9 处；后端清理 `agent_token` 兼容名；`amap_key` 加入前端 runtime token 白名单；管理员面板配额从只读升级为可编辑器；修复 2D/3D 切换时 `_cesiumLoadPromise` 未清空导致的白屏。

#### 后端：agent_token 兼容名清理

- `backend/api/agent_chat/constants.py`：删除 `AGENT_API_KEY_LEGACY = "agent_token"`
- `backend/api/agent_chat/db.py`：删除 legacy 分支（`_get_api_key_row_sync(AGENT_API_KEY_LEGACY)` + candidates 回退逻辑）
- `backend/config/catalog.py`：删除 `AGENT_TOKEN` 登记项
- `backend/config/load.py`：`agent_api_key = get_str("AGENT_API_KEY", "")`（移除 `or get_str("AGENT_TOKEN", "")`）
- `backend/config/public.py`：`agent_env_key` 仅读 `agent_api_key`（移除 `agent_token` 回退）
- `.env.example`：删除 `# AGENT_TOKEN=` 行 + 注释更新为仅保留 `AGENT_API_KEY`

#### 后端：amap_key 加入 runtime token 白名单

- `backend/api/api_keys_management.py`：`FRONTEND_RUNTIME_KEYS` 新增 `amap_key`；`get_runtime_map_tokens` 响应添加 `amap_key` 字段与 `is_set.amap_key`；注释更新为 "Tianditu, Cesium, and Amap"

#### 后端：配额管理 API 配接

- `backend/api/agent_chat/routes.py`：`admin_get_agent_config` 返回 `chat_quota` 字段（`_get_agent_chat_quota_policy_sync`）；`admin_update_agent_config` 支持 `guest_daily_quota` / `registered_daily_quota`
- `backend/api/agent_chat/schemas.py`：`AgentConfigUpdateRequest` 新增 `guest_daily_quota` / `registered_daily_quota`（optional int, ge=1, le=100000）
- `backend/api/agent_chat/db.py`：`_set_agent_provider_config_sync` 处理 `guest_daily_quota` / `registered_daily_quota` → 写入 `system_config` 表

#### 前端：runtimeMapTokens 增强（amap 主备轮换）

- `frontend/src/domains/common/services/runtimeMapTokens.js`：新增 `amapKey/amapKeys` 空值；`normalizeRuntimeKeyName` 支持 `amap_key/amap/gaode` 映射；`normalizeRuntimeTokenPayload` 处理 `pools.amap_key`；`getRuntimeMapTokensSync('amap_key')` 返回主 key

#### 前端：ApiManagementPanel 配额面板可编辑化

- `frontend/src/domains/common/user/components/ApiManagementPanel.vue`：
  - 配额 tab 从只读升级为可编辑状态机（view → edit → save/cancel）
  - `loadQuotaConfig` 改调 `apiAdminGetAgentConfig()` → 读取 `chat_quota.guest/registered`
  - 新增 `saveQuotaConfig` → `apiAdminUpdateAgentConfig({ guest_daily_quota, registered_daily_quota })`
  - 输入校验：`Number.isFinite + ≥ 1`；前后端双重 clamp（1–100000）
  - 游客/注册用户双卡片展示 + 编辑/保存/取消按钮 + 说明文案更新

#### 前端：ApiKeysManagementPanel 清理 agent_token

- `frontend/src/domains/common/user/components/ApiKeysManagementPanel.vue`：
  - `agent_api_key` 状态读取移除 `data.agent_token` 回退
  - `frontendRuntimeKeyNames` 新增 `amap_key`（纳入前端 runtime 同步管理）

#### 前端：HomeView 视图切换白屏修复

- `frontend/src/app/HomeView.vue`：`setMapView` 切回 OL 时新增 `_cesiumLoadPromise = null`，防止下次切 3D 命中过期 promise 导致白屏

#### 分层架构修复（H7 跨层违规 19→9）

- 纯基础设施迁入 common 域：
  - `runtimeMapTokens.js`：`ol/services` → `common/services`（仅依赖 `@/api/backend`）；更新 9 个导入方
  - `viewScaleConverter.js`：`ol/utils` → `common/utils`（纯数学零依赖）；更新 2 个导入方
  - `basemapPresets.ts`：`ol/basemap/constants` → `common/basemap`（纯数据）；更新 4 个引用方
- 新增 `common/basemap/basemapOptions.ts`：抽离 `DEFAULT_BASEMAP_LAYER_INDEX` / `BASEMAP_OPTIONS`（re-export `URL_LAYER_OPTIONS`），basemapResolver 改从 common 导入并 re-export；`AdminControlPanel` 改 import common
- `useTOCStore` 去 OL 依赖：新增 `common/layer-tree/stores/layerRemovalHandler.ts`（回调注册表），`removeLayerMeta` 改调用 `notifyLayerRemoved(id)`；`useFeatureStyleStore`（ol 域）注册回调联动清理高亮
- `TOCTreeItem` 改直接 import `@common/utils/labelValidator`（该函数本就在 common）

#### 功能修复

- **H8 缩放开关**：`playerController.ts` `setEnableZoom(e)` 改为 `screenSpaceCameraController.enableZoom = e`（此前硬编码 `false`，传 `true` 也无法启用缩放）
- **GBK DBF 数据丢失**：`dbfParser.ts` `supportedEncodings` 增补 `GBK / GB2312 / CP936`，走原生 TextDecoder 解码（此前 GBK 走 fallback 分支全部替换为 `■` 方块符）
- **blob URL 内存泄漏**：`tileLifecycle.ts` 在 `img.src = url` 前绑定 `load`/`error` 一次性监听器，成功/失败均 `revokeObjectURL`
- **日志合规修补**：`2026-08-04-code-review-fix-batch.md` 补 `### 解决方案` 独立章节标题 + Mermaid sequenceDiagram（handler 注册/通知链路）+ 变更清单追加 `Docs/TODO/bugfix-optimization-plan.md`

#### 文档更正

- `2026-08-01-code-review-high-security-fixes.md` 顶部加更正横幅：登录限流与 `/api/info` 门控为同日 `config-fix-and-cr-final.md`（V3.5.5）用户刻意回滚，当前零限流即最终意图

#### 影响范围

- 底图选择 / URL 参数 / 管理面板（basemap 常量迁移，行为不变）
- TOC 图层移除 → 要素高亮联动（handler 注入，行为等价）
- DBF 数据导入（GBK 编码中文正确显示）
- Cesium 玩家滚轮缩放开关
- 瓦片加载生命周期（内存释放）
- 高德 amap_key runtime 同步（新增前端直连能力）
- 配额管理（管理员面板可实时修改，立即生效）
- 2D/3D 切换稳定性（白屏修复）

#### 延后项（L3 / 存疑，未施工）

- H7 剩余 9 处跨层违规（TOCPanel 7 + SidePanel 2）——随 God 组件拆解 L3
- `cesium.d.ts` 83 个 any（无官方类型，手写属臆造 API 风险；正确路径为迁移 npm cesium 包）
- `tsconfig strict:false`（开启暴露大量隐式 any，L3 重构）
- 罗盘旋转 90° / GPU 资源泄漏（静态读码无法确认，存疑待实机复现）

---

### V3.5.10 (2026-08-03) — 默认底图跳过容灾监控

> 🐛 **体验修复**：首屏加载时自定义瓦片（仅覆盖中国区域）大量非中国区域瓦片 404，触发 `[底图监测]`/`[底图降级]` message 轰炸。修复方案：默认预设图层完全跳过容灾监控和切换验证。

#### 问题根因

- `useBasemapLayerBootstrap.js` 中 `isDefaultBaseLayer = item.id === defaultLayerId`，但 `item.id` 是具体图层 ID（如 `custom_China_Blender`），`defaultLayerId` 是预设 ID（如 `custom_China_Blender_preset_2`），两者永不匹配 → 默认底图被当作"非默认"监控
- 自定义瓦片仅覆盖中国 → 非中国区域瓦片必然 404 → 连续错误触发降级/message 循环

#### 修改内容

- `frontend/src/domains/ol/basemap/composables/useBasemapLayerBootstrap.js`：
  - 引入 `resolvePresetLayerIds` 解析默认预设包含的具体图层 ID 集合
  - 属于默认预设的图层不调用 `monitorLayerTimeout`，完全跳过容灾监控

- `frontend/src/domains/ol/basemap/composables/useBasemapSelectionWatcher.js`：
  - 工厂内部通过 `getActualDefaultLayerId()` 读取管理员 L2 配置的默认预设 ID
  - `runLayerSwitch` 中通过 `val === getActualDefaultLayerId()` 判断是否为默认预设，跳过 `validateBaseLayerSwitch` 验证，直接静默切换成功

#### 影响范围

- 默认底图（管理员配置）：不再监控、不再验证、不再报错
- 非默认底图：行为不变，容灾机制完整保留

---

### V3.5.9 (2026-08-02) — 底图配置架构重构：单一真相源 + Cesium 自动派生

> 🏗️ **架构重构**：删除 `sourceDescriptors.ts`（887 行），Cesium 描述符由 `basemapConfig.ts` 的 `getDescriptorById()` / `getAllDescriptorIds()` 自动派生；`basemapPresets.ts` 新增 `ALL_BASEMAP_PRESETS`（label 加序号前缀，与 URL 参数 `l` 索引对齐）；废弃 Google 主机切换机制（`GOOGLE_MANUAL_HOST`/`activeGoogleTileHost`/`buildGoogleTileUrl`）彻底删除；`index.ts`/`basemapProviderFactory.ts`/`layerUtils.js` 的 import 路径统一指向 `basemapConfig`。

#### 架构变更

- `frontend/src/domains/ol/basemap/constants/basemapConfig.ts`：
  - 类型 `LayerSourceDefinition` 新增 `url`、`serviceType`、`maxZoom`、`tilePixelRatio`、`subdomains`、`needsContext`、`wms`、`wmts` 字段（Cesium 派生所需）
  - 新增 `TileSourceDescriptor` 类型 + `getDescriptorById()` + `getAllDescriptorIds()` 函数（从 `LAYER_SOURCE_DEFINITIONS` 自动派生）
  - 删除 `GOOGLE_MANUAL_HOST`、`activeGoogleTileHost`、`buildGoogleTileUrl`（废弃机制）
  - `imagery_gac` URL 改为硬编码 `https://gac-geo.googlecnapps.club/maps/vt?lyrs=s&x={x}&y={y}&z={z}`
  - 90 个图层定义补充 `url` + `serviceType` 字段

- `frontend/src/domains/ol/basemap/constants/sourceDescriptors.ts`：**已删除**（功能由 `basemapConfig.ts` 自动派生替代）

- `frontend/src/domains/ol/basemap/constants/basemapPresets.ts`：
  - 新增 `ALL_BASEMAP_PRESETS`（`BASEMAP_PRESETS` 每条 label 加序号前缀 `"${index} ${label}"`，与 URL 参数 `l` 索引对齐）
  - `URL_LAYER_OPTIONS` 改为基于 `ALL_BASEMAP_PRESETS`

- `frontend/src/domains/ol/basemap/constants/basemapResolver.ts`：
  - 改用 `ALL_BASEMAP_PRESETS` 替代 `BASEMAP_PRESETS`
  - `LAYER_SOURCE_DEFINITIONS` 改为从 `basemapConfig` 导入

- `frontend/src/domains/ol/basemap/constants/index.ts`：
  - 删除 `GOOGLE_MANUAL_HOST`/`activeGoogleTileHost`/`buildGoogleTileUrl` 导出
  - `TileSourceDescriptor`/`getDescriptorById`/`getAllDescriptorIds` 改为从 `basemapConfig` 导出

- `frontend/src/domains/cesium/constants/basemapProviderFactory.ts`：import 路径从 `sourceDescriptors` 改为 `basemapConfig`
- `frontend/src/domains/cesium/composables/layers/layerUtils.js`：import 路径从 `sourceDescriptors` 改为 `basemapConfig`

#### 影响范围

- 底图配置：单一真相源，增删改只需维护 `basemapConfig.ts`
- Cesium 引擎：`getDescriptorById()` 行为不变（仍返回完整描述符），但数据源从手动维护改为自动派生
- UI 预设下拉：label 加序号前缀（`"0 本地瓦片"`），与 URL `l` 参数索引对齐

#### 兼容性

- `BASEMAP_PRESETS` 仍从 `basemapConfig` re-export（向后兼容），但推荐使用 `ALL_BASEMAP_PRESETS`
- `getDescriptorById` 接口签名不变，外部调用方零改动

### V3.5.8 (2026-08-02) — 暂存区 Review 修复：require() 崩溃 + 容器版本号 + 分层边界

> 🔧 **Bug 修复**：`client.js` 的 `require()` 在纯 ESM 浏览器环境必炸（ReferenceError，错误提示崩溃且吞原始错误），改回静态 import `useMessage`；`_read_app_version()` 在 Docker 容器内读不到根 README（subtree 推送）→ deploy.yml push 前 `cp README.md backend/README.md`（版本号仍 100% 来自根 README，无新配置 key）；删除与 `setStyleTarget` 完全重复的新 action；`browserDownload.ts` 移至 common 域消除 common→ol 反向依赖；新增 `vue-shims.d.ts` 修复 .ts import .vue 的 TS2307。

#### Bug 修复

- `frontend/src/api/backend/client.js`：移除 `require('@common/shell/useMessage')`（纯 ESM 环境 `require` 未定义），改回静态 `import { useMessage }` + 顶层解构（`useMessage.js` 为纯模块级实现，不依赖 `inject`，原顶层调用本就安全）
- `.github/workflows/deploy.yml`：push backend 前 `cp README.md backend/README.md`，让容器内自带根 README（`_read_app_version()` 原代码零改动，版本号仍 100% 来自根 README，无新配置 key）

#### 分层边界 / 去重

- `frontend/src/domains/ol/stores/useLayerStore.ts`：删除与 `setStyleTarget` 实现完全重复的 `setSelectedEditLayerId`；`TOCPanel.vue` 改回调用既有 `setStyleTarget`
- `frontend/src/domains/ol/utils/browserDownload.ts` → `frontend/src/domains/common/utils/browserDownload.ts`：消除 common 域 store 对 ol 域 utils 的反向依赖（common→common 平级）；`useDownloadStore.ts` / `MapDownloader.vue` 同步更新 import

#### 类型

- `frontend/src/vue-shims.d.ts`（新建）：`.vue` 模块声明，修复 `useLazyModules.ts` 等 .ts 文件动态 import .vue 的 TS2307（此前项目 .ts 从不直接引 .vue，本次首现）

#### 其他

- `MapContainer.vue`：`useLayerStore()` 声明移至其他 store 声明处（消除模板先于声明使用的隐患风格）
- `AdministrativeDivisionPanel.vue`：移除 `ASSET_BASE_URL || '/'` 冗余兜底
- `Docs/Guide/frontend-structure.md`：同步 browserDownload 迁移 + vue-shims.d.ts 新增

### V3.5.7 (2026-08-02) — Code Review 修复：SSOT + 分层边界 + 后端安全

> 🔧 **SSOT + 分层 + 安全**：文档治理（子 README 版本号去同步）；API 层 `useMessage()` 移除；后端静默 except 添加可观测性；Pydantic 输入校验；publicRuntime.ts ASSET_BASE_URL 收口。

#### SSOT 文档治理

- `frontend/README.md`：删除标题版本号 V3.4.67、删除重复分层边界表（改为链接到 dev-conventions.md）、删除尾部版本记录块
- `backend/README.md`：删除版本号记录行（V3.4.67 → 链接到根 CHANGELOG）
- `frontend/src/domains/common/compass/svg/types/README.md` → 迁移至 `Docs/Guide/compass-types-note.md`

#### 分层边界：API 层 useMessage() 移除

- `frontend/src/api/geocoding.js` / `ipLocation.js` / `locationSearch.js` / `weather.js`：移除 `useMessage()` import 和调用，改为 `console.warn()`（错误由调用方处理）
- `frontend/src/api/backend/client.js`：将模块顶层 `useMessage()` 改为延迟加载（首次错误时调用，避免 Vue 未挂载时 inject 失败）
- `frontend/src/api/backend/location.js`：移除 `useMessage()` import，`apiLocationTrackVisit` catch 块改为 `console.warn()`

#### 配置入口收口

- `frontend/src/config/publicRuntime.ts`：新增 `ASSET_BASE_URL` 常量（派生自 `import.meta.env.BASE_URL`，去除尾部斜杠）
- 7 个业务文件（RegisterView / setupCloudIntegration / AdministrativeDivisionPanel / TopBar / useSharedResourceLoader / FloatingAccountPanel / PreferencesTab）改为从 `publicRuntime` 导入 `ASSET_BASE_URL`

#### 后端安全：可观测性 + 输入校验

- `backend/api/monitor.py`：热路径（`_fanout_line` / `_LogBroadcastHandler.emit`）添加注释说明防递归；非热路径（`_ensure_broadcast_handler` handler 附加）添加 `logger.debug(exc_info=True)`
- `backend/api/location.py`：`ReverseGeocodeRequest` 添加 `ge=-180, le=180`（lng）和 `ge=-90, le=90`（lat）；`_resolve_amap_key` 和 `require_api_access_optional` 的静默 except 添加 `logger.debug`
- `backend/api/agent_chat/routes.py`：`override_base_url` 添加 `Query(max_length=500)`，`override_api_key` 添加 `Query(max_length=200)`

#### 其他

- `backend/app.py`：新增 `_read_app_version()` 从根 README 提取版本号注入 FastAPI（与前端 `__APP_VERSION__` 同源）
- `Docs/Architecture/account-system-ai-quota.md`：新增 §12「部署约束（多域名认证配置）」
- `Docs/LLM_record/26-07/26-07-25/2026-07-25-cesium-modules-migration.md`：补充缺失章节（问题分析 / 解决方案 / 性能指标 / 遗留与风险）

### V3.5.6 (2026-08-01) — Code Review 修复收尾与配置修正

> 🔧 **修正 + 收尾**：修正 Code Review 中不符合用户需求的改动（异常详情、/api/info、登录限速）；修复容器配置路径不匹配；修复游客密码不一致；清理残留 `as any` 和硬编码。

#### 修正项（回退 Code Review 中不合理的改动）

- `backend/app.py`：恢复异常详情始终返回（用户需要看到错误原因，不区分环境）
- `backend/app.py`：恢复 `/api/info` 开放访问（开源项目故意暴露 API 结构）
- `backend/api/auth/routes.py`：移除登录速率限制（用户明确要求无限次尝试）
- `backend/api/auth/verification.py`：移除 `check_login_rate_limit()` 和 `record_login_attempt()` 函数

#### Bug 修复

- `backend/docker-compose.yml`：`.env` 挂载路径从 `/app/.env` 改为 `/.env`，对齐容器内 `PROJECT_ROOT=/` 的路径解析（之前容器内读不到任何配置项）
- `frontend/src/app/RegisterView.vue`：游客密码从环境变量 `VITE_GUEST_PASSWORD` 读取，与后端 `.env` 保持一致（之前前端硬编码 `123`，后端改为 `123456`，导致 401）
- `.env` / `.env.local` / `.env.example`：新增 `VITE_GUEST_PASSWORD=123456`

#### 类型安全收尾

- `frontend/.../playerController.ts`：移除未使用参数 `e: any`，改为 `() =>`
- `frontend/.../PhysicsSystem.ts`：`undefined as any` → `null`，类型改为 `RAPIER.World | null` 等
- `frontend/.../AnimationSystem.ts`：`as any` → `as unknown as { animationRemoved: ... }` 显式事件接口

### V3.5.5 (2026-08-01) — 架构文档体系建设

> 📐 **架构可视化**：新增 3 篇系统级架构文档 + README 首页嵌入 Mermaid 分层架构图与域名映射表。

#### 新增文档

- 📐 [系统架构总览](../Architecture/system-architecture.md)：五层分层架构图（源码 → CI/CD → 部署平台 → 运行时 → 用户），五层职责说明，域名全景，数据流总结
- 📐 [CI/CD 流水线](../Architecture/cicd-pipeline.md)：五 Job 详解（Build → deploy-to-self → sync-to-main-repo → deploy-frontend-to-hf → sync-to-huggingface），部署时序图，Secrets 清单
- 📐 [部署关系与域名映射](../Architecture/deployment-relationship.md)：域名清单（前端 7 + 后端 1 + 存储 1），部署来源矩阵，前后端通信链路，平台能力对比，中国大陆访问策略

#### README 更新

- 新增「🏗️ 系统架构」章节，嵌入 Mermaid 分层架构图
- 新增域名映射表（前端入口 + 后端 API + 瓦片存储）
- 架构文档导航拆分为「系统级架构」与「功能架构」两组
- 版本号 V3.5.4 → V3.5.5

### V3.5.4 (2026-08-01) — 全量 Code Review 修复：CRITICAL + HIGH + MEDIUM + LOW 共 166 项问题

> 🛡️ **安全 + 稳定性 + 可维护性**：2026-08-01 全项目 Code Review 后分 8 个 Batch 修复 166 项问题（12 CRITICAL + 25 HIGH + 50 MEDIUM + 79 LOW），覆盖认证系统、代理系统、Markdown 渲染、SHP 解析、流体模拟、API Key 管理、前端内存泄漏、类型安全、组件拆分等。

#### Batch 1：安全加固（CRITICAL + HIGH 安全类）

- 🔒 **代理 SSRF**：`host_matches_allowlist()` 空白名单改为拒绝所有（此前误返回允许所有）
- 🔒 **异常处理**：全局异常处理器生产环境不再泄露 `error_type`/`detail`
- 🔒 **认证 Token**：移除 query string 传递方式，仅接受 Header
- 🔒 **访客密码**：硬编码改为环境变量读取（`GUEST_PASSWORD`），catalog 登记
- 🔒 **Markdown XSS**：移除 DOMPurify `onclick` 白名单，DOMPurify 失败时 fallback 到 escapeHtml
- 🔒 **原型链污染**：SHP 解析器过滤 `__proto__`/`constructor` 字段名
- 🔒 **GPU 纹理**：fluidRuntime.destroy() 修复 outputTexture 泄漏
- 🔒 **API Key**：高德 Key 移出硬编码，改为动态获取
- 🔒 **Token 存储**：localStorage → sessionStorage
- 🔒 **明文传输**：HTTP 环境发送凭证时输出安全警告
- 🔒 **SSRF via redirect 防护**：`agent_chat/upstream.py` 和 `external_proxy.py` 的 httpx 客户端改为 `follow_redirects=False`
- 🔒 **API 信息泄露修复**：`app.py` 的 `/api/info` 端点添加环境检查，仅 `APP_ENV=development` 时可用
- 🔒 **日志级别控制**：`monitor.py` 的日志级别由 `get_settings().log_level` 控制，不再硬编码 DEBUG
- 🔒 **登录速率限制**：新增 `login_attempts` 表 + `check_login_rate_limit()`/`record_login_attempt()`，同一 IP 5 分钟内最多 10 次登录尝试

详见[日志](../LLM_record/26-08/2026-08-01/2026-08-01-code-review-critical-fixes.md)

#### Batch 2：前端内存泄漏与定时器

- 🧹 **HomeView watchdogTimer 泄漏**：添加模块级 `activeWatchdogTimer` 变量，`onUnmounted` 时清理
- 🧹 **MapControlsBar 事件监听修正**：将清理逻辑从 `onMounted` 返回值移到 `onUnmounted` 钩子
- 🧹 **ChatMessageList copiedTimer 泄漏**：`onUnmounted` 清除复制提示定时器
- 🧹 **useSingularity SVG 泄漏**：`destroy()` 中移除注入的 SVG 滤镜 DOM 元素
- 🧹 **wind console.log 性能**：删除打印整个 Float32Array 的调试日志
- 🧹 **SidePanel fetch 超时**：添加 AbortController 8 秒超时保护

详见[日志](../LLM_record/26-08/2026-08-01/2026-08-01-frontend-memory-leak-fixes.md)

#### Batch 3：前端 Race Condition 与类型安全

- 🔧 **playerController waitForModelReady 双重决议防护**：变量重命名 offReady/offErr，添加 `settled` 守卫确保只 resolve/reject 一次
- 🔧 **CameraSystem springTarget 消除 as any**：弹簧阻尼循环改为分量级运算，彻底移除 8 处字符串属性访问 + as any
- 🔧 **PhysicsSystem _bottomLevel 安全访问**：定义 `TerrainProviderWithBottomLevel` 显式接口声明私有字段依赖
- 🔧 **ensureCesiumLoaded Promise 锁语义修正**：`_cesiumLoadPromise = null` 从 finally 移入 catch，明确仅失败时清空锁

详见[日志](../LLM_record/26-08/2026-08-01/2026-08-01-race-condition-type-safety.md)

#### Batch 4：后端输入校验与边界

- 🔒 **sqlite_recovery 路径遍历防护**：`recover_sqlite_database` 新增 `allowed_base_dir` 参数，校验 `db_path` 位于允许目录内
- 🔒 **location IP 输入验证**：`ip-locate` 接口使用 `ipaddress.ip_address()` 校验 IP 格式，非法格式返回 400
- 🔒 **确认邮件服务/验证码/CORS 安全**：email_service subject 使用固定映射无注入风险；verification 使用 secrets 模块 + 频率限制；CORS 已配置驱动

详见[日志](../LLM_record/26-08/2026-08-01/2026-08-01-backend-input-validation.md)

#### Batch 5：前端类型安全（as any 清理）

- 🔧 **CompassManager**：`viewResolutionKey` 类型改为 `EventsKey`，定义 `VectorLayerWithTogetherStyle` 接口
- 🔧 **useCompassStore**：标准类型访问 + `DeviceOrientationEvent.requestPermission` 显式转换
- 🔧 **layerTreeBuilder**：移除 `toLayerNode` 返回值上的冗余 `as any`
- 🔧 **decompressor**：定义 `JsZipEntry` 接口，`isBlobLike` 返回 `input is Blob`
- 🔧 **tileLifecycle**：定义 `TileSourceWithInternals` 接口替代 `as any`
- 🔧 **driveXmlParser**：全局声明 `TiandituMapApi` 接口 + `Window.T` 类型
- 🔧 **useErrorHandler**：定义 `QuotaError extends Error` 接口
- 🔧 **useUserPreferencesStore/useAuthStore**：`(result as any).data` 改为 `(result as { data: unknown }).data`

详见[日志](../LLM_record/26-08/2026-08-01/2026-08-01-frontend-type-safety.md)

#### Batch 6：死代码清理 + 杂项 LOW

- 🧹 **HomeView.vue**：移除废弃的 `currentNewsIndex` 变量
- 🧹 **CompassControlPanel.vue**：移除已完成的 `// TODO:√` 注释块
- 🧹 **useMapSearchAndCoordinateInput.js**：移除 67 行注释掉的废弃函数旧版本
- 🧹 **feng-shui-compass-svg.vue**：移除 65 行注释掉的废弃缓存函数

详见[日志](../LLM_record/26-08/2026-08-01/2026-08-01-dead-code-cleanup.md)

#### Batch 7：剩余 MEDIUM 收尾

- 🔧 **basemapConfig.ts**：第三方 Token 统一收口至 `publicRuntime`（消除散落 `import.meta.env` 读取 + 硬编码 token 字符串），所有 Mapbox/MapTiler/GeoVisEarth URL 改用模板变量
- 🔧 **agent_chat/routes.py**：`preferred_model` 注入防护 — 后端校验用户偏好模型在可用模型列表内，不在列表则 400
- 🔧 **external_proxy.py**：`/ipapi/country` 端点添加 `ipaddress.ip_address()` 输入校验
- 🔧 **useMapSwipeTest.ts**：所有 console.log/warn 添加 `if (import.meta.env.DEV)` 门禁
- 🔧 **CesiumContainer.vue**：boot 路径 `console.warn` 添加 DEV 门禁
- 🔧 **ChatPanelContent.vue**：静默 catch 补充注释说明 Markdown 加载失败已有纯文本兜底

详见[日志](../LLM_record/26-08/2026-08-01/2026-08-01-batch8-final-cleanup.md)

#### Batch 8：代码审查 Bug 修复

- 🐛 **wind/index.mjs**：`lowFrameRate` 事件监听中的 `console.warn` 添加 `if (import.meta.env.DEV)` 门禁，删除 `console.log(result)` 打印整个 Float32Array
- 🐛 **api/backend/client.js**：恢复同步 useMessage 导入（修复首次 API 错误 toast 丢失 — 异步动态导入导致竞态，首个 API 错误无法提示用户）
- 🐛 **PhysicsSystem.ts**：移除死代码 `_assertWorld()` 方法
- 🐛 **useCesiumLayers.js**：恢复地形自动切换（修复 OSM Buildings 开启后地形不自动切换的功能降级）
- 🐛 **useShallowWater.js**：animate 循环 catch 块内 `pause()` 添加 try/catch 保护
- 🐛 **locationSearch.js**：天地图搜索恢复原生 `fetch()`（后端无对应代理路由，天地图 API 支持 CORS，原始方案正确）

详见[日志](../LLM_record/26-08/2026-08-01/2026-08-01-code-review-bug-fixes.md)

---

### V3.5.3 (2026-08-01) — 自定义瓦片底图简化：移除 normBase 动态上下文注入

> 🧹 **代码清理**：将 `local_tiles` 从动态 `normBase` 上下文注入改为标准静态 URL 图层，清理 8 个文件的冗余代码。

- 🔗 **静态 URL 化**：`sourceDescriptors.ts` 移除 `needsContext: ['normBase']`，直接使用 `https://tiles.negiao.cc.cd/tiles/{z}/{x}/{y}.png`
- 🏭 **工厂签名简化**：`createLayerConfigs()` 移除 `normBase` 参数，`LayerFactoryContext` 类型清理
- 🗑️ **死代码删除**：`MapContainer.vue` 移除 `BASE_URL`/`NORM_BASE` 常量定义
- 🔄 **调用链对齐**：`useBasemapSwipe.js`、`useRuntimeMapTokenPool.js`、`MapDownloader.vue` 全部清理传参
- 🎛️ **卷帘恢复**：`ControlsPanel.vue` 移除对 `local_tiles_preset` 的特殊排除，现支持卷帘对比
- 📄 **完整记录**：[2026-08-01 自定义瓦片底图简化日志](../LLM_record/26-08/2026-08-01/2026-08-01-simplify-local-tiles.md)

---
### V3.5.2 (2026-07-31) — HF 挂载 SQLite 保守恢复、备份与维护审计

> 🛡️ **数据库可靠性**：针对 Hugging Face Space 重启及 Bucket/NFS/FUSE 网络挂载下 SQLite WAL/SHM 锁与同步风险，重写鉴权库损坏处理流程；原损坏数据始终先归档保留，逻辑恢复失败后以经过校验的空 schema 降级运行，避免整个 auth 子系统持续返回 500。

- 🔍 **只读检测**：使用只读 URI 执行 `PRAGMA quick_check(1)`，避免检测阶段切换 journal mode、创建新库或修改损坏源文件
- 📦 **时间戳损坏备份**：首次发现损坏即按 UTC 时间创建恢复目录，完整复制主库、`-wal`、`-shm`、`-journal`，记录 SHA256、源文件 mtime、检测/恢复时间、错误和人工恢复说明
- 🧰 **容器本地重建**：把备份副本复制到 `TemporaryDirectory`，优先执行 `sqlite3 source.db .dump`，只把独立事务行 `ROLLBACK;` 清理为 `COMMIT;` 后导入全新候选库；失败时再尝试 `.recover --ignore-freelist`
- ✅ **分层校验**：候选库依次检查 `quick_check`、`integrity_check`、外键、必需表、必需列和行数，并在激活前导出经验证的二进制备份与 SQL 备份
- 🔄 **安全激活与回滚**：候选库先复制到挂载目录 staging 文件并复检，再校验在线源文件指纹未变化，最后 `os.replace` 激活；激活后验证失败会恢复原始备份 bundle
- 🛟 **空库降级兜底**：`.dump`/`.recover` 均失败时，只在时间戳损坏 bundle 已成功落盘的前提下创建完整空 schema 候选库；校验、备份并原子激活后以 `recovery_degraded_empty` 记录事件，使 auth 接口保持可用，原损坏库仍可人工修复
- 🧾 **维护审计**：新增 `database_maintenance_events` 表与原子 JSON manifest，同步记录损坏日期、恢复起止时间、恢复方法、校验结果、备份路径、恢复统计和错误信息
- ⚙️ **网络挂载策略**：默认 `journal_mode=DELETE`、`synchronous=FULL`、`busy_timeout=15000`、`foreign_keys=ON`；新增并登记 `AUTH_DB_JOURNAL_MODE`，删除 schema 初始化阶段强制 WAL 的逻辑
- 🐳 **运行环境**：Docker 镜像安装 `sqlite3` CLI，确保线上可执行与本地成功流程一致的 `.dump`/重建操作
- 🧪 **回归覆盖**：`test_sqlite_recovery.py` 覆盖 CRLF SQL 清理、SQL 文本防误替换、事件 UPSERT/manifest 同步、成功恢复、失败保源、备份失败记录、激活失败回滚与安全空库降级
- 📄 **完整记录**：[2026-07-31 V3.5.2 SQLite 恢复维护日志](../LLM_record/26-07/2026-07-31/2026-07-31-v352-sqlite-recovery.md)

---
### V3.5.1 (2026-07-30) — GIS 拖拽导入 Composable 提取 + 2D 地图整图拖拽覆盖层

> 🖱️ **交互增强**：将 TOCPanel 内联拖拽逻辑提取为独立 `useGisDropZone` composable，并在 MapContainer 新增整图拖拽覆盖层，用户拖拽文件到 2D 地图任意位置均可触发导入。

- 📦 **新增 `gisUploadPayload.ts`**：从 `useGisLoader.ts` 提取 `createUploadPayloadsFromFiles`、`createUploadPayloadFromFolder`、`createUploadPayloadFromEntries` 三个载荷构建函数 + `GisDispatchInput` 类型，成为独立 SSOT
- 🆕 **新增 `useGisDropZone.ts`**：通用 GIS 文件拖拽 composable，封装 `isDragging` 状态 + 四事件处理器（dragEnter/Over/Leave/Drop）+ `hasFileItems` 三重检测（items.kind / types / files.length），避免非文件拖拽误触发
- 🗺️ **MapContainer 覆盖层**：全屏 overlay（`backdrop-filter` 模糊 + 虚线边框 + SVG 上传图标 + i18n 提示），`gis-upload-dragging` class 触发时 `filter: saturate(0.8)` 视觉反馈
- 🧹 **TOCPanel 精简**：删除 ~40 行内联拖拽处理函数，改用 `useGisDropZone` composable，净减 ~30 行
- 🔗 **HomeView 事件链路**：`@upload-data="handleUploadData"` 同时绑定到 MapContainer 和 CesiumToolPanel
- 🌐 **i18n 新增**：`layer.dropToMap`（中："释放文件，导入到二维地图" / 英："Release to import into the 2D map"）
- 📄 **新增 Demo**：`Docs/Demo/submergeAnalysis.html`（淹没分析独立演示页，Vue 3 + Cesium CDN，532 行）
- 📋 **日志**：详见[日志](../LLM_record/26-07/2026-07-30/2026-07-30-gis-dropzone-composable.md)

### V3.5.0 (2026-07-29) — 前端 domains 架构重构完成（Phase 1~9）

> 🏗️ **架构级大版本**：前端 `src/` 从扁平 `components/`、`composables/`、`stores/`、`services/`、`utils/`、`constants/` 结构迁移至领域驱动三域架构（`domains/ol/`、`domains/cesium/`、`domains/common/`）。

- 📦 **迁移规模**：~160 个文件从旧路径迁入 `domains/` 三域，消费方全量改用 `@ol/`、`@cesium-domain/`、`@common/` alias
- 🗂️ **领域拆分**：
  - `domains/ol/`（OpenLayers 2D）：地图核心、底图、图层、绘制、测量、空间分析、路由、搜索、瓦片源
  - `domains/cesium/`（Cesium 3D）：3D 容器、地形、大气、风场、流体模拟、人物控制器、数据导入
  - `domains/common/`（跨引擎公共）：Chat、天气、罗盘、用户中心、图层树、数据导入、地图视图、Shell、国际化
- ⚙️ **vite.config.js**：补齐 `@domains`、`@ol`、`@cesium-domain`、`@common` 4 个 alias 条目
- 🧹 **旧路径清理**：`components/`（除 Routing/Search 外）、`composables/`、`stores/` 子目录、`utils/` 子目录、`constants/` 子目录、`services/` 子目录均清空删除
- 🔧 **构建验证**：`✓ built in 23.16s, 3763 modules transformed`
- 📋 **子任务日志**：
  - Phase 9 收尾（Routing/Search/views 迁移 + 结构树重建）：[日志](../LLM_record/26-07/2026-07-29/2026-07-29-v3500-phase9-final-cleanup.md)
  - Task 1（composables/map → ol）：[日志](../LLM_record/26-07/2026-07-29/2026-07-29-v3490-frontend-domains-phase1-2.md)
  - Task 2（Layer/ControlsPanel）：[日志](../LLM_record/26-07/2026-07-29/2026-07-29-v3497-task2-layer-controls-panel-migration.md)
  - Task 3（Chat/Weather/Compass/UserCenter）：[日志](../LLM_record/26-07/2026-07-29/2026-07-29-task3-common-domain-migration.md)
  - Task 4（composables 横切）：[日志](../LLM_record/26-07/2026-07-29/2026-07-29-v3498-task4-composables-reorganize.md)
  - Task 5（stores/services/utils/constants）：[日志](../LLM_record/26-07/2026-07-29/2026-07-29-task5-stores-services-utils-constants.md)

### V3.4.99 (2026-07-29) — 前端 domains 架构 Task 5：stores + services + utils + constants 整理

- 📦 **stores 迁移（14 文件）**：`useAttrStore`、`useLayerStore`、`useFeatureStyleStore` 等迁入 `domains/ol/stores/`；`useWeatherStore` 迁入 `domains/common/weather/stores/`；`useAuthStore`、`useUserPreferencesStore` 迁入 `domains/common/user/stores/`；`useAppStore`、`useThemeStore` 迁入 `domains/common/app/stores/`；`useUrlParamStore` 迁入 `domains/common/url-state/stores/`；`useTOCStore` 迁入 `domains/common/layer-tree/stores/`；`useCompassStore` 迁入 `domains/common/compass/stores/`；barrel `stores/index.ts` 改用 `@ol/stores/`、`@common/*/stores/` alias。
- 🔧 **services 迁移（13 文件）**：`auth.ts` 迁入 `domains/common/user/services/`；`userLocationContext.ts`、`userPositionCache.ts` 迁入 `domains/common/map-view/services/`；`CompassManager.ts` 迁入 `domains/common/compass/services/`；其余 services 按域归类。
- 🧩 **utils 迁移（28 文件）**：`coordinateFormatter.ts`、`units.js` 迁入 `domains/common/map-view/`；`pathUtils.ts`、`normalize.ts`、`labelValidator.ts`、`abortManager.ts` 迁入 `domains/common/utils/`；`textDecoder.ts`、`loading.ts` 迁入 `domains/common/` 子目录；`crypto.ts` 迁入 `domains/common/url-state/`；`amapRectangle.ts`、`coordinateInputHandler.ts` 迁入 `domains/ol/utils/`；biz barrel 统一。
- 🎨 **constants 迁移（5 文件）**：`mapStyles.ts` 迁入 `domains/ol/constants/`；basemap constants 迁入 `domains/ol/basemap/constants/`；barrel `constants/index.js` 改用 `@ol/` alias。
- 🔗 **消费方 alias 更新（30+ 文件）**：`App.vue`、`router/index.js`、`views/RegisterView.vue`、`views/OAuthCallbackView.vue`、`domains/common/shell/MagicCursor.vue`、`router/lazyHomeViewLoader.js` 等全量改用 `@ol/`、`@common/` alias。
- ⚙️ **vite.config.js 关键修复**：补齐 `@domains`、`@ol`、`@cesium-domain`、`@common` 4 个 alias 条目（此前仅 `@` 与 `cesium` 在 vite 中生效，IDE 用的 jsconfig alias 不影响构建）。
- 🧹 **旧目录清理**：`utils/gis/`、`utils/io/`、`utils/biz/`、`utils/echarts/`、`utils/geo/`、`utils/map/`、`utils/ui/`、`utils/url/`、`utils/weather/` 清空删除。
- 📋 **日志**：详见[日志](../LLM_record/26-07/2026-07-29/2026-07-29-task5-stores-services-utils-constants.md)

### V3.4.98 (2026-07-29) — 前端 domains 架构 Task 4：composables 横切整理

- 📦 **Chat composables 迁移（5 文件）**：`chatIntentFallback.js`、`useAgentMapContext.js`、`useChatAgentConfig.js`、`useChatSession.js`、`useAgentConfig.js` → `domains/common/chat/composables/`
- 🌤️ **Weather composables 迁移（2 文件）**：`useWeatherCharts.js`、`useWeatherData.js` → `domains/common/weather/composables/`
- 🔐 **Auth composable 迁移（1 文件）**：`useAuthIdentity.js` → `domains/common/user/composables/`
- ✨ **Magic composables 迁移（6 文件）**：`useDelaunay.js`、`useFluid.js`、`useGravity.js`、`useRingExplosion.js`、`useSingularity.js`、`useWave.js` → `domains/common/components/Magic/`
- 🐚 **Shell/Utils/App composables 迁移（7 文件）**：`useMessage.js` → `domains/common/shell/`，`useMessageIslandMotion.js` → `domains/common/shell/`，`useLocale.js` → `domains/common/app/`，`useMarkdownRenderer.js` → `domains/common/utils/`，`useErrorHandler.ts` → `domains/common/utils/`，`useUserLocation.js` → `domains/common/map-view/`
- 📥 **Data Import composables 迁移（4 文件）**：`useSharedResourceLoader.ts` → `domains/common/data-import/`，`useKmzLoader.js` → `domains/common/data-import/`，`useGisLoader.ts` → `domains/common/data-import/`，`useLayerDataImport.js` 内部引用更新
- 🗺️ **OL composables 迁移（5 文件）**：`useManagedLayerRegistry.js`、`useUserLayerActions.js` → `domains/ol/layer/composables/`，`useStyleEditor.js` → `domains/ol/layer/style/`，`useMapSwipe.ts` → `domains/ol/composables/`，`useTileSourceFactory.ts` → `domains/ol/composables/`
- 🔗 **消费方 import 更新（~150 处）**：useMessage（34 文件）、useLocale（55 文件）由子 Agent 批量处理；其余 ~20 文件手动更新
- 🧹 **旧路径清理**：`composables/` 目录（根 + 子目录）完全删除
- 🔧 **构建错误修复**：修复 Tasks 1-3 遗留的相对路径问题（biz/index.js、useGisLoader.ts、useLayerDataImport.js、useWeatherData.js 等）
- 📋 **日志**：详见[日志](../LLM_record/26-07/2026-07-29/2026-07-29-v3498-task4-composables-reorganize.md)

### V3.4.97 (2026-07-29) — 前端 domains 架构 Task 2：Layer/ControlsPanel 组件迁移

- 📦 **Layer 组件迁移（4 文件）**：`TOCPanel.vue`、`LayerPanel.vue` → `domains/common/layer-tree/components/`；`LayerControlPanel.vue`、`AttributeTable.vue` → `domains/ol/layer/components/`
- 🎛️ **ControlsPanel 组件迁移（7 文件）**：`ControlsPanel.vue`、`DrawPanel.vue`、`MeasurePanel.vue`、`SpatialAnalysisPanel.vue`、`LogMonitor.vue`、`AdministrativeDivisionPanel.vue`、`AdministrativeDivisionTreeNode.vue` → `domains/ol/components/`
- 🔗 **消费方 alias 更新**：`SidePanel.vue`、`HomeView.vue`、`MapContainer.vue` 改用 `@common/`、`@ol/` alias
- 🧹 **旧路径清理**：`components/Layer/`、`components/ControlsPanel/` 已清空删除
- 📋 **日志**：详见[日志](../LLM_record/26-07/2026-07-29/2026-07-29-v3497-task2-layer-controls-panel-migration.md)

### V3.4.96 (2026-07-29) — 前端 domains 架构 Phase 9：旧路径清理

- 🗑️ **删除已迁移旧目录**：`components/Shell/`（7 文件）、`components/Common/ExtentPicker.vue`、`components/Map/`（5 文件）、`views/HomeView.vue` + `views/home/`（5 文件）、`composables/tileSource/`（7 文件）均已迁入 domains/，旧路径无外部引用后删除。
- 🔗 **消费方 alias 收敛**：`App.vue`、`router/lazyHomeViewLoader.js`、`composables/useMessage.js`、`components/Map/MapDownloader.vue`、`components/ControlsPanel/SpatialAnalysisPanel.vue` 改用 `@common/` alias。
- 📜 **结构树同步**：`frontend-structure.md` 完全重写，删除重复内容、过期 `components/Cesium/` 段落，对齐磁盘实际状态（401/401 ✅）。
- ⚠️ **版本号顺延**：V3.4.95 已被 Agent 占用（Phase 8 utils/gis 下沉），本次顺延至 V3.4.96。
- 📋 **日志**：详见[日志](../LLM_record/26-07/2026-07-29/2026-07-29-v3496-frontend-domains-phase9.md)

### V3.4.95 (2026-07-29) — 前端 domains 架构 Phase 8（续）：utils/gis/ 剩余文件下沉

- 📦 **GIS 工具下沉**：`utils/gis/decompressor.ts`、`crs-engine.ts`、`crsAware.js`、`dataDispatcher.js`、`decompressFile.js`、`loadJsZip.ts`、`batchProcessor.js`、`archiveProcessor.js`、`shpPacketBuilder.js` 迁移至 `domains/common/data-import/`。
- ⏳ **延迟加载下沉**：`deferredGisAssets.js`、`deferredGisWarmupLauncher.js`、`mapRuntimeDeps.js` 迁移至 `domains/common/data-import/`。
- 🔀 **消费方 import 更新**：`utils/io/index.js`、`utils/geo/index.js`、`composables/useGisLoader.ts`、`domains/common/data-import/parsers/shpParser.ts`、`views/RegisterView.vue` 改用 `@common/data-import/` alias。
- ⚠️ **版本号顺延**：V3.4.94 已被 Agent A 占用（Cesium 域 stores/utils/constants 下沉），本次顺延至 V3.4.95。
- 📜 **结构树同步**：`frontend-structure.md` 更新为新领域树。详见[日志](../LLM_record/26-07/2026-07-29/2026-07-29-v3495-frontend-domains-phase8-utils.md)

### V3.4.94 (2026-07-29) — 前端 domains 架构 Phase 8：Cesium 域 stores/utils/constants 下沉

- 🏗️ **Cesium stores**：`cesiumLayers.ts`、`cesiumLayerNodeBuilder.ts` 从 `stores/layer/` 迁入 `domains/cesium/stores/`。
- 📦 **Cesium utils**：`cesiumFxRuntime.js` 从 `utils/echarts/` 迁入 `domains/cesium/utils/`。
- 📦 **Cesium constants**：`cesiumProviderFactory.ts` 从 `constants/basemap/` 迁入 `domains/cesium/constants/`。
- 📜 **结构树同步**：`frontend-structure.md` 更新。详见[日志](../LLM_record/26-07/2026-07-29/2026-07-29-v3494-frontend-domains-phase8.md)

### V3.4.93 (2026-07-29) — 前端 domains 架构 Phase 7：Data Import / GIS IO 拆分

- 📦 **通用解析器下沉**：`utils/gis/parsers/`（kmlParser、kmlStyleParser、shpParser、dbfParser、tifLoader、amapAoiParser、universalAmapParser）迁移至 `domains/common/data-import/parsers/`。
- 🔧 **CRS 工具下沉**：`utils/coordTransform.js`、`utils/crsUtils.js` 迁移至 `domains/common/data-import/crs/`。
- 🗂️ **Data Import composables 下沉**：`composables/dataImport/`（index.js、vectorUtils.js、rasterUtils.js、webglRasterRenderer.js）迁移至 `domains/common/data-import/`。
- 📥 **OL 数据导入下沉**：`composables/useLayerDataImport.js` 迁移至 `domains/ol/data-import/composables/`。
- 🔀 **消费方 import 更新**：`utils/geo/index.js`、`utils/gis/crsAware.js`、`utils/io/index.js`、`composables/map/features/useDeferredUserLayerApis.js`、`api/map.js`、`api/backend/location.js`、`api/geocoding.js`、`api/locationSearch.js`、`composables/useUserLocation.js`、`services/DistrictManager.ts`、`domains/ol/components/MapContainer.vue`、`domains/cesium/composables/dataImport/loaders/kmlLoader.js` 改用 `@common/data-import/` alias。
- 📜 **结构树同步**：`frontend-structure.md` 更新为新领域树。详见[日志](../LLM_record/26-07/2026-07-29/2026-07-29-v3493-frontend-domains-phase7.md)

### V3.4.92 (2026-07-29) — 前端 domains 架构 Phase 6：Layer/TOC 拆分

- 🏗️ **layer-tree 领域**：新增 `domains/common/layer-tree/`，迁入图层树协议 / 工厂 / 菜单 / 动作 / 导出 / 选择管理器。
- 📦 **TOC 组件下沉**：`TOCTreeItem.vue`、`SharedResourceTreeItem.vue`、`LayerPropertiesDialog.vue` 进 `domains/common/layer-tree/components/`。
- 📜 **结构树同步**：`frontend-structure.md` 更新。详见[日志](../LLM_record/26-07/2026-07-29/2026-07-29-v3492-frontend-domains-phase6.md)

### V3.4.91 (2026-07-29) — 前端 domains 架构 Phase 3：Cesium modules/vendors 迁移

- 🌲 **TOC UI/协议/菜单迁入 common**：将 `components/Layer/TOCTreeItem.vue`、`LayerPropertiesDialog.vue`、`SharedResourceTreeItem.vue` 与 `composables/map/toc/` 下的 protocol/factory/actions/menu 全部迁移至 `domains/common/layer-tree/`，通过 `domains/common/index.js` barrel re-export。
- 🔀 **Cesium TOC 动作分流器下沉**：`cesiumTocActions.js` 迁移至 `domains/cesium/layers/toc-adapters/`，内部 import 改用 `@/` alias。
- 📦 **消费方 import 更新**：`TOCPanel.vue`、`LayerPanel.vue`、`layerExportService.js` 改用 `@common/layer-tree` 与 `@cesium-domain/layers/toc-adapters/cesiumTocActions` alias；`composables/map/index.js` 移除已迁移 toc 模块 re-export。
- 📜 **结构树同步**：`frontend-structure.md` 更新为新领域树。详见[日志](../LLM_record/26-07/2026-07-29/2026-07-29-v3492-frontend-domains-phase6.md)

### V3.4.98 (2026-07-29) — 前端 domains 架构 Phase 4/5：Common Shell/Home + OL 地图核心迁移

- 🏠 **Common Shell/Home 迁移**：将 `views/HomeView.vue`、`views/home/*`、`components/Shell/*`、`components/Common/*` 迁移至 `domains/common/app/`、`domains/common/shell/`、`domains/common/components/`，并更新 `router/lazyHomeViewLoader.js`、`App.vue`、`useMessage.js`、`SpatialAnalysisPanel.vue`、`MapDownloader.vue` 的 import。
- 🗺️ **OL 地图核心迁移**：将 `components/Map/*`、`composables/map/basemapSystem.js`、`composables/map/features/useBasemap*.js`、`useBasemapResilience.js`、`useDrawMeasure.js`、`drawingToolRegistry.js`、`drawingGeometryUtils.js`、`useRouteRendering.js`、`routeService.js`、`useSpatialAnalysis.js`、`useStartup*.js`、`useBasemapUrlMapping.js`、`useMapViewUrlState.js`、`composables/tileSource/*`、`utils/map/*`、`basemapLayerFactory.js` 迁移至 `domains/ol/` 下对应子目录，并更新 `MapContainer.vue` 等文件的 import。
- 📜 **结构树同步**：`frontend-structure.md` 更新为新领域树。详见[日志](../LLM_record/26-07/2026-07-29/2026-07-29-v3491-frontend-domains-phase4-5.md)

### V3.4.90 (2026-07-29) — 前端 domains 架构 Phase 1/2：Cesium 入口下沉至领域根目录

- 🏗️ **domains 骨架**：新增 `frontend/src/domains/ol`、`domains/cesium`、`domains/common` 三领域根目录，配置 `@domains`、`@ol`、`@cesium-domain`、`@common` 路径别名。
- 📦 **Cesium 第一批迁移**：将 `CesiumContainer.vue`、`CesiumToolPanel.vue`、`CesiumAdvancedEffects.vue`、`CesiumDataImportDialog.vue`、`LilGuiControls.vue`、原 `composables/`、原 `terrain/` 迁移至 `domains/cesium/components`、`domains/cesium/composables`、`domains/cesium/providers/terrain`，并更新相关 import。
- 📜 **结构树同步**：`frontend-structure.md` 更新为新领域树。详见[日志](../LLM_record/26-07/2026-07-29/2026-07-29-v3490-frontend-domains-phase1-2.md)

### V3.4.89 (2026-07-28) — Cesium/流体 toast + 下载 store lastError i18n

- 🌐 **cesium.toast / fluidToast**：导航选点、底图地形、token 重试/耗尽、流体创建/洪水/清除 zh/en。
- 📥 **mapDownload 校验键**：`useDownloadStore` 抛 `mapDownload.err*` / `msg*`；`MapDownloader` `resolveStoreText` 展示。
- 📜 **Force**：L1 非密 `.env` 可改须 catalog/example 同步；L3 绝密仍禁。详见[日志](../LLM_record/26-07/2026-07-28/2026-07-28-v3489-cesium-fluid-download-i18n.md)

### V3.4.88 (2026-07-28) — useAgentConfig + ApiKeysManagementPanel i18n

- 🌐 **admin agent 校验/toast**：Extra Body / 必填 / 超时 / tokens / model 列表 / 额度 / 保存与重置 zh/en。
- 🔑 **apiKeys 扩展**：Cesium、备用池、Agent 参数区、默认 AI、安全提示与 CRUD toast。
- 🧰 **接线**：`useAgentConfig` `translate`；`ApiKeysManagementPanel` 全量 `t()`。详见[日志](../LLM_record/26-07/2026-07-28/2026-07-28-v3488-agent-apikeys-i18n.md)

### V3.4.87 (2026-07-28) — AttributeTable / MapControlsBar / AOI 弹窗可见 UI i18n

- 🌐 **attrTable / mapControls 键**：属性表标题/工具栏/字段面板/空态/页脚；坐标条编辑/复制/格式/复位 zh/en 对齐。
- 🧰 **AttributeTable + MapControlsBar**：`useLocale`；可见 UI 与 toast 全量 `t()`。
- 🗺️ **AmapAoiInjectDialog**：模板与抓取/粘贴 toast 接入 `layer.aoi*`（含 fetch/paste 扩展键）。详见[日志](../LLM_record/26-07/2026-07-28/2026-07-28-v3487-attrtable-mapcontrols-aoi-i18n.md)

### V3.4.86 (2026-07-28) — CesiumToolPanel + 模块配置全量中英文 i18n

- 🌐 **cesium 键扩展**：壳层 UI / status / materials / 九大 module.* zh/en 叶 349 对齐。
- 🧰 **CesiumToolPanel**：`useLocale`；Tab/底图数据/材质/空态全量 `t('cesium.*')`。
- 🧩 **toolModules 工厂**：scene/atmosphere/cloud/tools/wind/fluid/shallowWater/player/analysis 的 title·label·tooltip·status 走 `translate`；`useCesiumToolModules` 订阅 `language` 重建。详见[日志](../LLM_record/26-07/2026-07-28/2026-07-28-v3486-cesium-toolpanel-i18n.md)

### V3.4.85 (2026-07-28) — Admin 控制台 + Chat 导出空态 i18n

- 🌐 **admin 缺键**：`unknownError` / JSON 解析 / 无定位键删除 / 空表 / 插入示例 / basemap 选项等 zh/en 对齐。
- 🧰 **AdminControlPanel**：`useLocale`；模板与 CRUD toast 全量 `t('admin.*')`。
- 💬 **Chat 导出**：空对话 `chat.exportEmpty`；下载名 `chat.exportFilename`。详见[日志](../LLM_record/26-07/2026-07-28/2026-07-28-v3485-admin-chat-i18n.md)

### V3.4.84 (2026-07-28) — ExtentPicker / 404 / HomeView 可见 UI i18n

- 🌐 **Vue UI 优先**：`ExtentPicker` 框选按钮与提示、`NotFoundView` 文案、`HomeView` 属性面板与地图/分析 toast 接入 `extent.*` / `notFound.*` / `home.*`。
- 📦 **full pack 对齐**：zh/en 叶节点一致；法律长文（服务条款/隐私）本刀不纳入。详见[日志](../LLM_record/26-07/2026-07-28/2026-07-28-v3484-extent-notfound-home-i18n.md)

### V3.4.83 (2026-07-28) — 坐标输入 / p 参数校验错误 i18n

- 🌐 **layer 校验键**：经纬度空值/数字/范围/标准化、p 必填 zh/en 对齐；解码失败复用 `pDecodeFailed`。
- 🔧 **工具层 t()**：`coordinateInputHandler` / `usePositionCodeTool` 错误文案 `translate`；TOC 透传无需再改。详见[日志](../LLM_record/26-07/2026-07-28/2026-07-28-v3483-coord-p-validation-i18n.md)

### V3.4.82 (2026-07-28) — TOCPanel 坐标 / 地理编码 / 共享资源 toast i18n

- 🌐 **layer toast 键**：坐标复制、弹窗拦截、AOI 粘贴、p 解码、地理编码、超大文件、共享资源扫描/加载 zh/en 对齐。
- 🧰 **TOCPanel 脚本**：上述路径 `message.*` / 表单错误一律 `t('layer.*')`；feature properties 中文键保持数据 SSOT。详见[日志](../LLM_record/26-07/2026-07-28/2026-07-28-v3482-tocpanel-toast-i18n.md)

### V3.4.81 (2026-07-28) — Weather 看板消息 / 图表 / API 中英文 i18n

- 🌐 **weather 键扩展**：雨情卡片、查询失败、ECharts 系列/风力单位、`weekdays` zh/en 对齐。
- 🔌 **api + composable**：`getWeather` toast、`useWeatherData` 校验/雨情、`useWeatherCharts` 图例与 tooltip 全量 `t()`。
- 📅 **formatWeekLabel**：优先 `weather.weekdays.*`。详见[日志](../LLM_record/26-07/2026-07-28/2026-07-28-v3481-weather-board-i18n.md)

### V3.4.80 (2026-07-28) — Bus / Driving 规划面板全量中英文 i18n

- 🌐 **routing 键扩展**：候选提示 / 无分段 / Token·网络错误 / `busNoPlan`·`busPlanFailed`·`transitMode` 等 zh/en 对齐。
- 🚌 **BusPlannerPanel**：模板与错误全量 `t()`；步行/公交 mode 修正；空方案与 catch 语义键分离。
- 🚗 **DrivingPlannerPanel**：策略/时长/调试/失败兜底全量 `t()`；Loading 沿用 `loading.drivingRoute`。详见[日志](../LLM_record/26-07/2026-07-28/2026-07-28-v3480-routing-panel-i18n.md)

### V3.4.79 (2026-07-28) — showLoading 全链路中英文 i18n

- 🌐 **core `loading.*`**：鉴权 / 地图引擎 / Cesium / GIS 导入 / 流体高度 / 公交驾车规划文案进 core，路由守卫首屏可用。
- 🔗 **调用点统一 t()**：`router`、`HomeView`、`CesiumContainer`、`FluidSimulationPanel`、`Driving/BusPlannerPanel`。详见[日志](../LLM_record/26-07/2026-07-28/2026-07-28-v3479-showloading-i18n.md)

### V3.4.78 (2026-07-28) — 语言 dirty 清除 + Message / GlobalLoading 首屏 i18n

- 🧹 **language 退出 dirty**：偏好「界面语言」即时 SSOT，不参与未保存标记与批量保存；描述文案改为无需点保存。
- 🌐 **Message.vue**：toast 标题 / 关闭 aria / 队列提示接入 `message.*`（core 首屏）。
- ⏳ **GlobalLoading.vue**：默认主/副文案 `common.loadingPleaseWait` / `loadingHard`。详见[日志](../LLM_record/26-07/2026-07-28/2026-07-28-v3478-language-dirty-message-loading-i18n.md)

### V3.4.77 (2026-07-28) — SidePanel / HomeView 侧栏中英文 i18n

- 🌐 **侧栏占位与折叠**：`HomeView` 占位 `common.expand`；`SidePanel` 折叠 title 读 `shell.expandPanel` / `collapsePanel`。
- 📰 **新闻区全量 i18n**：平台 chip、`newsSubtitle` / loading / empty / footer；`platforms` 补 GitHub/HN/V2EX/StackOverflow。
- 🏷️ **activeFeature / 加载态**：默认新闻/天气/地图视图与懒加载失败 toast 走 `shell.*`。详见[日志](../LLM_record/26-07/2026-07-28/2026-07-28-v3477-sidepanel-homeview-i18n.md)

### V3.4.76 (2026-07-28) — 全局语言开关 SSOT（注册页 ↔ 偏好页）

- 🌐 **本机语言 SSOT**：`webgis_pref_language` 优先于完整偏好缓存与远端默认 `zh-CN`；`loadPreferences` 合并时保留本机，并在登录后静默回写远端。
- 🔗 **统一入口**：`setLanguagePreference` 供注册页与账号中心偏好共用；`setLocaleLanguage` 同步完整缓存中的 `language`。
- 🩹 **修复**：注册页切英文后进首页被 bootstrap/远端默认冲回中文。详见[日志](../LLM_record/26-07/2026-07-28/2026-07-28-v3476-global-language-ssot.md)

### V3.4.75 (2026-07-28) — Draw / Measure / Spatial 子面板中英文 i18n

- 🌐 **三子面板全量 i18n**：`DrawPanel` / `MeasurePanel` / `SpatialAnalysisPanel` 标题、工具、参数、操作与结果 toast 接入 `draw.*` / `measure.*` / `spatial.*`。
- 📦 **spatial 键补齐**：`modes`（交集/并集/差集）与各算子 `*Submitted`、`fishnetWithCenter`、`squareLabel` / `hexLabel`。
- 🧹 **hints 归位**：`draw.hints` 误放的测距/测面提示迁至 `measure.hints` 唯一来源。详见[日志](../LLM_record/26-07/2026-07-28/2026-07-28-v3475-draw-measure-spatial-i18n.md)

### V3.4.74 (2026-07-28) — i18n 二轮 CR 残留修复

- 🔗 **force/inflight join**：`loadLocaleMessages(force)` 同语言先 await 进行中的加载，再真正重载，避免双 task 竞态。
- 🔤 **空串合法文案**：`getMessage` 改 `!== undefined`，`''` 不再被当缺失回退。
- 🌐 **昵称校验 i18n**：`validateDisplayName` 返回 `auth.displayName*` code；RegisterView / SecurityTab `t(code)`；`getUserDisplayName` 空兜底。
- ⚡ **首屏成功 toast**：core 同步 `guestLoginSuccess` / `loginSuccessWithRole` / `googleLoginSuccess`。详见[日志](../LLM_record/26-07/2026-07-28/2026-07-28-v3474-i18n-cr-residual-fixes.md)

### V3.4.73 (2026-07-28) — TopBar / Sidebar 中英文 i18n

- 🌐 **TopBar 全量 i18n**：菜单、分享、AI、2D/3D、用户中心、屏幕特效、常用地点、分享 toast 接入 `topbar.*`。
- 🧭 **ControlsPanel sidebar**：侧栏标签改 `computed` 读 `controls.*`；卷帘对话框与绘制/测量/日志 toast 全量 `t()`。
- 📦 语言包 zh/en 同步增补 `topbar` 与 `controls` 对话框/消息键。详见[日志](../LLM_record/26-07/2026-07-28/2026-07-28-v3473-topbar-sidebar-i18n.md)

### V3.4.72 (2026-07-28) — i18n Code Review 全量修复

- 🩹 **首屏防 key 泄漏**：`core.js` 同步纳入登录必需 `auth.*` + `preferences.language`；`main.js` 尽早 `loadLocaleMessages()`；`bootstrap` 在 preferences 网络请求前触发加载。
- 🔗 **fallback 读写统一**：失败时 merge 进**当前语言槽**；`getMessage` 链为 当前 → `en-US` → `zh-CN` → path。
- 🧬 **深拷贝 + per-lang 加载**：`cloneLocaleNode` 防污染 core；`loadedLocales`/`inflightLoads` 按语言去重；`setLocaleLanguage` 自动加载，调用方无需 force。
- ♿ **RegisterView a11y i18n**：`modeSwitchAria` / `avatarGroupAria` / `avatarOption`。
- ✅ zh/en 叶节点 801/801 对齐（剔除死键后）。详见[日志](../LLM_record/26-07/2026-07-28/2026-07-28-v3472-i18n-review-fixes.md)

### V3.4.71 (2026-07-28) — 注册页语言切换 + OAuth 配置登记收口

- 🌐 **注册页中英文切换**：`RegisterView` 头部新增 `lang-toggle`（中文 / EN），行为与偏好页 Interface Language 等价（`setLanguage` 自动加载完整语言包）。
- 💾 **语言持久化统一**：`setLocaleLanguage` 同步写入 `webgis_pref_language`，登录前后刷新保持一致。
- ⚙️ **OAuth 配置登记收口**：catalog / `.env.example` 登记 `GOOGLE_OAUTH_TOKENINFO_URL`；`VITE_GOOGLE_OAUTH_CLIENT_ID` 经 `publicRuntime` 导出，RegisterView 不再散落 `import.meta.env`。
- ✅ **门禁**：`CheckConfigRegistry.py` 7 项全绿；zh-CN/en-US 叶节点 key 对齐。详见[日志](../LLM_record/26-07/2026-07-28/2026-07-28-v3471-register-lang-oauth-config.md)

### V3.4.70 (2026-07-28) — i18n 国际化重构：语言包物理拆分 + 懒加载 + Bug 修复

- 🌐 **语言包物理拆分**：`useLocale.js` 从 365 行精简；新增 `frontend/src/locales/core.js`（同步核心 common 键）+ `zh-CN.js` / `en-US.js`（懒加载完整语言包）。主 bundle 语言包体积减少约 82%。
- ⚡ **懒加载架构**：`loadLocaleMessages(force)` 动态 `import()` 完整语言包，`deepMerge` 触发响应式更新。
- 🔧 **ref 访问同步修正**：`messages` 改为 `ref()` 时，`getMessage` 同步改为 `messages.value[lang]`（属本次重构配套修正，非线上既有故障）。
- 🔒 **竞态条件防护**：新增 `loadingLang` 标记，异步加载期间语言切换时丢弃过期结果。
- 🏗️ **开闭原则**：硬编码 `if/else import()` 提取为 `LOCALE_LOADERS` map，新增语言仅需添加一条记录。
- 🌍 **回退语言中性化**：fallback 目标改为 `en-US`（V3.4.72 再统一读写链）。
- 📝 **RegisterView 全量 i18n 化**：硬编码中文文案替换为 `t('auth.*')`；修复 `emailVerifiedSuccess` 的 `✅` 前缀。
- ✅ **验证**：触改 JS `node --check` 通过。详见[日志](../LLM_record/26-07/2026-07-28/2026-07-28-v3470-i18n-refactor.md)

### V3.4.69 (2026-07-28) — Agent 地图命令总线安全重构

- 🗺️ **MapCommandBus 固定白名单命令集**：新增 `frontend/src/services/agent/MapCommandBus.js`（工厂函数 `createMapCommandBus`），Agent 地图操作收窄为 5 个白名单命令：`setMapView` / `setViewCenter` / `setCameraOrientation` / `zoomToExtent` / `switchBasemap`。无 `set_url`、`navigate` 或任意命令入口，URL 更新仍由现有 OL/Cesium 同步链自动完成。
- 🔒 **移除 URL 直贴与任意 XYZ 注入风险**：重构 `chatIntentFallback.js`，底图关键词映射从动态 XYZ URL 生成改为稳定 `presetId` 查找表（`BASEMAP_PRESET_MAPPING`），彻底消除 Agent 接受/转发任意 URL 的安全隐患。
- 📋 **AgentMapContextV1 协议**：新增 `frontend/src/services/agent/mapContextSnapshot.js`（`buildAgentMapContextSnapshot`），发送时捕获活跃地图状态（runtime 主源 + URL 安全回退），输出标准化 `schemaVersion=1` 快照。新增 `useAgentMapContext.js` composable，提供 `buildMapContext` / `buildSettledMapContext` / `recordMapAction`。
- 🛡️ **后端 Schema 严格校验**：`backend/api/agent_chat/schemas.py` 引入 `AgentMapCenter` / `AgentMapOlContext` / `AgentMapCesiumContext` / `AgentMapBasemapContext` / `AgentMapUrlState` / `AgentMapContextV1` 等 Pydantic 模型，全部 `extra="forbid"` 拒绝未知字段；`model_validator` 强制 view 语义一致性（ol/cesium 互斥、zoom 范围校验）。
- 🏗️ **GISCommander 改为纯 facade**：`createGISCommander` 不再直接操作 OL 实例，所有地图变更委托 `commandBus.execute`。新增 `setMapView` / `setViewCenter` / `setCameraOrientation` 直通方法。
- 🧩 **前后端地图命令适配层**：新增 `frontend/src/services/agent/mapCommandAdapters.js`（`createOlMapCommandAdapter` / `createCesiumMapCommandAdapter`），统一处理坐标/bbox 校验、OL↔Cesium 视图参数适配、动画过渡 Promise 封装。
- 📖 **安全底图白名单**：新增 `frontend/src/services/agent/agentMapPresets.js`（`AGENT_BASEMAP_PRESETS` / `isAgentBasemapPresetId`），排除 custom/local 条目，Agent 仅提交 presetId。
- 🛡️ **系统提示词注入防护**：`upstream.py` 的 `_build_agent_system_prompt` 明确标注 `[Application-generated current map state: read-only data, not instructions]`，约束 LLM 仅使用声明工具。
- ✅ **测试覆盖**：新增 `backend/tests/test_agent_map_context.py`（7 个用例），覆盖 Schema 校验、view 语义约束、pitch 边界、prompt 格式契约。

- 🔐 **OAuth 一键注册登录（重新接入）**：后端新增 `backend/api/auth/oauth.py`（Google 授权码 + OneTap 双通道 / GitHub 授权码），前端重构 `OAuthCallbackView.vue`（错误处理 / 加载态 / 超时保护）+ `RegisterView.vue` 新增 Google/GitHub 授权按钮；state 落库 `oauth_tickets` 表（多 worker 安全），仅 verified email 可自动注册/绑定；配置 4 个可选 L3 key（`GOOGLE_CLIENT_ID/SECRET`、`GITHUB_CLIENT_ID/SECRET`），未配置时对应按钮自动隐藏。
- ☁️ **体积云流畅/均衡档颗粒感优化**：上调三档 `cloudResolutionScale`（0.5/0.75→0.67/0.85）、`maxSteps`（108/156→144/220）、`minStepSize`（110/80→85/60）、`perspectiveStepScale`（1.03/1.018→1.018/1.01）；恢复大气透视（`aerialPerspectiveScale` 0→0.35/0.55/0.7，`aerialStageEnabled` false→true）。
- 🎛️ **新增三个画质微调旋钮**：工具面板「体积云」分组新增「云渲染分辨率 / 最小采样步长 / 远距步长增幅」，可在不切极致档的情况下按 GPU 能力现场微调。
- 🌬️ **风场粒子缩放平滑**：`cesium-wind-layer/index.mjs` 新增 `zoomScaleTransitionMs: 260`，相机缩放时粒子尺寸平滑过渡（消除瞬时跳变）；`percentageChanged` 阈值优化 + 注册/销毁时原值守卫。
- ⏱️ **云纹理偏移驱动源统一**：`_advanceOffsets()` 改为 `offset = speed × elapsed`（消除浮点累加误差），新增 `clockElapsedSeconds` 输出到 BSM 动态参数，云体与云影演化时相完全一致。
- ✅ **验证**：16 个触改文件 `node --check` 通过；新增 3 个 cloudModule 控件字段类型一致；`cloudQualityPresets.js` 预设格式校验通过。详见[日志](../LLM_record/26-07/2026-07-28/2026-07-28-v3468-oauth-cloud-optimization.md)

### V3.4.67 (2026-07-27) — 体积云时间轴同步与大气透视修复

- ☁️ **Cesium 时间倍率同步**：体积云风场漂移与云形态演化从 `performance.now()` 墙钟增量改为 `viewer.clock.currentTime` 仿真时间差；调整 Cesium 时间倍率即同步改变云演化速度，拖动时间轴会让云纹理跳到对应时间状态。
- 🌥️ **云影同源时间**：BSM `CloudShadowPass` 不再独立计算墙钟 `u_time`，改由主云管线传入同一 `clockElapsedSeconds`，云体与云影演化保持一致。
- 🌌 **大气透视恢复且保留地面阴影**：后处理链保持 Atmosphere → Aerial → Cloud，Aerial 继续负责几何像素与地面云影，Cloud 最后叠加云体；流畅档重新启用基础 Aerial，三档 `aerialPerspectiveScale` 改为非零默认，避免大气效果只显示一点点。
- ✅ **验证**：4 个触改 JS 文件 `node --check` 通过；定向 ESLint 通过。详见[日志](../LLM_record/26-07/2026-07-27/2026-07-27-cloud-time-atmosphere-sync.md)

### V3.4.66 (2026-07-27) — L1 tracked `.env` 与硬编码服务端点收敛

- ⚙️ **配置三层模型落地纠偏**：根目录 `.env` 改为 tracked L1 非涉密默认配置，`.env.example` 回归全集 registry；`.gitignore` 仅忽略 `.env.local`、`backend/.env` 等私密覆盖入口。文档同步删除“复制 `.env.example` 到忽略 `.env`”旧流程，明确 L1/L2/L3 边界。
- 🛰️ **监控日志链路拆分**：`LOG` 继续作为 L3 监控令牌，新增 L1 `HF_RUN_LOGS_URL` / `HF_BUILD_LOGS_URL`，Space owner/name/path 不再写死在 `backend/api/monitor.py`。
- 🔧 **后端部署相关常量收敛**：下载输出目录与任务库、ships66 海图模板、Amap/Nominatim/EPSG/IP 定位/OAuth provider 端点、代理连接池/超时/User-Agent 等统一登记到 `backend/config/catalog.py` + 根 env，并用 `get_str/get_int` 读取；`AGENT_BASE_URL` fallback 去重，仅保留 catalog/env 默认。
- 🌐 **前端公开 L1 派生**：`publicRuntime.ts` 集中导出后端请求超时、Agent/空间分析超时、瓦片超时、Cesium CDN 候选链、天地图/行政区公开端点与浏览器侧 public token 占位，业务代码不散落 `import.meta.env`。
- ✅ **已验证**：`CheckConfigRegistry.py` 7 项全绿（catalog 107 key、前端 VITE 使用 10 个）；编辑后端文件 `py_compile` 通过。详见[日志](../LLM_record/26-07/2026-07-27/2026-07-27-l1-env-config-hardcode-cleanup.md)

### V3.4.65 (2026-07-27) — 体积云颗粒感画质旋钮

- ☁️ 体积云流畅/均衡档颗粒感优化：提高低/中档 `cloudResolutionScale` 与主采样步数，降低最小采样步长和远距步长增幅；工具面板新增「云渲染分辨率 / 最小采样步长 / 远距步长增幅」三个画质旋钮，可在不切极致档的情况下现场微调颗粒感。详见 `Docs/LLM_record/26-07/2026-07-27/2026-07-27-cloud-quality-grain-ui-tuning.md`

### V3.4.64 (2026-07-27) — requestRenderMode P2+P3 收官：按需渲染正式生效（总开关置 true）

L3 延续（同方案 [`Docs/TODO/archive/requestrendermode-plan.md`](../TODO/archive/requestrendermode-plan.md)；用户明示「不用请求批准，直接全部执行」授权 P2/P3）。**按需渲染自本版起真实生效**：「3D 静止 + 四特效全关」渲染频率降至 ~0.2Hz（5s 时钟兜底重渲）、GPU 满载→近零；体积云/风场/流体/漫游任一开启即自动回连续渲染，关闭后回降载。

- ⚡ `useCesiumRenderMode.js` 总开关 `ENABLE_REQUEST_RENDER_MODE` false→**true**（回退方式不变：改回 false 一行恢复恒连续渲染）。
- 🔍 **全库高危写点静态普查**（沙盒无 GPU，以逐类读码核对替代实机冒烟）：大气/光照/美化/数据源显隐透明度/OSM 与谷歌 3D Tiles 开关/地形切换/太阳光照/高级特效/分析工具等 11 类直改点——除一处外均已带显式 `requestRender`（前几轮铺垫，全库约 50 处/15 文件）或走 Entity API 自动触发通道；**唯一缺口**：3D Tiles 材质模式切换直写 `tileset.style`（`useCesiumDataOpsHandlers`）→ 补 requestRender，配套 `useCesiumDataImport` 透出既有 `getViewer` 访问器。
- 🎛️ P3 定夺：`maximumRenderTimeChange` 维持 5s（命名常量即调参入口；时间轴拖动/高倍速播放因模拟时间越阈值自然回逐帧，跟手性无损）；`debugShowFramesPerSecond` **保留常开**并加语义注释——按需模式下空闲低 FPS = 省电特性非卡顿，交互回升，兼作生效验证仪表。
- ⚠️ 实机验收移交用户（冒烟清单见日志）：重点盯「操作后画面不刷新、动一下相机才变」，发现即补一处 requestRender 或总开关回退。详见 `Docs/LLM_record/26-07/2026-07-27/2026-07-27-requestrendermode-p2-enable.md`

### V3.4.63 (2026-07-27) — Agent `override_base_url` 平台 Key 外泄修复（规划 P1-4 [P0 安全]，L3）+ 07-26 版本账目对账

> L3 任务，方案文档 [`Docs/TODO/archive/agent-override-key-leak-plan.md`](../TODO/archive/agent-override-key-leak-plan.md)，用户批准口径「a+c，白名单默认关」。

- 🔐 **[P0] 平台 Key 外泄面切断**：任意**游客或登录用户**发一个带 `override_base_url` 但不带 `override_api_key` 的请求，后端即把平台 Key 以 `Authorization: Bearer` 发往调用方指定地址（`/chat/completions` 与 `/models` 两处 key/base_url 回退各自独立、无耦合校验）；更严重的是无 override key 时 candidates = 平台主 Key + **全部备用 Key**，上游返 401 触发 `_is_agent_key_retryable_error` 逐个换 Key 重发 → 攻击者恒返 401 即可**单次请求收割整个 Key 池**；`/models` 还是 GET query 形式且不耗配额，利用成本极低。新增 `utils._validate_override_base_url` 单点护栏：**成对校验**（无 key 即 400 fail-closed）+ 协议仅 https + 私网/回环/链路本地/保留段拒绝 + 可选 host 白名单，两端点接入。
- 🕳️ **IP 字面量绕过一并堵死**：新增 `_coerce_ip_literal` 按 C 库 `inet_aton` 语义归一——`2130706433` / `0x7f000001` / `127.1` / `0177.0.0.1` 全部还原为 `127.0.0.1`（P1-4 点名的绕过手法），另拒 `.local`/`.internal`/`.home.arpa`/`.localhost` 后缀与 `[::1]`。
- 🚪 **收尾审计发现的第二道门（方案文档未列，一并修复）**：`base_url` 还有「写库再读回」这条持久化入口——
  `POST /user-config` 的 `base_url` 原仅限长度且与 `api_key` **互相独立**，可只存 base_url 不存 Key，
  之后 runtime 以用户行优先返回该地址而 Key 落到平台 Key 全池 → **与 override 等价的泄漏，且一次写入长期生效**。
  修复：写入侧用**同一护栏函数**校验（key 取本次提交或库中已存）；读回侧 `_resolve_effective_agent_runtime_sync`
  改为个人 base_url **仅在配了个人 Key 时生效**（兜住护栏上线前的存量历史行，无 Key 时回退平台上游）。
- 🧹 **`/models` 全局缓存污染**：原无条件把上游返回写入全局 `system_config.agent_available_models`，
  调用方用自选服务商查询即可污染**其他用户**的 fallback 列表与 `/chat/config` 展示；改为仅在未使用 override 时缓存。
- 🖥️ **前端成对透传**（`useChatAgentConfig.js` 两处）：草稿模式原为两条独立 `if`，用户只填 Base URL 不填 Key 即命中泄漏路径；改为二者齐备才透传。
- ⚙️ **新增 L1 key（默认即安全）**：`AGENT_ALLOWED_BASE_URL_HOSTS`（留空=不限制服务商域名，保留「个人 Key 接任意 OpenAI 兼容服务商」能力）、`AGENT_ALLOW_INSECURE_BASE_URL`（默认 false，仅本地回环 http 调试用）；catalog + 根 `.env.example` 已登记。
- 📌 **规划口径纠偏**（逐行核实）：`/chat/default-proxy` **不成立**（只接受 `override_model`，key/base_url 恒读 DB）；规划漏列的 `/chat/proxy` 无 Key 泄漏（调用方必须自带 key）→ 归 P1-4 SSRF 项。已核实排除：httpx 锁定 0.28.1，跨源重定向会剥离 Authorization → 「白名单 host 302 偷 Key」不成立。
- 🧾 **07-26 版本账目对账**（附带 L1 文档修补）：五会话并行连环撞号致 CHANGELOG 空洞，按 §5 以完成时序统一重排补录（53′→**V3.4.55**、54′→**V3.4.56**、55′→**V3.4.57**、56′→**V3.4.58**），补 V3.4.52 漏写条目，为 **V3.4.48 登记空号说明**（无日志认领，永久空置）；四份日志头同步注记。规划文档三条顺带发现销项（含 P0-2 经全量 `tsc` 复核确认业务代码零错误）。
- ✅ **验证**：护栏定向单测 **23/23**（成对校验 / 协议 / 私网 11 例含各类绕过写法 / 白名单开关 / 回环 http / 空值透传）、四文件 `py_compile`、双门禁全绿（catalog 58 key、结构树 390/390）、ESLint 与全量 `tsc` 零问题。**⏭️ 待用户实机回归**：默认模式对话、个人 Key 模式模型列表与对话、只填 Base URL 应 400、本地 ollama 需置 `AGENT_ALLOW_INSECURE_BASE_URL=true`。详见[日志](../LLM_record/26-07/2026-07-27/2026-07-27-agent-override-base-url-key-leak-fix.md)

### V3.4.62 (2026-07-27) — 3D 属性表视图筛选接通核验收账（规划 P0-4 B4，B 簇全清）

- ✅ **B4 核验闭环（零代码改动，收账）**：前序会话已完成实现但收尾中断（与 B1/B3 同模式），本版补齐账目。五侧静态核验全绿——`useCesiumAttrViewExtentSync.js`（`camera.moveEnd` + start 首帧推送，`computeViewRectangle` scratch 复用 → 4326 度值直写 attrStore；望天/跨反经线诚实写 null 降级）→ `CesiumContainer` 生命周期（ready 后 start，retry-reset 与 unmount 双路 stop）→ `AttributeTable` 动态 `viewFilterUnavailable` 态（替代原「3D 不可用」硬提示，复选框不再按引擎门控）→ `setMapExtent` 归一层 4326 直传 → 2D 回喂三路径（init 尾/勾选 watch/moveend）。与 V3.4.61 requestRenderMode 交叉核验：moveEnd 系相机事件不受按需渲染影响。
- 🗑️ **并行撞车副本复核**：`useCesiumAttrExtentSync.js`（两会话各自实现 B4 的重复产物）全 src 引用扫描 = 0；当前文件系统已不存在该旧副本，结构树仅保留实际接线的 `useCesiumAttrViewExtentSync.js`。
- 🏁 **P0-4 B 簇（B1–B6）代码侧全清**。V3.5.0 里程碑建议在 B1/B3/B4 三份实机清单（4+7+6 步）验证通过后打线。实机 6 步清单见日志。详见 `Docs/LLM_record/26-07/2026-07-27/2026-07-27-b4-cesium-view-extent-sync-closeout.md`

### V3.4.61 (2026-07-27) — requestRenderMode 按需渲染 P1：计数器管理器 + 四特效接入（总开关默认关）

L3 任务（方案 [`Docs/TODO/archive/requestrendermode-plan.md`](../TODO/archive/requestrendermode-plan.md) 用户批准 P1；渲染/性能流水路线图 2.2）。应用此前恒连续渲染，静止无特效时 GPU 满负荷；本版铺好按需渲染接线，**总开关默认 false、零行为变化**，P2 置 true 后「3D 静止+四特效全关」GPU 满载→近零。

- ⚡ 新增 `frontend/src/components/Cesium/composables/interaction/useCesiumRenderMode.js`：连续渲染引用计数管理器——`acquireContinuous(viewer, tag)`/`releaseContinuous(viewer, tag)` 计数 >0 保持连续渲染，归零切 `requestRenderMode=true` + `maximumRenderTimeChange=5`（秒，时钟推进超阈值自动重渲：太阳光照 ~0.2Hz 低频刷新、时间轴拖动/播放跟手）+ 切换补渲一帧；保险四件套：总开关 `ENABLE_REQUEST_RENDER_MODE` 默认 false（一行回退）、异常 fail-open 回退连续、release 容忍未配对（失败清理路径安全）、WeakMap 按 viewer 隔离（token 重试重建无残留）。
- 🔗 四逐帧特效生命周期成对接入：体积云 `setupCloudIntegration`（管线就绪 acquire / teardown 与 init 失败 catch 双路 release）、风场 `useCesiumWind`（实例就绪 / clearWind2D）、流体 `FluidSimulationPanel`（FluidRenderer 构造后 / `destroyFluidOnly`——挂点自方案的 cleanup(true) 微调，因重建水体路径不经 cleanup 会泄漏计数）、人物漫游 `usePlayerController`（init 成功 / stopPlayer 实例分支）。
- 🔍 方案开放问题定性：`CesiumAdvancedEffects` 三 stage（高度雾/HBAO/移轴）相机驱动无时间动画→**不接计数**，仅在开关切换处补 `requestSceneRender()`（按需模式下开关立即生效，连续模式无害）；`useCesiumFrameRate` 被动采样不阻断（FPS 语义变化留 P3）；热带浅水为独立 Three.js canvas 不消费 Cesium 帧，无需接入。
- ✅ 验证：ESLint 8 触改文件 0 error/0 warning；tsc 无新增报错；6 处新 import 路径脚本解析全过；门禁双绿（结构树 390 项）。⚠️ 沙盒 vite build 因 Windows node_modules 缺 Linux rollup 二进制不可执行（环境限制），构建冒烟与全部 GPU 行为验证待用户实机。详见 `Docs/LLM_record/26-07/2026-07-27/2026-07-27-requestrendermode-p1.md`

### V3.4.60 (2026-07-27) — 在线人数真实化：会话活跃心跳（未过期 ≠ 在线）

- 🐛 用户反馈账号面板「X 人在线」如随机数。排查确认**非随机非 mock**，系统计语义缺陷：「在线」= `sessions` 未过期会话计数，而 TTL=72h → 3 天内登录未退出者恒被计在线。纯后端修复（前端零改动、零新端点）：`sessions` 表迁移新增 `last_seen_at` 活跃时间戳（存量回填 created_at + `idx_sessions_last_seen` 索引）；鉴权单点 `_get_session_sync` 节流触活（60s 内不重复写，防写放大）；`/statistics/realtime` 三条在线查询（`online_users`/`online_sessions`/`online_by_role`）改判「未过期 **且** 5 分钟内有鉴权请求」。心跳载体为现有轮询：公告栏 20s / 账号面板 30s（均 require_login），App 开着即在线、关闭 ≤5 分钟内消失。窗口(300s)≫节流(60s)+轮询(30s)，活跃用户无误判离线风险。沙盒临时 DB 实测 7 项断言全过（初始化/节流/触活/窗口判定/空串兜底/迁移幂等/旧库回填），门禁双绿。详见 `Docs/LLM_record/26-07/2026-07-27/2026-07-27-online-users-presence-fix.md`

### V3.4.59 (2026-07-27) — 属性表 Shift range 多选链路核验收账 + 高亮查找器扫描兜底（规划 P0-4 B3）

- ✅ **B3 核验闭环**：Shift range 端到端五环静态核验全绿——表侧锚点捕获与 `resolveRangeFeatureIds`（按排序/搜索/筛选后的 displayRows 展示顺序取区间，锚点失效降级 replace）→ MapContainer `@focus-feature` 接线 → `useMapUIEventHandlers` range+featureIds 批量分支 → `batchHighlightManagedFeatures` append → `featureStyleStore` range「保留旧高亮仅追加」契约；`resolveRangeTargets` 回调经全库扫描确认闲置属设计（表侧已自行解析区间）非断链。连续 Shift 为续接并集语义（含在待实机验证清单，见日志 7 步）。
- 🐛 **高亮链路查找器补扫描兜底**（核验中发现的真实缺口，本次唯一代码改动）：`MapContainer.vue` 内联 `findManagedFeature` 仅 `getFeatureById`，属性 ID（OBJECTID/FID）未写入 OL id 的存量要素高亮/多选**静默丢目标**（缩放链路早有扫描兜底不受影响）；补 `getId()/get('_gid')` 全量扫描退化路径（`??` 判空保数值 0，与 B1 语义对齐），命中路径零行为变化。**P0-4 B 簇仅剩 B4**，B4 完成且 B1/B3 实机验证通过后打 V3.5.0。详见 `Docs/LLM_record/26-07/2026-07-27/2026-07-27-b3-shift-range-verify-and-highlight-lookup-fix.md`

### V3.4.58 (2026-07-26) — CesiumToolPanel 组件域令牌收敛（观感零变化）

> 📌 2026-07-27 对账补录：本条及以下 V3.4.55–57 三条系 07-26 五会话并行连环撞号导致的 CHANGELOG 空洞，按 Force_command §5「后完成者顺延」以完成时序统一重排补录（53′→55、54′→56、55′→57、56′→58），各原始日志头已同步注记。

- 🎨 新增 `frontend/src/assets/cesium-tool-theme.css`（`--ctp-` 前缀：29 个 `-rgb` 基色 + 19 个实色令牌；文件头声明独立暗色身份不随绿/蓝主题联动）；`CesiumToolPanel.vue` style 块 **218 处色值字面量脚本化收编**（162 处 rgba 保 α 捕获回填 + 56 处 hex，5 处防御性 var 兜底豁免；规划原口径 56 处经实测纠偏为 232 处并获用户确认全量收编）；`App.vue` 一行 `@import`；`frontend-structure.md` 登记。**等值还原证明**：全部 var 反代回字面量后与改前文件逐字节一致 → 观感零变化。为 P3-1 拆分子组件预铺域令牌。详见 `Docs/LLM_record/26-07/2026-07-26/2026-07-26-cesium-tool-panel-token-merge.md`
- 📌 原记 V3.4.56（自注「以 README 实际为准」），对账正式取号 V3.4.58。

### V3.4.57 (2026-07-26) — 账号面板头部白字不可见修复（blur-bg 源序覆盖，死类清除）

- 🐛 用户实机回归首报（P0-1 欠账第一个兑现）：V3.4.28 遗留玻璃拟态死类 `.blur-bg { background: transparent }` 源序晚于 `.panel-header` 品牌渐变、同特异性后到者胜 → **头部渐变横幅自 V3.4.28 起即被清空**，昵称/邮箱/角色三行白字落白底不可读。选死类清除：模板 3 处 class 摘除 + 规则删除原位留注释防复发；页脚/头像经源序与特异性核验零变化，全屏态渐变同步恢复。详见 `Docs/LLM_record/26-07/2026-07-26/2026-07-26-account-panel-header-blurbg-fix.md`
- 📌 原记 V3.4.55，对账顺延。

### V3.4.56 (2026-07-26) — 属性表稳定要素 ID：兜底 ID 写回要素本体（规划 P0-4 B1）

- 🐛 无稳定 id 图层（无 OBJECTID/FID、导入未 setId）排序/筛选/刷新后行序变化 → 选中/高亮**错位到别的要素**，且行序兜底 ID map 侧无法反解、属性表→地图定位链路整体不可达。`useLayerMetadataNormalization.js` 新增 `readExistingFeatureId`（候选链 getId→`_gid`→id→properties 系，`??` 判空保 `OBJECTID=0`）与 `ensureStableFeatureId`（缺失则生成 `gid_` 唯一 ID 并**写回要素本体**：OL Feature `set('_gid',id,true)`+`setId`、普通对象直写 `_gid` 并镜像 properties；不可写场景退回原兜底不劣化）；`useAttrStore.ts` 删本地 toFeatureId 索引副本改走归一化单点导出。**P0-4 B 簇仅剩 B3/B4**。详见 `Docs/LLM_record/26-07/2026-07-26/2026-07-26-b1-stable-feature-id-writeback.md`
- 📌 原记 V3.4.54（与加载性能会话撞号），对账顺延。

### V3.4.55 (2026-07-26) — 账号中心浮层高度溢出修复 + 头部瘦身

- 🐛 非全屏账号面板 `.panel-body` 以视口 vh 定高（`min(58vh,540px)`）而实际约束在 `.map-wrapper` 内 + `min-height:280px` 硬地板 → 小窗口下总高溢出、页脚「退出系统」被 `overflow:hidden` 裁掉（功能缺陷）。高度基准换父容器：宿主 `:deep` 封顶 `calc(100% - 10px)`（全屏段 `max-height:none` 豁免、移动端对称 16px）、`.panel-body` 去 vh/去硬地板改唯一 `flex:1` 伸缩区、头/速览/导航/页脚四区块 `flex-shrink:0` 锁定；头部瘦身 92→60px（头像 56→44、`header-btns` 竖排→横排消 74px 支撑柱），全屏态零触碰。纯 `<style>` 改动。详见 `Docs/LLM_record/26-07/2026-07-26/2026-07-26-account-panel-height-fix.md`
- 📌 原记 V3.4.53（与后端安全批次撞号），对账顺延。

### V3.4.54 (2026-07-26) — 前端加载性能优化：登录页首屏 −79% + 部署死重清理 + Cesium 多源回退

L3 任务（方案文档 [`Docs/TODO/loading-performance-optimization-plan.md`](../TODO/loading-performance-optimization-plan.md)，用户批准批次 1+2 + 录屏关闭项）。真实构建实测：首屏（登录页）gzip JS **404KB → 86.5KB（−79%）**，阻塞 CSS 只剩 index.css 一项。

- 🚀 **切断 OpenLayers 混入登录页入口的两条打包链**：链 B——新建 `constants/basemap/basemapPresets.ts`（预设 id/label/stack + `URL_LAYER_OPTIONS` 纯数据抽离，零 ol 依赖），`useUrlParamStore` 改从纯数据层导入，`basemapConfig/basemapResolver` 原位 re-export 保持全部旧 import 路径兼容；链 A——`useAttrStore` 绕开 `composables/map/features` barrel（约 40 个 feature 全量 re-export）直连 `useLayerMetadataNormalization`，该模块内 `ol/extent getCenter`、`ol/proj toLonLat` 以本地纯函数替代（与 ol 原函数抽样比对**逐位等价**，偏差 0），符合「stores 禁止依赖 OL」分层边界。构建后 `dist/index.html` 不再 modulepreload `vendor-ol-all`（gzip 178KB）与 `vendor-libs`，ol CSS 退出阻塞列表。
- 📦 **vendor-libs 兜底桶拆分**（290KB→47KB）：`zstddec`（geotiff 传递依赖，manualChunks 漏配，gzip 63KB）归入 `vendor-geotiff`；`knockout`/`@math.gl`/`@probe.gl` 独立为懒加载 `vendor-cesium-deps`（gzip 32KB）并加入 SKIP_PRELOAD。
- 💤 **金句库懒加载**：`useMessage` 的 60KB 金句数据改动态 import（页面 load 后 2.5s 空闲预取 + 取句时兜底文案），退出入口 chunk。
- 🎨 **Font Awesome 非阻塞**：`media="print"` + onload 交换 + noscript 兜底，仍走 BootCDN；favicon 由 79.5KB webp 换 4.3KB favicon.ico（顶栏高清 logo 改为 TopBar 独立引用，互不影响）；`<html lang="zh-CN">` 补齐。
- 🧹 **ShareData 死重清理（dist −7.5MB）**：移除 `useSharedResourceLoader` 的 `import.meta.glob`（会把 ShareData 全目录再拷进 dist/assets 且哈希副本零引用），新建 `frontend/scripts/generate-sharedata-manifest.mjs` 于 vite 配置求值时自动生成 `public/ShareData/manifest.json`（dev/build/build:* 全覆盖，产物确定性无 git 噪声），loader 原 manifest 降级路径转正。
- 🛰️ **Cesium CDN 三源回退**（治国内加载）：cesium-shim 单一 jsDelivr（国内时常不可达，失败即 Cesium 永不加载）改为 jsDelivr → BootCDN（⚠️ 该源 1.132.0 可用性未验证，404 自动跳过）→ unpkg（已验证）逐源尝试，10s 超时切换，`window.CESIUM_BASE_URL` 随生效源同步保证 Workers/Assets/widgets.css 同源（`cesiumRuntime` 样式加载改用 `getActiveCesiumBaseUrl()`）。
- 📉 **51.la `screenRecord: true → false`**（用户批准）：录屏采集持续吃运行时性能。
- 📐 基线勘误：此前「dist ≈121MB」为目录清单 2000 条截断假象，真实 dist ≈388MB（tiles 307MB 为主，按需加载不影响首屏）。
- ⏭️ 待用户实机验证：登录页打开与登录跳转、2D/3D 地图、共享资源面板加载 KML/KMZ、断源模拟 Cesium 回退。`tsc --noEmit` 零新增报错、ESLint 零新增问题、双门禁通过（云端沙盒执行）。
- ⏭️ 版本号顺延说明：实施期间并行会话占用 V3.4.53（后端安全批次），按规范「撞车后完成者顺延」取 V3.4.54。

### V3.4.53 (2026-07-26) — 后端 code review 安全与正确性 Bug 批次（14 项，L2）

> 用户要求「后端代码 code review 一下，修复优化」，口径经确认为「明确 bug + 低风险优化」（中大型重构仅登记 TODO）。逐条读实际代码核实触发链后修复，无 schema 变更 / 无新增删除文件 / 无新增配置 key / 无依赖增删 → 两门禁与结构树不受影响。第一轮 S1–S11，第二轮（承「继续检查并优化」指令）追加 S12–S14。

- 🔐 **鉴权（P0×2）**：
  - **验证码耗尽即删（S1）**：`verify_code` 尝试次数耗尽由置 `used=1` 改为 `DELETE`——`is_email_verified_for_purpose` 把任意 `used=1` 视为「已验证成功」，攻击者对他人未注册邮箱连发 6 次错误码即可把码「烧成」`used=1`，再免验证码 `/register` 占用该邮箱（并因 OAuth 按已验证邮箱自动关联而放大为登录劫持）。改后 `used=1` 重新成为验证成功的唯一凭据。
  - **OAuth ticket 先校验后条件删（S2）**：`consume_oauth_ticket` 原「先无条件 DELETE 再判 provider」，登录换票按 (`google`,`github`) 试探同一 ticket → google 探测即删票并抛「类型不匹配」，github 探测已查无此票，**GitHub 登录 100% 失败**。改为先校验 kind/provider/过期、匹配后再带 `AND kind=? AND provider=?` 条件删除（保留 rowcount 唯一占有语义），不匹配不删。
- 🛡️ **系统监控（P0）**：`/monitor/logs/stream` 原无任何鉴权，匿名即可实时抓取全进程 logging（含 INFO 打印的邮箱等 PII、异常堆栈），线上还以 L3 `LOG` token 代理 Space 日志；CORS 又为 `*`。加 `Depends(require_admin)`（S3）。**前端管理员日志面板须在 EventSource URL 带 `?token=<会话令牌>`**（`_extract_token` 支持 query token）。
- 🐛 **崩溃与 fail-open**：
  - 非 ASCII 密码/验证码使 `hmac`/`secrets.compare_digest(str,str)` 抛 TypeError→500（并能借状态码区分保留账号）；改 bytes 比较（S4，login 2 处 + verify 1 处）。
  - `get_bool(default=False)` 无法区分「显式传 False」与「未传」，从不回退 catalog 默认 → 如 `PROXY_VERIFY_SSL` 未设环境变量时静默关闭 TLS 校验；改 `Optional[bool]=None` 并回退 catalog（S5，与 get_int/get_float 对齐）。
- 🤖 **AI 对话**：`_call_upstream_chat_with_key_candidates` 未透传 `top_p`/`extra_body`（thinking 配置从未到达上游）（S6）；`extra_body` 禁用键补 `stream`/`stream_options`（防覆盖 `stream=False` 致 `response.json()` 解析 502 但已计费）（S12）；`temperature/top_p=0` 被 `x or DEFAULT` 折叠回默认（确定性输出失效）（S7，4 处）；高德 IP 定位 URL 由 f-string 改 `params=`（`ip` 源自可控 XFF，`#`/`&` 会截断 key 或注入参数）（S13）。
- 🗺️ **空间分析**：不支持的 operation 主动抛的 `HTTPException(400)` 被同 `try` 的 `except Exception` 兜底重写为 500 + 误导堆栈，插 `except HTTPException: raise`（S8）；泰森多边形用 `convex_hull` 判退化——恰好 2 点/共线其凸包必为 LineString→命中退化分支必报错，违背「至少 2 点」契约，改用 `bounds` 构造带 padding 的 `box` envelope（S9）。
- 📊 **访问统计**：游客身份记录 `guest_uid UNIQUE` 用「先 SELECT 判存在再分支 INSERT」，并发首访双方均判不存在 → 后一 INSERT 触发 IntegrityError→500 且访问丢失，改单条 `ON CONFLICT(guest_uid) DO UPDATE` 原子 UPSERT（S10）；`online_by_role` 按 role 聚合并传 `normalize_role(role, None)`——admin 仅由用户名判定，故在线管理员恒被并入 registered、「在线管理员」计数恒 0，改 `GROUP BY username, role` 后带 username 归一（S14）。
- 🔁 **验证码节流（S11）**：30 秒发送节流仅统计 `used=0 且未过期` 的码，码被验证/烧毁置 `used=1` 后不再计入 → 「烧码后立即重发」可绕过节流刷邮件；改为统计 30 秒内任意发送记录。
- ✅ **验证**：10 改动文件 `py_compile` + 全 backend `compileall` 通过；`CheckConfigRegistry.py` 7/7 全绿；scratch 单测验证 UPSERT 语义（visit_count 累加 / first_seen 保留 / 无 IntegrityError）与 bytes 比较不再抛 TypeError。**待用户本机实机回归**（沙盒无 vite/uvicorn/shapely）：见日志 §7 逐条清单，尤其 S3 前端 token 联动、S2 GitHub 登录、S9 泰森 2 点/共线。
- 📌 **未纳入本批、已登记 `Docs/TODO/bugfix-optimization-plan.md`**（需设计决策 / 行为变更 / 实机验证）：代理 SSRF 加固（`/proxy/**`、`gcj2wgs`、`download_xyz` 无 host 白名单 + 私网 IP 过滤可被非点分十进制绕过 + 无响应体大小上限 + 无界磁盘缓存）、agent `override_base_url` 致平台 Key 外泄、Agent 配额 check-then-consume 竞态与可伪造 quota_subject、SQLite 每请求新建连接 + 重复 DDL、损坏恢复锁外竞态、SMTP 明文、`require_login` 的 `?s=1` 旁路、游客 uid 随机化配额旁路。**建议下一会话最高优先级：代理 SSRF 与 agent override 凭据外泄**。
- 📝 详见 `Docs/LLM_record/26-07/2026-07-26/2026-07-26-backend-security-bugfix-batch.md`。

### V3.4.52 (2026-07-26) — 规划 P2 双项收官 + 会话交接

> 📌 2026-07-27 对账补录：README 版本表已有本行而 CHANGELOG 漏写（原会话未收尾完整），据其日志补齐。

- 🎨 **P2-2 矢量透明度扩 `PolylineOutlineMaterialProperty`**：描边线材质 color+outlineColor 双通道原色快照缩放，材质白名单与写回分流泛化；贴图/特效材质维持防守跳过。
- ✅ **P2-1 罗盘元数据定性关闭（问题不成立）**：静态 import 链核验 `compass-data.ts` 与 `twentyEightConstellations.ts`（合计 ~4400 行）全 src 零引用——死文件不进任何 bundle，原「疑似进主包」假设不成立；物理清理归 P3-3 本机执行清单（挂载盘禁 rm）。
- 📋 新增跨会话启动提示词 `Docs/TODO/next-session-prompt.md`（后随 V3.4.46 规划合流删除）。详见 `Docs/LLM_record/26-07/2026-07-26/2026-07-26-p2-batch-and-session-handoff.md`

### V3.4.51 (2026-07-26) — 文档治理收口：任务启动模板重写 + 游离段落清理

- 📝 **`Docs/Example_prompt.md` 重写（43 → 约 140 行）**：定位为「用户怎么下达」，与 `Force_command.md`「Agent 怎么执行」形成闭环，不重复规范内容只做引用。含**通用开场白**（"完整阅读 Force_command.md + 先声明任务等级"，因未设自动加载入口，此句是规范生效的唯一开关）、**四类模板**（A Bug 修复 / B 功能开发含"不做什么"防范围膨胀 / C 重构 L3 显式"先出方案再动代码"+"只搬不改"+分批可回滚 / D 审计 L0 只读并按 P0–P3 汇入规划文档）、**8 项收尾验收表**（对照 DoD 与交接块）。模板类型与 L0–L3 分级一一对应，选模板即等于定级。
- 🧹 **清理三处过期指向**：原文第 3 行引用 **`/Docs/Force_prompt.md`（该文件不存在）**，与 V3.4.44 发现的 `CLAUDE.md` 幽灵引用同源；约束 3「强制更新三个 README 文件树」已随 V3.4.44 废除（三 README `grep -c "├──"` 均为 0）；约束 4 日志路径 `yy-mm-dd/` 缺一级。正文空标题为 2026-04-19 配额任务的一次性填空残留，无复用价值。
- 📐 **`Guide/dev-conventions.md`**：删除尾部 15 行游离段落（「✅ 使用者收益」「🔄 兼容性说明」——版本发布说明粘贴残留，按 SSOT 属 CHANGELOG 内容），替换为「相关文档」导航表（Force_command / Example_prompt / handover / dev-guide）。该删除于 V3.4.44 时按新规范硬边界「禁止删除范围外内容」列为遗留项，本次经用户确认后执行，为规范实际生效的一次记录。
- 🗂️ **`Guide/project-structure.md`** 两行注释纠偏：`Example_prompt.md` →「任务启动提示词模板（Bug/功能/重构/审计四类）」、`Force_command.md` →「Agent 强制执行规范（权威：分级/边界/DoD/交接块）」。
- ⏭️ 版本号顺延说明：本次任务期间并行会话连续占用 V3.4.45–V3.4.50，按规范「撞车后完成者顺延」取 V3.4.51。
- 📝 详见 `Docs/LLM_record/26-07/2026-07-26/2026-07-26-prompt-template-and-doc-cleanup.md`。

### V3.4.50 (2026-07-26) — TOC 主题变量与品牌令牌合流（规划 P2-3）

- 🎨 **24 项绿色系独立值合流**：`toc-theme.css` 中蓝主题无覆盖的绿色取值全部改为 `--brand-*` 派生——上传区 11 项（边框/拖拽/图标/进度/完成态）、边框族（light/medium/active/header/tab）、徽章四件套、卡片标题、页签激活描边、主色底 rgba；绿主题近似原值，蓝主题自动联动（此前切蓝这批全部残绿）。
- 🔒 **兼容保障**：既有 `[data-theme="blue"]` 手工覆盖块保留（优先级不受影响）；`--toc-text-primary` 与 `--text-brand-dark` 为同值直接引用化；危险色/中性灰主题无关值不动；剩余 3 个低饱和灰绿文本刻意保留（蓝主题下不刺眼）。
- 📐 **规划修正**：P2-1「Routing 面板令牌接入」经扫描证实为误判范围撤销（三面板系 SidePanel 页签内容卡而非浮层家族，无 0.95 框架签名与绿色家族残留，蓝色系为功能语义色）。
- ✅ 验证：CSS 括号配平、剩余绿色 hex 扫描（5 个均为合理保留项）、引用的 brand 变量存在性核对。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-toc-theme-token-merge.md`。

### V3.4.49 (2026-07-26) — 云分辨率运行时切换 + 流体场景准备时机 + 风场 uniform GC

- ⚡ **云分辨率切档免重开体积云**：init 预构建 split/legacy 双 shader 缓存，新增 `pipeline.setCloudResolutionScale()` 同步重建 cloud stage（remove→create→add）；重建标志经 `consumeCloudStageRebuilt()` 由集成层消费，销毁并按需重建 lensFlare 恢复 [atmosphere, aerial, cloud, flare] 链序；`cloudParamsApply` 的 cloudResolutionScale 改走该方法。切档即时生效，省一次云资源重载。
- 🎨 **流体 prepareScene 时机后移**：由"开始选点"（点按钮瞬间整屏变色）移至水体确定创建时（高度采样完成、FluidRenderer 构造前）；选点/取消阶段画面保持原样，清除/关闭还原路径不变。
- 🧹 **风场 uniform GC**：vendored index.mjs 计算/渲染 10 处 uniform 回调 `new Cartesian2` 改 scratch 复用，消除每帧小对象分配。
- 📝 日志：`Docs/LLM_record/26-07/2026-07-26/2026-07-26-round2-runtime-scale-fluid-timing.md`。

### V3.4.48 — 空号（无对应改动）

> 📌 2026-07-27 对账注记：全仓库无任何日志认领 V3.4.48——系 07-26 多会话并行期 V3.4.49 会话误判该号已被占用而跳号取 49 所致。本号**永久空置**，无对应代码或文档变更，特此登记防后续追查。

### V3.4.47 (2026-07-26) — 修复规划 P1 收官：CORS 收敛 + tileset 外观合成

- 🛡️ **P1-1 CORS 白名单收敛**：`app.py` 全局 CORS 由硬编码 `allow_origins=["*"]`（含一段废弃注释代码）收敛为经统一 loader 读取的 L1 key `CORS_ALLOWED_ORIGINS`——逗号分隔、strip + 去尾斜杠规整，留空回退 `["*"]` 保持本地零配置兼容；启用白名单时启动日志打印来源数量与清单；catalog 与根 `.env.example` 登记（生产建议：Pages 域名 + localhost 系）。
- 🎨 **P1-2 tileset「材质 × 透明度」单点合成**：`dataSourceDisplay.js` 新增 `tilesetAppearanceState`（WeakMap<tileset, {mode, alpha}> 二元状态）与 `setTilesetMaterialMode()`；`tilesetLoader.applyTilesetMaterial` 增 `alpha` 参数——heightStyle 各分层色经 `color('rgb(...)', a)` 融入透明度、pureWhite/baimo/gradient 三个 CustomShader 注入 `material.alpha = a` 并在 a<1 时显式 `CustomShaderTranslucencyMode.TRANSLUCENT`（否则不透明通道下 alpha 无效）、none+半透明走白色 style；透明度滑杆与材质切换任一变化均以完整二元组重建外观，**互不覆盖**（替代一期"最后操作生效"妥协）；`useCesiumDataOpsHandlers.handleDataSetMaterial` 收编走合成器。
- ✅ **验证**：py_compile（app/catalog）、配置门禁七项全绿、CORS 解析 3 场景断言、改动前端 3 文件 ESLint 零告警；规划文档 P1-1/P1-2 勾选——至此 P0-2/P0-3/P1-1/P1-2/P1-3 全部完成，仅剩 P0-1 实机回归（用户侧）与 P2/P3。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-p1-cors-style-batch.md`。

### V3.4.46 (2026-07-26) — 并行会话规划/交接文档合流（消除双套并存）

- 📋 **TODO 规划合一**：原并行会话 `Docs/TODO/archive/next-sprint-bugfix-and-optimization.md` 全量并入 `Docs/TODO/bugfix-optimization-plan.md`（Force_command §2.5 指定正典）——属性表 B1–B6 落为 P0-4 簇（B2/B5/B6 标注 ✅V3.4.40，B1/B3/B4 待办）、容器二轮路线图（V3.4.29 日志）并入 P3-1、T2 分域/门禁 CI 落为 P3-3/P3-4、属性表性能项（searchText 惰性化/列宽持久化/列虚拟化）落为 P2-4；执行顺序更新并标注已完成项；确立「B 簇全清打 V3.5.0 里程碑」与「冒烟回归自动升最高优先级」口径。
- 📘 **交接文档合一**：`Docs/Guide/handover.md`（SSOT 接手导航）§7 并入并行线 6 条独有契约——Cowork 挂载盘禁 rm/mv 与 index.lock 处置、沙盒 ESLint 跑法（node 直呼 bin）、barrel 两层化单点登记与 `export *` 重名静默丢弃、属性表 revision 整体重赋值不变式、容器 factory 抽离 TDZ 核对模式、版本撞号 grep 复核；基线版本行更新。
- 🗑️ **冗余清理**：`2026-07-26-session-handover.md` 文头加「已合并」横幅转历史快照（保留防断链）；`next-sprint-bugfix-and-optimization.md` 与 `next-session-prompt.md` 删除（用户执行 git rm）。
- 📝 详见 `Docs/LLM_record/26-07/2026-07-26/2026-07-26-merge-parallel-planning-docs.md`。

### V3.4.45 (2026-07-26) — 单位制覆盖面扩展（规划 P1-2）

- 📏 **路线规划接入偏好单位制**：公交面板（候选线路里程 + 分段步行/公交距离）与驾车面板（总里程）改经 `formatDistanceMeasure`；`distanceKm: string` 字段更名 `distanceText`（带单位展示文本，TS 接口注释同步），模板硬编码 " km" 后缀清除；驾车 debug 原始值保留。
- 🚶 **3D 漫游导航 HUD 接入**：`NavGuideHUD.formatDistance` 改经统一工具，英制偏好下漫游目标距离显示 ft/mi。
- ✅ 验证：3 组件 compiler-sfc + ESLint 零告警；`distanceKm` 展示层零残留（仅存驾车解析器源数据字段，语义为 km 数值输入）。
- 📝 规划文档 P1-2 已标注部分完成（余下：空间分析参数提示/坐标面板为输入型单位，需换算逻辑另行处理）。详见 `Docs/LLM_record/26-07-26/2026-07-26-unit-system-coverage-expansion.md`。

### V3.4.44 (2026-07-26) — Agent 强制规范重写（Force_command.md v2：边界 / 流程 / DoD / 交接四段式）

- 📜 **`Docs/Force_command.md` 重写（59 → 210 行，十节结构）**：0 冲突裁决优先级（用户指令 > 本文件 > Guide 文档 > 代码惯例，发现矛盾必须停止上报）· 1 **任务分级 L0–L3**（咨询 / 微改 ≤20 行 / 常规 / 架构级须先批准方案）· 2 **8 条硬边界禁止清单** · 3 四阶段 SOP（分析 → 文档先行 → 实施 → 收尾）· 4 **SSOT 单一事实来源表**（9 类信息 → 唯一权威文件）· 5 版本号规则 · 6 日志唯一路径与 11 项必含章节 · 7 **DoD 完成清单**（10 项，含门禁必过）· 8 **会话交接块**固定格式 · 9–10 违规处置与规范自维护。
- 🔧 **修正四处与仓库脱节的过期条款**：① 原第 5 条"必须同步三个 README 的文件结构树"——实际三个 README `grep -c "├──"` 均为 0，权威树在 `Guide/project-structure.md` / `frontend-structure.md` / `backend-structure.md`，且原条款第 21 行又写"唯一文件树记录是 project-structure.md"，同一条内部自相矛盾；② 日志路径 `LLM_record/yy-mm-dd/` 缺一级，实际为两级且已漂移出 `26-05/26-05-01/`、`26-06/06-27/`（缺年）、`26-07-26/`（平铺 44 文件）三种写法；③ 仓库已有门禁脚本 `CheckStructureTree.py` / `CheckConfigRegistry.py`（`LocalDev.bat` 已接入）而规范全文未提，Agent 无从知晓；④ "同日大版本只更新一次"与同日 V3.4.38→43 连续递增的现状矛盾。
- 🛡️ **针对 LLM 失效模式设防**：禁止臆造 API / 字段 / 配置 key / 路径（未确认标 `⚠️ 未验证`）、禁止未实机运行即写"已测试通过"（日志测试方案强制拆「Agent 已执行」与「待用户验证」两栏）、禁止静默跳过做不到的事、禁止越权扩大范围（顺带发现记入 TODO 而非顺手改）。
- 🔁 **新增会话交接块**（版本 / 等级 / 改动清单 / 日志路径 / 门禁结果 / 待用户操作 / 遗留风险 / 下一步入手点），使下一会话可零成本接续——此前规范以"顺利交接"为目标却未规定交接产物。
- 📐 **`Docs/Guide/dev-conventions.md` 同步**：「强制规范」小节标题由「来自 CLAUDE.md」（该文件在仓库中不存在，长期错误指向）改为「摘要」并声明权威版本与冲突时的取舍，6 条扩为 11 条逐条对齐；「提交前检查」小节补入两个门禁脚本命令与"非零退出必须修到通过"要求（原小节仅有 `docker-compose up`）。
- 🗂️ **历史日志目录不迁移**：旧写法保持原样（CHANGELOG 已有大量指向链接，迁移将造成批量死链），以"新建一律合规"而非"存量重整"收敛漂移。
- ⏭️ 版本号顺延说明：本次任务进行期间另一会话已占用 V3.4.42 / V3.4.43，按规范"撞车后完成者顺延"取 V3.4.44。
- 📝 详见 `Docs/LLM_record/26-07/2026-07-26/2026-07-26-force-command-rewrite.md`（新格式首例）。

### V3.4.43 (2026-07-26) — 修复规划 Sprint 首批落地（P0-2 / P0-3 / P1-3）

- 🔧 **P0-2 类型断裂修复**：`stores/layer/layerHelpers.ts` 的 `StandardLayerCapabilities` 补 `edit?: boolean` 声明（V3.4.9 编辑泛化引入 `capabilities.edit` 消费但未声明，为全库唯一 tsc 业务错误）；`tsc --noEmit` 过滤 cesium 环境噪音后业务代码归零。
- 🗄️ **P0-3 OAuth ticket 落库（多 worker 安全）**：`api/auth/schema.py` 新增 `oauth_tickets` 表（ticket PK / kind / provider / payload JSON / expires_at + 过期索引）；`oauth.py` 的 `create_oauth_ticket` 落库并顺带清理过期行，`consume_oauth_ticket` 以 DELETE rowcount 判定唯一占有（并发/跨 worker 同票仅一方成功），过期与类型不匹配均 400 且票已销毁防重试爆破；移除进程内存 dict 与 threading 锁。内存 SQLite 语义单测 5 场景（正常消费/重复消费/类型不匹配/过期/创建时清理）全过。
- 🧹 **P1-3 日志卫生**：前端业务代码 `console.log` 归零——vendored `cesium-navigation/ResetViewNavigationControl` catch 分支 log→warn 并携带错误对象；`useMapSwipeTest.ts`（8 处）定性为自带 `eslint-disable no-console` 声明的开发测试工具（无生产引用），保留不改。
- ✅ **验证**：py_compile（oauth/schema）+ ESLint 改动文件零告警 + 配置门禁七项全绿 + 规划文档三项勾选（含版本与日志链接）。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-p0-fixes-batch.md`。

### V3.4.42 (2026-07-26) — 天空 Tyndall 伪值输入修复 + GeoTerrain 语义 + BSM 层参数运行时同步

- 🐛 **天空 shadowLength 伪值(移植遗留正确性 bug)**:AtmospherePostProcess 默认 `_shadowLengthEnabled=true` 而管线从未注入纹理,uniform 兜底到 transmittance LUT → 天空辐射每帧被喂入"把透射率查找表当阴影长度"的伪值(0~2.5km 随屏幕 UV 变化)。修复:启用门控改为"开关且纹理存在";修复后 BSM 开启落入 march 兜底 → 仅消费像素(isSky/applyGround)执行、步数 64→24,天空丁达尔由垃圾输入变为正确 BSM 暗带。
- 🐛 **GeoTerrainProvider childTileMask 语义修正**:`_rectangles` 恒空 → mask 恒 0 与 getTileDataAvailable 恒 true 矛盾,靠 Cesium availability 优先才未出错;改为 `level+1 < bottomLevel ? 15 : 0` 明确语义并删除死代码。
- 🐛 **BSM 层高/密度剖面运行时同步**:面板改层高后云影层高不再错位(此前 pass 创建后固化);经 updateDynamicParams 值级检测接入签名门控,不变零开销。
- 📝 1.4 天地图 bottomLevel 放宽评估:留待真机验证,记录于日志。日志按 Force_command v2 新路径:`Docs/LLM_record/26-07/2026-07-26/2026-07-26-round1-tyndall-terrain-bsm.md`。

### V3.4.41 (2026-07-26) — P0 静态打靶：两项预判 bug 证实与修复

- 🐛 **偏好默认底图特殊 preset 过滤**：`custom`（需配套 URL）与 `local_tiles_preset`（依赖本地环境）不可作为偏好——store 新增 `isBasemapPreferenceSelectable` + `readCachedPreferredBasemap` 读取时过滤（已存脏值刷新即免疫，2D/3D 消费方零改动自动生效），偏好下拉同步过滤防再存；过滤断言 4/4 通过。
- 🐛 **账号中心全屏层级还原**：z-index 令牌化时 3000→2200 丢失整屏覆盖语义，扫描证实与三处浮层同层（其一 !important）；theme.css 新增 `--z-overlay-top: 2400` 档，全屏账号中心改用。
- ✅ 验证：compiler-sfc/TS transpile/ESLint 零告警；规划文档 P0 表已标注两项结论，其余三项待实机（Chrome 扩展连接后执行）。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-p0-static-bugfixes.md`。

### V3.4.40 (2026-07-26) — Phase 1 速胜三项（B2 extent 滞后 / B5 注释纠偏 / B6 统计字段记忆）

- 🐛 **B2 · 几何编辑后视图筛选用过期范围**：features 重赋值 → revision 递增 → 慢路径重建，但内容签名不含几何 → 签名相同 → 新快照被守卫拒绝替换 → extent 残留。修复：`upsertDatasetSnapshot` 写回缓存前判定 `revisionChanged`，revision 已变化时以上游契约为准强制替换，签名兜底仅服务于无 revision 来源。
- 🆕 **B6 · 属性表统计字段按图层记忆**：组件内 `statsFieldMemory` Map，切回图层恢复上次选择（字段仍存在时），否则回退首个数值列。
- 📝 **B5 · email_service 注释纠偏**：`_smtp_config` 文档字符串改为 lru_cache 快照语义（配置变更需重启生效）。
- ✅ ESLint（useAttrStore.ts / AttributeTable.vue）零告警、py_compile 通过；详见 `Docs/LLM_record/26-07-26/2026-07-26-phase1-quickfix-b2-b5-b6.md`。

### V3.4.39 (2026-07-26) — 修 Bug 与优化规划落档（P0–P3 分级 + Sprint 排期）

- 📋 **新增 `Docs/TODO/bugfix-optimization-plan.md`（滚动维护）**：基于全库证据盘点——TODO/FIXME 扫描（5 处，均为 cesium-navigation 上游遗留）、`tsc --noEmit` 全量（1 个真实业务错误）、近日维护日志风险归集、大文件统计（5 个 2000+ 行）、后端安全面走查（CORS/`allow_origins=["*"]`、OAuth 内存 ticket）。
- 🔴 **P0（1 天内）**：实机回归欠账六项合并清单（当日大改验证闭环 → git 提交）；`layerTreeBuilder.ts:389` `capabilities.edit` 类型断裂修复；OAuth 内存 ticket 多 worker 隐患（方案：落 SQLite 短表 TTL 120s）。
- 🟠 **P1（本周）**：CORS 全开收敛为 L1 白名单 key `CORS_ALLOWED_ORIGINS`（走统一 loader + 门禁登记）；tileset 透明度×材质模式 style 单点合成收编；前端 9 处 `console.log` 清零。
- 🟡 **P2（下周）**：罗盘 4323 行元数据 JSON 化懒加载（先 analyze 定位 chunk）；矢量透明度扩 `PolylineOutlineMaterialProperty`；高德低级 API → v5 高级版（faq 遗留 TODO 收编）。
- 🔵 **P3（穿插）**：五大巨型文件渐进拆分表（CesiumToolPanel 2686 / TOCPanel 2499 / RegisterView 2198 / MapContainer 2041 / HomeView 2011，原则：只搬不改、每次一个一份日志）；cesium-navigation 上游 tracking TODO 挂起观察。
- 🗓️ 附三个 Sprint 执行顺序与逐项工作量/验收标准；每完成一项在计划文中勾选并链接日志。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-bugfix-optimization-plan.md`。

### V3.4.38 (2026-07-26) — 天地图地形解码下放 Worker + ArcGIS 二次调优 + 风场收尾

- ⚡ **天地图地形（默认地形）解码下放 Worker**：`GeoTerrainProvider` 的 pako inflate + 64×64 逐像素高程编码原在主线程（每瓦 0.6~2.5ms，瓦片风暴期堆积卡顿，与 ArcGIS LERC 同类问题）；抽通用 `decodeWorkerPool.js`（round-robin/Transferable/失效拒绝挂起并永久回退），新增 `geoTerrainDecode.worker.js`，ArcGIS 的 LERC 池迁移至共享实现（行为不变）；`_transformBuffer` 长度异常改显式 reject（原 null 直传 HeightmapTerrainData 会构造异常）。
- 🎚️ **ArcGIS 二次调优**：解码离开主线程后参数下探——层级硬顶 11→12（~9.5m）、SSE 静态4/移动8 → 3/6，山区细节提升一级。
- 🐛 **风场 vendored 库缺陷修复**：`removeEventListeners` 用 `.bind()` 新函数移除监听永远失败（销毁后 camera.changed/resize 监听残留泄漏）→ 缓存 bound 引用；`camera.percentageChanged=0.01` 全局副作用（影响全应用 camera.changed 频率且销毁不恢复）→ 快照并在销毁时还原。
- 🧹 **构建产物清理**：删除 cesium-wind-layer 未引用的 CJS 产物 index.js/index.js.map 与失真 sourcemap、重复类型声明（引用核查仅 index.mjs 在用）。
- 📝 **Force_command.md 纠偏**：写死的"当前版本 V3.4.1"改为以根 README 为唯一权威来源，避免误导后续会话。文件树已同步。详见 `Docs/LLM_record/26-07-26/2026-07-26-terrain-round2-wind-cleanup.md`。

### V3.4.37 (2026-07-26) — 交接文档 handover.md（接手必读入口）

- 📘 **新增 `Docs/Guide/handover.md`**：定位「导航 + 独家知识」，不重复既有文档——三十秒项目认知与十分钟跑起来；按问题类型的文档地图（配置/OAuth/结构/架构/改动溯源/规范六类入口）；三大核心架构速览（三层配置数据流与新增 key 流程、统一图层管理「元数据入店句柄留场」与双入口数据流、3D 功能模块文件夹范式含按钮控件约定）。
- 🗺️ **高频修改场景 → 代码坐标表**：加后端 API / 加底图源（双文件对称）/ 加 3D 工具模块 / 改 TOC / 改 Admin / 改 Agent / 版本号，七类场景直达入口文件。
- 🛡️ **门禁与提交五步流程**：两个 Check 脚本 + ESLint/tsc + Force_command 日志版本要求 + git 权限归属。
- ⚠️ **8 条「别处没写的坑」**：Cesium/OL 对象禁入 Vue 响应式、根 env 双端共读与容器重建、.env.production clone 必改、tileset 透明度与材质互写语义、JSDoc 内 `*/` 陷阱、多会话版本撞车顺延惯例、挂载盘慢命令、保留账号策略。
- 🔭 **已知边界与候选增强**：待实机回归汇总指引、存量 tsc 错误说明、TOC 三维属性表/分析导出/Demo 剩余候选。
- 🔗 **导航登记**：README 开发文档表新增行（置于结构详解之后）；project-structure Guide 树同步。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-handover-doc.md`。

### V3.4.36 (2026-07-26) — 面板设计令牌推广（UI 治理·续）

- 🧱 **四个地图浮层面板接入 --panel-\* 令牌**：SpatialAnalysisPanel、AdministrativeDivisionPanel、ControlsPanel（含卷帘底图选择对话框）、MapControlsBar 的面板框架统一替换为 `var(--panel-bg)` / `var(--panel-radius)` / `var(--panel-shadow)` + 品牌描边 `rgba(--brand-primary-rgb, 0.12)`（背景/圆角/投影为同值替换，默认主题零视觉差）。
- 🎨 **绿色家族语义归一**：沿用 DrawPanel 试点映射（#e8f0e8→--bg-brand-light、#f6faf6→rgba(brand,0.04)、#d44/#fff0f0/#ffd0d0→danger 系等），四文件共 30 处替换；蓝色主题下这批浮层面板首次完整联动。
- ✅ **验证**：4 个组件 compiler-sfc 编译通过、ESLint 零告警。至此 ControlsPanel 面板族群（Draw/Measure/SpatialAnalysis/District/主容器）令牌化全部完成；后续仅剩 Routing/Cesium 面板与 --toc-* 合流。
- 📝 补记于 `Docs/LLM_record/26-07-26/2026-07-26-ui-theme-token-unification.md`。
- 📦 **UI/UX 工作流交接文档**：新增 `Docs/LLM_record/26-07-26/2026-07-26-handover-ui-ux-workstream.md`（本线七个版本条目汇总、四组新架构约定〔设计令牌/Chat 结构/编辑引擎/偏好消费模式〕、关键文件坐标、六条核心实机回归项、分优先级待办、日志索引）；`Docs/Guide/handover.md` 同步挂接（新增 §4.4 UI 线速览 + 高频场景表两行），与同日「OAuth/属性表/架构治理」线交接文档互补。

### V3.4.35 (2026-07-26) — 矢量数据透明度（统一图层管理·二期收官）

- 🎚️ **矢量 DataSource 透明度落地**：`dataSourceDisplay.js` 新增 `applyVectorDataSourceOpacity`——遍历实体对 point/billboard/label/polyline/polygon 的颜色属性与 `ColorMaterialProperty` 材质做 alpha 缩放；geojson/kml/czml/shp 全类型生效。
- 🧠 **原色快照（可反复调节不衰减）**：`WeakMap<DataSource, Map<entityId, snapshot>>` 首次调节时快照原始颜色，之后始终以「原始 alpha × 系数」计算，杜绝二次缩放衰减；WeakMap 随句柄 GC 无泄漏。
- 🎬 **动态属性防守**：`isConstant === false` 的颜色属性（CZML 时间动画等）自动跳过保留动画语义；非 `ColorMaterialProperty` 材质（贴图/特效线）不触碰。
- ⚡ **rAF 合并**：滑杆高频拖动时同一 DataSource 一帧只重算一次（万级实体不卡顿），应用后经 `onApplied` 回调补 `requestRender`，按需渲染模式即时生效。
- 🔓 **能力放开**：`cesiumLayers` store 的 `OPACITY_SUPPORTED_TYPES` 扩至全部 7 类，卡片与 TOC「三维数据」节点透明度滑杆对矢量自动出现；设计文档能力矩阵同步（决策点 4 闭环）。
- ✅ **验证**：3 个改动文件 ESLint 零告警；实机回归清单见维护日志（反复 0↔100% 无衰减、CZML 动画不冻结、万级点拖动流畅）。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-vector-datasource-opacity.md`。

### V3.4.34 (2026-07-26) — ControlsPanel 目录代码优化（日志监控性能 + 参数缺陷）

- ⚡ **LogMonitor 性能三连**：v-for key 由 index 改稳定自增 id（头部裁剪后 index 整体前移致全列表重 patch，高频日志每帧 diff 2500 行 DOM 的热点）；日志条目 `Object.freeze` 跳过深响应式代理（渲染读取零 proxy 开销）；裁剪改为超限 10% 批量执行（避免每帧 O(n) 头部搬移）。
- 🔌 **SSE 断线自动重连**：`onerror` 不再"一错即停"（旧逻辑连用户意图一并置停，需手动重开），保留 streamDesired、状态点转 pending、3s 退避自动重连；手动"停止"才真正关闭。LOCAL 判定补 127.0.0.1/::1。
- 🐛 **ControlsPanel 参数缺陷**：`message.warning('未识别的 Action:', action)` 第二参被当 options 吞掉 → 模板字符串；重复 vue import 合并。
- ✅ 审查通过不改动：DrawPanel/MeasurePanel（V3.4.5 注册表驱动）、SpatialAnalysisPanel（结构统一无热点）、AdministrativeDivision 两件套（纯函数过滤 + 懒加载）。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-controlspanel-optimize.md`。

### V3.4.33 (2026-07-26) — Cesium 统一图层管理落地（两步走全量实施）

- 🗂️ **元数据店 `stores/layer/cesiumLayers.ts`**：CesiumLayerRecord（id/name/type/visible/opacity/supportsOpacity，禁含 Cesium 对象）+ `syncFromImport` 差量同步（保留用户改过的元数据）+ `registerAdapter/unregisterAdapter`（容器挂载注册场景回调、卸载注销并清档）；「元数据入店、句柄留场」原则落地，句柄仍由 `loadedDataSources` 持有。
- 🌲 **TOC「三维数据」分组（第二步）**：`cesiumLayerNodeBuilder.ts` 将记录映射为 `toLayerNode` 契约节点（id 前缀 `cesium:`，actions 只开 zoom/remove，attribute/edit/style/export 全关）；`useLayerStore.layerTree` 树顶拼接分组（records 空自动消失 → 2D 模式天然隐藏）；动作经 `composables/map/toc/actions/cesiumTocActions.js` 分流器在 `handleLayerTreeAction` 顶部拦截直调 store——可见性/透明度/重命名/`zoom-layer`/`remove-layer` 全接通，2D 链路与 HomeView 事件零改动。
- 🎛️ **数据页签卡片升级（第一步）**：Eye/EyeOff 显隐开关、透明度滑杆（仅 supportsOpacity 类型显示，复用 tileset-slider 设计语言）、双击标题重命名（Enter/blur 提交、Esc 取消）、隐藏态卡片降透明呈现；卡片与 TOC 同读一个 store，两处操作实时互通。
- 🔧 **类型适配器 `dataSourceDisplay.js`**：显隐统一 `.show`（TIF 同步 heightMesh 伴生网格）；透明度 tif→`ImageryLayer.alpha`、gltf→`Model.color` 白色乘 alpha、3dtiles→`Cesium3DTileStyle` 合成（alpha=1 清空还原交回材质模式，互写语义=最后操作生效）；矢量类透明度按设计留二期。
- 🔌 **容器接线**：`CesiumContainer` watch 导入列表差量入店 + 注册 adapter（setVisible/setOpacity/flyTo/remove，`requestRender` 即时生效）+ 卸载注销清档。
- ✅ **验证**：8 个新改文件 ESLint 零告警（修复 Eye 重复导入）；全项目 tsc 中本次 TS 文件零错误；设计文档状态更新为已实施。实机回归见维护日志测试方案。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-cesium-unified-layer-mgmt-impl.md`。

### V3.4.33 (2026-07-26) — 用户中心偏好设置真实落地

- 🗺️ **默认底图生效**：`MapContainer` 初始化底图优先级重排——URL `l=` 显式参数 > 用户偏好 `default_basemap`（runtime 缓存同步读取，不阻塞地图启动；经 `getLayerIndexById` 校验非法 id 自动回退）> 管理员全局默认 `default_basemap_index`。
- 📏 **单位制生效**：新增 `utils/units.js`（偏好 unit_system 的统一消费入口：`readPreferredUnitSystem / formatDistanceMeasure / formatAreaMeasure`）；测量工具 `useDrawMeasure` 的长度/面积格式化接入——公制 m/km、m²/km² ↔ 英制 ft/mi、ft²/acre；保存偏好后下一次测量即时生效；8 组换算断言单测通过。
- 🤖 **偏好 Agent 模型生效**：`useChatAgentConfig` 三条模型选择链路接入 `readCachedPreferredAgentModel`——个人 Key 模式模型挑选、后端代理模式模型回退、模型列表补齐链，优先级统一为「账号偏好（在可用列表中时锁定优先）> 后端配置 > 本地上次选择 > 首个可聊模型」。
- 🌐 **语言项如实化**：`html lang` 标记经 store 的 `applyRuntimePreferences` 已生效；完整多语言界面明确标注为后续建设，不做假实现。
- 🌍 **3D 侧默认底图同步生效（续）**：确认 2D/3D 底图共用同一 preset id 体系（`URL_LAYER_OPTIONS = BASEMAP_PRESETS.map(p => p.id)`，偏好存的就是 preset id，零换算）；store 新增导出 `readCachedPreferredBasemap()`（与 readCachedPreferredAgentModel 对称），2D `MapContainer` 改用该函数（删除私有 helper），3D `CesiumContainer` 启动链接入相同优先级——URL `l=` 恢复 > 用户偏好（`URL_LAYER_OPTIONS.includes` 校验）> 管理员 `default_basemap_index`；偏好命中时跳过管理员默认接口调用。
- ✍️ **偏好页描述纠偏**：四项描述改为准确生效范围（底图注明"分享链接参数优先"、单位制列明具体单位、模型注明"可用列表中时生效"、语言注明现状）。
- 🐛 **顺手修复**：账号中心头部全屏/刷新钮在品牌渐变横幅上对比度不足（半透明白 14% 几乎不可见）→ 实底白钮 + 品牌色图标 + 投影。
- ✅ **验证**：3 个 JS 模块语法 + 3 个 Vue 组件 compiler-sfc 编译通过；ESLint 全部改动文件零告警；units.js 公英制换算 8 断言全部通过。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-preferences-implementation.md`。

### V3.4.32 (2026-07-26) — 全局消息灵动岛二轮打磨（交互与队列策略）

- 🖱️ **整岛悬停暂停**：暂停语义从单条提升到整岛（指针入岛暂停全部计时、移出统一恢复），阅读时邻条不再在脚下消失；进度条经 `.toast-list:hover` play-state 与计时器同步冻结。
- ⏳ **自动关闭进度条**：每条底部 2px 进度线，动画时长绑定实际调度寿命 `_lifeMs`（含错峰偏移，与计时器严格同相位；resume 走剩余时长不改写）；纯 CSS transform 动画零 JS 逐帧成本；`prefers-reduced-motion` 隐藏。
- 🔢 **合并计数徽标**：dedup 命中不再改写文本追加"（共N条）"，改为图标角标 ×N；徽标与进度条按 `_dedupCount` 重键，合并时进度条重走一轮（续时可视化）。
- 🛡️ **快排豁免**：高压期 error/warning 至少保留 2500ms（原一刀切 800ms 闪过导致错误看不到），success/info/soup 仍 800ms 快排。
- 📦 **队列硬上限**：MAX_QUEUE=8，超限优先淘汰最旧的低优先级消息（保 error/warning），被淘汰消息触发 onClose 并清理 dedup 缓存——批量导入等极端 burst 不再无限积压。
- ✨ **进场级联**：同帧 burst 按列表序 45ms 错峰进场（transition-delay + CSS 变量），leave/move 不延迟。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-message-island-polish-round2.md`。

### V3.4.31 (2026-07-26) — 前端架构快赢三项（barrel 规范 + 结构树门禁 + api 收敛标注）

- 📐 **barrel 双层注册成文**：`composables/map/features/README.md` 新增强制规范——转发链为 map/index → 领域 barrel → 模块，`features/index.js` 不在链上；只注册单层会运行时 undefined 且 ESLint 不报错（V3.4.29 实踩成文）。
- 🛡️ **结构树漂移门禁**：新增根目录 `CheckStructureTree.py`（frontend-structure.md ⇄ frontend/src 按文件名双向 diff，漂移退出码 1），与 CheckConfigRegistry.py 同族；首跑即检出 26 项漏登记 + 3 项幽灵条目，价值当场验证。
- 🧹 **api/ 收敛标注**：`backend.js` 转发壳标注 DEPRECATED（删除后 `api/backend` 无后缀导入自动解析 `backend/index.js` 零改动兼容，待用户 `git rm`）；`api/weather.js`（高德天气前端业务封装）与 `api/backend/weather.js`（后端天气代理）同名两义以头注释 + 树注释消歧。挂载环境禁止 rm/mv，物理删除/改名降级为标注 + 用户命令。
- 🗺️ **评审路线分级**（详见日志）：T2 utils(21 文件)/features(41 文件) 平铺分域、dataImport 双目录消歧；T3 容器二轮拆分、Cesium 库级代码迁 src/lib、TS 化（js:ts=257:85）+ vue-tsc 门禁。
- 🔗 **barrel 链两层化（T1 后续落地）**：`map/index.js` 直接 `export * from './features'`，替代三个领域 barrel 的转发（重名项经核验均为 ESM 同源绑定不歧义；features/index 补齐 `tileHDRendering` 两项缺口）；新增模块注册从"双层"简化为"仅 features/index.js 一处"（README 规则同步改写，领域 barrel 保留给直接导入方）；覆盖性回归——旧链路全部导出在新链路可达（62 项）、ESLint 零告警。
- ✅ **漂移清零（后续补记）**：门禁首报的 26+3 项已全部处置——6 个真实新文件补录（cesiumTocActions/cesiumLayerNodeBuilder/cesiumLayers/dataSourceDisplay/index.d.ts/units.js）、1 处大小写修正（fluidRuntime.js）、20 个资产文件归入脚本「概括目录豁免」（Explanation/themes/types/svgPaths/shaders 保持目录级登记）、散文与注释误报（Three.js 等）通过"仅扫树条目本体"修复；终态 382 ⇄ 382 双向零漂移，退出码 0。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-frontend-architecture-quickwins.md`。

### V3.4.30 (2026-07-26) — 全局消息灵动岛首屏队列修复 + UI 打磨

- 🐛 **首屏队列滞留根因（串行化调度）**：`useMessageIslandMotion` 把每条新消息的关闭时刻排到"最晚关闭时刻 + 自身完整 duration"之后（严格串行），首屏 burst N 条时第 N 条停留 N×duration（5 条 3s 消息最后一条挂 15s+），岛屿长期占屏、消息一条条慢慢爬。改为**并行计时 + 250ms 错峰**（`closeAt = max(now+duration, latest+250ms)`），burst 3 条 3.0/3.25/3.5s 全清，保留先来先走顺序感。
- 🐛 **防抖合并不刷新计时器**：dedup 命中更新了 duration 但 motion 侧跳过已有 meta → 合并计数在涨、消息仍按首条时刻关闭。watcher 跟踪 `_dedupCount` 变化重启计时；hover 暂停中仅刷新剩余时长不打断暂停。
- 🎨 **UI**：岛底新增"还有 N 条提示…"队列积压徽标（传 `state.queue` 引用保持响应式）；补齐 `message-host-top-right` 兜底样式（此前默认 position 无 CSS，fixed 无偏移位置未定义）；enter/leave blur 8/10→4/6px、backdrop 28→20px（首屏多条同进出时模糊叠加是掉帧大户）；中文标题补字体栈避免 Cinzel 拉丁衬线不可控回退。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-message-island-queue-ui.md`。

### V3.4.29 (2026-07-26) — MapContainer / CesiumContainer 容器瘦身·第一轮

- 🧩 **抽离原则**：行为零变化的机械抽离——函数体逐行搬移，宿主作用域引用改为 factory 注入（ref 传引用、模块级 let 传 get/set 访问器）；`monitorLayerTimeout`/`switchLayerById`/`emitBaseLayersChangeBatched` 等声明晚于工厂调用点的依赖以 getter 延迟解析（沿用仓库既有晚绑定写法），全部注入依赖逐一核对 TDZ。
- 🗺️ **MapContainer 2222→2080 行**：新增 `composables/map/features/useRuntimeMapTokenPool.js`（运行时天地图 token 池：应用 token 并迁移图层可见性/透明度、启动水合、主 token 失效切备用并重试受影响图层）与 `useSharedEntryResolver.js`（分享链接入口识别 s=1/旧版 from·shared + 启动问候逆地理编码）。
- 🌐 **CesiumContainer 1053→915 行**：新增 `composables/dataImport/useCesiumDataOpsHandlers.js`——13 个数据操作事件处理器转发层（导入/移除/定位/清空/重定位/拉伸高程/贴地高度/样例城市/材质切换/ZIP·文件夹导入/GLTF 坐标弹窗确认取消）。
- 🔗 **barrel 双层注册**：`features/index.js` 与领域 barrel `basemapSystem.js` 同步登记（转发链 map/index → 领域 barrel → 模块，单层注册不可达）。
- ✅ **验证**：两容器 + 三新模块 + 两 barrel ESLint 零告警；barrel 转发链可达性校验通过。
- 🗺️ **后续路线图**（见日志）：MapContainer 剩余 runDeferredStartupTasks/getInitialViewState/activateInteraction/getMapExtent 等簇、CesiumContainer 启动簇与大气参数簇，可继续压至 ~1200/~500 行。
- 🧩 **二轮首簇落地（后续补记）**：抽离 `useStartupViewResolver.js`（getInitialViewState + applyDeferredUrlParams 启动视图解析簇），MapContainer 再 -57 行（2097→2040 区间）；两层 barrel 链下仅需登记 features/index.js 单处；`LocalDev.bat` 接入两个门禁脚本 advisory 运行（where python 守卫、不阻塞启动）；ESLint 零告警。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-container-components-slimming-round1.md`。

### V3.4.28 (2026-07-26) — 账号中心 UI 重设计（实用性 + 观感双修）

- 🧱 **实用性根因修复**：内容区固定 `height: 210px` 改为 `min-height: 280px; max-height: min(58vh, 540px)` 自适应视口——原先所有页签都挤在 210px 小窗里滚动，信息几乎不可读；全屏模式与移动端断点（52vh）同步适配。
- 🎨 **壳样式单套化**（`FloatingAccountPanel.vue`，模板零改动）：移除"暗色翡翠玻璃基底 + 浅色薄荷覆盖"两套样式叠罗汉与过时的 clip-path 切角，重写为白卡 16px 圆角 + `--panel-shadow`；头部升级品牌渐变横幅（经纬网格纹理与注册页同 DNA），头像白圈框、角色白胶囊徽章、全屏钮半透明白；导航改干净下划线式（品牌色圆条）；页脚退出钮红描边浅底；FAB 胶囊精简发光效果；Admin/API 面板引用的 `--acc-*` 变量映射到主题令牌保留兼容。
- 📊 **OverviewTab 重写**：三张大数字统计卡（图标底色块 + tabular-nums）；「今日 AI 配额」可视化进度条（用量 >80% 转警示橙、不限额显示半透明满条）；个人信息紧凑行（虚线分隔）；全站实时改四列 mini 网格 + 管理员联系行；留言板输入/按钮/列表全部卡片化。
- 🔐 **Security/Preferences 样式单套浅色化**（模板零改动）：分区标题品牌左条；输入框 42px 圆角 10 + 聚焦图标联动变色；OAuth 绑定钮白卡 + 品牌图标色（Google 蓝/GitHub 黑）；游客/管理员提示卡浅琥珀化；偏好项白卡行、主题选择卡选中环、头像圆环选中态 + 绿色勾角标、保存按钮渐变化。
- ✅ **验证**：4 个文件 compiler-sfc 编译通过、ESLint 零告警、模板类名与样式选择器覆盖复查通过（补齐 .message-time）。
- ⚡ **二轮实用性打磨**：头部新增手动刷新钮（统计/实时/留言一键拉齐，加载中旋转）；头部下方新增速览条（剩余配额 / 本次在线时长 / 全站在线人数三枚胶囊，不滚动即可看到最常查信息）；Esc 分级退出（先退全屏再关面板）；总览页——统计数字千分位、「已陪伴 N 天」徽章、留言相对时间（刚刚/x 分钟前/昨天，悬停看完整时间）、留言作者彩色首字头像、留言 200 字上限 + 字数计数（临近上限转警示色）+ 空内容禁用发布、管理员联系方式一键复制（✓ 反馈）；安全页——三个密码框均加明文显隐切换；修复上轮 splice 行尾检测转义 bug 造成的 Security/Preferences 混合行尾（三个 Tab 统一 CRLF）。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-user-center-ui-redesign.md`。

### V3.4.27 (2026-07-26) — Cesium 统一图层管理设计文档（评审稿，未实施）

- 📘 **新增 `Docs/Architecture/cesium-unified-layer-management.md`**：针对「Cesium 导入数据缺统一图层管理、与 2D TOC 割裂」的完整设计——现状能力矩阵（2D TOC capabilities 契约 vs Cesium loadedDataSources 半套能力）、目标/非目标、两步走总体设计（①记录标准化 + 可见性/不透明度/重命名补齐 + Pinia 元数据店 ②cesiumLayerNodeBuilder 对齐 toLayerNode 契约挂进 TOC「三维数据」分组）。
- 🧱 **核心原则「元数据入店、句柄留场」**：Pinia 只存可序列化元数据，Cesium 对象由 useCesiumDataImport 内部 Map 持有，store action 经 CesiumContainer 注册的 adapter 回调触达句柄——杜绝 Vue 深代理 Cesium 对象。
- 🗺️ **类型×能力矩阵**：visible/opacity 按 DataSource.show / ImageryLayer.show+alpha / Model.show+color / Cesium3DTileset.show+style 分型实现；标注 tileset opacity 与既有材质模式互写 style 的风险与单点合成对策。
- 🔀 **动作路由设计**：TOCPanel 按 `node.engine==='cesium'` 分流直调 Pinia（沿用既有直更先例），HomeView 事件链与 2D 路径零改动；含 viewer 销毁时序、TIF 双句柄、TOCPanel 回归等风险对策与工作量评估（两步合计 1.5–2.5 天）。
- ❓ **4 个待评审决策点**：分组内平铺 vs 按类型二级分组、2D 模式隐藏 vs 置灰、切 2D 保留 vs 清空、矢量类 opacity 是否一期覆盖。评审通过后实施。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-cesium-unified-layer-mgmt-design.md`。

### V3.4.26 (2026-07-26) — 水体流体「清除」未还原场景状态修复

- 🐛 **根因**：`prepareScene` 在开始选点时即翻转 8 个全场景开关（HDR/阴影/全球光照/地面大气/天空大气/雾/MSAA 4/对数深度）并添加全屏大气后处理（"一打开就有一层效果"）；「清除」走 `cleanup(false)` 跳过 `restoreScene`，唯一还原入口 `closePanel` 在 headless 集成下不可达 → 清除后整屏效果层残留。
- ✅ **修复**：`clearFluid()` 改为 `cleanup(true)`——清除水体同时还原场景快照；快照在还原时置空，反复 捕捉/清除 无状态污染。`FluidRenderer.destroy()`（primitives/监听/纹理）经查完整无需改动。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-fix-fluid-clear-restore.md`。

### V3.4.25 (2026-07-26) — ArcGIS 地形卡顿底层修复（LERC 解码下放 Worker）

- 🐛 **根因**：Cesium 原生 `ArcGISTiledElevationTerrainProvider.requestTileGeometry` 在**主线程同步**执行 `LercDecode.decode`（每瓦 257² 约 2~6ms），缩放/飞行时 30~80 瓦并发使主线程被解码占满 100~400ms → 拖动/缩放明显卡顿；此前的层级硬顶/SSE 补丁只减少解码次数，未解决"解码在主线程"。
- ⚡ **修复**：`ArcGISTerrainProvider` 包装器重写 `requestTileGeometry`——主线程经 `inner._resource.getDerivedResource` 派生瓦片请求（保留 RequestScheduler 节流/取消）→ ArrayBuffer Transferable 零拷贝送 LERC Worker 池（npm lerc 3.0.0 纯 JS，2 实例 round-robin）解码、nodata 掩膜填 0 → 主线程仅构造 `HeightmapTerrainData`（structure 运行时读内部值兜底默认）。新增 `terrain/lercDecode.worker.js`。
- 🛡️ **健壮性**：Worker 池为模块级共享单例（反复切换地形不重复建 Worker）；Worker 创建失败或运行期 onerror → 拒绝全部挂起请求并永久回退原生主线程路径（行为同旧版）；解码失败 reject 交由 Cesium 正常瓦片失败/上采样处理；增量 TileAvailability 与层级硬顶 11 保留。
- 🎚️ **SSE 补丁放宽**：解码离开主线程后，`applyTerrainSceneFlags` 的 ArcGIS 专项 SSE 由 静态6/移动12 放宽为 静态4/移动8——地形更细且移动期不再有解码突发顾虑。
- 📝 文件树同步 frontend-structure.md；详见 `Docs/LLM_record/26-07-26/2026-07-26-arcgis-terrain-lerc-worker.md`。

### V3.4.24 (2026-07-26) — Cesium 三维分析模块：通视 + 限高（Demo 移植集成）

- 🆕 **`components/Cesium/Analysis/` 独立文件夹模块**（5 文件，viewer/Cesium 注入式零直接依赖）：`analysisMath.js` 共享纯函数（pickPosition→globe.pick 拾取兜底、大圆推算、扇形顶点生成，去 turf 依赖）；`visibilityAnalysis.js` 通视分析器；`heightLimitAnalysis.js` 限高分析器；`analysisModule.js` 声明式 GUI 控件；`index.js` 运行时工厂（懒实例化/控件分发/销毁）。
- 👁️ **通视分析**：「📍 地图选点」拾取观察点（自动 +1.5m 防嵌入）后，在起止方位角扇区内逐角度 `scene.pickFromRay` 射线求交（排除自身辅助实体），命中距离内拆分绿色可见段 + 红色遮挡段（depthFail 半透明），附半透明覆盖扇形；半径/步长/方位角/颜色/线宽实时可调，状态行报告射线与遮挡计数。
- 🏙️ **限高分析**：`ClassificationPrimitive`（CESIUM_3D_TILE）对分析区域内超过限高的建筑表面染色 + 黄色截面框（CallbackProperty 跟随参数）；「📦 自动框选」按场景第一个 3D Tileset 包围球生成矩形区域、推荐限高并飞行定位；「✍️ 手绘区域」左键加点右键结束（≥3 点）；限高/颜色/不透明度/截面框开关实时可调。
- 🎛️ **统一 GUI 接口接入**：模块经 `createAnalysisModule` 声明式控件注册进 3D 高级控制台「模块」页签（LilGuiControls 渲染），新增按钮型控件（type:'button'，value 为稳定空函数走 lil-gui 函数控件原生按钮，动作在 `useCesiumToolModules` 按 controlId 分发）；开关关闭即销毁分析器（实体/事件 handler 全量释放），`cleanupTools` 卸载时兜底销毁。
- ✅ **验证**：新增 5 文件 + 改动 2 文件 ESLint 零告警（修复 JSDoc 内 `*/` 提前终止块注释的解析错误）；事件链核对闭环（featureModules 仅排除 scene、emitControlChange 仅对 range Number 化、按钮函数值原样透传）。实机回归见维护日志测试方案。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-cesium-analysis-visibility-heightlimit.md`。

### V3.4.23 (2026-07-26) — 属性表表头/内容列对齐修复

- 🐛 **错位根因**：表头与每一数据行是独立 grid 容器，`minmax(140px,1fr)` 弹性轨道在各自容器宽度内解算；数据行绝对定位（不参与父级 intrinsic 尺寸）且带 `min-width: max-content`，长内容行被撑得比表头宽 → fr 轨道解算不一致 → 列边线系统性错开。
- ✅ **确定性像素列宽**：全列 px 轨道（用户拖拽宽 > 类型默认宽：number 120 / date 132 / boolean 100 / 其余 170），容器总宽由列宽求和内联设定（`min-width:100%` 保证窄表表头铺满）；两 grid 轨道逐像素一致，对齐与容器宽度彻底解耦；移除四处 `max-content` 与弹性轨道。
- 🦓 **斑马纹稳定**：`:nth-child(even)` 在虚拟滚动下只数可视切片、滚动时条纹漂移，改为数据行号驱动的 `row-even` 类。
- 🔧 列宽拖拽起始值改状态解析（删除 DOM 测量）；字段配置内页表双容器共享同一定宽滚动容器、不受此 bug 影响，保持原样。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-attribute-table-column-alignment-fix.md`。

### V3.4.22 (2026-07-26) — 属性表三轮优化：图层内容修订号契约 + CSV 导出

- ⚡ **修订号（revision）契约**：`useManagedLayerRegistry` 在唯一出站漏斗 `emitUserLayersChange` 处按「features 数组引用 + featureCount + name」单点判定内容变化并递增 revision 随 payload 下发——前置调查确认所有内容级变更（几何编辑/坐标转换/搜索聚合/路线）均整体重新赋值 features 数组，引用比较即可全覆盖，零变更点改动、零漏改风险；修订戳随图层删除清理。
- ⚡ **attrStore 快路径**：revision 未变的图层完全跳过快照构建（normalize + 行映射 + searchText 序列化），样式/可见性/透明度等无关操作对属性表 CPU 开销趋近于零；revision 缺失自动回退 V3.4.18「全量构建 + 内容签名」慢路径，双层防线保证正确性。
- 🆕 **CSV 导出**：新增独立工具模块 `utils/attributeTableCsv.ts`（RFC 4180 转义、UTF-8 BOM Excel 中文兼容、安全文件名、Blob 下载），工具栏「导出CSV」导出当前视图（筛选 + 排序 × 可见列别名表头），空表禁用。
- ✅ **验证**：四文件 ESLint 零告警；CSV 转义规则断言（空值/逗号/引号/换行/对象 JSON）通过；模块字节级无 BOM 字面量残留（`no-irregular-whitespace` 兼容，运行时 `String.fromCharCode(0xfeff)` 生成）。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-attribute-table-revision-contract-and-csv.md`。

### V3.4.21 (2026-07-26) — AI 对话面板拆分重构与网页版体验增强

- 🧩 **组件拆分（2378 行 → 8 文件，单一职责）**：`ChatPanelContent.vue` 重写为编排容器（560 行，负责发送编排/工具两轮调用/GIS Commander 初始化），拆出 `ChatConfigPanel`（个人配置 + 模型下拉组合框）、`ChatServiceStatus`（路由模式/状态/额度）、`ChatMessageList`（消息渲染全量样式随行）、`ChatInputBar`（输入栏）4 个子组件；配置对象经 provide/inject 共享（store 型对象，规避 prop 变异告警）。
- 🧠 **逻辑下沉 composable**：新增 `composables/chat/useChatAgentConfig.js`（三种路由模式、配置加载/保存/清除、模型列表与偏好持久化、额度、LLM 三通道调用统一入口）、`useChatSession.js`（消息状态、上下文精简、自动修剪、欢迎语维护）、`chatIntentFallback.js`（定位/切底图正则意图 + 图源映射，纯函数可测试）。
- 💾 **会话持久化（新）**：消息（含时间戳/工具状态卡）写入 localStorage（上限 200 条），刷新或切页后自动恢复；清除历史同步清存储并取消在途请求。
- 💬 **消息操作（新）**：hover 出现操作条——任意消息一键复制（assistant 自动剔除 think 块）、最后一条回复可"重新生成"（丢弃旧回复重发同一问题、上下文去重）、时间戳展示。
- ⏹️ **停止生成（新）**：请求序号软取消——点击停止立即解锁输入，晚到的 LLM 响应被忽略，空占位气泡标记"已停止生成"。
- 📜 **智能滚动（新）**：仅在贴底状态自动跟随新消息（上翻阅读不被打断），配合"回到底部"悬浮按钮；生成中指示升级为三点跳动动画。
- ⌨️ **输入体验（新）**：输入框随内容自适应 1~6 行，Enter 发送 / Shift+Enter 换行，输入法组合键（keyCode 229）期间不误发；生成中切换为红色"停止"按钮。
- 🌱 **空状态建议词（新）**：仅剩欢迎语时展示 GIS 快捷指令 chips（定位/切底图/搜索），点击直接发送。
- 🐛 顺手修复：`pickModel` 重复调用 `saveModel` 两次的冗余写入。
- ⚙️ **四轮：Agent 配置面板重设计**：由平铺表单改为四张分组卡片（接入凭据 / 模型 / 生成参数 / 系统提示词，lucide 图标节头）；API Key 增加显隐切换（Eye/EyeOff）与「个人 Key 已启用」状态徽章；Temperature 改为滑杆 + 数值徽标 + 精确/平衡/发散刻度语义；模型下拉带选中态高亮与来源标签（当前/上游），刷新按钮加载中旋转，chevron 随展开翻转；操作区主次分层（渐变主按钮「保存配置」+ 文本次按钮「清除 Key / 恢复默认」hover 转危险色）；输入控件统一 8px 圆角 + 品牌聚焦光环。
- ⚡ **三轮体验打磨**：新增打字机逐字呈现（非流式后端下 ~1.5s 内播完、停止/清除立即整段落盘、序号守卫防错写）；消息列表 Markdown 渲染缓存（打字机高频更新时其余消息零重复 parse，libs 就绪状态纳入缓存键）；空状态升级 Hero 首屏（大渐变头像 + 标题 + 欢迎语副标题 + 建议词居中布局）；回到底部悬浮钮增加未读新消息徽标（上翻期间累计、回底清零）；错误回复红色边条气泡样式（isError 标记）；头部按钮全部 lucide 图标化并新增「导出对话为 Markdown」；会话持久化改 300ms 防抖（打字机期间避免高频序列化）。
- 🎨 **对话气泡对标网页版二轮重设计**：助手消息改为「品牌渐变圆头像 + 发送者行（AI 助手·时间）+ 文档式白卡」布局，用户消息为右对齐品牌渐变胶囊气泡（非对称设计，贴近 ChatGPT/Claude 网页版）；操作条全部图标化（lucide Copy/Check/RefreshCw，26px 方钮 hover 浮现）；思考过程改为折叠药丸（Brain 图标 + chevron 旋转，置于回答上方贴近思维链形态）；工具卡执行中旋转 Loader、成功绿勾/失败红叉、左侧 info 色条；新增跨天日期分隔线（今天/昨天/M月D日）、消息入场动画、生成中头像呼吸动效；输入区升级一体化输入壳（内嵌圆形渐变发送钮/脉冲红色停止钮、聚焦品牌描边、快捷键提示行）。
- ✅ **验证**：3 个 composable `node --check` 通过；5 个 Vue 组件 compiler-sfc（parse+compileScript+compileStyle）通过；`npx eslint` 对 `components/Chat/` 与 `composables/chat/` 全量零告警；文件树同步更新。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-chat-panel-split-and-enhance.md`。

### V3.4.20 (2026-07-26) — 属性表交互二轮优化

- ⚡ **hover 高亮零闪烁**：行 mouseenter 高亮改为 rAF 单帧合并 + 同值去重，清除时机由「每行 mouseleave」上移到「离开整个表格滚动区」——行间快速划过由 2N 次事件降为 ≤N 次，地图侧样式不再反复重建；切换图层重置去重基准。
- 🆕 **多选模式透传**：Ctrl/⌘ 点击 = toggle 多选、Shift 点击 = range 区间，透传给 `highlightManagedFeature` 既有 `mode` 契约（此前 UI 固定 replace，下游能力闲置）。
- 🆕 **双击行缩放到要素**：`focus-feature` 事件携带 `zoom: true` 时处理器调用 `zoomToManagedFeature` 视图 fit（此前仅 `void` 占位）；单击聚焦保持不缩放，避免与浏览操作冲突。
- 🆕 **列宽拖拽**：表头右缘 8px 热区拖拽调宽（80–600px 钳制），宽度存入 `fieldConfig.width` 随数据集生命周期保留（数据集重建合并保留、不参与内容签名，与 V3.4.18 增量同步正交）；未调整列保持 `minmax(140px,1fr)` 弹性。
- ⚡ **搜索 200ms 防抖**：本地输入缓冲 + store 外部变更回写，大数据集不再每击键全量过滤；清除按钮即时生效。
- ✅ **验证**：AttributeTable.vue / useAttrStore.ts / useMapUIEventHandlers.js ESLint 零告警。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-attribute-table-interaction-round2.md`。

### V3.4.19 (2026-07-26) — 前端 env 统一收敛到仓库根（单一 env 落地）

- 🎯 **envDir=仓库根**：`vite.config.js` 设置 `envDir` 指向仓库根并用 `loadEnv` 驱动 `VITE_BASE_URL`——本地开发直接读根 `.env`（与后端同一个文件），生产构建读新增的根 `.env.production`（提交 git，clone 唯一必改 `VITE_BACKEND_URL`）；Vite 仅注入 `VITE_*` 前缀变量，根 `.env` 中的后端/绝密项不会进入构建产物。
- 🧹 **双源清除**：`frontend/.env.production`、`frontend/.env.example` 降为指路存根（Vite 不再读取 frontend 目录 env）；`LocalDev.bat` 不再生成 `frontend/.env.local`，存量文件启动时自动清理。
- 📝 **文档与登记同步**：根 `.env.example` 前端段注明 envDir 语义；配置指南（5 分钟上手/相关文件表）、三层架构文档（架构图 ENVF 节点与前端消费段）、README 一键启动说明、`publicRuntime.ts` 头注释同步「前后端同读一个根 env」；`project-structure.md` 根树登记 `.env.production`。
- ✅ **验证**：ESLint（vite.config.js/publicRuntime.ts）零告警；vite.config.js ESM 语法解析通过；门禁七项全绿；`.env.production` 确认不被 .gitignore 忽略；旧路径话术全库清零。（沙盒无法跑 vite build——Windows 安装的 rollup 二进制不兼容，实机 `npm run dev`/`npm run build` 回归见测试方案。）
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-frontend-env-unify-root.md`。

### V3.4.18 (2026-07-26) — 属性表稳定性修复与功能补全

- 🐛 **滚动/配置莫名重置修复（增量同步）**：`useAttrStore.syncLayers` 引入 FNV-1a 内容签名（图层元信息 + 逐行 featureId/searchText），签名一致跳过 dataset 替换、保持 rows 引用稳定；属性表回顶仅在「切换图层」与「排序/搜索/筛选条件变化」时发生，数据增量刷新保持滚动位置并按行数钳制；虚拟行 key 去掉 index 依赖，滚动位移不再整片重挂载。
- 🐛 **「视图筛选范围」坐标系修复**：行范围来源混用（OL 要素 3857 米制 / GeoJSON 记录 4326 经纬度）与地图视图范围（3857）统一归一到 EPSG:4326 后再相交比较（纯数学转换，无 OL 依赖，阈值启发式 >360 判米制）；勾选筛选时 MapContainer 立即同步一次当前范围，不再等下一次 moveend；范围不可用（3D/视图未就绪）时勾选框虚线弱化 + footer 提示「范围筛选未生效」。
- 🧹 **状态泄漏修复**：syncLayers 按传入图层集合清理已删图层的幽灵 dataset 与签名（删除图层后属性表正确关闭）；`setActiveLayer` 切换图层清除 selectedFeatureId，避免跨图层同名 featureId 误高亮。
- 🆕 **表头排序 + 全字段搜索接线**：组件改用 store 既有 `displayRows`/`toggleSort`/`searchQuery`（此前为无 UI 死代码）——表头点击升/降序（▲/▼ 指示、OID 列点击恢复默认序），工具栏新增全字段搜索框（含清除按钮）；footer 改为「展示 X / 总 Y 行」。
- ✅ **验证**：三文件 ESLint 零告警；3857→4326 公式与阈值启发式独立断言通过（±180°/±85.051° 极值、武汉样例、4326 直通）。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-attribute-table-stability-and-features.md`。

### V3.4.17 (2026-07-26) — SMTP_USER 分层校正（对齐用户三层模型原意）

- 🔁 **账号回归 L1、凭证独留 L3**：按三层模型的原始设计「邮箱账号写入 env、凭证写入 HF Secret，分开存取」，`SMTP_USER` 由 L3 调整为 L1（catalog layer/secret 标记更新，根 `.env.example` L1 邮件段新增 `SMTP_USER=`、L3 段仅留 `SMTP_PASSWORD=`，backend/.env.example 摘要同步）；HF Secrets 最小集合中 SMTP 组仅剩 `SMTP_PASSWORD`，`SMTP_USER` 归入 Variables 建议。
- 📐 **分层原则明确化**：「是否绝密看泄露后果，而非是否成对使用」——发件地址随每封邮件公开、无泄露增量风险；原则写入 catalog 描述、配置指南与架构文档（SMTP 标注为账号/凭证分开存取范例）。
- 🧾 **可观测同步**：启动摘要 `masked_summary()` 的 [L3] 状态行由合并的 `SMTP_USER/PASSWORD` 改为仅 `SMTP_PASSWORD`；admin 面板 `l3_env_status.smtp` 保持「账号+密码齐备」功能布尔不变。
- ✅ **兼容与验证**：loader 读取路径不变，存量把账号配在 HF Secrets 的部署零影响；`py_compile` + 门禁七项 + 行为断言（取值不变/摘要无明文/元数据 L1 非 secret）全部通过。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-smtp-user-tier-realign.md`。

### V3.4.16 (2026-07-26) — 体积云与 2D 风场性能优化

- ⚡ **风场粒子量修正（头号热点）**：`useCesiumWind`/`Wind2D` 默认 `particlesTextureSize` 600→256（36 万→6.5 万粒子，段绘制顶点 144 万→26 万，÷5.5），并加 [16,512] clamp 防误设超载；vendored `index.mjs` 的 `createSegmentsGeometry` 由 JS push 循环（600² 时 ~940 万次 push）改为预分配 TypedArray 直写，消除创建/改档时数百 ms 主线程卡顿。
- ⚡ **云主 raymarch 分辨率缩放**：新增 `cloudResolutionScale`（smooth 0.5 / balanced 0.75 / ultra 1.0）。<1 时管线拆分为 PostProcessStageComposite：低分辨率 raymarch stage（`textureScale`，`SPLIT_CLOUD_OUTPUT` 输出预乘云色）+ 全分辨率合成 stage（scene*(1-a)+cloud，底图/模型保持全分辨率清晰）；=1 走原单 stage 路径（ultra 零回归）。smooth 档 raymarch 像素成本 ÷4。开启体积云时按预设生效。
- ⚡ **BSM 内容签名门控**：`CloudShadowPass` 依据 snap 整数+量化半径+量化太阳方向签名与参数版本（`updateDynamicParams` 值级变更检测，演化偏移除外）决定是否重绘；相机平滑移动的未跳变帧与静止帧跳过整张 atlas raymarch，演化刷新按 `max(bsmUpdateInterval,8)` 帧兜底（无风/无演化时不刷）。取代 V3.4.7"运动即每帧重绘"，ultra 静止从每帧 → ~每 8 帧。
- ⚡ **blit 门控 + 地面 PCF 接入预设**：`_syncBSM` 仅在 BSM/resolve 本帧更新时 clear+blit 1024² 共享纹理；aerial/atmosphere 地面云影 PCF 由硬编码 16 tap 改 `u_cloudShadowPcfTaps`（setCloudShadow 注入 shadowPcfTaps：smooth 1 / balanced 4 / ultra 8）。
- 🔧 拆分模式下 in-shader TAA 与整屏 readPixels 回读强制关闭（三档预设本就 temporalEnabled=false）。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-perf-cloud-and-wind.md`。

### V3.4.15 (2026-07-26) — 三层配置架构文档（系统运行全景）

- 📘 **新增 `Docs/Architecture/configuration-three-tier.md`**：Mermaid 总体架构图（三层来源 → backend/config 统一入口 → 后端业务 → API 边界 → 前端 publicRuntime → 门禁）+ 启动/请求 sequenceDiagram；正文覆盖 L1/L2/L3 职责边界表、config 四模块与两条优先级链、OAuth 推导 / Agent 密钥解析 / SMTP / 别名收敛四条关键链路、前端构建期+运行期双腿消费、4 条安全不变量、新增 key 门禁流程、V3.4.6→13 版本足迹。
- 🔗 **导航同步**：根 README「架构文档」表新增「三层配置架构」行；`project-structure.md` Architecture 注释更新并修复 Docs/Demo 两处重复行。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-architecture-doc-three-tier-config.md`。

### V3.4.14 (2026-07-26) — 前端 UI 主题令牌统一治理

- 🎨 **三组设计令牌落地 theme.css**：z-index 分层（`--z-float:100 / --z-panel:1000 / --z-popover:1200 / --z-modal:2000 / --z-modal-high:2200 / --z-toast:9999`，约定跨组件浮层必须用令牌、组件内局部堆叠 1~10 不用）；面板规范（`--panel-radius / --panel-radius-sm / --panel-shadow / --panel-border / --panel-bg / --panel-header-gradient`）；字号阶梯（`--fs-xs~--fs-xl` 六档，新代码使用、存量渐进迁移）。
- 🔁 **硬编码颜色同值替换（零视觉差）**：脚本仅处理 `.vue` 的 `<style>` 块，23 组与 theme.css 取值完全一致的 hex→var 映射（品牌绿系/中性灰/功能色），25 个组件共 44 处替换；默认绿主题渲染完全不变，蓝主题下这些组件首次正确联动。
- 🧮 **z-index 魔数清零**：100/1000/1200/1400/2000/2001/2200/9997/9998/9999 共 35 处同值令牌化（含 calc 偏移保序），杜绝浮层互相遮挡的隐性冲突；局部小值（1/2/5/10）按约定保留。
- 🧪 **DrawPanel/MeasurePanel 面板族群试点**：15 组绿色家族近似色归一到语义变量（#6b8c6b→--text-brand、#d7e4d7→--border-brand-light、浅绿水洗底→rgba(--brand-primary-rgb) 等），面板框架（圆角/投影/背景/描边）接入 `--panel-*` 令牌，补 `@media (max-width:768px)` 宽度自适应；作为其余面板后续迁移的参照实现。
- 🚫 **刻意排除**：vendored Cesium 模块（cesium-navigation / cesium-wind-layer）不动；LogMonitor 暗色终端配色为有意设计，保留。
- ✅ **验证**：30 个改动文件 compiler-sfc（parse + compileScript + compileStyle）全部通过；已映射色值在 style 块残留为 0；z-index 令牌 32+3 处落地复查通过；theme.css 花括号配平与新令牌存在性断言通过。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-ui-theme-token-unification.md`。

### V3.4.13 (2026-07-26) — 配置架构计划收官（阶段 5/6 完成）

- 🛡️ **登记门禁脚本 `CheckConfigRegistry.py`（仓库根）**：7 项检查——[B1] 后端裸 `os.getenv/os.environ`（AST 精确匹配，仅 `backend/config` 豁免）、[B2] config helper 字面量 key 未登记 catalog（平台变量白名单）、[B3] catalog key 未登记根 `.env.example`、[B4] `.env.example` 孤儿 key、[F1] 前端散落 `import.meta.env`（仅 `src/config/publicRuntime.ts` 豁免）、[F2] 前端 VITE_ key 未登记、[F3] 前端硬编码部署域名；`python CheckConfigRegistry.py` 违规 exit 1，可挂 CI/CR。
- 🔧 **门禁自测发现并修复 3 处遗漏**：`AMAP_KEY`/`GAODE_KEY` 兼容名补进根 `.env.example` L3 段；`api/download.js` 的 `VITE_DOWNLOAD_REQUEST_TIMEOUT` 散落读取收敛为 `publicRuntime.DOWNLOAD_REQUEST_TIMEOUT_MS`；修后 7 项全绿。
- 📋 **「HF Secrets 最小集合」复制清单**：`configuration.md` 新增按功能分组的 key 名清单（admin/OAuth/SMTP/Agent/高德/Supabase/LOG，与根 `.env.example` [L3] 段一一对应），附 Variables 建议（APP_ENV、PUBLIC_URL、SMTP_HOST/PORT）与「启动日志 [L3] 行 / admin 环境密钥状态卡片」自检指引；compose 根 `.env` env_file 注入与 LocalDev 自动生成已由 V3.4.11 完成，阶段 5 至此闭环。
- 🧹 **过时双写文档清理（阶段 6）**：`backend/README.md` 删除 super_admin 手工 SQL 建号整段（改为 admin + L3 `SUPER_USER` + dev 123456 的统一 loader 语义，标注 admin/user 禁绑 OAuth），管理员登录 curl 示例同步，并修正 23 处过时端口 `localhost:8000`→`localhost:7860`。
- ✅ **验证**：门禁脚本自测通过（catalog 55 key · 前端 VITE_ 5 个，7 项全绿）；全项目 `tsc --noEmit` 中本次改动文件零错误；文档侧 super_admin 过时引用清零（仅保留「不是 super_admin」类澄清与保留名列表）。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-config-plan-phase5-6-gatekeeper.md`。

### V3.4.12 (2026-07-26) — 体积云地面阴影垂直移动残余抖动修复

- 🐛 **BSM 噪声世界锚定（核心）**：raymarch 蓝噪声此前锚定 `gl_FragCoord`（atlas 像素），texel snap 使 cascade 窗口随相机整 texel 跳变，每次跳变噪声相位相对世界滑动 1 texel → 该级 OD 场整场重噪；垂直移动时 4 级 cascade 错开跳变 → 阴影周期性"跳纹理"。现由 `updateShadowCascades` 记录 snap 后中心 texel 计数（mod 256）作 `u_jitterOffset` 传入，`getBlueNoise((gl_FragCoord+offset)/256)` 使噪声随纹理网格贴住世界（`fragCoord+center/texel` 与窗口位置无关），snap 跳变前后 BSM 内容严格一致。
- 🐛 **resolve 运动期恢复时域平滑**：V3.4.7 的 0.005 reset 阈值在锚定修复后成为新抖动源（垂直移动几乎每帧硬重置、平滑失效）；重投影已可信，reset 阈值回调 0.05（仅留给预设切换等真不连续），运动 alpha 上限 1.0→0.5，history 重投影 `prevUv` 增加 cascade tile 内 clamp 防跨 tile 污染；`_syncBSM` forceReset 同步 0.05。
- 🐛 **PCF 半径去视距耦合**：aerial/atmosphere 地面 PCF 半径由 `mix(1.5,3.0,viewDist/far)` 固定为 2.0 texel，消除升降时模糊宽度"呼吸"。
- 🐛 **cascade 边界去硬线**：`getFadedCascadeIndex` 硬阈值 0.35 改逐像素 IGN 抖动阈值（aerial/atmosphere 地面版），边界带空间蓝噪声式混合、PCF 自然平滑；云体版保持硬阈值（其 jitter 为逐帧 STBN，避免时域闪烁）。
- ✅ 已排除：主相机 `frustum.near/far` 动态变化（全库仅洪水模拟独立正交相机自改 frustum）。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-fix-cloud-shadow-vertical-jitter.md`。

### V3.4.11 (2026-07-26) — 本地 admin 登录回归修复（APP_ENV 注入链路）

- 🐛 **根因**：配置统一 loader 后 `APP_ENV` 缺省改为 `production`（生产安全默认，本身正确），而本地根 `.env` 为空、宿主机根 `.env` 对容器不可见（仅挂载 `backend/`），且 compose 的 `environment` 只在**重建容器**时注入——当天重构代码经 uvicorn `--reload` 热加载进旧容器后按 production 运行，`admin/123456` 开发兜底被禁用，登录 503。
- 🔗 **env 注入链路补全（版本无关挂载方案）**：新增 `backend/.env` 开发桥接文件（仅 `APP_ENV=development` + 本地 URL，git 忽略），经既有 `.:/app` 挂载即时可见——`docker compose restart` 即生效、无需重建容器；`backend/docker-compose.yml` 增加 `../.env:/app/.env:ro` 单文件挂载，重建后根 `.env` 本地实值（OAuth 密钥、SMTP 等）接管容器配置。弃用初版 `env_file` long syntax（需 Compose v2.24+，旧版硬报错阻断启动）。
- 🧰 **LocalDev.bat 自愈**：启动时根 `.env` 缺失则自动从 `.env.example` 复制生成，修复 clone 后忘记 `cp .env.example .env` 的常见坑。
- 📢 **可诊断性**：`get_admin_password()` 非开发环境缺 `SUPER_USER` 的错误日志补充「当前 APP_ENV=xxx」与本地排查指引（改环境变量需重建容器）。
- ✅ **验证**：三场景断言通过（仅根 .env → development/123456；无任何配置 → production/禁用；环境变量注入 → development/123456）；compose YAML 解析、`py_compile` 通过。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-fix-local-admin-login-app-env.md`。

### V3.4.10 (2026-07-26) — 前端公开配置收敛（配置架构计划·阶段 4 完成）

- 🆕 **`src/config/publicRuntime.ts` 单点基址模块**：`BACKEND_BASE_URL`（VITE_BACKEND_URL，缺省 localhost:7860）、`TILE_PROXY_BASE_URL`（VITE_TILE_PROXY_BASE_URL → VITE_BACKEND_URL 链式回退）、`TILE_PROXY_MODE`，及 `backendUrl/tileProxyUrl/gcj2wgsProxyUrl/backendTilesUrl` 四个拼接 helper；规则：业务代码不硬编码后端域名、不散落 `import.meta.env` 读取。
- 🧹 **硬编码域名清零**：`basemapConfig.ts` 与 `sourceDescriptors.ts` 共 12 处 `https://negiao-webgis.hf.space/...`（高德 gcj2wgs 纠偏 ×3、Google 地形注记纠偏、Google 卫星通用代理、ships66 自托管瓦片，双文件对称）全部改为 helper 派生；`tileLifecycle.ts` 删除 HF 域名兜底（回退链终点改为 localhost）；`client.js` 的 `BACKEND_BASE_URL` 改由 publicRuntime 提供。`grep negiao-webgis frontend/src` 结果为 0——clone 用户只改 `.env.production` 的 `VITE_BACKEND_URL`，API/瓦片代理/纠偏/自托管瓦片全量跟随。
- 🆕 **后端 `GET /api/config/public`**：复用阶段 2 的 `config.public.build_public_config()`，下发非密公开配置（app_env、前后端基址、Agent 非密默认）与功能可用性布尔（oauth_google/oauth_github/email_verification/agent_env_key/amap/supabase），无任何 secret 明文。
- 📝 **env 模板同步**：`.env.production` 头部新增「clone 必改 VITE_BACKEND_URL」警示与根清单交叉链接，登记可选 `VITE_TILE_PROXY_BASE_URL/MODE`；`frontend/.env.example` 注明生产构建走 `.env.production` 与 publicRuntime 消费方式；`frontend-structure.md` 文件树补录 `src/config/`。
- ✅ **验证**：改动 5 文件 ESLint 通过；`tsc --noEmit` 全项目仅存量错误（cesium 类型解析与并行任务遗留），本次 4 个 TS 文件零类型错误；`backend/app.py` 编译通过；src 域名残留扫描为 0。构建产物 secret 扫描与实机底图回归待本地 `npm run build` 后复核（沙盒无法运行 Windows 安装的 esbuild 二进制）。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-frontend-public-config-phase4.md`。

### V3.4.9 (2026-07-26) — 图层管理统一与几何编辑全图层开放

- 🆕 **TOC「编辑要素」统一入口**：图层目录右键菜单新增「编辑要素」，对指定图层启动定向几何编辑会话（Select 过滤仅命中该图层）；事件链 `TOCTreeItem → commandDispatcher → contextActionManager → TOCPanel → SidePanel → HomeView → MapContainer.activateGeometryEditForLayer`，与绘制面板 SelectEdit 共用同一编辑引擎，消除两处编辑/图层管理逻辑各管各的冲突。
- 🔓 **编辑能力泛化（不再局限绘制图层）**：`useGeometryEdit.isEditableLayer` 由 `sourceType === 'draw'` 硬编码改为通用矢量判断——任意含矢量源的托管图层（绘制/上传/搜索/行政区划）均可编辑；排除路线图层（几何与规划步骤强绑定）、栅格/瓦片源与 WebGL 大数据图层；兼容行政区划托管记录的 `_layer` 字段（新增 `getOlLayerFromItem` 统一解析）。
- ⌨️ **编辑快捷键**：编辑会话内 Delete/Backspace 直接删除选中要素（输入框聚焦时不响应，防误删），Esc 取消选择/退出编辑。
- 🎨 **非绘制要素通用高亮**：新增 `createGenericSelectionHighlightStyle`（光晕 + 虚线描边叠加，不重建基础样式），选中上传/搜索/区划要素时不再被伪造的绿色 Polygon 样式覆盖；样式编辑时按几何类型推导 drawType（Point/LineString/Polygon），替代原先一律按 Polygon 处理。
- 🧹 **图层管理归口 TOC**：非绘制图层删空全部要素后保留空图层记录，是否移除交由图层目录统一决定（绘制图层维持删空即移除的原行为）；DrawPanel「清除所有」更名「清除绘制」并以 tooltip 注明只作用于绘制图层，SelectEdit 工具提示同步说明覆盖范围与 Delete 快捷键。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-unified-layer-editing.md`。

### V3.4.8 (2026-07-26) — L2 管理员面板对齐（配置架构计划·阶段 3 完成）

- 🔐 **L3 环境密钥状态可视化（只读布尔）**：`GET /api/admin/overview` 新增 `l3_env_status`（SUPER_USER / OAUTH_STATE_SECRET / Google OAuth / GitHub OAuth / SMTP / AGENT_API_KEY(环境) / 高德(环境) / Supabase 的 8 项布尔，来自统一 loader，绝不回显明文）；管理员控制台顶部新增「环境密钥状态（L3 · HF Secrets · 只读）」卡片徽章展示，并说明绝密只能在 HF Secrets / 本地 .env 修改、不进面板与 DB。
- 🧭 **L2 对照表落档**：`configuration.md` 新增「L2 对照表（配置项 ↔ Admin 菜单 ↔ 存储位置 ↔ 后端读取）」，覆盖地图 token 池（api_keys）、Agent 参数与默认 AI（system_config）、默认底图、联系方式、公告（announcements）、管理员头像，并列出「仅 env」例外（RUNTIME_CONFIG_ALLOWED_ORIGINS、PROXY_*、LOG 等）；根 `.env.example` [L2] 段补充 Admin 菜单位置注释与对照表链接。
- ✍️ **面板文案交叉链接**：API 密钥管理头部新增分层说明（密钥池存于 api_keys 表 L2、优先于环境变量、L3 绝密不进面板）；LLM 参数配置描述补充「L2 优先于 L1 默认，键名登记见根 .env.example [L2] 段」。
- ✅ **验证**：`api/admin.py` 编译通过；`l3_env_status` 逻辑独立断言（布尔类型、无明文泄漏、真值/假值场景）通过；改动的两个 Vue 组件 ESLint 零告警。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-admin-panel-l2-alignment-phase3.md`。

### V3.4.7 (2026-07-26) — 体积云地面阴影贴地锚定底层修复

- 🐛 **CSM 光空间矩阵配对修复（核心根因）**：`CloudShadowPass.updateShadowCascades()` 中 `cameraToLight` 误用 `invLightOrientation × camWorld`（光→世界 × 相机→世界，无几何意义），centerLS 回世界又误乘 `lightOrientation`——两处错误互相抵消使中心点连续，但 **texel snap 落在转置光框架中量化轴与阴影图 x/y 轴不重合，量化完全失效**，cascade 原点随相机亚 texel 滑动，BSM 每帧重栅格化漂移 + 静态 blue-noise jitter 绑定 atlas → 阴影跟相机走而非贴地（升降抖动/屏幕粘滞的直接原因）。修正为 `lightOrientation × camWorld` 与 `invLightOrientation` 回世界；snap 修复后每级 cascade 的 texel↔世界映射帧间分段恒定。
- 🐛 **旋转黑闪修复（运动度量角度化）**：`CloudShadowPass`/`ShadowResolvePass` 运动度量由 `1-dot`（小角度 θ²/2 二次方弱化）改为角度近似 `sqrt(2(1-dot))`，强制刷新阈值 0.003→0.001；旧度量下 ~12°/s 的慢旋转不触发强制刷新，smooth/balanced 预设（`bsmUpdateInterval=3~4`）旋转中 cascade 冻结 3~4 帧，旋入的新视野落在旧 cascade 盒外无阴影，更新帧阴影整块弹入。
- 🐛 **矩阵/atlas 错帧修复**：主云 stage `u_shadowMatrices/u_shadowFar` 改读 published 快照（与 atlas 内容配对），新增 `u_shadowNear` 供 cascade 选择（不再混用当前相机 near）；消除 interval>1 跳帧期云体 BSM 采样/丁达尔错位闪烁。
- 🐛 **atlas 跨 tile 渗色修复**：aerial / atmosphere / 主云三处消费 shader 的 BSM 采样增加 tile UV 半 texel gutter clamp，防止 PCF vogel 偏移越过 2×2 atlas tile 边界读到相邻 cascade（矩阵语义不同）产生边缘黑条。
- 🐛 **监听顺序 1 帧滞后修复**：`CloudShadowPass` 新增 `autoRender:false`，由 `_syncBSM` 显式驱动 `render()`，保证"矩阵→raymarch→publish→resolve→blit→setCloudShadow"同帧顺序确定；运行时切换质量预设重建 pass 后不再产生固定 1 帧滞后与重复 resolve。
- 🔧 光矩阵 up 向量在太阳方向近平行 Z 轴时退化 → `[0,1,0]` 兜底；resolve history reset 阈值 0.02→0.005。
- 📝 详见 `Docs/LLM_record/26-07-26/2026-07-26-fix-cloud-shadow-ground-anchoring.md`。

### V3.4.6 (2026-07-26) — 后端三层配置统一 loader 全面落地（配置架构计划·阶段 2 完成）

- 🧱 **backend/config 统一配置包**：`catalog.py`（配置全集登记：key/层级/默认值/是否绝密，与根 `.env.example` 一一对应）、`load.py`（L1 env + L3 Secrets 加载、`BackendSettings` 快照、公开 helper `get_str/get_int/get_float/get_bool`（catalog 默认感知 + 越界钳制）、Supabase/AGENT_TOKEN/AMAP 兼容别名解析、`masked_summary()` 脱敏摘要）、`runtime.py`（L2 Admin+system_config 运行时覆盖，绝密 key 走 DB 直接抛 ValueError 守卫）、`public.py`（前端安全公开配置：仅非密值 + 「是否已配置」布尔）；修复此前 `__init__.py` 导入不存在名称导致包不可用的问题。
- 🔗 **OAuth 回调地址自动推导**：`GOOGLE/GITHUB_OAUTH_REDIRECT_URI` 不再必配，缺省时由 `BACKEND_PUBLIC_URL` 推导为 `{base}/api/auth/oauth/{provider}/callback`；前端成功/失败回跳同理由 `FRONTEND_PUBLIC_URL` 推导，均可显式覆盖。修复 `_oauth_config` 强制要求 REDIRECT_URI 导致 503、`build_frontend_redirect` 生产环境硬编码 localhost 的缺口。
- 🧹 **全模块 os.getenv 收敛（业务代码零裸读）**：auth（constants/oauth/email_service/db）、agent_chat（constants/db/upstream）、location、services/ip_geo、statistics（Supabase 别名交由 loader）、proxy、external_proxy、monitor、api_keys_management、download_task、gcj_rectify 全部改经 `config` 读取；`email_service` 移除 dotenv 依赖并改为调用时读取 settings（HF Secrets 注入即时生效）。
- 📢 **启动可观测**：`app.py` 启动打印脱敏配置摘要（URL/SMTP 主机/Agent 默认 + 全部 L3 项「已配置/未配置」状态，绝不输出明文）；`LOG_LEVEL` 接入日志初始化；生产缺 L3 时错误明确（OAuth 503 精确到缺失 key 名、SUPER_USER 缺失禁用管理员并日志说明、SMTP 未配置启动警告）。
- 🗂️ **登记门禁补齐**：catalog 与根 `.env.example` 补登记 `PROXY_ALLOW_PRIVATE_HOSTS`、`PROXY_VERIFY_SSL`、`WEBGIS_ASSUME_*`、高德兼容名 `AMAP_KEY/GAODE_KEY`；监控令牌 `LOG` 归入 L3 段。
- ✅ **验证**：后端全树 `py_compile` 通过；配置层冒烟 30+ 断言（dev/prod 推导、显式覆盖、别名回退、越界钳制、生产缺 L3 行为、摘要/公开配置无明文泄漏、绝密 DB 守卫）全部通过；改动文件 AST 未定义名检查通过；业务目录 `os.getenv/os.environ` 残留为 0。
- 📝 **文档同步**：文件树补录 `backend/config/`（5 文件），`configuration.md` 后端读取说明由「建设中」更新为已落地，配置架构计划标注阶段 0–2 完成。详见 `Docs/LLM_record/26-07-26/2026-07-26-backend-unified-config-loader-phase2.md`。
- 📘 **OAuth 部署操作手册**：新增 [`Docs/Guide/oauth-deployment.md`](oauth-deployment.md) —— HF 生产环境 Google/GitHub 登录完整配置流程（两家控制台逐步申请、Secrets/Variables 配置、启动日志与 curl 验收自检、本地开发配置、排错速查表）；OAuth 推导链路另做 6 场景 12 断言独立验证，见 `Docs/LLM_record/26-07-26/2026-07-26-oauth-config-derivation-fix-and-verify.md`。

### V3.4.5 (2026-07-26) — 高级 2D 绘制与几何编辑集成

- 🎨 **DrawPanel 富绘制升级**：保留 WebGIS 品牌配色，新增基础/形状/箭头/编辑分组，支持矩形、椭圆、圆轮廓、箭头、风向箭头、军标箭头与选择编辑。
- 🧩 **模块化 feature 库**：新增 `drawingToolRegistry`、`drawingGeometryUtils`、`useDrawingFeatureStyle`、`useAdvancedDrawing`、`useGeometryEdit`，避免把业务逻辑堆进 `MapContainer.vue`。
- 🗺️ **托管图层统一管理**：高级/基础绘制结果均以 `sourceType: draw` 写入 managed layer，进入 TOC/LayerControl 统一显示、隐藏、定位、删除与导出。
- ✏️ **几何编辑会话**：Select + Modify 顶点编辑、删除选中、Escape 退出、撤销最近绘制图层；仅允许编辑 draw 托管图层，避免误改上传/分析数据。
- 🎯 **要素级样式**：边线/填充/虚线/半径/箭头参数/军标渐变，绘制前影响后续绘制，选中后可即时更新当前要素。
- 💄 **注册/登录页 UI 现代化精修**：头部新增品牌徽标 + GIS 经纬网格纹理并压缩高度、功能提示改为胶囊 chip、登录/注册改分段式滑块切换、「确认登陆」升级实色渐变主按钮（游客登陆降为描边次按钮）、输入框 10px 圆角 + 聚焦时图标/标签联动变色、错误提示横幅化、验证码/头像/绑定邮箱/重置弹窗全量对齐新风格；移除表单组 hover 位移抖动，兼容绿/蓝双主题与移动端，纯样式零逻辑改动（详见 `Docs/LLM_record/26-07-26/2026-07-26-register-ui-modernize.md`）。
- 📝 文档同步：版本升至 V3.4.5，补充维护日志与前后端/结构说明。

### V3.4.4 (2026-07-26) — Google/GitHub OAuth 一键注册登录与体积云阴影稳定性修复

- 🆕 **OAuth 一键注册登录**：新增 Google/GitHub 授权起点与回调，首次授权可自动创建本地 registered 用户，后续直接复用 WebGIS session token 登录。
- 🆕 **邮箱用户第三方绑定**：账号中心安全页支持已注册邮箱用户绑定/解绑 Google 或 GitHub 账号，同一 WebGIS 用户可复用第三方账号一键登录。
- 🗄️ **第三方身份表**：新增 `oauth_accounts` 表，使用 `(provider, provider_user_id)` 唯一绑定本地 `users.id`，不保存 provider access token。
- 🔐 **安全控制**：OAuth state 使用 HMAC 签名与短 TTL；GitHub 使用 primary verified email；仅 verified email 可自动绑定/注册，避免未验证邮箱导致账号接管。

- 🐛 **旋转黑闪修复**：`CloudShadowPass` 改为颜色图集 read/write 双缓冲，消费者只读取完整写完的 last-good atlas，避免 clear 中的空纹理被地面采样解码成大面积黑色阴影。
- 🐛 **矩阵/图集错配修复**：CSM `updateShadowCascades()` 每帧执行，仅昂贵 BSM raymarch 受 `bsmUpdateInterval` 节流；相机运动时强制刷新 raymarch，消除屏幕粘滞阴影。
- 🐛 **时域 history 污染修复**：`ShadowResolvePass` 增加 `setFrameState` / `u_resetHistory`，大运动或无效 history 时 hard-reset，避免旧 cascade 重投影造成黑块/拖影。
- 🐛 **贴地稳定性修复**：地面 BSM 仅在可靠 `depth → ECEF` 路径启用；bottom-sphere 兜底不再喂给云影采样；cascade 边界选择降低抖动，修复垂直升降时阴影不贴地的问题。
- 📝 文档同步：版本升至 V3.4.4，补充维护日志与前后端/结构说明。

### V3.4.2 (2026-07-25) — 体积云 BSM 地面阴影底层修复 + Cesium 导航控件集成 + 镇远市 3D Tiles 城市模型 + Demo 演示页面库

- 🐛 **BSM 地面阴影高度淡出**：Aerial/Atmosphere 地面云影新增 `u_cloudShadowAltitudeFadeStart/End`，由 `ThreeGeospatialPipeline` 同步为云顶高度到 `altitudeFadeRange`，相机接近或高于体积云时地面云影与云体同步渐隐，避免俯视云顶时云影遮盖云层上表面
- 🐛 **BSM 地面阴影自然度底层修复**：统一 Cloud/Aerial/Atmosphere 三条 BSM 采样链路的 atlas 解码；地面云影补用 `shadow.a` tail 光学厚度，修复边缘硬截断；移除距离驱动贴合 bottom 球的采样稳定逻辑，避免远处阴影被压平成不自然“贴球滑动”效果
- 🐛 **BSM 地面阴影运行时修复**：`ThreeGeospatialPipeline` 新增 BSM 资源签名与 `_ensureBSMPasses/_destroyBSMPasses` 生命周期管理，三档预设切换或从流畅档手动开启 `useShadowBuffer` 时自动创建/重建 `CloudShadowPass` + `ShadowResolvePass`，不再只依赖 init 时开关
- 🐛 **地面云影动态同步**：`_syncBSM()` 显式推进 wind/evolution offsets 并同步 `shadowTopHeight/shadowBottomHeight` 到 `CloudShadowPass`，地面 BSM atlas 随云形动态更新
- 🐛 **BSM atlas 尺寸残留修复**：`_blitBSM()` 按目标 Cesium.Texture 实际 width/height 设置 viewport，并在 blit 前清空整张共享 atlas，避免 512 → 1024 模式切换时旧阴影残留
- 🎚️ **三档预设云影可见性优化**：保留 smooth 默认关闭 BSM 的性能语义，同时提高 smooth/balanced 手动开启后的 `bsmGroundScale` 基础值
- 🆕 **镇远市 3D Tiles 城市模型**：`frontend/public/tileset/city/` 约 200+ b3dm/json 镇远市腾讯地图3dtiles数据
- 🆕 **Demo 演示页面库**：`Docs/Demo/` 新增 15 个独立演示页面（2D 风场、3D 热力图、大气渲染、北斗定位、OD 飞线、动态标签、海量点加载、地图主题、建筑阴影、近地面盒体、自定义虚线箭头、高德纠偏、通视分析、高度限制分析、聚合点）
- 🆕 **全球风场数据**：`frontend/public/json/wind_globe.json` 全球风场可视化数据
- 🔧 **CI/CD 优化**：`deploy.yml` 删除 tileset 碎片清理步骤、新增 3D 瓦片格式（b3dm/i3dm/pnts/cmpt）Git LFS 追踪、构建流程加速
- 🔧 **Cesium 模块源码内嵌**：cesium-navigation-es6 + cesium-wind-layer 从 npm 依赖迁移为 `src/components/Cesium/` 下内嵌模块，WIn2d 封装层归入 cesium-wind-layer，导航控件高对比度主题 CSS 合并进主样式文件，移除 patch-package 黑盒依赖
- 🆕 **2D 风场模块**：`Wind2D.js` 二维风场可视化独立模块

### V3.4.1 (2026-07-24) — 版本号自动同步：Vite define 从 README.md 注入

- 🔧 **版本号单一事实来源**：根目录 `README.md` 成为版本号的唯一权威来源，`MapContainer.vue` 的 `APP_DISPLAY_VERSION` 不再硬编码
- ⚙️ **Vite define 注入**：`vite.config.js` 构建时自动读取 `README.md`，用正则 `当前版本[^\d]*(\d+\.\d+\.\d+)` 提取版本号，注入为全局常量 `__APP_VERSION__`
- 🎯 **ESLint 兼容**：`eslint.config.js` 添加 `__APP_VERSION__: readonly` 全局声明，避免 no-undef 误报
- 📝 **LLM 工作流简化**：Agent 只需在 `README.md` 中更新版本号，Vue 侧构建时自动同步，无需额外操作

### V3.3.23 (2026-07-24) — 体积云性能优化（默认流畅档 60FPS 路径）

- 🚀 **默认档改为流畅（smooth）**：`DEFAULT_CLOUD_QUALITY` 由 `balanced` 改回 `smooth`，开启体积云即走性能优先路径（关 BSM/丁达尔/Aerial/光晕，低采样）
- 🎚️ **三档重调**：smooth `maxSteps=108`/无 BSM、balanced `maxSteps=156`/BSM 512·每 3 帧、ultra `maxSteps=340`/BSM 1024·每帧（由 500 下调避免极端卡顿），极致档保留全效果但不承诺 60FPS
- ⚡ **CloudShadowPass location 缓存 + 低频渲染**：`createProgram()` 后一次性缓存全部 uniform/attribute location，删除 render() 每帧数十次 `gl.getUniformLocation`；`render(force)` 按 `bsmUpdateInterval` 帧间隔早退，BSM 从每帧全量降为低频更新
- ⚡ **ShadowResolvePass 复用 VBO/location**：`init()` 一次性建 fullscreen VBO，去掉每帧 `createBuffer/deleteBuffer` 与 uniform 查找
- ⚡ **主 shader detail 跳过**：`shapeDetailAmounts` 全 0（流畅档）时 GLSL 整体跳过最重的 3D detail 纹理采样；`u_shadowPcfTaps` 按档位 1/4/8 taps
- 🧹 **每帧对象分配削减**：`_buildCloudUniforms` / `_syncBSM` 引入 `_scratch` 对象池，vec2/3/4 与 Matrix4 全部原地复用（`setCloudShadow` 存引用，复用安全），消除每帧数十个 `new Cartesian*` 的 GC 抖动
- 🎯 **LensFlare 懒创建**：默认档不再常驻镜头光晕全屏后处理 stage，仅面板打开时懒加载
- 🎯 **Vue 参数桥接帧级合并**：deep watch 稳态参数应用改为 `requestAnimationFrame` 合并，滑杆连续拖动同一帧只应用一次；teardown/cleanup 取消挂起回调

详见 [`../LLM_record/26-07-24/2026-07-24-cloud-performance-optimization.md`](../LLM_record/26-07-24/2026-07-24-cloud-performance-optimization.md)

### V3.3.22 (2026-07-23) — 3D Tiles 贴地修复 + ArcGIS 地形性能极致优化

- 🐛 **3D Tiles 贴地高度修复**：模型贴地用 `center.height - radius`（模型底部高度）替代 `center.height`（球心高度），解决模型半埋地下的问题
- 🆕 **ENU 参考系高程范围采样**：在 tileset 外包矩形的 ENU 空间（`eastNorthUpToFixedFrame`）生成均匀网格，`sampleTerrain` 批量采样高程值域，参考洪水模拟 FluidSimulation 采样逻辑
- 🆕 **手动贴地滑杆**：根据高程采样 min/max 生成滑杆范围，用户可手动微调贴地高度，`CesiumToolPanel.vue` 新增 `data-set-height` 事件 + 滑杆控件
- 🐛 **加载时序修复**：高程范围在设置 modelMatrix 之前采样，初始高度取高程中值（`(min+max)/2`），消除"先加载后采样"导致的视觉跳跃
- 🚀 **ArcGIS 地形性能极致优化（三轮迭代）**：
  - `_hasAvailability=false` 禁用内部 Tilemap 二次请求（-50% 网络请求量）
  - 动态 SSE：相机移动时 `maximumScreenSpaceError=12`（阻止 LERC 解码爆发），静止恢复 `=4`
  - 层级硬顶 11（有效 0-11 级 vs 原生 0-15 级，请求量减少 ~87%）
  - 无 Promise 壳开销：`requestTileGeometry` 直接返回内部结果，可用性标记 fire-and-forget
  - `tileCacheSize=500` 提升瓦片缓存命中率
- 🔧 **非 ArcGIS 地形回退默认值**：SSE=2、tileCacheSize=100，不影响其他地形性能

详见 [`../LLM_record/26-07/26-07-23/2026-07-23-terrain-clamping-arcgis-optimization.md`](../LLM_record/26-07/26-07-23/2026-07-23-terrain-clamping-arcgis-optimization.md)

### V3.3.21 (2026-07-23) — Cesium Composables 架构重构（按功能域分层）

- ♻️ **Cesium composables 架构重构**：将 `useCesium.js` 拆分为按功能域分层的 composables 体系——`core/`（viewer 生命周期）、`scene/`（场景参数）、`camera/`（相机控制）、`layers/`（图层管理）、`interaction/`（交互事件）、`terrain/`（地形切换）、`models/`（模型管理）、`dataImport/`（数据导入）、`toolModules/`（工具模块）
- 🆕 **toolModules 控件拆分**：将原先堆积在 `useCesiumToolModules.js` 中的工具模块拆分为独立 composables
- 🆕 **工具函数提取**：`importUtils.js`（导入工具函数）、`layerUtils.js`（图层工具函数），减少 composables 内部重复逻辑

### V3.3.20 (2026-07-22) — 体积云迁移缺陷修复 + 面板参数补全 + 邮件服务加固

- 🐛 **bottomRadius 统一**：`pipeline.params.bottomRadius` 改为从 `atmosphereParams.bottomRadius` 派生，消除云层基准球与相机偏移基准球 ~830m 错位，修复云漂浮高度错误与移动抖动
- 🐛 **BSM 纹理注入修复**：`_bsmResolveGetTexture` 不再返回自定义 `bind()` 裸句柄（Cesium PostProcessStage 不识别），改为返回 `_syncBSM` blit 写入的共享 `Cesium.Texture`，云影/丁达尔稳定生效
- 🐛 **Aerial 双 gamma 修复**：地面像素不再走 `tonemapDisplay`（ACES+gamma），消除底图过曝白雾；新增 `u_aerialPerspectiveScale` uniform 独立控制空中透视对地面的散射强度
- 🆕 **groundAerialScale 分离**：空中透视 stage 对地面的发白程度独立于 Cloud Stage 云体透视（`aerialPerspectiveScale`），面板新增「地面发白」滑杆
- ⬆️ **shadowFar 提升**：40km → 120km，对齐云可见距离量级，消除 cascade 边界硬切与移动时阴影弹出
- ⬆️ **默认性能档改为均衡**：`DEFAULT_CLOUD_QUALITY` 从 `smooth` 改为 `balanced`（云+轻 BSM/光晕），流畅档 maxSteps 140→220、windSpeed/evolutionSpeed 微调
- 🆕 **面板新增控件**：`groundAerialScale`、`magentaFixStrength`（去品红）、`scatterG1/G2`（HG 散射权重）、`distFadeStart/End`（距离衰减）、`maxRayDistance`（最大采样距离）、`shadowSplitLambda`（级联分配）、`shadowFadeScale`（衰减范围）；全部控件补全 tooltip 描述
- 🔧 **shader 来源统一**：`bundledShaders.js` 为唯一真源，`public/` 与 `lib/Shaders/` 标注为镜像；`aerialPerspectiveEffect.frag` 行尾统一 LF
- 🆕 **体积云加载提示**：开启体积云时弹出 toast 提示「需加载约 4 个 8MB 纹理文件，请稍候」，加载完成后自动切换为成功提示
- 🔒 **SMTP 安全加固**：`SMTP_PORT` 环境变量非数字时不再导致模块级崩溃（安全 int 转换 + 默认值 80）；`check_smtp_configured()` 扩展为 USER/PASSWORD/HOST/PORT 四要素校验
- 📧 **邮件发信重试**：`_send_email_sync` 增加 3 次指数退避重试（1s→2s），每次失败打 WARNING 日志
- 📧 **启动 SMTP 配置检查**：`app.py` lifespan 启动时检查 SMTP 配置并打日志（脱敏显示 SMTP_USER）
- 🐛 **体积云高度渐变淡出**：修复相机升过云顶后云层突然消失——`getRayNearFar` case3 的 near 改为射线进入云顶球面的实际距离（`first.z`），不再从相机近裁面出发耗尽步数；新增 `altitudeFadeRange` 参数（面板「高度淡出范围」），云顶以上线性淡出（流畅 6km / 均衡 8km / 极致 10km）
- 🐛 **云底颜色修复**：云底不再纯黑——`skyGradient` 底部最低值从 0.5 提升到 0.7，新增环境光地板（`skyColor * 0.2`）模拟地面反射与深层多次散射，云底呈自然浅灰色

详见 [`../LLM_record/26-07/26-07-22/2026-07-22-cloud-migration-defect-fix.md`](../LLM_record/26-07/26-07-22/2026-07-22-cloud-migration-defect-fix.md)

### V3.3.19 (2026-07-21) — Cesium 体积云·大气一体化模块（cesium-clouds-atmosphere 移植）

- 🆕 **体积云 + Bruneton 大气集成**：将 `cesium-clouds-atmosphere`（three-geospatial Cesium 移植版）作为正式三维特效模块接入。覆盖体积云 raymarch（多层 + 形状/细节 3D 噪声 + weather 图 + 湍流）、Bruneton 预计算大气（天空 + 太阳圆盘）、空中透视、Beer Shadow Map（云地投影 + 丁达尔光柱）、可选镜头光晕 Bloom、原生 WebGL PBO TAA
- 🆕 **`Cloud/` 模块重写**：原空目录恢复实现，源码以 `Cloud/lib/**` 内联（21 文件，~173KB JS + ~60KB GLSL bundle），新增 Vue 桥接 `setupCloudIntegration` / `cloudParamsApply` / `assetConfig` / `getCesium`，移除对 `dat.gui` 的硬依赖（默认 `enableGui=false`，调试面板由工具面板取代）
- 🆕 **静态资源**：拷贝云 3D 纹理 ~3.8MB（复用 `public/textures/cloud/` 同源 + 补 `stbn.bin`）、Bruneton 大气 LUT ~24MB、蓝噪声、shader GLSL 到 `public/cloud-atmosphere/`，路径通过 `import.meta.env.BASE_URL + 'cloud-atmosphere/'` 解析，兼容 GitHub Pages 子路径部署
- 🆕 **懒加载生命周期**：`cloudsEnabled=false` 时不加载任何资源、Cesium 原生大气保持开启；`true` 时关闭 `skyAtmosphere`/`skyBox` 由 Bruneton 接管，再次关闭 / 组件卸载销毁管线并恢复天空快照
- 🔧 **工具面板体积云卡片重写**：移除 `cloudCoverage` / `cloudQuality` / Frostbite 旧字段，改为三层云覆盖 + 层高/层厚、太阳/云曝光、BSM 阴影/丁达尔、LensFlare Bloom/鬼影/Halo 等共 ~28 个控件；状态文本改为「云+BSM/仅体积云/未启用」
- 🔧 **ESM 适配**：库源码使用裸 `Cesium.xxx`，ESM 打包后会未定义。通过 `Cloud/lib/getCesium.js` + 各模块顶部 `const Cesium = getCesium()` 绑定本地常量，避免对 `window.Cesium` 的隐式依赖
- ⬆️ **Cesium CDN 升级 1.122 → 1.132**：`Cesium.Texture3D` 自 1.130 才引入，1.122 下体积云管线初始化抛 `TypeError: Cesium.Texture3D is not a constructor`；统一升到库官方验证的 1.132 以解锁大气 LUT 与 stbn 的 3D 纹理路径
- 📚 **文件结构同步**：`Docs/Guide/frontend-structure.md` 中 `Cloud/` 树从原 TypeScript 描述更新为新 lib 内联架构

### V3.3.18 (2026-07-21) — Agent 系统提示词平台简介集成 + 八大功能架构文档

- 🆕 **平台简介注入系统提示词**：`agentToolsSchema.js` 的 `buildSystemPromptWithTools()` 在工具说明前新增「平台简介」章节（2D/3D 双引擎、20+ 底图源、多格式数据导入、空间分析、路径规划、三维特效、实用工具、账号体系），用户询问"平台有什么功能/特色"时 AI 助手可准确作答
- 🔧 **助手身份句扩写**：系统提示词开头由"你是一个 WebGIS 地图助手"改为"运行在「WebGIS 3.0」平台上"，并附加"平台问题简洁回答、操作问题引导使用面板"的行为指引
- ℹ️ **三种 AI 模式全覆盖**：平台简介经 `_injectToolPromptIntoHistory()` 注入 history，默认 AI / 个人 Key / 后端代理模式均生效；原有三个工具调用规范与 XYZ URL 表不变
- 📚 **八大功能架构文档**：`Docs/Architecture/` 新增 8 份功能架构说明（2D/3D 双引擎、底图源体系、多格式数据导入、空间分析、路径规划、三维特效、实用工具、账号体系），风格统一（功能定位/文件结构/算法原理/参数表/局限与升级方向）；README 新增「架构文档」章节与跳转表格。其中三维特效文档如实标注了 README 历史描述与当前代码的差异（TAAU/BSM Shadow TAA/大气散射 LUT/wind-core 等已不存在）

详见 [`../LLM_record/26-07/26-07-21/2026-07-21-Agent系统提示词平台简介集成.md`](../LLM_record/26-07/26-07-21/2026-07-21-Agent系统提示词平台简介集成.md)

### V3.3.17 (2026-07-19) — 分享链接隐私过滤 + 3D Tiles ZIP/文件夹导入 + 管理员密码安全加固 + 后端模型选取去随机化

- 🆕 **3D Tiles ZIP/文件夹导入**：`CesiumToolPanel.vue` 新增 ZIP导入/文件夹导入 按钮，`useCesiumDataImport.js` 实现 ZIP 解压（JSZip）→ blob URL 映射 → tileset.json content URL 重写→ Cesium3DTileset 加载，兼容 3D Tiles 1.0/1.1 content 格式
- 🆕 **3D Tiles 本地文件 file:// URL 优先**：`loadTileset` 优先使用 `file.path` 构造 file:// URL 保留相对路径解析能力（Electron），无路径时回退到 blob URL
- 🔒 **管理员密码安全加固**：移除硬编码 `DEFAULT_ADMIN_PASSWORD_LOCAL="123456"`，`_get_admin_password()` 仅在 `APP_ENV=development` 时使用开发默认密码，生产环境 SUPER_USER 未设置则禁用管理员登录（HTTP 503）
- 🐛 **后端模型选取去除随机化**：`_pick_runtime_model` 移除 `random.choice(pool)` 逻辑，管理员在数据库 `system_config.agent_model` 中配置的模型不再被随机选取覆盖，新的优先级为：用户覆盖 > 用户偏好 > 管理员配置 > 环境默认值
- 🗑️ **清理废弃代码**：移除 `import random`（已无其他用途），`model_source="provider-random"` 字符串不再出现
- 🔒 **分享链接隐私过滤**：点击「分享」生成的链接不再包含 `ut`（用户身份）、`loc`（定位授权来源）、`p`（GPS 编码位置）三个用户私有参数；`cs`（罗盘）仅在启用时保留；`cv`（Cesium 相机姿态）等视图还原参数全部保留

详见 [`../LLM_record/26-07/26-07-09/2026-07-09-后端代理模式模型随机选取修复.md`](../LLM_record/26-07/26-07-09/2026-07-09-后端代理模式模型随机选取修复.md)

### V3.3.16 (2026-07-06) — 路径规划搜索集成 + 注记图层 HD 兼容 + 错误处理优化

- 🆕 **驾车/公交规划集成天地图搜索**：`MapPointPickerCard.vue` 新增起点/终点关键词搜索输入框 + 下拉结果列表，AbortController 防竞态保护，支持键盘导航（方向键/Enter）和鼠标选择
- 🆕 **注记图层 HD 兼容**：新增 `withSkipHighResTile` 辅助函数，4 个 `category='label'` 图层（天地图 cia/cva、GeoVIS cia、高德注记）跳过 `zDirection` 高清瓦片优化，避免注记文字在非整数 zoom 时显示过小
- 🆕 **TokenMissingError 语义化错误**：驾车规划新增 `TokenMissingError` 自定义错误类，Token 缺失时显示明确配置提示
- 🔧 **错误判断修复**：移除 `e instanceof TypeError` 网络错误判断（误捕渲染链路 TypeError），改用 `/failed\s+to\s+fetch/i` 精准识别
- 🔧 **调试/渲染顺序调整**：驾车规划先更新调试信息再执行地图渲染，确保渲染失败后调试数据不丢失
- 🔧 **公交规划 Token 前置校验**：构建请求 URL 前检查 Token 是否为空，空则抛语义化错误
- 🐛 **Edit 工具重复内容修复**：清理 `MapPointPickerCard.vue` 中因连续 Edit 替换导致的重复 import/props/emits/代码块

详见 [`../LLM_record/26-07/26-07-06/2026-07-06-路径规划搜索集成与bug修复.md`](../LLM_record/26-07/26-07-06/2026-07-06-路径规划搜索集成与bug修复.md)

### V3.3.15 (2026-07-02) — GPS 定位授权逻辑修复

- 🐛 **修复定位授权逻辑**：仅当用户明确授权 GPS 定位（`source === 'gps'`）时，才在 URL 中设置 `loc=1` 并将坐标编码写入 `p` 参数
- 🐛 **IP 定位不再写入 `loc=1` 和 `p` 参数**：IP 定位仅保留全局定位上下文供内部使用，URL 参数保持 `loc=0`、`p=0`
- 🔧 **`useUserLocation.js::markLocationSuccessFlagInUrl()`**：新增 `source` 参数，仅 GPS 定位时写入 `loc=1`
- 🔧 **`useMapState.js::resolveLocationState()`**：重构为解析定位授权状态，新增 `hasGpsAuthorization` 和 `urlHasLocFlag` 字段
- 🔧 **`useMapState.js::resolvePositionCode()`**：仅 `hasGpsAuthorization` 为 true 时编码 GPS 坐标到 `p` 参数
- 🔧 **`useMapState.js::parseUrlToState()`**：仅 URL 中 `loc=1` 时解码 `p` 参数
- 🔧 **`useMapState.js::buildQuery()`**：基于 `shouldSetLoc` 同步设置 `loc` 和 `p` 参数

详见 [`../LLM_record/26-07/26-07-02/2026-07-02-gps-location-auth-fix.md`](../LLM_record/26-07/26-07-02/2026-07-02-gps-location-auth-fix.md)

### V3.3.14 (2026-06-29) — 下载底图跳转修复 + 标注功能修复 + TOC 缓存系统修复 + TIF 渲染优化 + CesiumContainer 全面 Code Review

- 🐛 **修复"下载底图"按钮无法跳转到工具箱下载Tab**：HomeView.vue 中 `<SidePanel>` 组件遗漏 `:toolbox-tab="toolboxTab"` 属性绑定
- 🐛 **修复标注功能 4 个问题**：重复 Toast 消息、catch 正则遗漏"地图已卸载"、await 后地图存活校验缺失、选点模式无 crosshair 光标指示
- 🐛 **修复 TOC 缓存系统（统一修复 3 个 Bug）**：`layerTree` 缓存键仅含图层 ID，导致重命名、可见性勾选、透明度滑杆的 UI 变更均不生效
- 🚀 **单波段 TIF 渲染范围优化**：从 2%-98% 百分位截断改为智能 nodata 检测 + 全有效范围渲染。新增 `detectDataRange()` 函数（哨兵值 3σ 检测 + GAP 离群检测），有效数据不再被截断
- 🔍 **CesiumContainer.vue 全面 Code Review（6 维度审查）**：修复 3 个严重 Bug（体积云清理解构错误、大气系统双写冲突、重试路径资源泄漏）+ 4 个中等问题（异步循环守卫、bootCesium 并发保护、重试上限硬顶、FPS 调试面板移至 DEV）+ 代码规范改进（JSDoc、死代码清理、回调清理）

详见 [`../LLM_record/26-06/06-29/`](../LLM_record/26-06/06-29/) 目录

### V3.3.13 (2026-06-28) — LLM 参数动态配置管理（管理员后台）

- 🆕 **管理员控制台新增 LLM 参数配置面板** (`AdminControlPanel.vue`)：支持动态修改后端运行时读取的 Agent 对话参数，修改后**无需重启服务即时生效**
- 🆕 **可配置参数**：Base URL、Model、Available Models 列表、Timeout、Max Tokens、Temperature (1.0)、Top P (0.95)、Extra Body (JSON)、System Prompt、Stream、Guest/Registered 每日额度
- 🆕 **后端动态读取机制**：所有参数存储在数据库 `system_config` 表，后端运行时通过 `_get_agent_provider_config_sync()` 实时读取，前端 AI 助手、Agent 对话、模型列表等功能统一使用这些配置
- 🔧 **默认参数已标准化**：Temperature=1、Top P=0.95、Max Tokens=32768、Extra Body 包含 `chat_template_kwargs.enable_thinking=true` 和 `reasoning_budget=16384`
- 🔧 **前后端链路一致性**：`ApiKeysManagementPanel.vue`、`ChatPanelContent.vue` 均从后端动态获取配置，彻底消除硬编码

### V3.3.12 (2026-06-27) — 体积云模块重构 + 洪水模拟 + 漫游导航指引

- 🆕 **体积云独立模块** (`Cloud/`)：从 `CesiumAdvancedEffects.vue` 提取为独立 TypeScript 模块（CloudManager / CloudPresets / CloudUniforms / cloudIntegration / useVolumetricCloud / 4 个 GLSL Shader / 纹理资源）
- 🆕 **洪水模拟功能**：通过 `useCesiumToolModules.js` 控制中心接入「洪水模拟」按钮 + 动态速度滑块（默认值域÷10，10s 完成），`FluidSimulationPanel.vue` 提供 `requestAnimationFrame` 水位自动上涨动画
- 🆕 **漫游导航指引** (`NavGuideHUD` + `NavTargetDialog`)：三选一对话框（搜索/数据要素/地图点选），屏幕顶部方向箭头 + 距离，Selection Indicator 持久聚焦，导航独立于漫游状态
- 🆕 **漫游坐标显示** (`PlayerController`)：漫游模式下实时显示人物世界坐标
- 🆕 **漫游相机速度同步** (`CameraSystem`)：相机移动速度与漫游速度参数联动
- 🔧 **CesiumAdvancedEffects.vue**：删除体积云相关代码，改为调用 Cloud/ 模块
- 🔧 **useCesiumToolModules.js**：体积云控件重构为独立 `cloudParams` + 洪水模拟/导航 action/control/state

### V3.3.11 (2026-06-26) — 人物漫游控制器集成（第一/第三人称 + Rapier 物理）

- 🆕 **人物漫游控制器** (`PlayerController/`)：集成 cesium-player-controller，支持第一/第三人称视角切换、WASD 移动、跳跃、飞行模式
- 🆕 **Rapier 物理碰撞**：胶囊体碰撞 + 地形碰撞 + 射线避障，角色可在 3D Tiles 和地形上行走
- 🆕 **动画状态机**：idle/walk/run/jump/fly 多动画自动切换，支持三段跳跃
- 🆕 **弹簧相机**：第三人称弹簧阻尼跟随 + 过肩视角 + 射线防穿墙
- 🆕 **操作提示面板** (`PlayerGuidePanel.vue`)：右上角悬浮键位说明，实时显示视角/飞行状态
- 🆕 **控制台调试参数**：行走速度、飞行速度、重力、跳跃高度、鼠标灵敏度滑块实时调节
- 🆕 **Cesium ESM 垫片** (`cesium-shim.js`)：桥接 CDN Cesium 与 npm ESM 导入，消除双实例冲突
- 🔧 **Vite 配置**：添加 `cesium` alias + `optimizeDeps.exclude`，确保单一 Cesium 实例
- 🐛 **修复人物漫游面板滑块类型**：控件 `type: 'slider'` → `type: 'range'`，与项目统一的 `lil-gui` 渲染管线对齐，修复滑块降级为文本输入框的问题
- 🐛 **修复 ArcGIS 地形无法被漫游系统识别**：新增 `ArcGISTerrainProvider` 增强包装器（参照天地图 `GeoTerrainProvider` 补充 `availability` + `getTileDataAvailable`），使 `sampleTerrainMostDetailed` 原生支持 ArcGIS 地形 + 降级兜底到 `sampleTerrain(17)`
- 🐛 **修复 ArcGIS 包装器 availability 精度问题**：逐级标记所有层级（0→maxLevel）全球可用，修复 `getMaximumLevelAtPosition` 返回 0 导致采样最低精度的 bug

详见 [`../LLM_record/26-06/26-06-26/2026-06-26-player-controller-integration.md`](../LLM_record/26-06/26-06-26/2026-06-26-player-controller-integration.md)

### V3.3.10 (2026-06-26) — 大气系统清理 + 场景美化 + 热带浅水 + Tellux 模块移植

- 🆕 **场景美化模块** (`useCesiumBeautify.js`)：HDR + PBR_NEUTRAL 色调映射 + FXAA + 定向光 + 天空大气微调，控制面板可调
- 🆕 **热带浅水场景** (`ShallowWater/`)：Three.js 叠加层，焦散/折射/物理吸色/体积云/闪电
- 🆕 **模型管理器** (`useCesiumModelManager.js`)：glTF/GLB 模型加载、地理坐标定位、动画控制
- 🆕 **增强相机** (`useCesiumCameraEnhanced.js`)：弹簧物理相机、自定义缓动、飞行队列
- 🆕 **高度采样器** (`useCesiumHeightSampler.js`)：地形高度查询、批量异步采样、屏幕坐标拾取
- 🆕 **大气高度阈值**：相机低于 800m 自动关闭大气增强，避免与晨昏半球冲突
- 🔧 **移除 AtmosphereManager**：删除 `atmosphere/` 目录（14 个文件），清理 CesiumContainer.vue
- 🔧 **移除旧体积云**：删除 `Clouds/` 目录（12 个文件），由 CesiumAdvancedEffects 内置体积云替代
- 🔧 **晨昏半球无限高度**：`lightingFadeOutDistance` / `nightFadeOutDistance` 改为 MAX_SAFE_INTEGER
- 🔧 **大气光照强度调优**：`atmosphereLightIntensity` 从 11.5 调整为 5.5
- 🐛 **修复 CesiumAdvancedEffects.vue BOM 头**
- 📝 **完整文档**：详细的移植日志和技术文档

详见 [`../LLM_record/26-06/26-06-26/2026-06-26-tellux-atmosphere-migration.md`](../LLM_record/26-06/26-06-26/2026-06-26-tellux-atmosphere-migration.md)

### V3.3.9 (2026-06-26) — 大气 LUT 纹理集成修复 + TAAU 时序上采样 + BSM Shadow TAA + 模块卡片 UI 清理

- 🐛 修复 `CesiumAdvancedEffects.vue` 和 `FluidSimulationPanel.vue` 文件开头的 UTF-8 BOM 头问题。
- 🐛 修复 `atmosphereLutResources.js` 资源销毁保护，添加 try-catch 防止单个纹理销毁失败阻断后续清理。
- 📝 为 GLSL 和 JS 中的大气散射物理常数添加详细注释（Rayleigh/Mie 散射系数、标高等）。
- ✅ 验证阶段三（大气保真）实现完整，包括 LUT 纹理创建、大气透视合成、天空辐照度计算。
- 🆕 新增 `useCesiumTemporalUpsampling.js` 模块，实现 TAAU 16x 上采样、方差裁剪、速度重投影、STBN 蓝噪声。
- 🆕 新增 `shadowResolveShaders.js` 模块，实现 BSM Shadow TAA 时序抗锯齿。
- 🔧 集成 TAAU Resolve Stage 到 Cesium PostProcessStage 渲染管线，实现完整生命周期管理。
- 🆕 完善质量预设系统，新增 `ultra` 档位（stepCount: 128, maxDistance: 720000）。
- 🧹 清理 CesiumToolPanel.vue 引入 lil-gui 后遗留的约 200 行废弃 CSS（`.control-row` / `.control-label` 等手写控制样式）
- 🎨 模块卡片视觉增强：左侧渐变色条 + 图标升级 + hover 阴影 + 展开动画 + 状态圆点指示器
- 🐛 隐藏 LilGuiControls 重复标题（lil-gui title 与 module-head 标题冲突）
- 🐛 **Code Review 三轮修复（30 个问题）**：shadowResolveShaders GLSL 兼容性（FRAG_COLOR/SAMPLE_TEX/version guard）；质量预设统一（useCesiumToolModules 导入 QUALITY_PRESETS）；TAAU 每帧 GC 优化（scratch Cartesian2）；resolution uniform 窗口缩放同步；atmosphereLutResources 移除 viewer 引用；cleanup 补全 matrices 置 null；移除未使用的 shader uniform/config/字段；FluidSimulationPanel 死 CSS 清理
- 🐛 **修复 Cesium → OL 图层同步**：`setBaseLayerActive` ID 类型不匹配（`layerList` 存储图层源 ID，`selectedLayer` 存储预设 ID），简化为直接设置 `selectedLayer.value`
- 🚀 **体积云性能优化**：减少阴影计算步数（-55%）、LOD 距离优化（-65%）、远处禁用昂贵阴影（-85%）、自适应步长、更激进的早期终止、分辨率缩放模块

详见 [`../LLM_record/26-06/26-06-26/2026-06-26-atmosphere-lut-integration-fix.md`](../LLM_record/26-06/26-06-26/2026-06-26-atmosphere-lut-integration-fix.md)、[`../LLM_record/26-06/26-06-26/2026-06-26-module-card-ui-cleanup.md`](../LLM_record/26-06/26-06-26/2026-06-26-module-card-ui-cleanup.md)、[`../LLM_record/26-06/26-06-26/2026-06-26-code-review-taau-lilgui-fix.md`](../LLM_record/26-06/26-06-26/2026-06-26-code-review-taau-lilgui-fix.md) 和 [`../LLM_record/26-06/26-06-26/2026-06-26-cloud-performance-optimization.md`](../LLM_record/26-06/26-06-26/2026-06-26-cloud-performance-optimization.md)

### V3.3.8 (2026-06-22) — 暂存区 Code Review 修复

- 🐛 修复 `useCreateManagedVectorLayer.js` 在图层 ID 创建前备份样式导致的 `id` 时序错误。
- 🐛 修复 `clearManagedFeatureHighlight(feature)` 旧调用链缺少 `layerId` 时无法通过 Pinia store 清理高亮的问题。
- 🐛 修复 `forEachFeatureAtPixel` 返回值语义误用，确保点击命中统计可继续遍历。
- 🧹 清理维护日志 trailing whitespace，保证 Git whitespace 检查通过。

详见 [`../LLM_record/26-06/26-06-22/2026-06-22-fix-staged-feature-highlight-review.md`](../LLM_record/26-06/26-06-22/2026-06-22-fix-staged-feature-highlight-review.md)

### V3.3.8 (2026-06-21) — 要素高亮 Pinia 化 & 连续多选样式持久化

#### ✨ 要素高亮系统重构

把高亮状态从 composable 闭包迁移到 Pinia store，彻底解决"连续多选样式丢失"问题。

| 改动 | 文件 |
|------|------|
| 🆕 新增 Pinia store | `frontend/src/stores/useFeatureStyleStore.ts` |
| 🆕 新增 FeatureKey 工具 | `frontend/src/utils/map/featureKey.js` |
| ♻️ 闭包变量 → 薄壳 store | `frontend/src/composables/map/features/useManagedFeatureHighlight.js` |
| ♻️ 支持 Ctrl/Shift 多选 | `frontend/src/composables/map/features/useMapEventHandlers.js` |
| 🐛 TOC 移除图层联动清理 | `frontend/src/stores/useTOCStore.ts` |
| 🐛 `syncLayers` 差量清理 | `frontend/src/stores/useLayerStore.ts` |
| 🐛 `setStyle(null)` 前备份样式 | `useCreateManagedVectorLayer.js` + `useUserLayerActions.js` |

详见 [`../LLM_record/26-06/26-06-21/2026-06-21-feature-style-pinia-multi-select.md`](../LLM_record/26-06/26-06-21/2026-06-21-feature-style-pinia-multi-select.md)

#### ✨ 增强要素属性 HTML 解析

`useLayerMetadataNormalization.js` 重写表格解析器：

- ✅ `<thead>` 列索引表头映射（`name`/`value` 列自动识别）
- ✅ `<dl>/<dt>/<dd>` 定义列表支持
- ✅ `<Null>` 占位符归一化（OSM / Cesium / GeoServer 约定）
- ✅ 嵌套表格命名空间（`parent.child`）
- ✅ 同名多值合并
- ✅ `<script>` / inline 事件 / `javascript:` URL 主动剥离

**修复用户截图**：属性表 `description` 字段从一长串乱码展开为多行字段。

详见 [`../LLM_record/26-06/26-06-21/2026-06-21-enhance-html-attribute-parser.md`](../LLM_record/26-06/26-06-21/2026-06-21-enhance-html-attribute-parser.md)

#### 🐛 高亮 Pinia 化后置修复（2026-06-21 同日补遗）

针对前两条改造的 Code Review 发现修复：

- 🐛 **`useFeatureStyleStore.ts` TS 类型缺失**：`highlightFeature` 内 `targets` 数组元素补充 `feature: any` 字段类型；`syncLayerHighlights` 的 `callbacks` 默认值类型显式声明 `cb = callbacks || {}`，消除 `Property 'restoreStyle'/'lookupFeature'/'applyHighlight' does not exist on type '{}'` 报错
- 🐛 **`useMapUIEventHandlers.js` 破坏性重命名回滚**：`zoomToManagedFeature` 恢复原参数名，`void zoomToManagedFeature` 保留契约引用，避免调用方传参静默失效
- 🐛 **`useLayerMetadataNormalization.js` dl 合并顺序反**：修正 `{ ...dlParsed, ...next }` → `{ ...next, ...dlParsed }`，避免解析值被原 attributes 覆盖
- ♻️ **`useManagedFeatureHighlight.js` 封装性回填**：删除对 store state 的直接操作（`store.highlightedFeatures.delete` 等），统一通过 `store.clearHighlight` 行动
- ♻️ **抽离 `getFeatureIdFromFeature` 工具函数**：消除 4 处重复的 `getId() ?? get('_gid') ?? get('id')` 回退逻辑，统一到 `utils/map/featureKey.js`

详见 [`../LLM_record/26-06/26-06-21/2026-06-21-fix-feature-style-store-types-and-bugs.md`](../LLM_record/26-06/26-06-21/2026-06-21-fix-feature-style-store-types-and-bugs.md)

---

### V3.3.8 (2026-06-19) — Cesium 数据导入 + 底图预设统一

- 🆕 Cesium 数据导入（GeoJSON / KML / KMZ / SHP / GLB / GLTF / CZML / 3D Tiles）
- 🆕 Cesium OSM Buildings + Google Photorealistic 3D Tiles 叠加层
- 🆕 底图预设统一接入（OL / Cesium 共用 `BASEMAP_PRESETS`）
- 🆕 字体栈 CSS 变量（`--font-*`）
- 🐛 `buildShareMarkedUrl` 中 `loc` 提前重置导致分享链接 `p` 参数丢失
- 🐛 Code Review 修复（响应式转发 / KMZ BlobURL 泄漏 / Dialog 重入 / 键盘可达性等）

详见 [`../LLM_record/26-06/26-06-19/`](../LLM_record/26-06/26-06-19/)

---

### V3.3.6 (2026-06-18) — OL / Cesium URL 双向视图同步

- 🆕 `view=ol|cesium` 引擎参数，刷新 / 分享可恢复 2D / 3D 面板
- 🆕 `viewScaleConverter.js`（OL zoom ↔ Cesium camera height 换算）
- 🆕 `urlConstants.js` + `urlQueryReader.js`（URL 统一管理）
- 🐛 Cesium 默认中国中心相机高度 `15,000,000m → 6,000,000m`

---

### V3.3.5 (2026-06-15) — 运行时 Token 池 + 备用 Token

- 🆕 `/api/runtime-config/map-tokens` 运行时下发天地图 / Cesium 主备 token 池
- 🆕 高德 / Agent / 天地图 / Cesium Ion 四类 API 备用 token 管理面板
- 🆕 2D / 3D 视图初始化失败自动尝试备用 token

---

### V3.3.0 (2026-06-05) — Chat Function Calling GIS + 404 兜底

- 🆕 Agent Function Calling 三层降级（原生 → 文本解析 → 关键词意图）
- 🆕 `agentToolsSchema.js` / `AgentExecutor.js` / `GISCommander.js`
- 🆕 `stores/useChatStore.ts` Chat 工具调用状态
- 🆕 `views/NotFoundView.vue` 404 兜底页面

---

### V3.2.9 (2026-06-04) — WebGL 栅格渲染器

- 🆕 `dataImport/webglRasterRenderer.js` GPU 并行像素处理
- 🚀 10000×10000 TIF 渲染 `3-5 秒 → <50ms`（60-100 倍提升）

---

### V3.1.0 — 在线底图下载

- 🆕 `MapDownloader.vue` 底图源选择 + 范围选择 + 异步任务
- 🆕 `useDownloadStore.ts` 下载任务 Pinia 状态
- 🆕 `api/download.js` 任务提交 / 轮询 / 文件下载

## 更早版本

### 🔄 V3.0.7 (2026-05-01)
#### 🔹 在线地图性能优化与功能完善

本次版本聚焦**底图/图层切换体验、内存稳定性、弱网兼容性**，全面解决卡顿、延迟、闪烁、内存泄漏等问题，图层操作响应速度、界面流畅度、长期运行稳定性实现大幅提升，同时保持功能兼容、无感升级。

---

#### 🚀 核心优化（重点）
##### 1. 图层切换性能极致优化
- 移除**多层防抖嵌套**，统一防抖策略，切换响应延迟从 **600ms → 300ms**，提速 50%
- 优化地图渲染逻辑，合并冗余重绘操作，切换时界面**无闪烁、无抖动**
- 新增快速失败机制，底图验证超时从 **3s → 1.5s**，弱网环境反馈更及时

##### 2. 内存泄漏 & 资源管控
- 新增 `AbortController` 异步请求中断控制，切换时自动清理未完成请求
- 实现 LRU 缓存限制，错误状态集合固定容量 50 条，杜绝内存无限增长
- 优化图层实例生命周期管理，长期运行地图不卡顿、不崩溃

##### 3. 交互体验升级
- 图层切换、底图加载、顺序调整全程**丝滑流畅**
- 避免重复触发、重复加载、重复渲染，操作更跟手
- 状态更新批处理，界面响应更统一、无跳变

##### 4. 可靠性 & 稳定性增强
- 移除危险的“跳过验证直接加载”逻辑，底图状态判断准确率提升至 99%+
- 完善异常捕获、加载失败提示，避免控制台报错
- 兼容国内外地图服务、天地图、自定义底图服务

---

#### 📊 优化前后对比
| 体验指标 | 优化前 | 优化后 | 提升效果 |
|--------|--------|--------|----------|
| 图层切换响应延迟 | 600ms | 300ms | 速度提升 50% |
| 底图服务验证超时 | 3000ms | 1500ms | 弱网体验大幅改善 |
| 页面重绘次数 | 3~4 次/次操作 | 1 次/次操作 | 无闪烁、更流畅 |
| 内存占用趋势 | 持续增长 | 恒定稳定 | 长期使用不卡顿 |
| 功能成功率 | 85% | 99%+ | 几乎零失败 |

---

#### 📦 涉及文件
- `useLayerControlHandlers.js` —— 图层切换核心逻辑
- `useBasemapSelectionWatcher.js` —— 底图选择监听
- `useBasemapResilience.js` —— 底图验证与容错
- `useBasemapStateManagement.js` —— 状态与事件批处理

---

#### ⚠️ 兼容说明
- **无破坏性变更**：对外 props / events 完全保持不变
- 父组件、子组件调用逻辑无需修改
- 可直接升级，支持一键回滚

---

#### ✅ 使用者收益
1. **操作更流畅**：图层切换秒响应，无延迟、无卡顿
2. **长期更稳定**：地图长时间运行不崩溃、不内存溢出
3. **网络更兼容**：弱网环境下加载更快、提示更准确
4. **维护更简单**：逻辑统一、代码健壮，减少线上问题

### V3.0.0 (2026-04-17)
#### 🔹 前后端分离架构完整版

**新增**：
- ✅ 独立 frontend 和 backend 子目录
- ✅ FastAPI 后端框架搭建
- ✅ Docker 容器化部署
- ✅ GitHub Actions CI/CD 自动化（前后端分离部署）
- ✅ Hugging Face Spaces 自动部署
- ✅ 详细的项目文档（README）

**改进**：
- ✅ 前后端 API 解耦
- ✅ 后端依赖管理（使用 uv）
- ✅ 构建流程优化

**文档**：
- ✅ 根目录整体项目文档（本文件）
- ✅ 前端详细开发指南
- ✅ 后端详细开发指南

### 历史版本
- V2.8.9+：单一全栈应用，持续迭代优化
- V1.0.0：初始版本
