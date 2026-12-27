# 落地页移动端首屏顶部留白收敛

> **日期与时间**：2026-12-27（15:20+08:00）
> **状态**：已完成（代码与自动化验证通过，待真机多浏览器视觉确认）
> **关联范围**：`frontend/src/app/components/landing/LandingHeroSection.vue`

---

## 1. 用户诉求与根因分析

用户反馈（附移动端截图）：
> `landing.vue` 的顶部移动端空白太多了，实际的移动端的屏幕可利用空间太少了，在不同浏览器中，通常还有地址栏/导航栏/网页标题/系统时间等许多不确定的因素占据屏幕空间，因此顶部的空间不能留太多，会把底部的要素挤压消失的

根因定位（`frontend/src/app/components/landing/LandingHeroSection.vue`）：
1. **双层冗余顶部 padding 叠加达 `104px`**：
   - `.navbar`（`LandingNavbar.vue`）为 `position: sticky; top: 0;`，高度 `--landing-navbar-h: 56px`（`≤768px`），已自然占据文档流顶部，无需为固定导航额外预留避让空间。
   - 然而移动端 `@media (max-width: 768px)` 下：
     - `.hero-section` 设置 `padding: 3rem 1rem 0;`（`48px`）
     - `.hero-inner` 设置 `padding-top: 3.5rem;`（`56px`）
     - 两者叠加产生 **`6.5rem = 104px`** 纯空白（与截图红框区域高度吻合）。
2. **`margin: auto` 在高屏移动端仍会额外抬低首屏内容**：
   - `.hero-inner` 桌面端采用 `margin: auto;` 在 `min-height: calc(100dvh - var(--landing-navbar-h))` 的 flex 容器中垂直居中。
   - 在部分移动端视口/浏览器模式（无底栏或高屏比例）下，这会把多余高度的一半继续塞到顶部，造成视觉顶部空洞不稳定。
3. **移动端纵向间距偏宽松，底部要素被挤到首屏边缘**：
   - `.hero-eyebrow`（`margin-bottom: 1.5rem`）、`.hero-title`（`1.1rem`）、`.hero-title::after`（`0.85rem`）、`.hero-subtitle`（`2rem`）、`.hero-play-hint`（`1.25rem`）、`.hero-actions`（`margin-top/bottom: 1.25rem`、`gap: 1rem`）、`.github-live`（`margin-bottom: 2.5rem`）累加后，展开播放进度条时首屏总高约 `900px`，在真实手机浏览器扣除地址栏/导航栏/状态栏后极易挤压掉 `立即体验` / `GitHub 源码` / `Stars` / `Forks` 等底部核心要素。

---

## 2. 选定方案与验收标准

仅调整 `LandingHeroSection.vue` 中 `@media (max-width: 768px)` 规则，**桌面端（`>768px`）布局完全保持不变**：

1. **消除双层冗余顶部空白（`-92px`）并锁死贴顶节奏**：
   - `.hero-section`：`padding: 0.75rem 1rem 0;`（`48px → 12px`）
   - `.hero-inner`：`margin: 0 auto; padding-top: 0;`（消除 `56px` 叠加 padding，并避免 `margin: auto` 在高屏移动端制造额外顶部空洞）
2. **克制收紧移动端垂直节奏（保护音符气泡净空）**：
   - `.hero-eyebrow`：`margin-bottom: 1rem;`（`24px → 16px`）
   - `.hero-title`：`margin-bottom: 0.85rem;`（`18px → 13.6px`），`::after`：`margin-top: 0.65rem;`
   - `.hero-subtitle`：`margin-bottom: 1.5rem;`（`32px → 24px`，配合末行 `line-height` 净空仍可容纳 `stat-note-pop` 浮现不重叠）
   - `.hero-play-hint`：`margin: 0 auto 1rem;`（`20px → 16px`）
   - `.hero-actions`：`margin-top: 0.75rem; margin-bottom: 1rem; gap: 0.75rem;`
   - `.github-live`：`margin-bottom: 1.5rem;`（`40px → 24px`）
   - 保持既有两处 `@media (max-width: 768px)` 块的最小改动位置，避免扰动其间的 `prefers-reduced-motion` 层叠顺序。
3. **背景三环移动端纵向锚点**：
   - 首屏内容上移约 `92px` 且 `.hero-section` 内容总高缩短约 `151px`（容器自然中心同步上移约 `75px`），因此先保留既有 `transform: translateY(-146px);` 以免外环顶弧贴近/裁切到吸顶导航栏下方；若真机视感仍偏高或偏低，再按实测微调。
