# Cesium 3D 高级控制台（CesiumToolPanel）全页签 UI 重构

- **日期与时间**：2026-12-13 11:43
- **任务等级**：L2（常规 · 组件模板与全页签视觉层次重构 + 触屏基线补齐）
- **本次版本**：V3.7.32 → **V3.7.33**（`V3.7.32` 已被并行会话占用，按 `Force_command.md` §5 顺延）
- **版本归并**：按用户指令，本批暂存区（原 V3.7.31–V3.7.33）已统一归并为唯一正式版本 **V3.7.31**；本日志保留原文件名与正文作追溯链，正式版本号以根 `README.md` 为准

---

## 问题分析

### 核心症状

用户反馈 Cesium 视图下 `.cesium-tool-panel.compact` 控制台及全部 4 个页签（`场景` / `图层` / `数据` / `模块`）观感平庸、细节粗糙：

1. **全局 `.panel-tabs` 样式串扰与胶囊视觉割裂**：`CesiumToolPanel.vue` 的导航栏使用 `.panel-tabs` 类名，与全局引入的 `tool-panel-theme.css` 中的 `.panel-tabs` 发生同名碰撞，导致出现“整条浅绿外框 + 亮绿实心胶囊”的突兀样式，且与上方白底头部视觉割裂。
2. **典型“白底 + 绿描边”贴纸化**：`场景` 页签的 3 个概览块与 3 个操作按钮、`图层` 页签的分组与选项卡、`数据` 页签的远程服务卡、`模块` 页签的模块卡大量使用 `1px solid rgba(var(--brand-primary-rgb), ...)` 常驻描边与浅绿蒙层底，违背 `dev-conventions.md`「分层投影 + 明度差 + 去常驻描边」视觉层次规范。
3. **头部与页签层次失衡**：头部仅靠 `1px` 分隔线承接，缺少与全站 `ui-panel-theme.css` 一致的品牌渐变横幅 + 经纬网格纹理；`Teleport` 到 `body` 的 `.scene-sample-menu` 仍残留旧版暗色青绿 `#67e8f9` / `#eefbf3` / `rgba(0, 8, 15, 0.45)` 规则，且 `:has(.scene-sample-menu)` 对已传送到 `body` 外的菜单永远不命中，箭头无法旋转。
4. **细节瑕疵**：`图层` 页签的 `.overlay-switch` 激活后滑块变成深墨绿圆点（`.switch-thumb` 被覆盖为 `var(--ctp-ink)`），且 `.option-group.expanded` 整卡发灰发绿；`模块` 页签内嵌 `LilGuiControls.vue` 与外层 `.module-controls-wrapper` 形成双层边框叠套（double-boxing）；移动端头栏 `.icon-btn` 在 `@media (max-width: 700px)` 被写成 `30×30px`，未达到 ≥40px 触屏基线。

### 根本原因

`CesiumToolPanel.vue` 经历多次局部叠改（暗色海军蓝迁移浅玻璃、`tool-panel-theme.css` 新增同名 `.panel-tabs`、Teleport 菜单独立样式），导致类名冲突、旧硬编码色值残留与卡片层次手法陈旧。

### 受影响模块

- `frontend/src/domains/cesium/components/CesiumToolPanel.ts`（新增概览块快捷跳转方法 `jumpToSection`）
- `frontend/src/domains/cesium\components\CesiumToolPanel.vue`（外壳/启动器/渐变头栏/分段导航栏及场景·图层·数据·模块四页签重构 + 移动端基线）
- `frontend/src/domains/cesium/components/LilGuiControls.vue`（移除冗余外框消除双层套盒，清除硬编码色值）
- `README.md` / `Docs/Guide/CHANGELOG.md` / `Docs/Guide/project-structure.md`

---

## 修改内容

1. **外壳、渐变横幅与分段页签（对齐 `ui-panel-theme.css`）**：
   - `.tool-launcher` 改为主题色半透渐变磨砂胶囊，`.launcher-count` 改白底深主题色徽标。
   - `.cesium-tool-panel` 改为去描边 `16px` 圆角、`var(--bg-secondary)` 面板底与分层投影。
   - 头栏改名为 `.ctp-header`：采用品牌渐变横幅（`135deg`）+ `24px` 经纬线网格纹、半透玻璃图标徽标（`.panel-mark`）与轻量毛玻璃动作按钮（`.icon-btn`）。
   - 页签栏改名为 `.ctp-tabs-bar` + `.ctp-tabs`（彻底消除与 `tool-panel-theme.css` `.panel-tabs` 的全局碰撞），改用中性弱底槽 + 纯白浮起激活段（绿/蓝主题自动联动）。
