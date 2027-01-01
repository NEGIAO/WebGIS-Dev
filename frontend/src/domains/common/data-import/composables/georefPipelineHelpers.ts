/**
 * useGeorefPipeline 纯辅助函数：本地布尔偏好读写、错误提取、启动与续跑 FormData 构造。
 * 保持 useGeorefPipeline.ts 精简且低于架构行数阈值。
 */
import type { GeorefPipelineStageId } from '@/api/georef';
import { buildVectorizeConfigPayload } from '@common/data-import/utils/georefVectorizeUtils';
import type { DownloadablePreset } from '@common/data-import/utils/basemapTemplate';
import type { GeorefAiGenerateController } from './useGeorefAiGenerate';
import type { GeorefSourceMode } from './useGeorefTiffSource';
import type { GeorefVectorizeController } from './useGeorefVectorize';

export function readStoredBool(key: string, fallback: boolean): boolean {
    try {
        if (typeof localStorage === 'undefined') return fallback;
        const raw = localStorage.getItem(key);
        if (raw === 'true') return true;
        if (raw === 'false') return false;
        return fallback;
    } catch {
        return fallback;
    }
}

export function writeStoredBool(key: string, value: boolean): void {
    try {
        if (typeof localStorage === 'undefined') return;
        localStorage.setItem(key, value ? 'true' : 'false');
    } catch {
        /* 隐私模式静默忽略 */
    }
}

export function resolvePipelineErrorMessage(error: unknown, fallback: string): string {
    const err = error as {
        message?: string;
        originalError?: { response?: { data?: { detail?: string | { message?: string }; message?: string } } };
    } | null;
    if (error instanceof Error && error.message && error.message.trim()) return error.message.trim();
    const rawDetail = err?.originalError?.response?.data?.detail;
    if (typeof rawDetail === 'string' && rawDetail.trim()) return rawDetail.trim();
    if (rawDetail && typeof rawDetail === 'object' && typeof rawDetail.message === 'string' && rawDetail.message.trim()) {
        return rawDetail.message.trim();
    }
    const rawMsg = err?.originalError?.response?.data?.message;
    if (typeof rawMsg === 'string' && rawMsg.trim()) return rawMsg.trim();
    return fallback;
}

export function isRetryablePollError(error: unknown): boolean {
    const err = error as { status?: number; originalError?: { response?: { status?: number } } } | null;
    const status = Number(err?.status ?? err?.originalError?.response?.status ?? 0);
    return status !== 401 && status !== 403 && status !== 404;
}

export function hasValidVectorizeSelection(vec: GeorefVectorizeController): boolean {
    const rawMode = vec.extractMode.value;
    return rawMode === 'parcel_instances'
        || rawMode === 'alpha'
        || (rawMode === 'rgb_direct' && vec.directRgbRules.value.some((r) => r.selected))
        || (rawMode === 'color_classes' && vec.swatchGroups.value.some((g) => g.selected));
}

export function buildVectorizeConfigJsonFromController(vec: GeorefVectorizeController): string {
    const cfg = buildVectorizeConfigPayload({
        mode: vec.extractMode.value,
        alphaThreshold: vec.alphaThreshold.value,
        alphaClassId: vec.alphaClassId.value,
        alphaClassCn: vec.alphaClassCn.value,
        swatchGroups: vec.swatchGroups.value,
        directRgbRules: vec.directRgbRules.value,
        parcelClassId: vec.parcelClassId.value,
        parcelClassCn: vec.parcelClassCn.value,
        parcelMinSaturation: vec.parcelMinSaturation.value,
        parcelFlatTol: vec.parcelFlatTol.value,
        parcelBorderMaxV: vec.parcelBorderMaxV.value,
        parcelBorderExpandPx: vec.parcelBorderExpandPx.value,
        colorTolerance: vec.colorTolerance.value,
        morphClean: vec.morphClean.value,
        smoothContour: vec.smoothContour.value,
        keepHoles: vec.keepHoles.value,
        seamless: vec.seamless.value,
        minAreaM2: vec.minAreaM2.value,
        simplifyPx: vec.simplifyPx.value,
        connectivity: vec.connectivity.value,
    });
    return JSON.stringify(cfg);
}

export function validateExtraBodyJson(raw: string): boolean {
    const trimmed = raw.trim();
    if (!trimmed) return true;
    try {
        const parsed = JSON.parse(trimmed);
        return Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed));
    } catch {
        return false;
    }
}

