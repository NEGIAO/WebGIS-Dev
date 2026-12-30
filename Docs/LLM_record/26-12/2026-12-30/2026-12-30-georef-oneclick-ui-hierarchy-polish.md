# 一键全流程（GeorefStudio Auto Mode）UI 信息层次与步骤引导重构

- **日期**：2026-12-30
- **范围**：`GeorefStudio` Mode 1（一键全流程）的前端信息架构、视觉主次层次、必填/可选分层与执行态聚焦重构（不改动后端 API 与 Mode 2 分步工作台行为）
- **关联前置日志**：[`2026-12-30-georef-oneclick-pipeline-redesign.md`](2026-12-30-georef-oneclick-pipeline-redesign.md)

---

## 1. 问题诊断（现状 UX/UI 痛点）

用户实测反馈「功能能跑通，但一键全流程从头到尾参数过多，缺乏步骤感，分不清哪些必填必选、哪些可选、哪些该突出、哪些该弱化」。对照当前实现（`GeorefStudio.vue` + `GeorefOneClickWorkbench.vue`），根因集中在 5 点：

1. **缺少步骤坐标感**：切到「一键全流程」后顶部步骤条消失，正文仅堆叠三张等权重的 `.panel-surface` 卡片（`影像来源与范围`、`重建任务`、`生图引擎`），无序号、无完成态、无阻塞指向。
2. **必填项被次要控件淹没**：
   - 第 1 步真正的唯一必填项是**地图框选范围**（或上传 GeoTIFF），却被排在「源切换 tab」和「底图源下拉（已自动同步当前地图，通常无需改动）」下方；
   - `ExtentPicker` 内自带大面积虚线文件上传区和图层树按钮，在一键模式下喧宾夺主，且下方又叠加 5 个独立白底指标芯片 + 1 个折叠卡，视觉噪点高。
3. **任务与选项混排、折叠卡分散**：
   - 9 个 AI 任务平铺成 5 行网格，未按「自动矢量化提取 vs 栅格影像增强」分组，用户难以快速判断哪些任务会产出矢量 GeoJSON；
   - `画面比例与规格`、`微调提示词与高级参数`、`高级参数（size/extra_body）` 分散为 3 个不同卡片下的独立折叠卡，且 `自动显示到地图` 等低频开关直接暴露在主流程中。
4. **生图引擎在默认就绪态视觉过重，而在自定义态必填/选填不分**：
   - 平台 API 已配置时仍占据一张完整主卡 + 3 枚技术徽章（模型名、协议名、额度），反而分散注意力；
   - 切到自定义 API 时，必填项（`API URL`、`API Token`）与选填项（`协议适配`、`模型名`）视觉完全一致。
5. **运行与交付阶段焦点错位**：
   - 进度时间轴、前后对比图和结果交付卡排在所有参数卡最下方，点击「一键运行」后必须手动大幅向下滚动才能看到当前跑到了第几步与生成结果。

---

## 2. 目标架构与视觉分级方案

### 2.1 三级信息层次（突出重点 vs 弱化辅助）

| 层次 | 包含元素 | 视觉策略 |
|---|---|---|
| **一级 · 核心主路径（突出）** | 顶部 `1 选范围 → 2 选任务 → 3 生图运行` 状态引导条；第 1 步必填选区/上传；第 2 步分组任务选择；底部主 CTA；运行/完成后的顶部进度与结果 Hero 卡 | 编号圆标（未完成高亮品牌渐变、完成后变绿勾）、语义状态胶囊（`必填` 暖琥珀 / `已选定`·`已就绪` 品牌绿）、阻塞步给环状聚焦阴影（`0 0 0 1.5px`），主 CTA 明确提示还差哪一步或已就绪 |
| **二级 · 默认就绪/轻状态（弱化紧凑）** | 第 1 步内自动同步的「底图源」单行选择器；第 1 步单行等宽估算摘要；第 3 步已配置的「平台 AI 引擎」单行就绪条；自定义 API 下的「模型名（选填）」 | 低高度紧凑条、去多余标签与白底芯片、弱化底色；`ExtentPicker` 内边界文件上传与图层取范围在一键模式下通过 scoped `:deep()` 压缩为单行次要操作 |
| **三级 · 可选/低频微调（统一收纳）** | 画幅比例、输出最大边、自定义提示词、矢量化最小面积/色彩容差、自动上屏开关、输出文件名、自定义 API 协议/尺寸/扩展 JSON | 合并进**单一**弱底折叠区 `可选参数（默认已最优）`，标题右侧以极简摘要胶囊展示当前生效值（如 `1:1 · 1024px · 自动上屏`），零展开即覆盖 90% 高频场景 |

