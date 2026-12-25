# 共享资源目录树文件夹默认折叠

- **日期**: 2026-12-25
- **基准版本**: `V3.7.50`（不递增版本号）
- **状态**: 已完成并通过自动化验证（待浏览器/手工回归）

## 1. 任务目标与验收标准

- **目标**: 首次打开并加载「共享资源」目录树时，所有文件夹节点（含嵌套子文件夹，如 `河南大学金明校区`）默认处于关闭/折叠状态，仅在用户主动点击后展开。
- **验收标准**:
  1. 文件夹节点初始化默认 `expanded.value === false`（显示关闭的文件夹图标、未旋转的箭头并隐藏子节点列表）。
  2. 点击展开/收起按钮或文件夹标题（`toggleFolder()`）可正常展开与折叠，且递归子文件夹初始化同样为 `false`。
  3. 当 `props.node` 切换为不同 `id` 的文件夹或切换为 `file` 节点时，`expanded.value` 自动重置为 `false`。
  4. 当同 `id` 文件夹对象引用刷新但未更换 `id` 时，保留用户当前已展开/折叠状态。
  5. 通过前端单测、`typecheck`、`eslint` 及仓库相关一致性门禁（`CheckStructureTree`、`CheckDocumentation`、`CheckDomainDeps`、`CheckVueParadigm`、`CheckUiConventions`、`CheckArchGuardrails`）。

## 2. 根因与影响分析

- `frontend/src/domains/common/layer-tree/components/SharedResourceTreeItem.ts`：
  - 第 23 行初始化 `this.expanded = ref(true)`；
  - 第 40–49 行 `watch(() => props.node, ...)` 对所有 `type === 'folder'` 节点无条件赋值 `this.expanded.value = true`。
- 模板 `SharedResourceTreeItem.vue` 本身已完整支持 `expanded === false`（显示关闭的 `<Folder>`、未旋转的 `<ChevronRight>` 并隐藏 `.shared-tree-children`）。
- `TOCUploadAndSharedSection.vue` 中扫描期间会通过 `v-if="sharedLoader.isScanning.value"` 卸载目录树并在扫描结束后重新挂载，因此修改 `SharedResourceTreeItem.ts` 即可覆盖首次加载与刷新重新加载；且全仓仅 `TOCUploadAndSharedSection.vue` 使用 `SharedResourceTreeItem.vue`。

## 3. 选定方案

1. 修改 `frontend/src/domains/common/layer-tree/components/SharedResourceTreeItem.ts`：
   - 将 `this.expanded = ref(true)` 改为 `this.expanded = ref(false)`；
   - 将 `watch(() => props.node, ...)` 改为监听 `[props.node?.id, props.node?.type] as const`，仅在 `nextType !== 'folder'` 或 `id` 发生变化时将 `expanded.value` 重置为 `false`，同 `id` 刷新对象引用时保留当前展开态。
   - 不改动 `SharedResourceTreeItem.vue` 及其他公开 props/emits/方法。
2. 新增行为单测 `frontend/tests/layer-tree/sharedResourceTreeItem.test.ts` 覆盖默认折叠、切换、子文件夹默认值、换 `id`/切 `file` 重置以及同 `id` 刷新保态。
3. 同步更新 `Docs/Guide/project-structure.md` 的 `2026-12-25/` 目录清单与篇数计数。
4. 不执行 Git 暂存/提交/推送，不修改既有暂存改动与版本号文件。

## 4. 改动文件清单

- `frontend/src/domains/common/layer-tree/components/SharedResourceTreeItem.ts`（默认折叠 + 按 `[id, type]` 重置）
- `frontend/tests/layer-tree/sharedResourceTreeItem.test.ts`（新增 4 项行为单测）
- `Docs/Guide/project-structure.md`（登记本日志并更新 `2026-12-25/` 篇数 `13 篇` → `14 篇`）
- `Docs/LLM_record/26-12/2026-12-25/2026-12-25-shared-resource-folders-default-collapsed.md`（本日志）

## 5. 实测验证结果

### Automated Verified
- **定向前端单测**：`npx vitest run tests/layer-tree/sharedResourceTreeItem.test.ts tests/layer-tree/tocTabState.test.ts tests/ui/uxInteractionClosure.test.ts` → `Test Files 3 passed (3)` / `Tests 9 passed (9)`（`467ms`，退出码 `0`）
- **类型检查**：`npm run typecheck`（`vue-tsc --noEmit`）→ 退出码 `0`
- **ESLint**：`npx eslint src --max-warnings=0` → 退出码 `0`
- **全量前端单测**：`npx vitest run` → `Test Files 173 passed (173)` / `Tests 1156 passed (1156)`（`10.01s`，退出码 `0`）
- **仓库门禁（6/6 通过，均退出码 `0`）**：
  - `python Scripts/CheckStructureTree.py --quiet`：`文档条目 1032(968 唯一) · 磁盘文件 1032(968 唯一) · 漏登记 0 · 幽灵条目 0 · 同名计数漂移 0`
  - `python Scripts/CheckDocumentation.py --quiet`：`文档 193 · 磁盘 193 · 漏登记 0 · 幽灵条目 0`、`顶层方案 46 · 漏索引 0`
  - `python Scripts/CheckDomainDeps.py frontend/src`：`TOTAL: 0`
  - `python Scripts/CheckVueParadigm.py frontend/src`：`范式化组件：89 个` 全部通过
  - `python Scripts/CheckUiConventions.py`：`z-index 0/0`、`原生 <select> 0/0`、`内联 <svg> 12/12`、`硬编码十六进制色值 172/172`
  - `python Scripts/CheckArchGuardrails.py --quiet`：`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`

### Needs Real-Device / Manual Verification
- 浏览器内首次打开 TOC「共享资源」自动扫描完成后，确认 `河南大学金明校区` 等文件夹默认处于关闭/折叠状态（箭头未旋转、显示关闭文件夹图标、子节点隐藏），点击文件夹行或箭头可正常展开/收起；点击「加载资源」刷新后亦保持默认折叠。

## 6. 遗留与风险

- 无。未改动 `SharedResourceTreeItem.vue` 模板、未触碰 Git 暂存区或版本号文件。
