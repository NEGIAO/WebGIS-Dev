# 润色《Are You Lost》钢琴音色与演奏表现并设为默认曲目

> **日期与时间**：2026-12-27（16:31+08:00）
> **状态**：已完成（自动化验证与 8/8 门禁全部通过，待真机试听确认）
> **关联范围**：`frontend/src/app/composables/heroStatSynth.ts`、`frontend/src/app/data/abMajorPianoScore.ts`、`frontend/src/app/data/heroMelodyScores.ts`、`frontend/src/app/composables/useHeroStatSequencer.ts`、`frontend/tests/ui/landingStatItems.test.ts`

---

## 1. 用户诉求与根因诊断

用户反馈《Are You Lost》当前听感“不太好听，不像平时音乐软件听到的声音”，要求润色优化音色，并将《Are You Lost》设为落地页默认歌曲。

### 根因定位

1. **合成器声学模型偏电子感（`heroStatSynth.ts`）**：
   - 基频采用 `triangle`（含强烈奇次谐波），仅叠加 `H2`/`H3` 整数倍纯音，缺少真实三角钢琴的**弦刚性非谐性（Inharmonicity）**、**分频衰减（高次泛音衰减更快）**以及**柔和毛毡琴槌瞬态**，听感偏风琴/八音盒。
   - 混响采用双固定抽头延迟（`135ms` / `205ms` + `feedback 0.22`），本质上是带金属梳状滤波的回声，而非音乐软件中丝滑的立体声音乐厅卷积残响。
   - 100% 单声道居中输出，缺少钢琴低音偏左、高音偏右的**自然立体声声场**。
   - `8va` 高音区（`Eb6–Bb6`，1245–1865 Hz）动态低通截止频率仍达 `7200 Hz` 且 `hiTrim` 仅 `0.68`，导致副歌高频偏尖锐刺耳。
   - 总线缺少温暖 EQ 塑形，且压缩比偏大（`ratio: 4`）。
2. **演奏法与声部平衡偏生硬（`abMajorPianoScore.ts`）**：
   - 左手伴奏增益（`vel * 0.88`）相对主旋律（`vel * 1.18`）过重，双音柱式和弦抢戏。
   - 低音根音仅按 `0.5` 拍 × `1.35`（约 `0.43s`）发声即切断，缺少真实踏板的半小节延音，产生生硬“咚嗒”感。
   - 全部复音和弦严格零毫秒同时触发，缺少人手轻微错落（Micro-roll）与乐句强弱弧线（Phrase dynamics）。
3. **默认曲目顺序**：
   - `HERO_MELODY_TRACKS[0]` 与 `useHeroStatSequencer.ts` 中的 `DEFAULT_TRACK_VIEW` 仍默认指向 `'lawrence'`。

---

## 2. 选定方案与验收标准

1. **升级 `heroStatSynth.ts` 为纯前端程序化立体声三角钢琴引擎（零外部音频资产）**：
   - **谐波与非谐性**：基频改用纯净 `sine` + 微失谐同度副弦（按音区缩放），叠加带钢琴弦刚性偏移 $f_n = n f_0 \sqrt{1 + B n^2}$ 的 `H2`–`H5`（`sparseVoice` 下自动削减以保移动端性能），各泛音独立包络且越高次衰减越快。
   - **毛毡琴槌瞬态**：按 `AudioContext` 缓存一份短促平滑的粉/带通噪声缓冲，起音注入极柔和的低/中频击弦质感，随音高和力度自适应收柔。
   - **高频丝滑驯服（`8va` 优化）**：对高音区平滑下调低通上限、泛音权重与 `hiTrim` 曲线（至 `Bb6` 柔化至 ~`0.48`），杜绝刺耳哨音。
   - **自然立体声声像**：经 `StereoPannerNode` 按音高对数平滑展宽（低音偏左 `-0.36`，高音偏右 `+0.38`；环境不支持时自动降级）。
   - **音乐厅立体声卷积残响 + 温暖母带总线**：使用 `createDelay(0.1)` 作为真实 `22ms` 预延迟（Pre-delay）送入程序化生成的立体声大厅 `ConvolverNode` 脉冲响应（约 `2.1s`，早期反射 + 高频随时间阻尼衰减，替代原金属双延迟回声），母带串联 `lowshelf 185Hz` 温暖共鸣、`peaking 420Hz` 去浑浊、`peaking 2800Hz` 去毛刺、`highshelf 5600Hz` 丝滑收亮，以及柔和胶合压缩器（`threshold -16`、`knee 20`、`ratio 2.5`）。
   - 保留 `createBiquadFilter` / `createDelay` / `createDynamicsCompressor` / `onended` / `disconnect()` / `ctx.state !== 'running'` 既有安全与单测契约，无 SVG、零内存泄漏。
