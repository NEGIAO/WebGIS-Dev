/**
 * 高级 2D 绘制交互功能库
 * 负责矩形/椭圆/圆/箭头等 Draw 生命周期，并写入托管图层（sourceType: draw）。
 */

import Draw from 'ol/interaction/Draw';
import Snap from 'ol/interaction/Snap';
import { unByKey } from 'ol/Observable';
import type Style from 'ol/style/Style';
import { createRandomTemplatePresentation, createStyleDocument } from '@common/portrayal';
import {
    getEllipseGeometryFunction,
    getRectangleGeometryFunction,
} from '@ol/drawing/geometry/drawingGeometryUtils';
import {
    applyDrawingFeatureStyle,
    createDrawingStyleFromParams,
    setDrawingFeatureMetadata,
} from './useDrawingFeatureStyle';
import {
    getDrawingTypeLabel,
    getOpenLayersDrawType,
    hasExplicitDrawingStyleIntent,
    isAdvancedDrawingType,
    normalizeDrawingStyleParams,
    toManagedStyleConfig,
} from '@ol/drawing/registry/drawingToolRegistry';

/**
 * 工厂函数：创建高级绘制交互
 * @param {Object} options
 * @returns {Object}
 */
export interface AdvancedDrawingDeps {
    mapInstanceRef?: { value: any };
    drawSource?: any;
    createManagedVectorLayer?: (...args: any[]) => any;
    emitGraphicsOverview?: (...args: any[]) => any;
    emitUserLayersChange?: (...args: any[]) => any;
    drawStyleConfig?: { value: Record<string, any> };
    drawingStyleParamsRef?: { value: Record<string, any> };
    drawingPanelTouchedRef?: { value: boolean };
    drawGraphicSeedRef?: { value: number };
    userDataLayers?: any[];
}

