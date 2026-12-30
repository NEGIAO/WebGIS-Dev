/**
 * 功能名称：三维范围框选器（Cesium）
 * 日    期：2026/11/13（范式化改造）；2026-12-13（V3.7.33 与二维 ExtentPicker 对齐）
 * 说    明：左键拖拽在椭球上框出经纬度范围，实时红色预览、完成后转蓝色覆盖层。
 *          拾取期间禁用相机旋转，结束/卸载时恢复，避免交互状态残留。
 *
 * 能力对齐（与二维 ExtentPicker 同形）：
 *   框选 / 当前视图 / 上传边界文件 / 从图层树取范围 四种来源，
 *   且**任何来源都会绘制选区**——用户必须看到「将要处理的范围」。
 */
import { computed, defineComponent, inject, onUnmounted, ref, watch, type ExtractPropTypes, type PropType, type Ref, type SetupContext } from 'vue';
import { BoxSelect, CircleCheck, Crosshair, Eraser, Eye, EyeOff, FolderTree, Loader2, Upload } from '@lucide/vue';
import { useLocale } from '@common/app/useLocale';
import { useMessage } from '@common/shell/useMessage';
import {
	resolveExtentFramePalette,
} from '@common/data-import/utils/extentFrameStyle';
import {
	computeAnchoredLonLatAspectExtent,
	fitCenteredLonLatAspectExtent,
} from '@common/data-import/utils/georefAspectRatio';
import {
	areCesiumExtentEntitiesAlive,
	attachExtentSelectedEntityGuard,
	attachExtentWindowPickGuards,
	cancelCesiumExtentRenderPump,
	createCesiumExtentFrame,
	createCesiumExtentPickHandler,
	disposeExtentPickHandler,
	ensureExtentRectEntity,
	flushCesiumExtentRender,
	formatCesiumExtentBox,
	isCesiumViewerAlive,
	loadExtentTocCandidates,
	lockExtentCameraControls,
	pickScreenBoxLonLat,
	readCesiumViewExtent,
	type CameraControlSnapshot,
} from './cesiumExtentFrame';
import {
	EXTENT_FILE_ACCEPT,
	ExtentFileError,
	insetExtent,
	readExtentFromFile,
	type ExtentSourceKind,
	type ExtentTocSource,
} from '@common/data-import/utils/extentFromFile';
import {
	computeExtentMetrics,
	formatExtentKm,
	trimExtentNumber,
} from '@common/data-import/utils/extentMetrics';
import {
	hasExtentSourceReader,
	readRegisteredExtentSources,
} from '@common/data-import/utils/extentSourceRegistry';
import {
	buildExtentSourcesFromMap,
	lastExtentDiagnostics,
} from '@common/data-import/utils/extentFromLayers';

// 一、Emits
type EmitsType = ['extent-change', 'extent-clear', 'extent-source', 'update:overlay-visible'];

// 二、Props
const propDefine = {
	/** 返回 Cesium Viewer 实例 */
	getViewer: { type: Function as PropType<any>, default: null },
	/** 返回 Cesium 命名空间 */
	getCesium: { type: Function as PropType<any>, default: null },
	/** 框选完成后是否保留蓝色覆盖层（默认 true） */
	showOverlay: { type: Boolean, default: true },
	/** 所属面板/步骤当前是否处于可见激活态；切为 false 时取消拾取并暂隐覆盖层（保留 bbox） */
	active: { type: Boolean, default: true },
	/** 按钮禁用状态 */
	disabled: { type: Boolean, default: false },
	/** 锁定宽高比（width / height）；null 表示自由 */
	aspectRatio: { type: Number as PropType<number | null>, default: null },
	/** 「当前视图」未锁定比例时的兜底比例（默认 1:1）；传 null 表示保留视图自身比例并内缩 92% */
	currentViewAspectRatio: { type: Number as PropType<number | null>, default: 1 },
	/** 是否显示上传入口 */
	allowFile: { type: Boolean, default: true },
	/** 是否显示「从图层取范围」入口 */
	allowToc: { type: Boolean, default: true },
	/** 图层树候选（由能访问图层树的一侧注入） */
	tocExtentSources: { type: Array as PropType<ExtentTocSource[]>, default: () => [] },
} as const;

export type CesiumExtentPickerProps = ExtractPropTypes<typeof propDefine>;

