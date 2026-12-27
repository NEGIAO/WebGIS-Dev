# 落地页首屏运行时、显存与包体积轻量化优化

> **日期与时间**：2026-12-27（11:43+08:00）
> **状态**：已完成（三层异步分片 + Canvas 按需尺寸/延后绘制/签名去重 + 静音离屏冻结 / 开声全页持续演奏；`typecheck`/`eslint`/`build`/定向单测全绿，8/8 仓库一致性门禁 PASS）
> **关联范围**：`frontend/src/app/composables/useHeroRingMeteors.ts`、`frontend/src/app/composables/heroRingMeteorRenderer.ts`（新增异步分片）、`frontend/src/app/data/heroMelodyScores.ts`（新增紧凑曲谱）、`frontend/src/app/composables/useHeroStatSequencer.ts`、`frontend/src/app/composables/heroStatSequencerRuntime.ts`（新增异步分片）、`frontend/src/app/composables/heroStatSynth.ts`（新增懒加载合成器）、`frontend/src/app/components/landing/LandingHeroSection.vue`、`Docs/Guide/frontend-structure.md`、`frontend/tests/ui/landingHeroRingCompass.test.ts`、`frontend/tests/ui/landingStatItems.test.ts`

---

## 1. 问题与优化前基线

在不削减任何视觉效果、键盘 `1–6` 演奏与双曲旋律（默认《圣诞快乐劳伦斯》+《卡农》）的前提下，压低暂存区落地页首屏升级的真实代价：

1. **Canvas 显存与首帧绘制开销**：高分屏（`dpr = 2`）桌面端 3 张旋转 `<canvas>`（`2048² / 1536² / 1024²`）原始 RGBA 约 `29.00 MiB`；窄屏 `390px`（`dpr = 2`）固定 `768 / 576 / 384 × dpr` 约 `16.31 MiB`（严重超配）。且 `onMounted` 同步绘制 9 道流星（固定 `120` 步 × 3 层柔晕），`MutationObserver` 监听 `<html class>` 无签名去重。
2. **首屏关键路径 JS**：流星绘制器、曲谱数据、编排调度器与 Web Audio 合成器均静态打入 `LandingView-*.js`（`68.36 kB` raw / `20.81 kB` gzip；基线 `14.20 kB`）。
3. **滚出视口后的持续运行时开销**：未接入 `IntersectionObserver`，即使默认静音且滚出 Hero，定时器与 CSS 动画仍持续空转；`.stat-face` 空闲常驻 `will-change: transform`。
4. **维护余量与文档**：`useHeroStatSequencer.ts` 达 `673` 行（距 `TS>700` 红线仅剩 `27` 行）；`Docs/Guide/frontend-structure.md` 描述滞后。

---

## 2. 选定方案与最终架构

### 2.1 三层异步懒加载拆分（零首屏非必要 JS）
- **第 1 层（`requestIdleCallback` 延后）**：`useHeroRingMeteors.ts`（`126` 行轻壳）动态 `import('./heroRingMeteorRenderer')`；绘制器 `heroRingMeteorRenderer.ts`（`237` 行）实现 `resolveMeteorCanvasSize`（按实际 `clientWidth` `32px` 分桶 + `1536/1152/768` 上限）、`lastSignature` 调色板/尺寸去重、按弧跨度自适应分段（`clamp(round(span * 2), 32, 96)`）及 `resize` `220ms` 防抖。
- **第 2 层（挂载 `180ms` 后或用户早按 `1–6`/点击/开声即加载）**：`useHeroStatSequencer.ts`（`214` 行轻壳，零静态值导入曲谱/运行时/合成器，仅保留默认唱名占位与默认静音状态）动态 `import('./heroStatSequencerRuntime')`；运行时 `heroStatSequencerRuntime.ts`（`429` 行）持有 `heroMelodyScores.ts`（`186` 行紧凑元组解码，第 5/6 句复用第 1/2 句平移 `+32` 步）。
- **第 3 层（仅用户开启声音时加载）**：`heroStatSynth.ts`（`154` 行）承载 `WeakMap<AudioContext, GainNode>` 管理的延迟残响总线、钢琴低通琴槌滤波器与木琴泛音合成，保留 `ctx.state !== 'running'` 防爆音保护。

