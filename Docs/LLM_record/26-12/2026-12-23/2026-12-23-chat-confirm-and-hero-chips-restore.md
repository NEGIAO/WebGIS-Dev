# 聊天清空双击确认与 Hero 快捷指令胶囊布局恢复优化

- **日期**：2026-12-23
- **范围**：`frontend/src/domains/common/chat/components/ChatPanelContent.{ts,vue}`、`frontend/src/domains/common/chat/components/ChatMessageList.{ts,vue}`
- **状态**：已完成（自动化门禁与测试全部通过，待人工视觉复验）

---

## 一、用户反馈与调整目标

1. **恢复单击提示 + 双击确认交互**：
   - 此前将 `clearHistory` 与 `deleteSession` 改为弹出 `UiDialog` 模态确认框（`confirm()`），用户更偏好原本「单击弹出 warning message、3 秒内再次点击执行清除」的轻量无打断交互。
   - 方案：`clearHistory` 与 `deleteSession` 均恢复为单击 toast 提示 + 3s 内再次点击确认；清空按钮在 armed 态增加轻微危险色高亮视觉提示，卸载时清理定时器。
2. **恢复 Hero 快捷指令居中胶囊布局并优化视觉**：
   - 此前将空状态 5 条快捷指令改成了全宽两行卡片纵排（占高度过高），用户希望恢复截图所示的居中 `flex-wrap` 药丸胶囊排布并提升精致度。
   - 方案：恢复 `hero-chips` 居中折行胶囊布局；移除厚重贴纸边框，改用品牌环状阴影 + 双层柔和浮起投影、左侧精巧 `@lucide/vue` 图标、hover 轻抬升与微底色晕染、active 按压缩放、`focus-visible` 焦点环、触屏 `pointer: coarse` ≥40px 命中区，全程纯主题令牌兼容绿/蓝双主题。

---

## 二、受影响文件与验收标准

- **修改**：
  - `frontend/src/domains/common/chat/components/ChatPanelContent.ts`
  - `frontend/src/domains/common/chat/components/ChatPanelContent.vue`
  - `frontend/src/domains/common/chat/components/ChatMessageList.ts`
  - `frontend/src/domains/common/chat/components/ChatMessageList.vue`
- **验收**：
  - 仓库 7 项门禁全绿（无 `hardcoded_hex` 回升、Vue 范式通过）。
  - 前端 `npm run typecheck`、`npx eslint src/domains/common/chat --max-warnings=0`、相关 `vitest` 用例全绿。
  - 人工核验：清空历史/删除会话双击确认流畅；空态 Hero 快捷指令居中胶囊排版及双主题悬停手感。

---

## 三、执行与验证结果

### Automated Verified（已自动化通过）

1. **全仓 7 项静态门禁（退出码全部为 0）**：
   - `python Scripts/CheckStructureTree.py --quiet` → 920/920 漏登记 0 · 幽灵条目 0
   - `python Scripts/CheckDocumentation.py --quiet` → 后端 143/143 · TODO 索引 46/46 · 漏登记 0
   - `python Scripts/CheckConfigRegistry.py -q` → 通过
   - `python Scripts/CheckDomainDeps.py frontend/src` → `TOTAL: 0`
   - `python Scripts/CheckVueParadigm.py frontend/src` → 范式化组件 89 个全部通过
   - `python Scripts/CheckUiConventions.py` → 通过（`hardcoded_hex: 606`, `inline_svg: 12`, `select: 0`, `z_index: 0`）
   - `python Scripts/CheckVersionConsistency.py` → `V3.7.44` 一致通过
2. **前端检查与测试（`frontend/`）**：
   - `npm run typecheck` → **exit 0（0 errors）**
   - `npx eslint src/domains/common/chat --max-warnings=0` → **exit 0（0 warnings / 0 errors）**
   - `npx vitest run tests/ui/chatEnhancements.test.ts tests/ui/chatWelcomeRebuild.test.ts tests/ui/uiPrimitives.test.ts` → **3 files / 20 tests passed**

### Needs Real-Device / Manual Verification（待人工 / 真机复验）

- 点击清空历史 / 删除会话按钮：首次弹出 warning 提示并高亮清空按钮，3 秒内再次点击执行删除/清空，超时自动复位。
- 绿/蓝双主题下空态 Hero 居中折行胶囊（`.suggestion-chip`）排版、悬停抬升光晕与移动端 ≥40px 触控区。
