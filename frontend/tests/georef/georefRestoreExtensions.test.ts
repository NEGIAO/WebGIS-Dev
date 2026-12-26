import { describe, expect, it, vi } from 'vitest';

const post = vi.hoisted(() => vi.fn());
const get = vi.hoisted(() => vi.fn());

vi.mock('../../src/api/backend', () => ({
    default: { post, get },
}));

import {
    apiGeorefDownloadStaged,
    apiGeorefRestoreModel3d,
    apiGeorefRestoreStaged,
    type GeorefRestoreProgress,
} from '../../src/api/georef';
import { UPLOAD_REQUEST_TIMEOUT_MS } from '../../src/config/publicRuntime';

describe('extended Georef restore APIs', () => {
    it('posts staged raster restore with defer_download=true and upload progress', async () => {
        post.mockReset();
        post.mockResolvedValueOnce({ status: 'success', raster_id: 'abc' });
        const events: GeorefRestoreProgress[] = [];
        const form = new FormData();

        await apiGeorefRestoreStaged(form, (detail) => events.push(detail));

        const [url, body, config] = post.mock.calls.at(-1)!;
        expect(url).toBe('/api/georef/restore');
        expect(body).toBe(form);
        expect(config.params).toEqual({ defer_download: true });
        expect(config.timeout).toBe(UPLOAD_REQUEST_TIMEOUT_MS);
        expect(config.headers['Content-Type']).toBeNull();
        expect(config.responseType).toBeUndefined();

        config.onUploadProgress({ loaded: 128, total: 512 });
        expect(events).toEqual([{ phase: 'upload', loaded: 128, total: 512 }]);
    });

    it('downloads a staged raster by id as blob with download progress', async () => {
        get.mockReset();
        get.mockResolvedValueOnce({ data: new Blob(), headers: {} });
        const events: GeorefRestoreProgress[] = [];

        await apiGeorefDownloadStaged('a1b2c3d4', (detail) => events.push(detail));

        const [url, config] = get.mock.calls.at(-1)!;
        expect(url).toBe('/api/georef/staged/a1b2c3d4/download');
        expect(config.responseType).toBe('blob');
        expect(config.timeout).toBe(UPLOAD_REQUEST_TIMEOUT_MS);

        config.onDownloadProgress({ loaded: 2048, total: 4096 });
        expect(events).toEqual([{ phase: 'download', loaded: 2048, total: 4096 }]);
    });

    it('posts GLB anchoring params and forwards upload/download progress', async () => {
        post.mockReset();
        post.mockResolvedValueOnce({ data: new Blob(), headers: {} });
        const events: GeorefRestoreProgress[] = [];
        const form = new FormData();
        await apiGeorefRestoreModel3d(form, {
            scale_mode: 'canvas_fit',
            altitude_m: 12.5,
            heading_deg: 30,
        }, (detail) => events.push(detail));

        const [url, body, config] = post.mock.calls.at(-1)!;
        expect(url).toBe('/api/georef/restore-3d');
        expect(body).toBe(form);
        expect(config.params).toEqual({
            scale_mode: 'canvas_fit',
            altitude_m: 12.5,
            heading_deg: 30,
        });
        expect(config.timeout).toBe(UPLOAD_REQUEST_TIMEOUT_MS);
        expect(config.responseType).toBe('blob');
        expect(config.headers['Content-Type']).toBeNull();

        config.onUploadProgress({ loaded: 256, total: 1024 });
        config.onDownloadProgress({ loaded: 2048 });
        expect(events).toEqual([
            { phase: 'upload', loaded: 256, total: 1024 },
            { phase: 'download', loaded: 2048 },
        ]);
    });

    it('omits unset options instead of sending undefined/NaN query values', async () => {
        post.mockReset();
        post.mockResolvedValueOnce({ data: new Blob(), headers: {} });
        await apiGeorefRestoreModel3d(new FormData(), {
            altitude_m: Number.NaN,
            heading_deg: undefined,
        });

        expect(post.mock.calls.at(-1)![2].params).toEqual({});
    });
});
