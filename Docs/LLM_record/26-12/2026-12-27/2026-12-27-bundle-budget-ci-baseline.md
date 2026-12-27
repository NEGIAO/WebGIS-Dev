# 包体积门禁本地/CI 基线不一致根治（工具链锁步 + 闭包指标 + CI 唯一基线）

## 日期与时间

- 2026-12-27 19:25（Asia/Shanghai）

## 任务目标与验收标准

- **现象**：PR #115（仅改 `.github/traffic.json`）的 PR Check 在 `Scripts/CheckBundleBudget.py` 失败：`entry_js` 82.50 > 23.89、`home_view` 363.91 > 208.73、`cesium_container` 188.96 > 188.57，而 `entry_closure` 83.13 < 86.65 反而收紧。
- **目标**：根治本地/CI 分包与基线不一致，而不是继续手调基线数字。
- **验收标准**：
  1. 本地干净构建（按 CI 同命令 `npm ci` + `npm run build`）与 CI 实测各指标偏差 < 1%（目标 ≤ 0.01 kB）。
  2. 构建环境（Node / 依赖安装 / 构建入口）本地与 CI 一致；陈旧 `node_modules` 不再能静默产出不同分包。
  3. 门禁硬指标以分包归属无关的**闭包体积**为准；`entry_js` 单分片降级为告警指标。
  4. 基线只允许由 CI 实测更新，本地 `--update` 直接拒绝。
  5. 门禁仍能拦截真实体积增长（fixture 单测 + 真实构建注入增长验证）。
  6. 仓库门禁全绿、版本/README×3/CHANGELOG/结构文档同步。

## 现状与根因分析（实证）

### 1. 本地 `node_modules` 陈旧，实际安装版本与 lockfile 不一致（根因）

- `frontend/package-lock.json` 自 V3.7.39（12-17）起锁定 `vite 8.4.4` / `rolldown 1.5.1`。
- 本地磁盘 `frontend/node_modules` 实际为 `vite 8.3.5` / `rolldown 1.2.15`（12-14 V3.7.35 安装后未重装）；共 28 个包落后于 lockfile（`vite`、`rolldown`、`@rolldown/binding-win32-x64-msvc`、`terser 5.51.2 vs 5.51.4`、`axios`、`dompurify`、`eslint`、`postcss` 等）。`node_modules/.package-lock.json` 已被更新为 lockfile 版本，掩盖了磁盘包版本落后的事实。
- CI `pre-check.yml` 使用 `npm ci || npm install`，按 lockfile 安装到 `vite 8.4.4` / `rolldown 1.5.1`。本地一直用旧 rolldown 构建并 `--update` 基线，导致基线记录的是旧分包结果。

### 2. rolldown 1.5 自动分包策略变化造成分片归属差异（非真实体积回归）

- 旧 `rolldown 1.2.15`：把共享模块拆成细粒度公共分片（304 个 JS），`entry_js=23.89`、`home_view=208.73`、`entry_closure=86.65`（13 chunks）。
- 新 `rolldown 1.5.1` 默认自动分包（`codeSplitting: true`）：把静态闭包合并进消费方分片，减少请求数并提升跨模块压缩率。CI 实测：`entry_js=82.50`（入口吸收静态导入）、`home_view=363.91`（HomeView 吸收共享模块）、`entry_closure=83.13`（2 chunks，**优于旧值**）。
- 在仓外 worktree `../WebGIS-Dev-wt-bundle-budget` 基于 `origin/main`（含 PR #115）执行 `npm ci` + `npm run build`，本地复现 CI 全部指标：`82.49 / 363.90 / 83.13 / 188.96 / 19.49`，与 CI #143 的 `82.50 / 363.91 / 83.13 / 188.96 / 19.49` 最大偏差 0.01 kB（0.003%，来源仅跨平台 chunk hash 字符串差异）。
- 真实路由成本对比（闭包 gzip）：`entry` 83.13（CI 新）vs 86.65（旧）；`HomeView` 576.00 vs 603.68；`LandingView` 109.68 vs 117.21；`CesiumContainer` 832.48 vs 862.63（旧值含主工作区并行会话 WIP 音乐改动，量级一致）。结论：**没有真实体积回归**，是分片归属 + 基线来源错误。
- 12-25 PR Check 能过，是因为 run #141 的合并基早于 V3.7.50（门禁尚未进入 workflow）；12-26 #142 起门禁生效并持续失败。

### 3. 门禁设计缺陷

- 硬指标包含 `entry_js_gzip_kb` 与单分片 `*_view_gzip_kb`，对分包归属高度敏感：只要工具链默认分包策略变化就产生假阳性，卡住 bot PR。
- `--update` 无环境校验，本地旧依赖可直接污染基线；脚本也不校验已安装工具链是否与 lockfile 一致。

## 方案对比与选定方案

### 方案 A：显式 `codeSplitting.groups`（vue-vendor / ol-vendor 等）强制分包（已实测，否决）

