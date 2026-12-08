# UI 原语层 P0：对话框 / 确认服务 / 行为 hook + UI 约定门禁

- **日期与时间**：2026-12-08 15:05
- **任务等级**：L3（新增架构层 + 跨模块迁移；方案见 [UI 原语层建设方案](../../TODO/2026-12-08-ui-primitives-plan.md)）
- **版本**：V3.7.26
- **批准依据**：用户当前会话明确指令「帮我全部执行吧，首先列一个 todo 的详细计划方案，按照规范进行」。方案文档先行，随后实施 P0。

> **版本归并说明**：本日志所属改动与同批其余迭代（内部号 V3.7.24–V3.7.31 共 8 个）一并归并为唯一版本 **V3.7.24**，详见 [CHANGELOG](../../../Guide/CHANGELOG.md)。日志内容按当时实施过程记录，不回溯改写；文中出现的 V3.7.25–V3.7.31 均为归并前的内部迭代号。

---

## 一、问题分析

### 1.1 核心症状

项目 19 个含 dialog/overlay 标记的组件里：

- 仅 **1 处**处理 `Escape`；
- **0 处**有程序化焦点（无 `focus()` 调用、无 `autofocus`、无 `inert`）；
- **0 处**锁 body 滚动；
- 8 处写了 `aria-modal="true"` —— 声明了模态，但不具备模态行为。

确认框同时存在 **6 套实现**：3 处 `window.confirm` + 3 套自绘弹窗（`AdminControlPanel`、`ApiKeysManagementPanel`、`useAdminTable`），后者各自维护 `visible/message/resolver` 状态、各自的 Esc 监听与卸载兜底，且用 `z-index: 1000` 魔数与 `1px` 描边（违反视觉层次约定）。

### 1.2 根本原因

- **缺行为层**：焦点管理、滚动锁、层级栈这类「与外观无关、与正确性有关」的逻辑没有落点，只能每个组件各写一遍，写不全就退化为「看起来像弹窗」。
- **缺统一出口**：确认交互没有服务式 API，调用方只能二选一 —— 用原生 `confirm`（阻塞、样式不可控）或自己再画一个弹窗（重复、不一致）。
- **缺门禁**：即使约定写在文档里，新增代码仍会重新引入 `window.confirm` 与 z-index 魔数。

### 1.3 受影响模块

外壳（`App.vue`）、用户中心（管理后台 / 密钥管理）、图层（属性弹窗）、Cesium 模块（KMZ 导入）、属性表（删除要素）、地图搜索（豁免点）。

---

## 二、模块关系

```mermaid
flowchart TB
    subgraph hooks["composables/ui（行为层，新增）"]
        H1["useFocusTrap"]
        H2["useScrollLock"]
        H3["useDismissable"]
    end

    subgraph ui["ui/（原语层）"]
        D["UiDialog.vue / .ts"]
        S["confirm.ts（单例）"]
        HOST["UiConfirmHost.vue / .ts"]
    end

    subgraph consumers["消费方（本次迁移）"]
        A["App.vue（挂载宿主）"]
        B["useAdminTable + AdminControlPanel"]
        C["ApiKeysManagementPanel"]
        E["LayerPropertiesDialog"]
        F["useKmzImport（KMZ 导入）"]
        G["AttributeTable（删除要素）"]
    end

    H1 --> D
    H2 --> D
    H3 --> D
    D --> HOST
    S --> HOST
    A --> HOST
    B --> S
    C --> S
    E --> D
    F --> S
    G --> S
```

---

## 三、修改内容

### 3.1 新增行为 hook

| 文件 | 关键行为 |
|---|---|
| `composables/ui/useScrollLock.ts` | 引用计数（嵌套弹层各自加锁、归零才解锁）、滚动条宽度补偿、原值还原、卸载兜底 |
| `composables/ui/useFocusTrap.ts` | Tab/Shift+Tab 首尾循环、`[data-autofocus]` → 首个可聚焦 → 容器、`focusin` 逃逸拉回、关闭归还焦点 |
| `composables/ui/useDismissable.ts` | 模块级层级栈（Esc 只关最顶层）、`pointerdown` 捕获阶段判外部、`composedPath()` 兼容 Shadow DOM |

### 3.2 新增原语

