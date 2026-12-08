# 路线规划面板（公交 / 驾车）UI 重构：单列起终点 + 分段策略 + 时间轴结果区

> **版本归并说明**：本日志所属改动与同批其余迭代（内部号 V3.7.24–V3.7.31 共 8 个）一并归并为唯一版本 **V3.7.24**，详见 [CHANGELOG](../../../Guide/CHANGELOG.md)。日志内容按当时实施过程记录，不回溯改写；文中出现的 V3.7.25–V3.7.31 均为归并前的内部迭代号。

- **日期与时间**：2026-12-08 16:14
- **任务等级**：L2
- **版本**：V3.7.27

> **版本号说明**：本次取 **V3.7.27**。并行会话已在各自日志中声明 V3.7.25（天气看板 UI 重构）与 V3.7.26（天气看板地图取点查询），而根 `README.md` 三处仍为 V3.7.24（批次归并后的状态）。按 `Force_command.md` §5「撞车顺延」，本次顺延到 V3.7.27；若并行会话落地顺序不同，以其最终落到 README 的编号为准。

---

## 一、问题分析

### 1.1 核心症状

用户诉求原文：**「这个公交规划和驾车规划的 UI 组织和视觉太难看太难受了，给我优化重构设计布局」**。

读代码（V3.7.24「工具面板 UI 对齐」之后的版本）后，把「难看 / 难受」落到具体位置：

| # | 位置 | 现状 | 后果 |
|---|---|---|---|
| 1 | 起终点区 | 两个大按钮（设置起点 / 设置终点）+ 两张坐标卡 = 4 个并排块 | 侧栏默认只有视口的 30%（1440 屏 ≈ 432px），每列约 190px，搜索框被压到不足 190px |
| 2 | 结果区 | 候选路线与分段步骤左右双栏（`.planner-main`），断点用 `@media (max-width: 860px)` | 窄侧栏下每栏约 170px，卡片内文字换行；且断点判的是**视口宽度**，而侧栏宽度由 `sidePanelRatio`（20%–70% 可拖拽）决定，与视口没有固定关系 |
| 3 | 层次 | `.panel-card`（白底 + 1px 品牌描边）→ `.result-pane`（描边 + `backdrop-filter`）→ `.result-card`（描边）→ `.seg-tag`（描边） | 四层常驻描边，白底上叠白底，「贴纸化」；模糊层在纯白底上没有任何效果 |
| 4 | 配色 | 头栏已是共享品牌绿；驾车结果区却用 `--info` 蓝；取点卡用硬编码 `#1f6a3f` / `#2563eb` 两套主题色；步骤左侧 4px 色条按 6 色循环 | 同一面板三套强调色，步骤色条是纯装饰（与地图分段配色并不对应） |
| 5 | 信息层级 | 调试信息 `<details>` 夹在表单与结果之间 | 调试内容占主流程一行 |
| 6 | 控件 | 策略用原生 `<select>`，选项带接口编号前缀（「1 - 较快捷」）；选择框 28px、主按钮 32px | 四个选项要先点开才能看到全貌；两个控件不等高 |

### 1.2 根本原因

**结构性而非色值性**（与 V3.7.25 天气看板同一类问题）：

1. 层次靠常驻描边建立，而不是靠「表面 + 分层投影 + 留白」。
2. 布局按「宽面板 + 视口断点」的假设设计，而侧栏默认只有视口的 30%，且宽度可拖拽。
3. 调试信息与主信息同级。
4. 强调色按「公交绿 / 驾车蓝」各自定义，没有回到共享令牌。

补色值、调圆角、压间距都无法解决，必须重排信息架构 + 换层次手法。

### 1.3 受影响模块

- `domains/ol/routing/components/RoutePlannerPanel.vue`（模板 + 样式）
- `domains/ol/routing/components/RoutePlannerPanel.ts`（图标注册）
- `domains/ol/routing/components/MapPointPickerCard.vue`（模板 + 样式）
- `domains/ol/routing/components/MapPointPickerCard.ts`（图标注册）
- `locales/zh-CN/misc.ts`、`locales/en-US/misc.ts`（`routing.strategy.*` 文案、新增 `driveEmptyHint`）

**不涉及**：`useRoutePlanner.ts`（取点 / 请求 / 解析 / 地图绘制）、`useRouteStepStyles.ts`、`SidePanel.vue` 的 props / emits 契约、任何天地图接口调用。

### 1.4 候选方案对比

