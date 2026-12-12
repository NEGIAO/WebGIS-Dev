# 2026-12-12 暂存区 Code Review：多波段栅格全黑 + NoData 解析/读取缺陷修复（L2）

## 日期与时间

2026-12-12 13:55

## 任务等级

L2（Code Review + Bug 修复；改动 3 个源码文件 + 1 个测试文件 + 文档）

## 版本

**V3.7.29（不 +1）**。

> **§5 版本号规则豁免说明**：按 §0 优先级 1（用户在当前/此前会话的明确指令），本批暂存区改动已统一归并为唯一版本 V3.7.29。
> 本次修复的对象是**尚未提交的同一批改动**（HEAD 仍为 V3.7.28），若再加一个修订号会产生「从未发布的前序版本」。
> 因此本次不升版本，修复内容作为 V3.7.29 条目的第 17 项追加，并在交接块中显式标注该豁免。

## 问题分析

对 `git diff HEAD`（62 个已暂存 + 38 个工作区改动，合计 ~4000 行新增）做全量 Code Review，定位到 4 个缺陷，其中 1 个为阻断级。

| # | 症状 | 根本原因 | 受影响模块 |
|---|---|---|---|
| 1 | 三波段普通 TIF 与四波段 RGBA TIF 在二维地图上**整幅全黑**，无任何 RGB | `buildMultibandColorExpression()` 把颜色缩放到 **0~1** 后传给 `['color', r, g, b, a]`；而 OL 的 `ol/expr/gpu.js` 在编译时会把 r/g/b **再除以 255**（alpha 不除）。8 位原始值 169 → `169/255/255 ≈ 0.0026` → 量化后为 0 | OL 栅格工厂 |
| 2 | 文件声明了 `GDAL_NODATA`，背景却完全不透明（三维 / 非地理参考预览） | `parseNodataSpec()` 的单值正则只认 `\d+(\.\d+)?`，而 GDAL 把 float32 NoData 写成 `-3.4028234663852886e+38`，number 经 `String()` 往返必然是指数写法 → 解析返回 `error` → 调用方丢弃规格 | `rasterUtils` / 三维加载器 / 非地理参考预览 |
| 3 | 二维侧 `GDAL_NODATA` 取值错误，NoData 永远匹配不上 | 二维用 `image.getGDALNoData()`，该方法**无条件截掉字符串最后一个字符**（假定 NUL 结尾）。GDAL 写出的标签多不带 NUL：`-9999` → `-999`、`-3.4e38` → `-3.4e3` | OL 栅格工厂（三维侧已有 `readGdalNoData` 规避） |
| 4 | 用户设置 float32 哨兵 NoData 时「点了应用，画面毫无变化」且无提示 | 掩膜条件要写成 GLSL 字面量，指数写法会被 `numberToGlsl` 拼成非法 GLSL（`1e-7.0`）→ 片元着色器编译失败、整幅消失，故代码跳过这类字面量；但注释仍写「source 级掩膜仍是权威口径」，而该批已删除 source 级掩膜 → 实际无任何掩膜 | OL 栅格工厂 |

**为什么第 1 条是阻断级**：`['color']` 的 RGB 参数是 **0~255 口径**（`vec4(r / 255.0, …)`），这是 OL 表达式最容易踩的一处口径约定。单波段色带用的是 `['color', 32, 164, 72, 1]` 这类 0~255 字面量，因此不受影响——与用户反馈「只有三/四波段是黑的」完全吻合。

## 修改内容

### 一、多波段颜色通道口径修正（缺陷 1，阻断级）

1. `buildMultibandColorExpression()` 的 `scale()` 改为把原始值缩放到 **0~255**：`['*', (band - min) / range, 255]`。编译后 GLSL 为 `(((band - min) / range) * 255.0) / 255.0`，每个通道只除一次。
2. 顺手清理 `redExpr = hasRgb ? scale(1) : scale(1)` 的恒等三元。
3. 文件头注释与函数注释同步纠正：原文写「自定义 style 一旦按原始值写就会整幅发黑」，方向恰好相反——按 0~255 写才是对的。

### 二、NoData 指数写法支持（缺陷 2）

4. `NODATA_SINGLE_RE` 扩展为 `^-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?$`，接受 `1e-7` / `-3.4028234663852886e+38`。
5. 区间正则**保持不支持指数**：`1e5-2e5` 无法与「两个单值」可靠区分，宁可报错（已在测试中锁定该边界）。

### 三、GDAL_NODATA 读取口径统一（缺陷 3）

