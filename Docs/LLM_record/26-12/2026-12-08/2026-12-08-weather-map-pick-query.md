# 天气看板：adcode 查询改为地图交互式取点查询

> **版本归并说明**：本日志所属改动与同批其余迭代（内部号 V3.7.24–V3.7.31 共 8 个）一并归并为唯一版本 **V3.7.24**，详见 [CHANGELOG](../../../Guide/CHANGELOG.md)。日志内容按当时实施过程记录，不回溯改写；文中出现的 V3.7.25–V3.7.31 均为归并前的内部迭代号。

- **日期与时间**：2026-12-08 16:05
- **任务等级**：L2
- **版本**：V3.7.28（顺延：并行会话的路线规划重构已占 V3.7.27）

---

## 一、问题分析

### 1.1 核心症状

天气看板的查询区目前是「文本输入 adcode → 点查询」。用户不知道 adcode 是什么、也记不住 6 位行政区划码，输入门槛高，且与地图本身没有任何交互——看板挂在侧栏，地图就在旁边，却必须靠手打编码才能换城市。

用户诉求：**把「按 adcode 查询」改为鼠标点击地图地理位置、调用相关 API 的交互式查询**。

### 1.2 根本原因（勘察结论）

这不是「缺功能」，而是**链路两端都已存在、中间断线**：

| 环节 | 现状 | 位置 |
|---|---|---|
| OL 抛出点击经纬度 | ✅ 已存在 | `domains/ol/composables/useMapEventHandlers.ts:212` `emit('map-click', {lon, lat, source})` |
| HomeView 监听 | ❌ **无消费者** | `app/HomeView.vue` 未绑定 `@map-click` |
| 天气侧接收经纬度 | ✅ 已存在 | `useWeatherData.ts:506-513` `watch(() => weatherStore.mapPointTrigger?.timestamp)` → `resolveAdcodeByLonLat` |
| store 写入方法 | ✅ 已存在但**全项目零调用** | `useWeatherStore.ts:46` `setMapPointTrigger` |
| 逆地理编码 → adcode | ✅ 已存在 | `resolveAdcodeByLonLat` → `apiReverseGeocodeWithFallback`（高德优先 + 天地图兜底） |
| adcode → 天气 | ✅ 已存在 | `weatherStore.setAdcode` → `watch(currentAdcode)` → `loadWeatherByAdcode`（base + all 双请求） |

即：**只缺「谁在什么时候把地图点击喂给 store」这一段接线**，以及交互态 UI。

另有一条已通但语义不符的旁路：`useHomePanels.handleLocationChange` 在「坐标跳转 / 彩蛋」时会调 `setMapPointTrigger`——这说明生产者位置本来就该在 HomeView 层，但触发源不是用户主动点击地图。

### 1.3 受影响模块

- `domains/ol/`：取点通道 + 标记图层（新增）
- `domains/common/weather/`：查询区改版 + 取点交互态
- `app/`：HomeView 传递取点能力到侧栏
- `locales/`：新增 i18n 键

### 1.4 关键约束（影响方案选型）

1. **天气看板打开时强制 2D**：`useHomePanels.toggleWeatherBoardMode()` 里 `is3DMode.value = false` + `replaceMapView(MAP_VIEW_OL)`。→ **只需接 OL，无需动 Cesium**。
2. **点击冲突**：`singleclick` 现有职责链为「公交选点 → 逆地理编码选点 → 抛 `map-click` → 罗盘让路 → 要素属性查询 → 栅格点查」。取点模式必须**优先消费并 return**，否则点一次会同时弹属性面板。
3. **取点模式必须显式进入**：常驻监听会污染全局地图点击（属性查询、罗盘宫位点击都受影响）。
4. **标记点不进 TOC**：参照 `busPickSource` 先例（专用 VectorLayer，公交选点不进图层树），天气取点标记属临时交互产物。
5. **强制规范 §2.1**：禁止任何 Git 写操作。

---

## 二、方案对比

### 2.1 取点通道的实现位置

