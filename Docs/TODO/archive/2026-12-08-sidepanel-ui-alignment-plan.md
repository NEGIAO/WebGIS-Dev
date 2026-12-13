# SidePanel 工具面板 UI 对齐方案（L3 · 已实施）

> 日期：2026-12-08 · 任务等级：L3（跨模块 UI 重构）· 状态：**🟢 已实施并归并为 V3.7.24**
> 依据：`Docs/Force_command.md` §1（L3 须先提交方案文档并取得明确批准）· §3（事件链条分析）· §9
> 落地记录：[工具面板 UI 对齐日志](../../LLM_record/26-12/2026-12-08/2026-12-08-sidepanel-ui-alignment.md) · 版本条目见 [CHANGELOG](../../Guide/CHANGELOG.md)

---

## 一、事件链条分析

### 核心症状

用户反馈：`floating-menu / tools-menu` 下的四个工具面板（风水罗盘、公交规划、驾车规划、天气看板）UI 设计"偏移严重，已脱离整体设计"，需对齐到建筑抓取面板。

### 根本原因

四个面板在历史上由不同会话独立实现，它们**共享了同一个视觉意图但用了四套私有实现**，没有任何共享骨架约束：

| 维度 | 建筑抓取（标准） | 风水罗盘 | 公交/驾车 | 天气看板 |
|---|---|---|---|---|
| 头栏类名 | `.txb-header` | `.panel-header` | `.panel-head` | `.weather-toolbar` |
| 头栏形态 | **整条品牌渐变横幅**（`--brand-gradient`，8px/10px 圆角） | 白底 + 34px 渐变方章 | 白底 + 36px 渐变方章 | 白底 + 34px 渐变方章 |
| 头栏标题 | 13px / 700 / 白 | 16px / 700 / 深绿 | 17px / 700 / `var(--accent)` | 17px / 400 / 深绿 |
| 关闭控件 | `.txb-close` 24px 圆形半透底 | `.back-btn` 文字「返回」 | `.close-btn` 30px | **无关闭按钮**（仅刷新） |
| 容器 | `.txb-body` 白卡 + 1px 品牌色边 + 10px 圆角 | 无卡片包裹，控件散在面板底 | 无卡片包裹 | 无卡片包裹 |
| 字段栅格 | `.txb-grid` 双列、`label + input` 纵排 | 私有 `.field-block` / `.join-bar` | 私有 `.join-bar` | 私有 `.join-bar` |
| 按钮 | `.txb-btn-primary` 品牌渐变实底 / ghost / danger | 私有按钮族 | 私有按钮族 | 私有按钮族 |
| 接口契约 | `props: getCesiumViewer/getCesium/activeEngine`；`emits: ['upload-data','close']` | `emits: ['close']` | `emits: ['close']` | **`emits: []`（无 close）** |
| 硬编码色数 | 5（多为 `#fff`） | 9（含 `#1c62b9` `#1e6a39` `#805b00` `#9b2424`） | 5（含 `#b83d3d` `#f3fafc`） | 3（含 `#2d8cff` `#3cb46b`） |
| `--toc-*` 令牌引用 | 22 处 | 4 处 | 8 处 | 5 处 |
| `pointer: coarse` 基线 | 无（仅 ≤768px 宽度档） | 1 处 | 无 | 无 |

**结论**：偏移不是"配色不对"，而是**结构范式不同**——建筑抓取是"渐变头 + 白卡容器 + 统一字段栅格 + 统一按钮族"，其余四家是"白底小徽章 + 散落控件"。补色值无法解决，必须重构模板骨架。

### 受影响模块

- `domains/common/data-import/components/BuildingFetchPanel.vue/.ts` — 标准源（不改）
- `domains/common/compass/components/CompassControlPanel.vue/.ts`
- `domains/ol/routing/components/RoutePlannerPanel.vue/.ts`（公交/驾车共用，1 个组件 2 种 mode）
- `domains/common/weather/components/WeatherChartPanel.vue/.ts`
- `domains/common/shell/SidePanel.vue` — 面板宿主，负责 close 事件与懒加载
- `domains/common/shell/TopBar.vue` — `floating-menu tools-menu` 菜单项（本体已符合规范，本次不改）
- 子组件：`WeatherLiveCards.vue` / `WeatherForecastTable.vue` / `MapPointPickerCard.vue`（被嵌在待改造面板内，需评估是否连带）

