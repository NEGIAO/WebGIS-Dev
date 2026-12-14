# TOC 图层标注默认关闭（性能向）

日期：2026-12-14 12:30
任务等级：L2

## 问题分析

**核心症状**：TOC 中大量图层（尤其是绘制产生的图层）在新建后标注即为开启状态，要素较多时标注渲染成为持续开销。用户要求默认关闭标注以提升首屏与交互性能。

**根本原因**：样式预设基线 `DEFAULT_LABEL.enabled` 与全部 symbol 模板预设的 `label.enabled` 均为 `false`（`presets.ts`），但"默认开启"由两条旁路引入：

1. **业务调用点显式开启**：绘制 / 拾点 / 行政区划等创建路径显式传 `labelEnabled: true`（OL 3 处、Cesium 2 处、Cesium 绘制句柄 2 处、模板展示与项目恢复若干处）。
2. **标注模板的 `enabled: true` 泄漏**：`CARTOGRAPHIC_LABEL_TEMPLATES` 的 `label.enabled = true`（`symbolTemplates.ts`）。`createTemplatePresentation` 在传入 `labelPresetId` 时 `Object.assign(labelOverrides, labelTpl.label, ...)` 会把它带入文档；调用方若未显式传 `labelEnabled` 即继承为开启（如 `useMapSearchAndCoordinateInput` 的 AOI / 拾点、`useCesiumSceneFacade` 部分路径）。

**受影响模块**：common/portrayal（默认值统一入口）、ol/drawing、ol/search、ol/composables、cesium/draw、cesium/interaction。

## 解决方案（对比与选型）

| 方案 | 做法 | 评估 |
|---|---|---|
| A. 仅改 OL / Cesium 业务调用点 | 把各处 `labelEnabled: true` 逐个改 `false` | 漏掉"未显式传参"继承模板 true 的路径；且后续新增调用点易复发 |
| B. 仅改模板 `label.enabled` 为 false | `symbolTemplates.ts` 四处改 false | 影响 TOC 样式页手动选模板的即时预览，语义混淆（模板应只描述外观配方，不应决定显隐） |
| **C. 源头统一 + 调用点收敛（选用）** | `createTemplatePresentation` 显式移除模板携带的 `enabled`，使标注显隐完全由 `labelEnabled` 参数决定（缺省即 false）；再把业务创建点的显式 `true` 改为 `false` | 一处治理"模板泄漏"，行为可预测；业务点仅表达"默认关闭"意图；TOC 手动开启能力（`autoLabel`）不受影响 |

**功能例外（保留开启）**：
- 测量结果标注（`measureText`）：数值即功能产出，关闭则测量结果显示不出来（OL / Cesium 两侧均保留）；
- 独立注记（`annotations.ts`）：文字本身即用户要创建的内容；
- 逆地理编码拾点（`useCesiumSceneFacade` 标注点、`useMapDrawingActions` 坐标拾点）：单点、文字即地址产出，关闭后功能失去意义，且单点无性能影响；
- 模板展示页（`*TemplateShowcase.ts`）：展示标注配方效果所必需；
- 项目恢复（`olPresentationProject.ts`）：还原用户既有意图，不篡改持久化状态。

**实施步骤**：
1. `createTemplatePresentation`：应用模板后 `delete labelOverrides.enabled`，缺省视为关闭；显式 `labelEnabled` 仍可开启。
2. OL 绘制（`useAdvancedDrawing`）、OL 基础绘制（`useDrawMeasure`）、逆地理拾点（`useMapDrawingActions`）：显式 `true` → `false`。
3. Cesium 绘制句柄（`drawHandleRegistry`）：默认文档基线 `enabled: true → false`，随机模板 `labelEnabled: isMeasure`，句柄 `labelVisible` 由解析文档同步；普通绘制默认关闭、测量保持（显式意图分支的测量路径单独补回 `enabled: true`）。
4. Cesium 行政区划（`useCesiumSceneFacade` district）：显式 `true → false`；标注点（mark）作为功能例外保留。
5. OL 行政区划 `labelsVisible()` 初值（`DistrictManager.districtLabelVisible` 三处）：`!== false` → `=== true`，新图层默认关闭、TOC 可手动开启。
6. 补回归测试：模板缺省不泄漏 enabled、显式开启仍有效、各创建路径默认关闭。

## 影响范围

图层管理 / 标注系统 / OL 绘制与拾点 / Cesium 绘制与行政区划 / 首屏渲染性能。不改变数据结构、URL 参数、后端与配额链路。

