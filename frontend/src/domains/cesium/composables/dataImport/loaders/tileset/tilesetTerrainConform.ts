/**
 * 功能名称：3D Tiles 逐顶点地形贴合（贴地 3.0）
 * 仅依赖公开 API：`Cesium3DTileset.customShader`、`Cesium.CustomShader`、`Cesium.TextureUniform`。
 * 只适用于底部近似平坦的建筑类模型（需先经 `isConformEligible` 判断）。
 */

import { sampleTerrainBatch } from '../../../terrain/terrainSampling';
import { applyStableTilesetDisplay } from '../../../resourceBudget';

export const DEFAULT_CONFORM_GRID_SIZE = 33;
export const MIN_CONFORM_GRID_SIZE = 17;
export const MAX_CONFORM_GRID_SIZE = 193;
export const MAX_CONFORM_POINTS = 16641;
export const TARGET_CONFORM_SPACING = 50;
export const TARGET_DETAIL_SPACING = 20;
export const MAX_DETAIL_POINTS = 9409;
export const MAX_CONFORM_SPAN = 40000;
export const MIN_CONFORM_COVERAGE = 0.7;
export const MAX_CONFORM_DELTA = 1200;
const TERRAIN_SAMPLE_CHUNK_SIZE = 1500;

export interface TerrainConformGrid {
    size: number;
    cols: number;
    rows: number;
    /** 行主序完整位移量（米）：terrain - baseH（row 沿北、col 沿东） */
    deltas: Float32Array;
    /** 扣除 baselineOffset 后的残差位移量（米），上传至着色器纹理 */
    residualDeltas: Float32Array;
    /** 刚性基线抬升（米）：由 modelMatrix 承担 */
    baselineOffset: number;
    validCount: number;
    coverage: number;
    halfSpanX: number;
    halfSpanY: number;
    originLon: number;
    originLat: number;
    minDelta: number;
    maxDelta: number;
    maxAbsDelta: number;
    spacingX: number;
    spacingY: number;
    spacing: number;
    baseH: number;
    detailOffsetX?: number;
    detailOffsetY?: number;
}

export interface TightConformBounds {
    originLon: number;
    originLat: number;
    center: any;
    halfSpanX: number;
    halfSpanY: number;
}

export interface TerrainConformState {
    grid: TerrainConformGrid;
    detailGrid?: TerrainConformGrid | null;
    baselineOffset: number;
    fixedToEnu: any;
    shader: any;
    /** 解除瓦片包围盒扩展与 tileLoad 监听的清理回调 */
    cleanupBounds?: () => void;
}

/** tileset → 当前生效的贴合状态。WeakMap 保证图层删除后随对象一起回收。 */
const conformStates = new WeakMap<object, TerrainConformState>();

/**
 * 判断数据形态是否适合逐顶点贴合。
 *
 * 判据是「数据自身底部是否近似一个平面」：把整幅数据的底部采样高度取极差，
 * 极差远小于地形起伏时，才说明数据是「同一高度的一层建筑」，逐顶点位移
 * 等价于把它按地形起伏摆放。倾斜摄影/连续地表的底部采样极差通常与地形同量级，
 * 此时必须放弃（会破坏真实几何）。
 *
 * @param baseHeights 数据底部采样高度（米）
 * @param terrainRelief 地形高差跨度（米）
 * @returns 是否可用逐顶点贴合
 */
export function isConformEligible(baseHeights: number[], terrainRelief: number) {
    const heights = (Array.isArray(baseHeights) ? baseHeights : [])
        .map(Number)
        .filter((v) => Number.isFinite(v));
    if (heights.length < 2) return false;
    const relief = Number(terrainRelief);
    if (!Number.isFinite(relief) || relief <= 0) return false;
    let min = Infinity;
    let max = -Infinity;
    for (const h of heights) {
        if (h < min) min = h;
        if (h > max) max = h;
    }
    const dataRelief = max - min;
    // 数据底部自身高差必须明显小于地形高差；同时给一个绝对上限，
    // 防止「地形高差 800m、数据高差 300m」这种半连续数据被误判。
    return dataRelief <= Math.max(8, Math.min(30, relief * 0.1));
}