### 2.2 视口离屏策略：静音冻结 / 开声全页持续演奏
按用户明确诉求细化 `heroStatSequencerRuntime.ts` 的离屏策略（`LandingHeroSection.vue` 根 `<section>` 通过 `IntersectionObserver` 维护 `isHeroInView`）：
- **默认静音（`soundEnabled === false`）**：Hero 滚出视口立即 `stopSequencer()`（零定时器、零 DOM 更新），`.hero-section.is-offscreen` 冻结全部背景与卡片 CSS 动画；滚回 Hero 恢复。
- **开启声音后（`soundEnabled && autoSoundEnabled`）**：只要未离开 `LandingView`（组件未卸载）、未切手动键盘模式且标签页可见，整页滚动期间持续演奏不中断；但离屏期间仍执行 `clearVisualBeats()` 并跳过 `djBeatMap` 更新与暂停 Hero CSS 动画（零无意义重绘）；悬停卡片时先发声再跳过视觉抖动以防漏音；滚回 Hero 时（`stepTimer === null` 守卫）不重启/不重复定时器，无缝恢复视觉节拍。
- 离开 `LandingView` 时 `onBeforeUnmount` → `dispose()` + `audioCtx.close()` 彻底停播并清理资源。

### 2.3 CSS 与合成层收敛（`LandingHeroSection.vue`）
- 移除 `.stat-face` 空闲常驻 `will-change: transform`，仅在激活态（`:hover` / `:focus-visible` / `.is-active` / `.is-pulsing` / `.is-beat`）提升合成层。
- 使用 `:is(...)` 合并重复 4 态选择器，保留所有既有单测断言的选择器文本与视觉效果。

---

## 3. 改动文件清单

- `frontend/src/app/composables/heroRingMeteorRenderer.ts`（新增）：独立异步 Canvas 2D 流星绘制器（按需尺寸、自适应分段、调色板/尺寸签名去重）。
- `frontend/src/app/composables/useHeroRingMeteors.ts`：瘦身为延后加载轻壳（`requestIdleCallback` / `requestAnimationFrame`、`MutationObserver`、`resize` 防抖与卸载清理）。
- `frontend/src/app/data/heroMelodyScores.ts`（新增）：紧凑元组编码的双曲曲谱与音位频率配置（《圣诞快乐劳伦斯》39 事件 +《卡农》43 事件）。
- `frontend/src/app/composables/heroStatSynth.ts`（新增）：按需懒加载 Web Audio 合成器（`WeakMap` 残响总线、低通琴槌滤波、`ctx.state !== 'running'` 防护）。
- `frontend/src/app/composables/heroStatSequencerRuntime.ts`（新增）：独立异步双曲编排运行时（静音离屏冻结 / 开声全页持续演奏、悬停不漏音、键盘 `1–6` 与 `Escape`）。
- `frontend/src/app/composables/useHeroStatSequencer.ts`：瘦身为零重依赖轻壳（默认静音、首帧唱名占位、手势内同步创建/恢复 `AudioContext`、早按键转发）。
- `frontend/src/app/components/landing/LandingHeroSection.vue`：接入 `IntersectionObserver` + `.hero-section.is-offscreen` 动画冻结、动态 `will-change` 与 `:is(...)` 选择器合并。
- `Docs/Guide/frontend-structure.md`：登记新增 4 个模块并更新过期注释（`四枚` → `六枚`）。
- `frontend/tests/ui/landingHeroRingCompass.test.ts`：覆盖绘制器异步分片、签名去重、延后绘制、`resize` 清理与离屏动画冻结。
- `frontend/tests/ui/landingStatItems.test.ts`：补齐 `heroMelodyScores` 39/43 事件保真校验、三层异步导入校验、修复 `isHeroInView` 测试警告，并新增静音离屏冻结 / 开声全页持续演奏 / 卸载停播行为单测。

---

## 4. 实测验证结果

### 优化前后核心指标对比

| 指标 | 优化前（暂存区） | 优化后 | 变化 |
| :--- | ---: | ---: | ---: |
| `landing_view_gzip_kb`（落地页首屏 JS） | `20.81 kB` (`68.36 kB` raw) | **`17.73 kB`** (`57.30 kB` raw) | **`-3.08 kB` gzip (`-11.06 kB` raw)** |
| `LandingView-*.css`（落地页 CSS） | `12.61 kB` (`79.33 kB` raw) | **`12.47 kB`** (`77.57 kB` raw) | `-0.14 kB` gzip (`-1.76 kB` raw) |
| 异步分片 `heroRingMeteorRenderer-*.js` | 内联在 LandingView | `1.56 kB` gzip (`4.21 kB` raw) | 独立 `idle` 分片（静态引用 False） |
| 异步分片 `heroStatSequencerRuntime-*.js` | 内联在 LandingView | `2.77 kB` gzip (`6.24 kB` raw) | 独立 `180ms` 后加载分片（静态引用 False） |
| 异步分片 `heroStatSynth-*.js` | 内联在 LandingView | `0.87 kB` gzip (`2.52 kB` raw) | 仅开声时加载（LandingView 静态/直接动态均 False） |
| Canvas 原始位图显存（桌面 `dpr=2`） | `29.00 MiB` (`2048²/1536²/1024²`) | `16.31 MiB` (`1536²/1152²/768²`) | **`-43.8%`** |
| Canvas 原始位图显存（`390px` 手机 `dpr=2`） | `16.31 MiB` (`1536²/1152²/768²`) | `4.08 MiB` (`768²/576²/384²`) | **`-75.0%`** |
| `useHeroStatSequencer.ts` 行数 | `673` 行（逼近 `TS>700`） | `214` 行 | **`-459` 行** |
| `useHeroRingMeteors.ts` 行数 | `243` 行 | `126` 行 | `-117` 行 |
| `LandingHeroSection.vue` 行数 | `1,803` 行 | `1,786` 行 | `-17` 行 |

