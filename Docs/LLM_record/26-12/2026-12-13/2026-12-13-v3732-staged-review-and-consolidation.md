# 暂存区 Code Review、行为回归修复与统一版本整合

> **后续归并更新**：用户随后明确指令把暂存区**全部**改动（含本日志当时排除的范围选择器批次，内部 V3.7.33–V3.7.40）统一为正式版本 V3.7.32。本日志「请勿把本批 commit message 误用于包含范围选择器的新一批提交」的提示已被该指令覆盖；最终发布口径与 commit message 见 [终审日志](2026-12-13-v3732-final-review-and-release-consolidation.md)。

- **日期与时间**：2026-12-13 14:29（Asia/Shanghai）
- **任务等级**：L2（审查与局部 Bug 修复；不新增架构调整）
- **本次版本**：V3.7.31 → V3.7.32。
- **授权与范围**：用户要求整合最初暂存区的 166 个文件，并明确将随后并行完成的 PNG 截断回注修复纳入本批。依 Force_command §0，以用户指定 V3.7.32 覆盖 §5 的逐任务递增规则。仅执行 Git 只读命令，不暂存、不提交、不切分支。
- **过程记录**：最初暂存版本为 V3.7.37，审查期间另一个并行工作将 PNG 修复和 V3.7.38 写入暂存区，后续索引仍有外部更新（含本会话文件被暂存）；本会话未执行 Git 写操作，亦未替用户撤销外部暂存。正式发布号以根 README 为准，过程日志的旧内部编号保留用于追溯。

## 一、问题分析（实施前）

1. **版本记录碎片化**：未发布工作分别使用 V3.7.32–V3.7.38，README 只剩内部号摘要，英文页落后；根因是多批次独立递增。影响 README、CHANGELOG、TODO 状态与结构树。采用单一 V3.7.32 正式条目汇总，保留过程日志并增加归并说明，恢复 README 最近三个正式版本。
2. **Cesium 导出遗漏点与内洞**：新增无头导出复用 `collectEntityShapes()`，该收集器只识别 `entity.point`，而 GeoJSON 导入默认创建 billboard；Polygon 只读取 hierarchy.positions，遗漏 holes。触发后会导出空集合或静默丢失点和洞，影响 AI 命令导出与下载导出。采用补齐既有收集/序列化契约并增加真实实体回归，避免在命令层建立第二套几何转换器。
3. **TOC 页签状态丢失**：拆分前 CRS 覆盖、共享扫描结果和样式表单属于父面板；拆分后子组件处于 `v-if` 分支，切页签即销毁，返回后 CRS 静默回自动、样式回默认。影响上传坐标准确性及已有样式。采用保留上传与样式子组件实例的方式修复，不回退已完成的组件拆分。
4. **PNG 仅有头部时误报格式**：新增预检把所有“块边界结束”都当成仅缺 IEND；只有签名或 IHDR、没有任何 IDAT 的 PNG 也被追加 IEND，随后 PIL 报 cannot load / identify image，重新落回“仅支持 PNG”错误。已用真实字节构造复现。只允许已出现 IHDR 与 IDAT 的缺 IEND 输入进入补齐；没有图像数据时明确拒绝为不完整，并补结构与端到端回归、像素一致性断言。
5. **减少动效样式被覆盖**：本批在 `user-center-theme.css` 末尾重复新增 `.uc-spin` 与 keyframes，覆盖前面 `prefers-reduced-motion: reduce` 的时长规则。删除重复声明，沿用既有旋转与减少动效处理。
6. **底图绑定漏同步与假成功**：两面板切换适配器时只订事件，不读取新引擎当前底图，漏掉注册前已发生的切换；Cesium 容器丢弃 `setBasemapById()` 的 false，adapter 随后仍广播请求 id，造成三维引擎未就绪/不支持预设时地图与面板错位。采用订阅后立即读取真实状态、保留切换结果并拒绝未应用的请求；面板捕获失败并回对齐，避免异步 watcher 的未处理拒绝。补齐切引擎、拒绝切换与并发事件的行为回归，不只测试广播次数。
7. **PNG 完整块不等于完整像素流**：已用内存字节构造复现：IHDR 声明 64 行，IDAT 包含仅 32 行的完整 zlib 流，长度与 CRC/IEND 均合法；Pillow 在 `LOAD_TRUNCATED_IMAGES=False` 下仍写出 64 行，后半图填零。另缺 zlib 校验尾字节也可能被 Pillow 接受。根因是块流预检与 Pillow 解码均不能证明扫描行字节齐全。采用尺寸上限检查后、Pillow 像素解码前的有界流式 zlib 校验：按 IHDR 颜色类型、位深及 Adam7 七轮计算预期扫描行字节，限制每次解压内存并核对累计字节数与 zlib EOF；保持非 PNG 路径原样。只验块 CRC 或开启 Pillow 宽松解码均不能解决半张图，弃用。回归将覆盖 RGB/RGBA 半数扫描行、缺 zlib 校验尾、正常透明/调色板/灰度/16 位与交错 PNG，并验证尺寸拒绝发生在解压之前。

