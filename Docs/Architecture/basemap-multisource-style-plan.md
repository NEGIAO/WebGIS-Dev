# 底图多源样式合成方案（L3 待批准）

- **日期**：2026-11-29 13:43
- **状态**：已批准并于 V3.7.17 批次实施（2026-11-29 13:43 用户批准）
- **关联版本**：V3.7.17（本批归并统一版本）
- **关联日志**：[2026-11-29-stadia-vector-style-source-mismatch](../LLM_record/26-11/2026-11-29/2026-11-29-stadia-vector-style-source-mismatch.md)

## 1. 背景与目标

V3.7.32 修复了 Stadia 样式源错配，但保留三项遗留：

1. 191 Alidade Bright / 192 Outdoors 的 `global_landcover_v1`、195 Stamen Terrain 的 `terrarium` hillshade 与 `stamen_null` 未渲染——当前定义模型是「一条定义 = 一个 source = 一个 layer」，表达不了样式里的多源合成。
2. 194/195 共用 `stamen-omt` 瓦片 URL，靠 `style=` 查询参数满足「URL 唯一」门禁，属于语义hack。
3. 196 Watercolor 的官方样式是 raster-only，已从矢量分类迁到电子分类；这是**正确分类**，不回迁。

目标：

- 在不回退到栅格的前提下，让上述多源样式在 OL 侧完整渲染（含 landcover / hillshade / symbol）。
- 去掉 `style=` 参数 hack，并让门禁按「URL + styleUrl」判定定义唯一性。
- 保持目录 id / order / preset 引用 / TOC 单条目语义不变。

非目标：

- 不改 Cesium 侧底图加载（多源样式继续仅 OL）。
- 不新增服务端代理，不改 Stadia API Key 管理方式。

## 2. 选定方案：样式驱动图层组（style-driven layer group）

核心思路：**不再手工把样式拆成单个 source**，而是用 `ol-mapbox-style.apply(group, styleUrl)` 让官方库根据样式 JSON 自动创建并编排所有子图层（vector / raster-dem hillshade / symbol 都支持）。定义层只保留「主 source」用于目录元数据、能力探测与兼容旧链路。

### 2.1 定义层

`TileLayerDefinition` 新增可选字段：

```ts
/** 样式含多源时由 apply(group, styleUrl) 合成；主 url/styleSource 仍用于元数据与兼容 */
styleGroup?: boolean;
```

- 191/192/194/195 设 `styleGroup: true`。
- 189/190/193 保持单源路径（避免无谓地重建图层组）。
- 196 已为栅格 xyz，不参与。

`styleGroup` 为 true 时，`url` 仍是主 source 的瓦片模板（194/195 为 `data/stamen-omt/...`），用于目录展示与 `l=` 序号契约；`styleSource` 仍显式声明主源。

### 2.2 OL 加载层

1. `createOlSource.ts`：mvt 分支保持现状；`styleGroup` 不改变 source 创建。
2. `basemapLayerFactory.createVectorTileBasemapLayer(source, options)`：
   - 若 `options.styleGroup` 为真，创建 `ol/layer/Group`，写入 `basemapLayerKind: 'style-group'`、`definitionId`、`styleUrl`、`styleSource` 等元数据，并继承 visible / opacity / zIndex。
   - 立即调用 `apply(group, styleUrl, { accessToken: ... })`，官方库会把样式里的所有 source 解析成子图层挂进 group。
   - 在 apply 完成前 group 为空但元数据完整，TOC 与可见性操作照常工作；失败时降级回当前单源 `VectorTileLayer + resolveVectorTileStyle`，保持可用性。
3. `useBasemapLayerBootstrap.ts` 把 `config.styleGroup` 透传给图层工厂。
4. `replaceLayerSource()` 遇到 `style-group` 类型时走「整体重建」分支，不对 Group 直接 `setSource`。

### 2.3 门禁

`frontend/scripts/check-layer-definitions.mjs` 的「同 URL 重复定义」判定键由 `url` 改为：

- `method !== 'mvt'`：仍用 `url` 唯一；
- `method === 'mvt'`：用 `url + '|' + styleUrl` 唯一。

