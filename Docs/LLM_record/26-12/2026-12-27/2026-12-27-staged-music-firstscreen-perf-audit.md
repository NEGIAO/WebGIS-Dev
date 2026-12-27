# 暂存区音乐播放器改动首屏性能审计与按需分片预热

- 日期：2026-12-27
- 范围：暂存区 `frontend/src/domains/common/music/**` 全站播放器/曲谱/合成器/桥接，以及 `App.ts`、`LandingHeroSection.vue`、`useHeroStatSequencer.ts`、`TopBar`、`Message`、双语词条与 `Scripts/bundle-budget-baseline.json`
- 目标：确认暂存改动不拖慢首屏；修复被污染的包体积基线；优化首次开声按需分片加载体验，避免点击后等待卡顿。

## 一、首屏性能审计（本地 `npm run build` 实测，gzip level=9）

以 `HEAD b09f7e737` 临时 worktree 构建为对照（`CheckBundleBudget.py` 口径）：

| 指标 | HEAD | 暂存区（修改前） | 变化 |
| --- | ---: | ---: | ---: |
| `entry_js_gzip_kb` | 23.89 | 24.11 | +0.22 |
| `entry_closure_gzip_kb` | 86.65 | 87.59 | +0.94 |
| `landing_view_gzip_kb` | 19.79 | 22.02 | +2.23 |
| Landing 完整静态闭包 | 113.69 | 117.20 | +3.51（+3.1%） |
| `home_view_gzip_kb` | 213.53（本地 HEAD） | 208.84 | -4.69（chunk 重切分） |
| HomeView 完整静态闭包 | 604.79 | 603.68 | -1.11 |
| `cesium_container_gzip_kb` | 188.67 | 188.66 | -0.01 |

### 已确认安全项

- **重型模块全部按需异步**：`musicSequencerRuntime`（13.81 kB gz，含三首总谱）、`pianoSynth`（6.78 kB gz，含三套合成器）、`GlobalMusicDock`（6.29 kB gz + CSS 3.28 kB gz）均不在入口闭包与 Landing 静态闭包内；首屏 `index.html` 的 `modulepreload` 仅新增 `globalMusicBridge`（0.33 kB gz）。
- **首屏零重开销**：`App.ts` 仅持有 `reactive` 桥接状态与 `defineAsyncComponent` 工厂；`useHeroStatSequencer` 在 setup 中只创建引擎单例的 refs/computed/watch，不创建 `AudioContext`、不启动定时器、不创建 Canvas、不发起动态 import；`GlobalMusicDock` 仅在 `globalMusicState.active` 后挂载；15s 纯视觉预览与改造前一致。
- **入口闭包 +0.94 kB 来源**：`globalMusicBridge` 0.33 + `index` 0.22 + `useLocale` 新增词条 0.32 + `useMessage` 0.07，属于轻量接线成本。
- **Landing 分片 +2.23 kB 来源**：`useHeroStatSequencer` 静态导入的 `useGlobalMusicEngine` 单例逻辑（约 2.0 kB gz）进入 `LandingView` 分片。拆出需重构共享状态与多处同步调用，收益不足 2 kB gz 且回归风险高；保留现状并由基线棘轮锁定不再增长。

### 发现的问题

1. **包体积基线被 CI 构建值污染**：暂存区 `Scripts/bundle-budget-baseline.json` 为 `entry_js 82.50 / home_view 363.91 / entry_closure 83.13 / landing_view 19.49`，与本地构建口径不一致，`CheckBundleBudget.py` 必然 FAIL，且掩盖了真实首屏数值。
2. **首次开声串行加载**：点击「完整演奏」时先动态 import `musicSequencerRuntime`（13.81 kB gz），runtime 挂载后才 `loadSynth()` 动态 import `pianoSynth`（6.78 kB gz），弱网下首次发声多等一个 RTT；且按钮无 hover/focus 预热。
3. **首屏预加载边界需固化**：需确保预热只发生在用户意图（hover/focus）之后，绝不能进入首屏静态闭包。

## 二、修复方案

1. 新增 `frontend/src/domains/common/music/services/musicPreload.ts`：导出幂等 `prefetchFullPlaybackChunks()`，仅预热 `musicSequencerRuntime` / `pianoSynth` / `GlobalMusicDock.vue` 三个按需分片到浏览器模块缓存；不创建 runtime、不建 `AudioContext`、不进入加载态、不触发动画；失败静默并允许下次重试。
2. `LandingHeroSection.vue` 的「完整演奏」与「切换曲谱」按钮绑定 `@pointerenter` / `@focus` 调用 `prefetchFullPlaybackChunks`（桌面悬停、键盘聚焦、触屏 `pointerenter` 意图预热）；不改变首屏加载链路。
3. `useGlobalMusicEngine.ts` 的 `ensureGlobalRuntime()` 在 `soundEnabled` 为真时并行 `import('../services/synth/pianoSynth')`，与 runtime 分片同时下载，覆盖键盘 1–6 等无 hover 的直接开声路径。
4. 重新以本地构建实测值定基线 `Scripts/bundle-budget-baseline.json`（恢复被 CI 值污染的 `entry_js`/`home_view`，显式接受入口闭包 +~1 kB 与 Landing +~2 kB 的轻量增量）。
5. 同步 `Docs/Guide/frontend-structure.md`、`frontend/tests/ui/landingStatItems.test.ts`（预热接线与懒加载边界断言）。

