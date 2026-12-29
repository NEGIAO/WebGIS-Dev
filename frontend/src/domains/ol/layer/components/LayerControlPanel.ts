import ThemedSelect from '@common/ui/ThemedSelect.vue';
import { useDismissable } from '@common/composables/ui/useDismissable';
import UiMenu from '@common/ui/UiMenu.vue';
/**
 * 功能名称：图层控制面板
 * 日    期：2026/11/13
 * 说    明：视图层逻辑入口。底图目录、自定义 WMS、展开骨架、管理器锚定与右键/拖拽分别委托给
 *          ../composables/* 下的独立 composable。
 */
import {
	computed,
	defineComponent,
	nextTick,
	onBeforeUnmount,
	onMounted,
	ref,
	watch,
	type ComputedRef,
	type Ref,
	type ExtractPropTypes,
	type PropType,
	type SetupContext,
} from 'vue';
import {
	Check,
	ChevronDown,
	ChevronsLeft,
	ChevronsRight,
	ChevronRight,
	Eye,
	EyeOff,
	Filter as FilterIcon,
	Globe,
	Globe2,
	Grid2X2,
	GripVertical,
	Layers,
	Link2,
	LoaderCircle,
	Palette,
	RotateCcw,
	Search as SearchIcon,
	SlidersHorizontal,
	X,
} from '@lucide/vue';
import { defineResilientAsync } from '@common/utils/defineResilientAsync';
import { useLocale } from '@common/app/useLocale';
import { toggleTileHDRendering, tileHDRendering } from '@ol/basemap/basemapSystem';
import { useBasemapCatalog } from '../composables/useBasemapCatalog';
import { useLayerCustomWmsAndSearch } from '../composables/useLayerCustomWmsAndSearch';
import { useLayerPanelExpand } from '../composables/useLayerPanelExpand';
import { useLayerManagerAnchor } from '../composables/useLayerManagerAnchor';
import { useLayerContextAndDrag } from '../composables/useLayerContextAndDrag';

type EmitsType = (
	| 'change-layer'
	| 'update-order'
	| 'toggle-graticule'
	| 'toggle-tile-grid'
	| 'search-jump'
	| 'reset-basemap-chain'
	| 'layer-context-action'
	| 'cesium-overlay-toggle'
)[];

const propDefine = {
	mapInstance: { type: Object as PropType<any>, default: null },
	layerList: { type: Array as PropType<any[]>, default: () : any => [] },
	activeGraticule: { type: Boolean, default: false },
	/** 标准 XYZ 瓦片网格覆盖层开关状态 */
	activeTileGrid: { type: Boolean, default: false },
	basemapCircuitOpen: { type: Boolean, default: false },
	selectedLayer: { type: String, default: 'google' },
	customMapUrl: { type: String, default: '' },
	customMapStyleUrl: { type: String, default: '' },
	/** 自定义底图每次成功加载时递增，用于触发面板自动折叠（加载失败不递增） */
	customLoadSuccessSeq: { type: Number, default: 0 },
	tiandituTk: { type: String, default: '' },
	isDomestic: { type: Boolean, default: true },
	services: { type: Array as PropType<any[]>, default: () : any => [] },
	/** 地图引擎类型：'ol' 或 'cesium'，用于条件隐藏引擎特定功能 */
	engine: {
		type: String,
		default: 'ol',
		validator: (v: string) => v === 'ol' || v === 'cesium',
	},
	/** Cesium 模式下的 overlay 选项列表（国界线/注记/OSM Buildings 等） */
	cesiumOverlays: { type: Array as PropType<any[]>, default: () : any => [] },
} as const;

export type LayerControlPanelProps = ExtractPropTypes<typeof propDefine>;

let cachedLocationSearchModule: unknown = null;
let locationSearchPreloadInflight: Promise<void> | null = null;

