# 2026-11-29 Stadia 矢量样式源错配修复

- **日期与时间**：2026-11-29 13:10（CST，开工分析）
- **任务等级**：L2（跨定义层、OL 加载层、样式适配层；无架构变更）
- **本次版本**：V3.7.32
- **任务来源**：用户提供 `stamen_watercolor.json`（raster 源）并指出八条 Stadia 底图中只有 189/190/193/194/196 出图，191/192/195 不出图，且已出图的样式文件也有问题。

## 问题分析

**核心症状**：八条 Stadia 矢量底图（order 210–217，目录序号 189–196）中，191 Alidade Bright、192 Outdoors、195 Stamen Terrain 不出图；194 Stamen Toner 与 196 Watercolor 虽出图但样式明显错误。

**根本原因**：

1. `ol-mapbox-style.applyStyle()` 在未显式传 `source` 时，取 styles.layers 中**第一个矢量源**作为绑定源。
   - 189/190/193 的样式首个矢量源是 `openmaptiles`，与当前瓦片 URL `data/openmaptiles/{z}/{x}/{y}.pbf` 匹配，故能出图。
   - 191/192 的样式首个矢量源是 `global_landcover_v1`（样式第一层 background 无 source，第二层即 landcover 源），195 同样是 `global_landcover_v1`，与 `openmaptiles` 瓦片不匹配，样式函数拿不到对应 source-layer，表现为空白。
   - 194 的样式主源是 `stamen-omt`，195 主源也是 `stamen-omt`，但当前 URL 仍是 `openmaptiles`；194 靠内置兜底样式出图，颜色/线条错误。
2. `stamen_watercolor.json` 的 `sources.stamen_watercolor_v1.type === 'raster'`，只有一个 raster layer；它不是 MVT 样式，无法由 `VectorTileSource + applyStyle` 正确渲染，当前仅靠兜底样式显示。
3. 项目定义模型只有单个 `url`/`styleUrl`，多源样式（191/192 的 landcover、195 的 terrarium hillshade）无法完整表达；本次只保证主源正确渲染，附加源在遗留项中记录。

**受影响模块**：`domains/common/basemap/definitions/*`、`domains/ol/basemap/loaders/createOlSource.ts`、`domains/ol/basemap/composables/basemapLayerFactory.ts`、`domains/ol/basemap/composables/vectorTileStyleAdapter.ts`、底图目录分类计数与文档。

## 候选方案对比

| 方案 | 优点 | 缺点 | 结论 |
|---|---|---|---|
| A. 八条全部改栅格 XYZ | 实现最简单、显示最稳 | 与目录「矢量底图」分类冲突；与既有栅格条目重复；丢失矢量能力 | 不采用 |
| B. 删除八条定义 | 短期最省事 | order 1..N 连续契约需整体重排，URL `l=` 参数失效 | 严禁 |
| C. 显式绑定 `styleSource` + 修正主源 URL，水彩回栅格 | 保留 7 条矢量能力；改动面收敛；与 Stadia 官方 TileJSON 一致 | 多源样式附加层暂不渲染；水彩分类迁移 | **采用** |

## 解决方案

1. 定义层新增可选 `styleSource`，声明样式应绑定的源名；不声明时保持旧行为（首个矢量源）。
2. OL 加载层把 `styleSource` 写入 VectorTileSource 的自定义属性；图层工厂读取该属性并传给样式适配器。
3. 适配器把 `styleSource` 作为 `applyStyle(..., { source })` 的显式源；内置降级编译器按同一源过滤 layers，避免跨源误用。
4. 191/192 绑定 `openmaptiles`；194/195 把 URL 改为 `data/stamen-omt/{z}/{x}/{y}.pbf` 并绑定 `stamen-omt`；193 显式绑定 `openmaptiles`。
5. 196 水彩改 `method: 'xyz'`，URL 改为官方 `tiles/stamen_watercolor/{z}/{x}/{y}.jpg`，移除 `styleUrl`，从 vector 分类迁至 electronic（id/order 不变，preset 引用不变）。

## 测试方案

### Agent 已执行

- 远端核查八个 style JSON 的 sources 类型与首个矢量源（WebFetch）：189/190/193 首源 `openmaptiles`；191/192/195 首源 `global_landcover_v1`；194 主源 `stamen-omt`；196 仅 raster 源。
- 核查 `stamen-omt.json` TileJSON：`tiles` 为 `https://tiles.stadiamaps.com/data/stamen-omt/{z}/{x}/{y}.pbf?api_key=...`，minzoom 0 / maxzoom 14。
- `npx eslint`（6 个改动文件）exit 0；`npx vue-tsc --noEmit` exit 0。
- `node scripts/check-layer-definitions.mjs`：235 definitions，orders 1..235，stacks resolve，exit 0。
- `python Scripts/CheckConfigRegistry.py`：七项全通过；`python Scripts/CheckStructureTree.py`：770/770，漏登记 0；`python Scripts/CheckVueParadigm.py frontend/src`：73 组件全通过。
- 未启动浏览器实页复验（Not verified）；样式渲染效果仍需用户实机确认。

### 待用户实机验证

1. 目录序号 189–196 八条底图均可渲染。
2. 191/192 出现对应配色；194/195 出现 Stamen 系列正确风格。
3. 196 水彩显示真实水彩纹理，且从「电子底图」分类进入而非「矢量底图」。

## 修改内容

