/**
 * 功能名称：3D Tiles 地形自适应（贴地 2.0）
 * 日    期：2026/11/13
 *
 * 从 tilesetLoader 拆出：叶子包围盒基底采样 × 地形逐点配对 → 中位数配准，
 * 含死区/上限保护与滑杆回填；fit/refit 为对外契约（useCesiumLayers / tilesetGroundStrategy）。
 */

import { sampleTerrainBatch } from '../../../terrain/terrainSampling';
import {
    buildVerticalTranslation,
    collectTilesetBaseSamples,
    fetchTilesetJson,
    resolveTilesetBaseHeight,
    sortedPercentile,
    weightedQuantile,
    MAX_PAIR_SAMPLES,
    type CollectBaseSamplesParams,
    type TilesetBaseSample,
} from './tilesetLeafSampling';
import {
    applyTilesetTerrainConform, buildDetailConformGrid, buildTerrainConformGrid,
    clearTilesetTerrainConform, computeTightConformBounds, isConformEligible, MAX_CONFORM_SPAN,
} from './tilesetTerrainConform';
import { syncTilesetTerrainConformShader } from './tilesetMaterial';

export {
    buildVerticalTranslation,
    collectTilesetBaseSamples,
    fetchTilesetJson,
    resolveTilesetBaseHeight,
    type CollectBaseSamplesParams,
    type TilesetBaseSample,
};

/** 自动贴地允许的最大修正量（米）：超过大概率是坐标系/投影错误，垂直平移修不了 */
const MAX_AUTO_FIT_OFFSET = 5000;
/**
 * 贴地估算的默认分位数。
 * 取 0.75 而非 0.5：单一刚性平移无法同时消除嵌入与悬空，而「被埋」比「略悬空」更刺眼。
 */
const DEFAULT_FIT_QUANTILE = 0.75;
/** 视野估算采样下限；不足时直接拒绝，不能偷偷改成全域估算。 */
const MIN_REGION_SAMPLES = 8;
/** 超过此残差跨度的刚性配准没有可接受解，不得自动移动整幅数据。 */
const MAX_RIGID_FIT_SPAN = 50;
/** 少量地形空洞不能被当作全域采样成功。 */
const MIN_FIT_SAMPLE_COVERAGE = 0.8;

// 原始位姿与贴地/滑杆基准分开保存；I3S 内部 tileset 可携带非单位定位矩阵。
const originalModelMatrices = new WeakMap<object, any>();
const terrainFitGenerations = new WeakMap<object, number>();

/**
 * 是否为坐标回注（GeorefMetadata v1）产出的 3D Tiles。
 *
 * 这类 tileset 的 `root.transform` 已把模型精确锚定到 WGS84 经纬度与椭球高
 * （见 `/api/georef/restore-3d`），地理坐标是导出契约本身，不是待估算的贴地目标。
 */
export function isGeoreferencedTileset(rootJson: any): boolean {
    const georef = rootJson?.asset?.extras?.georef;
    return !!georef && typeof georef === 'object';
}

/** Supersede overlapping fit/reset work even if a provider object is reused after A→B→A. */
function beginTerrainFit(tileset: object): number {
    const generation = (terrainFitGenerations.get(tileset) || 0) + 1;
    terrainFitGenerations.set(tileset, generation);
    return generation;
}

/** Invalidate pending samples before reset or a manual height edit supersedes automatic fitting. */
export function invalidateTilesetTerrainFit(tileset: object): void {
    beginTerrainFit(tileset);
}

function isCurrentTerrainFit(tileset: any, viewer: any, provider: any, generation: number): boolean {
    return !viewer?.isDestroyed?.() && !tileset?.isDestroyed?.()
        && viewer?.terrainProvider === provider && terrainFitGenerations.get(tileset) === generation;
}

export function getOriginalTilesetMatrix(tileset: any, Cesium: any) {
    if (!originalModelMatrices.has(tileset)) {
        originalModelMatrices.set(tileset, Cesium.Matrix4.clone(tileset.modelMatrix || Cesium.Matrix4.IDENTITY));
    }
    return Cesium.Matrix4.clone(originalModelMatrices.get(tileset));
}

