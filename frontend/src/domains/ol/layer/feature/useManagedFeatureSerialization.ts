import { markRaw } from 'vue';

/**
 * 托管要素序列化功能库
 * 负责要素 ID 管理与 GeoJSON 序列化转换
 *
 * 导出：
 * - ensureFeatureId(feature, layerName, index)
 * - serializeManagedFeature(feature, layerName, index)
 * - serializeManagedFeatures(features, layerName)
 */

/**
 * 确保托管图层中的每个要素都有唯一 ID
 * 支持后续的查找、更新、样式应用等操作
 * @param {Feature} feature - OL Feature 实例
 * @param {string} layerName - 图层名称
 * @param {number} index - 要素在图层中的索引
 * @returns {string} 要素的唯一 ID
 */
function ensureFeatureId(feature: any, layerName: string, index: number) {
    const existingId = feature?.getId?.() ?? feature?.get?.('_gid') ?? feature?.get?.('id');
    const featureId = String(
        existingId ??
            `${layerName || 'layer'}_${index}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    );
    if (typeof feature?.setId === 'function') {
        feature.setId(featureId);
    }
    if (typeof feature?.set === 'function') {
        feature.set('_gid', featureId);
    }
    return featureId;
}

/**
 * 将单个托管图层要素转换为 GeoJSON-like 对象
 * 便于存储在 userDataLayers 中，支持后续查找、更新、样式应用
 * @param {Feature} feature - OL Feature 实例
 * @param {string} layerName - 图层名称
 * @param {number} index - 要素在图层中的索引
 * @returns {Object} GeoJSON-like Feature 对象
 */
function serializeManagedFeature(feature: any, layerName: string, index: number) {
    const featureId = ensureFeatureId(feature, layerName, index);
    const geometry = feature?.getGeometry?.();
    const properties = { ...(feature?.getProperties?.() || {}) };
    delete properties.geometry;
    delete properties.style;
    // 表达运行时状态、WebGL属性与内部来源字段不属于用户数据，也不进属性表/统计快照；
    // 来源 sidecar 由 presentation.sourceStyles 保存，避免 4207 要素每行展开 24 个内部列。
    Object.keys(properties)
        .filter((key) => key.startsWith('portrayal_') || key.startsWith('_') || key.startsWith('$'))
        .forEach((key) => delete properties[key]);

    // 保留高级绘制元数据（drawType/styleParams），供 TOC/导出/编辑恢复
    if (typeof feature?.get === 'function') {
        const drawType = feature.get('drawType');
        const styleParams = feature.get('styleParams');
        if (drawType) properties.drawType = drawType;
        if (styleParams) properties.styleParams = styleParams;
    }

    let serializedGeometry: any = null;
    if (geometry) {
        const geomType = geometry.getType?.() || 'Geometry';
        serializedGeometry = {
            type: geomType,
            coordinates: geometry.getCoordinates?.(),
        };
        // OpenLayers Circle 不是标准 GeoJSON：额外保存 center/radius 以便恢复
        if (geomType === 'Circle' && typeof geometry.getRadius === 'function') {
            serializedGeometry.radius = geometry.getRadius();
            serializedGeometry.center = geometry.getCenter?.() || geometry.getCoordinates?.();
        }
    }

    properties._gid = featureId;

    // 快照对象仅作只读数据源：markRaw 避免 4000+ 要素及其坐标数组进入 Vue 深度响应式代理。
    return markRaw({
        type: 'Feature',
        id: featureId,
        _gid: featureId,
        properties,
        geometry: serializedGeometry,
    });
}

/**
 * 将托管图层要素列表转换为 GeoJSON-like 对象列表
 * 便于批量存储在 userDataLayers 中
 * @param {Feature[]} features - OL Feature 实例数组
 * @param {string} layerName - 图层名称
 * @returns {Object[]} GeoJSON-like Feature 对象数组
 */
function serializeManagedFeatures(features: any = [], layerName = '') {
    return markRaw((features || []).map((feature: any, index: number) =>
        serializeManagedFeature(feature, layerName, index),
    ));
}

/**
 * 工厂函数 - 返回所有序列化相关的导出函数
 * 保持与其他特性库的 API 一致性
 */
export function createManagedFeatureSerializationFeature() {
    return {
        ensureFeatureId,
        serializeManagedFeature,
        serializeManagedFeatures,
    };
}
