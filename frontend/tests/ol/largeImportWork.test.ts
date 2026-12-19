import { describe, expect, it, vi } from 'vitest';
import { executeImport } from '../../src/domains/common/data-import/pipeline';
import { readGeoJsonCooperatively } from '../../src/domains/ol/data-import/vector/cooperativeGeoJson';
import { readInitialRasterRange } from '../../src/domains/ol/data-import/raster/rasterStatistics';
import { buildSingleBandColorExpression } from '../../src/domains/ol/data-import/raster/rasterLayerFactory';

describe('large OL import work budgets', () => {
    it('keeps feature order, properties and projection while yielding between feature batches', async () => {
        const input = { type: 'FeatureCollection', features: Array.from({ length: 900 }, (_, id) => ({
            type: 'Feature', id, properties: { name: `feature-${id}` }, geometry: { type: 'Point', coordinates: [1, 1] },
        })) };
        let yields = 0;
        const report = vi.fn();
        const features = await readGeoJsonCooperatively(input, { dataProjection: 'EPSG:4326', featureProjection: 'EPSG:3857' }, {
            assertCurrent() {}, reportProgress: report, async yieldToMain() { yields++; },
        } as any, 9000);
        expect(yields).toBeGreaterThan(1);
        expect(features).toHaveLength(900);
        expect(features.map((feature) => feature.getId())).toEqual(input.features.map((feature) => feature.id));
        expect(features[899].get('name')).toBe('feature-899');
        expect((features[0].getGeometry() as any).getCoordinates()[0]).toBeCloseTo(111319.49, 1);
        expect(report).toHaveBeenLastCalledWith({ loaded: 9000, total: 9000, unit: 'bytes' });
    });

    it('cancels at a feature batch boundary before creating or committing a layer', async () => {
        const controller = new AbortController();
        const input = { type: 'FeatureCollection', features: Array.from({ length: 900 }, () => ({ type: 'Feature', properties: {}, geometry: null })) };
        let yields = 0;
        const commit = vi.fn();
        const result = await executeImport({ engine: 'ol', sceneId: 'large-batch-cancel', displayName: 'large', source: { kind: 'test' }, signal: controller.signal, feedback: { kind: 'inline', consume: () => true } }, async (context) => {
            const originalYield = context.yieldToMain;
            context.yieldToMain = async () => { if (++yields === 2) controller.abort(); await originalYield(); };
            await readGeoJsonCooperatively(input, {}, context);
            commit();
        });
        expect(result.status).toBe('cancelled');
        expect(commit).not.toHaveBeenCalled();
        expect(yields).toBe(2);
    });

    it('bounds initial contrast reads independently of full raster pixel count', async () => {
        const readRasters = vi.fn(async ({ window }: { window: number[] }) => new Float32Array((window[2] - window[0]) * (window[3] - window[1])).fill(15));
        const range = await readInitialRasterRange({ getWidth: () => 100000, getHeight: () => 100000, readRasters }, -9999);
        expect(range).toMatchObject({ estimated: true, nodataValue: -9999, min: 15 });
        expect(readRasters).toHaveBeenCalledTimes(16);
        const pixels = readRasters.mock.calls.reduce((total, [{ window }]) => total + (window[2] - window[0]) * (window[3] - window[1]), 0);
        expect(pixels).toBeLessThanOrEqual(65536);
        expect(readRasters.mock.calls[0][0].window.slice(0, 2)).toEqual([0, 0]);
        expect(readRasters.mock.calls.at(-1)?.[0].window.slice(2)).toEqual([100000, 100000]);
    });

    it('does not hide real values outside an estimated contrast range', () => {
        const expression = buildSingleBandColorExpression({ stretchRange: { min: 10, max: 20, estimated: true }, nodataValue: -9999 });
        expect(expression[0]).toBe('case');
        expect(expression[1]).toEqual(['any', ['==', ['band', 1], -9999]]);
        const withoutNodata = buildSingleBandColorExpression({ stretchRange: { min: 10, max: 20, estimated: true } });
        expect(withoutNodata[0]).toBe('interpolate');
    });

    it('stops reading raster windows after cancellation', async () => {
        const controller = new AbortController();
        const readRasters = vi.fn(async () => { controller.abort(); return new Float32Array(4096); });
        await expect(readInitialRasterRange({ getWidth: () => 10000, getHeight: () => 10000, readRasters }, null, undefined, {
            signal: controller.signal, assertCurrent: () => controller.signal.throwIfAborted(), reportProgress() {}, async yieldToMain() {},
        } as any)).rejects.toMatchObject({ name: 'AbortError' });
        expect(readRasters).toHaveBeenCalledOnce();
    });
});
