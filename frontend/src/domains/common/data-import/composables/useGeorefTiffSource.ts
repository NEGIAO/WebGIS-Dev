/**
 * 步骤 1 自有 GeoTIFF 来源 composable（零地图引擎依赖）。
 * 支持两条路径：
 * 1. 仅提取 `.georef.json`（后端零像素读取快路径）；
 * 2. 导出带内嵌 `georef` tEXt 的 PNG + `.georef.json`（或推荐 ZIP 坐标包）。
 */
import { computed, ref, type ComputedRef, type Ref } from 'vue';
import {
    apiGeorefFromGeoTiff,
    type GeorefEstimateResult,
    type GeorefFromTiffResult,
    type GeorefMetadata,
    type GeorefRestoreProgress,
} from '@/api/georef';
import { apiGeorefFromGeoTiffGrid, type GeorefGridManifest } from '@/api/georefGrid';
import { extractGridManifestFromZip } from '@common/data-import/utils/georefGridUtils';
import {
    base64ToBlob,
    createGeorefExportZip,
    formatMetric,
    isGeorefAbortError,
    metadataToBlob,
    safeFileName,
} from '@common/data-import/utils/georefTransfer';
import { triggerBrowserDownload } from '@common/utils/browserDownload';
import { withImportMask } from '@common/data-import/yieldUi';
import { setLoadingProgressDetail } from '@common/ui/loading';
import type { useMessage } from '@common/shell/useMessage';
import { MAX_VECTORIZE_BYTES, formatGeorefFileSize } from '../utils/georefPromptBuilder';

export type GeorefSourceMode = 'basemap' | 'localTif';
export type LocalTifExportMode = 'zip' | 'png' | 'jsonOnly';

export interface LocalTifExtractedSummary {
    crs: string;
    nativeW: number;
    nativeH: number;
    outW: number;
    outH: number;
    groundWidthM: number;
    groundHeightM: number;
    resolutionM: number;
    hasAlpha: boolean;
    northUpWarped: boolean;
    resampled: boolean;
}

export interface GeorefTiffSourceDeps {
    outputBase: ComputedRef<string>;
    gridCols?: Ref<number>;
    gridRows?: Ref<number>;
    overlapRatio?: Ref<number>;
    onGridExported?: (zipFile: File, manifest: GeorefGridManifest) => void;
    isUnmounted: () => boolean;
    message: ReturnType<typeof useMessage>;
    t: (key: string, params?: Record<string, any>) => string;
    onExtracted: (payload: {
        pngBlob: Blob | null;
        metaBlob: Blob;
        zipBlob: Blob | null;
        meta: GeorefMetadata;
        baseName: string;
        estimate: GeorefEstimateResult;
    }) => void;
}

const TIFF_NAME_RE = /\.tiff?$/i;
const TIFF_MIME_RE = /^image\/tiff$/i;

