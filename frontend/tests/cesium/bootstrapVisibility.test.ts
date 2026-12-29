import { describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref, shallowRef } from 'vue';

// Exercise the real visibility watcher without starting WebGL, token loading or component boot.
vi.mock('vue', async (original) => ({
    ...await original<typeof import('vue')>(),
    onMounted: vi.fn(),
    onUnmounted: vi.fn(),
}));
vi.mock('@/api/backend/runtime', () => ({ apiGetRuntimeDefaults: vi.fn() }));
vi.mock('@common/basemap/basemapOptions', () => ({ URL_LAYER_OPTIONS: [] }));
vi.mock('@common/basemap/catalogProjection', () => ({ resolvePresetLayerIds: vi.fn(), resolveRuntimeTokenPoolKey: vi.fn() }));
vi.mock('@common/app/useLocale', () => ({ translate: (key: string) => key }));
vi.mock('@common/ui/loading', () => ({ showLoading: vi.fn(), hideLoading: vi.fn() }));
vi.mock('@common/services/runtimeMapTokens', () => ({ markRuntimeMapTokenFailed: vi.fn(), loadRuntimeMapTokens: vi.fn() }));
vi.mock('@common/user/stores/useUserPreferencesStore', () => ({ readCachedPreferredBasemap: vi.fn() }));
vi.mock('@common/composables/useTimerRegistry', () => ({ useTimerRegistry: () => ({ later: vi.fn(), frame: vi.fn(), cancel: vi.fn() }) }));
vi.mock('@cesium-domain/composables/interaction/useCesiumRenderMode', () => ({ initRequestRenderMode: vi.fn() }));
vi.mock('@cesium-domain/modules/cloud', () => ({ setupCloudIntegration: vi.fn() }));
vi.mock('../../src/domains/cesium/composables/scene/cesiumAtmosphere', () => ({ configureSolarLighting: vi.fn() }));
vi.mock('../../src/domains/cesium/composables/core/cesiumRuntime', () => ({ loadCesiumRuntime: vi.fn() }));
vi.mock('../../src/domains/cesium/composables/core/cesiumTimeSystem', () => ({ configureBeijingTimeSystem: vi.fn() }));
vi.mock('../../src/domains/cesium/composables/scene/useCesiumCreditHider', () => ({
    useCesiumCreditHider: () => ({ installCreditHider: vi.fn(), cleanupCreditHider: vi.fn(), restoreCreditDisplay: vi.fn() }),
}));
vi.mock('../../src/domains/cesium/composables/core/useCesiumNavigation', () => ({
    useCesiumNavigation: () => ({ initNavigation: vi.fn(), cleanupNavigation: vi.fn() }),
}));
vi.mock('../../src/domains/cesium/composables/core/useCesiumInfoBoxTheme', () => ({
    useCesiumInfoBoxTheme: () => ({ bindInfoBoxTheme: vi.fn(), watchThemeChange: vi.fn(), cleanupInfoBoxTheme: vi.fn() }),
}));
vi.mock('../../src/domains/cesium/composables/terrain/groundPlacementService', () => ({ assertGroundPlacementRegistry: vi.fn() }));
vi.mock('../../src/domains/cesium/providers/terrain/ArcGISTerrainProvider', () => ({ destroySharedLercPool: vi.fn() }));
vi.mock('../../src/domains/cesium/providers/terrain/GeoTerrainProvider', () => ({ destroySharedGeoDecodePool: vi.fn() }));

import { useCesiumBootstrap, type UseCesiumBootstrapDeps } from '../../src/domains/cesium/composables/core/useCesiumBootstrap';