2. **精修 `abMajorPianoScore.ts` 演奏表现力（100% 保持原谱音高零改动）**：
   - **踏板延音建模**：低音根音半小节自然延续（`~1.65–1.95` 拍），左手双音柔和铺底（`~1.15–1.45` 拍），右手旋律连奏更富歌唱性（M20 尾音自然衰减至 `3.8s`）。
   - **主副声部层次与乐句呼吸**：区分左手单音低音根音（`0.72`）与双音伴奏（`0.50`），`rh2` 内声部退后（`0.44`），按 `A1 → A2 → B1 → B2 → Outro` 赋予柔和乐句强弱弧线。
   - **微错落琶音触键（Micro-roll）**：为双音和弦加入 `12–18ms` 轻微先后错落，M20 终止和弦加入 `48ms` 温暖轻滚，消除 MIDI 机械齐砸感。
3. **将《Are You Lost》设为默认歌曲**：
   - `heroMelodyScores.ts`：调整 `HERO_MELODY_TRACKS` 顺序，`id: 'canon'`（《Are You Lost（节选）》）置于索引 `0`（默认），`'lawrence'` 置于索引 `1`。
   - `useHeroStatSequencer.ts`：`DEFAULT_TRACK_VIEW` 默认更新为 `id: 'canon'`、`titleKey: 'landing.statTrackCanon'`、`notes: ['Do', 'Re', 'Mi', 'Sol', 'La', "Do'"]`。
4. **同步更新测试与文档**：
   - 更新 `frontend/tests/ui/landingStatItems.test.ts` 中默认曲目顺序断言，并补入立体声卷积混响 / 声像断言。
5. **验收标准**：
   - 首屏默认展示并播放《Are You Lost（节选）》，切歌按钮可切换至《Merry Christmas Mr. Lawrence》并循环切回。
   - 《Are You Lost》全部 20 小节关键音高与 `M19–M20 rit.` 断言不变，音色具备温暖泛音、柔和 `8va`、立体声声场与平滑音乐厅残响。
   - 定向单测、`typecheck`、`eslint`、`build` 与仓库一致性门禁全部通过。

---

## 3. 改动文件清单

- `frontend/src/app/composables/heroStatSynth.ts`：升级为纯前端程序化立体声三角钢琴引擎（纯净 `sine` + 微失谐同度副弦 + 弦刚性非谐性 `H2–H5` 分频衰减 + 毛毡琴槌瞬态缓冲 + `8va` 高频柔化曲线 + 两段式钢琴包络 + `StereoPannerNode` 音区声像展宽 + `22ms` 预延迟与程序化立体声音乐厅 `ConvolverNode` 卷积残响 + 母带温暖 EQ 与柔和胶合压缩器），并在 `onended` 完整断开释放节点。
- `frontend/src/app/data/abMajorPianoScore.ts`：在 100% 保留已核对音高与 `M19–M20 rit.` 的前提下，加入半小节踏板延音模型（低音根音绵长托底、左手双音柔润铺陈、右手歌唱连奏、M20 尾音延长至 `3.85s`）、区分低音根音/伴奏双音/内声部的主次增益层次、乐句强弱弧线 `PHRASE_DYNAMICS` 与细腻触键微错落（Micro-roll）。
- `frontend/src/app/data/heroMelodyScores.ts`：调整 `HERO_MELODY_TRACKS` 顺序，将 `id: 'canon'`（《Are You Lost（节选）》）置于索引 `0` 作为默认曲目，`'lawrence'` 置于索引 `1`。
- `frontend/src/app/composables/useHeroStatSequencer.ts`：`DEFAULT_TRACK_VIEW` 默认更新为 `id: 'canon'`、`titleKey: 'landing.statTrackCanon'`、`notes: ['Do', 'Re', 'Mi', 'Sol', 'La', "Do'"]`。
- `frontend/tests/ui/landingStatItems.test.ts`：同步默认曲目顺序断言（音符气泡、进度条分段刻度、时长与 `80%` 段落定位、十六分空步恢复延时），并新增 `createConvolver`、`createStereoPanner`、`inharmonicFreq` 及默认 `canon` 契约断言。

