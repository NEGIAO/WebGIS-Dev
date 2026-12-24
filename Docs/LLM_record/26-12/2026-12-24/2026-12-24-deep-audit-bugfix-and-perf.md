# 深度体检缺陷修复、性能优化与规范收口

- **日期与时间**：2026-12-24 14:55（Asia/Shanghai）
- **基线版本**：`V3.7.45`（HEAD `49decd330`）
- **任务等级**：L2/L3 综合治理（安全加固、并发/事件循环治理、前后端 Bug 与内存泄漏修复、首屏包瘦身、UI 令牌收口与回归测试）

---

## 一、任务目标与验收标准

1. 完成前后端只读深度审计中已实证的 P0/P1/P2 安全、并发、稳定性与性能问题修复（严格遵守 `Docs/Force_command.md` 与 HF Space 红线，不触碰 Git 写操作，不给用户已拍板公开的 `/monitor/logs/stream` 加鉴权）。
2. 收口前端首屏打包回流（移除 `main.ts` 对 `autoLocationMark` 和 `apiAuthMe` 的静态导入，避免 `axios` 等进入登录页入口包），补充缺失的 `cesium.drawMeasure.toast.coordsCopied` 国际化键。
3. 清理无定义 CSS 变量与零视觉回归的冗余 `var(--token, #hex)` / `#ffffff` 写法，并收紧 `Scripts/ui-conventions-baseline.json`。
4. 补充前后端专项回归测试并消除已知的测试噪声告警。
5. 全部 7 项仓库门禁、`check_app_import.py`、后端 `pytest`、前端 `typecheck` / `eslint --max-warnings=0` / `vitest` / `build` / `check:basemap-catalog` / `check:layer-definitions` / `shaders:check` 及 HF 红线扫描全部通过。

---

## 二、根因与影响分析（选定方案）

### 后端（Phase 1）
- **OAuth / Google One Tap（P0）**：`_normalize_google_profile` 对 `email_verified` 使用 `bool(...)`，在 Google tokeninfo 返回字符串 `"false"` 时误判为 `True`；`verify_google_id_token` 缺 `iss` 校验与网络/JSON 异常处理。改为严格布尔解析 + `iss` 校验 + 异常兜底（同步覆盖 token/profile 请求）。
- **瓦片模板 SSRF 绕过与不安全格式化（P0）**：`_validate_tile_template` 先把 `{z}/{x}/{y}/{s}` 替换成 `"0"/"a"` 再解析主机名，攻击者可在 host 内嵌入占位符绕过内网校验；下游 `.format()` 存在 `KeyError: 's'` 与格式串 DoS 风险。改为先解析原始模板拒绝 scheme/netloc 含 `{`/`}` 与 `{s}`，下游统一用纯字面量 `render_tile_url()` 替换；顺修取消任务缺少归属校验（403）、GDAL 裁剪/重采样同步阻塞事件循环、临时 `.clip.tif`/`.resample.tif` 未清理、僵尸非终态任务长期残留。
- **认证安全与事件循环阻塞（P1/P2）**：`register_user` 在 `/verify-code` 后的 5 分钟窗口内忽略 `email_code`，补绑定校验并消费记录；`login_user` 限频改用 `_extract_identity_ip`；`verify_guest_token_active_strict` 与 `_verify_password` 放入 `asyncio.to_thread`；`sync_email_avatar` 加有界 per-user 冷却防刷；`bind_email` 区分 `sqlite3.IntegrityError`（409）与 `rowcount`。
- **实时统计、监控与全局兜底（P1/P2）**：`OnlineUserTracker.snapshot_debug()` 在锁外迭代 `self._connections` 存在并发 `RuntimeError`；`_sync_pid_beat_summary_locked` 增加 O(1) 快路径；`_stream_tickets` 加 4096 上限；游客 `session_sig` 从 `session["token"]` 兜底补齐并校验活跃会话（P2 收口）；SSE 连接首帧仅推当前队列、广播串行化并记录后台 Future 异常；`online_guest_records_db` 纳入带锁 10s 缓存；`_StdoutInterceptor` 加锁与 `__getattr__`；`hf_generator` 补断连检查（不加鉴权）；`_warned_unknown_origins` 加 512 上限；生产环境 `global_exception_handler` 脱敏原始异常细节。
- **Agent 对话上游与配额（P1/P2）**：修复 `_is_agent_key_retryable_error` 漏判中文鉴权失败文案，区分流式 404/405（换 endpoint）、401/403/429（换 key）与确定性 4xx；分离 `emitted_reasoning` 与 `committed`，恢复思考模型耗尽 `max_tokens` 无正文时的诊断提示；流式断连且已输出内容时在 `finally` 扣减最低配额；`GET /api/agent/models` 对齐 `override_api_key` 长度与白名单策略；`PATCH /api/agent/user/preference` 切 `require_account` + Pydantic 校验 + `iso_now()` + 错误脱敏。
- **IP 地理、网络守卫、密钥管理、后台与空间路由（P1/P2）**：高德 `/v3/ip` 海外空列表返回 `None` 触发兜底、`amap_reverse_geocode` 归一列表字段、`_is_private_ip` 复用 `core.net_guard.is_private_ip`；`net_guard` DNS 缓存加锁并切 `time.monotonic()`；`api_keys_management` 备用密钥增删改为单事务原子操作（保 ID/metadata）并提供批量查询；`admin.py` 修复 `NULL` WHERE、`__rowid` 校验、`sqlite3.Error` 映射与数值配置解析容错；`spatial_analysis` 改同步 `def` 由 FastAPI 自动丢线程池。