function createHarness({ active = true, ready = false, complete = false } = {}) {
    const scope = effectScope();
    const viewer = {
        useDefaultRenderLoop: true,
        isDestroyed: vi.fn(() => false),
        resize: vi.fn(),
        destroy: vi.fn(),
        camera: { cancelFlight: vi.fn() },
        scene: { requestRender: vi.fn() },
    };
    const retainedRecords = [{ id: 'buildings', name: '建筑', visible: false, opacity: 0.45 }];
    const deps = {
        active: ref(active),
        cesiumReady: ref(ready),
        bootComplete: ref(complete),
        getViewer: vi.fn(() => viewer),
        getCesium: vi.fn(() => ({})),
        setViewer: vi.fn(),
        setCesium: vi.fn(),
        getCesiumIonToken: () => '',
        getTiandituToken: () => '',
        emit: vi.fn(),
        message: { info: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() },
        showPlayerGuide: ref(false),
        cesiumToolPanelOpen: ref(false),
        runtimeMapTokens: ref({}),
        activeBasemap: ref('imagery'),
        customXyzBasemapUrl: ref(''),
        advancedEffectControls: ref({}),
        atmosphereParams: ref({}),
        cloudParams: ref({}),
        layers: { cleanupLayers: vi.fn(), applyBasemap: vi.fn() },
        cesiumLayersStore: { records: retainedRecords },
        drawMeasureStore: { reset: vi.fn() },
        drawMeasureFeature: { cancel: vi.fn(), reset: vi.fn() },
        routeFeature: { reset: vi.fn() },
        playerController: { isActive: ref(false), stopPlayer: vi.fn() },
        dataImport: { loadedDataSources: shallowRef(retainedRecords), clearAllDataSources: vi.fn() },
        modelManager: { dispose: vi.fn() },
        cameraEnhanced: { cleanup: vi.fn() },
        heightSampler: { cleanup: vi.fn() },
        attrViewExtentSync: { start: vi.fn(), stop: vi.fn() },
        cameraAttitude: ref({ heading: 0, pitch: 0, roll: 0, height: 100 }),
        syncTileZoomLevel: vi.fn(),
        updateGroundAtmosphereFade: vi.fn(),
        setupInteractions: vi.fn(),
        cleanupInteractions: vi.fn(),
        cleanupTools: vi.fn(),
        restoreCameraFromUrl: vi.fn(() => true),
        restoreBasemapFromUrl: vi.fn(),
        syncBasemapToUrl: vi.fn(),
        bindCameraViewSync: vi.fn<(options?: { getActivePresetId: () => string }) => void>(),
        cleanupCameraViewSync: vi.fn(),
        flyToHome: vi.fn(),
        cleanupAdapter: vi.fn(),
        cleanupReverseGeocodePick: vi.fn(),
    } satisfies UseCesiumBootstrapDeps;
    scope.run(() => useCesiumBootstrap(deps));
    return { scope, viewer, deps, retainedRecords };
}

function expectRetained({ viewer, deps, retainedRecords }: ReturnType<typeof createHarness>) {
    expect(deps.dataImport.loadedDataSources.value).toBe(retainedRecords);
    expect(deps.cesiumLayersStore.records).toBe(retainedRecords);
    expect(retainedRecords).toEqual([{ id: 'buildings', name: '建筑', visible: false, opacity: 0.45 }]);
    expect(deps.dataImport.clearAllDataSources).not.toHaveBeenCalled();
    expect(deps.layers.cleanupLayers).not.toHaveBeenCalled();
    expect(deps.cleanupAdapter).not.toHaveBeenCalled();
    expect(deps.drawMeasureFeature.reset).not.toHaveBeenCalled();
    expect(deps.drawMeasureStore.reset).not.toHaveBeenCalled();
    expect(deps.routeFeature.reset).not.toHaveBeenCalled();
    expect(deps.modelManager.dispose).not.toHaveBeenCalled();
    expect(viewer.destroy).not.toHaveBeenCalled();
}

