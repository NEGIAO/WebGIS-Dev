# 面板底图与地图引擎瓦片双向绑定（V3.7.37）

> **版本归并**：按本次用户指令，本批工作统一纳入正式版本 V3.7.32；下文内部编号与阶段验证结果保留作过程记录，最终修复和验证见 [统一审查日志](2026-12-13-v3732-staged-review-and-consolidation.md)，正式版本以根 README 为准。

- **日期与时间**：2026-12-13 14:05
- **任务等级**：L3（跨模块架构 · 建立「当前底图」的跨引擎读写契约）
- **批准依据**：方案 [`2026-12-13-basemap-panel-bidirectional-binding-plan.md`](../../../TODO/2026-12-13-basemap-panel-bidirectional-binding-plan.md)。用户未回答选型问答但指示「继续推进」，故按方案推荐默认实施（方案 A · 关闭不恢复 · 含 AI 对话来源同步）。

---

## 一、问题分析

1. **核心症状**：「AI 影像坐标重建」与「地图下载」面板的底图源下拉与地图实际请求的瓦片无关——面板选什么都只影响导出/下载模板，地图不会跟着变，用户无法实时预览所选底图的瓦片效果。
2. **根本原因（读码确认）**：`IMapEngineAdapter.setBasemap()` 是**空桩**。两个适配器的实现都是「调用可选的 `onSetBasemap` 钩子 → emit `basemap-change`」，但：
   - `ol/components/MapContainer.ts` 构造 `new OpenLayersAdapter({ getMap })` —— 未传 `onSetBasemap`；
   - `cesium/components/CesiumContainer.ts` 构造 `new CesiumAdapter({ getViewer })` —— 同样未传。
   钩子恒为 `undefined`，故调用方只会收到一个事件，地图状态不变。
3. **结构性成因**：底图切换实际存在**三套并行路径**——
   - 图层树 / `LayerControlPanel` → `MapContainer.selectedLayer`（组件局部 `ref`）→ `useBasemapSelectionWatcher` → `runLayerSwitch`；
   - AI 对话 → `setBaseLayerActive()` / `setBasemapById()`（容器方法）；
   - 跨引擎适配器契约 → 空转。
   任何只接其中一条的做法都会留下「第三种路径不同步」。
4. **受影响模块**：`common/map-adapter`（契约）、`ol/adapter`、`cesium/adapter`、`ol/components/MapContainer`、`cesium/components/CesiumContainer`、`common/data-import/components/GeorefStudio`、`ol/components/MapDownloader`。

---

## 二、修改内容

1. **契约补两端**（`common/map-adapter/IMapEngineAdapter.ts`）
   - 新增 `getBasemap(): string`：读取当前激活底图预设 id，与 `setBasemap` 配对。
2. **两个适配器**（`ol/adapter/OpenLayersAdapter.ts`、`cesium/adapter/CesiumAdapter.ts`）
   - Options 增加可选 `getBasemap?: () => string`，构造函数接收；
   - 实现 `getBasemap()`（`try/catch` 兜底为空串，避免引擎未就绪时抛错打断面板初始化）；
   - 新增 `notifyExternalBasemapChange(id)`：仅供容器在「非适配器来源」切换后补发事件。
3. **两个容器**
   - `MapContainer.ts`：`onSetBasemap: async (id) => await this.setBaseLayerActive?.(id)`、`getBasemap: () => this.selectedLayer.value`；新增 `watch(this.selectedLayer)` → `olAdapter.notifyExternalBasemapChange(nextId)`，并在 `onUnmounted` 中 `stop()`。
   - `CesiumContainer.ts`：`onSetBasemap: async (id) => await this.setBasemapById?.(id)`、`getBasemap: () => String(this.activeBasemap?.value || '')`；新增 `watch(this.activeBasemap)` → `cesiumAdapter.notifyExternalBasemapChange(nextId)` 并在卸载时停止。
