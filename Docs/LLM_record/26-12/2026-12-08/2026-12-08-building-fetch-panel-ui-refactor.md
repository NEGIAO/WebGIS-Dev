# 建筑白模抓取面板 UI 重构：四分区表面 + 分段 / 芯片控件

> **版本归并说明**：本日志所属改动与同批其余迭代（内部号 V3.7.24–V3.7.31 共 8 个）一并归并为唯一版本 **V3.7.24**，详见 [CHANGELOG](../../../Guide/CHANGELOG.md)。日志内容按当时实施过程记录，不回溯改写；文中出现的 V3.7.25–V3.7.31 均为归并前的内部迭代号。

- **日期与时间**：2026-12-08 17:11
- **任务等级**：L2
- **版本**：V3.7.31

> **版本号说明**：本次取 **V3.7.31**。上一轮（风水罗盘面板）取 V3.7.29；并行会话已落地 V3.7.30（天气取点链路 429 防护），README 三处与 CHANGELOG 顶部均已占用。按 `Force_command.md` §5「撞车顺延」，本次顺延到 V3.7.31。

---

## 一、问题分析

### 1.1 核心症状

用户诉求原文：**「建筑抓取的面板也优化一下」**（延续 V3.7.25 天气看板 / V3.7.27 路线规划 / V3.7.29 罗盘的同一类诉求）。

读代码并用离线预览复现后，把「组织和视觉」落到具体位置：

| # | 位置 | 现状 | 后果 |
|---|---|---|---|
| 1 | 整体结构 | 头栏之下一个 `.panel-card`（白底 + 1px 品牌描边）里平铺 14 个块：源 tab → 源说明 → 凭证 → 范围标题 → 2×2 经纬度 → 级别下拉 → 天地图图层多选（虚线框）→ 框选器 → 估算 → 抓取按钮 → 进度 → 错误 → 结果 → 合规块 → 免责声明 | 无分组、无层级；「从哪抓 / 抓哪里 / 抓什么 / 抓取与结果」四类语义混在一张卡里 |
| 2 | 合规块位置 | 4 条规则 + 勾选框放在**抓取按钮与结果之后** | 合规是抓取的前置条件，却排在动作之后；用户点「开始抓取」被拦时提示「请先勾选合规声明」，需要回扫整张卡 |
| 3 | 级别选择 | 原生 `<select>`（腾讯 z16–18 / 天地图 z15–18，高德固定 z14 文本） | 3–4 个选项要先点开才看得到；`CheckUiConventions` 原生 select 棘轮 |
| 4 | 天地图图层多选 | 虚线描边容器 + 2 列 checkbox 列表（20 层）＋「全选」checkbox | 又一套容器语言；20 行 checkbox 列表占满一屏，勾选态只靠小方框 |
| 5 | 腾讯凭证字段 | 腾讯当前无需凭证，仍渲染输入框（label「腾讯凭证（当前无需）」） | 假字段：填了也不生效，但格式不符会被 `CREDENTIAL_PATTERN` 拦下并中止抓取 |
| 6 | 配色 | 高德 tab active 硬编码 `#f0fdf4` / `#15803d`；对话框遮罩 `rgba(15, 23, 42, 0.46)`、`var(--toc-bg-dialog, #ffffff)` / `var(--toc-shadow-dialog, …)` 回退 | 换肤（blue 档）不跟随；`CheckUiConventions` 硬编码十六进制棘轮 |
| 7 | 框选子组件 | 共享 `ExtentPicker` 自带 1px 描边按钮 + 硬编码蓝 / 红 / 绿（`#a0b8c8` / `#fdf5f5` / `#e74c3c` 等） | 与面板的「去描边 + 令牌化」语言不一致 |
| 8 | 自适应 | 无容器查询；`.panel-grid` 的 `1fr 1fr` 列默认 `min-width: auto`，270px 档经纬度输入框**溢出面板右缘** | 侧栏拖到 20% 时右侧两列被裁切 |
| 9 | 滚动 | 面板根不是滚动容器（宿主 `.toolbox-content` 滚动），无 `overscroll-behavior` / `scrollbar-gutter` | 与罗盘 / 路线规划 / 天气看板三个面板的滚动行为不一致；滚动条出现时内容宽度跳变 |

### 1.2 根本原因

**结构性而非色值性**（与 V3.7.25 / V3.7.27 / V3.7.29 同一类）：

