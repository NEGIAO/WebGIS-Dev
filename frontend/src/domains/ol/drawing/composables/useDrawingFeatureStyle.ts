/**
 * 绘制要素样式功能库
 * 负责 drawType/styleParams 驱动的基础形状、箭头、军标与选中高亮样式。
 */

import { Fill, Stroke, Style } from 'ol/style';
import { createStyleDocument, resolvePresentation } from '@common/portrayal';
import { readThemeToken } from '@common/utils/themeTokens';
import { compileOlGeometry, olColorWithOpacity } from '@ol/services/portrayal/olPresentationCompiler';
import {
    buildSmallArrowHeadPolygon,
    buildTaperedArrowPolygon,
} from '@ol/drawing/geometry/drawingGeometryUtils';
import {
    hasFill,
    normalizeDrawingStyleParams,
} from '@ol/drawing/registry/drawingToolRegistry';

/**
 * 将 HEX 颜色转换为 rgba 字符串（委托统一编译器）
 * @param {string} hex
 * @param {number} alpha
 * @returns {string}
 */
export function hexToRgba(hex: any, alpha = 1) {
    return olColorWithOpacity(String(hex || readThemeToken('--map-draw-default', 'rgb(39, 174, 96)')), alpha);
}

/**
 * 构建通用描边配置（经统一表达编译器产出）
 * @param {Object} params
 * @returns {Stroke}
 */
export function buildDrawingStroke(params: any = {}) {
    const p = normalizeDrawingStyleParams(params);
    const resolved = resolvePresentation(
        createStyleDocument({
            sourcePolicy: 'replace',
            strokeColor: p.strokeColor,
            strokeOpacity: p.strokeOpacity,
            strokeWidth: p.strokeWidth,
            lineDash: p.strokeDashType === 'dashed' ? 'dash' : 'solid',
            lineCap: 'round',
            lineJoin: 'round',
            casingWidth: 0,
        }, 'draw'),
    );
    const stroke = compileOlGeometry(resolved).at(-1)!.getStroke()!;
    if (p.strokeDashType === 'dashed') stroke.setLineDash([p.dashLength, p.dashGap]);
    return stroke;
}

/**
 * 创建普通点线面/圆样式（统一委托 compileOlGeometry，支持 SymbolForge 点符号）
 * @param {string} drawType
 * @param {Object} params
 * @returns {Style|Style[]}
 */
export function createBasicDrawingStyle(drawType: any, params: any = {}) {
    const p = normalizeDrawingStyleParams(params);
    const isLineLike = drawType === 'LineString' || drawType === 'CircleOutline';
    const isArea = hasFill(drawType) || ['Polygon', 'Rectangle', 'Ellipse'].includes(drawType);
    const resolved = resolvePresentation(
        createStyleDocument({
            sourcePolicy: 'replace',
            fillColor: drawType === 'Point' ? p.strokeColor : p.fillColor,
            fillOpacity: drawType === 'Point' ? p.strokeOpacity * 0.85 : (isArea ? p.fillOpacity : 0),
            strokeColor: p.strokeColor,
            strokeOpacity: p.strokeOpacity,
            strokeWidth: p.strokeWidth,
            // CircleOutline 的 params.radius 是地理半径（米），不能作为点符号像素半径传给 portrayal 文档（上限 128）。
            ...(drawType === 'Point' ? { pointRadius: Math.min(128, Math.max(0, p.radius)) } : {}),
            lineDash: p.strokeDashType === 'dashed' ? 'dash' : 'solid',
            lineCap: 'round',
            lineJoin: 'round',
            casingWidth: isLineLike ? 1.2 : 0,
        }, 'draw'),
    );
    const compiled = compileOlGeometry(resolved);
    return compiled.length === 1 ? compiled[0] : compiled;
}

/**
 * 创建小箭头样式（线 + 三角箭头头）
 * @param {Feature} feature
 * @param {Object} params
 * @returns {Style|Style[]}
 */
export function createSmallArrowStyle(feature: any, params: any = {}) {
    const p = normalizeDrawingStyleParams(params);
    const geometry = feature?.getGeometry?.();
    const coords = geometry?.getCoordinates?.();
    const arrowHead = buildSmallArrowHeadPolygon(coords, p);
    if (!arrowHead) return new Style({ stroke: buildDrawingStroke(p) });

    const rgba = hexToRgba(p.strokeColor, p.strokeOpacity);
    return [
        new Style({ stroke: buildDrawingStroke(p) }),
        new Style({
            geometry: arrowHead,
            fill: new Fill({ color: rgba }),
            stroke: new Stroke({ color: rgba, width: 1 }),
        }),
    ];
}

