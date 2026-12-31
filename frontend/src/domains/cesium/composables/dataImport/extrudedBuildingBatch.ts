/**
 * extrudedBuildingBatch.ts — 大规模纯建筑面 GPU 合批 Primitive（1 Draw Call）。
 * 支持：u_extrudeScale 瞬时压平↔拉伸、batchId 兼容拾取 + 3D 射线精准选栋与 u_selectedFeatureIdx 高亮、
 * 平原/丘陵逐栋 baseHeight 与裙边贴地、按高度/用途逐顶点 featureColor 分类设色与背面剔除。
 */

import { resolvePresentation, type StyleDocument } from '@common/portrayal';
import { registerImportRollback, unwrapImportViewer } from './cesiumImportResources';
import { DEFAULT_HEIGHT_PROPERTY_KEYS } from './vectorExtrusion';
import { CESIUM_ATTR_DATASET_PREFIX, CESIUM_ATTR_ROW_LIMIT } from '@cesium-domain/layers/toc-adapters/cesiumAttrDataset';
import {
    EARTH_DEG_TO_RAD,
    METERS_PER_DEG_LAT,
    PRIMITIVE_BUILDING_BATCH_MIN_POLYGONS,
    applyPerFeatureBaseHeights,
    applyPerFeatureColors,
    buildExtrudedBuildingGeometryData,
    computeGeometryBounds,
    defaultHeightKeyRank,
    detectGeoJsonExtrusionFields,
    shouldUseBuildingBatchPrimitive,
    type BuildingBatchBounds,
    type ExtrudedBuildingGeometryData,
} from './buildingBatchGeometry';
import {
    BUILDING_BATCH_FRAGMENT_SHADER,
    BUILDING_BATCH_VERTEX_SHADER,
    buildAutoBuildingThematicPresentation,
    computeBuildingFeatureColors,
    isBuildingDocumentClassified,
    resolveBuildingMaterialModeId,
} from './buildingBatchStyling';
import {
    sampleBuildingBatchTerrain,
    type BuildingTerrainSampleResult,
} from './buildingBatchTerrain';
import {
    createBuildingSpatialGrid,
    pickBuildingByRay,
    type BuildingRayPickResult,
    type BuildingSpatialGrid,
} from './buildingBatchPicking';

export {
    PRIMITIVE_BUILDING_BATCH_MIN_POLYGONS,
    buildAutoBuildingThematicPresentation,
    buildExtrudedBuildingGeometryData,
    detectGeoJsonExtrusionFields,
    shouldUseBuildingBatchPrimitive,
    type BuildingBatchBounds,
    type BuildingRayPickResult,
    type BuildingTerrainSampleResult,
    type ExtrudedBuildingGeometryData,
};

export interface BuildingBatchUniformState {
    extrudeScale: number;
    terrainOffset: number;
    terrainActive: number;
    selectedFeatureIndex: number;
    materialMode: string;
    classified: boolean;
    color: any;
    translucent: boolean;
}

export interface BuildingBatchHandle {
    readonly isBuildingBatch: true;
    primitive: any;
    readonly featureCount: number;
    readonly polygonCount: number;
    readonly extrudedCount: number;
    readonly extrusionFields: string[];
    readonly activeField: string;
    readonly builtField: string;
    readonly materialMode: string;
    readonly boundingSphere: any;
    readonly bounds: BuildingBatchBounds | null;
    setExtrusionField: (field: string) => { extrudedCount: number; rebuilt: boolean };
    setMaterialMode: (mode: string) => void;
    setFillColor: (cssColor: string, opacity?: number) => void;
    setOpacity: (opacity: number) => void;
    setVisible: (visible: boolean) => void;
    applyPresentation: (document: StyleDocument | null | undefined, opacity?: number) => void;
    setTerrainOffset: (offsetMeters: number) => void;
    fitToTerrain: (viewer: any, Cesium: any) => Promise<BuildingTerrainSampleResult>;
    resetTerrain: () => void;
    setSelectedFeature: (featureIndex: number) => void;
    getSelectedFeature: () => number;
    pickAtScreenPosition: (windowPosition: any, viewer: any, Cesium: any) => BuildingRayPickResult | null;
    getFeatureById: (featureId: string) => { featureIndex: number; featureId: string; properties: Record<string, unknown>; feature: any } | null;
    getFeatureByIndex: (featureIndex: number) => { featureIndex: number; featureId: string; properties: Record<string, unknown>; feature: any } | null;
    getUniformState: () => BuildingBatchUniformState;
    getGeoJson: () => any;
    buildAttrDataset: (layerId: string, layerName: string) => { dataset: any; truncated: boolean; rowCount: number };
    getFeatureBoundingSphere: (featureId: string) => any | null;
    dispose: () => void;
}

