# 润色优化《Merry Christmas Mr. Lawrence》钢琴音区与演奏表现

> **日期与时间**：2026-12-27（16:44+08:00）
> **状态**：已完成（自动化验证与 8/8 门禁全部通过，待真机试听确认）
> **关联范围**：`frontend/src/app/data/heroMelodyScores.ts`（保持 `heroStatSynth.ts` 与 `abMajorPianoScore.ts` 零改动，保留用户已认可的《Are You Lost》听感）

---

## 1. 用户诉求与根因诊断

用户确认当前《Are You Lost》的毛毡三角钢琴效果已很满意，但另一首《Merry Christmas Mr. Lawrence》听感仍难听，要求同等标准优化。

### 根因定位（`buildLawrenceFullScore()` in `heroMelodyScores.ts`）

1. **第 1 页前奏（15 小节 / 180 步，约前 40 秒）音区极端偏高且无低音锚点**：
   - 原前奏右手长期停留在 `F6 / Eb6 / Bb6 / Ab6 / C7 / Db7`（`1397–2217 Hz`），左手最高从 `Db4 (277 Hz)` 起步，整整 40 秒悬空无低音，比此前《Are You Lost》更像尖锐八音盒/口哨。
   - 伴奏 3–4 音柱式和弦 `0ms` 齐砸且音量偏重（`0.36`），与高音连打互相抢戏。
2. **主旋律 `addThemeA` 多音块状齐砸、缺乏主次声部层次**：
   - `octaveUp: true` 时 2–3 音叠加和弦所有音同增益（`1.0 * d`）且无微错落（Micro-roll），显得生硬发闷。
   - `lhStyle: 'drive'` 高潮段 16 小节连续 `0.42s` 截断式低音八分连击且 `dyn` 冲至 `1.18`，既吵杂又断续。
3. **桥段 `Bridge B`（8 小节）与推进段 `C1`（8 小节）柱式和弦偏机械**：
   - `Bridge B` 每拍齐砸 3 音 `0.95s` 硬切（增益高达 `0.90`）；
   - `C1` 连续 64 个 `0.36s` 短促截断三音块，缺乏踏板融合与渐强呼吸。
4. **尾声 `Coda`（8 小节）延音偏短**：
   - 旋律与低音重复脉冲缺少柔和踏板重叠，终曲 `Bbm9` 延音 `4.0s` 可进一步放舒缓至 `4.6s`。

---

## 2. 选定方案与验收标准

1. **保持 `heroStatSynth.ts` 与 `abMajorPianoScore.ts` 完全不变**，确保已获用户认可的《Are You Lost》听感 100% 不变。
2. **全面升级 `buildLawrenceFullScore()` 钢琴织体与演奏法（保留所有旋律骨架、和声与 5 页曲式）**：
   - **新增轻量声部辅助函数 `pushVoiced()`**（保持文件总行数低于 700 架构上限）：支持**高声部突出**（顶部主音 `1.0×`，下方内声部柔和退后 `0.50–0.58×`）、**左手低音根音稳健托底**、以及**确定性微错落琶音（Micro-roll）**。
   - **第 1 页前奏（Bars 1–15）**：整体回归坂本龙一标志性的温暖梦幻三角钢琴音区——右手降至 **`F5 / Eb5 / Bb5 / Ab5 / C6 / Db6`**（轻柔 *pp/p* 流动，`0.38–0.44` 重音 / `0.18–0.22` 织体底音），左手降至 **`Gb3–Db4` 温暖中低音和弦（微错落 `0.018s`、延音 `3.4s`）**，并在第 1 拍补入轻柔深沉的 **`Gb2 / Ab2 / F2 / Db2` 低音根音踏板锚点**，彻底告别 40 秒八音盒感；Bar 15 保留温暖低音阶梯下行衔接主旋律。
   - **`addThemeA` 主旋律（A1/A1b/A2/A3/C2/A4）**：所有右手复音和弦采用“顶音歌唱 + 内声部柔和退后 + `0.014s` 微错落”；`lhStyle` 全面延长踏板延音（`drive` 从 `0.42s` 截断改为 `0.85s` 温暖融合脉冲并补第 1 拍深低音根音）；动态上限收至 `1.02` 避免压缩器泵感。
   - **桥段 `Bridge B`**：全部 3 音和弦做顶音突出 + 微错落 `0.015s` + 踏板延音（`1.45s`），左手根音温暖托底（`2.6s`）。
   - **推进段 `C1`**：`0.36s` 干硬连击升级为 `0.68s` 踏板融合推进（顶音突出、微错落、*p → mf* 自然渐强），第 1 拍加深低音根音 `1.25s`。
   - **尾声 `Coda`**：旋律延音拉长至 `3.4–3.8s`，低音 `Bb1/Bb2` 温柔呼吸渐变，最终 `Bbm9` 轻滚琶音延音 `4.6s` 悠然收束。
