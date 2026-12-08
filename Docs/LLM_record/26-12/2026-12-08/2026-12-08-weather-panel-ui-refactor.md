# 天气看板 UI 重构：单表面层次 + 窄侧栏优先布局

> **版本归并说明**：本日志所属改动与同批其余迭代（内部号 V3.7.24–V3.7.31 共 8 个）一并归并为唯一版本 **V3.7.24**，详见 [CHANGELOG](../../../Guide/CHANGELOG.md)。日志内容按当时实施过程记录，不回溯改写；文中出现的 V3.7.25–V3.7.31 均为归并前的内部迭代号。

- **日期与时间**：2026-12-08 15:54
- **任务等级**：L2（重构，跨 4 个文件 + 1 个共享样式文件，无新增/删除文件）
- **版本**：V3.7.25

---

## 一、问题分析

### 1.1 核心症状

用户反馈「天气面板的 UI 组织和视觉太难看太难受」。落到具体现象：

1. **整屏贴纸化**：面板内 9 个区块（2 条查询条 / 主卡 / 4 张迷你卡 / 降雨条 / 2 张图表卡 / 3 张详情卡 / JSON 折叠区）**全部是「白底 + 1px 品牌色描边 + 12px 圆角」**，与 `dev-conventions.md`「视觉层次规范」第一节明确点名的「AI 批量生成三件套」完全吻合。
2. **背景与卡片抢色**：面板底是「双径向绿色光斑（alpha 0.24 / 0.22）+ `--bg-brand-light` 满铺」，卡片是 0.78–0.98 alpha 的白，绿光斑从卡片缝隙里透出来，形成脏色块。
3. **窄侧栏下的布局假设错误**：侧栏宽度由 `sidePanelRatio` 决定，**默认 30%**（1440 屏 → 432px，1920 屏 → 576px）。而原布局按「宽面板」设计：图表 `minmax(0,1.08fr) minmax(280px,0.92fr)`、预报表格 `min-width: 940px`、迷你卡 4 列并排。窄屏下全部退化为「单列长滚 + 表格横向滚动」。
4. **信息主次不分**：接口元信息（8 项）、实况全字段（9 项）、原始 JSON 这类**调试向内容**与实况/预报**主信息**同级平铺，用户要滚过 3 张卡才能看到预报。
5. **查询区占位过高**：adcode 与城市名两条独立查询条各占一行（各 34px + 间距），在 430px 宽面板里吃掉近 80px 首屏高度。
6. **圆角体系混乱**：卡片 12px / 迷你卡 12px / 徽标 999px / 输入条 11px / 表格 9px，多档混排（规范只允许「控件 6px / 主按钮 999px / 功能卡 16px / 大面板 20px」）。

### 1.2 根本原因

**结构性而非色值性**（与 V3.7.27「工具面板 UI 对齐」同一类问题）：层次靠常驻描边建立、背景与卡片互相抢色、布局按宽面板假设设计、调试信息与主信息同级。补色值、调圆角都无法解决，必须重排信息架构 + 换层次手法。

### 1.3 受影响模块

| 模块 | 影响 |
|---|---|
| `WeatherChartPanel.vue` | 查询区、图表区、骨架、面板底色 |
| `WeatherLiveCards.vue` | 实况卡片组、降雨条 |
| `WeatherForecastTable.vue` | 预报表格、元信息/全字段/JSON |
| `WeatherChartPanel.ts` | 新增查询方式状态与统一提交入口 |
| `assets/tool-panel-theme.css` | 新增 3 个共享类（去描边表面 / 折叠区 / 表面内小节标题） |

### 1.4 候选方案对比

| 方案 | 做法 | 结论 |
|---|---|---|
| A. 只调色值与圆角 | 去描边、换背景、圆角统一 | ❌ 不解决「9 张同级卡片」与「横向滚动表格」，信息架构没变 |
| B. 图表改 Tab 切换（一次只显示一张） | 窄屏再省一半高度 | ❌ ECharts 实例在 `display:none` 容器内尺寸为 0，`layoutMetrics` 会读到 `width=1` 的退化值；虽可用 `v-show` + 手动 resize 兜底，但引入渲染时序风险，本次不做（记入遗留） |
| C. **重排信息架构 + 单一表面层次（选定）** | 主卡与迷你卡合并为 1 个 hero 表面；图表 2 卡合并为 1 个表面；预报 10 列表格改响应式行列表；调试内容收进折叠区；查询条改分段单输入 | ✅ 卡片数 9 → 4，窄屏零横向滚动，主信息一屏可达 |
| D. 引入 UI 组件库重写 | Element Plus 等 | ❌ 违反既有决策（不引入视觉组件库，见 `dev-conventions.md`「UI 原语约定」） |

