import { computed, ref, type ComputedRef, type Ref } from 'vue';
import {
    apiGeorefDownloadStaged,
    apiGeorefRestoreModel3d,
    apiGeorefRestoreStaged,
    type GeorefRestoreProgress,
} from '@/api/georef';
import {
    filenameFromDisposition,
    isGeorefAbortError,
    readFileAsText,
    safeFileName,
} from '@common/data-import/utils/georefTransfer';
import { triggerBrowserDownload } from '@common/utils/browserDownload';
import { withImportMask } from '@common/data-import/yieldUi';
import { setLoadingProgressDetail } from '@common/ui/loading';
import type { useMessage } from '@common/shell/useMessage';
import type { GeorefRestoreMode } from '../utils/georefPromptBuilder';
import type { GeorefRestoreReadyPayload } from '../utils/georefVectorizeUtils';

/** 步骤 3 后端暂存的 GeoTIFF 元信息（支持按需下载、加载到地图或免上传衔接步骤 4 矢量化） */
export interface StagedRestoredRaster {
    rasterId: string;
    filename: string;
    sizeBytes: number;
    width: number;
    height: number;
    bandCount: number;
    alphaPreserved: boolean;
    aspectWarning: boolean;
    downscaledWarning: boolean;
    cachedBlob: Blob | null;
    sidecarFile: File | null;
}

export interface GeorefRestoreDeps {
    editedFile: Ref<File | null>;
    sidecarFile: Ref<File | null>;
    fileError: Ref<string>;
    imageInput: Ref<HTMLInputElement | null>;
    progressText: Ref<string>;
    outputBase: ComputedRef<string>;
    isUnmounted: () => boolean;
    onRestoreReady: (payload: GeorefRestoreReadyPayload) => void;
    message: ReturnType<typeof useMessage>;
    t: (key: string, params?: Record<string, any>) => string;
}