1. 层次靠常驻描边 + 单一白卡建立，没有按任务语义分区。
2. 前置条件（合规）、动作（抓取）、反馈（进度 / 错误 / 结果）被平铺成一条长列表，顺序与任务流相反。
3. 强调色按控件各自定义（高德 tab 的绿色、框选器的蓝 / 红），没有回到共享令牌。
4. 布局没有以「侧栏宽度由 `sidePanelRatio` 决定、可拖拽 20%–70%」为前提。

### 1.3 受影响模块

- `domains/common/data-import/components/BuildingFetchPanel.vue`（模板 + 样式）
- `domains/common/data-import/components/BuildingFetchPanel.ts`（实例层图标注册）
- `locales/zh-CN/search-shell.ts`、`locales/en-US/search-shell.ts`（`shell.buildings.*` 文案）
- `Scripts/ui-conventions-baseline.json`（棘轮基线收紧）

**不涉及**：三个抓取 composable（`useTencentBuildingFetch` / `useAmapBuildingFetch` / `useTdtBuildingFetch`）、`parsers/tdtVectorLayers.ts`、合规确认逻辑（sessionStorage key、弹窗 Promise）、`emit('upload-data')` 契约、宿主 `SidePanel.vue`；共享组件 `ExtentPicker.vue` / `CesiumExtentPicker.vue` **本轮未改**（空间分析、底图下载也在用）。

### 1.4 候选方案对比

| 方案 | 说明 | 评价 |
|---|---|---|
| A. 只调色值 / 圆角 / 间距 | 保留全部 DOM 结构 | ❌ 不解决「14 块平铺无分组」与合规块错位 |
| B. 按控件类型分组（输入一组、按钮一组、状态一组） | 机械分组 | ❌ 仍无任务语义，源 / 范围 / 图层仍混在一起 |
| **C. 按任务流分四区 + 共享表面原语 + 分段 / 芯片控件 + 容器查询 + 令牌化** | 数据源 / 范围 / 矢量图层 / 抓取与结果四块 `.panel-surface`；级别改分段、图层改芯片；合规块前移到抓取按钮上方 | ✅ **选定**。与前三轮同一套手法，抓取链路与契约零改动 |
| D. 直接改共享 `ExtentPicker.vue` 的样式 | 让子组件全局令牌化 | ❌ 会连带改掉空间分析与底图下载两个面板的观感，超出本轮范围；改为在建筑抓取面板内用 `:deep()` 局部对齐 |

---

## 二、修改内容

### 2.1 协同关系

```mermaid
flowchart TD
    A[BuildingFetchPanel.vue<br/>模板 + 样式重排] --> S1[① 数据源<br/>三源分段 + 源说明 + 临时凭证]
    A --> S2[② 范围<br/>地图框选 + 2×2 经纬度 + 级别分段]
    A --> S3[③ 矢量图层（仅天地图）<br/>全选开关 + 20 层芯片]
    A --> S4[④ 抓取与结果<br/>合规前置 → 估算 → 动作 → 进度 / 错误 / 结果]
    B[BuildingFetchPanel.ts<br/>图标注册 Map as MapIcon / Layers / CircleCheck] --> S1
    B --> S3
    C[locales zh-CN / en-US search-shell.ts<br/>sectionSource / sectionFetch / vectorLayersCount] --> A
    D[Scripts/ui-conventions-baseline.json<br/>select 25→24 · hex 1049→1046] -.门禁.-> A
    E[ExtentPicker.vue<br/>共享组件 · 本轮未改] -.面板内 :deep 覆盖.-> S2
```

### 2.2 主面板（`BuildingFetchPanel.vue`）

**信息架构**（自上而下，按任务流）：

1. 头栏：沿用共享 `.panel-header-bar`，未改。
2. **① 数据源**：三源分段（腾讯 / 高德 / 天地图，图标 `Building2` / `Map` / `Layers`）→ 源说明 `.panel-desc` → 临时凭证（腾讯不再渲染该字段）。
3. **② 范围**：地图框选器（`ExtentPicker` / `CesiumExtentPicker`）→ 2×2 经纬度 → 级别分段（高德为固定 z14 说明胶囊）。
4. **③ 矢量图层**（仅天地图）：标题右侧「已选 N / 20」计数胶囊 → 全选开关行 → 20 层芯片栅格 → 空选提示。
5. **④ 抓取与结果**：合规块（勾选 + 4 条规则）→ 估算 → 抓取 / 取消按钮 → 进度条 → 错误条 → 结果块（结果文案 + 分层明细 + 下载）。
6. 底部：免责声明 `.panel-note`（扁平，不进表面）。

**层次手法**：