3. **验收标准**：
   - `heroMelodyScores.ts` 行数 ≤700（满足 `CheckArchGuardrails` 基线）。
   - `landingStatItems.test.ts` 等全部单测、`typecheck`、`eslint`、`build` 与 8/8 门禁通过。
   - `heroStatSynth.ts` 与 `abMajorPianoScore.ts` 零改动。

---

## 3. 改动文件清单

- `frontend/src/app/data/heroMelodyScores.ts`（净 `-1` 行，保持 `< 700` 架构基线）：
  - `VoiceTuple` 与 `v()` 新增可选 `innerScale` 参数，实现高声部歌唱突出与内声部柔和退后。
  - **第 1 页前奏（Bars 1–15）**：右手由尖锐 `F6–Db7` 回归坂本龙一标志性的温暖梦幻音区 `F5–Db6`（轻柔 *pp/p* 流动）；左手降至 `Gb3–Db4` 微错落延音和弦，并在第 1 拍补入 `Gb2/Ab2/F2/Db2` 深沉根音踏板锚点。
  - **主旋律 `addThemeA`**：全面启用顶音突出 + `0.014s` 微错落 + 延长踏板延音；`drive` 高潮段由 `0.42s` 截断低音升级为 `0.88s` 温暖融合脉冲并补第 1 拍 `Gb1/Ab1/Bb1` 深低音根音，动态上限收敛至 `1.02`。
  - **桥段 `Bridge B`**：全部 3 音和弦做顶音突出、`0.015s` 微错落、`1.45s` 踏板延音与自然渐强，左手根音延至 `2.6s`。
  - **推进段 `C1`**：`0.36s` 干硬连击升级为 `0.68s` 踏板融合推进（*p → mf* 自然渐强），第 1 拍低音根音 `1.35s`。
  - **尾声 `Coda`**：旋律延音拉长至 `3.2–3.8s`，低音 `Bb1/Bb2` 温柔呼吸重叠，最终 `Bbm9` 轻滚琶音延音 `4.6s`。
  - `heroStatSynth.ts` 与 `abMajorPianoScore.ts` 保持零改动，确保已获认可的《Are You Lost》听感不变。

---

## 4. 实测验证结果

### Automated Verified

- **定向单测**（`frontend/`）：`npx vitest run tests/ui/landingStatItems.test.ts tests/ui/landingHeroRingCompass.test.ts tests/ui/landingFeatureDemoLink.test.ts tests/ui/landingVersionSourceOrder.test.ts` — 4 文件 / 18 用例全部通过（EXIT 0）。
- **类型与 lint**（`frontend/`）：`npm run typecheck` PASS（EXIT 0）；`npx eslint src/app/data/heroMelodyScores.ts --max-warnings=0` PASS（EXIT 0）。
- **仓库一致性门禁（8/8 PASS）**：`GATES=0,0,0,0,0,0,0,0`（结构树 1072/1072、文档、配置登记、领域依赖 TOTAL=0、Vue 范式 91、UI 约定、版本 `V3.7.59`、架构门禁 `TS>700=23/23`）。
- **构建**：`npm run build` PASS（10.52s，EXIT 0）。

### Needs Real-Device / Manual Verification

- 请刷新落地页点击切歌到《Merry Christmas Mr. Lawrence》，重点试听前 40 秒 12/8 前奏（告别八音盒尖锐感）、主歌与桥段呼吸、C1/C2 高潮饱满度，以及尾声 `Bbm9` 延音收束。

---

## 5. 迭代精修：消除浑浊感与发闷高音，提升三角钢琴清脆透明感

### 听感反馈与根因定位

用户试听后反馈：“不行，这个声音音色有些浑浊，不够清脆，需要调整，我感觉高音有问题”。

复核 `heroMelodyScores.ts` 与 `heroStatSynth.ts` 后发现两重叠加导致“浑浊 + 高音发闷”：

