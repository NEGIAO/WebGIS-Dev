# 2026-12-20 移动端图层切换器（.layer-switcher）展开纯绿块与骨架屏失效修复

> 日期与时间：2026-12-20  
> 任务等级：L2 常规（缺陷排查与修复）  
> 现象反馈：移动端首次加载默认折叠，点击展开后先出现约 1s 纯绿色方形，此前添加的展开骨架 UI 几乎看不到，仅在纯绿块之后一闪而过，未能起到遮挡作用。

## 1. 现状与根因分析

经核查 [`LayerControlPanel.vue`](../../../../frontend/src/domains/ol/layer/components/LayerControlPanel.vue)、[`LayerControlPanel.ts`](../../../../frontend/src/domains/ol/layer/components/LayerControlPanel.ts) 与构建产物（`HomeView-*.js` / `HomeView-*.css` / `LocationSearch-*.js`），确认骨架模板与样式均已进入产物，问题根源在于 **状态机退场过早 + 异步子组件未预热 + fallback 骨架与深绿容器失配 + 移动端首帧合成开销**：

| # | 根因 | 具体表现 |
| --- | --- | --- |
| 1 | `togglePanelCollapse()` 用单次 `rAF + setTimeout(0)` 盲定时清掉 `isPanelExpanding` | `rAF` 回调执行于绘制前，紧随其后的 `setTimeout(0)` 在移动端 GPU 忙帧时往往不等骨架帧真正上屏就已把 `isPanelExpanding` 置 `false`，导致骨架 UI 只闪极短一瞬甚至被跳过 |
| 2 | `LocationSearch` 为 `defineResilientAsync` 懒加载且未在展开阶段预取 | 移动端首屏默认折叠，`<template v-else>` 从未挂载，`LocationSearch` 分片（JS + CSS）未发起请求；骨架约 16ms 卸载后才开始拉取分片。其默认 `delayMs: 180` + `variant: 'list'` 导致前 180ms 为空节点、之后渲染 5 行透明无白底的深灰条（压在深绿背景上几乎不可见，且高度膨胀到 ~190px） |
| 3 | `#basemap-select-dropdown` 使用 `v-show` 而非 `v-if` | 切回 `<template v-else>` 时即使下拉关闭也会同步求值 `catalogTree` 并创建全部分类 DOM 与图标，增加移动端首展开主线程开销 |
| 4 | 移动端骨架尺寸与真实令牌不对齐、窄屏行略溢出、`backdrop-filter` 突发重算 | `.sk-ls-row` 固定 35px、`.sk-ls-toolbar` 固定 34px，而移动端真实高度为 `--ls-row-search: 34px` / `--ls-row-basemap: 33px` / `--ls-row-tools: 40px`（底部露出绿带）；320–380px 窄屏 `.sk-ls-row` 的固定宽+百分比宽度略超行宽；`.layer-switcher` 在从胶囊（`999px` / `auto`）突变为方形（`14px` / `125px`）的同帧继续计算 `backdrop-filter: blur(16px)` 与 10 个 `.sk::after` 扫光层，易触发移动端 WebKit/Chromium 首帧绿底先行、子层延迟绘制 |

## 2. 影响模块

- `frontend/src/domains/ol/layer/components/LayerControlPanel.ts`：抽取共享 `loadLocationSearchModule()` 与可取消/去重的 `preloadLocationSearch()`；将 `togglePanelCollapse()` 的展开态改为「至少 2 帧 `rAF` + 等待 `LocationSearch` 预加载完成（带 1200ms 超时兜底）」，并支持 `pointerdown` 预热；`expandSeq` 代次防护避免快速折叠/卸载导致状态错乱或定时器泄漏。
- `frontend/src/domains/ol/layer/components/LayerControlPanel.vue`：
  - 根节点在 `isPanelExpanding` 时附带 `.is-expanding` 类（过渡态临时关闭 `backdrop-filter`，保留同款渐变背景与圆角阴影，避免移动端胶囊→方形首帧模糊重算阻挡白色骨架卡上屏）；
  - 折叠胶囊绑定 `@pointerdown.passive="prefetchLocationSearch"` 提前触发分片下载；
  - `.layer-switcher-skeleton` 加 `position: relative; z-index: var(--z-local-content)`，`.sk-ls-row` 的宽度条改为 `flex: 1 1 auto; max-width` 防窄屏溢出；移动端 media query 对齐 `--ls-row-search` / `--ls-row-basemap` / `--ls-row-tools`；
  - `.switcher-card-stack :deep(.async-skeleton)` 样式收束为单行白底搜索框骨架，作为 `LocationSearch` 超时（>1200ms）后仍未加载完时的兜底，杜绝深绿底透明多行列表；
  - `#basemap-select-dropdown` 改为 `v-if="isSelectDropdownOpen"` 并按状态绑定 `aria-controls`。
