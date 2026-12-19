import { describe, expect, it } from 'vitest';
import {
    buildLabelVisibilityPatch, buildLegend, CARTOGRAPHIC_LABEL_TEMPLATES, composeOpacity, createStyleDocument, deserializePresentation, deterministicColor,
    evaluateExpression, getCartographicLabelTemplate, getLabelText, getPreset, isLabelVisible, isSafeExpression, layoutLabels,
    mergePresentation, parsePresentationProject, resolvePresentation, serializePresentation,
} from '../../src/domains/common/portrayal';

describe('中立表达文档与覆盖规则', () => {
    it('保留稀疏继承、显式0/false及重置', () => {
        const initial = createStyleDocument();
        expect(initial.symbolOverrides).toEqual({});
        const modified = mergePresentation(initial, { fillOpacity: 0, strokeWidth: 0, label: { enabled: false, offsetY: 0 } });
        expect(resolvePresentation(modified).symbol.fillOpacity).toBe(0);
        expect(resolvePresentation(modified).label.offsetY).toBe(0);
        expect(modified.label.enabled).toBe(false);
        const reset = mergePresentation(modified, { symbolOverrides: { strokeWidth: null }, label: { offsetY: null } });
        expect(reset.symbolOverrides.strokeWidth).toBeUndefined();
        expect(reset.label.offsetY).toBeUndefined();
        expect(resolvePresentation(reset).symbol.strokeWidth).toBe(getPreset().symbol.strokeWidth);
        expect(serializePresentation(reset)).not.toContain('fontFamily');
    });

    it('来源保留、合并、替换具有明确且可逆的优先级', () => {
        const context = { sourceSymbol: { fillColor: '#ff0000', strokeWidth: 7 } };
        const source = createStyleDocument({ sourcePolicy: 'preserve', fillColor: '#00ff00' });
        expect(resolvePresentation(source, context).symbol.fillColor).toBe('#ff0000');
        const merge = mergePresentation(source, { sourcePolicy: 'merge' });
        expect(resolvePresentation(merge, context).symbol.fillColor).toBe('#00ff00');
        expect(resolvePresentation(merge, context).symbol.strokeWidth).toBe(7);
        const replace = mergePresentation(merge, { sourcePolicy: 'replace' });
        expect(resolvePresentation(replace, context).symbol.strokeWidth).toBe(1);
        expect(context.sourceSymbol.strokeWidth).toBe(7);
    });

    it('连续修改和退出选中状态保留当前基础配置，关闭文字不会被状态重启', () => {
        const first = createStyleDocument({ strokeColor: '#123456', label: { enabled: false } });
        const updated = mergePresentation(first, { strokeWidth: 4 });
        expect(resolvePresentation(updated).symbol.strokeColor).toBe('#123456');
        expect(resolvePresentation(updated, { state: 'selected' }).label.enabled).toBe(false);
        expect(resolvePresentation(updated).symbol.strokeWidth).toBe(4);
    });

    it('逐要素覆盖与source sidecar往返，不复制SDK对象', () => {
        const document = createStyleDocument({ schemaVersion: 1, sourcePolicy: 'merge', sourceStyles: { a: { symbol: { fillColor: '#ff0000' } } }, featureOverrides: { a: { symbol: { strokeWidth: 6 }, labelVisibility: 'off' } }, label: { enabled: true } });
        const restored = deserializePresentation(serializePresentation(document));
        const resolved = resolvePresentation(restored, { featureId: 'a' });
        expect(resolved.symbol.fillColor).toBe('#ff0000');
        expect(resolved.symbol.strokeWidth).toBe(6);
        expect(resolved.label.enabled).toBe(false);
        expect(resolvePresentation(restored, { featureId: 'b' }).label.enabled).toBe(true);
    });

    it('保留旧百分比、标签字段与嵌套presentation入口', () => {
        const old = createStyleDocument({ fillOpacityPct: 35, labelField: '名称', labelVisible: true });
        expect(resolvePresentation(old).symbol.fillOpacity).toBe(0.35);
        expect(old.label).toEqual({ field: '名称', enabled: true });
        expect(createStyleDocument({ presentation: old })).toEqual(old);
        expect(() => createStyleDocument({ schemaVersion: 2 })).toThrow('schemaVersion');
        expect(() => createStyleDocument({ fillOpacity: 2 })).toThrow('fillOpacity');
        expect(() => createStyleDocument({ iconUrl: 'javascript:alert(1)' })).toThrow('iconUrl');
    });

    it('固定版本与确定性配色可重复，未知固定版本拒绝', () => {
        expect(deterministicColor('roads')).toBe(deterministicColor('roads'));
        expect(() => createStyleDocument({ preset: { id: 'default', mode: 'pinned', version: 2 } })).toThrow('PRESET_VERSION');
        const preset = getPreset(); preset.symbol.strokeWidth = 50;
        expect(getPreset().symbol.strokeWidth).toBe(1);
    });

    it('标签读取保留0/false并按Unicode截断，缺字段不错误回退', () => {
        expect(getLabelText({ field: 'n' }, { n: 0 })).toBe('0');
        expect(getLabelText({ field: 'n' }, { n: false })).toBe('false');
        expect(getLabelText({ field: 'missing' }, { name: '不能回退' })).toBe('');
        expect(getLabelText({ text: '地图😀文字', maxLength: 4 })).toBe('地图😀…');
    });

    it('suppresses KML/KMZ null literals without breaking explicit-field semantics', () => {
        for (const literal of ['<Null>', '<NULL>', 'NULL', 'null', 'undefined', ' <null> ']) {
            expect(getLabelText({ field: 'name' }, { name: literal })).toBe('');
        }
        // 0/false 及普通字符串不受影响；显式字段命中空值仍不回退其它字段。
        expect(getLabelText({ field: 'name' }, { name: 0 })).toBe('0');
        expect(getLabelText({ field: 'name' }, { name: '河南大学图书馆' })).toBe('河南大学图书馆');
        expect(getLabelText({ field: 'name' }, { name: '<Null>', title: '真名' })).toBe('');
    });

    it('非胶囊标注模板的空边框色作为「无边框」合法写入，字体与光晕完整保留', () => {
        const withoutPlate = CARTOGRAPHIC_LABEL_TEMPLATES.filter((tpl) => !tpl.label.backgroundEnabled);
        expect(withoutPlate).toHaveLength(2);
        for (const tpl of withoutPlate) {
            const patch = { ...tpl.label, borderColor: tpl.borderColor, borderWidth: tpl.borderWidth, paddingX: tpl.paddingX, paddingY: tpl.paddingY };
            const document = mergePresentation(createStyleDocument(), { label: patch });
            expect(document.label.borderColor).toBe('');
            expect(resolvePresentation(document).label.fontFamily).toBe(tpl.label.fontFamily);
            expect(resolvePresentation(document).label.haloWidth).toBe(tpl.label.haloWidth);
            expect(serializePresentation(document)).toContain('"borderColor":""');
        }
    });

    it('空串仅对 borderColor 放行，其它颜色字段继续拒绝非法输入', () => {
        expect(createStyleDocument({ label: { borderColor: '' } }).label.borderColor).toBe('');
        for (const field of ['color', 'haloColor', 'backgroundColor']) {
            expect(() => createStyleDocument({ label: { [field]: '' } })).toThrow('无效颜色');
        }
        expect(() => createStyleDocument({ label: { borderColor: 'javascript:alert(1)' } })).toThrow('无效颜色');
        expect(() => mergePresentation(createStyleDocument(), { label: { borderColor: '' } })).not.toThrow();
    });

    it('右键标注开关默认模板的空边框色可直接合入文档', () => {
        const patch = buildLabelVisibilityPatch(undefined, true, 'carto_light_halo') as Record<string, any>;
        expect(patch.borderColor).toBe('');
        const document = mergePresentation(createStyleDocument(), { label: patch });
        expect(document.label.enabled).toBe(true);
        expect(resolvePresentation(document).label.fontFamily).toBe(patch.fontFamily);
    });

    it('标注开关继承当前胶囊配方，关开往返不把底板/圆角/字体冲成固定光晕', () => {
        const pill = getCartographicLabelTemplate('pill_light_card');
        const base = createStyleDocument({ label: {
            ...pill.label, borderColor: pill.borderColor, borderWidth: pill.borderWidth,
            paddingX: pill.paddingX, paddingY: pill.paddingY,
        } });
        const off = buildLabelVisibilityPatch(base, false) as Record<string, any>;
        expect(off.enabled).toBe(false);
        expect(off.backgroundEnabled).toBe(true);
        expect(off.borderRadius).toBe(999);
        expect(off.fontFamily).toBe(pill.label.fontFamily);
        expect(off.borderColor).toBe(pill.borderColor);
        const merged = mergePresentation(base, { label: off });
        const on = buildLabelVisibilityPatch(merged, true) as Record<string, any>;
        expect(on.enabled).toBe(true);
        expect(on.backgroundEnabled).toBe(true);
        expect(on.borderRadius).toBe(999);
        expect(on.fontFamily).toBe(pill.label.fontFamily);
        expect(resolvePresentation(mergePresentation(merged, { label: on })).label.backgroundEnabled).toBe(true);
    });

    it('label visibility switch writes a complete label patch (offset/background/font/field)', () => {
        const patch = buildLabelVisibilityPatch(undefined, true, 'carto_light_halo') as Record<string, any>;
        expect(patch.enabled).toBe(true);
        expect(patch.field).toBe('');
        for (const key of ['fontFamily', 'fontSize', 'fontWeight', 'color', 'haloColor', 'haloWidth',
            'backgroundColor', 'padding', 'offsetX', 'offsetY', 'placement', 'borderWidth', 'paddingX', 'paddingY']) {
            expect(Object.hasOwn(patch, key)).toBe(true);
        }
        expect(patch.offsetY).toBeLessThan(0);
        // 关闭时仍需写完整配置，保证再次开启回放同一套表达。
        const off = buildLabelVisibilityPatch({ label: { field: 'name' } } as any, false) as Record<string, any>;
        expect(off.enabled).toBe(false);
        expect(off.field).toBe('name');
        expect(off.offsetY).toBeLessThan(0);
    });

    it('透明度往返从基线计算，owner关开不改变标签意图', () => {
        expect(composeOpacity(0.5, 0.5, 0.5)).toBe(0.125);
        expect(composeOpacity(0.5, 1, 1)).toBe(0.5);
        const label = resolvePresentation(createStyleDocument({ label: { enabled: false } })).label;
        expect(isLabelVisible(label, { ownerVisible: true })).toBe(false);
        expect(label.enabled).toBe(false);
    });
});

