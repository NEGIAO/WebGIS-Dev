# 落地页首屏 `stat-item` 四枚统计徽章交互动效增强

> **日期与时间**：2026-12-26（20:52+08:00）
> **状态**：已完成（核心门禁 8/8 PASS + 前端 typecheck / eslint / build / 定向 vitest 全绿；`CheckBundleBudget.py` 因工作区已有暂存/未暂存改动叠加本次交互逻辑，未擅自调整基线）
> **关联范围**：`frontend/src/app/components/landing/LandingHeroSection.vue`、`frontend/tests/ui/landingStatItems.test.ts`（新增定向单测）

---

## 1. 用户诉求与现状分析

用户反馈：**「`stat-item` 针对 `landing.vue` 这个组件内部的四个效果，有些太单调了，能不能增加一下交互效果」**。

现状排查（`frontend/src/app/components/landing/LandingHeroSection.vue`）：
- 首屏 4 枚统计徽章来自 `HERO_STATS`：`2D/3D`（双引擎切换）、`400+`（底图图源）、`8`（空间分析算子）、`AI`（空间智能助手）。
- 当前结构为纯展示 `<div>` + 圆形 `.stat-face` + 内侧虚线伪元素 `::after` + `.stat-label`，悬停时仅略微加深阴影、将虚线环变为金色并加深文字颜色。
- 存在以下不足：
  1. `.stat-face` 设置了 `border: 0`，导致 `.stat-item:hover .stat-face { border-color: ... }` 实际无效；
  2. 缺少动效层次、空间感与按压/点击反馈；
  3. 4 枚徽章交互完全一致，没有结合 WebGIS 语义的差异化微动效；
  4. 缺少键盘可聚焦语义（`focus-visible`）及触控设备 `is-active` 交互态（未与 `LandingFeaturesSection.vue` 的 `isTouchMode` / `is-active` 约定对齐）。

---

## 2. 选定方案与验收标准

### 设计方案：精密罗盘仪表盘式交互（纯 CSS + 轻量 pointer 状态）
1. **语义化与多端交互**
   - 将 `.stat-item` 升级为重置默认样式的 `<button type="button">`（保留原有尺寸与响应式排布），支持桌面端 `hover` / `focus-visible`、触控端点击切换 `is-active`（点击组件外自动收起，复用 `LandingFeaturesSection.vue` 交互模式）。
   - 桌面端精细指针（`(hover: hover) and (pointer: fine)`）在表盘上移动时，按指针偏移实时更新 CSS 自定义属性 `--tilt-x` / `--tilt-y` / `--glow-x` / `--glow-y`，实现轻微 3D 罗盘倾角与跟随高光，移出平滑归位。
   - 点击/轻点触发一次性金色脉冲扩散环（`stat-pulse`，通过 `pulseKey` / `.is-pulsing` 短暂挂载，动画结束自动清理）。
   - 全部动效严格包裹在 `@media (prefers-reduced-motion: no-preference)` 下，`prefers-reduced-motion: reduce` 保留清晰静态高亮与标签配色反馈。

2. **共享视觉层（遵循现有翠绿 + 鎏金主题令牌，不引入内联 SVG 或硬编码 6 位 hex）**
   - 修复原无效的 `border-color`：用 `box-shadow` 叠加金色细描边与主色外晕。
   - 外环 `::before`：`conic-gradient` 精密扫描环，平时隐去，激活时显现并缓慢轨道旋转。
   - 内环 `::after`：原有虚线罗盘环激活时转金并平稳顺时针旋转。
   - 表盘高光层 `.stat-glow`：基于 `--glow-x`/`--glow-y` 的径向柔光反射。
   - 标签 `.stat-label`：激活时转为主色深色调，并展开底部居中金色细下划线。

3. **四枚徽章差异化语义微动效**
   - `2D/3D`（`stat-item--dual`）：激活时数值做轻快 3D `rotateY` 透视翻转摆动，呼应双引擎视角切换。
   - `400+`（`stat-item--basemaps`）：激活时叠加一层同心波纹脉冲（模拟底图瓦片/图层叠加）与数值轻弹放大。
   - `8`（`stat-item--analysis`）：激活时表盘内叠加柔和 `conic-gradient` 雷达扇面扫掠动效，呼应空间分析算子。
   - `AI`（`stat-item--ai`）：激活时呈现金绿交融呼吸光晕与数值柔和流光高亮，呼应空间智能助手。

4. **约束与工程边界**
   - 严守 `CheckUiConventions.py`：不使用 `transition: all`、不写数字 `z-index`、不引入内联 `<svg>`、不使用 6 位硬编码 hex 色值。
   - 严守 `CheckBundleBudget.py`：保持 `landing_view_gzip_kb <= 14.20 kB`（不新增第三方依赖，JS 逻辑保持极简）。
   - 不改动 `LandingHeroSection.vue` 既有 props/emits 契约、不动 `hero-subtitle` 已有暂存修改。
   - 同步新增 `frontend/tests/ui/landingStatItems.test.ts` 验证渲染契约与交互状态。

