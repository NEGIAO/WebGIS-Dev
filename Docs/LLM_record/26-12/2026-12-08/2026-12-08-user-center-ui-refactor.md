# 用户中心（账号浮窗）全 tab UI 统一重构：共享表面原语 + 缩小/放大双态一致

- **日期与时间**：2026-12-08 17:41
- **任务等级**：L2（常规重构；范围限定在 `domains/common/user/` 单一域内，不涉及目录调整 / 依赖增删 / 配置架构变更）
- **版本**：**V3.7.24**（版本归并说明：本日志实施期间曾以内部号 V3.7.25 推进，按用户「暂存区统一为 V3.7.24」指令并入该版本，不新起修订号；README / CHANGELOG 已同步为 V3.7.24）

---

## 一、问题分析

### 1.1 核心症状

用户诉求原文：**「应该是用户中心这个组件内部的多个 tab 都需要彻底重构一下；现在的问题太多了，缩小状态、放大状态、不同 tab 的不统一，多种增删改的管理功能；这是一个大项目」**。

读代码后把「组织和视觉」落到具体位置（7 个组件，共约 7 250 行模板 + 样式）：

| # | 位置 | 现状 | 后果 |
|---|---|---|---|
| 1 | 卡片语言 | 三套并存：① 概览/偏好 `.stat-box` `.ov-card` `.pref-row` = 12px 圆角 + `1px rgba(0,0,0,.05)` 描边 + `0 1px 3px` 投影；② API 两面板 = `rgba(255,255,255,.6~.9)` 半透明白 + `1px rgba(brand,.15~.2)` 描边 + `0 4px 12~16px rgba(49,111,69,.05)`；③ 管理面板（今日已重写）= 去描边 + `--shadow-float` + 16px 圆角 | 同一屏里三种「卡片」，切 tab 像换产品 |
| 2 | 硬编码色值 | API 两面板与安全页大量 `#214a31` `#4b8b60` `#6c9e78` `#7a9c86` `#5d7f6a` `#2e5d3e` `#5f8f6f` `#444` `#555` `#f44336` `#bdbdbd` `white` | 切到 `theme.css` 的 blue 档时这些绿/灰不跟随；`CheckUiConventions.py` 硬编码十六进制棘轮被持续推高 |
| 3 | 按钮体系 | `.btn-primary`（渐变+投影）/ `.btn-plain` / `.btn-edit`（品牌描边）/ `.btn-save` / `.btn-cancel`（灰底）/ `.btn-delete`（红描边）/ `.btn-refresh`（实底）/ `.btn-paging`（白底描边）/ `.btn-text` / `.btn-icon`；圆角 4/6/8/10/12px，高度 36/38/40/42/44px | 「保存 / 取消 / 编辑 / 删除」四种语义在不同面板长得完全不同；危险操作层级不统一 |
| 4 | 缩小态（浮窗 430px） | 导航 5 个页签 `flex:1` 等分，图标 + 13px 文字，单页签仅约 82px；概览 `repeat(3,1fr)` / `repeat(4,1fr)` 指标格被压到 60px 级；表格 `min-width: 640~760px` 只能横滑；管理面板 4 列表单被压成 1 列 | 最常驻的「缩小态」反而是体验最差的一档 |
| 5 | 放大态（全屏） | 头部 / 导航 / 内容区 / 页脚各自另写一套覆盖规则（`is-fullscreen` 12 条）；内容区无统一最大宽度，密钥面板自带 `max-width:1200px + padding:20px + 半透明白底`，管理面板 `max-width:1180px`，概览/偏好/安全直接铺满 | 同一 tab 在两种状态下是两种版式；宽屏下概览被拉成一列超长条 |
| 6 | 分区标题 | 偏好页 `::before` 3×14 品牌条；安全页 `border-left:3px`；API 面板裸 `h2`（15px）/ `h3`；管理面板品牌圆点 | 四种标题语法 |
| 7 | 图标体系 | 宿主 / 概览 / 偏好 / 安全用 Font Awesome（`fas fa-*`）；管理面板与 API 面板用 `@lucide/vue`；排序用字形 `▲▼⇅` | 同一面板内两套图标渲染（线宽 / 基线 / 主题色跟随都不一致），违反 `Force_command.md` §3「UI 图标规范」 |
| 8 | 增删改管理 | 管理面板：单表 + sticky 表头 + 行内单元格编辑 + 行级 JSON 编辑；API 面板：5 段页签 + 4 张表 + 分页；密钥面板：5 张卡 × 4 个按钮 + 备用池 + 两组配置表单；额度：卡片 / 编辑表单双态 | 「查看 / 编辑 / 新增 / 删除 / 保存 / 取消」没有共同语法：按钮顺序、危险色、确认方式、空状态、分页条各不相同 |
| 9 | 表格 | 三套表头 / 行高 / 描边；排序图标三种；骨架屏三套（已统一到 `.sk` 基元，但列宽节奏各自为政）；空状态有的带图标有的纯文字 | 表格是管理类 tab 的主体，却最不统一 |
| 10 | 排版 | 10.5~11px 文本大量使用 `--text-muted`（违反 `dev-conventions.md`「<14px 不得用 muted」）；数字有的 `tabular-nums` 有的没有 | 弱信息过弱、强信息不强 |
| 11 | 动效与可达性 | 多数按钮 `transition` 里带 `font-size / width / height / padding`；卡片 hover 上浮；几乎没有 `:focus-visible` 焦点环；宿主 / 概览 / 偏好 / 安全没有 `pointer: coarse` 触屏档 | 触屏点不准、键盘不可见、`prefers-reduced-motion` 无降级 |
| 12 | 浮窗导航 | 下划线式页签在 430px 下硬等分；全屏态又改 padding / 字号；窄屏才允许横滑（且仅全屏态） | 缩小态导航是全站最挤的地方 |

