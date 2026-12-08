# 空间分析面板 UI 重构（横向工具轨 + 行内参数 + 底部动作栏）

> **版本归并说明**：按用户「V3.7.30 也并入 V3.7.24」的同一归并口径，本轮不新起修订号，改动并入唯一版本 **V3.7.24**（README 三处版本号保持 V3.7.24，仅更新版本演进表首行摘要与 CHANGELOG V3.7.24 条目）。

## 日期与时间

2026-12-08 17:38

## 任务等级

L2（常规 · 单组件模板 / 样式 / 实例层重构 + i18n 键调整）

## 问题分析

### 核心症状

用户反馈「操作逻辑不太顺，是竖向的」。核对 `SpatialAnalysisPanel.vue` 后确认这是**结构性问题**，不是配色问题：

1. **工具列表竖排 8 行**：每行「32px 彩色图标 + 标题 + 描述」约 56px，列表总高约 450px；参数区在列表**之后**，点完工具要往下滚才能看到参数，面板默认高度下参数区被推到折叠线以下。
2. **参数单列纵排**：每个字段都是「标签在上、控件在下」，四个字段的面板（空间聚合 / 渔网）要再叠 4~5 层。
3. **执行按钮不固定**：每个工具块自带一个按钮，按钮位置随参数多少上下漂移；提交后结果条出现在参数与提示之间，离按钮很远。
4. **重复代码**：`targetLayerId` 下拉在 6 个工具块里各写一遍（6 个原生 `<select>`），BBox 输入在聚合 / 渔网各写一遍且**互不共享**——在聚合里框选好范围，切到渔网又要重新框选。
5. **视觉是旧范式**：工具项 `2px` 描边 + 白底、输入框 `2px` 描边、8 个工具各带一个硬编码色（`#1890ff` / `#52c41a` / `#fa8c16` / `#722ed1` / `#13c2c2` / `#eb2f96` / `#faad14` / `#8b5cf6`）、必填星号 `#e74c3c`、容器 `1px` 描边 + `--panel-shadow`，与已重构的四个面板不在同一套语言里。
6. **宽度偏窄**：220px（移动端 180px），BBox 四宫格输入框只能靠 placeholder 区分，没有可见标签。

### 根本原因

面板按「工具列表 + 手风琴参数」的早期形态写成，每个工具一个 `v-if` 块各自复制字段，既没有共享字段层，也没有把「选工具 / 填参数 / 执行」三段固定成可预期的位置。

### 受影响模块

空间分析面板（OpenLayers 侧浮动面板，宿主 `ControlsPanel.vue` 定位在左侧控件轨右侧）；`spatial.*` 文案中英各若干键；`Scripts/ui-conventions-baseline.json` 两项指标。**`emit('analysis', …)` 的载荷结构与 `emit('close')` 完全不变。**

## 修改内容

1. **工具轨横向化**：8 项竖排列表 → 4×2 横向瓦片（图标在上、短名在下），列表高度 450px → 约 136px；瓦片只放短名（新增 `spatial.toolsShort.*`），全名与说明改在参数区顶部一行显示。
2. **参数行内化**：字段统一为「标签在左（88px）+ 控件在右」的一行一项；长标签（如「目标图层」的点要素约束）用标签下的次级小字承载，不再换行断字。
3. **底部固定动作栏**：8 个执行按钮收敛为 1 个，按当前工具派发（`runActive` / `canRunActive`）；结果条紧贴按钮上方，提交后原地可见；提示条置于最底部。
4. **字段共享**：`targetLayerId` 下拉由 6 处合并为 1 处（原生 `<select>` 7 → 3）；空间聚合与渔网**共用同一份 BBox 与同一个 `ExtentPicker`**，切换工具不必重新框选（8 个 ref → 4 个，4 个回调 → 2 个）。
5. **控件升级**：叠加方式 / 网格类型 / 几何类型三个 `mode-btn` 组改共享 `.panel-tabs` 分段（`role="group"` + `aria-pressed`）；输入框与下拉改共享 `.panel-input` / `.panel-select`；BBox 四宫格补可见标签（最小经度 / 最小纬度 / 最大经度 / 最大纬度）。
6. **视觉令牌化**：8 个工具硬编码色删除，瓦片改「弱底 + 选中品牌渐变图标」；容器去描边、圆角 16px、投影 `--shadow-float`；必填星号改 `--danger`；关闭钮底色改 `color-mix(--text-on-brand …)`；共享 `ExtentPicker` 用 `:deep()` 在面板内对齐（组件本身零改动）。
7. **宽度与自适应**：`220px` → `min(320px, calc(100vw - 80px))`（扣除宿主 `left: 68px` 偏移，窄屏不溢出）；面板自身为容器，`@container` ≤280px 工具轨 4 → 3 列、≤220px 2 列且字段转纵排；`pointer: coarse` 命中区 ≥40px；`prefers-reduced-motion` 关动画。
8. **可达性**：头栏补图标与关闭钮 `aria-label`；工具瓦片补 `aria-pressed`；结果条补 `role="status"`；统一 `:focus-visible` 焦点环。
9. **文案清理**：删除失效键 `convexHullTarget` / `multiRingTarget` / `simplifyTarget` / `voronoiTarget` / `aggregateTarget`（全库检索确认仅本面板使用）；`multiRingDistance` 去掉「，逗号分隔」（格式说明已在 hint 里）；新增 `toolsTitle` / `pickTool` / `pointOnly` / `toolsShort`。