1. **谱面踏板延音跨小节/跨和弦严重重叠（浑浊主因）**：
   - `Lawrence` 前奏（每小节 `2.616s`）中 `bar.root` 延音 `3.4s`、`bar.lh` 延音 `3.1s`，直接跨进下一小节不同和弦；更严重的是 `F5` 与 `Eb5`（大二度）在 `218ms` 网格上各延音 `0.92s`，导致 4–5 个相邻二度音同时混响打架。
   - `addThemeA`、`Bridge B`、`C1`、`drive` 低音普遍延音超过小节/拍线 `0.5–1.0s`，低频和声持续淤积。
2. **合成器对高音区“三重压暗”导致发闷不清脆**：
   - `midi >= 84`（`C6/Db6`）的 `voiceFilter` 截止低至 `freq * 1.9`（~`2000 Hz`），同时母带 `comfortDip` 再切 `-4.2 dB @ 2100 Hz`，叠加 `feltRollOff: 3400 Hz`、`wetFilter: 1450 Hz / wetGain: 0.34` 与 `warmShelf: +3.6 dB @ 190 Hz`，导致低频肥厚浑浊、高音泛音被过度闷掉。

### 改进方案

1. **`heroStatSynth.ts` — 适度打开清晰度与高音泛音透明度（避免回到尖锐八音盒）**：
   - `voiceFilter`：高音 `midi >= 84` 提至 `clamp(freq * 3.2, 3200, 4800)`，中音 `clamp(freq * (accent ? 4.8 : 3.8), 1600, 4800)`，低音 `clamp(freq * 4.2, 420, 1650)`。
   - 母带 EQ：`warmShelf` 收敛 `+3.6 → +2.0 dB`、`mudTrim` 移至 `340 Hz` 加深 `-2.8 dB` 去浑浊、`comfortDip` 调整至 `2400 Hz / -2.2 dB`、`feltRollOff` 打开至 **`4800 Hz`**。
   - 混响收干提透：`HALL_DURATION_SEC: 2.6 → 2.05s`、`wetFilter: 1450 → 2050 Hz`、`wetGain: 0.34 → 0.22`。
   - 高音 `decayBase` 略收紧至 `clamp(1.95 * 2^(-(midi-60)/18.0), 0.48, 3.8)`。
2. **`heroMelodyScores.ts` — 严格“换和弦即换踏板”，恢复颗颗分明的清脆钢琴触键**：
   - 前奏（12/8, `2.616s`/小节）：`F5/Eb5` 织体收至 `0.28s` 清脆颗粒感，`top` 旋律音突出至 `0.78s / gain 0.66`，`root` 减至 `2.35s / gain 0.26`，`bar.lh` 有 `lh2` 时收至 `1.20s` 避免和弦互撞，`bar15` 下行收至 `0.36s` 清晰走音。
   - `addThemeA`（`2.608s`/小节）：八分旋律 `0.40s`、长音 `1.42s`；低音根音 `2.20s`、副拍 `0.95–1.15s`、`drive` 低音五度 `0.38s`（恢复利落律动）。
   - `Bridge B`：`rh` `0.72s`、`lh` `1.18s`；`C1`：`rh` `0.36s`、`bassOct` `0.95s / 0.34s`；`Coda`：旋律 `2.65s`、脉冲低音 `0.82s`、终曲 `Bbm9` `4.2s`。

### 本轮验证结果

- **Automated Verified**：
  - `vitest`（`landingStatItems` 等 4 文件 / 18 用例）：PASS（EXIT 0）
  - `npm run typecheck`：PASS（EXIT 0）
  - `eslint`（`heroStatSynth.ts`、`heroMelodyScores.ts` `--max-warnings=0`）：PASS（EXIT 0）
  - 仓库一致性门禁（8/8）：`GATES=0,0,0,0,0,0,0,0` 全部通过
  - `npm run build`：PASS（11.83s，EXIT 0）
- **Needs Real-Device / Manual Verification**：
  - 请刷新落地页试听两首曲目：重点感受《Merry Christmas Mr. Lawrence》前奏雨滴颗粒感、换和弦是否干净清透、高音（`C6/Db6`）是否清脆不闷不刺耳，以及《Are You Lost》是否同样更加通透好听。

---

## 6. 方案修正：两首曲目音色彻底解耦，《Merry》回归原本曲谱与晶莹钢琴音色

### 用户反馈

> “merry这个调的不好，不要模范另外一首歌了，就按照原本的调子和音色进行调整吧”

### 根因与修正思路

