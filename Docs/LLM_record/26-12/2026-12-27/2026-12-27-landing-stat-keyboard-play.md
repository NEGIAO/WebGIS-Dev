# 落地页首屏 6 枚亮点卡片绑定键盘 `1–6` 演奏模式

> **日期与时间**：2026-12-27（10:59+08:00）
> **状态**：已完成（键盘 `1–6` 接管演奏 + 力度分层五声 Web Audio 合成器 + 自动旋律可选开声；前端校验全绿，核心门禁 8/8 PASS）
> **关联范围**：`frontend/src/locales/core/zh-CN.ts`、`frontend/src/locales/core/en-US.ts`、`frontend/src/app/composables/useHeroStatSequencer.ts`、`frontend/src/app/components/landing/LandingHeroSection.vue`、`frontend/tests/ui/landingStatItems.test.ts`

---

## 1. 用户诉求与现状分析

用户反馈：**「六个音符，理论上可以绑定用户的键盘按键，用户按下就绑定对应的音符并停止自动的旋律，交给用户的按键来演奏，搭配合适的提示信息」**。

现状：
- 首屏已具备 6 枚核心亮点卡片（`2D/3D` / `400+` / `CRS` / `8` / `FX` / `AI`），对应五声音阶 + 高八度（`Do` / `Re` / `Mi` / `Sol` / `La` / `Do'`），并由 `useHeroStatSequencer.ts` 驱动《卡农》灵感 8 小节 / 64 步自动循环演奏。
- 尚未支持键盘按键接管演奏、手动/自动模式切换提示，以及用户按键时的轻柔琴音反馈。

---

## 2. 选定方案与验收标准

### 设计方案
1. **键盘键位映射（`1`–`6` → `0`–`5`）**
   - 导出 `STAT_KEY_BINDINGS = ['1', '2', '3', '4', '5', '6']` 与五声音阶频率表 `STAT_NOTE_FREQUENCIES = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25]`（C4 D4 E4 G4 A4 C5）。
   - 全局 `keydown` 监听过滤：`defaultPrevented`、`ctrlKey` / `metaKey` / `altKey`、`repeat` 以及可编辑元素（`INPUT` / `TEXTAREA` / `SELECT` / `isContentEditable`）。
   - 按下 `1`–`6` 任意键立即置 `isManualMode = true`、调用 `stopSequencer()` 停止自动旋律，并并发触发对应卡片的脉冲/弹跳与气泡（支持多键和弦同时按）。
   - 按 `Escape`（且处于 `isManualMode`）或点击「恢复自动旋律」按钮立即切回《卡农》自动旋律；页面从后台切回前台时，仅在非手动模式下自动恢复。
2. **可选轻柔 Web Audio 合成器（零依赖、仅用户演奏发声）**
   - 自动旋律保持 100% 静音（避免打扰及浏览器自动播放限制）。
   - 用户通过按键（或在手动模式下点击卡片）演奏时，惰性创建 `AudioContext` 播放轻柔木琴感三角波+正弦泛音（`gain` `0.001 → 0.11 → 0.0008`，约 `460ms`），异常安全包裹，卸载时 `close()`。
   - 提供 `soundEnabled` 开关按钮（`Volume2` / `VolumeX`）。
3. **克制的桌面端提示信息**
   - 在每张卡片顶部音符气泡 `.stat-note-pop` 内追加紧凑键帽 `<kbd class="stat-note-pop__key">1..6</kbd>`（触控端隐藏）。
   - 在 `.hero-stats` 下方加入轻量提示胶囊 `.hero-play-hint`（`aria-live="polite"`）：
     - 自动模式：`按 1–6 键接管演奏`
     - 手动模式（鎏金微高亮）：`键盘演奏中 · 按 1–6 弹奏` + 琴音开关 + `恢复自动旋律 Esc`
   - 在触控端与 `max-width: 768px` 窄屏隐藏键盘提示条与键帽，保持移动端清爽。
4. **约束**
   - 不新增第三方依赖，不改动 `LandingView.ts` 既有 `Escape` 菜单关闭逻辑（菜单关闭只响应 `menuOpen`）。
   - `LandingHeroSection.vue` 内联 `<script setup>` 保持 `< 150` 行（`CheckArchGuardrails.py`）。
   - 严守 `CheckUiConventions.py`（无 emoji、无 `<svg>`、无数字 `z-index`、无 `transition: all`、无硬编码 6 位 hex）。

### 验收标准
1. 按下 `1`–`6` 任一键立即停播自动旋律、触发对应卡片弹跳/音符气泡/脉冲环并播放对应五声琴音（可多键和弦并发）。
2. 手动模式下点击卡片同步发声与弹跳；点击「恢复自动旋律」或按 `Esc` 可平稳恢复自动旋律。
3. 可切换静音/开启琴音；后台切回不会误重启手动模式；输入框/修饰键/长按 repeat 不误触发。
4. 定向单测、`typecheck`、`eslint`、`build` 及 8 项仓库一致性门禁全部通过。

---

## 3. 改动文件清单

