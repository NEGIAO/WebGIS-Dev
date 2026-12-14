# 2026-12-13 空边框色导致非胶囊标注模板应用失败

- 日期与时间：2026-12-13 21:00
- 任务等级：L2（Bug 修复，涉及校验层 + 回归测试 + 文档）

## 问题分析

### 核心症状

样式页签标注页 `label-preset-grid` 中前两个非胶囊模板（浅底光晕 · 黑体 / 影像光晕 · Times）点击后无法应用：地图标注字体、光晕、字号均无变化；后两个胶囊模板（浅色胶囊 · 楷体 / 深色胶囊 · 等宽）可正常应用。

### 根本原因

`CARTOGRAPHIC_LABEL_TEMPLATES` 的前两项以 `borderColor: ''` 表示「无边框」（类型定义处注释明确写「胶囊/卡片边框颜色（无底板时为空字符串）」），而 `documents.ts:normalizeLabel` 把 `borderColor` 与 `color/haloColor/backgroundColor` 一起交给 `isValidColor` 校验，空串被判为无效颜色并抛 `PortrayalValidationError('label.borderColor', '无效颜色')`。

服务层 `service.ts:update` 在 `mergePresentation` 处捕获该异常并返回 `rejected / VALIDATION_FAILED`（`service.ts:188`），补丁根本没到引擎，因此表现为「应用了但没有任何变化」。胶囊两项的 `borderColor` 是合法 `rgba(...)`，故不受影响。

同一空串还会经 `buildLabelVisibilityPatch`（默认 preset 即 `carto_light_halo`）进入右键「标注开关」的 `updatePresentation` 链路，属于同源隐患。

### 受影响模块

- `frontend/src/domains/common/portrayal/documents.ts`：校验层（缺陷点）
- `frontend/src/domains/common/layer-tree/components/TOCStyleTab.ts`：模板写入草稿表单
- `frontend/src/domains/common/layer-tree/style/usePresentationEditor.ts`：buildPatch 稀疏补丁
- `frontend/src/domains/common/portrayal/service.ts`：拒绝入口（非缺陷，仅暴露症状）
- `frontend/src/domains/common/portrayal/importDefaults.ts`：右键标注开关补丁（同源隐患）
- 渲染端（OL/cesium 编译器与 SymbolForge）已对空边框做 truthy 判断，无需改动。

### 候选方案对比

| 方案 | 做法 | 评价 |
|---|---|---|
| A. UI 入口规避 | 在 `applyLabelTemplate` / `buildLabelVisibilityPatch` 里把空串改成 `null` 或省略字段 | 只能修当前两个 UI 入口；KML/KMZ sidecar 回放、项目配置导入等带空串的路径仍会被拒，治标不治本 |
| B. 校验层接纳空串 | `normalizeLabel` 仅对 `borderColor` 允许 `''` 表示「无边框」，其余颜色字段继续严格校验 | 一处修复覆盖所有写入路径；与模板类型注释及渲染端现有 truthy 判断一致 |
| C. 改模板常量 | 把空串换成透明色 `rgba(0,0,0,0)` | 能绕过校验但污染「无边框」语义；历史导出文件仍带空串，不向后兼容 |

### 选定方案与理由

选 B。空串是模板契约里明确的「无边框」取值，校验层应接纳它；渲染端本来就用 `borderColor && borderWidth > 0` 与 `?? ''` 处理，不放宽其它颜色字段，安全边界不变。

## 修改内容

1. `documents.ts:normalizeLabel`：`borderColor` 单独放行 `''`（表示「无边框」），其余颜色字段保持 `isValidColor` 严格校验；显式注释说明放行边界。
2. `corePresentation.test.ts` 新增 3 例：两个非胶囊模板空边框色可完整合入文档且字体/光晕保留；空串仅对 `borderColor` 放行、其它颜色仍拒绝；右键标注开关默认模板（同为 `carto_light_halo`）的空边框补丁可直接合入。
3. `servicePresentation.test.ts` 新增 1 例端到端服务事务：前两个模板的补丁经 `PresentationService.update` 返回 `applied`，引擎文档中的 `fontFamily` 与 `enabled` 与模板一致。

## 修改原因

用户在实机操作样式页签标注页时发现 `label-preset-grid` 前两个非胶囊字体模板点选后完全无效，后两个胶囊模板正常。差异仅在于前者的 `borderColor` 为空串；校验层把它判为非法颜色，服务层因此拒绝整个补丁，属于「模板契约与校验契约不一致」，不是 UI 事件或引擎编译问题。

## 影响范围

- 统一表达的文档校验（`normalizeLabel`）与所有写入路径：样式页签模板、右键标注开关、KML/KMZ sidecar 回放、项目配置导入。
- 渲染端无改动：OL `compileOlLabel` 用 `label.borderColor && borderWidth > 0` 判断，Cesium 与 SymbolForge 用 `borderColor ?? ''` 兜底，空串本就是预期输入。
- 不放宽 `color` / `haloColor` / `backgroundColor` 的空串，CSS 变量与脚本注入边界不变。

## 解决方案

选择「校验层接纳空串」而非「UI 入口规避」：一处修复覆盖全部写入路径，与 `CartographicLabelTemplate.borderColor` 注释「无底板时为空字符串」及渲染端既有处理一致；不改模板常量，历史导出文件兼容。实施仅改 1 行校验分支 + 4 例回归，无架构变动。

## 性能指标

未实测（纯校验分支修复，无性能相关改动）。

## 测试方案

### Agent 已执行

- `npx vitest run tests/portrayal/corePresentation.test.ts tests/portrayal/servicePresentation.test.ts`：2 文件 35/35 通过。
- `npm run typecheck`（vue-tsc --noEmit）：0 错误。
- `npm test` 全量：43 文件 391/391 通过（上一批曾出现的 Cesium 重绑定 alpha 偶发失败本次未复现）。
- 门禁：CheckStructureTree / CheckConfigRegistry / CheckUiConventions 结果见交接块；红线自查见交接块。

### 待用户实机验证

1. 打开任一支持标注的矢量图层 → 样式页签「标注」，确认标注开关为开启状态（模板只改字体配方，不接管开关）。
2. 依次点选四个标注模板：浅底光晕 · 黑体 / 影像光晕 · Times / 浅色胶囊 · 楷体 / 深色胶囊 · 等宽，每次点「应用」，地图标注应分别切换为对应字体栈、字号与光晕；前两个为无底板文字，后两个为圆角底板标牌。
3. 右键 TOC 图层切换「标注」，确认仍可即时渲染（该链路也发送空边框色，已在回归中覆盖）。
4. 导出再导入 KML/KMZ 或项目配置，确认前两个模板的字号/字体不丢失。

## 变更文件清单

- `frontend/src/domains/common/portrayal/documents.ts`：归一化标签时放行 `borderColor: ''`。
- `frontend/tests/portrayal/corePresentation.test.ts`：3 例文档层回归。
- `frontend/tests/portrayal/servicePresentation.test.ts`：1 例服务层端到端回归。
- `README.md` / `Docs/Guide/CHANGELOG.md`：V3.7.35 版本记录。

## 遗留与风险

- `applyLabelTemplate` 仍保留当前标注开关状态（设计约定：模板只管字体配方，不擅自打开标注）。若用户关闭标注后点模板，地图上仍看不到文字，需先开启标注开关。
- 空串仅对 `borderColor` 放行；若后续模板引入 `backgroundColor: ''` 等其它空色值，仍需按契约显式扩展，不会自动放行。
- 未执行任何 Git 写操作，改动全部留在工作区。
