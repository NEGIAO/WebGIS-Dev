# 遗留任务收口与暂存区 Code Review 修复（V3.7.30）

## 日期与时间
2026-12-12 18:15

## 任务等级
L2（承接已获用户批准的 L3 收口方案 [`Docs/TODO/2026-12-12-legacy-backlog-closeout-plan.md`](../../../TODO/2026-12-12-legacy-backlog-closeout-plan.md)，完成暂存区 Code Review 问题修复与第 5–6 步收尾交付；不新增架构变更、不执行任何 Git 写操作）

## 问题分析

暂存区共包含两批主线改动（`2026-12-12-legacy-backlog-closeout-plan.md` 与 `Docs/Architecture/2026-12-12-tdt-properties-alignment.md`），经全面 Code Review 与门禁实测，发现以下 5 类阻断/缺陷需在收口前修复：

1. **CR-1（P0 · 中文乱码与未接线 i18n 词条）**
   - **症状**：`frontend/src/locales/zh-CN/admin.ts` 新增的 14 个 `apiManagement.*` 键值全部损坏为 `??????`；`TOCPanel.vue` 中 `cgcs2000CrsPresets` 与 `utmCrsPresets` 选项标签间隔符 `·` 损坏为 `?`；同时 `ApiManagementPanel.ts/.vue` 的额度配置区域仍保留硬编码中文，未消费上述新增中英文词条。
   - **根因**：Windows PowerShell 默认编码写盘或批量替换引入编码损坏，且词条与组件模板接线未同步完成。
   - **受影响模块**：`frontend/src/locales/zh-CN/admin.ts`、`frontend/src/domains/common/user/components/ApiManagementPanel.{ts,vue}`、`frontend/src/domains/common/layer-tree/components/TOCPanel.vue`。

2. **CR-2（P0 · TOC 右键菜单内嵌 `<ThemedSelect>` 点击即关 Bug）**
   - **症状**：在 TOC 右键菜单点击 3D Tiles 材质切换下拉选项时，菜单直接关闭、无法完成材质切换。
   - **根因**：`ThemedSelect` 下拉弹层通过 `<Teleport to="body">` 挂载在 `.themed-select-menu` 中，不在 `TOCTreeItem` 的 `menuRef` DOM 子树内；而 `TOCTreeItem.ts` 的 `handleGlobalPointerDown` 在 `pointerdown` 捕获阶段仅判断 `menuEl.contains(event.target)`，导致点击选项前即关闭右键菜单并销毁 `<ThemedSelect>`。
   - **受影响模块**：`frontend/src/domains/common/layer-tree/components/TOCTreeItem.ts`。

3. **CR-3（P1 · `UiPopover` 默认高度被截断至 320px）**
   - **症状**：`useAnchoredPosition.ts` 将未指定 `maxHeight` 时的默认上限硬编码为 `320px`，导致 `UiPopover`（如 `TopBar` 的工具菜单、魔法菜单）在足够高的视口下也被强行压缩至 320px 并出现内部滚动条。
   - **根因**：`ThemedSelect` 的 300px 下拉高度约束与通用 `UiPopover` 定位几何耦合了默认 `320` 上限。
   - **受影响模块**：`frontend/src/domains/common/composables/ui/useAnchoredPosition.ts`、`frontend/src/domains/common/ui/UiPopover.ts`。

4. **CR-4（P2 · `UiMenu` 键盘首项回绕与 `ThemedSelect` 同值重复派发）**
   - **症状**：`UiMenu` 焦点不在菜单项内（`current === -1`）时按 `ArrowUp` 会算得 `-2` 导致索引越界或跳过最后一项；`ThemedSelect` 单选模式点击已选值时仍再次派发 `change`。
   - **受影响模块**：`frontend/src/domains/common/ui/UiMenu.ts`、`frontend/src/domains/common/ui/ThemedSelect.ts`、`frontend/tests/ui/uiPrimitives.test.ts`。

5. **CR-5（收尾门禁、跨域依赖与 SSOT 缺口）**
   - **症状**：`python Scripts/CheckStructureTree.py` 退出码 `1`，漏登记 11 个新增前端文件（且 `.github/workflows/pre-check.yml` 已将该脚本接入 PR CI）；`Scripts/CheckDomainDeps.py` 升级后检出 3 处跨域异步导入（`TOCPanel.ts -> @ol/components/MapDownloader.vue`、`SidePanel.ts -> @ol/routing/components/RoutePlannerPanel.vue`、`ControlsPanel.ts -> @cesium-domain/components/CesiumDrawMeasurePanel.vue`）；`backend-structure.md` 漏登记 `test_email_service_tls.py`；`project-structure.md` 未登记 `2026-12-12-tdt-properties-alignment.md`；根 `README.md` 与 `CHANGELOG.md` 仍停留在 `V3.7.29`；根目录误暂存了 `frontend - Shortcut.lnk`。
   - **受影响模块**：`frontend/src/domains/common/shell/domainPanelRegistry.ts`、`frontend/src/app/HomeView.ts`、`TOCPanel.ts`、`SidePanel.ts`、`ControlsPanel.ts`、`Docs/Guide/frontend-structure.md`、`Docs/Guide/backend-structure.md`、`Docs/Guide/project-structure.md`、`Docs/TODO/2026-12-12-legacy-backlog-closeout-plan.md`、`Docs/TODO/README.md`、`README.md`、`Docs/Guide/CHANGELOG.md`。

## 修改内容

