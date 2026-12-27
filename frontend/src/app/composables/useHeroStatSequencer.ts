import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref, type WatchStopHandle } from 'vue';
import type { HeroTrackSectionMarker, StatBeatVelocity } from '../data/heroMelodyScores';

export const STAT_KEY_BINDINGS = ['1', '2', '3', '4', '5', '6'] as const;
export const LAWRENCE_PREVIEW_STEP_MS = 250;
export const LAWRENCE_PREVIEW_TOTAL_STEPS = 60;

type PreviewTuple = readonly [step: number, pads: readonly number[], vel: 0 | 1 | 2, holdMs?: number];

// 15s 单次纯视觉主旋律片段（60 × 250ms = 15,000ms），避免首屏自动加载完整 5 分钟总谱
export const LAWRENCE_PREVIEW_SCORE: readonly PreviewTuple[] = Object.freeze([
    // Bar 1
    [0, [2], 1], [1, [3], 1], [2, [2], 0], [3, [0], 1], [4, [2], 2, 520],
    // Bar 2
    [8, [4], 0], [10, [2], 1], [11, [3], 1], [12, [2], 0], [13, [3], 1], [14, [4], 2], [15, [3], 1],
    // Bar 3
    [16, [2], 1], [17, [3], 1], [18, [2], 0], [19, [0], 1], [20, [1], 2, 520],
    // Bar 4
    [24, [0], 0], [26, [5], 2, 420], [28, [5], 0], [29, [4], 1], [30, [3], 1, 400],
    // Bar 5
    [32, [2], 1], [33, [3], 1], [34, [2], 0], [35, [0], 1], [36, [2], 2, 520],
    // Bar 6
    [40, [4], 0], [42, [2], 1], [43, [3], 1], [44, [2], 0], [45, [3], 1], [46, [4], 2], [47, [3], 1],
    // Bar 7
    [48, [2], 1], [49, [3], 1], [50, [2], 0], [51, [1], 1], [52, [0], 2, 620],
    // Bar 8
    [56, [0], 0], [58, [1, 3, 4], 1, 560],
]);

const PREVIEW_VELOCITIES: readonly StatBeatVelocity[] = ['soft', 'mid', 'accent'];
const PREVIEW_STEP_MAP = new Map<number, PreviewTuple>(
    LAWRENCE_PREVIEW_SCORE.map((entry) => [entry[0], entry]),
);

export interface StatBeatState {
    seq: number;
    velocity: StatBeatVelocity;
}

export interface HeroTrackViewMeta {
    id: string;
    titleKey: string;
    notes: readonly [string, string, string, string, string, string];
}

const DEFAULT_TRACK_VIEW: HeroTrackViewMeta = Object.freeze({
    id: 'lawrence',
    titleKey: 'landing.statTrackLawrence',
    notes: ['La', 'Do', 'Re', 'Mi', 'Sol', "Do'"] as const,
});

const isEditableTarget = (target: EventTarget | null): boolean => {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
};

const clampRatio = (ratio: number): number =>
    Math.min(1, Math.max(0, Number.isFinite(ratio) ? ratio : 0));

const formatClockTime = (ms: number): string => {
    const totalSec = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
};

export interface HeroStatSequencerOptions {
    getKeys: () => string[];
    isReducedMotion: () => boolean;
    isTouchMode: () => boolean;
    hoveredStatKey: Ref<string | null>;
    isInView?: Ref<boolean>;
}

type SequencerRuntime = ReturnType<
    typeof import('./heroStatSequencerRuntime').createHeroStatSequencerRuntime
>;

