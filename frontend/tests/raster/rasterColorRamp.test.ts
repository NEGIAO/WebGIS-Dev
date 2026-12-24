import { describe, expect, it } from 'vitest';
import { buildExpression, newCompilationContext } from 'ol/expr/gpu';
import { ColorType } from 'ol/expr/expression';
import {
    RASTER_COLOR_RAMPS,
    buildRasterRampGradientCss,
    detectDefaultRasterColorRamp,
    getRasterColorRamp,
    getRasterColorRampOptions,
    isValidRasterColorRampId,
    sampleRasterRampRgb,
} from '../../src/domains/common/data-import/rasterColorRamp';
import {
    buildMultibandColorExpression,
    buildSingleBandColorExpression,
} from '../../src/domains/ol/data-import/raster/rasterLayerFactory';
import { parseNodataSpec } from '../../src/domains/common/data-import/rasterUtils';

describe('rasterColorRamp · 注册表', () => {
    it('至少提供 12 条默认色带且 id 唯一，含黑白与经典高程', () => {
        const ids = RASTER_COLOR_RAMPS.map((r) => r.id);
        expect(ids.length).toBeGreaterThanOrEqual(12);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids).toContain('grayscale');
        expect(ids).toContain('elevation');
        expect(getRasterColorRampOptions()).toHaveLength(ids.length);
    });

    it('停点位置单调递增并覆盖 0~1', () => {
        for (const ramp of RASTER_COLOR_RAMPS) {
            expect(ramp.stops[0]!.pos).toBe(0);
            expect(ramp.stops[ramp.stops.length - 1]!.pos).toBe(1);
            for (let i = 1; i < ramp.stops.length; i += 1) {
                expect(ramp.stops[i]!.pos).toBeGreaterThan(ramp.stops[i - 1]!.pos);
            }
        }
    });

    it('灰度插值：0 → 黑，1 → 白，0.5 → 中灰；越界钳位', () => {
        const out = { r: 0, g: 0, b: 0 };
        sampleRasterRampRgb('grayscale', 0, out);
        expect(out).toEqual({ r: 0, g: 0, b: 0 });
        sampleRasterRampRgb('grayscale', 1, out);
        expect(out).toEqual({ r: 255, g: 255, b: 255 });
        sampleRasterRampRgb('grayscale', 0.5, out);
        expect(out.r).toBe(out.g);
        expect(out.g).toBe(out.b);
        expect(Math.abs(out.r - 128)).toBeLessThanOrEqual(1);
        sampleRasterRampRgb('grayscale', 9, out);
        expect(out.r).toBe(255);
        sampleRasterRampRgb('grayscale', -3, out);
        expect(out.r).toBe(0);
        sampleRasterRampRgb('grayscale', Number.NaN, out);
        expect(out).toEqual({ r: 0, g: 0, b: 0 });
    });

    it('未知 id 回落经典高程；渐变 CSS 合法', () => {
        expect(getRasterColorRamp('nope').id).toBe('elevation');
        expect(isValidRasterColorRampId('viridis')).toBe(true);
        expect(isValidRasterColorRampId('nope')).toBe(false);
        expect(buildRasterRampGradientCss('grayscale')).toMatch(/^linear-gradient\(to right, rgb\(0, 0, 0\) 0%/);
    });
});

