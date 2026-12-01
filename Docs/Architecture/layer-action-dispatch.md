# 图层动作分发与标注能力架构

> 本文是「TOC 图层动作如何到达引擎」与「标注能力如何裁决」的**唯一权威**。
> 相关代码：`common/layer-tree/actions/unifiedActionRouter.ts`、`common/layer-tree/engineTreePort.ts`、
> `ol/stores/layer/layerHelpers.ts`、`ol/composables/useMapLayerAndRoutePipeline.ts`。

---

## 一、为什么需要这份文档

图层树是**双引擎共用**的：同一棵树里既有 `cesium:` 前缀的三维节点，也有二维托管图层（`layer_*` / `district_*`）
与在线服务节点（`rsvc:`）。「点一个菜单项之后该由谁执行」这条链路历史上长出了**三套并行机制**，
彼此职责边界不清，导致同一能力在不同引擎/不同图层类型下表现不一致——标注开关就是最典型的受害者。

## 二、收敛前的三套机制（问题现状）

| 机制 | 入口 | 适用范围 | 缺陷 |
|---|---|---|---|
| A. 统一动作路由 | `dispatchLayerAction({ method, payload, engine })` | 显隐/透明度/移除/重命名/定位/CRS | 处理器表**覆盖注册**（后注册方静默丢掉先注册的方法）；调用方普遍硬编码 `engine: 'ol'` |
| B. 引擎树端口 | `dispatchToEngineTree(evt)` | **仅批量操作** | 单层动作完全不走这里，`cesiumTocActions` 里为单层动作写的处理器成为死代码 |
| C. 容器直调 | `mapContainerRef.value?.xxx()` | 标注、视图定位、导出… | 完全绕过前两套；三维节点被派给二维容器后静默失败 |

### 2.1 标注链路的具体断点

```mermaid
flowchart TD
    A["TOC 右键「开启/关闭标注」"] --> B["commandDispatcher<br/>toggle-layer-label-visibility"]
    B --> C["contextActionManager → emit"]
    C --> D["HomeView.handleToggleLayerLabelVisibility"]
    D -->|"收敛前：直调二维容器"| E["mapContainerRef<br/>setUserLayerLabelVisibility"]
    E --> F["findUserLayer 仅查 userDataLayers"]
    F -->|"cesium:xxx 不在其中"| G["静默失败（仅 console.warn）"]
    D -.->|"区划图层：Home 层特判"| H["setDistrictLabelVisibility"]
    style G fill:#5a1f1f,stroke:#a33,color:#fff
```

三处独立缺陷叠加：

1. **三维无处理器**：`useCesiumLayerAdapter` 注册的处理器表里没有 `setUserLayerLabelVisibility`，
   而 Home 层又只调二维容器 → 三维标注开关必然失效。
2. **区划靠 Home 层特判续命**：区划的文字烘焙在图层 style 函数里，没有独立 `labelLayer`，
   只能单独走 `DistrictManager`，形成第三条路径。
3. **能力裁决分散三处**：分组白名单在 `resolveLayerCapabilities`（`search|upload`）与
   `toLayerNode`（`search|upload|district`）各写一份；`TOCTreeItem` 又用 `isValidLabel(图层名)`
   做二次门禁——而标注文本实际来自**要素属性**，与图层名无关。同一规则三处维护，必然漂移。

### 2.2 状态分散

`labelVisible` 同时存在于：`userDataLayers` 记录、`cesiumLayers` 记录、`tocStore` 元数据、
TOC 节点快照、`DistrictManager` 内部 Map。任一处漏同步就出现「菜单文案与实际渲染不一致」。

## 三、目标架构（V3.7.21 收敛后）