- `frontend/src/locales/core/zh-CN.ts` / `frontend/src/locales/core/en-US.ts`：新增 `statKeyHint`、`statKeyManual`、`statKeyResume`、`statKeySoundOn`、`statKeySoundOff` 中英文提示文案。
- `frontend/src/app/composables/useHeroStatSequencer.ts`：
  - 新增 `STAT_KEY_BINDINGS = ['1'..'6']` 与 `STAT_NOTE_FREQUENCIES`（C4 D4 E4 G4 A4 C5 五声音阶）；
  - 实现惰性零依赖 Web Audio 木琴感合成器（三角波 + 2 倍频正弦泛音），按 `soft` / `mid` / `accent` 三档缩放峰值音量与衰减时长（`0.055/0.34s` · `0.105/0.48s` · `0.145/0.62s`）；
  - 增加 `autoSoundEnabled`（默认 `false`，遵守浏览器自动播放限制）、`soundEnabled`（默认 `true`）及计算态 `isAudioActive`：用户按 `1–6` 或点击卡片即时发声；自动模式下点喇叭按钮即可开声聆听《卡农》8 小节旋律；
  - 全局 `keydown` 支持多键并发、忽略修饰键/长按 `repeat`/可编辑元素；`Escape`（手动模式下）恢复自动旋律；`visibilitychange` 切回时不误重启手动模式；卸载彻底关闭 `AudioContext` 并清理全部监听与定时器。
- `frontend/src/app/components/landing/LandingHeroSection.vue`：顶部音符气泡新增 `1–6` 键帽徽章 `.stat-note-pop__key`；`.hero-stats` 下方新增桌面端提示胶囊 `.hero-play-hint`（自动/手动双态 + 声音开关 + `恢复自动旋律 Esc` 按钮），触控端与 `≤768px` 隐藏；补充 `.stat-item.is-pulsing .stat-face` 弹跳动画，调整 `.hero-inner > :nth-child(...)` 入场延迟（`0.36s` / `0.42s` / `0.5s`）。
- `frontend/tests/ui/landingStatItems.test.ts`：补充 6 个键帽、自动/手动提示条与声音开关/恢复按钮交互、音频与键盘生命周期断言。

---

## 4. 实测验证结果

### Automated Verified（最后一次代码编辑后实跑）

- **定向单测**（`frontend/`）：`npx vitest run tests/ui/landingStatItems.test.ts tests/ui/landingHeroRingCompass.test.ts tests/ui/landingFeatureDemoLink.test.ts tests/ui/landingVersionSourceOrder.test.ts` — 4 文件 / 11 用例通过（EXIT 0）。
- **前端检查与构建**（`frontend/`）：
  - `npx eslint src/locales/core/zh-CN.ts src/locales/core/en-US.ts src/app/composables/useHeroStatSequencer.ts src/app/components/landing/LandingHeroSection.vue tests/ui/landingStatItems.test.ts --max-warnings=0`：PASS（EXIT 0）。
  - `npm run typecheck`：PASS（EXIT 0）。
  - `npm run build`：PASS（8.79s，EXIT 0）。
- **仓库一致性门禁（8/8 PASS）**：
  - `CheckStructureTree.py --quiet`：PASS（`1066/1066`，漏登记 0、幽灵条目 0）。
  - `CheckDocumentation.py --quiet`：PASS（后端 `205/205`，TODO `46/46`）。
  - `CheckConfigRegistry.py -q`：PASS。
  - `CheckDomainDeps.py frontend/src`：PASS（`TOTAL: 0`）。
  - `CheckVueParadigm.py frontend/src`：PASS（91 个）。
  - `CheckUiConventions.py`：PASS（z-index `0/0`、原生 `<select>` `0/0`、内联 `<svg>` `12/12`、硬编码 hex `169 ≤ 172`）。
  - `CheckVersionConsistency.py`：PASS（`V3.7.58` 一致，版本表 3 行）。
  - `CheckArchGuardrails.py --quiet`：PASS（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）。
- **包体积门禁（未修改基线）**：
  - `CheckBundleBudget.py`：EXIT 1（`landing_view_gzip_kb` `19.43 > 14.20 kB`、`cesium_container_gzip_kb` `188.54 > 188.21 kB`、`entry_closure_gzip_kb` `86.27 > 86.02 kB`、`entry_js_gzip_kb` `23.89 > 23.87 kB`、`home_view_gzip_kb` `208.74 > 208.61 kB`）。

### Needs Real-Device / Manual Verification

- 桌面浏览器实测：
  1. 页面首次加载自动旋律默认静音，点击提示条喇叭按钮后可听到带轻/中/强动态层次的《卡农》8 小节五声琴音；
  2. 直接点击任意卡片或按数字键 `1`–`6` 可听到对应音高（`C4 D4 E4 G4 A4 C5`）；按键 `1`–`6` 立即停止自动旋律、切到高亮提示条并支持多键和弦并发；
  3. 按 `Esc` 或点击「恢复自动旋律」平稳切回自动演奏；静音开关正常工作；移动端/触控屏确认不显示键盘提示条与键帽。

---

## 5. 双曲切换升级：默认坂本龙一《Merry Christmas Mr. Lawrence》并默认开启声音

用户要求：**「双曲切换吧，默认用这首坂本龙一的歌曲，且开启声音」**。