function withGroundTranslation(tileset: any, Cesium: any, offset: number) {
    const original = getOriginalTilesetMatrix(tileset, Cesium);
    if (offset === 0) return original;
    return Cesium.Matrix4.multiply(
        buildVerticalTranslation(Cesium, tileset.boundingSphere.center, offset),
        original,
        new Cesium.Matrix4(),
    );
}

/**
 * 核心估计：叶子基底 × 地形逐点配对，返回分位数偏移 + MAD（离散度）+ 残余高差。
 */
export type TilesetFitFailure = 'terrain-relief' | 'insufficient-region-samples'
    | 'insufficient-terrain-samples' | 'offset-out-of-range';

interface TerrainOffsetEstimate {
    offset: number;
    mad: number;
    count: number;
    quantile: number;
    regionApplied: boolean;
    terrainElevation: { min: number; max: number; centerHeight: number } | null;
    residual: {
        reason: TilesetFitFailure | null;
        applied: boolean;
        count: number;
        min?: number;
        max?: number;
        span?: number;
        quantile?: number;
        embedRate?: number;
        floatRate?: number;
        maxEmbed?: number;
        maxFloat?: number;
        regionApplied?: boolean;
        coverage?: number;
        offset?: number;
    };
}

export async function estimateTerrainOffset(samples: TilesetBaseSample[], viewer: any, Cesium: any, options: any = {}): Promise<TerrainOffsetEstimate | null> {
    const quantile = Number.isFinite(Number(options?.quantile))
        ? Math.min(1, Math.max(0, Number(options.quantile)))
        : DEFAULT_FIT_QUANTILE;
    const region = options?.region || null;

    let usable = samples;
    let regionApplied = false;
    if (region && Cesium?.Math) {
        const w = Cesium.Math.toRadians(Number(region.west));
        const e = Cesium.Math.toRadians(Number(region.east));
        const s = Cesium.Math.toRadians(Number(region.south));
        const n = Cesium.Math.toRadians(Number(region.north));
        if ([w, e, s, n].every(Number.isFinite) && s <= n) {
            const inRegion = samples.filter(
                (it: any) => (w <= e ? it.lonRad >= w && it.lonRad <= e : it.lonRad >= w || it.lonRad <= e)
                    && it.latRad >= s && it.latRad <= n,
            );
            if (inRegion.length >= Math.min(MIN_REGION_SAMPLES, samples.length)) {
                usable = inRegion;
                regionApplied = true;
            } else {
                return { offset: NaN, mad: NaN, count: inRegion.length, quantile, regionApplied: false,
                    terrainElevation: null, residual: { reason: 'insufficient-region-samples', applied: false, count: inRegion.length } };
            }
        } else {
            return { offset: NaN, mad: NaN, count: 0, quantile, regionApplied: false,
                terrainElevation: null, residual: { reason: 'insufficient-region-samples', applied: false, count: 0 } };
        }
    }

    // 视野操作只改变估算范围，位移仍作用整幅数据；必须同时检查视野外的残差。
    const selected = new Set(usable);
    const cartos = samples.map((s: any) => new Cesium.Cartographic(s.lonRad, s.latRad, 0));
    const results = await sampleTerrainBatch(viewer, Cesium, cartos);
    if (!results) return null;

    const pairs: Array<{ d: number; w: number; selected: boolean }> = [];
    const terrainHs: number[] = [];
    for (let i = 0; i < samples.length; i++) {
        const height = results[i]?.height;
        const t = Number(height);
        if (height == null || !Number.isFinite(t)) continue;
        terrainHs.push(t);
        pairs.push({
            d: t - samples[i].baseH,
            w: Math.max(1e-12, Number(samples[i].weight) || 1),
            selected: selected.has(samples[i]),
        });
    }
    if (!pairs.length) return null;

    pairs.sort((a, b) => a.d - b.d);
    terrainHs.sort((a, b) => a - b);

    const selectedPairs = pairs.filter((pair) => pair.selected);
    const offset = weightedQuantile(selectedPairs, quantile);
    const absDev = pairs.map((it) => Math.abs(it.d - offset)).sort((a, b) => a - b);
    const mad = sortedPercentile(absDev, 0.5);

    const dMin = pairs[0].d;
    const dMax = pairs[pairs.length - 1].d;
    const embedded = pairs.filter((it) => it.d - offset > 1);
    const floating = pairs.filter((it) => offset - it.d > 1);
    const totalWeight = pairs.reduce((sum, pair) => sum + pair.w, 0);
    const validWeight = selectedPairs.reduce((sum, pair) => sum + pair.w, 0);
    const expectedWeight = samples.reduce((sum: number, sample: any) => sum + Math.max(1e-12, Number(sample.weight) || 1), 0);
    const selectedWeight = usable.reduce((sum: number, sample: any) => sum + Math.max(1e-12, Number(sample.weight) || 1), 0);
    const coverage = Math.min(pairs.length / samples.length, totalWeight / expectedWeight,
        selectedPairs.length / usable.length, validWeight / selectedWeight);
    const reason: TilesetFitFailure | null = coverage < MIN_FIT_SAMPLE_COVERAGE || !Number.isFinite(offset)
        ? 'insufficient-terrain-samples'
        : dMax - dMin > MAX_RIGID_FIT_SPAN ? 'terrain-relief'
        : Math.abs(offset) > MAX_AUTO_FIT_OFFSET ? 'offset-out-of-range' : null;
    const residual = {
        min: dMin,
        max: dMax,
        span: dMax - dMin,
        quantile,
        // 加权探测点占比，不宣称为建筑数或精确区域面积。
        embedRate: embedded.reduce((sum, pair) => sum + pair.w, 0) / totalWeight,
        floatRate: floating.reduce((sum, pair) => sum + pair.w, 0) / totalWeight,
        maxEmbed: embedded.length ? embedded[embedded.length - 1].d - offset : 0,
        maxFloat: Math.max(0, offset - dMin),
        regionApplied,
        coverage,
        count: pairs.length,
        offset,
        applied: false,
        reason,
    };

    return {
        offset,
        mad,
        count: pairs.length,
        quantile,
        residual,
        regionApplied,
        terrainElevation: {
            min: terrainHs[0],
            max: terrainHs[terrainHs.length - 1],
            centerHeight: sortedPercentile(terrainHs, 0.5),
        },
    };
}

