# 2026-12-01 新增图层几何属性计算（面积 / 长度，V3.7.26）

- **日期与时间**：2026-12-01 11:55
- **任务等级**：L3（跨模块：TOC 菜单契约 + 属性表 + 数据源注册 + 引擎适配）

## 一、问题分析

### 1.1 核心症状

TOC 右键菜单缺少几何量算入口：面图层拿不到面积、线图层拿不到长度，用户只能先导出、再用外部工具计算。

### 1.2 根本原因（能力缺口，非缺陷）

菜单能力表 `TocMenuCapabilities` 从未定义几何量算项；`resolveLayerCapabilities` 也没有对应默认值。属性表虽然已按 `feature.properties` 展开任意列，但**没有任何写入方**往要素里写几何量，因此表格天然不可能出现面积/长度列。

### 1.3 关键约束（读码确认，决定了方案形状）

| 约束 | 事实 | 影响 |
|---|---|---|
| 修订契约 | `resolveLayerRevision()` 只比较 `features` **数组引用** + `featureCount` + `name` | 就地改 `feature.properties` **不会**递增 revision，属性表会走快路径读旧数据 → 必须**重建数组** |
| 属性表数据源 | `buildLayerDataset → normalizeLayerAttributeSnapshot` 逐 `feature.properties` 展开为列 | 写入 properties 即自动成列，无需改属性表组件 |
| 识别面板 | `registerManagedVectorQuerySource().resolve` 从 properties 装配 `QueryResultEnvelope` | 同一份写入自动被识别面板消费 |
| 导出 | CSV / GeoJSON / TXT / KML 均基于 properties | 同一份写入自动进导出 |
| 域边界 | `common` 不得 import `ol` / `cesium`（ESLint + `CheckDomainDeps.py` 双门禁） | 量算算法必须与引擎解耦 |

**推论**：把几何量写进 `feature.properties` 并重建数组，可**一次写入贯通三处消费方**，这是本方案的核心。

## 二、修改内容

1. **新增 `common/geometry/geometryMetrics.ts`（纯函数）**
   - 球面多边形面积：Chamberlain–Duquette 球面盈余，与 `ol/sphere.getArea` 同源；外环取绝对值、内环（洞）相减。
   - 长度：Haversine 逐段累加；面对应周长（含内环），线对应路径长度。
   - 支持 `Polygon / MultiPolygon / LineString / MultiLineString / Point / MultiPoint / GeometryCollection`。
   - 地球平均半径 `6371008.8 m`，与 OL 默认椭球一致。
   - 导出 `GEOMETRY_FIELDS` 字段名常量（唯一真相源）与 `formatArea` / `formatLength` 展示助手。
   - 退化几何的负面积钳到 0。
2. **新增 `common/geometry/layerGeometryMetrics.ts`**
   - `measureLayerFeatures(features)` → `{ features, summary }`，返回**新数组**满足 revision 契约；不修改入参。
   - 按几何类型只写适用字段，避免整列空白。
   - 摘要文案：`已计算 12 个面要素，总面积 3.4200 km²`。
3. **TOC 契约**
   - `protocol.ts`：新增 `TOC_MENU_COMMANDS.CALC_GEOMETRY = 'calc-geometry'`。
   - `menu/types.ts`：新增 `canCalcGeometry`。
   - `contextMenu.ts`：新增菜单项「计算几何属性」，紧随「打开属性表」。
   - `commandDispatcher.ts`：命令 → `calc-layer-geometry` 事件。
   - `actions/contextActionManager.ts`：显式转发该事件（不塞进通用 `LAYER_ID_FORWARD_EVENT_TYPES`，因为载荷是对象而非裸 id）。
   - `components/TOCPanel.ts`：登记事件类型与 emits。
   - `components/TOCTreeItem.ts`：`menuCapabilities.canCalcGeometry`。
4. **能力默认值**：`layerHelpers.ts` 的 `StandardLayerCapabilities` 增加 `calcGeometry`，默认值为「非路线 + 非栅格 + 有要素」；`layerTreeBuilder.toLayerNode` 组装 `actions.calcGeometry`。
5. **执行层（OL）**：`useUserLayerActions.calcLayerGeometry({ layerId })`
   - 校验图层存在、要素非空、确有可量算几何；
   - `measureLayerFeatures` → 写回 `target.features`（新引用）+ `featureCount`；
   - `emitUserLayersChange()` → revision 递增 → 属性表重建。
