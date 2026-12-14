import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import {
    applyAlphaBandToImageData,
    applyNoDataMaskToImageData,
    readAlphaBandIndex,
    renderGeoTiffToCanvas,
    renderRawInterleavedToImageData,
} from '../../src/domains/cesium/composables/dataImport/geoTiffUtils';
import { useCesiumLayersStore } from '../../src/domains/cesium/stores/cesiumLayers';
import { parseNodataSpec } from '../../src/domains/common/data-import/rasterUtils';
import {
    createNoDataRunGuard,
    shouldRevokeBlobUrl,
} from '../../src/domains/cesium/composables/dataImport/rasterNoData';

/**
 * 三维栅格渲染接回文件 alpha 波段的回归测试。
 *
 * 锁住三条容易回退的规则：
 * 1. alpha 波段只能由 `ExtraSamples`（1=预乘 / 2=非预乘）判定，且只认 4 波段 RGBA 与 2 波段 LA；
 * 2. 透明值必须原样写进 ImageData 的 alpha —— 坐标回注写出的透明背景一旦在这里丢，
 *    三维里就会退化成实心色块；
 * 3. NoData 判定只比数据波段，alpha 波段不能参与「全部波段都等于」的比较。
 */

function fakeImage(samplesPerPixel: number, extraSamples?: ArrayLike<number> | (() => never)) {
    return {
        getSamplesPerPixel: () => samplesPerPixel,
        fileDirectory: {
            getValue: (tag: string) => {
                if (tag !== 'ExtraSamples') return undefined;
                if (typeof extraSamples === 'function') return extraSamples();
                return extraSamples;
            },
        },
    };
}

function fakeImageData(pixelCount: number) {
    return { data: new Uint8ClampedArray(pixelCount * 4) };
}

function pixelAt(imageData: { data: Uint8ClampedArray }, index: number) {
    return Array.from(imageData.data.slice(index * 4, index * 4 + 4));
}

describe('readAlphaBandIndex', () => {
    it('4 波段 + ExtraSamples=2（非预乘）→ 末波段是 alpha', () => {
        expect(readAlphaBandIndex(fakeImage(4, new Uint16Array([2])))).toBe(3);
    });

    it('4 波段 + ExtraSamples=1（预乘）→ 末波段是 alpha', () => {
        expect(readAlphaBandIndex(fakeImage(4, new Uint16Array([1])))).toBe(3);
    });

    it('2 波段 LA → 第 2 波段是 alpha', () => {
        expect(readAlphaBandIndex(fakeImage(2, new Uint16Array([2])))).toBe(1);
    });

    it('ExtraSamples=0（未指定）不算 alpha', () => {
        expect(readAlphaBandIndex(fakeImage(4, new Uint16Array([0])))).toBe(-1);
    });

    it('3 波段与 5 波段都不认（附加样本不一定是整幅不透明度）', () => {
        expect(readAlphaBandIndex(fakeImage(3, new Uint16Array([2])))).toBe(-1);
        expect(readAlphaBandIndex(fakeImage(5, new Uint16Array([2])))).toBe(-1);
    });

    it('标签缺失或读取抛错时返回 -1', () => {
        expect(readAlphaBandIndex(fakeImage(4))).toBe(-1);
        expect(
            readAlphaBandIndex(
                fakeImage(4, () => {
                    throw new Error('tag read failed');
                }),
            ),
        ).toBe(-1);
    });
});

/** 把数值 / 文本转成 NoData 规格（与生产链路同一解析器，避免测试自造结构） */
function specOf(input: string | number) {
    const { spec, error } = parseNodataSpec(input);
    if (error) throw new Error(error);
    return spec.values.length || spec.ranges.length ? spec : null;
}