// 三、组件注册入口
export default defineComponent({
	name: 'CesiumExtentPicker',
	components: { BoxSelect, CircleCheck, Crosshair, Eraser, Eye, EyeOff, FolderTree, Loader2, Upload },
	props: propDefine,
	emits: ['extent-change', 'extent-clear', 'extent-source', 'update:overlay-visible'],
	setup(props, ctx) {
		return new Instance(props, ctx);
	},
});

// 四、组件实例
export class Instance {
	public emit!: SetupContext<EmitsType>['emit'];
	public t!: (key: string, params?: Record<string, any>) => string;

	public picking = ref(false);
	public hasExtent = ref(false);
	/** 三维覆盖层是否可见（与 bbox 数值解耦：隐藏不清空范围） */
	public overlayVisible = ref(true);
	public extentLabel = ref('');
	public sourceKind = ref<ExtentSourceKind>('draw');
	public fileBusy = ref(false);
	public dragging = ref(false);
	public tocOpen = ref(false);
	/** 当前范围（4326，响应式）：供跨度/尺寸实时预览消费 */
	public extent4326 = ref<[number, number, number, number] | null>(null);
	public fileInputRef = ref<HTMLInputElement | null>(null);
	public fileAccept = EXTENT_FILE_ACCEPT;

	private message: ReturnType<typeof useMessage>;

	// ── 范围度量（跨度 / 近似尺寸 / 比例缩略框） ──
	public extentMetrics = computed(() => computeExtentMetrics(this.extent4326.value));
	public spanText = computed(() => {
		const { valid, dxDeg, dyDeg } = this.extentMetrics.value;
		if (!valid) return '';
		return this.t('extent.spanDegree', { dx: trimExtentNumber(dxDeg), dy: trimExtentNumber(dyDeg) });
	});
	public sizeText = computed(() => {
		const { valid, widthKm, heightKm } = this.extentMetrics.value;
		if (!valid) return '';
		return this.t('extent.approxSize', { w: formatExtentKm(widthKm), h: formatExtentKm(heightKm) });
	});
	public previewStyle = computed(() => ({
		width: `${this.extentMetrics.value.previewWidthPx}px`,
		height: `${this.extentMetrics.value.previewHeightPx}px`,
	}));

	// ── 三维拾取实例（非响应式） ──
	private pickHandler: any = null;
	private activeViewer: any = null;
	private previewEntity: any = null;
	private frame = createCesiumExtentFrame();
	private dragStart: any = null;
	private dragRect: any = null;
	private lastDragBbox: number[] | null = null;
	private lastSourceLabel = '';
	private savedCameraControls: CameraControlSnapshot | null = null;
	private windowPickGuards: { detach: () => void; clearReleaseTimer: () => void } | null = null;
	private dragDepth = 0;
	private selectedEntityWatcherViewer: any = null;
	private removeSelectedEntityListener: (() => void) | null = null;

	/**
	 * app 层注入的候选读取器（函数而非列表：展开时实时调用才不陈旧）。
	 */
	private tocSourceLoader = inject<(() => Promise<ExtentTocSource[]> | ExtentTocSource[]) | null>(
		'extentTocSources',
		null
	);

	/** 三维下 TOC 图层仍挂在 OL 地图上，故复用同一个 olMap 注入自行枚举 */
	private olMapRef = inject<Ref<any> | null>('olMap', null);

	/** 展开时实时读取到的候选 */
	public tocCandidates = ref<ExtentTocSource[]>([]);
	private getOlMap(): any {
		const val = this.olMapRef?.value;
		return (val?.value ?? val ?? null) || null;
	}

	/**
	 * 是否已接线：自己枚举这条路径恒可用，故只要拿到地图就算接线。
	 *
	 * 必须是自有 computed 字段，不能是类原型 getter：class 实例作 setup 返回值时，
	 * Vue 模板只解析自有属性，原型 getter 会被判为「未定义」并让空态永远显示「未接线」。
	 */
	public tocWired = computed<boolean>(
		() => Boolean(this.tocSourceLoader) || hasExtentSourceReader() || Boolean(this.getOlMap()),
	);
	public tocLoading = ref(false);
	/** 空态诊断：把「为什么没有候选」直接显示在界面上，不依赖控制台 */
	public tocDiag = ref({ hasMap: false, mapLayers: 0, managed: 0, noExtent: 0, noBbox: 0 });

