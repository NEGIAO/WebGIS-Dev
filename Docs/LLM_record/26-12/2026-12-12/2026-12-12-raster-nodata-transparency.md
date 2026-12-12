# 栅格背景透明（NoData）：右键设置 + 坐标回注保留 PNG 透明通道

> **版本归并说明（2026-12-12）**：按用户明确指令，本批暂存区改动统一归并为正式版本 **V3.7.29**。本文正文中的 V3.7.30 / V3.7.31 为开发期内部迭代号，**不代表已发布版本**（正式版本号一律以根 README 为准）；正文内容不改写，仅作追溯链。归并与 Code Review 记录见 [2026-12-12-v3730-batch-consolidation-and-review.md](./2026-12-12-v3730-batch-consolidation-and-review.md)。

- **日期与时间**：2026-12-12 12:05
- **任务等级**：L2（跨前后端功能增强：前端 15 文件 + 后端 3 文件 + 版本与文档同步）
- **版本**：V3.7.30 → **V3.7.31**

---

## 问题分析

**症状一（渲染侧）**：导入的 TIF 中 `0` / `255` 这类背景值被当成正常像素渲染，地图上是一圈黑边或白边；系统没有任何入口把某个值声明为「背景」。

**症状二（回注侧）**：AI 平台输出的透明底 PNG 经「影像坐标往返 → 重建 GeoTIFF」回注后，透明背景变成一块白色实心区域，且不可恢复。

**根因一**：单波段路径本来就有 NoData 掩膜（`WebGLTileLayer.style.color` 的 `case` 分支），但多波段完全没有 —— `convertToRGB: 'auto'` 且不设 `style` 时，OL 默认着色器直通 RGB，既不看 GDAL NoData，也没有用户可改的入口。

**根因二**：`restore_geotiff()` 用 `canvas.paste(rgba, mask=rgba.getchannel("A"))` 把 alpha 合成到白底，只写 3 波段 RGB。透明信息在写文件的第一步就被丢弃，前端再怎么渲染都救不回来。

**受影响的耦合点（本次最大的坑）**：多波段一旦补上显式 `style`，OL 自动挂接的 alpha 通道就会失效。OL 的 `parseStyle()` 里两行逻辑：

```
${nodataBandIndex && style.color === undefined ? `color.a = getBandValue(${nodataBandIndex}.0, 0.0, 0.0);` : ''}
${nodataBandIndex ? `if (getBandValue(${nodataBandIndex}.0, 0.0, 0.0) == 0.0) { discard; }` : ''}
```

即：`style.color` 一旦存在，自动 alpha **不再生效**（`discard` 仍生效）。所以「给多波段加 NoData 掩膜」必须**同时**把 alpha 波段自己接回 `color` 的第 4 个参数，否则表现为「设了 NoData，但原本能透明的 RGBA 影像变成黑底」——比不修更糟。

---

## 修改内容