### Automated Verified（最终代码编辑后实跑）

- **前端检查与构建**（`frontend/`）：
  - `npm run typecheck`：PASS（EXIT 0）
  - `npx eslint src tests/ui/landingStatItems.test.ts tests/ui/landingHeroRingCompass.test.ts --max-warnings=0`：PASS（EXIT 0；单测文件最终修订后复跑 `eslint tests/ui/landingStatItems.test.ts --max-warnings=0` 同样 EXIT 0）
  - 定向单测：`npx vitest run tests/ui/landingHeroRingCompass.test.ts tests/ui/landingStatItems.test.ts tests/ui/landingFeatureDemoLink.test.ts tests/ui/landingVersionSourceOrder.test.ts` — **4 文件 / 13 用例通过**（EXIT 0，`landingStatItems.test.ts` 零 Vue 警告）
  - 全量单测（改离屏策略前实跑）：`196/197` 文件通过（`1332/1333` 用例通过）；唯一失败项 `tests/extent/extentTocSources.test.ts:343`（`ExtentPicker.vue` 匹配 `/tocExtentSources/`）为与落地页无关的既有问题，未触碰。
  - `npm run build`：PASS（`9.79s`，EXIT 0）
  - 分片隔离验证：`heroRingMeteorRenderer-*.js`（`LandingView static=False dynamic=True | index ref=False`）、`heroStatSequencerRuntime-*.js`（`LandingView static=False dynamic=True | index ref=False`）、`heroStatSynth-*.js`（`LandingView static=False dynamic=False | index ref=False`）。
- **仓库一致性门禁（8/8 PASS）**：
  - `CheckStructureTree.py --quiet`：PASS（`1070/1070`，漏登记 0、幽灵条目 0）
  - `CheckDocumentation.py --quiet`：PASS（后端 `205/205`，TODO `46/46`）
  - `CheckConfigRegistry.py -q`：PASS
  - `CheckDomainDeps.py frontend/src`：PASS（`TOTAL: 0`）
  - `CheckVueParadigm.py frontend/src`：PASS（`91` 个）
  - `CheckUiConventions.py`：PASS（z-index `0/0`、原生 `<select>` `0/0`、内联 `<svg>` `12/12`、硬编码 hex `169 ≤ 172`）
  - `CheckVersionConsistency.py`：PASS（`V3.7.58`）
  - `CheckArchGuardrails.py --quiet`：PASS（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）
- **包体积门禁（未调整基线 `Scripts/bundle-budget-baseline.json`）**：
  - `CheckBundleBudget.py`：EXIT 1（`landing_view_gzip_kb` 已由 `20.81` 压至 `17.73 kB`，仍超基线 `14.20 kB` `+3.53 kB`；其余 4 项为既往既有微幅超出：`cesium_container_gzip_kb` `188.54 > 188.21`、`entry_closure_gzip_kb` `86.38 > 86.02`、`entry_js_gzip_kb` `23.89 > 23.87`、`home_view_gzip_kb` `208.73 > 208.61`）。

### Needs Real-Device / Manual Verification

- 桌面端与移动端浏览器查看首屏背景三环流星在 `requestIdleCallback` 延后绘制后的平滑度、主题切换（`data-theme`）实时重绘与窗口缩放防抖表现。
- 默认静音向下滚动至「核心功能 / 技术栈 / 开源」后确认 Hero 动画与卡片节拍冻结；滚回 Hero 正常恢复。
- 点击喇叭开关开启声音后向下滚动至页脚确认整页持续演奏不中断、不漏音，悬停卡片同样不漏音；滚回 Hero 确认视觉节拍无缝恢复且不重启/不倍速；切换路由离开 `LandingView` 后确认立即静音停播。
- Safari / iOS 确认首次点击喇叭开关即可正常解锁声音。
