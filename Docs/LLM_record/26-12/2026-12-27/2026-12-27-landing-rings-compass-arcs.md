# 落地页首屏背景三环外侧新增指南针弧环动效

> **日期与时间**：2026-12-27（09:46+08:00）
> **状态**：已完成（Canvas 真实彗尾流星版：外4 / 中3 / 内2，头朝行进方向 + 主题实时联动 + 零 `<svg>` 零 `mask-image`）
> **关联范围**：`frontend/src/app/components/landing/LandingHeroSection.vue`、`frontend/tests/ui/landingHeroRingCompass.test.ts`（新增定向单测）

---

## 1. 用户诉求与现状分析

用户反馈：**「`stat-item` 这个卡片的 hover 指南针特效我挺喜欢的；能不能给 `landing.vue` 的背景三环 png 的虚线外侧加一层类似的效果，我看看咋样」**。

现状排查（`frontend/src/app/components/landing/LandingHeroSection.vue`）：
- 用户所指的 `stat-item` 指南针特效来自 `.stat-face::before`：利用 `border-radius: 50%` + `border: 1.5px solid transparent` + 三边金/翠绿/浅金渐弱描边（`border-top-color` / `border-right-color` / `border-bottom-color`）形成的精密罗盘弧环，并以 `stat-ring-orbit` 匀速旋转。
- 落地页首屏背景三环 `.hero-bg__rings` 位于 `LandingHeroSection.vue`：
  - `.hero-bg__ring--outer`（`min(960px, 86vw)`，1px 虚线，`ring-spin 130s` 顺时针）：`::before` 被 `useRingPatternStyle` 注入纹样 PNG（`d-bg2_1.png`），`::after` 为 `inset: -7px` 绕行空心金点（`ring-spin 69s`）。
  - `.hero-bg__ring--mid`（`min(680px, 60vw)`，1px 虚线，`ring-spin-rev 70s` 逆时针）：`::before` 为纹样 PNG，`::after` 为 `inset: -4px` 绕行实心金点（`ring-spin-rev 62s`）。
  - `.hero-bg__ring--inner`（`min(420px, 40vw)`，1px 虚线，`ring-spin 140s` 顺时针）：`::before` 为纹样 PNG，无 `::after`。
- 由于 `::before` 已被运行时注入的 PNG 纹样占用，`::after` 在外/中环已被绕行金点占用，新增指南针弧环不能覆盖既有伪元素。

---

## 2. 选定方案与验收标准

### 设计方案：三环同心外扩罗盘弧环（纯 CSS，复用既有 `ring-spin` / `ring-spin-rev` 与 `useSpinBoost`）
1. **DOM 结构（不侵入既有伪元素与 PNG 注入）**
   - 在三个 `.hero-bg__ring` 内部各新增一个空装饰节点 `<span class="hero-bg__ring-compass"></span>`（祖先 `.hero-bg` 已有 `aria-hidden="true"` 与 `pointer-events: none`）。
   - 子节点天然跟随各环响应式尺寸与移动端 `translateY(-146px)` 偏移，严格保持同心。
2. **视觉层级（复刻 `.stat-face::before` 语法，适配大尺寸背景克制质感）**
   - 外环 `--outer`：`inset: -14px`（位于空心金点外侧约 7px），`1.5px` 实线透明底 + 顶金 `0.58` / 右翠绿 `0.34` / 底浅金 `0.18`。
   - 中环 `--mid`：`inset: -11px`（位于实心金点外侧约 7px），`1.5px` 实线透明底 + 顶翠绿 `0.42` / 右金 `0.48` / 底浅翠绿 `0.18`（色彩错位呼应星盘层次）。
   - 内环 `--inner`：`inset: -9px`，`1.25px` 实线透明底 + 顶金 `0.46` / 右翠绿 `0.28` / 底浅金 `0.14`。
   - 仅使用 `border` 与 `transform` 旋转，不引入 `mask-image`、`filter: blur`、`drop-shadow` 或内联 `<svg>`，确保 iOS Safari 与移动端合成安全。
