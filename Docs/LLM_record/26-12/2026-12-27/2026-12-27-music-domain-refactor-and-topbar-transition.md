# 全局音乐领域重构（`@common/music/`）与 Register ↔ TopBar 滑翔过渡

- 日期：2026-12-27
- 目标：从系统宏观架构出发收拢分散的 16 个音乐相关文件，恢复规范的垂直领域切片与 `X.vue / X.ts` 视图逻辑分离，并补齐从右下角悬浮播放器（Landing / Register）飞入桌面端地图 `TopBar`（以及返回）的平滑轨迹过渡。

## 根因诊断

自上个版本起引入背景音乐并演进至全站跨路由播放后，相关代码散落在 4 处，职责边界模糊：

1. **命名与归属错位**：全站播放器仍名为 `LandingMusicDock.vue` 并放在 `app/components/landing/`，实际已被 `App.vue` 全局托管。
2. **层级混杂**：Web Audio 物理建模合成器（`heroStatSynth.ts`、`heroBalladSynth.ts`、`heroCharacterSynths.ts`）、Canvas 2D 轨迹绘制器（`musicDockTrailRenderer.ts`）与调度引擎（`heroStatSequencerRuntime.ts`）被平铺在 `app/composables/`。
3. **数据分散**：三首钢琴总谱、曲目目录与音色枚举平铺在 `app/data/`，与落地页静态配置混在一起。
4. **跨域跳变无过渡**：`globalMusicBridge.ts` 挂在 `domains/common/shell/`，而 `/register → /home` 时 `dockMode` 从 `landing-float` 直接切换为 `topbar`，`<Teleport>` 瞬移且被 `GlobalLoading` 遮罩覆盖，用户看不到飞入顶栏的过程。

## 目标架构（垂直领域切片）

对齐 `domains/common/weather/`、`compass/`、`chat/`、`user/` 的既有范式，新建 **`frontend/src/domains/common/music/`**：

```text
frontend/src/domains/common/music/
├── components/
│   ├── GlobalMusicDock.vue      # 纯视图 + 内联 scoped 样式 + 单行 script src
│   └── GlobalMusicDock.ts       # defineComponent + export class Instance（通过 CheckVueParadigm）
├── composables/
│   ├── useGlobalMusicEngine.ts  # 跨路由/跨标签常驻音频引擎单例（动态加载 runtime）
│   └── useMusicDockController.ts# 模式切换、GlobalLoading 延后滑翔、轨迹与弹入编排
├── services/
│   ├── globalMusicBridge.ts     # ~500B 零重依赖状态/动作桥接（入口闭包唯一新增分片）
│   ├── musicSequencerRuntime.ts # 多声部曲谱调度器 + Web Audio lookahead（≤ 700 行）
│   ├── musicDockTrailRenderer.ts# Canvas 2D 彗星弧线绘制器（下行与上行视口内曲线）
│   └── synth/
│       ├── pianoSynth.ts        # 总路由 + 清透三角钢琴厅堂混响总线
│       ├── balladPianoSynth.ts  # 抒情温暖钢琴独立总线（我好想你）
│       └── characterSynths.ts   # 八音盒 / 风琴 / 吉他特征合成器
└── data/
    ├── timbres.ts               # 7 档音色定义与标签键
    ├── trackCatalog.ts          # 曲目目录、时间轴与段落查询工具
    └── scores/
        ├── abMajorPianoScore.ts
        ├── lawrencePianoScore.ts
        └── missYouPianoScore.ts
```

落地页专属层仅保留：`app/components/landing/LandingHeroSection.vue`、`HeroPlayProgress.vue` 及 `app/composables/useHeroStatSequencer.ts`（15s 轻量纯视觉预览 + 6 枚圆币适配层，委派至 `@common/music`）。

## Register/Landing ↔ TopBar 平滑过渡设计

1. **拆分双 `<Teleport>`**：
   - 全屏飞行轨迹 `<canvas>` 恒定 Teleport 至 `body`（`z-index: calc(var(--z-modal, 2000) + 10)`），永远不被 `TopBar` / `HomeView` 裁剪。
   - 播放器本体 `<aside class="music-dock">` 仍按模式 Teleport 至 `#topbar-music-slot` 或 `body`。
2. **向上/向下双模式贝塞尔轨迹**：
   - 升级 `computeFlightControlPoints(origin, target)`：
     - 下行（`dy >= 0`，Hero → 右下角 / TopBar → 右下角）：保持拱起弧线且控制点 `y >= 24`。
     - 上行（`dy < 0`，Register/Landing 右下角 → TopBar）：采用优雅右偏上滑 S 型弧线，控制点全部夹持在视口内（`y >= 28`），杜绝曲线冲出屏幕顶部。