/** 计算紧贴采样足迹（或根 boundingVolume）的 ENU 矩形包络并重居中。 */
export function computeTightConformBounds({
    Cesium, tileset, samples = [], rootJson = null,
}: {
    Cesium: any;
    tileset: any;
    samples?: Array<{ lonRad?: number; latRad?: number; footprint?: { west: number; south: number; east: number; north: number } }>;
    rootJson?: any;
}): TightConformBounds | null {
    const rawCenter = tileset?.boundingSphere?.center;
    const fallbackCarto = Cesium?.Cartographic && rawCenter ? Cesium.Cartographic.fromCartesian(rawCenter) : null;
    if (!fallbackCarto) return null;

    const initOrigin = Cesium.Cartesian3.fromRadians(fallbackCarto.longitude, fallbackCarto.latitude, 0.0);
    const initEnuToFixed = Cesium.Transforms.eastNorthUpToFixedFrame(initOrigin);
    const initFixedToEnu = Cesium.Matrix4.inverse(initEnuToFixed, new Cesium.Matrix4());
    const tmpEnu = new Cesium.Cartesian3();
    let minE = Infinity, maxE = -Infinity, minN = Infinity, maxN = -Infinity;
    const extendPoint = (world: any) => {
        Cesium.Matrix4.multiplyByPoint(initFixedToEnu, world, tmpEnu);
        if (!Number.isFinite(tmpEnu.x) || !Number.isFinite(tmpEnu.y)) return;
        if (tmpEnu.x < minE) minE = tmpEnu.x;
        if (tmpEnu.x > maxE) maxE = tmpEnu.x;
        if (tmpEnu.y < minN) minN = tmpEnu.y;
        if (tmpEnu.y > maxN) maxN = tmpEnu.y;
    };
    const extendLonLat = (lonRad: number, latRad: number) => {
        if (Number.isFinite(lonRad) && Number.isFinite(latRad)) extendPoint(Cesium.Cartesian3.fromRadians(lonRad, latRad, 0.0));
    };

    for (const s of samples || []) {
        const fp = s?.footprint;
        if (fp && [fp.west, fp.south, fp.east, fp.north].every(Number.isFinite)) {
            extendLonLat(fp.west, fp.south); extendLonLat(fp.east, fp.south);
            extendLonLat(fp.west, fp.north); extendLonLat(fp.east, fp.north);
        } else if (Number.isFinite(Number(s?.lonRad)) && Number.isFinite(Number(s?.latRad))) {
            extendLonLat(Number(s.lonRad), Number(s.latRad));
        }
    }

    if (!Number.isFinite(maxE - minE) || maxE - minE < 10 || maxN - minN < 10) {
        minE = Infinity; maxE = -Infinity; minN = Infinity; maxN = -Infinity;
        const bv = rootJson?.root?.boundingVolume;
        if (Array.isArray(bv?.region) && bv.region.length >= 6) {
            const r = bv.region.map(Number);
            if (r.slice(0, 4).every(Number.isFinite)) {
                extendLonLat(r[0], r[1]); extendLonLat(r[2], r[1]);
                extendLonLat(r[0], r[3]); extendLonLat(r[2], r[3]);
            }
        } else if (Array.isArray(bv?.box) && bv.box.length >= 12) {
            const b = bv.box.map(Number);
            if (b.every(Number.isFinite)) {
                const t = Array.isArray(rootJson?.root?.transform) && rootJson.root.transform.length === 16
                    ? Cesium.Matrix4.fromColumnMajorArray(rootJson.root.transform) : Cesium.Matrix4.IDENTITY;
                const corner = new Cesium.Cartesian3(), world = new Cesium.Cartesian3();
                for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
                    corner.x = b[0] + sx * b[3] + sy * b[6] + sz * b[9];
                    corner.y = b[1] + sx * b[4] + sy * b[7] + sz * b[10];
                    corner.z = b[2] + sx * b[5] + sy * b[8] + sz * b[11];
                    extendPoint(Cesium.Matrix4.multiplyByPoint(t, corner, world));
                }
            }
        }
    }

    const spanX = maxE - minE, spanY = maxN - minN;
    if (!Number.isFinite(spanX) || !Number.isFinite(spanY) || spanX < 10 || spanY < 10) {
        const r = Math.max(50, Number(tileset?.boundingSphere?.radius) || 0);
        return { originLon: fallbackCarto.longitude, originLat: fallbackCarto.latitude, center: initOrigin, halfSpanX: r, halfSpanY: r };
    }
    const midWorld = Cesium.Matrix4.multiplyByPoint(
        initEnuToFixed, new Cesium.Cartesian3((minE + maxE) * 0.5, (minN + maxN) * 0.5, 0), new Cesium.Cartesian3(),
    );
    const midCarto = Cesium.Cartographic.fromCartesian(midWorld) || fallbackCarto;
    const pad = Math.min(250, Math.max(30, Math.max(spanX, spanY) * 0.02));
    return {
        originLon: midCarto.longitude, originLat: midCarto.latitude,
        center: Cesium.Cartesian3.fromRadians(midCarto.longitude, midCarto.latitude, 0.0),
        halfSpanX: Math.max(50, spanX * 0.5 + pad),
        halfSpanY: Math.max(50, spanY * 0.5 + pad),
    };
}

/**
 * 按矩形长宽比计算各向异性网格行列数（先按总点数缩放，再钳位单轴上限）。
 */
