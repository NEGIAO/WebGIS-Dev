# 骨架屏（Skeleton Screen）体系化落地 —— 面板 / 列表 / 表格的加载态改造

- **日期与时间**：2026-12-08 14:35
- **任务等级**：L2（常规：新增文件 + 跨 10 个组件的加载态改造）
- **版本**：V3.7.25（承接暂存区 V3.7.24 GeoJSON 导出任务顺延）

> **版本归并说明**：本日志所属改动与同批其余迭代（内部号 V3.7.24–V3.7.31 共 8 个）一并归并为唯一版本 **V3.7.24**，详见 [CHANGELOG](../../../Guide/CHANGELOG.md)。日志内容按当时实施过程记录，不回溯改写；文中出现的 V3.7.25–V3.7.31 均为归并前的内部迭代号。

---

## 一、问题分析

### 1.1 核心症状

当前项目里「等待数据」的表现形式有三类，且都没有结构信息：

| 形态 | 代表位置 | 观感问题 |
|---|---|---|
| 纯文字 / 小圆点 | `SidePanel` 新闻区 `news-loading`、`LocationSearch` 的 `Loading...` | 面板整块空白，只有一行字，加载完成后 25 条列表**一次性撑开**，产生明显跳动 |
| 转圈 spinner | `ApiManagementPanel` ×4、`AdminControlPanel` 行表、`ApiKeysManagementPanel` ×3、`MyDownloadTasks` | 转圈与最终内容在**形状上无关联**，用户无法预判即将出现的布局 |
| 纯灰块 | `defineResilientAsync` 的 `loadingComponent`（21 处懒加载面板共用） | 只有一个 `min-height` 高的灰矩形 + 居中文字，把「面板正在装配」读成「这里坏了一块」 |

`OverviewTab` 已有局部骨架屏（`.skeleton` + `sk-*`），但它是**组件内私有实现**（自带 keyframes），无法复用；且未做 `prefers-reduced-motion` 降级。

### 1.2 根本原因

1. **缺一套全局骨架基元**：颜色、圆角、扫光节奏、动效降级没有单一真相源，导致「想加骨架屏」的成本高于「放个 spinner」，于是各面板各写一套转圈。
2. **加载态与最终布局脱钩**：所有占位都没有复刻目标结构的**行高 / 列宽 / 卡片数**，因此 CLS（布局偏移）无法被吸收。
3. **懒加载边界被忽略**：`defineResilientAsync` 是 21 个面板的统一入口，其占位却是最简陋的形态——改这一处即可覆盖全站面板首次打开的空窗期。

### 1.3 受影响模块

- 外壳：`domains/common/shell/SidePanel.vue`（新闻流）
- AI：`domains/common/chat/components/*`（经 `defineResilientAsync` 装配）
- 工具箱：`TOCPanel.vue`（共享资源扫描）、`WeatherChartPanel.vue`（实况/图表/预报）
- 用户中心：`OverviewTab.vue`、`ApiKeysManagementPanel.vue`、`ApiManagementPanel.vue`、`AdminControlPanel.vue`
- 地图周边：`MyDownloadTasks.vue`（下载任务）、`LocationSearch.vue`（POI 搜索）
- 基础设施：`domains/common/utils/defineResilientAsync.ts`、`assets/`（新增全局样式）

---

## 二、方案选型

### 2.1 候选方案

| 方案 | 说明 | 结论 |
|---|---|---|
| A. 引入第三方骨架库（vue-skeleton-loader 等） | 现成组件、开箱即用 | ❌ 拒绝：多一个运行时依赖；样式与既有令牌体系（`--shadow-rgb` / `--brand-*`）脱节，必然要覆盖；且本项目组件范式要求 `.vue`/`.ts` 二元分离，引入外部组件会破坏门禁 |
| B. 每处各写内联骨架 | 改动局部化 | ❌ 拒绝：keyframes / 颜色 / 圆角重复 10+ 份，后续调参要改 10 个文件（`OverviewTab` 已是反例） |
| C. **全局 CSS 基元 + 各组件内联结构** | 一套 `.sk-*` 基元承载颜色/动画/降级；结构由各组件按自身布局拼装 | ✅ 采用 |

### 2.2 选定方案的理由

