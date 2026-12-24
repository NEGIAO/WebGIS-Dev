import { Feature } from 'ol';
import { fromExtent as polygonFromExtent } from 'ol/geom/Polygon';
import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import { transformExtent } from 'ol/proj';
import { useMessage } from '@common/shell/useMessage';
import { parseNodataSpec } from '@common/data-import/rasterUtils';
import {
    CARTOGRAPHIC_SYMBOL_TEMPLATES,
    createStyleDocument,
    createTemplatePresentation,
    mergePresentation,
    mayHaveVisibleLabels,
    refreshPresentation,
    resolvePresentation,    buildLabelVisibilityPatch,
} from '@common/portrayal';
import { compileOlGeometry, compileOlLabelAuto } from '@ol/services/portrayal/olPresentationCompiler';
import { disposeOwnedOverlays } from '@ol/drawing/composables/useOwnedOverlayRegistry';
import { createSystemEnvelope, unregisterQuerySource } from '@common/data-protocol/querySource';
import { clearManagedVectorQueryDescriptor } from './useManagedLayerRegistry';
import { measureOlLayerFeatures } from '@ol/layer/feature/useLayerGeometryMeasure';
import { forgetSourceSnapshot } from '@common/data-import/crs/sourceSnapshot';
import { layerActionFailed, layerActionOk, type LayerActionResult } from '@common/map-adapter/types';
import { buildExtentSourcesFromMap, readVectorExtent } from '@common/data-import/utils/extentFromLayers';

export interface UserLayerActionsDeps {
    mapInstance: any;
    drawSource: any;
    userDataLayers: any[];
    refreshUserLayerZIndex: () => void;
    emitUserLayersChange: () => void;
    emitGraphicsOverview: () => void;
    isRouteManagedLayer?: (options: { layerId: string; removed: any }) => boolean;
    onRouteManagedLayerRemoved?: (options: { layerId: string; removed: any }) => void;
    isLocationManagedLayer?: (options: { layerId: string; removed: any }) => boolean;
    onLocationManagedLayerRemoved?: (options: { layerId: string; removed: any }) => void;
    mergeStyleConfig: (currentConfig: any, patch: any) => any;
    applyManagedLayerStyle: (target: any) => void;
    styleTemplates?: Record<string, any>;
    setDrawStyle?: (style: any) => void;
    layerList?: any;
    selectedLayer?: any;
    refreshLayersState?: () => void;
    projectExtentToMapView?: (extent: any, sourceProjection?: string) => any;
    emitQueryResult?: (payload?: any) => void;
}

