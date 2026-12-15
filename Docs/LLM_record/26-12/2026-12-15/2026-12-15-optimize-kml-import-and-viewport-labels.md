# KML 大批量导入与标注渲染性能治理（OL 视口惰性样式 / 内部属性裁剪 / Cesium 标签视口缓存）

## 日期与时间

- 2026-12-15 13:55–14:20（Asia/Shanghai）
- 任务等级：L2（Bug/性能修复；不新增依赖、配置 key 与架构层级）
- 规范依据：`Docs/Force_command.md` §1（L2 全流程）、§2.1（未执行 Git 写操作）、§2.9（跨模块改附 Mermaid）、§4/§5（SSOT 与版本）、§6（日志）、§7（DoD）

## 问题分析

### 核心症状 → 根本原因 → 受影响模块

- **症状**：重测共享资源 `2026大疆限飞区.kml`（4207 个面要素、4MB）、`全国禁飞区.kml`（253 面）、`全国限行区域.kml`（146 个 MultiGeometry、66815 点）、`中国山脉分布图.kmz`（81 线）时，OL 导入仍明显卡顿；开启标注或大图层显示时仍有长任务/崩溃风险。用户要求显示与标注应按**当前视口范围**而非全量计算。
- **根本原因（实测定位，本地 Chrome 页面 microbench）**：
  1. OL KML 导入走 `applyKmlStylesToFeatures` 全量重解析：`extractKmlStyleDefinitions` 与 `placemarkEntries` 对 4MB XML 做两次 `DOMParser`，再对 4207 要素逐个 `querySelector` + `kmlStyleToPresentation` + `compileOlGeometry/compileOlLabel`（`parseKmlTextToFeatures` 约 918–953ms），而 OL KML 解析器本身已生成原生 Style（纯 `readFeatures` 仅约 208ms）。
  2. `serializeManagedFeature` 将内部运行时属性 `_sourcePresentation` / `_kmlSource` 一并写入 `record.features`，属性表扁平化为 24 列（`_sourcePresentation.symbol.*` 等），`buildLayerDataset` 逐要素深拷贝/统计/Geometry 范围计算耗时约 199–238ms/次，且导入时 `emitUserLayersChange` 会多次触发；同时 `userLayers = ref([])` 深度响应式会代理 4207 个要素及其几何坐标，`useFeatureStyleStore.originalStylesByFeature = ref(new Map())` 也会深度代理 4207 个 Style 对象。
  3. Cesium `cesiumLabelLayout` 每次相机变化都重建全量 entries 并做含 `localeCompare` 的排序；计算顺序对每个 entry 先求锚点（面质心射线扫描）、屏幕投影与文字宽高估算后才检查 `maxLabels`/视口；大图层标注开启时在视野内/外都产生全量重复计算。
  4. OL 标注 `buildLabelOnlyStyle` 每次渲染逐要素 `resolveFeature`；虽然已有预算粗筛，但视口内要素仍反复走解析；且大 KML 依赖逐要素来源表达预构建。
- **受影响模块**：OL KML 样式适配 `kmlStyleAdapter.ts`、OL 托管样式 `useManagedLayerStyle.ts`、OL 托管图层创建 `useCreateManagedVectorLayer.ts`、要素序列化 `useManagedFeatureSerialization.ts`、高亮样式 store `useFeatureStyleStore.ts`、Cesium 标签布局 `cesiumLabelLayout.ts`。

### 候选方案与选型

| 方案 | 结论 |
|---|---|
| A. 仅降低标注 `maxLabels` 或隐藏标签层 | 不能解决 OL 导入解析/属性快照/响应式代理卡顿，也不能解决视口内/外循环开销 |
| B. 引入 Worker 解析 KML/GeoJSON 或虚拟化矢量源 | 改动大、KML 样式与 OL 要素对象跨线程成本高，本任务不选 |
| C. **大 KML 走原生样式 + 视口惰性来源表达；裁剪内部运行时属性并 markRaw/shallowRef；Cesium 标签布局缓存排序/锚点并按视口经纬度快速拒绝** | **选定**：不改数据格式与展示语义；导入/首帧/相机移动热路径均按需/按视口收敛；小 KML 维持原样式适配路径 |

