import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';
import { getActivePinia } from 'pinia';
import { useAppStore } from '@common/app/stores/useAppStore';
import { useLocale } from '@common/app/useLocale';
import {
    globalMusicState,
    invokeGlobalMusicAction,
    invokeGlobalMusicSelectTimbre,
    type GlobalMusicLaunchOrigin,
} from '../services/globalMusicBridge';
import { getTimbreOptionLabelKey, HERO_TIMBRE_OPTIONS, type HeroTimbreMode } from '../data/timbres';
import {
    runCometFlightTrail,
    type CometTrailHandle,
    type TrailPoint,
} from '../services/musicDockTrailRenderer';

export type MusicDockMode = 'landing-float' | 'topbar' | 'map-float';

export interface MusicDockProps {
    isPlaying?: boolean;
    isLoading?: boolean;
    trackId?: string;
    trackTitle?: string;
    timbreMode?: HeroTimbreMode;
    progress?: number;
    formattedCurrentTime?: string;
    formattedTotalTime?: string;
    currentSectionLabel?: string;
    launchOrigin?: GlobalMusicLaunchOrigin | null;
    t?: (key: string, params?: Record<string, any>) => string;
}

export interface MusicDockEmit {
    (e: 'toggle-play'): void;
    (e: 'prev-track'): void;
    (e: 'next-track'): void;
    (e: 'select-timbre', mode: HeroTimbreMode): void;
    (e: 'close'): void;
}

const DESKTOP_TOPBAR_QUERY = '(min-width: 1120px)';
const HERO_LAUNCH_DURATION_MS = 1250;
const DOCK_GLIDE_DURATION_MS = 920;
const MIN_GLIDE_DISTANCE_PX = 36;

const prefersReducedMotion = (): boolean =>
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const readDesktopWide = (): boolean =>
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(DESKTOP_TOPBAR_QUERY).matches;

const readElementCenter = (el: HTMLElement | null): TrailPoint | null => {
    const rect = el?.getBoundingClientRect?.();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
};

