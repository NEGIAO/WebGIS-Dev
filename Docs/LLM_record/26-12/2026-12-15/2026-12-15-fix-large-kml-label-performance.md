# 修复大批量 KML/KMZ 默认标注导致崩溃：默认关闭导入标注 + 标注热路径性能治理

## 日期与时间

- 2026-12-15 13:32–13:50（Asia/Shanghai）
- 任务等级：L2（Bug 修复 + 性能治理；不新增依赖/配置 key/架构）
- 规范依据：`Docs/Force_command.md` §1（L2）、§2.1（未执行 Git 写操作）、§2.5（保持既有约定）、§2.9（跨模块改附 Mermaid）、§4/§5（SSOT 与版本号）、§6（日志）、§7（DoD）

## 问题分析

### 核心症状 → 根本原因 → 受影响模块

- **症状**：从共享资源导入较大 KML/KMZ（如 `2026大疆限飞区.kml` 4207 个 Placemark、`全国禁飞区.kml` 253 个、`全国限行区域.kml` 146 个、`中国山脉分布图.kmz`）时浏览器标签页卡死/崩溃；用户反馈这些图层「默认开启标注」。
- **根因**：
  1. **KML/KMZ 导入默认标注开启**：OL `useCreateManagedVectorLayer.ts` 对 KML/KMZ 特判 `initialLabelVisible`：只要任一要素存在名称或来源标签即默认显示标注；Cesium `kmlLoader.ts` 的默认表达未显式写 `label.enabled=false`，`sourcePolicy: 'preserve'` 会继承 KML 来源标签的 `enabled`，导致大批量要素导入即生成海量标签。
  2. **关闭态仍做全量标签工作（Cesium）**：`applyCesiumEntityPresentation` 无论 `label.enabled` 与否，都会逐要素 `getLabelText` 并创建 `LabelGraphics`/胶囊 `Billboard` 与布局候选；`cesiumLabelLayout` 在零成本判断（关闭、隐藏、超出 `maxLabels`）之前就做世界坐标投影与文字宽高估算。
  3. **OL 标注热路径重复扫描与排序**：上一轮 `layerHasLabelAttributes` 在 metadata 未判定图层上把扫描缓存写回响应式 `item`（可能触发重复求值/全量扫描）；`visibleCandidateIds` 对全量要素做 `localeCompare` 排序；超预算要素在预算检查前就要走完整 `resolvePresentation`。
- **受影响模块**：OL 托管矢量图层创建 `useCreateManagedVectorLayer.ts`、OL 托管标注样式 `useManagedLayerStyle.ts`、Cesium KML/KMZ 加载器 `kmlLoader.ts`、Cesium 表达桥 `cesiumPresentationBridge.ts`、Cesium Entity 编译器 `cesiumEntityCompiler.ts`、Cesium 标签布局 `cesiumLabelLayout.ts`、相关回归测试。

### 方案选择

| 方案 | 结论 |
|---|---|
| A. 仅优化性能、保留 KML 默认标注开 | 舍弃：4207 要素初始即创建标签，首屏成本仍高 |
| B. 仅默认关闭标注、不改热路径 | 部分解决；用户手动开启大批量标注时仍会在关闭态/超预算态做无谓计算 |
| C. **默认关闭导入标注 + 关闭态零标签工作 + 预算前置筛选/热路径缓存去响应式写入** | **选定**：共享大文件导入即无标签开销；按需开启后也有明确上限与更少重复计算 |

```mermaid
flowchart LR
    KML[KML/KMZ 导入] --> OL[OL useCreateManagedVectorLayer]
    KML --> CS[Cesium kmlLoader]
    OL -->|"rawPresentation.label.enabled 未定义→显式 false"| OFF[默认标注关闭]
    CS -->|"fallback presentation label.enabled=false"| OFF
    OFF --> OLSTYLE[OL buildLabelOnlyStyle 提前返回 undefined]
    OFF --> CSP[cesiumPresentationBridge apply omitDisabledLabels=true]
    CSP --> COMP[cesiumEntityCompiler 跳过逐要素文字/标签创建]
    USER[用户手动开启标注] --> OLSTYLE2[预算前置粗筛 + 无优先级免排序 + WeakMap 缓存]
    USER --> CSP2[cesiumLabelLayout 先拒绝关闭/隐藏/超额再算投影与碰撞]
```