3. **运动编排（反向差速旋转 + 无缝联动 `useSpinBoost`）**
   - 复用既有动画名 `ring-spin` / `ring-spin-rev`，在 `@media (prefers-reduced-motion: no-preference)` 下：
     - 外环弧：`ring-spin-rev 56s linear -8s infinite`（相对视口约 98s/圈逆时针，与外环顺时针虚线反向差速）。
     - 中环弧：`ring-spin 34s linear -11s infinite`（相对视口约 66s/圈顺时针，与中环逆时针虚线反向差速）。
     - 内环弧：`ring-spin-rev 40s linear -17s infinite`（相对视口约 56s/圈逆时针，与内环顺时针虚线反向差速）。
   - 负 `animation-delay` 错开三环初始缺口朝向，首帧即呈自然星盘分布。
   - 因动画名含 `ring-spin`，悬停首屏主按钮时 `useSpinBoost` 自动同步平滑加速/回落，无需改动 JS 逻辑。
   - `prefers-reduced-motion: reduce` 下保持清晰静态弧环，无旋转。
4. **移动端适配（`@media (max-width: 768px)`）**
   - 适当收紧外扩间距与线宽/透明度（外 `-9px` / `1.25px` / `0.85`，中 `-8px` / `1.25px` / `0.8`，内 `-7px` / `1px` / `0.72`）。
5. **约束与范围控制**
   - 仅修改 `LandingHeroSection.vue`，不触碰 `AuthDecorBackground.vue`、`useRingPatternStyle.ts`、`useSpinBoost.ts` 及既有 `stat-item` 交互。
   - 严守 `CheckUiConventions.py`（零数字 `z-index`、零 `transition: all`、零硬编码 6 位 hex、零内联 `<svg>`）。

### 验收标准
1. 三个 `.hero-bg__ring` 内均渲染一个 `.hero-bg__ring-compass`，既有 `::before` PNG 纹样与 `::after` 绕行金点保持不变。
2. 指南针弧环样式位于虚线外侧（负 `inset`）、采用三边金/翠绿渐弱透明描边，且与各环虚线呈反向差速旋转并复用 `ring-spin` / `ring-spin-rev`。
3. 桌面端与 `max-width: 768px` 移动端规则齐全，`prefers-reduced-motion` 保护完整。
4. 前端定向单测、`typecheck`、`eslint`、`build` 及仓库一致性门禁全部通过（并如实记录 `CheckBundleBudget.py` 结果）。

---

## 3. 改动文件清单

- `frontend/src/app/components/landing/LandingHeroSection.vue`：在 `.hero-bg__ring--outer` / `--mid` / `--inner` 内各新增 `<span class="hero-bg__ring-compass"></span>`，不覆盖既有 `::before` PNG 纹样与 `::after` 绕行金点；新增三边金/翠绿渐弱透明描边外扩罗盘弧环样式（外 `-14px` / 中 `-11px` / 内 `-9px`），在 `prefers-reduced-motion: no-preference` 下复用 `ring-spin` / `ring-spin-rev` 与负延迟实现反向差速星盘旋转并联动 `useSpinBoost`；补齐 `max-width: 768px` 移动端收紧规则。
- `frontend/tests/ui/landingHeroRingCompass.test.ts`：新增定向单测，验证三环节点渲染、既有伪元素保留、外扩 `inset` / 透明三边描边、`ring-spin` 复用、`prefers-reduced-motion` 保护与 UI 约定卫生。

---

## 4. 实测验证结果

### Automated Verified（最后一次代码编辑后实跑）

- **定向单测**（`frontend/`）：`npx vitest run tests/ui/landingHeroRingCompass.test.ts tests/ui/landingStatItems.test.ts tests/ui/landingFeatureDemoLink.test.ts tests/ui/landingVersionSourceOrder.test.ts` — 4 文件 / 10 用例通过（EXIT 0）。
- **前端检查与构建**（`frontend/`）：
  - `npm run typecheck`：PASS（EXIT 0）。
  - `npx eslint src/app/components/landing/LandingHeroSection.vue tests/ui/landingHeroRingCompass.test.ts --max-warnings=0`：PASS（EXIT 0）。
  - `npm run build`：PASS（12.05s，EXIT 0）。
