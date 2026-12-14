import { File } from 'node:buffer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { useGisLoader } from '../../src/domains/common/data-import/useGisLoader';
import { dispatchGisData } from '../../src/domains/common/data-import/dataDispatcher';
import { flattenResources } from '../../src/domains/common/data-import/decompressor';
import { buildArchivePackets, buildResourceBlobUrls } from '../../src/domains/common/data-import/archiveProcessor';

vi.mock('@common/data-import/dataDispatcher', () => ({ dispatchGisData: vi.fn() }));
afterEach(() => vi.restoreAllMocks());
const geo = JSON.stringify({ type: 'FeatureCollection', features: [] });

describe('GIS parser resource budget and cancellation', () => {
    it('parses sibling datasets with only one native dispatch in flight', async () => {
        let active = 0; let maxActive = 0;
        vi.mocked(dispatchGisData).mockImplementation(async (payload) => {
            maxActive = Math.max(maxActive, ++active);
            await new Promise((resolve) => setTimeout(resolve, 0));
            active--;
            // Preparation must not serialize and parse the same GeoJSON object again.
            expect(typeof payload?.content).toBe('object');
            return { packets: [{ kind: 'geojson', entryName: payload?.name }], warnings: [], errors: [], blobUrls: [] } as any;
        });
        const result = await useGisLoader().dispatch({ resources: Array.from({ length: 4 }, (_, i) => new File([geo], `${i}.geojson`)) });
        expect(maxActive).toBe(1);
        expect(result.packets).toHaveLength(4);
        expect(result.packets.map((packet: any) => packet.entryName)).toEqual(['0.geojson', '1.geojson', '2.geojson', '3.geojson']);
    });

    it('reclaims already prepared sibling URLs when cancellation arrives before registration', async () => {
        const controller = new AbortController();
        const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        vi.mocked(dispatchGisData).mockResolvedValue({ packets: [{ kind: 'tiff' }], warnings: [], errors: [], blobUrls: ['blob:first'] } as any);
        const inlet = useGisLoader();
        await expect(inlet.dispatch({ resources: [new File([geo], 'first.geojson'), new File([geo], 'second.geojson')] }, {
            signal: controller.signal,
            onProgress: (progress) => { if (progress.message?.startsWith('已解析')) controller.abort(); },
        })).rejects.toMatchObject({ name: 'AbortError' });
        expect(dispatchGisData).toHaveBeenCalledTimes(1);
        expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:first');
        expect(inlet.blobUrls.value).toEqual([]);
        expect(inlet.lastPackets.value).toEqual([]);
        expect(inlet.isLoading.value).toBe(false);
    });

    it('drops parser packet references without revoking transferred owner resources', async () => {
        const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        vi.mocked(dispatchGisData).mockResolvedValue({ packets: [{ kind: 'tiff' }], warnings: [], errors: [], blobUrls: ['blob:owner'] } as any);
        const inlet = useGisLoader();
        const result = await inlet.dispatch({ resources: [new File([geo], 'first.geojson')] });
        expect(inlet.takeBlobUrls()).toEqual(['blob:owner']);
        inlet.clearPackets();
        expect(inlet.lastPackets.value).toEqual([]);
        expect(inlet.lastPacket.value).toBeNull();
        expect(result.packets).toHaveLength(1);
        expect(revoke).not.toHaveBeenCalled();
    });

    it('stops recursive archive extraction at the next entry after cancellation', async () => {
        const zip = new JSZip(); zip.file('first.geojson', geo); zip.file('second.geojson', geo);
        const controller = new AbortController();
        const progress = vi.fn(() => controller.abort());
        const bytes = await zip.generateAsync({ type: 'arraybuffer' });
        await expect(flattenResources([new File([bytes], 'datasets.zip') as unknown as Blob], { signal: controller.signal, onProgress: progress })).rejects.toMatchObject({ name: 'AbortError' });
        expect(progress).toHaveBeenCalledOnce();
    });

    it('reclaims archive attachment URLs when a cancelled parser cannot publish its packets', async () => {
        const controller = new AbortController();
        const create = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => { controller.abort(); return 'blob:icon'; });
        const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        await expect(buildArchivePackets({ archive: { entries: [
            { path: 'icon.png', extension: 'png', buffer: new ArrayBuffer(4) },
            { path: 'data.geojson', extension: 'geojson', buffer: new TextEncoder().encode(geo).buffer },
        ] }, options: { signal: controller.signal } })).rejects.toMatchObject({ name: 'AbortError' });
        expect(create).toHaveBeenCalledOnce();
        expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:icon');
    });

    it('reclaims earlier attachments if allocating another archive resource fails', () => {
        const create = vi.spyOn(URL, 'createObjectURL').mockReturnValueOnce('blob:first-icon').mockImplementationOnce(() => { throw new Error('allocation failed'); });
        const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        expect(() => buildResourceBlobUrls([
            { path: 'first.png', extension: 'png', buffer: new ArrayBuffer(4) },
            { path: 'second.png', extension: 'png', buffer: new ArrayBuffer(4) },
        ])).toThrow('allocation failed');
        expect(create).toHaveBeenCalledTimes(2);
        expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:first-icon');
    });
});
