# 图层几何属性计算能力（面积 / 长度）方案

- **日期**：2026-12-01
- **等级**：L3（跨模块：TOC 菜单契约 + 属性表 + 数据源注册 + 双引擎适配）
- **状态**：🟢 已实施（随 V3.7.21 批次落地；OL 完整，Cesium 未开放见 3.6）

---

## 一、需求

图层右键菜单缺少几何量算能力：面要素需要**面积**，线要素需要**长度**。要求：

1. 入口为 TOC 右键菜单，**用户主动触发**（不做自动计算，避免每次加载都付算力）；
2. 结果**合理纳入属性表**，成为可排序、可筛选、可导出的列；
3. 结果**纳入数据源注册**，即点击要素的识别面板同样能看到几何量；
4. 不破坏既有分层边界与 SSOT。

## 二、现状（读码确认）

| 环节 | 事实 |
|---|---|
| 菜单构建 | `contextMenu.ts` 由 `TocMenuCapabilities` 决定项；`commandDispatcher.ts` 把 `key` 转成事件 |
| 菜单能力 | `resolveLayerCapabilities()`（`ol/stores/layer/layerHelpers.ts`）产出默认值，`toLayerNode()` 组装 `actions` |
| 属性表 | 引擎无关唯一实例 `AttributeTable.vue`，数据来自 `common/attribute/stores/useAttrStore.ts` |
| 属性表数据来源 | `attrStore.syncLayers(userLayers)` → `buildLayerDataset()` → `normalizeLayerAttributeSnapshot()` → 逐 `feature.properties` 展开为列 |
| 修订契约 | `useManagedLayerRegistry.resolveLayerRevision()`：**只比较 `features` 数组引用 + featureCount + name**；就地改属性不会递增 revision |
| 识别面板 | `registerManagedVectorQuerySource().resolve` 从 `feature.properties` 装配 `QueryResultEnvelope` |
| 导出 | CSV/GeoJSON/TXT/KML 均基于 `feature.properties` |

**关键推论**：把几何量写进 `feature.properties` 并**重建 features 数组**，即可一次性贯通「属性表 / 识别面板 / 导出」三处，无需新增任何消费者适配。

## 三、架构方案

### 3.1 分层落位

```
common/geometry/geometryMetrics.ts        纯函数：WGS-84 GeoJSON → 面积/长度/顶点数
        └── 不 import ol / cesium（守 common 域边界）
common/geometry/layerGeometryMetrics.ts   纯函数：整层量算 + 字段装配 + 摘要
        └── 返回【新数组】，满足 revision 契约
                    ↓
TOC 契约（common/layer-tree）：命令 / 能力 / 菜单项 / 分发
                    ↓
执行层（ol）：useUserLayerActions.calcLayerGeometry → 写属性 + 重建数组 + emit
                    ↓
消费方（无需改动）：attrStore 属性表 / querySource 识别面板 / 导出
```

### 3.2 数据流

```mermaid
flowchart TD
    A["TOC 右键「计算几何属性」"] --> B["commandDispatcher<br/>calc-geometry"]
    B --> C["contextActionManager<br/>emit('calc-layer-geometry')"]
    C --> D["HomeView<br/>handleCalcLayerGeometry"]
    D --> E["MapContainer.calcLayerGeometry"]
    E --> F["useUserLayerActions<br/>calcLayerGeometry(layerId)"]
    F --> G["measureLayerFeatures(layer.features)"]
    G --> H["新 features 数组<br/>properties 合并几何量字段"]
    H --> I["target.features = 新数组<br/>featureCount 同步"]
    I --> J["emitUserLayersChange()"]
    J --> K["resolveLayerRevision<br/>引用变化 → revision+1"]
    K --> L["attrStore 重建数据集<br/>新列自动出现"]
    J --> M["querySource resolve<br/>读 properties → 识别面板可见"]
    H --> N["导出 CSV/GeoJSON 自动含几何量"]
```

### 3.3 字段契约（单一真相源）

字段名集中在 `geometryMetrics.ts` 导出，禁止调用方手写字面量：

| 常量 | 字段名 | 适用几何 |
|---|---|---|
| `FIELD_AREA_M2` | `面积(平方米)` | 面 |
| `FIELD_AREA_MU` | `面积(亩)` | 面 |
| `FIELD_AREA_KM2` | `面积(平方千米)` | 面 |
| `FIELD_PERIMETER_M` | `周长(米)` | 面 |
| `FIELD_LENGTH_M` | `长度(米)` | 线 |
| `FIELD_LENGTH_KM` | `长度(千米)` | 线 |
| `FIELD_VERTEX_COUNT` | `顶点数` | 面 / 线 |

