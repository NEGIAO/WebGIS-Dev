import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';

const mocks = vi.hoisted(() => ({
    create: vi.fn(), apply: vi.fn(), applyFlare: vi.fn(), acquire: vi.fn(),
    flareInstances: [] as any[], flareInitError: null as Error | null,
}));
vi.mock('../../src/domains/cesium/modules/cloud/lib/createCloudAtmosphere', () => ({ createCloudAtmosphere: mocks.create }));
vi.mock('../../src/domains/cesium/modules/cloud/cloudParamsApply', () => ({
    applyCloudPanelParams: mocks.apply, applyLensFlareParams: mocks.applyFlare,
}));
vi.mock('@cesium-domain/composables/interaction/useCesiumRenderMode', () => ({ acquireContinuous: mocks.acquire }));

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
    return { promise, resolve, reject };
}

let cleanup: (() => void) | undefined;
let frames: Map<number, FrameRequestCallback>;
let flareModuleGate: ReturnType<typeof deferred<void>>;

async function settle() {
    await nextTick();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await nextTick();
}

async function harness({ flare = false } = {}) {
    const { setupCloudIntegration, isCloudPipelineActive } = await import('../../src/domains/cesium/modules/cloud/setupCloudIntegration');
    const listeners = new Set<() => void>();
    const viewer = { isDestroyed: () => false, scene: {
        skyAtmosphere: { show: true }, skyBox: { show: true }, backgroundColor: { original: true },
        postRender: { addEventListener: vi.fn((callback: () => void) => { listeners.add(callback); return () => listeners.delete(callback); }) },
    } };
    const params = ref<Record<string, unknown>>({ cloudsEnabled: true, cloudResolutionScale: .7, quality: 'smooth', lensFlareEnabled: flare });
    const controls = ref({ atmosphere: true });
    const message = { info: vi.fn(() => 'loading'), remove: vi.fn(), success: vi.fn(), error: vi.fn() };
    cleanup = setupCloudIntegration({ viewer, cloudParams: params, advancedEffectControls: controls, message });
    return { viewer, params, controls, message, listeners, active: () => isCloudPipelineActive(viewer) };
}

const pipeline = () => ({ destroy: vi.fn(), consumeCloudStageRebuilt: vi.fn(() => false) });

beforeEach(() => {
    vi.resetModules();
    mocks.create.mockReset(); mocks.apply.mockReset(); mocks.applyFlare.mockReset(); mocks.acquire.mockReset();
    mocks.flareInstances.length = 0; mocks.flareInitError = null;
    mocks.acquire.mockImplementation(() => vi.fn());
    frames = new Map();
    let frameId = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++frameId, callback); return frameId; });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id); });
    vi.stubGlobal('window', { Cesium: { Color: class Color {} } });
    flareModuleGate = deferred<void>();
    vi.doMock('../../src/domains/cesium/modules/cloud/lib/AtmosphereFromThreeGeospatial/LensFlareBloomStage', async () => {
        await flareModuleGate.promise;
        return { LensFlareBloomStage: class {
            destroy = vi.fn();
            init = vi.fn(() => { if (mocks.flareInitError) throw mocks.flareInitError; });
            constructor() { mocks.flareInstances.push(this); }
        } };
    });
});

afterEach(async () => {
    cleanup?.(); cleanup = undefined;
    flareModuleGate.resolve();
    await settle();
    vi.unstubAllGlobals();
});

function flushFrames() {
    const callbacks = [...frames.values()]; frames.clear();
    callbacks.forEach((callback) => callback(performance.now()));
}

