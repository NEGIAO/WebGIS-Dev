import ThemedSelect from '@common/ui/ThemedSelect.vue';
/**
 * 功能名称：Cesium 工具面板
 * 日    期：2026/11/13（范式化改造）
 * 说    明：视图层逻辑入口。页签与折叠态持久化、WMS 图层枚举、模块/动作图标映射、
 *          叠加层与数据导入事件派发。
 */
import { computed, defineComponent, nextTick, onBeforeUnmount, onMounted, ref, watch, type ComputedRef, type ExtractPropTypes, type PropType, type Ref, type SetupContext } from 'vue';
import { registerPanelPort } from '@common/url-state/panelPort';
import { usePanelUrlStore } from '@common/url-state/stores/usePanelUrlStore';
import {
	Box,
	Building,
	Check,
	ChevronDown,
	ChevronRight,
	Cloud,
	Crosshair,
	Download,
	Droplets,
	Eye,
	FastForward,
	FileArchive,
	FileDown,
	FileUp,
	Flag,
	FolderOpen,
	Globe,
	Home,
	Layers,
	Link as LinkIcon,
	LocateFixed,
	Maximize2,
	Minimize2,
	MapPin,
	Mountain,
	Navigation,
	Pause,
	PenLine,
	PersonStanding,
	Plane,
	Play,
	Rewind,
	RotateCcw,
	Route,
	ScanEye,
	Search as SearchIcon,
	Send,
	SlidersHorizontal,
	Square,
	Sun,
	Trash2,
	Upload,
	Waves,
	Wind,
	X,
} from '@lucide/vue';
import LilGuiControls from './LilGuiControls.vue';
import { useLocale } from '@common/app/useLocale';
import { looksLikeWmsSourceUrl, ensureWmsServiceInfo } from '@common/basemap/wmsService';
import { useBasemapCatalogUi } from '@common/basemap/ui/useBasemapCatalogUi';
import { useWaybackCatalog } from '@common/basemap/useWaybackCatalog';
import { useAnchoredPosition } from '@common/composables/ui/useAnchoredPosition';
import { useDismissable } from '@common/composables/ui/useDismissable';

// 一、Emits 类型
type EmitsType = (
	| 'update:open'
	| 'update:activeBasemap'
	| 'update:activeTerrain'
	| 'module-action'
	| 'control-change'
	| 'overlay-toggle'
	| 'custom-basemap-submit'
	| 'remote-service-submit'
	| 'data-import'
	| 'import-tileset-zip'
	| 'import-tileset-folder'
	| 'import-tileset-sample'
)[];

// 二、Props
const propDefine = {
	open: { type: Boolean, default: true },
	embedded: { type: Boolean, default: false },
	basemapOptions: { type: Array as PropType<any[]>, default: () : any => [] },
	terrainOptions: { type: Array as PropType<any[]>, default: () : any => [] },
	overlayOptions: { type: Array as PropType<any[]>, default: () : any => [] },
	activeBasemap: { type: String, default: '' },
	activeTerrain: { type: String, default: '' },
	customBasemapUrl: { type: String, default: '' },
	modules: { type: Array as PropType<any[]>, default: () : any => [] },
	storageKey: { type: String, default: 'cesium_tool_panel_ui' },
} as const;

export type CesiumToolPanelProps = ExtractPropTypes<typeof propDefine>;

/** UI 状态版本：升级后旧持久化数据不再恢复折叠态 */
const UI_STATE_VERSION = 3;

/** 数据导入接受的文件扩展名 */
const SUPPORTED_FORMATS = '.geojson,.json,.kml,.kmz,.shp,.dbf,.shx,.prj,.cpg,.glb,.gltf,.czml,.zip,.csv,.txt,.wkt';

// 三、组件注册入口
export default defineComponent({
	name: 'CesiumToolPanel',
	components: {
        ThemedSelect,
		Box,
		Building,
		Check,
		ChevronDown,
		ChevronRight,
		Eye,
		FileArchive,
		FolderOpen,
		Globe,
		Layers,
		LilGuiControls,
		LinkIcon,
		LocateFixed,
		MapPin,
		Maximize2,
		Minimize2,
		Mountain,
		Navigation,
		SearchIcon,
		Send,
		SlidersHorizontal,
		Upload,
		X,
	},
	props: propDefine,
	emits: [
		'update:open',
		'update:activeBasemap',
		'update:activeTerrain',
		'module-action',
		'control-change',
		'overlay-toggle',
		'custom-basemap-submit',
		'remote-service-submit',
		'data-import',
		'import-tileset-zip',
		'import-tileset-folder',
		'import-tileset-sample',
	],
	setup(props, ctx) {
		return new Instance(props, ctx);
	},
});

