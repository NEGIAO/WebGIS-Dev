import { describe, expect, it, vi } from 'vitest';
import * as C from '../../node_modules/cesium/Source/Cesium.js';
import { collectTilesetBaseSamples } from '../../src/domains/cesium/composables/dataImport/loaders/tileset/tilesetLeafSampling';
import {
    estimateTerrainOffset, fitTilesetToTerrain, refitTilesetToTerrain, sampleTerrainElevationRange,
} from '../../src/domains/cesium/composables/dataImport/loaders/tileset/tilesetTerrainFit';
import { createTilesetGroundStrategy } from '../../src/domains/cesium/composables/terrain/strategies/tilesetGroundStrategy';

const regionVolume = (west = 110, east = 110.1, base = 16) => ({
    region: [C.Math.toRadians(west), C.Math.toRadians(30), C.Math.toRadians(east), C.Math.toRadians(30.1), base, base + 30],
});
const makeTileset = () => ({
    modelMatrix: C.Matrix4.fromTranslation(new C.Cartesian3(20, 30, 40)),
    boundingSphere: new C.BoundingSphere(C.Cartesian3.fromDegrees(110.05, 30.05, 16), 8000),
});
const makeViewer = () => ({ terrainProvider: { availability: {} }, scene: { requestRender: vi.fn() } });
const makeSamples = (count = 20) => Array.from({ length: count }, (_, index) => ({
    lonRad: C.Math.toRadians(110 + index * 0.01), latRad: C.Math.toRadians(30), baseH: 16, tight: true,
}));

