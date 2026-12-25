import { computed, ref, type ComputedRef, type Ref } from 'vue';
import {
    apiGeorefRestore,
    apiGeorefRestoreVector,
    apiGeorefRestoreModel3d,
    type GeorefRestoreProgress,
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
import type { GeorefRestoreMode } from '../utils/georefPromptBuilder';
import type { GeorefRestoreReadyPayload } from '../utils/georefVectorizeUtils';

export interface LastRestoredRaster {
    file: File;
    filename: string;
    sidecarFile: File | null;
    alphaPreserved: boolean;
    aspectWarning: boolean;
    downscaledWarning: boolean;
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
    /** 回注模式：栅格影像 / 影像矢量化 / 2D 矢量 / 3D 模型 */
    const restoreMode = ref<GeorefRestoreMode>('raster');
    let lastNonVectorizeMode: Exclude<GeorefRestoreMode, 'vectorize'> = 'raster';
    /** 矢量回注坐标空间；3D 回注缩放模式与锚定参数 */
    const coordSpace = ref<'pixel' | 'normalized_1' | 'normalized_1000'>('pixel');
    const scaleMode = ref<'metric_enu' | 'canvas_fit'>('metric_enu');
    const altitudeM = ref(0);
    const headingDeg = ref(0);
    /** 回注摘要（要素数/修复数/地面尺寸/缩放） */
    const restoreSummary = ref('');
    const restoring = ref(false);
    const aspectWarning = ref(false);
    const downscaledWarning = ref(false);
    /** 回注时是否识别并保留了 PNG 的透明背景（后端 X-Georef-Alpha-Preserved） */
    const alphaPreserved = ref(false);
    /** 最近一次成功的栅格回注产物，供「继续矢量化」零拖拽直连 */
    const lastRestoredRaster: Ref<LastRestoredRaster | null> = ref(null);

    const coordSpaceOptions = computed(() => [
        { value: 'pixel', label: deps.t('georef.coordSpacePixel') },
        { value: 'normalized_1', label: deps.t('georef.coordSpaceNormalized1') },
        { value: 'normalized_1000', label: deps.t('georef.coordSpaceNormalized1000') },
    ]);
    const scaleModeOptions = computed(() => [
        { value: 'metric_enu', label: deps.t('georef.scaleMetricEnu') },
        { value: 'canvas_fit', label: deps.t('georef.scaleCanvasFit') },
    ]);

    const onCoordSpaceChange = (value: string | number): void => {
        coordSpace.value = (['pixel', 'normalized_1', 'normalized_1000'].includes(String(value))
            ? String(value)
            : 'pixel') as 'pixel' | 'normalized_1' | 'normalized_1000';
    };
    const onScaleModeChange = (value: string | number): void => {
        scaleMode.value = String(value) === 'canvas_fit' ? 'canvas_fit' : 'metric_enu';
    };

    /** 回注模式选项（2×2 网格顺序：栅格 / 矢量化 / 2D 矢量 / 3D 模型） */
    const restoreModes: Array<{ value: GeorefRestoreMode; labelKey: string }> = [
        { value: 'raster', labelKey: 'georef.modeRaster' },
        { value: 'vectorize', labelKey: 'georef.modeVectorize' },
        { value: 'vector', labelKey: 'georef.modeVector' },
        { value: 'model3d', labelKey: 'georef.modeModel3d' },
    ];

    /** 切换回注模式：矢量化独立持有文件状态；离开非矢量化模式 A 再进入另一非矢量化模式 B 时清空已选产物避免误投端点 */
    const onRestoreModeChange = (mode: GeorefRestoreMode): void => {
        if (restoreMode.value === mode) return;
        restoreMode.value = mode;
        deps.fileError.value = '';
        if (mode === 'vectorize') return;
        if (mode === lastNonVectorizeMode) return;
        lastNonVectorizeMode = mode;
        deps.editedFile.value = null;
        restoreSummary.value = '';
        aspectWarning.value = false;
        downscaledWarning.value = false;
        alphaPreserved.value = false;
        if (deps.imageInput.value) deps.imageInput.value.value = '';
    };

    /** 回注按钮文案：随模式切换（栅格→GeoTIFF，矢量→GeoJSON，模型→3D Tiles） */
    const restoreBtnLabel = computed(() => {
        if (restoreMode.value === 'vector') return deps.t('georef.restoreBtnVector');
        if (restoreMode.value === 'model3d') return deps.t('georef.restoreBtnModel3d');
        return deps.t('georef.restoreBtn');
    });

    /**
     * 回注传输进度上报（栅格/矢量/模型共用）。
     * 上传阶段缺 total 时以本地文件大小兜底；下载阶段若拿不到 Content-Length，
     * 把进度条重置为 0 而不是沿用上传阶段的 100%。
     */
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

    /** 2D 矢量 / 3D 模型回注：sidecar 必填，mode 决定端点与参数。 */
    const restoreNonRaster = async (file: File): Promise<void> => {
        const mode = restoreMode.value;
        const sidecar = deps.sidecarFile.value;
        if (!sidecar) {
            deps.message.error(deps.t('georef.errSidecarRequired'));
            return;
        }
        restoring.value = true;
        deps.progressText.value = deps.t('georef.restoreProcessingNonRaster');
        restoreSummary.value = '';
        try {
            const formData = new FormData();
            const field = mode === 'vector' ? 'geojson' : 'model';
            formData.append(field, file, file.name);
            const metadataText = await readFileAsText(sidecar);
            formData.append('metadata', new Blob([metadataText], { type: 'application/json' }), sidecar.name);
            const owner = `georef-restore-${mode}`;
            const onProgress = reportRestoreProgress(owner, file.size);
            const request = mode === 'vector'
                ? apiGeorefRestoreVector(formData, { coord_space: coordSpace.value }, onProgress)
                : apiGeorefRestoreModel3d(formData, {
                    scale_mode: scaleMode.value,
                    altitude_m: Number(altitudeM.value) || 0,
                    heading_deg: Number(headingDeg.value) || 0,
                }, onProgress);
            const response = await withImportMask(deps.progressText.value, () => request, {
                owner, progress: 0,
                progressDetail: { loaded: 0, total: file.size, unit: 'bytes', label: '上传数据' },
            });
            if (deps.isUnmounted()) return;
            const headers = response.headers as Record<string, any>;
            const fallbackExt = mode === 'vector' ? 'geojson' : 'zip';
            const fallback = filenameFromDisposition(
                headers['content-disposition'],
                `${safeFileName(file.name.replace(/\.[^.]+$/, ''))}_restored.${fallbackExt}`,
            );
            const base = deps.outputBase.value ? `${deps.outputBase.value}.${fallbackExt}` : fallback;
            triggerBrowserDownload(response.data, base);
            // 注意：不 emit restore-ready —— app 层 handleGeorefRestored 固定按 GeoTIFF 导入，
            // 矢量 GeoJSON / 3D Tiles ZIP 由用户按提示拖入地图（与栅格路径自动上图区分）。
            if (mode === 'vector') {
                restoreSummary.value = deps.t('georef.vectorSummary', {
                    features: headers['x-georef-feature-count'] || '0',
                    repaired: headers['x-georef-repaired-features'] || '0',
                    out: headers['x-georef-out-of-bounds'] || '0',
                });
            } else {
                restoreSummary.value = deps.t('georef.model3dSummary', {
                    mode: headers['x-georef-3d-scale-mode'] || scaleMode.value,
                    size: headers['x-georef-3d-ground-size'] || '—',
                    scale: headers['x-georef-3d-auto-scale'] || '1.0000',
                });
            }
            deps.message.success(deps.t(mode === 'vector' ? 'georef.vectorRestoreSuccess' : 'georef.model3dRestoreSuccess'));
        } catch (error) {
            if (deps.isUnmounted()) return;
            deps.message.error(error instanceof Error ? error.message : deps.t('georef.restoreFailed'));
        } finally {
            if (!deps.isUnmounted()) {
                restoring.value = false;
                deps.progressText.value = '';
            }
        }
    };

    /**
     * 回注入口：栅格走 restore（GeoTIFF），矢量/模型分发到 restoreNonRaster。
     * 图片必传，sidecar 栅格可选（PNG 内嵌元数据存在时可省略），矢量/模型必填。
     * 响应头 X-Georef-Aspect-Warning 表示模型可能改了构图。
     */
    const restoreTif = async (): Promise<void> => {
        const file = deps.editedFile.value;
        if (!file) {
            deps.message.error(deps.t('georef.errNoImage'));
            return;
        }
        if (restoreMode.value === 'vectorize') return;
        if (restoreMode.value !== 'raster') {
            await restoreNonRaster(file);
            return;
        }
        restoring.value = true;
        deps.progressText.value = deps.t('georef.restoreProcessing');
        aspectWarning.value = false;
        downscaledWarning.value = false;
        alphaPreserved.value = false;
        lastRestoredRaster.value = null;
        try {
            const formData = new FormData();
            formData.append('image', file, file.name);
            if (deps.sidecarFile.value) {
                const text = await readFileAsText(deps.sidecarFile.value);
                formData.append('metadata', new Blob([text], { type: 'application/json' }), deps.sidecarFile.value.name);
            }
            const georefRestoreOwner = 'georef-restore';
            // 初始就以本地文件大小作为上传总量，遮罩一出现即显示「已传 / 总量 (百分比)」与进度条；
            // 上传事件缺少 total 的浏览器也沿用该值兜底，不会退化成无百分比。
            const response = await withImportMask(deps.progressText.value, () => apiGeorefRestore(
                formData,
                reportRestoreProgress(georefRestoreOwner, file.size),
            ), {
                owner: georefRestoreOwner,
                progress: 0,
                progressDetail: { loaded: 0, total: file.size, unit: 'bytes', label: '上传数据' },
            });
            if (deps.isUnmounted()) return;
            const headers = response.headers as Record<string, any>;
            aspectWarning.value = headers['x-georef-aspect-warning'] === '1';
            downscaledWarning.value = headers['x-georef-downscaled-warning'] === '1';
            alphaPreserved.value = headers['x-georef-alpha-preserved'] === '1';
            const fallback = filenameFromDisposition(
                headers['content-disposition'],
                `${safeFileName(file.name.replace(/\.[^.]+$/, ''))}_restored.tif`,
            );
            const filename = deps.outputBase.value ? `${deps.outputBase.value}.tif` : fallback;
            triggerBrowserDownload(response.data, filename);
            const tifFile = new File([response.data], filename, { type: 'image/tiff' });
            lastRestoredRaster.value = {
                file: tifFile,
                filename,
                sidecarFile: deps.sidecarFile.value,
                alphaPreserved: alphaPreserved.value,
                aspectWarning: aspectWarning.value,
                downscaledWarning: downscaledWarning.value,
            };
            // 交给 app 层复用既有 addUserDataLayer 管线：自动缩放视野并登记 TOC，
            // 不在这里反向 import ol 域（common → ol 被门禁禁止）。
            deps.onRestoreReady({
                blob: response.data,
                filename,
                kind: 'raster',
                intake: {
                    name: filename,
                    origin: 'georef',
                    load: async () => ({ resources: [tifFile], name: filename }),
                },
            });
            deps.message.success(deps.t('georef.restoreSuccess'));
            // 降采样提示已在模板内联常驻（.field-hint.warning），不再额外弹 toast，避免同文案出现两次
        } catch (error) {
            if (deps.isUnmounted()) return;
            deps.message.error(error instanceof Error ? error.message : deps.t('georef.restoreFailed'));
        } finally {
            if (!deps.isUnmounted()) {
                restoring.value = false;
                deps.progressText.value = '';
            }
        }
    };

    return {
        restoreMode,
        coordSpace,
        scaleMode,
        altitudeM,
        headingDeg,
        restoreSummary,
        restoring,
        aspectWarning,
        downscaledWarning,
        alphaPreserved,
        lastRestoredRaster,
        coordSpaceOptions,
        scaleModeOptions,
        restoreModes,
        onCoordSpaceChange,
        onScaleModeChange,
        onRestoreModeChange,
        restoreBtnLabel,
        restoreTif,
    };
}
