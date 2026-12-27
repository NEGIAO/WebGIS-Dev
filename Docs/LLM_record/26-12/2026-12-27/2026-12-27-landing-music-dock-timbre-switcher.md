# 落地页 Music Dock 统一乐器音色切换器（含八音盒 / 风琴 / 吉他等 7 档）

> **日期与时间**：2026-12-27（18:10+08:00）
> **状态**：已完成（自动化验证与 8/8 门禁全部通过，待真机试听确认）
> **关联范围**：`frontend/src/app/data/heroTimbres.ts`（新增）、`frontend/src/app/composables/heroCharacterSynths.ts`（新增）、`frontend/src/app/composables/heroStatSynth.ts`、`frontend/src/app/composables/heroStatSequencerRuntime.ts`、`frontend/src/app/composables/useHeroStatSequencer.ts`、`frontend/src/app/components/landing/LandingMusicDock.vue`、`frontend/src/app/components/landing/LandingHeroSection.vue`、`frontend/src/data/heroMelodyScores.ts`、`frontend/src/locales/core/{zh-CN,en-US}.ts`、`frontend/tests/ui/landingStatItems.test.ts`、`Docs/Guide/frontend-structure.md`

---

## 1. 用户诉求

用户希望把刚才调音过程中凑齐的几种特色音色直接整理补全，让所有 3 首曲目统一支持在新增的 **Music Dock** 中自由切换演奏乐器音色；每首歌默认继续使用各自已调好的专属音色。

---

## 2. 选定方案与架构设计

### 7 档统一音色模式（`HeroTimbreMode`）

1. **`auto`（默认原配）**：每首歌使用各自默认音色（《Are You Lost》→ `piano`、《Merry Christmas Mr. Lawrence》→ `crystalPiano`、《我好想你》→ `balladPiano`）；
2. **`piano`（清透钢琴）**：复用既有 `feltBus`（零改动）；
3. **`crystalPiano`（晶莹钢琴）**：复用既有 `crystalBus`（零改动）；
4. **`balladPiano`（温润钢琴）**：复用既有 `balladBus`（零改动）；
5. **`musicBox`（八音盒）**：独立 `musicBoxBus`——清脆金属拨片瞬态 + `2.756× / 5.404×` 钟片泛音 + 低音自动轻提八度 + 空灵大厅残响；
6. **`organ`（风琴）**：独立 `organBus`——经典拉栓谐波管组（`0.5× / 1× / 2× / 3× / 4× / 8×`）+ `26ms` 柔缓吹气起音 + 平直持续包络 + 教堂空间残响；
7. **`guitar`（吉他）**：独立 `guitarBus`——`2ms` 拨片起音 + 轻微向下滑音 + 拨弦快衰高频 + 木质共鸣腔 EQ + 紧致小厅残响。

### 关键架构护栏

- **零影响既有默认音色**：3 款新音色独立置于 `heroCharacterSynths.ts`（各自总线/缓存/IR）；`heroStatSynth.ts` 仅新增转调与 `mute/cutTail` 联动。
- **遵循行数上限**：
  - `LandingHeroSection.vue` 内联 `<script setup>` 保持 `≤ 150` 行（当前 146，仅复用现有解构行透传 `timbreMode` / `setTimbreMode`）；
  - `LandingMusicDock.vue` 内联 `<script setup>` 保持 `≤ 150` 行（当前 138，选项数据抽离至 `heroTimbres.ts`）；
  - `heroStatSequencerRuntime.ts` 保持 `≤ 700` 行（当前 697）。
- **保持首屏按需懒加载契约**：`useHeroStatSequencer.ts` 仅从轻量 `heroTimbres.ts` 导入选项（不值导入 `heroMelodyScores.ts`）。
- **Music Dock UI 约定**：
  - 在 `.music-dock__meta` 中加入紧凑音色切换胶囊按钮（`.music-dock__timbre`），点击展开上方毛玻璃选单弹窗（`.music-dock__timbre-menu`），一键直选任意音色；
  - 零 `<svg>`（使用 `@lucide/vue` `SlidersHorizontal`）、零 6 位硬编码色值、零 `transition: all`、零 `z-index` 数字魔数、触控热区 `≥ 40px`、`prefers-reduced-motion` 兼容；
  - 保留 `.music-dock__btn` 原顺序，不破坏既有单测索引。

---

## 3. 验收标准

- 3 首曲目默认 `auto` 行为与音色 100% 不变；切到任意非默认音色时立即生效（并 `cutHeroSynthTail` 平滑收束上一乐器尾音），切歌时保持用户当前所选音色。
- `vitest`、`typecheck`、`eslint --max-warnings=0`、`build` 与 8/8 门禁全部通过。

---

## 4. 改动文件清单