### 前端（Phase 2 & 3）
- **Cesium 底图切换器/图层/启动（P0/P1）**：`useCesiumBasemapSwitcher.isCircuitOpen` 改 Vue `ref(false)` 并加 `validationSeq` 防止旧 `readyPromise` 串扰；`useCesiumLayers.cleanupLayers()` 清理切换器与 `rsvcInitTimer`；`useCesiumBootstrap` 仅在活跃底图栈含天地图时消耗 `tianditu_tk` 并调用 `cleanupGroundAtmosphereFade`。
- **运行时 Map Token 缓存（P0）**：初次加载失败不再置 `hasLoadedRuntimeTokens = true`；`force: true` 重载不再合并旧 `cachedTokens`；增加 `loadSeq` 竞态保护。
- **Agent 对话与 SSE（P0）**：`dispatchSend` 同步置 `isLoading = true` 防止双发；`executeToolsAndUpdateUI` 校验 `seq` 与消息对象引用防止清空后崩溃；隔离 `reloadAgentConfig` 异常避免覆盖已成功回复；`agentChatStream` 补齐身份/分享模式头隔离、`\r\n\r\n` 与 EOF flush、`reader.releaseLock()`，非流式接口透传 `AbortSignal`。
- **泄漏、竞态与性能（P1/P2）**：`useCesiumInteractions` `MOUSE_MOVE` 合帧 rAF 降 GPU readback；`gltfLoader` 补齐 `positionWC` 与 `Cartographic.fromCartesian` 空值守卫；`dataSourceLifecycle.clearAllDataSources` 在 viewer 为空时仍释放资源；`planar-route/utils/comm.ts` 改 SVG data URI；`useMapDrawingActions`、`PersistentAnnouncementBar`、`LocationSearch`、`LayerControlPanel`、`useDownloadStore`、`useAttrStore`、`useMapSwipe`、`GeorefStudio`、`useMapEventHandlers`、`usePanelDragResize`、`useMarkdownRenderer`、`LogMonitor`、`nonGeorefTiffLayer`、`useBasemapSelectionWatcher` 补齐清理、竞态守卫与浅响应/排序优化。
- **包体积、构建与 UI 规范（Phase 2.6 & 3）**：`main.ts` 动态导入 `autoLocationMark` 与 `apiAuthMe`；`vite.config.ts` 在 Vitest 下禁用 `vueDevTools()`；补齐 `cesium.drawMeasure.toast.coordsCopied`；修复 4 处未定义 CSS 变量并清理冗余 `var(--token, #hex)` 与 `#ffffff`（跳过 InfoBox iframe 兜底与主题预览色块）。

