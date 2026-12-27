# V3.7.60 暂存区代码审查、集中修复与版本合并发布

- **日期与时间**：2026-12-27 20:15 +08:00
- **分支 / 基线**：`main` HEAD `b09f7e737`（`V3.7.59`），暂存区 68 个文件（全站琴音播放器/多声部曲谱、包体积门禁 CI 基线、Node 24 工具链升级、51.la perf CORS 修复与相关文档/单测）。
- **用户授权**：本次会话用户明确要求对暂存区代码做 code review、修复所有 bug，并合并为 `V3.7.60`（不执行远端推送）。

## 一、任务目标与验收标准

1. 通读暂存区全部前端/脚本/工作流/文档改动，定位真实缺陷并修复（重点：全站音乐引擎生命周期、预览恢复、Dock 异步/轨迹竞态、合成器循环点、包体积门禁基线完整性）。
2. 修正文档中与 Node 24 升级/音乐域改动不一致的过期描述（CHANGELOG、README、结构文档、架构文档）。
3. 版本号统一为 `V3.7.60`（README 三处 + CHANGELOG 首条，版本演进表恒定 3 行）。
4. 通过全部仓库静态门禁、前端 `typecheck` + `eslint --max-warnings=0` + `vitest run` + `npm run build` + `CheckBundleBudget.py`、脚本单测；后端测试已知 2 条本地 SQLite 配额覆盖失败保持记录说明。
5. 合并为单一提交 `V3.7.60`（不 push）。

## 二、审查发现（按严重度）

### P1 / 行为缺陷

1. **关闭全站播放器后 15s 预览无法真正重新开始（`useHeroStatSequencer.ts` + `useGlobalMusicEngine.ts`）**
   - `closeGlobalMusic()` 注释承诺「让落地页 15s 预览可重新开始」，但只重置了 `hasActivatedAudio`；`isPreviewFinished` 保持 `true`，`canRunPreview()` 恒为 `false`。
   - 即使重置 `isPreviewFinished`，组件内 `previewStep` 仍停在 60（或中途值），且 `stopPreview(true, true)` 已解绑 `visibilitychange` / `pointerdown` 监听；`startPreview()` 既不复位步进也不重挂监听，导致预览立即结束或切后台不暂停。
   - 触发路径：用户看完 15s 预览（或中途开声）→ 开启完整演奏 → 关闭播放器，落地页不再播放预览。

2. **`ensureGlobalRuntime()` 动态导入失败后残留幽灵播放态（`useGlobalMusicEngine.ts`）**
   - 分包加载失败时只回滚 `soundEnabled` / `autoSoundEnabled`，`hasActivatedAudio` 仍为 `true`、`globalMusicState.active` 仍为 `true`：悬浮播放器常驻但无音频、预览不恢复、iOS 仍处 playback 会话。

3. **`CheckBundleBudget.py --update` 可静默丢弃已登记硬指标**
   - 当构建产物中某个已登记硬指标（如 `LandingView` 分片改名/缺失）在 `current` 中不存在时，CI `--update` 会直接以 `current` 覆盖基线，把该指标从基线中删除，后续门禁因 `current` 与 `baseline` 都不含该键而永久放过，失去门禁意义。

### P2 / 音频与竞态

4. **风琴音色 2.4s 缓冲循环点爆音（`characterSynths.ts`）**
   - `getOrganBuffer()` 以固定 `2.4s` 生成非整数周期正弦叠加并 `src.loop = true`；任意非整周期频率在循环点相位跳变（例如 C#4 约 0.2 周期跳变），长音（风琴 clamp 最长 3.2s）每 2.4s 出现可闻咔哒声。

5. **节拍调度器 lookahead 与 timer 双轨并存风险（`musicSequencerRuntime.ts`）**
   - `scheduleNextStep()` 在 `getHardwareClock()` 返回 `null` 时直接走 `setTimeout`，未清理仍存活的 `lookaheadTimer`；在 AudioContext 短暂挂起后恢复或 `seekToRatio` 竞态窗口内可能出现两个调度器同时排程（叠音）。

6. **Dock 控制器异步 `playTrajectory` 卸载后仍可能挂载轨迹/定时器（`useMusicDockController.ts`）**
   - `await nextTick()` 后未检查组件是否已卸载；无 Canvas fallback 会同步触发 `onComplete` 后再被 `activeTrail = handle` 覆盖为陈旧句柄；`triggerArrival` 的 `nextTick` 回调未守卫。

7. **`musicPreload` 预热失败后不再重试（`musicPreload.ts`）**
   - `prefetchStarted = true` 仅在 runtime import 失败时复位；synth / dock import 失败后永久短路，后续 hover/focus 不再预热。

### P3 / 文档与一致性

