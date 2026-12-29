/**
 * 功能名称：底图目录与 ESRI Wayback 动态快照注入
 * 日    期：2026/11/13
 * 说    明：从 LayerControlPanel.vue 抽出的底图元数据能力层，不持有组件生命周期。
 *          V3.7.16：统一目录树接管全部预设展示（组合底图经 catalog tags 进入树内），
 *          ESRI Wayback 动态快照经 dynamicWaybackEntries 并入树内 historical 分类；
 *          V3.7.16：Wayback 拉取/映射下沉到 common 的 useWaybackCatalog，OL 与 Cesium 共用。
 */
import { computed } from 'vue';
import { transformExtent } from 'ol/proj';
import { BASEMAP_OPTIONS } from '@/constants';
import { translate } from '@common/app/useLocale';
import { useBasemapCatalogUi } from '@common/basemap/ui/useBasemapCatalogUi';
import { useWaybackCatalog } from '@common/basemap/useWaybackCatalog';

export interface BasemapCatalogDeps {
	/** 当前选中底图 id（getter，保持响应式） */
	selectedLayer: () => string;
	/** 当前自定义底图 URL（getter，保持响应式） */
	customMapUrl: () => string;
	/** 当前 OL 地图实例（getter，用于读取视口范围做 Wayback 局部更新筛选） */
	mapInstance?: () => any;
}

export function useBasemapCatalog(deps: BasemapCatalogDeps) {
	const { selectedLayer, customMapUrl, mapInstance } = deps;
	const wayback = useWaybackCatalog();

	const catalogUi = useBasemapCatalogUi(() => wayback.dynamicEntries.value);

	/** 展开历史影像时按需加载 ESRI Wayback 动态目录 */
	const toggleCatalogCategory = (category: string) => {
		catalogUi.toggleCategory(category);
		if (category === 'historical') void wayback.load();
	};

	/** 按当前 OL 视口范围调用 Wayback viewport-changes，仅保留发生更新的期数。 */
	const filterWaybackByView = async (): Promise<boolean> => {
		const map = mapInstance?.();
		const view = map?.getView?.();
		const size = map?.getSize?.();
		if (!view || !size) return false;
		const extent = view.calculateExtent?.(size);
		const projection = view.getProjection?.();
		if (!Array.isArray(extent) || extent.length !== 4 || !projection) return false;
		const wgs84 = transformExtent(extent, projection, 'EPSG:4326');
		let rawWest = wgs84[0];
		let rawEast = wgs84[2];
		if (rawEast - rawWest >= 360) {
			rawWest = -180;
			rawEast = 180;
		} else {
			const center = (rawWest + rawEast) / 2;
			const shift = -360 * Math.floor((center + 180) / 360);
			rawWest += shift;
			rawEast += shift;
		}
		const west = Math.max(-180, Math.min(180, rawWest));
		const south = Math.max(-85.05, Math.min(85.05, wgs84[1]));
		const east = Math.max(-180, Math.min(180, rawEast));
		const north = Math.max(-85.05, Math.min(85.05, wgs84[3]));
		const zoom = Number(view.getZoom?.() ?? 10);
		return wayback.applyViewChangeFilter([west, south, east, north], zoom);
	};

	/** 当前底图显示名：历史快照优先，其次按 BASEMAP_OPTIONS 查表（底图名为中文定义层动态维护） */
	const currentLayerLabel = computed(() => {
		if (selectedLayer() === 'custom' && customMapUrl()) {
			const snapshot = wayback.findByUrl(customMapUrl());
			if (snapshot) return `历史 ${snapshot.date}`;
		}
		const found = BASEMAP_OPTIONS.find((opt: any) => opt.value === selectedLayer());
		return found ? found.label : translate('layer.basemap');
	});

	return {
		...catalogUi,
		toggleCategory: toggleCatalogCategory,
		dynamicWaybackEntries: wayback.dynamicEntries,
		historicalImageryLoading: wayback.loading,
		waybackFilterActive: wayback.changeFilterActive,
		waybackFilterLoading: wayback.changeFilterLoading,
		waybackFilterError: wayback.changeFilterError,
		waybackFilterSummary: wayback.changeFilterSummary,
		filterWaybackByView,
		clearWaybackFilter: wayback.clearChangeFilter,
		currentLayerLabel,
	};
}
