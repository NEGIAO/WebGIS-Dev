/** 既有 Cesium 数据源/绘制注册到中立表达端口；这里不创建第二份业务图层。 */
import type * as Cesium from 'cesium';
import { toRaw, watch } from 'vue';
import {
    createStyleDocument, createImportPresentation, mergePresentation, registerPresentationPort, resolvePresentation, refreshPresentation,
    ROUTE_ARROW_FEATURE_PREFIX,
    type StyleDocument, type TargetCapabilities, type VisualState, type PresentationDiagnostic,
} from '@common/portrayal';
import { applyCesiumEntityPresentation, cesiumEntityCapabilities, disposeCesiumEntityPresentation, setCesiumEntityState } from './cesiumEntityCompiler';
import { createCesiumLabelLayout } from './cesiumLabelLayout';
import { invalidateVectorColorSnapshots, applyVectorDataSourceOpacity } from '../../composables/dataImport/display/vectorColorScaling';
import { CESIUM_SINGLE_LABEL_TYPES, createCesiumLayerLabel } from './cesiumLayerLabel';

export interface PortrayalLayerRecord {
    id: string; name?: string; type: string; opacity?: number; visible?: boolean; labelVisible?: boolean;
    presentation?: StyleDocument; style?: unknown;
}
interface ImportRecord { entity: any; buildingBatch?: any; vectorBatch?: any; presentation?: StyleDocument; rectangle?: Cesium.Rectangle; tileset?: any; position?: { lng: number; lat: number; height?: number }; }
interface DrawingPort {
    isManaged: (id: string) => boolean;
    getPresentation?: (id: string) => StyleDocument | null;
    getDefaultPresentation?: () => StyleDocument;
    updateDefaultPresentation?: (document: StyleDocument) => boolean;
    updateStyleById: (id: string, patch: unknown) => boolean;
    previewPresentation?: (id: string, document: StyleDocument) => boolean;
    getEntitiesById?: (id: string) => { entities: Cesium.Entity[]; labels: Cesium.Entity[];
        labelEntries?: Array<{ entity: Cesium.Entity; spec: ReturnType<typeof resolvePresentation>['label'] }> } | null;
}
interface RoutePort {
    isManaged: (id: string) => boolean;
    getEntitiesById?: (id: string) => Cesium.Entity[];
}
export interface CesiumPresentationBridgeDeps {
    getCesium: () => typeof Cesium | undefined;
    getViewer: () => Cesium.Viewer | undefined;
    isActive?: () => boolean;
    listRecords: () => PortrayalLayerRecord[];
    findImport: (id: string) => ImportRecord | null;
    commit: (id: string, document: StyleDocument) => void;
    draw: DrawingPort;
    route: RoutePort;
}

