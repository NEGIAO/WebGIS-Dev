import { describe, expect, it } from 'vitest';
import { buildExpression, newCompilationContext } from 'ol/expr/gpu';
import { ColorType } from 'ol/expr/expression';
import {
    resolveBandBounds,
    buildMultibandColorExpression,
    buildSingleBandColorExpression,
} from '../../src/domains/ol/data-import/raster/rasterLayerFactory';
import {
    parseNodataSpec,
    nodataSpecMatches,
    nodataSpecMatchesAll,
    readGdalNoData,
    detectAlphaBandIndex,
} from '../../src/domains/common/data-import/rasterUtils';

/**
 * 栅格 NoData / 透明度的回归测试。
 *
 * 锁的是 V3.7.29 实机事故的根因与最终口径：
 * 1. 多波段透明度用自定义 color 表达式 + `normalize: false`（原始值域），
 *    颜色缩放由数据类型值域显式完成——`normalize: true` 下 `['band', n]` 返回
 *    已归一化的 0~1，再按 0~255 口径除一次会恒接近 0 → 整幅全黑；
 * 2. NoData 支持单值 / 多值 / 区间规格，任何像元必须在「所有数据波段都命中」
 *    才判背景（用 any 会把纯红像素 G=B=0 误判成背景）；
 * 3. 单波段色带保留越界掩膜；只有尾数无小数点的指数写法（1e-7）不下发
 *    （numberToGlsl 拼出非法 GLSL「1e-7.0」），float32 哨兵尾数带小数点、
 *    原样输出为合法 GLSL，必须下发（P0-6 修复）；
 * 4. `['color', r, g, b, a]` 的 r/g/b 是 0~255 口径（OL 编译时再除 255），
 *    颜色缩放必须落在 0~255 —— 按 0~1 传入会二次归一化，整幅全黑（V3.7.31 事故）。
 */
describe('parseNodataSpec · NoData 规格解析', () => {
    it('单值 / 多值 / 空格分隔', () => {
        expect(parseNodataSpec('5').spec.values).toEqual([5]);
        expect(parseNodataSpec('-9999').spec.values).toEqual([-9999]);
        expect(parseNodataSpec('0, 255').spec.values).toEqual([0, 255]);
        expect(parseNodataSpec('0 255 -9999').spec.values).toEqual([0, 255, -9999]);
    });

    it('区间写法（含负数）与混写', () => {
        expect(parseNodataSpec('0-10').spec.ranges).toEqual([[0, 10]]);
        expect(parseNodataSpec('-10--5').spec.ranges).toEqual([[-10, -5]]);
        expect(parseNodataSpec('1.5~2.5').spec.ranges).toEqual([[1.5, 2.5]]);
        expect(parseNodataSpec('0..100').spec.ranges).toEqual([[0, 100]]);
        const mixed = parseNodataSpec('0, 255, 100-120').spec;
        expect(mixed.values).toEqual([0, 255]);
        expect(mixed.ranges).toEqual([[100, 120]]);
    });

    it('空输入产生空规格，不报错', () => {
        expect(parseNodataSpec('').error).toBe('');
        expect(parseNodataSpec(null).spec.values).toEqual([]);
        expect(parseNodataSpec('   ').spec.ranges).toEqual([]);
    });

    /**
     * 指数写法**必须**被接受：GDAL 把 float32 的 NoData 写成
     * `-3.4028234663852886e+38`，读到 number 后再 `String()` 往返必然是指数形式。
     * 早期正则只认 `\d+(\.\d+)?`，这类值一律报错 → 调用方丢弃规格 →
     * 「文件声明了 NoData 却完全没生效」（三维 / 非地理参考预览的真实缺陷）。
     */
    it('接受指数写法（float32 哨兵 / 极小值）', () => {
        expect(parseNodataSpec('1e-7').spec.values).toEqual([1e-7]);
        expect(parseNodataSpec('-3.4028234663852886e+38').spec.values)
            .toEqual([-3.4028234663852886e38]);
        // 数值入参（readGdalNoData / detectDataRange 的产物）同样必须成立
        expect(parseNodataSpec(-3.4028234663852886e38).error).toBe('');
        expect(parseNodataSpec(-3.4028234663852886e38).spec.values)
            .toEqual([-3.4028234663852886e38]);
    });

    it('非法输入返回 error（不静默丢弃）', () => {
        expect(parseNodataSpec('abc').error).toBeTruthy();
        expect(parseNodataSpec('1e').error).toBeTruthy(); // 指数缺少位数
        expect(parseNodataSpec('10-5').error).toBeTruthy(); // 起点大于终点
        expect(parseNodataSpec('0, bad').error).toBeTruthy();
        // 区间不支持指数写法：`1e5-2e5` 无法与「两个单值」可靠区分，宁可报错
        expect(parseNodataSpec('1e5-2e5').error).toBeTruthy();
    });
});