此前尝试让《Merry Christmas Mr. Lawrence》套用《Are You Lost》的温暖毛毡钢琴参数，并修改了前奏音区与踏板时值，反而破坏了它原本晶莹清脆、空灵通透的独特气质，也连带影响了共享合成器总线。

修正方案——**彻底解耦两首曲目的音色与总线，互不干扰**：

1. **`frontend/src/app/data/heroMelodyScores.ts`**：
   - 将 `buildLawrenceFullScore()` **完整还原为原本曲谱**（暂存基线原音区 `F6–Db7` 前奏、原主歌/桥段/推进/高潮/尾声织体与动态，零改谱、不模仿另一首）。
   - 扩展 `HeroTrackTimbre = 'piano' | 'crystalPiano' | 'marimba'`，仅将 `id: 'lawrence'` 的 `timbre` 设为 **`'crystalPiano'`**；`id: 'canon'`（《Are You Lost》）保持 **`'piano'`** 不变。
2. **`frontend/src/app/data/abMajorPianoScore.ts`**：**零改动**，完整保留用户认可的《Are You Lost》编配与表现。
3. **`frontend/src/app/composables/heroStatSynth.ts`**：
   - **`'piano'` 分支（《Are You Lost》专用）**：完整恢复到用户认可时的毛毡钢琴总线与缓冲参数（`HALL_DURATION_SEC=2.35`、`warmShelf +3.6@190`、`mudTrim -1.6@460`、`comfortDip -4.2@2100`、`feltRollOff=3800`、`wetFilter=1550`、`wetGain=0.32`、`stiffness 0.000045–0.00082`、`decayBase 1.85/14.5`、`feltAmp 0.14–0.22`、`knockAmp 0.05–0.095`）。
   - **`'crystalPiano'` 分支（《Merry》专用）**：基于 `HEAD` 原本的经典晶莹钢琴合成器（`triangle` + `sine` 微失谐副弦 + `H2/H3` 泛音 + 低音下偏弦 + 动态琴槌低通 + 双抽头大厅空气感残响），仅在其独立总线（`crystalBus`）上做克制精修：
     - 轻微收紧同度失谐（`1.0018 → 1.0011`、`0.9986 → 0.9990`），保留晶莹闪烁但消除颤抖跑音感；
     - 对极高音 `F6–Db7` 做温和 `hiTrim`（`>1500Hz: 0.56`, `>1100Hz: 0.70`, `>800Hz: 0.86`），清脆明亮不扎耳；
     - 增加轻微自然立体声声像展宽（`StereoPannerNode`）；
     - 双抽头残响微调为更干净通透的 `0.095s / 0.155s`、`wetFilter 2400 Hz`、`feedback 0.16`、`wetGain 0.18`，柔和胶合压缩（`threshold -14 / knee 14 / ratio 3.2`）。
   - `muteHeroSynth` / `cutHeroSynthTail` 同时覆盖两条总线，确保静音与切歌零残音残留。

### 本轮验证结果

- **diff 核验**：`git diff -- frontend/src/app/data/heroMelodyScores.ts` 仅改动 2 行（`HeroTrackTimbre` 新增 `'crystalPiano'` 及 `lawrence.timbre = 'crystalPiano'`），原曲谱 100% 完整还原；`abMajorPianoScore.ts` 零改动。
- **Automated Verified**：
  - `vitest`（`landingStatItems` 等 4 文件 / 18 用例）：PASS（EXIT 0）
  - `npm run typecheck`：PASS（EXIT 0）
  - `eslint`（`heroStatSynth.ts`、`heroMelodyScores.ts` `--max-warnings=0`）：PASS（EXIT 0）
  - 仓库一致性门禁（8/8）：`GATES=0,0,0,0,0,0,0,0` 全部通过
  - `npm run build`：PASS（9.51s，EXIT 0）
- **Needs Real-Device / Manual Verification**：
  - 请刷新落地页分别试听两首：确认《Are You Lost》回到你认可的温暖毛毡钢琴质感，《Merry Christmas Mr. Lawrence》回到原本晶莹清脆的调子与音色且更干净顺耳。

---

## 7. 定向优化：仅消除《Merry》前奏（Bars 1–15）八音盒感

### 用户反馈

> “merry的前奏部分，非常像八音盒，给我优化调整”

### 根因定位

仅针对 `buildLawrenceFullScore()` 的第 1 页 12/8 前奏（Bars 1–15，`cursor 0..180`），其余段落与《Are You Lost》保持零改动：

