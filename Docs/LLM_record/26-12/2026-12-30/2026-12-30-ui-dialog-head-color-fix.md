# UiDialog 默认头部（`.ui-dialog__head`）配色与视觉一致性优化

- **日期**：2026-12-30
- **范围**：`frontend/src/domains/common/ui/UiDialog.vue`
- **状态**：已完成（自动化门禁、类型检查、ESLint、单测与双主题无头浏览器渲染核验通过；待真机/人工交互复验）

---

## 一、问题诊断与根因分析

对比项目既有对话框与面板头栏规范（`LayerPropertiesDialog.vue` `.lp-header`、`assets/ui-panel-theme.css` `.ui-panel-header`、`assets/tool-panel-theme.css` `.panel-header-bar`、`FloatingAccountPanel.vue`）及实际渲染效果，`UiDialog.vue` 默认头部 `.ui-dialog__head`（2026-12-23 引入）存在以下明确配色与对比度缺陷：

1. **视觉体系割裂、发灰发脏**：
   - 项目统一对话框头栏为 **140° 品牌实底渐变 + 24px 白色经纬网格（径向椭圆遮罩）+ 白字 + 半透明玻璃图标徽章与圆形关闭钮**；
   - `.ui-dialog__head` 却使用了极淡的 `rgba(var(--brand-primary-rgb), 0.09)` 浅底配生硬的 3px `::before` 顶条和 `rgba(var(--shadow-rgb), 0.04)` 灰绿网格，在 `danger`（浅粉底）、`warning`（浅黄底）上叠加绿灰/蓝灰网格导致底色发脏，且与 `LayerPropertiesDialog`（自定义 `#header`）同框时明显脱节。
2. **顶部色带色相偏移**：
   - `::before` 混用了偏青/薄荷绿的 `--brand-accent-light`（`#5bcf89`），在绿色主题下介于 `#4caf50` 与 `#2e7d32` 之间出现刺眼荧光色偏。
3. **对比度与焦点态缺陷**：
   - 若直接套用 `--brand-primary`（`#4caf50`）实底白字，绿主题左上角对比度仅约 `2.78:1`（低于 WCAG AA）；改为 `var(--brand-accent-muted)`（绿 `#397d39` ≈ `5.05:1` / 蓝 `#1565c0` ≈ `5.75:1`）→ `var(--brand-primary-dark)`（绿 `#2e7d32` ≈ `5.13:1` / 蓝 `#0d47a1` ≈ `8.55:1`），双主题全程达 WCAG AA。
   - 若将 `--warning`（`#f8b600`）用作实底白字，对比度仅约 `1.78:1` 难以阅读；警告态改为温暖柔和的琥珀浅底（`rgba(var(--warning-rgb), 0.16)` → `var(--warning-bg)`）+ 暖琥珀网格 + `--warning-dark`（`#b45309`）文字 + `--warning-border` 底部发丝线，彻底消除发脏绿灰网格与刺眼棕黄顶条。
   - `.ui-dialog__close:focus-visible` 原为 `var(--brand-primary)` 描边，在品牌色深底头栏上几乎不可见；需按底色分别改为白色高对比聚焦环 / `--warning-dark` 聚焦环。

---

## 二、选定方案（100% 向后兼容，零新增硬编码十六进制色值）

- **`tone="default" | "brand"`**（`PresenceVerificationModal`、`UiConfirmHost` 常规确认）：
  - 与 `LayerPropertiesDialog` / `ui-panel-theme.css` 统一设计基因：`background: linear-gradient(140deg, var(--brand-accent-muted) 0%, var(--brand-primary-dark) 100%)`、`color: var(--text-on-brand)`；
  - 移除 `::before` 荧光色带；`::after` 改为 `rgba(255, 255, 255, 0.07)` 24px 经纬网格 + 径向椭圆遮罩（静态、不参与 `transform`，保持 iOS Safari 安全）；
  - `.ui-dialog__title` 为 `var(--text-on-brand)`，`.ui-dialog__subtitle` 为 `rgba(255, 255, 255, 0.84)`；
  - `.ui-dialog__icon` 为半透明玻璃徽章（`rgba(255, 255, 255, 0.16)` + 内白环 `0.24`），`.ui-dialog__close` 为圆形磨砂白字按钮（`rgba(255, 255, 255, 0.14)`，hover `0.28`，focus-visible `rgba(255, 255, 255, 0.88)`）。
