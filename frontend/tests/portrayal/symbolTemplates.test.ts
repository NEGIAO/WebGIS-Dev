import { describe, expect, it, vi } from 'vitest';
import {
    buildShowcaseSamples,
    CARTOGRAPHIC_FONT_PRESETS,
    CARTOGRAPHIC_LABEL_TEMPLATES,
    CARTOGRAPHIC_SYMBOL_TEMPLATES,
    clearPillLabelCache,
    clearSymbolForgeCache,
    computeSafePointLabelOffset,
    computeShowcaseBounds,
    forgePillLabel,
    forgePointSymbol,
    getCartographicFontPreset,
    getCartographicLabelTemplate,
    getCartographicSymbolTemplate,
    getPortrayalShowcasePort,
    isValidColor,
    measurePointSymbolLayout,
    registerPortrayalShowcasePort,
    subscribePortrayalShowcase,
} from '@common/portrayal';
import { STYLE_TEMPLATES } from '@common/layer-tree/style/useStyleEditor';

describe('cartographic symbol templates & label presets', () => {
    it('defines 9 composite point+line+polygon templates aligned with TOCStyleTab swatches', () => {
        expect(CARTOGRAPHIC_SYMBOL_TEMPLATES).toHaveLength(9);
        const ids = new Set(CARTOGRAPHIC_SYMBOL_TEMPLATES.map((tpl) => tpl.id));
        expect(ids.size).toBe(9);

        const tocMap = new Map(STYLE_TEMPLATES.map((item) => [item.id, item.color.toUpperCase()]));
        for (const tpl of CARTOGRAPHIC_SYMBOL_TEMPLATES) {
            expect(tocMap.get(tpl.id)).toBe(tpl.swatchColor.toUpperCase());
            expect(isValidColor(tpl.point.fillColor)).toBe(true);
            expect(isValidColor(tpl.point.strokeColor)).toBe(true);
            expect(isValidColor(tpl.line.strokeColor)).toBe(true);
            expect(isValidColor(tpl.line.casingColor)).toBe(true);
            expect(isValidColor(tpl.polygon.fillColor)).toBe(true);
            expect(isValidColor(tpl.polygon.strokeColor)).toBe(true);
            expect(tpl.polygon.fillOpacity).toBeGreaterThanOrEqual(0.18);
            expect(tpl.polygon.fillOpacity).toBeLessThanOrEqual(0.30);
            expect(tpl.line.casingWidth).toBeGreaterThan(0);
        }
    });

    it('defines 4 standard label templates with distinct font stacks (incl. Times New Roman & Arial) and enlarged font sizes', () => {
        expect(CARTOGRAPHIC_LABEL_TEMPLATES).toHaveLength(4);
        expect(CARTOGRAPHIC_FONT_PRESETS).toHaveLength(6);
        const tones = new Set(CARTOGRAPHIC_LABEL_TEMPLATES.map((item) => item.basemapTone));
        expect(tones.has('light')).toBe(true);
        expect(tones.has('dark')).toBe(true);

        const fontIds = new Set(CARTOGRAPHIC_LABEL_TEMPLATES.map((item) => item.fontId));
        expect(fontIds.size).toBe(4);
        const families = new Set(CARTOGRAPHIC_FONT_PRESETS.map((item) => item.fontFamily));
        expect(families.size).toBe(6);
        expect(getCartographicFontPreset('times').fontFamily).toContain('Times New Roman');
        expect(getCartographicFontPreset('arial').fontFamily).toContain('Arial');

        for (const labelTpl of CARTOGRAPHIC_LABEL_TEMPLATES) {
            expect(labelTpl.label.fontFamily).toBe(getCartographicFontPreset(labelTpl.fontId).fontFamily);
            expect(labelTpl.label.fontSize).toBeGreaterThanOrEqual(15);
            expect(isValidColor(labelTpl.label.color)).toBe(true);
            expect(isValidColor(labelTpl.label.haloColor)).toBe(true);
            if (labelTpl.label.backgroundEnabled) {
                expect(labelTpl.paddingX).toBeGreaterThan(0);
                expect(labelTpl.paddingY).toBeGreaterThan(0);
                expect(labelTpl.borderWidth).toBeGreaterThan(0);
            }
        }
    });

    it('computes safe point label offset outside marker edge (never overlapping center)', () => {
        for (const tpl of CARTOGRAPHIC_SYMBOL_TEMPLATES) {
            const layout = measurePointSymbolLayout(tpl.point);
            if (tpl.point.archetype === 'pin') {
                expect(layout.anchorY).toBeGreaterThan(0.75);
            } else {
                expect(layout.anchorY).toBe(0.5);
            }
            for (const labelTpl of CARTOGRAPHIC_LABEL_TEMPLATES) {
                const offset = computeSafePointLabelOffset(tpl.point, labelTpl);
                expect(offset.offsetY).toBeLessThan(-layout.topClearancePx);
            }
        }
        const forged = forgePointSymbol(getCartographicSymbolTemplate('hydro_blue').point);
        expect(forged.width).toBeGreaterThan(20);
        expect(forged.height).toBeGreaterThan(20);
        const pillTpl = getCartographicLabelTemplate('pill_light_card');
        const pill = forgePillLabel({
            text: '01 生态绿 · Eco Forest',
            fontFamily: pillTpl.label.fontFamily,
            fontSize: pillTpl.label.fontSize,
            fontWeight: pillTpl.label.fontWeight,
            textColor: pillTpl.label.color,
            backgroundColor: pillTpl.label.backgroundColor,
            borderColor: pillTpl.borderColor,
            borderWidth: pillTpl.borderWidth,
            paddingX: pillTpl.paddingX,
            paddingY: pillTpl.paddingY,
        });
        expect(pill.width).toBeGreaterThan(60);
        expect(pill.height).toBeGreaterThan(24);
        // 圆角胶囊：模板必须声明 borderRadius，且位图按半高封顶（全胶囊）。
        expect(pillTpl.label.borderRadius).toBe(999);
        expect(getCartographicLabelTemplate('pill_dark_hud').label.borderRadius).toBe(999);
        const square = forgePillLabel({
            text: '直角底板',
            fontFamily: pillTpl.label.fontFamily,
            fontSize: pillTpl.label.fontSize,
            fontWeight: pillTpl.label.fontWeight,
            textColor: pillTpl.label.color,
            backgroundColor: pillTpl.label.backgroundColor,
            borderColor: pillTpl.borderColor,
            borderWidth: pillTpl.borderWidth,
            paddingX: pillTpl.paddingX,
            paddingY: pillTpl.paddingY,
            borderRadius: 0,
        });
        expect(square.width).toBeGreaterThan(0);
        expect(square.height).toBeGreaterThan(0);
        clearPillLabelCache();
        clearSymbolForgeCache();
    });

    it('builds 27 WGS-84 showcase samples (9 templates × point/line/polygon) and manages showcase port', () => {
        const samples = buildShowcaseSamples();
        expect(samples).toHaveLength(27);
        const [minLon, minLat, maxLon, maxLat] = computeShowcaseBounds(samples);
        expect(maxLon).toBeGreaterThan(minLon);
        expect(maxLat).toBeGreaterThan(minLat);

        const single = buildShowcaseSamples(['eco_forest']);
        expect(single).toHaveLength(3);
        expect(getCartographicLabelTemplate('unknown').id).toBe('carto_light_halo');

        const listener = vi.fn();
        const unsub = subscribePortrayalShowcase(listener);
        const unregister = registerPortrayalShowcasePort({
            engine: 'openlayers',
            isReady: () => true,
            loadShowcase: async () => 'layer-1',
            updateShowcase: async () => true,
            clearShowcase: async () => true,
            isLoaded: () => false,
            getLayerId: () => null,
        });
        expect(getPortrayalShowcasePort('openlayers')).not.toBeNull();
        expect(listener).toHaveBeenCalledTimes(1);
        unregister();
        expect(getPortrayalShowcasePort('openlayers')).toBeNull();
        unsub();
    });
});
