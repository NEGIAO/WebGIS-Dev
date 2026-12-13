# 2026-12-13 Cesium 图层点击同步编辑目标 + 双引擎编辑目标按 view 过滤

- 日期与时间：2026-12-13 22:00
- 归属版本：**V3.7.33**（本批并入既有版本，不顺延）
- 任务等级：L2（用户实机验收发现的两处 Bug 修复，涉及跨模块协同）

## 问题分析

### 核心症状

用户实机反馈两条：

1. **Cesium 侧点击 TOC 图层，样式页「编辑目标」不跟随**。2D 图层点名字已能跟随（V3.7.33 B3 已修），3D 图层点击完全无反应。
2. **2D / 3D 图层同时存在于 TOC 时，编辑目标枚举混乱**——下拉里混着两套引擎的图层，没有按「当前打开的视图」收敛。用户建议：从 URL `view=` 判断，`view=ol` 只枚举 2D，`view=cesium` 只枚举 3D；或者都枚举但点击即同步状态（简化操作）。

### 根本原因

**根因 A：Cesium 专属分发器吞掉 `layer-selected`。**

事件链：`TOCTreeItem.handlePrimaryClick` / `handleLabelClick`（V3.7.33 已补发）→ `emitAction('layer-selected', {layerId:'cesium:xxx'})` → `useTreeActionDispatcher.handleLayerTreeAction`。在该分发器里，顺序是：

```
if (dispatchToEngineTree(evt)) return;        // ← 第 188 行，Cesium 节点命中
...
if (type === 'layer-selected') emit('layer-selected', evt.layerId);  // ← 第 233 行，永远到不了
```

`dispatchToEngineTree` 遍历引擎端口 → Cesium port 的 `handleAction` → `handleCesiumLayerTreeAction`，其 switch 中 `case 'layer-selected': return true`（`cesiumTocActions.ts:173`）把事件判为「2D 专属能力、3D 无实现」直接吞掉。于是 `emit('layer-selected')` 不触发 → `HomeView.handleLayerSelected` 不执行 → `layerStore.setActiveTocLayer` 不写 → `activeTocLayerId` 不更新 → `TOCStyleTab` 的跟随 watch 拿不到新 id。

这与 B3（2D 点名字）是**两个不同的断点**：B3 在上游（点名字没发事件），本条在下游（3D 事件被引擎分发器吞掉）。

**根因 B：`editableLayers` 按整棵 layerTree 收集，未按当前引擎收敛。**

`useLayerStore.editableLayers` 用 `collectStyleEditableLayerNodes(layerTree.value)` 深度优先收集所有 `type==='layer' && actions?.style===true` 的节点。而 `layerTree` 同时拼装了 `cesiumGroup`（3D）与 `buildLayerTree(...)`（2D）。在 3D 模式下 Cesium 容器已注册端口、records 非空，于是三维分组与 2D 图层同树共存，下拉把 `[3D] xxx` 与普通 2D 图层一起列出，用户无法分辨「当前视图该枚举谁」。

用户已给出明确判据方向：用 URL `view=`（系统中权威状态是 `is3DMode`，由 `getCurrentMapView() === MAP_VIEW_CESIUM` 初始化，引擎切换时同步维护）。

### 受影响模块

- `domains/cesium/layers/toc-adapters/cesiumTocActions.ts`：3D 事件分发，`layer-selected` 需透传而非吞掉。
- `domains/ol/stores/useLayerStore.ts`：`editableLayers` 枚举口径 + 新增当前引擎状态。
- `app/composables/useHomeTocAndAttributeActions.ts`：持有 `layerStore` 与 `is3DMode`，负责把引擎状态同步进 store。
- `tests/layer-tree/`：回归测试。

### 候选方案对比

| 方案 | 做法 | 评价 |
|---|---|---|
| A（用户方案一） | 按 `view` 过滤：`view=ol` 只枚举 2D，`view=cesium` 只枚举 3D | 与「当前视图能编辑谁」语义一致，下拉干净；需引入当前引擎状态 |
| B（用户方案二） | 都枚举，点击即同步编辑目标 | 改动小，但用户仍看到混合列表，「没识别该枚举谁」的困惑未解 |
| C（A+B 组合） | 先修 3D 点击透传（B 的同步）+ 按引擎过滤枚举（A） | 两条反馈都解决，且点击同步本身是独立 bug 必须修 |

