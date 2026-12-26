/**
 * 功能名称：路线规划面板（驾车 / 公交 / 步行 / 骑行）
 * 日    期：2026/12/26（V3.7.54 统一面板重构；V3.7.55 手动规划 + 数据源可选）
 * 说    明：视图层逻辑入口。数据源由用户在面板内选择（高德 / 天地图，默认高德，严格按所选源请求）；
 *          改起终点、交通方式、偏好或数据源均不自动发请求，只在点击「开始规划」时请求。
 *          方案 / 步骤列表与地图联动集中于此；解析与符号化分别落在 services / renderers。
 */
import {
	computed,
	defineComponent,
	onBeforeUnmount,
	ref,
	watch,
	type ExtractPropTypes,
	type PropType,
	type SetupContext,
} from 'vue';
import MapPointPickerCard from './MapPointPickerCard.vue';
import RouteWaypointEditor from './RouteWaypointEditor.vue';
import {
	ArrowUpDown,
	Bike,
	Bus,
	Car,
	Crosshair,
	Footprints,
	LoaderCircle,
	Pause,
	Play,
	RotateCcw,
	Route,
	SkipBack,
	SkipForward,
	Square,
	TriangleAlert,
	X,
} from '@lucide/vue';
import { locationToAddress } from '@/api';
import { showLoading, hideLoading } from '@common/ui/loading';
import { useLocale } from '@common/app/useLocale';
import { useMessage } from '@common/shell/useMessage';
import { formatDistanceMeasure } from '@common/map-view/units';
import { isRouteRequestAborted, planRoutes, RoutePlanError } from '../services/routePlanner';
import { buildPlanCardNames } from '../utils/planCardLabels';
import { useRouteStepTour } from '../composables/useRouteStepTour';
import {
	defaultRoutePreference,
	isRoutePreferenceId,
	isRouteProviderId,
	isRouteTravelMode,
	ROUTE_PREFERENCES,
	ROUTE_PROVIDERS,
	ROUTE_TRAVEL_MODES,
	supportsRoutePreference,
	isValidRouteCoord,
	polygonAreaKm2,
	MAX_AVOID_POLYGONS,
	MAX_AVOID_POLYGON_AREA_KM2,
	MAX_AVOID_POLYGON_VERTICES,
	MIN_AVOID_POLYGON_VERTICES,
	type RouteCoord,
	type RouteLeg,
	type RouteOverlaysState,
	type RoutePlan,
	type RoutePreferenceId,
	type RouteProviderId,
	type RouteStep,
	type RouteTrafficLevel,
	type RouteTravelMode,
	type WaypointItem,
} from '../model/routePlan';

const REQUEST_TIMEOUT_MS = 20000;

interface PointState {
	lng: number;
	lat: number;
}

// ── Props ──
const propDefine = {
	/** 天地图 Token（选择天地图数据源时使用） */
	token: { type: String, default: '' },
	/** 初始交通方式（URL 还原 / 入口指定） */
	initialMode: { type: String as PropType<RouteTravelMode>, default: 'drive' },
	/** 地图取点（起终点传 'start'/'end'；途经点与避让区域顶点传独立标识避免覆盖起点标记） */
	startPointPick: {
		type: Function as PropType<(type: string) => Promise<{ lng: number; lat: number } | null>>,
	},
	/** 同步途经点 / 避让区域 / 绘制草稿到地图叠加层（二维 / 三维同签名） */
	syncRouteOverlays: {
		type: Function as PropType<
			(state: RouteOverlaysState, options?: { focusCoords?: RouteCoord[] }) => void
		>,
	},
	/** 绘制一个方案（二维 / 三维同签名） */
	drawRoutePlan: { type: Function as PropType<(plan: RoutePlan) => Promise<void> | void> },
	zoomToRouteStep: {
		type: Function as PropType<(stepIndex: number, options?: Record<string, any>) => Promise<void> | void>,
	},
	previewRouteStep: { type: Function as PropType<(stepIndex: number) => Promise<void> | void> },
	clearRouteStepPreview: { type: Function as PropType<() => Promise<void> | void> },
} as const;

export type RoutePlannerPanelProps = ExtractPropTypes<typeof propDefine>;

// ── 组件注册入口 ──
export default defineComponent({
	name: 'RoutePlannerPanel',
	components: {
		MapPointPickerCard,
		RouteWaypointEditor,
		ArrowUpDown,
		Bike,
		Bus,
		Car,
		Crosshair,
		Footprints,
		LoaderCircle,
		Pause,
		Play,
		RotateCcw,
		Route,
		SkipBack,
		SkipForward,
		Square,
		TriangleAlert,
		X,
	},
	props: propDefine,
	emits: ['close'],
	setup(props, ctx) {
		return new Instance(props, ctx);
	},
});

