# 修复 TOC 标注图层名兜底误标（部分要素缺标注属性仍显示图层名）

## 日期与时间

- 2026-12-15 12:26–12:40（Asia/Shanghai）
- 任务等级：L2（Bug 修复，跨公共表达层与双引擎编译路径；不新增架构、不改依赖与配置 key）
- 规范依据：`Docs/Force_command.md` §1（L2 全流程）、§2.9（3 文件以上跨模块改附 Mermaid）、§4（SSOT）、§5（版本号）、§6（日志）、§7（DoD）、§8（交接块）、§2.1（全程未执行 Git 写操作）

## 问题分析

### 核心症状 → 根本原因 → 受影响模块

- **核心症状**：TOC 矢量数据图层存在可标注属性但仅部分要素有值（如部分建筑有 `name`、其余无名称），开启标注后无值要素仍被标成图层名称（如 `HENU建筑`），形成大面积错误兜底标注。
- **根本原因**：`getLabelText(label, properties, fallbackText)` 逐要素计算文字，只要当前要素取不到值就无条件回退为 `fallbackText`（调用方传入图层名），未区分「整层数据没有可标注属性」与「混合数据中个别要素缺失」两种语义。
  - OL：`useManagedLayerStyle.ts` 在启用标注时用 `metadata.labelField` 固定 `field`（如 `name`），无 `name` 的要素经 `getLabelText` 回退为图层名。
  - Cesium：`cesiumEntityCompiler.ts` 逐要素编译 Entity 标签时，属性取不到文字即回退 `options.layerName`；单锚点 `cesiumLayerLabel.ts` 同样无条件回退。
- **受影响模块**：公共表达解析 `domains/common/portrayal/resolve.ts`、OL 托管图层样式 `domains/ol/layer/style/useManagedLayerStyle.ts`、Cesium 表达编译器 `domains/cesium/services/portrayal/cesiumEntityCompiler.ts`、Cesium 单锚点标签 `domains/cesium/services/portrayal/cesiumLayerLabel.ts`、双语文案 `locales/*/portrayal.ts`。

### 候选方案与选型

| 方案 | 结论 |
|---|---|
| A. 仅改 OL 的 `metadata.labelField` 为空才兜底 | 舍弃：Cesium 无 `metadata.labelField`，两端语义漂移 |
| B. `getLabelText` 按当前要素属性是否含可标注属性决定兜底 | 舍弃：单要素视角无法判断整层是否为混合数据，且与既有 E2E 用例冲突（个别要素只含非标注属性时仍会误判） |
| C. 共享层新增图层级判据 `hasLabelableAttribute` / `layerHasLabelAttributes`，`getLabelText` 接受 `hasLabelAttributes` 选项；OL 读取 `metadata.labelField`（缺失时按数据源 revision 缓存扫描要素），Cesium 在应用表达时对整批要素求并集；仅整层无标注属性时允许图层名兜底 | **选定**：两端共用同一判据；混合数据缺失要素返回空串（OL 不生成标注样式、Cesium 不生成 Label Entity）；整层无标注属性（纯绘制、无属性图层等）保持图层名兜底并继续跟随 TOC 重命名 |

```mermaid
flowchart LR
    OL[OL useManagedLayerStyle] --> P{layerHasLabelAttributes}
    P -->|metadata.labelField 已判定| M[沿用导入判定]
    P -->|metadata 未判定| S[按 source revision 缓存扫描要素]
    CS[Cesium cesiumEntityCompiler] --> U[整批 prepared 属性求并集]
    CAL[Cesium cesiumLayerLabel 单锚点] --> R[hasLabelableAttribute]
    M --> G[getLabelText options.hasLabelAttributes]
    S --> G
    U --> G
    R --> G
    G -->|有标注属性且当前要素无值| E["返回 ''（不标注）"]
    G -->|整层无标注属性| F[回退图层名 fallbackText]
```

## 修改内容