**选定 C**：用户明确说「cesium 侧不会点击同步」是 bug，必须修点击透传；枚举混乱用 `view` 过滤根治。二者互补不冲突。

### 关键设计决策

1. **3D 点击透传的最小改法**：把 `cesiumTocActions.ts` 的 `case 'layer-selected'` 从「吞掉列表」移除，落到 `default: return false`，交回通用分发器的 `emit('layer-selected')`。这样 Cesium 节点点击与 2D 走同一条 `HomeView.handleLayerSelected → setActiveTocLayer` 链，无需在 Cesium 域重写样式跟随逻辑（遵守「共用逻辑落 common」）。
   - 副作用核查：通用链上 `handleLayerSelected` 还会调 `mapContainerRef?.viewUserLayer(layerId)`（2D 容器方法）。对 Cesium id 它是无害的查询；真正需要的 3D flyTo 走 `view-layer` 右键动作，与本条无关。
2. **当前引擎状态放哪**：不放全局 store（项目无 engine store），而是复用 `useLayerStore`——它本就是统一图层管理 store，已持有 `cesiumGroup` 与 `layerTree`。新增 `styleEngine` ref（`'ol' | 'cesium'`），由 `useHomeTocAndAttributeActions` watch `is3DMode` 同步（初始化 + 切换都覆盖），来源即 URL `view=`。
3. **枚举过滤**：`editableLayers` 在收集后按 `styleEngine` 过滤——`cesium` 只留 `node.engine === 'cesium'`，`ol` 只留非 cesium 节点。保持 `collectStyleEditableLayerNodes` 纯函数口径不变（它只做结构收集），过滤是 store 层的视图语义。
4. **选中值回落**：切换引擎或 `syncLayers` 时，若 `selectedEditLayerId` 不在当前引擎的可编辑列表内，回落到列表首项或空串；`activeTocLayerId` 同理按当前引擎校验后再跟随，避免跨引擎残留 id。

### 变更前后数据流（Mermaid）

```mermaid
flowchart TD
    subgraph 点击链
        A["TOCTreeItem 点 layer 名字/行"] --> B["emitAction layer-selected"]
        B --> C["useTreeActionDispatcher"]
        C --> D{"dispatchToEngineTree"}
        D -->|"cesium: 前缀"| E["cesiumTocActions.handleAction"]
        E -->|"改前: return true 吞掉"| X["事件丢失 → 目标不跟随"]
        E -->|"改后: return false"| F["通用 emit layer-selected"]
        D -->|"2D 节点"| F
        F --> G["HomeView.handleLayerSelected"]
        G --> H["layerStore.setActiveTocLayer"]
        H --> I["activeTocLayerId"]
    end

    subgraph 枚举链
        J["URL view=ol|cesium"] --> K["is3DMode (HomeView)"]
        K -->|"watch 同步"| L["layerStore.styleEngine"]
        M["layerTree: cesiumGroup + 2D 图层"] --> N["collectStyleEditableLayerNodes"]
        N --> O["按 styleEngine 过滤"]
        L --> O
        O --> P["editableLayers（当前引擎）"]
        I --> Q["TOCStyleTab watch：activeTocLayerId 校验后跟随"]
        P --> Q
        Q --> R["selectedEditLayerId → 样式编辑器"]
    end
```

## 修改内容

1. `cesiumTocActions.ts`：`case 'layer-selected'` 从「吞掉列表」改为显式 `return false`，透传给通用分发器；`view-layer` 的 flyTo 语义不变。
2. `useLayerStore.ts`：新增 `styleEngine`（`'ol'|'cesium'`）状态与 `setStyleEngine`；`editableLayers` 在 `actions.style` 能力判据之后追加引擎判据（`cesium:` id 前缀）过滤；切换引擎时清掉不属于新口径的编辑目标与活动层。
3. `useHomeTocAndAttributeActions.ts`：`watch(is3DMode, ..., { immediate: true })` 把 URL `view=` 派生的引擎状态同步到 `layerStore.setStyleEngine`，覆盖首屏直开 3D 与运行中切换。
4. 新增 `tests/layer-tree/cesiumTocSelection.test.ts`（3 例：3D/2D 节点 `layer-selected` 透传、`view-layer` flyTo 回归）；扩展 `styleEditableTargets.test.ts`（2 例：双引擎枚举过滤、切换回落）。

## 修改原因

