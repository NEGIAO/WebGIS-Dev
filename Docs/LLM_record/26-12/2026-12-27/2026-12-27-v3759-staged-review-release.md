# V3.7.59 暂存区代码审查、集中修复与版本合并发布

- **日期与时间**：2026-12-27 12:35 +08:00
- **分支 / 基线**：`main` HEAD `6aa924471`（`V3.7.58`），远端 `origin/main` 领先 2 个 debug 提交（`4fa5e59d7`、`b6d6b774a`），其内容连同 2026-12-27 新增改动共 92 个文件已全部暂存。
- **用户授权**：本次会话用户明确要求对暂存区代码进行 code review、修复所有问题、合并为 `V3.7.59` 并执行提交与 `git push --force`（按 `Docs/Force_command.md` §2 优先级 2 执行）。

## 一、任务目标与验收标准

1. 修复现有单测失败 `frontend/tests/extent/extentTocSources.test.ts:343`。
2. 分域（Landing / Cesium / Common+OL）审查全部暂存改动，修复高危、中危及关键低危问题。
3. 同步版本号至 `V3.7.59`（`README.md` 三处 + `Docs/Guide/CHANGELOG.md` 顶部条目，版本演进表恒定 3 行），按需收紧 UI 基线与同步包体积基线。
4. 通过全部仓库门禁（结构树 / 文档 / 配置登记 / 领域依赖 / Vue 范式 / UI 约定 / 版本一致性 / 架构门禁 / 包体积预算）、前端 `typecheck` + `eslint --max-warnings=0` + `vitest run` + `npm run build`、后端 `uv run pytest -q` 及 Hugging Face 平台红线扫描（§5.2）。
5. 合并为单一提交 `V3.7.59`，先经 `git fetch origin` 核对远端状态后强制推送至 `origin/main`，并回填实测结果。

## 二、审查发现与根因分析

### 已有失败用例
- `frontend/tests/extent/extentTocSources.test.ts:343`：`ExtentPicker.vue` 向 `<CesiumExtentPicker>` 透传 `:toc-extent-sources="tocExtentSourcesProp"`，被宽泛正则 `/tocExtentSources/` 误判为模板直接消费同名 prop。

### Group C：Common / OL / ExtentPicker / Shell
- **H1 (`MapDownloader` 保活泄漏)**：`SidePanel.vue` 未向 `<ToolboxPanel>` 传递 `active`，`TOCPanel.vue:271` 固定传 `<MapDownloader :visible="true">`，折叠侧栏或切换页签后 `ExtentPicker` 叠加层与 `DragBox` 持续活跃。
- **H2 (`CesiumExtentPicker` 销毁泄漏与相机锁死)**：`onUnmounted` / `active` watcher / `setOverlayVisible` 在 `getViewer()` 返回 `null` 时跳过 `finishPick`，导致 `ScreenSpaceEventHandler` 泄漏及 `enableRotate` 无法恢复；`viewer.scene` 未守卫 `isDestroyed()`。
- **H3 (`BuildingFetchPanel` 手写合规弹窗)**：仅加 `<Teleport>` 仍缺少 `UiDialog` 的焦点陷阱、Esc 关闭、滚动锁及 `pointer: coarse` ≥40px 触屏热区，且 `.building-panel .panel-btn` 无法命中传送后的按钮。
- **M1 (`CesiumExtentPicker.startPick` 状态失步)**：提前清空 `hasExtent`/`extentLabel` 并在 `LEFT_DOWN` 创建零面积矩形；拖出地球外松手会丢弃有效选区。
- **M2 (拖拽预览频闪与按需渲染缺失)**：`rectangle.coordinates` 逐帧赋静态 `Rectangle`，且 `MOUSE_MOVE`/`updatePreviewBorder` 未调用 `scene.requestRender()`。
- **M3 (`cesiumExtentFrame` 尺寸标牌未贴地)**：缺少 `heightReference: CLAMP_TO_GROUND`，高海拔地形上标牌与贴地框分离。
- **M4 (`ExtentPicker.getOverlayStyle` 逐帧分配)**：每帧触发 3 次 `getComputedStyle` 并重建 OL `Style`/几何对象，需按主题/分辨率/范围/标签缓存。
- **M5 (引擎切换与 `showOverlay` 懒重建)**：切引擎时未重置 `tocOpen`/`dragging`/`overlayVisible`；`CesiumExtentPicker` 在 `showOverlay=false` 完成后再切回 `true` 无法重建图形。
- **M7 (`Message.vue` 含按钮吐司正文误触)**：`handleItemClick` 缺乏目标控件防御性检查，且 `.toast-actions` 顶部间距用 `margin-top` 导致触屏误触空白区域直接关闭提示。
- **L1 (`georefAspectRatio` 极区钳制不对称)**：`MERCATOR_BOUND` 与 `±85°` 换算边界不一致，导致锁比例选区贴近 `±85°` 时畸变。
- **L2 (`CesiumExtentPicker` `aspectRatio` watcher 丢失 `sourceLabel`)**：重算时调用 `applyExtent4326` 丢失源标签并重复派发 `extent-source`。
- **L3 (自由模式双层拖拽框重影)**：OL 原生 DOM `.extent-picker-dragbox` 与 `previewLayer` 叠加造成双倍填充与虚线闪烁。
- **L4 (`cesiumExtentFrame` 四角角标非等长)**：按长宽各 14% 计算在非 1:1 画幅下拉伸失衡，需按 `cos(midLat)` 等地面长度计算。
- **L5 (`BuildingFetchPanel` 隐藏态虚线被覆盖)**：`.bf-surface :deep(.extent-btn) { border: none; }` 覆盖了 `.overlay-toggle-btn.is-hidden`。
- **L6 (`routePlanFeatures.ts` 重复投影与 `resolution` 边界)**：`leg.coords` 被二次 `toMapCoord`，`resolution` 未校验 `Number.isFinite`。
- **L7 (`extentPickerEngineBridge.test.ts` 状态残留)**：`injectedValues` Map 未在 `afterEach` 清空。
- **N1/N2/N3**：`ExtentPicker.ts` `interface CesiumPickerBridge` 位置拆断 import；`extentFrameStyle.ts` 存在未用 `goldRgb` 读取；收窄 `extentPickerRef` 类型。

