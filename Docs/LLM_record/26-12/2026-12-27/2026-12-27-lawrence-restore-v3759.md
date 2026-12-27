# 核对五线谱并恢复《Merry Christmas Mr. Lawrence》至 V3.7.59 原版旋律与音色

> **日期与时间**：2026-12-27（20:32+08:00）
> **状态**：已完成（自动化验证与 8/8 门禁全部通过，待真机试听确认）
> **关联范围**：
> - `frontend/src/domains/common/music/data/scores/lawrencePianoScore.ts`
> - `frontend/src/domains/common/music/services/synth/pianoSynth.ts`
> - `frontend/tests/ui/landingStatItems.test.ts`
> - **零改动保护**：`abMajorPianoScore.ts`（《Are You Lost》）、`missYouPianoScore.ts`（《我好想你》）、`balladPianoSynth.ts`、`characterSynths.ts`、`feltBus`（《Are You Lost》专用清透三角钢琴引擎）。

---

## 1. 根因定位（对照用户提供的 5 页原版五线谱 PNG 与 `V3.7.59` 提交 `b09f7e737`）

经将桌面 5 页高清五线谱（`Page1`–`Page5`）裁切并叠加像素级五线谱基准线（高音谱表 `E4/G4/B4/D5/F5`、低音谱表 `G2/B2/D3/F3/A3`）复核，定位到暂存区《Merry Christmas Mr. Lawrence》存在**两处严重回退**：

1. **旋律跑调（`lawrencePianoScore.ts` 全曲多处错读谱线偏移一度）**：
   - **P1 前奏（M1–M16，12/8，5 降号，`8va`）**：原谱 `p1_sys1` 右手固定音型实际为 **`F5–E♭5–F5`**（第 5 线与第 4 间），重音为 `B♭5 / A♭5`；暂存区误写为高一度的 `G♭5–F5–G♭5`，与左手 `G♭` 和弦冲突。
   - **P2–P5 主旋律（M17 起，4/4 `Andante`）**：原谱 `p2_sys1` 右手主旋律明确位于第 1 线与第 1 间，即 **`E♭4–F4–E♭4–B♭3–E♭4`**（高八度 `p2_sys5` 为 **`E♭5–F5–E♭5–B♭4–E♭5`**）；暂存区却误读为低一度的 `D♭4–E♭4–D♭4–B♭3–D♭4`（高八度 `D♭5–E♭5–D♭5–B♭4–D♭5`），导致整首主题明显跑调。
   - 相比之下，`V3.7.59`（`HEAD:frontend/src/app/data/heroMelodyScores.ts`）的 `buildLawrenceFullScore()` 已准确保留了 **`F–E♭–F–B♭/A♭/C/D♭`** 前奏与 **`E♭4–F4–E♭4–B♭3–E♭4`** / **`E♭5–F5–E♭5–B♭4–E♭5`** 主旋律骨架。
2. **音色不对（`pianoSynth.ts` 覆写了原版晶莹钢琴引擎）**：
   - `V3.7.59`（`HEAD:frontend/src/app/composables/heroStatSynth.ts`）使用的是经典晶莹钢琴合成器（`triangle` + 微失谐 `sine` `1.0018`/`0.9986` + `H2`/`H3` 泛音 + 动态低通 `hammerFilter` + 双抽头 `0.135s`/`0.205s` 大厅残响总线）。
   - 暂存区将 `timbre === 'crystalPiano'` 直接并入《Are You Lost》专用的 `feltBus` / `getOrRenderFeltPianoBuffer` 物理建模毛毡/三角钢琴引擎，失去了《Merry》原本通透清脆的标志性音色。

---

## 2. 方案与验收标准

按照用户明确指令（“对照这个曲谱给我修复，实在不行就给我恢复到 3.7.59 的那个旋律和音色”）：