export function createAdvancedDrawingFeature({
    mapInstanceRef = { value: null },
    drawSource = null,
    createManagedVectorLayer = () => null,
    emitGraphicsOverview = () => {},
    emitUserLayersChange = () => {},
    drawStyleConfig = { value: {} },
    drawingStyleParamsRef = { value: {} },
    drawingPanelTouchedRef = { value: false },
    drawGraphicSeedRef = { value: 1 },
    userDataLayers = [],
}: AdvancedDrawingDeps = {}) {
    let drawInteraction: any = null;
    let snapInteraction: any = null;
    const listenerKeys: any[] = [];

    /**
     * 读取当前绘制样式参数
     * @returns {Object}
     */
    function getCurrentDrawingParams() {
        const fromPanel = drawingStyleParamsRef?.value || {};
        const fromLayerStyle = drawStyleConfig?.value || {};
        return normalizeDrawingStyleParams({
            ...fromLayerStyle,
            ...fromPanel,
            // 兼容旧图层级字段
            fillOpacity:
                fromPanel.fillOpacity ??
                fromLayerStyle.fillOpacity ??
                fromPanel.fillOpacityPct / 100,
            radius: fromPanel.radius ?? fromLayerStyle.pointRadius ?? fromLayerStyle.radius,
        });
    }

    /**
     * 清理高级绘制交互
     */
    function clearAdvancedDrawingInteractions() {
        const map = mapInstanceRef.value;
        if (drawInteraction && map) map.removeInteraction(drawInteraction);
        if (snapInteraction && map) map.removeInteraction(snapInteraction);
        listenerKeys.forEach((key) => unByKey(key));
        listenerKeys.length = 0;
        drawInteraction = null;
        snapInteraction = null;

        const viewport = map?.getViewport?.();
        if (viewport) viewport.style.cursor = '';
    }

    /**
     * 构建 Draw 配置
     * @param {string} type
     * @param {Object} params
     * @returns {Object|null}
     */
    function buildDrawOptions(type: any) {
        const olType = getOpenLayersDrawType(type);
        if (!olType || !drawSource) return null;

        let cachedSketchKey = '';
        let cachedSketchStyle: Style | Style[] | null = null;
        const options: { source: any; type: any; style: (feature: any) => Style | Style[]; geometryFunction?: any } = {
            source: drawSource,
            type: olType,
            // 使用实时样式参数并按参数序列化缓存基础样式，避免 pointermove 每帧重复编译
            style: (feature) => {
                const params = getCurrentDrawingParams();
                if (type === 'Arrow' || type === 'WindArrow' || type === 'BattleArrow') {
                    return createDrawingStyleFromParams(type, params, feature);
                }
                const key = `${type}|${JSON.stringify(params)}`;
                if (key !== cachedSketchKey || !cachedSketchStyle) {
                    cachedSketchKey = key;
                    cachedSketchStyle = createDrawingStyleFromParams(type, params, feature);
                }
                return cachedSketchStyle;
            },
        };

        if (type === 'Rectangle') {
            options.geometryFunction = getRectangleGeometryFunction();
        } else if (type === 'Ellipse') {
            options.geometryFunction = getEllipseGeometryFunction(64);
        }

        return options;
    }

    /**
     * 将绘制完成的 feature 转为托管图层
     * @param {Feature} feature
     * @param {string} type
     * @param {Object} params
     * @returns {Promise<string|null>}
     */
    async function commitDrawingFeature(feature: any, type: string, params: any) {
        if (!feature) return null;

        // 尊重 2D 高级绘制面板当前设置（颜色、线宽、实线/虚线、透明度、箭头渐变），经统一 portrayal 文档入列
        const nextParams: Record<string, any> = { ...params };
        // 面板意图必须在几何派生参数覆盖之前判定：CircleOutline 会把 radius 改为实际绘制半径，
        // 若在其后判定会把未改面板的圆误判为「用户显式设置」，导致永远不随机。
        const explicitIntent = drawingPanelTouchedRef.value
            || hasExplicitDrawingStyleIntent(drawingStyleParamsRef.value);
        if (type === 'CircleOutline') {
            const geometry = feature.getGeometry?.();
            if (geometry?.getRadius) {
                nextParams.radius = geometry.getRadius();
            }
        }
        // 面板被用户显式改过 → 完全尊重面板；未改动 → 随机分配图形与标注模板。
        const drawPresentation = explicitIntent
            ? createStyleDocument({
                sourcePolicy: 'replace',
                fillColor: nextParams.fillColor,
                fillOpacity: nextParams.fillOpacity,
                strokeColor: nextParams.strokeColor,
                strokeOpacity: nextParams.strokeOpacity,
                strokeWidth: nextParams.strokeWidth,
                ...(type === 'Point' ? { pointRadius: nextParams.radius, iconSize: Math.min(256, nextParams.radius * 2) } : {}),
                lineDash: nextParams.strokeDashType === 'dashed' ? 'dash' : 'solid',
                label: { field: '' },
            }, 'draw')
            : createRandomTemplatePresentation({ sourcePolicy: 'replace', labelEnabled: false, labelField: '' });

        setDrawingFeatureMetadata(feature, type, nextParams);
        if (type === 'Arrow' || type === 'WindArrow' || type === 'BattleArrow') {
            applyDrawingFeatureStyle(feature);
        } else {
            feature.setStyle(null);
        }

        // OL Draw 会在 drawend 后再把 feature 插入 source：延迟移除，避免临时绘制层与托管图层重复显示
        window.setTimeout(() => drawSource?.removeFeature?.(feature), 0);

        const label = getDrawingTypeLabel(type);
        const seed = drawGraphicSeedRef.value++;
        const layerName = `绘制_${label}_${seed}`;
        const geometryType = feature.getGeometry?.()?.getType?.() || 'Geometry';

        const managedStyleConfig = toManagedStyleConfig(nextParams);
        // 非点要素（尤其 CircleOutline 的米制半径）不写入点符号像素半径，防止下游按 styleConfig 解析时越界。
        if (type !== 'Point') delete (managedStyleConfig as Partial<typeof managedStyleConfig>).pointRadius;

        const layerId = await createManagedVectorLayer({
            name: layerName,
            type: geometryType,
            sourceType: 'draw',
            features: [feature],
            styleConfig: { ...managedStyleConfig, presentation: drawPresentation },
            // 标注能力始终开放，显式样式文档默认关闭文字，后续仍可从 TOC 开启。
            autoLabel: true,
            metadata: {
                drawType: type,
                editorType: 'advanced-2d',
                styleParams: nextParams,
            },
            fitView: false,
        });

        emitGraphicsOverview();
        emitUserLayersChange();
        return layerId;
    }

    /**
     * 激活高级绘制工具
     * @param {string} type
     * @returns {boolean}
     */
    function activateAdvancedDrawing(type: any) {
        clearAdvancedDrawingInteractions();
        if (!isAdvancedDrawingType(type)) return false;

        const map = mapInstanceRef.value;
        if (!map || !drawSource) return false;

        const drawOptions = buildDrawOptions(type);
        if (!drawOptions) return false;

        drawInteraction = new Draw(drawOptions);
        listenerKeys.push(
            drawInteraction.on('drawend', (evt: any) => {
                // 异步提交，不阻塞 draw 生命周期；提交时读取最新面板样式
                Promise.resolve(commitDrawingFeature(evt.feature, type, getCurrentDrawingParams())).catch((error) => {
                    console.warn('[useAdvancedDrawing] commit failed:', error);
                });
            }),
        );

        map.addInteraction(drawInteraction);
        snapInteraction = new Snap({ source: drawSource });
        map.addInteraction(snapInteraction);

        const viewport = map.getViewport?.();
        if (viewport) viewport.style.cursor = 'crosshair';
        return true;
    }

    /**
     * 撤销最近创建的绘制托管图层
     * @param {Function} removeManagedLayerById
     * @returns {Promise<boolean>}
     */
    async function undoLastDrawingLayer(removeManagedLayerById: any) {
        const drawLayers = (userDataLayers || []).filter((item) => item?.sourceType === 'draw');
        const last = drawLayers[drawLayers.length - 1];
        if (!last?.id || typeof removeManagedLayerById !== 'function') return false;
        await removeManagedLayerById(last.id);
        emitGraphicsOverview();
        emitUserLayersChange();
        return true;
    }

    return {
        activateAdvancedDrawing,
        clearAdvancedDrawingInteractions,
        getCurrentDrawingParams,
        undoLastDrawingLayer,
        isAdvancedDrawingType,
    };
}