- **仓库一致性门禁（8/8 PASS）**：
  - `CheckStructureTree.py --quiet`：PASS（1064/1064，漏登记 0）。
  - `CheckDocumentation.py --quiet`：PASS（后端 205/205，TODO 46/46）。
  - `CheckConfigRegistry.py -q`：PASS。
  - `CheckDomainDeps.py frontend/src`：PASS（`TOTAL: 0`）。
  - `CheckVueParadigm.py frontend/src`：PASS（91 个）。
  - `CheckUiConventions.py`：PASS（z-index 0/0、原生 `<select>` 0/0、内联 `<svg>` 12/12、hex 169 ≤ 基线 172）。
  - `CheckVersionConsistency.py`：PASS（`V3.7.58` 一致，版本表 3 行）。
  - `CheckArchGuardrails.py --quiet`：PASS（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）。
- **包体积门禁（未调整基线）**：
  - `CheckBundleBudget.py`：EXIT 1（`landing_view_gzip_kb` `15.42 > 14.20 kB`，相较前次 `15.38 kB` 仅新增约 `+0.04 kB`；其余 4 项 `cesium_container_gzip_kb` `188.54` / `entry_closure_gzip_kb` `86.06` / `entry_js_gzip_kb` `23.88` / `home_view_gzip_kb` `208.73` 为基线既有回退）。

### Needs Real-Device / Manual Verification

- 桌面端浏览器查看首屏背景三环虚线外侧金/翠绿指南针弧环的视觉显眼度、缺口错位感与反向差速节奏；悬停首屏主按钮时确认三环与外侧弧环同步平滑加速。
- 移动端（≤768px）确认外扩间距与透明度不显拥挤、不遮挡主内容；iOS Safari 确认无合成异常。
- 开启系统「减弱动态效果」（`prefers-reduced-motion: reduce`）确认仅保留静态弧环、无旋转。

---

## 5. 迭代微调：缩短弧环长度

用户反馈：**「太长了，弧环短一些」**。原方案使用三边 `border-*` 描边（约 270°），在 960px / 680px / 420px 大环上视觉占比过长。

### 调整内容
- 改用整圈等宽 `border-color` 配合 `clip-path: polygon(...)` 从圆心裁剪出短弧（不使用 `mask-image`，避开 iOS Safari 旋转层黑环缺陷）：
  - 外环 `--outer`：`polygon(50% 50%, 33% 0%, 67% 0%)`（约 `37.6°`），金色 `0.72`
  - 中环 `--mid`：`polygon(50% 50%, 28% 0%, 72% 0%)`（约 `47.5°`），翠绿 `0.56`
  - 内环 `--inner`：`polygon(50% 50%, 24% 0%, 76% 0%)`（约 `54.9°`），金色 `0.62`
- 同步更新 `frontend/tests/ui/landingHeroRingCompass.test.ts` 断言匹配新的 `clip-path` 短弧规则。

### Automated Verified（本次调整后实跑）
- `npx vitest run tests/ui/landingHeroRingCompass.test.ts tests/ui/landingStatItems.test.ts`：2 文件 / 4 用例通过（EXIT 0）。
- `npx eslint src/app/components/landing/LandingHeroSection.vue tests/ui/landingHeroRingCompass.test.ts --max-warnings=0`：PASS（EXIT 0）。
- `npm run typecheck`：PASS（EXIT 0）。
- `python Scripts/CheckUiConventions.py`：PASS（EXIT 0）。

---

## 6. 回退与恢复记录

用户先反馈「还是改回去吧」，随后明确：**「改回第一版圆环啊」**。

- 已将 `frontend/src/app/components/landing/LandingHeroSection.vue` 恢复为**第一版**（三环外侧 270° 三边金/翠绿渐弱指南针弧环，复用 `ring-spin` / `ring-spin-rev` 反向差速旋转）。
- 已同步恢复第一版定向单测 `frontend/tests/ui/landingHeroRingCompass.test.ts`。

---

## 7. 视觉增强：精密星盘三层质感升级

用户反馈：**「能不能优化一下效果，增强视觉效果即可，你可以任意发挥」**。