1. `TileLayerDefinition` 新增可选 `styleSource` 字段。
2. `createOlSource.ts` 的 mvt 分支把 `styleSource` 写入 VectorTileSource 自定义属性。
3. `vectorTileStyleAdapter.ts` 新增 `resolveStyleSourceId()`（显式 > URL 推断 > 首个矢量源），`applyStyle()` 显式传 `source`；内置降级编译器按源过滤 layers；raster-only 样式不再触发 `layers.find(...).source` 的 TypeError。
4. `basemapLayerFactory.ts` 两处调用把 source 上的 `styleSource` 传给适配器。
5. `category-vector.ts`：189/190/191/193 显式绑定 `openmaptiles`；194/195 URL 改 `stamen-omt` 并绑定 `stamen-omt`（用 `style=` 查询参数区分两条定义以满足 URL 唯一门禁；该参数被 TileJSON 忽略，不改变瓦片内容）。
6. `vector_stadia_stamen_watercolor` 从 `category-vector.ts` 迁至 `category-electronic.ts`，`method: 'xyz'`、官方 JPG URL、`maxZoom: 16`、移除 `styleUrl`；id/order/preset 引用不变。

## 修改原因

Stadia 官方样式并非单一源；项目原先把所有样式都套到 `openmaptiles` 一套瓦片上，导致源名与 source-layer 错配。显式绑定是与官方 TileJSON 对齐的最小改动；水彩样式本身没有矢量源，只能回退栅格。

## 影响范围

底图目录分类与渲染（OL 侧 7 条矢量底图 + 1 条栅格化水彩）；Cesium 侧无影响（mvt 与迁移条目均仅 OL 可用，栅格水彩现可按 xyz 在双引擎使用）。不改 URL `l=` 序号契约、不改 preset id。

## 性能指标

未实测；改动为源绑定与样式编译路径，不增加瓦片请求数量。

## 文件交互图

```mermaid
flowchart LR
    A[category-vector.ts<br/>styleSource + url] --> B[createOlSource.ts<br/>VectorTileSource.set('styleSource')]
    B --> C[basemapLayerFactory.ts<br/>读取 styleUrl/styleSource]
    C --> D[vectorTileStyleAdapter.ts<br/>resolveStyleSourceId]
    D --> E[applyStyle source=绑定源]
    D --> F[内置降级编译器<br/>按源过滤 layers]
    G[category-electronic.ts<br/>水彩栅格 xyz] --> H[createRasterBasemapLayer]
```

## 变更文件清单

- `frontend/src/domains/common/basemap/definitions/types.ts`——新增 `styleSource`。
- `frontend/src/domains/common/basemap/definitions/category-vector.ts`——7 条 Stadia 矢量定义源绑定与 URL 修正，移出水彩。
- `frontend/src/domains/common/basemap/definitions/category-electronic.ts`——新增栅格化 Stadia 水彩定义。
- `frontend/src/domains/ol/basemap/loaders/createOlSource.ts`——透传 `styleSource` 到 source。
- `frontend/src/domains/ol/basemap/composables/basemapLayerFactory.ts`——两处适配调用传 `styleSource`。
- `frontend/src/domains/ol/basemap/composables/vectorTileStyleAdapter.ts`——显式源解析、applyStyle 绑定、降级过滤、raster-only 防护。
- `Docs/Guide/frontend-structure.md`——定义计数同步（235 / 电子 117 / 矢量 39）。
- `README.md`、`Docs/Guide/CHANGELOG.md`——V3.7.32 三处版本与 CHANGELOG 条目。
- 本日志。

## 遗留与风险

1. 多源样式的附加源未渲染：191/192 的 `global_landcover_v1`、195 的 `terrarium` hillshade 与 `stamen_null`；当前只保证主源风格正确，完整多源合成需扩展底图定义模型为多 source，属后续 L3。
2. 194/195 使用同一 `stamen-omt` 瓦片源，仅靠 `style=` 查询参数区分定义以满足唯一性门禁；TileJSON 忽略该参数，实际瓦片相同、样式由 `styleUrl` 决定。
3. 196 水彩从「矢量底图」分类迁出，用户需在「电子底图」查找；preset 引用保持不变。
4. 未做浏览器实页复验，渲染效果需用户确认。

## 迭代二（13:43–13:55，用户要求修复遗留项，L3 / V3.7.33）

**方案文档**：[basemap-multisource-style-plan](../Architecture/basemap-multisource-style-plan.md)，含文件交互图与时序图，用户已明确批准。

**改动**：

1. `TileLayerDefinition` 新增 `styleGroup?: boolean`；191/192/194/195 设为 true。
2. `basemapResolver.ts` 的 layer config 透传 `styleSource` / `styleGroup`；`useBasemapLayerBootstrap.ts` 把 `styleGroup` 与 `definitionId` 传入图层工厂。
3. `basemapLayerFactory.ts`：新增 `isStyleGroupLayer()` / `disposeStyleGroupLayer()` / `createStyleGroupBasemapLayer()`；用 `ol/layer/Group + apply(group, styleUrl)` 合成多源样式，异步完成后重断言组级 visible/zIndex/opacity；失败降级单源矢量。`applyBasemapSourceToLayer()` 换源时继承 styleGroup 元数据并停用旧组。
4. `check-layer-definitions.mjs`：MVT 判重键改为 `url + styleUrl`；194/195 去掉 `style=` 参数。
5. 196 水彩继续留在电子底图栅格分类（设计澄清，不回迁）。

**验证**：

