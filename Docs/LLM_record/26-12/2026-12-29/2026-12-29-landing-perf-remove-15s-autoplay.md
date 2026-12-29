# 落地页首屏性能优化与移除 15s 自动预览

- **日期**：2026-12-29
- **范围**：`LandingView` 及其子区块、`useHeroStatSequencer`、`useGlobalMusicEngine`、`useHeroRingMeteors`、`heroRingMeteorRenderer`、`useLandingObservers`
- **背景**：用户反馈 `LandingView` 首屏加载较慢、交互卡顿、操作不流畅，要求关闭首屏自动播放/移除 15s 自动预览逻辑，改为严格由用户主动触发，并排查同步可优化的性能瓶颈。

## 根因分析

1. **15s 自动纯视觉预览持续扰动主线程与合成器**：
   - `useHeroStatSequencer.ts` 在 `onMounted` 时经 `requestIdleCallback` / `setTimeout(320)` 启动 60 步 × 250ms = 15s 的 `LAWRENCE_PREVIEW_SCORE` 自动节拍循环。
   - 期间每拍都会新建/替换 `djBeatMap` 响应式对象并调度多组 `setTimeout`，触发 6 个统计圆盘的 `stat-dj-tap*` / `stat-click-pulse*` / `stat-note-pop` 动画重排与合成，叠加首屏入场动画与字体渲染，前 15s 明显增加主线程与 GPU 压力。
2. **Hero 背景整层 9s Ken Burns 缩放**：
   - `.hero-bg` 对包含网格、同心环、3 个流星 Canvas、多个光斑的 10+ 动效图层整体执行 `animation: hero-kenburns 9s ease-out 1 both`，导致首屏前 9 秒持续重建/重合成整块大尺寸纹理。
3. **流星 Canvas Backing Store 偏大且绘制介入过早**：
   - `heroRingMeteorRenderer.ts` 桌面端 DPR 上限为 `2`，`maxBacking` 高达 `1536 / 1152 / 768`，显存与绘制像素面积较大；`useHeroRingMeteors.ts` 的 `requestIdleCallback` 超时仅 `120ms`，易抢占首屏绘制与 hydration 时段。
4. **CTA 区块大面积高斯模糊与离屏旋转**：
   - `LandingCtaSection.vue` 的 `.cta-bg__blob` 使用 `filter: blur(70px)`（实时模糊开销高），且 `.cta-bg__ring--outer / --inner` 在首屏离屏状态下仍持续旋转，缺少 `IntersectionObserver` 暂停控制与 `contain: layout style paint`。
5. **Features 区块常驻 `will-change` 与非首屏预览图未懒加载**：
   - `LandingFeaturesSection.vue` 的 `.features-reveal .feature-card` 常驻 `will-change: transform, opacity`，强制提前提升大量合成层。
   - `preview-540.webp` 未设置 `loading="lazy"`。
6. **首屏以下区块缺少 `content-visibility: auto`**：
   - `LandingFeaturesSection`、`LandingTechSection`、`LandingOssSection`、`LandingCtaSection`、`LandingFooter` 在首屏渲染时均参与完整布局与绘制。
7. **吸顶导航栏滚动毛玻璃过重**：
   - `LandingNavbar.vue` `.navbar.is-scrolled` 使用 `backdrop-filter: saturate(1.5) blur(14px)`，在滚动时（尤其是移动/触控端）每帧回读背景帧缓冲开销明显。
8. **`statDisplay` 计数动画存在冗余响应式赋值**：
   - `useLandingObservers.ts` 的 `rollStatsToFinal` 每帧无条件替换 `deps.statDisplay.value` 数组，即使四舍五入结果未变化也触发 Vue patch。

## 改造方案

1. **移除 15s 自动预览（严格用户主动触发）**：
   - `frontend/src/app/composables/useHeroStatSequencer.ts`：删除 `LAWRENCE_PREVIEW_SCORE` / `LAWRENCE_PREVIEW_STEP_MS` / `LAWRENCE_PREVIEW_TOTAL_STEPS` / `isPreviewFinished` 与全部自动预览定时器、可见性重播逻辑。保留按需 `ensureRuntime`、点击圆盘本地脉冲、触控端选中态切换、`1–6` 键按需接管、开关音与切歌入口。
   - `frontend/src/domains/common/music/composables/useGlobalMusicEngine.ts`：移除 `stopPreview`、`isPreviewFinished`，关闭播放器后保持干净静息态，不再自动恢复预览。
   - `frontend/src/app/components/landing/LandingHeroSection.vue`：移除 `isPreviewFinished` 解构；闲置提示固定显示 `landing.statPreviewDoneHint`（「按 1–6 键弹奏 · 或点击完整演奏」/ 英文对应文案），避免改动既有 i18n key 契约。
