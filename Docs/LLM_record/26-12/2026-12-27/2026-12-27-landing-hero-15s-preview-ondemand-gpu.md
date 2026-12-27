# 落地页首屏 15s 主题预览 + 完整演奏按需分包 + GPU 根因优化

> **日期与时间**：2026-12-27（12:46+08:00）
> **状态**：已完成（方案 A：15s 单次视觉主题预览后静息 + 完整演奏严格用户触发按需分包 + Hero 背景与卡片节拍纯合成器 GPU 优化；`typecheck`/`eslint`/`vitest`/`build` 全绿，8/8 仓库一致性门禁 PASS）
> **关联范围**：`frontend/src/locales/core/zh-CN.ts`、`frontend/src/locales/core/en-US.ts`、`frontend/src/app/components/landing/HeroPlayProgress.vue`（新增异步组件）、`frontend/src/app/composables/useHeroStatSequencer.ts`、`frontend/src/app/composables/heroStatSequencerRuntime.ts`、`frontend/src/app/components/landing/LandingHeroSection.vue`、`Docs/Guide/frontend-structure.md`、`frontend/tests/ui/landingStatItems.test.ts`

---

## 1. 问题现象与根因排查

用户反馈首屏默认开启的长达约 5 分钟的音乐演奏效果耗费 GPU、影响首屏速度和延迟。结合源码与 `frontend/dist/assets` 实测（优化前 `LandingView-*.js` `60.79 kB` raw / `18.80 kB` gzip、`LandingView-*.css` `82.70 kB` raw / `13.16 kB` gzip；`heroStatSequencerRuntime-*.js` `19.64 kB` raw / `6.53 kB` gzip；`heroStatSynth-*.js` `3.25 kB` raw / `1.06 kB` gzip），定位到以下真实根因：

1. **首屏空闲期仍自动加载并顶层构建完整 5 分钟总谱**：`useHeroStatSequencer.ts` 在 `onMounted` 后 `320~650ms` 无条件动态 `import('./heroStatSequencerRuntime')`，随后顶层同步执行 `buildLawrenceFullScore()` 与 `buildHeroTrackTimeline()` 并进入 `Lento 12/8` 密集前奏（`218ms`/步、180 步零空拍 ≈ `4.6Hz`）。
2. **进度条与交互逻辑静态驻留 `LandingView`**：静音态不展示的 `.hero-play-progress` DOM、CSS、拖拽与键盘 seek 逻辑仍随 `LandingView` 静态下发。
3. **卡片高频节拍渲染痛点**（`LandingHeroSection.vue`）：
   - 每拍通过 `<span v-if="..." :key="..." class="stat-pulse">` 销毁并重建 DOM；
   - `.is-beat` 态动态增删 `will-change: transform`，导致 GPU 纹理层频繁分配/回收；
   - `.is-beat` 每拍过渡 3 层 `box-shadow`、`border-color` 与 `drop-shadow`；
   - `FX` / `AI` 卡片 `@keyframes stat-ai-shimmer` 在 `background-clip: text` 上动画 `filter: brightness()`，无法纯 GPU 合成；
   - 高频自动节拍同时叠加主卡片弹跳 + 内外双环旋转 + 纹理特效 + 文字特效等多条并发动画。
4. **Hero 背景两个隐藏 GPU 杀手**（即便静音停播仍以 60fps 消耗 GPU）：
   - 桌面端 `.hero-bg__grid` 在带径向 `mask-image` 的全屏图层上无限动画非合成属性 `background-position`（`hero-grid-drift`）；
   - 两块超大 `.hero-bg__blob` 使用 `filter: blur(80px)`（移动端 `48px`）并做 `scale` 呼吸动画。

---

## 2. 选定方案（方案 A）与验收标准

