# 2026-12-01 标注链路架构收敛 + 几何量算写入修复（V3.7.28）

- **日期与时间**：2026-12-01 11:40
- **任务等级**：L3（跨模块：动作分发契约 + 双引擎处理器表 + 标注能力裁决 + 量算写入）

## 一、问题分析

### 1.1 核心症状

1. 数据图层标注开关长期不可用，且不是单点故障——修一处、另一处仍不通。
2. 几何量算完成后，**属性表出现新列，但点击要素的查询属性窗口看不到几何量**。

### 1.2 根本原因 A：标注没有进入统一动作路由

图层树是**双引擎共用**的（同一棵树里既有 `cesium:` 节点，也有二维托管图层与 `rsvc:` 在线服务）。
「点菜单后由谁执行」这条链路历史上长出**三套并行机制**：

| 机制 | 入口 | 适用范围 | 缺陷 |
|---|---|---|---|
| A 统一动作路由 | `dispatchLayerAction({method,payload,engine})` | 显隐/透明度/移除/重命名/定位/CRS | 处理器表**覆盖注册**；调用方普遍写死 `engine:'ol'` |
| B 引擎树端口 | `dispatchToEngineTree(evt)` | **仅批量操作** | 单层动作完全不经过，`cesiumTocActions` 的单层处理器成死代码 |
| C 容器直调 | `mapContainerRef.value?.xxx()` | 标注、视图定位、导出 | 绕过 A/B；三维节点被派给二维容器后静默失败 |

标注开关恰好只走 C：

```mermaid
flowchart TD
    A["TOC 右键 开启/关闭标注"] --> B["commandDispatcher<br/>toggle-layer-label-visibility"]
    B --> C["HomeView.handleToggleLayerLabelVisibility"]
    C -->|"收敛前：直调二维容器"| D["mapContainerRef.setUserLayerLabelVisibility"]
    D --> E["findUserLayer 仅查 userDataLayers"]
    E -->|"cesium:xxx 不在其中"| F["静默失败"]
    C -.->|"区划：Home 层特判"| G["setDistrictLabelVisibility"]
    style F fill:#5a1f1f,stroke:#a33,color:#fff
```

叠加的判据问题：

- 分组白名单两处维护：`resolveLayerCapabilities`（`search|upload`）vs `toLayerNode`（`search|upload|district`）。
- `TOCTreeItem` 用 `isValidLabel(图层名)` 作二次门禁，而标注文本来自**要素属性**（`metadata.labelField` → 常见名键 → 首个可用属性），与图层名无关 → 判据错位。
- `labelVisible` 同时存在于 `userDataLayers`、`cesiumLayers`、`tocStore`、TOC 节点快照、`DistrictManager` 内部 Map 五处。

### 1.3 根本原因 B：几何量算的两个写入缺陷

| # | 缺陷 | 证据 |
|---|---|---|
| 1 | **坐标系错用**：`serializeManagedFeature` 存的是 `geometry.getCoordinates()`，即地图投影（`featureProjection: 'EPSG:3857'`）的**米制坐标**；量算直接当经纬度喂给球面算法 → 面积/长度失真 | `useManagedFeatureSerialization.ts:70` + `vectorImportPipeline.ts` 多处 `featureProjection: 'EPSG:3857'` |
| 2 | **只写快照未写活要素**：识别面板 `resolveVectorQuery` 读 `feature.getProperties()`；量算只写了 `layer.features` 序列化快照 | `useManagedLayerRegistry.ts:29` |

缺陷 2 正是「属性表有列、查询窗口没有」的直接原因。

## 二、修改内容

### 2.1 动作分发收敛