1. **零运行时依赖**：纯 CSS，不增加 bundle 体积（约 3KB gzip 前）。
2. **符合视觉约定**：颜色走 `rgba(var(--shadow-rgb), …)`，切蓝主题自动换调，不硬编码中性黑；容器**不加描边**，只用半透明填充（`dev-conventions` §视觉层次）。
3. **动效可控**：扫光只动 `transform`，不参与布局；`prefers-reduced-motion: reduce` 下整体降级为静态灰块。
4. **不破坏范式门禁**：不新增 `.vue` 组件，`CheckVueParadigm.py` 无需适配。
5. **覆盖懒加载边界**：`defineResilientAsync` 增加 `variant` 参数（`panel` / `chat` / `cards` / `table` / `list`），一处改造覆盖 21 个面板。

### 2.3 设计规格

| 项 | 取值 | 理由 |
|---|---|---|
| 基色 | `rgba(var(--shadow-rgb), 0.07)` | 与全站阴影同源，绿主题偏冷绿灰、蓝主题偏冷蓝灰 |
| 扫光 | `linear-gradient(100deg, transparent 20%, rgba(255,255,255,.55) 50%, transparent 80%)`，`translateX(-100% → 100%)`，1.4s `ease-in-out` 无限循环 | 只动合成层，不触发重排；白色高光在浅底上读作「光泽掠过」 |
| 圆角 | 线条 `999px`；方块 `6px`；卡片容器 `10px` | 与既有控件圆角（6/8/12）同族，不新增第四套 |
| 无障碍 | 容器 `aria-busy="true"` + `aria-label`（或 `role="status"`）；骨架本体 `aria-hidden="true"` | 读屏用户听到「正在加载」，而不是一串无意义的空 span |
| 动效降级 | `@media (prefers-reduced-motion: reduce)` 关闭 `::after` 动画并隐藏高光 | 与 `theme.css` / `SidePanel.vue` 既有降级纪律一致 |

---

## 三、实施清单（按文件）

### 3.1 基础设施

1. **新增 `frontend/src/assets/skeleton.css`**：`.sk` 基元 + 尺寸/宽度修饰符 + 组合容器（`.sk-stack` / `.sk-row` / `.sk-card` / `.sk-table`）+ 扫光 keyframes + 动效降级。
2. **`App.vue`**：在 `theme.css` 之后 `@import './assets/skeleton.css'`（令牌依赖顺序）。
3. **`defineResilientAsync.ts`**：`ResilientAsyncOptions` 增加 `variant`；`createPlaceholder` 按 variant 生成结构化骨架（内联布局 + `.sk` 类，样式分片失败时仍有灰块兜底）。

### 3.2 面板与列表

4. **`SidePanel.vue`**：新闻 `newsLoading` → 8 条新闻卡骨架（序号方块 + 两行标题 + 时间胶囊）；删除 `.loading-dot-pulse` 死样式。
5. **`TOCPanel.vue`**：共享资源扫描中 → 3 行资源树骨架（图标方块 + 名称线）。
6. **`WeatherChartPanel.vue`** + **`useWeatherData.ts`**：新增 `hasRequested` / `isInitialLoading`，首屏用「实况卡 + 双图表 + 预报表」骨架替代空卡片。
7. **`ApiManagementPanel.vue`**：4 处表格 loading → 表头 + 6 行骨架（列宽按 5 列比例）。
8. **`AdminControlPanel.vue`**：行记录 loading → 表头 + 8 行骨架（列数取 `selectedTableMeta`，上限 6）。
9. **`ApiKeysManagementPanel.vue`**：3 处 loading → 密钥卡 / 配置字段骨架。
10. **`MyDownloadTasks.vue`**：loading → 3 张任务卡骨架。
11. **`LocationSearch.vue`**：`Loading...` → 3 行搜索结果骨架（名称 + 地址 + ID 胶囊）。
12. **`OverviewTab.vue`**：私有 `.skeleton` / keyframes 迁移到全局基元，类名改 `ov-sk-*` 避免与全局 `.sk-line` 冲突。

### 3.3 懒加载边界（variant 赋值）

`SidePanel.ts`（chat → `chat`，toolbox → `list`，weather → `cards`，其余 panel）、`FloatingAccountPanel.ts`（admin/api → `table`，overview → `cards`）、`LayerControlPanel.ts`（LocationSearch → `list`）。

---

## 四、验证方案

- **Agent 已执行**：`npx vue-tsc --noEmit`、`npx eslint`（改动文件）、`python Scripts/CheckStructureTree.py`、`python Scripts/CheckConfigRegistry.py`、`npx vite build --outDir <临时目录>`（规避沙箱 safe-delete）。
- **待用户实机验证**：见文末「测试方案」栏。

---

## 五、风险与取舍