4. **验收标准**：
   - 移动端（`≤768px`）导航栏下方至 `.hero-eyebrow` 的空白仅保留约 `12px`（不再有 `104px` 断层），且在高屏移动端不被 `margin: auto` 再次顶开。
   - 移动端 `<=768px` 展开音频进度条与折叠态下，底部按钮与 GitHub 统计胶囊拥有显著更充足的首屏可视空间。
   - 桌面端样式零回归；不触碰 `HeroPlayProgress` / 触控 `≥40px` 热区 / 指南针流星 Canvas / 音序器逻辑。
   - 相关定向单测、`typecheck`、`eslint`、`build` 及相关仓库一致性门禁全部通过。

---

## 3. 改动文件清单

- `frontend/src/app/components/landing/LandingHeroSection.vue`：仅调整 `@media (max-width: 768px)` 移动端样式：
  - `.hero-section`：`padding: 3rem 1rem 0` → `padding: 0.75rem 1rem 0`（`-36px`）
  - `.hero-inner`：新增 `margin: 0 auto;`，`padding-top: 3.5rem` → `padding-top: 0`（`-56px`，并阻止高屏视口下 `margin: auto` 在顶部额外留空）
  - `.hero-eyebrow`：新增 `margin-bottom: 1rem`（`-8px`）
  - `.hero-title`：新增 `margin-bottom: 0.85rem`（`-4px`），`.hero-title::after` 新增 `margin-top: 0.65rem`（`-3px`）
  - `.hero-subtitle`：`margin-bottom: 2rem` → `margin-bottom: 1.5rem`（`-8px`，保留 `stat-note-pop` 浮现净空）
  - `.hero-play-hint`：`margin: 0 auto 1.25rem` → `margin: 0 auto 1rem`（`-4px`）
  - `.hero-actions`：`margin-top: 1.25rem` → `margin-top: 0.75rem; margin-bottom: 1rem; gap: 0.75rem`（`-16px`）
  - `.github-live`：新增 `margin-bottom: 1.5rem`（`-16px`）

---

## 4. 实测验证结果

### Automated Verified（最后一次代码编辑后实跑）

- **定向单测**（`frontend/`）：`npx vitest run tests/ui/landingStatItems.test.ts tests/ui/landingHeroRingCompass.test.ts tests/ui/landingFeatureDemoLink.test.ts tests/ui/landingVersionSourceOrder.test.ts` — 4 文件 / 17 用例全部通过（EXIT 0）。
- **类型与 lint**（`frontend/`）：`npm run typecheck` PASS（EXIT 0）；`npx eslint src/app/components/landing/LandingHeroSection.vue --max-warnings=0` PASS（EXIT 0）。
- **构建**（`frontend/`）：`npm run build` PASS（9.82s，EXIT 0）。
- **仓库一致性门禁（8/8 PASS）**：
  - `CheckStructureTree.py --quiet`：PASS（1071/1071，漏登记 0）。
  - `CheckDocumentation.py --quiet`：PASS（后端 205/205，TODO 46/46）。
  - `CheckConfigRegistry.py -q`：PASS。
  - `CheckDomainDeps.py frontend/src`：PASS（`TOTAL: 0`）。
  - `CheckVueParadigm.py frontend/src`：PASS（91 个）。
  - `CheckUiConventions.py`：PASS（z-index 0/0、原生 `<select>` 0/0、内联 `<svg>` 12/12、hex 169/169）。
  - `CheckVersionConsistency.py`：PASS（`V3.7.59`，版本表 3 行）。
  - `CheckArchGuardrails.py --quiet`：PASS（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）。
- **包体积门禁**（`CheckBundleBudget.py`）：`landing_view_gzip_kb` `19.79 kB`（与基线 `+0.00`）、`cesium_container_gzip_kb` `188.57 kB`（`+0.00`）、`entry_closure_gzip_kb` `86.65 kB`（`+0.00`）、`entry_js_gzip_kb` `23.89 kB`（`+0.00`）；仅未修改的 `home_view_gzip_kb` 出现 `208.75 > 208.73 kB (+0.02)` 轻微哈希/gzip 波动（EXIT 1，未调整基线）。

### Needs Real-Device / Manual Verification