---

## 二、候选方案对比

### 方案 A：直接复制 `txb-*` 类名到四个面板（不推荐）

把 `BuildingFetchPanel.vue` 的 `<style scoped>` 整段复制过去，改类名前缀。

- 优点：见效快，视觉立刻一致。
- 缺点：四份重复的 CSS（约 400 行 × 4），后续改一处令牌要同步四份，必然漂移——这正是项目 SSOT 规范明令禁止的反模式。违反 `dev-conventions.md` 第 4 条。

### 方案 B：提取共享面板骨架 + 四面板迁移（**推荐**）

新建一个共享 CSS 骨架文件，把建筑抓取的 `txb-*` 范式提炼为通用 `panel-*` 类，四个面板与建筑抓取**共同消费**。模板只保留各功能特有的字段区。

- 优点：单一事实来源；改令牌一次生效；后续新面板直接接入；符合 `ui-panel-theme.css` 已有的"面板骨架"定位。
- 缺点：首轮改动面较大（5 个组件 + 1 个新 CSS），需严格按 §3 做类型检查与门禁。
- **与现有规范的关系**：这不是引入新设计，而是把已经存在的 `ui-panel-theme.css`（文件头明确写"项目通用 UI 模板"）补全为工具面板可用的骨架，并让建筑抓取也成为消费方之一。

### 方案 C：只调整颜色令牌（不推荐）

把四家的硬编码色替换为主题变量，保留各自结构。

- 优点：改动最小。
- 缺点：只解决色值，不解决"整条渐变横幅 vs 白底小徽章"的结构性偏移——用户反馈的正是后者。

---

## 三、选定方案：方案 B

### 3.1 新增共享骨架

`frontend/src/assets/tool-panel-theme.css`（新文件，`.css` 合规——纯样式、无逻辑、无模块化需求，属 Force_command §2 第 11 条 `.js` 例外的样式对应物）：

```
panel-shell        容器：flex column + gap 10px + padding 12px
panel-header       整条品牌渐变横幅 + 图标 + 标题/副标题 + 关闭钮
panel-body         白卡容器：1px 品牌色淡边 + 10px 圆角 + padding 10px
panel-section-title 分组标题：12px / 700 / --brand-accent-dark
panel-tabs         分段控件（源切换 / 模式切换通用）
panel-field        标签 + 控件纵排，字段栅格双列
panel-btn          主 / ghost / danger 三态
panel-progress     进度条
panel-error / panel-result / panel-note
```

所有颜色/圆角/投影一律走 `theme.css` 与 `toc-theme.css` 既有令牌（`--brand-gradient`、`--brand-primary-rgb`、`--toc-*`、`--shadow-rgb`），**不新增第四套令牌**。

### 3.2 四面板迁移（保留全部业务逻辑）

| 面板 | 模板改造 | 接口改造 |
|---|---|---|
| 风水罗盘 | `.panel-header` → 共享头栏；`.back-btn` → 共享关闭钮；`.field-block` / `.join-bar` / `.color-card` → 共享字段类 | `emits: ['close']` 不变 |
| 公交 / 驾车 | `.panel-head` → 共享头栏；移除 `--accent-*` 私有色；`.join-bar` → 共享字段类 | `emits: ['close']` 不变；`mode` 驱动的标题走共享头栏 slot |
| 天气看板 | `.weather-toolbar` → 共享头栏；**补close 按钮**（见下） | `emits: []` → `emits: ['close']`；`SidePanel.vue` 接线 |
| 建筑抓取 | `.txb-*` → 共享类（视觉不变，仅换类名来源） | 不变 |

### 3.3 接口对齐的边界（重要）

用户要求"以建筑抓取的 UI 和接口与设计为标准"。经代码核实，此处需区分两类接口：

1. **面板 ↔ SidePanel 宿主契约**：统一为 `emits: ['close']`。天气看板目前无 close 事件，是真实缺口，本次补齐。
2. **面板 ↔ 业务能力接口**（如 `getCesiumViewer`、`token`、`start-point`）：这些是各功能独有的参数，**不强行统一**——公交的路线回调与建筑的 Cesium viewer 没有语义对应关系，强行抽象会制造假接口。