按几何类型**只写适用字段**，避免整列空白：面写面积组 + 周长 + 顶点数；线写长度组 + 顶点数；点只写顶点数。

### 3.4 算法

- **面积**：球面多边形面积（Chamberlain–Duquette 球面盈余，与 `ol/sphere.getArea` 同源），外环取绝对值、内环（洞）相减；`MultiPolygon` 求和。
- **长度**：Haversine 逐段累加；面对应**周长**（外环 + 内环），线对应路径长度。
- **顶点数**：递归遍历坐标，`Point` 计 1。
- 半径取 `6371008.8` m（与 OL 默认椭球平均半径一致），保证与既有量算口径可比。

> 选型理由：不依赖 `ol/sphere`，使同一套算法可被 Cesium 复用；且纯函数便于后续单测。

### 3.5 幂等与失效

- 重复点击 = **重算覆盖**（同名字段被新值替换），不产生 `面积(平方米)_2` 之类冗余列。
- 几何被编辑后，旧值会过期：本方案不改动编辑链路，仅在日志与 TODO 中登记「编辑后需重新计算」的已知限制；不自动重算（避免编辑过程每帧计算）。

### 3.6 双引擎范围

| 引擎 | 本次 | 说明 |
|---|---|---|
| OL（2D） | ✅ 完整实现 | 编辑主战场，`layer.features` 即 GeoJSON，直接量算 |
| Cesium（3D） | ⛔ 不开放 | 三维矢量导入为只读、`entity.properties` 无批量回写通道；属性表为 `externalDataset` 形态，改写后需重建数据集并处理 `externalDatasetIds` 豁免。强行接入会引入「表里改了、场景没变」的假成功，故先关闭能力并在 TODO 登记 |

Cesium 节点 `actions.calcGeometry` 显式置 `false`，菜单不出现，避免「点了没反应」。

## 四、改动清单

| 文件 | 类型 | 说明 |
|---|---|---|
| `common/geometry/geometryMetrics.ts` | 新增 | 纯量算 + 字段常量 |
| `common/geometry/layerGeometryMetrics.ts` | 新增 | 整层量算 + 摘要 |
| `common/layer-tree/protocol.ts` | 改 | 新增 `CALC_GEOMETRY` 命令 |
| `common/layer-tree/menu/types.ts` | 改 | 新增 `canCalcGeometry` 能力 |
| `common/layer-tree/menu/contextMenu.ts` | 改 | 新增菜单项 |
| `common/layer-tree/menu/commandDispatcher.ts` | 改 | 命令 → 事件 |
| `common/layer-tree/actions/contextActionManager.ts` | 改 | 事件转发 |
| `common/layer-tree/components/TOCPanel.ts` | 改 | 事件类型登记 |
| `ol/stores/layer/layerHelpers.ts` | 改 | 能力默认值 |
| `ol/stores/layer/layerTreeBuilder.ts` | 改 | `actions.calcGeometry` |
| `ol/layer/composables/useUserLayerActions.ts` | 改 | 核心执行 |
| `ol/layer/composables/useUserLayerApiFacade.ts` | 改 | 对外暴露 |
| `ol/components/MapContainer.ts` | 改 | 声明 + 赋值 |
| `app/composables/useHomeTocAndAttributeActions.ts` | 改 | 事件处理 + 自动打开属性表 |
| `cesium/stores/cesiumLayerNodeBuilder.ts` | 改 | 能力显式 false |
| `Docs/Guide/frontend-structure.md` | 改 | 结构树同步 |

## 五、验收

1. 面图层右键出现「计算几何属性」→ 点击后属性表自动打开，新增 `面积(平方米)/面积(亩)/面积(平方千米)/周长(米)/顶点数` 列且数值合理（可用已知面积的行政区抽查）。
2. 线图层出现同项 → 新增 `长度(米)/长度(千米)/顶点数`。
3. 重复点击不产生重复列。
4. 点击要素的识别面板可见同一组几何量（数据源注册已贯通）。
5. 导出 CSV/GeoJSON 含几何量字段。
6. 栅格 / 路线 / 无属性要素图层不出现该项。
7. 门禁：`vue-tsc --noEmit`、`CheckStructureTree`、`CheckConfigRegistry`、`CheckDomainDeps`、`CheckVueParadigm` 全通过。

## 六、遗留

- 几何编辑后不自动重算（需手动再点一次）。
- Cesium 侧未开放（原因见 3.6）。
- 投影面积与球面面积存在差异：本方案统一按球面计算，与 OL 既有量算一致，不提供椭球面（Geodesic）选项。
