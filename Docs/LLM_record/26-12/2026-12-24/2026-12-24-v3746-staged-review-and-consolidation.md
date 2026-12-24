# V3.7.46 暂存区 Code Review、缺陷修复与版本归并

- **日期与时间**：2026-12-24 15:18（Asia/Shanghai）
- **基线版本**：`V3.7.45`（HEAD `399462d2b`）→ 归并目标版本：**`V3.7.46`**
- **执行约束**：严格不执行任何 Git 写操作（不 commit / push / stash / reset / add / unstage），保留暂存区原样供用户审阅本次新增工作区修改。

---

## 一、任务目标与验收标准

1. 对暂存区全部 138 个变更文件（涉及 5 份过程日志、邮箱头像增强、OL 大半径圆白屏修复、河南大学 ArcGIS Token L2 池化、深度体检安全/并发/性能/UI 令牌修复、6 个无引用死文件清理，以及 `axios` 升级、`.github/traffic.json` 更新、`local_tiles_preset` / `TopBar` 快捷定位微调）完成全量只读 Code Review 与 HF Space 平台红线审查。
2. 修复审查确认的真实缺陷与文档/注释不一致问题。
3. 将暂存区所有改动统一归并为正式版本 **`V3.7.46`**，同步根 `README.md` 三处、`Docs/Guide/CHANGELOG.md` 顶部条目及 `Docs/Guide/project-structure.md` 的 `LLM_record` 索引。
4. 跑通仓库 7 项门禁、前后端类型检查/ESLint/测试/构建与红线自查，并在本日志回填实测结果；输出规范格式 Commit Message。

---

## 二、审查范围与发现（修复方案）

### 2.1 确认并拟修复的缺陷 / 不一致

1. **`frontend/src/domains/common/data-import/components/GeorefStudio.ts`（竞态 bug）**：
   - `refreshEstimate` 的 `finally` 无条件执行 `this.estimating.value = false;`，当旧请求（`seq !== this.estimateSeq`）晚于新请求启动后先结束时，会提前清除新请求的 loading 状态。
   - **方案**：改为 `if (seq === this.estimateSeq) this.estimating.value = false;`。
2. **`frontend/src/domains/ol/data-import/raster/nonGeorefTiffLayer.ts`（ObjectURL 泄漏）**：
   - `disposeResources` 恒只释放初始 `pngUrl`，且 `applyRasterNodata` 每次重绘预览图都会创建新 `ObjectURL` 并调用 `layer.setSource(createImageSource(nextUrl))`，但从未释放上一张 Blob URL。
   - **方案**：引入 `let activePngUrl = pngUrl;`，替换源时释放 `prevUrl`，卸载 `disposeResources` 时释放 `activePngUrl`。
3. **`backend/api/auth/routes.py`（响应契约不一致）**：
   - `sync_email_avatar` 的 `not_found` 分支构造 `_public_user_payload` 时未传入 `fallback_avatar_url`，与 `_build_login_response`、`get_current_user`、`change_display_name` 及 `sync_email_avatar` 的 `success` 分支口径不一致；若外部直接调用接口且用户已具备 QQ/Gravatar 主头像及 GitHub 绑定，返回对象会丢失二级兜底地址。
   - **方案**：在 `not_found` 分支按同口径计算并传入 `fallback_avatar_url`。
4. **`frontend/src/domains/common/basemap/definitions/basemapPresets.ts` & `category-recommended.ts`（注释/格式漂移）**：
   - `basemapPresets.ts` 将 `local_tiles_preset` 的 `stack` 调整为 `['imagery_tianditu','local_tiles']`（逗号后缺空格），而 `category-recommended.ts` 注释仍为 `自定义瓦片 [local_tiles]`。
   - **方案**：补齐逗号空格并同步推荐表注释为 `自定义瓦片 [imagery_tianditu, local_tiles]`。
5. **`Docs/Guide/project-structure.md`（结构文档漏登）**：
   - 暂存区新增的 `2026-12-23-email-avatar-auto-resolve.md`、`2026-12-23-fix-ol-circle-white-screen.md` 以及 `2026-12-24/` 下全部过程日志尚未登记进 `project-structure.md` 的 `LLM_record` 索引树。
   - **方案**：补齐上述日志条目与本次归并日志。

### 2.2 核查后确认非阻塞 / 预期行为的观察项（不越权改动）

- `backend/api/realtime_stats.py`（`statistics_stream` 校验 `is_session_signature_active_sync`）：核查 `backend/api/auth/dependencies.py` 后确认游客签名 token 同样落库 `sessions` 表（`_get_session_sync` 为唯一真值），不会误杀游客 SSE。
- `backend/domains/tiles/download/download.py`（`cancel_download_task`）：`task.username` 可为 `NULL`（匿名/历史任务），现有 `and task_owner` 允许登录用户取消无主历史任务，后续如收紧策略可仅限管理员取消无主任务。
- `backend/api/auth/session.py`（`is_session_signature_active_sync`）：在 Python 层遍历活跃 `sessions` 行计算 `sha256[:16]`，当前小规模 SQLite 可接受；若并发会话量增长至千级以上可考虑加 `session_sig` 索引列。
- `backend/api/agent_chat/routes.py`（`CancelledError` 分支内 `await asyncio.shield(asyncio.to_thread(...))`）：单次断连可正常完成最低配额扣减；若事件循环再次 cancel 该协程，等待会被打断但工作线程仍会完成写库。
- `frontend/src/domains/common/data-import/stores/useDownloadStore.ts`（`pollInFlight`）：`stopPolling()` 未重置 `pollInFlight`，若任务 A 轮询未返时立即切到任务 B，任务 B 的首次立即 `pollOnce()` 会跳过并等待下一周期（旧响应会被 `targetTaskId` 安全丢弃）。
- 既有待决策资产/依赖（延续 `2026-12-24-deep-audit-bugfix-and-perf.md`）：`frontend/stats.html`、`protobufjs`、`@loaders.gl/draco`、`UpdateProxyRateLimitRequest` 本次仍不越权清理。
- **HF Space 平台红线审查**：全仓（`backend/`、`deploy/`、`frontend/src/`、`.github/`）大小写不敏感正则扫描仅命中已知误报 `maxRayDistance`（体积云采样距离）；`deploy/.env` 生产基线未受破坏（仅本地忽略/开发文件 `deploy/.env.local` 存在 `DOWNLOAD_ALLOW_PRIVATE_HOSTS=true`）。

