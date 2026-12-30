/**
 * vectorPrimitiveBatch.ts — 大规模通用矢量图层（点/线/面/混合）GPU 合批渲染管线。
 * - 点：单一圆形符号用 PointPrimitiveCollection，定制图标/非圆原型用共享纹理 BillboardCollection。
 * - 线：GroundPolylinePrimitive（单符号 PolylineMaterialAppearance，分类 PolylineColorAppearance），回退 PolylineCollection。
 * - 面：GroundPrimitive（单符号优先 MaterialAppearance，分类 PerInstanceColorAppearance），低面量合批轮廓线。
 * - 容器：贴地图元进 scene.groundPrimitives，其余进 scene.primitives；异步贴地图元持有 acquireContinuous 租约。
 */

import { acquireContinuous } from '@cesium-domain/composables/interaction/useCesiumRenderMode';
import { isTerrainReady } from '@cesium-domain/composables/terrain/terrainReadiness';
import { sampleTerrainBatch } from '@cesium-domain/composables/terrain/terrainSampling';
import { registerImportRollback, unwrapImportViewer } from './cesiumImportResources';
import { type StyleDocument } from '@common/portrayal';
import { detectGeoJsonExtrusionFields, type BuildingBatchBounds } from './buildingBatchGeometry';
import { buildGeoJsonAttrDataset, computeFeatureBoundingSphere, computeGeoJsonBoundingSphere, extractVectorBatchInput, partitionNonOverlappingRectBatches } from './vectorBatchGeometry';
import {
    baseSym, buildPolygonHierarchy, clamp01, destroySafe, featSym, inferGeomType, isClassified,
    makeColor, makeColorAttr, resolveBillboardImage, resolveInstanceRect, toArchetype, toDegreesArray, useBillboardMode,
} from './vectorBatchHelpers';

const MAX_GROUND_CLAMP_POINTS = 1000;
const MAX_OUTLINE_POLYGONS = 5000;
const TERRAIN_LIFT_METERS = 0.5;
const TERRAIN_POINT_CHUNK = 1500;
const ASYNC_LEASE_TIMEOUT_MS = 10_000;
const HIGHLIGHT_CSS = 'rgb(255, 200, 46)';

export interface VectorBatchRenderSummary {
    points: 'point-collection' | 'billboard-collection' | 'none';
    lines: 'ground-polyline' | 'polyline-collection' | 'none';
    polygons: 'ground-primitive' | 'none';
}

export interface VectorBatchHandle {
    readonly isVectorBatch: true;
    primitive: any;
    primitivesCollection: any | null;
    groundCollection: any | null;
    readonly featureCount: number;
    readonly pointCount: number;
    readonly lineCount: number;
    readonly polygonCount: number;
    readonly extrusionFields: string[];
    readonly boundingSphere: any;
    readonly bounds: BuildingBatchBounds | null;
    readonly renderSummary: VectorBatchRenderSummary;
    setVisible: (visible: boolean) => void;
    setOpacity: (opacity: number) => void;
    applyPresentation: (document: StyleDocument, opacity?: number) => void;
    fitToTerrain: (viewer: any, Cesium: any) => Promise<number>;
    resetTerrain: (viewer: any, Cesium: any) => number;
    setSelectedFeature: (featureId: string | null) => void;
    getSelectedFeature: () => string | null;
    getFeatureById: (featureId: string) => { featureIndex: number; featureId: string; properties: Record<string, unknown>; feature: any } | null;
    getFeatureByIndex: (featureIndex: number) => { featureIndex: number; featureId: string; properties: Record<string, unknown>; feature: any } | null;
    getGeoJson: () => any;
    buildAttrDataset: (layerId: string, layerName: string) => { dataset: any; truncated: boolean; rowCount: number };
    getFeatureBoundingSphere: (featureId: string) => any | null;
    dispose: () => void;
}

