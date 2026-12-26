# AI 影像地理重建面板（GeorefStudio）UI 与交互架构重构

> **日期**：2026-12-26  
> **状态**：已完成（已通过全量自动化门禁、单测、构建与包体积校验）  
> **关联范围**：`frontend/src/domains/common/data-import/components/GeorefStudio.{vue,ts}`、`frontend/src/domains/common/data-import/components/GeorefVectorizeWorkbench.{vue,ts}`、`frontend/src/domains/common/data-import/composables/useGeorefExport.ts`、`frontend/src/locales/{zh-CN,en-US}/misc.ts`、`Docs/Guide/frontend-structure.md`

## 1. 背景与根因

对照项目既有 SidePanel 工具面板体系（`tool-panel-theme.css`、`BuildingFetchPanel`、`CompassControlPanel`、`RoutePlannerPanel`、`WeatherChartPanel`、`MapDownloader`、`TOCStyleTab`、`AccordionCard`），当前 `GeorefStudio` 与 `GeorefVectorizeWorkbench` 存在以下结构性问题：

1. **视觉语言孤立**：未复用 `.panel-shell` / `.panel-header-bar` / `.panel-surface` / `.panel-tabs` / `.panel-btn` / `AccordionCard` 等共享骨架，头部仍为纯白底小标题栏，卡片、按钮、滑杆和分段控件均自带私有样式，与同侧栏其他工具面板割裂。
2. **四阶段全量纵向堆叠导致交互冗长**：导出、提示词、坐标重建、矢量化 4 步同时垂直铺开，总高度超过 2000px；用户必须长距离滚动寻找当前步骤和主操作按钮，主 CTA 随滚动离开视口，完成状态与跨步上下文缺乏直观反馈。
3. **高低频信息混排**：
   - 步骤 1 重复展示了 `ExtentPicker` 已有的范围文本，画质/格式/命名/长说明占满首屏；
   - 步骤 2 平台清单与长提示词正文挤压了方向预设切换空间，触屏端悬停提示不可达；
   - 步骤 3 自动带入的 sidecar 仍占满一个完整投放区，选中图片后缺少直观缩略图确认；
   - 步骤 4 工作台内部模式切换、滑杆、高级设置与外层卡片风格不一致，且主执行按钮无法收拢到统一的吸底动作坞。
4. **代码行数逼近门禁**：`GeorefStudio.ts` 已达 695 行（接近 `CheckArchGuardrails.py` 非白名单 TS 700 行上限），不利于后续演进。

## 2. 方案设计

### 2.1 整体布局（对齐 `MapDownloader` + `tool-panel-theme.css`）
- 外层使用 `.panel-shell.georef-panel`（`height: 100%` + `flex-direction: column` + `overflow: hidden` + `container-type: inline-size; container-name: georef-panel`），背景复用其他工具面板一致的极淡品牌垂直晕染。
- **顶部固定区 `.gs-head`**：
  - 共享 `.panel-header-bar`（渐变横幅 + 图标 + 标题/副标 + 圆形关闭钮）；
  - 4 步交互向导条 `.gs-stepper`（`role="tablist"`，支持键盘 `ArrowLeft` / `ArrowRight` / `Home` / `End` 导航，完成态切换 `CheckCircle2`）；
  - 轻量流水线上下文胶囊条 `.gs-context-bar`（展示当前绑定画幅、坐标自动带入态、后端暂存 GeoTIFF 态，点击直跳对应步骤）。
- **中部唯一滚动区 `.gs-body`**：4 步全部用 `v-show="activeStep === n"` 保活，避免销毁 `ExtentPicker` 地图蓝色选区覆盖层或丢失步骤 3 `<input type="file">` 引用与草稿。
  - **步骤 1（导出）**：`.panel-surface`「影像来源与范围」（在线底图/自有 GeoTIFF 切换、searchable 底图选择、`ExtentPicker` 视觉对齐去重、结构化估算指标胶囊）+ `.panel-surface`「画幅与画质」（6 项带微缩比例框的画幅选择网格 + 3 档画质 `.panel-tabs` + `AccordionCard` 收纳格式/命名/说明）+ 导出就绪卡（重下载组 + 一键进入第 2 步）。
  - **步骤 2（提示词）**：未导出轻提示条（带「去导出」快链）+ `.panel-surface`「提示词方向」（2/3 列容器自适应预设网格、4 类单目标 Chroma-Key 色点、常显 1 行选中说明、联动第 4 步色表/约束块）+ `.panel-surface`「提示词预览」（复制状态反馈 + 展开/收起全文）+ `AccordionCard` 默认折叠收纳「推荐 AI 平台」。
  - **步骤 3（坐标重建）**：`.panel-surface`「重建类型与文件」（栅格/3D `.panel-tabs`、图片预览缩略图、自动带入 sidecar 紧凑就绪条且保留隐藏 `<input ref="sidecarInput">` 支持直接更换、3D 参数双列栅格）+ 暂存 GeoTIFF 就绪卡（一键进入第 4 步免重传复用、按需下载、加载到地图）。
  - **步骤 4（矢量化）**：顶部简洁说明条 + `<GeorefVectorizeWorkbench :controller="vectorize" :disabled="exporting" :hide-action-bar="true" />`。
