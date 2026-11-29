# 底图预设 stack 顺序与注记叠加修复（专题叠加层压底 / 矢量瓦片重复注记）

- **日期与时间**：2026-11-29 16:11（16:20 追加注记复核）
- **任务等级**：L2
- **任务来源**：用户核对 V3.7.21 NASA 图层组与 2026-11-29 新增候选时指出「stack 好像搞反了」；随后复核未提交改动，指出「preset 别无脑叠加，矢量瓦片不要叠注记」
- **版本说明**：按用户明确指令，本批暂存区所有改动统一归并为 **V3.7.18**（原并行会话顺延号 V3.7.19 作废）。注记复核针对同一批未提交改动，不另升版本。

## 问题分析

### 核心症状

`basemapPresets.ts` 中一批「专题/叠加层 + 影像底座 + 注记」预设的 `stack` 把专题层写在底座之前，按现有渲染语义会导致：

- 透明专题层（海温、叶绿素、气溶胶、火点、天气雷达、徒步/骑行路线等）位于不透明影像底座**下方**，视觉上完全不可见；
- 只剩底座 + 注记，用户会误以为该预设无专题内容或接口失效。

### 根本原因

1. **stack 的真实语义是「底 → 顶」**：`resolvePresetLayerIds()` 保序返回；OL 侧 `reorderLayerListForActivation()` 将其整体反转写入 `layerList`（列表 index 0 = 更高 zIndex，见 `MapContainer.ts:345-347` 注释与 `zIndexBands.ts`）。Cesium 侧 `buildCesiumImageryProvidersForPreset()` 按数组顺序返回 Provider，`useCesiumLayers.ts:467-470` 依次 `addImageryProvider`（后加 = 更上层）。双引擎一致：**数组越靠后，渲染越靠上**。
2. **`order` 不是 zIndex**：`TileLayerDefinition.order` 仅用于原始定义顺序、目录排序与 URL `l` 参数 1-based 编号契约（`definitions/types.ts:40-41`）；真正的层带由 `zBand` 决定（缺省 `basemap`），带内 z 由列表顺序分配。原注释「order 236-256 低于影像底座 257-265，带内 zIndex 更高」把 `order` 误当成 z 序来源，是这批 stack 写反的直接诱因。
3. **这批 NASA/OSM 注记层未声明 `zBand: 'label'`**，不会进入 150+ 标注带兜底置顶；即使 stack 中位于最后，也仍依赖 stack 顺序。因此顺序错误不会被 zBand 机制自动纠正。

### 受影响模块

- `frontend/src/domains/common/basemap/basemapPresets.ts`（唯一代码改动点）
- 影响双引擎底图加载：OL `MapContainer` 激活重排、Cesium `useCesiumLayers` Provider 叠加顺序
- 不涉及 definitions、代理、纠偏、URL 编号与目录分类

### 受影响预设（21 条）

| 分组 | 预设 |
|---|---|
| NASA 地形/生态专题（7） | GEDI生物量、MODIS积雪、MODIS积雪(日)、VIIRS植被指数、Landsat植被年产品、Landsat植被月产品、SMAP土壤水分 |
| NASA 海洋/大气专题（7） | MUR海表温度、MODIS叶绿素、MODIS气溶胶、AIRS降水、MODIS云量、MERRA2沙尘、VIIRS火点 |
| 2026-11-29 新增（7） | NOAA天气雷达、EUMETSAT全圆盘、徒步/骑行/山地车/滑雪道路线叠加、OpenSnowMap雪道 |

> 对照：纯影像预设（`[影像, 注记]`）、注记/要素预览预设（`[叠加, 底座]`）顺序本身正确，不在修改范围。
>
> 注：随后用户复核指出「矢量瓦片不能无脑叠注记」，另修正 9 条自带注记底图的重复叠加，见下文「追加复核」；本批合计修正 30 条预设。

## 解决方案

候选方案：

1. **调整 stack 顺序（选定）**：改为 `[底座, 专题/叠加, 注记]`，与既有 `['imagery_tianditu', 'label_tianditu']` 惯例一致；零改动渲染链路，双引擎同时生效。
2. 给专题层补 `zBand: 'label'`：可强制高于所有底图，但会改变层带语义，使其与注记同带并影响其它底图的可见层排序，波及面大，不选。
3. 改 `order` 数值：无效，`order` 不参与 zIndex，且会破坏 URL 编号契约，不选。