describe('renderRawInterleavedToImageData', () => {
    it('无 alpha 波段时全部不透明，颜色取前 3 个样本', () => {
        const raw = new Uint8Array([10, 20, 30, 40, 50, 60]);
        const imageData = fakeImageData(2);
        renderRawInterleavedToImageData(raw, 3, 2, 1, imageData);

        expect(pixelAt(imageData, 0)).toEqual([10, 20, 30, 255]);
        expect(pixelAt(imageData, 1)).toEqual([40, 50, 60, 255]);
    });

    it('alpha 波段原样生效（全透明 / 半透明 / 不透明）', () => {
        const raw = new Uint8Array([10, 20, 30, 0, 10, 20, 30, 128, 10, 20, 30, 255]);
        const imageData = fakeImageData(3);
        renderRawInterleavedToImageData(raw, 4, 3, 1, imageData, null, 3);

        expect(pixelAt(imageData, 0)).toEqual([10, 20, 30, 0]);
        expect(pixelAt(imageData, 1)).toEqual([10, 20, 30, 128]);
        expect(pixelAt(imageData, 2)).toEqual([10, 20, 30, 255]);
    });

    it('NoData 只比数据波段：全波段同值才透明，alpha 波段不参与比较', () => {
        const raw = new Uint8Array([
            7, 7, 7, 255, // 数据波段全等于 nodata → 透明
            7, 7, 9, 255, // 有一个波段不等 → 保留 alpha
            7, 7, 7, 128, // 数据波段全等于 nodata → 透明（即使 alpha=128）
        ]);
        const imageData = fakeImageData(3);
        renderRawInterleavedToImageData(raw, 4, 3, 1, imageData, specOf(7), 3);

        expect(pixelAt(imageData, 0)[3]).toBe(0);
        expect(pixelAt(imageData, 1)[3]).toBe(255);
        expect(pixelAt(imageData, 2)[3]).toBe(0);
    });
});

describe('applyAlphaBandToImageData / applyNoDataMaskToImageData', () => {
    it('只改 alpha，不动颜色', () => {
        const raw = new Uint8Array([1, 2, 3, 0, 4, 5, 6, 200]);
        const imageData = fakeImageData(2);
        imageData.data.set([1, 2, 3, 255, 4, 5, 6, 255]);
        applyAlphaBandToImageData(raw, 4, 3, 2, 1, imageData);

        expect(pixelAt(imageData, 0)).toEqual([1, 2, 3, 0]);
        expect(pixelAt(imageData, 1)).toEqual([4, 5, 6, 200]);
    });

    it('alphaBandIndex 为 -1 时直接返回', () => {
        const imageData = fakeImageData(1);
        imageData.data.set([1, 2, 3, 255]);
        applyAlphaBandToImageData(new Uint8Array([1, 2, 3, 0]), 4, -1, 1, 1, imageData);

        expect(pixelAt(imageData, 0)).toEqual([1, 2, 3, 255]);
    });

    it('掩膜按传入的波段数判定，alpha 波段被排除', () => {
        const raw = new Uint8Array([5, 5, 5, 255, 5, 5, 8, 255]);
        const imageData = fakeImageData(2);
        imageData.data.set([5, 5, 5, 255, 5, 5, 8, 255]);
        applyNoDataMaskToImageData(raw, 4, 2, 1, imageData, specOf(5), 3);

        expect(pixelAt(imageData, 0)[3]).toBe(0);
        expect(pixelAt(imageData, 1)[3]).toBe(255);
    });
});

describe('alphaBandIndex 直调（无文件 alpha 时的纯函数行为）', () => {
    it('alphaBandIndex=-1 时文件 alpha 不生效，输出按不透明 RGB 显示', () => {
        const raw = new Uint8Array([10, 20, 30, 0, 40, 50, 60, 128]);
        const imageData = fakeImageData(2);
        renderRawInterleavedToImageData(raw, 4, 2, 1, imageData, null, -1, 3);

        expect(pixelAt(imageData, 0)).toEqual([10, 20, 30, 255]);
        expect(pixelAt(imageData, 1)).toEqual([40, 50, 60, 255]);
    });

    it('忽略 alpha 后 NoData 仍只比数据波段，alpha 不得混进「全波段同值」判定', () => {
        // 两个像元数据波段都是 7；alpha 分别为 255 / 0。若把 alpha 计入判定，
        // 第二个像元会因 0≠7 被误保留，这正是忽略开关引入时的回归风险。
        const raw = new Uint8Array([7, 7, 7, 255, 7, 7, 7, 0]);
        const imageData = fakeImageData(2);
        renderRawInterleavedToImageData(raw, 4, 2, 1, imageData, specOf(7), -1, 3);

        expect(pixelAt(imageData, 0)[3]).toBe(0);
        expect(pixelAt(imageData, 1)[3]).toBe(0);
    });
});

/**
 * 2 波段 LA（灰度 + alpha）必须按显示值输出：样本值即颜色，不能落进单波段高程色带；
 * 单波段仍走色带，LA 分支不得波及。
 */