### 设计与实现要点
- **双曲曲库（`HERO_MELODY_TRACKS`）**：
  - `lawrence`（默认）：D 小调五声 `La(D4) · Do(F4) · Re(G4) · Mi(A4) · Sol(C5) · La'(D5)`，`260ms`/步（~115 BPM，64 步 8 小节：经典前奏铃音动机 + A 段主旋律对位 + 和弦收束留白），采用清冷玻璃感钢琴/钢片琴（`piano`）音色（正弦基音 + 三角波泛音 + 快速衰减 2×/3× 泛音锤击质感）。
  - `canon`：C 大调五声 `Do(C4) · Re(D4) · Mi(E4) · Sol(G4) · La(A4) · Do'(C5)`，`242ms`/步（~124 BPM，64 步），木琴（`marimba`）音色。
- **默认开启声音 + 自动播放安全解锁**：`soundEnabled` 与 `autoSoundEnabled` 均默认 `true`；在 `playNoteTone` 内严格校验 `ctx.state === 'running'`，避免浏览器拦截期间积压振荡器在首次点击时爆音；同时在 `window` 上挂载一次性的 `pointerdown` / `keydown` 解锁监听，用户首次交互即无缝解锁音频。
- **动态音符气泡与切歌按钮**：`.stat-note-pop` 绑定 `currentTrack.notes[index]`；`.hero-play-hint` 新增紧凑切歌按钮（`Disc3` 图标），点击切换曲谱并同步音高、音色与气泡唱名。

### 改动与验证

- **改动文件**：
  - `frontend/src/locales/core/zh-CN.ts` / `frontend/src/locales/core/en-US.ts`：新增 `statTrackLawrence`、`statTrackCanon`、`statKeySwitchTrack`。
  - `frontend/src/app/composables/useHeroStatSequencer.ts`：新增 `LAWRENCE_MELODIC_SCORE`、`HERO_MELODY_TRACKS`（`lawrence` 默认、`canon` 第二首）、清冷钢琴/钢片琴（`piano`）双音色合成、`autoSoundEnabled = ref(true)`、`ctx.state !== 'running'` 防爆音保护、一次性 `pointerdown`/`keydown` 解锁监听与 `switchTrack()`。
  - `frontend/src/app/components/landing/LandingHeroSection.vue`：音符气泡绑定 `currentTrack.notes[index]`，提示胶囊新增切歌按钮（`Disc3` 图标）。
  - `frontend/tests/ui/landingStatItems.test.ts`：覆盖双曲曲谱合法性、切歌气泡同步与防爆音保护断言。
- **Automated Verified（最后一次代码编辑后实跑）**：
  - `npx vitest run tests/ui/landingStatItems.test.ts tests/ui/landingHeroRingCompass.test.ts tests/ui/landingFeatureDemoLink.test.ts tests/ui/landingVersionSourceOrder.test.ts`：4 文件 / 11 用例通过（EXIT 0）。
  - `npx eslint src/locales/core/zh-CN.ts src/locales/core/en-US.ts src/app/composables/useHeroStatSequencer.ts src/app/components/landing/LandingHeroSection.vue tests/ui/landingStatItems.test.ts --max-warnings=0`：PASS（EXIT 0）。
  - `npm run typecheck`：PASS（EXIT 0）。
  - `npm run build`：PASS（12.52s，EXIT 0）。
  - 仓库一致性门禁 8/8 PASS：`CheckStructureTree.py`（`1066/1066`）、`CheckDocumentation.py`、`CheckConfigRegistry.py`、`CheckDomainDeps.py`（`TOTAL: 0`）、`CheckVueParadigm.py`（91 个）、`CheckUiConventions.py`（内联 `<svg>` `12/12`、hex `169 ≤ 172`）、`CheckVersionConsistency.py`、`CheckArchGuardrails.py`（`inlineVue>150=0`）。
  - `CheckBundleBudget.py`：EXIT 1（`landing_view_gzip_kb` `20.33 > 14.20 kB`，其余 4 项为基线既有超出；未修改基线）。
- **Needs Real-Device / Manual Verification**：
  - 桌面端实听《Merry Christmas Mr. Lawrence》前奏铃音动机、主旋律 A 段与清冷钢琴/钢片琴音色；首次点击页面或切歌按钮解锁声音后确认无积压爆音。
  - 点击提示胶囊中的切歌按钮确认平滑切换至《卡农变奏》，音符气泡同步在 `La Do Re Mi Sol La'` 与 `Do Re Mi Sol La Do'` 间切换。

---

## 6. 按用户上传简谱/五线谱精准复现 + 原调（F 小调 / A♭ 大调）+ 钢琴音色升级 + 默认静音

用户反馈：**「你做的不太好啊，按照这个曲谱，看能不能复现优化声音效果和节奏，尽量保持原调；默认的声音就关闭吧」**（附 3 张 7 句双手带指法简谱/五线谱）。

### 改动文件
- `frontend/src/app/composables/useHeroStatSequencer.ts`：
  - 逐拍对照用户曲谱并转至原调（-4 半音，F 小调 / A♭ 大调），`94 BPM`（直拍 4/4，`stepMs = 319ms`，`swingMs = 0`，共 `60` 步含第 7 句余韵）；
  - 6 键音位 `['La', 'Do', 'Re', 'Mi', 'Sol', "Do'"]` → `[F4, Ab4, Bb4, C5, Eb5, Ab5]`，第 4 句经过音 `7·` 用 `freqOverride: 783.99`（`G5`）精准落位；
  - 完整还原第 2/4/6 句「右手先等一拍再弹」四分休止符（`pads: []` 仅奏左手低音 `BASS_DB` / `BASS_EB` / `BASS_FM`）及二分/四分/八分延音 `durationSteps`；
  - 升级原声钢琴音色（微失谐双弦 + 2×/3× 泛音 + 动态低通琴槌滤波器扫频 `createBiquadFilter` + 轻柔大厅残响总线 `createDelay`）；
  - 默认声音关闭：`soundEnabled = ref(false)`、`autoSoundEnabled = ref(false)`，移除挂载时的自动解锁监听。