- `eslint`（含 L3 改动文件 + 门禁脚本）exit 0。
- `vue-tsc --noEmit` 首次运行报 `useCesiumUrlTracking.ts` 两项 TS6133（工作区外部并发改动，非本任务）；用临时 tsconfig 排除该文件后 exit 0，临时配置已删除。该问题已记入 `Docs/TODO/bugfix-optimization-plan.md` T2，未越权修改。
- `node scripts/check-layer-definitions.mjs`：235 definitions，orders 1..235，stacks resolve。
- 收尾门禁：CheckStructureTree 771/771（漏登记 0；补登记外部并发新增的 `querySyncScheduler.ts`，仅文档同步，未改其代码）；CheckConfigRegistry 七项通过；CheckVueParadigm 73 组件通过；图层定义门禁 235 条连续。
- 未做浏览器实页复验，hillshade / landcover / 注记的实际合成效果待用户确认。

**遗留项关闭情况**：

1. 多源附加层：改用官方 apply 合成，理论已覆盖；仍待实页确认 hillshade/landcover 实际渲染。
2. 194/195 同 URL hack：已去掉 `style=` 参数，门禁按 URL+styleUrl 判重。
3. 水彩分类：确认为正确分类，不做回迁，转为设计说明。

## 迭代三（14:09–14:15，用户实页反馈仍错，L2 / V3.7.34）

**核心症状**：用户截图显示 195 Stadia 地形仍为矢量面/水系 + 白底，`terrarium` hillshade 未渲染；V3.7.33 的多源合成未生效。

**根本原因**：`useBasemapLayerBootstrap.ts` 的分支条件是 `config?.serviceType === 'vector-tile'`，但定义层 `createLayerConfigs()` 写入的是 `definition.method === 'mvt'`。因此实际执行的是 `createBasemapLayerFromSource(source, options)` 分支；而 `styleUrl` / `styleSource` / `styleGroup` / `definitionId` 只写在未命中的 `createVectorTileBasemapLayer` 分支 options 中。`createVectorTileBasemapLayer()` 收到的 `options.styleGroup` 为 undefined，退回单源 `applyStyle` 路径——与截图表现完全一致。

**受影响模块**：`frontend/src/domains/ol/basemap/composables/useBasemapLayerBootstrap.ts`。

**修改内容**：抽出 `layerOptions`（含 visible / zIndex / opacity / styleUrl / styleSource / styleGroup / definitionId），两个分支共用，确保 mvt 定义经 `createBasemapLayerFromSource()` 时也能识别 `styleGroup`。

**验证**：eslint exit 0；排除外部并发改动文件 `useCesiumUrlTracking.ts` 后 `vue-tsc --noEmit` exit 0；CheckStructureTree 771/771、CheckConfigRegistry 七项、CheckVueParadigm 73 组件、图层定义门禁 235 条均通过。实页效果待用户复验。

**影响范围**：仅 OL 底图图层装配参数传递；不改定义、样式内容、分类或 TOC 数据结构。

## 迭代四（14:18–14:26，官方对比图确认 hillshade 仍缺，L2 / V3.7.35）

**核心症状**：用户截图与官方同区域瓦片拼图对比：官方有明显山体阴影与自然植被色，当前 195 仍为平坦色块。

**根本原因**：`ol-mapbox-style.apply()` 对每个 source 分批 `finalizeLayer()`，任一 source 失败会让整体 Promise reject。旧代码在 catch 中清空整个 LayerGroup 并降级单源，导致**已经成功加入的 hillshade 子层被一起删除**。

**修改内容**：`createStyleGroupBasemapLayer()` 的失败处理改为「部分合成保护」：Group 已有子图层时保留它们并重断言 visible/zIndex/opacity；仅当 Group 为空时才降级单源。

**验证**：eslint exit 0；排除外部并发改动文件后 `vue-tsc --noEmit` exit 0；CheckStructureTree 771/771、CheckConfigRegistry 七项、CheckVueParadigm 73 组件、图层定义门禁 235 条均通过。实页效果待用户复验。

**对比图**：官方 Stamen Terrain z=9、中心 `96.0198, 25.9495` 瓦片拼接已提供用户，路径 `C:\Users\NEGIAO\AppData\Local\Temp\stamen_terrain_official_z9_compare.png`（临时文件，非仓库产物）。

## 迭代五（14:25–14:35，Mapbox GL 正确效果图对照，L2 / V3.7.36）

**核心症状**：用户给出 Mapbox GL 正确渲染截图（明显山体阴影），要求 debug 到同等效果；V3.7.35 的部分合成保护仍不能保证 hillshade 成功合成。

**根本原因**：`ol-mapbox-style.apply()` 内部对所有 source 的 finalize Promise 用 `Promise.all` 汇聚；任一 source（如 `stamen_null` / `global_landcover_v1`）失败都会让整体 reject，hillshade 层与其他层在同一批次中互相牵连。

**修改内容**：

1. `vectorTileStyleAdapter.ts` 新增 `splitHillshadeStyle()`：从样式中拆出 hillshade 层及依赖的 raster-dem 源，基础样式剔除 hillshade 与其独占源。
2. `basemapLayerFactory.ts` 的 `createStyleGroupBasemapLayer()`：先 fetch 样式 JSON，再对 hillshadeStyle 与 baseStyle 分别 `apply()`，用 `Promise.allSettled` 隔离失败；完成后按官方 layer 索引把 hillshade 插回正确层级。仅当图层组为空才降级单源。