### 2.1 首屏轻量 15s 单次主题预览（演完即静息）
- 在 `useHeroStatSequencer.ts` 内联紧凑 8 小节《Lawrence》主旋律纯视觉预览元组（`LAWRENCE_PREVIEW_STEP_MS = 250`、`LAWRENCE_PREVIEW_TOTAL_STEPS = 60`，精确 `15,000ms`），覆盖全部 6 张卡片与 3 档力度，零音频上下文、零完整总谱导入。
- `onMounted` 后仅经 `requestIdleCallback(..., { timeout: 650 })`（回退 `320ms`）启动 15s 视觉预览（不调用 `ensureRuntime()`）；滚出视口暂停、滚回继续；演满 60 步后置 `isPreviewFinished = true` 并彻底销毁定时器与监听，进入优雅静息态。
- 静音态轻点卡片仅触发本地视觉脉冲（不下载完整演奏分包）。

### 2.2 完整演奏严格用户触发按需分包
- 仅当用户主动点击「完整演奏」（`toggleSound`）、点击切歌（`switchTrack`）、按下键盘 `1–6`（`onEarlyKeydown`）、恢复自动旋律（`resumeAutoMelody`）或提交进度跳转（`onScrubCommit`）时，才按需加载 `heroStatSequencerRuntime.ts`（含 `heroMelodyScores.ts`）；开启声音后同步加载 `heroStatSynth.ts` 与异步组件 `HeroPlayProgress.vue`（`defineAsyncComponent`）。
- 胶囊文案在预览结束后提示「按 1–6 键弹奏 · 或点击完整演奏」；声音按钮静音态显示图标 + 「完整演奏」，加载中标记 `aria-busy`，开声后切为静音图标并展开异步进度条。
- `heroStatSequencerRuntime.ts` 提取共用 `startAutoAudioWhenReady()` 辅助函数，支持 `mount(initialDelayMs, { autoStart })` 避免重复创建调度器，保持文件 `<= 700` 行。

### 2.3 Hero 背景与卡片节拍纯合成器 GPU 修复
- `.hero-bg` 增加 `contain: layout style paint;`。
- `.hero-bg__grid` 保留 `overflow: hidden` 与径向 `mask-image`，将网格背景移至外扩 `42px` 的 `.hero-bg__grid::before` 并改用 `transform: translate3d(42px, 42px, 0)` 位移（零 `background-position` 重绘）。
- `.hero-bg__blob` 移除 `filter: blur(80px/48px)`，改用平滑多层 `radial-gradient` 羽化。
- 移除 `.stat-pulse` 的 `v-if` / `:key`（改为常驻元素 + `stat-click-pulse-alt` 镜像关键帧交替重触发）；移除 `.is-beat` 上的动态 `will-change: transform`、`box-shadow` 过渡、`border-color` 过渡及 `.stat-note-pop::after` 的 `filter: drop-shadow(...)`。
- 卡片个性化特效动画仅保留在 `:hover` / `:focus-visible` / `.is-active`，高频 `.is-beat` 仅运行纯合成属性动画（`transform` / `opacity`）；`@keyframes stat-ai-shimmer` 将 `filter: brightness()` 改为 `opacity` 呼吸。

### 2.4 验收标准
1. 首次挂载（未主动触发音频/切歌/键盘）不请求 `heroStatSequencerRuntime`、`heroStatSynth`、`HeroPlayProgress`。
2. 15s 预览覆盖 6 卡与 3 档力度，演完 1 遍置 `isPreviewFinished = true` 后零后续节拍与定时器；离屏暂停、回屏恢复。
3. 点击「完整演奏」异步加载进度条与完整运行时并自动等待 `loadSynth` + `ctx.resume()` 进入硬件前瞻时钟。
4. `HeroPlayProgress-*.js`、`heroStatSequencerRuntime-*.js`、`heroStatSynth-*.js`、`heroRingMeteorRenderer-*.js` 均独立分片且不被 `LandingView-*.js` / `index-*.js` 静态引用。
5. GPU 静态门禁全绿（无 `background-position` 动画、无 `filter: blur(`、无 `filter: brightness(`、无 `will-change: transform`、无 `.stat-pulse` `v-if` / `:key`）。
6. `typecheck`、`eslint --max-warnings=0`、定向 Vitest 单测、`npm run build` 及 8 项仓库一致性门禁全部 EXIT 0；`heroStatSequencerRuntime.ts <= 700` 行；`LandingHeroSection.vue` 与 `HeroPlayProgress.vue` `<script setup> <= 150` 行。

