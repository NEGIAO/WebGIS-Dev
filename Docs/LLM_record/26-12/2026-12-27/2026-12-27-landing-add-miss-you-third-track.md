# 落地页新增第三首切换曲目：《我好想你（节选）》

> **日期与时间**：2026-12-27（17:27+08:00）
> **状态**：已完成（自动化验证与 8/8 门禁全部通过，待真机试听决定是否保留）
> **关联范围**：`frontend/src/app/data/missYouPianoScore.ts`（新增）、`frontend/src/app/data/heroMelodyScores.ts`、`frontend/src/locales/core/zh-CN.ts`、`frontend/src/locales/core/en-US.ts`、`frontend/tests/ui/landingStatItems.test.ts`、`Docs/Guide/frontend-structure.md`

---

## 1. 用户诉求与识谱规格

用户上传吴青峰《我好想你》17 小节简谱截图（`1 = A`、`4/4`、`♩ = 76`），要求加入作为落地页可切换的**第三首歌曲**，试听效果后再决定是否保留。

经 2×/4× 放大核对全部 4 行谱面（M1–M4 / M5–M8 / M9–M13 / M14–M17），确认每小节拍数严格等于 `4.0` 拍，锚定 `1 = A3`（MIDI 57）：
- **M1–M4**：前奏单音主题（`Dmaj7 → E/C# → F#m` 渐升双音），保留全部跨拍/跨小节延音线（`⌒`）。
- **M5–M8**：前奏八度加厚（`3̇+3̈`、`6̇+6̈`、`5̇+5̈`、`2̇+2̈`、`4̇+4̈`），左手八分音符分解和弦，含 M6 末尾 `[D2, D3]` 下行过渡与 M8 `#1`（A#3）。
- **M9–M12**：三行谱伴奏过渡（`Dmaj7 → E/D → E/C# → F#m/F#7` 含 M12 `#1`）。
- **M13–M17**：主歌「开了灯 眼前的模样 / 偌大的房 / 寂寞的床 / 关了灯 全都一个」完整旋律、切分连音与三行谱柱式伴奏；M17 末 `6̇` 开口延音线附加 8 步（半小节）轻微渐慢余音收束，总计 `280` 步（约 `55s`）。

---

## 2. 选定方案与验收标准

1. **独立新增 `frontend/src/app/data/missYouPianoScore.ts`**：复用已精修的清透三角钢琴引擎（`timbre: 'piano'`，零改动 `heroStatSynth.ts` 与前两首曲谱），实现 16 分音符网格（`stepMs = 197`）完整复调构建器、换小节抬踏板裁剪、微错落触键、主歌突出层次与 6 轨音区映射（`midiToPad`）。
2. **`frontend/src/app/data/heroMelodyScores.ts`**：扩展 `HeroTrackId` 支持 `'missYou'`，在 `HERO_MELODY_TRACKS` 末尾追加第 3 首（默认曲目与前两首顺序不变），保持文件 `< 700` 行架构上限。
3. **双语曲名**：`zh-CN` 新增 `statTrackMissYou: '我好想你（节选）'`；`en-US` 新增 `statTrackMissYou: 'I Miss You (Excerpt)'`。
4. **单测与结构树同步**：更新 `landingStatItems.test.ts` 中 `HERO_MELODY_TRACKS` 长度断言并补充第 3 首关键音高/时值校验；同步登记 `Docs/Guide/frontend-structure.md`。
5. **验收标准**：
   - 切歌按钮可按《Are You Lost》→《Merry Christmas Mr. Lawrence》→《我好想你（节选）》→《Are You Lost》循环切换；
   - `vitest`、`typecheck`、`eslint`、`build` 与 8/8 门禁全部通过；
   - 前两首曲目音色与曲谱零改动。

---

## 3. 改动文件清单

