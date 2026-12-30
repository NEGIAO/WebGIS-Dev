/**
 * buildingBatchTerrain.ts — 大规模合批建筑平原 + 丘陵真地形逐栋采样引擎。
 *
 * 采样策略（统一走项目唯一网关 `sampleTerrainBatch`）：
 * - featureCount <= 6000：分批（每批 1500，批间 yield + isStale 作废）逐栋采样质心；
 *   跨度 > 35m 的大建筑补采 4 角取最低高程，避免陡坡悬空漏脚。
 * - featureCount > 6000：自适应 DEM 网格（边长 9..65，最多 4225 点）分批采样 +
 *   空洞邻域均值填补 + 双线性插值每栋质心与四角最低高程。
 * - 离线/单测回退链：sampleTerrainBatch 不可用或返回 null 时，依次回退逐栋
 *   `globe.getHeight` 与中心+四角 5 点中位数。
 */

import { sampleTerrainBatch } from '../terrain/terrainSampling';
import {
    EARTH_DEG_TO_RAD,
    METERS_PER_DEG_LAT,
    type BuildingBatchBounds,
} from './buildingBatchGeometry';

export const BUILDING_PER_FEATURE_SAMPLE_LIMIT = 6000;
export const BUILDING_TERRAIN_CHUNK_SIZE = 1500;
export const BUILDING_LARGE_SPAN_METERS = 35;
export const BUILDING_SKIRT_BASE_METERS = 5;
export const BUILDING_SKIRT_MAX_METERS = 30;
export const BUILDING_GRID_MAX_SIDE = 65;

const BUILDING_GRID_MIN_SIDE = 9;
const BUILDING_GRID_STEP_METERS = 25;
const MAX_PER_FEATURE_SAMPLE_POINTS = 12_000;

export type BuildingTerrainSampleMode = 'per-building' | 'grid' | 'globe-fallback' | 'median-fallback' | 'none';

export interface BuildingTerrainSampleResult {
    stale: boolean;
    baseHeights: Float32Array;
    skirtBottoms: Float32Array;
    sampledCount: number;
    validCount: number;
    mode: BuildingTerrainSampleMode;
    minHeight: number;
    maxHeight: number;
    medianHeight: number;
}

export interface SampleBuildingBatchTerrainParams {
    viewer: any;
    Cesium: any;
    bounds: BuildingBatchBounds | null;
    featureCount: number;
    featureCentroids: Float64Array;
    featureBounds: Float64Array;
    isStale?: () => boolean;
}