## 修改内容

1. **默认关闭 KML/KMZ 导入标注**
   - `frontend/src/domains/ol/layer/composables/useCreateManagedVectorLayer.ts`：移除 KML「存在 name/来源标签即默认显示」特判；初始可见性统一由表达文档派生；KML/KMZ 在表达未显式写 `label.enabled` 时强制补 `label.enabled: false`（显式 `labelVisible` 或 sidecar 显式开启仍生效）。
   - `frontend/src/domains/cesium/composables/dataImport/loaders/kmlLoader.ts`：KML 与 KMZ 默认表达补充 `label: { field: '', enabled: false }`。
   - `frontend/src/domains/cesium/services/portrayal/cesiumPresentationBridge.ts`：KML/KMZ 无已配置文档时的基线表达同样显式 `label.enabled=false`。
2. **OL 标注热路径优化** `frontend/src/domains/ol/layer/style/useManagedLayerStyle.ts`
   - 整层标注属性缓存改为模块级 `WeakMap<source, {revision, value}>`，不再写回响应式 `item`；扫描要素用 `getKeys/get` 避免 `getProperties` 全量克隆。
   - `visibleCandidateIds`：全部 `_labelPriority=0` 时跳过 `localeCompare` 全量排序，仅切取预算名额。
   - `buildLabelOnlyStyle`：先做图层级 `maxLabels` 粗筛再 `resolveFeature`，减少超预算要素的 `resolvePresentation`。
3. **Cesium 关闭态零标签工作与布局前置拒绝**
   - `cesiumEntityCompiler.ts`：新增 `omitDisabledLabels` 选项；关闭态直接跳过 `getLabelText`、不创建标签实体且清空 `entity.label`（来源快照仍保留于 `state.sources`，开启时重建）；图层级兜底判据改为惰性 `.some` 短路计算。
   - `cesiumPresentationBridge.ts`：apply 传入 `omitDisabledLabels: true`。
   - `cesiumLabelLayout.ts`：在计算锚点/屏幕坐标/文字之前先拒绝 `spec.enabled=false`、实体隐藏、`count >= maxLabels` 或 `sourceShow=false`，降低开启大批量标注后的相机事件开销。
4. **测试**
   - `frontend/tests/portrayal/olLayerNameLabels.test.ts`：新增 KML 关闭态 `buildLabelOnlyStyle` 直接返回 `undefined`（不进入逐要素解析）回归。
   - `frontend/tests/portrayal/cesiumLayerNameLabels.test.ts`：更新关闭态语义为不保留标签实体（重新开启按当前名称重建）；新增 `omitDisabledLabels` 关闭大图层不产出标签候选/实体的回归。

## 修改原因

KML/KMZ 共享样例包含数千要素；历史「保留 KML 来源标签」策略使导入即默认开启标注，叠加关闭态仍编译标签与布局候选的缺陷，造成显著 CPU/内存开销甚至标签页崩溃。按仓库既有约定（新建图层标注默认关，仅测量/注记/搜索/模板/项目恢复等例外保留开）统一默认关闭，并将标注预算判断前置，保证关闭态零标签开销、开启态仍受 `maxLabels` 约束。

## 影响范围

- 前端：OL KML/KMZ/L 矢量导入初始标注默认值；OL 标注样式计算；Cesium KML/KMZ 默认表达；Cesium 表达编译/标签布局；相关测试。
- 不涉及后端、配置 key、依赖、部署面与项目历史提交。
- 搜索图层、绘制测量、独立注记、模板展示、项目恢复等既有显式开启路径保持不变。