### 1.2 根本原因

**结构性而非色值性**（与今日天气 / 路线规划 / 罗盘 / 建筑抓取四个面板同一类）：

1. 用户中心是「一个壳 + 五个互不相干的 tab」，每个 tab 在自己的历史里各自长出了一套卡片 / 按钮 / 表格 / 标题 / 图标体系，没有任何共享原语。
2. 「缩小态 / 放大态」被当成两个独立设计分别打补丁，而不是同一套响应式系统在两个容器宽度下的自然结果。
3. 「增删改管理」按功能逐个实现，没有提炼出「工具栏 → 表格 / 卡片 → 行内操作 → 空状态 / 分页」这套共同语法。
4. 强调色按组件各自定义，没有回到 `theme.css` 令牌（`--brand-*` / `--shadow-rgb` / `--danger-*` / `--warning-*` / `--info-*`）。

补色值、调圆角、压间距都无法解决，必须**先建立共享原语层，再让 7 个组件共同消费**。

### 1.3 受影响模块

- `frontend/src/assets/user-center-theme.css`（**新增**：用户中心共享原语层，App.vue 全局 `@import`）
- `frontend/src/App.vue`（新增一行 `@import`）
- `frontend/src/domains/common/user/components/FloatingAccountPanel.vue`（宿主：头部 / 速览条 / 导航 / 内容区 / 页脚，双态统一）
- `frontend/src/domains/common/user/components/FloatingAccountPanel.ts`（图标注册）
- `frontend/src/domains/common/user/components/tabs/OverviewTab.vue` / `tabs/PreferencesTab.vue` / `tabs/SecurityTab.vue`
- `frontend/src/domains/common/user/components/ApiManagementPanel.vue` / `ApiKeysManagementPanel.vue`
- `frontend/src/domains/common/user/components/AdminControlPanel.vue`（今日已重写，本轮对齐到共享原语层）
- `frontend/src/domains/common/user/components/tabs/*.ts` / `ApiManagementPanel.ts` / `ApiKeysManagementPanel.ts`（仅图标注册）
- `Docs/Guide/frontend-structure.md`（新增文件同步结构树）
- `Scripts/ui-conventions-baseline.json`（棘轮基线收紧）

**不涉及**：任何 `.ts` 业务逻辑与 store / composable / service 契约（`useAdminTable`、`useAdminSettings`、`useRealtimeStats`、`useAccountPreferences`、`useAccountSecurityAndActions`、鉴权链路、地图链路、URL 参数）；`assets/ui-panel-theme.css`（仅 `RegisterView` 消费，非本任务范围）；后端与部署面。

### 1.4 候选方案对比

| 方案 | 说明 | 评价 |
|---|---|---|
| A. 逐组件调色值 / 圆角 / 间距 | 保留全部 DOM 与类名 | ❌ 7 个组件各改一遍仍是 7 套；下次改动继续漂移 |
| B. 抽 Vue 组件库（`UcCard` / `UcButton` / `UcTable` …） | 新增一批 `.vue` 原语 | ❌ 属架构级（L3）改动且会改动目录结构；表格 / 表单这类富交互组件抽成通用组件的维护成本高于收益 |
| **C. 共享 CSS 原语层（`uc-*`）+ 各组件模板迁移 + 容器查询双态** | 新增 `assets/user-center-theme.css`（与 `tool-panel-theme.css` / `toc-theme.css` 同位同手法）；7 个组件的模板类名迁到 `uc-*`，组件私有 CSS 只留布局；容器查询驱动缩小 / 放大两档 | ✅ **选定**。与今日四个面板重构同一套手法；零 `.ts` 契约改动；可被 `CheckUiConventions.py` 棘轮量化验证 |
| D. 复用既有 `assets/ui-panel-theme.css` 并扩展 | 该文件定位是「项目通用 UI 模板」，当前仅 `RegisterView` 消费 | ❌ 改它会波及注册页（越权扩大范围）；且其 `.ui-card` 仍是旧描边投影手法、文档注释里写死 Font Awesome，与本轮目标不一致 |

---

## 二、修改内容

### 2.1 协同关系