## 二、解决方案与理由

文档迁移补查（已实施）：新归档方案仍使用原目录下的 `../Architecture/`、`../Guide/`、`../LLM_record/`，迁至 archive 后均断链；新底图日志的方案链接也少一层。仅修本批新增/迁移文档的相对链接，并登记本轮新增测试；三份直接迁移方案补旧路径转向页，承接历史日志仍在使用的链接；既有 CHANGELOG 历史断链只记 TODO，不扩大为全历史重写。

| 方案 | 取舍 |
|---|---|
| 只统一版本文案 | 不能解决已确认的导出数据丢失，弃用。 |
| 重写图层与引擎架构 | 超出本次审查范围且增加回归面，弃用。 |
| 修补现有契约、补行为回归、统一发布文档 | 复用当前分层与注册机制，采用。 |

实施顺序：分析日志 → 局部修复与回归 → 版本与结构文档 → 类型/构建/测试/门禁 → 只读复核 Git 差异。

```mermaid
flowchart LR
    subgraph Before[审查前]
        A[Cesium GeoJSON / KML 实体] --> B[collectEntityShapes]
        B --> C[只识别 point / 只取外环]
        C --> D[GeoJSON 丢点与内洞]
        P[内部 V3.7.32 至 V3.7.38] --> Q[多个发布条目]
    end
    subgraph After[本次修复]
        A2[Cesium 实体] --> B2[补齐点与多边形收集]
        B2 --> C2[共享 GeoJSON 序列化]
        C2 --> D2[文件导出 / 无头 AI 导出]
        P2[过程日志与审查结果] --> Q2[V3.7.32 正式记录]
    end
```

## 三、修改内容

补充工具可达性核查：`MapCommandBus` 已支持三维矢量导出，但发给模型的 `agentToolsSchema.ts` 仍写“仅 2D”，模型会据此拒绝三维请求。将描述同步为双引擎矢量导出及三维模型/栅格限制，保持执行代码与工具声明一致。

- 修复底图注册/引擎切换漏同步、初始化和回灌反向下发、失败假成功与未处理拒绝；正向调用仅由用户选择触发。
- Cesium GeoJSON 导出保留 billboard 点、多边形内洞及嵌套岛，过滤非有限坐标与退化环；同步工具说明。
- TOC 切页签保留上传 CRS、共享扫描结果与样式表单，其他页签维持原卸载生命周期；恢复减少动效规则。
- PNG 头部/块流截断明确拒绝，仅缺 IEND 时补齐；在尺寸检查后以 64 KiB 有界校验解压像素流，拒绝半张图、缺 zlib 尾与超量扫描行。
- README 三处与 CHANGELOG 统一为 V3.7.32，保留最近三个正式版本；英文页链接 SSOT，7 份过程日志增加归并说明，TODO/结构树和归档链接同步。

## 四、修改原因与影响范围

保证本批提交内容可审查、版本含义统一，并修复暂存代码引入的数据完整性与交互问题。范围包括双引擎底图、Cesium 导出、共享面板、影像坐标往返及相关文档。既有重构只审查其结果，不继续扩大架构调整。

## 五、性能指标

未实测；本次不声明性能提升。

## 六、测试方案

### Agent 已执行

| 范围 / 时间点 | 命令或检查 | 实际结果 |
|---|---|---|
| 本批前端修复完成、外部范围选择器写入前（14:49） | `npm test` | 26 文件、205 测试通过（初始 24 文件/191 测试）。 |
| 同上 | `npm run typecheck`、`node node_modules/typescript/bin/tsc --noEmit` | 均退出 0。 |
| 同上 | `npm run build` | 通过，14.28s；仍有 >300 kB chunk 体积提示，未提高阈值。 |
| 本批前端差异 | ESLint 改动 117 文件；后续底图文件及 `agentToolsSchema.ts` 定向检查 | 0 error；仓库配置忽略 cesium-navigation 的 3 个 vendor 文件（有 warning，未谎报已 lint）。 |
| 本批后端最终状态 | `backend/.venv/Scripts/python.exe -m pytest -q` | 378 passed、10 subtests passed；2 个依赖弃用警告（anyio / Starlette）。 |
| PNG 专项 | 截断与透明度相关测试 | 77 passed，含 RGB/RGBA、全部合法颜色/位深与 Adam7、小尺寸空轮和跨 IDAT。 |
| 门禁脚本回归 | `python -m unittest discover -s Scripts/tests -q` | 11 项通过。 |
| 本批门禁快照（外部范围选择器写入前） | 7 项仓库门禁 | 全通过：前端树 823=823、后端 119=119、TODO 39 项无漏索引、84 组件、域依赖 0、配置 172/25 key、UI 0/0/12/761、正式 V3.7.32。 |
| 平台红线最终扫描 | Force_command §11.2 两条模式扫描 | 35 处均为体积云 `maxRayDist*` 参数误命中，无其它禁项；生产危险配置无命中。 |
| 本批文档链接 | 新增/修改/迁移文档的相对文件链接校验（不重写历史 CHANGELOG） | 0 个断链；历史存量问题记入 TODO。 |
| 收尾全工作区复核（外部范围选择器写入后） | `npm run build` | **当时失败**：ExtentPicker 模板 TypeScript 断言被按 JS 解析；其后并行会话已继续改该文件，未在本会话重验。 |
| 同次全工作区门禁 | 结构树 / UI | **当时失败**：外部新增 extentFromFile/useExtentTocSources 未登记；原生 select 0→1、hex 761→769。用户明确排除此批，交由并行会话处理；其后状态不作完成声明。其它配置/域依赖/文档/Vue 门禁通过。 |
| 空白检查 | `git diff --check HEAD`（只读） | 报历史 Markdown 硬换行的行尾双空格及 CSS EOF 空行；仅收掉本会话 CSS 多余 EOF 空行，未重写历史文本。 |

