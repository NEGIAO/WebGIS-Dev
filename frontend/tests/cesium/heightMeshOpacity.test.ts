/**
 * 拉伸到高程后的 GeoTIFF 透明度回归测试
 *
 * 缺陷：stretchRasterToHeight 把 record.entity 换成 Cesium.Primitive，
 * record.type 仍为 'tif'；setRecordOpacity 的 tif 分支写 entity.alpha
 * （ImageryLayer 语义），对 Primitive 无效，透明度滑杆成为假交互。
 */
import { describe, expect, it, beforeAll } from 'vitest';
import * as C from '../../node_modules/cesium/Source/Cesium.js';
import {
    setRecordOpacity,
    setRecordVisible,
} from '../../src/domains/cesium/composables/dataImport/dataSourceDisplay';

// Node 测试环境无 DOM 全局：Cesium Material 的 getUniformType 会做
// `uniformValue instanceof HTMLCanvasElement` 等判定，需先补桩。
// 语义无关紧要（本测试不会传入这些类型的 uniform），只求 instanceof 可求值。
beforeAll(() => {
    for (const name of ['HTMLCanvasElement', 'HTMLImageElement', 'ImageBitmap', 'OffscreenCanvas']) {
        if (typeof (globalThis as any)[name] === 'undefined') {
            (globalThis as any)[name] = class {};
        }
    }
});

function heightMeshFixture(material: any = C.Material.fromType('Color', { color: C.Color.WHITE })) {
    const appearance = new C.MaterialAppearance({
        material,
        translucent: true,
        closed: false,
    });
    const primitive: any = { appearance, show: true };
    const record: any = { id: 'tif-1', name: 'dem', type: 'tif', entity: primitive };
    return { record, primitive, appearance, material };
}

describe('GeoTIFF height mesh opacity', () => {
    it('applies tif opacity to MaterialAppearance color alpha, repeatably', () => {
        const { record, primitive, material, appearance } = heightMeshFixture();

        setRecordOpacity(C, record, 0.4);
        expect(material.uniforms.color.alpha).toBeCloseTo(0.4);
        // Primitive 没有 ImageryLayer.alpha；不能只写一个无效属性冒充生效
        expect(primitive.alpha).toBeUndefined();
        // Cesium MaterialAppearance 的半透明判定来自 material.isTranslucent()
        expect(appearance.isTranslucent()).toBe(true);

        setRecordOpacity(C, record, 0.75);
        expect(material.uniforms.color.alpha).toBeCloseTo(0.75);

        setRecordOpacity(C, record, 1);
        expect(material.uniforms.color.alpha).toBeCloseTo(1);
        expect(appearance.isTranslucent()).toBe(false);
    });

    it('preserves the base alpha of the color material (0.85 -> 0.425 at 50%)', () => {
        const material = C.Material.fromType('Color', {
            color: new C.Color(0.8, 0.85, 0.9, 0.85),
        });
        const { record } = heightMeshFixture(material);

        setRecordOpacity(C, record, 0.5);
        expect(material.uniforms.color.alpha).toBeCloseTo(0.425);
        expect(material.uniforms.color.red).toBeCloseTo(0.8);
        expect(material.uniforms.color.green).toBeCloseTo(0.85);
    });

    it('supports the Image material used when the raster canvas is available', () => {
        const material = C.Material.fromType('Image', { image: 'data:image/png;base64,AA==' });
        const { record, appearance } = heightMeshFixture(material);

        setRecordOpacity(C, record, 0.3);
        expect(material.uniforms.color.alpha).toBeCloseTo(0.3);
        expect(appearance.isTranslucent()).toBe(true);
    });

    it('keeps the plain ImageryLayer alpha path untouched', () => {
        const layer: any = { alpha: 1, show: true };
        const record: any = { id: 'tif-2', type: 'tif', entity: layer };

        setRecordOpacity(C, record, 0.25);
        expect(layer.alpha).toBe(0.25);
    });

    it('keeps visibility sync working on a stretched height mesh', () => {
        const { record, primitive } = heightMeshFixture();

        setRecordVisible(C, record, false);
        expect(primitive.show).toBe(false);
        setRecordVisible(C, record, true);
        expect(primitive.show).toBe(true);
    });
});