6. `readGdalNoData()` 从 `cesium/.../geoTiffUtils.ts` 下沉到 `@common/data-import/rasterUtils`（二维 / 三维必须同一口径）；`geoTiffUtils` 改为再导出，既有 import 路径不变。
7. `rasterLayerFactory` 改用 `readGdalNoData(firstImage)` 替代 `firstImage.getGDALNoData()`。该值同时流入 `detectDataRange()`、`createNonGeorefTiffLayer()` 与采样器，一处修正三处受益。

### 四、不可表达字面量的显式化（缺陷 4）

8. `buildBandNodataCondition()` 的误导性注释改写：明确「指数写法在 style 层无法表达，且 |v| ≥ 1e21 在 JS 里必然是指数写法，不存在安全单字面量」，并指向 TODO P0-6。
9. 新增 `warnUnrepresentable()`：被跳过的字面量按会话去重后 `console.warn`，不再静默。
10. 新增 `hasExpressibleNodata()`：`applyRasterNodata()` 在**改动状态之前**校验，整条规格都表达不出来时直接抛错（上层转 `NODATA_APPLY_FAILED` 并弹提示）。原实现先写 `nodataState` 再建 style，一旦失败会留下「元数据显示已设置、画面没变」的不一致。

### 五、测试

11. 新增 `readGdalNoData` 用例 4 例（无 NUL 终止符 / 带 NUL / float32 哨兵 / 缺标签与异常）。
12. 新增 `parseNodataSpec` 指数写法用例（含数值入参），并把原先断言「`1e-7` 非法」的用例改正——那条断言锁住的正是缺陷本身。
13. 新增 `buildMultibandColorExpression` 的 GLSL 编译断言 3 例：直接调 OL 的 `buildExpression` 编译成 GLSL，断言「每个通道只被 255 除一次」「不出现 `) / 255.0) / 255.0`」。这类口径错误靠肉眼看表达式发现不了。
14. 新增「float32 哨兵无法表达 → 不生成掩膜」用例，把已知限制显式锁定，避免后续改动悄悄改行为。

### 六、文档

15. `Docs/TODO/bugfix-optimization-plan.md` 新增 **P0-6**（二维栅格 NoData 指数写法字面量的根治方案：改回 source 级 `nodata`）。
16. `Docs/Guide/CHANGELOG.md` 的 V3.7.29 条目追加第 17 项。
17. 本日志。

## 修改原因

- 第 1 条让本批的**核心功能（多波段 TIF 正常显示）完全不可用**，属必须当场修复的阻断缺陷。
- 第 2、3 条是同一件事的两半：解析器不认指数写法 + 读取器截尾。任一条单独修好都无法让 float 影像的 NoData 生效，必须同时修。
- 第 4 条的价值在于「诚实」：与其静默假装成功，不如明确告知并记入 TODO。掩膜静默失效是最难被用户定位的一类问题（表现为「功能没做」）。
- 测试全部指向**根因**而非现象：GLSL 编译断言直接锁住 0~255 口径，`readGdalNoData` 用例直接锁住截尾行为。

## 影响范围

OL 栅格工厂（颜色表达式 / NoData 应用入口 / GDAL 读取）、`common/data-import/rasterUtils`（解析器 + 新增共享读取器）、三维 GeoTIFF 渲染（再导出路径）、前端单测、TODO 与 CHANGELOG。**未改动**后端、部署面、配置 key。

## 解决方案

| 缺陷 | 方案 | 选型理由 |
|---|---|---|
| 1 | 缩放目标 0~1 → 0~255 | 唯一符合 OL `['color']` 契约的写法；不引入额外算子，GLSL 仍是单次除法 |
| 2 | 正则扩展指数写法（仅单值） | 数值入参来自 GDAL，`String()` 往返必然指数化，不扩展就等于「float 影像永远用不了 NoData」。区间保持严格，避免语法歧义 |
| 3 | 读取器下沉到 common 并复用 | 二维/三维必须同一口径；再导出保持既有 import 路径不变，零破坏 |
| 4 | 导入期 warn + 改值期抛错 + TODO | 在 style 层无法根治（GLSL 字面量物理上表达不了 3.4e38），先保证「不静默」，根治留 P0-6 |

## 性能指标

不适用（未涉及性能路径；`readGdalNoData` 只在导入期调用一次）。

## 测试方案

### Agent 已执行