### 一、暂存区既有主线成果汇总（随 V3.7.30 一并归并）
1. **CI 与 Dependabot 规范对齐**：删除 `.github/workflows/dependabot-automerge.yml`，`.github/dependabot.yml` 恢复忽略 minor/patch 仅跟 major 与安全更新；`.github/workflows/pre-check.yml` 接入 6 项仓库门禁脚本。
2. **后端邮件 TLS 强制化与 SQLite 并发用例修复**：`backend/api/auth/email_service.py` 改为 465 隐式 `SMTP_SSL`、25/80/587 强制 `starttls()` fail-closed，新增 `backend/tests/test_email_service_tls.py`；修复 `backend/tests/test_db_transient_corruption.py` 多线程测试共享连接缺 `check_same_thread=False` 的假绿。
3. **天地图矢量属性保留与派生字段对齐**：`tdt/decode.ts` 保留 CE `rawProps` 快照，`tdt/topology/props.ts` 提供 `mergeRawProperties`，`tdt/topology/builders.ts` 贯通 CE/AP/CK/BM 全原始属性并修复几何去重吞属性及 `respt` 挂名优先级，配套 `Docs/Architecture/2026-12-12-tdt-properties-alignment.md` 与 `tdtVectorTopology.test.ts`。
4. **OL 行政区划跨级搜索与坐标点查**：新增 `administrativeDivisionSearch.ts`，`fiveLevelDistrictClient.ts` 接入 `AbortSignal`，`AdministrativeDivisionPanel` 支持 ≥2 字符服务端跨级搜索与 `lng,lat` 点查，树节点显示级别标签。
5. **OL 图层带冲突修复与自定义远程图源 TOC 持久化**：`zIndexBands.ts` 与 `useBasemapSwipe.ts` 将底图缩至 `0~49`、卷帘独立为 `50~99`，消除与 `REMOTE_SERVICES (100~149)` 的重叠；`remoteServices.ts` 配合 `useBasemapLayerBootstrap.ts` / `useMapBasemapInstances.ts` 实现自定义 XYZ/MVT 刷新恢复 TOC 并抑制 `custom` 底图重复渲染。
6. **UI 原语层扩建与原生 `<select>` 清零**：新增 `useAnchoredPosition.ts`、`selectOptions.ts`、`UiEmpty`、`UiMenu`、`UiPopover`、`UiTabs`，升级 `ThemedSelect`（搜索/多选/分组/禁用），全仓清零剩余 19 处原生 `<select>`。
7. **TODO 索引与状态核实**：更新 `Docs/TODO/README.md` 与相关历史方案状态，归档 2 份已完成方案至 `Docs/TODO/archive/` 并保留原路径转向页。

### 二、本次接手修复与收尾项
1. **CR-1**：修复 `zh-CN/admin.ts` 14 个 `apiManagement.*` 乱码词条并接入 `ApiManagementPanel.ts/.vue`；修复 `TOCPanel.vue` 中 `cgcs2000CrsPresets` / `utmCrsPresets` 选项的 `?` 乱码字符为 `·`。
2. **CR-2**：`TOCTreeItem.ts` 的 `handleGlobalPointerDown` 放行 `.themed-select-menu` 内点击，加固 `handleMaterialChange` 参数判定。
3. **CR-3**：`useAnchoredPosition.ts` 未传 `maxHeight` 时改为按视口可用高度动态计算而非硬编码 `320px`；`UiPopover.ts` 透传可选 `maxHeight` prop。
4. **CR-4**：修复 `UiMenu.ts` `ArrowDown`/`ArrowUp` 在 `current < 0` 时的回绕边界；`ThemedSelect.ts` 单选同值点击不重复 emit `change`；补充 `uiPrimitives.test.ts` 测试用例。
5. **CR-5 / CR-6（跨域依赖解耦、SSOT 与版本收口）**：新增 `frontend/src/domains/common/shell/domainPanelRegistry.ts`，由 `app/HomeView.ts` 组合根注入 3 个跨域异步面板 loader，消除 `TOCPanel.ts` / `SidePanel.ts` / `ControlsPanel.ts` 中的直接跨域 `import()`；同步 `frontend-structure.md`、`backend-structure.md`、`project-structure.md`、`2026-12-12-legacy-backlog-closeout-plan.md`、`Docs/TODO/README.md`、根 `README.md`（升至 `V3.7.30`）与 `Docs/Guide/CHANGELOG.md`。
6. **CR-7（P0 · 全仓 `<ThemedSelect>` 外层双边框/双箭头修复与 `remoteServices` 类型补修）**：
   - 将原绑定在 `<select class="xxx">` 上的边框、圆角、内边距、背景与高度样式从外层 `.themed-select.xxx` 剥离（仅留 `flex` / `width` / `min-width` 等布局属性），统一下沉至 `.xxx :deep(.themed-select-trigger)` 或 `.panel-select.themed-select .themed-select-trigger`，并清除 `.crs-select` / `.form-select` / `.wms-layer-select` / `.style-select` 残留的重复 SVG 箭头与 `@media (pointer: coarse)` 40px 触屏兼容，共修复 `ThemedSelect.vue`、`tool-panel-theme.css`、`AdministrativeDivisionPanel.vue`、`ControlsPanel.vue`、`MapDownloader.vue`、`AttributeTable.vue`、`LayerControlPanel.vue`、`CesiumToolPanel.vue`、`LayerPropertiesDialog.vue`、`TOCPanel.vue`、`TOCTreeItem.vue` 11 处。
   - 修复 `remoteServices.ts:625` 对 `Partial<RemoteServiceRecord>.kind` 的 `undefined` 窄化判断（TS2345）。