---

## 三、改动文件清单

- **后端（21 个）**：`backend/api/auth/{oauth,verification,routes,session,dependencies}.py`、`backend/domains/tiles/download/{download,tile_engine,task_scheduler}.py`、`backend/domains/tiles/georef/georef_engine.py`、`backend/api/{realtime_stats,statistics,monitor,api_keys_management,admin,location}.py`、`backend/api/agent_chat/{upstream,routes}.py`、`backend/api/spatial/router.py`、`backend/services/ip_geo.py`、`backend/core/net_guard.py`、`backend/app.py`
- **后端测试与结构文档（4 个）**：`backend/tests/test_audit_security_and_reliability.py`（新增）、`backend/tests/test_crs_endpoints.py`、`backend/tests/test_crs_service.py`、`Docs/Guide/backend-structure.md`
- **前端核心与性能修复（29 个）**：`frontend/src/main.ts`、`frontend/vite.config.ts`、`frontend/src/api/backend/agent.ts`、`frontend/src/domains/common/services/runtimeMapTokens.ts`、`frontend/src/domains/common/chat/components/ChatPanelContent.ts`、`frontend/src/domains/common/chat/composables/agentConfig/llmCall.ts`、`frontend/src/domains/cesium/composables/layers/{useCesiumBasemapSwitcher,useCesiumLayers}.ts`、`frontend/src/domains/cesium/composables/core/useCesiumBootstrap.ts`、`frontend/src/domains/cesium/composables/interaction/useCesiumInteractions.ts`、`frontend/src/domains/cesium/composables/dataImport/{dataSourceLifecycle.ts,loaders/gltfLoader.ts}`、`frontend/src/domains/cesium/modules/planar-route/utils/comm.ts`、`frontend/src/domains/ol/composables/{useMapDrawingActions,useMapEventHandlers,useMapSwipe}.ts`、`frontend/src/domains/ol/basemap/composables/useBasemapSelectionWatcher.ts`、`frontend/src/domains/ol/components/LogMonitor.ts`、`frontend/src/domains/ol/search/components/LocationSearch.ts`、`frontend/src/domains/ol/layer/components/LayerControlPanel.ts`、`frontend/src/domains/ol/data-import/raster/nonGeorefTiffLayer.ts`、`frontend/src/domains/common/shell/PersistentAnnouncementBar.ts`、`frontend/src/domains/common/data-import/{stores/useDownloadStore.ts,components/GeorefStudio.ts}`、`frontend/src/domains/common/attribute/stores/useAttrStore.ts`、`frontend/src/domains/common/composables/usePanelDragResize.ts`、`frontend/src/domains/common/utils/useMarkdownRenderer.ts`、`frontend/src/locales/{zh-CN,en-US}/cesium-basic.ts`
- **CSS 令牌与 UI 门禁（20 个）**：`Scripts/ui-conventions-baseline.json`、`frontend/src/assets/tool-panel-theme.css`、`frontend/src/app/{PrivacyPolicy,RegisterView,TermsOfService}.vue`、`frontend/src/domains/cesium/vendors/cesium-navigation/styles/cesium-navigation.css`、`frontend/src/domains/cesium/components/CesiumDrawMeasurePanel.vue`、`frontend/src/domains/ol/components/{MapContainer,MapControlsBar}.vue`、`frontend/src/domains/ol/layer/components/{AttributeTable,LayerControlPanel}.vue`、`frontend/src/domains/common/components/{CesiumExtentPicker,ExtentPicker,GisDropOverlay}.vue`、`frontend/src/domains/common/basemap/identifyPresentation.ts`、`frontend/src/domains/common/data-import/components/GeorefStudio.vue`、`frontend/src/domains/common/layer-tree/components/{AmapAoiInjectDialog,TOCPanel,TOCTreeItem}.vue`、`frontend/src/domains/common/shell/Message.vue`
- **前端测试（4 个）**：`frontend/tests/audit/auditBugfixRegressions.test.ts`（新增）、`frontend/tests/auth/agentStream401.test.ts`、`frontend/tests/ui/chatEnhancements.test.ts`、`frontend/tests/layer-tree/tocTabState.test.ts`