export function useMusicDockController(
    props: MusicDockProps,
    emit: MusicDockEmit,
    externalTrailCanvas?: Ref<HTMLCanvasElement | null>,
    externalDiscBtn?: Ref<HTMLButtonElement | null>,
    externalDockRoot?: Ref<HTMLElement | null>,
) {
    const locale = useLocale();
    const appStore = getActivePinia() ? useAppStore() : null;
    const t = computed(() => props.t ?? locale.t);
    const isGlobalMode = computed(() => props.trackId === undefined);

    const trailCanvasEl = externalTrailCanvas ?? ref<HTMLCanvasElement | null>(null);
    const discBtnEl = externalDiscBtn ?? ref<HTMLButtonElement | null>(null);
    const dockRootEl = externalDockRoot ?? ref<HTMLElement | null>(null);
    const isCollapsed = ref(false);
    const isTimbreOpen = ref(false);
    const isTrailActive = ref(false);
    const isArrivalPulse = ref(false);
    const isTrackFlash = ref(false);
    const isDesktopWide = ref(readDesktopWide());
    const phase = ref<'launching' | 'arriving' | 'settled'>('settled');

    let activeTrail: CometTrailHandle | null = null;
    let arriveTimer: number | null = null;
    let flashTimer: number | null = null;
    let glideRafId: number | null = null;
    let mediaQueryList: MediaQueryList | null = null;
    let lastKnownDiscCenter: TrailPoint | null = null;
    let pendingDockGlide: { from: TrailPoint; toMode: MusicDockMode } | null = null;
    let disposed = false;

    const isPlaying = computed(() =>
        isGlobalMode.value ? globalMusicState.isPlaying : Boolean(props.isPlaying),
    );
    const isLoading = computed(() =>
        isGlobalMode.value ? globalMusicState.isLoading : Boolean(props.isLoading),
    );
    const trackId = computed(() =>
        isGlobalMode.value ? globalMusicState.trackId : (props.trackId ?? ''),
    );
    const trackTitle = computed(() =>
        isGlobalMode.value ? t.value(globalMusicState.trackTitleKey) : (props.trackTitle ?? ''),
    );
    const timbreMode = computed<HeroTimbreMode>(() =>
        isGlobalMode.value
            ? ((globalMusicState.timbreMode as HeroTimbreMode) ?? 'auto')
            : (props.timbreMode ?? 'auto'),
    );
    const activeTimbreLabel = computed(() => t.value(getTimbreOptionLabelKey(timbreMode.value)));
    const progress = computed(() =>
        isGlobalMode.value ? globalMusicState.progress : (props.progress ?? 0),
    );
    const formattedCurrentTime = computed(() =>
        isGlobalMode.value
            ? globalMusicState.formattedCurrentTime
            : (props.formattedCurrentTime ?? '00:00'),
    );
    const formattedTotalTime = computed(() =>
        isGlobalMode.value
            ? globalMusicState.formattedTotalTime
            : (props.formattedTotalTime ?? '00:00'),
    );
    const currentSectionLabel = computed(() =>
        isGlobalMode.value
            ? globalMusicState.currentSectionKey
                ? t.value(globalMusicState.currentSectionKey)
                : ''
            : (props.currentSectionLabel ?? ''),
    );
    const launchOrigin = computed(() =>
        isGlobalMode.value ? globalMusicState.launchOrigin : (props.launchOrigin ?? null),
    );

    const dockMode = computed<MusicDockMode>(() => {
        if (!isGlobalMode.value || !globalMusicState.topBarMounted) return 'landing-float';
        return isDesktopWide.value ? 'topbar' : 'map-float';
    });

    const teleportTarget = computed(() =>
        dockMode.value === 'topbar' ? '#topbar-music-slot' : 'body',
    );

    const progressDeg = computed(() => {
        const ratio = Number.isFinite(progress.value) ? Math.min(1, Math.max(0, progress.value)) : 0;
        return `${(ratio * 360).toFixed(1)}deg`;
    });
    const discStyle = computed(() => ({ '--dock-progress-deg': progressDeg.value }));
    const isBodyHidden = computed(() => isCollapsed.value || phase.value === 'launching');
    const controlTabIndex = computed(() => (isBodyHidden.value ? -1 : 0));
    const playButtonLabel = computed(() =>
        isPlaying.value ? t.value('landing.musicDockPause') : t.value('landing.musicDockPlay'),
    );
    const discButtonLabel = computed(() =>
        isCollapsed.value ? t.value('landing.musicDockExpand') : t.value('landing.musicDockCollapse'),
    );
    const dockClasses = computed(() => ({
        [`music-dock--${dockMode.value}`]: true,
        'is-playing': isPlaying.value,
        'is-collapsed': isCollapsed.value,
        'is-launching': phase.value === 'launching',
        'is-arriving': phase.value === 'arriving',
        'is-arrival-pulse': isArrivalPulse.value,
        'is-track-flash': isTrackFlash.value,
    }));

    const rememberDiscCenter = () => {
        const center = readElementCenter(discBtnEl.value);
        if (center) lastKnownDiscCenter = center;
        return center;
    };

    const clearArriveTimer = () => {
        if (typeof window === 'undefined') return;
        if (arriveTimer !== null) {
            window.clearTimeout(arriveTimer);
            arriveTimer = null;
        }
    };

    const clearTimers = () => {
        if (typeof window === 'undefined') return;
        clearArriveTimer();
        if (flashTimer !== null) {
            window.clearTimeout(flashTimer);
            flashTimer = null;
        }
        if (glideRafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(glideRafId);
            glideRafId = null;
        }
    };

    const triggerArrival = () => {
        phase.value = 'arriving';
        isArrivalPulse.value = false;
        void nextTick(() => {
            if (!disposed) isArrivalPulse.value = true;
        });
        if (typeof window === 'undefined') {
            phase.value = 'settled';
            return;
        }
        clearArriveTimer();
        arriveTimer = window.setTimeout(() => {
            arriveTimer = null;
            phase.value = 'settled';
            isArrivalPulse.value = false;
            rememberDiscCenter();
        }, 760);
    };

    const playTrajectory = async (
        from: TrailPoint,
        durationMs: number,
        initialMount: boolean,
        skipIfClose = false,
    ) => {
        activeTrail?.cancel();
        activeTrail = null;
        // 清理上一轮到达定时器，避免快速连续切模式时旧定时器把新一轮 launching 提前置为 settled
        clearArriveTimer();
        isArrivalPulse.value = false;
        if (prefersReducedMotion() || typeof window === 'undefined' || disposed) {
            isTrailActive.value = false;
            phase.value = 'settled';
            return;
        }
        phase.value = initialMount ? 'launching' : 'settled';
        isTrailActive.value = true;
        await nextTick();
        if (disposed) {
            isTrailActive.value = false;
            return;
        }
        const target = readElementCenter(discBtnEl.value);
        if (!target || (skipIfClose && Math.hypot(target.x - from.x, target.y - from.y) < MIN_GLIDE_DISTANCE_PX)) {
            isTrailActive.value = false;
            phase.value = 'settled';
            if (target) lastKnownDiscCenter = target;
            return;
        }
        lastKnownDiscCenter = target;
        let completed = false;
        const handle = runCometFlightTrail(trailCanvasEl.value, from, target, {
            durationMs,
            onArrive: () => triggerArrival(),
            onComplete: () => {
                completed = true;
                activeTrail = null;
                isTrailActive.value = false;
                rememberDiscCenter();
            },
        });
        if (!completed) activeTrail = handle;
    };

    const launchFromOrigin = async (origin: GlobalMusicLaunchOrigin | null, initialMount: boolean) => {
        if (!origin || dockMode.value !== 'landing-float') {
            if (!origin && !pendingDockGlide) {
                isTrailActive.value = false;
                phase.value = 'settled';
            }
            return;
        }
        isCollapsed.value = false;
        await playTrajectory({ x: origin.x, y: origin.y }, HERO_LAUNCH_DURATION_MS, initialMount);
    };

    const runDockModeGlide = (from: TrailPoint) => {
        pendingDockGlide = null;
        if (prefersReducedMotion() || typeof window === 'undefined') {
            isTrailActive.value = false;
            phase.value = 'settled';
            return;
        }
        const launch = () => {
            if (!disposed) void playTrajectory(from, DOCK_GLIDE_DURATION_MS, true, true);
        };
        if (typeof requestAnimationFrame === 'function') {
            glideRafId = requestAnimationFrame(() => {
                glideRafId = requestAnimationFrame(() => {
                    glideRafId = null;
                    launch();
                });
            });
            return;
        }
        void nextTick().then(launch);
    };

    const toggleCollapse = () => {
        isCollapsed.value = !isCollapsed.value;
        if (isCollapsed.value) isTimbreOpen.value = false;
    };

    const toggleTimbreMenu = () => {
        isTimbreOpen.value = !isTimbreOpen.value;
    };

    // 音色菜单展开期间：点击播放器外部或按 Esc 关闭（Esc 阻止冒泡，避免穿透到 runtime 的 resumeAutoMelody）
    const onTimbreOutsidePointerDown = (event: PointerEvent) => {
        if (!isTimbreOpen.value) return;
        const root = dockRootEl.value;
        const target = event.target as Node | null;
        if (root && target && typeof root.contains === 'function' && root.contains(target)) return;
        isTimbreOpen.value = false;
    };

    const onTimbreMenuKeydown = (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || !isTimbreOpen.value) return;
        event.stopPropagation();
        isTimbreOpen.value = false;
    };

    watch(isTimbreOpen, (open) => {
        if (typeof document === 'undefined') return;
        if (open) {
            document.addEventListener?.('pointerdown', onTimbreOutsidePointerDown, true);
            document.addEventListener?.('keydown', onTimbreMenuKeydown);
        } else {
            document.removeEventListener?.('pointerdown', onTimbreOutsidePointerDown, true);
            document.removeEventListener?.('keydown', onTimbreMenuKeydown);
        }
    });

    const onSelectTimbre = (mode: HeroTimbreMode) => {
        isTimbreOpen.value = false;
        if (isGlobalMode.value) invokeGlobalMusicSelectTimbre(mode);
        else emit('select-timbre', mode);
    };

    const handleTogglePlay = () => {
        if (isGlobalMode.value) invokeGlobalMusicAction('togglePlay');
        else emit('toggle-play');
    };

    const handlePrevTrack = () => {
        if (isGlobalMode.value) invokeGlobalMusicAction('prevTrack');
        else emit('prev-track');
    };

    const handleNextTrack = () => {
        if (isGlobalMode.value) invokeGlobalMusicAction('nextTrack');
        else emit('next-track');
    };

    const handleClose = () => {
        isTimbreOpen.value = false;
        if (isGlobalMode.value) invokeGlobalMusicAction('close');
        else emit('close');
    };

    const onMediaChange = (event: MediaQueryListEvent) => {
        isDesktopWide.value = event.matches;
    };

    // 在 Teleport 迁移前（flush: 'pre'）采集原唱片坐标，再决定立即滑翔或等 GlobalLoading 退场
    watch(
        dockMode,
        (nextMode, prevMode) => {
            isTimbreOpen.value = false;
            const prevCenter = rememberDiscCenter() ?? lastKnownDiscCenter;
            if (glideRafId !== null && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(glideRafId);
                glideRafId = null;
            }
            activeTrail?.cancel();
            activeTrail = null;
            isTrailActive.value = false;
            clearArriveTimer();
            isArrivalPulse.value = false;

            if (nextMode === 'map-float' && prevMode !== 'map-float') {
                isCollapsed.value = true;
            } else if (nextMode === 'topbar' || nextMode === 'landing-float') {
                isCollapsed.value = false;
            }

            if (!prevCenter || prefersReducedMotion() || nextMode === prevMode) {
                pendingDockGlide = null;
                phase.value = 'settled';
                return;
            }
            pendingDockGlide = { from: prevCenter, toMode: nextMode };
            phase.value = 'launching';
            if (!appStore?.loading) {
                runDockModeGlide(prevCenter);
            }
        },
        { flush: 'pre' },
    );

    if (appStore) {
        watch(
            () => appStore.loading,
            (loading) => {
                if (!loading && pendingDockGlide && pendingDockGlide.toMode === dockMode.value) {
                    runDockModeGlide(pendingDockGlide.from);
                }
            },
        );
    }

    watch(
        () => launchOrigin.value?.seq,
        (nextSeq, prevSeq) => {
            if (nextSeq && nextSeq !== prevSeq && launchOrigin.value) {
                void launchFromOrigin(launchOrigin.value, false);
            }
        },
    );

    watch(trackId, () => {
        if (prefersReducedMotion() || typeof window === 'undefined') return;
        isTrackFlash.value = true;
        if (flashTimer !== null) window.clearTimeout(flashTimer);
        flashTimer = window.setTimeout(() => {
            flashTimer = null;
            isTrackFlash.value = false;
        }, 420);
    });

    onMounted(() => {
        if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
            mediaQueryList = window.matchMedia(DESKTOP_TOPBAR_QUERY);
            isDesktopWide.value = mediaQueryList.matches;
            mediaQueryList.addEventListener?.('change', onMediaChange);
        }
        if (dockMode.value === 'map-float') {
            isCollapsed.value = true;
        }
        void launchFromOrigin(launchOrigin.value, true).then(() => rememberDiscCenter());
    });

    onBeforeUnmount(() => {
        disposed = true;
        mediaQueryList?.removeEventListener?.('change', onMediaChange);
        mediaQueryList = null;
        if (typeof document !== 'undefined') {
            document.removeEventListener?.('pointerdown', onTimbreOutsidePointerDown, true);
            document.removeEventListener?.('keydown', onTimbreMenuKeydown);
        }
        activeTrail?.cancel();
        activeTrail = null;
        pendingDockGlide = null;
        clearTimers();
    });

    return {
        t,
        HERO_TIMBRE_OPTIONS,
        trailCanvasEl,
        discBtnEl,
        dockRootEl,
        isCollapsed,
        isTimbreOpen,
        isTrailActive,
        isPlaying,
        isLoading,
        trackId,
        trackTitle,
        timbreMode,
        activeTimbreLabel,
        formattedCurrentTime,
        formattedTotalTime,
        currentSectionLabel,
        dockMode,
        teleportTarget,
        discStyle,
        isBodyHidden,
        controlTabIndex,
        playButtonLabel,
        discButtonLabel,
        dockClasses,
        toggleCollapse,
        toggleTimbreMenu,
        onSelectTimbre,
        handleTogglePlay,
        handlePrevTrack,
        handleNextTrack,
        handleClose,
    };
}
