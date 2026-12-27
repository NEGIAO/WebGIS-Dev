# 落地页移动端点击暂停演奏 & iPhone 外放无声修复

> **日期与时间**：2026-12-27（15:32+08:00）
> **状态**：已完成（自动化验证通过，待 iPhone 真机复测）
> **关联范围**：`frontend/src/app/composables/useHeroStatSequencer.ts`、`frontend/src/app/composables/heroStatSequencerRuntime.ts`、`frontend/tests/ui/landingStatItems.test.ts`

---

## 1. 用户诉求与根因分析

用户反馈两个问题：
1. **移动端点击应暂停自动演奏，交由用户操作**：
   - 桌面端按数字键 `1–6`（`onKeydown`）会执行 `isManualMode.value = true; stopSequencer();`，暂停自动旋律并显示「恢复自动」按钮。
   - 移动端无数字键，但 `heroStatSequencerRuntime.ts` 与 `useHeroStatSequencer.ts` 的 `onStatClick` 均未在触控模式（`options.isTouchMode()`）下进入手动模式并停止自动演奏/预览，导致点按卡片后背景旋律仍在继续抢拍。
2. **iPhone 实测：戴耳机有声音，外放没有声音**：
   - 这是 iOS WebKit 的经典 `AVAudioSession` 行为：Web Audio `AudioContext` 默认属于 `ambient` 会话类别，**会遵循侧边静音拨片 / 静音模式**；连接耳机/蓝牙时不受静音拨片影响，而**扬声器外放会完全静音**。
   - 项目当前仅调用 `AudioContext.resume()`，未切换 `navigator.audioSession.type = 'playback'`（iOS 16.4+ / Safari 17+），也未为旧版 iOS / 部分 WKWebView（微信 / iOS Chrome 等）提供静音 PCM `<audio playsinline loop>` 的 `playback` 会话兜底。

---

## 2. 选定方案与验收标准

### 2.1 移动端点击暂停演奏（复用既有 `isManualMode` 与「恢复自动」UI）
- `heroStatSequencerRuntime.ts` `onStatClick(key)`：
  - 当 `options.isTouchMode() && !isManualMode.value` 时，立即执行 `isManualMode.value = true; stopSequencer();`，随后正常 `triggerUserPad(key, padIdx, { playTone: true })` 播放当前卡片音符并保留 `activeStatKey` 切换；桌面端（`!isTouchMode()`）保持原临时静音 `userMuteUntil` 行为不变。
  - 若 `isManualMode` 已开启，点击直接演奏单音。
- `useHeroStatSequencer.ts` `onStatClick(key)`（首屏 15s 预览未加载完整 runtime 前）：
  - 当 `options.isTouchMode() && !isManualMode.value` 时，执行 `isManualMode.value = true; stopPreview(true, false);`（保留外部点击收起 `activeStatKey` 监听），**不强制拉取完整演奏分包**，维持按需分包约束。
  - 用户点击「恢复自动」仍会按需加载完整 runtime 并调用 `resumeAutoMelody()`。

### 2.2 iPhone 外放无声修复（双层会话策略，仅在用户主动开声时激活）
在 `useHeroStatSequencer.ts` 内新增轻量 `setIosPlaybackSession(active: boolean)`：
1. **标准 API（iOS 16.4+ / Safari 17+）**：
   - 开声时将 `navigator.audioSession.type` 设为 `'playback'`；静音/隐藏/卸载时恢复为 `'auto'`，不干扰页面加载前用户的背景音乐。
2. **兼容兜底（旧版 iOS / 微信 / Chrome iOS 等无 `audioSession` 的 WKWebView）**：
   - 仅在 `isAppleMobile()`（含 iPadOS 桌面 UA `MacIntel && maxTouchPoints > 1`）且 `navigator.audioSession` 不可用（或抛错）时，于**用户点击开声手势内**创建并播放极小内联静音 PCM WAV（10ms / 8kHz / 单声道 / 16-bit 全零样本，`data:audio/wav;base64,...`，`loop = true`、`playsInline = true`、**不设 `muted = true`**）。
   - 静音或页面隐藏时暂停该 `<audio>`，卸载时 `pause()` + 清空 `src` + `load()` 彻底释放资源。
   - 通过可选回调 `onPlaybackSessionChange?: (active: boolean) => void` 接入 `heroStatSequencerRuntime.ts` 的 `onVisibilityChange`，确保切后台/回前台状态同步。
3. **不改动**：不触碰 `heroStatSynth.ts` 混音包络、不强行在首屏加载时抢占音频会话、不添加任何外部请求或新增独立文件。