- `frontend/src/app/data/missYouPianoScore.ts`（新增）：17 小节简谱（`1=A3`、`4/4`、`♩=76`、`stepMs=197`）完整复调构建器，共 `280` 步（272 步正谱 + 8 步结尾轻微渐慢余音）；含 M1–M4 前奏单音主题、M5–M8 八度加厚前奏（高八度 `C#6–F#6` 微柔化 `0.76×` 防刺耳）、M9–M12 三行谱伴奏过渡（含 M12 `#1`）、M13–M17 主歌「开了灯 眼前的模样 / 偌大的房 / 寂寞的床 / 关了灯 全都一个」，按小节边界抬踏板防串音。
- `frontend/src/app/data/heroMelodyScores.ts`：扩展 `HeroTrackId = 'lawrence' | 'canon' | 'missYou'`，导出 `MISS_YOU_MELODIC_SCORE` 并在 `HERO_MELODY_TRACKS` 末尾追加第 3 首（复用 `timbre: 'piano'`，默认曲目与前两首零改动）。
- `frontend/src/locales/core/zh-CN.ts` / `frontend/src/locales/core/en-US.ts`：新增 `statTrackMissYou: '我好想你（节选）'` / `'I Miss You (Excerpt)'`。
- `frontend/tests/ui/landingStatItems.test.ts`：更新 `HERO_MELODY_TRACKS` 长度断言为 3，补入第 3 首音色、总时长（>50s）、步数（280）、M1/M13/M17 关键音高校验。
- `Docs/Guide/frontend-structure.md`：登记新增文件 `missYouPianoScore.ts`。

---

## 4. 实测验证结果

### Automated Verified

- **定向单测**（`frontend/`）：`vitest` 4 文件 / 18 用例全部通过（`EXIT 0`）。
- **类型与 ESLint**（`frontend/`）：`npm run typecheck` 通过、`eslint`（5 个改动文件 `--max-warnings=0`）通过（`EXIT 0`）。
- **生产构建**（`frontend/`）：`npm run build` 通过（9.55s，`EXIT 0`）。
- **仓库一致性门禁（8/8 PASS）**：`GATES=0,0,0,0,0,0,0,0`（结构树 1074/1074、后端 205/205、TODO 46/46、文档、配置、领域依赖 `TOTAL=0`、Vue 范式 91、UI 约定、版本 `V3.7.59`、架构门禁 `TS>700=23/23`）。

### Needs Real-Device / Manual Verification

- 刷新落地页开启声音，点击切歌按钮切换到第 3 首「我好想你（节选）」，重点试听：
  1. M1–M4 单音前奏与 M5–M8 八度加厚前奏是否柔和不刺耳；
  2. M9–M12 伴奏过渡与换和弦是否干净；
  3. M13–M17 主歌旋律是否清晰好听、结尾余音是否自然。
## 5. 完整版升级：依据两页全曲简谱补全整首《我好想你》（约 5 分钟）

> **状态**：已完成（自动化验证与 8/8 门禁全部通过，待真机试听确认）

### 曲式与编配设计（`1=A`，`4/4`，`♩=76`，保留前两首与合成器零改动）

1. **音高对齐**：新两页主旋律谱的 `1` = **`A4`**（MIDI 69），与首张钢琴谱的 `1̇` 完全同音高（`3=C#5`、`6=F#5`、`5̣=E4`、`1̇=A5`、`3̇=C#6`）。
2. **完整 94 小节结构**（复用 `timbre: 'piano'` 清透三角钢琴引擎，文件保持 `< 700` 行）：
   - **Intro（M1–M12）**：完整保留首张 `666弹唱网` 双手钢琴前奏（M1–M4 单音 + M5–M8 八度 + M9–M12 过渡）；
   - **Verse 1（M13–M20）**：保留首张 M13–M17 伴奏织体，衔接新谱 M18–M20（含「生命」弱起）；
   - **Pre-Chorus 1（M21–M28）**：「随年月流去…逐渐远去 我好想你」；
   - **Chorus 1（M29–M41）**：「好想你 却不露痕迹 / 我还踮着脚思念…却欺骗自己」，配饱满低音八度 + 分解/柱式织体推动情绪；
   - **Interlude（M42–M49）**：8 小节间奏（含 `#1̇` 过渡到副歌/主歌）；
   - **Verse 2（M50–M57）**：「开了灯…」第二段（含「床」尾音变化）；
   - **Pre-Chorus 2（M58–M65）**；
   - **Chorus 2 + Tag（M66–M85）**：第二遍副歌 + 「咿…」高潮 + 「就当作秘密」+ `rit.`「就深藏在心」；
   - **Outro（M86–M94）**：9 小节尾奏渐弱收束于 `6 - - -`（温暖 `F#m9` 长音）。
