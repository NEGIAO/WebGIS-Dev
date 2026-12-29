import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { useAttrStore } from '@common/attribute/stores/useAttrStore';
import { buildLayerDataset, computeDatasetSignature, getRowExtent } from '@common/attribute/stores/attrStoreHelpers';
import { buildCesiumAttrDataset } from '@cesium-domain/layers/toc-adapters/cesiumAttrDataset';
import { createBasemapLayerBootstrap } from '@ol/basemap/composables/useBasemapLayerBootstrap';
import { symbolsEqual } from '@cesium-domain/services/portrayal/cesiumEntityCompiler';
import { parseKmlPolygonStackingRanks } from '@cesium-domain/composables/dataImport/loaders/utils';
import XYZ from 'ol/source/XYZ';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel: string) => readFileSync(`${root}${rel}`, 'utf8');

describe('Phase 4 OL/Cesium 性能与交互优化回归', () => {
    beforeEach(() => {
        setActivePinia(createPinia());
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('P4.1: 属性表隐藏态导入 2000 要素不调用 resolveFeatures，打开后按需物化且 extent 惰性求值', () => {
        const resolveFeatures = vi.fn(() =>
            Array.from({ length: 2000 }, (_, i) => ({
                id: `f_${i}`,
                properties: { name: `Item ${i}`, val: i },
                geometry: { type: 'Point', coordinates: [114 + i * 0.0001, 34] },
            })),
        );
        const store = useAttrStore();
        store.syncLayers([
            { id: 'big_1', name: 'BigLayer', revision: 1, featureCount: 2000, features: [], resolveFeatures },
        ]);
        expect(resolveFeatures).not.toHaveBeenCalled();
        expect(store.datasets.big_1).toBeUndefined();

        store.openTable('big_1', 'BigLayer');
        expect(resolveFeatures).toHaveBeenCalledTimes(1);
        expect(store.activeRows).toHaveLength(2000);
        // 惰性 extent getter 不影响 computeDatasetSignature
        const dataset = buildLayerDataset({
            id: 'sig_1',
            name: 'Sig',
            features: [{ id: 'a', properties: { k: 'v' }, geometry: { type: 'Point', coordinates: [10, 20] } }],
        });
        const sig = computeDatasetSignature(dataset);
        expect(sig).toContain('Sig|');
        expect(Object.getOwnPropertyDescriptor(dataset.rows[0], 'extent')?.get).toBeTypeOf('function');
        expect(getRowExtent(dataset.rows[0])).toEqual([10, 20, 10, 20]);
    });

    it('P4.1: buildCesiumAttrDataset 延迟调用 Cartographic.fromCartesian 直到访问 extent', () => {
        const fromCartesian = vi.fn((p: any) => ({ longitude: p.lonRad, latitude: p.latRad }));
        const Cesium = {
            Cartographic: { fromCartesian },
            Math: { toDegrees: (r: number) => (r * 180) / Math.PI },
            JulianDate: { now: () => ({}) },
        };
        const entities = [
            {
                id: 'e1',
                name: 'Node 1',
                position: { x: 1, y: 2, z: 3, lonRad: 0.5, latRad: 0.5 },
                properties: { getValue: () => ({ label: 'A' }) },
            },
        ];
        const { dataset } = buildCesiumAttrDataset({ Cesium, entities, layerId: 'l1', layerName: 'Layer 1' });
        expect(dataset).not.toBeNull();
        expect(fromCartesian).not.toHaveBeenCalled();
        const ext = dataset!.rows[0].extent;
        expect(fromCartesian).toHaveBeenCalledTimes(1);
        expect(ext).toBeTruthy();
        // 第二次读取命中缓存
        expect(dataset!.rows[0].extent).toEqual(ext);
        expect(fromCartesian).toHaveBeenCalledTimes(1);
        expect(dataset!.rows[0].searchText).toContain('node 1');
    });

    it('P4.2: createBasemapLayerBootstrap 启动期仅实例化可见预设栈图层（而非全部 110+ 个）', () => {
        const layerInstances: Record<string, any> = {};
        const createSource = vi.fn(() => new XYZ({ url: 'https://example.com/{z}/{x}/{y}.png' }));
        const configs = Array.from({ length: 110 }, (_, i) => ({
            id: `bm_${i}`,
            zBand: 'basemap',
            serviceType: 'xyz',
            createSource,
        }));
        const list = configs.map((c, i) => ({
            id: c.id,
            name: c.id,
            visible: i === 0,
            opacity: 1,
        }));
        const bootstrap = createBasemapLayerBootstrap({
            layerListRef: { value: list },
            layerConfigs: configs,
            layerInstances,
            monitorLayerTimeout: vi.fn(),
            selectedLayerRef: { value: 'bm_0' },
        });
        const created = bootstrap.initializeBasemapLayers();
        expect(created).toHaveLength(1);
        expect(Object.keys(layerInstances)).toEqual(['bm_0']);
        expect(createSource).toHaveBeenCalledTimes(1);
    });

    it('P4.3/P4.4: 移除 remote adapter 与大气参数 deep watch，并保留关键热路径节流/rAF 守卫', () => {
        const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
        expect(stripComments(read('src/domains/ol/services/olRemoteServiceAdapter.ts'))).not.toMatch(/deep:\s*true/);
        expect(stripComments(read('src/domains/cesium/services/cesiumRemoteServiceAdapter.ts'))).not.toMatch(/deep:\s*true/);
        expect(stripComments(read('src/domains/cesium/composables/scene/useCesiumAtmosphereAndHud.ts'))).not.toMatch(/deep:\s*true/);
        expect(read('src/domains/ol/composables/useMapEventHandlers.ts')).toContain('COORD_THROTTLE_MS');
        expect(read('src/domains/cesium/composables/draw/useCesiumDrawMeasure.ts')).toContain('moveRafId');
        expect(read('src/domains/cesium/composables/draw/drawHandleRegistry.ts')).toContain('moveRafId');
    });

    it('P4.5: symbolsEqual 零分配比较等价、KML 叠放权重支持直接传入 Document、跨引擎免 stringify', () => {
        expect(symbolsEqual({ fillColor: '#fff', lineDash: [4, 2] }, { fillColor: '#fff', lineDash: [4, 2] })).toBe(true);
        expect(symbolsEqual({ fillColor: '#fff', lineDash: [4, 2] }, { fillColor: '#fff', lineDash: [4, 3] })).toBe(false);
        expect(symbolsEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);

        const fakeDoc: any = {
            documentElement: {
                tagName: 'kml',
                children: [
                    {
                        tagName: 'Folder',
                        children: [
                            { tagName: 'name', textContent: 'F1', children: [] },
                            {
                                tagName: 'Placemark',
                                children: [],
                                getElementsByTagName: (tag: string) => (tag === 'Polygon' ? [{}] : []),
                            },
                        ],
                    },
                    {
                        tagName: 'Folder',
                        children: [
                            { tagName: 'name', textContent: 'F2', children: [] },
                            {
                                tagName: 'Placemark',
                                children: [],
                                getElementsByTagName: (tag: string) => (tag === 'LineString' ? [{}] : []),
                            },
                        ],
                    },
                ],
            },
        };
        expect(parseKmlPolygonStackingRanks(fakeDoc)).toEqual([0, 1]);
        expect(read('src/domains/ol/layer/composables/useLayerCrsRedeclare.ts')).toContain('readGeoJsonCooperatively');
        expect(read('src/domains/ol/layer/style/useManagedLayerStyle.ts')).not.toContain('JSON.stringify([text, effective])');
        expect(read('src/domains/cesium/composables/dataImport/loaders/kmlLoader.ts')).toContain('xmlDoc ?? preparedText');
        expect(read('src/app/composables/useHomeCrossEngineTransfer.ts')).toContain('exported.data ?? exported.text');
    });

    it('V3.7.63: symbolsEqual 忽略 undefined 键、支持嵌套对象；GeoJSON 直传不误判 ArrayBuffer；olPresentationCapabilities 读取源要素字段；sharedGeolocation 尊重 maximumAge=0', async () => {
        expect(symbolsEqual({ fillColor: '#fff', strokeWidth: undefined }, { fillColor: '#fff' })).toBe(true);
        expect(symbolsEqual({ meta: { a: 1 } }, { meta: { a: 1 } })).toBe(true);
        expect(symbolsEqual({ meta: { a: 1 } }, { meta: { a: 2 } })).toBe(false);

        const dataImportSrc = read('src/domains/cesium/composables/dataImport/useCesiumDataImport.ts');
        expect(dataImportSrc).toContain('!(payload.content instanceof ArrayBuffer)');
        expect(dataImportSrc).toContain('loadStructuredContent');
        expect(read('src/domains/cesium/composables/interaction/useCesiumSceneFacade.ts')).toContain('hasStructuredContent');
        expect(read('src/domains/ol/composables/useMapBasemapInstances.ts')).toContain('invalidateBasemapConfigMapCache');
        expect(read('src/domains/ol/composables/useRuntimeMapTokenPool.ts')).toContain('invalidateBasemapConfigMapCache');

        const { olPresentationCapabilities } = await import('@ol/services/portrayal/olPresentationBinding');
        const caps = olPresentationCapabilities({
            features: null as any,
            layer: {
                get: () => false,
                getSource: () => ({
                    getFeatures: () => [
                        { getGeometryName: () => 'geometry', getKeys: () => ['geometry', 'name', 'area', '_internal'] },
                    ],
                }),
            } as any,
        });
        expect(caps.fields).toEqual(['name', 'area']);

        const { requestSharedBrowserPosition, clearSharedGeolocationCache } = await import('@common/map-view/services/sharedGeolocation');
        clearSharedGeolocationCache();
        let calls = 0;
        vi.stubGlobal('navigator', {
            geolocation: {
                getCurrentPosition: (ok: (pos: any) => void) => {
                    calls += 1;
                    ok({ coords: { latitude: 34.8 + calls * 0.01, longitude: 114.3, accuracy: 10 }, timestamp: Date.now() });
                },
            },
        });
        const p1 = await requestSharedBrowserPosition({ maximumAge: 60_000 });
        const p2 = await requestSharedBrowserPosition({ maximumAge: 0 });
        expect(calls).toBe(2);
        expect(p2.coords.latitude).not.toBe(p1.coords.latitude);
    });
});
