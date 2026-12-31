/**
 * 步骤 3 AI 生图与一次往返坐标重建状态机（零地图引擎依赖）。
 * 支持三通道：platform（平台后台 L2 API）/ custom（用户自带 API）/ manual（外部平台手动上传）。
 */
import { computed, ref, watch, type ComputedRef, type Ref } from 'vue';
import {
    apiGeorefAiConfig,
    apiGeorefAiGenerate,
    apiGeorefDownloadStagedSourceImage,
    type GeorefAiChannel,
    type GeorefAiProtocol,
    type GeorefPlatformAiConfig,
    type GeorefStagedRestoreResult,
} from '@/api/georef';
import {
    base64ToBlob,
    isGeorefAbortError,
    safeFileName,
} from '@common/data-import/utils/georefTransfer';
import { triggerBrowserDownload } from '@common/utils/browserDownload';
import { withImportMask } from '@common/data-import/yieldUi';
import { setLoadingProgressDetail } from '@common/ui/loading';
import { notifyQuotaExhausted, setCachedQuotaSnapshot } from '@/api/quotaNotice';
import type { useMessage } from '@common/shell/useMessage';
import { formatGeorefFileSize, MAX_IMAGE_BYTES } from '../utils/georefPromptBuilder';
import type { GeorefExportedBundle } from './useGeorefExport';

const STORAGE_CHANNEL_KEY = 'webgis.georef.aiChannel';
const STORAGE_CUSTOM_KEY = 'webgis.georef.customAiConfig';

const VALID_CHANNELS = new Set<GeorefAiChannel>(['platform', 'custom', 'manual']);
const VALID_PROTOCOLS = new Set<GeorefAiProtocol>([
    'auto',
    'openai_edits',
    'openai_chat',
    'openai_generations',
    'gemini',
    'generic_multipart',
]);

export const GEOREF_AI_PROTOCOL_OPTION_DEFS: Array<{ value: GeorefAiProtocol; labelKey: string }> = [
    { value: 'auto', labelKey: 'georef.aiProtocolAuto' },
    { value: 'openai_edits', labelKey: 'georef.aiProtocolOpenaiEdits' },
    { value: 'openai_chat', labelKey: 'georef.aiProtocolOpenaiChat' },
    { value: 'openai_generations', labelKey: 'georef.aiProtocolOpenaiGenerations' },
    { value: 'gemini', labelKey: 'georef.aiProtocolGemini' },
    { value: 'generic_multipart', labelKey: 'georef.aiProtocolGenericMultipart' },
];

export interface GeorefAiGenerationSummary {
    previewDataUrl: string;
    width: number;
    height: number;
    sizeBytes: number;
    mimeType: string;
    protocolUsed: GeorefAiProtocol;
    textNote: string;
    restored: boolean;
    rasterId: string;
    rawBlob: Blob | null;
    filenameStem: string;
}

export interface GeorefAiGenerateDeps {
    exported: Ref<GeorefExportedBundle | null>;
    step2PromptText: ComputedRef<string>;
    sidecarFile: Ref<File | null>;
    aspectRatioId: Ref<string>;
    outputBase: ComputedRef<string>;
    isBusyExternal: ComputedRef<boolean>;
    isUnmounted: () => boolean;
    onStagedRestored: (staged: GeorefStagedRestoreResult, filename: string) => void;
    onRawGenerated: (file: File) => void;
    message: ReturnType<typeof useMessage>;
    t: (key: string, params?: Record<string, any>) => string;
}

