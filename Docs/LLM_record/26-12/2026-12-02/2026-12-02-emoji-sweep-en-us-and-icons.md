# 2026-12-02 · 全站 emoji 图标化收尾（en-US + 硬编码 + 天气图标）

## 日期与时间

2026-12-02 11:20

## 任务等级

L2（跨 5 个 en-US locale 命名空间 + 9 个消费组件 + 天气图标模型改造 + 后端邮件模板）

## 问题分析

**核心症状**：V3.7.24 只清理了 `zh-CN` 语言包，用户复查后指出「还有一堆英文的，或者类似的问题」。实测全仓仍有 4 类 emoji 残留：

| 类别 | 位置 | 数量 |
|---|---|---|
| en-US 文案 | `locales/en-US/{admin,cesium-basic,misc,search-shell,ui}.ts` | 28 处 |
| 硬编码 UI 字符串 | 聊天状态/提示、Agent 配置提示、Cesium 状态文案、路线错误行 | 12 处 |
| 模板符号当图标 | 罗盘面板 `✕ ⬛ ✦`、框选成功 `✓`、TOC 扫描 `⏳`、属性表列头 `✓` | 8 处 |
| 天气图标 | `weatherUtils` 映射表 18 项 + 降雨聚焦 3 项 + 卡片默认值 2 项 | 23 项 |
| 后端邮件模板 | `email_service.py` 标题 `🌍`、有效期提示 `⏰` | 2 处 |

**根本原因**：emoji 被当作「零成本图标」直接写进字符串，导致 ① 无法随 `currentColor` 适配主题；② 跨平台字形不一致（Windows / macOS / 移动端）；③ 无法用 `:size` / `:stroke-width` 精确控制。天气图标更进一步，把 emoji 写进了 i18n 插值（`'当前实况：{icon} {text}'`），字符串与图标耦合。

## 修改内容

### 一、en-US 文案（28 处，镜像 V3.7.24 的 zh-CN 处置）

去掉装饰性 emoji 前缀/内联，保留箭头、省略号等非 emoji 符号。API 密钥面板等消费点的图标由组件侧渲染（V3.7.24 已补），因此文案只需去 emoji 即可自动获得图标。

### 二、硬编码 UI 字符串（12 处）

- `ChatPanelContent.ts`：工具编排完成提示 `✅`、重复调用中止 `⚠️`、步数上限 `⚠️` → 纯文本。
- `useChatSession.ts`：Markdown 导出把 `✅/❌/⏳` 状态符改为「成功/失败/进行中」文字，`🙋 用户 / 🤖 AI 助手` → `用户 / AI 助手`（导出文档内不引入图标组件）。
- `personalConfig.ts`：模型加载提示 `✅/❌` → 纯文本。
- `routing.ts`：`请在 ⚙️ 配置中填写` → `请在配置中填写`。
- `analysis/index.ts`：状态文案引用 lil-gui 按钮名，去掉 `📍📦✍️` 与新标签保持一致。
- `routeFlyModule.ts`：错误行分隔符 `｜⚠` → `｜`。

### 三、模板符号 → Lucide（8 处）

| 位置 | 原符号 | 替换 |
|---|---|---|
| `PalaceExplanationPanel` 关闭钮 | `✕` | `X` (16) |
| `PalaceExplanationPanel` 暗色释义节头 | `⬛` | `Moon` (14) |
| `PalaceExplanationPanel` 追问 / 提示 | `✦ ✦` | `Sparkles` (13 / 14) |
| `ExtentPicker` / `CesiumExtentPicker` 成功提示 | `✓` | `CircleCheck` (12)，容器补 `inline-flex + gap:4px` |
| `TOCPanel` 扫描态 | `⏳` | `Loader2` (14) + `.spin` 旋转（新增 `toc-spin` keyframes） |
| `AttributeTable` 列头 | `✓` | `Check` (12)，`.ch-wrap` 改 flex 居中 |

### 四、天气图标：string → Component

