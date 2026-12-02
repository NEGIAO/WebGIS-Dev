# 2026-12-02 · 暂存区批次 Code Review 与版本归并 V3.7.22

## 日期与时间

2026-12-02 12:20

## 任务等级

L2（跨 61 文件暂存区审查 + 代码修复 + 文档与结构树同步 + 版本归并；不改架构、不动依赖）

## 问题分析

**核心症状**：暂存区累积了 2026-12-01 至 2026-12-02 期间多个并行会话的产物，共 61 个文件（+2324 / −1695），并携带 **6 个连续版本号**（V3.7.22 / 23 / 24 / 25 / 26 / 27）。这些版本号对应的是「同一天内多人并行推进的中间态」，而非 6 次独立发布的成果。

**根本原因**：

1. **并行会话各自升版**：`Force_command.md` §5 规定「L2/L3 各 +1 修订号、不合并」，多会话并行时按「后完成者顺延」处理。本次两个会话分别完成了 zh-CN 图标化、ThemedSelect 弹层、en-US 与天气图标、管理后台视觉，各自 +1，最终叠加出 6 个修订号。
2. **过程日志已按各自版本写入**：6 份日志与 CHANGELOG 条目已按内部号落盘，形成「一个批次 = 6 个版本」的错位。
3. **缺少提交前的批次收口**：暂存区未在提交前统一版本，直接提交会污染版本历史语义（一次提交出现 6 个版本号）。

**受影响模块**：根 `README.md`、`Docs/README_EN.md`、`Docs/Guide/CHANGELOG.md`、`Docs/Guide/{project-structure,frontend-structure}.md`；代码侧为 `common/ui/ThemedSelect`、`common/user/*`、`common/weather/*`、`common/chat/*`、`common/compass/*`、`ol/layer/AttributeTable`、`cesium/*`、`locales/*`。

**审查范围与方法**：逐文件读 `git diff --cached`，按「模板绑定是否闭合 / 图标是否注册 / 文案 key 是否双语言齐全 / 布局容器与定位上下文是否匹配 / 契约类型是否贯通」五条主线核对；辅以脚本化校验（相对链接、模板组件注册、emoji 残留扫描）。

## 修改内容

### 一、版本归并（V3.7.22–V3.7.27 → V3.7.22）

1. **CHANGELOG 六条合一条**：V3.7.22–V3.7.27 合并为单一 `V3.7.22 (2026-12-02)` 条目，分「文档体系重构 / 全站 emoji 图标化 / 天气图标改组件 / 用户中心与共享控件」四节共 25 项，顶部加**版本归并说明**，末尾附 7 份过程日志链接。
2. **根 README 三处**：项目简介行 `V3.7.27 → V3.7.22`；版本演进表改 3 行（V3.7.22 / V3.7.21 / V3.7.20）；页脚 `V3.7.22 · 开发中 · 最后更新 2026-12-02`。
3. **`Docs/README_EN.md` 三处**：简介行、页脚同步 V3.7.22；版本表**由 4 行收敛为 3 行**（原表多出 V3.7.24 一行，违反 §5「恒定 3 行」）。

### 二、代码缺陷修复

4. **ThemedSelect 弹层在矮视口下遮挡触发按钮**（`ThemedSelect.ts`）：原实现先按期望高度选边、再把 `top` 夹取进视口。当上下两侧都放不下 260px 菜单时（移动端横屏、小窗），夹取会把菜单顶回触发按钮上方，弹层直接盖住按钮，用户看不到当前选中项。改为：
   - 可用空间扣掉与按钮之间的 `gap`；
   - 菜单高度按可用空间收缩（`maxHeight` 内联下发，下限 96px ≈ 3 个选项）；
   - 选边规则改为「下方够放则下方，否则仅当上方也放不下才退到空间更大的一侧」。