1. **恢复 `V3.7.59` 旋律**：将 `frontend/src/domains/common/music/data/scores/lawrencePianoScore.ts` 完整恢复为 `V3.7.59`（`b09f7e737`）的 `buildLawrenceFullScore()`（导出名保持 `buildLawrencePianoScore` 与 `LAWRENCE_BASE_STEP_MS = 326`，兼容当前 `domains/common/music/` 模块结构，避免破坏 `canon` 与 `missYou`）。
2. **恢复 `V3.7.59` 音色（独立总线解耦）**：在 `frontend/src/domains/common/music/services/synth/pianoSynth.ts` 中新增独立 `classicCrystalBus` 与 `playClassicCrystalPianoNote()`，逐参数还原 `V3.7.59` 的 `PIANO_ENVELOPE`、动态 `hammerFilter`、`triangle`+`sine` 微失谐弦、`H2`/`H3` 泛音及双抽头 `0.135s`/`0.205s` 残响（`wetFilter: 1850 Hz`、`feedback: 0.22`、`wetGain: 0.24`、压缩器 `-14 / 12 / 4`），仅路由 `timbre === 'crystalPiano'`（《Are You Lost》的 `piano` 与《我好想你》的 `balladPiano` 保持 100% 零改动）。
3. **同步单测与静音/切曲保护**：`muteHeroSynth` / `cutHeroSynthTail` 同时覆盖 `classicCrystalBus`；`frontend/tests/ui/landingStatItems.test.ts` 中原针对暂存区 104 小节 `lawrence` 的 3 处区间断言（P1 `0..192` → `0..180`、`stepMs: 218`、P4 C1 `576..640` → `564..628`）回调至 `V3.7.59` 精确值。
4. **验收标准**：`vitest` 定向、`typecheck`、`eslint --max-warnings=0`、`CheckStructureTree` / `CheckDomainDeps` / `CheckVueParadigm` / `CheckArchGuardrails` 等 8/8 门禁全部通过；`lawrencePianoScore.ts` 与 `pianoSynth.ts` 保持 ≤700 行架构上限。

---

## 3. 改动文件清单

- **修改** `frontend/src/domains/common/music/data/scores/lawrencePianoScore.ts`（458 行）：直接从 `V3.7.59`（`HEAD:frontend/src/app/data/heroMelodyScores.ts`）无损恢复 `buildLawrenceFullScore()` 为 `buildLawrencePianoScore()`（15 小节 12/8 `F–E♭–F` 前奏 + `E♭4–F4–E♭4–B♭3–E♭4` 主旋律 + 桥段 B + C1 推进 + C2 高潮 + Meno Mosso 尾声 + `B♭m9` 延长收束）。
- **修改** `frontend/src/domains/common/music/services/synth/pianoSynth.ts`（682 行，`≤ 700`）：新增 `CLASSIC_PIANO_ENVELOPE` 与 `createClassicCrystalBus()`（`0.135s`/`0.205s` 双抽头大厅低通残响，`wetFilter: 1850 Hz`、`feedback: 0.22`、`wetGain: 0.24`、压缩器 `-14 / 12 / 4`），`timbre === 'crystalPiano'` 独立路由至 `V3.7.59` 原版 `triangle` + 微失谐 `sine`（`1.0018`/`0.9986`）+ `H2`/`H3` + 动态 `hammerFilter`；`muteHeroSynth` / `cutHeroSynthTail` 同步覆盖两条总线；`piano`（《Are You Lost》）、`balladPiano`（《我好想你》）与 `characterSynths` 零改动。
- **修改** `frontend/tests/ui/landingStatItems.test.ts`：将 3 处针对暂存区 104 小节 `lawrence` 的断言回调至 `V3.7.59` 精确区间（`stepMs === 218`、前奏 `0..180`、C1 推进 `564..628`）。

---

## 4. 实测验证结果

### Automated Verified