| # | 文件 | 改动 |
|:--:|---|---|
| 1 | `ol/data-import/raster/rasterLayerFactory.ts` | 抽出 `buildRasterColorExpression()`（已导出供单测）：单波段色带+掩膜、多波段 RGB 直通+`all` 掩膜、alpha 波段归一化接入；`detectFileAlphaBand()` 读 `ExtraSamples`；`nodataState` 可变容器 + `applyRasterNodata` 闭包写入图层元数据 |
| 2 | `ol/data-import/raster/nonGeorefTiffLayer.ts` | 抽出 `renderPreviewBlob()`；指定 NoData 时强制走 CPU 路径（WebGL 路径不做值掩膜）；`applyRasterNodata` 重绘并整体换 `ImageStatic` 源 |
| 3 | `ol/data-import/raster/rasterSamplers.ts` | 采样器支持 `getNodataValue` 取值器（改值后点选实时生效）；`buildRgbaFromBands` 补多波段 NoData 掩膜；补 `name` 形参（修分块渲染的 `ReferenceError`） |
| 4 | `common/layer-tree/protocol.ts` | 新增 `TOC_MENU_COMMANDS.NODATA = 'set-nodata'` |
| 5 | `common/layer-tree/menu/types.ts` | 能力位 `canSetNoData` / `nodataValue` / `rasterBandCount`，菜单项 `bandCount` |
| 6 | `common/layer-tree/menu/contextMenu.ts` | 「背景透明（NoData）」菜单项（排在透明度之后、图层属性之前） |
| 7 | `common/layer-tree/menu/commandDispatcher.ts` | `set-nodata` → `set-layer-nodata` |
| 8 | `common/layer-tree/components/TOCTreeItem.ts/.vue` | 内嵌数值输入行（`0`/`255` 快捷值、应用、清除）+ 触屏 34px 目标 + 打开菜单时回填当前值 |
| 9 | `common/layer-tree/composables/useTreeActionDispatcher.ts`、`components/TOCPanel.ts`、`shell/SidePanel.ts/.vue`、`app/HomeView.ts/.vue`、`app/composables/useHomeTocAndAttributeActions.ts`、`app/composables/useHomeLayerAndMapRouting.ts` | 事件链路 `set-layer-nodata` 逐层透传；Home 层只放行 `ol` 引擎（3D 无 NoData 语义，避免「引擎不支持」噪音） |
| 10 | `ol/layer/composables/useUserLayerActions.ts`、`useUserLayerApiFacade.ts`、`ol/components/MapContainer.ts`、`ol/composables/useMapBootstrap.ts` | `setUserLayerNodata` 动作 + 门面 + 统一动作路由注册 |
| 11 | `ol/stores/layer/layerTreeBuilder.ts` | 栅格节点写 `actions.nodata`、`nodataValue`、`rasterBandCount`（值取自 `standardTocItem.metadata`，因为图层记录不随 `user-layers-change` 出站） |
| 12 | `common/data-import/components/GeorefStudio.ts/.vue`、`locales/{zh-CN,en-US}/misc.ts` | 读 `X-Georef-Alpha-Preserved`，显示「已识别透明背景」提示 |
| 13 | `backend/domains/tiles/georef/georef_engine.py` | `restore_geotiff()` 保留 alpha：4 波段 RGBA + `ALPHA=YES`；回读自检波段数与 `ColorInterp.alpha` |
| 14 | `backend/domains/tiles/georef/router.py`、`backend/app.py` | 响应头 `X-Georef-Alpha-Preserved` + CORS `expose_headers` |
| 15 | `backend/tests/test_georef_restore_alpha.py`、`frontend/tests/raster/rasterNodataStyle.test.ts` | 新增回归测试（后端 6 例 / 前端 5 例；后端含路由响应头契约 1 例） |
| 16 | `frontend/src/assets/toc-theme.css` | 新增令牌 `--toc-text-on-primary`（避免在主色按钮上硬编码十六进制色值，UI 门禁不回升） |
| 17 | `common/data-import/rasterUtils.ts` | 新增 `evaluateAlphaLayout()`：透明占比 + 透明区 RGB 内容双判据，识别「透明画布 + 只在标注要素处不透明」的 AI 产物 |
| 18 | `rasterLayerFactory.ts` / `nonGeorefTiffLayer.ts` / `TOCTreeItem.vue` / `useUserLayerActions.ts` | 退化产物默认按 RGB 显示 + 说明提示；菜单新增「忽略透明通道（按 RGB 显示）」勾选项与「96.8% 透明」提示；`applyRasterNodata(value, ignoreAlpha)` 契约扩展 |

---

## 修改原因