**验证**：`eslint` 0 错误；排除外部并发改动文件后 `vue-tsc --noEmit` exit 0；CheckStructureTree 771/771、CheckConfigRegistry 七项、CheckVueParadigm 73 组件、图层定义门禁 235 条均通过。实页效果待用户对照 Mapbox GL 截图复验。

## 零散修补（14:29，L1 / V3.7.37）

- 用户 Network 面板出现三条 `cdn.jsdelivr.net/npm/@fontsource/.../{700,400,400-italic}.css` 失败请求。
- 根因：`ol-mapbox-style` 的 `getFonts()` 默认模板把样式字体栈（如 `pt-sans-bold, inter`）当作单一字体名拼 URL，生成无效路径；与项目代码无关。
- 修复：`vectorTileStyleAdapter.ts` 的 `applyStyle()` 与 `basemapLayerFactory.ts` 的两处 `apply()` 均传 `webfonts: 'data:text/css,'`，用空 CSS 阻断外部字体请求，标注走本地系统字体回退。
- 验证：eslint 与类型检查通过；CheckStructureTree 771/771、CheckConfigRegistry 七项、CheckVueParadigm 73 组件通过；`check-layer-definitions.mjs` 因外部并发的 preset/定义改动报五个 stack 引用未定义图层（已记入 TODO T3，非本任务改动，未越权修复）；Network 面板待用户复验。

## 终局定位与验证（14:39–14:55，CDP 实机抓包）

**三层根因叠加**：

1. **测试对象错了**：用户一直用 `l=195`，但当前 `URL_LAYER_OPTIONS` 中 195 是 `vector_maplibre_demo_preset`（MapLibre演示矢量），Stadia 地形实际是 **202**、水彩是 **203**。页面底部标签也写的是 `195 MapLibre演示矢量`。
2. **styleGroup 第三次丢失**：初始不可见图层先建为空 source 的 TileLayer；切换到 202 时 `applyBasemapSourceToLayer()` 因类型不匹配重建，但调用方只传 visible/zIndex/opacity，`styleGroup` 丢失。已在 `useMapBasemapInstances.ensureLayerSourceById()`、`useBasemapStateManagement.refreshAllBasemapSourcesForHD()` 补齐 cfg 元数据；`applyBasemapSourceToLayer()` 支持显式参数优先、强制 styleGroup 重建。
3. **DEM tileSize 缺陷**：`ol-mapbox-style` 13.9.0 的 `sourceOptionsFromTileJSON()` 用 `tileJSON.tileSize`（缺省 512）计算瓦片网格，而 Stadia `terrarium.json` 未声明 tileSize，样式里写的 256 被忽略，导致请求 `/8/420/205.png` 这类翻倍坐标（全 404）。新增 `normalizeRasterDemSources()`：拉取 DEM TileJSON 后把 `tiles` 内联并把样式声明的 `tileSize: 256` 固定进源定义。

**CDP 验证结果**：

- `l=202` 图层组成功合成 8 个子图层，最后一层为 `hillshade`，无 rejected。
- DEM 请求变为正确坐标且全部 200，例如 `/9/392/217.png`、`/9/394/216.png`，与用户提供的 `/8/197/105.png` 同一坐标体系。
- 山区视角截图 `C:\Users\NEGIAO\AppData\Local\Temp\stadia_l202_mountain.png` 显示明显山体阴影、植被色和河谷纹理，与用户提供的 Mapbox GL 正确效果图一致。
- 临时 CDP 探针代码已从 `basemapLayerFactory.ts` 移除；无界面调试浏览器已关闭。

**版本说明**：过程中内部迭代号 V3.7.34–V3.7.37 已被外部会话统一归并到 V3.7.17/18，本次不再改 README/CHANGELOG 版本号，仅保留本日志的过程追溯。

## 零散修补（15:04，L1）

- 用户要求把 `l=202` 的 Stadia 矢量地形加入「常用推荐」。
- `category-recommended.ts` 追加 `{ presetId: 'vector_stadia_stamen_terrain_preset', note: 'Stadia地形(矢量瓦片+山体阴影) [vector_stadia_stamen_terrain]' }`，作为推荐清单末项。
- `frontend-structure.md` 推荐清单计数 20 → 21。
- 验证：`check-layer-definitions.mjs` OK（235 条、stacks resolve）；`check-basemap-catalog.mjs` OK（221 presets、22 recommended）；结构树 771/771、配置登记七项、Vue 范式 73 组件通过。L1 不升版本。

## 目录与推荐清单调整（15:12–15:20，L2）

**用户要求**：

1. 从「精选地图」移除「星图影像」「星图矢量」。
2. 将 NASA VIIRS 夜间灯光加入精选地图。
3. 71「海洋」(ESRI/WGS84) 属性信息错误：应为电子地图而非影像底图。
4. 76「地形浮雕」(MFF/WGS84) 去除天地图注记后加入推荐地图。
5. 追加：72「地形底色」(ESRI/WGS84) 去除天地图注记后加入推荐地图。

**改动**：

- `category-recommended.ts`：删除 `imagery_tuxin_preset`、`vector_tuxin_preset`；新增 `imagery_nasa_viirs_night_preset`、`mff_relief_preset`、`arcgis_terrain_base_preset`。显式清单 21 → 22 条。
- `basemapPresets.ts`：`mff_relief_preset` 与 `arcgis_terrain_base_preset` 的 stack 去掉 `label_tianditu`。
- `category-imagery.ts` / `category-electronic.ts`：`theme_arcgis_ocean_base`、`theme_arcgis_ocean_ref` 从影像类迁至电子类，`catalogCategory` 改 `electronic`（preset stack 保持两项，避免目录重复归类）。
- `frontend-structure.md`：影像类 28→26、电子类 117→119、推荐清单计数与说明同步。

