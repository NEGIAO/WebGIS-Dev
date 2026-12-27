# 按 5 页原版钢琴谱 PNG 精校《Merry Christmas Mr. Lawrence》总谱

> **日期与时间**：2026-12-27（17:04+08:00）
> **状态**：已完成（自动化验证与 8/8 门禁全部通过，待真机试听确认）
> **关联范围**：新增 `frontend/src/app/data/lawrencePianoScore.ts`、更新 `frontend/src/app/data/heroMelodyScores.ts`、`frontend/tests/ui/landingStatItems.test.ts`、`Docs/Guide/frontend-structure.md`（保持 `abMajorPianoScore.ts` 与 `heroStatSynth.ts` 零改动，保留已认可的《Are You Lost》与独立晶莹钢琴音色）

---

## 1. 背景与原谱核对发现

用户提供了 1983 年 Yano Music Publishing Co., Ltd. 原版钢琴五线谱 5 页高清 PNG（`Page1`–`Page5`，原书页码 13–17，共 **104 小节**，调号 **5 降号** `Bb, Eb, Ab, Db, Gb`）。经高清放大与像素级谱线标尺复核，发现原代码（以及用户桌面 OCR 文本中多处错位）存在以下关键偏差：

1. **整体结构**：原谱共 **104 小节**（P1: 16, P2: 24, P3: 24, P4: 24, P5: 16），旧代码为 102 小节（P1 少 1 小节、P5 少 1 小节）。
2. **P1 前奏（M1–M16，12/8，Lento，pp，RH 8va）**：
   - 旧代码把核心固定音型 `Gb–F–Gb` 错写成 `F–Eb–F`（低了一度，与左手 `Gb` 和弦打架）；
   - M4 后半应下行转为 `F–Eb–F / Eb–Db–Eb`，M11–M12 亦下行至 `F–Eb–F / Eb–Db–Eb`；
   - M9–M14 高音重音带八度双音（`[Bb4,Bb5]` / `[Ab4,Ab5]`）；
   - M16 RH 第 3 大拍重音变为 `Bb`，LH 前半为宽跨度 `[Bb3,Gb4,Db5,Ab5]`，后半转低音谱号下行 `Bb3–Ab3–Gb3–F3–Eb3–Db3`（渐强衔接 M17）。
   - *音区处理*：为避免此前高音 `Db7` 在合成器中产生尖锐八音盒听感，P1 保持 100% 精确音级、和弦与动机，采用谱面记谱音高 **`Gb5–Db6`**（比 `8va` 低八度）并辅以轻柔低音根音支撑。
3. **P2 主旋律（M17–M40，4/4，Andante，mp）**：
   - 旧代码 Bar 1 长音错成 `Eb4`（原谱像素标尺确认为 **`Db4`**，延音跨入 M18 第 1 拍）；
   - Bar 2 第 1 拍右手不应休止，为 M17 延音延续，后接 `[Bb3,Eb4][C4,F4]` 等双音；
   - Bar 3（M19）与 Bar 7（M23/M31/M35/M39）旋律与落音未按原谱区分（M19 为 `Db4–Eb4–Db4–Bb3–C4`；M23/M31 为 `[C4,F4][Db4,Gb4][C4,F4][Bb3,Db4][Gb3,Bb3]`；M35 为 `[C5,F5][Db5,Gb5][C5,F5][Bb4,Db5][Bb4,Eb5]`）；
   - M20/M28/M36 标志性高音收束应为 **`[F5,Ab5,Db6] → Eb6–Db6 → [Db5,F5]`**（低八度对应 `[Ab4,Db5] → Eb5–Db5 → [Db4,F4]`），而非旧代码的 `Eb–C–Ab`；
   - M24/M32 留白与 M40 `C4–Db4` 渐强衔接。
4. **P3 桥段与收束（M41–M64，4/4）**：
   - M41–M48 并非机械柱式和弦块，而是有清晰切分上声部旋律 **`Bb4–Db5–Db5–Ab4–Ab4–Bb4`**（接下行模进 `Ab4–C5–C5–Gb4–Gb4–Ab4`），伴随低音流动与 M47–M48 还原 **`G♮ / B♮`** 色彩转折；
   - M49–M60 恢复高八度主旋律（含 `cresc.`），M61–M64 为 **`p`** 柔和变奏与 **`poco rit.`**（含 `Fb2`、`G♮4` 与降音色彩）。