describe('detectDefaultRasterColorRamp · 默认色带', () => {
    it('锁眼卫星影像与显式灰度/山影关键词默认黑白，且优先于高程关键词', () => {
        expect(detectDefaultRasterColorRamp({ name: '锁眼卫星_邓州_1971_11_19.tif' })).toBe('grayscale');
        expect(detectDefaultRasterColorRamp({ name: 'kh-4a.tif' })).toBe('grayscale');
        expect(detectDefaultRasterColorRamp({ name: 'KH-4B_corona_scene.tif' })).toBe('grayscale');
        expect(detectDefaultRasterColorRamp({ name: '全色影像.tif' })).toBe('grayscale');
        expect(detectDefaultRasterColorRamp({ name: 'dem_hillshade.tif' })).toBe('grayscale');
        expect(detectDefaultRasterColorRamp({ name: 'slope_gray.tif' })).toBe('grayscale');
        expect(detectDefaultRasterColorRamp({ name: 'keyhole_dem.tif' })).toBe('grayscale');
        expect(detectDefaultRasterColorRamp({ name: '锁眼_高程.tif' })).toBe('grayscale');
    });

    it('DEM / 高程关键词（含 dem30m）保持经典高程', () => {
        expect(detectDefaultRasterColorRamp({ name: 'dem_henan.tif' })).toBe('elevation');
        expect(detectDefaultRasterColorRamp({ name: 'dem30m.tif' })).toBe('elevation');
        expect(detectDefaultRasterColorRamp({ name: '河南高程.tif' })).toBe('elevation');
    });

    it('WhiteIsZero 反相灰度；其余单波段默认经典高程', () => {
        expect(detectDefaultRasterColorRamp({ name: 'a.tif', photometric: 0 })).toBe('grayscale-inv');
        expect(detectDefaultRasterColorRamp({ name: 'a.tif', photometric: 1 })).toBe('elevation');
        expect(detectDefaultRasterColorRamp()).toBe('elevation');
    });
});

describe('buildSingleBandColorExpression · 色带', () => {
    it('每条色带都能编译为合法 GLSL', () => {
        for (const ramp of RASTER_COLOR_RAMPS) {
            const expr = buildSingleBandColorExpression({
                nodataValue: 0,
                stretchRange: { min: 0, max: 231 },
                colorRamp: ramp.id,
            });
            const ctx = Object.assign(newCompilationContext(), { bandCount: 1 });
            expect(() =>
                buildExpression(expr, ColorType, { properties: new Map(), variables: new Map() }, ctx),
            ).not.toThrow();
        }
    });

    it('灰度色带的插值停点为黑 → 白', () => {
        const expr = buildSingleBandColorExpression({
            stretchRange: { min: 0, max: 200 },
            colorRamp: 'grayscale',
        });
        const interpolate = expr[0] === 'case' ? expr[3] : expr;
        expect(interpolate[0]).toBe('interpolate');
        expect(interpolate).toContainEqual(['color', 0, 0, 0, 1]);
        expect(interpolate).toContainEqual(['color', 255, 255, 255, 1]);
    });

    it('estimated + 单个 NoData（如大图去黑边后的 nodata=255）不得生成单参数 any', () => {
        const spec = parseNodataSpec('255').spec;
        const expr = buildSingleBandColorExpression({
            nodataSpec: spec,
            stretchRange: { min: 30, max: 160, estimated: true },
            colorRamp: 'grayscale',
        });
        expect(expr[0]).toBe('case');
        expect(expr[1]).toEqual(['==', ['band', 1], 255]);
        const ctx = Object.assign(newCompilationContext(), { bandCount: 1 });
        expect(() =>
            buildExpression(expr, ColorType, { properties: new Map(), variables: new Map() }, ctx),
        ).not.toThrow();
    });

    it('2 波段 LA + 单个 NoData 不得生成单参数 all', () => {
        const spec = parseNodataSpec('255').spec;
        const expr = buildMultibandColorExpression({
            bandCount: 2,
            hasAlpha: true,
            nodataSpec: spec,
            bounds: { min: 0, max: 255 },
        });
        expect(expr[0]).toBe('case');
        expect(expr[1]).toEqual(['==', ['band', 1], 255]);
        const ctx = Object.assign(newCompilationContext(), { bandCount: 2 });
        expect(() =>
            buildExpression(expr, ColorType, { properties: new Map(), variables: new Map() }, ctx),
        ).not.toThrow();
    });

    it('未指定色带沿用原三色带（向后兼容）', () => {
        const expr = buildSingleBandColorExpression({ stretchRange: { min: 0, max: 10, estimated: true } });
        expect(expr[0]).toBe('interpolate');
        expect(expr).toContainEqual(['color', 32, 164, 72, 1]);
    });
});