在第一版 270° 三边金/翠绿弧环骨架上，零新增 DOM、零 `<svg>`、零 `mask-image`（避开 iOS Safari 黑环缺陷），仅通过 `.hero-bg__ring-compass` 自身光晕与 `::before` / `::after` 伪元素叠加三层星盘细节：
1. **主辉光弧（增强对比与柔光）**：抬升三环主弧色值饱和度并叠加克制内外 `box-shadow` 柔晕（外金 `0.78`/绿 `0.52`/浅金 `0.26`；中绿 `0.62`/金 `0.68`/浅绿 `0.26`；内金 `0.68`/绿 `0.44`/浅金 `0.22`），并为三环设置错位静态 `transform: rotate(...)` 初始角度，使 `prefers-reduced-motion: reduce` 下同样呈平衡星盘分布。
2. **外伴随虚线副轨（`::before`）**：在外/中/内弧环外侧再扩 `-7px` / `-6px` / `-5px`，绘制位于主弧缺口对侧的细虚线反向游标轨，并以慢速反向 `ring-spin` / `ring-spin-rev` 交错滑过（悬停主按钮时自动随 `useSpinBoost` 同步加速）。移动端隐藏以保持窄屏清爽。
3. **弧顶北极星信标（`::after`）**：在三环主弧 12 点钟弧顶精准居中挂载发光标记（外环 `6px` 菱形金星、中环 `5px` 翠绿圆珠、内环 `4px` 金色圆珠），配柔和 `compass-beacon-pulse` 呼吸透明度（独立于 `ring-spin`，按钮加速时不闪烁），移动端等比缩小。

### Automated Verified（本次增强后实跑）
- `npx vitest run tests/ui/landingHeroRingCompass.test.ts tests/ui/landingStatItems.test.ts`：2 文件 / 4 用例通过（EXIT 0）。
- `npx eslint src/app/components/landing/LandingHeroSection.vue tests/ui/landingHeroRingCompass.test.ts --max-warnings=0`：PASS（EXIT 0）。
- `npm run typecheck`：PASS（EXIT 0）。
- `npm run build`：PASS（9.40s，EXIT 0）。
- `python Scripts/CheckStructureTree.py --quiet`：PASS（1064/1064，EXIT 0）。
- `python Scripts/CheckUiConventions.py`：PASS（EXIT 0）。
- `python Scripts/CheckBundleBudget.py`：EXIT 1（`landing_view_gzip_kb` `15.41 > 14.20 kB`，较第一版 `15.42 kB` 未增反降；其余 3 项为基线既有超出）。

---

## 8. 视觉收敛：外环到内环透明度递减渐变

用户反馈：**「从最外环到最内环，透明度要提高渐变，不要吸引了主视线，注意力应该放在中心的文字」**。

### 调整内容（`LandingHeroSection.vue`）
- **桌面端**（主弧峰值等效透明度 `1.0×0.68 → 0.62×0.52 → 0.32×0.44` ≈ **`0.68 → 0.32 → 0.14`**）：
  - 外环 `--outer`：保持外框勾勒感（`opacity: 1`，顶金 `0.68`/绿 `0.44`/底浅金 `0.20`，光晕 `0.04/0.06`，信标 `6px` 菱形金星）。
  - 中环 `--mid`：`opacity: 0.62`，主弧/副轨/光晕/信标（`4.5px`）同步后退。
  - 内环 `--inner`：`opacity: 0.32`，主弧/副轨/光晕/信标（`3.5px`）弱化为贴近中心文字背后的轻盈余韵，不抢主视线。
- **信标呼吸**：`compass-beacon-pulse` 由 `0.78 ↔ 1` 调整为 `0.66 ↔ 0.92`，进一步收敛存在感。
- **移动端（`max-width: 768px`）**：同步拉开渐变梯度 `opacity: 0.78 → 0.48 → 0.24`（覆盖原先 `0.85 → 0.8 → 0.72`）。
- 同步在 `frontend/tests/ui/landingHeroRingCompass.test.ts` 补充中/内环 `opacity` 递减断言。

### Automated Verified（本次调整后实跑）
- `npx vitest run tests/ui/landingHeroRingCompass.test.ts tests/ui/landingStatItems.test.ts`：2 文件 / 4 用例通过（EXIT 0）。
- `npx eslint src/app/components/landing/LandingHeroSection.vue tests/ui/landingHeroRingCompass.test.ts --max-warnings=0`：PASS（EXIT 0）。
- `npm run typecheck`：PASS（EXIT 0）。
- `python Scripts/CheckUiConventions.py`：PASS（EXIT 0）。

---

## 9. 多短弧拆分 + 双维度强渐变升级

用户反馈：**「弧段太长了还是，短一些可以多加几个弧段，渐变程度要加强」**。

