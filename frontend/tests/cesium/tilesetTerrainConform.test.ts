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
        // 修复半像素缩放错位：uv=0..1 映射到 0..(res-1)，不再使用 * res - 0.5
        expect(source).toContain('res - vec2(1.0)');
        expect(source).not.toContain('* res - 0.5');
        // 支持嵌套视野高密子网格融合
        expect(source).toContain('u_conformDetailEnabled');
        expect(source).toContain('texture(u_conformDetailHeight');
        // 材质模块合成时复用同一段 GLSL，保证贴地函数只有一份实现
        expect(conform.TERRAIN_CONFORM_GLSL).toContain('vec3 terrainConformDisplace(vec3 positionMC)');
    });

    it('computes tight rectangular ENU bounds and anisotropic grid sizing within point budget', () => {
        const origin = C.Cartesian3.fromDegrees(108.42, 27.04, 0);
        const enuToFixed = C.Transforms.eastNorthUpToFixedFrame(origin);
        const corner = (e: number, n: number) => C.Cartographic.fromCartesian(
            C.Matrix4.multiplyByPoint(enuToFixed, new C.Cartesian3(e, n, 0), new C.Cartesian3()),
        );
        const sw = corner(-9568, -7753);
        const ne = corner(9568, 7753);
        const bounds = conform.computeTightConformBounds({
            Cesium: C,
            tileset: { boundingSphere: { center: origin, radius: 12315 } },
            samples: [{ lonRad: sw.longitude, latRad: sw.latitude }, { lonRad: ne.longitude, latRad: ne.latitude }],
        });
        expect(bounds).not.toBeNull();
        expect(bounds!.halfSpanX).toBeGreaterThan(9568);
        expect(bounds!.halfSpanX).toBeLessThan(9900);
        expect(bounds!.halfSpanY).toBeGreaterThan(7753);
        expect(bounds!.halfSpanY).toBeLessThan(8100);

        const dims = conform.resolveConformGridDimensions(bounds!.halfSpanX, bounds!.halfSpanY);
        expect(dims.cols).toBeGreaterThan(dims.rows);
        expect(dims.cols).toBeLessThanOrEqual(conform.MAX_CONFORM_GRID_SIZE);
        expect(dims.cols * dims.rows).toBeLessThanOrEqual(conform.MAX_CONFORM_POINTS);
        const spacingX = (bounds!.halfSpanX * 2) / (dims.cols - 1);
        expect(spacingX).toBeLessThan(160);
    });

    it('splits baselineOffset and residualDeltas and shifts fixedToEnu by baselineTranslation', async () => {
        sampleTerrainBatch.mockReset();
        sampleTerrainBatch.mockImplementation(async (_v: any, _C: any, cartos: any[]) =>
            cartos.map((_c: any, i: number) => ({ height: 400 + i * 10 })));
        const origin = C.Cartesian3.fromDegrees(108.42, 27.04, 0);
        const grid = await conform.buildTerrainConformGrid({
            viewer: viewer(), Cesium: C, center: origin, radius: 1000, baseH: 0, size: 5,
        });
        expect(grid).not.toBeNull();
        expect(grid!.baselineOffset).toBeCloseTo(520, 6);
        for (let i = 0; i < grid!.deltas.length; i++) {
            expect(grid!.baselineOffset + grid!.residualDeltas[i]).toBeCloseTo(grid!.deltas[i], 5);
        }

        const tileset: any = { boundingSphere: { center: origin, radius: 1000 } };
        const up = C.Cartesian3.normalize(origin, new C.Cartesian3());
        const baselineTranslation = C.Cartesian3.multiplyByScalar(up, grid!.baselineOffset, new C.Cartesian3());
        const state = conform.applyTilesetTerrainConform({
            tileset,
            viewer: { scene: { context: {} } },
            Cesium: C,
            grid: grid!,
            baselineTranslation,
        });
        expect(state).not.toBeNull();
        const enuToFixed = C.Transforms.eastNorthUpToFixedFrame(origin);
        const origPt = C.Matrix4.multiplyByPoint(enuToFixed, new C.Cartesian3(250, -180, 0), new C.Cartesian3());
        const shiftedPt = C.Cartesian3.add(origPt, baselineTranslation, new C.Cartesian3());
        const mapped = C.Matrix4.multiplyByPoint(state!.fixedToEnu, shiftedPt, new C.Cartesian3());
        expect(mapped.x).toBeCloseTo(250, 5);
        expect(mapped.y).toBeCloseTo(-180, 5);
    });

    it('builds a nested detail grid sharing baselineOffset and maps its region corners to [0, 1]', async () => {
        sampleTerrainBatch.mockReset();
        sampleTerrainBatch.mockImplementation(async (_v: any, _C: any, cartos: any[]) =>
            cartos.map((_c: any, i: number) => ({ height: 500 + (i % 5) * 30 })));
        const origin = C.Cartesian3.fromDegrees(108.42, 27.04, 0);
        const globalGrid = await conform.buildTerrainConformGrid({
            viewer: viewer(), Cesium: C, center: origin, radius: 8000, halfSpanX: 8000, halfSpanY: 6000, baseH: 0,
        });
        expect(globalGrid).not.toBeNull();

        const enuToFixed = C.Transforms.eastNorthUpToFixedFrame(origin);
        const toDeg = (e: number, n: number) => {
            const c = C.Cartographic.fromCartesian(C.Matrix4.multiplyByPoint(enuToFixed, new C.Cartesian3(e, n, 0), new C.Cartesian3()));
            return { lon: C.Math.toDegrees(c.longitude), lat: C.Math.toDegrees(c.latitude) };
        };
        const sw = toDeg(1000, -1500);
        const ne = toDeg(2000, -500);
        const detailGrid = await conform.buildDetailConformGrid({
            viewer: viewer(), Cesium: C, globalGrid: globalGrid!,
            region: { west: sw.lon, south: sw.lat, east: ne.lon, north: ne.lat }, baseH: 0,
        });
        expect(detailGrid).not.toBeNull();
        expect(detailGrid!.baselineOffset).toBe(globalGrid!.baselineOffset);
        expect(detailGrid!.spacing).toBeLessThan(25);

        const state = conform.applyTilesetTerrainConform({
            tileset: { boundingSphere: { center: origin, radius: 8000 } },
            viewer: { scene: { context: {} } },
            Cesium: C,
            grid: globalGrid!,
            detailGrid,
        });
        const uniforms = conform.buildTerrainConformUniforms(C, state!);
        expect(uniforms.u_conformDetailEnabled.value).toBe(1.0);
        const scale = uniforms.u_conformDetailUvScale.value;
        const offset = uniforms.u_conformDetailUvOffset.value;
        const dcx = detailGrid!.detailOffsetX!;
        const dcy = detailGrid!.detailOffsetY!;
        expect((dcx - detailGrid!.halfSpanX) * scale.x + offset.x).toBeCloseTo(0, 6);
        expect((dcx + detailGrid!.halfSpanX) * scale.x + offset.x).toBeCloseTo(1, 6);
        expect((dcy - detailGrid!.halfSpanY) * scale.y + offset.y).toBeCloseTo(0, 6);
        expect((dcy + detailGrid!.halfSpanY) * scale.y + offset.y).toBeCloseTo(1, 6);
    });

    it('refuses to apply without a WebGL context so callers can fall back to rigid fitting', () => {
        const tileset: any = { boundingSphere: { center: C.Cartesian3.fromDegrees(110, 30, 900), radius: 1000 } };
        const applied = conform.applyTilesetTerrainConform({
            tileset, viewer: { scene: {} }, Cesium: C,
            grid: { size: 3, cols: 3, rows: 3, deltas: new Float32Array(9), residualDeltas: new Float32Array(9),
                baselineOffset: 0, validCount: 9, coverage: 1,
                halfSpanX: 100, halfSpanY: 100, originLon: C.Math.toRadians(110), originLat: C.Math.toRadians(30),
                minDelta: 0, maxDelta: 0, maxAbsDelta: 0,
                spacingX: 100, spacingY: 100, spacing: 100, baseH: 900 },
        });
        expect(applied).toBeNull();
        expect(conform.getTilesetTerrainConform(tileset)).toBeUndefined();
    });

    it('disables dynamic culling and pads/restores tile bounding volumes for conform displacement', () => {
        const origHalfAxes = C.Matrix3.fromScale(new C.Cartesian3(200, 200, 10));
        const tile: any = {
            boundingVolume: {
                boundingVolume: {
                    center: C.Cartesian3.fromDegrees(108.42, 27.04, 0),
                    halfAxes: C.Matrix3.clone(origHalfAxes),
                },
                boundingSphere: { radius: 285 },
            },
            children: [],
        };
        const listeners = new Set<Function>();
        const tileset: any = {
            boundingSphere: { center: C.Cartesian3.fromDegrees(108.42, 27.04, 0), radius: 1000 },
            root: tile,
            tileLoad: { addEventListener: (fn: Function) => { listeners.add(fn); return () => listeners.delete(fn); } },
            dynamicScreenSpaceError: true,
            foveatedScreenSpaceError: true,
            cullRequestsWhileMoving: true,
            cullWithChildrenBounds: true,
            skipLevelOfDetail: true,
        };
        const applied = conform.applyTilesetTerrainConform({
            tileset, viewer: { scene: { context: {} } }, Cesium: C,
            grid: { size: 3, cols: 3, rows: 3, deltas: new Float32Array(9), residualDeltas: new Float32Array(9),
                baselineOffset: 500, validCount: 9, coverage: 1,
                halfSpanX: 1000, halfSpanY: 1000, originLon: C.Math.toRadians(108.42), originLat: C.Math.toRadians(27.04),
                minDelta: 300, maxDelta: 750, maxAbsDelta: 750,
                spacingX: 1000, spacingY: 1000, spacing: 1000, baseH: 0 },
        });
        expect(applied).not.toBeNull();
        expect(tileset.dynamicScreenSpaceError).toBe(false);
        expect(tileset.foveatedScreenSpaceError).toBe(false);
        expect(tileset.cullRequestsWhileMoving).toBe(false);
        expect(tileset.cullWithChildrenBounds).toBe(false);
        expect(tileset.skipLevelOfDetail).toBe(false);
        // 残差跨度 250m + 30m 缓冲 → 原 halfZ=10m 外扩至 290m，防止平视/微移误裁剪
        const paddedZ = Math.hypot(
            tile.boundingVolume.boundingVolume.halfAxes[6],
            tile.boundingVolume.boundingVolume.halfAxes[7],
            tile.boundingVolume.boundingVolume.halfAxes[8],
        );
        expect(paddedZ).toBeCloseTo(290, 4);
        expect(tile.boundingVolume.boundingSphere.radius).toBeGreaterThan(285);

        conform.clearTilesetTerrainConform(tileset);
        expect(listeners.size).toBe(0);
        const restoredZ = Math.hypot(
            tile.boundingVolume.boundingVolume.halfAxes[6],
            tile.boundingVolume.boundingVolume.halfAxes[7],
            tile.boundingVolume.boundingVolume.halfAxes[8],
        );
        expect(restoredZ).toBeCloseTo(10, 4);
        expect(tile.boundingVolume.boundingSphere.radius).toBeCloseTo(285, 4);
    });
});
