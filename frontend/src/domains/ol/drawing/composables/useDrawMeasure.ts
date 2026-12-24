/**
 * 绘图与测量交互功能库
 * 负责绘制图形、测量距离/面积、清理交互等
 *
 * 导出：
 * - createDrawMeasureFeature()
 */

import Draw from 'ol/interaction/Draw';
import Snap from 'ol/interaction/Snap';
import Overlay from 'ol/Overlay';
import Polygon from 'ol/geom/Polygon.js';
import { toLonLat } from 'ol/proj';
import { getArea, getLength } from 'ol/sphere';
import { unByKey } from 'ol/Observable';
import { formatAreaMeasure, formatDistanceMeasure } from '@common/map-view/units';
import { unregisterQuerySource } from '@common/data-protocol/querySource';
import { useOlMeasureStore } from '@ol/stores/useOlMeasureStore';
import { createRandomTemplatePresentation, createStyleDocument, resolvePresentation, toLegacyStyleConfig } from '@common/portrayal';
import { compileOlGeometry } from '@ol/services/portrayal/olPresentationCompiler';
import {
    disposeOwnedOverlays,
    disposeOwnedOverlaysByPrefix,
    registerOwnedOverlay,
} from './useOwnedOverlayRegistry';
import {
    createDrawingStyleFromParams,
    setDrawingFeatureMetadata,
} from '@ol/drawing/composables/useDrawingFeatureStyle';
import {
    hasExplicitDrawingStyleIntent,
    normalizeDrawingStyleParams,
    toManagedStyleConfig,
} from '../registry/drawingToolRegistry';

/**
 * 工厂函数 - 返回绘图与测量相关的导出函数
 * @param {Object} options 配置选项
 * @param {Object} options.mapInstanceRef - 地图实例ref
 * @param {Object} options.drawSource - 绘图数据源
 * @param {Function} options.createStyleFromConfig - 样式创建函数
 * @param {Function} options.createManagedVectorLayer - 图层创建函数
 * @param {Function} options.emitGraphicsOverview - 发出图形概览事件
 * @param {Function} options.refreshUserLayerZIndex - 刷新图层z-index
 * @param {Function} options.emitUserLayersChange - 发出用户图层变化事件
 * @param {Object} options.drawStyleConfig - 绘图样式配置ref
 * @param {Ref<number>} options.drawGraphicSeedRef - 绘图图形序列号ref
 * @param {Object} options.tooltipRef - 用于存储tooltip元素的对象 {helpTooltipEl, helpTooltipOverlay}
 * @returns {Object} 包含绘图和测量相关函数的对象
 */
/** createDrawMeasureFeature 的依赖注入项（均由 MapContainer 侧提供） */
export interface DrawMeasureOptions {
    mapInstanceRef?: { value: any };
    drawSource?: any;
    /** 由样式配置创建 OL Style 的函数 */
    createStyleFromConfig?: (config?: any) => any;
    /** 创建托管矢量图层，返回 OL Layer（或 null） */
    createManagedVectorLayer?: (options?: any) => any;
    emitGraphicsOverview?: () => void;
    refreshUserLayerZIndex?: () => void;
    emitUserLayersChange?: () => void;
    removeManagedLayerById?: any;
    /** 绘图样式配置 ref */
    drawStyleConfig?: { value: any };
    /** 实时绘图样式参数 ref（面板未保存的临时参数） */
    drawingStyleParamsRef?: { value: any };
    /** 绘制样式是否被显式设置过（面板或 TOC 写入）；未设置时绘制完成随机分配模板 */
    drawingPanelTouchedRef?: { value: boolean };
    drawGraphicSeedRef?: { value: number };
    userDataLayers?: any[];
    tooltipRef?: { helpTooltipEl: any; helpTooltipOverlay: any };
}

