import { computed, markRaw, ref, watch } from 'vue';
import { defineStore } from 'pinia';
import { notifyLayerRemoved } from './layerRemovalHandler';
import { districtLevelOf, fetchDistrictTree } from '@common/district/fiveLevelDistrictClient';
import {
    DEFAULT_DISTRICT_YEAR,
    DISTRICT_LEVEL_TO_TREE,
    DISTRICT_TREE_LEVELS,
    isVirtualDistrictName,
} from '@common/district/fiveLevelDistrictTypes';
import type { DistrictLevel, DistrictTreeLevel } from '@common/district/fiveLevelDistrictTypes';

export type TOCLayerMetadata = {
    id: string;
    name: string;
    adcode: string;
    sourceType: string;
    sourceUrl: string;
    visible: boolean;
    featureCount: number;
    extent: number[];
    longitude?: number;
    latitude?: number;
    features?: any[];
    updatedAt: string;
    metadata: Record<string, any>;
    persistedAt?: string;
    /**
     * 标注可见性：行政区图层的区划名称文字由图层 style 函数渲染，
     * 无独立 labelLayer，需借元数据承载开关状态供 TOC 菜单读取。
     */
    labelVisible?: boolean;
};

export type DistrictTreeNode = {
    label: string;
    value: string;
    children: DistrictTreeNode[];
    /** 五级层级：前三级来自静态树，乡镇 / 村按需从 Worker 加载 */
    level?: DistrictLevel;
    /** 是否允许继续展开（村级为叶子） */
    expandable?: boolean;
    /** 是否可加载边界：虚拟聚合节点（如「自治区直辖县级行政区划」）只能展开分组 */
    selectable?: boolean;
    /** 下一级是否已加载，避免重复请求 */
    childrenLoaded?: boolean;
    childrenLoading?: boolean;
    /** 下一级加载失败：树节点据此显示失败态，再次展开即重试 */
    childrenError?: boolean;
    /** 祖先链快照（记录用；tree 查询实际按节点 level 从树路径解析父名） */
    province?: string;
    city?: string;
    county?: string;
    town?: string;
};

function normalizeExtent(rawExtent: unknown): number[] {
    if (!Array.isArray(rawExtent) || rawExtent.length < 4) return [];

    return rawExtent
        .slice(0, 4)
        .map((value) => Number(value))
        .filter((value) => Number.isFinite(value));
}

function normalizeText(value: unknown, fallback = ''): string {
    const compact = String(value || '').trim();
    return compact || fallback;
}

function normalizeTreeNodes(inputNodes: any[] = []): DistrictTreeNode[] {
    if (!Array.isArray(inputNodes)) return [];

    return inputNodes
        .filter((item) => item && typeof item === 'object')
        .map((item) => {
            const label = String(item.label || '').trim() || '未命名行政区';
            const value = String(item.value || '').trim();
            const children = normalizeTreeNodes(item.children);
            return {
                label,
                value,
                children,
            };
        })
        .filter((node) => Boolean(node.value) || node.children.length > 0);
}

function countTreeNodes(nodes: DistrictTreeNode[] = []): number {
    let total = 0;
    for (const node of nodes) {
        total += 1;
        if (Array.isArray(node.children) && node.children.length) {
            total += countTreeNodes(node.children);
        }
    }
    return total;
}

async function tryLoadTreeFile(fileName: string, baseUrl: string): Promise<DistrictTreeNode[]> {
    const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
    const url = `${normalizedBase}${String(fileName || '').replace(/^\/+/, '')}`;
    const response = await fetch(url, { method: 'GET' });

    if (!response.ok) {
        throw new Error(`请求失败（${response.status}）: ${fileName}`);
    }

    const payload = await response.json();
    const normalized = normalizeTreeNodes(payload);
    if (!normalized.length) {
        throw new Error(`文件存在但内容为空：${fileName}`);
    }

    return normalized;
}