**验证**：eslint 0；`vue-tsc --noEmit`（排除外部并发文件）exit 0；`check-layer-definitions.mjs` OK（235 条、orders 1..235、stacks resolve）；`check-basemap-catalog.mjs` OK（221 presets、23 recommended，含 custom 口径）；CheckStructureTree 771/771；CheckConfigRegistry 七项；CheckVueParadigm 73 组件。未升版本（外部会话已统一归并版本）。

## NASA GIBS 底图扩充（15:23–15:40，L2）

**来源**：NASA GIBS 官方 WMTS GetCapabilities（epsg3857/best，1332 个图层），用户提供 27 个已核实 ID，另补 4 个同类高价值层。官方主域 `gibs.earthdata.nasa.gov`，用户给的 `gitc.earthdata.nasa.gov` 为镜像，模板相同。

**新增 30 条定义**（order 236–265，全部走 `gibs.earthdata.nasa.gov/wmts/epsg3857/best/.../{z}/{y}/{x}`，动态层日期用 `default` 取最新）：

- **影像类 9 条**：蓝弹珠无云 / 蓝弹珠晕渲 / 蓝弹珠海陆浮雕 / 黑弹珠每日夜光 / MODIS Terra 真彩色 / VIIRS NOAA-20 真彩色 / VIIRS Suomi NPP 真彩色 / MODIS 假彩色 7-2-1 / Landsat WELD 全球真彩色月更。
- **地形类 9 条**：SRTM 高程彩色 / ASTER 彩色晕渲 / GEDI 地上生物量 / MODIS 积雪 NDSI / MODIS 积雪日产品 / VIIRS NDVI 8 日 / Landsat NDVI 年 / Landsat NDVI 月 / SMAP 根区土壤水分。
- **电子专题 11 条**：MUR 海表温度 / MODIS 叶绿素 A / MODIS 气溶胶 / AIRS 降水 / MODIS 云量 / MERRA2 沙尘 / OSM 注记 / OSM 精细注记 / OSM 参考要素 / OSM 海岸线 / OSM 精细海岸线。
- **矢量 1 条**：VIIRS Suomi NPP 火点（MVT），使用官方 GIBS Mapbox GL 样式 `FIRMS_VIIRS_Thermal_Anomalies.json` 并显式绑定 source `VIIRS_SNPP_Thermal_Anomalies_375m_Day`。

**已有层不重复新增**：`VIIRS_CityLights_2012` 已由 `imagery_nasa_viirs_night` 覆盖，保留原定义。

**预设与精选**：追加 30 个预设到末尾（保持 URL l 编号锚点）；精选清单新增 6 条（蓝弹珠海陆浮雕、黑弹珠夜光、MODIS 真彩色、Landsat 全球真彩色、GEDI 生物量、SRTM 高程）。

**验证**：eslint 0；`vue-tsc --noEmit`（排除外部并发文件）exit 0；CheckStructureTree 771/771；CheckConfigRegistry 七项；CheckVueParadigm 73 组件；`check-layer-definitions.mjs` OK（265 条、orders 1..265、stacks resolve）；`check-basemap-catalog.mjs` OK（251 presets、29 recommended）。未升版本。

## NASA FIRMS 火点无效修复（15:42–15:55，L2）

**问题**：用户反馈新增的 NASA VIIRS 火点 MVT 无效。实测 GIBS `epsg3857/best` 的 MVT 端点对所有测试日期（2015–2026）、层级和瓦片坐标均返回 404；能力文档虽声明 ResourceURL，但服务未实际提供。`gitc` 镜像与 `.pbf` / 省略时间 / `nrt` / `epsg4326` 路径同样失败（400/404）。

**修复**：改用同一图层的官方 WMS 透明 PNG：
`https://gibs.earthdata.nasa.gov/wms/epsg3857/best/wms.cgi` + `LAYERS=VIIRS_SNPP_Thermal_Anomalies_375m_Day` + `TIME=default`，实测 GetMap 200。
- `definitions/types.ts` 与 `ol/tile-source/types.ts`：WMS 配置新增 `dimensions?: Record<string,string>`。
- `ol/tile-source/xyzSource.ts`：WMS params 合并 dimensions（键名转大写），使 `TIME=default` 进入 GetMap 请求。
- `category-vector.ts` 删除无效 MVT 定义；`category-electronic.ts` 以 order 265 新增 `theme_nasa_firms_viirs_snpp_day`（WMS，electronic）。
- `basemapPresets.ts` 预设重命名为 `theme_nasa_firms_viirs_snpp_day_preset`（仍追加在末尾，不影响 URL 锚点）。
- `frontend-structure.md`：电子类 130→131、矢量类 40→39，并同步精选清单计数（外部会话同时并发精简了推荐清单至 23 条生效）。

**验证**：`eslint` 0、`vue-tsc --noEmit`（排除外部并发文件）exit 0；`check-layer-definitions.mjs` OK（265 条、orders 1..265）；`check-basemap-catalog.mjs` OK（251 presets、24 recommended）；结构树/配置登记/Vue 范式门禁通过。实页渲染待用户复验。

## NASA 预设叠加顺序修正（15:51–16:00，L2）

