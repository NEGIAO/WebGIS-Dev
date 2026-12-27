# 落地页首屏升级为 6 枚核心亮点卡片 + 6 音真实曲调编排

> **日期与时间**：2026-12-27（10:40+08:00）
> **状态**：已完成（6 枚核心亮点卡片 + 《卡农》灵感 6 音 64 步曲调编排 + 2 份 composable 抽离；前端校验全绿，核心门禁 8/8 PASS，`inlineVue>150=0`）
> **关联范围**：`frontend/src/app/data/landingConfig.ts`、`frontend/src/locales/core/zh-CN.ts`、`frontend/src/locales/core/en-US.ts`、`frontend/src/app/composables/useHeroRingMeteors.ts`（新增抽离）、`frontend/src/app/composables/useHeroStatSequencer.ts`（新增抽离）、`frontend/src/app/components/landing/LandingHeroSection.vue`、`Docs/Guide/frontend-structure.md`、`frontend/tests/ui/landingStatItems.test.ts`、`frontend/tests/ui/landingHeroRingCompass.test.ts`

---

## 1. 用户诉求与现状分析

用户确认采用**方案 1（全能六边形 6 枚核心亮点卡片）**，并将原本完全随机的 DJ 点击动画升级为**真实曲调编排**（由 Agent 自行挑选最契合项目气质的曲调风格供预览）。

现状排查：
- `HERO_STATS` 仅保留早期的 4 枚卡片（`2D/3D` / `400+` / `8` / `AI`），未能体现项目新增的两大核心亮点：**多坐标系支持（`CRS`）** 与 **三维物理云景仿真（`FX`）**。
- `LandingHeroSection.vue` 当前使用随机乐句生成器（`playDjPhrase`），缺少固定 BPM 节拍网格、明确旋律线、强弱力度层次和完整多小节乐段结构。
- `CheckArchGuardrails.py` 实测 `LandingHeroSection.vue` 内联 `<script>` 当前为 `435` 行（超过 `150` 行阈值），亟需将流星画布渲染与统计卡片编排逻辑抽离至独立 composable。

---

## 2. 选定方案与验收标准

### 2.1 六枚核心亮点卡片（方案 1）
1. **`2D/3D`**（`dual`）：`双引擎同源` / `Dual-engine sync`
2. **`400+`**（`basemaps`）：`底图与纠偏` / `Basemaps & rectify`
3. **`CRS`**（`crs`，新增）：`多坐标系支持` / `Multi-CRS engine` — 专属表盘微动效：经纬十字坐标准星（`linear-gradient` 十字标尺 + 轻微校准旋转脉冲 `stat-crs-lock`）
4. **`8`**（`analysis`）：`空间分析算子` / `Spatial operators`
5. **`FX`**（`fx`，新增）：`三维云景仿真` / `3D atmosphere & sim` — 专属表盘微动效：体积云柔光雾团流动呼吸（`stat-fx-drift`）
6. **`AI`**（`ai`）：`智能控图重建` / `AI control & GeoAI`

### 2.2 响应式排版（6 卡对称）
- **桌面端（>768px）**：`.hero-stats` 扩至 `max-width: 960px`、`gap: 0.5rem 1.45rem`，6 枚卡片单行水平展开并保持奇偶高低错落（类似琴键/推子）；入场延迟改为由中心向两侧扩散（3/4 `0.2s` → 2/5 `0.26s` → 1/6 `0.32s`）。
- **移动端（≤768px 与 ≤480px）**：改为整齐 `3 × 2` 网格，避免折行失衡，并移除冲突的旧 `flex: 1 1 40%` 规则。

