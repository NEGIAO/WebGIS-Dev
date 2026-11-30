# 2026-11-30 统一数据源注册 → TOC → 点击查询契约实施（L3）

- **日期与时间**：2026-11-30 17:15
- **任务等级**：L3（用户提供方案批准后实施，方案见 [`Docs/TODO/2026-11-30-unified-query-source-registration-plan.md`](../../../TODO/archive/2026-11-30-unified-query-source-registration-plan.md)）

## 问题分析

**核心症状**：属性查询面板此前由各点击入口临时拼装载荷，新增可查询对象需要同时改数据源、TOC、点击处理器、面板四处；漏改一处即出现"面板打开但数据无效"。V3.7.27 的兜底修复未改变这一结构。

**根本原因**：注册与查询之间没有契约——`EngineTreePort` 无查询能力位、`RemoteServiceRecord.queryable` 未在点选链路消费、用户图层/栅格/瓦片网格的元数据无法在点击期被解析，内部字段黑名单在两处重复定义。

**受影响模块**：`common/data-protocol`、`common/basemap/remoteServices`、`ol/layer/composables/useManagedLayerRegistry`、`ol/composables/useMapEventHandlers`、`ol/components/MapContainer`、`ol/composables/useMapTileGridOverlay`、`cesium/stores/cesiumLayers`、`app/HomeView` 及其面板/路由 composable。

## 修改内容

1. **P0 契约层**：新增 `common/data-protocol/querySource.ts`，定义 `QueryField / QueryContext / QueryResultEnvelope / QuerySourceRegistration` 与 `registerQuerySource / matchQuerySource / buildQueryEnvelope / isDisplayableField`；内部字段黑名单收敛为唯一真相源。
2. **P1 注册与解析**：
   - 用户矢量/栅格图层在 `addManagedLayerRecord` 注册期声明查询能力（矢量读要素属性，栅格调 `rasterSampler`），删除图层时注销；
   - 在线服务在 `registerRemoteService` 注册 `rsvc:<id>` 查询源，identify 结果由注册表提供 sourceId/sourceName；
   - 瓦片网格覆盖层注册 `system:tile-grid`，标签字段由注册源 resolve；
   - 地图点击改为 `matchQuerySource → resolve → emit('query-result', envelope)`；未注册对象不弹面板。
3. **P2 面板渲染**：`HomeView` 新增 `queryEnvelope` 状态与 `handleQueryResult`，面板按字段分组与 `kind:'url'` 渲染链接；旧 `feature-selected` 兼容桥不再驱动面板。
4. **P3/P4 收尾**：Cesium 数据源建档时注册 `cesium:<id>` 元数据查询源；删除两处重复黑名单；方案文档状态更新。

## 修改原因

- 用户明确指出这是架构问题：必须先注册/封装数据进 TOC，点击时复用注册数据查询展示，而不是各处临时拼 payload。

## 影响范围

属性查询面板数据链路、地图点选、在线服务 identify、栅格采样、瓦片网格标签、Cesium 图层元数据；底图请求、TOC 动作与后端零改动。

## 解决方案

**按方案默认决策实施**：系统覆盖层仅注册不建 TOC 可见节点；未注册对象不弹面板；旧 `feature-selected` 兼容桥保留本版本供 Agent 工具迁移。

**兼容策略**：`query-result` 是面板唯一驱动；地图点击同时 emit 带 `__queryEnvelopeBridge` 标记的旧事件供工具链读取，HomeView 旧处理器直接跳过该标记，避免双驱动。

## 性能指标

未实测。点击期多一次注册表查找；栅格 resolve 为异步采样，与旧链路开销相当。

## 测试方案

**Agent 已执行**：`npx tsc --noEmit`（首轮 `QueryField.kind` 推断问题已修）0 错误；改动文件 ESLint 通过；结构树 775/775、配置登记 7 项全绿、Vue 范式 73 组件全通过、领域依赖门禁 `common→ol / common→cesium / cesium→ol / ol→cesium` 全 0；`npm run build` 成功（30.20s）。

**待用户实机验证**：
1. 点击上传/绘制的矢量要素：面板显示注册源名称与要素属性；
2. 点击 GeoTIFF：面板显示波段与像元值；
3. 点击瓦片网格标签：面板显示编号/层级/分辨率/可点击 URL；
4. 在线服务点查：面板显示来源标签与属性；
5. 点击未注册对象：不弹面板；
6. 删除图层后重新点击：无残留查询源。

## 变更文件清单

- 新增 `frontend/src/domains/common/data-protocol/querySource.ts`
- `useManagedLayerRegistry.ts` / `useUserLayerActions.ts` / `remoteServices.ts` / `useLayerControlHandlers.ts`
- `useMapTileGridOverlay.ts` / `useMapEventHandlers.ts` / `MapContainer.ts`
- `useHomePanels.ts` / `HomeView.vue` / `HomeView.ts` / `useHomeLayerAndMapRouting.ts` / `useHomeTocAndAttributeActions.ts`
- `cesiumLayers.ts`
- `README.md` / `CHANGELOG.md` / `frontend-structure.md` / 方案文档状态 / 本日志

## 遗留与风险

- 方案 P4 中「删除旧 `feature-selected` 兼容桥」留待下一版本，避免 Agent 工具链断裂；
- 系统覆盖层未在 TOC 建可见节点，按批准方案默认决策执行；
- 未实机浏览器验证，不声称视觉/交互通过。
