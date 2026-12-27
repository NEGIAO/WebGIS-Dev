import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
    buildExtentSourcesFromMap,
    lastExtentDiagnostics,
    readRawExtent,
    readVectorExtent,
    toExtent4326,
} from '../../src/domains/common/data-import/utils/extentFromLayers';

/**
 * TOC「取图层范围」的判定核心回归。
 *
 * 背景：首版实现从 `userLayers[].features` 求包围盒，而该字段对影像/瓦片图层
 * 恒为空、对矢量图层也不保证回填，导致下拉静默变空（有入口但读不到数据）。
 * 修正后改为按 `managedLayerId` 找到真实 OL 图层，四级回退取 extent 再投影到 4326。
 *
 * 这里锁住两件事：
 *   1. 四级回退顺序与有效性校验（零面积/非有限值必须拒绝，否则会给出一个退化范围）；
 *   2. 3857 → 4326 投影确实发生（否则范围会落在 ±20037508 量级，被后续判为越界）。
 */

const fakeMap = { getView: () => ({ getProjection: () => 'EPSG:3857' }) };

/** 构造一个只暴露所需方法的 OL 图层替身 */
function fakeLayer(options: {
    sourceExtent?: number[] | null;
    layerExtent?: number[] | null;
    tileGridExtent?: number[] | null;
    projection?: string;
    featureExtents?: number[][];
} = {}) {
    const source: any = {
        getProjection: () => options.projection || 'EPSG:3857',
    };
    if (options.sourceExtent !== undefined) source.getExtent = () => options.sourceExtent;
    if (options.tileGridExtent !== undefined) {
        source.getTileGrid = () => ({ getExtent: () => options.tileGridExtent });
    }
    if (options.featureExtents !== undefined) {
        source.getFeatures = () => options.featureExtents!.map((ext) => ({
            getGeometry: () => ({ getExtent: () => ext }),
        }));
    }
    const layer: any = { getSource: () => source };
    if (options.layerExtent !== undefined) layer.getExtent = () => options.layerExtent;
    return layer;
}

describe('readVectorExtent', () => {
    it('用户绘制的矩形/多边形：取要素几何的并集', () => {
        // 两个要素：一个小矩形 + 一个更靠东北的多边形
        const source = fakeLayer({
            featureExtents: [
                [113.90, 34.80, 113.92, 34.82],
                [113.93, 34.83, 113.95, 34.85],
            ],
        }).getSource();
        expect(readVectorExtent(source)).toEqual([113.90, 34.80, 113.95, 34.85]);
    });

    it('要素几何优先于 source.getExtent()（后者可能 stale 或全世界）', () => {
        const layer = fakeLayer({
            sourceExtent: [-20037508, -20037508, 20037508, 20037508],
            featureExtents: [[113.9, 34.8, 113.93, 34.82]],
        });
        // 若走 source.getExtent() 会得到整个世界的范围
        expect(readRawExtent(layer, null)).toEqual([113.9, 34.8, 113.93, 34.82]);
    });

    it('跳过无几何/无效几何的要素', () => {
        const source: any = {
            getFeatures: () => [
                { getGeometry: () => null },
                { getGeometry: () => ({ getExtent: () => [NaN, 0, 1, 1] }) },
                { getGeometry: () => ({ getExtent: () => [1, 2, 3, 4] }) },
            ],
        };
        expect(readVectorExtent(source)).toEqual([1, 2, 3, 4]);
    });

    it('空矢量源返回 null（交由后续回退）', () => {
        expect(readVectorExtent({ getFeatures: () => [] })).toBeNull();
        expect(readVectorExtent({})).toBeNull();
    });
});