| 方案 | 说明 | 评价 |
|---|---|---|
| **A. 复用 `pendingXxxRef` Promise 选点范式** | 在 `useMapInteractionPickers` 新增 `pendingWeatherPickRef` + `startWeatherPointPick()`，`singleclick` 中优先消费；天气面板通过 HomeView → SidePanel prop 调 `mapContainerRef.startWeatherPointPick()` | ✅ **选定**。与公交/逆地理编码选点完全同构，Promise 语义天然支持「点一次即结束」；不污染全局点击（未进入取点态时零影响）；改动集中在已有文件，无新增架构 |
| B. store 全局开关 + `map-click` 监听 | HomeView 监听 `@map-click`，判断 store 里的取点模式开关后转发 | ❌ `singleclick` 已先抛 `map-click` 再做属性查询，无法阻止后续链路 → 需额外门控，反而更绕 |
| C. 新建独立 composable + 事件总线 | 独立文件承载取点状态机 | ❌ 与既有 picker 范式重复，且要新增跨域事件通道 |

### 2.2 标记点

| 方案 | 说明 | 评价 |
|---|---|---|
| **A. 专用 VectorLayer** | `weatherPickSource` + 独立 layer，样式为品牌色定位点 | ✅ **选定**。与 `busPickLayer` 同构，一次点击替换旧标记 |
| B. 复用 `busPickSource` | 往公交选点图层塞点 | ❌ 语义混淆，样式按 `busPickType` 分支，会与公交选点互相清除 |

### 2.3 查询区形态

用户明确选择：**移除 adcode 输入，只留「地图选点 + 城市名」**。adcode 仍由逆地理编码自动解析后回填显示（`currentAdcode` 展示位保留），只是不再提供手动输入框。

---

## 三、选定方案与理由

**方案**：A（Promise 选点范式）+ A（专用标记图层）+ 查询区两段式。

理由：
1. 改动全部落在既有范式内，无新架构；
2. 取点态是显式的，未进入时对全局点击零影响；
3. 数据链路（逆地理编码 → adcode → 双接口天气）**零改动**，仅新增生产者；
4. 3D 无需处理（看板强制 2D）。

### 3.1 变更前后模块关系

```mermaid
flowchart TB
    subgraph BEFORE["变更前：链路两端存在、中间断线"]
        B1["OL singleclick<br/>emit map-click"] -.->|"无消费者"| B2["weatherStore<br/>setMapPointTrigger<br/>（零调用）"]
        B2 -.-> B3["useWeatherData<br/>watch mapPointTrigger"]
        B4["用户手输 6 位 adcode"] --> B5["applyAdcodeQuery"]
        B5 --> B6["loadWeatherByAdcode"]
        B3 --> B6
    end

    subgraph AFTER["变更后：补上生产者 + 交互态"]
        A1["天气面板<br/>「地图选点」按钮"] -->|"startWeatherPointPick()"| A2["HomeView → SidePanel<br/>prop 透传"]
        A2 --> A3["MapContainer<br/>pendingWeatherPickRef"]
        A3 -->|"singleclick 优先消费<br/>return 阻断属性查询"| A4["weatherPickSource<br/>打标记"]
        A4 -->|"resolve {lng,lat}"| A5["weatherStore<br/>setMapPointTrigger"]
        A5 --> A6["resolveAdcodeByLonLat<br/>逆地理编码"]
        A6 -->|"adcode"| A7["weatherStore.setAdcode"]
        A7 -->|"watch"| A8["loadWeatherByAdcode<br/>base + all"]
    end
```

### 3.2 singleclick 职责链变更