export function resolveConformGridDimensions(
    halfSpanX: number,
    halfSpanY: number,
    options: { size?: number; targetSpacing?: number; maxPoints?: number } = {},
): { cols: number; rows: number } {
    if (options.size !== undefined && Number.isFinite(Number(options.size))) {
        const n = Math.max(5, Math.min(MAX_CONFORM_GRID_SIZE, Math.round(Number(options.size))));
        return { cols: n, rows: n };
    }
    const spacing = Math.max(1, Number(options.targetSpacing) || TARGET_CONFORM_SPACING);
    const maxPts = Math.max(25, Math.round(Number(options.maxPoints) || MAX_CONFORM_POINTS));
    let cols = Math.max(MIN_CONFORM_GRID_SIZE, Math.ceil((halfSpanX * 2) / spacing) + 1);
    let rows = Math.max(MIN_CONFORM_GRID_SIZE, Math.ceil((halfSpanY * 2) / spacing) + 1);
    if (cols * rows > maxPts) {
        const scale = Math.sqrt(maxPts / (cols * rows));
        cols = Math.max(MIN_CONFORM_GRID_SIZE, Math.floor(cols * scale));
        rows = Math.max(MIN_CONFORM_GRID_SIZE, Math.floor(rows * scale));
    }
    cols = Math.min(MAX_CONFORM_GRID_SIZE, cols);
    rows = Math.min(MAX_CONFORM_GRID_SIZE, rows);
    while (cols * rows > maxPts && (cols > MIN_CONFORM_GRID_SIZE || rows > MIN_CONFORM_GRID_SIZE)) {
        if (cols >= rows && cols > MIN_CONFORM_GRID_SIZE) cols--;
        else if (rows > MIN_CONFORM_GRID_SIZE) rows--;
    }
    return { cols, rows };
}

function computeMedianValid(values: Float32Array, validMask: Uint8Array): number {
    const valid: number[] = [];
    for (let i = 0; i < values.length; i++) {
        if (validMask[i]) valid.push(values[i]);
    }
    if (!valid.length) return 0;
    valid.sort((a, b) => a - b);
    const mid = (valid.length - 1) * 0.5;
    const lo = Math.floor(mid);
    const hi = Math.ceil(mid);
    return valid[lo] + (valid[hi] - valid[lo]) * (mid - lo);
}

