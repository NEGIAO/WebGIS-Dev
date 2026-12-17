# 2026-12-17 地名搜索默认高德 API 同步、全局失焦收起与 UI 现代化改造

> **版本归并说明（V3.7.40）**：本日志过程编号 V3.7.44 保留作追溯，正式版本号已并入 **V3.7.40**（本批暂存区唯一版本）；归并说明见 [V3.7.40 暂存区审查与版本归并日志](2026-12-17-v3740-staged-review-and-consolidation.md)。

## 日期与时间

2026-12-17 21:50（UTC+8）

## 任务等级

L2 常规（默认检索源对齐 + 捕获阶段失焦收起 + 组件 UI 视觉重构 + 测试 + 版本号与门禁）

## 问题分析（核心症状 → 根本原因 → 受影响模块）

- **核心症状**：
  1. 国内场景下用户实际偏好且预期默认使用高德（Amap）搜索 API，但 `LocationSearch.ts` 的 `defaultService` 默认值与 `LayerControlPanel.ts` 的推荐排序仍把 `tianditu` 放在首位、`amap` 排在最后且未标推荐；搜索框本身也未展示当前激活的服务源。
  2. 点击面板其他按钮（如 `.custom-select-trigger` 底图选择器）或使用 Tab 切换焦点时，结果列表未自动收起。
  3. `.location-search` 结果区仍沿用早期分散白块 + `1px` 灰描边 + 等宽 `Courier New` 整行 ID + 原生灰边分页按钮，与 V3.7.16 重构后的半透明玻璃图层面板视觉割裂。
- **根本原因**：
  1. `LocationSearch.ts` 默认 `defaultService = 'tianditu'`，`LayerControlPanel.vue` 未向 `<LocationSearch>` 透传基于 `isDomestic` 派生的 `:default-service`，且 `serviceOptions` 顺序未同步；`.search-btn` 既充当提交图标又负责开关服务菜单，缺少明确的服务源胶囊。
  2. `handleOutsideClick` 仅在冒泡阶段监听 `document` 的 `click`，而 `LayerControlPanel.vue` 中底图触发器（`@click.stop="toggleSelectDropdown"`）等控件阻止了事件冒泡，导致点击这些控件时外部收起失效，同时缺少 `focusin` 监听。
  3. `LocationSearch.vue` 的结果区未收口为统一浮层卡片，硬编码 hex 色值与 `1px` 边框偏多，未接入 `theme.css` / `dev-conventions.md` 的分层投影与去描边令牌。
- **受影响模块**：
  - `frontend/src/domains/ol/search/components/LocationSearch.ts`
  - `frontend/src/domains/ol/search/components/LocationSearch.vue`
  - `frontend/src/domains/ol/layer/components/LayerControlPanel.ts`
  - `frontend/src/domains/ol/layer/components/LayerControlPanel.vue`
  - `frontend/src/locales/zh-CN/search-shell.ts`、`frontend/src/locales/en-US/search-shell.ts`
  - `frontend/tests/ol/locationSearchCollapse.test.ts`

## 修改内容

1. **默认高德 API 与服务源同步**：
   - [LocationSearch.ts](../../../../frontend/src/domains/ol/search/components/LocationSearch.ts)：`defaultService` 默认值由 `'tianditu'` 改为 `'amap'`；默认 `services` 将高德（`amap`）置首并补充 `shortLabel` / `desc`；当用户未在 `localStorage` 固化偏好时，通过 `watch(() => props.defaultService)` 与宿主默认源自动联动；新增 `currentServiceOption`、`currentServiceShortLabel`、`toggleServiceMenu`、`formatDistance`、`copiedPoiId`；`handleSubmit` 改为立即执行搜索，`handleServicePick` 持久化并仅在有词时重查（同时移除此前与 `watch(this.service)` 重复的双重检索）。
   - [LayerControlPanel.ts](../../../../frontend/src/domains/ol/layer/components/LayerControlPanel.ts) / [LayerControlPanel.vue](../../../../frontend/src/domains/ol/layer/components/LayerControlPanel.vue)：新增 `defaultSearchService`（国内 `'amap'` / 海外 `'nominatim'`）并经 `:default-service="defaultSearchService"` 透传给 `<LocationSearch>`；国内 `serviceOptions` 顺序调整为 `高德（推荐）→ 天地图 → 国际（Nominatim）`。