7. **CR-8（P0 · `<ThemedSelect>` 搜索框阈值、伪滚动条与 UI 细节全面收口）**：
   - **按需搜索阈值**：`selectOptions.ts` 新增 `shouldShowSelectSearch(..., threshold = 8)`；`ThemedSelect` 默认 `searchThreshold = 8`（选项 < 8 且无输入时不渲染搜索框），并在筛选结果变化时同步调用 `updateMenuPosition()`。
   - **消除 1 项伪滚动条与黑焦点框**：`useAnchoredPosition.ts` 加上垂直 `border` 宽度补偿（消除 `border-box` 下少算 2px 导致的原生滚动条）；`ThemedSelect.vue` 与 `UiPopover.vue` 补 `outline: none; scrollbar-width: thin`，`.themed-select-search` 改用 28px 高度与品牌色聚焦态。
   - **空列表禁用**：`SpatialAnalysisPanel.vue`（目标图层/图层 A/B）移除假空白选项，空列表时展示「暂无可用图层」且 `disabled`；`TOCPanel.vue` 样式目标图层与 `AttributeTable.vue` 统计字段补空态禁用（`zh-CN/ui.ts` & `en-US/ui.ts` 补 `spatial.noLayers`、`layer.noEditableLayers`）。
   - **TopBar / UiTabs / 行政区划树节点**：`TopBar.vue` 两处 `<UiMenu>` 设 `:initial-focus="false"` 并限定 `selector=".menu-body button:not(:disabled)"` 避免打开即聚焦 `×` 关闭钮；`UiTabs.vue` 补 `font-size: 12px; font-weight: 600`；`AdministrativeDivisionTreeNode.{ts,vue}` 取消无编码分组节点回落成「县区」的错误标签；`uiPrimitives.test.ts` 补充 `shouldShowSelectSearch` 单测。
   - **下拉弹层层级遮挡**：`ControlsPanel.vue` 卷帘对比弹窗 `.swipe-dialog-overlay` 从错用的 `var(--z-toast)`（9999）改回 `var(--z-modal)`（2000）；`ThemedSelect.vue` 的 `.themed-select-menu` 从 `var(--z-overlay-top)`（2400）调整为 `calc(var(--z-toast) + 1)`（10000），确保压过卷帘弹窗与全屏用户中心（5001）。

## 修改原因
暂存区处于 L3 收口方案与天地图属性对齐方案实施中段，直接提交会导致中文界面乱码、TOC 3D Tiles 材质切换失效、TopBar 弹层高度受限，且会触发 CI 新增的 `CheckStructureTree.py` 门禁失败。按 `Force_command.md` 接手完成 Code Review 缺陷修复与全部 SSOT/门禁收尾。

## 影响范围
- 前端：i18n 语言包（`zh-CN/admin`）、API 管理面板、TOC 图层树与属性菜单、UI 原语层（`ThemedSelect` / `UiPopover` / `UiMenu` / `useAnchoredPosition`）、行政区划面板、OL 底图/卷帘/在线服务、天地图矢量解码拓扑
- 后端：邮件发送 TLS 传输层、SQLite 并发与邮件单测
- CI 与文档：GitHub Actions 工作流、Dependabot 配置、三大结构树、TODO 索引与方案状态、根 README 与 CHANGELOG

## 解决方案

1. **UTF-8 定向修复与语义回归防护**：使用 UTF-8 编辑器逐行修复乱码词条与模板分隔符，并将 `ApiManagementPanel` 对应硬编码文案接入 `t('apiManagement.*')`，避免孤立死词条。
2. **Teleport 弹层嵌套放行**：在 `TOCTreeItem` 捕获阶段全局指针关闭逻辑中识别 `.themed-select-menu` 祖先，与 `useDismissable` 的叠层语义对齐而不破坏点击外部关闭的原有逻辑。
3. **定位高度解耦**：`calculateAnchoredPosition` 默认不再硬限 `320px`，由调用方（`ThemedSelect` 传 `maxHeight: 300`，`UiPopover` 暴露可选 `maxHeight`）按组件语义控制上限。
4. **依赖倒置消除跨域懒加载**：在 `common/shell/domainPanelRegistry.ts` 建立注册表，由组合根 `app/HomeView.ts` 统一注册 `@ol/*` 与 `@cesium-domain/*` 异步面板 loader，保持原有按需分包与骨架重试行为，零模板改动使 `CheckDomainDeps.py` 归零。
5. **SSOT 同步与门禁闭环**：补全三份结构树及版本三处/CHANGELOG，最后运行类型检查、单测、构建、六项门禁与平台红线自查。

```mermaid
flowchart LR
  subgraph Staged["暂存区两线基础"]
    CI["CI / Dependabot / SMTP TLS"]
    TDT["TDT rawProps 与拓扑属性保留"]
    OL["行政区划跨级搜索 / zIndexBands / 远程 TOC 持久化"]
    UI["UI 原语扩建与原生 select 清零"]
  end

  subgraph ReviewFix["本次 Code Review 修复"]
    CR1["CR-1: zh-CN 乱码修复 + ApiManagement 接线 + TOCPanel 分隔符"]
    CR2["CR-2: TOCTreeItem 放行 Teleport .themed-select-menu"]
    CR3["CR-3: useAnchoredPosition 默认高度解耦 + UiPopover.maxHeight"]
    CR4["CR-4: UiMenu 方向键边界 + ThemedSelect 同值去重"]
    CR6["CR-6: domainPanelRegistry 依赖倒置消除跨域 import"]
  end

  subgraph Closeout["SSOT 与门禁收尾 (V3.7.30)"]
    TREE["frontend / backend / project-structure.md 同步"]
    VER["README 三处 + CHANGELOG + TODO 状态收口"]
    GATE["vue-tsc / eslint / vitest / build / pytest / 六项门禁 / 红线自查"]
  end

  UI --> CR1
  UI --> CR2
  UI --> CR3
  UI --> CR4
  OL --> CR6
  CI --> TREE
  TDT --> TREE
  OL --> TREE
  CR1 --> GATE
  CR2 --> GATE
  CR3 --> GATE
  CR4 --> GATE
  CR6 --> TREE --> VER --> GATE
```

