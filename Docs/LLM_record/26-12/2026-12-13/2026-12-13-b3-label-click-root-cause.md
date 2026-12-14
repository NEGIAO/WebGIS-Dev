# 2026-12-13 B3 编辑目标换选不跟随：图层名点击被拦截

- 日期与时间：2026-12-13 21:45
- 任务等级：L2（用户复测确认 B3 稳定复现，前次修复未命中真因）
- 归属版本：V3.7.33（按用户确认，本批并入该版本，不顺延）

## 问题分析

### 用户验收原文归纳

- A4 已修复：浅色胶囊应用后关/开标注，圆角白底板完整回来，显示背景保持勾选，无 NULL。
- B3 稳定复现：TOC 点选 HENU湖泊 → 打开样式页，编辑目标仍停在 HENU建筑 (116)；点回建筑"看着对"只因它本来就是目标。来回两轮均不跟随。
- A1 光晕无底板、TOC 右键标注开关即时同步均正常；URL `?v=3.7.33` 为热更新未刷版本号，非缺陷。

### 前次修复为何未命中

前次（日志 `2026-12-13-label-recipe-and-toc-follow.md`）把 TOC 单击活动层从 `LayerPanel` 本地 ref 提升到 `useLayerStore.activeTocLayerId`，并让 `TOCStyleTab` 的 watch 监听它。静态链路（`TOCTreeItem → LayerPanel → TOCPanel → SidePanel → HomeView.handleLayerSelected → setActiveTocLayer`、`watch → setStyleTarget`）逐段核对全部正确，且 store 级复现测试证明：只要 `activeTocLayerId` 变化，编辑目标必然跟随。因此问题不在 watch、不在 store、不在事件转发，而在**上游事件根本没发出**。

### 根本原因

`TOCTreeItem.vue` 模板中，图层名在 `.row-label` 容器内，绑了 `@click.stop="handleLabelClick"`（第 70–73 行）。`.stop` 阻止事件冒泡到外层 `.toc-row` 的 `@click="handlePrimaryClick"`（第 17 行）。而 `handleLabelClick`（`TOCTreeItem.ts:360`）对 `node.type === 'layer'` 分支**什么都不做**（仅处理 folder 的触屏展开）：

```
public handleLabelClick = () => {
    if (this.props.node.type === 'folder' && this.isCoarsePointer && !this.props.searchActive) {
        this.mobileExpanded.value = !this.mobileExpanded.value;
    }
};
```

用户"点选图层"的直觉操作是点**图层名文字**，命中的是 `.row-label` → `handleLabelClick` → 不发 `layer-selected` → `activeTocLayerId` 不更新 → 样式页目标不跟随。只有点到行内其它空白区域（图标旁、状态位）才冒泡到 `handlePrimaryClick` 发出 `layer-selected`，这就是"首次偶尔对、之后点名字不对"的现象来源，也与用户"点回建筑看着对（本就是目标）"完全吻合。

### 受影响模块

- `TOCTreeItem.ts`：`handleLabelClick` 缺 layer 分支（缺陷点，单点修复）。
- `TOCStyleTab.ts` / `useLayerStore.ts` / `useHomeTocAndAttributeActions.ts`：前次改动均正确，无需再动。

### 候选方案对比

| 方案 | 评价 |
|---|---|
| A. 去掉 `.row-label` 的 `@click.stop`，让点击冒泡到 `handlePrimaryClick` | 改动最小，但 folder 触屏展开依赖 `handleLabelClick`，去掉 `.stop` 会让 folder 名字点击触发两次（自身 + 父行），且触屏行为改变 |
| B. `handleLabelClick` 对 layer 节点补发 `layer-selected`，与 `handlePrimaryClick` 同源；folder 分支保持不变 | 精准覆盖"点名字"场景，folder 触屏语义不变，两处入口共用同一 emit 口径，改一处 |
| C. 在样式页用 `props.selectedLayerIds` 兜底 | 复选框多选列表，普通单击不填它，无效 |

### 选定方案

B。layer 节点点名字与点行空白走同一条 `layer-selected` emit；folder 分支原样保留。

## 测试方案

### Agent 已执行

- 新增 `frontend/tests/layer-tree/b3FollowRepro.test.ts`，2 例：
  1. 组件级：直接构造 `TOCTreeItem.Instance`，调用 `handleLabelClick` 断言 layer 节点发出 `layer-selected`、folder 节点不发出；
  2. store 级：`activeTocLayerId` 从建筑切湖泊后 `selectedEditLayerId` 跟随。
- 逐段静态核对事件链 `TOCTreeItem → LayerPanel → TOCPanel → SidePanel → HomeView.handleLayerSelected → setActiveTocLayer` 全部正确，排除 watch/store/转发层。
- `npm run typecheck` 0 错误；`npm test` 全量 399/399 通过。
- 三门禁与红线自查见交接块。

### 待用户实机验证

- TOC 点 HENU湖泊的**图层名文字** → 打开样式页，编辑目标应切到 HENU湖泊。
- 再点 HENU建筑名字 → 目标切回建筑。
- 点行空白区域同样跟随（回归 `handlePrimaryClick` 未被破坏）。
- folder 名字点击（触屏/桌面）展开行为不变。

## 变更文件清单

- `frontend/src/domains/common/layer-tree/components/TOCTreeItem.ts`（handleLabelClick 补 layer 分支）
- `frontend/tests/layer-tree/b3FollowRepro.test.ts`（新增，含组件级点击回归）
- `README.md` / `Docs/Guide/CHANGELOG.md`：并入 V3.7.33，不新增版本号

## 遗留与风险

- 本次仅改 layer 名字点击，不动 folder 触屏与复选框多选语义。
- 未执行任何 Git 写操作。