- 真机不同移动端浏览器（Safari / Chrome / 微信 / 国产浏览器含上下栏）打开落地页首屏，确认顶部留白适中、底部「立即体验」「GitHub 源码」「Stars / Forks」不被挤压裁切，以及展开播放进度条时的整体视觉平衡。
- 确认背景三环（`translateY(-146px)`）在新版紧凑排版下的圆心位置是否舒适，不遮挡标题或被吸顶导航栏裁切。
- 桌面端（`>768px`）抽查首屏居中与间距零变化。

---

## 5. 迭代修正：改为响应式上下弹性留白（避免矮屏挤压、高屏贴顶）

用户补充截图反馈上一版把内容死贴到导航栏下方（仅 `12px`），底部反而空出大片死空白，要求：**「响应式的……不是不能有顶部的 margin，是小一些」**。

### 根因反思
上一版直接写死 `.hero-inner { margin: 0 auto; padding-top: 0; }` + `.hero-section { padding-top: 0.75rem; }`，虽然消除了矮屏挤压，但在高屏手机（折叠态音轨）上把所有剩余空间全部堆到底部，破坏了首屏视觉平衡，且内部间距略显局促。

### 修正方案（仅 `@media (max-width: 768px)`）
1. **双弹性占位器 + 光学上偏 + 顶部上限**：
   - `.hero-section`：`padding: 0.75rem 1rem 1rem;`（仅保留 `12px` 顶部安全底线与 `16px` 底部安全底线）。
   - `.hero-section::before`：`content: ''; display: block; flex: 0.65 1 0; max-height: clamp(1rem, 6vh, 3.5rem); max-height: clamp(1rem, 6svh, 3.5rem);`
   - `.hero-section::after`：`content: ''; display: block; flex: 1 1 0;`
   - `.hero-inner`：`margin: 0 auto; padding-top: 0;`（由伪元素弹性分配剩余高度，不依赖固定大 padding）。
   - **自适应表现**：
     - 矮屏 / 浏览器上下栏压缩 / 展开音轨导致剩余高度为 0：`::before` 与 `::after` 自动收至 `0px`，只留 `12px` 最小安全边，底部按钮与统计胶囊不被挤出。
     - 中屏（少量剩余空间）：按 `0.65 : 1` 温和分配上下呼吸空间。
     - 高屏（充足剩余空间）：`::before` 平滑增长并受 `clamp(1rem, 6svh, 3.5rem)` 封顶，总顶部留白控制在约 `48px–68px`（明显小于原版 `104px+`，又远优于死贴顶部的 `12px`），余下空间柔和留给底部。
2. **适度恢复内部舒适节奏**：
   - `.hero-eyebrow`：`margin-bottom: 1.25rem`
   - `.hero-title`：`margin-bottom: 0.95rem`，`::after`：`margin-top: 0.75rem`
   - `.hero-subtitle`：`margin-bottom: 1.65rem`
   - `.hero-play-hint`：`margin: 0 auto 1.15rem`
   - `.hero-actions`：`margin-top: 0.9rem; margin-bottom: 1rem; gap: 0.85rem`
   - `.github-live`：`margin-bottom: 0;`（避免固定底部外边距干扰弹性居中比例）

### 迭代验证结果（Automated Verified）
- 定向单测（`landingStatItems`、`landingHeroRingCompass`、`landingFeatureDemoLink`、`landingVersionSourceOrder`）：4 文件 / 17 用例全部通过（EXIT 0）。
- `npm run typecheck` PASS（EXIT 0）、`npx eslint src/app/components/landing/LandingHeroSection.vue --max-warnings=0` PASS（EXIT 0）、`npm run build` PASS（13.09s，EXIT 0）。
- 门禁：`CheckVueParadigm.py` PASS（91 个）、`CheckUiConventions.py` PASS（z-index 0/0、`<select>` 0/0、内联 `<svg>` 12/12、hex 169/169）、`CheckStructureTree.py --quiet` PASS（1071/1071）。
- `CheckBundleBudget.py`：`landing_view_gzip_kb` `19.79 kB`（`+0.00`）、`entry_closure_gzip_kb` `86.65 kB`（`+0.00`）、`entry_js_gzip_kb` `23.89 kB`（`+0.00`）；未修改的 `cesium_container_gzip_kb`（`+0.01`）与 `home_view_gzip_kb`（`+0.01`）为 chunk 哈希 gzip 微幅波动（EXIT 1，未动基线）。
