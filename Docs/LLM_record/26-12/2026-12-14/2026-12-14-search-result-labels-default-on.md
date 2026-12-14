# 搜索结果图层默认开启标注（性能例外）

日期：2026-12-14 13:32
任务等级：L2
关联任务：`2026-12-14-default-labels-off.md`（V3.7.35 标注默认关闭）

## 问题分析

V3.7.35 在 `createTemplatePresentation` 源头删除标注模板携带的 `enabled: true`，使未显式传 `labelEnabled` 的建层路径缺省关闭标注。副作用：`useMapSearchAndCoordinateInput.createSearchResultLayer`（`sourceType: 'search'` 的「搜索结果」受管图层，Agent 搜索命中也走此路径）此前正是靠模板泄漏获得默认开启，源头治理后变为默认无标注。

用户要求：搜索结果图层作为性能例外，恢复默认开启标注。理由——名称即检索命中目标，要素数量少且需即时可辨；与"要素密集场景默认关闭"的初衷不冲突。

## 解决方案

在 `createSearchResultLayer` 的 `createRandomTemplatePresentation` 调用显式传 `labelEnabled: true`，使标注显隐意图由调用点表达、不受源头治理影响。

**边界判定（未纳入）**：
- `drawPointByCoordinatesInput`（line 605，`sourceType: 'draw'`）：坐标输入拾点，有独立默认关设计（`shouldLabelVisible = payload.labelVisible === true`），不属于搜索结果。
- `appendToManagedSearchAoiLayer`（`autoLabel: false`）与 JSON 提取的 AOI 范围图层：AOI 面图层口径本就默认无能力标注，与搜索结果点图层语义不同，保持默认关。
- Cesium 侧：无独立搜索结果建层路径（搜索结果由共享 TOC / 数据源机制承载），本次不涉及。

OL 建层在调用方未传 `labelVisible` 时由 `resolvePresentation(baseDocument).label.enabled` 派生 TOC 初值（`useCreateManagedVectorLayer`），因此只改 presentation 即可使「渲染开启」与「TOC 开关显示开启」一致。

## 影响范围

仅 OL 搜索结果图层（2D）。不改数据结构、URL、后端、样式系统其它路径；不影响 V3.7.35 已收敛的绘制 / 行政区划 / 导入默认关闭口径。

## 测试方案

### Agent 已执行

- 新增 `tests/ol/searchResultLabels.test.ts`（2 项集成测试）：注入 mock `createManagedVectorLayer` 调用 `createSearchResultLayer`，断言 `sourceType='search'`、`autoLabel=true`、未显式传 `labelVisible`、presentation 的 `label.enabled===true`、`label.field==='名称'`。
- `npx vitest run tests/ol/searchResultLabels.test.ts tests/portrayal/defaultLabelsOff.test.ts`：2 文件 / 6 项全部通过。

### 待用户实机验证

- 搜索 POI 并落图后，TOC 中搜索结果图层标注开关默认开启，地图直接显示命中点名称。
- Agent 搜索命中落图路径同样默认出字。
- 新建绘制 / 行政区划 / 导入图层仍保持 V3.7.35 的默认关闭口径（未被本次例外波及）。

## 变更文件清单

| 路径 | 说明 |
|---|---|
| `frontend/src/domains/ol/search/composables/useMapSearchAndCoordinateInput.ts` | `createSearchResultLayer` 随机模板显式 `labelEnabled: true`（性能例外） |
| `frontend/tests/ol/searchResultLabels.test.ts` | 新增搜索结果默认开启标注集成回归（2 项） |
| `Docs/Guide/frontend-structure.md` | 结构树登记新增测试 |
| `Docs/LLM_record/26-12/2026-12-14/2026-12-14-search-result-labels-default-on.md` | 本日志 |
| `README.md` / `Docs/Guide/CHANGELOG.md` | 版本号 V3.7.37（顺延）与 CHANGELOG 条目 |

## 版本顺延说明

本次开工时 README 当前版本为 **V3.7.36**（并行会话的「外部数据导入统一 Pipeline」已先行占用 V3.7.36），按 Force_command §5「L2/L3 各自 +1 修订号、同一天多次任务依次递增、不合并」，本次顺延为 **V3.7.37**。

## 遗留与风险

- 该例外仅恢复"默认开启"；用户在 TOC 手动关闭后行为仍按用户意图（本次不改已有图层状态）。
- 未做帧率实测；搜索结果通常为单点 / 少量点，性能影响可忽略。