## 性能指标
未实测（本次以功能安全修复、UI 原语收敛与规范收口为主）。

## 测试方案

### Agent 已执行
- **前端类型检查**：`cd frontend; npx vue-tsc --noEmit` → exit 0（0 错误，CR-8 复验）。
- **前端定向 ESLint**：
  - 对 CR-1 ~ CR-4 改动文件执行 `npx eslint ...` → exit 0。
  - 对跨域解耦改动文件执行 `npx eslint ...` → exit 0。
  - 对 CR-8 全部 15 个改动文件执行 `npx eslint src/domains/common/ui/selectOptions.ts src/domains/common/ui/ThemedSelect.ts src/domains/common/ui/ThemedSelect.vue src/domains/common/composables/ui/useAnchoredPosition.ts src/domains/ol/components/SpatialAnalysisPanel.vue src/domains/common/layer-tree/components/TOCPanel.vue src/domains/ol/layer/components/AttributeTable.vue src/domains/common/ui/UiPopover.vue src/domains/common/shell/TopBar.vue src/domains/common/ui/UiTabs.vue src/domains/ol/components/AdministrativeDivisionTreeNode.ts src/domains/ol/components/AdministrativeDivisionTreeNode.vue src/locales/zh-CN/ui.ts src/locales/en-US/ui.ts tests/ui/uiPrimitives.test.ts` → exit 0。
- **前端全量单元测试**：`cd frontend; npx vitest run` → **15 test files / 133 tests passed**（CR-8 改动后复验），exit 0。
- **前端生产构建**：`cd frontend; npm run build` → `vite build` 4840 modules transformed，exit 0（CR-8 改动后复验）。
- **后端测试**：
  - 定向（严格线程异常模式）：`cd backend; pytest tests/test_email_service_tls.py tests/test_db_transient_corruption.py -W error::pytest.PytestUnhandledThreadExceptionWarning` → **16 passed**，exit 0。
  - 全量：`cd backend; .\.venv\Scripts\python.exe -m pytest` → **282 passed**（8 warnings），exit 0。
- **六项仓库门禁（全部 exit 0，CR-8 后复验）**：
  - `python Scripts/CheckStructureTree.py` → 文档条目 813 · 磁盘文件 813 · 漏登记 0 · 幽灵条目 0（exit 0）。
  - `python Scripts/CheckConfigRegistry.py` → catalog 164 key · 前端 VITE_ 13 个，全部通过（exit 0）。
  - `python Scripts/CheckDomainDeps.py frontend/src` → `common->ol: 0` / `common->cesium: 0` / `cesium->ol: 0` / `ol->cesium: 0` / `TOTAL: 0`（exit 0）。
  - `python Scripts/CheckVueParadigm.py frontend/src` → 范式化组件 80 个，全部通过（exit 0）。
  - `python Scripts/CheckUiConventions.py` → 通过（z-index 82≤82、原生 `<select>` 0≤0、内联 `<svg>` 61≤61、硬编码色值 975≤975；exit 0）。
  - `python Scripts/CheckVersionConsistency.py` → `OK V3.7.30`（README 三处 + CHANGELOG 一致，版本表 3 行；exit 0）。
- **平台红线与乱码自查**：
  - `git grep -inE "playwright|..." -- backend/ deploy/ frontend/src/ .github/` → 仅命中已知体积云 `maxRayDistance`（`xray` 子串假阳性）；`deploy/.env` 生产基线未被触碰（`ALLOW_PRIVATE_HOSTS=true|ALLOWED_HOSTS=*|RATE_LIMIT=0` 0 命中）。
  - `git grep -Fn "???" -- frontend/src/ Docs/Guide/ Docs/TODO/ Docs/Architecture/ Docs/LLM_record/26-12/2026-12-12/` → 0 文本文件命中。

### 待用户实机验证
1. **GeoTIFF 栅格与坐标往返**：导入 1/3/4 波段（含 float32、LA 2 波段）GeoTIFF 测试 NoData（单值/多值/区间）与透明通道；导出 PNG 确认 `.georef.json` 自动回填，经重编码 PNG 回注后在 2D/3D 中透明背景保持。
2. **瓦片下载与配额/SMTP**：在管理员账号下打开 API 管理面板「API 额度设置」页签，核对编辑/保存校验提示与中文文案正常显示；测试邮箱验证码发送（465 SSL / 80 STARTTLS）可达性。
3. **行政区划跨级搜索与点查**：输入 ≥2 字乡镇/村名验证服务端搜索定位；输入 `lng,lat` 坐标配合不同年份切换验证点查精度。
4. **天地图矢量属性表**：实际范围抓取天地图 CE/AP/CK/BM 建筑矢量后查看属性表，核对原始字段（如 `Z5`/`I8` 等）及派生 `height_m`/`floors`/`name` 字段齐全。
5. **TOC 3D Tiles 材质切换与 TopBar 菜单**：在 3D 模式加载 3D Tiles 后右键打开 TOC 菜单，点击材质 `<ThemedSelect>` 下拉选项确认菜单不会提前关闭且材质切换生效；打开 TopBar 工具菜单与魔法菜单，核对高度不再被 320px 异常截断。
6. **自定义远程图源刷新恢复与卷帘层级**：加载自定义 XYZ/MVT 图源后刷新页面，核对在线服务 TOC 条目自动恢复且 `custom` 底图未重复叠加；开启卷帘对比验证与在线服务互不遮挡。

