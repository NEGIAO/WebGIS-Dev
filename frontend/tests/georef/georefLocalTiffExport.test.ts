import { beforeEach, describe, expect, it, vi } from 'vitest';
import { computed } from 'vue';
import JSZip from 'jszip';

const mockApiFromGeoTiff = vi.fn();
const mockDownload = vi.fn();

vi.mock('@/api/georef', () => ({
    apiGeorefFromGeoTiff: (...args: any[]) => mockApiFromGeoTiff(...args),
}));

vi.mock('@common/utils/browserDownload', () => ({
    triggerBrowserDownload: (...args: any[]) => mockDownload(...args),
}));

vi.mock('@common/data-import/yieldUi', () => ({
    withImportMask: (_label: string, fn: () => Promise<any>) => fn(),
}));

vi.mock('@common/ui/loading', () => ({
    setLoadingProgressDetail: vi.fn(),
}));

import { useGeorefTiffSource } from '../../src/domains/common/data-import/composables/useGeorefTiffSource';

const SAMPLE_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function makeResult(includePng: boolean) {
    return {
        status: 'success',
        image_base64: includePng ? SAMPLE_PNG_BASE64 : '',
        image_filename: 'drone.png',
        metadata_filename: 'drone.georef.json',
        metadata: {
            version: 1,
            crs: 'EPSG:32649',
            crs_wkt: 'PROJCS["UTM49N"]',
            x0: 500000,
            y0: 3850000,
            width_m: 120,
            height_m: 90,
            out_w: 1200,
            out_h: 900,
            bbox_4326: [113.9, 34.8, 113.91, 34.81],
            basemap_name: 'drone',
            exported_at: '2026-12-26T10:00:00+08:00',
        },
        info: {
            native_w: 1200,
            native_h: 900,
            out_w: 1200,
            out_h: 900,
            band_count: 3,
            has_alpha: false,
            crs: 'EPSG:32649',
            bbox_4326: [113.9, 34.8, 113.91, 34.81],
            resolution_m: 0.1,
            ground_width_m: 120,
            ground_height_m: 90,
            resampled: false,
            north_up_warped: false,
        },
    };
}

function createHarness() {
    const message = { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() } as any;
    const onExtracted = vi.fn();
    const ctrl = useGeorefTiffSource({
        outputBase: computed(() => ''),
        isUnmounted: () => false,
        message,
        t: (key: string) => key,
        onExtracted,
    });
    return { ctrl, message, onExtracted };
}

beforeEach(() => {
    vi.clearAllMocks();
});

describe('useGeorefTiffSource', () => {
    it('extracts .georef.json only without requesting PNG pixels', async () => {
        mockApiFromGeoTiff.mockResolvedValue(makeResult(false));
        const { ctrl, message, onExtracted } = createHarness();
        ctrl.acceptLocalTifFile(new File([new Uint8Array([0x49, 0x49, 0x2a, 0x00])], 'drone.tif', { type: 'image/tiff' }));
        ctrl.selectExportMode('jsonOnly');

        await ctrl.extractFromLocalTif();

        const formData = mockApiFromGeoTiff.mock.calls[0][0] as FormData;
        expect(formData.get('include_png')).toBe('false');
        expect(mockDownload).toHaveBeenCalledTimes(1);
        expect(mockDownload.mock.calls[0][1]).toBe('drone.georef.json');
        expect(onExtracted).toHaveBeenCalledTimes(1);
        expect(onExtracted.mock.calls[0][0].pngBlob).toBeNull();
        expect(onExtracted.mock.calls[0][0].zipBlob).toBeNull();
        expect(onExtracted.mock.calls[0][0].estimate.out_w).toBe(1200);
        expect(message.success).toHaveBeenCalledWith('georef.extractJsonSuccess');
    });

    it('packages PNG and .georef.json into a ZIP bundle in zip mode', async () => {
        mockApiFromGeoTiff.mockResolvedValue(makeResult(true));
        const { ctrl, message, onExtracted } = createHarness();
        ctrl.acceptLocalTifFile(new File([new Uint8Array([0x49, 0x49, 0x2a, 0x00])], 'drone.tiff', { type: 'image/tiff' }));
        ctrl.selectExportMode('zip');

        await ctrl.extractFromLocalTif();

        const formData = mockApiFromGeoTiff.mock.calls[0][0] as FormData;
        expect(formData.get('include_png')).toBe('true');
        expect(mockDownload).toHaveBeenCalledTimes(1);
        expect(mockDownload.mock.calls[0][1]).toBe('drone.zip');
        const zipBlob = mockDownload.mock.calls[0][0] as Blob;
        const zip = await JSZip.loadAsync(await zipBlob.arrayBuffer());
        expect(Object.keys(zip.files).sort()).toEqual(['drone.georef.json', 'drone.png']);
        expect(onExtracted.mock.calls[0][0].pngBlob).toBeInstanceOf(Blob);
        expect(onExtracted.mock.calls[0][0].zipBlob).toBeInstanceOf(Blob);
        expect(message.success).toHaveBeenCalledWith('georef.exportZipSuccess');
    });

    it('downloads georeferenced PNG directly in png mode', async () => {
        mockApiFromGeoTiff.mockResolvedValue(makeResult(true));
        const { ctrl, message, onExtracted } = createHarness();
        ctrl.acceptLocalTifFile(new File([new Uint8Array([0x49, 0x49, 0x2a, 0x00])], 'drone.tif', { type: 'image/tiff' }));
        ctrl.selectExportMode('png');

        await ctrl.extractFromLocalTif();

        expect(mockDownload).toHaveBeenCalledTimes(1);
        expect(mockDownload.mock.calls[0][1]).toBe('drone.png');
        expect(onExtracted.mock.calls[0][0].zipBlob).toBeNull();
        expect(message.success).toHaveBeenCalledWith('georef.exportSuccess');
    });

    it('rejects non-TIFF files and files over 64MB without calling the backend', () => {
        const { ctrl, message } = createHarness();
        ctrl.acceptLocalTifFile(new File([new Uint8Array([1, 2, 3])], 'photo.png', { type: 'image/png' }));
        expect(ctrl.localTifFile.value).toBeNull();
        expect(ctrl.localTifError.value).toBe('georef.errLocalTifType');
        expect(message.error).toHaveBeenCalledWith('georef.errLocalTifType');

        const huge = new File([new Uint8Array([1])], 'huge.tif', { type: 'image/tiff' });
        Object.defineProperty(huge, 'size', { value: 65 * 1024 * 1024 });
        ctrl.acceptLocalTifFile(huge);
        expect(ctrl.localTifFile.value).toBeNull();
        expect(ctrl.localTifError.value).toBe('georef.errLocalTifSize');
        expect(mockApiFromGeoTiff).not.toHaveBeenCalled();
    });
});
