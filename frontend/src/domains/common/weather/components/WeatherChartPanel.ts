/**
 * 功能名称：天气看板主面板（WeatherChartPanel）实例层
 * 日    期：2026/11/14
 * 说    明：组合 useWeatherCharts 与 useWeatherData，编排实况卡片、温度趋势图、风向仪表盘与预报表格。
 *          V3.7.26：adcode 手动输入改为「地图交互式取点」，查询区收敛为「地图选点 + 城市名」两段。
 */
import {
	computed,
	defineComponent,
	onBeforeUnmount,
	onMounted,
	ref,
	watchEffect,
	type ComputedRef,
	type ExtractPropTypes,
	type PropType,
	type SetupContext,
} from 'vue';
import { CloudSun, Crosshair, MapPin, RefreshCw, X } from '@lucide/vue';
import { useWeatherStore } from '@common/weather/stores/useWeatherStore';
import { useMessage } from '@common/shell/useMessage';
import { useWeatherCharts } from '@common/weather/composables/useWeatherCharts';
import { useWeatherData } from '@common/weather/composables/useWeatherData';
import { useLocale } from '@common/app/useLocale';
import WeatherLiveCards from './WeatherLiveCards.vue';
import WeatherForecastTable from './WeatherForecastTable.vue';

type EmitsType = ['close'];
const propDefine = {
	/** 启动地图取点：resolve 时回传 WGS-84 经纬度（V3.7.26） */
	startWeatherPointPick: {
		type: Function as PropType<() => Promise<{ lng: number; lat: number }>>,
		default: null,
	},
	/** 取消进行中的取点（V3.7.26） */
	cancelWeatherPointPick: {
		type: Function as PropType<() => boolean>,
		default: null,
	},
	/** 清除地图上的取点标记（V3.7.26） */
	clearWeatherPickMarker: {
		type: Function as PropType<() => void>,
		default: null,
	},
} as const;
export type WeatherChartPanelProps = ExtractPropTypes<typeof propDefine>;

export default defineComponent({
	name: 'WeatherChartPanel',
	components: {
		CloudSun,
		Crosshair,
		MapPin,
		RefreshCw,
		X,
		WeatherLiveCards,
		WeatherForecastTable,
	},
	props: propDefine,
	emits: ['close'],
	setup(props, ctx) {
		return new Instance(props, ctx);
	},
});

export class Instance {
	public t: ReturnType<typeof useLocale>['t'];
	public weatherStore = useWeatherStore();
	private message = useMessage();

	public viewportWidth = ref(typeof window !== 'undefined' ? window.innerWidth : 1366);
	public isMobile = computed(() => this.viewportWidth.value <= 768);
	public isCompact = computed(() => this.viewportWidth.value <= 1100);

	private sharedLiveWeather = ref<any>(null);
	private sharedForecastWeather = ref<any>(null);
	private sharedCasts = ref<any[]>([]);

	public trendChartRef: ReturnType<typeof useWeatherCharts>['trendChartRef'];
	public windChartRef: ReturnType<typeof useWeatherCharts>['windChartRef'];
	private handleWindowResize: ReturnType<typeof useWeatherCharts>['handleWindowResize'];