describe('nodataSpecMatches · 命中判定', () => {
    it('单值与区间都命中', () => {
        const spec = parseNodataSpec('0, 255, 100-120').spec;
        expect(nodataSpecMatches(spec, 0)).toBe(true);
        expect(nodataSpecMatches(spec, 255)).toBe(true);
        expect(nodataSpecMatches(spec, 110)).toBe(true);
        expect(nodataSpecMatches(spec, 100)).toBe(true); // 闭区间端点
        expect(nodataSpecMatches(spec, 120)).toBe(true);
        expect(nodataSpecMatches(spec, 50)).toBe(false);
    });

    it('NaN 视为背景；空规格 / 无值不命中', () => {
        const spec = parseNodataSpec('5').spec;
        expect(nodataSpecMatches(spec, Number.NaN)).toBe(true);
        expect(nodataSpecMatches(null, 5)).toBe(false);
        expect(nodataSpecMatches(parseNodataSpec('').spec, 5)).toBe(false);
    });

    it('多波段要求全部命中（NoData=0 时纯红像素 G/B=0 不被误判）', () => {
        const spec = parseNodataSpec('0').spec;
        expect(nodataSpecMatchesAll(spec, [0, 0, 0])).toBe(true);
        expect(nodataSpecMatchesAll(spec, [255, 0, 0])).toBe(false); // 纯红：R 不为 0
        expect(nodataSpecMatchesAll(spec, [1, 0, 0])).toBe(false);
        expect(nodataSpecMatchesAll(null, [0, 0])).toBe(false);
        // 若 0 与 255 都声明为 NoData，纯红三波段各自命中即整体命中（用户明确指定）
        expect(nodataSpecMatchesAll(parseNodataSpec('0, 255').spec, [255, 0, 0])).toBe(true);
    });
});

describe('resolveBandBounds · 数据类型值域', () => {
    it('8 位无符号 → 0~255', () => {
        expect(resolveBandBounds({ getSampleFormat: () => 1, getBitsPerSample: () => 8 })).toEqual({
            min: 0, max: 255,
        });
    });

    it('16 位有符号 → -32768~32767', () => {
        expect(resolveBandBounds({ getSampleFormat: () => 2, getBitsPerSample: () => 16 })).toEqual({
            min: -32768, max: 32767,
        });
    });

    it('浮点 → 0~1（避免 3.4e38 让浮点影像变黑）', () => {
        expect(resolveBandBounds({ getSampleFormat: () => 3, getBitsPerSample: () => 32 })).toEqual({
            min: 0, max: 1,
        });
    });

    it('缺标签时兜底为 8 位无符号', () => {
        expect(resolveBandBounds({})).toEqual({ min: 0, max: 255 });
    });
});