## 修改原因

- 用户明确要求「操作逻辑不顺、是竖向的」→ 改造目标是**把三段操作固定在可预期的位置**：选工具（顶部横轨）→ 填参数（中部行内）→ 执行（底部常驻），任何工具都不需要滚动找按钮。
- 共享字段与共享 BBox 是「顺」的关键：同一次分析里换工具不再丢上下文，也不再重复框选。
- 视觉与已重构的天气 / 路线 / 罗盘 / 建筑 / 顶栏菜单统一到同一套共享原语与令牌，避免第六套私有风格。

## 影响范围

- 空间分析面板模板、样式、实例层；`zh-CN/ui.ts` 与 `en-US/ui.ts` 的 `spatial` 段。
- `Scripts/ui-conventions-baseline.json`：原生 `<select>` 24 → 19、硬编码色值 1046 → 1037（另两项 `z-index` 90 → 89、内联 `<svg>` 70 → 66 为并行会话改动，本次 `--update` 一并收紧到当前值）。
- 无后端、无部署面、无配置 key 变更；宿主 `ControlsPanel.vue` 未改（`.spatial-panel` 类名与 `analysis` / `close` 事件契约保持不变）。

## 解决方案

```mermaid
flowchart LR
    A["8 行竖排工具列表<br/>约 450px"] --> B["4×2 横向工具轨<br/>约 136px"]
    C["每工具一块参数<br/>标签在上控件在下"] --> D["行内字段<br/>标签左 88px + 控件右"]
    E["8 个执行按钮<br/>位置随参数漂移"] --> F["底部固定动作栏<br/>1 个按钮 + 结果条"]
    G["6 份目标图层下拉<br/>2 份互不共享的 BBox"] --> H["1 份下拉 + 1 份 BBox<br/>聚合 / 渔网共用"]
    B --> R["空间分析面板 V3.7.24"]
    D --> R
    F --> R
    H --> R
```

选型理由：横向工具轨而非下拉选择器，是因为 8 个工具需要一眼可见、一次点击可达；参数行内化而非继续纵排，是为了让最复杂的聚合 / 渔网在 320px 下一屏放下；执行按钮固定底部而非跟随参数，是为了让「提交」这一最高频动作位置恒定。

## 性能指标

未实测（纯模板与样式重构，无性能相关改动）。

## 测试方案

### Agent 已执行

- `vue-tsc --noEmit -p frontend/tsconfig.json`：**0 错误**。
- `eslint`（`SpatialAnalysisPanel.vue` / `.ts` / `zh-CN/ui.ts` / `en-US/ui.ts`）：**0 problem**。
- `python Scripts/CheckVueParadigm.py`：75/75 全部通过。
- `python Scripts/CheckStructureTree.py`：791 文档条目 / 791 磁盘文件 / 漏登记 0 / 幽灵条目 0。
- `python Scripts/CheckConfigRegistry.py`：B1–B4 / F1–F3 全部通过。
- `python Scripts/CheckUiConventions.py`：通过，并 `--update` 收紧基线（`z-index` 89 / 原生 `<select>` 19 / 内联 `<svg>` 66 / 硬编码色值 1037）。
- **离线 SSR 预览核验**（真实模板 + 真实 scoped CSS + 真实 `theme.css` / `toc-theme.css` / `tool-panel-theme.css` + 真实 `@lucide/vue` 图标 + 真实 `ExtentPicker` 模板）：11 个状态（未选工具 / 缓冲区 / 叠加 / 凸包 / 泰森 / 聚合 / 多环 / 简化 / 渔网 / 成功 / 错误）× 3 档宽度（340 / 270 / 200）全部出图核验；改造前后并排对比图确认参数区从「折叠线以下」回到首屏。
- 失效 i18n 键全库检索：删除后零引用。
- 平台红线（§11.2）：本轮仅前端模板 / 样式 / 文案，无后端与部署面改动，未触发扫描条件。