describe('Cesium retained scene visibility', () => {
    it('waits for the viewer to become ready before accessing its render loop', async () => {
        const harness = createHarness();
        try {
            harness.deps.active.value = false;
            harness.deps.bootComplete.value = true;
            await nextTick();
            expect(harness.deps.getViewer).not.toHaveBeenCalled();
            expect(harness.deps.cleanupCameraViewSync).not.toHaveBeenCalled();
            expect(harness.viewer.useDefaultRenderLoop).toBe(true);
            expectRetained(harness);
        } finally { harness.scope.stop(); }
    });

    it.each(['unavailable', 'destroyed'])('ignores a ready viewer that is %s', async (kind) => {
        const harness = createHarness({ ready: true, complete: true });
        try {
            if (kind === 'unavailable') harness.deps.getViewer.mockReturnValue(null as any);
            else harness.viewer.isDestroyed.mockReturnValue(true);
            harness.deps.active.value = false;
            await nextTick();
            expect(harness.deps.cleanupCameraViewSync).not.toHaveBeenCalled();
            expect(harness.viewer.camera.cancelFlight).not.toHaveBeenCalled();
            expectRetained(harness);
        } finally { harness.scope.stop(); }
    });

    it('keeps the render loop running while hidden so no visibility change can freeze the scene', async () => {
        const harness = createHarness({ active: false });
        try {
            harness.deps.cesiumReady.value = true;
            await nextTick();
            expect(harness.deps.cleanupCameraViewSync).toHaveBeenCalledOnce();
            expect(harness.deps.attrViewExtentSync.stop).toHaveBeenCalledOnce();
            expect(harness.viewer.useDefaultRenderLoop).toBe(true);
            harness.deps.bootComplete.value = true;
            await nextTick();
            expect(harness.viewer.useDefaultRenderLoop).toBe(true);
            expectRetained(harness);
        } finally { harness.scope.stop(); }
    });

    it('restarts a render loop that Cesium stopped after a render error when shown again', async () => {
        const harness = createHarness({ active: false, ready: true, complete: true });
        const widget = { isDestroyed: () => false, _useDefaultRenderLoop: false, _renderLoopRunning: false };
        Object.defineProperty(harness.viewer, 'useDefaultRenderLoop', {
            get: () => widget._useDefaultRenderLoop,
            set: (value: boolean) => {
                if (widget._useDefaultRenderLoop === value) return;
                widget._useDefaultRenderLoop = value;
                if (value && !widget._renderLoopRunning) widget._renderLoopRunning = true;
            },
        });
        (harness.viewer as any).cesiumWidget = widget;
        try {
            harness.deps.active.value = true;
            await nextTick();
            expect(widget._useDefaultRenderLoop).toBe(true);
            expect(widget._renderLoopRunning).toBe(true);
            expect(harness.viewer.resize).toHaveBeenCalledOnce();
            expectRetained(harness);
        } finally { harness.scope.stop(); }
    });

    it('restores rendering, current dimensions and live synchronization when shown again', async () => {
        const harness = createHarness({ active: false, ready: true, complete: true });
        try {
            harness.viewer.useDefaultRenderLoop = false;
            harness.deps.active.value = true;
            await nextTick();
            expect(harness.viewer.useDefaultRenderLoop).toBe(true);
            expect(harness.viewer.resize).toHaveBeenCalledOnce();
            expect(harness.viewer.scene.requestRender).toHaveBeenCalledOnce();
            expect(harness.deps.attrViewExtentSync.start).toHaveBeenCalledOnce();
            expect(harness.deps.bindCameraViewSync).toHaveBeenCalledOnce();
            const getBasemap = harness.deps.bindCameraViewSync.mock.calls[0][0]!.getActivePresetId;
            expect(getBasemap()).toBe('imagery');
            harness.deps.activeBasemap.value = 'streets';
            expect(getBasemap()).toBe('streets');
            expectRetained(harness);
        } finally { harness.scope.stop(); }
    });

    it('stops hidden camera and drawing activity while preserving completed scene data', async () => {
        const harness = createHarness({ ready: true, complete: true });
        try {
            harness.deps.active.value = false;
            await nextTick();
            expect(harness.viewer.useDefaultRenderLoop).toBe(true);
            expect(harness.viewer.camera.cancelFlight).toHaveBeenCalledOnce();
            expect(harness.deps.playerController.stopPlayer).toHaveBeenCalledOnce();
            expect(harness.deps.drawMeasureFeature.cancel).toHaveBeenCalledOnce();
            expect(harness.deps.cleanupReverseGeocodePick).toHaveBeenCalledOnce();
            expect(harness.deps.cleanupCameraViewSync).toHaveBeenCalledOnce();
            expect(harness.deps.attrViewExtentSync.stop).toHaveBeenCalledOnce();
            expectRetained(harness);
        } finally { harness.scope.stop(); }
    });

    it('can pause and resume repeatedly without clearing layers, metadata or completed drawings', async () => {
        const harness = createHarness({ ready: true, complete: true });
        try {
            for (let i = 0; i < 3; i++) {
                harness.deps.active.value = false;
                await nextTick();
                expect(harness.viewer.useDefaultRenderLoop).toBe(true);
                harness.deps.active.value = true;
                await nextTick();
                expect(harness.viewer.useDefaultRenderLoop).toBe(true);
                expectRetained(harness);
            }
            expect(harness.deps.cleanupCameraViewSync).toHaveBeenCalledTimes(3);
            expect(harness.deps.bindCameraViewSync).toHaveBeenCalledTimes(3);
            expect(harness.deps.attrViewExtentSync.stop).toHaveBeenCalledTimes(3);
            expect(harness.deps.attrViewExtentSync.start).toHaveBeenCalledTimes(3);
        } finally { harness.scope.stop(); }
    });

    it('pauses clock.shouldAnimate while hidden and restores its previous state when shown', async () => {
        const harness = createHarness({ ready: true, complete: true });
        (harness.viewer as any).clock = { shouldAnimate: true };
        try {
            harness.deps.active.value = false;
            await nextTick();
            expect((harness.viewer as any).clock.shouldAnimate).toBe(false);
            expect(harness.viewer.useDefaultRenderLoop).toBe(true);

            harness.deps.active.value = true;
            await nextTick();
            expect((harness.viewer as any).clock.shouldAnimate).toBe(true);

            // Respect user-paused clock when hiding and showing again
            (harness.viewer as any).clock.shouldAnimate = false;
            harness.deps.active.value = false;
            await nextTick();
            expect((harness.viewer as any).clock.shouldAnimate).toBe(false);
            harness.deps.active.value = true;
            await nextTick();
            expect((harness.viewer as any).clock.shouldAnimate).toBe(false);
        } finally { harness.scope.stop(); }
    });
});
