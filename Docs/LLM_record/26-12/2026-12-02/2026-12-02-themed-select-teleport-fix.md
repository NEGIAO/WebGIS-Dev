# 2026-12-02 · ThemedSelect 下拉被用户中心滚动容器裁切修复

## 日期与时间
2026-12-02 11:05

## 任务等级
L2（共享 UI 控件行为修复，影响用户中心全部同类下拉，需版本 / 日志 / 门禁全流程）

## 问题分析
**核心症状**：用户中心「偏好设置」页的底图 / 语言 / 单位 / 模型下拉展开后，选项列表只露出约 5 项就被面板下边界截断；截图可见列表底部正好压在 `.panel-body` 下边缘，页脚「退出系统」按钮在其下方。

**根本原因**：`ThemedSelect.vue` 的菜单是组件内 `position: absolute`（`top: calc(100% + 4px)`），定位上下文是 `.themed-select { position: relative }`。用户中心 `FloatingAccountPanel.vue` 的内容区 `.panel-body` 是 `overflow-y: auto` 的滚动容器（配合 `max-height: calc(100% - 10px)`），绝对定位菜单超出该容器时会被祖先 overflow 裁切。`z-index` 无法解决 overflow 裁切。

**受影响模块**：
- 直接：`frontend/src/domains/common/ui/ThemedSelect.ts/.vue`（共享控件）
- 消费点：`PreferencesTab`（4 个下拉：底图 / 语言 / 单位 / Agent 模型）、`AdminControlPanel`（数据表选择等）、`ApiManagementPanel`（统计维度 / 角色等）、`useAdminTable.ts` / `useAdminSettings.ts` 的逻辑入口
- 宿主：`FloatingAccountPanel` 的 `.panel-body` 滚动容器（非全屏 z-index 2200，全屏 5001）

**候选方案对比**：
1. **把 `.panel-body` 改为 `overflow: visible`**：能显示菜单，但面板自身失去滚动能力，长内容不可达；且全屏 / 非全屏两套高度约束会失配。否决。
2. **只给菜单加更高 `z-index`**：overflow 裁切与 z-index 无关，无效。否决。
3. **菜单 Teleport 到 `body` + `position: fixed` 并按触发按钮计算坐标**（选用）：彻底脱离任何 overflow / clip-path 祖先；可近一步做上下翻转与视口夹取，避免菜单超出屏幕。与仓库既有 `CesiumToolPanel` 样例菜单、`LayerPropertiesDialog` 的 Teleport 弹层路径一致。

**选定理由**：方案 3 是唯一既保留宿主滚动能力、又保证弹层完整可见的做法；改动集中在共享控件，一次覆盖全部消费点。

## 范围边界
- 只改 `ThemedSelect.ts/.vue` 与版本 / 日志 / CHANGELOG；不改 `FloatingAccountPanel` 的滚动策略，不改各消费面板模板。
- 工作区仍有前序会话暂存改动（`AdminControlPanel.ts/.vue`、`en-US/admin.ts`、`zh-CN/admin.ts`），以及本会话上一任务（V3.7.24）的未暂存改动；本次一律不覆盖、不回退、不代提交。
- 其他非 ThemedSelect 的下拉（原生 `<select>`）若用户后续指出，按新任务处理。

## 修改计划（实施前）
1. 模板：用 `<Teleport to="body">` 包裹菜单，`ref="menuRef"`，`:style="menuStyle"`。
2. 逻辑：新增 `menuStyle` / `menuRef`；`openMenu()` 先按触发按钮 rect 估算菜单位置再展开；`watch(open)` 在渲染后按实际 `offsetHeight` 精修（下方空间不足则翻到上方，左右夹取到视口内）。
3. 事件：外部点击判定同时排除 `root` 与 `menuRef`；`scroll`/`resize` 捕获阶段重定位（菜单自身滚动除外）；键盘高亮 `scrollIntoView` 的目标从 `root` 改为 `menuRef`。
4. 样式：`.themed-select-menu` 改 `position: fixed`、`z-index: 10000`（高于全屏用户中心 5001）、`max-height: min(260px, calc(100vh - 16px))`、`overscroll-behavior: contain`。
5. 版本收尾：V3.7.24 → V3.7.25（根 README / Docs/README_EN.md / CHANGELOG）。

## 变更文件清单
| 路径 | 说明 |
|---|---|
| `frontend/src/domains/common/ui/ThemedSelect.vue` | 菜单 Teleport 到 body；fixed 定位样式与层级 / 高度约束 |
| `frontend/src/domains/common/ui/ThemedSelect.ts` | `menuRef` / `menuStyle`、`computeMenuStyle`、`refreshMenuPosition`、外部点击与滚动重定位、键盘滚动目标修正 |
| `README.md` / `Docs/README_EN.md` | 版本三处同步 V3.7.25 |
| `Docs/Guide/CHANGELOG.md` | 追加 V3.7.25 条目 |
| `Docs/LLM_record/26-12/2026-12-02/2026-12-02-themed-select-teleport-fix.md` | 本日志（新建） |

