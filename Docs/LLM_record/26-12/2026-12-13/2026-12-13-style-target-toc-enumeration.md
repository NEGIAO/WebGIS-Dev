# 2026-12-13 样式页签「编辑目标」改为枚举 TOC 现有可编辑矢量图层

- **日期与时间**：2026-12-13 20:55
- **任务等级**：L2（多文件 Bug 修复：状态源、面板、编辑器、回归测试、版本与结构树）
- **关联版本**：V3.7.34（承接已整合的 V3.7.33 统一符号化批次；本次为用户实机反馈后的独立后续修复）

## 问题分析

### 核心症状

样式页签「编辑目标」下拉框无条件出现 `绘制图形 (0)`，即使用户尚未绘制任何图形、TOC 中也不存在绘制图层。实机 DOM 显示只有这一个选项；用户明确要求删除该占位、只枚举 TOC 中当前存在的可编辑矢量图层，无图层时为空。

### 根本原因

`frontend/src/domains/ol/stores/useLayerStore.ts` 的 `editableLayers` 是**硬编码拼装**的列表：

1. 首项无条件插入合成条目 `{ id: 'draw', name: `绘制图形 (${overview.drawCount || 0})` }`。它不对应任何 TOC 节点，只是给「以后新建的图形」用的虚拟目标，计数为 0 时也照样出现。
2. 其余项从 `userLayers` 按 `sourceType` / `isRasterLayer` 过滤拼装，与真正渲染到 TOC 的 `layerTree` 是两条独立口径：
   - `districtLayers`（TOC 里有、样式能力为 true）从未进入编辑目标；
   - 若 `userLayers` 中存在尚未入树的记录，编辑目标会凭空多出一项；
   - 在线服务子层等 TOC 明确 `actions.style: false` 的节点，靠人工过滤规则维系，规则漂移即误入。
3. `selectedEditLayerId` 默认 `'draw'`、`setStyleTarget()` 与 `syncLayers()` 的空态回退也是 `'draw'`，删掉列表项后若不同步改，会出现「选中值不在选项里」的幽灵状态。
4. `usePresentationEditor.readTarget()` 对 `'draw'` 有特判（按当前引擎猜目标），`TOCStyleTab.vue` 还有针对 `'draw'` 的 scope 提示与 featureId 隐藏条件，均需随之收敛。

### 受影响模块

| 模块 | 影响 |
|---|---|
| `domains/ol/stores/useLayerStore.ts` | `editableLayers` 数据源、默认/回退选中值 |
| `domains/ol/stores/layer/layerHelpers.ts` | 新增「从 TOC 树收集可设样式图层节点」纯函数（单一口径、可单测） |
| `domains/common/layer-tree/components/TOCStyleTab.ts/.vue` | 目标列表只读绑定、`draw` scope 提示、featureId 条件、跟随 TOC 活动图层的守卫 |
| `domains/common/layer-tree/style/usePresentationEditor.ts` | 移除 `'draw'` → 当前引擎的猜测式寻址 |
| `frontend/tests/layer-tree/` | 新增枚举回归 |

## 候选方案对比

| 方案 | 做法 | 评价 |
|---|---|---|
| A. 只删首项 | 从 `editableLayers` 去掉 `{ id: 'draw' }`，其余保持 | 改动最小，但列表仍与 TOC 树是两套口径；district 图层缺失、未入树记录误入等漂移照旧，属治标 |
| **B. 以 TOC 树为唯一事实来源（选定）** | 递归遍历 `layerTree`，收集 `type === 'layer' && actions?.style === true` 节点作为编辑目标 | TOC 自身的能力旗标（OL `resolveLayerCapabilities` / Cesium `isCesiumStyleSupportedType` / 在线服务固定 false）就是「可编辑矢量」的唯一判据；右键菜单与下拉框从此同源，不再漂移；空 TOC 自然得空列表 |
| C. 另建能力注册表 | 新写一份 style-editable 白名单供两处消费 | 与既有 `actions.style` 重复，制造第三套口径，违反 SSOT，否决 |

**选定 B**。理由：`layerTree` 已经聚合二维绘制/搜索/上传/区划、三维矢量与在线服务，且节点上已有经过能力解析的 `actions.style`；不需要新判定规则，也不会漏掉行政区划等被旧拼装遗漏的图层。

## 解决方案与实施要点

