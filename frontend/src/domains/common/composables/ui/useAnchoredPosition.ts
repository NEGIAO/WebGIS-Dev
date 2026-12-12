/** Shared fixed-position popover geometry and lifecycle. */
import { nextTick, onBeforeUnmount, ref, watch, type Ref } from 'vue';

export interface AnchorRect { left: number; top: number; right: number; bottom: number; width: number }
export interface PositionOptions { placement?: 'bottom-start' | 'bottom-end' | 'top-start'; offset?: number; matchWidth?: boolean; maxHeight?: number }

/** Place a panel beside its anchor; flip vertically and clamp both axes to the viewport. */
export function calculateAnchoredPosition(anchor: AnchorRect, panel: { width: number; height: number }, viewport: { width: number; height: number }, options: PositionOptions = {}): Record<string, string> {
    const margin = 8;
    const gap = options.offset ?? 4;
    const width = Math.min(options.matchWidth ? anchor.width : panel.width, Math.max(0, viewport.width - margin * 2));
    const maxAllowedHeight = options.maxHeight ?? Math.max(0, viewport.height - margin * 2);
    const desiredHeight = Math.min(panel.height, maxAllowedHeight);
    const below = Math.max(0, viewport.height - anchor.bottom - gap - margin);
    const above = Math.max(0, anchor.top - gap - margin);
    const preferTop = options.placement === 'top-start';
    const topSide = preferTop ? (above >= desiredHeight || above > below) : (below < desiredHeight && above > below);
    const height = Math.min(desiredHeight, topSide ? above : below);
    const left = options.placement === 'bottom-end' ? anchor.right - width : anchor.left;
    const top = topSide ? anchor.top - gap - height : anchor.bottom + gap;
    return { position: 'fixed', top: `${Math.max(margin, Math.min(top, viewport.height - height - margin))}px`, left: `${Math.max(margin, Math.min(left, viewport.width - width - margin))}px`, width: `${width}px`, maxHeight: `${height}px` };
}

/** Track anchor/panel size and viewport changes while open; listeners are removed on close/unmount. */
export function useAnchoredPosition(anchor: Ref<HTMLElement | null>, panel: Ref<HTMLElement | null>, options: PositionOptions & { active: Ref<boolean> }) {
    const style = ref<Record<string, string>>({ visibility: 'hidden' });
    let frame = 0;
    let observer: ResizeObserver | null = null;
    const update = () => {
        frame = 0;
        if (!options.active.value || !anchor.value || !panel.value) return;
        const cs = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(panel.value) : null;
        const borderY = cs ? (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0) : 0;
        const naturalHeight = Math.ceil(panel.value.scrollHeight + borderY);
        style.value = calculateAnchoredPosition(anchor.value.getBoundingClientRect(), { width: panel.value.offsetWidth || anchor.value.offsetWidth, height: naturalHeight }, { width: window.innerWidth, height: window.innerHeight }, options);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const stop = () => {
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        observer?.disconnect();
        observer = null;
        window.removeEventListener('scroll', schedule, true);
        window.removeEventListener('resize', schedule);
    };
    watch(options.active, async (active) => {
        stop();
        if (!active) return;
        style.value = { visibility: 'hidden' };
        await nextTick();
        if (!options.active.value) return;
        update();
        window.addEventListener('scroll', schedule, true);
        window.addEventListener('resize', schedule);
        if (typeof ResizeObserver !== 'undefined') {
            observer = new ResizeObserver(schedule);
            if (anchor.value) observer.observe(anchor.value);
            if (panel.value) observer.observe(panel.value);
        }
    }, { immediate: true });
    onBeforeUnmount(stop);
    return { style, update: schedule };
}