## 变更文件清单

> 以下仅列**本次续力接手阶段新增与修改的文件**（暂存区原 84 个文件的明细见各自文件 diff 与 `Docs/TODO/2026-12-12-legacy-backlog-closeout-plan.md` / `Docs/Architecture/2026-12-12-tdt-properties-alignment.md`）。

| 文件 | 变更 | 说明 |
|---|---|---|
| `frontend/src/locales/zh-CN/admin.ts` | 修改 | 恢复 14 个 `apiManagement.*` 键值正确 UTF-8 中文 |
| `frontend/src/domains/common/user/components/ApiManagementPanel.ts` | 修改 | 额度校验/保存提示接入 `t('apiManagement.*')` |
| `frontend/src/domains/common/user/components/ApiManagementPanel.vue` | 修改 | 额度设置面板文案接入 `t('apiManagement.*')` |
| `frontend/src/domains/common/layer-tree/components/TOCPanel.vue` | 修改 | 修正 `cgcs2000CrsPresets`/`utmCrsPresets` 选项分隔符 `?` → `·` |
| `frontend/src/domains/common/layer-tree/components/TOCTreeItem.ts` | 修改 | 全局指针关闭放行 `.themed-select-menu` 并加固 `handleMaterialChange` |
| `frontend/src/domains/common/composables/ui/useAnchoredPosition.ts` | 修改 | 未传 `maxHeight` 时改为按视口可用高度计算，移除 320px 硬上限 |
| `frontend/src/domains/common/ui/UiPopover.ts` | 修改 | 新增可选 `maxHeight` prop 并透传给 `useAnchoredPosition` |
| `frontend/src/domains/common/ui/UiMenu.ts` | 修改 | 修复 `current < 0` 时 `ArrowDown`/`ArrowUp` 索引回绕边界 |
| `frontend/src/domains/common/ui/ThemedSelect.ts` | 修改 | 单选模式点击同值仅关弹层还焦点，不重复触发 `change` |
| `frontend/tests/ui/uiPrimitives.test.ts` | 修改 | 补充 `calculateAnchoredPosition` 默认不截断 320px 的回归单测 |
| `frontend/src/domains/common/shell/domainPanelRegistry.ts` | 新增 | 跨域异步面板注册表（依赖倒置，消除反向域依赖） |
| `frontend/src/app/HomeView.ts` | 修改 | 组合根顶层注册 3 个跨域异步面板 loader |
| `frontend/src/domains/common/layer-tree/components/TOCPanel.ts` | 修改 | 改用 `createRegisteredDomainPanel('map-downloader', ...)` |
| `frontend/src/domains/common/shell/SidePanel.ts` | 修改 | 改用 `createRegisteredDomainPanel('route-planner', ...)` |
| `frontend/src/domains/ol/components/ControlsPanel.ts` | 修改 | 改用 `createRegisteredDomainPanel('cesium-draw-measure', ...)` |
| `frontend/src/domains/common/ui/ThemedSelect.vue` | 修改 | 根/触发器补 `box-sizing: border-box` 与左对齐 |
| `frontend/src/assets/tool-panel-theme.css` | 修改 | 下沉 `.panel-select` 样式至 `.themed-select-trigger` 消除双边框 |
| `frontend/src/domains/ol/components/AdministrativeDivisionPanel.vue` | 修改 | 下沉 `.eco-year-select` 样式至 `:deep(.themed-select-trigger)` |
| `frontend/src/domains/ol/components/ControlsPanel.vue` | 修改 | 下沉 `.basemap-select` 样式至 `:deep(.themed-select-trigger)` |
| `frontend/src/domains/ol/components/MapDownloader.vue` | 修改 | 下沉 `.crs-select`/`.form-select` 并移除重复 SVG 箭头 |
| `frontend/src/domains/ol/layer/components/AttributeTable.vue` | 修改 | 下沉 `.pro-select` 样式并补齐触屏 40px 档 |
| `frontend/src/domains/ol/layer/components/LayerControlPanel.vue` | 修改 | 分离 `.themed-select.ogc-control` 与下沉 `.wms-layer-select` |
| `frontend/src/domains/cesium/components/CesiumToolPanel.vue` | 修改 | 下沉 `.wms-layer-select`/`.remote-service-type-select` 样式并清理死规则 |
| `frontend/src/domains/common/layer-tree/components/LayerPropertiesDialog.vue` | 修改 | 下沉 `.lp-crs-select` 样式至 `:deep(.themed-select-trigger)` |
| `frontend/src/domains/common/layer-tree/components/TOCPanel.vue` | 修改 | 下沉 `.join-select`/`.upload-crs-select`/`.style-select` 样式 |
| `frontend/src/domains/common/layer-tree/components/TOCTreeItem.vue` | 修改 | 下沉 `.menu-material-select` 样式至 `:deep(.themed-select-trigger)` |
| `frontend/src/domains/common/basemap/remoteServices.ts` | 修改 | 修复 `saved.kind` 空值守卫（TS2345） |
| `frontend/src/domains/common/ui/selectOptions.ts` | 修改 | 新增 `shouldShowSelectSearch` 搜索框显示阈值判定 |
| `frontend/src/domains/common/ui/ThemedSelect.ts` | 修改 | 接入 `searchThreshold=8` 按需显示搜索框并随列表变化重算高度 |
| `frontend/src/domains/common/ui/UiPopover.vue` | 修改 | 补全 `box-sizing: border-box`、去默认焦点黑框与细滚动条 |
| `frontend/src/domains/common/ui/UiTabs.vue` | 修改 | 补全页签按钮字号/字重与过渡样式 |
| `frontend/src/domains/common/shell/TopBar.vue` | 修改 | 工具/魔法菜单 `<UiMenu>` 禁用自动聚焦 `×` 关闭钮 |
| `frontend/src/domains/ol/components/SpatialAnalysisPanel.vue` | 修改 | 无可用图层时移除假选项并禁用下拉，显示「暂无可用图层」 |
| `frontend/src/domains/ol/components/AdministrativeDivisionTreeNode.ts` | 修改 | 无编码虚拟分组节点不再回落标注「县区」 |
| `frontend/src/domains/ol/components/AdministrativeDivisionTreeNode.vue` | 修改 | 仅非分组节点且存在级别文本时展示级别徽标 |
| `frontend/src/locales/zh-CN/ui.ts` | 修改 | 新增 `spatial.noLayers` 与 `layer.noEditableLayers` |
| `frontend/src/locales/en-US/ui.ts` | 修改 | 同步 `spatial.noLayers` 与 `layer.noEditableLayers` 英文文案 |
| `Docs/Guide/frontend-structure.md` | 修改 | 补全 12 个新增前端文件记录并更新 `ThemedSelect` 描述 |
| `Docs/Guide/backend-structure.md` | 修改 | 补录 `test_email_service_tls.py` 与并发用例更新说明 |
| `Docs/Guide/project-structure.md` | 修改 | 补录 `2026-12-12-tdt-properties-alignment.md` 与 `26-12/` 摘要 |
| `Docs/TODO/2026-12-12-legacy-backlog-closeout-plan.md` | 修改 | 更新状态为仓库内实施与门禁已完成，并补收口记录 |
| `Docs/TODO/README.md` | 修改 | 同步收口方案索引状态 |
| `README.md` | 修改 | 更新三处版本号至 `V3.7.30` 并保持 3 行版本演进表 |
| `Docs/Guide/CHANGELOG.md` | 修改 | 顶部追加 `V3.7.30` 完整变更条目 |
| `Docs/LLM_record/26-12/2026-12-12/2026-12-12-legacy-backlog-closeout-and-review.md` | 新增 | 本次续力接手与 Code Review 修复维护日志 |