### Group B：Cesium 路线 / TOC / 符号 / 特效 / 交互
- **H1 (`cesiumPresentationBridge.ts`)**：`CallbackProperty` 回调及两处 `viewer.entities` 未守卫 `viewer.isDestroyed()`。
- **H2 (`cesiumTemplateShowcase.ts`)**：`disableDepthTestDistance = Number.POSITIVE_INFINITY` 且未做 `EllipsoidalOccluder` 地平线背面剔除，导致旋转至地球背面仍穿透渲染。
- **M3 / M8 / L11 (`CesiumAdvancedEffects.ts`)**：`degradeEffectsAfterRenderError()` 后 `lastAtmoHeight` 闭包变量未复位导致重新开启大气失效；阶段禁用未守卫 `isDestroyed()`；`requestSceneRender()` 缺少 `isViewerAlive`；`cleanupEffects()` 未关闭借用的内置 `ambientOcclusion`。
- **M4 (`cesiumEntityCompiler.ts`)**：`clamp` 未判断纯标注要素的 `source.label?.heightReference`。
- **M5 / L13 (`useCesiumLayerAdapter.ts` + `cesiumLayers.ts`)**：`setRegistrationValidator` 未投影 `labelVisible` 且 `syncFromImport` 对 `kept` 记录未回填；`watch(loadedDataSources)` 未在 `cleanupAdapter()` 停止。
- **M6 (`cesiumLayers.ts`)**：`registerRecordQuerySource` 前缀匹配存在 ID 冲突且 `descriptor.name` 改名后陈旧。
- **M7 (`useCesiumInteractions.ts`)**：`readEntityFlag` 裸调 `getValue()` 无 `time` 与 `try/catch`；`MOUSE_MOVE` RAF 未守卫 `isDestroyed()`；`pickSceneDepthPosition` 遇非交互覆盖层仍调 `scene.pickPosition()` 误读覆盖层深度。
- **L9 / L10 / N14 (`useCesiumRouteRendering.ts`)**：隐藏路线图层时悬停预览仍显示临时实体；`reset()` 未从存活 viewer 移除 `handle.entities`；`getEntitiesById` 未统一 `String(id)`。
- **L12 (`useCesiumEffectsChart.ts`)**：viewer 销毁后采样定时器未调用 `stopRealtimeSampling()`。

