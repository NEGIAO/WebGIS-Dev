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
import {
	ArrowUpDown,
	Bike,
	Bus,
	Car,
	Footprints,
	LoaderCircle,
	Route,
	TriangleAlert,
	X,
} from '@lucide/vue';
import { locationToAddress } from '@/api';
import { showLoading, hideLoading } from '@common/ui/loading';
import { useLocale } from '@common/app/useLocale';
import { formatDistanceMeasure } from '@common/map-view/units';
import { isRouteRequestAborted, planRoutes, RoutePlanError } from '../services/routePlanner';
import {
	isRouteProviderId,
	isRouteTravelMode,
	ROUTE_PROVIDERS,
	ROUTE_TRAVEL_MODES,
	type RouteCoord,
	type RouteLeg,
	type RoutePlan,
	type RouteProviderId,
	type RouteStep,
	type RouteTrafficLevel,
	type RouteTravelMode,
} from '../model/routePlan';

/** 偏好选项：value 与高德 strategy 一致；key 为文案键后缀（天地图侧由服务层映射） */
const STRATEGY_OPTIONS: Record<'drive' | 'transit', Array<{ value: number; key: string }>> = {
	drive: [
		{ value: 0, key: 'fast' },
		{ value: 2, key: 'shortest' },
		{ value: 4, key: 'avoidCongestion' },
	],
	transit: [
		{ value: 0, key: 'quick' },
		{ value: 2, key: 'lessTransfer' },
		{ value: 3, key: 'lessWalk' },
		{ value: 5, key: 'noSubway' },
	],
};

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
	/** 地图取点 */
	startPointPick: {
		type: Function as PropType<(type: 'start' | 'end') => Promise<{ lng: number; lat: number } | null>>,
	},
	/** 绘制一个方案（二维 / 三维同签名） */
	drawRoutePlan: { type: Function as PropType<(plan: RoutePlan) => Promise<void> | void> },
	zoomToRouteStep: { type: Function as PropType<(stepIndex: number) => Promise<void> | void> },
	previewRouteStep: { type: Function as PropType<(stepIndex: number) => Promise<void> | void> },
	clearRouteStepPreview: { type: Function as PropType<() => Promise<void> | void> },
} as const;

export type RoutePlannerPanelProps = ExtractPropTypes<typeof propDefine>;