1. **用户没有可用的入口**：NoData 是栅格的基本语义，值掩膜必须可配置，不能靠导入期猜测。
2. **多波段是主场景**：AI 编辑产物、大多数影像都是 3/4 波段，只修单波段等于没修。
3. **回注丢 alpha 是不可逆的数据损失**：必须在写文件时决定，事后无法补救，因此优先修后端。
4. **`all` 而非 `any`**：多波段用 `any` 会把「纯红像素」（G=B=0）判成背景，是这类功能的典型事故。
5. **不写 GDAL 内部 mask**：GTiff 内部 mask 会被压成 1 bit，半透明软边缘被削平；alpha 波段能保住 0~255 原值，且 OL 在「4 波段 + 无 mask」时按 RGBA 纹理直接合成。

---

## 方案对比

| 决策点 | 方案 | 取舍 |
|---|---|---|
| 多波段透明度载体 | **4 波段 RGBA + `ALPHA=YES`（选用）** | 保住部分透明；OL/QGIS 均原生识别 |
| | 3 波段 + GDAL 内部 mask | mask 被压成 1 bit，软边缘削平；OL 会追加 alpha 波段并二值化 |
| | 3 波段 + `nodata=0` | 会把影像内真实黑色地物一起吃掉，且 AI 输出的透明像素 RGB 未必是 0 |
| 回注时是否压平 alpha | **保留（选用）** | 透明信息只有这一次写入机会 |
| | 合成白底（旧行为） | 不可逆丢失 |
| NoData 应用方式 | **重算 style / 重绘预览（选用）** | 语义正确：按值判背景 |
| | Cesium 侧 `colorToAlpha` | 按颜色判透明，会把同色真实地物一起吃掉（3D 侧另由并行批次处理） |
| NoData 输入 UI | **菜单内嵌数值输入（选用）** | 一步可达，不用再开对话框 |
| | 独立对话框 | 与既有「透明度」滑杆风格不一致，多一次点击 |

---

## 性能指标

- 单波段/多波段 WebGL 路径：仅替换 `style` 表达式，GPU 侧 `case` 分支，无额外解码，实测无可感知差异。
- 非地理参考栅格改 NoData：走 CPU 重绘（分块，每帧 50 万像素），400 万像素图约数百毫秒；仅用户改值时触发一次。
- 回注：4 波段相比 3 波段 LZW 体积约 +20%~30%（透明底 PNG 场景）；alpha 全 255 时不写第 4 波段，普通照片零成本。

---

## 测试方案

**Agent 已执行**

| 项 | 命令 / 方式 | 结果 |
|---|---|---|
| 前端类型 | `npm run typecheck`（`vue-tsc --noEmit`） | 0 错误 |
| 前端 lint | `npx eslint`（改动文件） | 0 问题 |
| 前端单测 | `npx vitest run tests/raster/rasterNodataStyle.test.ts` | 5 passed |
| 后端单测 | `pytest tests/test_georef_restore_alpha.py tests/test_georef_throttle.py` | 11 passed |
| 产物回读 | geotiff.js 读回注 TIF | `spp=4`、`ExtraSamples=[2]`、`PhotometricInterpretation=2`、无 nodata、alpha 含 0/128/255 |
| 结构树 | `python Scripts/CheckStructureTree.py` | 本次未新增 `frontend/src` 文件；报告中唯一的漏登记为并行批次新增的 `rasterNoData.ts`（3D 侧，未在本次改动范围） |
| 域依赖 / 范式 / 配置登记 | 三个脚本 | 0 / 76 通过 / 通过 |
| UI 约定 | `python Scripts/CheckUiConventions.py` | 通过（色值 976↓） |
| 版本一致性 | `python Scripts/CheckVersionConsistency.py` | `OK V3.7.31`，版本表 3 行 |

### 实机反馈追查（同日 11:47）

用户导入 `Gemini_Generated_Image_y94tygy94tygy94t_restored (1).tif` 后「什么都没有显示，全部透明」。逐层排查：

