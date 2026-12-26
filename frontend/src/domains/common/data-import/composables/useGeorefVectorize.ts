/**
 * 影像矢量化工作台状态机 composable（零地图引擎依赖）。
 * 负责本地文件接收或步骤 3 后端暂存 `raster_id` 零上传复用、两阶段预检防竞态、
 * 四模式（指定 RGB 直提 / 纯色地块实例 / 透明前景 / 主色色板）状态管理与自动分色上图。
 */
import { computed, ref, type ComputedRef, type Ref } from 'vue';
import {
    apiGeorefVectorize,
    apiGeorefVectorizeInspect,
    type GeorefRestoreProgress,
    type GeorefVectorizeClassStat,
    type GeorefVectorizeInspectResult,
    type GeorefVectorizeMode,
} from '@/api/georef';
import {
    extractSidecarFromZipFile,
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
    DEFAULT_PARCEL_BORDER_EXPAND_PX,
    DEFAULT_PARCEL_BORDER_MAX_V,
    DEFAULT_PARCEL_FLAT_TOL,
    DEFAULT_PARCEL_MIN_SATURATION,
    DEFAULT_RGB_DIRECT_COLOR_TOLERANCE,
    DEFAULT_RGB_DIRECT_SIMPLIFY_PX,
    DEFAULT_VECTORIZE_COLOR_TOLERANCE,
    DEFAULT_VECTORIZE_SIMPLIFY_PX,
    buildLandCoverDirectRgbRules,
    buildSingleExtractDirectRgbRules,
    buildSwatchGroupsFromPalette,
    buildVectorizeConfigPayload,
    buildVectorizedPresentation,
    buildVectorizedPresentationFromGeoJsonText,
    formatAreaMetric,
    parseVectorizeClassHeader,
    resolveAlphaPresetDefaults,
    type GeorefRestoreReadyPayload,
} from '../utils/georefVectorizeUtils';
import { resolveGeorefPromptPreset } from '../utils/georefPromptPresets';
import { useGeorefVectorizeRules } from './useGeorefVectorizeRules';