5. **`scrollHeight` 替代 `offsetHeight`**（`ThemedSelect.ts`）：`offsetHeight` 已被 `max-height` 截断，矮视口下会把「真实高度」越算越小，视口恢复后菜单无法长回原高度；改用 `scrollHeight` 取未被截断的内容高度，使精修幂等。
6. **页签随宿主滚动丢失**（`AdminControlPanel.vue`）：本批把滚动从 `.admin-body` 移交宿主 `.panel-body`，页签因此会随内容滚出视野，长表格 / 长配置页失去唯一导航入口（重构前页签在滚动区之外，天然常驻）。`.tabs-nav` 补 `position: sticky; top: 0; z-index: 2`，在保留「单一滚动容器」新架构的同时恢复页签可达性。

### 三、文档纠错

7. **`Docs/Architecture/agent-capability-system.md`**：「当前版本以根 README『项目简介』行准」缺谓语，补为「行为准」。
8. **结构树同步**：`frontend-structure.md` 的 `ThemedSelect.ts` 补注 Teleport + fixed 定位与翻转/夹取/限高；`ApiManagementPanel.ts` 原描述「API 文档管理面板（接口筛选与详情复制）」与实际职责（配额消耗 / 模型调用统计 / 调用日志分页排序）不符，一并更正；`project-structure.md` 的 `26-12/` 目录注释补入本批主题。

## 修改原因

版本号在本仓库是**发布语义**（README 项目简介行是 `vite.config.js` 的正则读取源，前端展示的版本号由此注入）。一个批次出现 6 个版本号，会让「版本 → 做了什么」的对应关系失真，也让后续会话误判当前锚点。审查中发现的 3 处代码问题均属「在特定环境（矮视口 / 宿主滚动）下才暴露」的缺陷，不属于原任务范围外的新功能，故在本批内直接修复。

## 影响范围

- **版本读取链**：根 README「项目简介」行仍是唯一机器读取源，格式 `（当前版本 V3.7.22）` 未变，`vite.config.js` 正则继续命中。
- **共享控件**：`ThemedSelect` 的全部调用点（用户中心偏好设置 4 个下拉、管理端数据表选择、API 统计维度 / 角色等）共用同一套定位逻辑。
- **管理后台**：`.tabs-nav` 由静态改为吸附，仅影响滚动时的绘制层级，不改变页签结构与点击逻辑。
- 不涉及配置 key、后端路由、部署面与依赖。

## 解决方案

版本归并采用**「保留过程日志、只收口公开版本」**策略，与 V3.7.21 批次先例一致：日志文件名与内容不迁移、不改写，作为追溯链；CHANGELOG 用一条归并说明指向全部过程日志。

代码修复的取舍：

| 问题 | 候选方案 | 选定 |
|---|---|---|
| 矮视口遮挡 | A. 只夹取 `top`（现状，会遮挡）；B. 按可用空间收缩高度并重新选边；C. 打开时若空间不足直接改为全屏抽屉 | B（改动局限在定位函数，无新增 DOM） |
| 页签丢失 | A. 回退为 `.admin-body` 自建滚动（否定本批「单一滚动」设计）；B. `position: sticky`；C. 不做处理，记为风险 | B（保留新架构，仅恢复可达性；若吸附失效也不比现状更差） |

## 性能指标

不涉及。`ThemedSelect` 的定位计算在展开 / 滚动 / 缩放时触发，为一次性 `getBoundingClientRect` + `scrollHeight` 读取，无持续动画开销。

## 测试方案

### Agent 已执行