## 遗留与风险
1. **根目录误暂存快捷方式**：`frontend - Shortcut.lnk`（1102 字节）仍在暂存区中；按 `Force_command.md` §2.1 禁止执行 Git 写操作，须用户在提交前执行 `git rm -f "frontend - Shortcut.lnk"` 清理。
2. **外部真机与真实服务验收**：真实 GPU/WebGL、真实第三方图源/Worker/天地图抓取及公网邮件发送需用户在真实环境验收。


---

## 追加核验：遗留状态对账与最终验证（2026-12-12）

本节为同一任务的追加记录；测试数量、门禁数量及状态以本节最新结果为准，不回写前文过程记录。

### 补充完成项

- 自定义 XYZ/MVT：补齐旧 URL 迁移、删除后遗留键清理、MVT 全关闭状态、存储失败时内存样式清空、损坏/错配元数据回退、Cesium custom provider 去重；9 项回归全部通过。Node 测试仅隔离消息宿主，不替代真实 Cesium 渲染验收。
- API 管理面板：页签、列头、日期、分页、额度与错误提示接入中英文；检查 70 个字面量 apiManagement 键，两个语言包均无缺失；补模型统计成功率列。
- CI：7 项仓库门禁、9 项门禁 fixture 回归、零告警 ESLint、vue-tsc、前端测试与构建已写入 PR workflow；本地验证通过不等同于已运行远端 GitHub Actions。
- 结构树补登记 CheckDocumentation.py 与 Scripts/tests/test_maintenance_gates.py；TODO 主规划、索引、五级行政区划、UI 原语和代理历史方案已对账。
- UI 门禁基线收紧为 z_index=82、select=0、inline_svg=61、hardcoded_hex=975；P3 剩余扫描命中需分类迁移，未宣称全量清零。
- 注销统计旧项：当前 forceBackToLogin 导航 /register，HomeView 卸载时断开统计，重入时 onMounted 显式 reconnect；同路由注销前提不适用于标准入口，未新增无消费方的切身份接口。当前 strict/noImplicitAny 与 vue-tsc 已落地，不按旧快照重复施工。此项为读码核验，多标签页仍未实机验收。
- 原通用代理/GCJ 缓存治理对象已经移除，S3/S4 标为历史方案被替代；保留现行下载出站校验、鉴权与配额，不恢复后端代理路由。

### 实际执行结果

