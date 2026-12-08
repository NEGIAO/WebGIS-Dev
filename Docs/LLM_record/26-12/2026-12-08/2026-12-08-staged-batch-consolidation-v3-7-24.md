# 暂存区批次统一为 V3.7.24（全量 Code Review + 版本归并）

## 日期与时间

2026-12-08 15:43 起，17:20 收口（本文件在首轮收口基础上重写，覆盖完整批次）

## 任务等级

L2（常规 · 批次收口：跨 87 个暂存文件的 Code Review + 文档版本归并）

## 问题分析

### 核心症状

暂存区堆积了**多个内部迭代号**的改动，`README.md` 三处版本号与 `CHANGELOG.md` 顶部条目各自漂移，而 HEAD 仍是 V3.7.23。用户要求：先做 Code Review，再把整批整合为唯一版本 **V3.7.24**，修掉缺陷并同步文档与结构树。

### 根本原因

同一工作区被多个会话连续推进，每个会话各自 `+1` 修订号并各自写 CHANGELOG 条目，未在提交前归并；`Scripts/` 与 `Docs/TODO/` 的新增文件虽已登记进 SSOT 结构树，但版本号与日志条目缺少统一收口。

### 归并映射（8 → 1）

| 内部号 | 主题 | 过程日志 |
|:---:|---|---|
| V3.7.24 | GeoJSON 导出严格 RFC 7946 | `2026-12-06-geojson-export-rfc7946.md` |
| V3.7.25 | 骨架屏体系化落地 | `2026-12-08-skeleton-screen-system.md` |
| V3.7.26 | UI 原语层 P0 + 约定门禁 | `2026-12-08-ui-primitives-p0.md` |
| — | 工具面板共享骨架 + 五面板迁移 | `2026-12-08-sidepanel-ui-alignment.md` |
| V3.7.25 | 天气看板单表面层次 | `2026-12-08-weather-panel-ui-refactor.md` |
| V3.7.28 | 天气看板地图交互式取点 | `2026-12-08-weather-map-pick-query.md` |
| V3.7.27 | 路线规划面板 UI 重构 | `2026-12-08-route-planner-ui-refactor.md` |
| V3.7.29 | 风水罗盘控制面板 UI 重构 | `2026-12-08-compass-panel-ui-refactor.md` |
| V3.7.30 | 天气取点链路 429 防护 | `2026-12-08-weather-429-guard.md` |
| V3.7.31 | 建筑白模抓取面板 UI 重构 | `2026-12-08-building-fetch-panel-ui-refactor.md` |

> 内部号本身存在重复占用（两个 V3.7.25），正是「并行会话各自顺延」的产物，也是本次必须归并的直接证据。

### 受影响模块

版本号三处（README 简介行 / 版本演进表 / 页脚）、`CHANGELOG.md`、10 份过程日志文首、2 份 TODO 方案状态、`bugfix-optimization-plan.md` 顺带发现清单，以及 4 处代码缺陷。

## 修改内容

### 一、Code Review 修复（本轮新增 5 项；前 5 项为首轮收口已修）

前 5 项（首轮）：`WeatherChartPanel` 关闭钮 i18n 键（`close` → `common.close`）、`useDismissable` Esc 改冒泡阶段 + `defaultPrevented`、`useFocusTrap` 过滤 `tabIndex < 0`、`ApiManagementPanel` 4 处骨架 `aria-label` 接 i18n、两个导出文件末尾 `CR` → `LF`。首轮另记的「`submitQuery()` 原型方法 → 箭头函数属性」已失效：后续地图交互式取点方案移除了该方法，本批不再将其列为变更项。

本轮新增 5 项：

1. **`defineResilientAsync` 的「点击重试」入口从未存在**（`defineResilientAsync.ts`）
   - 失败态把 `onClick` / `onKeydown` / `role="button"` / `tabindex` / `title` 全部写进了 `style` 对象。Vue 只把 `style` 内的键当 CSS 属性，事件与 ARIA 属性一律不生效。
   - 更根本的一层：`defineAsyncComponent` 只向 `errorComponent` 注入 `{ error }`，**从不注入 `retry`**（已核对 `node_modules/@vue/runtime-core@3.5.44` 源码：`createVNode(errorComponent, { error: error.value })`）。`props.retry` 恒为 `null`，整个交互分支永不执行。
   - 修复：删除假入口与死 prop，失败态改为静态 `role="alert"` + `common.loadFailed` 文案；`inheritAttrs: false` 避免 `error` 属性漏到 DOM。注释写明真实自愈边界（`loadWithRetry` 3 次 + 线性退避，耗尽需刷新）。
   - 顺带：骨架 `aria-label: '内容加载中'` → `translate('common.loading')`；`locales/core` 中英同步补 `common.loadFailed`。

