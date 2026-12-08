# 风水罗盘控制面板 UI 重构：四分区表面 + 主题色板直选

> **版本归并说明**：本日志所属改动与同批其余迭代（内部号 V3.7.24–V3.7.31 共 8 个）一并归并为唯一版本 **V3.7.24**，详见 [CHANGELOG](../../../Guide/CHANGELOG.md)。日志内容按当时实施过程记录，不回溯改写；文中出现的 V3.7.25–V3.7.31 均为归并前的内部迭代号。

- **日期与时间**：2026-12-08 16:45
- **任务等级**：L2
- **版本**：V3.7.29

> **版本号说明**：本次取 **V3.7.29**。上一轮（路线规划面板）取 V3.7.27；并行会话已在 16:39 落地 V3.7.28（天气看板地图取点查询，README 三处与 CHANGELOG 顶部均已占用）。按 `Force_command.md` §5「撞车顺延」，本次顺延到 V3.7.29。

---

## 一、问题分析

### 1.1 核心症状

用户诉求原文：**「再帮我优化风水罗盘的 UI 组织和视觉」**（延续 V3.7.25 天气看板 / V3.7.27 路线规划面板的同一类诉求）。

读代码（V3.7.24「工具面板 UI 对齐」之后的版本）并用离线预览复现后，把「组织和视觉」落到具体位置：

| # | 位置 | 现状 | 后果 |
|---|---|---|---|
| 1 | 整体结构 | 头栏之下一个 `.panel-card`（白底 + 1px 品牌描边）里平铺 10 个控件块：3 个开关 → 显示模式分段 → 主题下拉 → 半径 → 透明度 → HUD 尺寸 → 渐变基色 → 经纬度输入条 → GPS → 状态胶囊 | 无分组、无层级，所有控件同一权重；「开关 / 外观 / 位置」三类语义混在一张卡里 |
| 2 | 主题选择 | 私有 `.join-bar` + 原生 `<select>`（共享 CSS 已把该形态归到 `.panel-inline` / `.panel-select`） | 5 个主题要先点开才看得到；罗盘主题是纯视觉属性，用下拉选「古朱砂 / 暗金 / 翡翠境」无法预览 |
| 3 | 状态信息 | 传感器权限 / 配置加载 / 配置错误三枚胶囊统一堆在卡片最底部 | 状态与主体分离：传感器权限属于「硬件朝向同步」开关，配置加载 / 错误属于主题；出错时要回扫整张卡 |
| 4 | 配色 | 硬编码 `rgba(255,255,255,0.82/0.95/0.72)`、`#ffffff`、焦点环 `rgba(60,165,101,0.14)`，以及五枚状态胶囊各自的 `rgba(35,129,67 / 220,80,80 / 150,150,150 / 255,193,7 / 45,140,255)` | 换肤（`theme.css` 的 blue 档）时这些颜色不跟随；`CheckUiConventions` 硬编码十六进制棘轮 |
| 5 | 文案 | 分段选项写「Mode 1: 地理实体（Vector）」「Mode 2: 设备 HUD（固定屏幕）」 | 侧栏 20% 档（≈288px）下两个选项各不足 110px，文字折行；编号与括号是开发者视角 |
| 6 | 坐标定位 | 经 / 纬度只有 `aria-label` 无可见标签；「应用坐标」塞在输入条尾部，GPS 是整行宽的独立胶囊 | 数值含义靠猜；主次动作层级不清 |
| 7 | 自适应 | `.compass-panel` 只有 `height: 100%; overflow-y: auto`，无 `overscroll-behavior` / `scrollbar-gutter` / 容器查询 | 侧栏拖到 20% 时无窄档适配；滚动条出现时内容宽度跳变 |

### 1.2 根本原因

**结构性而非色值性**（与 V3.7.25 / V3.7.27 同一类）：

1. 层次靠常驻描边 + 单一白卡建立，没有按任务语义分区。
2. 主题这一纯视觉属性被当成普通下拉处理，状态信息没有归位到它的主体。
3. 强调色按控件各自定义，没有回到共享令牌。
4. 布局没有以「侧栏宽度由 `sidePanelRatio` 决定、可拖拽 20%–70%」为前提。