用户实机验收反馈两条：3D 图层点击不同步编辑目标、2D/3D 共存时下拉枚举混乱。两者都指向「编辑目标」的引擎口径缺失——事件链在 3D 侧被吞，列表在树层未按视图收敛。按用户明确建议以 URL `view=` 为判据统一修复。

## 影响范围

- 图层管理：TOC 单击事件分流的 Cesium 分支。
- 样式页签：编辑目标下拉的枚举口径与选中值回落。
- 不触及符号化编译、样式应用事务、KML 导出等下游——编辑目标 id 一旦正确写入，其余链路不变。

## 解决方案

选定候选方案 C（修点击透传 + 按引擎过滤枚举）。引擎状态的权威源是 `is3DMode`（由 URL `view=` 初始化），不新造第二份 URL 解析；store 只承载「样式页枚举口径」这一个消费视角，判据复用 `cesium:` 前缀，与动作分流、样式目标寻址同口径，避免漂移。切换引擎时主动回落选中值，杜绝跨引擎残留 ID 被写进样式补丁。

## 性能指标

未实测（事件分发与枚举过滤，无性能相关改动）。

## 测试方案

### Agent 已执行

- `npx vitest run tests/layer-tree/cesiumTocSelection.test.ts tests/layer-tree/styleEditableTargets.test.ts tests/layer-tree/b3FollowRepro.test.ts`：3 文件 12 例全过。
- `npm run typecheck`（vue-tsc --noEmit）：0 错误。
- `npm test`（全量 vitest）：45 文件 410/410 通过。
- 三门禁：`CheckStructureTree.py` / `CheckConfigRegistry.py` / `CheckUiConventions.py`，结果见交接块。

### 待用户实机验证

1. **3D 点击同步**：切到 3D 视图（`view=cesium`），点 TOC「三维数据」下任一矢量图层的名字 → 打开样式页，编辑目标应切到该 `[3D] xxx` 图层；换点另一 3D 图层，目标跟随。
2. **双引擎枚举收敛**：先上传一个 2D 图层再切到 3D 导入一个矢量；2D 视图下编辑目标下拉只有 2D 图层，3D 视图下只有 `[3D]` 图层，互不混列。
3. **首屏直开 3D**：地址栏带 `view=cesium` 直接打开，样式页编辑目标应一开始就是 3D 口径（不是空、也不是 2D 图层）。
4. **切换回落**：2D 视图选中某图层 → 切到 3D，编辑目标不应残留 2D 图层 id。
5. **2D 回归**：确认 B3（点 2D 图层名跟随）、A4（标注配方保留）未被破坏。

## 变更文件清单

- `frontend/src/domains/cesium/layers/toc-adapters/cesiumTocActions.ts`：`layer-selected` 透传，不再吞掉。
- `frontend/src/domains/ol/stores/useLayerStore.ts`：新增 `styleEngine` / `setStyleEngine`，`editableLayers` 按当前引擎过滤并回落选中值。
- `frontend/src/app/composables/useHomeTocAndAttributeActions.ts`：`watch(is3DMode)` 同步引擎口径到 store。
- `frontend/tests/layer-tree/cesiumTocSelection.test.ts`（新增）：Cesium 动作透传回归。
- `frontend/tests/layer-tree/styleEditableTargets.test.ts`（扩展）：双引擎枚举过滤与切换回落。
- `Docs/LLM_record/26-12/2026-12-13/2026-12-13-cesium-toc-select-and-engine-filtered-targets.md`（本文件，新增）。
- `Docs/Guide/CHANGELOG.md`、`Docs/Guide/frontend-structure.md`：登记（并入 V3.7.33）。

## 遗留与风险

- 编辑目标现在随视图引擎收敛：3D 视图下无法再选择 2D 图层作为编辑目标。这是用户诉求的直接结果（2D 图层样式编辑不会反映到三维场景），但若用户期望「跨引擎都能选」，需再确认口径。
- Cesium 节点点击现在会同时触发 `HomeView.handleLayerSelected` 内的 `mapContainerRef?.viewUserLayer(layerId)`（2D 容器查询）。2D 容器在 3D 视图下以 v-show 隐藏但仍在 DOM，该查询对 `cesium:` id 静默无匹配，无可见副作用；3D 定位仍走 `view-layer` 右键动作。
- 未执行任何 Git 写操作，改动均在工作区。
- URL 版本号 `?v=` 仍显示 3.7.33：热更新不重跑入口注入，硬刷新后同步——已在既往批次说明，非本次问题。
