# 2026-12-02 · 天气图标文本泄漏修复 + admin-body 视觉优化

## 日期与时间
2026-12-02 11:22

## 任务等级
L2（一个批次内两项 UI 修复，涉及模板 / 样式 / 版本 / 日志 / 门禁）

> 批次说明：用户先后提出「`<main class="admin-body">` 这类 UI 太丑」与「降雨命中列表把 `(props, { slots }) => h(Icon, …)` 当文本显示」。两项均属 UI 呈现层、同一批次交付，共用一个版本号 V3.7.27 与一份日志。

## 问题分析

### 问题 A：降雨命中列表显示组件函数源码
**核心症状**：天气看板降雨聚焦面板中出现 `12-04 夜间 (props, { slots }) => h(Icon, { ...props, icon }, slots.default ? { default: slots.default } : void 0) 中雨`。

**根本原因**：`useWeatherData.ts` 的 `rainFocus.hits[]` 中 `icon` 字段存的是 `resolveWeatherIcon()` 返回的 **Vue 组件**（函数式组件对象/函数），而 `WeatherLiveCards.vue` 用插值 `{{ hit.icon }}` 渲染它。Vue 在文本插值里对函数执行 `String()`，于是把组件源码原样输出到页面。同文件的实况卡与 `WeatherForecastTable.vue` 均正确使用 `<component :is>`，仅此处漏改。

**受影响模块**：`WeatherLiveCards.vue` 降雨命中列表；数据层 `useWeatherData.ts` 的 `hits[].icon` 契约不变。

### 问题 B：admin-body 视觉粗糙
**核心症状**：用户中心「管理」页签内容区卡片依赖常驻 `1px` 边框 + `3px` 底部色条做分隔，KPI 卡、配置卡、状态项层层描边，层次靠线不靠留白与投影，观感"丑"。

**根本原因**：`AdminControlPanel.vue` 的 `.card` / `.kpi-card` / `.env-item` / `.section-box` 沿用旧式白底灰边配方，未跟进 `dev-conventions.md` 第七节「视觉层次规范」的分层投影令牌（`--shadow-float` / `--shadow-float-hover`）与「去描边」基线。

**受影响模块**：仅 `AdminControlPanel.vue` 的样式段；不碰逻辑、模板结构与容器查询断点。

## 候选方案对比
- **A-1 改数据层**：把 `hits[].icon` 从组件改成字符串（如 emoji / 图标名）再插值。会倒退到「文案里塞图标」的旧约定，且与 `WeatherForecastTable` 的契约不一致。否决。
- **A-2 改渲染层**（选用）：`{{ hit.icon }}` → `<component :is="hit.icon" :size="12" />`，并补 `inline-flex` 对齐。数据层零改动，与同项目其他天气组件一致。
- **B-1 大重构**：抽公共卡片组件 / 重排模板。超出用户「优化这类 UI」的即时诉求，且会动到既有暂存改动。否决。
- **B-2 样式层收敛**（选用）：只改 CSS，移除常驻描边、统一 `--shadow-float` 与 16px 圆角、加克制的 hover 抬升、给状态项/分区块用低饱和品牌底色，保留全部容器查询与触屏档。

## 范围边界
- 只改 `WeatherLiveCards.vue` 的模板/样式与 `AdminControlPanel.vue` 的样式段，不改 `useWeatherData.ts`、不改管理面板模板与逻辑。
- **版本撞车说明**：实施中发现并行会话已完成 V3.7.26（en-US emoji 收尾 + 天气图标映射改 Component），其日志声称「三处渲染改 `<component :is>`」，但实际漏掉 `WeatherLiveCards.vue` 降雨命中列表这一处（正是用户报错点）。按 Force_command §5「多会话并行后完成者顺延」，本批次顺延为 **V3.7.26 → V3.7.27**，并在日志中注明顺延原因。
- 并行会话同时已收敛管理面板页签、环境状态分隔线、分组盒子；这些改动保留，本批次只补卡片体系的投影 / 圆角 / 数值排版，不回退其成果。其余前序与已暂存条目一律不覆盖、不回退、不代提交。
- 版本号 V3.7.26 → V3.7.27；日志 / CHANGELOG / 中英文 README 同步。