// ── 组件注册入口 ──
export default defineComponent({
	name: 'RoutePlannerPanel',
	components: {
		MapPointPickerCard,
		ArrowUpDown,
		Bike,
		Bus,
		Car,
		Footprints,
		LoaderCircle,
		Route,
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
	public strategy = ref(0);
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

	public t!: (key: string, params?: Record<string, any>) => string;
	private requestController: AbortController | null = null;
	private requestTimeoutId: ReturnType<typeof setTimeout> | null = null;
	private requestSeq = 0;
	private readonly loadingOwner = 'route-planner';

	constructor(
		private props: RoutePlannerPanelProps,
		_ctx: SetupContext<['close']>
	) {
		const { t } = useLocale();
		this.t = t;

		// 初始交通方式依赖 props，必须在参数属性赋值后设置
		this.mode.value = isRouteTravelMode(this.props.initialMode) ? this.props.initialMode : 'drive';
		this.strategy.value = this.defaultStrategy(this.mode.value);

		watch(
			() => this.props.initialMode,
			(next) => {
				if (isRouteTravelMode(next)) this.setMode(next);
			}
		);

		onBeforeUnmount(() => {
			this.cancelInFlightRequest();
		});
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

	public strategyOptions = computed(() => {
		if (this.mode.value !== 'drive' && this.mode.value !== 'transit') return [];
		return STRATEGY_OPTIONS[this.mode.value].map((option) => ({
			value: option.value,
			label: this.t(`routing.strategy.${option.key}`),
		}));
	});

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

	public planCards = computed(() =>
		this.plans.value.map((plan, index) => ({
			id: plan.id,
			index,
			title: this.t('routing.planIndex', { n: index + 1 }),
			summary: plan.summary || this.t(`routing.leg.${plan.mode}`),
			distanceText: formatDistanceMeasure(plan.distance),
			durationText: this.formatDuration(plan.duration),
			costText: this.costText(plan.mode === 'drive' ? plan.tolls : plan.cost),
		}))
	);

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

	private defaultStrategy(mode: RouteTravelMode): number {
		return mode === 'drive' || mode === 'transit' ? STRATEGY_OPTIONS[mode][0].value : 0;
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
		}
		return plan;
	}

	private drawSelectedPlan = async () => {
		const plan = this.selectedPlan.value;
		if (!plan) return;
		if (!this.props.drawRoutePlan) {
			this.errorMsg.value = this.t('routing.errorMapNotReady');
			return;
		}
		try {
			await this.props.drawRoutePlan(plan);
		} catch (error: any) {
			this.errorMsg.value = this.renderErrorText(error);
		}
	};

	/** 开始规划：只在用户点击按钮（或失败后的换源重试按钮）时触发；单条在途请求，慢响应不覆盖新结果 */
	public startPlan = async () => {
		const start = this.startPoint.value;
		const end = this.endPoint.value;
		if (!start || !end) {
			this.errorMsg.value = this.t('routing.needStartEnd');
			return;
		}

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
				strategy: this.strategy.value,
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
		} catch (error: any) {
			if (seq !== this.requestSeq) return;
			if (isRouteRequestAborted(error)) {
				if (isTimedOut()) this.errorMsg.value = this.t('routing.errorTimeout');
				return;
			}
			this.plans.value = [];
			this.selectedPlanIndex.value = -1;
			this.activeStepIndex.value = -1;
			this.provider.value = this.selectedProvider.value;
			this.resultStale.value = false;
			this.lastPlanFailed.value = true;
			this.errorMsg.value = this.planErrorText(error);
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

	/** 失败后一键换源重试（用户主动点击，不自动跨源） */
	public retryWithOtherProvider = () => {
		if (!this.canRetryOtherProvider.value) return;
		const other: RouteProviderId = this.selectedProvider.value === 'amap' ? 'tianditu' : 'amap';
		this.selectedProvider.value = other;
		this.provider.value = other;
		void this.startPlan();
	};

	//#endregion

	//#region 交互（参数修改只标记待规划，不自动发起请求）

	private markInputsChanged(): void {
		this.cancelInFlightRequest();
		this.resultStale.value = true;
		this.errorMsg.value = '';
		this.lastPlanFailed.value = false;
		this.activeStepIndex.value = -1;
		this.props.clearRouteStepPreview?.();
	}

	/** 切换交通方式：保留起终点，等待用户点击「开始规划」 */
	public setMode = (next: RouteTravelMode) => {
		if (next === this.mode.value) return;
		this.mode.value = next;
		this.strategy.value = this.defaultStrategy(next);
		this.markInputsChanged();
	};

	public setStrategy = (value: number) => {
		if (value === this.strategy.value) return;
		this.strategy.value = value;
		this.markInputsChanged();
	};

	public setProvider = (next: RouteProviderId | string) => {
		if (!isRouteProviderId(next) || next === this.selectedProvider.value) return;
		this.selectedProvider.value = next;
		this.provider.value = next;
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
		this.markInputsChanged();
	};

	public selectPlan = (index: number) => {
		if (index === this.selectedPlanIndex.value) return;
		this.selectedPlanIndex.value = index;
		this.activeStepIndex.value = -1;
		void this.drawSelectedPlan();
	};

	public selectStep = async (stepIndex: number) => {
		this.activeStepIndex.value = stepIndex;
		if (!this.props.zoomToRouteStep) return;
		try {
			await this.props.zoomToRouteStep(stepIndex);
		} catch (error: any) {
			this.errorMsg.value = this.renderErrorText(error);
		}
	};

	public previewStep = (stepIndex: number) => {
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

		this.pickMode.value = type;
		this.errorMsg.value = '';

		try {
			const point = await this.props.startPointPick(type);
			if (!point) return;

			const lng = Number(point.lng);
			const lat = Number(point.lat);
			if (!Number.isFinite(lng) || !Number.isFinite(lat)) throw new Error(this.t('routing.invalidMapCoord'));

			if (type === 'start') this.startPoint.value = { lng, lat };
			else this.endPoint.value = { lng, lat };
			this.markInputsChanged();

			try {
				const reverse: any = await locationToAddress(lng, lat, 'base');
				const label = String(reverse?.formattedAddress || '').trim();
				if (type === 'start') this.startAddress.value = label;
				else this.endAddress.value = label;
			} catch {
				if (type === 'start') this.startAddress.value = '';
				else this.endAddress.value = '';
			}
		} catch (err: any) {
			this.errorMsg.value = err?.message || this.t('routing.mapPickFailed');
		} finally {
			this.pickMode.value = '';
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
