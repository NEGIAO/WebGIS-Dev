import { describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import type { GeorefGridManifest } from '@/api/georefGrid';
import {
    extractGridManifestFromZip,
    getGridPresetId,
    matchFilesToGridManifest,
} from '@common/data-import/utils/georefGridUtils';
import { buildPipelineStartFormData } from '@common/data-import/composables/georefPipelineHelpers';
import { GEOREF_SKILL_TOOLS, GEOREF_SKILL_TRIGGERS } from '@common/chat/skills/georefSkill';
import { normalizeGridOptions } from '@common/chat/skills/georefSkillHelpers';

function makeManifest(cols = 2, rows = 2): GeorefGridManifest {
    const tiles = [];
    for (let r = 1; r <= rows; r += 1) {
        for (let c = 1; c <= cols; c += 1) {
            const id = `r0${r}_c0${c}`;
            tiles.push({
                tile_id: id,
                row: r,
                col: c,
                stem: `scene_${id}`,
                image_filename: `scene_${id}.png`,
                metadata_filename: `scene_${id}.georef.json`,
                core_extent: [0, 0, 100, 100] as [number, number, number, number],
                metadata: {
                    version: 1, crs: 'EPSG:3857', crs_wkt: '', x0: 0, y0: 100,
                    width_m: 100, height_m: 100, out_w: 512, out_h: 512,
                    bbox_4326: [], basemap_name: 'scene', exported_at: '',
                },
            });
        }
    }
    return {
        version: 1, grid_cols: cols, grid_rows: rows, overlap_ratio: 0.06,
        parent_metadata: tiles[0].metadata, mosaic_w: 1024, mosaic_h: 1024, tiles,
    };
}

describe('georefGridUtils', () => {
    it('maps grid dimensions to preset ids', () => {
        expect(getGridPresetId(1, 1)).toBe('1x1');
        expect(getGridPresetId(2, 2)).toBe('2x2');
        expect(getGridPresetId(3, 3)).toBe('3x3');
        expect(getGridPresetId(4, 4)).toBe('4x4');
    });

    it('matches renamed files via rXX_cYY regex and stem fallback and flags missing slots', () => {
        const manifest = makeManifest(2, 2);
        const files = [
            new File(['a'], 'output_R01_C01_enhanced.png', { type: 'image/png' }),
            new File(['b'], 'gpt-scene_r01_c02-v2.png', { type: 'image/png' }),
            new File(['c'], 'r2c1.webp', { type: 'image/webp' }),
        ];
        const res = matchFilesToGridManifest(files, manifest);
        expect(res.matchedCount).toBe(3);
        expect(res.totalCount).toBe(4);
        expect(res.missingIds).toEqual(['r02_c02']);
    });

    it('extracts manifest.georef-grid.json from exported zip blob', async () => {
        const manifest = makeManifest(2, 2);
        const zip = new JSZip();
        zip.file('manifest.georef-grid.json', JSON.stringify(manifest));
        zip.file('tiles/scene_r01_c01.png', new Uint8Array([1, 2, 3]));
        const blob = await zip.generateAsync({ type: 'blob' });
        const parsed = await extractGridManifestFromZip(blob);
        expect(parsed?.grid_cols).toBe(2);
        expect(parsed?.tiles).toHaveLength(4);
    });
});

describe('pipeline & agent skill grid options', () => {
    it('appends grid fields to buildPipelineStartFormData when tiled', () => {
        const fd = buildPipelineStartFormData({
            sourceMode: 'basemap',
            localTifFile: null,
            localTifMaxEdge: 2048,
            tileTemplate: 'https://tiles.example.com/{z}/{x}/{y}.png',
            activePreset: { id: 'g', label: 'Google', template: 'https://tiles.example.com/{z}/{x}/{y}.png', maxZoom: 20 } as any,
            bbox: { minLon: 113.9, minLat: 34.8, maxLon: 113.94, maxLat: 34.84 },
            maxEdge: 1024,
            aspectRatioId: '1:1',
            outputBase: 'demo',
            taskPreset: 'superResolution',
            engineMode: 'platform',
            aiGenerate: {
                promptDraft: { value: 'enhance' }, protocol: { value: 'auto' }, size: { value: '' },
                apiUrl: { value: '' }, apiToken: { value: '' }, model: { value: '' }, extraBodyText: { value: '' },
            } as any,
            autoVectorize: false,
            isExtractPreset: false,
            vectorize: { extractMode: { value: 'rgb_direct' }, directRgbRules: { value: [] }, swatchGroups: { value: [] } } as any,
            gridCols: 4,
            gridRows: 4,
            overlapRatio: 0.1,
            blendMode: 'feather',
        });
        expect(fd.get('grid_cols')).toBe('4');
        expect(fd.get('grid_rows')).toBe('4');
        expect(fd.get('overlap_ratio')).toBe('0.1');
        expect(fd.get('blend_mode')).toBe('feather');
    });

    it('exposes grid schema fields and triggers in georefSkill', () => {
        expect(GEOREF_SKILL_TRIGGERS).toContain('分幅');
        expect(GEOREF_SKILL_TRIGGERS).toContain('四宫格');
        const runTool = GEOREF_SKILL_TOOLS.find((t) => t.function.name === 'run_georef_pipeline');
        expect(runTool?.function.parameters.properties).toHaveProperty('gridCols');
        expect(runTool?.function.parameters.properties).toHaveProperty('blendMode');
        expect(normalizeGridOptions({ gridCols: 9, gridRows: 2, overlapRatio: 0.5, blendMode: 'invalid' })).toEqual({
            gridCols: 4, gridRows: 2, overlapRatio: 0.2, blendMode: 'auto', isTiled: true,
        });
        vi.restoreAllMocks();
    });
});