选择方案 1，并同步修正误导性注释，写明「stack 底→顶、order 不参与 zIndex」。

## 修改内容

1. `basemapPresets.ts` 21 条预设的 `stack` 统一改为 `[底座, 专题/叠加, 注记]`：
   - NASA 地形/生态 7 条：GEDI 生物量、MODIS 积雪、MODIS 积雪(日)、VIIRS 植被指数、Landsat 植被年/月产品、SMAP 土壤水分 → 底座 `imagery_nasa_blue_marble_bathymetry`。
   - NASA 海洋/大气 7 条：MUR 海表温度、MODIS 叶绿素、MODIS 气溶胶、AIRS 降水、MODIS 云量、MERRA2 沙尘、VIIRS 火点 → 底座 `imagery_nasa_blue_marble`。
   - 2026-11-29 新增 7 条：NOAA 天气雷达、EUMETSAT 全圆盘、徒步/骑行/山地车/滑雪道路线叠加、OpenSnowMap 雪道 → 底座分别为 `imagery_esri_world_imagery` / `imagery_nasa_blue_marble`。
2. 重写 V3.7.18 区块注释：明确 stack 为渲染底→顶（双引擎一致），`order` 仅用于目录排序与 URL `l` 编号契约、不参与 zIndex，层带由 `zBand` 决定。
3. 更新 README 三处版本号与版本演进表（保持最新 3 行）、CHANGELOG 新增 V3.7.19 条目、本日志。

## 追加复核：自带注记的底图不再叠 NASA 注记

### 问题

2026-11-29 新增批次给每条预设无差别追加 `label_nasa_reference`，其中矢量瓦片与自带上注记的栅格底图会被叠出双套标注：

- `vector_maptoolkit_summer` / `vector_maptoolkit_hiking`：MVT + 外部 MapLibre 样式。实测 `summer.json` 含 36 个 symbol/text 图层、`hiking.json` 含 41 个，样式自身即带注记；再叠栅格注记层属于重复。
- `electronic_osm_france` / `electronic_osm_hot`：OSM 全样式栅格瓦片，道路/地名注记已烘焙进瓦片。
- `electronic_mella_countries`：样本瓦片实际含 `NETHERLANDS`、`GERMANY`、`Hamburg` 等国家/州/城市名。
- `electronic_germany_basemapde` / `electronic_bkg_topplusopen` / `electronic_netherlands_pdok` / `electronic_japan_gsi_std`：各国官方标准地形图/背景图，本身自带完整注记。

### 修复

按「底图是否自带注记」区分，不再无脑追加：

| 处理 | 预设/底座 |
|---|---|
| 移除 `label_nasa_reference`（9 条） | OSM France、OSM HOT、Mella 深色国家、德国 basemap.de、德国 TopPlusOpen、荷兰 PDOK、日本 GSI 标准、Maptoolkit 夏日/徒步矢量 |
| 保留 `label_nasa_reference`（13 条） | NOAA 雷达、EUMETSAT 全圆盘、GEBCO、5 条 waymarked/OpenSnowMap 叠加、ESRI 全球影像、EOX 地形浅色、法国 IGN 正射、西班牙 PNOA、USGS NAIP |

判断依据均落在实际图层能力上，而非名称猜测：Maptoolkit 样式 JSON 实测 36/41 个文字图层；EOX terrain-light 样本瓦片无文字（保留注记）；Mella 样本瓦片有地名（移除注记）。同时在区块注释中固化规则：「矢量瓦片样式、OSM 全样式、国家地形图均自带上注记，禁止再叠」。

### 并行会话同步

复核期间并行会话将部分底层 id 与预设 id 从 `imagery_*` 改为 `terrain_*` / `electronic_*`（EOX、Mella、GEBCO、德国 basemap.de/TopPlusOpen、PDOK、GSI 等），本次只同步预设栈引用，不另改预设 id；`check:layer-definitions` 复跑无悬空引用。

### 追加验证

- 注记策略断言：本批 22 条预设，9 条自带注记的全部无 `label_nasa_reference`，13 条无注记的全部保留，通过。
- Maptoolkit 样式 JSON 实测：`summer` 36 个文字图层、`hiking` 41 个。
- 样本瓦片目视：EOX 无文字；Mella 含国家/州/城市名。
- 其余门禁与上文相同，复跑结果见下方「测试方案」。