export function createDrawMeasureFeature({
    mapInstanceRef = { value: null },
    drawSource = null,
    createManagedVectorLayer = (_options?: any): any => null,
    emitGraphicsOverview = () => {},
    refreshUserLayerZIndex = () => {},
    emitUserLayersChange = () => {},
    removeManagedLayerById = null,
    drawStyleConfig = { value: {} },
    drawingStyleParamsRef = { value: {} },
    drawingPanelTouchedRef = { value: false },
    drawGraphicSeedRef = { value: 1 },
    userDataLayers = [],
    tooltipRef = { helpTooltipEl: null, helpTooltipOverlay: null },
}: DrawMeasureOptions = {}) {
    // 内部状态
    let drawInteraction: any = null;
    let snapInteraction: any = null;
    let measureTooltipEl: any = null;
    let measureTooltipOverlay: any = null;
    let helpTooltipEl: any = null;
    let helpTooltipOverlay: any = null;
    let sketchFeature: any = null;
    let geometryChangeKey: any = null;

    // 2D 测量结果店：drawend 时落库，供 Agent 的 get_measure_result 读取（V3.7.10）
    const olMeasureStore = useOlMeasureStore();
    const drawListenerKeys: any[] = []; // [C7] 存储 drawstart/drawend 监听器 key

    /**
     * 格式化线长度显示文本（跟随用户偏好单位制：公制 m/km，英制 ft/mi）
     * @param {LineString} line - OL LineString对象
     * @returns {string} 格式化后的长度文本
     */
    function formatLength(line: any) {
        return formatDistanceMeasure(getLength(line));
    }

    /**
     * 格式化面面积显示文本（跟随用户偏好单位制：公制 m²/km²，英制 ft²/acre）
     * @param {Polygon} poly - OL Polygon对象
     * @returns {string} 格式化后的面积文本
     */
    function formatArea(poly: any) {
        return formatAreaMeasure(getArea(poly));
    }

    /**
     * 把刚完成的测量写入结果店（供 Agent 的 `get_measure_result` 读取）。
     *
     * 数值与 tooltip 同源：距离用 `getLength`、面积用 `getArea`，再交给同一套
     * `formatDistanceMeasure` / `formatAreaMeasure` 生成文本 —— 保证模型报出的数字
     * 与用户屏幕上看到的一致（此处不改用 EPSG:4326 大地测量，否则两者会分歧）。
     *
     * @param geom 完成测量的几何（地图投影坐标）
     * @param measureType `MeasureDistance` 或 `MeasureArea`
     */
    function recordMeasureResult(geom: any, measureType: string) {
        if (!geom) return;
        try {
            const isArea = measureType === 'MeasureArea';
            const value = isArea ? getArea(geom) : getLength(geom);
            const text = isArea ? formatArea(geom) : formatLength(geom);
            const rawCoords = isArea
                ? geom.getCoordinates?.()?.[0] || []
                : geom.getCoordinates?.() || [];
            const coordinates = (rawCoords as any[])
                .map((pair: any) => {
                    const [lng, lat] = toLonLat(pair);
                    return [Number(lng), Number(lat)] as [number, number];
                })
                .filter(
                    (pair: [number, number]) =>
                        Number.isFinite(pair[0]) && Number.isFinite(pair[1]),
                );

            olMeasureStore.setResult({
                type: isArea ? 'MeasureArea' : 'MeasureDistance',
                value: Number(value) || 0,
                text,
                coordinates,
            });
        } catch (error: unknown) {
            // 落库失败不影响绘制本身：tooltip 已显示，不打断用户操作
            console.warn('[DrawMeasure] 测量结果落库失败：', error);
        }
    }

    /**
     * 创建测量提示覆盖物
     */
    const MEASURE_HELP_OWNER = 'measure:help';
    const MEASURE_SKETCH_OWNER = 'measure:sketch';

    function createTooltips() {
        const map = mapInstanceRef.value;
        if (!map) return;

        // 仅清理临时绘制态提示（help / sketch），绝不误删已完成测量的持久标牌或其他组件 Overlay
        disposeOwnedOverlays(map, MEASURE_HELP_OWNER);
        disposeOwnedOverlays(map, MEASURE_SKETCH_OWNER);

        helpTooltipEl = document.createElement('div');
        helpTooltipEl.className = 'ol-tooltip hidden';
        helpTooltipOverlay = new Overlay({
            element: helpTooltipEl,
            offset: [15, 0],
            positioning: 'center-left',
        });
        map.addOverlay(helpTooltipOverlay);
        registerOwnedOverlay(map, MEASURE_HELP_OWNER, helpTooltipOverlay);

        // 同步到外部ref，供MapContainer中的事件处理器使用
        tooltipRef.helpTooltipEl = helpTooltipEl;
        tooltipRef.helpTooltipOverlay = helpTooltipOverlay;

        measureTooltipEl = document.createElement('div');
        measureTooltipEl.className = 'ol-tooltip ol-tooltip-measure';
        measureTooltipOverlay = new Overlay({
            element: measureTooltipEl,
            offset: [0, -15],
            positioning: 'bottom-center',
            stopEvent: false,
        });
        map.addOverlay(measureTooltipOverlay);
        registerOwnedOverlay(map, MEASURE_SKETCH_OWNER, measureTooltipOverlay);
    }

    /**
     * 清理绘图/捕捉交互和提示覆盖物
     */
    function clearInteractions() {
        const map = mapInstanceRef.value;
        if (!map) return;

        if (drawInteraction) map.removeInteraction(drawInteraction);
        if (snapInteraction) map.removeInteraction(snapInteraction);
        disposeOwnedOverlays(map, MEASURE_HELP_OWNER);
        disposeOwnedOverlays(map, MEASURE_SKETCH_OWNER);
        helpTooltipOverlay = null;
        measureTooltipOverlay = null;

        if (geometryChangeKey) {
            unByKey(geometryChangeKey);
            geometryChangeKey = null;
        }

        // [C7] 清理 drawstart/drawend 监听器
        drawListenerKeys.forEach((key) => unByKey(key));
        drawListenerKeys.length = 0;

        drawInteraction = null;
        snapInteraction = null;
        sketchFeature = null;
        helpTooltipEl = null;
        measureTooltipEl = null;

        // 清理外部ref
        tooltipRef.helpTooltipEl = null;
        tooltipRef.helpTooltipOverlay = null;
    }

    /**
     * 激活指定类型的交互（绘图或测量）
     * @param {string} type - 交互类型：Point/LineString/Polygon/MeasureDistance/MeasureArea
     * @param {Function} _emitQueryResult - 发出要素选中事件的回调
     */
    function activateInteraction(type: any, _emitQueryResult: (payload?: any) => void = () => {}) {
        clearInteractions();
        const map = mapInstanceRef.value;
        if (!map || !drawSource) return;

        const isMeasure = ['MeasureDistance', 'MeasureArea'].includes(type);
        const drawType =
            type === 'MeasureDistance' ? 'LineString' : type === 'MeasureArea' ? 'Polygon' : type;

        const currentDrawingStyleParams = () =>
            normalizeDrawingStyleParams({
                ...(drawStyleConfig?.value || {}),
                ...(drawingStyleParamsRef?.value || {}),
                radius:
                    drawingStyleParamsRef?.value?.radius ??
                    drawStyleConfig?.value?.pointRadius ??
                    drawStyleConfig?.value?.radius,
            });

        let cachedSketchKey = '';
        let cachedSketchStyle: any = null;
        const getSketchStyle = (feature: any) => {
            const params = currentDrawingStyleParams();
            if (drawType === 'Arrow' || drawType === 'WindArrow' || drawType === 'BattleArrow') {
                return createDrawingStyleFromParams(drawType, params, feature as any);
            }
            const key = `${drawType}|${JSON.stringify(params)}`;
            if (key !== cachedSketchKey || !cachedSketchStyle) {
                cachedSketchKey = key;
                cachedSketchStyle = createDrawingStyleFromParams(drawType, params, feature as any);
            }
            return cachedSketchStyle;
        };

        const activeDraw = new Draw({
            source: drawSource,
            type: drawType,
            style: isMeasure
                ? compileOlGeometry(resolvePresentation(createStyleDocument(undefined, 'measure'), { state: 'sketch' }))
                : getSketchStyle,
        });
        drawInteraction = activeDraw;

        map.addInteraction(drawInteraction);
        snapInteraction = new Snap({ source: drawSource });
        map.addInteraction(snapInteraction);

        if (isMeasure) {
            createTooltips();
            drawListenerKeys.push(drawInteraction.on('drawstart', (evt: any) => {
                sketchFeature = evt.feature;
                geometryChangeKey = sketchFeature.getGeometry().on('change', (e: any) => {
                    const geom = e.target;
                    let output, tooltipCoord;
                    if (geom instanceof Polygon) {
                        output = formatArea(geom);
                        tooltipCoord = geom.getInteriorPoint().getCoordinates();
                    } else {
                        output = formatLength(geom);
                        tooltipCoord = geom.getLastCoordinate();
                    }
                    if (measureTooltipEl) {
                        measureTooltipEl.innerHTML = output;
                    }
                    if (measureTooltipOverlay) {
                        measureTooltipOverlay.setPosition(tooltipCoord);
                    }
                });
            }));
            drawListenerKeys.push(drawInteraction.on('drawend', async (evt: any) => {
                if (geometryChangeKey) {
                    unByKey(geometryChangeKey);
                    geometryChangeKey = null;
                }
                // 先落库再清空 sketchFeature：Agent 要能读到这次测量（V3.7.10）
                recordMeasureResult(sketchFeature?.getGeometry?.(), type);
                const feature = evt.feature;
                const result = olMeasureStore.lastResult;
                let createdLayerId: string | null = null;
                if (result) {
                    feature.setProperties({ measureText: result.text, measureValue: result.value, measureType: result.type });
                    const presentation = createRandomTemplatePresentation({
                        sourcePolicy: 'replace',
                        labelEnabled: true,
                        labelField: 'measureText',
                    });
                    window.setTimeout(() => drawSource.removeFeature(feature), 0);
                    createdLayerId = await createManagedVectorLayer({ name: `测量_${result.text}_${drawGraphicSeedRef.value++}`, type: feature.getGeometry()?.getType(),
                        sourceType: 'draw', features: [feature], styleConfig: toLegacyStyleConfig(presentation), labelVisible: true,
                        metadata: { category: 'measure', measureResult: { ...result }, labelField: 'measureText' }, fitView: false });
                }
                // 测量结果同步进属性面板，避免面板链路空转
                _emitQueryResult?.({
                    操作: '测量完成',
                    测量类型: type === 'MeasureDistance' ? '距离' : '面积',
                    测量结果: measureTooltipEl?.innerHTML || '—',
                });
                if (createdLayerId) {
                    // 持久测量标牌已由托管 labelLayer 接管渲染，移除草图提示避免双重重叠
                    disposeOwnedOverlays(map, MEASURE_SKETCH_OWNER);
                } else {
                    if (measureTooltipEl) {
                        measureTooltipEl.className = 'ol-tooltip ol-tooltip-static';
                    }
                    if (measureTooltipOverlay) {
                        measureTooltipOverlay.setOffset([0, -7]);
                        registerOwnedOverlay(map, 'measure:static', measureTooltipOverlay);
                    }
                }
                sketchFeature = null;
                measureTooltipEl = null;
                measureTooltipOverlay = null;
                if (drawInteraction === activeDraw) {
                    createTooltips();
                }
                emitGraphicsOverview();
            }));
        } else {
            drawListenerKeys.push(drawInteraction.on('drawend', async (evt: any) => {
                const feature = evt.feature;
                const geom = feature.getGeometry();
                const geomType = geom?.getType?.() || drawType;
                // OL Draw 会在 drawend 后再把 feature 插入 source：延迟移除，避免临时绘制层与托管图层重复显示
                window.setTimeout(() => drawSource.removeFeature(feature), 0);

                // 面板/TOC 显式设置过样式 → 尊重面板；从未设置 → 随机分配图形与标注模板。
                const styleParams = currentDrawingStyleParams();
                const panelHasExplicitParams = hasExplicitDrawingStyleIntent(drawingStyleParamsRef.value);
                const drawPresentation = drawingPanelTouchedRef.value || panelHasExplicitParams
                    ? createStyleDocument({
                        sourcePolicy: 'replace',
                        fillColor: styleParams.fillColor,
                        fillOpacity: styleParams.fillOpacity,
                        strokeColor: styleParams.strokeColor,
                        strokeOpacity: styleParams.strokeOpacity,
                        strokeWidth: styleParams.strokeWidth,
                        pointRadius: styleParams.radius,
                        ...(drawType === 'Point' ? { iconSize: Math.min(256, styleParams.radius * 2) } : {}),
                        lineDash: styleParams.strokeDashType === 'dashed' ? 'dash' : 'solid',
                        label: { field: '' },
                    }, 'draw')
                    : createRandomTemplatePresentation({ sourcePolicy: 'replace', labelEnabled: false, labelField: '' });
                setDrawingFeatureMetadata(feature, drawType, styleParams);
                feature.setStyle(null);

                const layerName = `绘制_${geomType}_${drawGraphicSeedRef.value++}`;
                await createManagedVectorLayer({
                    name: layerName,
                    type: geomType,
                    sourceType: 'draw',
                    features: [feature],
                    styleConfig: { ...toManagedStyleConfig(styleParams), presentation: drawPresentation },
                    // 标注能力始终开放；初始显隐由各自文档决定，允许 TOC 后续开启。
                    autoLabel: true,
                    metadata: {
                        drawType,
                        editorType: 'basic-2d',
                        styleParams,
                    },
                    fitView: false,
                });
                emitGraphicsOverview();
                _emitQueryResult?.({
                    操作: '绘制完成',
                    图形类型: geomType,
                    图层名称: layerName,
                });
            }));
        }
    }

    /**
     * 清理所有绘制图形和用户图层中的绘制层
     */
    async function clearAllGraphics() {
        const map = mapInstanceRef.value;
        if (!map || !drawSource) return;

        drawSource.clear();
        // 图形清空后测量结果已无对应实体：同步失效，避免 Agent 报出与画面不符的旧值
        olMeasureStore.reset();

        const drawLayerIds = userDataLayers
            .filter((item) => item?.sourceType === 'draw')
            .map((item) => item.id)
            .filter(Boolean);

        if (typeof removeManagedLayerById === 'function') {
            await Promise.allSettled(
                drawLayerIds.map((layerId) => removeManagedLayerById(layerId)),
            );
        } else {
            for (let i = userDataLayers.length - 1; i >= 0; i--) {
                if (userDataLayers[i].sourceType === 'draw') {
                    const layerId = userDataLayers[i].id;
                    map.removeLayer(userDataLayers[i].layer);
                    if (userDataLayers[i].labelLayer) map.removeLayer(userDataLayers[i].labelLayer);
                    userDataLayers[i]._disposePresentation?.();
                    unregisterQuerySource(layerId);
                    unregisterQuerySource(`raster_${layerId}`);
                    userDataLayers.splice(i, 1);
                }
            }
            refreshUserLayerZIndex();
            emitUserLayersChange();
        }
        // 仅释放本工具归属的测量 Overlay（前缀 measure:），不触碰全图其他组件覆层
        disposeOwnedOverlaysByPrefix(map, 'measure:');
        clearInteractions();
        emitGraphicsOverview();
    }

    /**
     * 仅清除测量结果图层（metadata.category === 'measure'），不动任何绘制图形。
     * 与 clearAllGraphics 的区别：后者会删除全部 sourceType === 'draw' 的图层。
     */
    async function clearMeasureResults() {
        const map = mapInstanceRef.value;
        if (!map) return;

        // 测量结果失效：同步清空 2D 测量店，避免 Agent 读出与画面不符的旧值
        olMeasureStore.reset();

        const measureIds = userDataLayers
            .filter((item) => item?.sourceType === 'draw' && item?.metadata?.category === 'measure')
            .map((item) => item.id)
            .filter(Boolean);

        if (typeof removeManagedLayerById === 'function') {
            await Promise.allSettled(measureIds.map((layerId: string) => removeManagedLayerById(layerId)));
        } else {
            for (let i = userDataLayers.length - 1; i >= 0; i--) {
                const item = userDataLayers[i];
                if (item?.sourceType !== 'draw' || item?.metadata?.category !== 'measure') continue;
                map.removeLayer(item.layer);
                if (item.labelLayer) map.removeLayer(item.labelLayer);
                item._disposePresentation?.();
                unregisterQuerySource(item.id);
                unregisterQuerySource(`raster_${item.id}`);
                userDataLayers.splice(i, 1);
            }
            refreshUserLayerZIndex();
            emitUserLayersChange();
        }
        // 仅释放本工具归属的测量 Overlay（前缀 measure:），不触碰全图其他组件覆层
        disposeOwnedOverlaysByPrefix(map, 'measure:');
        emitGraphicsOverview();
    }

    /**
     * 获取当前的绘图交互实例
     */
    function getDrawInteraction() {
        return drawInteraction;
    }

    /**
     * 获取当前尝试的要素（草图）
     */
    function getSketchFeature() {
        return sketchFeature;
    }

    return {
        activateInteraction,
        clearInteractions,
        clearAllGraphics,
        clearMeasureResults,
        formatLength,
        formatArea,
        createTooltips,
        getDrawInteraction,
        getSketchFeature,
    };
}