4. **两个面板**
   - `GeorefStudio.ts` / `MapDownloader.ts` 各新增：
     - `bindBasemapSync()`：订阅 `basemap-change`，回灌 `selectedPreset`（仅接受清单内 id）；`watch(() => getActiveMapEngineAdapter())` 在引擎切换后重订；
     - `pushBasemapToMap(id)`：面板选择 → `adapter.setBasemap(id)`，跳过 `custom` 与「已等于地图当前底图」的情况；
     - `basemapSyncArmed`：`onMounted` 内 `await nextTick()` 后才置 true，使初始化默认值只对齐不下发。
   - 两个面板的默认预设改为「优先取地图当前底图（若在清单内），否则取首个可下载项」。
5. **回归单测**（`tests/basemap/basemapAdapterBinding.test.ts`，10 例）：两引擎 × {钩子必调且广播 / 无钩子不抛错 / 反向广播不回灌钩子 / `getBasemap` 正常 / `getBasemap` 异常兜底}。

---

## 三、修改原因与影响范围

- **原因**：让「选底图」这件事只有一处语义——面板与地图共享同一个当前底图，用户可在导出/下载前直接看到瓦片效果与可用性，避免「导出来才发现底图没瓦片」。
- **影响范围**：仅底图选择链路与两个业务面板的下拉；不触及瓦片代理、鉴权、配额、URL 参数格式与导出/下载的模板解析逻辑。
- **语义边界（刻意保持不变）**：绑定只决定「看什么」，导出/下载仍按面板 `selectedPreset` 解析模板，因此不存在「预览 A 却导出 B」的错位。

---

## 四、解决方案与数据流向

**选型对比**（详见方案文档 §3）：

| 方案 | 结论 |
|---|---|
| A. 适配器 hook + 事件回灌 | ✅ 采用：复用既有契约，面板零引擎依赖，2D/3D 同一路径 |
| B. 提升 `selectedLayer` 为 Pinia store | ❌ `selectedLayer`（OL）与 `activeBasemap`（Cesium）语义不等价，改动触及 watcher/URL 同步/bootstrap，回归面最大 |
| C. 面板经 `domainPanelRegistry` 直连容器 | ❌ 与既有契约重复，且解决不了反向回灌 |

```mermaid
flowchart TB
    subgraph 面板层["common/data-import（零引擎依赖）"]
        G["GeorefStudio<br/>selectedPreset"]
        D["MapDownloader<br/>selectedPreset"]
    end
    subgraph 契约层["common/map-adapter"]
        REG["getActiveMapEngineAdapter()"]
        GET["getBasemap()"]
        EVT["on('basemap-change')"]
    end
    subgraph 引擎层
        OLA["OpenLayersAdapter"]
        CEA["CesiumAdapter"]
        MC["MapContainer<br/>setBaseLayerActive()"]
        CC["CesiumContainer<br/>setBasemapById()"]
        SL[("selectedLayer")]
        AB[("activeBasemap")]
        W["useBasemapSelectionWatcher"]
    end
    G -->|"① 用户选择 setBasemap(id)"| REG
    D -->|"① 用户选择 setBasemap(id)"| REG
    REG --> OLA
    REG --> CEA
    OLA -->|"② onSetBasemap"| MC
    CEA -->|"② onSetBasemap"| CC
    MC --> SL
    CC --> AB
    SL --> W
    W -->|"③ 重建底图图层"| TILES["地图瓦片"]
    SL -.->|"④ 外部来源切换补广播"| EVT
    AB -.->|"④ 外部来源切换补广播"| EVT
    EVT -->|"⑤ 回灌（同值跳过）"| G
    EVT -->|"⑤ 回灌（同值跳过）"| D
    GET -.->|"⑥ 初始化对齐，避免默认值反向下发"| G
    GET -.->|"⑥ 初始化对齐"| D
```

**防回声三重保险**：① 两个引擎的切换方法在「目标 id === 当前 id」时提前返回；② 面板回灌前比较当前值；③ 下发前比较 `adapter.getBasemap()`。

---

## 五、性能指标