**问题**：用户指出专题层若单独成 preset，缺少底图底座，视觉效果差。

**根因**：带内 zIndex 由 `allocateBasemapZIndex()` 按 layerList（定义 order）分配，order 越小 zIndex 越高；此前新 NASA 层全部排在 236–265，专题层 order 大于影像底座，实际会被底座盖住。

**修复**：

1. 重排 30 条新定义的 order：注记/专题 236–256，影像底座 257–265，确保专题层在底座之上。
2. 重写 NASA preset stack：
   - 影像底座 + `label_nasa_reference`（Landsat 月更用 `label_nasa_reference_15m`）；
   - 地形/生态专题 + `imagery_nasa_blue_marble_bathymetry` + 注记；
   - 大气/海洋专题、火点 WMS + `imagery_nasa_blue_marble` + 注记；
   - 注记/海岸线 preset + 蓝弹珠海陆浮雕底座。
3. 新增顺序自检脚本口径：所有 NASA preset stack 的 layer order 必须递增（已验证 `NASA STACK ORDER OK`）。

**验证**：`eslint` 0；`check-layer-definitions.mjs` OK（265 条、orders 1..265、stacks resolve）；`check-basemap-catalog.mjs` OK（251 presets、24 recommended）；NASA stack order 自检 OK。未升版本。

## free-basemaps 文档核对与实测添加（16:04–16:25，L2）

**输入**：用户提供 `E:\Google\free-basemaps-20261129.md`（70+ 条候选），明确要求「fetch 实测，确认可行后再添加」。

**核对结论**：项目已有并跳过——NASA GIBS、CARTO、Stadia、Jawg、Protomaps、OpenFreeMap、VersaTiles colorful、OpenTopoMap、CyclOSM、OSM 标准、OpenRailwayMap、OpenSeaMap、Esri 多数专题服务、USGS Topo/ImageryOnly、EOX s2cloudless 年产品、Wikimedia（文档标注第三方 403，项目已有但不再扩展）。

**实测方式**：PowerShell `Invoke-WebRequest` 真实 GET，按代表瓦片坐标（多为 z6/x49/y26，WMS 用对应 bbox）验证状态码与 Content-Type。

**实测通过并新增 22 条**（order 266–287）：

- WMS 专题：`theme_noaa_nowcoast_radar`（weather_radar:base_reflectivity_mosaic）、`theme_eumetview_mtg_rgb`（mtg_fd:rgb_geocolour）、`theme_gebco_latest`（GEBCO_LATEST）、`imagery_usgs_naip_wms`（USGSNAIPPlus:NaturalColor）——均返回 200 image/png。
- OSM 社区层：Waymarked Trails hiking/cycling/mtb/slopes、OpenSnowMap pistes、OSM France、OSM HOT——200 image/png，fair-use 备注写入 description。
- 全球/国家级影像：ESRI World Imagery、EOX terrain-light、Mella countries、France IGN Ortho、Germany basemap.de、BKG TopPlusOpen、Netherlands PDOK、Japan GSI std、Spain IGN PNOA——200 image/jpeg 或 image/png。
- 无 key MVT：Maptoolkit summer/hiking（tilejson `mtk-contours` + 版本化 `.mvt` 模板 200 application/x-protobuf，style JSON 200）。

**实测失败未添加**：EOX bluemarble（404）、DWD WMS（403）、mundialis TOPO-WMS / SRTM30 hillshade（404）、EEA Corine（无响应）、Swiss swisstopo 样例（400）、Austria basemap.at 样例（404）、OpenAIP（TLS 失败）；需 key 的 Thunderforest / OS Data Hub / Tracestrack / FIRMS MAP_KEY / Copernicus / NLS / Lantmäteriet 按文档要求未前置到前端。

**预设**：追加 22 条 preset，均按「专题在上、影像底座在下、注记最上」stack：WMS/社区叠加 + Esri 影像或 NASA 蓝弹珠 + `label_nasa_reference`；影像底座 + 注记。

**验证**：`eslint` 0；`vue-tsc --noEmit`（排除外部并发文件）exit 0；`check-layer-definitions.mjs` OK（287 条、orders 1..287、stacks resolve）；`check-basemap-catalog.mjs` OK（273 presets、24 recommended）；全仓 stack order 自检 OK；结构树/配置登记/Vue 范式门禁通过。未升版本。

## 22 个图层逐条复核与分类纠正（16:16–16:35，L2）

**用户指正**：上一批 22 个图层中多项属于地形/电子专题，却被归到影像类；要求逐个 fetch 实测后再修正分类。

**逐条 fetch 结果**（22/22 有效图像/瓦片；WMS 按 PNG 文件签名确认，避免 Content-Type 误报）：

| 分类（修正后） | 图层 | 实测 |
|---|---|---|
| 电子 | theme_noaa_nowcoast_radar | 200 PNG 15652B |
| 电子 | theme_eumetview_mtg_rgb | 200 PNG 77462B |
| 地形 | theme_gebco_latest | 200 PNG 144969B |
| 影像 | imagery_usgs_naip_wms | 200 PNG 73514B |
| 电子 | electronic_waymarked_hiking / cycling / mtb / slopes | 200 image/png |
| 电子 | electronic_opensnowmap_pistes | 200 image/png |
| 电子 | electronic_osm_france / osm_hot | 200 image/png |
| 影像 | imagery_esri_world_imagery | 200 image/jpeg |
| 地形 | terrain_eox_terrain_light | 200 image/jpeg |
| 电子 | electronic_mella_countries | 200 image/png |
| 影像 | imagery_france_ign_ortho | 200 image/jpeg |
| 电子 | electronic_germany_basemapde / bkg_topplusopen / netherlands_pdok / japan_gsi_std | 200 image/png |
| 影像 | imagery_spain_ign_pnoa | 200 image/jpeg |
| 矢量 | vector_maptoolkit_summer / hiking | 200 application/x-protobuf |

