# 2026-12-01 修复行政区图层标注开关失效与五级取景尺度（V3.7.25）

- **日期与时间**：2026-12-01 11:30
- **任务等级**：L2（常规）

## 一、问题分析

### 1.1 核心症状

| # | 症状 | 观察 |
|:--:|---|---|
| 1 | 行政区图层 TOC「标注」开关无效 | 点「关闭标注」后区划名称文字仍然显示；同时区划专用青色描边被替换为通用默认样式 |
| 2 | 五级取景尺度不分层 | 乡镇、村加载后视觉尺度仍接近县级，五级之间无明确梯度 |

### 1.2 根本原因（症状 1：标注开关）

行政区图层的标注**没有独立 `labelLayer`**——区划名称文字与几何在 `DistrictManager.createLayerForDistrict` 的同一个 `style` 函数内生成，且该函数**无条件**返回 `textStyle`。而 TOC 标注开关走的是通用托管图层通道，两套机制对不上：

```mermaid
flowchart TD
    A["TOC 菜单点击「关闭标注」"] --> B["commandDispatcher<br/>TOC_MENU_COMMANDS.LABEL"]
    B --> C["handleToggleLayerLabelVisibility"]
    C --> D["MapContainer.setUserLayerLabelVisibility"]
    D --> E["useUserLayerActions<br/>findUserLayer(layerId)"]
    E --> F{"命中 userDataLayers？"}
    F -->|"命中（pushLayerMeta 已写入）"| G["target.labelLayer ?"]
    G -->|"undefined<br/>区划无独立标注层"| H["applyManagedLayerStyle(target)"]
    H --> I["layer.setStyle(<br/>buildManagedLayerStyle(target))"]
    I --> J["用 styleConfig/defaultStyleTemplate<br/>整体覆盖区划专用 style"]
    J --> K["结果：文字仍显示（新样式无条件带标注）<br/>青色描边丢失、逐要素名称退化为图层名"]
```

逐环节事实（均已读码确认）：

1. **菜单项是显示的**：`toDistrictLayerNode` 以 `group='district'` 调用 `toLayerNode`，其 `actions.label` 判定为
   `capabilities.label !== false && (group === 'search' | 'upload' | 'district') && canToggleLabel(layer)` → `true`。
2. **菜单文案恒为「开启标注」**：`isLabelVisible` 取 `node.labelVisible === true`，而 `toDistrictLayerNode` 构造的 layer 对象**未包含 `labelVisible` 字段** → 恒 `false`，与实际（默认已显示名称）相反。
3. **点击后找不到专用通道**：`findUserLayer` 能命中（`pushLayerMeta` 已把区划记录写入 `userDataLayers`，`autoLabel: true`、`labelVisible: true`），但 `target.labelLayer` 为 `undefined`，跳过标注层分支。
4. **落到整体覆盖样式的分支**：`applyManagedLayerStyle` 因无 `labelLayer` 而执行 `layerItem.layer.setStyle(buildManagedLayerStyle(layerItem))`，用 `styleConfig || defaultStyleTemplate` 重新生成样式——既无法控制文字显隐，又覆盖了区划专用配色与逐要素名称。
5. **真实显隐无状态可依**：`createLayerForDistrict` 的 style 函数从不读取任何 `labelVisible` 状态，因此即使改 `labelVisible` 也不会影响文字。

> 结论：这不是「开关没接上」，而是**区划图层被错误地接入了只适用于托管矢量图层的标注机制**，且该机制会破坏区划渲染。

### 1.3 根本原因（症状 2：取景尺度）

1. **点尺度与上一级面尺度重合**：`DISTRICT_POINT_ZOOM.town = 13`，而 `DISTRICT_FIT_MAX_ZOOM.county = 13`。乡镇/村在源数据中常为 **Point**，`getExtent()` 退化零面积只能走固定 zoom 分支，于是点状乡镇与县级面要素落在**同一 zoom**，观感上「乡镇就是县」。村（15）同理逼近镇的面上限（15）。
2. **缺少次序约束**：三张尺度表各自独立维护，没有任何「点尺度必须严格大于上一级面上限」的约束，重合可以再次发生而无人察觉。
3. **Cesium 侧档次偏窄**：`DISTRICT_MIN_VIEW_RANGE` 原为 town 7000 / village 3000，与 county 25000 之间的过渡不足。