- `.panel-card` 外壳 → 4 个共享 `.panel-surface`（去描边 + `--shadow-float` + 16px 圆角），小节标题用 `.panel-surface-title` + 6px 品牌圆点。
- 面板底色改为自上而下极淡品牌晕染（`rgba(var(--brand-primary-rgb), 0.07)` → `0.025`）叠 `var(--bg-primary)`。
- `.txb-layers` 虚线容器、`.txb-compliance` 描边容器两套私有容器语言全部删除；合规块改弱底（`rgba(var(--shadow-rgb), 0.04)`），结果块改品牌淡底（`rgba(var(--brand-primary-rgb), 0.06)`）。
- 框选子组件在面板内用 `:deep()` 对齐（品牌淡底 / 中性 / 危险三色、30px 高、去描边、令牌化提示色），共享组件本身不动。

**控件改造**：

- 级别原生 `<select>` → 共享 `.panel-tabs` 分段（`role="group"` + `aria-pressed`），高德保留固定 z14 文本胶囊。
- 源 tab 的 `role="tablist"`（缺 `role="tab"` / `aria-selected`）改为 `role="group"` + `aria-pressed` 的分段语义；高德 tab 的硬编码绿色删除，三源统一共享 active 样式，靠图标区分。
- 图层 20 项 checkbox 列表 → 芯片栅格（`repeat(auto-fill, minmax(160px, 1fr))`）：层码徽标 + 中文名，勾选框保留在 DOM（label 激活 + 键盘可达）仅视觉隐藏，选中态由芯片底色 + 渐变层码徽标表达；`title` 给出「层码 · 名称｜字段说明」。
- 「全选 / 全不选」checkbox → 开关行（36×20 开关 + 计数胶囊）。
- 进度文本右侧补百分比；抓取 / 取消按钮整行等宽（≥36px）。
- 分层明细 `ul` 改双列「层名 … 要素数」栅格（计数右对齐、`tabular-nums`）。

**自适应 / 触屏 / 动效**：

- 面板根 `height: 100%` + `overflow: auto` + `overscroll-behavior: contain` + `scrollbar-gutter: stable`（与罗盘 / 路线规划一致）；`container-type: inline-size` + `container-name: building-panel`。
- `@container building-panel (max-width: 280px)`：数据源分段隐藏图标，三等分不折行。
- `.bf-surface > * { min-width: 0 }` + `.bf-bbox-grid .panel-field { min-width: 0 }` + 输入框 `width: 100%`：修掉 270px 档 2×2 经纬度栅格溢出面板的既有缺陷。
- `@media (pointer: coarse)`：分段 / 芯片 / 开关行 / 框选按钮命中区 ≥40px，抓取按钮 ≥44px。
- `prefers-reduced-motion: reduce` 关闭过渡与框选提示闪烁动画。

### 2.3 实例层（`BuildingFetchPanel.ts`）

- 图标注册：新增 `CircleCheck`、`Layers`、`Map as MapIcon`；移除不再使用的 `MapPin`。
- 抓取 / 校验 / 合规 / 入库逻辑零改动。

### 2.4 文案（`locales/zh-CN/search-shell.ts`、`locales/en-US/search-shell.ts`）

- 新增 `sectionSource`（数据源 / Data source）、`sectionFetch`（抓取与结果 / Fetch & result）、`vectorLayersCount`（已选 {count} / {total}），中英同步。
- 删除失去引用的 `sourceCredential`、`sourceCredentialTencentPlaceholder`（腾讯凭证字段不再渲染）。

### 2.5 门禁基线（`Scripts/ui-conventions-baseline.json`）

- 原生 `<select>` 25 → 24，硬编码十六进制 1049 → 1046（`#f0fdf4` / `#15803d` / 对话框 `#ffffff` 回退）。

---

## 三、修改原因

用户明确要求优化建筑抓取面板的「UI 组织和视觉」，且前三轮（天气看板 / 路线规划 / 罗盘）的同一套手法（共享表面 + 窄侧栏优先 + 容器查询 + 令牌化）已获认可；本次沿用，避免同一侧栏里出现两套面板语言。

## 四、影响范围

仅建筑抓取侧栏面板的模板 / 样式 / 图标注册与两语言文案；不改三个抓取 composable、图层字典、合规确认逻辑、`upload-data` / `close` 契约与宿主 `SidePanel`。共享组件 `ExtentPicker` / `CesiumExtentPicker` 零改动。

## 五、性能指标

未实测。芯片 / 开关 / 分段均为纯 CSS，未引入图片资源、未新增网络请求。

## 六、测试方案

### Agent 已执行

