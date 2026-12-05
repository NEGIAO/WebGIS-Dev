# 2026-12-05 用户中心管理后台页签恢复随滚动隐藏

- 日期与时间：2026-12-05 09:50
- 任务等级：L2
- 目标版本：V3.7.23（本批归并；内部迭代号原为 V3.7.24，实施时按序递增，提交前统一归并为 V3.7.23）

> **版本归并说明**：本日志所属改动与同批天地图 MVT 主题族、HF OAuth 头像修复、登录页开发提示一并归并为唯一版本 **V3.7.23**，详见 [CHANGELOG](../../../Guide/CHANGELOG.md)。日志内容按当时实施过程记录，不回溯改写。

## 问题分析

### 核心症状

用户中心弹层内的管理后台页签栏（`<div class="tabs-nav" role="tablist" aria-label="管理后台页签">`）在滚动面板内容时始终置顶常驻，不随内容向上滑出视野。用户明确反馈「这个是在用户中心的，应该滑动隐藏的，怎么搞成了置顶了啊」。

### 根本原因

V3.7.22「滚动归属统一」重构把面板滚动交给宿主 `.panel-body` 后，为防止长表格 / 长配置页滚到下方时失去导航入口，在 `AdminControlPanel.vue` 的 `.tabs-nav` 上加了 `position: sticky; top: 0; z-index: 2`。该历史决策与用户当前期望的「滑动隐藏」体验冲突。

### 受影响模块

| 模块 | 文件 | 影响 |
|---|---|---|
| 用户中心 · 管理后台 | `frontend/src/domains/common/user/components/AdminControlPanel.vue` | tab 栏 sticky 常驻 |
| 用户中心 · API 管理 | `ApiManagementPanel.vue` | `.tabs-nav` 原本无 sticky，不受影响 |

### 候选方案对比

| 方案 | 做法 | 优点 | 缺点 | 结论 |
|---|---|---|---|---|
| A. 保留 sticky，调小 z-index | 只在滚动时降低层叠 | 保留导航可达性 | 仍常驻，未解决用户核心诉求 | 否决 |
| B. 移除 sticky | 删除 `position: sticky` / `top` / `z-index` | 完全符合「滑动隐藏」 | 长表格滚到底部需滚回顶部切页签 | **采纳**（用户明确指令） |
| C. 滚动方向感知自动隐藏 | 监听滚动方向，向下隐藏向上显示 | 体验最佳 | 需新增逻辑与状态，超出本次范围 | 否决（后续可考虑） |

### 优先级依据

按 Force_command §0 冲突裁决：用户在当前会话的明确指令优先级高于历史架构决策（V3.7.22），故执行方案 B，并在日志中记录对历史决策的覆盖。

## 修改内容

`AdminControlPanel.vue` 的 `.tabs-nav`：移除 `position: sticky` / `top: 0` / `z-index: 2` 三行，重写注释说明「用户偏好滑动隐藏而非常驻置顶」。保留：

- `overflow-x: auto`：窄面板下页签横向滚动能力
- `flex-shrink: 0`：防止页签在 flex 布局中被压缩
- `margin: 0 0 10px`：与内容间距

## 修改原因

用户明确要求页签随面板内容滚动隐藏，恢复重构前的自然滚动体验。

## 影响范围

仅用户中心「管理后台」页签栏的纵向滚动行为。局部表格内的 `.rows-info-bar` 与 `.data-table thead` sticky（分别服务于表格信息条与表头）保持不变；`ApiManagementPanel.vue` 的页签栏无 sticky，不受影响。

## 解决方案

采纳方案 B，最小改动移除三条 CSS 声明。

## 性能指标

未实测（纯 CSS 属性移除，无渲染开销变化）。

## 测试方案

**Agent 已执行**：
- `npm run typecheck`（vue-tsc --noEmit）— 0 错误
- `npx eslint AdminControlPanel.vue` — 0 error
- `npm run build`（vite build）— 通过
- `python Scripts/CheckStructureTree.py` — 781/781，漏登记 0，幽灵条目 0
- `python Scripts/CheckConfigRegistry.py` — B1–B4 / F1–F3 全绿

**待用户实机验证**：
1. 打开用户中心 → 管理后台，向下滚动内容，页签栏应随内容一起向上滑出视野，不再置顶
2. 向上滚回顶部，页签栏应重新出现
3. 窄面板下页签横向拖拽滚动仍正常

## 变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/common/user/components/AdminControlPanel.vue` | 移除 `.tabs-nav` sticky 三行并更新注释 |
| `README.md` | 版本号三处更新（本批归并为 V3.7.23） |
| `Docs/Guide/CHANGELOG.md` | 顶部追加 V3.7.23 条目（本批归并） |
| `Docs/LLM_record/26-12/2026-12-05/2026-12-05-unsticky-admin-tabs.md` | 本文 |

## 遗留与风险

长表格 / 长配置页滚到下方时，切换页签需先滚回顶部。若用户后续认为此可达性缺失不可接受，可参考方案 C 实现「向下隐藏 / 向上显示」的滚动方向感知页签栏（需新增滚动监听与状态，按 L2 另立任务）。