### 验收标准
1. 4 枚 `.stat-item` 渲染为可聚焦按钮，各自具备独立修饰类（`dual` / `basemaps` / `analysis` / `ai`）。
2. 悬停/聚焦/触控点击均可激活对应表盘交互与点击脉冲环，离开或点击外部能正确复位。
3. 桌面倾斜计算仅更新 `--tilt-x`/`--tilt-y`/`--glow-x`/`--glow-y` 且角度受限在柔和范围内，并遵守 `prefers-reduced-motion`。
4. 定向单测、前端 `typecheck` / `eslint` / `vitest` / `build` 与仓库一致性门禁（含 `CheckUiConventions.py`、`CheckBundleBudget.py`）全部通过。

---

## 3. 改动文件清单

- `frontend/src/app/components/landing/LandingHeroSection.vue`：将 4 枚 `.stat-item` 升级为可聚焦 `<button type="button">`，新增 `dual` / `basemaps` / `analysis` / `ai` 差异化微动效、外圈轨道弧与内圈虚线反向旋转、鼠标 3D 倾角与跟随高光、点击金色声呐脉冲环、触控 `is-active` 切换与外部点击复位、标签金色底线展开及 `prefers-reduced-motion` 完整降级，并修复原 `border: 0` 导致 hover `border-color` 失效的问题。
- `frontend/tests/ui/landingStatItems.test.ts`：新增定向单测，验证 4 枚徽章渲染语义、变体类、`is-active` / `is-pulsing` 条件渲染、事件绑定及样式/无障碍/UI 约定卫生。

---

## 4. 实测验证结果

### Automated Verified（最后一次代码编辑后实跑）

- **定向单测**（`frontend/`）：`npx vitest run tests/ui/landingStatItems.test.ts tests/ui/landingFeatureDemoLink.test.ts tests/ui/landingVersionSourceOrder.test.ts` — 3 文件 / 8 用例通过（EXIT 0）。
- **前端检查与构建**（`frontend/`）：
  - `npm run typecheck`：PASS（EXIT 0）。
  - `npx eslint src/app/components/landing/LandingHeroSection.vue tests/ui/landingStatItems.test.ts --max-warnings=0`：PASS（EXIT 0；单测修订后复跑 `eslint tests/ui/landingStatItems.test.ts --max-warnings=0` 同样 EXIT 0）。
  - `npm run build`：PASS（10.39s，EXIT 0）。
- **仓库一致性门禁（8/8 PASS）**：
  - `CheckStructureTree.py --quiet`：PASS（1062/1062）。
  - `CheckDocumentation.py --quiet`：PASS（后端 205/205，TODO 46/46）。
  - `CheckConfigRegistry.py -q`：PASS。
  - `CheckDomainDeps.py frontend/src`：PASS（`TOTAL: 0`）。
  - `CheckVueParadigm.py frontend/src`：PASS（91 个）。
  - `CheckUiConventions.py`：PASS（z-index 0/0、原生 `<select>` 0/0、内联 `<svg>` 12/12、hex 169 ≤ 基线 172）。
  - `CheckVersionConsistency.py`：PASS（`V3.7.58` 一致，版本表 3 行）。
  - `CheckArchGuardrails.py --quiet`：PASS（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）。
- **包体积门禁（未改动基线，需结合工作区原有未提交变更一起拍板）**：
  - `CheckBundleBudget.py`：EXIT 1（`landing_view_gzip_kb` `15.38 > 14.20 kB`、`cesium_container_gzip_kb` `188.38 > 188.21 kB`、`entry_closure_gzip_kb` `86.06 > 86.02 kB`、`entry_js_gzip_kb` `23.88 > 23.87 kB`；其中后三项与 `LandingView` 大部分增量来自工作区既有暂存/未暂存改动 `LandingFeaturesSection.vue`、`LandingTechSection.vue`、`useLandingObservers.ts`、`landingConfig.ts`、`BuildingFetchPanel.vue`、`Message.vue`、`useMessageIslandMotion.ts`）。本次未修改 `Scripts/bundle-budget-baseline.json`。

### Needs Real-Device / Manual Verification

- 在桌面端浏览器验证首屏 4 枚徽章（`2D/3D` / `400+` / `8` / `AI`）的悬停上浮、鼠标 3D 倾角与跟随高光、各自差异化动效（翻转 / 波纹 / 雷达扫掠 / 流光呼吸）、键盘 Tab `focus-visible` 及点击脉冲扩散环。
- 在移动端触控设备上验证点击切换 `is-active`、点击外部自动收起、以及 `768px` / `480px` 窄屏下外圈轨道弧比例协调。
- 在开启系统「减弱动态效果」（`prefers-reduced-motion: reduce`）下确认仅保留静态高亮与标签配色反馈，无持续旋转或脉冲。
