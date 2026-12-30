# 建筑抓取三源解析属性精简（去除非必要/辅助/拓扑字段）

- **日期**：2026-12-30
- **范围**：
  - 腾讯：`frontend/src/domains/common/data-import/parsers/tencentBuildingFetcher.ts`
  - 高德：`frontend/src/domains/common/data-import/parsers/amapBuildingFetcher.ts`、`parsers/amap/decode.ts`、`parsers/amap/topology.ts`、`parsers/amapVectorLayers.ts`
  - 天地图：`frontend/src/domains/common/data-import/parsers/tdtBuildingFetcher.ts`、`parsers/tdtBuildingTopology.ts`、`parsers/tdt/decode.ts`、`parsers/tdt/topology/props.ts`、`parsers/tdt/topology/rings.ts`、`parsers/tdt/topology/builders.ts`、`parsers/tdtVectorLayers.ts`
  - 回归测试：`frontend/tests/data-import/tencentBuildingFetcher.test.ts`、`frontend/tests/data-import/amapVectorFetcher.test.ts`、`frontend/tests/tdt/tdtVectorTopology.test.ts`
- **状态**：已完成（自动化测试、类型检查、ESLint 与仓级门禁全部通过；待真实图源在线抓取与 2D/3D 加载流畅度复验）

---

## 一、问题分析

用户在建筑抓取面板（`BuildingFetchPanel.vue`）反馈：三家数据源（腾讯 / 高德 / 天地图）当前的解析逻辑保留了大量非必要属性，导入系统加载渲染时明显卡顿，要求：
- 建筑数据仅保留高度（`height_m`）；
- 其余要素每层仅保留最关键的一个属性；
- 移除是否拓扑、来自哪个瓦片等辅助字段。

排查当前实现，问题根因在于：
1. **腾讯**（`tencentBuildingFetcher.ts`）：每栋建筑导出 `height_m`、`tile`、`_sanitized`、`_topo_review`、`_topo_overlap`。
2. **高德**（`amapBuildingFetcher.ts` + `amap/decode.ts` + `amap/topology.ts`）：
   - `amap/decode.ts` 全量展开 `propsOf(f)`（含 `nameLoc`/`nameEng`/`nameMulti`/`nameZh` 多语言嵌套对象、未知字段 `fN`），并叠加 `layer`/`sub`/`geom`/`mainKey`/`subKey`/`resolution`/`tile`/`layer_tile`/`minZoom`/`maxZoom`/`drawOrder`/`keySrc`/`mainKeyWire`/`subKeyWire`/`_resAssumed`/`style_*`/`poi_*`/`region_class2`/`rank`/`uid`/`shield`/`shieldType`/`bz`/`mainBuildingHeight`/`_sanitized` 等约 20–30 个键；
   - `amap/topology.ts` 追加 `_seam_merged`/`_fused_from`/`_topo_review`/`_topo_overlap`。
3. **天地图**（`tdtBuildingFetcher.ts` + `tdtBuildingTopology.ts` + `tdt/decode.ts` + `tdt/topology/*`）：
   - `tdt/decode.ts` 为 `CE` 额外复制 `rawProps` 全量快照；
   - `tdtBuildingFetcher.ts` 为挂楼名额外扫一遍 `respt` 图层；
   - `tdt/topology/builders.ts` 与 `rings.ts` 将全量原始字段与 `_layer`/`_tile`/`_geom_partial`/`_seam_merged`/`_fused_from`/`_topo_review` 一并写入最终 GeoJSON `properties`。

导入 Cesium / OpenLayers 后，每个要素的每个属性键都会实例化为 `PropertyBag`/`ConstantProperty` 或要素属性条目，并参与序列化、属性表构建与 2D/3D 转移，带来显著内存与主线程开销。

---

## 二、选定方案（最小导出属性契约）

几何拓扑（整数格网清洗、孔洞嵌套、规范化去重、跨瓦接缝 Union、近重复去重、多 LOD 去重与重叠审计统计）全部保留，仅在**解码抽取阶段**停止复制无用原始/样式字段，并在**最终 GeoJSON 出口**严格裁剪 `properties`（每要素最多 1 个关键键）：

### 1. 腾讯
| 图层 | 导出 `properties` | 移除 |
|---|---|---|
| 建筑 | `{ height_m }` | `tile`、`_sanitized`、`_topo_review`、`_topo_overlap` |

### 2. 高德
| 图层 | 导出 `properties` | 说明 |
|---|---|---|
| `building` | `{ height_m }`（存在时） | `amapBuildingFetcher.ts` 保留 `?? 6` 默认；`amap/decode.ts` 沿用 `mainBuildingHeight !== undefined` |
| `region` | `{ region_class }`（存在时） | `water`/`green`/`parcel`/`harbor`/`airport`/`top`/`other`/`line` |
| `poi` / `road` / `transit` | `{ name }`（非空时） | 仅从 `nameZh`/`nameLoc` 提取名称，不再复制多语言对象与样式字典字段 |

内部拓扑仅保留去重/缝合/LOD/审计所需的最小键（`layer`、`mainKey`、`subKey`、`tile`、`layer_tile`，`region` 加 `resolution`/`minZoom`/`drawOrder`/`region_class`，`building` 加 `height_m`/`bz`，`poi` 加 `rti`），由 `emitAmapGeoJsonFeature` 通过 `slimAmapProperties` 统一裁剪后输出。