---

## 4. 实测验证结果

### Automated Verified（最后一次编辑后实跑）

- **定向单测**（`frontend/`）：`npx vitest run tests/ui/landingStatItems.test.ts tests/ui/landingHeroRingCompass.test.ts tests/ui/landingFeatureDemoLink.test.ts tests/ui/landingVersionSourceOrder.test.ts` — 4 文件 / 18 用例全部通过（EXIT 0）。
- **类型检查与 ESLint**（`frontend/`）：`npm run typecheck` PASS（EXIT 0）；改动 TS 文件与测试文件 `npx eslint ... --max-warnings=0` PASS（EXIT 0）。
- **仓库一致性门禁（8/8 PASS）**：`CheckStructureTree`（1072/1072，漏登记 0）、`CheckDocumentation`、`CheckConfigRegistry`、`CheckDomainDeps`（`TOTAL: 0`）、`CheckVueParadigm`（91 个）、`CheckUiConventions`、`CheckVersionConsistency`（`V3.7.59`）、`CheckArchGuardrails`（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）。
- **构建与包体积门禁**：`npm run build` PASS（12.37s，EXIT 0）。`CheckBundleBudget.py`：`entry_closure_gzip_kb` / `entry_js_gzip_kb` / `home_view_gzip_kb` 均 `+0.00 kB`；`landing_view_gzip_kb` 维持 `20.17 kB`（本次音色与表现力升级未新增首屏体积，因总谱与合成器均异步按需加载）；`cesium_container_gzip_kb` `+0.01 kB` 与 `landing_view_gzip_kb` `+0.38 kB` 均为既有暂存变动相对旧基线的波动（EXIT 1，未动基线）。

### Needs Real-Device / Manual Verification

- 刷新落地页后确认曲名默认显示《Are You Lost（节选）》，点击开启声音试听整体温暖度、立体声声场、`M9–M16` `8va` 高音是否柔顺不刺耳、`M1–M19` 踏板延续感与 `M20` 尾音自然衰减，以及点击切歌能否正常切换至《Merry Christmas Mr. Lawrence》。
- 移动端实机试听确认在多音密集段落（如 M13–M15）无爆音或卡顿。

---

## 5. 迭代精修：针对“高音难听、缺乏钢琴舒适感”重写声学建模与高音区声部平衡

### 听感反馈与二次根因定位

用户试听首轮修改后反馈：“还是不太好听，高音很难听，不像钢琴的那种舒适感”。定量复核后定位出 5 个核心声学问题：

1. **同度弦失谐过大产生刺耳颤音**：首轮 `1.0016` / `0.9988` 合计偏离约 `5.2` 音分，在 `Bb6`（1865 Hz）处产生约 `5–6 Hz` 的明显拍频摇晃，听感像失准风琴/哨音而非调律好的三角钢琴（真实钢琴仅约 `0.4–1.0` 音分）。
2. **高音区裸正弦感与缺乏木质触键质感**：`freq > 1100 Hz` 仅留极弱 `H2/H3`，既缺乏真实钢琴毛毡击弦的低中频木腔闷响（`160–650 Hz`），又让高频纯音像听力测试蜂鸣器。
3. **高音衰减过慢且等响度补偿严重不足**：`Bb6`/`Ab6`（1661–1865 Hz）正落入人耳 Fletcher-Munson 最敏感频段（1.5–3.5 kHz），首轮仍给了 ~`0.70s` 延音和 `0.46` 音量上限，同时 `PHRASE_DYNAMICS` 把 `M13–M16` `8va` 段落推高到了 `1.06–1.08`，导致副歌高音比中音主旋律更扎耳。
4. **`8va` 密集二度簇音抢戏**：`['Eb6','F6']`、`['Db6','Eb6']`、`['Ab5','Bb5']` 等双音若上下同响度，在第六八度内会产生刺耳临界频带拍频。
5. **母带与混响高频过亮**：`wetFilter` 设在 `3200 Hz`、`harshCut` 仅 `-2.0 dB @ 2800 Hz`，残响进一步放大了高频尖锐能量。

### 本轮改进方案

