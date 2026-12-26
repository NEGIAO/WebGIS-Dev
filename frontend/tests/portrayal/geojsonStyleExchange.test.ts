import { describe, expect, it } from 'vitest';
import {
    GEOJSON_PRESENTATION_KEY,
    applyPresentationToGeoJsonFeatureCollection,
    createStyleDocument,
    extractGeoJsonPresentation,
    parseFeatureSimplestyle,
    resolvePresentation,
    symbolToSimplestyleProperties,
} from '../../src/domains/common/portrayal';
import { serializeShapes } from '../../src/domains/cesium/utils/cesiumLayerSerialization';

describe('GeoJSON symbology exchange (export & import roundtrip)', () => {
    it('maps SymbolSpec to simplestyle properties by geometry type', () => {
        const polySym = resolvePresentation(createStyleDocument({
            fillColor: '#22c55e',
            fillOpacity: 0.78,
            strokeColor: '#111827',
            strokeOpacity: 0.9,
            strokeWidth: 2,
        })).symbol;
        expect(symbolToSimplestyleProperties(polySym, 'Polygon')).toEqual({
            fill: '#22c55e',
            'fill-opacity': 0.78,
            stroke: '#111827',
            'stroke-opacity': 0.9,
            'stroke-width': 2,
        });

        const lineSym = resolvePresentation(createStyleDocument({
            strokeColor: '#a855f7',
            strokeOpacity: 1,
            strokeWidth: 3.5,
        })).symbol;
        expect(symbolToSimplestyleProperties(lineSym, 'LineString')).toEqual({
            stroke: '#a855f7',
            'stroke-opacity': 1,
            'stroke-width': 3.5,
        });

        const pointSym = resolvePresentation(createStyleDocument({
            fillColor: '#ef4444',
            strokeColor: '#111827',
            pointRadius: 12,
        })).symbol;
        expect(symbolToSimplestyleProperties(pointSym, 'Point')).toMatchObject({
            'marker-color': '#ef4444',
            'marker-size': 'large',
            fill: '#ef4444',
            stroke: '#111827',
        });
    });

    it('roundtrips StyleDocument losslessly via webgisPresentation sidecar', () => {
        const doc = createStyleDocument({
            sourcePolicy: 'replace',
            renderer: {
                type: 'unique',
                field: 'class',
                values: [
                    { value: 'cropland', title: '耕地', symbol: { fillColor: '#facc15', fillOpacity: 0.85 } },
                    { value: 'water', title: '水体', symbol: { fillColor: '#2563eb', fillOpacity: 0.9 } },
                ],
                defaultSymbol: { fillColor: '#9ca3af' },
            },
            label: { enabled: true, field: 'class_cn', fontSize: 15 },
        });
        const fc = {
            type: 'FeatureCollection',
            features: [
                {
                    type: 'Feature',
                    geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] },
                    properties: { class: 'cropland', class_cn: '耕地' },
                },
                {
                    type: 'Feature',
                    geometry: { type: 'Polygon', coordinates: [[[2, 2], [3, 2], [3, 3], [2, 2]]] },
                    properties: { class: 'water', class_cn: '水体' },
                },
            ],
        };

        const exported = applyPresentationToGeoJsonFeatureCollection(fc, doc);
        expect(exported[GEOJSON_PRESENTATION_KEY]).toBeTruthy();
        expect(exported.features[0].id).toBe('f-1');
        expect(exported.features[0].properties.fill).toBe('#facc15');
        expect(exported.features[0].properties['fill-opacity']).toBe(0.85);
        expect(exported.features[1].properties.fill).toBe('#2563eb');

        const recovered = extractGeoJsonPresentation(exported);
        expect(recovered).toEqual(doc);
    });

    it('derives class unique renderer when each class shares one consistent color', () => {
        const fc = {
            type: 'FeatureCollection',
            features: [
                {
                    type: 'Feature',
                    id: 'cropland_001',
                    geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] },
                    properties: { class: 'cropland', class_cn: '耕地', source_color: '#facc15' },
                },
                {
                    type: 'Feature',
                    id: 'forest_001',
                    geometry: { type: 'Polygon', coordinates: [[[2, 2], [3, 2], [3, 3], [2, 2]]] },
                    properties: { class: 'forest', class_cn: '林地植被', source_color: '#22c55e' },
                },
            ],
        };
        const doc = extractGeoJsonPresentation(fc);
        expect(doc).not.toBeNull();
        expect(doc!.renderer.type).toBe('unique');
        if (doc!.renderer.type === 'unique') {
            expect(doc!.renderer.field).toBe('class');
            expect(doc!.renderer.values).toHaveLength(2);
            expect(doc!.renderer.values[0]).toMatchObject({
                value: 'cropland',
                title: '耕地',
                symbol: { fillColor: '#facc15', fillOpacity: 1 },
            });
            expect(doc!.renderer.values[1]).toMatchObject({
                value: 'forest',
                title: '林地植被',
                symbol: { fillColor: '#22c55e', fillOpacity: 1 },
            });
        }
    });

    it('derives per-color unique renderer for cropland parcels sharing one class with distinct fill colors', () => {
        const fc = {
            type: 'FeatureCollection',
            features: [
                {
                    type: 'Feature',
                    id: 'parcel_001',
                    geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] },
                    properties: { parcel_id: 1, class: 'cropland', class_cn: '耕地地块', source_color: '#22c55e', fill: '#22c55e', 'fill-opacity': 0.78, stroke: '#111827' },
                },
                {
                    type: 'Feature',
                    id: 'parcel_002',
                    geometry: { type: 'Polygon', coordinates: [[[2, 2], [3, 2], [3, 3], [2, 2]]] },
                    properties: { parcel_id: 2, class: 'cropland', class_cn: '耕地地块', source_color: '#f97316', fill: '#f97316', 'fill-opacity': 0.78, stroke: '#111827' },
                },
            ],
        };
        const doc = extractGeoJsonPresentation(fc);
        expect(doc).not.toBeNull();
        expect(doc!.renderer.type).toBe('unique');
        if (doc!.renderer.type === 'unique') {
            expect(doc!.renderer.field).toBe('fill');
            expect(doc!.renderer.values.map((v) => v.value)).toEqual(['#22c55e', '#f97316']);
            expect(resolvePresentation(doc!, { properties: fc.features[0].properties }).symbol).toMatchObject({
                fillColor: '#22c55e',
                fillOpacity: 0.78,
                strokeColor: '#111827',
            });
            expect(resolvePresentation(doc!, { properties: fc.features[1].properties }).symbol.fillColor).toBe('#f97316');
        }
    });

    it('falls back to preserve sourceStyles when unique colors exceed 256', () => {
        const features = Array.from({ length: 260 }, (_, idx) => {
            const hex = `#${((idx * 9973) & 0xffffff).toString(16).padStart(6, '0')}`;
            return {
                type: 'Feature',
                id: `p_${idx}`,
                geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] },
                properties: { fill: hex, stroke: '#111827' },
            };
        });
        const doc = extractGeoJsonPresentation({ type: 'FeatureCollection', features });
        expect(doc).not.toBeNull();
        expect(doc!.sourcePolicy).toBe('preserve');
        expect(Object.keys(doc!.sourceStyles || {})).toHaveLength(260);
    });

    it('returns null when GeoJSON carries no style attributes', () => {
        expect(parseFeatureSimplestyle({ name: 'plain' })).toBeNull();
        expect(extractGeoJsonPresentation({
            type: 'FeatureCollection',
            features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [0, 0] }, properties: { name: 'plain' } }],
        })).toBeNull();
    });

    it('embeds presentation in Cesium serializeShapes only when explicitly passed', () => {
        const shapes = [{
            type: 'polygon' as const,
            lonLats: [[0, 0], [1, 0], [1, 1]] as Array<[number, number]>,
            properties: { name: 'plot' },
            featureId: 'e1',
        }];
        const doc = createStyleDocument({ fillColor: '#ef4444', strokeColor: '#111827', fillOpacity: 0.7 });
        const styled = JSON.parse(serializeShapes(shapes, 'geojson', { id: 'l1', name: 'layer' }, {
            preserveFeatureIds: true,
            presentation: doc,
        })!.text);
        expect(styled[GEOJSON_PRESENTATION_KEY]).toBeTruthy();
        expect(styled.features[0].properties.fill).toBe('#ef4444');
        expect(extractGeoJsonPresentation(styled)).toEqual(doc);

        const plain = JSON.parse(serializeShapes(shapes, 'geojson', { id: 'l1', name: 'layer' })!.text);
        expect(plain[GEOJSON_PRESENTATION_KEY]).toBeUndefined();
        expect(plain.features[0].properties.fill).toBeUndefined();
    });
});