6. **暴露链路**：`useUserLayerApiFacade` → `MapContainer`（声明 + 赋值）。
7. **Home 层**：`useHomeTocAndAttributeActions.handleCalcLayerGeometry` 调用后 `attrStore.openTable(layerId, name)` **自动打开属性表**并提示摘要；三维模式下给出明确不支持提示。
8. **事件透传**：`SidePanel.ts/.vue` 与 `HomeView.ts/.vue` 增加 `calc-layer-geometry` 转发。
9. **Cesium**：`cesiumLayerNodeBuilder` 显式 `calcGeometry: false`（原因见第五节）。

## 三、修改原因

- 量算是 GIS 图层的基础能力，缺失会迫使用户离开平台做二次处理。
- 选择「写入要素属性」而非「弹窗展示」，是因为属性表 / 识别面板 / 导出三条链路本来就以 properties 为唯一数据源——写一次即可三处生效，避免为每处单独适配（否则要维护三套消费逻辑）。
- 算法放 `common` 而非 `ol`，是为 3D 复用留通道，同时避免 `common` 反向依赖引擎。

## 四、影响范围

| 模块 | 影响 |
|---|---|
| TOC 右键菜单 | 新增「计算几何属性」项（仅矢量可写图层） |
| 用户图层属性 | 新增若干几何量字段（可重复覆盖） |
| 属性表 | 自动出现面积/长度/顶点数列，可排序筛选 |
| 识别面板 | 点击要素可见同一组几何量 |
| 导出 | CSV / GeoJSON 含几何量字段 |
| 后端 / 配置 / 部署面 | **零改动** |

## 五、解决方案（选型）

```mermaid
flowchart TD
    A["TOC 右键「计算几何属性」"] --> B["commandDispatcher<br/>CALC_GEOMETRY"]
    B --> C["contextActionManager<br/>emit('calc-layer-geometry')"]
    C --> D["SidePanel → HomeView"]
    D --> E["handleCalcLayerGeometry"]
    E --> F["MapContainer.calcLayerGeometry"]
    F --> G["useUserLayerActions<br/>measureLayerFeatures(features)"]
    G --> H["新 features 数组<br/>properties ∪ 几何量字段"]
    H --> I["target.features = 新数组"]
    I --> J["emitUserLayersChange<br/>revision +1"]
    J --> K["attrStore 重建 → 新列"]
    J --> L["querySource resolve → 识别面板"]
    H --> M["导出 CSV/GeoJSON"]
    E --> N["attrStore.openTable<br/>自动展示结果"]
```

| 方案 | 描述 | 结论 |
|---|---|---|
| A. 弹窗只显示结果 | 计算后 toast / 对话框展示，不落数据 | ✗ 无法排序筛选、无法导出、无法在识别面板复用 |
| B. 独立几何量表（新 store） | 另建一份量算结果表 | ✗ 与属性表并行两套数据源，选择/高亮/筛选全部要重做 |
| **C. 写入要素属性 + 重建数组** | 量算结果成为属性的一部分 | ✓ 一次写入贯通属性表/识别/导出，且复用既有列推导与筛选能力 |

**Cesium 为何不开放**：三维矢量导入为只读，`entity.properties` 无批量回写通道；属性表在 3D 走 `externalDataset` 形态（`externalDatasetIds` 豁免清理），改写后需重建数据集并处理豁免集合。强行接入会出现「表里改了、场景没变」的假成功，故先关闭能力（菜单不出现），接入条件写入方案 3.6。

## 六、性能指标

未实测。量算为 O(顶点数) 单次遍历，仅在用户点击时执行；不进入渲染循环，也不在图层加载时自动触发。要素量级 1 万、每要素 100 顶点时约 100 万次浮点运算，预计 < 100 ms（**未实测，属估算**）。

## 七、测试方案

### Agent 已执行

| 项 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `vue-tsc --noEmit` | ✅ 通过（0 错误） |
| 结构树门禁 | `python Scripts/CheckStructureTree.py` | ✅ 780/780（新增 2 文件已登记） |
| 配置登记门禁 | `python Scripts/CheckConfigRegistry.py` | ✅ 通过 |
| 领域依赖门禁 | `python Scripts/CheckDomainDeps.py frontend/src` | ✅ 违规 0 |
| Vue 范式门禁 | `python Scripts/CheckVueParadigm.py frontend/src` | ✅ 73 组件通过 |

