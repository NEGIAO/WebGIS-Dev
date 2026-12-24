# TOC 样式编辑器「分类与规则」重设计与实现

## 背景与根因

用户反馈 TOC 面板右侧「分类与规则」操作过于繁琐，无法快速实现常用的按字段分类可视化（结合截图：`Climate_quhua (49)` 图层在 `唯一值分类` + `Qu1` 字段下）：

1. **缺少字段值读取能力**：`PresentationPort` 仅暴露 `capabilities.fields`（字段名列表），未提供读取要素字段取值数组的方法，UI 无法自动提取唯一值、统计要素数量或计算数值分级断点。
2. **纯手动填表**：切换到唯一值分类或选择字段后，规则列表为空或需要逐条手输「图例名称」「匹配值」「勾选数值」「选填充色」。
3. **缺少色带与分级算法**：没有定性/顺序/发散色带选择器、一键换色/反转色带，也没有数值分级的分位数（Quantile）/ 等间距（Equal Interval）/ 自然间断（Jenks）算法。
4. **卡片过高、信息密度低**：每条规则占整块竖向大卡，分类稍多就需要大幅滚动，且没有每类要素数量徽标与「其它/无值」统计。

## 设计方案

### 1. 引擎中立字段取值端口
- `frontend/src/domains/common/portrayal/types.ts`：`PresentationPort` 增加可选方法 `readFieldValues?: (field: string) => unknown[]`（只返回单个字段的原始标量数组，零引擎对象泄漏）。
- `frontend/src/domains/common/portrayal/service.ts`：新增 `getFieldValues(target, field)` 方法与 `getPresentationFieldValues(target, field)` 导出。
- `frontend/src/domains/ol/services/portrayal/olPresentationBinding.ts`：从 OL `source.getFeatures()`（回退 `item.features`）读取字段取值。
- `frontend/src/domains/cesium/services/portrayal/cesiumPresentationBridge.ts`：从 Cesium `entities.values`（回退路由实体）通过 `entity.properties[field]?.getValue(time)` 安全读取字段取值。

### 2. 纯函数分类与色带引擎
新增 `frontend/src/domains/common/portrayal/classification.ts`（并从 `index.ts` 导出）：
- **色带库 (`COLOR_RAMPS`)**：
  - 定性（唯一值）：`classic`（经典分区）、`pastel`（柔和雅致）、`vivid`（鲜明对比）、`earth`（大地自然）
  - 顺序（数值分级）：`blues`（海洋蓝阶）、`greens`（森林绿阶）、`ylorrd`（黄橙红阶）、`viridis`（科学紫绿黄）
  - 发散（数值分级）：`rdbu`（红蓝发散）、`brbg`（棕绿发散）
- **色带采样 (`sampleRampColors`)**：定性循环取色；顺序/发散线性 RGB 插值生成 `#rrggbb`。
- **字段统计 (`analyzeFieldValues`)**：统计 `total`、`nullCount`、`numericCount`、`isMostlyNumeric`、`uniqueValues`（附带每值计数）。
- **唯一值草稿 (`buildUniqueRuleDrafts`)**：按出现频次（数值型按升序）生成规则草稿、数量映射及是否截断标记（默认上限 60）。
- **数值分级草稿 (`buildClassBreakDrafts`)**：支持 `quantile` / `equal-interval` / `jenks` 三种分级方式，保证断点严格递增不重叠，满足 `normalizeRenderer` 约束。
- **一键重配色 (`recolorRuleDrafts`)**：保留现有规则文本/数值/顺序，仅按新色带与反转状态更新颜色。

### 3. 编辑器编排层升级 (`usePresentationEditor.ts`)
- 新增状态：`selectedRampId`、`rampReversed`、`breakMethod`、`breakCount`、`defaultColor`、`fieldStats`、`ruleCounts`、`truncatedCount`。
- 新增动作：
  - `setRendererType(type)`：切换渲染模式时自动适配默认色带（唯一值用定性、分级用顺序）；从 `single` 切入时若未选字段则自动挑选合适字段（分级优先数值字段，唯一值优先基数 2~30 的字段）并立即生成分类。
  - `selectRendererField(field)`：选择字段后在 `unique`/`class-breaks` 模式下自动刷新分类规则。
  - `classifyCurrentField()`：一键重新生成分类（可配合分级方式/级数/色带）。
  - `applyColorRamp(rampId?, reverse?)`：即时重配色或反转色带。
  - `clearRules()` / `removeRule(index)`。
- 保持原有 `applyStyle` / `previewStyle` / `cancel` / `buildPatch` 事务与稀疏覆盖语义 100% 兼容。

