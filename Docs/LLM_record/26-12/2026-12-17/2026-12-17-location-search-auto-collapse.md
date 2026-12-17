# 2026-12-17 地名搜索选中结果自动折叠与再聚焦展开

> **版本归并说明（V3.7.40）**：本日志过程编号 V3.7.43 保留作追溯，正式版本号已并入 **V3.7.40**（本批暂存区唯一版本）；归并说明见 [V3.7.40 暂存区审查与版本归并日志](2026-12-17-v3740-staged-review-and-consolidation.md)。

## 日期与时间

2026-12-17 21:45（UTC+8）

## 任务等级

L2 常规（组件交互修复 + 体验优化 + 单测 + 版本号与门禁）

## 问题分析（核心症状 → 根本原因 → 受影响模块）

- **核心症状**：在地图右上角图层控制面板的地名搜索框（`LocationSearch` / `.location-search`）输入关键词检索后，会展开包含配额栏、结果列表（最高 210px）与分页栏的结果区域。用户点击任一结果定位到地图后，结果面板仍保持展开，遮挡下方底图选择器、图层列表及地图视野；若不再需要查看其余结果，必须手动删除搜索框中的全部关键词才能关闭列表，而清理关键字后若想继续点击同一搜索的其他候选结果，又得重新输入并再次消耗搜索额度。
- **根本原因**：
  1. `LocationSearch.ts` 未维护独立的「结果面板展开态」（`resultsExpanded`），模板（`LocationSearch.vue`）仅以 `loading` / `searched` / `items.length` 直接驱动结果列表、配额栏与分页栏渲染，导致只要搜索结果存在就常驻展开。
  2. `handleSelectResult` 仅向上派发 `select-result` 事件，既不折叠结果列表，也不将焦点移出搜索输入框。
  3. 搜索表单（`.search-form`）缺少一键清空关键字按钮，需要清空时只能全选退格；`handleOutsideClick` 也仅处理服务源菜单（`showServiceMenu`），未同步收起结果列表。
- **受影响模块**：
  - `frontend/src/domains/ol/search/components/LocationSearch.ts`（实例状态与交互逻辑）
  - `frontend/src/domains/ol/search/components/LocationSearch.vue`（模板绑定、清空按钮与选中态样式）
  - `frontend/src/domains/ol/layer/components/LayerControlPanel.vue`（宿主搜索条内嵌清空按钮桌面/移动端尺寸适配；复用既有的 `:has(.search-form:not(:last-child))` 卡片合拢规则）
  - `frontend/src/locales/zh-CN/search-shell.ts`、`frontend/src/locales/en-US/search-shell.ts`（补充清空按钮国际化文案 `search.clearKeywords`）
  - 新增前端单元测试 `frontend/tests/ol/locationSearchCollapse.test.ts`

## 修改内容

1. `frontend/src/domains/ol/search/components/LocationSearch.ts`：
   - 新增 `searchInputRef`（输入框 DOM 引用）、`resultsExpanded`（结果面板展开态，默认 `false`）、`selectedResultKey`（上次点选结果标识），以及派生属性 `hasCachedResults`、`showResultsPanel`。
   - `runSearch` 发起非空检索时置 `resultsExpanded = true`；第一页检索重置 `selectedResultKey`；配额不足或关键词清空时收起并重置。
   - `handleSelectResult(item, index = 0)`：派发 `select-result` → 记录 `selectedResultKey` → 折叠 `resultsExpanded = false` → 关闭 `showServiceMenu` → 调用 `blurSearchFocus()` 将焦点移出搜索组件（同时保留 `keywords` 与 `items`/`total`/`page` 缓存）。
   - 新增 `expandCachedResults()` / `handleInputFocus()` / `handleInputClick()`：再次聚焦或点击搜索框时，若有本地缓存结果则直接展开（不重发请求、不重复扣费）并关闭服务源菜单。
   - 新增 `handleCollapseShortcut()`（`Esc` 收起并失焦）与 `clearSearch()`（一键清空并中断在途 `'location-search'` 请求，聚焦输入框）；`handleOutsideClick` 同步支持点击外部收起结果面板。
