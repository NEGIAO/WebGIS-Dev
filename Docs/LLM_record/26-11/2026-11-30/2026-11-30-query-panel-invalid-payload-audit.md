# 2026-11-30 属性查询面板无效载荷系统性审计与修复

- **日期与时间**：2026-11-30 16:59
- **任务等级**：L2（跨模块 bug 修复，追加独立版本）

## 问题分析

**核心症状**：用户反馈 `query-panel-fade` 面板被多处触发，但很多入口没有正确注册/传递数据，导致面板打开后是空数据或无关数据。

**审计结果（触发入口 → 问题）**：
1. `useHomeTocAndAttributeActions.handleFeatureSelected`：只判断 `!properties`，`{}` 或仅含 `layerId/featureId/mode/totalHits/操作提示` 的载荷也会打开面板 → **空面板**。
2. `useMapEventHandlers` 单击/右键命中要素：要素无业务属性时，载荷只有内部字段与操作提示 → **无效面板**。
3. `useMapDrawingActions` → `useDrawMeasure.activateInteraction`：绘制/测量回调形参从未被调用 → **面板完全没用到绘图结果**。
4. `useLayerControlHandlers` 在线服务识别：`attributes: hit.attributes || {}`，空属性对象被 `useHomePanels` 守卫静默丢弃 → **用户无反馈**。
5. `handleFeatureSelected` 未清 `featureQueryMeta`：前一次服务查询的来源标签会残留到后续要素查询 → **错误来源标注**。
6. 栅格采样 `rasterInfo` 仅判真值，未判空对象 → 潜在空面板。

**受影响模块**：`useHomeTocAndAttributeActions.ts`、`useHomeLayerAndMapRouting.ts`、`HomeView.ts`、`useMapEventHandlers.ts`、`useDrawMeasure.ts`、`useLayerControlHandlers.ts`。

## 修改内容

1. 在 `handleFeatureSelected` 增加统一载荷校验：剔除内部元字段后若无任何可展示字段，直接不打开面板；打开时清空 `featureQueryMeta`，避免来源标签串味。
2. `useMapEventHandlers` 单击/右键命中无属性要素时，补 `要素ID / 图层名称 / 经度 / 纬度` 兜底信息，再 emit。
3. `useDrawMeasure` 在绘制完成与测量完成的 `drawend` 调用 `_emitFeatureSelected`，传递图形类型/图层名或测量类型/结果。
4. `useLayerControlHandlers` 识别到命中但属性为空时，传递 `服务名称 / 图层名称 / 提示`，让面板给出可读信息而非静默关闭。
5. `useMapEventHandlers` 栅格采样结果增加空对象守卫。
6. `HomeView.ts → useHomeLayerAndMapRouting → useHomeTocAndAttributeActions` 三处补 `featureQueryMeta` 依赖传递。

## 修改原因

- 用户明确指出面板被滥用：多处触发但数据没有注册/传递，属于功能可信度问题，必须从「入口校验 + 兜底数据 + 清理残留」三层修复。

## 影响范围

属性查询面板的数据链路；地图点选、绘图层、在线服务识别、栅格采样四个入口；底图请求与 TOC 行为零改动。

## 解决方案

**统一口径**：面板只接受「至少有一个可展示字段」的载荷。内部字段集合（`layerId/featureId/mode/totalHits/操作提示/tileGridInfo`）不参与校验，也不作为有效信息。

**兜底策略**：能算出位置/图层/要素 ID 的入口补真实数据；算不出的（在线服务无属性）给出明确提示，不再静默丢弃。

## 性能指标

不适用（对象字段检查与少量兜底对象构造）。

## 测试方案

**Agent 已执行**：`npx tsc --noEmit` 0 错误；改动文件 ESLint 通过；结构树 774/774、配置登记 7 项全绿、Vue 范式 73 个组件全通过；`npm run build` 成功（27.02s）。

**待用户实机验证**：
1. 点击无任何属性的图形要素：面板显示要素 ID/图层/经纬度，不再空白；
2. 右键同类要素：同样有兜底信息；
3. 绘制一个图形、完成一次测量：面板分别显示绘制完成与测量结果；
4. 在线服务点查命中但无属性：面板显示服务名/图层名/提示；
5. 先做服务查询再看要素：面板不再残留服务来源标签。

## 变更文件清单

- `frontend/src/app/composables/useHomeTocAndAttributeActions.ts`：统一载荷校验、清 meta
- `frontend/src/app/composables/useHomeLayerAndMapRouting.ts` / `HomeView.ts`：meta 依赖传递
- `frontend/src/domains/ol/composables/useMapEventHandlers.ts`：无属性兜底、栅格空对象守卫
- `frontend/src/domains/ol/drawing/composables/useDrawMeasure.ts`：绘制/测量结果 emit
- `frontend/src/domains/ol/layer/composables/useLayerControlHandlers.ts`：在线服务空属性兜底
- `README.md` / `Docs/Guide/CHANGELOG.md`：版本与摘要
- 本日志：新增

## 遗留与风险

- 「无属性兜底」依赖 `getFeatureIdFromFeature` 与图层名称元数据，若两者都缺失仍会显示「—」；
- 未实机验证，不声称视觉通过。
