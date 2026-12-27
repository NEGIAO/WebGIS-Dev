# 落地页琴音悬浮播放器与彗星轨迹展开动画

- 日期：2026-12-27
- 目标文件：
  - `frontend/src/app/composables/heroStatSequencerRuntime.ts`
  - `frontend/src/app/composables/useHeroStatSequencer.ts`
  - `frontend/src/app/composables/musicDockTrailRenderer.ts`（新增）
  - `frontend/src/app/components/landing/LandingMusicDock.vue`（新增）
  - `frontend/src/app/components/landing/LandingHeroSection.vue`
  - `frontend/src/locales/core/zh-CN.ts`
  - `frontend/src/locales/core/en-US.ts`
  - `Docs/Guide/frontend-structure.md`
  - `frontend/tests/ui/landingStatItems.test.ts`

## 背景与需求

用户点击落地页首屏 `.hero-play-hint__btn--sound` 琴音按钮开启播放后，滚动浏览页面时缺少一个美观、符合本系统美学、可常驻在页面角落的极简播放控制 UI（切歌 + 暂停/开始），且希望有从琴音按钮位置延伸展开的酷炫过渡动画轨迹。

## 设计方案

1. **按需异步分片架构（保护首屏包体积）**
   - 新增 `LandingMusicDock.vue`，在 `LandingHeroSection.vue` 中经 `defineAsyncComponent` 引入，并挂在 `v-if="hasActivatedAudio"` 下，未开启琴音时零下载、零渲染、零动画开销。
   - 彗星飞行轨迹绘制逻辑抽离至纯 TypeScript 模块 `musicDockTrailRenderer.ts`，保证 `LandingMusicDock.vue` 内联 `<script setup>` 行数远低于 `CheckArchGuardrails` 150 行上限，同时使贝塞尔轨迹计算可单测验证。
   - `LandingHeroSection.vue` 当前内联 `<script setup>` 约 136 行，本次仅做极简接线（≤ 12 行新增），保持 ≤ 150 行上限。

2. **双向切歌支持**
   - `heroStatSequencerRuntime.ts` 与 `useHeroStatSequencer.ts` 的 `switchTrack` 扩展为 `(delta?: unknown)`：仅当 `typeof delta === 'number' && Number.isFinite(delta)` 时按整数步进并安全取模回绕（如 `-1` 上一首、`+1` 下一首），其他情况（如模板 `@click="switchTrack"` 传入的 `MouseEvent`）回退 `+1`，避免破坏既有调用点。

3. **视觉与动效编排（复用首屏罗盘流星 DNA）**
   - **飞行轨迹**：用户点击琴音按钮开启播放时，采集该按钮中心坐标 `launchOrigin = { seq, x, y }`，在全屏透明 `pointer-events: none` Canvas 上沿三次贝塞尔弧线绘制彗星飞行轨迹（起点金色扩散涟漪 → 虚线子午线弧迹 → `--brand-primary-rgb` 至 `--brand-gold-rgb` 渐变拖尾 + 白金星核 + 14 粒星屑粒子 → 抵达悬浮唱片中心时触发 `onArrive` 并散开双环光波）。
   - **到达展开**：`onArrive` 瞬间悬浮唱片弹入落位，随后通过 `grid-template-columns: 0fr -> 1fr` 平滑横向展开毛玻璃悬浮胶囊（避免 `transition: all` 与重排抖动），支持一键收起为右下角唱片浮球 / 点击浮球展开；后续再次在 Hero 点击琴音按钮重新开启时自动展开并重播一次彗星轨迹。
   - **常驻交互**：
     - 左侧星盘黑胶唱片钮（外环纯 CSS `conic-gradient` 实时进度圈，实心深底圆盘承载旋转动效以规避 iOS Safari 透明圆旋转变黑缺陷）。
     - 中部四柱声波律动指示器 + 曲目名切换过渡 + `当前时间 / 总时长` 与段落徽标。
     - 右侧极简控制组：上一首、播放/暂停主按钮、下一首、收起按钮。

