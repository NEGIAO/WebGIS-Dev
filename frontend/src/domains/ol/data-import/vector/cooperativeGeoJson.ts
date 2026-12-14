import GeoJSON from 'ol/format/GeoJSON';
import type { ReadOptions } from 'ol/format/Feature';
import type { ImportContext } from '@common/data-import/pipeline';
import { yieldSlice } from '@common/data-import/yieldUi';
import { readImportJson } from '@common/data-import/jsonReader';

/** Read features in bounded batches, preserving OL projection, IDs, properties and order. */
export async function readGeoJsonCooperatively(
    input: any,
    options: ReadOptions,
    context?: ImportContext,
) {
    context?.assertCurrent();
    const format = new GeoJSON();
    const object = await readImportJson(input instanceof ArrayBuffer ? new Blob([input]) : input, { signal: context?.signal });
    const entries = object?.type === 'FeatureCollection' && Array.isArray(object.features)
        ? object.features : null;
    if (!entries || entries.length <= 256) {
        const features = format.readFeatures(object, options);
        context?.assertCurrent();
        return features;
    }

    const features: ReturnType<GeoJSON['readFeatures']> = [];
    const total = entries.length;
    context?.reportProgress({ stage: 'parsing', loaded: 0, total, unit: 'features', message: '正在转换矢量要素…' });
    for (let offset = 0; offset < total; offset += 256) {
        // A task boundary lets cancellation/input handlers and the import HUD paint between chunks.
        if (context) await context.yieldToMain();
        else await yieldSlice();
        context?.assertCurrent();
        const batch = format.readFeatures({ ...object, features: entries.slice(offset, offset + 256) }, options);
        for (const feature of batch) features.push(feature);
        context?.reportProgress({ loaded: Math.min(offset + 256, total), total, unit: 'features' });
    }
    context?.assertCurrent();
    return features;
}