| 检查项 | 结果 |
|---|---|
| 波段/色彩解释 | `count=4`，`colorinterp = (red, green, blue, alpha)`，`nodatavals = (None,…)` |
| alpha 分布 | `min=0 max=255 mean=7.28`，**96.83% 像元为 0**；非透明像元沿一条对角线分布 |
| 透明区 RGB | 均值 149、亮度标准差 11.1 → **透明区仍保留原始影像** |
| 忽略 alpha 渲染 | 原影像 + AI 上色的绿色水系（正常） |
| 尊重 alpha 渲染 | 只剩几条深绿水系（即用户看到的「什么都没有」） |

**结论**：不是渲染 bug，也不是回注丢数据——Gemini 把「框选水系/道路并上色」实现成了「透明画布上只画被标注要素」，alpha 因此只在要素处为 255。RGB 通道里原影像完好。

**修复**：见「修改内容」17/18 —— 判定为退化产物时默认按 RGB 显示（保住原始影像），并给出可一键改回的说明；用户仍可在菜单里勾回「按 alpha 显示」。

**待用户实机验证**

1. 导入一个带黑底/白底的 3 波段 TIF → 右键 → 「背景透明（NoData）」→ 输入 `0`（或点快捷值）→ 背景应立即消失。
2. 导入 4 波段 RGBA 的 TIF → 不设 NoData 也应显示透明；再设 `0` 后确认透明区域没有扩大（真实黑色地物不被吃掉）。
3. 单波段 DEM → 设 `-9999`，确认背景透明且色带拉伸不变。
4. 坐标往返：导出 PNG → 用带透明背景的 AI 结果回注 → 面板出现「已识别透明背景」提示 → 自动加载后透明区域在地图上仍是透明（不是白块）。
5. 关闭再打开图层可见性、缩放多级，确认透明区域不闪烁、不出现黑边。

---

## 变更文件清单

前端：`ol/data-import/raster/{rasterLayerFactory,nonGeorefTiffLayer,rasterSamplers}.ts`、`common/layer-tree/{protocol.ts,menu/{types,contextMenu,commandDispatcher}.ts,components/{TOCTreeItem.ts,TOCTreeItem.vue,TOCPanel.ts},composables/useTreeActionDispatcher.ts}`、`common/shell/{SidePanel.ts,SidePanel.vue}`、`common/data-import/components/{GeorefStudio.ts,GeorefStudio.vue}`、`app/{HomeView.ts,HomeView.vue}`、`app/composables/{useHomeTocAndAttributeActions.ts,useHomeLayerAndMapRouting.ts}`、`ol/layer/composables/{useUserLayerActions.ts,useUserLayerApiFacade.ts}`、`ol/components/MapContainer.ts`、`ol/composables/useMapBootstrap.ts`、`ol/stores/layer/layerTreeBuilder.ts`、`assets/toc-theme.css`、`locales/{zh-CN,en-US}/misc.ts`、`tests/raster/rasterNodataStyle.test.ts`

后端：`domains/tiles/georef/{georef_engine.py,router.py}`、`app.py`、`tests/test_georef_restore_alpha.py`

文档：`README.md`、`Docs/README_EN.md`、`Docs/Guide/CHANGELOG.md`、本日志

---

### 实机反馈追查 2（同日 11:57）：导入后「整幅全黑」

用户导入同一张回注 TIF 后看到**整幅纯黑矩形**（QGIS 正常，QGIS 会自动读 alpha 只显示非透明像素）。排查过程与结论：

| 检查项 | 结果 |
|---|---|
| 文件本身 | `count=4`、`colorinterp=(r,g,b,alpha)`、alpha 96.8% 为 0；透明区 RGB 均值 149（影像完好） |
| 默认 style（无 `style`） | 正确：只显示不透明的水系，其余透明 |
| 自定义 style `['color', b1, b2, b3, 1]` | **整幅全黑** |
| 自定义 style 只把 b1 放进红通道 | 得到 `≈(0, 30/255, 40/255)` 的暗青色 → **b1 被读成 0** |
| 抓取的片段着色器 | 结构正确：`getBandValue(1.0,0,0)` → `texture2D(u_tileTextures[0], v_textureCoord+vec2(dx,dy))[0]`，`u_texturePixelWidth=256`、`u_texturePixelHeight=294.4`（非 0，故 dx=dy=0） |