| 方案 | 说明 | 评价 |
|---|---|---|
| A. 只调色值 / 圆角 / 间距 | 保留全部 DOM 结构 | ❌ 不解决双列挤压与四层描边嵌套 |
| B. 起终点保持双列，只重排结果区 | 结果区改上下堆叠 | ❌ 窄侧栏下搜索框仍被压到不足 190px |
| **C. 信息架构重排 + 共享表面原语 + 容器查询** | 起终点改单列两行；策略改分段；结果区改「候选路线 / 导航步骤」两表面；调试收进 `.panel-disclosure` 置底；宽度自适应走 `@container` | ✅ **选定**。与 V3.7.25 天气看板同一套手法，交互契约零改动 |
| D. 候选路线改手风琴（选中方案内联展开步骤） | 把两节合成一节 | ⏸ 备选。需把方案行拆成 `div + button` 以避免按钮嵌套，交互结构变化更大；本轮先保留两节结构以压低回归面 |

---

## 二、修改内容

### 2.1 主面板（`RoutePlannerPanel.vue`）

**信息架构**（自上而下）：

1. 头栏：沿用共享 `.panel-header-bar`（渐变横幅 + 图标 + 标题 / 副标题 + 关闭钮），未改。
2. 起终点：去掉 `.panel-card` 外壳，改成一个 `.panel-surface`，内嵌 `MapPointPickerCard`。
3. 策略 + 主操作：原生 `<select>` → 共享 `.panel-tabs` 分段（`role="group"` + `aria-pressed`）；主按钮整行宽，忙碌态图标换成旋转的 `LoaderCircle`。
4. 状态：只留错误（共享 `.panel-error`，正文换 `--danger-dark` 保证对比度）；取点提示改由起终点行内联承载。
5. 结果区（`v-if` 分模式）：
   - 公交 = `.rp-plans`（候选路线）+ `.rp-steps`（分段步骤时间轴）；无结果且无错误时显示空态提示。
   - 驾车 = `.rp-summary`（总耗时 / 总距离两项指标块）+ `.rp-steps`（导航步骤时间轴）。
6. 调试信息：`<details class="panel-disclosure">` 移到面板末尾，默认收起。

**视觉手法**：

- 表面全部去描边，用共享 `.panel-surface`（`--shadow-float` 双层投影 + 16px 圆角）；面板底为自上而下极淡品牌晕染 + `--bg-primary`。
- 候选路线行：左侧序号圆点 + 线路名（最多 2 行）+ 里程；右侧时长加粗。选中态用内嵌环状阴影（语义态描边）。
- 步骤时间轴：节点圆（序号）+ 轴线（结构性线条，规范第四节例外）+ 方式胶囊（文字本身即方式，步行用中性底、公交用品牌浅底）+ 起讫点 + 右侧时长 / 里程。驾车节点环色跟随地图分段配色（`getStepColor`），序号保持深色文字——配色板里的琥珀 / 天蓝对白字不足 3:1。
- 宽度自适应：`container-type: inline-size` + `@container route-planner`：`≥640px` 公交结果左右分栏；`≤320px` 策略分段改 2×2、概览改单列。
- 触屏：`@media (pointer: coarse)` 下主按钮 ≥40px、结果行 ≥44px；`prefers-reduced-motion` 关闭忙碌旋转。

### 2.2 起终点卡片（`MapPointPickerCard.vue`）

「双按钮 + 双列坐标卡」→「单列两行（起点 / 终点）」：

- 每行 = 左侧轨（起点实心点 / 终点空心点 + 连接线）+ 标签 + 搜索框（带前置放大镜图标）+ 地图取点钮（准星图标，`aria-label` / `title` 为「设置起点 / 设置终点」）。
- 行下：取点中显示行内提示；已选显示地址（最多 2 行）+ 坐标；未选显示「未设置」。
- 取点态：该行输入框进入语义态描边（绿环），取点钮反白。
- 颜色全部回到 `theme.css` 令牌，删除 `--theme-bus` / `--theme-drive` 私有色（`theme` prop 与 `themeClass` 保留在根节点上，契约不变）。
- 搜索下拉、键盘上下 / 回车、模糊关闭等逻辑与样式结构不变。

### 2.3 实例层

- `RoutePlannerPanel.ts`：注册 `LoaderCircle`（忙碌态图标）。
- `MapPointPickerCard.ts`：注册 `Crosshair`、`Search as SearchIcon`（`Search` 是 HTML 保留名，按仓库既有写法 `SearchIcon` 注册，避免 `vue/no-reserved-component-names`）。
- 其余 public 成员、props、emits、事件处理函数一律未动。

### 2.4 文案

- `routing.strategy.*`：去掉接口编号前缀（「1 - 较快捷」→「较快捷」，中英同步）。
- 新增 `routing.driveEmptyHint`（驾车初始空态），中英同步。
- 起点 / 终点行的标签改用既有键 `routing.start` / `routing.end`。

### 2.5 模块关系（Mermaid）