补色值、调圆角、压间距都无法解决，必须重排信息架构 + 换层次手法。

### 1.3 受影响模块

- `domains/common/compass/components/CompassControlPanel.vue`（模板 + 样式）
- `domains/common/compass/components/CompassControlPanel.ts`（实例层）
- `locales/zh-CN/misc.ts`、`locales/en-US/misc.ts`（`compass.*` 文案）
- `Scripts/ui-conventions-baseline.json`（棘轮基线收紧）

**不涉及**：`useCompassStore.ts`、`services/CompassManager.ts`、地图渲染链路、URL 参数、主题配置数据；地图上的宫位释义浮层 `PalaceExplanationPanel` 本轮未动。

### 1.4 候选方案对比

| 方案 | 说明 | 评价 |
|---|---|---|
| A. 只调色值 / 圆角 / 间距 | 保留全部 DOM 结构 | ❌ 不解决「10 块平铺无分组」与状态错位 |
| B. 按控件类型分组（开关一组、滑杆一组、输入一组） | 机械分组 | ❌ 仍无任务语义，主题与位置仍混在一起 |
| **C. 按任务语义分四区 + 共享表面原语 + 容器查询 + 主题色板直选** | 显示 / 主题 / 尺寸与外观 / 位置四块 `.panel-surface`；主题改色板按钮；状态归位 | ✅ **选定**。与 V3.7.25 / V3.7.27 同一套手法，store 契约零改动 |
| D. 主题用 `svg/themes/images/*.png` 做缩略图 | 复用仓库现有 4 张预览图 | ❌ 实测这 4 张图早于主题改色（`jade-realm` 现在的边框色是 `#0B3B2E` 翡翠绿，`theme-crice.png` 仍是黑底蓝点），且第 5 个主题 `minimalist` 没有图；用过期图片做选择依据会误导。改为从各主题 `line` 配置实时取色画迷你盘面 |

---

## 二、修改内容

### 2.1 协同关系

```mermaid
flowchart TD
    A[CompassControlPanel.vue<br/>模板 + 样式重排] --> S1[① 显示<br/>总开关 / 模式分段 / 硬件朝向]
    A --> S2[② 主题<br/>色板直选 + 加载态 + 配置错误]
    A --> S3[③ 尺寸与外观<br/>半径 / 透明度 / HUD 尺寸 / 渐变基色]
    A --> S4[④ 位置<br/>地图点选 / 经纬度 / 应用坐标 / GPS]
    B[CompassControlPanel.ts<br/>themeChoices + handleThemePick] --> S2
    B -.读取.-> T[svg/themes/index.ts<br/>各主题 line 配置]
    B -.读取.-> U[url-state/compassThemeCode.ts<br/>cid → 主题序号]
    C[locales zh-CN / en-US misc.ts<br/>分区标题 + 短标签 + 点选提示] --> A
    D[Scripts/ui-conventions-baseline.json<br/>select 26→25 · hex 1056→1049] -.门禁.-> A
```

### 2.2 主面板（`CompassControlPanel.vue`）

**信息架构**（自上而下）：

1. 头栏：沿用共享 `.panel-header-bar`，未改。
2. **① 显示**：总开关「启用罗盘」→ 显示模式分段（地理实体 / 设备 HUD）→ 「硬件朝向同步」开关 + 权限说明行。
3. **② 主题**：5 枚色板按钮（迷你盘面 + 名称）→ 标题右侧加载态 → 下方配置错误条。
4. **③ 尺寸与外观**：地理半径（数字胶囊 + 滑杆）→ 透明度 → HUD 尺寸（仅 HUD 模式）→ 渐变背景基色。
5. **④ 位置**：地图点选定位开关（点选中显示操作提示）→ 经度 / 纬度双列输入 → 「应用坐标」+「GPS」并排。

**层次手法**：