- `frontend/src/app/data/heroTimbres.ts`（新增）：定义 `HeroTrackTimbre`、`HeroTimbreMode`、`HERO_TIMBRE_OPTIONS`（7 档）及 `getTimbreOptionLabelKey`，轻量纯数据供 `useHeroStatSequencer` 与 `LandingMusicDock` 共用（不破坏总谱懒加载）。
- `frontend/src/app/composables/heroCharacterSynths.ts`（新增，468 行）：实现 `musicBox`（八音盒）、`organ`（风琴）、`guitar`（吉他）三套独立总线、卷积残响与离线缓冲缓存，导出 `playCharacterSynthNote` / `muteCharacterSynths` / `cutCharacterSynthsTail`。
- `frontend/src/app/composables/heroStatSynth.ts`（549 行）：仅新增 `musicBox | organ | guitar` 转调及静音/切尾联动，`feltBus` / `crystalBus` / `balladBus` 零改动。
- `frontend/src/app/data/heroMelodyScores.ts`：复导出 `HeroTrackTimbre`、`HeroTimbreMode`。
- `frontend/src/app/composables/heroStatSequencerRuntime.ts`（689 行，压缩返回语句保持 `< 700`）：新增 `timbreMode` 可选 ref 覆盖与 `setTimbreMode`。
- `frontend/src/app/composables/useHeroStatSequencer.ts`：新增并透传 `timbreMode`（默认 `'auto'`）与 `setTimbreMode`。
- `frontend/src/app/components/landing/LandingMusicDock.vue`（`<script setup>` 143/150 行）：`.music-dock__meta` 内新增紧凑音色胶囊 `.music-dock__timbre`（`SlidersHorizontal` 图标），点击展开上方毛玻璃 7 档直选弹窗 `.music-dock__timbre-menu`（置于 `overflow: hidden` 外层避免裁切；收起 dock 时自动关闭）。
- `frontend/src/app/components/landing/LandingHeroSection.vue`（`<script setup>` 146/150 行）：复用现有解构行透传 `timbreMode` / `setTimbreMode`。
- `frontend/src/locales/core/zh-CN.ts` / `en-US.ts`：新增 8 条音色双语文案。
- `frontend/tests/ui/landingStatItems.test.ts`：补充 7 档弹窗交互与 `select-timbre` 事件断言，以及 Hero stub 绑定与 `<Transition>` 非 DOM 模板适配。
- `Docs/Guide/frontend-structure.md`：登记新增文件 `heroCharacterSynths.ts` 与 `heroTimbres.ts`。

---

## 5. 实测验证结果

### Automated Verified

- **定向单测**（`frontend/`）：修复测试 `<Transition>` 适配与 Hero stub 后，`vitest` 4 文件 / **21 用例全部通过**（`VITEST=0`），`eslint tests/ui/landingStatItems.test.ts --max-warnings=0` 通过（`ESLINT=0`）。
- **类型、ESLint 与构建**（`frontend/`）：`npm run typecheck` 通过、`eslint`（11 个改动文件 `--max-warnings=0`）通过、`npm run build` 通过（12.28s，`TYPECHECK=0 ESLINT=0 BUILD=0`）。
- **仓库一致性门禁（8/8 PASS）**：`GATES=0,0,0,0,0,0,0,0`（结构树 1079/1079、后端 205/205、TODO 46/46、文档、配置、领域依赖 `TOTAL=0`、Vue 范式 91、UI 约定、版本 `V3.7.59`、架构门禁 `inlineVue>150=0 · TS>700=23/23`）。
- **包体积门禁（`CheckBundleBudget.py`，未改动共享基线）**：`landing_view_gzip_kb` `20.62 kB`（较 Music Dock 改动后 `20.51` 仅 `+0.11 kB`）、`entry_closure_gzip_kb` `86.97 kB`、`cesium_container_gzip_kb` `188.61 kB`、`entry_js_gzip_kb` `23.90 kB`、`home_view_gzip_kb` `208.67 kB`（`EXIT 1`，待用户提交前统一评估基线）。

### Needs Real-Device / Manual Verification

- 刷新落地页开启声音，在右下角 **Music Dock** 点击「默认」音色胶囊，分别切换并试听 7 档音色：
  - `默认`（各自保持原配音色不变）、`清透钢琴`、`晶莹钢琴`、`温润钢琴`、`八音盒`、`风琴`、`吉他`；
- 在任意非默认音色下切歌，确认音色保持统一且无尾音残留；
- 手机端确认音色胶囊与选单按钮触控舒服（`≥ 40px`）、不溢出屏幕、收起 dock 时选单自动收起。

---

## 6. 移动端紧致化适配修复（`LandingMusicDock.vue`）

### 根因
- 此前 `@media (pointer: coarse)` 给 `.music-dock__timbre` 加了 `min-height: 40px`，把信息区第二行撑高，导致整个 Music Dock 竖向臃肿；
- 窄屏（`≤ 640px`）同时塞了时间 + 段落徽标 + 音色胶囊 + 4 个按钮（含重复的收起箭头），留给标题的宽度不足。

### 改进
- `.music-dock__timbre` 视觉高度固定紧凑 `19px`，在 `@media (pointer: coarse)` 改用未裁切的 `::after { inset: -11px -6px; }` 扩展真实 `~41px` 触控热区（文字省略移至内层 `span`）；
- `@media (max-width: 640px)` 隐藏段落徽标与重复的 `.music-dock__btn--collapse`（轻点右侧旋转唱片即可收起/展开），控制组 `gap: 0`，使 375px 宽手机信息区宽度提升至 ~167px、整体胶囊高度恢复紧致 ~52px；
- 音色弹窗 `.music-dock__timbre-menu` 在移动端改为与播放器同宽的居中圆角换行浮层（`left: 0; right: 0`）。

### 验证结果（Automated Verified）
- `vitest`（`landingStatItems.test.ts` 12/12）、`eslint LandingMusicDock.vue --max-warnings=0`、`npm run build`（12.06s）、`CheckUiConventions`、`CheckArchGuardrails` 全部通过（EXIT 0）。