4. **规范与无障碍护栏**
   - 零内联 `<svg>`（图标全用 `@lucide/vue`：`Disc3`、`SkipBack`、`SkipForward`、`Play`、`Pause`、`ChevronRight`）。
   - 零 6 位硬编码十六进制色值（全用 CSS 变量与 `--brand-*-rgb` / `--shadow-rgb` 令牌）。
   - 零 `transition: all`、零 `z-index` 数字魔数（仅 `calc(var(--z-float, 100) + 2)` 与 `+ 5`）。
   - 零 `filter: blur(`、`will-change: transform`、`drop-shadow(`。
   - 触控端 `@media (pointer: coarse)` 可点击目标 `>= 40px`；`@media (max-width: 640px)` 展开态底部居中留出安全边距，收起态靠右下停靠。
   - `@media (prefers-reduced-motion: reduce)` 下跳过飞行轨迹并禁用旋转、均衡器与过渡动画。
   - 悬浮播放器点击「播放」时若此前处于 `isManualMode`，先调用 `resumeAutoMelody()` 再 `toggleSound()`，保证随时一键续播。

## 验收标准

- `frontend`：`npm run typecheck`、`npx eslint src --max-warnings=0`、`npx vitest run`、`npm run build` 均通过。
- 仓库门禁：`CheckStructureTree`、`CheckDocumentation`、`CheckConfigRegistry`、`CheckDomainDeps`、`CheckVueParadigm`、`CheckUiConventions`、`CheckVersionConsistency`、`CheckArchGuardrails` 均通过；记录 `CheckBundleBudget` 与改动前基线差异（确保新增异步分片未明显抬升 `landing_view_gzip_kb`）。
- 单测覆盖：Hero 未激活不挂载 / 激活挂载 `LandingMusicDock`、`switchTrack(-1/1/event)`、`LandingMusicDock` 渲染与交互及静态规范、`musicDockTrailRenderer` 贝塞尔函数与取消/到达回调。

## 验证结果

### Automated Verified（自动化验证已通过）

- **前端类型与代码规范**：
  - `npm run typecheck`（`vue-tsc --noEmit`）：通过（0 错误）
  - `npx eslint src --max-warnings=0`：通过（0 错误 / 0 警告）
- **单元测试**：
  - `npx vitest run tests/ui/landingStatItems.test.ts`：12/12 通过（新增 `switchTrack(-1/1/event)`、`LandingMusicDock` 交互/折叠/Teleport/规范约束、`musicDockTrailRenderer` 贝塞尔弧线与到达/取消生命周期测试）
  - 全量 `npx vitest run`：197 个测试文件 / 1,345 条测试全部通过
- **生产构建与异步分片验证**：
  - `npm run build`：构建成功（11.56s）
  - 异步分片：`LandingMusicDock-B5iq5fed.js`（10,542 B）与 `LandingMusicDock-BUE0N9tP.css`（9,703 B）已独立拆分，未合入 `LandingView` 主包（`LandingView-*.js` 不含 `musicDockTrailRenderer` 或 `dockLaunch`）
  - 内联 `<script setup>` 行数检查：`LandingHeroSection.vue` = 146 行（≤ 150），`LandingMusicDock.vue` = 138 行（≤ 150）
- **8 项仓库静态门禁**：
  - `CheckStructureTree.py --quiet`：通过（1,077/1,077，漏登记 0，幽灵条目 0）
  - `CheckDocumentation.py --quiet`：通过（后端 205/205，TODO 46/46）
  - `CheckConfigRegistry.py -q`：通过
  - `CheckDomainDeps.py frontend/src`：通过（0 违规）
  - `CheckVueParadigm.py frontend/src`：通过（91 个范式化组件全部通过）
  - `CheckUiConventions.py`：通过（`z-index` 0 / `<select>` 0 / 内联 `<svg>` 12 / 硬编码十六进制 169，均为基线值，无硬错误）
  - `CheckVersionConsistency.py`：通过（`V3.7.59`）
  - `CheckArchGuardrails.py --quiet`：通过（FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2）
