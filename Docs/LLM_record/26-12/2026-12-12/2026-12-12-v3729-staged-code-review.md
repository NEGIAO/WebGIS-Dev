# 暂存区 Code Review 与 V3.7.29 归并

- **日期与时间**：2026-12-12 13:10
- **任务等级**：L2（跨前后端代码审查 + Bug 修复 + 文档/结构树同步）
- **版本**：V3.7.28 → **V3.7.29**（本批多次迭代统一归并为唯一版本）

---

## 问题分析

**背景**：本批暂存区由多次不规范迭代叠加而成（二维栅格渲染重构、三维 alpha 接管、坐标回注透明保留、移动端面板修复），存在三类问题：

1. **迭代残留**：早期方案（用自定义 `style.color` 表达透明度、`source.nodata` 掩膜、`bands` 裁剪、「忽略透明通道」开关）被后续方案推翻后，代码/文档/测试留下互相矛盾的分支；
2. **跨引擎不一致**：二维侧把 NoData 升级为「规格文本」（单值/多值/区间）后，三维侧仍用 `Number(nodataValue)` 解析 → `0,255` 被判非法并静默拒绝；
3. **按波段数猜 alpha**：多波段把「第 4 波段」直接当 alpha，遇到 RGB+NIR 这类四波段多光谱会按 NIR 亮度整幅变透明。

**受影响模块**：二维栅格导入（`ol/data-import/raster/*`）、三维栅格导入（`cesium/composables/dataImport/*`、`cesium/stores/*`）、图层树菜单（`common/layer-tree/*`）、坐标回注（`backend/domains/tiles/georef/*`）。

---

## 修改内容

| # | 文件 | 改动 |
|:--:|---|---|
| 1 | `ol/data-import/raster/rasterLayerFactory.ts` | 恢复 `detectFileAlphaBand()`（按 `ExtraSamples` 判定），`hasAlpha` 不再按波段数猜；波段数探测失败时退回 OL 默认 `normalize`（避免原始值整幅溢出成白） |
| 2 | `cesium/composables/dataImport/geoTiffUtils.ts` | `renderGeoTiffToCanvas(image, nodataSpec)`、`renderRawInterleavedToImageData`、`applyNoDataMaskToImageData`、`renderSingleBandToImageData` 全部改收 `NodataSpec`；4 处 `isNoDataValue` 换成 `nodataSpecMatches(All)`；删除 `ignoreAlpha` 形参与分支 |
| 3 | `cesium/composables/dataImport/rasterNoData.ts` | `setRasterNoData(id, nodataValue: string \| null)`；用 `parseNodataSpec` 解析并显式报错；删掉 `ignoreAlpha` 与 `ignoreRasterAlpha` 回写 |
| 4 | `cesium/stores/cesiumLayers.ts` | `setNoData(id, text)`；record / 适配器接口 / 同步逻辑的 `nodataValue` 由 `number` 改 `string`；删除 `ignoreRasterAlpha` 字段 |
| 5 | `cesium/layers/toc-adapters/cesiumTocActions.ts`、`composables/layers/useCesiumLayerAdapter.ts`、`stores/cesiumLayerNodeBuilder.ts`、`composables/dataImport/loaders/geotiffLoader.ts` | 三处 `ignoreAlpha` 透传删除；`nodataValue` 按字符串透传；loader 把 `GDAL_NODATA` 解析成规格 |
| 6 | `tests/raster/cesiumRasterAlpha.test.ts` | 断言改到新契约（`setNoData('tif_1','0,255')`、`specOf()` 辅助、`renderGeoTiffToCanvas` 去掉第三参） |
| 7 | `Docs/Guide/CHANGELOG.md` | 章节去掉「内部迭代号」后缀；第 4 条改述规格输入；第四部分第 7/8 条改为归并后的最终事实 |
| 8 | `Docs/Guide/backend-structure.md`、`frontend-structure.md` | 登记 `test_georef_restore_alpha.py` 与 `frontend/tests/raster/` |
| 9 | `Docs/TODO/bugfix-optimization-plan.md` | 侧发现更新：LA alpha 仍缺判据；`rasterAlphaBand` 已成死字段 |
| 10 | `cesium/composables/dataImport/rasterHeightMesh.ts` | `cache.nodataValue` 已变字符串，`Number.isFinite` 恒 false → 背景像元被当有效高程（网格出现深坑）；改用 `parseNodataSpec` + `nodataSpecMatches` |
| 11 | `ol/stores/layer/layerTreeBuilder.ts` | 同一原因：`Number.isFinite(metadata.nodataValue)` 把多值/区间规格过滤成 `null` → 菜单输入框恒为空，改用字符串透传 |

---

## 修改原因