- `vue-tsc --noEmit`：全量 0 报错。
- `eslint`（本轮 4 个文件）：0 problem。
- `python Scripts/CheckVueParadigm.py`：75 个组件全部通过。
- `python Scripts/CheckStructureTree.py`：文档 791 · 磁盘 791 · 漏登记 0 · 幽灵 0。
- `python Scripts/CheckConfigRegistry.py`：全部通过。
- `python Scripts/CheckUiConventions.py`：原生 `<select>` 25 → 24、硬编码十六进制 1049 → 1046（基线已同步收紧）；`z-index` 90 = 90、内联 `<svg>` 70 = 70；结论通过。
- 离线预览：抽取真实 `<template>` + `<style scoped>` + 真实 `theme.css` / `toc-theme.css` / `tool-panel-theme.css` + 真实 `@lucide/vue` 图标 + 真实 `ExtentPicker` 模板，用 Vue SSR 渲染 7 个状态（腾讯空表单 / 高德可抓取 / 天地图图层多选 / 抓取中 / 抓取完成 / 报错 / 合规对话框），无头 Chrome 在 270 / 430 / 580 / 900 四档宽度截图核验；改造前后 430px 并排对比。270px 档发现并修复经纬度栅格溢出。
- 平台红线自查：本轮 8 个文件零命中。

### 待用户实机验证

1. 打开侧栏「建筑白模抓取」：确认四分区（数据源 / 范围 / 矢量图层 / 抓取与结果）顺序与改造前抓取流程一致；腾讯源不再显示凭证输入框。
2. 切到天地图：图层区为「计数胶囊 + 全选开关 + 20 层芯片」，勾选 / 全选 / 全不选行为与改造前一致（可清空到 0 层，此时抓取按钮禁用并出现红色提示）。
3. 级别分段（腾讯 z16–18 / 天地图 z15–18）切换后估算文案随之变化；高德显示「z14（固定…）」。
4. 未勾选合规声明直接点「开始抓取」：仍提示「请先勾选合规声明后再开始抓取」；首次抓取弹出合规确认对话框（遮罩 / 卡片 / 按钮样式）。
5. 抓取中：按钮变「取消」、进度条 + 百分比、源 tab 与级别分段禁用；完成后结果块显示分层明细（计数右对齐）与「下载 GeoJSON」。
6. 侧栏拖到 20%（≈288px）与 70%：经纬度两列不溢出；数据源分段在窄档隐藏图标；面板内滚动无嵌套滚动条；键盘 Tab 走一遍芯片 / 开关 / 分段均有可见焦点环。

## 七、变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/common/data-import/components/BuildingFetchPanel.vue` | 模板重排为四个表面分区 + 样式重写（令牌化 / 容器查询 / 触屏档 / 动效降级 / 窄栏栅格收窄） |
| `frontend/src/domains/common/data-import/components/BuildingFetchPanel.ts` | 图标注册调整（`Map as MapIcon` / `Layers` / `CircleCheck`，移除 `MapPin`） |
| `frontend/src/locales/zh-CN/search-shell.ts` | 新增 `sectionSource` / `sectionFetch` / `vectorLayersCount`，删除 2 个失效凭证键 |
| `frontend/src/locales/en-US/search-shell.ts` | 同上，英文同步 |
| `Scripts/ui-conventions-baseline.json` | `select` 25 → 24、`hardcoded_hex` 1049 → 1046 |
| `README.md` | 三处版本号 → V3.7.31 |
| `Docs/Guide/CHANGELOG.md` | 顶部追加 V3.7.31 条目 |

## 八、遗留与风险

- **滚动容器变更**：面板根改为 `height: 100%` + `overflow: auto`（宿主 `.toolbox-content` 不再滚动）。若实机发现嵌套滚动条或滚动异常，需回退为「宿主滚动 + 面板 `min-height: 100%`」。
- **腾讯凭证入口移除**：`credentials.tencent` 草稿仍保留在实例层，只是不再有输入框；若后续腾讯开放凭证需恢复字段与 `sourceCredential` / `sourceCredentialTencentPlaceholder` 两个键。
- **共享框选组件未令牌化**：`ExtentPicker.vue` / `CesiumExtentPicker.vue` 仍带硬编码色值与 1px 描边，本轮只在建筑抓取面板内 `:deep()` 覆盖；空间分析 / 底图下载两个面板的观感未动。统一令牌化需单独立项。
- 路线规划轮失去引用的 6 个 i18n 键仍未删；README「版本演进」表仍跳过 V3.7.25 / V3.7.26。