const loadLocationSearchModule = (): Promise<unknown> => {
	if (cachedLocationSearchModule) return Promise.resolve(cachedLocationSearchModule);
	return import('@ol/search/components/LocationSearch.vue').then((mod) => {
		cachedLocationSearchModule = mod;
		return mod;
	});
};

/**
 * 预加载 LocationSearch 异步分片（幂等 + 在途去重）。
 * 失败时不锁死缓存，后续挂载仍由 defineResilientAsync 正常重试并呈现失败态。
 */
export function preloadLocationSearch(): Promise<void> {
	if (cachedLocationSearchModule) return Promise.resolve();
	if (!locationSearchPreloadInflight) {
		locationSearchPreloadInflight = loadLocationSearchModule()
			.then(() => undefined)
			.catch(() => undefined)
			.finally(() => {
				locationSearchPreloadInflight = null;
			});
	}
	return locationSearchPreloadInflight;
}

const LocationSearch = defineResilientAsync(loadLocationSearchModule, {
	minHeight: 35,
	delayMs: 0,
	variant: 'list',
});

export default defineComponent({
	name: 'LayerControlPanel',
	components: {
		ThemedSelect,
		UiMenu,
		Check,
		ChevronDown,
		ChevronsLeft,
		ChevronsRight,
		ChevronRight,
		Eye,
		EyeOff,
		FilterIcon,
		Globe,
		Globe2,
		Grid2X2,
		GripVertical,
		Layers,
		Link2,
		LoaderCircle,
		LocationSearch,
		Palette,
		RotateCcw,
		SearchIcon,
		SlidersHorizontal,
		X,
	},
	props: propDefine,
	emits: [
		'change-layer',
		'update-order',
		'toggle-graticule',
		'toggle-tile-grid',
		'search-jump',
		'reset-basemap-chain',
		'layer-context-action',
		'cesium-overlay-toggle',
	],
	setup(props, ctx) {
		return new Instance(props, ctx);
	},
});

export class Instance {
	public emit!: (
		event:
			| 'change-layer'
			| 'update-order'
			| 'toggle-graticule'
			| 'toggle-tile-grid'
			| 'search-jump'
			| 'reset-basemap-chain'
			| 'layer-context-action'
			| 'cesium-overlay-toggle',
		...args: any[]
	) => void;

	private readonly PANEL_GAP = 6;
	private readonly PANEL_MARGIN = 8;
	private readonly CONTEXT_MENU_WIDTH = 152;
	private readonly CONTEXT_SUBMENU_WIDTH = 136;
	private readonly CONTEXT_MENU_ESTIMATED_HEIGHT = 150;

	public layerManageButtonRef = ref<HTMLElement | null>(null);
	public isSelectDropdownOpen = ref(false);
	public customSelectRef = ref<HTMLElement | null>(null);
	public isTouchDevice = ref(false);
	public tileHDRendering = tileHDRendering;

	// ── 展开折叠（useLayerPanelExpand） ──
	public isPanelCollapsed!: Ref<boolean>;
	public isPanelExpanding!: Ref<boolean>;
	public prefetchLocationSearch!: () => void;
	public togglePanelCollapse!: () => void;
	private cancelPendingExpand!: () => void;

	// ── 管理器锚定与图层搜索（useLayerManagerAnchor） ──
	public showLayerManager!: Ref<boolean>;
	public isLayerSearchOpen!: Ref<boolean>;
	public layerSearchQuery!: Ref<string>;
	public layerSearchInputRef!: Ref<HTMLInputElement | null>;
	public layerManagerAnchor!: Ref<{ top: number; left: number; width: number }>;
	public layerManagerPanelStyle!: ComputedRef<{ top: string; left: string; width: string }>;
	public layerMatchesSearch!: (layer: any) => boolean;
	public toggleLayerSearch!: () => void;
	public closeLayerSearch!: () => void;
	public updateLayerManagerAnchor!: () => void;
	public toggleLayerManager!: () => void;
	private bindAnchorListeners!: () => void;
	private unbindAnchorListeners!: () => void;