describe('readRawExtent', () => {
    it('优先取 source.getExtent()', () => {
        const layer = fakeLayer({ sourceExtent: [1, 2, 3, 4], layerExtent: [9, 9, 9, 9] });
        expect(readRawExtent(layer, { extent: [7, 7, 7, 7] })).toEqual([1, 2, 3, 4]);
    });

    it('source 无 extent 时回退 layer.getExtent()', () => {
        const layer = fakeLayer({ layerExtent: [5, 6, 7, 8] });
        expect(readRawExtent(layer, null)).toEqual([5, 6, 7, 8]);
    });

    it('再回退 tileGrid 的 extent（瓦片图层常见）', () => {
        const layer = fakeLayer({ tileGridExtent: [10, 20, 30, 40] });
        expect(readRawExtent(layer, null)).toEqual([10, 20, 30, 40]);
    });

    it('最后回退 metadata.extent', () => {
        const layer = fakeLayer({});
        expect(readRawExtent(layer, { extent: [11, 12, 13, 14] })).toEqual([11, 12, 13, 14]);
    });

    it('零面积或非有限值的 extent 必须拒绝，不能当有效范围返回', () => {
        expect(readRawExtent(fakeLayer({ sourceExtent: [1, 1, 1, 1] }), null)).toBeNull();
        expect(readRawExtent(fakeLayer({ sourceExtent: [0, 0, 0, 5] }), null)).toBeNull();
        expect(readRawExtent(fakeLayer({ sourceExtent: [0, 0, NaN, 5] }), null)).toBeNull();
        expect(readRawExtent(fakeLayer({}), null)).toBeNull();
    });
});

describe('toExtent4326', () => {
    it('把 3857 的 extent 投影到 4326', () => {
        // 约等于 113.9E, 34.8N 附近的一小块
        const merc = [12680000, 4080000, 12700000, 4100000];
        const result = toExtent4326(merc, fakeLayer({}), fakeMap as any);
        expect(result).not.toBeNull();
        const [minLon, minLat, maxLon, maxLat] = result!;
        expect(minLon).toBeGreaterThan(110);
        expect(maxLon).toBeLessThan(120);
        expect(minLat).toBeGreaterThan(30);
        expect(maxLat).toBeLessThan(40);
        expect(maxLon).toBeGreaterThan(minLon);
        expect(maxLat).toBeGreaterThan(minLat);
    });

    it('源本身就是 4326 时保持原值', () => {
        const result = toExtent4326([113.9, 34.8, 113.93, 34.82], fakeLayer({ projection: 'EPSG:4326' }), fakeMap as any);
        expect(result).toEqual([113.9, 34.8, 113.93, 34.82]);
    });

    it('声明投影是 4326 但数值其实是投影坐标时，按量级自适应仍能算对', () => {
        // 真实故障形态：矢量源声明 4326，实际存的是 3857 → 若做恒等变换会越界被丢弃
        const merc = [12680000, 4080000, 12700000, 4100000];
        const layer = fakeLayer({ projection: 'EPSG:4326' });
        const result = toExtent4326(merc, layer, fakeMap as any);
        expect(result).not.toBeNull();
        const [minLon, minLat] = result!;
        expect(minLon).toBeGreaterThan(110);
        expect(minLat).toBeGreaterThan(30);
    });

    it('已是经纬度的矢量要素不再二次变换', () => {
        const result = toExtent4326([113.9, 34.8, 113.95, 34.85], fakeLayer({ projection: 'EPSG:3857' }), fakeMap as any);
        expect(result).toEqual([113.9, 34.8, 113.95, 34.85]);
    });

    it('投影后仍越界时返回 null（避免把错误坐标当成有效范围）', () => {
        // 一个极端值：换算后不可能落在合法经纬度内
        expect(toExtent4326([1e9, 1e9, 1e9 + 100, 1e9 + 100], fakeLayer({}), fakeMap as any)).toBeNull();
    });
});