### 4. 「分类与规则」UI 重设计 (`TOCStyleTab.vue` + `TOCStyleTab.ts`)
- **四段式渲染模式切换器**：`统一` / `唯一值` / `分级` / `规则`（取代下拉框，一眼切换）。
- **分类设置卡片**：
  - `分类字段` 搜索下拉 + 字段类型/基数徽标（如 `文本 · 7 类`、`数值 · 49 条`）。
  - 分级模式下显示紧凑双列：`分级方式`（分位数/等间距/自然间断）+ `级数`（3~10）。
  - **可视化色带选择器**：横向展示渐变条色带网格，点击即换色，带 `反转色带` 图标按钮。
  - 一键 `自动分类` + `清空` 按钮。
- **紧凑单行规则表**（取代高 220px 的竖向大卡）：
  - 唯一值行：`[色块] [图例名称/值] [数量徽标] [×]`
  - 数值分级行：`[色块] [min] – [max] [数量徽标] [×]`
  - 条件规则行：紧凑两行 `[色块] [名称] [×]` + `[运算符] [匹配值] [数值]`
  - 底部汇总：`+ 添加分类/规则` + 可编辑颜色的 `其它 / 无值` 行（显示未命中/空值要素数）。
- 全部遵循现有玻璃白卡主题令牌、`@lucide/vue` 图标、零硬编码 hex、`@media (pointer: coarse)` ≥ 40px 触屏热区。

### 5. 多语言与文档同步
- 更新 `frontend/src/locales/zh-CN/portrayal.ts` 与 `frontend/src/locales/en-US/portrayal.ts`。
- 同步 `Docs/Guide/frontend-structure.md` 注册 `classification.ts`。
- 新增单元测试 `frontend/tests/portrayal/classification.test.ts` 覆盖色带采样、唯一值生成、数值分级（quantile / equal-interval / jenks）、边界保护与重配色。

## 验收标准
- `CheckStructureTree.py`、`CheckDocumentation.py`、`CheckDomainDeps.py`、`CheckVueParadigm.py`、`CheckUiConventions.py`、`CheckVersionConsistency.py` 全部退出码 0。
- `frontend` 的 `typecheck`、`eslint --max-warnings=0`、`vitest run tests/portrayal` 全部通过。
- 需人工在浏览器中对矢量图层（如 `Climate_quhua`）验证：一键切换唯一值/数值分级、自动生成列表、切换/反转色带、实时预览与应用效果、触屏热区。

## 验证结果

### Automated Verified
- **仓库一致性门禁**（全部退出码 0）：
  - `CheckStructureTree.py --quiet`：前端 915/915（已注册 `classification.ts`）、后端 147/147、TODO 46 漏索引 0
  - `CheckDocumentation.py --quiet`：通过
  - `CheckDomainDeps.py frontend/src`：TOTAL 0（无跨引擎依赖）
  - `CheckVueParadigm.py frontend/src`：89 个范式化组件全部通过
  - `CheckUiConventions.py`：通过（`z-index=0`、原生 `<select>=0`、内联 `<svg>=12`、硬编码十六进制色值 `503 = 503`；已将地图表达色带文件 `domains/common/portrayal/classification.ts` 按 `presets.ts` 同款规则纳入 `HEX_EXEMPT_FILES`，并提取 `DEFAULT_OTHER_COLOR` 常量消除 `usePresentationEditor.ts` 中的重复色值）
  - `CheckVersionConsistency.py`：OK（V3.7.46）
- **前端校验**（全部退出码 0）：
  - `npm run typecheck`（`vue-tsc --noEmit`）：通过
  - `npx eslint ... --max-warnings=0`（覆盖全部新增与修改 TS/Vue/测试文件）：通过
  - `npx vitest run tests/portrayal`：18 个测试文件、177 个用例全部通过（含新增 `classification.test.ts` 5 个用例）

### Needs Real-Device / Manual Verification
- 在浏览器打开 `Climate_quhua` 或任意矢量图层 → 样式面板 → 「分类与规则」：
  - 确认四段式切换器（统一 / 唯一值 / 分级 / 条件）切换流畅，切到「唯一值」自动选中推荐字段并立即列出全部唯一值与数量。
  - 确认色带点击即换色、反转按钮生效；点击「数值分级」可切换分位数 / 等间距 / 自然间断与级数。
  - 确认单行紧凑规则表可滚动浏览、点击色块可直接调色、修改图例名称或删除行后点「预览」/「应用」双引擎（2D/3D）生效。
  - 在触屏设备上确认各交互控件（色块、模式胶囊、删除按钮、色带卡）热区 ≥ 40px。