	// ── 右键菜单与拖拽排序（useLayerContextAndDrag） ──
	public showLayerContextMenu!: Ref<boolean>;
	public showUrlSubmenu!: Ref<boolean>;
	public contextMenuLayer!: Ref<any>;
	public layerOpacityMap!: Ref<Map<string, number>>;
	public layerListRef!: Ref<HTMLElement | null>;
	public draggingIndex!: Ref<number>;
	public touchDragActive!: Ref<boolean>;
	public touchDragIndex!: Ref<number>;
	public touchDropIndex!: Ref<number>;
	public layerContextMenuStyle!: ComputedRef<Record<string, string | undefined>>;
	public layerContextSubmenuStyle!: ComputedRef<Record<string, string | undefined>>;
	public openUrlSubmenu!: () => void;
	public scheduleUrlSubmenuClose!: () => void;
	public cancelUrlSubmenuClose!: () => void;
	public closeLayerContextMenu!: () => void;
	public onLayerContextMenu!: (layer: any, index: number, event: any) => void;
	public triggerLayerContextAction!: (action: string) => void;
	public updateLayerOpacity!: (event: Event) => void;
	public moveContextLayerToTop!: () => void;
	public moveContextLayerToBottom!: () => void;
	public handleGlobalPointerDown!: (event: any) => void;
	public updateLayerVisibility!: (layer: any) => void;
	public onDragStart!: (evt: DragEvent, index: number) => void;
	public onDragEnd!: () => void;
	public onDrop!: (evt: DragEvent, dropIndex: number) => void;
	public clearLongPressTimer!: () => void;
	public onLayerTouchStart!: (layer: any, index: number, event: TouchEvent) => void;
	public onLayerTouchMove!: (event: TouchEvent) => void;
	public onLayerTouchEnd!: () => void;
	public onLayerTouchCancel!: () => void;

	// ── 自定义 URL / WMS 与地名检索（useLayerCustomWmsAndSearch） ──
	public isCustomPanelCollapsed: Ref<boolean> = ref(false);
	public customUrlInput!: Ref<string>;
	public customStyleUrlInput!: Ref<string>;
	public ogcServiceType!: Ref<string>;
	public ogcStyles!: Ref<string>;
	public ogcVersion!: Ref<string>;
	public ogcCrs!: Ref<string>;
	public ogcInfoFormat!: Ref<string>;
	public ogcMatrixSet!: Ref<string>;
	public ogcFormat!: Ref<string>;
	public ogcStyle!: Ref<string>;
	public ogcYScheme!: Ref<string>;
	public detectedServiceInfo!: Ref<any>;
	public wmsLayerOptions!: Ref<any[]>;
	public selectedWmsLayer!: Ref<string>;
	public wmsLayersLoading!: Ref<boolean>;
	public resetWmsLayerSelection!: () => void;
	public fetchWmsLayerOptions!: (url: string) => Promise<void>;
	public submitCustomUrl!: () => void;
	public onWmsLayerChange!: () => void;
	public getCurrentMapBound!: () => string | undefined;
	public fetchLocationResults!: (payload: any) => Promise<any>;
	public handleSearchJump!: (payload: any) => void;