- **包体积门禁对比（`CheckBundleBudget.py`，未修改 `Scripts/bundle-budget-baseline.json`）**：
  - 基线（改动前分支已有未提交变更超出基线）：
    - `cesium_container_gzip_kb`：188.58 vs 188.57 (+0.01)
    - `entry_closure_gzip_kb`：86.67 vs 86.65 (+0.02)
    - `entry_js_gzip_kb`：23.89 vs 23.89 (+0.00)
    - `home_view_gzip_kb`：208.74 vs 208.73 (+0.01)
    - `landing_view_gzip_kb`：20.17 vs 19.79 (+0.38)
  - 本次改动后：
    - `cesium_container_gzip_kb`：188.58（较改动前 +0.00）
    - `entry_closure_gzip_kb`：86.81（较改动前 +0.14，源于异步依赖/基础共享元数据与双语新增词条）
    - `entry_js_gzip_kb`：23.90（较改动前 +0.01）
    - `home_view_gzip_kb`：208.74（较改动前 +0.00）
    - `landing_view_gzip_kb`：20.51（较改动前 +0.34，源于 `defineAsyncComponent` `__vite__mapDeps` 清单与组件接线模板绑定）
  - 决策：保留独立异步分片现状，不改动共享基线 `Scripts/bundle-budget-baseline.json`，待用户提交前统一收口评估。

### Needs Real-Device / Manual Verification（待真机 / 人工确认）

- 桌面浏览器（Chrome / Edge）实测点击「完整演奏」时的彗星飞行弧线视觉观感、到达展开节奏与滚动驻留效果。
- iOS Safari 真机验证旋转实心唱片无黑块异常、毛玻璃质感、触控热区（≥ 40px）与底部安全区适配。
- `prefers-reduced-motion: reduce` 系统设置下确认跳过彗星轨迹动画且无旋转/律动动画。

## 后续微调（2026-12-27：延长过渡时长 + 真实黑胶唱片光学旋转）

- **过渡节奏放慢与轨迹增强**：
  - [musicDockTrailRenderer.ts](../../../frontend/src/app/composables/musicDockTrailRenderer.ts)：默认 `durationMs` 从 `640ms` 延长至 `1250ms`（`arriveAt = 0.68`），起点增加双环 staggered 金/主色涟漪，虚线弧迹增亮（`alpha 0.34`, `lineWidth 1.25`），彗头光晕放大至 `26px`，星屑半径与寿命同步提升，抵达共振双环扩展至 `54px / 38px`。
  - [LandingMusicDock.vue](../../../frontend/src/app/components/landing/LandingMusicDock.vue)：`arriveTimer` 延长至 `760ms`；胶囊展开过渡延长至 `grid-template-columns 0.62s` / `opacity 0.38s (delay 0.14s)`；`dock-disc-arrive` `0.68s`、`dock-arrival-ring` `0.72s`。
- **真实唱片旋转光学**：
  - 旋转周期从 `11s` 调整为 `3.4s linear infinite`，默认 `animation-play-state: paused`，仅在 `.music-dock.is-playing` 时切换为 `running`（暂停即停留在当前角度）。
  - 保留实心深底圆盘基座（规避 iOS Safari 透明圆旋转变黑缺陷），叠加双叶各向异性高光扇面（`conic-gradient` 白/暖金反光）、密集同心唱片纹路（`repeating-radial-gradient`）、外圈偏心金色标点（`::before`）与带亮边方向的中心金色唱片标签环（`::after`）。
- **复验结果（Automated Verified）**：
  - `npm run typecheck`、`npx eslint src --max-warnings=0`、`npx vitest run tests/ui/landingStatItems.test.ts`（12/12）、`npm run build` 均通过（11.81s）。
  - `CheckUiConventions.py`（0/0/12/169）、`CheckArchGuardrails.py --quiet`、`CheckStructureTree.py --quiet`（1,077/1,077）均通过。
- **待真机 / 人工确认**：在桌面浏览器与 iOS Safari 实测放慢后的彗星轨迹节奏、展开流畅度及 3.4s 黑胶唱片启停旋转观感。

## 架构升级（2026-12-27：全站跨路由 / 跨标签常驻播放、自动切歌、地图顶栏停靠与 Toast 下移）