// ── 组件实例 ──
export class Instance {
	// ── 共享状态 ──
	public mode = ref<RouteTravelMode>('drive');
	/** 当前偏好（与服务商无关；可选项随「方式 × 数据源」变化，切换时自动回落到受支持的默认值） */
	public preference = ref<RoutePreferenceId | null>(null);
	/** 高德独有能力：车辆类型（0 普通 / 1 纯电 / 2 插混） */
	public cartype = ref(0);
	/** 高德独有能力：轮渡（0 使用 / 1 不使用） */
	public ferry = ref(0);
	/** 高德独有能力：夜班车（0 否 / 1 是） */
	public nightflag = ref(0);
	/** 驾车途经点（两家驾车 API 原生支持：高德 waypoints / 天地图 mid） */
	public waypointItems = ref<WaypointItem[]>([]);
	/** 高德驾车限行号牌省份简称与号牌 */
	public province = ref('');
	public plateNumber = ref('');
	/** 高德驾车避让区域多边形列表（WGS-84）与正在绘制的顶点草稿 */
	public avoidPolygons = ref<RouteCoord[][]>([]);
	public avoidDraft = ref<RouteCoord[]>([]);
	public avoidDrawing = ref(false);
	public avoidInputText = ref('');
	public avoidHint = ref('');
	/** 高德公交出发日期 `YYYY-MM-DD` 与出发时间 `HH:MM`（留空不传） */
	public transitDate = ref('');
	public transitTime = ref('');
	/** 用户选择的数据源（默认高德） */
	public selectedProvider = ref<RouteProviderId>('amap');
	public pickMode = ref<'' | 'start' | 'end'>('');
	public startPoint = ref<PointState | undefined>(undefined);
	public endPoint = ref<PointState | undefined>(undefined);
	public startAddress = ref('');
	public endAddress = ref('');
	public planning = ref(false);
	public errorMsg = ref('');
	public fallbackNotice = ref('');
	/** 当前结果（或当前尝试）的服务商，用于头栏徽标 */
	public provider = ref<RouteProviderId>('amap');
	/** 参数在上次成功规划后被修改过（保留旧结果但提示用户点击开始规划） */
	public resultStale = ref(false);
	/** 最近一次「开始规划」是否失败（决定是否展示换源重试按钮） */
	public lastPlanFailed = ref(false);

	// ── 结果状态 ──
	public plans = ref<RoutePlan[]>([]);
	public selectedPlanIndex = ref(-1);
	public activeStepIndex = ref(-1);
	public stepsSectionEl = ref<HTMLElement | null>(null);

	private tour!: ReturnType<typeof useRouteStepTour>;
	public tourStatus!: ReturnType<typeof useRouteStepTour>['status'];
	public tourSpeed!: ReturnType<typeof useRouteStepTour>['speed'];
	public tourIsPlaying!: ReturnType<typeof useRouteStepTour>['isPlaying'];
	public tourIsPaused!: ReturnType<typeof useRouteStepTour>['isPaused'];
	public tourIsCompleted!: ReturnType<typeof useRouteStepTour>['isCompleted'];
	public tourIsActive!: ReturnType<typeof useRouteStepTour>['isActive'];
	public tourCanPrev!: ReturnType<typeof useRouteStepTour>['canPrev'];
	public tourCanNext!: ReturnType<typeof useRouteStepTour>['canNext'];
	public tourProgressPercent!: ReturnType<typeof useRouteStepTour>['progressPercent'];

	public t!: (key: string, params?: Record<string, any>) => string;
	private message = useMessage();
	private requestController: AbortController | null = null;
	private requestTimeoutId: ReturnType<typeof setTimeout> | null = null;
	private requestSeq = 0;
	private avoidDrawSeq = 0;
	private endpointPickSeq = 0;
	private readonly loadingOwner = 'route-planner';

	constructor(
		private props: RoutePlannerPanelProps,
		_ctx: SetupContext<['close']>
	) {
		const { t } = useLocale();
		this.t = t;

		// 初始交通方式依赖 props，必须在参数属性赋值后设置
		this.mode.value = isRouteTravelMode(this.props.initialMode) ? this.props.initialMode : 'drive';
		this.preference.value = defaultRoutePreference(this.mode.value, this.selectedProvider.value);

		watch(
			() => this.props.initialMode,
			(next) => {
				if (isRouteTravelMode(next)) this.setMode(next);
			}
		);

		onBeforeUnmount(() => {
			this.avoidDrawSeq += 1;
			this.endpointPickSeq += 1;
			this.avoidDrawing.value = false;
			this.tour.dispose();
			this.cancelInFlightRequest();
			this.props.syncRouteOverlays?.({
				start: null,
				end: null,
				waypoints: [],
				avoidPolygons: [],
				avoidDraft: [],
			});
		});

		this.tour = useRouteStepTour({
			getSteps: () => this.selectedPlan.value?.steps || [],
			onEnterStep: async (stepIndex, ctx) => {
				this.activeStepIndex.value = stepIndex;
				const el = this.stepsSectionEl.value?.querySelector?.(
					`[data-step-index="${stepIndex}"]`,
				) as HTMLElement | null | undefined;
				el?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
				if (!ctx.hasGeometry || !this.props.zoomToRouteStep) return;
				const step = (this.selectedPlan.value?.steps || []).find((s) => s.index === stepIndex);
				const legKind = step?.kind || this.selectedPlan.value?.mode || 'drive';
				try {
					await this.props.zoomToRouteStep(
						stepIndex,
						ctx.isTour
							? { tour: true, duration: ctx.flyDurationMs, dwellMs: ctx.dwellMs, legKind }
							: undefined,
					);
				} catch (error: any) {
					// 播放模式下个别步骤定位失败不打断整条演示；手动点击仍提示用户
					if (!ctx.isTour) this.notifyError(this.renderErrorText(error));
				}
			},
			onPause: (stepIndex) => {
				if (stepIndex >= 0) void this.props.zoomToRouteStep?.(stepIndex, { pauseCursor: true });
			},
			onStop: () => {
				this.activeStepIndex.value = -1;
				void this.props.zoomToRouteStep?.(-1, { clear: true });
				this.props.clearRouteStepPreview?.();
			},
		});
		this.tourStatus = this.tour.status;
		this.tourSpeed = this.tour.speed;
		this.tourIsPlaying = this.tour.isPlaying;
		this.tourIsPaused = this.tour.isPaused;
		this.tourIsCompleted = this.tour.isCompleted;
		this.tourIsActive = this.tour.isActive;
		this.tourCanPrev = this.tour.canPrev;
		this.tourCanNext = this.tour.canNext;
		this.tourProgressPercent = this.tour.progressPercent;
	}

