# OpenLayers 点击高亮要素置顶渲染修复

- **日期**：2026-12-26
- **状态**：已完成

## 实施说明

- 复用了既有 `frontend/tests/portrayal/olPresentation.test.ts` 新增单测（无需新建测试文件）。

## 验证结果

### Automated Verified
- `cd frontend && npm run typecheck`：通过（0 errors）
- `npx eslint src/domains/ol/layer/style/useManagedLayerStyle.ts tests/portrayal/olPresentation.test.ts --max-warnings=0`：通过（0 warnings, 0 errors）
- `npx vitest run tests/portrayal/olPresentation.test.ts`：`29/29 passed`
- `python Scripts/CheckDomainDeps.py frontend/src`：TOTAL: 0
- `python Scripts/CheckUiConventions.py`：通过
- `python Scripts/CheckArchGuardrails.py --quiet`：通过（FE SCC=0, BE SCC=0, barrels=7/7, inlineVue>150=0, PY>850=2/2）

### Needs Real-Device / Manual Verification
- 在浏览器 `MapContainer` 中再次点击 `building_043`（与紫色道路、棕色裸土紧邻的无缝多边形），确认整圈白色高亮边框完全置顶显示、不再被相邻要素遮挡，取消选中后恢复原有叠序。

## 背景与根因

在 `MapContainer` 中点击无缝邻接多边形图层（如 6 类土地利用矢量图层）中的某要素（如 `building_043`）时，要素虽进入 `selected` 状态并绘制了白色高亮边框，但紧邻且在图层绘制顺序中靠后的其他要素（如紫色道路、棕色裸土）会将高亮边框部分遮挡。

根因位于 `frontend/src/domains/ol/layer/style/useManagedLayerStyle.ts` 的 `buildGeometryStyle()`：

- 点击高亮通过设置 `feature.set('_portrayalState', 'selected')` 驱动 `buildGeometryStyle` 返回高亮 `Style[]`；
- 但返回的 `Style` 对象**均未设置 `zIndex`**，OpenLayers Canvas 渲染器仍按要素源/RBush/drawRank 原始顺序绘制，导致同层内后画的相邻要素直接覆盖先画要素的高亮描边。

## 设计方案

- 在 `frontend/src/domains/ol/layer/style/useManagedLayerStyle.ts` 中新增常量：
  - `HOVER_FEATURE_Z_INDEX = 9000`
  - `SELECTED_FEATURE_Z_INDEX = 10000`
- 在 `buildGeometryStyle()` 末尾（统一覆盖 `arrow`、`preserve`、`merge`、`standard` 四个分支）判断 `state !== 'normal'`：
  - 对返回的每个 `Style` 调用 `style.setZIndex(baseZ + index)`，既将整组几何（底衬、填充、高亮描边）整体置顶于同层所有普通要素之上，又保持同一要素内部子样式的相对叠序（底衬 < 主填充 < 高亮外框）。
- 取消选中后 `state` 回到 `'normal'`，缓存随 `feature` revision 失效，重建后的 `Style[]` 不带置顶 `zIndex`，自动恢复原有层级顺序。

## 验收标准

- 任意 `normal` 要素 `Style.getZIndex()` 维持默认（`undefined`）；
- `hover` 要素所有 `Style` 的 `zIndex` 为 `9000 + index`；
- `selected` 要素所有 `Style` 的 `zIndex` 为 `10000 + index`（覆盖 `arrow` / `preserve` / `merge` / `standard` 全部路径）；
- 取消高亮后 `zIndex` 立即恢复默认；
- 相关单元测试、typecheck、eslint 与仓库门禁全部通过。

## 涉及文件

- `frontend/src/domains/ol/layer/style/useManagedLayerStyle.ts`
- `frontend/tests/portrayal/olPresentation.test.ts`（复用既有文件新增置顶回归用例）
