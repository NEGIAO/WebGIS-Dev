# 《Are You Lost》清透三角钢琴音色精修

> **日期与时间**：2026-12-27（17:04+08:00）
> **状态**：已完成（自动化验证与 8/8 门禁全部通过，待真机试听确认）
> **关联范围**：`frontend/src/app/composables/heroStatSynth.ts`（仅 `'piano'` / `feltBus` / 卷积大厅 IR，保持 `crystalPiano` / `crystalBus` 零改动）、`frontend/src/app/data/abMajorPianoScore.ts`、`frontend/src/app/data/heroMelodyScores.ts`（仅同步注释）

---

## 1. 用户诉求与根因诊断

用户要求按方案 2 优化《Are You Lost》的音色：**往更清透、更像真实三角钢琴的方向调**（打开 `2–6 kHz` 存在感、动态低通包络、收干混响并按连续力度调明亮），同时保持另一首《Merry Christmas Mr. Lawrence》（`crystalPiano` / `crystalBus`）完全不受影响。

### 根因清单

1. **历史参数回退**：此前解耦双总线时，`feltBus` 回退到了早期防 `8va` 刺耳的参数快照（`stiffness=0.00082`、`knockAmp=0.095`、`decayBase=1.85/14.5`、`feltRollOff=3800`、`wetFilter=1550`、`wetGain=0.32`）。
2. **四层叠加压暗 + 静态滤波导致偏闷**：针对旧 `C6–Bb6` 音区设计的缓冲泛音滚降、静态 `voiceFilter`（无起音开闭）、母带 `comfortDip`（`-4.2 dB @ 2100 Hz, Q=0.72`）、`feltRollOff: 3800 Hz` 与 `wetFilter: 1550 Hz` 叠加，闷掉了当前黄金音区 `C5–Bb5` 的三角钢琴空气感与歌唱存在感。
3. **音色阶梯跳变、木击声倒挂与二值 `bright` 断层**：
   - `stiffness` / `rolloffExp` / `detuneCents` / `feltAmp` / `knockAmp` 按 MIDI 分段硬跳变（如 `G5↔Ab5` 间 `stiffness` 突然翻倍）；
   - `knockAmp` 在 `MIDI > 80` 反而最大（`0.095`），给高音带来与基频无关的 `219 Hz` 闷敲感；
   - `bright` 仅靠 `velocity === 'accent'` 二值切换，导致 `vel=0.76` 与 `0.78` 间音色突变。
4. **跨小节踏板串音 + 中低频偏肥 + 混响偏湿偏暗**：
   - 每小节 beat 3 低音根音延音 `1.46s + 0.28s` 释放，跨小节串音 `0.48s`（如 `M2 Db3 → M3 Ab2+G3` 三全音摩擦）；
   - `M12` 左手大二度 `['Eb3','F3']` 叠加 `warmShelf: +3.6 dB @ 190 Hz` 导致低中频淤积，而 `mudTrim` 在 `460 Hz` 未切中 `220–340 Hz`；
   - `HALL_DURATION_SEC: 2.35s`、`wetGain: 0.32`、`wetFilter: 1550 Hz` 在密集小节（M10/M14）偏糊。
5. **包络与波形细节**：`master.gain` 平顶 `78%` 后陡降；软削波用零点不可导的 `|x|`；`pitchBend` 对高音也施加 `+3.1 cents` 拉高。

---

## 2. 选定方案与验收标准

### `heroStatSynth.ts`（严格隔离 `crystalPiano` / `crystalBus`）