/**
 * 创建风向箭头样式（平滑渐宽 Polygon）
 * @param {Feature} feature
 * @param {Object} params
 * @returns {Style}
 */
export function createWindArrowStyle(feature: any, params: any = {}) {
    const p = normalizeDrawingStyleParams(params);
    const coords = feature?.getGeometry?.()?.getCoordinates?.();
    const polygon = buildTaperedArrowPolygon(coords, p, true);
    if (!polygon) return new Style({ stroke: buildDrawingStroke(p) });

    return new Style({
        geometry: polygon,
        stroke: new Stroke({
            color: hexToRgba(p.strokeColor, p.strokeOpacity),
            width: p.strokeWidth,
            lineJoin: 'round',
            lineCap: 'round',
        }),
        fill: new Fill({ color: hexToRgba(p.fillColor || p.strokeColor, p.fillOpacity) }),
    });
}

/**
 * OL 传给自定义 renderer 的运行时状态。
 * 公开类型 `ol/render.State` 只声明了 context/feature/geometry 等字段，未暴露画布变换矩阵，
 * 但运行时对象确实携带（OL 内建 renderer 亦直接取用），故此处按实际形状显式声明。
 */
interface CustomRendererState {
    geometry?: any;
    /** Canvas 2D 上下文（渐变填充用） */
    context?: any;
    /** 坐标 → 像素的 2D 仿射矩阵 [a, b, c, d, e, f] */
    coordinateToPixelTransform?: ArrayLike<number>;
}

/**
 * 创建军标攻击箭头样式（Canvas renderer + 渐变填充）
 * @param {Feature} feature
 * @param {Object} params
 * @returns {Style}
 */
export function createBattleArrowStyle(feature: any, params: any = {}) {
    const p = normalizeDrawingStyleParams(params);
    let cachedGeometry: any = null;
    let cachedRevision = -1;
    let cachedRing: any = null;
    return new Style({
        renderer: (pixelCoordinates, state: CustomRendererState) => {
            const geometry = state.geometry || feature?.getGeometry?.();
            const revision = geometry?.getRevision?.() ?? -1;
            let ring = cachedRing;
            if (!ring || geometry !== cachedGeometry || revision < 0 || revision !== cachedRevision) {
                const coords = geometry?.getCoordinates?.();
                const polygon = buildTaperedArrowPolygon(coords, p, false);
                ring = polygon?.getCoordinates?.()?.[0] || null;
                cachedGeometry = geometry;
                cachedRevision = revision;
                cachedRing = ring;
            }
            if (!ring?.length) return;

            const transform = state.coordinateToPixelTransform;
            let pixelRing: any = null;
            if (transform) {
                pixelRing = ring.map((coord: number[]) => [
                    transform[0] * coord[0] + transform[2] * coord[1] + transform[4],
                    transform[1] * coord[0] + transform[3] * coord[1] + transform[5],
                ]);
            } else if (Array.isArray(pixelCoordinates)) {
                pixelRing = normalizePixelCoordinates(pixelCoordinates, p);
            }
            if (!pixelRing?.length) return;

            const context = state.context;
            if (!context) return;

            const tail = pixelRing[0];
            const head = pixelRing[Math.floor(pixelRing.length / 2)] || pixelRing[pixelRing.length - 1];
            const gradient = context.createLinearGradient(tail[0], tail[1], head[0], head[1]);
            gradient.addColorStop(0, hexToRgba(p.gradientStartColor, p.gradientStartOpacity));
            gradient.addColorStop(1, hexToRgba(p.gradientEndColor, p.gradientEndOpacity));

            context.save();
            context.beginPath();
            context.moveTo(pixelRing[0][0], pixelRing[0][1]);
            for (let i = 1; i < pixelRing.length; i += 1) {
                context.lineTo(pixelRing[i][0], pixelRing[i][1]);
            }
            context.closePath();
            context.fillStyle = gradient;
            context.fill();
            context.strokeStyle = hexToRgba(p.strokeColor, p.strokeOpacity);
            context.lineWidth = p.strokeWidth;
            context.lineJoin = 'round';
            context.lineCap = 'round';
            context.stroke();
            context.restore();
        },
    });
}

/**
 * 创建 drawType/styleParams 对应样式
 * @param {string} drawType
 * @param {Object} params
 * @param {Feature} [feature]
 * @returns {Style|Style[]|null}
 */
