/**
 * 矢量受管图层轻量守卫（零 OL / Cesium 依赖）
 *
 * 从 layerExportService.ts 拆出，避免仅需判定矢量受管图层的调用方
 * （如 useMapLayerAndRoutePipeline）静态拉入 WKT / KML / KMZ 导出重依赖。
 */
export function isVectorManagedLayer(layerData: any): boolean {
    const source = layerData?.layer?.getSource?.();
    return !!source && typeof source.getFeatures === 'function';
}