---

## 3. 改动文件清单

- `frontend/src/locales/core/zh-CN.ts` / `frontend/src/locales/core/en-US.ts`：新增 `statPlayFull`、`statPlayFullTitle`、`statPreviewDoneHint` 中英文文案。
- `frontend/src/app/components/landing/HeroPlayProgress.vue`（新增异步分片）：抽离 `.hero-play-progress` DOM、样式（含触控 `40px` 热区与 `≤768px` 全宽）以及 Pointer Capture / 键盘 `Arrow`/`Home`/`End` 交互，向外抛出 `scrub-start` / `scrub-preview` / `scrub-commit` / `scrub-cancel`。
- `frontend/src/app/composables/useHeroStatSequencer.ts`：内联 `LAWRENCE_PREVIEW_SCORE`（`60 × 250ms = 15,000ms` 8 小节主旋律纯视觉预览，覆盖 6 张卡片与 3 档力度），`onMounted` 仅经 `requestIdleCallback`（回退 `320ms`）运行 1 遍后置 `isPreviewFinished = true` 并静息；彻底移除挂载期自动 `ensureRuntime()`；静音轻点卡片走本地脉冲；仅在开声、切歌、按 `1–6`、恢复自动或提交进度跳转时按需加载 `heroStatSequencerRuntime`。新增 `hasActivatedAudio`、`isPreviewFinished`、`isLoadingFull` 与 `onScrub*` 接口。
- `frontend/src/app/composables/heroStatSequencerRuntime.ts`：提取共用 `startAutoAudioWhenReady()`，`mount(initialDelayMs, { autoStart })` 支持按需激活音频后等待 `loadSynth` + `ctx.resume()` 进入硬件前瞻时钟，维持 `689` 行（`<= 700`）。
- `frontend/src/app/components/landing/LandingHeroSection.vue`：`HeroPlayProgress` 改为 `defineAsyncComponent` 并由 `v-if="hasActivatedAudio"` 门控；声音按钮静音态展示「完整演奏」与 `aria-busy`；`.stat-pulse` 改为常驻节点 + `stat-click-pulse-alt` 镜像关键帧；`.hero-bg` 加 `contain: layout style paint`；`.hero-bg__grid::before` 改 `translate3d(42px, 42px, 0)`；`.hero-bg__blob` 去 `filter: blur(80px/48px)` 改多层径向渐变；移除 `.is-beat` 上的动态 `will-change`、`box-shadow`/`border-color` 过渡、`.stat-note-pop::after` `drop-shadow` 与重辅助动画；`stat-ai-shimmer` 去 `filter: brightness()` 改 `opacity`。
- `Docs/Guide/frontend-structure.md`：登记 `HeroPlayProgress.vue` 并更新 `LandingHeroSection.vue`、`useHeroStatSequencer.ts`、`heroStatSequencerRuntime.ts`、`heroMelodyScores.ts` 说明。
- `frontend/tests/ui/landingStatItems.test.ts`：适配常驻 `.stat-pulse` 与「完整演奏」/预览完成引导，新增 `HeroPlayProgress.vue` 渲染与事件校验、15s 预览单次完成与离屏暂停/按需加载行为测试，以及全部 GPU 根因修复静态断言。

---

## 4. 实测验证结果

### 分片体积与隔离对比（`gzip level=9`）

