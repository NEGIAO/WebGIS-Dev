# 标注开关即时渲染与右键双向绑定（含 KML NULL 抑制）

- **日期与时间**：2026-12-13 20:35 开始；20:46 收口（Asia/Shanghai）
- **任务等级**：L2
- **本次版本**：V3.7.33（本批暂存区已整合为唯一正式版本）

> **版本归并**：按用户指令，本批暂存区（原 V3.7.33–V3.7.35）已统一归并为唯一正式版本 **V3.7.33**；正式版本号以根 `README.md` 为准。

## 问题分析

**核心症状**（用户实机复现）：HENU建筑.kmz（116 要素）打开标注开关 + 应用后无文字；点「浅色胶囊·楷体」模板再应用，真名立即出现但伴随大量字面量 `NULL`。

**根因（读代码确认，非猜测）**：

| # | 位置 | 事实 | 后果 |
|---|---|---|---|
| 1 | `useStyleEditor.buildPatch()` | 输出**相对 hydrate 基线的 diff**；只改开关时仅产出 `{ label: { enabled: true } }` | KML/KMZ 来源 Text 自带的 offset/背景继续生效，文字画在不可见位置；点模板会写入 fontFamily/光晕/背景/padding/offset，恰好覆盖了来源 offset → 文字出现 |
| 2 | `useUserLayerActions.setUserLayerLabelVisibility()` | 右键只写 `{ label: { enabled } }`，同样缺完整配置 | 右键开启标注同样无文字 |
| 3 | `handleToggleLayerLabelVisibility()` | 右键走 `dispatchLayerAction` 同步版 + 异步 facade，异常被吞；与样式面板**不同源** | 右键点了没反应，两个入口状态不同步 |
| 4 | `getLabelText()` | KML `<Null>/<NULL>` 被当普通字符串返回 | 标注渲染字面量 NULL |
| 5 | `nativeKmlLabel()` | KML 来源 Text 分支绕过 `compileOlPillLabel` | 胶囊模板在 z16 仍是直角白矩形 |
| 6 | `TOCStyleTab` 编辑目标 | `selectedLayerIds` 是复选框**多选**列表，TOC 单击节点不填充它 | 样式页签恒停在「绘制图形 (0)」 |

## 修改内容

1. **完整 label 配置构造器**：`importDefaults.buildLabelVisibilityPatch(document, visible, presetId)` 一次性输出 enabled + field + 字体 + 光晕 + 背景 + paddingX/Y + offsetX/Y + 边框 + placement。
2. **样式页签开关路径**：`usePresentationEditor.buildPatch()` 检测到 `label.enabled` 变化且 label 补丁字段数 < 5 时，自动补齐完整配置；关闭时同样写完整配置（enabled=false），保证「关→开」回放一致。
3. **右键双向绑定**：`handleToggleLayerLabelVisibility()` 改为**直接调用 `updatePresentation` 服务**，target 用 `findPresentationTarget(layerId, engine)` 解析，patch 与样式面板完全相同；端口未注册时才回落引擎通道。TOC 节点由服务写入自带的 `refreshPresentation` 同步。
4. **NULL 抑制**：`resolve.ts` 新增 `NULL_LABEL_LITERALS = /^<\s*null\s*>$|^null$|^undefined$/i`，取值层归一化为空，**不改「field 命中空不回退」语义**（`corePresentation.test.ts` 断言保留）。
5. **胶囊圆角**：`nativeKmlLabel()` 在 `backgroundEnabled && borderRadius > 0` 时走 `compileOlPillLabel` 位图分支。
6. **编辑目标跟随**：`TOCStyleTab` 监听 `[selectedLayerIds, layerStore.attributeTableLayerId]`，单选时同步 `setStyleTarget`；用户截图已确认显示「HENU建筑 (116)」。
7. **回归测试**：新增 2 例（开关补丁完整性、NULL 不渲染且不破坏字段语义）；修正并行会话写入的 1 例错误测试（Point 非 advanced 类型）。

## 修改原因

用户明确要求「开标注即出字，不点模板、不改固定文本、不缩放」，并要求右键与样式面板双向绑定。以上改动均围绕「两条入口共用同一服务 + 同一份完整配置」展开。

## 影响范围

common 表达协议取值层、样式编辑器补丁构造、TOC 右键动作分发、OL 图层标注渲染、Cesium KML 导入取值、样式页签目标选择。不涉及后端、部署面、配置 key 与依赖。

## 解决方案

选择「在服务入口补齐配置」而非「改 getLabelText 回退语义」：后者有明确测试约束且会破坏字段意图；前者只影响用户主动开关标注这两个入口。右键从 router 迁到 `updatePresentation` 是最小的双向绑定实现——两条路径写入同一个端口、同一 revision 校验、同一 refresh 通知。

## 性能指标

未实测。完整 label 配置只在开关动作时生成一次，不进入逐要素渲染热路径。

## 测试方案

**Agent 已执行**：`tsc --noEmit` 0 报错；`vitest` 41/42 文件、376/377 例通过；7 项门禁全绿。

**待用户实机验证**（HENU建筑.kmz）：

1. 只开标注开关 + 应用 → 真名标注立刻出现，无 NULL 字面量。
2. 关标注 + 应用 → 消失；再开 → 回来（全程不点模板）。
3. **TOC 右键「开启标注」→ 立即出字**；再右键关闭 → 消失；样式页签开关状态同步翻转。
4. 样式页签打开时编辑目标默认显示 TOC 选中图层（已截图确认）。
5. 浅色/深色胶囊模板 → z16 圆角胶囊，非直角白矩形。
6. 导出 KML/KMZ 再导入 → 样式与标注配置复现（sidecar 优先原则未改）。

## 变更文件清单

- `frontend/src/domains/common/portrayal/importDefaults.ts` — 新增 `buildLabelVisibilityPatch`
- `frontend/src/domains/common/portrayal/resolve.ts` — NULL 字面量抑制
- `frontend/src/domains/common/layer-tree/style/usePresentationEditor.ts` — 开关路径补齐完整 label
- `frontend/src/domains/common/layer-tree/components/TOCStyleTab.ts` — 编辑目标跟随 TOC 单选/活动图层
- `frontend/src/app/composables/useHomeTocAndAttributeActions.ts` — 右键标注走统一表达服务
- `frontend/src/domains/ol/layer/composables/useUserLayerActions.ts` — 右键回落通道写完整配置
- `frontend/src/domains/ol/layer/style/useManagedLayerStyle.ts` — KML 标注圆角分支
- `frontend/src/domains/ol/drawing/composables/useAdvancedDrawing.ts` / `useDrawMeasure.ts` — 显式参数契约修正
- `frontend/tests/portrayal/corePresentation.test.ts` / `olPresentation.test.ts` — 回归测试

## 遗留与风险

- **全量测试仍有 1 例失败**：`cesiumPresentation.test.ts` 的「same layer id rebinding…」断言 alpha 0.5 vs 0.12。已用回退对照试验证明**与本次改动无关**，源于并行会话在 `cesiumPresentationBridge.sync()` 新增的数据源重绑逻辑；按 §2.5 未越权修改，需另立任务。
- 编辑目标跟随依赖 `attributeTableLayerId`；若 TOC 单击的是不打开属性表的节点，仍可能停留在原目标——如复现请记录具体节点类型。
- 未执行任何 Git 写操作。