export async function buildTerrainConformGrid({
    viewer, Cesium, center, radius, baseH, size,
    halfSpanX: optHalfSpanX, halfSpanY: optHalfSpanY,
    originLon: optOriginLon, originLat: optOriginLat,
    targetSpacing = TARGET_CONFORM_SPACING, maxPoints = MAX_CONFORM_POINTS, forcedBaselineOffset,
}: {
    viewer: any; Cesium: any; center: any; radius: number; baseH: number; size?: number;
    halfSpanX?: number; halfSpanY?: number; originLon?: number; originLat?: number;
    targetSpacing?: number; maxPoints?: number; forcedBaselineOffset?: number;
}): Promise<TerrainConformGrid | null> {
    if (!viewer?.terrainProvider || !Cesium?.Cartographic || !center) return null;
    if (viewer.terrainProvider.constructor === Cesium.EllipsoidTerrainProvider) return null;

    const fallbackHalfSpan = Math.max(50, Math.min(MAX_CONFORM_SPAN / 2, Number(radius) || 0));
    const clampSpan = (v: number | undefined) => Number.isFinite(Number(v))
        ? Math.max(50, Math.min(MAX_CONFORM_SPAN / 2, Number(v))) : fallbackHalfSpan;
    const halfSpanX = clampSpan(optHalfSpanX), halfSpanY = clampSpan(optHalfSpanY);
    const base = Number(baseH);
    if (!Number.isFinite(base)) return null;

    let originLon = Number(optOriginLon), originLat = Number(optOriginLat);
    if (!Number.isFinite(originLon) || !Number.isFinite(originLat)) {
        const carto = Cesium.Cartographic.fromCartesian(center);
        if (!carto) return null;
        originLon = carto.longitude; originLat = carto.latitude;
    }

    const { cols, rows } = resolveConformGridDimensions(halfSpanX, halfSpanY, { size, targetSpacing, maxPoints });
    const enuToFixed = Cesium.Transforms.eastNorthUpToFixedFrame(Cesium.Cartesian3.fromRadians(originLon, originLat, 0.0));
    const denomX = Math.max(1, cols - 1), denomY = Math.max(1, rows - 1);
    const positions: any[] = [];
    for (let row = 0; row < rows; row++) {
        const north = ((row / denomY) - 0.5) * halfSpanY * 2;
        for (let col = 0; col < cols; col++) {
            const east = ((col / denomX) - 0.5) * halfSpanX * 2;
            positions.push(Cesium.Cartographic.fromCartesian(
                Cesium.Matrix4.multiplyByPoint(enuToFixed, new Cesium.Cartesian3(east, north, 0), new Cesium.Cartesian3()),
            ));
        }
    }

    const results: any[] = [];
    for (let start = 0; start < positions.length; start += TERRAIN_SAMPLE_CHUNK_SIZE) {
        const chunk = positions.slice(start, start + TERRAIN_SAMPLE_CHUNK_SIZE);
        const chunkResults = await sampleTerrainBatch(viewer, Cesium, chunk);
        if (!Array.isArray(chunkResults) || chunkResults.length !== chunk.length) return null;
        for (let i = 0; i < chunkResults.length; i++) results.push(chunkResults[i]);
    }
    if (results.length !== positions.length) return null;

    const deltas = new Float32Array(rows * cols);
    const validMask = new Uint8Array(rows * cols);
    let validCount = 0, minDelta = Infinity, maxDelta = -Infinity;
    for (let i = 0; i < results.length; i++) {
        const h = Number(results[i]?.height);
        if (!Number.isFinite(h)) continue;
        validCount++; validMask[i] = 1;
        const delta = Math.max(-MAX_CONFORM_DELTA, Math.min(MAX_CONFORM_DELTA, h - base));
        deltas[i] = delta;
        if (delta < minDelta) minDelta = delta;
        if (delta > maxDelta) maxDelta = delta;
    }
    const coverage = validCount / positions.length;
    if (coverage < MIN_CONFORM_COVERAGE || !Number.isFinite(minDelta)) return null;

    fillHoles(deltas, validMask, cols, rows);
    const baselineOffset = Number.isFinite(Number(forcedBaselineOffset))
        ? Number(forcedBaselineOffset)
        : computeMedianValid(deltas, validMask);
    const residualDeltas = new Float32Array(deltas.length);
    let maxAbsDelta = 0;
    for (let i = 0; i < deltas.length; i++) {
        if (!validMask[i]) deltas[i] = baselineOffset;
        residualDeltas[i] = deltas[i] - baselineOffset;
        const abs = Math.abs(deltas[i]);
        if (abs > maxAbsDelta) maxAbsDelta = abs;
    }
    const spacingX = (halfSpanX * 2) / denomX, spacingY = (halfSpanY * 2) / denomY;
    return {
        size: Math.max(cols, rows), cols, rows, deltas, residualDeltas, baselineOffset,
        validCount, coverage, halfSpanX, halfSpanY, originLon, originLat,
        minDelta, maxDelta, maxAbsDelta, spacingX, spacingY, spacing: Math.max(spacingX, spacingY), baseH: base,
    };
}

/** 构建视野局部高密子网格（与全局网格共享 baselineOffset，边缘平滑融合）。 */
export async function buildDetailConformGrid({
    viewer, Cesium, globalGrid, region, baseH,
}: {
    viewer: any; Cesium: any; globalGrid: TerrainConformGrid;
    region: { west: number; south: number; east: number; north: number }; baseH: number;
}): Promise<TerrainConformGrid | null> {
    if (!globalGrid || !region || !Cesium?.Cartographic || globalGrid.spacing <= TARGET_DETAIL_SPACING * 1.25) return null;
    const wRad = Cesium.Math.toRadians(Number(region.west)), eRad = Cesium.Math.toRadians(Number(region.east));
    const sRad = Cesium.Math.toRadians(Number(region.south)), nRad = Cesium.Math.toRadians(Number(region.north));
    if (![wRad, eRad, sRad, nRad].every(Number.isFinite) || sRad > nRad) return null;

    const globalEnuToFixed = Cesium.Transforms.eastNorthUpToFixedFrame(
        Cesium.Cartesian3.fromRadians(globalGrid.originLon, globalGrid.originLat, 0.0),
    );
    const globalFixedToEnu = Cesium.Matrix4.inverse(globalEnuToFixed, new Cesium.Matrix4());
    const tmp = new Cesium.Cartesian3();
    let minE = Infinity, maxE = -Infinity, minN = Infinity, maxN = -Infinity;
    for (const lat of [sRad, nRad]) for (const lon of [wRad, eRad]) {
        Cesium.Matrix4.multiplyByPoint(globalFixedToEnu, Cesium.Cartesian3.fromRadians(lon, lat, 0.0), tmp);
        if (!Number.isFinite(tmp.x) || !Number.isFinite(tmp.y)) continue;
        if (tmp.x < minE) minE = tmp.x;
        if (tmp.x > maxE) maxE = tmp.x;
        if (tmp.y < minN) minN = tmp.y;
        if (tmp.y > maxN) maxN = tmp.y;
    }
    if (!Number.isFinite(maxE - minE) || !Number.isFinite(maxN - minN)) return null;

    const marginX = (maxE - minE) * 0.1, marginY = (maxN - minN) * 0.1;
    const cMinE = Math.max(-globalGrid.halfSpanX, minE - marginX), cMaxE = Math.min(globalGrid.halfSpanX, maxE + marginX);
    const cMinN = Math.max(-globalGrid.halfSpanY, minN - marginY), cMaxN = Math.min(globalGrid.halfSpanY, maxN + marginY);
    if (cMaxE - cMinE < 50 || cMaxN - cMinN < 50) return null;
    const halfSpanX = (cMaxE - cMinE) * 0.5, halfSpanY = (cMaxN - cMinN) * 0.5;
    if (halfSpanX >= globalGrid.halfSpanX * 0.85 && halfSpanY >= globalGrid.halfSpanY * 0.85) return null;

    const detailOffsetX = (cMinE + cMaxE) * 0.5, detailOffsetY = (cMinN + cMaxN) * 0.5;
    const detailCarto = Cesium.Cartographic.fromCartesian(
        Cesium.Matrix4.multiplyByPoint(globalEnuToFixed, new Cesium.Cartesian3(detailOffsetX, detailOffsetY, 0.0), new Cesium.Cartesian3()),
    );
    if (!detailCarto) return null;
    const detailGrid = await buildTerrainConformGrid({
        viewer, Cesium,
        center: Cesium.Cartesian3.fromRadians(detailCarto.longitude, detailCarto.latitude, 0.0),
        radius: Math.max(halfSpanX, halfSpanY), halfSpanX, halfSpanY,
        originLon: detailCarto.longitude, originLat: detailCarto.latitude,
        targetSpacing: TARGET_DETAIL_SPACING, maxPoints: MAX_DETAIL_POINTS,
        forcedBaselineOffset: globalGrid.baselineOffset, baseH,
    });
    if (!detailGrid) return null;
    detailGrid.detailOffsetX = detailOffsetX; detailGrid.detailOffsetY = detailOffsetY;
    return detailGrid;
}

