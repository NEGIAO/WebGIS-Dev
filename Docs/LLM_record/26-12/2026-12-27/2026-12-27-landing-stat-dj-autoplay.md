# 落地页首屏 `stat-item` 四枚徽章随机 DJ 自动触发动态效果

> **日期与时间**：2026-12-27（10:17+08:00）
> **状态**：已完成（前端定向单测 / typecheck / eslint / build 全绿，核心门禁通过；`CheckBundleBudget.py` 未调整基线）
> **关联范围**：`frontend/src/app/components/landing/LandingHeroSection.vue`、`frontend/tests/ui/landingStatItems.test.ts`

---

## 1. 用户诉求与现状分析

用户反馈：**「`stat-item` 这四个卡片都可以被点击，点击的时候有那种动态感；能不能让四个卡片随机的被触发点击效果？同时用户也可以点击，有点儿音乐 DJ 的那种感觉」**。

现状（`frontend/src/app/components/landing/LandingHeroSection.vue`）：
- 4 枚徽章（`2D/3D` / `400+` / `8` / `AI`）已具备完整的点击脉冲环（`.is-pulsing` + `.stat-pulse`）与差异化表盘微动效（翻转 / 波纹 / 雷达扫掠 / 流光呼吸）。
- 目前仅在用户主动悬停/聚焦/点击时触发，静止浏览时缺乏「DJ 打碟机 / Launchpad」那种随机律动感。

---

## 2. 选定方案与验收标准

### 设计方案：随机 DJ 节拍自动触发 + 用户随时打断接管
1. **独立状态与样式（不破坏原有用户点击语义）**
   - 保留 `pulsingStatKey` / `pulseSeq` 专供用户主动点击。
   - 新增 `djStatKey` / `djBeatSeq` 专供随机自动打拍，对应 `.stat-item.is-beat` 样式状态：
     - 复用表盘外环罗盘弧 `::before`、内环虚线 `::after`、`.stat-face__fx`、`.stat-face__glow` 与 `.stat-label` 金色底线的点亮反馈；
     - 新增专属打碟按键弹跳动画 `@keyframes stat-dj-tap`（快速轻压 `scale(0.95) translateY(2px)` → 弹性抬起 `scale(1.06) translateY(-5px)` → 平滑回落）；
     - 复用 `.stat-pulse` 声呐扩散环（用户点击或 DJ 节拍任一命中即播放，使用复合 `:key` 确保连续重触发稳定重启）。
     - 同步激活各自卡片的差异化微动效（`dual` 翻转 / `basemaps` 波纹 / `analysis` 雷达扫掠 / `ai` 流光）。
2. **有呼吸感的随机节拍调度**
   - 使用递归 `setTimeout`（非死板固定 `setInterval`）：
     - 基础拍距：约 `900–1500ms`；
     - 约 `28%` 概率紧跟一次 `360–540ms` 的连击轻拍（切分音节奏感）；
     - 偏好切换不同卡片（约 `82%` 避开上一张，保留 `18%` 连击重音），避免机械轮播；
     - 避免打断用户当前正悬停的卡片（若 `hoveredStatKey` 存在则优先从其余卡片中选择）。
3. **用户优先与生命周期卫生**
   - 用户主动点击任意卡片时，立即触发点击脉冲，并顺延自动节拍约 `1.6s`，实现「随时插手打碟」体验。
   - 严格遵守 `prefers-reduced-motion: reduce`（不启动自动定时器、无动画）。
   - 监听 `visibilitychange`：页面切至后台时暂停定时器，回到前台后恢复，避免后台空转。
   - `onBeforeUnmount` 彻底清理所有定时器与事件监听。
4. **约束**
   - 不改动 `LandingHeroSection.vue` 的 `props` / `emits` 契约。
   - 严守 `CheckUiConventions.py`（无 `<svg>`、无数字 `z-index`、无 `transition: all`、无硬编码 6 位 hex）。

### 验收标准
1. 桌面与移动端默认进入首屏后，4 枚 `.stat-item` 按随机且有切分节奏的方式自动触发 `.is-beat` 弹跳 + 脉冲环 + 各自微动效。
2. 用户随时点击任意卡片仍能立即响应 `.is-pulsing`，且自动节拍短暂退让不抢戏。
3. 悬停某张卡片时，自动节拍尽量避开该卡片；切后台自动暂停；`prefers-reduced-motion: reduce` 下完全静止。
4. 定向单测、`typecheck`、`eslint`、`build` 及相关仓库门禁通过。

---

## 3. 改动文件清单

- `frontend/src/app/components/landing/LandingHeroSection.vue`：新增独立 `djStatKey` / `djBeatSeq` / `hoveredStatKey` 状态与随机切分节拍调度器（`scheduleDjBeat` / `stopDjBeat` / `pickNextDjKey` / `onDjVisibilityChange`）；新增 `.stat-item.is-beat` 激活规则与 `@keyframes stat-dj-tap` 按键弹跳动画，同步点亮外环罗盘弧、内环虚线、脉冲扩散环、差异化微动效与金色下划线；用户点击时立即响应并顺延自动节拍 `1.6s`，悬停时自动避开当前卡片，后台标签页暂停，`prefers-reduced-motion: reduce` 下不启动。
- `frontend/tests/ui/landingStatItems.test.ts`：补充 `djStatKey` / `djBeatSeq` / `hoveredStatKey` / `onStatPointerLeave` 渲染与 `.is-beat` / `stat-dj-tap` / 调度生命周期断言。