- `.panel-card` 外壳 → 4 个共享 `.panel-surface`（去描边 + `--shadow-float` + 16px 圆角），小节标题用 `.panel-surface-title` + 6px 品牌圆点。
- 面板底色改为自上而下极淡品牌晕染（`rgba(var(--brand-primary-rgb), 0.07)` → `0.025`）叠 `var(--bg-primary)`。
- 未启用分区整体降透明度（`.is-off`），并覆盖共享的 `:disabled` 逐控件透明度，避免二次变淡；总开关所在分区只淡下半部。
- 状态归位：传感器权限 → 开关下方说明行（6px 语义色点 + 文字）；配置加载 → 主题标题右侧；配置错误 → 主题区下方共享 `.panel-error`。

**控件改造**：

- 主题原生 `<select>` → 色板按钮组（`role="group"` + `aria-pressed`）：迷你盘面底色 = `line.borderColor`、内环 = `line.scaleColor`、指针 = `line.scaleHighlightColor`；选中态为内嵌 1.5px 品牌环 + 淡底；加载中整组禁用并显示旋转的 `LoaderCircle`。
- 私有 `.join-bar`（主题 / 坐标两处）全部删除；坐标改带可见标签的双列 `.panel-input`。
- 「应用坐标」/「GPS」改共享 `.panel-btn`（primary / ghost）等宽并排。
- 模式分段文案缩短并补图标（`Map` / `Smartphone`）。
- 滑杆补 `:focus-visible` 焦点环（原先 `outline: none` 导致键盘焦点不可见）。
- 渐变基色由「描边卡片」改为「标签 + HEX + 28px 色块」单行。

**自适应 / 触屏 / 动效**：

- `container-type: inline-size` + `container-name: compass-panel`；`@container compass-panel (max-width: 370px)` 时主题色板由 5 列改 3 列。
- `overscroll-behavior: contain` + `scrollbar-gutter: stable`。
- `@media (pointer: coarse)`：开关 44×26、开关行 / 色板 / 按钮命中区 ≥40px、滑杆拇指放大。
- `prefers-reduced-motion: reduce` 关闭过渡与旋转动画。

### 2.3 实例层（`CompassControlPanel.ts`）

- 新增 `themeChoices` computed：按 `getCompassThemeIndex(cid)` 取 `svg/themes` 中对应主题的 `line` 配置，输出 `{ cid, name, swatch: { bg, ring, mark } }`（缺省回退到 CSS 变量，不引入硬编码色值）。
- `handleThemeChange(event)` → `handleThemePick(cid)`：色板点击直接传 cid；重复点当前主题不触发重载。
- 图标注册：新增 `Map as MapIcon`、`Smartphone`、`LoaderCircle`、`CircleAlert`；移除不再使用的 `Palette`、`MapPin`。

### 2.4 文案（`locales/zh-CN/misc.ts`、`locales/en-US/misc.ts`）

- `modeVector` / `modeHud` 缩短为「地理实体」「设备 HUD」；原长文案移入新键 `modeVectorTip` / `modeHudTip`，作为分段的 `title`。
- `theme` 去掉「（cid）」，`radius` 去掉与输入胶囊重复的「(km)」。
- 新增 `sectionDisplay` / `sectionAppearance` / `sectionPosition` / `placementHint`，中英同步。

### 2.5 门禁基线（`Scripts/ui-conventions-baseline.json`）

- 原生 `<select>` 26 → 25，硬编码十六进制 1056 → 1049。

---

## 三、修改原因

用户明确要求优化罗盘面板的「UI 组织和视觉」，且上一轮路线规划面板的同一套手法（共享表面 + 窄侧栏优先 + 容器查询 + 令牌化）已获认可；本次沿用，避免同一侧栏里出现两套面板语言。

## 四、影响范围

仅罗盘侧栏面板的模板 / 样式 / 实例层与两语言文案；不改 `useCompassStore`、地图渲染、URL 参数、主题配置数据，交互契约（props / emits / store 方法）零改动。

## 五、性能指标

