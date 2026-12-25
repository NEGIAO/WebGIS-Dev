/**
 * 功能名称：HomeView 二维栅格 NoData / 色带与影像边框导出动作 Composable
 */
import type { Ref } from 'vue';
import {
    dispatchLayerActionAsync,
    resolveActionEngine,
} from '@common/layer-tree/actions/unifiedActionRouter';

export function useHomeRasterAndExtentActions({
    mapContainerRef,
    message,
}: {
    mapContainerRef: Ref<any>;
    message: any;
}) {
    function handleSetLayerNodata({
        layerId,
        nodataValue,
    }: {
        layerId: string;
        nodataValue: string | null;
    }): void {
        const engine = resolveActionEngine(layerId);
        if (engine !== 'ol') {
            message.warning('背景透明（NoData）仅支持二维栅格图层');
            return;
        }
        dispatchLayerActionAsync({
            method: 'setUserLayerNodata',
            payload: { layerId, nodataValue },
            engine,
        }).then(({ handled, result, error }) => {
            if (!handled) {
                message?.error?.(
                    `背景透明（NoData）未生效：${error?.message || error || '未知原因'}`,
                );
                return;
            }
            if (result && result.success === false) {
                message?.error?.(`背景透明（NoData）未生效：${result.message || result.code}`);
            }
        });
    }

    function handleSetLayerColorRamp({
        layerId,
        colorRamp,
    }: {
        layerId: string;
        colorRamp: string | null;
    }): void {
        const engine = resolveActionEngine(layerId);
        if (engine !== 'ol') {
            message.warning('二维栅格色带切换仅支持二维图层');
            return;
        }
        dispatchLayerActionAsync({
            method: 'setUserLayerColorRamp',
            payload: { layerId, colorRamp },
            engine,
        }).then(({ handled, result, error }) => {
            if (!handled) {
                message?.error?.(`栅格色带未生效：${error?.message || error || '未知原因'}`);
                return;
            }
            if (result && result.success === false) {
                message?.error?.(`栅格色带未生效：${result.message || result.code}`);
            }
        });
    }

    function handleToggleLayerExtent({ layerId }: { layerId: string }): void {
        const engine = resolveActionEngine(layerId);
        if (engine !== 'ol') {
            message.warning('影像边框显示目前仅支持二维图层');
            return;
        }
        dispatchLayerActionAsync({
            method: 'toggleUserLayerExtent',
            payload: { layerId },
            engine,
        }).then(({ handled, result, error }) => {
            if (!handled) {
                message?.error?.(
                    `计算影像边框失败：${error?.message || error || '未知原因'}`,
                );
                return;
            }
            if (result && result.success === false) {
                message?.error?.(`计算影像边框失败：${result.message || result.code}`);
                return;
            }
            if (result?.visible) {
                const box = Array.isArray(result.extent4326) && result.extent4326.length >= 4
                    ? result.extent4326.slice(0, 4).map((v: number) => Number(v).toFixed(5)).join(', ')
                    : '';
                message?.success?.(box ? `已显示影像边框（WGS84: ${box}）` : '已显示影像边框');
            } else {
                message?.info?.('已隐藏影像边框');
            }
        });
    }

    function handleExportLayerExtent({ layerId }: { layerId: string }): void {
        const engine = resolveActionEngine(layerId);
        if (engine !== 'ol') {
            message.warning('边框导出目前仅支持二维图层');
            return;
        }
        dispatchLayerActionAsync({
            method: 'resolveUserLayerExtent4326',
            payload: { layerId },
            engine,
        }).then(async ({ handled, result, error }) => {
            if (!handled) {
                message?.error?.(`读取图层范围失败：${error?.message || error || '未知原因'}`);
                return;
            }
            if (result && result.success === false) {
                message?.error?.(`读取图层范围失败：${result.message || result.code}`);
                return;
            }
            const extent = Array.isArray(result?.extent4326) ? result.extent4326 : null;
            if (!extent || extent.length < 4) {
                message?.error?.('该图层暂无可用的地理范围');
                return;
            }
            const [minLon, minLat, maxLon, maxLat] = extent.slice(0, 4).map(Number);
            if (![minLon, minLat, maxLon, maxLat].every(Number.isFinite) || maxLon <= minLon || maxLat <= minLat) {
                message?.error?.('该图层的地理范围无效');
                return;
            }

            const baseName = String(result?.name || layerId).trim() || 'layer';
            const geojson = {
                type: 'FeatureCollection',
                features: [
                    {
                        type: 'Feature',
                        properties: { name: `${baseName}-边框`, source: 'layer-extent' },
                        geometry: {
                            type: 'Polygon',
                            coordinates: [[
                                [minLon, minLat],
                                [maxLon, minLat],
                                [maxLon, maxLat],
                                [minLon, maxLat],
                                [minLon, minLat],
                            ]],
                        },
                    },
                ],
            };

            try {
                await mapContainerRef.value?.addUserDataLayer?.({
                    content: JSON.stringify(geojson),
                    type: 'geojson',
                    name: `${baseName}-边框.geojson`,
                });
                message?.success?.(`已把「${baseName}」的边框作为面图层加入图层树`);
            } catch (err: any) {
                message?.error?.(`加入图层树失败：${err?.message || err || '未知原因'}`);
            }
        });
    }

    return {
        handleSetLayerNodata,
        handleSetLayerColorRamp,
        handleToggleLayerExtent,
        handleExportLayerExtent,
    };
}
