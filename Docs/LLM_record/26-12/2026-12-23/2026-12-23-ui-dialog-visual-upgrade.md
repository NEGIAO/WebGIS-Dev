# UiDialog 与 UiConfirmHost 视觉升级

- **日期**：2026-12-23
- **范围**：`frontend/src/domains/common/ui/UiDialog.{ts,vue}`、`frontend/src/domains/common/ui/UiConfirmHost.{ts,vue}`、`Scripts/ui-conventions-baseline.json`（仅当指标下降时收紧）
- **状态**：已完成（自动化门禁与测试全部通过，待真机/人工视觉复验）

---

## 一、现状问题与根因分析

1. **视觉过于平淡**：
   - `UiDialog` 仅使用 2% 透明淡底头尾与纯文字标题，缺乏语义图标徽章、顶部色带锚点、经纬网格底纹和分层高光投影，与项目 `ui-panel-theme.css` / `LayerPropertiesDialog` 的制图视觉基因脱节。
   - `UiConfirmHost` 未传递语义图标与语气色（危险/常规确认视觉无区分），按钮仍为扁平小矩形，主操作缺乏品牌渐变与按压/悬停层次。
2. **令牌与层级不足**：
   - `UiDialog.vue` 与 `UiConfirmHost.vue` 内存在多处 `var(--token, #hex)` 硬编码十六进制色值回退（`CheckUiConventions.py` 计入棘轮指标）。
   - `UiDialog` 缺少 `layer="modal-high"` 支持，全局确认框在模态框上方弹出时缺少层级保障。

---

## 二、选定方案（100% 向后兼容）

- **`UiDialog.{ts,vue}`**：
  - 新增可选 Props：`subtitle?: string`、`tone?: 'default' | 'brand' | 'danger' | 'warning'`、`layer?: 'modal' | 'modal-high'`（全部使用自有 `computed` 属性暴露给模板）。
  - 外壳升级为 `16px` 圆角、去描边、四层投影（内白高光环 + 外部接触环 + 近距软影 + 远距浮影）；遮罩使用 `backdrop-filter: blur(6px) saturate(1.15)`。
  - 默认头部升级：顶部 3px 语气色渐变条（`::before`）、柔和语气色渐变底、静态 20px 经纬网格纹理（`::after`，不参与 `transform`/动画以兼容 iOS Safari）、可选 `#icon` 方圆徽章插槽、`subtitle` 副标题、磨砂关闭钮（触屏 `pointer: coarse` ≥40px）。
  - 页脚采用 `--bg-secondary` + 顶部内阴影发丝线；入场/退场使用 `cubic-bezier(0.22, 1, 0.36, 1)`，兼容 `prefers-reduced-motion`。
  - 彻底清除 CSS 中所有裸十六进制色值（零 `hardcoded_hex`）、零 `transition: all`。
- **`UiConfirmHost.{ts,vue}`**：
  - 按 `state.danger` 自动传递 `tone="danger" | "brand"`、`layer="modal-high"`、`:show-close="true"`。
  - 通过 `#icon` 插槽渲染 `@lucide/vue` 的 `AlertTriangle` / `CircleHelp`。
  - 升级正文排版与圆角按钮（取消钮柔和中性底，主确认/危险按钮品牌渐变 + 投影 + hover 抬升 + active 缩放，触屏 ≥40px）。

---

## 三、受影响文件与验收标准

- **修改**：
  - `frontend/src/domains/common/ui/UiDialog.ts`
  - `frontend/src/domains/common/ui/UiDialog.vue`
  - `frontend/src/domains/common/ui/UiConfirmHost.ts`
  - `frontend/src/domains/common/ui/UiConfirmHost.vue`
- **兼容性**：不破坏 `LayerPropertiesDialog`（自定义 `#header`）、`PresenceVerificationModal` 与 `confirm()` 的现有用法。
- **验收**：
  - 7 项仓库门禁全部通过（无 `hardcoded_hex` 新增，预期下降并 `--update`）。
  - 前端 `npm run typecheck`、`npx eslint src/domains/common/ui --max-warnings=0`、`npx vitest run` 全绿。
  - 真机/人工：绿/蓝主题下常规确认、危险确认、`LayerPropertiesDialog`、`PresenceVerificationModal` 的观感与移动端触控复验。

---

## 四、执行与验证结果

### Automated Verified（已自动化通过）

1. **全仓 7 项静态门禁（退出码全部为 0）**：
   - `python Scripts/CheckStructureTree.py --quiet` → 920/920 漏登记 0 · 幽灵条目 0
   - `python Scripts/CheckDocumentation.py --quiet` → 后端 143/143 · TODO 索引 46/46 · 漏登记 0
   - `python Scripts/CheckConfigRegistry.py -q` → 通过
   - `python Scripts/CheckDomainDeps.py frontend/src` → `TOTAL: 0`
   - `python Scripts/CheckVueParadigm.py frontend/src` → 范式化组件 89 个全部通过
   - `python Scripts/CheckUiConventions.py` → 通过；`hardcoded_hex` 由 `613` 降至 **`606`**，已执行 `--update` 更新 [ui-conventions-baseline.json](../../../../Scripts/ui-conventions-baseline.json)（`z_index: 0`, `select: 0`, `inline_svg: 12`, `hardcoded_hex: 606`）
   - `python Scripts/CheckVersionConsistency.py` → `V3.7.44` 一致通过
2. **前端检查与测试（`frontend/`）**：
   - `npm run typecheck` → **exit 0（0 errors）**
   - `npx eslint src/domains/common/ui --max-warnings=0` → **exit 0（0 warnings / 0 errors）**
   - `npx vitest run` → **141 test files passed / 988 tests passed**（含 `tests/ui/uiPrimitives.test.ts` 9 passed）

### Needs Real-Device / Manual Verification（待人工 / 真机复验）

- 绿/蓝双主题下 `UiConfirmHost`（常规 `brand` 确认框与危险 `danger` 删除确认框）视觉层次、顶部色带、经纬网格微纹理及按钮悬停/按压手感。
- `LayerPropertiesDialog`（自定义 `#header` 覆盖默认头栏）与 `PresenceVerificationModal` 兼容性与外观确认。
- 移动端真机（iOS Safari / Android）遮罩模糊性能、`mask-image` 静态网格无异常黑块、以及 ≥40px 触控热区。
