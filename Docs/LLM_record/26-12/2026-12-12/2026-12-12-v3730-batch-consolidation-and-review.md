# 2026-12-12 暂存区归并为 V3.7.29 + Code Review 修复（归并收尾 / L2）

## 日期与时间

2026-12-12 12:45

## 任务等级

L2（跨前后端 Code Review + 版本归并 + 文档/结构树同步；本会话另派 2 个子代理分别收敛后端与三维侧）

## 版本

正式版本 **V3.7.29**（HEAD 为 V3.7.28）。按用户明确指令，本批暂存区的多次不规范提交信息（内部迭代号 V3.7.29–V3.7.31）统一归并为唯一版本号 V3.7.29。

> **§5 版本号规则豁免说明**：规范默认要求「一次会话一个修订号、不合并」。本次归并是用户显式指令（把多次迭代整合为一个统一版本），故按用户指令执行，并在 CHANGELOG 与本日志中留痕；除版本号表述外，§4 单一事实来源（版本只在根 README、历史只在 CHANGELOG、日志只在 `Docs/LLM_record/`）全部照常遵守。

## 问题分析

对暂存区做全量 Code Review 后，核心症状与根因如下：

| # | 症状 | 根本原因 | 受影响模块 |
|---|---|---|---|
| 1 | 多波段栅格导入后「整幅全黑 / 什么都没有」 | 第一版用自定义 `style.color` 表达透明度：多波段默认 `normalize: true` 时 tile 数据写成 `Uint8Array`，着色器里 `['band', n]` 采样到的是**已归一化 0~1**，而样式按 0~255 口径写了 `['/', ['band', n], 255]` → 恒约 0.002 | OL 栅格工厂 |
| 2 | 单波段色带遇到指数写法的字面量时图层直接消失 | OL 的 `numberToGlsl` 会给不含 `.` 的数字补 `.0`，`1e-7` / `1e+21` 被拼成非法 GLSL（`1e-7.0`）→ 片元着色器编译失败 | OL 栅格工厂 |
| 3 | NoData 重建失败时「点了没反应也不报错」 | `dispatchLayerAction` 只返回布尔「是否被消费」，异步处理器的结果与 rejection 只写进 `lastDispatchError` + `console.warn`；`handleSetLayerNodata` 直接丢弃返回值 | 统一动作路由 / HomeView |
| 4 | 非法 NoData 输入会把用户已设好的背景值**静默清除** | 分发层把非有限数值 `Number(raw)` 兜底成 `null`（null = 清除）；`<input type="number">` 又会先把非法文本清空 | 图层树动作分发 / TOC 菜单 |
| 5 | 2 波段（LA / 双波段数据）预览颜色整体跑偏 | `buildRgbaFromBands` 在非 RGB 时三通道都取第 1 波段，但 G/B 用了**第 2 波段**的 min/max 做拉伸 | OL 非地理参考预览 |
| 6 | 回注接口 500 会把内部异常文本回显给前端 | `detail=f"回注失败：{str(exc)[:120]}"`；`Image.open` 的异常同样被拼进 `ValueError` | 后端 georef 路由 |
| 7 | 超大图回注会先解码再报尺寸超限 | 尺寸校验放在 `np.asarray` 之后，`Image.open` 只读文件头、像素尚未进内存，此时校验才是安全的 | 后端 georef 引擎 |
| 8 | 三维 NoData 连点 / 失败时元数据与画面不一致 | `setNoData` 无重入保护，await 期间图层可能被移除；adapter 返回失败仍回写 `nodataValue`；失败路径未回收 Blob URL | Cesium 栅格 / 元数据店 |

## 修改内容

### 一、版本归并（V3.7.29）