export function buildPipelineStartFormData(params: {
    sourceMode: GeorefSourceMode;
    localTifFile: File | null;
    localTifMaxEdge: number;
    tileTemplate: string;
    activePreset: DownloadablePreset | null;
    bbox: { minLon: number; minLat: number; maxLon: number; maxLat: number };
    maxEdge: number;
    aspectRatioId: string;
    outputBase: string;
    taskPreset: string;
    engineMode: 'platform' | 'custom';
    aiGenerate: GeorefAiGenerateController;
    autoVectorize: boolean;
    isExtractPreset: boolean;
    vectorize: GeorefVectorizeController;
    gridCols?: number;
    gridRows?: number;
    overlapRatio?: number;
    blendMode?: string;
}): FormData {
    const formData = new FormData();
    if (params.sourceMode === 'localTif') {
        if (!params.localTifFile) throw new Error('MISSING_LOCAL_TIF');
        formData.append('source_mode', 'geotiff');
        formData.append('geotiff_file', params.localTifFile, params.localTifFile.name);
        formData.append('max_edge', String(params.localTifMaxEdge));
    } else {
        const { minLon, minLat, maxLon, maxLat } = params.bbox;
        formData.append('source_mode', 'basemap');
        formData.append('tile_url_template', params.tileTemplate);
        formData.append('bbox', `${minLon},${minLat},${maxLon},${maxLat}`);
        formData.append('bbox_crs', 'EPSG:4326');
        formData.append('max_edge', String(Number(params.maxEdge)));
        if (typeof params.activePreset?.maxZoom === 'number') {
            formData.append('max_zoom', String(Math.floor(params.activePreset.maxZoom)));
        }
        if (params.activePreset?.label) {
            formData.append('basemap_name', params.activePreset.label);
        }
    }

    const ai = params.aiGenerate;
    formData.append('task_preset', params.taskPreset);
    formData.append('prompt', ai.promptDraft.value.trim());
    if (params.aspectRatioId) {
        formData.append('aspect_ratio', params.aspectRatioId);
    }
    if (params.outputBase) formData.append('output_name', params.outputBase);

    formData.append('ai_mode', params.engineMode);
    formData.append('protocol', params.engineMode === 'custom' ? ai.protocol.value : 'auto');
    if (ai.size.value.trim()) formData.append('size', ai.size.value.trim());
    if (params.engineMode === 'custom') {
        formData.append('api_url', ai.apiUrl.value.trim());
        formData.append('api_token', ai.apiToken.value.trim());
        if (ai.model.value.trim()) formData.append('model', ai.model.value.trim());
        if (ai.extraBodyText.value.trim()) formData.append('extra_body', ai.extraBodyText.value.trim());
    }

    formData.append('auto_vectorize', params.autoVectorize ? 'true' : 'false');
    if (params.gridCols && params.gridRows && params.gridCols * params.gridRows > 1) {
        formData.append('grid_cols', String(params.gridCols));
        formData.append('grid_rows', String(params.gridRows));
        formData.append('overlap_ratio', String(params.overlapRatio ?? 0.06));
        formData.append('blend_mode', String(params.blendMode || 'auto'));
    }
    // 仅在 Step 4 控制器配置非空有效类别时覆盖，否则交由后端按 task_preset 默认策略自动解析
    if (params.autoVectorize && params.isExtractPreset && hasValidVectorizeSelection(params.vectorize)) {
        formData.append('vectorize_config', buildVectorizeConfigJsonFromController(params.vectorize));
    }
    return formData;
}

export function buildPipelineResumeFormData(params: {
    fromStage: GeorefPipelineStageId;
    taskPreset: string;
    outputBase: string;
    engineMode: 'platform' | 'custom';
    aiGenerate: GeorefAiGenerateController;
    autoVectorize: boolean;
    isExtractPreset: boolean;
    vectorize: GeorefVectorizeController;
}): FormData {
    const formData = new FormData();
    formData.append('from_stage', params.fromStage);
    formData.append('task_preset', params.taskPreset);
    if (params.outputBase) formData.append('output_name', params.outputBase);
    formData.append('auto_vectorize', params.fromStage === 'vectorize' || params.autoVectorize ? 'true' : 'false');

    if (params.fromStage === 'generate') {
        const ai = params.aiGenerate;
        formData.append('ai_mode', params.engineMode);
        if (ai.promptDraft.value.trim()) formData.append('prompt', ai.promptDraft.value.trim());
        formData.append('protocol', params.engineMode === 'custom' ? ai.protocol.value : 'auto');
        if (ai.size.value.trim()) formData.append('size', ai.size.value.trim());
        if (params.engineMode === 'custom') {
            formData.append('api_url', ai.apiUrl.value.trim());
            formData.append('api_token', ai.apiToken.value.trim());
            if (ai.model.value.trim()) formData.append('model', ai.model.value.trim());
            if (ai.extraBodyText.value.trim()) formData.append('extra_body', ai.extraBodyText.value.trim());
        }
    }
    if ((params.fromStage === 'vectorize' || params.autoVectorize) && params.isExtractPreset && hasValidVectorizeSelection(params.vectorize)) {
        formData.append('vectorize_config', buildVectorizeConfigJsonFromController(params.vectorize));
    }
    return formData;
}
