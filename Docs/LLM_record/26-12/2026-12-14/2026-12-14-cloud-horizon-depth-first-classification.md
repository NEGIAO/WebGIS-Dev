# 体积云地平线三症状修复：大气 pass 深度优先分类

> 日期：2026-12-14 21:50（Asia/Shanghai）
> 任务等级：L2（两个后处理着色器分类块重写 + shader 副本再生；无 JS 生命周期改动）

## 问题

用户报告「所有体积云渲染效果共有」的三项缺陷（开启地形 + 体积云、斜视地平线）：

1. 地平线处有一条明显直线，本不该出现；
2. 地平线之上的云全部偏黄，用户直觉判断为「天空层盖在云层之上」；
3. 上述直线 + 黄带 + 地平线上一条黑线。

## 渲染顺序核查（先否掉「图层顺序」假设）

后处理链顺序由管线固定，`postProcessStages.add` 仅出现在
`ThreeGeospatialPipeline.init()` 与云 stage 重建处，全仓无其他 add：

```
场景渲染(地形/影像 → color+depth)
  → AtmospherePostProcess   天空像素画 Bruneton 天光（applyGroundAtmosphere=false）
  → AerialPerspectiveEffect 几何像素做空中透视 + BSM 地面云影
  → VolumetricClouds        raymarch α 合成（最上层）
```

体积云恒为最上层，不存在「天空盖住云」的层级倒置。症状出现在**前两棒对「哪些像素
属于天空/地面」的判定**上——与 V3.5.30 同一类失效点，而那次明确把
`AtmospherePostProcess` 内嵌判据留作遗留项（见
`2026-08-22-cloud-aerial-terrain-aware-classification.md` §遗留与风险）。

## 根因（三症状同一根因，逐项可数值化）

关键前置事实：`czm_readDepth` 内部调用 `czm_reverseLogDepth`，还原出的窗口深度为

```
depth = far·(1 − near/(w+near)) / (far−near)  ⇒  1 − depth ≈ 1/w   （w 为视距，米）
```

于是脚本里出现过的两个阈值实际含义是：`depth ≥ 1−5e-4 ⇔ w ≥ 2 km`，
`depth ≥ 1−8e-6 ⇔ w ≥ 125 km`，而 `1−1e-7 ⇔ w ≥ 10 000 km`（即真天空）。

`atmosphereShaders.ts` 的 `main()` 旧分类：

```glsl
bool explicitGround = hitBottom || (hasSceneDepth && muLook < -0.01);
bool depthLikelySky = depth >= 1.0 - 0.0005;          // ⇔ w ≥ 2 km
bool skyOverrideFromView = (muLook > 0.075) && (depth >= 1.0-8e-6) && depthLikelySky && !explicitGround;
if (inShell) isSky = hasScene && !skyOverrideFromView ? false : (depthLikelySky && !explicitGround);
```

| 症状 | 机制 |
|---|---|
| ② 黄带 | `depthLikelySky` 把 **2 km 以外的一切几何**算作天空：远山/远城（含地平线上的建筑群）被 `getSkyRadiance` 的暖黄昏天光整片覆盖；体积云再以 α 叠在这层暖底上 → 「云发黄」 |
| ① 直线 | `muLook < −0.01` 与 `hitBottom` 的等值线都是**理想椭球等角线**，与真实山脊无关；平视时表现为屏幕上一道水平直线，两侧分别是「透传地形」与「天光覆盖地形」 |
| ③ 黑线 | 深度清空的掠射像素（射线仍与 bottom 球相交、但画面里是天空）被 `explicitGround=hitBottom` 判成地面；`applyGroundAtmosphere=0` 时该分支 `finalColor = originalColor.rgb` 直通 `backgroundColor`，而管线为避免白闪已把它压黑 → 地平线上一条黑带。既有「黑带救援」（`lum<0.04`）要求 `!explicitGround`，恰在此情形恒不命中，故从未生效 |

`AerialPerspectiveEffect` 侧同一边界还有第二处放大：无几何像素走 limb 分支
`compositeAerialDisplay(originalColor = 线性 HDR 天光, …, inscatter, 0.45)` ——
既把天光**再加一遍** `GetSkyRadianceToPoint`（暖黄），又把线性 HDR 当作 sRGB 做
`pow(2.2)`（压暗），于是黑带外侧再套一层暖边。

## 修改内容

1. `atmosphereShaders.ts`：壳层内天空/地面判定改为**深度优先**——`hasSceneDepth`
   （`1−1e-7`）⇒ 几何、否则 ⇒ 天空；删除 `explicitGround` / `depthLikelySky` /
   `skyOverrideFromView` / `MU_EXPLICIT_GROUND` / `SHELL_SKY_DEPTH_SLOP` 与黑带救援；
   太空分支语义原样保留。`hasSceneDepth` 的 ε 由 `1e-4` 收紧到 `1e-7`（与 Aerial、
   体积云 stage 同口径），否则 10 km 外几何仍会被当作天空。