- **底部固定动作坞 `.gs-foot`**：状态摘要行 + 「上一步」按钮 + 全宽主 CTA（随步骤切换导出/复制/重建/矢量化）+ 「下一步」按钮（当前步完成时高亮引导）。

### 2.2 子工作台 `GeorefVectorizeWorkbench` 视觉统一
- 新增可选 prop `hideActionBar`（默认 `false`，兼容独立使用与既有单测）。
- 拆分为统一 `.panel-surface.vw-surface` 分组卡（影像输入与预检 / 提取模式与规则 / 矢量化结果摘要）。
- 高级设置改用 `AccordionCard`（`variant="soft"`，受控同步 `controller.advancedOpen.value`）。
- 4 模式切换对齐 `.panel-tabs` 胶囊槽，4 个滑杆对齐 `CompassControlPanel` 填充轨滑杆 + 右对齐数值胶囊，色块选择器去边框圆角化。

### 2.3 职责拆分（守住 700 行棘轮）
- 新建 `frontend/src/domains/common/data-import/composables/useGeorefExport.ts` 承接步骤 1 导出、画幅比例、估算指标、输出摘要徽章与重下载逻辑；
- `GeorefStudio.ts` 聚焦四步向导状态机、键盘导航、复制反馈定时器、图片预览 ObjectURL 生命周期、吸底 CTA 路由，并保留 `protected bindBasemapSync()` 与 `protected async pushBasemapToMap(id: string)` 以兼容 `basemapPanelBinding.test.ts`。

### 2.4 规范与红线约束
- 模板零硬编码中文（兼容 `uxInteractionClosure.test.ts` 的 `R2_W4_I18N_PANELS` 断言），新增 `zh-CN` / `en-US` 对称 i18n 键（只增不删）；
- 全部 `<button>` 显式声明 `type="button"`；
- 零硬编码 6 位 hex、零 `transition: all`、零数字 `z-index`、零原生 `<select>`、零内联 `<svg>`；
- 所有 `rgba(var(--shadow-rgb, 20, 45, 25), ...)` 带兜底；
- 完整 `@media (pointer: coarse)`（可点击目标 `>= 40px`）与 `@media (prefers-reduced-motion: reduce)`；
- 实例公有方法全部使用箭头函数类字段（通过 `CheckVueParadigm.py`）；
- `URL.createObjectURL` / `revokeObjectURL` 加环境守卫并在更换文件及卸载时释放。

## 3. 验收标准

- 9 项仓库一致性门禁全部退出码 0（`CheckStructureTree`、`CheckDocumentation`、`CheckConfigRegistry`、`CheckDomainDeps`、`CheckVueParadigm`、`CheckUiConventions`、`CheckVersionConsistency`、`CheckArchGuardrails`、`CheckBundleBudget`）。
- 前端 `npm run typecheck`、`npx eslint src --max-warnings=0`、`npx vitest run`、`npm run build` 全部通过。
- 新增 `frontend/tests/georef/georefStudioPanel.test.ts` 覆盖 `useGeorefExport`、`GeorefStudio` 四步向导与键盘导航/复制反馈/暂存衔接及卸载清理、`GeorefVectorizeWorkbench` 双 `hideActionBar` 模式零警告挂载与高级设置折叠。
- 既有 `basemapPanelBinding.test.ts`、`georefVectorizeWorkflow.test.ts`、`georefPromptPresets.test.ts`、`uxInteractionClosure.test.ts` 全绿。