- `npx vitest run tests/raster` → **53 passed**（原 47，新增 6 例；其中 3 例为 GLSL 编译断言）
- `npx vitest run`（全量）→ **84 passed / 10 files**
- `npx vue-tsc --noEmit` → **0 错误**
- `npx eslint`（改动目录）→ **0 问题**
- `./.venv/Scripts/python.exe -m pytest tests/test_georef_restore_alpha.py -q` → **8 passed**
- 门禁：`CheckStructureTree` 801/801 ✅ · `CheckConfigRegistry` ✅ · `CheckDomainDeps` 0 ✅ · `CheckVueParadigm` 76 个全通过 ✅ · `CheckUiConventions` ✅ · `CheckVersionConsistency` V3.7.29 ✅
- 真实样本回读：`public/ShareData/河南大学金明校区/Henu_动漫风格.tif`（3 波段 8 位）经 `renderGeoTiffToCanvas` 输出 `[169,177,140,255]`，与 `readRGB()` 一致；修复前后 GLSL 对照见下。

```
修复前： vec4(((band1 - 0.0) / 255.0) / 255.0, …)     ← 二次归一化，量化后为 0（全黑）
修复后： vec4((((band1 - 0.0) / 255.0) * 255.0) / 255.0, …)
```

### 待用户实机验证

1. 二维导入三波段 RGB TIF → 应正常显示彩色影像（此前全黑）。
2. 二维导入四波段 RGBA TIF（坐标回注产物）→ RGB 正常且透明区仍透明。
3. 二维导入单波段 TIF → 色带渲染不变（本次未改动该路径）。
4. 右键栅格 → 「背景透明（NoData）」输入 `0` 或点常用值 `0` → 黑底变透明；输入 `0,255` → 黑白底同时透明；输入 `0-10` → 区间透明。
5. 导入一个 float32 DEM（带 `GDAL_NODATA=-3.4028234663852886e+38`）→ 三维侧背景应透明（缺陷 2 已修）；二维侧控制台会出现一条 `NoData 值 … 无法写成 GLSL 字面量` 告警，且菜单里应用同一值会明确报错（缺陷 4 的已知限制，见 TODO P0-6）。
6. 移动端（触屏）打开该菜单 → 输入框与按钮 ≥40px 可点。

## 变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/ol/data-import/raster/rasterLayerFactory.ts` | 颜色缩放改 0~255（阻断修复）；改用共享 `readGdalNoData`；新增 `hasExpressibleNodata` / `warnUnrepresentable`；修正误导注释与 apply 顺序 |
| `frontend/src/domains/common/data-import/rasterUtils.ts` | 单值正则支持指数写法；新增共享 `readGdalNoData` |
| `frontend/src/domains/cesium/composables/dataImport/geoTiffUtils.ts` | 删除重复实现，改为再导出 `readGdalNoData` |
| `frontend/tests/raster/rasterNodataStyle.test.ts` | 新增 GLSL 口径断言 3 例 + `readGdalNoData` 4 例 + 指数写法用例；改正原「`1e-7` 非法」断言 |
| `Docs/TODO/bugfix-optimization-plan.md` | 新增 P0-6（source 级掩膜根治方案） |
| `Docs/Guide/CHANGELOG.md` | V3.7.29 条目追加第 17 项 |
| `Docs/LLM_record/26-12/2026-12-12/2026-12-12-raster-nodata-code-review-fixes.md` | 本日志 |

## 遗留与风险

1. **P0-6（已记 TODO）**：二维 float32 哨兵 NoData 的掩膜在 style 层物理上无法表达，需改回 source 级 `nodata`。当前行为：三维正常、非地理参考预览正常、二维明确报错/告警。
2. **`GDAL_NODATA=nan` 仍未支持**：`readGdalNoData` 对 `nan` 返回 `null`（`Number.isFinite` 拦截）。float 影像用 NaN 作 NoData 时不会自动透明；语法上也没有 `nan` 记号。属独立小需求，未纳入本次。
3. **`RasterLayerFactoryDeps.message` 为死参数**：`rasterLayerFactory.ts` 声明并在 `useLayerDataImport` 传入，但工厂内零使用（「透明画布兜底提示」随最终方案删除后遗留）。不影响行为，未清理以免扩大 diff。
4. **`CesiumLayerRecord.rasterAlphaBand` 已成纯元数据**：最终方案删除了「忽略透明通道」开关，该字段仍由 adapter / 节点构建透传但无消费方。同上，未清理。
5. **本批 `.github/workflows/deploy.yml` 的 LFS 规则变更**（新增 `*.tif` / `*.tiff`，并把 `ShareData/**` 改为 `frontend/public/ShareData/**`）已核对：两个 job 的仓库根布局不同，全路径写法正确，未发现缺陷。属 §2.3 部署面，仅记录不改动。
6. **未做真机 / 浏览器实机验证**：以上「Agent 已执行」均为静态与单测层面，视觉结论仍需用户按「待用户实机验证」逐条确认。
