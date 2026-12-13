import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import {
    buildLayerDataset,
    computeDatasetSignature,
    loadPersistedFieldWidths,
} from '@common/attribute/stores/attrStoreHelpers';
import { useAttrStore } from '@common/attribute/stores/useAttrStore';
import { buildAttributeCsv } from '@ol/utils/attributeTableCsv';

const WIDTHS_STORAGE_KEY = 'webgis_attr_col_widths_v1';

describe('AttributeTable P2-4 lazy searchText, column width persistence, and CSV scope', () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        const storage = new Map<string, string>();
        vi.stubGlobal('window', {
            localStorage: {
                getItem: (key: string) => storage.get(key) ?? null,
                setItem: (key: string, value: string) => storage.set(key, value),
                removeItem: (key: string) => storage.delete(key),
            },
        });
        (globalThis as any).__attrTestStorage = storage;
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        delete (globalThis as any).__attrTestStorage;
    });

    it('builds dataset without eager searchText and keeps computeDatasetSignature lazy', () => {
        const layer = {
            id: 'layer_1',
            name: 'Parcels',
            features: [
                { id: 'f1', properties: { name: 'Alpha', area: 120 } },
                { id: 'f2', properties: { name: 'Beta', area: 240 } },
            ],
        };

        const dataset = buildLayerDataset(layer);
        expect(dataset.rows[0].searchText).toBeUndefined();
        expect(dataset.rows[1].searchText).toBeUndefined();

        const sig1 = computeDatasetSignature(dataset);
        // 计算签名不得提前物化惰性 searchText
        expect(dataset.rows[0].searchText).toBeUndefined();
        expect(dataset.rows[1].searchText).toBeUndefined();

        dataset.rows[0].properties.name = 'Gamma';
        const sig2 = computeDatasetSignature(dataset);
        expect(sig2).not.toBe(sig1);

        const store = useAttrStore();
        store.syncLayers([layer]);
        store.openTable('layer_1', 'Parcels');
        expect(store.filteredRows).toHaveLength(2);
        expect(store.activeRows[0].searchText).toBeUndefined();

        store.setSearchQuery('beta');
        expect(store.filteredRows).toHaveLength(1);
        expect(store.filteredRows[0].featureId).toBe('f2');
        expect(typeof store.activeRows[0].searchText).toBe('string');
        expect(typeof store.activeRows[1].searchText).toBe('string');
    });

    it('persists column widths to localStorage, clamps invalid values, and degrades gracefully when storage throws', () => {
        const layer = {
            id: 'layer_w',
            name: 'Roads',
            features: [
                { id: 'r1', properties: { road_name: 'Main St', lanes: 4 } },
            ],
        };
        const store = useAttrStore();
        store.syncLayers([layer]);
        store.openTable('layer_w', 'Roads');

        // 拖拽中不落盘，松手时一次性持久化
        store.setFieldWidth('road_name', 285, { persist: false });
        expect((globalThis as any).__attrTestStorage.has(WIDTHS_STORAGE_KEY)).toBe(false);
        store.persistActiveFieldWidths();
        expect((globalThis as any).__attrTestStorage.has(WIDTHS_STORAGE_KEY)).toBe(true);

        // 重建数据集时从 localStorage 回填列宽
        const rebuilt = buildLayerDataset(layer);
        expect(rebuilt.fieldConfig.road_name.width).toBe(285);

        // 超界与非法值应被钳制/忽略
        (globalThis as any).__attrTestStorage.set(
            WIDTHS_STORAGE_KEY,
            JSON.stringify({ Roads: { road_name: 9999, lanes: 'bad', ghost: -10 } }),
        );
        expect(loadPersistedFieldWidths('Roads', 'layer_w')).toEqual({ road_name: 600 });

        // storage 禁用时不抛异常
        vi.stubGlobal('window', {
            localStorage: {
                getItem() { throw new Error('storage blocked'); },
                setItem() { throw new Error('storage blocked'); },
                removeItem() { throw new Error('storage blocked'); },
            },
        });
        expect(() => store.setFieldWidth('lanes', 150)).not.toThrow();
        expect(loadPersistedFieldWidths('Roads', 'layer_w')).toEqual({});
    });

    it('keys persisted widths by layerId so same-named layers never share and renames keep widths', () => {
        const store = useAttrStore();
        const alpha = {
            id: 'layer_alpha',
            name: '未命名图层',
            features: [{ id: 'a1', properties: { v: 1 } }],
        };
        const beta = {
            id: 'layer_beta',
            name: '未命名图层',
            features: [{ id: 'b1', properties: { v: 2 } }],
        };

        store.syncLayers([alpha, beta]);
        store.openTable('layer_alpha', '未命名图层');
        store.setFieldWidth('v', 320);

        // 主键为 layerId：同名图层互不串用
        expect(loadPersistedFieldWidths('未命名图层', 'layer_alpha')).toEqual({ v: 320 });
        expect(loadPersistedFieldWidths('未命名图层', 'layer_beta')).toEqual({});

        // 图层重命名后仍按 id 命中
        expect(loadPersistedFieldWidths('改名后的图层', 'layer_alpha')).toEqual({ v: 320 });

        // 同名不同 id 的图层重建数据集时不得继承他人列宽
        expect(buildLayerDataset(beta).fieldConfig.v.width).toBeUndefined();
        expect(buildLayerDataset(alpha).fieldConfig.v.width).toBe(320);
    });

    it('exports current filtered/sorted view vs all rows cleanly', () => {
        const store = useAttrStore();
        store.syncLayers([
            {
                id: 'layer_csv',
                name: 'Cities',
                features: [
                    { id: 'c1', properties: { city: 'Zhengzhou', pop: 100 } },
                    { id: 'c2', properties: { city: 'Kaifeng', pop: 50 } },
                ],
            },
        ]);
        store.openTable('layer_csv', 'Cities');
        store.setSearchQuery('kaifeng');

        const viewCsv = buildAttributeCsv(store.displayRows, store.visibleFields);
        const allCsv = buildAttributeCsv(store.activeRows, store.visibleFields);

        expect(viewCsv).toContain('Kaifeng');
        expect(viewCsv).not.toContain('Zhengzhou');
        expect(allCsv).toContain('Kaifeng');
        expect(allCsv).toContain('Zhengzhou');
    });
});
