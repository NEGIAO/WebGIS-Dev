# 2026-12-13 标注开关配方覆盖与 TOC 单击跟随修复

- 日期与时间：2026-12-13 21:15
- 任务等级：L2（用户实机验收发现的两处 Bug 修复）
- 归属版本：V3.7.33（按用户确认，本批并入该版本，不顺延新版本号）

## 问题分析

### 核心症状（用户验收原文归纳）

1. **A4**：关闭标注「启用」→ 点模板 → 应用 → 再打开启用，标注回来了但**底板没回来**，「显示背景」变成未勾选，退回光晕样式；即模板配方恢复不完整。
2. **B3**：样式页「编辑目标」最初能跟随建筑图层；后来在 TOC 点选 HENU湖泊 再打开样式页，目标仍停在建筑，没跟过去。
3. 其它现象非缺陷：URL `v=3.7.33` 是热更新未刷新版本号参数；A1 首张截图无字是渲染延迟；中文 Times 字形差异小是系统字体回退；A6 再导入 blocked 是测试环境拿不到下载文件，代码链路未测。

### 根本原因

**A4**：`importDefaults.ts:buildLabelVisibilityPatch` 以 `getCartographicLabelTemplate(presetId)` 的固定配方为核心构造补丁，仅从 `document.label` 取 `field`，边框/内边距又取模板值。`usePresentationEditor.buildPatch()` 检测到「只有 enabled 变化的短补丁」时，用这个固定配方补齐整份 label。默认 preset 是 `carto_light_halo`（无底板、光晕），因此任何一次关/开标注都会把用户先前应用的胶囊配方（`backgroundEnabled=true`、`borderRadius=999`、楷体/等宽、`paddingX/Y`）冲掉，重开后只剩光晕。原本「补齐完整配方」是为了修 KML 原生 Text 的异常 offset，方向对，但选错了配方来源。

**B3**：TOC 单击的真实活动层保存在 `LayerPanel` 的本地 `ref activeLayerId`（`LayerPanel.ts:46/125`），经 `layer-selected` 事件冒泡到 `HomeView.handleLayerSelected`（`useHomeTocAndAttributeActions.ts:674`），后者只做 `focusDistrictLayer` 与 `viewUserLayer`。样式页 `TOCStyleTab.ts:96` 的跟随 watch 监听的是 `props.selectedLayerIds`（复选框多选列表，普通单击不填）与 `layerStore.attributeTableLayerId`（属性表图层，仅 `showAttributeTable` 会写）。因此只有打开过属性表的图层会被跟随；纯 TOC 单击的活动层从未进入样式页可见的状态。

### 受影响模块

- A4：`importDefaults.ts`（缺陷点）、`usePresentationEditor.ts` 补齐分支、`useHomeTocAndAttributeActions.ts` 右键标注开关、OL/Cesium 标注编译器（消费端，无需改）。
- B3：`useLayerStore.ts`（缺状态）、`useHomeTocAndAttributeActions.ts`（事件终点）、`TOCStyleTab.ts`（跟随 watch）、`LayerPanel.ts`（活动层当前所有者，保持本地高亮即可）。

### 候选方案对比

| 问题 | 方案 | 评价 |
|---|---|---|
| A4 | A. 关闭时只写 enabled，不长补齐 | 会让 KML 原生 Text 的异常 offset 回归，之前修过的「开关后不出字」复发 |
| A4 | B. `buildLabelVisibilityPatch` 以 `document.label` 现有配方为主，模板仅补缺失字段，enabled 强制覆盖 | 既保留用户已选模板/胶囊配方，又保持 KML 无配置时的安全兜底；一处覆盖面板与右键两条链路 |
| A4 | C. 在表单层缓存模板 ID 并按 ID 重建 | 增加跨组件状态，导出/导入回来就没有模板 ID 了，不可靠 |
| B3 | A. `HomeView.handleLayerSelected` 直接 `setStyleTarget` | 会绕过 `TOCStyleTab` 里的 `editableLayers` 校验与批量模式保护，路线/栅格可能误入编辑目标 |
| B3 | B. TOC 单击活动层提升为 store 状态，`TOCStyleTab` 继续做校验与批量保护后跟随 | 保持前批已整合进 V3.7.33 的「编辑目标与 TOC 能力同源」契约，改动局限在三个文件 |
| B3 | C. TOC 单击时打开属性表以复用 `attributeTableLayerId` | 副作用大（弹面板），且会污染属性表状态，不可取 |

### 选定方案

A4 选 B，B3 选 B。两者都维持既有 SSOT：配方以已落库文档为准，目标合法性由 `TOCStyleTab` 一处判定。

## 修改内容