/**
 * 刚性配准无解时的逐顶点贴合兜底：紧 ENU 各向异性网格 + 基线刚性抬升/着色器残差 +
 * 可选视野局域高密子网格。成功时返回诊断信息写入 `fitResidual.conform`。
 */
async function tryApplyTerrainConform({
    tileset, viewer, Cesium, samples, baseH, terrainRelief, rootJson = null, region = null, isCurrent,
}: {
    tileset: any; viewer: any; Cesium: any; samples: TilesetBaseSample[]; baseH: number;
    terrainRelief: number; rootJson?: any;
    region?: { west: number; south: number; east: number; north: number } | null;
    isCurrent?: () => boolean;
}) {
    const heights = (samples || []).map((s) => Number(s.baseH)).filter((v) => Number.isFinite(v));
    if (!isConformEligible(heights, terrainRelief)) return null;
    const bounds = computeTightConformBounds({ Cesium, tileset, samples, rootJson });
    if (!bounds || Math.max(bounds.halfSpanX, bounds.halfSpanY) * 2 > MAX_CONFORM_SPAN) return null;
    const grid = await buildTerrainConformGrid({
        viewer, Cesium, center: bounds.center, radius: Math.max(bounds.halfSpanX, bounds.halfSpanY),
        halfSpanX: bounds.halfSpanX, halfSpanY: bounds.halfSpanY,
        originLon: bounds.originLon, originLat: bounds.originLat, baseH,
    });
    if (!grid || (isCurrent && !isCurrent())) return null;
    const detailGrid = region
        ? await buildDetailConformGrid({ viewer, Cesium, globalGrid: grid, region, baseH })
        : null;
    if (isCurrent && !isCurrent()) return null;
    const baselineOffset = Number(grid.baselineOffset) || 0;
    const baselineMatrix = withGroundTranslation(tileset, Cesium, baselineOffset);
    const transMat = baselineOffset !== 0 ? buildVerticalTranslation(Cesium, tileset.boundingSphere.center, baselineOffset) : null;
    const baselineTranslation = transMat ? { x: transMat[12], y: transMat[13], z: transMat[14] } : null;
    // 先更新 modelMatrix，再登记包围盒外扩保护与 shader，防止 updateTransform 覆盖外扩结果。
    const prevMatrix = Cesium.Matrix4.clone(tileset.modelMatrix || Cesium.Matrix4.IDENTITY);
    const prevOriginMatrix = tileset._originMatrix ? Cesium.Matrix4.clone(tileset._originMatrix) : undefined;
    tileset.modelMatrix = baselineMatrix;
    tileset._originMatrix = Cesium.Matrix4.clone(tileset.modelMatrix);
    const conformState = applyTilesetTerrainConform({ tileset, viewer, Cesium, grid, detailGrid, baselineTranslation });
    if (!conformState) {
        tileset.modelMatrix = prevMatrix;
        if (prevOriginMatrix) tileset._originMatrix = prevOriginMatrix;
        else delete tileset._originMatrix;
        return null;
    }
    try {
        syncTilesetTerrainConformShader(tileset, Cesium);
    } catch (error) {
        tileset.modelMatrix = prevMatrix;
        if (prevOriginMatrix) tileset._originMatrix = prevOriginMatrix;
        else delete tileset._originMatrix;
        clearTilesetTerrainConform(tileset);
        console.warn('[贴地] 逐顶点贴合着色器构建失败，已回滚位姿:', error instanceof Error ? error.message : error);
        return null;
    }
    return {
        mode: 'conform',
        spacing: Math.round((detailGrid?.spacing ?? grid.spacing) * 10) / 10,
        globalSpacing: Math.round(grid.spacing * 10) / 10,
        detailSpacing: detailGrid ? Math.round(detailGrid.spacing * 10) / 10 : undefined,
        coverage: Math.round(grid.coverage * 1000) / 1000,
        minDelta: Math.round(grid.minDelta * 10) / 10,
        maxDelta: Math.round(grid.maxDelta * 10) / 10,
        maxAbsDelta: Math.round(grid.maxAbsDelta * 10) / 10,
        baselineOffset: Math.round(baselineOffset * 10) / 10,
        gridSize: grid.size, cols: grid.cols, rows: grid.rows,
    };
}