/**
 * 用邻域均值补齐采样失败点（支持矩形 cols × rows，双缓冲避免光栅序污染，含边缘点）。
 * 只有 `validMask === 0` 的点会被改写，合法的高程（含真实 0 位移）不受影响。
 */
function fillHoles(deltas: Float32Array, validMask: Uint8Array, cols: number, rows: number) {
    for (let pass = 0; pass < 2; pass++) {
        const nextDeltas = new Float32Array(deltas);
        const nextValid = new Uint8Array(validMask);
        let changed = false;
        for (let row = 0; row < rows; row++) {
            const isBorderRow = row === 0 || row === rows - 1;
            const rMin = Math.max(0, row - 1);
            const rMax = Math.min(rows - 1, row + 1);
            for (let col = 0; col < cols; col++) {
                const idx = row * cols + col;
                if (validMask[idx]) continue;
                const isBorder = isBorderRow || col === 0 || col === cols - 1;
                const cMin = Math.max(0, col - 1);
                const cMax = Math.min(cols - 1, col + 1);
                let sum = 0;
                let count = 0;
                for (let nr = rMin; nr <= rMax; nr++) {
                    for (let nc = cMin; nc <= cMax; nc++) {
                        if (nr === row && nc === col) continue;
                        const nIdx = nr * cols + nc;
                        if (!validMask[nIdx]) continue;
                        sum += deltas[nIdx];
                        count++;
                    }
                }
                const minNeighbors = isBorder ? 2 : 3;
                if (count >= minNeighbors) {
                    nextDeltas[idx] = sum / count;
                    nextValid[idx] = 1;
                    changed = true;
                }
            }
        }
        if (!changed) break;
        deltas.set(nextDeltas);
        validMask.set(nextValid);
    }
}

/**
 * 逐顶点位移的 GLSL 前奏。
 *
 * **不要在此声明 uniform**：Cesium 的 `CustomShaderPipelineStage` 会按
 * `uniforms` 选项为每个 uniform 自动 `addUniform()`（无去重），手写声明会变成
 * 重复定义导致着色器编译失败。这里只提供函数，uniform 由 Cesium 生成。
 *
 * 位移在 ECEF 世界空间沿径向（当地法线）施加，再换算回模型空间：
 * 瓦片级 `modelMatrix` 含 RTC 平移与朝向，因此「世界向上」在模型空间的方向
 * 必须用 `transpose(mat3(czm_model))` 逐瓦片求解，不能当作常量。
 */