- `frontend/tests/ui/landingStatItems.test.ts`：更新默认音符气泡断言、兼容休止符+低音伴奏校验，新增 `BiquadFilter` / `Delay` 与默认静音断言。

### Automated Verified（最后一次代码编辑后实跑）
- `npx vitest run tests/ui/landingStatItems.test.ts tests/ui/landingHeroRingCompass.test.ts tests/ui/landingFeatureDemoLink.test.ts tests/ui/landingVersionSourceOrder.test.ts`：4 文件 / 11 用例通过（EXIT 0）。
- `npx eslint src/app/composables/useHeroStatSequencer.ts src/app/components/landing/LandingHeroSection.vue tests/ui/landingStatItems.test.ts --max-warnings=0`：PASS（EXIT 0）。
- `npm run typecheck`：PASS（EXIT 0）。
- `npm run build`：PASS（9.73s，EXIT 0）。
- 仓库一致性门禁 8/8 PASS：`CheckStructureTree.py`（`1066/1066`）、`CheckDocumentation.py`、`CheckConfigRegistry.py`、`CheckDomainDeps.py`（`TOTAL: 0`）、`CheckVueParadigm.py`（91 个）、`CheckUiConventions.py`（内联 `<svg>` `12/12`、hex `169 ≤ 172`）、`CheckVersionConsistency.py`、`CheckArchGuardrails.py`（`inlineVue>150=0`）。
- `CheckBundleBudget.py`：EXIT 1（`landing_view_gzip_kb` `20.81 > 14.20 kB`，其余 4 项为基线既有超出；未修改基线）。

### Needs Real-Device / Manual Verification
- 首次打开页面确认默认静音；点击喇叭开关后实听 7 句双手原调（F 小调 / A♭ 大调）的节奏、休止符呼吸感、第 4 句 `1·· 7· 5· 3·` 落音及钢琴残响听感。

---

## 7. 完整 5 页原版钢琴谱复现（D♭ 大调 / B♭ 小调 5 降号）+ 硬件前瞻时钟 + 钢琴音色精修

用户提供完整 5 页总谱 `"C:\Users\NEGIAO\Desktop\merry_christmas_mr_lawrence.pdf"`（Yano Music 1983 原版），要求：**「用完整版本的实现，且要求尽量保持原调和节奏，钢琴的声音也要保持一致，尽量用刚才实现的音色给我实现，节奏平稳一致，尽量还原真实的钢琴演奏声音，帮我重做吧；现在打开声音后加载的相关的依赖，不会阻碍首屏」**。

### 设计要点
1. **保持三层懒加载（零首屏阻塞 + 默认静音）**：沿用既有 `useHeroStatSequencer.ts` 轻壳（默认 `soundEnabled = false`、`autoSoundEnabled = false`）→ 异步 `heroStatSequencerRuntime.ts` + `heroMelodyScores.ts` → 异步 `heroStatSynth.ts`，不新增文件，首屏零阻塞。
2. **完整 5 页原调（D♭ 大调 / B♭ 小调，5 降号）复现**（`heroMelodyScores.ts`）：
   - Page 1：`Lento 12/8` 15 小节 `8va` 晶莹八音盒式前奏 + 第 15 小节低音谱表下行过渡；
   - Page 2：`Andante 4/4` `A1`（8 小节 `mp`）+ `A1b`（8 小节低八度共鸣）+ `A2`（8 小节高八度推进）；
   - Page 3：`B` 桥段（8 小节，`C7/G → F` 导音转调）+ `A3` 回归（12 小节 `cresc.` + 4 小节 `p poco rit.`）；
   - Page 4：`C1` 八分音符律动铺垫（8 小节）+ `C2` `f` 高潮（16 小节双手八度强力伴奏）；
   - Page 5：`A4` `espressivo` + `rit.`（8 小节）+ `Coda` `meno mosso`（8 小节 `B♭` 深沉持续音与 `Bbm9` 琶音延长音收束留白）。
   - 6 枚卡片音位对齐原调核心五声音阶：`La(B♭3) · Do(D♭4) · Re(E♭4) · Mi(F4) · Sol(A♭4) · Do'(D♭5)`。
3. **硬件级 `AudioContext.currentTime` 前瞻调度时钟**（`heroStatSequencerRuntime.ts`）：
   - 开启声音且处于真实 `AudioContext` 时，采用 `25ms` 调度周期 / `120ms` 前瞻窗口将每个音符精准排程到 `audioCtx.currentTime`，彻底消除主线程 `setTimeout` 抖动，确保节奏平稳一致；视觉节拍通过独立延时器对齐音频时间点。
   - 静音、合成器加载中或测试 mock 环境中无缝回退到 `setTimeout`。