1. 根 `README.md` 三处版本号、`Docs/README_EN.md` 对应三处、`Docs/Guide/CHANGELOG.md` 新增 V3.7.30 条目（含归并说明 + 6 篇过程日志链接）、`backend/app.py` 注释中的版本号，统一为 **V3.7.29**。
2. 过程日志保留原文件名与正文不改写，仅在文首补记归并说明作为追溯链（`2026-12-12-raster-nodata-transparency.md`、`2026-12-12-fix-georef-restore-nodata-keyerror.md`、`2026-12-12-cesium-raster-alpha-band.md`、`2026-12-11-georef-sidecar-autofill.md`、`2026-12-11-fix-mobile-layer-panel-overflow.md`）。

### 二、二维栅格 NoData / alpha（本会话直接修改）

1. **多波段 NoData 改用 source 级选项**：`sources[0].nodata`（OL 在**原始值域**逐样本比较，全部样本等于 NoData 才追加 alpha 波段并 `discard`，天然是「所有样本同时等于 NoData」语义）。不再为多波段写自定义 shader，从根上消除归一化域分歧。
   > 注：本会话早前设计的 `sources[0].bands = [1,2,3]`（忽略 alpha 时裁掉 alpha 波段）与「透明占比检测」已由并行会话按用户要求整体移除（见「遗留与风险」第 2 条），当前二维链路不再提供「忽略透明通道」开关；三维侧开关仍在。
2. **单波段保留色带 style**（`normalize: false`，原始值域自洽），并加固：① `min === max` 会让 `interpolate` 生成 `(x - s) / (s - s)` → NaN，强制 `max = min + 1`；② 指数写法字面量收敛为 GLSL 安全值（`isGlslSafeNumber` / `glslSafeBound`），NoData 相等掩膜只在字面量安全时追加（source 级掩膜已是权威口径，不构成降级）。
3. **改 NoData / ignoreAlpha 改为原子重建**：先 `await nextSource.getView()` 校验通过再 `layer.setSource()`，配合重入令牌（只认最后一次请求），状态仅在成功后提交；失败以 `NODATA_APPLY_FAILED` 抛出并由上层提示。OL 10 的 `Source` **没有** `dispose()`（继承链 `Source → BaseObject → Observable → EventTarget`，不含 `ol/Disposable`），故不做销毁调用。
4. **失败可见化**：新增 `dispatchLayerActionAsync(action) → { handled, result, error }`；`handleSetLayerNodata` 改用它，`result.success === false` 或 `!handled` 时 `message.error`（`NODATA_INVALID` / `NODATA_APPLY_FAILED` / `NOT_RASTER` / `LAYER_NOT_FOUND` 全部有提示）。
5. **非法值不再静默清除**：分发层对非有限数值改为 `message.warning` + 终止；菜单输入框由 `type="number" step="any"` 改为 `type="text" inputmode="decimal"`，非法文本得以保留并报错，而不是被浏览器清空后当成「清除」。
6. **触屏档补齐**：NoData 输入框 / 应用按钮 / 常用值胶囊 / 勾选行统一 ≥40px（`pointer: coarse` 档）。
7. **2 波段拉伸区间修正**：`buildRgbaFromBands` 在 `!hasRgb` 时 G/B 改用第 1 波段自己的统计，避免拿第 2 波段（可能是 alpha）的 min/max 去拉伸灰度。

### 三、后端坐标回注（子代理 B 完成，本会话已核验 diff）

1. `restore_geotiff()` 透明背景改为写 4 波段 RGBA（`count=4` + `photometric=RGB` + `ALPHA=YES`），alpha 全 255 时仍写 3 波段；**不写 GDAL 内部 mask**（1 bit 会把半透明软边缘二值化）。
2. 透明判定改为保守口径 `_transparency_state()`：波段名含 `A/a`、`info["transparency"]`（PNG tRNS / 调色板透明）、或模式不在 `_KNOWN_OPAQUE_MODES` 内，一律按「有透明」处理；未知模式标记 `unverified` 并保留 4 波段。
3. 尺寸校验前置到解码之前（`Image.open` 之后、像素进内存之前）；`DecompressionBombError` 单独报错；`MemoryError` / `KeyboardInterrupt` 不再被降级成业务错误。
4. 500 响应不再回显 `str(exc)`：改为通用文案 + `logger.exception`（导出与回注两处）。
5. 回读校验新增「波段数一致」与「第 4 波段已登记为 alpha」两条断言。
6. 响应头 `X-Georef-Alpha-Preserved` 保留并加入 CORS `expose_headers`。