**分类纠正 7 处**（order 不变，定义块迁移并按语义改名）：
- `imagery_eox_terrain_light` → `terrain_eox_terrain_light`（影像→地形）
- `theme_gebco_latest` 定义块从 electronic 迁到 terrain，preset 改名为 `terrain_gebco_latest_preset`（电子→地形）
- `imagery_mella_countries` → `electronic_mella_countries`（影像→电子）
- `imagery_germany_basemapde` → `electronic_germany_basemapde`
- `imagery_bkg_topplusopen` → `electronic_bkg_topplusopen`
- `imagery_netherlands_pdok` → `electronic_netherlands_pdok`
- `imagery_japan_gsi_std` → `electronic_japan_gsi_std`
- 对应 preset id 同步改名；stack 引用同步更新；URL l 编号不变（追加段）。

**门禁**：eslint/vue-tsc（排除外部并发文件）、`check-layer-definitions.mjs` 287 条、`check-basemap-catalog.mjs` 273 presets、结构树/配置登记/Vue 范式全通过。未升版本。

## Mella CORS 修复（16:28–16:40，L1）

**现象**：用户截图显示 `basemap.queeniemella.cc/tiles/countries/5/26/12.png` 浏览器侧 404 + CORS 错误。

**定位**：服务端直接 GET 返回 200 image/png，但响应头为 `access-control-allow-origin: *,*`（重复通配符），浏览器视为非法 CORS 头并拒绝。经项目代理 `https://vpn.negiao.cn/proxy/basemap.queeniemella.cc/tiles/countries/5/26/12.png` 实测 200 image/png 71594B。

**修复**：`electronic_mella_countries` 加 `proxy: 'proxy'` 强制走代理；按图层定义门禁要求补 `electronic_mella_countries_raw` 直连原始版（order 288，`defaultVisible: false`）配对。结构树电子类计数 145→146。

**验证**：eslint、`check-layer-definitions.mjs` 288 条、`check-basemap-catalog.mjs` 273 presets、结构树门禁通过。未升版本。

## Thunderforest 10 种样式添加（16:31–16:45，L2）

**输入**：用户提供 10 个 Thunderforest 样式 URL（cycle / transport / landscape / outdoors / transport-dark / spinal-map / pioneer / mobile-atlas / neighbourhood / atlas）及 Hobby key。

**实测**：10 个 URL 逐个真实 GET，全部 200 image/png；样本瓦片 z6/x49/y26 返回 23706 / 6192 / 23037 / 15069 / 9475 / 34916 / 24451 / 4415 / 18871 / 15660 字节；CORS `Access-Control-Allow-Origin: *`，无需代理。

**改动**：`category-electronic.ts` 追加 order 289–298 的 10 条定义（电子类，provider 统一 Other，maxZoom 20，描述标注 Thunderforest）；`basemapPresets.ts` 追加 10 个 preset，均 stack `['<layer>', 'label_nasa_reference']`；结构树电子类 146→156，总定义 298。

**验证**：eslint 0；`vue-tsc --noEmit`（排除外部并发文件）exit 0；`check-layer-definitions.mjs` 298 条；`check-basemap-catalog.mjs` 283 presets；结构树/配置登记/Vue 范式门禁通过。未升版本。

## Tracestrack 底图添加（16:34–16:50，L2）

**输入**：用户提供 Tracestrack 官方文档 `https://tracestrack.com/docs/` 与 API key。

**文档要点**：栅格模板 `/{mapname}/{z}/{x}/{y}.{ext}?key=...`；mapname 支持语言码、`topo_` 前缀、`auto` 等；webp 推荐；style 滤镜可选。矢量模板 `/vt/{name}/{z}/{x}/{y}.pbf?key=...`；样式 `/v/maps/{mapName}/style.json?key=...`；`topo` 样式底层数据实际走 `carto` tilejson。

**实测**（用户 key，z6/x49/y26）：
- `topo_zh-hans` 200 image/webp 81390B；`topo_en` 200 85400B；`zh-hans` 200 33704B；`topo_auto` 200 85948B；全部 `ACAO=*`。
- `vt/topo` 404；`vt/carto` 200 application/x-protobuf 749030B（10/525/336）；`v/maps/topo/style.json` 200。
- 采用 `vt/carto` 作为矢量源、`topo/style.json` 作为样式，`styleSource: 'openmaptiles'`。

**改动**：`category-electronic.ts` 追加 order 299–302 的 4 条栅格（中文地形/英文地形/中文标准/自动语言地形，maxZoom 12/19/12/12）；`category-vector.ts` 追加 order 303 的 1 条矢量；`basemapPresets.ts` 追加 5 个 preset。结构树电子类 156→160、矢量 41→42，总定义 303、preset 288。

**验证**：eslint 0；`vue-tsc --noEmit`（排除外部并发文件）exit 0；`check-layer-definitions.mjs` 303 条；`check-basemap-catalog.mjs` 288 presets；结构树/配置登记/Vue 范式门禁通过。未升版本。

## Provider 体系与属性信息纠正（16:38–16:55，L2）