1. **跨引擎必须同口径**：同一个右键菜单在两套引擎下必须接受同一种输入，否则「二维能用、三维报非法」属于静默降级（§2.8）。
2. **不能按波段数猜语义**：`ExtraSamples` 是 TIFF 对 alpha 的唯一权威声明，靠波段数推断在多光谱数据上会直接毁掉显示。
3. **失败要能看见**：三维 `Number()` 解析失败只弹「必须是有限数值」，用户不知道是语法不支持还是值不合法。
4. **文档不能自相矛盾**：CHANGELOG 里同时存在「保留忽略开关」与「删除整条链路」两种描述，会让下个会话按错的版本改代码。

---

## 解决方案

| 决策点 | 方案 | 取舍 |
|---|---|---|
| NoData 判定位置 | **样式表达式（`normalize: false`，原始值域）** | 一个口径覆盖单/多波段与单值/多值/区间；代价是颜色缩放要自己做（`resolveBandBounds`） |
| 规格语法 | 单值 `5` / 多值 `0,255` / 区间 `0-10`（`~`、`..` 同义）/ 混写 | 正则先行匹配区间，保证 `-10--5` 不被拆成两个单值 |
| 非法输入 | **报错并终止** | 静默兜底成 `null` 会把用户已调好的背景值悄悄抹掉 |
| alpha 判定 | `ExtraSamples` ∈ {1,2} 且波段数 ∈ {4,2} | 唯一权威声明；不做「按波段数猜」 |

---

## 影响范围

- **二维/三维栅格导入与渲染**：NoData 判定、alpha 合成、颜色缩放。
- **图层树右键菜单**：`背景透明（NoData）` 一项（两套引擎共用）。
- **不改**：坐标回注后端契约（`/api/georef/restore` 的请求/响应头）、底图链路、配额体系。

---

## 性能指标

未实测（无性能相关改动）。`parseNodataSpec` 为纯字符串解析，单次 <0.1ms；`resolveBandBounds` 只读 TIFF 标签，不读像素。

---

## 测试方案

**Agent 已执行**

| 项 | 命令 | 结果 |
|---|---|---|
| 前端类型 | `npm run typecheck` | 0 错误 |
| 前端 lint | `npx eslint src tests` | 0 问题 |
| 前端单测 | `npx vitest run` | **10 files / 81 passed**（`tests/raster` 44 例） |
| 后端单测 | `pytest tests/test_georef_restore_alpha.py tests/test_georef_throttle.py tests/test_cors_middleware.py` | 19 passed |
| 结构树 | `CheckStructureTree.py` | 801 条目 / 801 文件 · 漏登记 0 |
| 配置登记 | `CheckConfigRegistry.py` | 通过（164 key） |
| 域依赖 / 范式 / UI 约定 | 三个脚本 | 0 / 76 通过 / 通过（色值 976↓） |
| 版本一致性 | `CheckVersionConsistency.py` | OK V3.7.29，版本表 3 行 |

**待用户实机验证**

1. 二维导入带 alpha 的 TIF → 自动透明（不需要任何勾选）；右键输入 `0,255`、`0-10` → 对应像元消失。
2. 三维（切到 Cesium）对同一图层设同样规格 → 结果与二维一致，不再提示「必须是有限数值」。
3. 导入一张 RGB+NIR 四波段多光谱 → 不应出现「整幅半透明」。
4. 非法输入（如 `abc`、`10-0`）→ 弹出具体错误，且原有 NoData 不被清除。

---

## 变更文件清单

前端：`ol/data-import/raster/rasterLayerFactory.ts`、`cesium/composables/dataImport/{geoTiffUtils.ts,rasterNoData.ts,loaders/geotiffLoader.ts}`、`cesium/stores/{cesiumLayers.ts,cesiumLayerNodeBuilder.ts}`、`cesium/layers/toc-adapters/cesiumTocActions.ts`、`cesium/composables/layers/useCesiumLayerAdapter.ts`、`tests/raster/cesiumRasterAlpha.test.ts`

文档：`Docs/Guide/CHANGELOG.md`、`Docs/Guide/backend-structure.md`、`Docs/Guide/frontend-structure.md`、`Docs/TODO/bugfix-optimization-plan.md`、本日志

---

## 遗留与风险

1. **非地理参考（兜底）路径仍缺 LA alpha 判据**：`buildRgbaFromBands` 固定按「≥4 波段」取 alpha，2 波段 LA 的 alpha 被忽略。已记入 TODO。
2. **`rasterAlphaBand` 已成死字段**：二维/三维都只写不读，下次触碰栅格元数据时删除。
3. **三维重入令牌与 Blob URL 回收无单测**：需 mock geotiff + Cesium，当前靠人工审读。
4. **`/estimate` 与 `_read_embedded_metadata` 仍回显异常片段**：与已修的导出/回注属同一信息泄露面，未纳入本批。