### 2.2 模块拆分与变更边界

1. **新增 [`GeorefPipelineProgress.vue`](../../../../frontend/src/domains/common/data-import/components/GeorefPipelineProgress.vue) + [`GeorefPipelineProgress.ts`](../../../../frontend/src/domains/common/data-import/components/GeorefPipelineProgress.ts)**：
   - 在一键模式下挂载于滚动区**最顶部**（位于参数配置之前）；
   - 运行态：顶部渲染 `4 阶段分段进度条 + 第 X/4 步 + 已用时长`、竖排阶段时间轴与渐进式前后对比缩略图；
   - 完成态：阶段列表自动收敛为紧凑横排耗时胶囊条，突出展示产出统计、前后对比图、主动作「显示到地图」、次动作「按需下载（GeoJSON / GeoTIFF / AI 原图）」及「修改参数重跑」「进入分步工作台精调」入口；
   - 失败/取消态：展示错误信息与重试指引，下方参数配置保持展开便于直接修正。
2. **重构 [`GeorefOneClickWorkbench.vue`](../../../../frontend/src/domains/common/data-import/components/GeorefOneClickWorkbench.vue) + [`GeorefOneClickWorkbench.ts`](../../../../frontend/src/domains/common/data-import/components/GeorefOneClickWorkbench.ts)**：
   - 承担 Step 2（分组任务卡：`地物提取 · 自动矢量化` 6 项 / `影像增强 · 输出 GeoTIFF` 3 项 + 产出说明与轻量化矢量开关）、Step 3（平台就绪单行条 / 未配置警示卡 / 自定义 API 必填 `*` 与选填分层表单）、统一折叠的「可选参数」抽屉（接收 `exportState` 与 `tiffSource`，收纳画幅比例、分辨率、提示词、矢量化参数、自动上屏与文件名），以及底部的分步模式切换轻链。
3. **升级 [`GeorefStudio.vue`](../../../../frontend/src/domains/common/data-import/components/GeorefStudio.vue) + [`GeorefStudio.ts`](../../../../frontend/src/domains/common/data-import/components/GeorefStudio.ts)**：
   - 顶部增加一键模式专属 `3 步状态引导条`（点击自动展开配置并平滑滚动至对应步骤卡片）；
   - 引入 `autoParamsExpanded`：进入运行/完成态自动收起参数卡片为单行「当前参数概览 · 展开修改」条，失败/取消时自动保持展开；`.gs-shared-source` 继续采用 `v-show` 保活，确保 `<ExtentPicker ref="extentPickerRef" :active="isExtentPickerActive">` 永不卸载，兼容地图覆盖层生命周期测试；
   - 一键模式下重构 Step 1 卡片顺序与样式：序号 `1` + `必填/已选定` 徽章 → 必填主动作（框选范围 / 上传 GeoTIFF）置顶 → 紧凑单行估算摘要 → 次要「底图源（默认同步当前地图）」置于下方；保留 Mode 2 分步工作台原有交互与布局不变；
   - 将原 `autoSpecBadge` 等逻辑迁入 `GeorefOneClickWorkbench`，确保 `GeorefStudio.ts` 保持在 700 行红线以内。