1. `layerHelpers.ts` 导出纯函数 `collectStyleEditableLayerNodes(nodes)`：深度优先遍历 `type === 'layer' && actions?.style === true` 的节点（文件夹不取值，递归子节点）。
2. `useLayerStore.editableLayers` 改为 `collectStyleEditableLayerNodes(layerTree.value).map(...)`；显示名沿用既有习惯：二维 `名称 (要素数)`，三维 `[3D] 名称`。
3. `selectedEditLayerId` 初值与两处空态回退统一改为 `''`；`setStyleTarget()` 不再兜底 `'draw'`。
4. `TOCStyleTab.vue` 移除 `'draw'` scope 提示，featureId 输入不再排除 `'draw'`；无图层时显示明确空态文案（新增 `portrayal.noEditableLayers` 双语键）。
5. `TOCStyleTab.ts` 跟随 TOC 活动图层时，先校验目标在当前 `editableLayers` 内，避免把栅格/路线等不可编辑图层写进目标状态。
6. `usePresentationEditor.readTarget()` 去掉 `'draw'` 特判，非 `cesium:` 前缀一律按 `openlayers` 寻址。
7. 回归测试：空树 → `[]`；真实绘制图层入选且不再有计数占位；栅格/路线/在线服务子层排除；行政区划与 Cesium 矢量入选。

## 修改内容

1. `layerHelpers.ts` 新增 `collectStyleEditableLayerNodes(nodes)`：深度优先遍历 TOC 树，收集 `type === 'layer' && actions?.style === true` 的节点；`layer/index.ts` 导出。
2. `useLayerStore.ts`：`editableLayers` 改为从 `layerTree` 收集节点生成（二维 `名称 (要素数)`、三维 `[3D] 名称`）；`selectedEditLayerId` 初值及 `syncLayers` / `setStyleTarget` 空态回退由 `'draw'` 改为 `''`；删除不再使用的 `cesiumPortRecords`。
3. `TOCStyleTab.vue`：删除针对虚拟 `'draw'` 的 scope 提示，featureId 输入不再排除 `'draw'`；无图层时显示 `noEditableLayers` 空态；有图层但快照缺失才显示原有的「图层尚未就绪」提示。
4. `TOCStyleTab.ts`：跟随 TOC 活动图层前先校验目标存在于当前 `editableLayers`，避免把栅格/路线等非可编辑图层写进目标状态。
5. `usePresentationEditor.ts` / `useBatchPresentationEditor.ts`：删除 `'draw'` 虚拟目标的引擎猜测与批量排除分支，寻址一律来自 TOC 真实节点。
6. 双语包 `zh-CN/portrayal.ts`、`en-US/portrayal.ts`：移除失效的 `drawScope`，新增 `noEditableLayers`。
7. 新增 `frontend/tests/layer-tree/styleEditableTargets.test.ts`（4 例：纯函数空树/DFS 过滤、store 空态、真实绘制图层不出现计数占位）。

## 修改原因

用户对实机 DOM 中「没有绘制图层却出现 `绘制图形 (0)`」强烈不满。该占位既不是 TOC 节点，也不是可注册的表达目标，选它时面板只能显示「图层尚未就绪」；必须让编辑目标与 TOC 右键「改样式」能力同源。

## 影响范围

| 层 | 变化 |
|---|---|
| 图层状态 | 编辑目标来源从 `userLayers` 硬拼装改为 `layerTree` 节点；空态选中值改为 `''` |
| 样式页签 | 下拉选项、空态文案、featureId 显示条件、TOC 跟随守卫 |
| 表达寻址 | 不再为虚拟 `'draw'` 猜引擎；批量入口不再特判 `'draw'` |
| 文档/版本 | V3.7.34、CHANGELOG、前端结构树、本日志、TODO 侧发现登记 |

## 性能指标

未实测（纯选择器改造，无渲染/网络路径变化）。

## 测试方案

### Agent 已执行