面要素一侧的取景本就由 `view.fit` 按**实际 extent** 计算，`maxZoom` 仅作护栏，符合「结合数据实际情况」；问题集中在点要素与级别上限的次序设计。

## 二、修改内容

1. **`DistrictManager` 自持标注状态**：新增 `districtLabelVisible: Map<string, boolean>`；`createLayerForDistrict` 的 style 函数在返回 `textStyle` 前按该状态分流，关闭时只返回 `boundaryStyle`（保留几何，不渲染文字）。
2. **新增 `DistrictManager.setDistrictLabelVisibility(adcode, visible)`**：写入状态 → `layer.changed()` 触发重绘 → 同步 `userDataLayers` 记录与 TOC 元数据，保证菜单文案与渲染同源。
3. **`pushLayerMeta` 不再硬编码**：`labelVisible` 取真实状态（`districtLabelVisible.get(layerId) !== false`）。
4. **契约补字段**：`TOCLayerMetadata` 增加可选 `labelVisible?: boolean`（原类型无此字段，`vue-tsc` 报 TS2353）。
5. **菜单文案正确化**：`toDistrictLayerNode` 透传 `labelVisible: meta?.labelVisible !== false`。
6. **标注开关分流**：`handleToggleLayerLabelVisibility` 先判 `getDistrictMeta(layerId)`，命中则走 `setDistrictLabelVisibility`，不再进入通用托管通道。
7. **逐层打通**：`useDistrictManager` → `useMapLayerAndRoutePipeline` → `MapContainer` 暴露 `setDistrictLabelVisibility`。
8. **重排三张尺度表并建立次序约束**：
   - `DISTRICT_FIT_MAX_ZOOM`：省 9 / 市 12 / 县 14 / 镇 16 / 村 18
   - `DISTRICT_POINT_ZOOM`：省 6 / 市 9 / 县 12 / 镇 15 / 村 17
   - `DISTRICT_MIN_VIEW_RANGE`（米）：省 300000 / 市 90000 / 县 30000 / 镇 8000 / 村 2500
   - 约束写入注释：**任一级点尺度必须严格大于上一级面尺度上限**（镇 15 > 县 14、村 17 > 镇 16）。

## 三、修改原因

- 标注开关属用户可见的**功能性失效**，且伴随样式被覆盖的次生破坏，须从机制上分离两条通道，而非在通用通道内打补丁。
- 五级行政区划的核心价值在于层级可辨；点要素尺度与上一级面尺度重合会让「镇/村」在视觉上退化为「县」，使五级扩展失去意义。
- 尺度表增加次序约束注释，避免后续调参再次引入重合。

## 四、影响范围

| 模块 | 影响 |
|---|---|
| 行政区图层渲染（OL） | style 函数新增标注分流；关闭标注时保留几何样式 |
| TOC 菜单 | 区划图层「开启/关闭标注」文案与真实状态一致 |
| 标注开关链路 | 区划图层改走 DistrictManager，不再经过 `applyManagedLayerStyle` |
| 取景（OL / Cesium） | 五级 zoom 与最小取景距离按新表执行 |
| TOC 元数据契约 | 新增可选字段 `labelVisible`（向后兼容） |
| 后端 / 配置 / 部署面 | **零改动** |

## 五、解决方案（选型说明）

| 方案 | 描述 | 结论 |
|---|---|---|
| A. 给区划图层也建独立 `labelLayer` | 复用托管图层的标注层机制 | ✗ 区划名称是**逐要素**（每个行政区各自名称），托管标注层按 `labelField`/图层名取文本，语义不符；且需重构区划样式体系 |
| B. 在通用通道内特判区划 | 在 `applyManagedLayerStyle` 里对 `district-boundary` 提前返回 | ✗ 把区划特例塞进通用样式模块，违反分层边界；且仍无法控制文字显隐 |
| **C. 区划自持标注状态 + 入口分流** | `DistrictManager` 持有可见性并由 style 函数消费；TOC 入口按 `sourceType` 分流 | ✓ 机制自洽、改动局限在区划链路，通用通道保持纯粹 |

采用 **C**。

## 六、性能指标

未实测。标注开关仅触发一次 `layer.changed()` 与一次元数据 upsert，不涉及数据重载；尺度调整只改变 `view.fit` / `camera.flyToBoundingSphere` 参数，无额外开销。