5. **P4 推进与强力高潮（M65–M88，4/4，a tempo p → cresc. → f）**：
   - M65–M72 为标志性 **`^` 重音八分和弦脉动**（`[Db4,F4,Ab4]` / `[C4,Db4,Ab4]` 等二度簇和弦配深沉 `Gb1/F1/Bb1/Ab1` 八度低音）；
   - M73–M88 为 **`f`** 高潮段，左手密集八分和弦驱动，M80/M84/M88 织体各异。
6. **P5 尾声（M89–M104，4/4，expressivo → rit. → meno mosso）**：
   - M93–M96 出现极具代表性的半音下行低音 **`G♮2 → Fb2 → Eb2 → Ab1`** 与 **`G♮4` (`Eb7`)** 和声色彩，配跨小节平滑 `rit.`；
   - M97–M104 为 **8 小节 `meno mosso`**：左手持续深沉轻柔 **`Gb1–Gb2` 低音震音**（M103 延音跨入 M104）；右手包含特征性半音小倚音 **`F4–E♮4–Eb4`** 与 **`F3→Bb3`** 倚音；终曲 M104 停在悬浮的 **`[F3, C4]` 开放五度（叠加延音 `Gb2`）加延长号 `𝄐`**，彻底取代旧代码凭记忆编配的 `Bbm9`。

---

## 2. 方案设计与验收标准

1. **架构拆分**：新建独立总谱模块 `frontend/src/app/data/lawrencePianoScore.ts`（与 `abMajorPianoScore.ts` 同构），完整导出 `buildLawrencePianoScore()`、`LAWRENCE_STEP_MS`、`LAWRENCE_TOTAL_STEPS`；`heroMelodyScores.ts` 直接引入并保留原有全部导出名与 `timbre: 'crystalPiano'`。
2. **零副作用边界**：`abMajorPianoScore.ts` 与 `heroStatSynth.ts` 保持零改动。
3. **音乐表现细节**：
   - 顶音歌唱突出（`1.0×`）与内声部柔和退后（`0.52–0.65×`），和弦微错落（Micro-roll），按和弦/小节线合理控制延音避免浑浊；
   - 平滑跨小节渐慢（`M64 poco rit.`、`M95–M96 rit.`、`M97–M104 meno mosso`）；
   - 尾声 `Gb1–Gb2` 震音采用轻柔低增益交替滚动，保证在 Web Audio 合成器中空灵深邃而非轰鸣。
4. **验收标准**：
   - `lawrencePianoScore.ts` 完整覆盖 5 页 **104 小节**（P1=192 步, P2=192 步, P3=192 步, P4=192 步, P5=128+ 步 = **898+ 步**）；
   - 更新 `landingStatItems.test.ts` 中因 P1 由 15→16 小节导致 P4 起始偏移（`564..628` → `576..640`）的断言，保持其余全部约束通过；
   - `Docs/Guide/frontend-structure.md` 同步登记新文件；
   - `vitest`、`typecheck`、`eslint`、`build` 及 8/8 仓库一致性门禁全部 PASS。

---

## 3. 改动文件清单

- **新增** `frontend/src/app/data/lawrencePianoScore.ts`（531 行，`< 700` 架构基线）：按 5 页原生 2478×3501 PNG 原谱完整重构全部 **104 小节**（P1 16 小节 12/8 前奏、P2 24 小节主题 A、P3 24 小节桥段 B + 主题回归 + `p`/`poco rit.`、P4 24 小节 `a tempo p` 簇和弦脉动 + `f` 高潮、P5 16 小节 `expressivo` + 半音低音 `G♮2→Fb2→Eb2→Ab1` + `rit.` + `meno mosso` 柔和 `Gb1–Gb2` 震音 + 半音倚音 + 悬浮 `F3–C4` 延长收束），并通过 `freqToPad()` 保证每个发声事件音画 1:1 对应。
- **修改** `frontend/src/app/data/heroMelodyScores.ts`（净 `-428` 行，209 行）：移除旧 `buildLawrenceFullScore()`，改为引入 `buildLawrencePianoScore()` 与 `LAWRENCE_BASE_STEP_MS`；保留全部导出名与 `timbre: 'crystalPiano'`。
- **修改** `frontend/tests/ui/landingStatItems.test.ts`：同步 P1 由 15→16 小节后的零空拍校验区间（前奏 `0..180` → `0..192`，P4 C1 推进 `564..628` → `576..640`）。
- **修改** `Docs/Guide/frontend-structure.md`：登记 `lawrencePianoScore.ts`。
- **零改动保护**：`frontend/src/app/data/abMajorPianoScore.ts` 与 `frontend/src/app/composables/heroStatSynth.ts` 保持原样，确保已认可的《Are You Lost》与独立音色不受影响。

