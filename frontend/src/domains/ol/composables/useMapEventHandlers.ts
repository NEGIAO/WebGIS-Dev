/**
 * 地图事件处理统一库
 *
 * 功能：
 * - 地图事件绑定（pointermove, singleclick, contextmenu, 坐标更新等）
 * - 坐标同步管理
 * - 右键菜单控制
 * - 移动端和桌面端事件兼容
 *
 * 依赖注入参数：
 * - mapInstanceRef: OpenLayers Map 实例 ShallowRef
 * - currentCoordinateRef: 当前坐标响应式状态 ref
 * - currentZoomRef: 当前缩放级别响应式状态 ref
 * - emit: Vue emit 函数（用于 query-result）
 * - getDrawInteraction: 获取绘图交互的函数
 * - getSketchFeature: 获取草稿要素的函数
 * - rightDragZoomControllerRef: 右拖缩放控制器 ref { value: controller }
 * - isAttributeQueryEnabledRef: 属性查询启用状态 ref
 * - tooltipRef: 提示工具对象 { helpTooltipEl, helpTooltipOverlay }
 * - syncAttributeTableMapExtent: 属性表范围同步函数
 * - pendingBusPickRef: 待处理的公交选点 ref
 * - pendingReverseGeocodePickRef: 待处理的逆地理编码选点 ref
 * - pendingWeatherPickRef: 待处理的天气取点 ref（V3.7.26）
 * - busPickSource: 公交选点图层的 VectorSource
 * - weatherPickSource: 天气取点标记图层的 VectorSource（V3.7.26）
 */
/**
 * 地图事件处理统一库
 */

import { toLonLat } from 'ol/proj';
import Feature from 'ol/Feature';
import Point from 'ol/geom/Point.js';
import Polygon from 'ol/geom/Polygon.js';
import { unByKey } from 'ol/Observable';
import { getFeatureIdFromFeature } from '@common/data-protocol/featureKey';
import {
    listQuerySources,
    matchQuerySource,
    type QueryContext,
    type QueryResultEnvelope,
} from '@common/data-protocol/querySource';
import { tileHDRendering } from '@ol/layer/composables/useTileHDRendering';
import { shouldSkipIdentifyForCompass } from '@ol/layer/composables/compassIdentifyGuard';
import { wrapLongitude } from '@ol/composables/useMapStateHelpers';

/**
 * 按注册源解析点击上下文；未注册返回 null（不弹面板）
 * @param ctx 点击上下文
 * @returns 查询信封
 */
async function resolveRegisteredQuery(ctx: QueryContext): Promise<QueryResultEnvelope | null> {
    const source = matchQuerySource(ctx);
    if (!source) return null;
    try {
        return await source.resolve(ctx);
    } catch (error) {
        console.warn('[QuerySource] 查询源解析失败：', source.id, error);
        return null;
    }
}

export interface MapEventHandlersDeps {
    mapInstanceRef: any;
    currentCoordinateRef: any;
    currentZoomRef: any;
    emit: (event: string, ...args: any[]) => void;
    getDrawInteraction?: () => any;
    getSketchFeature?: () => any;
    rightDragZoomControllerRef?: any;
    isAttributeQueryEnabledRef?: any;
    tooltipRef?: any;
    syncAttributeTableMapExtent?: (options?: any) => void;
    pendingBusPickRef?: any;
    pendingReverseGeocodePickRef?: any;
    /** 天气取点待处理 ref（V3.7.26） */
    pendingWeatherPickRef?: any;
    busPickSource?: any;
    /** 天气取点标记源（V3.7.26） */
    weatherPickSource?: any;
    highlightManagedFeature?: (options: any) => void;
}

