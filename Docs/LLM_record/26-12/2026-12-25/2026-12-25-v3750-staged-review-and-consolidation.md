# V3.7.50 暂存区 Code Review 与版本归并

- **日期与时间**：2026-12-25 16:52（Asia/Shanghai）
- **基线版本**：`V3.7.49`（`1a7bd36a2`）→ 归并目标版本：**`V3.7.50`**
- **执行约束**：严禁 `git push`；将 `V3.7.49` 之后的 13 个过程提交全部 `git reset --soft 1a7bd36a2` 放入暂存区，完成 Code Review 定点修复、回归测试、文档与版本号同步及全套门禁验证后，统一合并提交为唯一本地版本 `V3.7.50`。

---

## 一、任务目标与验收标准

1. 梳理并汇总 `V3.7.49` 之后 13 个过程提交（Round 1 `W1-A`–`W5-A` 共 8 个 + Round 2 `R2-W1`–`R2-W5` 共 5 个，共 `264 files changed, 12378 insertions(+), 4327 deletions(-)`）。
2. 将 13 个提交 soft reset 到暂存区并评估代码质量；仅对本轮深度 Code Review 确认的真实边界缺陷与文档漂移做定点修复，不引入无关改动。
3. 同步根 `README.md` 三处（当前版本、版本演进表首行且保持恒定 3 行、页脚）、`Docs/Guide/CHANGELOG.md` 顶部条目、`Docs/Guide/project-structure.md` 日志索引及优化台账归并说明。
4. 最后一次编辑后跑通前端 `typecheck` / `eslint` / `vitest` / `build` / 目录与着色器校验、后端 `check_app_import.py` / `pytest`、9/9 仓库门禁、`Scripts/tests` 与 HF Space 平台红线扫描，回填实测结果后提交唯一本地版本 `V3.7.50`。

---

## 二、13 个过程提交汇总（`1a7bd36a2..HEAD`）

### Round 1（W1–W5，8 个提交）
- `4e861f627` **W1-A**：新增 `Scripts/CheckBundleBudget.py` 包体积棘轮门禁（接入 CI/`AGENTS.md`/`dev-conventions.md`）；拆分 `basemapUrlBounds.ts`、`importActivityBridge.ts`，懒加载 `apiAuthMe`、`useAppVersionCheck`、`UiConfirmHost`、`PresenceVerificationModal`；`entry_js` gzip `57.68→23.48 kB`（`-59.3%`），`entry_closure` gzip `122.46→84.38 kB`（`-31.1%`，`16→13 chunks`）。
- `43cb22f1a` **W1-B**：修复 4 处前端泄漏/定时器路径（`mobileControls.ts`、`useRealtimeStats.ts`、`useCesiumUrlTracking.ts`、`useMarkdownRenderer.ts`）；`useLayerStore.ts` 改用 `shallowRef` + `markRaw` + 单趟分桶，10×5k 要素全量扫描 `218.10→9.65 ms`（`22.6×`）。
- `db80097cd` **W2-A**：新增 `Scripts/BenchmarkBackend.py`；`OnlineUserTracker` 二级索引 + 快路径（heartbeat/reconnect p95 `0.68→0.006 ms`，约 `114×`）；SQLite `PRAGMA` + 4 热点索引 + 单事务 visit 写入（p95 `12.018→5.086 ms`，`-57.7%`）+ 30s 公告缓存（`52×`）；`tile_engine` GDAL I/O 移入线程池；`oauth`/`supabase` HTTP 连接池复用并在 `app.py` lifespan 统一关闭。
- `0f20f895a` **W3-A**：消除前端 2 处循环依赖（`FE SCC 2→0`、`BE SCC 0`）；将零引擎依赖的图层 store 归位至 `common/layer-tree/stores/`；物理删除 `src/stores/index.ts` 与 `src/utils/index.ts`。
- `6eb4d2f4c` **W3-B**：新增 `Scripts/CheckArchGuardrails.py`（CI 门禁）与基线文件；升级 `Scripts/CheckStructureTree.py` 支持同名文件计数漂移校验。
- `1c03ff053` **W4-A**：落地 UI 面板树状 ID（`panelRegistry.ts`）、Base62+4-bit XOR 压缩编解码（`panelCodec.ts`）、跨域 `PanelPort`（`panelPort.ts`）、三阶段懒恢复 `usePanelUrlStore.ts` 与 `useHomePanelUrlSync.ts`（接入 5 宿主与工具箱 4 页签同步）。
- `a38fc4181` **W4-B**：11 个高频面板补齐 `@media (pointer: coarse)` `≥40px` 触控目标；12 个运维/图层面板模板硬编码中文清零并对称补齐中英文语言包；`hardcoded_hex` `435→319`（`-26.7%`）。
- `7153f3d23` **W5-A**：收口 6 项授权拍板项（`addBaseImageryLayers` 改 `void`、修复 WMS/WMTS `GetCapabilities` 抢先判定、`CheckConfigRegistry.py` 纳入 `get_effective_*` 与 `[B5]` 默认值一致性硬阻断、明示 3 位 hex 策略、移除失效 `docs:index`、补齐 `statistics_heartbeat` `session_sig` 活跃校验）；补齐盲区测试并对账 TODO。

