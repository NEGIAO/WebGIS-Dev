import { computed, nextTick, ref, type Ref } from 'vue';

export function clampToRange(value: number, min: number, max: number): number {
	const safeMax = Math.max(min, max);
	return Math.min(Math.max(value, min), safeMax);
}

export interface LayerManagerAnchorDeps {
	panelGap: number;
	panelMargin: number;
	layerManageButtonRef: Ref<HTMLElement | null>;
}

export function useLayerManagerAnchor(deps: LayerManagerAnchorDeps) {
	const showLayerManager = ref(false);
	const isLayerSearchOpen = ref(false);
	const layerSearchQuery = ref('');
	/** 图层搜索输入框引用（打开时自动聚焦） */
	const layerSearchInputRef = ref<HTMLInputElement | null>(null);
	const layerManagerAnchor = ref({ top: 0, left: 0, width: 0 });
	let anchorResizeObserver: ResizeObserver | null = null;

	const getLayerOverlayContainerElement = () => {
		if (typeof document === 'undefined') return null;
		return (
			(deps.layerManageButtonRef.value as any)?.closest?.('.map-container') ??
			document.getElementById('map-container')
		);
	};

	const getLayerOverlayContainerRect = () =>
		getLayerOverlayContainerElement()?.getBoundingClientRect?.() ?? null;

	const layerManagerPanelStyle = computed(() => ({
		top: `${layerManagerAnchor.value.top}px`,
		left: `${layerManagerAnchor.value.left}px`,
		// V3.7.16：宽度同步 LayerControlPanel 面板宽度——左右缘与面板精确对齐
		width: `${layerManagerAnchor.value.width}px`,
	}));

	/** 图层检索：按名称/ID 过滤，命中项之外的行仅隐藏，保留原索引供拖拽排序使用 */
	const layerMatchesSearch = (layer: any) => {
		const query = layerSearchQuery.value.trim().toLowerCase();
		if (!query) return true;
		return `${layer?.name ?? ''} ${layer?.id ?? ''}`.toLowerCase().includes(query);
	};

	const toggleLayerSearch = () => {
		isLayerSearchOpen.value = !isLayerSearchOpen.value;
		if (isLayerSearchOpen.value) {
			// V3.7.16：打开搜索即聚焦输入框，省一次点击
			void nextTick(() => layerSearchInputRef.value?.focus());
		} else {
			layerSearchQuery.value = '';
		}
	};

	const closeLayerSearch = () => {
		isLayerSearchOpen.value = false;
		layerSearchQuery.value = '';
	};

	const updateLayerManagerAnchor = () => {
		const buttonEl = deps.layerManageButtonRef.value;
		if (!buttonEl) return;
		// V3.7.16：面板与整个 LayerControlPanel（.layer-switcher）左右缘对齐——
		// 左缘贴面板左缘、宽度同步面板宽度（右缘即面板右缘）；锚定宿主从
		// 管理按钮上浮到开关器整体，失败时回退按钮自身。
		const hostEl = (buttonEl.closest('.layer-switcher') as HTMLElement | null) ?? buttonEl;
		const rect = hostEl.getBoundingClientRect();
		const containerRect = getLayerOverlayContainerRect();
		const originLeft = containerRect?.left ?? 0;
		const originTop = containerRect?.top ?? 0;
		const containerWidth = containerRect?.width ?? (typeof window !== 'undefined' ? window.innerWidth : 0);
		const width = Math.round(rect.width);
		const maxLeft = containerWidth - width - deps.panelMargin;
		layerManagerAnchor.value = {
			top: Math.round(Math.max(deps.panelMargin, rect.bottom - originTop + deps.panelGap)),
			left: Math.round(clampToRange(rect.left - originLeft, deps.panelMargin, Math.max(deps.panelMargin, maxLeft))),
			width,
		};
	};

	const toggleLayerManager = () => {
		showLayerManager.value = !showLayerManager.value;
	};

	const unbindAnchorListeners = () => {
		window.removeEventListener('resize', updateLayerManagerAnchor);
		window.removeEventListener('scroll', updateLayerManagerAnchor, true);
		anchorResizeObserver?.disconnect();
		anchorResizeObserver = null;
	};

	const bindAnchorListeners = () => {
		unbindAnchorListeners();
		window.addEventListener('resize', updateLayerManagerAnchor);
		window.addEventListener('scroll', updateLayerManagerAnchor, true);

		if (typeof ResizeObserver !== 'undefined') {
			anchorResizeObserver = new ResizeObserver(updateLayerManagerAnchor);
			const containerEl = getLayerOverlayContainerElement();
			if (containerEl) anchorResizeObserver.observe(containerEl);
		}
	};

	return {
		showLayerManager,
		isLayerSearchOpen,
		layerSearchQuery,
		layerSearchInputRef,
		layerManagerAnchor,
		layerManagerPanelStyle,
		getLayerOverlayContainerElement,
		getLayerOverlayContainerRect,
		layerMatchesSearch,
		toggleLayerSearch,
		closeLayerSearch,
		updateLayerManagerAnchor,
		toggleLayerManager,
		bindAnchorListeners,
		unbindAnchorListeners,
	};
}