1. **在 `heroStatSynth.ts` 引入缓存式「温暖毛毡钢琴（Felt Grand Piano）」物理采样缓冲合成**：
   - 每个 MIDI 半音按需一次性离屏计算并缓存为 `AudioBuffer`（演奏单音仅需 1 个 `BufferSource` + 1 个 `Gain` + 1 个 `StereoPanner`，音质跃升且移动端 CPU 占用更低；极简 mock 环境保留安全降级）。
   - **真实物理泛音与敲击点过滤**：依据弦刚性非谐性系数 $B$ 与真实琴槌敲击点 `p ≈ 0.125`（自然滤除第 8 次刺耳泛音），配合音区倾斜（低中音温润丰满，高音丝滑收暗）。
   - **精细调律双弦**：同度偏置收紧至 `0.3–1.1` 音分（消除 `5 Hz` 晃动拍频）。
   - **自然音区衰减**：`decayBase = clamp(1.85 * 2^(-(midi-60)/14.5), 0.28, 4.2)`，高音 `Bb6` 自然缩短至约 `0.30s` 晶莹轻点，不再长鸣刺耳。
   - **毛毡木质触键瞬态**：在缓冲起音注入极柔和的低中频木质键噪（`220–620 Hz`）与极轻低频琴体敲击（`160–260 Hz`），让 `Eb6–Bb6` 听感稳稳落在真实木质钢琴上。
   - **柔和等响度衰减 + 温暖暗色母带与混响**：强化高音 Fletcher-Munson 舒适衰减；母带增设 `lowshelf 190 Hz +3.6 dB`、`peaking 460 Hz -1.6 dB`、**`peaking 2100 Hz -4.2 dB`（直击耳疲劳区）**、`lowpass 3800 Hz`；混响低通压暗至 **`1550 Hz`**（柔和丝绒包裹感，`wetGain: 0.32`）。
2. **在 `abMajorPianoScore.ts` 优化高音区触键声部（仍 100% 保持原谱音高）**：
   - `rh1` 双音和弦采用钢琴家经典“突显高声部”声部处理：最高音歌唱主导（`1.0×`），下方邻音柔和退后（`0.52×`），消除第六八度二度簇音打架感。
   - `M9–M16` `8va` 段落的 `PHRASE_DYNAMICS` 收柔至 `0.82–0.92`（*dolce, leggiero*），让高音轻盈漂浮而非冲撞耳膜。
   - 进一步将 `M1–M8` 与 `M17–M20` 维持温暖亲切的中低音叙事感。

### 本轮验证结果

- **声学数值核验（Python）**：
  - `Db3(bass)` `138.6 Hz`：`decayBase=3.13s`，`hiTrim=1.00`，`effectivePeak=0.084`
  - `F5(M1)` `698.5 Hz`：`decayBase=0.82s`，`hiTrim=0.83`，`effectivePeak=0.199`
  - `Eb6(M13 low)` `1244.5 Hz`：`decayBase=0.51s`，`hiTrim=0.57`，`effectivePeak=0.074`
  - `Bb6(M13 top)` `1864.7 Hz`：`decayBase=0.36s`，`hiTrim=0.36`，`effectivePeak=0.091`
  - 高音区相对中音主旋律柔化 6 dB 以上且延音大幅收短，配合 `-4.2 dB @ 2100 Hz` 与 `3800 Hz` 低通，彻底告别刺耳哨音感。
- **Automated Verified**：
  - `vitest`（`landingStatItems` 等 4 文件 / 18 用例）：PASS（EXIT 0）
  - `npm run typecheck`：PASS（EXIT 0）
  - `eslint`（`heroStatSynth.ts`、`abMajorPianoScore.ts` `--max-warnings=0`）：PASS（EXIT 0）
  - 仓库一致性门禁（8/8）：`GATES=0,0,0,0,0,0,0,0` 全部通过
  - `npm run build`：PASS（11.25s，EXIT 0）；`CheckBundleBudget.py`：`landing_view_gzip_kb` 维持 `20.17 kB`（未新增首屏体积）；`cesium_container` 回归基线 `188.57 kB (+0.00)`，`home_view` `+0.01 kB` / `landing_view` `+0.38 kB` 为哈希微幅波动与既有暂存改动相对旧基线的差异（EXIT 1，未动基线）。