	constructor(
		private props: CesiumExtentPickerProps,
		private ctx: SetupContext<EmitsType>
	) {
		const { t } = useLocale();
		this.t = t;
		this.message = useMessage();
		this.emit = this.ctx.emit;

		watch(
			() => this.props.active,
			(nextActive) => {
				const viewer = this.props.getViewer?.();
				const Cesium = this.props.getCesium?.();
				if (!nextActive && this.picking.value) {
					this.finishPick(viewer ?? this.activeViewer, Cesium, false);
					if (this.extent4326.value && this.props.showOverlay && this.overlayVisible.value && this.isViewerReady(viewer)) {
						this.rebuildCommittedVisuals(viewer, Cesium, this.extent4326.value);
					}
				}
				this.syncOverlayVisibility(viewer);
			},
		);

		watch(
			() => this.props.showOverlay,
			() => this.syncOverlayVisibility(),
		);

		watch(
			() => this.props.aspectRatio,
			(nextRatio) => {
				if (!this.hasExtent.value || !this.extent4326.value) return;
				if (!nextRatio || !Number.isFinite(nextRatio) || nextRatio <= 0) return;
				this.refitExtent4326(this.extent4326.value);
			},
		);

		onUnmounted(() => {
			const viewer = this.props.getViewer?.();
			const Cesium = this.props.getCesium?.();
			const previousActiveViewer = this.activeViewer;
			const targetViewer = viewer ?? previousActiveViewer;
			const savedControls = this.savedCameraControls;
			this.finishPick(targetViewer, Cesium, false);
			this.detachSelectedEntityGuard();
			this.removePreviewEntity(targetViewer);
			cancelCesiumExtentRenderPump(targetViewer);
			if (previousActiveViewer && previousActiveViewer !== targetViewer) {
				disposeExtentPickHandler(null, previousActiveViewer, savedControls);
				this.removePreviewEntity(previousActiveViewer);
				cancelCesiumExtentRenderPump(previousActiveViewer);
			}
			this.activeViewer = null;
		});
	}

	//#region props 透传

	get getViewer() { return this.props.getViewer; }
	get getCesium() { return this.props.getCesium; }
	get showOverlay() { return this.props.showOverlay; }
	get disabled() { return this.props.disabled; }
	get allowFile() { return this.props.allowFile; }
	get allowToc() { return this.props.allowToc; }
	public showOverlayEnabled = computed<boolean>(() => this.props.showOverlay);
	/**
	 * 候选：prop 优先，否则用展开时实时读取到的结果。
	 * 必须是自有 computed 字段且不与 prop 同名：原型 getter 不是 setupState 自有属性，
	 * 模板会回退到同名 prop（恒为空数组），实时候选永远进不了模板（同 tocWired 的坑）。
	 */
	public tocSourceItems = computed<ExtentTocSource[]>(() => {
		const fromProp = this.props.tocExtentSources || [];
		if (fromProp.length) return fromProp;
		return this.tocCandidates.value;
	});

	//#endregion

	//#region 比例约束

	private getLockedAspectRatio(): number | null {
		const ratio = this.props.aspectRatio;
		return typeof ratio === 'number' && Number.isFinite(ratio) && ratio > 0 ? ratio : null;
	}

	private getCurrentViewAspectRatio(): number | null {
		const locked = this.getLockedAspectRatio();
		if (locked) return locked;
		const fallback = this.props.currentViewAspectRatio;
		return typeof fallback === 'number' && Number.isFinite(fallback) && fallback > 0 ? fallback : null;
	}

	//#endregion

	//#region 几何换算

	/** 由两屏点算归一化 bbox；锁定比例时在 EPSG:3857 空间按起点锚点约束，对齐二维与后端 */
	private boxFromScreenPoints(viewer: any, Cesium: any, a: any, b: any): number[] | null {
		return pickScreenBoxLonLat(viewer, Cesium, a, b, this.getLockedAspectRatio(), computeAnchoredLonLatAspectExtent);
	}

	//#endregion

	//#region 预览实体

	private isViewerReady(viewer: any): boolean { return isCesiumViewerAlive(viewer); }
	private flushRender(viewer: any, frames = 10): void { flushCesiumExtentRender(viewer, frames); }