4. **双语文案与测试/文档同步**：
   - 更新 `frontend/src/locales/{zh-CN,en-US}/misc.ts`；
   - 扩充 `frontend/tests/georef/georefPipeline.test.ts` 与 `frontend/tests/georef/georefStudioPanel.test.ts`；
   - 同步 `Docs/Guide/frontend-structure.md`。

---

## 3. 验收标准

1. 一键模式打开即见顶部 3 步引导条（`1 选范围` · `2 选任务` · `3 生图运行`）与各步编号/必填/就绪状态，首屏即可一眼识别当前唯一阻塞动作。
2. 所有必填参数均有明确 `必填` 标识与缺失高亮；平台引擎就绪时弱化为单行状态条；所有非核心参数统一收纳在单一折叠「可选参数」中。
3. 点击运行与完成后，进度与结果 Hero 卡自动置顶聚焦，参数区折叠为单行概览且可一键展开或点步骤条跳转；失败/取消时参数区自动展开便于修改。
4. 前端 `typecheck`、`eslint --max-warnings=0`、`vitest`（`georef` / `basemapPanelBinding` / `extentPickerOverlayLifecycle`）、`npm run build` 及静态门禁（`CheckVueParadigm`、`CheckDomainDeps`、`CheckArchGuardrails`、`CheckUiConventions` 零新增违规、`CheckDocumentation`、`CheckConfigRegistry`）全部通过。
5. 不引入 `transition: all`、原生 `<select>`、内联 `<svg>`、6 位硬编码十六进制色值与数字 `z-index`；触屏 `pointer: coarse` 所有可点控件 ≥ 40px；`GeorefStudio.ts` < 700 行。

---

## 4. 实施与验证记录

### 4.1 变更文件清单

- **新增组件**：
  - `frontend/src/domains/common/data-import/components/GeorefPipelineProgress.vue` & `.ts`（126 行）：一键全流程顶部执行态与交付态 Hero 卡（4 阶段分段进度条、完成态紧凑耗时胶囊、渐进前后对比图、主次分明的上屏与按需下载、`修改参数重跑` 与 `第 4 步精调` 入口）。
- **重构组件与纯函数**：
  - `frontend/src/domains/common/data-import/components/GeorefOneClickWorkbench.vue` & `.ts`（177 行）：Step 2 双分组任务选择（`地物提取 · 自动矢量化` 6 项 / `影像增强 · 输出 GeoTIFF` 3 项 + 产出说明与轻量化矢量开关）；Step 3 平台就绪态收敛为极简单行条，未配置态凸显警示出路，自定义 API 态明确标注 `必填`（URL / Token，空值弱高亮）与 `选填`（模型名 + 折叠协议/尺寸/JSON）；统一折叠的 `可选参数（默认已最优）` 抽屉收纳画幅比例、分辨率、提示词、矢量化阈值、自动上屏与文件名。
  - `frontend/src/domains/common/data-import/components/GeorefStudio.vue` & `.ts`（676 行，低于 700 行护栏）：顶部新增一键模式 3 步状态引导条（`1 选范围` · `2 选任务` · `3 生图引擎`），点击自动展开配置并平滑滚动至对应步骤；挂载顶部 `GeorefPipelineProgress`，运行/完成态自动折叠参数区为单行概览（失败/取消态自动展开），`.gs-shared-source` 保持 `v-show` 保活不卸载 `<ExtentPicker>`；一键模式下 Step 1 将必填「框选范围 / 上传 GeoTIFF」置顶，自动同步的「底图源」弱化至下方，压缩 `ExtentPicker` 次要文件上传/图层树入口与单行等宽指标摘要。
  - `frontend/src/domains/common/data-import/utils/georefPromptBuilder.ts`（243 行）：抽离 `buildGeorefAutoSteps`、`buildGeorefAutoParamSummary`、`buildGeorefContextPills` 纯函数。
  - `frontend/src/domains/common/data-import/composables/useGeorefPipeline.ts`（678 行）：底部动作坞状态提示显式指向具体阻塞步骤（如 `还差第 1 步…` / `还差第 3 步…` / `全部就绪…`）。
