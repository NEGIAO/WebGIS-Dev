import { beforeEach, describe, expect, it } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useCesiumLayersStore } from '../../src/domains/cesium/stores/cesiumLayers';

/**
 * 导入提交前的 TOC 回执契约。
 *
 * 背景：三维导入曾对系统自产 GeoJSON 报「三维图层尚未进入可管理的 TOC」，
 * 而该判据由「记录可查」与「adapter 已装配」两条组成。这里锁定两条判据本身，
 * 避免 id 类型差异或 adapter 时序再次被误判成导入失败。
 */
describe('Cesium 导入的 TOC 回执契约', () => {
    beforeEach(() => setActivePinia(createPinia()));

    it('同步后按 id 可查到记录，字符串与数值 id 等价', () => {
        const store = useCesiumLayersStore();
        store.syncFromImport([{ id: 7 as unknown as string, name: 'HENU_超分重建后-边框', type: 'geojson' }]);
        expect(store.getRecord('7')?.name).toBe('HENU_超分重建后-边框');
        expect(store.getRecord(7)?.name).toBe('HENU_超分重建后-边框');
    });

    it('adapter 未注册时 hasAdapter 为 false，注册后为 true，注销后清档', () => {
        const store = useCesiumLayersStore();
        expect(store.hasAdapter()).toBe(false);
        store.registerAdapter({} as never);
        expect(store.hasAdapter()).toBe(true);
        store.syncFromImport([{ id: 'geojson_1', name: 'a', type: 'geojson' }]);
        expect(store.getRecord('geojson_1')).not.toBeNull();
        store.unregisterAdapter();
        expect(store.hasAdapter()).toBe(false);
        expect(store.getRecord('geojson_1')).toBeNull();
    });

    it('增量同步只追加新记录，移除后不残留幽灵节点', () => {
        const store = useCesiumLayersStore();
        store.syncFromImport([{ id: 'geojson_1', name: 'a', type: 'geojson' }]);
        store.syncFromImport([
            { id: 'geojson_1', name: 'a', type: 'geojson' },
            { id: 'geojson_2', name: 'b', type: 'geojson' },
        ]);
        expect(store.records.map((item) => item.id)).toEqual(['geojson_1', 'geojson_2']);
        store.syncFromImport([{ id: 'geojson_2', name: 'b', type: 'geojson' }]);
        expect(store.getRecord('geojson_1')).toBeNull();
        expect(store.getRecord('geojson_2')).not.toBeNull();
    });
});