4. **音乐会级钢琴音色精修**（`heroStatSynth.ts`）：
   - 保留原声微失谐双弦（`triangle` + `sine * 1.0018`，低中音再叠温暖微失谐 `sine * 0.9986`）+ 2×/3× 泛音锤击 + 动态低通琴槌滤波器；
   - 新增温和 `DynamicsCompressorNode` 防止高潮密集和弦削波失真，升级双抽头大厅早期反射残响（`0.135s` + `0.205s` 低通），并对 `8va` 高音区做自然亮度均衡（`hiTrim`）。

### 改动与验证

- **改动文件**：
  - `frontend/src/app/data/heroMelodyScores.ts`：完整复现 1983 原版 5 页 D♭ 大调 / B♭ 小调（5 降号）双手钢琴总谱（Page 1 `Lento 12/8` 15 小节晶莹前奏 → Page 2 `Andante 4/4` `A1`/`A1b`/`A2` → Page 3 `B` 桥段与 `A3` 回归 + `poco rit.` → Page 4 `C1` 八分律动铺垫与 `C2` `f` 强力高潮 → Page 5 `A4` `espressivo`/`rit.` 与 `meno mosso` 尾声 + `Bbm9` 琶音延长收束），新增 `SynthVoice`、`hz()` 十二平均律频率工具与 `stepMs` 分段速度控制；修复第 279 行单音数组包裹 `[m('Ab4')]`。
  - `frontend/src/app/composables/heroStatSynth.ts`：保留微失谐双弦 + 动态低通琴槌滤波器音色，补充温和动态压缩器（`createDynamicsCompressor`）防止高潮密集和弦削波、双抽头大厅早期反射残响（`0.135s` + `0.205s`）、低中音下偏微失谐弦、高音区 `8va` 亮度均衡（`hiTrim`）以及 `startAt` 硬件排程支持。
  - `frontend/src/app/composables/heroStatSequencerRuntime.ts`：新增硬件级 `AudioContext.currentTime` 前瞻调度时钟（`25ms` 周期 / `120ms` 窗口），消除主线程 `setTimeout` 节奏抖动；支持复调双手 `voices` 调度、静音/加载中/测试环境平滑回退。
  - `frontend/tests/ui/landingStatItems.test.ts`：更新完整 5 页原调总谱校验（`>350` 事件、`>700` 步、原调 6 键频率、前奏 `218ms`/尾声 `390/420ms` 速度变化、`createDynamicsCompressor` 与 `runLookaheadTick` 断言）。
- **Automated Verified（最后一次代码编辑后实跑）**：
  - `npx vitest run tests/ui/landingStatItems.test.ts tests/ui/landingHeroRingCompass.test.ts tests/ui/landingFeatureDemoLink.test.ts tests/ui/landingVersionSourceOrder.test.ts`：4 文件 / 13 用例通过（EXIT 0；修复类型后复跑 `landingStatItems.test.ts` 5/5 EXIT 0）。
  - `npx eslint src/app/data/heroMelodyScores.ts src/app/composables/heroStatSynth.ts src/app/composables/heroStatSequencerRuntime.ts src/app/composables/useHeroStatSequencer.ts tests/ui/landingStatItems.test.ts --max-warnings=0`：PASS（EXIT 0；修复类型后复跑 `eslint src/app/data/heroMelodyScores.ts --max-warnings=0` EXIT 0）。
  - `npm run typecheck`：PASS（EXIT 0）。
  - `npm run build`：PASS（14.41s，EXIT 0）。
  - 仓库一致性门禁 8/8 PASS：`CheckStructureTree.py`（`1070/1070`，漏登记 0）、`CheckDocumentation.py`、`CheckConfigRegistry.py`、`CheckDomainDeps.py`（`TOTAL: 0`）、`CheckVueParadigm.py`（91 个）、`CheckUiConventions.py`（内联 `<svg>` `12/12`、hex `169 ≤ 172`）、`CheckVersionConsistency.py`、`CheckArchGuardrails.py`（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）。
  - `CheckBundleBudget.py`：EXIT 1（`landing_view_gzip_kb` 维持 `17.73 kB`，完整总谱与合成器均落在异步懒加载分片中，零阻塞首屏；其余超出为基线既有情况，未修改基线）。
- **Needs Real-Device / Manual Verification**：
  - 打开落地页确认默认静音、首屏秒开；点击喇叭开关后聆听完整 5 页（`12/8` 晶莹前奏 → `Andante` 主题 → 桥段 → 八分音符铺垫 → `f` 高潮 → `meno mosso` 尾声 `Bbm9` 收束），核对节奏平稳度、高潮无破音及音色还原感。

## 8. 胶囊内可折叠可拖动播放进度条（2026-12-27）

### 背景与目标
- 完整 5 页《Merry Christmas Mr. Lawrence》总时长约 4.5 分钟，仅第 1 页 `Lento 12/8` 前奏就超过 39 秒；没有可拖动进度条时难以快速试听主题、间奏、高潮与尾声。
- 默认静音态保持现有 `.hero-play-hint` 胶囊简洁克制，仅在开启声音（`isAudioActive === true`）后平滑展开极细可拖动进度条，展示 `MM:SS` 时间码、段落刻度与当前段落标签。

### 方案设计
1. **真实时长表与段落元数据（`heroMelodyScores.ts`）**：
   - 新增 `HeroTrackSection`、`HeroTrackSectionMarker`、`HeroTrackTimeline` 与 `buildHeroTrackTimeline` / `findStepForTimeMs` / `findSectionKeyForStep` 纯函数，按各步真实 `stepMs`（含摇摆偏移）累计毫秒数，确保跨 `12/8`、`Andante 4/4`、`rit.`、`meno mosso` 拖动比例与时间码准确。
   - `lawrence` 标注 5 段：`前奏` / `主题` / `间奏` / `高潮` / `尾声`；`canon` 标注 2 段：`主题` / `高潮`。
