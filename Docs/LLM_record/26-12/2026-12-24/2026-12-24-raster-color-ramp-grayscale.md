# 单波段栅格色带选择与锁眼卫星影像默认黑白渲染

- 日期：2026-12-24
- 状态：已完成（自动验证通过，待真机/人工复验）

## 1. 背景与根因

用户反馈配准后的 `frontend/public/ShareData/锁眼卫星_邓州_1971_11_19.tif` 默认被拉伸为彩色色带而非黑白影像，且 TOC 中无法切换单波段栅格的色带（如黑白、经典高程等）。

实测与代码排查结果：

1. **影像属性**（`rasterio` 读取）：
   - 单波段（`count: 1`），`dtype: uint8`，`width × height: 9680 × 1920`
   - 坐标系：`EPSG:4508`（WKT 显示 CGCS2000 / 3° Gauss-Kruger CM 111E / `EPSG:4546`）
   - `colorinterp: ColorInterp.gray`，`nodata: None`
   - 像素统计：`min=0, max=231, mean=51.48, std=48.33`，`0` 值占比约 41.02%（配准黑边）
2. **二维 OpenLayers 硬编码色带**：
   - `frontend/src/domains/ol/data-import/raster/rasterLayerFactory.ts`：`SINGLE_BAND_COLORS` 硬编码为 3 色绿-黄-红（`#20a448 → #fee08b → #d7191c`）。
   - `frontend/src/domains/ol/data-import/raster/rasterSamplers.ts`（非地理参考兜底 `buildRgbaFromBands`）：硬编码红绿渐变（`r=v, g=255-v, b=0`）。
3. **三维 Cesium 硬编码色带**：
   - `frontend/src/domains/cesium/composables/dataImport/geoTiffUtils.ts`：`renderSingleBandToImageData` 硬编码为 `ELEVATION_RAMP`（11 停点经典高程色带）。
4. **TOC 缺少单波段色带切换入口**：
   - 目前右键菜单仅有 `背景透明（NoData）`（`set-nodata`），无色带选择控件。

## 2. 方案设计

遵循仓库既有约束（公共域零引擎依赖、双引擎口径统一、最小改动、不破坏既有 NoData 与测试契约）：

### 2.1 新增公共色带注册表（SSOT）
- 新建 `frontend/src/domains/common/data-import/rasterColorRamp.ts`：
  - 内置 14 条常用遥感与制图色带（含渐变预览 CSS 与线性 RGB 插值函数 `sampleRasterRampRgb`）：
    - `grayscale`（黑白灰度）
    - `grayscale-inv`（反相灰度）
    - `elevation`（经典高程，对齐三维原 11 停点）
    - `terrain`（地形地貌）
    - `classic-gyr`（绿黄红，保留二维原 3 停点）
    - `viridis`（Viridis）
    - `plasma`（Plasma）
    - `inferno`（Inferno）
    - `magma`（Magma）
    - `turbo`（Turbo）
    - `coolwarm`（冷暖发散）
    - `blues`（蓝阶顺序）
    - `reds`（红阶顺序）
    - `spectral`（光谱彩虹）
  - 提供 `detectDefaultRasterColorRamp(meta)` 自动识别默认色带：
    1. 名称命中高程/地形关键词（`dem`、`dsm`、`dtm`、`elev`、`height`、`高程`、`地形`、`海拔`、`坡度`、`slope`、`aspect`、`bathymetry`、`水深`、`等高`）→ `elevation`
    2. 名称命中全色/历史/黑白影像关键词（`锁眼`、`keyhole`、`corona`、`kh-`/`kh4`/`kh7`/`kh8`/`kh9`、`全色`、`黑白`、`灰度`、`gray`/`grey`、`hillshade`、`山影`、`晕渲`、`老照片`、`历史影像`）→ `grayscale`
    3. `PhotometricInterpretation === 0`（WhiteIsZero）→ `grayscale-inv`
    4. 其余单波段默认 → `elevation`
  - 保证 `锁眼卫星_邓州_1971_11_19.tif` 在二维与三维加载时**默认黑白灰度**，同时保留常规 DEM 默认高程配色。

### 2.2 二维 OpenLayers 接入
- `rasterLayerFactory.ts`：
  - `buildSingleBandColorExpression` 支持可选 `colorRamp?: RasterColorRampId`（默认 `elevation` 或按 `detectDefaultRasterColorRamp` 推断，向后兼容现有测试）。
  - 单波段加载时自动推断默认色带并写入 `standardTocItem.metadata.rasterColorRamp` 与图层 `metadata.rasterColorRamp`。
  - 暴露 `metadata.applyRasterColorRamp(rampId)`：直接 `layer.setStyle(...)`，零重载即时切换。
  - 若 `colorRamp` 为 `grayscale` 且影像为单波段，使用真实拉伸区间或数据类型值域正常渲染灰度。
- `nonGeorefTiffLayer.ts` + `rasterSamplers.ts`：
  - `buildRgbaFromBands` 支持可选 `colorRamp`，使用 `sampleRasterRampRgb` 替代硬编码红绿渐变，并暴露 `metadata.applyRasterColorRamp(rampId)`。
- `useUserLayerActions.ts` + `useUserLayerApiFacade.ts` + `useMapBootstrap.ts` + `MapContainer.ts`：
  - 新增 `setUserLayerColorRamp({ layerId, colorRamp })`，镜像 `setUserLayerNodata` 模式。
- `layerTreeBuilder.ts`：
  - 节点透传 `rasterColorRamp` 并在 `actions.colorRamp` 中仅对单波段栅格（`isRasterLayer(layer) && bandCount === 1`）开放。

