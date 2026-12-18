import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { effectScope, nextTick, ref } from 'vue';

vi.mock('../../src/domains/common/compass/services/drawCompassTexture', () => ({
    drawCompassTexture: vi.fn(() => ({ width: 4, height: 4 })),
}));

import { setRecordOpacity } from '../../src/domains/cesium/composables/dataImport/dataSourceDisplay';
import {
    CESIUM_COMPASS_SOURCE_ID,
    useCesiumCompass,
} from '../../src/domains/cesium/composables/compass/useCesiumCompass';
import { useCompassStore } from '../../src/domains/common/compass/stores/useCompassStore';

/** 记录上带 setOpacity 回调的模块自管句柄（风水罗盘）不得按 ImageryLayer.alpha 处理 */
describe('罗盘 TOC 透明度回写（imagery 特例）', () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        vi.clearAllMocks();
    });
    afterEach(() => vi.restoreAllMocks());

    it('带 setOpacity 回调的 imagery 记录：透明度写回调，不写 entity.alpha', () => {
        const setOpacity = vi.fn();
        const entity = { alpha: 1 };
        const record = { id: CESIUM_COMPASS_SOURCE_ID, type: 'imagery', entity, setOpacity };

        setRecordOpacity({} as any, record, 0.35);

        expect(setOpacity).toHaveBeenCalledWith(0.35);
        expect(entity.alpha).toBe(1);
    });

    it('普通 imagery 记录仍走 ImageryLayer.alpha（无回归）', () => {
        const entity = { alpha: 1 };
        const record = { id: 'ion_1', type: 'imagery', entity };

        setRecordOpacity({} as any, record, 0.42);

        expect(entity.alpha).toBe(0.42);
    });

    it('TOC 滑杆值经记录回调回写 compassStore，并驱动场景材质 alpha 重建', async () => {
        const scope = effectScope(true);
        const compassStore = useCompassStore();
        const loadedDataSources = ref<any[]>([]);
        const cesiumReady = ref(true);

        class ImageMaterialProperty {
            color: any;
            constructor(options: any) { this.color = options.color; }
        }
        class PolygonHierarchy {
            constructor(public positions: any) {}
        }
        const Cesium = {
            ImageMaterialProperty,
            PolygonHierarchy,
            Cartesian3: { fromDegreesArray: vi.fn((coords: number[]) => coords) },
            ClassificationType: { BOTH: 2 },
            Color: class Color {
                constructor(public red: number, public green: number, public blue: number, public alpha: number) {}
            },
            Math: { toDegrees: (rad: number) => (rad * 180) / Math.PI },
            ScreenSpaceEventHandler: class {
                setInputAction() {}
                destroy() {}
            },
            ScreenSpaceEventType: { LEFT_CLICK: 1 },
        };

        const added: any[] = [];
        const viewer = {
            entities: {
                add: vi.fn((spec: any) => {
                    const entity = { ...spec, polygon: { ...spec.polygon } };
                    added.push(entity);
                    return entity;
                }),
                remove: vi.fn((entity: any) => {
                    const index = added.indexOf(entity);
                    if (index >= 0) added.splice(index, 1);
                }),
            },
            scene: { canvas: {}, pickPosition: vi.fn(), requestRender: vi.fn() },
            camera: { pickEllipsoid: vi.fn() },
        };

        let compass!: ReturnType<typeof useCesiumCompass>;
        scope.run(() => {
            compass = useCesiumCompass({
                getCesium: () => Cesium,
                getViewer: () => viewer,
                compassStore,
                cesiumReady,
                loadedDataSources,
                sourceName: '风水罗盘',
            });
        });

        compassStore.setEnabled(true);
        compassStore.setPosition(114, 30);
        await nextTick();

        const record = loadedDataSources.value.find((item) => item.id === CESIUM_COMPASS_SOURCE_ID);
        expect(record).toBeDefined();
        expect(record?.type).toBe('imagery');
        expect(typeof record?.setOpacity).toBe('function');
        expect(added).toHaveLength(1);
        expect(compassStore.opacity).toBeCloseTo(0.9);

        // 模拟 TOC 滑杆：与 useCesiumLayerAdapter.setOpacity 同一入口
        setRecordOpacity(Cesium, record, 0.35);
        expect(compassStore.opacity).toBeCloseTo(0.35);
        expect((record?.entity as any).alpha).toBeUndefined();

        await nextTick();

        // watch 重建材质：场景实体 polygon.material.color.alpha 真实变化
        expect(added[0].polygon.material.color.alpha).toBeCloseTo(0.35);

        // 删除罗盘记录后的近期修复仍保留：watch 清空本地 entity 引用，
        // 因此后续 dispose 不会对已脱离场景的旧实体再次 remove。
        loadedDataSources.value = [];
        await nextTick();
        expect(loadedDataSources.value).toHaveLength(0);
        expect(viewer.entities.remove).toHaveBeenCalledTimes(0);

        scope.stop();
        compass.dispose();
        expect(viewer.entities.remove).toHaveBeenCalledTimes(0);
    });
});