3. **双语曲名**：由「我好想你（节选）」升级为正式「我好想你」/ `I Miss You`。
4. **验收标准**：`missYouPianoScore.ts` 行数 ≤ 700；全曲 `vitest`、`typecheck`、`eslint`、`build` 及 8/8 门禁通过。

### 本轮验证结果

- **代码规模与分包**：`missYouPianoScore.ts` 共 **471 行**（远低于 700 行上限）；构建产物 `heroStatSequencerRuntime` 仅按需懒加载（`49.21 kB` raw / `13.95 kB` gzip），`LandingView` 首屏零增长。
- **Automated Verified**：
  - `vitest`（`landingStatItems.test.ts` 等 4 文件 / 18 用例，含第 3 首总时长 >240s、6 段进度条刻度、M1/M13/尾声关键音高与 `rit.` 校验）：PASS（`EXIT 0`）
  - `npm run typecheck`：PASS（`EXIT 0`）
  - `eslint`（`missYouPianoScore.ts`、`heroMelodyScores.ts`、`zh-CN.ts`、`en-US.ts`、`landingStatItems.test.ts` `--max-warnings=0`）：PASS（`EXIT 0`）
  - `npm run build`：PASS（11.60s，`EXIT 0`）
  - 仓库一致性门禁（8/8）：`GATES=0,0,0,0,0,0,0,0` 全部通过
## 6. 独立音色解耦与八音盒感修复（`balladPiano` 专用引擎 + 真实人声八度）

> **状态**：已完成（自动化验证与 8/8 门禁全部通过，待真机试听确认）

### 根因定位

1. **全曲音区整体偏高 1 个八度，落入八音盒频带**：
   - 上一版按 `1 = A4`（MIDI 69）发声，导致前奏 M5–M8 双八度直冲 `C#6–F#6`（`1109–1480 Hz`），间奏/尾奏连续八分音符停留在 `E5–D6`（`659–1175 Hz`），副歌高点在 `A5`（`880 Hz`）——正是典型的八音盒音域。
   - 在真实原曲与钢琴弹唱中，**`1 = A3`（MIDI 57）** 才是男声抒情最温暖动人的黄金音区（主歌 `C#4–D4`、副歌 `F#4–A4`、间奏/尾奏 `E4–C#5`、前奏八度 `C#5–F#5`）。
2. **复用 `'piano'` 总线缺乏抒情木质暖度**：
   - 《Are You Lost》精修后的 `'piano'` 总线（`6200 Hz` 低通、较高 `7800 Hz` 泛音上限与偏干清亮混响）适合轻巧的现代独奏，但套在《我好想你》这种慢板深情中文芭乐上会略显单薄偏脆。

### 改进方案（严格隔离，前两首零改动）