> **未实机运行**：未在浏览器中执行右键量算、未核对数值精度，不得视为「已测试通过」。

### 待用户实机验证

1. 导入一个面图层 → 右键「计算几何属性」→ 预期属性表自动打开，新增 `面积(平方米)/面积(亩)/面积(平方千米)/周长(米)/顶点数` 五列。
2. 用一个已知面积的行政区抽查：`面积(平方米)` 与在线工具/`ol/sphere.getArea` 结果应一致（球面口径，误差应在 0.1% 内）。
3. 导入一个线图层 → 同项应新增 `长度(米)/长度(千米)/顶点数`。
4. 再次点击同项 → 列数不增加，数值被覆盖刷新。
5. 点击图上要素 → 识别面板应能看到同一组几何量。
6. 导出 CSV / GeoJSON → 表头与属性含几何量字段。
7. 栅格图层 / 路线图层右键 → **不应**出现该项。
8. 三维模式右键矢量 → 不应出现该项（本次未开放）。

## 八、变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/common/geometry/geometryMetrics.ts` | 新增：纯量算 + 字段常量 |
| `frontend/src/domains/common/geometry/layerGeometryMetrics.ts` | 新增：整层量算 + 摘要 |
| `frontend/src/domains/common/layer-tree/protocol.ts` | 新增 `CALC_GEOMETRY` |
| `frontend/src/domains/common/layer-tree/menu/types.ts` | 新增 `canCalcGeometry` |
| `frontend/src/domains/common/layer-tree/menu/contextMenu.ts` | 新增菜单项 |
| `frontend/src/domains/common/layer-tree/menu/commandDispatcher.ts` | 命令 → 事件 |
| `frontend/src/domains/common/layer-tree/actions/contextActionManager.ts` | 事件转发 |
| `frontend/src/domains/common/layer-tree/components/TOCPanel.ts` | 事件类型登记 |
| `frontend/src/domains/common/layer-tree/components/TOCTreeItem.ts` | 能力映射 |
| `frontend/src/domains/common/shell/SidePanel.ts` / `.vue` | 事件透传 |
| `frontend/src/domains/ol/stores/layer/layerHelpers.ts` | 能力默认值 |
| `frontend/src/domains/ol/stores/layer/layerTreeBuilder.ts` | `actions.calcGeometry` |
| `frontend/src/domains/ol/layer/composables/useUserLayerActions.ts` | 核心执行 |
| `frontend/src/domains/ol/layer/composables/useUserLayerApiFacade.ts` | 对外暴露 |
| `frontend/src/domains/ol/components/MapContainer.ts` | 声明 + 赋值 |
| `frontend/src/domains/cesium/stores/cesiumLayerNodeBuilder.ts` | 显式关闭 |
| `frontend/src/app/composables/useHomeTocAndAttributeActions.ts` | 事件处理 + 自动开表 |
| `frontend/src/app/composables/useHomeLayerAndMapRouting.ts` | 转发 |
| `frontend/src/app/HomeView.ts` / `HomeView.vue` | 声明 + 模板绑定 |
| `Docs/TODO/2026-12-01-layer-geometry-metrics-plan.md` | 新增：架构方案 |
| `Docs/Guide/frontend-structure.md` / `project-structure.md` / `Docs/TODO/README.md` | 结构树与索引同步 |
| `README.md` / `Docs/Guide/CHANGELOG.md` | 版本与变更记录 |

## 九、遗留与风险

1. **几何编辑后不自动重算**：属性里的面积/长度会过期，需用户再次点击。不自动重算是刻意选择——编辑过程每帧计算会显著拖慢交互。已在方案中登记。
2. **Cesium 未开放**：三维矢量只读 + 属性表走 externalDataset，接入需先解决回写通道。方案 3.6 已写明前置条件。
3. **球面口径**：面积按球面计算（与 OL 一致），与椭球面（Geodesic）存在约 0.1% 量级差异；不提供切换项，避免同图层两套口径。
4. **中文字段名**：写入 properties 的 key 为中文（如 `面积(平方米)`），CSV/GeoJSON 表头为中文。若后续要与外部系统对接，需新增映射层，不宜直接改字段名（会破坏已导出的数据）。
5. **重复量算的字段累积**：只覆盖同名字段，不会清理历史遗留的其他几何字段；若未来改动字段命名，旧列会残留。
6. **本次改动未暂存**：需用户自行 `git add`（Agent 不执行 Git 写操作）。