	private stylePreviewEntity(entity: any, Cesium: any, done: boolean, bbox?: number[]) {
		if (!entity) return;
		const p = resolveExtentFramePalette();
		entity.rectangle.material = Cesium.Color.fromCssColorString(done ? p.overlayFill : p.previewFill);
		const viewer = this.props.getViewer?.() ?? this.activeViewer;
		if (!this.isViewerReady(viewer)) return;
		if (!done) {
			this.frame.clear(viewer);
			if (bbox) this.frame.updatePreviewBorder(viewer, Cesium, bbox);
			return;
		}
		if (bbox) this.frame.rebuildCommittedFrame(viewer, Cesium, bbox);
	}

	private rebuildCommittedVisuals(viewer: any, Cesium: any, bbox: number[]): void {
		if (!this.isViewerReady(viewer) || !Cesium) return;
		const entity = this.ensurePreviewEntity(viewer, Cesium);
		entity.rectangle.coordinates = Cesium.Rectangle.fromDegrees(bbox[0], bbox[1], bbox[2], bbox[3]);
		this.stylePreviewEntity(entity, Cesium, true, bbox);
		this.flushRender(viewer, 10);
	}

	private detachSelectedEntityGuard(): void {
		try { this.removeSelectedEntityListener?.(); } catch { /* 视图已销毁 */ }
		this.removeSelectedEntityListener = null;
		this.selectedEntityWatcherViewer = null;
	}

	private attachSelectedEntityGuard(viewer: any): void {
		if (!this.isViewerReady(viewer) || this.selectedEntityWatcherViewer === viewer) return;
		this.detachSelectedEntityGuard();
		const remove = attachExtentSelectedEntityGuard(viewer, (e) => e === this.previewEntity || this.frame.contains(e));
		if (!remove) return;
		this.selectedEntityWatcherViewer = viewer;
		this.removeSelectedEntityListener = remove;
	}

	private ensurePreviewEntity(viewer: any, Cesium: any, useDragCallback = false) {
		this.activeViewer = viewer;
		this.attachSelectedEntityGuard(viewer);
		this.previewEntity = ensureExtentRectEntity(viewer, Cesium, this.previewEntity, () => this.dragRect, useDragCallback);
		return this.previewEntity;
	}

	private syncOverlayVisibility(viewer?: any): void {
		const targetViewer = viewer ?? this.props.getViewer?.() ?? this.activeViewer;
		const shouldShow = this.picking.value || Boolean(
			this.props.showOverlay && this.props.active && this.overlayVisible.value && this.hasExtent.value,
		);
		if (shouldShow && !this.picking.value && this.extent4326.value
			&& !areCesiumExtentEntitiesAlive(targetViewer, this.previewEntity, this.frame.entities)) {
			const Cesium = this.props.getCesium?.();
			if (this.isViewerReady(targetViewer) && Cesium) {
				this.rebuildCommittedVisuals(targetViewer, Cesium, this.extent4326.value);
			}
		}
		if (this.previewEntity) this.previewEntity.show = shouldShow;
		this.frame.setVisible(shouldShow);
		this.flushRender(targetViewer, shouldShow ? 10 : 4);
	}

	/** 仅切换三维覆盖层显隐，不修改或清空已选范围数值 */
	public setOverlayVisible = (visible: boolean): void => {
		const next = Boolean(visible);
		const viewer = this.props.getViewer?.();
		const Cesium = this.props.getCesium?.();
		if (!next && this.picking.value) {
			this.finishPick(viewer ?? this.activeViewer, Cesium, false);
		}
		const changed = this.overlayVisible.value !== next;
		this.overlayVisible.value = next;
		this.syncOverlayVisibility(viewer);
		if (changed) this.emit('update:overlay-visible', next);
	};

	public hideOverlay = (): void => this.setOverlayVisible(false);
	public revealOverlay = (): void => this.setOverlayVisible(true);
	public toggleOverlayVisible = (): void => {
		if (this.hasExtent.value) this.setOverlayVisible(!this.overlayVisible.value);
	};

	private removePreviewEntity(viewer: any) {
		const targetViewer = viewer ?? this.activeViewer;
		if (this.isViewerReady(targetViewer)) {
			this.frame.clear(targetViewer);
			if (this.previewEntity) {
				try { targetViewer.entities?.remove?.(this.previewEntity); } catch { /* 视图已销毁 */ }
			}
			this.flushRender(targetViewer, 4);
		} else {
			this.frame.clear(null);
		}
		this.previewEntity = null;
	}