2. **捕获阶段全局失焦与外部点击收起**：
   - [LocationSearch.ts](../../../../frontend/src/domains/ol/search/components/LocationSearch.ts)：改用捕获阶段 `document.addEventListener('pointerdown', handleOutsidePointerDown, true)` 与 `document.addEventListener('focusin', handleOutsideFocusIn, true)` 统一调用 `dismissTransientPanels`，即使底图选择器（`@click.stop`）等控件拦截冒泡或用户按 Tab 移走焦点，也能立即隐藏结果浮层与服务源菜单；新增 `collapseResultsPanel` 手动收起按钮动作。
3. **搜索 UI 现代化重构**：
   - [LocationSearch.vue](../../../../frontend/src/domains/ol/search/components/LocationSearch.vue)：搜索条拆分为输入 + 清空 `×` + 服务源胶囊（`高德 ▾`，下拉菜单展示服务源简介与当前 `Check` 勾选）+ 搜索执行钮 `🔍`；骨架、空态（`MapPinOff`）、摘要头部（服务源徽标 + 条数 + 配额 + 收起 `ChevronUp`）、结果列表（左 `MapPin`/选中 `Check` 图标、距离胶囊、紧凑 `.poi-id-chip` 与复制反馈钮）和底部无边框分页（`ChevronLeft`/`ChevronRight`）统一收口入单张去描边分层投影白卡 `.search-results-card`；消除 9 处硬编码 hex 色值，更新 `Scripts/ui-conventions-baseline.json` 基线 `712 → 703`。
   - [LayerControlPanel.vue](../../../../frontend/src/domains/ol/layer/components/LayerControlPanel.vue)：适配紧凑搜索条内的 `.service-pill-btn` 与 `.search-clear-btn` 桌面/触屏尺寸，并将 `.page-text` 由白色改回 `var(--text-secondary)` 以匹配白卡底色。
4. **国际化与回归测试**：
   - [zh-CN/search-shell.ts](../../../../frontend/src/locales/zh-CN/search-shell.ts) 与 [en-US/search-shell.ts](../../../../frontend/src/locales/en-US/search-shell.ts) 补充 `providerMenuTitle` / `switchProvider` / `collapseResults` / `emptyHint` / `resultCount` / `copyIdShort`。
   - [locationSearchCollapse.test.ts](../../../../frontend/tests/ol/locationSearchCollapse.test.ts) 扩充至 7 项测试（高德默认源与距离格式化、选中折叠失焦、聚焦无感重展、捕获阶段 `pointerdown`/`focusin` 与折叠按钮/Esc 收起、提交与切源行为、一键清空、组件与面板契约）。
5. **版本与文档同步**：
   - 版本升至 **V3.7.44**，同步更新 `README.md` 三处、`Docs/Guide/CHANGELOG.md`、`Docs/Guide/project-structure.md`、`Docs/Guide/frontend-structure.md`。

## 修改原因

- **默认服务源与 UI 一致性**：国内默认对齐高德（`amap`），海外自动回落国际（`nominatim`），并在搜索条内直接显示当前激活服务胶囊（如 `高德 ▾`）与菜单勾选态，消除「不知道当前用哪个源、点放大镜却弹出菜单」的割裂感。
- **全局焦点转移即收起**：通过捕获阶段（`capture: true`）`pointerdown` 与 `focusin` 监听组件外部点击/焦点迁移，解决 `@click.stop` 控件拦截冒泡导致搜索浮层不收起的问题。
- **视觉现代化**：遵循 `dev-conventions.md`「视觉层次规范」（去 `1px` 灰边框、使用 `--shadow-rgb` 环状阴影与分层投影、复用主题变量、禁用 `transition: all`），将骨架/空态/结果汇总+配额栏/列表/分页整合为一张现代浮层白卡（`.search-results-card`）。

## 影响范围

- OL 图层控制面板顶部的 `LocationSearch` 搜索栏、服务源选择与结果展示卡片；不涉及后端接口与坐标转换逻辑。

## 解决方案