// 四、组件实例
export class Instance {
	/** 模板直接调用的 emit（对应原 <script setup> 中 defineEmits 的返回值） */
	public emit!: SetupContext<EmitsType>['emit'];
	public supportedFormats = SUPPORTED_FORMATS;

	// ── 页签与折叠态（初值依赖 localStorage 与 props，在构造函数内赋值） ──
	public activeTab = ref('scene');
	public compactMode = ref(true);
	public expandedLayerSectionIds = ref(new Set<string>());
	public expandedModuleIds = ref(new Set<string>());
	/** 官方影像服务折叠态（Cesium 原生 BaseLayerPicker 同源服务，在目录树之外单列一组） */
	public openOfficialServices = ref(false);
	/** 统一目录树（与 OL 共用 @common/basemap/ui） */
	public basemapQuery!: Ref<string>;
	public catalogTree!: ComputedRef<any[]>;
	public searchResults!: ComputedRef<any[]>;
	public isSearchActive!: ComputedRef<boolean>;
	public isCategoryOpen!: (category: string) => boolean;
	public toggleCategory!: (category: string) => void;
	/** ESRI Wayback 动态历史影像目录（按需加载，与 OL 共用） */
	private wayback!: ReturnType<typeof useWaybackCatalog>;
	public isProviderOpen!: (category: string, provider: string) => boolean;
	public toggleProvider!: (category: string, provider: string) => void;
	public categoryLabel!: (category: string) => string;
	public coordLabel!: (coord: string) => string;
	public categoryOrdinal!: (category: string) => string;
	public providerOrdinal!: (category: string, provider: string) => string;
	public providerEntryCount!: (provider: any) => number;
	public categoryEntryCount!: (category: any) => number;
	public entryTitle!: (entry: any) => string;
	public customBasemapDraft = ref('');

	// ── 样例菜单 ──
	public fileInputRef = ref<HTMLInputElement | null>(null);
	public sampleDropdownRef = ref<HTMLElement | null>(null);
	public sampleMenuRef = ref<HTMLElement | null>(null);
	public sampleMenuOpen = ref(false);
	public sampleMenuStyle = ref<Record<string, string>>({});
	public sceneSampleDropdownRef = ref<HTMLElement | null>(null);
	public sceneSampleMenuRef = ref<HTMLElement | null>(null);
	public sceneSampleMenuOpen = ref(false);
	public sceneSampleMenuStyle = ref<Record<string, string>>({});

	// ── 远程 3D 服务 ──
	public remoteServiceType = ref('ion');
	public remoteServiceUrl = ref('');

	// ── WMS 图层枚举 ──
	public wmsLayerOptions = ref<any[]>([]);
	public selectedWmsLayer = ref('');
	public wmsLayersLoading = ref(false);

	public t!: (key: string, params?: Record<string, any>) => string;

	/** 防止连续输入导致的竞态回填 */
	private wmsLayersFetchToken = 0;