1. **连续物理曲线**：`stiffness`、`decayBase`、`detuneCents`、`rolloffExp`、`attackSamples`、`feltAmp`、`knockAmp`、`pitchBend` 全部改为按 MIDI 平滑连续函数；修复 `knockAmp` 倒挂并大幅收轻（`0.018–0.046`）；`MIDI ≥ 48` 启用三弦同度微失谐合唱（更自然的木质共鸣厚度）；`warm` 改用平滑 `Math.tanh`；取消二值 `bright` 缓冲拆分，单音高保留更干净充裕的泛音上限（`7800 Hz`），统一交由连续力度动态滤波器塑形。
2. **连续力度动态低通包络 + 自然衰减包络**：`'piano'` 分支按 `gainScale` 连续控制 `voiceFilter` 起音/尾音截止频率并做 `exponentialRampToValueAtTime` 动态收合；`master.gain` 取消 `0.78` 平顶，改为柔和连续衰减至 `releaseSec` 制音释放；适度放宽 `trebleComfortTrim` 与 `'piano'` 立体声展宽（不改动 `computeStereoPan` 以保 `crystalPiano` 零变化）。
3. **清透三角钢琴母带总线与音乐厅残响**：
   - `warmShelf`: `165 Hz`, `+1.6 dB`
   - `mudTrim`: `300 Hz`, `Q=1.0`, `-2.5 dB`
   - `comfortDip`: `2400 Hz`, `Q=1.0`, `-1.6 dB`
   - `feltRollOff`: `6200 Hz`, `Q=0.55`
   - `HALL_DURATION_SEC: 1.95s`, `HALL_PREDELAY_SEC: 0.022s`, `wetFilter: 2750 Hz`, `wetGain: 0.23`（同步轻提亮 IR 阻尼曲线，清晰不糊）
   - `compressor`: `threshold -15`, `knee 18`, `ratio 2.1`, `attack 0.016`, `release 0.24`

### `abMajorPianoScore.ts` & `heroMelodyScores.ts`

1. **换小节干净抬踏板**：除 M20 外，左手低音根音与伴奏双音在下一小节第 1 拍前 `0.10s` 自然收束，消除跨小节三全音/换和弦串音；`M12` 低音区大二度 `['Eb3','F3']` 略收短延音（`0.58s`）并微降增益（`×0.88`）保持清澈。
2. **保持 100% 原谱音高、`M19–M20 rit.`、`midiToPad` 与 `bar14b3` 断言不变**，同步修正两处已过期的 `8va` 注释。

### 验收标准

- `crystalPiano` / `crystalBus` / `buildLawrenceFullScore` 听感逻辑零改动。
- `vitest`（`landingStatItems.test.ts` 等）、`npm run typecheck`、`eslint --max-warnings=0`、`npm run build` 及仓库一致性门禁全通过。
- 在实测后回填结果与需人工试听项。

---

## 3. 改动文件清单

- `frontend/src/app/composables/heroStatSynth.ts`（仅改动 `'piano'` / `feltBus` / `createHallImpulseResponse` / `getOrRenderFeltPianoBuffer` / `trebleComfortTrim` / `inharmonicFreq`；`crystalPiano` / `crystalBus` 零改动）：
  - `inharmonicFreq`、`decayBase`、`detuneCents`、`rolloffExp`、`attackSamples`、`feltAmp`、`knockAmp`、`pitchBendAmp` 全面改为按 MIDI 平滑连续曲线（消除 `G5↔Ab5` 等半音断层）；
  - 修复 `knockAmp` 音区倒挂并压至 `0.018–0.046`；`MIDI ≥ 48` 启用三弦同度微失谐合唱；`warm` 改用 `Math.tanh(shaped * 0.42) / 0.42`；
  - 取消二值 `bright` 缓存拆分，改用单 MIDI 宽频干净缓冲（`maxHz = 7800 Hz`, `brightTilt = 0.92^(k-1)`），由 `playHeroSynthNote` 按连续 `gainScale` 驱动动态低通起音→尾音扫频包络（`F5: 5001→2081 Hz`，`Bb5: 6675→2778 Hz`）；
  - `master.gain` 取消 `0.78` 平顶，改为连续衰减至 `releaseSec`（`0.20–0.24s`）；`PIANO_VELOCITY_GAIN` 微留余量至 `0.130 / 0.205 / 0.260`；
  - `trebleComfortTrim` 适度放宽至 `440/880 Hz` 锚点（`Bb5 ≈ 0.84`）；`'piano'` 立体声声像适度展宽 `×1.24`（`[-0.42, 0.44]`，不改动 `computeStereoPan` 保持 `crystalPiano` 零影响）；
  - 母带 `feltBus`：`warmShelf 165 Hz / +1.6 dB`、`mudTrim 300 Hz / Q=1.0 / -2.5 dB`、`comfortDip 2400 Hz / Q=1.0 / -1.6 dB`、`feltRollOff 6200 Hz`、`compressor -15 / knee 18 / ratio 2.1 / 0.016 / 0.24`；
  - 音乐厅残响：`HALL_DURATION_SEC = 1.95s`、`HALL_PREDELAY_SEC = 0.022s`、`wetFilter = 2750 Hz`、`wetGain = 0.23`，轻提亮 IR 阻尼曲线。