8. **CHANGELOG / README / 结构文档 / 架构文档仍写 Node 22、npm 10.9.9、`>=22 <23`**
   - 实际暂存配置已升级 Node 24（`.nvmrc=24`、`engines.node ">=24 <25"`、`packageManager npm@11.18.0`）；`Docs/Architecture/cicd-pipeline.md`、`system-architecture.md` 仍写 `setup-node 22` 与 `npm install`。
   - CHANGELOG V3.7.60 仅覆盖包体积门禁，未汇总同批音乐域、51.la CORS、Node 24 升级；README V3.7.60 摘要同样缺失。
   - README 快速开始环境行仍写 Node.js 20 LTS+ / npm 10+，命令仍为 `npm install`。

### 非本批改动（记录备查）

- 后端 `uv run pytest -q` 的 `test_quota_status_and_boundaries.py` 2 条失败（本地 SQLite `system_config` 人工覆盖 `api_registered_daily_quota=100000`，期望 1000）为 V3.7.59 已记录的本地环境数据问题，暂存区无 backend/deploy 改动。
- `useHeroStatSequencer.ts` 非全局分支在生产已无调用方（Landing 固定 `persistGlobal: true`），保留兼容单测。
- `Message.isBelowTopBar` 在窄屏地图（Dock 实际为 `map-float`）仍会下移吐司；属保守避让行为，不影响功能，暂不扩大改动面。

## 三、选定修复方案

1. **`useHeroStatSequencer.ts`**（严格保持 ≤700 行）：
   - 抽出 `attachPreviewWatchers()`；新增 `restartPreview(delayMs)`：复位 `previewStep = 0`、`isPreviewFinished = false`，清预览定时器/节拍，重挂 `visibilitychange` 与外部 `pointerdown` 监听后按 `startPreview` 启动。
   - `stopActivatedWatch` 改为 `if (!active) restartPreview(280)`；`onMounted` 复用 `attachPreviewWatchers()`。
2. **`useGlobalMusicEngine.ts`**：
   - `closeGlobalMusic()` 在 `hasActivatedAudio = false` 之前复位 `isPreviewFinished = false`（覆盖落地页未挂载场景）。
   - `ensureGlobalRuntime()` `.catch`：无 runtime 时记录是否尝试开声，统一复位声音开关/手动模式/预览完成标记；若曾尝试开声则同步回收 `hasActivatedAudio`、`active`、iOS 会话与 launchOrigin。
3. **`useMusicDockController.ts`**：新增 `disposed` 标志，`playTrajectory` 前后与 `triggerArrival` 微任务守卫；`runCometFlightTrail` 同步完成时不再写入陈旧 `activeTrail`。
4. **`characterSynths.ts`**：`getOrganBuffer()` 将每个泛音/微失谐分量量化到缓冲长度上的整数周期，保证 `loop=true` 首尾相位连续。
5. **`musicSequencerRuntime.ts`**：`scheduleNextStep()` 进入 timer 分支前清理 `lookaheadTimer`，保证两种调度模式互斥。
6. **`musicPreload.ts`**：任一预热 import 失败均复位 `prefetchStarted`。
7. **`Scripts/CheckBundleBudget.py`**：`--update` 若发现「基线已登记的硬指标在当前构建缺失」直接退出 2 且不改写基线；`STATIC_IMPORT_RE` 放宽空白与单双引号；`Scripts/tests/test_maintenance_gates.py` 补回归用例。
8. **文档与版本**：更新 `Docs/Guide/CHANGELOG.md`、`README.md`、`Docs/Guide/frontend-structure.md`、`Docs/Architecture/cicd-pipeline.md`、`Docs/Architecture/system-architecture.md`；补充本审查日志并回填实测结果。

## 四、验收标准

- 新增单测：预览播完/中途开声后关闭播放器，`previewStep` 从 0 重播、`visibilitychange` 监听重新挂载；`CheckBundleBudget --update` 拒绝丢弃已登记硬指标。
- `npm run typecheck`、`npx eslint src --max-warnings=0`、`npx vitest run`、`npm run build`、`python Scripts/CheckBundleBudget.py` 全部通过。
- 8 项仓库静态门禁通过（`CheckArchGuardrails` 维持 `TS>700=23/23`）。
- `Scripts/tests` pytest 通过；后端 2 条已知本地配额失败在结果中如实记录。
- 暂存区改动 + 本次修复合并提交为 `V3.7.60`，不 push。

## 五、验证结果

### Automated Verified（全部在最终代码编辑后实跑）

- **前端类型与规范**：
  - `npm run typecheck`（`vue-tsc --noEmit`）：通过（0 错误）
  - `npx eslint src --max-warnings=0`：通过（0 错误 / 0 警告）
  - `npx eslint src tests/ui/landingStatItems.test.ts --max-warnings=0`：通过