> 工作区内其余改动（`en-US/*` 文案、`AdminControlPanel`、前序 emoji 整改文件、已暂存条目）为并行 / 前序会话产物，本次未读写、未回退、未代提交。

## 修改内容
1. **弹层重建**：`<Teleport to="body">` 包裹菜单，菜单改 `position: fixed`；`z-index: 10000` 高于全屏用户中心 5001。
2. **坐标计算**：`computeMenuStyle(actualHeight?)` 按触发按钮 `getBoundingClientRect()` 给 `top/left/width`；下方空间不足则翻转到上方，左右夹取到视口内；`openMenu()` 先落估算坐标避免首帧闪烁，`watch(open)` 在渲染后按真实 `offsetHeight` 精修。
3. **事件闭环**：`pointerdown` 外部判定同时排除 `root` 与 `menuRef`；`scroll`（捕获）/ `resize` 跟随触发按钮重定位，菜单自身滚动不重算；键盘高亮 `scrollIntoView` 改查 `menuRef`。
4. **尺寸约束**：`max-height: min(260px, calc(100vh - 16px))` + `overscroll-behavior: contain`，保留既有 `pointer: coarse` 下 11px option padding。
5. **版本收尾**：V3.7.24 → V3.7.25，中英文 README 与 CHANGELOG 同步。

## 修改原因
overflow 裁切是 CSS 布局层面的硬约束，提高 `z-index` 或调整面板层叠都无法让绝对定位子元素逸出滚动祖先。只有把弹层移出该祖先（Teleport）并使用视口坐标（fixed）才能彻底解决；用户中心所有 `ThemedSelect` 共用这一实现，因此改一处即可覆盖全部。

## 影响范围
- 共享控件 `ThemedSelect` 的全部调用点（用户中心偏好设置 4 个下拉、管理端数据表选择、API 统计维度 / 角色、其他业务面板中的同名控件）。
- 不改变触发按钮的 `modelValue` / `options` / `change` 契约与可访问性属性（`aria-controls` / `aria-activedescendant` 仍指向 Teleport 后的菜单节点）。
- 不修改 `FloatingAccountPanel` 的滚动与高度策略。

## 解决方案
跨文件关系如下（供审查）：

```mermaid
flowchart TB
    A["用户中心 .panel-body overflow-y:auto"] --> B["旧: ThemedSelect absolute 菜单"]
    B --> C["超出滚动区 → 被裁切"]
    D["新: Teleport to body"] --> E["fixed 定位 + 触发按钮 rect"]
    E --> F1["下方空间不足 → 翻到上方"]
    E --> F2["左右夹取到视口内"]
    E --> F3["scroll / resize 跟随重定位"]
    F1 --> G["全部消费点完整可见"]
    F2 --> G
    F3 --> G
```

## 性能指标
不涉及（弹层定位为一次性 rect 计算 + scroll/resize 重算，无持续动画开销）。

## 测试方案
### Agent 已执行
1. `npm run typecheck`（`vue-tsc --noEmit`）：**通过**，退出码 0。
2. `python Scripts/CheckStructureTree.py`：文档条目 781 / 磁盘文件 781，漏登记 0、幽灵条目 0，**通过**。
3. `python Scripts/CheckConfigRegistry.py`：B1–B4 / F1–F3 全绿，**通过**。
4. 平台红线自查：按 §11.2 清单扫描（排除已确认的 `maxRayDistance` / `xray` 体积云假阳性）无命中；`deploy/.env` 生产基线三项未命中。
5. `git status --short`：未执行任何 Git 写操作；并行会话的 en-US 文案改动与既有暂存条目保持原样。

### 待用户实机验证
1. 用户中心 → 偏好设置：依次展开底图 / 语言 / 单位 / Agent 模型四个下拉，确认列表完整显示、不再被面板下边缘截断，页脚「退出系统」不被遮挡。
2. 滚动面板时保持菜单展开：确认菜单跟随触发按钮移动；菜单自身滚动不会导致重定位抖动或提前关闭。
3. 点击选项 / 点击空白处 / 点击另一个下拉：确认选中生效、旧菜单关闭、无「点选项先关闭导致选不中」的回归。
4. 键盘操作：聚焦触发按钮后 ↑/↓/Home/End/Enter/Esc 行为不变，长列表高亮项自动滚入可视区。
5. 靠近视口底部和左右边缘的下拉：确认菜单自动翻到上方并夹取在视口内。
6. 全屏用户中心：确认菜单仍盖在面板之上（z-index 10000）；触屏设备确认 option 点击区与既有 40px 基线不回退。

## 遗留与风险
1. 菜单仍保留 `max-height: 260px` 内部滚动；底图预设接近 214 项时不会一次性全展开，这是刻意的长度上限，如需全部展示需另行产品决策。
2. 本修复覆盖 `ThemedSelect` 全部调用点；若用户中心还有非 `ThemedSelect` 的原生 `<select>` 出现同类截断，需单独处理。
3. 尚未做浏览器实机渲染验证；`vue-tsc` 通过不代表视觉与交互完全符合预期，以上清单需用户确认。
4. 工作区存在并行 / 前序改动（en-US 文案、`AdminControlPanel`、已暂存条目），本次一律未触碰；提交顺序由用户决定。