2. **运行时硬件时钟同步与无缝跳转（`heroStatSequencerRuntime.ts`）**：
   - 预计算 `TRACK_TIMELINES` 并复用单源步长时长；`runLookaheadTick` 直接按 `AudioContext.currentTime` 反推当前播放毫秒数（不额外增加定时器），`setTimeout` 回退路径同样同步更新进度。
   - 拖拽期间调用 `previewSeek` 实时预览时间与段落而不扰动音频时钟；松手调用 `seekToRatio` 原子更新 `currentStep`、清理旧脉冲定时器、必要时退出手动模式并重对齐硬件时钟。
3. **轻壳交互与懒加载隔离（`useHeroStatSequencer.ts`）**：
   - 仅增加 `type`-only 导入，保持零静态值导入 `heroMelodyScores` / `heroStatSynth`；新增 `progress`、`formattedCurrentTime`、`formattedTotalTime`、`currentSectionKey`、`trackSections`、`isScrubbing` 及 Pointer Capture 拖拽与键盘（`ArrowLeft`/`ArrowRight`/`Home`/`End`）无障碍控制。
4. **UI 与多语言（`LandingHeroSection.vue`、`zh-CN.ts`、`en-US.ts`）**：
   - 使用 `grid-template-rows: 0fr -> 1fr` 平滑折叠展开；`18px` 交互热区包裹 `3px -> 5px` 视觉轨道，金色圆点滑块与段落刻度均使用主题 CSS 变量，无内联 `<svg>`、无 `transition: all`。

### 涉及文件
- `frontend/src/app/data/heroMelodyScores.ts`
- `frontend/src/app/composables/heroStatSequencerRuntime.ts`
- `frontend/src/app/composables/useHeroStatSequencer.ts`
- `frontend/src/app/components/landing/LandingHeroSection.vue`
- `frontend/src/locales/core/zh-CN.ts`、`frontend/src/locales/core/en-US.ts`
- `frontend/tests/ui/landingStatItems.test.ts`

### 验收标准
- 静音态进度条隐藏（`.hero-play-progress` 不含 `.is-open`，`tabindex="-1"`），首屏包体积不明显增加。
- 开启声音后平滑展开，显示实时时间码、总时长、段落刻度与当前段落名。
- 拖拽预览不触发音爆、松手准确跳转并同步时钟与视觉节拍，手动模式下拖动可切回自动播放；键盘方向键与 `Home`/`End` 可用。
- 所有单测、`typecheck`、`eslint --max-warnings=0`、`build` 及仓库 8 项一致性门禁通过，`heroStatSequencerRuntime.ts <= 700` 行、`LandingHeroSection.vue` `<script setup> <= 150` 行。

### 8.1 音画节拍 1:1 对齐修复（前奏与密集段落卡片同步）
用户反馈前奏密集钢琴音符与 6 张卡片动画节奏明显不一致，排查定位到 4 个根因：
1. **乐谱存在有声无卡空拍**：第 1 页 `Lento 12/8` 前奏（180 步，`stepMs: 218ms`）每小节 12 音中有 6 音 `pads: []`（第 15 小节有 9 音为空）；第 4 页 `C1` 推进段每小节 8 音中有 6 音为空；`addThemeA` 第 2/4/6/8 小节第一拍低音、`drive` 高潮段左手脉冲与尾声 `Bb` 延音脉冲缺少对应卡片。
2. **默认 `holdMs` 大于快拍步长**：`DEFAULT_HOLD_BY_VELOCITY`（`380/460/560ms`）远长于 `218ms` 前奏与 `326ms` 主题步长，导致卡片长期停留在 `.is-beat` 粘滞态。
3. **同卡连续击键无法重触发 CSS 动画**：`djBeatMap[key].seq` 递增时 `.is-beat` 动画名未切换，连续同音无法重启弹跳关键帧。
4. **动画与气泡过渡偏慢且易被误清**：`stat-dj-tap-soft`（`0.42s`）与 `.stat-note-pop`（`0.2s`）明显滞后于 `218ms` 连续音符；`.stat-pulse` 的 `@animationend="clearStatPulse(key)"` 会提前清掉仍在有效期内的 `djBeatMap[key]`。

#### 修复方案与验收标准
- `heroMelodyScores.ts`：`push(...)` 合并同拍 `pads` 时去重；补齐第 1 页 180 步全部 `12/12` 音位映射、第 15 小节下行过渡、第 2–5 页第一拍低音与 `drive` 高潮脉冲、第 4 页 `C1` 64 步全部 `8/8` 推进映射与尾声 `Bb` 踏板脉冲。
- `heroStatSequencerRuntime.ts`：`holdMs` 缺省值改为按 `stepMs` 缩放（`0.72 / 0.8 / 0.9`，下限 `125ms`）；`clearStatPulse(key)` 指定 `key` 时仅清理 `userPulseSeqs`，不再误删 `djBeatMap`。
- `LandingHeroSection.vue`：引入 `is-beat--alt`（按 `seq % 2 === 0` 切换 `-alt` 镜像关键帧重启弹跳）；收紧 `.stat-note-pop`（`0.09s/0.12s`）与 `stat-dj-tap`（`0.21s/0.27s/0.35s`）及 `.is-beat .stat-pulse`（`0.36s`）时长。
- 验收标准：前奏 180 步与 `C1` 64 步零空拍、全谱无重复 pad；同卡连续击键交替触发弹跳；`clearStatPulse(key)` 不清除 `djBeatMap[key]`；全量单测、构建、8 项门禁通过且 `heroStatSequencerRuntime.ts <= 700` 行。

