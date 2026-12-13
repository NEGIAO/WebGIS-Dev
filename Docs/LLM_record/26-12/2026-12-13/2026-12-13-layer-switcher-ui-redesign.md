# 底图浮层（LayerControlPanel）深色半透玻璃与一体化白卡重构

- **日期与时间**：2026-12-13 11:26
- **任务等级**：L2（常规 · 单组件模板与响应式样式重构 + 图标语义对齐）
- **本次版本**：V3.7.30 → **V3.7.31**
- **版本归并**：按用户指令，本批暂存区（原 V3.7.31–V3.7.33）已统一归并为唯一正式版本 **V3.7.31**；本日志即该版本的底图浮层部分，正式版本号以根 `README.md` 为准

---

## 问题分析

### 核心症状

用户反馈桌面端与移动端底图浮层（`.layer-switcher`）整体观感别扭、精致度不足：

1. **底图选择器被严重挤压**：桌面端 `320px` 宽度内，第 2 行 `.main-row` 同时塞入「底图标签 + 高清渲染 + 底图排序 + 选择器 + 经纬线 + 瓦片网格 + 收起」7 个子项，选择器仅剩约 `80–90px`，扣除内边距、编号与箭头后底图名称可视区不足 `25px`，被截断为 `29 Chi...`。
2. **「夹心式」结构割裂**：「底图」标签与选择器之间被 `HD` 和 `图层排序` 两个图标拆散；白色圆角块悬在深绿行正中，与上方通栏搜索条失去纵横对齐。
3. **材质失真与塑料感**：`.layer-switcher` 背景为纯不透明 `var(--brand-primary-dark)`，导致声明的 `backdrop-filter: blur(12px)` 完全失效；顶部 `inset 0 1px 0 rgba(255,255,255,0.7)` 拉出过强白边；「深绿实色 + 亮白块」反差生硬。
4. **同心圆角不匹配**：外层 `border-radius: 14px`、`padding: 8px`，内部搜索条圆角为 `10px`，未满足 $R_{\text{外}} = R_{\text{内}} + P$，四角斜边发紧。
5. **图标语义与光学重量不统一**：`Grid3x3`（`stroke-width: 2.2`）粗于邻近图标；`Grid3x3`（经纬线）与 `Grid2X2`（瓦片网格）相邻极易混淆；`ImageIcon` 表意像截图/图片而非「高清渲染」；`收起 »` 未与图层工具区隔。
6. **激活态配色冲突与双套排序维护成本**：`.icon-toggle.hd-on/.active` 使用硬编码天蓝 `#38bdf8`，在深绿底上发脏；桌面端依赖 `display: contents` + `order: 1..7` 与触屏端维持两套截然不同的视觉排布。

### 根本原因

早期单行工具条在不断追加按钮（HD、图层排序、经纬线、瓦片网格、收起）后空间耗尽；桌面端强行单行混排导致选择器宽度失守，并与触屏端形成两套布局机制。

### 受影响模块

- `frontend/src/domains/ol/layer/components/LayerControlPanel.vue`（模板结构与 scoped CSS）
- `frontend/src/domains/ol/layer/components/LayerControlPanel.ts`（图标注册：`ImageIcon` / `Grid3x3` → `Globe`）
- `README.md` / `Docs/Guide/CHANGELOG.md` / `Docs/Guide/project-structure.md`

---

## 修改内容

1. **桌面与移动端结构同构（方案 B）**：
   - 取消 `.main-row` / `.mobile-toolbar` / `.controls-row` 嵌套及 `display: contents` + `order: 1..7` 交错排布。
   - 收敛为上下两区：`switcher-card-stack`（`LocationSearch` + `.custom-select-container` 拼接为一体化白卡）+ `switcher-toolbar`（底部半透明独立工具条）。
   - 当 `LocationSearch` 展开搜索结果、骨架屏或空态（`.search-form:not(:last-child)`）时，搜索卡与底图选择器自动拆分为独立圆角白卡并留出间距，避免遮挡或贴边。