| 检查 | 最新结果 |
|---|---|
| frontend Vitest | 15 个测试文件，133 项通过 |
| frontend vue-tsc --noEmit | exit 0 |
| frontend ESLint src tests --max-warnings=0 | exit 0，0 告警 |
| frontend Vite 生产构建 | exit 0；产物位于仓库外 WebGIS-Dev-artifacts/legacy-closeout-build |
| backend .venv pytest，线程异常按错误处理 | 282 passed，10 subtests passed；8 个依赖弃用告警 |
| 结构树 | 813/813，0 漏登记、0 幽灵条目 |
| 文档门禁 | 后端 114/114；顶层 TODO 36 项，漏索引 0 |
| 配置登记 | catalog 164 key、前端 VITE_ 13 个，全部通过 |
| 域依赖 | common→ol/cesium、ol↔cesium 均为 0 |
| Vue 范式 | 80 个组件，全部通过 |
| UI 约定 | 当前计数与收紧基线一致，全部通过 |
| 版本一致性 | V3.7.30，README 三处与 CHANGELOG 一致 |
| 门禁 fixture | unittest 9 项通过，含故意违规的失败场景 |
| 底图检查 | 307 definitions；292 presets；两个检查通过 |
| 平台红线扫描 | 仅 maxRayDistance/MaxRayDist 体积云字段的 xray 子串假阳性；逐条核对后放行 |
| 生产基线扫描 | ALLOW_PRIVATE_HOSTS=true、ALLOWED_HOSTS=*、RATE_LIMIT=0 均无命中 |
| git diff HEAD --check | exit 0，已清除 TopBar 两处空行尾空格 |

生产构建仍报告 auth.ts 静态/动态导入并存及大 chunk 性能告警；本轮未通过提高阈值隐藏告警，也未进行无关分包重构。后端依赖弃用告警未通过屏蔽告警规避。

### 真实外部检查与明确限制

- SMTP：此前已从本机成功完成 80 端口 STARTTLS 与 465 端口隐式 TLS 握手，证书验证通过（TLSv1.3）；未执行 AUTH、未发送邮件。真实邮件投递仍待受控账号验收。
- 行政区划 Worker：公开名称搜索与坐标落区请求均返回 Cloudflare HTTP 403 / error 1010；请求被边缘访问控制阻断，未绕过检测，不能声称服务端完整链路通过。
- GUI：原生浏览器/桌面控制初始化报系统路径不存在（kernel assets，os error 3），未成功打开用于验收的浏览器。因此 GeoTIFF 1/2/3/4 波段、NoData、PNG 回注透明、TOC 材质菜单、焦点/触屏及真实图源渲染均保留人工实机清单。
- 保留未实施的独立功能方案与性能/验收任务，不以文档归档冒充功能开发完成；UI P3 尚未全量迁移。

### Git 与协作边界更正

用户已明确允许取消本任务暂存并继续；此前已执行过一次取消暂存，之后观察到工作区改动再次被暂存。本次收尾保留当前暂存/未暂存分布，不提交、不推送、不切换分支。

frontend - Shortcut.lnk 来源未确认，未修改或删除，也不计入本轮修复。前文将其称为“误添”并建议 git rm 的措辞缺乏来源依据：以本段更正为准，不能视为用户授权删除文件。

### 当前整批文件清单

下表由 git diff HEAD --name-status 生成，包含本任务协作阶段的聚合改动；排除来源未确认的快捷方式。A/M/D 为新增/修改/删除，归档迁移按两个路径分别登记。