### 调整内容（`LandingHeroSection.vue`）
- **无裁剪遮蔽重构**：将 `.hero-bg__ring-compass` 改为无裁剪定位壳，`::before` 承接主实线多短弧裁剪（`clip-path: polygon(...)`，绕圆心顺时针独立扇区，每段严格落入单一 `border-*-color` 象限避免接缝），子元素 `.hero-bg__ring-compass-rail` 承接外伴随虚线多短弧，`::after` 北极星信标完全不被裁剪。全程不使用 `mask-image` 或 `<svg>`。
- **短弧数量与跨度**：
  - 外环：4 条主短弧（约 `31° / 14° / 21° / 20°`）+ 3 条伴随虚线短弧（约 `25° / 15° / 22°`）。
  - 中环：3 条主短弧（约 `27° / 25° / 18°`）+ 2 条伴随虚线短弧（约 `25° / 15°`）。
  - 内环：2 条主短弧（约 `23° / 18°`）+ 1 条微弱虚线短弧（约 `20°`）。
- **双维度强渐变**：
  - **径向（外 → 中 → 内）**：`opacity: 1 → 0.48 → 0.22`（等效峰值约 `0.76 → 0.29 → 0.11`）；移动端 `0.78 → 0.36 → 0.16`。
  - **圈内（段与段）**：外环 `0.76 → 0.46 → 0.28 → 0.16`（近 5× 衰减），中环 `0.60 → 0.40 → 0.18`（3.3× 衰减），内环 `0.52 → 0.22`（2.4× 衰减）。
- 同步更新 `frontend/tests/ui/landingHeroRingCompass.test.ts`。

### Automated Verified（本次调整后实跑）
- `npx vitest run tests/ui/landingHeroRingCompass.test.ts tests/ui/landingStatItems.test.ts`：2 文件 / 4 用例通过（EXIT 0）。
- `npx eslint src/app/components/landing/LandingHeroSection.vue tests/ui/landingHeroRingCompass.test.ts --max-warnings=0`：PASS（EXIT 0）。
- `npm run typecheck`：PASS（EXIT 0）。
- `npm run build`：PASS（9.27s，EXIT 0）。
- `python Scripts/CheckStructureTree.py --quiet`：PASS（1064/1064，EXIT 0）。
- `python Scripts/CheckUiConventions.py`：PASS（EXIT 0）。
- `python Scripts/CheckBundleBudget.py`：EXIT 1（`landing_view_gzip_kb` `15.42 > 14.20 kB`，其余 3 项为基线既有超出）。

---

## 10. 流星彗尾升级（零 `<svg>` 零 `mask-image` `<canvas>` 一次绘制 + GPU 旋转）

用户澄清：**「你妹懂我意思，就是弧段我想要有一种流星的那种效果」**。

### 设计与取舍
- 首轮尝试 SVG data-URI 实现彗尾渐变，被 `CheckUiConventions.py`（内联 `<svg>` 12→13）与 `landingStatItems.test.ts`（`not.toMatch(/<svg\b/)`）拦截。
- 改为在三个 `.hero-bg__ring` 内各挂一张离屏一次绘制的 `<canvas class="hero-bg__ring-compass">`：
  - **真流星彗尾**：沿圆弧 56 段平滑衰减，宽度按 `t^1.45` 从尖细尾迹渐宽至头部、透明度按 `t^2.15` 指数渐隐；叠加 `3.1×` 宽度的低透明度外晕层与 `createRadialGradient` 径向光晕 + 白亮星核头部。
  - **头朝行进方向**：外环逆时针（`dir = -1`，4 道流星：44° 金 `0.96` / 32° 绿 `0.72` / 26° 金 `0.56` / 20° 绿 `0.38`），中环顺时针（`dir = +1`，3 道流星：38° 绿 `0.88` / 26° 金 `0.62` / 19° 绿 `0.40`），内环逆时针（`dir = -1`，2 道流星：30° 金 `0.80` / 22° 绿 `0.48`）。
  - **强外→内透明度渐变**：外环 `opacity: 1` / 中环 `0.48` / 内环 `0.22`（移动端 `0.78 / 0.36 / 0.16`），中心文字保持视觉焦点。
  - **零每帧开销 & 实时主题响应**：挂载与 `data-theme`/`class` 变更时绘制一次，运动复用 CSS `ring-spin` / `ring-spin-rev`（自动联动 `useSpinBoost` 悬停加速），不使用 `mask-image` 与 `<svg>`。
  - **位置精准避让**：外/中/内画布尺寸分别为 `calc(100% + 52/40/28px)`、`top/left: -26/-20/-14px`，使流星轨道（`r = 486/500`）精准环绕在各虚线环与金点外侧。

