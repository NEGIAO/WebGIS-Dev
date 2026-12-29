import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref, type WatchStopHandle } from 'vue';
import type { HeroTrackSectionMarker, StatBeatVelocity } from '@common/music/data/trackCatalog';
import type { HeroTimbreMode } from '@common/music/data/timbres';
import {
    attachGlobalHeroTarget,
    detachGlobalHeroTarget,
    ensureGlobalRuntime,
    getGlobalMusicEngine,
    resumeGlobalAutoMelody,
    seekGlobalRatio,
    setGlobalTimbreMode,
    switchGlobalTrack,
    toggleGlobalSound,
    type GlobalHeroTarget,
} from '@common/music/composables/useGlobalMusicEngine';

export const STAT_KEY_BINDINGS = ['1', '2', '3', '4', '5', '6'] as const;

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
    id: 'areYouLost',
    titleKey: 'landing.statTrackAreYouLost',
    notes: ['Do', 'Re', 'Mi', 'Sol', 'La', "Do'"] as const,
});

// 10ms / 8kHz / 单声道 / 16-bit 全零 PCM 静音 WAV，用于旧版 iOS / WKWebView 将会话切至 playback（外放不受侧边静音键拦截）
const SILENT_WAV_DATA_URI =
    'data:audio/wav;base64,UklGRsQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YaAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

const isAppleMobileDevice = (): boolean => {
    if (typeof navigator === 'undefined') return false;
    const ua = navigator.userAgent || '';
    return /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
};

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
    /** 启用全站常驻引擎（离开 LandingView 保持播放、切回无缝同步） */
    persistGlobal?: boolean;
}

type SequencerRuntime = ReturnType<
    typeof import('@common/music/services/musicSequencerRuntime').createHeroStatSequencerRuntime
>;