- 在 worktree 用 `build.rolldownOptions.output.codeSplitting.groups` 实测：
  - 仅 `vue-vendor`（vue/@vue/vue-router/pinia）：`entry_js=14.94`、`entry_closure=84.85`（+1.72 vs 默认自动分包）、`home_view=208.75`、`HomeView 闭包=600.81`（+24.8，+4.3%）、265~296 chunks。原因是 rolldown 1.5 一旦显式配置 groups 就退回细粒度公共分片，增加 chunk 数量与每分片 gzip 头开销，实际传输反而变差。
  - 再加 `ol-vendor`：`ol-vendor` 单分片 233.17 kB 被 HomeView 整块静态加载，`HomeView 闭包` 膨胀到 827.82 kB（+43.7%），`CesiumContainer 闭包` 1085.81 kB（+30.4%）——把懒加载模块提前吞入，明显劣化。
  - `inlineChunks` 1KB/8KB 试验同样导致重复代码与闭包增大（88.29/642.10 等）。
- 结论：手动 vendor 分组在本项目会劣化真实传输；不采用。

### 方案 B（选定）：工具链锁步 + 保留 rolldown 确定性自动分包 + 闭包硬指标 + CI 唯一基线

1. **统一构建环境**：
   - `frontend/package.json` 增加 `engines.node`（`>=22 <23`）与 `packageManager`（`npm@10.9.9`，CI Node 22 内置 npm）；新增 `frontend/.nvmrc`（`22`）与 `frontend/.npmrc`（`engine-strict=true`）。
   - `.github/workflows/pre-check.yml`、`deploy.yml` 改用 `node-version-file: frontend/.nvmrc`，安装命令统一为 `npm ci`（移除 `npm ci || npm install` 的静默回退）。
   - `vite.config.ts` 在 build/serve（非 Vitest）前校验已安装 `vite`/`rolldown`/`terser` 版本与 `package-lock.json` 一致、Node 主版本满足 `engines`，不一致直接报错并提示 `npm ci`；同时把已弃用的 `rollupOptions` 改名 `rolldownOptions`，并在注释中记录「保留 rolldown 默认自动分包、不要加手动 groups」的实测依据。
2. **门禁改造**：
   - 硬指标改为闭包（BFS 静态 import 闭包）gzip：`entry_closure_gzip_kb`、`landing_view_closure_gzip_kb`、`home_view_closure_gzip_kb`、`cesium_container_closure_gzip_kb`；`entry_js_gzip_kb` 单分片仅告警不计失败。
   - 引入 0.5 kB 平台/哈希容差（跨平台 hash 字符差异实测 ≤0.01 kB，容差远小于 1% 且可拦截真实增长）。
   - 默认 dist 模式校验 `node_modules` 中 vite/rolldown/terser 版本与 lockfile 一致，不一致退出 2 提示 `npm ci`。
   - `--update` 仅允许 `CI=true` 环境；本地直接拒绝。新增 `.github/workflows/bundle-budget-baseline.yml`（`workflow_dispatch`，必填 reason）在 CI 实测后提交基线。
   - 更新 `Scripts/tests/test_maintenance_gates.py` 覆盖：CI 更新、本地拒绝、真实增长拦截、告警指标不阻断。
3. **基线**：以干净 `npm ci` 构建（与 CI 实测一致）写入新闭包基线；后续由 CI workflow 维护。
4. **文档与版本**：README×3 / CHANGELOG / dev-conventions / project-structure / frontend-structure / AGENTS / frontend README 同步，版本号顺延 V3.7.60。

## 验收标准（复核项）

- [x] 干净 `npm ci` 构建两次 + 与 CI #143 对比：各指标偏差 <1%。
- [x] 门禁 PASS；本地 `--update` 退出非 0；CI=true `--update` 可收紧；注入真实增长时 FAIL。
- [x] `Scripts/tests/test_maintenance_gates.py` 通过；前端 typecheck/eslint/vitest/build 通过；仓库全部门禁通过。
- [x] 版本三处 + CHANGELOG 一致；结构树/文档门禁无漂移。

## 改动文件清单

- 构建环境：`frontend/package.json`（`engines.node`、`packageManager`）、`frontend/.nvmrc`、`frontend/.npmrc`、`frontend/vite.config.ts`（工具链校验、`rolldownOptions`、分包注释）、`.github/workflows/pre-check.yml`、`.github/workflows/deploy.yml`（`node-version-file` + `npm ci`）。
- 门禁与 CI：`Scripts/CheckBundleBudget.py`、`Scripts/bundle-budget-baseline.json`、`Scripts/tests/test_maintenance_gates.py`、`.github/workflows/bundle-budget-baseline.yml`。
- 附带修复：`frontend/tests/ui/landingStatItems.test.ts`（`GlobalMusicDock.vue` 源码读取归一化 CRLF，修复 Windows `autocrlf` 下模板替换断言在干净 checkout 失败；CI Linux 无此问题）。
- 文档与版本：`README.md`（三处 V3.7.60 + 版本表）、`Docs/Guide/CHANGELOG.md`、`Docs/Guide/dev-conventions.md`、`Docs/Guide/project-structure.md`、`Docs/Guide/frontend-structure.md`、`AGENTS.md`、`frontend/README.md`。

