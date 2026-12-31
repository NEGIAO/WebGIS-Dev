/**
 * AI 影像地理重建 Skill 纯辅助函数（与 georefSkillExecutor.ts 解耦，保持单文件健康体量）。
 */
import type { GeorefPipelineSnapshot } from '@/api/georef';
import type { GeorefBlendMode } from '@/api/georefGrid';
import type { DownloadablePreset } from '@common/data-import/utils/basemapTemplate';
import { getAspectRatioValue, type GeorefAspectRatioId } from '@common/data-import/utils/georefAspectRatio';

export const CUSTOM_AI_STORAGE_KEY = 'webgis.georef.customAiConfig';
const MAX_EDGE_CHOICES = new Set([512, 1024, 1536, 2048]);
const ASPECT_RATIO_CHOICES = new Set<GeorefAspectRatioId>(['1:1', '4:3', '3:4', '16:9', '9:16', 'free']);
const BLEND_MODE_CHOICES = new Set<GeorefBlendMode>(['auto', 'feather', 'center_crop']);

const PREFERRED_IMAGERY_IDS = [
    'google_Backend_Proxy_preset',
    'imagery_gac_preset',
    'imagery_tianditu_preset',
    'arcgis_imagery_preset',
    'imagery_amap_wgs_preset',
];

export interface CustomAiLocalConfig {
    apiUrl: string;
    apiToken: string;
    model: string;
    protocol: string;
    size: string;
    extraBodyText: string;
}