2. **`useFocusTrap` 缺少层级隔离，嵌套弹层无限抢焦点**（`useFocusTrap.ts`）
   - `useDismissable` 有 `layerStack`，焦点陷阱没有。确认框压在对话框上时，两者互相把焦点拉回自己：A 的 `focusin` 看到焦点落在 B 内 → 拉回 A → B 看到落在 A 内 → 拉回 B，形成 `focusin` 死循环（界面卡死）。
   - 修复：新增模块级 `trapStack`，只有栈顶处理 Tab 与 `focusin`；`stopTrap` 与卸载钩子同步出栈，避免栈顶停在已销毁的陷阱上。

3. **`MapPointPickerCard` 新增 `z-index: 1` 触发 UI 门禁回退**（`MapPointPickerCard.vue`）
   - `.pp-rail::after` 在 DOM 顺序上晚于 `.pp-marker`，连接线会盖住圆点，原实现用 `z-index: 1` 抬起圆点 → `CheckUiConventions` 的 `z-index` 棘轮 90 → 91 失败。
   - 修复：连接线改用 `::before`（生成盒先于子节点绘制），圆点天然压线，魔数删除。

4. **门禁归属更正**：V3.7.27 与 V3.7.30 两份日志把该失败归到 `app/HomeView.vue`。逐文件比对 HEAD 与工作区后确认 `HomeView.vue` 的 5 处魔数为存量、本批未改动，真正的新增项在 `MapPointPickerCard.vue`。`CheckUiConventions.py` 的失败明细固定打印「全仓前 5 处」而非「新增处」，是误判来源。

5. **`UiDialog` 的 `closeOnEsc` 运行期切换不生效**（`useDismissable.ts` / `UiDialog.ts`）
   - 原把 `props.closeOnEsc` 作为布尔传给 `useDismissable({ escape })`，`register()` 时决定是否挂 `keydown`；从 `true` 改 `false` 不会摘监听、从 `false` 改 `true` 不会补挂。
   - 修复：`useDismissable` 的 `escape` / `outside` 扩展为 `boolean | (() => boolean)`，新增 `resolvePolicy()` 在事件内求值，监听在 `active` 期间恒定挂载；`UiDialog` 改传 `escape: () => this.props.closeOnEsc`。`closeOnOverlay` 本就在 `onOverlayPointerDown` 内读取 props，不受影响。同步把 TODO T7 标记完成。

### 二、版本归并（8 → 1）

1. `CHANGELOG.md`：V3.7.24–V3.7.31 八条合并为单条 **V3.7.24 (2026-12-06 ~ 2026-12-08)**，按主题重排为十节（GeoJSON / 骨架屏 / UI 原语层 / 工具面板骨架 / 建筑抓取 / 天气看板 / 路线规划 / 罗盘 / Code Review 修复 / 验证测试）。
2. `README.md` 三处同步为 V3.7.24：项目简介行、版本演进表（首行替换为合并条目，恢复恒定 3 行——归并前该表已被并行会话撑到 4 行）、页脚日期。
3. 10 份过程日志文首统一补「版本归并说明」，指向 CHANGELOG；日志正文按当时实施过程保留，不回溯改写。
4. 2 份 TODO 方案状态保持「🟢 已实施 · 归并 V3.7.24」；`bugfix-optimization-plan.md` 中 T9 标记完成、新增 T11（重试能力缺口），T10（并发协作）按实际范围重写。

## 修改原因

- 版本号是「本项目做了什么」的语义标识，8 个并列修订号（含重号）会把一次交付拆成八条历史，且与 HEAD（V3.7.23）之间产生版本空洞。
- 5 处代码缺陷中，#1 是**功能承诺落空**（文档说可点击重试、实际连按钮都没有），#2 是**可致界面卡死的潜在缺陷**，#3 是**门禁红灯**，#5 是**运行期 prop 失效**，都必须在提交前修掉。

## 影响范围

版本号读取链路（`vite.config.js` 正则从 README 提取 `__APP_VERSION__`）、CHANGELOG 历史、结构树 SSOT、懒加载占位组件（21 处消费方）、UI 原语层的焦点行为、路线规划取点卡样式。**无后端、无部署面、无配置 key 变更。**

## 解决方案

