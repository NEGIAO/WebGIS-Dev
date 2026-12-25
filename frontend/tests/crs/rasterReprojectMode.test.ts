import { beforeEach, describe, expect, it, vi } from 'vitest';
import proj4 from 'proj4';
import {
    DESKTOP_FRONTEND_RECOMMEND_MAX_BYTES,
    reprojectGeoTiffViaBackend,
    recommendRasterReprojectMode,
    warpImageBufferTo4326,
    type Proj4Like,
} from '@common/data-import/crs/rasterReproject';
import { confirmNonNativeRasterCrs } from '@common/data-import/crs/crsConfirm';
import { buildProj4DefForCode } from '@common/data-import/crs/crsPresets';
import backendAPI from '@/api/backend/client';

function registerTestCrs(code: string) {
    const def = buildProj4DefForCode(code);
    if (def) {
        proj4.defs(code, def);
    }
}

describe('rasterReprojectMode', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        registerTestCrs('EPSG:4508');
        registerTestCrs('EPSG:32650');
    });

    it('recommends backend on mobile regardless of file size', () => {
        expect(
            recommendRasterReprojectMode({ fileSizeBytes: 1024, isMobile: true }),
        ).toEqual({ recommended: 'backend', isMobile: true, reason: 'mobile' });
        expect(
            recommendRasterReprojectMode({
                fileSizeBytes: 50 * 1024 * 1024,
                isMobile: true,
            }),
        ).toEqual({ recommended: 'backend', isMobile: true, reason: 'mobile' });
    });

    it('recommends frontend for compact files on desktop and backend for >25MB', () => {
        expect(
            recommendRasterReprojectMode({
                fileSizeBytes: DESKTOP_FRONTEND_RECOMMEND_MAX_BYTES,
                isMobile: false,
            }),
        ).toEqual({ recommended: 'frontend', isMobile: false, reason: 'desktop-small' });
        expect(DESKTOP_FRONTEND_RECOMMEND_MAX_BYTES).toBe(25 * 1024 * 1024);
        expect(
            recommendRasterReprojectMode({
                fileSizeBytes: DESKTOP_FRONTEND_RECOMMEND_MAX_BYTES + 1,
                isMobile: false,
            }),
        ).toEqual({ recommended: 'backend', isMobile: false, reason: 'large-file' });
    });

    it('confirmNonNativeRasterCrs supports dual-mode choices, default fallback, and cancel', async () => {
        const makeCtx = (answer: unknown) => {
            const waitForInput = vi.fn().mockResolvedValue(answer);
            const yieldToMain = vi.fn().mockResolvedValue(undefined);
            return { itemId: 'item-1', waitForInput, yieldToMain };
        };

        const ctxBackend = makeCtx({ action: 'confirm', mode: 'backend' });
        await expect(
            confirmNonNativeRasterCrs(ctxBackend, {
                code: 'EPSG:4508',
                datasetName: 'dengzhou.tif',
                fileSizeBytes: 6 * 1024 * 1024,
            }),
        ).resolves.toBe('backend');
        expect((ctxBackend.waitForInput.mock.calls[0]?.[0] as any)?.meta?.reprojectChoice).toEqual({
            recommended: 'frontend',
            reason: 'desktop-small',
        });

        const ctxFrontend = makeCtx({ action: 'frontend' });
        await expect(
            confirmNonNativeRasterCrs(ctxFrontend, {
                code: 'EPSG:4508',
                datasetName: 'dengzhou.tif',
                fileSizeBytes: 30 * 1024 * 1024,
            }),
        ).resolves.toBe('frontend');
        expect((ctxFrontend.waitForInput.mock.calls[0]?.[0] as any)?.meta?.reprojectChoice).toEqual({
            recommended: 'backend',
            reason: 'large-file',
        });

        // 旧式 { action: 'confirm' } 回退到推荐值
        const ctxDefault = makeCtx({ action: 'confirm' });
        await expect(
            confirmNonNativeRasterCrs(ctxDefault, {
                code: 'EPSG:4508',
                datasetName: 'big.tif',
                fileSizeBytes: 30 * 1024 * 1024,
            }),
        ).resolves.toBe('backend');

        // 取消抛 CANCELLED
        const ctxCancel = makeCtx({ action: 'cancel' });
        await expect(
            confirmNonNativeRasterCrs(ctxCancel, {
                code: 'EPSG:4508',
                datasetName: 'cancel.tif',
                fileSizeBytes: 1024,
            }),
        ).rejects.toMatchObject({ code: 'CANCELLED' });

        // 原生坐标系直接返回 frontend，不弹窗
        const ctxNative = makeCtx({ action: 'cancel' });
        await expect(
            confirmNonNativeRasterCrs(ctxNative, { code: 'EPSG:3857', datasetName: 'ok.tif' }),
        ).resolves.toBe('frontend');
        expect(ctxNative.waitForInput).not.toHaveBeenCalled();
    });

    it('warps EPSG:4508 and EPSG:32650 buffers accurately with transparent corners and NaN outside bounds', async () => {
        const w = 64;
        const h = 64;
        const srcRgba = new Uint8ClampedArray(w * h * 4);
        const srcBand = new Float32Array(w * h);
        for (let y = 0; y < h; y += 1) {
            for (let x = 0; x < w; x += 1) {
                const idx = y * w + x;
                srcRgba[idx * 4] = 200;
                srcRgba[idx * 4 + 1] = 100;
                srcRgba[idx * 4 + 2] = 50;
                srcRgba[idx * 4 + 3] = 255;
                srcBand[idx] = 100 + y;
            }
        }
        // 大跨度投影矩形（EPSG:4508 为无带号前缀 6 度带，CM=111°E, x_0=500000）
        const sourceBbox4508 = {
            west: 100_000,
            south: 3_500_000,
            east: 900_000,
            north: 4_100_000,
        };
        const result4508 = await warpImageBufferTo4326({
            sourceRgba: srcRgba,
            sourceWidth: w,
            sourceHeight: h,
            sourceBbox: sourceBbox4508,
            sourceCrs: 'EPSG:4508',
            proj4Fn: proj4 as unknown as Proj4Like,
            singleBandRaster: srcBand,
            maxSide: 128,
            maxPixels: 128 * 128,
        });

        // 中心像元应当被有效采样且与源中心经纬度对齐
        const centerIdx = Math.floor(result4508.height / 2) * result4508.width + Math.floor(result4508.width / 2);
        expect(result4508.rgba[centerIdx * 4 + 3]).toBeGreaterThan(200);
        expect(result4508.rgba[centerIdx * 4]).toBeGreaterThan(180);
        expect(Number.isFinite(result4508.singleBandRaster?.[centerIdx] ?? NaN)).toBe(true);

        const [expLon, expLat] = proj4('EPSG:4508', 'EPSG:4326', [
            (sourceBbox4508.west + sourceBbox4508.east) / 2,
            (sourceBbox4508.south + sourceBbox4508.north) / 2,
        ]);
        expect(expLon).toBeGreaterThan(result4508.bbox.west);
        expect(expLon).toBeLessThan(result4508.bbox.east);
        expect(expLat).toBeGreaterThan(result4508.bbox.south);
        expect(expLat).toBeLessThan(result4508.bbox.north);

        // 旋转后的至少一个角点落在源范围外 → alpha===0 且单波段为 NaN
        const corners = [
            0,
            result4508.width - 1,
            (result4508.height - 1) * result4508.width,
            result4508.height * result4508.width - 1,
        ];
        const hasTransparentOutsideCorner = corners.some(
            (ci) => result4508.rgba[ci * 4 + 3] === 0 && Number.isNaN(result4508.singleBandRaster?.[ci]),
        );
        expect(hasTransparentOutsideCorner).toBe(true);

        // EPSG:32650 同样可用真实 proj4 重投影
        const result32650 = await warpImageBufferTo4326({
            sourceRgba: srcRgba,
            sourceWidth: w,
            sourceHeight: h,
            sourceBbox: {
                west: 250_000,
                south: 3_300_000,
                east: 750_000,
                north: 3_800_000,
            },
            sourceCrs: 'EPSG:32650',
            proj4Fn: proj4 as unknown as Proj4Like,
            maxSide: 96,
            maxPixels: 96 * 96,
        });
        expect(result32650.bbox.west).toBeGreaterThan(110);
        expect(result32650.bbox.east).toBeLessThan(125);
        expect(result32650.rgba[Math.floor(result32650.height / 2) * result32650.width * 4 + Math.floor(result32650.width / 2) * 4 + 3]).toBeGreaterThan(200);
    });

    it('appends max_pixels form field when reprojectGeoTiffViaBackend is called with maxPixels', async () => {
        const postSpy = vi.spyOn(backendAPI, 'post').mockResolvedValue({
            data: new ArrayBuffer(16),
            status: 200,
            headers: { 'x-datum-warning': encodeURIComponent('datum note') },
        } as any);

        const sampleFile = new File([new Uint8Array([1, 2, 3, 4])], 'sample.tif', { type: 'image/tiff' });
        const res = await reprojectGeoTiffViaBackend(sampleFile, 'EPSG:4508', 'EPSG:3857', {
            maxPixels: 4_194_304,
        });

        expect(res.file).toBeInstanceOf(File);
        expect(res.datumWarning).toBe('datum note');
        expect(postSpy).toHaveBeenCalledTimes(1);
        const [, formData, config] = postSpy.mock.calls[0] as [string, FormData, any];
        expect(formData.get('target_crs')).toBe('EPSG:3857');
        expect(formData.get('source_crs')).toBe('EPSG:4508');
        expect(formData.get('max_pixels')).toBe('4194304');
        expect(config.headers['Content-Type']).toBeNull();
        expect(config.responseType).toBe('arraybuffer');
    });

    it('sends include_overviews=false, emits upload/download progress, and flags timeouts', async () => {
        const progressEvents: string[] = [];
        const postSpy = vi.spyOn(backendAPI, 'post').mockImplementation(async (_url, _body, config: any) => {
            config.onUploadProgress?.({ loaded: 512, total: 1024 });
            config.onUploadProgress?.({ loaded: 1024, total: 1024 });
            config.onDownloadProgress?.({ loaded: 256, total: 512 });
            return {
                data: new ArrayBuffer(8),
                status: 200,
                headers: {},
            };
        });

        const sampleFile = new File([new Uint8Array(1024)], 'cesium.tif', { type: 'image/tiff' });
        await reprojectGeoTiffViaBackend(sampleFile, 'EPSG:4508', 'EPSG:4326', {
            includeOverviews: false,
            onProgress: (p) => progressEvents.push(p.phase),
        });

        const [, formData] = postSpy.mock.calls[0] as [string, FormData];
        expect(formData.get('include_overviews')).toBe('false');
        expect(progressEvents).toContain('uploading');
        expect(progressEvents).toContain('processing');
        expect(progressEvents).toContain('downloading');

        postSpy.mockRejectedValueOnce(Object.assign(new Error('timeout of 45000ms exceeded'), { code: 'ECONNABORTED' }));
        const timedOutRes = await reprojectGeoTiffViaBackend(sampleFile, 'EPSG:4508', 'EPSG:4326');
        expect(timedOutRes.file).toBeNull();
        if (!timedOutRes.file) {
            expect(timedOutRes.timedOut).toBe(true);
            expect(timedOutRes.retryable).toBe(true);
        }
    });

    it('fills sourceCrs from x-source-crs response header when omitted and tolerates out-of-domain projection throws', async () => {
        vi.spyOn(backendAPI, 'post').mockResolvedValueOnce({
            data: new ArrayBuffer(12),
            status: 200,
            headers: { 'x-source-crs': encodeURIComponent('EPSG:4546') },
        } as any);

        const sampleFile = new File([new Uint8Array([1, 2, 3, 4])], 'header.tif', { type: 'image/tiff' });
        const res = await reprojectGeoTiffViaBackend(sampleFile, '', 'EPSG:4326');
        expect(res.file).toBeInstanceOf(File);
        if (res.file) {
            expect(res.sourceCrs).toBe('EPSG:4546');
        }

        const w = 16;
        const h = 16;
        const srcRgba = new Uint8ClampedArray(w * h * 4);
        for (let i = 0; i < w * h; i += 1) {
            srcRgba[i * 4] = 120;
            srcRgba[i * 4 + 1] = 160;
            srcRgba[i * 4 + 2] = 200;
            srcRgba[i * 4 + 3] = 255;
        }
        const flakyProj4: Proj4Like = () => ({
            forward: ([x, y]) => {
                if (x === 0 && y === 0) {
                    throw new Error('domain corner error');
                }
                return [110 + x * 0.01, 30 + y * 0.01];
            },
            inverse: ([lon, lat]) => {
                if (lon < 110.05 && lat > 30.95) {
                    throw new Error('inverse domain error');
                }
                return [(lon - 110) * 100, (lat - 30) * 100];
            },
        });
        const warped = await warpImageBufferTo4326({
            sourceRgba: srcRgba,
            sourceWidth: w,
            sourceHeight: h,
            sourceBbox: { west: 0, south: 0, east: 100, north: 100 },
            sourceCrs: 'EPSG:4546',
            proj4Fn: flakyProj4,
            maxSide: 32,
            maxPixels: 32 * 32,
        });
        const centerIdx = Math.floor(warped.height / 2) * warped.width + Math.floor(warped.width / 2);
        expect(warped.rgba[centerIdx * 4 + 3]).toBeGreaterThan(200);
        expect(warped.rgba[0 + 3]).toBe(0);
    });
});