	//#endregion

	//#region 拾取生命周期

	private clearWindowPickGuards(): void {
		try { this.windowPickGuards?.detach(); } catch { /* 忽略 */ }
		this.windowPickGuards = null;
	}

	private restorePreviousOverlayIfVisible(viewer: any, Cesium: any): void {
		if (this.extent4326.value && this.props.active && this.props.showOverlay && this.overlayVisible.value) {
			this.rebuildCommittedVisuals(viewer, Cesium, this.extent4326.value);
		}
	}

	private cancelPickAndRestore(viewer: any, Cesium: any): void {
		this.finishPick(viewer, Cesium, false);
		this.restorePreviousOverlayIfVisible(viewer, Cesium);
	}

	/** 结束拾取：销交互、清理窗口兜底监听、恢复相机控制（覆盖层按需保留） */
	private finishPick(viewer: any, Cesium: any, keepOverlay: boolean) {
		const targetViewer = viewer ?? this.activeViewer;
		this.clearWindowPickGuards();
		disposeExtentPickHandler(this.pickHandler, targetViewer, this.savedCameraControls);
		this.pickHandler = null;
		this.savedCameraControls = null;
		this.dragStart = null;
		this.dragRect = null;
		this.lastDragBbox = null;
		this.picking.value = false;
		if (!keepOverlay) this.removePreviewEntity(targetViewer);
		else if (this.previewEntity && Cesium) this.stylePreviewEntity(this.previewEntity, Cesium, true, this.extent4326.value ?? undefined);
	}

	private commitExtent(
		viewer: any,
		bbox: [number, number, number, number],
		source: ExtentSourceKind,
		sourceLabel = '',
		emitSource = true,
	): void {
		const wasHidden = !this.overlayVisible.value;
		this.overlayVisible.value = true;
		this.hasExtent.value = true;
		this.lastSourceLabel = sourceLabel;
		const box = formatCesiumExtentBox(bbox, 4);
		this.extentLabel.value = sourceLabel ? `${sourceLabel} · ${box}` : box;
		this.extent4326.value = [bbox[0], bbox[1], bbox[2], bbox[3]];
		this.sourceKind.value = source;
		this.syncOverlayVisibility(viewer);
		if (wasHidden) this.emit('update:overlay-visible', true);
		if (emitSource) this.emit('extent-source', source);
		this.emit('extent-change', { extent: bbox, crs: 'EPSG:4326' });
	}

	/** 比例切换时原地重算，保留 sourceLabel 且不重复派发 extent-source */
	private refitExtent4326(bbox: number[]): void {
		const viewer = this.props.getViewer?.();
		const Cesium = this.props.getCesium?.();
		const locked = this.getLockedAspectRatio();
		if (!this.isViewerReady(viewer) || !Cesium || !locked) return;
		const clamped: [number, number, number, number] = [bbox[0], Math.max(-85, bbox[1]), bbox[2], Math.min(85, bbox[3])];
		if (clamped[3] <= clamped[1] || clamped[2] <= clamped[0]) return;
		const next = fitCenteredLonLatAspectExtent(clamped, locked, 'preserve-area', 1);
		this.finishPick(viewer, Cesium, false);
		this.rebuildCommittedVisuals(viewer, Cesium, next);
		this.commitExtent(viewer, next, this.sourceKind.value, this.lastSourceLabel, false);
	}

