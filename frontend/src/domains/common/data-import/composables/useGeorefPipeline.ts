/**
 * 一键后台异步流水线状态机 composable（零地图引擎依赖）。
 * 编排 Mode 1「一键全流程」：提交 /api/georef/pipeline/start → 轻量轮询阶段进度与渐进式缩略图
 * → 失败/超时/取消后在 40 分钟窗口内支持从已完成检查点续跑 → 完成后按需自动上屏与下载。
 */
import { computed, ref, watch, type ComputedRef, type Ref } from 'vue';
import {
    apiGeorefDownloadStaged,
    apiGeorefDownloadStagedSourceImage,
    apiGeorefDownloadStagedVector,
    apiGeorefPipelineCancel,
    apiGeorefPipelineResume,
    apiGeorefPipelineStart,
    apiGeorefPipelineStatus,
    type GeorefPipelineSnapshot,
    type GeorefPipelineStageId,
} from '@/api/georef';
import { notifyQuotaExhausted, setCachedQuotaSnapshot } from '@/api/quotaNotice';
import type { DownloadablePreset } from '@common/data-import/utils/basemapTemplate';
import { isGeorefAbortError } from '@common/data-import/utils/georefTransfer';
import {
    isAutoVectorizePromptPreset,
    type GeorefPromptPresetId,
} from '@common/data-import/utils/georefPromptPresets';
import {
    buildVectorizedPresentation,
    buildVectorizedPresentationFromGeoJsonText,
    formatAreaMetric,
    type GeorefRestoreReadyPayload,
} from '@common/data-import/utils/georefVectorizeUtils';
import {
    latestPipelineSnapshotRef,
    readActivePipelineJob,
    saveActivePipelineJob,
} from '@common/data-import/utils/georefPipelineSession';
import { triggerBrowserDownload } from '@common/utils/browserDownload';
import type { useMessage } from '@common/shell/useMessage';
import { formatGeorefFileSize } from '../utils/georefPromptBuilder';
import {
    buildPipelineResumeFormData,
    buildPipelineStartFormData,
    isRetryablePollError,
    readStoredBool,
    resolvePipelineErrorMessage,
    validateExtraBodyJson,
    writeStoredBool,
} from './georefPipelineHelpers';
import type { GeorefAiGenerateController } from './useGeorefAiGenerate';
import type { GeorefSourceMode } from './useGeorefTiffSource';
import type { GeorefVectorizeController } from './useGeorefVectorize';

const STORAGE_AUTO_LOAD_KEY = 'webgis.georef.autoLoadToMap';
const POLL_INTERVAL_MS = 900;
const POLL_BACKOFF_BASE_MS = 1500;
const MAX_TRANSIENT_POLL_ERRORS = 10;

export interface GeorefPipelineDeps {
    sourceMode: Ref<GeorefSourceMode>;
    tileTemplate: ComputedRef<string>;
    activePreset: ComputedRef<DownloadablePreset | null>;
    bbox: { minLon: number; minLat: number; maxLon: number; maxLat: number };
    hasExtent: Ref<boolean>;
    maxEdge: Ref<number>;
    aspectRatioId: Ref<string>;
    isZoomUnsupported: ComputedRef<boolean>;
    localTifFile: Ref<File | null>;
    localTifMaxEdge: Ref<number>;
    outputBase: ComputedRef<string>;
    gridCols?: Ref<number>;
    gridRows?: Ref<number>;
    overlapRatio?: Ref<number>;
    blendMode?: Ref<string>;
    activePromptPresetId: Ref<GeorefPromptPresetId>;
    aiGenerate: GeorefAiGenerateController;
    vectorize: GeorefVectorizeController;
    isBusyExternal: ComputedRef<boolean>;
    isUnmounted: () => boolean;
    onPipelineCompleted: (snapshot: GeorefPipelineSnapshot) => void;
    onLoadToMap: (payload: GeorefRestoreReadyPayload) => void;
    message: ReturnType<typeof useMessage>;
    t: (key: string, params?: Record<string, any>) => string;
}