1. **`defineResilientAsync` 占位依赖全局 CSS 类**：若主 CSS 分片同时失败，骨架退化为内联灰块（仍可见，无动画）。已在代码注释中写明该降级路径。
2. **骨架屏停留时间过短会「闪一下」**：`defineResilientAsync` 已有 `delay: 180ms`，天然规避；各面板内的骨架由真实网络时延驱动（新闻 0.6–2.4s、天气 0.3–1.2s），不会出现高频闪烁。
3. **不改流式输出的 typing 气泡**：AI 生成中的三点跳动属于「正在产出」的语义，不是「等待装载」，保留原样。

---

## 六、模块关系（Mermaid）

```mermaid
flowchart TB
    subgraph base["基础设施"]
        CSS["assets/skeleton.css<br/>.sk 基元 / 组合容器 / 扫光 / 动效降级"]
        APP["App.vue<br/>@import（排在 theme.css 之后）"]
        DRA["defineResilientAsync.ts<br/>variant: panel|chat|cards|table|list"]
        APP --> CSS
        DRA -. "class='sk'（观感）" .-> CSS
        DRA -. "内联样式（结构）" .-> DRA
    end

    subgraph shell["侧栏外壳"]
        SP["SidePanel.vue<br/>新闻流骨架"]
        TOC["TOCPanel.vue<br/>共享资源扫描骨架"]
    end

    subgraph ai["AI 面板"]
        CPC["ChatPanelContent（懒加载）"]
        CCP["ChatConfigPanel.vue<br/>模型下拉骨架"]
        CPC --> CCP
    end

    subgraph weather["天气"]
        WCP["WeatherChartPanel.vue<br/>首屏四段骨架"]
        UWD["useWeatherData.ts<br/>hasRequested + ensureChartInstances 补调"]
        WCP --> UWD
    end

    subgraph user["用户中心 / 管理"]
        OV["OverviewTab.vue<br/>迁移到全局基元"]
        AK["ApiKeysManagementPanel.vue<br/>密钥卡 / 字段骨架"]
        AM["ApiManagementPanel.vue<br/>4 张表骨架"]
        AD["AdminControlPanel.vue + useAdminTable.ts<br/>行表骨架"]
    end

    subgraph map["地图周边"]
        MD["MyDownloadTasks.vue<br/>任务卡骨架"]
        LS["LocationSearch.vue<br/>POI 结果骨架"]
    end

    DRA --> CPC
    DRA --> WCP
    DRA --> OV
    DRA --> AD
    DRA --> AM
    DRA --> LS
    CSS --> SP & TOC & CCP & WCP & OV & AK & AM & AD & MD & LS
```

---

## 七、修改内容（实施结果）

### 7.1 新增文件

| 文件 | 说明 |
|---|---|
| `frontend/src/assets/skeleton.css` | 骨架屏全局基元：`.sk` 底色 + 扫光、7 种形态修饰符、9 档宽度、5 类组合容器、`prefers-reduced-motion` 降级 |

### 7.2 基础设施改造

1. `App.vue`：`@import './assets/skeleton.css'`，排在 `theme.css` 之后（依赖 `--shadow-rgb`）。
2. `defineResilientAsync.ts`：新增 `SkeletonVariant` 与 `variant` 选项；`createPlaceholder` 拆为「加载态 → 结构化骨架」与「失败态 → 可点击重试块」两条路径；新增 6 个骨架构造器（`skBar` / `skSquare` / `skStack` / `skRow` / `skCard` + 5 个 variant builder）。
3. 懒加载调用点赋 variant：`SidePanel.ts`（chat / list / cards）、`FloatingAccountPanel.ts`（table ×2 / cards）、`HomeView.ts`（table / list）、`LayerControlPanel.ts`（list）。

### 7.3 组件加载态

| 组件 | 改造前 | 改造后 |
|---|---|---|
| `SidePanel.vue`（新闻） | 圆点脉冲 + 一行文字 | 8 条新闻卡骨架（序号 + 双行标题 + 时间胶囊） |
| `TOCPanel.vue`（共享资源） | 按钮转圈 + 下方空白 | 3 行资源树骨架（图标 + 名称） |
| `WeatherChartPanel.vue` | 空卡片 + ECharts 自带 loading 遮罩 | 实况卡 / 降雨条 / 双图表 / 预报表四段骨架 |
| `ChatConfigPanel.vue`（模型下拉） | 拉取中下拉不渲染（点开空白） | 3 行模型项骨架 |
| `ApiManagementPanel.vue` | 4 处 spinner + 「加载中...」 | 4 张 `sk-table`（表头 + 6 行，列宽按真实列数） |
| `AdminControlPanel.vue` | spinner + 「正在读取数据表行记录...」 | `sk-table`（表头 + 8 行，列数封顶 6） |
| `ApiKeysManagementPanel.vue` | 3 处 spinner + 文案 | 3 张密钥卡骨架 + 两组配置字段骨架 |
| `OverviewTab.vue` | 私有 `.skeleton` + 自建 keyframes | 全局 `.sk` + `ov-sk-*` 尺寸类（删除重复 keyframes） |
| `MyDownloadTasks.vue` | 环形 spinner + 「加载中」 | 3 张任务卡骨架（ID 行 + 进度条 + 操作行） |
| `LocationSearch.vue` | 硬编码英文 `Loading...` | 3 行结果骨架（名称 + 地址 + ID 胶囊） |

