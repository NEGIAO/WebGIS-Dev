# 3D Tiles 逐顶点地形贴合精度升级（Plan A）

- 日期：2026-12-30
- 范围：通用 3D Tiles 贴地 3.0（逐顶点地形贴合）运行期管线
- 关联样例：`frontend/public/tileset/city/tileset.json`（镇远古城，381 个 `b3dm`，10,052 栋建筑，19.14 km × 15.51 km，外接球直径 24.63 km）

## 1. 已验证根因

1. **网格过粗导致峡谷架桥悬空**：`tilesetTerrainConform.ts` 默认使用 `33×33` 网格覆盖 `2 × boundingSphere.radius`（24.63 km × 24.63 km），间距约 **769.7 m**，远大于镇远舞阳河峡谷宽度（200–400 m），双线性插值将河谷高程大幅抬高。
2. **GLSL UV 半像素偏移 Bug**：`conformSample` 使用 `clamp(uv, 0.0, 1.0) * res - 0.5`，而网格端点 `col=0 / n-1` 对应 `uv=0.0 / 1.0`，正确映射应为 `clamp(uv, 0.0, 1.0) * (res - 1.0)`；旧公式产生最高约 0.5 格（~385 m）的水平采样错位。
3. **外联子 JSON 未展开导致采样过粗**：`tilesetLeafSampling.ts` 仅遍历根 `tileset.json` 内联节点，在镇远样例上停留在 2 个 19 km 级外联盒子（`10_431_820.json`、`10_432_820.json`），8 角最小高程受地球曲率影响偏低约 3.9 m，且按视野 refit 容易无可用样本。
4. **整幅位移全塞入顶点着色器**：`tryApplyTerrainConform` 将 `tileset.modelMatrix` 复位为原始矩阵，数百米抬升全部由 GPU 顶点着色器承担，瓦片包围盒滞留地下，`currentBaseHeight` 停留在数据原始底面。
5. **非正方形足迹浪费采样预算 + 缺少视野高密嵌套网格**：正方形外接球包络浪费了矩形数据大量采样点，且按视野重贴合时未构建局域高密子网格。

> 说明：底图 CRS 差异（例如截图 1 的高德影像 GCJ-02 与 WGS84 地形/白膜约 400–550 m 水平错位）属于底图源坐标系问题，不在本轮贴地 3.0 改造范围内；实机验证需切换至 WGS84 影像（如天地图影像/Bing/ArcGIS）。

## 2. 设计与改动文件

1. `frontend/src/domains/cesium/composables/dataImport/loaders/tileset/tilesetLeafSampling.ts`
   - 新增受限 BFS 外联子 JSON 展开（`MAX_EXTERNAL_JSON_DEPTH = 3`、`MAX_EXTERNAL_JSON_FETCHES = 20`、`MIN_INLINE_LEAVES_BEFORE_EXPAND = 24`），跳过 `file://` URL，失败节点保留自身包围盒回退。
2. `frontend/src/domains/cesium/composables/dataImport/loaders/tileset/tilesetTerrainConform.ts`
   - 紧 ENU 包络计算 `computeTightConformBounds`（基于采样点足迹，退化时回退根 `boundingVolume` / 球半径，重居中并加安全边距）。
   - 各向异性网格分辨率 `resolveConformGridDimensions`（`MIN=17`, `MAX=193`, `MAX_CONFORM_POINTS=16641`, `TARGET_CONFORM_SPACING=50 m`；在 19.1×15.5 km 镇远范围自动生成约 143×116 ≈ ~135 m 间距，较旧 770 m 提升约 5.7×）。
   - 矩形 `fillHoles(deltas, validMask, cols, rows)`。
   - 基线/残差拆分：计算中位 `baselineOffset` 与 `residualDeltas = deltas - baselineOffset`，`applyTilesetTerrainConform` 支持按 `baselineTranslation` 平移 `fixedToEnu` 原点，使 `positionWC_orig + baselineTranslation` 精确映射回同一 ENU 坐标。
   - 视野局部高密子网格 `buildDetailConformGrid`（`TARGET_DETAIL_SPACING=20 m`, `MAX_DETAIL_POINTS=9409`，共享全局 `baselineOffset`）。
   - 修复 GLSL `conformSample` UV 映射为 `clamp(uv, 0.0, 1.0) * max(res - 1.0, 0.0)`，并新增 `conformSampleDetail` 与边缘 `smoothstep(0.0, 0.08, detailEdge)` 平滑融合。