---

## 4. 实测验证结果

### Automated Verified

- **行数检查**：`lawrencePianoScore.ts` = 531 行，`heroMelodyScores.ts` = 209 行（均远低于 700 行上限）。
- **定向单测**（`frontend/`）：`npx vitest run tests/ui/landingStatItems.test.ts tests/ui/landingHeroRingCompass.test.ts tests/ui/landingFeatureDemoLink.test.ts tests/ui/landingVersionSourceOrder.test.ts` — 4 文件 / 18 用例全部通过（EXIT 0）。
- **类型检查与 lint**（`frontend/`）：`npm run typecheck` PASS（EXIT 0）；`npx eslint src/app/data/lawrencePianoScore.ts src/app/data/heroMelodyScores.ts --max-warnings=0` PASS（EXIT 0）。
- **构建**（`frontend/`）：`npm run build` PASS（11.09s，EXIT 0）。
- **仓库一致性门禁（8/8 PASS）**：`GATES=0,0,0,0,0,0,0,0`（结构树 1073/1073、后端结构树 205/205、TODO 索引 46/46、配置登记、领域依赖 TOTAL=0、Vue 范式 91、UI 约定、版本 `V3.7.59`、架构门禁 `TS>700=23/23`）。

### Needs Real-Device / Manual Verification

- 请刷新落地页切换到《Merry Christmas Mr. Lawrence》，试听原谱校准后的段落与和声。

---

## 5. 音色根因修复：将《Merry》从三角波合成器升级为物理建模音乐会三角钢琴

### 用户反馈与根因定位

用户试听后明确指出：“听着好奇怪啊，明明是钢琴曲，这个音色不对，不像是钢琴曲；另外一首 Are You Lost 听起来就很舒服，同样都是钢琴曲啊”。

直接对比 `heroStatSynth.ts` 两条音色路径后，根因一目了然：

1. **发声引擎本质不同**：
   - 《Are You Lost》（`timbre: 'piano'`）使用的是**离屏三弦清透三角钢琴物理建模引擎**（`getOrRenderFeltPianoBuffer`：按 MIDI 连续指数过渡的非谐性弦刚度、三弦同度微失谐 `useTripleString = midi >= 48`、击弦点滤波、6–12 阶泛音、双阶段衰减、`tanh` 软饱和、击弦木质敲击 + 连续力度动态低通扫描 + **1.95s 立体声音乐厅卷积残响 `ConvolverNode`**）；
   - 《Merry》（`timbre: 'crystalPiano'`）一直停留在**原始三振荡器合成器**（`triangle` 三角波 + `sine` 泛音 + 简单指数衰减 + 95ms/155ms 双延迟线回声），本质上就是电子琴/八音盒/芯片音色，且 95ms/155ms 延迟在 12/8 快速八分音符上产生金属拍打回声，完全不像真实钢琴。
2. **谱面残留的 3 处非钢琴化瑕疵（`lawrencePianoScore.ts`）**：
   - 桥段 B（M41–M48）多处同一拍把顶部主音与包含该主音的和弦重复 `push` 两次，导致同音相位叠加突刺；
   - 高八度主题 `addHi2` 在第 1 拍重击了本应由上一小节延音跨越小节线的 `[Gb4, Bb4, Db5]`；
   - 前奏与主旋律八分音符延音偏干（`0.34–0.44s`），配合真钢琴物理引擎可略微放宽至自然连奏（`0.42–0.56s`）。

