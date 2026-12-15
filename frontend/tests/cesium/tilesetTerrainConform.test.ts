import { beforeAll, describe, expect, it, vi } from 'vitest';

const sampleTerrainBatch = vi.fn();
vi.mock('../../src/domains/cesium/composables/terrain/terrainSampling', () => ({
    sampleTerrainBatch: (...args: any[]) => sampleTerrainBatch(...args),
}));

let C: any;
let conform: typeof import('../../src/domains/cesium/composables/dataImport/loaders/tileset/tilesetTerrainConform');

beforeAll(async () => {
    C = await import('../../node_modules/cesium/Source/Cesium.js');
    conform = await import('../../src/domains/cesium/composables/dataImport/loaders/tileset/tilesetTerrainConform');
});

function viewer() {
    return { terrainProvider: { constructor: Object } };
}

describe('3D Tiles per-vertex terrain conformance', () => {
    it('only enables conformance for flat-bottomed model data on rugged terrain', () => {
        // 同一高度的建筑白膜 + 300m 地形起伏 → 可以逐顶点贴合
        expect(conform.isConformEligible([900, 901, 899, 900.5], 300)).toBe(true);
        // 倾斜摄影/连续地表：底部采样自身就有几百米高差 → 不能拉平
        expect(conform.isConformEligible([600, 900, 1200], 300)).toBe(false);
        // 地形本身平坦：刚性平移足够，不需要顶点位移
        expect(conform.isConformEligible([900, 901], 0)).toBe(false);
        expect(conform.isConformEligible([900], 300)).toBe(false);
        expect(conform.isConformEligible([NaN, undefined as any], 300)).toBe(false);
    });

    it('builds an ENU height grid whose deltas are terrain minus the data base height', async () => {
        sampleTerrainBatch.mockReset();
        sampleTerrainBatch.mockImplementation(async (_viewer: any, _Cesium: any, cartos: any[]) => {
            // 线性坡面：沿经度每点 +10m，便于断言行主序与位移符号
            return cartos.map((c: any, i: number) => ({ height: 800 + i * 10 }));
        });
        const center = C.Cartesian3.fromDegrees(110, 30, 900);
        const grid = await conform.buildTerrainConformGrid({
            viewer: viewer(), Cesium: C, center, radius: 2000, baseH: 800, size: 5,
        });
        expect(grid).not.toBeNull();
        expect(grid!.size).toBe(5);
        expect(grid!.coverage).toBe(1);
        expect(grid!.deltas).toHaveLength(25);
        // 第一个点恰好等于基准高度 → 0 位移；后续按 10m 递增
        expect(grid!.deltas[0]).toBeCloseTo(0, 6);
        expect(grid!.deltas[1]).toBeCloseTo(10, 6);
        expect(grid!.deltas[24]).toBeCloseTo(240, 6);
        expect(grid!.minDelta).toBeCloseTo(0, 6);
        expect(grid!.maxDelta).toBeCloseTo(240, 6);
        expect(grid!.maxAbsDelta).toBeCloseTo(240, 6);
        // 5 点覆盖 4km → 间距 1000m
        expect(grid!.spacing).toBeCloseTo(1000, 6);
        expect(grid!.halfSpanX).toBeCloseTo(2000, 6);
        expect(grid!.baseH).toBe(800);
    });

    it('clamps out-of-range deltas and rejects grids with too many terrain holes', async () => {
        sampleTerrainBatch.mockReset();
        sampleTerrainBatch.mockImplementation(async (_v: any, _C: any, cartos: any[]) =>
            cartos.map((_c: any, i: number) => ({ height: i === 0 ? 800 + 5000 : 800 })));
        const center = C.Cartesian3.fromDegrees(110, 30, 900);
        const clamped = await conform.buildTerrainConformGrid({
            viewer: viewer(), Cesium: C, center, radius: 1000, baseH: 800, size: 5,
        });
        expect(clamped!.deltas[0]).toBeCloseTo(conform.MAX_CONFORM_DELTA, 6);

        // 70% 以上采样失败 → 不能拿半张图位移整幅模型
        sampleTerrainBatch.mockReset();
        sampleTerrainBatch.mockImplementation(async (_v: any, _C: any, cartos: any[]) =>
            cartos.map((_c: any, i: number) => ({ height: i < 4 ? 800 : undefined })));
        const rejected = await conform.buildTerrainConformGrid({
            viewer: viewer(), Cesium: C, center, radius: 1000, baseH: 800, size: 5,
        });
        expect(rejected).toBeNull();
    });

    it('fills isolated sampling holes from valid neighbours instead of pinning the vertex', async () => {
        sampleTerrainBatch.mockReset();
        sampleTerrainBatch.mockImplementation(async (_v: any, _C: any, cartos: any[]) =>
            cartos.map((_c: any, i: number) => ({ height: i === 12 ? undefined : 900 })));
        const center = C.Cartesian3.fromDegrees(110, 30, 900);
        const grid = await conform.buildTerrainConformGrid({
            viewer: viewer(), Cesium: C, center, radius: 1000, baseH: 800, size: 5,
        });
        expect(grid!.coverage).toBeCloseTo(24 / 25, 6);
        // 中心空洞被邻域 100m 位移补齐，而不是留 0
        expect(grid!.deltas[12]).toBeCloseTo(100, 6);
    });

    it('displaces along the per-tile world-up direction instead of a fixed model axis', () => {
        const source = conform.buildTerrainConformShaderSource();
        expect(source).toContain('void vertexMain(VertexInput vsInput, inout czm_modelVertexOutput vsOutput)');
        // 位移必须经 czm_model 换算到世界空间再回投，才能适配每个瓦片自己的 RTC/朝向
        expect(source).toContain('czm_model * vec4(positionMC, 1.0)');
        expect(source).toContain('transpose(modelBasis) * upWC');
        expect(source).toContain('return positionMC + upMC * (delta / modelScale)');
        // R32F 纹理不可线性过滤，必须手工双线性
        expect(source).toContain('texture(u_conformHeight');
        // 材质模块合成时复用同一段 GLSL，保证贴地函数只有一份实现
        expect(conform.TERRAIN_CONFORM_GLSL).toContain('vec3 terrainConformDisplace(vec3 positionMC)');
    });

    it('refuses to apply without a WebGL context so callers can fall back to rigid fitting', () => {
        const tileset: any = { boundingSphere: { center: C.Cartesian3.fromDegrees(110, 30, 900), radius: 1000 } };
        const applied = conform.applyTilesetTerrainConform({
            tileset, viewer: { scene: {} }, Cesium: C,
            grid: { size: 3, deltas: new Float32Array(9), validCount: 9, coverage: 1,
                halfSpanX: 100, halfSpanY: 100, minDelta: 0, maxDelta: 0, maxAbsDelta: 0,
                spacing: 100, baseH: 900 },
        });
        expect(applied).toBeNull();
        expect(conform.getTilesetTerrainConform(tileset)).toBeUndefined();
    });
});