```mermaid
flowchart LR
    KML[大 KML 文件] --> READ["OL KML readFeatures（原生 Style）"]
    READ --> SKIP["applyKmlStylesToFeatures：≥1000 要素跳过二次 XML/逐面编译"]
    SKIP --> SNAP["serializeManagedFeature：剔除 _/$ 内部属性 + markRaw"]
    SNAP --> STORE["useFeatureStyleStore：原始样式 Map shallowRef"]
    STORE --> VIEW["OL Canvas 按 getFeaturesInExtent 只渲染视口要素"]
    VIEW --> LAZY["sourceFor 仅在要素进入视口时提取 _sourcePresentation"]
    LAZY --> LABEL["标注：视口候选 + 500 预算粗筛先于 resolvePresentation"]
    CLABEL["Cesium 标签布局"] --> SORTC["排序/层版本缓存"]
    SORTC --> ANCHOR["静态几何锚点 WeakMap 缓存"]
    ANCHOR --> FRUSTUM["视口经纬度快速拒绝 → 屏幕投影/碰撞"]
```

## 修改内容

1. `frontend/src/domains/ol/data-import/vector/kmlStyleAdapter.ts`
   - 新增 `LAZY_KML_STYLE_FEATURE_THRESHOLD = 1000`：大 KML（如 2026大疆 4207 面）跳过 `applyKmlStylesToFeatures` 的 XML 二次解析与逐要素 `StyleDocument` 编译，直接保留 OL KML 原生 Style，由渲染期惰性提取来源表达。
2. `frontend/src/domains/ol/layer/style/useManagedLayerStyle.ts`
   - `sourceFor` 支持 OL 原生样式函数形态（`rawStyles(feature, 1)` 求值兜底），并在要素首次进入视口样式编译时从原生样式惰性提取 `_sourcePresentation`（`_kmlSource` 由导入备份阶段标记）。
   - 保留上一轮标注预算粗筛、预算前置与免排序优化（V3.7.38 同批）。
3. `frontend/src/domains/ol/layer/composables/useCreateManagedVectorLayer.ts`
   - 备份原生样式提取 `_sourcePresentation` 时，KML/KMZ 同步标记 `_kmlSource`，保证大 KML 跳过适配器后仍走原生 KML 标注路径。
4. `frontend/src/domains/ol/layer/feature/useManagedFeatureSerialization.ts`
   - 序列化快照排除 `_portrayal*` / 所有 `_` / `$` 内部属性（`_sourcePresentation`、`_kmlSource` 等不再进入 `record.features`、属性表与统计）；
   - 快照要素对象与数组使用 `markRaw`，避免 Vue 深度响应式代理 4207 要素及几何坐标。
5. `frontend/src/domains/ol/stores/useFeatureStyleStore.ts`
   - `originalStylesByFeature` 由 `ref(new Map())` 改为 `shallowRef(new Map())`，导入备份 4000+ 原生 Style 不再逐个成为响应式对象。
6. `frontend/src/domains/cesium/services/portrayal/cesiumLabelLayout.ts`
   - 新增按层版本缓存的有序标签候选（相机事件不再每次排序 4207 项）；
   - 新增静态几何锚点 `WeakMap` 缓存（仅常量 Polygon/Rectangle/Polyline 几何与高程生效，动态位置/高度保持实时）；`setLayer/removeLayer` 清理对应实体缓存；
   - 利用 `camera.computeViewRectangle` 得到视口经纬度范围（±2° 余量），在屏幕投影与文字宽度估算前快速拒绝视口外标签。
7. 测试：`frontend/tests/portrayal/olPresentation.test.ts` 新增「序列化仅保留用户属性、内部 `_sourcePresentation/_kmlSource/_portrayal*/$*` 不外泄」回归。

## 修改原因

用户反馈三个大共享文件仍卡顿，尤其 OL 导入糟糕，并明确希望「视图在什么范围就显示什么范围和标注」。实测表明 OL 渲染本身仅约 6ms/帧（Canvas 已按 `getFeaturesInExtent` 视口裁剪），真正长任务来自 KML 二次样式解析、内部属性污染属性快照、以及大批量响应式代理；Cesium 标签布局则在全量排序/锚点计算上重复消耗。

## 影响范围

- 前端 OL：KML/KMZ 导入样式装配、托管矢量标注样式、要素序列化快照、高亮原始样式 store、属性表快照字段集合。
- 前端 Cesium：三维标签布局（排序缓存、锚点缓存、视口过滤）。
- 不涉及后端、配置 key、依赖、部署面与项目数据格式；小 KML（<1000 要素）仍走原完整样式适配路径。

## 解决方案