	//#region 计算属性

	public modeOptions = computed(() =>
		ROUTE_TRAVEL_MODES.map((value) => ({
			value,
			label: this.t(`routing.mode.${value}`),
		}))
	);

	public providerOptions = computed(() =>
		ROUTE_PROVIDERS.map((value) => ({
			value,
			label: this.t(`routing.provider.${value}`),
		}))
	);

	public providerBadgeText = computed(() => this.t(`routing.provider.${this.provider.value}`));

	/** 偏好选项：只列当前「方式 × 数据源」该服务商真正支持的偏好 */
	public preferenceOptions = computed(() => {
		const mode = this.mode.value;
		if (mode !== 'drive' && mode !== 'transit') return [];
		return ROUTE_PREFERENCES[mode][this.selectedProvider.value].map((value) => ({
			value,
			label: this.t(`routing.preference.${value}`),
			title: this.t(`routing.preferenceHint.${value}`),
		}));
	});

	/** 高德独有能力控件只在高德源下展示（天地图无对应参数） */
	public showAmapDriveExtras = computed(
		() => this.selectedProvider.value === 'amap' && this.mode.value === 'drive',
	);

	public showAmapTransitExtras = computed(
		() => this.selectedProvider.value === 'amap' && this.mode.value === 'transit',
	);

	/** 途经点仅两家原生支持的驾车模式展示（步行/公交/骑行两家 API 均无途经参数，不用分段拼接伪造） */
	public showWaypoints = computed(() => this.mode.value === 'drive');

	public avoidCards = computed(() =>
		this.avoidPolygons.value.map((ring, index) => ({
			index,
			label: this.t('routing.avoidItemLabel', { n: index + 1, count: ring.length }),
		}))
	);

	public cartypeOptions = computed(() => [
		{ value: 0, label: this.t('routing.cartype.fuel') },
		{ value: 1, label: this.t('routing.cartype.ev') },
		{ value: 2, label: this.t('routing.cartype.phv') },
	]);

	public ferryOptions = computed(() => [
		{ value: 0, label: this.t('routing.ferry.allow') },
		{ value: 1, label: this.t('routing.ferry.avoid') },
	]);

	public nightflagOptions = computed(() => [
		{ value: 0, label: this.t('routing.nightflag.off') },
		{ value: 1, label: this.t('routing.nightflag.on') },
	]);

	public selectedPlan = computed<RoutePlan | null>(
		() => this.plans.value[this.selectedPlanIndex.value] || null
	);

	public planButtonText = computed(() =>
		this.planning.value ? this.t('routing.planning') : this.t('routing.plan')
	);

	public showStaleHint = computed(
		() => this.resultStale.value && this.plans.value.length > 0 && !this.planning.value
	);

	public canRetryOtherProvider = computed(() => {
		if (!this.lastPlanFailed.value || this.planning.value) return false;
		// 高德骑行失败时天地图没有骑行接口，不提供无意义的换源重试
		return !(this.selectedProvider.value === 'amap' && this.mode.value === 'ride');
	});

	public retryOtherProviderLabel = computed(() => {
		const other: RouteProviderId = this.selectedProvider.value === 'amap' ? 'tianditu' : 'amap';
		return this.t('routing.retryOtherProvider', { provider: this.t(`routing.provider.${other}`) });
	});

	public planCards = computed(() => {
		const names = buildPlanCardNames(this.plans.value, this.t);
		return this.plans.value.map((plan, index) => ({
			id: plan.id,
			index,
			title: this.t('routing.planIndex', { n: index + 1 }),
			summary: names[index] || '',
			distanceText: formatDistanceMeasure(plan.distance),
			durationText: this.formatDuration(plan.duration),
			costText: this.costText(plan.mode === 'drive' ? plan.tolls : plan.cost),
		}));
	});

	public summaryItems = computed(() => {
		const plan = this.selectedPlan.value;
		if (!plan) return [];
		const items: Array<{ key: string; label: string; value: string }> = [
			{ key: 'distance', label: this.t('routing.summaryDistance'), value: formatDistanceMeasure(plan.distance) },
			{ key: 'duration', label: this.t('routing.summaryDuration'), value: this.formatDuration(plan.duration) },
		];
		if (plan.mode === 'drive') {
			const tolls = this.costText(plan.tolls);
			if (tolls) items.push({ key: 'tolls', label: this.t('routing.summaryTolls'), value: tolls });
			if (plan.trafficLights != null && plan.trafficLights > 0) {
				items.push({
					key: 'lights',
					label: this.t('routing.summaryTrafficLights'),
					value: String(plan.trafficLights),
				});
			}
		} else if (plan.mode === 'transit') {
			const fare = this.costText(plan.cost);
			if (fare) items.push({ key: 'cost', label: this.t('routing.summaryCost'), value: fare });
			const taxi = this.costText(plan.taxiCost);
			if (taxi) items.push({ key: 'taxi', label: this.t('routing.summaryTaxi'), value: taxi });
		}
		return items;
	});

	public trafficSummary = computed(() => {
		const plan = this.selectedPlan.value;
		if (!plan || !plan.traffic.length) return [];
		const totals = new Map<RouteTrafficLevel, number>();
		for (const segment of plan.traffic) {
			if (segment.level === 'unknown') continue;
			totals.set(segment.level, (totals.get(segment.level) || 0) + segment.distance);
		}
		return (['severe', 'congested', 'slow', 'smooth'] as const)
			.filter((level) => (totals.get(level) || 0) > 0)
			.map((level) => ({
				level,
				label: this.t(`routing.traffic.${level}`),
				distanceText: formatDistanceMeasure(totals.get(level) || 0),
			}));
	});