### 3.4 不在本次范围

- `TopBar.vue` 的 `tools-menu` 本体（已符合规范，本次只改它打开的面板）。
- 各面板的业务逻辑、请求流程、store 结构（`.ts` 文件仅改 emits 声明与必要的 i18n key）。
- `MapPointPickerCard` / 天气子组件的内部样式（除非在联调中发现破坏性冲突，届时按 §2.5 记录到 TODO 而非顺手改）。
- `type="date"` / table 等不存在的控件（无需处理）。

---

## 四、执行步骤（批准后）

1. 新建 `assets/tool-panel-theme.css`，从 `BuildingFetchPanel.vue` 提取范式为通用类。
2. `main.ts` / 全局样式入口引入该 CSS。
3. 建筑抓取迁移为消费方（视觉零变化，验收基准）。
4. 依次迁移罗盘 → 公交/驾车 → 天气；每个面板改完跑一次 `vue-tsc --noEmit`。
5. 天气 `emits` 补 `close`，`SidePanel.vue` 接线。
6. 同步 `frontend-structure.md` 结构树（新增 1 个 CSS）。
7. 跑门禁：`CheckStructureTree.py` / `CheckConfigRegistry.py` / `CheckDomainDeps.py` / `CheckVueParadigm.py`。
8. L2/L3 日志 + README 三处版本号 + CHANGELOG 条目。

---

## 五、模块关系图（Mermaid）

```mermaid
flowchart TB
    subgraph SHELL[shell 层]
        TOP[TopBar.vue<br/>tools-menu 菜单项]
        SIDE[SidePanel.vue<br/>面板宿主 + 懒加载]
    end
    subgraph SHARED[共享样式层]
        THEME[theme.css<br/>令牌 / 双主题 / z-index]
        TOC[toc-theme.css<br/>树与面板卡片令牌]
        UIP[ui-panel-theme.css<br/>通用面板模板]
        NEW[tool-panel-theme.css<br/>★ 新增：工具面板骨架]
    end
    subgraph PANELS[工具面板层]
        BLD[BuildingFetchPanel<br/>标准源 → 迁移为消费方]
        CMP[CompassControlPanel<br/>迁移]
        RTE[RoutePlannerPanel<br/>公交/驾车 · 迁移]
        WTH[WeatherChartPanel<br/>迁移 + 补 close]
    end
    TOP -->|打开 tab| SIDE
    SIDE -->|v-show + 懒加载| BLD & CMP & RTE & WTH
    THEME --> TOC --> UIP --> NEW
    NEW -->|统一头栏/字段/按钮| BLD & CMP & RTE & WTH
    WTH -->|新增 close 事件| SIDE
```

---

## 六、验收标准（DoD 映射）

- [ ] 五个面板头栏形态一致（整条品牌渐变横幅 + 图标 + 标题/副标题 + 关闭钮）
- [ ] 四面板硬编码色清零（除 `#fff` 等语义白），`rgba(0,0,0,...)` 改 `--shadow-rgb`
- [ ] 天气看板具备可用 close 按钮及事件
- [ ] `pointer: coarse` 触屏基线补齐（`≥40px` 可点击目标）
- [ ] 建筑抓取视觉零回归（改造前后对比）
- [ ] 业务逻辑零改动；`tsc --noEmit` 无新增错误
- [ ] 四个门禁脚本通过；结构树同步；版本号与日志齐备
- [ ] 未执行任何 Git 写操作

---

## 七、待用户确认的问题

1. **天气看板关闭按钮**：补 close 是明确的契约缺口，但天气当前依赖 SidePanel 的 tab 切换返回。是否接受"点关闭回到热点新闻 tab"的行为？
2. **改造顺序**：建议按罗盘 → 公交/驾车 → 天气推进，每批完成后你实机看一次；还是一次性全改完再统一验收？
3. **建筑抓取是否允许改类名**：方案 B 要求建筑抓取也迁移为共享骨架消费方（视觉不变，但源码 diff 较大）。若你希望标准源绝对不动，我可改为"四面板单向对齐、建筑抓取保持原样"，代价是共享 CSS 里保留一份 `txb-*` 别名。