	// ── 底图目录（useBasemapCatalog） ──
	public basemapQuery!: Ref<string>;
	public catalogTree!: ComputedRef<any[]>;
	public searchResults!: ComputedRef<any[]>;
	public isSearchActive!: ComputedRef<boolean>;
	public isCategoryOpen!: (category: string) => boolean;
	public toggleCategory!: (category: string) => void;
	public isProviderOpen!: (category: string, provider: string) => boolean;
	public toggleProvider!: (category: string, provider: string) => void;
	public categoryLabel!: (category: string) => string;
	public coordLabel!: (coord: string) => string;
	public categoryOrdinal!: (category: string) => string;
	public providerOrdinal!: (category: string, provider: string) => string;
	public providerEntryCount!: (provider: any) => number;
	public categoryEntryCount!: (category: any) => number;
	public entryTitle!: (entry: any) => string;
	public currentLayerLabel!: ComputedRef<string>;
	public waybackFilterActive!: Ref<boolean>;
	public waybackFilterLoading!: Ref<boolean>;
	public waybackFilterError!: Ref<string>;
	public waybackFilterSummary!: Ref<{ changedCount: number; totalReleases: number; mode: string; zoom: number } | null>;
	public filterWaybackByView!: () => Promise<boolean>;
	public clearWaybackFilter!: () => void;
	public t!: (key: string, params?: Record<string, any>) => string;

	private isUnmounted = false;

