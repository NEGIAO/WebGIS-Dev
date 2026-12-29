/** 将已经登记的OL业务图层绑定到统一表达端口，不创建第二套数据源。 */
import { createStyleDocument, registerPresentationPort, toLegacyStyleConfig } from '@common/portrayal';
import type { PresentationPort, StyleDocument, TargetCapabilities } from '@common/portrayal/types';

const bindings = new Map<string, () => void>();

/** 根据当前图层及属性生成能力声明，WebGL复杂符号经Canvas透明切换保持表达能力。 */
export function olPresentationCapabilities(item: { _labelOnlyOverlay?: boolean; layer?: { get?: (key: string) => unknown }; features?: Array<{ properties?: Record<string, unknown> }> }): TargetCapabilities {
    if (item._labelOnlyOverlay) return { renderer: 'raster', label: { support: 'native' },
        symbol: { support: 'unsupported' }, linePlacement: { support: 'unsupported' },
        declutter: { support: 'native' }, fillPattern: { support: 'unsupported' }, rules: { support: 'unsupported' }, fields: [] };
    const webgl = !!item.layer?.get?.('_useWebGL');
    const excluded = new Set(['geometry', 'style', 'styleParams']);
    let rawKeys: string[];
    if (Array.isArray(item.features) && item.features.length > 0) {
        rawKeys = item.features.slice(0, 200).flatMap((feature) => Object.keys(feature.properties || {}));
    } else {
        const olFeatures = (item.layer as any)?.getSource?.()?.getFeatures?.() || [];
        rawKeys = olFeatures.slice(0, 200).flatMap((feature: any) => {
            const geomName = typeof feature?.getGeometryName === 'function' ? feature.getGeometryName() : 'geometry';
            const keys: string[] = typeof feature?.getKeys === 'function' ? feature.getKeys() : [];
            return keys.filter((k) => k !== geomName);
        });
    }
    const fields = [...new Set(rawKeys)]
        .filter((key) => !key.startsWith('_') && !key.startsWith('$') && !key.startsWith('portrayal_') && !excluded.has(key));
    return { renderer: webgl ? 'ol-webgl' : 'ol-canvas', symbol: { support: 'native' },
        label: { support: webgl ? 'emulated' : 'native', reason: webgl ? 'Canvas companion label layer' : undefined },
        linePlacement: { support: 'native' }, declutter: { support: 'native' },
        fillPattern: { support: webgl ? 'emulated' : 'native', reason: webgl ? 'Complex symbols switch this owner to Canvas' : undefined },
        rules: { support: 'native' }, fields };
}

/** 绑定图层；apply失败恢复旧文档，预览不向外发出已提交元数据。 */
export function bindOlPresentation(item: any, exists: () => boolean, apply: (item: any, options?: { feature?: any }) => void, changed: () => void): void {
    const id = String(item.id);
    bindings.get(id)?.();
    const port: PresentationPort = {
        target: { sceneId: 'ol-main', engine: 'openlayers', layerId: id },
        capabilities: olPresentationCapabilities(item), exists,
        hasFeature: (featureId) => !!item.layer?.getSource?.()?.getFeatureById?.(featureId),
        isReady: () => !!item.layer,
        read: () => item.presentation || item.styleConfig,
        resolveContext: (featureId) => {
            const source = item.layer?.getSource?.(); const feature = featureId ? source?.getFeatureById?.(featureId) : undefined;
            return { properties: feature?.getProperties?.() || {} };
        },
        readFieldValues: (field) => {
            const sourceFeatures = item.layer?.getSource?.()?.getFeatures?.();
            if (Array.isArray(sourceFeatures) && sourceFeatures.length > 0) {
                return sourceFeatures.map((feature: any) => feature?.get?.(field));
            }
            return Array.isArray(item.features)
                ? item.features.map((feature: any) => feature?.properties?.[field])
                : [];
        },
        apply: (document: StyleDocument, context) => {
            if (!exists()) return false;
            const previous = item.presentation;
            const previousConfig = item.styleConfig;
            try {
                item.presentation = createStyleDocument({ ...document, sourceStyles: document.sourceStyles ?? previous?.sourceStyles });
                item.styleConfig = toLegacyStyleConfig(document);
                apply(item);
                if (!context.preview) changed();
                return true;
            } catch (error) {
                item.presentation = previous;
                item.styleConfig = previousConfig;
                apply(item);
                throw error;
            }
        },
        setFeatureState: (featureId, state) => {
            const source = item.layer?.getSource?.();
            const feature = source?.getFeatureById?.(featureId);
            if (feature) { feature.set('_portrayalState', state); apply(item, { feature }); }
        },
        dispose: () => { item._disposePresentationSource?.(); item.labelStyleCache?.clear?.(); },
    };
    const unregister = registerPresentationPort(port);
    bindings.set(id, unregister);
    item._disposePresentation = () => { unregister(); bindings.delete(id); item.labelStyleCache?.clear?.(); };
}

/** 仅清理这个地图拥有的表达端口，不触碰其它场景的业务图层。 */
export function clearOlPresentationBindings(): void { for (const dispose of bindings.values()) dispose(); bindings.clear(); }