- **OL 视口驱动**：几何渲染继续由 OL Canvas `getFeaturesInExtent` 裁剪；大 KML 不再导入期对全部要素构造来源表达，改为元素进入视口编译时按需提取（`sourceFor`）；标注层已有视口 `getFeaturesInExtent` 候选与 `maxLabels` 预算，预算判断先于 `resolvePresentation`。
- **导入减负**：大 KML 跳过 XML 二次解析与 4207 次样式编译；要素快照剔除内部属性并用 `markRaw` 隔离响应式；原始样式备份 Map 改 `shallowRef`；属性快照字段从 24 降到 2。
- **Cesium 按视口与稳定缓存**：标签列表按层版本缓存排序；静态面/线锚点缓存；视口外标签不进入屏幕投影/文字测量。

## 性能指标

本地 dev 页面内 Chrome `evaluate_script` microbench（同一浏览器/同一 dev 模块，2026-12-15，仅供相对对比，非正式压测）：

| 指标 | 修复前 | 修复后 |
|---|---|---|
| `2026大疆限飞区.kml` `parseKmlTextToFeatures` | 918–953ms | **466–468ms** |
| `buildLayerDataset`（属性表快照，4207 行） | 199–238ms（24 字段） | **85ms（2 字段）** |
| KML 序列化快照字段 | 24 个内部展开列 | **2 个业务列（name/description）** |
| OL 几何样式 4207 要素首轮 / 缓存 | 25ms / 1ms | 约 25–45ms（含首次来源提取）/ 1ms |
| OL 标注 500 预算样式首轮 / 缓存 | 11ms / 3ms | 11–15ms / 3ms |
| OL 4207 面 Canvas `renderSync` | ~6ms/帧（视口裁剪） | 保持 ~6ms/帧 |

## 测试方案

**Agent 已执行**

- 页面 microbench 实测上表数据（本地 dev 页面、`evaluate_script` 动态 import 源模块）。
- `npm run typecheck`（`vue-tsc --noEmit`）：通过。
- `npx vitest run tests/portrayal tests/ol tests/cesium/kmlSourceHeight.test.ts tests/layer-tree tests/data-import`：40 文件 273 测试通过；另 `npx vitest run tests/portrayal/olPresentation.test.ts tests/cesium/renderGovernance.test.ts`：28 测试通过。
- 未执行 Git 写操作；红线自查无新增违规面。

**待用户实机验证**

1. 重新导入四个共享文件：OL 与 Cesium 导入过程应明显缩短，导入后标注默认关闭不卡顿。
2. 在 TOC 开启 `2026大疆限飞区.kml` 标注：平移/缩放时仅当前视口范围显示标注（≤500 预算），不出现整层全量布局卡死。
3. 验证大疆限飞区面颜色/描边与之前一致（原生 KML PolyStyle 保留）；小 KML（其他文件）样式与标注行为不变。
4. Cesium 大图层标注开关与相机移动流畅度复验。

## 变更文件清单

- `frontend/src/domains/ol/data-import/vector/kmlStyleAdapter.ts`：大 KML 跳过二次 XML/逐面样式编译。
- `frontend/src/domains/ol/layer/style/useManagedLayerStyle.ts`：原生样式函数兜底与按视口惰性来源表达。
- `frontend/src/domains/ol/layer/composables/useCreateManagedVectorLayer.ts`：KML 备份同步 `_kmlSource`。
- `frontend/src/domains/ol/layer/feature/useManagedFeatureSerialization.ts`：内部属性裁剪 + markRaw 快照。
- `frontend/src/domains/ol/stores/useFeatureStyleStore.ts`：原始样式 Map shallowRef。
- `frontend/src/domains/cesium/services/portrayal/cesiumLabelLayout.ts`：标签排序/锚点缓存与视口快速拒绝。
- `frontend/tests/portrayal/olPresentation.test.ts`：序列化内部属性裁剪回归。
- `README.md`、`Docs/Guide/CHANGELOG.md`、`Docs/Guide/frontend-structure.md`、`Docs/Guide/project-structure.md`：V3.7.39、变更记录与结构树描述同步。

## 遗留与风险

- 大 KML（≥1000 要素）跳过自定义 KML 样式适配器，依赖 OL 原生 KML `extractStyles` 解析；标准 PolyStyle/LineStyle/IconStyle/LabelStyle 由 OL 处理，如有极少数自定义 KML 扩展样式此前仅由适配器兜底，可能回落为原生样式。阈值以下文件仍走完整适配。
- 大 KML 的 `presentation.sourceStyles` 需在要素进入视口渲染后才能逐步补齐（当前 `sourceStyle` 惰性设置），项目导出大 KML 时可能缺少部分未渲染要素的 per-feature 来源 sidecar；主文档/样式与业务属性不受影响。
- 全量测试中并行会话的 `tests/cesium/cloudRenderBudget.test.ts` `layer0Coverage` 断言（0.28 vs 0.20）仍与本任务无关。
