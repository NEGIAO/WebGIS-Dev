import { afterEach, describe, expect, it, vi } from 'vitest';
import { effectScope, ref, shallowRef } from 'vue';

afterEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('Cesium cold boot optimization (P2.4)', () => {
    it('loads widgets.css and Cesium.js in parallel in loadCesiumRuntime', async () => {
        const order: string[] = [];
        let resolveScript!: () => void;
        const scriptPromise = new Promise<void>((resolve) => {
            resolveScript = resolve;
        });
        const appended: any[] = [];
        vi.stubGlobal('window', { Cesium: undefined });
        vi.stubGlobal('document', {
            getElementById: () => null,
            createElement: () => {
                const el: any = {
                    rel: '',
                    id: '',
                    href: '',
                    onload: null,
                    onerror: null,
                    remove: vi.fn(),
                    getAttribute(name: string) { return this[name]; },
                };
                return el;
            },
            head: {
                appendChild: (el: any) => {
                    order.push(`css:${el.href}`);
                    appended.push(el);
                    queueMicrotask(() => el.onload?.());
                },
            },
        });
        vi.doMock('cesium', () => ({
            CESIUM_BASE_URL: '/cesium/',
            getActiveCesiumBaseUrl: () => '/cesium/',
            ensureCesiumLoaded: () => {
                order.push('script:start');
                return scriptPromise.then(() => {
                    (window as any).Cesium = { VERSION: '1.146' };
                });
            },
        }));
        vi.doMock('../../src/domains/cesium/composables/core/billboardReuseFix', () => ({
            installBillboardReuseFix: vi.fn(),
        }));
        vi.doMock('../../src/domains/cesium/composables/core/primitiveBoundingSphereFix', () => ({
            installPrimitiveBoundingSphereFix: vi.fn(),
        }));

        const { loadCesiumRuntime } = await import('../../src/domains/cesium/composables/core/cesiumRuntime');
        const loading = loadCesiumRuntime();
        // CSS link MUST already be inserted before ensureCesiumLoaded() finishes
        expect(order).toEqual(['css:/cesium/Widgets/widgets.css', 'script:start']);
        resolveScript();
        await loading;
    });

    it('preloads widgets.css and runs registered warmup hooks during scheduleCesiumWarmup', async () => {
        vi.useFakeTimers();
        const appended: any[] = [];
        const ensureLoaded = vi.fn(() => Promise.resolve());
        vi.stubGlobal('navigator', { connection: undefined });
        vi.stubGlobal('window', {
            setTimeout: globalThis.setTimeout,
            requestIdleCallback: (cb: () => void) => cb(),
        });
        vi.stubGlobal('document', {
            querySelector: () => null,
            createElement: () => {
                const el: any = { attrs: {} as Record<string, string>, setAttribute(k: string, v: string) { this.attrs[k] = v; } };
                return el;
            },
            head: { appendChild: (el: any) => appended.push(el) },
        });
        vi.doMock('@/cesium-shim', () => ({
            getActiveCesiumBaseUrl: () => '/cesium/',
            ensureCesiumLoaded: ensureLoaded,
        }));

        const { registerCesiumWarmupHook, scheduleCesiumWarmup, resetCesiumWarmupForTest } = await import(
            '@common/data-import/cesiumWarmup'
        );
        resetCesiumWarmupForTest();
        const hook = vi.fn();
        const dispose = registerCesiumWarmupHook(hook);
        try {
            scheduleCesiumWarmup(100);
            await vi.advanceTimersByTimeAsync(150);
            await Promise.resolve();
            expect(appended.some((el) => el.href === '/cesium/Widgets/widgets.css' && el.rel === 'preload')).toBe(true);
            expect(ensureLoaded).toHaveBeenCalledTimes(1);
            expect(hook).toHaveBeenCalledTimes(1);
        } finally {
            dispose();
            resetCesiumWarmupForTest();
            vi.useRealTimers();
        }
    });

    it('bootCesium parallelizes tokens, runtime and conditional defaults and picks final basemap before initViewer', async () => {
        let onMountedCb: (() => void) | null = null;
        const callOrder: string[] = [];
        let capturedInitBasemap = '';
        const hideLoading = vi.fn();
        const showLoading = vi.fn();
        const apiDefaults = vi.fn(async () => {
            callOrder.push('defaults');
            return { data: { default_basemap_index: 1 } };
        });

        vi.doMock('vue', async (orig) => ({
            ...await orig<typeof import('vue')>(),
            onMounted: (cb: () => void) => { onMountedCb = cb; },
            onUnmounted: vi.fn(),
        }));
        vi.doMock('@/api/backend/runtime', () => ({ apiGetRuntimeDefaults: apiDefaults }));
        vi.doMock('@common/basemap/basemapOptions', () => ({ URL_LAYER_OPTIONS: ['preset_0', 'preset_1'] }));
        vi.doMock('@common/app/useLocale', () => ({ translate: (k: string) => k }));
        vi.doMock('@common/ui/loading', () => ({ showLoading, hideLoading }));
        vi.doMock('@common/services/runtimeMapTokens', () => ({
            markRuntimeMapTokenFailed: vi.fn(() => ({ switched: false })),
            loadRuntimeMapTokens: vi.fn(async () => {
                callOrder.push('tokens');
                return { tiandituTk: '', ovitalTdtkey: '', henuArcgisToken: '', cesiumIonToken: '' };
            }),
        }));
        vi.doMock('@common/user/stores/useUserPreferencesStore', () => ({ readCachedPreferredBasemap: () => null }));
        vi.doMock('@common/composables/useTimerRegistry', () => ({
            useTimerRegistry: () => ({ later: vi.fn(() => 1), frame: vi.fn(() => 1), cancel: vi.fn() }),
        }));
        vi.doMock('@cesium-domain/composables/interaction/useCesiumRenderMode', () => ({ initRequestRenderMode: vi.fn() }));
        vi.doMock('@cesium-domain/modules/cloud', () => ({ setupCloudIntegration: vi.fn(() => () => {}) }));
        vi.doMock('../../src/domains/cesium/composables/scene/cesiumAtmosphere', () => ({ configureSolarLighting: vi.fn() }));
        vi.doMock('../../src/domains/cesium/composables/core/cesiumRuntime', () => ({
            loadCesiumRuntime: vi.fn(async () => {
                callOrder.push('runtime');
                return {
                    Color: { WHITE: {} },
                    Math: { toDegrees: (v: number) => v, toRadians: (v: number) => v },
                    Cartographic: { fromCartesian: () => ({ longitude: 0, latitude: 0, height: 100 }) },
                    Viewer: function FakeViewer(this: any) {
                        capturedInitBasemap = activeBasemap.value;
                        this.isDestroyed = () => false;
                        this.resize = vi.fn();
                        this.destroy = vi.fn();
                        this.resolutionScale = 1;
                        this.camera = {
                            heading: 0,
                            pitch: -1,
                            roll: 0,
                            positionWC: {},
                            changed: { addEventListener: () => () => {} },
                            moveEnd: { addEventListener: () => () => {} },
                            cancelFlight: vi.fn(),
                        };
                        this.scene = {
                            globe: { tilesLoaded: true, tileLoadProgressEvent: { addEventListener: () => () => {} } },
                            postRender: { addEventListener: () => () => {} },
                            renderError: { addEventListener: () => () => {} },
                            requestRender: vi.fn(),
                        };
                    },
                };
            }),
        }));
        vi.doMock('../../src/domains/cesium/composables/core/cesiumTimeSystem', () => ({ configureBeijingTimeSystem: vi.fn() }));
        vi.doMock('../../src/domains/cesium/composables/scene/useCesiumCreditHider', () => ({
            useCesiumCreditHider: () => ({ installCreditHider: vi.fn(), cleanupCreditHider: vi.fn(), restoreCreditDisplay: vi.fn() }),
        }));
        vi.doMock('../../src/domains/cesium/composables/core/useCesiumNavigation', () => ({
            useCesiumNavigation: () => ({ initNavigation: vi.fn(), cleanupNavigation: vi.fn() }),
        }));
        vi.doMock('../../src/domains/cesium/composables/core/useCesiumInfoBoxTheme', () => ({
            useCesiumInfoBoxTheme: () => ({ bindInfoBoxTheme: vi.fn(), watchThemeChange: vi.fn(), cleanupInfoBoxTheme: vi.fn() }),
        }));
        vi.doMock('../../src/domains/cesium/composables/terrain/groundPlacementService', () => ({ assertGroundPlacementRegistry: vi.fn() }));
        vi.doMock('../../src/domains/cesium/providers/terrain/ArcGISTerrainProvider', () => ({ destroySharedLercPool: vi.fn() }));
        vi.doMock('../../src/domains/cesium/providers/terrain/GeoTerrainProvider', () => ({ destroySharedGeoDecodePool: vi.fn() }));

        vi.stubGlobal('document', { getElementById: () => ({}) });
        vi.stubGlobal('window', { devicePixelRatio: 3 });

        const { useCesiumBootstrap } = await import('../../src/domains/cesium/composables/core/useCesiumBootstrap');
        const activeBasemap = ref('preset_0');
        let viewerRef: any = null;
        let cesiumRef: any = {};
        const initRemoteServiceBindings = vi.fn();
        const addBaseImageryLayers = vi.fn();
        const capturedErrors: any[] = [];
        const scope = effectScope();
        scope.run(() => useCesiumBootstrap({
            active: ref(false),
            cesiumReady: ref(false),
            bootComplete: ref(false),
            getViewer: () => viewerRef,
            getCesium: () => cesiumRef,
            setViewer: (v: any) => { viewerRef = v; },
            setCesium: (ns: any) => { cesiumRef = ns; },
            getCesiumIonToken: () => '',
            getTiandituToken: () => '',
            emit: vi.fn(),
            message: { info: vi.fn(), success: vi.fn(), error: vi.fn((...args: any[]) => capturedErrors.push(args)), warning: vi.fn() },
            showPlayerGuide: ref(false),
            cesiumToolPanelOpen: ref(false),
            runtimeMapTokens: ref({}),
            activeBasemap,
            customXyzBasemapUrl: ref(''),
            advancedEffectControls: ref({}),
            atmosphereParams: ref({}),
            cloudParams: ref({}),
            layers: {
                createImageryProviderViewModels: () => [],
                getSelectedImageryProviderViewModel: () => undefined,
                createTerrainProviderViewModels: () => [],
                getSelectedTerrainProviderViewModel: () => undefined,
                bindLayerPickerStateSync: vi.fn(),
                registerCapabilitiesProxyBuilder: vi.fn(),
                initRemoteServiceBindings,
                addBaseImageryLayers,
                initCustomTerrain: async () => true,
                cleanupLayers: vi.fn(),
            },
            cesiumLayersStore: { records: [] },
            drawMeasureStore: { reset: vi.fn() },
            drawMeasureFeature: { cancel: vi.fn(), reset: vi.fn() },
            routeFeature: { reset: vi.fn() },
            playerController: { isActive: ref(false), stopPlayer: vi.fn() },
            dataImport: { loadedDataSources: shallowRef([]), clearAllDataSources: vi.fn() },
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
            restoreCameraFromUrl: () => true,
            restoreBasemapFromUrl: () => null,
            syncBasemapToUrl: vi.fn(),
            bindCameraViewSync: vi.fn(),
            cleanupCameraViewSync: vi.fn(),
            flyToHome: vi.fn(),
            cleanupAdapter: vi.fn(),
            cleanupReverseGeocodePick: vi.fn(),
        }));
        try {
            onMountedCb!();
            await vi.waitFor(() => expect(addBaseImageryLayers.mock.calls.length + capturedErrors.length).toBeGreaterThan(0));
            expect(capturedErrors).toEqual([]);
            expect(addBaseImageryLayers).toHaveBeenCalledTimes(1);
            expect(showLoading).toHaveBeenCalledWith('loading.cesiumScene', { timeoutMs: 0, owner: 'cesium-boot' });
            expect(hideLoading).toHaveBeenCalledWith('cesium-boot');
            expect(callOrder).toEqual(expect.arrayContaining(['tokens', 'runtime', 'defaults']));
            expect(capturedInitBasemap).toBe('preset_1');
            expect(viewerRef.resolutionScale).toBe(0.5); // DPR 3 -> capped to 1.5x
            expect(viewerRef.scene.debugShowFramesPerSecond).toBe(true); // LOCKED RED LINE
            expect(initRemoteServiceBindings).toHaveBeenCalledTimes(1);
        } finally {
            scope.stop();
        }
    });
});