### 3. 天地图
| 图层 | 导出 `properties` | 备注 |
|---|---|---|
| `CE`（建筑） | `{ height_m }`（`h > 0` 时） | `tdtBuildingFetcher.ts` 跳过 `respt` 扫描；`tdt/decode.ts` 移除 `rawProps` 快照 |
| `AP`（地块） | `{ objectid }`（数值） | 仅保留合并主键 |
| `CK` / `BM` / `AN` / `AR` / `AW` | `{ S8 }` | 植被/水体分类码 |
| `BI` / `BV` / `BK` / `AA` / `AD` / `AM` / `BA` / `CA` / `AX` | `{ Z5 }` | 名称 |
| `AF` / `BN` | `{ B7 }` | 地名/水名 |
| `AB` | `{ X3 }` | 无名支路等级 |
| `respt` | `{ lzh }` | 楼号 |

内部去重键与跨瓦合并逻辑不变（`topoLines` 改为按精简属性键做去重）；`mergeIdPolygons`、`fuseByS8`、`topoPoints`、`topoLines`、`topoPassthrough`、`auditResidualOverlap` 均不再写入 `_layer`/`_tile`/`_geom_partial`/`_seam_merged`/`_fused_from`/`_topo_review`。

---

## 三、验收标准

1. 三家数据源所有出口 GeoJSON 要素的 `properties` 键数 ≤ 1，且建筑层仅含 `height_m`（缺失/非正按既有口径省略或腾讯保持 0）。
2. 所有辅助字段（`tile`/`_tile`/`layer_tile`/`_sanitized`/`_topo_review`/`_topo_overlap`/`_seam_merged`/`_fused_from`/`_geom_partial`/`_layer`/`_resAssumed`/`keySrc`/`mainKeyWire`/`subKeyWire`/`style_*`/`poi_*`/`nameZh`/`nameLoc`/`nameEng`/`nameMulti` 等）绝不出现在导出要素 `properties` 中。
3. 几何拓扑行为（孔洞嵌套、自相交清洗、跨瓦去重/缝合、近重复去重、LOD 去重、bbox 裁剪）与 `stats` 统计口径保持不变。
4. `amapVectorLayers.ts`、`tdtVectorLayers.ts` 元数据 `keys` 与精简契约同步。
5. 相关 Vitest 单测、`vue-tsc`、ESLint 及仓级门禁脚本全部通过。

---

## 四、实施与验证结果

### 变更摘要
- **腾讯**：`tencentBuildingFetcher.ts` 保留内部拓扑与 `stats` 计数，导出 GeoJSON `properties` 仅保留 `{ height_m }`，移除 `tile`/`_sanitized`/`_topo_review`/`_topo_overlap`。
- **高德**：`amapBuildingFetcher.ts`、`amap/decode.ts`、`amap/topology.ts`、`amapVectorLayers.ts` 新增 `slimAmapProperties` 出口裁剪，解码阶段不再复制多语言嵌套对象、样式字典及未知字段 `fN`；`building` 仅保留 `height_m`、`region` 仅保留 `region_class`、`poi`/`road`/`transit` 仅保留 `name`；`stitchAmapBuildings`/`stitchAmapRegions`/`auditAmapPolygons` 不再向 `properties` 写入 `_seam_merged`/`_fused_from`/`_topo_review`/`_topo_overlap`。
- **天地图**：`tdtBuildingFetcher.ts` 移除 `respt` 二次扫描与 `floors`/`A6`/`name` 字段；`tdtBuildingTopology.ts` 仅保留 `height_m`；`tdt/decode.ts` 移除 `CE` 的 `rawProps` 快照；`tdt/topology/props.ts` 新增 `TDT_PRIMARY_PROP_KEY` 与 `slimTdtProperties`；`tdt/topology/rings.ts`、`tdt/topology/builders.ts`、`tdtVectorLayers.ts` 统一按层精简出口属性（每层最多 1 个关键键）且移除 `_layer`/`_tile`/`_geom_partial`/`_seam_merged`/`_fused_from`/`_topo_review`；`CE` 跳过 `respt` 挂名并仅保留正 `height_m`，`AP` 仅保留数值 `objectid`，`CK`/`BM` 仅保留 `S8`。
- **回归测试**：更新 `tencentBuildingFetcher.test.ts`、`amapVectorFetcher.test.ts`、`tdtVectorTopology.test.ts`，覆盖精简属性契约与既有几何拓扑/统计不变量。

### 遗留说明
- `tdt/topology/props.ts` 中 `mergeRawProperties` 当前已无内部调用方，保留未删以免破坏外部潜在引用。

### Automated Verified
- `npx vitest run tests/data-import tests/tdt tests/cesium/buildingImportOpaque.test.ts`：20 个测试文件 / **150 passed**（exit 0）。
- `npm run typecheck`（`vue-tsc --noEmit`）：通过（exit 0）。
- `npx eslint --max-warnings=0`（全部 15 个改动 TS/测试文件；首轮仅报 `rings.ts` 未使用变量 `mergedFlag`，修复后复跑通过）：通过（exit 0，0 error / 0 warning）。
- 仓级门禁：`CheckStructureTree.py --quiet`（1093/1093，0 漂移）、`CheckDocumentation.py --quiet`（208/208，TODO 47/0）、`CheckDomainDeps.py frontend/src`（0 违规）、`CheckVueParadigm.py frontend/src`（92 个全部通过）、`CheckArchGuardrails.py --quiet`（SCC=0）全部 exit 0。

### Needs Real-Device / Manual Verification
- 浏览器中分别使用腾讯、高德、天地图数据源抓取真实范围数据，核对属性表仅含单一关键字段（建筑仅 `height_m`）且 Cesium 三维拉伸正常、加载与交互流畅度明显改善。
