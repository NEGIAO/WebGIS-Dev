/**
 * 功能名称：图层控制面板自定义 URL / WMS/WMTS 图层枚举与地名检索转发 Composable
 * 日    期：2026/11/14
 * 说    明：从 LayerControlPanel.ts 拆分出自定义底图 URL 识别、WMS/WMTS GetCapabilities 图层枚举
 *          与 LocationSearch 范围裁剪 / 定位跳转载荷转换，将面板主实例控制在 ~650 行内。
 */
import { ref, watch } from 'vue';
import { toLonLat } from 'ol/proj';
import { apiSearchLocations } from '@/api';
import { detectCustomTileServiceKind } from '@ol/tile-source/index';
import { ensureWmsServiceInfo, looksLikeWmsSourceUrl } from '@common/basemap/wmsService';
import { ensureWmtsServiceInfo, looksLikeWmtsUrl } from '@common/basemap/xyzWmtsCapabilities';
import { useRequestToken } from '@common/composables/useRequestToken';

export interface LayerCustomWmsAndSearchDeps {
	customMapUrl: () => string;
	customMapStyleUrl: () => string;
	mapInstance: () => any;
	tiandituTk: () => string;
	emitChangeLayer: (payload: {
		layerId: string;
		source: string;
		customUrl?: string;
		customMapStyleUrl?: string;
		wmsLayers?: string;
		ogcOptions?: Record<string, any>;
	}) => void;
	emitSearchJump: (payload: {
		lng: number;
		lat: number;
		zoom: number;
		name: string;
		service: string;
		poiid: string;
		raw: any;
	}) => void;
}