1. **独立新增 `frontend/src/app/composables/heroBalladSynth.ts`（`timbre: 'balladPiano'` + `balladBus`）**：
   - 完全独立的总线、缓冲区缓存、卷积脉冲响应与复音计数，不碰 `feltBus`（《Are You Lost》）和 `crystalBus`（《Merry Christmas Mr. Lawrence》）。
   - **声学调校面向“深夜温暖木质立式/三角钢琴芭乐感”**：更柔和的弦刚性（抑制金属铃铛感）、更温润的泛音滚降（`maxHz = 4600 Hz`）、柔和毛毡击弦与轻木质敲击、更饱满绵长的歌唱延音；
   - **独立 `balladBus`**：`lowshelf 175 Hz / +2.2 dB`、`mudTrim 330 Hz / -2.0 dB`、`bellCut 2400 Hz / -2.8 dB`、`lowpass 4200 Hz`、暖色小型音乐厅卷积混响（`1.75s`、`predelay 24ms`、`wetFilter 2050 Hz`、`wetGain 0.28`）。
   - 通过 `heroStatSynth.ts`（保持 `< 700` 行架构上限）仅在 `timbre === 'balladPiano'` 分支转调，并联动 `muteHeroSynth` / `cutHeroSynthTail`。
2. **`frontend/src/app/data/missYouPianoScore.ts` — 整体回归真实温暖音区 `1 = A3` + 抒情开放式和声织体**：
   - 主旋律与前奏右手整体降 1 个八度（`F#2` 至 `D5`，完全告别 `C#6–F#6` 八音盒区）；
   - 和弦伴奏升级为**开放五度低音锚点**（`D2+A2`, `C#2+G#2`, `F#2+C#3`, `B1+F#2`, `A1+E2`, `E2+B2`）+ 精简温柔的内声部引导音，既饱满厚重又不抢低八度主旋律；
   - 同步调整 `midiToPad` 分档（`≤45 / ≤52 / ≤58 / ≤64 / ≤69 / ≥70`），保留 6 枚卡片丰富律动。
3. **验收标准**：`heroStatSynth.ts` 与 `heroBalladSynth.ts` 均 ≤ 700 行；前两首曲目音色与曲谱行为零变化；`vitest`、`typecheck`、`eslint`、`build` 与 8/8 门禁全部通过。

### 本轮验证结果

- **代码规模**：`heroStatSynth.ts` **537 行**、`heroBalladSynth.ts` **408 行**、`missYouPianoScore.ts` **470 行**（均远低于 700 行架构上限）。
- **Automated Verified**：
  - `vitest`（`landingStatItems.test.ts` 等 4 文件 / 18 用例，含 `timbre: 'balladPiano'`、M1/M13 `C#4=277.18 Hz`、尾声 `F#4=369.99 Hz` 校验）：PASS（`EXIT 0`）
  - 清理 `heroBalladSynth.ts` 中 1 个未使用局部变量 `midi` 后重跑：`npm run typecheck`、`eslint src/app/composables/heroBalladSynth.ts --max-warnings=0`、`npm run build`（12.91s）全部通过（`TYPECHECK=0 ESLINT=0 BUILD=0`）
  - 仓库一致性门禁（8/8）：`GATES=0,0,0,0,0,0,0,0`（结构树 1075/1075、后端 205/205、TODO 46/46、文档、配置、领域依赖 `TOTAL=0`、Vue 范式 91、UI 约定、版本 `V3.7.59`、架构门禁 `TS>700=23/23`）。
## 7. 消除“风琴感”并按段落情绪做针对性钢琴编配（仅改第三首，前两首零改动）

> **状态**：已完成（自动化验证与 8/8 门禁全部通过，待真机试听确认）

### 根因定位（为什么像风琴而非钢琴？）