- `weatherUtils.ts`：`WEATHER_ICON_MAP` 由 `Record<string,string>` 改为 `Record<string, Component>`（18 项映射到 `Sun / CloudSun / Cloud / CloudSunRain / CloudLightning / CloudRain / CloudRainWind / CloudSnow / Snowflake / CloudFog / Haze / Wind / Tornado`），新增 `DEFAULT_WEATHER_ICON`、`RAIN_FOCUS_ICONS` 三态图标；`resolveWeatherIcon` 返回组件。
- `useWeatherData.ts`：降雨聚焦三态图标改用 `RAIN_FOCUS_ICONS`；`liveCurrent` 文案不再插值图标。
- `WeatherLiveCards.ts`：`weatherIcon` prop 由 `String` 改 `Object as PropType<Component>`，默认 `DEFAULT_WEATHER_ICON`。
- 渲染点：`WeatherLiveCards.vue` 主图标（26px，品牌色）/ 降雨聚焦（22px）；`WeatherForecastTable.vue` 三处（14px）并新增 `.weather-cell` 行内对齐样式。
- locale：`weather.liveCurrent` 中英双语去掉 `{icon}` 占位（`当前实况：{text}` / `Live now: {text}`）。

### 五、后端邮件模板（2 处）

`email_service.py` 标题去掉 `🌍`、有效期提示去掉 `⏰`——邮件客户端对 emoji 的字体回退差异最大，属规范重点场景。

## 保留项（不改）

- **注释内 emoji**（`⚠️` / `🔴` / `👈`）：不参与渲染，改动只增 diff 噪音。
- **八卦卦象字符** `☷ ☳ ☲ ☱ ☰ ☴ ☵ ☶`：罗盘领域数据（先天/后天卦符号），非装饰图标。
- **非 emoji 符号**：箭头 `→`、勾选符 `✓/✘`、掩码点等，按 V3.7.24 口径保留。
- **后端 CLI 脚本**：`backend/scripts/*`、`Scripts/Check*.py` 的 `✅/❌/🔄` 已顺手清理；`✔/✘` 属文字符号保留。

## 影响范围

纯展示层与文案层，无接口、无数据结构、无配置项变更。天气图标类型变更仅在 `common/weather` 内部闭环（3 个消费组件 + 1 个工具函数），对外 props 由 `WeatherChartPanel` 透传，签名不变。

## 测试方案

| Agent 已执行 | 待用户实机验证 |
|---|---|
| 全仓 emoji 扫描：`frontend/src` 非注释命中 0（罗盘卦象除外）、`locales` 命中 0 | 天气面板实况卡片与 7 日预报表格图标显示、颜色随主题 |
| `eslint` 改动文件 0 error | 罗盘宫位释义面板关闭钮 / 暗色节头 / 追问按钮 |
| `vue-tsc --noEmit` 0 error | 框选成功提示、TOC 扫描态旋转、属性表列头 |
| `vite build` 通过（17.8s） | 英文界面抽查 API 密钥面板、聊天提示、天气文案 |

## 变更文件清单

文案层：`locales/en-US/{admin,cesium-basic,misc,search-shell,ui}.ts`、`locales/{zh-CN,en-US}/misc.ts`（`liveCurrent`）

组件层：`PalaceExplanationPanel.{ts,vue}`、`ExtentPicker.{ts,vue}`、`CesiumExtentPicker.{ts,vue}`、`TOCPanel.{ts,vue}`、`AttributeTable.{ts,vue}`、`WeatherLiveCards.{ts,vue}`、`WeatherForecastTable.vue`

逻辑层：`weatherUtils.ts`、`useWeatherData.ts`、`ChatPanelContent.ts`、`useChatSession.ts`、`personalConfig.ts`、`routing.ts`、`analysis/index.ts`、`routeFlyModule.ts`

后端：`api/auth/email_service.py`、`scripts/fetch_wayback_layers.{js,py}`、`Scripts/CheckConfigRegistry.py`

## 遗留与风险

- 天气图标由彩色 emoji 改为单色线性图标，信息密度下降但风格统一；如需更丰富的天气插画，建议后续引入专用 SVG 图标集而非回到 emoji。
- 未执行 git 写操作；版本号与 CHANGELOG/README 已按 V3.7.26 同步。
