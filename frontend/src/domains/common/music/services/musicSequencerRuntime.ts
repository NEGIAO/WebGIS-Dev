import { watch, type ComputedRef, type Ref, type WatchStopHandle } from 'vue';
import {
    buildHeroTrackTimeline,
    findSectionKeyForStep,
    findStepForTimeMs,
    HERO_MELODY_TRACKS,
    STAT_KEY_BINDINGS,
    type HeroTimbreMode,
    type HeroTrackId,
    type HeroTrackSectionMarker,
    type HeroTrackSpec,
    type HeroTrackTimeline,
    type ScoreEvent,
    type StatBeatVelocity,
} from '../data/trackCatalog';

export interface StatBeatStateRuntime {
    seq: number;
    velocity: StatBeatVelocity;
}

export interface HeroTrackViewMetaRuntime {
    id: string;
    titleKey: string;
    notes: readonly [string, string, string, string, string, string];
}

export interface HeroStatSequencerRuntimeParams {
    activeStatKey: Ref<string | null>;
    userPulseSeqs: Ref<Record<string, number>>;
    djBeatMap: Ref<Record<string, StatBeatStateRuntime>>;
    currentTrack: Ref<HeroTrackViewMetaRuntime>;
    timbreMode?: Ref<HeroTimbreMode>;
    isManualMode: Ref<boolean>;
    soundEnabled: Ref<boolean>;
    autoSoundEnabled: Ref<boolean>;
    isAudioActive: ComputedRef<boolean>;
    progress: Ref<number>;
    currentTimeMs: Ref<number>;
    totalDurationMs: Ref<number>;
    currentSectionKey: Ref<string | null>;
    trackSections: Ref<readonly HeroTrackSectionMarker[]>;
    isScrubbing: Ref<boolean>;
    options: {
        getKeys: () => string[];
        isReducedMotion: () => boolean;
        isTouchMode: () => boolean;
        hoveredStatKey: Ref<string | null>;
        isInView?: Ref<boolean>;
    };
    ensureAudioContext: () => AudioContext | null;
    onPlaybackSessionChange?: (active: boolean) => void;
}

const SCORE_MAPS = new Map<HeroTrackId, Map<number, ScoreEvent>>();
const TRACK_TIMELINES = new Map<HeroTrackId, HeroTrackTimeline>();
for (const track of HERO_MELODY_TRACKS) {
    const map = new Map<number, ScoreEvent>();
    for (const event of track.score) {
        map.set(event.step, event);
    }
    SCORE_MAPS.set(track.id, map);
    TRACK_TIMELINES.set(track.id, buildHeroTrackTimeline(track));
}

const DEFAULT_HOLD_BY_VELOCITY: Record<StatBeatVelocity, number> = {
    soft: 380,
    mid: 460,
    accent: 560,
};

const LOOKAHEAD_INTERVAL_MS = 25;
const LOOKAHEAD_WINDOW_SEC = 0.12;

const isEditableTarget = (target: EventTarget | null): boolean => {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
};