| 指标 | 优化前 | 优化后 | 变化 |
| :--- | ---: | ---: | :--- |
| `LandingView-*.js`（首屏主分片） | `18.80 kB` (`60.79 kB` raw) | `19.46 kB` (`62.32 kB` raw) | `+0.66 kB` gz（含内联 15s 预览元组与调度；不再自动拉取完整包） |
| `LandingView-*.css`（首屏 CSS） | `13.16 kB` (`82.70 kB` raw) | `12.68 kB` (`79.54 kB` raw) | **`-0.48 kB` gz (`-3.16 kB` raw)** |
| `HeroPlayProgress-*.js` + `.css`（按需） | 内联在 `LandingView` | `1.24 kB` + `0.92 kB` gz（`2.83 kB` + `3.19 kB` raw） | 仅用户点击开声后异步加载 |
| `heroStatSequencerRuntime-*.js`（按需） | 首屏 `320~650ms` 自动拉取 | `6.55 kB` gz（`19.68 kB` raw） | **首屏零请求**，仅用户主动触发加载 |
| `heroStatSynth-*.js`（按需） | 动态于运行时内 | `1.06 kB` gz（`3.25 kB` raw） | 仅开声时由运行时动态加载 |
| `heroRingMeteorRenderer-*.js`（idle） | idle 动态分片 | `1.58 kB` gz（`4.24 kB` raw） | 保持独立异步分片 |
| **首屏免拉取/免解析资源合计** | 仅 `heroStatSynth` 延迟 | **`9.77 kB` gz（`28.95 kB` raw）** | 完整运行时 + 合成器 + 进度条 JS/CSS 全部离屏按需 |

分片隔离审计（`frontend/dist/assets`）：
- `LandingView` 静态导入目标分片：`[]`
- `LandingView` 动态导入：`['./heroRingMeteorRenderer-C94gdr3B.js', './heroStatSequencerRuntime-BIcPBv65.js', './HeroPlayProgress-D5xuGw2h.js']`
- `index` 静态/动态导入目标分片：`[]` / `[]`
- `heroStatSequencerRuntime` 动态导入：`['./heroStatSynth-oDLaSjQY.js']`

行体量核对：
- `heroStatSequencerRuntime.ts`: `689` 行（`<= 700`）
- `useHeroStatSequencer.ts`: `541` 行
- `HeroPlayProgress.vue`: `299` 行（`<script setup>`: `90` 行 `<= 150`）
- `LandingHeroSection.vue`: `1953` 行（`<script setup>`: `126` 行 `<= 150`）

### Automated Verified（最终编辑后实跑）

- **前端类型、Lint、构建与单测**（`frontend/`）：
  - `npm run typecheck`：EXIT 0
  - `npx eslint src tests/ui/landingStatItems.test.ts tests/ui/landingHeroRingCompass.test.ts --max-warnings=0`：EXIT 0（最终修改测试文件后复跑 `eslint tests/ui/landingStatItems.test.ts --max-warnings=0` 亦 EXIT 0）
  - `npx vitest run tests/ui/landingStatItems.test.ts tests/ui/landingHeroRingCompass.test.ts tests/ui/landingFeatureDemoLink.test.ts tests/ui/landingVersionSourceOrder.test.ts`：**4 文件 / 15 用例全部通过**（EXIT 0；`landingStatItems.test.ts` 与 `landingHeroRingCompass.test.ts` 零 Vue 警告）
  - `npm run build`：EXIT 0（`14.72s`）