describe('buildSingleBandColorExpression · 单波段色带与掩膜', () => {
    it('无 NoData 时只按拉伸范围掩膜', () => {
        const expr = buildSingleBandColorExpression({
            nodataValue: null,
            stretchRange: { min: 10, max: 200 },
        });

        expect(expr[0]).toBe('case');
        const conditions = expr[1];
        expect(conditions[0]).toBe('any');
        expect(conditions).toContainEqual(['<', ['band', 1], 10]);
        expect(conditions).toContainEqual(['>', ['band', 1], 200]);
        expect(expr[2]).toEqual(['color', 0, 0, 0, 0]);
    });

    it('有 NoData 数值时把等值判定插到掩膜最前', () => {
        const expr = buildSingleBandColorExpression({
            nodataValue: -9999,
            stretchRange: { min: 0, max: 500 },
        });
        expect(expr[1][0]).toBe('any');
        expect(expr[1][1]).toEqual(['==', ['band', 1], -9999]);
    });

    it('NoData 规格优先于单值，多值展开为 any', () => {
        const spec = parseNodataSpec('0, 255, 100-120').spec;
        const expr = buildSingleBandColorExpression({
            nodataValue: 7,
            nodataSpec: spec,
            stretchRange: { min: 0, max: 500 },
        });
        const condition = expr[1][1];
        expect(condition[0]).toBe('any');
        expect(condition).toContainEqual(['==', ['band', 1], 0]);
        expect(condition).toContainEqual(['==', ['band', 1], 255]);
        expect(condition).toContainEqual(['all', ['>=', ['band', 1], 100], ['<=', ['band', 1], 120]]);
        expect(condition).not.toContainEqual(['==', ['band', 1], 7]);
    });

    it('色带用 min / 中值 / max 三点插值', () => {
        const expr = buildSingleBandColorExpression({
            nodataValue: null,
            stretchRange: { min: 0, max: 100 },
        });
        const ramp = expr[3];
        expect(ramp[0]).toBe('interpolate');
        expect(ramp[3]).toBe(0);
        expect(ramp[5]).toBe(50);
        expect(ramp[7]).toBe(100);
    });

    it('min === max 的常量影像收敛上界，不产生除零 NaN', () => {
        const expr = buildSingleBandColorExpression({
            nodataValue: null,
            stretchRange: { min: 5, max: 5 },
        });
        expect(expr[3][3]).toBe(5);
        expect(expr[3][7]).toBe(6);
        expect(expr[3][5]).toBe(5.5);
    });

    it('尾数无小数点的指数写法（1e-7）不下发（避免拼成非法 GLSL「1e-7.0」）', () => {
        const expr = buildSingleBandColorExpression({
            nodataValue: 1e-7,
            stretchRange: { min: 0, max: 1 },
        });
        expect(expr[1]).not.toContainEqual(['==', ['band', 1], 1e-7]);
        expect(JSON.stringify(expr)).not.toMatch(/e[+-]?\d/i);
    });

    it('float32 哨兵（尾数带小数点）下发为可编译 GLSL 字面量（P0-6 修复）', () => {
        const sentinel = -3.4028234663852886e38;
        const expr = buildSingleBandColorExpression({
            nodataValue: sentinel,
            stretchRange: { min: 0, max: 1 },
        });
        // 掩膜条件必须包含哨兵值（不再被一刀切跳过）
        expect(JSON.stringify(expr)).toContain(String(sentinel));
        // 且编译出的 GLSL 合法：哨兵原样输出，不被拼成 `e+38.0`
        const glsl = buildExpression(
            expr,
            ColorType,
            { properties: new Map(), variables: new Map() },
            Object.assign(newCompilationContext(), { bandCount: 1 }),
        );
        expect(glsl).toContain(String(sentinel));
        expect(glsl).not.toMatch(/e[+-]?\d+\.0/);
    });
});

