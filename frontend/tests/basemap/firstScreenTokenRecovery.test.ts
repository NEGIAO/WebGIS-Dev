/**
 * 首屏弱网运行时 Token 恢复与活跃底图重建回归测试。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const apiGetRuntimeMapTokensMock = vi.fn();

vi.mock('@/api/backend/runtime', () => ({
    apiGetRuntimeMapTokens: (...args: any[]) => apiGetRuntimeMapTokensMock(...args),
}));

import {
    clearRuntimeMapTokensCache,
    getLastRuntimeMapTokensError,
    hasLoadedRuntimeMapTokens,
    isTransientRuntimeMapTokensError,
    loadRuntimeMapTokens,
    onRuntimeMapTokensUpdated,
} from '../../src/domains/common/services/runtimeMapTokens';
import {
    createRuntimeMapTokenPool,
    registerOverviewTokenRefresher,
} from '../../src/domains/ol/composables/useRuntimeMapTokenPool';

describe('首屏运行时 Token 弱网恢复', () => {
    afterEach(() => {
        clearRuntimeMapTokensCache();
        registerOverviewTokenRefresher(null);
        apiGetRuntimeMapTokensMock.mockReset();
    });

    it('isTransientRuntimeMapTokensError 区分瞬时故障与鉴权/取消错误', () => {
        expect(isTransientRuntimeMapTokensError(new Error('Network Error'))).toBe(true);
        expect(isTransientRuntimeMapTokensError({ status: 0 })).toBe(true);
        expect(isTransientRuntimeMapTokensError({ status: 408 })).toBe(true);
        expect(isTransientRuntimeMapTokensError({ status: 429 })).toBe(true);
        expect(isTransientRuntimeMapTokensError({ status: 502 })).toBe(true);
        expect(isTransientRuntimeMapTokensError({ status: 503 })).toBe(true);

        expect(isTransientRuntimeMapTokensError({ status: 400 })).toBe(false);
        expect(isTransientRuntimeMapTokensError({ status: 401 })).toBe(false);
        expect(isTransientRuntimeMapTokensError({ status: 403 })).toBe(false);
        expect(isTransientRuntimeMapTokensError({ status: 404 })).toBe(false);
        expect(isTransientRuntimeMapTokensError({ isSessionExpired: true, status: 0 })).toBe(false);
        expect(isTransientRuntimeMapTokensError({ code: 'ERR_CANCELED' })).toBe(false);
        expect(isTransientRuntimeMapTokensError({ name: 'AbortError' })).toBe(false);
    });

    it('loadRuntimeMapTokens 失败记录错误且不锁死，后续成功通知订阅者并透传 silent', async () => {
        const listener = vi.fn();
        const unsubscribe = onRuntimeMapTokensUpdated(listener);

        const netErr = Object.assign(new Error('timeout'), { status: 408 });
        apiGetRuntimeMapTokensMock.mockRejectedValueOnce(netErr);

        const first = await loadRuntimeMapTokens({ silent: true });
        expect(apiGetRuntimeMapTokensMock).toHaveBeenCalledWith({ silent: true });
        expect(hasLoadedRuntimeMapTokens()).toBe(false);
        expect(getLastRuntimeMapTokensError()).toBe(netErr);
        expect(first.tiandituTk).toBe('');
        expect(listener).not.toHaveBeenCalled();

        apiGetRuntimeMapTokensMock.mockResolvedValueOnce({
            data: {
                tianditu_tk: 'tk-recovered',
                henu_arcgis_token: 'henu-recovered',
                token_pools: {
                    tianditu_tk: ['tk-recovered'],
                    henu_arcgis_token: ['henu-recovered'],
                },
            },
        });

        const second = await loadRuntimeMapTokens({ silent: true });
        expect(hasLoadedRuntimeMapTokens()).toBe(true);
        expect(getLastRuntimeMapTokensError()).toBeNull();
        expect(second.tiandituTk).toBe('tk-recovered');
        expect(listener).toHaveBeenCalledTimes(1);
        expect(listener.mock.calls[0][0].tiandituTk).toBe('tk-recovered');
        expect(listener.mock.calls[0][0].henuArcgisToken).toBe('henu-recovered');

        // 取消订阅后不再收到通知
        unsubscribe();
        apiGetRuntimeMapTokensMock.mockResolvedValueOnce({
            data: { tianditu_tk: 'tk-next' },
        });
        await loadRuntimeMapTokens({ force: true, silent: true });
        expect(listener).toHaveBeenCalledTimes(1);

        clearRuntimeMapTokensCache();
        expect(hasLoadedRuntimeMapTokens()).toBe(false);
        expect(getLastRuntimeMapTokensError()).toBeNull();
    });

    it('applyRuntimeMapTokens(rebuildActiveLayers: true) 重建受影响的活跃底图并刷新概览图', () => {
        let tk = '';
        let ovital = '';
        let henu = '';
        const overviewRefresher = vi.fn();
        registerOverviewTokenRefresher(overviewRefresher);

        const mockSourceBlender = { name: 'old-blender' };
        const mockSourceLabel = { name: 'old-label' };
        const makeMockLayer = (source: any, monitored = false) => {
            const props: Record<string, any> = {
                _isTimeoutMonitored_custom_China_Blender: monitored,
            };
            return {
                getSource: vi.fn(() => source),
                setSource: vi.fn(),
                get: vi.fn((k: string) => props[k]),
                set: vi.fn((k: string, v: any) => {
                    props[k] = v;
                }),
            };
        };

        const layerBlender = makeMockLayer(mockSourceBlender, false);
        const layerLabel = makeMockLayer(mockSourceLabel, false);
        const abortTileSourceRequests = vi.fn();
        const switchLayerById = vi.fn((_id: any, { onUpdated }: any = {}) => onUpdated?.());
        const mapInstanceRef = { value: { updateSize: vi.fn() } };
        const emitBatched = vi.fn();
        const monitorLayerTimeout = vi.fn();

        const pool = createRuntimeMapTokenPool({
            getTiandituTk: () => tk,
            setTiandituTk: (v: string) => {
                tk = v;
            },
            tiandituTkRef: { value: tk },
            getOvitalTdtkey: () => ovital,
            setOvitalTdtkey: (v: string) => {
                ovital = v;
            },
            ovitalTdtkeyRef: { value: ovital },
            getHenuArcgisToken: () => henu,
            setHenuArcgisToken: (v: string) => {
                henu = v;
            },
            henuArcgisTokenRef: { value: henu },
            layerListRef: {
                value: [
                    { id: 'custom_China_Blender', name: 'China Blender', visible: true, opacity: 1 },
                    { id: 'label_tianditu', name: '天地图注记', visible: true, opacity: 1 },
                ],
            },
            customMapUrlRef: { value: '' },
            selectedLayerRef: { value: 'custom_China_Blender_preset_2' },
            mapInstanceRef,
            LAYER_CONFIGS: [],
            layerInstances: {
                custom_China_Blender: layerBlender,
                label_tianditu: layerLabel,
            },
            DEFAULT_BASEMAP_PRESET_ID: 'custom_China_Blender_preset_2',
            createLayerConfigs: () => [
                { id: 'custom_China_Blender', name: 'China Blender', visible: true },
                { id: 'label_tianditu', name: '天地图注记', visible: true },
            ],
            resolvePresetLayerIds: () => ['custom_China_Blender', 'label_tianditu'],
            loadRuntimeMapTokens: async () => ({}),
            markRuntimeMapTokenFailed: () => ({ switched: false, tokens: {} }),
            abortTileSourceRequests,
            getMonitorLayerTimeout: () => monitorLayerTimeout,
            getSwitchLayerById: () => switchLayerById,
            getEmitBaseLayersChangeBatched: () => emitBatched,
            message: { warning: vi.fn() },
        });

        pool.applyRuntimeMapTokens(
            { tiandituTk: 'tk-new', henuArcgisToken: 'henu-new' },
            { rebuildActiveLayers: true },
        );

        expect(overviewRefresher).toHaveBeenCalledWith('tk-new');
        expect(abortTileSourceRequests).toHaveBeenCalledWith(mockSourceBlender);
        expect(abortTileSourceRequests).toHaveBeenCalledWith(mockSourceLabel);
        expect(layerBlender.setSource).toHaveBeenCalledWith(null);
        expect(layerLabel.setSource).toHaveBeenCalledWith(null);
        expect(switchLayerById).toHaveBeenCalledTimes(1);
        expect(switchLayerById.mock.calls[0][0]).toBe('custom_China_Blender_preset_2');
        // 默认底图先前未挂超时监控，恢复 token 时不应误挂监控
        expect(monitorLayerTimeout).not.toHaveBeenCalled();
    });

    it('applyRuntimeMapTokens 未传 rebuildActiveLayers 时不重建活跃图层', () => {
        let tk = '';
        const abortTileSourceRequests = vi.fn();
        const switchLayerById = vi.fn();

        const pool = createRuntimeMapTokenPool({
            getTiandituTk: () => tk,
            setTiandituTk: (v: string) => {
                tk = v;
            },
            tiandituTkRef: { value: tk },
            getOvitalTdtkey: () => '',
            setOvitalTdtkey: vi.fn(),
            ovitalTdtkeyRef: { value: '' },
            getHenuArcgisToken: () => '',
            setHenuArcgisToken: vi.fn(),
            henuArcgisTokenRef: { value: '' },
            layerListRef: { value: [{ id: 'imagery_tianditu', name: '天地图影像', visible: true, opacity: 1 }] },
            customMapUrlRef: { value: '' },
            selectedLayerRef: { value: 'imagery_tianditu_preset' },
            mapInstanceRef: { value: { updateSize: vi.fn() } },
            LAYER_CONFIGS: [],
            layerInstances: {
                imagery_tianditu: {
                    getSource: vi.fn(() => ({ name: 'src' })),
                    setSource: vi.fn(),
                },
            },
            DEFAULT_BASEMAP_PRESET_ID: 'custom_China_Blender_preset_2',
            createLayerConfigs: () => [{ id: 'imagery_tianditu', name: '天地图影像', visible: true }],
            resolvePresetLayerIds: () => ['imagery_tianditu'],
            loadRuntimeMapTokens: async () => ({}),
            markRuntimeMapTokenFailed: () => ({ switched: false, tokens: {} }),
            abortTileSourceRequests,
            getMonitorLayerTimeout: () => undefined,
            getSwitchLayerById: () => switchLayerById,
            getEmitBaseLayersChangeBatched: () => vi.fn(),
            message: { warning: vi.fn() },
        });

        pool.applyRuntimeMapTokens({ tiandituTk: 'tk-new' });
        expect(abortTileSourceRequests).not.toHaveBeenCalled();
        expect(switchLayerById).not.toHaveBeenCalled();
    });
});
