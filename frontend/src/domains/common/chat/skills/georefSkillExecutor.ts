/**
 * AI 影像地理重建 Skill 运行时执行器（100% 前端执行，严守 HF Space 合规红线）。
 *
 * 复用现有 REST 接口与场景导入管线：
 * - 底图模板解析：`loadRuntimeMapTokens` + `createLayerConfigs` + `listDownloadablePresets`
 * - 提示词标准化：`buildGeorefPromptText`
 * - 流水线执行与续跑：`/api/georef/pipeline/{start,status,resume}`
 * - 地图与 TOC 登记：`importIntoActiveScene`（GeoTIFF 保留原始 File 以便随时导出 `.tif`）
 */
import {
    apiGeorefAiConfig,
    apiGeorefDownloadStaged,
    apiGeorefDownloadStagedSourceImage,
    apiGeorefDownloadStagedVector,
    apiGeorefEstimate,
    apiGeorefPipelineCancel,
    apiGeorefPipelineResume,
    apiGeorefPipelineStart,
    apiGeorefPipelineStatus,
    type GeorefEstimateResult,
    type GeorefPipelineSnapshot,
    type GeorefPipelineStageId,
} from '@/api/georef';
import { setCachedQuotaSnapshot } from '@/api/quotaNotice';
import { createLayerConfigs } from '@/constants';
import { loadRuntimeMapTokens } from '@common/services/runtimeMapTokens';
import {
    listDownloadablePresets,
    type DownloadablePreset,
} from '@common/data-import/utils/basemapTemplate';
import { importIntoActiveScene } from '@common/data-import/importIntake';
import {
    getAspectRatioValue,
    type GeorefAspectRatioId,
} from '@common/data-import/utils/georefAspectRatio';
import { isRetryablePollError } from '@common/data-import/composables/georefPipelineHelpers';
import {
    ONE_CLICK_PROMPT_PRESETS,
    isAutoVectorizePromptPreset,
    resolveGeorefPromptPreset,
    type GeorefPromptPresetId,
} from '@common/data-import/utils/georefPromptPresets';
import { buildGeorefPromptText } from '@common/data-import/utils/georefPromptBuilder';
import {
    buildVectorizedPresentation,
    buildVectorizedPresentationFromGeoJsonText,
} from '@common/data-import/utils/georefVectorizeUtils';
import {
    latestPipelineSnapshotRef,
    readActivePipelineJob,
    saveActivePipelineJob,
} from '@common/data-import/utils/georefPipelineSession';
import { isGeorefAbortError, safeFileName } from '@common/data-import/utils/georefTransfer';
import { triggerBrowserDownload } from '@common/utils/browserDownload';

const CUSTOM_AI_STORAGE_KEY = 'webgis.georef.customAiConfig';
const POLL_INTERVAL_MS = 1200;
const POLL_BACKOFF_BASE_MS = 1500;
const MAX_TRANSIENT_POLL_ERRORS = 10;
const MAX_EDGE_CHOICES = new Set([512, 1024, 1536, 2048]);
const ASPECT_RATIO_CHOICES = new Set<GeorefAspectRatioId>(['1:1', '4:3', '3:4', '16:9', '9:16', 'free']);

const PREFERRED_IMAGERY_IDS = [
    'google_Backend_Proxy_preset',
    'imagery_gac_preset',
    'imagery_tianditu_preset',
    'arcgis_imagery_preset',
    'imagery_amap_wgs_preset',
];

export interface GeorefSkillExecContext {
    signal?: AbortSignal;
    onProgress?: (message: string) => void;
}

export interface GeorefSkillToolsDeps {
    commandBus?: { execute: (command: string, params?: Record<string, any>) => Promise<any>; getActiveView?: () => string };
    getMapContext?: () => any;
    getViewportExtent?: () => { minLon: number; minLat: number; maxLon: number; maxLat: number } | null;
    t: (key: string, params?: Record<string, any>) => string;
}

interface CustomAiLocalConfig {
    apiUrl: string;
    apiToken: string;
    model: string;
    protocol: string;
    size: string;
    extraBodyText: string;
}

