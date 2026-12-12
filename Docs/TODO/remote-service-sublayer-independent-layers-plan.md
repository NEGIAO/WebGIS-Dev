# 在线服务子图层独立渲染与统一排序

> 起草：2026-08-25 · 更新：2026-12-12
> 状态：🔵 实施中（代码与自动化回归完成，真实图源与 GPU 验收待完成）
> 实施依据：[遗留第二批方案](2026-12-12-legacy-todo-followthrough-plan.md) · [现行架构](../Architecture/2026-12-12-auth-and-remote-sublayer-boundaries.md)

## 问题与方案取舍

原稿将“一子层一注册记录”作为独立显隐、排序与透明度的必要条件；现行双引擎已支持单服务记录下的多句柄，继续展开记录会改变稳定 TOC id、URL 恢复语义及服务级查询去重。因此采用一服务一记录、多子层渲染句柄，原稿拟增 registerRemoteServiceStack/subLayerName/stackOrder 不再是待实施 API。

## 已实施

- [x] WMS、WMTS、ArcGIS 动态服务按所选子层创建独立请求与渲染句柄。
- [x] WMS 在注册时按初始 LAYERS 建立按名样式映射并逐层传递，子集/重排/删除不漂移，样式变化重建图源；旧 ArcGIS 无子层元数据记录保留整服务渲染。
- [x] selectedIds 表达显隐，layerOrder 头部表示视觉最上层；两个引擎按同一序列堆叠。
- [x] sublayerOpacities 表达独立透明度，有效值为服务 opacity × 子层 opacity。透明度变动只更新句柄。
- [x] TOC 仅为具备独立句柄的子层开启透明度能力。
- [x] 移除叶子会删除元数据，最后子层移除会注销服务；重注册裁剪已失效透明度键。
- [x] 服务级 identify 注册保持单份，避免按句柄重复注册。
- [x] remoteSublayerRendering.test.ts 的 10 项回归通过（OL 使用真实 Layer/Source，Cesium 使用注入 Provider，非真实 GPU）。

## 相关代码

- frontend/src/domains/common/basemap/remoteServices.ts：状态、顺序、能力与有效透明度。
- frontend/src/domains/common/basemap/remoteServiceNodeBuilder.ts：TOC 叶子能力。
- frontend/src/app/composables/useHomeTocAndAttributeActions.ts：服务/子层动作解析。
- frontend/src/domains/ol/services/olRemoteServiceAdapter.ts：OL 独立图层。
- frontend/src/domains/cesium/services/cesiumRemoteServiceAdapter.ts：Cesium 独立 imagery。

## 待验收及能力边界

- [ ] 对真实 WMS/WMTS/ArcGIS 动态服务检查显隐、拖序、样式、透明度、删除、切引擎与 identify。
- [ ] 比较 WMS 拆分前后请求量与服务端组合样式差异，关注限频和地图吞吐。
- MVT 的 source-layer 与 ArcGIS 缓存图层保持原能力限制，不等同于独立物理子层。
- capabilities 协议服务仍采用既有会话生命周期；本次不新增其刷新持久化承诺。