export function useGeorefPipeline(deps: GeorefPipelineDeps) {
    const autoVectorize = ref<boolean>(isAutoVectorizePromptPreset(deps.activePromptPresetId.value));
    const autoLoadToMap = ref<boolean>(readStoredBool(STORAGE_AUTO_LOAD_KEY, true));

    const running = ref(false);
    const cancelling = ref(false);
    const jobId = ref('');
    const snapshot = ref<GeorefPipelineSnapshot | null>(null);
    const errorMessage = ref('');
    const elapsedSec = ref(0);
    const loadingMapTarget = ref<'vector' | 'raster' | null>(null);
    const downloadingTarget = ref<'vector' | 'raster' | 'raw' | null>(null);

    let cachedRasterId = '';
    let cachedVectorBlob: Blob | null = null;
    let cachedRasterBlob: Blob | null = null;
    let cachedRawBlob: Blob | null = null;

    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let elapsedTimer: ReturnType<typeof setInterval> | null = null;
    let activeAbort: AbortController | null = null;
    let pollErrorCount = 0;
    let startedAtMs = 0;
    let runSeq = 0;

    watch(deps.activePromptPresetId, (presetId) => {
        autoVectorize.value = isAutoVectorizePromptPreset(presetId);
    });

    watch(autoLoadToMap, (val) => {
        writeStoredBool(STORAGE_AUTO_LOAD_KEY, Boolean(val));
    });

    const syncSnapshot = (next: GeorefPipelineSnapshot | null): void => {
        snapshot.value = next;
        latestPipelineSnapshotRef.value = next;
    };

    const engineMode = computed<'platform' | 'custom'>(() =>
        deps.aiGenerate.channel.value === 'custom' ? 'custom' : 'platform',
    );

    const setEngineMode = (mode: 'platform' | 'custom'): void => {
        deps.aiGenerate.setChannel(mode);
        errorMessage.value = '';
    };

    const isExtractPreset = computed(() => isAutoVectorizePromptPreset(deps.activePromptPresetId.value));

    const vectorStrategyLabelKey = computed(() => {
        const id = deps.activePromptPresetId.value;
        if (id === 'croplandParcel') return 'georef.pipelineStrategyParcel';
        if (id === 'landCoverClassify') return 'georef.pipelineStrategyLandCover';
        if (isAutoVectorizePromptPreset(id)) return 'georef.pipelineStrategyRgb';
        return 'georef.pipelineStrategyAuto';
    });

    const hasValidSource = computed(() => {
        if (deps.sourceMode.value === 'localTif') return Boolean(deps.localTifFile.value);
        return deps.hasExtent.value && Boolean(deps.tileTemplate.value) && !deps.isZoomUnsupported.value;
    });

    const hasValidEngine = computed(() => {
        if (engineMode.value === 'platform') return deps.aiGenerate.platformConfig.value.is_configured;
        return Boolean(deps.aiGenerate.apiUrl.value.trim() && deps.aiGenerate.apiToken.value.trim());
    });

    const canStart = computed(() =>
        hasValidSource.value
        && hasValidEngine.value
        && Boolean(deps.aiGenerate.promptDraft.value.trim())
        && !running.value
        && !deps.isBusyExternal.value,
    );

    const canResume = computed(() =>
        !running.value
        && !deps.isBusyExternal.value
        && Boolean(snapshot.value?.resumable && snapshot.value?.resume_from_stage && snapshot.value?.job_id),
    );

    const resumeFromStageLabel = computed(() => {
        const stage = snapshot.value?.resume_from_stage;
        if (stage === 'generate') return deps.t('georef.pipelineStageGenerate');
        if (stage === 'restore') return deps.t('georef.pipelineStageRestore');
        if (stage === 'vectorize') return deps.t('georef.pipelineStageVectorize');
        return deps.t('georef.pipelineStagePrepare');
    });

    const resumeExpiresMinutes = computed(() => {
        const sec = Number(snapshot.value?.resume_expires_in_sec || 0);
        if (!Number.isFinite(sec) || sec <= 0) return 0;
        return Math.max(1, Math.ceil(sec / 60));
    });

    const activeStageLabel = computed(() => {
        const snap = snapshot.value;
        if (!snap) return deps.t('georef.pipelineStarting');
        const map: Record<GeorefPipelineStageId, string> = {
            prepare: deps.t('georef.pipelineStagePrepare'),
            generate: deps.t('georef.pipelineStageGenerate'),
            restore: deps.t('georef.pipelineStageRestore'),
            vectorize: deps.t('georef.pipelineStageVectorize'),
        };
        const label = map[snap.current_stage] || deps.t('georef.pipelineStarting');
        return deps.t('georef.pipelineRunningStatus', { stage: label, sec: elapsedSec.value });
    });

    const statusText = computed(() => {
        if (running.value) return activeStageLabel.value;
        if (errorMessage.value) return errorMessage.value;
        if (snapshot.value?.state === 'completed' && snapshot.value.result) {
            const vec = snapshot.value.result.vector;
            if (vec && vec.feature_count > 0) {
                return deps.t('georef.pipelineDoneVectorStatus', {
                    count: vec.feature_count,
                    area: formatAreaMetric(vec.total_area_m2),
                });
            }
            return deps.t('georef.pipelineDoneRasterStatus', {
                w: snapshot.value.result.staged.width,
                h: snapshot.value.result.staged.height,
            });
        }
        if (!hasValidSource.value) {
            if (deps.sourceMode.value === 'localTif') return deps.t('georef.pipelineNeedLocalTif');
            if (deps.isZoomUnsupported.value) return deps.t('georef.pipelineZoomWarnShort');
            return deps.t('georef.pipelineNeedExtent');
        }
        if (!hasValidEngine.value) {
            return engineMode.value === 'platform'
                ? deps.t('georef.pipelineStep3PlatformMissing')
                : deps.t('georef.pipelineStep3NeedUrlToken');
        }
        if (!deps.aiGenerate.promptDraft.value.trim()) return deps.t('georef.aiNeedPrompt');
        if (engineMode.value === 'platform') {
            const unitCost = deps.aiGenerate.platformConfig.value.quota_cost ?? 10;
            const tiles = Math.max(1, (deps.gridCols?.value ?? 1) * (deps.gridRows?.value ?? 1));
            return tiles > 1
                ? deps.t('georef.pipelineReadyPlatformGrid', { total: unitCost * tiles, count: tiles, cost: unitCost })
                : deps.t('georef.pipelineReadyPlatform', { cost: unitCost });
        }
        return deps.t('georef.pipelineReadyCustom');
    });

    const resetBlobCaches = (nextRasterId = ''): void => {
        if (nextRasterId && nextRasterId === cachedRasterId) return;
        cachedRasterId = nextRasterId;
        cachedVectorBlob = null;
        cachedRasterBlob = null;
        cachedRawBlob = null;
    };

    const stopTimers = (): void => {
        if (pollTimer !== null) { clearTimeout(pollTimer); pollTimer = null; }
        if (elapsedTimer !== null) { clearInterval(elapsedTimer); elapsedTimer = null; }
    };
    const abortInFlight = (): void => { activeAbort?.abort(); activeAbort = null; };
    const startElapsedTimer = (initialElapsedMs = 0): void => {
        startedAtMs = Date.now() - Math.max(0, initialElapsedMs);
        elapsedSec.value = Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000));
        if (elapsedTimer !== null) clearInterval(elapsedTimer);
        elapsedTimer = setInterval(() => {
            elapsedSec.value = Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000));
        }, 1000);
    };
    const ensureVectorBlob = async (rasterId: string): Promise<Blob> => {
        resetBlobCaches(rasterId);
        if (cachedVectorBlob) return cachedVectorBlob;
        const resp = await apiGeorefDownloadStagedVector(rasterId);
        if (cachedRasterId === rasterId) cachedVectorBlob = resp.data;
        return resp.data;
    };
    const ensureRasterBlob = async (rasterId: string): Promise<Blob> => {
        resetBlobCaches(rasterId);
        if (cachedRasterBlob) return cachedRasterBlob;
        const resp = await apiGeorefDownloadStaged(rasterId);
        if (cachedRasterId === rasterId) cachedRasterBlob = resp.data;
        return resp.data;
    };
    const ensureRawBlob = async (rasterId: string): Promise<Blob> => {
        resetBlobCaches(rasterId);
        if (cachedRawBlob) return cachedRawBlob;
        const resp = await apiGeorefDownloadStagedSourceImage(rasterId);
        if (cachedRasterId === rasterId) cachedRawBlob = resp.data;
        return resp.data;
    };

    const loadVectorToMap = async (silentSuccess = false): Promise<void> => {
        const res = snapshot.value?.result;
        const targetRasterId = res?.staged?.raster_id;
        if (!res?.vector || !targetRasterId || loadingMapTarget.value) return;
        const seq = runSeq;
        loadingMapTarget.value = 'vector';
        try {
            const blob = await ensureVectorBlob(targetRasterId);
            if (deps.isUnmounted() || seq !== runSeq || snapshot.value?.result?.staged?.raster_id !== targetRasterId) return;
            const filename = deps.outputBase.value ? `${deps.outputBase.value}.geojson` : res.vector.filename;
            const presentation =
                (typeof blob.text === 'function'
                    ? buildVectorizedPresentationFromGeoJsonText(await blob.text())
                    : undefined)
                ?? buildVectorizedPresentation(res.vector.classes || []);
            if (deps.isUnmounted() || seq !== runSeq || snapshot.value?.result?.staged?.raster_id !== targetRasterId) return;
            deps.onLoadToMap({
                blob, filename, kind: 'geojson', presentation,
                intake: {
                    name: filename, origin: 'georef', type: 'geojson', content: blob,
                    ...(presentation ? { presentation } : {}),
                },
            });
            if (!silentSuccess) deps.message.success(deps.t('georef.pipelineVectorLoaded'));
        } catch (error) {
            if (deps.isUnmounted() || seq !== runSeq || isGeorefAbortError(error)) return;
            deps.message.error(resolvePipelineErrorMessage(error, deps.t('georef.stagedExpired')));
        } finally {
            if (!deps.isUnmounted()) loadingMapTarget.value = null;
        }
    };

    const loadRasterToMap = async (silentSuccess = false): Promise<void> => {
        const res = snapshot.value?.result;
        const targetRasterId = res?.staged?.raster_id;
        if (!targetRasterId || loadingMapTarget.value) return;
        const seq = runSeq;
        loadingMapTarget.value = 'raster';
        try {
            const blob = await ensureRasterBlob(targetRasterId);
            if (deps.isUnmounted() || seq !== runSeq || snapshot.value?.result?.staged?.raster_id !== targetRasterId) return;
            const filename = deps.outputBase.value ? `${deps.outputBase.value}.tif` : res.staged.filename;
            const tifFile = new File([blob], filename, { type: 'image/tiff' });
            deps.onLoadToMap({
                blob, filename, kind: 'raster',
                intake: {
                    name: filename, origin: 'georef',
                    load: async () => ({ resources: [tifFile], name: filename }),
                },
            });
            if (!silentSuccess) deps.message.success(deps.t('georef.stagedLoadSuccess'));
        } catch (error) {
            if (deps.isUnmounted() || seq !== runSeq || isGeorefAbortError(error)) return;
            deps.message.error(resolvePipelineErrorMessage(error, deps.t('georef.stagedExpired')));
        } finally {
            if (!deps.isUnmounted()) loadingMapTarget.value = null;
        }
    };

    const downloadVector = async (): Promise<void> => {
        const res = snapshot.value?.result;
        if (!res?.vector || !res.staged?.raster_id || downloadingTarget.value) return;
        downloadingTarget.value = 'vector';
        try {
            const blob = await ensureVectorBlob(res.staged.raster_id);
            if (deps.isUnmounted()) return;
            triggerBrowserDownload(blob, deps.outputBase.value ? `${deps.outputBase.value}.geojson` : res.vector.filename);
        } catch (error) {
            if (deps.isUnmounted() || isGeorefAbortError(error)) return;
            deps.message.error(resolvePipelineErrorMessage(error, deps.t('georef.stagedExpired')));
        } finally {
            if (!deps.isUnmounted()) downloadingTarget.value = null;
        }
    };

    const downloadRaster = async (): Promise<void> => {
        const res = snapshot.value?.result;
        if (!res?.staged?.raster_id || downloadingTarget.value) return;
        downloadingTarget.value = 'raster';
        try {
            const blob = await ensureRasterBlob(res.staged.raster_id);
            if (deps.isUnmounted()) return;
            triggerBrowserDownload(blob, deps.outputBase.value ? `${deps.outputBase.value}.tif` : res.staged.filename);
        } catch (error) {
            if (deps.isUnmounted() || isGeorefAbortError(error)) return;
            deps.message.error(resolvePipelineErrorMessage(error, deps.t('georef.stagedExpired')));
        } finally {
            if (!deps.isUnmounted()) downloadingTarget.value = null;
        }
    };

    const downloadRawAiImage = async (): Promise<void> => {
        const res = snapshot.value?.result;
        if (!res?.staged?.raster_id || downloadingTarget.value) return;
        downloadingTarget.value = 'raw';
        try {
            const blob = await ensureRawBlob(res.staged.raster_id);
            if (deps.isUnmounted()) return;
            const ext = blob.type === 'image/jpeg' ? 'jpg' : blob.type === 'image/webp' ? 'webp' : 'png';
            const stem = (deps.outputBase.value || res.staged.filename.replace(/\.[^.]+$/, '')).replace(/\.[^.]+$/, '');
            triggerBrowserDownload(blob, `${stem}_ai.${ext}`);
        } catch (error) {
            if (deps.isUnmounted() || isGeorefAbortError(error)) return;
            deps.message.error(resolvePipelineErrorMessage(error, deps.t('georef.stagedExpired')));
        } finally {
            if (!deps.isUnmounted()) downloadingTarget.value = null;
        }
    };

    const handleCompletedSnapshot = async (snap: GeorefPipelineSnapshot): Promise<void> => {
        stopTimers();
        running.value = false;
        cancelling.value = false;
        if (snap.quota) setCachedQuotaSnapshot(snap.quota);
        if (snap.result?.staged?.raster_id) resetBlobCaches(snap.result.staged.raster_id);
        deps.onPipelineCompleted(snap);

        if (autoLoadToMap.value && snap.result) {
            if (snap.result.vector && snap.result.vector.feature_count > 0) await loadVectorToMap(true);
            else await loadRasterToMap(true);
            if (!deps.isUnmounted()) deps.message.success(deps.t('georef.pipelineCompletedAutoLoaded'));
        } else if (!deps.isUnmounted()) {
            deps.message.success(deps.t('georef.pipelineCompletedReady'));
        }
    };

    const scheduleNextPoll = (seq: number, currentJobId: string, delayMs = POLL_INTERVAL_MS): void => {
        if (deps.isUnmounted() || seq !== runSeq) return;
        pollTimer = setTimeout(() => {
            pollTimer = null;
            void pollOnce(seq, currentJobId);
        }, delayMs);
    };

    const pollOnce = async (seq: number, currentJobId: string): Promise<void> => {
        if (deps.isUnmounted() || seq !== runSeq) return;
        const controller = new AbortController();
        activeAbort = controller;
        try {
            const snap = await apiGeorefPipelineStatus(currentJobId, controller.signal);
            if (deps.isUnmounted() || seq !== runSeq) return;
            pollErrorCount = 0;
            syncSnapshot(snap);

            if (snap.state === 'completed') {
                await handleCompletedSnapshot(snap);
                return;
            }
            if (snap.state === 'failed') {
                stopTimers();
                running.value = false;
                cancelling.value = false;
                const msg = snap.error || deps.t('georef.pipelineFailed');
                errorMessage.value = msg;
                if (snap.error_code === 'QUOTA_EXCEEDED' && snap.quota) {
                    notifyQuotaExhausted(snap.quota);
                    return;
                }
                deps.message.error(msg);
                return;
            }
            if (snap.state === 'cancelled') {
                stopTimers();
                running.value = false;
                cancelling.value = false;
                return;
            }
            scheduleNextPoll(seq, currentJobId, POLL_INTERVAL_MS);
        } catch (error) {
            if (deps.isUnmounted() || seq !== runSeq || isGeorefAbortError(error, controller.signal)) return;
            pollErrorCount += 1;
            if (isRetryablePollError(error) && pollErrorCount < MAX_TRANSIENT_POLL_ERRORS) {
                const backoff = POLL_BACKOFF_BASE_MS * Math.min(4, pollErrorCount);
                scheduleNextPoll(seq, currentJobId, backoff);
                return;
            }
            stopTimers();
            running.value = false;
            cancelling.value = false;
            const msg = resolvePipelineErrorMessage(error, deps.t('georef.pipelinePollFailed'));
            errorMessage.value = msg;
            deps.message.error(msg);
        }
    };

    const handleLaunchError = (error: unknown): void => {
        stopTimers();
        running.value = false;
        const errObj = error as { isQuotaExceeded?: boolean; quota?: Record<string, any> } | null;
        const msg = resolvePipelineErrorMessage(error, deps.t('georef.pipelineStartFailed'));
        errorMessage.value = msg;
        if (errObj?.isQuotaExceeded && errObj?.quota) {
            notifyQuotaExhausted(errObj.quota);
            return;
        }
        deps.message.error(msg);
    };

    const startPipeline = async (): Promise<void> => {
        if (!canStart.value) return;
        errorMessage.value = '';
        if (engineMode.value === 'custom' && !validateExtraBodyJson(deps.aiGenerate.extraBodyText.value)) {
            const msg = deps.t('georef.aiInvalidExtraBody');
            errorMessage.value = msg;
            deps.message.error(msg);
            return;
        }
        let formData: FormData;
        try {
            formData = buildPipelineStartFormData({
                sourceMode: deps.sourceMode.value,
                localTifFile: deps.localTifFile.value,
                localTifMaxEdge: deps.localTifMaxEdge.value,
                tileTemplate: deps.tileTemplate.value,
                activePreset: deps.activePreset.value,
                bbox: deps.bbox,
                maxEdge: Number(deps.maxEdge.value),
                aspectRatioId: deps.aspectRatioId.value,
                outputBase: deps.outputBase.value,
                taskPreset: deps.activePromptPresetId.value,
                engineMode: engineMode.value,
                aiGenerate: deps.aiGenerate,
                autoVectorize: autoVectorize.value,
                isExtractPreset: isExtractPreset.value,
                vectorize: deps.vectorize,
                gridCols: deps.gridCols?.value ?? 1,
                gridRows: deps.gridRows?.value ?? 1,
                overlapRatio: deps.overlapRatio?.value ?? 0.06,
                blendMode: deps.blendMode?.value ?? 'auto',
            });
        } catch {
            const msg = deps.t('georef.pipelineNeedLocalTif');
            errorMessage.value = msg;
            deps.message.error(msg);
            return;
        }

        const seq = ++runSeq;
        stopTimers();
        abortInFlight();
        resetBlobCaches('');
        pollErrorCount = 0;
        jobId.value = '';
        running.value = true;
        cancelling.value = false;
        syncSnapshot(null);
        startElapsedTimer(0);

        const controller = new AbortController();
        activeAbort = controller;
        try {
            const initial = await apiGeorefPipelineStart(formData, controller.signal);
            if (deps.isUnmounted() || seq !== runSeq) {
                // 请求已在服务端受理后前端才取消/切走，补发 cancel 防止占坑与重复扣费
                void apiGeorefPipelineCancel(initial.job_id).catch(() => undefined);
                return;
            }
            jobId.value = initial.job_id;
            syncSnapshot(initial);
            saveActivePipelineJob({
                jobId: initial.job_id,
                taskPreset: deps.activePromptPresetId.value,
                outputBase: deps.outputBase.value,
                engineMode: engineMode.value,
            });
            scheduleNextPoll(seq, initial.job_id, POLL_INTERVAL_MS);
        } catch (error) {
            if (deps.isUnmounted() || seq !== runSeq || isGeorefAbortError(error, controller.signal)) return;
            handleLaunchError(error);
        }
    };

    const resumePipeline = async (explicitFromStage?: GeorefPipelineStageId): Promise<void> => {
        const targetJobId = jobId.value || snapshot.value?.job_id || '';
        const targetStage = explicitFromStage ?? snapshot.value?.resume_from_stage ?? null;
        if (!targetJobId || !targetStage || running.value || deps.isBusyExternal.value) return;
        if (targetStage === 'generate' && !hasValidEngine.value) {
            const msg = engineMode.value === 'platform'
                ? deps.t('georef.pipelineStep3PlatformMissing')
                : deps.t('georef.pipelineStep3NeedUrlToken');
            errorMessage.value = msg;
            deps.message.error(msg);
            return;
        }
        errorMessage.value = '';
        const formData = buildPipelineResumeFormData({
            fromStage: targetStage,
            taskPreset: deps.activePromptPresetId.value,
            outputBase: deps.outputBase.value,
            engineMode: engineMode.value,
            aiGenerate: deps.aiGenerate,
            autoVectorize: autoVectorize.value,
            isExtractPreset: isExtractPreset.value,
            vectorize: deps.vectorize,
        });

        const seq = ++runSeq;
        stopTimers();
        abortInFlight();
        resetBlobCaches('');
        pollErrorCount = 0;
        jobId.value = '';
        running.value = true;
        cancelling.value = false;
        startElapsedTimer(0);

        const controller = new AbortController();
        activeAbort = controller;
        try {
            const initial = await apiGeorefPipelineResume(targetJobId, formData, controller.signal);
            if (deps.isUnmounted() || seq !== runSeq) {
                void apiGeorefPipelineCancel(initial.job_id).catch(() => undefined);
                return;
            }
            jobId.value = initial.job_id;
            syncSnapshot(initial);
            saveActivePipelineJob({
                jobId: initial.job_id,
                taskPreset: deps.activePromptPresetId.value,
                outputBase: deps.outputBase.value,
                engineMode: engineMode.value,
            });
            scheduleNextPoll(seq, initial.job_id, POLL_INTERVAL_MS);
        } catch (error) {
            if (deps.isUnmounted() || seq !== runSeq || isGeorefAbortError(error, controller.signal)) return;
            handleLaunchError(error);
        }
    };

    const recoverSavedJob = async (): Promise<void> => {
        if (running.value || snapshot.value) return;
        const saved = readActivePipelineJob();
        if (!saved?.jobId) return;
        const seq = runSeq;
        try {
            const snap = await apiGeorefPipelineStatus(saved.jobId);
            if (deps.isUnmounted() || seq !== runSeq || running.value || snapshot.value !== null) return;
            jobId.value = snap.job_id;
            syncSnapshot(snap);
            if (snap.state === 'queued' || snap.state === 'running') {
                const activeSeq = ++runSeq;
                pollErrorCount = 0;
                running.value = true;
                cancelling.value = false;
                startElapsedTimer(snap.elapsed_ms || 0);
                scheduleNextPoll(activeSeq, snap.job_id, POLL_INTERVAL_MS);
            } else if (snap.state === 'failed') {
                errorMessage.value = snap.error || '';
            }
        } catch {
            /* 会话已过期或后端已重启时静默忽略 */
        }
    };

    const cancelPipeline = async (): Promise<void> => {
        if (!running.value && !jobId.value) return;
        const currentId = jobId.value;
        runSeq += 1;
        cancelling.value = true;
        stopTimers();
        abortInFlight();
        try {
            if (currentId) {
                const snap = await apiGeorefPipelineCancel(currentId);
                if (!deps.isUnmounted()) syncSnapshot(snap);
            }
        } catch {
            /* 取消请求容错：本地已终止轮询 */
        } finally {
            if (!deps.isUnmounted()) {
                running.value = false;
                cancelling.value = false;
                deps.message.info(deps.t('georef.pipelineCancelled'));
            }
        }
    };

    const dispose = (): void => {
        runSeq += 1;
        stopTimers();
        abortInFlight();
        resetBlobCaches('');
    };

    return {
        autoVectorize,
        autoLoadToMap,
        running,
        cancelling,
        jobId,
        snapshot,
        errorMessage,
        elapsedSec,
        loadingMapTarget,
        downloadingTarget,
        engineMode,
        isExtractPreset,
        vectorStrategyLabelKey,
        hasValidSource,
        hasValidEngine,
        canStart,
        canResume,
        resumeFromStageLabel,
        resumeExpiresMinutes,
        activeStageLabel,
        statusText,
        formatFileSize: formatGeorefFileSize,
        formatAreaMetric,
        setEngineMode,
        startPipeline,
        resumePipeline,
        recoverSavedJob,
        cancelPipeline,
        loadVectorToMap,
        loadRasterToMap,
        downloadVector,
        downloadRaster,
        downloadRawAiImage,
        dispose,
    };
}

export type GeorefPipelineController = ReturnType<typeof useGeorefPipeline>;