```mermaid
flowchart TB
    subgraph Before["改造前（V3.7.24 对齐后）"]
        B1["panel-card（白底 + 1px 品牌描边）"]
        B1 --> B2["MapPointPickerCard<br/>双按钮 + 双列坐标卡"]
        B1 --> B3["原生 select + 主按钮"]
        B1 --> B4["调试 details（夹在表单与结果之间）"]
        B1 --> B5["planner-main 左右双栏（视口断点）"]
        B5 --> B6["result-pane 候选路线<br/>描边 + backdrop-filter"]
        B5 --> B7["result-pane 分段步骤<br/>描边 + backdrop-filter"]
    end

    subgraph After["改造后（V3.7.27）"]
        A0["panel-shell.route-planner-panel<br/>container-type: inline-size"]
        A0 --> A1["panel-header-bar（共享，未改）"]
        A0 --> A2["panel-surface rp-endpoints"]
        A2 --> A3["MapPointPickerCard<br/>单列两行：起点 / 终点"]
        A0 --> A4["rp-plan-bar<br/>panel-tabs 策略分段 + 整行主按钮"]
        A0 --> A5["panel-error（仅错误）"]
        A0 --> A6["rp-results（grid；≥640px 容器分栏）"]
        A6 --> A7["panel-surface rp-plans 候选路线"]
        A6 --> A8["panel-surface rp-steps 时间轴"]
        A0 --> A9["panel-disclosure 调试信息（末尾）"]
    end

    B2 -. "props / emits 契约不变" .-> A3
    B6 -. "同一批状态与事件处理函数" .-> A7
    B7 -. "同一批状态与事件处理函数" .-> A8
```

---

## 三、修改原因

1. 窄侧栏是默认场景（30% 视口），原布局按宽面板设计，核心输入控件被压到不可用宽度。
2. 常驻描边叠四层，违反 `dev-conventions.md`「视觉层次规范」（表面去描边、层次由投影 + 明度差 + 留白建立）。
3. 调试信息与主信息同级，挤占首屏。
4. 三套强调色 + 6 色步骤色条让面板「花」，与共享品牌头栏不一致。
5. 原生 `<select>` 藏住 4 个策略选项，且是 UI 约定门禁的棘轮指标（只减不增）。

---

## 四、影响范围

- **仅 UI 层**：模板结构与样式。数据链路（天地图公交 / 驾车请求、XML / JSON 解析、路线归一化）、地图绘制（`useRouteStepStyles`）、取点通道（`useMapInteractionPickers`）、侧栏 props / emits 契约均未改动。
- **用户可见文案变化**：策略选项去掉编号前缀；新增驾车初始空态提示；起终点行标签由「起点坐标 / 终点坐标」改为「起点 / 终点」。
- **失去引用的 i18n 键**（未删除）：`pickStartOnMap`、`pickEndOnMap`、`navResult`、`durationLabel`、`startPoint`、`endPoint`。
- 不涉及后端、部署面、配置 key、图层树 / TOC。

---

## 五、解决方案（实施步骤）

1. 读 `RoutePlannerPanel.vue / .ts`、`MapPointPickerCard.vue / .ts`、`SidePanel.vue`、`assets/theme.css`、`assets/tool-panel-theme.css`，确认共享原语（`.panel-surface` / `.panel-disclosure` / `.panel-surface-title` / `.panel-tabs` / `.panel-error`）与侧栏宽度来源（`sidePanelRatio` 默认 30%）。
2. 重写 `RoutePlannerPanel.vue` 模板与样式；实例层只补图标注册。
3. 重写 `MapPointPickerCard.vue` 模板与样式；搜索 / 下拉 / 键盘逻辑不动。
4. 调整中英文案。
5. 抽取两个组件的 `<style scoped>` + 真实令牌文件生成离线预览页，在 270 / 430 / 580 / 900px 四档无头 Chrome 截图核验；据截图把取点钮底色从 8% 提到 10% + 内嵌环（8% 在白底上几乎不可见）。
6. 跑类型检查、ESLint、三个门禁脚本；按结果修到本轮文件零问题。

---

## 六、性能指标

未实测。纯布局重构，无新增运行时开销；去掉了结果区的 `backdrop-filter`（纯白底上本就无效果）。

---

## 七、测试方案

### Agent 已执行

