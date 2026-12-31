import { File } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ownImportBlob = vi.hoisted(() => vi.fn((_viewer: any, url: string) => url));
const applyTilesetMaterial = vi.hoisted(() => vi.fn());
const fitTilesetToTerrain = vi.hoisted(() => vi.fn(async () => ({
    terrainElevation: 0,
    tilesetGeo: null,
    currentBaseHeight: 0,
    baseSamples: [],
    fitResidual: null,
})));
const flyToEntity = vi.hoisted(() => vi.fn());

vi.mock('../../src/domains/cesium/composables/dataImport/cesiumImportResources', () => ({
    ownImportBlob,
    importContext: () => undefined,
    importSignal: () => undefined,
    createCesiumImportResources: vi.fn(),
}));

vi.mock('../../src/domains/cesium/composables/dataImport/loaders/tileset/tilesetTerrainFit', () => ({
    fitTilesetToTerrain,
    refitTilesetToTerrain: vi.fn(),
    isGeoreferencedTileset: (rootJson: any) => {
        const georef = rootJson?.asset?.extras?.georef;
        return !!georef && typeof georef === 'object';
    },
}));

vi.mock('../../src/domains/cesium/composables/dataImport/loaders/tileset/tilesetMaterial', () => ({
    DEFAULT_GEOREF_TILESET_BRIGHTNESS: 1,
    MATERIAL_MODES: { none: '原始材质', baimo: '白膜贴图' },
    applyTilesetMaterial,
    applyTilesetBrightness: vi.fn(),
    disposeTilesetMaterial: vi.fn(),
    reapplyTilesetMaterial: vi.fn(),
    syncTilesetTerrainConformShader: vi.fn(),
}));

vi.mock('../../src/domains/cesium/composables/dataImport/loaders/tileset/tilesetSampleLoaders', () => ({
    loadSampleTileset: vi.fn(),
    loadSampleBaimoTileset: vi.fn(),
    loadSampleIonTileset: vi.fn(),
    loadSampleI3sTileset: vi.fn(),
    loadSampleDiscreteLODTileset: vi.fn(),
}));

vi.mock('../../src/domains/cesium/composables/dataImport/loaders/utils', () => ({
    flyToEntity,
}));

import {
    loadTilesetFromFileMap,
    loadTilesetFromZip,
    loadTilesetJSON,
} from '../../src/domains/cesium/composables/dataImport/loaders/tilesetLoader';

function makeOptions() {
    const tileset = { id: 'tileset-entity' };
    const fromUrl = vi.fn(async () => tileset);
    const viewer = { scene: { primitives: { add: vi.fn() } } };
    const message = { success: vi.fn(), warning: vi.fn(), error: vi.fn() };
    const loadedDataSources = { value: [] as any[] };
    return {
        tileset,
        fromUrl,
        viewer,
        message,
        loadedDataSources,
        base: {
            getCesium: () => ({ Cesium3DTileset: { fromUrl } }),
            getViewer: () => viewer,
            message,
            loadedDataSources,
            nextId: { current: 0 },
        },
    };
}

const createdBlobs = new Map<string, Blob>();
let urlSeq = 0;

beforeEach(() => {
    createdBlobs.clear();
    urlSeq = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
        const url = `blob:georef-test-${++urlSeq}`;
        createdBlobs.set(url, blob as Blob);
        return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    ownImportBlob.mockClear();
    applyTilesetMaterial.mockClear();
    fitTilesetToTerrain.mockClear();
    flyToEntity.mockClear();
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe('Georef 3D Tiles local ZIP import', () => {
    it('rewrites model.glb content.uri to a blob URL and keeps original material', async () => {
        const state = makeOptions();
        const modelBytes = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00]);
        const tileset = {
            asset: { version: '1.1', extras: { georef: { scale_mode: 'metric_enu' } } },
            root: { content: { uri: 'model.glb' }, refine: 'ADD', geometricError: 0 },
        };

        const { default: JSZip } = await import('jszip');
        const zip = new JSZip();
        zip.file('tileset.json', JSON.stringify(tileset));
        zip.file('model.glb', modelBytes);
        const zipFile = new File(
            [await zip.generateAsync({ type: 'uint8array' })],
            'building_3dtiles.zip',
        ) as unknown as globalThis.File;

        const record = await loadTilesetFromZip({ ...state.base, zipFile });

        expect(state.fromUrl).toHaveBeenCalledTimes(1);
        const requestUrl = state.fromUrl.mock.calls[0][0] as string;
        const rewritten = JSON.parse(await createdBlobs.get(requestUrl)!.text());
        const glbUrl = rewritten.root.content.uri;
        expect(glbUrl).toMatch(/^blob:/);
        expect(createdBlobs.has(glbUrl)).toBe(true);
        expect(new Uint8Array(await createdBlobs.get(glbUrl)!.arrayBuffer())).toEqual(modelBytes);

        expect(applyTilesetMaterial).not.toHaveBeenCalled();
        expect(record.materialMode).toBe('none');
        expect(record.georeferenced).toBe(true);
        expect(state.loadedDataSources.value).toEqual([record]);
    });

    it('marks georef tileset.json loaded from a local path as georeferenced and keeps its material', async () => {
        const state = makeOptions();
        const tilesetJson = {
            asset: { version: '1.1', extras: { georef: { scale_mode: 'metric_enu', altitude_m: 12 } } },
            root: { content: { uri: 'model.glb' }, refine: 'ADD', geometricError: 0 },
        };
        const localFile = Object.assign(new File([JSON.stringify(tilesetJson)], 'tileset.json'), {
            path: 'C:\\data\\campus\\tileset.json',
        });

        const record = await loadTilesetJSON({ ...state.base, file: localFile as any });

        expect(state.fromUrl).toHaveBeenCalledTimes(1);
        expect(applyTilesetMaterial).not.toHaveBeenCalled();
        expect(record.materialMode).toBe('none');
        expect(record.georeferenced).toBe(true);
    });

    it('still applies gradient material to ordinary tilesets without georef extras', async () => {
        const state = makeOptions();
        const fileMap: Record<string, Blob> = {
            'tileset.json': new Blob([JSON.stringify({
                asset: { version: '1.1' },
                root: { content: { uri: 'tile.glb' } },
            })]),
            'tile.glb': new Blob([new Uint8Array([1, 2, 3])]),
        };

        const ordinary = await loadTilesetFromFileMap({
            ...state.base,
            fileMap,
            sourceName: 'ordinary.zip',
        });
        expect(applyTilesetMaterial).toHaveBeenCalledWith(state.tileset, 'gradient', expect.anything());
        expect(ordinary.materialMode).toBe('gradient');
        expect(ordinary.georeferenced).toBe(false);
    });
});