	constructor(
		private props: LayerControlPanelProps,
		private ctx: SetupContext<EmitsType>
	) {
		this.emit = this.ctx.emit;
		this.t = useLocale().t;

		const anchor = useLayerManagerAnchor({
			panelGap: this.PANEL_GAP,
			panelMargin: this.PANEL_MARGIN,
			layerManageButtonRef: this.layerManageButtonRef,
		});
		this.showLayerManager = anchor.showLayerManager;
		this.isLayerSearchOpen = anchor.isLayerSearchOpen;
		this.layerSearchQuery = anchor.layerSearchQuery;
		this.layerSearchInputRef = anchor.layerSearchInputRef;
		this.layerManagerAnchor = anchor.layerManagerAnchor;
		this.layerManagerPanelStyle = anchor.layerManagerPanelStyle;
		this.layerMatchesSearch = anchor.layerMatchesSearch;
		this.toggleLayerSearch = anchor.toggleLayerSearch;
		this.closeLayerSearch = anchor.closeLayerSearch;
		this.updateLayerManagerAnchor = anchor.updateLayerManagerAnchor;
		this.toggleLayerManager = anchor.toggleLayerManager;
		this.bindAnchorListeners = anchor.bindAnchorListeners;
		this.unbindAnchorListeners = anchor.unbindAnchorListeners;

		const contextAndDrag = useLayerContextAndDrag({
			panelMargin: this.PANEL_MARGIN,
			menuWidth: this.CONTEXT_MENU_WIDTH,
			submenuWidth: this.CONTEXT_SUBMENU_WIDTH,
			menuEstimatedHeight: this.CONTEXT_MENU_ESTIMATED_HEIGHT,
			getLayerList: () => this.props.layerList ?? [],
			getOverlayContainerRect: anchor.getLayerOverlayContainerRect,
			isTouchDevice: this.isTouchDevice,
			layerSearchQuery: this.layerSearchQuery,
			isSelectDropdownOpen: this.isSelectDropdownOpen,
			emitUpdateOrder: (payload) => this.ctx.emit('update-order', payload),
			emitLayerContextAction: (payload) => this.ctx.emit('layer-context-action', payload),
		});
		this.showLayerContextMenu = contextAndDrag.showLayerContextMenu;
		this.showUrlSubmenu = contextAndDrag.showUrlSubmenu;
		this.contextMenuLayer = contextAndDrag.contextMenuLayer;
		this.layerOpacityMap = contextAndDrag.layerOpacityMap;
		this.layerListRef = contextAndDrag.layerListRef;
		this.draggingIndex = contextAndDrag.draggingIndex;
		this.touchDragActive = contextAndDrag.touchDragActive;
		this.touchDragIndex = contextAndDrag.touchDragIndex;
		this.touchDropIndex = contextAndDrag.touchDropIndex;
		this.layerContextMenuStyle = contextAndDrag.layerContextMenuStyle;
		this.layerContextSubmenuStyle = contextAndDrag.layerContextSubmenuStyle;
		this.openUrlSubmenu = contextAndDrag.openUrlSubmenu;
		this.scheduleUrlSubmenuClose = contextAndDrag.scheduleUrlSubmenuClose;
		this.cancelUrlSubmenuClose = contextAndDrag.cancelUrlSubmenuClose;
		this.closeLayerContextMenu = contextAndDrag.closeLayerContextMenu;
		this.onLayerContextMenu = contextAndDrag.onLayerContextMenu;
		this.triggerLayerContextAction = contextAndDrag.triggerLayerContextAction;
		this.updateLayerOpacity = contextAndDrag.updateLayerOpacity;
		this.moveContextLayerToTop = contextAndDrag.moveContextLayerToTop;
		this.moveContextLayerToBottom = contextAndDrag.moveContextLayerToBottom;
		this.handleGlobalPointerDown = contextAndDrag.handleGlobalPointerDown;
		this.updateLayerVisibility = contextAndDrag.updateLayerVisibility;
		this.onDragStart = contextAndDrag.onDragStart;
		this.onDragEnd = contextAndDrag.onDragEnd;
		this.onDrop = contextAndDrag.onDrop;
		this.clearLongPressTimer = contextAndDrag.clearLongPressTimer;
		this.onLayerTouchStart = contextAndDrag.onLayerTouchStart;
		this.onLayerTouchMove = contextAndDrag.onLayerTouchMove;
		this.onLayerTouchEnd = contextAndDrag.onLayerTouchEnd;
		this.onLayerTouchCancel = contextAndDrag.onLayerTouchCancel;

		const expand = useLayerPanelExpand({
			preloadLocationSearch,
			onCollapse: () => {
				this.isSelectDropdownOpen.value = false;
				this.showLayerManager.value = false;
				this.showLayerContextMenu.value = false;
				this.showUrlSubmenu.value = false;
			},
		});
		this.isPanelCollapsed = expand.isPanelCollapsed;
		this.isPanelExpanding = expand.isPanelExpanding;
		this.prefetchLocationSearch = expand.prefetchLocationSearch;
		this.togglePanelCollapse = expand.togglePanelCollapse;
		this.cancelPendingExpand = expand.cancelPendingExpand;

		const catalog = useBasemapCatalog({
			selectedLayer: () => this.props.selectedLayer,
			customMapUrl: () => this.props.customMapUrl,
			mapInstance: () => this.props.mapInstance,
		});
		this.basemapQuery = catalog.basemapQuery;
		this.catalogTree = catalog.catalogTree;
		this.searchResults = catalog.searchResults;
		this.isSearchActive = catalog.isSearchActive;
		this.isCategoryOpen = catalog.isCategoryOpen;
		this.toggleCategory = catalog.toggleCategory;
		this.isProviderOpen = catalog.isProviderOpen;
		this.toggleProvider = catalog.toggleProvider;
		this.categoryLabel = catalog.categoryLabel;
		this.coordLabel = catalog.coordLabel;
		this.categoryOrdinal = catalog.categoryOrdinal;
		this.providerOrdinal = catalog.providerOrdinal;
		this.providerEntryCount = catalog.providerEntryCount;
		this.categoryEntryCount = catalog.categoryEntryCount;
		this.entryTitle = catalog.entryTitle;
		this.currentLayerLabel = catalog.currentLayerLabel;
		this.waybackFilterActive = catalog.waybackFilterActive;
		this.waybackFilterLoading = catalog.waybackFilterLoading;
		this.waybackFilterError = catalog.waybackFilterError;
		this.waybackFilterSummary = catalog.waybackFilterSummary;
		this.filterWaybackByView = catalog.filterWaybackByView;
		this.clearWaybackFilter = catalog.clearWaybackFilter;

		const customWmsAndSearch = useLayerCustomWmsAndSearch({
			customMapUrl: () => this.props.customMapUrl,
			customMapStyleUrl: () => this.props.customMapStyleUrl,
			mapInstance: () => this.props.mapInstance,
			tiandituTk: () => this.props.tiandituTk,
			emitChangeLayer: (payload) => this.ctx.emit('change-layer', payload),
			emitSearchJump: (payload) => this.ctx.emit('search-jump', payload),
		});
		this.customUrlInput = customWmsAndSearch.customUrlInput;
		this.isCustomPanelCollapsed.value = Boolean(String(this.props.customMapUrl || '').trim());
		watch(
			() => this.props.selectedLayer,
			(next) => {
				if (next === 'custom' && !String(this.props.customMapUrl || '').trim()) {
					this.isCustomPanelCollapsed.value = false;
				}
			},
		);
		watch(
			() => this.props.customLoadSuccessSeq,
			(seq) => {
				if (seq > 0) {
					this.isCustomPanelCollapsed.value = true;
				}
			},
		);
		this.customStyleUrlInput = customWmsAndSearch.customStyleUrlInput;
		this.ogcServiceType = customWmsAndSearch.ogcServiceType;
		this.ogcStyles = customWmsAndSearch.ogcStyles;
		this.ogcVersion = customWmsAndSearch.ogcVersion;
		this.ogcCrs = customWmsAndSearch.ogcCrs;
		this.ogcInfoFormat = customWmsAndSearch.ogcInfoFormat;
		this.ogcMatrixSet = customWmsAndSearch.ogcMatrixSet;
		this.ogcFormat = customWmsAndSearch.ogcFormat;
		this.ogcStyle = customWmsAndSearch.ogcStyle;
		this.ogcYScheme = customWmsAndSearch.ogcYScheme;
		this.detectedServiceInfo = customWmsAndSearch.detectedServiceInfo;
		this.wmsLayerOptions = customWmsAndSearch.wmsLayerOptions;
		this.selectedWmsLayer = customWmsAndSearch.selectedWmsLayer;
		this.wmsLayersLoading = customWmsAndSearch.wmsLayersLoading;
		this.resetWmsLayerSelection = customWmsAndSearch.resetWmsLayerSelection;
		this.fetchWmsLayerOptions = customWmsAndSearch.fetchWmsLayerOptions;
		this.submitCustomUrl = customWmsAndSearch.submitCustomUrl;
		this.onWmsLayerChange = customWmsAndSearch.onWmsLayerChange;
		this.getCurrentMapBound = customWmsAndSearch.getCurrentMapBound;
		this.fetchLocationResults = customWmsAndSearch.fetchLocationResults;
		this.handleSearchJump = customWmsAndSearch.handleSearchJump;

		this.init();
	}