2. **场景 Tab（`activeTab === 'scene'`）**：
   - `.overview-grid` 合并为整张无描边白卡 + 竖向发丝分割线，3 个概览项升级为可点击 `<button>`（点击地图源/地形跳至「图层」并自动展开对应组，点击模块数跳至「模块」并高亮相态数字）。
   - 快捷操作按钮去描边改白卡微投影，`加载3D` 按钮用 `.tool-action--accent` 浅品牌底区分下拉入口；修正 `.scene-sample-chevron` 与 `.sample-chevron` 的 `:class="{ open: ... }"` 旋转绑定；`.scene-sample-menu` / `.sample-menu` 统一为浅色磨砂白底弹窗并清除旧暗青色残留。
3. **图层 Tab（`activeTab === 'layers'`）**：
   - `.option-group` 改去描边白卡，头部增加品牌浅底图标框（`.section-icon`）与当前值胶囊（`.section-meta-pill`）；展开态仅抬升投影与环状品牌提示，移除整卡发绿的脏底；`.section-body` 改极浅中性凹槽。
   - `.overlay-switch` 改为 iOS 风格纯白圆球滑块（修复激活变墨绿圆点问题）；`.overlay-slider` 加粗滑轨并补白边滑块；`.option-card` 与 `.custom-basemap-editor` 统一去描边。
4. **数据 Tab（`activeTab === 'data'`）**：
   - 拖拽上传区顶部增加圆形上传徽标（`.upload-icon-circle`）与浅渐变托底，提升支持格式文本可读性；`.remote-service-card` 改纯白无描边卡片并提升说明文字对比度。
5. **模块 Tab（`activeTab === 'modules'`）与 `LilGuiControls`**：
   - `.module-card` 改纯白无描边卡片，激活态保留清爽 `3px` 品牌色左标（去霓虹外发光），`.module-card-icon` 展开/激活态切换品牌渐变实底；`.module-card-body` 改轻量中性凹槽，`.module-action-btn` 改无描边白底按钮。
   - `LilGuiControls.vue` 移除内嵌根容器的冗余 `border` 与透明底背景，消除与 `.module-controls-wrapper` 的双层套盒。
6. **移动端触屏基线（≥40px）与无障碍**：
   - `@media (max-width: 700px), (pointer: coarse)` 中将 `.icon-btn` 从 `30px` 提升至 `40×40px`，同步补齐 `.tab-btn`、`.tool-action`、`.overview-tile`、`.module-card-header`、`.module-action-btn`、`.overlay-switch`、自定义 URL / 远程服务输入框及提交按钮的 ≥40px 命中区；增加 `@media (max-width: 420px)` 窄屏换行护栏与 `@media (prefers-reduced-motion: reduce)` 动效降级；清除所有硬编码十六进制色值。

---

## 修改原因

彻底解决 `CesiumToolPanel` 与 `tool-panel-theme.css` 同名 `.panel-tabs` 污染、AI 贴纸化描边、残留暗色青绿样式以及触屏命中区不达标的问题，让 3D 控制台四个页签与全站 UI 语言高度统一。

---

## 影响范围

- **受影响文件**：`CesiumToolPanel.ts`、`CesiumToolPanel.vue`、`LilGuiControls.vue`。
- **契约兼容**：全部 Props / Emits / i18n 键名 / `.custom-basemap-input` 查询类名 / `lil-gui` 控件绑定均保持不变，无业务逻辑或接口破坏性变更。

---

## 解决方案

```mermaid
flowchart LR
    H["旧面板: .panel-tabs 撞车 + 1px 绿描边贴纸 + 双套框"] --> R1["头栏 .ctp-header: 品牌渐变 + 24px 经纬纹"]
    H --> R2["页签 .ctp-tabs: 隔离全局同名类 + 槽内白浮标"]
    H --> R3["四页签卡片: 去描边 + 分层投影 + 明度差"]
    R3 --> S["场景: 一体化可点击概览卡 + 浅色磨砂样例菜单"]
    R3 --> L["图层: 图标框 + 胶囊值 + iOS 白球开关"]
    R3 --> D["数据: 上传圆标 + 纯白远程服务卡"]
    R3 --> M["模块: 纯白卡 + 清除 LilGuiControls 双层套框"]
```