	constructor(
		private props: CesiumToolPanelProps,
		private ctx: SetupContext<EmitsType>
	) {
		this.emit = this.ctx.emit;
		const { t } = useLocale();
		this.t = t;
		this.wayback = useWaybackCatalog();
		const catalogUi = useBasemapCatalogUi(() => this.wayback.dynamicEntries.value);
		this.basemapQuery = catalogUi.basemapQuery;
		this.catalogTree = catalogUi.catalogTree;
		this.searchResults = catalogUi.searchResults;
		this.isSearchActive = catalogUi.isSearchActive;
		this.isCategoryOpen = catalogUi.isCategoryOpen;
		this.toggleCategory = catalogUi.toggleCategory;
		this.isProviderOpen = catalogUi.isProviderOpen;
		this.toggleProvider = catalogUi.toggleProvider;
		this.categoryLabel = catalogUi.categoryLabel;
		this.coordLabel = catalogUi.coordLabel;
		this.categoryOrdinal = catalogUi.categoryOrdinal;
		this.providerOrdinal = catalogUi.providerOrdinal;
		this.providerEntryCount = catalogUi.providerEntryCount;
		this.categoryEntryCount = catalogUi.categoryEntryCount;
		this.entryTitle = catalogUi.entryTitle;
		// 默认展开「常用推荐」：三层目录全部收起时首屏没有任何可点条目，需额外两次点击才能选底图
		this.toggleCategory('recommended');

		const storedUiState: any = this.readStoredUiState();
		const shouldRestoreExpansionState = storedUiState.uiStateVersion === UI_STATE_VERSION;
		this.activeTab.value = storedUiState.activeTab || 'scene';
		this.compactMode.value = storedUiState.compactMode !== false;
		this.expandedLayerSectionIds.value = new Set<string>(
			shouldRestoreExpansionState ? storedUiState.expandedLayerSectionIds || [] : []
		);
		this.expandedModuleIds.value = new Set<string>(shouldRestoreExpansionState ? storedUiState.expandedModuleIds || [] : []);
		this.customBasemapDraft.value = this.props.customBasemapUrl || '';

		this.init();
	}

	//#region props 透传

	get open() {
		return this.props.open;
	}
	get embedded() {
		return this.props.embedded;
	}
	get basemapOptions() {
		return this.props.basemapOptions;
	}
	get terrainOptions() {
		return this.props.terrainOptions;
	}
	get overlayOptions() {
		return this.props.overlayOptions;
	}
	get activeBasemap() {
		return this.props.activeBasemap;
	}
	get activeTerrain() {
		return this.props.activeTerrain;
	}
	get customBasemapUrl() {
		return this.props.customBasemapUrl;
	}
	get modules() {
		return this.props.modules;
	}
	get storageKey() {
		return this.props.storageKey;
	}

	//#endregion

	//#region 派生

	public isPanelOpen = computed(() => this.props.embedded || this.props.open);
	public sceneModule = computed(() => (this.props.modules || []).find((m: any) => m.id === 'scene') || null);
	public sceneActions = computed(() => this.sceneModule.value?.actions || []);
	public featureModules = computed(() => (this.props.modules || []).filter((m: any) => m.id !== 'scene'));
	public activeModuleCount = computed(
		() => this.featureModules.value.filter((m: any) => m.statusTone === 'success' || m.statusTone === 'warning').length
	);
	public activeOverlayCount = computed(() => (this.props.overlayOptions || []).filter((o: any) => !!o.active).length);

	public panelTabs = computed(() => [
		{ id: 'scene', label: this.t('cesium.scene'), icon: Navigation },
		{ id: 'layers', label: this.t('cesium.layers'), icon: Layers },
		{ id: 'data', label: this.t('cesium.data'), icon: Upload },
		{ id: 'modules', label: this.t('cesium.modules'), icon: SlidersHorizontal },
	]);

	public activeBasemapLabel = computed(
		() => (this.props.basemapOptions || []).find((o: any) => o.value === this.props.activeBasemap)?.label || this.t('cesium.notSelected')
	);

	public activeTerrainLabel = computed(
		() => (this.props.terrainOptions || []).find((o: any) => o.value === this.props.activeTerrain)?.label || this.t('cesium.notSelected')
	);

	//#endregion

	//#region 生命周期