```mermaid
sequenceDiagram
    participant U as 用户
    participant SC as OL singleclick
    participant PK as pendingWeatherPickRef
    participant SRC as weatherPickSource
    participant WS as weatherStore
    participant WD as useWeatherData

    U->>SC: 点击地图（取点态）
    SC->>PK: 检查待处理取点
    PK-->>SC: 命中
    SC->>SRC: clear + addFeature（替换旧标记）
    SC->>PK: resolve({lng, lat}) + 置空
    SC-->>U: return（阻断属性查询/栅格点查）
    PK->>WS: setMapPointTrigger({lon, lat})
    WS->>WD: watch timestamp 触发
    WD->>WD: resolveAdcodeByLonLat（逆地理编码）
    WD->>WS: setAdcode(adcode)
    WS->>WD: watch currentAdcode
    WD->>WD: loadWeatherByAdcode（base + all）
```

未进入取点态时，`pendingWeatherPickRef` 为 null，`singleclick` 行为与变更前完全一致。

---

## 四、修改内容

### 4.1 OL 侧：取点通道

**`domains/ol/composables/useMapInteractionPickers.ts`**
- 新增 `pendingWeatherPickRef` + `startWeatherPointPick()` / `cancelWeatherPointPick()`。
- 三条选点通道**互斥**：后启动者 reject 先启动者（公交 / 逆地理编码 / 天气），避免一次点击被多方消费。
- `disposeAll()` 增补天气取点清理。

**`domains/ol/composables/useMapEventHandlers.ts`**
- `singleclick` 职责链在「逆地理编码选点」之后插入天气取点分支：命中即 `clear()` 旧标记 → `addFeature()` 新标记 → `resolve({lng,lat})` → 置空 → **`return`**（阻断要素属性查询与栅格点查）。
- 未进入取点态时 `pendingWeatherPickRef` 为 null，行为与变更前**完全一致**。

**`domains/ol/composables/useMapBootstrap.ts` + `domains/ol/constants/mapStyles.ts`**
- 新增 `weatherPickSource`（VectorSource）与独立 `VectorLayer`，`zIndex = Z_BAND.DATA + 320`（高于 `BUS_PICK`）。
- 新增 `styles.weatherPick`：品牌蓝 `#0ea5e9` 圆点 + 白色描边（与公交起终点绿/红区分）。
- 图层加入 `mapInstance` 的 `layers` 数组，**不进图层树 TOC**（临时交互产物，与 `busPickLayer` 同构）。

**`domains/ol/components/MapContainer.ts`**
- 创建 `weatherPickSource`，注入 picker / eventHandlers / bootstrap。
- `defineExpose` 新增 `startWeatherPointPick` / `cancelWeatherPointPick` / `clearWeatherPickMarker`。

### 4.2 桥接层

**`app/composables/useHomeLayerAndMapRouting.ts`** — 新增三个桥接函数；`startWeatherPointPick` 在 `is3DMode` 下**显式 reject**（天气看板恒为 2D，避免面板停在「等待点击」永远无响应）。

**`app/HomeView.ts` / `app/HomeView.vue` / `domains/common/shell/SidePanel.ts` / `SidePanel.vue`** — prop 逐层透传至 `WeatherChartPanel`。

### 4.3 天气侧：查询区与交互态

**`domains/common/weather/components/WeatherChartPanel.ts`**
- `propDefine` 新增三个函数 prop；`queryMode` 由 `'adcode' | 'city'` 改为 `'pick' | 'city'`（默认 `'pick'`）。
- 新增 `startMapPick` / `cancelMapPick`（箭头函数属性——setupState 代理只识别自有属性，原型方法在模板中取到 undefined）。
- `onBeforeUnmount` 强制取消取点并清除标记。
- 移除 `adcodeInput` / `applyAdcodeQuery` / `submitQuery` 的面板侧引用。

**`WeatherChartPanel.vue`** — 查询区移除 adcode 输入框，改为「地图选点 / 城市名称」分段 + 三态提示条（空闲 / 等待点击 / 解析中）+ 「取点 / 取消」按钮；新增 `.wx-pick-hint` 系列样式（弱底 + 等待态品牌描边）；`@media (pointer: coarse)` 补 40px 触屏档。

**`domains/common/weather/composables/useWeatherData.ts`**
- 新增 `isResolvingLocation` ref（逆地理编码是异步的，期间既无天气数据也无 `isBusy`，面板需独立判据）。
- `resolveAdcodeByLonLat` 增加 `options.notify` 并改为返回 `Promise<boolean>`；watch 中按 `source === 'weather-map-pick'` 决定是否提示失败。