/** 创建并挂载大规模通用矢量 GPU 合批渲染句柄。 */
export function createVectorPrimitiveBatch({ id, fileName, geojsonData, Cesium, viewer, presentation, opacity = 1 }: {
    id: string; fileName?: string; geojsonData: any; Cesium: any; viewer: any; presentation?: StyleDocument | null; opacity?: number;
}): VectorBatchHandle {
    const rawViewer = unwrapImportViewer(viewer);
    const input = extractVectorBatchInput(geojsonData);
    const features: any[] = Array.isArray(geojsonData?.features) ? geojsonData.features : [];
    const extrusionFields = input.polygonCount > 0 ? detectGeoJsonExtrusionFields(geojsonData) : [];
    const boundingSphere = computeGeoJsonBoundingSphere(input.bounds, Cesium);
    const scene = rawViewer?.scene;
    const primaryGeomType = inferGeomType(input.pointCount, input.lineCount, input.polygonCount);

    let currentDoc: StyleDocument | null = presentation ?? null;
    let lastAppliedDoc: StyleDocument | null = presentation ?? null;
    let currentOpacity = clamp01(opacity);
    let visible = true;
    let disposed = false;
    let terrainEpoch = 0;
    let terrainFitted = false;
    let selectedFeatureId: string | null = null;
    let highlightPrim: any | null = null;
    const savedPointStyles = new Map<number, { pixelSize: number; outlineColor: any; outlineWidth: number }>();
    const savedBillboardScales = new Map<number, number>();
    const savedLineStyles = new Map<number, { width: number; color: any }>();
    const featureIdToIndex = new Map<string, number>();
    for (let i = 0; i < features.length; i += 1) {
        const fid = String(features[i]?.id ?? `f_${i + 1}`);
        if (!featureIdToIndex.has(fid)) featureIdToIndex.set(fid, i);
    }
    const makePickToken = (featureId: string, featureIndex: number, geometryType: string) => ({
        __cesiumVectorBatchPick: true, layerId: id, layerName: fileName || id, featureId, featureIndex, geometryType,
    });

    const pendingAsync = new Set<any>();
    let releaseLease: (() => void) | null = null;
    let detachPostRender: (() => void) | null = null;
    let safetyTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanupAsyncWatch = () => {
        if (safetyTimer !== null) { clearTimeout(safetyTimer); safetyTimer = null; }
        if (detachPostRender) { detachPostRender(); detachPostRender = null; }
        if (releaseLease) { releaseLease(); releaseLease = null; }
        pendingAsync.clear();
    };
    const pruneAsync = () => {
        for (const p of pendingAsync) if (!p || p.ready === true || p.isDestroyed?.()) pendingAsync.delete(p);
        if (!pendingAsync.size) cleanupAsyncWatch();
    };
    const trackAsync = (p: any) => {
        if (disposed || !p || p.ready === true || p.isDestroyed?.()) return;
        const isNew = !pendingAsync.has(p);
        pendingAsync.add(p);
        if (!releaseLease) releaseLease = acquireContinuous(rawViewer, `vector-batch-init:${id}`);
        if (!detachPostRender && typeof scene?.postRender?.addEventListener === 'function') {
            const remove = scene.postRender.addEventListener(pruneAsync);
            detachPostRender = () => { if (typeof remove === 'function') remove(); else scene?.postRender?.removeEventListener?.(pruneAsync); };
        }
        if (isNew || safetyTimer === null) {
            if (safetyTimer !== null) clearTimeout(safetyTimer);
            safetyTimer = setTimeout(cleanupAsyncWatch, ASYNC_LEASE_TIMEOUT_MS);
            if (typeof safetyTimer === 'object' && typeof (safetyTimer as any).unref === 'function') (safetyTimer as any).unref();
        }
    };

    const hasColClass = typeof Cesium.PrimitiveCollection === 'function';
    let primitivesCollection: any | null = null;
    let groundCollection: any | null = null;
    const directPrimitives: any[] = [];
    const directGround: any[] = [];
    const tagMeta = (obj: any) => { if (obj) { obj.name = id; obj._batchBoundingSphere = boundingSphere; } return obj; };

    const ensureCol = (kind: 'primitives' | 'ground'): any | null => {
        const target = kind === 'ground' ? (scene?.groundPrimitives || scene?.primitives) : scene?.primitives;
        if (!hasColClass) return target || null;
        if (kind === 'primitives') {
            if (!primitivesCollection) { primitivesCollection = tagMeta(new Cesium.PrimitiveCollection()); primitivesCollection.show = visible; scene?.primitives?.add?.(primitivesCollection); }
            return primitivesCollection;
        }
        if (!groundCollection) { groundCollection = tagMeta(new Cesium.PrimitiveCollection()); groundCollection.show = visible; target?.add?.(groundCollection); }
        return groundCollection;
    };
    const addChild = (kind: 'primitives' | 'ground', child: any) => {
        if (!child) return;
        child.show = visible;
        ensureCol(kind)?.add?.(child);
        if (!hasColClass) (kind === 'ground' ? directGround : directPrimitives).push(child);
    };
    const removeChild = (kind: 'primitives' | 'ground', child: any) => {
        if (!child) return;
        const col = kind === 'ground' ? (hasColClass ? groundCollection : (scene?.groundPrimitives || scene?.primitives)) : (hasColClass ? primitivesCollection : scene?.primitives);
        if (col?.contains?.(child)) col.remove?.(child); else destroySafe(child);
        if (!hasColClass) {
            const list = kind === 'ground' ? directGround : directPrimitives;
            const idx = list.indexOf(child);
            if (idx >= 0) list.splice(idx, 1);
        }
        pendingAsync.delete(child);
    };

    const requestRender = () => scene?.requestRender?.();
    const renderSummary: VectorBatchRenderSummary = { points: 'none', lines: 'none', polygons: 'none' };

    let pointContainer: any | null = null;
    let pointItems: any[] = [];
    let pointMode: 'point-collection' | 'billboard-collection' | 'none' = 'none';
    let lastBillboardKey = '';
    const pointHeights = new Float64Array(input.points.items.length);
    for (let i = 0; i < input.points.items.length; i += 1) pointHeights[i] = input.points.coords[i * 3 + 2];

    let lineObj: any | null = null; let lineMode: 'ground-polyline' | 'polyline-collection' | 'none' = 'none';
    let lineSingleMaterial = false; let lineBuiltWidth = -1; let lineBuiltClassified = false; let polylineItems: any[] = [];
    let polyObjs: any[] = []; let polyKind: 'ground' | 'primitives' = 'ground'; let polySingleMaterial = false; let polyBuiltClassified = false;
    let outlineObj: any | null = null; let outlineSingleMaterial = false; let outlineBuiltWidth = -1;

    const hasGroundPolyline = typeof Cesium.GroundPolylinePrimitive === 'function'
        && typeof Cesium.GroundPolylineGeometry === 'function' && typeof Cesium.GeometryInstance === 'function';
    const hasPolylineMaterial = typeof Cesium.PolylineMaterialAppearance === 'function' && typeof Cesium.Material?.fromType === 'function';
    const hasGroundPoly = typeof Cesium.GroundPrimitive === 'function'
        && typeof Cesium.PolygonGeometry === 'function' && typeof Cesium.GeometryInstance === 'function';
    const supportsPolyMaterials = hasGroundPoly && typeof Cesium.Material?.fromType === 'function'
        && typeof Cesium.MaterialAppearance === 'function'
        && (typeof Cesium.GroundPrimitive.supportsMaterials !== 'function' || Cesium.GroundPrimitive.supportsMaterials(scene));

    const makeGroundLinePrim = (instances: any[], useMat: boolean, strokeColor: any) => {
        const appearance = useMat
            ? new Cesium.PolylineMaterialAppearance({ material: Cesium.Material.fromType('Color', { color: strokeColor }) })
            : (typeof Cesium.PolylineColorAppearance === 'function' ? new Cesium.PolylineColorAppearance() : undefined);
        const prim = new Cesium.GroundPolylinePrimitive({ geometryInstances: instances, appearance, asynchronous: true });
        addChild('ground', prim);
        trackAsync(prim);
        return prim;
    };

    const pointClampRef = () => (
        !terrainFitted && input.points.items.length <= MAX_GROUND_CLAMP_POINTS && isTerrainReady(rawViewer, Cesium)
            ? Cesium.HeightReference?.CLAMP_TO_GROUND : Cesium.HeightReference?.NONE
    );

    const buildPoints = (doc: StyleDocument | null) => {
        if (!input.points.items.length) return;
        const base = baseSym(doc);
        const wantBillboard = useBillboardMode(Cesium, base);
        const nextMode = wantBillboard ? 'billboard-collection' : 'point-collection';
        const classified = isClassified(doc);
        const clampRef = pointClampRef();

        if (!wantBillboard) {
            if (pointMode === 'point-collection' && pointContainer) {
                for (let i = 0; i < input.points.items.length; i += 1) {
                    const p = pointItems[i];
                    if (!p) continue;
                    const sym = classified ? featSym(doc, input.points.items[i].featureId, input.points.items[i].properties) : base;
                    p.pixelSize = Math.max(4, (sym.pointRadius || 6) * 2);
                    p.color = makeColor(Cesium, sym.fillColor, sym.fillOpacity * currentOpacity);
                    p.outlineColor = makeColor(Cesium, sym.strokeColor, sym.strokeOpacity * currentOpacity);
                    p.outlineWidth = Math.max(0, sym.strokeWidth ?? 1);
                }
                return;
            }
            if (pointContainer) removeChild('primitives', pointContainer);
            pointContainer = new Cesium.PointPrimitiveCollection();
            pointItems = input.points.items.map((item, i) => {
                const sym = classified ? featSym(doc, item.featureId, item.properties) : base;
                const ci = item.coordIndex * 3;
                const opts: Record<string, any> = {
                    id: makePickToken(item.featureId, item.featureIndex, 'Point'),
                    position: Cesium.Cartesian3.fromDegrees(input.points.coords[ci], input.points.coords[ci + 1], pointHeights[i]),
                    pixelSize: Math.max(4, (sym.pointRadius || 6) * 2),
                    color: makeColor(Cesium, sym.fillColor, sym.fillOpacity * currentOpacity),
                    outlineColor: makeColor(Cesium, sym.strokeColor, sym.strokeOpacity * currentOpacity),
                    outlineWidth: Math.max(0, sym.strokeWidth ?? 1),
                    disableDepthTestDistance: Number.POSITIVE_INFINITY,
                };
                if (clampRef !== undefined) opts.heightReference = clampRef;
                return pointContainer.add(opts);
            });
            addChild('primitives', pointContainer);
            pointMode = nextMode; renderSummary.points = nextMode; lastBillboardKey = '';
            return;
        }

        const archetype = toArchetype(base.pointArchetype);
        const sizePx = Math.max(14, Math.round(base.iconSize || (base.pointRadius || 6) * 2));
        const bKey = `${base.iconUrl}|${archetype}|${base.fillColor}|${base.strokeColor}|${base.strokeWidth}|${sizePx}|${base.pointEmblem ?? 'none'}`;
        if (pointMode === 'billboard-collection' && pointContainer && lastBillboardKey === bKey && !classified) {
            const tint = makeColor(Cesium, 'rgb(255, 255, 255)', base.fillOpacity * currentOpacity);
            for (const b of pointItems) if (b) b.color = tint;
            return;
        }
        if (pointContainer) removeChild('primitives', pointContainer);
        pointContainer = new Cesium.BillboardCollection({ scene });
        const forgedCache = new Map<string, string>();
        const baseImage = classified ? '' : resolveBillboardImage(Cesium, base, forgedCache);
        pointItems = input.points.items.map((item, i) => {
            const sym = classified ? featSym(doc, item.featureId, item.properties) : base;
            const symArch = classified ? toArchetype(sym.pointArchetype) : archetype;
            const vOrigin = symArch === 'pin' ? Cesium.VerticalOrigin?.BOTTOM : Cesium.VerticalOrigin?.CENTER;
            const ci = item.coordIndex * 3;
            const useIconTint = classified && Boolean(sym.iconUrl);
            const opts: Record<string, any> = {
                id: makePickToken(item.featureId, item.featureIndex, 'Point'),
                position: Cesium.Cartesian3.fromDegrees(input.points.coords[ci], input.points.coords[ci + 1], pointHeights[i]),
                image: classified ? resolveBillboardImage(Cesium, sym, forgedCache) : baseImage,
                color: makeColor(Cesium, useIconTint ? sym.fillColor : 'rgb(255, 255, 255)', sym.fillOpacity * currentOpacity),
                disableDepthTestDistance: Number.POSITIVE_INFINITY,
            };
            if (vOrigin !== undefined) opts.verticalOrigin = vOrigin;
            if (clampRef !== undefined) opts.heightReference = clampRef;
            return pointContainer.add(opts);
        });
        addChild('primitives', pointContainer);
        pointMode = nextMode; renderSummary.points = nextMode; lastBillboardKey = bKey;
    };

    const buildLines = (doc: StyleDocument | null) => {
        if (!input.lines.length) return;
        const base = baseSym(doc);
        const classified = isClassified(doc);
        const width = Math.max(1, base.strokeWidth || 2);
        const strokeColor = makeColor(Cesium, base.strokeColor, base.strokeOpacity * currentOpacity);

        if (hasGroundPolyline) {
            if (lineObj && lineMode === 'ground-polyline' && lineSingleMaterial && !classified && lineBuiltWidth === width) {
                lineObj.appearance.material.uniforms.color = strokeColor;
                return;
            }
            if (lineObj) removeChild(lineMode === 'ground-polyline' ? 'ground' : 'primitives', lineObj);
            const useMat = !classified && hasPolylineMaterial;
            const instances = input.lines.map((line) => {
                const sym = classified ? featSym(doc, line.featureId, line.properties) : base;
                const attrs = !useMat ? makeColorAttr(Cesium, sym.strokeColor, sym.strokeOpacity * currentOpacity) : undefined;
                return new Cesium.GeometryInstance({
                    id: makePickToken(line.featureId, line.featureIndex, 'LineString'),
                    geometry: new Cesium.GroundPolylineGeometry({ positions: toDegreesArray(Cesium, line.positions), width }),
                    ...(attrs ? { attributes: attrs } : {}),
                });
            });
            lineObj = tagMeta(makeGroundLinePrim(instances, useMat, strokeColor));
            lineMode = 'ground-polyline'; lineSingleMaterial = useMat; lineBuiltWidth = width; lineBuiltClassified = classified;
            renderSummary.lines = 'ground-polyline';
            return;
        }
        if (typeof Cesium.PolylineCollection !== 'function') return;
        if (lineObj && lineMode === 'polyline-collection' && lineBuiltWidth === width && lineBuiltClassified === classified) {
            polylineItems.forEach((pl, i) => {
                const sym = classified ? featSym(doc, input.lines[i].featureId, input.lines[i].properties) : base;
                const col = makeColor(Cesium, sym.strokeColor, sym.strokeOpacity * currentOpacity);
                if (pl?.material?.uniforms) pl.material.uniforms.color = col; else if (pl) pl.color = col;
            });
            return;
        }
        if (lineObj) removeChild('primitives', lineObj);
        lineObj = new Cesium.PolylineCollection();
        polylineItems = input.lines.map((line) => {
            const sym = classified ? featSym(doc, line.featureId, line.properties) : base;
            const col = makeColor(Cesium, sym.strokeColor, sym.strokeOpacity * currentOpacity);
            const opts: Record<string, any> = {
                id: makePickToken(line.featureId, line.featureIndex, 'LineString'),
                positions: toDegreesArray(Cesium, line.positions, true),
                width,
            };
            if (typeof Cesium.Material?.fromType === 'function') opts.material = Cesium.Material.fromType('Color', { color: col });
            else opts.color = col;
            return lineObj.add(opts);
        });
        addChild('primitives', lineObj);
        lineMode = 'polyline-collection'; lineSingleMaterial = false; lineBuiltWidth = width; lineBuiltClassified = classified;
        renderSummary.lines = 'polyline-collection';
    };

    const buildOutlines = (doc: StyleDocument | null, rebuiltPolys = false) => {
        if (!input.polygons.length || input.polygons.length > MAX_OUTLINE_POLYGONS || !hasGroundPolyline) {
            if (outlineObj) { removeChild('ground', outlineObj); outlineObj = null; }
            return;
        }
        const base = baseSym(doc);
        const classified = isClassified(doc);
        const width = Math.max(0, base.strokeWidth || 0);
        const strokeAlpha = clamp01(base.strokeOpacity * currentOpacity);
        if (width <= 0 || strokeAlpha <= 0) {
            if (outlineObj) { removeChild('ground', outlineObj); outlineObj = null; }
            return;
        }
        const strokeColor = makeColor(Cesium, base.strokeColor, strokeAlpha);
        if (outlineObj && outlineSingleMaterial && !classified && outlineBuiltWidth === width) {
            outlineObj.appearance.material.uniforms.color = strokeColor;
            if (rebuiltPolys) groundCollection?.raiseToTop?.(outlineObj);
            return;
        }
        if (outlineObj) removeChild('ground', outlineObj);
        const useMat = !classified && hasPolylineMaterial;
        const instances: any[] = [];
        for (const poly of input.polygons) {
            const sym = classified ? featSym(doc, poly.featureId, poly.properties) : base;
            const attrs = !useMat ? makeColorAttr(Cesium, sym.strokeColor, sym.strokeOpacity * currentOpacity) : undefined;
            for (const ring of [poly.outer, ...poly.holes]) {
                instances.push(new Cesium.GeometryInstance({
                    id: makePickToken(poly.featureId, poly.featureIndex, 'Polygon'),
                    geometry: new Cesium.GroundPolylineGeometry({ positions: toDegreesArray(Cesium, ring), width, loop: true }),
                    ...(attrs ? { attributes: attrs } : {}),
                }));
            }
        }
        outlineObj = makeGroundLinePrim(instances, useMat, strokeColor);
        outlineSingleMaterial = useMat; outlineBuiltWidth = width;
    };

    const buildPolygons = (doc: StyleDocument | null) => {
        if (!input.polygons.length) return;
        const base = baseSym(doc);
        const classified = isClassified(doc);
        const fillColor = makeColor(Cesium, base.fillColor, base.fillOpacity * currentOpacity);
        if (hasGroundPoly && polyObjs.length > 0 && polyKind === 'ground' && polySingleMaterial && !classified && !polyBuiltClassified) {
            for (const p of polyObjs) {
                if (p?.appearance?.material?.uniforms) p.appearance.material.uniforms.color = fillColor;
            }
            buildOutlines(doc);
            return;
        }
        if (polyObjs.length) {
            for (const p of polyObjs) removeChild(polyKind, p);
            polyObjs = [];
        }
        const canPoly = (hasGroundPoly || typeof Cesium.Primitive === 'function')
            && typeof Cesium.PolygonGeometry === 'function' && typeof Cesium.GeometryInstance === 'function';
        if (!canPoly) return;
        const useMat = hasGroundPoly && !classified && supportsPolyMaterials;
        const entries = input.polygons.map((poly) => {
            const sym = classified ? featSym(doc, poly.featureId, poly.properties) : base;
            const geometry = new Cesium.PolygonGeometry({ polygonHierarchy: buildPolygonHierarchy(Cesium, poly.outer, poly.holes) });
            const attrs = !useMat ? makeColorAttr(Cesium, sym.fillColor, sym.fillOpacity * currentOpacity) : undefined;
            const item = new Cesium.GeometryInstance({ id: makePickToken(poly.featureId, poly.featureIndex, 'Polygon'), geometry, ...(attrs ? { attributes: attrs } : {}) });
            return { item, rect: resolveInstanceRect(geometry, poly.outer) };
        });
        const makeAppearance = () => (useMat
            ? new Cesium.MaterialAppearance({ material: Cesium.Material.fromType('Color', { color: fillColor }), flat: true, translucent: true })
            : (typeof Cesium.PerInstanceColorAppearance === 'function' ? new Cesium.PerInstanceColorAppearance({ flat: true, translucent: true }) : undefined));
        if (hasGroundPoly) {
            // 按不重叠外接矩形分批创建独立 GroundPrimitive，避免 ShadowVolume 仅按矩形裁剪导致邻居串色。
            const instanceBatches = partitionNonOverlappingRectBatches(entries, 1e-6);
            for (const batchInstances of instanceBatches) {
                const prim = tagMeta(new Cesium.GroundPrimitive({ geometryInstances: batchInstances, appearance: makeAppearance(), asynchronous: true }));
                addChild('ground', prim);
                trackAsync(prim);
                polyObjs.push(prim);
            }
            polyKind = 'ground'; renderSummary.polygons = 'ground-primitive';
        } else {
            const prim = tagMeta(new Cesium.Primitive({ geometryInstances: entries.map((e) => e.item), appearance: makeAppearance(), asynchronous: false }));
            addChild('primitives', prim);
            polyObjs.push(prim);
            polyKind = 'primitives'; renderSummary.polygons = 'none';
        }
        polySingleMaterial = useMat; polyBuiltClassified = classified;
        buildOutlines(doc, true);
    };

    const clearHighlight = () => {
        for (const [i, st] of savedPointStyles) { const p = pointItems[i]; if (p) { p.pixelSize = st.pixelSize; p.outlineColor = st.outlineColor; p.outlineWidth = st.outlineWidth; } }
        savedPointStyles.clear();
        for (const [i, scale] of savedBillboardScales) { const b = pointItems[i]; if (b) b.scale = scale; }
        savedBillboardScales.clear();
        for (const [i, st] of savedLineStyles) { const pl = polylineItems[i]; if (pl) { pl.width = st.width; if (pl.material?.uniforms) pl.material.uniforms.color = st.color; else pl.color = st.color; } }
        savedLineStyles.clear();
        if (highlightPrim) { removeChild('ground', highlightPrim); highlightPrim = null; }
    };

    const applyHighlight = (fid: string | null) => {
        clearHighlight();
        if (!fid) return;
        const hiColor = makeColor(Cesium, HIGHLIGHT_CSS, 0.95);
        for (let i = 0; i < input.points.items.length; i += 1) {
            if (input.points.items[i].featureId !== fid) continue;
            const item = pointItems[i];
            if (!item) continue;
            if (pointMode === 'point-collection') {
                savedPointStyles.set(i, { pixelSize: item.pixelSize, outlineColor: item.outlineColor, outlineWidth: item.outlineWidth });
                item.pixelSize = (item.pixelSize || 8) + 4;
                item.outlineColor = hiColor;
                item.outlineWidth = Math.max(2.5, (item.outlineWidth || 0) + 1.5);
            } else if (pointMode === 'billboard-collection') {
                savedBillboardScales.set(i, item.scale ?? 1);
                item.scale = (item.scale ?? 1) * 1.35;
            }
        }
        if (lineMode === 'polyline-collection') {
            for (let i = 0; i < input.lines.length; i += 1) {
                if (input.lines[i].featureId !== fid) continue;
                const pl = polylineItems[i];
                if (!pl) continue;
                savedLineStyles.set(i, { width: pl.width, color: pl.material?.uniforms?.color ?? pl.color });
                pl.width = (pl.width || 2) + 2;
                if (pl.material?.uniforms) pl.material.uniforms.color = hiColor;
                else pl.color = hiColor;
            }
        }
        const hiPolys = input.polygons.filter((p) => p.featureId === fid);
        if (hiPolys.length && hasGroundPoly && supportsPolyMaterials) {
            const instances = hiPolys.map((poly) => new Cesium.GeometryInstance({ geometry: new Cesium.PolygonGeometry({ polygonHierarchy: buildPolygonHierarchy(Cesium, poly.outer, poly.holes) }) }));
            highlightPrim = new Cesium.GroundPrimitive({ geometryInstances: instances, appearance: new Cesium.MaterialAppearance({ material: Cesium.Material.fromType('Color', { color: makeColor(Cesium, HIGHLIGHT_CSS, 0.55) }), flat: true, translucent: true }), asynchronous: true });
            addChild('ground', highlightPrim); trackAsync(highlightPrim); return;
        }
        const hiLines = lineMode === 'ground-polyline' ? input.lines.filter((l) => l.featureId === fid) : [];
        if (hiLines.length && hasGroundPolyline && hasPolylineMaterial) {
            const instances = hiLines.map((line) => new Cesium.GeometryInstance({ geometry: new Cesium.GroundPolylineGeometry({ positions: toDegreesArray(Cesium, line.positions), width: Math.max(4, (baseSym(currentDoc).strokeWidth || 2) + 3) }) }));
            highlightPrim = makeGroundLinePrim(instances, true, hiColor);
        }
    };

    const isDead = () => disposed || Boolean(rawViewer?.isDestroyed?.());
    const rebuildAll = (doc: StyleDocument | null) => {
        if (isDead()) return;
        clearHighlight(); buildPoints(doc); buildLines(doc); buildPolygons(doc);
        if (selectedFeatureId) applyHighlight(selectedFeatureId);
        requestRender();
    };
    rebuildAll(currentDoc);

    const setPointElevation = (heights: number[]): number => {
        let updated = 0;
        for (let i = 0; i < input.points.items.length; i += 1) {
            const p = pointItems[i];
            if (!p) continue;
            const ci = input.points.items[i].coordIndex * 3;
            pointHeights[i] = heights[i];
            p.position = Cesium.Cartesian3.fromDegrees(input.points.coords[ci], input.points.coords[ci + 1], heights[i]);
            if (Cesium.HeightReference?.NONE !== undefined) p.heightReference = Cesium.HeightReference.NONE;
            updated += 1;
        }
        return updated;
    };

    const mainPrimitive = tagMeta(groundCollection || primitivesCollection || directGround[0] || directPrimitives[0] || null);
    const getFeatureByIndex = (idx: number) => {
        if (!Number.isInteger(idx) || idx < 0 || idx >= features.length) return null;
        const f = features[idx];
        return {
            featureIndex: idx,
            featureId: String(f?.id ?? `f_${idx + 1}`),
            properties: f?.properties && typeof f.properties === 'object' ? f.properties : {},
            feature: f,
        };
    };
    const handle: VectorBatchHandle = {
        isVectorBatch: true,
        primitive: mainPrimitive,
        primitivesCollection: hasColClass ? primitivesCollection : (directPrimitives[0] ?? null),
        groundCollection: hasColClass ? groundCollection : (directGround[0] ?? null),
        featureCount: input.featureCount, pointCount: input.pointCount, lineCount: input.lineCount, polygonCount: input.polygonCount,
        extrusionFields, boundingSphere, bounds: input.bounds, renderSummary,
        setVisible(nextVisible: boolean) {
            if (isDead()) return;
            visible = Boolean(nextVisible);
            if (primitivesCollection) primitivesCollection.show = visible;
            if (groundCollection) groundCollection.show = visible;
            for (const p of directPrimitives) p.show = visible;
            for (const p of directGround) p.show = visible;
            requestRender();
        },
        setOpacity(nextOpacity: number) {
            if (isDead() || !Number.isFinite(nextOpacity)) return;
            currentOpacity = clamp01(nextOpacity);
            const restoreHighlight = Boolean(selectedFeatureId);
            if (restoreHighlight) clearHighlight();
            const base = baseSym(currentDoc);
            const classified = isClassified(currentDoc);
            if (pointContainer) {
                if (pointMode === 'billboard-collection') {
                    pointItems.forEach((b, i) => {
                        if (!b) return;
                        const sym = classified ? featSym(currentDoc, input.points.items[i].featureId, input.points.items[i].properties) : base;
                        const tintCss = (classified && sym.iconUrl) ? sym.fillColor : 'rgb(255, 255, 255)';
                        b.color = makeColor(Cesium, tintCss, sym.fillOpacity * currentOpacity);
                    });
                } else buildPoints(currentDoc);
            }
            if (lineObj) {
                if (lineSingleMaterial && !classified) lineObj.appearance.material.uniforms.color = makeColor(Cesium, base.strokeColor, base.strokeOpacity * currentOpacity);
                else buildLines(currentDoc);
            }
            if (polyObjs.length) {
                if (polySingleMaterial && !classified) {
                    const nextFill = makeColor(Cesium, base.fillColor, base.fillOpacity * currentOpacity);
                    for (const p of polyObjs) if (p?.appearance?.material?.uniforms) p.appearance.material.uniforms.color = nextFill;
                } else buildPolygons(currentDoc);
            }
            if (outlineObj && outlineSingleMaterial && !classified && outlineBuiltWidth === Math.max(0, base.strokeWidth || 0)) {
                outlineObj.appearance.material.uniforms.color = makeColor(Cesium, base.strokeColor, base.strokeOpacity * currentOpacity);
            } else if (outlineObj) buildOutlines(currentDoc);
            if (restoreHighlight) applyHighlight(selectedFeatureId);
            requestRender();
        },
        applyPresentation(document: StyleDocument, nextOpacity?: number) {
            if (isDead()) return;
            const safeOpacity = nextOpacity !== undefined && Number.isFinite(nextOpacity) ? clamp01(nextOpacity) : currentOpacity;
            if (document === lastAppliedDoc && Math.abs(safeOpacity - currentOpacity) < 1e-6) { requestRender(); return; }
            currentDoc = document; lastAppliedDoc = document; currentOpacity = safeOpacity;
            rebuildAll(currentDoc);
        },
        async fitToTerrain(targetViewer: any, targetCesium: any) {
            if (isDead() || targetViewer?.isDestroyed?.()) return 0;
            if (!input.points.items.length) return input.lineCount + input.polygonCount;
            const epoch = ++terrainEpoch;
            const len = input.points.items.length;
            const minValid = Math.max(1, Math.ceil(len * 0.3));
            const sampled: Array<number | null> = new Array(len).fill(null);
            const valid: number[] = [];
            const canSample = Boolean(targetViewer?.terrainProvider && (typeof targetCesium?.sampleTerrainMostDetailed === 'function' || typeof targetCesium?.sampleTerrain === 'function'));
            if (canSample) {
                for (let start = 0; start < len; start += TERRAIN_POINT_CHUNK) {
                    if (isDead() || epoch !== terrainEpoch || targetViewer?.isDestroyed?.()) return 0;
                    const end = Math.min(len, start + TERRAIN_POINT_CHUNK);
                    const chunk = [];
                    for (let i = start; i < end; i += 1) {
                        const ci = input.points.items[i].coordIndex * 3;
                        chunk.push(targetCesium.Cartographic.fromDegrees(input.points.coords[ci], input.points.coords[ci + 1], 0));
                    }
                    const res = await sampleTerrainBatch(targetViewer, targetCesium, chunk);
                    if (isDead() || epoch !== terrainEpoch || targetViewer?.isDestroyed?.()) return 0;
                    if (Array.isArray(res) && res.length === chunk.length) {
                        for (let i = 0; i < res.length; i += 1) {
                            const h = Number(res[i]?.height);
                            if (Number.isFinite(h)) { sampled[start + i] = h; valid.push(h); }
                        }
                    }
                    if (end < len) await new Promise((r) => setTimeout(r, 0));
                }
            }
            if (valid.length < minValid) {
                sampled.fill(null); valid.length = 0;
                const globe = targetViewer?.scene?.globe;
                for (let i = 0; i < len; i += 1) {
                    const ci = input.points.items[i].coordIndex * 3;
                    const h = typeof globe?.getHeight === 'function' && typeof targetCesium?.Cartographic?.fromDegrees === 'function'
                        ? globe.getHeight(targetCesium.Cartographic.fromDegrees(input.points.coords[ci], input.points.coords[ci + 1]))
                        : undefined;
                    if (typeof h === 'number' && Number.isFinite(h)) { sampled[i] = h; valid.push(h); }
                }
            }
            if (isDead() || epoch !== terrainEpoch || targetViewer?.isDestroyed?.()) return 0;
            if (!valid.length) return 0;
            valid.sort((a, b) => a - b);
            const fallback = valid[Math.floor(valid.length / 2)];
            terrainFitted = true;
            const count = setPointElevation(sampled.map((h) => (h !== null ? h : fallback) + TERRAIN_LIFT_METERS));
            requestRender();
            return count;
        },
        resetTerrain() {
            if (isDead()) return 0;
            terrainEpoch += 1;
            terrainFitted = false;
            if (!input.points.items.length) return 0;
            const count = setPointElevation(input.points.items.map((item) => input.points.coords[item.coordIndex * 3 + 2]));
            requestRender();
            return count;
        },
        setSelectedFeature(featureId: string | null) {
            if (isDead()) return;
            const next = featureId ? String(featureId) : null;
            if (next === selectedFeatureId) return;
            selectedFeatureId = next;
            applyHighlight(next);
            requestRender();
        },
        getSelectedFeature: () => selectedFeatureId,
        getFeatureById(featureId: string) {
            const idx = featureIdToIndex.get(String(featureId));
            return idx !== undefined ? getFeatureByIndex(idx) : null;
        },
        getFeatureByIndex,
        getGeoJson() { return geojsonData; },
        buildAttrDataset(layerId: string, layerName: string) {
            return buildGeoJsonAttrDataset(features, layerId, layerName || fileName || id, primaryGeomType);
        },
        getFeatureBoundingSphere(featureId: string) {
            const idx = featureIdToIndex.get(String(featureId));
            return idx !== undefined ? computeFeatureBoundingSphere(features[idx], Cesium) : null;
        },
        dispose() {
            if (disposed) return;
            disposed = true; terrainEpoch += 1; clearHighlight(); cleanupAsyncWatch();
            const removeFrom = (col: any, item: any) => { if (item) { if (col?.contains?.(item)) col.remove?.(item); else destroySafe(item); } };
            if (hasColClass) { removeFrom(scene?.primitives, primitivesCollection); removeFrom(scene?.groundPrimitives || scene?.primitives, groundCollection); }
            else {
                for (const p of directPrimitives) removeFrom(scene?.primitives, p);
                for (const p of directGround) removeFrom(scene?.groundPrimitives || scene?.primitives, p);
                directPrimitives.length = 0; directGround.length = 0;
            }
        },
    };
    registerImportRollback(viewer, () => handle.dispose());
    return handle;
}