| 文件 | 说明 |
|---|---|
| `ui/UiDialog.{vue,ts}` | Teleport + `role="dialog"` + `aria-modal` + `aria-labelledby`；三档尺寸；`header/footer` 插槽；`padded` 开关；焦点陷阱 / 滚动锁 / Esc / 遮罩关闭 / 焦点归还；`prefers-reduced-motion` 降级；`pointer: coarse` 关闭按钮 40px |
| `ui/confirm.ts` | `confirm(string | options): Promise<boolean>`；模块级单例；重复调用先取消上一个未决 Promise |
| `ui/UiConfirmHost.{vue,ts}` | 渲染 `confirmState`，默认焦点落「取消」（危险操作不让回车直接确认） |
| `ui/index.ts` | 导出 `confirm` / `settleConfirm` / `ConfirmOptions` |

### 3.3 迁移

| 位置 | 改造 |
|---|---|
| `App.vue` / `App.ts` | 挂载 `UiConfirmHost`（全站一次） |
| `useKmzImport.ts` | `window.confirm` → `await confirm({ danger: true })` |
| `AttributeTable.ts` | `deleteFeatureRow` 改 `async`，`await confirm(...)`；await 后再校验一次 `readonly` |
| `useAdminTable.ts` | 删除 `deleteConfirmVisible/Message/pendingDeleteResolve`、Esc 监听与生命周期钩子；`requestDeleteConfirm` 改为调用 `confirm()`，**签名不变**（调用点零改动） |
| `AdminControlPanel.vue` | 删除自绘确认弹窗模板与 `.system-modal*` / `.btn-danger` 样式 |
| `ApiKeysManagementPanel.{ts,vue}` | 同上：删除 `confirmVisible/Message/Resolve`、Esc 监听、模板与 `.key-confirm*` 样式；`requestConfirm` 改为 `confirm()` |
| `LayerPropertiesDialog.{vue,ts}` | 外壳（`teleport` + `.lp-overlay` + `.lp-dialog`）替换为 `UiDialog`；保留品牌渐变头部与全部内容；删除 2 个 keyframes 与嵌套滚动容器 |
| `useMapSearchAndCoordinateInput.ts` | **保留** `window.confirm` 并加 `ui-confirm-exempt` 注释：异步确认会丢失用户手势，导致 `window.open` 被弹窗拦截 |

### 3.4 门禁

`Scripts/CheckUiConventions.py`：

- 硬错误：`window.confirm/alert`（支持 `ui-confirm-exempt` 豁免）、`transition: all`；注释行不参与判定。
- 棘轮指标：`z-index` 魔数 91 / 原生 `<select>` 27 / 内联 `<svg>` 70 / 硬编码色值 1095；超基线即失败，`--update` 收紧。
- 基线文件：`Scripts/ui-conventions-baseline.json`。

### 3.5 文案

`locales/{zh-CN,en-US}/ui.ts` 新增 `dialog` 段（title / confirm / cancel / close）。

---

## 四、修改原因

1. **正确性**：键盘与读屏用户此前无法在弹层内正常操作，弹层关闭后焦点丢失。
2. **一致性**：6 套确认框的遮罩、z-index、按钮文案、Esc 行为各不相同；收敛为 1 套后，视觉与交互同时归位。
3. **可持续**：没有门禁的约定必然回退；棘轮机制让「只降不增」成为可执行约束。

---

## 五、影响范围

- 前端 UI 行为层：所有通过 `confirm()` 的删除/危险操作；图层属性弹窗。
- 前端基础设施：`App.vue` 新增全局宿主；`ui/` 目录从「1 个控件」升级为「原语层」。
- 不涉及：后端、鉴权、URL 参数、图层注册、部署面、配置 key。

---

## 六、解决方案与选型

| 方案 | 结论 |
|---|---|
| 引入 Element Plus / Naive UI | ❌ 视觉语言冲突、全局 CSS 重置、图标与 i18n 重复、全量包 290–510KB gz |
| 引入 Reka UI（无头） | 备选；本次先自建 3 个 hook + 1 个原语（约 400 行），避免新依赖与 v3 alpha 风险 |
| **自建行为 hook + 原语（采用）** | ✅ 与既有令牌/范式一致，零依赖，可按需只补缺口 |

---

## 七、性能指标

未实测。新增代码均为事件监听与几何计算，无渲染路径上的额外开销；`UiDialog` 只在 `open` 时挂载 DOM。

---

## 八、测试方案

### Agent 已执行

| 项 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `npx vue-tsc --noEmit` | 通过（无输出） |
| 静态检查 | `npx eslint <改动文件>` | 通过 |
| 结构树 | `python Scripts/CheckStructureTree.py` | 790/790，漏登记 0、幽灵 0 |
| 配置登记 | `python Scripts/CheckConfigRegistry.py` | 通过 |
| 范式门禁 | `python Scripts/CheckVueParadigm.py frontend/src` | 通过 |
| 域依赖 | `python Scripts/CheckDomainDeps.py frontend/src` | TOTAL 0 |
| UI 约定 | `python Scripts/CheckUiConventions.py` | 通过（四项指标等于基线） |
| 构建 | `npx vite build --outDir <临时目录>` | 通过 |

