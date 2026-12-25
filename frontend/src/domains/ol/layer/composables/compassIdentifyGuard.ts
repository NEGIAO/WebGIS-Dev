/**
 * 罗盘点击让路判据（从 useServiceFeatureIdentify.ts 拆出，避免 useMapEventHandlers 静态拉入点查全链）。
 */
import { fromLonLat } from 'ol/proj';
import { useCompassStore } from '@common/compass/stores/useCompassStore';
import { samplePixelRadius } from '@common/compass/services/compassCanvasStyle';

/**
 * 判定本次地图点击是否已由罗盘消费，避免「点罗盘宫位 / 放置罗盘」同时触发地图属性查询。
 */
export function shouldSkipIdentifyForCompass(map: any, evt: any): boolean {
    const compass = useCompassStore();
    if (!compass.enabled) return false;
    if (compass.placementMode) return true;

    if (compass.mode === 'hud') {
        const size = map?.getSize?.();
        const pixel = evt?.pixel;
        if (!Array.isArray(size) || size.length < 2 || !Array.isArray(pixel)) return true;
        const half = Number(compass.hudSizePx || 340) / 2 + 16;
        return Math.hypot(pixel[0] - size[0] / 2, pixel[1] - size[1] / 2) <= half;
    }

    if (compass.mode !== 'vector' || !compass.hasValidPosition) return false;

    const pixel = evt?.pixel;
    if (!Array.isArray(pixel)) return false;
    const projection = map?.getView?.()?.getProjection?.();
    const centerCoord = fromLonLat(
        [Number(compass.position.lng), Number(compass.position.lat)],
        projection,
    ) as [number, number];
    const centerPixel = map?.getPixelFromCoordinate?.(centerCoord);
    if (!Array.isArray(centerPixel)) return false;
    const radiusPx = samplePixelRadius(map, centerCoord, Number(compass.physicalRadiusMeters));
    if (!Number.isFinite(radiusPx)) return false;
    return Math.hypot(pixel[0] - centerPixel[0], pixel[1] - centerPixel[1]) <= radiusPx;
}