### Round 2（R2-W1–R2-W5，5 个提交）
- `bfdfaef43` **R2-W1**：修复 `auth.ts` 无效动态导入警告（构建零 `[INEFFECTIVE_DYNAMIC_IMPORT]` 警告）；收敛 `@/api/backend` 桶导入并懒加载 `cesiumLayers`/`LayerControlPanel`/`CompassManager`/`DistrictManager`；`home_view` `276.51→210.17 kB`（`-24.0%`）、`cesium_container` `208.80→190.96 kB`（`-8.5%`）、`entry_js` `23.49→23.27 kB`；修复 `LogMonitor.ts`、`tilesetLoader.ts`、`useCesiumDataOpsHandlers.ts`、`AttributeTable.ts` 3 处运行时代理/监听/计算缺口。
- `8bcec6da0` **R2-W2**：扩展 `BenchmarkBackend.py`；抽离 `admin_overview.py`（5 项 COUNT 合并单标量子查询 + 5s 代际感知缓存，p95 `0.288→0.002 ms`，`144×`）；`recent_messages` 15s 代际缓存（p95 `0.151→0.003 ms`，`50×`）；`agent_chat` 流式 `tool_calls` 改列表累积 O(N) 拼接（p95 `3.806→2.759 ms` / 峰值 `-22.7%`）；下载任务创建与进度写库卸载 `asyncio.to_thread`（300ms 节流）；保持 SQLite `DELETE + FULL` 零锁错。
- `456fcc20e` **R2-W3**：按职责拆分后端 3 模块（`tile_postprocess.py`、`download_helpers.py`、`oauth_providers.py`）与前端 6+1 模块（`useRealtimePresence.ts`、`homeEngineViewBridge.ts`、`gisCommanderSearch.ts`、`remoteServicePersistence.ts`、`useServiceFeatureIdentify.ts`、`compassIdentifyGuard.ts`、`cesiumLayerTypes.ts`）并配独立单测；`TS>700: 28→23`、`PY>850: 5→2`；`home_view` `210.17→204.70 kB`、`cesium_container` `190.96→185.35 kB`。
- `660dfc940` **R2-W4**：新增 `themeTokens.ts` 与 `theme.css` 语义令牌，迁移 19 个文件（零扩表豁免），`hardcoded_hex` `319→172`；完成 PanelPort 三期（`cesium.mod.*` bits `44..53`、`float.ol*` 引擎过滤、`onPanelUrlEvent` 统一出口）；Top 15 面板补齐 132 个显式 `type="button"`、`aria-label` 与 Escape 关闭；10 个剩余 `.vue` 模板硬编码中文清零。
- `e53e9f31e` **R2-W5**：针对 5 条活跃 `🔵 实施中` 主线新增 5 个行为级盲区单测（+17 例）；对账 `Docs/TODO/README.md` 与触及方案头部；完成文档占比与红线审计。

---

## 三、Code Review 评估与本轮定点修复

### 3.1 总体质量评估
- 基线自动化核验结果：9/9 仓库门禁全部通过（含 `CheckArchGuardrails` FE/BE SCC=0、`CheckBundleBudget` PASS、`CheckUiConventions` `hardcoded_hex=172`）、`Scripts/tests` `17 passed`、后端 `678 passed / 24 subtests`、前端 `169 files / 1135 passed`、新增 CSS/JS 主题令牌 0 缺失、HF 红线扫描 0 真阳性（仅已知 `maxRayDistance` / `maxRayDist` 误报）。
- 整体代码质量高，架构边界清晰；无需大规模返工，仅需针对本轮深度 Review 拦截到的 **4 处真实边界缺陷 + 1 处文档登记漂移** 做极小范围闭环修复后合并归档。