## 性能指标

未实测。理论上标注层（declutter + 文字排版）在要素密集时开销显著；关闭默认标注后，首屏与批量绘制不再自动排版文字，用户按需在 TOC 手动开启。具体帧率/耗时需实机对比，本任务不虚构数据。

## 测试方案

### Agent 已执行

- 新增 `tests/portrayal/defaultLabelsOff.test.ts`（4 项：模板不泄漏 enabled、随机模板缺省关闭/显式开启、导入默认关闭、显式开启仍生效）。
- `npx vitest run tests/portrayal tests/layer-tree`：24 文件 / 187 项全部通过（含新增 4 项）。
- `npx vue-tsc --noEmit`：本次改动文件无类型错误；全量检查仍报 2 处错误（`useLayerDataImport.ts:331` Expected 0-1 arguments got 2、`vectorImportPipeline.ts:414` Cannot find name `layerName`），均位于并行会话正在改动的文件，接手时（12:26）其尚未在工作区修改，非本次引入，按 §2.5 不越权修复。
- 门禁：`CheckConfigRegistry.py` 全绿（catalog 172 key / 前端 VITE_ 25 个）；`CheckStructureTree.py` 报 11 项漏登记（`appVersion.ts`、`billboardReuseFix.ts`、`cesiumLayerLabel.ts`、`olLayerLabelOverlay.ts`、`importTransaction.ts` 等），经 `git status` 核验全部来自并行会话新增的 `src/` 文件（含 `A` 暂存与 `??` 未跟踪），本次未触碰、按 §2.5 不越权代登记；本次新增的 `defaultLabelsOff.test.ts` 已补录 `frontend-structure.md`，不在漏登记清单中。

### 待用户实机验证

- 新建绘制点/线/面、逆地理拾点、加载行政区划：TOC 中标注开关默认关闭，地图无文字。
- 在 TOC 右键「显示标注」后文字正常出现；关闭后消失；刷新后行为一致。
- 测量工具完成后测量数值仍正常显示（功能例外）。
- 独立注记工具添加后文字正常显示（功能例外）。

## 变更文件清单

| 路径 | 说明 |
|---|---|
| `frontend/src/domains/common/portrayal/importDefaults.ts` | `createTemplatePresentation` 删除模板携带的 `enabled`，缺省标注关闭（源头治理） |
| `frontend/src/domains/ol/drawing/composables/useAdvancedDrawing.ts` | 高级绘制随机模板 `labelEnabled: true → false` |
| `frontend/src/domains/ol/drawing/composables/useDrawMeasure.ts` | 普通绘制分支 `labelEnabled: true → false`（测量分支保留 true） |
| `frontend/src/domains/cesium/composables/draw/drawHandleRegistry.ts` | 绘制默认文档基线关闭；随机模板随 `isMeasure`；句柄 `labelVisible` 同步文档 |
| `frontend/src/domains/cesium/composables/interaction/useCesiumSceneFacade.ts` | 行政区划随机模板 `labelEnabled: true → false` |
| `frontend/src/domains/ol/services/DistrictManager.ts` | 行政区划标注初值 `!== false → === true`（三处） |
| `frontend/tests/portrayal/defaultLabelsOff.test.ts` | 新增默认关闭契约回归（4 项） |
| `Docs/LLM_record/26-12/2026-12-14/2026-12-14-default-labels-off.md` | 本日志 |

## 遗留与风险

- 模板展示页与项目恢复保持标注开启属有意例外，若用户希望"一切标注默认关闭"需另行确认。
- 既有会话已开启标注的图层不受影响（本次仅改新建默认值）。

## 数据流（变更前 → 变更后）

```mermaid
flowchart LR
    subgraph BEFORE[变更前]
        T1[标注模板 enabled:true] -->|Object.assign 泄漏| D1[StyleDocument 默认 enabled:true]
        C1[绘制调用点 labelEnabled:true] --> D1
        D1 --> R1[渲染层默认出字]
    end
    subgraph AFTER[变更后]
        T2[标注模板 enabled:true] -->|删除 enabled 字段| P2[createTemplatePresentation]
        P2 --> D2[缺省 enabled:false]
        C2[绘制调用点 labelEnabled:false] --> D2
        D2 --> R2[渲染层默认无字]
        U2[TOC 手动开启] -->|buildLabelVisibilityPatch| D2
    end
```
