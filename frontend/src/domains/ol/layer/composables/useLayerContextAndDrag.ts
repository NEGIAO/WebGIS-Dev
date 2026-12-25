import { ref, type Ref } from 'vue';
import { useDragSort, resolveDropIndexByPointer } from '@common/composables/useDragSort';
import { useAnchoredMenu } from '@common/composables/useAnchoredMenu';
import { useLongPress } from '@common/composables/useLongPress';
import { clampToRange } from './useLayerManagerAnchor';

export interface LayerContextAndDragDeps {
	panelMargin: number;
	menuWidth: number;
	submenuWidth: number;
	menuEstimatedHeight: number;
	getLayerList: () => any[];
	getOverlayContainerRect: () => DOMRect | null;
	isTouchDevice: Ref<boolean>;
	layerSearchQuery: Ref<string>;
	isSelectDropdownOpen: Ref<boolean>;
	emitUpdateOrder: (payload: any) => void;
	emitLayerContextAction: (payload: any) => void;
}

export function useLayerContextAndDrag(deps: LayerContextAndDragDeps) {
	const showLayerContextMenu = ref(false);
	const showUrlSubmenu = ref(false);
	const contextMenuLayer = ref<any>(null);
	const layerOpacityMap = ref(new Map<string, number>());
	const layerListRef = ref<HTMLElement | null>(null);

	// ── 拖拽排序（状态机在 common/composables/useDragSort） ──
	const dragSort = useDragSort();
	const draggingIndex = dragSort.dragIndex;
	const touchDragActive = dragSort.touchActive;
	const touchDragIndex = dragSort.dragIndex;
	const touchDropIndex = dragSort.dropIndex;

	// ── 右键菜单视口定位（几何换算在 common/composables/useAnchoredMenu） ──
	const anchoredMenu = useAnchoredMenu({
		getContainerRect: () => deps.getOverlayContainerRect(),
		menuWidth: deps.menuWidth,
		submenuWidth: deps.submenuWidth,
	});
	const layerContextMenuStyle = anchoredMenu.menuStyle;
	const layerContextSubmenuStyle = anchoredMenu.submenuStyle;

	/** URL 子菜单延迟关闭定时器（指针跨越父项与子菜单的间隙时需要） */
	let urlSubmenuCloseTimer: ReturnType<typeof setTimeout> | null = null;

	const openUrlSubmenu = () => {
		if (urlSubmenuCloseTimer) {
			clearTimeout(urlSubmenuCloseTimer);
			urlSubmenuCloseTimer = null;
		}
		showUrlSubmenu.value = true;
	};

	const scheduleUrlSubmenuClose = () => {
		if (urlSubmenuCloseTimer) clearTimeout(urlSubmenuCloseTimer);
		urlSubmenuCloseTimer = setTimeout(() => {
			urlSubmenuCloseTimer = null;
			showUrlSubmenu.value = false;
		}, 220);
	};

	const cancelUrlSubmenuClose = () => {
		if (urlSubmenuCloseTimer) {
			clearTimeout(urlSubmenuCloseTimer);
			urlSubmenuCloseTimer = null;
		}
	};

	const closeLayerContextMenu = () => {
		cancelUrlSubmenuClose();
		showLayerContextMenu.value = false;
		showUrlSubmenu.value = false;
		contextMenuLayer.value = null;
	};

	const onLayerContextMenu = (layer: any, index: number, event: any) => {
		if (!layer?.id || !event) return;

		const containerRect = deps.getOverlayContainerRect();
		const fallbackWidth = typeof window !== 'undefined' ? window.innerWidth : 0;
		const fallbackHeight = typeof window !== 'undefined' ? window.innerHeight : 0;
		const originLeft = containerRect?.left ?? 0;
		const originTop = containerRect?.top ?? 0;
		const containerWidth = containerRect?.width ?? fallbackWidth;
		const containerHeight = containerRect?.height ?? fallbackHeight;
		const maxLeft = containerWidth - deps.menuWidth - deps.panelMargin;
		const maxTop = containerHeight - deps.menuEstimatedHeight - deps.panelMargin;

		anchoredMenu.place(
			Math.round(clampToRange(event.clientY - originTop, deps.panelMargin, maxTop)),
			Math.round(clampToRange(event.clientX - originLeft, deps.panelMargin, maxLeft))
		);

		contextMenuLayer.value = {
			id: String(layer.id),
			name: String(layer.name || layer.id),
			index: Number(index),
		};
		cancelUrlSubmenuClose();
		showUrlSubmenu.value = false;
		showLayerContextMenu.value = true;
	};

	// ── 触摸长按（识别逻辑在 common/composables/useLongPress） ──
	const longPressLayer = ref<any>(null);
	let longPressIndex = -1;
	const longPress = useLongPress({
		duration: 500,
		driftTolerance: 10,
		onTrigger: ({ x, y }) => {
			onLayerContextMenu(longPressLayer.value, longPressIndex, {
				clientX: x,
				clientY: y,
				preventDefault: () => {},
			});
		},
	});

	const triggerLayerContextAction = (action: string) => {
		const layer = contextMenuLayer.value;
		if (!layer?.id) return;
		deps.emitLayerContextAction({
			action,
			layerId: layer.id,
			layerName: layer.name,
			layerIndex: layer.index,
		});
		closeLayerContextMenu();
	};

	/** 更新图层透明度（0–1，由滑块百分比换算） */
	const updateLayerOpacity = (event: Event) => {
		const opacity = Number((event.target as HTMLInputElement).value) / 100;
		const layer = contextMenuLayer.value;
		if (!layer?.id) return;
		layerOpacityMap.value.set(layer.id, opacity);
		deps.emitUpdateOrder({ type: 'opacity', layerId: layer.id, opacity });
	};

	const moveContextLayerToTop = () => {
		const index = Number(contextMenuLayer.value?.index);
		if (!Number.isInteger(index)) return;
		if (index <= 0) {
			closeLayerContextMenu();
			return;
		}
		deps.emitUpdateOrder({ type: 'reorder', dragIndex: index, dropIndex: 0 });
		closeLayerContextMenu();
	};

	const moveContextLayerToBottom = () => {
		const index = Number(contextMenuLayer.value?.index);
		const lastIndex = (deps.getLayerList()?.length ?? 0) - 1;
		if (!Number.isInteger(index) || lastIndex < 0) return;
		if (index >= lastIndex) {
			closeLayerContextMenu();
			return;
		}
		deps.emitUpdateOrder({ type: 'reorder', dragIndex: index, dropIndex: lastIndex });
		closeLayerContextMenu();
	};

	const handleGlobalPointerDown = (event: any) => {
		const target = event?.target;
		// 处理自定义底图选择器的外部点击
		if (deps.isSelectDropdownOpen.value && target instanceof Element && !target.closest('.custom-select-container')) {
			deps.isSelectDropdownOpen.value = false;
		}
		if (!showLayerContextMenu.value) return;
		if (target instanceof Element && target.closest('.layer-context-menu')) return;
		closeLayerContextMenu();
	};

	/** 切换图层显隐 */
	const updateLayerVisibility = (layer: any) => {
		deps.emitUpdateOrder({ type: 'visibility', layerId: layer.id, visible: !layer.visible });
	};

	// ── 桌面拖拽排序 ──
	const onDragStart = (evt: DragEvent, index: number) => {
		// 移动端或检索中禁用拖动（检索时列表有隐藏项，索引不可见）
		if (deps.isTouchDevice.value || deps.layerSearchQuery.value.trim()) {
			evt.preventDefault();
			return;
		}
		dragSort.begin(index);
		if (evt.dataTransfer) evt.dataTransfer.effectAllowed = 'move';
	};

	const onDragEnd = () => {
		dragSort.reset();
	};

	const onDrop = (evt: DragEvent, dropIndex: number) => {
		if (deps.isTouchDevice.value || deps.layerSearchQuery.value.trim()) {
			evt.preventDefault();
			return;
		}
		if (dragSort.dragIndex.value < 0) return;
		const dragIndex = dragSort.dragIndex.value;
		dragSort.reset();
		deps.emitUpdateOrder({ type: 'reorder', dragIndex, dropIndex });
	};

	// ── 触摸长按与手柄拖拽 ──
	const clearLongPressTimer = () => {
		longPress.cancel();
	};

	const resetTouchDrag = () => {
		dragSort.reset();
	};

	const onLayerTouchStart = (layer: any, index: number, event: TouchEvent) => {
		if (!deps.isTouchDevice.value || deps.layerSearchQuery.value.trim()) return;

		const touches = event.touches;
		if (touches.length !== 1) {
			longPress.cancel();
			resetTouchDrag();
			return;
		}

		// 手柄发起式拖拽：与长按菜单互斥，进拖拽就不起长按计时
		const fromHandle = !!(event.target as Element)?.closest?.('.drag-handle');
		if (fromHandle) {
			longPress.cancel();
			longPress.startPoint.value = { x: touches[0].clientX, y: touches[0].clientY };
			dragSort.begin(index, { touch: true });
			return;
		}

		resetTouchDrag();
		// 长按待弹菜单的目标：回调里读取，避免把 layer/index 塞进 composable
		longPressLayer.value = layer;
		longPressIndex = index;
		longPress.begin(event);
	};

	const onLayerTouchMove = (event: TouchEvent) => {
		if (!deps.isTouchDevice.value) return;

		// 拖拽中：只锁本次手势的滚动，不影响平时列表滚动
		if (dragSort.touchActive.value) {
			if (event.cancelable) event.preventDefault();
			const touches = event.touches;
			if (!touches || touches.length !== 1) {
				resetTouchDrag();
				return;
			}
			const items = (layerListRef.value as any)?.querySelectorAll?.('.layer-item');
			dragSort.over(resolveDropIndexByPointer(items, touches[0].clientY));
			return;
		}

		// 非拖拽：交给长按做漂移判定（超阈值自动取消）
		longPress.move(event);
	};

	const onLayerTouchEnd = () => {
		if (dragSort.touchActive.value) {
			const result = dragSort.commit();
			clearLongPressTimer();
			if (result) {
				const { dragIndex, dropIndex } = result;
				deps.emitUpdateOrder({ type: 'reorder', dragIndex, dropIndex });
			}
			return;
		}
		clearLongPressTimer();
	};

	const onLayerTouchCancel = () => {
		resetTouchDrag();
		clearLongPressTimer();
	};

	return {
		showLayerContextMenu,
		showUrlSubmenu,
		contextMenuLayer,
		layerOpacityMap,
		layerListRef,
		draggingIndex,
		touchDragActive,
		touchDragIndex,
		touchDropIndex,
		layerContextMenuStyle,
		layerContextSubmenuStyle,
		openUrlSubmenu,
		scheduleUrlSubmenuClose,
		cancelUrlSubmenuClose,
		closeLayerContextMenu,
		onLayerContextMenu,
		triggerLayerContextAction,
		updateLayerOpacity,
		moveContextLayerToTop,
		moveContextLayerToBottom,
		handleGlobalPointerDown,
		updateLayerVisibility,
		onDragStart,
		onDragEnd,
		onDrop,
		clearLongPressTimer,
		onLayerTouchStart,
		onLayerTouchMove,
		onLayerTouchEnd,
		onLayerTouchCancel,
	};
}