### 改动方案（严格保障《Are You Lost》100% 零变化）

1. **`frontend/src/app/composables/heroStatSynth.ts`（670 → 525 行，净 `-145` 行）**：
   - 将 `timbre === 'crystalPiano'` 直接路由到与《Are You Lost》完全相同的**三弦清透三角钢琴物理建模引擎（`getOrRenderFeltPianoBuffer`）+ 1.95s 立体声音乐厅卷积残响总线（`feltBus`）+ 宽立体声声像（`basePan * 1.24`）**；
   - 移除旧 `CRYSTAL_PIANO_ENVELOPE`、旧 `createCrystalBus()`（95ms/155ms 延迟回声）、旧 `triangle`/`sine` 振荡器分支及未使用的 `sparseVoice`；
   - `createHallImpulseResponse`、`getOrRenderFeltPianoBuffer`、`createFeltBus`、`inharmonicFreq`、`trebleComfortTrim`、`PIANO_VELOCITY_GAIN` 与钢琴发声包络/滤波公式**逐字保持原样**，确保《Are You Lost》听感 100% 不变。
2. **`frontend/src/app/data/lawrencePianoScore.ts`（532 行）**：
   - 消除桥段 B（M41–M48）同拍重复触发顶音的相位叠加，改为单次和弦并突出顶音（`innerScale: 0.48`）；
   - 移除 `addHi2` 第 1 拍对跨小节延音 `[Gb4, Bb4, Db5]` 的多余重击，并在 `walk` / `arpPedal` / `arpPedalFb` 第 1 拍保留视觉卡片 `[4]`，同时将 `addHi1` 长音延至 `2.25s`；
   - 微调前奏（`0.92s / 0.42s`、`roll: 0.018`）与主旋律八分音符连奏延音（`0.50–0.56s`），高潮 `dyn` 上限收至 `1.04` 避免压缩器泵感。

### 本轮验证结果

#### Automated Verified

- **行数检查**：`heroStatSynth.ts` = 525 行，`lawrencePianoScore.ts` = 532 行（均 ≤ 700）。
- **零改动核验**：`git diff -- frontend/src/app/data/abMajorPianoScore.ts` 输出 `AB_DIFF_LINES=0`。
- **定向单测**（`frontend/`）：`npx vitest run tests/ui/landingStatItems.test.ts tests/ui/landingHeroRingCompass.test.ts tests/ui/landingFeatureDemoLink.test.ts tests/ui/landingVersionSourceOrder.test.ts` — 4 文件 / 18 用例全部通过（EXIT 0）。
- **类型与 lint**（`frontend/`）：`npm run typecheck` PASS（EXIT 0）；`npx eslint src/app/composables/heroStatSynth.ts src/app/data/lawrencePianoScore.ts src/app/data/heroMelodyScores.ts --max-warnings=0` PASS（EXIT 0）。
- **构建**（`frontend/`）：`npm run build` PASS（9.31s，EXIT 0）。
- **仓库一致性门禁（8/8 PASS）**：`GATES=0,0,0,0,0,0,0,0`（结构树 1074/1074、后端结构树 205/205、TODO 索引 46/46、配置登记、领域依赖 TOTAL=0、Vue 范式 91、UI 约定、版本 `V3.7.59`、架构门禁 `TS>700=23/23`）。

#### Needs Real-Device / Manual Verification

- 请刷新落地页试听两首曲目：确认《Merry Christmas Mr. Lawrence》已具备与《Are You Lost》同源的三弦清透三角钢琴质感、音乐厅空间感与自然延音呼吸，桥段 B 与跨小节延音无突兀重击；同时确认《Are You Lost》听感完全不变。

---

## 6. 前奏去八音盒感精修：回归真实 `Lento` 速度、12/8 钟摆呼吸与踏板融合

### 用户反馈与根因定位

用户试听后敏锐指出：“前奏有一种非常强的八音盒的廉价感，为啥，因为前奏节奏快吗？给我优化”。

量化分析 P1 前奏（M1–M16，12/8 `Lento pp`）的物理与节奏参数，确认了四重叠加原因：