function resolveColor(Cesium: any, cssColor: string, opacity: number): any {
    const base = Cesium.Color?.fromCssColorString?.(cssColor) || new Cesium.Color(0.5, 0.65, 0.85, 1);
    const alpha = Math.min(1, Math.max(0, Number.isFinite(opacity) ? opacity : 1));
    return new Cesium.Color(base.red, base.green, base.blue, alpha);
}

function computeMaxExtrudeHeight(heights: Float32Array): number {
    const positive: number[] = [];
    for (let i = 0; i < heights.length; i += 1) {
        if (heights[i] > 0 && Number.isFinite(heights[i])) positive.push(heights[i]);
    }
    if (!positive.length) return 30;
    positive.sort((a, b) => a - b);
    // 取 p95 并钳位至 [10, 160]m，避免个别超高层把整片低层建筑压成单一深蓝色
    const p95 = positive[Math.min(positive.length - 1, Math.floor((positive.length - 1) * 0.95))];
    return Math.min(160, Math.max(10, p95));
}

function buildPrimitiveFromData(
    data: ExtrudedBuildingGeometryData,
    Cesium: any,
    color: any,
    extrudeScale: number,
    terrainActive: number,
    terrainOffset: number,
    selectedFeatureIndex: number,
    materialMode: string,
    primitiveName?: string,
): { primitive: any; boundingSphere: any } {
    const boundingSphere = Cesium.BoundingSphere.fromVertices(data.positions);
    const geometry = new Cesium.Geometry({
        attributes: {
            position: new Cesium.GeometryAttribute({
                componentDatatype: Cesium.ComponentDatatype.DOUBLE,
                componentsPerAttribute: 3,
                values: data.positions,
            }),
            normal: new Cesium.GeometryAttribute({
                componentDatatype: Cesium.ComponentDatatype.FLOAT,
                componentsPerAttribute: 3,
                values: data.normals,
            }),
            upDir: new Cesium.GeometryAttribute({
                componentDatatype: Cesium.ComponentDatatype.FLOAT,
                componentsPerAttribute: 3,
                values: data.upDirs,
            }),
            extrudeHeight: new Cesium.GeometryAttribute({
                componentDatatype: Cesium.ComponentDatatype.FLOAT,
                componentsPerAttribute: 1,
                values: data.extrudeHeights,
            }),
            baseHeight: new Cesium.GeometryAttribute({
                componentDatatype: Cesium.ComponentDatatype.FLOAT,
                componentsPerAttribute: 1,
                values: data.baseHeights,
            }),
            featureColor: new Cesium.GeometryAttribute({
                componentDatatype: Cesium.ComponentDatatype.UNSIGNED_BYTE,
                componentsPerAttribute: 4,
                normalize: true,
                values: data.colors,
            }),
            featureIdx: new Cesium.GeometryAttribute({
                componentDatatype: Cesium.ComponentDatatype.FLOAT,
                componentsPerAttribute: 1,
                values: data.featureIndices,
            }),
        },
        indices: data.indices,
        primitiveType: Cesium.PrimitiveType.TRIANGLES,
        boundingSphere,
    });

    const translucent = Number(color?.alpha ?? 1) < 0.999;
    const cull = Cesium.CullFace?.BACK !== undefined
        ? { enabled: true, face: Cesium.CullFace.BACK }
        : { enabled: false };
    const appearance = new Cesium.Appearance({
        translucent,
        closed: false,
        vertexShaderSource: BUILDING_BATCH_VERTEX_SHADER,
        fragmentShaderSource: BUILDING_BATCH_FRAGMENT_SHADER,
        renderState: { depthTest: { enabled: true }, depthMask: !translucent, cull },
    });
    const origin = boundingSphere?.center || { x: 0, y: 0, z: 0 };
    (appearance as any).uniforms = {
        u_extrudeScale: extrudeScale,
        u_terrainActive: terrainActive,
        u_terrainOffset: terrainOffset,
        u_selectedFeatureIdx: selectedFeatureIndex,
        u_highlightColor: new Cesium.Color(1.0, 0.78, 0.18, 1.0),
        u_materialMode: resolveBuildingMaterialModeId(materialMode),
        u_maxExtrudeHeight: computeMaxExtrudeHeight(data.featureExtrudeHeights),
        u_batchOriginHigh: new Cesium.Cartesian3(origin.x, origin.y, origin.z),
        u_color: color,
    };

    const primitive = new Cesium.Primitive({
        geometryInstances: new Cesium.GeometryInstance({ geometry }),
        appearance,
        modelMatrix: Cesium.Matrix4?.IDENTITY,
        asynchronous: false,
        compressVertices: false,
        releaseGeometryInstances: true,
        allowPicking: true,
    });
    if (primitiveName) primitive.name = primitiveName;
    (primitive as any)._batchBoundingSphere = geometry.boundingSphere;
    return { primitive, boundingSphere: geometry.boundingSphere };
}