### 待用户实机验证

1. **确认框**：用户中心 → 数据管理 → 删除一行，应弹出系统主题确认框；Esc / 点遮罩 = 取消；点确定后删除；确认后焦点回到触发按钮。
2. **嵌套**：在密钥管理页删除备份密钥，确认框应压在内容之上（`--z-modal`），背景不可滚动。
3. **图层属性**：打开图层属性弹窗，Tab 应在弹窗内循环，Esc 关闭，关闭后焦点回到触发元素；头部渐变与内容布局与改造前一致。
4. **属性表**：删除要素确认框出现时背景表格不可滚；取消后不删除。
5. **移动端**：真机（或设备模式 pointer: coarse）下确认框按钮 ≥40px，弹窗不超出视口。
6. **降级**：系统开启「减少动态效果」后，弹窗无缩放/位移动画。

---

## 九、变更文件清单

**新增（8）**

| 文件 |
|---|
| `frontend/src/domains/common/composables/ui/useFocusTrap.ts` |
| `frontend/src/domains/common/composables/ui/useScrollLock.ts` |
| `frontend/src/domains/common/composables/ui/useDismissable.ts` |
| `frontend/src/domains/common/ui/UiDialog.vue` |
| `frontend/src/domains/common/ui/UiDialog.ts` |
| `frontend/src/domains/common/ui/confirm.ts` |
| `frontend/src/domains/common/ui/UiConfirmHost.vue` |
| `frontend/src/domains/common/ui/UiConfirmHost.ts` |
| `Scripts/CheckUiConventions.py` |
| `Scripts/ui-conventions-baseline.json` |
| `Docs/TODO/2026-12-08-ui-primitives-plan.md` |

**修改**

| 文件 | 说明 |
|---|---|
| `frontend/src/App.vue` / `App.ts` | 挂载确认框宿主 |
| `frontend/src/domains/common/ui/index.ts` | 导出 `confirm` |
| `frontend/src/domains/common/user/composables/useAdminTable.ts` | 确认逻辑外移，删除状态与生命周期钩子 |
| `frontend/src/domains/common/user/components/AdminControlPanel.vue` | 删除自绘确认弹窗与样式 |
| `frontend/src/domains/common/user/components/ApiKeysManagementPanel.ts` / `.vue` | 同上 |
| `frontend/src/domains/common/layer-tree/components/LayerPropertiesDialog.vue` / `.ts` | 外壳换 `UiDialog` |
| `frontend/src/domains/cesium/modules/planar-route/composables/useKmzImport.ts` | 确认框 Promise 化 |
| `frontend/src/domains/ol/layer/components/AttributeTable.ts` | 删除要素确认 Promise 化 |
| `frontend/src/domains/ol/search/composables/useMapSearchAndCoordinateInput.ts` | 加豁免注释 |
| `frontend/src/locales/zh-CN/ui.ts` / `en-US/ui.ts` | `dialog` 文案 |
| `Docs/Guide/dev-conventions.md` | 新增「UI 原语约定」 |
| `Docs/Guide/frontend-structure.md` | 登记 8 个新文件 |
| `Docs/Guide/CHANGELOG.md` / `README.md` | V3.7.26 |

---

## 十、遗留与风险

1. **`UiDialog` 的 `closeOnEsc` / `closeOnOverlay` 为构造期读取**：运行中动态改这两个 prop 不会立即生效（业务上无此用法）。若后续需要，改为 `Ref` 入参。
2. **`useDismissable` 的层级栈是模块级**：页面同时存在多个独立弹层时按「最后打开」判定，符合预期；但如果某组件在 `open` 未变的情况下重复挂载，需确保 `unregister` 被执行（已由 `onBeforeUnmount` 兜底）。
3. **`LayerPropertiesDialog` 视觉需实机复核**：外壳换成 `UiDialog` 后，宽度 440px / 最大高度 760px 与原 720px 略有差异，窄屏内边距由 `UiDialog` 的 520px 断点接管。
4. **P1–P3 未实施**：`UiPopover` / `UiMenu`（161 处菜单）、Combobox（27 处原生 select）、`UiTabs` / `UiEmpty`、`z-index` 与色值收敛。已建任务跟踪，棘轮门禁会阻止指标继续上升。
5. **未实机联调**：本地后端未启动，`/home` 被路由守卫重定向；本轮验证为静态门禁 + 构建，交互行为需按第八节步骤确认。