1. `registerEngineHandlers` 由**覆盖**改为**合并**，允许多个组合函数各补各的方法；卸载仍由 `unregisterEngineHandlers` 统一清理。
2. 新增 `resolveActionEngine(layerId)`：按节点前缀（`cesium:`）判定引擎，禁止调用方硬编码。
3. 三维处理器表新增 `setUserLayerLabelVisibility`（走 `cesiumLayers.setLabelVisible` → adapter）。
4. 二维处理器表新增 `setUserLayerLabelVisibility`：**内部**按 `tocStore` 元数据 `sourceType === 'district-boundary'` 分流到 `DistrictManager`，其余走 `useUserLayerActions`。
5. `handleToggleLayerLabelVisibility` 改为 `dispatchLayerAction` + `resolveActionEngine`，容器直调降级为「路由未注册」兜底。
6. 显隐/透明度/重命名/定位/移除五处 `engine: 'ol'` 统一替换为 `resolveActionEngine`。

### 2.2 标注能力裁决收敛

7. 新增 `LABEL_CAPABLE_GROUPS`（`search|upload|district`）与 `isLabelGroupCapable(group)`，`resolveLayerCapabilities` 与 `toLayerNode` 共用。
8. 删除 `TOCTreeItem` 的图层名二次门禁，`canToggleLabel` 只读能力位 `actions.label`；同步移除 `isValidLabel` 导入。

### 2.3 几何量算修复

9. 新增 `ol/layer/feature/useLayerGeometryMeasure.ts`：`toWgs84GeoJsonGeometry()`（递归 3857→4326；`Circle` 按真实地面半径离散 64 边形）+ `measureOlLayerFeatures()`（按要素 id 输出字段映射）。
10. `calcLayerGeometry` 改为：读**活要素** → 投影转换 → common 算法 → **双写**：`feature.set()` 写活要素（查询窗口）、重建 `target.features`（属性表 + revision）。

### 2.4 标注状态回写修复（只能关、不能开）

11. **根因**：`tocStore.upsertLayerMeta` 以**字段白名单**重建 `nextItem`，`labelVisible` 未登记 → 区划标注状态写入后被静默丢弃 → `toDistrictLayerNode` 读到 `undefined` → `labelVisible: meta?.labelVisible !== false` 恒为 `true` → `commandDispatcher` 的 `visible: !(node.labelVisible === true)` 恒算出 `false`。**首次点击可关闭，之后每次点击仍是关闭**。
12. **修复**：`labelVisible` 纳入白名单（未传时回落 `previous.labelVisible`）；并对白名单外的入参 `console.warn`，把「静默丢弃」改为「可诊断」（§2.8）。

## 三、修改原因

- 标注失效的根因不是某个 if 写错，而是**同一件事有三条执行路径**：修一条，另外两条仍在。必须收敛到一条路由 + 一个能力位。
- 量算的两个缺陷都源于「以为只有一份数据」：实际存在**活要素**与**序列化快照**两份表示，且坐标系不同。写入与读取必须按消费者对齐。

## 四、影响范围

| 模块 | 影响 |
|---|---|
| TOC 单层动作 | 全部经统一路由，按前缀选引擎 |
| 标注开关 | 2D 托管 / 区划 / 3D 三维矢量统一可用 |
| 几何量算 | 数值正确（3857→4326），查询窗口与属性表同时可见 |
| 处理器注册 | 合并语义，不再互相覆盖 |
| 后端 / 配置 / 部署面 | **零改动** |

## 五、解决方案（架构图）

```mermaid
flowchart LR
    M["菜单命令"] --> R["dispatchLayerAction"]
    R --> E{"resolveActionEngine"}
    E -->|"cesium:"| C["cesium 处理器表"]
    E -->|"其余"| O["ol 处理器表"]
    O --> OD{"sourceType === district-boundary ?"}
    OD -->|"是"| DM["DistrictManager 自持状态"]
    OD -->|"否"| UL["useUserLayerActions"]
    C --> CL["cesiumLayers.setLabelVisible"]
```

四条硬规则（已写入 `Docs/Architecture/layer-action-dispatch.md`）：

1. 单层动作一律走 `dispatchLayerAction`，容器直调仅作兜底。
2. 引擎由 `resolveActionEngine` 判定，禁止硬编码。
3. 处理器表合并注册。
4. 图层类型差异下沉到处理器内部，不在 Home 层特判。

