import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import TileLayer from 'ol/layer/Tile';
import { useAppStore } from '@common/app/stores/useAppStore';
import { createStartupTaskSchedulerFeature } from '@ol/startup/useStartupTaskScheduler';

class MockEmitter {
    private listeners = new Map<string, Set<() => void>>();

    on(event: string, fn: () => void) {
        if (!this.listeners.has(event)) {
            this.listeners.set(event, new Set());
        }
        this.listeners.get(event)!.add(fn);
        return { target: this, type: event, listener: fn };
    }

    un(event: string, fn: () => void) {
        this.listeners.get(event)?.delete(fn);
    }

    removeEventListener(event: string, fn: () => void) {
        this.listeners.get(event)?.delete(fn);
    }

    emit(event: string) {
        for (const fn of [...(this.listeners.get(event) || [])]) {
            fn();
        }
    }

    listenerCount(event?: string) {
        if (event) return this.listeners.get(event)?.size || 0;
        let total = 0;
        for (const set of this.listeners.values()) total += set.size;
        return total;
    }
}

function createMockMapWithLayer() {
    const source = new MockEmitter();
    const layer = Object.create(TileLayer.prototype);
    layer.getVisible = () => true;
    layer.getZIndex = () => 0;
    layer.getSource = () => source;

    const map = new MockEmitter() as MockEmitter & {
        getLayers: () => { getArray: () => any[] };
    };
    map.getLayers = () => ({ getArray: () => [layer] });
    return { map, source };
}

describe('P1.1 startup loading overlay & critical tile ready', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        setActivePinia(createPinia());
        const rafTimers = new Map<number, ReturnType<typeof setTimeout>>();
        let rafSeq = 0;
        vi.stubGlobal('window', {
            setTimeout: globalThis.setTimeout.bind(globalThis),
            clearTimeout: globalThis.clearTimeout.bind(globalThis),
            requestAnimationFrame: (cb: () => void) => {
                const id = ++rafSeq;
                const handle = setTimeout(() => {
                    rafTimers.delete(id);
                    cb();
                }, 16);
                rafTimers.set(id, handle);
                return id;
            },
            cancelAnimationFrame: (id: number) => {
                const handle = rafTimers.get(id);
                if (handle) {
                    clearTimeout(handle);
                    rafTimers.delete(id);
                }
            },
        });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it('resolves promptly after tileloadend + rendercomplete + 2 rAFs when no tiles remain in flight', async () => {
        const { map, source } = createMockMapWithLayer();
        const scheduler = createStartupTaskSchedulerFeature({
            componentUnmountedRef: ref(false),
            mapInstanceRef: ref(map),
        });

        let resolved = false;
        const promise = scheduler.waitForCriticalTileReady().then(() => {
            resolved = true;
        });

        source.emit('tileloadstart');
        source.emit('tileloadend');
        map.emit('rendercomplete');

        expect(resolved).toBe(false);
        await vi.advanceTimersByTimeAsync(40);
        await promise;

        expect(resolved).toBe(true);
        expect(source.listenerCount()).toBe(0);
        expect(map.listenerCount('rendercomplete')).toBe(0);
    });

    it('settles within settleDelayMs when first tile completes while others stay in flight', async () => {
        const { map, source } = createMockMapWithLayer();
        const scheduler = createStartupTaskSchedulerFeature({
            componentUnmountedRef: ref(false),
            mapInstanceRef: ref(map),
        });

        let resolved = false;
        const promise = scheduler.waitForCriticalTileReady().then(() => {
            resolved = true;
        });

        source.emit('tileloadstart');
        source.emit('tileloadstart');
        source.emit('tileloadend');
        map.emit('rendercomplete');

        await vi.advanceTimersByTimeAsync(100);
        expect(resolved).toBe(false);

        await vi.advanceTimersByTimeAsync(220);
        await promise;
        expect(resolved).toBe(true);
    });

    it('resolves immediately when all in-flight tiles fail with tileloaderror', async () => {
        const { map, source } = createMockMapWithLayer();
        const scheduler = createStartupTaskSchedulerFeature({
            componentUnmountedRef: ref(false),
            mapInstanceRef: ref(map),
        });

        let resolved = false;
        const promise = scheduler.waitForCriticalTileReady().then(() => {
            resolved = true;
        });

        source.emit('tileloadstart');
        source.emit('tileloadstart');
        source.emit('tileloaderror');
        expect(resolved).toBe(false);

        source.emit('tileloaderror');
        await promise;

        expect(resolved).toBe(true);
        expect(source.listenerCount()).toBe(0);
        expect(map.listenerCount('rendercomplete')).toBe(0);
    });

    it('unblocks at errorSoftLimitMs (<=1800ms) when one tile fails and another hangs', async () => {
        const { map, source } = createMockMapWithLayer();
        const scheduler = createStartupTaskSchedulerFeature({
            componentUnmountedRef: ref(false),
            mapInstanceRef: ref(map),
        });

        let resolved = false;
        const promise = scheduler.waitForCriticalTileReady(6000).then(() => {
            resolved = true;
        });

        source.emit('tileloadstart');
        source.emit('tileloadstart');
        source.emit('tileloaderror');

        await vi.advanceTimersByTimeAsync(1700);
        expect(resolved).toBe(false);

        await vi.advanceTimersByTimeAsync(150);
        await promise;
        expect(resolved).toBe(true);
    });

    it('cleans up OL listeners and timers when cancelScheduledTasks is called', async () => {
        const { map, source } = createMockMapWithLayer();
        const scheduler = createStartupTaskSchedulerFeature({
            componentUnmountedRef: ref(true),
            mapInstanceRef: ref(map),
        });

        let resolved = false;
        const promise = scheduler.waitForCriticalTileReady(6000).then(() => {
            resolved = true;
        });
        expect(source.listenerCount('tileloadend')).toBe(1);
        expect(source.listenerCount('tileloaderror')).toBe(1);
        expect(map.listenerCount('rendercomplete')).toBe(1);

        scheduler.cancelScheduledTasks();
        await promise;

        expect(resolved).toBe(true);
        expect(source.listenerCount()).toBe(0);
        expect(map.listenerCount('rendercomplete')).toBe(0);
    });

    it('useAppStore cancels pending hideDelay when showLoading is called again and resets delay on forceHide', () => {
        const store = useAppStore();

        store.showLoading('first', { hideDelayMs: 280 });
        store.hideLoading();
        expect(store.loading).toBe(true);

        // 在 280ms 延迟关闭前重新触发 showLoading，旧计时器不得关闭新遮罩
        store.showLoading('second');
        vi.advanceTimersByTime(350);
        expect(store.loading).toBe(true);
        expect(store.loadingText).toBe('second');

        // forceHide/无延迟 hideLoading 后，下一轮不会残留上一轮 hideDelayMs
        store.hideLoading();
        expect(store.loading).toBe(false);

        // 已隐藏时再次调用 hideLoading 不应报错或挂载悬空延迟
        store.hideLoading();
        expect(store.loading).toBe(false);
    });
});