export function useHeroStatSequencer(options: HeroStatSequencerOptions) {
    const useGlobal = Boolean(options.persistGlobal);
    const engine = useGlobal ? getGlobalMusicEngine() : null;
    const activeStatKey = engine ? engine.activeStatKey : ref<string | null>(null);
    const userPulseSeqs = engine ? engine.userPulseSeqs : ref<Record<string, number>>({});
    const djBeatMap = engine ? engine.djBeatMap : ref<Record<string, StatBeatState>>({});
    const currentTrack = engine ? engine.currentTrack : ref<HeroTrackViewMeta>(DEFAULT_TRACK_VIEW);
    const timbreMode = engine ? engine.timbreMode : ref<HeroTimbreMode>('auto');
    const isManualMode = engine ? engine.isManualMode : ref(false);
    // 默认关闭声音，完整演奏包仅在用户主动触发（开声/切歌/键盘 1–6/恢复自动/跳转进度）时按需加载
    const soundEnabled = engine ? engine.soundEnabled : ref(false);
    const autoSoundEnabled = engine ? engine.autoSoundEnabled : ref(false);
    const hasActivatedAudio = engine ? engine.hasActivatedAudio : ref(false);
    const isLoadingFull = engine ? engine.isLoadingFull : ref(false);
    const isAudioActive = engine
        ? engine.isAudioActive
        : computed(() => (isManualMode.value ? soundEnabled.value : soundEnabled.value && autoSoundEnabled.value));
    const progress = engine ? engine.progress : ref(0);
    const currentTimeMs = engine ? engine.currentTimeMs : ref(0);
    const totalDurationMs = engine ? engine.totalDurationMs : ref(0);
    const currentSectionKey = engine ? engine.currentSectionKey : ref<string | null>(null);
    const trackSections = engine ? engine.trackSections : ref<readonly HeroTrackSectionMarker[]>([]);
    const progressTickMarkers = engine
        ? engine.progressTickMarkers
        : computed(() => trackSections.value.filter((sec) => sec.ratio > 0.01));
    const isScrubbing = engine ? engine.isScrubbing : ref(false);
    const formattedCurrentTime = engine ? engine.formattedCurrentTime : computed(() => formatClockTime(currentTimeMs.value));
    const formattedTotalTime = engine ? engine.formattedTotalTime : computed(() => formatClockTime(totalDurationMs.value));

    let audioCtx: AudioContext | null = null;
    let silentUnlockAudio: HTMLAudioElement | null = null;
    let runtime: SequencerRuntime | null = null;
    let runtimePromise: Promise<SequencerRuntime | null> | null = null;
    let earlyPulseCounter = 0;
    let stopAudioActiveWatch: WatchStopHandle | null = null;
    let earlyListenersAttached = false;
    let disposed = false;
    const earlyUserPulseTimers = new Map<string, number>();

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

    const attachEarlyOutsideListener = () => {
        if (typeof document === 'undefined' || earlyListenersAttached) return;
        document.addEventListener('pointerdown', handleEarlyOutsideStatPointerDown);
        earlyListenersAttached = true;
    };

    const detachEarlyOutsideListener = () => {
        if (typeof document === 'undefined' || !earlyListenersAttached) return;
        document.removeEventListener('pointerdown', handleEarlyOutsideStatPointerDown);
        earlyListenersAttached = false;
    };

    const getActiveRuntime = (): SequencerRuntime | null => (engine ? engine.runtime : runtime);
    const ensureActiveRuntime = (mountOpts?: { autoStart?: boolean }): Promise<SequencerRuntime | null> => (engine ? ensureGlobalRuntime(mountOpts) : ensureRuntime(mountOpts));

    const heroTarget: GlobalHeroTarget | null = useGlobal
        ? {
              getKeys: options.getKeys, isReducedMotion: options.isReducedMotion, isTouchMode: options.isTouchMode,
              hoveredStatKey: options.hoveredStatKey, isInView: options.isInView,
          }
        : null;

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
        clearTimerMapKey(earlyUserPulseTimers, key);
        const id = window.setTimeout(() => {
            earlyUserPulseTimers.delete(key);
            clearMapKey(userPulseSeqs, key);
        }, 680);
        earlyUserPulseTimers.set(key, id);
    };

    const setIosPlaybackSession = (active: boolean) => {
        if (typeof navigator === 'undefined') return;
        let sessionHandled = false;
        const audioSession = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
        if (audioSession && typeof audioSession.type === 'string') {
            try {
                audioSession.type = active ? 'playback' : 'auto';
                sessionHandled = true;
            } catch {
                // 部分 WKWebView 不允许写入 audioSession.type，继续走静音 <audio> 兜底
            }
        }
        if (sessionHandled) return;
        if (!active) { silentUnlockAudio?.pause(); return; }
        if (!isAppleMobileDevice() || typeof Audio !== 'function') return;
        try {
            if (!silentUnlockAudio) {
                const el = new Audio(SILENT_WAV_DATA_URI);
                el.loop = true;
                el.preload = 'auto';
                el.volume = 1;
                (el as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
                el.setAttribute?.('playsinline', '');
                silentUnlockAudio = el;
            }
            const playResult = silentUnlockAudio.play();
            if (playResult && typeof playResult.catch === 'function') {
                void playResult.catch(() => {});
            }
        } catch {
            // 受限/无音频环境静默降级
        }
    };

    const disposeIosPlaybackSession = () => {
        setIosPlaybackSession(false);
        if (!silentUnlockAudio) return;
        try {
            silentUnlockAudio.pause();
            silentUnlockAudio.removeAttribute?.('src');
            silentUnlockAudio.load?.();
        } catch {
            // 忽略已释放节点
        }
        silentUnlockAudio = null;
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

    const removeEarlyKeydown = () => { if (typeof window !== 'undefined') window.removeEventListener('keydown', onEarlyKeydown); };

    const ensureRuntime = (mountOpts?: { autoStart?: boolean }): Promise<SequencerRuntime | null> => {
        if (runtime) return Promise.resolve(runtime);
        if (disposed) return Promise.resolve(null);
        detachEarlyOutsideListener();
        if (!runtimePromise) {
            isLoadingFull.value = true;
            runtimePromise = import('@common/music/services/musicSequencerRuntime')
                .then(({ createHeroStatSequencerRuntime }) => {
                    if (disposed) return null;
                    removeEarlyKeydown();
                    earlyUserPulseTimers.forEach((id) => window.clearTimeout(id));
                    earlyUserPulseTimers.clear();
                    const instance = createHeroStatSequencerRuntime({
                        activeStatKey,
                        userPulseSeqs,
                        djBeatMap,
                        currentTrack,
                        timbreMode,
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
                        onPlaybackSessionChange: setIosPlaybackSession,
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
                        const attempted = soundEnabled.value || autoSoundEnabled.value;
                        soundEnabled.value = false; autoSoundEnabled.value = false; isManualMode.value = false;
                        if (attempted) { hasActivatedAudio.value = false; setIosPlaybackSession(false); }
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
        // 运行时已挂载时其自身持有 window keydown 监听，此处直接让行，避免同一按键被重复触发（双音 / 双脉冲）
        if (getActiveRuntime()) return;
        detachEarlyOutsideListener();
        isManualMode.value = true;
        void ensureActiveRuntime({ autoStart: false }).then((rt) => {
            if (rt) rt.onKeydown(event);
            else if (!disposed) { isManualMode.value = false; attachEarlyOutsideListener(); }
        });
    };

    const clearStatPulse = (key?: string) => {
        const activeRt = getActiveRuntime();
        if (activeRt) {
            activeRt.clearStatPulse(key);
            return;
        }
        if (!key) {
            earlyUserPulseTimers.forEach((id) => window.clearTimeout(id));
            earlyUserPulseTimers.clear();
            userPulseSeqs.value = {};
            djBeatMap.value = {};
            return;
        }
        clearTimerMapKey(earlyUserPulseTimers, key);
        clearMapKey(userPulseSeqs, key);
    };

    const onStatClick = (key: string) => {
        const activeRt = getActiveRuntime();
        if (activeRt) {
            activeRt.onStatClick(key);
            return;
        }
        // 未加载完整运行时前，轻点卡片仅触发本地视觉脉冲，不触发完整演奏包下载
        triggerEarlyUserPulse(key);
        if (options.isTouchMode()) {
            activeStatKey.value = activeStatKey.value === key ? null : key;
        }
    };

    const resumeAutoMelody = () => {
        if (engine) {
            resumeGlobalAutoMelody();
            return;
        }
        if (runtime) {
            runtime.resumeAutoMelody();
            return;
        }
        void ensureRuntime({ autoStart: false }).then((rt) => rt?.resumeAutoMelody());
    };

    const switchTrack = (delta?: unknown) => {
        if (engine) {
            switchGlobalTrack(delta);
            return;
        }
        if (runtime) {
            runtime.switchTrack(delta);
            return;
        }
        void ensureRuntime({ autoStart: false }).then((rt) => rt?.switchTrack(delta));
    };

    const setTimbreMode = (mode: HeroTimbreMode) => {
        if (engine) {
            setGlobalTimbreMode(mode);
            return;
        }
        timbreMode.value = mode;
        runtime?.setTimbreMode(mode);
    };

    const toggleSound = () => {
        if (engine) {
            toggleGlobalSound();
            return;
        }
        const next = !isAudioActive.value;
        if (next) hasActivatedAudio.value = true;
        setIosPlaybackSession(next);
        if (runtime) {
            runtime.toggleSound();
            return;
        }
        soundEnabled.value = next;
        autoSoundEnabled.value = next;
        if (next) {
            ensureAudioContext();
            void ensureRuntime({ autoStart: true });
        }
    };

    const onScrubStart = () => {
        isScrubbing.value = true;
    };

    const onScrubPreview = (ratio: number) => {
        const clamped = clampRatio(ratio);
        const activeRt = getActiveRuntime();
        if (activeRt) {
            activeRt.previewSeek(clamped);
            return;
        }
        progress.value = clamped;
    };

    const onScrubCommit = (ratio: number) => {
        if (engine) {
            seekGlobalRatio(ratio);
            return;
        }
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
        getActiveRuntime()?.startSequencer(delayMs);
    };

    const stopSequencer = () => {
        getActiveRuntime()?.stopSequencer();
    };

    onMounted(() => {
        if (typeof window === 'undefined') return;
        if (heroTarget) attachGlobalHeroTarget(heroTarget);
        stopAudioActiveWatch = watch(isAudioActive, (active) => {
            if (!active) isScrubbing.value = false;
        });
        window.addEventListener('keydown', onEarlyKeydown);
        attachEarlyOutsideListener();
    });

    onBeforeUnmount(() => {
        disposed = true;
        stopAudioActiveWatch?.();
        stopAudioActiveWatch = null;
        detachEarlyOutsideListener();
        earlyUserPulseTimers.forEach((id) => window.clearTimeout(id));
        earlyUserPulseTimers.clear();
        removeEarlyKeydown();
        if (heroTarget) {
            // 全站常驻模式：离开落地页仅解绑视觉目标，保留音频与运行时继续演奏
            detachGlobalHeroTarget(heroTarget);
            return;
        }
        runtime?.dispose();
        runtime = null;
        disposeIosPlaybackSession();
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
        timbreMode,
        isManualMode,
        soundEnabled,
        autoSoundEnabled,
        hasActivatedAudio,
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
        setTimbreMode,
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
