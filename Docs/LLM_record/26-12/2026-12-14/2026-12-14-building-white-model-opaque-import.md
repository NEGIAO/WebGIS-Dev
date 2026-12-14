# 建筑白模导入 Cesium 恢复不透明实体样式

日期：2026-12-14 13:42
任务等级：L2

## 问题分析

**用户诉求**：建筑抓取图层导入 Cesium 后拉伸立体化显示时，四周（侧面）面填充应是不透明的随机色（实体样式）；现在无论是「2D 导入到 Cesium」还是「直接抓取后加载进 Cesium」，拉伸体都是半透明的，可视化效果差。

**根本原因**：V3.6.45 曾建立白模口径——`pickVectorImportColors(Cesium)` 返回 alpha=1 的确定性随机色，明确"半透明会让相邻建筑互相透色、读不出体块关系"。V3.7.33 统一符号化改造（`c87a086ee`）把 `geojsonLoader` 的 `fill` 来源替换为 `createImportPresentation('geojson', file.name)` → 随机图形模板，而 9 套模板的 `fillOpacity` 均为 0.20–0.26。`GeoJsonDataSource.load` 把该带 alpha 的 `fill` 作为 polygon material，拉伸后顶面与侧面共用此材质 → 白模重新变半透明。

**影响路径（两条都汇入同一加载器）**：
1. 直接抓取：建筑抓取面板 → `useTencentBuildingFetch` / `useAmapBuildingFetch` / 天地图 → 包 File → `importUserData` → `loadDataFiles` → `loadGeoJSON`；
2. 2D 导入：`HomeView.handleImportOlLayerTo3D` → `exportUserLayerGeoJSON`（`GeoJSON.writeFeaturesObject` 保留 height_m 等属性）→ 包 File → 3D `importUserData` → `loadGeoJSON`。

## 解决方案（对比与选型）

| 方案 | 做法 | 评估 |
|---|---|---|
| A. 退回 V3.6.45 的 `pickVectorImportColors` | geojsonLoader 不使用 presentation，直接裸 Color | 破坏 V3.7.33 统一符号化：presentation 不写入 record、样式页无法编辑，strokeWidth/iconSize 也丢失。**否决** |
| B. 全局把导入 `fillOpacity` 改 1 | 所有 GeoJSON 导入不透明 | 波及普通面数据（点线面导入本就需要半透明以看叠加关系），范围过大。**否决** |
| **C. 按高度属性分流（选用）** | 检测 GeoJSON 含可拉伸高度属性 → 用 `deterministicColor(file.name)` 生成不透明随机色，`mergePresentation` 覆盖 fillColor/strokeColor/fillOpacity/strokeOpacity；普通数据原样 | 保留 presentation 文档结构与样式页可编辑性；只影响会被拉伸的建筑；两条路径共用同一判定，无行为漂移 |

**实现细节**：
- `hasExtrudableHeight(geojson)`：与 `readFeatureHeightMeters` 同口径（`HEIGHT_PROPERTY_KEYS` + `0 < h <= 1500`），兼容 FeatureCollection / 单 Feature。
- `resolveBuildingImportPresentation(presentation, fileName, geojson)`：建筑时 `mergePresentation` 覆盖四个符号字段，颜色按文件名确定性随机（同名重复导入稳定、不同来源可区分）；fill/stroke 同色，一次导入共用一色。
- `loadGeoJSON` 消费该函数并把结果 presentation 写入 record（样式页编辑后重编译同样保持 alpha=1），markerColor 在建筑时同步用 fillOpacity（原为硬编码 1）。
- 拉伸逻辑 `extrudePolygonsByHeight` 未改动。

## 影响范围

仅 Cesium 的 GeoJSON 导入中含高度属性（会被拉伸为体块）的数据。不改 OL、不改普通矢量导入口径、不改拉伸与贴地逻辑、不改后端与配额。

## 性能指标

未实测。不透明材质省去 alpha 混合，理论上对密集建筑渲染更友好；不作量化承诺。

## 测试方案

### Agent 已执行

- 新增 `tests/cesium/buildingImportOpaque.test.ts`（4 项）：高度键识别与非法值拒绝、建筑数据 fill/stroke 改为确定性随机不透明色且 presentation 结构保留、普通面数据原样、同名导入颜色稳定。
- 相关回归：cesium/terrain/portrayal/tdt 共 21 文件 199 项全通过。
- 全量：`npx vitest run` 66 文件 542 项全通过。
- `npx vue-tsc --noEmit`：0 错误。
- 门禁：`CheckStructureTree.py` 0 漏登记 / 0 幽灵条目；`CheckConfigRegistry.py` 全绿。

### 待用户实机验证

- 直接抓取建筑并入库：拉伸体侧面为不透明随机色，相邻建筑边界清晰、不互相透色。
- 2D 建筑图层「导入到 3D / 拖入三维场景」：同样拉伸且不透明，颜色按图层名确定性分配。
- 普通 GeoJSON / SHP 导入仍为半透明模板样式（未被波及）。
- TOC 样式页对建筑图层编辑填充色/透明度后，重新编译仍按用户设置生效。

## 变更文件清单

| 路径 | 说明 |
|---|---|
| `frontend/src/domains/cesium/composables/dataImport/loaders/geojsonLoader.ts` | 新增 `hasExtrudableHeight` / `resolveBuildingImportPresentation`；loadGeoJSON 按建筑分流不透明随机色 |
| `frontend/tests/cesium/buildingImportOpaque.test.ts` | 新增不透明白模导入回归（4 项） |
| `Docs/Guide/frontend-structure.md` | 结构树登记新测试 |
| `Docs/LLM_record/26-12/2026-12-14/2026-12-14-building-white-model-opaque-import.md` | 本日志 |
| `README.md` / `Docs/Guide/CHANGELOG.md` | 版本号 V3.7.38（顺延）与条目 |

## 版本顺延说明

开工时 CHANGELOG 顶部为 V3.7.37（上轮"搜索结果标注例外"任务），但根 README 三处被并行会话回退到 V3.7.36。按 Force_command §5「L2/L3 各自 +1 修订号、同一天多次任务依次递增、不合并」，且版本号 SSOT 在 README，本次取 **V3.7.38**（高于 CHANGELOG 最高号 37，不撞号）；README 版本表补齐 V3.7.37 行（上轮任务的摘要，因 README 被覆盖而缺失），保持恒定 3 行。

## 遗留与风险

- Cesium 拉伸体顶面与侧面共用 polygon material，无法分别着色，本次按"实体样式"整体不透明处理。
- 普通矢量导入保持 V3.7.33 统一符号化半透明口径（用户未要求改变）；若希望全部导入不透明需另行确认。
