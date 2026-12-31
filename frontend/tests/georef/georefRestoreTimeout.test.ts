import { describe, expect, it, vi } from 'vitest';

const post = vi.hoisted(() => vi.fn());

vi.mock('../../src/api/backend', () => ({
    default: { post, get: vi.fn() },
}));

import { apiGeorefAiGenerate, apiGeorefRestore } from '../../src/api/georef';
import {
    AGENT_REQUEST_TIMEOUT_MS,
    BACKEND_REQUEST_TIMEOUT_MS,
    GEOREF_AI_REQUEST_TIMEOUT_MS,
    UPLOAD_REQUEST_TIMEOUT_MS,
} from '../../src/config/publicRuntime';

describe('apiGeorefRestore & doubled runtime timeouts', () => {
    it('aligns doubled timeouts with frontend strictly exceeding backend API timeouts', async () => {
        expect(BACKEND_REQUEST_TIMEOUT_MS).toBe(40_000);
        expect(UPLOAD_REQUEST_TIMEOUT_MS).toBe(360_000);
        expect(GEOREF_AI_REQUEST_TIMEOUT_MS).toBe(480_000);
        expect(GEOREF_AI_REQUEST_TIMEOUT_MS).toBeGreaterThan(360_000);
        expect(AGENT_REQUEST_TIMEOUT_MS).toBe(180_000);
        expect(AGENT_REQUEST_TIMEOUT_MS).toBeGreaterThan(90_000);

        post.mockResolvedValueOnce({ data: { status: 'success' }, headers: {} });
        await apiGeorefAiGenerate(new FormData());
        expect(post.mock.calls[0][2].timeout).toBe(GEOREF_AI_REQUEST_TIMEOUT_MS);
        post.mockClear();
    });

    it('uses the long upload timeout instead of the 40s global backend timeout', async () => {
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