export interface FitTilesetToTerrainParams {
    tileset: any;
    viewer: any;
    Cesium: any;
    rootJson?: any;
    rootJsonUrl?: string | null;
    message?: { warning?: (msg: string) => any } | null;
    region?: { west: number; south: number; east: number; north: number } | null;
    fitQuantile?: number;
}

export async function fitTilesetToTerrain({
    tileset,
    viewer,
    Cesium,
    rootJson = null,
    rootJsonUrl = null,
    message = null,
    region = null,
    fitQuantile = DEFAULT_FIT_QUANTILE,
}: FitTilesetToTerrainParams) {
    const generation = beginTerrainFit(tileset);
    getOriginalTilesetMatrix(tileset, Cesium);
    const carto = Cesium.Cartographic.fromCartesian(tileset.boundingSphere.center);
    if (!carto) {
        return {
            terrainElevation: null,
            tilesetGeo: null,
            currentBaseHeight: 0,
            baseSamples: [],
            fitResidual: null,
        };
    }
    const lng = Cesium.Math.toDegrees(carto.longitude);
    const lat = Cesium.Math.toDegrees(carto.latitude);

    if (isGeoreferencedTileset(rootJson)) {
        // 坐标回注产物（V3.7.38）：root.transform 已锚定经纬度与椭球高（含 altitude_m / heading），
        // 任何自动偏移或逐顶点贴合都会改写 modelMatrix，等于覆盖导出时的地理坐标，故保持原位姿。
        const boundingRegion = rootJson?.root?.boundingVolume?.region;
        const regionMinH = Array.isArray(boundingRegion) && boundingRegion.length >= 6
            ? Number(boundingRegion[4])
            : NaN;
        const bottomH = Number.isFinite(regionMinH) ? regionMinH : carto.height;
        console.warn('[贴地] 坐标回注 3D Tiles 保留原始地理坐标（底部海拔', bottomH.toFixed(1), 'm），跳过地形自动配准');
        return {
            terrainElevation: null,
            tilesetGeo: { lng, lat, bottomH, initialBaseHeight: bottomH },
            currentBaseHeight: bottomH,
            baseSamples: [],
            fitResidual: null,
        };
    }

    let { samples, source } = await collectTilesetBaseSamples({ tileset, Cesium, rootJson, rootJsonUrl });
    // JSON/tree parsing does not depend on terrain. Select the latest provider after that work,
    // then guard the actual elevation sampling/commit against both provider identity and generation.
    if (viewer?.isDestroyed?.() || tileset?.isDestroyed?.() || terrainFitGenerations.get(tileset) !== generation) {
        const heights = samples.map((sample) => sample.baseH).filter(Number.isFinite).sort((a, b) => a - b);
        const bottomH = heights.length ? sortedPercentile(heights, 0.05) : carto.height;
        return { terrainElevation: null, tilesetGeo: { lng, lat, bottomH, initialBaseHeight: bottomH },
            currentBaseHeight: bottomH, baseSamples: samples, fitResidual: null };
    }
    const terrainProvider = viewer?.terrainProvider;
    const hasRealTerrain = !!terrainProvider && terrainProvider.constructor !== Cesium.EllipsoidTerrainProvider;
    if (!samples.length) {
        const legacy = resolveTilesetBaseHeight(tileset, Cesium, rootJson);
        if (legacy.reliable) {
            samples = [{ lonRad: carto.longitude, latRad: carto.latitude, baseH: legacy.baseHeight, tight: true }];
            source = legacy.source;
        }
    }
    const reliable = samples.length > 0;
    const baseHs = samples.map((s) => s.baseH).sort((a: number, b: number) => a - b);
    const bottomH = reliable ? sortedPercentile(baseHs, 0.05) : carto.height;

    let appliedOffset = 0;
    let terrainElevation: any = null;
    let fitResidual: any = null;

    if (!hasRealTerrain) {
        console.warn('[贴地] 无真实地形，保持数据原始位置（底部海拔', bottomH.toFixed(1), 'm）');
    } else if (!reliable) {
        console.warn('[贴地] 无可用基底采样，跳过自动贴地，可用高程滑杆手动调整');
        message?.warning?.('无法解析数据基底高度，已按原始位置放置，可用卡片高程滑杆微调');
    } else {
        const sampled = await estimateTerrainOffset(samples, viewer, Cesium, { region, quantile: fitQuantile });
        const est = isCurrentTerrainFit(tileset, viewer, terrainProvider, generation) ? sampled : null;
        if (!est) {
            console.warn('[贴地] 地形采样不可用，保持数据原始位置');
            message?.warning?.('地形高程采样失败，已按数据原始高度放置，可用卡片高程滑杆微调');
        } else {
            terrainElevation = est.terrainElevation;
            fitResidual = est.residual;
            if (est.residual.reason === 'terrain-relief') {
                // 单一刚性平移无解：先尝试逐顶点贴合，失败才退回「保留原始高程」。
                // 逐顶点贴合已确认数据为近似平坦底面，改用中位基底高避开大范围外缘盒子曲率沉降偏低。
                const conformBaseH = sortedPercentile(baseHs, 0.5);
                const conform = await tryApplyTerrainConform({
                    tileset, viewer, Cesium, samples, baseH: conformBaseH,
                    terrainRelief: Number(est.residual.span) || 0, rootJson, region,
                    isCurrent: () => isCurrentTerrainFit(tileset, viewer, terrainProvider, generation),
                });
                if (conform && isCurrentTerrainFit(tileset, viewer, terrainProvider, generation)) {
                    appliedOffset = conform.baselineOffset;
                    fitResidual.applied = true;
                    fitResidual.reason = null;
                    fitResidual.conform = conform;
                    console.warn('[贴地] 逐顶点地形贴合:', `${conform.cols}×${conform.rows}`, '间距', conform.spacing, 'm, 基线', conform.baselineOffset, 'm, 位移 [', conform.minDelta, ',', conform.maxDelta, ']m, 覆盖率', (conform.coverage * 100).toFixed(0) + '%');
                } else if (isCurrentTerrainFit(tileset, viewer, terrainProvider, generation)) {
                    message?.warning?.(
                        `数据基底与地形的高差跨度约 ${Number(est.residual.span).toFixed(0)} m，已保留原始高程。` +
                            '逐顶点贴合仅适用于底部平坦的建筑类模型；当前数据底部高差过大或超出覆盖范围，' +
                            '请按建筑或独立分块重新处理源数据高程',
                    );
                }
            } else if (est.residual.reason === 'insufficient-region-samples') {
                message?.warning?.('当前视野内基底采样不足，已保留原始高程；请扩大视野后重试');
            } else if (est.residual.reason === 'insufficient-terrain-samples') {
                message?.warning?.('地形有效采样未覆盖数据范围，已保留原始高程，请待地形就绪后重试');
            } else if (est.residual.reason === 'offset-out-of-range') {
                console.warn('[贴地] 修正量', est.offset.toFixed(0), 'm 超出上限，疑似坐标系错误，跳过自动贴地');
                message?.warning?.('数据与地形高差异常，已按原始位置放置，请检查数据坐标系');
            } else {
                appliedOffset = est.offset;
                tileset.modelMatrix = withGroundTranslation(tileset, Cesium, appliedOffset);
                tileset._originMatrix = Cesium.Matrix4.clone(tileset.modelMatrix);
                fitResidual.applied = true;
                console.warn(
                    '[贴地] 整体高程配准:',
                    est.count,
                    '点, 底部',
                    bottomH.toFixed(1),
                    'm',
                    est.offset > 0 ? '抬升' : '下沉',
                    Math.abs(est.offset).toFixed(1),
                    'm (MAD=',
                    est.mad.toFixed(1),
                    'm, 来源:',
                    source,
                    ')',
                );
            }
        }
    }

    if (hasRealTerrain && !terrainElevation && isCurrentTerrainFit(tileset, viewer, terrainProvider, generation)
        && !fitResidual?.reason) {
        terrainElevation = await sampleTerrainElevationRange(tileset, viewer, Cesium);
    }

    const currentBaseHeight = bottomH + appliedOffset;
    return {
        terrainElevation,
        tilesetGeo: { lng, lat, bottomH, initialBaseHeight: currentBaseHeight },
        currentBaseHeight,
        baseSamples: samples,
        fitResidual,
    };
}

