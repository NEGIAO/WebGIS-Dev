# 2026-12-12 三维栅格接回文件 alpha 波段：坐标回注的透明背景在 3D 不再退化成实心块（V3.7.31 / L2）

> **版本归并说明（2026-12-12）**：按用户明确指令，本批暂存区改动统一归并为正式版本 **V3.7.29**。本文正文中的 V3.7.31 为开发期内部迭代号，**不代表已发布版本**（正式版本号一律以根 README 为准）；正文内容不改写，仅作追溯链。归并与 Code Review 记录见 [2026-12-12-v3730-batch-consolidation-and-review.md](./2026-12-12-v3730-batch-consolidation-and-review.md)。

- **日期与时间**：2026-12-12 12:00
- **任务等级**：L2（跨域缺陷修复：三维渲染 2 文件 + 后端死代码清理 + 单测 1 文件）
- **版本**：并入 **V3.7.31**（README 三处 + CHANGELOG 条目已由并行会话登记，本会话只补记条目与日志链接，不另起版本号）

---

## 问题分析

### 核心症状

用户要求「坐标往返回注时识别 PNG 透明背景并写进 TIF，处理完毕后透明值在系统里仍然是透明值」。回注侧（后端 `restore_geotiff()`）已按 4 波段 RGBA + `ALPHA=YES` 写出，**二维侧透明正常，三维侧不透明**：同一个回注产物在 Cesium 里导入后，透明区变成一整块实心色（RGB 取自 alpha=0 像素底下的颜色）。

### 根本原因

`cesium/composables/dataImport/geoTiffUtils.ts` 的 `renderGeoTiffToCanvas()` 从头到尾**没有读过文件的 alpha 波段**：

- 多波段走 `renderRawInterleavedToImageData()`，颜色取前 3 个样本，alpha 恒为 `255`（或由 NoData 掩膜置 0）；
- 4 波段 RGBA 的第 4 个样本被当成普通数据波段丢弃 —— 而 `readRGB({interleave:true})` 本身也只返回 3 样本/像元（实测 `len=192` for 8×8），alpha 在两条分支里都保不住。

### 附带根因（延迟字段，恒为 undefined）

原代码用属性访问读光度解释：

```ts
const photometric = image?.fileDirectory?.PhotometricInterpretation ?? image?.photometricInterpretation;
```

geotiff.js 的 `fileDirectory` 字段是**延迟解析**的，直接取属性恒为 `undefined`（实测 `Object.keys(fileDirectory)` 只有 `actualizedFields / deferredFields / …`）。因此 `rawIsDisplay` 恒为 `true`，「调色板 / CMYK / YCbCr 需要 `readRGB()` 转换」那条分支**永不命中**。必须走 `fileDirectory.getValue('PhotometricInterpretation')`（实测返回 `2`）。

### 实测基线（rasterio 写出 → geotiff.js 读回）

| 项 | 实测值 |
|---|---|
| rasterio `alpha="yes"` 写出的标签 | `Photometric=2`、`SamplesPerPixel=4`、`ExtraSamples=[2]`（非预乘）、无 `GDAL_NODATA` |
| `fileDirectory.getValue('ExtraSamples')` | `Uint16Array([2])`（不是普通数组，但有 `length`，`Array.from` 可用） |
| `readRasters({interleave:true})` | 4 样本/像元，第 4 个即 alpha（0 / 128 / 255 均原样） |
| `readRGB({interleave:true})` | 3 样本/像元，**alpha 被丢弃** |
| 2 波段 LA（`photometric=minisblack` + `alpha="yes"`） | `spp=2`、`ExtraSamples=[2]` → alpha 下标 1 |

---

## 修改内容

| # | 文件 | 改动 |
|:--:|---|---|
| 1 | `cesium/composables/dataImport/geoTiffUtils.ts` | 新增 `readAlphaBandIndex()`（`ExtraSamples` 含 1/2 且波段数为 4 或 2 → 末样本为 alpha，否则 -1）与 `readPhotometricInterpretation()`（改走 `getValue`，修掉恒 `undefined` 的死分支）；`renderRawInterleavedToImageData()` 增 `alphaBandIndex` 形参，alpha 取自该波段；新增 `applyAlphaBandToImageData()`（只改 alpha）；`applyNoDataMaskToImageData()` 增 `bandCount` 形参；`renderGeoTiffToCanvas()` 接线三条分支并返回 `hasAlphaBand` |
| 2 | `cesium/composables/dataImport/loaders/geotiffLoader.ts` | 成功提示追加「文件透明通道已生效」（仅在文件确有 alpha 波段时） |
| 3 | `backend/domains/tiles/georef/georef_engine.py` | 删除上一版 nodata 标记方案的残留死代码 `NODATA_MARKER_CANDIDATES` 与 `_pick_nodata_marker()`（全仓无调用点；并行会话日志已登记为待清理项） |
| 4 | `frontend/tests/raster/cesiumRasterAlpha.test.ts` | 新增 12 例回归：alpha 波段判定（6 例）、交错渲染 alpha 生效、NoData 只比数据波段、只改 alpha 的两个工具函数 |