### 待用户实机验证

1. 打开空间分析面板：工具轨 4×2、点选工具后参数出现在正下方、底部「执行分析」按钮常驻。
2. 八个工具逐一执行：缓冲区 / 叠加（交集·并集·差集）/ 凸包 / 泰森 / 聚合 / 多环 / 简化 / 渔网，结果图层照旧加入图层树，结果条在按钮上方显示 4 秒。
3. 叠加分析选同一图层 → 仍应报「图层 A 和图层 B 不能相同」且不提交。
4. 空间聚合框选范围后切到渔网：四至范围应保留、无需重新框选（本次新增的共享行为）。
5. 渔网「创建渔网中心点」勾选后执行，结果应含中心点。
6. 多环缓冲区输入 `100, 300, 500` → 提交 3 环；输入非法值时按钮应保持禁用。
7. 英文界面：瓦片短名（Buffer / Overlay / Hull / Voronoi / Aggregate / Rings / Simplify / Fishnet）与「Point features only」显示正确。
8. 窄屏（视口 < 400px）面板不溢出左侧控件轨；触屏设备上按钮命中区 ≥40px。

## 变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/ol/components/SpatialAnalysisPanel.vue` | 模板重写（工具轨 / 当前工具说明 / 行内参数 / 共享目标图层与 BBox / 底部动作栏）+ 样式重写（令牌化、共享 `panel-*` 原语、容器查询、触屏档、动效降级） |
| `frontend/src/domains/ol/components/SpatialAnalysisPanel.ts` | 工具列表加 `short`、去 `color`；新增 `activeToolMeta` / `needsTargetLayer` / `needsBbox` / `pointOnly` / `canRunActive` / `runActive`；BBox 状态与回调合并（`fillBbox` / `clearBbox`）；新增 `Shapes` / `MousePointerClick` 图标 |
| `frontend/src/locales/zh-CN/ui.ts` | `spatial` 段：新增 `toolsTitle` / `pickTool` / `pointOnly` / `toolsShort`；删除 5 个失效键；`multiRingDistance` 与 `multiRingHint` 文案微调 |
| `frontend/src/locales/en-US/ui.ts` | 同上（英文对应） |
| `Scripts/ui-conventions-baseline.json` | 四项指标收紧到当前值（`select` 19 / `hardcoded_hex` 1037 / `z_index` 89 / `inline_svg` 66） |
| `README.md` | 版本演进表首行摘要补「空间分析」（版本号三处保持 V3.7.24） |
| `Docs/Guide/CHANGELOG.md` | V3.7.24 条目新增「空间分析面板 UI 重构」一节并补日志链接 |

## 遗留与风险

1. **版本号未递增**：沿用用户归并口径并入 V3.7.24。若需要独立修订号，只需改 README 三处与 CHANGELOG 顶部。
2. **BBox 共享是行为变更**：此前聚合与渔网的四至范围互不相通；现在共用一份（切工具不丢范围）。对「希望两个工具各用各的范围」的场景需先点「清除」再框选。
3. **初始态仍需先选工具**：未选工具时参数区显示「选择上方工具开始分析」，未默认选中缓冲区（保持既有行为）；若希望少一次点击可改为默认选中首项。
4. **原生 `<select>` 保留 3 个**：图层下拉选项数量动态，不适合改分段控件；已从 7 个降到 3 个。
5. **触屏档未做真机验证**：只做了样式层落实，按规范需真机复验。
6. **宿主定位未改**：`ControlsPanel.vue` 仍以 `left: 68px; top: 80px` 定位面板，面板变宽后占地图面积增大（220 → 320px），如需更窄可调该处或面板宽度变量。