	public cityInput: ReturnType<typeof useWeatherData>['cityInput'];
	/** 查询方式：地图取点 / 城市名解析（分段切换，V3.7.26 起不再有 adcode 手动输入） */
	public queryMode = ref<'pick' | 'city'>('pick');
	/** 是否处于「等待用户点击地图」的取点态 */
	public isPicking = ref(false);
	/** 取点完成后是否正在逆地理编码解析 adcode（由数据层维护） */
	public isResolvingLocation: ReturnType<typeof useWeatherData>['isResolvingLocation'];
	/** 今日平台 API 额度是否已耗尽（V3.7.30）：为 true 时取点入口禁用并在查询区持续说明 */
	public isQuotaBlocked: ReturnType<typeof useWeatherData>['isQuotaBlocked'];
	public isBusy: ReturnType<typeof useWeatherData>['isBusy'];
	public hasRequested: ReturnType<typeof useWeatherData>['hasRequested'];
	/**
	 * 首屏骨架判据（V3.7.25）：尚无实况数据且（正在请求 或 请求尚未发出）时为 true。
	 * 三者缺一不可 —— 只看 isBusy 会在 token 预热期间闪一帧空卡片；
	 * 只看 liveWeather 会在请求失败后永久停在骨架。
	 */
	public isInitialLoading: ComputedRef<boolean>;
	public liveWeather: ReturnType<typeof useWeatherData>['liveWeather'];
	public forecastWeather: ReturnType<typeof useWeatherData>['forecastWeather'];
	public baseApiMeta: ReturnType<typeof useWeatherData>['baseApiMeta'];
	public forecastApiMeta: ReturnType<typeof useWeatherData>['forecastApiMeta'];
	public casts: ReturnType<typeof useWeatherData>['casts'];
	public weatherIcon: ReturnType<typeof useWeatherData>['weatherIcon'];
	public liveCityLabel: ReturnType<typeof useWeatherData>['liveCityLabel'];
	public liveWeatherText: ReturnType<typeof useWeatherData>['liveWeatherText'];
	public liveTemperatureText: ReturnType<typeof useWeatherData>['liveTemperatureText'];
	public liveHumidityText: ReturnType<typeof useWeatherData>['liveHumidityText'];
	public liveWindDirectionText: ReturnType<typeof useWeatherData>['liveWindDirectionText'];
	public liveWindPowerText: ReturnType<typeof useWeatherData>['liveWindPowerText'];
	public liveReportTimeText: ReturnType<typeof useWeatherData>['liveReportTimeText'];
	public baseRawJson: ReturnType<typeof useWeatherData>['baseRawJson'];
	public forecastRawJson: ReturnType<typeof useWeatherData>['forecastRawJson'];
	public rainFocus: ReturnType<typeof useWeatherData>['rainFocus'];
	public resolveCityAndQuery: ReturnType<typeof useWeatherData>['resolveCityAndQuery'];
	public refreshWeather: ReturnType<typeof useWeatherData>['refreshWeather'];

	private startWeatherPointPick: WeatherChartPanelProps['startWeatherPointPick'];
	private cancelWeatherPointPick: WeatherChartPanelProps['cancelWeatherPointPick'];
	private clearWeatherPickMarker: WeatherChartPanelProps['clearWeatherPickMarker'];
	/** 取点 Promise 的取消标记：组件卸载后不再处理结果 */
	private pickDisposed = false;

	constructor(
		props: WeatherChartPanelProps,
		_ctx: SetupContext<EmitsType>,
	) {
		const { t } = useLocale();
		this.t = t;
		this.startWeatherPointPick = props.startWeatherPointPick;
		this.cancelWeatherPointPick = props.cancelWeatherPointPick;
		this.clearWeatherPickMarker = props.clearWeatherPickMarker;

		const charts = useWeatherCharts({
			liveWeather: this.sharedLiveWeather,
			forecastWeather: this.sharedForecastWeather,
			casts: this.sharedCasts,
			viewportWidth: this.viewportWidth,
			isMobile: this.isMobile,
			isCompact: this.isCompact,
		});
		this.trendChartRef = charts.trendChartRef;
		this.windChartRef = charts.windChartRef;
		this.handleWindowResize = charts.handleWindowResize;

		const weatherData = useWeatherData({
			ensureChartInstances: charts.ensureChartInstances,
			showChartsLoading: charts.showChartsLoading,
			hideChartsLoading: charts.hideChartsLoading,
			resizeCharts: charts.resizeCharts,
			renderTrendChart: charts.renderTrendChart,
			renderWindChart: charts.renderWindChart,
		});

		this.cityInput = weatherData.cityInput;
		this.isBusy = weatherData.isBusy;
		this.hasRequested = weatherData.hasRequested;
		this.isResolvingLocation = weatherData.isResolvingLocation;
		this.isQuotaBlocked = weatherData.isQuotaBlocked;
		this.liveWeather = weatherData.liveWeather;
		this.forecastWeather = weatherData.forecastWeather;
		this.baseApiMeta = weatherData.baseApiMeta;
		this.forecastApiMeta = weatherData.forecastApiMeta;
		this.casts = weatherData.casts;
		this.weatherIcon = weatherData.weatherIcon;
		this.liveCityLabel = weatherData.liveCityLabel;
		this.liveWeatherText = weatherData.liveWeatherText;
		this.liveTemperatureText = weatherData.liveTemperatureText;
		this.liveHumidityText = weatherData.liveHumidityText;
		this.liveWindDirectionText = weatherData.liveWindDirectionText;
		this.liveWindPowerText = weatherData.liveWindPowerText;
		this.liveReportTimeText = weatherData.liveReportTimeText;
		this.baseRawJson = weatherData.baseRawJson;
		this.forecastRawJson = weatherData.forecastRawJson;
		this.rainFocus = weatherData.rainFocus;
		this.resolveCityAndQuery = weatherData.resolveCityAndQuery;
		this.refreshWeather = weatherData.refreshWeather;

		this.isInitialLoading = computed(
			() => !this.liveWeather.value && (this.isBusy.value || !this.hasRequested.value),
		);

		this.init();
	}