export interface StagedVectorizeSource {
    rasterId: string;
    filename: string;
    sizeBytes: number;
    width: number;
    height: number;
}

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
    const stagedRaster: Ref<StagedVectorizeSource | null> = ref(null);
    const sidecarFile: Ref<File | null> = ref(null);
    const sidecarAutoFilled = ref(false);
    const imageDragging = ref(false);
    const sidecarDragging = ref(false);
    const fileError = ref('');
    const inspectError = ref('');
    const inspecting = ref(false);
    const inspectResult: Ref<GeorefVectorizeInspectResult | null> = ref(null);

    const extractMode = ref<GeorefVectorizeMode>('color_classes');
    let preferredModeLocked = false;
    const alphaClassId = ref('foreground');
    const alphaClassCn = ref('');
    const alphaClassCustomized = ref(false);
    const alphaThreshold = ref(128);

    const rules = useGeorefVectorizeRules({ inspectResult, t: deps.t });
    const { swatchGroups, selectedSwatchCount, directRgbRules, selectedDirectRgbCount } = rules;
    const parcelClassId = ref('cropland');
    const parcelClassCn = ref('');
    const parcelMinSaturation = ref(DEFAULT_PARCEL_MIN_SATURATION);
    const parcelFlatTol = ref(DEFAULT_PARCEL_FLAT_TOL);
    const parcelBorderMaxV = ref(DEFAULT_PARCEL_BORDER_MAX_V);
    const parcelBorderExpandPx = ref(DEFAULT_PARCEL_BORDER_EXPAND_PX);

    const advancedOpen = ref(false);
    const minAreaM2 = ref(5);
    const simplifyPx = ref(DEFAULT_VECTORIZE_SIMPLIFY_PX);
    const colorTolerance = ref(DEFAULT_VECTORIZE_COLOR_TOLERANCE);
    const morphClean = ref(true);
    const smoothContour = ref(true);
    const keepHoles = ref(true);
    const seamless = ref(false);
    const connectivity = ref<4 | 8>(8);

    const vectorizing = ref(false);
    const progressText = ref('');
    const resultSummary: Ref<GeorefVectorizeResultSummary | null> = ref(null);

    let inspectSeq = 0;
    let inspectAbort: AbortController | null = null;
    let vectorizeAbortController: AbortController | null = null;

    const needsSidecar = computed(() => {
        if (stagedRaster.value) return false;
        const info = inspectResult.value;
        if (!info) return false;
        return !info.has_georef || info.georef_source === 'sidecar';
    });

    const hasSource = computed(() => Boolean(stagedRaster.value || imageFile.value));

    const canVectorize = computed(() => {
        const info = inspectResult.value;
        if (!hasSource.value || !info || !info.has_georef) return false;
        if (inspecting.value || vectorizing.value) return false;
        if (extractMode.value === 'alpha') return Boolean(info.has_alpha);
        if (extractMode.value === 'rgb_direct') return selectedDirectRgbCount.value > 0;
        if (extractMode.value === 'parcel_instances') return true;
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

    /** 调用后端 `/api/georef/vectorize/inspect`（支持 `raster_id` 零上传预检）。 */
    const runInspect = async (): Promise<void> => {
        const staged = stagedRaster.value;
        const file = imageFile.value;
        if (!staged && !file) {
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
            if (staged) {
                formData.append('raster_id', staged.rasterId);
            } else if (file) {
                formData.append('image', file, file.name);
                if (sidecarFile.value) {
                    const text = await readFileAsText(sidecarFile.value);
                    formData.append(
                        'metadata',
                        new Blob([text], { type: 'application/json' }),
                        sidecarFile.value.name,
                    );
                }
            }
            const info = await apiGeorefVectorizeInspect(
                formData,
                { max_colors: 12 },
                controller.signal,
            );
            if (seq !== inspectSeq || deps.isUnmounted()) return;
            inspectResult.value = info;
            swatchGroups.value = buildSwatchGroupsFromPalette(
                info.palette || [],
                deps.t('georef.vectorizeClassPrefix'),
            );
            if (!alphaClassCustomized.value && !alphaClassCn.value) {
                alphaClassCn.value = deps.t('georef.vectorizeAlphaDefaultName');
            }
            if (!parcelClassCn.value) {
                parcelClassCn.value = deps.t('georef.vectorizeParcelDefaultName');
            }
            // 保留已由 Step 2 预设或用户显式选择的直提/地块模式；否则按透明通道智能切换
            if (!preferredModeLocked) {
                extractMode.value = info.has_alpha ? 'alpha' : 'color_classes';
            } else if (extractMode.value === 'alpha' && !info.has_alpha) {
                extractMode.value = 'color_classes';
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
        stagedRaster.value = null;
        imageFile.value = file;
        resultSummary.value = null;
        void runInspect();
    };

    const acceptSidecarFile = async (file: File | undefined): Promise<void> => {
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
        if (/\.zip$/i.test(file.name)) {
            const extracted = await extractSidecarFromZipFile(file);
            if (!extracted) {
                const errMsg = deps.t('georef.errSidecarZipEmpty');
                fileError.value = errMsg;
                deps.message.error(errMsg);
                return;
            }
            sidecarFile.value = extracted;
            sidecarAutoFilled.value = false;
            deps.message.success(deps.t('georef.sidecarZipExtracted', { name: extracted.name }));
        } else {
            sidecarFile.value = file;
            sidecarAutoFilled.value = false;
        }
        if (imageFile.value && !stagedRaster.value) void runInspect();
    };

    const removeImage = (): void => {
        cancelPendingInspect();
        imageFile.value = null;
        stagedRaster.value = null;
        inspectResult.value = null;
        inspectError.value = '';
        fileError.value = '';
        swatchGroups.value = [];
        resultSummary.value = null;
        inspecting.value = false;
    };

    const clearStagedRaster = (): void => {
        cancelPendingInspect();
        stagedRaster.value = null;
        inspectResult.value = null;
        inspectError.value = '';
        swatchGroups.value = [];
        resultSummary.value = null;
        inspecting.value = false;
    };

    const removeSidecar = (): void => {
        sidecarFile.value = null;
        sidecarAutoFilled.value = false;
        fileError.value = '';
        if (imageFile.value && !stagedRaster.value) void runInspect();
    };

    /** 步骤 3 后端暂存 GeoTIFF 零上传直连预检。 */
    const loadFromStagedRaster = (staged: StagedVectorizeSource): void => {
        fileError.value = '';
        resultSummary.value = null;
        imageFile.value = null;
        sidecarFile.value = null;
        sidecarAutoFilled.value = false;
        stagedRaster.value = { ...staged };
        void runInspect();
    };

    /** 本地 GeoTIFF 一键带入（保留向后兼容与单测覆盖）。 */
    const loadFromRestoredRaster = (file: File, sidecar?: File | null): void => {
        fileError.value = '';
        resultSummary.value = null;
        stagedRaster.value = null;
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

    const syncAutoSidecar = (file: File | null): void => {
        if (!file || stagedRaster.value) return;
        if (!sidecarFile.value || sidecarAutoFilled.value) {
            sidecarFile.value = file;
            sidecarAutoFilled.value = true;
            if (imageFile.value && inspectResult.value && !inspectResult.value.has_georef) {
                void runInspect();
            }
        }
    };

    /** 同步 Step 2 提示词方向预设至 Step 4 默认提取模式与类别规则。 */
    const applyPromptPresetDefaults = (presetId: string): void => {
        if (presetId === 'croplandParcel') {
            extractMode.value = 'parcel_instances';
            preferredModeLocked = true;
            parcelClassId.value = 'cropland';
            parcelClassCn.value = deps.t('georef.vectorizeParcelDefaultName');
            colorTolerance.value = DEFAULT_VECTORIZE_COLOR_TOLERANCE;
            morphClean.value = false;
            smoothContour.value = false;
            seamless.value = false;
            simplifyPx.value = DEFAULT_RGB_DIRECT_SIMPLIFY_PX;
            return;
        }
        if (presetId === 'landCoverClassify') {
            extractMode.value = 'rgb_direct';
            preferredModeLocked = true;
            directRgbRules.value = buildLandCoverDirectRgbRules(deps.t);
            colorTolerance.value = DEFAULT_RGB_DIRECT_COLOR_TOLERANCE;
            morphClean.value = false;
            smoothContour.value = true;
            seamless.value = true;
            simplifyPx.value = DEFAULT_RGB_DIRECT_SIMPLIFY_PX;
            return;
        }
        const preset = resolveGeorefPromptPreset(presetId);
        if (preset.extractColor) {
            extractMode.value = 'rgb_direct';
            preferredModeLocked = true;
            directRgbRules.value = buildSingleExtractDirectRgbRules(preset.extractColor, deps.t);
            colorTolerance.value = DEFAULT_RGB_DIRECT_COLOR_TOLERANCE;
            morphClean.value = false;
            seamless.value = false;
            simplifyPx.value = DEFAULT_RGB_DIRECT_SIMPLIFY_PX;
            if (!alphaClassCustomized.value) {
                const hit = resolveAlphaPresetDefaults(presetId, deps.t);
                if (hit) {
                    alphaClassId.value = hit.classId;
                    alphaClassCn.value = hit.classCn;
                }
            }
            return;
        }
        preferredModeLocked = false;
        seamless.value = false;
        colorTolerance.value = DEFAULT_VECTORIZE_COLOR_TOLERANCE;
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

    const setExtractMode = (mode: GeorefVectorizeMode): void => {
        if (mode === 'alpha' && inspectResult.value && !inspectResult.value.has_alpha) return;
        extractMode.value = mode;
        preferredModeLocked = mode === 'rgb_direct' || mode === 'parcel_instances';
        if (mode === 'rgb_direct') {
            morphClean.value = false;
            if (simplifyPx.value === DEFAULT_VECTORIZE_SIMPLIFY_PX) {
                simplifyPx.value = DEFAULT_RGB_DIRECT_SIMPLIFY_PX;
            }
            if (!directRgbRules.value.length) {
                directRgbRules.value = buildLandCoverDirectRgbRules(deps.t);
            }
        } else if (mode === 'parcel_instances') {
            morphClean.value = false;
            smoothContour.value = false;
            if (!parcelClassCn.value) {
                parcelClassCn.value = deps.t('georef.vectorizeParcelDefaultName');
            }
        }
    };

    const setAlphaClassCn = (value: string): void => {
        alphaClassCustomized.value = true;
        alphaClassCn.value = value;
    };

    const setAlphaClassId = (value: string): void => {
        alphaClassCustomized.value = true;
        alphaClassId.value = value;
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
        const staged = stagedRaster.value;
        const file = imageFile.value;
        const info = inspectResult.value;
        if ((!staged && !file) || !info?.has_georef || !canVectorize.value) return;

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
                directRgbRules: directRgbRules.value,
                parcelClassId: parcelClassId.value,
                parcelClassCn: parcelClassCn.value,
                parcelMinSaturation: parcelMinSaturation.value,
                parcelFlatTol: parcelFlatTol.value,
                parcelBorderMaxV: parcelBorderMaxV.value,
                parcelBorderExpandPx: parcelBorderExpandPx.value,
                colorTolerance: colorTolerance.value,
                morphClean: morphClean.value,
                smoothContour: smoothContour.value,
                keepHoles: keepHoles.value,
                seamless: seamless.value,
                minAreaM2: minAreaM2.value,
                simplifyPx: simplifyPx.value,
                connectivity: connectivity.value,
            });
            const formData = new FormData();
            if (staged) {
                formData.append('raster_id', staged.rasterId);
            } else if (file) {
                formData.append('image', file, file.name);
                if (info.georef_source !== 'geotiff' && sidecarFile.value) {
                    const text = await readFileAsText(sidecarFile.value);
                    formData.append(
                        'metadata',
                        new Blob([text], { type: 'application/json' }),
                        sidecarFile.value.name,
                    );
                }
            }
            formData.append('config', JSON.stringify(config));

            const sourceName = staged?.filename || file?.name || 'vectorized';
            const sourceSize = staged?.sizeBytes || file?.size || 0;
            const owner = 'georef-vectorize';
            const response = await withImportMask(
                progressText.value,
                (signal) => apiGeorefVectorize(formData, reportProgress(owner, sourceSize), signal),
                {
                    owner,
                    progress: 0,
                    signal: controller.signal,
                    cancelable: true,
                    onCancel: () => controller.abort(),
                    progressDetail: {
                        loaded: 0,
                        ...(staged ? {} : { total: sourceSize }),
                        unit: 'bytes',
                        label: staged ? '处理数据' : '上传数据',
                    },
                },
            );
            if (deps.isUnmounted() || controller.signal.aborted) return;

            const headers = response.headers as Record<string, any>;
            const fallbackName = filenameFromDisposition(
                headers['content-disposition'],
                `${safeFileName(sourceName.replace(/\.[^.]+$/, ''))}_vectorized.geojson`,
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
            // 优先从返回的 GeoJSON 推导表达（可为耕地地块每块独立颜色生成唯一值规则）
            const presentation =
                (typeof response.data?.text === 'function'
                    ? buildVectorizedPresentationFromGeoJsonText(await response.data.text())
                    : undefined)
                ?? buildVectorizedPresentation(classes);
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
        stagedRaster,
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
        parcelClassId,
        parcelClassCn,
        parcelMinSaturation,
        parcelFlatTol,
        parcelBorderMaxV,
        parcelBorderExpandPx,
        advancedOpen,
        minAreaM2,
        simplifyPx,
        colorTolerance,
        morphClean,
        smoothContour,
        keepHoles,
        seamless,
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
        clearStagedRaster,
        removeSidecar,
        loadFromStagedRaster,
        loadFromRestoredRaster,
        syncAutoSidecar,
        applyPromptPresetDefaults,
        setExtractMode,
        setAlphaClassCn,
        setAlphaClassId,
        ...rules,
        executeVectorize,
        dispose,
    };
}

export type GeorefVectorizeController = ReturnType<typeof useGeorefVectorize>;