2. `aerialPerspectiveEffect.frag`：无几何像素一律 `tonemapDisplay` 透传（天空由大气
   pass 独占绘制、只画一次），删除 limb 分支的双重叠加。
3. `npm run shaders` 再生 `bundledShaders.ts` 与 `public/cloud-atmosphere/shaders/` 镜像。

## 修改原因

天空/地面判定必须只依赖深度缓冲这一「逐像素真实几何」信号；任何基于理想椭球的
角度/距离阈值在开地形后必然产生与真实山脊无关的等值线伪影。V3.5.30 已把 Aerial 侧
换成深度优先三问，但大气 pass 的同类判据当时被刻意留作遗留项（避免一次改两个 pass
难以归因），本轮把它补齐即可消除三症状。

## 影响范围

- 仅体积云管线开启时的天空像素与地平线观感：`AtmosphereFromThreeGeospatial` 与
  `AerialPerspectiveEffect` 两个 stage 的分类分支。
- 体积云 raymarch/BSM/丁达尔/曝光与 OETF 链路零改动；OL 侧、导入、TOC 无关。
- 无配置 key、无 API、无数据库改动。

## 解决方案

备选对比：

- **A. 调 stage 顺序让「天光最低」**：不可行——黄带不是独立图层，是天空分支对误判像素
  的原地改写；调序还会破坏 BSM→云合成依赖链（与 V3.5.30 结论一致）。
- **B. 只放宽/收紧阈值（如把 5e-4 改成 1e-5）**：治标。阈值仍对应某个固定视距，
  只是把等值线挪到别处，山脊与等值线依旧不重合；`muLook` 阈值同理。
- **C. 深度优先分类（选定）**：与 V3.5.30 同构，零新增 uniform、零增加采样；
  分类是连续量（几何/非几何二值），等值线消失。
- 未采用：把地形高度采样引入 shader（需要高程纹理与射线步进，成本与复杂度都远超收益，
  而深度缓冲已携带同样的信息）。

## 测试方案

### Agent 已执行

- `npm run shaders`：5 个 shader 的 `bundledShaders.ts` 与 `public/cloud-atmosphere/shaders/` 镜像再生一致；`--check` 复校通过。
- 构建产物核验：`dist/assets/createCloudAtmosphere-*.js` 内 `depthLikelySky` / `skyPocket` 均 0 处，`passOriginalSpace` 2 处 —— 新分类块确实进入产物、旧判据已彻底移除。
- 括号/标识符静态自查：两个改动文件 `{}`/`()` 收支平衡（frag 0/0、大气 mainBlock 0/0）；被删标识符（`explicitGround` / `depthLikelySky` / `skyOverrideFromView` / `SHELL_SKY_DEPTH_SLOP` / `MU_EXPLICIT_GROUND`）全仓无残留引用。
- `npx vue-tsc --noEmit` 通过；改动文件 `eslint` 无告警；`npx vitest run tests/cesium` → 19 文件 / 135 用例全通过；`npx vite build` 通过。
- 门禁：`CheckStructureTree.py`（894=894）、`CheckConfigRegistry.py`（172 key）通过。

⚠️ 未执行：实机 GPU 编译与像素级观感验证（沙盒无 WebGL2 运行环境）。GLSL 编译失败时 Cesium 会静默不显示该 stage，请以「天空是否仍然显示」作为第一判据。

### 待用户实机验证

1. 开地形 + 体积云、斜视地平线（复现图角度）→ 地平线那道直线与黑线消失；远山/远城不再被暖黄天光覆盖。
2. 云不再发黄（与天顶云同色系）；若仍偏暖，说明是云体自身的「空中透视」项（面板
   `aerialPerspectiveScale`，预设 0.45），可归零对照确认。
3. 关地形（椭球模式）平视 → 无回归（该模式本就退化为「全是几何/全是天空」）。
4. 贴地平线升降往返 → 无色带跳动、无白闪/黑闪回归。
5. 关闭体积云 → 大气面板恢复原生天空（管线 teardown 未改动）。

## 变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/cesium/modules/cloud/lib/AtmosphereFromThreeGeospatial/atmosphereShaders.ts` | 天空/地面分类改深度优先，删除椭球阈值启发式与黑带救援 |
| `frontend/src/domains/cesium/modules/cloud/lib/AtmosphereFromThreeGeospatial/Shaders/aerialPerspectiveEffect.frag` | 无几何像素透传，删除 limb 分支二次天光叠加 |
| `frontend/src/domains/cesium/modules/cloud/lib/shaders/bundledShaders.ts` | 自动再生 |
| `frontend/public/cloud-atmosphere/shaders/aerialPerspectiveEffect.frag` | 自动再生镜像 |

