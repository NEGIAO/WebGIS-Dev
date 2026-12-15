import { describe, expect, it } from 'vitest';
import { getLabelText, hasLabelableAttribute, layerHasLabelAttributes, pickAutomaticLabelField } from '../../src/domains/common/portrayal/resolve';
import { pickFeatureLabelField } from '../../src/domains/common/data-import/vectorUtils';
import { createImportPresentation, createRandomTemplatePresentation, resolvePresentation } from '../../src/domains/common/portrayal';

describe('attribute labels with live layer name fallback', () => {
    it('prefers meaningful data names, skips empty placeholders and then uses other business attributes', () => {
        expect(getLabelText({}, { height_m: 30, name: '<Null>', TITLE: '图书馆' }, '建筑')).toBe('图书馆');
        expect(getLabelText({}, { name: ' ', 名称: '道路一' }, '道路')).toBe('道路一');
        expect(getLabelText({}, { customDescription: '湖泊' }, '水体')).toBe('湖泊');
        expect(getLabelText({}, { measureType: 'length', measureText: '350 m' }, '测量')).toBe('350 m');
    });

    it('ignores drawing metadata, geometry, objects and invalid numbers', () => {
        const properties = { geometry: {}, style: {}, styleParams: {}, drawType: 'Polygon', shapeType: 'polygon',
            featureId: 'generated-id', _gid: 'generated', $runtime: true, missing: null, blank: ' ',
            nested: { name: 'object' }, array: ['array'], nan: NaN, infinity: Infinity };
        expect(pickAutomaticLabelField(properties)).toBeUndefined();
        expect(getLabelText({}, properties, '绘制_面_1')).toBe('绘制_面_1');
        expect(pickFeatureLabelField([{ getProperties: () => properties }])).toBeNull();
    });

    it('keeps scalar zero and false while preserving explicit user text and expression intent', () => {
        expect(getLabelText({}, { population: 0 }, '图层')).toBe('0');
        expect(getLabelText({}, { active: false }, '图层')).toBe('false');
        expect(getLabelText({ text: '自定义' }, { name: '数据名称' }, '图层')).toBe('自定义');
        expect(getLabelText({ expression: { op: 'get', field: 'code' } }, { code: 0 }, '图层')).toBe('0');
    });

    it('uses the layer fallback for missing explicit fields only without layer label attributes', () => {
        expect(getLabelText({ field: 'missing' }, { name: '其它字段' }, '图层名')).toBe('图层名');
        expect(getLabelText({ field: 'name' }, { name: '<Null>' }, '图层名')).toBe('图层名');
        expect(getLabelText({ expression: { op: 'get', field: 'missing' } }, {}, '图层名')).toBe('图层名');
        // 整层存在可标注属性时，缺失字段留空，不得回退为图层名。
        expect(getLabelText({ field: 'missing' }, { name: '其它字段' }, '图层名', { hasLabelAttributes: true })).toBe('');
        expect(getLabelText({ field: 'name' }, { name: '<Null>' }, '图层名', { hasLabelAttributes: true })).toBe('');
        expect(getLabelText({ expression: { op: 'get', field: 'missing' } }, {}, '图层名', { hasLabelAttributes: true })).toBe('');
        // Existing callers without a fallback retain explicit-field semantics.
        expect(getLabelText({ field: 'missing' }, { name: '其它字段' })).toBe('');
    });

    it('detects labelable attributes per record and across a whole layer', () => {
        expect(hasLabelableAttribute({ name: '图书馆' })).toBe(true);
        expect(hasLabelableAttribute({ drawType: 'Polygon', geometry: {}, _gid: 'x' })).toBe(false);
        // WebGL 内部属性 portrayal_* 不得被当成业务可标注属性或自动标注字段。
        expect(hasLabelableAttribute({ portrayal_Fill: 'rgba(0,0,0,1)', portrayal_Width: 1 })).toBe(false);
        expect(getLabelText({ enabled: true }, { portrayal_Fill: 'rgba(0,0,0,1)' }, '图层名')).toBe('图层名');
        expect(layerHasLabelAttributes([{}, { drawType: 'Polygon' }, { name: '图书馆' }])).toBe(true);
        expect(layerHasLabelAttributes([{}, { drawType: 'Polygon', styleParams: {} }])).toBe(false);
    });

    it('reads the current fallback on each call without mutating the document or feature attributes', () => {
        const label = { enabled: true };
        const properties = { drawType: 'Polygon' };
        expect(getLabelText(label, properties, '旧图层')).toBe('旧图层');
        expect(getLabelText(label, properties, '新图层')).toBe('新图层');
        expect(label).toEqual({ enabled: true });
        expect(properties).toEqual({ drawType: 'Polygon' });
        expect(getLabelText({ maxLength: 4 }, {}, '图层😀名称')).toBe('图层😀…');
        expect(getLabelText({}, { constructor: 'blocked', _name: 'internal' }, '图层')).toBe('图层');
    });

    it('random drawing and import templates do not pin automatic labels to a missing name field', () => {
        for (const document of [createRandomTemplatePresentation({ labelEnabled: true }), createImportPresentation('geojson')]) {
            const { label } = resolvePresentation(document);
            expect(label.field).toBe('');
            expect(getLabelText(label, { customTitle: '业务属性' }, '图层')).toBe('业务属性');
            expect(getLabelText(label, { drawType: 'Polygon' }, '绘制图层')).toBe('绘制图层');
        }
    });
});