	public hasPlayableSteps = computed(() => (this.selectedPlan.value?.steps?.length || 0) > 0);

	public tourPlayLabel = computed(() => {
		if (this.tourIsPlaying.value) return this.t('routing.tour.pause');
		if (this.tourIsPaused.value) return this.t('routing.tour.resume');
		if (this.tourIsCompleted.value) return this.t('routing.tour.replay');
		return this.t('routing.tour.play');
	});

	public tourProgressText = computed(() => {
		const total = this.selectedPlan.value?.steps?.length || 0;
		if (this.tourIsCompleted.value) return this.t('routing.tour.completed');
		if (!total || this.tour.currentIndex.value < 0) return '';
		return this.t('routing.tour.progress', {
			current: this.tour.currentIndex.value + 1,
			total,
		});
	});

	public tourActiveStepText = computed(() => {
		const steps = this.selectedPlan.value?.steps || [];
		const current = steps.find((s) => s.index === this.activeStepIndex.value);
		return current ? this.stepText(current) : '';
	});

	public legGroups = computed(() => {
		const plan = this.selectedPlan.value;
		if (!plan) return [];
		return plan.legs.map((leg) => ({
			legIndex: leg.index,
			kind: leg.kind,
			title: this.legTitle(leg),
			distanceText: leg.distance > 0 ? formatDistanceMeasure(leg.distance) : '',
			durationText: leg.duration > 0 ? this.formatDuration(leg.duration) : '',
			steps: plan.steps
				.filter((step) => step.legIndex === leg.index)
				.map((step) => ({
					index: step.index,
					number: step.index + 1,
					kind: step.kind,
					text: this.stepText(step),
					distanceText: step.distance > 0 ? formatDistanceMeasure(step.distance) : '',
					durationText: step.duration > 0 ? this.formatDuration(step.duration) : '',
					approximate: step.approximate,
				})),
		}));
	});

	//#endregion

	//#region 文案与格式化

	/** 切换方式 / 数据源后保证当前偏好仍被该组合支持，否则回落到默认（步行 / 骑行无偏好） */
	private syncPreference(): void {
		const mode = this.mode.value;
		const provider = this.selectedProvider.value;
		if (mode !== 'drive' && mode !== 'transit') {
			this.preference.value = null;
			return;
		}
		if (!supportsRoutePreference(mode, provider, this.preference.value)) {
			this.preference.value = defaultRoutePreference(mode, provider);
		}
	}

	public formatDuration = (seconds: number): string => {
		const totalMinutes = Math.max(1, Math.round((Number(seconds) || 0) / 60));
		if (totalMinutes < 60) return this.t('routing.minutes', { n: totalMinutes });
		return this.t('routing.hoursMinutes', {
			h: Math.floor(totalMinutes / 60),
			m: totalMinutes % 60,
		});
	};

	private costText(value: number | null): string {
		const amount = Number(value);
		if (!Number.isFinite(amount) || amount <= 0) return '';
		return this.t('routing.yuan', { n: Math.round(amount) });
	}

	private coordText(coord: RouteCoord): string {
		return `${coord[0].toFixed(5)}, ${coord[1].toFixed(5)}`;
	}

	private legTitle(leg: RouteLeg): string {
		return String(leg.lineName || '').trim() || this.t(`routing.leg.${leg.kind}`);
	}

	private stepText(step: RouteStep): string {
		const instruction = String(step.instruction || '').trim();
		if (instruction) return instruction;
		if (step.kind === 'bus' || step.kind === 'subway') {
			return this.t('routing.rideStep', {
				from: step.fromName || this.t('routing.unknownStop'),
				to: step.toName || this.t('routing.unknownStop'),
				stops: step.stopCount,
			});
		}
		if (step.kind === 'railway') {
			return this.t('routing.railwayStep', {
				from: step.fromName || this.t('routing.unknownStop'),
				to: step.toName || this.t('routing.unknownStop'),
			});
		}
		return this.t(`routing.leg.${step.kind}`);
	}

	private planErrorText(error: any): string {
		if (error instanceof RoutePlanError) {
			const providerName = this.t(`routing.provider.${this.selectedProvider.value}`);
			const text = this.t('routing.errorProviderPlanFailed', {
				provider: providerName,
				reason: error.primaryReason,
			});
			if (this.selectedProvider.value === 'amap' && this.mode.value === 'ride') {
				return `${text}（${this.t('routing.rideAmapOnlyHint')}）`;
			}
			return text;
		}
		return String(error?.message || '').trim() || this.t('routing.errorPlanFailedGeneric');
	}

	private renderErrorText(error: any): string {
		const code = String(error?.code || '');
		if (code === 'MAP_NOT_READY') return this.t('routing.errorMapNotReady');
		if (code === 'ROUTE_PLAN_EMPTY') return this.t('routing.errorNoGeometry');
		if (code === 'ROUTE_STEP_NOT_FOUND') return this.t('routing.errorStepNotFound');
		if (code === 'ROUTE_STEP_INDEX_INVALID') return this.t('routing.errorStepInvalid');
		return String(error?.message || '').trim() || this.t('routing.errorDrawFailed');
	}

	//#endregion

	//#region 请求编排

	private cancelInFlightRequest(): void {
		if (this.requestTimeoutId !== null) {
			clearTimeout(this.requestTimeoutId);
			this.requestTimeoutId = null;
		}
		this.requestController?.abort();
		this.requestController = null;
		this.requestSeq += 1;
		this.planning.value = false;
		hideLoading(this.loadingOwner);
	}