| 命令 | 结果 |
|---|---|
| `npx vitest run tests/layer-tree/styleEditableTargets.test.ts tests/layer-tree/tocTabState.test.ts --reporter=dot` | 2 文件 / 5 例全过（含既有页签保留回归） |
| `npm run typecheck`（`vue-tsc --noEmit`） | 0 错误（首次暴露 `cesiumPortRecords` 未使用，已删除后复跑通过） |
| `npm test`（全量 vitest） | 43 文件中 42 过、385 例中 384 过；唯一失败见「遗留与风险」 |
| `npx vitest run tests/portrayal/cesiumPresentation.test.ts --reporter=dot` | 单跑复现同一失败，确认与本次改动无关（本次未触碰该测试与桥接代码，两者均为 V3.7.33 暂存新增） |
| `python Scripts/CheckStructureTree.py` | 文档条目 864 · 磁盘文件 864 · 漏登记 0 · 幽灵条目 0 |
| `python Scripts/CheckConfigRegistry.py` | B1–B4 / F1–F3 全通过（catalog 172 key · 前端 VITE_ 25 个） |
| `python Scripts/CheckUiConventions.py` | z-index 0 · 原生 select 0 · 内联 svg 12 · hex 714，均与基线持平 |
| 平台红线自查（Grep 工具替代沙盒不可用的 `rg`） | `backend/`、`deploy/` 红线条目 0 命中；生产基线 `ALLOW_PRIVATE_HOSTS=true` / `ALLOWED_HOSTS=*` / `RATE_LIMIT=0` 均 0 命中。本次无后端/部署改动，属预防性核对 |

### 待用户实机验证

1. 打开样式页签：TOC 无任何图层时，编辑目标为空且不再有 `绘制图形 (0)`，显示「当前 TOC 中没有可编辑的矢量图层」。
2. 绘制任意图形并确认其进入 TOC：编辑目标出现该绘制图层的真实名称与要素数；选中后标注/颜色可即时应用。
3. 上传 GeoJSON/KML、加载行政区划、切到三维导入 GeoJSON：各自图层按 TOC 顺序出现在编辑目标（三维带 `[3D]` 前缀）；路线图层与在线服务子层不出现。
4. TOC 单击某图层后再看样式页签：目标自动跟随该图层；右键「改样式」进入的图层与下拉选中值一致。
5. 删除当前编辑目标图层：目标自动回落到剩余第一个可编辑图层；全部删完回到空态。

## 变更文件清单

| 路径 | 说明 |
|---|---|
| `frontend/src/domains/ol/stores/layer/layerHelpers.ts` | 新增 TOC 树可编辑节点收集纯函数 |
| `frontend/src/domains/ol/stores/layer/index.ts` | 导出新纯函数 |
| `frontend/src/domains/ol/stores/useLayerStore.ts` | 编辑目标改从 `layerTree` 枚举；空态不再回落 `'draw'` |
| `frontend/src/domains/common/layer-tree/components/TOCStyleTab.ts` | 跟随 TOC 活动图层前做可编辑性校验 |
| `frontend/src/domains/common/layer-tree/components/TOCStyleTab.vue` | 去 `'draw'` 提示与条件；空 TOC 文案 |
| `frontend/src/domains/common/layer-tree/style/usePresentationEditor.ts` | 移除 `'draw'` 引擎猜测 |
| `frontend/src/domains/common/layer-tree/style/useBatchPresentationEditor.ts` | 移除 `'draw'` 批量排除特判 |
| `frontend/src/locales/zh-CN/portrayal.ts`、`en-US/portrayal.ts` | `drawScope` → `noEditableLayers` |
| `frontend/tests/layer-tree/styleEditableTargets.test.ts` | 新增 4 例枚举回归 |
| `README.md`、`Docs/Guide/CHANGELOG.md`、`Docs/Guide/frontend-structure.md`、`Docs/TODO/bugfix-optimization-plan.md` | V3.7.34 与测试登记、侧发现记录 |

## 遗留与风险

1. **既有失败（非本次引入）**：`tests/portrayal/cesiumPresentation.test.ts` 的「same layer id rebinding applies committed styles to the replacement source…」单跑稳定失败，期望 `GREEN.withAlpha(.5)` 实得 alpha `.12`（已提交表达未落到替换后的 source）。该测试与 `cesiumPresentationBridge.ts` 均为 V3.7.33 暂存新增，本次零改动；已登记 `Docs/TODO/bugfix-optimization-plan.md`，需独立任务排查，不在本批顺手修改。
2. 编辑目标现在严格等于 TOC 中 `actions.style === true` 的节点：若某图层右键菜单因历史元数据被关闭样式能力，它也不会进编辑目标——这是有意的同源约束，不是漏项。
3. 未执行任何 Git 写操作；改动留在工作区供用户审查与自行提交。