---

## 三、改动文件清单

- **代码修复（5 个）**：
  - `frontend/src/domains/common/data-import/components/GeorefStudio.ts`（`refreshEstimate` `finally` 增加 `seq === this.estimateSeq` 守卫）
  - `frontend/src/domains/ol/data-import/raster/nonGeorefTiffLayer.ts`（引入 `activePngUrl`，替换源与卸载时释放旧 ObjectURL）
  - `backend/api/auth/routes.py`（`sync_email_avatar` `not_found` 分支补齐 `fallback_avatar_url`）
  - `frontend/src/domains/common/basemap/definitions/basemapPresets.ts`（`local_tiles_preset.stack` 补逗号空格）
  - `frontend/src/domains/common/basemap/definitions/category-recommended.ts`（同步注释 `[imagery_tianditu, local_tiles]`）
- **版本与文档（4 个）**：
  - `README.md`（三处同步 `V3.7.46`，版本演进表维持恒定 3 行：`V3.7.46` / `V3.7.45` / `V3.7.44`）
  - `Docs/Guide/CHANGELOG.md`（顶部新增 `V3.7.46` 条目）
  - `Docs/Guide/project-structure.md`（补登 `2026-12-23` 2 篇与 `2026-12-24` 4 篇日志索引）
  - `Docs/LLM_record/26-12/2026-12-24/2026-12-24-v3746-staged-review-and-consolidation.md`（本日志，未暂存）

---

## 四、实测验证结果

### Automated Verified（最后一次编辑后实跑通过）
- **7 项仓库门禁（全部 exit 0）**：
  - `python Scripts/CheckStructureTree.py --quiet` → 文档 914 · 磁盘 914 · 漏登记 0 · 幽灵 0
  - `python Scripts/CheckDocumentation.py --quiet` → 后端 147/147 · TODO 46 · 漏索引 0
  - `python Scripts/CheckConfigRegistry.py -q` → 通过
  - `python Scripts/CheckDomainDeps.py frontend/src` → `TOTAL: 0`
  - `python Scripts/CheckVueParadigm.py frontend/src` → 89 个范式化组件全部通过
  - `python Scripts/CheckUiConventions.py` → `z-index: 0, select: 0, inline_svg: 12, hardcoded_hex: 503`（全部持平基线）
  - `python Scripts/CheckVersionConsistency.py` → `OK V3.7.46 · README 三处 + CHANGELOG 一致，版本表 3 行`
- **后端**：
  - `uv run python scripts/check_app_import.py` → `[OK] import app 通过`，`路由断言通过（共 141 条，无 /proxy/* 与 /tiles/* 瓦片中转）`
  - `uv run pytest -q` → **625 passed, 2 warnings, 24 subtests passed in 6.17s**
- **前端**：
  - `npm run check:basemap-catalog` → `OK 292 presets, 20 AMAP + 30 Google combos, 26 recommended`
  - `npm run check:layer-definitions` → `OK 307 definitions, orders 1..307, stacks resolve`
  - `npm run shaders:check` → `校验通过：5 个 shader 的 bundle 与 public 镜像均一致`
  - `npm run typecheck` → exit 0
  - `npx eslint src --max-warnings=0` → exit 0
  - `npx vitest run` → **143 passed (143) · 999 passed (999)**（8.90s）
  - `npm run build` → exit 0（8.60s，`index-DleWkF-H.js` 184.92 kB / gzip 58.20 kB）
- **HF Space 平台红线扫描**：大小写不敏感扫描仅命中已知误报 `maxRayDistance`（体积云采样参数）；`deploy/.env` 生产基线未受破坏（仅本地 `deploy/.env.local` 含 `DOWNLOAD_ALLOW_PRIVATE_HOSTS=true`）。
- **Git 状态确认**：未执行任何 Git 写操作，暂存区原样保留；本次工作区新增改动共 8 个已跟踪文件修改 + 1 个新建日志文档。

### Needs Real-Device / Manual Verification（待用户确认）
- 真实浏览器/网络验证：纯数字 QQ 邮箱头像与 Gravatar 探测及三级回退、GitHub 登录升级、`POST /api/auth/sync-email-avatar`；2D OL 绘制大半径圆（>128m）与选中编辑高亮；管理员配置 `henu_arcgis_token` 后 `China_Blender` 底图 2D/3D 出图与备用池切换；Google One Tap / 邮箱绑邮 409 / 瓦片下载取消权限与 SSRF 拒绝 / AI 对话流式与思考耗尽提示 / `GeorefStudio` 快速连续框选估算状态。
- 实机触屏与 WebGL 验证：Cesium 底图熔断与鼠标移动合帧流畅度、3D 复制坐标提示、移动端展开收起与 `nonGeorefTiffLayer` 连续改 NoData 后图像正常显示。