export function useUserLayerActions({
    mapInstance,
    drawSource,
    userDataLayers,
    refreshUserLayerZIndex,
    emitUserLayersChange,
    emitGraphicsOverview,
    isRouteManagedLayer,
    onRouteManagedLayerRemoved,
    isLocationManagedLayer,
    onLocationManagedLayerRemoved,
    mergeStyleConfig,
    applyManagedLayerStyle,
    styleTemplates,
    setDrawStyle,
    layerList,
    selectedLayer,
    refreshLayersState,
    projectExtentToMapView,
    emitQueryResult,
}: UserLayerActionsDeps) {
    const message = useMessage();

    let extentOverlaySource: VectorSource | null = null;
    let extentOverlayLayer: VectorLayer<VectorSource> | null = null;
    let extentOverlayOwnerMap: any = null;
    const extentOverlayStyleCache = new WeakMap<object, { revision: number; key: string; styles: any[] }>();

    function disposeExtentOverlay(): void {
        if (extentOverlayLayer && extentOverlayOwnerMap) {
            try {
                extentOverlayOwnerMap.removeLayer(extentOverlayLayer);
            } catch {
                /* ignore */
            }
        }
        try {
            extentOverlaySource?.clear?.();
        } catch {
            /* ignore */
        }
        try {
            extentOverlayLayer?.dispose?.();
        } catch {
            /* ignore */
        }
        extentOverlaySource = null;
        extentOverlayLayer = null;
        extentOverlayOwnerMap = null;
    }

    function ensureExtentOverlay(): VectorSource | null {
        const currentMap = mapInstance?.value;
        if (!currentMap) return null;
        if (extentOverlaySource && extentOverlayLayer && extentOverlayOwnerMap === currentMap) {
            return extentOverlaySource;
        }
        if (extentOverlayLayer || extentOverlayOwnerMap) {
            disposeExtentOverlay();
        }
        extentOverlaySource = new VectorSource();
        extentOverlayLayer = new VectorLayer({
            source: extentOverlaySource,
            zIndex: 9500,
            properties: {
                isSystemOverlay: true,
                name: '__raster_extent_overlay__',
            },
            style: (feature) => {
                const label = String(feature.get('label') || '');
                const color = String(feature.get('color') || '#f59e0b');
                const revision = typeof (feature as any).getRevision === 'function' ? (feature as any).getRevision() : 0;
                const key = `${label}|${color}`;
                const cached = extentOverlayStyleCache.get(feature);
                if (cached && cached.revision === revision && cached.key === key) {
                    return cached.styles;
                }
                const resolved = resolvePresentation(
                    createStyleDocument({
                        sourcePolicy: 'replace',
                        fillColor: color,
                        fillOpacity: 0.08,
                        strokeColor: color,
                        strokeWidth: 2.5,
                        lineDash: 'dash',
                        casingWidth: 0,
                        label: {
                            enabled: !!label,
                            text: label,
                            color,
                            haloColor: '#ffffff',
                            haloWidth: 3,
                            fontWeight: 'bold',
                            fontSize: 12,
                            offsetY: 0,
                        },
                    }, 'selected'),
                );
                const styles = compileOlGeometry(resolved);
                if (label) styles.push(compileOlLabelAuto(resolved.label, label));
                extentOverlayStyleCache.set(feature, { revision, key, styles });
                return styles;
            },
        });
        currentMap.addLayer(extentOverlayLayer);
        extentOverlayOwnerMap = currentMap;
        return extentOverlaySource;
    }

    function removeLayerExtentOverlay(id: string): void {
        if (!extentOverlaySource) return;
        const existing = extentOverlaySource.getFeatureById(id);
        if (existing) extentOverlaySource.removeFeature(existing);
    }

    function normalizeLayerId(layerId: any) {
        return String(layerId || '').trim();
    }

    function findUserLayer(layerId: any) {
        const id = normalizeLayerId(layerId);
        return userDataLayers.find((item: any) => normalizeLayerId(item?.id) === id);
    }

    function findMapLayersByManagedId(layerId: any) {
        const id = normalizeLayerId(layerId);
        if (!id || !mapInstance?.value) return [];

        const layers = mapInstance.value.getLayers?.().getArray?.() || [];
        return layers.filter((layer: any) => normalizeLayerId(layer?.get?.('managedLayerId')) === id);
    }

    function getFeatureKey(feature: any) {
        return normalizeLayerId(
            feature?.getId?.() ||
                feature?.get?.('_gid') ||
                feature?.get?.('id') ||
                feature?.get?.('name'),
        );
    }

    function clearLayerSource(layer: any) {
        layer?.getSource?.()?.clear?.();
    }

    function removeDrawSourceFeatures(removed: any) {
        if (removed?.sourceType !== 'draw' || !drawSource) return;

        const layerFeatures = removed.layer?.getSource?.()?.getFeatures?.() || [];
        if (!layerFeatures.length) return;

        const featureSet = new Set(layerFeatures);
        const featureKeys = new Set(layerFeatures.map(getFeatureKey).filter(Boolean));

        (drawSource.getFeatures?.() || []).forEach((feature: any) => {
            const key = getFeatureKey(feature);
            if (featureSet.has(feature) || (key && featureKeys.has(key))) {
                drawSource.removeFeature?.(feature);
            }
        });
    }

    /**
     * 设置用户图层可见性。
     * @returns 统一结果；找不到图层时返回 `LAYER_NOT_FOUND`（原实现为静默 no-op）
     */
    function setUserLayerVisibility(layerId: any, visible: boolean | number): LayerActionResult {
        const target = findUserLayer(layerId);
        if (!target) {
            return layerActionFailed(
                'LAYER_NOT_FOUND',
                `No user layer matches id "${String(layerId ?? '')}"`,
                normalizeLayerId(layerId),
            );
        }
        target.visible = !!visible;
        target.layer?.setVisible?.(target.visible);
        if (target.labelLayer) {
            const doc = createStyleDocument(target.presentation || target.styleConfig);
            const enabled = mayHaveVisibleLabels(doc);
            target.labelLayer.setVisible?.(target.visible && enabled);
        }
        emitUserLayersChange();
        return layerActionOk(target.id, { visible: target.visible });
    }

    /**
     * 设置用户图层透明度（0~1，内部 clamp）。
     * @returns 统一结果；找不到图层时返回 `LAYER_NOT_FOUND`
     */
    function setUserLayerOpacity(layerId: any, opacity: number | string): LayerActionResult {
        const target = findUserLayer(layerId);
        if (!target) {
            return layerActionFailed(
                'LAYER_NOT_FOUND',
                `No user layer matches id "${String(layerId ?? '')}"`,
                normalizeLayerId(layerId),
            );
        }
        const val = Math.min(1, Math.max(0, Number(opacity)));
        target.opacity = Number.isFinite(val) ? val : 1;
        target.layer?.setOpacity?.(target.opacity);
        if (target.labelLayer) {
            target.labelLayer.setOpacity?.(target.opacity);
        }
        emitUserLayersChange();
        return layerActionOk(target.id, { opacity: target.opacity });
    }

    /**
     * 设置栅格图层的 NoData 规格（背景透明）。
     *
     * 规格文本支持单值 / 多值 / 连续区间（`0`、`0,255`、`0-10`、`0,255,100-120`），
     * 解析与校验统一在 `parseNodataSpec`，这里只做一次前置校验拿到明确失败码。
     *
     * 具体怎么重算渲染（单波段色带掩膜 / 多波段 RGB 掩膜 / 非地理参考重绘预览）
     * 由导入期写在 `metadata.applyRasterNodata` 的闭包决定，
     * 这里只负责找到图层、转交规格文本、把结果写回两处状态并通知 TOC 重建。
     *
     * @param layerId 目标图层 id
     * @param nodataValue NoData 规格文本；null / 空串表示清除
     * @returns 统一结果；非栅格或图层不存在时返回对应失败码
     */
    async function setUserLayerNodata({
        layerId,
        nodataValue,
    }: {
        layerId?: any;
        nodataValue?: string | null;
    } = {}): Promise<LayerActionResult> {
        const id = normalizeLayerId(layerId);
        const target = findUserLayer(id);
        if (!target) {
            return layerActionFailed('LAYER_NOT_FOUND', `No user layer matches id "${id}"`, id);
        }

        const apply = target.metadata?.applyRasterNodata;
        if (typeof apply !== 'function') {
            return layerActionFailed(
                'NOT_RASTER',
                '当前图层不是栅格，或该栅格未提供 NoData 重算入口',
                id,
            );
        }

        const text = nodataValue === null || nodataValue === undefined
            ? ''
            : String(nodataValue).trim();
        const { error } = parseNodataSpec(text);
        if (error) {
            return layerActionFailed('NODATA_INVALID', error, id);
        }
        let applied: { nodataValue: string | null } | null;
        try {
            applied = await apply(text || null);
        } catch (error: any) {
            return layerActionFailed(
                'NODATA_APPLY_FAILED',
                `重算栅格渲染失败：${error?.message || error}`,
                id,
            );
        }

        const appliedNodata = applied?.nodataValue ?? null;
        target.metadata = { ...(target.metadata || {}), nodataValue: appliedNodata };
        // TOC 菜单读的是 standardTocItem.metadata（图层记录不出站），必须同步写
        const standardItem = target.standardTocItem || target.metadata?.standardTocItem;
        if (standardItem) {
            standardItem.metadata = { ...(standardItem.metadata || {}), nodataValue: appliedNodata };
        }
        emitUserLayersChange();
        return layerActionOk(id, { nodataValue: appliedNodata });
    }

    /**
     * 切换单波段栅格图层色带。
     */
    async function setUserLayerColorRamp({
        layerId,
        colorRamp,
    }: {
        layerId?: any;
        colorRamp?: string | null;
    } = {}): Promise<LayerActionResult> {
        const id = normalizeLayerId(layerId);
        const target = findUserLayer(id);
        if (!target) {
            return layerActionFailed('LAYER_NOT_FOUND', `No user layer matches id "${id}"`, id);
        }

        const apply = target.metadata?.applyRasterColorRamp;
        if (typeof apply !== 'function') {
            return layerActionFailed(
                'NOT_SINGLE_BAND_RASTER',
                '当前图层不是单波段栅格，或未提供色带切换入口',
                id,
            );
        }

        const nextRamp = String(colorRamp || '').trim();
        let applied: { colorRamp: string } | null;
        try {
            applied = await apply(nextRamp);
        } catch (error: any) {
            return layerActionFailed(
                'COLOR_RAMP_APPLY_FAILED',
                `切换栅格色带失败：${error?.message || error}`,
                id,
            );
        }

        const appliedRamp = applied?.colorRamp ?? nextRamp;
        target.metadata = { ...(target.metadata || {}), rasterColorRamp: appliedRamp };
        const standardItem = target.standardTocItem || target.metadata?.standardTocItem;
        if (standardItem) {
            standardItem.metadata = {
                ...(standardItem.metadata || {}),
                rasterColorRamp: appliedRamp,
            };
        }
        emitUserLayersChange();
        return layerActionOk(id, { colorRamp: appliedRamp });
    }

    /**
     * 删除用户图层（**不可撤销**）。
     *
     * @returns 统一结果，并回带被删图层的名称与要素数 —— Agent 需要据此如实汇报
     *          「删了什么」，而不是只说「已完成」。
     */
    function removeUserLayer(layerId: any): LayerActionResult {
        if (!mapInstance?.value) {
            return layerActionFailed(
                'ADAPTER_NOT_READY',
                'Map instance is not ready',
                normalizeLayerId(layerId),
            );
        }

        const id = normalizeLayerId(layerId);
        if (!id) {
            return layerActionFailed('LAYER_ID_INVALID', 'layerId is required');
        }

        // 删除前先记录身份信息：删完就取不到了
        const idx = userDataLayers.findIndex((item: any) => normalizeLayerId(item?.id) === id);
        const before = idx >= 0 ? userDataLayers[idx] : null;
        const removedName = String(before?.name || id);
        const removedFeatureCount = Number(before?.featureCount ?? 0);

        // 图层一旦移除，导入期留存的原始几何即失去归属：同步释放，避免 id 复用时张冠李戴。
        // 放在此处而非各 return 前，是因为下面两条分支（有记录 / 只剩地图图层）都以「该 id 已不存在」收场。
        forgetSourceSnapshot(id);
        unregisterQuerySource(id);
        unregisterQuerySource(`raster_${id}`);
        clearManagedVectorQueryDescriptor(id);
        removeLayerExtentOverlay(id);
        disposeOwnedOverlays(mapInstance.value, id);

        if (idx < 0) {
            const managedLayers = findMapLayersByManagedId(id);
            if (!managedLayers.length) {
                return layerActionFailed('LAYER_NOT_FOUND', `No user layer matches id "${id}"`, id);
            }
            managedLayers.forEach((layer: any) => {
                const layerSourceType = String(layer?.get?.('sourceType') || '');
                const isReusable = layerSourceType === 'location' || layerSourceType === 'route';
                clearLayerSource(layer);
                mapInstance.value.removeLayer(layer);
                if (!isReusable || layer?.get?.('isLabelLayer')) {
                    layer.dispose?.();
                }
            });
            emitGraphicsOverview();
            return layerActionOk(id, {
                name: removedName,
                featureCount: removedFeatureCount,
                deleted: true,
            });
        }

        const removed = userDataLayers[idx];
        const isRoute = !!isRouteManagedLayer?.({ layerId: id, removed });
        const isLocation = !!isLocationManagedLayer?.({ layerId: id, removed }) || removed?.sourceType === 'location';
        removed._disposePresentation?.();
        removed._disposeImportResources?.();
        const layersToRemove = new Set(
            [removed.layer, removed.labelLayer, ...findMapLayersByManagedId(id)].filter(Boolean),
        );
        removeDrawSourceFeatures(removed);
        layersToRemove.forEach((layer) => {
            if (!layer) return;
            // 几何/标注共用 source：只清一次；clearLayerSource 内部应对二次调用安全
            clearLayerSource(layer);
            mapInstance.value.removeLayer(layer);
            const isReusableMainLayer = (isRoute || isLocation) && layer === removed.layer;
            if (!isReusableMainLayer) {
                layer.dispose?.();
            }
        });
        userDataLayers.splice(idx, 1);

        if (isRoute) {
            onRouteManagedLayerRemoved?.({ layerId: id, removed });
        }
        if (isLocation) {
            onLocationManagedLayerRemoved?.({ layerId: id, removed });
        }

        refreshUserLayerZIndex();
        emitUserLayersChange();
        emitGraphicsOverview();

        return layerActionOk(id, {
            name: String(removed?.name || removedName),
            featureCount: Number(removed?.featureCount ?? removedFeatureCount),
            deleted: true,
        });
    }

    function reorderUserLayers({ fromId, toId }: { fromId: string; toId: string }) {
        const fromIndex = userDataLayers.findIndex((item: any) => item.id === fromId);
        const toIndex = userDataLayers.findIndex((item: any) => item.id === toId);
        if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return;

        const moved = userDataLayers.splice(fromIndex, 1)[0];
        userDataLayers.splice(toIndex, 0, moved);
        refreshUserLayerZIndex();
        emitUserLayersChange();
    }

    /**
     * 单独显示某图层（其余全部隐藏）。
     * @returns 统一结果 + 被隐藏的图层名清单（便于模型如实汇报）
     */
    function soloUserLayer(layerId: any): LayerActionResult {
        const targetId = normalizeLayerId(layerId);
        const target = findUserLayer(targetId);
        if (!target) {
            return layerActionFailed(
                'LAYER_NOT_FOUND',
                `No user layer matches id "${targetId}"`,
                targetId,
            );
        }

        const hiddenLayers: string[] = [];
        userDataLayers.forEach((item: any) => {
            const isTarget = normalizeLayerId(item?.id) === targetId;
            item.visible = isTarget;
            item.layer?.setVisible?.(item.visible);
            if (item.labelLayer) {
                const document = createStyleDocument(item.presentation || item.styleConfig);
                const enabled = mayHaveVisibleLabels(document);
                item.labelLayer.setVisible?.(item.visible && enabled);
            }
            if (!isTarget) hiddenLayers.push(String(item?.name || item?.id || ''));
        });
        emitUserLayersChange();
        return layerActionOk(targetId, { visible: true, hiddenLayers, hiddenCount: hiddenLayers.length });
    }

    function setUserLayerStyle({ layerId, styleConfig }: { layerId: any; styleConfig: any }) {
        const target = findUserLayer(layerId);
        if (!target) return;
        if (typeof target.layer?.setStyle !== 'function') {
            message.warning('当前图层类型不支持矢量样式编辑');
            return;
        }

        // 新协议尊重来源策略；旧平铺表单的显式修改维持覆盖来源的历史语义。
        const patch = styleConfig?.presentation ? styleConfig : { sourcePolicy: 'merge', ...styleConfig };
        target.presentation = mergePresentation(createStyleDocument(target.presentation || target.styleConfig), patch);
        target.styleConfig = mergeStyleConfig(target.styleConfig, { presentation: target.presentation });
        target.layer.getSource()?.getFeatures?.().forEach((feature: any) => feature.setStyle(null));
        target.labelStyleCache = new globalThis.Map();
        applyManagedLayerStyle(target);
        refreshPresentation({ sceneId: 'ol-main', engine: 'openlayers', layerId: String(target.id) }, target.presentation);
        emitUserLayersChange();
    }

    /**
     * 计算图层几何属性（面算面积、线算长度）
     *
     * **两个写入目标，缺一不可**：
     * - 活要素（`feature.set`）：识别面板 / 查询属性窗口的 `querySource.resolve`
     *   读的是 `feature.getProperties()`，不写这里就「算完看不到」；
     * - 序列化快照（`target.features` 重建）：属性表 `attrStore` 读的是 `layer.features`，
     *   且 `resolveLayerRevision` 只认数组引用变化，不重建则表格不刷新。
     *
     * 量算以**活要素**为准：几何位于地图投影（EPSG:3857），由 `measureOlLayerFeatures`
     * 转 WGS-84 后再算；序列化快照里的坐标同样是 3857，直接当经纬度会得出错误数值。
     * @param options.layerId 目标图层 id
     * @returns 动作结果；成功时附带量算摘要（measuredCount / fieldKeys / description）
     */
    function calcLayerGeometry({ layerId }: { layerId?: any } = {}) {
        const id = normalizeLayerId(layerId);
        const target = findUserLayer(id);
        if (!target) {
            return layerActionFailed('LAYER_NOT_FOUND', '目标图层不存在或已移除', id);
        }

        const olFeatures = target.layer?.getSource?.()?.getFeatures?.() || [];
        if (!olFeatures.length) {
            return layerActionFailed('NO_FEATURES', '当前图层没有可量算的要素', target.id);
        }

        const { byId, summary } = measureOlLayerFeatures(olFeatures);
        if (!summary.measuredCount) {
            return layerActionFailed('NO_MEASURABLE_GEOMETRY', summary.description, target.id);
        }

        // ① 写回活要素：识别面板 / 查询属性窗口读这里
        olFeatures.forEach((feature: any, index: number) => {
            const key = String(feature?.getId?.() ?? feature?.get?.('_gid') ?? `#${index}`);
            const metrics = byId.get(key);
            if (!metrics) return;
            Object.entries(metrics).forEach(([field, value]) => feature?.set?.(field, value));
        });

        // ② 重建序列化数组（新引用）：属性表读这里，revision 也据此递增
        const serialized = Array.isArray(target.features) ? target.features : [];
        target.features = serialized.map((item: any) => {
            const key = String(item?.id ?? item?.properties?._gid ?? '');
            const metrics = byId.get(key);
            if (!metrics) return item;
            return {
                ...item,
                properties: { ...(item?.properties || {}), ...metrics },
            };
        });
        target.featureCount = target.features.length;
        emitUserLayersChange();
        emitGraphicsOverview?.();

        return layerActionOk(target.id, {
            measuredCount: summary.measuredCount,
            fieldKeys: summary.fieldKeys,
            description: summary.description,
        });
    }

    function setUserLayerLabelVisibility({ layerId, visible }: { layerId: any; visible: boolean }) {
        const target = findUserLayer(layerId);
        if (!target) {
            // 静默 return 会让「开关点了没反应」无从排查（§2.8 禁止静默降级）
            console.warn('[userLayers] 标注开关找不到目标图层（id 未建档或已移除）', { layerId });
            return;
        }
        // 标注能力（autoLabel）与可见（labelVisible）已解耦：默认能力开、默认不可见，手动开关只改可见
        target.labelVisible = !!visible;
        const currentDocument = createStyleDocument(target.presentation || target.styleConfig);
        // 与样式页签「开关+应用」写入等价的完整 label 配置，保证右键开启后立即出字。
        target.presentation = mergePresentation(currentDocument,
            { label: { ...buildLabelVisibilityPatch(currentDocument, !!visible), enabled: !!visible } });
        applyManagedLayerStyle(target);
        refreshPresentation({ sceneId: 'ol-main', engine: 'openlayers', layerId: String(target.id) }, target.presentation);
        // 重新钳制 zIndex：注记瓦片 < 几何 < 数据标注，避免开关标注后层级错乱
        try {
            refreshUserLayerZIndex?.();
        } catch {
            /* ignore */
        }
        emitUserLayersChange();
    }

    function applyStyleTemplate({ target, layerId, templateId }: { target: string; layerId?: any; templateId: string }) {
        const matchedCarto = CARTOGRAPHIC_SYMBOL_TEMPLATES.find((item) => item.id === templateId);
        const tpl = matchedCarto
            ? { presentation: createTemplatePresentation(matchedCarto.id, { sourcePolicy: 'merge' }) }
            : styleTemplates?.[templateId];
        if (!tpl) return;
        if (target === 'draw') {
            setDrawStyle?.(tpl);
            return;
        }
        if (target === 'layer' && layerId) {
            setUserLayerStyle({ layerId, styleConfig: tpl });
        }
    }

    /**
     * 设置底图激活状态
     * 当从 Cesium 切换到 OL 时，同步 URL 中的 l 参数到底图选择
     * 注意：layerId 是底图预设 ID（如 'imagery_google_preset'），不是图层源 ID（如 'imagery_google'）
     * @param {string} layerId - 底图预设 ID
     */
    function setBaseLayerActive(layerId: any) {
        if (!layerId || !selectedLayer) return;

        // 直接设置 selectedLayer，因为 selectedLayer 存储的是预设 ID
        // 不需要检查 layerList，因为 layerList 包含的是图层源 ID，不是预设 ID
        if (selectedLayer.value !== layerId) {
            selectedLayer.value = layerId;
        }
    }

    function setLayerVisibility(layerId: any, visible: boolean) {
        const target = layerList?.value?.find((item: any) => item.id === layerId);
        if (!target) return;
        target.visible = !!visible;
        refreshLayersState?.();
    }

    /**
     * 缩放到用户图层范围。
     *
     * 原实现为 fire-and-forget（`source.getView().then(...)` 后无回传），Agent 无法知道
     * 是否真的定位成功；现改为 await 并把结果归一为 `LayerActionResult`。
     * UI 侧原有调用不 await 亦兼容（仅不再静默吞掉失败）。
     *
     * @returns 成功时携带实际 extent；无可用范围时返回 `EXTENT_UNAVAILABLE`
     */
    async function zoomToUserLayer(layerId: any): Promise<LayerActionResult> {
        if (!mapInstance?.value) {
            return layerActionFailed(
                'ADAPTER_NOT_READY',
                'Map instance is not ready',
                normalizeLayerId(layerId),
            );
        }

        const target = findUserLayer(layerId);
        if (!target) {
            return layerActionFailed(
                'LAYER_NOT_FOUND',
                `No user layer matches id "${String(layerId ?? '')}"`,
                normalizeLayerId(layerId),
            );
        }

        const source = target.layer.getSource?.();
        const fitExtent = (extent: any): boolean => {
            if (!extent || typeof extent.some !== 'function') return false;
            if (extent.some((v: any) => !Number.isFinite(v))) return false;
            const projected = projectExtentToMapView
                ? projectExtentToMapView(extent, target.metadata?.sourceProjection) || extent
                : extent;
            mapInstance.value.getView().fit(projected, {
                padding: [80, 80, 80, 80],
                duration: 800,
                maxZoom: 18,
            });
            return true;
        };

        const extent = source?.getExtent?.();
        if (extent && extent.every?.((v: any) => Number.isFinite(v))) {
            fitExtent(extent);
            return layerActionOk(target.id, { extent: Array.from(extent) });
        }

        if (typeof source?.getView === 'function') {
            try {
                const viewCfg = await source.getView();
                if (viewCfg?.projection) {
                    target.metadata = {
                        ...(target.metadata || {}),
                        sourceProjection: viewCfg.projection,
                    };
                }
                if (fitExtent(viewCfg?.extent)) {
                    return layerActionOk(target.id, { extent: Array.from(viewCfg.extent) });
                }
            } catch {
                /* 落到下方统一失败返回 */
            }
        }

        return layerActionFailed(
            'EXTENT_UNAVAILABLE',
            `Layer "${target.name || target.id}" exposes no usable extent`,
            target.id,
        );
    }

    /**
     * 计算并切换显示影像/瓦片图层的地理边框（EPSG:3857 外包矩形）。
     *
     * 首次点击计算边框、绘制高亮虚线矩形框并缩放到该范围；再次点击隐藏边框。
     */
    /**
     * 解析用户图层的地理范围（3857 投影后 + 4326）。
     *
     * 「显示影像边框」与「把边框作为面数据加入图层树」共用此函数：两处若各算一遍，
     * 极易出现「地图上看到的框」与「加进 TOC 的面」不一致，且回退链一旦改动要改两处。
     *
     * @returns 有效范围；不可用时返回 null（调用方各自给出差异化提示）
     */
    async function computeLayerExtent(
        target: any,
    ): Promise<{ projectedExtent: number[]; extent4326: number[] } | null> {
        if (!mapInstance?.value) return null;

        const source = target.layer?.getSource?.();
        // 矢量优先要素几何（用户绘制的矩形/多边形），与「从图层取范围」同口径
        let rawExtent: any = readVectorExtent(source)
            ?? source?.getExtent?.()
            ?? target.layer?.getExtent?.()
            ?? source?.getTileGrid?.()?.getExtent?.()
            ?? target.metadata?.extent;
        let sourceProj = target.metadata?.sourceProjection;

        if ((!rawExtent || !rawExtent.every?.((v: any) => Number.isFinite(v))) && typeof source?.getView === 'function') {
            try {
                const viewCfg = await source.getView();
                if (viewCfg?.projection) {
                    sourceProj = viewCfg.projection;
                    target.metadata = { ...(target.metadata || {}), sourceProjection: sourceProj };
                }
                rawExtent = viewCfg?.extent;
            } catch {
                /* 落到下方统一失败返回 */
            }
        }

        if (
            !Array.isArray(rawExtent)
            || rawExtent.length < 4
            || rawExtent.slice(0, 4).some((v: any) => !Number.isFinite(v))
            || rawExtent[2] <= rawExtent[0]
            || rawExtent[3] <= rawExtent[1]
        ) {
            return null;
        }

        const viewProj = mapInstance.value.getView()?.getProjection?.() || 'EPSG:3857';
        const projectedExtent = projectExtentToMapView
            ? projectExtentToMapView(rawExtent, sourceProj) || rawExtent
            : rawExtent;

        let extent4326: number[];
        try {
            extent4326 = transformExtent(projectedExtent, viewProj, 'EPSG:4326');
        } catch {
            extent4326 = Array.from(projectedExtent);
        }

        return { projectedExtent, extent4326 };
    }

    /**
     * 只读地解析图层范围（供「把边框作为面数据加入图层树」使用）。
     * 与 `toggleUserLayerExtent` 的区别：不切换显示状态、不移动视野，仅返回数值。
     */
    async function resolveUserLayerExtent4326({ layerId }: { layerId?: any } = {}): Promise<LayerActionResult> {
        const id = normalizeLayerId(layerId);
        const target = findUserLayer(id);
        if (!target) {
            return layerActionFailed('LAYER_NOT_FOUND', `No user layer matches id "${id}"`, id);
        }
        const resolved = await computeLayerExtent(target);
        if (!resolved) {
            return layerActionFailed(
                'EXTENT_UNAVAILABLE',
                `图层「${target.name || target.id}」暂无有效地理范围`,
                id,
            );
        }
        return layerActionOk(id, {
            name: target.name || id,
            extent4326: Array.from(resolved.extent4326),
        });
    }

    /**
     * 列出所有可作范围来源的图层（**权威口径**）。
     *
     * 直接遍历 `userDataLayers`——它持有真实 OL layer 引用，是 TOC 与右键菜单共用的
     * 同一份数据源。此前面板侧靠 `managedLayerId` 反查地图图层，而该属性只有
     * 矢量图层才有，导入的影像/瓦片永远匹配不上，导致候选恒为空。
     */
    function listExtentSources(): Array<{ id: string; label: string; bbox: number[] }> {
        const map = mapInstance?.value;
        if (!map) return [];
        const nameById = new Map<string, string>(
            (userDataLayers || [])
                .map((item: any) => [String(item?.id || ''), String(item?.name || '')] as [string, string])
                .filter(([id, name]) => id && name),
        );
        return buildExtentSourcesFromMap(map, (id) => nameById.get(id));
    }

    async function toggleUserLayerExtent({ layerId }: { layerId?: any } = {}): Promise<LayerActionResult> {
        if (!mapInstance?.value) {
            return layerActionFailed(
                'ADAPTER_NOT_READY',
                'Map instance is not ready',
                normalizeLayerId(layerId),
            );
        }

        const id = normalizeLayerId(layerId);
        const target = findUserLayer(id);
        if (!target) {
            return layerActionFailed('LAYER_NOT_FOUND', `No user layer matches id "${id}"`, id);
        }

        const standardItem = target.standardTocItem || target.metadata?.standardTocItem;
        const currentlyVisible = target.metadata?.rasterExtentVisible === true;
        if (currentlyVisible) {
            removeLayerExtentOverlay(id);
            target.metadata = { ...(target.metadata || {}), rasterExtentVisible: false };
            if (standardItem) {
                standardItem.metadata = { ...(standardItem.metadata || {}), rasterExtentVisible: false };
            }
            emitUserLayersChange();
            return layerActionOk(id, { visible: false });
        }

        const resolved = await computeLayerExtent(target);
        if (!resolved) {
            return layerActionFailed(
                'EXTENT_UNAVAILABLE',
                `图层「${target.name || target.id}」暂无有效地理范围，无法计算边框`,
                id,
            );
        }
        const { projectedExtent, extent4326 } = resolved;

        const overlaySource = ensureExtentOverlay();
        if (overlaySource) {
            removeLayerExtentOverlay(id);
            const randomHue = Math.floor(Math.random() * 360);
            const borderColor = `hsl(${randomHue}, 85%, 45%)`;
            const feature = new Feature({
                geometry: polygonFromExtent(projectedExtent),
                label: String(target.name || id),
                color: borderColor,
            });
            feature.setId(id);
            overlaySource.addFeature(feature);
        }

        mapInstance.value.getView().fit(projectedExtent, {
            padding: [80, 80, 80, 80],
            duration: 600,
            maxZoom: 18,
        });

        target.metadata = { ...(target.metadata || {}), rasterExtentVisible: true };
        if (standardItem) {
            standardItem.metadata = { ...(standardItem.metadata || {}), rasterExtentVisible: true };
        }
        emitUserLayersChange();

        return layerActionOk(id, {
            visible: true,
            extent3857: Array.from(projectedExtent),
            extent4326: Array.from(extent4326),
        });
    }

    function viewUserLayer(layerId: any) {
        const target = findUserLayer(layerId);
        if (!target) return;
        const payload: { 图层名称: any; 图层类型: any; 可见状态: string; 要素数量: any; 纬度?: any; 经度?: any } = {
            图层名称: target.name,
            图层类型: target.type,
            可见状态: target.visible ? '显示' : '隐藏',
            要素数量: target.featureCount,
        };
        if (
            Number.isFinite(target.metadata?.longitude) &&
            Number.isFinite(target.metadata?.latitude)
        ) {
            payload.经度 = Number(target.metadata.longitude).toFixed(6);
            payload.纬度 = Number(target.metadata.latitude).toFixed(6);
        }
        const envelope = createSystemEnvelope('system:user-layer', '图层信息', payload);
        if (envelope) emitQueryResult?.(envelope);
    }

    return {
        setUserLayerVisibility,
        setUserLayerOpacity,
        setUserLayerNodata,
        setUserLayerColorRamp,
        toggleUserLayerExtent,
        resolveUserLayerExtent4326,
        listExtentSources,
        removeUserLayer,
        reorderUserLayers,
        soloUserLayer,
        setUserLayerStyle,
        setUserLayerLabelVisibility,
        calcLayerGeometry,
        applyStyleTemplate,
        setBaseLayerActive,
        setLayerVisibility,
        zoomToUserLayer,
        viewUserLayer,
        disposeExtentOverlay,
    };
}