### 四、三维栅格 NoData / alpha（子代理 A 完成，本会话已核验 diff）

1. 新增 `rasterNoData.ts`：per-id 重入令牌、await 前取好图层句柄、await 后校验「令牌未过期 / 记录未销档 / 图层仍在 `imageryLayers` 内」，整段 try/catch + `finally` 回收未被接管的 Blob URL；换层时继承 `alpha` / `show`。
2. `cesiumLayers.setNoData` 改为 async：**只有 adapter 返回 `true` 才回写** `nodataValue` / `ignoreRasterAlpha`，失败 / 抛错 / 未注册一律不写并提示。
3. `geoTiffUtils.ts` 新增 LA（`spp===2` 且文件带 alpha）分支：原始 interleaved + 灰度 alpha，不套高程色带；删除已成死代码的 alpha 补丁。
4. `rasterHeightMesh.ts` 的 `translucent` 计入 `hasAlphaBand`；`geotiffLoader.ts` 的 `pendingEntry` 补 `hasAlphaBand`。
5. 新增单测 9 例（`tests/raster/cesiumRasterAlpha.test.ts` 共 23 例）。

### 五、移动端搜索面板

`LocationSearch.vue` 的 `.pagination` 补 `flex-wrap: wrap`：面板在窄屏下会收缩，不换行时三个子项会被挤到容器外。

## 修改原因

- 透明度/掩膜一旦写进自定义 shader，就必须同时对齐 OL 的归一化域与 alpha 接回方式，任何一处口径不一致都会整幅黑屏或丢透明；把语义交给 source 级选项是唯一「不依赖着色器细节」的稳定解。
- 「失败无提示」是本批最容易被用户当成功能没做的缺陷：NoData 重建是异步的（要重新解码 / 校验视图），失败面比同步动作大得多。
- 静默把非法输入当成「清除」会毁掉用户已经调好的背景值，属于不可见的破坏性降级。
- 回注接口的异常文本回显属信息泄露面；尺寸校验后置属内存放大面。

## 影响范围

图层树动作分发、统一动作路由、HomeView TOC 动作、OL 栅格工厂 / 采样器 / 非地理参考预览、OL 搜索面板、Cesium 栅格渲染与元数据店、后端 georef 引擎与路由、前端单测与后端回归、README / README_EN / CHANGELOG / 结构树 / 过程日志。

## 解决方案

- 方案对比（多波段透明度）：① 自定义 `style.color`（已证伪：归一化域分歧导致整幅全黑）；② `normalize: false` + 原始值域 shader（16 位影像会被截断成一片白）；③ **source 级 `nodata` + `bands`（选定）**——OL 的 `composeTile_` 在原始值域逐样本比较，只有全部样本等于 NoData 才判透明，语义与「三波段同值」完全一致，且不需要任何着色器。
- 方案对比（失败可见化）：① 在每个调用点各自 try/catch；② **在路由层提供异步感知分发（选定）**——一次改动覆盖所有异步处理器，调用方只需判断 `handled` / `result.success`。
- 方案对比（回注透明）：① 写 GDAL 内部 mask（1 bit，半透明边缘被削平）；② **写第 4 波段 + `ALPHA=YES`（选定）**——保住 0~255 真实不透明度，OL 默认 style 直接按 alpha 合成。

