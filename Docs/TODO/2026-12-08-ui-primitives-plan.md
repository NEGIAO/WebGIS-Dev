# UI 原语层建设方案（不引入组件库）

- **日期**：2026-12-08 15:05
- **任务等级**：L3（跨模块重构 + 新增架构层）
- **状态**：**🔵 实施中**（P0 已于 V3.7.24 实施；P1/P2 已于 V3.7.30 实施；R2-W4 已将 `hardcoded_hex` 降至 172、Top 15 面板补 132 个显式 `type="button"` 与 10 模板 i18n，桌面/触屏验收待续）
- **批准依据**：用户在当前会话明确指令「帮我全部执行吧，首先列一个 todo 的详细计划方案，按照规范进行」；本文件为该指令对应的方案文档（§3 阶段二要求），批准范围＝本文件所列 P0–P3。
- **关联**：[Force_command](../Force_command.md) · [dev-conventions](../Guide/dev-conventions.md) · [frontend-structure](../Guide/frontend-structure.md)

---

## 一、背景与问题

项目已具备成熟视觉层（`theme.css` 令牌、3312 处 `var()`、70/74 组件 scoped 样式、去描边 + 分层投影 + 两档圆角），但**行为层**（焦点、键盘、弹层定位、关闭策略）长期由各组件各自实现，导致：

| 症状 | 实测证据 | 后果 |
|---|---|---|
| 弹层不具备对话框行为 | 19 个含 dialog/overlay 标记的文件中，仅 1 处处理 Esc，0 处程序化 focus，0 处滚动锁，8 处写了 `aria-modal` | 键盘/读屏用户被困或误操作；背景可滚动 |
| 确认框三套实现 | 3 处 `window.confirm` + 3 套自建确认弹窗（`AdminControlPanel`、`ApiKeysManagementPanel`、`useAdminTable`） | 交互与视觉不一致；自建弹窗用 `z-index:1000` 魔数与 `border` 描边，违反视觉规范 |
| 选择器分裂 | 27 个原生 `<select>` + 1 个自研 `ThemedSelect` | 同一产品内两种选择器外观与键盘行为 |
| 层级失控 | 90 处 `z-index: <数字>` | 弹层互相覆盖，新增浮层靠试数字 |

**结论**：缺的不是组件数量，而是 4 个行为 hook + 2–4 个原语 + 把约定固化成门禁。视觉层继续自持。

---

## 二、目标架构

```mermaid
flowchart TB
    subgraph consumers["消费方（现有 19 个弹层 / 27 个 select）"]
        C1["用户中心：AdminControlPanel / ApiKeys / useAdminTable"]
        C2["图层：LayerPropertiesDialog / LayerControlPanel 菜单"]
        C3["地图面板：MapDownloader / BuildingFetchPanel / SpatialAnalysis"]
    end

    subgraph primitives["domains/common/ui（原语层）"]
        D["UiDialog<br/>Teleport + aria-modal + 焦点陷阱 + 滚动锁"]
        CF["confirm()<br/>Promise API + 单例宿主"]
        P["UiPopover（P1）<br/>锚点定位 + 翻转 + dismiss"]
        CB["UiCombobox（P2）<br/>单选/多选/搜索"]
        T["UiTabs / UiEmpty（P2）"]
    end

    subgraph hooks["domains/common/composables/ui（行为层）"]
        H1["useFocusTrap"]
        H2["useScrollLock"]
        H3["useDismissable"]
        H4["useAnchoredPosition"]
    end

    C1 --> CF
    C1 --> D
    C2 --> D
    C2 --> P
    C3 --> CB
    C3 --> T

    D --> H1
    D --> H2
    D --> H3
    P --> H3
    P --> H4
    CB --> P
    CB --> H3

    CF --> D
```

**依赖方向**：`consumers → ui → composables/ui`，单向；`ui/` 不得 import `ol` / `cesium` 域（沿用现有域门禁）。

### 2.1 焦点生命周期（UiDialog）

```mermaid
sequenceDiagram
    participant U as 用户
    participant T as 触发器
    participant D as UiDialog
    participant H as useFocusTrap
    U->>T: 点击/回车
    T->>D: open = true
    D->>H: active = true
    H->>H: 记录 activeElement（触发器）
    H->>D: 聚焦首个可聚焦元素（或 [data-autofocus]）
    D->>D: useScrollLock(true) + useDismissable(true)
    U->>D: Esc / 点击遮罩
    D->>H: active = false
    H->>T: 焦点归还触发器
    D->>D: useScrollLock(false)
```

---

## 三、API 契约

### 3.1 Hooks

| Hook | 签名 | 关键行为 |
|---|---|---|
| `useFocusTrap` | `(root: Ref<HTMLElement\|null>, opts: { active; initialFocus?; restoreFocus? })` | Tab/Shift+Tab 循环；初始焦点；关闭归还；`focusin` 逃逸拉回 |
| `useScrollLock` | `(active: Ref<boolean>)` | 引用计数（嵌套弹层）；滚动条宽度补偿；恢复原值 |
| `useDismissable` | `({ active, onDismiss, ignore?, escape?, outside? })` | Esc 只响最顶层（模块级栈）；`pointerdown` 捕获阶段判外部 |
| `useAnchoredPosition`（P1） | `(anchor, panel, { placement, offset, matchWidth, active })` | fixed 定位；上下翻转；水平夹取；滚动/resize 跟随（rAF 节流） |