	/** 开始拖拽框选 */
	public startPick = () => {
		const viewer = this.props.getViewer?.();
		const Cesium = this.props.getCesium?.();
		if (!this.isViewerReady(viewer) || !Cesium || !viewer.scene?.canvas) {
			this.message.warning(this.t('shell.buildings.viewEmpty'));
			return;
		}

		// 结束上一次交互，但保留既有 hasExtent/extentLabel，取消或单点时可无损恢复
		this.finishPick(viewer, Cesium, false);
		this.removePreviewEntity(viewer);
		this.activeViewer = viewer;
		this.lastDragBbox = null;
		this.dragRect = null;

		this.picking.value = true;
		this.savedCameraControls = lockExtentCameraControls(viewer);

		const finalizeBox = (bbox: number[] | null) => {
			const keep = this.props.showOverlay && !!bbox;
			this.finishPick(viewer, Cesium, false);
			if (bbox) {
				if (keep) this.rebuildCommittedVisuals(viewer, Cesium, bbox);
				this.commitExtent(viewer, bbox as [number, number, number, number], 'draw');
				return;
			}
			this.restorePreviousOverlayIfVisible(viewer, Cesium);
		};

		this.windowPickGuards = attachExtentWindowPickGuards({
			isActive: () => this.picking.value && Boolean(this.dragStart),
			onReleaseFallback: () => { if (this.picking.value) finalizeBox(this.lastDragBbox); },
			onCancel: () => { if (this.picking.value) this.cancelPickAndRestore(viewer, Cesium); },
		});

		this.pickHandler = createCesiumExtentPickHandler({
			viewer,
			Cesium,
			isPicking: () => this.picking.value,
			onDown: (pos) => { this.dragStart = pos; this.lastDragBbox = null; this.dragRect = null; },
			onMove: (endPos) => {
				if (!this.dragStart) return;
				const bbox = this.boxFromScreenPoints(viewer, Cesium, this.dragStart, endPos);
				if (!bbox) return;
				this.lastDragBbox = bbox;
				const rect = Cesium.Rectangle.fromDegrees(bbox[0], bbox[1], bbox[2], bbox[3]);
				this.dragRect = rect;
				const entity = this.ensurePreviewEntity(viewer, Cesium, true);
				if (typeof Cesium.CallbackProperty !== 'function') entity.rectangle.coordinates = rect;
				this.frame.updatePreviewBorder(viewer, Cesium, bbox);
				this.flushRender(viewer, 4);
			},
			onUp: (pos) => {
				this.windowPickGuards?.clearReleaseTimer();
				const bbox = this.dragStart ? (this.boxFromScreenPoints(viewer, Cesium, this.dragStart, pos) ?? this.lastDragBbox) : null;
				finalizeBox(bbox);
			},
			onCancel: () => this.cancelPickAndRestore(viewer, Cesium),
		});
	};

	/**
	 * 用 4326 bbox 设置范围（当前视图 / 文件 / 图层树共用）。
	 * **总是绘制选区**：用户必须看到「将要处理的范围」，否则只是改了个看不见的数字。
	 */
	public applyExtent4326 = (bbox: number[], source: ExtentSourceKind, sourceLabel = '', skipAspectRefit = false): void => {
		const viewer = this.props.getViewer?.();
		const Cesium = this.props.getCesium?.();
		if (!this.isViewerReady(viewer) || !Cesium) return;

		const [minLngRaw, minLatRaw, maxLngRaw, maxLatRaw] = Array.from(bbox || []).slice(0, 4).map(Number);
		if (![minLngRaw, minLatRaw, maxLngRaw, maxLatRaw].every(Number.isFinite)) return;
		if (maxLngRaw <= minLngRaw || maxLatRaw <= minLatRaw) return;
		// Cesium 的 Rectangle 在极点附近会退化，限制到 ±85°
		const clamped: [number, number, number, number] = [minLngRaw, Math.max(-85, minLatRaw), maxLngRaw, Math.min(85, maxLatRaw)];
		if (clamped[3] <= clamped[1]) return;

		const locked = !skipAspectRefit ? this.getLockedAspectRatio() : null;
		const [minLng, minLat, maxLng, maxLat] = locked
			? fitCenteredLonLatAspectExtent(clamped, locked, 'preserve-area', 1)
			: clamped;

		this.finishPick(viewer, Cesium, false);
		this.rebuildCommittedVisuals(viewer, Cesium, [minLng, minLat, maxLng, maxLat]);
		this.commitExtent(viewer, [minLng, minLat, maxLng, maxLat], source, sourceLabel);
	};

	/** 取当前视图范围（默认 1:1 内接，且必定绘制） */
	public getMapViewExtent = (): void => {
		const viewer = this.props.getViewer?.();
		const Cesium = this.props.getCesium?.();
		if (!this.isViewerReady(viewer) || !Cesium) {
			this.message.warning(this.t('extent.viewUnavailable'));
			return;
		}
		const next = readCesiumViewExtent(viewer, this.getCurrentViewAspectRatio(), fitCenteredLonLatAspectExtent, insetExtent, Cesium);
		if (!next) {
			this.message.warning(this.t('extent.viewUnavailable'));
			return;
		}
		this.applyExtent4326(next, 'view', '', true);
	};