function computeFeatureSphere(feature: any, Cesium: any, elevation = 0): any | null {
    const bounds = computeGeometryBounds(feature?.geometry);
    if (!bounds) return null;
    const midLat = (bounds.minLat + bounds.maxLat) * 0.5;
    const center = Cesium.Cartesian3.fromDegrees((bounds.minLng + bounds.maxLng) * 0.5, midLat, elevation);
    const radius = Math.max(
        25,
        Math.hypot(
            (bounds.maxLng - bounds.minLng) * METERS_PER_DEG_LAT * Math.cos(midLat * EARTH_DEG_TO_RAD),
            (bounds.maxLat - bounds.minLat) * METERS_PER_DEG_LAT,
        ) * 0.6,
    );
    return new Cesium.BoundingSphere(center, radius);
}

function buildBuildingAttrDataset(features: any[], layerId: string, layerName: string) {
    const truncated = features.length > CESIUM_ATTR_ROW_LIMIT;
    const slice = truncated ? features.slice(0, CESIUM_ATTR_ROW_LIMIT) : features;
    const colSet = new Set<string>();
    const samplesByKey = new Map<string, string[]>();
    const rawRows: Array<{ featureId: string; name: string; values: Record<string, string>; feature: any }> = [];

    for (let i = 0; i < slice.length; i += 1) {
        const f = slice[i];
        const featureId = String(f?.id ?? `b_${i + 1}`);
        const props = f?.properties && typeof f.properties === 'object' ? f.properties : {};
        const values: Record<string, string> = {};
        for (const key of Object.keys(props)) {
            const v = props[key];
            if (v === null || v === undefined) continue;
            const text = typeof v === 'object' ? JSON.stringify(v) : String(v);
            colSet.add(key);
            values[key] = text;
            const arr = samplesByKey.get(key) || [];
            if (arr.length < 30) { arr.push(text); samplesByKey.set(key, arr); }
        }
        rawRows.push({ featureId, name: values.name || `${layerName}_${i + 1}`, values, feature: f });
    }

    const fieldConfig = [...colSet].sort().map((name) => {
        const samples = samplesByKey.get(name) || [];
        const numeric = samples.length > 0 && samples.every((s) => s !== '' && Number.isFinite(Number(s)));
        return { key: name, label: name, visible: true, sortable: true, width: 140, type: numeric ? 'number' : 'string' };
    });

    const rows = rawRows.map((row, index) => {
        const attrRow: Record<string, any> = {
            id: `${layerId}::${row.featureId}`, featureId: row.featureId, layerId, layerName,
            sourceType: 'cesium', geometryType: 'Polygon', properties: row.values, rawAttributes: row.values,
            statistics: {}, geometry: null, extent: null, __index: index,
        };
        let extentResolved = false; let cachedExtent: number[] | null = null; let cachedSearch: string | undefined;
        Object.defineProperty(attrRow, 'extent', {
            enumerable: true, configurable: true,
            get() {
                if (!extentResolved) {
                    const b = computeGeometryBounds(row.feature?.geometry);
                    cachedExtent = b ? [b.minLng, b.minLat, b.maxLng, b.maxLat] : null;
                    extentResolved = true;
                }
                return cachedExtent;
            },
            set(val: number[] | null) { cachedExtent = val; extentResolved = true; },
        });
        Object.defineProperty(attrRow, 'searchText', {
            enumerable: false, configurable: true,
            get() { return (cachedSearch ??= `${row.name} ${Object.values(row.values).join(' ')}`.toLowerCase()); },
            set(val: string | undefined) { cachedSearch = val; },
        });
        return attrRow;
    });

    return {
        dataset: {
            id: `${CESIUM_ATTR_DATASET_PREFIX}${layerId}`, layerId, layerName, sourceType: 'cesium',
            geometryType: 'Polygon', metadata: { engine: 'cesium', rowCount: rows.length, truncated },
            rows, fieldConfig, statistics: {},
        },
        truncated,
        rowCount: rows.length,
    };
}