## 七、测试方案

### Agent 已执行

| 项 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `npm run typecheck`（`vue-tsc --noEmit`） | ✅ 通过（修复前报 `TS2353: 'labelVisible' does not exist in type Partial<TOCLayerMetadata>`，补契约字段后通过） |
| 结构树门禁 | `python Scripts/CheckStructureTree.py` | ✅ 778/778，漏登记 0、幽灵条目 0 |
| 配置登记门禁 | `python Scripts/CheckConfigRegistry.py` | ✅ 全部通过（catalog 162 key） |
| 领域依赖门禁 | `python Scripts/CheckDomainDeps.py frontend/src` | ✅ 违规 0（common→ol / cesium→ol / ol→cesium 均为 0） |
| Vue 范式门禁 | `python Scripts/CheckVueParadigm.py frontend/src` | ✅ 73 个范式化组件全部通过 |

> **未实机运行**：本次未在浏览器中加载地图验证渲染与取景，不得视为「已测试通过」。

### 待用户实机验证

1. 启动前端，打开「行政区划」面板，依次选择 **省 → 市 → 县 → 乡镇 → 村** 各一个，确认每次加载后的视野尺度**逐级递进**，且乡镇/村明显近于县级。
2. 对同一行政区的边界图层，在 TOC 右键菜单点「关闭标注」：预期**仅区划名称文字消失，青色描边与填充保持不变**；再点「开启标注」应恢复名称，且菜单文案在「开启/关闭」间正确切换。
3. 在 3D（Cesium）模式重复第 1 步，确认村 ≈ 2.5km、镇 ≈ 8km、县 ≈ 30km 量级的视野层次（面要素按实际范围优先）。
4. 切换面板年份（2023/2018），确认重新加载的图层取景仍按上述规则。

## 八、变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/ol/services/DistrictManager.ts` | 新增 `districtLabelVisible` 状态与 `setDistrictLabelVisibility`；style 函数按状态分流；`pushLayerMeta` 取真实 `labelVisible` |
| `frontend/src/domains/ol/spatial-analysis/composables/useDistrictManager.ts` | 暴露 `setDistrictLabelVisibility` |
| `frontend/src/domains/ol/composables/useMapLayerAndRoutePipeline.ts` | 转发 `setDistrictLabelVisibility` |
| `frontend/src/domains/ol/components/MapContainer.ts` | 声明并赋值 `setDistrictLabelVisibility` |
| `frontend/src/app/composables/useHomeTocAndAttributeActions.ts` | 标注开关按 `sourceType` 分流：区划走 DistrictManager，其余走托管通道 |
| `frontend/src/domains/ol/stores/layer/layerTreeBuilder.ts` | `toDistrictLayerNode` 透传 `labelVisible`，修正菜单文案 |
| `frontend/src/domains/common/layer-tree/stores/useTOCStore.ts` | `TOCLayerMetadata` 增加可选 `labelVisible` |
| `frontend/src/domains/common/district/districtViewScale.ts` | 重排三张尺度表，写入「点尺度 > 上一级面上限」次序约束 |
| `README.md` / `Docs/Guide/CHANGELOG.md` | 版本号与变更记录 |

## 九、遗留与风险

1. **并行会话覆盖风险（高）**：`DistrictManager.ts`、`districtViewScale.ts`、`useCesiumSceneFacade.ts` 在 11:10–11:11 被另一会话修改（本次修复是在其上叠加）。若对方继续写同名文件，可能互相覆盖，提交前需 `git diff` 复核。
2. **点要素仍按级别固定 zoom**：Point 没有范围可依，「结合数据实际情况」对点只能退化为级别默认值；若后续上游为乡镇/村提供面数据，将自动走 `view.fit` 的实际范围分支。
3. **大范围面要素可能低于上一级上限**：例如面积很大的镇，`view.fit` 实际 zoom 可能低于县级上限 14。这是「数据优先」的预期行为，非缺陷。
4. **面/点混合集合**：extent 有跨度时走 `view.fit`，点要素会被一并框入，可能出现点过小；当前未做按几何类型分别取景。
5. **本次改动位于工作区未暂存**：需用户自行 `git add` 后提交（Agent 不执行 Git 写操作）。