### 4.4 i18n

新增 7 键：`queryPick` / `pickIdle` / `pickWaiting` / `pickResolving` / `pickStart` / `pickCancel` / `pickUnavailable` / `pickResolveFailed`（实为 8 键），中英同步。
移除已无引用的 `queryAdcode` / `adcodePlaceholder`（本次移除 adcode 输入的直接后果，属任务范围内）。

---

## 五、修改原因

1. **输入门槛**：6 位行政区划码不是用户能记住或直觉理解的信息，手打 adcode 是「把系统内部标识暴露给用户」。
2. **空间语义缺失**：天气看板挂在侧栏、地图就在旁边，却与地图零交互。
3. **链路已具备**：逆地理编码（高德优先 + 天地图兜底）、adcode → 天气双请求、`mapPointTrigger` watch 全部现成，只缺生产者。

---

## 六、影响范围

| 模块 | 影响 |
|---|---|
| OL `singleclick` | **仅在取点态**新增一条优先分支；未进入取点态时行为零变化 |
| 地图图层 | 新增 1 个专用 VectorLayer（不进 TOC、不参与图层树/属性表） |
| 天气数据链路 | **零改动**（`loadWeatherByAdcode` / `apiWeather` / 图表渲染均未触碰） |
| 选点通道互斥 | 天气取点启动时会 reject 进行中的公交/逆地理编码选点（反之亦然）——属预期行为 |
| 3D | 无影响（看板强制 2D；3D 下调用直接 reject） |
| 鉴权 / 底图 / 数据库 / URL 参数 | 无影响 |

---

## 七、解决方案

见 §二、§三。实施步骤：分析 → 文档先行（本文件 §一–§三）→ OL 取点通道 → 桥接层 → 天气面板改版 → 门禁 → 版本号与 CHANGELOG。

---

## 八、性能指标

未实测。本次为交互链路接线，无渲染热路径改动；新增图层为单个 Point 要素，渲染开销可忽略。

---

## 九、测试方案

### Agent 已执行

| 项 | 结果 |
|---|---|
| `npx vue-tsc --noEmit` | ✅ 0 报错（修复了 2 处：构造函数重复声明 `t`、`startWeatherPointPick` 返回类型 `Promise<unknown>`） |
| `python Scripts/CheckStructureTree.py` | ✅ 文档条目 791 · 磁盘文件 791 · 漏登记 0 · 幽灵条目 0 |
| `python Scripts/CheckConfigRegistry.py` | ✅ 配置登记门禁全部通过（catalog 162 key · 前端 VITE_ 13 个） |
| `python Scripts/CheckUiConventions.py` | ⚠️ **未通过，但失败项与本次改动无关**（详见 §十一） |
| 离线预览核验（430px） | ✅ 四态提示条宽度 334px、文字 `scrollWidth <= clientWidth`（无截断）、按钮靠右、B 态品牌描边清晰 |
| 平台红线自查 | ✅ 仅改 `frontend/src` 与 `Docs/`；未触碰后端 / 部署面 |

### 待用户实机验证

1. 打开天气看板 → 查询区应显示「地图选点 / 城市名称」两段，默认停在「地图选点」。
2. 点「取点」→ 提示条变为「请在地图上点击要查询的位置」并出现品牌色描边 + 「取消」按钮。
3. 点击地图任意位置 → 该处出现蓝色定位点，面板自动刷新为该地天气（省市区 + adcode 应同步更新）。
4. 取点态下点击要素 → **不应**弹出属性查询面板（点击被天气通道消费）。
5. 取点态下点「取消」→ 提示条回到空闲态，地图点击恢复原有属性查询行为。
6. 连续两次取点 → 旧标记被替换，地图上始终只有 1 个标记。
7. 点击无有效行政区划的位置（如境外 / 海域）→ 应提示「该位置未解析出有效行政区划，请换个位置再试」。
8. 切换到「城市名称」分段 → 输入城市名解析应与变更前一致。
9. 天气看板打开期间取点态未结束时关闭面板 → 地图点击不应被天气通道吞掉。

