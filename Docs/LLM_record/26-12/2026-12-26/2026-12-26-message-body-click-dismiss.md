# Message 含操作按钮吐司允许点击正文收起

- **日期**：2026-12-26
- **目标**：修复含交互按钮（如系统定位确认「允许移动 / 暂不」）的吐司提示禁止点击正文关闭的问题，让点击 `×`、正文或卡片任意非按钮区域均可直接结束倒计时并收起（仅点击绿色主按钮执行「允许」操作）。

## 根因与修改

1. `frontend/src/domains/common/shell/useMessageIslandMotion.ts`：`handleItemClick` 中存在拦截 `if (Array.isArray(item?.actions) && item.actions.length > 0) return;`，导致点击正文无法收起。移除该拦截，统一走 `requestClose(item?.id, { animated: true })`（会清除倒计时并触发 `onClose`）。
2. `frontend/src/domains/common/shell/Message.vue`：`clickable` 类原本排除了 `!hasActions(item)`，改为 `clickable: item.closable !== false`，使正文区域具备 `cursor: pointer` 与 hover/active 反馈。
3. `.toast-actions` 与按钮本身已有 `@click.stop`，点击「允许移动」仍正常执行 `action.onClick`（`settle(true)`）且不会误触发正文关闭。

## 验证结果

- **Automated Verified**：
  - `npx eslint src/domains/common/shell/useMessageIslandMotion.ts src/domains/common/shell/Message.vue --max-warnings=0` 通过（exit code 0）；
  - `npm run typecheck`（`vue-tsc --noEmit`）通过（exit code 0）；
  - `python Scripts/CheckDomainDeps.py frontend/src`（TOTAL: 0）与 `python Scripts/CheckVueParadigm.py frontend/src`（全部通过）。
- **Needs Real-Device / Manual Verification**：
  - 触发系统定位确认提示后，点击正文/标题/图标/空白边距应立即取消倒计时并收起（等价于「暂不」）；
  - 点击绿色「允许移动」按钮仍正常触发定位移动。
