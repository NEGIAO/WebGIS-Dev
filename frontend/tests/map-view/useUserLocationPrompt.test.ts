import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRenderer, defineComponent, ref } from 'vue';
import VectorSource from 'ol/source/Vector';

const toastMock = vi.hoisted(() => {
    const records: any[] = [];
    let seq = 0;
    const remove = vi.fn((id: string) => {
        const idx = records.findIndex((r) => r.id === id);
        if (idx < 0) return;
        const [removed] = records.splice(idx, 1);
        removed?.options?.onClose?.();
    });
    const info = vi.fn((text: string, options: any = {}) => {
        const id = `toast_${++seq}`;
        records.push({ id, text, options });
        return id;
    });
    return {
        records,
        info,
        success: vi.fn(),
        warning: vi.fn(),
        error: vi.fn(),
        remove,
        reset: () => {
            records.length = 0;
            seq = 0;
            info.mockClear();
            remove.mockClear();
            toastMock.success.mockClear();
            toastMock.warning.mockClear();
            toastMock.error.mockClear();
        },
    };
});

vi.mock('@common/shell/useMessage', () => ({
    useMessage: () => ({
        info: toastMock.info,
        success: toastMock.success,
        warning: toastMock.warning,
        error: toastMock.error,
        remove: toastMock.remove,
    }),
}));

const mockFetchIp = vi.hoisted(() => vi.fn());
vi.mock('@common/map-view/services/autoLocationMark', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@common/map-view/services/autoLocationMark')>();
    return {
        ...actual,
        fetchIpLocationCandidate: mockFetchIp,
    };
});

const mockReverse = vi.hoisted(() => vi.fn());
vi.mock('@/api', () => ({
    apiAddressGeocode: vi.fn(),
    apiIpCountry: vi.fn(),
    apiLocationReverse: mockReverse,
}));

vi.mock('@/api/quotaNotice', () => ({
    notifyQuotaExhausted: vi.fn(),
}));

import {
    LOCATION_MOVE_CONFIRM_TIMEOUT_MS,
    normalizeIpExtentToWgs84,
    useUserLocation,
} from '@common/map-view/useUserLocation';
import { buildLayerTree } from '@common/layer-tree/stores/layer/layerTreeBuilder';

function createMapStub() {
    const animate = vi.fn();
    const map: any = {
        getView: () => ({ animate }),
    };
    return { map, animate };
}

function installBrowserStubs() {
    const store = new Map<string, string>();
    const storageStub = {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, String(v)); },
        removeItem: (k: string) => { store.delete(k); },
        clear: () => { store.clear(); },
    };
    const windowStub: any = {
        location: { pathname: '/', search: '', hash: '#/home' },
        history: {
            state: null,
            replaceState: (_s: any, _t: any, url: string) => {
                const hashIdx = url.indexOf('#');
                windowStub.location.hash = hashIdx >= 0 ? url.slice(hashIdx) : '';
            },
        },
        dispatchEvent: vi.fn(),
    };
    vi.stubGlobal('localStorage', storageStub);
    vi.stubGlobal('window', windowStub);
    vi.stubGlobal('CustomEvent', class {
        type: string;
        detail: any;
        constructor(type: string, init?: any) {
            this.type = type;
            this.detail = init?.detail;
        }
    });
}

function mockGeolocation(coords: { lon: number; lat: number; accuracy: number } | null) {
    vi.stubGlobal('navigator', {
        geolocation: {
            getCurrentPosition: (ok: any, err: any) => {
                if (coords) {
                    ok({
                        coords: {
                            longitude: coords.lon,
                            latitude: coords.lat,
                            accuracy: coords.accuracy,
                        },
                    });
                } else {
                    err({ code: 1, message: 'denied' });
                }
            },
        },
    });
}

