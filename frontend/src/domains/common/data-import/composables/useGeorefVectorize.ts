/**
 * 影像矢量化工作台状态机 composable（零地图引擎依赖）。
 * 负责文件接收、两阶段预检防竞态、色卡勾选/改名/合并/拆分、
 * 与栅格回注产物直连衔接、双阶段进度上报及 `restore-ready` 自动上图分发。
 */
import { computed, ref, type ComputedRef, type Ref } from 'vue';
import {
    apiGeorefVectorize,
    apiGeorefVectorizeInspect,
    type GeorefRestoreProgress,
    type GeorefVectorizeClassStat,
    type GeorefVectorizeInspectResult,
} from '@/api/georef';
import {
    filenameFromDisposition,
    readFileAsText,
    safeFileName,
} from '@common/data-import/utils/georefTransfer';
import { triggerBrowserDownload } from '@common/utils/browserDownload';
import { withImportMask } from '@common/data-import/yieldUi';
import { setLoadingProgressDetail } from '@common/ui/loading';
import type { useMessage } from '@common/shell/useMessage';
import {
    formatGeorefFileSize,
    validateGeorefUploadFile,
} from '../utils/georefPromptBuilder';
import {
    DEFAULT_VECTORIZE_COLOR_TOLERANCE,
    DEFAULT_VECTORIZE_SIMPLIFY_PX,
    buildSwatchGroupsFromPalette,
    buildVectorizeConfigPayload,
    buildVectorizedPresentation,
    buildVectorizedPresentationFromGeoJsonText,
    formatAreaMetric,
    mergeSwatchGroups,
    parseVectorizeClassHeader,
    resolveAlphaPresetDefaults,
    splitColorFromGroup,
    type GeorefRestoreReadyPayload,
    type VectorizeSwatchGroup,
} from '../utils/georefVectorizeUtils';

export interface GeorefVectorizeResultSummary {
    featureCount: number;
    repairedCount: number;
    totalAreaM2: number;
    mode: string;
    filename: string;
    classes: GeorefVectorizeClassStat[];
}

export interface GeorefVectorizeDeps {
    outputBase: ComputedRef<string>;
    isUnmounted: () => boolean;
    onVectorReady: (payload: GeorefRestoreReadyPayload) => void;
    message: ReturnType<typeof useMessage>;
    t: (key: string, params?: Record<string, any>) => string;
}

