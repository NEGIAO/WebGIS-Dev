# 2026-11-30 查询源注册回归修复：共享资源图层与矢量瓦片

- **日期与时间**：2026-11-30 17:46
- **任务等级**：L2（V3.7.29 兼容桥清理后的回归修复）

## 问题分析

**核心症状**：用户反馈共享资源加载的矢量图层、矢量瓦片图层点击后无法唤醒属性查询面板。

**根本原因**：
1. TOC 图层节点的 `layer-selected` 事件只调用不存在的 `highlightUserLayer`（源码中无实现），清理兼容桥后没有任何查询事件发出；
2. 矢量瓦片图层（`VectorTileLayer`）在创建时未注册查询源，`matchQuerySource` 找不到注册项，点击要素直接返回 null；
3. 用户矢量图层的标注子图层与主图层 source 不一定一致，matcher 只按 `managedLayerId` 匹配，存在漏配。

## 修改内容

1. `handleLayerSelected` 改为调用 `viewUserLayer`，TOC 图层点击复用统一查询信封展示图层信息。
2. `createVectorTileBasemapLayer` 新增 `registerVectorTileQuerySource`：按 `definitionId` 注册查询源，matcher 支持图层实例/source 一致/definitionId 三种命中方式，resolve 从 MVT 要素属性生成信封并带坐标兜底。
3. 用户图层注册 matcher 增加 source 一致性匹配，覆盖标注子图层。

## 修改原因

- 兼容桥清理后，原本依赖旧事件的隐式路径必须改为显式注册与统一事件；用户反馈证实两条路径被遗漏。

## 影响范围

TOC 图层点击、矢量瓦片点查、共享资源导入图层点查；底图请求与后端零改动。

## 解决方案

**注册优先**：所有可查询图层必须在创建期注册；点击期只查注册表。对旧链路中"隐式可用"的矢量瓦片补注册，对 TOC 点击补显式事件。

## 性能指标

未实测。TOC 点击多一次信封构造；矢量瓦片点查多一次注册表匹配。

## 测试方案

**Agent 已执行**：`npx tsc --noEmit` 0 错误；改动文件 ESLint 通过；结构树 775/775、配置登记 7 项全绿、Vue 范式 73 组件全通过、领域依赖门禁四项全 0；`npm run build` 成功（22.54s）。

**待用户实机验证**：
1. 共享资源加载矢量图层 → 点击 TOC 节点：面板显示图层信息；
2. 点击该图层地图要素：面板显示要素属性；
3. 切换到矢量瓦片底图（MVT）→ 点击要素：面板显示瓦片要素属性；
4. 原有栅格/在线服务/瓦片网格查询不受影响。

## 变更文件清单

- `frontend/src/domains/ol/basemap/composables/basemapLayerFactory.ts`
- `frontend/src/domains/ol/layer/composables/useManagedLayerRegistry.ts`
- `frontend/src/app/composables/useHomeTocAndAttributeActions.ts`
- `README.md` / `CHANGELOG.md` / 本日志

## 遗留与风险

- 矢量瓦片图层重建（如高清策略切换）时旧注册项未显式注销，matcher 按实例匹配不会误命中，但存在注册表累积；
- 未实机验证，不声称交互通过。