2. **深色半透玻璃面板与同心圆角**：
   - `.layer-switcher` 背景改为基于 `--brand-primary-dark-rgb` 与 `--shadow-rgb` 的半透主题渐变 + `backdrop-filter: blur(16px) saturate(150%)`，绿/蓝主题自动联动且移除硬编码十六进制色值。
   - 外框高光收敛为 `rgba(255, 255, 255, 0.22)`，环状描边 `rgba(255, 255, 255, 0.16)`。
   - 严格同心圆角：桌面 `--ls-panel-radius: 16px` = `--ls-card-radius: 9px` + `--ls-pad: 7px`（搜索按钮 `6px` + 内距 `3px` = `9px`）；折叠态 `.layer-switcher.is-collapsed` 圆角 `999px` 与胶囊同心。
3. **底部工具条与图标语义升级**：
   - 高清渲染：`ImageIcon` → `HD` 轮廓徽标（`.hd-badge`）。
   - 经纬线：`Grid3x3` → `@lucide/vue` `Globe`（与 `Grid2X2` 瓦片网格明确区分），统一 `15px`、`stroke-width: 1.85`。
   - 语义分隔：在「高清渲染 / 底图排序」与「经纬线 / 瓦片网格」之间加入 `1px` `.toolbar-divider`；`收起 »` 通过 `margin-left: auto` 靠右独立，悬停提示右对齐防止出屏。
   - 激活态去 `#38bdf8`：改用半透纯白实底胶囊 `rgba(255, 255, 255, 0.94)` + `var(--brand-accent-dark)` 主题深色图标，跨主题协调且对比度充足。
4. **移动端与触屏适配**：
   - `@media (max-width: 768px), (pointer: coarse)` 保持全部控件 ≥40px 触控命中区（`.switcher-toolbar` 高 `42px`，按钮 `40×40px` 内缩 `4px` `background-clip: content-box`、`.search-form` ≥ `44px`、`.custom-select-trigger` ≥ `40px`），隐藏桌面悬停标签。
   - `@media (max-width: 768px), (max-height: 500px) and (pointer: coarse)` 保留鹰眼图避让（`calc(100vw - 152px)`、≤380px `calc(100vw - 144px)`、≤340px `calc(100vw - 140px)`）与 `min-height: 125px` 推导（`34 + 33 + 40 + 6 + 6*2 = 125px`），搜索出结果或展开自定义 URL 时自然向下长高不溢出；工具条 `space-evenly` 均布并隐藏 `.toolbar-divider` 以保极窄屏充裕触控间距。

---

## 修改原因

解决桌面端底图名称被挤压截断、多层面板视觉割裂及材质塑料感问题，并借助同构结构消除桌面/移动端维护两套排布逻辑的复杂度。

---

## 影响范围

- **受影响组件**：仅 OL/Cesium 共用的 `LayerControlPanel` 视图与样式层。
- **未变更契约**：Props / Emits、底图目录数据源、下拉定位（`.custom-select-dropdown` 仍以 `.layer-switcher` 为包含块，`.switcher-card-stack` 不设 `position: relative` 与 `overflow: hidden`）、图层管理器锚点、自定义 URL / OGC 表单、右键菜单均保持既有行为。

---

## 解决方案

```mermaid
flowchart TD
    LS[".layer-switcher (半透主题渐变 + blur 16px)"]
    LS --> CS[".switcher-card-stack (一体化白卡)"]
    LS --> TB[".switcher-toolbar (独立深底弱透明工具条)"]
    CS --> S["LocationSearch (.search-form)"]
    CS --> D["底图选择器 (.custom-select-trigger 全宽展示)"]
    TB --> G1["渲染与排序: HD徽标 + Layers"]
    TB --> SEP["1px 竖向分隔线 (窄屏隐藏)"]
    TB --> G2["辅助网格: Globe + Grid2X2 + 条件重置"]
    TB --> COL["收起面板: ChevronsRight (右对齐)"]
```

- **选型理由**：在保留用户偏好的深绿/深蓝视觉锚点前提下，通过「半透磨砂 + 顶部搜选白卡合并 + 底部弱底工具条分组 + 白色激活态胶囊」一次解决可读性、质感、主题统一性与桌面/触屏双端同构问题。

---

## 性能指标