export function createMapEventHandlers({
    mapInstanceRef,
    currentCoordinateRef,
    currentZoomRef,
    emit,
    getDrawInteraction,
    getSketchFeature,
    rightDragZoomControllerRef,
    isAttributeQueryEnabledRef,
    tooltipRef,
    syncAttributeTableMapExtent,
    pendingBusPickRef,
    pendingReverseGeocodePickRef,
    pendingWeatherPickRef,
    busPickSource,
    weatherPickSource,
    highlightManagedFeature,
}: MapEventHandlersDeps) {
    function isNonInteractiveHit(feature: any, layer: any): boolean {
        return Boolean(
            feature?.get?.('tileGridDebugOnly')
            || feature?.get?.('nonInteractive')
            || feature?.get?.('isSystemOverlay')
            || layer?.get?.('nonInteractive')
            || layer?.get?.('isSystemOverlay'),
        );
    }

    const COORD_THROTTLE_MS = 80;
    const COORD_EPSILON = 1e-6;
    let lastCoordUpdateAt = 0;
    let pendingCoordRafId: number | null = null;
    let pendingCoordTimerId: ReturnType<typeof setTimeout> | null = null;
    let pendingCoordValue: any = null;

    function updateCurrentCoordinate(olCoordinate: any) {
        if (!olCoordinate || olCoordinate.length < 2) return;
        const lonLat = toLonLat(olCoordinate);
        const lng = wrapLongitude(lonLat[0]);
        const lat = lonLat[1];
        if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
        if (currentCoordinateRef?.value !== undefined) {
            const prev = currentCoordinateRef.value;
            if (
                prev &&
                Number.isFinite(prev.lng) &&
                Number.isFinite(prev.lat) &&
                Math.abs(lng - prev.lng) < COORD_EPSILON &&
                Math.abs(lat - prev.lat) < COORD_EPSILON
            ) {
                return;
            }
            currentCoordinateRef.value = { lng, lat };
            lastCoordUpdateAt = Date.now();
        }
    }

    function cancelPendingCoordinateUpdate() {
        if (pendingCoordRafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(pendingCoordRafId);
        }
        pendingCoordRafId = null;
        if (pendingCoordTimerId !== null) {
            clearTimeout(pendingCoordTimerId);
            pendingCoordTimerId = null;
        }
        pendingCoordValue = null;
    }

    function scheduleCoordinateUpdate(olCoordinate: any) {
        if (!olCoordinate || olCoordinate.length < 2) return;
        pendingCoordValue = olCoordinate;
        if (pendingCoordRafId !== null || pendingCoordTimerId !== null) return;
        const elapsed = Date.now() - lastCoordUpdateAt;
        const flush = () => {
            pendingCoordRafId = null;
            pendingCoordTimerId = null;
            const next = pendingCoordValue;
            pendingCoordValue = null;
            if (next) updateCurrentCoordinate(next);
        };
        if (elapsed < COORD_THROTTLE_MS) {
            pendingCoordTimerId = setTimeout(flush, COORD_THROTTLE_MS - elapsed);
            return;
        }
        if (typeof requestAnimationFrame === 'function') {
            pendingCoordRafId = requestAnimationFrame(flush);
        } else {
            pendingCoordTimerId = setTimeout(flush, 0);
        }
    }

    function bindMapEvents() {
        const map = mapInstanceRef?.value;
        if (!map) return;
        const viewport = map.getViewport();

        // 保存 viewport 上的匿名监听器引用，便于卸载时清理
        const _mouseoutHandler = () => {
            if (tooltipRef?.helpTooltipEl) tooltipRef.helpTooltipEl.classList.add('hidden');
        };
        let querySeq = 0;
        const _contextmenuHandler = async (e: any) => {
            const controller = rightDragZoomControllerRef?.value;
            if (controller?.shouldSuppressContextMenu?.()) {
                e.preventDefault();
                return;
            }
            if (!isAttributeQueryEnabledRef?.value) return;
            e.preventDefault();
            const pixel = map.getEventPixel(e);
            let contextLayer: any = null;
            const feature = map.forEachFeatureAtPixel(pixel, (f: any, layer: any) => {
                if (!f || isNonInteractiveHit(f, layer)) return undefined;
                contextLayer = layer;
                return f;
            });
            if (!feature) return;
            const coordinate = map.getEventCoordinate?.(e) as [number, number] | undefined;
            const nodeId = String(contextLayer?.get?.('managedLayerId') || contextLayer?.get?.('layerId') || '');
            const seq = ++querySeq;
            const envelope = await resolveRegisteredQuery({
                feature, layer: contextLayer, coordinate, nodeId,
                projection: map.getView().getProjection(),
            });
            if (seq !== querySeq || !envelope) return;
            emit?.('query-result', envelope);
        };
        const _touchmoveHandler = () => {
            scheduleCoordinateUpdate(map.getView().getCenter());
        };

        const olKeys: any[] = [];

        // ========== pointermove 事件 ==========
        olKeys.push(map.on('pointermove', (evt: any) => {
            if (evt.dragging) return;
            const coordinate = evt.coordinate;
            if (tooltipRef?.helpTooltipEl) {
                const sketchFeature = getSketchFeature?.();
                const tooltipText = sketchFeature
                    ? sketchFeature.getGeometry?.() instanceof Polygon
                        ? '双击结束多边形'
                        : '双击结束测距'
                    : '单击开始绘制';
                tooltipRef.helpTooltipEl.innerHTML = tooltipText;
                tooltipRef.helpTooltipOverlay?.setPosition?.(coordinate);
                tooltipRef.helpTooltipEl.classList.remove('hidden');
            }
        }));

        // ========== mouseout 事件 ==========
        viewport.addEventListener('mouseout', _mouseoutHandler);

        // ========== singleclick 事件 ==========
        olKeys.push(map.on('singleclick', async (evt: any) => {
            const pendingBusPick = pendingBusPickRef?.value;
            if (pendingBusPick) {
                const lonLat = toLonLat(evt.coordinate);
                const pickType = pendingBusPick.type;
                // 仅起终点保留 busPickSource 单点标记；途经点 / 避让区域由 syncRouteOverlays 全量渲染，
                // 避免在 busPickSource 中反复删除旧点导致「只显示最后一个」或留下无法清理的临时绿点。
                if (pickType === 'start' || pickType === 'end') {
                    busPickSource
                        ?.getFeatures?.()
                        .forEach(
                            (f: any) => f.get('busPickType') === pickType && busPickSource.removeFeature(f),
                        );
                    busPickSource?.addFeature?.(
                        new Feature({ geometry: new Point(evt.coordinate), busPickType: pickType }),
                    );
                }
                pendingBusPick.resolve({
                    lng: Number(lonLat[0].toFixed(6)),
                    lat: Number(lonLat[1].toFixed(6)),
                });
                pendingBusPickRef.value = null;
                return;
            }

            const pendingReverseGeocodePick = pendingReverseGeocodePickRef?.value;
            if (pendingReverseGeocodePick) {
                const lonLat = toLonLat(evt.coordinate);
                pendingReverseGeocodePick.resolve({
                    lng: Number(lonLat[0].toFixed(6)),
                    lat: Number(lonLat[1].toFixed(6)),
                });
                pendingReverseGeocodePickRef.value = null;
                return;
            }

            // 天气取点（V3.7.26）：优先消费并 return，阻断后续要素属性查询 / 栅格点查。
            // 标记只保留一个（每次取点替换旧标记），不进图层树 TOC。
            const pendingWeatherPick = pendingWeatherPickRef?.value;
            if (pendingWeatherPick) {
                const lonLat = toLonLat(evt.coordinate);
                weatherPickSource?.clear?.();
                weatherPickSource?.addFeature?.(
                    new Feature({ geometry: new Point(evt.coordinate), weatherPick: true }),
                );
                pendingWeatherPick.resolve({
                    lng: Number(lonLat[0].toFixed(6)),
                    lat: Number(lonLat[1].toFixed(6)),
                });
                pendingWeatherPickRef.value = null;
                return;
            }

            const clickedLonLat = toLonLat(evt.coordinate);
            emit?.('map-click', {
                lon: Number(wrapLongitude(clickedLonLat[0]).toFixed(6)),
                lat: Number(clickedLonLat[1].toFixed(6)),
                source: 'map-singleclick',
            });

            // 罗盘已消费的点击（放置罗盘 / 点选宫位 / 点 HUD 罗盘）不再触发要素属性查询
            if (shouldSkipIdentifyForCompass(map, evt)) return;

            if (!isAttributeQueryEnabledRef?.value) return;
            const drawInteraction = getDrawInteraction?.();
            if (drawInteraction?.getActive?.()) return;

            // ★ 改造（2026-06-21）：累积所有命中 feature 而非只取第一个，
            //    并通过 Ctrl/Shift 修饰键决定多选模式
            const originalEvent = evt?.originalEvent || null;
            const isCtrlPressed = !!(originalEvent && (originalEvent.ctrlKey || originalEvent.metaKey));
            const isShiftPressed = !!originalEvent?.shiftKey;
            const selectionMode = isCtrlPressed
                ? 'toggle'
                : isShiftPressed
                    ? 'range'
                    : 'replace';

            const hasVisibleTileGridLayer =
                !isCtrlPressed &&
                !isShiftPressed &&
                Boolean(
                    map.getLayers?.().getArray?.().some(
                        (layer: any) =>
                            layer?.getVisible?.() !== false &&
                            Boolean(layer?.get?.('tileGridDebugOverlay')),
                    ),
                );
            const canEarlyStop = !isCtrlPressed && !isShiftPressed && !hasVisibleTileGridLayer;
            const hits: Array<{ feature: any; layer: any }> = [];
            let clickedFeature: any = null;
            let clickedLayer: any = null;
            map.forEachFeatureAtPixel(evt.pixel, (f: any, layer: any) => {
                if (!f || isNonInteractiveHit(f, layer)) return false;
                hits.push({ feature: f, layer });
                // 取第一个作为默认响应（避免点空：必须有一个被高亮的）
                if (!clickedFeature) {
                    clickedFeature = f;
                    clickedLayer = layer;
                }
                if (f.get?.('tileGridInfo')) return true;
                return canEarlyStop; // 无修饰键且无可见网格调试层时首个命中即早停
            });

            // 瓦片网格标签优先：避免细线/角标抢占查询结果
            const tileLabelHit = hits.find((hit: any) => hit.feature.get?.('tileGridInfo'));
            if (tileLabelHit) {
                clickedFeature = tileLabelHit.feature;
                clickedLayer = tileLabelHit.layer;
            }

            if (clickedFeature) {
                const layerId = String(clickedLayer?.get?.('managedLayerId') || clickedLayer?.get?.('layerId') || '');
                const featureId = getFeatureIdFromFeature(clickedFeature);
                if (layerId && featureId) {
                    highlightManagedFeature?.({ layerId, featureId, mode: selectionMode });
                }
                const seq = ++querySeq;
                const envelope = await resolveRegisteredQuery({
                    feature: clickedFeature,
                    layer: clickedLayer,
                    coordinate: evt.coordinate,
                    nodeId: layerId,
                    projection: map.getView().getProjection(),
                });
                if (seq === querySeq && envelope?.fields.length) emit?.('query-result', envelope);
                return;
            }

            // 无要素命中：按可见性 + TOC 叠序取最上层已注册栅格源（未注册不弹面板）
            const seq = ++querySeq;
            const projection = map.getView().getProjection();
            const rasterSources = listQuerySources()
                .filter((item) => item.engine === 'ol' && item.kind === 'raster' && item.queryable && item.state?.visible !== false)
                .sort((a, b) => (a.state?.order ?? 0) - (b.state?.order ?? 0));
            for (const source of rasterSources) {
                try {
                    const envelope = await source.resolve({ coordinate: evt.coordinate, projection });
                    if (seq !== querySeq) return;
                    if (envelope?.fields.length) {
                        emit?.('query-result', envelope);
                        break;
                    }
                } catch (err) {
                    console.warn('[MapEventHandlers] 栅格采样失败:', err);
                }
            }
        }));

        // ========== contextmenu 事件 ==========
        viewport.addEventListener('contextmenu', _contextmenuHandler);

        // ========== 缩放/中心事件 ==========
        olKeys.push(map.getView().on('change:resolution', () => {
            const zoom = map.getView().getZoom();
            if (zoom !== undefined) {
                // 高清瓦片（HDR）在中高缩放用 ceil 对齐「实际请求的上层瓦片 z」；
                // 低缩放（z<4）改为 round，避免 2.01 被显示成 3、看不到 z=1
                if (tileHDRendering.value && zoom >= 4) {
                    currentZoomRef.value = Math.ceil(zoom);
                } else {
                    currentZoomRef.value = Math.round(zoom);
                }
            }
        }));

        olKeys.push(map.getView().on('change:center', () => {
            scheduleCoordinateUpdate(map.getView().getCenter());
        }));

        // moveend 立即 flush 坐标并更新属性表范围（updateSize 由 ResizeObserver 处理）
        olKeys.push(map.on('moveend', () => {
            cancelPendingCoordinateUpdate();
            updateCurrentCoordinate(map.getView().getCenter());
            syncAttributeTableMapExtent?.();
        }));

        // ========== 移动端触摸事件 ==========
        viewport.addEventListener('touchmove', _touchmoveHandler, { passive: true });

        // 返回清理函数，组件卸载时移除 viewport 上的监听器
        return function cleanupMapEventHandlers() {
            cancelPendingCoordinateUpdate();
            viewport.removeEventListener('mouseout', _mouseoutHandler);
            viewport.removeEventListener('contextmenu', _contextmenuHandler);
            viewport.removeEventListener('touchmove', _touchmoveHandler);
            olKeys.forEach((key) => unByKey(key));
            olKeys.length = 0;
        };
    }

    return { bindMapEvents };
}
