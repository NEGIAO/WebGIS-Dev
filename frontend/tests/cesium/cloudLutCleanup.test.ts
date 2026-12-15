import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadPrecomputedTextures } from '../../src/domains/cesium/modules/cloud/lib/AtmosphereFromThreeGeospatial/PrecomputedTexturesLoader';

afterEach(() => vi.unstubAllGlobals());

function textureHarness(failAt = Infinity, cleanupFails = false) {
    const created: Array<{ destroy: ReturnType<typeof vi.fn> }> = [];
    let attempts = 0;
    const failure = new Error('GPU allocation failed');
    class Texture {
        destroy = vi.fn(() => { if (cleanupFails) throw new Error('cleanup failed'); });
        constructor() {
            if (++attempts === failAt) throw failure;
            created.push(this);
        }
    }
    const Cesium = {
        Texture, Texture3D: Texture, Sampler: class {}, PixelFormat: { RGBA: 1 }, PixelDatatype: { FLOAT: 1 },
        TextureMinificationFilter: { LINEAR: 1 }, TextureMagnificationFilter: { LINEAR: 1 },
        TextureWrap: { CLAMP_TO_EDGE: 1 },
    };
    return { created, Cesium, failure };
}

const mockFetch = () => vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) })));

describe('cloud LUT allocation lifetime', () => {
    it.each([2, 3, 4, 5])('releases all earlier GPU textures if allocation %s fails', async (failAt) => {
        mockFetch();
        const state = textureHarness(failAt);
        await expect(loadPrecomputedTextures('/atmosphere/', {}, state.Cesium)).rejects.toBe(state.failure);
        expect(state.created).toHaveLength(failAt - 1);
        for (const texture of state.created) expect(texture.destroy).toHaveBeenCalledTimes(1);
    });

    it('continues releasing remaining textures when an individual cleanup throws', async () => {
        mockFetch();
        const state = textureHarness(4, true);
        await expect(loadPrecomputedTextures('/atmosphere/', {}, state.Cesium)).rejects.toBe(state.failure);
        for (const texture of state.created) expect(texture.destroy).toHaveBeenCalledTimes(1);
    });

    it('returns all five successful allocations without destroying their ownership', async () => {
        mockFetch();
        const state = textureHarness();
        const result = await loadPrecomputedTextures('/atmosphere/', {}, state.Cesium);
        expect(Object.values(result)).toEqual(state.created);
        for (const texture of state.created) expect(texture.destroy).not.toHaveBeenCalled();
    });

    it('does not allocate GPU resources after a failed fetch even when the other fetches finish later', async () => {
        let resolveLate!: (response: unknown) => void;
        const late = new Promise((resolve) => { resolveLate = resolve; });
        let index = 0;
        vi.stubGlobal('fetch', vi.fn(() => ++index === 1 ? Promise.reject(new Error('unavailable LUT')) : late));
        const state = textureHarness();
        await expect(loadPrecomputedTextures('/atmosphere/', {}, state.Cesium)).rejects.toThrow('unavailable LUT');
        resolveLate({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) });
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(state.created).toHaveLength(0);
    });
});