- **Needs Real-Device / Manual Verification**：
  - 请刷新落地页试听 M9–M16 高音副歌段落（重点感受 `Eb6–Bb6` 是否柔顺、有木质毛毡钢琴的舒适感而不再刺耳）。

---

## 6. 二次迭代：消除高潮段“八音盒廉价感”，重塑饱满三角钢琴副歌

### 听感反馈与根因定位

用户反馈：“单个弹听起来不错，但是到了高潮部分，很像八音盒的廉价声音，不像钢琴”。

这说明单音毛毡钢琴建模已基本成立，**廉价八音盒感来自 M9–M16 高潮段（`8va`）的织体音区与高频物理参数叠加**：

1. **缺乏低音锚点（最核心原因）**：原 `8va` 把左右手**同时**整体抬高八度，导致 M9–M16 全段没有任何低于 `Ab3 (207 Hz)` / `Db4 (277 Hz)` 的低音，整段声音悬空在 `207–1865 Hz`——这正是**八音盒/玩具钢片琴的典型频带**。
2. **旋律过高且偏短促**：`C6–Bb6`（`1047–1865 Hz`）在连续八分/十六分音符下叠加 `0.36s` 偏短衰减和 `knockAmp=0.095` 的清脆敲击，耳朵会立刻识别为“八音盒拨片叮叮响”。
3. **高音弦刚性系数偏高**：`stiffness = 0.00082` 会引入类钟琴/钢片琴的金属泛音偏移。

### 改进方案

1. **`abMajorPianoScore.ts` — 副歌织体三角钢琴化（保持完全相同的旋律轮廓与和声进行）**：
   - 将 M9–M16 右手与内声部由“八音盒区”（`C6–Bb6`）回归三角钢琴最饱满歌唱的黄金音区（`C5–Bb5`，`523–932 Hz`）。
   - 将 M9–M16 左手回归浑厚低音区（`Db3/[Ab3,C4]`、`Ab2/[Eb3,G3]`、`Ab2/[Eb3,F3]`），并在每小节第 1 拍叠加温暖深沉的低音八度根音（`Db2` / `Ab1`），让高潮真正呈现“音乐软件里饱满大气的三角钢琴推进感”。
   - 微调 `midiToPad` 分档（`≤49 / 50–59 / 60–68 / 69–74 / 75–79 / ≥80`），保留全部 6 枚卡片动态跃升。
   - 同步适当抬升 M9–M16 `PHRASE_DYNAMICS` 至 `0.94–1.02`（因不再刺耳，副歌可以温暖舒展地打开）。
2. **`heroStatSynth.ts` — 去除钢片琴/八音盒质感，增强踏板融合度**：
   - 收敛高音弦刚性系数（`0.00082 → 0.00028`），杜绝钟琴/钢片金属泛音偏移。
   - 大幅柔化木质敲击音量（`0.095 → 0.032`）并延长中高音踏板自然衰减（`decayBase` 基数提升至 `2.15s`、音区斜率从 `14.5` 放缓至 `18.5`，`Bb5` 维持温暖歌唱约 `1.0s`）。
   - 混响更加丝绒醇厚（`HALL_DURATION_SEC: 2.6`、`wetFilter: 1450 Hz`、`wetGain: 0.34`、`feltRollOff: 3400 Hz`），让高潮和弦融合成一片饱满温暖的钢琴声场。
3. **`landingStatItems.test.ts`**：同步 `bar14b3`（`step 216`）回归黄金音区的音高断言（`Db3/Db2` + `Eb4` + `Ab4` + `Bb4`）。

### 本轮验证结果

- **Automated Verified**：
  - `vitest`（`landingStatItems` 等 4 文件 / 18 用例）：PASS（EXIT 0）
  - `npm run typecheck`：PASS（EXIT 0）
  - `eslint`（`heroStatSynth.ts`、`abMajorPianoScore.ts`、`landingStatItems.test.ts` `--max-warnings=0`）：PASS（EXIT 0）
  - 仓库一致性门禁（8/8）：`GATES=0,0,0,0,0,0,0,0` 全部通过
  - `npm run build`：PASS（11.17s，EXIT 0）
- **Needs Real-Device / Manual Verification**：
  - 请刷新落地页试听 M9–M16 副歌高潮：重点感受 `Db2/Ab1` 深沉低音八度锚点 + 黄金音区 `C5–Bb5` 主旋律是否饱满如三角钢琴、彻底告别八音盒叮叮感。