## 实测验证结果（Agent 已执行）

### 根因复现（仓外 worktree，基于 origin/main）

- 陈旧本地 `node_modules`（vite 8.3.5 / rolldown 1.2.15）构建：`entry_js≈23.9`、`home_view≈208.7`、`entry_closure≈86.6`。
- 干净 `npm ci`（vite 8.4.4 / rolldown 1.5.1）+ `npm run build`：`entry_js=82.49`、`home_view=363.90`、`entry_closure=83.13`、`cesium_container=188.96`、`landing_view=19.49`；与 CI #143（`82.50 / 363.91 / 83.13 / 188.96 / 19.49`）最大偏差 **0.01 kB（0.003%）**。
- 真实路由闭包对比：入口 86.65→83.13 kB、HomeView 603.68→576.00 kB（旧值取自含并行 WIP 音乐改动的本地构建，量级一致）、LandingView 117.21→109.68 kB、CesiumContainer 862.63→832.48 kB；确认无真实体积回归。

### 方案 A 实测（已否决）

- 仅 `vue-vendor` 分组：`entry_js=14.94`、`entry_closure=84.85`（+1.72）、`home_view=208.75`、`HomeView 闭包=600.81`（+24.8）、265 chunks。
- 加 `ol-vendor`：`HomeView 闭包=827.82`（+43.7%）、`CesiumContainer 闭包=1085.81`（+30.4%），懒加载模块被提前吞入。
- `inlineChunks` 1KB/8KB：闭包进一步增大（88.29/642.10 等）。

### 最终方案验证

- **工具链锁步**：`npm ci` 通过（lockfile 与新增 engines/packageManager 同步）；`node_modules` 与 lockfile 一致时构建通过；将 `node_modules/vite/package.json` 临时改为 8.3.5 后，`npm run build` 报 `[toolchain] 本地依赖与 frontend/package-lock.json 不一致`（exit 1），`CheckBundleBudget.py` 退出 2 并提示 `npm ci`；恢复后通过。
- **确定性**：连续两次 `npm run build` 产物 340 个文件名称与 SHA-256 完全一致；重新 `npm ci` 后再构建，产物仍逐文件一致。最终干净构建门禁输出 5 项全 0.00 偏差 PASS。
- **门禁行为**：
  - 本地 `python Scripts/CheckBundleBudget.py --update` → 退出 2，提示拒绝更新基线。
  - 注入真实增长（入口静态导入约 12 KB 不可压缩探针）→ 4 项闭包硬指标全部 FAIL（+7.4 kB），`entry_js` 仅 WARN；移除探针重建后 PASS。
  - `Scripts/tests/test_maintenance_gates.py`：18/18 通过（含本地 `--update` 拒绝、CI 更新、CI 拒绝回退、`--allow-increase`、告警指标不阻断、硬指标缺失基线）。
- **仓库门禁**：`CheckStructureTree` / `CheckDocumentation` / `CheckConfigRegistry` / `CheckDomainDeps` / `CheckVueParadigm` / `CheckUiConventions` / `CheckVersionConsistency`（V3.7.60 三处 + CHANGELOG 一致、版本表 3 行）/ `CheckArchGuardrails` 全部通过。
- **前端**：`eslint src --max-warnings=0` 0 错误；`vue-tsc --noEmit` 通过；`vitest run` 197 文件 / 1355 用例通过（含合并音乐域提交后的 GlobalMusicDock 测试；Windows CRLF 归一化修复）；`npm run build` 通过（17.12s）；`check:layer-definitions`、`check:basemap-catalog` 通过。
- **新基线（干净构建 = CI 等价实测；合并 origin/main 音乐域提交 b3c6b37dc 后最终值）**：`entry_closure_gzip_kb=83.96`、`landing_view_closure_gzip_kb=113.18`、`home_view_closure_gzip_kb=577.31`、`cesium_container_closure_gzip_kb=833.84`、`entry_js_gzip_kb=83.33`（告警）。合并音乐提交后相对上一版基线的闭包增量为 entry +0.83、landing +3.50、home +1.31、cesium +1.39 kB，已按 CI 实测重定。

## 待用户确认 / 遗留风险

- 按仓库政策 Agent 禁止 `git push`，未创建真实测试 PR；需用户推送后确认：① 仅改 `.github/traffic.json` 的 bot PR 的 PR Check 全绿；② 手动触发 `bundle-budget-baseline` workflow 验证 CI 基线更新链路。
- 主工作区 `frontend/node_modules` 仍为旧版本，合并后需执行 `cd frontend && npm ci`（否则构建/门禁会按设计拒绝并提示）。
- 并行会话的 WIP 音乐改动未纳入本次提交；其合入后若路由闭包变化，由 CI 基线 workflow 实测更新。