---

## 二、修改内容

### 2.1 共享骨架（`assets/tool-panel-theme.css`）

新增 3 个通用类，均消费既有令牌、不新增第四套投影：

- `.panel-surface`：去描边 + `--shadow-float` 双层投影 + 16px 圆角（视觉层次规范第一/七节）。
- `.panel-disclosure`：折叠区（弱底 `rgba(var(--shadow-rgb), 0.04)` + 12px 圆角），`summary` 字号/颜色随开合变化。
- `.panel-surface-title`：表面内小节标题（弱于 `.panel-section-title`）。

### 2.2 主面板（`WeatherChartPanel.vue`）

1. **面板底色**：「双径向绿光斑 + 品牌浅绿满铺」→ 「自上而下极淡品牌晕染（alpha 0.07 → 0.025）+ `--bg-primary`」。保留品牌温度，明度差全部让给卡片。
2. **查询区**：两条 `.join-bar` → `.panel-tabs` 分段切换（`按 adcode 查询` / `按城市名称解析`，复用既有 i18n 键）+ 单输入行 + `.panel-btn-primary`。高度从 2 行压到「1 行分段 + 1 行输入」，且输入态有 focus 环。
3. **图表区**：两张独立 `.chart-panel` 卡 → **1 个 `.panel-surface` 内含两张图**。窄面板纵向堆叠（用上分隔线区隔），`≥860px` 容器左右分栏（用左分隔线区隔）。分隔线属规范第四节「结构性线条」例外。
4. **骨架**：由「主卡 + 4 迷你卡 + 降雨 + 双图 + 表格」5 段改为与真实区块一一对应的 4 块（hero / 降雨 / 图表 / 预报），高度按新布局实测取值。
5. **顺带修掉一处无效规则**：原 `@container weather-panel (max-width: 600px) { .weather-panel { padding: 9px } }` —— **容器不能给自己设样式**，该规则永不生效，已删除，窄屏内边距改由 `@media (max-width: 768px)` 兜底。

### 2.3 实况区（`WeatherLiveCards.vue`）

1. **主卡 + 4 张迷你卡 → 1 个 hero 表面**：上半为「图标 + 城市/天气/上报时间 + 主温度」，下半为 4 项指标条（湿度 / 风向 / 风力 / 当前 adcode），指标用 `rgba(var(--brand-primary-rgb), 0.055)` 浅底块区分，**不描边**。
2. **指标条响应式**：`≤600px` 容器 2×2，`>600px` 4 列并排（不再按视口宽度判据）。
3. **降雨条**：由「左右两栏 + 右侧 `min-width: 200px`」改为「标题行（图标的标题/副标题/徽标）+ 命中胶囊整行」，彻底消除窄屏挤压；三种状态（降雨 / 无雨 / 待判定）改用扁平着色（info 蓝 / 品牌绿 / 中性灰），**不再占投影层级**，与 hero 形成「主信息 / 信号」的主次差。

### 2.4 预报与调试区（`WeatherForecastTable.vue`）

1. **10 列横向滚动表格 → 响应式行列表**：每行 = 日期 + 白天半栏 + 夜间半栏。窄容器纵向堆叠；`≥560px` 容器切换为「日期左列 + 昼/夜并排」三列。**窄侧栏不再横向滚动**（原 `min-width: 940px`）。
2. **接口元信息（8 项）+ 实况全字段（9 项）→ 收进一个 `<details>`**，默认收起；原始 JSON 保持独立 `<details>`。
3. **元信息网格底色**由品牌绿 5% 改为 `rgba(var(--shadow-rgb), 0.045)`（中性灰绿，切蓝主题自动跟随）；JSON 代码块底色由硬编码 `rgba(10,48,30,0.92)` 改为 `rgba(var(--shadow-rgb), 0.92)`。
4. 移除 `.detail-panel` 的 `z-index: 2` 魔数（棘轮指标 -1）。