describe('buildMultibandColorExpression · 多波段表达式', () => {
    const bounds = { min: 0, max: 255 };

    it('无 NoData 时直接返回 color 表达式（4 波段 RGBA 接 alpha）', () => {
        const expr = buildMultibandColorExpression({
            bandCount: 4, hasAlpha: true, nodataSpec: null, bounds,
        });
        expect(expr[0]).toBe('color');
        expect(expr[4]).toEqual(['/', ['band', 4], 255]);
    });

    it('LA（2 波段）灰度铺满三通道，alpha 取第 2 波段', () => {
        const expr = buildMultibandColorExpression({
            bandCount: 2, hasAlpha: true, nodataSpec: null, bounds,
        });
        expect(expr[0]).toBe('color');
        expect(expr[4]).toEqual(['/', ['band', 2], 255]);
    });

    it('有 NoData 规格时生成「所有数据波段都命中」的掩膜条件', () => {
        const spec = parseNodataSpec('0, 255').spec;
        const expr = buildMultibandColorExpression({
            bandCount: 3, hasAlpha: false, nodataSpec: spec, bounds,
        });
        expect(expr[0]).toBe('case');
        expect(expr[1][0]).toBe('all');
        expect(expr[1]).toHaveLength(4); // 'all' + 三个数据波段各一条命中条件
    });

    it('波段数非法时返回 null', () => {
        expect(buildMultibandColorExpression({
            bandCount: 1, hasAlpha: false, nodataSpec: null, bounds,
        })).toBeNull();
    });

    /**
     * P0-6 修复（V3.7.29）：float32 哨兵尾数带小数点，OL 的 `numberToGlsl`
     * 会原样输出为合法 GLSL 字面量（`e+38` 形式 GLSL ES 3.00 支持），
     * 因此多波段掩膜必须生成（早期一刀切判为「无法表达」导致 float 影像 NoData 静默失效）。
     * 只有尾数无小数点的写法（1e-7）才拼成非法的 `1e-7.0`，仍跳过。
     */
    it('float32 哨兵（-3.4e38）生成「所有数据波段都命中」掩膜', () => {
        const expr = buildMultibandColorExpression({
            bandCount: 3,
            hasAlpha: false,
            nodataSpec: parseNodataSpec('-3.4028234663852886e+38').spec,
            bounds,
        });
        expect(expr[0]).toBe('case');
        expect(expr[1][0]).toBe('all');
        expect(expr[1]).toHaveLength(4); // 'all' + 三个数据波段各一条命中条件
        expect(JSON.stringify(expr)).toContain('-3.4028234663852886e+38');
    });
});

describe('readGdalNoData · 绕开 geotiff.js 的截尾缺陷', () => {
    /**
     * `image.getGDALNoData()` 会无条件 `substring(0, len-1)`（假定标签以 NUL 结尾）。
     * GDAL 写出的标签多数不带 NUL，于是 `-9999` → `-999`、
     * `-3.4028234663852886e+38` → `-3.4028234663852886e+3`：值错了就永远匹配不上，
     * 表现为「文件声明了 NoData，背景却完全没透明」。
     */
    it('原始标签无 NUL 终止符时按原值读取', () => {
        expect(readGdalNoData({
            fileDirectory: { getValue: () => '-9999' },
            getGDALNoData: () => -999,
        })).toBe(-9999);
    });

    it('标签带 NUL 终止符时也能正确解析', () => {
        expect(readGdalNoData({ fileDirectory: { getValue: () => '-9999\0' } })).toBe(-9999);
    });

    it('float32 哨兵保留指数写法的数值', () => {
        expect(readGdalNoData({
            fileDirectory: { getValue: () => '-3.4028234663852886e+38' },
        })).toBe(-3.4028234663852886e38);
    });

    it('未声明 / 读取抛错 / 非数值时返回 null', () => {
        expect(readGdalNoData({ fileDirectory: { getValue: () => undefined } })).toBeNull();
        expect(readGdalNoData({
            fileDirectory: { getValue: () => { throw new Error('boom'); } },
        })).toBeNull();
        expect(readGdalNoData({ fileDirectory: { getValue: () => 'nan' } })).toBeNull();
        expect(readGdalNoData(null)).toBeNull();
    });
});

/**
 * `['color', r, g, b, a]` 在 OL 编译成 GLSL 时会把 r/g/b **再除以 255**
 * （`ol/expr/gpu.js`：`vec4(r / 255.0, g / 255.0, b / 255.0, a)`），alpha 不做除法。
 *
 * 所以颜色缩放必须落在 0~255。V3.7.31 的事故正是把 0~1 传进去 → 二次归一化：
 * 8 位影像原始值 169 最终变成 169/255/255 ≈ 0.0026，量化为 0，整幅全黑。
 * 这里直接把表达式编译成 GLSL 断言，避免再靠「肉眼看表达式」漏掉。
 */