	private init() {
		// Menus size to their content, independently of the narrow shortcut button.
		// The shared hook clamps/flips them and tracks viewport/scroll/size changes.
		this.sampleMenuStyle = useAnchoredPosition(this.sampleDropdownRef, this.sampleMenuRef, { active: this.sampleMenuOpen }).style;
		this.sceneSampleMenuStyle = useAnchoredPosition(this.sceneSampleDropdownRef, this.sceneSampleMenuRef, { active: this.sceneSampleMenuOpen }).style;
		useDismissable({ active: this.sampleMenuOpen, ignore: () => [this.sampleDropdownRef.value, this.sampleMenuRef.value], onDismiss: () => { this.sampleMenuOpen.value = false; } });
		useDismissable({ active: this.sceneSampleMenuOpen, ignore: () => [this.sceneSampleDropdownRef.value, this.sceneSampleMenuRef.value], onDismiss: () => { this.sceneSampleMenuOpen.value = false; } });

		watch(
			() => (this.props.modules || []).map((m: any) => m.id),
			(moduleIds: string[]) => {
				if (moduleIds.includes(this.activeTab.value)) return;
				if (this.panelTabs.value.some((tab) => tab.id === this.activeTab.value)) return;
				this.activeTab.value = 'scene';
			},
			{ immediate: true }
		);

		watch([this.activeTab, this.compactMode, this.expandedLayerSectionIds, this.expandedModuleIds], this.persistUiState, {
			deep: true,
		});

		const panelUrlStore = usePanelUrlStore();
		const cesiumTabIds = new Set(['scene', 'layers', 'modules', 'data']);
		const cesiumModIds = new Set([
			'scene',
			'atmosphere',
			'cloud',
			'wind',
			'fluid',
			'shallowWater',
			'player',
			'analysis',
			'planarRoute',
			'routeFly',
		]);
		const applyCesiumClaim = (ids: string[]) => {
			const first = ids.find((id) => id.startsWith('cesium.console.'));
			if (!first) return;
			const tab = first.slice('cesium.console.'.length);
			if (cesiumTabIds.has(tab)) {
				this.activeTab.value = tab;
				this.emit('update:open', true);
			}
		};
		const applyCesiumModClaim = (ids: string[]) => {
			const next = new Set(this.expandedModuleIds.value);
			let matched = false;
			for (const id of ids) {
				if (!id.startsWith('cesium.mod.')) continue;
				const modId = id.slice('cesium.mod.'.length);
				if (cesiumModIds.has(modId)) {
					next.add(modId);
					matched = true;
				}
			}
			if (matched) {
				this.expandedModuleIds.value = next;
				this.activeTab.value = 'modules';
				this.emit('update:open', true);
			}
		};
		const unbindCesiumPort = registerPanelPort('cesium.console.', applyCesiumClaim);
		const unbindCesiumModPort = registerPanelPort('cesium.mod.', applyCesiumModClaim);
		onMounted(() => {
			const claimed = panelUrlStore.claimByPrefix('cesium.console.');
			if (claimed.length > 0) applyCesiumClaim(claimed);
			const modClaimed = panelUrlStore.claimByPrefix('cesium.mod.');
			if (modClaimed.length > 0) applyCesiumModClaim(modClaimed);
		});
		onBeforeUnmount(() => {
			unbindCesiumPort();
			unbindCesiumModPort();
		});
		watch(
			[this.isPanelOpen, this.activeTab],
			([open, tab]) => {
				if (!open) {
					panelUrlStore.clearByPrefix('cesium.');
					return;
				}
				if (cesiumTabIds.has(tab)) {
					panelUrlStore.setNodeActive(`cesium.console.${tab}`, true);
				}
			},
		);

		watch(
			() => this.props.customBasemapUrl,
			(url) => {
				if (url !== this.customBasemapDraft.value) this.customBasemapDraft.value = url || '';
			}
		);

		// WMS：输入变化即检测并枚举图层
		watch(this.customBasemapDraft, (draftUrl) => {
			const trimmed = String(draftUrl || '').trim();
			if (!trimmed || !looksLikeWmsSourceUrl(trimmed)) {
				this.resetWmsLayerSelection();
				return;
			}
			void this.fetchWmsLayerOptions(trimmed);
		});
	}

	//#endregion

	//#region 持久化

	private readStoredUiState(): any {
		if (typeof window === 'undefined') return {};
		try {
			const raw = window.localStorage.getItem(this.props.storageKey);
			return raw ? JSON.parse(raw) : {};
		} catch {
			return {};
		}
	}

	private persistUiState = () => {
		if (typeof window === 'undefined') return;
		try {
			window.localStorage.setItem(
				this.props.storageKey,
				JSON.stringify({
					uiStateVersion: UI_STATE_VERSION,
					activeTab: this.activeTab.value,
					compactMode: this.compactMode.value,
					expandedLayerSectionIds: [...this.expandedLayerSectionIds.value],
					expandedModuleIds: [...this.expandedModuleIds.value],
				})
			);
		} catch {
			// Preference storage catch
		}
	};

	//#endregion

	//#region WMS

	public resetWmsLayerSelection = () => {
		this.wmsLayersFetchToken += 1;
		this.wmsLayerOptions.value = [];
		this.selectedWmsLayer.value = '';
		this.wmsLayersLoading.value = false;
	};