### 2.5 实例层（`WeatherChartPanel.ts`）

新增 `queryMode: Ref<'adcode' | 'city'>` 与 `submitQuery()`（按当前分段提交，adcode → `applyAdcodeQuery`，城市名 → `resolveCityAndQuery`）。**两个输入框的响应式状态与原有请求链路完全未改**，仅展示层从「同时可见」改为「分段切换」。

### 2.6 模块关系（Mermaid）

```mermaid
flowchart TB
    subgraph 改造前
        A1[面板底: 双径向绿光斑] --> A2[查询条 x2]
        A2 --> A3[主卡 + 迷你卡 x4]
        A3 --> A4[降雨条]
        A4 --> A5[图表卡 x2]
        A5 --> A6[元信息卡 + 全字段卡 + 预报表格 940px]
        A6 --> A7[原始 JSON]
    end

    subgraph 改造后
        B1[面板底: 极淡品牌晕染 + 白] --> B2[查询: 分段 + 单输入]
        B2 --> B3["panel-surface: hero + 指标条"]
        B3 --> B4[扁平着色降雨条]
        B4 --> B5["panel-surface: 图表 x2 堆叠/分栏"]
        B5 --> B6["panel-surface: 预报行列表"]
        B6 --> B7["panel-disclosure x2: 元信息+全字段 / JSON"]
    end

    A1 -.令牌/层次手法.-> B1
    A3 -.5 卡合并为 1 表面.-> B3
    A5 -.2 卡合并为 1 表面.-> B5
    A6 -.10 列表格改行列表 + 调试项折叠.-> B6
```

---

## 三、修改原因

用户在窄侧栏（默认 30% 视口宽度）下实际使用该面板，原布局的「宽面板假设 + 描边层次 + 调试信息平铺」三者叠加，导致首屏被查询条与卡片堆满、预报需要横向滚动才能读完。改造目标是**在不改动任何数据链路与 i18n 文案的前提下**，让主信息（实况 / 趋势 / 预报）一屏可达，并让层次回归项目既有的「分层投影 + 明度差 + 留白」手法。

---

## 四、影响范围

- **仅天气看板面板**（`SidePanel` 的 `weather` 页签）。不涉及鉴权、底图链路、数据库、URL 参数、图层管理。
- **共享样式 `tool-panel-theme.css` 新增 3 个类**：无既有消费方受影响（纯新增类名，未改动 `.panel-card` 等存量类）。
- **i18n**：未新增/修改任何键。`weather.queryAdcode` / `weather.queryCity` 由「按钮 title 语义」转为「分段标签」使用。
- **数据链路**：`useWeatherData` / `useWeatherCharts` / `charts/*` **零改动**；`trendChartRef` / `windChartRef` 仍指向真实 DOM 容器，ECharts 实例生命周期不变。

---

## 五、解决方案（实施步骤）

1. 读 `Force_command.md` + `dev-conventions.md`「视觉层次规范 / UI 原语约定」定基调（去描边、双层投影、圆角两档、禁 `transition: all`、禁新增投影令牌）。
2. 量取真实面板宽度（`DEFAULT_SIDE_PANEL_RATIO = 30`）→ 判定为**窄侧栏优先**设计。
3. 先在共享样式里补 `.panel-surface` / `.panel-disclosure` / `.panel-surface-title`（先补原语，再改表面）。
4. 逐个组件重排：主面板 → 实况区 → 预报区 → 实例层。
5. 用抽取组件 `<style scoped>` + 真实令牌文件生成离线预览页，在 430 / 580 / 900px 三档截图核验，再据实测宽度回调容器查询阈值（预报三列阈值 520px → 560px）。

---

## 六、性能指标

未实测。本次改动为纯布局与样式重构，不涉及运行时逻辑与网络请求；卡片数量减少（9 → 4）理论上降低阴影合成层数，但**未做帧率实测**，不作性能结论。

---

## 七、测试方案

### Agent 已执行