1. `npm run typecheck`（`vue-tsc --noEmit`）：**通过**，退出码 0，无输出。
2. `python Scripts/CheckStructureTree.py`：文档条目 781 / 磁盘文件 781，漏登记 0、幽灵条目 0，**通过**。
3. `python Scripts/CheckConfigRegistry.py`：B1–B4 / F1–F3 全绿，catalog 162 key、前端 `VITE_` 13 个，**通过**。
4. 相对链接校验脚本：`README.md` 30 个、`Docs/README_EN.md` 30 个 `Docs/` 相对链接全部存在，缺失 0。
5. emoji 残留扫描（`frontend/src` 下 `.vue` / `.ts`，跳过注释行）：剩余命中仅为八卦卦象 `☷☳☲☱☰☴☵☶`、箭头 `↔ ↕ ⇅`、`✓` 与注释内 `⚠️ / 🔴 / 👈`，均属规范明确保留项，无用户可见 emoji。
6. 模板组件注册核对：本批新增的 `ShieldCheck / Timer / RotateCcw / Save / ChevronLeft / ChevronRight / RefreshCw / Download / SearchIcon / Database / Bot / KeyRound / CheckCircle2 / Globe2 / MapPinned / RefreshCcw / Settings2 / Snowflake / BoxSelect / CircleCheck / AlertTriangle / Info / Loader2 / Moon / Sparkles / X / Check` 均在对应 `components` 中注册。
7. 文案 key 双语言核对：`admin.{exportCsv,exportingCsv,refreshRows,prevPage,nextPage,pageSizeLabel,searchRows}` 在中英两份 `locales/*/admin.ts` 中均存在；`weather.liveCurrent` 的 `{icon}` 占位符已在两份语言文件中同步移除，唯一调用点只传 `{text}`。
8. 平台红线自查：本批不触碰 `backend/`、`deploy/` 的运行逻辑（仅脚本控制台文案与 README），`deploy/.env` 生产基线三项未命中。
9. `git status --short` 复核：**未执行任何 Git 写操作**，未 `add`、未 `commit`、未 `stash`；本会话改动以「暂存区保留原批次 + 工作区叠加修复」的 `MM` 形态呈现，供用户逐项审阅。

### 待用户实机验证

1. **版本号链路**：重启 `npm run dev`，确认页面展示版本号为 `V3.7.22`（由 `vite.config.js` 从 README 正则注入）。
2. **矮视口下拉**（本次修复重点）：把浏览器窗口高度压到 ~360px，打开用户中心 → 偏好设置 → 底图下拉。预期：菜单不再盖住触发按钮，高度自动收缩并可内部滚动；把窗口拉高后重新展开，菜单恢复完整高度。
3. **页签吸附**：用户中心 → 管理 → 概览页向下滚动，确认 4 个页签吸附在面板顶部且不遮挡首张卡片；切换页签后仍能正常定位。
4. **下拉弹层基础回归**：底图 / 语言 / 单位 / Agent 模型四个下拉完整显示、不被面板下边缘裁切；点击选项可选中；点击空白处关闭；滚动面板时菜单跟随按钮移动。
5. **天气图标**：天气面板实况卡片、降雨聚焦、7 日预报三处图标为 Lucide 线性图标（随主题变色），无 `(props, { slots }) => h(Icon, …)` 之类函数源码泄漏。
6. **管理后台视觉**：390px 面板下页签单行 4 等分不截断；KPI 呈 2×2；数据管理工具栏三行排布、图标按钮点击区 40px；API 管理 5 页签可横向滚动且选中项自动滚入视野。
7. **移动端基线**：真机（非 F12 模拟）确认新增图标 glyph 与 40px 点击区；卡片 hover 抬升在触屏不粘滞。

## 变更文件清单

| 路径 | 说明 |
|---|---|
| `Docs/Guide/CHANGELOG.md` | V3.7.22–V3.7.27 六条合并为单一 V3.7.22 条目（含版本归并说明与 7 份日志链接） |
| `README.md` | 版本三处 → V3.7.22；版本演进表改 3 行（22 / 21 / 20） |
| `Docs/README_EN.md` | 版本三处 → V3.7.22；版本表由 4 行收敛为 3 行 |
| `frontend/src/domains/common/ui/ThemedSelect.ts` | 弹层限高与选边规则重写；`scrollHeight` 替代 `offsetHeight` |
| `frontend/src/domains/common/user/components/AdminControlPanel.vue` | `.tabs-nav` 补 `position: sticky` + `top: 0` + `z-index`，恢复页签常驻 |
| `Docs/Architecture/agent-capability-system.md` | 「项目简介」行准 → 行为准（补谓语） |
| `Docs/Guide/frontend-structure.md` | `ThemedSelect.ts` 补注弹层定位机制；`ApiManagementPanel.ts` 描述更正 |
| `Docs/Guide/project-structure.md` | `26-12/` 目录注释补入本批主题 |
| `Docs/LLM_record/26-12/2026-12-02/2026-12-02-staged-batch-consolidation-v3-7-22.md` | 本日志（新建） |

