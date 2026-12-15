# 3D Tiles 逐顶点贴地与体积云预算/云影同步

> 日期：2026-12-14 21:30（Asia/Shanghai）
> 任务等级：L3（跨地形贴地渲染、云影正确性与帧预算；方案见 [Cesium 性能、贴地与渲染统一方案](../../../TODO/2026-12-14-cesium-performance-grounding-rendering-unification-plan.md)）
> 关联架构：[Cesium 渲染、贴地与资源预算](../../../Architecture/cesium-rendering-and-ground-placement.md)

## 问题

用户反馈三项具体缺陷：

1. **大范围 3D Tiles 贴地效果极差**：整套数据共享同一底部高度，落在崎岖地形上。既有实现用「叶子包围盒 × 地形」估一个整体垂直位移，且当高差跨度 > 50 m 时**直接拒绝配准**并提示「请按建筑重新处理源高程」——用户看到的仍是原始漂浮/埋入状态。
2. **体积云难看且慢**：流畅档也卡，极致档画质可接受但硬件要求过高。
3. **云影不跟随云**：主云随风漂移，地面云影只在相机跳变前后出现位置变化，移动视图时云动了、阴影没动。

## 根因

| 症状 | 根因 |
|---|---|
| 贴地无效 | 单一 `modelMatrix` 是刚体变换，只能表达一次垂直平移；地形起伏数百米时不存在同时贴合的单一平移量，代码因此主动拒绝 |
| 流畅档仍卡 | Viewer 保留 DPR：2× DPR 的 1080p 屏绘制 3840×2160 ≈ 830 万像素，0.55 缩放后仍有 250 万像素进入 raymarch；自适应只看相对比例，没有绝对像素上限 |
| 云影不跟随 | `CloudShadowPass.updateDynamicParams` 刻意把风/演化偏移排除在变更检测外，BSM 重绘只靠 `clockElapsedSeconds` 差值兜底；时钟暂停/倍率 0/时间轴拖动时差值为 0，BSM 永不重绘，而主云 uniform 每帧读新偏移 |
| 云影「只有前后两态」 | 4 级联 × 512² 图集在 `shadowFar=30 km` 下远级联 texel ≈ 150 m，texel snap 量化跳变肉眼可见 |

## 方案与实施

### 1. 逐顶点地形贴合（新增 `tilesetTerrainConform.ts`）

- ENU 规则网格采样地面高程（默认 33×33，单边上限 40 km），位移 = 地形高程 − 数据底部高程。
- 位移编码为 `R32F` 单通道纹理；R32F 在 WebGL2 默认不可线性过滤，着色器内手工 4 抽头双线性；采样空洞用邻域均值补齐（避免「钉住」的孤立顶点）。
- `Cesium3DTileset.customShader` 顶点位移：沿 ECEF 径向推动顶点，模型空间方向用 `transpose(mat3(czm_model))` 逐瓦片求解，并对 `modelScale` 做反缩放，适配各瓦片自己的 RTC 与朝向。
- 启用判据三条同时成立：地形跨度 > 50 m、数据底部采样极差 ≤ max(8, min(30, 地形跨度×0.1))、覆盖 ≤ 40 km。第二条用于区分建筑白膜与倾斜摄影——后者逐顶点拉平会破坏真实几何，仍保留原行为并告警。
- `tileset.customShader` 由 `tilesetMaterial` 独占：`buildCustomShader` 新增 `conform` 参数合成位移 uniform 与 `terrainConformDisplace()`；新增 `syncTilesetTerrainConformShader` 作为唯一同步入口。原始材质/高度分层（style 上色）走「只改顶点、不改片元」的位移 shader，避免覆盖颜色语义。
- 生命周期：切地形时重建网格（位移依赖具体地形）；切回椭球或 reset 时释放纹理并重建 shader；刚性配准重新生效前先清除位移，防止两者叠加。

### 2. 云像素预算（重写 `cloudRenderBudget.ts`）

