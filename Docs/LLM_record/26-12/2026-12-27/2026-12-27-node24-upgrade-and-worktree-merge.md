# 前端工具链与 CI 升级至 Node 24 及合并本地 worktree

## 日期与时间

- 2026-12-27 19:53（Asia/Shanghai）

## 背景与目标

- V3.7.60（`2bdf887ec`）为解决本地与 CI 包体积基线漂移，新增了 `frontend/.nvmrc`（`22`）、`frontend/.npmrc`（`engine-strict=true`）、`frontend/package.json` 的 `engines.node: ">=22 <23"`，以及 `frontend/vite.config.ts` 的 `assertToolchainAligned()` 校验。
- 本地环境为 Node `v24.11.1` / `npm 11.18.0`（且 `C:\Users\NEGIAO\Tools\node\` 下为 v23/v24，无 Node 22），导致 `npm ci` 和 `npm run dev` 被拦截。
- 检查 `frontend/package-lock.json` 中全部依赖的 `engines.node` 声明均为 `>=22` / `>=22.12.0` / `^20.19.0 || >=22.12.0`，无 Node 24 兼容性限制；`.github/workflows/deploy.yml` 也已启用 `FORCE_JAVASCRIPT_ACTIONS_TO_NODE24: true`，只是 `setup-node` 仍写 `node-version: 22`。
- 同时本地存在两个 worktree：
  - `D:/Dev/GitHub/WebGIS-Dev`（`main`，`26b591b1d`，已包含 `2bdf887ec`）
  - `D:/Dev/GitHub/WebGIS-Dev-wt-bundle-budget`（`fix/bundle-budget-baseline`，`2bdf887ec`，工作区干净）

## 方案

1. **统一升级到 Node 24**：
   - `frontend/.nvmrc`：`22` → `24`
   - `frontend/package.json`：`engines.node` 改为 `">=24 <25"`，`packageManager` 更新为 `"npm@11.18.0"`（与本地 Node 24 环境对齐；CI `setup-node` 使用 `node-version-file: 'frontend/.nvmrc'`）
   - `.github/workflows/deploy.yml`：将 `node-version: 22` 统一为 `node-version-file: 'frontend/.nvmrc'`（与 `pre-check.yml`、`bundle-budget-baseline.yml` 一致）
   - `frontend/README.md`：同步 Node 24 / npm 11 说明
2. **合并/清理多余 worktree**：
   - `fix/bundle-budget-baseline`（`2bdf887ec`）已是 `main`（`26b591b1d`）的祖先，无需额外产生 merge commit。
   - 保留 `main` 上现有的未提交业务改动（`HeroPlayProgress.vue`、`LandingHeroSection.vue`、`landingStatItems.test.ts` 及未跟踪记录文档）。
   - 执行 `git worktree remove D:/Dev/GitHub/WebGIS-Dev-wt-bundle-budget` 与 `git branch -d fix/bundle-budget-baseline`。
3. **验证**：
   - 在 `frontend/` 执行 `npm ci`，确认 `vite`/`rolldown`/`terser` 与 lockfile 一致。
   - 执行 `npm run build`、`python Scripts/CheckBundleBudget.py` 及相关仓级门禁检查。
   - 回填实测结果到本记录文档。

## 已完成改动

- `frontend/.nvmrc`：`22` → `24`
- `frontend/package.json`：`engines.node` 改为 `">=24 <25"`，`packageManager` 改为 `"npm@11.18.0"`
- `.github/workflows/deploy.yml`：`node-version: 22` → `node-version-file: 'frontend/.nvmrc'`（与 `pre-check.yml`、`bundle-budget-baseline.yml` 统一）
- `frontend/README.md`：同步 Node.js 24 / npm 11+ 说明
- Worktree 合并与清理：`fix/bundle-budget-baseline`（`2bdf887ec`）经 `git merge-base --is-ancestor` 确认已在 `main`（`26b591b1d`）中；已移除 `D:/Dev/GitHub/WebGIS-Dev-wt-bundle-budget` 并删除本地分支 `fix/bundle-budget-baseline`，主工作区原有未提交改动完好保留。

## 验证结果

### Automated Verified（Node `v24.11.1` / npm `11.18.0`）

- `git worktree list`：仅剩 `D:/Dev/GitHub/WebGIS-Dev`（`main`）
- `cd frontend && npm ci`：通过（24s，609 packages installed，`vite`/`rolldown`/`terser` 与 lockfile 对齐）
- `cd frontend && npm run build`：通过（`vite v8.4.4`，14.05s）
- `python Scripts/CheckStructureTree.py --quiet`：PASS（漏登记 0 / 幽灵条目 0）
- `python Scripts/CheckDocumentation.py --quiet`：PASS（漏登记 0 / 幽灵条目 0 / 漏索引 0）
- `python Scripts/CheckConfigRegistry.py -q`：PASS
- `python Scripts/CheckVersionConsistency.py`：PASS（`V3.7.60`）
- `python Scripts/CheckArchGuardrails.py --quiet`：PASS（FE SCC=0 / BE SCC=0）
- `python Scripts/CheckBundleBudget.py`：PASS
  - `cesium_container_closure_gzip_kb`：`833.76 kB` vs 基线 `833.84 kB`（`-0.08`）
  - `entry_closure_gzip_kb`：`83.96 kB` vs 基线 `83.96 kB`（`+0.00`）
  - `entry_js_gzip_kb`：`83.32 kB` vs 基线 `83.33 kB`（`-0.01`）
  - `home_view_closure_gzip_kb`：`577.28 kB` vs 基线 `577.31 kB`（`-0.03`）
  - `landing_view_closure_gzip_kb`：`113.36 kB` vs 基线 `113.18 kB`（`+0.18`）

### Needs Real-Device / Manual Verification

- 推送到远端后确认 GitHub Actions `PR Check` / `deploy.yml` 在 Node 24 下运行正常。