- **国际化、测试与文档**：
  - `frontend/src/locales/zh-CN/misc.ts` & `en-US/misc.ts`：补齐双语步骤、必填/选填/就绪徽章、任务分组与进度交付文案（`georef` 键数 `412 / 412`，零缺失）。
  - `frontend/tests/georef/georefPipeline.test.ts` & `georefStudioPanel.test.ts`：覆盖分组任务、必填/选填态、`GeorefPipelineProgress` 四态、`autoSteps` 引导状态与 `autoParamsExpanded` 自动折叠/展开生命周期。
  - `Docs/Guide/frontend-structure.md`：登记 `GeorefPipelineProgress.{vue,ts}` 并更新 `GeorefOneClickWorkbench` 说明。

### 4.2 自动化验证结果（最终编辑后执行）

- **Automated Verified**：
  - `cd frontend && npm run typecheck`：PASS（0 错误）。
  - `cd frontend && npx eslint src --max-warnings=0`：PASS（0 错误 / 0 警告）。
  - `cd frontend && npx vitest run tests/georef tests/basemap/basemapPanelBinding.test.ts tests/ui/extentPickerOverlayLifecycle.test.ts`：**12 files / 66 tests passed (1.27s)**；`georefPipeline.test.ts`（3/3）与 `georefStudioPanel.test.ts`（8/8）零 Vue warning。
  - `cd frontend && npm run build`：PASS（`built in 11.07s`）；入口包 `index-DHBZk55i.js`（240.4 KB）`LEAK=False`（零新增首屏体积），新进度卡与 3 步引导条均留在懒加载分片 `GeorefStudio-BD8Xw8nM.js`（199.9 KB）。
  - 双语键一致性校验：`zh-CN` / `en-US` `georef` 命名空间均为 `412` 键，差集为空。
  - 静态门禁：
    - `python Scripts/CheckVueParadigm.py frontend/src`：PASS（93/93 范式化组件通过）。
    - `python Scripts/CheckDomainDeps.py frontend/src`：PASS（`TOTAL: 0`）。
    - `python Scripts/CheckArchGuardrails.py --quiet`：PASS（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`）。
    - `python Scripts/CheckDocumentation.py --quiet`：PASS（后端 `217/217`、TODO `48/48`）。
    - `python Scripts/CheckConfigRegistry.py -q`：PASS。
    - `python Scripts/CheckVersionConsistency.py`：PASS（`OK V3.7.64`）。
    - `python Scripts/CheckStructureTree.py`：本次新增文件 0 漂移（仅存量基线 `overlayDialog.ts` / `UiConfirmHost` / `UiDialog` 未改动）。
    - 本次 8 个触碰/新增源码文件 UI 约定专项扫描：`transition: all` / 数字 `z-index` / 原生 `<select>` / 内联 `<svg>` / 6 位十六进制色值 / `window.confirm` 均 **0 新增违规**。

### 4.3 待人工 / 真机核验项（Needs Real-Device / Manual Verification）

- 浏览器实机打开 `GeorefStudio`「一键全流程」，确认 360–420px 侧栏宽度下：
  1. 顶部 3 步状态条（`1 选范围` / `2 选任务` / `3 生图引擎`）视觉对齐与点击定位滚动流畅；
  2. 平台已就绪时的极简单行引擎条、切自定义 API 后的必填高亮与选填折叠层次清晰；
  3. 实际运行一键全流程时，顶部 `GeorefPipelineProgress` 自动置顶聚焦，参数区折叠为单行概览，完成后前后对比图与上屏按钮无需大幅滚动即可操作；
  4. 绿/蓝双主题下的文字对比度与移动端 `pointer: coarse` 触控热区（≥40px）达标。