- 新增 `pixelBudget`（smooth 1.1M / balanced 2.0M / ultra 3.6M 像素）与 `setViewport()`；有效分辨率 = `min(质量档上限, sqrt(budget / drawingBufferPixels))`。
- 像素预算触顶时暂停自适应降采样（此时降低 scale 对成本无影响，只会让窗口放大后突然变糊）。
- `setupCloudIntegration` 每帧同步绘制缓冲尺寸，分辨率变化时重建云 stage；初始化即按预算降采样。

### 3. 云影同步修复（`CloudShadowPass.ts`）

- `updateDynamicParams` 对 `localWeatherOffset` / `shapeOffset` / `shapeDetailOffset` 做阈值检测（`OFFSET_DIRTY_EPSILON = 1e-5`，约半个天气 texel），跨阈值置 `_offsetDirty`。
- `render()` 的门控改为 `_offsetDirty && framesSinceRender >= interval`，删除对 `clockElapsedSeconds` 差值的依赖；新增相机位移 > 20 km 的强制重绘兜底。重绘后清零脏标记并记录相机位置。

### 4. 画质与预设重调

**用户第二轮反馈：流畅档观感不错（够白），档位越高云越黑、「阴影越强」。** 复查后确认这是档位设计缺陷，不是参数调得不巧：

- `marchOpticalDepthToSun` 的 `stepSize = u_minSecondaryStepSize / iterCount`，使太阳方向积分的**总长度**随采样数指数增长（ic=1 → 100 m，ic=2 → 150 m，ic=4 → 375 m，ic=6 → 1050 m）。而 `iterCount = remap(mipLevel, 0, 1, maxStepsToSun + 1, 1) - jitter`：`maxStepsToSun`（3/4/5）与 `mipLevel`（分辨率 0.62/0.75/0.9 决定）**同时**抬高了光学厚度。ultra 在 mip 0 时积到 1050 m 云体，是 smooth（375 m）的 2.8 倍，`exp(-od)` 直接塌成黑色。
- ultra 的 `multiScatteringOctaves` 反而设为 3（低于 balanced 的 4），而阶数决定厚云的多次散射能量，等于「最黑的一档拿最少的散射阶数」。
- ultra 默认开启 `shadowLengthEnabled`（丁达尔），它通过 `GetSkyRadianceToPoint(..., shadowLen, ...)` 压暗云体的空中透视，是唯一会改变亮度的效果项。

修复：

1. **固定太阳方向积分长度**：`stepSize = rayDistance·(r−1)/(r^ic−1)`，总长度恒为 `secondaryRayDistance`，采样数只影响精度不影响亮度；新增 uniform `u_secondaryRayDistance`，三档统一 360 m（≈ 既有流畅档近景观感）。
2. **亮度参数三档同值**：`multiScatteringOctaves` 统一 3；`shadowLengthEnabled` 三档关闭并移出 `NATURAL_CLOUD_LOOK`，避免旧存档里的 `true` 让「切回流畅档仍偏黑」，需要光束时由面板显式开启。
3. **阴影观感收敛**：`shadowFar` 由 22/26/30 km 收窄为 22/24/26 km，`shadowMapSize` 512/512/1024 与 `shadowPcfTaps` 6/8/12 配合，使 ultra 的高密度 texel 用更柔的滤波呈现，避免「档位越高阴影越硬越强」。
4. 预算参数维持：`cloudResolutionScale` 0.62/0.75/0.9、`maxSteps` 112/160/224、`pixelBudget` 1.1M/2.0M/3.6M。

档位差异现在只落在采样数、分辨率与阴影图上，观感（云的白度、厚度、阴影强度）三档一致。

### 5. 云体自阴影面过暗（用户第三轮截图反馈）

用户提供三档实拍截图：流畅档偏白可接受，均衡/极致档出现大面积中性深灰云块，且档位越高越深。

定量核对阴影面的亮度链路。云体在背光（自阴影）状态下，太阳直射项 `exp(-od)` 在 od≈20~40 时已归零，可见亮度只剩两项：

1. **多次散射级数** `Σ 0.5^i·phase(g_i)·exp(-od/2^i)`：od=20 时 3 阶 ≈0.012、5 阶 ≈0.031、6 阶 ≈0.045、8 阶 ≈0.064——阶数是该分量的唯一控制量。
2. **天空半球补光** `skyColor·(1/4π)·skyGradient·skyLightScale`：与 od 无关，是真正的亮度地板。