1. `python Scripts/CheckVueParadigm.py frontend/src` → 范式化组件 75 个，全部通过。
2. `npm --prefix frontend run typecheck`（`vue-tsc --noEmit`）→ **本轮 6 个文件零报错**；全量输出中的报错全部位于并行会话正在修改的 `WeatherChartPanel.ts / .vue`、`MapContainer.ts`、`useHomeLayerAndMapRouting.ts`，与本轮无关（报错集合在两次运行间随对方编辑而变化）。
3. `npx eslint`（4 个组件文件）→ 0 problem。过程中修掉一处 `vue/no-reserved-component-names`（`Search` → `SearchIcon`）。
4. `python Scripts/CheckUiConventions.py` → 原生 `<select>` 27 → 26、硬编码十六进制色值 1070 → 1056（基线已手动收紧到 26 / 1056）；`z-index` 数字魔数 91 > 基线 90 的失败项全部位于 `app/HomeView.vue`，属并行会话在改文件，本轮未触碰。
5. `python Scripts/CheckStructureTree.py` → 文档条目 791 · 磁盘文件 791 · 漏登记 0 · 幽灵条目 0。
6. `python Scripts/CheckConfigRegistry.py` → B1–B4、F1–F3 全部通过。
7. 离线预览截图核验（真实令牌 + 组件 scoped 样式，静态 DOM）：270 / 430 / 580 / 900px 四档 × 6 个状态（公交初始 / 取点中 / 结果 / 错误；驾车初始 / 结果）。
8. 平台红线：本轮仅前端 UI，未触及 `backend/`、`deploy/`、`.github/`。

### 待用户实机验证

> Agent 未启动 dev 服务器，以下交互均未实机运行。

1. `cd frontend && npm run dev`，打开侧栏「公交规划」/「驾车规划」：起终点两行、策略分段、主按钮、结果区顺序与预览一致。
2. 点取点钮（准星）→ 对应行进入取点态（输入框绿环 + 按钮反白 + 行内提示），在地图单击后地址 / 坐标回填。
3. 搜索框输入地名 → 下拉联想；键盘上下 / 回车选中、鼠标点选选中；失焦收起。
4. 公交：开始规划 → 候选路线 + 导航步骤时间轴；点选方案、点选 / 悬停步骤，地图联动与改造前一致。
5. 驾车：开始导航 → 概览两项 + 步骤时间轴（节点环色与地图分段一致）；点选 / 悬停步骤。
6. 把侧栏拖到最窄（20%）与较宽（≥640px）：策略分段 2×2、公交结果左右分栏切换无抖动。
7. 触屏设备：按钮与输入框 ≥40px。

---

## 八、变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/ol/routing/components/RoutePlannerPanel.vue` | 模板与样式重写（信息架构重排 + 共享表面原语 + 容器查询） |
| `frontend/src/domains/ol/routing/components/RoutePlannerPanel.ts` | 注册 `LoaderCircle` |
| `frontend/src/domains/ol/routing/components/MapPointPickerCard.vue` | 双按钮 + 双列坐标卡 → 单列两行；颜色回令牌 |
| `frontend/src/domains/ol/routing/components/MapPointPickerCard.ts` | 注册 `Crosshair`、`SearchIcon` |
| `frontend/src/locales/zh-CN/misc.ts` | `routing.strategy.*` 去编号；新增 `driveEmptyHint` |
| `frontend/src/locales/en-US/misc.ts` | 同上 |
| `Scripts/ui-conventions-baseline.json` | `select` 27 → 26、`hardcoded_hex` 1070 → 1056（仅收紧本轮下降的两项） |
| `README.md` | 三处版本号 → V3.7.27 |
| `Docs/Guide/CHANGELOG.md` | 追加 V3.7.27 条目 |
| `Docs/LLM_record/26-12/2026-12-08/2026-12-08-route-planner-ui-refactor.md` | 本日志 |

---

## 九、遗留与风险

1. **未实机验证**：只做了离线预览截图 + 类型检查 + 门禁；交互回归（取点、搜索、方案 / 步骤联动）待用户实机确认。
2. **并行会话造成的门禁 / 类型检查失败**：`CheckUiConventions` 的 `z-index` 魔数（`app/HomeView.vue`）与 `vue-tsc` 的若干报错均不在本轮文件内，未越权处理。
3. **README 版本表暂时跳号**：并行会话已声明 V3.7.25 / V3.7.26 但尚未落到 README；本轮只写入 V3.7.27 行并按「恒定 3 行」删除最旧一行。
4. **6 个 i18n 键失去引用**（见 §4），未删除，避免越权清理。
5. **候选路线与步骤仍为上下两节**：若某次查询返回的候选方案很多（>8 条），需要滚动才能看到步骤；后续可考虑手风琴或横向方案条（见 §1.4 方案 D）。
6. **未与地图分段配色对齐的公交步骤节点**：公交步骤节点用品牌色，而地图上公交分段按 `BUS_STEP_COLOR_PALETTE` 上色；驾车侧已对齐。公交侧对齐需从 `useRouteStepStyles` 导出调色板，属跨文件依赖，留作后续。
7. 未执行任何 Git 写操作。
