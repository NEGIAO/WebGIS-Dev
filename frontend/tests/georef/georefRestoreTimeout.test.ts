import { describe, expect, it, vi } from 'vitest';

const post = vi.hoisted(() => vi.fn());

vi.mock('../../src/api/backend', () => ({
    default: { post, get: vi.fn() },
}));

import { apiGeorefRestore } from '../../src/api/georef';
import { BACKEND_REQUEST_TIMEOUT_MS, UPLOAD_REQUEST_TIMEOUT_MS } from '../../src/config/publicRuntime';

describe('apiGeorefRestore timeout', () => {
    it('uses the long upload timeout instead of the 20s global backend timeout', async () => {
        post.mockResolvedValueOnce({ data: new Blob(), headers: {} });
        const form = new FormData();
        await apiGeorefRestore(form);

        expect(post).toHaveBeenCalledTimes(1);
        const [url, body, config] = post.mock.calls[0];
        expect(url).toBe('/api/georef/restore');
        expect(body).toBe(form);
        expect(config.timeout).toBe(UPLOAD_REQUEST_TIMEOUT_MS);
        expect(config.timeout).toBeGreaterThanOrEqual(180_000);
        expect(config.timeout).not.toBe(BACKEND_REQUEST_TIMEOUT_MS);
        expect(config.responseType).toBe('blob');
        // 必须置 null，让浏览器自动生成 multipart boundary
        expect(config.headers['Content-Type']).toBeNull();
    });

    it('reports upload and download progress with loaded/total bytes', async () => {
        post.mockResolvedValueOnce({ data: new Blob(), headers: {} });
        const events: Array<Record<string, unknown>> = [];
        await apiGeorefRestore(new FormData(), (detail) => events.push({ ...detail }));

        const config = post.mock.calls[0][2];
        config.onUploadProgress({ loaded: 1024, total: 2048 });
        config.onUploadProgress({ loaded: 512 });
        config.onDownloadProgress({ loaded: 4096, total: 8192 });
        expect(events).toEqual([
            { phase: 'upload', loaded: 1024, total: 2048 },
            // 浏览器未给 total 时不写入该键，调用方可用本地文件大小兜底
            { phase: 'upload', loaded: 512 },
            { phase: 'download', loaded: 4096, total: 8192 },
        ]);
        expect('total' in events[1]).toBe(false);
    });
});
