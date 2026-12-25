import { describe, expect, it, vi } from 'vitest';
import {
    computeVirtualPyramidPlan,
    createVirtualPyramidDataTileSource,
    downsampleMipLevel,
    shouldUseVirtualPyramid,
} from '@ol/data-import/raster/geotiffOverviewSource';

describe('geotiffOverviewSource', () => {
    it('evaluates eligibility accurately for overview-less, tiled, palette, rotated, and oversized images', () => {
        // 锁眼影像：9040×2863, 128×128 分块 = 1,633 块，无金字塔 → 启用虚拟金字塔
        expect(
            shouldUseVirtualPyramid({
                hasOverviews: false,
                width: 9040,
                height: 2863,
                tileWidth: 128,
                tileHeight: 128,
                bandCount: 1,
                alphaBandIndex: null,
                photometric: 1,
                hasRotationMatrix: false,
            }),
        ).toBe(true);

        // 已有金字塔 / <= 48 瓦片 / Palette / 旋转矩阵 / >120M 像元 → 跳过
        expect(
            shouldUseVirtualPyramid({
                hasOverviews: true,
                width: 9040,
                height: 2863,
                tileWidth: 128,
                tileHeight: 128,
                bandCount: 1,
                alphaBandIndex: null,
                photometric: 1,
                hasRotationMatrix: false,
            }),
        ).toBe(false);
        expect(
            shouldUseVirtualPyramid({
                hasOverviews: false,
                width: 1472,
                height: 1696,
                tileWidth: 256,
                tileHeight: 256,
                bandCount: 3,
                alphaBandIndex: null,
                photometric: 2,
                hasRotationMatrix: false,
            }),
        ).toBe(false); // 6×7 = 42 <= 48
        expect(
            shouldUseVirtualPyramid({
                hasOverviews: false,
                width: 9040,
                height: 2863,
                tileWidth: 128,
                tileHeight: 128,
                bandCount: 1,
                alphaBandIndex: null,
                photometric: 3,
                hasRotationMatrix: false,
            }),
        ).toBe(false);
        expect(
            shouldUseVirtualPyramid({
                hasOverviews: false,
                width: 9040,
                height: 2863,
                tileWidth: 128,
                tileHeight: 128,
                bandCount: 1,
                alphaBandIndex: null,
                photometric: 1,
                hasRotationMatrix: true,
            }),
        ).toBe(false);
        expect(
            shouldUseVirtualPyramid({
                hasOverviews: false,
                width: 15000,
                height: 10000,
                tileWidth: 256,
                tileHeight: 256,
                bandCount: 1,
                alphaBandIndex: null,
                photometric: 1,
                hasRotationMatrix: false,
            }),
        ).toBe(false);
    });

    it('coalesces 128×128 tiles into 256×256 and caps z=0 to <=4 tiles', () => {
        const plan = computeVirtualPyramidPlan({
            width: 9040,
            height: 2863,
            rawTileWidth: 128,
            rawTileHeight: 128,
            maxOverviewPixels: 2048 * 2048,
        });
        expect(plan.tileW).toBe(256);
        expect(plan.tileH).toBe(256);
        expect(plan.scales).toEqual([16, 8, 4, 2, 1]);
        expect(plan.baseOverviewScale).toBe(4);
        const topTiles =
            Math.ceil(9040 / plan.scales[0]! / plan.tileW) *
            Math.ceil(2863 / plan.scales[0]! / plan.tileH);
        expect(topTiles).toBeLessThanOrEqual(4);
    });

    it('downsamples without blending NoData into valid pixels and keeps discrete classes intact', () => {
        // 2x2 含 3 个 NoData (255) 与 1 个有效像元 (100) → 结果必须为 100（无晕边）
        const mixed = new Float32Array([255, 100, 255, 255]);
        const resMixed = downsampleMipLevel([mixed], 2, 2, 255, true);
        expect(resMixed.width).toBe(1);
        expect(resMixed.height).toBe(1);
        expect(resMixed.bands[0]![0]).toBe(100);

        // 全 NoData → 保留 NoData (255)
        const allNoData = new Float32Array([255, 255, 255, 255]);
        const resAllNd = downsampleMipLevel([allNoData], 2, 2, 255, true);
        expect(resAllNd.bands[0]![0]).toBe(255);

        // 离散整型（continuous=false）：取首个有效值，不生成中间类别
        const classes = new Float32Array([0, 3, 7, 9]);
        const resDiscrete = downsampleMipLevel([classes], 2, 2, 0, false);
        expect(resDiscrete.bands[0]![0]).toBe(3);
    });

    it('serves z=0 from RAM mipmap with zero extra reads and reads native windows at z=finest', async () => {
        const width = 4096;
        const height = 2048;
        const readRasters = vi.fn(async (opts: any) => {
            const w = opts.width;
            const h = opts.height;
            const b0 = new Float32Array(w * h).fill(120);
            const b1 = new Float32Array(w * h).fill(80);
            return [b0, b1];
        });
        const mockImage = {
            getWidth: () => width,
            getHeight: () => height,
            getTileWidth: () => 128,
            getTileHeight: () => 128,
            getSampleFormat: () => [1],
            getBitsPerSample: () => [8],
            readRasters,
        };

        const result = await createVirtualPyramidDataTileSource({
            image: mockImage,
            extent: [0, 0, width, height],
            projection: 'EPSG:3857',
            sampleBandCount: 2,
            nodataValue: 255,
            maxOverviewPixels: 1024 * 1024,
        });

        expect(result.totalTopLevelTiles).toBeLessThanOrEqual(4);
        const callsAfterInit = readRasters.mock.calls.length;

        // 读取顶层 z=0 瓦片：应当直接命中内存金字塔，不触发 readRasters
        const loader = (result.source as any).loader_;
        const topTile = (await loader(0, 0, 0, {})) as Float32Array;
        expect(readRasters.mock.calls.length).toBe(callsAfterInit);
        expect(topTile[0]).toBe(120);
        expect(topTile[1]).toBe(80);

        // 读取最细层 z=scales.length-1 瓦片：应按窗口 [0,0,256,256] 直读原始影像并交错排列
        const tileGrid = result.source.getTileGrid()!;
        const finestZ = tileGrid.getResolutions().length - 1;
        const fineTile = (await loader(finestZ, 0, 0, {})) as Float32Array;
        expect(readRasters.mock.calls.length).toBe(callsAfterInit + 1);
        const lastCall = readRasters.mock.calls[readRasters.mock.calls.length - 1]?.[0];
        expect(lastCall.window).toEqual([0, 0, 256, 256]);
        expect(fineTile.length).toBe(256 * 256 * 2);
        expect(fineTile[0]).toBe(120);
        expect(fineTile[1]).toBe(80);

        result.disposeOverview();
    });

    it('premultiplies alpha during RGBA downsampling, ignores alpha for NoData, and sets out-of-bounds alpha to 0', async () => {
        // 2x2 RGBA，无 NoData：两个全透明黑边像素 (0,0,0,0) + 两个有效色像素 (200,100,50,128/255)
        // 预乘加权均值必须保持 RGB=(200,100,50) 无黑边晕边，alpha=(0+128+0+255)/4=95.75
        const r = new Float32Array([0, 200, 0, 200]);
        const g = new Float32Array([0, 100, 0, 100]);
        const b = new Float32Array([0, 50, 0, 50]);
        const a = new Float32Array([0, 128, 0, 255]);
        const resPremul = downsampleMipLevel([r, g, b, a], 2, 2, null, true, 4);
        expect(resPremul.bands[0]![0]).toBeCloseTo(200, 4);
        expect(resPremul.bands[1]![0]).toBeCloseTo(100, 4);
        expect(resPremul.bands[2]![0]).toBeCloseTo(50, 4);
        expect(resPremul.bands[3]![0]).toBeCloseTo((128 + 255) / 4, 4);

        // NoData=255 仅判数据波段：像素 0 的 RGB 全为 255 但 alpha=128，必须被跳过而不参与均值
        const rNd = new Float32Array([255, 80, 255, 80]);
        const gNd = new Float32Array([255, 60, 255, 60]);
        const bNd = new Float32Array([255, 40, 255, 40]);
        const aNd = new Float32Array([128, 255, 200, 255]);
        const resNd = downsampleMipLevel([rNd, gNd, bNd, aNd], 2, 2, 255, true, 4);
        expect(resNd.bands[0]![0]).toBeCloseTo(80, 4);
        expect(resNd.bands[1]![0]).toBeCloseTo(60, 4);
        expect(resNd.bands[2]![0]).toBeCloseTo(40, 4);
        expect(resNd.bands[3]![0]).toBeCloseTo(255, 4);

        // 全部数据波段命中 NoData 时，输出数据波段=NoData、alpha=0
        const resAllNd = downsampleMipLevel(
            [
                new Float32Array([255, 255, 255, 255]),
                new Float32Array([255, 255, 255, 255]),
                new Float32Array([255, 255, 255, 255]),
                new Float32Array([128, 255, 255, 128]),
            ],
            2,
            2,
            255,
            true,
            4,
        );
        expect(resAllNd.bands[0]![0]).toBe(255);
        expect(resAllNd.bands[3]![0]).toBe(0);

        // 虚拟金字塔越界/填充瓦片与 readRasters fillValue 对 alpha 通道必须为 0
        const readRasters = vi.fn(async (opts: any) => {
            const count = opts.width * opts.height;
            return [
                new Float32Array(count).fill(100),
                new Float32Array(count).fill(110),
                new Float32Array(count).fill(120),
                new Float32Array(count).fill(255),
            ];
        });
        const mockImage = {
            getWidth: () => 4096,
            getHeight: () => 2048,
            getTileWidth: () => 128,
            getTileHeight: () => 128,
            getSampleFormat: () => [1, 1, 1, 1],
            getBitsPerSample: () => [8, 8, 8, 8],
            readRasters,
        };
        const pyramid = await createVirtualPyramidDataTileSource({
            image: mockImage,
            extent: [0, 0, 4096, 2048],
            projection: 'EPSG:3857',
            sampleBandCount: 4,
            alphaBandIndex: 4,
            nodataValue: 255,
            maxOverviewPixels: 1024 * 1024,
        });
        const loader = (pyramid.source as any).loader_;
        const finestZ = pyramid.source.getTileGrid()!.getResolutions().length - 1;
        const oobTile = (await loader(finestZ, 999, 999, {})) as Float32Array;
        expect(oobTile[0]).toBe(255);
        expect(oobTile[3]).toBe(0);

        await loader(finestZ, 0, 0, {});
        const lastCall = readRasters.mock.calls[readRasters.mock.calls.length - 1]?.[0];
        expect(lastCall.fillValue).toEqual([255, 255, 255, 0]);
        pyramid.disposeOverview();
    });
});