function readLocalCustomAiConfig(): CustomAiLocalConfig | null {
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

function normalizeBbox(raw: unknown): [number, number, number, number] | null {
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

function cropCenteredBbox(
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

function normalizeMaxEdge(raw: unknown): 512 | 1024 | 1536 | 2048 {
    const n = Number(raw);
    return (MAX_EDGE_CHOICES.has(n) ? n : 1024) as 512 | 1024 | 1536 | 2048;
}

function normalizeAspectRatio(raw: unknown): GeorefAspectRatioId {
    const id = String(raw || '1:1').trim() as GeorefAspectRatioId;
    return ASPECT_RATIO_CHOICES.has(id) ? id : '1:1';
}

function isImageryLikePreset(preset: DownloadablePreset): boolean {
    return /imagery|satellite|google|arcgis_imagery|影像|卫星/i.test(`${preset.id} ${preset.label}`);
}

function pickImageryPreset(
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

function delayMs(ms: number, signal?: AbortSignal): Promise<void> {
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

function extractStageTimings(snap: GeorefPipelineSnapshot): Record<string, { status: string; elapsedMs: number; detail: string }> {
    const map: Record<string, { status: string; elapsedMs: number; detail: string }> = {};
    for (const s of snap.stages || []) {
        map[s.id] = { status: s.status, elapsedMs: s.elapsed_ms, detail: s.detail };
    }
    return map;
}

function extractErrorMsg(error: unknown, fallback: string): string {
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

export function createGeorefSkillTools(deps: GeorefSkillToolsDeps) {
    const loadPresets = async (): Promise<DownloadablePreset[]> => {
        const tokens: any = await loadRuntimeMapTokens().catch(() => ({}));
        const configs = createLayerConfigs(
            String(tokens?.tiandituTk || '').trim(),
            String(tokens?.ovitalTdtkey || '').trim(),
            '',
            String(tokens?.henuArcgisToken || '').trim(),
        );
        return listDownloadablePresets(new Map(configs.map((item: any) => [item.id, item])));
    };

    const resolveBbox = (rawBbox: unknown, aspectRatio: GeorefAspectRatioId): [number, number, number, number] | null => {
        const explicit = normalizeBbox(rawBbox);
        if (explicit) return explicit;
        const viewport = deps.getViewportExtent?.() || null;
        if (!viewport) return null;
        return cropCenteredBbox(viewport, aspectRatio);
    };

    const stageLabel = (stageId: string): string => {
        if (stageId === 'prepare') return '准备影像';
        if (stageId === 'generate') return 'AI 生图';
        if (stageId === 'restore') return '回注 GeoTIFF';
        return '矢量化';
    };

    const inspectGeorefPipeline = async (params: Record<string, any> = {}) => {
        const aspectRatio = normalizeAspectRatio(params.aspectRatio);
        const maxEdge = normalizeMaxEdge(params.maxEdge);
        const presets = await loadPresets();
        const ctx = deps.getMapContext?.() || null;
        const chosenBasemap = pickImageryPreset(params.basemapPresetId, ctx?.basemap?.id, presets);
        const bbox = resolveBbox(params.bbox, aspectRatio);
        const customCfg = readLocalCustomAiConfig();

        let platformConfig: Record<string, any> = { isConfigured: false, model: '', quotaCost: 10 };
        try {
            const resp = await apiGeorefAiConfig();
            const d = resp?.data;
            if (d) {
                platformConfig = {
                    isConfigured: Boolean(d.is_configured),
                    model: String(d.model || ''),
                    protocol: String(d.protocol || 'auto'),
                    apiHost: String(d.api_host || ''),
                    quotaCost: Number(d.quota_cost) > 0 ? Number(d.quota_cost) : 10,
                };
            }
        } catch {
            /* 容错：未就绪时如实返回 isConfigured=false */
        }

        let estimate: GeorefEstimateResult | null = null;
        let scaleAdvisory = '';
        if (bbox) {
            try {
                estimate = await apiGeorefEstimate(bbox, maxEdge, chosenBasemap?.maxZoom);
                if (estimate.ground_width_m > 15000 || estimate.ground_height_m > 15000) {
                    scaleAdvisory = `当前范围地面幅面约 ${Math.round(estimate.ground_width_m)}×${Math.round(estimate.ground_height_m)} m，偏大；地物提取建议先放大至 zoom 15–17（约 300–5000 m）。`;
                }
            } catch (err) {
                scaleAdvisory = `范围估算失败：${extractErrorMsg(err, '请缩小框选范围后重试')}`;
            }
        } else {
            scaleAdvisory = '未能获取当前视口范围，请先定位到目标区域或提供 bbox。';
        }

        let lastResumableJob: Record<string, any> | null = null;
        const saved = readActivePipelineJob();
        if (saved?.jobId) {
            try {
                const snap = await apiGeorefPipelineStatus(saved.jobId);
                latestPipelineSnapshotRef.value = snap;
                if (snap.resumable && snap.resume_from_stage) {
                    lastResumableJob = {
                        jobId: snap.job_id,
                        state: snap.state,
                        resumeFromStage: snap.resume_from_stage,
                        resumeExpiresInSec: snap.resume_expires_in_sec ?? 0,
                        error: snap.error || '',
                    };
                }
            } catch {
                /* 已过期忽略 */
            }
        }

        return {
            success: true,
            code: 'OK',
            message: `预检完成：平台生图 API ${platformConfig.isConfigured ? '已就绪' : '未配置'}，${estimate ? `预计 z${estimate.zoom} / ${estimate.out_w}×${estimate.out_h} px / ${Math.round(estimate.ground_width_m)}×${Math.round(estimate.ground_height_m)} m` : '未获取范围估算'}${scaleAdvisory ? `；${scaleAdvisory}` : ''}`,
            platformConfig,
            hasCustomConfig: Boolean(customCfg),
            bbox,
            aspectRatio,
            maxEdge,
            basemap: chosenBasemap ? { id: chosenBasemap.id, label: chosenBasemap.label, maxZoom: chosenBasemap.maxZoom ?? null } : null,
            estimate,
            scaleAdvisory: scaleAdvisory || undefined,
            presets: ONE_CLICK_PROMPT_PRESETS.map((p) => ({
                id: p.id,
                label: deps.t(p.labelKey),
                autoVectorizeDefault: isAutoVectorizePromptPreset(p.id),
            })),
            lastResumableJob,
        };
    };

    const deliverCompletedJob = async (
        snap: GeorefPipelineSnapshot,
        options: { autoLoadToMap: boolean; loadRasterToo: boolean; downloadFormats: Set<string>; outputName: string },
        execCtx?: GeorefSkillExecContext,
    ) => {
        const res = snap.result;
        if (!res?.staged?.raster_id) return { loadedLayers: [] as string[], downloaded: [] as string[] };
        const rasterId = res.staged.raster_id;
        const baseName = safeFileName(options.outputName || res.staged.filename.replace(/\.[^.]+$/, ''));
        const loadedLayers: string[] = [];
        const downloaded: string[] = [];

        if (options.autoLoadToMap && deps.commandBus?.getActiveView?.() === 'cesium') {
            await deps.commandBus.execute('setMapView', { view: 'ol' });
        }

        const failedLayers: string[] = [];
        const needRaster = options.loadRasterToo || !res.vector || options.downloadFormats.has('tif');
        if (needRaster) {
            execCtx?.onProgress?.('正在加载重建 GeoTIFF…');
            const rasterBlob = (await apiGeorefDownloadStaged(rasterId, undefined, execCtx?.signal)).data;
            const tifName = `${baseName}.tif`;
            if (options.autoLoadToMap && (options.loadRasterToo || !res.vector)) {
                const tifFile = new File([rasterBlob], tifName, { type: 'image/tiff' });
                const r = await importIntoActiveScene({ name: tifName, origin: 'georef', signal: execCtx?.signal, load: async () => ({ resources: [tifFile], name: tifName }) }, 'ol');
                (r?.success ? loadedLayers : failedLayers).push(tifName);
            }
            if (options.downloadFormats.has('tif')) { triggerBrowserDownload(rasterBlob, tifName); downloaded.push(tifName); }
        }
        if (res.vector && res.vector.feature_count > 0 && (options.autoLoadToMap || options.downloadFormats.has('geojson'))) {
            execCtx?.onProgress?.('正在加载矢量化 GeoJSON 图层…');
            const vectorBlob = (await apiGeorefDownloadStagedVector(rasterId, execCtx?.signal)).data;
            const vecName = `${baseName}.geojson`;
            if (options.autoLoadToMap) {
                const presentation = (typeof vectorBlob.text === 'function' ? buildVectorizedPresentationFromGeoJsonText(await vectorBlob.text()) : undefined) ?? buildVectorizedPresentation(res.vector.classes || []);
                const r = await importIntoActiveScene({ name: vecName, origin: 'georef', type: 'geojson', content: vectorBlob, signal: execCtx?.signal, ...(presentation ? { presentation } : {}) }, 'ol');
                (r?.success ? loadedLayers : failedLayers).push(vecName);
            }
            if (options.downloadFormats.has('geojson')) { triggerBrowserDownload(vectorBlob, vecName); downloaded.push(vecName); }
        }
        if (options.downloadFormats.has('raw')) {
            const rawBlob = (await apiGeorefDownloadStagedSourceImage(rasterId, execCtx?.signal)).data;
            const ext = rawBlob.type === 'image/jpeg' ? 'jpg' : rawBlob.type === 'image/webp' ? 'webp' : 'png';
            const rawName = `${baseName}_ai.${ext}`;
            triggerBrowserDownload(rawBlob, rawName); downloaded.push(rawName);
        }
        return { loadedLayers, downloaded, failedLayers };
    };

    const pollJobToCompletion = async (
        jobId: string,
        execCtx?: GeorefSkillExecContext,
    ): Promise<GeorefPipelineSnapshot> => {
        let transientErrors = 0;
        let lastLabel = '';
        while (true) {
            await delayMs(POLL_INTERVAL_MS, execCtx?.signal);
            let snap: GeorefPipelineSnapshot;
            try {
                snap = await apiGeorefPipelineStatus(jobId, execCtx?.signal);
                transientErrors = 0;
            } catch (err) {
                if (isGeorefAbortError(err, execCtx?.signal) || !isRetryablePollError(err)) throw err;
                transientErrors += 1;
                if (transientErrors >= MAX_TRANSIENT_POLL_ERRORS) throw err;
                await delayMs(POLL_BACKOFF_BASE_MS * Math.min(4, transientErrors), execCtx?.signal);
                continue;
            }
            latestPipelineSnapshotRef.value = snap;
            const curLabel = `${stageLabel(snap.current_stage)}（已耗时 ${Math.max(0, Math.round((snap.elapsed_ms || 0) / 1000))}s）`;
            if (curLabel !== lastLabel) {
                lastLabel = curLabel;
                execCtx?.onProgress?.(curLabel);
            }
            if (snap.state === 'completed' || snap.state === 'failed' || snap.state === 'cancelled') {
                return snap;
            }
        }
    };

    const formatFinalResult = (
        snap: GeorefPipelineSnapshot,
        delivered: { loadedLayers: string[]; downloaded: string[]; failedLayers?: string[] },
        bbox?: [number, number, number, number] | null,
    ) => {
        if (snap.quota) setCachedQuotaSnapshot(snap.quota);
        if (snap.state !== 'completed' || !snap.result) {
            const resumeHint = snap.resumable && snap.resume_from_stage
                ? `；可从「${stageLabel(snap.resume_from_stage)}」阶段续跑（剩余约 ${Math.max(1, Math.ceil((snap.resume_expires_in_sec || 0) / 60))} 分钟）`
                : '';
            return {
                success: false,
                code: snap.error_code || (snap.state === 'cancelled' ? 'PIPELINE_CANCELLED' : 'PIPELINE_FAILED'),
                message: `${snap.error || (snap.state === 'cancelled' ? '任务已取消' : '流水线执行失败')}${resumeHint}`,
                jobId: snap.job_id,
                resumable: Boolean(snap.resumable),
                resumeFromStage: snap.resume_from_stage ?? null,
                resumeExpiresInSec: snap.resume_expires_in_sec ?? 0,
                stageTimings: extractStageTimings(snap),
                quota: snap.quota,
            };
        }
        const vec = snap.result.vector;
        const staged = snap.result.staged;
        const parts = [`AI 影像重建已完成：GeoTIFF ${staged.width}×${staged.height}（${(staged.size_bytes / (1024 * 1024)).toFixed(2)} MB）`];
        if (vec && vec.feature_count > 0) {
            parts.push(`提取 ${vec.feature_count} 个矢量要素（总面积 ${Math.round(vec.total_area_m2).toLocaleString('en-US')} m²）`);
        }
        if (delivered.loadedLayers.length) parts.push(`已加入 TOC：${delivered.loadedLayers.join('、')}`);
        if (delivered.failedLayers?.length) parts.push(`上屏失败：${delivered.failedLayers.join('、')}`);
        if (delivered.downloaded.length) parts.push(`已下载：${delivered.downloaded.join('、')}`);
        return {
            success: true,
            code: 'OK',
            message: parts.join('；'),
            jobId: snap.job_id,
            rasterId: staged.raster_id,
            bbox: bbox ?? snap.result.metadata?.bbox_4326 ?? null,
            raster: {
                filename: staged.filename,
                width: staged.width,
                height: staged.height,
                sizeBytes: staged.size_bytes,
                bandCount: staged.band_count,
            },
            vector: vec,
            loadedLayers: delivered.loadedLayers,
            downloaded: delivered.downloaded,
            stageTimings: extractStageTimings(snap),
            warning: snap.warning || undefined,
            quota: snap.quota,
            resumable: Boolean(snap.resumable),
            resumeFromStage: snap.resume_from_stage ?? null,
        };
    };

    const runGeorefPipeline = async (params: Record<string, any> = {}, execCtx?: GeorefSkillExecContext) => {
        const presetId = String(params.taskPreset || '').trim() as GeorefPromptPresetId;
        const preset = resolveGeorefPromptPreset(presetId);
        if (!preset || preset.id === 'model3dBlender') {
            return { success: false, code: 'INVALID_PRESET', message: '请指定有效的栅格重建任务预设（排除 3D Blender）' };
        }
        const aspectRatio = normalizeAspectRatio(params.aspectRatio);
        const maxEdge = normalizeMaxEdge(params.maxEdge);
        const bbox = resolveBbox(params.bbox, aspectRatio);
        if (!bbox) {
            return { success: false, code: 'BBOX_UNAVAILABLE', message: '无法获取目标范围，请先定位到目标区域或提供 bbox。' };
        }

        const presets = await loadPresets();
        const ctx = deps.getMapContext?.() || null;
        const basemap = pickImageryPreset(params.basemapPresetId, ctx?.basemap?.id, presets);
        if (!basemap?.template) {
            return { success: false, code: 'BASEMAP_UNAVAILABLE', message: '未找到可用的高清影像底图模板，请检查底图 Token 配置。' };
        }

        const customCfg = readLocalCustomAiConfig();
        let platformReady: boolean;
        try {
            const pResp = await apiGeorefAiConfig();
            platformReady = Boolean(pResp?.data?.is_configured);
        } catch {
            platformReady = false;
        }
        const requestedChannel = params.aiChannel === 'custom' || params.aiChannel === 'platform' ? params.aiChannel : '';
        const aiMode: 'platform' | 'custom' = requestedChannel
            ? requestedChannel
            : (platformReady ? 'platform' : (customCfg ? 'custom' : 'platform'));

        if (aiMode === 'platform' && !platformReady) {
            return { success: false, code: 'GEOREF_PLATFORM_AI_UNCONFIGURED', message: '平台生图 API 尚未配置，请先在管理员后台配置或在影像重建面板填写自定义 API。' };
        }
        if (aiMode === 'custom' && !customCfg) {
            return { success: false, code: 'CUSTOM_AI_MISSING', message: '本地未保存自定义生图 API 配置，请先在「AI 影像重建」工作台配置并记住，或改用平台 API。' };
        }

        let estimate: GeorefEstimateResult;
        try {
            estimate = await apiGeorefEstimate(bbox, maxEdge, basemap.maxZoom);
        } catch (err) {
            return { success: false, code: 'ESTIMATE_FAILED', message: extractErrorMsg(err, '范围估算失败') };
        }

        const basePrompt = buildGeorefPromptText({
            estimate,
            expectedSize: { width: estimate.out_w, height: estimate.out_h },
            aspectRatioId: aspectRatio,
            bbox: { minLat: bbox[1], maxLat: bbox[3] },
            taskKey: preset.taskKey,
            presetId: preset.id,
            t: deps.t,
        });
        const extraReq = String(params.customRequirements || '').trim();
        const finalPrompt = String(params.customPrompt || '').trim()
            || (extraReq ? `${basePrompt}\n补充要求：${extraReq}` : basePrompt);

        const autoVectorize = typeof params.autoVectorize === 'boolean'
            ? params.autoVectorize
            : isAutoVectorizePromptPreset(preset.id);
        const outputName = String(params.outputName || `${preset.id}_${estimate.out_w}`).trim().slice(0, 80);

        const formData = new FormData();
        formData.append('source_mode', 'basemap');
        formData.append('tile_url_template', basemap.template);
        formData.append('bbox', bbox.join(','));
        formData.append('bbox_crs', 'EPSG:4326');
        formData.append('max_edge', String(maxEdge));
        if (typeof basemap.maxZoom === 'number') formData.append('max_zoom', String(Math.floor(basemap.maxZoom)));
        formData.append('basemap_name', basemap.label);
        formData.append('task_preset', preset.id);
        formData.append('prompt', finalPrompt);
        formData.append('aspect_ratio', aspectRatio);
        formData.append('output_name', outputName);
        formData.append('ai_mode', aiMode);
        formData.append('protocol', aiMode === 'custom' && customCfg ? customCfg.protocol : 'auto');
        if (aiMode === 'custom' && customCfg) {
            formData.append('api_url', customCfg.apiUrl);
            formData.append('api_token', customCfg.apiToken);
            if (customCfg.model) formData.append('model', customCfg.model);
            if (customCfg.size) formData.append('size', customCfg.size);
            if (customCfg.extraBodyText) formData.append('extra_body', customCfg.extraBodyText);
        }
        formData.append('auto_vectorize', autoVectorize ? 'true' : 'false');

        let startedJobId = '';
        try {
            if (execCtx?.signal?.aborted) {
                return { success: false, code: 'CANCELLED', message: '操作已取消' };
            }
            execCtx?.onProgress?.('正在提交 AI 影像重建流水线…');
            const initial = await apiGeorefPipelineStart(formData, execCtx?.signal);
            startedJobId = initial.job_id;
            latestPipelineSnapshotRef.value = initial;
            saveActivePipelineJob({ jobId: initial.job_id, taskPreset: preset.id, outputBase: outputName, engineMode: aiMode });
            if (execCtx?.signal?.aborted) {
                void apiGeorefPipelineCancel(startedJobId).catch(() => undefined);
                return { success: false, code: 'CANCELLED', message: '已中止并请求取消后端任务' };
            }
            const finalSnap = await pollJobToCompletion(initial.job_id, execCtx);
            const dlSet = new Set<string>(Array.isArray(params.downloadFormats) ? params.downloadFormats : []);
            const delivered = finalSnap.state === 'completed'
                ? await deliverCompletedJob(finalSnap, {
                    autoLoadToMap: params.autoLoadToMap !== false,
                    loadRasterToo: params.loadRasterToo !== false,
                    downloadFormats: dlSet,
                    outputName,
                }, execCtx)
                : { loadedLayers: [], downloaded: [], failedLayers: [] };
            return formatFinalResult(finalSnap, delivered, bbox);
        } catch (err) {
            if (isGeorefAbortError(err, execCtx?.signal)) {
                if (startedJobId) void apiGeorefPipelineCancel(startedJobId).catch(() => undefined);
                return { success: false, code: 'CANCELLED', message: '已中止等待并请求取消后端流水线任务' };
            }
            return { success: false, code: 'PIPELINE_ERROR', message: extractErrorMsg(err, '流水线执行失败') };
        }
    };

    const resumeGeorefPipeline = async (params: Record<string, any> = {}, execCtx?: GeorefSkillExecContext) => {
        const saved = readActivePipelineJob();
        const targetJobId = String(params.jobId || latestPipelineSnapshotRef.value?.job_id || saved?.jobId || '').trim();
        if (!targetJobId) {
            return { success: false, code: 'NO_RESUMABLE_JOB', message: '未找到最近 40 分钟内的可续跑重建任务，请重新发起运行。' };
        }
        const matchedSaved = saved?.jobId === targetJobId ? saved : null;
        const formData = new FormData();
        const fromStage = String(params.fromStage || '').trim() as GeorefPipelineStageId | '';
        if (fromStage) formData.append('from_stage', fromStage);
        if (params.customPrompt) formData.append('prompt', String(params.customPrompt).trim());
        if (params.taskPreset) formData.append('task_preset', String(params.taskPreset));
        if (typeof params.autoVectorize === 'boolean') formData.append('auto_vectorize', params.autoVectorize ? 'true' : 'false');
        const customCfg = readLocalCustomAiConfig();
        if (matchedSaved?.engineMode === 'custom' && customCfg && (!fromStage || fromStage === 'generate')) {
            formData.append('ai_mode', 'custom');
            formData.append('api_url', customCfg.apiUrl);
            formData.append('api_token', customCfg.apiToken);
            if (customCfg.model) formData.append('model', customCfg.model);
            if (customCfg.protocol) formData.append('protocol', customCfg.protocol);
            if (customCfg.extraBodyText) formData.append('extra_body', customCfg.extraBodyText);
        }
        let startedJobId = '';
        try {
            if (execCtx?.signal?.aborted) {
                return { success: false, code: 'CANCELLED', message: '操作已取消' };
            }
            execCtx?.onProgress?.('正在从已完成检查点续跑…');
            const initial = await apiGeorefPipelineResume(targetJobId, formData, execCtx?.signal);
            startedJobId = initial.job_id;
            latestPipelineSnapshotRef.value = initial;
            saveActivePipelineJob({
                jobId: initial.job_id,
                taskPreset: String(params.taskPreset || matchedSaved?.taskPreset || ''),
                outputBase: matchedSaved?.outputBase || '',
                engineMode: matchedSaved?.engineMode || 'platform',
            });
            if (execCtx?.signal?.aborted) {
                void apiGeorefPipelineCancel(startedJobId).catch(() => undefined);
                return { success: false, code: 'CANCELLED', message: '已中止并请求取消后端续跑任务' };
            }
            const finalSnap = await pollJobToCompletion(initial.job_id, execCtx);
            const dlSet = new Set<string>(Array.isArray(params.downloadFormats) ? params.downloadFormats : []);
            const delivered = finalSnap.state === 'completed'
                ? await deliverCompletedJob(finalSnap, {
                    autoLoadToMap: params.autoLoadToMap !== false,
                    loadRasterToo: params.loadRasterToo !== false,
                    downloadFormats: dlSet,
                    outputName: matchedSaved?.outputBase || '',
                }, execCtx)
                : { loadedLayers: [], downloaded: [], failedLayers: [] };
            return formatFinalResult(finalSnap, delivered);
        } catch (err) {
            if (isGeorefAbortError(err, execCtx?.signal)) {
                if (startedJobId) void apiGeorefPipelineCancel(startedJobId).catch(() => undefined);
                return { success: false, code: 'CANCELLED', message: '已中止等待并请求取消后端续跑任务' };
            }
            return { success: false, code: 'RESUME_FAILED', message: extractErrorMsg(err, '断点续跑失败') };
        }
    };

    const exportGeorefRasterById = async (rasterId: string) => {
        const cleanId = String(rasterId || '').trim();
        if (!cleanId) return { success: false, code: 'INVALID_ARGUMENT', message: '缺少 rasterId' };
        try {
            const resp = await apiGeorefDownloadStaged(cleanId);
            const filename = `georef_${cleanId.slice(0, 8)}_restored.tif`;
            triggerBrowserDownload(resp.data, filename);
            return {
                success: true,
                code: 'OK',
                downloaded: true,
                filename,
                sizeBytes: resp.data.size,
                message: `已导出 GeoTIFF：${filename}（${(resp.data.size / (1024 * 1024)).toFixed(2)} MB）`,
            };
        } catch (err) {
            return { success: false, code: 'EXPORT_FAILED', message: extractErrorMsg(err, '暂存 GeoTIFF 不存在或已过期') };
        }
    };

    return {
        inspectGeorefPipeline,
        runGeorefPipeline,
        resumeGeorefPipeline,
        exportGeorefRasterById,
    };
}