---

## 十、变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/ol/composables/useMapInteractionPickers.ts` | 新增天气取点通道 + 三通道互斥 + 销毁清理 |
| `frontend/src/domains/ol/composables/useMapEventHandlers.ts` | `singleclick` 插入天气取点优先分支（命中即 return） |
| `frontend/src/domains/ol/composables/useMapBootstrap.ts` | 新增 `weatherPickSource` / `weatherPickLayer` / `Z_INDEX.WEATHER_PICK` |
| `frontend/src/domains/ol/constants/mapStyles.ts` | 新增 `styles.weatherPick` |
| `frontend/src/domains/ol/components/MapContainer.ts` | 创建 source、注入三处、暴露三个能力 |
| `frontend/src/app/composables/useHomeLayerAndMapRouting.ts` | 三个桥接函数（3D 下显式拒绝） |
| `frontend/src/app/HomeView.ts` | 声明并赋值三个桥接方法 |
| `frontend/src/app/HomeView.vue` | SidePanel 透传三个 prop |
| `frontend/src/domains/common/shell/SidePanel.ts` | propDefine + getter 三个 prop |
| `frontend/src/domains/common/shell/SidePanel.vue` | 透传至 WeatherChartPanel |
| `frontend/src/domains/common/weather/components/WeatherChartPanel.ts` | 三个函数 prop、`queryMode` 改两段、取点/取消逻辑、卸载清理 |
| `frontend/src/domains/common/weather/components/WeatherChartPanel.vue` | 查询区改版 + 三态提示条 + 样式 + 触屏档 |
| `frontend/src/domains/common/weather/composables/useWeatherData.ts` | `isResolvingLocation` + `notify` 选项 + 返回布尔 |
| `frontend/src/locales/zh-CN/misc.ts` | 新增 8 键，移除 2 键 |
| `frontend/src/locales/en-US/misc.ts` | 同上（英文） |
| `README.md` | 三处版本号 → V3.7.28 |
| `Docs/Guide/CHANGELOG.md` | 追加 V3.7.28 条目 |
| `Docs/LLM_record/26-12/2026-12-08/2026-12-08-weather-map-pick-query.md` | 本日志 |

---

## 十一、遗留与风险

1. **UI 门禁未通过，但与本次改动无关**：`z-index` 数字魔数 90 → 91（+1），定位到 `domains/ol/routing/components/RoutePlannerPanel.vue` 的 `.pp-marker { z-index: 1 }`，属**并行会话**正在进行的路线规划重构（其日志 `2026-12-08-route-planner-ui-refactor.md` 尚未提交）。已核验：本次改动的 12 个源文件 `git diff` 中 `z-index` 新增行数为 **0**。按 §2.5「禁止越权扩大范围」未修改该文件，**待并行会话自行收紧基线**。
2. **标记点不进 TOC**：按 `busPickLayer` 先例处理为临时交互产物。若后续需要图层树可管理（如「清除所有取点标记」入口），需走 §3「数据源注册前置」补注册。
3. **3D 不支持取点**：天气看板强制 2D，故未实现 Cesium 侧取点。若未来允许 3D 下打开天气看板，需在 `useCesiumSceneFacade` 补一条 LEFT_CLICK 通道。
4. **境外 / 海域无 adcode**：逆地理编码不返回有效 adcode 时仅提示，不做降级（天气 API 本身按 adcode 查询，无坐标查询能力）。
5. **`useWeatherData.applyAdcodeQuery` / `adcodeInput` 保留未删**：面板侧已无引用，但数据层内部 `applyAdcodeFromLocationContext` 仍写 `adcodeInput`，且属既有公开方法，按 §2.4 未清理。
6. **移动端未真机验证**：已写 `@media (pointer: coarse)` 40px 触屏档，但未在真机复验取点交互。