describe('buildMultibandColorExpression · color 通道必须是 0~255 口径', () => {
    function compileToGlsl(expr: any, bandCount: number) {
        const context = newCompilationContext();
        context.bandCount = bandCount;
        return buildExpression(
            expr,
            ColorType,
            { properties: new Map(), variables: new Map() },
            context,
        );
    }

    it('8 位三波段：每个通道只被 255 除一次', () => {
        const glsl = compileToGlsl(
            buildMultibandColorExpression({
                bandCount: 3,
                hasAlpha: false,
                nodataSpec: null,
                bounds: { min: 0, max: 255 },
            }),
            3,
        );

        // 反向断言：出现「除 255 再除 255」即二次归一化（整幅黑）
        expect(glsl).not.toMatch(/\/ 255\.0\)\s*\/ 255\.0/);
        // 正向断言：先缩放到 0~255，再由 color 合成时除一次
        expect(glsl).toContain('* 255.0) / 255.0');
        expect(glsl.match(/\* 255\.0\) \/ 255\.0/g)).toHaveLength(3);
    });

    it('4 波段 RGBA：RGB 三通道同口径，alpha 只除一次', () => {
        const glsl = compileToGlsl(
            buildMultibandColorExpression({
                bandCount: 4,
                hasAlpha: true,
                nodataSpec: null,
                bounds: { min: 0, max: 255 },
            }),
            4,
        );

        expect(glsl).not.toMatch(/\/ 255\.0\)\s*\/ 255\.0/);
        expect(glsl).toContain('* 255.0) / 255.0');
        // alpha 由 color 直接使用，不能被 255 除两次
        expect(glsl).toContain('(getBandValue(4.0, 0.0, 0.0) / 255.0)');
    });

    it('16 位三波段：按数据类型值域缩放到 0~255，仍只除一次', () => {
        const glsl = compileToGlsl(
            buildMultibandColorExpression({
                bandCount: 3,
                hasAlpha: false,
                nodataSpec: null,
                bounds: { min: 0, max: 65535 },
            }),
            3,
        );

        expect(glsl).not.toMatch(/\/ 65535\.0\)\s*\/ 255\.0\s*\/ 255\.0/);
        expect(glsl).toContain('/ 65535.0) * 255.0) / 255.0');
    });
});

/**
 * alpha 波段判据 SSOT：OL 受管链路、非地理参考兜底链路与 Worker 共用。
 * 只认 ExtraSamples（1/2），不按波段数猜——否则 RGB+NIR 多光谱会被当成 RGBA。
 */
describe('detectAlphaBandIndex · alpha 波段判据', () => {
    const imageWith = (extra: number[] | null) => ({
        fileDirectory: { getValue: (key: string) => (key === 'ExtraSamples' ? extra : undefined) },
    });

    it('4 波段带 ExtraSamples=2 → alpha 为第 4 波段', () => {
        expect(detectAlphaBandIndex(imageWith([2]), 4)).toBe(4);
    });

    it('2 波段 LA 带 ExtraSamples=2 → alpha 为第 2 波段（V3.7.29 遗留 bug 修复）', () => {
        expect(detectAlphaBandIndex(imageWith([2]), 2)).toBe(2);
    });

    it('ExtraSamples=1（预乘 alpha）同样识别', () => {
        expect(detectAlphaBandIndex(imageWith([1]), 4)).toBe(4);
    });

    it('4 波段 RGB+NIR 无 ExtraSamples → 返回 null（不得按波段数猜）', () => {
        expect(detectAlphaBandIndex(imageWith(null), 4)).toBeNull();
    });

    it('波段数非 2/4 → 返回 null', () => {
        expect(detectAlphaBandIndex(imageWith([2]), 3)).toBeNull();
        expect(detectAlphaBandIndex(imageWith([2]), 1)).toBeNull();
    });

    it('标签读取抛错时安全降级为 null', () => {
        const broken = { fileDirectory: { getValue: () => { throw new Error('boom'); } } };
        expect(detectAlphaBandIndex(broken, 4)).toBeNull();
    });
});