	/** 清除选区 */
	public clearExtent = () => {
		const viewer = this.props.getViewer?.();
		const Cesium = this.props.getCesium?.();
		if (viewer && Cesium) this.finishPick(viewer, Cesium, false);
		this.removePreviewEntity(viewer);
		const wasHidden = !this.overlayVisible.value;
		this.overlayVisible.value = true;
		this.hasExtent.value = false;
		this.extentLabel.value = '';
		this.sourceKind.value = 'draw';
		this.dragging.value = false;
		this.extent4326.value = null;
		if (wasHidden) this.emit('update:overlay-visible', true);
		this.emit('extent-clear');
	};

	//#endregion

	//#region 文件来源

	public openFilePicker = (): void => {
		if (this.props.disabled || this.fileBusy.value) return;
		this.fileInputRef.value?.click();
	};

	public onFileInputChange = async (event: Event): Promise<void> => {
		const input = event.target as HTMLInputElement;
		const files = input.files ? Array.from(input.files) : [];
		// 清空以便重复选择同一文件仍触发 change
		input.value = '';
		if (!files.length) return;
		await this.consumeFiles(files);
	};

	private canAcceptDrop(event: DragEvent): boolean {
		if (this.props.disabled || this.fileBusy.value) return false;
		return Array.from(event.dataTransfer?.types || []).includes('Files');
	}

	public onDragEnter = (event: DragEvent): void => {
		if (!this.canAcceptDrop(event)) return;
		event.preventDefault();
		this.dragDepth += 1;
		this.dragging.value = true;
	};

	public onDragOver = (event: DragEvent): void => {
		if (!this.canAcceptDrop(event)) return;
		event.preventDefault();
		if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
	};

	public onDragLeave = (): void => {
		this.dragDepth = Math.max(0, this.dragDepth - 1);
		if (!this.dragDepth) this.dragging.value = false;
	};

	public onDrop = async (event: DragEvent): Promise<void> => {
		this.dragDepth = 0;
		this.dragging.value = false;
		if (this.props.disabled || this.fileBusy.value) return;
		const files = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : [];
		if (!files.length) return;
		event.preventDefault();
		event.stopPropagation();
		await this.consumeFiles(files);
	};

	private async consumeFiles(files: File[]): Promise<void> {
		this.fileBusy.value = true;
		try {
			const r = await readExtentFromFile(files);
			this.applyExtent4326(r.bbox, 'file', `${r.sourceLabel}（${r.featureCount} 个要素）`);
			this.message.success(this.t('extent.fileLoaded', { name: r.sourceLabel, count: r.featureCount }));
		} catch (error) {
			const detail = error instanceof ExtentFileError ? error.message : String((error as Error)?.message || error);
			this.message.error(this.t('extent.fileFailed', { detail }));
		} finally {
			this.fileBusy.value = false;
		}
	}

	//#endregion

	//#region 图层树来源

	public toggleTocMenu = async (): Promise<void> => {
		if (this.props.disabled) return;
		if (this.tocOpen.value) {
			this.tocOpen.value = false;
			return;
		}
		this.tocOpen.value = true;
		await this.reloadTocCandidates();
	};

	/** 展开时实时读取图层清单（避免缓存陈旧） */
	private async reloadTocCandidates(): Promise<void> {
		const fromProp = this.props.tocExtentSources || [];
		if (fromProp.length) {
			this.tocCandidates.value = fromProp;
			return;
		}
		this.tocLoading.value = true;
		try {
			const res = await loadExtentTocCandidates({
				fromProp,
				tocSourceLoader: this.tocSourceLoader,
				hasRegisteredReader: hasExtentSourceReader,
				readRegistered: readRegisteredExtentSources,
				buildFromMap: buildExtentSourcesFromMap,
				getDiagnostics: () => lastExtentDiagnostics,
				olMap: this.getOlMap(),
			});
			this.tocCandidates.value = res.candidates;
			if (res.diag) this.tocDiag.value = res.diag;
		} finally {
			this.tocLoading.value = false;
		}
	}

	public pickTocSource = (id: string): void => {
		this.tocOpen.value = false;
		const source = this.tocSourceItems.value.find((item) => item.id === id);
		if (!source) return;
		this.applyExtent4326(source.bbox, 'toc', source.label);
	};

	public formatTocBbox = (bbox: [number, number, number, number]): string => formatCesiumExtentBox(bbox, 3);

	//#endregion
}
