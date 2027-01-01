/**
 * 大范围分幅网格前端纯工具：预设常量、manifest ZIP 解包、文件名槽位匹配预览。
 */
import type {
    GeorefBlendMode,
    GeorefGridManifest,
    GeorefGridPresetId,
} from '@/api/georefGrid';

export interface GeorefGridPresetDef {
    id: GeorefGridPresetId;
    cols: number;
    rows: number;
    count: number;
    labelKey: string;
}

export const GEOREF_GRID_PRESETS: readonly GeorefGridPresetDef[] = Object.freeze([
    { id: '1x1', cols: 1, rows: 1, count: 1, labelKey: 'georef.gridPreset1x1' },
    { id: '2x2', cols: 2, rows: 2, count: 4, labelKey: 'georef.gridPreset2x2' },
    { id: '3x3', cols: 3, rows: 3, count: 9, labelKey: 'georef.gridPreset3x3' },
    { id: '4x4', cols: 4, rows: 4, count: 16, labelKey: 'georef.gridPreset4x4' },
]);

export const GEOREF_OVERLAP_PRESETS: ReadonlyArray<{ value: number; label: string }> = Object.freeze([
    { value: 0, label: '0%' },
    { value: 0.06, label: '6%' },
    { value: 0.1, label: '10%' },
]);

export const GEOREF_BLEND_MODE_DEFS: ReadonlyArray<{ value: GeorefBlendMode; labelKey: string }> = Object.freeze([
    { value: 'auto', labelKey: 'georef.blendModeAuto' },
    { value: 'feather', labelKey: 'georef.blendModeFeather' },
    { value: 'center_crop', labelKey: 'georef.blendModeCenterCrop' },
]);

const TILE_RC_RE = /(?:^|[_\-\s/])r(\d{1,2})[_-]?c(\d{1,2})(?:[_\-\s./]|$)/i;

export function getGridPresetId(cols: number, rows: number): GeorefGridPresetId {
    if (cols === 2 && rows === 2) return '2x2';
    if (cols === 3 && rows === 3) return '3x3';
    if (cols === 4 && rows === 4) return '4x4';
    return '1x1';
}

/** 从步骤 1 导出的分幅 ZIP 包中提取并校验 `manifest.georef-grid.json`。 */
export async function extractGridManifestFromZip(file: File | Blob): Promise<GeorefGridManifest | null> {
    try {
        const { default: JSZip } = await import('jszip');
        const zip = await JSZip.loadAsync(await file.arrayBuffer());
        const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
        const hit = names.find((n) => /manifest\.georef-grid\.json$/i.test(n))
            || names.find((n) => /manifest.*\.json$/i.test(n));
        if (!hit) return null;
        const parsed = JSON.parse(await zip.files[hit].async('string')) as GeorefGridManifest;
        if (parsed?.version !== 1 || !Array.isArray(parsed.tiles) || !parsed.parent_metadata) {
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
}

/** 解析独立的 `manifest.georef-grid.json` 文本。 */
export async function parseGridManifestFile(file: File): Promise<GeorefGridManifest | null> {
    if (/\.zip$/i.test(file.name)) return extractGridManifestFromZip(file);
    try {
        const parsed = JSON.parse(await file.text()) as GeorefGridManifest;
        if (parsed?.version !== 1 || !Array.isArray(parsed.tiles) || !parsed.parent_metadata) {
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
}

export interface GridFileMatchResult {
    matchedCount: number;
    totalCount: number;
    missingIds: string[];
    slots: Array<{
        tileId: string;
        row: number;
        col: number;
        matchedFilename: string;
    }>;
}

/** 前端即时预览上传文件与分幅 manifest 槽位的匹配情况（与后端正则/stem 策略一致）。 */
export function matchFilesToGridManifest(
    files: File[],
    manifest: GeorefGridManifest | null,
): GridFileMatchResult {
    if (!manifest || !manifest.tiles.length) {
        return { matchedCount: 0, totalCount: 0, missingIds: [], slots: [] };
    }
    const byRc = new Map<string, string>();
    const assigned = new Map<string, string>();
    const usedIdx = new Set<number>();

    for (const tile of manifest.tiles) {
        byRc.set(`${tile.row}_${tile.col}`, tile.tile_id);
    }

    // 1. rXX_cYY 编号匹配
    files.forEach((file, idx) => {
        const m = file.name.match(TILE_RC_RE);
        if (!m) return;
        const tid = byRc.get(`${Number(m[1])}_${Number(m[2])}`);
        if (tid && !assigned.has(tid)) {
            assigned.set(tid, file.name);
            usedIdx.add(idx);
        }
    });

    // 2. stem 精确/子串匹配
    files.forEach((file, idx) => {
        if (usedIdx.has(idx)) return;
        const base = file.name.replace(/\.[^.]+$/, '').toLowerCase();
        for (const tile of manifest.tiles) {
            if (assigned.has(tile.tile_id)) continue;
            const s = tile.stem.toLowerCase();
            if (base === s || base.startsWith(s) || base.includes(s)) {
                assigned.set(tile.tile_id, file.name);
                usedIdx.add(idx);
                break;
            }
        }
    });

    const slots = manifest.tiles.map((tile) => ({
        tileId: tile.tile_id,
        row: tile.row,
        col: tile.col,
        matchedFilename: assigned.get(tile.tile_id) || '',
    }));
    const missingIds = slots.filter((s) => !s.matchedFilename).map((s) => s.tileId);
    return {
        matchedCount: slots.length - missingIds.length,
        totalCount: slots.length,
        missingIds,
        slots,
    };
}
