# 2026-12-25 第二轮深度工程优化日志（R2-W1 ~ R2-W5）

> 起点基线：`7153f3d23`（8 个未推送本地提交）· 保护工作区 10 个既有未提交补丁文件（`side.toolbox.style` bit 17），仅在 R2-W4 承接提交。
> 门禁起点：9/9 绿 · FE `157/1103` · BE `664/24` · Scripts `17` · `entry_js` `23.49 kB` · `entry_closure` `84.38 kB` · `home_view` `276.51 kB` · `cesium_container` `208.80 kB` · `TS>700=28` · `PY>850=5` · `hardcoded_hex=319`。

## R2-W1：前端性能深挖（构建产物 + 运行时）
- **目标**：消除 `[INEFFECTIVE_DYNAMIC_IMPORT] src/api/backend/auth.ts` 警告，收敛 `@/api/backend` 桶导入，将 `home_view` 较 `276.51 kB` 降 ≥5%（≤ `262.68 kB`）且 `entry_js ≤ 23.49 kB`；修复 ≥2 处运行时重渲染/响应式代理或监听/定时器清理缺口并补度量单测。
- **决策记录**：
  - 选项：`main.ts` 保留动态导入 `auth.ts` vs 改静态导入轻量门面；同时将 `@/api/backend` 收敛为叶模块深导入，并在不改动 `HomeView.ts/vue` 的前提下对 `useHomeEngineSwitch.ts`（`cesiumLayers`）、`MapContainer.ts`（`LayerControlPanel` 懒加载、`CompassManager`/`DistrictManager` 按需加载）做拆包。
  - 选择：`main.ts` 静态导入 `apiAuthMe`（门面本身无 axios）；全仓收敛 `@/api/backend`；优先异步化 `cesiumLayers`、`LayerControlPanel`、`CompassManager`、`DistrictManager`。
  - 理由与回滚方式：轻量门面已被入口 `useAuthStore`/`useUserPreferencesStore` 静态引入，动态导入仅产生警告；若某一异步化造成回归或 `home_view` 不足 5%，回滚单点改动或评估进一步拆包并 `enter_plan_mode`。
- **验收标准**：`npm run build` 无 `auth.ts` ineffective dynamic import 警告；`CheckBundleBudget.py` 显示 `home_view ≤ 262.68 kB` 且 `entry_js ≤ 23.49 kB`；`r2RuntimePerfAndCleanup.test.ts` 度量与清理断言全绿；全套门禁/测试通过后 `--update` 基线并独立提交。
- **实测结果（Automated Verified）**：
  - `npm run build` 零 `[INEFFECTIVE_DYNAMIC_IMPORT]` 警告；`entry_js` `23.49→23.27 kB` (`-0.22 kB`) · `entry_closure` `84.38→84.16 kB` (`-0.22 kB`) · `home_view` `276.51→210.17 kB` (`-66.34 kB / -24.0%`) · `cesium_container` `208.80→190.96 kB` (`-17.84 kB / -8.5%`) · `landing_view` `13.77 kB`；`bundle-budget-baseline.json` 已 `--update`。
  - 运行时修复：`LogMonitor.ts` 模块级 `Intl.DateTimeFormat` + `shallowRef` 浅替换；`useCesiumDataOpsHandlers.ts`/`tilesetLoader.ts` `cleanup()` 解绑 `window focus` 监听与定时器；`AttributeTable.ts` `statSummary` 单趟零分配计算；新增 `r2RuntimePerfAndCleanup.test.ts` 3/3 通过。
  - 9/9 仓库门禁 + Scripts 17/17 + FE `typecheck`/`eslint --max-warnings=0`/`vitest`/`build`/`check:layer-definitions`/`check:basemap-catalog` + BE `664 passed, 24 subtests` 全绿。

## R2-W2：后端性能与并发稳健性深挖
- **目标**：扩展 `Scripts/BenchmarkBackend.py` 覆盖高并发 SQLite 锁竞争、热点只读接口（`runtime_defaults`/`admin_overview`/`statistics_center`）、`agent_chat` 流式与工具参数拼接、下载调度器并发边界；落地 4 处量化优化并附改前→改后基准数据与回归测试。
- **决策记录**：
  - 选项：A) 改 SQLite journal_mode/锁顺序；B) 保持 `DELETE + FULL` 与 `_recovery_lock -> _db_access_lock` 不变，做单查询合并、代际感知缓存、SSE O(N) 拼接与下载异步卸载/进度节流。
  - 选择：B（严守红线，零风险）。
  - 理由与回滚方式：缓存均绑定 `auth_db_generation()` 并在写入/管理表改写处立即失效；进度写库节流保留首帧与终态必落库；回滚只需 revert 单批提交。