1. **速度过快（快了约 1.5 倍）**：原谱标 `Lento`，坂本龙一原版前奏 `♩. ≈ 54–62 BPM`；旧代码 `INTRO_STEP_MS = 218ms` 换算为 **`♩. = 91.7 BPM`（每秒连响 4.6 个高音）**，把幽静的慢板钢琴变成了上发条狂转的八音盒。
2. **完全机械等速等响**：192 个八分音符间隔分毫不差 `218ms`，且 16 小节固定 `0.28 / 0.62` 力度循环，毫无钢琴家的呼吸与强弱拱形。
3. **高音区短促干切**：`F5–Db6`（`698–1109 Hz`）每音仅延音 `0.42s`，缺乏右踏板踩下去后的柔和融合。
4. **左手支撑偏薄且延音短于一小节**：`2.40s` 的低音和弦在慢板下提前断掉，`0.34–0.36` 压不住上方高频织体，且重复织体音误用 `mid` 档触发偏亮低通滤波（`3100–6573 Hz`）。

### 改进方案（仅改 `lawrencePianoScore.ts` P1 前奏与对应单测断言，`heroStatSynth.ts` 与 `abMajorPianoScore.ts` 零改动）

1. **速度回归真实 `Lento`**：`INTRO_STEP_MS` 由 **`218 → 318ms`**（`♩. ≈ 62.9 BPM`，每小节约 `3.82s`，16 小节前奏约 `61s`，且与 M17 的 `4/4` 八分音符 `326ms` 几乎无缝衔接）。
2. **加入 12/8 柔和钟摆呼吸（rubato）**：每三大拍（3 个八分音符）采用 `[+16, -10, -6] ms`（总和仍精确等于 `3 × 318`），M16 末 4 个音自然渐慢（`+14, +24, +38, +56 ms`）衔接 `Andante`。
3. **模拟真实右踏板延音融合**：
   - 右手重复织体 `0.42s → 1.15s`，旋律重音 `0.92s → 1.75–1.95s`；
   - 左手根音与分解和弦延至 `3.85s / 3.75s`（有 `lh2` 时 `1.95s / 1.90s`），音量柔和抬升至 `0.42–0.50` 托住高频。
4. **真正的 `pp → p → pp` 乐句弧线与 `soft` 暗柔触键**：
   - 新增 `INTRO_BAR_DYN` 16 小节动态弧线；
   - 重复的 `Gb–F–Gb` 织体全部降至 **`soft`** 档并压低增益（`hi: 0.19`, `lo: 0.15`），仅 `i === 3 / 9` 高音旋律重音浮出为 `mid`（M7/M8/M15/M16 高点用 `accent`），让听觉聚焦在温暖的旋律与和弦雾气上。

### 本轮验证结果

#### Automated Verified

- **行数检查**：`lawrencePianoScore.ts` = 550 行（≤ 700）。
- **定向单测**（`frontend/`）：`npx vitest run tests/ui/landingStatItems.test.ts tests/ui/landingHeroRingCompass.test.ts tests/ui/landingFeatureDemoLink.test.ts tests/ui/landingVersionSourceOrder.test.ts` — 4 文件 / 18 用例全部通过（EXIT 0）。
- **类型与 lint**（`frontend/`）：`npm run typecheck` PASS（EXIT 0）；`npx eslint src/app/data/lawrencePianoScore.ts --max-warnings=0` PASS（EXIT 0）。
- **构建**（`frontend/`）：`npm run build` PASS（18.17s，EXIT 0）。
- **仓库一致性门禁（8/8 PASS）**：`GATES=0,0,0,0,0,0,0,0`（结构树 1075/1075、后端 205/205、TODO 索引 46/46、配置登记、领域依赖 TOTAL=0、Vue 范式 91、UI 约定、版本 `V3.7.59`、架构门禁 `TS>700=23/23`）。

#### Needs Real-Device / Manual Verification

- 请刷新落地页切换到《Merry Christmas Mr. Lawrence》，重点试听前奏前 60 秒（M1–M16）是否从“上发条八音盒”变成了舒缓、有呼吸感、踏板融合、有温暖低音托底的真钢琴慢板。