export function useGeorefTiffSource(deps: GeorefTiffSourceDeps) {
    const sourceMode: Ref<GeorefSourceMode> = ref('basemap');
    const localTifFile: Ref<File | null> = ref(null);
    const localTifDragging = ref(false);
    const localTifError = ref('');
    const localTifInput: Ref<HTMLInputElement | null> = ref(null);
    const localTifMaxEdge = ref<number>(2048);
    const localTifExportMode: Ref<LocalTifExportMode> = ref('zip');
    const extractingLocalTif = ref(false);
    const localTifProgressText = ref('');
    const localTifInfo: Ref<LocalTifExtractedSummary | null> = ref(null);

    const edgeOptions = computed(() => [
        { value: 2048, label: deps.t('georef.qualityUltra') },
        { value: 1536, label: deps.t('georef.qualityHd') },
        { value: 1024, label: deps.t('georef.qualityStandard') },
        { value: 0, label: deps.t('georef.localTifEdgeNative') },
    ]);

    const canExtract = computed(() => Boolean(localTifFile.value) && !extractingLocalTif.value);

    const summaryText = computed(() => {
        const info = localTifInfo.value;
        if (!info) return '';
        return deps.t('georef.localTifInfoSummary', {
            crs: info.crs,
            nw: info.nativeW,
            nh: info.nativeH,
            ow: info.outW,
            oh: info.outH,
            res: formatMetric(info.resolutionM, 2),
            gw: formatMetric(info.groundWidthM, 0),
            gh: formatMetric(info.groundHeightM, 0),
        });
    });

    const selectSourceMode = (mode: GeorefSourceMode): void => {
        sourceMode.value = mode;
    };

    const selectExportMode = (mode: LocalTifExportMode): void => {
        localTifExportMode.value = mode;
    };

    const onMaxEdgeChange = (value: string | number): void => {
        const parsed = Number(value);
        localTifMaxEdge.value = parsed === 0 || parsed === 1024 || parsed === 1536 || parsed === 2048
            ? parsed
            : 2048;
    };

    const acceptLocalTifFile = (file: File | undefined): void => {
        localTifError.value = '';
        if (!file) return;
        const isTiff = TIFF_NAME_RE.test(file.name) || TIFF_MIME_RE.test(file.type);
        if (!isTiff) {
            const err = deps.t('georef.errLocalTifType');
            localTifError.value = err;
            deps.message.error(err);
            return;
        }
        if (file.size > MAX_VECTORIZE_BYTES) {
            const err = deps.t('georef.errLocalTifSize');
            localTifError.value = err;
            deps.message.error(err);
            return;
        }
        localTifFile.value = file;
        localTifInfo.value = null;
    };

    const onDragOver = (event: DragEvent): void => {
        event.preventDefault();
        localTifDragging.value = true;
    };

    const onDragLeave = (): void => {
        localTifDragging.value = false;
    };

    const onDrop = (event: DragEvent): void => {
        event.preventDefault();
        localTifDragging.value = false;
        acceptLocalTifFile(event.dataTransfer?.files?.[0]);
    };

    const setInputEl = (el: unknown): void => {
        localTifInput.value = el instanceof HTMLInputElement ? el : null;
    };

    const openPicker = (): void => {
        localTifInput.value?.click();
    };

    const onInput = (event: Event): void => {
        const input = event.target as HTMLInputElement;
        acceptLocalTifFile(input.files?.[0]);
        input.value = '';
    };

    const removeFile = (): void => {
        localTifFile.value = null;
        localTifError.value = '';
        localTifInfo.value = null;
    };

    const reportProgress = (owner: string, fileSize: number) => (detail: GeorefRestoreProgress): void => {
        if (deps.isUnmounted()) return;
        setLoadingProgressDetail({
            loaded: detail.loaded,
            total: detail.phase === 'upload' ? (detail.total ?? fileSize) : detail.total,
            unit: 'bytes',
            label: detail.phase === 'upload' ? '上传数据' : '下载数据',
        }, owner);
    };

    const toEstimate = (result: GeorefFromTiffResult): GeorefEstimateResult => ({
        status: 'success',
        zoom: 0,
        tile_count: 0,
        out_w: result.info.out_w,
        out_h: result.info.out_h,
        resolution_m: result.info.resolution_m,
        ground_width_m: result.info.ground_width_m,
        ground_height_m: result.info.ground_height_m,
        clipped: false,
    });

    const extractFromLocalTif = async (): Promise<void> => {
        const file = localTifFile.value;
        if (!file) {
            const err = deps.t('georef.errLocalTifType');
            localTifError.value = err;
            deps.message.error(err);
            return;
        }
        const gc = deps.gridCols?.value ?? 1;
        const gr = deps.gridRows?.value ?? 1;
        const isTiled = gc * gr > 1;
        extractingLocalTif.value = true;
        localTifError.value = '';
        localTifProgressText.value = deps.t('georef.extractingLocalTif');
        const owner = isTiled ? 'georef-from-tif-grid' : 'georef-from-tif';
        let activeSignal: AbortSignal | null = null;
        try {
            if (isTiled) {
                const gForm = new FormData();
                gForm.append('image', file, file.name);
                gForm.append('grid_cols', String(gc));
                gForm.append('grid_rows', String(gr));
                gForm.append('max_edge', String(localTifMaxEdge.value || 2048));
                gForm.append('overlap_ratio', String(deps.overlapRatio?.value ?? 0.06));
                if (deps.outputBase.value) gForm.append('output_name', deps.outputBase.value);
                const resp = await withImportMask(
                    localTifProgressText.value,
                    (signal) => { activeSignal = signal; return apiGeorefFromGeoTiffGrid(gForm, reportProgress(owner, file.size), signal); },
                    { owner, progress: 0, progressDetail: { loaded: 0, total: file.size, unit: 'bytes', label: '上传数据' } },
                );
                if (deps.isUnmounted() || isGeorefAbortError(null, activeSignal)) return;
                const zipName = `${deps.outputBase.value || safeFileName(file.name.replace(/\.[^.]+$/, ''))}_grid_${gc}x${gr}.zip`;
                triggerBrowserDownload(resp.data, zipName);
                const manifest = await extractGridManifestFromZip(resp.data);
                if (manifest && deps.onGridExported) {
                    deps.onGridExported(new File([resp.data], zipName, { type: 'application/zip' }), manifest);
                }
                deps.message.success(deps.t('georef.gridExportSuccess', { count: gc * gr }));
                return;
            }
            const includePng = localTifExportMode.value !== 'jsonOnly';
            const formData = new FormData();
            formData.append('image', file, file.name);
            formData.append('include_png', includePng ? 'true' : 'false');
            formData.append('max_edge', String(includePng ? localTifMaxEdge.value : 0));
            const result = await withImportMask(
                localTifProgressText.value,
                (signal) => {
                    activeSignal = signal;
                    return apiGeorefFromGeoTiff(formData, reportProgress(owner, file.size), signal);
                },
                {
                    owner,
                    progress: 0,
                    progressDetail: { loaded: 0, total: file.size, unit: 'bytes', label: '上传数据' },
                },
            );
            if (deps.isUnmounted() || isGeorefAbortError(null, activeSignal)) return;

            const fallbackBase = safeFileName(result.metadata_filename.replace(/\.georef\.json$/i, ''));
            const baseName = deps.outputBase.value || fallbackBase;
            const metaBlob = metadataToBlob(result.metadata);
            const pngBlob = includePng && result.image_base64
                ? base64ToBlob(result.image_base64, 'image/png')
                : null;
            const zipBlob = localTifExportMode.value === 'zip' && pngBlob
                ? await createGeorefExportZip({ pngBlob, metaBlob, baseName })
                : null;
            if (deps.isUnmounted()) return;

            localTifInfo.value = {
                crs: result.info.crs,
                nativeW: result.info.native_w,
                nativeH: result.info.native_h,
                outW: result.info.out_w,
                outH: result.info.out_h,
                groundWidthM: result.info.ground_width_m,
                groundHeightM: result.info.ground_height_m,
                resolutionM: result.info.resolution_m,
                hasAlpha: result.info.has_alpha,
                northUpWarped: result.info.north_up_warped,
                resampled: result.info.resampled,
            };

            deps.onExtracted({
                pngBlob,
                metaBlob,
                zipBlob,
                meta: result.metadata,
                baseName,
                estimate: toEstimate(result),
            });

            if (zipBlob) {
                triggerBrowserDownload(zipBlob, `${baseName}.zip`);
                deps.message.success(deps.t('georef.exportZipSuccess'));
            } else if (pngBlob) {
                triggerBrowserDownload(pngBlob, `${baseName}.png`);
                deps.message.success(deps.t('georef.exportSuccess'));
            } else {
                triggerBrowserDownload(metaBlob, `${baseName}.georef.json`);
                deps.message.success(deps.t('georef.extractJsonSuccess'));
            }
        } catch (error) {
            if (deps.isUnmounted() || isGeorefAbortError(error, activeSignal)) return;
            const msg = error instanceof Error ? error.message : deps.t('georef.exportFailed');
            localTifError.value = msg;
            deps.message.error(msg);
        } finally {
            if (!deps.isUnmounted()) {
                extractingLocalTif.value = false;
                localTifProgressText.value = '';
            }
        }
    };

    return {
        sourceMode,
        localTifFile,
        localTifDragging,
        localTifError,
        localTifInput,
        localTifMaxEdge,
        localTifExportMode,
        extractingLocalTif,
        localTifProgressText,
        localTifInfo,
        edgeOptions,
        canExtract,
        summaryText,
        formatFileSize: formatGeorefFileSize,
        selectSourceMode,
        selectExportMode,
        onMaxEdgeChange,
        acceptLocalTifFile,
        onDragOver,
        onDragLeave,
        onDrop,
        setInputEl,
        openPicker,
        onInput,
        removeFile,
        extractFromLocalTif,
    };
}

export type GeorefTiffSourceController = ReturnType<typeof useGeorefTiffSource>;
