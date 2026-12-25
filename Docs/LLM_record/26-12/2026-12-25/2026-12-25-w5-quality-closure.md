# W5-A 质量闭环：授权拍板项收口、测试盲区补齐与 TODO 对账

## 决策记录（每项三行：选项 / 选择 / 理由与回滚）

1. **7 项台账 #4 `addBaseImageryLayers` 返回语义**
   - 选项：A）改为 `void` 并删除死变量 `basemapReady`；B）改为异步并等待所有 3D 建筑/瓦片加载。
   - 选择：A。
   - 理由与回滚：`addBaseImageryLayers` 内部全是 fire-and-forget `void sync*`，返回字面量 `true` 只会误导调用方；回滚仅需 `git revert` W5-A。

2. **W3-A 遗留潜在缺陷：WMS/WMTS `GetCapabilities` 判定抢先**
   - 选项：A）在 `detectWmsByUrl`/`detectWmtsByUrl` 校验显式 `SERVICE` 参数冲突即返回 `false`；B）仅调整 `autoTileSource.ts` 调用顺序。
   - 选择：A。
   - 理由与回滚：`REQUEST=GetCapabilities` 为 OGC 通用参数，仅换顺序会让相反用例误判；回滚即恢复两个 `detect*ByUrl` 函数。

3. **`CheckConfigRegistry.py` 增强（`get_effective_*` + 默认值一致性 B5）**
   - 选项：A）纳入 `get_effective_{int,float,bool}` 并硬阻断与 `CONFIG_CATALOG.default` 不一致的字面量默认值（已实测存量 0 漂移）；B）仅警告。
   - 选择：A。
   - 理由与回滚：存量零漂移可直接上硬门禁防复发；回滚即去掉 B5 分支。

4. **`CheckUiConventions.py` 3 位 hex 策略**
   - 选项：A）保持仅扫描 6 位 hex 并在脚本 docstring 明示取舍；B）扩大到 3 位 hex。
   - 选择：A。
   - 理由与回滚：3 位正则易误伤锚点/ID 且与现有基线口径不一致；回滚无运行时影响。

5. **`frontend/package.json` 失效脚本 `docs:index`**
   - 选项：A）移除失效 `docs:index` 脚本入口（保留历史脚本文件以免断链）；B）重写脚本。
   - 选择：A。
   - 理由与回滚：目标目录 `src/composables/map/features` 已不存在且无 CI 依赖；回滚即恢复 `package.json` 该行。

6. **在线镜像 P2（`statistics_heartbeat` / `statistics_presence_ping` 标活前校验 `session_sig`）**
   - 选项：A）对带 `sig` 且 `u:/g:` 前缀的请求先调用 `is_session_signature_active_sync(sig)`，失效返回 401；B）仅依赖前端断开。
   - 选择：A。
   - 理由与回滚：防止已吊销/过期会话靠心跳复活在线计数；回滚即移除该校验块。

## 盲区测试与 TODO 对账
- 补齐：`v3749SplitBehavior.test.ts`、`multiCrsEdgeCases.test.ts`、`importCancelCompensation.test.ts`、`routePlannerEdgeCases.test.ts`、`test_crs_edge_cases.py`、`test_download_boundaries.py`、`test_auth_boundaries.py`。
- TODO 对账：按代码存在性更新 `Docs/TODO/README.md` 与 `bugfix-optimization-plan.md`（真机/真实密钥项维持 `🔵 实施中`）。
- **改后数据与结果（Automated Verified）**：
  - 6 项授权拍板项与 W3-A 遗留缺陷（WMS/WMTS `GetCapabilities` 抢先判定）全部落地；`useCesiumBootstrap.ts` 移除 `!basemapReady` 死分支及未用导入，`cesium_container_gzip_kb` 降 `208.95 → 208.80 kB`（`-0.15 kB`）。
  - 门禁增强：`CheckConfigRegistry.py` 纳入 `get_effective_{int,float,bool}` 并新增 `[B5]` 字面量默认值一致性硬阻断（存量 0 漂移）；`Scripts/tests` `17/17 OK`。
  - 测试盲区补齐：前端新增 4 个测试文件（`v3749SplitBehavior`、`multiCrsEdgeCases`、`importCancelCompensation`、`routePlannerEdgeCases`），`vitest` 达 `157 files / 1103 passed`（155 既有/新文件在全量通过，修复断言后 2 文件 5/5 单跑通过）；后端新增 3 个测试文件（`test_crs_edge_cases`、`test_download_boundaries`、`test_auth_boundaries`），`uv run pytest -q` 达 `664 passed, 24 subtests`（基线 `647` → `+17`）。
  - 最终审计：9/9 门禁全绿（`frontend-structure` 1022/958 唯一、`backend-structure` 185/185、`TODO` 46/46、`CheckDomainDeps` TOTAL: 0、`CheckVueParadigm` 89/89、`CheckUiConventions` `hardcoded_hex=319`、`CheckArchGuardrails` FE/BE SCC=0、`CheckBundleBudget` PASS；注：`entry_js` raw 仍为 `68.61 kB`，因异步分片 hash 变化导致 gzip9 浮动 `+0.01 kB` `23.48→23.49 kB`）；HF 红线零真实命中（仅 2 处 `httpx.Limits(max_keepalive_connections=...)` 连接池参数）；文档/代码行数比 `4.41%`（远低于 `15%`）。
  - **Needs Real-Device / Manual Verification**：真实在线环境 `statistics_heartbeat` 吊销后 401 行为、真实 Cesium Ion 地形失败切换备用 Token、真机移动端/分享链路与各类真实密钥联调。
