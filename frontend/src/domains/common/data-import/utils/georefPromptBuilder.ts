import type { GeorefEstimateResult } from '@/api/georef';
import { formatMetric } from '@common/data-import/utils/georefTransfer';
import {
    GEOREF_ASPECT_RATIO_PRESETS,
    formatActualAspectRatio,
    type GeorefAspectRatioId,
} from '@common/data-import/utils/georefAspectRatio';

/** 与后端 /api/georef/restore 与 /vectorize 的上传上限对齐 */
export const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
export const MAX_VECTORIZE_BYTES = 64 * 1024 * 1024;
export const MAX_SIDECAR_BYTES = 1024 * 1024;

export type GeorefRestoreMode = 'raster' | 'vectorize' | 'vector' | 'model3d';

export function buildGeorefPromptText(params: {
    estimate: GeorefEstimateResult | null;
    expectedSize: { width: number; height: number };
    aspectRatioId: GeorefAspectRatioId;
    bbox: { minLat: number; maxLat: number };
    taskKey: string;
    t: (key: string, params?: Record<string, any>) => string;
}): string {
    const { estimate: info, expectedSize: expected, aspectRatioId, bbox, taskKey, t } = params;
    const w = info?.out_w ?? expected.width;
    const h = info?.out_h ?? expected.height;
    const preset = GEOREF_ASPECT_RATIO_PRESETS.find((item) => item.id === aspectRatioId);
    const ratioLabel = preset?.ratio
        ? preset.badge
        : formatActualAspectRatio(w, h);
    const ratioRule = preset?.ratio
        ? t('georef.promptRatioStrict', { ratio: ratioLabel })
        : t('georef.promptRatioFree', { ratio: ratioLabel });
    // 两级插值：先把任务描述里的 {w}/{h}/{ratio} 等填掉，再整体注入第 6 条。
    // 未提供的占位符由 interpolate 原样保留，不会抛错也不会留下半成品。
    const centerLat = (bbox.minLat + bbox.maxLat) / 2;
    const latScale = Math.cos((centerLat * Math.PI) / 180);
    const taskParams = {
        w,
        h,
        ratio: ratioLabel,
        res: formatMetric(info?.resolution_m ?? 1, 3),
        gw: formatMetric(info?.ground_width_m ?? 0, 0),
        gh: formatMetric(info?.ground_height_m ?? 0, 0),
        tw: formatMetric((info?.ground_width_m ?? 0) * latScale, 2),
        th: formatMetric((info?.ground_height_m ?? 0) * latScale, 2),
    };
    const task = t(taskKey, taskParams);
    return t('georef.prompt', {
        ...taskParams,
        ratioRule,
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

/** 校验待投放的影像/矢量/模型或 sidecar 文件。 */
export function validateGeorefUploadFile(options: {
    kind: 'image' | 'sidecar';
    file: File;
    restoreMode: GeorefRestoreMode;
    t: (key: string, params?: Record<string, any>) => string;
}): { ok: true } | { ok: false; error: string } {
    const { kind, file, restoreMode: mode, t } = options;
    const isImage = /^image\/(png|jpeg|webp)$/i.test(file.type) || /\.(png|jpe?g|webp)$/i.test(file.name);
    const isTiff = /^image\/tiff$/i.test(file.type) || /\.(tiff?)$/i.test(file.name);
    const isVectorizeInput = isImage || isTiff;
    // 排除坐标 sidecar（*.georef.json）：它属于第 2 个投放区，不能当矢量回注载荷提交
    const isVector = /\.(geojson|json)$/i.test(file.name) && !/\.georef\.json$/i.test(file.name);
    const isModel = /\.glb$/i.test(file.name);
    const isSidecar = /\.json$/i.test(file.name) || /json/i.test(file.type);

    if (kind === 'image') {
        const accepted = mode === 'raster'
            ? isImage
            : mode === 'vectorize'
                ? isVectorizeInput
                : mode === 'vector'
                    ? isVector
                    : isModel;
        if (!accepted) {
            return {
                ok: false,
                error: mode === 'raster'
                    ? t('georef.errImageType')
                    : mode === 'vectorize'
                        ? t('georef.errVectorizeType')
                        : mode === 'vector'
                            ? t('georef.errVectorType')
                            : t('georef.errModelType'),
            };
        }
        const limit = mode === 'model3d' || mode === 'vectorize'
            ? MAX_VECTORIZE_BYTES
            : mode === 'vector'
                ? 16 * 1024 * 1024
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

    if (!isSidecar) {
        return { ok: false, error: t('georef.errSidecarType') };
    }
    if (file.size > MAX_SIDECAR_BYTES) {
        return { ok: false, error: t('georef.errSidecarSize') };
    }
    return { ok: true };
}