2. `frontend/src/domains/ol/search/components/LocationSearch.vue`：
   - 输入框绑定 `ref="searchInputRef"`、`:aria-expanded`、`@focus="handleInputFocus"`、`@click="handleInputClick"`、`@keydown.esc="handleCollapseShortcut"`。
   - 输入框非空时渲染一键清空按钮 `.search-clear-btn`（使用 `@lucide/vue` `X` 图标，补齐 `@media (pointer: coarse)` 40×40px 触屏基线）。
   - 结果区域（空态 / 配额栏 / 结果列表 / 分页）外层改为 `<template v-else-if="showResultsPanel">`，不增加包裹节点以保持折叠后 `.search-form` 仍为 `.location-search` 的 `:last-child`；结果项绑定 `:class="{ 'is-selected': isResultSelected(item, index) }"`，在再次展开时清晰标示上次点选条目。
3. `frontend/src/domains/ol/layer/components/LayerControlPanel.vue`：
   - 适配 `.layer-switcher :deep(.search-form .search-clear-btn)` 桌面与触屏紧凑尺寸，保持 35px/34px 搜索条与移动端 125px 鹰眼齐平基线不被破坏；折叠后自动命中既有的 `.search-form:not(:last-child)` 反向规则合拢为一体白卡。
4. `frontend/src/locales/zh-CN/search-shell.ts`、`frontend/src/locales/en-US/search-shell.ts`：
   - 新增 `search.clearKeywords` 中英文案。
5. `frontend/tests/ol/locationSearchCollapse.test.ts`（新增）：
   - 新增 5 项定向回归单测。
6. 版本与文档同步：
   - 并行会话已占用 `V3.7.42`（`2026-12-17-cesium-module-loading-and-player-roam-fix.md`），按规范顺延为 **V3.7.43**；同步更新 `README.md` 三处、`Docs/Guide/CHANGELOG.md`、`Docs/Guide/project-structure.md`、`Docs/Guide/frontend-structure.md`。

## 修改原因

- **交互闭环简化**：用户点击一次结果定位后通常立即观察地图，自动折叠列表并移出焦点可立刻还清视野，且 `LayerControlPanel.vue` 的 `.switcher-card-stack` 会随着 `.search-form` 恢复为 `:last-child` 自动合并回紧凑一体白卡（维持移动端 125px 高度对齐）。
- **零成本二次点选**：保留输入框关键词与本地已缓存的 `items`/`total`/`page` 结果，用户再次点击或聚焦搜索框时直接展开已有结果（不重发网络请求、不重复扣配额），并用 `.is-selected` 标记上次点击的条目，方便连续对比多个结果。
- **辅助体验优化**：补充一键清空按钮 `×`、`Esc` 快捷键收起与点击面板外部自动收起，同时规避“纯悬停展开”导致的误触问题（底图选择器紧贴搜索框正下方，鼠标经过即展开会导致按钮下移错点，且触屏无悬停态）。

## 影响范围

- 前端 OL 图层面板顶部的 `LocationSearch` 搜索控件（不改后端 API、不改 `select-result` 派发载荷、不改配额扣费契约、不影响 Cesium 原生 Geocoder）。

## 解决方案

### 候选方案对比

1. **方案 A（仅点击结果后清空关键词）**：点完即清。缺点：需要对比多个搜索结果时无法保留现场，再次查看会重复输入并二次扣费。
2. **方案 B（悬停 `mouseenter` 自动展开）**：鼠标滑过搜索框即展开结果。缺点：底图选择器紧邻搜索框下方，鼠标移向底图或图层栏时极易误触展开并引起布局跳动；移动端触屏无法触发悬停。
3. **方案 C（选中折叠 + 失焦 + 聚焦/点击无感重展 + 一键清空 + 外部点击/Esc 收起，选定）**：
   - 新增 `resultsExpanded`（结果面板展开态）、`selectedResultKey`（上次点击结果标识）与 `searchInputRef`（输入框引用）。
   - `runSearch` 启动非空检索时置 `resultsExpanded = true`；关键字清空时重置为 `false` 并清理 `selectedResultKey`。
   - `handleSelectResult(item, index)`：派发 `select-result` → 记录 `selectedResultKey` → `resultsExpanded = false` → 关闭 `showServiceMenu` → 调用 `blurSearchFocus()` 将焦点移出搜索区域（`searchInputRef?.blur()` + 若当前 `document.activeElement` 在组件根内则一并 `blur()`）。
   - 输入框 `@focus` / `@click` 触发 `expandCachedResults()`：若当前非加载中、关键词非空且已有缓存结果/空态记录，则置 `resultsExpanded = true`（仅切本地展示态，不发请求）并收起 `showServiceMenu`。
   - 点击组件外部（`handleOutsideClick`）或按 `Esc`（`handleCollapseShortcut`）时同步收起结果面板；新增一键清空按钮 `clearSearch`（中断在途 `'location-search'` 请求、重置输入与缓存结果）。
   - 模板以 `<template v-if="showResultsPanel">` 包裹结果/空态/配额/分页节点（不增加外层包裹 `div`），保证折叠后 `.search-form` 仍是 `.location-search` 的 `:last-child`，使 `LayerControlPanel.vue` 的 `:deep(.search-form:not(:last-child))` 自动把搜索框与底图选择器合回一体化白卡。