describe('renderGeoTiffToCanvas · 2 波段 LA 走灰度 + alpha', () => {
    const originalDocument = (globalThis as any).document;

    beforeAll(() => {
        (globalThis as any).document = {
            createElement: () => {
                const canvas: any = { width: 0, height: 0, imageData: null };
                canvas.getContext = () => ({
                    createImageData: (w: number, h: number) => ({
                        data: new Uint8ClampedArray(w * h * 4),
                    }),
                    putImageData: (imageData: any) => {
                        canvas.imageData = imageData;
                    },
                });
                return canvas;
            },
        };
    });

    afterAll(() => {
        (globalThis as any).document = originalDocument;
    });

    function fakeLaImage(raw: ArrayLike<number>, width: number, height: number) {
        return {
            getWidth: () => width,
            getHeight: () => height,
            getSamplesPerPixel: () => 2,
            fileDirectory: {
                getValue: (tag: string) =>
                    tag === 'ExtraSamples' ? new Uint16Array([2]) : undefined,
            },
            readRasters: async (options: any) => (options?.interleave ? raw : [raw]),
        };
    }

    it('LA 按灰度 + alpha 输出，不套高程色带', async () => {
        // 2 像元：灰度 10 / 200，alpha 0 / 255
        const raw = new Uint8Array([10, 0, 200, 255]);
        const result = await renderGeoTiffToCanvas(fakeLaImage(raw, 2, 1));
        const canvas = result.canvas as any;

        expect(result.hasAlphaBand).toBe(true);
        expect(pixelAt(canvas.imageData, 0)).toEqual([10, 10, 10, 0]);
        expect(pixelAt(canvas.imageData, 1)).toEqual([200, 200, 200, 255]);
        expect(Array.from(result.singleBandRaster)).toEqual([10, 200]);
    });

    it('LA 的半透明 alpha 原样保留（不再提供「忽略」开关）', async () => {
        const raw = new Uint8Array([10, 0, 200, 128]);
        const result = await renderGeoTiffToCanvas(fakeLaImage(raw, 2, 1));
        const canvas = result.canvas as any;

        expect(result.hasAlphaBand).toBe(true);
        expect(pixelAt(canvas.imageData, 0)).toEqual([10, 10, 10, 0]);
        expect(pixelAt(canvas.imageData, 1)).toEqual([200, 200, 200, 128]);
    });

    it('NoData 只比灰度波段，alpha 波段不参与判定', async () => {
        const raw = new Uint8Array([10, 255, 200, 255]);
        const result = await renderGeoTiffToCanvas(fakeLaImage(raw, 2, 1), specOf(10));
        const canvas = result.canvas as any;

        expect(pixelAt(canvas.imageData, 0)).toEqual([10, 10, 10, 0]);
        expect(pixelAt(canvas.imageData, 1)).toEqual([200, 200, 200, 255]);
    });

    it('单波段仍走高程色带', async () => {
        const band = new Uint8Array([0, 100]);
        const image = {
            getWidth: () => 2,
            getHeight: () => 1,
            getSamplesPerPixel: () => 1,
            fileDirectory: { getValue: () => undefined },
            readRasters: async () => [band],
        };
        const result = await renderGeoTiffToCanvas(image);
        const canvas = result.canvas as any;

        expect(result.hasAlphaBand).toBe(false);
        expect(pixelAt(canvas.imageData, 0)).toEqual([0x1a, 0x52, 0x2e, 255]);
        expect(pixelAt(canvas.imageData, 1)).toEqual([0xfa, 0xf5, 0xef, 255]);
        expect(result.singleBandRaster).toBe(band);
    });

    it('100 波段预览只读取 RGB，保留真实波段元数据且 NoData 只比较显示波段', async () => {
        const readRasters = vi.fn(async ({ samples }: { samples: number[] }) => {
            expect(samples).toEqual([0, 1, 2]);
            return new Uint8Array([7, 7, 7, 7, 7, 9]);
        });
        const image = { getWidth: () => 2, getHeight: () => 1, getSamplesPerPixel: () => 100,
            fileDirectory: { getValue: () => undefined }, readRasters };
        const result = await renderGeoTiffToCanvas(image, specOf(7));
        expect(readRasters).toHaveBeenCalledOnce();
        expect(result.samplesPerPixel).toBe(100);
        expect(pixelAt((result.canvas as any).imageData, 0)).toEqual([7, 7, 7, 0]);
        expect(pixelAt((result.canvas as any).imageData, 1)).toEqual([7, 7, 9, 255]);
    });

    it('RGBA 预览显式读取 alpha，映射后仍保留半透明与 NoData 掩膜', async () => {
        const readRasters = vi.fn(async ({ samples }: { samples: number[] }) => {
            expect(samples).toEqual([0, 1, 2, 3]);
            return new Uint8Array([1, 2, 3, 128, 7, 7, 7, 255]);
        });
        const image = { getWidth: () => 2, getHeight: () => 1, getSamplesPerPixel: () => 4,
            fileDirectory: { getValue: (tag: string) => tag === 'ExtraSamples' ? new Uint16Array([2]) : undefined }, readRasters };
        const result = await renderGeoTiffToCanvas(image, specOf(7));
        expect(result.samplesPerPixel).toBe(4);
        expect(result.hasAlphaBand).toBe(true);
        expect(pixelAt((result.canvas as any).imageData, 0)).toEqual([1, 2, 3, 128]);
        expect(pixelAt((result.canvas as any).imageData, 1)).toEqual([7, 7, 7, 0]);
    });
});

