import { File } from 'node:buffer';
import { describe, expect, it, vi } from 'vitest';
import * as C from '../../node_modules/cesium/Source/Cesium.js';
import { loadKML } from '../../src/domains/cesium/composables/dataImport/loaders/kmlLoader';

// The stacking parser needs browser XML APIs; retain the real KML intake/normalization path and
// inspect the actual Blob at the SDK boundary. Full KmlDataSource parsing is a browser check.
vi.mock('../../src/domains/cesium/composables/dataImport/loaders/utils', async (importActual) => ({
    ...await importActual<object>(), parseKmlPolygonStackingRanks: () => [],
}));

describe('Cesium KML source altitude fidelity', () => {
    it.each(['absolute', 'relativeToGround'])('passes %s altitude and extrusion unchanged to the SDK', async (altitudeMode) => {
        const text = `<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2"><Document>
            <Placemark><Polygon><extrude>1</extrude><altitudeMode>${altitudeMode}</altitudeMode>
            <outerBoundaryIs><LinearRing><coordinates>110,30,80 110.001,30,82 110.001,30.001,84 110,30,80</coordinates></LinearRing></outerBoundaryIs>
            </Polygon></Placemark><Placemark><Point><gx:altitudeMode>relativeToSeaFloor</gx:altitudeMode>
            <coordinates>110,30,95</coordinates></Point></Placemark></Document></kml>`;
        const source = new C.CustomDataSource();
        let sdkText = '';
        const load = vi.fn(async (blob: Blob) => { sdkText = await blob.text(); return source; });
        const records = { value: [] as unknown[] };
        await loadKML({ file: new File([text], 'source.kml') as unknown as globalThis.File,
            overrideCrs: 'EPSG:4326', getCesium: () => ({ ...C, KmlDataSource: { load } }),
            getViewer: () => ({ scene: { camera: {}, canvas: {} }, dataSources: { add: async (value: unknown) => value } }),
            message: { success: vi.fn() }, loadedDataSources: records, nextId: { current: 0 } });

        expect(sdkText).toContain(`<altitudeMode>${altitudeMode}</altitudeMode>`);
        expect(sdkText).toContain('<gx:altitudeMode>relativeToSeaFloor</gx:altitudeMode>');
        expect(sdkText).toContain('<extrude>1</extrude>');
        expect(sdkText).toContain('110.001,30.001,84');
        expect(load.mock.calls[0][1]).toMatchObject({ clampToGround: false });
        expect(records.value).toHaveLength(1);
    });
});
