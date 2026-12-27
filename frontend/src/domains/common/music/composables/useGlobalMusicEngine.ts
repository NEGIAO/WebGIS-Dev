import { computed, effectScope, ref, watch, type ComputedRef, type EffectScope, type Ref, type WatchStopHandle } from 'vue';
import {
    globalMusicState,
    registerGlobalMusicActions,
    setGlobalMusicLaunchOrigin,
} from '../services/globalMusicBridge';
import type { HeroTrackSectionMarker, StatBeatVelocity } from '../data/trackCatalog';
import type { HeroTimbreMode } from '../data/timbres';

export interface GlobalHeroTarget {
    getKeys: () => string[];
    isReducedMotion: () => boolean;
    isTouchMode: () => boolean;
    hoveredStatKey: Ref<string | null>;
    isInView?: Ref<boolean>;
    stopPreview?: (clearBeats?: boolean, removeOutside?: boolean) => void;
}

export interface GlobalTrackViewMeta {
    id: string;
    titleKey: string;
    notes: readonly [string, string, string, string, string, string];
}

export interface GlobalBeatState {
    seq: number;
    velocity: StatBeatVelocity;
}

const DEFAULT_TRACK_VIEW: GlobalTrackViewMeta = Object.freeze({
    id: 'areYouLost',
    titleKey: 'landing.statTrackAreYouLost',
    notes: ['Do', 'Re', 'Mi', 'Sol', 'La', "Do'"] as const,
});

// 10ms / 8kHz / 单声道 / 16-bit 全零 PCM 静音 WAV，用于旧版 iOS / WKWebView 切至 playback 外放会话
const SILENT_WAV_DATA_URI =
    'data:audio/wav;base64,UklGRsQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YaAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

const isAppleMobileDevice = (): boolean => {
    if (typeof navigator === 'undefined') return false;
    const ua = navigator.userAgent || '';
    return /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
};

const clampRatio = (ratio: number): number =>
    Math.min(1, Math.max(0, Number.isFinite(ratio) ? ratio : 0));

const formatClockTime = (ms: number): string => {
    const totalSec = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
};

type SequencerRuntime = ReturnType<
    typeof import('../services/musicSequencerRuntime').createHeroStatSequencerRuntime
>;

interface EngineSingleton {
    activeStatKey: Ref<string | null>;
    userPulseSeqs: Ref<Record<string, number>>;
    djBeatMap: Ref<Record<string, GlobalBeatState>>;
    currentTrack: Ref<GlobalTrackViewMeta>;
    timbreMode: Ref<HeroTimbreMode>;
    isManualMode: Ref<boolean>;
    soundEnabled: Ref<boolean>;
    autoSoundEnabled: Ref<boolean>;
    hasActivatedAudio: Ref<boolean>;
    isPreviewFinished: Ref<boolean>;
    isLoadingFull: Ref<boolean>;
    isAudioActive: ComputedRef<boolean>;
    progress: Ref<number>;
    currentTimeMs: Ref<number>;
    totalDurationMs: Ref<number>;
    formattedCurrentTime: ComputedRef<string>;
    formattedTotalTime: ComputedRef<string>;
    currentSectionKey: Ref<string | null>;
    trackSections: Ref<readonly HeroTrackSectionMarker[]>;
    progressTickMarkers: ComputedRef<readonly HeroTrackSectionMarker[]>;
    isScrubbing: Ref<boolean>;
    heroInView: Ref<boolean>;
    hoveredStatProxy: Ref<string | null>;
    target: GlobalHeroTarget | null;
    audioCtx: AudioContext | null;
    silentUnlockAudio: HTMLAudioElement | null;
    runtime: SequencerRuntime | null;
    runtimePromise: Promise<SequencerRuntime | null> | null;
    /** 关闭播放器时递增；用于丢弃关闭后才到期的在途 runtime 动态导入 */
    runtimeEpoch: number;
    scope: EffectScope;
    stopSyncWatches: WatchStopHandle[];
    stopTargetWatches: WatchStopHandle[];
    disposed: boolean;
}

let singleton: EngineSingleton | null = null;