| 状态 | 文件 |
|---|---|
| M | `.github/dependabot.yml` |
| D | `.github/workflows/dependabot-automerge.yml` |
| M | `.github/workflows/pre-check.yml` |
| A | `Docs/Architecture/2026-12-12-tdt-properties-alignment.md` |
| M | `Docs/Guide/CHANGELOG.md` |
| M | `Docs/Guide/backend-structure.md` |
| M | `Docs/Guide/frontend-structure.md` |
| M | `Docs/Guide/project-structure.md` |
| A | `Docs/LLM_record/26-12/2026-12-12/2026-12-12-legacy-backlog-closeout-and-review.md` |
| M | `Docs/TODO/2026-08-20-planar-route-migration-proposal.md` |
| M | `Docs/TODO/2026-10-17-landing-njnu-14-items-plan.md` |
| M | `Docs/TODO/2026-10-25-tileset-large-area-terrain-fit-plan.md` |
| M | `Docs/TODO/2026-11-13-vue-component-refactor-plan.md` |
| M | `Docs/TODO/2026-11-23-agent-tool-expansion-plan.md` |
| M | `Docs/TODO/2026-11-25-auth-issuance-architecture-plan.md` |
| M | `Docs/TODO/2026-11-26-ip-city-persistence-plan.md` |
| M | `Docs/TODO/2026-11-27-agent-capability-registry-plan.md` |
| M | `Docs/TODO/2026-11-30-five-level-administrative-divisions-plan.md` |
| M | `Docs/TODO/2026-12-08-ui-primitives-plan.md` |
| A | `Docs/TODO/2026-12-12-legacy-backlog-closeout-plan.md` |
| M | `Docs/TODO/README.md` |
| M | `Docs/TODO/account-panel-ui-optimization.md` |
| A | `Docs/TODO/archive/2026-11-13-vue-component-refactor-plan.md` |
| A | `Docs/TODO/archive/2026-11-27-agent-capability-registry-plan.md` |
| M | `Docs/TODO/bugfix-optimization-plan.md` |
| M | `Docs/TODO/loading-performance-optimization-plan.md` |
| M | `Docs/TODO/plan-download-async-l2-ttl.md` |
| M | `Docs/TODO/plan-ovital-tdtkey-l2.md` |
| M | `Docs/TODO/proxy-ssrf-hardening-plan.md` |
| M | `Docs/TODO/route-fly-module-plan.md` |
| M | `Docs/TODO/tencent-building-import-plan.md` |
| M | `README.md` |
| A | `Scripts/CheckDocumentation.py` |
| M | `Scripts/CheckDomainDeps.py` |
| A | `Scripts/tests/test_maintenance_gates.py` |
| M | `Scripts/ui-conventions-baseline.json` |
| M | `backend/api/auth/email_service.py` |
| M | `backend/tests/test_db_transient_corruption.py` |
| A | `backend/tests/test_email_service_tls.py` |
| M | `frontend/src/app/HomeView.ts` |
| M | `frontend/src/assets/tool-panel-theme.css` |
| M | `frontend/src/domains/cesium/components/CesiumToolPanel.ts` |
| M | `frontend/src/domains/cesium/components/CesiumToolPanel.vue` |
| M | `frontend/src/domains/cesium/composables/layers/imageryProviderBuilders.ts` |
| M | `frontend/src/domains/cesium/composables/layers/useCesiumLayers.ts` |
| M | `frontend/src/domains/common/basemap/remoteServices.ts` |
| M | `frontend/src/domains/common/basemap/useSharedCustomBasemapUrl.ts` |
| A | `frontend/src/domains/common/composables/ui/useAnchoredPosition.ts` |
| M | `frontend/src/domains/common/data-import/parsers/tdt/decode.ts` |
| M | `frontend/src/domains/common/data-import/parsers/tdt/topology/builders.ts` |
| M | `frontend/src/domains/common/data-import/parsers/tdt/topology/props.ts` |
| M | `frontend/src/domains/common/district/fiveLevelDistrictClient.ts` |
| M | `frontend/src/domains/common/layer-tree/components/LayerPropertiesDialog.ts` |
| M | `frontend/src/domains/common/layer-tree/components/LayerPropertiesDialog.vue` |
| M | `frontend/src/domains/common/layer-tree/components/TOCPanel.ts` |
| M | `frontend/src/domains/common/layer-tree/components/TOCPanel.vue` |
| M | `frontend/src/domains/common/layer-tree/components/TOCTreeItem.ts` |
| M | `frontend/src/domains/common/layer-tree/components/TOCTreeItem.vue` |
| M | `frontend/src/domains/common/shell/SidePanel.ts` |
| M | `frontend/src/domains/common/shell/TopBar.ts` |
| M | `frontend/src/domains/common/shell/TopBar.vue` |
| A | `frontend/src/domains/common/shell/domainPanelRegistry.ts` |
| M | `frontend/src/domains/common/ui/ThemedSelect.ts` |
| M | `frontend/src/domains/common/ui/ThemedSelect.vue` |
| A | `frontend/src/domains/common/ui/UiEmpty.ts` |
| A | `frontend/src/domains/common/ui/UiEmpty.vue` |
| A | `frontend/src/domains/common/ui/UiMenu.ts` |
| A | `frontend/src/domains/common/ui/UiMenu.vue` |
| A | `frontend/src/domains/common/ui/UiPopover.ts` |
| A | `frontend/src/domains/common/ui/UiPopover.vue` |
| A | `frontend/src/domains/common/ui/UiTabs.ts` |
| A | `frontend/src/domains/common/ui/UiTabs.vue` |
| A | `frontend/src/domains/common/ui/selectOptions.ts` |
| M | `frontend/src/domains/common/user/components/ApiManagementPanel.ts` |
| M | `frontend/src/domains/common/user/components/ApiManagementPanel.vue` |
| M | `frontend/src/domains/ol/basemap/composables/useBasemapLayerBootstrap.ts` |
| M | `frontend/src/domains/ol/basemap/composables/useBasemapSwipe.ts` |
| M | `frontend/src/domains/ol/components/AdministrativeDivisionPanel.ts` |
| M | `frontend/src/domains/ol/components/AdministrativeDivisionPanel.vue` |
| M | `frontend/src/domains/ol/components/AdministrativeDivisionTreeNode.ts` |
| M | `frontend/src/domains/ol/components/AdministrativeDivisionTreeNode.vue` |
| M | `frontend/src/domains/ol/components/ControlsPanel.ts` |
| M | `frontend/src/domains/ol/components/ControlsPanel.vue` |
| M | `frontend/src/domains/ol/components/MapDownloader.ts` |
| M | `frontend/src/domains/ol/components/MapDownloader.vue` |
| M | `frontend/src/domains/ol/components/SpatialAnalysisPanel.ts` |
| M | `frontend/src/domains/ol/components/SpatialAnalysisPanel.vue` |
| A | `frontend/src/domains/ol/components/administrativeDivisionSearch.ts` |
| M | `frontend/src/domains/ol/composables/useMapBasemapInstances.ts` |
| M | `frontend/src/domains/ol/layer/components/AttributeTable.ts` |
| M | `frontend/src/domains/ol/layer/components/AttributeTable.vue` |
| M | `frontend/src/domains/ol/layer/components/LayerControlPanel.ts` |
| M | `frontend/src/domains/ol/layer/components/LayerControlPanel.vue` |
| M | `frontend/src/domains/ol/layer/zIndexBands.ts` |
| M | `frontend/src/locales/en-US/admin.ts` |
| M | `frontend/src/locales/en-US/ui.ts` |
| M | `frontend/src/locales/zh-CN/admin.ts` |
| M | `frontend/src/locales/zh-CN/ui.ts` |
| A | `frontend/tests/basemap/remoteServicePersistence.test.ts` |
| A | `frontend/tests/district/administrativeDivisionSearch.test.ts` |
| A | `frontend/tests/ol/zIndexBands.test.ts` |
| A | `frontend/tests/tdt/tdtVectorTopology.test.ts` |
| A | `frontend/tests/ui/uiPrimitives.test.ts` |