### 目标与设计

1. **轻量跨域桥接（零重依赖、零循环依赖）**：
   - 新增 [globalMusicBridge.ts](../../../frontend/src/domains/common/shell/globalMusicBridge.ts)（`domains/common/shell/`，仅依赖 `vue` 的 `reactive`），存放全局播放器状态镜像（`active`、`isPlaying`、`isLoading`、`trackId`、`trackTitleKey`、`progress`、`formattedCurrentTime`、`formattedTotalTime`、`currentSectionKey`、`launchOrigin`、`topBarMounted`）与动作注册表（`togglePlay` / `prevTrack` / `nextTrack` / `close`）。
   - `App.ts`、`TopBar.ts`、`Message.ts`、`LandingMusicDock.vue`、`globalMusicEngine.ts` 统一经此桥接通信，严守 `CheckDomainDeps` 单向依赖约束。
2. **全站常驻引擎与严守按需加载**：
   - 新增 [globalMusicEngine.ts](../../../frontend/src/app/composables/globalMusicEngine.ts)，仅在用户点击首屏「完整演奏」时动态 `import('./heroStatSequencerRuntime')`，未激活前零下载曲谱/合成器/悬浮播放器分片。
   - 引擎单例持有 `AudioContext`、iOS playback session 锚点与播放状态；`LandingHeroSection.vue` 通过 `persistGlobal: true` 接入并在挂载/卸载时 `attachHeroTarget` / `detachHeroTarget`，离开落地页时仅清视觉节拍、音频持续播放，返回落地页时六枚卡片立即重新同步起舞。
3. **曲终自动切下一首 + 切后台标签持续演奏**：
   - `heroStatSequencerRuntime.ts` 新增 `advanceToNextTrackAfterFinish()`：播放态到达曲目末尾后留 `550ms` 残响呼吸并自动切换下一首（`canon -> lawrence -> missYou -> canon`）；静音纯视觉预览仍维持本地循环。
   - 播放态 `document.visibilityState === 'hidden'` 时保持 `canRunSequencer() === true`，不静音、不停机，并将 lookahead 窗口从 `0.12s` 放宽至 `1.35s` 以对抗浏览器后台定时器节流（仅清视觉节拍）；静音态仍保持隐藏即停。
4. **地图页自适应停靠 & `Message.vue` 下移避让**：
   - `TopBar.vue` 在品牌标语与右侧操作按钮之间的空闲区预留 `#topbar-music-slot`；桌面宽屏（`>= 1120px`）下 `LandingMusicDock.vue` 自动 Teleport 至顶栏中央，切换为半透明白玻主题风格（适配绿/蓝双主题）。
   - 地图页窄屏 / 移动端（`< 1120px`）自动 Teleport 至 `body` 并默认收起为右下角坐标胶囊上方的 44px 旋转黑胶浮球（`bottom: max(76px, calc(env(safe-area-inset-bottom, 0px) + 70px))`），点击展开控制条。
   - 落地页 / 注册页等非地图页维持右下角白玻悬浮胶囊与 1250ms 彗星弧线发射轨迹，并新增关闭（`×`）按钮随时停止并收起宿主。
   - `Message.vue` 在 `globalMusicState.topBarMounted === true` 时为 `.message-host-top-center` 增加 `.is-below-topbar`，下移至 `top: 72px`（移动端 `68px`），避免遮挡顶栏与停靠播放器。
5. **代码组织约束**：
   - 抽离 [useMusicDockController.ts](../../../frontend/src/app/composables/useMusicDockController.ts) 保持 `LandingMusicDock.vue` 内联 `<script setup>` 远低于 150 行上限。
   - `TopBar.ts` 中 `onMounted` / `onBeforeUnmount` 以 `getCurrentInstance()` 保护，兼容 `viewFeatureBinding.test.ts` 的脱离 setup 实例化单测。

### 验收结果

#### Automated Verified（自动化验证已通过）

- **前端类型与代码规范**：
  - `npm run typecheck`（`vue-tsc --noEmit`）：通过（0 错误）
  - `npx eslint src --max-warnings=0`：通过（0 错误 / 0 警告）