```mermaid
flowchart TD
    A[右键「背景透明（NoData）」] --> B[useTreeActionDispatcher 校验数值]
    B -- 非法 --> B1[message.warning 并终止<br/>不再静默清除]
    B -- 合法 --> C[dispatchLayerActionAsync]
    C --> D[setUserLayerNodata<br/>await applyRasterNodata]
    D -- 校验失败 --> E[layerActionFailed<br/>NODATA_APPLY_FAILED]
    D -- 成功 --> F[重建 source + setSource<br/>回写 metadata]
    C -- handled=false --> G[message.error]
    E --> G
    F --> H[message.success / TOC 刷新]
```

## 性能指标

未实测（本批无性能相关改动；`buildRgbaFromBands` 仅改拉伸区间取值，复杂度不变）。

## 测试方案

### Agent 已执行

| 项 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `npx vue-tsc --noEmit` | exit 0，无输出（含并行会话重构后的最新工作区状态） |
| 前端单测（12:38，并行会话重构前） | `npx vitest run` | 10 files / **74 passed**（含 `tests/raster` 37 例） |
| 前端单测（交接时复跑） | `npx vitest run tests/raster` | `cesiumRasterAlpha.test.ts` 23 passed；`rasterNodataStyle.test.ts` **7 failed**——失败原因是并行会话已删除 `buildRasterSourceOpts` 的 `bands` 选项与 `evaluateAlphaLayout`，该测试文件尚未同步（详见「遗留与风险」第 2 条），**非本会话改动引入** |
| ESLint（本会话改动文件 10 个） | `npx eslint <files>` | exit 0 |
| 后端回归 | `pytest tests/test_georef_restore_alpha.py tests/test_georef_throttle.py tests/test_cors_middleware.py -q` | **19 passed**（7 warnings，均为 Pydantic `max_items` 弃用提示） |
| 版本一致性 | `python Scripts/CheckVersionConsistency.py` | OK **V3.7.29**（README 3 处 + CHANGELOG 一致） |
| 结构树 | `python Scripts/CheckStructureTree.py` | 文档条目 801 = 实际文件 801，漏登记 0、多余 0 |
| 配置登记 | `python Scripts/CheckConfigRegistry.py` | B1–B4 / F1–F3 全通过（catalog 164 key） |
| 域依赖 | `python Scripts/CheckDomainDeps.py` | 4 个方向均 0 |
| Vue 范式 | `python Scripts/CheckVueParadigm.py` | 76 组件全部通过 |
| UI 约定 | `python Scripts/CheckUiConventions.py` | z-index 84/84、原生 select 19/19、内联 svg 63/65、硬编码色值 976/990（全部持平或低于基线） |
| 平台红线 1–8 | `rg -i "<§11.1 禁项枚举>" backend/ deploy/ frontend/src/ .github/` | 仅命中已知假阳性 `xray` → 体积云 `maxRayDistance` 等；剔除该词后 **0 命中** |
| 平台红线 9 | `rg "ALLOW_PRIVATE_HOSTS=true\|ALLOWED_HOSTS=\*\|RATE_LIMIT=0" deploy/.env` | **REDLINE-9-CLEAN**（实测 `PROXY_ALLOW_PRIVATE_HOSTS=false`、`DOWNLOAD_ALLOW_PRIVATE_HOSTS=false`、`PROXY_RATE_LIMIT=600`） |

### 待用户实机验证

1. 导入**多波段** TIF（≥3 波段）→ 右键「背景透明（NoData）」→ 分别填 `0` 与 `255`：预期背景区变透明、其余像元颜色不变（不要出现整幅全黑 / 全白）。
2. 导入**单波段** TIF → 设 NoData：预期色带仍正常、背景透明；`min === max` 的常量影像不应出现整幅失效。
3. 在 NoData 输入框里输入 `abc` / `1e-7`：预期**提示非法并保留原值**（不应被静默清除，也不应让图层消失）。
4. 故意改一个不存在的图层 id（或对非栅格图层）触发失败：预期出现 `message.error` 提示，而不是静默无反应。
5. 坐标往返：导出 PNG → 用带透明底的 PNG 回注 → 下载 GeoTIFF 后分别导入 2D 与 3D：预期透明区仍是透明（不是白底实心块），半透明边缘不被削平。
6. 移动端（390×844）搜索出结果后翻页：预期分页行在窄面板内换行而不溢出。