describe('tileset terrain fit safety', () => {
    it('checks footprint corners and keeps the original transform when one large flat leaf spans rugged terrain', async () => {
        const tileset = makeTileset();
        const original = C.Matrix4.clone(tileset.modelMatrix);
        const warning = vi.fn();
        const namespace = { ...C, sampleTerrainMostDetailed: vi.fn(async (_provider: unknown, positions: C.Cartographic[]) =>
            positions.map((position) => new C.Cartographic(position.longitude, position.latitude,
                position.longitude < C.Math.toRadians(110.05) ? 100 : 400))) };
        const fit = await fitTilesetToTerrain({ tileset, viewer: makeViewer(), Cesium: namespace,
            rootJson: { root: { boundingVolume: regionVolume() } }, message: { warning } });
        expect(fit.baseSamples).toHaveLength(5);
        expect(fit.fitResidual).toMatchObject({ reason: 'terrain-relief', applied: false, span: 300 });
        expect(tileset.modelMatrix).toEqual(original);
        expect(fit.currentBaseHeight).toBe(16);
        expect(warning).toHaveBeenCalledTimes(1);
        expect(warning.mock.calls[0][0]).toContain('重新处理源数据高程');
    });

    it('still aligns a dataset whose varying source elevations already follow the terrain', async () => {
        const samples = makeSamples().map((sample, index) => ({ ...sample, baseH: index * 20 }));
        const tileset = makeTileset();
        const original = C.Matrix4.clone(tileset.modelMatrix);
        const record = { entity: tileset, terrainFitSamples: samples,
            tilesetGeo: { bottomH: 0, initialBaseHeight: 0 }, currentBaseHeight: 0 };
        const namespace = { ...C, sampleTerrainMostDetailed: vi.fn(async (_provider: unknown, positions: C.Cartographic[]) =>
            positions.map((position, index) => new C.Cartographic(position.longitude, position.latitude, samples[index].baseH + 25))) };
        expect(await refitTilesetToTerrain({ record, tileset, viewer: makeViewer(), Cesium: namespace })).toBe(true);
        expect(record.currentBaseHeight).toBe(25);
        expect(tileset.modelMatrix).not.toEqual(original);
        expect((record as any).fitResidual).toMatchObject({ span: 0, applied: true, reason: null });
    });

    it('does not let a safe-looking view estimate move the rest of the dataset into large residual errors', async () => {
        const tileset = makeTileset();
        const original = C.Matrix4.clone(tileset.modelMatrix);
        const record = { entity: tileset, terrainFitSamples: makeSamples(),
            tilesetGeo: { bottomH: 16, initialBaseHeight: 66 }, currentBaseHeight: 66 };
        const namespace = { ...C, sampleTerrainMostDetailed: vi.fn(async (_provider: unknown, positions: C.Cartographic[]) =>
            positions.map((position, index) => new C.Cartographic(position.longitude, position.latitude, index < 10 ? 100 : 400))) };
        const result = await createTilesetGroundStrategy().fit({ record, viewer: makeViewer(), Cesium: namespace,
            region: { west: 109.99, east: 110.095, south: 29.9, north: 30.1 } });
        expect(result).toMatchObject({ ok: false, reason: 'terrain-relief', detail: { regionApplied: true, span: 300 } });
        expect(tileset.modelMatrix).toEqual(original);
        expect(record.currentBaseHeight).toBe(66);
        expect(record.tilesetGeo.initialBaseHeight).toBe(66);
    });

    it('keeps the georeferenced pose of restore-3d tilesets instead of fitting them to terrain', async () => {
        const tileset = makeTileset();
        const original = C.Matrix4.clone(tileset.modelMatrix);
        const warning = vi.fn();
        const namespace = { ...C, sampleTerrainMostDetailed: vi.fn(async (_provider: unknown, positions: C.Cartographic[]) =>
            positions.map((position) => new C.Cartographic(position.longitude, position.latitude, 480))) };
        const georefRoot = {
            asset: { version: '1.1', extras: { georef: { scale_mode: 'metric_enu', altitude_m: 0, heading_deg: 0 } } },
            root: { transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
                boundingVolume: regionVolume(110, 110.1, 16), refine: 'ADD', geometricError: 0, content: { uri: 'model.glb' } },
        };
        const fit = await fitTilesetToTerrain({ tileset, viewer: makeViewer(), Cesium: namespace,
            rootJson: georefRoot, message: { warning } });
        expect(tileset.modelMatrix).toEqual(original);
        expect(fit.baseSamples).toEqual([]);
        expect(fit.fitResidual).toBeNull();
        expect(fit.currentBaseHeight).toBe(16);
        expect(namespace.sampleTerrainMostDetailed).not.toHaveBeenCalled();
        expect(warning).not.toHaveBeenCalled();
    });

    it('refuses to refit or terrain-fit a georeferenced tileset record', async () => {
        const tileset = makeTileset();
        const original = C.Matrix4.clone(tileset.modelMatrix);
        const namespace = { ...C, sampleTerrainMostDetailed: vi.fn() };
        const record = { entity: tileset, georeferenced: true, terrainFitSamples: makeSamples(),
            tilesetGeo: { bottomH: 16, initialBaseHeight: 16 }, currentBaseHeight: 16 };

        expect(await refitTilesetToTerrain({ record, tileset, viewer: makeViewer(), Cesium: namespace })).toBe(false);
        const result = await createTilesetGroundStrategy().fit({ record, viewer: makeViewer(), Cesium: namespace });
        expect(result).toMatchObject({ ok: false, reason: 'georeferenced' });
        expect(tileset.modelMatrix).toEqual(original);
        expect(record.currentBaseHeight).toBe(16);
        expect(namespace.sampleTerrainMostDetailed).not.toHaveBeenCalled();
    });

    it('reports sparse view samples without silently falling back to a global fit', async () => {
        const namespace = { ...C, sampleTerrainMostDetailed: vi.fn() };
        const result = await estimateTerrainOffset(makeSamples(), makeViewer(), namespace,
            { region: { west: 109.99, east: 110.025, south: 29, north: 31 } });
        expect(result?.residual).toMatchObject({ reason: 'insufficient-region-samples', applied: false, count: 3 });
        expect(namespace.sampleTerrainMostDetailed).not.toHaveBeenCalled();
    });

    it('accepts a view crossing the antimeridian and uses wrapped region centers', async () => {
        const namespace = { ...C, sampleTerrainMostDetailed: vi.fn(async (_provider: unknown, positions: C.Cartographic[]) =>
            positions.map((position) => new C.Cartographic(position.longitude, position.latitude, 16))) };
        const { samples } = await collectTilesetBaseSamples({ tileset: makeTileset(), Cesium: namespace,
            rootJson: { root: { boundingVolume: regionVolume(179, -179) } } });
        expect(Math.abs(samples[0].lonRad)).toBeCloseTo(Math.PI, 10);
        const result = await estimateTerrainOffset(samples, makeViewer(), namespace,
            { region: { west: 178, east: -178, south: 29, north: 31 } });
        expect(result?.residual).toMatchObject({ reason: null, regionApplied: true, span: 0 });
    });

    it('refuses to align the entire data extent from a small surviving subset of terrain samples', async () => {
        const namespace = { ...C, sampleTerrainMostDetailed: vi.fn(async (_provider: unknown, positions: C.Cartographic[]) =>
            positions.map((position, index) => new C.Cartographic(position.longitude, position.latitude, index < 8 ? 200 : NaN))) };
        const result = await estimateTerrainOffset(makeSamples(), makeViewer(), namespace);
        expect(result?.residual).toMatchObject({ reason: 'insufficient-terrain-samples', coverage: 0.4, applied: false });
    });

    it('reports weighted probe fractions with a one-meter tolerance rather than claiming exact buried area', async () => {
        const samples = makeSamples(3).map((sample, index) => ({ ...sample, weight: index === 2 ? 8 : 1 }));
        const namespace = { ...C, sampleTerrainMostDetailed: vi.fn(async (_provider: unknown, positions: C.Cartographic[]) =>
            positions.map((position, index) => new C.Cartographic(position.longitude, position.latitude, 16 + index * 20))) };
        const result = await estimateTerrainOffset(samples, makeViewer(), namespace, { quantile: 0 });
        expect(result?.residual).toMatchObject({ embedRate: 0.9, floatRate: 0, maxEmbed: 40, reason: null });
    });

    it('bounds footprint probing for large trees', async () => {
        const children = Array.from({ length: 1000 }, (_, index) => ({ boundingVolume: regionVolume(110 + index * .001, 110 + index * .0015) }));
        const { samples } = await collectTilesetBaseSamples({ tileset: makeTileset(), Cesium: C,
            rootJson: { root: { children } } });
        expect(samples.length).toBeLessThanOrEqual(256);
        expect(samples.length).toBeGreaterThan(200);
    });

    it('keeps fallback elevation diagnostics within the same 256-point budget', async () => {
        const namespace = { ...C, sampleTerrainMostDetailed: vi.fn(async (_provider: unknown, positions: C.Cartographic[]) =>
            positions.map((position) => new C.Cartographic(position.longitude, position.latitude, 0))) };
        const range = await sampleTerrainElevationRange(makeTileset(), makeViewer(), namespace);
        expect(range).toEqual({ min: 0, max: 0, centerHeight: 0 });
        expect(namespace.sampleTerrainMostDetailed.mock.calls[0][1]).toHaveLength(256);
    });
});
