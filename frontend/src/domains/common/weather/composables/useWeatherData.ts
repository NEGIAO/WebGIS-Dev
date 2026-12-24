/**
 * useWeatherData.ts
 * 天气数据获取与管理 Composable
 * - 封装所有天气 API 调用（实况 + 预报双请求）
 * - 管理 adcode 查询、城市名称解析、定位上下文联动
 * - 暴露响应式状态与操作方法供 WeatherChartPanel 消费
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useMessage } from '@common/shell/useMessage';
import { translate as t } from '@common/app/useLocale';
import { apiAddressGeocode, apiReverseGeocodeWithFallback, apiWeather } from '@/api';
import { globalAbortManager } from '@common/utils/abortManager';
import {
    getGlobalUserLocationContext,
    USER_LOCATION_CONTEXT_CHANGE_EVENT,
} from '@common/map-view/services/userLocationContext';
import { getRuntimeMapTokensSync, loadRuntimeMapTokens } from '@common/services/runtimeMapTokens';
import { useWeatherStore } from '@common/weather/stores/useWeatherStore';
import {
    hasRainSignal,
    RAIN_FOCUS_ICONS,
    resolveWeatherIcon,
    formatDateLabel,
    toFixedNumber,
} from '@common/weather/utils/weatherUtils';

/**
 * 天气数据管理 Composable
 *
 * @param {Object} chartCallbacks 图表操作回调（由 useWeatherCharts 提供）
 * @param {Function} chartCallbacks.ensureChartInstances 确保图表实例已创建
 * @param {Function} chartCallbacks.showChartsLoading 显示图表 loading
 * @param {Function} chartCallbacks.hideChartsLoading 隐藏图表 loading
 * @param {Function} chartCallbacks.resizeCharts 触发图表 resize
 * @param {Function} chartCallbacks.renderTrendChart 渲染气温趋势图
 * @param {Function} chartCallbacks.renderWindChart 渲染风力图表
 * @returns {Object} 响应式状态与操作方法
 */