export function createDrawingStyleFromParams(drawType: any, params = {}, feature = null) {
    if (drawType === 'Arrow') return createSmallArrowStyle(feature, params);
    if (drawType === 'WindArrow') return createWindArrowStyle(feature, params);
    if (drawType === 'BattleArrow') return createBattleArrowStyle(feature, params);
    return createBasicDrawingStyle(drawType, params);
}

/**
 * 将要素自身的 drawType/styleParams 应用为 OL style
 * @param {Feature} feature
 * @returns {Style|Style[]|null}
 */
export function applyDrawingFeatureStyle(feature: any) {
    const drawType = feature?.get?.('drawType');
    const params = feature?.get?.('styleParams');
    if (!drawType || !params) return null;
    const style = createDrawingStyleFromParams(drawType, params, feature);
    if (style) feature.setStyle(style);
    return style;
}

/**
 * 构建选中高亮叠加样式（光晕 + 虚线描边），供绘制/通用两种高亮复用
 * @param {Object} params - 归一化后的样式参数（取线宽/半径作为高亮基准）
 * @returns {Style[]}
 */
function buildSelectionOverlayStyles(params: any, drawType?: any) {
    const isPoint = !drawType || drawType === 'Point';
    const basePointRadius = isPoint
        ? Math.min(120, Math.max(0, Number(params.radius) || 0))
        : undefined;
    const outerResolved = resolvePresentation(
        createStyleDocument({
            sourcePolicy: 'replace',
            fillColor: readThemeToken('--map-edit-teal', 'rgb(26, 188, 156)'),
            fillOpacity: 0.08,
            strokeColor: 'rgba(26, 188, 156, 0.55)',
            strokeWidth: params.strokeWidth + 6,
            ...(basePointRadius !== undefined ? { pointRadius: basePointRadius + 8 } : {}),
            casingWidth: 0,
        }, 'selected'),
    );
    const innerResolved = resolvePresentation(
        createStyleDocument({
            sourcePolicy: 'replace',
            fillColor: readThemeToken('--map-edit-teal', 'rgb(26, 188, 156)'),
            fillOpacity: 0.08,
            strokeColor: readThemeToken('--map-edit-teal', 'rgb(26, 188, 156)'),
            strokeWidth: params.strokeWidth + 2,
            ...(basePointRadius !== undefined ? { pointRadius: basePointRadius + 4 } : {}),
            lineDash: 'dash',
            casingWidth: 0,
        }, 'editing'),
    );
    return [...compileOlGeometry(outerResolved), ...compileOlGeometry(innerResolved)];
}

/**
 * 创建选中高亮样式（绘制要素：基础样式 + 高亮叠加）
 * @param {Feature} feature
 * @returns {Style[]}
 */
export function createSelectionHighlightStyle(feature: any) {
    const params = normalizeDrawingStyleParams(feature?.get?.('styleParams') || {});
    const drawType = feature?.get?.('drawType');
    const baseStyle = createDrawingStyleFromParams(drawType, params, feature);
    const baseStyles = Array.isArray(baseStyle) ? baseStyle : baseStyle ? [baseStyle] : [];
    return [...baseStyles, ...buildSelectionOverlayStyles(params, drawType)];
}

/**
 * 判断 feature 是否高级绘制要素
 * @param {Feature} feature
 * @returns {boolean}
 */
export function isDrawingStyledFeature(feature: any) {
    return !!feature?.get?.('drawType') && !!feature?.get?.('styleParams');
}

/**
 * 设置要素绘制类型与样式参数
 * @param {Feature} feature
 * @param {string} drawType
 * @param {Object} params
 * @returns {Object}
 */
export function setDrawingFeatureMetadata(feature: any, drawType: string, params: any = {}) {
    const normalized = normalizeDrawingStyleParams(params);
    feature?.set?.('drawType', drawType);
    feature?.set?.('styleParams', normalized);
    return normalized;
}

/**
 * Canvas renderer 回退路径：将像素路径转换为箭头 Polygon 的像素环
 * @param {Array} pixelCoordinates
 * @param {Object} params
 * @returns {Array|null}
 */
function normalizePixelCoordinates(pixelCoordinates: any, params: any) {
    if (!Array.isArray(pixelCoordinates) || !pixelCoordinates.length) return null;
    let path = pixelCoordinates;
    if (!Array.isArray(pixelCoordinates[0])) {
        path = [];
        for (let i = 0; i < pixelCoordinates.length; i += 2) {
            path.push([pixelCoordinates[i], pixelCoordinates[i + 1]]);
        }
    }
    const pixelPolygon = buildTaperedArrowPolygon(path, params, false);
    return pixelPolygon?.getCoordinates?.()?.[0] || null;
}
