import { describe, expect, it } from 'vitest';
import { readErrorPayload } from '@/api/blobError';
import backendAPI from '@/api/backend/client';
import { formatBackendFallbackReason } from '@common/data-import/crs/rasterReproject';

const QUOTA_402_BODY = {
    code: 402,
    detail_code: 'QUOTA_EXCEEDED',
    message: '今日 API 调用额度已用完 (100/100)。登录/注册账号可提升至 1000 次/日。',
    data: null,
    detail: {
        limit: 100,
        used: 100,
        remaining: 0,
        role: 'guest',
        can_upgrade: true,
        registered_limit: 1000,
    },
};

function encodeJsonBuffer(payload: unknown): ArrayBuffer {
    const encoded = new TextEncoder().encode(JSON.stringify(payload));
    return encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
}

describe('blobError & arraybuffer 402 parsing', () => {
    it('parses structured JSON from a typeless Blob without truncating to raw JSON', async () => {
        const rawBytes = new TextEncoder().encode(JSON.stringify(QUOTA_402_BODY));
        const typelessBlob = new Blob([rawBytes]);
        const result = await readErrorPayload(typelessBlob, 402, 'zh-CN');

        expect(result.message).toBe(QUOTA_402_BODY.message);
        expect(result.message).not.toContain('{"code"');
        expect(result.detailCode).toBe('QUOTA_EXCEEDED');
        expect(result.json?.detail).toEqual(QUOTA_402_BODY.detail);
    });

    it('parses structured JSON directly from an ArrayBuffer', async () => {
        const buf = encodeJsonBuffer(QUOTA_402_BODY);
        const result = await readErrorPayload(buf, 402, 'zh-CN');

        expect(result.message).toBe(QUOTA_402_BODY.message);
        expect(result.detailCode).toBe('QUOTA_EXCEEDED');
        expect(result.json?.detail).toEqual(QUOTA_402_BODY.detail);
    });

    it('keeps truncated snippet fallback for truly non-JSON HTML/text blobs', async () => {
        const htmlBlob = new Blob(['<html><body>Bad Gateway</body></html>'], { type: 'text/html' });
        const result = await readErrorPayload(htmlBlob, 502, 'zh-CN');

        expect(result.message).toBe('[502] <html><body>Bad Gateway</body></html>');
        expect(result.detailCode).toBe('');
        expect(result.json).toBeUndefined();
    });

    it('preserves structured quota payload in backendAPI interceptor for arraybuffer 402 responses', async () => {
        const buf = encodeJsonBuffer(QUOTA_402_BODY);
        const responseInterceptor = (backendAPI.interceptors.response as any).handlers.find(
            (h: any) => typeof h?.rejected === 'function',
        );
        expect(responseInterceptor).toBeTruthy();

        const rejectedErr = await responseInterceptor
            .rejected({
                config: { url: '/api/geo/raster/reproject', responseType: 'arraybuffer', silent: true },
                response: {
                    status: 402,
                    headers: { 'content-type': 'application/json' },
                    data: buf,
                },
            })
            .catch((e: any) => e);

        expect(rejectedErr.status).toBe(402);
        expect(rejectedErr.isQuotaExceeded).toBe(true);
        expect(rejectedErr.detailCode).toBe('QUOTA_EXCEEDED');
        expect(rejectedErr.message).toBe(QUOTA_402_BODY.message);
        expect(rejectedErr.message).not.toContain('{"code"');
        expect(rejectedErr.quota).toMatchObject({
            limit: 100,
            used: 100,
            remaining: 0,
            role: 'guest',
            can_upgrade: true,
            registered_limit: 1000,
        });
    });

    it('strips trailing punctuation in formatBackendFallbackReason to avoid 。，', () => {
        expect(
            formatBackendFallbackReason({
                file: null,
                error: '今日 API 调用额度已用完（100/100）。',
                status: 402,
            }),
        ).toBe('今日 API 调用额度已用完（100/100）');
    });

    it('preserves structured quota payload in backendAPI interceptor for Uint8Array 402 responses', async () => {
        const view = new TextEncoder().encode(JSON.stringify(QUOTA_402_BODY));
        const responseInterceptor = (backendAPI.interceptors.response as any).handlers.find(
            (h: any) => typeof h?.rejected === 'function',
        );
        expect(responseInterceptor).toBeTruthy();

        const rejectedErr = await responseInterceptor
            .rejected({
                config: { url: '/api/geo/raster/reproject', responseType: 'arraybuffer', silent: true },
                response: {
                    status: 402,
                    headers: { 'content-type': 'application/json' },
                    data: view,
                },
            })
            .catch((e: any) => e);

        expect(rejectedErr.status).toBe(402);
        expect(rejectedErr.isQuotaExceeded).toBe(true);
        expect(rejectedErr.detailCode).toBe('QUOTA_EXCEEDED');
        expect(rejectedErr.message).toBe(QUOTA_402_BODY.message);
        expect(rejectedErr.quota).toMatchObject({
            limit: 100,
            used: 100,
            remaining: 0,
            role: 'guest',
            can_upgrade: true,
            registered_limit: 1000,
        });
    });
});
