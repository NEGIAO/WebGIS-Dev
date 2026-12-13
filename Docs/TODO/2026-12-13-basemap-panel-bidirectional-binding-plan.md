# 面板底图选择与地图引擎瓦片双向绑定方案

> 状态：🔵 实施中（代码已按方案 A 落地，待实机验收 · 见 V3.7.32）

- **提出日期**：2026-12-13
- **关联模块**：`common/data-import`（GeorefStudio / MapDownloader）、`common/map-adapter`、`ol/adapter`、`cesium/adapter`、`ol/components/MapContainer`、`cesium/components/CesiumContainer`
- **目标版本**：按本次用户归并指令并入根 README 的正式发布版本

---

## 一、需求

「AI 影像坐标重建」面板与「地图下载」面板中的**底图源下拉**，要与地图引擎实际请求的瓦片**双向绑定**：

1. **正向**：在面板中选择底图 → 地图立即切换到该底图（实时预览选择效果与瓦片可用性）；
2. **反向**：在地图上（图层树 / 三维控制台 / AI 对话）切换底图 → 两个面板的下拉同步跟随。

---

## 二、现状核查（读码结论）

### 2.1 三套并行的底图切换路径

| # | 入口 | 状态载体 | 实际效果 |
|---|---|---|---|
| a | 图层树 / `LayerControlPanel` | `MapContainer.selectedLayer`（组件局部 `ref`） | ✅ 生效：`useBasemapSelectionWatcher` 监听该 ref → `runLayerSwitch` 重建底图图层 |
| b | AI 对话命令 | `MapContainer.setBaseLayerActive()` / `CesiumContainer.setBasemapById()` | ✅ 生效：命令适配器直连容器方法 |
| c | `IMapEngineAdapter.setBasemap()` | 无 | ❌ **空桩**：只 `emit('basemap-change')`，不改地图 |

`OpenLayersAdapter.setBasemap()` 与 `CesiumAdapter.setBasemap()` 的实现均为：

```ts
async setBasemap(id: string): Promise<void> {
    if (this.onSetBasemapHook) await this.onSetBasemapHook(id);  // ← 永远为 undefined
    this.emit('basemap-change', { id });
}
```

而两个容器的构造处**都没有传 `onSetBasemap`**：

- `ol/components/MapContainer.ts:670` → `new OpenLayersAdapter({ getMap })`
- `cesium/components/CesiumContainer.ts:242` → `new CesiumAdapter({ ... })`

> **这是本次需求的核心阻塞点**：跨引擎契约已经设计好（`setBasemap` / `basemap-change` / `registerMapEngineAdapter`），但从未接线，面板即使调用也不会有任何效果。

### 2.2 两个面板的底图选择是纯本地状态

| 面板 | 状态 | 唯一用途 | 是否触达地图 |
|---|---|---|---|
| `GeorefStudio.ts` | `selectedPreset` | `resolvePresetSourceInfo()` 解析导出瓦片模板 | ❌ 否 |
| `MapDownloader.vue` | `selectedPreset` | 创建下载任务时的瓦片模板 | ❌ 否 |

两者的选项均来自 `listDownloadablePresets(layerConfigMap)`（`BASEMAP_OPTIONS` 的可下载子集），**id 与地图侧 `BASEMAP_OPTIONS` 同源**，因此 id 可直接互相映射。

### 2.3 域边界约束

面板位于 `domains/common/`，**禁止** `import` `ol/` 或 `cesium/`（门禁 `common->ol: 0`、`common->cesium: 0`）。因此绑定必须经 `common/map-adapter` 完成——该目录已为 `camera:flyTo` / `tool:activate` 提供了同构先例。

---

## 三、候选方案对比