3. `frontend/src/domains/cesium/composables/dataImport/loaders/tileset/tilesetTerrainFit.ts`
   - 接入 `computeTightConformBounds`、各向异性自动网格、可选 `region` 局域 `detailGrid`、`baselineOffset` 刚性平移 + 着色器残差位移，保持文件行数 ≤ 700。
   - `fitTilesetToTerrain` / `refitTilesetToTerrain` 启用贴合后同步 `currentBaseHeight = bottomH + baselineOffset` 并输出 `globalSpacing` / `detailSpacing` / `baselineOffset` / `cols` / `rows`。
4. `Docs/Architecture/cesium-rendering-and-ground-placement.md`
   - 更新“逐顶点地形贴合（贴地 3.0）”章节以匹配最新实现契约。
5. `frontend/tests/cesium/tilesetTerrainConform.test.ts` & `frontend/tests/cesium/tilesetTerrainFitSafety.test.ts`
   - 新增 UV 公式、各向异性紧包络、基线/残差与 `fixedToEnu` 平移一致性、嵌套 detail 网格与 uniform、外联子 JSON 受限 BFS、fit/refit 激活贴合与 `baselineOffset` 同步单测。

## 3. 验证矩阵

### Automated Verified
- Vitest（`frontend/`）：`npx vitest run tests/cesium/tilesetTerrainConform.test.ts tests/cesium/tilesetTerrainFitSafety.test.ts tests/cesium/terrainGroundPlacement.test.ts tests/cesium/importTerrainFallback.test.ts tests/cesium/georefTilesetImport.test.ts tests/cesium/r2GroundingAndBudgetMachine.test.ts tests/cesium/buildingBatchInteractiveTerrainThematic.test.ts` → **7 files / 66 tests passed (1.65s)**。
  - 新增单测覆盖：UV `res - vec2(1.0)`（不含 `* res - 0.5`）与 `u_conformDetailEnabled` / `texture(u_conformDetailHeight`、紧包络与各向异性网格预算（`cols > rows`，19.1×15.5 km 间距 `< 160 m`）、`baselineOffset` + `residualDeltas` 精确重构及 `fixedToEnu` 按 `baselineTranslation` 平移对齐、嵌套 `detailGrid` 共享 `baselineOffset` 与四角 UV 映射 `[0, 1]`、受限 BFS 外联子 JSON 展开与失败回退、`fitTilesetToTerrain` / `refitTilesetToTerrain` 启用贴合后 `modelMatrix` 抬升与 `detailSpacing` 输出（实测 `117×141`、全局 `82.8 m`、局域 `60.1 m`、基线 `384 m`）。
- Typecheck：`npm run typecheck` (`vue-tsc --noEmit`) → **exit 0**。
- ESLint：`npx eslint --max-warnings=0 src/domains/cesium/composables/dataImport/loaders/tileset/tilesetTerrainConform.ts src/domains/cesium/composables/dataImport/loaders/tileset/tilesetTerrainFit.ts src/domains/cesium/composables/dataImport/loaders/tileset/tilesetLeafSampling.ts` → **exit 0**。
- 行数确认：`tilesetTerrainConform.ts` **573 行**、`tilesetTerrainFit.ts` **659 行**、`tilesetLeafSampling.ts` **441 行**（均 ≤ 700）。
- 仓库门禁（`Scripts/`）：
  - `CheckStructureTree.py` → **exit 0**（文档 `1102` · 磁盘 `1102` · 漏登记 `0` · 幽灵 `0`）
  - `CheckDocumentation.py` → **exit 0**（后端 `210/210` · TODO `48`）
  - `CheckConfigRegistry.py` → **exit 0**（catalog `174` · `VITE_` `26`）
  - `CheckDomainDeps.py` → **exit 0**（`TOTAL: 0`）
  - `CheckVueParadigm.py` → **exit 0**（`92 个 全部通过`）
  - `CheckUiConventions.py` → **exit 0**（`z-index 0` · `select 0` · `svg 12` · `hex 169/169`）
  - `CheckArchGuardrails.py` → **exit 1（既有无关文件基线回退，本次 3 个修改文件均 ≤ 700 行）**：`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=25/23 · PY>850=2/2`，报告的两个超长文件为任务外既有文件：`frontend/src/domains/cesium/composables/dataImport/vectorPrimitiveBatch.ts (765)`、`frontend/src/domains/cesium/services/portrayal/cesiumEntityCompiler.ts (739)`。