1. **起音过慢 + 泛音过暗 = 管风琴/手风琴起音**：`attackSamples` 慢至 `6–13ms`（真钢琴击弦仅 `2.2–4.2ms`），同时 `maxHz=4600`、`bellCut -2.8 dB @ 2400 Hz`、`topSilk=4200 Hz`、`voiceFilter` 低至 `~1000 Hz`，抹掉了决定钢琴辨识度的瞬间击弦泛音。
2. **包络太平太长 = 风琴持续风压感**：`envPrompt=0.60 / envTail=0.40`、`decayBase=2.65/4.8s` 且 `master.gain` 仅衰减至 `85%`，没有真钢琴标志性的“敲击峰值 → 快速回落 → 歌唱尾音”轮廓。
3. **低音五度长持音轰鸣**：`D2+A2`、`C#2+G#2` 整小节 4 拍不换击，叠加 `bodyShelf +2.2 dB @ 175 Hz`，听感像风琴低音管。
4. **各段落缺少情绪与明暗对比**：前奏、主歌、预副歌、副歌、间奏、尾奏使用同质化的偏暗长延音伴奏，没有按歌曲情绪起伏拉开“清脆→私密→推进→敞亮高潮→轻柔收束”。

### 改进方案

1. **`frontend/src/app/composables/heroBalladSynth.ts`**（零影响前两首）：
   - **真钢琴颗粒起音与双段打击包络**：起音收快至 `2.2–4.2ms`；`envPrompt=0.78`（快回落 `tauK * 0.28`）+ `envTail=0.22`（柔和歌唱 `tauK * 0.98`）；`decayBase` 收紧至 `clamp(1.75 * 2^(-(midi-60)/16.0), 0.45, 3.4)`；收紧同度微失谐（`0.28–0.75 ct`）消除手风琴晃动。
   - **自然击弦亮度 + 快速尾音收暗（不回到八音盒、不闷成风琴）**：`maxHz=7200`、`rolloffExp=1.28–2.25`、`warmTilt=0.93^(k-1)`、`feltAmp=0.16–0.24`；`voiceFilter` 起音瞬开（旋律 `2200–7600 Hz`、低音 `520–2200 Hz`）并在 `0.22–0.45s` 内快速收合至温暖尾音；外层 `master.gain` 在 `holdSec` 内自然回落至 `58%` 再制音释放。
   - **干净木质总线**：`bodyShelf 160 Hz / +1.0 dB`、`mudTrim 290 Hz / -2.8 dB`、`bellCut 2600 Hz / -1.2 dB`、`topSilk 6400 Hz`；混响收干至 `1.55s`、`wetFilter 2600 Hz`、`wetGain 0.21`。
2. **`frontend/src/app/data/missYouPianoScore.ts`**（保持 `1=A3` 真实音区，按段落针对性区分织体与动态）：
   - **前奏 M1–M4 / M5–M8**：干净分明颗粒触键（短延音、轻巧八度辉光），消除闷糊；
   - **过渡 M9–M12 与主歌 M13–M20 / M52–M59**：取消 4 拍风琴式低音长持，改为第 1 拍根音 + 第 3 拍轻柔五度/根音呼吸换击，和弦颗粒短促亲密；
   - **预副歌**：流动八分琶音由 `0.84` 渐推至 `1.04` 蓄力；
   - **副歌高潮**：低音八度/五度稳健分拍击弦，旋律力度提至 `0.86–0.96`（`dyn 1.02–1.12`），充分触发动态滤波器敞亮歌唱；
   - **间奏 & 尾奏**：灵动清晰的钢琴颗粒，最终 `F#m9` 采用轻柔 `65ms` 琶音滚奏收尾。
3. **验收标准**：`heroBalladSynth.ts` 与 `missYouPianoScore.ts` 均 ≤ 700 行；前两首零改动；`vitest`、`typecheck`、`eslint`、`build` 与 8/8 门禁全部通过。

### 本轮验证结果

- **Automated Verified**：
  - `vitest`（4 文件 / 18 用例）：PASS（`EXIT 0`）
  - `npm run typecheck`：PASS（`EXIT 0`）
  - `eslint`（`heroBalladSynth.ts`、`missYouPianoScore.ts` `--max-warnings=0`）：PASS（`EXIT 0`）
  - `npm run build`：PASS（13.31s，`EXIT 0`）
  - 仓库一致性门禁（8/8）：`GATES=0,0,0,0,0,0,0,0` 全部通过
