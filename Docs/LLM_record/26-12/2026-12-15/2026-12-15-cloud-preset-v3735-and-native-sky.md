# 体积云三档观感回归 V3.7.35 + 恢复 Cesium 原生天空/大气/光照

> 日期：2026-12-15
> 任务等级：L2（质量预设重写 + 管线阶段收缩 + 多个模块门控清理；无新增后端改动）

## 背景

V3.7.36–V3.7.38 为修复像素爆炸、档位亮度与地平线症状，对体积云做了两类改动，
产生了两个用户可见的副作用：

1. **三档观感退化**：为满足「档位不得改变亮度」的回归断言，三档被强行统一为
   `sunIntensity=8 / cloudExposure=1.2 / multiScatteringOctaves=6 / secondaryRayDistance=360`，
   云体整体偏灰、层次弱，不如 V3.7.35 的亮白云观感。
2. **原生天空被体积云接管**：`AtmospherePostProcess` 关闭 `scene.skyAtmosphere.show` 并
   自建天空后处理 stage，`AerialPerspectiveEffect` 对全部像素重做空中透视与 tonemap，
   导致 Cesium 原生的天空/大气/光照（尤其黄昏、晨晓效果）在开启体积云后失效；
   为防其它模块把天空改回去，`cesiumAtmosphere.ts`、`CesiumAdvancedEffects.ts`、
   `useCesiumAtmosphereAndHud.ts`、`FluidSimulationPanel.ts`、`fxState.ts` 还加了一圈
   `isCloudPipelineActive` 门控与「体积云 ↔ 地面大气」互斥。

## 本轮修改

### 1. 三档预设对齐 V3.7.35 观感

`cloudQualityPresets.ts` 重写三档 `params`（保留像素预算、自适应、BSM 同步、地面阴影地板等本批修复）：

| 参数 | smooth | balanced | ultra |
|---|---|---|---|
| `sunIntensity` | 40 | 18 | 20 |
| `cloudExposure` | 2.2 | 2.8 | 3.0 |
| `skyToSunRatio` | 0.2 | 0.26 | 0.28 |
| `aerialPerspectiveScale` | 0.35 | 0.55 | 0.75 |
| `multiScatteringOctaves` | 1 | 2 | 6 |
| `secondaryRayDistance` | 200 | 340 | 440 |
| `maxSteps` / `maxStepsToSun` | 144 / 3 | 220 / 5 | 340 / 6 |
| `cloudResolutionScale` | 0.67 | 0.85 | 1.0 |
| `pixelBudget` | 1.1M | 2.0M | 3.6M |
| `distFadeStart` / `distFadeEnd` | 48 / 52 km | 58 / 62 km | 76 / 82 km |
| `maxRayDistance` | 52 km | 62 km | 82 km |
| `lensFlareEnabled` | false | false | true |

- `secondaryRayDistance` 仍走固定积分总长度的公式（`stepSize = rayDistance·(r−1)/(r^ic−1)`），
  采样数不再改变光学厚度；三档分别取 200/340/440 m，对应 V3.7.35 旧公式
  `stepSize = minSecondaryStepSize / iterCount` 在各档的实际积分总长度，避免 360 m 统一值
  把流畅/均衡档阴影压得比 V3.7.35 更厚更暗。
- `skyLightScale` 默认回到 1.0（V3.7.35 管线默认），`SHARED_LOOK` 中新增 `groundShadowFloor: 0.3`。
- `shapeDetailAmount` 与 V3.7.35 一致：smooth 为 0，balanced/ultra 为 1（仅前两层）。
- `applyCloudQualityPreset` 仍保留用户 `adaptiveQuality` / `targetFps`，移除所有自定义天空参数。

### 2. 恢复 Cesium 原生天空/大气/光照

管线从 `Atmosphere → Aerial → Cloud` 三个自定义 stage 收缩为 `NativeSky → CloudGroundShadow → Cloud`：

- `AtmospherePostProcess.ts` 新增 `createStage` 选项（默认 true）。`createStage: false` 时
  只加载 Bruneton LUT 供云光照使用，不加载 sky shader、不创建天空 stage、不写
  `scene.skyAtmosphere.show`；`destroy()` 不再改写 `skyAtmosphere.show` 并统一销毁 LUT 纹理。
- `AerialPerspectiveEffect.ts` 新增 `shadowOnly` 模式：只做 BSM 地面云影采样，
  使用新增的 `cloudGroundShadowShader.ts`（输出 `originalColor.rgb * shade`，含
  `u_cloudShadowFloor` 漫射地板，不加载 LUT、不做 `GetSkyRadianceToPoint` 与 tonemap）。
- `ThreeGeospatialPipeline.ts`：`AtmospherePostProcess` 传 `createStage: false`，
  `AerialPerspectiveEffect` 传 `shadowOnly: true`，只注册云影与体积云两个 stage。
- `setupCloudIntegration.ts`：删除 `captureSkyState` / `applySkyOwnedByPipeline` /
  `restoreSkyState` 与 Tellux 大气关闭/恢复，不再修改 `skyAtmosphere.show` / `skyBox.show` /
  `backgroundColor`。
- `cesiumAtmosphere.ts`、`CesiumAdvancedEffects.ts`、`useCesiumAtmosphereAndHud.ts`、
  `FluidSimulationPanel.ts`：移除全部 `isCloudPipelineActive` 门控。
- `fxState.ts`：删除「体积云 ↔ 原生地面大气」互斥；`cloudModule.ts` / `cloudParamsApply.ts`
  删除失效的自定义天空/曝光控件与映射。

## 验证

- `npx vue-tsc --noEmit`：通过。
- `npx vitest run`：88 文件 / 680 用例通过（含 `tests/cesium` 19 文件 / 137 用例）。
- `npx vitest run tests/cesium`：通过；新增断言覆盖：三档 V3.7.35 观感取值、
  `cloudGroundShadowShader` 不含天空/tonemap 代码、管线 `groundShadowFloor=0.3`、
  云激活期间原生 `skyAtmosphere/skyBox/backgroundColor/Tellux` 保持不变。
- `node scripts/bundle-shaders.mjs --check`：5 个 shader 与 public 镜像一致。
- 门禁：`CheckStructureTree.py`、`CheckDocumentation.py`、`CheckDomainDeps.py`、
  `CheckUiConventions.py`、`CheckVueParadigm.py`、`CheckConfigRegistry.py`、
  `CheckVersionConsistency.py` 全部通过。

## 遗留与待实机验证

1. 原生天空下的云体亮度：`sunIntensity`/`cloudExposure` 与 Cesium 原生 tonemap 的组合需实机确认，
   若过曝或仍偏灰，优先调面板「太阳强度 / 云曝光 / 天空补光」。
2. 黄昏/晨晓：确认原生天空、太阳光照与云体受光方向一致，云体不再出现自定义大气的暖黄偏色。
3. 云影：确认 `shadowOnly` 地面云影在移动视角/暂停时间下仍跟随云场漂移。
4. `AerialPerspectiveEffect.destroy()` 现在统一销毁 `this.textures`；当前 `shadowOnly` 不加载 LUT，
   非 `shadowOnly` 路径需确认无外部共享纹理引用。
5. 移动端与高 DPR 屏的帧率与像素预算表现未在真机验收。
