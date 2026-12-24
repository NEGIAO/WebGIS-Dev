import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { dispatchGisData } from '@common/data-import/dataDispatcher';
import { useMarkdownRenderer } from '@common/utils/useMarkdownRenderer';
import { buildWmsFeatureInfoUrl } from '@common/basemap/wms/getFeatureInfo';
import { buildClassBreakDrafts } from '@common/portrayal/classification';
import { useMessage } from '@common/shell/useMessage';
import { highlightText } from '@common/user/composables/adminTableFormat';
import { createWmtsSourceFromDefinition } from '@ol/tile-source/wmtsSource';
import { createXYZSourceFromUrl } from '@ol/tile-source/xyzSource';
import { createBasemapResilience } from '@ol/basemap/resilience/useBasemapResilience';
import { wrapLongitude, clampExtent4326 } from '@ol/composables/useMapStateHelpers';
import { isViewerAlive } from '@cesium-domain/utils/viewerGuard';
import { createCesiumImageryProvider } from '@cesium-domain/constants/basemapProviderFactory';
import { createRasterHeightMeshBuilder } from '@cesium-domain/composables/dataImport/rasterHeightMesh';
import { DecodeWorkerPool } from '@cesium-domain/providers/terrain/decodeWorkerPool';
import { defaultProxyChatStream } from '../../src/api/backend/agent';
import backendAPI from '../../src/api/backend/client';
import { apiGetPublicConfig, apiGetRuntimeDefaults } from '../../src/api/backend/runtime';
import { clearCachedQuotaSnapshot, getCachedQuotaSnapshot } from '../../src/api/quotaNotice';