describe('useUserLocation confirmBeforeMove & TOC sync', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        installBrowserStubs();
        toastMock.reset();
        mockFetchIp.mockReset();
        mockReverse.mockReset();
        mockReverse.mockResolvedValue({ data: { formattedAddress: '河南省开封市金明区' } });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('confirmBeforeMove=true: 立即入 TOC 并显示，但 3s 超时未同意不移动视图', async () => {
        mockGeolocation({ lon: 114.302, lat: 34.8146, accuracy: 18 });
        mockFetchIp.mockResolvedValue(null);

        const { map, animate } = createMapStub();
        const source = new VectorSource();
        const isDomestic = ref(false);
        const onLocationSynced = vi.fn();

        const { zoomToUser } = useUserLocation({
            mapInstance: ref(map),
            userLocationSource: source,
            isDomestic,
            onLocationSynced,
        });

        const locatePromise = zoomToUser({ animate: false, confirmBeforeMove: true });
        await vi.waitFor(() => {
            expect(toastMock.info).toHaveBeenCalledTimes(1);
        });

        // 询问出现时已写入要素并同步 TOC，但视图尚未移动
        expect(source.getFeatures()).toHaveLength(2);
        expect(onLocationSynced).toHaveBeenCalledWith(
            expect.objectContaining({
                source: 'gps',
                lon: 114.302,
                lat: 34.8146,
            }),
        );
        expect(animate).not.toHaveBeenCalled();

        const promptCall = toastMock.info.mock.calls[0];
        expect(promptCall[1].duration).toBe(LOCATION_MOVE_CONFIRM_TIMEOUT_MS);
        expect(promptCall[1].strictDuration).toBe(true);
        expect(promptCall[1].actions).toHaveLength(2);
        expect(promptCall[1].actions[0].primary).toBe(true);
        expect(promptCall[1].actions[0].showCountdown).toBe(true);

        // 模拟 3s 超时自动关闭（触发 onClose）
        const promptId = toastMock.records[0].id;
        toastMock.remove(promptId);

        const result = await locatePromise;
        expect(result).not.toBeNull();
        expect(animate).not.toHaveBeenCalled();
        expect(source.getFeatures()).toHaveLength(2);
        expect(toastMock.success).not.toHaveBeenCalled();
    });

    it('confirmBeforeMove=true: 3s 内点击允许移动则移动视图至 GPS zoom 18', async () => {
        mockGeolocation({ lon: 114.302, lat: 34.8146, accuracy: 12 });
        mockFetchIp.mockResolvedValue(null);

        const { map, animate } = createMapStub();
        const source = new VectorSource();
        const isDomestic = ref(false);
        const onLocationSynced = vi.fn();

        const { zoomToUser } = useUserLocation({
            mapInstance: ref(map),
            userLocationSource: source,
            isDomestic,
            onLocationSynced,
        });

        const locatePromise = zoomToUser({ animate: false, confirmBeforeMove: true });
        await vi.waitFor(() => {
            expect(toastMock.info).toHaveBeenCalledTimes(1);
        });

        expect(animate).not.toHaveBeenCalled();

        const acceptAction = toastMock.info.mock.calls[0][1].actions[0];
        acceptAction.onClick();

        await locatePromise;
        expect(animate).toHaveBeenCalledTimes(1);
        expect(animate.mock.calls[0][0].zoom).toBe(18);
    });

    it('confirmBeforeMove=true: 仅有 IP 定位且允许移动时优先适配范围（或城市级 zoom 11）', async () => {
        mockGeolocation(null);
        mockFetchIp.mockResolvedValue({
            source: 'ip',
            lon: 114.307,
            lat: 34.797,
            accuracyMeters: 20000,
            ipResult: {
                ok: true,
                province: '河南省',
                city: '开封市',
                adcode: '410200',
                extent: [114.1, 34.6, 114.6, 35.0],
            },
        });

        const { map, animate } = createMapStub();
        const fitToLonLatExtent = vi.fn(() => true);
        const source = new VectorSource();
        const isDomestic = ref(false);
        const onLocationSynced = vi.fn();

        const { zoomToUser } = useUserLocation({
            mapInstance: ref(map),
            userLocationSource: source,
            isDomestic,
            fitToLonLatExtent,
            onLocationSynced,
        });

        const locatePromise = zoomToUser({ animate: false, confirmBeforeMove: true });
        await vi.waitFor(() => {
            expect(toastMock.info).toHaveBeenCalledTimes(1);
        });

        expect(onLocationSynced).toHaveBeenCalledWith(
            expect.objectContaining({ source: 'ip' }),
        );
        expect(fitToLonLatExtent).not.toHaveBeenCalled();
        expect(animate).not.toHaveBeenCalled();

        toastMock.info.mock.calls[0][1].actions[0].onClick();
        await locatePromise;

        expect(fitToLonLatExtent).toHaveBeenCalledTimes(1);
        expect(fitToLonLatExtent.mock.calls[0][1].maxZoom).toBe(11);
    });

    it('confirmBeforeMove=true: 点击暂不不移动视图，仍保留 TOC 图层', async () => {
        mockGeolocation({ lon: 114.302, lat: 34.8146, accuracy: 15 });
        mockFetchIp.mockResolvedValue(null);

        const { map, animate } = createMapStub();
        const source = new VectorSource();
        const onLocationSynced = vi.fn();

        const { zoomToUser } = useUserLocation({
            mapInstance: ref(map),
            userLocationSource: source,
            isDomestic: ref(false),
            onLocationSynced,
        });

        const locatePromise = zoomToUser({ animate: false, confirmBeforeMove: true });
        await vi.waitFor(() => {
            expect(toastMock.info).toHaveBeenCalledTimes(1);
        });

        toastMock.info.mock.calls[0][1].actions[1].onClick();
        await locatePromise;

        expect(animate).not.toHaveBeenCalled();
        expect(onLocationSynced).toHaveBeenCalled();
        expect(source.getFeatures()).toHaveLength(2);
    });

    it('silent=true（分享入口）: 不询问、不移动视图、仍同步 TOC', async () => {
        mockGeolocation({ lon: 114.302, lat: 34.8146, accuracy: 15 });
        mockFetchIp.mockResolvedValue(null);

        const { map, animate } = createMapStub();
        const source = new VectorSource();
        const onLocationSynced = vi.fn();

        const { zoomToUser } = useUserLocation({
            mapInstance: ref(map),
            userLocationSource: source,
            isDomestic: ref(false),
            onLocationSynced,
        });

        await zoomToUser({ animate: false, silent: true });

        expect(toastMock.info).not.toHaveBeenCalled();
        expect(animate).not.toHaveBeenCalled();
        expect(onLocationSynced).toHaveBeenCalled();
        expect(source.getFeatures()).toHaveLength(2);
    });

    it('新的定位请求会取消上一个未决询问吐司并阻止旧移动', async () => {
        mockGeolocation({ lon: 114.302, lat: 34.8146, accuracy: 15 });
        mockFetchIp.mockResolvedValue(null);

        const { map, animate } = createMapStub();
        const source = new VectorSource();
        const { zoomToUser } = useUserLocation({
            mapInstance: ref(map),
            userLocationSource: source,
            isDomestic: ref(false),
        });

        const firstPromise = zoomToUser({ animate: false, confirmBeforeMove: true });
        await vi.waitFor(() => {
            expect(toastMock.info).toHaveBeenCalledTimes(1);
        });
        const firstToastId = toastMock.records[0].id;

        const secondPromise = zoomToUser({ animate: true, confirmBeforeMove: false });
        await secondPromise;
        await firstPromise;

        expect(toastMock.remove).toHaveBeenCalledWith(firstToastId);
        // 仅第二次手动定位移动一次视图
        expect(animate).toHaveBeenCalledTimes(1);
    });

    it('normalizeIpExtentToWgs84 与 moveViewToCandidate 对 wgs84 不做二次转换，gcj02 正常转换', async () => {
        const raw = [114.1, 34.6, 114.6, 35.0];
        expect(normalizeIpExtentToWgs84(raw, 'wgs84')).toEqual(raw);
        expect(normalizeIpExtentToWgs84(raw, null)).toEqual(raw);
        const converted = normalizeIpExtentToWgs84(raw, 'gcj02');
        expect(converted[0]).not.toBeCloseTo(raw[0], 4);
        expect(converted[1]).not.toBeCloseTo(raw[1], 4);

        mockGeolocation(null);
        mockFetchIp.mockResolvedValue({
            source: 'ip',
            lon: 114.35,
            lat: 34.8,
            accuracyMeters: 20000,
            ipResult: {
                ok: true,
                source: 'ip-api',
                coordSystem: 'wgs84',
                province: '河南省',
                city: '开封市',
                extent: raw,
            },
        });

        const fitToLonLatExtent = vi.fn(() => true);
        const { map } = createMapStub();
        const { zoomToUser } = useUserLocation({
            mapInstance: ref(map),
            userLocationSource: new VectorSource(),
            isDomestic: ref(false),
            fitToLonLatExtent,
        });

        await zoomToUser({ animate: true, confirmBeforeMove: false });
        expect(fitToLonLatExtent).toHaveBeenCalledTimes(1);
        expect(fitToLonLatExtent.mock.calls[0][0]).toEqual(raw);
    });

    it('AbortController 为实例级隔离：实例 B 卸载或重定位不会取消实例 A', async () => {
        mockGeolocation({ lon: 114.302, lat: 34.8146, accuracy: 15 });
        mockFetchIp.mockResolvedValue(null);

        type Node = { parent: Node | null; children: Node[] };
        const node = (): Node => ({ parent: null, children: [] });
        const renderer = createRenderer<Node, Node>({
            createElement: node,
            createText: node,
            createComment: node,
            setText() {},
            setElementText() {},
            patchProp() {},
            parentNode: (item) => item.parent,
            nextSibling: () => null,
            insert(item, parent) { item.parent = parent; parent.children.push(item); },
            remove(item) { if (item.parent) item.parent.children = item.parent.children.filter((e) => e !== item); },
        });

        let apiA!: ReturnType<typeof useUserLocation>;
        const { map: mapA } = createMapStub();
        const appA = renderer.createApp(defineComponent({
            setup() {
                apiA = useUserLocation({
                    mapInstance: ref(mapA),
                    userLocationSource: new VectorSource(),
                    isDomestic: ref(false),
                });
                return () => null;
            },
        }));
        appA.mount(node());

        const { map: mapB } = createMapStub();
        const appB = renderer.createApp(defineComponent({
            setup() {
                useUserLocation({
                    mapInstance: ref(mapB),
                    userLocationSource: new VectorSource(),
                    isDomestic: ref(false),
                });
                return () => null;
            },
        }));
        appB.mount(node());

        const locateA = apiA.zoomToUser({ animate: false, confirmBeforeMove: true });
        await vi.waitFor(() => {
            expect(toastMock.info).toHaveBeenCalledTimes(1);
        });

        appB.unmount();
        expect(toastMock.remove).not.toHaveBeenCalled();

        toastMock.info.mock.calls[0][1].actions[0].onClick();
        const resA = await locateA;
        expect(resA).not.toBeNull();
        appA.unmount();
    });

    it('buildLayerTree 将 locationLayers 归入 二维数据 -> 定位图层', () => {
        const tree = buildLayerTree({
            locationLayers: [
                {
                    id: 'layer_loc_1',
                    name: '我的位置（系统定位）',
                    type: 'point',
                    sourceType: 'location',
                    visible: true,
                    featureCount: 2,
                    opacity: 1,
                },
            ],
            drawLayers: [],
            routeLayers: [],
            searchLayers: [],
            uploadLayers: [],
            districtLayers: [],
            expandedState: { 'folder-2d': true, 'folder-location': true },
        });

        expect(tree).toHaveLength(1);
        expect(tree[0].id).toBe('folder-2d');
        expect(tree[0].children).toHaveLength(1);
        expect(tree[0].children[0].id).toBe('folder-location');
        expect(tree[0].children[0].name).toBe('定位图层');
        expect(tree[0].children[0].children[0].id).toBe('layer_loc_1');
        expect(tree[0].children[0].children[0].visible).toBe(true);
    });
});