1. `frontend/src/domains/common/portrayal/resolve.ts`
   - 新增导出 `hasLabelableAttribute(properties)`（与 `pickAutomaticLabelField` 同一判据，跳过内部绘制/样式元数据）。
   - 新增导出 `layerHasLabelAttributes(propertiesList)`：整层任一要素含可标注属性即返回 `true`。
   - `getLabelText` 增加第 4 参数 `options?: { hasLabelAttributes?: boolean }`：为 `true` 时 `fallbackText` 不参与兜底（返回空串）；未传时保留原调用方（行政区划等）语义。
2. `frontend/src/domains/ol/layer/style/useManagedLayerStyle.ts`
   - 新增 `layerHasLabelAttributes(item)`：优先采用导入元数据 `metadata.labelField` 判定；无该字段时按数据源 `revision` 缓存扫描要素（属性变更会推进 OL source revision 并重算）。
   - 标注文字计算传入 `{ hasLabelAttributes }`：混合图层无值要素返回空串，`buildLabelOnlyStyle` 因此返回 `undefined` 不绘制该标注。
3. `frontend/src/domains/cesium/services/portrayal/cesiumEntityCompiler.ts`
   - `applyCesiumEntityPresentation` 对 `prepared` 中整批要素属性调用 `layerHasLabelAttributes`，以 `{ hasLabelAttributes: layerHasAttributes }` 传入 `getLabelText`；混合图层无值要素文本为空，不生成 LabelGraphics/Billboard 标注。
4. `frontend/src/domains/cesium/services/portrayal/cesiumLayerLabel.ts`
   - 单锚点图层（gltf/3dtiles/tif/imagery/terrain）以 `hasLabelableAttribute(properties)` 作为 `hasLabelAttributes`，有属性但取值失败时不再回退图层名；整层无属性时仍以图层名作锚点标注。
5. `frontend/src/locales/zh-CN/portrayal.ts` / `frontend/src/locales/en-US/portrayal.ts`
   - 更新 `labelFallbackHint` 与 `autoField` 文案：说明部分要素缺失时留空不显示，仅整层无可标注属性时才用图层名兜底。
6. 测试更新：
   - `frontend/tests/portrayal/labelTextFallback.test.ts`：补 `hasLabelAttributes: true/false` 分支与 `hasLabelableAttribute` / `layerHasLabelAttributes` 判据断言。
   - `frontend/tests/portrayal/olLayerNameLabels.test.ts`：新增「混合属性图层无值要素不兜底」与「整层无标注属性仍兜底」回归。
   - `frontend/tests/portrayal/cesiumLayerNameLabels.test.ts`：首个用例改为混合图层无值要素无标注 + 纯无属性图层兜底并跟随重命名/显隐。

## 修改原因

「兜底为图层名称」的设计目的是在数据源完全没有标注属性（如无属性图层、纯绘制图形）时仍能显示可辨识标题；但原实现按要素逐条兜底，导致有标注属性的混合数据中缺失要素被错误标成图层名，干扰真实要素名称辨认。修正为图层级判据后，兜底只在整层确实没有标注属性时生效，且双引擎行为一致。

## 影响范围

- 前端标注链路：公共表达解析、OL 托管矢量标注样式、Cesium Entity 表达编译与单锚点标签、样式页标签字段提示文案、相关单测。
- 不涉及后端、配置 key、依赖、部署面与 Git 历史。

## 解决方案

- 公共层统一判据与 `getLabelText` 显式开关；OL 侧零成本复用导入元数据（`metadata.labelField`），非导入图层按 source revision 缓存扫描；Cesium 侧在 `applyCesiumEntityPresentation` 的 `prepared` 阶段对整批要素求并集。
- 显式文字/字段/表达式优先级与 0/false 标量保留逻辑不变；仅收窄图层名兜底触发条件。

## 性能指标

未实测。新增开销：OL 优先读取 `metadata.labelField`（O(1)）；仅 metadata 未判定图层首次按要素扫描一次并按 source revision 缓存。Cesium 每次 apply 在既有 `prepared` 遍历后做一次整批属性并集检查（O(要素数 × 属性键数)）。

## 测试方案

**Agent 已执行**