**NoData 口径对齐二维**：alpha 波段**不参与**「全部波段都等于 NoData」的判定（二维 `buildRasterColorExpression` 只比 `min(bandCount, 3)` 个波段），两侧语义一致。

---

## 修改原因

1. **透明信息只有一次落地机会**：回注已把 alpha 写进文件，三维渲染不接就是「后端做对、前端丢」，用户看到的是「处理完还是一块实心」。
2. **不能用 `colorToAlpha` 之类按颜色判透明的兜底**：会吃掉影像里真实存在的同色地物（与三维 NoData 方案同一理由）。
3. **不能靠 GDAL_NODATA 替代 alpha**：回注产物刻意不写 nodata（保住 0~255 的半透明软边缘），三维只能读 alpha 波段。
4. **顺带修死分支**：光度解释恒 `undefined` 会让调色板 / CMYK / YCbCr 影像按原始样本直出，属于同一函数里的既有缺陷，改动 3 行。

---

## 影响范围

- 三维栅格导入与右键「背景透明（NoData）」重算共用 `renderGeoTiffToCanvas()`，两条链路同时获得 alpha 支持；
- 无 alpha 波段的影像（3 波段 RGB、单波段 DEM）行为逐像素不变：alpha 仍为 255 / NoData 掩膜；
- 后端仅删除无调用点的常量与函数，`restore_geotiff()` 的写盘、自检与返回值不变（`pytest tests/test_georef_restore_alpha.py` 6/6 仍通过）。

---

## 解决方案

| 决策点 | 方案 | 取舍 |
|---|---|---|
| 三维透明载体 | **读文件 alpha 波段（选用）** | 与回注产物、二维侧口径一致；软边缘 0~255 完整保留 |
| | 把回注改成 3 波段 + `GDAL_NODATA` | 半透明被二值化；且要改已通过测试的后端写盘逻辑 |
| alpha 判定 | **`ExtraSamples` 含 1/2 且波段数 4 或 2（选用）** | 与二维 `detectFileAlphaBand()` 同判据；5 波段附加样本不被误认 |
| | 「4 波段即 alpha」 | 会把 4 数据波段影像（如 RGB+NIR）的第 4 波段误当不透明度 |
| NoData 与 alpha 叠加 | **NoData 只比数据波段，命中则 alpha=0（选用）** | 「全部波段都等于」里混入 alpha 会让判据几乎永不成立 |
| 2D 的「透明画布产物」启发式 | **三维不复刻（本次不做）** | 用户明确要求「透明值仍然是透明值」；见「遗留与风险」 |

---

## 性能指标

未实测。改动是每像元多读一个已解码样本（alpha）与一次条件比较，4 波段影像的解码量不变；LA 影像在单波段路径外多一次 `readRasters({interleave:true})`，仅导入/改 NoData 时执行一次。

---

## 测试方案

### Agent 已执行

| 项 | 命令 / 方式 | 结果 |
|---|---|---|
| 产物回读 | rasterio 写 RGBA / LA / nodata 三份探针 tif → node + `frontend/node_modules/geotiff` | `ExtraSamples=Uint16Array([2])`、`spp=4/2`、`getValue('PhotometricInterpretation')=2`、`getValue('GDAL_NODATA')="255\0"` |
| 渲染函数实测 | 用 `tsc` 转 CJS 后在 node 直接调 `readAlphaBandIndex` / `renderRawInterleavedToImageData` / `applyAlphaBandToImageData` / `applyNoDataMaskToImageData` | RGBA：alpha 0 / 128 / 255 原样；LA：第 1 行透明、第 3 行不透明；NoData=7 合成用例：全波段同值→alpha 0、单波段不同→保留 255、alpha=128 且数据同值→0 |
| 前端单测 | `npx vitest run tests/raster` | **23 passed**（新增 12 + 既有 11） |
| 前端类型 | `npx vue-tsc --noEmit` | 0 错误 |
| 前端 lint | `npx eslint`（改动文件） | 0 问题 |
| 后端 | `py_compile` + `pytest tests/test_georef_restore_alpha.py -q` | COMPILE_OK / **6 passed** |
| 门禁 | `CheckStructureTree` / `CheckConfigRegistry` / `CheckDomainDeps` / `CheckVueParadigm` / `CheckUiConventions` / `CheckVersionConsistency` | 801/801 漏登记 0 · catalog 164 · 跨域依赖 0 · 76 组件 · UI 约定通过 · `OK V3.7.31` |
| 平台红线自查（§11.2） | 红线 1–8 模式串扫 `backend/ deploy/ frontend/src/ .github/` | `backend/`、`deploy/`、`.github/` 零命中；`frontend/src` 8 处命中全在 `modules/cloud/` 体积云（`maxRayDistance` / `raymarch` 已知假阳性）与对应 i18n，本次改动文件零命中 |
| 生产基线 | 扫 `deploy/.env` 的 `ALLOW_PRIVATE_HOSTS=true` / `ALLOWED_HOSTS=*` / `RATE_LIMIT=0` | 零命中 |

