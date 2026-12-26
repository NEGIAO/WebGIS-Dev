# 修复 AI 影像重建第 4 步缺失第 3 步暂存 GeoTIFF 复用入口与自动衔接

> **日期与时间**：2026-12-26（11:24+08:00）
> **状态**：已完成（全量门禁、单测与构建通过；未 commit / 未 push）
> **关联范围**：`frontend/src/domains/common/data-import/components/GeorefStudio.{ts,vue}`、`GeorefVectorizeWorkbench.{ts,vue}`、`frontend/src/locales/{zh-CN,en-US}/misc.ts`、`frontend/tests/georef/georefStudioPanel.test.ts`

---

## 1. 问题现象与根因分析

用户完成第 3 步坐标重建后，顶部上下文胶囊已显示「已暂存 GeoTIFF」，但进入第 4 步「矢量化」后，文案提示「直接复用第 3 步后端暂存 GeoTIFF（免传大文件）」，下方输入区却仍为空白拖拽框，且没有任何复用按钮或入口。

**排查源码定位 3 处断点**：
1. **跨步切换未自动衔接**：仅第 3 步结果卡内的 `continueToVectorize()` 调用了 `vectorize.loadFromStagedRaster(...)`。通过吸底「下一步」按钮（`nextStep()`）、顶部「4 矢量化」页签（`jumpToStep(4)`）或键盘切换进入第 4 步时，`vectorize.stagedRaster.value` 保持 `null`。
2. **第 4 步工作台缺少显式复用入口**：`GeorefVectorizeWorkbench` 仅在 `controller.stagedRaster.value` **已被绑定**后展示已复用卡，没有接收 `availableStagedRaster` prop，也不提供「复用第 3 步 GeoTIFF」按钮（例如用户点「改用本地文件」退出、或先上传本地图后想切回第 3 步缓存时无处可点）。
3. **重算升级过期 `rasterId`**：用户回到第 3 步重新重建生成新的 `rasterId` 后，经页签或「下一步」回到第 4 步时，旧绑定 `vectorize.stagedRaster` 未自动升级到最新 `rasterId`。

---

## 2. 选定方案（自动衔接 + 显式复用入口双保险）

1. **双语 i18n 键（对称新增）**：在 `locales/{zh-CN,en-US}/misc.ts` 的 `georef` 下新增 `stagedAvailableTitle` 与 `stagedReuseBtn`。
2. **`GeorefStudio.{ts,vue}` 自动衔接与状态同步**：
   - 新增 `availableStep3StagedRaster` 计算属性、`dismissedStagedRasterId` 记忆、`reuseStep3StagedRaster` / `onDismissStagedRaster` 箭头函数方法与 `syncStep3StagedIntoStep4()` 辅助。
   - 切到第 4 步（`jumpToStep(4)`、`nextStep()`、键盘导航）或在停留在第 4 步时产生新的 `lastRestoredRaster`：
     - 若当前已绑定的 `stagedRaster.rasterId` 与最新第 3 步不同，自动升级到最新 `rasterId`；
     - 若当前无本地文件、且用户未对该 `rasterId` 点过「改用本地文件」，自动绑定并触发预检；
     - 若用户已点过「改用本地文件」或已有本地 `imageFile`，不强行覆盖，保留显式复用卡供随时一键切换。
   - `continueToVectorize()` 先调用 `reuseStep3StagedRaster()` 再 `jumpToStep(4)`，不会重复触发 `inspect`。
3. **`GeorefVectorizeWorkbench.{ts,vue}` 显式复用入口卡**：
   - 新增可选 prop `availableStagedRaster` 与 emits `['use-staged', 'clear-staged']`。
   - 当第 3 步存在暂存 GeoTIFF 且尚未绑定为当前 `controller.stagedRaster` 时，在「影像输入与预检」卡片顶部展示 `.vw-staged-card.is-available` 与「复用第 3 步 GeoTIFF」主按钮（支持 `@media (pointer: coarse)` ≥ 40px 触屏热区，零硬编码 hex）。
   - 现有已复用卡的「改用本地文件」按钮改走 `onClearStagedRaster`，通知父组件记录 `dismissedStagedRasterId`。

---

## 3. 验收标准