- **前端单元测试**：
  - `npx vitest run`：197 个测试文件 / **1,356 条测试**全部通过（新增 1 条：关闭全站播放器后 15s 预览从第 0 步重启、`visibilitychange` 监听重挂并在切后台暂停/回前台继续）
- **前端生产构建与包体积门禁**：
  - `npm run build`：通过（14.67s）
  - `python Scripts/CheckBundleBudget.py`：**PASS**
    - `cesium_container_closure_gzip_kb`：833.89 kB vs 基线 833.84 kB（+0.05，容差内）
    - `entry_closure_gzip_kb`：83.96 kB vs 基线 83.96 kB（+0.00）
    - `entry_js_gzip_kb`：83.32 kB vs 基线 83.33 kB（-0.01，告警指标）
    - `home_view_closure_gzip_kb`：577.32 kB vs 基线 577.31 kB（+0.01）
    - `landing_view_closure_gzip_kb`：113.53 kB vs 基线 113.18 kB（+0.35，容差内）
- **脚本门禁单测**：
  - `python -m pytest Scripts/tests -q`：18 passed / 11 subtests passed（含新增断言：`--update` 遇到已登记硬指标在当前构建缺失时退出 2、保留基线原值）
- **仓库静态门禁（全部 PASS）**：
  - `CheckStructureTree.py --quiet`：文档 1,084（1,020 唯一）/ 磁盘 1,084（1,020 唯一）· 漏登记 0 · 幽灵 0 · 漂移 0
  - `CheckDocumentation.py --quiet`：后端 205/205 · TODO 46/46
  - `CheckConfigRegistry.py -q`：通过
  - `CheckDomainDeps.py frontend/src`：`TOTAL: 0`
  - `CheckVueParadigm.py frontend/src`：92 个范式化组件全部通过
  - `CheckUiConventions.py`：z-index 0 / select 0 / inline svg 12 / hardcoded hex 169（均持平基线）
  - `CheckVersionConsistency.py`：`OK V3.7.60 · README 三处 + CHANGELOG 一致，版本表 3 行`
  - `CheckArchGuardrails.py --quiet`：`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`（`useHeroStatSequencer.ts` 697 行 ≤ 700、`musicSequencerRuntime.ts` 691 行 ≤ 700）
- **后端测试**：
  - `cd backend && uv run pytest -q`：796 passed / 2 failed（仅 `test_quota_status_and_boundaries.py` 本地 SQLite `system_config` 人工覆盖 `api_registered_daily_quota=100000` 导致期望 1000 失败；与 V3.7.59 记录一致，暂存区无 backend/deploy 改动）
- **平台红线扫描**：新增/修改配置仅 `.nvmrc`、`.npmrc`、CI workflow 与 `package.json` 工具链字段，未引入代理/隧道/运行时下载/放开限流等 HF Space 红线配置；`deploy/.env` 生产基线保持 `DOWNLOAD_ALLOW_PRIVATE_HOSTS=false`（既有 `deploy/.env.local` 本地覆盖未改动）。

### Needs Real-Device / Manual Verification

- 桌面/移动浏览器：完整演奏后关闭播放器，确认落地页 15s 预览从第 0 步重新播放；切后台暂停、回前台继续。
- 风琴音色长音（>2.4s）试听确认循环点无咔哒声；AudioContext 被系统中断后恢复，确认无叠音。
- 首次开声分包加载失败（弱网/断网）时确认悬浮播放器自动收起且预览恢复，重试可正常开声。
- GitHub Actions 首次运行 `pre-check.yml` / `deploy.yml` / `bundle-budget-baseline.yml` 确认 Node 24 与 `npm ci` 正常。

## 六、改动文件清单（本次审查追加）

- 代码：`frontend/src/app/composables/useHeroStatSequencer.ts`、`frontend/src/domains/common/music/composables/useGlobalMusicEngine.ts`、`frontend/src/domains/common/music/composables/useMusicDockController.ts`、`frontend/src/domains/common/music/services/musicSequencerRuntime.ts`、`frontend/src/domains/common/music/services/musicPreload.ts`、`frontend/src/domains/common/music/services/synth/characterSynths.ts`、`Scripts/CheckBundleBudget.py`。
- 测试：`frontend/tests/ui/landingStatItems.test.ts`、`Scripts/tests/test_maintenance_gates.py`。
- 文档：`Docs/Guide/CHANGELOG.md`、`README.md`、`Docs/README_EN.md`、`Docs/Guide/frontend-structure.md`、`Docs/Architecture/cicd-pipeline.md`、`Docs/Architecture/system-architecture.md`、本文件。
- 合并范围：原暂存区 68 个文件 + 上述修复与审查日志，最终合并提交 `V3.7.60`（本地提交，不推送远端）。