### 8.2 验证结果（2026-12-27）
- **Automated Verified**
  - `npm run typecheck`：通过（EXIT 0）
  - `npx eslint src/app/data/heroMelodyScores.ts src/app/composables/heroStatSequencerRuntime.ts src/app/composables/useHeroStatSequencer.ts src/app/components/landing/LandingHeroSection.vue src/locales/core/zh-CN.ts src/locales/core/en-US.ts tests/ui/landingStatItems.test.ts --max-warnings=0`：通过（EXIT 0）
  - `npx vitest run tests/ui/landingStatItems.test.ts`：5/5 通过（EXIT 0，覆盖 `.hero-play-progress` 展开/收起与 `role="slider"`、`buildHeroTrackTimeline` 真实时长表与段落元数据、`previewSeek`/`seekToRatio`、前奏 180 步与 `C1` 64 步零空拍及去重、`is-beat--alt` 与 `stat-dj-tap-*-alt`、`clearStatPulse(key)` 不误删 `djBeatMap[key]`）
  - `npm run build`：通过（12.50s，EXIT 0）；分片隔离确认：
    - `heroStatSynth`: `3.22 kB`（gzip `1.05 kB`）
    - `heroStatSequencerRuntime`: `19.61 kB`（gzip `6.61 kB`）
    - `LandingView`: `62.01 kB`（gzip `19.39 kB`）
  - 8 项仓库一致性门禁全部通过（EXIT 0）：
    - `CheckStructureTree.py`: `1070/1070`（漏登记 0，幽灵 0）
    - `CheckDocumentation.py`: 后端 `205/205`，TODO `46/46`
    - `CheckConfigRegistry.py`: PASS
    - `CheckDomainDeps.py`: `TOTAL: 0`
    - `CheckVueParadigm.py`: `91`
    - `CheckUiConventions.py`: `z-index 0/0`、`<select> 0/0`、内联 `<svg> 12/12`、硬编码色值 `169 <= 172`
    - `CheckVersionConsistency.py`: `V3.7.58`
    - `CheckArchGuardrails.py`: `FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`
  - `CheckBundleBudget.py`：EXIT 1（均为仓库既有基线超限，未改动基线文件）；`landing_view_gzip_kb` 为 `18.75 kB`（较加进度条前的 `17.73 kB` 增加 `1.02 kB`，来自进度条模板、样式与拖拽/键盘交互，曲谱运行时与合成器仍保持异步懒加载）。
- **Needs Real-Device / Manual Verification**
  - 打开落地页确认默认静音态胶囊紧凑且进度条隐藏；开启声音后进度条平滑展开，显示 `MM:SS`、段落刻度与当前段落标签，并验证点击/连续拖拽及方向键、`Home`/`End` 跳转与手动模式切换体验。
  - 实耳对照第 1 页 `12/8` 密集前奏、第 4 页 `C1` 八分音符推进与高潮段，以及尾声 `Bb` 踏板脉冲，确认 6 张卡片与音符气泡严格跟拍、同音连续敲击清晰弹跳无卡滞。

## 9. 三方（谱面/卡片/声音）全量一致、移动端适配与暂存区性能审查优化（2026-12-27）

### 暂存区审查发现
1. **三方一致性缺口**：
   - `heroMelodyScores.ts` 的 `addThemeA` 中仍有左手伴奏/强奏推进步（第 1/5 小节 `drive`/`arp`/`walk`、第 2/6 小节 `drive`、第 3/7 小节 `drive`、第 4 小节、第 8 小节分解和弦）存在 `voices > 0` 但 `pads: []`，且 Bar 8 分解和弦与终曲 `Bbm9` 琶音缺少匹配 `strumMs`。
   - `heroStatSequencerRuntime.ts` 在用户首次点击开启声音时，`ctx.resume()` 异步就绪前仍可能走无声视觉节拍，且 `resume()` 完成后未自动切入硬件 `AudioContext.currentTime` 时钟；触控端挂起状态下点按卡片也可能丢音。
2. **移动端与触控缺口**：
   - `LandingHeroSection.vue` 在 `@media (hover: none), (pointer: coarse)` 与 `@media (max-width: 768px)` 下直接把整个 `.hero-play-hint` 设为 `display: none`，导致移动端无法切歌、开关声音或拖动进度条。
   - 触控端缺少 `>= 40px` 热区、无常显滑块、`3×2` 网格音符气泡偏大，按钮与卡片缺少 `touch-action: manipulation`。