export function createHeroStatSequencerRuntime(params: HeroStatSequencerRuntimeParams) {
    const {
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
        onPlaybackSessionChange,
    } = params;

    let trackIndex = 0;
    let pulseCounter = 0;
    let beatCounter = 0;
    let currentStep = 0;
    let hasWrapped = false;
    let stepTimer: number | null = null;
    let lookaheadTimer: number | null = null;
    let nextNoteTime = 0;
    let lastProgressPushAt = 0;
    let synthModule: typeof import('./synth/pianoSynth') | null = null;
    let synthPromise: Promise<typeof import('./synth/pianoSynth')> | null = null;
    let stopViewWatch: WatchStopHandle | null = null;
    let disposed = false;
    const userPulseTimers = new Map<string, number>();
    const beatClearTimers = new Map<string, number>();
    const strumTimers = new Set<number>();
    const userMuteUntil = new Map<string, number>();

    const getActiveSpec = (): HeroTrackSpec => HERO_MELODY_TRACKS[trackIndex] ?? HERO_MELODY_TRACKS[0];
    const getActiveTimeline = (): HeroTrackTimeline => {
        const track = getActiveSpec();
        return TRACK_TIMELINES.get(track.id) ?? buildHeroTrackTimeline(track);
    };

    const updateProgressAtMs = (ms: number, stepHint?: number, force = false) => {
        if (isScrubbing.value || (!force && !isAudioActive.value)) return;
        const now = Date.now();
        if (!force && now - lastProgressPushAt < 75) return;
        lastProgressPushAt = now;
        const timeline = getActiveTimeline();
        const total = timeline.totalDurationMs;
        const clamped = total > 0 ? Math.min(Math.max(0, ms), total) : 0;
        const step = stepHint ?? findStepForTimeMs(timeline, clamped);
        progress.value = total > 0 ? clamped / total : 0;
        currentTimeMs.value = clamped;
        currentSectionKey.value = findSectionKeyForStep(timeline.sections, step);
    };

    const syncTrackTimelineMeta = () => {
        const timeline = getActiveTimeline();
        totalDurationMs.value = timeline.totalDurationMs;
        trackSections.value = timeline.sections;
        updateProgressAtMs(timeline.stepOffsetsMs[currentStep] ?? 0, currentStep, true);
    };

    const isInView = (): boolean => options.isInView?.value ?? true;
    const isAutoAudioEnabled = (): boolean => autoSoundEnabled.value && soundEnabled.value;

    const canRunSequencer = (): boolean => {
        if (typeof window === 'undefined' || isManualMode.value) return false;
        // 开启声音后只要引擎未关闭就跨路由与跨标签页持续演奏（后台仅清视觉节拍）
        if (isAutoAudioEnabled()) return true;
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return false;
        return isInView() && !options.isReducedMotion();
    };

    const getHardwareClock = (): AudioContext | null => {
        if (!isAutoAudioEnabled() || !synthModule) return null;
        if (typeof window.setInterval !== 'function' || typeof window.clearInterval !== 'function') return null;
        const ctx = ensureAudioContext();
        if (!ctx || ctx.state !== 'running' || typeof ctx.currentTime !== 'number' || !Number.isFinite(ctx.currentTime)) {
            return null;
        }
        return ctx;
    };

    const clearMapKey = <T,>(mapRef: Ref<Record<string, T>>, key: string) => {
        if (!(key in mapRef.value)) return;
        const next = { ...mapRef.value };
        delete next[key];
        mapRef.value = next;
    };

    const clearTimerEntry = (timers: Map<string, number>, key: string) => {
        const id = timers.get(key);
        if (id !== undefined) {
            window.clearTimeout(id);
            timers.delete(key);
        }
    };

    const loadSynth = (): Promise<typeof import('./synth/pianoSynth')> => {
        if (!synthPromise) {
            synthPromise = import('./synth/pianoSynth').then((mod) => {
                synthModule = mod;
                return mod;
            });
        }
        return synthPromise;
    };

    const isResumableCtx = (ctx: AudioContext | null | undefined): boolean =>
        Boolean(ctx && (ctx.state === 'suspended' || (ctx.state as string) === 'interrupted'));

    const playNoteTone = (
        padIdx: number,
        velocity: StatBeatVelocity = 'mid',
        opts?: { freqOverride?: number; durationSec?: number; isBass?: boolean; startAt?: number; gainScale?: number },
    ) => {
        if (!soundEnabled.value || typeof window === 'undefined') return;
        const track = getActiveSpec();
        const freq = opts?.freqOverride ?? track.frequencies[padIdx];
        if (!freq) return;
        try {
            const ctx = ensureAudioContext();
            if (!ctx) return;
            const invoke = (mod: typeof import('./synth/pianoSynth')) => {
                if (!disposed && soundEnabled.value && ctx.state === 'running') {
                    const effectiveTimbre = !timbreMode || timbreMode.value === 'auto' ? track.timbre : timbreMode.value;
                    mod.muteHeroSynth(ctx, false);
                    mod.playHeroSynthNote(ctx, effectiveTimbre, freq, velocity, opts);
                }
            };
            const playReady = () => {
                if (synthModule) invoke(synthModule);
                else void loadSynth().then(invoke).catch(() => { synthPromise = null; });
            };
            if (ctx.state === 'running') playReady();
            else if (isResumableCtx(ctx) && typeof ctx.resume === 'function') {
                void ctx.resume().then(playReady).catch(() => {});
            }
        } catch {
            // 受限/无音频环境静默降级
        }
    };

    const clearStatPulse = (key?: string) => {
        if (!key) {
            userPulseTimers.forEach((id) => window.clearTimeout(id));
            userPulseTimers.clear();
            beatClearTimers.forEach((id) => window.clearTimeout(id));
            beatClearTimers.clear();
            userPulseSeqs.value = {};
            djBeatMap.value = {};
            return;
        }
        clearTimerEntry(userPulseTimers, key);
        clearMapKey(userPulseSeqs, key);
    };

    const clearVisualBeats = () => {
        beatClearTimers.forEach((id) => window.clearTimeout(id));
        beatClearTimers.clear();
        djBeatMap.value = {};
    };

    const stopSequencer = () => {
        if (stepTimer !== null) {
            window.clearTimeout(stepTimer);
            stepTimer = null;
        }
        if (lookaheadTimer !== null && typeof window.clearInterval === 'function') {
            window.clearInterval(lookaheadTimer);
            lookaheadTimer = null;
        }
        hasWrapped = false;
        strumTimers.forEach((id) => window.clearTimeout(id));
        strumTimers.clear();
        clearVisualBeats();
    };

    const emitVisualBeat = (key: string, velocity: StatBeatVelocity, holdMs: number) => {
        if (!canRunSequencer() || !isInView() || options.isReducedMotion() || options.hoveredStatKey.value === key) {
            return;
        }
        if (isAutoAudioEnabled() && ensureAudioContext()?.state !== 'running') return;
        if (Date.now() < (userMuteUntil.get(key) ?? 0)) return;
        beatCounter += 1;
        djBeatMap.value = {
            ...djBeatMap.value,
            [key]: { seq: beatCounter, velocity },
        };
        clearTimerEntry(beatClearTimers, key);
        const id = window.setTimeout(() => {
            beatClearTimers.delete(key);
            clearMapKey(djBeatMap, key);
        }, holdMs);
        beatClearTimers.set(key, id);
    };

    const triggerPad = (
        key: string,
        padIdx: number,
        velocity: StatBeatVelocity,
        holdMs: number,
        toneOpts?: { freqOverride?: number; durationSec?: number },
    ) => {
        if (!canRunSequencer()) return;
        if (Date.now() < (userMuteUntil.get(key) ?? 0)) return;
        if (isAutoAudioEnabled()) {
            playNoteTone(padIdx, velocity, toneOpts);
        }
        emitVisualBeat(key, velocity, holdMs);
    };

    const scheduleVisualDelayed = (key: string, velocity: StatBeatVelocity, holdMs: number, delayMs: number) => {
        if (!isInView() || options.isReducedMotion()) return;
        if (delayMs <= 4) {
            emitVisualBeat(key, velocity, holdMs);
            return;
        }
        const id = window.setTimeout(() => {
            strumTimers.delete(id);
            emitVisualBeat(key, velocity, holdMs);
        }, delayMs);
        strumTimers.add(id);
    };

    const playStep = (step: number, scheduledAt?: number, hwCtx?: AudioContext) => {
        const track = getActiveSpec();
        const event = SCORE_MAPS.get(track.id)?.get(step);
        if (!event) return;

        // 完整复调双手钢琴音符路径（优先使用 hardware lookahead startAt 精准排程）
        if (event.voices?.length && isAutoAudioEnabled()) {
            for (const voice of event.voices) {
                const startAt = scheduledAt !== undefined ? scheduledAt + (voice.delaySec ?? 0) : undefined;
                if (scheduledAt !== undefined || !voice.delaySec) {
                    playNoteTone(0, event.velocity, { freqOverride: voice.freq, durationSec: voice.durationSec, isBass: voice.isBass, gainScale: voice.gain, startAt });
                } else {
                    const id = window.setTimeout(() => {
                        strumTimers.delete(id);
                        playNoteTone(0, event.velocity, { freqOverride: voice.freq, durationSec: voice.durationSec, isBass: voice.isBass, gainScale: voice.gain });
                    }, Math.round(voice.delaySec * 1000));
                    strumTimers.add(id);
                }
            }
        } else if (event.bassFreqs?.length && isAutoAudioEnabled()) {
            const bassDurationSec = ((event.stepMs ?? track.stepMs) * 8.2) / 1000;
            for (const bassFreq of event.bassFreqs) {
                playNoteTone(0, 'soft', { freqOverride: bassFreq, durationSec: bassDurationSec, isBass: true, startAt: scheduledAt });
            }
        }

        const keys = options.getKeys();
        const stepMs = event.stepMs ?? track.stepMs;
        const holdScale = event.velocity === 'accent' ? 0.9 : event.velocity === 'mid' ? 0.8 : 0.72;
        const holdMs =
            event.holdMs ??
            Math.max(125, Math.min(DEFAULT_HOLD_BY_VELOCITY[event.velocity], Math.round(stepMs * holdScale)));
        const strum = event.strumMs ?? 0;
        const toneOpts =
            event.durationSteps || event.freqOverride
                ? {
                      freqOverride: event.freqOverride,
                      durationSec: event.durationSteps
                          ? ((event.durationSteps * stepMs) / 1000) * 1.25
                          : undefined,
                  }
                : undefined;

        const baseVisualDelayMs =
            hwCtx && scheduledAt !== undefined ? Math.max(0, Math.round((scheduledAt - hwCtx.currentTime) * 1000)) : 0;

        event.pads.forEach((padIdx, order) => {
            const key = keys[padIdx];
            if (!key) return;
            const delay = strum * order;
            if (event.voices?.length) {
                scheduleVisualDelayed(key, event.velocity, holdMs, baseVisualDelayMs + delay);
                return;
            }
            if (hwCtx && scheduledAt !== undefined) {
                if (isAutoAudioEnabled()) playNoteTone(padIdx, event.velocity, { ...toneOpts, startAt: scheduledAt + delay / 1000 });
                scheduleVisualDelayed(key, event.velocity, holdMs, baseVisualDelayMs + delay);
                return;
            }
            if (delay <= 0) {
                triggerPad(key, padIdx, event.velocity, holdMs, toneOpts);
                return;
            }
            const id = window.setTimeout(() => {
                strumTimers.delete(id);
                triggerPad(key, padIdx, event.velocity, holdMs, toneOpts);
            }, delay);
            strumTimers.add(id);
        });
    };

    const getStepDurationMs = (track: HeroTrackSpec, step: number): number =>
        TRACK_TIMELINES.get(track.id)?.stepDurationsMs[step] ?? track.stepMs;

    const resetToTrack = (nextIdx: number) => {
        trackIndex = nextIdx;
        currentTrack.value = getActiveSpec();
        currentStep = 0;
        hasWrapped = false;
        userMuteUntil.clear();
        clearVisualBeats();
        syncTrackTimelineMeta();
    };
    const advanceToNextTrackAfterFinish = () => resetToTrack((trackIndex + 1) % HERO_MELODY_TRACKS.length);

    const runLookaheadTick = () => {
        if (!canRunSequencer()) { stopSequencer(); return; }
        const hwCtx = getHardwareClock();
        if (!hwCtx) {
            if (lookaheadTimer !== null && typeof window.clearInterval === 'function') {
                window.clearInterval(lookaheadTimer);
                lookaheadTimer = null;
            }
            scheduleNextStep(120);
            return;
        }
        // 后台标签页定时器会被节流到 ~1000ms，放宽 lookahead 保证音频无缝连续
        const lookaheadSec = typeof document !== 'undefined' && document.visibilityState === 'hidden' ? 1.35 : LOOKAHEAD_WINDOW_SEC;
        // 页面挂起恢复后如果时钟滞后过多，直接对齐当下，避免连串补音
        if (nextNoteTime < hwCtx.currentTime - 0.35) nextNoteTime = hwCtx.currentTime + 0.04;
        while (nextNoteTime < hwCtx.currentTime + lookaheadSec) {
            const track = getActiveSpec();
            const playedStep = currentStep;
            playStep(playedStep, nextNoteTime, hwCtx);
            nextNoteTime += getStepDurationMs(track, playedStep) / 1000;
            if (playedStep + 1 >= track.totalSteps) {
                if (isAutoAudioEnabled()) { advanceToNextTrackAfterFinish(); nextNoteTime += 0.55; break; }
                hasWrapped = true;
                currentStep = 0;
            } else currentStep = playedStep + 1;
        }
        const timeline = getActiveTimeline();
        if (timeline.totalDurationMs > 0) {
            const rawMs = (timeline.stepOffsetsMs[currentStep] ?? 0) - Math.max(0, (nextNoteTime - hwCtx.currentTime) * 1000);
            if (rawMs < 0) updateProgressAtMs(hasWrapped ? ((rawMs % timeline.totalDurationMs) + timeline.totalDurationMs) % timeline.totalDurationMs : 0);
            else { if (currentStep > 0) hasWrapped = false; updateProgressAtMs(rawMs % timeline.totalDurationMs); }
        }
    };

    const scheduleNextStep = (delayMs: number) => {
        if (!canRunSequencer()) return;
        const hwCtx = getHardwareClock();
        if (hwCtx) {
            if (stepTimer !== null) { window.clearTimeout(stepTimer); stepTimer = null; }
            if (lookaheadTimer === null) {
                nextNoteTime = hwCtx.currentTime + Math.max(0.03, Math.min(0.25, delayMs / 1000));
                lookaheadTimer = window.setInterval(runLookaheadTick, LOOKAHEAD_INTERVAL_MS);
                runLookaheadTick();
            }
            return;
        }
        if (stepTimer !== null) window.clearTimeout(stepTimer);
        // timer 与 hardware lookahead 互斥：AudioContext 挂起/恢复竞态下避免双调度器叠音
        if (lookaheadTimer !== null && typeof window.clearInterval === 'function') {
            window.clearInterval(lookaheadTimer);
            lookaheadTimer = null;
        }
        stepTimer = window.setTimeout(() => {
            stepTimer = null;
            if (!canRunSequencer()) return;
            const track = getActiveSpec();
            const playedStep = currentStep;
            updateProgressAtMs(getActiveTimeline().stepOffsetsMs[playedStep] ?? 0, playedStep);
            playStep(playedStep);
            if (playedStep + 1 >= track.totalSteps && isAutoAudioEnabled()) { advanceToNextTrackAfterFinish(); scheduleNextStep(550); return; }
            currentStep = (playedStep + 1) % track.totalSteps;
            scheduleNextStep(getStepDurationMs(track, playedStep));
        }, delayMs);
    };

    const startSequencer = (delayMs = 520) => {
        if (!canRunSequencer()) return;
        scheduleNextStep(delayMs);
    };

    const triggerUserPad = (key: string, padIdx?: number, opts?: { playTone?: boolean }) => {
        pulseCounter += 1;
        userPulseSeqs.value = { ...userPulseSeqs.value, [key]: pulseCounter };
        clearTimerEntry(beatClearTimers, key);
        clearMapKey(djBeatMap, key);
        clearTimerEntry(userPulseTimers, key);
        const id = window.setTimeout(() => {
            userPulseTimers.delete(key);
            clearMapKey(userPulseSeqs, key);
        }, 680);
        userPulseTimers.set(key, id);
        if (opts?.playTone && padIdx !== undefined) {
            playNoteTone(padIdx, 'mid');
        }
    };

    const previewSeek = (ratio: number) => {
        const timeline = getActiveTimeline();
        const clamped = Math.min(1, Math.max(0, Number.isFinite(ratio) ? ratio : 0));
        const targetMs = clamped * timeline.totalDurationMs;
        const targetStep = findStepForTimeMs(timeline, targetMs);
        progress.value = clamped;
        currentTimeMs.value = targetMs;
        currentSectionKey.value = findSectionKeyForStep(timeline.sections, targetStep);
    };

    const seekToRatio = (ratio: number) => {
        const timeline = getActiveTimeline();
        const clamped = Math.min(0.9999, Math.max(0, Number.isFinite(ratio) ? ratio : 0));
        const targetMs = clamped * timeline.totalDurationMs;
        const targetStep = findStepForTimeMs(timeline, targetMs);
        currentStep = targetStep;
        hasWrapped = false;
        synthModule?.cutHeroSynthTail(ensureAudioContext());
        const actualMs = timeline.stepOffsetsMs[targetStep] ?? targetMs;
        progress.value = timeline.totalDurationMs > 0 ? actualMs / timeline.totalDurationMs : 0;
        currentTimeMs.value = actualMs;
        currentSectionKey.value = findSectionKeyForStep(timeline.sections, targetStep);
        strumTimers.forEach((id) => window.clearTimeout(id));
        strumTimers.clear();
        clearVisualBeats();
        if (isManualMode.value) {
            isManualMode.value = false;
            userMuteUntil.clear();
        }
        if (!canRunSequencer()) return;
        const hwCtx = getHardwareClock();
        if (lookaheadTimer !== null && hwCtx) {
            nextNoteTime = hwCtx.currentTime + 0.04;
            runLookaheadTick();
            return;
        }
        if (stepTimer !== null) {
            window.clearTimeout(stepTimer);
            stepTimer = null;
        }
        startSequencer(50);
    };

    const resumeAutoMelody = () => {
        isManualMode.value = false;
        userMuteUntil.clear();
        currentStep = 0;
        hasWrapped = false;
        updateProgressAtMs(0, 0, true);
        startSequencer(260);
    };

    const switchTrack = (delta?: unknown) => {
        const step = typeof delta === 'number' && Number.isFinite(delta) ? Math.trunc(delta) : 1;
        const len = HERO_MELODY_TRACKS.length;
        synthModule?.cutHeroSynthTail(ensureAudioContext());
        stopSequencer();
        resetToTrack((((trackIndex + step) % len) + len) % len);
        if (!isManualMode.value) startSequencer(180);
    };

    const startAutoAudioWhenReady = (): AudioContext | null => {
        const ctx = ensureAudioContext();
        synthModule?.muteHeroSynth(ctx, false);
        const ready = isResumableCtx(ctx) && typeof ctx!.resume === 'function'
            ? ctx!.resume().catch(() => {})
            : Promise.resolve();
        void Promise.all([loadSynth(), ready])
            .then(() => {
                if (!disposed && isAutoAudioEnabled() && !isManualMode.value && canRunSequencer()) {
                    synthModule?.muteHeroSynth(ctx, false);
                    scheduleNextStep(40);
                }
            })
            .catch(() => { synthPromise = null; });
        return ctx;
    };

    const setTimbreMode = (mode: HeroTimbreMode) => { if (timbreMode) timbreMode.value = mode; synthModule?.cutHeroSynthTail(ensureAudioContext()); };
    const toggleSound = () => {
        const next = !isAudioActive.value;
        soundEnabled.value = next;
        autoSoundEnabled.value = next;
        if (next) {
            if (stepTimer !== null) { window.clearTimeout(stepTimer); stepTimer = null; }
            syncTrackTimelineMeta();
            const ctx = startAutoAudioWhenReady();
            if (ctx?.state === 'running' && !isManualMode.value && stepTimer === null && lookaheadTimer === null && canRunSequencer()) {
                startSequencer(180);
            }
        } else {
            synthModule?.muteHeroSynth(ensureAudioContext(), true);
            if (lookaheadTimer !== null && typeof window.clearInterval === 'function') {
                window.clearInterval(lookaheadTimer);
                lookaheadTimer = null;
            }
            if (!canRunSequencer()) stopSequencer();
            else if (stepTimer === null) scheduleNextStep(180);
        }
    };

    const onVisibilityChange = () => {
        if (document.visibilityState === 'hidden') {
            if (isAutoAudioEnabled()) {
                clearVisualBeats();
                return;
            }
            synthModule?.muteHeroSynth(ensureAudioContext(), true);
            onPlaybackSessionChange?.(false);
            stopSequencer();
        } else if (canRunSequencer()) {
            if (isAudioActive.value) onPlaybackSessionChange?.(true);
            synthModule?.muteHeroSynth(ensureAudioContext(), false);
            if (stepTimer === null && lookaheadTimer === null) {
                startSequencer(420);
            }
        }
    };

    const onKeydown = (event: KeyboardEvent) => {
        if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
        if (isEditableTarget(event.target)) return;
        if (event.key === 'Escape' && isManualMode.value) {
            resumeAutoMelody();
            return;
        }
        if (!isInView() && !(isManualMode.value && isAudioActive.value)) return;
        const padIdx = STAT_KEY_BINDINGS.indexOf(event.key as (typeof STAT_KEY_BINDINGS)[number]);
        if (padIdx === -1) return;
        const key = options.getKeys()[padIdx];
        if (!key) return;
        isManualMode.value = true;
        stopSequencer();
        triggerUserPad(key, padIdx, { playTone: true });
    };

    const onStatClick = (key: string) => {
        const padIdx = options.getKeys().indexOf(key);
        if (options.isTouchMode() && !isManualMode.value) {
            isManualMode.value = true;
            stopSequencer();
        } else if (!isManualMode.value) {
            userMuteUntil.set(key, Date.now() + 720);
        }
        triggerUserPad(key, padIdx >= 0 ? padIdx : undefined, { playTone: true });
        if (options.isTouchMode()) {
            activeStatKey.value = activeStatKey.value === key ? null : key;
        }
    };

    const handleOutsideStatPointerDown = (event: PointerEvent) => {
        if (!activeStatKey.value) return;
        const target = event.target as HTMLElement | null;
        if (!target?.closest('.stat-item')) {
            activeStatKey.value = null;
        }
    };

    const mount = (initialDelayMs = 520, mountOpts?: { autoStart?: boolean }) => {
        if (disposed) return;
        document.addEventListener('pointerdown', handleOutsideStatPointerDown);
        document.addEventListener('visibilitychange', onVisibilityChange);
        window.addEventListener('keydown', onKeydown);
        if (options.isInView) {
            stopViewWatch = watch(
                () => options.isInView?.value,
                (visible) => {
                    if (visible === false) {
                        if (isAutoAudioEnabled()) {
                            clearVisualBeats();
                        } else {
                            stopSequencer();
                        }
                    } else if (visible === true && !isManualMode.value && stepTimer === null && lookaheadTimer === null) {
                        startSequencer(360);
                    }
                },
            );
        }
        // 重建运行时后 trackIndex 归零，回写曲目元数据避免标题与实际演奏曲目不一致
        currentTrack.value = getActiveSpec();
        syncTrackTimelineMeta();
        if (mountOpts?.autoStart === false) {
            if (soundEnabled.value) {
                void loadSynth().catch(() => {
                    synthPromise = null;
                });
            }
            return;
        }
        if (isAutoAudioEnabled()) {
            startAutoAudioWhenReady();
            return;
        }
        startSequencer(initialDelayMs);
    };

    const dispose = () => {
        disposed = true;
        stopViewWatch?.();
        stopViewWatch = null;
        document.removeEventListener('pointerdown', handleOutsideStatPointerDown);
        document.removeEventListener('visibilitychange', onVisibilityChange);
        window.removeEventListener('keydown', onKeydown);
        stopSequencer();
        clearStatPulse();
    };

    return { mount, dispose, clearStatPulse, onStatClick, onKeydown, resumeAutoMelody, switchTrack, setTimbreMode, toggleSound, previewSeek, seekToRatio, startSequencer, stopSequencer };
}