> 暂存区其余 52 个文件（`locales/*`、`weather/*`、`chat/*`、`compass/*`、`user/*`、`cesium/*`、`ol/*`、`backend/scripts/*`、`backend/README.md`、`frontend/README.md`、`Docs/Guide/faq.md`、`Docs/Guide/handover.md`、`.github/traffic.json` 及 7 份过程日志）经审查未发现需改动之处，**保持暂存区原样未触碰**。

## 遗留与风险

1. **版本号语义并存**：代码注释与 `Docs/TODO/` 中仍存在 `V3.7.22–V3.7.27` 字样，其中多数属于 **V3.7.15 / V3.7.19 / V3.7.20 历史批次的内部迭代号**（非本批版本）。按「历史注释不改写」原则未动，追溯时以 CHANGELOG 的归并说明为准。
2. **过程日志版本标注未改写**：7 份日志正文仍写各自内部号（如「版本收尾 V3.7.24 → V3.7.25」），这是刻意保留的追溯链，与 V3.7.21 批次先例一致；若需统一口径，须用户明确授权后单独处理。
3. **页签吸附未经浏览器实测**：`.admin-layout` 带 `container-type: inline-size`（`contain: layout`），理论上不影响 `sticky`，但不同内核表现可能不同。若实机发现不吸附，功能不回退（等同当前状态），可改为在 `.panel-body` 上加顶部占位。
4. **菜单仍保留 260px 上限**：底图预设接近 214 项时不会一次性全展开，属刻意长度上限；如需全部展示需另行产品决策。
5. **未做视觉回归**：本会话未启动 dev server 做截图比对，`vue-tsc` 通过不代表视觉与交互完全符合预期，以上「待用户实机验证」清单需用户逐项确认。
6. **`.github/traffic.json` 属自动采集数据**：随暂存区一并提交，内容为 2026-11-28 的 GitHub 流量快照，与代码改动无因果关系。

## 🔁 交接块

- **本次版本**：V3.7.22（2026-12-02）
- **任务等级**：L2
- **一句话结论**：把暂存区 6 个并行迭代号（V3.7.22–V3.7.27）归并为唯一版本 V3.7.22，修复 3 处环境相关缺陷（矮视口弹层遮挡、菜单高度不自愈、页签随滚动丢失），并同步 README / CHANGELOG / 结构树。
- **改动文件**：`README.md`、`Docs/README_EN.md`、`Docs/Guide/CHANGELOG.md`、`Docs/Guide/frontend-structure.md`、`Docs/Guide/project-structure.md`、`Docs/Architecture/agent-capability-system.md`、`frontend/src/domains/common/ui/ThemedSelect.ts`、`frontend/src/domains/common/user/components/AdminControlPanel.vue`、本日志。
- **日志路径**：`Docs/LLM_record/26-12/2026-12-02/2026-12-02-staged-batch-consolidation-v3-7-22.md`
- **门禁结果**：CheckStructureTree ✅（781/781）/ CheckConfigRegistry ✅（B1–B4、F1–F3 全绿）/ `vue-tsc --noEmit` ✅
- **待用户操作**：① 按下方实机清单验证；② 自行执行 `git add -A && git commit`（本会话未做任何 Git 写操作）；③ 如需彻底统一版本口径，授权后单独改写 7 份过程日志的版本标注。
- **遗留与风险**：见上节 1–6，其中「页签吸附未实测」与「菜单 260px 上限」为需用户确认项。
- **下一步建议**：若继续推进，建议从 `Docs/TODO/bugfix-optimization-plan.md` 的 P3-1（巨型文件拆分：`LandingView.vue` / `CesiumContainer.vue` / `MapContainer.vue`）入手；本批未触碰这三个文件。