```mermaid
stateDiagram-v2
    [*] --> Idle: keywords 为空 / resultsExpanded = false
    Idle --> Loading: 输入防抖 500ms / 切源 / 翻页 → runSearch()
    Loading --> Expanded: 检索完成 (resultsExpanded = true)
    Expanded --> Collapsed: 点击任一结果 → emit select-result + 折叠 + blurSearchFocus()
    Expanded --> Collapsed: 点击组件外部 / 按 Esc
    Collapsed --> Expanded: 点击或聚焦输入框 → expandCachedResults() (零请求重展)
    Expanded --> Idle: 点击清空按钮 × / 清空关键词 → clearSearch()
    Collapsed --> Idle: 点击清空按钮 × / 清空关键词 → clearSearch()
```

## 性能指标

未实测（纯前端本地状态切换，再次展开不发网络请求）。

## 测试方案

### Agent 已执行

- `npx vitest run tests/ol/locationSearchCollapse.test.ts`：**5/5 passed**（覆盖检索展开、选中自动折叠+失焦+保留缓存+选中高亮、聚焦/点击零请求重展、外部点击与 Esc 收起、一键清空及 `.vue` 模板契约）。
- `npm test`（`vitest run` 全量）：**101 files / 772 tests passed**。
- `npm run typecheck`（`vue-tsc --noEmit`）：退出码 0（零报错）。
- `npx eslint src/domains/ol/search/components/LocationSearch.ts src/domains/ol/search/components/LocationSearch.vue src/domains/ol/layer/components/LayerControlPanel.vue src/locales/zh-CN/search-shell.ts src/locales/en-US/search-shell.ts tests/ol/locationSearchCollapse.test.ts`：零输出通过。
- 门禁全量通过：`CheckVersionConsistency.py` ✅（V3.7.43 三处+CHANGELOG 一致）/ `CheckStructureTree.py` ✅（911/911）/ `CheckDocumentation.py` ✅（后端 125/125、TODO 45/45）/ `CheckConfigRegistry.py` ✅ / `CheckDomainDeps.py` ✅（0 越界）/ `CheckVueParadigm.py` ✅（87 组件通过）/ `CheckUiConventions.py` ✅（z-index 0、select 0、svg 12、hex 712 均未增长）。
- 平台红线扫描：改动目录与 `deploy/.env` 均干净（仅既有的 `locales/*/cesium-module-1.ts` 中 `maxRayDistance` 已知误报）。

### 待用户实机验证

1. 打开 2D 地图视图右上角图层面板顶部地名搜索框，输入关键词（如「郑州」）等待结果列表展开。
2. 点击任意一条搜索结果：确认地图立即定位/可视化该结果，同时结果列表、配额栏与分页栏立即折叠，搜索框失去聚焦（无光标闪烁），顶部白卡自动合拢且输入框中仍保留「郑州」。
3. 再次点击搜索输入框：确认原有搜索结果立即展开，之前点击过的结果左侧带高亮标记，且 Network 面板无新的搜索 API 请求。
4. 测试点击搜索框右侧 `×` 清空按钮、按 `Esc` 键以及点击地图空白处收起结果列表，并在手机真机或 F12 触屏模式确认搜索条高度与清空按钮触达体验正常。