```mermaid
flowchart TD
    T[assets/theme.css<br/>品牌 / 阴影 / 语义色令牌] --> U[assets/user-center-theme.css<br/>新增：uc-* 共享原语]
    U --> H[FloatingAccountPanel.vue<br/>宿主：头部 / 速览条 / 导航 / 页脚]
    U --> O[tabs/OverviewTab.vue<br/>KPI 条 / 配额 / 信息行 / 实时 / 留言]
    U --> P[tabs/PreferencesTab.vue<br/>设置行 / 主题砖 / 头像栅格]
    U --> S[tabs/SecurityTab.vue<br/>表单卡 / 绑定行 / 强度条]
    U --> M[ApiManagementPanel.vue<br/>分段页签 / 工具栏 / 表格 / 分页 / 额度]
    U --> K[ApiKeysManagementPanel.vue<br/>密钥卡 / 备用池 / 配置表单]
    U --> A[AdminControlPanel.vue<br/>分段页签 / KPI / 设置行 / 数据表]
    H -->|容器查询 uc-panel| U
    O & P & S & M & K & A -->|双态：浮窗 430px ↔ 全屏| H
    U -.收紧.-> R[Scripts/ui-conventions-baseline.json]
```

### 2.2 共享原语层（`uc-*`）

| 原语 | 作用 | 关键约束 |
|---|---|---|
| `--uc-radius` 16px / `--uc-radius-sm` 10px / `--uc-radius-ctl` 8px | 表面 / 次级表面 / 控件三级圆角 | 全用户中心只用这三档 |
| `--uc-hairline` `rgba(var(--shadow-rgb), .08)` / `--uc-tint` `rgba(var(--shadow-rgb), .04)` | 发丝线与浅底 | 禁中性黑、禁品牌色描边 |
| `.uc-card` | 唯一表面：白底 + 16px 圆角 + `--shadow-float`，无描边 | 取代 `.ov-card` `.key-card` `.quota-card` `.tab-panel` `.card` |
| `.uc-card-head` / `.uc-card-title` / `.uc-card-foot` | 卡头（标题 + 右侧动作）/ 卡脚（次要信息） | 标题统一「品牌圆点 + 图标 + 文本」 |
| `.uc-kpi` / `.uc-kpi-cell` | 单表面指标条：单元格之间只有发丝线，无独立浮卡 | 取代 `.stat-box` `.realtime-item` `.quota-card` |
| `.uc-row` | 设置行：左文案（标题 + 描述）/ 右控件，窄容器自动堆叠 | 取代 `.pref-row` `.info-row` `.config-item` |
| `.uc-seg` / `.uc-seg-btn` | 分段控件：品牌浅底轨道 + 白底选中胶囊，窄容器横滑不截断 | 取代宿主下划线页签、`.tabs-nav`、管理面板页签 |
| `.uc-toolbar` / `.uc-chip` / `.uc-pager` | 工具栏（搜索 + 计数 + 动作 + 翻页）三段式 | 取代 `.db-toolbar` `.filter-controls` `.pagination` |
| `.uc-table-wrap` / `.uc-table` | 唯一滚动容器 + 真 sticky 表头 + sticky 操作列 | 取代三套表格样式 |
| `.uc-btn`（`--primary` / `--soft` / `--ghost` / `--danger` / `--text` / `--icon`，尺寸 `--sm` / `--lg`） | 统一按钮族：主 / 次 / 幽灵 / 危险 / 文字 / 图标 | 取代 10 种按钮类 |
| `.uc-input` / `.uc-textarea` / `.uc-field` | 表单控件 + 字段（标签 + 控件 + 提示） | 取代 `.form-input` `.key-input` `.modern-input-group` |
| `.uc-badge`（`--ok` / `--warn` / `--danger` / `--info` / `--neutral`） | 状态徽标 | 取代 `.status-badge` `.role-badge` `.status-code` `.days-badge` |
| `.uc-note`（`--info` / `--warn` / `--danger`） | 说明条 | 取代 `.quota-note` `.warning-box` `.guest-warning` |
| `.uc-empty` | 空状态：图标 + 文案 | 取代三套纯文字空态 |
| `.uc-progress` | 进度 / 强度条 | 取代 `.quota-track` `.strength-bars` |
| 容器查询 `@container uc-panel`（≤440 / ≤640 / ≥860 三档） | 缩小态 / 放大态同一套规则 | 判据用容器宽度而非视口 |
| `@media (pointer: coarse)` | 可点击目标 ≥40px、图标 glyph 同步放大 | 判据用触屏能力而非宽度 |
| `@media (prefers-reduced-motion: reduce)` | 关闭过渡与骨架扫光 | 全组件统一 |

### 2.3 分组件改动

（实施后回填）

---

## 三、修改原因

（实施后回填）

## 四、影响范围

（实施后回填）

## 五、解决方案

（实施后回填）

## 六、性能指标

未实测（本轮为视觉与组织重构，不含可测量的延迟 / 吞吐 / 内存指标；仅在「门禁与静态检查」中记录硬编码色值、内联 SVG、原生 select 等棘轮指标的前后变化）。

## 七、测试方案

（实施后回填）

## 八、变更文件清单

（实施后回填）

## 九、遗留与风险

（实施后回填）