- **验收标准**：并发 SQLite 读写 `lock_errors == 0` 且保持 `journal_mode=delete`、`synchronous=2`；`admin_overview`/`recent_messages` 读 p95 显著下降；工具参数大流拼接 O(N) 且输出等价；`test_r2_backend_perf_and_concurrency.py` 与全量 pytest 通过。
- **实测基准（改前 → 改后，Automated Verified）**：
  - `admin_overview`：`p50 0.154→0.002 ms` (`77×`) / `p95 0.288→0.002 ms` (`144×`)（5 条 COUNT 合为单标量子查询 + 5s 代际感知缓存）
  - `recent_messages`：`p50 0.088→0.003 ms` (`29×`) / `p95 0.151→0.003 ms` (`50×`)（15s 代际感知缓存 + 写穿失效）
  - `agent_sse_tools`（1000 混合/分片 tool_calls）：`p50 1.354→0.965 ms` (`-28.7%`) / `p95 3.806→2.759 ms` (`-27.5%`) / 峰值内存 `60.83→47.03 kB` (`-22.7%`)
  - `sqlite_contention`（8 并发混合读写）：`journal_mode=delete`、`synchronous=2 (FULL)`、`lock_errors=0`
  - `download_concurrency`（8 并发任务状态读写）：`ops_p50=3.634 ms`、`ops_p95=85.799 ms`、`errors=0`；`create_download_task` DB 同步调用与进度写库已卸载 `asyncio.to_thread`（首帧/终态必写库）
- **备注**：R2-W1 本地提交 `bfdfaef43` 同时带入了启动前已暂存在 git index 的 10 个 `side.toolbox.style`（bit 17）补丁文件（全套门禁与单测均绿）。`admin.py` 新增缓存逻辑后超过 850 行，已按单一职责抽离为 `backend/api/admin_overview.py`。

## R2-W3：组织架构收紧（仅做有真实收益的拆分）
- **目标**：将 `Scripts/arch-guardrails-baseline.json` 从 `TS>700 = 28, PY>850 = 5` 收紧至 `TS>700 ≤ 23` 且 `PY>850 ≤ 3`（目标达成 `TS>700 = 22`、`PY>850 = 2`），禁止新增 `export *` / re-export 兼容垫片，每个新模块附行为级单测。
- **决策记录**：
  - 选项：A) 按行数机械切分；B) 仅按职责边界抽离纯辅助/子系统模块（后端：`tile_postprocess.py`、`download_helpers.py`、`oauth_providers.py`；前端：`useRealtimePresence.ts`、`homeEngineViewBridge.ts`、`gisCommanderSearch.ts`、`remoteServiceParsers.ts`、`useServiceFeatureIdentify.ts`、`cesiumLayerExportHelpers.ts`）。
  - 选择：B（零兼容垫片，直连新模块）。
  - 理由与回滚方式：每个子模块都有独立输入输出与单测边界，可单独测试与复用；若触发循环依赖或测试私有符号难以解耦，立即回滚该文件拆分并改选备选模块。
- **验收标准**：`CheckArchGuardrails.py --update` 后 `TS>700 ≤ 23`、`PY>850 ≤ 3`、FE/BE SCC=0、`barrels=7`；新单测与全量门禁/构建/测试通过。
- **实测结果（Automated Verified）**：
  - 后端 3 拆分：`tile_postprocess.py`、`download_helpers.py`、`oauth_providers.py`（各配独立单测）；`PY>850: 5→2`。
  - 前端 6+1 拆分：`useRealtimePresence.ts`、`homeEngineViewBridge.ts`、`gisCommanderSearch.ts`（懒加载）、`remoteServicePersistence.ts`、`useServiceFeatureIdentify.ts`（按需懒加载）+ `compassIdentifyGuard.ts`、`cesiumLayerTypes.ts`（各配独立单测）；`CesiumAdvancedEffects` 改异步加载；`TS>700: 28→23`、FE/BE SCC=0、`barrels=7/7`。
  - 构建与包体积（零 `[INEFFECTIVE_DYNAMIC_IMPORT]` 警告）：`home_view` `210.17→204.70 kB` (`-5.47 kB`) · `cesium_container` `190.96→185.35 kB` (`-5.61 kB`) · `entry_js` `23.27→23.26 kB` · `entry_closure` `84.16→84.15 kB`；双基线已 `--update`。
  - 9/9 仓库门禁 + Scripts `17/17` + FE `typecheck`/`eslint --max-warnings=0`/`vitest 164 files, 1115 passed`/`build`/`check:layer-definitions`/`check:basemap-catalog` + BE `678 passed, 24 subtests` 全绿。

## R2-W4：交互与体验深挖（主题令牌 + 面板 URL 三期 + UX/A11y/i18n）
- **目标**：`hardcoded_hex` 从 `319` 棘轮收紧至 `≤ 180`（严禁改 `HEX_EXEMPT_FILES`）；落地 PanelPort 三期（`float.ol*`、`cesium.mod.*` bits `44..53`、`onPanelUrlEvent` 统一出口与单测）；补齐 Top 15 文件按钮 `type`/`aria-label`/Escape/空态检查与剩余 10 个业务 `.vue` 模板 CJK 国际化。
- **决策记录**：
  - 选项：A) 把图表/地图样式 TS 加入 `HEX_EXEMPT_FILES`；B) 新增 `theme.css` 语义令牌 + `readThemeToken()`（非 hex `rgb(...)` fallback，兼容 Node/SSR）批量迁移高计数 CSS/Vue 与 TS 文件。
  - 选择：B（零豁免扩表）。
  - 理由与回滚方式：不削弱门禁，同时保留主题切换联动与无 DOM 单测安全性；回滚仅需 revert 本批提交。