/**
 * 元数据店只能在场景重算成功后回写：否则 TOC 菜单显示的 NoData / 忽略开关
 * 会与实际渲染不一致（「状态已改、渲染没改」）。
 */
describe('cesiumLayers.setNoData · 场景重算成功后才回写元数据', () => {
    beforeEach(() => {
        setActivePinia(createPinia());
    });

    function seedTifStore() {
        const store = useCesiumLayersStore();
        store.syncFromImport([
            { id: 'tif_1', name: 'a.tif', type: 'tif', nodataValue: null, rasterBandCount: 2 },
        ]);
        return store;
    }

    it('adapter 判定未生效（false）时元数据保持原值', async () => {
        const store = seedTifStore();
        store.registerAdapter({ setNoData: async () => false } as any);

        const applied = await store.setNoData('tif_1', '5');

        expect(applied).toBe(false);
        expect(store.getRecord('tif_1')?.nodataValue).toBe(null);
    });

    it('adapter 抛错时元数据保持原值', async () => {
        const store = seedTifStore();
        store.registerAdapter({
            setNoData: async () => {
                throw new Error('boom');
            },
        } as any);

        const applied = await store.setNoData('tif_1', '5');

        expect(applied).toBe(false);
        expect(store.getRecord('tif_1')?.nodataValue).toBe(null);
    });

    it('adapter 未注册时不写元数据', async () => {
        const store = seedTifStore();

        const applied = await store.setNoData('tif_1', '5');

        expect(applied).toBe(false);
        expect(store.getRecord('tif_1')?.nodataValue).toBe(null);
    });

    it('adapter 缺实现（返回 undefined）时按未生效处理', async () => {
        const store = seedTifStore();
        store.registerAdapter({ setNoData: () => undefined } as any);

        const applied = await store.setNoData('tif_1', '5');

        expect(applied).toBe(false);
        expect(store.getRecord('tif_1')?.nodataValue).toBe(null);
    });

    it('adapter 生效后才回写 NoData 规格文本', async () => {
        const store = seedTifStore();
        const calls: any[] = [];
        store.registerAdapter({
            setNoData: async (id: string, nodataValue: string | null) => {
                calls.push([id, nodataValue]);
                return true;
            },
        } as any);

        const applied = await store.setNoData('tif_1', '0,255');

        expect(applied).toBe(true);
        expect(calls).toEqual([['tif_1', '0,255']]);
        expect(store.getRecord('tif_1')?.nodataValue).toBe('0,255');
    });
});

/**
 * 三维 NoData 重入令牌与 Blob URL 回收（从 rasterNoData.ts 抽出的纯逻辑）。
 * 连点场景靠 cesium/geotiff mock 很难稳定复现，这里锁核心不变量：
 * 只有最后一次调用是当前调用；未接管的 URL 必须回收。
 */
describe('rasterNoData · 重入令牌与 Blob URL 回收', () => {
    it('同一图层连点：只有最后一次令牌是当前令牌', () => {
        const guard = createNoDataRunGuard();
        const first = guard.claim('tif_1');
        const second = guard.claim('tif_1');
        const third = guard.claim('tif_1');

        expect(first).toBeLessThan(second);
        expect(second).toBeLessThan(third);
        expect(guard.current('tif_1')).toBe(third);
        expect(guard.isCurrent('tif_1', first)).toBe(false);
        expect(guard.isCurrent('tif_1', second)).toBe(false);
        expect(guard.isCurrent('tif_1', third)).toBe(true);
    });

    it('不同图层的令牌互不干扰', () => {
        const guard = createNoDataRunGuard();
        const a = guard.claim('tif_1');
        const b = guard.claim('tif_2');
        expect(guard.isCurrent('tif_1', a)).toBe(true);
        expect(guard.isCurrent('tif_2', b)).toBe(true);
        expect(guard.isCurrent('tif_1', b)).toBe(false);
    });

    it('Blob URL：未被图层接管时必须回收，已接管时不得回收', () => {
        expect(shouldRevokeBlobUrl(false)).toBe(true); // 失败 / 被取代 / 销档
        expect(shouldRevokeBlobUrl(true)).toBe(false); // 成功换层，URL 归图层所有
    });
});