## 变更文件清单

> 说明：本会话**未执行任何 Git 写操作**（无 `git add` / `commit` / `stash` / `reset` / `checkout`）。工作区改动由外部机制自动进入暂存区。

### 本会话直接修改

| 路径 | 说明 |
|---|---|
| `frontend/src/domains/ol/data-import/raster/rasterLayerFactory.ts` | 多波段透明度改 source 级选项；单波段色带 GLSL 安全化与退化保护；`applyRasterNodata` 原子重建 + 重入令牌 |
| `frontend/src/domains/ol/data-import/raster/rasterSamplers.ts` | 非 RGB（2 波段）拉伸区间修正 |
| `frontend/src/domains/common/layer-tree/actions/unifiedActionRouter.ts` | 新增 `dispatchLayerActionAsync`（结果 / 异常回传） |
| `frontend/src/domains/common/layer-tree/composables/useTreeActionDispatcher.ts` | 非法 NoData 值改为提示并终止，不再静默清除 |
| `frontend/src/app/composables/useHomeTocAndAttributeActions.ts` | NoData 失败显式 `message.error` |
| `frontend/src/domains/common/layer-tree/components/TOCTreeItem.vue` | NoData 输入改 `text` + `inputmode=decimal`；触屏档 ≥40px |
| `frontend/src/domains/ol/search/components/LocationSearch.vue` | `.pagination` 补 `flex-wrap: wrap` |
| `Docs/Guide/CHANGELOG.md` / `README.md` / `Docs/README_EN.md` | 归并为 V3.7.29 + 新增「本批 Code Review 修复」小节与日志链接 |
| `Docs/LLM_record/26-12/2026-12-12/*`（5 篇） | 文首补记版本归并说明 |
| `Docs/TODO/bugfix-optimization-plan.md` | 追加本批侧发现 |
| 本日志 | 归并与 Code Review 记录 |

### 子代理完成（已核验 diff）

| 路径 | 说明 |
|---|---|
| `backend/domains/tiles/georef/georef_engine.py` | 4 波段 RGBA 回注、保守透明判定、尺寸校验前置、异常不透传、回读校验 |
| `backend/domains/tiles/georef/router.py` | 500 不再回显 `str(exc)`；`X-Georef-Alpha-Preserved` |
| `backend/app.py` | 注释版本号 V3.7.29 |
| `backend/tests/test_georef_restore_alpha.py` | 回归补到 8 例（+ 路由契约 / CORS expose_headers / P 模式 tRNS） |
| `frontend/src/domains/cesium/composables/dataImport/rasterNoData.ts`（新增） | 三维 NoData 重算：重入令牌 / 销档校验 / Blob URL 回收 |
| `frontend/src/domains/cesium/stores/cesiumLayers.ts` | `setNoData` 改 async，仅成功才回写元数据 |
| `frontend/src/domains/cesium/composables/dataImport/geoTiffUtils.ts` | 新增 LA（2 波段）渲染分支；删除死代码 |
| `frontend/src/domains/cesium/composables/dataImport/{loaders/geotiffLoader.ts,rasterHeightMesh.ts}` | `hasAlphaBand` 透传 / `translucent` 口径 |
| `frontend/src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts` | `setNoData` 返回 promise |
| `frontend/tests/raster/cesiumRasterAlpha.test.ts` | 新增 9 例（共 23 例） |

## 遗留与风险