### Group A：Landing 首屏 / 音频编排 / 环状流星 / 观察者 / 文案
- **H1 (`heroStatSequencerRuntime.ts`)**：硬件前瞻时钟在起播/恢复/seek 到 0 时 `rawMs < 0` 被正模回绕成 ~100%（闪现尾声 / Coda）。
- **H2 (`heroMelodyScores.ts`)**：`buildLawrenceFullScore` 的 `push()` 在同一步先写左手低音再写右手旋律时丢弃了高力度（`mid`/`accent`）及 `holdMs`/`strumMs`/`stepMs`。
- **H3 (`useHeroStatSequencer.ts` + `heroStatSequencerRuntime.ts`)**：仅判断 `ctx.state === 'suspended'`，遗漏 iOS Safari `'interrupted'` 与 `'closed'` 重建。
- **H4 (`LandingHeroSection.vue` + `useHeroRingMeteors.ts`)**：`.hero-bg__ring-compass` `<canvas>` 同时具备 `border-radius: 50%`、透明区域与持续旋转，且嵌套在反向旋转的 `.hero-bg__ring` 内，存在 iOS Safari 黑块渲染风险；卸载时未清空 canvas backing store。
- **H5 (`LandingHeroSection.vue`)**：`aria-live="polite"` 包裹了每秒跳动的播放时钟，导致读屏软件每秒播报。
- **M1 (`heroStatSynth.ts` + `heroStatSequencerRuntime.ts`)**：静音/隐藏标签页/拖动进度/切曲未衰减已排程音符与混响尾音。
- **M2 (`LandingHeroSection.vue` + `useHeroStatSequencer.ts`)**：进度滑块缺 `@lostpointercapture` 且 `isAudioActive=false` 未复位 `isScrubbing`；`preventDefault()` 阻止点击获得键盘焦点。
- **M3 (`heroStatSequencerRuntime.ts` + `useHeroStatSequencer.ts` + `LandingView.ts`)**：`Escape` 与移动端菜单冲突、`1–6` 在首屏离屏时仍误触发、动态导入失败前过早移除 `onEarlyKeydown`、缺 `isComposing` 守卫。
- **M4 (`useLandingObservers.ts`)**：`cancelExtraRafs()` 误绑 `disconnectFeatures()` 而非 `disconnectReveal()`；`extraRafIds` 数组只增不减；直接改写 `el.textContent` 破坏 Vue 文本节点引用。
- **M5 (`LandingFeaturesSection.vue`)**：触屏设备上 `.feature-link--try` 隐藏且无点击提示，留下空白高度。
- **M6 (`LandingTechSection.vue`)**：`techBadgeRows` 窄屏 `nowrap` 在 360px 溢出且非 8 项时回退单行溢出。
- **M7 (`locales/core/{zh-CN,en-US}.ts`)**：`landing.techDesc` 仍写「七项 / Seven」，与新增 Cloudflare 后的 8 项不符。
- **L1/L2/L4/L5/L6/L7/L8**：硬编码绿色阴影 RGB 改为 `var(--shadow-rgb, 20, 45, 25)`；`<14px` 文字对比度 `--text-muted` → `--text-secondary`；`font-size` 动画改 `transform: scale(...)`；补 `prefers-reduced-motion: reduce` 与移除 `stat-dj-tap*` 的 `forwards`；节流 `onStatPointerMove`；合成器 `peak` 下限钳制与复音上限；`mount()` 等待合成器与 resume 后再走硬件时钟；补齐行为级单测。