## 修改计划（实施前）
1. 天气：`{{ hit.icon }}` 改 `<component :is>`；`.rain-hit` 改 inline-flex + gap，svg 不收缩。
2. 管理面板：`.admin-body` 加极淡品牌渐变底；`.card` / `.kpi-card` 去 border、16px 圆角、`--shadow-float` + hover `--shadow-float-hover`；`.kpi-value` 用 `--font-num`；触屏档禁用粘滞 hover 抬升。
3. 版本收尾与门禁。

## 变更文件清单
| 路径 | 说明 |
|---|---|
| `frontend/src/domains/common/weather/components/WeatherLiveCards.vue` | 降雨命中列表改 `<component :is>`；`.rain-hit` inline-flex 对齐 |
| `frontend/src/domains/common/user/components/AdminControlPanel.vue` | `.admin-body` 顶光底；`.card` / `.kpi-card` 去描边改 `--shadow-float` + hover；`.kpi-value` 数字字体；触屏禁用粘滞 hover |
| `README.md` / `Docs/README_EN.md` | 版本三处同步 V3.7.27 |
| `Docs/Guide/CHANGELOG.md` | 追加 V3.7.27 条目 |
| `Docs/LLM_record/26-12/2026-12-02/2026-12-02-weather-icon-and-admin-ui-polish.md` | 本日志（新建） |

> 工作区中大量已暂存文件（en-US 文案、天气映射、页签收敛、聊天编排等）为并行会话产物，本次未覆盖、未回退、未代提交。

## 修改内容
1. **天气**：`{{ hit.icon }}` → `<component :is="hit.icon" :size="12" aria-hidden="true" />`；`.rain-hit` 改 `inline-flex` + `gap: 4px`，`svg { flex: 0 0 auto }`。
2. **管理面板**：`.admin-body` 加品牌顶光渐变 + `--bg-secondary` 底；`.card` / `.kpi-card` 去 `border`、16px 圆角、`--shadow-float`，hover 用 `--shadow-float-hover` + `translateY(-2px)`；`.kpi-value` 用 `--font-num`、24px、`tabular-nums`。
3. **触屏档**：`@media (pointer: coarse)` 下 `.card:hover` / `.kpi-card:hover` 取消 transform、回落静态阴影。
4. **版本**：V3.7.26 → V3.7.27，中英文 README 与 CHANGELOG 同步。

## 修改原因
天气问题的本质是「把 Vue 组件当字符串插值」——Vue 对函数执行 `String()` 后就把组件源码打印出来；必须走 `<component :is>` 渲染通道。管理面板问题本质是层次靠描边而非投影，违反项目已固化的视觉层次令牌；改为 `--shadow-float` 体系即可与全站卡片语言一致。

## 影响范围
- 天气：仅降雨聚焦面板的命中标签；`hits[].icon` 数据契约不变。
- 管理面板：仅 `.admin-body` 内卡片表面，不含页签、表格、表单控件；并行完成的页签 / 分隔线 / 分组收敛均保留。
- 版本与文档三处。

## 解决方案
跨文件关系如下（供审查）：

```mermaid
flowchart TB
    A["hits[].icon = Component"] --> B["旧: {{ hit.icon }} → String(function)"]
    B --> C["页面打印组件源码"]
    D["新: <component :is>"] --> E["正常天气图标"]
    F["admin-body 旧: 白底灰边分层"] --> G["新: --shadow-float / hover + 16px 圆角"]
    G --> H["与全站卡片语言统一"]
```

## 性能指标
不涉及（纯渲染修正与静态样式调整）。

## 测试方案
### Agent 已执行
1. `npm run typecheck`（`vue-tsc --noEmit`）：**通过**，退出码 0。
2. `python Scripts/CheckStructureTree.py`：文档条目 781 / 磁盘文件 781，漏登记 0、幽灵条目 0，**通过**。
3. `python Scripts/CheckConfigRegistry.py`：B1–B4 / F1–F3 全绿，**通过**。
4. 平台红线自查：按 §11.2 清单扫描（排除已确认的 `maxRayDistance` / `xray` 假阳性）无命中；`deploy/.env` 生产基线三项未命中。
5. 全仓正则扫描 `{{ ...icon... }}` 插值：修复后无其他同类命中。
6. `git status --short`：未执行任何 Git 写操作；并行会话的暂存 / 未暂存改动保持原样。