- `npx vitest run tests/portrayal tests/layer-tree/labelOnlyEditor.test.ts`：18 个测试文件、167 个测试全部通过（含更新后的 `labelTextFallback.test.ts`、`olLayerNameLabels.test.ts`、`cesiumLayerNameLabels.test.ts`）。
- `npm run typecheck`（`vue-tsc --noEmit`）：通过，无新增类型错误。
- `python Scripts/CheckConfigRegistry.py`：全部通过（B1–B4 / F1–F3）。
- `python Scripts/CheckStructureTree.py`：报告 1 项漏登记 `progressFormat.ts`（`frontend/src/domains/common/data-import/progressFormat.ts`）。该文件由并行会话的「全局加载遮罩/进度」任务新建，不属本次标注修复范围且本会话未触碰；本次未新增/删除源码文件，自己的条目均已登记（幽灵条目 0）。待并行任务在 `frontend-structure.md` 补录后复跑即通过。
- 平台红线自查（§11.2 模式串扫描 `backend/ deploy/ frontend/src/ .github/`，排除 `.venv`/`node_modules`）：仅命中 `maxRayDistance`（`xray` 子串，已知假阳性，属体积云参数），无真实违规；`deploy/.env` 生产基线三项检查 `BASELINE-CLEAN`。

**待用户实机验证**

1. 在 2D/3D 导入含部分要素缺失名称属性的矢量数据（如部分建筑有 `name`、部分无 `name`），TOC 中开启该图层标注：有名称要素显示真实名称，无名称要素不显示图层名。
2. 导入/绘制整层均无可标注属性的图层后开启标注：仍以图层名称兜底显示，并在 TOC 重命名后同步更新。
3. Cesium 侧重复步骤 1–2，确认无 `LabelGraphics` 兜底误标且整层无属性时兜底正常。

## 变更文件清单

- `frontend/src/domains/common/portrayal/resolve.ts`：新增图层级标注属性判据与 `getLabelText` 兜底开关。
- `frontend/src/domains/ol/layer/style/useManagedLayerStyle.ts`：OL 托管标注按图层级判据决定是否兜底。
- `frontend/src/domains/cesium/services/portrayal/cesiumEntityCompiler.ts`：Cesium Entity 标注按整批属性判据决定是否兜底。
- `frontend/src/domains/cesium/services/portrayal/cesiumLayerLabel.ts`：Cesium 单锚点标签按属性判据决定是否兜底。
- `frontend/src/locales/zh-CN/portrayal.ts`、`frontend/src/locales/en-US/portrayal.ts`：同步标注兜底提示文案。
- `frontend/tests/portrayal/labelTextFallback.test.ts`、`olLayerNameLabels.test.ts`、`cesiumLayerNameLabels.test.ts`：更新并新增回归断言。
- `README.md`、`Docs/Guide/CHANGELOG.md`、`Docs/Guide/frontend-structure.md`、`Docs/Guide/project-structure.md`：版本号、变更记录与结构树同步。

## 遗留与风险

- 行政区划图层（`DistrictManager`）沿用自己的 `getLabelText({}, props, 图层名)` 调用，未传 `hasLabelAttributes`；其要素通常含 `name`，非本次 TOC 矢量标注 bug 范围，未扩大改动。
- 混合图层中若缺失 `name` 的 Cesium 要素还带有其它标量业务属性，仍按自动字段策略选取该属性而非留空（与原自动标注语义一致）；本次仅修复「兜底图层名」误标。
- 与并行会话的 TOC 拖拽/右键菜单/加载遮罩任务无文件重叠，合并时需注意 README/CHANGELOG 版本号顺延。
- 结构树门禁当前因并行会话未登记的 `frontend/src/domains/common/data-import/progressFormat.ts` 失败（详见测试方案），本会话未越权修改该任务文件；需并行会话补录结构树后复跑。
- 本会话收尾时工作区出现并行会话的其它修改（`GlobalLoading.*`、`useImportActivity.ts`、`progressFormat.ts` 等），均未由本会话改动。