### 2.3 真实 6 音曲调编排：《卡农》灵感五声电子琶音（124 BPM / 64 步 8 小节循环）
- **键位音高映射（五声音阶 + 高八度）**：`0=Do(2D/3D)` · `1=Re(400+)` · `2=Mi(CRS)` · `3=Sol(8)` · `4=La(FX)` · `5=Do'(AI)`。
- **8 小节完整乐段结构（`64` 个八分音符步长，基础步长 `242ms`，±10ms 微摇摆）**：
  - 1–2 小节（Intro 主题动机）：《卡农》式下行/回升旋律线；
  - 3–4 小节（对位律动）：低音锚点 + 高音双音和声回应；
  - 5–6 小节（Build-up 琶音爬升）：6 键上行与交错琶音波浪；
  - 7–8 小节（Chorus Drop 和弦高潮 + 收束留白）：三音/四音和弦齐跳，以主八度 `[0, 5]` 收束并留白 3 步循环。
- **3 档视觉力度（Velocity）**：`soft`（轻柔经过音）/ `mid`（标准主旋律音）/ `accent`（强拍与高潮和弦，更强弹幅与鎏金脉冲环）。
- **用户即兴合奏 & 生命周期**：点击任意卡片立即响应 `.is-pulsing` 且仅短暂屏蔽该卡自动拍 `720ms`；悬停避开当前卡片；`visibilitychange` 后台暂停；`prefers-reduced-motion: reduce` 不启动；卸载彻底清理全部定时器与监听。

### 2.4 模块抽离（修复 `CheckArchGuardrails.py`）
- 新增 `frontend/src/app/composables/useHeroRingMeteors.ts`：承载 HiDPI Canvas 锥形渐变流星绘制与主题监听。
- 新增 `frontend/src/app/composables/useHeroStatSequencer.ts`：承载 64 步乐谱、并发节拍调度、用户脉冲与生命周期清理。
- 瘦身 `LandingHeroSection.vue` 内联 `<script setup>` 至 `< 110` 行，消除 `inlineVue>150` 告警。
- 同步在 `Docs/Guide/frontend-structure.md` 登记两份新增 composable。

### 验收标准
1. 6 枚卡片（`2D/3D` / `400+` / `CRS` / `8` / `FX` / `AI`）在中英文下文案完整、独立变体样式与微动效齐全。
2. 桌面单排 6 枚高低错落、移动端 `3×2` 整齐网格。
3. 真实 64 步 8 小节乐谱循环运转，支持 `soft`/`mid`/`accent` 3 档视觉力度、多音和弦并发、用户点击随时合奏、悬停避让与 `prefers-reduced-motion` 保护。
4. 定向单测、`typecheck`、`eslint`、`build` 与 8 项仓库一致性门禁（含 `CheckArchGuardrails.py` `inlineVue>150=0`）全部通过。

---

## 3. 改动文件清单

- `frontend/src/app/data/landingConfig.ts`：`HERO_STATS` 扩充为方案 1 六枚核心亮点（`2D/3D`、`400+`、`CRS`、`8`、`FX`、`AI`）。
- `frontend/src/locales/core/zh-CN.ts` / `frontend/src/locales/core/en-US.ts`：更新中英文标签文案（`双引擎同源`、`底图与纠偏`、`多坐标系支持`、`空间分析算子`、`三维云景仿真`、`智能控图重建` 及对应英文）。
- `frontend/src/app/composables/useHeroRingMeteors.ts`（新增抽离）：承载背景三环 HiDPI Canvas 锥形渐变流星绘制与主题色 `MutationObserver`。
- `frontend/src/app/composables/useHeroStatSequencer.ts`（新增抽离）：承载 124 BPM / 64 步 8 小节《卡农》灵感六音曲调编排（`CANON_MELODIC_SCORE`）、3 档视觉力度（`soft` / `mid` / `accent`）、多音和弦并发、用户点击即兴合奏、悬停避让、`visibilitychange` 暂停恢复与卸载清理。
- `frontend/src/app/components/landing/LandingHeroSection.vue`：内联 `<script setup>` 瘦身至 87 行（消除 `inlineVue>150` 违规），新增 `crs`（经纬十字坐标准星 `stat-crs-lock`）与 `fx`（体积云柔光雾团 `stat-fx-drift`）专属微动效、3 档力度弹跳动画（`stat-dj-tap-soft` / `stat-dj-tap` / `stat-dj-tap-accent`）、桌面单排 6 枚错落布局及移动端 `3×2` 整齐网格。
- `Docs/Guide/frontend-structure.md`：登记新增的两份 composable。
- `frontend/tests/ui/landingStatItems.test.ts` / `frontend/tests/ui/landingHeroRingCompass.test.ts`：更新为 6 枚卡片渲染、力度态、64 步乐谱完整性及 composable 抽离断言。