---

## 四、实测验证结果

### 关键量化改善
- **首屏入口包体积**（`frontend/dist/assets/index-*.js`）：**246.95 kB / gzip 81.76 kB → 184.92 kB / gzip 58.21 kB**（**−62.03 kB / −23.55 kB gzip，−28.8%**；已移除无用的 `apiAuthMe` 动态导入告警）。
- **UI 硬编码 6 位 hex 棘轮**（`CheckUiConventions.py`）：**606 → 503**（−103 处，零视觉回归，0 硬错误）。
- **后端测试告警**：**7 → 2**（清理 4 处 `NotGeoreferencedWarning` 与 1 处 `pyproj UserWarning`，仅余 `anyio`/`fastapi` 三方弃用提示）。

### Automated Verified（最后一次编辑后实跑通过）
- **7 项仓库门禁（全部 exit 0）**：
  - `python Scripts/CheckStructureTree.py --quiet` → 文档 920 · 磁盘 920 · 漏登记 0 · 幽灵 0
  - `python Scripts/CheckDocumentation.py --quiet` → 后端 147/147 · TODO 46/46 · 漏索引 0
  - `python Scripts/CheckConfigRegistry.py -q` → 全部通过
  - `python Scripts/CheckDomainDeps.py frontend/src` → `TOTAL: 0`
  - `python Scripts/CheckVueParadigm.py frontend/src` → 89 个范式化组件全部通过
  - `python Scripts/CheckUiConventions.py` → 通过（`z_index: 0, select: 0, inline_svg: 12, hardcoded_hex: 503`）
  - `python Scripts/CheckVersionConsistency.py` → `OK V3.7.45 · README 三处 + CHANGELOG 一致，版本表 3 行`
- **后端**：
  - `uv run python scripts/check_app_import.py` → `[OK] import app`、`[OK] 路由断言通过（共 141 条，无 /proxy/* 与 /tiles/* 瓦片中转）`
  - `uv run pytest -q` → **625 passed, 0 failed, 2 warnings, 24 subtests passed**（7.00s）
- **前端**：
  - `npm run check:basemap-catalog` → `OK 292 presets, 20 AMAP + 30 Google combos, 26 recommended`
  - `npm run check:layer-definitions` → `OK 307 definitions, orders 1..307, stacks resolve`
  - `npm run shaders:check` → `校验通过：5 个 shader 的 bundle 与 public 镜像均一致`
  - `npm run typecheck` → exit 0
  - `npx eslint src --max-warnings=0` → exit 0
  - `npx vitest run` → **143 passed (143) · 999 passed (999)**（8.64s）
  - `npm run build` → exit 0（16.35s）
- **HF Space 平台红线扫描**：仅命中已知误报 `maxRayDistance`（体积云采样参数）；`deploy/.env` 基线 `CLEAN`。

### Needs Real-Device / Manual Verification（待用户确认）
- 真实浏览器/网络下验证：Google One Tap 登录、邮箱注册/绑邮 409、海外 IP 定位回退、瓦片下载取消权限与 SSRF 拒绝、AI 对话流式/思考耗尽提示/断连体验。
- 真实 WebGL / 触屏环境验证：Cesium 底图切换熔断与鼠标移动坐标显示流畅度、3D 绘制「复制坐标」中英文提示、OL 几何编辑卸载、移动端 `LocationSearch` / `LayerControlPanel` 展开与收起交互。
- 额外待用户决策项（本次未越权改动）：`frontend/stats.html`（1.79 MB 旧分析产物）是否执行 `git rm --cached`；6 个无引用死文件（`useCesiumFrameRate.ts`、`useCesiumBeautify.ts`、`actionCodec.ts` + `orientedShoot.ts`、`tifUtils.ts` + `tiffWorker.ts`）与 `protobufjs` / `@loaders.gl/draco` 是否清理；`admin.py` 中已下线代理的 `UpdateProxyRateLimitRequest` 是否下线。