	private beginRouteRequest(loadingText: string): {
		controller: AbortController;
		seq: number;
		isTimedOut: () => boolean;
	} {
		this.cancelInFlightRequest();
		const controller = new AbortController();
		this.requestController = controller;
		const seq = this.requestSeq;
		let timedOut = false;
		this.requestTimeoutId = setTimeout(() => {
			timedOut = true;
			controller.abort();
		}, REQUEST_TIMEOUT_MS);
		showLoading(loadingText, {
			owner: this.loadingOwner,
			cancelable: true,
			onCancel: () => this.cancelInFlightRequest(),
		});
		return {
			controller,
			seq,
			isTimedOut: () => timedOut,
		};
	}

	/** 给方案注入展示文案（托管图层名、起终点徽标、沿线标注），渲染层不硬编码文字 */
	private decoratePlan(plan: RoutePlan): RoutePlan {
		const modeLabel = this.t(`routing.mode.${plan.mode}`);
		const providerLabel = this.t(`routing.provider.${plan.provider}`);
		plan.displayName = this.t('routing.layerName', { mode: modeLabel, provider: providerLabel });
		plan.start = {
			...plan.start,
			name: this.startAddress.value || this.coordText(plan.start.coord),
			badge: this.t('routing.badgeStart'),
		};
		plan.end = {
			...plan.end,
			name: this.endAddress.value || this.coordText(plan.end.coord),
			badge: this.t('routing.badgeEnd'),
		};
		for (const leg of plan.legs) {
			const lineName = String(leg.lineName || '').trim();
			leg.displayLabel = lineName
				? this.t('routing.legLabel', {
						line: lineName,
						minutes: Math.max(1, Math.round((Number(leg.duration) || 0) / 60)),
					})
				: '';
			if (leg.waypoints?.length) {
				leg.waypoints.forEach((wp, idx) => {
					const byIndex = this.waypointItems.value[idx];
					const isSameCoord = (item: WaypointItem | undefined) =>
						Boolean(item) &&
						Math.hypot(item!.coord[0] - wp.coord[0], item!.coord[1] - wp.coord[1]) < 1e-6;
					const match = isSameCoord(byIndex)
						? byIndex
						: this.waypointItems.value.find(isSameCoord);
					wp.name =
						(match?.address || '').trim() ||
						this.t('routing.waypointItemBadge', { n: idx + 1 });
				});
			}
		}
		return plan;
	}

	private buildOverlaysState(): RouteOverlaysState {
		const hidePlannedMarkers = !this.resultStale.value && this.plans.value.length > 0;
		const startCoord: RouteCoord | null = this.startPoint.value
			? [this.startPoint.value.lng, this.startPoint.value.lat]
			: null;
		const endCoord: RouteCoord | null = this.endPoint.value
			? [this.endPoint.value.lng, this.endPoint.value.lat]
			: null;
		const start =
			!hidePlannedMarkers && startCoord && isValidRouteCoord(startCoord)
				? {
						coord: startCoord,
						badge: this.t('routing.badgeStart'),
						name: String(this.startAddress.value || '').trim() || this.coordText(startCoord),
					}
				: null;
		const end =
			!hidePlannedMarkers && endCoord && isValidRouteCoord(endCoord)
				? {
						coord: endCoord,
						badge: this.t('routing.badgeEnd'),
						name: String(this.endAddress.value || '').trim() || this.coordText(endCoord),
					}
				: null;
		const waypoints =
			this.showWaypoints.value && !hidePlannedMarkers
				? this.waypointItems.value.map((item, idx) => {
						const badge = this.t('routing.waypointItemBadge', { n: idx + 1 });
						const addr = String(item.address || '').trim();
						return {
							coord: [item.coord[0], item.coord[1]] as RouteCoord,
							index: idx + 1,
							label: addr ? `${badge} · ${addr}` : badge,
						};
					})
				: [];
		const avoidPolygons = this.showAmapDriveExtras.value
			? this.avoidPolygons.value.map((ring, idx) => ({
					ring: ring.map((c) => [c[0], c[1]] as RouteCoord),
					index: idx + 1,
					label: this.t('routing.avoidOverlayLabel', { n: idx + 1 }),
				}))
			: [];
		const avoidDraft = this.showAmapDriveExtras.value
			? this.avoidDraft.value.map((c) => [c[0], c[1]] as RouteCoord)
			: [];
		return { start, end, waypoints, avoidPolygons, avoidDraft };
	}

	private syncOverlays(options?: { focusCoords?: RouteCoord[] }): void {
		this.props.syncRouteOverlays?.(this.buildOverlaysState(), options);
	}

	public focusAvoidPolygon = (index: number) => {
		const ring = this.avoidPolygons.value[index];
		if (!ring?.length) return;
		this.syncOverlays({ focusCoords: ring.map((c) => [c[0], c[1]] as RouteCoord) });
	};

	private notifyError(text: string): void {
		this.errorMsg.value = text;
		if (text) this.message.warning(text);
	}

	private drawSelectedPlan = async () => {
		const plan = this.selectedPlan.value;
		if (!plan) return;
		if (!this.props.drawRoutePlan) {
			this.notifyError(this.t('routing.errorMapNotReady'));
			return;
		}
		try {
			await this.props.drawRoutePlan(plan);
		} catch (error: any) {
			this.notifyError(this.renderErrorText(error));
		}
	};