1. **默认 API 同步**：
   - `LocationSearch.ts`：`defaultService` 默认改为 `'amap'`；默认 `services` 数组将 `amap` 置首并补充 `shortLabel` / `desc`；当本地无 `localStorage` 用户覆盖时随 `props.defaultService` 动态同步。
   - `LayerControlPanel.ts` / `.vue`：新增 `defaultSearchService`（国内 `'amap'`、海外 `'nominatim'`）透传给 `<LocationSearch :default-service="defaultSearchService" />`，`serviceOptions` 国内顺序调整为 `高德（推荐）→ 天地图 → 国际（Nominatim）`。
2. **捕获阶段外部点击与焦点转移收起**：
   - 在 `document` 注册 `pointerdown`（`capture: true`）与 `focusin`（`capture: true`）监听：事件目标不在 `rootRef` 内时，统一关闭 `showServiceMenu` 与非加载态下的 `resultsExpanded`。
3. **搜索栏与结果卡片 UI 重构**：
   - 搜索条右侧拆分为「清空 `×`」+「服务源胶囊 `高德 ▾`（切源下拉含激活勾选与简介）」+「搜索执行钮 `🔍`（立即触发检索，空词时聚焦输入框）」。
   - 结果区统一包裹于单张 `.search-results-card`（环状微边 + 双层投影）：顶部 `.results-header` 集成结果计数、配额状态与折叠按钮（`ChevronUp`）；中间 `.result-list` 采用左侧定位图标（`MapPin` / 选中态 `Check`）、两行信息排版、紧凑 POI ID 胶囊与复制图标按钮；底部 `.results-footer` 集成无边框分页器；空态采用居中 `MapPinOff` 提示卡片。
   - 保持 `.search-form` 与 `.search-results-card` 为 `.location-search` 直接兄弟节点，使折叠态自动还原为 `LayerControlPanel` 顶部一体化白卡，并修正 `.layer-switcher :deep(.page-text)` 为深色字体（因分页已移入白卡底部）。

```mermaid
flowchart TD
    A[LayerControlPanel isDomestic] -->|国内 amap / 海外 nominatim| B[LocationSearch defaultService]
    B --> C[搜索条: 输入 + × + 服务源胶囊 + 搜索钮]
    C -->|输入防抖/提交/切源| D[runSearch → .search-results-card]
    D -->|点击任一结果| E[emit select-result + 折叠 + blurSearchFocus]
    D -->|点击外部 pointerdown 捕获 / Tab focusin / Esc / 折叠钮| F[收起结果浮层与服务源菜单]
    F -->|再次聚焦/点击输入框| D
```

## 性能指标

未实测（纯前端交互与样式改造）。

## 测试方案

### Agent 已执行

- `npx vitest run tests/ol/locationSearchCollapse.test.ts`：**7/7 passed**。
- `npm test`（`vitest run` 全量）：**101 files / 774 tests passed**。
- `npm run typecheck`（`vue-tsc --noEmit`）：退出码 0（零报错）。
- `npx eslint` 检查本次涉及的 7 个前后端/测试文件：零输出通过。
- `python Scripts/CheckUiConventions.py --update`：硬编码 hex 由 `712` 收紧至 `703`（其余指标 `z-index=0` / `select=0` / `svg=12` 不变）。

### 待用户实机验证

1. 打开 2D 地图视图右上角图层面板，确认默认搜索源胶囊显示为 `高德 ▾`，展开菜单默认勾选「高德（推荐）」。
2. 搜索地名后检查新 `.search-results-card` 浮层卡片（头部汇总/配额/收起按钮、列表项定位图标/距离/ID 胶囊/复制按钮、底部分页与空态）视觉与主题联动（绿/蓝主题）。
3. 展开结果后依次点击底图选择器（含 `@click.stop`）、图层列表、地图空白区或按 `Tab` 切走焦点，确认结果浮层立即隐藏不遮挡视图；再点回搜索框确认本地缓存结果立即展开。

