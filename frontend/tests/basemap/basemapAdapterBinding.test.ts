import { describe, expect, it, vi } from 'vitest';
import { OpenLayersAdapter } from '../../src/domains/ol/adapter/OpenLayersAdapter';
import { CesiumAdapter } from '../../src/domains/cesium/adapter/CesiumAdapter';

/**
 * 底图双向绑定的引擎侧契约。
 *
 * 背景：`IMapEngineAdapter.setBasemap()` 曾长期是空桩——两个容器构造适配器时都没传
 * `onSetBasemap`，导致面板调用后地图纹丝不动。本测试锁住三条不可回退的行为：
 *   1. setBasemap 必须真正调用钩子（否则面板→地图方向失效）；
 *   2. setBasemap 必须发 basemap-change（供面板回灌与幂等判断）；
 *   3. notifyExternalBasemapChange 只发事件、不触发钩子（避免地图侧切换被反向下发一次）。
 */

const createOlAdapter = (onSetBasemap?: (id: string) => boolean | void | Promise<boolean | void>, getBasemap?: () => string) =>
    new OpenLayersAdapter({ getMap: () => null, onSetBasemap, getBasemap });

const createCesiumAdapter = (onSetBasemap?: (id: string) => boolean | void | Promise<boolean | void>, getBasemap?: () => string) =>
    new CesiumAdapter({ getViewer: () => null, onSetBasemap, getBasemap });

describe.each([
    ['OpenLayersAdapter', createOlAdapter],
    ['CesiumAdapter', createCesiumAdapter],
])('%s 底图切换契约', (_name, factory) => {
    it('setBasemap 调用 onSetBasemap 钩子并广播 basemap-change', async () => {
        const hook = vi.fn();
        const adapter = factory(hook);
        const onBasemapChange = vi.fn();
        adapter.on('basemap-change', onBasemapChange);

        await adapter.setBasemap('gaode');

        expect(hook).toHaveBeenCalledWith('gaode');
        expect(onBasemapChange).toHaveBeenCalledWith({ id: 'gaode' });
        adapter.destroy?.();
    });

    it('未提供钩子时不抛错，仍广播事件（面板可能先于容器就绪挂载）', async () => {
        const adapter = factory(undefined);
        const onBasemapChange = vi.fn();
        adapter.on('basemap-change', onBasemapChange);

        await expect(adapter.setBasemap('osm')).resolves.toBeUndefined();
        expect(onBasemapChange).toHaveBeenCalledWith({ id: 'osm' });
        adapter.destroy?.();
    });

    it('notifyExternalBasemapChange 只广播，不回灌钩子', () => {
        const hook = vi.fn();
        const adapter = factory(hook);
        const onBasemapChange = vi.fn();
        adapter.on('basemap-change', onBasemapChange);

        adapter.notifyExternalBasemapChange('tianditu');

        expect(onBasemapChange).toHaveBeenCalledWith({ id: 'tianditu' });
        // 关键：地图侧自行切换时不得再触发一次 setBaseLayerActive，否则会二次重建底图
        expect(hook).not.toHaveBeenCalled();
        adapter.destroy?.();
    });

    it('getBasemap 返回引擎真实底图，供面板初始化对齐', () => {
        const adapter = factory(undefined, () => 'gaode');
        expect(adapter.getBasemap()).toBe('gaode');
        adapter.destroy?.();
    });

    it('底图钩子拒绝切换时不能广播请求成功', async () => {
        const adapter = factory(() => false, () => 'vector_osm_preset');
        const changed = vi.fn();
        adapter.on('basemap-change', changed);
        await expect(adapter.setBasemap('imagery_google_preset')).rejects.toThrow();
        expect(changed).not.toHaveBeenCalled();
        adapter.destroy?.();
    });

    it('旧请求异步结束时只广播真实底图，不把过期请求写回面板', async () => {
        let complete!: () => void;
        let current = 'vector_osm_preset';
        const adapter = factory(() => new Promise<void>((resolve) => { complete = resolve; }), () => current);
        const changed = vi.fn();
        adapter.on('basemap-change', changed);
        const pending = adapter.setBasemap('imagery_google_preset');
        current = 'imagery_amap_preset';
        complete();
        await pending;
        expect(changed).toHaveBeenCalledWith({ id: 'imagery_amap_preset' });
        adapter.destroy?.();
    });

    it('未接读取钩子或钩子抛错时 getBasemap 返回空串而非抛错', () => {
        const bare = factory(undefined);
        expect(bare.getBasemap()).toBe('');
        bare.destroy?.();

        const throwing = factory(undefined, () => {
            throw new Error('engine not ready');
        });
        expect(() => throwing.getBasemap()).not.toThrow();
        expect(throwing.getBasemap()).toBe('');
        throwing.destroy?.();
    });
});