### 7.4 连带修复

- `useWeatherData.ts`：新增 `hasRequested`（区分「请求未发出」与「请求失败」）；数据到达后补调 `ensureChartInstances` —— 否则骨架期间图表容器未挂载，实例永不创建、图表永久空白。
- `useAdminTable.ts`：新增 `skeletonColumnCount`（真实列数封顶 6），避免宽表骨架碎成细条。
- 文案：`admin.loadingRows`、`search.searching`（中英各一条，供 `aria-label`）。
- 死代码清理：`SidePanel` 的 `.news-loading` / `.loading-dot-pulse`、`ApiManagementPanel` 与 `ApiKeysManagementPanel` 的 `.loading-state` / `.spinner` / `@keyframes spin`、`LocationSearch` 的 `.status.loading`。

---

## 八、修改原因

1. **加载态与最终布局脱钩**：转圈/文字无法预占高度，内容到达时整块撑开，是当前侧栏与表格最主要的跳动来源。
2. **缺少统一基元**：`OverviewTab` 已有一套私有骨架，但颜色与动画无法复用，导致其它面板继续用 spinner —— 属于「实现成本高于劣化成本」的结构性问题。
3. **懒加载边界被低估**：`defineResilientAsync` 是 21 个面板的统一入口，其占位却是全站最简陋的一处，改造杠杆最高。

---

## 九、影响范围

- 前端 UI 层：侧栏（新闻 / AI / 工具箱 / 天气）、用户中心（总览 / 密钥 / API 管理 / 管理后台）、地图周边（下载任务 / POI 搜索）。
- 前端基础设施：全局 CSS 引入顺序、异步组件工厂签名（新增可选参数，向后兼容）。
- 不涉及：后端、鉴权、URL 参数、图层注册、部署面。

---

## 十、解决方案与实施步骤

1. 先建基元（`skeleton.css` + `App.vue` 引入），确认 `.sk` 在真实页面 CSSOM 中可检索（已用 DevTools 验证 `hasSk/hasSweep/hasReduced` 均为 true）。
2. 改 `defineResilientAsync`（新增 variant 与骨架构造器），再给关键懒加载点赋形态。
3. 逐个面板替换加载态，每处保留原有 `aria-busy` 语义，并删除失效的 spinner 样式。
4. 收尾：`vue-tsc` / `eslint` / 结构树 / 配置登记 / 构建，四项全绿后补文档与版本号。

---

## 十一、测试方案

### Agent 已执行

| 项 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `npx vue-tsc --noEmit` | 通过（无输出） |
| 静态检查 | `npx eslint <全部改动文件，分两批>` | 通过（无输出；skeleton.css 不参与 ESLint） |
| 范式门禁 | `python Scripts/CheckVueParadigm.py frontend/src` | 73 个组件全通过 |
| 分层门禁 | `python Scripts/CheckDomainDeps.py frontend/src` | TOTAL: 0 |
| 结构树 | `python Scripts/CheckStructureTree.py` | 782/782，漏登记 0、幽灵 0 |
| 配置登记 | `python Scripts/CheckConfigRegistry.py` | 全部通过 |
| 构建 | `npx vite build --outDir <临时目录>` | ✓ built in 14.11s（复跑确认） |
| 视觉抽查 | 独立 HTML 载入真实 `theme.css` + `skeleton.css`，用 Chrome 截图核对底色/扫光/行距 | 四类形态（新闻/表格/对话/列表）块体可见、对齐正常；据此把底色 alpha 由 0.07 调到 0.09 |

### 待用户实机验证（后端未启动，`/home` 会跳注册页，故未能整页联调）

