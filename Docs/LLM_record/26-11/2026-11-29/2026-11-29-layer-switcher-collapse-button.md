# 2026-11-29 图层面板折叠按钮与移动端 UI 优化

- **日期与时间**：2026-11-29 17:45
- **任务等级**：L2（功能开发：新增交互控件 + 状态 + 样式，跨 `.vue` / `.ts` / 文档）
- **任务来源**：用户指出移动端图层面板（`LayerControlPanel`）控件行拥挤，要求参照 `<button type="button" title="Overview map"><span>«</span></button>` 增加折叠按钮，点击后收起整个 layer-switch，并优化该 UI 设计。

---

## 一、问题分析

### 核心症状

移动端图层面板固定在右上角（`top:5px; right:5px`，宽 `min(280px, 100vw-148px)`、高 `125px`），内部 `main-row` 在窄屏折行为两排：第一排是底图选择器（`order:1`），第二排是 HD 开关（`order:2`）与 `controls-row`（图层排序 / 经纬线 / 重置，`order:3`）。面板常驻占用右上地图视野，且没有收起手段。

### 根本原因

1. **缺少折叠状态与入口**：`LayerControlPanel.ts` 的 `Instance` 仅有 `isSelectDropdownOpen` / `showLayerManager` 等局部弹层状态，没有面板级折叠状态，模板中也无对应按钮。
2. **控件行语义拥挤**：HD、图层管理、经纬线三个图标按钮并列，桌面 `min-width:30px`、触屏 `40px`，窄屏下与选择器共用两行且无分组，视觉上难区分「底图选择」与「显示控制」两类操作。
3. **参照对象只用文本 `«`**：用户给的示例是 OpenLayers Overview Map 的原生折叠钮（纯文本字形）。本项目规范 §2/§3 要求图标统一用 `@lucide/vue`、禁止 emoji / 文本符号充当图标，因此交互照搬、**图标改用 Lucide**。

### 受影响模块

- `frontend/src/domains/ol/layer/components/LayerControlPanel.vue`（模板 + scoped 样式）
- `frontend/src/domains/ol/layer/components/LayerControlPanel.ts`（`Instance` 状态与方法）
- 文档：根 README、CHANGELOG、本日志

### 候选方案对比

| 方案 | 做法 | 优点 | 缺点 | 结论 |
|---|---|---|---|---|
| **A 面板折叠** | 新增折叠钮，收起后整面板缩为右上角小胶囊（显示当前底图 + 展开箭头） | 真正释放地图视野；折叠态仍可识别当前底图；桌面/移动通用 | 需处理折叠时弹层残留 | **选定** |
| B 仅隐藏控件行 | 折叠只收起 `main-row` | 改动最小 | 搜索框与面板底板仍占位，视野收益有限 | 弃用 |
| C 照搬文本 `«` | 用 `<span>«</span>` 作图标 | 与示例字面一致 | 违反 §2/§3 图标规范；跨平台字形不一致 | 弃用 |

### 选定方案的关键决策

1. **折叠态呈现**：收起后 `.layer-switcher` 缩为胶囊（图层图标 + 当前底图名 + `ChevronsLeft`），点击任意处恢复。用户中期明确纠正：**保留胶囊**，不要改成单个图标按钮。
2. **收起按钮只留一个图标**：展开态在 `controls-row` 末尾追加 `ChevronsRight`，与既有 `icon-toggle` 完全同款——**无边框、无底色、无分隔线**。用户中期纠正：初版的边框/底色/分隔线属多余装饰，已全部移除。
3. **图标语义**：`ChevronsRight`（收起）/ `ChevronsLeft`（展开），均为 `@lucide/vue@1.61.0` 已确认导出并在 `components` 注册（初次遗漏注册导致图标空白，已修复）。不使用文本 `«`。
4. **状态与副作用**：`isPanelCollapsed = ref(false)` 放在 `Instance`；折叠时同步关闭底图下拉、图层管理器、右键菜单，避免弹层残留。
5. **移动端基线**：胶囊触屏档 ≥40px、图标 glyph 同步放大；窄屏折叠态贴边且 `min-width:0`，避免挤占鹰眼图；控件行「经纬线」文字在窄屏隐藏为纯图标，消除拥挤。
6. **补齐 a11y**：`title` / `aria-label` / `aria-expanded`。

### Mermaid 图

```mermaid
stateDiagram-v2
    [*] --> 展开态
    展开态 --> 折叠态: 点击单个图标「收起图层面板」<br/>ChevronsRight
    折叠态 --> 展开态: 点击胶囊「展开图层面板」<br/>ChevronsLeft
    展开态 --> 展开态: 关闭下拉/图层管理器/右键菜单（折叠副作用）
    折叠态: 图层图标 + 当前底图名 + 展开箭头<br/>面板本体 v-show=false
    展开态: 搜索条 + 底图选择器 + 控制钮行<br/>折叠钮为纯图标，无分隔线/底色
```

---

## 二、测试方案

### Agent 已执行

| 项 | 命令 / 方式 | 结果 |
|---|---|---|
| 类型检查 | `vue-tsc --noEmit` | exit 0，0 错误 |
| 单测 | `vitest run` | 6 files / 24 tests 通过 |
| 浏览器实测 | Chrome DevTools，390×844 与 1280×800 | 展开/折叠往返正常；展开态折叠钮为纯 `»` 图标；折叠态胶囊含图层图标 + 当前底图名 + `«`；窄屏控件行无「经纬线」文字、无拥挤 |
| 交互回归 | 点击折叠 → 快照只剩「展开图层面板」按钮 → 再点击恢复完整面板 | 通过 |
| 图标渲染 | 元素截图确认折叠钮显示 `»`（初次遗漏 `ChevronsRight` 注册导致空白，已补注册后复验） | 通过 |

### 待用户实机验证

1. 真机触屏点击折叠钮与胶囊，确认命中区充足、无误触。
2. 在极窄屏（320px）确认控件行不换行、不挤占鹰眼图。

## 三、变更文件清单

| 路径 | 说明 |
|---|---|
| `frontend/src/domains/ol/layer/components/LayerControlPanel.ts` | 新增 `isPanelCollapsed` / `togglePanelCollapse`，注册 `ChevronsLeft` / `ChevronsRight` |
| `frontend/src/domains/ol/layer/components/LayerControlPanel.vue` | 模板新增折叠钮与折叠态胶囊；scoped 样式新增胶囊与触屏档；窄屏隐藏「经纬线」文字 |
| `frontend/src/domains/ol/components/MapControlsBar.vue` | 触屏态坐标栏缩放锚定右缘，修复展开后右边距膨胀 |
| `frontend/src/domains/cesium/components/CesiumContainer.vue` | Cesium 坐标栏同步锚定右缘，与 OL 对齐 |
| `README.md` | 版本三处更新为 V3.7.19，版本演进表首行新增摘要 |
| `Docs/Guide/CHANGELOG.md` | 顶部新增 V3.7.19 条目 |
| 本日志 | 本次任务分析与交接记录 |

## 四、遗留与风险

- 折叠状态不持久化，刷新页面后恢复展开；符合「临时收起地图视野」的定位，如需记忆可后续加 localStorage。
- `ChevronsRight` 首次漏注册导致图标空白，已通过元素截图发现并修复——同类新增图标务必同步 `components` 注册。
- 用户中期两次纠正设计方向：① 收起按钮只留一个图标；② 保留折叠态胶囊。最终实现按纠正后的要求。