未实测（纯模板与 CSS 重构，无运行时计算或网络请求路径变更）。

---

## 测试方案

### Agent 已执行

| 项 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `cd frontend && npx vue-tsc --noEmit` | 0 错误（exit 0） |
| 代码规范 | `cd frontend && npx eslint src/domains/ol/layer/components/LayerControlPanel.vue src/domains/ol/layer/components/LayerControlPanel.ts` | 0 错误 0 警告（exit 0） |
| 单元测试 | `cd frontend && npx vitest run` | 20 files / 170 passed（exit 0） |
| Vue 范式门禁 | `python Scripts/CheckVueParadigm.py frontend/src` | 81 个范式化组件全部通过（exit 0） |
| UI 约定门禁 | `python Scripts/CheckUiConventions.py` | 通过（`z-index` 0、`select` 0、`svg` 58、硬编码色值 `839 → 827` ↓，exit 0） |
| 结构树门禁 | `python Scripts/CheckStructureTree.py` | 文档 819 · 磁盘 819 · 漏登记 0 · 幽灵条目 0（exit 0） |
| 文档与索引门禁 | `python Scripts/CheckDocumentation.py` | 后端 118=118 · TODO 顶层方案 37 漏索引 0（exit 0） |
| 配置登记门禁 | `python Scripts/CheckConfigRegistry.py` | B1–B4 / F1–F3 全部通过（172 key，exit 0） |
| 域依赖门禁 | `python Scripts/CheckDomainDeps.py frontend/src` | 0 违规（exit 0） |
| 版本一致性门禁 | `python Scripts/CheckVersionConsistency.py` | OK `V3.7.31`（README 三处 + CHANGELOG 一致，版本表 3 行，exit 0） |

> 未运行浏览器真机与 dev server 实页截图验证（见下方待用户实机验证清单）。

### 待用户实机验证

1. 桌面端默认态（绿主题 / 蓝主题）：确认底图名称（如 `29 China Blender2`）完整显示不截断，搜索框与底图行拼成一体化白卡，半透磨砂背景可隐约透出底层地图。
2. 桌面端工具条交互：点击 `HD` / `经纬线` / `瓦片网格`，确认激活态呈白底深主题色胶囊，图标线宽一致；悬停 `收起面板` 时提示不超出屏幕右缘。
3. 桌面端搜索出结果 & 下拉展开：确认搜索结果列表展开时搜索卡与底图卡自动分离、不压盖；点击底图框展开目录树时下拉仍与面板左右缘对齐，且不被右下角地图控件遮挡。
4. 移动端与真机（390×844 / 360×780 / 320×720 及横屏）：确认面板左缘避让左上角鹰眼图、常规高度齐平鹰眼图；工具条按钮触控区 ≥40px 且均布不溢出；搜索出结果后面板自然长高不出现“透明溢出”；折叠后呈圆角胶囊。

---

## 变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/ol/layer/components/LayerControlPanel.ts` | 图标注册将 `ImageIcon`/`Grid3x3` 替换为 `Globe` |
| `frontend/src/domains/ol/layer/components/LayerControlPanel.vue` | 同构化模板重排（一体化白卡 + 独立底部工具条 + HD徽标/Globe）与桌面/移动端适配样式 |
| `README.md` | 三处版本号更新至 `V3.7.31`，版本演进表保持 3 行 |
| `Docs/Guide/CHANGELOG.md` | 顶部新增 `V3.7.31` 变更条目 |
| `Docs/Guide/project-structure.md` | 登记本维护日志 |
| `Docs/LLM_record/26-12/2026-12-13/2026-12-13-layer-switcher-ui-redesign.md` | 本任务日志 |

---

## 遗留与风险

1. `:has(:deep(...))` 用于搜索出结果时拆开一体化白卡：现代 Chromium / Safari 15.4+ / Firefox 121+ 均原生支持；若极老旧内核不支持 `:has()`，仅表现为搜索结果与底部选择器之间保持微弱直角拼接，不影响功能与可见性。
2. 真机触屏表现与 iOS Safari `backdrop-filter` 渲染需用户实机复验（Agent 本轮未运行真机测试）。