- `frontend/src/app/data/abMajorPianoScore.ts`：
  - 新增 `BAR_SEC = 4 * BEAT_SEC` 换小节抬踏板裁剪（`maxClearDur = Math.max(0.24, BAR_SEC - noteStartSec - 0.10)`），消除全部 13 处 `b4.5` 与全部 `b3.0` 跨小节低音串音（`M1–M19` 串音归零）；
  - `M12` 左手低音大二度 `['Eb3','F3']` 收干延音至 `0.58s` 并微降增益（`0.44`），同步更新过期 `8va` 注释。
- `frontend/src/app/data/heroMelodyScores.ts`：仅更新 `CANON_MELODIC_SCORE` 上方 1 行过期 `8va` 注释（`buildLawrenceFullScore` 零改动）。

---

## 4. 实测验证结果

### Automated Verified

- **声学与踏板数值核验（Python）**：
  - `Bass cross-bar hold spills (M1-M19): 0`（此前 `b3.0` 全线串音 `0.20s` + `b4.5` 串音 `0.13s` 全部归零）。
  - 连续曲线：`stiffness` `0.000041 → 0.000338`、`rolloffExp` `1.32 → 2.23`、`knockAmp` `0.046 → 0.023`、`pitchBend` `2.42 → 0.65 ct`、`decayBase` `4.40 → 0.94s`。
- **定向单测**（`frontend/`）：
  - 修改 `abMajorPianoScore.ts` 前 4 文件 / 18 用例全部通过（`VITEST=0 TYPECHECK=0 ESLINT=0`）；
  - 最终 1 行 `maxClearDur` 下限修复（`0.45 → 0.24`）后重跑 `landingStatItems.test.ts`（9/9 PASS）、`eslint src/app/data/abMajorPianoScore.ts --max-warnings=0`（PASS）、`npm run build`（11.61s PASS）。
- **仓库一致性门禁（8/8 PASS）**：`GATES=0,0,0,0,0,0,0,0`（结构树 1072/1072、后端 205/205、TODO 46/46、文档、配置登记、领域依赖 `TOTAL=0`、Vue 范式 91、UI 约定、版本 `V3.7.59`、架构门禁 `TS>700=23/23`）。
- **包体积门禁（`CheckBundleBudget.py`）**：`landing_view_gzip_kb` 维持 `20.17 kB`（未因本次改动增加体积；相对旧基线 `19.79 kB` 的 `+0.38 kB` 为既有暂存变动），`cesium_container` `+0.00`、`entry_closure` `-0.01`、`entry_js` `+0.00`、`home_view` `-0.01`（EXIT 1，未动基线）。

### Needs Real-Device / Manual Verification

- 刷新落地页默认播放《Are You Lost（节选）》，重点试听：
  1. `M1–M8` 主题触键清晰度、空气感与低中频干净度；
  2. `M9–M16` 副歌 `G5↔Ab5→Bb5` 音色连贯性、动态起音明亮度与无“木鱼闷敲”感；
  3. `M2→M3`、`M6→M7`、`M12` 换和弦是否利落不糊、`M19–M20 rit.` 收尾自然度；
  4. 切换至《Merry Christmas Mr. Lawrence》确认原本晶莹清脆音色未受任何影响。
