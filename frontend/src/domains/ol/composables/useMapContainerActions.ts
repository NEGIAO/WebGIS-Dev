/**
 * 功能名称：OpenLayers 地图容器对外动作集合（自定义底图切换、图层重命名与导出、范围查询）
 * 说    明：从 MapContainer 抽离底图激活/自定义 XYZ URL 切换与用户图层导出/重命名动作。
 */
import type { Ref } from 'vue';
import GeoJSON from 'ol/format/GeoJSON';
import { toLonLat } from 'ol/proj';
import type Map from 'ol/Map';

import { looksLikeWmsSourceUrl } from '@common/basemap/wmsService';
import { writeFeaturesObjectWithCircles } from '@ol/layer/feature/useLayerGeometryMeasure';
import { updateManagedVectorQuerySourceName } from '@ol/layer/composables/useManagedLayerRegistry';
import { clampExtent4326 } from '@ol/composables/useMapStateHelpers';

export interface UseMapContainerActionsDeps {
    mapInstanceRef: Ref<Map | null>;
    selectedLayerRef: Ref<string>;
    userDataLayers: any[];
    message: any;
    getLayerIndexById: (layerId: string) => number | null | undefined;
    handleLayerChange: (payload: any) => Promise<any>;
    syncUrlFromActiveMap: () => void;
    setBaseLayerActiveDeferred: (layerId: string) => Promise<any>;
    switchLayerById: (layerId: string, opts?: any) => any;
    emitBaseLayersChangeBatched: (() => void) & { cancel?: () => void };
    emitUserLayersChange: () => void;
}