export function useHeroStatSequencer(options: HeroStatSequencerOptions) {
    const activeStatKey = ref<string | null>(null);
    const userPulseSeqs = ref<Record<string, number>>({});
    const djBeatMap = ref<Record<string, StatBeatState>>({});
    const currentTrack = ref<HeroTrackViewMeta>(DEFAULT_TRACK_VIEW);
    const isManualMode = ref(false);
    // 默认关闭声音，完整演奏包仅在用户主动触发（开声/切歌/键盘 1–6/恢复自动/跳转进度）时按需加载
    const soundEnabled = ref(false);
    const autoSoundEnabled = ref(false);
    const hasActivatedAudio = ref(false);
    const isPreviewFinished = ref(false);
    const isLoadingFull = ref(false);
    const isAudioActive = computed(() =>
        isManualMode.value ? soundEnabled.value : soundEnabled.value && autoSoundEnabled.value,
    );
    const progress = ref(0);
    const currentTimeMs = ref(0);
    const totalDurationMs = ref(0);
    const currentSectionKey = ref<string | null>(null);
    const trackSections = ref<readonly HeroTrackSectionMarker[]>([]);
    const progressTickMarkers = computed(() => trackSections.value.filter((sec) => sec.ratio > 0.01));
    const isScrubbing = ref(false);
    const formattedCurrentTime = computed(() => formatClockTime(currentTimeMs.value));
    const formattedTotalTime = computed(() => formatClockTime(totalDurationMs.value));

    let audioCtx: AudioContext | null = null;
    let runtime: SequencerRuntime | null = null;
    let runtimePromise: Promise<SequencerRuntime | null> | null = null;
    let previewIdleId: number | null = null;
    let previewBootTimer: number | null = null;
    let previewStepTimer: number | null = null;
    let previewStep = 0;
    let previewBeatCounter = 0;
    let earlyPulseCounter = 0;
    let stopPreviewViewWatch: WatchStopHandle | null = null;
    let stopAudioActiveWatch: WatchStopHandle | null = null;
    let earlyListenersAttached = false;
    let previewVisibilityAttached = false;
    let disposed = false;
    const previewBeatTimers = new Map<string, number>();
    const earlyUserPulseTimers = new Map<string, number>();
    const earlyMuteUntil = new Map<string, number>();

    const clearMapKey = <T,>(mapRef: Ref<Record<string, T>>, key: string) => {
        if (!(key in mapRef.value)) return;
        const next = { ...mapRef.value };
        delete next[key];
        mapRef.value = next;
    };

    const clearTimerMapKey = (timers: Map<string, number>, key: string) => {
        const id = timers.get(key);
        if (id !== undefined && typeof window !== 'undefined') {
            window.clearTimeout(id);
            timers.delete(key);
        }
    };

    const clearPreviewTimers = (clearBeats: boolean) => {
        if (typeof window !== 'undefined') {
            const win = window as Window & { cancelIdleCallback?: (id: number) => void };
            if (previewIdleId !== null) {
                win.cancelIdleCallback?.(previewIdleId);
                previewIdleId = null;
            }
            if (previewBootTimer !== null) {
                window.clearTimeout(previewBootTimer);
                previewBootTimer = null;
            }
            if (previewStepTimer !== null) {
                window.clearTimeout(previewStepTimer);
                previewStepTimer = null;
            }
        }
        if (clearBeats) {
            previewBeatTimers.forEach((id) => window.clearTimeout(id));
            previewBeatTimers.clear();
            djBeatMap.value = {};
        }
    };

    const detachPreviewWatchers = (removeOutside: boolean) => {
        stopPreviewViewWatch?.();
        stopPreviewViewWatch = null;
        if (typeof document !== 'undefined') {
            if (previewVisibilityAttached) {
                document.removeEventListener('visibilitychange', onPreviewVisibilityChange);
                previewVisibilityAttached = false;
            }
            if (removeOutside && earlyListenersAttached) {
                document.removeEventListener('pointerdown', handleEarlyOutsideStatPointerDown);
                earlyListenersAttached = false;
            }
        }
    };

    const stopPreview = (clearBeats = true, removeOutside = true) => {
        clearPreviewTimers(clearBeats);
        detachPreviewWatchers(removeOutside);
    };

    const pausePreview = () => {
        clearPreviewTimers(true);
    };

    const canRunPreview = (): boolean => {
        if (disposed || runtime || runtimePromise || isPreviewFinished.value || isManualMode.value) {
            return false;
        }
        if (typeof window === 'undefined' || options.isReducedMotion()) return false;
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return false;
        return options.isInView?.value ?? true;
    };

    const runPreviewStep = () => {
        previewStepTimer = null;
        if (!canRunPreview()) return;
        const entry = PREVIEW_STEP_MAP.get(previewStep);
        if (entry) {
            const [, pads, velIdx, explicitHold] = entry;
            const velocity = PREVIEW_VELOCITIES[velIdx];
            const holdScale = velIdx === 2 ? 0.9 : velIdx === 1 ? 0.8 : 0.72;
            const holdMs = explicitHold ?? Math.max(125, Math.round(LAWRENCE_PREVIEW_STEP_MS * holdScale));
            const keys = options.getKeys();
            const now = Date.now();
            let nextMap: Record<string, StatBeatState> | null = null;

            for (const padIdx of pads) {
                const key = keys[padIdx];
                if (!key || options.hoveredStatKey.value === key || now < (earlyMuteUntil.get(key) ?? 0)) {
                    continue;
                }
                previewBeatCounter += 1;
                if (!nextMap) nextMap = { ...djBeatMap.value };
                nextMap[key] = { seq: previewBeatCounter, velocity };
                clearTimerMapKey(previewBeatTimers, key);
                const id = window.setTimeout(() => {
                    previewBeatTimers.delete(key);
                    clearMapKey(djBeatMap, key);
                }, holdMs);
                previewBeatTimers.set(key, id);
            }
            if (nextMap) djBeatMap.value = nextMap;
        }

        previewStep += 1;
        if (previewStep >= LAWRENCE_PREVIEW_TOTAL_STEPS) {
            isPreviewFinished.value = true;
            // 演满 15s 后停止调度并解绑监听；保留最后一个和弦的收尾 clearTimeout 自然归零
            clearPreviewTimers(false);
            detachPreviewWatchers(false);
            return;
        }
        previewStepTimer = window.setTimeout(runPreviewStep, LAWRENCE_PREVIEW_STEP_MS);
    };

    const startPreview = (delayMs = 280) => {
        if (!canRunPreview() || previewStepTimer !== null) return;
        previewStepTimer = window.setTimeout(runPreviewStep, delayMs);
    };

    const onPreviewVisibilityChange = () => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
            pausePreview();
            return;
        }
        if (canRunPreview()) {
            startPreview(280);
        }
    };

    const handleEarlyOutsideStatPointerDown = (event: PointerEvent) => {
        if (!activeStatKey.value) return;
        const target = event.target as HTMLElement | null;
        if (!target?.closest('.stat-item')) {
            activeStatKey.value = null;
        }
    };

    const triggerEarlyUserPulse = (key: string) => {
        earlyPulseCounter += 1;
        userPulseSeqs.value = { ...userPulseSeqs.value, [key]: earlyPulseCounter };
        clearTimerMapKey(previewBeatTimers, key);
        clearMapKey(djBeatMap, key);
        clearTimerMapKey(earlyUserPulseTimers, key);
        const id = window.setTimeout(() => {
            earlyUserPulseTimers.delete(key);
            clearMapKey(userPulseSeqs, key);
        }, 680);
        earlyUserPulseTimers.set(key, id);
    };

    const ensureAudioContext = (): AudioContext | null => {
        if (typeof window === 'undefined') return null;
        try {
            const Ctor =
                window.AudioContext ||
                (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
            if (!Ctor) return null;
            if (!audioCtx || audioCtx.state === 'closed') audioCtx = new Ctor();
            if (audioCtx.state === 'suspended' || (audioCtx.state as string) === 'interrupted') {
                void audioCtx.resume().catch(() => {});
            }
            return audioCtx;
        } catch {
            return null;
        }
    };

    const removeEarlyKeydown = () => {
        if (typeof window !== 'undefined') {
            window.removeEventListener('keydown', onEarlyKeydown);
        }
    };

    const ensureRuntime = (mountOpts?: { autoStart?: boolean }): Promise<SequencerRuntime | null> => {
        if (runtime) return Promise.resolve(runtime);
        if (disposed) return Promise.resolve(null);
        stopPreview(true, true);
        if (!runtimePromise) {
            isLoadingFull.value = true;
            runtimePromise = import('./heroStatSequencerRuntime')
                .then(({ createHeroStatSequencerRuntime }) => {
                    if (disposed) return null;
                    removeEarlyKeydown();
                    earlyUserPulseTimers.forEach((id) => window.clearTimeout(id));
                    earlyUserPulseTimers.clear();
                    earlyMuteUntil.clear();
                    const instance = createHeroStatSequencerRuntime({
                        activeStatKey,
                        userPulseSeqs,
                        djBeatMap,
                        currentTrack,
                        isManualMode,
                        soundEnabled,
                        autoSoundEnabled,
                        isAudioActive,
                        progress,
                        currentTimeMs,
                        totalDurationMs,
                        currentSectionKey,
                        trackSections,
                        isScrubbing,
                        options,
                        ensureAudioContext,
                    });
                    runtime = instance;
                    const shouldAutoStart = mountOpts?.autoStart !== false && isAudioActive.value;
                    const initialDelayMs = shouldAutoStart ? 60 : 180;
                    instance.mount(initialDelayMs, { autoStart: shouldAutoStart });
                    return instance;
                })
                .catch(() => {
                    runtimePromise = null;
                    if (!runtime) {
                        soundEnabled.value = false;
                        autoSoundEnabled.value = false;
                    }
                    return null;
                })
                .finally(() => {
                    isLoadingFull.value = false;
                });
        }
        return runtimePromise;
    };

    const onEarlyKeydown = (event: KeyboardEvent) => {
        if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
        if (isEditableTarget(event.target)) return;
        if (options.isInView?.value === false) return;
        if (!STAT_KEY_BINDINGS.includes(event.key as (typeof STAT_KEY_BINDINGS)[number])) return;
        stopPreview(true, true);
        isManualMode.value = true;
        void ensureRuntime({ autoStart: false }).then((rt) => rt?.onKeydown(event));
    };

    const clearStatPulse = (key?: string) => {
        if (runtime) {
            runtime.clearStatPulse(key);
            return;
        }
        if (!key) {
            earlyUserPulseTimers.forEach((id) => window.clearTimeout(id));
            earlyUserPulseTimers.clear();
            previewBeatTimers.forEach((id) => window.clearTimeout(id));
            previewBeatTimers.clear();
            userPulseSeqs.value = {};
            djBeatMap.value = {};
            return;
        }
        clearTimerMapKey(earlyUserPulseTimers, key);
        clearMapKey(userPulseSeqs, key);
    };

    const onStatClick = (key: string) => {
        if (runtime) {
            runtime.onStatClick(key);
            return;
        }
        // 首屏静音态轻点卡片仅做本地视觉脉冲，不触发完整演奏包下载
        if (!isManualMode.value) {
            earlyMuteUntil.set(key, Date.now() + 720);
        }
        triggerEarlyUserPulse(key);
        if (options.isTouchMode()) {
            activeStatKey.value = activeStatKey.value === key ? null : key;
        }
    };

    const resumeAutoMelody = () => {
        if (runtime) {
            runtime.resumeAutoMelody();
            return;
        }
        void ensureRuntime({ autoStart: false }).then((rt) => rt?.resumeAutoMelody());
    };

    const switchTrack = () => {
        if (runtime) {
            runtime.switchTrack();
            return;
        }
        void ensureRuntime({ autoStart: false }).then((rt) => rt?.switchTrack());
    };

    const toggleSound = () => {
        if (runtime) {
            if (!isAudioActive.value) hasActivatedAudio.value = true;
            runtime.toggleSound();
            return;
        }
        const next = !isAudioActive.value;
        soundEnabled.value = next;
        autoSoundEnabled.value = next;
        if (next) {
            hasActivatedAudio.value = true;
            ensureAudioContext();
            void ensureRuntime({ autoStart: true });
        }
    };

    const onScrubStart = () => {
        isScrubbing.value = true;
    };

    const onScrubPreview = (ratio: number) => {
        const clamped = clampRatio(ratio);
        if (runtime) {
            runtime.previewSeek(clamped);
            return;
        }
        progress.value = clamped;
    };

    const onScrubCommit = (ratio: number) => {
        const clamped = clampRatio(ratio);
        isScrubbing.value = false;
        if (runtime) {
            runtime.seekToRatio(clamped);
            return;
        }
        void ensureRuntime({ autoStart: false }).then((rt) => rt?.seekToRatio(clamped));
    };

    const onScrubCancel = () => {
        isScrubbing.value = false;
    };

    const startSequencer = (delayMs?: number) => {
        runtime?.startSequencer(delayMs);
    };

    const stopSequencer = () => {
        runtime?.stopSequencer();
    };

    onMounted(() => {
        if (typeof window === 'undefined') return;
        stopAudioActiveWatch = watch(isAudioActive, (active) => {
            if (!active) isScrubbing.value = false;
        });
        window.addEventListener('keydown', onEarlyKeydown);
        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', onPreviewVisibilityChange);
            previewVisibilityAttached = true;
            document.addEventListener('pointerdown', handleEarlyOutsideStatPointerDown);
            earlyListenersAttached = true;
        }
        if (options.isInView) {
            stopPreviewViewWatch = watch(
                () => options.isInView?.value,
                (visible) => {
                    if (visible === false) {
                        pausePreview();
                    } else if (visible === true && canRunPreview()) {
                        startPreview(280);
                    }
                },
            );
        }
        const win = window as Window & {
            requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
            cancelIdleCallback?: (id: number) => void;
        };
        if (typeof win.requestIdleCallback === 'function') {
            previewIdleId = win.requestIdleCallback(
                () => {
                    previewIdleId = null;
                    startPreview(280);
                },
                { timeout: 650 },
            );
            return;
        }
        previewBootTimer = window.setTimeout(() => {
            previewBootTimer = null;
            startPreview(280);
        }, 320);
    });

    onBeforeUnmount(() => {
        disposed = true;
        stopAudioActiveWatch?.();
        stopAudioActiveWatch = null;
        stopPreview(true, true);
        earlyUserPulseTimers.forEach((id) => window.clearTimeout(id));
        earlyUserPulseTimers.clear();
        earlyMuteUntil.clear();
        removeEarlyKeydown();
        runtime?.dispose();
        runtime = null;
        if (audioCtx) {
            void audioCtx.close().catch(() => {});
            audioCtx = null;
        }
    });

    return {
        activeStatKey,
        userPulseSeqs,
        djBeatMap,
        currentTrack,
        isManualMode,
        soundEnabled,
        autoSoundEnabled,
        hasActivatedAudio,
        isPreviewFinished,
        isLoadingFull,
        isAudioActive,
        progress,
        currentTimeMs,
        totalDurationMs,
        formattedCurrentTime,
        formattedTotalTime,
        currentSectionKey,
        trackSections,
        progressTickMarkers,
        isScrubbing,
        clearStatPulse,
        onStatClick,
        resumeAutoMelody,
        switchTrack,
        toggleSound,
        onScrubStart,
        onScrubPreview,
        onScrubCommit,
        onScrubCancel,
        seekToRatio: onScrubCommit,
        startSequencer,
        stopSequencer,
    };
}