## 性能指标

未做浏览器实测基准（Agent 仅在单测/类型层验证）。结构性改进：关闭态 OL `buildLabelOnlyStyle` 直接返回空函数，Cesium 不执行逐要素文字计算/标签创建；开启态 OL 超出 `maxLabels`（默认 500）的要素不再进入 `resolvePresentation`，无优先级场景消除 O(n log n) 排序；Cesium 布局在计算屏幕投影/文字前拒绝不可显示项。

## 测试方案

**Agent 已执行**

- `npx vitest run tests/portrayal tests/ol/importPipeline.test.ts tests/ol/searchResultLabels.test.ts tests/cesium/kmlSourceHeight.test.ts`：20 文件、175 测试通过。
- `npx vitest run tests/portrayal/olLayerNameLabels.test.ts tests/portrayal/cesiumLayerNameLabels.test.ts tests/portrayal/groundPlacementStyleReplay.test.ts`：3 文件、23 测试通过。
- `npm run typecheck`（`vue-tsc --noEmit`）：通过。
- 全量 `npx vitest run`：89 文件中 88 通过、690/691 测试通过；唯一失败为并行会话已有的 `tests/cesium/cloudRenderBudget.test.ts`（`layer0Coverage` 期望 0.28 实际 0.20，非本任务文件，本会话未触碰）。

**待用户实机验证**

1. 在 2D 与 3D 中重新导入共享资源 `2026大疆限飞区.kml`、`全国禁飞区.kml`、`全国限行区域.kml`、`中国山脉分布图.kmz`：导入后 TOC 标注默认关闭、无卡死/崩溃。
2. 在 TOC 手动开启单个大图层标注：应受默认 500 标签预算约束，相机移动不崩溃；再关闭标注资源释放正常。
3. 验证搜索落图、测量、独立注记、模板展示仍按原有例外默认开启标注。

## 变更文件清单

- `frontend/src/domains/ol/layer/composables/useCreateManagedVectorLayer.ts`：移除 KML 默认开启标注特判，KML/KMZ 表达默认 `label.enabled=false`。
- `frontend/src/domains/ol/layer/style/useManagedLayerStyle.ts`：标注属性缓存去响应式写入、预算前置粗筛、无优先级免全量排序。
- `frontend/src/domains/cesium/composables/dataImport/loaders/kmlLoader.ts`：KML/KMZ 默认表达显式关闭标注。
- `frontend/src/domains/cesium/services/portrayal/cesiumPresentationBridge.ts`：KML/KMZ 基线默认关闭标注；apply 启用关闭态标签省略。
- `frontend/src/domains/cesium/services/portrayal/cesiumEntityCompiler.ts`：新增 `omitDisabledLabels`；关闭态零标签工作；图层属性判据惰性短路。
- `frontend/src/domains/cesium/services/portrayal/cesiumLabelLayout.ts`：关闭/隐藏/超额前置拒绝。
- `frontend/tests/portrayal/olLayerNameLabels.test.ts`、`cesiumLayerNameLabels.test.ts`：新增/更新关闭态与性能语义回归。
- `README.md`、`Docs/Guide/CHANGELOG.md`、`Docs/Guide/frontend-structure.md`、`Docs/Guide/project-structure.md`：版本 V3.7.38、CHANGELOG、结构树同步。

## 遗留与风险

- 项目恢复或带 sidecar 的导出 KML 若显式开启标注，仍按用户显式状态开启；超大图层开启后的首帧标签创建成本已减少无谓判断，但未引入分帧懒创建。
- 全量测试中 `cloudRenderBudget.test.ts` 的 `layer0Coverage` 失败属并行会话/既有变更，本任务未触碰云参数文件。
- 收尾时 `CheckStructureTree.py` 仍可能因并行会话新增未登记文件（如 `progressFormat.ts`）报告漂移，属并行任务范围。