3. **跨路由坐标快照与 `GlobalLoading` 延后播放**：
   - `useMusicDockController` 在 `watch(dockMode, ..., { flush: 'pre' })` 中于 Teleport 切换前采集旧唱片中心坐标 `from`。
   - 安全检测 `getActivePinia() ? useAppStore() : null`：若路由切换期间 `appStore.loading === true`（如 `/register → /home` 地图加载遮罩），先将目标播放器保持隐藏（`phase = 'launching'`），等 `appStore.loading` 变为 `false`、地图与顶栏露出后，再播放 `920ms` 彗星滑翔飞入 `TopBar` 并弹性展开！
   - 距起点小于 `36px` 或无有效尺寸时直接落位，避免多余动画。

## 验收标准

- `npm run typecheck`、`npx eslint src --max-warnings=0`、`npx vitest run`（全量）、`npm run build` 均通过。
- 8 项仓库静态门禁通过，`CheckVueParadigm` 范式化组件计数由 `91` 增至 `92`（新增 `GlobalMusicDock`）。
- 确认 `globalMusicBridge` 为入口闭包唯一新增轻分片，零重型音乐模块泄漏；不改动 `Scripts/bundle-budget-baseline.json`。
- 单测覆盖：上行曲线全程不越界视口、`landing-float → topbar` 在 `loading=true` 时延后起飞且在 `loading=false` 时立即执行、`GlobalMusicDock` 范式与双 Teleport / UI 规范。

## 验证结果

### Automated Verified（自动化验证已通过）

- **架构清理核验**：
  - `frontend/src/app/` 下仅保留落地页专属 `useHeroStatSequencer.ts`（15s 视觉预览 + 6 枚圆币适配）、`LandingHeroSection.vue` 与 `HeroPlayProgress.vue`；`domains/common/shell/`、`app/data/`、`app/components/landing/` 零遗留旧音乐文件。
  - 全部 14 个全局音乐模块已收拢至 `frontend/src/domains/common/music/`（`components/`、`composables/`、`services/`、`services/synth/`、`data/`、`data/scores/`）。
- **前端类型与代码规范**：
  - `npm run typecheck`（`vue-tsc --noEmit`）：通过（0 错误）
  - `npx eslint src --max-warnings=0`：通过（0 错误 / 0 警告）
- **单元测试**：
  - 全量 `npx vitest run`：197 个测试文件 / 1,348 条测试全部通过（新增：上行贝塞尔曲线视口边界校验、`landing-float → topbar` 在 `GlobalLoading` 激活期间延后滑翔并在退场后立即发射、双 Teleport 与 `GlobalMusicDock.vue/ts` 范式校验）
- **生产构建与分片验证**：
  - `npm run build`：通过（10.46s）
  - 入口闭包（14 chunks）：`globalMusicBridge-BqjFJWyU.js` 仍为 **518 B**（唯一新增轻分片），零重型音乐模块泄漏。
  - 异步分片：`GlobalMusicDock-DRFxqoRT.js`（18,181 B）与 `GlobalMusicDock-BRxuNBke.css`（16,895 B）独立按需加载。
- **8 项仓库静态门禁**：
  - `CheckStructureTree.py --quiet`：通过（1,083/1,083，漏登记 0，幽灵条目 0）
  - `CheckDocumentation.py --quiet`：通过（后端 205/205，TODO 46/46）
  - `CheckConfigRegistry.py -q`：通过
  - `CheckDomainDeps.py frontend/src`：通过（0 违规）
  - `CheckVueParadigm.py frontend/src`：通过（**92 个全部通过**，较重构前 91 → 92 新增 `GlobalMusicDock`）
  - `CheckUiConventions.py`：通过（`z-index` 0 / `<select>` 0 / 内联 `<svg>` 12 / 硬编码十六进制 169）
  - `CheckVersionConsistency.py`：通过（`V3.7.59`）
  - `CheckArchGuardrails.py --quiet`：通过（FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2）
- **包体积门禁对比（`CheckBundleBudget.py`，未修改 `Scripts/bundle-budget-baseline.json`）**：
  - `cesium_container_gzip_kb`：188.66 vs 基线 188.57 (+0.09；较重构前 +0.00)
  - `entry_js_gzip_kb`：24.12 vs 基线 23.89 (+0.23；较重构前 +0.02)
  - `entry_closure_gzip_kb`：87.60 vs 基线 86.65 (+0.95；较重构前 +0.01)
  - `home_view_gzip_kb`：208.84 vs 基线 208.73 (+0.11；较重构前 +0.00)
  - `landing_view_gzip_kb`：21.85 vs 基线 19.79 (+2.06；较重构前 +0.00)

### Needs Real-Device / Manual Verification（待真机 / 人工确认）

- 桌面浏览器实测：从 `/` 或 `/register` 登录进入 `/home` 时，`GlobalLoading` 淡出后彗星从右下角平滑 S 型弧线飞入 `TopBar` 中央并展开；缩窄窗口或返回落地页时平滑滑落回右下角；音色菜单在 `TopBar` 模式下向下弹出无裁剪。
- iOS Safari / 移动端真机实测：音色弹出菜单方向、触控热区（≥ 40px）、旋转黑胶唱片无黑块异常及底部安全区适配。