| 方案 | 做法 | 优点 | 缺点 | 结论 |
|---|---|---|---|---|
| **A. 适配器 hook + 事件回灌** | 容器补 `onSetBasemap` 指向既有切换方法；面板经 `getActiveMapEngineAdapter().setBasemap()` 下发，订阅 `basemap-change` 回填；非适配器来源的切换由容器补 emit | 完全走既有契约；面板零引擎依赖；2D/3D 同一路径；改动面可控 | 需补 2 处外部切换的 emit + 幂等保护 | ✅ **采用** |
| B. 提升 `selectedLayer` 为 Pinia store | 面板直接读写 store，两引擎 watch 同一 ref | 双向"零成本" | `selectedLayer`（OL）与 `activeBasemap`（Cesium）语义不等价（Cesium 另有 URL 同步与 `custom` 分支）；改动触及底图 watcher、URL 同步与两引擎 bootstrap，回归面最大 | ❌ 风险过高 |
| C. 面板经 `domainPanelRegistry` 直连容器方法 | 注入 `setBasemap` loader | 无新契约 | 与既有 adapter 契约重复；`common` 面板仍要拿到引擎方法；不解决反向回灌 | ❌ 重复造轮子 |

---

## 四、选定方案（A）实现设计

```mermaid
flowchart TB
    subgraph 面板层["common/data-import（零引擎依赖）"]
        G["GeorefStudio<br/>selectedPreset"]
        D["MapDownloader<br/>selectedPreset"]
    end

    subgraph 契约层["common/map-adapter"]
        REG["getActiveMapEngineAdapter()"]
        EV["adapter.on('basemap-change')"]
    end

    subgraph 引擎层
        OLA["OpenLayersAdapter<br/>onSetBasemap?"]
        CEA["CesiumAdapter<br/>onSetBasemap?"]
        MC["MapContainer<br/>setBaseLayerActive()"]
        CC["CesiumContainer<br/>setBasemapById()"]
        SL[("selectedLayer ref")]
        AB[("activeBasemap ref")]
        W["useBasemapSelectionWatcher<br/>runLayerSwitch"]
    end

    G -->|"① setBasemap(id)"| REG
    D -->|"① setBasemap(id)"| REG
    REG --> OLA
    REG --> CEA
    OLA -->|"② onSetBasemap"| MC
    CEA -->|"② onSetBasemap"| CC
    MC --> SL
    CC --> AB
    SL --> W
    W -->|"③ 重建底图图层 / 新瓦片请求"| TILES["地图瓦片"]
    SL -.->|"④ 外部来源切换补 emit"| EV
    AB -.->|"④ 外部来源切换补 emit"| EV
    EV -->|"⑤ 回填（值相同则跳过）"| G
    EV -->|"⑤ 回填（值相同则跳过）"| D
```

### 4.1 引擎侧（3 处接线 + 1 个公共方法）

1. **`ol/adapter/OpenLayersAdapter.ts`**：新增 `notifyExternalBasemapChange(id)`，仅用于把「非适配器来源」的切换广播出去（内部即 `emit('basemap-change', { id })`）。
2. **`cesium/adapter/CesiumAdapter.ts`**：同上。
3. **`ol/components/MapContainer.ts`**：
   - 构造 adapter 时补 `onSetBasemap: (id) => this.setBaseLayerActive?.(id)`（箭头延迟求值，规避 adapter 构造早于 `setBaseLayerActive` 赋值 719 行的时序问题）；
   - `watch(this.selectedLayer)` 中调用 `olAdapter.notifyExternalBasemapChange(val)`。
4. **`cesium/components/CesiumContainer.ts`**：
   - 补 `onSetBasemap: (id) => this.setBasemapById?.(id)`；
   - `watch(layers.activeBasemap)` 中调用 `cesiumAdapter.notifyExternalBasemapChange(val)`。

> **幂等性天然成立**：`applyBasemapSelection()` 与 `setBasemapById()` 在「目标 id === 当前 id」时均提前返回，因此「面板 → 地图 → 回灌面板」不会形成请求风暴。

### 4.2 面板侧（2 个面板）

