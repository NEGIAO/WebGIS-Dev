/**
 * 空间分析功能（后端 Shapely 实现）
 * 前端负责序列化要素、调用后端 API、解析结果并渲染图层
 *
 * 导出：
 * - createSpatialAnalysisFeature()
 */

import { getCurrentInstance, onUnmounted } from 'vue';
import GeoJSON from 'ol/format/GeoJSON';
import { apiSpatialAnalysis } from '@/api/backend/spatial';
import { hideLoading, showLoading } from '@common/ui/loading';
import { writeFeaturesObjectWithCircles } from '@ol/layer/feature/useLayerGeometryMeasure';

/**
 * 工厂函数 - 返回空间分析相关的导出函数
 * @param {Object} options 配置选项
 * @param {Object} options._mapInstanceRef - 地图实例 ref
 * @param {Function} options.createManagedVectorLayer - 创建托管矢量图层函数
 * @param {Function} options.emitGraphicsOverview - 发出图形概览事件
 * @param {Function} options.emitUserLayersChange - 发出用户图层变化事件
 * @param {Function} options._refreshUserLayerZIndex - 刷新图层 z-index
 * @param {Array} options.userDataLayers - 用户数据图层数组
 * @param {Object} options.message - 消息通知对象
 * @returns {Object} 包含空间分析函数的对象
 */