export function useGeorefVectorize(deps: GeorefVectorizeDeps) {
    const imageFile: Ref<File | null> = ref(null);
    const sidecarFile: Ref<File | null> = ref(null);
    const sidecarAutoFilled = ref(false);
    const imageDragging = ref(false);
    const sidecarDragging = ref(false);
    const fileError = ref('');
    const inspectError = ref('');
    const inspecting = ref(false);
    const inspectResult: Ref<GeorefVectorizeInspectResult | null> = ref(null);

    const extractMode = ref<'alpha' | 'color_classes'>('color_classes');
    const alphaClassId = ref('foreground');
    const alphaClassCn = ref('');
    const alphaClassCustomized = ref(false);
    const alphaThreshold = ref(128);

    const swatchGroups: Ref<VectorizeSwatchGroup[]> = ref([]);
    const advancedOpen = ref(false);
    const minAreaM2 = ref(5);
    const simplifyPx = ref(DEFAULT_VECTORIZE_SIMPLIFY_PX);
    /** 默认 22，与后端 DEFAULT_COLOR_TOLERANCE 一致（防浅色底图建筑被邻近背景吞没） */
    const colorTolerance = ref(DEFAULT_VECTORIZE_COLOR_TOLERANCE);
    const morphClean = ref(true);
    const smoothContour = ref(true);
    const keepHoles = ref(true);
    const connectivity = ref<4 | 8>(8);

    const vectorizing = ref(false);
    const progressText = ref('');
    const resultSummary: Ref<GeorefVectorizeResultSummary | null> = ref(null);

    let inspectSeq = 0;
    let inspectAbort: AbortController | null = null;
    let vectorizeAbortController: AbortController | null = null;

    const selectedSwatchCount = computed(
        () => swatchGroups.value.filter((group) => group.selected).length,
    );

    const needsSidecar = computed(() => {
        const info = inspectResult.value;
        if (!info) return false;
        return !info.has_georef || info.georef_source === 'sidecar';
    });

    const canVectorize = computed(() => {
        const info = inspectResult.value;
        if (!imageFile.value || !info || !info.has_georef) return false;
        if (inspecting.value || vectorizing.value) return false;
        if (extractMode.value === 'alpha') return Boolean(info.has_alpha);
        return selectedSwatchCount.value > 0;
    });

    const cancelPendingInspect = (): void => {
        inspectSeq += 1;
        inspectAbort?.abort();
        inspectAbort = null;
    };

    const cancelPendingVectorize = (): void => {
        vectorizeAbortController?.abort();
        vectorizeAbortController = null;
    };

    /** 调用后端 `/api/georef/vectorize/inspect`（带序号防竞态与取消句柄）。 */
    const runInspect = async (): Promise<void> => {
        const file = imageFile.value;
        if (!file) {
            cancelPendingInspect();
            inspectResult.value = null;
            inspectError.value = '';
            swatchGroups.value = [];
            inspecting.value = false;
            return;
        }
        cancelPendingInspect();
        const seq = inspectSeq;
        const controller = new AbortController();
        inspectAbort = controller;
        inspecting.value = true;
        inspectError.value = '';
        resultSummary.value = null;

        try {
            const formData = new FormData();
            formData.append('image', file, file.name);
            if (sidecarFile.value) {
                const text = await readFileAsText(sidecarFile.value);
                formData.append(
                    'metadata',
                    new Blob([text], { type: 'application/json' }),
                    sidecarFile.value.name,
                );
            }
            const info = await apiGeorefVectorizeInspect(
                formData,
                { max_colors: 12 },
                controller.signal,
            );
            if (seq !== inspectSeq || deps.isUnmounted()) return;
            inspectResult.value = info;
            extractMode.value = info.has_alpha ? 'alpha' : 'color_classes';
            swatchGroups.value = buildSwatchGroupsFromPalette(
                info.palette || [],
                deps.t('georef.vectorizeClassPrefix'),
            );
            if (!alphaClassCustomized.value && !alphaClassCn.value) {
                alphaClassCn.value = deps.t('georef.vectorizeAlphaDefaultName');
            }
        } catch (error) {
            if (seq !== inspectSeq || deps.isUnmounted()) return;
            if (controller.signal.aborted) return;
            inspectResult.value = null;
            swatchGroups.value = [];
            inspectError.value = error instanceof Error
                ? error.message
                : deps.t('georef.vectorizeInspectFailed');
        } finally {
            if (seq === inspectSeq && !deps.isUnmounted()) {
                inspecting.value = false;
                inspectAbort = null;
            }
        }
    };

    const acceptImageFile = (file: File | undefined): void => {
        fileError.value = '';
        if (!file) return;
        const check = validateGeorefUploadFile({
            kind: 'image',
            file,
            restoreMode: 'vectorize',
            t: deps.t,
        });
        if (!check.ok) {
            fileError.value = check.error;
            deps.message.error(check.error);
            return;
        }
        imageFile.value = file;
        resultSummary.value = null;
        void runInspect();
    };

    const acceptSidecarFile = (file: File | undefined): void => {
        fileError.value = '';
        if (!file) return;
        const check = validateGeorefUploadFile({
            kind: 'sidecar',
            file,
            restoreMode: 'vectorize',
            t: deps.t,
        });
        if (!check.ok) {
            fileError.value = check.error;
            deps.message.error(check.error);
            return;
        }
        sidecarFile.value = file;
        sidecarAutoFilled.value = false;
        if (imageFile.value) void runInspect();
    };

    const removeImage = (): void => {
        cancelPendingInspect();
        imageFile.value = null;
        inspectResult.value = null;
        inspectError.value = '';
        fileError.value = '';
        swatchGroups.value = [];
        resultSummary.value = null;
        inspecting.value = false;
    };

    const removeSidecar = (): void => {
        sidecarFile.value = null;
        sidecarAutoFilled.value = false;
        fileError.value = '';
        if (imageFile.value) void runInspect();
    };

    /** 从栅格回注结果一键带入内存 GeoTIFF（及当前 sidecar），零重复拖拽。 */
    const loadFromRestoredRaster = (file: File, sidecar?: File | null): void => {
        fileError.value = '';
        resultSummary.value = null;
        imageFile.value = file;
        if (sidecar) {
            sidecarFile.value = sidecar;
            sidecarAutoFilled.value = true;
        } else {
            sidecarFile.value = null;
            sidecarAutoFilled.value = false;
        }
        void runInspect();
    };

    /** 继承 Step 1 导出的自动 sidecar（若用户未手动接管）。 */
    const syncAutoSidecar = (file: File | null): void => {
        if (!file) return;
        if (!sidecarFile.value || sidecarAutoFilled.value) {
            sidecarFile.value = file;
            sidecarAutoFilled.value = true;
            if (imageFile.value && inspectResult.value && !inspectResult.value.has_georef) {
                void runInspect();
            }
        }
    };

    /** 同步 Step 2 提示词方向预设为 Alpha 前景默认语义类别（未手改时生效）。 */
    const applyPromptPresetDefaults = (presetId: string): void => {
        if (alphaClassCustomized.value) return;
        const hit = resolveAlphaPresetDefaults(presetId, deps.t);
        if (hit) {
            alphaClassId.value = hit.classId;
            alphaClassCn.value = hit.classCn;
        } else if (!alphaClassCn.value) {
            alphaClassId.value = 'foreground';
            alphaClassCn.value = deps.t('georef.vectorizeAlphaDefaultName');
        }
    };

    const setExtractMode = (mode: 'alpha' | 'color_classes'): void => {
        if (mode === 'alpha' && inspectResult.value && !inspectResult.value.has_alpha) return;
        extractMode.value = mode;
    };

    const setAlphaClassCn = (value: string): void => {
        alphaClassCustomized.value = true;
        alphaClassCn.value = value;
    };

    const setAlphaClassId = (value: string): void => {
        alphaClassCustomized.value = true;
        alphaClassId.value = value;
    };

    const toggleSwatchSelected = (id: string): void => {
        swatchGroups.value = swatchGroups.value.map((group) =>
            group.id === id ? { ...group, selected: !group.selected } : group,
        );
    };

    const selectAllSwatches = (): void => {
        swatchGroups.value = swatchGroups.value.map((group) => ({ ...group, selected: true }));
    };

    const clearAllSwatches = (): void => {
        swatchGroups.value = swatchGroups.value.map((group) => ({ ...group, selected: false }));
    };

    const updateSwatchClassCn = (id: string, value: string): void => {
        swatchGroups.value = swatchGroups.value.map((group) =>
            group.id === id ? { ...group, classCn: value } : group,
        );
    };

    const updateSwatchClassId = (id: string, value: string): void => {
        swatchGroups.value = swatchGroups.value.map((group) =>
            group.id === id ? { ...group, classId: value } : group,
        );
    };

    const mergeGroupInto = (sourceId: string, targetId: string): void => {
        if (!targetId || sourceId === targetId) return;
        swatchGroups.value = mergeSwatchGroups(swatchGroups.value, sourceId, targetId);
    };

    const splitSwatchColor = (groupId: string, hex: string): void => {
        swatchGroups.value = splitColorFromGroup(
            swatchGroups.value,
            groupId,
            hex,
            deps.t('georef.vectorizeClassPrefix'),
        );
    };

    const reportProgress = (owner: string, fileSize: number) => (detail: GeorefRestoreProgress): void => {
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

    const executeVectorize = async (): Promise<void> => {
        const file = imageFile.value;
        const info = inspectResult.value;
        if (!file || !info?.has_georef || !canVectorize.value) return;

        cancelPendingVectorize();
        const controller = new AbortController();
        vectorizeAbortController = controller;
        vectorizing.value = true;
        progressText.value = deps.t('georef.vectorizeProcessing');
        try {
            const config = buildVectorizeConfigPayload({
                mode: extractMode.value,
                alphaThreshold: alphaThreshold.value,
                alphaClassId: alphaClassId.value,
                alphaClassCn: alphaClassCn.value,
                swatchGroups: swatchGroups.value,
                colorTolerance: colorTolerance.value,
                morphClean: morphClean.value,
                smoothContour: smoothContour.value,
                keepHoles: keepHoles.value,
                minAreaM2: minAreaM2.value,
                simplifyPx: simplifyPx.value,
                connectivity: connectivity.value,
            });
            const formData = new FormData();
            formData.append('image', file, file.name);
            if (info.georef_source !== 'geotiff' && sidecarFile.value) {
                const text = await readFileAsText(sidecarFile.value);
                formData.append(
                    'metadata',
                    new Blob([text], { type: 'application/json' }),
                    sidecarFile.value.name,
                );
            }
            formData.append('config', JSON.stringify(config));

            const owner = 'georef-vectorize';
            const response = await withImportMask(
                progressText.value,
                () => apiGeorefVectorize(formData, reportProgress(owner, file.size), controller.signal),
                {
                    owner,
                    progress: 0,
                    progressDetail: { loaded: 0, total: file.size, unit: 'bytes', label: '上传数据' },
                },
            );
            if (deps.isUnmounted() || controller.signal.aborted) return;

            const headers = response.headers as Record<string, any>;
            const fallbackName = filenameFromDisposition(
                headers['content-disposition'],
                `${safeFileName(file.name.replace(/\.[^.]+$/, ''))}_vectorized.geojson`,
            );
            const filename = deps.outputBase.value ? `${deps.outputBase.value}.geojson` : fallbackName;
            const featureCount = Number(headers['x-georef-feature-count']) || 0;
            const repairedCount = Number(headers['x-georef-repaired-features']) || 0;
            const totalAreaM2 = Number(headers['x-georef-vectorize-total-area']) || 0;
            const mode = String(headers['x-georef-vectorize-mode'] || extractMode.value);
            const classes = parseVectorizeClassHeader(headers['x-georef-vectorize-classes']);

            if (featureCount <= 0) {
                resultSummary.value = {
                    featureCount: 0,
                    repairedCount,
                    totalAreaM2: 0,
                    mode,
                    filename,
                    classes,
                };
                deps.message.warning(deps.t('georef.vectorizeEmptyWarning'));
                return;
            }

            triggerBrowserDownload(response.data, filename);
            const presentation =
                buildVectorizedPresentation(classes)
                ?? (typeof response.data?.text === 'function'
                    ? buildVectorizedPresentationFromGeoJsonText(await response.data.text())
                    : undefined);
            if (deps.isUnmounted() || controller.signal.aborted) return;
            deps.onVectorReady({
                blob: response.data,
                filename,
                kind: 'geojson',
                presentation,
                intake: {
                    name: filename,
                    origin: 'georef',
                    type: 'geojson',
                    content: response.data,
                    ...(presentation ? { presentation } : {}),
                },
            });
            resultSummary.value = {
                featureCount,
                repairedCount,
                totalAreaM2,
                mode,
                filename,
                classes,
            };
            deps.message.success(deps.t('georef.vectorizeSuccess'));
        } catch (error) {
            if (deps.isUnmounted() || controller.signal.aborted) return;
            deps.message.error(
                error instanceof Error ? error.message : deps.t('georef.vectorizeFailed'),
            );
        } finally {
            if (vectorizeAbortController === controller) {
                vectorizeAbortController = null;
            }
            if (!deps.isUnmounted()) {
                vectorizing.value = false;
                progressText.value = '';
            }
        }
    };

    const dispose = (): void => {
        cancelPendingInspect();
        cancelPendingVectorize();
    };

    return {
        imageFile,
        sidecarFile,
        sidecarAutoFilled,
        imageDragging,
        sidecarDragging,
        fileError,
        inspectError,
        inspecting,
        inspectResult,
        extractMode,
        alphaClassId,
        alphaClassCn,
        alphaThreshold,
        swatchGroups,
        selectedSwatchCount,
        advancedOpen,
        minAreaM2,
        simplifyPx,
        colorTolerance,
        morphClean,
        smoothContour,
        keepHoles,
        connectivity,
        vectorizing,
        progressText,
        resultSummary,
        needsSidecar,
        canVectorize,
        formatFileSize: formatGeorefFileSize,
        formatAreaMetric,
        acceptImageFile,
        acceptSidecarFile,
        removeImage,
        removeSidecar,
        loadFromRestoredRaster,
        syncAutoSidecar,
        applyPromptPresetDefaults,
        setExtractMode,
        setAlphaClassCn,
        setAlphaClassId,
        toggleSwatchSelected,
        selectAllSwatches,
        clearAllSwatches,
        updateSwatchClassCn,
        updateSwatchClassId,
        mergeGroupInto,
        splitSwatchColor,
        executeVectorize,
        dispose,
    };
}

export type GeorefVectorizeController = ReturnType<typeof useGeorefVectorize>;