## 8. 消除“吉他拨弦感”，精准收敛到真钢琴中间甜区（仅改第三首，前两首零改动）

> **状态**：已完成（自动化验证与 8/8 门禁全部通过，待真机试听确认）

### 根因定位（为什么从风琴跳到了吉他？）

上一轮修正力度矫枉过正，精准踩中了合成器“吉他拨弦”的三要素：
1. **起音过尖 + 拨弦滑音**：`attackSamples` 压到 `2.2ms`、`pitchBend` 升至 `0.0012 / 8ms`、`feltAmp` 升至 `0.24`，像拨片扫弦。
2. **初段坠落过陡 + 外层包络硬切**：`envPrompt=0.78 / tau*0.28` + `voiceFilter` `0.22–0.45s` 快关 + `master.gain` 跌到 `0.58`，失去真钢琴的圆润共鸣体。
3. **谱面和弦过碎 + 慢扫弦滚奏**：伴奏 `0.48–0.54s` 短促拨奏 + 结尾 `65ms` 慢滚，强化了吉他错觉。

### 中间甜区精准校准（前两首零改动）

- **`heroBalladSynth.ts`**：
  - `attackSamples`：`5.0–7.8ms`（圆润毛毡击弦，既不闷也不像拨片）；
  - `pitchBendAmp`：大幅收敛至 `0.00025–0.00048`（彻底消除吉他拨弦滑音）；
  - `feltAmp` 收至 `0.10–0.15`（`24ms`）、`knockAmp` 收至 `0.016–0.026`；
  - `envPrompt/envTail`：`0.68 / 0.32`（`0.42× / 1.15×`），`decayBase = clamp(2.10 * 2^(-(midi-60)/17.0), 0.50, 3.8)`；
  - `rolloffExp`：`1.48–2.35`、`maxHz = 5800 Hz`、`warmTilt = 0.89^(k-1)`、`detuneCents = 0.32–0.80`；
  - `voiceFilter`：平缓收合（旋律 `5400 → 2600 Hz`、低音 `1800 → 850 Hz`，时间 `0.50–0.85s`）；`master.gain` 仅柔缓收至 `0.80`（交由物理泛音自然衰减）；
  - 总线 EQ & 混响：`bodyShelf 170 Hz / +1.4 dB`、`mudTrim 310 Hz / -2.4 dB`、`bellCut 2500 Hz / -1.6 dB`、`topSilk 5400 Hz`、混响 `1.95s / wetFilter 2400 Hz / wetGain 0.25`。
- **`missYouPianoScore.ts`**：
  - 保留第 1/3 拍干净低音换击（杜绝风琴长鸣），但把伴奏和弦与琶音恢复为连贯柔润的钢琴踏板长度（`arp`/`interlude` `0.85–1.05s`，`quarter`/`chorus` `BEAT_SEC * 1.12`）；
  - 结尾 `F#m9` 滚奏从 `65ms` 收紧至 `28ms`（温和钢琴琶音而非吉他扫弦）。

### 本轮验证结果

- **Automated Verified**：
  - `vitest`（`landingStatItems.test.ts` 9/9）：PASS（`EXIT 0`）
  - `npm run typecheck`：PASS（`EXIT 0`）
  - `eslint`（`heroBalladSynth.ts`、`missYouPianoScore.ts` `--max-warnings=0`）：PASS（`EXIT 0`）
  - `npm run build`：PASS（10.14s，`EXIT 0`）
  - 仓库一致性门禁（8/8）：`GATES=0,0,0,0,0,0,0,0` 全部通过
- **Needs Real-Device / Manual Verification**：
  - 刷新落地页切到第 3 首「我好想你」，试听是否稳稳落在“既非八音盒、也非风琴、更非吉他”的温润钢琴甜区；并确认前两首完全不变。