## 修改原因

- 用户实查发现「专题层写在底座前」，按现有 stack 语义会被底座覆盖，预设视觉上只剩底图与注记。
- 原注释把 `order` 误当作 zIndex 依据，是错误来源；若只改顺序而不澄清注释，后续新增预设仍可能重犯。
- 不选择给专题层补 `zBand: 'label'`，避免改变层带语义与其它底图的可见层排序。

## 影响范围

- 仅影响上述 21 条预设的叠放顺序；URL `l` 编号、预设 id、definitions、代理、纠偏、目录分类均未变化。
- 双引擎同时生效：OL 激活重排与 Cesium Provider 添加顺序共用同一 stack。
- 不影响其它预设与已保存的用户偏好（按 preset id 持久化，id 未变）。

## 性能指标

未实测（纯常量顺序调整，无运行时逻辑与请求变化）。

## 测试方案

### Agent 已执行

- 栈序断言脚本：对 21 条预设逐一校验 `stack === [底座, 专题, 注记]`，21/21 通过。
- 注记策略断言：2026-11-29 批次 22 条预设，9 条自带上注记底图均无 `label_nasa_reference`，13 条无注记底图均保留，通过。
- Maptoolkit 样式 JSON 实测：`summer.json` 36 个 symbol/text 图层，`hiking.json` 41 个。
- 样本瓦片目视核对：EOX terrain-light 无文字；Mella countries 含国家/州/城市名。
- `npx vue-tsc --noEmit`：0 错误。
- `npx eslint src/domains/common/basemap/basemapPresets.ts`：通过（无输出，exit 0）。
- `npm run -s check:basemap-catalog`：`OK 273 presets, 20 AMAP + 30 Google combos, 24 recommended`。
- `npm run -s check:layer-definitions`：`OK 287 definitions, orders 1..287, stacks resolve`。
- `python Scripts/CheckStructureTree.py`：文档 772 / 磁盘 772，漏登记 0、幽灵条目 0。
- `python Scripts/CheckConfigRegistry.py`：七项全部通过（catalog 161 key，前端 VITE_ 12 个）。
- 平台红线扫描：仅命中 `maxRayDistance` 已知假阳性（`xray` 子串），无其它禁项；`deploy/.env` 生产基线三条未被破坏。
- 说明：首次跑结构树门禁时并行会话刚新增 `useAppVersionCheck.ts` 尚未补录，瞬时漏登记 1；对方补录后复跑全绿，与本任务改动无关。

### 待用户实机验证

1. 2D 依次切换 `NASA GEDI生物量`、`NASA MUR海表温度`、`NOAA天气雷达`、`徒步路线叠加`：预期专题/叠加内容显示在影像底座之上，注记在最上层。
2. 切 3D 重复上述 4 条：预期与 2D 一致（Cesium 后加 Provider 在上）。
3. 切换回普通影像预设：预期层序恢复正常，无残留专题层。

## 变更文件清单

- `frontend/src/domains/common/basemap/basemapPresets.ts`：21 条专题叠加预设 stack 改为底→顶，修正注释；追加移除 9 条自带注记底图的 `label_nasa_reference`，并同步并行会话的底层 id 重命名。
- `README.md`：版本三处统一为 V3.7.18，版本演进表首行为本批归并条目；补充注记复核摘要。
- `Docs/Guide/CHANGELOG.md`：顶部 V3.7.18 归并条目含本批修复与验证；补充注记复核修复。
- `Docs/LLM_record/26-11/2026-11-29/2026-11-29-basemap-preset-stack-order-fix.md`：本日志。

## 遗留与风险

- 本次仅做静态与门禁验证；双引擎实际渲染需用户按上述步骤复验。
- 未新增门禁规则来检测「叠加层写在底座前」：专题/底座的语义无法仅凭 id 或 zBand 自动区分，强行校验易误报，暂记入 TODO 候选。
- 注记策略目前靠一次性断言与 code review，尚未常驻门禁；若后续继续扩充底图批次，建议在 `check-basemap-catalog.mjs` 增加「MVT/自带上注记 id 不得与 `label_nasa_reference` 同栈」的规则。
- 版本号顺延已记录；若并行会话再次推进 README，需以最终 CHANGELOG 先占者为准。