## 4. 验证结果

### Automated Verified（全部在最终编辑后实跑通过，退出码 0）

- 仓库一致性门禁（8/8 通过）：
  - `python Scripts/CheckStructureTree.py --quiet`：PASS（文档条目 `1044(980 唯一)` · 磁盘文件 `1044(980 唯一)` · 漏登记 `0` · 幽灵条目 `0` · 同名计数漂移 `0`）
  - `python Scripts/CheckDocumentation.py --quiet`：PASS（后端文档 `201` / 磁盘 `201` · TODO 顶层方案 `46` / 漏索引 `0`）
  - `python Scripts/CheckConfigRegistry.py -q`：PASS
  - `python Scripts/CheckDomainDeps.py frontend/src`：PASS（`common->ol: 0`, `common->cesium: 0`, `cesium->ol: 0`, `ol->cesium: 0`, `TOTAL: 0`）
  - `python Scripts/CheckVueParadigm.py frontend/src`：PASS（`90` 个范式化组件全部通过）
  - `python Scripts/CheckUiConventions.py`：PASS（`z-index: 0/0`, 原生 `<select>: 0/0`, 内联 `<svg>: 12/12`, 硬编码十六进制色值 `172/172`）
  - `python Scripts/CheckVersionConsistency.py`：PASS（`V3.7.53`）
  - `python Scripts/CheckArchGuardrails.py --quiet`：PASS（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`；`GeorefStudio.ts` 为 `546` 行，`useGeorefExport.ts` 为 `406` 行）
- 前端类型检查、ESLint、单测、构建与包体积门禁：
  - `npm run typecheck`（`vue-tsc --noEmit`）：PASS
  - `npx eslint src --max-warnings=0`：PASS
  - `npx vitest run`：PASS（`180` 个测试文件，`1220` 个测试全部通过，耗时 `15.83s`；含新增 `georefStudioPanel.test.ts` 与既有 `georefVectorizeWorkflow.test.ts`、`basemapPanelBinding.test.ts`、`uxInteractionClosure.test.ts`、`georefPromptPresets.test.ts`）
  - `npm run build`：PASS（`built in 10.31s`；异步分片 `GeorefStudio-DPSvagd9.js` 为 `117.78 kB │ gzip: 30.78 kB`）
  - `python Scripts/CheckBundleBudget.py`：PASS（`cesium_container_gzip_kb 185.99 <= 186.03 (-0.04)`、`entry_closure_gzip_kb 85.25 <= 85.27 (-0.02)`、`entry_js_gzip_kb 23.78 = 23.78`、`home_view_gzip_kb 205.32 <= 205.34 (-0.02)`、`landing_view_gzip_kb 13.77 = 13.77`）

### 过程中修复的问题
1. 首次实现 `GeorefStudio.ts` 为 `725` 行触发 `CheckArchGuardrails`；改为用 `export type` + `setup` 返回值交叉类型（`Instance & DropzoneMembers & RestoreMembers & BasemapMembers & ExportMembers`）消除重复字段声明与 `no-unsafe-declaration-merging` ESLint 报错，降至 `546` 行。
2. `georefVectorizeWorkflow.test.ts` 补齐 `AccordionCard.vue` stub，避免自定义 renderer 挂载时缺少 SSR context。
3. `georefStudioPanel.test.ts` 补齐 `@/constants` 的 `BASEMAP_OPTIONS` mock、`nodeOps.createElement` 的 `style: {}`（供 `v-show`）、`safeFileName` 预期连字符 `my-campus` 及无循环引用的 `hasClass` 断言。

### Needs Real-Device / Manual Verification

- 真实浏览器桌面端走查 `SidePanel` 内 `GeorefStudio` 四步向导切换、`v-show` 跨步保活（步骤 1 地图蓝色框选覆盖层切至步骤 2–4 再返回是否保留）、吸底动作坞 `.gs-foot` 在不同侧栏宽度（`@container` <340px / 340–460px / ≥460px）下的排版与无双重滚动条表现。
- 绿 / 蓝双主题（`[data-theme="blue"]`）切换下渐变头栏、上下文胶囊、比例框预览、填充轨滑杆与 `AccordionCard` 的视觉对比度一致性。
- 真实移动端触屏设备（`pointer: coarse`）核验底部抽屉内固定头/吸底动作坞、`>=40px` 触控目标与滚动回弹体验。