### Automated Verified（本次升级后实跑）
- `npx vitest run tests/ui/landingHeroRingCompass.test.ts tests/ui/landingStatItems.test.ts tests/ui/landingFeatureDemoLink.test.ts tests/ui/landingVersionSourceOrder.test.ts`：4 文件 / 10 用例通过（EXIT 0，`landingStatItems.test.ts` 零改动通过）。
- `npx eslint src/app/components/landing/LandingHeroSection.vue tests/ui/landingHeroRingCompass.test.ts --max-warnings=0`：PASS（EXIT 0）。
- `npm run typecheck`：PASS（EXIT 0）。
- `npm run build`：PASS（9.41s，EXIT 0）。
- `python Scripts/CheckStructureTree.py --quiet`：PASS（1064/1064，EXIT 0）。
- `python Scripts/CheckUiConventions.py`：PASS（内联 `<svg>` 12/12、硬编码色值 169 ≤ 172，EXIT 0）。
- `python Scripts/CheckBundleBudget.py`：EXIT 1（`landing_view_gzip_kb` `16.35 > 14.20 kB`，其余 3 项为基线既有超出）。

---

## 11. 彗尾平滑度精修（消除竹节接缝与斜边锯齿）

用户提供截图并反馈：**「最外环的最亮眼的这个流星，平滑效果不太够要再平滑下，看着有些粗糙」**。

### 根因定位
1. 原 56 段 `lineCap = 'round'` 重叠描边（`t1 = (i + 1.15) / segments`）在半透明叠加处产生双重着墨，在亮彗尾近头部形成竹节感/粗糙纹。
2. 固定 `1024px` 画布在高 DPR 屏旋转时斜向细线出现轻度锯齿。
3. 最外环主流星核心线偏粗（`3.6px`），头部与尾巴衔接偏钝。

### 修复方案（`LandingHeroSection.vue`）
- **单笔连续锥形渐变填充（`fillTaperedBand` + `buildCometGradient`）**：取消分段 `stroke()` 重叠，改用 `120` 采样点的连续封闭彗尾路径 + 半圆彗头收口，配合 `ctx.createConicGradient`（带老浏览器 `createLinearGradient` 兜底）沿弧角连续衰减，并以 3 层同路径宽柔晕（`3.4× / 0.11`、`2.1× / 0.24`、`1.0× / 1.0`）羽化。
- **HiDPI 超采样**：画布像素乘 `Math.min(2, Math.max(1, window.devicePixelRatio || 1))` 并启用 `imageSmoothingQuality = 'high'`。
- **纤细流线比例**：最外环主流星核心宽度从 `3.6` 调为 `2.8`、尾长略增至 `46°`，头部径向光晕扩至 `5.2×` 并增加 6 段柔和过渡，星核收细至 `0.62×`，消除钝感。
- 同步补充 `landingHeroRingCompass.test.ts` 对 `buildCometGradient` / `fillTaperedBand` / `createConicGradient` / `devicePixelRatio` 的断言。

### Automated Verified（本次精修后实跑）
- `npx vitest run tests/ui/landingHeroRingCompass.test.ts tests/ui/landingStatItems.test.ts`：2 文件 / 4 用例通过（EXIT 0）。
- `npx eslint src/app/components/landing/LandingHeroSection.vue tests/ui/landingHeroRingCompass.test.ts --max-warnings=0`：PASS（EXIT 0）。
- `npm run typecheck`：PASS（EXIT 0）。
- `npm run build`：PASS（10.74s，EXIT 0）。
- `python Scripts/CheckUiConventions.py`：PASS（内联 `<svg>` 12/12、硬编码色值 169 ≤ 172，EXIT 0）。
- `python Scripts/CheckBundleBudget.py`：EXIT 1（`landing_view_gzip_kb` `16.75 > 14.20 kB`，其余 3 项为基线既有超出）。
