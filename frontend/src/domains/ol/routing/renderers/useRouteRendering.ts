/**
 * 路线绘制功能库
 * 负责公交和驾车路线的绘制、缩放和托管图层同步
 *
 * 导出：
 * - drawRouteOnMap(route)
 * - drawDriveRouteOnMap(routeLatLonStr)
 */

import { isEmpty as isExtentEmpty } from 'ol/extent';

/**
 * 构造可复用的路线图层动态样式函数（随当前高亮步骤实时切换样式，避免被注册期静态快照冻结）。
 */
export function createRouteStyleFn({
    getCurrentBusStepIndex = () => -1,
    getCurrentDriveStepIndex = () => -1,
    getBusStepStyle = () => undefined,
    getBusStepPointStyle = () => undefined,
    getDriveStepStyle = () => undefined,
}: {
    getCurrentBusStepIndex?: () => number;
    getCurrentDriveStepIndex?: () => number;
    getBusStepStyle?: (...args: any[]) => any;
    getBusStepPointStyle?: (...args: any[]) => any;
    getDriveStepStyle?: (...args: any[]) => any;
} = {}) {
    return (feature: any) => {
        if (feature.get('routeMode') === 'drive') {
            const stepIndex = Number(feature.get('stepIndex'));
            const isStepSegment = Number.isFinite(stepIndex) && stepIndex >= 0;
            const activeDriveStep = getCurrentDriveStepIndex();
            const isActive = activeDriveStep >= 0 && stepIndex === activeDriveStep;
            return getDriveStepStyle(stepIndex, isActive, isStepSegment);
        }
        if (feature.getGeometry()?.getType?.() === 'Point') {
            const stepIndex = Number(feature.get('stepIndex') ?? 0);
            const stepIndices = feature.get('stepIndices');
            const markerRole = String(feature.get('markerRole') || 'segment-start');
            const stationName = String(feature.get('stationName') || '');
            const activeBusStep = getCurrentBusStepIndex();
            const isActive =
                activeBusStep >= 0 &&
                (Array.isArray(stepIndices)
                    ? stepIndices.map((v: any) => Number(v)).includes(activeBusStep)
                    : activeBusStep === stepIndex);
            return getBusStepPointStyle(stepIndex, markerRole, isActive, stationName);
        }
        const segmentType = Number(feature.get('segmentType') ?? 0);
        const stepIndex = Number(feature.get('stepIndex') ?? 0);
        const activeBusStep = getCurrentBusStepIndex();
        const isActive = activeBusStep >= 0 && activeBusStep === stepIndex;
        return getBusStepStyle(stepIndex, segmentType === 1, isActive);
    };
}

/**
 * 工厂函数 - 返回路线绘制相关的导出函数
 * @param {Object} options 配置选项
 * @param {Object} options.mapInstanceRef - 地图实例ref
 * @param {Function} options.getBusRouteLayer - 获取公交路线图层的 getter 函数
 * @param {Object} options.busRouteSource - 公交路线数据源
 * @param {Function} options.resetRouteStepStates - 重置路线步骤状态
 * @param {Function} options.ensureRouteBuilderApi - 确保路由构建器API就绪
 * @param {Array} options.userDataLayers - 用户数据图层列表
 * @param {Function} options.addManagedLayerRecord - 添加托管图层记录
 * @param {Object} options.busRouteManagedLayerIdRef - 公交路线托管图层ID ref
 * @param {Function} options.emitUserLayersChange - 发出用户图层变化事件
 * @param {Function} options.emitGraphicsOverview - 发出图形概览事件
 * @returns {Object} 包含路线绘制相关函数的对象
 */