describe('cloud integration async lifetime', () => {
    it('cancels a disabled activation while textures are loading and destroys the late instance', async () => {
        const loading = deferred<ReturnType<typeof pipeline>>();
        mocks.create.mockReturnValue(loading.promise);
        const state = await harness();
        await settle();
        expect(mocks.create).toHaveBeenCalledTimes(1);
        expect(state.active()).toBe(true);
        state.params.value = { ...state.params.value, cloudsEnabled: false };
        await settle();
        expect(state.active()).toBe(false);
        expect(state.viewer.scene.skyAtmosphere.show).toBe(true);
        expect(state.controls.value.atmosphere).toBe(true);
        const late = pipeline(); loading.resolve(late);
        await settle(); flushFrames();
        expect(late.destroy).toHaveBeenCalledTimes(1);
        expect(mocks.acquire).not.toHaveBeenCalled();
        expect(state.listeners.size).toBe(0);
        expect(state.message.success).not.toHaveBeenCalled();
        expect(mocks.apply).not.toHaveBeenCalled();
    });

    it('keeps Cesium native sky, skyBox, background and Tellux atmosphere while clouds are active', async () => {
        const loading = deferred<ReturnType<typeof pipeline>>();
        mocks.create.mockReturnValue(loading.promise);
        const state = await harness();
        await settle();
        expect(state.active()).toBe(true);
        expect(state.viewer.scene.skyAtmosphere.show).toBe(true);
        expect(state.viewer.scene.skyBox.show).toBe(true);
        expect(state.viewer.scene.backgroundColor).toEqual({ original: true });
        expect(state.controls.value.atmosphere).toBe(true);
        expect(state.message.info).not.toHaveBeenCalledWith(
            expect.stringContaining('体积云资源加载中'),
            expect.anything(),
        );
        loading.resolve(pipeline());
        await settle();
        expect(state.active()).toBe(true);
    });

    it('serializes a reactivation behind a canceled initializer and applies only current parameters', async () => {
        const loading = deferred<ReturnType<typeof pipeline>>();
        const late = pipeline(), current = pipeline();
        mocks.create.mockReturnValueOnce(loading.promise).mockResolvedValueOnce(current);
        const state = await harness();
        await settle();
        state.params.value = { ...state.params.value, cloudsEnabled: false };
        await settle();
        state.params.value = { ...state.params.value, cloudsEnabled: true, cloudResolutionScale: .55, quality: 'balanced' };
        await settle();
        expect(mocks.create).toHaveBeenCalledTimes(1);
        loading.resolve(late);
        await settle(); await settle(); flushFrames();
        expect(late.destroy).toHaveBeenCalledTimes(1);
        expect(current.destroy).not.toHaveBeenCalled();
        expect(mocks.create).toHaveBeenCalledTimes(2);
        expect(mocks.acquire).toHaveBeenCalledTimes(1);
        expect(state.listeners.size).toBe(1);
        expect(mocks.apply.mock.calls.every(([instance, params]) => instance === current && params.quality === 'balanced')).toBe(true);
    });

    it('destroys a created pipeline and releases its render lease if parameter setup fails', async () => {
        const current = pipeline(); mocks.create.mockResolvedValue(current);
        mocks.apply.mockImplementationOnce(() => { throw new Error('parameter setup failed'); });
        const state = await harness();
        await settle();
        expect(current.destroy).toHaveBeenCalledTimes(1);
        expect(mocks.acquire.mock.results[0].value).toHaveBeenCalledTimes(1);
        expect(state.active()).toBe(false);
        expect(state.controls.value.atmosphere).toBe(true);
        expect(state.viewer.scene.skyAtmosphere.show).toBe(true);
        expect(state.message.error).toHaveBeenCalledTimes(1);
    });

    it('does not create a late flare after the cloud pipeline is disabled', async () => {
        const current = pipeline(); mocks.create.mockResolvedValue(current);
        const state = await harness({ flare: true });
        await settle();
        expect(state.listeners.size).toBe(1);
        state.params.value = { ...state.params.value, cloudsEnabled: false };
        await settle();
        flareModuleGate.resolve(); await settle();
        expect(mocks.flareInstances).toHaveLength(0);
        expect(current.destroy).toHaveBeenCalledTimes(1);
        expect(state.listeners.size).toBe(0);
        expect(state.message.success).not.toHaveBeenCalled();
    });

    it('deduplicates concurrent flare imports and uses the latest enable flag after import', async () => {
        mocks.create.mockResolvedValue(pipeline());
        const state = await harness({ flare: true });
        await settle();
        state.params.value = { ...state.params.value, cloudExposure: 1.2 };
        await settle(); flushFrames();
        state.params.value = { ...state.params.value, lensFlareEnabled: false };
        await settle(); flushFrames();
        flareModuleGate.resolve(); await settle(); flushFrames();
        expect(mocks.flareInstances).toHaveLength(0);
        state.params.value = { ...state.params.value, lensFlareEnabled: true };
        await settle(); flushFrames(); await settle();
        expect(mocks.flareInstances).toHaveLength(1);
    });

    it('creates only one flare when multiple parameter updates wait for the same import', async () => {
        mocks.create.mockResolvedValue(pipeline());
        const state = await harness({ flare: true });
        await settle();
        state.params.value = { ...state.params.value, bloomIntensity: .1 };
        await settle(); flushFrames();
        state.params.value = { ...state.params.value, bloomIntensity: .2 };
        await settle(); flushFrames();
        flareModuleGate.resolve(); await settle(); flushFrames();
        expect(mocks.flareInstances).toHaveLength(1);
        expect(mocks.flareInstances[0].init).toHaveBeenCalledTimes(1);
        expect(mocks.applyFlare.mock.calls.at(-1)?.[1]).toMatchObject({ bloomIntensity: .2 });
    });

    it('does not destroy an already torn down pipeline twice when its old lazy import fails', async () => {
        const current = pipeline(); mocks.create.mockResolvedValue(current);
        const state = await harness({ flare: true });
        await settle();
        state.params.value = { ...state.params.value, cloudsEnabled: false };
        await settle();
        flareModuleGate.reject(new Error('canceled flare import failed'));
        await settle();
        expect(current.destroy).toHaveBeenCalledTimes(1);
        expect(state.message.error).not.toHaveBeenCalled();
        expect(state.active()).toBe(false);
    });

    it('cleans both stages and budget listener when initial flare setup throws', async () => {
        const current = pipeline(); mocks.create.mockResolvedValue(current);
        mocks.flareInitError = new Error('flare init failed');
        const state = await harness({ flare: true });
        await settle(); flareModuleGate.resolve(); await settle();
        expect(mocks.flareInstances[0].destroy).toHaveBeenCalledTimes(1);
        expect(current.destroy).toHaveBeenCalledTimes(1);
        expect(state.listeners.size).toBe(0);
        expect(mocks.acquire.mock.results[0].value).toHaveBeenCalledTimes(1);
        expect(state.message.error).toHaveBeenCalledTimes(1);
    });

    it('handles a runtime flare failure without rejecting an unobserved promise or killing the cloud pipeline', async () => {
        const current = pipeline(); mocks.create.mockResolvedValue(current);
        const state = await harness();
        await settle(); flushFrames();
        mocks.flareInitError = new Error('runtime flare init failed');
        state.params.value = { ...state.params.value, lensFlareEnabled: true };
        await settle(); flushFrames(); flareModuleGate.resolve(); await settle();
        expect(mocks.flareInstances[0].destroy).toHaveBeenCalledTimes(1);
        expect(current.destroy).not.toHaveBeenCalled();
        expect(state.active()).toBe(true);
        expect(state.listeners.size).toBe(1);
    });

    it('destroys a late initializer after integration cleanup without reacquiring sky or render ownership', async () => {
        const loading = deferred<ReturnType<typeof pipeline>>(); mocks.create.mockReturnValue(loading.promise);
        const state = await harness();
        await settle(); cleanup?.(); cleanup = undefined;
        const late = pipeline(); loading.resolve(late); await settle();
        expect(late.destroy).toHaveBeenCalledTimes(1);
        expect(state.active()).toBe(false);
        expect(state.viewer.scene.skyAtmosphere.show).toBe(true);
        expect(mocks.acquire).not.toHaveBeenCalled();
    });
});