## 变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/ol/search/components/LocationSearch.ts` | 新增 `resultsExpanded`、`selectedResultKey`、`searchInputRef`、折叠失焦、聚焦重展、Esc/外部收起与一键清空逻辑 |
| `frontend/src/domains/ol/search/components/LocationSearch.vue` | 绑定输入聚焦/点击/Esc 事件、添加 `×` 清空按钮与 `.is-selected` 高亮态、`v-else-if="showResultsPanel"` 收口 |
| `frontend/src/domains/ol/layer/components/LayerControlPanel.vue` | 适配紧凑搜索条内 `.search-clear-btn` 桌面与移动端尺寸 |
| `frontend/src/locales/zh-CN/search-shell.ts` | 新增 `search.clearKeywords` 中文文案 |
| `frontend/src/locales/en-US/search-shell.ts` | 新增 `search.clearKeywords` 英文文案 |
| `frontend/tests/ol/locationSearchCollapse.test.ts` | 新增 5 项地名搜索自动折叠与再聚焦展开回归单测 |
| `README.md` | 三处版本号升至 `V3.7.43`（版本表保留最新 3 条） |
| `Docs/Guide/CHANGELOG.md` | 顶部新增 `V3.7.43` 条目 |
| `Docs/Guide/project-structure.md` | `2026-12-17/` 新增本日志索引 |
| `Docs/Guide/frontend-structure.md` | 同步 `LocationSearch.ts` 注释与新增单测说明 |
| 本日志 | 完整分析、方案、验证与交接记录 |

## 遗留与风险

- Agent 在 Node/Vitest 环境通过 stub 验证了 `Instance` 逻辑与模板契约，未在真实浏览器/移动端真机点击实测，需用户按「待用户实机验证」四步复验。
- 工作区同时存在并行会话提交的 `V3.7.42`（Cesium 模块进度遮罩与人物漫游修复）未提交改动，本次已自动顺延为 `V3.7.43` 并未改动并行会话的文件。

## 🔁 交接块
- **本次版本**：V3.7.43（2026-12-17）
- **任务等级**：L2
- **一句话结论**：地名搜索 `LocationSearch` 现可在选中结果后自动折叠其余结果并移出焦点、保留关键词与本地缓存，再次点击/聚焦搜索框无感重展并支持一键清空 `×` 与 `Esc`/外部点击收起。
- **改动文件**：`frontend/src/domains/ol/search/components/LocationSearch.ts`、`frontend/src/domains/ol/search/components/LocationSearch.vue`、`frontend/src/domains/ol/layer/components/LayerControlPanel.vue`、`frontend/src/locales/{zh-CN,en-US}/search-shell.ts`、`frontend/tests/ol/locationSearchCollapse.test.ts`、`README.md`、`Docs/Guide/CHANGELOG.md`、`Docs/Guide/project-structure.md`、`Docs/Guide/frontend-structure.md`、本日志。
- **日志路径**：`Docs/LLM_record/26-12/2026-12-17/2026-12-17-location-search-auto-collapse.md`
- **门禁结果**：CheckVersionConsistency ✅ / CheckStructureTree ✅ / CheckDocumentation ✅ / CheckConfigRegistry ✅ / CheckDomainDeps ✅ / CheckVueParadigm ✅ / CheckUiConventions ✅；`vue-tsc` ✅；ESLint ✅；Vitest 101 files / 772 tests ✅。
- **待用户操作**：按上述 4 步在浏览器与触屏模式实机体验地名搜索交互；确认无误后自行暂存并执行 `git commit`。
- **遗留与风险**：真实浏览器 DOM 焦点/移动端虚拟键盘体验待实机验证；工作区含并行会话的 V3.7.42 改动，提交前请核对。
- **下一步建议**：若用户希望在连续多选模式（「有的时候可能会点击好几个」）下按住修饰键不折叠，可在 `handleSelectResult` 对 `event.ctrlKey || event.metaKey` 放行。

**Commit message**：

```text
V3.7.43

summary:
地名搜索选中结果后自动折叠并失焦，再次聚焦搜索框无感重展已有结果

1、- LocationSearch 新增结果面板展开态 resultsExpanded 与点选高亮 selectedResultKey：选中结果后自动折叠列表并将焦点移出搜索框，保留关键词与本地结果缓存
2、- 搜索框支持 @focus/@click 无感重展缓存结果（不重发请求、不二次扣费）、Esc/外部点击收起及 × 一键清空（中止在途请求）
3、- LayerControlPanel 适配紧凑清空按钮桌面/移动端尺寸并沿用 :last-child 合拢白卡规则；补充中英文案与 5 项回归测试
4、- 顺延版本号至 V3.7.43（避让并行会话 V3.7.42），同步 README/CHANGELOG/结构树与日志，前端 772 项测试、typecheck、eslint 与全部门禁通过
```
