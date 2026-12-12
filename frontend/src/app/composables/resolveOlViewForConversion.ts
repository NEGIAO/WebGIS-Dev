/** 可用于 OL→Cesium 换算的稳定视图输入；只含值，不保留地图句柄。 */
export interface OlConversionView {
    lng: number;
    lat: number;
    zoom: number;
    resolution?: number | null;
    size?: number[] | null;
    layerIndex?: number;
}

/** 启动未稳定时优先 URL；候选无效则尝试另一来源，零经纬度保持有效。 */
export function resolveOlViewForConversion({ settled, liveState, urlView }: {
    settled: boolean;
    liveState?: OlConversionView | null;
    urlView?: OlConversionView | null;
}): { state: OlConversionView | null; source: 'live' | 'url' | 'none' } {
    const candidates = settled
        ? [{ state: liveState, source: 'live' as const }, { state: urlView, source: 'url' as const }]
        : [{ state: urlView, source: 'url' as const }, { state: liveState, source: 'live' as const }];
    for (const candidate of candidates) {
        if (candidate.state && Number.isFinite(candidate.state.lng) && Number.isFinite(candidate.state.lat)) {
            return { state: candidate.state, source: candidate.source };
        }
    }
    return { state: null, source: 'none' };
}