### 3.2 原语

| 原语 | Props | 说明 |
|---|---|---|
| `UiDialog` | `open, size('sm'\|'md'\|'lg'), title?, ariaLabel?, closeOnOverlay=true, closeOnEsc=true, showClose=true, padded=true`；slots `default/header/footer` | 传 `header` 时走全出血自定义头部；`padded=false` 供自带内边距的旧内容迁移 |
| `confirm()` | `(options: string \| { title?, message, confirmText?, cancelText?, danger? }) => Promise<boolean>` | 模块级单例；宿主 `UiConfirmHost` 挂在 `App.vue` |

### 3.3 视觉与无障碍基线（所有原语必须满足）

1. 颜色只用 `--bg-*` / `--text-*` / `--shadow-rgb` / `--panel-*` 令牌，禁止硬编码。
2. 容器**不加描边**，边界用 `box-shadow: 0 0 0 1px rgba(var(--shadow-rgb), .06)`。
3. 圆角走 `--panel-radius`（12px）/ `--radius-lg`；不新增第三档。
4. `prefers-reduced-motion: reduce` 下关闭入场动画。
5. 触屏 `pointer: coarse`：关闭按钮与操作按钮 ≥40px。
6. 文案全部经 `useLocale().t()`，新增键落 `locales/{zh-CN,en-US}/ui.ts` 的 `dialog` 段。

---

## 四、批次与交付物

| 批次 | 内容 | 交付物 | 状态 |
|---|---|---|---|
| **P0** | 行为 hook ×4、`UiDialog`、`confirm()` + 宿主、门禁脚本；迁移 6 处确认框 + `LayerPropertiesDialog` | 见下「五、文件清单」 | 本次实施 |
| **P1** | `UiPopover` / `UiMenu`（锚点定位 + roving tabindex）；迁移 `LayerControlPanel` 右键菜单、`TopBar` 下拉 | 2 组件 + 2 处迁移 | 待排期 |
| **P2** | `ThemedSelect` 升级为通用 Combobox（多选/搜索/禁用项）；`UiTabs`、`UiEmpty`；原生 `<select>` 27 → 0 | 3 组件 + 13 文件 | 待排期 |
| **P3** | 令牌收敛：`z-index` 魔数 90 → 令牌、硬编码色 768 → 令牌、内联 `<svg>` 66 → Lucide（按模块分批） | 分批 diff | 本批部分实施，余项分类推进 |

### P0 详细步骤

1. 新建 `domains/common/composables/ui/` 三个 hook（`useFocusTrap` / `useScrollLock` / `useDismissable`）。
2. 新建 `domains/common/ui/UiDialog.{vue,ts}`、`ui/confirm.ts`、`ui/UiConfirmHost.{vue,ts}`；`App.vue` 挂宿主。
3. `ui/index.ts` 导出 `confirm`。
4. 迁移：
   - `useKmzImport.ts`、`AttributeTable.ts`、`useMapSearchAndCoordinateInput.ts`：`window.confirm` → `await confirm(...)`。
   - `useAdminTable.ts` + `AdminControlPanel.vue`：删除自建确认弹窗（状态 + 模板 + 样式）。
   - `ApiKeysManagementPanel.{ts,vue}`：同上。
   - `LayerPropertiesDialog.{vue,ts}`：外壳换 `UiDialog`，保留头部渐变与内容。
5. 新增 `Scripts/CheckUiConventions.py`（棘轮门禁）。
6. 文档：本文件、当日日志、CHANGELOG、README 版本、`frontend-structure.md`。

---

## 五、文件清单（P0）