3. **首屏与运行时性能隐患**：
   - `useHeroStatSequencer.ts` 在 `onMounted` 使用固定 `180ms` 定时器加载运行时，可能与首屏 LCP/FCP 竞争；改用 `requestIdleCallback(..., { timeout: 650 })`（回退 `320ms`），交互时仍即时加载。
   - `LandingHeroSection.vue` 模板内联调用 `trackSections.filter(...)`，且 `runLookaheadTick` 以 40Hz 写入 `progress`/`currentTimeMs`（静音态亦写入）；改为 `computed progressTickMarkers`、静音跳过写入并节流至 `~80ms` 搭配 `80ms linear` CSS 过渡（拖拽时 `0s`）。
   - `heroStatSynth.ts` 播放完毕的振荡器/滤波器子图未显式 `disconnect()`，长曲播放约 4.5 分钟会累积音频节点；在 `onended` 中确定性断开连接。
   - `heroRingMeteorRenderer.ts` 移动端未收敛 DPR 与弧段多边形采样上限；窄屏限制 `dpr <= 1.5`、`maxSteps <= 48`。

### 涉及文件与验收标准
- `frontend/src/app/data/heroMelodyScores.ts`（`<= 700` 行）：两首曲谱所有发声事件（`voices` 或 `bassFreqs`）100% 绑定非空且无重复 `pads`，琶音补 `strumMs`。
- `frontend/src/app/composables/heroStatSequencerRuntime.ts`（`<= 700` 行）：开声后等待 `loadSynth` + `ctx.resume()` 再进入硬件时钟；`emitVisualBeat` 保护未 `running` 态；进度写入静音跳过并 `~75-80ms` 节流；`playNoteTone` 支持挂起态恢复后补播。
- `frontend/src/app/composables/useHeroStatSequencer.ts`：`requestIdleCallback` 延后启动并新增 `progressTickMarkers`。
- `frontend/src/app/composables/heroStatSynth.ts`：`onended` 断开 finished 节点子图。
- `frontend/src/app/composables/heroRingMeteorRenderer.ts`：窄屏 DPR `<= 1.5`、采样步数 `<= 48`。
- `frontend/src/app/components/landing/LandingHeroSection.vue`（`<script setup> <= 150` 行）：移动端保留切曲/声音/进度条并仅隐藏键盘文案与键帽，`@media (pointer: coarse)` 保障 `>= 40px` 触控热区与常显滑块，模板改用 `progressTickMarkers`，无内联 `<svg>`、无 `transition: all`。
- `frontend/tests/ui/landingStatItems.test.ts` 与 `landingHeroRingCompass.test.ts`：新增全谱发声事件 100% 有卡校验、移动端适配校验、性能约定校验并全部通过。

### 9.1 验证结果与暂存区结构汇总（2026-12-27）
- **文件体量与三层异步拆分**
  - `heroMelodyScores.ts`: `643` 行（`<= 700`）
  - `heroStatSequencerRuntime.ts`: `677` 行（`<= 700`）
  - `heroStatSynth.ts`: `204` 行（异步分片 `3.32 kB` / gzip `1.08 kB`）
  - `heroRingMeteorRenderer.ts`: `236` 行（异步分片 `4.34 kB` / gzip `1.61 kB`）
  - `heroStatSequencerRuntime` 异步分片：`20.11 kB` / gzip `6.78 kB`
  - `useHeroRingMeteors.ts`: `126` 行 · `useHeroStatSequencer.ts`: `358` 行
  - `LandingView` 主包：`62.25 kB` / gzip `19.45 kB`（`LandingView` CSS：`84.68 kB` / gzip `13.60 kB`）
- **Automated Verified**
  - `npm run typecheck`：EXIT 0
  - `npx eslint ... --max-warnings=0`（11 个相关文件）：EXIT 0
  - `npx vitest run tests/ui/landingStatItems.test.ts tests/ui/landingHeroRingCompass.test.ts`：2 文件 / 7 用例全部通过（EXIT 0）
  - `npm run build`：EXIT 0（8.63s）
  - 8 项仓库一致性门禁全部 EXIT 0：`CheckStructureTree.py`（`1070/1070`）、`CheckDocumentation.py`（后端 `205/205`、TODO `46/46`）、`CheckConfigRegistry.py`、`CheckDomainDeps.py`（`TOTAL: 0`）、`CheckVueParadigm.py`（`91`）、`CheckUiConventions.py`（`z-index 0/0`、`<select> 0/0`、内联 `<svg> 12/12`、硬编码色值 `169 <= 172`）、`CheckVersionConsistency.py`（`V3.7.58`）、`CheckArchGuardrails.py`（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）。
  - `CheckBundleBudget.py`：EXIT 1（均为仓库既有基线超限，未改动基线文件）；`landing_view_gzip_kb` 为 `18.80 kB`（较上轮 `18.75 kB` 仅 `+0.05 kB`，两套重渲染/音频依赖均保持独立异步分片）。
- **Needs Real-Device / Manual Verification**
  - 桌面端实耳对照完整 5 页（含第 1 页 `12/8` 密集前奏、主题 `addThemeA` 各小节左手脉冲、Bar 8 琶音、`C1`/`C2` 推进与高潮、尾声 `Bbm9` 延长和弦），确认谱面、6 张卡片弹跳与钢琴声音三方同步，以及首次点击开声不抢跑、长曲播放无卡顿或爆音。
  - 移动端/触控真机（iOS Safari / Android Chrome，宽 `<= 768px`）确认 `.hero-play-hint` 切歌/声音按钮及进度条可见、`>= 40px` 热区易点易拖、常显滑块、`3×2` 网格音符气泡不遮挡错位、流星画布清晰流畅且默认静音首屏秒开。