1. **新闻流**：打开首页右侧栏（info 页签），首次加载应看到 8 条灰卡骨架，数据到达后原地替换、列表不跳动；切平台时同样先出骨架。
2. **AI 面板**：首次点开「AI 对话」，应先出现「助手气泡 + 用户气泡 + 输入栏」骨架（≥180ms 才出现，快网下可能一闪而过），再进入欢迎页。
3. **天气看板**：切到天气页签，首屏应是「实况卡 + 图表块 + 预报表」骨架；数据到达后图表正常绘制（重点确认图表不是空白 —— 这是本次连带修复的点）。
4. **用户中心**：总览首载骨架应与改版前观感一致（扫光节奏略快）；API 管理 / 管理后台切页签时表格先出骨架。
5. **POI 搜索**：输入地名搜索，结果区先出 3 行骨架而非 `Loading...`。
6. **降级**：系统开启「减少动态效果」后，所有骨架应为静态灰块（无扫光）。

---

## 十二、变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/assets/skeleton.css` | 新增：骨架屏全局基元 |
| `frontend/src/App.vue` | 引入 skeleton.css（theme.css 之后） |
| `frontend/src/domains/common/utils/defineResilientAsync.ts` | variant 选项 + 5 种结构化骨架 |
| `frontend/src/domains/common/shell/SidePanel.ts` | chat/list/cards variant 赋值 |
| `frontend/src/domains/common/shell/SidePanel.vue` | 新闻列表骨架 + 死样式清理 |
| `frontend/src/domains/common/layer-tree/components/TOCPanel.vue` | 共享资源扫描骨架 |
| `frontend/src/domains/common/weather/components/WeatherChartPanel.vue` | 首屏四段骨架 + 样式 |
| `frontend/src/domains/common/weather/components/WeatherChartPanel.ts` | `isInitialLoading` 计算属性 |
| `frontend/src/domains/common/weather/composables/useWeatherData.ts` | `hasRequested` + 图表实例补建 |
| `frontend/src/domains/common/chat/components/ChatConfigPanel.vue` | 模型下拉骨架 |
| `frontend/src/domains/common/user/components/AdminControlPanel.vue` | 行表骨架 |
| `frontend/src/domains/common/user/components/AdminControlPanel.ts` | 骨架列宽常量 |
| `frontend/src/domains/common/user/composables/useAdminTable.ts` | `skeletonColumnCount` |
| `frontend/src/domains/common/user/components/ApiManagementPanel.vue` | 4 张表骨架 + 死样式清理 |
| `frontend/src/domains/common/user/components/ApiManagementPanel.ts` | 骨架列宽/行数常量 |
| `frontend/src/domains/common/user/components/ApiKeysManagementPanel.vue` | 密钥卡 + 字段骨架 |
| `frontend/src/domains/common/user/components/tabs/OverviewTab.vue` | 迁移到全局基元 |
| `frontend/src/domains/common/user/components/FloatingAccountPanel.ts` | table/cards variant 赋值 |
| `frontend/src/domains/ol/components/MyDownloadTasks.vue` | 任务卡骨架 |
| `frontend/src/domains/ol/search/components/LocationSearch.vue` | POI 结果骨架 |
| `frontend/src/domains/ol/layer/components/LayerControlPanel.ts` | list variant 赋值 |
| `frontend/src/app/HomeView.ts` | table/list variant 赋值 |
| `frontend/src/locales/zh-CN/admin.ts` · `en-US/admin.ts` | `loadingRows` |
| `frontend/src/locales/zh-CN/search-shell.ts` · `en-US/search-shell.ts` | `searching` |
| `Docs/Guide/frontend-structure.md` | 登记 skeleton.css，更新 defineResilientAsync 说明 |
| `Docs/Guide/CHANGELOG.md` | V3.7.25 条目 |
| `README.md` | 三处版本号 → V3.7.25 |

---

## 十三、遗留与风险

1. **`ChatServiceStatus` 未加骨架**：配置返回前状态条显示「未就绪」，属既有语义；改为骨架需要新增「配置初始化完成」标志（`reloadAgentConfig` 分支较多，逐分支置位易漏），收益低于风险，暂不处理。
2. **AI 流式输出的三点跳动保留**：它是「正在产出」而非「等待装载」，与骨架语义不同，不做替换。
3. **骨架屏与真实行高仍可能有 1–2px 偏差**：表格行骨架取 12px 上下内边距，若某表自定义了行高（如 `.logs-table` 的 `min-width: 760px` 横向滚动场景），替换瞬间可能有轻微位移，需实机确认。
4. **未做实机整页联调**：本地后端未启动，`/home` 被路由守卫重定向到注册页；本次仅验证了 CSSOM 注入与独立预览，组件内骨架的最终观感需用户按第十一节步骤确认。
