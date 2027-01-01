/**
 * 步骤 3「分幅合并」状态管理 composable（供第三方分步模式批量回注多张编辑子图）。
 */
import { computed, ref, type ComputedRef, type Ref } from 'vue';
import {
    apiGeorefRestoreGrid,
    type GeorefBlendMode,
    type GeorefGridManifest,
} from '@/api/georefGrid';
import { isGeorefAbortError } from '@common/data-import/utils/georefTransfer';
import { withImportMask } from '@common/data-import/yieldUi';
import type { useMessage } from '@common/shell/useMessage';
import {
    matchFilesToGridManifest,
    parseGridManifestFile,
} from '../utils/georefGridUtils';
import type { StagedRestoredRaster } from './useGeorefRestore';

export interface GeorefGridRestoreDeps {
    outputBase: ComputedRef<string>;
    blendMode: Ref<GeorefBlendMode>;
    activePresetId: Ref<string>;
    isUnmounted: () => boolean;
    onStagedMerged: (raster: StagedRestoredRaster, summary: string, previewUrl: string) => void;
    message: ReturnType<typeof useMessage>;
    t: (key: string, params?: Record<string, any>) => string;
}

const VALID_UPLOAD_RE = /\.(png|jpe?g|webp|zip)$/i;

export function useGeorefGridRestore(deps: GeorefGridRestoreDeps) {
    const manifestFile = ref<File | null>(null);
    const manifestAutoFilled = ref(false);
    const manifestData = ref<GeorefGridManifest | null>(null);
    const tileFiles = ref<File[]>([]);
    const merging = ref(false);
    const mergeError = ref('');
    const mergePreviewUrl = ref('');
    const mergeWarning = ref('');
    const draggingImages = ref(false);
    const draggingManifest = ref(false);

    const hasZipImageUpload = computed(() =>
        tileFiles.value.some((f) => /\.zip$/i.test(f.name)),
    );

    const matchPreview = computed(() =>
        matchFilesToGridManifest(tileFiles.value, manifestData.value),
    );

    const canMerge = computed(() =>
        tileFiles.value.length > 0 && !merging.value,
    );

    const setAutoManifest = (zipFile: File, manifest: GeorefGridManifest): void => {
        manifestFile.value = zipFile;
        manifestData.value = manifest;
        manifestAutoFilled.value = true;
        mergeError.value = '';
    };

    const acceptManifestFile = async (file: File | undefined): Promise<void> => {
        if (!file) return;
        mergeError.value = '';
        const parsed = await parseGridManifestFile(file);
        if (!parsed) {
            const msg = deps.t('georef.gridManifestInvalid');
            mergeError.value = msg;
            deps.message.error(msg);
            return;
        }
        manifestFile.value = file;
        manifestData.value = parsed;
        manifestAutoFilled.value = false;
    };

    const clearManifest = (): void => {
        manifestFile.value = null;
        manifestData.value = null;
        manifestAutoFilled.value = false;
    };

    const addTileFiles = (incoming: FileList | File[] | null | undefined): void => {
        if (!incoming) return;
        mergeError.value = '';
        const accepted: File[] = [];
        for (const f of Array.from(incoming)) {
            if (VALID_UPLOAD_RE.test(f.name)) accepted.push(f);
        }
        if (!accepted.length) {
            const msg = deps.t('georef.gridFilesInvalid');
            mergeError.value = msg;
            deps.message.error(msg);
            return;
        }
        // 新上传含 ZIP 时直接替换列表；普通多图按文件名去重追加
        if (accepted.some((f) => /\.zip$/i.test(f.name))) {
            tileFiles.value = accepted;
            return;
        }
        const byName = new Map(tileFiles.value.filter((f) => !/\.zip$/i.test(f.name)).map((f) => [f.name, f]));
        for (const f of accepted) byName.set(f.name, f);
        tileFiles.value = Array.from(byName.values());
    };

    const removeTileFile = (name: string): void => {
        tileFiles.value = tileFiles.value.filter((f) => f.name !== name);
    };

    const clearTileFiles = (): void => {
        tileFiles.value = [];
        mergeError.value = '';
        mergePreviewUrl.value = '';
        mergeWarning.value = '';
    };

    const executeMerge = async (): Promise<void> => {
        if (!canMerge.value) return;
        merging.value = true;
        mergeError.value = '';
        mergeWarning.value = '';
        let activeSignal: AbortSignal | null = null;
        try {
            const formData = new FormData();
            for (const f of tileFiles.value) {
                formData.append('images', f, f.name);
            }
            if (manifestFile.value) {
                formData.append('manifest', manifestFile.value, manifestFile.value.name);
            }
            formData.append('blend_mode', deps.blendMode.value);
            if (deps.activePresetId.value) {
                formData.append('task_preset', deps.activePresetId.value);
            }
            if (deps.outputBase.value) {
                formData.append('output_name', deps.outputBase.value);
            }

            const result = await withImportMask(
                deps.t('georef.gridMerging'),
                (signal) => {
                    activeSignal = signal;
                    return apiGeorefRestoreGrid(formData, undefined, signal);
                },
                { owner: 'georef-restore-grid' },
            );
            if (deps.isUnmounted() || isGeorefAbortError(null, activeSignal)) return;

            const filename = deps.outputBase.value ? `${deps.outputBase.value}.tif` : result.filename;
            const raster: StagedRestoredRaster = {
                rasterId: result.raster_id,
                filename,
                sizeBytes: result.size_bytes,
                width: result.width,
                height: result.height,
                bandCount: result.band_count,
                alphaPreserved: Boolean(result.alpha_preserved),
                aspectWarning: false,
                downscaledWarning: false,
                cachedBlob: null,
                sidecarFile: null,
            };
            mergePreviewUrl.value = result.preview_data_url || '';
            mergeWarning.value = result.warning || '';
            const summary = deps.t('georef.gridMergeSuccessSummary', {
                matched: result.matched_tiles,
                total: result.total_tiles,
                w: result.width,
                h: result.height,
                mode: result.blend_mode_used === 'center_crop'
                    ? deps.t('georef.blendModeCenterCrop')
                    : deps.t('georef.blendModeFeather'),
            });
            deps.onStagedMerged(raster, summary, mergePreviewUrl.value);
            deps.message.success(summary);
        } catch (error) {
            if (deps.isUnmounted() || isGeorefAbortError(error, activeSignal)) return;
            const msg = error instanceof Error ? error.message : deps.t('georef.gridMergeFailed');
            mergeError.value = msg;
            deps.message.error(msg);
        } finally {
            if (!deps.isUnmounted()) merging.value = false;
        }
    };

    return {
        manifestFile,
        manifestAutoFilled,
        manifestData,
        tileFiles,
        merging,
        mergeError,
        mergePreviewUrl,
        mergeWarning,
        draggingImages,
        draggingManifest,
        hasZipImageUpload,
        matchPreview,
        canMerge,
        setAutoManifest,
        acceptManifestFile,
        clearManifest,
        addTileFiles,
        removeTileFile,
        clearTileFiles,
        executeMerge,
    };
}

export type GeorefGridRestoreController = ReturnType<typeof useGeorefGridRestore>;