- `frontend/tests/ui/layerControlPanelExpandSkeleton.test.ts`（新增）：覆盖移动端默认折叠、单帧 `rAF` 不提前退出骨架、预加载完成+双帧后退出、超慢网络超时兜底、展开中途收起取消旧代次等行为回归。

## 3. 验收标准

1. 移动端首次点击折叠胶囊展开时，骨架屏稳定可见，不再被单帧 `rAF + setTimeout(0)` 过早销毁。
2. `LocationSearch` 分片在 `pointerdown` / 展开瞬间即开始预加载；骨架在分片就绪（且完成双帧绘制）后再切入真实面板，不出现空白搜索区或透明多行深绿占位；即使弱网超时（>1200ms），兜底占位也是与搜索栏等高的白底单行骨架。
3. 移动端骨架与真实面板三段高度（34 / 33 / 40px）严丝合缝，窄屏（320–380px）无行内溢出。
4. 展开中途点击收起或组件卸载时，所有帧回调/定时器正确清理，旧异步完成不污染状态。
5. 未展开的底图目录下拉不再在面板展开瞬间提前构建 DOM。
6. 仓库门禁、前端 `typecheck`、`eslint`、`vitest`、构建全绿；使用浏览器实测移动端视口展开过渡与弱网延迟场景。

## 4. 实测验证结果

### Automated Verified

- `cd frontend && npx vitest run tests/ui/ tests/ol/locationSearchCollapse.test.ts tests/ol/locationSearchPlaceholder.test.ts tests/basemap/basemapPanelBinding.test.ts` → **8 files / 51 tests passed**（含新增 `tests/ui/layerControlPanelExpandSkeleton.test.ts` 4/4）。
- `cd frontend && npm run typecheck` → exit 0。
- `cd frontend && npx eslint src --max-warnings=0` → exit 0。
- `cd frontend && npx vite build --outDir <scratch>/dist` → `✓ built in 9.43s`（核对产物 `HomeView-*.css`：`.layer-switcher.is-expanding`、`.switcher-card-stack .async-skeleton`、`.async-placeholder--failed`、`.sk-ls-card .sk-ls-row:first-child`、`.sk-ls-toolbar`、`.sk-ls-row .sk-w-60/.sk-w-50` 均正确生成）。
- 仓库门禁：
  - `python Scripts/CheckStructureTree.py --quiet` → 文档 918 · 磁盘 918 · 漏登记 0 · 幽灵 0
  - `python Scripts/CheckDocumentation.py --quiet` → 后端结构树 140/140，TODO 索引 46 漏索引 0
  - `python Scripts/CheckConfigRegistry.py -q` → 通过
  - `python Scripts/CheckDomainDeps.py frontend/src` → TOTAL: 0
  - `python Scripts/CheckVueParadigm.py frontend/src` → 88 个组件全部通过
  - `python Scripts/CheckUiConventions.py` → 通过（z-index 魔数 0、原生 `<select>` 0、内联 `<svg>` 12、硬编码十六进制色值 672 ≤ 基线 703）
  - `python Scripts/CheckVersionConsistency.py` → OK `V3.7.43`

### Needs Real-Device / Manual Verification

- 本机 Chrome 未开启远程调试（`DevToolsActivePort` 不存在），浏览器子代理无法连接进行自动化截图检查；已生成复现验证页（`scratch/layer-switcher-verify.html`）供需要时打开。
- 请在 iOS Safari / Android Chrome 真机（冷缓存 + 弱网 3G/4G + 真实底图瓦片绘制负载）确认：
  1. 首次点击折叠胶囊展开时，白色双行骨架卡片立即出现并稳定覆盖整个加载窗，不再先出现 ~1s 纯绿色方形后再闪过骨架。
  2. `LocationSearch` 分片就绪后无缝切换为真实搜索框，且三段高度无跳变。
  3. 弱网超时（>1.2s）后若 `LocationSearch` 仍未就绪，顶部显示白底单行骨架而非透明多行深绿占位。
