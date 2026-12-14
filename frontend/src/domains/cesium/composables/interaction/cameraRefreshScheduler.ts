/** Event driven, bounded-rate refresh for camera-derived UI state. */
export function createCameraRefreshScheduler(options: {
    camera: { changed?: any; moveEnd?: any };
    refresh: () => void;
    intervalMs?: number;
    isActive?: () => boolean;
}) {
    const intervalMs = Math.max(0, options.intervalMs ?? 100);
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastRefresh = Date.now();

    /** Run the latest camera sample once the minimum update interval has elapsed. */
    function schedule(): void {
        if (disposed || options.isActive?.() === false || timer !== undefined) return;
        const wait = Math.max(0, intervalMs - (Date.now() - lastRefresh));
        timer = setTimeout(() => {
            timer = undefined;
            flush();
        }, wait);
    }

    /** Flush a final camera state immediately at movement end. */
    function flush(): void {
        if (disposed || options.isActive?.() === false) return;
        if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
        lastRefresh = Date.now();
        options.refresh();
    }

    const removeChanged = options.camera.changed?.addEventListener?.(schedule);
    const removeMoveEnd = options.camera.moveEnd?.addEventListener?.(flush);

    return {
        /** Seed the derived state immediately after binding. */
        refresh: flush,
        /** Remove listeners and any pending trailing refresh. */
        dispose(): void {
            if (disposed) return;
            disposed = true;
            if (timer !== undefined) clearTimeout(timer);
            timer = undefined;
            if (typeof removeChanged === 'function') removeChanged();
            if (typeof removeMoveEnd === 'function') removeMoveEnd();
        },
    };
}
