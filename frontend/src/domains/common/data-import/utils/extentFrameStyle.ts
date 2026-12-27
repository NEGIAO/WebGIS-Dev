/**
 * @file extentFrameStyle.ts
 * @description 范围框选「高对比测绘取景框」共享色板与纯几何助手（二三维选择器共用，零引擎依赖）。
 *
 * 设计目标：
 *   1. 在浅色街道、深色夜间、高密度卫星影像及水域底图上均保持清晰轮廓（亮白外衬 + 主题深色内核）；
 *   2. 极低透明度内部填充（0.065），不遮挡或染浑选区内地物细节；
 *   3. 统一四角 L 型角标与顶部尺寸标牌格式化，使 2D（OL）与 3D（Cesium）呈现一致的取景器语言。
 */
import { readThemeToken } from '@common/utils/themeTokens';
import { computeExtentMetrics, formatExtentKm } from './extentMetrics';

export type FramePoint = [number, number];

export interface ExtentFramePalette {
    key: string;
    primaryRgb: string;
    primaryDarkRgb: string;
    goldRgb: string;
    previewFill: string;
    previewHalo: string;
    previewStroke: string;
    overlayFill: string;
    overlayHalo: string;
    overlayStroke: string;
    cornerStroke: string;
    crosshairStroke: string;
    labelText: string;
    labelBg: string;
    labelBorder: string;
}

const DEFAULT_PRIMARY_RGB = '76, 175, 80';
const DEFAULT_PRIMARY_DARK_RGB = '46, 125, 50';
const DEFAULT_GOLD_RGB = '201, 162, 39';
const PREVIEW_RGB = '220, 38, 38';

/** 从全局 CSS 令牌解析当前主题取景框色板（绿/蓝主题自动联动，无硬编码 hex）。 */
export function resolveExtentFramePalette(): ExtentFramePalette {
    const primaryRgb = readThemeToken('--brand-primary-rgb', DEFAULT_PRIMARY_RGB);
    const primaryDarkRgb = readThemeToken('--brand-primary-dark-rgb', DEFAULT_PRIMARY_DARK_RGB);
    const goldRgb = readThemeToken('--brand-gold-rgb', DEFAULT_GOLD_RGB);
    return {
        key: `${primaryRgb}|${primaryDarkRgb}|${goldRgb}`,
        primaryRgb,
        primaryDarkRgb,
        goldRgb,
        previewFill: `rgba(${PREVIEW_RGB}, 0.065)`,
        previewHalo: 'rgba(255, 255, 255, 0.88)',
        previewStroke: `rgba(${PREVIEW_RGB}, 0.95)`,
        overlayFill: `rgba(${primaryRgb}, 0.065)`,
        overlayHalo: 'rgba(255, 255, 255, 0.92)',
        overlayStroke: `rgba(${primaryDarkRgb}, 0.94)`,
        cornerStroke: `rgba(${primaryDarkRgb}, 0.98)`,
        crosshairStroke: `rgba(${primaryDarkRgb}, 0.52)`,
        labelText: `rgba(${primaryDarkRgb}, 0.98)`,
        labelBg: 'rgba(255, 255, 255, 0.92)',
        labelBorder: `rgba(${primaryRgb}, 0.55)`,
    };
}

/** 格式化框体顶部尺寸标牌（如「1.49 × 0.93 km」或「450 × 320 m」）。 */
export function formatExtentFrameLabel(bbox: number[] | null | undefined): string {
    const metrics = computeExtentMetrics(bbox);
    if (!metrics.valid) return '';
    if (metrics.widthKm < 1 && metrics.heightKm < 1) {
        return `${Math.round(metrics.widthKm * 1000)} × ${Math.round(metrics.heightKm * 1000)} m`;
    }
    return `${formatExtentKm(metrics.widthKm)} × ${formatExtentKm(metrics.heightKm)} km`;
}

/** 闭合矩形边框 5 点折线（起终点闭合，供 Cesium polyline 等直接消费）。 */
export function buildRectRingCoords(
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
): FramePoint[] {
    return [
        [minX, minY],
        [maxX, minY],
        [maxX, maxY],
        [minX, maxY],
        [minX, minY],
    ];
}

/** 四角 L 型取景器角标（返回 4 组 3 点折线，OL 3857 与 Cesium 4326 共用）。 */
export function buildCornerBracketCoords(
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    lenX: number,
    lenY: number,
): FramePoint[][] {
    const w = Math.max(0, maxX - minX);
    const h = Math.max(0, maxY - minY);
    const lx = Math.min(Math.max(0, lenX), w * 0.34);
    const ly = Math.min(Math.max(0, lenY), h * 0.34);
    if (lx <= 0 || ly <= 0) return [];
    return [
        [[minX, maxY - ly], [minX, maxY], [minX + lx, maxY]],
        [[maxX - lx, maxY], [maxX, maxY], [maxX, maxY - ly]],
        [[maxX, minY + ly], [maxX, minY], [maxX - lx, minY]],
        [[minX + lx, minY], [minX, minY], [minX, minY + ly]],
    ];
}

/** 计算与屏幕尺寸无关的四角 L 臂长，避免小框体角标彼此重叠。 */
export function computeAdaptiveCornerLength(
    span: number,
    pixelSize: number,
    minPx = 10,
    maxPx = 22,
): number {
    if (!Number.isFinite(span) || span <= 0 || !Number.isFinite(pixelSize) || pixelSize <= 0) {
        return 0;
    }
    const pxSpan = span / pixelSize;
    if (pxSpan < 14) return 0;
    const armPx = Math.min(maxPx, Math.max(minPx, pxSpan * 0.16));
    return Math.min(armPx * pixelSize, span * 0.32);
}

/** 生成 3D/Cesium 非交互覆盖层元数据（供 `scene.pick` 与 `selectedEntityChanged` 识别）。 */
export function buildNonInteractiveOverlayMeta(Cesium: any): Record<string, any> {
    const meta = { isSystemOverlay: true, nonInteractive: true };
    return typeof Cesium?.PropertyBag === 'function' ? new Cesium.PropertyBag(meta) : meta;
}
