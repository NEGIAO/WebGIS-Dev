import {
    buildRasterBasemapSource,
    applyBasemapSourceToLayer,
    createBasemapLayerFromSource,
    createVectorTileBasemapLayer,
    isStyleGroupLayer,
    disposeStyleGroupLayer,
} from '@ol/basemap/composables/basemapLayerFactory';
import { Z_BAND, allocateBasemapZIndex } from '@ol/layer/zIndexBands';
import { isCustomRemoteServiceUrl } from '@common/basemap/remoteServices';
import { useSharedCustomBasemapUrl } from '@common/basemap/useSharedCustomBasemapUrl';

const configMapCache = new WeakMap<
    any[],
    { length: number; first: any; last: any; version: number; map: Map<string, any> }
>();
let configMapCacheVersion = 0;

/** 原地 splice 更新 LAYER_CONFIGS 后调用，失效所有底图查找缓存。 */
export function invalidateBasemapConfigMapCache(): void {
    configMapCacheVersion += 1;
}

/**
 * OpenLayers 底图图层实例管理（按需挂载数据源、刷新显隐/层级/透明度、切换底图并回收隐藏层队列）
 */
export function useMapBasemapInstances(
    mapInstance: any,
    {
        layerListRef = null,
        layerInstances = null,
        layerConfigs = null,
        resolveVisibleLayerIds = null,
        satelliteLayers = ['tianDiTu', 'Google', 'esri', 'google'],
        vectorLayers = ['tianDiTu_vec'],
    }: {
        layerListRef?: any;
        layerInstances?: any;
        layerConfigs?: any;
        resolveVisibleLayerIds?: ((...args: any[]) => any) | null;
        satelliteLayers?: string[];
        vectorLayers?: string[];
    } = {},
) {
    const { customBasemapUrl } = useSharedCustomBasemapUrl();
    function getConfigMap(configs = layerConfigs): Map<string, any> | null {
        if (!Array.isArray(configs)) return null;
        const first = configs[0];
        const last = configs[configs.length - 1];
        const cached = configMapCache.get(configs);
        if (
            cached
            && cached.version === configMapCacheVersion
            && cached.length === configs.length
            && cached.first === first
            && cached.last === last
        ) {
            return cached.map;
        }
        const map = new Map<string, any>();
        for (const cfg of configs) {
            if (cfg?.id != null) map.set(String(cfg.id), cfg);
        }
        configMapCache.set(configs, {
            length: configs.length,
            first,
            last,
            version: configMapCacheVersion,
            map,
        });
        return map;
    }

    function findLayerConfigById(layerId: any, configs = layerConfigs) {
        return getConfigMap(configs)?.get(String(layerId)) || null;
    }

    function ensureLayerSourceById(
        layerId: any,
        instanceMap = layerInstances,
        configs = layerConfigs,
        isVisible = true,
        itemMeta?: { opacity?: number; zIndex?: number },
    ) {
        if (!instanceMap || !layerId) return null;
        const cfg = findLayerConfigById(layerId, configs);
        let layer = instanceMap[layerId];
        if (!layer) {
            if (!isVisible) return null;
            const rawSource = cfg && typeof cfg.createSource === 'function' ? cfg.createSource() : null;
            const newSource = rawSource ? buildRasterBasemapSource(rawSource) : null;
            const zBand = cfg?.zBand === 'label' ? Z_BAND.LABEL : Z_BAND.BASEMAP;
            const layerOptions = {
                visible: true,
                zIndex: itemMeta?.zIndex ?? zBand,
                opacity: typeof itemMeta?.opacity === 'number' ? itemMeta.opacity : 1,
                styleUrl: cfg?.styleUrl,
                styleSource: cfg?.styleSource,
                styleGroup: cfg?.styleGroup,
                definitionId: layerId,
            };
            layer = cfg?.serviceType === 'vector-tile'
                ? createVectorTileBasemapLayer(newSource, layerOptions)
                : createBasemapLayerFromSource(newSource, layerOptions);
            instanceMap[layerId] = layer;
            mapInstance?.value?.addLayer?.(layer);
            return layer;
        }
        if (layer.getSource?.() || (isStyleGroupLayer(layer) && layer.get('styleGroupActive') === true)) return layer;
        if (!cfg || typeof cfg.createSource !== 'function') return layer;
        const newSource = buildRasterBasemapSource(cfg.createSource());
        if (!newSource) return layer;

        const replacedLayer = applyBasemapSourceToLayer({
            layer,
            source: newSource,
            map: mapInstance?.value ?? null,
            visible: isVisible,
            styleUrl: cfg.styleUrl,
            styleSource: cfg.styleSource,
            styleGroup: cfg.styleGroup,
            definitionId: layerId,
        });
        if (replacedLayer) {
            instanceMap[layerId] = replacedLayer;
            return replacedLayer;
        }
        return layer;
    }

    function refreshLayerInstances({
        layerList = layerListRef?.value,
        instanceMap = layerInstances,
        configs = layerConfigs,
    } = {}) {
        if (!Array.isArray(layerList) || !instanceMap) return;

        // 已恢复的自定义 XYZ/MVT 服务由远程服务 adapter 渲染，避免 custom 底图重复叠加。
        if (isCustomRemoteServiceUrl(customBasemapUrl.value)) {
            const customItem = layerList.find((item: any) => item.id === 'custom');
            if (customItem) customItem.visible = false;
        }

        const configMap = getConfigMap(configs);
        // 带内 zIndex 只按「可见层」编号：全量列表现有 110 项，标注瓦片带仅 50 槽位，
        // 沿用全量索引（length-1-index）会溢出到数据几何带。语义不变：列表靠前 = 带内更高 z。
        const zIndexById = allocateBasemapZIndex(
            layerList,
            (id: string) => configMap?.get(String(id))?.zBand,
        );

        layerList.forEach((item) => {
            const band = configMap?.get(String(item.id))?.zBand;
            const zBand = band === 'label' ? Z_BAND.LABEL : Z_BAND.BASEMAP;
            const targetZIndex = zIndexById.get(String(item.id)) ?? zBand;
            let layer = instanceMap[item.id];

            if (item.visible) {
                layer =
                    ensureLayerSourceById(item.id, instanceMap, configs, true, {
                        opacity: item.opacity,
                        zIndex: targetZIndex,
                    }) ||
                    instanceMap[item.id] ||
                    layer;
            }
            if (!layer) return;

            const targetVisible = !!item.visible;
            if (layer.getVisible() !== targetVisible) {
                layer.setVisible(targetVisible);
            }

            if (layer.getZIndex() !== targetZIndex) {
                layer.setZIndex(targetZIndex);
            }

            if (typeof item.opacity === 'number' && item.opacity >= 0 && item.opacity <= 1) {
                if (Math.abs((layer.getOpacity() ?? 1) - item.opacity) > 0.001) {
                    layer.setOpacity(item.opacity);
                }
            }
        });
    }

    function clearLayerSourceForced(layerId: any) {
        if (!layerInstances || !layerId) return;
        const layer = layerInstances[layerId];
        if (!layer) return;
        if (isStyleGroupLayer(layer) || typeof layer.getLayers === 'function') {
            disposeStyleGroupLayer(layer);
            return;
        }
        const source = layer.getSource?.();
        if (!source) return;
        if (typeof source.clear === 'function') {
            try {
                source.clear();
            } catch (e) {
                console.warn('[OL-Queue-Clear] Error clearing source:', e);
            }
        }
        if (typeof layer.setSource === 'function') {
            layer.setSource(null);
        }
    }

    function switchLayerById(
        layerId: string,
        {
            layerList = layerListRef?.value,
            instanceMap = layerInstances,
            configs = layerConfigs,
            visibleLayerResolver = resolveVisibleLayerIds,
            satelliteIds = satelliteLayers,
            vectorIds = vectorLayers,
            onUpdated,
        } = {} as {
            layerList?: any;
            instanceMap?: any;
            configs?: any;
            visibleLayerResolver?: any;
            satelliteIds?: string[];
            vectorIds?: string[];
            onUpdated?: (...args: any[]) => void;
        },
    ) {
        if (!Array.isArray(layerList) || !layerId) return;
        let normalizedResolvedIds: any = null;

        const resolvedIds =
            typeof visibleLayerResolver === 'function'
                ? visibleLayerResolver(layerId, { layerList, instanceMap, configs })
                : null;

        const visibleIdSet = new Set();

        if (Array.isArray(resolvedIds) && resolvedIds.length) {
            normalizedResolvedIds = resolvedIds.map((id) => String(id));
            normalizedResolvedIds.forEach((id: any) => visibleIdSet.add(id));
            let matchedCount = 0;

            layerList.forEach((item) => {
                const visible = visibleIdSet.has(item.id);
                if (visible) matchedCount += 1;
                item.visible = visible;
            });

            if (matchedCount === 0) {
                layerList.forEach((item) => {
                    if (item.id === 'label' || item.id === 'label_vector') return;
                    item.visible = item.id === layerId;
                });

                const needsSatelliteLabel = satelliteIds.includes(layerId);
                const labelItem = layerList.find((item) => item.id === 'label');
                if (labelItem) labelItem.visible = needsSatelliteLabel;

                const needsVectorLabel = vectorIds.includes(layerId);
                const vectorLabelItem = layerList.find((item) => item.id === 'label_vector');
                if (vectorLabelItem) vectorLabelItem.visible = needsVectorLabel;
            }
        } else {
            layerList.forEach((item) => {
                if (item.id === 'label' || item.id === 'label_vector') return;
                item.visible = item.id === layerId;
            });

            const needsSatelliteLabel = satelliteIds.includes(layerId);
            const labelItem = layerList.find((item) => item.id === 'label');
            if (labelItem) labelItem.visible = needsSatelliteLabel;

            const needsVectorLabel = vectorIds.includes(layerId);
            const vectorLabelItem = layerList.find((item) => item.id === 'label_vector');
            if (vectorLabelItem) vectorLabelItem.visible = needsVectorLabel;
        }

        const configMap = getConfigMap(configs);
        layerList.forEach((item) => {
            if (!item.visible && item.id !== 'custom') {
                // layerConfigs 本身就是底图配置全集，命中即底图层，无需旧 category 白名单
                if (configMap?.has(String(item.id))) {
                    clearLayerSourceForced(item.id);
                }
            }
        });

        refreshLayerInstances({ layerList, instanceMap, configs });

        if (Array.isArray(normalizedResolvedIds) && normalizedResolvedIds.length && instanceMap) {
            normalizedResolvedIds.forEach((id, index) => {
                const layer = instanceMap[id];
                if (!layer || typeof layer.setZIndex !== 'function') return;
                const band = configMap?.get(String(id))?.zBand;
                const zBand = band === 'label' ? Z_BAND.LABEL : Z_BAND.BASEMAP;
                layer.setZIndex(zBand + index);
            });
        }

        if (typeof onUpdated === 'function') {
            onUpdated(layerId);
        }
    }

    return {
        refreshLayerInstances,
        switchLayerById,
    };
}