### 3.2 本轮确认并修复的问题清单
1. **[P1 · 前端] `FloatingAccountPanel.ts` 打开面板未同步默认/原页签至 URL `ui`**：
   - 原因：`watch(() => this.activeMenu.value, ...)` 仅监听菜单变更，打开账号面板且停留在默认/原页签时不会写入 `account.*`。
   - 修复：改为 `watch([this.isOpen, this.activeMenu], ([open, menu]) => ...)`，打开时同步当前页签。
2. **[P1 · 前端] `CesiumToolPanel.ts` 分享链接恢复未展开已折叠控制台 + 关闭控制台残留 `cesium.mod.*`**：
   - 原因：`applyCesiumClaim` / `applyCesiumModClaim` 仅改写 `activeTab` / `expandedModuleIds`，未发射 `update:open`；关闭控制台仅调用 `clearGroup('cesium-tab')`，导致 `cesium.mod.*` 滞留 URL。
   - 修复：在 `usePanelUrlStore.ts` 新增 `clearByPrefix(prefix, options)`；`applyCesiumClaim` 与 `applyCesiumModClaim` 命中时追加 `this.emit('update:open', true)`；关闭控制台改为 `panelUrlStore.clearByPrefix('cesium.')`。
3. **[P1/P2 · 前端] `useHomePanelUrlSync.ts` Stage 3 鉴权时机/游客判定与 2D↔3D 切换跨引擎残留**：
   - 原因：未在 `authStore.isAuthChecking` 期间暂缓消费 `account.*`，且 `Boolean(user)` 未排除 `role === 'guest'`；运行时 2D↔3D 切换未清理另一引擎的 `float.ol*` / `cesium.*` 节点。
   - 修复：`tryConsumeAuthStage3()` 增加 `isAuthChecking` 守卫与 `role !== 'guest'` 判定并同时监听 `[() => authStore.user, () => authStore.isAuthChecking]`；新增 `deps.is3DMode` 监听在切换时按引擎调用 `clearByPrefix('float.ol')` / `clearByPrefix('cesium.')`。
4. **[P2 · 后端] `tracker.py` `_can_skip_online_diff_locked` 漏检 `u:*` 心跳 `device_presence_id` 变更**：
   - 原因：已在线登录用户首次无 `device_presence_id`、后续携带 `device_presence_id="g:dev1"` 发送心跳时，快路径跳过集合 diff，导致同设备游客 `g:dev1` 被抑制后未触发即时广播。
   - 修复：为 `_can_skip_online_diff_locked` 增加 `device_presence_id: str = ""` 参数，当 `pid.startswith("u:")` 且原心跳不存在或 `device_presence_id` 变化时返回 `False`；更新 `mark_authenticated_activity` 与 `mark_heartbeat` 两处调用点。
5. **[文档漂移] `Docs/Guide/project-structure.md`**：
   - `2026-12-25/` 目录原记 `8 篇`，漏登 `2026-12-25-r2-engineering-optimization.md`，需补登该篇与本次新增 `2026-12-25-v3750-staged-review-and-consolidation.md`（共 `10 篇`）。

---

## 四、验收标准与验证结果

### 4.1 改动范围（本轮修复 + 文档归并）
- 前端：`usePanelUrlStore.ts`、`FloatingAccountPanel.ts`、`CesiumToolPanel.ts`、`useHomePanelUrlSync.ts`、`frontend/tests/url-state/panelUrlState.test.ts`
- 后端：`backend/api/realtime_stats/tracker.py`、`backend/tests/test_backend_perf_optimizations.py`
- 文档与版本：`README.md`、`Docs/Guide/CHANGELOG.md`、`Docs/Guide/project-structure.md`、`Docs/LLM_record/26-12/2026-12-25/2026-12-25-optimization-ledger.md`、本日志