## 变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/ol/search/components/LocationSearch.ts` | 默认高德源、捕获阶段 `pointerdown`/`focusin` 失焦收起、服务源胶囊状态与距离格式化 |
| `frontend/src/domains/ol/search/components/LocationSearch.vue` | 统一 `.search-results-card` 浮层卡片、服务源胶囊与勾选菜单、去描边分层投影与主题令牌 |
| `frontend/src/domains/ol/layer/components/LayerControlPanel.ts` | 国内默认 `amap` 推荐序与 `defaultSearchService` 派生 |
| `frontend/src/domains/ol/layer/components/LayerControlPanel.vue` | 透传 `:default-service`、紧凑服务源胶囊样式与白卡分页字色适配 |
| `frontend/src/locales/zh-CN/search-shell.ts` | 补充服务源切换、收起与结果计数中文文案 |
| `frontend/src/locales/en-US/search-shell.ts` | 补充服务源切换、收起与结果计数英文文案 |
| `frontend/tests/ol/locationSearchCollapse.test.ts` | 扩充至 7 项回归断言 |
| `Scripts/ui-conventions-baseline.json` | `hardcoded_hex` 基线收紧：`712 → 703` |
| `README.md` | 三处版本号升至 `V3.7.44`（版本表保留最新 3 条） |
| `Docs/Guide/CHANGELOG.md` | 顶部新增 `V3.7.44` 条目 |
| `Docs/Guide/project-structure.md` | `2026-12-17/` 新增本日志索引 |
| `Docs/Guide/frontend-structure.md` | 更新 `LocationSearch.ts` 注释与测试说明 |
| 本日志 | 完整分析、方案、验证与交接记录 |

## 遗留与风险

- Agent 侧仅完成 Node/Vitest、类型检查、ESLint 与仓库门禁校验，未在浏览器实机观察视觉效果与触屏端排版，需用户按「待用户实机验证」3 步复验。
- 工作区同时存在并行会话的 `V3.7.42` 改动未提交，提交前请核对。

## 🔁 交接块
- **本次版本**：V3.7.44（2026-12-17）
- **任务等级**：L2
- **一句话结论**：地名搜索默认服务源同步为高德（国内推荐）、捕获阶段全局点击/焦点迁移即收起，并完成 `.location-search` 统一浮层卡片现代化 UI 重构（消除 9 处硬编码色值）。
- **改动文件**：`LocationSearch.{ts,vue}`、`LayerControlPanel.{ts,vue}`、`locales/{zh-CN,en-US}/search-shell.ts`、`locationSearchCollapse.test.ts`、`Scripts/ui-conventions-baseline.json`、`README.md`、`Docs/Guide/{CHANGELOG,project-structure,frontend-structure}.md`、本日志。
- **日志路径**：`Docs/LLM_record/26-12/2026-12-17/2026-12-17-location-search-amap-default-and-ui-redesign.md`
- **门禁结果**：CheckVersionConsistency ✅ / CheckStructureTree ✅ / CheckDocumentation ✅ / CheckConfigRegistry ✅ / CheckDomainDeps ✅ / CheckVueParadigm ✅ / CheckUiConventions ✅（hex 712→703）；`vue-tsc` ✅；ESLint ✅；Vitest 101 files / 774 tests ✅。
- **待用户操作**：在浏览器/移动端确认高德默认源、新结果浮层卡片视觉与跨控件点击自动收起体验；确认后自行暂存并 `git commit`。
- **遗留与风险**：真实浏览器视觉/滚动条与触屏端实机待验收。
- **下一步建议**：如后续希望把高德搜索结果的行政区划/分类标签（`type`/`adname`）也展示进 `.result-meta`，可在 `api/locationSearch.ts` 的 `mapAmapPoiItems` 透传字段后直接复用 `.poi-id-chip` 同款胶囊样式。

**Commit message**：

```text
V3.7.44

summary:
地名搜索默认高德 API 同步、捕获阶段全局失焦收起与搜索浮层 UI 现代化改造

1、- LocationSearch 与 LayerControlPanel 同步国内默认高德（amap）搜索源并在搜索条内嵌服务源胶囊与勾选菜单
2、- 改用捕获阶段 pointerdown/focusin 监听外部点击与焦点迁移，解决 @click.stop 控件不触发搜索浮层收起问题
3、- 将搜索结果区重构为统一去描边分层投影白卡 .search-results-card，消除 9 处硬编码色值（712→703）
4、- 升级 V3.7.44 并同步文档与回归测试，前端 774 项测试、typecheck、eslint 与全套门禁通过
```