function yieldTick(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

function computeSkirtBottom(centroidH: number, minCornerH: number): number {
    return Math.max(
        centroidH - BUILDING_SKIRT_MAX_METERS,
        Math.min(centroidH, minCornerH) - BUILDING_SKIRT_BASE_METERS,
    );
}

function computeMedian(values: number[]): number {
    if (!values.length) return 0;
    const sorted = values.slice().sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
}

function summarizeHeights(baseHeights: Float32Array, featureBounds: Float64Array): {
    minHeight: number;
    maxHeight: number;
    medianHeight: number;
} {
    const valid: number[] = [];
    let minHeight = Infinity;
    let maxHeight = -Infinity;
    for (let fi = 0; fi < baseHeights.length; fi += 1) {
        if (!Number.isFinite(featureBounds[fi * 4])) continue;
        const h = baseHeights[fi];
        if (!Number.isFinite(h)) continue;
        valid.push(h);
        if (h < minHeight) minHeight = h;
        if (h > maxHeight) maxHeight = h;
    }
    if (!valid.length) return { minHeight: 0, maxHeight: 0, medianHeight: 0 };
    return { minHeight, maxHeight, medianHeight: computeMedian(valid) };
}

function makeEmptyResult(featureCount: number, stale: boolean, mode: BuildingTerrainSampleMode = 'none'): BuildingTerrainSampleResult {
    return {
        stale,
        baseHeights: new Float32Array(featureCount),
        skirtBottoms: new Float32Array(featureCount),
        sampledCount: 0,
        validCount: 0,
        mode,
        minHeight: 0,
        maxHeight: 0,
        medianHeight: 0,
    };
}

function makeCarto(Cesium: any, lng: number, lat: number): any {
    if (typeof Cesium?.Cartographic?.fromDegrees === 'function') {
        return Cesium.Cartographic.fromDegrees(lng, lat, 0);
    }
    return { longitude: lng * EARTH_DEG_TO_RAD, latitude: lat * EARTH_DEG_TO_RAD, height: 0 };
}

async function sampleCartosChunked(
    viewer: any,
    Cesium: any,
    cartos: any[],
    isStale: () => boolean,
): Promise<{ stale: boolean; heights: Float64Array | null; validCount: number }> {
    const heights = new Float64Array(cartos.length).fill(Number.NaN);
    let validCount = 0;
    let anyBatchSucceeded = false;

    for (let start = 0; start < cartos.length; start += BUILDING_TERRAIN_CHUNK_SIZE) {
        if (isStale()) return { stale: true, heights: null, validCount: 0 };
        const end = Math.min(cartos.length, start + BUILDING_TERRAIN_CHUNK_SIZE);
        const chunk = cartos.slice(start, end);
        const res = await sampleTerrainBatch(viewer, Cesium, chunk);
        if (isStale()) return { stale: true, heights: null, validCount: 0 };
        if (Array.isArray(res) && res.length === chunk.length) {
            anyBatchSucceeded = true;
            for (let i = 0; i < res.length; i += 1) {
                const h = Number(res[i]?.height);
                if (Number.isFinite(h)) {
                    heights[start + i] = h;
                    validCount += 1;
                }
            }
        }
        if (end < cartos.length) await yieldTick();
    }

    if (!anyBatchSucceeded) return { stale: false, heights: null, validCount: 0 };
    return { stale: false, heights, validCount };
}

function fillGridHoles(grid: Float32Array, mask: Uint8Array, rows: number, cols: number, fallback: number): void {
    for (let pass = 0; pass < 3; pass += 1) {
        let changed = false;
        for (let r = 0; r < rows; r += 1) {
            for (let c = 0; c < cols; c += 1) {
                const idx = r * cols + c;
                if (mask[idx]) continue;
                let sum = 0;
                let count = 0;
                for (let dr = -1; dr <= 1; dr += 1) {
                    const nr = r + dr;
                    if (nr < 0 || nr >= rows) continue;
                    for (let dc = -1; dc <= 1; dc += 1) {
                        const nc = c + dc;
                        if ((!dr && !dc) || nc < 0 || nc >= cols) continue;
                        const ni = nr * cols + nc;
                        if (!mask[ni]) continue;
                        sum += grid[ni];
                        count += 1;
                    }
                }
                if (count >= 2) {
                    grid[idx] = sum / count;
                    mask[idx] = 1;
                    changed = true;
                }
            }
        }
        if (!changed) break;
    }
    for (let i = 0; i < grid.length; i += 1) {
        if (!mask[i]) grid[i] = fallback;
    }
}

function sampleGridBilinear(
    grid: Float32Array,
    rows: number,
    cols: number,
    bounds: BuildingBatchBounds,
    lng: number,
    lat: number,
): number {
    const spanLng = Math.max(1e-9, bounds.maxLng - bounds.minLng);
    const spanLat = Math.max(1e-9, bounds.maxLat - bounds.minLat);
    const u = Math.min(1, Math.max(0, (lng - bounds.minLng) / spanLng)) * (cols - 1);
    const v = Math.min(1, Math.max(0, (lat - bounds.minLat) / spanLat)) * (rows - 1);
    const c0 = Math.floor(u);
    const r0 = Math.floor(v);
    const c1 = Math.min(cols - 1, c0 + 1);
    const r1 = Math.min(rows - 1, r0 + 1);
    const tx = u - c0;
    const ty = v - r0;
    const h00 = grid[r0 * cols + c0];
    const h10 = grid[r0 * cols + c1];
    const h01 = grid[r1 * cols + c0];
    const h11 = grid[r1 * cols + c1];
    return (h00 * (1 - tx) + h10 * tx) * (1 - ty) + (h01 * (1 - tx) + h11 * tx) * ty;
}

function fallbackWithGlobe(
    viewer: any,
    Cesium: any,
    bounds: BuildingBatchBounds | null,
    featureCount: number,
    featureCentroids: Float64Array,
    featureBounds: Float64Array,
): BuildingTerrainSampleResult {
    const globe = viewer?.scene?.globe;
    if (typeof globe?.getHeight !== 'function' || typeof Cesium?.Cartographic?.fromDegrees !== 'function') {
        return makeEmptyResult(featureCount, false, 'none');
    }

    const baseHeights = new Float32Array(featureCount);
    const skirtBottoms = new Float32Array(featureCount);
    const perValid: number[] = [];
    const raw = new Float64Array(featureCount).fill(Number.NaN);

    for (let fi = 0; fi < featureCount; fi += 1) {
        const lng = featureCentroids[fi * 2];
        const lat = featureCentroids[fi * 2 + 1];
        if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
        try {
            const h = globe.getHeight(Cesium.Cartographic.fromDegrees(lng, lat));
            if (typeof h === 'number' && Number.isFinite(h)) {
                raw[fi] = h;
                perValid.push(h);
            }
        } catch { /* ignore */ }
    }

    if (perValid.length > 0) {
        const med = computeMedian(perValid);
        for (let fi = 0; fi < featureCount; fi += 1) {
            const h = Number.isFinite(raw[fi]) ? raw[fi] : med;
            baseHeights[fi] = h;
            skirtBottoms[fi] = computeSkirtBottom(h, h);
        }
        return {
            stale: false,
            baseHeights,
            skirtBottoms,
            sampledCount: featureCount,
            validCount: perValid.length,
            mode: 'globe-fallback',
            ...summarizeHeights(baseHeights, featureBounds),
        };
    }

    if (!bounds) return makeEmptyResult(featureCount, false, 'none');
    const cLng = (bounds.minLng + bounds.maxLng) * 0.5;
    const cLat = (bounds.minLat + bounds.maxLat) * 0.5;
    const pts: Array<[number, number]> = [
        [cLng, cLat],
        [bounds.minLng, bounds.minLat],
        [bounds.maxLng, bounds.minLat],
        [bounds.minLng, bounds.maxLat],
        [bounds.maxLng, bounds.maxLat],
    ];
    const samples: number[] = [];
    for (const [lng, lat] of pts) {
        try {
            const h = globe.getHeight(Cesium.Cartographic.fromDegrees(lng, lat));
            if (typeof h === 'number' && Number.isFinite(h)) samples.push(h);
        } catch { /* ignore */ }
    }
    if (!samples.length) return makeEmptyResult(featureCount, false, 'none');
    const med = computeMedian(samples);
    for (let fi = 0; fi < featureCount; fi += 1) {
        baseHeights[fi] = med;
        skirtBottoms[fi] = computeSkirtBottom(med, med);
    }
    return {
        stale: false,
        baseHeights,
        skirtBottoms,
        sampledCount: pts.length,
        validCount: samples.length,
        mode: 'median-fallback',
        minHeight: med,
        maxHeight: med,
        medianHeight: med,
    };
}

/** 采样大规模合批建筑的逐栋地形高程与陡坡裙边底边。 */
export async function sampleBuildingBatchTerrain({
    viewer,
    Cesium,
    bounds,
    featureCount,
    featureCentroids,
    featureBounds,
    isStale = () => false,
}: SampleBuildingBatchTerrainParams): Promise<BuildingTerrainSampleResult> {
    if (!featureCount || featureCount <= 0) return makeEmptyResult(0, false, 'none');
    if (isStale()) return makeEmptyResult(featureCount, true, 'none');

    const canSampleTerrain = Boolean(
        viewer?.terrainProvider
        && (typeof Cesium?.sampleTerrainMostDetailed === 'function' || typeof Cesium?.sampleTerrain === 'function'),
    );

    if (canSampleTerrain) {
        if (featureCount <= BUILDING_PER_FEATURE_SAMPLE_LIMIT) {
            const cartos: any[] = [];
            const centroidIdx = new Int32Array(featureCount).fill(-1);
            const cornerIdx = new Int32Array(featureCount).fill(-1);

            for (let fi = 0; fi < featureCount; fi += 1) {
                const lng = featureCentroids[fi * 2];
                const lat = featureCentroids[fi * 2 + 1];
                if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
                centroidIdx[fi] = cartos.length;
                cartos.push(makeCarto(Cesium, lng, lat));
            }
            for (let fi = 0; fi < featureCount; fi += 1) {
                if (centroidIdx[fi] < 0) continue;
                const bi = fi * 4;
                const minLng = featureBounds[bi];
                const minLat = featureBounds[bi + 1];
                const maxLng = featureBounds[bi + 2];
                const maxLat = featureBounds[bi + 3];
                const midLat = (minLat + maxLat) * 0.5;
                const spanX = (maxLng - minLng) * METERS_PER_DEG_LAT * Math.cos(midLat * EARTH_DEG_TO_RAD);
                const spanY = (maxLat - minLat) * METERS_PER_DEG_LAT;
                if (Math.max(spanX, spanY) > BUILDING_LARGE_SPAN_METERS && cartos.length + 4 <= MAX_PER_FEATURE_SAMPLE_POINTS) {
                    cornerIdx[fi] = cartos.length;
                    cartos.push(
                        makeCarto(Cesium, minLng, minLat),
                        makeCarto(Cesium, maxLng, minLat),
                        makeCarto(Cesium, minLng, maxLat),
                        makeCarto(Cesium, maxLng, maxLat),
                    );
                }
            }

            if (cartos.length > 0) {
                const res = await sampleCartosChunked(viewer, Cesium, cartos, isStale);
                if (res.stale) return makeEmptyResult(featureCount, true, 'per-building');
                if (res.heights && res.validCount >= Math.max(1, Math.ceil(cartos.length * 0.3))) {
                    const validVals: number[] = [];
                    for (let i = 0; i < res.heights.length; i += 1) {
                        if (Number.isFinite(res.heights[i])) validVals.push(res.heights[i]);
                    }
                    const fallback = computeMedian(validVals);
                    const baseHeights = new Float32Array(featureCount);
                    const skirtBottoms = new Float32Array(featureCount);
                    for (let fi = 0; fi < featureCount; fi += 1) {
                        const ci = centroidIdx[fi];
                        const cH = ci >= 0 && Number.isFinite(res.heights[ci]) ? res.heights[ci] : fallback;
                        let minCornerH = cH;
                        const ki = cornerIdx[fi];
                        if (ki >= 0) {
                            for (let k = 0; k < 4; k += 1) {
                                const ch = res.heights[ki + k];
                                if (Number.isFinite(ch) && ch < minCornerH) minCornerH = ch;
                            }
                        }
                        baseHeights[fi] = cH;
                        skirtBottoms[fi] = computeSkirtBottom(cH, minCornerH);
                    }
                    return {
                        stale: false,
                        baseHeights,
                        skirtBottoms,
                        sampledCount: cartos.length,
                        validCount: res.validCount,
                        mode: 'per-building',
                        ...summarizeHeights(baseHeights, featureBounds),
                    };
                }
            }
        } else if (bounds) {
            const midLat = (bounds.minLat + bounds.maxLat) * 0.5;
            const spanE = (bounds.maxLng - bounds.minLng) * METERS_PER_DEG_LAT * Math.max(0.01, Math.cos(midLat * EARTH_DEG_TO_RAD));
            const spanN = (bounds.maxLat - bounds.minLat) * METERS_PER_DEG_LAT;
            const cols = Math.min(BUILDING_GRID_MAX_SIDE, Math.max(BUILDING_GRID_MIN_SIDE, Math.ceil(spanE / BUILDING_GRID_STEP_METERS) + 1));
            const rows = Math.min(BUILDING_GRID_MAX_SIDE, Math.max(BUILDING_GRID_MIN_SIDE, Math.ceil(spanN / BUILDING_GRID_STEP_METERS) + 1));
            const cartos: any[] = [];
            for (let r = 0; r < rows; r += 1) {
                const lat = bounds.minLat + (bounds.maxLat - bounds.minLat) * (r / (rows - 1));
                for (let c = 0; c < cols; c += 1) {
                    const lng = bounds.minLng + (bounds.maxLng - bounds.minLng) * (c / (cols - 1));
                    cartos.push(makeCarto(Cesium, lng, lat));
                }
            }
            const res = await sampleCartosChunked(viewer, Cesium, cartos, isStale);
            if (res.stale) return makeEmptyResult(featureCount, true, 'grid');
            if (res.heights && res.validCount >= Math.max(1, Math.ceil(cartos.length * 0.3))) {
                const grid = new Float32Array(rows * cols);
                const mask = new Uint8Array(rows * cols);
                const validVals: number[] = [];
                for (let i = 0; i < res.heights.length; i += 1) {
                    if (Number.isFinite(res.heights[i])) {
                        grid[i] = res.heights[i];
                        mask[i] = 1;
                        validVals.push(res.heights[i]);
                    }
                }
                const fallback = computeMedian(validVals);
                fillGridHoles(grid, mask, rows, cols, fallback);

                const baseHeights = new Float32Array(featureCount);
                const skirtBottoms = new Float32Array(featureCount);
                for (let fi = 0; fi < featureCount; fi += 1) {
                    const lng = featureCentroids[fi * 2];
                    const lat = featureCentroids[fi * 2 + 1];
                    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
                    const cH = sampleGridBilinear(grid, rows, cols, bounds, lng, lat);
                    const bi = fi * 4;
                    const minCornerH = Math.min(
                        cH,
                        sampleGridBilinear(grid, rows, cols, bounds, featureBounds[bi], featureBounds[bi + 1]),
                        sampleGridBilinear(grid, rows, cols, bounds, featureBounds[bi + 2], featureBounds[bi + 1]),
                        sampleGridBilinear(grid, rows, cols, bounds, featureBounds[bi], featureBounds[bi + 3]),
                        sampleGridBilinear(grid, rows, cols, bounds, featureBounds[bi + 2], featureBounds[bi + 3]),
                    );
                    baseHeights[fi] = cH;
                    skirtBottoms[fi] = computeSkirtBottom(cH, minCornerH);
                }
                return {
                    stale: false,
                    baseHeights,
                    skirtBottoms,
                    sampledCount: cartos.length,
                    validCount: res.validCount,
                    mode: 'grid',
                    ...summarizeHeights(baseHeights, featureBounds),
                };
            }
        }
    }

    if (isStale()) return makeEmptyResult(featureCount, true, 'none');
    return fallbackWithGlobe(viewer, Cesium, bounds, featureCount, featureCentroids, featureBounds);
}