1. **多波段 NoData / alpha 的正确性依据是 OL 源码分析 + 单测，尚未在真机大图上复验**：`composeTile_` 的「原始值域逐样本比较 + 全部样本相等才透明」结论来自 `frontend/node_modules/ol/source/GeoTIFF.js` 的阅读，行为本身由 OL 保证，但仍建议按上面「待用户实机验证」第 1 条跑一遍。
2. **存在并行会话同时改同一批文件（已收敛）**：该会话已**移除二维「忽略透明通道」与「透明占比检测」整条链路**——`rasterLayerFactory.ts` 的 `buildRasterSourceOpts` 只剩 `nodata`（`bands` 选项已删），`detectFileAlphaBand` / `sampleAlphaLayout` / `evaluateAlphaLayout` 均已删除，`frontend/src` 的 OL + common + app 三层已无任何 `ignoreAlpha` / `rasterAlphaBand` / `alphaTransparentRatio` 引用；三维（Cesium）侧的 `ignoreAlpha` 开关仍保留。本会话未回退、未覆盖对方的产品决策，仅保留与之不重叠的修复（NoData 失败提示、非法值校验、2 波段拉伸区间、分页换行、后端加固、三维重入）。**连带后果（已修复）**：`tests/raster/rasterNodataStyle.test.ts` 曾残留 7 例断言已删除的 API（`bands` 选项 3 例 + `evaluateAlphaLayout` 4 例），在 12:46 的收尾中已按当前真实 API 重写（详见文末「收尾补记」），该文件已转绿。
3. **非地理参考预览路径仍未接入 LA（2 波段）alpha**：`buildRgbaFromBands` 固定取第 4 波段、`nonGeorefTiffLayer.ts` 也没有 `ExtraSamples` 判据，LA 产物在非地理参考兜底路径下 alpha 会被忽略。已记入 `Docs/TODO/bugfix-optimization-plan.md`（本轮未改，避免与并行会话抢同一文件）。
4. **三维 `setNoData` 的重入 / Blob URL 回收无单测**（需 mock geotiff + Cesium），已记入 TODO。
5. **`cesiumTocActions.ts` 调 `setNoData` 未 await**（不在子代理清单内），store 版本永不 reject，但提示时序可能早于实际结果，已记入 TODO。
6. **后端同类信息泄露面未清完**：`/estimate`（`router.py` 的 `str(exc)[:100]`）与 `_read_embedded_metadata` 的 `f"...：{exc}"` 属同一类回显，本批未动（避免越界），已记入 TODO。
7. `docs` 侧：本批改动文件未新增 / 删除文件目录项（结构树 801 = 801 持平），无需新增结构树条目。

## 平台红线自查（§11.2）

- 红线 1–8 扫描：仅命中已知假阳性（`xray` 命中体积云 `maxRayDistance` / `maxRayDist` / `rayDistance` 等标识），剔除后 0 命中 → **通过**。
- 红线 9：`deploy/.env` 未出现 `ALLOW_PRIVATE_HOSTS=true` / `ALLOWED_HOSTS=*` / `RATE_LIMIT=0` → **通过**（本批未改动该文件）。
- 本批未引入代理 / 隧道 / 浏览器自动化 / 验证码对抗 / 反向 SSH / 运行时下载执行 / Agent 系统权限 / 防休眠相关代码。

---

## 收尾补记（2026-12-12 12:50 / L2）——正式版本二次回改 V3.7.30 → V3.7.29 + Code Review 测试 Bug 修复

### 背景与动机
用户再次明确：暂存区的多次不规范 commit 需整合为**唯一版本 V3.7.29**。此前本批已归并为 V3.7.30，与 HEAD（V3.7.28）的下一修订号（V3.7.29）不符，故按用户当前指令二次回改。版本回改属 §0 优先级 1（用户当前会话明确指令），符合 §5「HEAD +1」规则；除版本号表述外，SSOT 与日志规范全部照常遵守。