	/** 开始规划：只在用户点击按钮（或失败后的换源重试按钮）时触发；单条在途请求，慢响应不覆盖新结果 */
	public startPlan = async () => {
		const start = this.startPoint.value;
		const end = this.endPoint.value;
		if (!start || !end) {
			this.notifyError(this.t('routing.needStartEnd'));
			return;
		}

		const prov = this.province.value.trim();
		const plate = this.plateNumber.value.trim();
		if (this.showAmapDriveExtras.value && (Boolean(prov) !== Boolean(plate))) {
			this.notifyError(this.t('routing.plateIncompleteHint'));
			this.lastPlanFailed.value = false;
			return;
		}

		this.tour.stop();
		const { controller, seq, isTimedOut } = this.beginRouteRequest(this.t('routing.planning'));
		this.planning.value = true;
		this.errorMsg.value = '';
		this.fallbackNotice.value = '';
		this.lastPlanFailed.value = false;

		try {
			const result = await planRoutes({
				mode: this.mode.value,
				start: [start.lng, start.lat],
				end: [end.lng, end.lat],
				// 面板一律传 preference；strategy 仅保留给未传 preference 的旧调用
				strategy: 0,
				preference: this.preference.value ?? undefined,
				cartype: this.cartype.value,
				ferry: this.ferry.value,
				nightflag: this.nightflag.value,
				waypoints:
					this.mode.value === 'drive' && this.waypointItems.value.length
						? this.waypointItems.value.map((item) => item.coord)
						: undefined,
				avoidPolygons:
					this.mode.value === 'drive' && this.avoidPolygons.value.length
						? this.avoidPolygons.value
						: undefined,
				province: prov || undefined,
				number: plate || undefined,
				date: this.mode.value === 'transit' ? this.transitDate.value || undefined : undefined,
				time: this.mode.value === 'transit' ? this.transitTime.value || undefined : undefined,
				provider: this.selectedProvider.value,
				signal: controller.signal,
				tiandituTk: this.props.token,
			});
			if (seq !== this.requestSeq) return;

			this.plans.value = result.plans.map((plan) => this.decoratePlan(plan));
			this.provider.value = result.provider;
			this.resultStale.value = false;
			this.fallbackNotice.value = result.fallbackReason
				? this.t('routing.fallbackNotice', { reason: result.fallbackReason })
				: '';
			this.selectedPlanIndex.value = 0;
			this.activeStepIndex.value = -1;
			await this.drawSelectedPlan();
			this.syncOverlays();
		} catch (error: any) {
			if (seq !== this.requestSeq) return;
			if (isRouteRequestAborted(error)) {
				if (isTimedOut()) this.notifyError(this.t('routing.errorTimeout'));
				return;
			}
			this.plans.value = [];
			this.selectedPlanIndex.value = -1;
			this.activeStepIndex.value = -1;
			this.provider.value = this.selectedProvider.value;
			this.resultStale.value = false;
			this.lastPlanFailed.value = true;
			this.notifyError(this.planErrorText(error));
			this.syncOverlays();
		} finally {
			if (this.requestTimeoutId !== null) {
				clearTimeout(this.requestTimeoutId);
				this.requestTimeoutId = null;
			}
			if (seq === this.requestSeq) {
				this.planning.value = false;
				this.requestController = null;
				hideLoading(this.loadingOwner);
			}
		}
	};

	/** 失败后一键换源重试（用户主动点击，不自动跨源；换源同时回落到该源支持的偏好） */
	public retryWithOtherProvider = () => {
		if (!this.canRetryOtherProvider.value) return;
		const other: RouteProviderId = this.selectedProvider.value === 'amap' ? 'tianditu' : 'amap';
		this.setProvider(other);
		void this.startPlan();
	};

	//#endregion

	//#region 交互（参数修改只标记待规划，不自动发起请求）

	private markInputsChanged(shouldSyncOverlays = true): void {
		this.tour.stop();
		this.cancelInFlightRequest();
		this.resultStale.value = true;
		this.errorMsg.value = '';
		this.lastPlanFailed.value = false;
		this.activeStepIndex.value = -1;
		this.props.clearRouteStepPreview?.();
		if (shouldSyncOverlays) this.syncOverlays();
	}

	/** 切换交通方式：保留起终点，等待用户点击「开始规划」 */
	public setMode = (next: RouteTravelMode) => {
		if (next === this.mode.value) return;
		if (next !== 'drive' && this.avoidDrawing.value) {
			this.avoidDrawSeq += 1;
			this.avoidDrawing.value = false;
		}
		this.mode.value = next;
		this.syncPreference();
		this.markInputsChanged();
	};

	public setPreference = (value: RoutePreferenceId | string) => {
		if (!isRoutePreferenceId(value) || value === this.preference.value) return;
		if (!supportsRoutePreference(this.mode.value, this.selectedProvider.value, value)) return;
		this.preference.value = value;
		this.markInputsChanged();
	};

	public setCartype = (value: number) => {
		if (value !== 0 && value !== 1 && value !== 2) return;
		if (value === this.cartype.value) return;
		this.cartype.value = value;
		this.markInputsChanged();
	};

	public setFerry = (value: number) => {
		if (value !== 0 && value !== 1) return;
		if (value === this.ferry.value) return;
		this.ferry.value = value;
		this.markInputsChanged();
	};

	public setNightflag = (value: number) => {
		if (value !== 0 && value !== 1) return;
		if (value === this.nightflag.value) return;
		this.nightflag.value = value;
		this.markInputsChanged();
	};

	public setProvider = (next: RouteProviderId | string) => {
		if (!isRouteProviderId(next) || next === this.selectedProvider.value) return;
		if (next !== 'amap' && this.avoidDrawing.value) {
			this.avoidDrawSeq += 1;
			this.avoidDrawing.value = false;
		}
		this.selectedProvider.value = next;
		this.provider.value = next;
		this.syncPreference();
		this.markInputsChanged();
	};

