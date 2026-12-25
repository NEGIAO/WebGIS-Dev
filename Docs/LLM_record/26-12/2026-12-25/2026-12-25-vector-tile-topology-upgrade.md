# 矢量瓦片建筑与全要素拓扑管线升级（高德 / 腾讯 / 天地图）

- 日期：2026-12-25
- 范围：`frontend/src/domains/common/data-import/`（共享平面几何内核 + 天地图 / 腾讯 / 高德三套抓取与拓扑管线 + 单元测试）
- 参考来源：`NEGIAO.github.io` 仓库已验证的三套独立 `.mjs` 脚本（`amap_vector_fetch.mjs` 46/0、`tencent_vector_fetch.mjs` 99/0、`tdt_vector_fetch.mjs` 18/0，及真实数据 GEOS 零无效审计）

## 1. 根因分析

三套矢量瓦片提取管线的拓扑错误并非单纯来源于“未先拼接瓦片二进制”，而是**处理顺序错误**：在仍处于各厂商精确全局整数格网时，过早转换为浮点 WGS-84 经纬度并逐瓦片执行裁剪，随后在浮点空间用易受起点/绕向/舍入影响的逻辑做去重或缝合。同时，`WebGIS-Dev` 迁移版存在以下具体缺陷：

1. **天地图 (`tdtBuildingTopology.ts`、`tdt/topology/{geometry,rings,builders}.ts`)**
   - `ringArea` 未做原点平移鞋带法，在 z16–z18 大整数坐标下易失真；
   - 旧 `unionRings` 使用奇偶 `pointInRings`（重叠面互相挖洞 XOR）、硬编码 `1px` `Math.round` `pointKey` 碰撞、以及错误的尖点转向角 `(ang - inc + 2π) % 2π`；
   - `mergeIdPolygons` 与 `fuseByS8` 扁平化丢弃原始孔洞，嵌套前未按面积降序排序；回退时把彼此重叠的片段强行送入 `nestRings`；
   - `auditResidualOverlap` 仅检查顶点落入内部，漏掉零顶点内含的十字交叉（`+` 形）重叠。
2. **腾讯 (`tencentBuildingFetcher.ts`)**
   - 解码后立即转为浮点 GCJ-02 → WGS-84；
   - `parseTxTileBuildings` 与 `fetchTxBuildings` 两次执行 `ring.push(ring[0])`，导致闭合点重复；
   - 缺失环清洗（180° 折返毛刺 / T 型自相交尖点）、规范化整数去重（起点与绕向无关）、跨瓦片同高高 IoU 近重复去重、孔洞嵌套、RFC 7946 绕向规范化与重叠审计。
   - `TX_TILE_VERSION` 仍停留在 `2268`（线上实测 `2271`）。
3. **高德 (`amap/{coords,clip,decode,fetch}.ts`、`amapBuildingFetcher.ts`、`useAmapBuildingFetch.ts`)**
   - `amap/clip.ts` 使用单环 Sutherland-Hodgman，凹面跨框会产生零宽桥自相交，不支持孔洞与 `MultiPolygon`；
   - `amap/fetch.ts` 在瓦片循环内逐瓦转 WGS-84 并裁剪，缺少全局 `(R, N)` 整数格网上的规范去重、`building` 接缝缝合与近重复去重、`region` 多 LOD 去重与接缝缝合、以及重叠审计；
   - `amap/decode.ts` 未把 `meta.minZoom` / `meta.maxZoom` / `meta.drawOrder` 透传到要素属性，且将 `f.polygons` 每环拆成无孔单面；
   - `amapBuildingFetcher.ts` 同样存在双重闭合点、`toFixed(7)` 去重、无 z15 接缝缝合/清洗/绕向规范化；
   - `useAmapBuildingFetch.ts` 的 `clipFeaturesToBbox` 仅检查 `geometry.coordinates[0]`，若输出 `MultiPolygon` 会误判。