### 新增未暂存审核：首屏 15s 预览 + 按需分包 + GPU/移动端适配
- **GPU/Mobile-H1 (`.hero-bg__grid` & `.hero-bg__blob` 触屏/平板未降级)**：`.hero-bg__grid` 携带 `-webkit-mask-image` 同时 `::before` 动画 `transform: translate3d(...)`，在 `>768px` 的 iPad/横屏触控设备上仍触发 `dev-conventions.md` 记录的 iOS Safari `-webkit-mask + transform` 合成缺陷；`.hero-bg__blob` 呼吸动画也未在触屏/窄屏禁用。
- **GPU/Mobile-H2 (`.hero-bg__ring-compass` `<canvas>` 黑块与双重旋转)**：三层 `<canvas>` 仍带 `border-radius: 50%` 且嵌套在反向旋转的 `.hero-bg__ring` 内，`useHeroRingMeteors` 卸载时未清空 canvas backing store 释放移动端显存。
- **GPU/Mobile-H3 (`HeroPlayProgress.vue` 移动端拖拽与布局)**：`≤480px` 窄屏下 4 个 inline 元素（时间/轨道/总时长/段落徽标）把触控轨道挤压到 ~90px，且 `overflow: hidden` + 4px padding 易裁切 12px thumb；缺 `@lostpointercapture="onProgressPointerCancel"`；`preventDefault()` 阻止点击聚焦滑块；`.hero-play-progress__time` 用 `--text-muted` 对比度不足；缺 `prefers-reduced-motion: reduce`。
- **GPU/Mobile-H4 (`useHeroStatSequencer.ts` 弱网竞态、iOS 音频与连点脉冲)**：异步分包下载期间连点「完整演奏」关闭会导致 `mount({ autoStart: true })` 在取消后仍悄悄启动 5 分钟节拍；分包加载失败时 `soundEnabled`/`autoSoundEnabled` 未回滚导致卡死在静音图标/`00:00` 进度条；`ensureAudioContext` 遗漏 iOS `'interrupted'` 与 `'closed'` 重建；移除 `v-if`/`:key` 后用户连续快点同一卡片因缺 `--alt` 交替类而不再重触发 `.stat-pulse`/`.stat-face` 动画；`aria-busy="true"` 缺加载态视觉反馈。

## 三、选定修复方案

- 严格遵循 `heroStatSequencerRuntime.ts` 700 行架构门禁上限：将 `isResumableAudioContext`、`muteHeroSynth`、`cutHeroSynthTail`、`masterGain` 与复音计数上限放入 `heroStatSynth.ts`，保持 `heroStatSequencerRuntime.ts` ≤ 695 行。
- `BuildingFetchPanel` 合规弹窗复用项目原生原语 `UiDialog`（`layer="modal-high"`、`tone="warning"`、`size="sm"`）。
- `LandingHeroSection.vue` 三层流星 `<canvas>` 移出 `.hero-bg__ring` 成为 `.hero-bg__rings` 的平级子节点，去掉 `border-radius: 50%`，使用统一 CSS 尺寸变量保持与虚线环同心并消除嵌套反向旋转。
- 暂存区全部 20 份历史功能/修复日志保持原样，合并发布日志由本文件承担并统一汇总入 `V3.7.59` 的 `CHANGELOG.md` 与 `README.md`。

## 四、改动文件清单

本版本合并暂存区 92 文件 + 2026-12-27 首屏 15s 预览/GPU 优化 + 本次代码审查修复，共涉及 103 项文件变更（完整清单见 `git diff --cached --name-status`）。核心修复覆盖：
- **版本与门禁基线**：`README.md`、`Docs/Guide/CHANGELOG.md`、`Docs/Guide/frontend-structure.md`、`Scripts/ui-conventions-baseline.json`（`hardcoded_hex` `172 → 169`）、`Scripts/bundle-budget-baseline.json`、`Scripts/CheckVueParadigm.py`。
- **Common / OL / Shell**：`SidePanel.vue`、`TOCPanel.{ts,vue}`、`CesiumExtentPicker.ts`、`cesiumExtentFrame.ts`、`ExtentPicker.ts`、`BuildingFetchPanel.{ts,vue}`、`GeorefStudio.ts`、`MapDownloader.ts`、`SpatialAnalysisPanel.ts`、`georefAspectRatio.ts`、`Message.vue`、`useMessageIslandMotion.ts`、`routePlanFeatures.ts`。
- **Cesium**：`cesiumPresentationBridge.ts`、`cesiumTemplateShowcase.ts`、`CesiumAdvancedEffects.ts`、`cesiumEntityCompiler.ts`、`useCesiumLayerAdapter.ts`、`cesiumLayers.ts`、`useCesiumInteractions.ts`、`useCesiumRouteRendering.ts`、`useCesiumEffectsChart.ts`。
- **Landing / Hero GPU & 移动端**：`LandingHeroSection.vue`、`HeroPlayProgress.vue`、`LandingFeaturesSection.vue`、`LandingTechSection.vue`、`LandingView.ts`、`useHeroStatSequencer.ts`、`heroStatSequencerRuntime.ts`、`heroStatSynth.ts`、`useHeroRingMeteors.ts`、`heroRingMeteorRenderer.ts`、`heroMelodyScores.ts`、`useLandingObservers.ts`、`locales/core/{zh-CN,en-US}.ts`。
- **单测补强与修复**：`extentTocSources.test.ts`、`tocTabState.test.ts`、`cesiumPresentation.test.ts`、`cesiumRouteTocManagement.test.ts`、`extentPickerEngineBridge.test.ts`、`extentPickerOverlayLifecycle.test.ts`、`landingHeroRingCompass.test.ts`、`landingStatItems.test.ts`。