export const TERRAIN_CONFORM_GLSL = `
// R32F 纹理在 WebGL2 中默认不可线性过滤，这里手工做 4 抽头双线性。
// uv=0 精准对齐 texel 0 中心、uv=1 对齐 texel (res-1) 中心，消除半像素缩放错位。
float conformSample(vec2 uv) {
    vec2 res = u_conformTexSize;
    vec2 maxIdx = max(res - vec2(1.0), vec2(0.0));
    vec2 p = clamp(uv, vec2(0.0), vec2(1.0)) * maxIdx;
    vec2 base = floor(p);
    vec2 f = p - base;
    vec2 nextIdx = min(base + vec2(1.0), maxIdx);
    vec2 t00 = (base + 0.5) / res;
    vec2 t11 = (nextIdx + 0.5) / res;
    float h00 = texture(u_conformHeight, t00).r;
    float h10 = texture(u_conformHeight, vec2(t11.x, t00.y)).r;
    float h01 = texture(u_conformHeight, vec2(t00.x, t11.y)).r;
    float h11 = texture(u_conformHeight, t11).r;
    return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
}

float conformSampleDetail(vec2 uv) {
    vec2 res = u_conformDetailTexSize;
    vec2 maxIdx = max(res - vec2(1.0), vec2(0.0));
    vec2 p = clamp(uv, vec2(0.0), vec2(1.0)) * maxIdx;
    vec2 base = floor(p);
    vec2 f = p - base;
    vec2 nextIdx = min(base + vec2(1.0), maxIdx);
    vec2 t00 = (base + 0.5) / res;
    vec2 t11 = (nextIdx + 0.5) / res;
    float h00 = texture(u_conformDetailHeight, t00).r;
    float h10 = texture(u_conformDetailHeight, vec2(t11.x, t00.y)).r;
    float h01 = texture(u_conformDetailHeight, vec2(t00.x, t11.y)).r;
    float h11 = texture(u_conformDetailHeight, t11).r;
    return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
}

vec3 terrainConformDisplace(vec3 positionMC) {
    vec3 positionWC = (czm_model * vec4(positionMC, 1.0)).xyz;
    vec3 enu = (u_conformFixedToEnu * vec4(positionWC, 1.0)).xyz;
    vec2 uv = enu.xy * u_conformUvScale + u_conformUvOffset;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
        return positionMC;
    }
    float delta = conformSample(uv);
    if (u_conformDetailEnabled > 0.5) {
        vec2 detailUv = enu.xy * u_conformDetailUvScale + u_conformDetailUvOffset;
        float detailEdge = min(min(detailUv.x, 1.0 - detailUv.x), min(detailUv.y, 1.0 - detailUv.y));
        if (detailEdge > 0.0) {
            float blend = smoothstep(0.0, 0.08, detailEdge);
            delta = mix(delta, conformSampleDetail(detailUv), blend);
        }
    }
    delta *= u_conformStrength;
    if (abs(delta) < 0.005) {
        return positionMC;
    }
    vec3 upWC = normalize(positionWC);
    mat3 modelBasis = mat3(czm_model);
    vec3 upMC = normalize(transpose(modelBasis) * upWC);
    float modelScale = max(length(modelBasis[0]), 1e-6);
    return positionMC + upMC * (delta / modelScale);
}
`;

/** 仅含逐顶点位移的顶点着色器（无材质 shader 时使用）。 */
export function buildTerrainConformShaderSource() {
    return `${TERRAIN_CONFORM_GLSL}
void vertexMain(VertexInput vsInput, inout czm_modelVertexOutput vsOutput) {
    vsOutput.positionMC = terrainConformDisplace(vsOutput.positionMC);
}
`;
}

/**
 * 构造 CustomShader 的 uniform 表。
 *
 * 位移纹理必须用 `Cesium.TextureUniform`（而不是直接传 `Cesium.Texture`）：
 * `CustomShader` 的 `SAMPLER_2D` uniform 会走 `TextureManager.loadTexture2D`，
 * 它只接受 `TextureUniform`（url 或 typedArray），不识别外部 Texture 实例。
 * 由 `TextureUniform` 承载后，纹理生命周期归 shader 所有，重建/销毁自动回收。
 */
function makeR32FUniform(Cesium: any, data: Float32Array, width: number, height: number) {
    return new Cesium.TextureUniform({
        typedArray: data,
        width,
        height,
        pixelFormat: Cesium.PixelFormat.RED,
        pixelDatatype: Cesium.PixelDatatype.FLOAT,
        // 位移图必须钳边且不插值：R32F 在 WebGL2 默认不可线性过滤，
        // 双线性由着色器手工完成（见 conformSample）。
        repeat: false,
        minificationFilter: Cesium.TextureMinificationFilter.NEAREST,
        magnificationFilter: Cesium.TextureMagnificationFilter.NEAREST,
    });
}

