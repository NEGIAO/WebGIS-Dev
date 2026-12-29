/**
 * crsConfirm.ts — 非原生坐标系（非 EPSG:4326 / EPSG:3857）导入前遮罩确认工具
 *
 * 职责：
 * 1. 判断坐标系是否属于引擎原生支持（EPSG:4326 / EPSG:3857 / CRS84 各写法）；
 * 2. 将 EPSG / WKT / PROJ 编码解析为用户可读的坐标系摘要（家族、带号、中央经线、椭球、数据量与基准风险）；
 *    文案随界面语言（异步语言包 misc.common.importCrs*），中文界面保持原有措辞；
 * 3. 在执行全量几何解析与重投影之前，借助现有导入管线的 waitForInput({ display: 'overlay' })
 *    在 GlobalLoading 遮罩中暂停，等待用户决定「继续转换并导入」或「跳过此数据集」。
 */

import { loadLocaleMessages, translate } from '@common/app/useLocale';
import { ImportPipelineError } from '../pipeline/errors';
import type { ImportContext } from '../pipeline/types';
import { buildCrsDatumWarning, describeGaussKruger } from './crsPresets';
import {
    recommendRasterReprojectMode,
    type RasterReprojectMode,
    type RasterReprojectReason,
} from './rasterReproject';

/** 遮罩确认请求附带的可序列化坐标系信息 */
export interface CrsConfirmInfo {
    /** 规范化编码或别名（如 EPSG:32650 / EPSG:4547 / WKT:PRJ_...） */
    code: string;
    /** 可读主标题（如 WGS 84 / UTM 50N、CGCS2000 / 3 度带） */
    label: string;
    /** 坐标系类别标签（如 UTM 投影、高斯-克吕格投影、地理坐标系、自定义 WKT） */
    family: string;
    /** 关键参数摘要（如 带号 50 · 北半球 · 中央经线 117°E · WGS84） */
    detail: string;
    /** 判定来源文案（如 文件声明 / .prj、GeoKeys、SRID 头、坐标推断） */
    sourceLabel: string;
    /** 基准转换风险提示（如西安 80 / 北京 54 缺七参数） */
    datumWarning: string;
    /** 数据集/文件名 */
    datasetName: string;
    /** 要素数量（若已轻量获取） */
    featureCount?: number;
    /** 文件体积（字节，若可知） */
    fileSizeBytes?: number;
    /** 是否为异步重投影提醒（默认 true） */
    isNonNative: true;
    /** 栅格双模重投影选择与智能推荐（矢量确认不设置此字段） */
    reprojectChoice?: {
        recommended: RasterReprojectMode;
        reason: RasterReprojectReason;
    };
}

export interface DescribeCrsConfirmOptions {
    code: string;
    datasetName?: string;
    prjName?: string;
    backendName?: string;
    backendUnits?: string;
    backendIsProjected?: boolean;
    sourceLabel?: string;
    confidence?: 'override' | 'declared' | 'inferred' | 'ambiguous' | 'default';
    datumWarning?: string;
    featureCount?: number;
    fileSizeBytes?: number;
}

/** 仅 WGS84 / Web 墨卡托视为原生免确认坐标系 */
export function isNativeCrs(code?: string | null): boolean {
    const raw = String(code ?? '').trim().toUpperCase();
    if (!raw) return true;
    if (raw === 'EPSG:4326' || raw === 'EPSG:3857' || raw === '4326' || raw === '3857') return true;
    if (
        raw === 'CRS84' ||
        raw === 'CRS:84' ||
        raw === 'OGC:CRS84' ||
        raw === 'OGC:CRS:84' ||
        raw === 'URN:OGC:DEF:CRS:OGC:1.3:CRS84' ||
        raw === 'URN:OGC:DEF:CRS:OGC::CRS84'
    ) {
        return true;
    }
    if (raw === 'URN:OGC:DEF:CRS:EPSG::4326' || raw === 'URN:OGC:DEF:CRS:EPSG::3857') return true;
    if (raw === 'EPSG:900913' || raw === '900913' || raw === 'EPSG:102100' || raw === 'EPSG:102113') return true;
    return false;
}