### 待用户实机验证
1. 天气看板：查询有雨城市，确认降雨聚焦面板的每条命中显示小雨 / 中雨图标，「`(props, { slots }) => h(Icon…)`」字样消失。
2. 用户中心 → 管理页签：确认卡片有轻微浮起层次、不再依赖灰边；8 个 KPI 数字字体与对齐正常。
3. hover 卡片：投影加深并上浮 2px；触屏设备点击后不留在抬升态。
4. 窄容器 / 悬浮面板：容器查询仍生效，卡片内内容不溢出、不出现横向滚动。

## 遗留与风险
1. V3.7.26 并行日志声称「天气三处渲染改 `<component :is>`」，实际遗漏降雨命中列表；本次补上后建议后续任务在验收清单里加入「全仓插值扫组件」一项。
2. 管理面板只做了表面层次收敛，未重排信息架构；若仍需更彻底 redesign，按新 L2/L3 任务提出。
3. 未做浏览器实机渲染验证；`vue-tsc` 通过不代表视觉与交互完全符合预期。
4. 工作区存在大量并行 / 前序改动与暂存条目，本次一律未触碰；提交顺序由用户决定。

## 零散修补（11:34，L1）
- **问题**：用户中心 `.panel-body` 已有 `padding: 10px 10px` 且是唯一滚动容器；管理面板内部又叠了 `.admin-body` 的 `14px 14px 20px`、`.tabs-nav` 的 `14px` 外边距和第二个 `overflow-y:auto`，导致管理页签左右内边距约 24–38px，其他页签只有 10px。全屏态更明显（22 + 14 + 14 = 50px）。
- **改动**（仅 `AdminControlPanel.vue`）：
  - `.admin-layout`：`height:100%` → `height:auto; min-height:100%`，`overflow:hidden` → `visible`，背景透明；让内容撑开、由宿主滚动。
  - `.admin-body`：去掉 `padding` / 自带背景 / `overflow-y:auto`，改 `padding:0; background:transparent; overflow:visible`。
  - `.tabs-nav`：`margin:14px 14px 0` → `margin:0 0 10px`；`@container ≤440px` 内同步改为 `0 0 8px`。
- **等级**：L1（单文件 CSS 微调，无新文件、无版本变更，仍沿用 V3.7.27）。
- **验证**：`vue-tsc --noEmit` 通过；结构树门禁通过。实机确认管理页签与其他页签左右留白一致、仅出现一条滚动条。

## 零散修补（11:45，L1）
- **问题**：二维图层面板底图触发器 `.preset-label-text` 同时设了 `min-width:0` 与默认 `flex-shrink:1`，在窄按钮里被压成 0 宽；`text-overflow:ellipsis` 写在 flex 容器上也不生效，导致具体底图名称整段消失。
- **改动**（仅 `LayerControlPanel.vue`）：
  - 触发器 `gap:6px→5px`、右内边距 `8px→7px`；按钮补 `:title="currentLayerLabel"` 供省略时悬停查看全称。
  - `.preset-label-text` 改 `flex:1 1 auto; max-width:100%`，删掉容器上的 `text-overflow/white-space`（由子元素负责省略）。
  - `.preset-index` 加 `flex:0 0 auto; font-size:11px`；`.preset-name` 加 `flex:0 1 auto`，保留 ellipsis。
  - 窄屏档触发器 `gap:4px`、左右内边距 `10px→8px`、前缀 `13px→12px`、标签内距 `3px`；≤380px 内边距再收至 `6px`。
- **等级**：L1（单文件布局微调，不升版本，仍为 V3.7.27）。
- **验证**：`vue-tsc --noEmit` 通过；实机确认窄面板下编号 + 底图名称同时可见、过长名称以省略号收尾、箭头与「底图」前缀不被挤压。
- **11:52 / 11:54 追补（同一 L1）**：用户明确要求「不要 padding，尽可能占据 button 内部」。已将 `.custom-select-trigger` 基础态也改为 `padding: 0; gap: 4px; box-sizing: border-box`（窄屏/≤380px 原本已归零并去左右边框），可用宽度全部让给 `.preset-label-text` 的省略号名称。typecheck 通过。
- **11:57 视觉优化（同一 L1）**：按钮仍零内边距，但改用「分段色块 + 徽标」建立层次——触发器去 border 改 `0 0 0 1px` 环状阴影 + 品牌渐变底，hover 加深；窄屏「底图」前缀做 32px 品牌色块（圆角贴左），隐藏冗余分隔线；编号做 20px 圆角徽标；底图名 12px/600 并保留 ellipsis；箭头右侧留 6–8px 并降透明度。typecheck 通过。