这样 194/195 可以去掉 `style=` 参数，同时仍能防止真正的重复定义。

### 2.4 水彩分类

196 保留在 `category-electronic.ts`，`method: 'xyz'`。其官方样式没有矢量源，迁回「矢量底图」会制造新的语义错误。本项以「设计澄清」方式关闭，不做代码回退。

## 3. 文件交互图

```mermaid
flowchart TD
    D[category-vector.ts<br/>styleGroup + styleSource + url] --> R[basemapResolver.ts<br/>config 透传]
    R --> B[useBasemapLayerBootstrap.ts<br/>传入 styleGroup]
    B --> F[basemapLayerFactory.ts]
    F -->|styleGroup=true| G[ol/layer/Group<br/>basemapLayerKind=style-group]
    G --> A[apply(group, styleUrl)<br/>ol-mapbox-style]
    A --> L1[openmaptiles 矢量子层]
    A --> L2[global_landcover_v1 子层]
    A --> L3[terrarium hillshade 子层]
    A --> L4[symbol/注记子层]
    F -->|styleGroup=false| V[VectorTileLayer<br/>单源 + resolveStyleSourceId]
    F -.失败降级.-> V
    E[category-electronic.ts<br/>Watercolor xyz] --> X[createRasterBasemapLayer]
```

## 4. 时序图（异步合成）

```mermaid
sequenceDiagram
    participant UI as TOC/用户
    participant Boot as useBasemapLayerBootstrap
    participant Fac as basemapLayerFactory
    participant OMS as ol-mapbox-style
    participant Map as OL Map

    UI->>Boot: 选中 191/192/194/195
    Boot->>Fac: createVectorTileBasemapLayer(source,{styleGroup:true,styleUrl})
    Fac->>Map: 挂载空 Group（元数据/可见性已就绪）
    Fac->>OMS: apply(group, styleUrl)
    OMS->>OMS: 解析 style JSON + TileJSON
    OMS->>Map: 向 Group 追加全部子图层
    UI->>Map: 显隐/透明度操作 Group（合成前后均有效）
```

## 5. 风险与对策

| 风险 | 对策 |
|---|---|
| `apply()` 异步期间用户快速切换底图，旧 group 被延迟填充 | 给 group 写 `disposedAt` 标记；延迟回调命中已移除 group 时直接跳过（对象无 Map 引用，不会显示） |
| `apply()` 失败导致空白 | catch 后调用现有单源路径 `createVectorTileBasemapLayer(..., { styleGroup: false })` 并替换 group 内容 |
| `apply()` 生成的子层超出 40px 移动端基线 | 这些是底图渲染层，无点击目标；不触发移动端控件基线 |
| TOC 把 Group 当成普通图层处理 | Group 设置 `basemapLayerKind: 'style-group'`；现有 `isVectorTileLayer` / `isRasterLayer` 之外的分支按 Group 通用属性处理；若发现不兼容，补一条类型判断 |
| 门禁改动放宽重复定义 | 仅对 `method === 'mvt'` 且 `styleUrl` 同时不同的情形放行，仍拒绝 id/order 重复与栈引用缺失 |

## 6. 验收标准

1. 191/192/194/195 在 OL 侧呈现 Stadia 官方完整样式（含 landcover / hillshade / 注记）。
2. 194/195 URL 不再含 `style=` 参数，图层定义门禁通过。
3. 196 仍位于电子底图且显示真实水彩纹理。
4. 现有 189/190/193 单源矢量路径回归不变。
5. 所有门禁与类型检查通过；浏览器实页由用户复验。

## 7. 实施步骤

1. 写本方案文档并取得批准（当前步骤）。
2. 修改定义层 `types.ts` 与 `category-vector.ts`（styleGroup、去掉 style= 参数）。
3. 修改 `check-layer-definitions.mjs` 唯一性键。
4. 修改 `basemapLayerFactory.ts` / `useBasemapLayerBootstrap.ts`，实现 Group + apply + 降级。
5. 更新日志、CHANGELOG、README 版本与结构树说明，跑全部门禁。
6. 输出交接块并请用户实页复验。