	//#region props 透传
	get mapInstance() {
		return this.props.mapInstance;
	}
	get layerList() {
		return this.props.layerList;
	}
	get activeGraticule() {
		return this.props.activeGraticule;
	}
	get basemapCircuitOpen() {
		return this.props.basemapCircuitOpen;
	}
	get selectedLayer() {
		return this.props.selectedLayer;
	}
	get customMapUrl() {
		return this.props.customMapUrl;
	}
	get tiandituTk() {
		return this.props.tiandituTk;
	}
	get isDomestic() {
		return this.props.isDomestic;
	}
	get services() {
		return this.props.services;
	}
	get engine() {
		return this.props.engine;
	}
	get cesiumOverlays() {
		return this.props.cesiumOverlays;
	}
	//#endregion

	/** 默认搜索服务：国内默认高德（POI 与中文匹配更佳），海外默认国际 Nominatim */
	public defaultSearchService = computed(() => (this.props.isDomestic ? 'amap' : 'nominatim'));

	/** 检索服务选项：外部传入优先，否则按国内外给默认推荐顺序 */
	public serviceOptions = computed(() => {
		if (Array.isArray(this.props.services) && this.props.services.length) return this.props.services;
		const t = this.t;
		const amap = {
			value: 'amap',
			shortLabel: t('search.providerShort.amap'),
			label: t('search.providers.amap'),
			desc: t('search.providerDesc.amap'),
		};
		const tianditu = {
			value: 'tianditu',
			shortLabel: t('search.providerShort.tianditu'),
			label: t('search.providers.tianditu'),
			desc: t('search.providerDesc.tianditu'),
		};
		const nominatim = {
			value: 'nominatim',
			shortLabel: t('search.providerShort.nominatim'),
			label: t('search.providers.nominatim'),
			desc: t('search.providerDesc.nominatim'),
		};
		if (this.props.isDomestic) {
			return [
				{ ...amap, label: t('search.providersRecommended.amap') },
				tianditu,
				nominatim,
			];
		}
		return [
			{ ...nominatim, label: t('search.providersRecommended.nominatim') },
			{ ...amap, desc: t('search.providerDesc.amapOverseas') },
			tianditu,
		];
	});