未实测。主题色板为纯 CSS 图形（边框 + 两个伪元素），未引入图片资源、未新增网络请求。

## 六、测试方案

### Agent 已执行

- `vue-tsc --noEmit`：全量 0 报错。
- `eslint`（本轮 4 个文件）：0 problem。
- `python Scripts/CheckVueParadigm.py`：75 个组件全部通过。
- `python Scripts/CheckStructureTree.py`：文档 791 · 磁盘 791 · 漏登记 0 · 幽灵 0。
- `python Scripts/CheckConfigRegistry.py`：全部通过。
- `python Scripts/CheckUiConventions.py`：原生 `<select>` 26 → 25、硬编码十六进制 1056 → 1049（基线已同步收紧）；唯一失败项 `z-index` 魔数 91 > 90 位于并行会话在改的 `app/HomeView.vue`，本轮未触碰。
- 离线预览：抽取真实 `<template>` + `<style scoped>` + 真实 `theme.css` / `toc-theme.css` / `tool-panel-theme.css`，用 Vue SSR 渲染 5 个状态（矢量默认 / 地图点选中 / HUD 加载中 / HUD 配置错误 / 未启用），无头 Chrome 在 270 / 430 / 580 / 900 四档宽度截图逐片核验。
- 平台红线自查：本轮 5 个文件零命中。

### 待用户实机验证

1. 打开侧栏「风水罗盘」→ 启用罗盘：确认四分区（显示 / 主题 / 尺寸与外观 / 位置）顺序与开关行为同改造前一致。
2. 主题区点选 5 枚色板：盘面配色与色板一致；加载中色板置灰且标题右侧显示「配置加载中…」；配置错误时主题区下方出现红色错误条。
3. 拖动侧栏到 20%（≈288px）与 70%：主题色板在 3 列 / 5 列间切换，坐标输入与两个按钮不溢出；HUD 模式下「HUD 尺寸」出现、「地图点选定位」置灰。
4. 键盘 Tab 走一遍：开关、分段、色板、滑杆、输入框、按钮均有可见焦点环。
5. 触屏设备：开关 / 色板 / 按钮命中区 ≥40px。
6. 关闭总开关：显示区下半、尺寸与外观、位置三区整体变淡且不可操作；主题区仍可选（与改造前下拉可用一致）。

## 七、变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/common/compass/components/CompassControlPanel.vue` | 模板重排为四个表面分区 + 样式重写（令牌化 / 容器查询 / 触屏档 / 动效降级） |
| `frontend/src/domains/common/compass/components/CompassControlPanel.ts` | 新增 `themeChoices` + `handleThemePick`，图标注册调整 |
| `frontend/src/locales/zh-CN/misc.ts` | `compass.*` 短标签 + 新增分区标题 / 点选提示 / 提示键 |
| `frontend/src/locales/en-US/misc.ts` | 同上，英文同步 |
| `Scripts/ui-conventions-baseline.json` | `select` 26 → 25、`hardcoded_hex` 1056 → 1049 |
| `README.md` | 三处版本号 → V3.7.29 |
| `Docs/Guide/CHANGELOG.md` | 顶部追加 V3.7.29 条目 |

## 八、遗留与风险

- 半径滑杆仍是 100 m – 20,000 km 线性刻度，常用 1–50 km 落在最左端 0.3% 以内，「滑杆精调」实际只能靠数字胶囊。这是既有交互缺陷（改对数刻度会改变 `handleRadiusInput` 语义与 URL 状态回写），本轮未动，建议单独记 TODO。
- `svg/themes/images/*.png` 4 张主题预览图已过期且无任何代码引用（`info.preview` 字段同样无人读），本轮未使用也未清理。
- 地图上的宫位释义浮层 `PalaceExplanationPanel`（SCSS 风水金深色语言）不在本轮范围；若要与侧栏统一，需先定「是否放弃风水金语言」这一产品决策。
- 上一轮（路线规划）失去引用的 6 个 i18n 键仍未删；README「版本演进」表仍跳过 V3.7.25 / V3.7.26。