### 2.3 三维 Cesium 接入
- `geoTiffUtils.ts`：
  - `ELEVATION_RAMP` 复用公共注册表（保持导出兼容）。
  - `renderSingleBandToImageData` 与 `renderGeoTiffToCanvas` 支持可选 `colorRamp`（默认按 `detectDefaultRasterColorRamp` 或 `'elevation'`）。
- `geotiffLoader.ts`：
  - 单波段加载时自动推断默认色带，记录到 `record.rasterColorRamp`。
- `rasterNoData.ts`：
  - 重算 NoData 时保留当前 `record.rasterColorRamp`（避免改背景透明把黑白重置成高程！）。
  - 新增 `setRasterColorRamp(id, colorRamp)`（与 `setRasterNoData` 共用同一重绘 + 令牌防重入逻辑）。
- `cesiumLayers.ts` / `useCesiumDataImport.ts` / `useCesiumLayerAdapter.ts` / `cesiumLayerNodeBuilder.ts` / `cesiumTocActions.ts`：
  - 透传 `rasterColorRamp` 与 `actions.colorRamp`（单波段 TIF 开放），响应 `set-layer-color-ramp`。

### 2.4 TOC 菜单与事件链路
- `protocol.ts`：`TOC_MENU_COMMANDS.COLOR_RAMP = 'set-color-ramp'`。
- `menu/types.ts`：`TocMenuCapabilities` / `TocMenuItem` 增加 `canSetColorRamp`、`colorRamp`、`colorRamps`。
- `menu/contextMenu.ts`：单波段栅格在 `背景透明（NoData）` 上方/相邻增加「色带」内嵌选项。
- `menu/commandDispatcher.ts`：分发 `set-layer-color-ramp`。
- `TOCTreeItem.vue` / `TOCTreeItem.ts`：
  - 渲染简洁紧凑的「栅格色带」内嵌选择区：色带渐变预览条网格/列表，点击即切换（并支持 `@media (pointer: coarse)` 触控尺寸 ≥ 40px、使用主题 token 与 `@lucide/vue` 图标）。
- `useTreeActionDispatcher.ts` / `TOCPanel.ts` / `SidePanel.ts` / `SidePanel.vue` / `HomeView.vue` / `useHomeTocAndAttributeActions.ts`：
  - 贯通 `set-layer-color-ramp` 事件，二维与三维均可用。

### 2.5 验证与文档同步
- 新增单元测试 `frontend/tests/raster/rasterColorRamp.test.ts`：覆盖色带注册表、插值、CSS 渐变、`detectDefaultRasterColorRamp`（锁眼影像默认黑白、DEM 默认高程、WhiteIsZero 默认反相）、OL `buildSingleBandColorExpression` 不同色带生成合法 GLSL 表达式。
- 同步 `Docs/Guide/frontend-structure.md`（新增 `rasterColorRamp.ts`）。
- 运行相关仓库门禁、typecheck、eslint、vitest。

## 3. 验收标准

1. `锁眼卫星_邓州_1971_11_19.tif` 在二维与三维加载时默认以黑白灰度（`grayscale`）渲染。
2. TOC 右键菜单中，单波段栅格图层可选择至少 12 种默认色带（含黑白灰度、反相灰度、经典高程、地形地貌、Viridis、Plasma、Inferno、Magma、Turbo、冷暖发散、蓝阶、红阶、光谱等），且切换后立即生效。
3. 切换色带后再设置 NoData，或设置 NoData 后再切换色带，两者互不覆盖。
4. 现有回归测试与相关门禁全部通过。

## 4. 验证结果（Automated Verified）

- vue-tsc typecheck、eslint（src + tests/raster）、vitest 全量 145 文件 / 1014 用例通过
- CheckStructureTree / CheckDocumentation / CheckDomainDeps / CheckVueParadigm / CheckUiConventions 通过（硬编码色值基线 503 未回退）
- 新增 tests/raster/rasterColorRamp.test.ts；buildSingleBandColorExpression 未指定色带时仍为原三色带以兼容旧测试

## 5. Needs Real-Device / Manual Verification

- 浏览器加载锁眼 TIF：二维/三维默认黑白；TOC 右键「栅格色带」切换与 NoData 叠加
- 触屏下色带项 ≥40px

## 6. 后续修复：去黑边带 `GDAL_NODATA=255` 后二维整图白屏

- **现象**：用户去除黑边并写入 `GDAL_NODATA=255`（`7599×2333`）后，二维加载提示成功，但整个地图视口白屏（连底图一起消失），删除该图层后恢复。
- **根因**：`rasterLayerFactory.ts` 中 `buildSingleBandColorExpression` 在大图（`stretchRange.estimated === true`，不追加越界掩膜）+ 单值 `NoData=255` 时，生成的 `maskedConditions` 只有 1 项，仍包裹为 `['any', ['==', ['band', 1], 255]]`。OpenLayers 表达式解析器要求 `any`/`all` **至少 2 个参数**，直接抛错 `expected 2 or more arguments for any, got 1`，中断地图渲染帧。同文件的 `buildMultibandColorExpression` 在 2 波段 LA + 单值 NoData 时存在同类 `['all', singleCond]` 缺陷。
- **修复**：两处改为 `conditions.length === 1 ? conditions[0] : ['all'|'any', ...conditions]`，并在 `tests/raster/rasterColorRamp.test.ts` 新增回归测试（经 OL `buildExpression` 实际编译校验）。