	private init() {
		useDismissable({ active: this.showLayerContextMenu, outside: false, onDismiss: () => this.closeLayerContextMenu() });
		watch(this.showLayerManager, async (visible) => {
			if (!visible) {
				this.unbindAnchorListeners();
				this.draggingIndex.value = -1;
				this.closeLayerSearch();
				this.closeLayerContextMenu();
				return;
			}
			await nextTick();
			if (!this.showLayerManager.value || this.isUnmounted) return;
			this.updateLayerManagerAnchor();
			this.bindAnchorListeners();
		});

		onMounted(() => {
			window.addEventListener('pointerdown', this.handleGlobalPointerDown);
			this.isTouchDevice.value =
				'ontouchstart' in window || navigator.maxTouchPoints > 0 || (navigator as any).msMaxTouchPoints > 0;
		});

		onBeforeUnmount(() => {
			this.isUnmounted = true;
			this.unbindAnchorListeners();
			this.clearLongPressTimer();
			this.cancelPendingExpand();
			this.cancelUrlSubmenuClose();
			window.removeEventListener('pointerdown', this.handleGlobalPointerDown);
		});
	}

	/** 高清渲染开关切换 */
	public onToggleHD = () => {
		toggleTileHDRendering();
	};

	public toggleSelectDropdown = (_event?: Event) => {
		this.isSelectDropdownOpen.value = !this.isSelectDropdownOpen.value;
	};

	public selectOption = (option: any) => {
		this.ctx.emit('change-layer', { layerId: option.value ?? option.id, source: 'dropdown' });
		this.isSelectDropdownOpen.value = false;
	};

	public toggleCustomPanelCollapse = () => {
		this.isCustomPanelCollapsed.value = !this.isCustomPanelCollapsed.value;
	};

	public selectHistoricalSnapshot = (snapshot: any) => {
		const tileUrl = String(snapshot?.tile_url_template || snapshot?.xyz_url || '').trim();
		if (!tileUrl) return;
		this.isSelectDropdownOpen.value = false;
		this.ctx.emit('change-layer', {
			layerId: 'custom',
			source: 'custom-url',
			customUrl: tileUrl,
		});
	};

	public activateCustomBasemap = () => {
		this.isCustomPanelCollapsed.value = false;
		this.ctx.emit('change-layer', { layerId: 'custom', source: 'dropdown' });
		this.isSelectDropdownOpen.value = false;
		void nextTick(() => {
			const input = document.querySelector<HTMLInputElement>('.custom-url-input');
			input?.focus();
			input?.scrollIntoView({ block: 'nearest' });
		});
	};

	public selectCatalogEntry = (entry: any) => {
		if (entry?.customUrl) {
			this.selectHistoricalSnapshot({
				id: entry.id,
				date: entry.label,
				name: entry.description,
				tile_url_template: entry.customUrl,
				xyz_url: entry.customUrl,
			});
			return;
		}
		this.selectOption(entry);
	};

	public onCesiumOverlayToggle = (event: Event, overlayId: string) => {
		const target = event.target as HTMLInputElement;
		this.emit('cesium-overlay-toggle', { overlayId, value: target.checked });
	};
}
