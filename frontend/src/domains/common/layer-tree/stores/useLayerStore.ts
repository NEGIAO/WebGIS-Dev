import { computed, markRaw, ref, shallowRef } from 'vue';
import { defineStore } from 'pinia';
import { useTOCStore } from '@common/layer-tree/stores/useTOCStore';
import { useSwipeConfigStore } from './useSwipeConfigStore';
import { useFeatureStyleStore } from './useFeatureStyleStore';
import { CESIUM_NODE_PREFIX } from '@common/layer-tree/protocol';
import { getEngineTreePort } from '@common/layer-tree/engineTreePort';
import { useRemoteServices } from '@common/basemap/remoteServices';
import { buildRemoteServiceGroup } from '@common/basemap/remoteServiceNodeBuilder';
import type { LayerHandlers, LayerStoreLayer } from './layer';
import {
    isRasterLayer,
    formatLayerDisplayName,
    collectStyleEditableLayerNodes,
    normalizeLayerRecord,
    normalizeUploadFolderPath,
    buildUploadFolderPathChain,
    toUploadFolderNodeId,
    buildLayerTree,
} from './layer';

export const useLayerStore = defineStore('layerStore', () => {
    const tocStore = useTOCStore();
    const remoteServicesStore = useRemoteServices();
    // shallowRef：大矢量图层列表以整体替换方式写入，避免 Vue 对数万个要素对象建深层 Proxy
    const userLayers = shallowRef<LayerStoreLayer[]>([]);
    const overview = shallowRef<any>({ drawCount: 0, uploadCount: 0, layers: [] });
    const selectedDrawTool = ref('AttributeQuery');
    // 空态不指向任何虚拟目标：样式页签只编辑 TOC 中真实存在的图层。
    const selectedEditLayerId = ref('');
    /**
     * 样式页「编辑目标」的引擎口径：由 HomeView 的 is3DMode（源自 URL view=）同步。
     * 2D 视图只枚举 2D 图层，3D 视图只枚举 cesium: 前缀的三维图层——
     * 两套引擎的样式编辑互不串台，2D 图层在 3D 视图下编辑也不会反映到三维场景。
     */
    const styleEngine = ref<'ol' | 'cesium'>('ol');
    /** TOC 单击选中的活动图层；与复选框多选、属性表图层是三种独立状态。 */
    const activeTocLayerId = ref('');
    const attributeTableLayerId = ref('');
    const attributeTableVisible = ref(false);
    const selectedAttributeFeatureId = ref('');
    const draggingLayerId = ref('');
    const handlers = shallowRef<LayerHandlers>({});
    const layerTreeExpandedState = ref<Record<string, boolean>>({
        'folder-2d': true,
        'folder-location': true,
        'folder-draw': true,
        'folder-route': true,
        'folder-search': true,
        'folder-upload': true,
        'folder-district': true,
    });

    // ========== Map Swipe Configuration (代理到 useSwipeConfigStore) ==========
    // 卷帘配置已拆分至独立 Store，此处保持引用以兼容现有消费者
    const swipeStore = useSwipeConfigStore();
    const { swipeConfig } = swipeStore;

    const sortedUserLayers = computed(() =>
        [...userLayers.value].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    );
    // 单趟分桶：替代原本 5 次全量 .filter() 重复遍历
    const layerBuckets = computed(() => {
        const location: LayerStoreLayer[] = [];
        const draw: LayerStoreLayer[] = [];
        const upload: LayerStoreLayer[] = [];
        const route: LayerStoreLayer[] = [];
        const search: LayerStoreLayer[] = [];
        for (const layer of sortedUserLayers.value) {
            const srcType = layer.sourceType;
            if (srcType === 'location') {
                location.push(layer);
            } else if (srcType === 'draw' || srcType === 'portrayal-showcase') {
                draw.push(layer);
            } else if (srcType === 'upload') {
                upload.push(layer);
            } else if (srcType === 'search') {
                if (
                    layer.category === 'route' ||
                    (layer as any).metadata?.category === 'route' ||
                    /_route$/i.test(String(layer.type || ''))
                ) {
                    route.push(layer);
                } else {
                    search.push(layer);
                }
            }
        }
        return { location, draw, upload, route, search };
    });
    const locationLayers = computed(() => layerBuckets.value.location);
    const drawLayers = computed(() => layerBuckets.value.draw);
    const uploadLayers = computed(() => layerBuckets.value.upload);
    const routeLayers = computed(() => layerBuckets.value.route);
    const searchLayers = computed(() => layerBuckets.value.search);

    const districtLayers = computed(() => {
        return (tocStore.layerMetadataList || [])
            .filter((meta) => String(meta?.sourceType || '') === 'district-boundary')
            .map((meta) => ({
                ...meta,
                id: String(meta.id || ''),
                name: String(meta.name || meta.adcode || '行政区划'),
                sourceType: 'district-boundary',
                visible: meta.visible !== false,
            }));
    });

    const hasDrawCard = computed(
        () => drawLayers.value.length > 0 || Number(overview.value?.drawCount || 0) > 0,
    );

    const activeAttributeLayer = computed(
        () => userLayers.value.find((layer) => layer.id === attributeTableLayerId.value) || null,
    );
    const activeAttributeTable = computed(() => {
        const features = activeAttributeLayer.value?.features;
        return Array.isArray(features) ? features : [];
    });

    const layerTree = computed(() => {
        // 「三维数据」分组置顶：容器卸载即清档 → records 为空时分组自动消失（2D 模式天然隐藏）
        const cesiumGroup = getEngineTreePort(CESIUM_NODE_PREFIX)?.buildGroup(layerTreeExpandedState.value) || [];
        // 「在线服务」分组：WMS / ArcGIS / XYZ / WMTS 注册表记录（会话态，刷新即清；见 remoteServices.ts 生命周期说明）
        const remoteServiceGroup = buildRemoteServiceGroup(
            remoteServicesStore.records.value,
            layerTreeExpandedState.value,
        );
        return [
            ...cesiumGroup,
            ...remoteServiceGroup,
            ...buildLayerTree({
                locationLayers: locationLayers.value,
                drawLayers: drawLayers.value,
                routeLayers: routeLayers.value,
                searchLayers: searchLayers.value,
                uploadLayers: uploadLayers.value,
                districtLayers: districtLayers.value,
                expandedState: layerTreeExpandedState.value,
            }),
        ];
    });

    /**
     * 样式页签「编辑目标」：只枚举 TOC 里真实存在、右键菜单开放样式能力、且属于
     * 当前视图引擎的图层。以 layerTree 节点的 actions.style 为能力判据，id 的
     * `cesium:` 前缀为引擎判据（与动作分流同口径）；空列表时不造虚拟目标。
     *
     * 引擎过滤是必要的：3D 视图下 TOC 同时含 cesiumGroup 与 2D 图层，若不过滤，
     * 下拉会混入两套引擎的图层，选中 2D 目标编辑也不会反映到三维场景。
     */
    const editableLayers = computed(() =>
        collectStyleEditableLayerNodes(layerTree.value)
            .filter((node) => {
                const is3DNode = String(node.id).startsWith(CESIUM_NODE_PREFIX);
                if (String(node.id).startsWith('rsvc:')) return true;
                return styleEngine.value === 'cesium' ? is3DNode : !is3DNode;
            })
            .map((node) => {
                const name = String(node.displayName || node.name || '未命名图层');
                const count = Number(node.featureCount);
                const label = node.engine === 'cesium'
                    ? `[3D] ${name}`
                    : Number.isFinite(count) ? `${name} (${count})` : name;
                return { id: String(node.id), name: label };
            }),
    );

    /**
     * 由 HomeView 的 is3DMode（源自 URL view=）同步样式页引擎口径。
     * 切换时若当前编辑目标/活动层不属于新引擎的可编辑列表，清空避免跨引擎残留 ID
     * （新列表由 TOCStyleTab 的 immediate watch 或用户单击重新落定）。
     */
    function setStyleEngine(engine: 'ol' | 'cesium'): void {
        const next = engine === 'cesium' ? 'cesium' : 'ol';
        if (next === styleEngine.value) return;
        styleEngine.value = next;
        const editableIds = new Set(editableLayers.value.map((item: any) => String(item.id)));
        if (selectedEditLayerId.value && !editableIds.has(selectedEditLayerId.value)) {
            selectedEditLayerId.value = editableLayers.value[0]?.id || '';
        }
        if (activeTocLayerId.value && !editableIds.has(activeTocLayerId.value)) {
            activeTocLayerId.value = '';
        }
    }

    function syncLayers(nextLayers: any[] = [], nextOverview: any = {}): void {
        const normalizedLayers = Array.isArray(nextLayers)
            ? nextLayers.map((layer) => {
                  const normalized = normalizeLayerRecord(layer);
                  if (Array.isArray(normalized.features)) {
                      normalized.features = markRaw(normalized.features);
                  }
                  return normalized;
              })
            : [];

        userLayers.value = normalizedLayers;
        overview.value = nextOverview || { drawCount: 0, uploadCount: 0, layers: [] };

        const nextExpandedState: Record<string, boolean> = { ...layerTreeExpandedState.value };
        normalizedLayers.forEach((layer) => {
            const rawParentPath = normalizeUploadFolderPath(layer.standardTocItem?.parentId);

            if (layer.sourceType === 'upload' && rawParentPath) {
                const folderChain = buildUploadFolderPathChain(rawParentPath);
                folderChain.forEach((rawPath) => {
                    const folderId = toUploadFolderNodeId(rawPath);
                    if (nextExpandedState[folderId] === undefined) {
                        nextExpandedState[folderId] = true;
                    }
                });
                return;
            }

            const legacyFolderId = String(layer.standardTocItem?.parentId || '').trim();
            if (legacyFolderId && nextExpandedState[legacyFolderId] === undefined) {
                nextExpandedState[legacyFolderId] = true;
            }
        });
        layerTreeExpandedState.value = nextExpandedState;

        if (
            attributeTableLayerId.value &&
            !userLayers.value.find((layer) => layer.id === attributeTableLayerId.value)
        ) {
            attributeTableLayerId.value = '';
            attributeTableVisible.value = false;
            selectedAttributeFeatureId.value = '';
        }

        const editable = editableLayers.value;
        if (!editable.find((item) => item.id === selectedEditLayerId.value)) {
            selectedEditLayerId.value = editable[0]?.id || '';
        }

        // ★ 联动清理已移除图层的所有高亮与样式备份数据
        //    对比当前 userLayers 与 featureStyleStore 中记录的图层 ID（含未高亮的样式备份前缀）差量清理
        try {
            const featureStyleStore = useFeatureStyleStore();
            if (featureStyleStore && typeof featureStyleStore.clearHighlightsByLayer === 'function') {
                const nextLayerIds = new Set(normalizedLayers.map((layer) => String(layer.id)));
                const staleLayerIds = new Set<string>();
                (featureStyleStore.highlightedLayerIds || []).forEach((layerId) => {
                    const id = String(layerId);
                    if (id && !nextLayerIds.has(id)) staleLayerIds.add(id);
                });
                const styleMap = featureStyleStore.originalStylesByFeature;
                if (styleMap && typeof styleMap.keys === 'function') {
                    for (const key of styleMap.keys()) {
                        const sep = String(key).indexOf('::');
                        if (sep <= 0) continue;
                        const id = String(key).slice(0, sep);
                        if (!nextLayerIds.has(id)) staleLayerIds.add(id);
                    }
                }
                staleLayerIds.forEach((layerId) => {
                    featureStyleStore.clearHighlightsByLayer(layerId, null);
                });
            }
        } catch (error) {
            console.warn('[useLayerStore] syncLayers → clearHighlightsByLayer failed:', error);
        }
    }

    function bindHandlers(nextHandlers: LayerHandlers = {}): void {
        handlers.value = nextHandlers;
    }

    function setStyleTarget(layerId?: string): void {
        selectedEditLayerId.value = layerId || '';
    }

    function renameLayer(layerId: string, newName: string): void {
        const id = String(layerId || '').trim();
        const name = String(newName || '').trim();
        if (!id || !name) return;

        const idx = userLayers.value.findIndex((l: any) => String(l.id).trim() === id);
        if (idx < 0) return;

        const layer: any = { ...userLayers.value[idx] };
        layer.name = name;
        layer.displayName = name;

        if (layer.standardTocItem) {
            layer.standardTocItem = { ...layer.standardTocItem, name };
        }

        const updated = [...userLayers.value];
        updated[idx] = layer;
        userLayers.value = updated;
    }

    /**
     * 按 ID 直接移除图层
     * 绕过事件链，确保 store 立即更新、layerTree 立即重建
     */
    function removeLayerById(layerId: string): void {
        const id = String(layerId || '').trim();
        if (!id) return;

        const idx = userLayers.value.findIndex((l: any) => String(l.id).trim() === id);
        if (idx < 0) return;

        const updated = [...userLayers.value];
        updated.splice(idx, 1);
        userLayers.value = updated;
    }

    function setDrawTool(tool: string): void {
        selectedDrawTool.value = tool;
    }

    /** TOC 单击只记录活动层；合法性（能否编辑）由样式页按 editableLayers 判定。 */
    function setActiveTocLayer(layerId?: string): void {
        activeTocLayerId.value = String(layerId || '');
    }

    function showAttributeTable(layerId: string): void {
        attributeTableLayerId.value = layerId;
        // 属性表打开也是显式选层，与 TOC 单击共用同一活动层口径。
        activeTocLayerId.value = layerId;
        attributeTableVisible.value = true;
        selectedAttributeFeatureId.value = '';
    }

    function closeAttributeTable(): void {
        attributeTableVisible.value = false;
        selectedAttributeFeatureId.value = '';
    }

    function findActiveAttributeFeature(featureId: string): any | null {
        const featureKey = String(featureId || '').trim();
        if (!featureKey) return null;
        return (
            activeAttributeTable.value.find((feature: any) => {
                const keys = [
                    feature?.id,
                    feature?._gid,
                    feature?.properties?._gid,
                    feature?.properties?.id,
                ];
                return keys.some((key) => String(key || '') === featureKey);
            }) || null
        );
    }

    function highlightFeature(featureId: string): void {
        const layer = activeAttributeLayer.value;
        if (!layer) return;
        const feature = findActiveAttributeFeature(featureId);
        if (!feature) return;
        selectedAttributeFeatureId.value = String(featureId);
        handlers.value.onHighlightFeature?.({
            layerId: layer.id,
            featureId: String(featureId),
            feature,
        });
    }

    function zoomToFeature(featureId: string): void {
        const layer = activeAttributeLayer.value;
        if (!layer) return;
        const feature = findActiveAttributeFeature(featureId);
        if (!feature) return;
        selectedAttributeFeatureId.value = String(featureId);

        const payload = { layerId: layer.id, featureId: String(featureId), feature };
        if (handlers.value.onZoomFeature) {
            handlers.value.onZoomFeature(payload);
            return;
        }
        if (handlers.value.onViewFeature) {
            handlers.value.onViewFeature(payload);
            return;
        }
        if (handlers.value.onZoom) {
            handlers.value.onZoom(layer.id);
            return;
        }
        handlers.value.onView?.(layer.id);
    }

    function onDragStart(layerId: string): void {
        draggingLayerId.value = layerId;
    }

    function onDrop(targetLayerId: string): void {
        if (!draggingLayerId.value || draggingLayerId.value === targetLayerId) return;
        handlers.value.onReorder?.({ fromId: draggingLayerId.value, toId: targetLayerId });
        draggingLayerId.value = '';
    }

    function setLayerTreeFolderExpanded(nodeId: string, expanded: boolean): void {
        const id = String(nodeId || '').trim();
        if (!id) return;
        layerTreeExpandedState.value = {
            ...layerTreeExpandedState.value,
            [id]: !!expanded,
        };
    }

    function findLayerTreeNodeById(nodeId: string, nodes: any[] = layerTree.value): any | null {
        for (const node of nodes || []) {
            if (node.id === nodeId) return node;
            if (node.children?.length) {
                const found = findLayerTreeNodeById(nodeId, node.children);
                if (found) return found;
            }
        }
        return null;
    }

    function collectLayerTreeLeafNodes(node: any, bucket: any[] = []): any[] {
        if (!node) return bucket;
        if (node.type === 'layer') {
            if (node.showCheckbox !== false) bucket.push(node);
            return bucket;
        }
        (node.children || []).forEach((child: any) => collectLayerTreeLeafNodes(child, bucket));
        return bucket;
    }

    function getLayerLeafNodesByFolder(folderId: string): any[] {
        const node = findLayerTreeNodeById(folderId, layerTree.value);
        if (!node) return [];
        return collectLayerTreeLeafNodes(node, []);
    }

    return {
        userLayers,
        overview,
        selectedDrawTool,
        selectedEditLayerId,
        styleEngine,
        setStyleEngine,
        activeTocLayerId,
        setActiveTocLayer,
        attributeTableLayerId,
        attributeTableVisible,
        selectedAttributeFeatureId,
        layerTreeExpandedState,
        swipeConfig,
        sortedUserLayers,
        locationLayers,
        drawLayers,
        uploadLayers,
        routeLayers,
        searchLayers,
        districtLayers,
        hasDrawCard,
        layerTree,
        activeAttributeLayer,
        editableLayers,
        activeAttributeTable,
        syncLayers,
        bindHandlers,
        setStyleTarget,
        renameLayer,
        removeLayerById,
        setDrawTool,
        showAttributeTable,
        closeAttributeTable,
        highlightFeature,
        zoomToFeature,
        onDragStart,
        onDrop,
        setLayerTreeFolderExpanded,
        findLayerTreeNodeById,
        collectLayerTreeLeafNodes,
        getLayerLeafNodesByFolder,
        // ========== Map Swipe API (代理到 useSwipeConfigStore) ==========
        setSwipeConfig: swipeStore.setSwipeConfig,
        updateSwipePosition: swipeStore.updateSwipePosition,
        updateSwipeMode: swipeStore.updateSwipeMode,
        enableSwipe: swipeStore.enableSwipe,
        disableSwipe: swipeStore.disableSwipe,
        isRasterLayer,
        formatLayerDisplayName,
    };
});