export function createRouteRenderingFeature({
    mapInstanceRef = { value: null },
    getBusRouteLayer = () => null,
    busRouteSource = null,
    resetRouteStepStates = () => {},
    ensureRouteBuilderApi = async () => ({}),
    userDataLayers = [],
    addManagedLayerRecord = () => null,
    busRouteManagedLayerIdRef = { value: null },
    serializeManagedFeatures = () => [],
    routeStyleFn = null,
    emitUserLayersChange = () => {},
    emitGraphicsOverview = () => {},
}: {
    mapInstanceRef?: { value: any };
    getBusRouteLayer?: () => any;
    busRouteSource?: any;
    resetRouteStepStates?: () => void;
    ensureRouteBuilderApi?: () => Promise<any>;
    userDataLayers?: any[];
    addManagedLayerRecord?: (record: any) => any;
    busRouteManagedLayerIdRef?: { value: any };
    serializeManagedFeatures?: (features: any[], layerName?: string) => any[];
    routeStyleFn?: ((feature: any) => any) | null;
    emitUserLayersChange?: () => void;
    emitGraphicsOverview?: () => void;
}) {
    function restoreRouteLayerStyle(routeLayer: any) {
        if (!routeLayer) return;
        const styleFn = routeStyleFn || routeLayer.get?.('routeStyleFn');
        if (typeof styleFn === 'function') {
            routeLayer.setStyle?.(styleFn);
        }
    }

    /**
     * 同步路线图层到托管图层记录
     * @param {Object} payload - { name, type, category, featureCount, features }
     */
    function syncRouteManagedLayer({ name, type, category, featureCount, features = [] }: Record<string, any>) {
        const routeFeatureCount = Number(featureCount || 0);
        let managedItem = busRouteManagedLayerIdRef.value
            ? userDataLayers.find((item) => item.id === busRouteManagedLayerIdRef.value)
            : null;

        const routeLayer = getBusRouteLayer();
        restoreRouteLayerStyle(routeLayer);
        if (!managedItem && routeLayer) {
            busRouteManagedLayerIdRef.value = addManagedLayerRecord({
                name,
                type,
                sourceType: 'search',
                layer: routeLayer,
                featureCount: routeFeatureCount,
                features,
                styleConfig: null,
                metadata: { category },
            });
            managedItem =
                userDataLayers.find((item) => item.id === busRouteManagedLayerIdRef.value) || null;
        }

        if (managedItem) {
            managedItem.name = name;
            managedItem.type = type;
            managedItem.featureCount = routeFeatureCount;
            managedItem.features = features;
            managedItem.metadata = { category };
            managedItem.layer?.set?.('name', name);
            managedItem.labelLayer?.set?.('name', `${name} · 标注`);
            emitUserLayersChange();
        }

        emitGraphicsOverview();
    }

    /**
     * 将公交方案绘制到路线图层并自动缩放
     * @param {Object} route - 公交路线方案对象
     * @throws {Error} 地图未初始化或方案无效时抛出
     */
    async function drawRouteOnMap(route: any) {
        const map = mapInstanceRef.value;
        if (!map) {
            throw new Error('地图尚未初始化');
        }

        const routeLayer = getBusRouteLayer();
        if (routeLayer && !map.getLayers().getArray().includes(routeLayer)) {
            map.addLayer(routeLayer);
        }

        // 只清理旧线路，保留起终点 marker
        busRouteSource.clear();
        resetRouteStepStates();

        const { buildRouteRenderData, fitExtentToCoverage } = await ensureRouteBuilderApi();
        const { features, fitExtent, featureCount, hasGeometry } = buildRouteRenderData(
            'bus',
            route,
        );

        if (!featureCount) {
            throw new Error('公交方案中未找到分段信息（segments 为空）');
        }

        busRouteSource.addFeatures(features);

        const routeFeatureCount = busRouteSource.getFeatures().length;
        if (!routeFeatureCount || !hasGeometry || isExtentEmpty(fitExtent)) {
            throw new Error('公交方案存在，但未解析到可绘制的有效坐标点');
        }

        if (!isExtentEmpty(fitExtent)) {
            fitExtentToCoverage(map, fitExtent, {
                targetCoverage: 0.72,
                bufferRatio: 0.08,
                minBufferMeters: 120,
                maxBufferMeters: 1800,
                padding: [80, 80, 80, 80],
                duration: 700,
                minZoom: 6,
                maxZoom: 19,
            });
        }

        getBusRouteLayer()?.changed?.();

        const routeFeatures = busRouteSource.getFeatures();
        syncRouteManagedLayer({
            name: '公交规划路线',
            type: 'bus_route',
            category: 'route',
            featureCount: routeFeatures.length,
            features: serializeManagedFeatures(routeFeatures, '公交规划路线'),
        });
    }

    /**
     * 将驾车路径绘制到路线图层并自动缩放
     * @param {string} routeLatLonStr - 驾车路线的经纬度字符串
     * @throws {Error} 地图未初始化或路线坐标不足时抛出
     */
    async function drawDriveRouteOnMap(routeLatLonStr: any) {
        const map = mapInstanceRef.value;
        if (!map) {
            throw new Error('地图尚未初始化');
        }

        const routeLayer = getBusRouteLayer();
        if (routeLayer && !map.getLayers().getArray().includes(routeLayer)) {
            map.addLayer(routeLayer);
        }

        // 清理旧路线，保留起终点 marker
        busRouteSource.clear();
        resetRouteStepStates();

        const { buildRouteRenderData, fitExtentToCoverage } = await ensureRouteBuilderApi();
        const { features, fitExtent, hasGeometry } = buildRouteRenderData('drive', routeLatLonStr);

        if (!hasGeometry || !features.length) {
            throw new Error('驾车路线坐标不足，无法绘制');
        }

        busRouteSource.addFeatures(features);

        if (!isExtentEmpty(fitExtent)) {
            fitExtentToCoverage(map, fitExtent, {
                targetCoverage: 0.72,
                bufferRatio: 0.08,
                minBufferMeters: 120,
                maxBufferMeters: 1800,
                padding: [80, 80, 80, 80],
                duration: 700,
                minZoom: 6,
                maxZoom: 19,
            });
        }

        getBusRouteLayer()?.changed?.();

        const driveFeatures = busRouteSource.getFeatures();
        syncRouteManagedLayer({
            name: '驾车规划路线',
            type: 'drive_route',
            category: 'route',
            featureCount: driveFeatures.length,
            features: serializeManagedFeatures(driveFeatures, '驾车规划路线'),
        });
    }

    return {
        drawRouteOnMap,
        drawDriveRouteOnMap,
        syncRouteManagedLayer,
    };
}