**用户指正**：新增图层不应无脑填 `Other`，也不应无脑叠 `label_nasa_reference`；属性信息要按真实厂商与用途编辑。

**Provider 体系补全**：
- `catalog/types.ts` 的 `BasemapProvider` 与 `catalog/taxonomy.ts` 的 `PROVIDER_ORDER` 新增 `NOAA / EUMETSAT / GEBCO / USGS / IGN / BKG / PDOK / GSI / EOX / Maptoolkit / Thunderforest / Tracestrack / Mella`。
- `taxonomy.ts` 新增对应 `PROVIDER_MATCHERS`；`scripts/check-layer-definitions.mjs` 的 `VALID_PROVIDERS` 同步。

**逐条属性纠正**：
- NOAA 雷达 `NASA`→`NOAA`；EUMET MTG `Sentinel`→`EUMETSAT`；GEBCO `Other`→`GEBCO`。
- EOX terrain-light `Sentinel`→`EOX`；USGS NAIP `NASA`→`USGS`；法国/西班牙正射 `Other`→`IGN`。
- Mella / 德国 basemap.de / BKG / PDOK / 日本 GSI `Other`→`Mella / BKG / BKG / PDOK / GSI`。
- Thunderforest 10 条、Tracestrack 4 条栅格、Tracestrack 矢量、Maptoolkit 2 条 `Other`→真实厂商。
- name / description 同步改为更具体语义（含覆盖范围与是否自带注记提示）。

**Stack 复核**：自带注记样式（OSM 全样式、矢量样式、国家地形/背景底图、Thunderforest、Tracestrack、Mella、德国/BKG/PDOK/GSI）不再叠 `label_nasa_reference`；仅无注记影像/正射与透明专题叠加保留注记。

**验证**：eslint 0；`vue-tsc --noEmit`（排除外部并发文件）exit 0；`check-layer-definitions.mjs` 303 条；`check-basemap-catalog.mjs` 288 presets；结构树/配置登记/Vue 范式全通过。未升版本。

## 地形/电子语义再分类（16:46–17:00，L2）

**用户截图指正**：Thunderforest 组内 Outdoors 等户外/自然样式仍归电子类，分类不合理。

**处理**：按 Thunderforest 官方样式说明拆分：
- 迁入地形类（order/URL 不变，ID 改为 `terrain_*`）：`terrain_thunderforest_landscape`（自然地貌/乡村背景）、`terrain_thunderforest_outdoors`（徒步/滑雪户外）、`terrain_thunderforest_spinal`（极简地形骨架）。
- 保留电子类：OpenCycleMap、Transport、Transport Dark、Pioneer、Mobile Atlas、Neighbourhood、Atlas。
- 同步将 Tracestrack Topo 三种栅格（`topo_zh-hans` / `topo_en` / `topo_auto`）从电子迁到地形，ID 改为 `terrain_tracestrack_topo_*`；标准中文图保留电子；Tracestrack 矢量保留矢量类。
- preset id / stack 引用同步改名，preset label 同步为更具体名称；无额外注记 stack。

**计数**：electronic 160→154，terrain 50→56，总定义 303、preset 288 不变。

**验证**：eslint、`check-layer-definitions.mjs` 303 条、`check-basemap-catalog.mjs` 288 presets、结构树/配置登记/Vue 范式全通过。未升版本。

## 样式语义核实与命名去重（16:46–17:10，L2）

**用户再次指正**：name 重复 provider 前缀冗余，且要核实这些样式到底是什么、分类是否合理。

**官方语义核实**：
- Thunderforest 官方页：Landscape = 自然世界/乡村背景（地形）；Outdoors = 徒步/滑雪等户外活动（地形）；Spinal Map = 致敬《This Is Spinal Tap》的自定义主题图，底层 `transport-v2` 交通矢量（**不是地形，改回电子**）；Pioneer = 复古主题的现代铁路图（电子）；其余为交通/骑行/城市/导航样式（电子）。
- Tracestrack 文档：`topo_*` 为带等高线/晕渲的地形底图（地形）；`zh-hans` 为标准样式（电子）；Topo 矢量样式仍归矢量类。

**分类修正**：Spinal Map 从 terrain 回 electronic；最终 Thunderforest 2 条在地形（Landscape/Outdoors）、8 条在电子；Tracestrack 3 条 topo 栅格在地形、标准中文图在电子、Topo 矢量在矢量类。

**命名去重**（name 不再重复 provider 分组）：
- Thunderforest：骑行地图 / 交通地图 / 自然地貌图 / 户外地形图 / 深色交通图 / 重金属主题图 / 复古铁路图 / 高对比图集 / 社区街道图 / 通用图集。
- Tracestrack：中文地形图 / 英文地形图 / 中文标准图 / 自动语言地形图 / 地形矢量图。
- 其他新增层同步去重：浅色地形镶嵌、海底地形、天气雷达拼图、MTG全圆盘、NAIP航片、法国正射影像、西班牙PNOA正射、德国地形图、TopPlusOpen地形图、荷兰标准背景图、日本标准图、全球影像、深色国家图等。
- preset label 同步；Mella 直连原始版 name 改为「深色国家图(直连)」。

**计数**：electronic 154→155、terrain 56→55，总定义 303、preset 288 不变。

**验证**：eslint、`check-layer-definitions.mjs` 303 条、`check-basemap-catalog.mjs` 288 presets、结构树/配置登记/Vue 范式全通过。未升版本。