export function buildTerrainConformUniforms(Cesium: any, state: TerrainConformState) {
    const { grid, detailGrid } = state;
    const cols = grid.cols || grid.size;
    const rows = grid.rows || grid.size;
    const heightTexture = makeR32FUniform(Cesium, grid.residualDeltas || grid.deltas, cols, rows);

    const hasDetail = !!detailGrid;
    const dCols = hasDetail ? (detailGrid.cols || detailGrid.size) : 1;
    const dRows = hasDetail ? (detailGrid.rows || detailGrid.size) : 1;
    const detailTexture = hasDetail
        ? makeR32FUniform(Cesium, detailGrid.residualDeltas || detailGrid.deltas, dCols, dRows)
        : makeR32FUniform(Cesium, new Float32Array(1), 1, 1);
    const dSpanX = hasDetail ? detailGrid.halfSpanX * 2 : 1;
    const dSpanY = hasDetail ? detailGrid.halfSpanY * 2 : 1;
    const dOffsetX = hasDetail ? (Number(detailGrid.detailOffsetX) || 0) : 0;
    const dOffsetY = hasDetail ? (Number(detailGrid.detailOffsetY) || 0) : 0;

    return {
        u_conformHeight: { type: Cesium.UniformType.SAMPLER_2D, value: heightTexture },
        u_conformTexSize: { type: Cesium.UniformType.VEC2, value: new Cesium.Cartesian2(cols, rows) },
        u_conformUvScale: { type: Cesium.UniformType.VEC2, value: new Cesium.Cartesian2(1 / (grid.halfSpanX * 2), 1 / (grid.halfSpanY * 2)) },
        u_conformUvOffset: { type: Cesium.UniformType.VEC2, value: new Cesium.Cartesian2(0.5, 0.5) },
        u_conformDetailEnabled: { type: Cesium.UniformType.FLOAT, value: hasDetail ? 1.0 : 0.0 },
        u_conformDetailHeight: { type: Cesium.UniformType.SAMPLER_2D, value: detailTexture },
        u_conformDetailTexSize: { type: Cesium.UniformType.VEC2, value: new Cesium.Cartesian2(dCols, dRows) },
        u_conformDetailUvScale: { type: Cesium.UniformType.VEC2, value: new Cesium.Cartesian2(hasDetail ? 1 / dSpanX : 1, hasDetail ? 1 / dSpanY : 1) },
        u_conformDetailUvOffset: {
            type: Cesium.UniformType.VEC2,
            value: new Cesium.Cartesian2(hasDetail ? 0.5 - dOffsetX / dSpanX : 0.5, hasDetail ? 0.5 - dOffsetY / dSpanY : 0.5),
        },
        u_conformFixedToEnu: { type: Cesium.UniformType.MAT4, value: state.fixedToEnu },
        u_conformStrength: { type: Cesium.UniformType.FLOAT, value: 1.0 },
    };
}

/**
 * 顶点着色器按残差纵向推动建筑后，CPU 视锥裁剪仍使用未位移的原始包围盒，
 * 近景平视/微移视角会把已被拉低的瓦片整块误裁掉。这里关闭动态裁剪并将
 * 瓦片包围盒沿垂轴外扩残差幅度，清除贴合时完整恢复。
 */
function attachConformBoundsGuard(tileset: any, Cesium: any, grid: TerrainConformGrid): () => void {
    const savedFlags = {
        dynamicScreenSpaceError: tileset.dynamicScreenSpaceError,
        foveatedScreenSpaceError: tileset.foveatedScreenSpaceError,
        cullRequestsWhileMoving: tileset.cullRequestsWhileMoving,
        cullWithChildrenBounds: tileset.cullWithChildrenBounds,
        skipLevelOfDetail: tileset.skipLevelOfDetail,
    };
    applyStableTilesetDisplay(tileset);
    const minRes = grid.minDelta - (Number(grid.baselineOffset) || 0);
    const maxRes = grid.maxDelta - (Number(grid.baselineOffset) || 0);
    const padMeters = Math.min(MAX_CONFORM_DELTA, Math.max(Math.abs(minRes), Math.abs(maxRes)) + 30);
    if (!(padMeters > 0)) {
        return () => {
            Object.assign(tileset, savedFlags);
        };
    }

    const saved = new Map<object, { halfAxes?: any; radius?: number }>();
    const padTile = (tile: any) => {
        const bv = tile?.boundingVolume;
        if (!bv || saved.has(tile)) return;
        const obb = bv.boundingVolume;
        const bs = bv.boundingSphere;
        const backup: { halfAxes?: any; radius?: number } = {};
        if (obb?.halfAxes && Cesium.Matrix3?.clone) {
            const h = obb.halfAxes;
            backup.halfAxes = Cesium.Matrix3.clone(h);
            const origLen = Math.hypot(h[6], h[7], h[8]);
            if (origLen > 1e-6) {
                const s = (origLen + padMeters) / origLen;
                h[6] *= s; h[7] *= s; h[8] *= s;
            } else if (obb.center) {
                const mag = Math.hypot(obb.center.x, obb.center.y, obb.center.z) || 1;
                h[6] = (obb.center.x / mag) * padMeters;
                h[7] = (obb.center.y / mag) * padMeters;
                h[8] = (obb.center.z / mag) * padMeters;
            }
            if (bs && Number.isFinite(bs.radius)) {
                backup.radius = bs.radius;
                bs.radius = Math.max(bs.radius, Math.hypot(
                    Math.hypot(h[0], h[1], h[2]),
                    Math.hypot(h[3], h[4], h[5]),
                    Math.hypot(h[6], h[7], h[8]),
                ));
            }
            saved.set(tile, backup);
        } else if (bs && Number.isFinite(bs.radius)) {
            backup.radius = bs.radius;
            bs.radius += padMeters;
            saved.set(tile, backup);
        }
    };

    const walk = (tile: any) => {
        if (!tile) return;
        padTile(tile);
        const kids = tile.children;
        if (Array.isArray(kids)) for (const k of kids) walk(k);
    };
    walk(tileset.root);
    const removeTileLoad = typeof tileset.tileLoad?.addEventListener === 'function'
        ? tileset.tileLoad.addEventListener(padTile)
        : null;
    const removeTileVisible = typeof tileset.tileVisible?.addEventListener === 'function'
        ? tileset.tileVisible.addEventListener(padTile)
        : null;

    return () => {
        try { removeTileLoad?.(); } catch { /* ignore */ }
        try { removeTileVisible?.(); } catch { /* ignore */ }
        saved.forEach((backup, tile: any) => {
            const bv = tile?.boundingVolume;
            if (!bv) return;
            if (backup.halfAxes && bv.boundingVolume?.halfAxes && Cesium.Matrix3?.clone) {
                Cesium.Matrix3.clone(backup.halfAxes, bv.boundingVolume.halfAxes);
            }
            if (backup.radius !== undefined && bv.boundingSphere) {
                bv.boundingSphere.radius = backup.radius;
            }
        });
        saved.clear();
        Object.assign(tileset, savedFlags);
    };
}