	public swapPoints = () => {
		const startPoint = this.startPoint.value;
		const endPoint = this.endPoint.value;
		const startAddress = this.startAddress.value;
		const endAddress = this.endAddress.value;
		this.startPoint.value = endPoint;
		this.endPoint.value = startPoint;
		this.startAddress.value = endAddress;
		this.endAddress.value = startAddress;
		// 起终点对调时途经点访问顺序同步反转（S→W1→W2→E 变为 E→W2→W1→S）
		if (this.waypointItems.value.length > 1) {
			this.waypointItems.value = [...this.waypointItems.value].reverse();
		}
		this.markInputsChanged();
	};

	public onWaypointsChange = (next: WaypointItem[]) => {
		this.waypointItems.value = Array.isArray(next) ? next : [];
		this.markInputsChanged();
	};

	public markExtrasChanged = () => {
		this.markInputsChanged();
	};

	public onTransitDateInput = (event: Event) => {
		const value = String((event.target as HTMLInputElement)?.value || '');
		if (value === this.transitDate.value) return;
		this.transitDate.value = value;
		this.markInputsChanged();
	};

	public onTransitTimeInput = (event: Event) => {
		const value = String((event.target as HTMLInputElement)?.value || '');
		if (value === this.transitTime.value) return;
		this.transitTime.value = value;
		this.markInputsChanged();
	};

	public clearTransitSchedule = () => {
		if (!this.transitDate.value && !this.transitTime.value) return;
		this.transitDate.value = '';
		this.transitTime.value = '';
		this.markInputsChanged();
	};

	//#region 避让区域编辑（高德驾车 avoidpolygons）

	public toggleAvoidDraw = () => {
		if (this.avoidDrawing.value) this.cancelAvoidDraw();
		else void this.startAvoidDraw();
	};

	public startAvoidDraw = async () => {
		if (!this.props.startPointPick) {
			this.errorMsg.value = this.t('routing.errorMapNotReady');
			return;
		}
		if (this.avoidPolygons.value.length >= MAX_AVOID_POLYGONS) {
			this.avoidHint.value = this.t('routing.avoidMaxReached', { n: MAX_AVOID_POLYGONS });
			return;
		}
		this.cancelAvoidDraw();
		this.avoidHint.value = '';
		this.avoidDrawing.value = true;
		this.markInputsChanged();
		const seq = ++this.avoidDrawSeq;

		while (this.avoidDrawing.value && seq === this.avoidDrawSeq) {
			try {
				// 复用地图选点通道连续取多边形顶点；'avoid-area' 标记类型不覆盖起点图标
				const point = await this.props.startPointPick('avoid-area');
				if (!this.avoidDrawing.value || seq !== this.avoidDrawSeq) return;
				if (!point) {
					this.avoidDrawing.value = false;
					return;
				}
				const lng = Number(point.lng);
				const lat = Number(point.lat);
				if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
				if (this.avoidDraft.value.length >= MAX_AVOID_POLYGON_VERTICES) {
					this.avoidDrawing.value = false;
					this.avoidHint.value = this.t('routing.avoidDraftFull', { n: MAX_AVOID_POLYGON_VERTICES });
					return;
				}
				this.avoidDraft.value = [...this.avoidDraft.value, [lng, lat]];
				this.resultStale.value = true;
				this.syncOverlays();
			} catch (err: any) {
				if (seq !== this.avoidDrawSeq) return;
				const msg = String(err?.message || '').trim();
				this.avoidDrawing.value = false;
				// 被用户切换其它取点按钮互斥取消时不弹错误
				if (!msg || /已取消|canceled|abort/i.test(msg)) return;
				this.avoidHint.value = msg || this.t('routing.mapPickFailed');
				return;
			}
		}
	};

	public cancelAvoidDraw = () => {
		this.avoidDrawSeq += 1;
		this.avoidDrawing.value = false;
		this.avoidDraft.value = [];
		this.syncOverlays();
	};

	public undoAvoidVertex = () => {
		if (!this.avoidDraft.value.length) return;
		this.avoidDraft.value = this.avoidDraft.value.slice(0, -1);
		this.resultStale.value = true;
		this.syncOverlays();
	};