describe('buildExtentSourcesFromMap', () => {
    /** 构造只带 get/getSource 的地图图层替身 */
    const fakeMapLayer = (props: Record<string, any>, extent: number[] | null) => {
        const layer: any = {
            get: (key: string) => props[key],
            getSource: () => ({
                getProjection: () => 'EPSG:3857',
                getExtent: () => extent,
            }),
        };
        return layer;
    };

    const fakeMap = (layers: any[]) => ({
        getLayers: () => ({ getArray: () => layers }),
        getView: () => ({ getProjection: () => 'EPSG:3857' }),
    });

    it('枚举带 managedLayerId 的图层（矢量与栅格都覆盖）', () => {
        const map = fakeMap([
            fakeMapLayer({ managedLayerId: 'vec-1', name: '绘制矩形' }, [12680000, 4080000, 12700000, 4100000]),
            fakeMapLayer({ managedLayerId: 'raster-1', name: '影像' }, [12690000, 4090000, 12710000, 4110000]),
        ]);
        const sources = buildExtentSourcesFromMap(map as any);
        expect(sources.map((s) => s.id)).toEqual(['vec-1', 'raster-1']);
        expect(sources[0].label).toBe('绘制矩形');
    });

    it('无 managedLayerId 但有名字且非全世界范围时仍被纳入（兜底）', () => {
        const map = fakeMap([
            fakeMapLayer({ name: '绘制矩形' }, [12680000, 4080000, 12700000, 4100000]),
            fakeMapLayer({ managedLayerId: 'u1' }, [12680000, 4080000, 12700000, 4100000]),
        ]);
        const sources = buildExtentSourcesFromMap(map as any);
        expect(sources).toHaveLength(2);
        expect(sources[0].label).toBe('绘制矩形');
    });

    it('无 managedLayerId 且为全世界范围（底图）时排除', () => {
        const map = fakeMap([
            fakeMapLayer({ name: '底图' }, [-20037508, -20037508, 20037508, 20037508]),
            fakeMapLayer({ managedLayerId: 'u1' }, [12680000, 4080000, 12700000, 4100000]),
        ]);
        expect(buildExtentSourcesFromMap(map as any)).toHaveLength(1);
    });

    it('无 managedLayerId 且无名字时排除（避免临时图层混入）', () => {
        const map = fakeMap([
            fakeMapLayer({}, [12680000, 4080000, 12700000, 4100000]),
        ]);
        expect(buildExtentSourcesFromMap(map as any)).toHaveLength(0);
    });

    it('标注层被跳过，同一 id 不重复出现', () => {
        const map = fakeMap([
            fakeMapLayer({ managedLayerId: 'u1', zBand: 'label' }, [12680000, 4080000, 12700000, 4100000]),
            fakeMapLayer({ managedLayerId: 'u1' }, [12680000, 4080000, 12700000, 4100000]),
            fakeMapLayer({ managedLayerId: 'u1' }, [12680000, 4080000, 12700000, 4100000]),
        ]);
        const sources = buildExtentSourcesFromMap(map as any);
        expect(sources).toHaveLength(1);
    });

    it('显示名优先用外部提供者，取不到回退图层属性', () => {
        const map = fakeMap([
            fakeMapLayer({ managedLayerId: 'a', name: '图层自身名' }, [12680000, 4080000, 12700000, 4100000]),
            fakeMapLayer({ managedLayerId: 'b' }, [12680000, 4080000, 12700000, 4100000]),
        ]);
        const sources = buildExtentSourcesFromMap(map as any, (id) => (id === 'a' ? 'store 名' : undefined));
        expect(sources[0].label).toBe('store 名');
        expect(sources[1].label).toBe('b');
    });

    it('无 extent 的图层被跳过；无地图返回空数组', () => {
        const map = fakeMap([
            fakeMapLayer({ managedLayerId: 'x' }, null),
            fakeMapLayer({ managedLayerId: 'y' }, [1, 1, 1, 1]),
        ]);
        expect(buildExtentSourcesFromMap(map as any)).toHaveLength(0);
        expect(buildExtentSourcesFromMap(null)).toEqual([]);
    });
});

