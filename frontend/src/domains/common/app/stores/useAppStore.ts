import { ref } from 'vue';
import { defineStore } from 'pinia';

/** 统一 loading 遮罩的结构化进度明细（已加载/总量/单位/阶段标签/说明） */
export interface LoadingProgressDetail {
    /** 已加载量（字节/条目数等） */
    loaded?: number;
    /** 总量；缺省或 <=0 时只展示已加载量，不伪造百分比 */
    total?: number;
    /** 计量单位：bytes | items | features | pixels */
    unit?: string;
    /** 阶段/动作标签，如「下载数据」「解析数据」 */
    label?: string;
    /** 附加说明，如当前下载的文件名 */
    message?: string;
    /** 0..1 进度；缺省时由 loaded/total 推导 */
    fraction?: number;
}

export const useAppStore = defineStore('appStore', () => {
    const loading = ref(false);
    const loadingText = ref('');
    /**
     * 当前遮罩的进度（0..1）。null 表示该轮遮罩不显示进度条（普通阻塞式加载）。
     * 有进度需求的长任务（如体积云纹理加载）通过 setLoadingProgress() 实时刷新。
     */
    const loadingProgress = ref<number | null>(null);
    /**
     * 当前遮罩的结构化进度明细（已加载/总量/标签）。
     * 与 loadingProgress 配套：模板据此显示 `1.2 MB / 7.5 MB (15%)` 形式的实时进度。
     */
    const loadingProgressDetail = ref<LoadingProgressDetail | null>(null);
    /** 当前遮罩是否允许用户取消 */
    const loadingCancelable = ref(false);
    /**
     * 当前遮罩的归属标识。带 owner 的 showLoading/hideLoading 只操作自己那一轮，
     * 避免多个长任务互相误关对方的遮罩。
     */
    const loadingOwner = ref('');
    const isInitialGisLoadComplete = ref(false);
    /** 左侧「日志监控」入口控制的运行日志面板显隐 */
    const logMonitorVisible = ref(false);

    /** 取消按钮对应的回调（仅 cancelable 遮罩有值） */
    let loadingCancelHandler: (() => void) | null = null;
    let loadingTimeoutId: any = null;
    /**
     * 隐藏延迟（毫秒）：hideLoading() 被调用后推迟该时长才真正隐藏。
     * 用于首屏地图就绪后留出过渡缓冲，避免遮罩消失瞬间露出未铺满的白底。
     */
    let loadingHideDelayMs = 0;
    /** 延迟隐藏挂起的定时器 */
    let hideDelayTimerId: any = null;

    /**
     * 最短持续时间（毫秒）：showLoading 后遮罩至少显示该时长。
     * 就绪事件早于该时长时（如首屏只等到第一张瓦片就 emit ready），
     * hideLoading() 的调用会被推迟到时长满足后才真正执行。
     */
    let loadingMinDurationMs = 0;
    /** 当前这轮遮罩的开始时间戳 */
    let loadingShownAtMs = 0;
    /** 最短持续时间到期前挂起的定时器 */
    let minDurationTimerId: any = null;

    function showLoading(
        text: string = '',
        options: {
            timeoutMs?: number;
            hideDelayMs?: number;
            minDurationMs?: number;
            /** 归属标识：hideLoading(owner) 只关闭同一 owner 的遮罩 */
            owner?: string;
            /** 初始进度（0..1）；不传则不显示进度条 */
            progress?: number | null;
            /** 初始结构化进度明细（已加载/总量/标签） */
            progressDetail?: LoadingProgressDetail | null;
            /** 是否显示取消按钮 */
            cancelable?: boolean;
            /** 用户点击取消按钮时触发的回调（先隐藏遮罩再回调） */
            onCancel?: () => void;
        } = {},
    ) {
        // 新一轮 showLoading 取消尚未到期的延迟隐藏，避免旧计时误伤新遮罩
        if (hideDelayTimerId !== null) {
            clearTimeout(hideDelayTimerId);
            hideDelayTimerId = null;
        }
        if (minDurationTimerId !== null) {
            clearTimeout(minDurationTimerId);
            minDurationTimerId = null;
        }

        loading.value = true;
        loadingText.value = String(text || '').trim();
        loadingOwner.value = String(options.owner || '').trim();
        loadingProgress.value = Number.isFinite(options.progress as number)
            ? Math.min(1, Math.max(0, Number(options.progress)))
            : null;
        loadingProgressDetail.value =
            options.progressDetail && typeof options.progressDetail === 'object'
                ? { ...options.progressDetail }
                : null;
        loadingCancelable.value = options.cancelable === true && typeof options.onCancel === 'function';
        loadingCancelHandler = loadingCancelable.value ? (options.onCancel as () => void) : null;
        loadingHideDelayMs = Number.isFinite(options.hideDelayMs)
            ? Math.max(0, Number(options.hideDelayMs))
            : 0;
        // 未传 minDurationMs 时归零，避免上一轮的最短时长泄漏到本轮无关任务
        loadingMinDurationMs = Number.isFinite(options.minDurationMs)
            ? Math.max(0, Number(options.minDurationMs))
            : 0;
        loadingShownAtMs = Date.now();

        // Clear any existing timeout
        if (loadingTimeoutId !== null) {
            clearTimeout(loadingTimeoutId);
            loadingTimeoutId = null;
        }

        const timeoutMs = Number.isFinite(options.timeoutMs)
            ? Math.max(0, Number(options.timeoutMs))
            : 15000;

        const owner = loadingOwner.value;

        // timeoutMs=0 用于必须等待真实就绪事件的长任务（例如 Cesium 首屏瓦片）。
        if (timeoutMs > 0) {
            loadingTimeoutId = window.setTimeout(() => {
                if (loading.value && loadingOwner.value === owner) {
                    console.warn(
                        `[Loading Timeout] Auto-hiding loading overlay after ${timeoutMs}ms safety threshold.`,
                    );
                    forceHideLoading();
                }
                loadingTimeoutId = null;
            }, timeoutMs);
        }
    }

    /**
     * 实时刷新当前遮罩的进度（0..1）。
     * 遮罩已隐藏或 owner 不匹配时静默忽略，避免过期任务污染新一轮遮罩。
     */
    function setLoadingProgress(value: number, owner?: string) {
        if (!loading.value) return;
        if (owner && loadingOwner.value !== owner) return;
        const v = Number(value);
        if (!Number.isFinite(v)) return;
        loadingProgress.value = Math.min(1, Math.max(0, v));
    }

    /**
     * 刷新统一遮罩的结构化进度明细（已加载/总量/单位/标签/说明）。
     * - 传入 loaded/total 时自动推导 loadingProgress（0..1），实现「进度条 + 字节计数」同步刷新
     * - 字段采用覆盖语义：message 传空串可清除上一条说明，避免旧文件名残留
     * 遮罩已隐藏或 owner 不匹配时静默忽略。
     */
    function setLoadingProgressDetail(detail: LoadingProgressDetail, owner?: string) {
        if (!loading.value) return;
        if (owner && loadingOwner.value !== owner) return;
        if (!detail || typeof detail !== 'object') return;
        const next: LoadingProgressDetail = { ...(loadingProgressDetail.value || {}) };
        if (Object.prototype.hasOwnProperty.call(detail, 'loaded')) {
            const loaded = Number(detail.loaded);
            next.loaded = Number.isFinite(loaded) && loaded >= 0 ? loaded : undefined;
        }
        if (Object.prototype.hasOwnProperty.call(detail, 'total')) {
            const total = Number(detail.total);
            next.total = Number.isFinite(total) && total > 0 ? total : undefined;
        }
        if (detail.unit !== undefined) next.unit = detail.unit;
        if (detail.label !== undefined) next.label = detail.label;
        if (detail.message !== undefined) next.message = detail.message;
        if (Object.prototype.hasOwnProperty.call(detail, 'fraction')) {
            const fraction = Number(detail.fraction);
            next.fraction = Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : undefined;
        }
        if (Number.isFinite(next.loaded) && Number.isFinite(next.total) && (next.total as number) > 0) {
            const fraction = Math.min(1, Math.max(0, (next.loaded as number) / (next.total as number)));
            next.fraction = fraction;
            loadingProgress.value = fraction;
        } else if (Number.isFinite(next.fraction)) {
            loadingProgress.value = next.fraction as number;
        }
        loadingProgressDetail.value = next;
    }

    /**
     * 用户点击取消按钮：立即隐藏遮罩，再回调业务侧取消处理（中止请求、回收资源）。
     */
    function cancelLoading() {
        const handler = loadingCancelHandler;
        forceHideLoading();
        if (handler) {
            try {
                handler();
            } catch (error) {
                console.error('[Loading] cancel handler threw:', error);
            }
        }
    }

    /**
     * 强制立即隐藏（绕过隐藏延迟），仅供内部超时兜底使用。
     */
    function forceHideLoading() {
        if (hideDelayTimerId !== null) {
            clearTimeout(hideDelayTimerId);
            hideDelayTimerId = null;
        }
        if (minDurationTimerId !== null) {
            clearTimeout(minDurationTimerId);
            minDurationTimerId = null;
        }
        loading.value = false;
        loadingText.value = '';
        loadingProgress.value = null;
        loadingProgressDetail.value = null;
        loadingCancelable.value = false;
        loadingOwner.value = '';
        loadingCancelHandler = null;
        loadingHideDelayMs = 0;
        loadingMinDurationMs = 0;

        // Clear timeout when manually hiding
        if (loadingTimeoutId !== null) {
            clearTimeout(loadingTimeoutId);
            loadingTimeoutId = null;
        }
    }

    function hideLoading(owner?: string) {
        if (!loading.value) return;
        // 带 owner 时只关闭自己那一轮遮罩（已被别的任务接管则不动）
        if (owner && loadingOwner.value !== owner) return;
        // 最短持续时间：就绪事件来得太早时，推迟到时长满足后再隐藏
        const elapsedMs = Date.now() - loadingShownAtMs;
        if (loadingMinDurationMs > 0 && elapsedMs < loadingMinDurationMs) {
            if (minDurationTimerId !== null) return; // 幂等：已挂起则不重复
            minDurationTimerId = window.setTimeout(() => {
                minDurationTimerId = null;
                if (!loading.value || (owner && loadingOwner.value !== owner)) return;
                // 链式重入 hideLoading：时长已满足，会继续走 hideDelayMs 分支，
                // 保证两个延迟机制可叠加（直接 forceHide 会绕过隐藏延迟）
                hideLoading(owner);
            }, loadingMinDurationMs - elapsedMs);
            return;
        }

        // 隐藏延迟：推迟真正的隐藏（幂等，只挂一个定时器）
        if (loadingHideDelayMs > 0) {
            if (hideDelayTimerId !== null) return;
            hideDelayTimerId = window.setTimeout(() => {
                hideDelayTimerId = null;
                if (!loading.value || (owner && loadingOwner.value !== owner)) return;
                forceHideLoading();
            }, loadingHideDelayMs);
            return;
        }

        forceHideLoading();
    }

    function markGisInitComplete() {
        isInitialGisLoadComplete.value = true;
    }

    function resetGisInitComplete() {
        isInitialGisLoadComplete.value = false;
    }

    function toggleLogMonitor() {
        logMonitorVisible.value = !logMonitorVisible.value;
    }

    function setLogMonitorVisible(visible: boolean) {
        logMonitorVisible.value = !!visible;
    }

    return {
        loading,
        loadingText,
        loadingProgress,
        loadingProgressDetail,
        loadingCancelable,
        loadingOwner,
        isInitialGisLoadComplete,
        logMonitorVisible,
        showLoading,
        hideLoading,
        setLoadingProgress,
        setLoadingProgressDetail,
        cancelLoading,
        markGisInitComplete,
        resetGisInitComplete,
        toggleLogMonitor,
        setLogMonitorVisible,
    };
});
