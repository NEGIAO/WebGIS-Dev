# CesiumToolPanel 与统一 TOC 能力对账

> 起草：2026-08-25 · 更新：2026-12-12
> 状态：🔵 实施中（现行能力核验与残留契约修复完成，实机验收待完成）
> 前置：[统一图层管理](../Architecture/cesium-unified-layer-management.md) · [本批方案](2026-12-12-legacy-todo-followthrough-plan.md)

## 对账结论

原稿建议重新新增的高程、材质、重定位、拉伸能力已存在于共享 TOC。继续按旧稿重做会重复建设。本轮保留有用的数据卡片与导入入口；两处入口共用注册表，不因“迁移”标题删掉既有用户操作。

| 原项 | 当前证据与处置 |
|---|---|
| B1 叠加层定位/透明度 | 原方法虽已存在，但 FlyTo 仅告警，透明度复用 overlay-toggle 且父层忽略 opacity。本轮改为仅有 flyTo/setOpacity 实际能力回调时显示并调用控件；当前四类开关不再显示无效滑杆。不宣称新增这些叠加层的透明度渲染能力 |
| B2/B3 旧 Ion prop/emit | 移除面板无消费者的 customIonHeightOffset/customIonTilesetReady prop、getter、emit 及父模板绑定；customIonLayer 内部实际使用的高程状态保持原样 |
| B4 孤儿范围采样 | 当前 CesiumToolPanel 中已无 setSampledRange/request-range-sample 契约，无需重复删除 |
| B5 重复 success 条件 | 现行为 success 或 info，已修复 |
| B6 硬编码输入默认值 | 当前面板无 5115505 默认值，已消除 |

## 已存在的共享 TOC 链路

~~~mermaid
flowchart LR
  NODE[cesiumLayerNodeBuilder] --> TREE[TOCTreeItem 高程/材质控件与动作]
  TREE --> ACTION[cesiumTocActions]
  ACTION --> STORE[cesiumLayers store]
  STORE --> ADAPTER[useCesiumLayerAdapter]
  ADAPTER --> TERRAIN[统一贴地策略 / 数据导入显示]
  ADAPTER --> HANDLER[重定位 / 栅格拉伸处理]
~~~

- cesiumLayerNodeBuilder.ts 按实际数据类型提供 setHeight/setMaterial/reposition/stretchHeight。
- TOCTreeItem.ts/.vue 已有高程与材质控件，cesiumTocActions.ts 分流共享动作。
- cesiumLayers.ts 的 adapter 接口与 store 方法已存在。
- useCesiumLayerAdapter.ts 注册真实 setBaseHeight、材质、重定位与拉伸处理，不只停留在接口声明。
- CesiumContainer.ts 组合数据导入处理器；远程服务经共享 remoteServices 走双引擎适配。

## 验收清单

- [x] 逐项核验上述代码和绑定。
- [x] 修复无效控件的能力暴露与废弃面板 prop/emit。
- [ ] 真实 WebGL 检查三维数据显隐、透明度、FlyTo、删除、高程、材质、GLTF 重定位、栅格拉伸。
- [ ] 切换引擎检查在线服务状态；桌面与触屏检查右键菜单、滑杆和下拉交互。

逐体贴地不是上述整体高程操作的等价物，见 [逐体贴地方案](2026-11-08-per-model-terrain-clamp-plan.md)。
