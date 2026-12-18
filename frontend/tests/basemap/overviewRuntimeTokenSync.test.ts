/**
 * 概览图 OverviewMap 的运行时 token 同步回归测试。
 *
 * 缺陷背景：initMap 里概览图 XYZ URL 用 getTiandituTk() 插值一次；token 池轮换只重建
 * layerInstances 里的普通底图，概览图 source 从不更新，导致主图换了备用 tk、概览图仍用旧 tk。
 *
 * 本测试锁住 token 池侧的契约：一旦天地图 tk 变化（启动 hydration 或运行时轮换），
 * 已注册的概览图刷新钩子必须被触发并收到新 tk。
 */
import { describe, expect, it, vi, afterEach } from 'vitest';
import {
    createRuntimeMapTokenPool,
    registerOverviewTokenRefresher,
} from '../../src/domains/ol/composables/useRuntimeMapTokenPool';

function makePool(markFailed: any = () => ({ switched: false, tokens: {} })) {
    let tk = 'tk-old';
    let ovital = 'ovital-old';
    const setTiandituTk = vi.fn((value: string) => {
        tk = value;
    });
    const setOvitalTdtkey = vi.fn((value: string) => {
        ovital = value;
    });

    const pool = createRuntimeMapTokenPool({
        getTiandituTk: () => tk,
        setTiandituTk,
        tiandituTkRef: { value: tk },
        getOvitalTdtkey: () => ovital,
        setOvitalTdtkey,
        ovitalTdtkeyRef: { value: ovital },
        layerListRef: { value: [] },
        customMapUrlRef: { value: '' },
        selectedLayerRef: { value: 'imagery_tianditu' },
        mapInstanceRef: { value: null },
        LAYER_CONFIGS: [],
        layerInstances: {},
        DEFAULT_BASEMAP_PRESET_ID: 'imagery_tianditu',
        createLayerConfigs: () => [],
        resolvePresetLayerIds: () => ['imagery_tianditu'],
        loadRuntimeMapTokens: async () => ({}),
        markRuntimeMapTokenFailed: markFailed,
        abortTileSourceRequests: vi.fn(),
        getMonitorLayerTimeout: () => undefined,
        getSwitchLayerById: () => vi.fn(),
        getEmitBaseLayersChangeBatched: () => vi.fn(),
        message: { warning: vi.fn() },
    });

    return { pool, getTiandituTk: () => tk, setTiandituTk };
}

describe('概览图运行时 token 同步', () => {
    afterEach(() => {
        registerOverviewTokenRefresher(null);
    });

    it('tk 变化时触发已注册的概览图刷新钩子并传入新 tk', () => {
        const refresher = vi.fn();
        registerOverviewTokenRefresher(refresher);
        const { pool } = makePool();

        pool.applyRuntimeMapTokens({ tiandituTk: 'tk-new' });

        expect(refresher).toHaveBeenCalledTimes(1);
        expect(refresher).toHaveBeenCalledWith('tk-new');
    });

    it('tk 未变化时不触发刷新；未注册钩子时 token 应用不抛错', () => {
        const refresher = vi.fn();
        registerOverviewTokenRefresher(refresher);
        const { pool } = makePool();

        pool.applyRuntimeMapTokens({ tiandituTk: 'tk-old' });
        expect(refresher).not.toHaveBeenCalled();

        registerOverviewTokenRefresher(null);
        expect(() => pool.applyRuntimeMapTokens({ tiandituTk: 'tk-new' })).not.toThrow();
    });

    it('token 失效轮换会自动通知概览图刷新（保持主图/概览图一致）', () => {
        const refresher = vi.fn();
        registerOverviewTokenRefresher(refresher);
        const { pool } = makePool(() => ({
            switched: true,
            tokens: { tiandituTk: 'tk-backup' },
        }));

        const handled = pool.retryRuntimeTokenLayersWithNextToken({
            layerId: 'imagery_tianditu',
        });

        expect(handled).toBe(true);
        expect(refresher).toHaveBeenCalledWith('tk-backup');
    });
});