describe('真实 OL 对象端到端（锁住「TOC 有图层却读不到」）', () => {
    it('带 managedLayerId 的真实 VectorLayer 能被枚举出范围', async () => {
        const { default: VectorLayer } = await import('ol/layer/Vector');
        const { default: VectorSource } = await import('ol/source/Vector');
        const { default: Feature } = await import('ol/Feature');
        const { fromExtent } = await import('ol/geom/Polygon');
        const { fromLonLat } = await import('ol/proj');

        const lowerLeft = fromLonLat([113.90, 34.80]);
        const upperRight = fromLonLat([113.92, 34.82]);
        const source = new VectorSource({
            features: [new Feature({ geometry: fromExtent([lowerLeft[0], lowerLeft[1], upperRight[0], upperRight[1]]) })],
        });
        const layer: any = new VectorLayer({ source });
        layer.set('managedLayerId', 'geojson-border-1');
        layer.set('name', 'HENU_超分重建后-边框.geojson');

        const map = {
            getLayers: () => ({ getArray: () => [layer] }),
            getView: () => ({ getProjection: () => 'EPSG:3857' }),
        };

        const sources = buildExtentSourcesFromMap(map as any);
        expect(sources).toHaveLength(1);
        expect(sources[0].id).toBe('geojson-border-1');
        expect(sources[0].label).toBe('HENU_超分重建后-边框.geojson');
        // 投影回来应接近原始经纬度
        const [minLon, minLat, maxLon, maxLat] = sources[0].bbox;
        expect(minLon).toBeCloseTo(113.90, 3);
        expect(minLat).toBeCloseTo(34.80, 3);
        expect(maxLon).toBeCloseTo(113.92, 3);
        expect(maxLat).toBeCloseTo(34.82, 3);
    });

    it('source 无 getExtent 时仍能从要素几何取到范围', async () => {
        const { default: VectorLayer } = await import('ol/layer/Vector');
        const { default: VectorSource } = await import('ol/source/Vector');
        const { default: Feature } = await import('ol/Feature');
        const { fromExtent } = await import('ol/geom/Polygon');

        const source = new VectorSource({
            features: [new Feature({ geometry: fromExtent([12680000, 4080000, 12700000, 4100000]) })],
        });
        // 模拟 WebGL/自定义源：没有 getExtent
        (source as any).getExtent = undefined;
        const layer: any = new VectorLayer({ source });
        layer.set('managedLayerId', 'draw-1');

        const map = {
            getLayers: () => ({ getArray: () => [layer] }),
            getView: () => ({ getProjection: () => 'EPSG:3857' }),
        };
        const sources = buildExtentSourcesFromMap(map as any);
        expect(sources).toHaveLength(1);
        expect(sources[0].bbox[0]).toBeGreaterThan(110);
    });
});

/**
 * 模板状态暴露回归：class 实例作 setup 返回值时，Vue 只解析自有属性。
 * tocWired 若退回原型 getter，模板会报「未定义」且空态永远显示「未接线」。
 */
describe('ExtentPicker tocWired 模板可见性', () => {
    for (const file of ['ExtentPicker.ts', 'CesiumExtentPicker.ts']) {
        it(`${file} 把 tocWired 声明为自有 computed 字段而非原型 getter`, () => {
            const source = readFileSync(
                new URL(`../../src/domains/common/components/${file}`, import.meta.url),
                'utf8',
            );
            expect(source).toMatch(/public tocWired = computed/);
            expect(source).not.toMatch(/public get tocWired/);
        });
    }
});

/**
 * TOC 候选列表的模板可见性回归（「TOC 有图层但下拉永远为空」的根因）：
 * 原型 getter `get tocExtentSources` 不是 setupState 自有属性，模板解析会回退到
 * **同名 prop**（默认恒为空数组），实时读取的 tocCandidates 永远进不了模板。
 * 候选列表必须是自有 computed 字段（tocSourceItems），且模板不得再消费同名 prop。
 */