### 修改内容
1. **正式版本号回改 V3.7.30 → V3.7.29（37 处，带出现次数校验的精确替换）**：
   - 根 `README.md` 三处（简介行 / 版本表首行 / 页脚）、`Docs/README_EN.md` 三处；
   - `Docs/Guide/CHANGELOG.md` 首条标题 + 归并说明 + Code Review 小节标题 + 验证记录；
   - `backend/app.py` / `backend/tests/test_georef_restore_alpha.py` / `rasterLayerFactory.ts` / `rasterNodataStyle.test.ts` 的本次批次注释；
   - 本批 6 篇过程日志文首的「正式版本 V3.7.30」声明与本归并日志正文。
   - **保留不改**：过程日志文件名中的 `v3730` 标识（§6 追溯链不改写文件名）、正文中的内部迭代号 `V3.7.29–V3.7.31`、历史批次日志（11 月及 12 月上旬）中的 V3.7.30、天气模块 V3.7.30 注释噪声（HEAD 既有、非本次范围，按 §2.4 不动）。
2. **Code Review 修复：测试与实现不同步（真实 bug）**：`frontend/tests/raster/rasterNodataStyle.test.ts` 断言的是并行会话已删除的 API（`buildRasterSourceOpts` 的 `bandCount` / `ignoreAlpha` / `bands` 三例、`evaluateAlphaLayout` 四例），实跑 `npx vitest run` 为 7 failed / 67 passed。按当前实现重写：先经历一次中间态（`buildRasterSourceOpts` 仍存在时 10 例），随后并行会话又删除该 API 并改用**多值 NoData 规格 + 自定义 color 表达式**，测试二次对齐为最终 API 共 **21 例**——`parseNodataSpec`（单值/多值/区间/混写/非法输入）、`nodataSpecMatches(All)`（闭区间端点、NaN、全波段命中）、`resolveBandBounds`（8/16 位与浮点）、`buildSingleBandColorExpression`（规格优先于单值、min===max 退化、指数写法安全化）、`buildMultibandColorExpression`（RGBA/LA、全波段掩膜、非法波段数）。该新实现此前**零测试覆盖**，现补齐。

### 验证（Agent 已执行）
| 项 | 命令 | 结果 |
|---|---|---|
| 单测（修复文件） | `npx vitest run tests/raster/rasterNodataStyle.test.ts` | **21 passed** |
| 单测（全量） | `npx vitest run` | 10 files / **81 passed**（含 raster 测试 21 例：rasterNodataStyle 21 + cesiumRasterAlpha 23） |
| 类型检查 | `npx vue-tsc --noEmit` | exit 0 |
| 版本一致性 | `python Scripts/CheckVersionConsistency.py --verbose` | **OK V3.7.29** · 四锚点一致 · 版本表 3 行 |
| 结构树 | `python Scripts/CheckStructureTree.py` | 801 = 801 · 漏登记 0 · 幽灵 0 |
| 配置登记 | `python Scripts/CheckConfigRegistry.py` | catalog 164 key · 全通过 |
| 域依赖 / Vue 范式 | `CheckDomainDeps.py` / `CheckVueParadigm.py` | 跨域 0 · 76 组件全通过 |
| UI 约定 | `python Scripts/CheckUiConventions.py` | z-index 84 / select 19 / svg 63↓ / 色值 976↓ 全通过 |
| 平台红线 1–8 / 9 | Grep 工具扫描（本沙盒 `rg` 不可用） | 禁项 0 命中 · 生产基线三项零命中 |

### 待用户实机验证
沿用上文「测试方案 → 待用户实机验证」6 条（多波段/单波段 NoData、非法值、失败提示、坐标往返透明、移动端分页）。测试层已全绿，但渲染正确性仍建议按该 6 条真机过一遍。

### Git 边界
本次全程**未执行任何 Git 写操作**（无 `git add` / `commit` / `stash` / `reset` / `checkout`）；所有改动留在工作区/暂存区由用户自行查看与提交。