/**
 * TOC Store: 记录额外图层元信息（例如行政区边界）和行政区划树数据，供 TOC 组件或调试面板消费。
 */
export const useTOCStore = defineStore('tocStore', () => {
    // ========== 图层元数据管理 ==========
    const layerMetadataMap = ref<Record<string, TOCLayerMetadata>>({});

    const layerMetadataList = computed(() => {
        return Object.values(layerMetadataMap.value).sort((a, b) =>
            String(b.updatedAt).localeCompare(String(a.updatedAt)),
        );
    });

    function upsertLayerMeta(meta: Partial<TOCLayerMetadata> & { id: string }): TOCLayerMetadata {
        const layerId = normalizeText(meta.id);
        if (!layerId) {
            throw new Error('upsertLayerMeta 需要有效的 id');
        }

        const previous = layerMetadataMap.value[layerId];
        const longitude = Number.isFinite(meta.longitude)
            ? Number(meta.longitude)
            : Number.isFinite(previous?.longitude)
              ? Number(previous.longitude)
              : undefined;
        const latitude = Number.isFinite(meta.latitude)
            ? Number(meta.latitude)
            : Number.isFinite(previous?.latitude)
              ? Number(previous.latitude)
              : undefined;

        const nextItem: TOCLayerMetadata = {
            id: layerId,
            name: normalizeText(meta.name, previous?.name || '未命名图层'),
            adcode: normalizeText(meta.adcode, previous?.adcode || ''),
            sourceType: normalizeText(meta.sourceType, previous?.sourceType || 'unknown'),
            sourceUrl: normalizeText(meta.sourceUrl, previous?.sourceUrl || ''),
            visible:
                meta.visible !== undefined ? Boolean(meta.visible) : previous?.visible !== false,
            featureCount: Number.isFinite(meta.featureCount)
                ? Number(meta.featureCount)
                : Number(previous?.featureCount || 0),
            extent: normalizeExtent(meta.extent ?? previous?.extent ?? []),
            longitude,
            latitude,
            features: Array.isArray(meta.features)
                ? markRaw(meta.features)
                : Array.isArray(previous?.features)
                  ? markRaw(previous.features)
                  : markRaw([]),
            updatedAt: normalizeText(meta.updatedAt, new Date().toISOString()),
            persistedAt: normalizeText(meta.persistedAt, previous?.persistedAt || new Date().toISOString()),
            metadata: markRaw({
                ...(previous?.metadata || {}),
                ...(meta.metadata && typeof meta.metadata === 'object' ? meta.metadata : {}),
            }),
            /**
             * 标注可见性必须显式透传（V3.7.21 修复）
             *
             * 本函数按**字段白名单**重建 nextItem，白名单外的入参会被静默丢弃。
             * 漏掉该字段时，区划图层的标注状态写不进元数据 → TOC 节点永远读到
             * 「已显示」→ 菜单每次点击都算出 `visible: false`，表现为
             * **只能关闭、无法再次打开**。
             */
            labelVisible:
                meta.labelVisible !== undefined
                    ? Boolean(meta.labelVisible)
                    : previous?.labelVisible,
        };

        layerMetadataMap.value = {
            ...layerMetadataMap.value,
            [layerId]: nextItem,
        };

        /**
         * 白名单外的入参会被丢弃。此处**显式告警**而非静默忽略（§2.8 禁止静默降级）：
         * 新增元数据字段却忘记登记时，症状是「写进去了但读不到」，排查成本极高
         * ——标注状态就曾因此只关不开。
         */
        const droppedKeys = Object.keys(meta).filter((key) => !(key in nextItem));
        if (droppedKeys.length) {
            console.warn(
                '[tocStore] upsertLayerMeta 忽略了未登记字段（请同步 nextItem 白名单）：',
                droppedKeys,
                layerId,
            );
        }

        return nextItem;
    }

    function removeLayerMeta(layerId: string): void {
        const id = normalizeText(layerId);
        if (!id || !layerMetadataMap.value[id]) return;

        const nextMap: Record<string, any> = { ...layerMetadataMap.value };
        delete nextMap[id];
        layerMetadataMap.value = nextMap;

        if (selectedDistrictNodes.value[id]) {
            const nextNodes: Record<string, any> = { ...selectedDistrictNodes.value };
            delete nextNodes[id];
            selectedDistrictNodes.value = nextNodes;
        }

        // ★ 联动清理要素高亮：通过注册回调通知引擎域（OL featureStyleStore 在 ol 域
        //    注册），解除 useTOCStore 对 OL 域的 import 依赖（跨层解耦）。
        notifyLayerRemoved(id);
    }

    function clearLayerMeta(): void {
        const ids = Object.keys(layerMetadataMap.value);
        layerMetadataMap.value = {};
        selectedDistrictNodes.value = {};
        for (const id of ids) {
            notifyLayerRemoved(id);
        }
    }

    function getLayerMeta(layerId: string): TOCLayerMetadata | null {
        const id = normalizeText(layerId);
        return layerMetadataMap.value[id] || null;
    }

    // ========== 行政区划树数据管理 ==========
    const districtTree = ref<DistrictTreeNode[]>([]);
    const districtTreeLoading = ref(false);
    const districtTreeError = ref('');
    const districtTreeHasLoaded = ref(false);
    const selectedDistrictNodes = ref<Record<string, DistrictTreeNode>>({});

    const districtTreeTotalNodeCount = computed(() => countTreeNodes(districtTree.value));
    /** 年份选择：五级树懒加载直接使用；矢量加载由 DistrictManager / Cesium 读取同一状态 */
    const districtYear = ref(DEFAULT_DISTRICT_YEAR);
    let districtLoadSeq = 0;

    function resetDynamicChildrenLoaded(nodes: DistrictTreeNode[]): void {
        for (const node of nodes) {
            const hasStatic = Array.isArray(node.children) && node.children.length > 0;
            if (node.level === 'county' || node.level === 'town') {
                node.children = [];
                node.childrenLoaded = false;
                node.childrenError = false;
            } else if (hasStatic) {
                resetDynamicChildrenLoaded(node.children!);
            }
        }
    }

    watch(districtYear, () => {
        districtLoadSeq += 1;
        resetDynamicChildrenLoaded(districtTree.value);
    });

    /** 五级顺序与单复数映射统一来自数据契约，禁止在本文件另写一份 */
    const LEVEL_SEQUENCE = DISTRICT_TREE_LEVELS;
    /** 静态树伪根：「中国」只用于展示，不可逐级展开 */
    const PSEUDO_ROOT_CODE = '100000';
    /** 复数 → 单数：由 DISTRICT_LEVEL_TO_TREE 反推，避免两处各维护一份五级映射 */
    const LEVEL_SINGULAR = Object.fromEntries(
        Object.entries(DISTRICT_LEVEL_TO_TREE).map(([singular, plural]) => [plural, singular]),
    ) as Record<DistrictTreeLevel, DistrictLevel>;
    const LEVEL_PLURAL = DISTRICT_LEVEL_TO_TREE;

    /**
     * 标注静态三级树：层级、可展开性与父级上下文
     *
     * 层级以 adcode 判定而非树深度：直辖市（北京市→东城区）与省直辖县级市
     * 在静态树里深度与实际层级并不一致，按深度推断会把区县误标成「市」，
     * 进而用错 tree 查询的 level 参数。
     * @param nodes 静态树节点
     * @param depth 当前深度（仅作 adcode 非法时的兜底）
     */
    function annotateStaticTree(nodes: DistrictTreeNode[], depth = 0): void {
        nodes.forEach((node) => {
            node.level =
                districtLevelOf(node.value)
                ?? LEVEL_SINGULAR[LEVEL_SEQUENCE[Math.min(depth, 4)]];
            // 静态树首项是「中国」伪根（100000），不参与逐级查询
            node.expandable = node.level !== 'village' && node.value !== PSEUDO_ROOT_CODE;
            // 虚拟聚合节点（自治区直辖县级行政区划等）无独立边界：可展开分组，不可加载
            node.selectable = !isVirtualDistrictName(node.label);
            // 静态骨架自带的子级（省→市、市→县）视为已加载：避免展开省/市时重复请求 Worker
            // 并用远端列表覆盖静态树；县（无子级）展开时才拉乡镇。
            node.childrenLoaded = Array.isArray(node.children) && node.children.length > 0;
            node.childrenLoading = false;
            node.childrenError = false;
            annotateStaticTree(Array.isArray(node.children) ? node.children : [], depth + 1);
        });
    }

    /**
     * 在树中定位节点路径，取得逐级父名
     * @param nodes 树节点
     * @param value 目标 code
     * @param path 已累积路径
     * @returns 从根到目标的节点数组；未找到返回 null
     */
    function findNodePath(
        nodes: DistrictTreeNode[],
        value: string,
        path: DistrictTreeNode[] = [],
    ): DistrictTreeNode[] | null {
        for (const node of nodes) {
            const next = [...path, node];
            if (String(node.value) === String(value)) return next;
            const found = findNodePath(Array.isArray(node.children) ? node.children : [], value, next);
            if (found) return found;
        }
        return null;
    }

    /**
     * 懒加载下一级行政区：省→市→县→乡镇→村
     *
     * 注意：搜索态下模板渲染的是 `filterTreeNodes` 生成的**节点副本**，
     * 因此必须先回到原树定位规范节点再写入，否则子节点只挂在副本上，
     * 关键词一变（computed 重建副本）即丢失，且 `childrenLoaded` 永远不会置位。
     * @param node 被展开的节点（可能是副本）
     */
    async function loadDistrictChildren(node: DistrictTreeNode): Promise<void> {
        if (!node) return;
        const path = findNodePath(districtTree.value, String(node.value)) || [node];
        const target = path[path.length - 1] || node;
        if (target.childrenLoading || target.childrenLoaded || target.expandable === false) return;

        const currentLevel = LEVEL_PLURAL[target.level || 'province'];
        const nextLevel = LEVEL_SEQUENCE[LEVEL_SEQUENCE.indexOf(currentLevel) + 1];
        if (!nextLevel) return;

        // 父级名称按节点自身 level 取，而不是按路径下标：
        // 直辖市的区县在树里位于第 2 层却属县级，按下标取会把区县名塞进 city 参数
        const nameOf = (level: DistrictLevel) => path.find((item) => item.level === level)?.label;
        const province = nameOf('province');
        const city = nameOf('city');
        const county = nameOf('county');
        const town = nameOf('town');
        const requestedYear = districtYear.value;
        const seq = ++districtLoadSeq;
        target.childrenLoading = true;
        target.childrenError = false;
        try {
            const items = await fetchDistrictTree({
                level: nextLevel,
                year: requestedYear,
                province,
                city,
                county,
                town,
            });
            if (seq !== districtLoadSeq || requestedYear !== districtYear.value) return;
            const context = { province, city, county, town };
            target.children = items.map((item) => ({
                label: item.name,
                value: item.code,
                children: [],
                level: LEVEL_SINGULAR[nextLevel],
                expandable: nextLevel !== 'villages',
                selectable: !isVirtualDistrictName(item.name),
                childrenLoaded: false,
                childrenLoading: false,
                childrenError: false,
                ...context,
            }));
            target.childrenLoaded = true;
        } catch (error) {
            // 不静默降级：标记失败态供树节点显示「加载失败」，用户再次展开即重试
            target.childrenError = true;
            console.warn('[DistrictTree] 子节点加载失败：', target.value, error);
        } finally {
            target.childrenLoading = false;
        }
    }

    const selectedDistrictNodesList = computed(() => {
        return Object.values(selectedDistrictNodes.value).sort((a, b) =>
            String(b.value).localeCompare(String(a.value)),
        );
    });

    async function loadDistrictTree(
        baseUrl: string = '/',
        forceReload: boolean = false,
    ): Promise<void> {
        if (districtTreeLoading.value) return;
        if (districtTreeHasLoaded.value && !forceReload) return;

        districtTreeLoading.value = true;
        districtTreeError.value = '';

        const candidates = ['adcode_tree.json', 'adcode.json'];

        try {
            let loaded: DistrictTreeNode[] = [];

            for (const fileName of candidates) {
                try {
                    loaded = await tryLoadTreeFile(fileName, baseUrl);
                    break;
                } catch {
                    loaded = [];
                }
            }

            if (!loaded.length) {
                throw new Error(
                    '未能加载行政区划树文件（adcode_tree.json / adcode.json），请检查 public 目录数据文件。',
                );
            }

            annotateStaticTree(loaded);
            districtTree.value = loaded;
            districtTreeHasLoaded.value = true;
        } catch (error: unknown) {
            let detail = '行政区划树加载失败。';
            if (error instanceof Error) {
                detail = error.message;
            }
            districtTreeError.value = detail;
        } finally {
            districtTreeLoading.value = false;
        }
    }

    function selectDistrictNode(node: DistrictTreeNode): void {
        const layerId = `district_${node.value}`;
        if (selectedDistrictNodes.value[layerId]) {
            delete selectedDistrictNodes.value[layerId];
            removeLayerMeta(layerId);
        } else {
            selectedDistrictNodes.value = {
                ...selectedDistrictNodes.value,
                [layerId]: node,
            };
        }
    }

    function deselectDistrictNode(adcode: string): void {
        const layerId = `district_${adcode}`;
        if (selectedDistrictNodes.value[layerId]) {
            delete selectedDistrictNodes.value[layerId];
            removeLayerMeta(layerId);
        }
    }

    function getSelectedDistrictNode(adcode: string): DistrictTreeNode | null {
        const layerId = `district_${adcode}`;
        return selectedDistrictNodes.value[layerId] || null;
    }

    function clearDistrictTree(): void {
        districtTree.value = [];
        districtTreeHasLoaded.value = false;
        districtTreeError.value = '';
    }

    function clearSelectedDistricts(): void {
        const adcodes = Object.keys(selectedDistrictNodes.value);
        adcodes.forEach((layerId) => {
            removeLayerMeta(layerId);
        });
        selectedDistrictNodes.value = {};
    }

    return {
        // 图层元数据
        layerMetadataMap,
        layerMetadataList,
        upsertLayerMeta,
        removeLayerMeta,
        clearLayerMeta,
        getLayerMeta,

        // 行政区划树
        districtTree,
        districtTreeLoading,
        districtTreeError,
        districtTreeHasLoaded,
        districtTreeTotalNodeCount,
        districtYear,
        loadDistrictTree,
        loadDistrictChildren,
        clearDistrictTree,

        // 行政区划 TOC 管理
        selectedDistrictNodes,
        selectedDistrictNodesList,
        selectDistrictNode,
        deselectDistrictNode,
        getSelectedDistrictNode,
        clearSelectedDistricts,

        // 辅助转换函数（供外部使用）
        districtNodeToLayerMeta: (node: DistrictTreeNode, featureCount: number = 0) : any => ({
            id: `district_${node.value}`,
            name: node.label,
            adcode: node.value,
            sourceType: 'district-boundary',
            sourceUrl: `https://geo.datav.aliyun.com/areas_v3/bound/${node.value}.json`,
            visible: true,
            featureCount,
            extent: [],
            longitude: undefined,
            latitude: undefined,
            features: markRaw([]),
            updatedAt: new Date().toISOString(),
            metadata: markRaw({
                nodeType: 'layer',
                category: 'administrative-division',
                parentNodeLabel: node.label,
            }),
        }),
    };
});