export interface RefitTilesetToTerrainParams {
    record: any;
    tileset: any;
    viewer: any;
    Cesium: any;
    region?: { west: number; south: number; east: number; north: number } | null;
    fitQuantile?: number;
}

export async function refitTilesetToTerrain({
    record,
    tileset,
    viewer,
    Cesium,
    region = null,
    fitQuantile = DEFAULT_FIT_QUANTILE,
}: RefitTilesetToTerrainParams) {
    if (!record || !tileset || !viewer || !Cesium) return false;
    // 坐标回注产出的 3D Tiles 已锁定地理坐标：地形切换/导入自动重贴不得移动其位姿
    if (record.georeferenced) {
        console.warn('[贴地] 坐标回注 3D Tiles 已锁定地理坐标，跳过重贴地');
        return false;
    }
    // 外部注册记录可能跳过初次 fit；仍须在修改前记住源定位矩阵。
    getOriginalTilesetMatrix(tileset, Cesium);
    const generation = beginTerrainFit(tileset);
    record.terrainFitReason = undefined;
    const terrainProvider = viewer?.terrainProvider;
    const samples = record?.terrainFitSamples;
    const geo = record?.tilesetGeo;
    if (!Array.isArray(samples) || !samples.length || !geo || !tileset) {
        console.warn('[贴地] 重贴地跳过: 记录缺少基底采样（导入时解析失败的数据请用高程滑杆）');
        return false;
    }

    const hasRealTerrain =
        !!viewer.terrainProvider &&
        viewer.terrainProvider.constructor !== Cesium.EllipsoidTerrainProvider;

    let offset: number;
    let terrainElevation: { min: number; max: number; centerHeight: number } | null;

    if (hasRealTerrain) {
        const est = await estimateTerrainOffset(samples, viewer, Cesium, { region, quantile: fitQuantile });
        // 采样期间再次切换/关闭地形时，不得让旧高程覆盖新一轮重配准或已恢复的位姿。
        if (!isCurrentTerrainFit(tileset, viewer, terrainProvider, generation)) return false;
        if (!est) {
            console.warn('[贴地] 重贴地: 新地形采样失败，保持当前位置');
            return false;
        }
        if (est.residual.reason === 'terrain-relief') {
            // 新地形起伏同样超出刚性配准能力：重建逐顶点网格（位移量依赖具体地形）。
            const conformBaseHs = samples.map((s: any) => Number(s.baseH)).filter(Number.isFinite).sort((a: number, b: number) => a - b);
            const conformBaseH = conformBaseHs.length ? sortedPercentile(conformBaseHs, 0.5) : (Number(geo.bottomH) || 0);
            const conform = await tryApplyTerrainConform({
                tileset, viewer, Cesium, samples, baseH: conformBaseH,
                terrainRelief: Number(est.residual.span) || 0, region,
                isCurrent: () => isCurrentTerrainFit(tileset, viewer, terrainProvider, generation),
            });
            if (!isCurrentTerrainFit(tileset, viewer, terrainProvider, generation)) return false;
            if (conform) {
                record.fitResidual = { ...est.residual, applied: true, reason: null, conform };
                if (est.terrainElevation) record.terrainElevation = est.terrainElevation;
                record.currentBaseHeight = (Number(geo.bottomH) || 0) + conform.baselineOffset;
                geo.initialBaseHeight = record.currentBaseHeight;
                console.warn('[贴地] 地形切换后重建逐顶点贴合:', conform);
                viewer.scene?.requestRender?.();
                return true;
            }
        }
        if (est.residual.reason) {
            record.terrainFitReason = est.residual.reason;
            if (!record.fitResidual?.applied) {
                record.fitResidual = est.residual;
                if (est.terrainElevation) record.terrainElevation = est.terrainElevation;
            }
            console.warn('[贴地] 保留当前位置:', est.residual.reason, est.residual);
            return false;
        }
        // 刚性配准重新生效时必须撤掉上一轮地形的顶点位移，否则两者叠加。
        if (clearTilesetTerrainConform(tileset)) syncTilesetTerrainConformShader(tileset, Cesium);
        offset = est.offset;
        terrainElevation = est.terrainElevation;
        record.fitResidual = { ...est.residual, applied: true };
        if (est.terrainElevation) record.terrainElevation = est.terrainElevation;
        console.warn(
            '[贴地] 地形切换重贴:',
            est.count,
            '点配对, p',
            (est.quantile * 100).toFixed(0),
            '分位差',
            est.offset.toFixed(1),
            'm (MAD=',
            est.mad.toFixed(1),
            'm, 区域高差',
            Number(est.residual?.span || 0).toFixed(0),
            'm) → 施加',
            offset.toFixed(1),
            'm',
        );
    } else {
        console.warn('[贴地] 切回椭球地形，保持数据原始位置（底部海拔', geo.bottomH.toFixed(1), 'm）');
        if (!isCurrentTerrainFit(tileset, viewer, terrainProvider, generation)) return false;
        if (clearTilesetTerrainConform(tileset)) syncTilesetTerrainConformShader(tileset, Cesium);
        tileset.modelMatrix = getOriginalTilesetMatrix(tileset, Cesium);
        tileset._originMatrix = Cesium.Matrix4.clone(tileset.modelMatrix);
        record.currentBaseHeight = geo.bottomH;
        geo.initialBaseHeight = geo.bottomH;
        record.terrainElevation = undefined;
        record.fitResidual = undefined;
        viewer.scene?.requestRender?.();
        return true;
    }

    tileset.modelMatrix = withGroundTranslation(tileset, Cesium, offset);

    if (tileset._originMatrix) {
        tileset._originMatrix = Cesium.Matrix4.clone(tileset.modelMatrix);
    }

    record.currentBaseHeight = geo.bottomH + offset;
    geo.initialBaseHeight = record.currentBaseHeight;
    if (terrainElevation) record.terrainElevation = terrainElevation;
    viewer.scene?.requestRender?.();
    return true;
}