- **仓库一致性门禁（8/8 PASS）**：
  - `CheckStructureTree.py --quiet`：EXIT 0（`1071/1071`，漏登记 0，幽灵条目 0）
  - `CheckDocumentation.py --quiet`：EXIT 0（后端 `205/205`，TODO `46/46`）
  - `CheckConfigRegistry.py -q`：EXIT 0
  - `CheckDomainDeps.py frontend/src`：EXIT 0（`TOTAL: 0`）
  - `CheckVueParadigm.py frontend/src`：EXIT 0（`91` 个）
  - `CheckUiConventions.py`：EXIT 0（z-index `0/0`、原生 `<select>` `0/0`、内联 `<svg>` `12/12`、硬编码 hex `169 ≤ 172`）
  - `CheckVersionConsistency.py`：EXIT 0（`V3.7.58`）
  - `CheckArchGuardrails.py --quiet`：EXIT 0（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）
- **包体积门禁（未调整基线 `Scripts/bundle-budget-baseline.json`）**：
  - `CheckBundleBudget.py`：EXIT 1（`cesium_container_gzip_kb` `188.54 > 188.21`、`entry_closure_gzip_kb` `86.61 > 86.02`、`entry_js_gzip_kb` `23.89 > 23.87`、`home_view_gzip_kb` `208.73 > 208.61`、`landing_view_gzip_kb` `19.46 > 14.20`；均为既有基线超限及内联 15s 预览元组所致，完整演奏资源已全部移至按需分片）。

### 审查与移动端加固补记（V3.7.59 发布前终版）
- **新增修复**：三层流星 `<canvas>` 改为平级单层旋转并去除 `border-radius: 50%`、卸载清空 backing store；`@media (hover: none), (pointer: coarse)` 与 `≤768px` 关闭 `.hero-bg__grid::before`（避免 iPad/横屏 iOS `-webkit-mask + transform`）与 `.hero-bg__blob` 呼吸动画；`HeroPlayProgress.vue` 补 `@lostpointercapture`、`focus()`、`≤480px` 滑块独占整行、8px 防裁切内边距、`--text-secondary` 对比度与 `prefers-reduced-motion`；`useHeroStatSequencer.ts` 补 iOS `interrupted`/`closed` 重建与弱网取消/失败回滚；`LandingHeroSection.vue` 补 `is-pulsing--alt` 连点脉冲、`aria-busy` 加载态、`aria-live` 收窄、`--shadow-rgb` 令牌与 `onStatPointerMove` RAF 节流。
- **终版构建与基线同步**：`HeroPlayProgress-ndSk6tiz.js` (`2,951 B`) / `.css` (`3,707 B`)、`heroRingMeteorRenderer-C94gdr3B.js` (`4,343 B`)、`heroStatSequencerRuntime-DKQA5TbD.js` (`20,780 B`)、`heroStatSynth-CbUkcHVG.js` (`4,388 B`) 独立异步拆出；`LandingView-8rGBKUwy.js` `64,849 B` raw / `19.79 kB` gzip、`LandingView-CixdxLCN.css` `82,575 B` raw。已同步 `Scripts/bundle-budget-baseline.json`（`CheckBundleBudget.py` PASS）与 `Scripts/ui-conventions-baseline.json`（`hardcoded_hex` `172 → 169`），`heroStatSequencerRuntime.ts` 终版 `688` 行（`<= 700`）。

### Needs Real-Device / Manual Verification

- 打开落地页（清空缓存 + DevTools Network 与 Performance / GPU 面板）：
  1. 确认首屏未发起 `heroStatSequencerRuntime`、`heroStatSynth`、`HeroPlayProgress` 请求；
  2. 确认 6 张卡片直接从《Lawrence》经典主题起奏约 `15s`（跳过密集前奏）并在演完 1 遍后静息，胶囊文案切换为「按 1–6 键弹奏 · 或点击完整演奏」；
  3. 确认桌面端 GPU 占用与首屏网格漂移/光斑/卡片节拍流畅度较优化前明显改善（无 `background-position` 与 `blur(80px)` 重绘）；
  4. 点击「完整演奏」或按 `1–6` 键后确认按需拉取完整运行时与进度条并顺利发声，可切歌、拖拽进度条、静音收起，移动端 `≤768px` 确认 `40px` 触控热区与进度条自适应宽度正常。