1. `onMounted` / `watch(activeEngineType)`：订阅当前适配器的 `basemap-change`，`onBeforeUnmount` 时 `off`；
2. `watch(selectedPreset)`：值变化且 `!== 'custom'` 时调用 `adapter.setBasemap(id)`；
3. 回灌处理器：仅当目标 id 存在于本面板预设清单时才写入，否则保留原值并给出一次性提示（避免下拉显示不存在的项）；
4. `custom` 项不参与绑定（无法映射为预设 id）。

### 4.3 语义边界（**不改变**的既有行为）

- **导出**：Georef 仍按面板 `selectedPreset` 经 `resolvePresetSourceInfo()` 解析瓦片模板抓瓦片，与地图当前底图无关；绑定只影响「用户看到的预览」。
- **下载任务**：同上，任务模板取面板选择。
- 因此「预览用 A、导出用 A」自洽；不存在「预览 A 却导出 B」的错位。

---

## 五、影响面与风险

| 风险 | 说明 | 缓解 |
|---|---|---|
| 回声循环 | 面板→地图→事件→面板→面板再 set | 两引擎切换方法均幂等提前返回；面板回灌前比较当前值 |
| 引擎切换后订阅失效 | 2D↔3D 切换会 `unregister` + 重新 `register` 适配器 | 订阅放在 `watch(activeEngineType)` 中重建 |
| 当前底图不在面板清单 | 无 token 的天地图、被 `listDownloadablePresets` 过滤的项 | 回灌时找不到项则保留原值 + 提示，不强行写入 |
| `custom` 自定义底图 | 无预设 id 语义 | 跳过绑定 |
| AI 对话切底图 | 走容器方法，不经适配器 | 由 `watch(selectedLayer/activeBasemap)` 补 emit 覆盖，统一回灌 |
| 导出语义误解 | 用户可能以为「导出的是地图上看到的」 | 面板已有「底图源」标签，行为一致，无需额外文案 |

**改动文件预估**：4 个引擎侧 + 2 个面板侧 + 1 份日志 + 版本三处 ≈ 7 个文件，跨 3 层（common / ol / cesium）。

---

## 六、验收标准

1. Georef 面板切换底图 → 2D 地图瓦片立即切换；切到 3D 后重复同样操作亦生效；
2. 下载面板切换底图 → 同上；
3. 在图层树 / 三维控制台 / AI 对话中切换底图 → 两个面板下拉同步跟随；
4. Network 面板观察：单次切换只产生一组新瓦片请求，无反复抖动；
5. 面板选择的底图与最终导出/下载所用瓦片模板一致；
6. `CheckDomainDeps.py` 仍为 `common->ol: 0` / `common->cesium: 0`；
7. `vue-tsc --noEmit` 0 错误，`CheckVueParadigm` / `CheckUiConventions` 通过。

---

## 七、待用户决策

| # | 决策点 | 建议 |
|---|---|---|
| 1 | 是否采用方案 A | 建议采用（唯一不破坏域边界且复用既有契约的路径） |
| 2 | 反向回灌是否包含「AI 对话切底图」 | 建议包含（统一由容器 watch 补 emit，避免第三种路径再次漏同步） |
| 3 | 关闭面板时是否恢复用户原底图 | 建议不恢复（用户是主动选择用于预览，恢复会造成"预览完就跳回去"的困惑） |

---

## 八、实施记录（V3.7.32 · 2026-12-13）

- **批准情况**：用户未回答上述选型问答但指示继续推进，按三项「建议」默认实施；若需改判（例如改为关闭即恢复底图），按下方差异点回退即可。
- **实际落地**：见 [`2026-12-13-basemap-panel-bidirectional-binding.md`](../LLM_record/26-12/2026-12-13/2026-12-13-basemap-panel-bidirectional-binding.md)。
- **与方案的差异（新增项）**：方案 §4.1 只规划了写入端 `onSetBasemap` 与反向广播，实施时发现面板打开会用自己的默认值覆盖地图底图，故**额外在契约上补了读取端 `getBasemap()`**，并在两个面板加 `basemapSyncArmed` 门控——「初始化只对齐、不下发」。
- **待验收**：见日志 §6「待用户实机验证」6 项。
