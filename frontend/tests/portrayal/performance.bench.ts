/** CPU基准：固定数据、25轮及框架校准，打印样本数与p95；不含字体/GPU/地形。 */
import { afterAll, test } from 'vitest';
import { cpus } from 'node:os';
import Feature from 'ol/Feature';
import Point from 'ol/geom/Point';
import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import { createStyleDocument, resolvePresentation } from '../../src/domains/common/portrayal';
import { compileOlGeometry } from '../../src/domains/ol/services/portrayal/olPresentationCompiler';
import { createManagedLayerStyleFeature } from '../../src/domains/ol/layer/style/useManagedLayerStyle';

const timings = new Map<string, number[]>();
let sink: unknown;
const options = { iterations: 25, time: 0, warmup: false };

/** 以相同输入计时单次完整遍历，排除测试框架自身计时的开销。 */
function measure(name: string, run: () => void): void {
    const start = performance.now(); run();
    const samples = timings.get(name) || [];
    samples.push(performance.now() - start); timings.set(name, samples);
}

test('portrayal CPU cost', async ({ bench }) => {
    for (const count of [1000, 10000]) {
        const document = createStyleDocument({ sourcePolicy: 'replace', label: { enabled: false } });
        const features = Array.from({ length: count }, (_, index) => {
            const feature = new Feature({ geometry: new Point([index, index]), name: String(index) });
            feature.setId(String(index)); return feature;
        });
        const layer = new VectorLayer({ source: new VectorSource({ features }) });
        const item = { layer, presentation: document };
        const api = createManagedLayerStyleFeature();
        api.applyManagedLayerStyle(item);
        const style = layer.getStyleFunction()!;
        for (const feature of features) style(feature, 1);
        const resolver = `${count}:resolve`;
        await bench(resolver, () => measure(resolver, () => {
            for (const feature of features) sink = resolvePresentation(document, { properties: feature.getProperties(), featureId: String(feature.getId()) });
        })).run(options);
        const uncached = `${count}:fresh-OL-compile`;
        await bench(uncached, () => measure(uncached, () => {
            for (const feature of features) sink = compileOlGeometry(resolvePresentation(document, { properties: feature.getProperties(), featureId: String(feature.getId()) }));
        })).run(options);
        const cached = `${count}:cached-OL-style`;
        await bench(cached, () => measure(cached, () => { for (const feature of features) sink = style(feature, 1); })).run(options);
    }
});

afterAll(() => {
    const results = [...timings].map(([name, values]) => {
        const sorted = [...values].sort((a, b) => a - b);
        return { name, samples: sorted.length, p50ms: +sorted[Math.floor(sorted.length / 2)].toFixed(3), p95ms: +sorted[Math.ceil(sorted.length * .95) - 1].toFixed(3) };
    });
    console.info('PORTRAYAL_CPU_BENCHMARK', JSON.stringify({ node: process.version, cpu: cpus()[0]?.model, results, consumed: Boolean(sink) }));
});
