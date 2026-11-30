# 2026-11-30 查询面板旧兼容桥清理

- **日期与时间**：2026-11-30 17:28
- **任务等级**：L2（V3.7.28 L3 方案的收尾项，追加独立版本）

## 问题分析

**核心症状**：V3.7.28 中 `query-result` 已成为面板唯一数据入口，但仍保留 `feature-selected` / `service-feature-query` 两条兼容事件：地图点击同时 emit 两个事件，绘图、测量、用户图层动作、在线服务点查也仍走旧事件转换。

**根本原因**：L3 方案为保护 Agent 工具链设置了兼容桥，并明确留待下一版本清理。审计发现 `common/map-adapter` 没有消费 `feature-selected`，Agent 工具并不依赖该事件，兼容桥可以安全移除。

**受影响模块**：`useMapEventHandlers`、`useMapDrawingActions`、`useDrawMeasure`、`useUserLayerActions`、`useDeferredUserLayerApis`、`useMapLayerAndRoutePipeline`、`MapContainer`、`HomeView` 及其面板/路由 composable、方案文档。

## 修改内容

1. 删除 `feature-selected` 与 `service-feature-query` 两个事件声明、emit 与 Vue 绑定；地图点击、右键、栅格采样只 emit `query-result`。
2. 新增 `createSystemEnvelope`：绘图、测量、几何编辑、图形概览、用户图层动作统一构造 `QueryResultEnvelope` 并 emit `query-result`。
3. 用户图层动作依赖链 `emitFeatureSelected` 重命名为 `emitQueryResult`；`useDrawMeasure` 回调形参同步重命名。
4. 面板模板移除旧 `featureQueryResult` 分支与空态判断；`useHomePanels` 删除 `featureQueryResult` / `handleServiceFeatureQuery`。
5. 属性表联动从 `handleFeatureSelected` 迁移为 `syncQueryResultSelection(envelope)`，由 HomeView 的 `handleQueryResult` 包装调用。
6. L3 方案状态更新为 ✅ 已完成并迁入 `Docs/TODO/archive/`。

## 修改原因

- 用户要求继续完成方案中未完成的兼容桥清理，消除双事件与双渲染路径。

## 影响范围

属性查询面板事件链；地图点击、绘图测量、用户图层动作、在线服务点查；TOC 与后端零改动。

## 解决方案

**统一口径**：`query-result` 是面板唯一事件；所有系统级事件用 `createSystemEnvelope` 转成同一信封形状；无有效字段的在线服务结果直接不弹面板。

## 性能指标

未实测。清理后每次点击少一次旧事件 emit 与一次拍平转换。

## 测试方案

**Agent 已执行**：`npx tsc --noEmit` 0 错误；改动文件 ESLint 通过；`CheckVueParadigm` 73 组件全通过；结构树 775/775、配置登记 7 项全绿、领域依赖门禁四项全 0；`npm run build` 成功（29.23s）。开发服务热更新期间曾出现一次 `previousIds` 重复声明解析错误（Cesium 注册代码），已删除重复声明后 tsc/build 均通过。

**待用户实机验证**：
1. 点击矢量要素/栅格/瓦片网格标签/在线服务：面板正常显示；
2. 绘制图形、完成测量、查看图形概览：面板显示系统源信息；
3. 控制台不再出现 `feature-selected` / `service-feature-query` 事件；
4. 属性表联动仍正常（活跃图层匹配时选中对应要素）。

## 变更文件清单

- `useMapEventHandlers.ts` / `useMapDrawingActions.ts` / `useDrawMeasure.ts` / `useUserLayerActions.ts`
- `useDeferredUserLayerApis.ts` / `useMapLayerAndRoutePipeline.ts` / `MapContainer.ts`
- `HomeView.vue` / `HomeView.ts` / `useHomePanels.ts` / `useHomeLayerAndMapRouting.ts` / `useHomeTocAndAttributeActions.ts`
- `querySource.ts`（新增 `createSystemEnvelope`）
- `README.md` / `CHANGELOG.md` / 方案归档 / 本日志

## 遗留与风险

- 系统覆盖层按批准方案默认决策仍不建 TOC 可见节点；
- 若外部脚本曾监听 `feature-selected`，需迁移到 `query-result`；仓库内无此类消费者；
- 未实机验证，不声称交互通过。