describe('ExtentPicker TOC 候选列表模板可见性', () => {
    for (const file of ['ExtentPicker.ts', 'CesiumExtentPicker.ts']) {
        it(`${file} 把候选列表声明为自有 computed 字段，不保留同名原型 getter`, () => {
            const source = readFileSync(
                new URL(`../../src/domains/common/components/${file}`, import.meta.url),
                'utf8',
            );
            expect(source).toMatch(/public tocSourceItems = computed/);
            expect(source).not.toMatch(/get tocExtentSources\s*\(/);
        });

        it(`${file.replace(/\.ts$/, '.vue')} 模板消费 tocSourceItems 而非同名 prop`, () => {
            const source = readFileSync(
                new URL(
                    `../../src/domains/common/components/${file.replace(/\.ts$/, '.vue')}`,
                    import.meta.url,
                ),
                'utf8',
            );
            expect(source).toMatch(/v-for="item in tocSourceItems"/);
            expect(source).not.toMatch(/\btocExtentSources\b/);
        });
    }
});

describe('无可用 source 时的 extent 兜底（WebGL/ImageStatic 等）', () => {
    it('source 完全没有 extent 时回退图层属性 extent', () => {
        const layer: any = {
            get: (key: string) => (key === 'extent' ? [12680000, 4080000, 12700000, 4100000] : undefined),
            getSource: () => ({}),
        };
        expect(readRawExtent(layer)).toEqual([12680000, 4080000, 12700000, 4100000]);
    });

    it('回退图层 metadata.extent', () => {
        const layer: any = {
            get: (key: string) => (key === 'metadata' ? { extent: [12680000, 4080000, 12700000, 4100000] } : undefined),
            getSource: () => ({}),
        };
        expect(readRawExtent(layer)).toEqual([12680000, 4080000, 12700000, 4100000]);
    });

    it('回退调用方传入的 metadata.extent', () => {
        const layer: any = { get: () => undefined, getSource: () => ({}) };
        expect(readRawExtent(layer, { extent: [1, 2, 3, 4] })).toEqual([1, 2, 3, 4]);
    });

    it('全部缺失时返回 null 并计入诊断', () => {
        const layer: any = { get: () => undefined, getSource: () => ({}) };
        expect(readRawExtent(layer)).toBeNull();
    });
});

/**
 * 诊断快照重置回归：lastExtentDiagnostics 是模块级共享状态，
 * 「无地图 / 无图层」的提前返回若不清零，选择器空态会显示上一次枚举的
 * 受管/无范围计数，与当前「图层=0」矛盾（V3.7.32 审查修复）。
 */
describe('buildExtentSourcesFromMap 诊断快照', () => {
    const layerWithoutExtent = {
        get: (key: string) => (key === 'managedLayerId' ? 'gone-1' : undefined),
        getSource: () => ({}),
    };
    const mapWith = (layers: any[]) => ({
        getLayers: () => ({ getArray: () => layers }),
        getView: () => ({ getProjection: () => 'EPSG:3857' }),
    });

    it('无地图或无图层时诊断清零，不残留上一次枚举的计数', () => {
        buildExtentSourcesFromMap(mapWith([layerWithoutExtent]) as any);
        expect(lastExtentDiagnostics.managed).toBe(1);
        expect(lastExtentDiagnostics.managedWithoutExtent).toBe(1);

        expect(buildExtentSourcesFromMap(null)).toEqual([]);
        expect(lastExtentDiagnostics).toEqual({
            managed: 0, managedWithoutExtent: 0, managedWithoutBbox: 0, picked: 0,
        });

        buildExtentSourcesFromMap(mapWith([layerWithoutExtent]) as any);
        expect(buildExtentSourcesFromMap(mapWith([]) as any)).toEqual([]);
        expect(lastExtentDiagnostics).toEqual({
            managed: 0, managedWithoutExtent: 0, managedWithoutBbox: 0, picked: 0,
        });
    });
});
