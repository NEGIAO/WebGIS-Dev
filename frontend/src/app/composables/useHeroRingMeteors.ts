import { onBeforeUnmount, onMounted, type Ref } from 'vue';

type IdleCapableWindow = Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
    cancelIdleCallback?: (handle: number) => void;
};

type MeteorRendererModule = typeof import('./heroRingMeteorRenderer');

export function useHeroRingMeteors(
    outerEl: Ref<HTMLCanvasElement | null>,
    midEl: Ref<HTMLCanvasElement | null>,
    innerEl: Ref<HTMLCanvasElement | null>,
    matchesQuery: (query: string) => boolean,
) {
    let themeObserver: MutationObserver | null = null;
    let resizeTimer: number | null = null;
    let rafId: number | null = null;
    let idleId: number | null = null;
    let lastSignature = '';
    let disposed = false;
    let rendererMod: MeteorRendererModule | null = null;
    let rendererPromise: Promise<MeteorRendererModule> | null = null;

    const cancelScheduled = () => {
        if (typeof window === 'undefined') return;
        const win = window as IdleCapableWindow;
        if (idleId !== null) {
            win.cancelIdleCallback?.(idleId);
            idleId = null;
        }
        if (rafId !== null) {
            window.cancelAnimationFrame(rafId);
            rafId = null;
        }
    };

    const drawWithModule = (mod: MeteorRendererModule) => {
        if (disposed) return;
        lastSignature = mod.renderHeroRingMeteors(
            outerEl.value,
            midEl.value,
            innerEl.value,
            matchesQuery,
            lastSignature,
        );
    };

    const refreshMeteorStyles = () => {
        if (disposed) return;
        if (rendererMod) {
            drawWithModule(rendererMod);
            return;
        }
        if (!rendererPromise) {
            rendererPromise = import('./heroRingMeteorRenderer').then((mod) => {
                rendererMod = mod;
                return mod;
            });
        }
        void rendererPromise
            .then(drawWithModule)
            .catch(() => {
                rendererPromise = null;
            });
    };

    const scheduleRefresh = (preferIdle = false) => {
        if (typeof window === 'undefined' || disposed) return;
        if (idleId !== null || rafId !== null) return;
        const win = window as IdleCapableWindow;
        if (preferIdle && typeof win.requestIdleCallback === 'function') {
            idleId = win.requestIdleCallback(
                () => {
                    idleId = null;
                    refreshMeteorStyles();
                },
                { timeout: 120 },
            );
            return;
        }
        rafId = window.requestAnimationFrame(() => {
            rafId = null;
            refreshMeteorStyles();
        });
    };

    const onResize = () => {
        if (typeof window === 'undefined') return;
        if (resizeTimer !== null) window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(() => {
            resizeTimer = null;
            scheduleRefresh(false);
        }, 220);
    };

    onMounted(() => {
        scheduleRefresh(true);
        if (typeof MutationObserver !== 'undefined') {
            themeObserver = new MutationObserver(() => scheduleRefresh(false));
            themeObserver.observe(document.documentElement, {
                attributes: true,
                attributeFilter: ['data-theme', 'class'],
            });
        }
        if (typeof window !== 'undefined') {
            window.addEventListener('resize', onResize, { passive: true });
        }
    });

    onBeforeUnmount(() => {
        disposed = true;
        themeObserver?.disconnect();
        themeObserver = null;
        if (typeof window !== 'undefined') {
            window.removeEventListener('resize', onResize);
            if (resizeTimer !== null) {
                window.clearTimeout(resizeTimer);
                resizeTimer = null;
            }
        }
        cancelScheduled();
        for (const refEl of [outerEl, midEl, innerEl]) {
            const canvas = refEl.value;
            if (canvas) {
                canvas.width = 0;
                canvas.height = 0;
            }
        }
    });

    return { refreshMeteorStyles };
}