describe('标注距离区间校验', () => {
    it('显式标签区间拒绝相等或倒置距离，允许非零的有效区间', () => {
        for (const label of [
            { nearDistance: 500, farDistance: 500 },
            { nearDistance: 501, farDistance: 500 },
            { nearDistance: 0, farDistance: 0 },
        ]) expect(() => createStyleDocument({ label })).toThrow('label.farDistance');
        expect(createStyleDocument({ label: { nearDistance: 0, farDistance: 1 } }).label).toEqual({ nearDistance: 0, farDistance: 1 });
        // 分辨率上下界相等仍表示允许该尺度，不套用距离的严格不等约束。
        expect(() => createStyleDocument({ label: { minResolution: 1, maxResolution: 1 } })).not.toThrow();
    });

    it('逐要素、来源和规则的显式区间同样校验，不能绕过图层文档入口', () => {
        const invalid = { nearDistance: 100, farDistance: 100 };
        for (const config of [
            { featureOverrides: { a: { label: invalid } } },
            { sourceStyles: { a: { label: invalid } } },
            { renderer: { type: 'unique', field: 'kind', values: [{ value: 'a', label: invalid }] } },
        ]) expect(() => createStyleDocument(config)).toThrow('label.farDistance');
        expect(() => createStyleDocument({ featureOverrides: { a: { label: { minResolution: 5, maxResolution: 4 } } } })).toThrow('label.maxResolution');
    });

    it('稀疏图层边界与预设合成后必须有效，失败补丁不改写旧文档', () => {
        const defaultFar = getPreset().label.farDistance;
        expect(() => createStyleDocument({ label: { nearDistance: defaultFar } })).toThrow('label.farDistance');
        expect(() => createStyleDocument({ label: { farDistance: 0 } })).toThrow('label.farDistance');
        const document = createStyleDocument({ label: { nearDistance: 100, farDistance: 500 } });
        expect(() => mergePresentation(document, { label: { farDistance: 100 } })).toThrow('label.farDistance');
        expect(document.label).toEqual({ nearDistance: 100, farDistance: 500 });
    });
});