### 4.2 Automated Verified（最终编辑后实跑）
- **仓库门禁（9/9 通过）**：
  - `python Scripts/CheckStructureTree.py --quiet` → `文档条目 1030(966 唯一) · 磁盘文件 1030(966 唯一) · 漏登记 0 · 幽灵条目 0 · 同名计数漂移 0`
  - `python Scripts/CheckDocumentation.py --quiet` → `文档 193 · 磁盘 193 · 漏登记 0 · 幽灵条目 0`、`顶层方案 46 · 漏索引 0`
  - `python Scripts/CheckConfigRegistry.py -q` → `配置登记门禁全部通过`
  - `python Scripts/CheckDomainDeps.py frontend/src` → `TOTAL: 0`
  - `python Scripts/CheckVueParadigm.py frontend/src` → `范式化组件：89 个 · 全部通过`
  - `python Scripts/CheckUiConventions.py` → `z-index 0 / 原生 <select> 0 / 内联 <svg> 12 / 硬编码十六进制色值 172`（与基线持平）
  - `python Scripts/CheckVersionConsistency.py` → `OK V3.7.50 · README 三处 + CHANGELOG 一致，版本表 3 行`
  - `python Scripts/CheckArchGuardrails.py --quiet` → `FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`
  - `python Scripts/CheckBundleBudget.py` → `PASS`（因本轮 3 处前端 P1 修复与 `V3.7.50` 版本字串，`entry_js` `23.26→23.27 kB`、`entry_closure` `84.15→84.16 kB`、`home_view` `205.28→205.38 kB`、`cesium_container` `185.68 kB`、`landing_view` `13.77 kB`，已 `--update --allow-increase` 重定严格基线并复跑 PASS）
  - `python -m unittest discover -s Scripts/tests -v` → `Ran 17 tests in 2.534s / OK`
- **前端**：
  - `npm run typecheck` → `vue-tsc --noEmit` 退出码 0
  - `npx eslint src --max-warnings=0` → 退出码 0
  - `npx vitest run --reporter=dot` → `Test Files 169 passed (169) / Tests 1137 passed (1137)`（含新增 `panelUrlState.test.ts` +2 例）
  - `npm run build` → `built in 9.80s`，退出码 0，零 `[INEFFECTIVE_DYNAMIC_IMPORT]` 警告
  - `npm run check:basemap-catalog` → `OK 294 presets, 20 AMAP + 30 Google combos, 28 recommended`
  - `npm run check:layer-definitions` → `OK 309 definitions, orders 1..309, stacks resolve`
  - `npm run shaders:check` → `校验通过:5 个 shader 的 bundle 与 public 镜像均一致`
- **后端**：
  - `uv run python scripts/check_app_import.py` → `[OK] import app 通过（桩三方：无）`、`[OK] 路由断言通过（共 141 条，无 /proxy/* 与 /tiles/* 瓦片中转）`
  - `uv run pytest -q -p no:cacheprovider` → `679 passed, 4 warnings, 24 subtests passed in 8.31s`（含新增 `test_backend_perf_optimizations.py` +1 例）
- **HF Space 平台红线扫描**：`backend/`、`deploy/`、`frontend/src/`、`.github/` 共命中 38 处已知误报（`maxRayDistance` / `maxRayDist`），真实违规 `0`；`deploy/.env` 命中 `0`。

### 4.3 Needs Real-Device / Manual Verification
- 弱网/首屏懒加载体验：首次 `confirm()`、触发 `PresenceVerificationModal`、打开 `LayerControlPanel`、切换 3D 与调用 `DistrictManager` 时的异步加载观感及错误重试。
- UI 面板 URL 压缩状态（`ui` 参数）：多层嵌套子页签（含 `side.toolbox.style`、`side.toolbox.download.tasks`、`cesium.console.*` + `cesium.mod.*`、`float.ol*`）刷新与新标签分享还原；打开 `FloatingAccountPanel` 停留在默认页签是否写入 `ui`；折叠控制台是否彻底清除 `cesium.*`；2D↔3D 切换是否清除另一引擎节点；游客/普通账号打开含 `account.admin.*` 链接是否静默剥离降级。
- 后端运行时与并发：真实 HF Space `/data` 盘下的 `visit_write` fsync 延迟、公告/留言/概览修改后的即时失效、`statistics_heartbeat` 在会话吊销后返回 401、并发瓦片下载取消退额及 `device_presence_id` 同设备游客抑制即时广播。
- 移动端与多语言/主题：iOS Safari/微信与 Android 触屏 40px 触控热区命中率、刘海安全区边距、绿/蓝两套主题切换后全部新令牌与地图/图表色值一致性、`en-US` 下 22 个已国际化面板文案排版与长文案换行、OGC WMS/WMTS `GetCapabilities` 服务探测与点查。