```mermaid
flowchart LR
    A["内部 V3.7.24<br/>GeoJSON RFC 7946"] --> M["唯一版本<br/>V3.7.24"]
    B["内部 V3.7.25<br/>骨架屏体系"] --> M
    C["内部 V3.7.26<br/>UI 原语层 P0"] --> M
    D["工具面板共享骨架<br/>五面板迁移"] --> M
    E["V3.7.25 天气面板 UI"] --> M
    F["V3.7.28 天气地图取点"] --> M
    G["V3.7.30 天气 429 防护"] --> M
    H["V3.7.27 路线规划 UI"] --> M
    I["V3.7.29 罗盘面板 UI"] --> M
    J["V3.7.31 建筑抓取 UI"] --> M
    M --> R["README 三处<br/>V3.7.24（表恢复 3 行）"]
    M --> L["CHANGELOG<br/>单条十节"]
    M --> N["10 份日志<br/>文首归并说明"]
    M --> T["TODO 状态<br/>+ 顺带发现清单"]
```

选型理由：沿用 V3.7.23 批次已建立的「日志不改写、只在文首补归并说明」惯例，保持追溯链完整；CHANGELOG 合并时按主题而非按时间重排，使单条条目仍可独立读懂。

## 性能指标

未实测（本批无性能相关改动；骨架屏对首屏塌陷的改善属观感指标，需真机复验）。

## 测试方案

### Agent 已执行

- `npx vue-tsc --noEmit`：**首轮 0 错误**。最终复跑报 15 条错误，全部位于 `AdminControlPanel.vue`（工作区被并行会话二次改写，未暂存、非本批改动），本批涉及文件零错误；详见「遗留与风险」。
- `python Scripts/CheckStructureTree.py`：791 文档条目 / 791 磁盘文件 / 漏登记 0 / 幽灵条目 0。
- `python Scripts/CheckConfigRegistry.py`：B1–B4 / F1–F3 全部通过（catalog 162 key · 前端 VITE_ 13 个）。
- `python Scripts/CheckDomainDeps.py`：common→ol / common→cesium / cesium→ol / ol→cesium 四向 0 违规。
- `python Scripts/CheckVueParadigm.py`：75/75 全部通过。
- `python Scripts/CheckUiConventions.py`：**通过**。首轮 `z-index` 90 = 基线 90、原生 `<select>` 24 = 24、内联 `<svg>` 70 = 70、硬编码色值 1046 = 1046（修复前 `z-index` 91 > 90 失败）；最终复跑 `z-index` 89、内联 `<svg>` 66（并行会话改动带来的下降，未运行 `--update` 收紧基线，避免越权改他人文件）。
- `npx eslint`（改动目录）：零告警。
- **i18n 键全量校验**（自建脚本：用 TypeScript 编译器把 `src/locales/**` 转译为 CJS，装配 `core` + 全量语言包后比对）：64 个改动 `.ts`/`.vue` 文件、**0 缺失键**；`zh-CN` / `en-US` 各 **2283 键完全对齐**（0 单边键）。
- **Vue 语义验证**（自建 SSR 探针）：确认 `setup()` 返回类实例时，原型 getter / 原型方法在模板中取到 `undefined`（Vue 警告 `Property "x" was accessed during render but is not defined on instance`），自有属性正常。用于确认类实例暴露模板成员时的取值机理。
- **Vue 内部实现核对**：`@vue/runtime-core@3.5.44` 的 `defineAsyncComponent` 对 `errorComponent` 只注入 `{ error }`；`retry` 仅在该次 `load()` 的 catch 内有效。
- **`panel-*` / `sk-*` 类名存在性**：56 个使用中的类名逐一比对 `tool-panel-theme.css` / `skeleton.css` / 组件自身 scoped 样式，唯一未命中项 `panel-header-banner` 位于 HTML 注释内（误报）。

### 待用户实机验证

1. 打开任一工具面板 → 打开图层面板属性对话框 → Tab 循环应停留在对话框内、Esc 关闭后焦点回到触发按钮。
2. 在含 `ThemedSelect` 的弹层内展开下拉 → Esc 应只关下拉、弹层保留；再按 Esc 才关弹层。
3. **嵌套确认框**：在 `LayerPropertiesDialog` 或任一 `UiDialog` 打开时触发一次 `confirm()`（如属性对话框内的删除动作），确认焦点落在「取消」、Tab 不抖动、无界面卡死。
4. 切换英文界面 → 天气面板关闭钮 tooltip 应显示 `Close`；懒加载骨架的读屏文案应为英文；API 管理四个页签加载时读屏应读英文。
5. 慢网（DevTools 3G）下逐个打开面板，确认骨架高度与加载完成后的内容高度接近、无整体跳动；**故意让某个 chunk 加载失败**，确认失败态只显示静态提示、不出现可点击却无反应的按钮。
6. 管理后台删除行 / 密钥删除 / 属性表删除要素 → 确认框文案、默认焦点落「取消」、Esc 与点遮罩均视为取消。
7. 路线规划取点卡：起点行的实心圆点应完整覆盖连接线端头（不被竖线穿过）。
8. 天气取点四态（空闲 / 等待点击 / 解析中 / 配额耗尽）；建筑抓取四分区与芯片栅格在 270px 档不溢出；罗盘主题色板 5 → 3 列换行。

