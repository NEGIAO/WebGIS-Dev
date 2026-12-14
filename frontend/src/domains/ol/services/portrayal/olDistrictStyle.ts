/** 行政区名称与边界的共享配方：几何复用、文字按 Feature 弱缓存，支持伴随标注层 declutter。 */
import type { FeatureLike } from 'ol/Feature';
import type { StyleFunction } from 'ol/style/Style';
import { createTemplatePresentation, resolvePresentation } from '@common/portrayal';
import { compileOlGeometry, compileOlLabel, compileOlLabelAuto } from './olPresentationCompiler';

function buildDistrictResolved() {
    const doc = createTemplatePresentation('future_cyan', {
        sourcePolicy: 'replace',
        labelEnabled: true,
        labelPresetId: 'carto_light_halo',
    });
    const resolved = resolvePresentation(doc);
    return {
        boundary: compileOlGeometry(resolved),
        point: compileOlGeometry({
            ...resolved,
            symbol: { ...resolved.symbol, fillOpacity: 0.92, strokeColor: '#ffffff', strokeWidth: 1.6 },
        }),
        labelSpec: { ...resolved.label, declutter: true },
    };
}

/** 创建区划分离样式函数（几何层 + 伴随 declutter 标注层）。 */
export function createOlDistrictSplitStyles(
    nameOf: (feature: FeatureLike) => string,
    labelsVisible: () => boolean,
): { geometryStyle: StyleFunction; labelStyle: StyleFunction } {
    const { boundary, point, labelSpec } = buildDistrictResolved();
    const labelCache = new WeakMap<object, { name: string; styles: ReturnType<typeof compileOlLabel>[] }>();

    const geometryStyle: StyleFunction = (feature) => {
        const type = feature.getGeometry()?.getType();
        const isPoint = type === 'Point' || type === 'MultiPoint';
        return isPoint ? point : boundary;
    };

    const labelStyle: StyleFunction = (feature) => {
        if (!labelsVisible()) return undefined;
        const name = nameOf(feature);
        if (!name) return undefined;
        const cached = labelCache.get(feature);
        if (cached?.name === name) return cached.styles;
        const styles = [compileOlLabelAuto(labelSpec, name)];
        labelCache.set(feature, { name, styles });
        return styles;
    };

    return { geometryStyle, labelStyle };
}

/** 创建区划合层样式函数（兼容单层调用方与回归单测）；标签开关只选择缓存结果，不在渲染循环分配 Style / Text。 */
export function createOlDistrictStyle(nameOf: (feature: FeatureLike) => string, labelsVisible: () => boolean): StyleFunction {
    const { boundary, point, labelSpec } = buildDistrictResolved();
    const cache = new WeakMap<object, { name: string; isPoint: boolean; styles: ReturnType<typeof compileOlGeometry> }>();
    return (feature) => {
        const type = feature.getGeometry()?.getType();
        const isPoint = type === 'Point' || type === 'MultiPoint';
        const geometry = isPoint ? point : boundary;
        if (!labelsVisible()) return geometry;
        const name = nameOf(feature);
        if (!name) return geometry;
        const cached = cache.get(feature);
        if (cached?.name === name && cached.isPoint === isPoint) return cached.styles;
        const styles = [...geometry, compileOlLabelAuto(labelSpec, name)];
        cache.set(feature, { name, isPoint, styles });
        return styles;
    };
}