describe('安全规则、图例与布局', () => {
    it('图例其它分支也遵守显式图层覆盖优先级', () => {
        const document = createStyleDocument({ fillColor: '#123456', renderer: { type: 'unique', field: 'kind', values: [], defaultSymbol: { fillColor: '#ff0000' } } });
        expect(buildLegend(document).at(-1)?.symbol.fillColor).toBe(resolvePresentation(document, { properties: { kind: 'other' } }).symbol.fillColor);
    });
    it('数值分段边界不重叠，末段包含最终上界，无值走default', () => {
        const document = createStyleDocument({ renderer: { type: 'class-breaks', field: 'n', breaks: [{ min: 0, max: 10, symbol: { fillColor: '#ff0000' } }, { min: 10, max: 20, symbol: { fillColor: '#00ff00' } }], defaultSymbol: { fillColor: '#0000ff' } } });
        expect(resolvePresentation(document, { properties: { n: 10 } }).symbol.fillColor).toBe('#00ff00');
        expect(resolvePresentation(document, { properties: { n: 20 } }).symbol.fillColor).toBe('#00ff00');
        expect(resolvePresentation(document).symbol.fillColor).toBe('#0000ff');
        expect(buildLegend(document)).toHaveLength(3);
        expect(() => createStyleDocument({ renderer: { type: 'class-breaks', field: 'n', breaks: [{ min: 0, max: 10 }, { min: 9, max: 20 }] } })).toThrow('不可重叠');
    });

    it('安全表达式可格式化且不读取原型，拒绝脚本和超深AST', () => {
        expect(evaluateExpression({ op: 'format', value: { op: 'get', field: 'n' }, decimals: 2, suffix: ' km' }, { n: 1.25 })).toBe('1.25 km');
        expect(isSafeExpression({ op: 'get', field: '__proto__' })).toBe(false);
        expect(isSafeExpression({ op: 'eval', code: 'alert(1)' })).toBe(false);
        let expression: unknown = { op: 'literal', value: true };
        for (let index = 0; index < 20; index++) expression = { op: 'not', arg: expression };
        expect(isSafeExpression(expression)).toBe(false);
    });

    it('避让按优先级稳定选择，遮挡与数量预算独立生效', () => {
        const candidates = [
            { id: 'a', x: 10, y: 10, width: 20, height: 10, priority: 1 },
            { id: 'b', x: 11, y: 10, width: 20, height: 10, priority: 3 },
            { id: 'c', x: 100, y: 100, width: 20, height: 10, priority: 2 },
            { id: 'd', x: 300, y: 300, width: 20, height: 10, priority: 5, occluded: true },
        ];
        expect(layoutLabels(candidates).map((item) => item.id)).toEqual(['b', 'c']);
        expect(layoutLabels(candidates, { maxLabels: 1 }).map((item) => item.id)).toEqual(['b']);
        expect(layoutLabels(candidates, { declutter: false }).map((item) => item.id)).toEqual(['b', 'c', 'a']);
    });

    it('项目sidecar保留数据但拒绝不支持版本', () => {
        const project = parsePresentationProject({ schemaVersion: 1, type: 'webgis-presentation-project', layers: [{ target: { sceneId: 'ol-main', engine: 'openlayers', layerId: 'roads' }, document: createStyleDocument(), data: { type: 'FeatureCollection', features: [] } }] });
        expect(project.layers[0].data).toEqual({ type: 'FeatureCollection', features: [] });
        expect(() => parsePresentationProject({ schemaVersion: 2, type: 'webgis-presentation-project', layers: [] })).toThrow('project');
    });
});