## 六、性能指标

未实测。标注切换为 O(1) 状态写入 + 一次样式重建；量算为 O(顶点数) 单次遍历，仅用户点击时执行。

## 七、测试方案

### Agent 已执行

| 项 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `vue-tsc --noEmit` | ✅ 0 错误 |
| 结构树门禁 | `CheckStructureTree.py` | ✅ 781/781（新增 `useLayerGeometryMeasure.ts` 已登记） |
| 配置登记门禁 | `CheckConfigRegistry.py` | ✅ 通过 |
| 领域依赖门禁 | `CheckDomainDeps.py` | ✅ 违规 0 |
| Vue 范式门禁 | `CheckVueParadigm.py` | ✅ 73 组件通过 |

> **未实机运行**：未在浏览器验证标注显隐与量算数值，不得视为「已测试通过」。

### 待用户实机验证

1. 导入面图层 → 右键「计算几何属性」→ **点击图上要素**，查询属性窗口应出现 `面积(平方米)` 等字段（这是本次核心修复点）。
2. 抽查数值：用已知面积的行政区，`面积(平方米)` 应与在线工具一致（球面口径，误差 < 0.1%）。
3. 同一图层在属性表查看：新列存在且与查询窗口数值一致。
4. 右键「开启标注」→ 名称出现在图上；再点「关闭标注」→ 文字消失、几何样式不变；**再点「开启标注」→ 必须能重新显示**（这是本次修复的重点回归项）。
5. 切到 3D，对三维矢量节点重复第 4 步（此前完全无效）。
6. 行政区图层重复第 4 步（应仍然有效，且不再依赖 Home 层特判）。

## 八、变更文件清单

| 文件 | 说明 |
|---|---|
| `common/layer-tree/actions/unifiedActionRouter.ts` | 合并注册 + `resolveActionEngine` |
| `cesium/composables/layers/useCesiumLayerAdapter.ts` | 三维标注处理器 |
| `ol/composables/useMapLayerAndRoutePipeline.ts` | 二维标注处理器（含区划分流） |
| `app/composables/useHomeTocAndAttributeActions.ts` | 标注走路由；五处 `engine` 改前缀解析 |
| `ol/stores/layer/layerHelpers.ts` | `LABEL_CAPABLE_GROUPS` / `isLabelGroupCapable` |
| `ol/stores/layer/layerTreeBuilder.ts` | 共用同一白名单 |
| `common/layer-tree/components/TOCTreeItem.ts` | 删除图层名门禁与无用导入 |
| `common/layer-tree/stores/useTOCStore.ts` | `upsertLayerMeta` 白名单补 `labelVisible` + 丢弃字段告警 |
| `ol/layer/feature/useLayerGeometryMeasure.ts` | 新增：投影→WGS-84 量算适配器 |
| `ol/layer/composables/useUserLayerActions.ts` | 量算双写（活要素 + 快照） |
| `Docs/Architecture/layer-action-dispatch.md` | 新增：分发架构唯一权威 |
| `Docs/Guide/frontend-structure.md` / `README.md` / `CHANGELOG.md` | 结构树与版本同步 |

## 九、遗留与风险

1. **并行会话**：`README.md` / `CHANGELOG.md` 在 11:33–11:34 被另一会话改写（V3.7.27 图标修复），本次在其之上叠加，版本号已顺延至 V3.7.28。提交前需复核。
2. `handleViewLayer` 仍直调容器，路由表无 `viewUserLayer`；三维无等价能力。
3. `handleDistrictLayerVisibility` / `handleDistrictLayerRemove` 仍在 Home 层特判，未按同一方向下沉。
4. `dispatchToEngineTree` 与 `dispatchLayerAction` 职责重叠，长期应收敛为一套。
5. `labelVisible` 仍多存储共存，靠写入方同步维持一致，未收敛为单一状态源。
6. 圆形要素面积为 64 边形近似 + 纬度余弦折算，非精确椭球解。
7. 本次改动未暂存，需用户自行 `git add`。