**验证边界**：最后一次前端通过结果属于 14:49 的已审查代码快照，不能当作后来整个共享工作区通过的证明。后端 378 项为像素流修复后的最终结果。`agentToolsSchema.ts` 之后仅改工具描述，ESLint 单独通过；随后全构建被外部工作阻断。

### 待用户实机验证

- 双引擎中切换面板底图、图层树与 AI 切换，并观察面板与 URL；关闭/重开与 2D/3D 切换。
- 导入包含点和带洞多边形的矢量数据，分别下载与调用 AI GeoJSON 导出，对照要素和内洞。
- TOC 上传/共享资源/样式页签与触屏交互；原故障 PNG 与正常透明 PNG 的回注。
- 审阅本日志 Mermaid 图；真机 UI/WebGL 验收不能由单测替代。

## 七、变更文件清单

本表列本批相对 HEAD 的文件（包含用户原暂存改动和本轮修复）；不包含下列已明确排除的范围选择器专属文件。共享文件中另一会话的后续编辑保留，表中不将其归为本会话实现。ControlsPanel 的旧 OL 路径已由用户原暂存重命名至 common/shell。

| 仓库相对路径 | 内容 |
|---|---|
| `.gitignore` | 排除本地快捷方式文件。 |
| `Docs/Guide/CHANGELOG.md` | 本批整合为单条 V3.7.32；外部范围选择器的 V3.7.33 条目保留。 |
| `Docs/Guide/backend-structure.md` | 同步源文件/测试/文档树与功能说明；保留外部新增条目。 |
| `Docs/Guide/dev-guide.md` | 更新当前开发指引、SSOT 链接或历史草案状态。 |
| `Docs/Guide/frontend-structure.md` | 同步源文件/测试/文档树与功能说明；保留外部新增条目。 |
| `Docs/Guide/project-structure.md` | 同步源文件/测试/文档树与功能说明；保留外部新增条目。 |
| `Docs/LLM_record/26-12/2026-12-13/2026-12-13-basemap-panel-bidirectional-binding.md` | 过程记录、归并说明与本轮审查/验证交接。 |
| `Docs/LLM_record/26-12/2026-12-13/2026-12-13-code-and-asset-cleanup.md` | 过程记录、归并说明与本轮审查/验证交接。 |
| `Docs/LLM_record/26-12/2026-12-13/2026-12-13-docs-and-todo-reconciliation.md` | 过程记录、归并说明与本轮审查/验证交接。 |
| `Docs/LLM_record/26-12/2026-12-13/2026-12-13-georef-prompt-presets.md` | 过程记录、归并说明与本轮审查/验证交接。 |
| `Docs/LLM_record/26-12/2026-12-13/2026-12-13-georef-restore-truncated-png.md` | 过程记录、归并说明与本轮审查/验证交接。 |
| `Docs/LLM_record/26-12/2026-12-13/2026-12-13-l3-architecture-cleanup.md` | 过程记录、归并说明与本轮审查/验证交接。 |
| `Docs/LLM_record/26-12/2026-12-13/2026-12-13-ui-icons-and-tokens-cleanup.md` | 过程记录、归并说明与本轮审查/验证交接。 |
| `Docs/LLM_record/26-12/2026-12-13/2026-12-13-v3732-staged-review-and-consolidation.md` | 过程记录、归并说明与本轮审查/验证交接。 |
| `Docs/README_EN.md` | 更新当前开发指引、SSOT 链接或历史草案状态。 |
| `Docs/Refactor.md` | 更新当前开发指引、SSOT 链接或历史草案状态。 |
| `Docs/TODO/2026-11-27-basemap-catalog-requirements.md` | 更新实施/归档状态、旧路径转向或登记剩余问题。 |
| `Docs/TODO/2026-11-28-ogc-map-services-complete-plan.md` | 更新实施/归档状态、旧路径转向或登记剩余问题。 |
| `Docs/TODO/2026-11-28-ogc-standard-map-services-alignment-plan.md` | 更新实施/归档状态、旧路径转向或登记剩余问题。 |
| `Docs/TODO/2026-11-28-remove-legacy-basemap-category-group-plan.md` | 更新实施/归档状态、旧路径转向或登记剩余问题。 |
| `Docs/TODO/2026-12-01-layer-geometry-metrics-plan.md` | 更新实施/归档状态、旧路径转向或登记剩余问题。 |
| `Docs/TODO/2026-12-08-sidepanel-ui-alignment-plan.md` | 更新实施/归档状态、旧路径转向或登记剩余问题。 |
| `Docs/TODO/2026-12-08-ui-primitives-plan.md` | 更新实施/归档状态、旧路径转向或登记剩余问题。 |
| `Docs/TODO/2026-12-11-download-backend-restore-enhance-plan.md` | 更新实施/归档状态、旧路径转向或登记剩余问题。 |
| `Docs/TODO/2026-12-11-geotiff-ai-roundtrip-plan.md` | 更新实施/归档状态、旧路径转向或登记剩余问题。 |
| `Docs/TODO/2026-12-13-basemap-panel-bidirectional-binding-plan.md` | 更新实施/归档状态、旧路径转向或登记剩余问题。 |
| `Docs/TODO/2026-12-13-l3-architecture-debt-proposals.md` | 更新实施/归档状态、旧路径转向或登记剩余问题。 |
| `Docs/TODO/README.md` | 更新实施/归档状态、旧路径转向或登记剩余问题。 |
| `Docs/TODO/archive/2026-11-27-basemap-catalog-requirements.md` | 历史方案归档；修正迁移后的链接或本批落地编号。 |
| `Docs/TODO/archive/2026-11-28-ogc-map-services-complete-plan.md` | 历史方案归档；修正迁移后的链接或本批落地编号。 |
| `Docs/TODO/archive/2026-11-28-ogc-standard-map-services-alignment-plan.md` | 历史方案归档；修正迁移后的链接或本批落地编号。 |
| `Docs/TODO/archive/2026-11-28-remove-legacy-basemap-category-group-plan.md` | 历史方案归档；修正迁移后的链接或本批落地编号。 |
| `Docs/TODO/archive/2026-12-01-layer-geometry-metrics-plan.md` | 历史方案归档；修正迁移后的链接或本批落地编号。 |
| `Docs/TODO/archive/2026-12-08-sidepanel-ui-alignment-plan.md` | 历史方案归档；修正迁移后的链接或本批落地编号。 |
| `Docs/TODO/archive/2026-12-11-download-backend-restore-enhance-plan.md` | 历史方案归档；修正迁移后的链接或本批落地编号。 |
| `Docs/TODO/archive/2026-12-11-geotiff-ai-roundtrip-plan.md` | 历史方案归档；修正迁移后的链接或本批落地编号。 |
| `Docs/TODO/archive/2026-12-13-l3-architecture-debt-proposals.md` | 历史方案归档；修正迁移后的链接或本批落地编号。 |
| `Docs/TODO/archive/plan-download-feature-git-marker.md` | 历史方案归档；修正迁移后的链接或本批落地编号。 |
| `Docs/TODO/archive/proxy-ssrf-hardening-plan.md` | 历史方案归档；修正迁移后的链接或本批落地编号。 |
| `Docs/TODO/bugfix-optimization-plan.md` | 更新实施/归档状态、旧路径转向或登记剩余问题。 |
| `Docs/TODO/plan-download-feature-git-marker.md` | 更新实施/归档状态、旧路径转向或登记剩余问题。 |
| `Docs/TODO/proxy-ssrf-hardening-plan.md` | 更新实施/归档状态、旧路径转向或登记剩余问题。 |
| `README.md` | 本批版本三处与最近三条摘要；后续有外部 V3.7.33 新版本写入，予以保留。 |
| `Scripts/CheckUiConventions.py` | UI 门禁移除废弃样式豁免并收紧基线。 |
| `Scripts/ui-conventions-baseline.json` | UI 门禁移除废弃样式豁免并收紧基线。 |
| `backend/domains/tiles/georef/georef_engine.py` | PNG 块流检查、缺 IEND 补齐、有界像素流完整性校验。 |
| `backend/tests/test_georef_restore_truncated.py` | PNG 截断、扫描行完整性、颜色模式与像素守恒回归。 |
| `frontend/index.html` | 移除 BootCDN 字体，版本注释链接机器读取源。 |
| `frontend/package.json` | 移除废弃字体命令和冗余依赖声明字段。 |
| `frontend/public/ShareData/manifest.json` | 新增道路提取 GeoTIFF 样例及共享清单。 |
| `frontend/public/ShareData/河南大学金明校区/HENU_道路提取.tif` | 新增道路提取 GeoTIFF 样例及共享清单。 |
| `frontend/public/images/njnu-media/d-bg2_2.png` | 删除零引用预览页面/位图资源。 |
| `frontend/public/images/njnu-media/hero-ring-preview.html` | 删除零引用预览页面/位图资源。 |
| `frontend/scripts/generate-fa-subset.py` | 删除废弃 Font Awesome 子集生成脚本。 |
| `frontend/scripts/subset-fontawesome.py` | 删除废弃 Font Awesome 子集生成脚本。 |
| `frontend/src/App.vue` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/api/backend.ts` | 删除废弃转发壳或已被统一令牌/图标取代的样式。 |
| `frontend/src/app/HomeView.ts` | 图标迁移、共享面板与导出接线、旧声明清理（组合根可能含外部范围来源接线）。 |
| `frontend/src/app/HomeView.vue` | 图标迁移、共享面板与导出接线、旧声明清理（组合根可能含外部范围来源接线）。 |
| `frontend/src/app/LandingView.ts` | 图标迁移、共享面板与导出接线、旧声明清理（组合根可能含外部范围来源接线）。 |
| `frontend/src/app/LandingView.vue` | 图标迁移、共享面板与导出接线、旧声明清理（组合根可能含外部范围来源接线）。 |
| `frontend/src/app/OAuthCallbackView.ts` | 图标迁移、共享面板与导出接线、旧声明清理（组合根可能含外部范围来源接线）。 |
| `frontend/src/app/OAuthCallbackView.vue` | 图标迁移、共享面板与导出接线、旧声明清理（组合根可能含外部范围来源接线）。 |
| `frontend/src/app/PrivacyPolicy.ts` | 图标迁移、共享面板与导出接线、旧声明清理（组合根可能含外部范围来源接线）。 |
| `frontend/src/app/PrivacyPolicy.vue` | 图标迁移、共享面板与导出接线、旧声明清理（组合根可能含外部范围来源接线）。 |
| `frontend/src/app/RegisterView.ts` | 图标迁移、共享面板与导出接线、旧声明清理（组合根可能含外部范围来源接线）。 |
| `frontend/src/app/RegisterView.vue` | 图标迁移、共享面板与导出接线、旧声明清理（组合根可能含外部范围来源接线）。 |
| `frontend/src/app/TermsOfService.ts` | 图标迁移、共享面板与导出接线、旧声明清理（组合根可能含外部范围来源接线）。 |
| `frontend/src/app/TermsOfService.vue` | 图标迁移、共享面板与导出接线、旧声明清理（组合根可能含外部范围来源接线）。 |
| `frontend/src/app/composables/useHomeEngineSwitch.ts` | 三维无头 GeoJSON 导出接线与工具能力描述对齐。 |
| `frontend/src/app/composables/useHomeLayerAndMapRouting.ts` | 图标迁移、共享面板与导出接线、旧声明清理（组合根可能含外部范围来源接线）。 |
| `frontend/src/app/composables/useLandingGithubAndVersion.ts` | 图标迁移、共享面板与导出接线、旧声明清理（组合根可能含外部范围来源接线）。 |
| `frontend/src/assets/cesium-tool-theme.css` | 删除废弃转发壳或已被统一令牌/图标取代的样式。 |
| `frontend/src/assets/fontawesome-subset.css` | 删除废弃转发壳或已被统一令牌/图标取代的样式。 |
| `frontend/src/assets/ui-panel-theme.css` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/assets/user-center-theme.css` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/cesium.d.ts` | 桥接 Cesium 官方声明并保留 CDN 懒加载扩展契约。 |
| `frontend/src/domains/cesium/adapter/CesiumAdapter.ts` | 底图读取/切换/广播契约及失败与异步真实状态处理。 |
| `frontend/src/domains/cesium/components/CesiumContainer.ts` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/domains/cesium/components/CesiumContainer.vue` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/domains/cesium/components/CesiumToolPanel.ts` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/domains/cesium/components/CesiumToolPanel.vue` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/domains/cesium/components/LilGuiControls.vue` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/domains/cesium/composables/draw/useCesiumDrawMeasure.ts` | 修正迁移后的注释/文档引用。 |
| `frontend/src/domains/cesium/composables/draw/useCesiumRouteRendering.ts` | 修正迁移后的注释/文档引用。 |
| `frontend/src/domains/cesium/composables/interaction/useCesiumInteractions.ts` | 坐标 HUD 结构化与本地化。 |
| `frontend/src/domains/cesium/composables/interaction/useCesiumRenderMode.ts` | 修正迁移后的注释/文档引用。 |
| `frontend/src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts` | 底图读取/切换/广播契约及失败与异步真实状态处理。 |
| `frontend/src/domains/cesium/composables/scene/useCesiumAtmosphereAndHud.ts` | 坐标 HUD 结构化与本地化。 |
| `frontend/src/domains/cesium/modules/analysis/visibilityAnalysis.ts` | 官方 Cesium 类型与合法动态属性读取收敛。 |
| `frontend/src/domains/cesium/modules/planar-route/composables/useCesiumRenderer.ts` | 官方 Cesium 类型接入、空值收窄与私有 API 守卫。 |
| `frontend/src/domains/cesium/modules/planar-route/composables/useKmzImport.ts` | 官方 Cesium 类型接入、空值收窄与私有 API 守卫。 |
| `frontend/src/domains/cesium/modules/planar-route/composables/useLineAngle.ts` | 官方 Cesium 类型接入、空值收窄与私有 API 守卫。 |
| `frontend/src/domains/cesium/modules/planar-route/composables/usePolygonAreaEditor.ts` | 官方 Cesium 类型接入、空值收窄与私有 API 守卫。 |
| `frontend/src/domains/cesium/modules/planar-route/composables/useRouteCalc.ts` | 官方 Cesium 类型接入、空值收窄与私有 API 守卫。 |
| `frontend/src/domains/cesium/modules/planar-route/planarRouteController.ts` | 官方 Cesium 类型接入、空值收窄与私有 API 守卫。 |
| `frontend/src/domains/cesium/modules/planar-route/utils/drawPolygon.ts` | 官方 Cesium 类型接入、空值收窄与私有 API 守卫。 |
| `frontend/src/domains/cesium/modules/planar-route/utils/frustum.ts` | 官方 Cesium 类型接入、空值收窄与私有 API 守卫。 |
| `frontend/src/domains/cesium/modules/planar-route/utils/kmz/document.ts` | 官方 Cesium 类型接入、空值收窄与私有 API 守卫。 |
| `frontend/src/domains/cesium/modules/planar-route/utils/kmz/routeData.ts` | 官方 Cesium 类型接入、空值收窄与私有 API 守卫。 |
| `frontend/src/domains/cesium/modules/planar-route/utils/kmz/types.ts` | 官方 Cesium 类型接入、空值收窄与私有 API 守卫。 |
| `frontend/src/domains/cesium/modules/planar-route/utils/lineAngleIndicator.ts` | 官方 Cesium 类型接入、空值收窄与私有 API 守卫。 |
| `frontend/src/domains/cesium/modules/planar-route/utils/map.ts` | 官方 Cesium 类型接入、空值收窄与私有 API 守卫。 |
| `frontend/src/domains/cesium/modules/planar-route/utils/planarControllerSetup.ts` | 官方 Cesium 类型接入、空值收窄与私有 API 守卫。 |
| `frontend/src/domains/cesium/modules/planar-route/utils/planarLine.ts` | 官方 Cesium 类型接入、空值收窄与私有 API 守卫。 |
| `frontend/src/domains/cesium/modules/planar-route/utils/planarRouteKmzIO.ts` | 官方 Cesium 类型接入、空值收窄与私有 API 守卫。 |
| `frontend/src/domains/cesium/modules/planar-route/utils/planarRoutePlanner.ts` | 官方 Cesium 类型接入、空值收窄与私有 API 守卫。 |
| `frontend/src/domains/cesium/modules/planar-route/utils/planarTerrain.ts` | 官方 Cesium 类型接入、空值收窄与私有 API 守卫。 |
| `frontend/src/domains/cesium/modules/route-fly/routeSerialize.ts` | 官方 Cesium 类型与合法动态属性读取收敛。 |
| `frontend/src/domains/cesium/stores/cesiumLayerNodeBuilder.ts` | 修正迁移后的注释/文档引用。 |
| `frontend/src/domains/cesium/stores/cesiumLayers.ts` | 三维图层无头序列化与 store 导出闭环。 |
| `frontend/src/domains/cesium/utils/cesiumLayerSerialization.ts` | 保留 billboard 点与多层洞/岛，过滤非法坐标。 |
| `frontend/src/domains/cesium/vendors/cesium-navigation/core/Utils.ts` | 官方 Cesium 类型接入、空值收窄与私有 API 守卫。 |
| `frontend/src/domains/cesium/vendors/cesium-navigation/core/loadView.ts` | 官方 Cesium 类型接入、空值收窄与私有 API 守卫。 |
| `frontend/src/domains/cesium/vendors/cesium-navigation/viewModels/ResetViewNavigationControl.ts` | 官方 Cesium 类型接入、空值收窄与私有 API 守卫。 |
| `frontend/src/domains/common/chat/agent/MapCommandBus.ts` | 三维无头 GeoJSON 导出接线与工具能力描述对齐。 |
| `frontend/src/domains/common/chat/agent/mapCommand/cesiumAdapter.ts` | 三维无头 GeoJSON 导出接线与工具能力描述对齐。 |
| `frontend/src/domains/common/chat/agent/mapCommand/olAdapter.ts` | 三维无头 GeoJSON 导出接线与工具能力描述对齐。 |
| `frontend/src/domains/common/chat/agent/mapCommand/shared.ts` | 三维无头 GeoJSON 导出接线与工具能力描述对齐。 |
| `frontend/src/domains/common/chat/components/ChatServiceStatus.vue` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/domains/common/chat/constants/agentCapabilityRegistry.ts` | 修正迁移后的注释/文档引用。 |
| `frontend/src/domains/common/chat/constants/agentToolsSchema.ts` | 三维无头 GeoJSON 导出接线与工具能力描述对齐。 |
| `frontend/src/domains/common/command-bus/GISCommander.ts` | 三维无头 GeoJSON 导出接线与工具能力描述对齐。 |
| `frontend/src/domains/common/data-import/components/GeorefStudio.ts` | 提示词/UI 图标或底图双向同步；本轮用户事件独立下发与失败回对齐。 |
| `frontend/src/domains/common/data-import/components/GeorefStudio.vue` | 提示词/UI 图标或底图双向同步；本轮用户事件独立下发与失败回对齐。 |
| `frontend/src/domains/common/data-import/decompressor.ts` | 复用公共路径工具，清除私有副本。 |
| `frontend/src/domains/common/data-import/parsers/shp/datasets.ts` | 复用公共路径工具，清除私有副本。 |
| `frontend/src/domains/common/data-import/utils/georefPromptPresets.ts` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/domains/common/layer-tree/actions/unifiedActionRouter.ts` | 修正迁移后的注释/文档引用。 |
| `frontend/src/domains/common/layer-tree/components/TOCPanel.ts` | TOC 组件拆分/状态保留、共享侧栏迁域与注册接线。 |
| `frontend/src/domains/common/layer-tree/components/TOCPanel.vue` | TOC 组件拆分/状态保留、共享侧栏迁域与注册接线。 |
| `frontend/src/domains/common/layer-tree/components/TOCStyleTab.ts` | TOC 组件拆分/状态保留、共享侧栏迁域与注册接线。 |
| `frontend/src/domains/common/layer-tree/components/TOCStyleTab.vue` | TOC 组件拆分/状态保留、共享侧栏迁域与注册接线。 |
| `frontend/src/domains/common/layer-tree/components/TOCUploadAndSharedSection.ts` | TOC 组件拆分/状态保留、共享侧栏迁域与注册接线。 |
| `frontend/src/domains/common/layer-tree/components/TOCUploadAndSharedSection.vue` | TOC 组件拆分/状态保留、共享侧栏迁域与注册接线。 |
| `frontend/src/domains/common/map-adapter/IMapEngineAdapter.ts` | 底图读取/切换/广播契约及失败与异步真实状态处理。 |
| `frontend/src/domains/common/shell/ControlsPanel.ts` | TOC 组件拆分/状态保留、共享侧栏迁域与注册接线。 |
| `frontend/src/domains/common/shell/ControlsPanel.vue` | TOC 组件拆分/状态保留、共享侧栏迁域与注册接线。 |
| `frontend/src/domains/common/shell/domainPanelRegistry.ts` | TOC 组件拆分/状态保留、共享侧栏迁域与注册接线。 |
| `frontend/src/domains/common/ui/BrandIcon.ts` | 新增 Google/GitHub/Vue/Docker 品牌图标组件。 |
| `frontend/src/domains/common/ui/BrandIcon.vue` | 新增 Google/GitHub/Vue/Docker 品牌图标组件。 |
| `frontend/src/domains/common/user/components/AdminControlPanel.ts` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/domains/common/user/components/FloatingAccountPanel.ts` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/domains/common/user/components/FloatingAccountPanel.vue` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/domains/common/user/components/tabs/OverviewTab.ts` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/domains/common/user/components/tabs/OverviewTab.vue` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/domains/common/user/components/tabs/PreferencesTab.ts` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/domains/common/user/components/tabs/PreferencesTab.vue` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/domains/common/user/components/tabs/SecurityTab.ts` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/domains/common/user/components/tabs/SecurityTab.vue` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/domains/common/utils/viewScale/cesiumScale.ts` | 修正迁移后的注释/文档引用。 |
| `frontend/src/domains/common/utils/viewScale/constants.ts` | 修正迁移后的注释/文档引用。 |
| `frontend/src/domains/common/utils/viewScale/openlayersScale.ts` | 修正迁移后的注释/文档引用。 |
| `frontend/src/domains/common/utils/viewScale/precision.ts` | 修正迁移后的注释/文档引用。 |
| `frontend/src/domains/common/utils/viewScale/webMercator.ts` | 修正迁移后的注释/文档引用。 |
| `frontend/src/domains/common/utils/viewScaleConverter.ts` | 修正迁移后的注释/文档引用。 |
| `frontend/src/domains/ol/adapter/OpenLayersAdapter.ts` | 底图读取/切换/广播契约及失败与异步真实状态处理。 |
| `frontend/src/domains/ol/components/MapContainer.ts` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/domains/ol/components/MapContainer.vue` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/domains/ol/components/MapControlsBar.vue` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/domains/ol/components/MapDownloader.ts` | 提示词/UI 图标或底图双向同步；本轮用户事件独立下发与失败回对齐。 |
| `frontend/src/domains/ol/components/MapDownloader.vue` | 提示词/UI 图标或底图双向同步；本轮用户事件独立下发与失败回对齐。 |
| `frontend/src/domains/ol/components/MapSwipeController.ts` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/domains/ol/components/MapSwipeController.vue` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/domains/ol/components/MyDownloadTasks.ts` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/domains/ol/components/MyDownloadTasks.vue` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/domains/ol/layer/components/AttributeTable.ts` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/domains/ol/layer/components/AttributeTable.vue` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/domains/ol/layer/components/LayerControlPanel.ts` | UI 图标/主题令牌收敛、显式实例成员与关联组件接线。 |
| `frontend/src/locales/en-US/cesium-basic.ts` | 补齐提示词、推荐平台和坐标 HUD 双语词条（含外部后续编辑）。 |
| `frontend/src/locales/en-US/misc.ts` | 补齐提示词、推荐平台和坐标 HUD 双语词条（含外部后续编辑）。 |
| `frontend/src/locales/zh-CN/cesium-basic.ts` | 补齐提示词、推荐平台和坐标 HUD 双语词条（含外部后续编辑）。 |
| `frontend/src/locales/zh-CN/misc.ts` | 补齐提示词、推荐平台和坐标 HUD 双语词条（含外部后续编辑）。 |
| `frontend/tests/basemap/basemapAdapterBinding.test.ts` | 底图 adapter 与面板订阅、失败、真实状态广播回归。 |
| `frontend/tests/basemap/basemapPanelBinding.test.ts` | 底图 adapter 与面板订阅、失败、真实状态广播回归。 |
| `frontend/tests/cesium/exportLayerGeoJson.test.ts` | 三维导出命令与 billboard 点/内洞/岛/非法几何回归。 |
| `frontend/tests/extent/extentTocSources.test.ts` | 提示词预设双语键及占位符契约回归。 |
| `frontend/tests/georef/georefPromptPresets.test.ts` | 提示词预设双语键及占位符契约回归。 |
| `frontend/tests/layer-tree/tocTabState.test.ts` | 真实模板驱动的 TOC 页签状态与卸载生命周期回归。 |

