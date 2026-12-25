/**
 * 河南大学 ArcGIS Token（henu_arcgis_token / custom_China_Blender）L2 池化回归测试。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const apiGetRuntimeMapTokensMock = vi.fn();

vi.mock('@/api/backend/runtime', () => ({
    apiGetRuntimeMapTokens: (...args: any[]) => apiGetRuntimeMapTokensMock(...args),
}));

import {
    TILE_LAYER_DEFINITIONS,
    getTileLayerDefinitionById,
    resolveRuntimeTokenPoolKey,
    resolveTileUrl,
    validateTileLayerDefinitions,
} from '../../src/domains/common/basemap/definitions';
import {
    clearRuntimeMapTokensCache,
    getRuntimeMapTokensSync,
    loadRuntimeMapTokens,
    markRuntimeMapTokenFailed,
} from '../../src/domains/common/services/runtimeMapTokens';
import { extractTileTemplate } from '../../src/domains/common/data-import/utils/basemapTemplate';
import { createRuntimeMapTokenPool } from '../../src/domains/ol/composables/useRuntimeMapTokenPool';

describe('custom_China_Blender henu_arcgis_token', () => {
    afterEach(() => {
        clearRuntimeMapTokensCache();
        apiGetRuntimeMapTokensMock.mockReset();
    });

    it('定义层使用占位符且声明 needsContext，不含硬编码 token', () => {
        const def = getTileLayerDefinitionById('custom_China_Blender');
        expect(def).toBeDefined();
        expect(def?.url).toContain('?token={henuArcgisToken}');
        expect(def?.needsContext).toContain('henuArcgisToken');
        expect(resolveRuntimeTokenPoolKey('custom_China_Blender')).toBe('henu_arcgis_token');

        const validation = validateTileLayerDefinitions(TILE_LAYER_DEFINITIONS);
        expect(validation.errors).toEqual([]);
        expect(validation.warnings.join('\n')).not.toContain('custom_China_Blender');
    });

    it('resolveTileUrl 注入动态 token；缺失时替换为空串并被下载模板检测排除', () => {
        const def = getTileLayerDefinitionById('custom_China_Blender')!;
        const withToken = resolveTileUrl(def, {
            tiandituTk: '',
            ovitalTdtkey: '',
            henuArcgisToken: 'fake-token-123',
            customUrl: '',
            tileProxyBaseUrl: 'https://proxy.example.com',
        });
        expect(withToken).toContain('?token=fake-token-123');
        expect(extractTileTemplate({ getUrl: () => withToken })).toBe(withToken);

        const emptyToken = resolveTileUrl(def, {
            tiandituTk: '',
            ovitalTdtkey: '',
            henuArcgisToken: '',
            customUrl: '',
            tileProxyBaseUrl: 'https://proxy.example.com',
        });
        expect(emptyToken.endsWith('?token=')).toBe(true);
        expect(extractTileTemplate({ getUrl: () => emptyToken })).toBe('');
    });

    it('runtimeMapTokens 支持 henu_arcgis_token 加载、备用轮换与缓存清理', async () => {
        apiGetRuntimeMapTokensMock.mockResolvedValue({
            data: {
                henu_arcgis_token: 'henu-primary',
                token_pools: {
                    henu_arcgis_token: ['henu-primary', 'henu-backup'],
                },
            },
        });

        const loaded = await loadRuntimeMapTokens({ force: true });
        expect(loaded.henuArcgisToken).toBe('henu-primary');
        expect(loaded.henuArcgisTokens).toEqual(['henu-primary', 'henu-backup']);

        const rotated = markRuntimeMapTokenFailed('henu_arcgis_token');
        expect(rotated.switched).toBe(true);
        expect(rotated.tokens.henuArcgisToken).toBe('henu-backup');

        const exhausted = markRuntimeMapTokenFailed('henu_arcgis_token');
        expect(exhausted.switched).toBe(false);

        clearRuntimeMapTokensCache();
        expect(getRuntimeMapTokensSync().henuArcgisToken).toBe('');
        expect(getRuntimeMapTokensSync().henuArcgisTokens).toEqual([]);
    });

    it('useRuntimeMapTokenPool 在 henu_arcgis_token 变化时更新 ref 并重建图层配置', () => {
        let henu = 'henu-old';
        const henuRef = { value: henu };
        const setHenu = vi.fn((val: string) => {
            henu = val;
        });
        const createLayerConfigs = vi.fn(() => [
            { id: 'custom_China_Blender', name: 'China Blender', visible: true },
        ]);

        const pool = createRuntimeMapTokenPool({
            getTiandituTk: () => '',
            setTiandituTk: vi.fn(),
            tiandituTkRef: { value: '' },
            getOvitalTdtkey: () => '',
            setOvitalTdtkey: vi.fn(),
            ovitalTdtkeyRef: { value: '' },
            getHenuArcgisToken: () => henu,
            setHenuArcgisToken: setHenu,
            henuArcgisTokenRef: henuRef,
            layerListRef: { value: [{ id: 'custom_China_Blender', name: 'China Blender', visible: true, opacity: 1 }] },
            customMapUrlRef: { value: '' },
            selectedLayerRef: { value: 'custom_China_Blender_preset_2' },
            mapInstanceRef: { value: null },
            LAYER_CONFIGS: [],
            layerInstances: {},
            DEFAULT_BASEMAP_PRESET_ID: 'custom_China_Blender_preset_2',
            createLayerConfigs,
            resolvePresetLayerIds: () => ['custom_China_Blender'],
            loadRuntimeMapTokens: async () => ({}),
            markRuntimeMapTokenFailed: () => ({ switched: true, tokens: { henuArcgisToken: 'henu-backup' } }),
            abortTileSourceRequests: vi.fn(),
            getMonitorLayerTimeout: () => undefined,
            getSwitchLayerById: () => vi.fn(),
            getEmitBaseLayersChangeBatched: () => vi.fn(),
            message: { warning: vi.fn() },
        });

        const handled = pool.retryRuntimeTokenLayersWithNextToken({
            layerId: 'custom_China_Blender',
        });

        expect(handled).toBe(true);
        expect(setHenu).toHaveBeenCalledWith('henu-backup');
        expect(henuRef.value).toBe('henu-backup');
        expect(createLayerConfigs).toHaveBeenCalledWith('', '', '', 'henu-backup');
    });
});