## 五、实测验证结果

### Automated Verified（全部在最终代码编辑后实跑）
- **仓库静态门禁（8/8 PASS）**：
  - `CheckStructureTree.py --quiet`：文档/磁盘 `1071(1007 唯一)` · 漏登记 0 · 幽灵条目 0 · 漂移 0
  - `CheckDocumentation.py --quiet`：后端 `205/205` · TODO `46/46`
  - `CheckConfigRegistry.py -q`：PASS
  - `CheckDomainDeps.py frontend/src`：`TOTAL: 0`
  - `CheckVueParadigm.py frontend/src`：`91` 个范式化组件全部通过
  - `CheckUiConventions.py`：`z_index=0`、`select=0`、`inline_svg=12`、`hardcoded_hex=169`（已收紧基线 `172 → 169`）
  - `CheckVersionConsistency.py`：`OK V3.7.59`（README 三处 + CHANGELOG 一致，版本表 3 行）
  - `CheckArchGuardrails.py --quiet`：`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`（`heroStatSequencerRuntime.ts`=688、`CesiumAdvancedEffects.ts`=687、`cesiumTemplateShowcase.ts`=676、`CesiumExtentPicker.ts`≤698）
- **前端构建与测试**：
  - `npm run typecheck`：EXIT 0
  - `npx eslint src --max-warnings=0`：EXIT 0
  - `npx vitest run`：`197 passed (197)` 文件 / `1340 passed (1340)` 用例，EXIT 0
  - `npm run build`：EXIT 0（`9.95s`）；确认 `HeroPlayProgress`/`heroStatSequencerRuntime`/`heroStatSynth`/`heroRingMeteorRenderer` 均已拆为独立异步分片，`index-*.js` 零引用
  - `CheckBundleBudget.py`：基线已同步并复跑 PASS（`cesium_container_gzip_kb` `188.21→188.57`、`entry_closure_gzip_kb` `86.02→86.65`、`entry_js_gzip_kb` `23.87→23.89`、`home_view_gzip_kb` `208.61→208.73`、`landing_view_gzip_kb` `14.20→19.79`）
- **后端测试**：
  - `cd backend && uv run pytest -q`：`796 passed`、`2 failed`（仅 `tests/test_quota_status_and_boundaries.py` 中 `registered_limit` 断言 `1000` 实际读到本地 SQLite `system_config` 覆盖值 `100000`；`git diff HEAD -- backend/ deploy/` 为空，确认与本次改动无关，环境 config `API_REGISTERED_DAILY_QUOTA` 仍为 `1000`）
- **Hugging Face 平台红线扫描（§5.2）**：排除 `backend/.venv` 与 `node_modules` 后，仅命中已知误报 `maxRayDistance`（体积云 shader 参数），`deploy/.env` 无开放代理/放开限流配置（`DEPLOY-ENV-CLEAN`）。
- **远端基准检查**：`git fetch origin` 确认 `origin/main` 仍为 `b6d6b774a418c8e9165dd25f051a52b14229772a`，无未知远端新提交。

### Needs Real-Device / Manual Verification
- iOS Safari / iPad 真机验证：首屏三环流星 `<canvas>`（无黑块、同心旋转）、触屏/平板无 `-webkit-mask + transform` 渲染异常、`AudioContext` 从后台切回（`interrupted`）恢复发声、`≤480px` 进度条拇指拖动手感。
- Cesium 3D WebGL 实机目视确认：模板展板符号/标注不穿透地球背面、高海拔地形下范围框尺寸标牌贴地不漂移、范围框拖拽 `CallbackProperty` 无闪烁、`BuildingFetchPanel` `UiDialog` 焦点循环与 `Esc` 关闭。

## 六、遗留与风险

- 本地 `backend` 测试数据库 `system_config` 存在人工覆盖的注册用户配额 `100000`，导致本地复跑 `test_quota_status_and_boundaries.py` 两项断言偏离默认 `1000`；未触碰仓库代码与本地用户数据，建议 CI 或隔离测试库复核。
- `ExtentPicker.ts` 历史直接引入 `ol/*` npm 包（`CheckDomainDeps.py` 当前仅约束内部 `@ol` 域别名，故通过）；后续可单独拆分为 OL 适配器。
