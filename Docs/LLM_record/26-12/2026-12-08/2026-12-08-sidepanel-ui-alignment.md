# 工具面板 UI 对齐（SidePanel 四面板 + 建筑抓取标准源）

> **版本归并说明**：本日志所属改动与同批其余迭代（内部号 V3.7.24–V3.7.31 共 8 个）一并归并为唯一版本 **V3.7.24**，详见 [CHANGELOG](../../../Guide/CHANGELOG.md)。日志内容按当时实施过程记录，不回溯改写；文中出现的 V3.7.25–V3.7.31 均为归并前的内部迭代号。

## 日期与时间
2026-12-08 15:18–15:40

## 任务等级
L3（跨模块 UI 重构）— 方案已获用户批准（15:25 明确答复三点确认）

## 问题分析

**核心症状**：用户反馈 `floating-menu / tools-menu` 下的风水罗盘、公交规划、驾车规划、天气看板"偏移严重，已脱离整体设计"，要求对齐到建筑抓取面板。

**根本原因**：结构性偏移，非色值问题。四个面板历史由不同会话独立实现，共享同一视觉意图但用了四套私有骨架：

| 维度 | 建筑抓取（标准） | 罗盘 | 公交/驾车 | 天气 |
|---|---|---|---|---|
| 头栏 | `.txb-header` 整条渐变横幅 | `.panel-header` 白底 + 34px 方章 | `.panel-head` 白底 + 36px 方章 | `.weather-toolbar` 白底 + 34px 方章 |
| 标题 | 13px/700/白 | 16px/700/深绿 | 17px/700/accent | 17px/400/深绿 |
| 关闭 | `.txb-close` 24px 圆形 | 文字「返回」 | 30px 钮 | 无 |
| 容器 | `.txb-body` 白卡 + 1px 品牌淡边 | 无 | 无 | 无 |
| `--toc-*` 引用 | 22 | 4 | 8 | 5 |
| 硬编码色 | 5（多为白） | 9 | 5 | 3 |

补色值无法解决"渐变横幅 vs 白底方章"的结构差异，必须重构模板骨架。

**受影响模块**：`domains/common/data-import`、`domains/common/compass`、`domains/ol/routing`、`domains/common/weather`、`domains/common/shell`、`assets/`、`locales/{zh-CN,en-US}`。

## 修改内容

1. **新增 `assets/tool-panel-theme.css`**：从建筑抓取提炼 `panel-*` 共享骨架（头栏 / 白卡 / 分段控件 / 字段栅格 / 行内输入条 / 按钮三态 / 进度 / 状态），全部走既有令牌；`App.vue` 引入。
2. **建筑抓取迁移**：777 → 528 行，骨架类改 `panel-*`，视觉零变化；保留特有类。
3. **罗盘迁移**：头栏统一 + 关闭钮；`seg/seg-btn` → `panel-tabs/panel-tab`；`field-block` → `panel-field`；9 处硬编码色清零；保留特有控件。
4. **公交/驾车迁移**：头栏统一；移除私有渐变背景；保留 `--accent-*` 模式语义；硬编码色改令牌；副标题改 i18n 键（中英补齐 `busSubtitle` / `driveSubtitle`）。
5. **天气迁移 + close 契约**：头栏统一，refresh 降为次级动作；`emits: []` → `['close']`；`SidePanel.vue` 接线 `@close="$emit('switch-tab','info')"`。

## 修改原因

- 用户明确要求以建筑抓取为 UI/接口/设计标准对齐其余四面板。
- 四份重复 CSS 会必然漂移，违反 `dev-conventions.md` SSOT 第 4 条；提取共享骨架是唯一可持续方案。
- 天气面板无 close 事件是真实接口缺口（其余三家均有）。

## 影响范围

前端 UI 层（工具面板视觉与面板↔宿主事件契约）、i18n 语言包（新增 2 键 × 2 语言）、结构树文档。不涉及后端 / 部署面 / 配置 key / 数据库。

## 解决方案

**方案对比**：A 复制 `txb-*` CSS 四份（必然漂移，违反 SSOT，否决）· B 提取共享骨架 + 五面板共同消费（**选定**）· C 只换色值（解决不了结构偏移，否决）。

**接口边界**：统一面板↔宿主的 `emits: ['close']`；业务能力接口不强行抽象——公交路线回调与建筑 Cesium viewer 无语义对应关系。

**关键修复**：类型检查发现罗盘 `.ts` 的 `components` 注册块残留 `ArrowLeft`（模板已改 `X`），已修正；发现路由副标题引用了不存在的 i18n 键，已补进中英语言包。

## 性能指标
未实测（UI 重构，无性能相关指标；新增共享 CSS 约 6KB 源码，替代四份重复样式，净减少）。

## 测试方案

**Agent 已执行**：
- `npx vue-tsc --noEmit` → 0 错误
- `python Scripts/CheckVueParadigm.py frontend/src` → 75/75 通过
- `python Scripts/CheckDomainDeps.py frontend/src` → 四向 0 违规
- `python Scripts/CheckConfigRegistry.py` → 全部通过
- `python Scripts/CheckStructureTree.py` → 791/791 通过（补录 `tool-panel-theme.css` 后）
- 静态核验：四面板 div 标签平衡、共享类覆盖（每家 1 个 `panel-shell` + `panel-header-bar` + `panel-header-close`）、硬编码色清零（除语义白与高德 tab 绿）、图标 import 与模板符号一致

