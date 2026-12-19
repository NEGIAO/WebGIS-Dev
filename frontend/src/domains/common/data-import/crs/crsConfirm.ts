/**
 * crsConfirm.ts — 非原生坐标系（非 EPSG:4326 / EPSG:3857）导入前遮罩确认工具
 *
 * 职责：
 * 1. 判断坐标系是否属于引擎原生支持（EPSG:4326 / EPSG:3857 / CRS84）；
 * 2. 将 EPSG / WKT / PROJ 编码解析为用户可读的坐标系摘要（家族、带号、中央经线、椭球、数据量与基准风险）；
 * 3. 在执行全量几何解析与重投影之前，借助现有导入管线的 waitForInput({ display: 'overlay' })
 *    在 GlobalLoading 遮罩中暂停，等待用户决定「继续转换并导入」或「取消导入」。
 */

import { ImportPipelineError } from '../pipeline/errors';
import type { ImportContext } from '../pipeline/types';
import { buildCrsDatumWarning, describeGaussKruger } from './crsPresets';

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
    if (raw === 'CRS84' || raw === 'OGC:CRS84' || raw === 'URN:OGC:DEF:CRS:OGC:1.3:CRS84') return true;
    if (raw === 'URN:OGC:DEF:CRS:EPSG::4326' || raw === 'URN:OGC:DEF:CRS:EPSG::3857') return true;
    if (raw === 'EPSG:900913' || raw === '900913') return true;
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
            return '文件内声明';
        case 'inferred':
            return '坐标特征推断';
        case 'ambiguous':
            return '存在歧义（需复核）';
        case 'override':
            return '手动指定';
        default:
            return '自动识别';
    }
}

/**
 * 将 EPSG / WKT / PROJ 编码解析为遮罩卡片可读的结构化信息。
 */