/** 格式化文件体积为可读文本 */
export function formatByteSize(bytes?: number): string {
    const value = Number(bytes);
    if (!Number.isFinite(value) || value <= 0) return '';
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
    return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function confidenceText(confidence?: DescribeCrsConfirmOptions['confidence'], fallback?: string): string {
    if (fallback) return fallback;
    switch (confidence) {
        case 'declared':
            return translate('common.importCrsSourceDeclared');
        case 'inferred':
            return translate('common.importCrsSourceInferred');
        case 'ambiguous':
            return translate('common.importCrsSourceAmbiguous');
        case 'override':
            return translate('common.importCrsSourceOverride');
        default:
            return translate('common.importCrsSourceAuto');
    }
}

/** 中央经线文本：东经正数写 °E，西经负数写 °W（沿用中文/英文通用格式） */
function formatCentralMeridian(cm: number): string {
    return cm >= 0 ? `${cm}°E` : `${Math.abs(cm)}°W`;
}

/**
 * 将 EPSG / WKT / PROJ 编码解析为遮罩卡片可读的结构化信息（文案随界面语言）。
 */
export function describeCrsForConfirm(options: DescribeCrsConfirmOptions): CrsConfirmInfo {
    const code = String(options.code || '').trim();
    const upper = code.toUpperCase();
    const epsgNum = /^EPSG:(\d{3,6})$/.test(upper) ? Number(upper.slice(5)) : Number.NaN;
    const datasetName = String(options.datasetName || translate('common.importCrsDefaultDataset')).trim();
    const sourceLabel = confidenceText(options.confidence, options.sourceLabel);
    const datumWarning = options.datumWarning ?? buildCrsDatumWarning(code);

    let label = options.backendName || options.prjName || code || translate('common.importCrsUnknown');
    let family = options.backendIsProjected
        ? translate('common.importCrsFamilyProjected')
        : translate('common.importCrsFamilyNonNative');
    let detail = '';

    // ① UTM（WGS84）北半球 32601~32660 / 南半球 32701~32760
    if (epsgNum >= 32601 && epsgNum <= 32660) {
        const zone = epsgNum - 32600;
        const cm = zone * 6 - 183;
        label = `WGS 84 / UTM zone ${zone}N`;
        family = translate('common.importCrsFamilyUtm');
        detail = translate('common.importCrsDetailUtm', {
            zone,
            hemisphere: translate('common.importCrsHemisphereNorth'),
            cm: formatCentralMeridian(cm),
        });
    } else if (epsgNum >= 32701 && epsgNum <= 32760) {
        const zone = epsgNum - 32700;
        const cm = zone * 6 - 183;
        label = `WGS 84 / UTM zone ${zone}S`;
        family = translate('common.importCrsFamilyUtm');
        detail = translate('common.importCrsDetailUtm', {
            zone,
            hemisphere: translate('common.importCrsHemisphereSouth'),
            cm: formatCentralMeridian(cm),
        });
    } else {
        // ② 中国三大高斯-克吕格体系（CGCS2000 / 西安 1980 / 北京 1954）
        const gk = describeGaussKruger(code);
        if (gk) {
            const datumLabel = gk.datum === 'xian1980'
                ? translate('common.importCrsDatumXian80')
                : gk.datum === 'beijing1954'
                    ? translate('common.importCrsDatumBeijing54')
                    : gk.label;
            label = `${datumLabel} / ${translate('common.importCrsGkZoneSuffix', { degree: gk.degree })}`;
            family = translate('common.importCrsFamilyGk');
            detail = translate(
                gk.withZonePrefix ? 'common.importCrsDetailGkPrefixed' : 'common.importCrsDetailGkNoPrefix',
                { zone: gk.zone, cm: gk.centralMeridian, ellps: gk.ellps },
            );
        } else if (epsgNum === 4490) {
            label = 'CGCS2000';
            family = translate('common.importCrsFamilyGeographic');
            detail = translate('common.importCrsDetailCgcs2000');
        } else if (epsgNum === 4610) {
            label = translate('common.importCrsDatumXian80');
            family = translate('common.importCrsFamilyGeographic');
            detail = translate('common.importCrsDetailXian80');
        } else if (epsgNum === 4214) {
            label = translate('common.importCrsDatumBeijing54');
            family = translate('common.importCrsFamilyGeographic');
            detail = translate('common.importCrsDetailBeijing54');
        } else if (epsgNum === 2326) {
            label = 'Hong Kong 1980 Grid';
            family = translate('common.importCrsFamilyLocalGrid');
            detail = translate('common.importCrsDetailHk80');
        } else if (epsgNum === 3826) {
            label = 'TWD97 / TM2 zone 121';
            family = translate('common.importCrsFamilyLocalProjected');
            detail = translate('common.importCrsDetailTwd97');
        } else if (upper.startsWith('ESRI:')) {
            label = options.backendName || options.prjName || upper;
            family = translate('common.importCrsFamilyEsri');
            detail = options.backendUnits
                ? translate('common.importCrsDetailEsriUnits', { units: options.backendUnits })
                : translate('common.importCrsDetailEsri');
        } else if (/^EPSG:\d{3,6}\+\d{3,6}$/.test(upper)) {
            const [horiz, vert] = upper.slice(5).split('+');
            label = options.backendName || upper;
            family = translate('common.importCrsFamilyCompound');
            detail = translate('common.importCrsDetailCompound', {
                horizontal: `EPSG:${horiz}`,
                vertical: `EPSG:${vert}`,
            });
        } else if (upper.startsWith('WKT:')) {
            label = options.prjName || options.backendName || translate('common.importCrsFamilyWkt');
            family = translate('common.importCrsFamilyWkt');
            detail = options.backendUnits
                ? translate('common.importCrsDetailUnits', { units: options.backendUnits })
                : translate('common.importCrsDetailWkt');
        } else if (upper.startsWith('PROJ:')) {
            label = options.backendName || translate('common.importCrsFamilyProj');
            family = translate('common.importCrsFamilyProj');
            detail = options.backendUnits
                ? translate('common.importCrsDetailUnits', { units: options.backendUnits })
                : translate('common.importCrsDetailProj');
        } else if (options.backendUnits) {
            detail = translate('common.importCrsDetailUnits', { units: options.backendUnits });
        }
    }

    return {
        code: code || 'UNKNOWN',
        label,
        family,
        detail,
        sourceLabel,
        datumWarning,
        datasetName,
        ...(Number.isFinite(options.featureCount) && (options.featureCount as number) > 0
            ? { featureCount: options.featureCount }
            : {}),
        ...(Number.isFinite(options.fileSizeBytes) && (options.fileSizeBytes as number) > 0
            ? { fileSizeBytes: options.fileSizeBytes }
            : {}),
        isNonNative: true,
    };
}

export interface ConfirmNonNativeCrsInput extends DescribeCrsConfirmOptions {
    /** 若为 true（例如用户已在上传区显式 overrideCrs），跳过重复弹窗 */
    skipIfOverride?: boolean;
    /**
     * 强制在遮罩中确认一次（即使 confidence=override / skipIfOverride=true）。
     * 用于后端重投影等有服务端成本的操作：手动指定源坐标系后仍需让用户确认转换。
     */
    forceConfirm?: boolean;
}

/**
 * 若检测到非原生坐标系（非 4326 / 3857），在 GlobalLoading 遮罩中暂停等待用户确认。
 * - 返回 true 表示允许继续重投影与导入；
 * - 用户点击「跳过此数据集」时抛出 ImportPipelineError('CANCELLED', ...)（批量导入中仅跳过该数据集）。
 */
export async function confirmNonNativeCrs(
    context: Pick<ImportContext, 'itemId' | 'waitForInput' | 'yieldToMain'> | undefined | null,
    options: ConfirmNonNativeCrsInput,
): Promise<boolean> {
    if (!context || typeof context.waitForInput !== 'function') return true;
    if (!options.forceConfirm && (options.skipIfOverride || options.confidence === 'override')) return true;
    if (isNativeCrs(options.code)) return true;

    await loadLocaleMessages().catch(() => {});
    const info = describeCrsForConfirm(options);
    const answer = await context.waitForInput<{ action?: string } | string | boolean>({
        itemId: context.itemId,
        kind: 'crs-confirm',
        display: 'overlay',
        prompt: translate('common.importCrsPrompt', { label: info.label, code: info.code }),
        meta: info as unknown as Record<string, unknown>,
    });

    const cancelled =
        answer === false ||
        answer === 'cancel' ||
        (typeof answer === 'object' && answer !== null && answer.action === 'cancel');

    if (cancelled) {
        throw new ImportPipelineError(
            'CANCELLED',
            translate('common.importCrsCancelMessage', { name: info.datasetName, code: info.code }),
        );
    }

    // 确认后先让出一次主线程，确保遮罩立即切回「正在转换坐标系…」状态
    if (typeof context.yieldToMain === 'function') {
        await context.yieldToMain();
    }
    return true;
}

/**
 * 栅格专用的非原生坐标系确认入口：向用户展示「前端在线解析 / 后端重投影」双模选项及智能默认推荐。
 * - 矢量数据继续调用 `confirmNonNativeCrs`，此函数不影响既有调用方契约；
 * - 返回用户选定的 `'frontend'` 或 `'backend'`（旧式 `{ action: 'confirm' }` / `true` 默认取推荐模式）；
 * - 用户取消时抛出 `ImportPipelineError('CANCELLED', ...)`。
 */
export async function confirmNonNativeRasterCrs(
    context: Pick<ImportContext, 'itemId' | 'waitForInput' | 'yieldToMain'> | undefined | null,
    options: ConfirmNonNativeCrsInput,
): Promise<RasterReprojectMode> {
    if (isNativeCrs(options.code)) return 'frontend';
    const recommendation = recommendRasterReprojectMode({
        fileSizeBytes: options.fileSizeBytes,
    });
    if (!context || typeof context.waitForInput !== 'function') {
        return recommendation.recommended;
    }
    if (!options.forceConfirm && (options.skipIfOverride || options.confidence === 'override')) {
        return recommendation.recommended;
    }

    await loadLocaleMessages().catch(() => {});
    const info: CrsConfirmInfo = {
        ...describeCrsForConfirm(options),
        reprojectChoice: {
            recommended: recommendation.recommended,
            reason: recommendation.reason,
        },
    };
    const answer = await context.waitForInput<{ action?: string; mode?: string } | string | boolean>({
        itemId: context.itemId,
        kind: 'crs-confirm',
        display: 'overlay',
        prompt: translate('common.importCrsPrompt', { label: info.label, code: info.code }),
        meta: info as unknown as Record<string, unknown>,
    });

    const cancelled =
        answer === false ||
        answer === 'cancel' ||
        (typeof answer === 'object' && answer !== null && answer.action === 'cancel');
    if (cancelled) {
        throw new ImportPipelineError(
            'CANCELLED',
            translate('common.importCrsCancelMessage', { name: info.datasetName, code: info.code }),
        );
    }

    let selected: RasterReprojectMode = recommendation.recommended;
    if (answer === 'frontend' || answer === 'backend') {
        selected = answer;
    } else if (typeof answer === 'object' && answer !== null) {
        if (answer.mode === 'frontend' || answer.mode === 'backend') {
            selected = answer.mode;
        } else if (answer.action === 'frontend' || answer.action === 'backend') {
            selected = answer.action;
        }
    }

    if (typeof context.yieldToMain === 'function') {
        await context.yieldToMain();
    }
    return selected;
}
