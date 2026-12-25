/**
 * 高德全量矢量抓取入口（re-export，对齐 `tdtVectorFetcher.ts` 的入口形态）。
 *
 * 实现按职责分层在 `amap/` 目录下：
 * - `amap/pbf`       protobuf 底层（reader / packed 数组 / schema 驱动 decodeMsg）
 * - `amap/coords`    瓦片内坐标 → GCJ-02、path2Coords、瓦片号换算
 * - `amap/clip`      WGS-84 bbox 精确裁剪（点/线/面）
 * - `amap/styleMap`  官方样式映射（POI 分类 / 区域填色 / 样式派生字段）
 * - `amap/decode`    帧解包 + 五层统一 GeoJSON 出口（layerFeatures）
 * - `amap/fetch`     双变体抓取（重试/限速/裁剪/去重/统计）+ 下载
 */

export {
    ALL_AMAP_VECTOR_LAYERS,
    AMAP_VECTOR_LAYER_META,
    amapVariantsForLayers,
    amapVectorLayerOptions,
    normalizeAmapLayerSelection,
} from './amapVectorLayers';
export {
    amapInnerToLngLat,
    amapLngLatToXyz,
    globalIntToGcj02,
    globalIntToWgs84,
    path2Coords,
    path2GlobalInt,
    tileBoundsInt,
} from './amap/coords';
export { clipFeatureToBbox, clipLine, clipRing, clipSegment } from './amap/clip';
export {
    LAYER_NAMES,
    LAYER_SPECS,
    REGION_CLASSES,
    decodeAmapTile,
    extractAmapTileFeaturesInt,
    layerFeatures,
    parseAmapTile,
    regionClassOf,
    resolveKeys,
} from './amap/decode';
export {
    auditAmapPolygons,
    dedupAmapIntFeatures,
    dedupAmapRegionLod,
    dedupNearAmapBuildings,
    emitAmapGeoJsonFeature,
    processAmapLayerInt,
    stitchAmapBuildings,
    stitchAmapRegions,
} from './amap/topology';
export { dedupeAmapFeatures, downloadVectorGeoJSON, fetchAmapVectorLayers } from './amap/fetch';