---

## 4. 实测验证结果

### Automated Verified（最后一次代码编辑后实跑）

- **定向单测**（`frontend/`）：`npx vitest run tests/ui/landingStatItems.test.ts tests/ui/landingHeroRingCompass.test.ts tests/ui/landingFeatureDemoLink.test.ts tests/ui/landingVersionSourceOrder.test.ts` — 4 文件 / 11 用例通过（EXIT 0）。
- **前端检查与构建**（`frontend/`）：
  - `npx eslint src/app/data/landingConfig.ts src/locales/core/zh-CN.ts src/locales/core/en-US.ts src/app/composables/useHeroRingMeteors.ts src/app/composables/useHeroStatSequencer.ts src/app/components/landing/LandingHeroSection.vue tests/ui/landingStatItems.test.ts tests/ui/landingHeroRingCompass.test.ts --max-warnings=0`：PASS（EXIT 0）。
  - `npm run typecheck`：PASS（EXIT 0）。
  - `npm run build`：PASS（9.24s，EXIT 0）。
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
  - `CheckBundleBudget.py`：EXIT 1（`landing_view_gzip_kb` `17.92 > 14.20 kB`、`cesium_container_gzip_kb` `188.54 > 188.21 kB`、`entry_closure_gzip_kb` `86.12 > 86.02 kB`、`entry_js_gzip_kb` `23.88 > 23.87 kB`、`home_view_gzip_kb` `208.73 > 208.61 kB`）。

### Needs Real-Device / Manual Verification

- 桌面端查看 6 枚卡片（`2D/3D` / `400+` / `CRS` / `8` / `FX` / `AI`）单排错落比例、新增 `CRS` 十字准星与 `FX` 云雾微动效，以及《卡农》灵感 8 小节循环的轻/中/强力度与和弦视觉旋律感。
- 移动端（≤768px / ≤480px）确认 `3×2` 网格排版无拥挤与截断，点击切换 `is-active` 与外部收起正常。
- 实测随时点击任意卡片即兴合奏、悬停避让、后台标签页暂停及 `prefers-reduced-motion: reduce` 静态降级。

---

## 5. 迭代增强：卡片顶部音符气泡（复用 `footer-link-pop` 风格）

用户要求：**「加一个效果，hover 到卡片的时候，能显示六个音节；`footer-link-pop` 就行，顶部有六个音符」**。

- `frontend/src/app/components/landing/LandingHeroSection.vue`：新增 `STAT_NOTES = ['Do', 'Re', 'Mi', 'Sol', 'La', "Do'"]` 与 `@lucide/vue` 的 `Music` 图标（无 emoji）；在每张 `.stat-item` 顶部加入 `.stat-note-pop`（复用 `footer-pop` 阴影、圆角、底部小三角箭头与淡入上移过渡），在 `:hover` / `:focus-visible` / 触控 `.is-active` 时显现。
- `frontend/tests/ui/landingStatItems.test.ts`：补充 6 枚音符气泡渲染与样式断言。

### Automated Verified（本次增强后实跑）
- `npx vitest run tests/ui/landingStatItems.test.ts tests/ui/landingHeroRingCompass.test.ts`：2 文件 / 5 用例通过（EXIT 0）。
- `npx eslint src/app/components/landing/LandingHeroSection.vue tests/ui/landingStatItems.test.ts --max-warnings=0`：PASS（EXIT 0）。
- `npm run typecheck`：PASS（EXIT 0）。
- `python Scripts/CheckUiConventions.py`：PASS（内联 `<svg>` `12/12`，EXIT 0）。
- `python Scripts/CheckArchGuardrails.py --quiet`：PASS（`inlineVue>150=0`，EXIT 0）。