未实测（切换本身不新增请求；面板下发前有同值短路，且引擎侧幂等，理论上不产生额外瓦片请求。实机可在 Network 面板核对单次切换只出现一组新瓦片）。

---

## 六、测试方案

### Agent 已执行

| 检查 | 命令 | 结果 |
|---|---|---|
| 前端类型 | `cd frontend; npx vue-tsc --noEmit` | 0 错误（exit 0） |
| 改动文件 ESLint | `npx eslint <7 文件 + 1 测试> --max-warnings=0` | exit 0 |
| 契约单测 | `npx vitest run tests/basemap/basemapAdapterBinding.test.ts` | 10 passed |
| 前端全量单测 | `npx vitest run` | 24 files / 187 passed |
| 生产构建 | `npm run build` | 成功（16.35s） |
| 域依赖门禁 | `python Scripts/CheckDomainDeps.py` | `common->ol: 0` / `common->cesium: 0` / TOTAL 0 |
| 结构树 / 文档 / UI / 版本门禁 | 见收尾核对 | 全绿 |

### 待用户实机验证

1. 打开「AI 影像坐标重建」第 1 步：确认下拉默认值等于当前地图底图（而非固定的首个预设）。
2. 在面板切换底图 → 地图瓦片应立即切换；观察 Network 只有一组新瓦片请求，无反复抖动。
3. 在图层树切换底图 → 面板下拉应同步跟随；打开「地图下载」面板重复同样验证。
4. 切到 3D 引擎后重复 2、3（验证适配器重订生效）。
5. 面板选「自定义 URL」项：不应触发地图切换。
6. 选中某底图后直接导出 PNG / 建下载任务，核对所用瓦片模板与面板选择一致。

---

## 七、变更文件清单

- `frontend/src/domains/common/map-adapter/IMapEngineAdapter.ts`：新增 `getBasemap()` 契约与说明。
- `frontend/src/domains/ol/adapter/OpenLayersAdapter.ts`：`getBasemap` 选项/实现、`notifyExternalBasemapChange`。
- `frontend/src/domains/cesium/adapter/CesiumAdapter.ts`：同上（三维侧）。
- `frontend/src/domains/ol/components/MapContainer.ts`：接 `onSetBasemap` / `getBasemap`，新增 `selectedLayer` 反向广播 watch。
- `frontend/src/domains/cesium/components/CesiumContainer.ts`：接 `onSetBasemap` / `getBasemap`，新增 `activeBasemap` 反向广播 watch。
- `frontend/src/domains/common/data-import/components/GeorefStudio.ts`：双向绑定、初始化对齐、`basemapSyncArmed` 门控。
- `frontend/src/domains/ol/components/MapDownloader.ts`：同上（下载面板）。
- `frontend/tests/basemap/basemapAdapterBinding.test.ts`：**新增** 10 例契约回归。
- `Docs/TODO/2026-12-13-basemap-panel-bidirectional-binding-plan.md`：方案状态更新为实施中。
- `Docs/Guide/CHANGELOG.md`、`README.md`、本日志：版本 V3.7.37 收口。

---

## 八、遗留与风险

1. **单次切换会产生两条同 id 的 `basemap-change`**：一条来自容器 watch（状态变化），一条来自 `setBasemap` 自身 emit。当前唯一订阅方是两个面板，均在同值短路，故无副作用；若后续新增订阅方（如埋点）需注意去重。
2. **面板与地图仍可能短暂不一致**：若地图当前底图不在面板清单内（无 token 的天地图、被 `listDownloadablePresets` 过滤的项），面板会退回首个可下载项且不下发，此时两者显示不同——这是刻意取舍（避免打开面板就换掉用户底图）。
3. **URL 参数联动未纳入**：面板切换最终经容器方法生效，其内部会同步 URL；但反向「URL 直改 → 面板」依赖容器的 `selectedLayer` watch，未单独验证带 `?layer=` 的深链场景，需实机确认。
4. 方案文档中的「关闭面板不恢复底图」按推荐执行，若用户后续希望恢复，需在面板 `onMounted` 记录快照并在 `onBeforeUnmount` 还原。