- 新增单测回归覆盖：`nextStep()` / `jumpToStep(4)` 自动衔接且仅预检 1 次、`continueToVectorize()` 不重复预检、点击「改用本地文件」后往返切换不强绑、本地已有文件不被覆盖、新 `rasterId` 自动升级、`GeorefVectorizeWorkbench` 独立渲染复用按钮并触发预检。
- 全量 9 项仓库门禁（含 `CheckBundleBudget.py`、`CheckVueParadigm.py`、`CheckUiConventions.py`、`CheckArchGuardrails.py`）与前端 `typecheck` / `eslint` / `vitest` / `build` 全部退出码 0。

---

## 4. 变更与验证记录

- **改动文件**：
  - `frontend/src/locales/zh-CN/misc.ts`、`frontend/src/locales/en-US/misc.ts`（对称新增 `georef.stagedAvailableTitle`、`georef.stagedReuseBtn`）
  - `frontend/src/domains/common/data-import/components/GeorefStudio.ts`、`GeorefStudio.vue`（新增 `availableStep3StagedRaster`、`dismissedStagedRasterId`、`reuseStep3StagedRaster`、`onDismissStagedRaster`、`syncStep3StagedIntoStep4()`，打通 `jumpToStep(4)` / `nextStep()` / 键盘导航 / `lastRestoredRaster` 变更同步与 `continueToVectorize()` 去重）
  - `frontend/src/domains/common/data-import/components/GeorefVectorizeWorkbench.ts`、`GeorefVectorizeWorkbench.vue`（新增 `availableStagedRaster` prop、`use-staged`/`clear-staged` emits、`hasReusableStagedRaster` 与 `.vw-staged-card.is-available` 显式复用卡及触屏 `>=40px` 规则）
  - `frontend/tests/georef/georefStudioPanel.test.ts`（新增自动衔接、去重预检、退出记忆与显式再复用、本地文件不覆盖、新 `rasterId` 自动升级及工作台复用按钮渲染回归测试）

### Automated Verified（全部退出码 0）

- **仓库门禁（9/9 通过）**：
  - `python Scripts/CheckStructureTree.py --quiet`：PASS（`1049(985 唯一)` / 磁盘 `1049(985 唯一)` · 漏登记 `0` · 幽灵 `0` · 漂移 `0`）
  - `python Scripts/CheckDocumentation.py --quiet`：PASS（后端 `203/203` · TODO `46` · 漏索引 `0`）
  - `python Scripts/CheckConfigRegistry.py -q`：PASS
  - `python Scripts/CheckDomainDeps.py frontend/src`：PASS（`TOTAL: 0`）
  - `python Scripts/CheckVueParadigm.py frontend/src`：PASS（`90` 个组件全部通过）
  - `python Scripts/CheckUiConventions.py`：PASS（`z-index: 0/0` · `<select>: 0/0` · `<svg>: 12/12` · 硬编码 hex `166/172 ↓`）
  - `python Scripts/CheckVersionConsistency.py`：PASS（`V3.7.55` · README 三处 + CHANGELOG 一致，版本表 3 行）
  - `python Scripts/CheckArchGuardrails.py --quiet`：PASS（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=22/23 · PY>850=2/2`）
  - `python Scripts/CheckBundleBudget.py`：PASS（`cesium_container_gzip_kb` `186.20` `+0.00`、`entry_closure_gzip_kb` `85.26` `-0.01 TIGHTEN`、`entry_js_gzip_kb` `23.79` `+0.00`、`home_view_gzip_kb` `203.79` `+0.00`、`landing_view_gzip_kb` `13.78` `+0.00`）
- **前端检查（`frontend/`）**：
  - `npm run typecheck`：PASS
  - `npx eslint src --max-warnings=0`：PASS
  - `npx vitest run`：PASS（`182` 个测试文件，`1237` 个测试全部通过，耗时 `10.70s`）
  - `npm run build`：PASS（`built in 8.95s`；懒加载分片 `GeorefStudio-DEjU0N1O.js` `120.49 kB │ gzip: 31.38 kB`）

### Needs Real-Device / Manual Verification

- 真实浏览器完成第 3 步 GeoTIFF 重建后，分别验证：① 点「下一步」或顶部「4 矢量化」tab 自动带上第 3 步暂存 GeoTIFF 并预检；② 点「改用本地文件」后卡片切换为显式「复用第 3 步 GeoTIFF」按钮且往返步骤不会强行覆盖；③ 第 3 步重新重建新 GeoTIFF 后切回第 4 步自动升级到新缓存；④ 移动端触屏下按钮热区 `>=40px`。
