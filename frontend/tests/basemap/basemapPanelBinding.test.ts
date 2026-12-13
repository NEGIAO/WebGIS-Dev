import { afterEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { Instance as DownloadPanel } from '../../src/domains/ol/components/MapDownloader';
import { Instance as GeorefPanel } from '../../src/domains/common/data-import/components/GeorefStudio';
import { registerMapEngineAdapter, setActiveEngineType, unregisterMapEngineAdapter } from '../../src/domains/common/map-adapter';
import type { IMapEngineAdapter } from '../../src/domains/common/map-adapter/IMapEngineAdapter';

vi.mock('../../src/domains/common/shell/useMessage', () => ({ useMessage: () => ({ warning: vi.fn() }) }));

afterEach(() => {
    unregisterMapEngineAdapter('openlayers');
    unregisterMapEngineAdapter('cesium');
    setActiveEngineType('openlayers');
});

describe.each([
    ['download', DownloadPanel],
    ['georef', GeorefPanel],
])('%s 底图面板同步行为', (_name, Panel) => {
    /** 隔离网络与 DOM 生命周期，仅运行真实实例方法和响应式表单状态。 */
    function createPanel() {
        const panel = Object.create(Panel.prototype) as any;
        panel.selectedPreset = ref('imagery_google_preset');
        panel.tilePresets = { value: [{ id: 'imagery_google_preset' }, { id: 'vector_osm_preset' }] };
        panel.unbindBasemapSync = null;
        panel.t = (key: string) => key;
        panel.message = { warning: vi.fn() };
        return panel;
    }

    /** 注册一个已完成底图切换的引擎；测试不依赖后续变更事件。 */
    function registerAdapter(setBasemap = vi.fn().mockResolvedValue(undefined)) {
        const adapter = {
            engineType: 'openlayers',
            getBasemap: () => 'vector_osm_preset',
            isReady: () => true,
            setBasemap,
            on: vi.fn(), off: vi.fn(),
        } as unknown as IMapEngineAdapter;
        registerMapEngineAdapter(adapter);
        return adapter;
    }

    it('切换到已注册引擎时立即读取真实底图，无需等待下一次事件', () => {
        const panel = createPanel();
        const adapter = registerAdapter();
        panel.bindBasemapSync();
        expect(panel.selectedPreset.value).toBe('vector_osm_preset');
        expect(adapter.setBasemap).not.toHaveBeenCalled();
    });

    it('用户切换失败时捕获拒绝并恢复真实选项', async () => {
        const panel = createPanel();
        registerAdapter(vi.fn().mockRejectedValue(new Error('switch failed')));
        await expect(panel.pushBasemapToMap('imagery_google_preset')).resolves.toBeUndefined();
        expect(panel.selectedPreset.value).toBe('vector_osm_preset');
        expect(panel.message.warning).toHaveBeenCalled();
    });

    it('引擎未就绪时不下发无效切换，恢复真实选项', async () => {
        const panel = createPanel();
        const adapter = registerAdapter();
        adapter.isReady = () => false;
        await panel.pushBasemapToMap('imagery_google_preset');
        expect(adapter.setBasemap).not.toHaveBeenCalled();
        expect(panel.selectedPreset.value).toBe('vector_osm_preset');
        expect(panel.message.warning).toHaveBeenCalled();
    });
});
