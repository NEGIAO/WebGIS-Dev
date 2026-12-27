# BuildingFetchPanel 合规确认框 Teleport 到 body 修复移动端限域

- **日期**：2026-12-26
- **问题**：移动端打开 `building-compliance-dialog-title`（建筑抓取合规确认对话框）时，对话框被限制在 `SidePanel` 内部，未能覆盖整个屏幕。
- **根因**：`BuildingFetchPanel.vue` 中的 `.bf-dialog-backdrop` 虽然使用了 `position: fixed; inset: 0;`，但未通过 `<Teleport to="body">` 挂载，受 `SidePanel` 层叠/包含块（`transform`/`backdrop-filter`）影响而被限域在侧栏内。

## 修改方案

- 在 `frontend/src/domains/common/data-import/components/BuildingFetchPanel.vue` 中用 `<Teleport to="body">` 包裹合规确认对话框 `.bf-dialog-backdrop`。
- 确认 `.bf-dialog` 及 `.panel-btn` / `.panel-btn-ghost` / `.panel-btn-primary` 均使用全局 `:root` 主题变量与 `tool-panel-theme.css`（含 `@media (pointer: coarse)` 40px 触控热区），`Teleport` 后样式与 `data-v-*` 作用域保持完整。

## 验证结果

- **Automated Verified**：
  - `npx eslint src/domains/common/data-import/components/BuildingFetchPanel.vue --max-warnings=0` 通过（exit code 0）；
  - `npm run typecheck`（`vue-tsc --noEmit`）通过（exit code 0）；
  - `python Scripts/CheckUiConventions.py` 与 `python Scripts/CheckVueParadigm.py frontend/src` 均通过（exit code 0）。
- **Needs Real-Device / Manual Verification**：
  - 移动端打开建筑白模抓取面板并触发首次合规确认框，确认遮罩覆盖全屏、对话框居中显示且两个按钮触控正常。