/** 登记位移网格（幂等）；不直接写 customShader，由材质模块统一合成。 */
export function applyTilesetTerrainConform({
    tileset, viewer, Cesium, grid, detailGrid = null, baselineTranslation = null,
}: {
    tileset: any; viewer: any; Cesium: any; grid: TerrainConformGrid;
    detailGrid?: TerrainConformGrid | null;
    baselineTranslation?: { x: number; y: number; z: number } | null;
}): TerrainConformState | null {
    if (!tileset || !viewer || !Cesium || !grid) return null;
    if (!viewer.scene?.context || !Cesium.TextureUniform || !Cesium.CustomShader) return null;
    clearTilesetTerrainConform(tileset);
    let fixedToEnu: any;
    try {
        let originLon = Number(grid.originLon), originLat = Number(grid.originLat);
        if (!Number.isFinite(originLon) || !Number.isFinite(originLat)) {
            const carto = Cesium.Cartographic.fromCartesian(tileset.boundingSphere.center);
            if (!carto) return null;
            originLon = carto.longitude; originLat = carto.latitude;
        }
        const enuToFixed = Cesium.Transforms.eastNorthUpToFixedFrame(Cesium.Cartesian3.fromRadians(originLon, originLat, 0.0));
        if (baselineTranslation) {
            enuToFixed[12] += Number(baselineTranslation.x) || 0;
            enuToFixed[13] += Number(baselineTranslation.y) || 0;
            enuToFixed[14] += Number(baselineTranslation.z) || 0;
        }
        fixedToEnu = Cesium.Matrix4.inverse(enuToFixed, new Cesium.Matrix4());
    } catch (error) {
        console.warn('[贴地] ENU 帧构建失败，回退刚性配准:', error instanceof Error ? error.message : error);
        return null;
    }
    const cleanupBounds = attachConformBoundsGuard(tileset, Cesium, grid);
    const state: TerrainConformState = {
        grid, detailGrid: detailGrid ?? null, baselineOffset: Number(grid.baselineOffset) || 0,
        fixedToEnu, shader: null, cleanupBounds,
    };
    conformStates.set(tileset, state);
    return state;
}

/**
 * 解除逐顶点贴合登记（纹理归 shader 所有，随 shader 重建/销毁回收）。
 * 不触碰 customShader，由材质模块重建。
 * @param tileset Cesium3DTileset
 * @returns 是否曾经生效
 */
export function clearTilesetTerrainConform(tileset: any) {
    if (!tileset) return false;
    const prev = conformStates.get(tileset);
    if (!prev) return false;
    try { prev.cleanupBounds?.(); } catch { /* ignore */ }
    return conformStates.delete(tileset);
}

/** 读取当前生效的贴合网格（诊断/UI 用）。 */
export function getTilesetTerrainConform(tileset: any): TerrainConformState | undefined {
    return tileset ? conformStates.get(tileset) : undefined;
}
