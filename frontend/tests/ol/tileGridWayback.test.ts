import { afterEach, describe, expect, it, vi } from 'vitest';
import { tileCenterLonLat } from '../../src/domains/ol/composables/tileGridMath';
import {
    buildWaybackTileGridExtraFields,
    fetchWaybackTileInsight,
    parseWaybackTileCoords,
    resolveWaybackTileStatus,
} from '../../src/domains/ol/composables/waybackTileStatus';

const TILE_URL =
    'https://wayback-a.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/WMTS/1.0.0/default028mm/MapServer/tile/18/10/393/850';
const ENDPOINT = 'https://worker.test/api/wayback/resolve';

afterEach(() => {
    vi.unstubAllGlobals();
});

/**
 * Wayback 瓦片查询用的标准 XYZ 瓦片中心经纬度换算：
 * x 自西向东、y 自北向南，z=0 为整幅世界瓦片（中心 0,0）。
 */
describe('tileCenterLonLat', () => {
    it('maps the z0 world tile to the map center', () => {
        const [lon, lat] = tileCenterLonLat(0, 0, 0);
        expect(lon).toBeCloseTo(0, 9);
        expect(lat).toBeCloseTo(0, 9);
    });

    it('computes standard XYZ centers for z1 quadrants', () => {
        const northWest = tileCenterLonLat(1, 0, 0);
        const southEast = tileCenterLonLat(1, 1, 1);
        expect(northWest[0]).toBeCloseTo(-90, 9);
        expect(northWest[1]).toBeCloseTo(66.51326044311186, 9);
        expect(southEast[0]).toBeCloseTo(90, 9);
        expect(southEast[1]).toBeCloseTo(-66.51326044311186, 9);
    });

    it('keeps y increasing southwards within a zoom level', () => {
        const north = tileCenterLonLat(10, 800, 400);
        const south = tileCenterLonLat(10, 800, 401);
        expect(north[0]).toBeCloseTo(south[0], 9);
        expect(north[1]).toBeGreaterThan(south[1]);
    });
});

/** 瓦片版本探测必须走 CF Worker，不能在浏览器里直连 ESRI 源站做跨域 HEAD。 */
describe('resolveWaybackTileStatus', () => {
    it('reads the redirected release from the Worker JSON envelope', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                ok: true,
                status: 200,
                release: '17',
                finalUrl: TILE_URL.replace('/tile/18/', '/tile/17/'),
                fetchedAt: '2026-12-16T09:00:00+08:00',
            }),
        });
        vi.stubGlobal('fetch', fetchMock);

        const status = await resolveWaybackTileStatus(TILE_URL, ENDPOINT);
        expect(status).toMatchObject({
            ok: true,
            status: 200,
            release: '17',
            fetchedAt: '2026-12-16T09:00:00+08:00',
        });
        const requestUrl = String(fetchMock.mock.calls[0][0]);
        expect(requestUrl.startsWith(`${ENDPOINT}?tile=`)).toBe(true);
        expect(requestUrl).toContain(encodeURIComponent(TILE_URL));
        expect(fetchMock.mock.calls[0][1]).not.toHaveProperty('method', 'HEAD');
    });

    it('keeps a 404 as a structured miss instead of a transport failure', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ ok: false, status: 404, release: null, finalUrl: TILE_URL }),
        }));
        expect(await resolveWaybackTileStatus(TILE_URL, ENDPOINT)).toMatchObject({
            ok: false,
            status: 404,
            release: null,
        });
    });

    it('degrades to null when the Worker is unreachable', async () => {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
        expect(await resolveWaybackTileStatus(TILE_URL, ENDPOINT)).toBeNull();
    });
});

describe('parseWaybackTileCoords & fetchWaybackTileInsight', () => {
    it('extracts release/z/y/x from a Wayback tile URL', () => {
        expect(parseWaybackTileCoords(TILE_URL)).toEqual({
            release: '18',
            z: 10,
            y: 393,
            x: 850,
        });
        expect(parseWaybackTileCoords('https://example.com/10/850/393.png')).toBeNull();
    });

    it('prefers backend tile-info with real capture metadata', async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);
        const insight = await fetchWaybackTileInsight(TILE_URL, {
            workerEndpoint: ENDPOINT,
            tileInfoLoader: vi.fn().mockResolvedValue({
                release: '18',
                canonical_release: '17',
                exists: true,
                status: 200,
                tile: { z: 10, x: 850, y: 393, lon: 118.9, lat: 39.2 },
                metadata: {
                    capture_date: '2025-09-01',
                    provider: 'Maxar / WV03',
                    resolution_m: 0.3,
                    accuracy_m: 4.1,
                },
                source: 'tilemap',
            }),
        });
        expect(insight).toMatchObject({
            ok: true,
            status: 200,
            release: '17',
            source: 'backend-tilemap',
            metadata: {
                capture_date: '2025-09-01',
                provider: 'Maxar / WV03',
                resolution_m: 0.3,
                accuracy_m: 4.1,
            },
        });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('falls back to CF Worker HEAD probe when backend tile-info fails', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                ok: true,
                status: 200,
                release: '17',
                finalUrl: TILE_URL.replace('/tile/18/', '/tile/17/'),
                fetchedAt: '2026-12-28T17:00:00+08:00',
            }),
        }));
        const insight = await fetchWaybackTileInsight(TILE_URL, {
            workerEndpoint: ENDPOINT,
            tileInfoLoader: vi.fn().mockRejectedValue(new Error('backend down')),
        });
        expect(insight).toMatchObject({
            ok: true,
            status: 200,
            release: '17',
            metadata: null,
            source: 'worker-head',
        });
    });

    it('does not fabricate "本次更新" when probe returns ok:false with non-404 status', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                ok: false,
                status: 502,
                release: null,
                finalUrl: TILE_URL,
                fetchedAt: '2026-12-28T17:00:00+08:00',
            }),
        }));
        const fields = await buildWaybackTileGridExtraFields(
            TILE_URL,
            '18',
            '10/850/393',
            { '18': { id: 'esri-wayback-18', layer_id: '18', date: '2025-10-01' } },
        );
        const statusField = fields.find((f) => f.key === '更新状态');
        expect(statusField?.value).toBe('查询不到');
    });
});
