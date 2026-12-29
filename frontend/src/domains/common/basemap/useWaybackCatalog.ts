/**
 * ESRI Wayback 动态历史影像目录与局部变更筛选（OL / Cesium 共用）。
 *
 * 后端缓存约 200 条快照，目录按需加载（展开历史影像时触发一次），
 * 映射为统一目录条目后经 useBasemapCatalogUi 注入 historical 分类；
 * 支持按当前视图调用 viewport-changes（2D tilemap 块探测）仅展示真正有更新的期数。
 * 纯 composable，不持有组件生命周期，不依赖任何引擎。
 */
import { computed, ref } from 'vue';
import {
    apiGetHistoricalImageryLayers,
    apiGetWaybackViewportChanges,
    resolveWaybackTileUrl,
    type WaybackCatalogLayer,
    type WaybackCatalogResponse,
    type WaybackChangeEntry,
} from '@/api/backend/historicalImagery';
import type { BasemapCatalogEntry } from './catalog';

export interface WaybackChangeFilterSummary {
    changedCount: number;
    totalReleases: number;
    mode: 'block' | 'sample' | 'empty';
    zoom: number;
}

export function useWaybackCatalog() {
    const loading = ref(false);
    const loaded = ref(false);
    const snapshots = ref<WaybackCatalogLayer[]>([]);

    const changeFilterActive = ref(false);
    const changeFilterLoading = ref(false);
    const changeFilterError = ref('');
    const changeFilterMap = ref<Record<string, WaybackChangeEntry>>({});
    const changeFilterSummary = ref<WaybackChangeFilterSummary | null>(null);
    let filterSeq = 0;
    let filterAbortController: AbortController | null = null;

    /** 当前生效的快照列表：筛选开启时仅保留发生更新的期数。 */
    const visibleSnapshots = computed<WaybackCatalogLayer[]>(() => {
        if (!changeFilterActive.value) return snapshots.value;
        const map = changeFilterMap.value;
        return snapshots.value.filter((item) => {
            const lid = String(item.layer_id ?? '');
            return lid !== '' && lid in map;
        });
    });

    /** 快照 → 统一目录条目（id 带 wayback: 前缀，选中时使用 customUrl） */
    const dynamicEntries = computed<BasemapCatalogEntry[]>(() =>
        visibleSnapshots.value.map((snapshot: WaybackCatalogLayer) => {
            const changeInfo = changeFilterActive.value
                ? changeFilterMap.value[String(snapshot.layer_id ?? '')]
                : undefined;
            const coveragePct = typeof changeInfo?.coverage_ratio === 'number'
                ? Math.round(changeInfo.coverage_ratio * 100)
                : null;
            const dateText = String(snapshot.date ?? snapshot.id ?? '');
            const label = coveragePct !== null ? `${dateText} · ${coveragePct}%` : dateText;
            const description = coveragePct !== null
                ? `${snapshot.name || snapshot.id || ''}（当前视图更新约 ${coveragePct}%）`
                : String(snapshot.name || snapshot.id || '');
            return {
                id: `wayback:${snapshot.id}`,
                label,
                stack: ['custom'],
                number: 0,
                displayLabel: `历史 ${snapshot.date ?? ''}`,
                category: 'historical',
                provider: 'ESRI Wayback',
                coord: 'WGS84',
                description,
                keywords: [String(snapshot.id ?? ''), String(snapshot.date ?? '')],
                tags: ['historical', 'wayback'],
                date: snapshot.date,
                recommended: false,
                dynamic: 'wayback',
                customUrl: resolveWaybackTileUrl(snapshot),
            };
        }),
    );

    /** 按当前 URL 反查快照名（用于底图标题显示；兼容规范模板与旧 xyz_url） */
    const findByUrl = (url: string) =>
        snapshots.value.find(
            (item) => resolveWaybackTileUrl(item) === url || item.xyz_url === url,
        );

    /** 拉取目录；失败时保持可重试，不阻断地图启动 */
    async function load() {
        if (loaded.value || loading.value) return;
        loading.value = true;
        try {
            const data: WaybackCatalogResponse = await apiGetHistoricalImageryLayers();
            const layers = Array.isArray(data?.layers) ? data.layers : [];
            snapshots.value = layers;
            loaded.value = layers.length > 0;
        } catch {
            snapshots.value = [];
            loaded.value = false;
        } finally {
            loading.value = false;
        }
    }

    /**
     * 按给定 WGS84 bbox 与缩放层级筛选真正发生影像更新的 Wayback 期数。
     * @param bbox [west, south, east, north]
     * @param zoom 当前地图缩放层级（内部钳制至 0..23 整数）
     */
    async function applyViewChangeFilter(
        bbox: readonly [number, number, number, number],
        zoom: number,
    ): Promise<boolean> {
        const [west, south, east, north] = bbox;
        if (
            ![west, south, east, north].every(Number.isFinite)
            || west >= east
            || south >= north
        ) {
            changeFilterError.value = 'invalid_bbox';
            return false;
        }
        const seq = ++filterSeq;
        filterAbortController?.abort();
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        filterAbortController = controller;
        changeFilterLoading.value = true;
        changeFilterError.value = '';
        try {
            if (!loaded.value) {
                await load();
            }
            if (seq !== filterSeq) return false;
            if (!loaded.value || snapshots.value.length === 0) {
                changeFilterError.value = 'request_failed';
                return false;
            }
            const z = Math.max(0, Math.min(23, Math.round(Number.isFinite(zoom) ? zoom : 0)));
            const data = await apiGetWaybackViewportChanges(
                {
                    bbox: `${west.toFixed(6)},${south.toFixed(6)},${east.toFixed(6)},${north.toFixed(6)}`,
                    z,
                },
                controller ? { signal: controller.signal } : undefined,
            );
            if (seq !== filterSeq) return false;
            const nextMap: Record<string, WaybackChangeEntry> = {};
            for (const item of Array.isArray(data?.changes) ? data.changes : []) {
                if (item?.layer_id) nextMap[String(item.layer_id)] = item;
            }
            changeFilterMap.value = nextMap;
            changeFilterSummary.value = {
                changedCount: Number(data?.changed_count ?? Object.keys(nextMap).length),
                totalReleases: Number(data?.total_releases ?? snapshots.value.length),
                mode: data?.mode || 'block',
                zoom: Number(data?.z ?? z),
            };
            changeFilterActive.value = true;
            return true;
        } catch (err: any) {
            if (seq !== filterSeq || err?.name === 'AbortError' || err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED') {
                return false;
            }
            changeFilterError.value = 'request_failed';
            return false;
        } finally {
            if (seq === filterSeq) {
                changeFilterLoading.value = false;
                if (filterAbortController === controller) filterAbortController = null;
            }
        }
    }

    /** 清除局部变更筛选，恢复展示全部 Wayback 快照。 */
    function clearChangeFilter() {
        filterSeq += 1;
        filterAbortController?.abort();
        filterAbortController = null;
        changeFilterLoading.value = false;
        changeFilterActive.value = false;
        changeFilterError.value = '';
        changeFilterMap.value = {};
        changeFilterSummary.value = null;
    }

    return {
        loading,
        loaded,
        snapshots,
        visibleSnapshots,
        dynamicEntries,
        changeFilterActive,
        changeFilterLoading,
        changeFilterError,
        changeFilterSummary,
        applyViewChangeFilter,
        clearChangeFilter,
        findByUrl,
        load,
    };
}
