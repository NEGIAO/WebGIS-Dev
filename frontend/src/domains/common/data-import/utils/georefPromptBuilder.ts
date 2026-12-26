import type { GeorefEstimateResult } from '@/api/georef';
import { formatMetric } from '@common/data-import/utils/georefTransfer';
import {
    GEOREF_ASPECT_RATIO_PRESETS,
    formatActualAspectRatio,
    type GeorefAspectRatioId,
} from '@common/data-import/utils/georefAspectRatio';
import {
    GEOREF_PROMPT_PRESETS,
    LAND_COVER_FIXED_PALETTE,
    resolveGeorefPromptPreset,
    type GeorefPromptPresetId,
} from '@common/data-import/utils/georefPromptPresets';

/** 与后端 /api/georef/restore 与 /vectorize 的上传上限对齐 */
export const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
export const MAX_VECTORIZE_BYTES = 64 * 1024 * 1024;
export const MAX_SIDECAR_BYTES = 1024 * 1024;
export const MAX_SIDECAR_ZIP_BYTES = 32 * 1024 * 1024;

/** 步骤 3 坐标重建模式（矢量化已独立为步骤 4） */
export type GeorefRestoreMode = 'raster' | 'model3d';
export type GeorefUploadMode = GeorefRestoreMode | 'vectorize';

export function buildGeorefPromptText(params: {
    estimate: GeorefEstimateResult | null;
    expectedSize: { width: number; height: number };
    aspectRatioId: GeorefAspectRatioId;
    bbox: { minLat: number; maxLat: number };
    taskKey: string;
    presetId?: GeorefPromptPresetId;
    t: (key: string, params?: Record<string, any>) => string;
}): string {
    const { estimate: info, expectedSize: expected, aspectRatioId, bbox, taskKey, presetId, t } = params;
    const w = info?.out_w ?? expected.width;
    const h = info?.out_h ?? expected.height;
    const preset = GEOREF_PROMPT_PRESETS.find((item) => item.id === presetId || item.taskKey === taskKey)
        ?? resolveGeorefPromptPreset(presetId);
    const ratioLabel = GEOREF_ASPECT_RATIO_PRESETS.find((item) => item.id === aspectRatioId)?.ratio
        ? GEOREF_ASPECT_RATIO_PRESETS.find((item) => item.id === aspectRatioId)!.badge
        : formatActualAspectRatio(w, h);
    const ratioRule = GEOREF_ASPECT_RATIO_PRESETS.find((item) => item.id === aspectRatioId)?.ratio
        ? t('georef.promptRatioStrict', { ratio: ratioLabel })
        : t('georef.promptRatioFree', { ratio: ratioLabel });
    const centerLat = (bbox.minLat + bbox.maxLat) / 2;
    const latScale = Math.cos((centerLat * Math.PI) / 180);
    const landCoverPalette = LAND_COVER_FIXED_PALETTE
        .map((entry) => `- ${t(entry.labelKey)}: ${entry.hex} / RGB(${entry.rgb[0]}, ${entry.rgb[1]}, ${entry.rgb[2]})`)
        .join('\n');
    const extractColor = preset.extractColor
        ? `${t(preset.extractColor.colorNameKey)} ${preset.extractColor.hex} / RGB(${preset.extractColor.rgb[0]}, ${preset.extractColor.rgb[1]}, ${preset.extractColor.rgb[2]})`
        : '';
    const modeRule = t(preset.modeRuleKey || 'georef.promptModeRule.preserve');
    const taskParams = {
        w,
        h,
        ratio: ratioLabel,
        res: formatMetric(info?.resolution_m ?? 1, 3),
        gw: formatMetric(info?.ground_width_m ?? 0, 0),
        gh: formatMetric((info?.ground_height_m ?? 0), 0),
        tw: formatMetric((info?.ground_width_m ?? 0) * latScale, 2),
        th: formatMetric((info?.ground_height_m ?? 0) * latScale, 2),
        landCoverPalette,
        extractColor,
        modeRule,
    };
    const task = t(taskKey, taskParams);
    return t('georef.prompt', {
        ...taskParams,
        ratioRule,
        modeRule,
        task,
    });
}

/** 人类可读文件大小（拖拽区展示）。 */
export function formatGeorefFileSize(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    if (bytes < 1024) return `${Math.round(bytes)} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 校验待投放的影像/模型或 sidecar（支持直接上传步骤 1 导出的 .zip 自动解包）。 */
export function validateGeorefUploadFile(options: {
    kind: 'image' | 'sidecar';
    file: File;
    restoreMode: GeorefUploadMode;
    t: (key: string, params?: Record<string, any>) => string;
}): { ok: true } | { ok: false; error: string } {
    const { kind, file, restoreMode: mode, t } = options;
    const isImage = /^image\/(png|jpeg|webp)$/i.test(file.type) || /\.(png|jpe?g|webp)$/i.test(file.name);
    const isTiff = /^image\/tiff$/i.test(file.type) || /\.(tiff?)$/i.test(file.name);
    const isVectorizeInput = isImage || isTiff;
    const isModel = /\.glb$/i.test(file.name);
    const isZip = /\.zip$/i.test(file.name) || /zip/i.test(file.type);
    const isSidecarJson = /\.json$/i.test(file.name) || /json/i.test(file.type);

    if (kind === 'image') {
        const accepted = mode === 'raster'
            ? isImage
            : mode === 'vectorize'
                ? isVectorizeInput
                : isModel;
        if (!accepted) {
            return {
                ok: false,
                error: mode === 'raster'
                    ? t('georef.errImageType')
                    : mode === 'vectorize'
                        ? t('georef.errVectorizeType')
                        : t('georef.errModelType'),
            };
        }
        const limit = mode === 'model3d' || mode === 'vectorize'
            ? MAX_VECTORIZE_BYTES
            : MAX_IMAGE_BYTES;
        if (file.size > limit) {
            return {
                ok: false,
                error: mode === 'raster'
                    ? t('georef.errImageSize')
                    : mode === 'vectorize'
                        ? t('georef.errVectorizeSize')
                        : t('georef.errInputSize'),
            };
        }
        return { ok: true };
    }

    if (!isSidecarJson && !isZip) {
        return { ok: false, error: t('georef.errSidecarType') };
    }
    const maxSidecar = isZip ? MAX_SIDECAR_ZIP_BYTES : MAX_SIDECAR_BYTES;
    if (file.size > maxSidecar) {
        return { ok: false, error: t('georef.errSidecarSize') };
    }
    return { ok: true };
}
