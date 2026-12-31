/**
 * 步骤 1 在线底图框选导出与估算 composable（零地图引擎依赖）。
 * 从 GeorefStudio.ts 拆出，使面板实例聚焦四步向导编排且远低于架构行数阈值。
 */
import { computed, reactive, ref, type ComputedRef, type Ref } from 'vue';
import {
    apiGeorefEstimate,
    apiGeorefExport,
    type GeorefEstimateResult,
    type GeorefMetadata,
} from '@/api/georef';
import {
    apiGeorefExportGrid,
    type GeorefBlendMode,
    type GeorefGridManifest,
} from '@/api/georefGrid';
import { extractGridManifestFromZip } from '@common/data-import/utils/georefGridUtils';
import type { DownloadablePreset } from '@common/data-import/utils/basemapTemplate';
import {
    base64ToBlob,
    createGeorefExportZip,
    formatMetric,
    isGeorefAbortError,
    metadataToBlob,
    safeFileName,
} from '@common/data-import/utils/georefTransfer';
import {
    GEOREF_ASPECT_RATIO_PRESETS,
    computeExpectedOutputSize,
    getAspectRatioValue,
    type GeorefAspectRatioId,
} from '@common/data-import/utils/georefAspectRatio';
import { triggerBrowserDownload } from '@common/utils/browserDownload';
import { withImportMask } from '@common/data-import/yieldUi';
import { setLoadingProgressDetail } from '@common/ui/loading';
import type { useMessage } from '@common/shell/useMessage';

export const DEFAULT_GEOREF_BBOX = { minLon: 113.90, minLat: 34.80, maxLon: 113.93, maxLat: 34.82 };
/** 大多数影像底图仅稳定支持至 18 级，19 级及以上在导出前默认拦截提示 */
export const GEOREF_DEFAULT_IMAGERY_MAX_ZOOM = 18;

/** 判断预设是否为 Google 影像源（支持更高缩放层级） */
export function isGoogleImageryPreset(preset: DownloadablePreset | null): boolean {
    if (!preset || preset.isCustom) return false;
    return /google/i.test(preset.id) || /google|谷歌/i.test(preset.label);
}

/** 按后端结构化错误码解析导出失败原因，避免把后端封禁/网络受限误报为「无影像」。 */
export function resolveGeorefExportErrorMessage(
    error: unknown,
    t: (key: string, params?: Record<string, any>) => string,
): string {
    const err = error as {
        message?: string;
        detailCode?: string;
        status?: number;
        originalError?: { response?: { data?: { detail?: { code?: string; upstream_status?: number; message?: string } } } };
    } | null;
    const rawDetail = err?.originalError?.response?.data?.detail;
    const detailCode = String(err?.detailCode || rawDetail?.code || '').trim();
    const upstreamStatus = Number(rawDetail?.upstream_status);

    if (detailCode === 'GEOREF_TIANDITU_BACKEND_BLOCKED') {
        return t('georef.errTiandituBackendBlocked');
    }
    if (detailCode === 'GEOREF_UPSTREAM_BLOCKED') {
        return t('georef.errUpstreamBlocked', {
            status: Number.isFinite(upstreamStatus) && upstreamStatus > 0 ? upstreamStatus : (err?.status || 502),
        });
    }
    if (detailCode === 'GEOREF_UPSTREAM_UNREACHABLE') {
        return t('georef.errUpstreamUnreachable');
    }
    if (detailCode === 'GEOREF_NO_IMAGERY') {
        return t('georef.errNoImagery');
    }
    return err instanceof Error && err.message ? err.message : t('georef.exportFailed');
}

/** 估算当前底图预设可稳定导出的最大瓦片层级 */
export function getGeorefPresetSupportedZoom(preset: DownloadablePreset | null): number {
    if (!preset || preset.isCustom) return GEOREF_DEFAULT_IMAGERY_MAX_ZOOM;
    if (typeof preset.maxZoom === 'number' && Number.isFinite(preset.maxZoom)) {
        return Math.floor(preset.maxZoom);
    }
    if (isGoogleImageryPreset(preset)) return 20;
    return GEOREF_DEFAULT_IMAGERY_MAX_ZOOM;
}