---

## 性能指标

未实测（纯视图结构与 CSS 样式重构）。

---

## 测试方案

### Agent 已执行

| 项 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `cd frontend && npx vue-tsc --noEmit` | 0 错误（exit 0） |
| 代码规范 | `cd frontend && npx eslint src/domains/cesium/components/CesiumToolPanel.vue src/domains/cesium/components/CesiumToolPanel.ts src/domains/cesium/components/LilGuiControls.vue` | 0 错误 0 警告（exit 0） |
| 单元测试 | `cd frontend && npx vitest run` | 21 files / 173 passed（exit 0） |
| Vue 范式门禁 | `python Scripts/CheckVueParadigm.py frontend/src` | 81 个范式化组件全部通过（exit 0） |
| UI 约定门禁 | `python Scripts/CheckUiConventions.py` | 通过（`z-index` 0、`select` 0、`svg` 58、硬编码色值 `827 → 819` ↓，exit 0） |
| 结构树门禁 | `python Scripts/CheckStructureTree.py` | 文档 819 · 磁盘 819 · 漏登记 0 · 幽灵条目 0（exit 0） |
| 文档与索引门禁 | `python Scripts/CheckDocumentation.py` | 后端 118=118 · TODO 顶层方案 37 漏索引 0（exit 0） |
| 配置登记门禁 | `python Scripts/CheckConfigRegistry.py` | B1–B4 / F1–F3 全部通过（172 key / 25 `VITE_`，exit 0） |
| 域依赖门禁 | `python Scripts/CheckDomainDeps.py frontend/src` | 0 违规（exit 0） |
| 版本一致性门禁 | `python Scripts/CheckVersionConsistency.py` | OK `V3.7.33`（README 三处 + CHANGELOG 一致，版本表 3 行，exit 0） |

> 未运行浏览器真机与 dev server 实页截图验证（见下方待用户实机验证清单）。

### 待用户实机验证

1. 打开 Cesium 3D 视图，确认紧凑模式（`380px`）与展开模式（`520px`）下，渐变头栏、经纬纹理、分段页签在绿/蓝主题下均显示协调。
2. **场景 Tab**：点击 `地图源` / `地形` / `模块` 概览格，确认可一键跳至对应页签并自动展开组；点击 `加载3D`，确认箭头旋转且弹出浅色磨砂样例菜单。
3. **图层 Tab**：逐一展开 `底图源` / `地形图层` / `叠加层`，确认卡片去描边后层次分明，切换叠加层开关滑块保持白色圆形并可正常调透明度。
4. **数据 Tab**：确认上传区、3D Tiles 快捷按钮、样例下拉及远程 3D 服务卡片间距均衡、文字清晰。
5. **模块 Tab**：展开含参数滑块的模块（如大气/云/流体），确认 `LilGuiControls` 无双层框套叠。
6. **移动端/触屏（≤700px 或真机）**：确认头栏缩放/关闭钮（40×40px）、页签、选项卡及输入框均好点不挤。

---

## 变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/cesium/components/CesiumToolPanel.ts` | 新增 `jumpToSection` 概览块快捷跳转方法 |
| `frontend/src/domains/cesium/components/CesiumToolPanel.vue` | 外壳/渐变头栏/分段导航与四页签 UI 全面重构、消除 `.panel-tabs` 撞车、清除硬编码色值、补齐触屏 ≥40px |
| `frontend/src/domains/cesium/components/LilGuiControls.vue` | 去掉内嵌容器冗余边框与硬编码色值，消除模块展开态双层套盒 |
| `README.md` | 三处版本号更新至 `V3.7.33`，版本演进表保持 3 行 |
| `Docs/Guide/CHANGELOG.md` | 顶部新增 `V3.7.33` 变更条目 |
| `Docs/Guide/project-structure.md` | 登记本维护日志 |
| `Docs/LLM_record/26-12/2026-12-13/2026-12-13-cesium-tool-panel-ui-redesign.md` | 本任务日志 |

---

## 遗留与风险

1. 未执行实机与开发服务器截图验证，视觉细节与真机触屏手感需用户实机复验。
2. 既有 `cesium-tool-theme.css` 令牌文件中部分旧语义命名（如 `--ctp-ice-rgb`、`--ctp-cyan`）在重构中被保留或替换为全站 `--brand-*` / `--shadow-rgb` 令牌，未直接删除令牌定义以免影响潜在外部引用。