- **单元测试**：
  - `npx vitest run tests/ui/landingStatItems.test.ts`：14/14 通过
  - 全量 `npx vitest run`：197 个测试文件 / 1,347 条测试全部通过
  - 覆盖范围：保留原有音色切换（7 档）全部能力、曲终自动切下一首（`canon -> lawrence`）、后台标签页播放态持续调度 / 静音态冻结、跨路由卸载 Hero 保持播放与重新挂载同步、关闭彻底停止与隐藏宿主、桌面宽屏停靠 `#topbar-music-slot` 与窄屏回退 `body`。
- **生产构建与按需分片**：
  - `npm run build`：通过（9.58s）
  - 入口闭包（14 chunks）新增的唯一分片为 `globalMusicBridge-BqjFJWyU.js`（518 B 原始字节），零重型音乐模块（曲谱 / 合成器 / 运行时 / 悬浮播放器）泄漏进入口闭包。
  - `LandingMusicDock-B8wXkK9s.js`（15,021 B）与 `LandingMusicDock-D68OFFsA.css`（16,890 B）独立异步分片按需加载。
- **8 项仓库静态门禁**：
  - `CheckStructureTree.py --quiet`：通过（1,082/1,082，漏登记 0，幽灵条目 0）
  - `CheckDocumentation.py --quiet`：通过（后端 205/205，TODO 46/46）
  - `CheckConfigRegistry.py -q`：通过
  - `CheckDomainDeps.py frontend/src`：通过（0 违规）
  - `CheckVueParadigm.py frontend/src`：通过（91/91）
  - `CheckUiConventions.py`：通过（`z-index` 0 / `<select>` 0 / 内联 `<svg>` 12 / 硬编码十六进制 169）
  - `CheckVersionConsistency.py`：通过（`V3.7.59`）
  - `CheckArchGuardrails.py --quiet`：通过（FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2；通过复用 `resetToTrack()` 将 `heroStatSequencerRuntime.ts` 控制在 ≤ 700 行）
- **包体积门禁对比（`CheckBundleBudget.py`，未修改 `Scripts/bundle-budget-baseline.json`）**：
  - `cesium_container_gzip_kb`：188.66 vs 基线 188.57 (+0.09)
  - `entry_js_gzip_kb`：24.10 vs 基线 23.89 (+0.21；较上轮 23.90 +0.20)
  - `entry_closure_gzip_kb`：87.59 vs 基线 86.65 (+0.94；较上轮 86.81 +0.78，来源为 `globalMusicBridge` 518 B + `App.ts` 异步宿主依赖表 + `TopBar/Message` 轻接线 + 词条)
  - `home_view_gzip_kb`：208.84 vs 基线 208.73 (+0.11)
  - `landing_view_gzip_kb`：21.85 vs 基线 19.79 (+2.06；较上轮 20.51 +1.34，含分支已暂存音色切换逻辑 + `globalMusicEngine.ts` 接入)
  - 决策：重型音频/播放器模块均保持独立按需加载，不改动共享基线 `Scripts/bundle-budget-baseline.json`。

#### Needs Real-Device / Manual Verification（待真机 / 人工确认）

- 桌面浏览器（Chrome / Edge）实测：首屏点击「完整演奏」触发 1250ms 彗星轨迹 → 进入 `/home` 地图页后自动嵌入 `TopBar` 中央空白区（绿/蓝双主题玻璃态对比度与音色下拉菜单向下展开无裁剪）→ 弹出通知 Toast 确认位于 `TopBar` 下方（72px）零遮挡 → 切到后台浏览器标签页确认音频连续不卡顿、曲终自动切下一首 → 点 `×` 彻底关闭与返回落地页重新开启。
- 窄屏 / iOS Safari 真机实测：地图页 `< 1120px` 自动收起为右下角坐标胶囊上方 44px 旋转黑胶浮球，展开控制条与音色弹窗不压住底部坐标胶囊与顶部搜索栏，Toast 下移至 68px，旋转黑胶圆盘无黑块异常。