## 2. 架构与受影响模块

采用“**单一共享零依赖纯 TS 平面几何内核 + 三源各自整数格网适配**”设计，避免把 ~400 行几何代码复制三份，并严格遵守 `CheckArchGuardrails.py`（单文件 ≤ 700 行、零循环依赖、零通配 `export *` 转发壳）及 `domains/common` 隔离红线（不引入 `ol`/`cesium`）：

### 新增文件
- `frontend/src/domains/common/data-import/parsers/topology/planarRing.ts`
  - 原点平移鞋带面积、净面积、包围盒、线段相交/共线判断、`sanitizeRing`（剥除 180° 折返毛刺）、`canonicalRingKey`/`canonicalPolyKey`、`isRingSimple`、`interiorPointOfRing`（扫描线最大间隔内点）、`nestRingsToPolygons`（面积降序任意奇偶层洞嵌套）、`normalizeWgsPolygons`（RFC 7946 CCW 外环 / CW 洞 / 单次闭合）、`splitRingCycles`、`strictlyInsidePoly`/`insideOrOnPoly`/`allInsideOrOnPoly`、`polygonsStrictlyOverlap`（含十字交叉）、`polygonsTouchOrOverlap`。
- `frontend/src/domains/common/data-import/parsers/topology/planarBoolean.ts`
  - 局部原点平移 + 动态 `keyQ` 量化 + 孔感知左右测试 + 修正 `cwFromBack` 尖点转向追踪的 `planarOp`（`union`/`subtract`/`intersect`/`self_evenodd`），以及 `cleanRingToPolygons`、`unionPolygons`、`subtractPolygons`、`intersectPolygons`、`unionRings`、`clipRingHalfPlane`（SoS `(along, slope)`）、`clipRingToRectMulti`、`clipPolygonToRect`。
- `frontend/src/domains/common/data-import/parsers/amap/topology.ts`
  - 高德全局 `(R, N)` 整数格网拓扑：`emitAmapGeoJsonFeature`、`extractSeamEdges`、`dedupAmapIntFeatures`、`stitchAmapBuildings`、`dedupNearAmapBuildings`、`dedupAmapRegionLod`、`stitchAmapRegions`、`auditAmapPolygons`、`processAmapLayerInt`。
- `frontend/tests/data-import/tencentBuildingFetcher.test.ts`
  - 腾讯建筑整数管线单元测试。

### 升级文件
- `frontend/src/domains/common/data-import/parsers/tdtBuildingTopology.ts`
- `frontend/src/domains/common/data-import/parsers/tdt/topology/geometry.ts`
- `frontend/src/domains/common/data-import/parsers/tdt/topology/rings.ts`
- `frontend/src/domains/common/data-import/parsers/tdt/topology/builders.ts`
- `frontend/src/domains/common/data-import/parsers/tencentBuildingFetcher.ts`
- `frontend/src/domains/common/data-import/parsers/amap/coords.ts`
- `frontend/src/domains/common/data-import/parsers/amap/clip.ts`
- `frontend/src/domains/common/data-import/parsers/amap/decode.ts`（保持 < 650 行）
- `frontend/src/domains/common/data-import/parsers/amap/fetch.ts`
- `frontend/src/domains/common/data-import/parsers/amapBuildingFetcher.ts`
- `frontend/src/domains/common/data-import/parsers/amapVectorFetcher.ts`
- `frontend/src/domains/common/data-import/useAmapBuildingFetch.ts`
- `frontend/tests/tdt/tdtVectorTopology.test.ts`
- `frontend/tests/data-import/amapVectorFetcher.test.ts`
- `Docs/Guide/frontend-structure.md`（仅局部同步 `parsers/`，保留现有 `georef` 未提交改动）

## 3. 验收标准与验证计划