	private stripClosingVertex(ring: RouteCoord[]): RouteCoord[] {
		if (ring.length > 1) {
			const first = ring[0];
			const last = ring[ring.length - 1];
			if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-9) {
				return ring.slice(0, -1);
			}
		}
		return ring;
	}

	public finishAvoidPolygon = () => {
		if (this.avoidDraft.value.length < MIN_AVOID_POLYGON_VERTICES) return;
		const ring = this.stripClosingVertex(this.avoidDraft.value);
		if (this.validateAndCheckRingCapacity([ring])) {
			this.avoidPolygons.value = [...this.avoidPolygons.value, ring.map((c) => [c[0], c[1]] as RouteCoord)];
			this.cancelAvoidDraw();
			this.avoidHint.value = '';
			this.markInputsChanged();
		}
	};

	private validateAndCheckRingCapacity(rings: RouteCoord[][]): boolean {
		if (!rings.length) {
			this.avoidHint.value = this.t('routing.avoidInvalidText');
			return false;
		}
		if (this.avoidPolygons.value.length + rings.length > MAX_AVOID_POLYGONS) {
			this.avoidHint.value = this.t('routing.avoidMaxReached', { n: MAX_AVOID_POLYGONS });
			return false;
		}
		for (const ring of rings) {
			if (
				ring.length < MIN_AVOID_POLYGON_VERTICES ||
				ring.length > MAX_AVOID_POLYGON_VERTICES ||
				!ring.every((c) => isValidRouteCoord(c))
			) {
				this.avoidHint.value = this.t('routing.avoidInvalidText');
				return false;
			}
			const area = polygonAreaKm2(ring);
			if (area > MAX_AVOID_POLYGON_AREA_KM2 + 1e-6) {
				this.avoidHint.value = this.t('routing.avoidAreaTooLarge', { area: area.toFixed(1) });
				return false;
			}
		}
		this.avoidHint.value = '';
		return true;
	}

	public addAvoidFromText = () => {
		const text = String(this.avoidInputText.value || '').trim();
		if (!text) return;
		const parsedRings: RouteCoord[][] = [];
		for (const polyChunk of text.split('|')) {
			const chunk = polyChunk.trim();
			if (!chunk) continue;
			const coords: RouteCoord[] = [];
			for (const ptText of chunk.split(';')) {
				const parts = ptText.trim().split(/[,\s]+/).filter(Boolean);
				if (parts.length < 2) {
					this.avoidHint.value = this.t('routing.avoidInvalidText');
					return;
				}
				const lng = Number(parts[0]);
				const lat = Number(parts[1]);
				if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
					this.avoidHint.value = this.t('routing.avoidInvalidText');
					return;
				}
				coords.push([lng, lat]);
			}
			parsedRings.push(this.stripClosingVertex(coords));
		}
		if (!this.validateAndCheckRingCapacity(parsedRings)) return;
		this.avoidPolygons.value = [
			...this.avoidPolygons.value,
			...parsedRings.map((ring) => ring.map((c) => [c[0], c[1]] as RouteCoord)),
		];
		this.avoidInputText.value = '';
		this.markInputsChanged(false);
		this.syncOverlays({ focusCoords: parsedRings[0].map((c) => [c[0], c[1]] as RouteCoord) });
	};

	public removeAvoidPolygon = (index: number) => {
		if (index < 0 || index >= this.avoidPolygons.value.length) return;
		this.avoidPolygons.value = this.avoidPolygons.value.filter((_ring, i) => i !== index);
		this.markInputsChanged();
	};

	//#endregion

	public selectPlan = (index: number) => {
		if (index === this.selectedPlanIndex.value) return;
		this.tour.stop();
		this.selectedPlanIndex.value = index;
		this.activeStepIndex.value = -1;
		void this.drawSelectedPlan();
	};

	public toggleStepTour = () => {
		this.tour.togglePlay();
	};

	public stopStepTour = () => {
		this.tour.stop();
	};

	public stepTourPrev = () => {
		this.tour.stepPrev();
	};

	public stepTourNext = () => {
		this.tour.stepNext();
	};

	public cycleTourSpeed = () => {
		this.tour.cycleSpeed();
	};

	public selectStep = async (stepIndex: number) => {
		await this.tour.jumpTo(stepIndex);
	};

	public previewStep = (stepIndex: number) => {
		if (this.tourIsPlaying.value) return;
		this.props.previewRouteStep?.(stepIndex);
	};

	public clearStepPreview = () => {
		this.props.clearRouteStepPreview?.();
	};

	//#endregion

	//#region 地图取点与结果回填

	public enablePick = async (type: 'start' | 'end') => {
		if (!this.props.startPointPick) {
			this.errorMsg.value = this.t('routing.errorMapNotReady');
			return;
		}
		if (this.avoidDrawing.value) {
			this.avoidDrawSeq += 1;
			this.avoidDrawing.value = false;
			this.avoidDraft.value = [];
		}

		const seq = ++this.endpointPickSeq;
		this.pickMode.value = type;
		this.errorMsg.value = '';

		try {
			const point = await this.props.startPointPick(type);
			if (seq !== this.endpointPickSeq || !point) return;

			const lng = Number(point.lng);
			const lat = Number(point.lat);
			if (!Number.isFinite(lng) || !Number.isFinite(lat)) throw new Error(this.t('routing.invalidMapCoord'));

			if (type === 'start') {
				this.startPoint.value = { lng, lat };
				this.startAddress.value = '';
			} else {
				this.endPoint.value = { lng, lat };
				this.endAddress.value = '';
			}
			this.markInputsChanged();

			try {
				const reverse: any = await locationToAddress(lng, lat, 'base');
				const label = String(reverse?.formattedAddress || '').trim();
				const current = type === 'start' ? this.startPoint.value : this.endPoint.value;
				if (seq !== this.endpointPickSeq || !current || current.lng !== lng || current.lat !== lat) return;
				if (type === 'start') this.startAddress.value = label;
				else this.endAddress.value = label;
				this.syncOverlays();
			} catch {
				const current = type === 'start' ? this.startPoint.value : this.endPoint.value;
				if (seq !== this.endpointPickSeq || !current || current.lng !== lng || current.lat !== lat) return;
				if (type === 'start') this.startAddress.value = '';
				else this.endAddress.value = '';
				this.syncOverlays();
			}
		} catch (err: any) {
			if (seq !== this.endpointPickSeq) return;
			const msg = String(err?.message || '').trim();
			// 用户切换其它取点按钮互斥取消时不写入错误提示
			if (!msg || /已取消|canceled|abort/i.test(msg)) return;
			this.errorMsg.value = msg || this.t('routing.mapPickFailed');
		} finally {
			if (seq === this.endpointPickSeq) this.pickMode.value = '';
		}
	};

	public onSelectStartResult = (result: { lng: number; lat: number; address: string }) => {
		this.startPoint.value = { lng: result.lng, lat: result.lat };
		this.startAddress.value = result.address || '';
		this.markInputsChanged();
	};

	public onSelectEndResult = (result: { lng: number; lat: number; address: string }) => {
		this.endPoint.value = { lng: result.lng, lat: result.lat };
		this.endAddress.value = result.address || '';
		this.markInputsChanged();
	};

	//#endregion
}