export function readLocalCustomAiConfig(): CustomAiLocalConfig | null {
    try {
        if (typeof localStorage === 'undefined') return null;
        const raw = localStorage.getItem(CUSTOM_AI_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const apiUrl = String(parsed?.apiUrl || '').trim();
        const apiToken = String(parsed?.apiToken || '').trim();
        if (!apiUrl || !apiToken) return null;
        return {
            apiUrl,
            apiToken,
            model: String(parsed?.model || '').trim(),
            protocol: String(parsed?.protocol || 'auto').trim() || 'auto',
            size: String(parsed?.size || '').trim(),
            extraBodyText: String(parsed?.extraBodyText || '').trim(),
        };
    } catch {
        return null;
    }
}

export function normalizeBbox(raw: unknown): [number, number, number, number] | null {
    if (!Array.isArray(raw) || raw.length !== 4) return null;
    const nums = raw.map((v) => Number(v));
    if (nums.some((n) => !Number.isFinite(n))) return null;
    const minLon = Math.min(nums[0], nums[2]);
    const maxLon = Math.max(nums[0], nums[2]);
    const minLat = Math.min(nums[1], nums[3]);
    const maxLat = Math.max(nums[1], nums[3]);
    if (minLon < -180 || maxLon > 180 || minLat < -90 || maxLat > 90 || maxLon <= minLon || maxLat <= minLat) {
        return null;
    }
    return [minLon, minLat, maxLon, maxLat];
}

export function cropCenteredBbox(
    viewport: { minLon: number; minLat: number; maxLon: number; maxLat: number },
    aspectRatioId: GeorefAspectRatioId,
): [number, number, number, number] {
    const cLon = (viewport.minLon + viewport.maxLon) / 2;
    const cLat = (viewport.minLat + viewport.maxLat) / 2;
    const cosLat = Math.max(0.1, Math.cos((cLat * Math.PI) / 180));
    const fullW = (viewport.maxLon - viewport.minLon) * cosLat * 0.68;
    const fullH = (viewport.maxLat - viewport.minLat) * 0.68;
    const ratio = getAspectRatioValue(aspectRatioId);
    let w = fullW;
    let h = fullH;
    if (ratio && Number.isFinite(ratio) && ratio > 0) {
        if (w / h > ratio) w = h * ratio;
        else h = w / ratio;
    }
    const halfLon = (w / cosLat) / 2;
    const halfLat = h / 2;
    return [
        Math.max(-180, Number((cLon - halfLon).toFixed(6))),
        Math.max(-90, Number((cLat - halfLat).toFixed(6))),
        Math.min(180, Number((cLon + halfLon).toFixed(6))),
        Math.min(90, Number((cLat + halfLat).toFixed(6))),
    ];
}

export function normalizeMaxEdge(raw: unknown): 512 | 1024 | 1536 | 2048 {
    const n = Number(raw);
    return (MAX_EDGE_CHOICES.has(n) ? n : 1024) as 512 | 1024 | 1536 | 2048;
}

export function normalizeAspectRatio(raw: unknown): GeorefAspectRatioId {
    const id = String(raw || '1:1').trim() as GeorefAspectRatioId;
    return ASPECT_RATIO_CHOICES.has(id) ? id : '1:1';
}

export function normalizeGridOptions(params: Record<string, any>): {
    gridCols: number;
    gridRows: number;
    overlapRatio: number;
    blendMode: GeorefBlendMode;
    isTiled: boolean;
} {
    const gridCols = Math.max(1, Math.min(4, Math.floor(Number(params.gridCols) || 1)));
    const gridRows = Math.max(1, Math.min(4, Math.floor(Number(params.gridRows) || 1)));
    const rawOv = Number(params.overlapRatio);
    const overlapRatio = Number.isFinite(rawOv) ? Math.max(0, Math.min(0.2, rawOv)) : 0.06;
    const rawBlend = String(params.blendMode || 'auto').trim() as GeorefBlendMode;
    const blendMode = BLEND_MODE_CHOICES.has(rawBlend) ? rawBlend : 'auto';
    return { gridCols, gridRows, overlapRatio, blendMode, isTiled: gridCols * gridRows > 1 };
}

function isImageryLikePreset(preset: DownloadablePreset): boolean {
    return /imagery|satellite|google|arcgis_imagery|影像|卫星/i.test(`${preset.id} ${preset.label}`);
}

export function pickImageryPreset(
    requestedId: string | undefined,
    currentBasemapId: string | undefined,
    presets: DownloadablePreset[],
): DownloadablePreset | null {
    const usable = presets.filter((p) => !p.isCustom && Boolean(p.template));
    if (!usable.length) return null;
    if (requestedId) {
        const hit = usable.find((p) => p.id === requestedId);
        if (hit) return hit;
    }
    if (currentBasemapId) {
        const cur = usable.find((p) => p.id === currentBasemapId);
        if (cur && isImageryLikePreset(cur)) return cur;
    }
    for (const id of PREFERRED_IMAGERY_IDS) {
        const hit = usable.find((p) => p.id === id);
        if (hit) return hit;
    }
    return usable.find(isImageryLikePreset) || usable[0] || null;
}

export function delayMs(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(Object.assign(new Error('Cancelled'), { name: 'AbortError' }));
            return;
        }
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            reject(Object.assign(new Error('Cancelled'), { name: 'AbortError' }));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

export function extractStageTimings(snap: GeorefPipelineSnapshot): Record<string, { status: string; elapsedMs: number; detail: string }> {
    const map: Record<string, { status: string; elapsedMs: number; detail: string }> = {};
    for (const s of snap.stages || []) {
        map[s.id] = { status: s.status, elapsedMs: s.elapsed_ms, detail: s.detail };
    }
    return map;
}

export function extractErrorMsg(error: unknown, fallback: string): string {
    const err = error as {
        message?: string;
        originalError?: { response?: { data?: { detail?: string | { message?: string }; message?: string } } };
    } | null;
    const rawDetail = err?.originalError?.response?.data?.detail;
    if (typeof rawDetail === 'string' && rawDetail.trim()) return rawDetail.trim();
    if (rawDetail && typeof rawDetail === 'object' && typeof rawDetail.message === 'string' && rawDetail.message.trim()) {
        return rawDetail.message.trim();
    }
    return err instanceof Error && err.message ? err.message : fallback;
}