1. **几何与拓扑不变量（自动化单测）**：
   - 天地图：重叠 Union 无 XOR 挖洞、跨缝院落孔洞保留、边界 180° 毛刺裁剪、尖点/8 字形清洗、3 层岛中洞嵌套、`+` 字交叉审计、`fuseByS8` 保留 `propSources` 顺序语义与回退不扁平。
   - 腾讯：单次闭合无重复点、T 型尖点清洗 `_sanitized=1`、旋转/绕向无关整数去重、跨瓦同高 IoU≥0.75 近重复去重、异高裙楼+塔楼保留并标 `_topo_overlap=1`、同高重叠标 `_topo_review=1`、CRS84 与 RFC 7946 绕向。
   - 高德：`(R, N)` 精确往返与 z15 接缝对齐、建筑接缝缝合与面积守恒、近重复建筑去重、多 LOD 区域去重（不跨 `region_class`）、凹 U 型裁剪输出合法 `MultiPolygon`、带洞面裁剪保洞、`useAmapBuildingFetch.clipFeaturesToBbox` 支持 `MultiPolygon`。
2. **仓库与构建门禁**：
   - `CheckStructureTree.py --quiet`、`CheckDocumentation.py --quiet`、`CheckConfigRegistry.py -q`、`CheckDomainDeps.py frontend/src`、`CheckVueParadigm.py frontend/src`、`CheckUiConventions.py`、`CheckVersionConsistency.py`、`CheckArchGuardrails.py --quiet` 全部退出 0。
   - `frontend`: `npm run typecheck`、`npx eslint src --max-warnings=0`、`npx vitest run`、`npm run build` 全部通过。
   - `python Scripts/CheckBundleBudget.py` 通过。
3. **验证结果分级（已回填）**：
   - **Automated Verified**：
     - 仓库门禁：`CheckStructureTree.py --quiet` (0)、`CheckDocumentation.py --quiet` (0)、`CheckConfigRegistry.py -q` (0)、`CheckDomainDeps.py frontend/src` (0，零跨域依赖)、`CheckVueParadigm.py frontend/src` (0)、`CheckUiConventions.py` (0)、`CheckArchGuardrails.py --quiet` (0，FE SCC=0、TS>700=23/23)。
     - 前端校验（`frontend/`）：`npm run typecheck` (0)、`npx eslint src --max-warnings=0` (0)、`npx vitest run` (**177/177 test files，1189/1189 tests passed**，含新增/扩充的 `tdtVectorTopology.test.ts` 17 项、`amapVectorFetcher.test.ts` 21 项、`tencentBuildingFetcher.test.ts` 6 项)、`npm run build` (0)。
     - 包体积门禁：`python Scripts/CheckBundleBudget.py` PASS（`cesium_container_gzip_kb` 186.02、 `entry_closure_gzip_kb` 85.26、`entry_js_gzip_kb` 23.78、`home_view_gzip_kb` 205.25、`landing_view_gzip_kb` 13.77）。
     - 已知无关预存项：`CheckVersionConsistency.py` 返回 1（`README` `V3.7.52` 与 `CHANGELOG` 首条 `V3.7.54` 不一致，非本次改动引入，未修改无关文件）。
     - 过程中修复记录：
       1. `planarBoolean.ts` 的 `clipRingHalfPlane` 补显式类型标注 `cur: number` / `fwd: boolean` / `next: number` 修复 `TS7022`；
       2. `planarRing.ts` 的 `sanitizeRing` 将 180° 折返毛刺判定改为尺度无关 `cross <= 1e-7 * lu * lv`（对齐 `tdt_vector_fetch.mjs`），并修正两项毛刺测试断言（校验毛刺顶点被移除、`isRingSimple === true`、顶点数 `<= 6`、面积守恒；保留边上共线基点）。
   - **Needs Real-Device / Manual Verification**：
     - 浏览器使用真实高德 / 天地图 Token 与腾讯直连接口实抓区域，确认二三维（OpenLayers / Cesium）叠加渲染、跨瓦接缝建筑与区域孔洞显示及属性保留符合预期。