```mermaid
flowchart LR
    subgraph 契约层["common/layer-tree（引擎无关）"]
        M["菜单命令<br/>TOC_MENU_COMMANDS"] --> R["unifiedActionRouter<br/>dispatchLayerAction"]
        R --> E{"resolveActionEngine<br/>按 id 前缀选引擎"}
    end
    E -->|"cesium:"| C["cesium 处理器表"]
    E -->|"其余"| O["ol 处理器表"]
    O --> OD{"sourceType ===<br/>district-boundary ?"}
    OD -->|"是"| DM["DistrictManager<br/>自持标注状态"]
    OD -->|"否"| UL["useUserLayerActions<br/>labelLayer 显隐 + 重建样式"]
    C --> CL["cesiumLayers<br/>setLabelVisible → adapter"]
    style 契约层 fill:#1b2b3a,stroke:#3d5a75,color:#fff
```

### 3.1 四条硬规则

1. **单层动作一律走 `dispatchLayerAction`**，不得直调容器；容器直调只允许作为「路由未注册」的兜底。
2. **引擎由 `resolveActionEngine(layerId)` 判定**，禁止调用方硬编码 `'ol'`。
3. **处理器表合并注册**（`registerEngineHandlers` 由覆盖改为合并），允许多个组合函数各补各的方法；
   卸载时 `unregisterEngineHandlers` 统一清理。
4. **图层类型差异下沉到处理器内部**，不在 Home 层按 `sourceType` 特判——Home 只负责「选引擎 + 兜底提示」。

### 3.2 标注能力裁决（单一入口）

```
isLabelGroupCapable(group)   ← 分组白名单（唯一常量 LABEL_CAPABLE_GROUPS）
        ∧
canToggleLabel(layer)        ← 图层级判据（WebGL 单层不支持、autoLabel 未关闭）
        =
actions.label                ← 唯一能力位
        ↓
TOCTreeItem.canToggleLabel   ← 只读能力位，不再二次校验图层名
```

## 四、本轮修复清单

| # | 缺陷 | 修复 |
|---|---|---|
| 1 | 三维标注开关无处理器 | Cesium 处理器表新增 `setUserLayerLabelVisibility` |
| 2 | 标注绕过统一路由 | Home 层改为 `dispatchLayerAction` + `resolveActionEngine`，容器直调降级为兜底 |
| 3 | 区划靠 Home 特判 | 区划差异下沉到 OL 处理器内部（按 `sourceType` 分流） |
| 4 | 处理器表覆盖注册 | `registerEngineHandlers` 改为合并 |
| 5 | 分组白名单两处维护 | 抽出 `LABEL_CAPABLE_GROUPS` + `isLabelGroupCapable` |
| 6 | 菜单用图层名做二次门禁 | 删除，只读能力位 |
| 7 | 显隐/透明度/重命名/定位/移除硬编码 `'ol'` | 统一改用 `resolveActionEngine` |

## 五、已知残留（后续可继续收敛）

1. `handleViewLayer` 仍直调 `mapContainerRef.viewUserLayer`，且路由表无 `viewUserLayer` 方法；
   三维侧暂无等价能力，补路由前需先补 Cesium 实现。
2. `handleDistrictLayerVisibility` / `handleDistrictLayerRemove` 仍在 Home 层按 `isDistrictLayer` 特判，
   与标注的收敛方向不一致，可按同样方式下沉。
3. `dispatchToEngineTree` 仍只服务批量操作，与 `dispatchLayerAction` 职责重叠；
   长期应收敛为一套（引擎端口更适合「引擎能力声明」，动作路由更适合「动作执行」）。
4. `labelVisible` 仍存在于多个存储，尚未收敛为单一状态源；当前靠「写入方同时同步」维持一致。

## 六、判据速查

| 场景 | 应走的路径 |
|---|---|
| 新增一个图层动作 | 在两端处理器表各注册方法 → 菜单命令 → `dispatchLayerAction` |
| 动作只对某引擎有意义 | 该引擎注册，另一引擎不注册（`dispatchLayerAction` 返回 false 由调用方提示） |
| 图层类型有特殊渲染 | 在该引擎处理器内部按 `sourceType` 分流，**不要**改 Home 层 |
| 判断能否标注 | `isLabelGroupCapable(group) && canToggleLabel(layer)`，勿新增第三处判据 |