export function createMapContainerActions(deps: UseMapContainerActionsDeps) {
    const {
        mapInstanceRef,
        selectedLayerRef,
        userDataLayers,
        message,
        getLayerIndexById,
        handleLayerChange,
        syncUrlFromActiveMap,
        setBaseLayerActiveDeferred,
        switchLayerById,
        emitBaseLayersChangeBatched,
        emitUserLayersChange,
    } = deps;

    /**
     * 通过 XYZ URL 切换到自定义底图
     * @param styleUrl 可选的服务端样式 URL（矢量切片场景），与瓦片 URL 配套
     */
    async function setCustomBasemapByUrl(url: string, styleUrl?: string) {
        const normalizedUrl = String(url || '').trim();
        const normalizedStyleUrl = String(styleUrl || '').trim();
        const customLayerIndex = getLayerIndexById('custom');

        if (!normalizedUrl) {
            return {
                success: false,
                message: '自定义 XYZ 底图 URL 不能为空',
                layerId: 'custom',
                layerIndex: customLayerIndex,
            };
        }

        // 服务类地址（WMS/ArcGIS REST）由注册表 adapter 渲染，禁止以 XYZ 通道覆盖
        if (looksLikeWmsSourceUrl(normalizedUrl)) {
            return {
                success: false,
                message: '服务类地址已由「在线服务」分组接管，请通过 TOC 勾选子图层控制显示',
                layerId: 'custom',
                layerIndex: customLayerIndex,
            };
        }

        if (customLayerIndex !== 2) {
            return {
                success: false,
                message: `自定义底图索引配置异常：期望 l=2，当前为 l=${customLayerIndex}`,
                layerId: 'custom',
                layerIndex: customLayerIndex,
                url: normalizedUrl,
            };
        }

        try {
            const switchPayload: any = {
                layerId: 'custom',
                source: 'custom-url',
                customUrl: normalizedUrl,
            };
            // 仅显式传入样式 URL 时才覆盖；不传则保留已持久化/已加载的样式（如刷新恢复场景）
            if (styleUrl !== undefined) {
                switchPayload.customMapStyleUrl = normalizedStyleUrl;
            }
            const switchResult = await handleLayerChange(switchPayload);

            if (switchResult?.success === false) {
                return {
                    ...switchResult,
                    layerId: 'custom',
                    layerIndex: customLayerIndex,
                    url: normalizedUrl,
                };
            }

            if (selectedLayerRef.value !== 'custom') {
                return {
                    success: false,
                    message: '自定义底图图源已加载，但当前底图未切换到 custom',
                    layerId: selectedLayerRef.value,
                    layerIndex: getLayerIndexById(selectedLayerRef.value),
                    url: normalizedUrl,
                };
            }

            // Agent 切换自定义底图时必须落到 URL 索引 l=2，便于分享链接和状态恢复。
            syncUrlFromActiveMap();
            mapInstanceRef.value?.updateSize?.();

            return {
                success: true,
                message: `已切换到自定义 XYZ 底图（URL 图层索引 l=${customLayerIndex}）`,
                layerId: 'custom',
                layerIndex: customLayerIndex,
                url: normalizedUrl,
                customLoadResult: switchResult?.customLoadResult || null,
            };
        } catch (error: any) {
            return {
                success: false,
                message: `切换自定义 XYZ 底图失败：${error?.message || '未知错误'}`,
                layerId: 'custom',
                layerIndex: customLayerIndex,
                url: normalizedUrl,
            };
        }
    }

    /**
     * 设置底图激活状态并立即触发实际图层切换。
     */
    async function setBaseLayerActive(layerId: string): Promise<void> {
        if (!layerId) return;
        await setBaseLayerActiveDeferred(layerId);
        if (selectedLayerRef.value !== layerId) {
            selectedLayerRef.value = layerId;
        }
        switchLayerById?.(layerId, {
            onUpdated: () => {
                emitBaseLayersChangeBatched?.();
                mapInstanceRef.value?.updateSize?.();
            },
        });
    }

    // 按需加载图层导出服务（避免静态拉入 WKT / StyledKML 导出重依赖）
    let exporterPromise: Promise<(payload: any, ctx: { userDataLayers: any[] }) => void> | null = null;
    const ensureExporter = () => {
        exporterPromise ??= import('@common/layer-tree/actions/layerExportService')
            .then((mod) => mod.createLayerExporter({ message }))
            .catch((err) => {
                exporterPromise = null;
                throw err;
            });
        return exporterPromise;
    };
    const exportLayerCoordinates = (payload: any): void => {
        void ensureExporter()
            .then((exporterFn) => exporterFn(payload, { userDataLayers }))
            .catch((err: any) => {
                message?.error?.(`加载图层导出模块失败：${err?.message || '未知错误'}`);
            });
    };

    /**
     * 导出用户图层为 GeoJSON 文本（WGS-84，保留原始属性；供跨引擎投递如导入 3D）。
     */
    function exportUserLayerGeoJSON(
        payload: { layerId?: string } = {},
    ): { name: string; text: string } | null {
        const layerId = String(payload?.layerId || '').trim();
        if (!layerId) return null;
        const target = userDataLayers.find((item) => String(item?.id) === layerId);
        const features = target?.layer?.getSource?.()?.getFeatures?.() || [];
        if (!target || !features.length) return null;
        try {
            const format = new GeoJSON();
            const obj = writeFeaturesObjectWithCircles(format, features, {
                dataProjection: 'EPSG:4326',
                featureProjection: 'EPSG:3857',
            });
            return { name: target.name || 'layer', text: JSON.stringify(obj) };
        } catch {
            return null;
        }
    }

    /** 跨引擎转换（2D → 3D）源数据快照：矢量优先直传结构化 GeoJSON 对象，避免同步 stringify/parse 往返 */
    type UserLayerFor3DSource =
        | { kind: 'geojson'; name: string; data: any; text?: string }
        | { kind: 'file'; name: string; file: File }
        | { kind: 'url'; name: string; url: string };

    function exportUserLayerFor3D(
        payload: { layerId?: string } = {},
    ): UserLayerFor3DSource | null {
        const layerId = String(payload?.layerId || '').trim();
        if (!layerId) return null;
        const target = userDataLayers.find((item) => String(item?.id) === layerId);
        if (!target) return null;
        const meta = target.metadata || {};
        const isRaster = /^(tiff?)$/i.test(String(target.type || ''));
        if (isRaster) {
            // 非地理参考兜底图层没有真实地理范围，无法导入 Cesium
            if (meta.noGeorefFallback) return null;
            const name = String(target.name || meta.transferFile?.name || 'raster');
            if (meta.transferFile instanceof Blob) {
                return { kind: 'file', name, file: meta.transferFile as File };
            }
            if (meta.transferData instanceof ArrayBuffer) {
                const filename = /\.(tiff?)$/i.test(name) ? name : `${name}.tif`;
                return {
                    kind: 'file',
                    name,
                    file: new File([meta.transferData], filename, { type: 'image/tiff' }),
                };
            }
            if (meta.transferUrl) {
                return { kind: 'url', name, url: String(meta.transferUrl) };
            }
            return null;
        }
        const features = target?.layer?.getSource?.()?.getFeatures?.() || [];
        if (!features.length) return null;
        try {
            const format = new GeoJSON();
            const obj = writeFeaturesObjectWithCircles(format, features, {
                dataProjection: 'EPSG:4326',
                featureProjection: 'EPSG:3857',
            });
            return { kind: 'geojson', name: target.name || 'layer', data: obj };
        } catch {
            return null;
        }
    }

    function exportUserLayerRasterSource(payload: { layerId?: string } = {}): {
        name: string;
        file?: Blob | null;
        data?: ArrayBuffer | null;
        blob?: Blob | null;
        url?: string | null;
    } | null {
        const layerId = String(payload?.layerId || '').trim();
        if (!layerId) return null;
        const target = userDataLayers.find((item) => String(item?.id) === layerId);
        if (!target || !/^(tiff?)$/i.test(String(target.type || ''))) return null;
        const meta = target.metadata || {};
        return {
            name: String(target.name || meta.transferFile?.name || 'raster'),
            file: meta.transferFile instanceof Blob ? meta.transferFile : null,
            data: meta.transferData instanceof ArrayBuffer ? meta.transferData : null,
            blob: meta.transferBlob instanceof Blob ? meta.transferBlob : null,
            url: meta.transferUrl ? String(meta.transferUrl) : null,
        };
    }

    /**
     * 用户图层重命名（TOC 右键「重命名」/ 双击行名的统一落地入口）
     */
    function renameUserLayer(layerId: string, newName: string): boolean {
        const id = String(layerId || '').trim();
        const name = String(newName || '').trim();
        if (!id || !name) return false;

        const target = userDataLayers.find((item) => String(item?.id) === id);
        if (!target) return false;
        if (String(target.name || '') === name) return true;

        target.name = name;
        target.layer?.set?.('name', name);
        target.labelLayer?.set?.('name', `${name} · 标注`);
        updateManagedVectorQuerySourceName(id, name);
        // 样式函数在渲染时读取记录名；重命名同时使静态相机下的标签刷新。
        target.layer?.changed?.();
        target.labelLayer?.changed?.();
        // standardTocItem 允许挂在记录或 metadata 上（normalizeEmittedStandardTocItem 两处都读）
        const standardItem = target.standardTocItem || target.metadata?.standardTocItem;
        if (standardItem && typeof standardItem === 'object') {
            standardItem.name = name;
        }
        emitUserLayersChange();
        return true;
    }

    /**
     * 获取当前地图视图的可视范围（BBox）
     */
    function getMapExtent(): {
        minLon: number;
        minLat: number;
        maxLon: number;
        maxLat: number;
    } | null {
        if (!mapInstanceRef.value) return null;
        const size = mapInstanceRef.value.getSize();
        if (!Array.isArray(size) || size.length < 2 || size[0] <= 0 || size[1] <= 0) return null;
        const view = mapInstanceRef.value.getView();
        const extent = view.calculateExtent(size);
        if (!extent || extent.length < 4 || !extent.every(Number.isFinite)) return null;
        const [rawMinLon, rawMinLat] = toLonLat([extent[0], extent[1]]);
        const [rawMaxLon, rawMaxLat] = toLonLat([extent[2], extent[3]]);
        if (![rawMinLon, rawMinLat, rawMaxLon, rawMaxLat].every(Number.isFinite)) return null;
        const [minLon, minLat, maxLon, maxLat] = clampExtent4326(rawMinLon, rawMinLat, rawMaxLon, rawMaxLat);
        return { minLon, minLat, maxLon, maxLat };
    }

    return {
        setCustomBasemapByUrl,
        setBaseLayerActive,
        exportLayerCoordinates,
        exportUserLayerGeoJSON,
        exportUserLayerFor3D,
        exportUserLayerRasterSource,
        renameUserLayer,
        getMapExtent,
    };
}