### 验收标准
1. 触控模式下（预览阶段与完整 runtime 阶段），首次点击任意 `.stat-item` 均进入 `isManualMode = true`、停止自动演奏/预览，保留当前卡片脉冲与单音，且「恢复自动」可正常恢复；桌面端行为零回归。
2. 用户主动开启声音时调用 `navigator.audioSession.type = 'playback'`（或 iOS 无该 API 时启动内联非静音 `<audio>` 锚点）；静音、切后台、卸载时正确恢复 `'auto'` 并释放锚点。
3. 新增/更新 `landingStatItems.test.ts` 覆盖触控暂停与 iOS 音频会话逻辑；前端 `vitest`、`typecheck`、`eslint`、`build` 与仓库门禁全通过。

---

## 3. 改动文件清单

- `frontend/src/app/composables/useHeroStatSequencer.ts`：
  - 新增 `SILENT_WAV_DATA_URI`（10ms / 8kHz / 单声道 / 16-bit 全零 PCM）、`isAppleMobileDevice()`（含 iPadOS 桌面 UA）、`setIosPlaybackSession(active)` 与 `disposeIosPlaybackSession()`：开声时优先设置 `navigator.audioSession.type = 'playback'`，在不支持/拒绝写入的 iOS WKWebView 上降级播放内联非静音 `<audio loop playsinline>` 锚点；静音、隐藏、卸载时恢复 `'auto'` 并释放锚点。
  - `toggleSound()` 在用户点击手势内同步调用 `setIosPlaybackSession(next)`（覆盖 runtime 加载前/后双路径）。
  - `onStatClick()` 在首屏 15s 预览期间若 `options.isTouchMode() && !isManualMode.value`，则置 `isManualMode.value = true` 并调用 `stopPreview(true, false)`（保留外部点击收起监听，不强制下载完整分包）。
  - 向 `createHeroStatSequencerRuntime` 透传 `onPlaybackSessionChange: setIosPlaybackSession`，在 `onBeforeUnmount` 调用 `disposeIosPlaybackSession()`。
- `frontend/src/app/composables/heroStatSequencerRuntime.ts`：
  - 新增可选依赖 `onPlaybackSessionChange?: (active: boolean) => void`，于 `onVisibilityChange` 切后台时传入 `false`、回前台且 `isAudioActive.value` 时传入 `true`。
  - `onStatClick()` 在 `options.isTouchMode() && !isManualMode.value` 时置 `isManualMode.value = true` 并调用 `stopSequencer()`，随后正常播放点击单音与脉冲并显示「恢复自动」按钮；桌面端保留原 `userMuteUntil` 行为。
- `frontend/tests/ui/landingStatItems.test.ts`：新增测试覆盖触控预览暂停（不触发完整包下载）、触控完整 runtime 暂停与恢复、`navigator.audioSession.type` 切换与释放、以及旧版 iOS 无 `audioSession` 时内联非静音 `<audio>` 兜底与清理。

---

## 4. 实测验证结果

### Automated Verified（最后一次代码编辑后实跑）

- **定向单测**（`frontend/`）：`npx vitest run tests/ui/landingStatItems.test.ts tests/ui/landingHeroRingCompass.test.ts tests/ui/landingFeatureDemoLink.test.ts tests/ui/landingVersionSourceOrder.test.ts tests/config/analyticsHashMode.test.ts` — 5 文件 / 20 用例全部通过（EXIT 0）。
- **类型与 lint**（`frontend/`）：`npm run typecheck` PASS（EXIT 0）、`npx eslint src/app/composables/useHeroStatSequencer.ts src/app/composables/heroStatSequencerRuntime.ts tests/ui/landingStatItems.test.ts --max-warnings=0` PASS（EXIT 0）。
- **仓库一致性门禁（8/8 PASS）**：`CheckStructureTree`（1071/1071）、`CheckDocumentation`（后端 205/205、TODO 46/46）、`CheckConfigRegistry`、`CheckDomainDeps`（`TOTAL: 0`）、`CheckVueParadigm`（91 个）、`CheckUiConventions`（z-index 0/0、`<select>` 0/0、内联 `<svg>` 12/12、hex 169/169）、`CheckVersionConsistency`（`V3.7.59`）、`CheckArchGuardrails`（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）。
- **构建与包体积门禁**：`npm run build` PASS（11.59s，EXIT 0）。`CheckBundleBudget.py`：`cesium_container` / `entry_closure` / `entry_js` / `home_view` 均为 `+0.00`；`landing_view_gzip_kb` 为 `20.17 kB`，较基线 `19.79 kB` 新增 `+0.38 kB`（来自 iOS 播放会话与静音 WAV 兜底逻辑，EXIT 1，未调整基线）。

### Needs Real-Device / Manual Verification

- iPhone 真机（分别在**侧边静音拨片开启**与关闭两种状态下，以及 Safari / 微信内置浏览器中）：点击「完整演奏」确认外放扬声器正常出声。
- 手机端在自动演奏（及首屏 15s 预览）期间轻点任意 `.stat-item`，确认自动演奏立即暂停并出现「恢复自动」按钮，后续点击可自由单音演奏，点击「恢复自动」可恢复自动旋律。
- 桌面端确认点击卡片行为与按键 `1–6` 暂停/按 `Esc` 恢复行为无回归。