- **`tone="danger"`**（`UiConfirmHost` 危险确认）：
  - 同构 140° 红色渐变（叠加微弱中性暗遮罩提升左上角 `--danger` `#ef4444` 处白字对比度，底色保持纯正红系不发褐），白字 + 白色网格 + 玻璃图标/关闭钮。
- **`tone="warning"`**（`BuildingFetchPanel` 合规提示）：
  - 温暖浅琥珀渐变底（`rgba(var(--warning-rgb), 0.16)` → `var(--warning-bg)`）+ 暖琥珀底边 `inset 0 -1px 0 var(--warning-border)` + 琥珀网格 `rgba(var(--warning-rgb), 0.1)`；
  - 标题/图标/关闭钮用 `--warning-dark`，副标题用 `--text-secondary`，聚焦环用 `--warning-dark`。
- **不改动**：`UiDialog.ts` props/API、`.ui-dialog__body`、`.ui-dialog__foot`、`LayerPropertiesDialog.vue` 自定义 `#header`、移动端 `pointer: coarse` ≥40px 触控热区、全局主题令牌 `theme.css`。

---

## 三、验收标准

1. 无头浏览器渲染对比图确认：绿/蓝双主题下 `default/brand`、`danger`、`warning` 三态与 `LayerPropertiesDialog` 视觉协调、清晰锐利、对比度良好。
2. `CheckUiConventions.py` 通过（无新增 `hardcoded_hex` / `transition: all` / `z-index` 魔数）。
3. 前端 `typecheck`、`eslint`（`src/domains/common/ui`）、`vitest run tests/ui/uiPrimitives.test.ts` 全绿；相关仓级门禁无新增回归。
4. 保留工作区中其他任务的既有暂存改动，不触碰无关文件，不执行 `git push`。

---

## 四、执行与验证结果

### Automated Verified（已自动化通过）

1. **视觉对比核验（Edge headless）**：绿（`:root`）/ 蓝（`[data-theme="blue"]`）双主题下 `default`、`brand`、`danger`、`warning` 四态渲染均无色偏、无脏灰网格，与 `LayerPropertiesDialog` 同源统一；`default/brand/danger` 白字对比度均 ≥5.0:1，`warning` 暖琥珀浅底配 `--warning-dark` 清晰易读。
2. **仓级门禁（退出码全部为 0）**：
   - `python Scripts/CheckUiConventions.py` → 通过（`z-index: 0`, `select: 0`, `inline_svg: 12`, `hardcoded_hex: 169`）
   - `python Scripts/CheckVueParadigm.py frontend/src` → 92 个范式化组件全部通过
   - `python Scripts/CheckDomainDeps.py frontend/src` → `TOTAL: 0`
   - `python Scripts/CheckArchGuardrails.py --quiet` → 通过
3. **前端检查与测试（`frontend/`）**：
   - `npm run typecheck` → **exit 0**
   - `npx eslint src/domains/common/ui/UiDialog.vue --max-warnings=0` → **exit 0**
   - `npx vitest run tests/ui/uiPrimitives.test.ts` → **1 file / 9 tests passed**

### Needs Real-Device / Manual Verification（待人工 / 真机复验）

- 在真实应用内打开 `UiConfirmHost`（常规 / 危险）、`PresenceVerificationModal`、`BuildingFetchPanel` 合规提示弹窗，以及绿/蓝双主题切换复验实际叠层效果与 `:focus-visible` 聚焦环。
- 移动端真机（iOS Safari / Android）确认 `mask-image` 径向椭圆遮罩与静态经纬网格无异常合成、关闭按钮 ≥40px 触控热区手感良好。