	private async fetchWmsLayerOptions(url: string) {
		const token = ++this.wmsLayersFetchToken;
		this.wmsLayersLoading.value = true;
		this.wmsLayerOptions.value = [];
		this.selectedWmsLayer.value = '';

		const info: any = await ensureWmsServiceInfo(url);
		if (token !== this.wmsLayersFetchToken || !looksLikeWmsSourceUrl(this.customBasemapDraft.value)) return;

		this.wmsLayersLoading.value = false;
		if (info?.layerOptions?.length) {
			this.wmsLayerOptions.value = info.layerOptions;
			this.selectedWmsLayer.value = info.layers || info.layerOptions[0]?.name || '';
		}
	}

	/** 切换 WMS 图层下拉框后立即应用，无需再点「加载」 */
	public onWmsLayerChange = () => {
		if (this.wmsLayersLoading.value || !this.wmsLayerOptions.value.length) return;
		if (!looksLikeWmsSourceUrl(this.customBasemapDraft.value)) return;
		this.submitCustomBasemap();
	};

	//#endregion

	//#region 事件派发

	public submitRemoteService = () => {
		this.ctx.emit('remote-service-submit', { type: this.remoteServiceType.value, url: this.remoteServiceUrl.value.trim() });
	};

	public setPanelOpen = (value: boolean) => {
		this.ctx.emit('update:open', value);
	};

	/** MVT/PBF 矢量瓦片在 Cesium 侧没有 ImageryProvider，明示「仅二维」，避免点击后静默无变化 */
	public isUnsupportedCategory = (category: string) => category === 'vector';

	/**
	 * 目录条目级禁用判定（V3.7.16，V3.7.16 注释校正）：分类头禁用只覆盖「矢量瓦片」分类，
	 * 而精选底图由显式清单（definitions/category-recommended.ts）决定——被推荐的 MVT 条目
	 * category='recommended'、原分类仅保留在 tags 中，搜索结果亦绕过分类头。
	 * 统一在此拦截 MVT 与无 URL 的 custom 条目，避免点击后清空底图且无提示。
	 */
	public isCatalogEntryDisabled = (entry: any) => {
		if (!entry) return true;
		// OGC 能力贯通：优先使用定义层 engines/serviceType；旧 tags 判定保留为兼容兜底。
		if (Array.isArray(entry.engines) && entry.engines.length > 0 && !entry.engines.includes('cesium')) return true;
		if (entry.serviceType === 'mvt') return true;
		if (entry.tags?.includes('vector') || entry.category === 'vector') return true;
		if (entry.id === 'custom' && !this.customBasemapUrl) return true;
		return false;
	};

	public isLayerSectionExpanded = (sectionId: string) => this.expandedLayerSectionIds.value.has(sectionId);

	public toggleLayerSection = (sectionId: string) => {
		const next = new Set(this.expandedLayerSectionIds.value);
		if (next.has(sectionId)) next.delete(sectionId);
		else next.add(sectionId);
		this.expandedLayerSectionIds.value = next;
	};

	/** 从场景概览指标快捷跳转到对应页签，并按需自动展开指定分组 */
	public jumpToSection = (tabId: string, layerSectionId?: string) => {
		this.activeTab.value = tabId;
		if (layerSectionId) {
			const next = new Set(this.expandedLayerSectionIds.value);
			next.add(layerSectionId);
			this.expandedLayerSectionIds.value = next;
		}
	};

	public isModuleExpanded = (moduleId: string) => this.expandedModuleIds.value.has(moduleId);

	public toggleModule = (moduleId: string) => {
		const next = new Set(this.expandedModuleIds.value);
		const expanding = !next.has(moduleId);
		if (expanding) next.add(moduleId);
		else next.delete(moduleId);
		this.expandedModuleIds.value = next;
		const panelUrlStore = usePanelUrlStore();
		panelUrlStore.setNodeActive(`cesium.mod.${moduleId}`, expanding);
	};

	public selectBasemapOption = (option: any) => {
		if (option?.disabled) return;
		// 统一目录条目使用 id；旧 BASEMAP_OPTIONS 使用 value，两者都兼容
		this.ctx.emit('update:activeBasemap', option.value ?? option.id);
	};

	/** 目录条目选中态：动态 Wayback 项以当前 customUrl 比对，普通项按 id */
	public isCatalogEntryActive = (entry: any) => {
		if (entry?.dynamic === 'wayback') return !!entry.customUrl && entry.customUrl === this.customBasemapUrl;
		return entry?.id === this.activeBasemap;
	};