const setIosPlaybackSession = (engine: EngineSingleton, active: boolean) => {
    if (typeof navigator === 'undefined') return;
    let sessionHandled = false;
    const audioSession = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    if (audioSession && typeof audioSession.type === 'string') {
        try {
            audioSession.type = active ? 'playback' : 'auto';
            sessionHandled = true;
        } catch {
            // 部分 WKWebView 不允许写入 audioSession.type，回退静音 WAV 锚点
        }
    }
    if (sessionHandled) return;
    if (!active) {
        engine.silentUnlockAudio?.pause();
        return;
    }
    if (!isAppleMobileDevice() || typeof Audio !== 'function') return;
    try {
        if (!engine.silentUnlockAudio) {
            const el = new Audio(SILENT_WAV_DATA_URI);
            el.loop = true;
            el.preload = 'auto';
            el.volume = 1;
            (el as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
            el.setAttribute?.('playsinline', '');
            engine.silentUnlockAudio = el;
        }
        const playResult = engine.silentUnlockAudio.play();
        if (playResult && typeof playResult.catch === 'function') {
            void playResult.catch(() => {});
        }
    } catch {
        // 受限环境静默降级
    }
};

const ensureAudioContext = (engine: EngineSingleton): AudioContext | null => {
    if (typeof window === 'undefined') return null;
    try {
        const Ctor =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return null;
        if (!engine.audioCtx || engine.audioCtx.state === 'closed') engine.audioCtx = new Ctor();
        if (engine.audioCtx.state === 'suspended' || (engine.audioCtx.state as string) === 'interrupted') {
            void engine.audioCtx.resume().catch(() => {});
        }
        return engine.audioCtx;
    } catch {
        return null;
    }
};

const syncBridgeSnapshot = (engine: EngineSingleton) => {
    globalMusicState.isPlaying = engine.isAudioActive.value;
    globalMusicState.isLoading = engine.isLoadingFull.value;
    globalMusicState.trackId = engine.currentTrack.value.id;
    globalMusicState.trackTitleKey = engine.currentTrack.value.titleKey;
    globalMusicState.timbreMode = engine.timbreMode.value;
    globalMusicState.progress = engine.progress.value;
    globalMusicState.formattedCurrentTime = engine.formattedCurrentTime.value;
    globalMusicState.formattedTotalTime = engine.formattedTotalTime.value;
    globalMusicState.currentSectionKey = engine.currentSectionKey.value;
};

const createEngine = (): EngineSingleton => {
    const scope = effectScope(true);
    const activeStatKey = ref<string | null>(null);
    const userPulseSeqs = ref<Record<string, number>>({});
    const djBeatMap = ref<Record<string, GlobalBeatState>>({});
    const currentTrack = ref<GlobalTrackViewMeta>(DEFAULT_TRACK_VIEW);
    const timbreMode = ref<HeroTimbreMode>('auto');
    const isManualMode = ref(false);
    const soundEnabled = ref(false);
    const autoSoundEnabled = ref(false);
    const hasActivatedAudio = ref(false);
    const isPreviewFinished = ref(false);
    const isLoadingFull = ref(false);
    const progress = ref(0);
    const currentTimeMs = ref(0);
    const totalDurationMs = ref(0);
    const currentSectionKey = ref<string | null>(null);
    const trackSections = ref<readonly HeroTrackSectionMarker[]>([]);
    const isScrubbing = ref(false);

    // 独立于组件生命周期的 EffectScope：避免首次在 LandingHeroSection setup 内创建时随路由卸载销毁 computed/watch
    const reactiveState = scope.run(() => {
        const isAudioActive = computed(() =>
            isManualMode.value ? soundEnabled.value : soundEnabled.value && autoSoundEnabled.value,
        );
        const progressTickMarkers = computed(() =>
            trackSections.value.filter((sec) => sec.ratio > 0.01),
        );
        const formattedCurrentTime = computed(() => formatClockTime(currentTimeMs.value));
        const formattedTotalTime = computed(() => formatClockTime(totalDurationMs.value));
        return { isAudioActive, progressTickMarkers, formattedCurrentTime, formattedTotalTime };
    })!;

    const engine: EngineSingleton = {
        activeStatKey,
        userPulseSeqs,
        djBeatMap,
        currentTrack,
        timbreMode,
        isManualMode,
        soundEnabled,
        autoSoundEnabled,
        hasActivatedAudio,
        isPreviewFinished,
        isLoadingFull,
        isAudioActive: reactiveState.isAudioActive,
        progress,
        currentTimeMs,
        totalDurationMs,
        formattedCurrentTime: reactiveState.formattedCurrentTime,
        formattedTotalTime: reactiveState.formattedTotalTime,
        currentSectionKey,
        trackSections,
        progressTickMarkers: reactiveState.progressTickMarkers,
        isScrubbing,
        heroInView: ref(false),
        hoveredStatProxy: ref<string | null>(null),
        target: null,
        audioCtx: null,
        silentUnlockAudio: null,
        runtime: null,
        runtimePromise: null,
        runtimeEpoch: 0,
        scope,
        stopSyncWatches: [],
        stopTargetWatches: [],
        disposed: false,
    };

    scope.run(() => {
        engine.stopSyncWatches.push(
            watch(
                [
                    engine.isAudioActive,
                    isLoadingFull,
                    () => currentTrack.value.id,
                    () => currentTrack.value.titleKey,
                    timbreMode,
                    progress,
                    engine.formattedCurrentTime,
                    engine.formattedTotalTime,
                    currentSectionKey,
                ],
                () => syncBridgeSnapshot(engine),
                { immediate: true },
            ),
            watch(engine.isAudioActive, (active) => {
                if (!active) isScrubbing.value = false;
            }),
        );
    });

    registerGlobalMusicActions({
        togglePlay: () => {
            if (!engine.isAudioActive.value && engine.isManualMode.value) {
                resumeGlobalAutoMelody();
            }
            toggleGlobalSound();
        },
        prevTrack: () => switchGlobalTrack(-1),
        nextTrack: () => switchGlobalTrack(1),
        close: () => closeGlobalMusic(),
        selectTimbre: (mode) => setGlobalTimbreMode(mode as HeroTimbreMode),
    });

    return engine;
};

export const getGlobalMusicEngine = (): EngineSingleton => {
    if (!singleton || singleton.disposed) {
        singleton = createEngine();
    }
    return singleton;
};

export const ensureGlobalRuntime = (mountOpts?: { autoStart?: boolean }): Promise<SequencerRuntime | null> => {
    const engine = getGlobalMusicEngine();
    if (engine.runtime) return Promise.resolve(engine.runtime);
    if (engine.disposed) return Promise.resolve(null);
    engine.target?.stopPreview?.(true, true);
    if (!engine.runtimePromise) {
        const epoch = engine.runtimeEpoch;
        engine.isLoadingFull.value = true;
        // 开声路径与 runtime 分片并行预热合成器分片，避免 runtime 挂载后再串行下载
        if (engine.soundEnabled.value) {
            void import('../services/synth/pianoSynth').catch(() => {});
        }
        engine.runtimePromise = import('../services/musicSequencerRuntime')
            .then(({ createHeroStatSequencerRuntime }) => {
                // 关闭播放器（epoch 变更）后到期的导入直接丢弃，避免挂载僵尸 runtime
                if (engine.disposed || engine.runtimeEpoch !== epoch) return null;
                const instance = createHeroStatSequencerRuntime({
                    activeStatKey: engine.activeStatKey,
                    userPulseSeqs: engine.userPulseSeqs,
                    djBeatMap: engine.djBeatMap,
                    currentTrack: engine.currentTrack,
                    timbreMode: engine.timbreMode,
                    isManualMode: engine.isManualMode,
                    soundEnabled: engine.soundEnabled,
                    autoSoundEnabled: engine.autoSoundEnabled,
                    isAudioActive: engine.isAudioActive,
                    progress: engine.progress,
                    currentTimeMs: engine.currentTimeMs,
                    totalDurationMs: engine.totalDurationMs,
                    currentSectionKey: engine.currentSectionKey,
                    trackSections: engine.trackSections,
                    isScrubbing: engine.isScrubbing,
                    options: {
                        getKeys: () => engine.target?.getKeys() ?? [],
                        isReducedMotion: () => engine.target?.isReducedMotion() ?? false,
                        isTouchMode: () => engine.target?.isTouchMode() ?? false,
                        hoveredStatKey: engine.hoveredStatProxy,
                        isInView: engine.heroInView,
                    },
                    ensureAudioContext: () => ensureAudioContext(engine),
                    onPlaybackSessionChange: (active) => setIosPlaybackSession(engine, active),
                });
                engine.runtime = instance;
                const shouldAutoStart = mountOpts?.autoStart !== false && engine.isAudioActive.value;
                engine.scope.run(() => {
                    instance.mount(shouldAutoStart ? 60 : 180, { autoStart: shouldAutoStart });
                });
                return instance;
            })
            .catch(() => {
                if (engine.runtimeEpoch !== epoch) return null;
                engine.runtimePromise = null;
                if (!engine.runtime) {
                    const attemptedPlayback = engine.soundEnabled.value || engine.autoSoundEnabled.value;
                    engine.soundEnabled.value = false;
                    engine.autoSoundEnabled.value = false;
                    engine.isManualMode.value = false;
                    if (attemptedPlayback) {
                        engine.isPreviewFinished.value = false;
                        engine.hasActivatedAudio.value = false;
                        globalMusicState.active = false;
                        setIosPlaybackSession(engine, false);
                        setGlobalMusicLaunchOrigin(null);
                    }
                }
                return null;
            })
            .finally(() => {
                if (engine.runtimeEpoch === epoch) engine.isLoadingFull.value = false;
            });
    }
    return engine.runtimePromise;
};

export const attachGlobalHeroTarget = (target: GlobalHeroTarget): void => {
    const engine = getGlobalMusicEngine();
    engine.stopTargetWatches.forEach((stop) => stop());
    engine.stopTargetWatches = [];
    engine.target = target;
    engine.hoveredStatProxy.value = target.hoveredStatKey.value;
    engine.heroInView.value = target.isInView?.value ?? true;
    engine.scope.run(() => {
        engine.stopTargetWatches.push(
            watch(target.hoveredStatKey, (val) => {
                engine.hoveredStatProxy.value = val;
            }),
        );
        if (target.isInView) {
            engine.stopTargetWatches.push(
                watch(target.isInView, (val) => {
                    engine.heroInView.value = val;
                }),
            );
        }
    });
};

export const detachGlobalHeroTarget = (target: GlobalHeroTarget): void => {
    const engine = singleton;
    if (!engine || engine.target !== target) return;
    engine.stopTargetWatches.forEach((stop) => stop());
    engine.stopTargetWatches = [];
    engine.target = null;
    engine.hoveredStatProxy.value = null;
    engine.heroInView.value = false;
    engine.activeStatKey.value = null;
    engine.userPulseSeqs.value = {};
    engine.djBeatMap.value = {};
};

export const toggleGlobalSound = (): void => {
    const engine = getGlobalMusicEngine();
    const next = !engine.isAudioActive.value;
    if (next) {
        engine.hasActivatedAudio.value = true;
        globalMusicState.active = true;
    }
    setIosPlaybackSession(engine, next);
    if (engine.runtime) {
        engine.runtime.toggleSound();
        return;
    }
    engine.soundEnabled.value = next;
    engine.autoSoundEnabled.value = next;
    if (next) {
        ensureAudioContext(engine);
        void ensureGlobalRuntime({ autoStart: true });
    }
};

export const switchGlobalTrack = (delta?: unknown): void => {
    const engine = getGlobalMusicEngine();
    if (engine.runtime) {
        engine.runtime.switchTrack(delta);
        return;
    }
    void ensureGlobalRuntime({ autoStart: false }).then((rt) => rt?.switchTrack(delta));
};

export const setGlobalTimbreMode = (mode: HeroTimbreMode): void => {
    const engine = getGlobalMusicEngine();
    engine.timbreMode.value = mode;
    engine.runtime?.setTimbreMode(mode);
};

export const resumeGlobalAutoMelody = (): void => {
    const engine = getGlobalMusicEngine();
    if (engine.runtime) {
        engine.runtime.resumeAutoMelody();
        return;
    }
    void ensureGlobalRuntime({ autoStart: false }).then((rt) => rt?.resumeAutoMelody());
};

export const seekGlobalRatio = (ratio: number): void => {
    const engine = getGlobalMusicEngine();
    const clamped = clampRatio(ratio);
    engine.isScrubbing.value = false;
    if (engine.runtime) {
        engine.runtime.seekToRatio(clamped);
        return;
    }
    void ensureGlobalRuntime({ autoStart: false }).then((rt) => rt?.seekToRatio(clamped));
};

export const closeGlobalMusic = (): void => {
    const engine = singleton;
    if (!engine) {
        globalMusicState.active = false;
        return;
    }
    if (engine.isAudioActive.value) {
        toggleGlobalSound();
    } else {
        engine.soundEnabled.value = false;
        engine.autoSoundEnabled.value = false;
        setIosPlaybackSession(engine, false);
    }
    engine.isManualMode.value = false;
    // 彻底回收运行时：释放其 document/window 监听与调度定时器，并让落地页 15s 预览可重新开始
    engine.runtimeEpoch += 1;
    engine.runtime?.dispose();
    engine.runtime = null;
    engine.runtimePromise = null;
    engine.isLoadingFull.value = false;
    engine.progress.value = 0;
    engine.currentTimeMs.value = 0;
    engine.currentSectionKey.value = null;
    engine.isScrubbing.value = false;
    engine.isPreviewFinished.value = false;
    engine.hasActivatedAudio.value = false;
    globalMusicState.active = false;
    setGlobalMusicLaunchOrigin(null);
};

export const resetGlobalMusicEngineForTest = (): void => {
    const engine = singleton;
    if (!engine) return;
    engine.disposed = true;
    engine.stopSyncWatches.forEach((stop) => stop());
    engine.stopTargetWatches.forEach((stop) => stop());
    engine.stopSyncWatches = [];
    engine.stopTargetWatches = [];
    engine.runtime?.dispose();
    engine.runtime = null;
    engine.scope.stop();
    setIosPlaybackSession(engine, false);
    if (engine.silentUnlockAudio) {
        try {
            engine.silentUnlockAudio.pause();
            engine.silentUnlockAudio.removeAttribute?.('src');
            engine.silentUnlockAudio.load?.();
        } catch {
            // 忽略已释放节点
        }
        engine.silentUnlockAudio = null;
    }
    if (engine.audioCtx) {
        void engine.audioCtx.close().catch(() => {});
        engine.audioCtx = null;
    }
    singleton = null;
};