**新增**

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/common/composables/ui/useFocusTrap.ts` | 焦点陷阱 |
| `frontend/src/domains/common/composables/ui/useScrollLock.ts` | 滚动锁（引用计数） |
| `frontend/src/domains/common/composables/ui/useDismissable.ts` | Esc + 外部点击（层级栈） |
| `frontend/src/domains/common/ui/UiDialog.vue` / `.ts` | 对话框原语 |
| `frontend/src/domains/common/ui/confirm.ts` | 确认服务 |
| `frontend/src/domains/common/ui/UiConfirmHost.vue` / `.ts` | 确认宿主 |
| `Scripts/CheckUiConventions.py` | UI 约定门禁 |

**修改**：`App.vue`、`ui/index.ts`、`useKmzImport.ts`、`AttributeTable.ts`、`useMapSearchAndCoordinateInput.ts`、`useAdminTable.ts`、`AdminControlPanel.vue`、`ApiKeysManagementPanel.{ts,vue}`、`LayerPropertiesDialog.{vue,ts}`、`locales/{zh-CN,en-US}/ui.ts`、`Docs/Guide/frontend-structure.md`、`Docs/Guide/CHANGELOG.md`、`README.md`。

---

## 六、验收标准

| 项 | 判据 |
|---|---|
| 焦点 | 打开弹层焦点进入；Tab 到末尾回到首个；关闭后回到触发元素 |
| Esc | 只关最顶层弹层；确认框 Esc = 取消 |
| 滚动 | 弹层打开时背景不可滚；关闭后恢复且不跳位 |
| 读屏 | `role="dialog"` + `aria-modal="true"` + `aria-labelledby`（有标题时） |
| 触屏 | `pointer: coarse` 下按钮 ≥40px |
| 动效 | `prefers-reduced-motion` 下无缩放/位移动画 |
| 回归 | `vue-tsc` / `eslint` / 结构树 / 配置 / 范式 / 域依赖 / 构建 全绿 |

---

## 七、风险与边界

### 2026-12-12 当前进度（优先于原始批次表）

- P1：已新增 useAnchoredPosition、UiPopover、UiMenu，并接入 TopBar 与图层菜单；已修复未选中时向上键边界、嵌套 Teleport 菜单关闭和默认弹层高度截断。
- P2：ThemedSelect 已支持多选、搜索、分组、禁用项和键盘操作；已新增 UiTabs、UiEmpty，并完成现存 19 处原生选择器迁移，当前原生 select 为 0。
- P3（2026-12-12 批次）：数值 z-index 82→0、内联 SVG 61→58、十六进制色值 975→841，原生 select 保持 0；四个业务面板迁移状态色，三个通用 SVG 改 Lucide。全屏账号面板降至 1800/1801，选择弹层 2400 低于 toast 9999；层级关系有回归。
- P3（2026-12-13 · V3.7.32 收口）：下线 Font Awesome 与 BootCDN（全站迁 `@lucide/vue` + `BrandIcon.vue`）、删除 `cesium-tool-theme.css`（`--ctp-*` 迁 `theme.css`）、替换下载/卷帘/属性表/回调页/首页/地图容器等 UI 内联 `<svg>`，并将状态/表面十六进制色值迁至 `theme.css` 令牌。`CheckUiConventions.py --update` 收紧基线至 `{"z_index": 0, "select": 0, "inline_svg": 12, "hardcoded_hex": 768}`（内联 SVG `58 → 12`、十六进制色值 `819 → 768`；其余 12 处为品牌/罗盘/粒子圆环/HUD 专用矢量图）。
- 自动化行为/定位测试与类型、lint、构建结果见 2026-12-12 遗留收口日志；真实键盘焦点、读屏与触屏表现仍须实机复核。
- 2026-12-17 复核：`Scripts/ui-conventions-baseline.json` 当前基线 `{"hardcoded_hex": 712, "inline_svg": 12, "select": 0, "z_index": 0}`（实测 hex 712，已 `--update` 收紧；`CheckUiConventions.py` 通过）。

1. **L3 方案已由用户指令批准**，但 P1–P3 涉及 27 个 select 与 90 处 z-index，必须分批并逐批实机复验，不在单次会话内强行清空。
2. **`LayerPropertiesDialog` 迁移**保留原头部渐变与全部内容结构，只换外壳；若视觉有 1–2px 偏差，以实机截图为准回退外壳参数。
3. **`useScrollLock` 与地图交互**：Cesium/OL 画布在弹层打开时不应被 `overflow:hidden` 影响（锁的是 body，不影响 canvas 尺寸）。
4. **不引入任何第三方依赖**；所有实现走项目既有 Vue 3.5 + TS 能力。
5. **不做**：表格组件（`AttributeTable` 已有虚拟滚动）、日期选择器（0 处使用）、表单校验框架、虚拟列表（`useVirtualRows` 已存在）。


---

## 八、P0 实施记录（2026-12-08）

| 项 | 结果 |
|---|---|
| 行为 hook | `useFocusTrap` / `useScrollLock` / `useDismissable` 已落地；`useAnchoredPosition` 顺延至 P1（P0 无消费方，避免死代码） |
| `UiDialog` | 已落地，支持 header/footer 插槽、三档尺寸、`padded` 开关、焦点陷阱、滚动锁、Esc/遮罩关闭 |
| `confirm()` | 已落地（`ui/confirm.ts` + `UiConfirmHost`，`App.vue` 全局挂载一次） |
| 迁移 | 5 处：KMZ 导入、属性表删除要素、管理后台删除行、密钥备份删除、`LayerPropertiesDialog` 外壳 |
| 豁免 | `useMapSearchAndCoordinateInput.ts` 保留同步 `window.confirm`（`ui-confirm-exempt`），理由：异步确认丢失手势会导致 `window.open` 被拦截 |
| 门禁 | `Scripts/CheckUiConventions.py` 已落地；基线 `{z_index: 91, select: 27, inline_svg: 70, hardcoded_hex: 1095}` |
| 清理 | 删除 3 套自建确认弹窗的状态/模板/样式，合计消除 2 处 `z-index: 1000` 魔数与 2 处 `1px` 描边 |