export function describeCrsForConfirm(options: DescribeCrsConfirmOptions): CrsConfirmInfo {
    const code = String(options.code || '').trim();
    const upper = code.toUpperCase();
    const epsgNum = /^EPSG:(\d{3,6})$/.test(upper) ? Number(upper.slice(5)) : Number.NaN;
    const datasetName = String(options.datasetName || '当前数据').trim();
    const sourceLabel = confidenceText(options.confidence, options.sourceLabel);
    const datumWarning = options.datumWarning ?? buildCrsDatumWarning(code);

    let label = options.backendName || options.prjName || code || '未知坐标系';
    let family = options.backendIsProjected ? '投影坐标系' : '非原生坐标系';
    let detail = '';

    // ① UTM（WGS84）北半球 32601~32660 / 南半球 32701~32760
    if (epsgNum >= 32601 && epsgNum <= 32660) {
        const zone = epsgNum - 32600;
        const cm = zone * 6 - 183;
        label = `WGS 84 / UTM zone ${zone}N`;
        family = 'UTM 投影';
        detail = `第 ${zone} 带 · 北半球 · 中央经线 ${cm >= 0 ? `${cm}°E` : `${Math.abs(cm)}°W`} · 米`;
    } else if (epsgNum >= 32701 && epsgNum <= 32760) {
        const zone = epsgNum - 32700;
        const cm = zone * 6 - 183;
        label = `WGS 84 / UTM zone ${zone}S`;
        family = 'UTM 投影';
        detail = `第 ${zone} 带 · 南半球 · 中央经线 ${cm >= 0 ? `${cm}°E` : `${Math.abs(cm)}°W`} · 米`;
    } else {
        // ② 中国三大高斯-克吕格体系（CGCS2000 / 西安 1980 / 北京 1954）
        const gk = describeGaussKruger(code);
        if (gk) {
            label = `${gk.label} / ${gk.degree} 度带`;
            family = '高斯-克吕格投影';
            detail = [
                gk.withZonePrefix ? `带号 ${gk.zone}（含带号前缀）` : `带号 ${gk.zone}（无前缀）`,
                `中央经线 ${gk.centralMeridian}°E`,
                `椭球 ${gk.ellps}`,
                '米',
            ].join(' · ');
        } else if (epsgNum === 4490) {
            label = 'CGCS2000';
            family = '地理坐标系';
            detail = 'GRS80 椭球 · 经纬度（度）';
        } else if (epsgNum === 4610) {
            label = '西安 1980';
            family = '地理坐标系';
            detail = 'IAU76 椭球 · 经纬度（度）';
        } else if (epsgNum === 4214) {
            label = '北京 1954';
            family = '地理坐标系';
            detail = 'Krasovsky 椭球 · 经纬度（度）';
        } else if (epsgNum === 2326) {
            label = 'Hong Kong 1980 Grid';
            family = '地方方格网投影';
            detail = '横轴墨卡托 · 国际椭球 · 米';
        } else if (epsgNum === 3826) {
            label = 'TWD97 / TM2 zone 121';
            family = '地方投影';
            detail = '中央经线 121°E · GRS80 · 米';
        } else if (upper.startsWith('ESRI:')) {
            label = options.backendName || options.prjName || upper;
            family = 'ESRI 投影坐标系';
            detail = options.backendUnits
                ? `ESRI 权威代码 · 单位 ${options.backendUnits}`
                : 'ESRI 权威代码（由后端 pyproj 解析）';
        } else if (/^EPSG:\d{3,6}\+\d{3,6}$/.test(upper)) {
            const [horiz, vert] = upper.slice(5).split('+');
            label = options.backendName || upper;
            family = '复合坐标系（水平 + 垂直）';
            detail = `水平 EPSG:${horiz} + 垂直 EPSG:${vert}（当前仅变换水平坐标，高程 Z 原样保留）`;
        } else if (upper.startsWith('WKT:')) {
            label = options.prjName || options.backendName || '自定义 WKT 投影';
            family = 'WKT 投影定义';
            detail = options.backendUnits ? `单位 ${options.backendUnits}` : '来自 .prj / WKT 定义';
        } else if (upper.startsWith('PROJ:')) {
            label = options.backendName || '自定义 PROJ 定义';
            family = 'PROJ 字符串投影';
            detail = options.backendUnits ? `单位 ${options.backendUnits}` : '来自 +proj= 定义';
        } else if (options.backendUnits) {
            detail = `单位 ${options.backendUnits}`;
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
}

/**
 * 若检测到非原生坐标系（非 4326 / 3857），在 GlobalLoading 遮罩中暂停等待用户确认。
 * - 返回 true 表示允许继续重投影与导入；
 * - 用户点击「取消导入」时抛出 ImportPipelineError('CANCELLED', ...)。
 */
export async function confirmNonNativeCrs(
    context: Pick<ImportContext, 'itemId' | 'waitForInput' | 'yieldToMain'> | undefined | null,
    options: ConfirmNonNativeCrsInput,
): Promise<boolean> {
    if (!context || typeof context.waitForInput !== 'function') return true;
    if (options.skipIfOverride || options.confidence === 'override') return true;
    if (isNativeCrs(options.code)) return true;

    const info = describeCrsForConfirm(options);
    const answer = await context.waitForInput<{ action?: string } | string | boolean>({
        itemId: context.itemId,
        kind: 'crs-confirm',
        display: 'overlay',
        prompt: `检测到非原生坐标系 ${info.label}（${info.code}），是否转换并导入？`,
        meta: info as unknown as Record<string, unknown>,
    });

    const cancelled =
        answer === false ||
        answer === 'cancel' ||
        (typeof answer === 'object' && answer !== null && answer.action === 'cancel');

    if (cancelled) {
        throw new ImportPipelineError(
            'CANCELLED',
            `已取消非原生坐标系转换：${info.datasetName}（${info.code}）`,
        );
    }

    // 确认后先让出一次主线程，确保遮罩立即切回「正在转换坐标系…」状态
    if (typeof context.yieldToMain === 'function') {
        await context.yieldToMain();
    }
    return true;
}