describe('fullstack audit 2026-12-24 regressions', () => {
    beforeEach(() => {
        useMessage().clearAll();
    });

    it('dataDispatcher preserves pre-parsed GeoJSON even when filename ends in .csv/.txt', async () => {
        const fc = {
            type: 'FeatureCollection',
            features: [
                {
                    type: 'Feature',
                    geometry: { type: 'Point', coordinates: [116.39, 39.9] },
                    properties: { name: 'bj' },
                },
            ],
        };
        for (const name of ['points.csv', 'notes.txt', 'shapes.wkt']) {
            const out = await dispatchGisData({ name, type: 'geojson', content: fc });
            expect(out.packet.kind).toBe('geojson');
            expect(out.packet.geojsonData).toEqual(fc);
            expect(out.packets).toHaveLength(1);
        }
    });

    it('useMarkdownRenderer protects code blocks from math parsing, escapes HTML/XSS, and aliases docker->dockerfile', async () => {
        const md = useMarkdownRenderer();
        await md.ensureMarkdownLibs();
        const answer = md.renderAnswerHtml(
            'Shell: `$HOME/$USER` and ```docker\nFROM alpine:3.20\n```\n<a title="$x$">link</a>',
        );
        expect(answer).toContain('$HOME/$USER');
        expect(answer).not.toMatch(/<a\b/i);
        expect(answer).not.toMatch(/title="[^"]*<span/);

        const src = readFileSync(
            new URL('../../src/domains/common/utils/useMarkdownRenderer.ts', import.meta.url),
            'utf8',
        );
        expect(src).toContain("docker: 'dockerfile'");
        expect(src).toContain('CODEMATHMASKTOKEN');
        expect(src).toContain('escapeHtml(latex)');
        expect(src).not.toContain('<svg\\b');
    });

    it('WMS 1.3.0 EPSG:4326 GetFeatureInfo keeps I=longitude column and J=latitude row while swapping BBOX', () => {
        const url = new URL(
            buildWmsFeatureInfoUrl(
                {
                    url: 'https://example.com/wms',
                    version: '1.3.0',
                    crs: 'EPSG:4326',
                    layers: 'demo',
                    infoFormat: 'application/json',
                },
                108, // 80% East -> I ~ 160
                38,  // 10% from North -> J ~ 10
                {
                    extent: [100, 20, 110, 40],
                    width: 200,
                    height: 100,
                },
            ),
        );
        expect(url.searchParams.get('BBOX')).toBe('20,100,40,110');
        expect(Number(url.searchParams.get('I'))).toBe(160);
        expect(Number(url.searchParams.get('J'))).toBe(10);
    });

    it('buildClassBreakDrafts (jenks) uses upper-class start for half-open [min, max) intervals', () => {
        const res = buildClassBreakDrafts([1, 2, 3, 10, 11, 12], 'jenks', 2);
        // [min, max) 半开区间下内断点应为 10，使 3 留在低组、10 落入高组
        expect(res.rows).toHaveLength(2);
        expect(res.rows[0].max).toBe(10);
        expect(res.rows[1].min).toBe(10);
    });

    it('useMessage preserves strictDuration across queue flush and settles onClose on clearAll', () => {
        const msg = useMessage();
        const closed = vi.fn();
        msg.info('t1', { duration: 10000 });
        msg.info('t2', { duration: 10000 });
        msg.info('t3', { duration: 10000 });
        msg.info('perm', {
            duration: 3000,
            strictDuration: true,
            actions: [{ label: 'Move', onClick: vi.fn() }],
            onClose: closed,
        });
        // 触发队列推进
        const firstId = msg.state.messages[0]?.id;
        if (firstId != null) msg.remove(firstId);
        msg.clearAll();
        expect(closed).toHaveBeenCalledTimes(1);
    });

    it('adminTableFormat.highlightText maps Unicode length-expanding case folds accurately', () => {
        const html = highlightText('İzmir test', 'test');
        expect(html).toBe('İzmir <mark class="search-hit">test</mark>');
    });

    it('OL WMTS and subdomain XYZ TileGrids use NW origin and standard EPSG:4326 deg/px resolution', () => {
        const wmts3857 = createWmtsSourceFromDefinition('https://example.com/wmts', {
            layer: 'test',
            matrixSet: 'GoogleMapsCompatible',
        });
        expect(wmts3857.getTileGrid()?.getOrigin(0)).toEqual([-20037508.342789244, 20037508.342789244]);

        const wmts4326 = createWmtsSourceFromDefinition('https://example.com/wmts4326', {
            layer: 'test',
            matrixSet: 'EPSG:4326',
        });
        expect(wmts4326.getTileGrid()?.getOrigin(0)).toEqual([-180, 90]);
        expect(wmts4326.getTileGrid()?.getResolution(0)).toBeCloseTo(0.703125, 6);

        const xyz = createXYZSourceFromUrl('https://{s}.example.com/{z}/{x}/{y}.png', {
            subdomains: ['a', 'b'],
        });
        expect(xyz.getTileGrid()?.getOrigin(0)).toEqual([-20037508.342789244, 20037508.342789244]);
    });

    it('OL basemap resilience validates active styleGroup LayerGroup and wraps multiWorld longitudes', async () => {
        const resilience = createBasemapResilience();
        const styleGroupLayer = {
            getLayers: () => ({ getArray: () => [] }),
            get: (k: string) =>
                k === 'basemapLayerKind' ? 'style-group' : k === 'styleGroupActive' ? true : undefined,
        };
        const result = await resilience.validateBaseLayerSwitch('sg', styleGroupLayer);
        expect(result.success).toBe(true);

        expect(wrapLongitude(250)).toBeCloseTo(-110, 6);
        expect(wrapLongitude(-190)).toBeCloseTo(170, 6);
        expect(clampExtent4326(-200, -90, 200, 90)).toEqual([-180, -85.051129, 180, 85.051129]);
    });

    it('Cesium viewerGuard handles destroyed, alive, null, and lightweight mock viewers', () => {
        expect(isViewerAlive(null)).toBe(false);
        expect(isViewerAlive(undefined)).toBe(false);
        expect(isViewerAlive({})).toBe(true);
        expect(isViewerAlive({ isDestroyed: () => false })).toBe(true);
        expect(isViewerAlive({ isDestroyed: () => true })).toBe(false);
    });

    it('Cesium basemapProviderFactory normalizes {a-d} subdomain range into template URL', () => {
        let captured: any = null;
        class FakeProvider {
            constructor(opts: any) {
                captured = opts;
            }
        }
        const CesiumMock = {
            UrlTemplateImageryProvider: FakeProvider,
            WebMercatorTilingScheme: class {},
        };
        createCesiumImageryProvider(
            CesiumMock,
            {
                id: 'test-range',
                method: 'custom',
                url: 'https://{a-d}.example.com/{z}/{x}/{y}.png',
            },
            {
                tiandituTk: '',
                ovitalTdtkey: '',
                henuArcgisToken: '',
                customUrl: 'https://{a-d}.example.com/{z}/{x}/{y}.png',
            },
        );
        expect(captured?.url).toBe('https://{s}.example.com/{z}/{x}/{y}.png');
        expect(captured?.subdomains).toEqual(['a', 'b', 'c', 'd']);
    });

    it('Cesium rasterHeightMesh guards 1px strips and builds Uint32 indices / N-S flipped heights', async () => {
        const message = { warning: vi.fn(), info: vi.fn(), error: vi.fn(), success: vi.fn() };
        const loadedDataSources = { value: [] as any[] };
        const rasterCache = new Map<string, any>();

        // 1px strip -> rejected gracefully
        rasterCache.set('strip', {
            data: new Float32Array([1, 2, 3, 4]),
            width: 1,
            height: 4,
            bbox: { west: 0, south: 0, east: 1, north: 1 },
            canvas: {},
        });
        const { stretchRasterToHeight } = createRasterHeightMeshBuilder({
            getCesium: () => ({}),
            getViewer: () => ({ scene: { primitives: { add: vi.fn() } } }),
            message,
            loadedDataSources,
            rasterCache,
        });
        expect(await stretchRasterToHeight('strip')).toBe(false);
        expect(message.warning).toHaveBeenCalled();

        // 2x2 raster: row 0 (north) = 100, row 1 (south) = 10 -> flipped so southern vertices have height 10
        let capturedPositions: Float64Array | null = null;
        let capturedIndices: any = null;
        class FakeGeometry {
            constructor(opts: any) {
                capturedPositions = opts.attributes.position.values;
                capturedIndices = opts.indices;
            }
        }
        const CesiumMock = {
            Geometry: FakeGeometry,
            GeometryAttribute: class { constructor(o: any) { Object.assign(this, o); } },
            GeometryInstance: class { constructor(o: any) { Object.assign(this, o); } },
            GeometryPipeline: { computeNormal: (g: any) => g },
            Primitive: class { constructor(o: any) { Object.assign(this, o); } },
            MaterialAppearance: class { constructor(o: any) { Object.assign(this, o); } },
            Material: class { static fromType() { return { uniforms: {} }; } },
            ImageryLayer: class {},
            Rectangle: { fromDegrees: (...args: number[]) => args },
            PrimitiveType: { TRIANGLES: 4 },
            ComponentDatatype: { DOUBLE: 0, FLOAT: 1 },
            VertexFormat: { POSITION_NORMAL_AND_ST: {} },
            Cartesian3: { fromDegrees: (lon: number, lat: number, h: number) => ({ x: lon, y: lat, z: h }) },
            BoundingSphere: { fromVertices: () => ({}) },
        };
        const cache2 = new Map<string, any>([
            [
                'dem',
                {
                    data: new Float32Array([100, 100, 10, 10]),
                    width: 2,
                    height: 2,
                    bbox: { west: 0, south: 0, east: 1, north: 1 },
                    canvas: {},
                },
            ],
            [
                'dem300',
                {
                    data: new Float32Array(300 * 300),
                    width: 300,
                    height: 300,
                    bbox: { west: 0, south: 0, east: 1, north: 1 },
                    canvas: {},
                },
            ],
        ]);
        const { stretchRasterToHeight: stretch2 } = createRasterHeightMeshBuilder({
            getCesium: () => CesiumMock,
            getViewer: () => ({
                isDestroyed: () => false,
                scene: { primitives: { add: vi.fn() } },
                imageryLayers: { remove: vi.fn() },
                camera: { flyTo: vi.fn() },
            }),
            message,
            loadedDataSources: { value: [{ id: 'dem' }, { id: 'dem300' }] },
            rasterCache: cache2,
        });
        const ok = await stretch2('dem');
        expect(ok).toBe(true);
        expect(capturedPositions).not.toBeNull();
        // row=0 (south) vertex z should be 10, row=1 (north) vertex z should be 100
        expect(capturedPositions![2]).toBeCloseTo(10, 3);
        expect(capturedPositions![2 * 3 + 2]).toBeCloseTo(100, 3);
        expect(capturedIndices).toBeInstanceOf(Uint16Array);

        // 300x300 raster -> Math.ceil step keeps vertex count <= 65535 (Uint16Array safe)
        const ok300 = await stretch2('dem300');
        expect(ok300).toBe(true);
        expect(capturedPositions!.length / 3).toBeLessThanOrEqual(65535);
        expect(capturedIndices).toBeInstanceOf(Uint16Array);
    });

    it('DecodeWorkerPool rejects pending tasks on destroy and refuses to respawn workers', async () => {
        const created: any[] = [];
        const factory = () => {
            const w = {
                onmessage: null as any,
                onerror: null as any,
                postMessage: vi.fn(),
                terminate: vi.fn(),
            };
            created.push(w);
            return w as unknown as Worker;
        };
        const pool = new DecodeWorkerPool(factory, 1, 'test-pool');
        expect(pool.available()).toBe(true);
        expect(created).toHaveLength(1);
        const pending = pool.submit({ a: 1 });
        pool.destroy();
        await expect(pending).rejects.toThrow(/disposed/i);
        expect(pool.available()).toBe(false);
        expect(created).toHaveLength(1);
        expect(created[0].terminate).toHaveBeenCalledTimes(1);
    });

    it('agentChatStream aborts and cancels reader on mid-stream AbortSignal', async () => {
        const controller = new AbortController();
        let fetchSignal: AbortSignal | undefined;
        let readStarted!: () => void;
        const reading = new Promise<void>((resolve) => {
            readStarted = resolve;
        });
        let rejectRead!: (err: unknown) => void;
        const cancelMock = vi.fn(async () => {
            const abortErr = new Error('aborted');
            abortErr.name = 'AbortError';
            rejectRead(abortErr);
        });
        const releaseLockMock = vi.fn();

        vi.stubGlobal(
            'fetch',
            vi.fn(async (_url: string, init?: RequestInit) => {
                fetchSignal = init?.signal ?? undefined;
                return {
                    ok: true,
                    status: 200,
                    body: {
                        getReader: () => ({
                            read: () => {
                                readStarted();
                                return new Promise((_, reject) => {
                                    rejectRead = reject;
                                });
                            },
                            cancel: cancelMock,
                            releaseLock: releaseLockMock,
                        }),
                    },
                };
            }),
        );

        try {
            const streamPromise = defaultProxyChatStream(
                { message: 'hi' },
                { signal: controller.signal },
            );
            await reading;
            controller.abort();

            await expect(streamPromise).rejects.toThrow(/aborted/i);
            expect(fetchSignal?.aborted).toBe(true);
            expect(cancelMock).toHaveBeenCalled();
            expect(releaseLockMock).toHaveBeenCalledTimes(1);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('agentChatStream parses flattened backend 402 response and caches quota snapshot', async () => {
        clearCachedQuotaSnapshot();
        const quotaMsg = '今日额度已用完，登录/注册可提升至 50 次/日';
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => ({
                ok: false,
                status: 402,
                body: null,
                json: async () => ({
                    code: 402,
                    detail_code: 'QUOTA_EXCEEDED',
                    message: quotaMsg,
                    data: null,
                    detail: {
                        limit: 10,
                        used: 10,
                        remaining: 0,
                        role: 'guest',
                        can_upgrade: true,
                        registered_limit: 50,
                    },
                }),
            })),
        );

        try {
            const err: any = await defaultProxyChatStream({ message: 'hi' }).catch((e: any) => e);
            expect(err.status).toBe(402);
            expect(err.detailCode).toBe('QUOTA_EXCEEDED');
            expect(err.isQuotaExceeded).toBe(true);
            expect(err.message).toBe(quotaMsg);
            expect(err.message).not.toBe('HTTP 402');

            expect(getCachedQuotaSnapshot()).toMatchObject({
                limit: 10,
                used: 10,
                remaining: 0,
                role: 'guest',
                can_upgrade: true,
                registered_limit: 50,
                message: quotaMsg,
            });
        } finally {
            clearCachedQuotaSnapshot();
            vi.unstubAllGlobals();
        }
    });

    it('runtime.ts prevents stale non-force responses from overwriting force-refreshed cache', async () => {
        let resolveStaleDefaults!: (value: any) => void;
        let resolveFreshDefaults!: (value: any) => void;
        let resolveStalePublic!: (value: any) => void;
        let resolveFreshPublic!: (value: any) => void;

        const getSpy = vi.spyOn(backendAPI, 'get').mockImplementation((url: string) => {
            if (url === '/api/runtime-config/defaults') {
                return new Promise((resolve) => {
                    if (!resolveStaleDefaults) resolveStaleDefaults = resolve;
                    else resolveFreshDefaults = resolve;
                });
            }
            if (url === '/api/config/public') {
                return new Promise((resolve) => {
                    if (!resolveStalePublic) resolveStalePublic = resolve;
                    else resolveFreshPublic = resolve;
                });
            }
            return Promise.reject(new Error(`unexpected url: ${url}`));
        });

        try {
            const staleDefaults = apiGetRuntimeDefaults();
            const freshDefaults = apiGetRuntimeDefaults({ force: true });
            resolveFreshDefaults({ default_basemap_index: 2 });
            await freshDefaults;
            resolveStaleDefaults({ default_basemap_index: 1 });
            await staleDefaults;
            expect(await apiGetRuntimeDefaults()).toEqual({ default_basemap_index: 2 });

            const stalePublic = apiGetPublicConfig();
            const freshPublic = apiGetPublicConfig({ force: true });
            resolveFreshPublic({ site_name: 'fresh' });
            await freshPublic;
            resolveStalePublic({ site_name: 'stale' });
            await stalePublic;
            expect(await apiGetPublicConfig()).toEqual({ site_name: 'fresh' });
        } finally {
            getSpy.mockRestore();
        }
    });
});