1. **音区悬空在八音盒频带**：原前奏右手为 `F6–Db7`（`1397–2217 Hz`），左手最高从 `Db4 (277 Hz)` 起步，整整 15 小节没有任何低音弦共鸣。
2. **`crystalPiano` 高音滤波偏尖**：`hammerFilter` 初始截止高达 `6800 Hz`（`freq * 6.0`）且 `0.008s` 偏脆起音，叠加 `triangle` 奇次谐波，使高频拨动感像八音盒金属梳齿。

### 改动方案（严格限缩范围）

1. **`heroMelodyScores.ts`（仅改 Section 1 前奏 Bars 1–15，主歌/桥段/高潮/尾声零改动）**：
   - 右手降低 1 个八度至真实钢琴高音歌唱区 **`F5–Db6`**（保留完全一致的旋律轮廓），`F5/Eb5` 织体收干为 `0.38s` 清脆颗粒（`0.24`），`top` 重音保持 `0.82s`（`0.54`）自然浮出。
   - 左手降低 1 个八度至 **`Gb3–F4`**（`0.015s` 微错落、换和弦前收干净），并在第 1 拍补入轻柔温暖的 **`Gb2 / Ab2 / F2 / Db2 / Eb2` 低音根音**（`2.35s / 0.30`），建立真实钢琴低音锚点且不浑浊。
   - Bar 15 同步将右手降 1 个八度至 `F5/Eb5/Bb5`，保留原低音和弦 `['Bb2','Bb3','F4','Db5']` 并把下行收干至 `0.42s` 利落接入主歌。
2. **`heroStatSynth.ts`（仅微调 `crystalPiano` 分支，`feltBus` /《Are You Lost》零改动）**：
   - `hammerFilter` 上限收至 `4400 Hz`，高音（`>900 Hz`）系数收柔至 `freq * 3.4`（去除八音盒金属尖刺，保留清脆琴音）。
   - 起音微柔化 `0.008 → 0.010s`。

### 本轮验证结果

- **Automated Verified**：
  - `vitest`（`landingStatItems` 等 4 文件 / 18 用例）：PASS（EXIT 0）
  - `npm run typecheck`：PASS（EXIT 0）
  - `eslint`（`heroStatSynth.ts`、`heroMelodyScores.ts` `--max-warnings=0`）：PASS（EXIT 0）
  - 仓库一致性门禁（8/8）：`GATES=0,0,0,0,0,0,0,0` 全部通过
  - `npm run build`：PASS（10.60s，EXIT 0）
- **Needs Real-Device / Manual Verification**：
  - 请刷新落地页切换到《Merry Christmas Mr. Lawrence》，重点试听前 40 秒 12/8 前奏是否从八音盒变成了清脆有低音支撑的真实钢琴前奏，同时确认主歌/桥段/高潮/尾声与《Are You Lost》均保持理想听感。

---

## 8. 参数微调：提升 `crystalPiano` 清脆度与琴键颗粒感

### 用户反馈

> “清脆度感觉不够”

### 调整（仅改 `crystalPiano` / `crystalBus`，曲谱与《Are You Lost》零改动）

- **利落起音**：`attack` 从 `0.010s` 收快至 `0.0045s`（无爆音前提下恢复清脆击弦感）。
- **打开初始琴槌瞬态亮度**：`hammerFilter` 上限从 `4400 → 6400 Hz`，系数提至 `freq > 900 ? 5.2 : 6.4`，并略抬高尾段收敛至 `freq * 1.9`（清亮而不持续刺耳）。
- **增强明亮泛音闪光**：`gainH2` `0.22 → 0.28`（`decay * 0.36` 利落收束）、`gainH3` `0.085 → 0.13`（`0.07s` 清脆起音 glint）。
- **高音平衡与空气感**：`hiTrim` 微抬至 `>1500: 0.62 / >1100: 0.78 / >800: 0.92`；`crystalBus` 残响低通从 `2400 → 3100 Hz`、`wetGain 0.18 → 0.21`。

### 本轮验证结果

- **Automated Verified**：`vitest`（`landingStatItems.test.ts` 9/9）、`npm run typecheck`、`eslint src/app/composables/heroStatSynth.ts --max-warnings=0`、`npm run build`（8.85s）及关键仓库门禁（`CheckStructureTree`、`CheckDocumentation`、`CheckArchGuardrails`、`CheckDomainDeps`）全部通过（EXIT 0）。
- **Needs Real-Device / Manual Verification**：请刷新落地页切到《Merry Christmas Mr. Lawrence》试听清脆度与颗粒感。