export async function sampleTerrainElevationRange(tileset: any, viewer: any, Cesium: any) {
    if (!viewer.terrainProvider || viewer.terrainProvider.constructor === Cesium.EllipsoidTerrainProvider) {
        return null;
    }

    try {
        const center = tileset.boundingSphere.center;
        const radius = tileset.boundingSphere.radius;
        const carto = Cesium.Cartographic.fromCartesian(center);
        if (!carto) return null;
        const cLng = Cesium.Math.toDegrees(carto.longitude);
        const cLat = Cesium.Math.toDegrees(carto.latitude);
        const cH = carto.height;

        const spanX = radius * 2;
        const spanY = radius * 2;

        const TARGET_SPACING = 60;
        const MIN_SIZE = 8;
        // 这里只提供滑杆范围诊断，不应在主配准失败后扩大到 2304 个网络采样。
        const MAX_SIZE = Math.floor(Math.sqrt(MAX_PAIR_SAMPLES));
        let size = Math.ceil(Math.max(spanX, spanY) / TARGET_SPACING) + 1;
        size = Math.max(MIN_SIZE, Math.min(MAX_SIZE, size));

        const centerENU = Cesium.Cartesian3.fromDegrees(cLng, cLat, cH);
        const enuMatrix = Cesium.Transforms.eastNorthUpToFixedFrame(centerENU);
        const positions: any[] = [];
        const denom = Math.max(1, size - 1);

        for (let row = 0; row < size; row++) {
            const v = row / denom;
            const north = (0.5 - v) * spanY;
            for (let col = 0; col < size; col++) {
                const u = col / denom;
                const east = (u - 0.5) * spanX;
                const local = new Cesium.Cartesian3(east, north, 0);
                const world = Cesium.Matrix4.multiplyByPoint(enuMatrix, local, new Cesium.Cartesian3());
                const worldCarto = Cesium.Cartographic.fromCartesian(world);
                if (worldCarto) positions.push(worldCarto);
            }
        }

        const results = await sampleTerrainBatch(viewer, Cesium, positions);
        if (!results) return null;

        let min = Infinity;
        let max = -Infinity;
        let centerHeight: number;

        for (const r of results) {
            if (r?.height == null) continue;
            const h = Number(r.height);
            if (!Number.isFinite(h)) continue;
            if (h < min) min = h;
            if (h > max) max = h;
        }

        if (!isFinite(min) || !isFinite(max)) return null;

        const centerIdx = Math.floor(size / 2) * size + Math.floor(size / 2);
        if (centerIdx < results.length && results[centerIdx]?.height != null && Number.isFinite(Number(results[centerIdx].height))) {
            centerHeight = results[centerIdx].height;
        } else {
            centerHeight = (min + max) / 2;
        }

        console.warn(
            '[贴地] ENU网格采样: size=',
            size,
            '×',
            size,
            ', span=',
            spanX.toFixed(0),
            'm×',
            spanY.toFixed(0),
            'm',
            ', range=[',
            min.toFixed(1),
            ', ',
            max.toFixed(1),
            ']m, center=',
            centerHeight.toFixed(1),
            'm',
        );

        return { min, max, centerHeight };
    } catch (e) {
        console.warn('[贴地] 高程范围采样失败:', e instanceof Error ? e.message : e);
        return null;
    }
}