export function createSpatialAnalysisFeature({
    createManagedVectorLayer = (() : any => null) as any,
    emitGraphicsOverview = () => {},
    emitUserLayersChange = () => {},
    userDataLayers = [] as any[],
    message = ({ info: () => {}, success: () => {}, warning: () => {}, error: () => {} } as any),
}: Record<string, any>) {
    const gjFormat = new GeoJSON();
    let analysisSeed = 1;

    const SPATIAL_LOADING_OWNER = 'spatial-analysis';
    let spatialCanceled = false;
    let spatialRequestSeq = 0;
    let spatialActiveController: AbortController | null = null;

    function disposeSpatialAnalysis() {
        spatialRequestSeq += 1;
        spatialCanceled = true;
        spatialActiveController?.abort();
        spatialActiveController = null;
        hideLoading(SPATIAL_LOADING_OWNER);
    }
    if (getCurrentInstance()) {
        onUnmounted(disposeSpatialAnalysis);
    }

    /**
     * 调用后端空间分析：资源加载类提示统一走全局 loading 遮罩（可取消），不再使用 message 轻提示。
     * 取消时中止底层请求；请求结束后统一关闭遮罩。并发发起新分析时中止上一轮，
     * 且只有最新一轮能关闭遮罩，避免旧请求误关新任务的遮罩。
     */
    async function requestSpatialAnalysis(payload: any, text: string) {
        spatialActiveController?.abort();
        const controller = new AbortController();
        spatialActiveController = controller;
        const seq = ++spatialRequestSeq;
        spatialCanceled = false;
        showLoading(text, {
            owner: SPATIAL_LOADING_OWNER,
            cancelable: true,
            // 关闭超时兜底：请求自带 SPATIAL_ANALYSIS_TIMEOUT_MS 硬超时，遮罩由 finally 按 owner 关闭。
            timeoutMs: 0,
            onCancel: () => {
                if (seq === spatialRequestSeq) spatialCanceled = true;
                controller.abort();
            },
        });
        try {
            const data = await apiSpatialAnalysis(payload, { signal: controller.signal });
            return { data, seq };
        } finally {
            if (seq === spatialRequestSeq) {
                spatialActiveController = null;
                hideLoading(SPATIAL_LOADING_OWNER);
            }
        }
    }

    /**
     * 获取指定图层的所有 OL Feature（EPSG:3857）
     * @param {string} layerId - 图层 ID
     * @returns {Array} OL Feature 数组
     */
    function getLayerFeatures(layerId: any) {
        const record = userDataLayers.find((item: any) => item.id === layerId);
        if (!record || !record.layer) return [];
        const source = record.layer.getSource();
        return source ? source.getFeatures() : [];
    }

    /**
     * 将 OL Feature 数组序列化为 GeoJSON FeatureCollection（EPSG:4326）
     * @param {Array} olFeatures - OL Feature 数组（EPSG:3857）
     * @returns {Object} GeoJSON FeatureCollection
     */
    function featuresToGeoJSON(olFeatures: any) {
        if (!olFeatures || !olFeatures.length) {
            return { type: 'FeatureCollection', features: [] };
        }
        return writeFeaturesObjectWithCircles(gjFormat, olFeatures, {
            featureProjection: 'EPSG:3857',
            dataProjection: 'EPSG:4326',
        });
    }

    /**
     * 将 GeoJSON FeatureCollection（EPSG:4326）解析为 OL Feature 数组（EPSG:3857）
     * @param {Object} geojson - GeoJSON FeatureCollection
     * @returns {Array} OL Feature 数组
     */
    function geoJSONToFeatures(geojson: any) {
        if (!geojson || !geojson.features || !geojson.features.length) {
            return [];
        }
        return gjFormat.readFeatures(geojson, {
            dataProjection: 'EPSG:4326',
            featureProjection: 'EPSG:3857',
        });
    }

    /**
     * 执行空间分析（调用后端 API）
     * @param {Object} params - 分析参数
     * @param {string} params.type - 分析类型：buffer/overlay/convexHull/voronoi/aggregation/multiRingBuffer/simplify
     * @param {string} [params.targetLayerId] - 目标图层 ID
     * @param {number} [params.radius] - 缓冲半径（米）（buffer 使用）
     * @param {string} [params.operation] - 叠加操作：intersection/union/difference（overlay 使用）
     * @param {string} [params.layerA] - 图层 A ID（overlay 使用）
     * @param {string} [params.layerB] - 图层 B ID（overlay 使用）
     * @param {number[]} [params.distances] - 多环缓冲区距离数组（米）
     * @param {number} [params.tolerance] - 几何简化容差（米）
     * @param {number[]} [params.bbox] - 可视范围 [minLon, minLat, maxLon, maxLat]（EPSG:4326）
     * @param {string} [params.gridType] - 网格类型：grid/hexbin
     * @param {number} [params.gridSize] - 网格大小（米），aggregation/fishnet 使用
     * @param {number} [params.gridSizeMeters] - 渔网网格大小（米）（fishnet 使用）
     * @param {string} [params.geometryType] - 渔网几何类型：polygon/line（fishnet 使用）
     * @param {boolean} [params.createCenterPoints] - 是否创建渔网中心点（fishnet 使用）
     */
    async function runSpatialAnalysis(params: any = {}) {
        const { type } = params;

        if (!type) {
            message.warning('未指定分析类型');
            return;
        }

        let operation;
        let layerName;
        let featuresA;
        let featuresB = [];

        try {
            if (type === 'buffer') {
                const { targetLayerId, radius = 1000 } = params;
                if (!targetLayerId) {
                    message.warning('请选择目标图层');
                    return;
                }
                featuresA = getLayerFeatures(targetLayerId);
                if (!featuresA.length) {
                    message.warning('目标图层无要素');
                    return;
                }
                operation = 'buffer';
                layerName = `缓冲区_${radius}m_${analysisSeed++}`;
            } else if (type === 'overlay') {
                const { operation: op, layerA, layerB } = params;
                if (!layerA || !layerB) {
                    message.warning('请选择两个图层');
                    return;
                }
                if (layerA === layerB) {
                    message.warning('图层 A 和图层 B 不能相同');
                    return;
                }
                featuresA = getLayerFeatures(layerA);
                featuresB = getLayerFeatures(layerB);
                if (!featuresA.length || !featuresB.length) {
                    message.warning('所选图层无要素');
                    return;
                }
                operation = op;
                const opLabel: Record<string, string> = { intersection: '交集', union: '并集', difference: '差集' };
                layerName = `${opLabel[op] || op}分析_${analysisSeed++}`;
            } else if (type === 'convexHull') {
                const { targetLayerId } = params;
                if (!targetLayerId) {
                    message.warning('请选择目标图层');
                    return;
                }
                featuresA = getLayerFeatures(targetLayerId);
                if (!featuresA.length) {
                    message.warning('目标图层无要素');
                    return;
                }
                operation = 'convexHull';
                layerName = `凸包分析_${analysisSeed++}`;
            } else if (type === 'voronoi') {
                const { targetLayerId } = params;
                if (!targetLayerId) {
                    message.warning('请选择目标图层');
                    return;
                }
                featuresA = getLayerFeatures(targetLayerId);
                if (!featuresA.length) {
                    message.warning('目标图层无要素');
                    return;
                }
                if (featuresA.length < 2) {
                    message.warning('泰森多边形分析至少需要 2 个点要素');
                    return;
                }
                operation = 'voronoi';
                layerName = `泰森多边形_${analysisSeed++}`;
            } else if (type === 'aggregation') {
                const { targetLayerId, bbox, gridType = 'grid' } = params;
                if (!targetLayerId) {
                    message.warning('请选择目标图层');
                    return;
                }
                if (!bbox || bbox.length !== 4) {
                    message.warning('请先框选可视范围或手动输入 BBox');
                    return;
                }
                featuresA = getLayerFeatures(targetLayerId);
                if (!featuresA.length) {
                    message.warning('目标图层无要素');
                    return;
                }
                operation = 'aggregation';
                const gridLabel = gridType === 'hexbin' ? '六边形' : '方格';
                layerName = `${gridLabel}聚合_${analysisSeed++}`;
            } else if (type === 'multiRingBuffer') {
                const { targetLayerId, distances } = params;
                if (!targetLayerId) {
                    message.warning('请选择目标图层');
                    return;
                }
                if (!distances || !distances.length) {
                    message.warning('请输入至少一个缓冲距离');
                    return;
                }
                featuresA = getLayerFeatures(targetLayerId);
                if (!featuresA.length) {
                    message.warning('目标图层无要素');
                    return;
                }
                operation = 'multiRingBuffer';
                layerName = `多环缓冲区_${analysisSeed++}`;
            } else if (type === 'simplify') {
                const { targetLayerId, tolerance } = params;
                if (!targetLayerId) {
                    message.warning('请选择目标图层');
                    return;
                }
                if (!tolerance || tolerance <= 0) {
                    message.warning('请输入有效的简化容差');
                    return;
                }
                featuresA = getLayerFeatures(targetLayerId);
                if (!featuresA.length) {
                    message.warning('目标图层无要素');
                    return;
                }
                operation = 'simplify';
                layerName = `几何简化_${analysisSeed++}`;
            } else if (type === 'fishnet') {
                // 渔网分析不需要输入图层，直接在 catch 外处理
                const { bbox, gridSizeMeters, geometryType = 'polygon', createCenterPoints = false } = params;
                if (!bbox || bbox.length !== 4) {
                    message.warning('请先框选范围或手动输入四至范围');
                    return;
                }
                if (!gridSizeMeters || gridSizeMeters <= 0) {
                    message.warning('请输入有效的网格大小（米）');
                    return;
                }
                operation = 'fishnet';
                const typeLabel = geometryType === 'polygon' ? '面' : '线';
                layerName = `渔网_${gridSizeMeters}m_${typeLabel}`;

                // 渔网不需要输入要素，传空集合
                const geojsonA = { type: 'FeatureCollection', features: [] };
                const payload = {
                    operation: 'fishnet',
                    features_a: geojsonA,
                    bbox,
                    grid_size: gridSizeMeters,
                    geometry_type: geometryType,
                    create_center_points: createCenterPoints,
                };

                const { data: resultGeoJSON, seq } = (await requestSpatialAnalysis(payload, '正在生成渔网…')) as any;
                if (seq !== spatialRequestSeq) return;
                if (spatialCanceled) {
                    message.info('已取消空间分析');
                    return;
                }

                if (!resultGeoJSON || !resultGeoJSON.features || !resultGeoJSON.features.length) {
                    message.warning('渔网分析未生成结果要素');
                    return;
                }

                // 创建主图层（面或线）
                const resultFeatures = geoJSONToFeatures(resultGeoJSON);
                if (!resultFeatures.length) {
                    message.warning('渔网结果要素解析失败');
                    return;
                }
                await createManagedVectorLayer({
                    name: layerName,
                    type: resultFeatures[0]?.getGeometry?.()?.getType?.() || 'Polygon',
                    sourceType: 'upload',
                    features: resultFeatures,
                    fitView: true,
                });

                // 如果有中心点，创建点图层
                if (resultGeoJSON.center_points && resultGeoJSON.center_points.features?.length) {
                    const pointFeatures = geoJSONToFeatures(resultGeoJSON.center_points);
                    if (pointFeatures.length) {
                        const pointLayerName = `渔网_${gridSizeMeters}m_点`;
                        await createManagedVectorLayer({
                            name: pointLayerName,
                            type: 'Point',
                            sourceType: 'upload',
                            features: pointFeatures,
                            fitView: false,
                        });
                    }
                }

                emitGraphicsOverview();
                emitUserLayersChange();

                const pointCount = resultGeoJSON.center_points?.feature_count || 0;
                let resultMsg = `${layerName} 完成，共 ${resultFeatures.length} 个网格`;
                if (pointCount > 0) {
                    resultMsg += `，${pointCount} 个中心点`;
                }
                message.success(resultMsg);
                return; // fishnet 已单独处理结果，提前返回
            } else {
                message.warning(`不支持的分析类型：${type}`);
                return;
            }

            // 序列化要素为 GeoJSON（EPSG:4326）
            const geojsonA = featuresToGeoJSON(featuresA);
            const geojsonB = featuresB.length ? featuresToGeoJSON(featuresB) : undefined;

            // 调用后端 API
            const payload: any = {
                operation,
                features_a: geojsonA,
            };
            if (type === 'buffer') {
                payload.radius = params.radius || 1000;
            }
            if (geojsonB) {
                payload.features_b = geojsonB;
            }
            // 高级分析参数
            if (type === 'multiRingBuffer' && params.distances) {
                payload.distances = params.distances;
            }
            if (type === 'simplify' && params.tolerance) {
                payload.tolerance = params.tolerance;  // 直接传米，后端在 3857 下处理
            }
            if (type === 'aggregation') {
                payload.bbox = params.bbox;
                payload.grid_type = params.gridType || 'grid';
                payload.grid_size = params.gridSize || 500;  // 米
            }

            // 后端响应拦截器已解包：返回值即为 data.data（GeoJSON FeatureCollection）
            const { data: resultGeoJSON, seq } = (await requestSpatialAnalysis(payload, '正在执行空间分析…')) as any;
            if (seq !== spatialRequestSeq) return;
            if (spatialCanceled) {
                message.info('已取消空间分析');
                return;
            }

            if (!resultGeoJSON || !resultGeoJSON.features || !resultGeoJSON.features.length) {
                message.warning('分析未产生结果要素');
                return;
            }

            // 将 GeoJSON 结果转回 OL Feature（EPSG:3857）
            const resultFeatures = geoJSONToFeatures(resultGeoJSON);
            if (!resultFeatures.length) {
                message.warning('结果要素解析失败');
                return;
            }

            // 创建结果图层（sourceType 用 'upload' 以匹配 TOC 分类规则）
            await createManagedVectorLayer({
                name: layerName,
                type: resultFeatures[0]?.getGeometry?.()?.getType?.() || 'Polygon',
                sourceType: 'upload',
                features: resultFeatures,
                fitView: true,
            });

            emitGraphicsOverview();
            emitUserLayersChange();

            // 构建结果提示信息
            let resultMsg = `${layerName} 完成，共 ${resultFeatures.length} 个要素`;
            if (type === 'simplify' && resultGeoJSON.total_original_vertices) {
                const orig = resultGeoJSON.total_original_vertices;
                const simp = resultGeoJSON.total_simplified_vertices;
                const ratio = ((1 - simp / orig) * 100).toFixed(1);
                resultMsg += `（节点 ${orig} → ${simp}，减少 ${ratio}%）`;
            }
            message.success(resultMsg);
        } catch (error: unknown) {
            const canceled =
                spatialCanceled ||
                (error as any)?.code === 'ERR_CANCELED' ||
                (error as any)?.name === 'CanceledError';
            if (canceled) {
                // 被新一轮分析中止时保持静默，仅用户主动取消才提示
                if (spatialCanceled) message.info('已取消空间分析');
                return;
            }
            const e = error as { response?: { data?: { detail?: string } }; message?: string };
            const detail = e?.response?.data?.detail;
            const errMsg = detail || e?.message || '空间分析请求失败';
            // 下方 message.error 已提示用户,此处不再重复 console.error
            // console.error('[SpatialAnalysis] Error:', error);
            message.error(`空间分析失败：${errMsg}`);
        }
    }

    return {
        runSpatialAnalysis,
        dispose: disposeSpatialAnalysis,
    };
}