	private init() {
		watchEffect(() => {
			this.sharedLiveWeather.value = this.liveWeather.value;
			this.sharedForecastWeather.value = this.forecastWeather.value;
			this.sharedCasts.value = this.casts.value;
		});

		onMounted(() => {
			if (typeof window === 'undefined') return;
			window.addEventListener('resize', this.handleWindowResize, { passive: true });
		});

		onBeforeUnmount(() => {
			this.pickDisposed = true;
			// 面板卸载时必须退出取点态，否则地图会一直停在「等待点击」且点击被天气通道吞掉
			this.cancelWeatherPointPick?.();
			this.clearWeatherPickMarker?.();
			if (typeof window === 'undefined') return;
			window.removeEventListener('resize', this.handleWindowResize);
		});
	}

	/**
	 * 进入地图取点态：等待用户在地图上点击一次，拿到经纬度后写入 weatherStore，
	 * 由 useWeatherData 既有 watch 完成「逆地理编码 → adcode → 天气双请求」。
	 * 必须是箭头函数属性（原因：模板经 `setup()` 返回值取值，而 Vue 的 setupState 代理只识别
	 * **自有属性**（`hasOwn`），原型方法在模板里会取到 undefined，按钮点了没反应）。
	 * @returns {Promise<void>} 无返回值
	 */
	public startMapPick = async (): Promise<void> => {
		if (this.isPicking.value) return;

		// V3.7.30 节流兜底：模板已用 :disabled 拦住，但入口仍需自守 ——
		// ① 解析在途时再次取点会并发发 regeo（abort 省不了配额，请求到后端即已扣费）；
		// ② 配额耗尽后继续取点只是白扣额度，当日不可恢复。
		if (this.isResolvingLocation.value) return;
		if (this.isQuotaBlocked.value) {
			this.message.warning(this.t('weather.quotaExhausted'), { duration: 8000 });
			return;
		}

		if (typeof this.startWeatherPointPick !== 'function') {
			this.message.warning(this.t('weather.pickUnavailable'));
			return;
		}

		this.isPicking.value = true;
		try {
			const point = await this.startWeatherPointPick();
			if (this.pickDisposed) return;
			// 交由 useWeatherData 既有 watch(mapPointTrigger.timestamp) 消费
			this.weatherStore.setMapPointTrigger({
				lon: point.lng,
				lat: point.lat,
				source: 'weather-map-pick',
			});
		} catch {
			if (this.pickDisposed) return;
			// 取消 / 被其他选点通道抢占 / 3D 下不支持：仅提示不可用类错误，静默处理主动取消
			if (this.isPicking.value) {
				this.message.warning(this.t('weather.pickUnavailable'));
			}
		} finally {
			this.isPicking.value = false;
		}
	};

	/**
	 * 取消进行中的地图取点。
	 * @returns {void}
	 */
	public cancelMapPick = (): void => {
		if (!this.isPicking.value) return;
		this.isPicking.value = false;
		this.cancelWeatherPointPick?.();
	};
}