function readStorage(key: string): string | null {
    try {
        if (typeof localStorage === 'undefined') return null;
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

function writeStorage(key: string, value: string): void {
    try {
        if (typeof localStorage === 'undefined') return;
        localStorage.setItem(key, value);
    } catch {
        /* 隐私模式或存储已满时静默忽略 */
    }
}

function removeStorage(key: string): void {
    try {
        if (typeof localStorage === 'undefined') return;
        localStorage.removeItem(key);
    } catch {
        /* 静默忽略 */
    }
}

function resolveAiErrorMessage(error: unknown, fallback: string): string {
    const err = error as {
        message?: string;
        originalError?: { response?: { data?: { detail?: string | { message?: string } } } };
    } | null;
    const rawDetail = err?.originalError?.response?.data?.detail;
    if (typeof rawDetail === 'string' && rawDetail.trim()) return rawDetail.trim();
    if (rawDetail && typeof rawDetail === 'object' && typeof rawDetail.message === 'string' && rawDetail.message.trim()) {
        return rawDetail.message.trim();
    }
    return err instanceof Error && err.message ? err.message : fallback;
}

function mimeToExt(mime: string): string {
    if (mime === 'image/jpeg') return 'jpg';
    if (mime === 'image/webp') return 'webp';
    return 'png';
}

export function useGeorefAiGenerate(deps: GeorefAiGenerateDeps) {
    const savedChannelRaw = readStorage(STORAGE_CHANNEL_KEY) as GeorefAiChannel | null;
    const hasSavedChannel = Boolean(savedChannelRaw && VALID_CHANNELS.has(savedChannelRaw));
    const channel = ref<GeorefAiChannel>(hasSavedChannel && savedChannelRaw ? savedChannelRaw : 'custom');

    const platformConfig = ref<GeorefPlatformAiConfig>({
        is_configured: false,
        model: '',
        protocol: 'auto',
        api_host: '',
        quota_cost: 10,
    });
    const loadingPlatformConfig = ref(false);

    // 自定义 API 配置
    const apiUrl = ref('');
    const apiToken = ref('');
    const tokenRevealed = ref(false);
    const model = ref('');
    const protocol = ref<GeorefAiProtocol>('auto');
    const size = ref('');
    const extraBodyText = ref('');
    const rememberCustomConfig = ref(true);

    // 恢复本地保存的自定义配置
    const savedCustomRaw = readStorage(STORAGE_CUSTOM_KEY);
    if (savedCustomRaw) {
        try {
            const parsed = JSON.parse(savedCustomRaw) as Record<string, any>;
            if (typeof parsed.apiUrl === 'string') apiUrl.value = parsed.apiUrl;
            if (typeof parsed.apiToken === 'string') apiToken.value = parsed.apiToken;
            if (typeof parsed.model === 'string') model.value = parsed.model;
            if (typeof parsed.protocol === 'string' && VALID_PROTOCOLS.has(parsed.protocol as GeorefAiProtocol)) {
                protocol.value = parsed.protocol as GeorefAiProtocol;
            }
            if (typeof parsed.size === 'string') size.value = parsed.size;
            if (typeof parsed.extraBodyText === 'string') extraBodyText.value = parsed.extraBodyText;
            if (typeof parsed.rememberCustomConfig === 'boolean') rememberCustomConfig.value = parsed.rememberCustomConfig;
        } catch {
            removeStorage(STORAGE_CUSTOM_KEY);
        }
    }

    // 参照图
    const customRefFile = ref<File | null>(null);
    const refDragging = ref(false);
    const refInput = ref<HTMLInputElement | null>(null);
    const refPreviewUrl = ref('');
    const refError = ref('');

    // 提示词（默认实时跟随第 2 步）
    const promptDraft = ref(deps.step2PromptText.value || '');
    const promptCustomized = ref(false);

    // 执行态与结果
    const generating = ref(false);
    const downloadingRaw = ref(false);
    const progressText = ref('');
    const generateError = ref('');
    const lastGeneration = ref<GeorefAiGenerationSummary | null>(null);

    const protocolOptions = computed(() =>
        GEOREF_AI_PROTOCOL_OPTION_DEFS.map((item) => ({
            value: item.value,
            label: deps.t(item.labelKey),
        })),
    );

    const step1RefFile = computed<File | null>(() => {
        const exp = deps.exported.value;
        if (!exp?.pngBlob) return null;
        return new File([exp.pngBlob], `${exp.imageFilename || 'reference'}.png`, {
            type: exp.pngBlob.type || 'image/png',
        });
    });

    const activeRefFile = computed<File | null>(() => customRefFile.value ?? step1RefFile.value);
    const isRefAutoFromStep1 = computed<boolean>(() => !customRefFile.value && Boolean(step1RefFile.value));

    const persistCustomConfig = (): void => {
        if (!rememberCustomConfig.value) {
            removeStorage(STORAGE_CUSTOM_KEY);
            return;
        }
        writeStorage(STORAGE_CUSTOM_KEY, JSON.stringify({
            apiUrl: apiUrl.value,
            apiToken: apiToken.value,
            model: model.value,
            protocol: protocol.value,
            size: size.value,
            extraBodyText: extraBodyText.value,
            rememberCustomConfig: true,
        }));
    };

    const setChannel = (next: GeorefAiChannel): void => {
        if (!VALID_CHANNELS.has(next)) return;
        channel.value = next;
        generateError.value = '';
        writeStorage(STORAGE_CHANNEL_KEY, next);
    };

    const onProtocolChange = (value: string | number): void => {
        const clean = String(value || 'auto') as GeorefAiProtocol;
        protocol.value = VALID_PROTOCOLS.has(clean) ? clean : 'auto';
    };

    const toggleTokenRevealed = (): void => {
        tokenRevealed.value = !tokenRevealed.value;
    };

    const clearSavedCustomConfig = (): void => {
        apiUrl.value = '';
        apiToken.value = '';
        model.value = '';
        protocol.value = 'auto';
        size.value = '';
        extraBodyText.value = '';
        tokenRevealed.value = false;
        generateError.value = '';
        removeStorage(STORAGE_CUSTOM_KEY);
        deps.message.success(deps.t('georef.aiCustomCleared'));
    };

    const revokeRefPreview = (): void => {
        if (
            refPreviewUrl.value
            && typeof URL !== 'undefined'
            && typeof URL.revokeObjectURL === 'function'
        ) {
            URL.revokeObjectURL(refPreviewUrl.value);
        }
        refPreviewUrl.value = '';
    };

    watch(
        activeRefFile,
        (file) => {
            revokeRefPreview();
            if (file && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
                refPreviewUrl.value = URL.createObjectURL(file);
            }
        },
        { immediate: true },
    );

    watch(
        deps.step2PromptText,
        (text) => {
            if (!promptCustomized.value) promptDraft.value = text;
        },
        { immediate: true },
    );

    watch(
        [apiUrl, apiToken, model, protocol, size, extraBodyText, rememberCustomConfig],
        () => persistCustomConfig(),
    );

    const onPromptInput = (value: string): void => {
        promptDraft.value = value;
        promptCustomized.value = value.trim() !== deps.step2PromptText.value.trim();
    };

    const resetPromptFromStep2 = (): void => {
        promptCustomized.value = false;
        promptDraft.value = deps.step2PromptText.value;
    };

    const acceptRefFile = (file: File | undefined): void => {
        refError.value = '';
        if (!file) return;
        const isImage = /^image\/(png|jpeg|webp)$/i.test(file.type) || /\.(png|jpe?g|webp)$/i.test(file.name);
        if (!isImage) {
            const msg = deps.t('georef.errImageType');
            refError.value = msg;
            deps.message.error(msg);
            return;
        }
        if (file.size > MAX_IMAGE_BYTES) {
            const msg = deps.t('georef.errImageSize');
            refError.value = msg;
            deps.message.error(msg);
            return;
        }
        customRefFile.value = file;
    };

    const setRefInput = (el: unknown): void => {
        refInput.value = typeof HTMLInputElement !== 'undefined' && el instanceof HTMLInputElement
            ? el
            : null;
    };

    const openRefPicker = (): void => {
        refInput.value?.click();
    };

    const onRefInput = (event: Event): void => {
        const input = event.target as HTMLInputElement;
        acceptRefFile(input.files?.[0]);
        input.value = '';
    };

    const onRefDragOver = (event: DragEvent): void => {
        event.preventDefault();
        refDragging.value = true;
    };

    const onRefDragLeave = (): void => {
        refDragging.value = false;
    };

    const onRefDrop = (event: DragEvent): void => {
        event.preventDefault();
        refDragging.value = false;
        acceptRefFile(event.dataTransfer?.files?.[0]);
    };

    const restoreStep1Ref = (): void => {
        customRefFile.value = null;
        refError.value = '';
        if (refInput.value) refInput.value.value = '';
    };

    const loadPlatformConfig = async (): Promise<void> => {
        loadingPlatformConfig.value = true;
        try {
            const resp = await apiGeorefAiConfig();
            if (deps.isUnmounted()) return;
            const data = resp?.data;
            if (data) {
                platformConfig.value = {
                    is_configured: Boolean(data.is_configured),
                    model: String(data.model || ''),
                    protocol: VALID_PROTOCOLS.has(data.protocol) ? data.protocol : 'auto',
                    api_host: String(data.api_host || ''),
                    quota_cost: Number.isFinite(Number(data.quota_cost)) && Number(data.quota_cost) > 0
                        ? Number(data.quota_cost)
                        : 10,
                };
                if (!hasSavedChannel && !readStorage(STORAGE_CHANNEL_KEY)) {
                    channel.value = platformConfig.value.is_configured ? 'platform' : 'custom';
                }
            }
        } catch {
            /* 静默回退至未配置状态，不影响自定义/手动通道 */
        } finally {
            if (!deps.isUnmounted()) loadingPlatformConfig.value = false;
        }
    };

    const hasValidChannelCredentials = computed(() => {
        if (channel.value === 'platform') return platformConfig.value.is_configured;
        if (channel.value === 'custom') return Boolean(apiUrl.value.trim() && apiToken.value.trim());
        return false;
    });

    const canGenerate = computed(() =>
        channel.value !== 'manual'
        && hasValidChannelCredentials.value
        && Boolean(activeRefFile.value)
        && Boolean(promptDraft.value.trim())
        && !generating.value
        && !deps.isBusyExternal.value,
    );

    const statusText = computed(() => {
        if (generating.value) return progressText.value || deps.t('georef.aiGenerating');
        if (channel.value === 'platform' && !platformConfig.value.is_configured) {
            return deps.t('georef.aiPlatformMissingShort');
        }
        if (channel.value === 'custom' && (!apiUrl.value.trim() || !apiToken.value.trim())) {
            return deps.t('georef.aiNeedUrlToken');
        }
        if (!activeRefFile.value) return deps.t('georef.aiNeedRefImage');
        if (!promptDraft.value.trim()) return deps.t('georef.aiNeedPrompt');
        return deps.sidecarFile.value
            ? deps.t('georef.aiReadyAutoRestore')
            : deps.t('georef.aiReadyNoSidecar');
    });

    const generateAndRestore = async (): Promise<void> => {
        if (channel.value === 'manual') return;
        generateError.value = '';

        const refFile = activeRefFile.value;
        if (!refFile) {
            const msg = deps.t('georef.aiNeedRefImage');
            generateError.value = msg;
            deps.message.error(msg);
            return;
        }
        const prompt = promptDraft.value.trim();
        if (!prompt) {
            const msg = deps.t('georef.aiNeedPrompt');
            generateError.value = msg;
            deps.message.error(msg);
            return;
        }
        if (channel.value === 'platform' && !platformConfig.value.is_configured) {
            const msg = deps.t('georef.aiPlatformMissing');
            generateError.value = msg;
            deps.message.error(msg);
            return;
        }
        if (channel.value === 'custom' && (!apiUrl.value.trim() || !apiToken.value.trim())) {
            const msg = deps.t('georef.aiNeedUrlToken');
            generateError.value = msg;
            deps.message.error(msg);
            return;
        }

        const trimmedExtra = extraBodyText.value.trim();
        if (trimmedExtra) {
            try {
                const parsed = JSON.parse(trimmedExtra);
                if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                    throw new Error('not-object');
                }
            } catch {
                const msg = deps.t('georef.aiInvalidExtraBody');
                generateError.value = msg;
                deps.message.error(msg);
                return;
            }
        }

        const formData = new FormData();
        formData.append('reference_image', refFile, refFile.name);
        formData.append('prompt', prompt);
        formData.append('mode', channel.value);
        formData.append('protocol', channel.value === 'custom' ? protocol.value : 'auto');
        formData.append('auto_restore', 'true');
        if (size.value.trim()) formData.append('size', size.value.trim());
        if (channel.value === 'custom') {
            formData.append('api_url', apiUrl.value.trim());
            formData.append('api_token', apiToken.value.trim());
            if (model.value.trim()) formData.append('model', model.value.trim());
            if (trimmedExtra) formData.append('extra_body', trimmedExtra);
        }
        const ratio = deps.aspectRatioId.value;
        if (ratio && ratio !== 'free') formData.append('aspect_ratio', ratio);
        if (deps.sidecarFile.value) {
            formData.append('metadata', deps.sidecarFile.value, deps.sidecarFile.value.name);
        }

        generating.value = true;
        progressText.value = deps.t('georef.aiGenerating');
        let activeSignal: AbortSignal | null = null;
        try {
            const owner = 'georef-ai-generate';
            const result = await withImportMask(
                progressText.value,
                (signal) => {
                    activeSignal = signal;
                    return apiGeorefAiGenerate(
                        formData,
                        (detail) => {
                            if (deps.isUnmounted()) return;
                            setLoadingProgressDetail({
                                loaded: detail.loaded,
                                total: detail.total ?? refFile.size,
                                unit: 'bytes',
                                label: '上传数据',
                            }, owner);
                        },
                        signal,
                    );
                },
                {
                    owner,
                    progress: 0,
                    progressDetail: { loaded: 0, total: refFile.size, unit: 'bytes', label: '上传数据' },
                },
            );
            if (deps.isUnmounted() || isGeorefAbortError(null, activeSignal)) return;

            const stem = deps.outputBase.value
                || safeFileName(refFile.name.replace(/\.[^.]+$/, ''));
            const rawBlob = !result.restored && result.generated.image_base64
                ? base64ToBlob(result.generated.image_base64, result.generated.mime_type || 'image/png')
                : null;

            lastGeneration.value = {
                previewDataUrl: result.generated.preview_data_url,
                width: result.generated.width,
                height: result.generated.height,
                sizeBytes: result.generated.size_bytes,
                mimeType: result.generated.mime_type || 'image/png',
                protocolUsed: result.protocol_used,
                textNote: result.generated.text_note || '',
                restored: Boolean(result.restored && result.staged),
                rasterId: result.staged?.raster_id || '',
                rawBlob,
                filenameStem: stem,
            };

            if (result.quota) {
                setCachedQuotaSnapshot(result.quota);
            }
            if (result.restored && result.staged) {
                const tifName = deps.outputBase.value
                    ? `${deps.outputBase.value}.tif`
                    : result.staged.filename;
                deps.onStagedRestored(result.staged, tifName);
                deps.message.success(deps.t('georef.aiGenerateAndRestoreSuccess'));
            } else if (rawBlob) {
                const ext = mimeToExt(result.generated.mime_type || 'image/png');
                deps.onRawGenerated(new File([rawBlob], `${stem}_ai.${ext}`, {
                    type: result.generated.mime_type || 'image/png',
                }));
                deps.message.warning(deps.t('georef.aiGeneratedNoCoords'));
            }
        } catch (error) {
            if (deps.isUnmounted() || isGeorefAbortError(error, activeSignal)) return;
            const errObj = error as { isQuotaExceeded?: boolean; quota?: Record<string, any> } | null;
            const msg = resolveAiErrorMessage(error, deps.t('georef.aiGenerateFailed'));
            generateError.value = msg;
            if (errObj?.isQuotaExceeded && errObj?.quota) {
                notifyQuotaExhausted(errObj.quota);
                return;
            }
            deps.message.error(msg);
        } finally {
            if (!deps.isUnmounted()) {
                generating.value = false;
                progressText.value = '';
            }
        }
    };

    const downloadGeneratedImage = async (): Promise<void> => {
        const gen = lastGeneration.value;
        if (!gen || downloadingRaw.value) return;
        const ext = mimeToExt(gen.mimeType);
        const filename = `${gen.filenameStem}_ai.${ext}`;
        if (gen.rawBlob) {
            triggerBrowserDownload(gen.rawBlob, filename);
            return;
        }
        if (!gen.rasterId) return;
        downloadingRaw.value = true;
        try {
            const resp = await apiGeorefDownloadStagedSourceImage(gen.rasterId);
            if (deps.isUnmounted()) return;
            triggerBrowserDownload(resp.data, filename);
        } catch (error) {
            if (deps.isUnmounted() || isGeorefAbortError(error)) return;
            deps.message.error(resolveAiErrorMessage(error, deps.t('georef.stagedExpired')));
        } finally {
            if (!deps.isUnmounted()) downloadingRaw.value = false;
        }
    };

    const dispose = (): void => {
        revokeRefPreview();
    };

    return {
        channel,
        platformConfig,
        loadingPlatformConfig,
        apiUrl,
        apiToken,
        tokenRevealed,
        model,
        protocol,
        protocolOptions,
        size,
        extraBodyText,
        rememberCustomConfig,
        customRefFile,
        activeRefFile,
        isRefAutoFromStep1,
        refDragging,
        refInput,
        refPreviewUrl,
        refError,
        promptDraft,
        promptCustomized,
        generating,
        downloadingRaw,
        progressText,
        generateError,
        lastGeneration,
        canGenerate,
        statusText,
        formatFileSize: formatGeorefFileSize,
        setChannel,
        onProtocolChange,
        toggleTokenRevealed,
        clearSavedCustomConfig,
        onPromptInput,
        resetPromptFromStep2,
        acceptRefFile,
        setRefInput,
        openRefPicker,
        onRefInput,
        onRefDragOver,
        onRefDragLeave,
        onRefDrop,
        restoreStep1Ref,
        loadPlatformConfig,
        generateAndRestore,
        downloadGeneratedImage,
        dispose,
    };
}

export type GeorefAiGenerateController = ReturnType<typeof useGeorefAiGenerate>;
