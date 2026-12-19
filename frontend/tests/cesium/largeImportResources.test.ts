import { File } from 'node:buffer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as C from '../../node_modules/cesium/Source/Cesium.js';
import type { ImportContext } from '../../src/domains/common/data-import/pipeline';
import { createModelImportResource } from '../../src/domains/cesium/composables/dataImport/loaders/modelResource';
import { extractGlbEmbeddedCoords, parseGlbJsonChunk } from '../../src/domains/cesium/composables/dataImport/loaders/gltfLoader';
import { rasterPreviewSize, readRasterPreview } from '../../src/domains/cesium/composables/dataImport/rasterPreview';

/** A minimal task exercises the real streaming transfer without native scene or GPU state. */
function task(controller = new AbortController()) {
    const context = { signal: controller.signal, reportProgress: vi.fn(), yieldToMain: vi.fn(async () => {}),
        assertCurrent: () => { if (controller.signal.aborted) throw controller.signal.reason; } } as unknown as ImportContext;
    return { context, controller };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('model import transport and metadata budgets', () => {
    it('streams a cloned real Cesium Resource root once while preserving relative-resource URLs and native fetch', async () => {
        const { context } = task();
        const fetch = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-length': '3' } }));
        vi.stubGlobal('fetch', fetch);
        const root = createModelImportResource(C, 'https://models.test/campus/base.glb?key=sample', context);
        // Model.fromGltfAsync internally derives and clones the Resource before fetching.
        const cloned = C.Resource.createIfNeeded(root).clone();
        expect(Array.from(new Uint8Array(await cloned.fetchArrayBuffer()))).toEqual([1, 2, 3]);
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(fetch).toHaveBeenCalledWith('https://models.test/campus/base.glb?key=sample', expect.objectContaining({ signal: context.signal }));
        const texture = cloned.getDerivedResource({ url: 'textures/a.png' });
        expect(texture.url).toBe('https://models.test/campus/textures/a.png?key=sample');
        const nativeFetch = vi.spyOn(C.Resource.prototype, 'fetchArrayBuffer').mockResolvedValue(new ArrayBuffer(4));
        // A newly derived Resource uses its native method, never the root download closure.
        const derived = root.getDerivedResource({ url: 'mesh.bin' });
        await derived.fetchArrayBuffer();
        expect(nativeFetch).toHaveBeenCalledOnce();
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(context.reportProgress).toHaveBeenCalledWith(expect.objectContaining({ loaded: 3, total: 3, unit: 'bytes' }));
    });

    it('cancels a pending model download with its task signal before the SDK can attach it', async () => {
        const { context, controller } = task();
        const cancel = vi.fn();
        vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({ start(s) { s.enqueue(new Uint8Array([1])); }, cancel }))));
        const loading = createModelImportResource(C, 'https://models.test/base.glb', context).fetchArrayBuffer();
        await vi.waitFor(() => expect(context.reportProgress).toHaveBeenCalledWith(expect.objectContaining({ loaded: 1 })));
        const error = new DOMException('cancelled', 'AbortError');
        controller.abort(error);
        await expect(loading).rejects.toBe(error);
        expect(cancel).toHaveBeenCalledOnce();
    });

    it('reads only the GLB header and JSON metadata instead of copying the BIN payload', async () => {
        const metadata = new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0', extras: { lng: 108, lat: 22 } } }));
        const header = new ArrayBuffer(20); const view = new DataView(header);
        view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true);
        view.setUint32(8, 20 + metadata.length + 2_000_000, true);
        view.setUint32(12, metadata.length, true); view.setUint32(16, 0x4e4f534a, true);
        const file = new File([header, metadata, new Uint8Array(2_000_000)], 'campus.glb');
        const wholeFileRead = vi.spyOn(file, 'arrayBuffer');
        const slice = vi.spyOn(file, 'slice');
        expect(await extractGlbEmbeddedCoords(file as unknown as Blob & { name: string }, () => C)).toEqual({ lng: 108, lat: 22, height: 0 });
        expect(wholeFileRead).not.toHaveBeenCalled();
        expect(slice.mock.calls).toEqual([[0, 20], [20, 20 + metadata.length]]);
        view.setUint32(12, 0xffffffff, true);
        expect(parseGlbJsonChunk(header)).toBeNull();
    });
});

describe('GeoTIFF preview memory budget', () => {
    it('keeps wide and square previews within both edge and pixel budgets', () => {
        for (const [width, height] of [[100000, 100000], [100000, 100], [4096, 4096]]) {
            const size = rasterPreviewSize(width!, height!);
            expect(size.width).toBeLessThanOrEqual(4096);
            expect(size.height).toBeLessThanOrEqual(4096);
            expect(size.width * size.height).toBeLessThanOrEqual(2048 * 2048);
        }
        expect(rasterPreviewSize(32, 16)).toEqual({ width: 32, height: 16 });
    });

    it('decodes bounded source windows into a sampled preview with matching pixel positions', async () => {
        const { context } = task();
        const readRasters = vi.fn(async ({ window, width, height }: any) => {
            expect(window[2] - window[0]).toBeLessThanOrEqual(1024);
            expect(window[3] - window[1]).toBeLessThanOrEqual(1024);
            return [new Float32Array(width * height).map((_value, i) => window[0] + i % width * 256 + (window[1] + Math.floor(i / width) * 256) * 2048)];
        });
        const image = { getWidth: () => 2048, getHeight: () => 2048, readRasters };
        const [preview] = await readRasterPreview(image, { samples: [0] }, 8, 8, context, false, 640);
        expect(readRasters).toHaveBeenCalledTimes(4);
        expect(preview[0]).toBe(0); expect(preview[4]).toBe(1024);
        expect(preview[32]).toBe(1024 * 2048);
        expect(preview.length).toBe(64);
        expect(context.reportProgress).toHaveBeenLastCalledWith(expect.objectContaining({ loaded: 640, total: 640, unit: 'bytes' }));
    });
});