	/** 展开历史影像时按需加载 ESRI Wayback 动态目录（其余分类仅切换折叠态） */
	public toggleCatalogCategory = (category: string) => {
		this.toggleCategory(category);
		if (category === 'historical') void this.wayback.load();
	};

	/** WMS/WMTS/MVT/XYZ 入口：聚焦自定义 URL 输入框 */
	public activateCustomBasemap = () => {
		void nextTick(() => {
			const input = document.querySelector<HTMLInputElement>('.custom-basemap-input');
			input?.focus();
			input?.scrollIntoView({ block: 'nearest' });
		});
	};

	/** 统一目录条目：普通预设走 preset id；Wayback 动态项直接提交其 XYZ URL */
	public selectCatalogEntry = (entry: any) => {
		if (this.isCatalogEntryDisabled(entry)) return;
		if (entry?.dynamic === 'wayback' && entry.customUrl) {
			this.customBasemapDraft.value = entry.customUrl;
			this.submitCustomBasemap();
			return;
		}
		this.selectBasemapOption(entry);
	};

	public submitCustomBasemap = () => {
		this.ctx.emit('custom-basemap-submit', {
			url: this.customBasemapDraft.value,
			// WMS 时携带用户选择的图层；未选择则由加载逻辑回退默认首层
			wmsLayer: this.wmsLayerOptions.value.length ? this.selectedWmsLayer.value : undefined,
		});
	};

	public emitModuleAction = (moduleId: string, actionId: string) => {
		this.ctx.emit('module-action', { moduleId, actionId });
	};

	public emitControlChange = (moduleId: string, control: any, rawValue: any) => {
		const value = control.type === 'range' ? Number(rawValue) : rawValue;
		this.ctx.emit('control-change', { moduleId, controlId: control.id, value });
	};

	public emitOverlayToggle = (overlay: any) => {
		if (overlay.disabled) return;
		this.ctx.emit('overlay-toggle', { overlayId: overlay.value, value: !overlay.active });
	};

	/** 叠加层扩展动作必须由实际能力回调提供；无回调时不展示控件。 */
	public emitOverlayFlyTo = (overlay: any) => {
		if (typeof overlay?.flyTo === 'function') overlay.flyTo();
	};

	public updateOverlayOpacity = (overlay: any, event: any) => {
		const value = Number(event?.target?.value ?? event);
		if (!Number.isFinite(value) || typeof overlay?.setOpacity !== 'function') return;
		overlay.setOpacity(Math.max(0, Math.min(1, value)));
	};

	public handleFileSelect = (event: Event) => {
		const files = (event.target as HTMLInputElement)?.files;
		if (!files || files.length === 0) return;
		this.ctx.emit('data-import', { files: Array.from(files) });
		if (this.fileInputRef.value) this.fileInputRef.value.value = '';
	};

	//#endregion

	//#region 图标映射

	public getModuleIcon = (moduleId: string) => {
		const icons: Record<string, any> = {
			scene: Globe,
			atmosphere: Sun,
			cloud: Cloud,
			wind: Wind,
			fluid: Droplets,
			shallowWater: Waves,
			player: PersonStanding,
			analysis: ScanEye,
			planarRoute: Plane,
			routeFly: Route,
		};
		return icons[moduleId] || SlidersHorizontal;
	};

	public getActionIcon = (moduleId: string, actionId: string) => {
		const icons: Record<string, Record<string, any>> = {
			scene: { home: Home, everest: Mountain },
			wind: { load: Play, clear: Trash2 },
			fluid: { pick: Crosshair, floodSim: Waves, clear: Trash2 },
			shallowWater: { toggle: Waves },
			player: { toggle: PersonStanding, changeView: Eye, setNavTarget: Flag, clearNavTarget: X },
			planarRoute: { setTakeoffPoint: MapPin, importKmz: Upload, saveKmz: Download, clearAll: Trash2 },
			routeFly: {
				drawRoute: PenLine,
				startFly: Play,
				suspend: Pause,
				speedUp: FastForward,
				speedDown: Rewind,
				stop: Square,
				importRoute: FileUp,
				exportRoute: FileDown,
				clearAll: Trash2,
			},
		};
		return icons[moduleId]?.[actionId] || RotateCcw;
	};

	//#endregion
}
