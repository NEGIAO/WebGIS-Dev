import { File } from 'node:buffer';
import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { useGisLoader } from '../../src/domains/common/data-import/useGisLoader';
import { dispatchGisData } from '../../src/domains/common/data-import/dataDispatcher';
import {
    createThreeDOnlyError,
    describe3DModelHint,
    describeTilesetHint,
    is3DModelExtension,
    isGeorefTilesetRootJson,
    isTilesetRootJson,
    THREE_D_ONLY_ERROR_CODE,
} from '../../src/domains/common/data-import/threeDOnlyData';

const georefTileset = {
    asset: { version: '1.1', extras: { georef: { version: 1, source: 'georef' } } },
    geometricError: 16,
    root: { boundingVolume: { region: [0, 0, 0.001, 0.001, 0, 10] }, geometricError: 0, refine: 'ADD' },
};
const plainTileset = {
    asset: { version: '1.0' },
    geometricError: 16,
    root: { boundingVolume: { box: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] }, geometricError: 0, refine: 'ADD' },
};

async function buildZip(entries: Record<string, string | Uint8Array>, type: 'uint8array' | 'arraybuffer' = 'uint8array') {
    const zip = new JSZip();
    for (const [path, content] of Object.entries(entries)) zip.file(path, content);
    return zip.generateAsync({ type });
}

describe('three-dimensional only import hints', () => {
    it('classifies 3D Tiles roots and georef restore packages', () => {
        expect(isTilesetRootJson(georefTileset)).toBe(true);
        expect(isGeorefTilesetRootJson(georefTileset)).toBe(true);
        expect(isGeorefTilesetRootJson(plainTileset)).toBe(false);
        expect(isTilesetRootJson({ type: 'FeatureCollection', features: [] })).toBe(false);
        expect(describeTilesetHint(georefTileset)).toMatchObject({ kind: 'georef-tileset' });
        expect(describeTilesetHint(georefTileset)?.message).toContain('坐标重建');
        expect(describeTilesetHint(georefTileset)?.message).toContain('三维视图');
        expect(describeTilesetHint(plainTileset)?.message).toContain('3D Tiles');
        expect(describeTilesetHint({ type: 'FeatureCollection', features: [] })).toBeNull();
        expect(describeTilesetHint(null, 'pkg/tileset.json')?.kind).toBe('3dtiles');
        expect(is3DModelExtension('glb')).toBe(true);
        expect(is3DModelExtension('.gltf')).toBe(true);
        expect(is3DModelExtension('models/campus.glb')).toBe(true);
        expect(is3DModelExtension('geojson')).toBe(false);
        expect(describe3DModelHint().message).toContain('三维视图');
        const error = createThreeDOnlyError(describe3DModelHint());
        expect(error.code).toBe(THREE_D_ONLY_ERROR_CODE);
        expect(error.message).toContain('三维视图');
    });

    it('explains georef 3D Tiles ZIP dropped in 2D instead of parsing tileset.json as GeoJSON', async () => {
        const bytes = await buildZip({
            'tileset.json': JSON.stringify(georefTileset),
            'model.glb': new Uint8Array([0x67, 0x6c, 0x54, 0x46]),
        });
        const result = await useGisLoader().dispatch({
            resources: [new File([bytes], 'campus_restored_3dtiles.zip')],
        });
        expect(result.packets).toHaveLength(0);
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0]).toMatchObject({ code: THREE_D_ONLY_ERROR_CODE });
        expect(result.errors[0].message).toContain('坐标重建');
        expect(result.errors[0].message).toContain('三维视图');
        expect(result.errors[0].message).not.toContain('Unsupported GeoJSON');
    });

    it('explains plain 3D Tiles and standalone glb/gltf imports in 2D', async () => {
        const tilesetResult = await useGisLoader().dispatch({
            resources: [new File([JSON.stringify(plainTileset)], 'tileset.json')],
        });
        expect(tilesetResult.errors[0].message).toContain('3D Tiles');
        expect(tilesetResult.errors[0].message).toContain('三维视图');

        const modelResult = await useGisLoader().dispatch({
            resources: [new File([new Uint8Array([0x67, 0x6c, 0x54, 0x46])], 'campus.glb')],
        });
        expect(modelResult.errors).toHaveLength(1);
        expect(modelResult.errors[0]).toMatchObject({ code: THREE_D_ONLY_ERROR_CODE });
        expect(modelResult.errors[0].message).toContain('三维模型');
        expect(modelResult.errors[0].message).toContain('三维视图');

        const zippedModel = await buildZip({ 'campus.glb': new Uint8Array([1, 2, 3]) });
        await expect(useGisLoader().dispatch({
            resources: [new File([zippedModel], 'model_only.zip')],
        })).rejects.toMatchObject({ code: THREE_D_ONLY_ERROR_CODE, message: expect.stringContaining('三维模型') });
    });

    it('guards direct dispatcher calls and archive packets with the same 3D hint', async () => {
        await expect(dispatchGisData({
            content: JSON.stringify(georefTileset),
            type: 'json',
            name: 'tileset.json',
        })).rejects.toMatchObject({ code: THREE_D_ONLY_ERROR_CODE, message: expect.stringContaining('三维视图') });

        const zipBuffer = await buildZip({
            'tileset.json': JSON.stringify(georefTileset),
            'model.glb': new Uint8Array([1, 2, 3]),
        }, 'arraybuffer');
        await expect(dispatchGisData({
            content: zipBuffer,
            type: 'zip',
            name: 'campus_restored_3dtiles.zip',
        })).rejects.toThrow(/三维视图/);
    });
});