---

## 4. 实测验证结果

### Automated Verified（最后一次代码编辑后实跑）

- **定向单测**（`frontend/`）：
  - `npx vitest run tests/ui/landingHeroRingCompass.test.ts tests/ui/landingFeatureDemoLink.test.ts tests/ui/landingVersionSourceOrder.test.ts`：3 文件 / 8 用例通过（EXIT 0）。
  - 修正测试键名 `landing.statDual` → `landing.statDualEngine` 后复跑 `npx vitest run tests/ui/landingStatItems.test.ts`：1 文件 / 2 用例通过（EXIT 0）。
- **前端检查与构建**（`frontend/`）：
  - `npx eslint src/app/components/landing/LandingHeroSection.vue tests/ui/landingStatItems.test.ts tests/ui/landingHeroRingCompass.test.ts --max-warnings=0`：PASS（EXIT 0；单测修订后复跑 `eslint tests/ui/landingStatItems.test.ts --max-warnings=0` 同样 EXIT 0）。
  - `npm run typecheck`：PASS（EXIT 0）。
  - `npm run build`：PASS（9.07s，EXIT 0）。
- **仓库门禁**：
  - `CheckStructureTree.py --quiet`：PASS（1064/1064，EXIT 0）。
  - `CheckUiConventions.py`：PASS（内联 `<svg>` 12/12、硬编码色值 169 ≤ 172，EXIT 0）。
  - `CheckBundleBudget.py`：EXIT 1（`landing_view_gzip_kb` `17.15 > 14.20 kB`，其余 3 项为基线既有超出；未修改基线）。

### Needs Real-Device / Manual Verification

- 桌面与移动端观看 4 枚徽章的随机 DJ 弹跳节奏、连击重音与差异化微动效是否自然有趣、不抢标题焦点。
- 实际点击任意卡片确认立即触发脉冲环且自动节拍短暂退让 `1.6s`；悬停某张卡片时确认自动节拍尽量避开它；切后台再切回确认正常恢复。
- 开启系统「减弱动态效果」（`prefers-reduced-motion: reduce`）确认自动节拍不会启动。

---

## 5. 复调音乐节拍升级（支持多卡同时并发触发）

用户反馈：**「音乐感你懂吗？不是四个单个都是随机的，就像是乐符一样，可以随机同时被点击，而不是一个时刻只有一个被点击；完全随机，用这四个卡片来模拟 DJ 的那种音乐节奏感」**。

### 改造内容（`LandingHeroSection.vue`）
- **独立复调状态机**：将单值 `djStatKey` / `pulsingStatKey` 重构为按卡片独立计数的 `userPulseSeqs` 与 `djBeatSeqs` 字典（配套独立 `Map` 定时器与子拍集合 `djSubTimers`），任意多张卡片可同时命中、同时弹出脉冲环与弹跳，互不覆盖。
- **四类随机乐句（`playDjPhrase`）**：
  - 单音（`~34%`）：单拍干脆击打，`250–540ms` 后接下一句；
  - 和弦双击（`~30%`）：`2` 枚同时或带 `28–62ms` 轻微 strum 错位击打；
  - 琶音滚奏（`~20%`）：`2–4` 枚以 `95–150ms` 步长顺/逆序或随机扫键；
  - Drop 重音（`~16%`）：`3` 枚或全部 `4` 枚齐跳（偶带极短错峰），随后留白 `760–1280ms` 换气。
- **即兴合奏**：用户点击任意卡片时仅短暂屏蔽该卡 `720ms`（`userMuteUntil`），**不中断其余 3 张卡片的律动**，真正像在节拍上自由打碟。
- `stat-dj-tap` 时长收紧至 `0.5s`，让快速琶音与和弦更清脆。
- 同步更新 `frontend/tests/ui/landingStatItems.test.ts` 验证多卡并发 `.is-beat` 与用户 `.is-pulsing` 共存。

### Automated Verified（本次升级后实跑）
- `npx vitest run tests/ui/landingStatItems.test.ts tests/ui/landingHeroRingCompass.test.ts tests/ui/landingFeatureDemoLink.test.ts tests/ui/landingVersionSourceOrder.test.ts`：4 文件 / 10 用例通过（EXIT 0）。
- `npx eslint src/app/components/landing/LandingHeroSection.vue tests/ui/landingStatItems.test.ts --max-warnings=0`：PASS（EXIT 0）。
- `npm run typecheck`：PASS（EXIT 0）。
- `npm run build`：PASS（11.67s，EXIT 0）。
- `python Scripts/CheckStructureTree.py --quiet`：PASS（1064/1064，EXIT 0）。
- `python Scripts/CheckUiConventions.py`：PASS（内联 `<svg>` 12/12、硬编码色值 169 ≤ 172，EXIT 0）。
- `python Scripts/CheckBundleBudget.py`：EXIT 1（`landing_view_gzip_kb` `17.55 > 14.20 kB`，其余 3 项为基线既有超出；未修改基线）。
