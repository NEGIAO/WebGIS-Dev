/**
 * 功能名称：整层几何量算
 * 日    期：2026/12/01
 *
 * 职责：对图层的要素集合批量量算几何属性，产出**重建后的要素数组**与汇总摘要。
 *       重建数组是硬约束：`useManagedLayerRegistry.resolveLayerRevision` 只比较
 *       `features` 引用 + featureCount + name，就地改属性不会递增修订号，
 *       属性表（attrStore）会因快路径跳过重建而读不到新列。
 *
 *       本文件属 common 域，禁止 import ol / cesium。
 */

import {
    GEOMETRY_FIELDS,
    buildGeometryProperties,
    formatArea,
    formatLength,
    measureGeometry,
} from './geometryMetrics';

/** 整层量算摘要 */
export interface LayerGeometrySummary {
    /** 图层要素总数 */
    featureCount: number;
    /** 成功量算的要素数 */
    measuredCount: number;
    /** 含面积的要素数（面） */
    areaFeatureCount: number;
    /** 含长度的要素数（线） */
    lengthFeatureCount: number;
    /** 合计面积（平方米） */
    totalAreaM2: number;
    /** 合计长度（米） */
    totalLengthM: number;
    /** 本次写入的字段名清单 */
    fieldKeys: string[];
    /** 面向用户的摘要文案 */
    description: string;
}

/** 整层量算结果 */
export interface LayerGeometryResult {
    /** 重建后的要素数组（新引用，满足 revision 契约） */
    features: any[];
    summary: LayerGeometrySummary;
}

/**
 * 批量量算图层要素
 *
 * 不修改入参：命中量算的要素以浅拷贝 + 新 properties 返回，其余要素原样透传。
 * @param features 图层要素数组（GeoJSON Feature，坐标为 WGS-84）
 * @returns 重建后的要素数组与摘要
 */
export function measureLayerFeatures(features: any[]): LayerGeometryResult {
    const source = Array.isArray(features) ? features : [];
    const fieldKeys = new Set<string>();

    let measuredCount = 0;
    let areaFeatureCount = 0;
    let lengthFeatureCount = 0;
    let totalAreaM2 = 0;
    let totalLengthM = 0;

    const nextFeatures = source.map((feature) => {
        const measurement = measureGeometry(feature?.geometry);
        if (!measurement) return feature;

        const metrics = buildGeometryProperties(measurement);
        if (!Object.keys(metrics).length) return feature;

        measuredCount += 1;
        if (measurement.areaM2 > 0) areaFeatureCount += 1;
        if (measurement.lengthM > 0) lengthFeatureCount += 1;
        totalAreaM2 += measurement.areaM2;
        totalLengthM += measurement.lengthM;
        Object.keys(metrics).forEach((key) => fieldKeys.add(key));

        const properties =
            feature?.properties && typeof feature.properties === 'object'
                ? feature.properties
                : {};

        return { ...feature, properties: { ...properties, ...metrics } };
    });

    return {
        features: nextFeatures,
        summary: {
            featureCount: source.length,
            measuredCount,
            areaFeatureCount,
            lengthFeatureCount,
            totalAreaM2,
            totalLengthM,
            fieldKeys: Array.from(fieldKeys),
            description: describeSummary({
                measuredCount,
                areaFeatureCount,
                lengthFeatureCount,
                totalAreaM2,
                totalLengthM,
            }),
        },
    };
}

/**
 * 生成摘要文案
 * @param summary 摘要片段
 * @returns 形如 `已计算 12 个面要素，总面积 3.4200 km²`
 */
function describeSummary(summary: {
    measuredCount: number;
    areaFeatureCount: number;
    lengthFeatureCount: number;
    totalAreaM2: number;
    totalLengthM: number;
}): string {
    const { measuredCount, areaFeatureCount, lengthFeatureCount, totalAreaM2, totalLengthM } =
        summary;
    if (!measuredCount) return '未找到可量算的几何（需为面或线要素）';

    const parts: string[] = [];
    if (areaFeatureCount > 0) {
        parts.push(`${areaFeatureCount} 个面要素，总面积 ${formatArea(totalAreaM2)}`);
    }
    if (lengthFeatureCount > 0) {
        parts.push(`${lengthFeatureCount} 条线要素，总长度 ${formatLength(totalLengthM)}`);
    }
    if (!parts.length) {
        // 点要素只有顶点数，没有面积/长度语义
        return `已计算 ${measuredCount} 个要素的顶点数（点要素无面积/长度）`;
    }
    return `已计算 ${parts.join('；')}`;
}

export { GEOMETRY_FIELDS };