| 项 | 结果 |
|---|---|
| `npx vue-tsc --noEmit`（frontend） | ✅ 零报错 |
| `python Scripts/CheckStructureTree.py` | ✅ 791/791，漏登记 0、幽灵条目 0 |
| `python Scripts/CheckConfigRegistry.py` | ✅ 全部通过（catalog 162 key） |
| `python Scripts/CheckUiConventions.py` | ✅ 通过；`z-index` 魔数 91 → 90 ↓，硬编码十六进制 1095 → 1070 ↓（已 `--update` 收紧基线至 `{"hardcoded_hex": 1070, "inline_svg": 70, "select": 27, "z_index": 90}`） |
| 离线预览三档截图（430 / 580 / 900px） | ✅ 布局符合预期（见「遗留与风险」中的截图核验说明） |
| 平台红线自查（§11.2） | ✅ 本次仅改 `frontend/src`（天气模块 + 共享样式），未触碰 `backend/` / `deploy/` / `.github/`。对 `frontend/src` 扫描 §11.1 禁项：命中全部为已知假阳性 `maxRayDistance`（体积云 raymarch 参数）；`deploy/.env` 生产基线三项未被破坏 |

### 待用户实机验证

1. 打开侧栏 → 天气页签，确认**首屏**能否同时看到「实况 hero + 降雨条」与图表标题（预期：430–580px 宽面板下不再需要滚动即可看到 hero 与降雨条）。
2. 切换「按 adcode 查询 / 按城市名称解析」分段，确认两种查询均能正常发起请求并刷新数据。
3. 拖拽侧栏宽度到最宽，确认图表由纵向堆叠切换为左右分栏、预报列表切换为「日期左列 + 昼/夜并排」。
4. 展开「接口返回元信息 · 实况天气全字段」与「原始 JSON」折叠区，确认内容完整。
5. **移动端真机**：F12 设备模式不能替代真机（`dev-conventions.md` 移动端基线第 5 条），若在手机上使用需实机复验。

---

## 八、变更文件清单

| 路径 | 说明 |
|---|---|
| `frontend/src/assets/tool-panel-theme.css` | 新增 `.panel-surface` / `.panel-disclosure` / `.panel-surface-title` |
| `frontend/src/domains/common/weather/components/WeatherChartPanel.vue` | 查询区改分段单输入；图表 2 卡合并为 1 表面；骨架对齐新结构；面板底色去光斑 |
| `frontend/src/domains/common/weather/components/WeatherChartPanel.ts` | 新增 `queryMode` 与 `submitQuery()` |
| `frontend/src/domains/common/weather/components/WeatherLiveCards.vue` | 主卡 + 4 迷你卡合并为 hero 表面；降雨条改标题行 + 胶囊整行 |
| `frontend/src/domains/common/weather/components/WeatherForecastTable.vue` | 10 列表格改响应式行列表；调试内容收进折叠区；去描边与 `z-index` 魔数 |
| `Docs/LLM_record/26-12/2026-12-08/2026-12-08-weather-panel-ui-refactor.md` | 本日志 |
| `README.md` | 版本号三处 |
| `Docs/Guide/CHANGELOG.md` | 追加 V3.7.25 条目 |

---

## 九、遗留与风险

1. **查询区由「两条同时可见」改为「分段切换」**是行为变化（非纯视觉）。若用户更希望两条同时可见，把 `.wx-query` 的分段隐藏、两个输入行同时渲染即可（样式已就绪，无需改逻辑）。
2. **图表 Tab 切换方案未做**：ECharts 在隐藏容器内会读到退化尺寸（`layoutMetrics` 的 `getChartBoxMetrics` 会落到 `width=1`），若后续要「一次只显示一张图」，需先给 `layoutMetrics` 加隐藏态兜底，再配 `v-show` + 切换后手动 `resizeCharts()`。
3. **i18n 死键**：`weather.date` / `weather.week` / `weather.dayWeather` / `weather.nightWeather` / `weather.tempRange` / `weather.wind` 在表格改行列表后已无引用。**未删除**（避免越权清理），后续可在语言文件清理批次中一并移除。
4. **未做移动端真机验证**，也未做帧率实测（见第六、七节）。
5. **版本号说明**：本次取 **V3.7.25**。工作区中 `useHomePanels.ts` 存在「V3.7.28：统一查询信封」的注释，且 CHANGELOG 刚把 V3.7.24–V3.7.27 归并为 V3.7.24；**若并行会话先落地占用了 V3.7.25，本次需顺延为 V3.7.26**（§5「撞车顺延」）。