### 待用户实机验证

1. 坐标往返：导出 PNG → 用带透明背景的 AI 结果回注 → 下载得到的 GeoTIFF 导入 **3D** → 透明区应保持透明（不是实心块），成功提示含「文件透明通道已生效」。
2. 同一份回注产物在 2D / 3D 来回切换，透明范围应一致。
3. 3D 里对同一图层右键设置 NoData（例如 `0`）→ 透明区不应扩大到真实黑色地物；清除后恢复文件 alpha 的原始表现。
4. 导入普通 3 波段 / 单波段 TIF → 表现与改动前一致（无 alpha 波段，不应出现整幅半透明）。

---

## 变更文件清单

- `frontend/src/domains/cesium/composables/dataImport/geoTiffUtils.ts`
- `frontend/src/domains/cesium/composables/dataImport/loaders/geotiffLoader.ts`
- `frontend/tests/raster/cesiumRasterAlpha.test.ts`（新增）
- `backend/domains/tiles/georef/georef_engine.py`（删除死代码）
- `Docs/Guide/CHANGELOG.md`（V3.7.31 条目补记本项与日志链接）
- `Docs/TODO/bugfix-optimization-plan.md`（顺带发现登记）
- 本日志

---

## 架构链路（本次修复点）

```mermaid
flowchart TD
    A[AI 透明底 PNG] -->|POST /api/georef/restore| B[restore_geotiff<br/>4 波段 RGBA · ALPHA=YES<br/>ExtraSamples=2]
    B --> C[GeoTIFF 产物]
    C -->|2D| D[rasterLayerFactory<br/>detectFileAlphaBand → color.a = band4/255]
    C -->|3D| E[geotiffLoader → renderGeoTiffToCanvas]
    E --> F{readAlphaBandIndex<br/>ExtraSamples ∈ {1,2} 且 spp ∈ {2,4}?}
    F -->|是| G[alpha 取自文件波段<br/>NoData 只比数据波段]
    F -->|否| H[alpha=255 / NoData 掩膜]
    G --> I[canvas.toBlob → SingleTileImageryProvider]
    H --> I
    I --> J[Cesium 场景：透明区保持透明]
    D --> K[OL WebGLTileLayer：透明区保持透明]
```

---

## 遗留与风险

1. **三维未复刻二维的「透明画布产物」启发式**：二维在「透明占比 ≥90% 且透明区仍有影像内容」时默认**忽略 alpha** 并提示可改回；三维忠实按 alpha 渲染。若 AI 产物是「透明画布上只画标注要素」（实测样例 96.8% 透明），三维会几乎什么都看不到，而二维能看到原影像 —— 两引擎表现不一致。**需用户决策**是否在三维复刻该判定与菜单勾选项；已登记 TODO。
2. **二维 2 波段 LA 的 style 仍引用不存在的第 3 波段**：`buildRasterColorExpression` 多波段分支固定写 `['band', 3]`，`bandCount=2` 时会引用不存在的波段（OL 解析时可能报错或渲黑）。本次未越权修改，已登记 TODO。
3. **二维仍直接用 `getGDALNoData()`**：该 API 无条件截掉字符串最后一个字符，标签缺 NUL 终止符时会把 `-9999` 读成 `-999`；三维已改为原始标签优先（`fileDirectory.getValue('GDAL_NODATA')` + `parseFloat`）。已登记 TODO。
4. **三维高程网格不排除透明像元**：2 波段 LA 会走单波段缓存并可拉伸为高程网格，alpha=0 的像元仍参与统计与建模。本次未改（回注产物为 3/4 波段，不触发该路径）。
5. **alpha 值域假设 0~255**：与二维 `['/', ['band', n], 255]` 同口径；浮点 alpha（0~1）影像会被钳成近乎全透明，暂未处理。

---

## 门禁结果

- `CheckStructureTree.py` ✅（文档 801 / 磁盘 801，漏登记 0）
- `CheckConfigRegistry.py` ✅（catalog 164 key · 前端 VITE_ 13）
- `CheckDomainDeps.py` ✅（0 跨域依赖）· `CheckVueParadigm.py` ✅（76 组件）
- `CheckUiConventions.py` ✅ · `CheckVersionConsistency.py` ✅（`OK V3.7.31`）
- 平台红线自查 ✅（仅体积云 shader 已知假阳性）· 生产基线三项零命中 ✅
- Git 写操作：未执行任何 Git 写操作 ✅