1. `importDefaults.ts:buildLabelVisibilityPatch`：改为 `{...tpl.label, ...current, enabled: visible, ...}`——当前文档的 label 配方优先，模板只兜底缺失字段；边框色用 `??` 保留空串「无边框」契约。关/开标注不再冲掉用户已应用的胶囊配方。
2. `useLayerStore.ts`：新增 `activeTocLayerId` 与 `setActiveTocLayer()`；`showAttributeTable()` 同步写入该状态（属性表打开也是显式选层），与 TOC 单击共用同一活动层口径。
3. `useHomeTocAndAttributeActions.ts:handleLayerSelected`：TOC 单击写入 `activeTocLayerId`（此前该状态只活在 `LayerPanel` 本地）。
4. `TOCStyleTab.ts`：跟随 watch 监听 `activeTocLayerId` 并置最高优先级（TOC 单击 > 复选框单选 > 属性表图层）；保留 `editableLayers` 合法性校验与批量模式保护。
5. 回归：`corePresentation.test.ts` 新增 1 例胶囊配方关开往返；`styleEditableTargets.test.ts` 新增 1 例活动层提升到 store 与属性表同源。

## 修改原因

用户按上批测试方案实机验收后反馈两个尾巴：关闭标注再开启时底板/圆角/字体丢失，退回光晕；以及 TOC 点选另一图层后样式页编辑目标不跟随。两者都能稳定复现，分别属于「补齐配方来源选错」与「跟随状态源缺失」，与渲染引擎无关。

## 影响范围

- 标注开关：样式页勾选框、右键 TOC 菜单两条链路共用 `buildLabelVisibilityPatch`，一并受益；KML 无 sidecar 时仍由默认模板兜底，不影响此前「开关后立即出字」的修复。
- 图层管理：`activeTocLayerId` 是新增只读型状态，不改变 `selectedLayerIds`（复选框多选）与 `attributeTableLayerId` 各自的既有语义；`LayerPanel` 本地高亮 ref 保持不动。
- 样式页：编辑目标仍只接受 `editableLayers` 中的图层，前批的 SSOT 契约不变。

## 解决方案

- A4：否定「只写 enabled 不补齐」（KML offset 会复发）与「按模板 ID 重建」（导出/导入后无模板 ID）；采用「以已落库文档配方为主、模板兜底」，一处覆盖所有开关入口。
- B3：否定「HomeView 直接 setStyleTarget」（绕过可编辑校验与批量保护）与「TOC 单击打开属性表」（副作用大）；采用「活动层提升到 store + 样式页原有校验后跟随」。
- 两份方案均不新增架构层，改动集中在已有文件。

## 性能指标

未实测（状态与配方修补，无性能相关改动）。

## 测试方案

### Agent 已执行

- `npx vitest run tests/portrayal/corePresentation.test.ts tests/layer-tree/styleEditableTargets.test.ts`：2 文件 24/24 通过。
- `npm run typecheck`（vue-tsc --noEmit）：0 错误。
- `npm test` 全量：43 文件 394/394 通过。
- 门禁：CheckStructureTree / CheckConfigRegistry / CheckUiConventions 结果见交接块；红线自查见交接块。

### 待用户实机验证

1. 重开 dev（或硬刷新）后再测：URL `?v=` 由 `appVersionQuery.ts` 在页面加载时从构建常量注入，热更新不会改写 URL；新版本号需刷新页面才会变为 `v=3.7.36`。
2. A4 复验：应用胶囊模板 → 关闭「启用」→ 应用 → 再开启 → 应用，底板圆角与楷体/等宽字体都应保持，「显示背景」仍勾选。
3. B3 复验：TOC 单击 HENU湖泊（不打开属性表）→ 打开样式页，编辑目标应为 HENU湖泊；再单击 HENU建筑重复验证。
4. 回归抽验：右键标注开关即时显隐仍生效；KML 无 sidecar 导入后开关标注仍能出字。
5. A6 补测：在能拿到下载文件的环境里导出再导入 KML/KMZ，确认样式与标注回路。

## 变更文件清单

- `frontend/src/domains/common/portrayal/importDefaults.ts`：标注开关补丁继承当前文档配方。
- `frontend/src/domains/ol/stores/useLayerStore.ts`：新增 TOC 活动层状态与设置方法，属性表打开同步。
- `frontend/src/app/composables/useHomeTocAndAttributeActions.ts`：TOC 单击写入活动层。
- `frontend/src/domains/common/layer-tree/components/TOCStyleTab.ts`：跟随监听与优先级调整。
- `frontend/tests/portrayal/corePresentation.test.ts` / `tests/layer-tree/styleEditableTargets.test.ts`：各 1 例回归。
- `README.md` / `Docs/Guide/CHANGELOG.md`：本批修复并入正式版本 **V3.7.33**（按用户确认，不单独顺延新版本）。

## 遗留与风险

- URL `?v=3.7.33` 非代码缺陷：热更新只替换模块，不重新执行入口的 URL 注入；硬刷新即可。版本比对逻辑本来就不读 `?v=`（`useAppVersionCheck.ts` 用 bundle 内 `__APP_VERSION__`）。
- A6 再导入因测试环境拿不到下载文件未验证，需用户补测；KML 导出成功本身已通过。
- 若用户在批量多选（复选框勾选 ≥2 个图层）状态下单击 TOC，`TOCStyleTab` 仍按批量模式保护不切换编辑目标，属预期。
- 未执行任何 Git 写操作。
