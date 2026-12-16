import { describe, expect, it, vi } from 'vitest';

const post = vi.hoisted(() => vi.fn());

vi.mock('../../src/api/backend', () => ({
    default: { post, get: vi.fn() },
}));

import {
    apiGeorefRestoreModel3d,
    apiGeorefRestoreVector,
    type GeorefRestoreProgress,
} from '../../src/api/georef';
import { UPLOAD_REQUEST_TIMEOUT_MS } from '../../src/config/publicRuntime';

function stubResponse() {
    post.mockReset();
    post.mockResolvedValueOnce({ data: new Blob(), headers: {} });
}

function lastCall() {
    const call = post.mock.calls.at(-1);
    expect(call, 'backend post was not called').toBeTruthy();
    return { url: call![0], body: call![1], config: call![2] as Record<string, any> };
}

describe('extended Georef restore APIs', () => {
    it('posts local GeoJSON with coordinate-space params and multipart safety', async () => {
        stubResponse();
        const form = new FormData();
        await apiGeorefRestoreVector(form, {
            coord_space: 'normalized_1000',
            source_w: 1280,
            source_h: 960,
        });

        const { url, body, config } = lastCall();
        expect(url).toBe('/api/georef/restore-vector');
        expect(body).toBe(form);
        expect(config.params).toEqual({
            coord_space: 'normalized_1000',
            source_w: 1280,
            source_h: 960,
        });
        expect(config.timeout).toBe(UPLOAD_REQUEST_TIMEOUT_MS);
        expect(config.responseType).toBe('blob');
        expect(config.headers['Content-Type']).toBeNull();
    });

    it('posts GLB anchoring params and forwards upload/download progress', async () => {
        stubResponse();
        const events: GeorefRestoreProgress[] = [];
        const form = new FormData();
        await apiGeorefRestoreModel3d(form, {
            scale_mode: 'canvas_fit',
            altitude_m: 12.5,
            heading_deg: 30,
        }, (detail) => events.push(detail));

        const { url, body, config } = lastCall();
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
        stubResponse();
        await apiGeorefRestoreModel3d(new FormData(), {
            altitude_m: Number.NaN,
            heading_deg: undefined,
        });

        expect(lastCall().config.params).toEqual({});
    });
});