## 三、验收标准

- `npm run build` 后 `python Scripts/CheckBundleBudget.py` PASS；构建产物中入口闭包 / Landing 静态闭包不包含 runtime / synth / dock 分片。
- 首屏不触发任何音乐动态 import；hover/focus 预热仅加载按需分片；点击「完整演奏」时 runtime 与 synth 并行下载。
- `npm run typecheck`、`npx eslint src --max-warnings=0`、`npx vitest run`、8 项仓库静态门禁全部通过。

## 四、验证结果

### Automated Verified（全部在最终代码编辑后实跑）

- **首屏静态闭包边界（构建产物核对）**：
  - 入口闭包 14 chunks / 87.59 kB gz，`LandingView` 静态闭包 32 chunks / 117.45 kB gz；两者均**不含** `musicSequencerRuntime` / `pianoSynth` / `GlobalMusicDock` / `musicDockTrailRenderer` 等重型分片（仅动态 import 依赖表引用文件名）。
  - 首屏 `index.html` 的 `modulepreload` 仅新增 `globalMusicBridge`（0.33 kB gz）；重型分片仍保持按需：`musicSequencerRuntime` 13.81 kB gz、`pianoSynth` 6.78 kB gz、`GlobalMusicDock` 6.29 kB gz + CSS 3.28 kB gz。
- **按需预热实现核对**：
  - `musicPreload.ts` 无静态 import，仅 `prefetchFullPlaybackChunks()` 内动态 import 三个按需分片；`LandingHeroSection.vue` 仅在「完整演奏」/「切换曲谱」按钮的 `@pointerenter` / `@focus` 绑定，首屏挂载不触发任何动态 import。
  - `ensureGlobalRuntime()` 在 `soundEnabled` 为真时并行 `import('../services/synth/pianoSynth')`，与 runtime 分片同时下载。
  - 单测新增模板事件接线断言与静态边界断言（`landingStatItems.test.ts`）。
- **包体积基线修复**：
  - `Scripts/bundle-budget-baseline.json` 恢复为本地构建实测值：`cesium_container 188.65`、`entry_closure 87.59`、`entry_js 24.10`、`home_view 208.85`、`landing_view 22.26`。
  - 相对 HEAD：`entry_closure` +0.94 kB、`landing_view` +2.47 kB（含预热接线 +0.24 kB）；`home_view` 本地 HEAD 213.53 → 208.85（chunk 重切分，闭包 604.79 → 603.68）。
  - `python Scripts/CheckBundleBudget.py`：**PASS**（五项全部 = 基线）。
- **前端类型、规范与测试**：
  - `npm run typecheck`（`vue-tsc --noEmit`）：通过（0 错误）
  - `npx eslint src tests/ui/landingStatItems.test.ts --max-warnings=0`：通过（0 错误 / 0 警告）
  - `npx vitest run tests/ui/landingStatItems.test.ts`：22/22 通过
  - `npx vitest run`：197 个测试文件 / 1,355 条测试全部通过
  - `npm run build`：通过（8.9s）
- **8 项仓库静态门禁（全部 PASS）**：
  - `CheckStructureTree.py --quiet`：文档 1,084 / 磁盘 1,084（漏登记 0 / 幽灵 0 / 同名漂移 0）
  - `CheckDocumentation.py --quiet`：后端 205/205，TODO 46/46
  - `CheckConfigRegistry.py -q`：通过
  - `CheckDomainDeps.py frontend/src`：TOTAL 0
  - `CheckVueParadigm.py frontend/src`：92 个范式化组件全部通过
  - `CheckUiConventions.py`：z-index 0 / select 0 / inline svg 12 / hardcoded hex 169（均持平基线）
  - `CheckVersionConsistency.py`：OK V3.7.59
  - `CheckArchGuardrails.py --quiet`：FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2

### Needs Real-Device / Manual Verification（待真机 / 人工确认）

- 桌面浏览器悬停「完整演奏」/「切换曲谱」按钮后点击：确认首次开声立即起播（runtime / synth / dock 分片已预热），无额外等待；DevTools Network 确认首屏加载阶段不请求三个音乐分片。
- 移动端触屏点按「完整演奏」：确认 `pointerenter` 预热与首次发声正常；键盘 1–6 直接开声路径（无 hover）同样缩短等待。
- 后台标签页 / 跨路由播放与 TopBar 停靠行为保持既有验证项（见同日其他音乐日志）。
