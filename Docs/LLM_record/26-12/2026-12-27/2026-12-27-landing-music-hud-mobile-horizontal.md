# 落地页音乐 HUD 移动端横向布局对齐桌面端

- 日期：2026-12-27
- 触发：用户反馈暂存区 music dock（落地页首屏音乐 HUD：`.hero-play-hint` + `HeroPlayProgress`）在移动端渲染异常，要求优化修复并对齐桌面端水平

## 背景与根因

移动端截图（`≤480px`）显示音乐 HUD 展开后进度区被拆成三行：

```
[◎ Are You Lost（节选）] [🔊]
▬▬▬▬▬▬▬●▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
00:12          00:51          [前奏]
```

桌面端为紧凑两行（首行提示 + 曲名 + 声音，次行 `当前时间 | 进度条 | 总时长 | 段落徽标` 单行横向排布）。

根因：
1. `HeroPlayProgress.vue` 的 `@media (max-width: 480px)` 强制 `.hero-play-progress__inner { flex-wrap: wrap }`，并把 `.hero-play-progress__track` 设为 `order: -1; flex: 1 0 100%`，导致进度条独占一行、时间与段落徽标被 `space-between` 甩到第二行，与桌面端横向布局完全脱节。
2. `LandingHeroSection.vue` 的 `@media (max-width: 768px)` 把 `.hero-play-hint` 宽度限制为 `min(320px, calc(100% - 1rem))`，展开态 padding 仍沿用桌面的 `0.42rem 0.9rem 0.48rem`，窄屏下进度区可用宽度偏小，进一步诱发换行。

## 修复方案

仅调整移动端媒体查询内的样式，桌面端（`>768px`）零改动：

1. `frontend/src/app/components/landing/HeroPlayProgress.vue`
   - 删除 `@media (max-width: 480px)` 的换行/独占一行规则，进度区在任意宽度保持与桌面端一致的单行横向结构：`当前时间 | 进度条 | 总时长 | 段落徽标`。
   - `@media (max-width: 768px)` 内收紧横向节奏（`gap: 6px`、`padding: 0.16rem 4px`、时间 `0.64rem`、段落徽标 `0.6rem`），保证 320px 窄屏仍可容纳且进度条保留可拖动长度。
   - 保留 `@media (pointer: coarse)` 的 40px 触控高度与常显 12px 滑块拇指。
2. `frontend/src/app/components/landing/LandingHeroSection.vue`（`@media (max-width: 768px)`）
   - `.hero-play-hint` 宽度放宽为 `min(360px, 100%)`，展开态 padding 收紧为 `0.36rem 0.65rem 0.42rem`，让进度条获得接近桌面端的横向空间。
   - `.hero-play-hint__row` 限制 `max-width: 100%`；曲名按钮允许收缩（`min-width: 0`）并对曲名文字做单行省略，避免长曲名（如 `Merry Christmas Mr. Lawrence`）在窄屏把行撑破。
3. `frontend/tests/ui/landingStatItems.test.ts`
   - 新增静态回归断言：`HeroPlayProgress.vue` 不再存在 480px 换行规则；`LandingHeroSection.vue` 移动端不再把 HUD 宽度锁死在 320px，且曲名按钮具备省略约束。

## 验收标准

- 移动端（320px / 375px / 430px 视口）展开 HUD 后，进度区与桌面端一致为单行：`当前时间 | 进度条 | 总时长 | 段落徽标`，不再出现进度条独占一行、时间与徽标散落第二行。
- 长曲名在窄屏下省略不溢出；触控热区保持 `>= 40px`。
- 桌面端（`>768px`）布局与视觉零变化。
- `npm run typecheck`、`npx eslint src --max-warnings=0`、`npx vitest run tests/ui/landingStatItems.test.ts`、全量 `npx vitest run` 及相关仓库静态门禁通过。

## 验证结果

### Automated Verified（自动化验证已通过）

- **前端类型与规范**：
  - `npm run typecheck`（`vue-tsc --noEmit`）：通过（0 错误）
  - `npx eslint src/app/components/landing/LandingHeroSection.vue src/app/components/landing/HeroPlayProgress.vue --max-warnings=0`：通过
- **单元测试**：
  - `npx vitest run tests/ui/landingStatItems.test.ts`：22/22 通过（更新 2 组静态断言：不再存在 480px 换行/`order: -1`，768px 下进度区保持单行并收紧间距；HUD 宽度 `min(360px, 100%)` 与曲名省略约束）
  - 全量 `npx vitest run`：197 个测试文件 / 1,355 条测试全部通过
- **8 项仓库静态门禁**：
  - `CheckStructureTree.py --quiet`：通过（文档 1,084 / 磁盘 1,084，漏登记 0，幽灵 0）
  - `CheckDocumentation.py --quiet`：通过（后端 205/205，TODO 46/46）
  - `CheckConfigRegistry.py -q`：通过
  - `CheckDomainDeps.py frontend/src`：通过（0 违规）
  - `CheckVueParadigm.py frontend/src`：通过（92/92）
  - `CheckUiConventions.py`：通过（z-index 0 / select 0 / 内联 svg 12 / 十六进制 169）
  - `CheckVersionConsistency.py`：通过（V3.7.60）
  - `CheckArchGuardrails.py --quiet`：通过（FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2）

### 未执行 / 待人工确认

- **生产构建与包体积门禁未执行**：当前本地 `node_modules` 与 V3.7.60 的 `frontend/package-lock.json` 不一致（`node 24.11.1` 不满足 `engines.node ">=22 <23"`；vite 8.3.5 ≠ 8.4.4、rolldown 1.2.15 ≠ 1.5.1、terser 5.51.2 ≠ 5.51.4），`vite build` 被 `vite.config.ts` 工具链一致性守卫拒绝；本次仅改 CSS，未执行 `npm ci` 以免改动用户本地依赖环境。
- **真机 / 人工视觉确认**：移动端（320px / 375px / 430px）展开 HUD 确认进度区为单行 `00:12 | 进度条 | 00:51 | 前奏`、长曲名省略不溢出、触控热区 ≥40px；桌面端（>768px）布局零变化。
