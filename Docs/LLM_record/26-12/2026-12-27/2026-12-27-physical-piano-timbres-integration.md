# 集成 4 种零依赖物理建模钢琴音色（《Merry》默认 D · 其余 A/B/C 加入可选音色）

> **日期与时间**：2026-12-27（21:10+08:00）
> **状态**：已完成（自动化验证与 8/8 门禁全部通过，待真机试听确认）
> **关联范围**：
> - 新增 `frontend/src/domains/common/music/services/synth/physicalPianoSynths.ts`
> - 修改 `frontend/src/domains/common/music/data/timbres.ts`
> - 修改 `frontend/src/domains/common/music/data/trackCatalog.ts`（仅将 `lawrence.timbre` 改为 `'feltGrand'`）
> - 修改 `frontend/src/domains/common/music/services/synth/pianoSynth.ts`
> - 修改 `frontend/src/locales/core/zh-CN.ts`、`frontend/src/locales/core/en-US.ts`
> - 修改 `Docs/Guide/frontend-structure.md`
> - **零改动保护**：`abMajorPianoScore.ts`（《Are You Lost》）、`missYouPianoScore.ts`（《我好想你》）、`balladPianoSynth.ts`、`characterSynths.ts`、`lawrencePianoSynth.ts`（保留供手动选择 `'crystalPiano'`）。

---

## 1. 选型决策

用户试听 4 引擎零依赖物理建模钢琴 A/B 对比 Demo 后明确指定：
- **《Merry Christmas Mr. Lawrence》默认采用 D（近场毛毡三角钢琴 `feltGrand`）**；
- **将其余 3 种物理建模方案集成到音乐 Dock 的可选音色下拉菜单**：
  - **A · `modalPiano`**（模态三角钢琴）：刚性弦非谐性 + 双阶段衰减 + 5 段云杉音板共振峰；
  - **B · `waveguidePiano`**（波导钢弦钢琴）：分数延迟波导环 + 双阶 1-order 全通色散 + 三弦耦合；
  - **C · `sympatheticPiano`**（交感共振钢琴）：Hunt-Crossley 非线性毛毡压缩力包络 + 抬起制音踏板后的开放五度/八度交感共振总线；
  - **D · `feltGrand`**（近场毛毡钢琴）：羊毛毡宽带触键噪 + 温暖箱体共振 + 1.85s 确定性立体声木质音板卷积 IR。

---

## 2. 方案与验收标准

1. **零新增依赖**：全部采用纯 Web Audio API + 离屏 `AudioBuffer` 物理建模渲染（与 Demo 一致，无外部采样文件与 WASM 依赖）。
2. **总线完全隔离**：`physicalPianoSynths.ts` 持有独立 `dryBus`、`masterGain`、`ConvolverNode`（1.85s 木质小厅 IR）、`sympBus`（交感共振反馈梳状线）及按 `engine:midi` 隔离的 `bufferCache`；同步暴露 `mutePhysicalPianoSynths` / `cutPhysicalPianoSynthsTail`。
3. **默认曲目映射**：`trackCatalog.ts` 仅将 `lawrence.timbre` 切换为 `'feltGrand'`；`canon`（`'piano'`）与 `missYou`（`'balladPiano'`）零变化。
4. **验收标准**：`physicalPianoSynths.ts` 与 `pianoSynth.ts` 均 ≤ 700 行；`vitest` 定向测试、`typecheck`、`eslint --max-warnings=0`、`frontend-structure.md` 同步与 8/8 仓库一致性门禁全部通过。

---

## 3. 改动文件清单

- **新增** `frontend/src/domains/common/music/services/synth/physicalPianoSynths.ts`：完整移植 Demo 中的 4 套零依赖物理建模钢琴引擎（`feltGrand`、`modalPiano`、`waveguidePiano`、`sympatheticPiano`），持有独立立体声木质小厅 IR（1.85s）、交感共振反馈梳状线与按 `engine:midi` 隔离的 `bufferCache`。
- **修改** `frontend/src/domains/common/music/data/timbres.ts`：新增 4 种音色 ID 并加入 `HERO_TIMBRE_OPTIONS`（共 11 项）。
- **修改** `frontend/src/domains/common/music/data/trackCatalog.ts`：将 `lawrence.timbre` 默认切换为 `'feltGrand'`（D · 近场毛毡钢琴）。
- **修改** `frontend/src/domains/common/music/services/synth/pianoSynth.ts`：新增 4 种物理钢琴路由，并在 `muteHeroSynth` / `cutHeroSynthTail` 中同步联动。
- **修改** `frontend/src/locales/core/zh-CN.ts`、`frontend/src/locales/core/en-US.ts`：补齐中英文音色名称。
- **修改** `frontend/tests/ui/landingStatItems.test.ts`：同步音色选项总数（`7 → 11`）及 `musicBox` 下标（`4 → 8`）。
- **修改** `Docs/Guide/frontend-structure.md`：登记 `physicalPianoSynths.ts`。

---

## 4. 实测验证结果

### Automated Verified

- **定向单测**（`frontend/`）：`npx vitest run tests/ui/landingStatItems.test.ts` — 23/23 通过（EXIT 0），其余 3 个 landing 相关测试文件 9/9 通过。
- **类型检查与 ESLint**（`frontend/`）：`npm run typecheck` PASS（EXIT 0）；`npx eslint ... --max-warnings=0` PASS（EXIT 0）。
- **仓库一致性门禁（8/8 PASS）**：`GATES=0,0,0,0,0,0,0,0`（结构树 1086/1086、后端 205/205、TODO 46/46、配置登记、领域依赖 `TOTAL: 0`、Vue 范式 92、UI 约定、版本 `V3.7.60`、架构门禁 `FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）。

### Needs Real-Device / Manual Verification

- 请刷新页面切换到《Merry Christmas Mr. Lawrence》确认默认即为 **D（近场毛毡钢琴）** 听感，并在音乐 Dock 音色菜单中试听切换 **模态三角钢琴（A）/ 波导钢弦钢琴（B）/ 交感共振钢琴（C）**。