/** 创建场景桥，端口生命周期严格跟随既有记录集合。 */
export function createCesiumPresentationBridge(deps: CesiumPresentationBridgeDeps) {
    const documents = new Map<string, StyleDocument>();
    const unregister = new Map<string, () => void>();
    const routeScopes = new Map<string, object>();
    const drawLabels = new Map<string, () => Array<{ entity: Cesium.Entity; spec: ReturnType<typeof resolvePresentation>['label'] }>>();
    let layout: ReturnType<typeof createCesiumLabelLayout> | undefined;
    let layoutViewer: Cesium.Viewer | undefined;
    const stopActiveWatch = deps.isActive ? watch(deps.isActive, (active) => layout?.setActive(active), { immediate: true, flush: 'sync' }) : undefined;
    const sources = new Map<string, Cesium.EntityCollection>();
    const sourceTokens = new Map<string, any>();
    const sourceIdentityToken = (imported: ImportRecord | null | undefined) =>
        toRaw(imported?.buildingBatch || imported?.vectorBatch || imported?.entity?.entities || imported?.entity);
    const diagnostics = new Map<string, PresentationDiagnostic[]>();
    const layerNames = new Map<string, string>();
    let layerLabels: ReturnType<typeof createCesiumLayerLabel> | undefined;

    /** 从可用集合抽取字段，不将 Cesium PropertyBag 暴露给共用层。 */
    function fieldsFor(id: string): string[] {
        const imported = deps.findImport(id);
        const batch = imported?.vectorBatch || imported?.buildingBatch;
        if (batch) {
            const features: any[] = batch.getGeoJson?.()?.features || [];
            const keys = new Set<string>(batch.extrusionFields || []);
            const sampleLimit = imported?.buildingBatch ? 200 : 100;
            for (const f of features.slice(0, sampleLimit)) {
                const props = f?.properties;
                if (props && typeof props === 'object') for (const k of Object.keys(props)) keys.add(k);
            }
            return [...keys].sort();
        }
        const values: Cesium.Entity[] = imported?.entity?.entities?.values || deps.route.getEntitiesById?.(id) || [];
        return [...new Set(values.slice(0, 100).flatMap((entity) => entity.properties?.propertyNames || []))].sort();
    }

    /** 读取完整配置；来源文档优先，旧四字段样式经迁移读取。 */
    function read(id: string): StyleDocument {
        if (id === 'draw') return documents.get(id) || deps.draw.getDefaultPresentation?.() || createStyleDocument(undefined, 'draw');
        const record = deps.listRecords().find((item) => item.id === id);
        const configured = record?.presentation || deps.findImport(id)?.presentation || record?.style;
        const baseline = createStyleDocument(configured || (CESIUM_SINGLE_LABEL_TYPES.has(record?.type || '')
            ? createStyleDocument({ sourcePolicy: 'preserve', label: { enabled: false } })
            : record?.type === 'czml'
            ? createStyleDocument({ sourcePolicy: 'preserve' }, 'import') // CZML 时间材质/轨迹保留原生语义。
            : record?.type === 'kml' || record?.type === 'kmz'
            ? mergePresentation(createImportPresentation(record.type, record?.name || id), { label: { enabled: false } })
            : record?.type === 'route' ? createStyleDocument(undefined, 'route')
            : createImportPresentation(record?.type || '', record?.name || id)));
        // 迁移既有 record 的标注开关意图：仅当没有任何已配置文档（presentation/style）时播种，
        // 避免同步滞后的 labelVisible 反转已提交的文档意图。
        const seeded = !configured && typeof record?.labelVisible === 'boolean' && baseline.label.enabled !== record.labelVisible
            ? mergePresentation(baseline, { label: { enabled: record.labelVisible } })
            : baseline;
        const selected = documents.get(id) || deps.draw.getPresentation?.(id) || seeded;
        // 旧版本可能给无要素图层播种随机符号；标注配置迁移不触碰其原生外观。
        return CESIUM_SINGLE_LABEL_TYPES.has(record?.type || '')
            ? { ...selected, sourcePolicy: 'preserve', symbolOverrides: {}, renderer: { type: 'single' }, featureOverrides: {} }
            : selected;
    }

    /** 对指定 owner 应用完整文档；preview 只写场景，不覆盖已提交元数据。 */
    function apply(id: string, document: StyleDocument, preview = false): boolean {
        const C = deps.getCesium(); const viewer = deps.getViewer();
        if (!C || !viewer || viewer.isDestroyed()) return false;
        diagnostics.set(id, []);
        if (!layout || layoutViewer !== viewer) {
            layout?.dispose(); layerLabels?.dispose();
            layout = createCesiumLabelLayout(C, viewer);
            layout.setActive(deps.isActive?.() ?? true);
            layerLabels = createCesiumLayerLabel(C, viewer); layoutViewer = viewer;
        }
        if (id === 'draw') {
            if (preview) return true; // 默认模板没有独立场景对象，预览不改变随后绘制的持久设置。
            const ok = deps.draw.updateDefaultPresentation?.(document) ?? false;
            if (ok) documents.set(id, document);
            return ok;
        }
        const record = deps.listRecords().find((item) => item.id === id);
        if (!record) return false;
        let nextDocument = document;
        if (CESIUM_SINGLE_LABEL_TYPES.has(record.type)) {
            const imported = deps.findImport(id);
            if (!imported) return false;
            layout.setLayer(id, layerLabels!.apply(id, record.name || id, record.visible !== false, document, imported));
        } else if (deps.draw.isManaged(id)) {
            if (preview ? !deps.draw.previewPresentation?.(id, document) : !deps.draw.updateStyleById(id, { presentation: document })) return false;
            const candidates = () => {
                const runtime = deps.draw.getEntitiesById?.(id);
                if (runtime?.labelEntries) return runtime.labelEntries;
                return (runtime?.labels || []).map((entity) => ({ entity, spec: resolvePresentation(document, { featureId: entity.id }).label }));
            };
            drawLabels.set(id, candidates); layout.setLayer(id, candidates);
        } else {
            const imported = deps.findImport(id);
            if (imported?.vectorBatch && typeof imported.vectorBatch.applyPresentation === 'function') {
                imported.vectorBatch.applyPresentation(document, record.opacity ?? 1);
                if (!preview) { documents.set(id, document); deps.commit(id, document); }
                layerNames.set(id, record.name || '');
                viewer.scene.requestRender();
                return true;
            }
            if (imported?.buildingBatch) {
                if (typeof imported.buildingBatch.applyPresentation === 'function') {
                    imported.buildingBatch.applyPresentation(document, record.opacity ?? 1);
                } else {
                    const resolved = resolvePresentation(document);
                    imported.buildingBatch.setFillColor(resolved.symbol.fillColor, record.opacity ?? 1);
                }
                if (!preview) { documents.set(id, document); deps.commit(id, document); }
                layerNames.set(id, record.name || '');
                viewer.scene.requestRender();
                return true;
            }
            const routes = deps.route.getEntitiesById?.(id);
            const collection = imported?.entity?.entities || viewer.entities;
            if (!imported && !routes?.length) return false;
            let scope = routeScopes.get(id);
            if (!scope) { scope = {}; routeScopes.set(id, scope); }
            const result = applyCesiumEntityPresentation(C, collection, document, {
                entities: imported ? undefined : routes, scope: imported ? undefined : scope,
                // enabled与逐要素/规则显隐已由resolver合成；旧record开关不能再压住分支意图。
                time: viewer.clock.currentTime,
                layerName: record.name,
                // 关闭态不编译/创建标签对象，避免大矢量图层（数千要素）在默认关闭时仍全量建标签。
                omitDisabledLabels: true,
                isAlive: () => {
                    const v = deps.getViewer();
                    return Boolean(v && !v.isDestroyed?.() && (imported ? sources.get(id) === collection : routeScopes.get(id) === scope));
                },
                onAsyncBatchComplete: (finalResult) => {
                    if (viewer.isDestroyed?.()) return;
                    diagnostics.set(id, finalResult.diagnostics);
                    if (!preview && !document.sourceStyles) {
                        const completeDoc = { ...document, sourceStyles: finalResult.sourceStyles };
                        documents.set(id, completeDoc);
                        deps.commit(id, completeDoc);
                    }
                    const latestRecord = deps.listRecords().find((item) => item.id === id);
                    const opacityTarget = imported?.entity || { entities: { values: [...(routes || []), ...finalResult.parts] } };
                    invalidateVectorColorSnapshots(opacityTarget, true);
                    const effectiveOpacity = latestRecord?.opacity ?? record.opacity ?? 1;
                    if (effectiveOpacity < 1) {
                        applyVectorDataSourceOpacity(C, opacityTarget, effectiveOpacity);
                    }
                    layout?.setLayer(id, finalResult.labels);
                    viewer.scene.requestRender?.();
                },
            });
            if (!result.applied) return false;
            const isPartialCompile = Boolean(result.partial);
            diagnostics.set(id, result.diagnostics);
            nextDocument = (document.sourceStyles || isPartialCompile) ? document : { ...document, sourceStyles: result.sourceStyles };
            if (!imported && routes?.length) {
                for (const entity of routes) {
                    if (!String(entity.id || '').startsWith(ROUTE_ARROW_FEATURE_PREFIX) || !entity.billboard?.rotation) continue;
                    const baseRad = Number(entity.billboard.rotation.getValue(viewer.clock.currentTime));
                    if (!Number.isFinite(baseRad)) continue;
                    entity.billboard.rotation = new C.CallbackProperty(
                        () => (viewer.isDestroyed?.() ? 0 : (Number(viewer.camera?.heading) || 0)) + baseRad,
                        false,
                    );
                }
            }
            const opacitySource = imported?.entity || { entities: { values: [...(routes || []), ...result.parts] } };
            invalidateVectorColorSnapshots(opacitySource, true);
            const effectiveOpacity = record.opacity ?? 1;
            if (effectiveOpacity < 1) {
                applyVectorDataSourceOpacity(C, opacitySource, effectiveOpacity);
            }
            layout.setLayer(id, result.labels);
        }
        if (!preview) { documents.set(id, nextDocument); deps.commit(id, nextDocument); }
        layerNames.set(id, record.name || '');
        viewer.scene.requestRender();
        return true;
    }

    /** 注册新增目标、解除消失目标；不修改引擎图层的 ID 或 TOC 注册方式。 */
    function sync(): void {
        // 实景模板预览层（portrayal_showcase_*）自带 9 套独立模板与实时标注切换器，不可被整层默认模板覆盖。
        const supported = deps.listRecords().filter((item) =>
            !String(item.id || '').startsWith('portrayal_showcase_')
            && (['geojson', 'kml', 'kmz', 'czml', 'shp', 'wayline', 'draw', 'route'].includes(item.type) || CESIUM_SINGLE_LABEL_TYPES.has(item.type)),
        );
        const ids = new Set(supported.map((item) => item.id));
        if (deps.draw.updateDefaultPresentation) ids.add('draw');
        for (const [id, dispose] of unregister) if (!ids.has(id)) {
            const collection = sources.get(id);
            if (collection) disposeCesiumEntityPresentation(collection);
            const scope = routeScopes.get(id); const viewer = deps.getViewer();
            if (scope && viewer && !viewer.isDestroyed?.()) disposeCesiumEntityPresentation(viewer.entities, scope);
            dispose(); unregister.delete(id); documents.delete(id); routeScopes.delete(id); drawLabels.delete(id); layout?.removeLayer(id);
            sources.delete(id);
            sourceTokens.delete(id);
            diagnostics.delete(id);
            layerNames.delete(id);
            layerLabels?.remove(id);
        }
        // 重设坐标系或 vectorBatch -> buildingBatch 升格沿用图层 ID、替换句柄，须重绑端口与字段能力并保留已提交文档。
        for (const id of ids) {
            const nextToken = sourceIdentityToken(deps.findImport(id));
            const previousToken = sourceTokens.get(id);
            if (!unregister.has(id) || nextToken === previousToken) continue;
            const previousCollection = sources.get(id);
            if (previousCollection) disposeCesiumEntityPresentation(previousCollection);
            unregister.get(id)!();
            unregister.delete(id);
            sources.delete(id);
            sourceTokens.delete(id);
            layout?.removeLayer(id);
        }
        for (const id of ids) if (!unregister.has(id)) {
            const importedForBind = deps.findImport(id);
            const collection = importedForBind?.entity?.entities;
            if (collection) sources.set(id, collection);
            const token = sourceIdentityToken(importedForBind);
            if (token !== undefined) sourceTokens.set(id, token);
            const capabilities: TargetCapabilities = cesiumEntityCapabilities(fieldsFor(id));
            if (supported.some((record) => record.id === id && CESIUM_SINGLE_LABEL_TYPES.has(record.type))) {
                capabilities.symbol = { support: 'unsupported', reason: '此图层的外观由原生模型或影像承载，仅支持单锚点标注。' };
                capabilities.fillPattern = { support: 'unsupported' };
                capabilities.rules = { support: 'unsupported', reason: '图层没有独立矢量要素。' };
            }
            const dispose = registerPresentationPort({
                target: { sceneId: 'cesium-main', engine: 'cesium', layerId: id }, capabilities,
                exists: () => id === 'draw' || deps.listRecords().some((item) => item.id === id),
                hasFeature: (featureId) => {
                    const imported = deps.findImport(id);
                    const batch = imported?.buildingBatch || imported?.vectorBatch;
                    if (batch?.getFeatureById) return Boolean(batch.getFeatureById(featureId));
                    return !!imported?.entity?.entities?.getById(featureId)
                        || !!deps.draw.getEntitiesById?.(id)?.entities.some((entity) => entity.id === featureId)
                        || !!deps.route.getEntitiesById?.(id)?.some((entity) => entity.id === featureId);
                },
                isReady: () => !!deps.getCesium() && !!deps.getViewer() && !deps.getViewer()?.isDestroyed(),
                read: () => read(id),
                resolveContext: (featureId) => {
                    const imported = deps.findImport(id);
                    const batch = imported?.buildingBatch || imported?.vectorBatch;
                    if (batch?.getFeatureById && featureId) {
                        const hit = batch.getFeatureById(featureId);
                        return { properties: hit?.properties || {} };
                    }
                    const entity = featureId
                        ? imported?.entity?.entities?.getById(featureId)
                            || deps.route.getEntitiesById?.(id)?.find((item) => item.id === featureId)
                        : undefined;
                    return { properties: entity?.properties?.getValue(deps.getViewer()?.clock.currentTime) || {} };
                },
                readFieldValues: (field) => {
                    const imported = deps.findImport(id);
                    const batch = imported?.buildingBatch || imported?.vectorBatch;
                    if (batch) {
                        const features: any[] = batch.getGeoJson?.()?.features || [];
                        return features.map((feature) => feature?.properties?.[field]);
                    }
                    const time = deps.getViewer()?.clock.currentTime;
                    const values: Cesium.Entity[] = deps.findImport(id)?.entity?.entities?.values || deps.route.getEntitiesById?.(id) || [];
                    return values.map((entity) => {
                        const prop = entity?.properties?.[field];
                        return typeof prop?.getValue === 'function' ? prop.getValue(time) : prop;
                    });
                },
                apply: (document, context) => apply(id, document, context.preview),
                getDiagnostics: () => diagnostics.get(id) || [],
                setFeatureState(featureId: string, state: VisualState) {
                    const imported = deps.findImport(id);
                    if (imported?.buildingBatch?.setSelectedFeature) {
                        const hit = state === 'selected' ? imported.buildingBatch.getFeatureById?.(featureId) : null;
                        imported.buildingBatch.setSelectedFeature(hit ? hit.featureIndex : -1);
                        return;
                    }
                    if (imported?.vectorBatch?.setSelectedFeature) {
                        imported.vectorBatch.setSelectedFeature(state === 'selected' ? featureId : null);
                        return;
                    }
                    const scope = imported?.entity?.entities || routeScopes.get(id);
                    if (scope) { setCesiumEntityState(scope, featureId, state); apply(id, read(id), true); }
                },
            });
            unregister.set(id, dispose);
            // 首次只捕获/保留来源；未配置标签不会凭空开启，后续切换会走同一端口。
            if (id !== 'draw') apply(id, read(id), false);
            refreshPresentation({ sceneId: 'cesium-main', engine: 'cesium', layerId: id }, read(id));
        }
        // TOC 重命名不修改表达文档，只重编译依赖当前显示名的兜底标注。
        for (const record of supported) if (layerNames.get(record.id) !== (record.name || '')) {
            apply(record.id, read(record.id), true);
        }
        for (const record of supported) layerLabels?.setVisible(record.id, record.visible !== false);
        layout?.schedule();
    }

    return {
        sync, read, apply,
        /** 原生owner显隐后安排一次标签布局；新候选由provider实时读取。 */
        scheduleLayout: () => { for (const record of deps.listRecords()) layerLabels?.setVisible(record.id, record.visible !== false); layout?.schedule(); },
        /** 兼容原有样式事件也经过同一解析器。 */
        update(id: string, patch: unknown): boolean {
            const document = mergePresentation(read(id), patch);
            const applied = apply(id, document);
            if (applied) refreshPresentation({ sceneId: 'cesium-main', engine: 'cesium', layerId: id }, read(id));
            return applied;
        },
        /** 开启标注会从字段/锚点创建，关闭只改变独立意图。 */
        setLabelVisible(id: string, visible: boolean): boolean {
            const applied = apply(id, mergePresentation(read(id), { label: { enabled: visible } }));
            if (applied) refreshPresentation({ sceneId: 'cesium-main', engine: 'cesium', layerId: id }, read(id));
            return applied;
        },
        /** 重试重建 viewer 前释放旧 viewer 上的布局与标注监听，保留 Pinia 侧端口注册。 */
        resetViewerBindings(): void {
            const viewer = deps.getViewer();
            for (const collection of sources.values()) {
                try { disposeCesiumEntityPresentation(collection); } catch { /* ignore */ }
            }
            if (viewer && !viewer.isDestroyed?.()) {
                for (const scope of routeScopes.values()) {
                    try { disposeCesiumEntityPresentation(viewer.entities, scope); } catch { /* ignore */ }
                }
            }
            layout?.dispose();
            layerLabels?.dispose();
            layout = undefined;
            layoutViewer = undefined;
            layerLabels = undefined;
            sources.clear();
            sourceTokens.clear();
            routeScopes.clear();
        },
        /** 每个端口及布局监听器在场景销毁时撤销。 */
        dispose(): void {
            for (const [id, release] of unregister) {
                const imported = deps.findImport(id);
                if (imported?.entity?.entities) disposeCesiumEntityPresentation(imported.entity.entities);
                const scope = routeScopes.get(id); const viewer = deps.getViewer();
                if (scope && viewer) disposeCesiumEntityPresentation(viewer.entities, scope);
                release();
            }
            stopActiveWatch?.();
            unregister.clear(); documents.clear(); routeScopes.clear(); drawLabels.clear(); sources.clear(); sourceTokens.clear(); diagnostics.clear(); layerNames.clear(); layerLabels?.dispose(); layout?.dispose();
        },
    };
}