**待用户实机验证**：
1. 五个面板头栏 / 白卡 / 字段区视觉对齐，绿蓝双主题下均一致
2. 建筑抓取视觉零回归（改造前后对比）
3. 天气关闭按钮回到热点新闻 tab
4. 公交绿 / 驾车蓝模式色在结果卡片上仍生效
5. 触屏（`pointer: coarse`）下头栏关闭钮与字段 ≥40px

## 变更文件清单

| 路径 | 说明 |
|---|---|
| `frontend/src/assets/tool-panel-theme.css` | 新增：工具面板共享骨架 |
| `frontend/src/App.vue` | 引入共享 CSS（顺序在 theme / toc 之后） |
| `frontend/src/domains/common/data-import/components/BuildingFetchPanel.vue` | 迁移为共享骨架消费方（777→528 行） |
| `frontend/src/domains/common/compass/components/CompassControlPanel.vue` | 头栏 / 字段 / 色彩迁移 |
| `frontend/src/domains/common/compass/components/CompassControlPanel.ts` | 图标 `ArrowLeft` → `X` |
| `frontend/src/domains/ol/routing/components/RoutePlannerPanel.vue` | 头栏 / 背景 / 字段迁移 |
| `frontend/src/domains/common/weather/components/WeatherChartPanel.vue` | 头栏迁移 + 关闭按钮 |
| `frontend/src/domains/common/weather/components/WeatherChartPanel.ts` | 补 `X` 图标与 `close` emit |
| `frontend/src/domains/common/shell/SidePanel.vue` | 天气面板 close 接线 |
| `frontend/src/locales/zh-CN/misc.ts` | 新增 `routing.busSubtitle` / `driveSubtitle` |
| `frontend/src/locales/en-US/misc.ts` | 同上（英文） |
| `Docs/Guide/frontend-structure.md` | 补录新增 CSS |
| `README.md` | 三处版本号 V3.7.26 → V3.7.27 |
| `Docs/Guide/CHANGELOG.md` | 追加 V3.7.27 条目 |
| `Docs/TODO/2026-12-08-sidepanel-ui-alignment-plan.md` | 本任务 L3 方案文档 |

## 遗留与风险

- **未实机验证**：沙盒无法跑 Vite 开发服务器（且 chrome-devtools MCP 被外部实例占用），视觉对齐与触屏表现需用户在本地确认。类型 / 门禁 / 结构层面已全绿。
- **罗盘 `.join-bar` 保留私有实现**：其"一体式输入条"（focus-within 光晕 + lead 图标 + sep 分隔 + go 按钮）语义不同于共享 `panel-inline` 的简单行内布局，强行统一会破坏交互反馈，故保留。
- **天气 refresh 与 close 并置**：头栏右侧两个按钮，触屏下均为 40px；窄屏（<360px）下可能换行，需实机确认。
- 未执行任何 Git 写操作，版本控制决策权归用户。

## 测试结论
Agent 侧全部检查通过；用户实机验证清单见上「待用户实机验证」5 项。

---

## 追加修复（15:37）— 天气面板重建

**用户反馈**："天气面板重构啊，做的一坨"。

**根因**：批量正则删样式时破坏了三处结构：
1. `.refresh-btn:disabled,` 选择器后直接跟注释，悬空逗号导致后续 `@container` 规则被浏览器整体忽略；
2. 删除 `.weather-panel` 的 `container-type: inline-size` / `container-name`，但 `@container weather-panel (...)` 保留 5 处，骨架屏与图表区响应式全部失效；
3. `@container` 内残留 `.weather-toolbar` / `.refresh-btn` / `.weather-title` 等已不存在的类，刷新旋转动画失去触发规则。

**修复**：从 git index（577 行，含 V3.7.25 骨架屏与用户未提交改动）导出原始版本重建，**只替换头栏 DOM**（渐变横幅 + 刷新次级动作 + 关闭钮），保留 `.weather-panel` 全部容器查询、radial-gradient 背景、join-bar 一体式查询条、骨架屏与全部 `@container` 规则。共享 CSS 补 `.panel-header-action.busy svg` 旋转动画，删除天气面板内失效的 `@keyframes refreshSpin`。

**验证**：CSS 括号 47/47 平衡、无悬空选择器；`container-type` 2/2、`@container` 5/5、`join-bar` 5/5、骨架 `ws-*` 23/23 全部保留；`vue-tsc` 0 错误；四门禁全绿。

**教训**：范式化组件的 `<style scoped>` 含容器查询与跨规则引用时，禁止用正则批量删除样式块——必须从完整基线重建并逐项核对保留项。

---

## 追加修复 2（15:41）— 实况 mini 卡单列浪费空间

**用户反馈**：4 个 mini 卡（湿度 / 风向 / 风力 / adcode）每个仅几个字却各占一整行。

**根因**：`WeatherLiveCards.vue` 的 `@container live-cards (max-width: 600px)` 与媒体查询把 `.live-cards` 压成 `grid-template-columns: 1fr`。侧栏面板宽度必然 < 600px，因此永远走单列分支。骨架屏 `.ws-cards` 同样如此。

**修复**：
- `.live-cards` 默认 `repeat(4, minmax(0, 1fr))`，`.live-main-card` 加 `grid-column: 1 / -1` 独占整行；
- ≤1200px / ≤768px / 容器 ≤600px 一律降为 `repeat(2, minmax(0, 1fr))`，**不再降到单列**；
- 骨架屏 `.ws-cards` 同步列模板（主卡整行 + 4×1fr，窄面板 2×2），`.ws-main` 加 `grid-column: 1 / -1`，避免加载完成时跳版。

**验证**：`vue-tsc` 0 错误；四门禁全绿；两文件 CSS 括号平衡（50/50、48/48）、div 平衡（21/21、17/17）。