2. **GPU / 合成器 / Canvas / 滚动性能优化**：
   - `LandingHeroSection.vue`：移除 `@keyframes hero-kenburns` 与 `.hero-bg` 的 9s 缩放动画。
   - `heroRingMeteorRenderer.ts`：桌面与移动端 DPR 统一封顶 `1.5`，`maxBacking` 下调至 `1024 / 768 / 512`。
   - `useHeroRingMeteors.ts`：`requestIdleCallback` timeout 由 `120` 放宽至 `400`。
   - `LandingCtaSection.vue`：用柔和 `radial-gradient` 替代 `filter: blur(70px)`，增加 `contain: layout style paint`，通过 `IntersectionObserver` 在离屏时暂停 `.cta-bg__ring` 动画，并增加 `content-visibility: auto; contain-intrinsic-size: auto 420px;`。
   - `LandingFeaturesSection.vue`：移除 `.features-reveal .feature-card` 常驻 `will-change: transform, opacity`，`feature-hero-preview__img` 统一 `loading="lazy"`，增加 `content-visibility: auto; contain-intrinsic-size: auto 1200px;`。
   - `LandingTechSection.vue` / `LandingOssSection.vue` / `LandingFooter.vue`：增加 `content-visibility: auto` 与对应 `contain-intrinsic-size`（`auto 720px` / `auto 640px` / `auto 260px`）。
   - `LandingNavbar.vue`：`.navbar.is-scrolled` 调整为 `backdrop-filter: blur(8px)`，并在 `@media (hover: none), (pointer: coarse)` 下关闭毛玻璃回退为高不透明度浅底 `rgba(252, 253, 252, 0.94)`。
   - `useLandingObservers.ts`：`rollStatsToFinal` 仅在四舍五入值变化时写入 `deps.statDisplay.value`。
3. **测试更新**：
   - 更新 `frontend/tests/ui/landingStatItems.test.ts` 以匹配“无 15s 自动预览、严格用户主动触发”的新契约，并保留全部完整运行时、曲谱、进度条与悬浮播放器用例。

## 验收标准

- 首屏挂载后无 `LAWRENCE_PREVIEW_*` 定时节拍、`djBeatMap` 保持空对象、`runtime` 不自动加载；仅在用户主动交互（点击声音/切歌/键盘 1–6/拖拽进度）时按需触发。
- 点击圆盘在未加载完整运行时时触发本地视觉脉冲，触控端切换 `activeStatKey` 且不拉取完整分包。
- `closeGlobalMusic()` 彻底释放 runtime 并恢复静息状态，不重启自动节拍。
- 相关单测、`typecheck`、`eslint --max-warnings=0` 及仓库一致性门禁全部通过。

## 验证结果

### Automated Verified
- **Frontend 类型与 Lint**：
  - `npm run typecheck` (`vue-tsc --noEmit`): 退出码 `0`
  - `npx eslint src --max-warnings=0`: 退出码 `0`
- **Landing 单元测试**（`npx vitest run tests/ui/landingStatItems.test.ts tests/ui/landingHeroRingCompass.test.ts tests/ui/landingFeatureDemoLink.test.ts tests/ui/landingVersionSourceOrder.test.ts`）：
  - `4 passed (4)`，`32 passed (32)`，退出码 `0`
- **仓库一致性门禁**：
  - `python Scripts/CheckStructureTree.py --quiet`: `0`（漏登记 0 · 幽灵条目 0）
  - `python Scripts/CheckDocumentation.py --quiet`: `0`
  - `python Scripts/CheckConfigRegistry.py -q`: `0`
  - `python Scripts/CheckDomainDeps.py frontend/src`: `0`
  - `python Scripts/CheckVueParadigm.py frontend/src`: `0`（92 个范式化组件全部通过）
  - `python Scripts/CheckUiConventions.py`: `0`（基线无新增）
  - `python Scripts/CheckVersionConsistency.py`: `0`（V3.7.61）
  - `python Scripts/CheckArchGuardrails.py --quiet`: `0`（FE SCC=0 · BE SCC=0 · inlineVue>150=0）

### Needs Real-Device / Manual Verification
- 实机桌面端与低端移动端首屏加载耗时、滚动帧率与触控操作流畅度体感对比。
- 用户手动点击「完整演奏」/切歌/按键盘 `1–6` 键触发琴音与全局播放器状态同步。
- CTA 区块滚入/滚出视口时背景环动画启停与径向渐变视觉效果确认。
- 吸顶导航栏在桌面端 `blur(8px)` 与触控端纯色半透明背景下的观感确认。