排除的并行工作：

- `Docs/LLM_record/26-12/2026-12-13/2026-12-13-extent-source-unification.md`
- `frontend/src/domains/common/components/ExtentPicker.ts`
- `frontend/src/domains/common/components/ExtentPicker.vue`
- `frontend/src/domains/common/data-import/utils/extentFromFile.ts`
- `frontend/src/domains/ol/layer/composables/useExtentTocSources.ts`
- `frontend/tests/extent/extentFromFile.test.ts`

## 八、遗留与风险

- **用户排除范围选择器**：用户明确答复“本次仅交付已审查批次，新范围选择器保留给并行会话处理”。最后观测到该会话已新增独立 V3.7.33 条目，并把根 README 推进至 V3.7.33；本会话保留它，V3.7.32 仍作为本批唯一正式记录。**请勿把本批 commit message 误用于包含该范围选择器的新一批提交。**
- **共享索引**：本会话全程未执行 Git 写操作；审查期间外部多次更新 index（包含本会话部分文件），不保证最终暂存区内容只来自本批；未替用户取消任何外部暂存。
- **前端最终门禁状态**：14:49 本批快照通过，收尾全工作区构建/结构/UI 门禁受新工作阻断；并行后续修复的结果需其会话验证，不能在此宣称当前全工作区全绿。
- **实机与图示**：未运行浏览器/真机 UI 或 WebGL 验收；本日志 Mermaid 已交付审阅，尚未取得用户审阅通过记录。
- **既有观察项**：单个超大 GeoJSON 可突破 60k 命令输出目标（进入 LLM 前另有 6k 截断），历史 CHANGELOG 相对链接漂移；均已登记 `Docs/TODO/bugfix-optimization-plan.md`，未扩大本批修复范围。
- **依赖警告**：后端 anyio/Starlette 有 2 个弃用警告；构建仍有大 chunk 提示。未增删依赖来消除此类告警。
- **性能**：未实测 PNG 新校验带来的 CPU 开销，内存额外输出块已由测试限制为 ≤64 KiB。

## 九、DoD 核对

- [x] 审查确认的问题完成最小修复；新增前端逻辑/测试使用 TS，无新 JS。
- [x] 日志先分析后实施；版本统一记录、TODO 与本批文件树/链接同步。
- [x] 无新增配置 key，无需修改环境登记；配置门禁通过。
- [x] 未执行 Git 写操作；平台扫描误报逐项核实。
- [x] 本批自动化：前端 205、后端 378 + 10 subtests、维护门禁测试 11。
- [ ] 当前整个共享工作区门禁重新全绿：被用户明确排除的并行任务打断；见测试时间点记录。
- [ ] 浏览器/触屏/WebGL 与图示人工验收：交由用户，未谎报通过。
- [x] 已准备本批 V3.7.32 commit message；提交与暂存操作归用户。