export interface GeorefExportedBundle {
    pngBlob: Blob | null;
    metaBlob: Blob;
    zipBlob: Blob | null;
    meta: GeorefMetadata;
    imageFilename: string;
    metaFilename: string;
}

export interface GeorefEstimateMetrics {
    zoom: number;
    tiles: number;
    width: number;
    height: number;
    res: string;
    groundW: string;
    groundH: string;
}

export interface GeorefExportDeps {
    tileTemplate: ComputedRef<string>;
    activePreset: ComputedRef<DownloadablePreset | null>;
    isBusyExternal: Ref<boolean>;
    isUnmounted: () => boolean;
    onAutoFillSidecar: (metaBlob: Blob, baseName: string) => void;
    onGridExported?: (zipFile: File, manifest: GeorefGridManifest) => void;
    message: ReturnType<typeof useMessage>;
    t: (key: string, params?: Record<string, any>) => string;
}

export function useGeorefExport(deps: GeorefExportDeps) {
    const bbox = reactive({ ...DEFAULT_GEOREF_BBOX });
    const hasExtent = ref(false);
    const aspectRatioId = ref<GeorefAspectRatioId>('1:1');
    const aspectRatioPresets = GEOREF_ASPECT_RATIO_PRESETS;
    const maxEdge = ref<number>(1024);
    const gridCols = ref<number>(1);
    const gridRows = ref<number>(1);
    const overlapRatio = ref<number>(0.06);
    const blendMode = ref<GeorefBlendMode>('auto');
    const subCount = computed(() => Math.max(1, gridCols.value * gridRows.value));
    const isTiled = computed(() => subCount.value > 1);
    const exportFormat = ref<'zip' | 'png'>('zip');
    const estimate = ref<GeorefEstimateResult | null>(null);
    const estimating = ref(false);
    const exporting = ref(false);
    const estimateError = ref('');
    const exported = ref<GeorefExportedBundle | null>(null);
    const outputName = ref('');
    const progressText = ref('');

    let estimateTimer: ReturnType<typeof setTimeout> | null = null;
    let estimateSeq = 0;

    const extentLabel = computed(() => {
        const { minLon, minLat, maxLon, maxLat } = bbox;
        return `${formatMetric(minLon, 5)}, ${formatMetric(minLat, 5)} → ${formatMetric(maxLon, 5)}, ${formatMetric(maxLat, 5)}`;
    });

    const estimateMetrics = computed<GeorefEstimateMetrics | null>(() => {
        const info = estimate.value;
        if (!info) return null;
        return {
            zoom: info.zoom,
            tiles: info.tile_count,
            width: info.out_w,
            height: info.out_h,
            res: formatMetric(info.resolution_m, 2),
            groundW: formatMetric(info.ground_width_m, 0),
            groundH: formatMetric(info.ground_height_m, 0),
        };
    });

    const estimateText = computed(() => {
        const info = estimate.value;
        if (!info) return estimateError.value || '';
        return deps.t('georef.estimate', {
            z: info.zoom,
            tiles: info.tile_count,
            w: info.out_w,
            h: info.out_h,
            res: formatMetric(info.resolution_m, 2),
            gw: formatMetric(info.ground_width_m, 0),
            gh: formatMetric(info.ground_height_m, 0),
        });
    });

    const activeAspectRatio = computed<number | null>(() => getAspectRatioValue(aspectRatioId.value));
    const isFreeAspectRatio = computed(() => aspectRatioId.value === 'free');

    const expectedSize = computed(() => {
        const info = estimate.value;
        if (info?.out_w && info?.out_h) return { width: info.out_w, height: info.out_h };
        return computeExpectedOutputSize(Number(maxEdge.value), activeAspectRatio.value);
    });

    const aspectRatioHint = computed(() => {
        const size = expectedSize.value;
        if (isFreeAspectRatio.value) {
            return deps.t('georef.aspectRatioFreeWarn', { w: size.width, h: size.height });
        }
        return deps.t('georef.aspectRatioPresetHint', {
            ratio: aspectRatioId.value,
            w: size.width,
            h: size.height,
        });
    });

    const outputBase = computed(() => {
        const raw = String(outputName.value || '').trim();
        return raw ? safeFileName(raw) : '';
    });

    const outputSummaryBadge = computed(() => {
        const fmtTag = exportFormat.value === 'zip'
            ? deps.t('georef.formatTagZip')
            : deps.t('georef.formatTagPng');
        const nameTag = outputBase.value || deps.t('georef.autoNameTag');
        return `${fmtTag} · ${nameTag}`;
    });

    const supportedMaxZoom = computed(() =>
        getGeorefPresetSupportedZoom(deps.activePreset.value),
    );

    const isZoomUnsupported = computed(() => {
        const info = estimate.value;
        if (!info) return false;
        return info.zoom > supportedMaxZoom.value;
    });

    const zoomUnsupportedMessage = computed(() => {
        const info = estimate.value;
        if (!info || info.zoom <= supportedMaxZoom.value) return '';
        return deps.t('georef.zoomUnsupportedWarn', {
            z: info.zoom,
            maxZ: supportedMaxZoom.value,
        });
    });

    const canExport = computed(() =>
        hasExtent.value
        && Boolean(deps.tileTemplate.value)
        && !isZoomUnsupported.value
        && !exporting.value
        && !deps.isBusyExternal.value,
    );

    const selectAspectRatio = (id: GeorefAspectRatioId): void => {
        aspectRatioId.value = id;
    };

    const selectExportFormat = (fmt: 'zip' | 'png'): void => {
        exportFormat.value = fmt;
    };

    const setGridPreset = (cols: number, rows: number): void => {
        gridCols.value = Math.max(1, Math.min(4, Math.floor(cols)));
        gridRows.value = Math.max(1, Math.min(4, Math.floor(rows)));
        scheduleEstimate(0);
    };

    const setOverlapRatio = (ratio: number): void => {
        overlapRatio.value = Math.max(0, Math.min(0.2, Number(ratio) || 0));
        scheduleEstimate(0);
    };

    const setBlendMode = (mode: GeorefBlendMode): void => {
        blendMode.value = mode;
    };

    const refreshEstimate = async (): Promise<void> => {
        const seq = ++estimateSeq;
        if (!hasExtent.value) {
            estimate.value = null;
            estimateError.value = '';
            estimating.value = false;
            return;
        }
        estimating.value = true;
        estimateError.value = '';
        try {
            const box = [bbox.minLon, bbox.minLat, bbox.maxLon, bbox.maxLat];
            const result = await apiGeorefEstimate(
                box,
                Number(maxEdge.value),
                deps.activePreset.value?.maxZoom,
                aspectRatioId.value,
                isTiled.value ? { cols: gridCols.value, rows: gridRows.value, overlapRatio: overlapRatio.value } : undefined,
            );
            if (seq !== estimateSeq || deps.isUnmounted()) return;
            estimate.value = result?.status === 'success' ? result : null;
        } catch (error) {
            if (seq !== estimateSeq || deps.isUnmounted()) return;
            estimate.value = null;
            estimateError.value = error instanceof Error ? error.message : deps.t('georef.estimateFailed');
        } finally {
            if (seq === estimateSeq && !deps.isUnmounted()) {
                estimating.value = false;
            }
        }
    };

    const scheduleEstimate = (delay = 350): void => {
        if (deps.isUnmounted()) return;
        if (estimateTimer !== null) clearTimeout(estimateTimer);
        estimateTimer = setTimeout(() => {
            estimateTimer = null;
            if (deps.isUnmounted()) return;
            void refreshEstimate();
        }, delay);
    };

    const applyExtentFromPicker = (payload: { extent?: number[] }): void => {
        const extent = payload?.extent;
        if (!Array.isArray(extent) || extent.length < 4) return;
        const [minLon, minLat, maxLon, maxLat] = extent;
        if (![minLon, minLat, maxLon, maxLat].every((value) => Number.isFinite(value))) return;
        bbox.minLon = minLon;
        bbox.minLat = minLat;
        bbox.maxLon = maxLon;
        bbox.maxLat = maxLat;
        hasExtent.value = true;
        scheduleEstimate(0);
    };

    const clearExtent = (): void => {
        Object.assign(bbox, DEFAULT_GEOREF_BBOX);
        hasExtent.value = false;
        estimate.value = null;
        estimateError.value = '';
    };

    const onEdgeChange = (value: string | number): void => {
        const parsed = Number(value);
        maxEdge.value = parsed === 1024 || parsed === 1536 || parsed === 2048 ? parsed : 1024;
        scheduleEstimate(0);
    };

    /** 由自有 GeoTIFF 提取分支回写导出包、范围与尺寸估算。 */
    const setExtractedExport = (payload: {
        pngBlob: Blob | null;
        metaBlob: Blob;
        zipBlob: Blob | null;
        meta: GeorefMetadata;
        baseName: string;
        estimate: GeorefEstimateResult;
    }): void => {
        exported.value = {
            pngBlob: payload.pngBlob,
            metaBlob: payload.metaBlob,
            zipBlob: payload.zipBlob,
            meta: payload.meta,
            imageFilename: payload.baseName,
            metaFilename: payload.baseName,
        };
        if (Array.isArray(payload.meta.bbox_4326) && payload.meta.bbox_4326.length === 4) {
            const [minLon, minLat, maxLon, maxLat] = payload.meta.bbox_4326;
            Object.assign(bbox, { minLon, minLat, maxLon, maxLat });
            hasExtent.value = true;
        }
        estimate.value = payload.estimate;
        estimateError.value = '';
    };

    const exportPng = async (): Promise<void> => {
        if (!hasExtent.value) {
            deps.message.error(deps.t('georef.errNoExtent'));
            return;
        }
        const template = deps.tileTemplate.value;
        if (!template) {
            deps.message.error(deps.t('georef.errNoTemplate'));
            return;
        }
        if (isZoomUnsupported.value) {
            deps.message.warning(zoomUnsupportedMessage.value);
            return;
        }
        exporting.value = true;
        progressText.value = deps.t('georef.exporting', {
            tiles: estimate.value?.tile_count ?? '?',
        });
        let activeSignal: AbortSignal | null = null;
        try {
            const maxZoom = deps.activePreset.value?.maxZoom;
            if (isTiled.value) {
                const gridOwner = 'georef-export-grid';
                const resp = await withImportMask(progressText.value, (signal) => {
                    activeSignal = signal;
                    return apiGeorefExportGrid({
                        tile_url_template: template,
                        bbox: [bbox.minLon, bbox.minLat, bbox.maxLon, bbox.maxLat],
                        bbox_crs: 'EPSG:4326',
                        max_edge: Number(maxEdge.value),
                        ...(maxZoom !== undefined ? { max_zoom: maxZoom } : {}),
                        aspect_ratio: aspectRatioId.value,
                        basemap_name: deps.activePreset.value?.label || '',
                        grid_cols: gridCols.value,
                        grid_rows: gridRows.value,
                        overlap_ratio: overlapRatio.value,
                        output_name: outputBase.value || undefined,
                    }, (detail) => {
                        if (deps.isUnmounted()) return;
                        setLoadingProgressDetail({ loaded: detail.loaded, total: detail.total, unit: 'bytes', label: '下载数据' }, gridOwner);
                    }, signal);
                }, { owner: gridOwner, progress: 0, progressDetail: { loaded: 0, unit: 'bytes', label: '下载数据' } });
                if (deps.isUnmounted() || isGeorefAbortError(null, activeSignal)) return;
                const zipName = `${outputBase.value || safeFileName(deps.activePreset.value?.label || 'georef')}_grid_${gridCols.value}x${gridRows.value}.zip`;
                triggerBrowserDownload(resp.data, zipName);
                const manifest = await extractGridManifestFromZip(resp.data);
                if (manifest && deps.onGridExported) {
                    deps.onGridExported(new File([resp.data], zipName, { type: 'application/zip' }), manifest);
                }
                deps.message.success(deps.t('georef.gridExportSuccess', { count: subCount.value }));
                return;
            }
            const georefOwner = 'georef-export';
            const result = await withImportMask(progressText.value, (signal) => {
                activeSignal = signal;
                return apiGeorefExport({
                    tile_url_template: template,
                    bbox: [bbox.minLon, bbox.minLat, bbox.maxLon, bbox.maxLat],
                    bbox_crs: 'EPSG:4326',
                    max_edge: Number(maxEdge.value),
                    ...(maxZoom !== undefined ? { max_zoom: maxZoom } : {}),
                    aspect_ratio: aspectRatioId.value,
                    basemap_name: deps.activePreset.value?.label || '',
                }, (detail) => {
                    if (deps.isUnmounted()) return;
                    setLoadingProgressDetail({
                        loaded: detail.loaded,
                        total: detail.total,
                        unit: 'bytes',
                        label: '下载数据',
                    }, georefOwner);
                }, signal);
            }, {
                owner: georefOwner,
                progress: 0,
                progressDetail: { loaded: 0, unit: 'bytes', label: '下载数据' },
            });
            if (deps.isUnmounted() || isGeorefAbortError(null, activeSignal)) return;
            if (
                typeof result.info?.planned_zoom === 'number'
                && result.info.zoom < result.info.planned_zoom
            ) {
                deps.message.warning(
                    `所选底图在 z${result.info.planned_zoom} 无有效影像，已自动回退至 z${result.info.zoom} 导出`,
                );
            }
            const fallbackBase = safeFileName(result.image_filename.replace(/\.png$/i, ''));
            const base = outputBase.value || fallbackBase;
            const pngBlob = base64ToBlob(result.image_base64, 'image/png');
            const metaBlob = metadataToBlob(result.metadata);
            const zipBlob = exportFormat.value === 'zip'
                ? await createGeorefExportZip({ pngBlob, metaBlob, baseName: base })
                : null;
            if (deps.isUnmounted()) return;

            exported.value = {
                pngBlob,
                metaBlob,
                zipBlob,
                meta: result.metadata,
                imageFilename: base,
                metaFilename: base,
            };
            deps.onAutoFillSidecar(metaBlob, base);
            if (zipBlob) {
                triggerBrowserDownload(zipBlob, `${base}.zip`);
                deps.message.success(deps.t('georef.exportZipSuccess'));
            } else {
                triggerBrowserDownload(pngBlob, `${base}.png`);
                deps.message.success(deps.t('georef.exportSuccess'));
            }
        } catch (error) {
            if (deps.isUnmounted() || isGeorefAbortError(error, activeSignal)) return;
            deps.message.error(resolveGeorefExportErrorMessage(error, deps.t));
        } finally {
            if (!deps.isUnmounted()) {
                exporting.value = false;
                progressText.value = '';
            }
        }
    };

    const downloadZip = async (): Promise<void> => {
        const current = exported.value;
        if (!current?.pngBlob) return;
        const blob = current.zipBlob ?? await createGeorefExportZip({
            pngBlob: current.pngBlob,
            metaBlob: current.metaBlob,
            baseName: current.imageFilename,
        });
        current.zipBlob = blob;
        triggerBrowserDownload(blob, `${current.imageFilename}.zip`);
    };

    const downloadPngOnly = (): void => {
        const current = exported.value;
        if (!current?.pngBlob) return;
        triggerBrowserDownload(current.pngBlob, `${current.imageFilename}.png`);
    };

    const downloadSidecar = (): void => {
        const current = exported.value;
        if (!current) return;
        triggerBrowserDownload(current.metaBlob, `${current.metaFilename}.georef.json`);
    };

    const dispose = (): void => {
        estimateSeq += 1;
        if (estimateTimer !== null) {
            clearTimeout(estimateTimer);
            estimateTimer = null;
        }
    };

    return {
        bbox,
        hasExtent,
        aspectRatioId,
        aspectRatioPresets,
        maxEdge,
        gridCols,
        gridRows,
        overlapRatio,
        blendMode,
        subCount,
        isTiled,
        exportFormat,
        estimate,
        estimating,
        exporting,
        estimateError,
        exported,
        outputName,
        progressText,
        extentLabel,
        estimateMetrics,
        estimateText,
        activeAspectRatio,
        isFreeAspectRatio,
        expectedSize,
        aspectRatioHint,
        outputBase,
        outputSummaryBadge,
        supportedMaxZoom,
        isZoomUnsupported,
        zoomUnsupportedMessage,
        canExport,
        selectAspectRatio,
        selectExportFormat,
        setGridPreset,
        setOverlapRatio,
        setBlendMode,
        scheduleEstimate,
        refreshEstimate,
        applyExtentFromPicker,
        clearExtent,
        onEdgeChange,
        setExtractedExport,
        exportPng,
        downloadZip,
        downloadPngOnly,
        downloadSidecar,
        dispose,
    };
}

export type GeorefExportController = ReturnType<typeof useGeorefExport>;