- **定向单测**（`frontend/`）：`npx vitest run tests/ui/landingStatItems.test.ts tests/ui/landingHeroRingCompass.test.ts tests/ui/landingFeatureDemoLink.test.ts tests/ui/landingVersionSourceOrder.test.ts` — 4 文件 / 32 用例全部通过（EXIT 0）。
- **类型检查与 ESLint**（`frontend/`）：`npm run typecheck` PASS（EXIT 0）；`npx eslint src/domains/common/music/data/scores/lawrencePianoScore.ts src/domains/common/music/services/synth/pianoSynth.ts --max-warnings=0` PASS（EXIT 0）。
- **仓库一致性门禁（8/8 PASS）**：`GATES=0,0,0,0,0,0,0,0`（结构树 1084/1084、后端结构树 205/205、TODO 索引 46/46、配置登记、领域依赖 `TOTAL: 0`、Vue 范式 92、UI 约定、版本 `V3.7.60`、架构门禁 `FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）。

### Needs Real-Device / Manual Verification

- 请刷新落地页试听《Merry Christmas Mr. Lawrence》，确认旋律音高（`F–E♭–F` 前奏与 `E♭4–F4–E♭4–B♭3–E♭4` 主旋律）及晶莹钢琴音色已回到 `V3.7.59` 质感，同时确认《Are You Lost》与《我好想你》不受影响。

---

## 5. 二次迭代：保留 V3.7.59 正确音高，切回真实三角钢琴音色并去八音盒感前奏

### 用户反馈

试听恢复后的 `V3.7.59` 版本后，用户明确反馈：“就是这个声音很奇怪，不像钢琴，特别是前奏部分节奏很快，像是八音盒一样，而不是钢琴；音色的问题”。

### 根因确认

1. **音色**：`V3.7.59` 的 `classicCrystalBus` 是原始 `triangle + sine` 振荡器合成器 + 135ms/205ms 双延迟回声，听感天生偏电子八音盒；而仓库里已认可的 **`getOrRenderFeltPianoBuffer` + `feltBus`（1.95s 立体声音乐厅卷积残响）** 才是真实三弦三角钢琴物理建模引擎。
2. **前奏速度与音区**：`V3.7.59` 前奏为 `stepMs = 218ms`（`♩. ≈ 91.7 BPM`，比原谱 `Lento ≈ 58–62 BPM` 快约 1.5 倍），且右手停留在 `F6–Db7` 八音盒高频区、缺少低音根音共鸣。

### 调整方案（严格保留 V3.7.59 正确音高 `F–E♭–F` 与 `E♭4–F4–E♭4–B♭3–E♭4`）

1. **`pianoSynth.ts`**：移除 `CLASSIC_PIANO_ENVELOPE` / `createClassicCrystalBus` 振荡器分支，将 `timbre === 'crystalPiano'` 与 `'piano'` 一同路由至三弦清透三角钢琴物理建模引擎（`getOrRenderFeltPianoBuffer` + `feltBus`），《Are You Lost》与《我好想你》100% 零改动。
2. **`lawrencePianoScore.ts`（仅精修 P1 15 小节前奏，P2–P5 旋律与和声逐音不变）**：
   - 前奏速度 `218ms → 318ms`（`♩. ≈ 62.9 BPM` 真实 `Lento`），加 12/8 钟摆呼吸 `[+16, -10, -6] ms` 及末拍渐慢衔接 `Andante (326ms)`；
   - 前奏右手降至 `F5–Db6`、左手降至 `Gb3–F4`（音级与和弦 100% 不变），第 1 拍补轻柔 `Gb2/Ab2/F2/Db2/Eb2` 低音根音踏板托底；
   - 重复 `F5–Eb5–F5` 织体降至 `soft` 柔和力度（`1.15s` 踏板融合），仅高音重音（`i === 3, 9`）浮出为 `mid`/`accent`（`1.85s`），并加 `pp → p → pp` 乐句弧线。
3. **`landingStatItems.test.ts`**：同步前奏 `stepMs` 断言（`218` → `300..380`）。

### 本轮验证结果

- **Automated Verified**：
  - 定向单测：`tests/ui/landingStatItems.test.ts` 等 4 文件 / 32 用例全部通过（EXIT 0）。
  - 类型检查 & ESLint：`npm run typecheck`、`npx eslint src/domains/common/music/data/scores/lawrencePianoScore.ts src/domains/common/music/services/synth/pianoSynth.ts --max-warnings=0` 全部通过（EXIT 0）。
  - 仓库一致性门禁：**8/8 PASS**（`GATES=0,0,0,0,0,0,0,0`，`TS>700=23/23`）。
- **Needs Real-Device / Manual Verification**：
  - 请刷新落地页切换到《Merry Christmas Mr. Lawrence》试听前奏与主旋律：确认音色已回到真实三弦三角钢琴质感、前奏舒缓有呼吸感且不跑调（`F–E♭–F` 前奏 + `E♭4–F4–E♭4–B♭3–E♭4` 主旋律）。

---

## 6. 三次迭代：独立建模《Merry Christmas Mr. Lawrence》专属银色清透三角钢琴并恢复原谱 `8va` 高音前奏

### 用户反馈

> “不不不，谁让你复用这个音色的，每首歌都需要调整，不能完全复用；针对这首歌的特点给我进行调整优化啊，特别是前奏的高音不太对，有些低”

### 改进设计（完全解耦，零影响《Are You Lost》与《我好想你》）

1. **新增独立音色引擎 `frontend/src/domains/common/music/services/synth/lawrencePianoSynth.ts`**：
   - 针对坂本龙一《Merry Christmas Mr. Lawrence》的“银色清透、晶莹通透、空灵不闷”特质独立建模物理三角钢琴（与 `feltBus` 和 `balladPianoSynth` 完全隔离总线与 `AudioBuffer` 缓存）：
     - **更清脆的击弦瞬态与泛音闪光**：`rolloffExp: 1.22`、`brightTilt: 0.955`、快起音 `0.0042–0.0075s`、轻薄毛毡噪声（`0.05–0.11`）+ 微细木质击槌声；
     - **柔和保留超高音歌唱亮度**：放宽 `trebleComfortTrim`，让 `F6–Db7` 自然通透而不扎耳、不发闷；
     - **轻盈空灵的音乐厅残响**：独立 `1.65s` 立体声卷积脉冲响应（`wetFilter: 3800 Hz`、`wetGain: 0.20`、`preDelay: 0.026s`）；
     - **专属 EQ**：收紧低频 `lowshelf +0.8 dB @ 140 Hz`、去浑浊 `mudTrim -3.0 dB @ 320 Hz`、轻提空气感 `highshelf +1.8 dB @ 4200 Hz`、`lowpass 8600 Hz`。
2. **恢复原谱 `8va` 前奏高音（`lawrencePianoScore.ts`）**：
   - 原谱 P1 标有 **`8va`**，右手回到真正的 **`F6–E♭6–F6` 与 `B♭6 / A♭6 / C7 / D♭7` 重音**，彻底解决“前奏高音有些低”的问题；
   - 保留真实 `Lento` 慢板速度（`312ms`，`♩. ≈ 64 BPM` + `12/8` 钟摆呼吸 + Bar 15 渐慢）、温柔低音支撑（`Gb3–F4` 左手和弦 + `Gb2/Ab2/F2/Db2/Eb2` 轻柔根音踏板托底）、以及强对比的轻重音层次（重复织体 `soft` `0.16/0.12`，旋律重音 `mid`/`accent` `0.62/0.54` 延音 `1.9s`）。
3. **接线与结构文档同步**：`pianoSynth.ts` 仅将 `timbre === 'crystalPiano'` 路由至 `playLawrencePianoNote` 并联动静音/切尾音；`Docs/Guide/frontend-structure.md` 登记 `lawrencePianoSynth.ts`。

### 本轮验证结果

- **Automated Verified**：
  - 定向单测：`tests/ui/landingStatItems.test.ts` 等 4 文件 / 32 用例全部通过（EXIT 0）。
  - 类型检查 & ESLint：`npm run typecheck`、`npx eslint src/domains/common/music/data/scores/lawrencePianoScore.ts src/domains/common/music/services/synth/pianoSynth.ts src/domains/common/music/services/synth/lawrencePianoSynth.ts --max-warnings=0` 全部通过（EXIT 0）。
  - 仓库一致性门禁：**8/8 PASS**（`GATES=0,0,0,0,0,0,0,0`，结构树 1085/1085，`TS>700=23/23`）。
- **Needs Real-Device / Manual Verification**：
  - 请刷新落地页切换到《Merry Christmas Mr. Lawrence》试听前奏 `8va` 高音（`F6–Db7`）的银色清透音乐会三角钢琴质感、舒缓 `Lento` 呼吸及主旋律衔接，同时确认《Are You Lost》与《我好想你》完全不受影响。

---

## 7. 四次迭代：消除前奏与主歌的音色断层（统一钢琴木腔体 + 轻柔 `8va` 高八度光泽）

### 用户反馈

> “还是前奏的问题，前奏明显和别的部分都不是一个音色，这就还是八音盒的感觉”

### 根因定位

1. **物理泛音断层**：`P2–P5` 主旋律在 `E♭4–F5`（MIDI 63–77，`311–698 Hz`，8–11 阶泛音饱满）；而 `P1` 单独悬在 `F6–D♭7`（MIDI 89–97，`1397–2217 Hz`），仅剩 2–4 阶泛音且衰减缩短至 `0.52s`，天然听起来像金属八音盒而非同一架钢琴。
2. **前奏织体过于单薄**：每小节 3.74s 内仅第 1 拍触发一次左手和弦，后半小节只剩裸露的超高单音敲击。

### 解决方案

1. **`lawrencePianoSynth.ts`（统一高音区与中音区木腔共鸣）**：
   - 高音衰减放宽（`decayBase` 分母 `18.5 → 21.5`，下限 `0.52s → 0.92s`），消除高音“叮”一下就断的八音盒感；
   - 保留高音区击槌触键与木腔厚度（`feltAmp` 下限 `0.045 → 0.085`、`knockAmp` 下限 `0.016 → 0.026`、`rolloffExp` 上限收敛 `2.05 → 1.78`）。
2. **`lawrencePianoScore.ts`（主音回到钢琴歌唱区 + 重音轻柔 `8va` 泛音层 + 连续踏板共鸣）**：
   - 前奏右手主体回到与主歌同一架钢琴无缝衔接的 **`F5–E♭5–F5`**（`B♭5 / A♭5 / C6 / D♭6`），同时在每拍高音重音（`i === 3, 9`）叠入极轻柔的 **`8va` 同名高八度光泽（`gain: 0.24×`）**——既有真实钢琴厚实的基频音色，又保留用户要求的明亮高音穿透力；
   - 在每小节第 3 大拍（`i === 6`）无 `lh2` 时轻柔补弹一次左手和弦内声部（`0.20×`），使整小节都有连贯的三角钢琴琴箱共鸣托底。

### 本轮验证结果

- **Automated Verified**：
  - 定向单测：`tests/ui/landingStatItems.test.ts` 等 4 文件 / 32 用例全部通过（EXIT 0）。
  - 类型检查 & ESLint：`npm run typecheck`、`npx eslint src/domains/common/music/data/scores/lawrencePianoScore.ts src/domains/common/music/services/synth/lawrencePianoSynth.ts --max-warnings=0` 全部通过（EXIT 0）。
  - 仓库一致性门禁：**8/8 PASS**（`GATES=0,0,0,0,0,0,0,0`，结构树 1085/1085，`TS>700=23/23`）。
- **Needs Real-Device / Manual Verification**：
  - 请刷新落地页切换到《Merry Christmas Mr. Lawrence》试听前奏与主歌衔接，确认已是一架连贯统一的三角钢琴（既有厚实木腔，又保留明亮的 `8va` 高音光泽）。
