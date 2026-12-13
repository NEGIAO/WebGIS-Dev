# 2026-12-13 修复「边框加入图层树」事件在 SidePanel 处丢失

> **版本归并**：按本次用户指令，本批工作统一纳入正式版本 V3.7.32；下文内部编号（V3.7.37）与阶段验证结果保留作过程记录，最终修复和验证见 [终审日志](2026-12-13-v3732-final-review-and-release-consolidation.md)，正式版本以根 README 为准。

- **日期与时间**：2026-12-13 15:39
- **任务等级**：L2（Bug 修复）

## 一、问题分析

### 核心症状

V3.7.35 修复了菜单命令被误判为 CSV 导出的问题，但「边框加入图层树」仍未真正落层：命令事件到达 TOC 面板后消失，没有进入 `handleExportLayerExtent`，因此没有执行数据源注册（`addUserDataLayer` → `userDataLayers` → TOC），图层无法加入图层树接受显隐/透明度/导出等控制管理。

### 根本原因

事件转发链在侧栏外壳处断裂：

1. `TOCTreeItem` 发出通用 `action` → `TOCPanel.handleLayerTreeAction`（`useTreeActionDispatcher.ts:263`）正确发出 `export-extent-layer`。
2. `TOCPanel.ts` 的 `emits` 已声明 `export-extent-layer`（第 67/140 行）。
3. **`SidePanel.ts` 的 `EmitsType` 与 `emits` 数组均只有 `toggle-raster-extent`，没有 `export-extent-layer`**。
4. **`SidePanel.vue` 对 `ToolboxPanel`（即动态加载的 `TOCPanel.vue`）只转发了 `@toggle-raster-extent`，没有 `@export-extent-layer`**。
5. `HomeView.vue:272` 虽然监听了 `@export-extent-layer="handleExportLayerExtent"`，但事件到不了 SidePanel 的上层，Handler 从未执行 → 数据源注册与入 TOC 全部未发生。

### 受影响模块

| 模块 | 影响 |
|---|---|
| `common/shell/SidePanel.ts` | emits 契约缺项（根因之一） |
| `common/shell/SidePanel.vue` | 模板转发缺项（根因之二） |
| `app/HomeView.vue` | 监听者，本身正确，无需修改 |
| `ol/layer/composables/useLayerDataImport.ts` | 标准数据源注册入口，本身正确，无需修改 |

### 候选方案对比

| 方案 | 做法 | 评价 |
|---|---|---|
| A（选定） | 在 SidePanel 的 emits 契约与模板转发中补齐 `export-extent-layer` | 与既有 `toggle-raster-extent` 完全同构；改动 3 行；不引入新通道 |
| B | HomeView 改为绕过 SidePanel 直接监听 TOCPanel | 破坏 shell 封装边界，且 TOCPanel 是延迟加载子组件，接线更复杂 |
| C | 在 SidePanel 用 `v-on="$attrs"` 批量透传所有 TOC 事件 | 扩大作用域，可能把无关事件泄漏到 DOM 根节点，风险不可控 |

## 二、修改内容

1. `common/shell/SidePanel.ts`：`EmitsType` 与组件 `emits` 数组各补一行 `'export-extent-layer'`。
2. `common/shell/SidePanel.vue`：在 `ToolboxPanel`（动态加载的 `TOCPanel.vue`）上补 `@export-extent-layer="$emit('export-extent-layer', $event)"`，与紧邻的 `toggle-raster-extent` 同构。
3. `frontend/tests/layer-tree/tocExtentCommand.test.ts`：新增 2 例回归（emits 契约双声明、模板向上转发）。
4. 版本与文档：README 三处、CHANGELOG、frontend-structure、本日志。版本号按 §5 顺延至 **V3.7.37**（实施期间并行会话已占用 V3.7.36）。

## 三、修改原因

上一轮 V3.7.35 只修了命令误判，事件仍在 shell 边界丢失；本次按「事件契约必须端到端贯通」补齐最后一环，使 `handleExportLayerExtent` 真正执行 `addUserDataLayer` 标准数据源注册路径（OL 侧 `userDataLayers` → `emitUserLayersChange` → TOC），落层后可被显隐/透明度/样式/导出管理。未修改任何注册逻辑本身——`addUserDataLayer` 已是规范 §3 认可的 OL 注册入口。

## 四、影响范围

- TOC → SidePanel → HomeView 的 `export-extent-layer` 事件通道。
- 「边框加入图层树」落层能力从「命令可达但事件丢失」恢复为完整可用（二维）。
- 其它 SidePanel 事件不受影响（仅新增一项，未改既有转发）。

## 五、解决方案

选定候选 A。实施步骤：补齐 emits 类型与运行时声明 → 补齐模板转发 → 增回归测试 → 全量测试与类型检查 → 门禁与版本文档收口。

## 六、性能指标

未实测（仅事件转发补齐，无性能相关改动）。

## 七、测试方案

### Agent 已执行

- `npm --prefix frontend test -- tests/layer-tree/tocExtentCommand.test.ts`：6 例通过（含本次 2 例）。
- `npm --prefix frontend test`：30 文件 / 250 例全部通过（退出码 0）。
- `npm --prefix frontend run typecheck`：`vue-tsc --noEmit` 0 错误（退出码 0）。
- `python Scripts/CheckStructureTree.py`：漏登记 0 / 幽灵条目 0，通过。
- `python Scripts/CheckConfigRegistry.py`：B1–B4 / F1–F3 全绿。
- 未执行实机浏览器验证（沙盒不跑 Vite），待用户按下方步骤验证。

### 待用户实机验证

1. 二维模式导入任意影像/瓦片图层。
2. TOC 右键该图层 →「显示影像边框」→「边框加入图层树」。
3. 预期：不再弹 CSV 警告；提示「已把「XXX」的边框作为面图层加入图层树」；TOC 新增 `XXX-边框` 面图层，且**该图层可右键显隐、改透明度、打开属性表、导出 GeoJSON/KML**（即完成数据源注册并被 TOC 控制管理）。
4. 回归：矢量图层「导出数据 → CSV」仍正常。

## 八、变更文件清单

| 路径 | 说明 |
|---|---|
| `frontend/src/domains/common/shell/SidePanel.ts` | emits 契约补齐 `export-extent-layer`（类型 + 运行时） |
| `frontend/src/domains/common/shell/SidePanel.vue` | 模板补齐 `export-extent-layer` 向上转发 |
| `frontend/tests/layer-tree/tocExtentCommand.test.ts` | 增 2 例 SidePanel 转发回归 |
| `Docs/LLM_record/26-12/2026-12-13/2026-12-13-fix-extent-layer-event-forwarding.md` | 本日志 |
| `Docs/Guide/CHANGELOG.md` | V3.7.37 条目 |
| `Docs/Guide/frontend-structure.md` | 测试文件描述更新 |
| `README.md` | 版本号三处 + 版本演进表 |

## 九、遗留与风险

1. 「边框加入图层树」仍仅支持二维图层（三维侧 `handleExportLayerExtent` 明确提示）；三维侧若要做，须按规范写 `loadedDataSources` 注册，另立 L2/L3。
2. 上一轮 V3.7.35 的命令分派修复是本链路的前置条件，两版需一起保留；只回退其一都会复发。
3. 工作区存在其他并行会话未提交改动，本次仅修改上表所列文件，未执行任何 Git 写操作。