export function useWeatherData(chartCallbacks: any = {}) {
    const message = useMessage();
    const weatherStore = useWeatherStore();
    let TIANDITU_TK = getRuntimeMapTokensSync().tiandituTk;

    /* ------------------------------------------------------------ */
    /*  响应式状态                                                     */
    /* ------------------------------------------------------------ */

    /** adcode 输入框值 */
    const adcodeInput = ref(weatherStore.currentAdcode || '410202');
    /** 城市名称输入框值 */
    const cityInput = ref('');
    /** 是否正在加载天气数据 */
    const isBusy = ref(false);
    /**
     * 是否已发起过至少一次请求（V3.7.25）。
     * 用途：首屏骨架屏的判据。onMounted 里要先 `await hydrateRuntimeMapTokens()` 才真正
     * 发请求，这段时间 isBusy 仍为 false、liveWeather 为 null —— 只看 isBusy 会先闪一帧
     * 空卡片再切骨架。加上本标记后，「请求发起前」也归入初始加载态；
     * 请求失败时它保持 true，骨架让位给既有空态（不会永久转圈）。
     */
    const hasRequested = ref(false);
    /** 实况天气数据 */
    const liveWeather = ref<any>(null);
    /** 预报天气数据 */
    const forecastWeather = ref<any>(null);
    /** base 接口元信息 */
    const baseApiMeta = ref({ status: '--', count: '--', info: '--', infocode: '--' });
    /** all 接口元信息 */
    const forecastApiMeta = ref({ status: '--', count: '--', info: '--', infocode: '--' });
    /** base 原始返回载荷 */
    const baseRawPayload = ref<any>(null);
    /** all 原始返回载荷 */
    const forecastRawPayload = ref<any>(null);
    /**
     * 是否正在把经纬度解析为 adcode（V3.7.26）。
     * 地图取点后逆地理编码是异步的，期间既没有天气数据也没有 isBusy，
     * 面板需要独立判据才能给出「解析中」反馈。
     */
    const isResolvingLocation = ref(false);
    /**
     * 今日平台 API 额度是否已耗尽（V3.7.30）。
     *
     * 用途：配额耗尽与「上游限流」在 HTTP 层同为 429，但语义完全不同 ——
     * 前者当日不可恢复、继续重试只是白扣额度，后者稍后重试即可。
     * 用一次性 toast 告知用户会被忽略（用户往往以为是自己点错了位置），
     * 故需要本状态在查询区给出持续可见的说明，并禁用取点入口。
     *
     * 不持久化：跨会话保留会导致次日额度已恢复却仍被锁死。
     */
    const isQuotaBlocked = ref(false);

    /* ------------------------------------------------------------ */
    /*  429 分流（V3.7.30）                                           */
    /* ------------------------------------------------------------ */

    /**
     * 判定错误是否属于「今日平台额度耗尽」。
     *
     * V3.7.27 起判据变更：平台额度耗尽改用专属状态码 402（此前与上游限流同为 429，
     * 只能靠 detailCode=QUOTA_EXCEEDED 区分，易混淆）。现在：
     *   - 402 + detailCode=QUOTA_EXCEEDED → 平台额度耗尽（不可重试）
     *   - 429 → 上游限流（可重试），不再带 QUOTA_EXCEEDED
     * 兼容旧后端：仍接受 429 + QUOTA_EXCEEDED 的历史组合。
     *
     * @param {unknown} error 捕获到的错误对象
     * @returns {boolean} 是否为不可重试的平台配额耗尽
     */
    function isQuotaExhaustedError(error: unknown): boolean {
        if (typeof error !== 'object' || error === null) return false;
        const err = error as { status?: number; detailCode?: string; isQuotaExceeded?: boolean };
        const code = String(err.detailCode || '');
        if (Number(err.status) === 402) return true;
        // 兼容旧后端：429 + QUOTA_EXCEEDED 仍视为额度耗尽
        return Number(err.status) === 429 && code === 'QUOTA_EXCEEDED';
    }

    /**
     * 判定错误是否属于「上游限流」（可稍后重试）。
     * 与配额耗尽的区别：429 为上游服务限流，后端配额已扣但额度池未满，稍后重试可恢复；
     * 402 为平台额度耗尽，重试无意义。两者由状态码严格区分。
     *
     * @param {unknown} error 捕获到的错误对象
     * @returns {boolean} 是否为可重试的上游限流
     */
    function isUpstreamRateLimitedError(error: unknown): boolean {
        if (typeof error !== 'object' || error === null) return false;
        const err = error as { status?: number; isQuotaExceeded?: boolean };
        if (isQuotaExhaustedError(error)) return false;
        return Number(err.status) === 429 || err.isQuotaExceeded === true;
    }

    /**
     * 按 429 分类给出用户提示；非 429 错误不处理（交由调用方既有分支）。
     *
     * @param {unknown} error 捕获到的错误对象
     * @param {{ silent?: boolean }} [options] silent=true 时不弹 toast，仅更新状态
     * @returns {boolean} 是否为 429（已给出提示）
     */
    function notifyIfRateLimited(error: unknown, options: { silent?: boolean } = {}): boolean {
        if (isQuotaExhaustedError(error)) {
            // V3.7.27：额度耗尽已由 axios 拦截器统一弹「登录提升额度」常驻警告，
            // 此处只更新面板状态（查询区持续说明 + 禁用取点），不再叠加一条文案不同的 toast。
            isQuotaBlocked.value = true;
            return true;
        }
        if (isUpstreamRateLimitedError(error)) {
            if (!options.silent) message.warning(t('weather.upstreamRateLimited'), { duration: 6000 });
            return true;
        }
        return false;
    }

    /* ------------------------------------------------------------ */
    /*  内部状态（非响应式）                                             */
    /* ------------------------------------------------------------ */

    /** 请求序列号（防止旧请求覆盖新数据） */
    let lastWeatherRequestId = 0;
    /** 上次成功加载的 adcode（避免重复请求） */
    let lastLoadedAdcode = '';

    /* ------------------------------------------------------------ */
    /*  计算属性                                                       */
    /* ------------------------------------------------------------ */

    /** 预报 casts（最多 4 天） */
    const casts = computed(() => {
        const list = Array.isArray(forecastWeather.value?.casts)
            ? forecastWeather.value.casts
            : [];
        return list.slice(0, 4);
    });

    /** 当前天气 Emoji 图标 */
    const weatherIcon = computed(() => {
        const weatherText = String(liveWeather.value?.weather || '').trim();
        return resolveWeatherIcon(weatherText);
    });

    /** 城市显示标签（省 + 市） */
    const liveCityLabel = computed(() => {
        const province = String(
            liveWeather.value?.province ||
                forecastWeather.value?.province ||
                weatherStore.currentProvince ||
                '',
        ).trim();
        const city = String(
            liveWeather.value?.city ||
                forecastWeather.value?.city ||
                weatherStore.currentCity ||
                '',
        ).trim();
        return `${province}${city}`.trim() || t('weather.unknownCity');
    });

    /** 实况天气文本 */
    const liveWeatherText = computed(
        () =>
            String(liveWeather.value?.weather || t('weather.weatherUnknown')).trim() ||
            t('weather.weatherUnknown'),
    );

    /** 实况温度文本 */
    const liveTemperatureText = computed(() => {
        const temp = toFixedNumber(liveWeather.value?.temperature, '--');
        return temp === '--' ? '--°C' : `${temp}°C`;
    });

    /** 实况湿度文本 */
    const liveHumidityText = computed(() => {
        const humidity = toFixedNumber(liveWeather.value?.humidity, '--');
        return humidity === '--' ? '--' : `${humidity}%`;
    });

    /** 实况风向文本 */
    const liveWindDirectionText = computed(
        () => String(liveWeather.value?.windDirection || '--').trim() || '--',
    );

    /** 实况风力文本 */
    const liveWindPowerText = computed(
        () => String(liveWeather.value?.windPowerText || '--').trim() || '--',
    );

    /** 数据上报时间文本 */
    const liveReportTimeText = computed(
        () =>
            String(
                liveWeather.value?.reportTime || forecastWeather.value?.reportTime || '--',
            ).trim() || '--',
    );

    /** base 原始 JSON 字符串 */
    const baseRawJson = computed(() => JSON.stringify(baseRawPayload.value || {}, null, 2));

    /** all 原始 JSON 字符串 */
    const forecastRawJson = computed(() =>
        JSON.stringify(forecastRawPayload.value || {}, null, 2),
    );

    /** 降雨聚焦面板数据 */
    const rainFocus = computed(() => {
        const liveText = String(liveWeather.value?.weather || '').trim();
        const liveHasRain = hasRainSignal(liveText);

        const hits: any[] = [];
        casts.value.forEach((cast: any) => {
            const date = formatDateLabel(cast?.date || '');

            if (hasRainSignal(cast?.dayWeather)) {
                hits.push({
                    date,
                    period: t('weather.day'),
                    weather: String(cast?.dayWeather || '--'),
                    icon: resolveWeatherIcon(cast?.dayWeather),
                });
            }

            if (hasRainSignal(cast?.nightWeather)) {
                hits.push({
                    date,
                    period: t('weather.night'),
                    weather: String(cast?.nightWeather || '--'),
                    icon: resolveWeatherIcon(cast?.nightWeather),
                });
            }
        });

        const hasRain = liveHasRain || hits.length > 0;
        const hasAnyText =
            !!liveText ||
            casts.value.some(
                (cast: any) => String(cast?.dayWeather || cast?.nightWeather || '').trim(),
            );

        if (!hasAnyText) {
            return {
                hasRain: false,
                level: 'unknown',
                icon: RAIN_FOCUS_ICONS.unknown,
                badge: t('weather.rainPending'),
                title: t('weather.rainNoText'),
                subtitle: t('weather.rainRetry'),
                hits,
            };
        }

        if (hasRain) {
            return {
                hasRain: true,
                level: 'rain',
                icon: RAIN_FOCUS_ICONS.rain,
                badge: t('weather.rainSignal'),
                title: liveHasRain
                    ? t('weather.liveCurrent', { text: liveText })
                    : t('weather.rainForecastTitle'),
                subtitle: hits.length
                    ? t('weather.rainHitsSubtitle', { count: hits.length })
                    : t('weather.rainLiveSubtitle'),
                hits,
            };
        }

        return {
            hasRain: false,
            level: 'clear',
            icon: RAIN_FOCUS_ICONS.clear,
            badge: t('weather.noRainSignal'),
            title: t('weather.noRainTitle'),
            subtitle: t('weather.noRainSubtitle'),
            hits,
        };
    });

    /* ------------------------------------------------------------ */
    /*  图表回调代理（延迟调用，避免循环依赖）                              */
    /* ------------------------------------------------------------ */

    /** 安全调用图表回调 */
    function invokeChartCallback(name: any, ...args: any[]) {
        const fn = chartCallbacks[name];
        if (typeof fn === 'function') {
            return fn(...args);
        }
    }

    async function hydrateRuntimeMapTokens() {
        const tokens = await loadRuntimeMapTokens();
        const nextTiandituTk = String(tokens?.tiandituTk || '').trim();
        if (nextTiandituTk) {
            TIANDITU_TK = nextTiandituTk;
        }
    }

    /* ------------------------------------------------------------ */
    /*  数据加载核心方法                                                 */
    /* ------------------------------------------------------------ */

    /**
     * 根据 adcode 加载天气数据（实况 base + 预报 all 双请求）
     * @param {string} adcode 6 位行政区划编码
     * @param {Object} options
     * @param {boolean} options.force 是否强制刷新（忽略缓存）
     * @param {string} options.source 请求来源标识
     */
    async function loadWeatherByAdcode(adcode: any, options: any = {}) {
        const normalizedAdcode = String(adcode || '').trim();
        const force = !!options.force;

        if (!/^\d{6}$/.test(normalizedAdcode)) {
            message.warning(t('weather.invalidAdcode'));
            return;
        }

        // 非强制模式下，如果 adcode 未变化则跳过请求，仅刷新图表
        if (!force && normalizedAdcode === lastLoadedAdcode) {
            await nextTick();
            invokeChartCallback('resizeCharts');
            invokeChartCallback('renderTrendChart');
            invokeChartCallback('renderWindChart');
            return;
        }

        const requestId = ++lastWeatherRequestId;
        hasRequested.value = true;
        isBusy.value = true;

        try {
            await invokeChartCallback('ensureChartInstances');
            invokeChartCallback('showChartsLoading');

            // 并行请求实况与预报（AbortManager：新 adcode 自动 abort 上一次，释放连接槽位）
            const [baseResponse, allResponse] = await globalAbortManager.run('weather', (signal: any) =>
                Promise.all([
                    apiWeather(normalizedAdcode, 'base', { signal }),
                    apiWeather(normalizedAdcode, 'all', { signal }),
                ]),
            );
            const baseResult = baseResponse?.data || null;
            const allResult = allResponse?.data || null;

            // 请求竞态保护：丢弃过期请求的结果
            if (requestId !== lastWeatherRequestId) return;

            // 更新响应式状态
            liveWeather.value = baseResult?.live || null;
            forecastWeather.value = allResult?.forecast || null;
            baseApiMeta.value = {
                status: String(baseResult?.status || baseResult?.raw?.status || '--'),
                count: String(baseResult?.count || baseResult?.raw?.count || '--'),
                info: String(baseResult?.info || baseResult?.raw?.info || '--'),
                infocode: String(baseResult?.infocode || baseResult?.raw?.infocode || '--'),
            };
            forecastApiMeta.value = {
                status: String(allResult?.status || allResult?.raw?.status || '--'),
                count: String(allResult?.count || allResult?.raw?.count || '--'),
                info: String(allResult?.info || allResult?.raw?.info || '--'),
                infocode: String(allResult?.infocode || allResult?.raw?.infocode || '--'),
            };
            baseRawPayload.value = baseResult?.raw || null;
            forecastRawPayload.value = allResult?.raw || null;
            lastLoadedAdcode = normalizedAdcode;

            // 同步到全局 store
            weatherStore.setAdcode(normalizedAdcode, {
                city: baseResult?.city || allResult?.city || weatherStore.currentCity,
                province:
                    baseResult?.province || allResult?.province || weatherStore.currentProvince,
                source: String(options.source || 'weather-fetch'),
            });

            // 数据就绪后刷新图表。
            // V3.7.25：首屏骨架期间图表容器尚未挂载（模板被骨架整体替代），
            // 请求开始时那次 ensureChartInstances 会因 ref 为空而静默跳过；
            // 数据到达、骨架让位后必须再 ensure 一次，否则实例永远不会被创建，
            // renderTrendChart / renderWindChart 会因 chart 为空而空转（图表空白）。
            await nextTick();
            await invokeChartCallback('ensureChartInstances');
            invokeChartCallback('resizeCharts');
            invokeChartCallback('renderTrendChart');
            invokeChartCallback('renderWindChart');
        } catch (error: unknown) {
            // AbortError 表示被新 adcode 请求取代，静默忽略
            if (typeof error === 'object' && error !== null && (error as { name?: string }).name === 'AbortError') {
                return;
            }
            // V3.7.30：429 必须给出反馈。此前 429 在整条链路上完全静默
            //（client.ts 提前 reject 绕过 showError → weather.ts 仅 console.warn →
            //  本 catch 全部吞掉），用户表现是「点了地图界面不动」。
            // 非 429 错误保持既有静默：getWeather 内部已 console.warn，
            // 且 watcher 链路不应产生未处理拒绝。
            notifyIfRateLimited(error);
        } finally {
            if (requestId === lastWeatherRequestId) {
                isBusy.value = false;
                invokeChartCallback('hideChartsLoading');
            }
        }
    }

    /**
     * 从定位上下文中提取 adcode 并更新 store
     * @param {Object|null} context 定位上下文对象
     * @param {string} source 来源标识
     * @returns {boolean} 是否成功应用了 adcode
     */
    function applyAdcodeFromLocationContext(context: any, source = 'location-context') {
        const currentContext = context || getGlobalUserLocationContext();
        const adcode = String(currentContext?.encodedLocation?.adcode || '').trim();
        if (!/^\d{6}$/.test(adcode)) return false;

        weatherStore.setAdcode(adcode, {
            city: currentContext?.encodedLocation?.city || weatherStore.currentCity,
            province: currentContext?.encodedLocation?.province || weatherStore.currentProvince,
            source,
        });
        adcodeInput.value = adcode;
        return true;
    }

    /**
     * 根据经纬度反向解析 adcode 并更新 store
     * @param {number} lon 经度
     * @param {number} lat 纬度
     * @param {string} source 来源标识
     * @param {Object} options
     * @param {boolean} options.notify 解析失败时是否提示用户（地图取点为 true，地图联动为 false）
     * @returns {Promise<boolean>} 是否成功解析出有效 adcode
     */
    async function resolveAdcodeByLonLat(
        lon: number | string,
        lat: number | string,
        source = 'map-event',
        options: { notify?: boolean } = {},
    ) {
        const longitude = Number(lon);
        const latitude = Number(lat);
        if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) return false;

        const notify = !!options.notify;

        // V3.7.30 在途门控：已有解析在途时**直接丢弃**新请求，不发出去。
        // 不能用 abort —— 后端 require_api_access_or_guest 在 handler 之前就扣配额，
        // 请求一旦到达后端配额已落库，abort 只能释放浏览器连接槽位、省不了配额。
        // 「不发」是纯前端唯一能真正减少配额消耗的手段。
        if (isResolvingLocation.value) return false;
        // 配额已耗尽时同样不发：当日不可恢复，继续重试只是白扣额度。
        if (isQuotaBlocked.value) {
            if (notify) message.warning(t('weather.quotaExhausted'), { duration: 8000 });
            return false;
        }

        isResolvingLocation.value = true;
        try {
            const reverseResponse = await apiReverseGeocodeWithFallback(longitude, latitude, {
                tiandituTk: TIANDITU_TK,
                silent: true,
            });
            const reverseResult = reverseResponse?.data || null;

            const nextAdcode = String(reverseResult?.adcode || '').trim();
            if (!/^\d{6}$/.test(nextAdcode)) {
                if (notify) message.warning(t('weather.pickResolveFailed'));
                return false;
            }

            weatherStore.setAdcode(nextAdcode, {
                city: reverseResult?.city || weatherStore.currentCity,
                province: reverseResult?.province || weatherStore.currentProvince,
                source,
            });
            adcodeInput.value = nextAdcode;
            return true;
        } catch (error: unknown) {
            // V3.7.30：429 必须与「位置无效」区分开。
            // 此前两者共用 pickResolveFailed（"请换个位置再试"），429 时这句话是错的 ——
            // 用户会不断换位置、不断 429，永远找不到真实原因。
            if (notifyIfRateLimited(error, { silent: !notify })) return false;
            // 地图联动解析失败时不打断主流程；主动取点则需要明确反馈
            if (notify) message.warning(t('weather.pickResolveFailed'));
            return false;
        } finally {
            isResolvingLocation.value = false;
        }
    }

    /**
     * 手动 adcode 查询（输入框触发）
     */
    async function applyAdcodeQuery() {
        const nextAdcode = String(adcodeInput.value || '').trim();
        if (!/^\d{6}$/.test(nextAdcode)) {
            message.warning(t('weather.invalidAdcode'));
            return;
        }

        await loadWeatherByAdcode(nextAdcode, { force: true, source: 'manual-adcode' });
    }

    /**
     * 城市名称解析并查询天气
     * 流程：城市名 → 正地理编码获取 adcode → 加载天气
     * 仅当正地理编码缺少 adcode 时，才使用逆地理编码兜底。
     */
    async function resolveCityAndQuery() {
        const cityText = String(cityInput.value || '').trim();
        if (!cityText) {
            message.warning(t('weather.cityRequired'));
            return;
        }

        isBusy.value = true;
        try {
            const geocodeResponse = await apiAddressGeocode(cityText, cityText, { silent: true });
            const geocode = geocodeResponse?.data || null;
            let nextAdcode = String(geocode?.adcode || '').trim();

            if (
                !/^\d{6}$/.test(nextAdcode) &&
                Number.isFinite(geocode?.lng) &&
                Number.isFinite(geocode?.lat)
            ) {
                const reverseResponse = await apiReverseGeocodeWithFallback(
                    geocode.lng,
                    geocode.lat,
                    { tiandituTk: TIANDITU_TK, silent: true },
                );
                const reverseResult = reverseResponse?.data || null;
                nextAdcode = String(reverseResult?.adcode || '').trim();
            }

            if (!/^\d{6}$/.test(nextAdcode)) {
                message.warning(t('weather.adcodeResolveFailed'));
                return;
            }

            adcodeInput.value = nextAdcode;
            await loadWeatherByAdcode(nextAdcode, { force: true, source: 'city-input' });
        } catch (error: unknown) {
            // V3.7.30：城市名路径同样会 429，需与「地名无效」区分。
            // 非 429 保持既有静默（apiAddressGeocode 内部已 console.warn）。
            notifyIfRateLimited(error);
        } finally {
            isBusy.value = false;
        }
    }

    /**
     * 手动刷新天气（使用当前 store 中的 adcode）
     */
    async function refreshWeather() {
        await loadWeatherByAdcode(weatherStore.currentAdcode || adcodeInput.value || '410202', {
            force: true,
            source: 'manual-refresh',
        });
    }

    /* ------------------------------------------------------------ */
    /*  事件监听与 Store 监听                                           */
    /* ------------------------------------------------------------ */

    /** 定位上下文变更事件处理器 */
    function handleLocationContextChange(event: any) {
        const context = event?.detail?.context || null;
        const changed = applyAdcodeFromLocationContext(context, 'location-context-change');
        if (!changed) return;

        void loadWeatherByAdcode(weatherStore.currentAdcode, {
            force: true,
            source: 'location-context-change',
        });
    }

    // 监听 store 中 adcode 变化，自动加载天气
    watch(
        () => weatherStore.currentAdcode,
        (nextAdcode) => {
            const normalized = String(nextAdcode || '').trim();
            if (!/^\d{6}$/.test(normalized)) return;
            adcodeInput.value = normalized;
            void loadWeatherByAdcode(normalized, { source: 'store-watch' });
        },
    );

    // 监听地图点击触发（经纬度 → adcode → 天气）
    // V3.7.26：天气面板主动取点（source = weather-map-pick）时解析失败要提示用户，
    // 其余地图联动来源（坐标跳转 / 彩蛋）保持静默。
    watch(
        () => weatherStore.mapPointTrigger?.timestamp,
        () => {
            const payload = weatherStore.mapPointTrigger;
            if (!payload) return;
            const source = payload.source || 'map-event';
            void resolveAdcodeByLonLat(payload.lon, payload.lat, source, {
                notify: source === 'weather-map-pick',
            });
        },
    );

    /* ------------------------------------------------------------ */
    /*  生命周期                                                       */
    /* ------------------------------------------------------------ */

    let isUnmounted = false;

    onMounted(async () => {
        await hydrateRuntimeMapTokens();

        const loadedFromContext = applyAdcodeFromLocationContext(
            null,
            'location-context-initial',
        );
        const initAdcode = loadedFromContext
            ? weatherStore.currentAdcode
            : weatherStore.currentAdcode || '410202';

        await loadWeatherByAdcode(initAdcode, {
            force: true,
            source: 'component-mounted',
        });

        if (!isUnmounted && typeof window !== 'undefined') {
            window.addEventListener(
                USER_LOCATION_CONTEXT_CHANGE_EVENT,
                handleLocationContextChange,
            );
        }
    });

    onBeforeUnmount(() => {
        isUnmounted = true;
        if (typeof window !== 'undefined') {
            window.removeEventListener(
                USER_LOCATION_CONTEXT_CHANGE_EVENT,
                handleLocationContextChange,
            );
        }
    });

    /* ------------------------------------------------------------ */
    /*  暴露                                                          */
    /* ------------------------------------------------------------ */

    return {
        // 输入状态
        adcodeInput,
        cityInput,
        // 加载状态
        isBusy,
        hasRequested,
        isResolvingLocation,
        isQuotaBlocked,
        // 天气数据
        liveWeather,
        forecastWeather,
        baseApiMeta,
        forecastApiMeta,
        baseRawPayload,
        forecastRawPayload,
        // 计算属性
        casts,
        weatherIcon,
        liveCityLabel,
        liveWeatherText,
        liveTemperatureText,
        liveHumidityText,
        liveWindDirectionText,
        liveWindPowerText,
        liveReportTimeText,
        baseRawJson,
        forecastRawJson,
        rainFocus,
        // 操作方法
        loadWeatherByAdcode,
        applyAdcodeQuery,
        resolveCityAndQuery,
        refreshWeather,
        applyAdcodeFromLocationContext,
        resolveAdcodeByLonLat,
    };
}