export function useGeorefRestore(deps: GeorefRestoreDeps) {
    /** 步骤 3 坐标重建模式：栅格 GeoTIFF / 3D 模型（GeoJSON 坐标变换已移除，矢量化独立为步骤 4） */
    const restoreMode = ref<GeorefRestoreMode>('raster');
    const scaleMode = ref<'metric_enu' | 'canvas_fit'>('metric_enu');
    const altitudeM = ref(0);
    const headingDeg = ref(0);
    const restoreSummary = ref('');
    const restoring = ref(false);
    const downloadingStaged = ref(false);
    const loadingStaged = ref(false);
    const aspectWarning = ref(false);
    const downscaledWarning = ref(false);
    const alphaPreserved = ref(false);
    const lastRestoredRaster: Ref<StagedRestoredRaster | null> = ref(null);

    const scaleModeOptions = computed(() => [
        { value: 'metric_enu', label: deps.t('georef.scaleMetricEnu') },
        { value: 'canvas_fit', label: deps.t('georef.scaleCanvasFit') },
    ]);

    const onScaleModeChange = (value: string | number): void => {
        scaleMode.value = String(value) === 'canvas_fit' ? 'canvas_fit' : 'metric_enu';
    };

    /** 步骤 3 坐标重建模式选项（栅格 GeoTIFF / 3D 模型） */
    const restoreModes: Array<{ value: GeorefRestoreMode; labelKey: string }> = [
        { value: 'raster', labelKey: 'georef.modeRaster' },
        { value: 'model3d', labelKey: 'georef.modeModel3d' },
    ];

    /** 切换重建模式时清空旧产物，避免误投端点。 */
    const onRestoreModeChange = (mode: GeorefRestoreMode): void => {
        if (restoreMode.value === mode) return;
        restoreMode.value = mode;
        deps.fileError.value = '';
        deps.editedFile.value = null;
        restoreSummary.value = '';
        aspectWarning.value = false;
        downscaledWarning.value = false;
        alphaPreserved.value = false;
        lastRestoredRaster.value = null;
        if (deps.imageInput.value) deps.imageInput.value.value = '';
    };

    const restoreBtnLabel = computed(() =>
        restoreMode.value === 'model3d'
            ? deps.t('georef.restoreBtnModel3d')
            : deps.t('georef.restoreBtn'),
    );

    const reportRestoreProgress = (owner: string, fileSize: number) => (detail: GeorefRestoreProgress): void => {
        if (deps.isUnmounted()) return;
        if (detail.phase === 'upload') {
            setLoadingProgressDetail({
                loaded: detail.loaded,
                total: detail.total ?? fileSize,
                unit: 'bytes',
                label: '上传数据',
            }, owner);
            return;
        }
        setLoadingProgressDetail({
            loaded: detail.loaded,
            total: detail.total,
            unit: 'bytes',
            label: '下载数据',
            ...(detail.total ? {} : { fraction: 0 }),
        }, owner);
    };

    const restoreModel3d = async (file: File): Promise<void> => {
        const sidecar = deps.sidecarFile.value;
        if (!sidecar) {
            deps.message.error(deps.t('georef.errSidecarRequired'));
            return;
        }
        restoring.value = true;
        deps.progressText.value = deps.t('georef.restoreProcessingNonRaster');
        restoreSummary.value = '';
        let activeSignal: AbortSignal | null = null;
        try {
            const formData = new FormData();
            formData.append('model', file, file.name);
            const metadataText = await readFileAsText(sidecar);
            formData.append('metadata', new Blob([metadataText], { type: 'application/json' }), sidecar.name);
            const owner = 'georef-restore-model3d';
            const response = await withImportMask(
                deps.progressText.value,
                (signal) => {
                    activeSignal = signal;
                    return apiGeorefRestoreModel3d(
                        formData,
                        {
                            scale_mode: scaleMode.value,
                            altitude_m: Number(altitudeM.value) || 0,
                            heading_deg: Number(headingDeg.value) || 0,
                        },
                        reportRestoreProgress(owner, file.size),
                        signal,
                    );
                },
                {
                    owner,
                    progress: 0,
                    progressDetail: { loaded: 0, total: file.size, unit: 'bytes', label: '上传数据' },
                },
            );
            if (deps.isUnmounted() || isGeorefAbortError(null, activeSignal)) return;
            const headers = response.headers as Record<string, any>;
            const fallback = filenameFromDisposition(
                headers['content-disposition'],
                `${safeFileName(file.name.replace(/\.[^.]+$/, ''))}_restored.zip`,
            );
            const base = deps.outputBase.value ? `${deps.outputBase.value}.zip` : fallback;
            triggerBrowserDownload(response.data, base);
            restoreSummary.value = deps.t('georef.model3dSummary', {
                mode: headers['x-georef-3d-scale-mode'] || scaleMode.value,
                size: headers['x-georef-3d-ground-size'] || '—',
                scale: headers['x-georef-3d-auto-scale'] || '1.0000',
            });
            deps.message.success(deps.t('georef.model3dRestoreSuccess'));
        } catch (error) {
            if (deps.isUnmounted() || isGeorefAbortError(error, activeSignal)) return;
            deps.message.error(error instanceof Error ? error.message : deps.t('georef.restoreFailed'));
        } finally {
            if (!deps.isUnmounted()) {
                restoring.value = false;
                deps.progressText.value = '';
            }
        }
    };

    /**
     * 执行步骤 3 坐标重建：
     * - 栅格模式走 `defer_download=true` 暂存后端，仅返回轻量 JSON 与 `raster_id`，
     *   避免紧接步骤 4 矢量化时重复传输大 GeoTIFF；
     * - 3D 模型模式仍直接生成并下载 3D Tiles 1.1 zip。
     */
    const restoreTif = async (): Promise<void> => {
        const file = deps.editedFile.value;
        if (!file) {
            deps.message.error(deps.t('georef.errNoImage'));
            return;
        }
        if (restoreMode.value === 'model3d') {
            await restoreModel3d(file);
            return;
        }
        restoring.value = true;
        deps.progressText.value = deps.t('georef.restoreProcessing');
        restoreSummary.value = '';
        aspectWarning.value = false;
        downscaledWarning.value = false;
        alphaPreserved.value = false;
        lastRestoredRaster.value = null;
        let activeSignal: AbortSignal | null = null;
        try {
            const formData = new FormData();
            formData.append('image', file, file.name);
            if (deps.sidecarFile.value) {
                const text = await readFileAsText(deps.sidecarFile.value);
                formData.append('metadata', new Blob([text], { type: 'application/json' }), deps.sidecarFile.value.name);
            }
            const owner = 'georef-restore-staged';
            const result = await withImportMask(
                deps.progressText.value,
                (signal) => {
                    activeSignal = signal;
                    return apiGeorefRestoreStaged(formData, reportRestoreProgress(owner, file.size), signal);
                },
                {
                    owner,
                    progress: 0,
                    progressDetail: { loaded: 0, total: file.size, unit: 'bytes', label: '上传数据' },
                },
            );
            if (deps.isUnmounted() || isGeorefAbortError(null, activeSignal)) return;
            aspectWarning.value = Boolean(result.aspect_warning);
            downscaledWarning.value = Boolean(result.downscaled);
            alphaPreserved.value = Boolean(result.alpha_preserved);
            const filename = deps.outputBase.value ? `${deps.outputBase.value}.tif` : result.filename;
            lastRestoredRaster.value = {
                rasterId: result.raster_id,
                filename,
                sizeBytes: result.size_bytes,
                width: result.width,
                height: result.height,
                bandCount: result.band_count,
                alphaPreserved: alphaPreserved.value,
                aspectWarning: aspectWarning.value,
                downscaledWarning: downscaledWarning.value,
                cachedBlob: null,
                sidecarFile: deps.sidecarFile.value,
            };
            restoreSummary.value = deps.t('georef.restoreStagedSummary', {
                w: result.width,
                h: result.height,
            });
            deps.message.success(deps.t('georef.restoreStagedSuccess'));
        } catch (error) {
            if (deps.isUnmounted() || isGeorefAbortError(error, activeSignal)) return;
            deps.message.error(error instanceof Error ? error.message : deps.t('georef.restoreFailed'));
        } finally {
            if (!deps.isUnmounted()) {
                restoring.value = false;
                deps.progressText.value = '';
            }
        }
    };

    const ensureStagedBlob = async (staged: StagedRestoredRaster): Promise<Blob> => {
        if (staged.cachedBlob) return staged.cachedBlob;
        const owner = 'georef-staged-download';
        const response = await withImportMask(
            deps.t('georef.downloadingStaged'),
            (signal) => apiGeorefDownloadStaged(staged.rasterId, reportRestoreProgress(owner, staged.sizeBytes), signal),
            {
                owner,
                progress: 0,
                progressDetail: { loaded: 0, total: staged.sizeBytes, unit: 'bytes', label: '下载数据' },
            },
        );
        staged.cachedBlob = response.data;
        return response.data;
    };

    /** 用户主动触发下载暂存的 GeoTIFF。 */
    const downloadStagedRaster = async (): Promise<void> => {
        const staged = lastRestoredRaster.value;
        if (!staged || downloadingStaged.value) return;
        downloadingStaged.value = true;
        try {
            const blob = await ensureStagedBlob(staged);
            if (deps.isUnmounted()) return;
            triggerBrowserDownload(blob, staged.filename);
            deps.message.success(deps.t('georef.stagedDownloadSuccess'));
        } catch (error) {
            if (deps.isUnmounted() || isGeorefAbortError(error)) return;
            deps.message.error(error instanceof Error ? error.message : deps.t('georef.stagedExpired'));
        } finally {
            if (!deps.isUnmounted()) downloadingStaged.value = false;
        }
    };

    /** 用户主动触发将暂存的 GeoTIFF 加载到二维地图并登记 TOC。 */
    const loadStagedRasterToMap = async (): Promise<void> => {
        const staged = lastRestoredRaster.value;
        if (!staged || loadingStaged.value) return;
        loadingStaged.value = true;
        try {
            const blob = await ensureStagedBlob(staged);
            if (deps.isUnmounted()) return;
            const tifFile = new File([blob], staged.filename, { type: 'image/tiff' });
            deps.onRestoreReady({
                blob,
                filename: staged.filename,
                kind: 'raster',
                intake: {
                    name: staged.filename,
                    origin: 'georef',
                    load: async () => ({ resources: [tifFile], name: staged.filename }),
                },
            });
            deps.message.success(deps.t('georef.stagedLoadSuccess'));
        } catch (error) {
            if (deps.isUnmounted() || isGeorefAbortError(error)) return;
            deps.message.error(error instanceof Error ? error.message : deps.t('georef.stagedExpired'));
        } finally {
            if (!deps.isUnmounted()) loadingStaged.value = false;
        }
    };

    return {
        restoreMode,
        scaleMode,
        altitudeM,
        headingDeg,
        restoreSummary,
        restoring,
        downloadingStaged,
        loadingStaged,
        aspectWarning,
        downscaledWarning,
        alphaPreserved,
        lastRestoredRaster,
        scaleModeOptions,
        restoreModes,
        onScaleModeChange,
        onRestoreModeChange,
        restoreBtnLabel,
        restoreTif,
        downloadStagedRaster,
        loadStagedRasterToMap,
    };
}
