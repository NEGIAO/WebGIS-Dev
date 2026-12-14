import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNonGeorefTiffLayerFactory } from '../../src/domains/ol/data-import/raster/nonGeorefTiffLayer';
import { createRasterSamplers } from '../../src/domains/ol/data-import/raster/rasterSamplers';
import { readRasterPreview } from '../../src/domains/common/data-import/rasterPreview';

vi.mock('ol/layer/Image', () => ({ default: class { source: any; constructor(options: any) { this.source = options.source; } getSource() { return this.source; } } }));
vi.mock('ol/source/ImageStatic', () => ({ default: class { options: any; constructor(options: any) { this.options = options; } once() {} } }));
vi.mock('@common/data-import/rasterPreview', () => ({ rasterPreviewSize: () => ({ width: 2, height: 1 }), readRasterPreview: vi.fn(async () => [new Float32Array([10, 20])]) }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('non georeferenced raster preview semantics', () => {
    it.each([1, 100])('keeps original extent and exact source pixels with %i source bands', async (bandCount) => {
        const image = { getWidth: () => 10000, getHeight: () => 5000, getSamplesPerPixel: () => bandCount,
            readRasters: vi.fn(async () => [new Float32Array([777])]) };
        let record: any;
        const view = { getCenter: () => [0, 0], getResolution: () => 2, getProjection: () => 'EPSG:3857' };
        const mapInstance = { value: { getView: () => view, addLayer: vi.fn() } };
        const samplers = createRasterSamplers({ mapInstance, userDataLayers: [], reportImportProgress() {}, message: {} });
        vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => ({ putImageData() {} }), toBlob: (callback: (blob: Blob) => void) => callback(new Blob(['png'])) }) });
        vi.stubGlobal('ImageData', class { constructor(_data: any, _width: number, _height: number) {} });
        vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview');
        const api = createNonGeorefTiffLayerFactory({ mapInstance, initialView: { center: [0, 0] }, message: { warning() {} },
            reportImportProgress() {}, addManagedLayerRecord: (value) => { record = value; return 'raster'; },
            buildStandardLayerItem: (value) => value, getGeotiffFromBlob: async () => async () => ({ getImage: async () => image }), getPool: async () => null,
            createRasterSampler: samplers.createRasterSampler, createExtentRasterSampler: samplers.createExtentRasterSampler,
            buildRgbaFromBands: async () => new Uint8ClampedArray(8), projectExtentToMapView: (extent) => extent });
        expect(await api.createNonGeorefTiffLayer({ blob: new Blob(['tif']), name: 'large', type: 'tif', alertMessage: '' })).toBe('raster');
        expect(record.metadata.sourceExtent).toEqual([-10000, -5000, 10000, 5000]);
        expect(record.metadata).toMatchObject({ sourceWidth: 10000, sourceHeight: 5000, previewWidth: 2, previewHeight: 1, rasterBandCount: bandCount });
        expect(vi.mocked(readRasterPreview).mock.lastCall?.[1]).toEqual(bandCount > 4 ? { samples: [0, 1, 2] } : {});
        const pixel = await record.metadata.rasterSampler([0, 0], 'EPSG:3857');
        expect(image.readRasters).toHaveBeenCalledExactlyOnceWith({ window: [5000, 2500, 5001, 2501] });
        expect(pixel.values).toEqual([777]);
        expect(pixel.allNoData).toBe(false);
    });
});
