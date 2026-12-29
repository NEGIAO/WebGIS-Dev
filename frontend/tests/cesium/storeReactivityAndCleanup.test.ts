import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isProxy, nextTick, ref, shallowRef, watch } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { useCesiumLayersStore } from '@cesium-domain/stores/cesiumLayers';
import { reconcileImportedRecords } from '@cesium-domain/stores/cesiumLayerSync';
import { createStyleDocument } from '@common/portrayal';
import { createDataSourceLifecycle } from '@cesium-domain/composables/dataImport/dataSourceLifecycle';
import { useCesiumBasemapSwitcher } from '@cesium-domain/composables/layers/useCesiumBasemapSwitcher';

describe('cesiumLayers shallow reactivity, basemap switcher and cleanup leaks (P2.6)', () => {
    beforeEach(() => {
        setActivePinia(createPinia());
    });

    it('keeps records shallow and marks presentation raw while notifying subscribers on scalar edits', async () => {
        const store = useCesiumLayersStore();
        const adapter = {
            setVisible: vi.fn(),
            setOpacity: vi.fn(),
            flyTo: vi.fn(),
            remove: vi.fn(),
        };
        store.registerAdapter(adapter);
        store.syncFromImport([{ id: 'layer_1', name: 'Roads', type: 'geojson' }]);

        const doc = createStyleDocument(undefined, 'import');
        store.setPresentation('layer_1', doc);
        const rec = store.getRecord('layer_1')!;
        expect(isProxy(rec.presentation)).toBe(false);

        const opacitySeen: number[] = [];
        const stop = watch(
            () => store.records.map((r) => r.opacity),
            (vals) => opacitySeen.push(...vals),
        );
        try {
            store.setOpacity('layer_1', 0.4);
            await nextTick();
            expect(store.getRecord('layer_1')?.opacity).toBe(0.4);
            expect(opacitySeen).toEqual([0.4]);
            expect(adapter.setOpacity).toHaveBeenCalledWith('layer_1', 0.4);
        } finally {
            stop();
        }
    });

    it('skips replacing records array in reconcileImportedRecords when nothing changed', () => {
        const initial = reconcileImportedRecords([], [{ id: 'a', name: 'A', type: 'geojson', featureCount: 10 }], 1);
        expect(initial.changed).toBe(true);
        const unchanged = reconcileImportedRecords(initial.nextRecords, [{ id: 'a', name: 'A', type: 'geojson', featureCount: 10 }], 2);
        expect(unchanged.changed).toBe(false);
        expect(unchanged.nextRecords).toBe(initial.nextRecords);

        const changed = reconcileImportedRecords(initial.nextRecords, [{ id: 'a', name: 'A', type: 'geojson', featureCount: 12 }], 3);
        expect(changed.changed).toBe(true);
        expect(changed.nextRecords[0].featureCount).toBe(12);
    });

    it('trips circuit breaker and falls back on Cesium 1.146 errorEvent without reading readyPromise', () => {
        const listeners = new Set<(err?: any) => void>();
        const errEvent = {
            addEventListener: (fn: (err?: any) => void) => { listeners.add(fn); return () => listeners.delete(fn); },
            removeEventListener: (fn: (err?: any) => void) => listeners.delete(fn),
            raise: (err: any) => { for (const fn of [...listeners]) fn(err); },
        };
        const progressEvent = { addEventListener: () => () => {}, removeEventListener: vi.fn() };
        const activeBasemap = ref('broken_preset');
        const message = { warning: vi.fn(), error: vi.fn() };

        const switcher = useCesiumBasemapSwitcher({
            getViewer: () => ({
                imageryLayers: {
                    length: 1,
                    get: () => ({
                        imageryProvider: {
                            _descriptorId: 'broken_layer',
                            errorEvent: errEvent,
                            get readyPromise() {
                                throw new Error('readyPromise must not be accessed in Cesium 1.146');
                            },
                        },
                    }),
                },
                scene: { globe: { tileLoadProgressEvent: progressEvent } },
            }),
            activeBasemap,
            applyBasemap: () => true,
            resolvePresetLayerIds: () => ['broken_layer'],
            message,
            circuitBreakThreshold: 1,
        });

        expect(switcher.switchBasemap('broken_preset')).toBe(true);
        errEvent.raise(new Error('tile error'));
        expect(switcher.isCircuitOpen.value).toBe(true);
        expect(activeBasemap.value).toBe('custom_China_Blender_preset_2');
        expect(message.warning).toHaveBeenCalled();
        switcher.cleanup();
    });

    it('removes stray I3SDataProvider primitives during clearAllDataSources fallback cleanup', () => {
        class FakeI3SDataProvider {}
        class FakeTileset {}
        class FakeModel {}
        const i3sPrim = new FakeI3SDataProvider();
        const primitives = [i3sPrim];
        const remove = vi.fn((p: any) => {
            const idx = primitives.indexOf(p);
            if (idx >= 0) primitives.splice(idx, 1);
        });
        const viewer = {
            isDestroyed: () => false,
            dataSources: { length: 0, get: () => null, remove: vi.fn() },
            scene: {
                primitives: {
                    get length() { return primitives.length; },
                    get: (i: number) => primitives[i],
                    remove,
                },
                requestRender: vi.fn(),
            },
        };
        const Cesium = {
            I3SDataProvider: FakeI3SDataProvider,
            Cesium3DTileset: FakeTileset,
            Model: FakeModel,
        };
        const lifecycle = createDataSourceLifecycle({
            getCesium: () => Cesium,
            getViewer: () => viewer,
            loadedDataSources: shallowRef([]),
            rasterCache: new Map(),
            cancelPendingGltf: vi.fn(),
            message: { info: vi.fn(), error: vi.fn() },
        });
        lifecycle.clearAllDataSources({ silent: true });
        expect(remove).toHaveBeenCalledWith(i3sPrim);
        expect(primitives).toHaveLength(0);
    });
});
