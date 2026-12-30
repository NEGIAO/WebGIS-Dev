/**
 * vectorRenderPipeline.ts
 * Cesium 矢量图层统一挂载管线：按要素规模与几何特征分流至
 * 建筑体块 GPU 合批（`extrudedBuildingBatch`）、通用矢量 GPU 合批（`vectorPrimitiveBatch`）
 * 或回退 Entity 路径（返回 `null`）。
 *
 * 依赖方向（严格 DAG）：vectorRenderPipeline -> extrudedBuildingBatch / vectorPrimitiveBatch -> vectorBatchGeometry。
 */

import { resolvePresentation, type StyleDocument } from '@common/portrayal';
import { DEFAULT_HEIGHT_PROPERTY_KEYS } from './vectorExtrusion';
import { defaultHeightKeyRank, detectGeoJsonExtrusionFields } from './buildingBatchGeometry';
import { createExtrudedBuildingBatch, type BuildingBatchHandle } from './extrudedBuildingBatch';
import { buildAutoBuildingThematicPresentation } from './buildingBatchStyling';
import {
    resolveCesiumVectorRenderStrategy,
    type VectorGeometryStats,
} from './vectorBatchGeometry';
import {
    createVectorPrimitiveBatch,
    type VectorBatchHandle,
} from './vectorPrimitiveBatch';

export interface MountedCesiumVectorResult {
    backend: 'building-batch' | 'vector-batch';
    entity: any;
    buildingBatch?: BuildingBatchHandle;
    vectorBatch?: VectorBatchHandle;
    presentation?: StyleDocument | null;
    boundingSphere: any;
    extrusionField: string;
    extrusionFields: string[];
    featureCount: number;
    extrudedCount: number;
    recommendTileset: boolean;
}

export interface MountCesiumVectorParams {
    id: string;
    fileName?: string;
    geojsonData: any;
    presentation?: StyleDocument | null;
    Cesium: any;
    viewer: any;
    stats?: VectorGeometryStats;
    allowAutoExtrude?: boolean;
    autoThematicBuilding?: boolean;
    opacity?: number;
}

/**
 * 尝试将 GeoJSON 矢量数据挂载到高性能 GPU 合批后端。
 * 返回 `null` 时由调用方回退既有 `GeoJsonDataSource` / `Entity` 路径。
 */
export function mountCesiumVectorData({
    id,
    fileName,
    geojsonData,
    presentation,
    Cesium,
    viewer,
    stats,
    allowAutoExtrude = true,
    autoThematicBuilding = false,
    opacity = 1,
}: MountCesiumVectorParams): MountedCesiumVectorResult | null {
    const { strategy, recommendTileset } = resolveCesiumVectorRenderStrategy(geojsonData, Cesium, stats);

    if (strategy === 'building-batch') {
        let effectivePresentation = presentation ?? null;
        if (autoThematicBuilding && presentation && allowAutoExtrude) {
            const fields = detectGeoJsonExtrusionFields(geojsonData);
            const autoField = fields.find((f) => defaultHeightKeyRank(f) < DEFAULT_HEIGHT_PROPERTY_KEYS.length) || '';
            effectivePresentation = buildAutoBuildingThematicPresentation(presentation, geojsonData, autoField);
        } else if (autoThematicBuilding && presentation) {
            effectivePresentation = buildAutoBuildingThematicPresentation(presentation, geojsonData, '');
        }
        const baseColor = effectivePresentation ? resolvePresentation(effectivePresentation).symbol.fillColor : 'rgb(110, 130, 150)';
        const batch = createExtrudedBuildingBatch({
            geojsonData,
            Cesium,
            viewer,
            fillColor: baseColor,
            opacity: 1,
            initialField: allowAutoExtrude ? undefined : '',
            primitiveName: id,
            presentation: effectivePresentation,
        });
        if (batch.primitive) {
            batch.primitive._batchBoundingSphere = batch.boundingSphere;
        }
        return {
            backend: 'building-batch',
            entity: batch.primitive,
            buildingBatch: batch,
            presentation: effectivePresentation,
            boundingSphere: batch.boundingSphere,
            extrusionField: batch.activeField,
            extrusionFields: batch.extrusionFields,
            featureCount: batch.featureCount,
            extrudedCount: batch.extrudedCount,
            recommendTileset,
        };
    }

    if (strategy === 'vector-batch') {
        const batch = createVectorPrimitiveBatch({
            id,
            fileName,
            geojsonData,
            Cesium,
            viewer,
            presentation,
            opacity,
        });
        return {
            backend: 'vector-batch',
            entity: batch.primitive,
            vectorBatch: batch,
            boundingSphere: batch.boundingSphere,
            extrusionField: '',
            extrusionFields: batch.extrusionFields,
            featureCount: batch.featureCount,
            extrudedCount: 0,
            recommendTileset,
        };
    }

    return null;
}