### Needs Real-Device / Manual Verification
- 在 WebGL2 浏览器中使用 **WGS84 影像底图**（天地图影像 / ArcGIS / Bing）+ 真实地形（天地图 / ArcGIS / Cesium World Terrain）重新加载 `public/tileset/city/tileset.json`，核验镇远古城河谷与山坡建筑贴地情况、无半像素偏移与无包围盒误裁剪闪烁。
- 缩放至峡谷近景后执行「按视野贴合」，核验局域高密网格（~20 m 间距）衔接平滑、边缘无明显接缝。
- 验证切换地形、切回椭球地形及手动拖动高程滑杆后状态可逆，无残留位移或着色器编译告警。
- 需注意：`public/tileset/city` 本身无地下防悬空裙边与逐栋高程烘焙，极陡崖上大跨度单体建筑仍可能存在轻微斜切或下坡角露缝（属源数据物理边界）。

## 4. 第二轮排查与修复（实机截图反馈）

实机截图确认：
- `GeoJSON` 合批建筑（`extrudedBuildingBatch` + 逐栋地形采样 + 5 m 下沉裙边）在 Google 影像 + 天地图地形下**严丝合缝**；
- `镇远古城` 3D Tileset 的逐顶点着色器**实际生效**（左山坡建筑随山体爬升），但暴露两个明确缺陷：
  1. **稍微移动视图前景整片瓦片消失**：Cesium 1.146 默认开启 `dynamicScreenSpaceError: true`、`foveatedScreenSpaceError: true`、`cullRequestsWhileMoving: true`、`cullWithChildrenBounds: true`；叠加 `Model3DTileContent.js:490`（`cull: false // The model is already culled by 3D Tiles`）与仅 `18.9 m` 高的未位移包围盒（实际建筑被残差着色器拉低/抬高 ±150~250 m），导致微移/平视视角时 CPU 视锥直接误裁整块前景瓦片。
  2. **额外固定浮高（约 +6 m）**：`expandExternalJsonLeaves` 停在 25 个 2–6 km 外联父盒子，旧 `bvToBaseSample` 对 `box` 取 8 角 `minH`（受地球曲率沉降影响最低达 `-6.61 m`），`fitTilesetToTerrain` 再取 `p05 = -6.01 m`（而 381 个 `b3dm` 真实底面 `p50 = -0.09 m`），给整城额外叠加约 **+6 m** 固定浮高。

### 追加改动
- `frontend/src/domains/cesium/composables/resourceBudget.ts`（90 行）：新增 `STABLE_TILESET_DISPLAY_OPTIONS` 与 `applyStableTilesetDisplay(tileset)`，关闭 `dynamicScreenSpaceError` / `foveatedScreenSpaceError` / `cullRequestsWhileMoving` / `cullWithChildrenBounds` / `skipLevelOfDetail`。
- `tilesetSampleLoaders.ts`（293 行）& `tilesetLoader.ts`（461 行）：应用 `STABLE_TILESET_DISPLAY_OPTIONS`；样例 `镇远古城` `maximumScreenSpaceError` 由 `10` 收紧至 `4`。
- `tilesetTerrainConform.ts`（685 行）：`applyTilesetTerrainConform` 挂载 `attachConformBoundsGuard`，关闭动态裁剪并在 `tileLoad` / `tileVisible` 与初始遍历时将 `TileOrientedBoundingBox` / `boundingSphere` 沿垂轴外扩残差幅度（+30 m 缓冲，上限 `MAX_CONFORM_DELTA`），在 `clearTilesetTerrainConform` 时移除监听并完整恢复原包围盒。
- `tilesetLeafSampling.ts`（534 行）：`bvToBaseSample` 对 `box` 改取盒心底面高程，消除宽盒子 8 角曲率沉降偏低。
- `tilesetTerrainFit.ts`（681 行）：先写入 `tileset.modelMatrix = baselineMatrix` 再挂载包围盒外扩保护（避免 `updateTransform` 覆盖），并将逐顶点贴合 `baseH` 由 `p05` 改为 `p50`（镇远样例 `bottomH` 由 `-6.01 m` 收敛至 `-1.94 m`，消除约 **4.1 m** 固定浮高）。
- `frontend/tests/cesium/tilesetTerrainConform.test.ts`：新增关闭动态裁剪、瓦片包围盒外扩（10 m → 290 m）与清除恢复回归单测。

### 追加自动化验证
- Vitest：`6 files / 59 tests passed (1.79s)`。
- Typecheck：`npm run typecheck` exit 0。
- ESLint：6 个改动文件 `--max-warnings=0` exit 0。
- 行数确认：`90 / 461 / 293 / 534 / 685 / 681`（均 ≤ 700）。