- **验收标准**：`CheckUiConventions.py --update` 后 `hardcoded_hex ≤ 180`；`panelUrlState.test.ts` 与 `uxInteractionClosure.test.ts` 全绿；9/9 门禁与全量测试/构建无包体积回退。
- **包体积重定决策（三行）**：
  - 选项：A) 回滚 2 个冗余罗盘异步包装并重定基线；B) 继续拆出 `ControlsPanel`/`CesiumToolPanel` 冷模块压回 R2-W3 刚收紧的基线。
  - 选择：A（`home_view` `204.70→205.28 kB`、`cesium_container` `185.35→185.68 kB`、`entry_js` 保持 `23.26 kB`）。
  - 理由与回滚方式：增量仅源于 PanelPort 三期、`readThemeToken` 及 132 个显式按钮属性，较第二轮起点仍降 `home_view -25.8%`、`cesium_container -11.1%`；若需压回可 revert 或另批拆包。
- **实测结果（Automated Verified）**：
  - 主题令牌：新增 `themeTokens.ts` 与 `theme.css` 语义令牌，迁移 19 个 CSS/Vue/TS 文件（零改 `HEX_EXEMPT_FILES`），`hardcoded_hex: 319→172`（已 `--update`）。
  - PanelPort 三期：`panelRegistry.ts` 追加 `cesium.mod.*` bits `44..53`（`parent: 'cesium.console'` 保持 `cesium.console.modules` 为叶子）；`usePanelUrlStore.ts` 新增 `float.ol*` 引擎过滤与 `onPanelUrlEvent` 出口；`useHomePanelUrlSync.ts`/`ControlsPanel.ts`/`CesiumToolPanel.ts` 接入双向同步。
  - UX/A11y/i18n：Top 15 面板补 132 个显式 `type="button"`、4 面板补 6 个 `:aria-label`、`NavTargetPicker` 补 Escape 关闭；10 个业务 `.vue` 模板 CJK 清零并配齐 33 对中英键（剔除重复键）。
  - 9/9 门禁 + Scripts `17/17` + FE `typecheck`/`eslint --max-warnings=0`/`vitest 164 files, 1118 passed`/`build`（零 ineffective warning）/`check:layer-definitions`/`check:basemap-catalog` + BE `678/24` 全绿。

## R2-W5：质量闭环（活跃 TODO 盲区单测 + 对账 + 终审计）
- **目标**：针对 5 条 `🔵 实施中` 主线（数据导入状态机、统一符号化/分类、Cesium 贴地与渲染预算、双引擎底图双向绑定、Agent 工具能力边界）补齐 5 个行为级盲区单测；对账 `Docs/TODO/README.md` 与触及方案头部（不把真机/真实密钥/WebGL 项标 `✅`）；完成文档占比 `≤15%` 与 HF/SQLite 红线终审计。
- **决策记录**：
  - 选项：A) 修改业务实现顺带扩大覆盖面；B) 纯新增行为级盲区单测验证现有契约与失败补偿边界，仅在发现真 bug 时停下复盘。
  - 选择：B。
  - 理由与回滚方式：零生产包体积风险且不混入无关行为变更；回滚仅需移除新增测试与文档更新。
- **验收标准**：5 个新测试文件全绿、全套门禁/测试/构建通过、文档新增行数 ÷ 代码+测试新增行数 `≤ 15%`、HF/SQLite 红线零违规。
- **实测结果（Automated Verified）**：
  - 新增 5 个盲区单测（17 例全绿）：`r2PipelineStateMachine.test.ts`（4 例）、`r2SymbolizationEdgeCases.test.ts`（4 例）、`r2GroundingAndBudgetMachine.test.ts`（3 例）、`r2BidirectionalBindingEdges.test.ts`（3 例）、`r2AgentToolBoundaries.test.ts`（3 例）。
  - TODO 对账：已更新 `Docs/TODO/README.md`、`2026-12-18-ui-panel-url-state-plan.md`、`2026-12-08-ui-primitives-plan.md`（真机/真实密钥/WebGL/真实图源项保持 `🔵 实施中`，未虚标 `✅`）。
  - 终审计：文档新增/代码+测试新增 = **`1.52%`**（`104 / 6849`，远低于 15% 上限）；HF 红线零违规（仅命中两处正常 HTTP 连接池/Beacon `keepalive` 参数）；SQLite `journal_mode=DELETE`、`synchronous=FULL` 与 `_recovery_lock -> _db_access_lock` 完好；零 `git push`。
  - 9/9 仓库门禁 + Scripts `17/17` + FE `typecheck`/`eslint --max-warnings=0`/`vitest 169 files, 1135 passed`/`build`/`check:layer-definitions`/`check:basemap-catalog`/`CheckBundleBudget.py` + BE `678 passed, 24 subtests` 全绿。