/** 创建并挂载 GPU 合批建筑 Primitive。 */
export function createExtrudedBuildingBatch({
    geojsonData, Cesium, viewer, fillColor, opacity = 1, initialField, primitiveName, presentation,
}: {
    geojsonData: any; Cesium: any; viewer: any; fillColor: string; opacity?: number;
    initialField?: string; primitiveName?: string; presentation?: StyleDocument | null;
}): BuildingBatchHandle {
    const rawViewer = unwrapImportViewer(viewer);
    const features: any[] = Array.isArray(geojsonData?.features) ? geojsonData.features : [];
    const featureIdToIndex = new Map<string, number>();
    for (let i = 0; i < features.length; i += 1) {
        const fid = String(features[i]?.id ?? `b_${i + 1}`);
        if (!featureIdToIndex.has(fid)) featureIdToIndex.set(fid, i);
    }

    const extrusionFields = detectGeoJsonExtrusionFields(geojsonData);
    const defaultField = initialField !== undefined
        ? initialField
        : (extrusionFields.find((f) => defaultHeightKeyRank(f) < DEFAULT_HEIGHT_PROPERTY_KEYS.length) || '');
    let builtField = defaultField || extrusionFields[0] || '';
    let activeField = defaultField;
    let currentColorCss = fillColor || 'rgb(110, 130, 150)';
    let currentOpacity = Math.min(1, Math.max(0, Number.isFinite(opacity) ? opacity : 1));
    let currentTerrainOffset = 0;
    let terrainActive = 0;
    let selectedFeatureIndex = -1;
    let classified = isBuildingDocumentClassified(presentation);
    // 传入专题分类或显式样式时默认保留真实颜色，避免被高度渐变着色器覆盖
    let currentMaterialMode = presentation ? 'none' : 'gradient';
    let terrainEpoch = 0;
    let disposed = false;
    let lastAppliedDoc: StyleDocument | null = presentation ?? null;

    let cachedBaseHeights: Float32Array | null = null;
    let cachedSkirtBottoms: Float32Array | null = null;
    let cachedFeatureColors: Uint8Array | null = null;
    if (classified && presentation) {
        cachedFeatureColors = computeBuildingFeatureColors(features, presentation, Cesium);
    } else if (presentation) {
        currentColorCss = resolvePresentation(presentation).symbol.fillColor || currentColorCss;
    }

    let geomData = buildExtrudedBuildingGeometryData(geojsonData, Cesium, builtField, {
        featureColors: cachedFeatureColors,
    });
    let spatialGrid: BuildingSpatialGrid | null = null;
    const ensureGrid = () => (spatialGrid ??= createBuildingSpatialGrid(geomData.bounds, geomData.featureBounds, features.length));
    const currentUniformColor = () => resolveColor(Cesium, classified ? 'rgb(255, 255, 255)' : currentColorCss, currentOpacity);

    let { primitive, boundingSphere } = buildPrimitiveFromData(
        geomData, Cesium, currentUniformColor(), activeField ? 1 : 0, terrainActive, currentTerrainOffset, selectedFeatureIndex, currentMaterialMode, primitiveName,
    );
    rawViewer?.scene?.primitives?.add?.(primitive);

    const requestRender = () => rawViewer?.scene?.requestRender?.();
    requestRender();

    const replacePrimitive = (nextData: ExtrudedBuildingGeometryData) => {
        if (disposed || rawViewer?.isDestroyed?.()) return;
        const oldPrimitive = primitive;
        const wasShown = oldPrimitive?.show !== false;
        const nameToKeep = oldPrimitive?.name || primitiveName;
        const built = buildPrimitiveFromData(
            nextData, Cesium, currentUniformColor(), activeField ? 1 : 0, terrainActive, currentTerrainOffset, selectedFeatureIndex, currentMaterialMode, nameToKeep,
        );
        primitive = built.primitive;
        boundingSphere = built.boundingSphere;
        primitive.show = wasShown;
        const primitives = rawViewer?.scene?.primitives;
        if (primitives) {
            primitives.add?.(primitive);
            if (oldPrimitive && primitives.contains?.(oldPrimitive)) primitives.remove?.(oldPrimitive);
            else if (oldPrimitive && !oldPrimitive.isDestroyed?.()) oldPrimitive.destroy?.();
        }
        requestRender();
    };

    const applyUniformColor = () => {
        const nextColor = currentUniformColor();
        const appearance = primitive?.appearance;
        if (!appearance) return;
        appearance.uniforms.u_color = nextColor;
        appearance.translucent = nextColor.alpha < 0.999;
        requestRender();
    };

    const handle: BuildingBatchHandle = {
        isBuildingBatch: true,
        get primitive() { return primitive; },
        featureCount: features.length,
        get polygonCount() { return geomData.polygonCount; },
        get extrudedCount() { return activeField ? geomData.extrudedCount : 0; },
        extrusionFields,
        get activeField() { return activeField; },
        get builtField() { return builtField; },
        get materialMode() { return currentMaterialMode; },
        get boundingSphere() { return boundingSphere; },
        get bounds() { return geomData.bounds; },

        setExtrusionField(field: string) {
            if (disposed || rawViewer?.isDestroyed?.()) return { extrudedCount: 0, rebuilt: false };
            const nextField = String(field ?? '').trim();
            if (!nextField) {
                activeField = '';
                if (primitive?.appearance?.uniforms) primitive.appearance.uniforms.u_extrudeScale = 0;
                requestRender();
                return { extrudedCount: 0, rebuilt: false };
            }
            if (nextField === builtField) {
                activeField = nextField;
                if (primitive?.appearance?.uniforms) primitive.appearance.uniforms.u_extrudeScale = 1;
                requestRender();
                return { extrudedCount: geomData.extrudedCount, rebuilt: false };
            }
            builtField = nextField;
            activeField = nextField;
            geomData = buildExtrudedBuildingGeometryData(geojsonData, Cesium, builtField, {
                baseHeights: cachedBaseHeights,
                skirtBottoms: cachedSkirtBottoms,
                featureColors: cachedFeatureColors,
            });
            spatialGrid = null;
            replacePrimitive(geomData);
            return { extrudedCount: geomData.extrudedCount, rebuilt: true };
        },

        setMaterialMode(mode: string) {
            if (disposed || rawViewer?.isDestroyed?.()) return;
            currentMaterialMode = String(mode || 'none');
            if (primitive?.appearance?.uniforms) {
                primitive.appearance.uniforms.u_materialMode = resolveBuildingMaterialModeId(currentMaterialMode);
                requestRender();
            }
        },

        setFillColor(cssColor: string, nextOpacity?: number) {
            if (disposed || rawViewer?.isDestroyed?.()) return;
            lastAppliedDoc = null;
            if (cssColor) currentColorCss = cssColor;
            if (nextOpacity !== undefined && Number.isFinite(nextOpacity)) {
                currentOpacity = Math.min(1, Math.max(0, nextOpacity));
            }
            if (currentMaterialMode === 'gradient') {
                currentMaterialMode = 'none';
                if (primitive?.appearance?.uniforms) {
                    primitive.appearance.uniforms.u_materialMode = resolveBuildingMaterialModeId('none');
                }
            }
            if (classified) {
                classified = false;
                cachedFeatureColors = null;
                applyPerFeatureColors(geomData, null);
                replacePrimitive(geomData);
                return;
            }
            applyUniformColor();
        },

        setOpacity(nextOpacity: number) {
            if (disposed || rawViewer?.isDestroyed?.() || !Number.isFinite(nextOpacity)) return;
            currentOpacity = Math.min(1, Math.max(0, nextOpacity));
            applyUniformColor();
        },

        setVisible(visible: boolean) {
            if (disposed || rawViewer?.isDestroyed?.() || !primitive) return;
            primitive.show = Boolean(visible);
            requestRender();
        },

        applyPresentation(document: StyleDocument | null | undefined, nextOpacity?: number) {
            if (disposed || rawViewer?.isDestroyed?.()) return;
            const safeOpacity = nextOpacity !== undefined && Number.isFinite(nextOpacity)
                ? Math.min(1, Math.max(0, nextOpacity))
                : currentOpacity;
            if (document && document === lastAppliedDoc && Math.abs(safeOpacity - currentOpacity) < 1e-6) {
                requestRender();
                return;
            }
            currentOpacity = safeOpacity;
            if (!document) { lastAppliedDoc = null; applyUniformColor(); return; }
            const nextClassified = isBuildingDocumentClassified(document);
            lastAppliedDoc = document;
            if (!nextClassified) {
                const resolved = resolvePresentation(document);
                currentColorCss = resolved.symbol.fillColor || currentColorCss;
                if (currentMaterialMode === 'gradient') {
                    currentMaterialMode = 'none';
                    if (primitive?.appearance?.uniforms) {
                        primitive.appearance.uniforms.u_materialMode = resolveBuildingMaterialModeId('none');
                    }
                }
                if (classified) {
                    classified = false;
                    cachedFeatureColors = null;
                    applyPerFeatureColors(geomData, null);
                    replacePrimitive(geomData);
                    return;
                }
                applyUniformColor();
                return;
            }
            classified = true;
            currentMaterialMode = 'none';
            cachedFeatureColors = computeBuildingFeatureColors(features, document, Cesium);
            applyPerFeatureColors(geomData, cachedFeatureColors);
            replacePrimitive(geomData);
        },

        setTerrainOffset(offsetMeters: number) {
            if (disposed || rawViewer?.isDestroyed?.()) return;
            const safe = Number.isFinite(offsetMeters) ? offsetMeters : 0;
            currentTerrainOffset = safe;
            if (primitive?.appearance?.uniforms) {
                primitive.appearance.uniforms.u_terrainOffset = safe;
                requestRender();
            }
        },

        async fitToTerrain(targetViewer: any, targetCesium: any): Promise<BuildingTerrainSampleResult> {
            const epoch = ++terrainEpoch;
            const res = await sampleBuildingBatchTerrain({
                viewer: targetViewer,
                Cesium: targetCesium,
                bounds: geomData.bounds,
                featureCount: features.length,
                featureCentroids: geomData.featureCentroids,
                featureBounds: geomData.featureBounds,
                isStale: () => disposed || epoch !== terrainEpoch || Boolean(targetViewer?.isDestroyed?.()),
            });
            if (res.stale || disposed || epoch !== terrainEpoch) return { ...res, stale: true };
            if (res.validCount > 0) {
                cachedBaseHeights = res.baseHeights;
                cachedSkirtBottoms = res.skirtBottoms;
                terrainActive = 1;
                currentTerrainOffset = 0;
                applyPerFeatureBaseHeights(geomData, res.baseHeights, res.skirtBottoms);
                replacePrimitive(geomData);
            }
            return res;
        },

        resetTerrain() {
            if (disposed || rawViewer?.isDestroyed?.()) return;
            terrainEpoch += 1;
            terrainActive = 0;
            currentTerrainOffset = 0;
            cachedBaseHeights = null;
            cachedSkirtBottoms = null;
            if (primitive?.appearance?.uniforms) {
                primitive.appearance.uniforms.u_terrainActive = 0;
                primitive.appearance.uniforms.u_terrainOffset = 0;
                requestRender();
            }
        },

        setSelectedFeature(featureIndex: number) {
            if (disposed || rawViewer?.isDestroyed?.()) return;
            const next = Number.isInteger(featureIndex) && featureIndex >= 0 && featureIndex < features.length ? featureIndex : -1;
            if (next === selectedFeatureIndex) return;
            selectedFeatureIndex = next;
            if (primitive?.appearance?.uniforms) {
                primitive.appearance.uniforms.u_selectedFeatureIdx = next;
                requestRender();
            }
        },

        getSelectedFeature: () => selectedFeatureIndex,

        pickAtScreenPosition(windowPosition: any, targetViewer: any, targetCesium: any) {
            if (!windowPosition || !targetViewer?.camera?.getPickRay) return null;
            const ray = targetViewer.camera.getPickRay(windowPosition);
            if (!ray) return null;
            const fallbackCartesian = targetViewer.scene?.globe?.pick?.(ray, targetViewer.scene)
                || targetViewer.camera?.pickEllipsoid?.(windowPosition, targetCesium?.Ellipsoid?.WGS84);
            return pickBuildingByRay({
                ray, geojsonData, bounds: geomData.bounds, grid: ensureGrid(),
                featureCentroids: geomData.featureCentroids,
                featureExtrudeHeights: geomData.featureExtrudeHeights,
                baseHeights: cachedBaseHeights || new Float32Array(features.length),
                skirtBottoms: cachedSkirtBottoms || new Float32Array(features.length),
                terrainActive: terrainActive > 0.5, terrainOffset: currentTerrainOffset,
                extrudeScale: activeField ? 1 : 0, Cesium: targetCesium, fallbackCartesian,
            });
        },

        getFeatureById(featureId: string) {
            const idx = featureIdToIndex.get(String(featureId));
            return idx !== undefined ? handle.getFeatureByIndex(idx) : null;
        },

        getFeatureByIndex(featureIndex: number) {
            if (!Number.isInteger(featureIndex) || featureIndex < 0 || featureIndex >= features.length) return null;
            const f = features[featureIndex];
            return {
                featureIndex,
                featureId: String(f?.id ?? `b_${featureIndex + 1}`),
                properties: f?.properties && typeof f.properties === 'object' ? f.properties : {},
                feature: f,
            };
        },

        getUniformState() {
            const u = primitive?.appearance?.uniforms || {};
            return {
                extrudeScale: Number(u.u_extrudeScale ?? 0),
                terrainOffset: Number(u.u_terrainOffset ?? 0),
                terrainActive: Number(u.u_terrainActive ?? 0),
                selectedFeatureIndex: Number(u.u_selectedFeatureIdx ?? -1),
                materialMode: currentMaterialMode,
                classified,
                color: u.u_color,
                translucent: Boolean(primitive?.appearance?.translucent),
            };
        },

        getGeoJson: () => geojsonData,
        buildAttrDataset: (layerId: string, layerName: string) => buildBuildingAttrDataset(features, layerId, layerName),
        getFeatureBoundingSphere(featureId: string) {
            const idx = featureIdToIndex.get(String(featureId));
            if (idx === undefined) return null;
            const elev = (terrainActive > 0.5 && cachedBaseHeights ? cachedBaseHeights[idx] : 0) + currentTerrainOffset;
            return computeFeatureSphere(features[idx], Cesium, elev);
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            terrainEpoch += 1;
            if (!primitive || primitive.isDestroyed?.()) return;
            const primitives = rawViewer?.scene?.primitives;
            if (primitives?.contains?.(primitive)) primitives.remove?.(primitive);
            else primitive.destroy?.();
        },
    };

    registerImportRollback(viewer, () => handle.dispose());
    return handle;
}
