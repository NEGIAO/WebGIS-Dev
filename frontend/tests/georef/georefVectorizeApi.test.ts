import { describe, expect, it, vi } from 'vitest';

const post = vi.hoisted(() => vi.fn());

vi.mock('../../src/api/backend', () => ({
    default: { post, get: vi.fn() },
}));

import {
    apiGeorefVectorize,
    apiGeorefVectorizeInspect,
    type GeorefRestoreProgress,
} from '../../src/api/georef';
import { UPLOAD_REQUEST_TIMEOUT_MS } from '../../src/config/publicRuntime';
import { parseVectorizeClassHeader } from '../../src/domains/common/data-import/utils/georefVectorizeUtils';

describe('georef vectorize API wrappers', () => {
    it('posts inspect form-data with multipart safety and abort signal', async () => {
        post.mockReset();
        post.mockResolvedValueOnce({ status: 'success', has_georef: true, palette: [] });
        const form = new FormData();
        const controller = new AbortController();

        await apiGeorefVectorizeInspect(form, { max_colors: 16 }, controller.signal);

        const [url, body, config] = post.mock.calls.at(-1)!;
        expect(url).toBe('/api/georef/vectorize/inspect');
        expect(body).toBe(form);
        expect(config.params).toEqual({ max_colors: 16 });
        expect(config.timeout).toBe(UPLOAD_REQUEST_TIMEOUT_MS);
        expect(config.headers['Content-Type']).toBeNull();
        expect(config.signal).toBe(controller.signal);
    });

    it('posts vectorize form-data as blob and reports upload/download progress', async () => {
        post.mockReset();
        post.mockResolvedValueOnce({ data: new Blob(), headers: {} });
        const events: GeorefRestoreProgress[] = [];
        const form = new FormData();

        await apiGeorefVectorize(form, (detail) => events.push(detail));

        const [url, body, config] = post.mock.calls.at(-1)!;
        expect(url).toBe('/api/georef/vectorize');
        expect(body).toBe(form);
        expect(config.responseType).toBe('blob');
        expect(config.timeout).toBe(UPLOAD_REQUEST_TIMEOUT_MS);
        expect(config.headers['Content-Type']).toBeNull();

        config.onUploadProgress({ loaded: 512, total: 1024 });
        config.onDownloadProgress({ loaded: 4096 });
        expect(events).toEqual([
            { phase: 'upload', loaded: 512, total: 1024 },
            { phase: 'download', loaded: 4096 },
        ]);
    });

    it('decodes URL-encoded X-Georef-Vectorize-Classes header safely', () => {
        const raw = encodeURIComponent(JSON.stringify([
            { class: 'building', class_cn: '建筑', color: '#EFF1EC', count: 12, area_m2: 1450.5 },
        ]));
        expect(parseVectorizeClassHeader(raw)).toEqual([
            { class: 'building', class_cn: '建筑', color: '#eff1ec', count: 12, area_m2: 1450.5 },
        ]);
        expect(parseVectorizeClassHeader('not-valid')).toEqual([]);
        expect(parseVectorizeClassHeader(null)).toEqual([]);
    });
});