export function useLayerCustomWmsAndSearch(deps: LayerCustomWmsAndSearchDeps) {
	const customUrlInput = ref(deps.customMapUrl() || '');
	const customStyleUrlInput = ref(deps.customMapStyleUrl() || '');
	// OGC 显式服务参数（留空 = 自动探测/服务默认值）
	const ogcServiceType = ref('auto');
	const ogcStyles = ref('');
	const ogcVersion = ref('');
	const ogcCrs = ref('');
	const ogcInfoFormat = ref('');
	const ogcMatrixSet = ref('');
	const ogcFormat = ref('');
	const ogcStyle = ref('');
	const ogcYScheme = ref('auto');
	const detectedServiceInfo = ref<any>(null);
	const wmsLayerOptions = ref<any[]>([]);
	const selectedWmsLayer = ref('');
	const wmsLayersLoading = ref(false);
	const wmsLayersToken = useRequestToken();

	const resetWmsLayerSelection = () => {
		wmsLayersToken.next();
		wmsLayerOptions.value = [];
		selectedWmsLayer.value = '';
		wmsLayersLoading.value = false;
	};

	const fetchWmsLayerOptions = async (url: string) => {
		const token = wmsLayersToken.next();
		const normalizedUrl = String(url || '').trim();
		wmsLayersLoading.value = true;
		wmsLayerOptions.value = [];
		selectedWmsLayer.value = '';

		try {
			const info: any = await ensureWmsServiceInfo(normalizedUrl);
			if (!wmsLayersToken.isCurrent(token) || !looksLikeWmsSourceUrl(customUrlInput.value.trim())) return;
			if (info?.layerOptions?.length) {
				wmsLayerOptions.value = info.layerOptions;
				selectedWmsLayer.value = info.layers || info.layerOptions[0]?.name || '';
			}
		} catch {
			// 探测失败也要结束 loading，否则图层选择框永久停留在「枚举中…」
			if (wmsLayersToken.isCurrent(token)) {
				wmsLayerOptions.value = [];
				selectedWmsLayer.value = '';
			}
		} finally {
			if (wmsLayersToken.isCurrent(token)) wmsLayersLoading.value = false;
		}
	};

	const fetchWmtsLayerOptions = async (url: string) => {
		const token = wmsLayersToken.next();
		const normalizedUrl = String(url || '').trim();
		wmsLayersLoading.value = true;
		wmsLayerOptions.value = [];
		selectedWmsLayer.value = '';

		try {
			const info: any = await ensureWmtsServiceInfo(normalizedUrl);
			if (!wmsLayersToken.isCurrent(token) || !looksLikeWmtsUrl(customUrlInput.value.trim())) return;
			if (info?.layerOptions?.length) {
				wmsLayerOptions.value = info.layerOptions;
				selectedWmsLayer.value = info.layerOptions[0]?.name || '';
			}
		} catch {
			if (wmsLayersToken.isCurrent(token)) {
				wmsLayerOptions.value = [];
				selectedWmsLayer.value = '';
			}
		} finally {
			if (wmsLayersToken.isCurrent(token)) wmsLayersLoading.value = false;
		}
	};

	const submitCustomUrl = () => {
		deps.emitChangeLayer({
			layerId: 'custom',
			source: 'custom-url',
			customUrl: customUrlInput.value,
			customMapStyleUrl: customStyleUrlInput.value.trim(),
			wmsLayers: wmsLayerOptions.value.length ? selectedWmsLayer.value : undefined,
			ogcOptions: {
				serviceType: ogcServiceType.value,
				styles: ogcStyles.value.trim() || undefined,
				version: ogcVersion.value.trim() || undefined,
				crs: ogcCrs.value.trim() || undefined,
				infoFormat: ogcInfoFormat.value.trim() || undefined,
				matrixSet: ogcMatrixSet.value.trim() || undefined,
				format: ogcFormat.value.trim() || undefined,
				style: ogcStyle.value.trim() || undefined,
				yScheme: ogcYScheme.value === 'auto' ? undefined : ogcYScheme.value as any,
			},
		});
	};

	const onWmsLayerChange = () => {
		if (wmsLayersLoading.value || !wmsLayerOptions.value.length) return;
		const kind = detectedServiceInfo.value?.kind;
		if (kind !== 'wms' && kind !== 'wmts') return;
		submitCustomUrl();
	};

	const getCurrentMapBound = () => {
		try {
			const raw = deps.mapInstance();
			const map = raw && typeof raw === 'object' && 'value' in raw ? raw.value : raw;
			if (!map) return undefined;
			const view = map.getView?.();
			const size = map.getSize?.();
			if (!view || !size) return undefined;

			const extent = view.calculateExtent(size);
			const sw = toLonLat([extent[0], extent[1]]);
			const ne = toLonLat([extent[2], extent[3]]);
			return `${sw[0].toFixed(6)},${sw[1].toFixed(6)},${ne[0].toFixed(6)},${ne[1].toFixed(6)}`;
		} catch {
			return undefined;
		}
	};

	const fetchLocationResults = (payload: any) => {
		return apiSearchLocations({
			service: payload.service,
			keywords: payload.keywords,
			page: payload.page ?? 1,
			pageSize: payload.pageSize ?? 10,
			tiandituTk: deps.tiandituTk(),
			mapBound: getCurrentMapBound(),
			signal: payload.signal,
		}).then((response: any) => response?.data || { items: [], total: 0 });
	};

	const handleSearchJump = (payload: any) => {
		const lonVal = payload?.lon ?? payload?.x ?? payload?.lng ?? payload?.lonlat?.split?.(',')?.[0];
		const latVal = payload?.lat ?? payload?.y ?? payload?.latit ?? payload?.lonlat?.split?.(',')?.[1];
		const sourceService = String(payload?._service || (payload?.id ? 'amap' : ''))
			.trim()
			.toLowerCase();

		const lng = lonVal != null ? Number.parseFloat(lonVal) : NaN;
		const lat = latVal != null ? Number.parseFloat(latVal) : NaN;

		deps.emitSearchJump({
			lng,
			lat,
			zoom: 16,
			name: String(payload?.display_name || payload?.name || '').trim(),
			service: sourceService,
			poiid: payload?.id ? String(payload.id).trim() : '',
			raw: payload,
		});
	};

	watch(deps.customMapUrl, (value) => {
		customUrlInput.value = value || '';
	});

	watch(deps.customMapStyleUrl, (value) => {
		customStyleUrlInput.value = value || '';
	});

	watch(customUrlInput, (newUrl) => {
		if (!newUrl || !newUrl.trim()) {
			detectedServiceInfo.value = null;
			resetWmsLayerSelection();
			return;
		}
		const detected: any = detectCustomTileServiceKind(newUrl);
		detectedServiceInfo.value = detected.kind === 'unknown' ? null : detected;
		if (detected.kind === 'wms') {
			void fetchWmsLayerOptions(newUrl.trim());
		} else if (detected.kind === 'wmts') {
			void fetchWmtsLayerOptions(newUrl.trim());
		} else {
			resetWmsLayerSelection();
		}
	});

	return {
		customUrlInput,
		customStyleUrlInput,
		ogcServiceType,
		ogcStyles,
		ogcVersion,
		ogcCrs,
		ogcInfoFormat,
		ogcMatrixSet,
		ogcFormat,
		ogcStyle,
		ogcYScheme,
		detectedServiceInfo,
		wmsLayerOptions,
		selectedWmsLayer,
		wmsLayersLoading,
		resetWmsLayerSelection,
		fetchWmsLayerOptions,
		submitCustomUrl,
		onWmsLayerChange,
		getCurrentMapBound,
		fetchLocationResults,
		handleSearchJump,
	};
}