## 变更文件清单

**本轮代码（6）**

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/common/utils/defineResilientAsync.ts` | 删除假「点击重试」入口与死 `retry` prop；失败态改静态 `role="alert"`；骨架 `aria-label` 走 i18n |
| `frontend/src/domains/common/composables/ui/useFocusTrap.ts` | 新增模块级 `trapStack`，只有栈顶处理 Tab / `focusin`；卸载同步出栈 |
| `frontend/src/domains/common/composables/ui/useDismissable.ts` | `escape` / `outside` 支持惰性求值；监听恒定挂载、事件内 `resolvePolicy()` 判定 |
| `frontend/src/domains/common/ui/UiDialog.ts` | `escape` 改传 `() => this.props.closeOnEsc`，运行期切换生效 |
| `frontend/src/domains/ol/routing/components/MapPointPickerCard.vue` | 连接线 `::after` → `::before`，删除 `z-index: 1` 魔数 |
| `frontend/src/locales/core/zh-CN.ts` / `core/en-US.ts` | 新增 `common.loadFailed` |

**文档（15）**

| 文件 | 说明 |
|---|---|
| `README.md` | 版本三处 → V3.7.24；版本演进表恢复恒定 3 行 |
| `Docs/Guide/CHANGELOG.md` | 8 条合 1 条（十节 + 归并说明 + 门禁归属更正） |
| `Docs/TODO/bugfix-optimization-plan.md` | T7 / T9 完成、新增 T11、T10 按实际范围重写并移除过期的 `submitQuery` 表述 |
| 10 份过程日志 | 文首统一补「版本归并说明」 |

> 首轮收口已处理的 `project-structure.md` / `frontend-structure.md` / `dev-conventions.md` / `TODO/README.md` / 两份 TODO 方案，本轮复核仍然正确，未再改动。

## 遗留与风险

1. **并行会话写入已全部落暂存区**：本批收口期间并行会话连续写入 V3.7.25–V3.7.31（天气面板 / 路线规划 / 罗盘 / 建筑抓取 / 429 防护）。按用户指令全部并入 V3.7.24；复核时暂存区已包含上述全部 92 个文件（含本轮新增修复则留在工作区未暂存，由用户决定是否一并纳入）。Agent 全程未执行任何 `git add` / `reset` / `commit`。
2. **`defineAsyncComponent` 无法支持手动重试**：本轮删除的是「假入口」，不是「能力」。若确需手动重试，需替换为自建异步边界组件（自行持有 loader 状态 + remount key），已记入 `bugfix-optimization-plan.md` T11。
3. **`useDismissable` 的监听在 `active` 期间恒定挂载**：惰性策略函数已解决 prop 切换失效，代价是即使 `escape: false` 也会挂 `keydown`（事件内立即返回）。当前弹层数量有限，开销可忽略；若后续弹层数量大幅上升，可改为「策略变化时重新注册」。
4. **`ApiManagementPanel` 可见文案仍硬编码中文**（页签名 / 列头 / 分页选项），本批只让新增无障碍文案走 i18n，整体收敛属独立任务（T8）。
5. **`category-terrain.ts` 的天地图外链含 ArcGIS `token=`**（本批新增）。虽落在 Force_command §3「底图源 URL 可硬编码」的例外内，且仓库已有同类写法（`category-vector.ts` 14 处），但 ArcGIS token 有有效期，过期后该图层会静默 404；建议后续改为自有代理或在文档中标注有效期。
6. **`CheckUiConventions.py` 的失败明细不定位新增处**：固定打印「全仓前 5 处」，导致两轮日志误判归属。建议改为打印「当前值 vs 基线」的差集（需保存基线快照）或至少按文件分组全量列出。
7. **未做移动端真机验证**；整页缩小类问题按 Force_command §3 必须真机复验，F12 通过不算通过。
8. **并行会话在工作区留下未暂存改动**：`TopBar.ts` / `TopBar.vue`、`AdminControlPanel.vue`、`locales/{zh-CN,en-US}/ui.ts` 于本批收口期间被改写。最终 `vue-tsc` 的 15 条错误全部来自 `AdminControlPanel.vue` 的未暂存改写（如 `overview.user_count`、`row` / `col` 类型、`ArrowUp` 未注册等），与本批改动无关；未越权修复，提交前需由该改动的归属会话处理。