**根因（归一化口径不一致）**：多波段默认 `normalize: true`，OL 在 `loadTile_` 里把每个样本写成 `clamp(gain*v+bias, 0, 255)` 的 `Uint8Array`，纹理按 `UNSIGNED_BYTE` 上传，`texture2D` 采样返回的是**已归一化的 0~1**。样式里却按 0~255 的口径写 `['/', ['band', n], 255]`，于是每个通道变成 `0.6/255 ≈ 0.002` → 黑；alpha 也变成 0.002 → 「按 alpha 显示」时整幅近乎全透明（与「什么都没有」一致）。反向关掉 `normalize` 虽能拿到原始值，但 16 位影像会被 `clamp` 成一片白。

**修复**：多波段彻底不用自定义 style，改用 OL 的 source 级能力（都在**原始值域**工作，与位深/归一化无关）：
- 忽略 alpha → `sources[0].bands = [1,2,3]`，纹理没有 alpha 通道，默认 style 渲染为不透明 RGB；
- NoData → `sources[0].nodata = value`，OL 逐样本比较原始值，命中后自动追加 alpha 波段并 `discard`，语义天然是「所有样本同时等于 NoData」；
- 两者都不需要自定义 shader，也就不存在归一化域的口径分歧。单波段保持「色带 + 掩膜」的 style（`normalize: false`，原始值域自洽）。
- 改值需重建 source：`createGeoTiffSource(nodata, ignoreAlpha)` 抽成工厂函数，`applyRasterNodata` 里 `layer.setSource(...)`。

**教训**：在 OL 里对多波段写 `['band', n]` 之前，必须先确定该 source 的 `normalize` 状态；「默认 style 好看、自定义 style 全黑」这类现象优先怀疑归一化域，而不是纹理或波段号。

## 遗留与风险

1. **`standardTocItem.metadata` 是「当前值」的唯一通道**：图层记录不随 `user-layers-change` 出站（`emitUserLayersChange` 只带白名单字段），所以 NoData 当前值写在 standard item 的 metadata 里。若后续新增「不重建数组只改属性」的路径，需同步写这一处，否则菜单会显示旧值。
2. **多波段掩膜语义固定为「所有显示样本同时等于 NoData」**（由 OL 的 `source.nodata` 逐样本比较给出）：无法表达「仅用某一波段判背景」（如用 NIR 判水体）。若将来需要，应改为在菜单里选波段并自行写 style——届时必须按 `normalize` 状态决定是否除以 255。
3. **并行批次**：三维侧（`cesium/composables/dataImport/rasterNoData.ts`）由另一批次同时实现，事件名与「三波段同值」口径已对齐；但 `Home` 层当前对非 `ol` 引擎直接拒绝，若 3D 侧要复用同一菜单项，需要把该分支改成按引擎下发。
4. **退化产物判定是启发式**：透明占比 ≥90% 且透明区亮度标准差 ≥6。若某张合法抠图恰好把原始影像留在透明区（部分工具会保留），会被误判为「该忽略 alpha」——菜单勾选项可一键改回，提示里也写明了路径。
5. **检测成本上限**：只对 ≤500 万像元的影像做 alpha 采样（AI 回注产物长边 ≤2048）。更大的正射影像跳过检测，代价是这类影像若也是透明画布产物，需要用户手动勾选。
6. **alpha 全 255 时不写第 4 波段**：若用户后续想手动声明「透明」，只能通过 NoData 菜单（值掩膜），不能用 alpha —— 这是有意的体积取舍。