默认 `skyLightScale=1` 时地板对应 sRGB 约 0.38（即截图里的深灰），而真实云背光面应在 0.6~0.7。修复：

- `skyLightScale` 默认 1.0 → **2.5**（放入 `NATURAL_CLOUD_LOOK`，三档一致），阴影面地板抬约 2.5 倍；受光面由太阳直射项主导，不会整体过曝。该参数已加入 `scalarKeys`，并在面板光照分组新增「天空补光」滑杆（0.5~5）。
- `multiScatteringOctaves` 3 → **6**（三档一致），厚云阴影面的多次散射能量再提约 3.7 倍。
- `maxStepsToSun` 3/4/5 → **统一 4**：固定积分长度后，采样数只带来 Jensen 型二阶偏差（细采样更容易采到致密核心 → od 偏高 → 略暗），统一后彻底消除档位差异。

预期效果：阴影面 sRGB 由约 0.38 提升到约 0.58~0.62，受光面约 0.80，对比度保持约 2.5:1，不再是「黑块」。

## 验证

- 新增 `tests/cesium/tilesetTerrainConform.test.ts`（6 项）：启用判据、ENU 网格位移与行主序、位移钳位与覆盖率拒绝、空洞补齐、GLSL 位移方向、无上下文时回退。
- `tests/cesium/cloudShadowSync.test.ts` 新增 2 项：时钟冻结时云场漂移仍按 interval 重绘；亚门限抖动不重绘。
- `tests/cesium/cloudRenderBudget.test.ts` 新增 2 项：像素预算在 2× DPR 下把缩放压到 0.364 且不叠加自适应；**三档所有影响亮度的参数完全一致**（档位只允许改预算）。
- 结果：`vue-tsc --noEmit` 0 错误；`vitest run` **88 files / 678 tests 全通过**；ESLint（改动文件）0 错误；`CheckStructureTree` / `CheckDomainDeps` / `CheckUiConventions` / `CheckVueParadigm` / `CheckDocumentation` / `CheckVersionConsistency` 全部通过。

## 未验证与边界

- **没有真实 WebGL 实机验收**：本环境无法确认逐顶点位移在真实 3D Tiles 上的视觉结果（尤其瓦片接缝、法线光照与拾取），也未测 GPU 帧时与显存。位移网格精度、`R32F` 采样与 `czm_model` 语义均基于 Cesium 1.146 源码与类型核对，需实机确认。
- 逐顶点贴合是低频校正（网格间距 100~1000 m），不修正单体建筑自身高程错误，也不消除瓦片间接缝。
- i3dm 传统实例化（`USE_LEGACY_INSTANCING`）下 `czm_model` 不含实例变换，位移方向可能不准；当前未做类型探测。
- 云影同步修复解决的是「云场漂移不触发重绘」，若用户反馈的「阴影不动」另有屏幕空间成因，需在实机上用「暂停风场 + 平移相机」的对照实验进一步定位。
- 像素预算的绝对数值是估算（按 raymarch 像素 × 步数建模），需按真实 GPU 帧时校准。

## 变更文件

- 新增：`frontend/src/domains/cesium/composables/dataImport/loaders/tileset/tilesetTerrainConform.ts`、`frontend/tests/cesium/tilesetTerrainConform.test.ts`。
- 修改：`tilesetTerrainFit.ts`、`tilesetMaterial.ts`、`terrain/strategies/tilesetGroundStrategy.ts`、`cloud/cloudRenderBudget.ts`、`cloud/cloudQualityPresets.ts`、`cloud/lib/CloudShadowPass.ts`、`cloud/setupCloudIntegration.ts`、`layers/useCesiumLayerAdapter.ts`、`locales/{zh-CN,en-US}/cesium-basic.ts`、`locales/{zh-CN,en-US}/cesium-module-1.ts`、`tests/cesium/{cloudShadowSync,cloudRenderBudget}.test.ts`。
- 文档：`Docs/Architecture/cesium-rendering-and-ground-placement.md`、`Docs/Guide/frontend-structure.md`、本文。