## 遗留与风险

- `u_applyGroundAtmosphere != 0`（本管线恒为 0）时几何分支仍走
  `GetSkyRadianceToPoint` 合成，本轮未改动；若未来启用该模式，需重新评估曝光叠加。
- 云体自身 `applyAerialPerspective` 的暖色项（`aerialPerspectiveScale`）未改动：
  它属于观感旋钮而非分类错误，若实机仍见偏暖再单独立项。
- `hitBottom` / `muLook` 仍被太空分支与地面兜底使用，保留定义。

---

## 第二轮（22:00）— 用户指出「按绘制顺序就不该判地平线」，云 stage 仍有椭球分类

用户反馈两条新证据：图一是一条**贯穿全宽、压在云前的黑线**；图二是**地平线上一整条黄色云带**。
并给出判定方向：既然顺序是「天空 → 地球（地形）→ 体积云」，云恒画在最上层，
就不需要判断地平线上下关系来渲染天空。

结论：用户判断正确，且指出了上一轮没动的第三处。上一轮只把**大气/空中透视两个 pass**
改成深度优先，但**体积云 stage 自己仍在做椭球地平线分类**：

| 旧实现 | 后果 |
|---|---|
| `rayIntersectsGround()` 以理想 bottom 球求切点 | 翻转位置是椭球切点，与真实山脊无关 → 屏幕上一条水平接缝 |
| `getRayNearFar()` 在相机低于云底且 `ground` 时返回 `(-1)` | 整条射线不画云 → 体积云被地平线切成「上/下两半」，下半截直接消失 |
| 相机高度三档（< 云底 / 层内 / 云顶上方）各用不同 near 起点 | 档位交界处再产生接缝 |
| `entryFade` 用「区间入口距离」且默认 18–60 km | 中远景云整段淡成透明，透出后面的暖色天空 → 观感即「云是黄的」 |

## 本轮修改

1. `cloudFragmentShader.ts`：**删除整套椭球分类**（`rayIntersectsGround` / `getIntersections` /
   `getRayNearFar` / `getShadowRayNearFar` / `getHazeRayNearFar`）与 `skipDepthClamp`。
   射线区间改为纯深度驱动：从相机出发，`tMax = min(sceneDepth, maxRayDistance)`，
   「有没有云」只由层间高度与密度场决定。低/高于云层的采样点直接跳球壳边界
   （`height < u_minHeight-1 || height > u_maxHeight+1 || inEmptySpace`），
   因此不再有「指向地面 → 整条射线无效」的分支，也不再有任何与地平线相关的判据。
2. 远处淡出改用 `frontDepth`（相机→云体前表面的真实距离），不再用入口距离
   （纯深度区间下入口恒为 0）；窗口默认推到 42–64 km（`maxRayDistance` 65 km），
   让「淡出到 0」与「距离截断」在同一处收敛，中远景云保持不透明。
3. 同步默认值：`cloudQualityPresets.NATURAL_CLOUD_LOOK`、`ThreeGeospatialPipeline` 默认
   `params`、云面板 `distFadeStart/distFadeEnd` 回退值。

## 第二轮验证（Agent 已执行）

- `vue-tsc --noEmit` 0 错误；改动文件 eslint 无告警；`vitest tests/cesium` 19 文件 / 135 用例通过。
- `vite build` 通过；产物 `createCloudAtmosphere-*.js` 中 `getIntersections(` / `getRayNearFar(ground` /
  `skipDepthClamp` 均为 0 处，新增「纯深度驱动」「height < u_minHeight - 1.0」各 1 处。
- 云着色器括号/圆括号收支平衡（0/0）；被删函数仅剩注释里提及。

## 第二轮待用户实机验证

1. 原角度（斜视地平线）：云不再被地平线切成两半，云带底部不再有那条贯穿全宽的黑线。
2. 地平线一带的云应恢复白色/中性；若仍偏黄，把面板「大气透视」拉到 0 再对照——
   该滑杆控制云体自身的 `applyAerialPerspective` 散射叠加，与本轮的分类无关。
3. 若「远处淡出」两个滑杆此前被保存在旧值（18/60 km），请拉到 42/64 km 或切一次质量档。
4. 低空平视地面（射线整条在云层下方）：不应出现云，且不应有明显掉帧
   （跳步已改为按采样点高度直接跳到球壳边界）。
