import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { isReactive, effectScope } from 'vue';
import { createPinia, setActivePinia } from 'pinia';

vi.mock('vue-router', () => ({
    useRoute: () => ({ query: {}, path: '/home' }),
    useRouter: () => ({ replace: vi.fn(), currentRoute: { value: { query: {}, path: '/home' } } }),
}));

import { MobileControls } from '@cesium-domain/modules/player-controller/utils/mobileControls';
import { useLayerStore } from '@common/layer-tree/stores/useLayerStore';
import { useCesiumUrlTracking } from '@cesium-domain/composables/layers/useCesiumUrlTracking';
import { useRealtimeStats } from '@common/user/composables/useRealtimeStats';
import {
    useMarkdownRenderer,
    resetGlobalCopyListenerForTest,
} from '@common/utils/useMarkdownRenderer';

class FakeEventTarget {
    public listeners = new Map<string, Array<EventListenerOrEventListenerObject>>();
    public addCalls: Array<{ type: string; listener: EventListenerOrEventListenerObject }> = [];
    public removeCalls: Array<{ type: string; listener: EventListenerOrEventListenerObject }> = [];

    addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
        this.addCalls.push({ type, listener });
        const list = this.listeners.get(type) ?? [];
        list.push(listener);
        this.listeners.set(type, list);
    }

    removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
        this.removeCalls.push({ type, listener });
        const list = this.listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(listener);
        if (idx >= 0) list.splice(idx, 1);
    }

    dispatchEvent(event: { type: string; target?: any }) {
        const list = [...(this.listeners.get(event.type) ?? [])];
        for (const fn of list) {
            if (typeof fn === 'function') fn(event as unknown as Event);
            else fn.handleEvent(event as unknown as Event);
        }
        return true;
    }

    activeListenerCount(): number {
        let total = 0;
        for (const list of this.listeners.values()) total += list.length;
        return total;
    }
}

class FakeElement extends FakeEventTarget {
    public id = '';
    public style: Record<string, string> = {};
    public children: FakeElement[] = [];
    public parentElement: FakeElement | null = null;
    public textContent = '';
    public classList = {
        classes: new Set<string>(),
        add(c: string) {
            this.classes.add(c);
        },
        remove(c: string) {
            this.classes.delete(c);
        },
    };
    constructor(public tagName: string) {
        super();
    }
    appendChild(child: FakeElement) {
        child.parentElement = this;
        this.children.push(child);
        return child;
    }
    removeChild(child: FakeElement) {
        const idx = this.children.indexOf(child);
        if (idx >= 0) this.children.splice(idx, 1);
        child.parentElement = null;
        return child;
    }
    remove() {
        this.parentElement?.removeChild(this);
    }
    setPointerCapture() {}
    releasePointerCapture() {}
    getBoundingClientRect() {
        return { left: 0, top: 0, width: 120, height: 120 };
    }
}

describe('W1-B memory leak and reactivity fixes', () => {
    beforeEach(() => {
        setActivePinia(createPinia());
    });

    afterEach(() => {
        resetGlobalCopyListenerForTest();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('MobileControls.destroy() removes every DOM listener added during init()', async () => {
        const created: FakeElement[] = [];
        const body = new FakeElement('body');
        const fakeDoc = Object.assign(new FakeEventTarget(), {
            body,
            createElement: (tag: string) => {
                const el = new FakeElement(tag);
                created.push(el);
                return el;
            },
        });
        vi.stubGlobal('document', fakeDoc);

        const controls = new MobileControls(vi.fn());
        await controls.init({ joystick: true, jump: true, fly: true, view: true });
        controls.destroy();

        let totalAdded = 0;
        let totalRemoved = 0;
        for (const el of created) {
            totalAdded += el.addCalls.length;
            totalRemoved += el.removeCalls.length;
            expect(el.activeListenerCount()).toBe(0);
        }
        expect(totalAdded).toBeGreaterThanOrEqual(20);
        expect(totalRemoved).toBe(totalAdded);
        expect(controls.isLookDown).toBe(false);
        expect(controls.lookPointerId).toBeNull();
        expect(body.children.length).toBe(0);
    });

    it('useLayerStore keeps feature arrays non-reactive and partitions buckets accurately', () => {
        const store = useLayerStore();
        const features = Array.from({ length: 200 }, (_, idx) => ({
            id: `f-${idx}`,
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [114, 34] },
            properties: { idx },
        }));
        store.syncLayers(
            [
                { id: 'u1', name: 'Upload', type: 'geojson', sourceType: 'upload', visible: true, features },
                { id: 'd1', name: 'Draw', type: 'geojson', sourceType: 'draw', visible: true },
                { id: 'l1', name: 'Loc', type: 'point', sourceType: 'location', visible: true },
                { id: 'r1', name: 'Route', type: 'bus_route', sourceType: 'search', visible: true },
                { id: 's1', name: 'POI', type: 'point', sourceType: 'search', visible: true },
            ],
            { drawCount: 1, uploadCount: 1, layers: [] },
        );

        expect(isReactive(store.userLayers)).toBe(false);
        expect(isReactive(store.userLayers[0]?.features)).toBe(false);
        expect(store.uploadLayers.map((l) => l.id)).toEqual(['u1']);
        expect(store.drawLayers.map((l) => l.id)).toEqual(['d1']);
        expect(store.locationLayers.map((l) => l.id)).toEqual(['l1']);
        expect(store.routeLayers.map((l) => l.id)).toEqual(['r1']);
        expect(store.searchLayers.map((l) => l.id)).toEqual(['s1']);
    });

    it('useCesiumUrlTracking.bindCameraViewSync cleans up old listeners on rebind', () => {
        const offChanged1 = vi.fn();
        const offMove1 = vi.fn();
        const offChanged2 = vi.fn();
        const offMove2 = vi.fn();
        const camera = {
            changed: {
                addEventListener: vi.fn().mockReturnValueOnce(offChanged1).mockReturnValueOnce(offChanged2),
            },
            moveEnd: {
                addEventListener: vi.fn().mockReturnValueOnce(offMove1).mockReturnValueOnce(offMove2),
            },
        };
        const tracking = useCesiumUrlTracking({
            getViewer: () => ({ camera, isDestroyed: () => false }),
            getCesium: () => null,
        });

        tracking.bindCameraViewSync();
        expect(offChanged1).not.toHaveBeenCalled();
        expect(offMove1).not.toHaveBeenCalled();

        tracking.bindCameraViewSync();
        expect(offChanged1).toHaveBeenCalledOnce();
        expect(offMove1).toHaveBeenCalledOnce();

        tracking.cleanupCameraViewSync();
        expect(offChanged2).toHaveBeenCalledOnce();
        expect(offMove2).toHaveBeenCalledOnce();
    });

    it('useRealtimeStats.disconnect removes window/document listeners without stacking on reconnect', async () => {
        const fakeWin = Object.assign(new FakeEventTarget(), {
            location: { href: 'http://localhost/#/' },
            history: {},
        });
        const fakeDoc = Object.assign(new FakeEventTarget(), {
            hidden: false,
        });
        vi.stubGlobal('window', fakeWin);
        vi.stubGlobal('document', fakeDoc);
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 401 }));

        const scope = effectScope();
        try {
            const statsApi = scope.run(() => useRealtimeStats())!;
            statsApi.reconnect();
            await Promise.resolve();
            statsApi.disconnect({ sendOffline: false });

            for (const evt of ['pagehide', 'beforeunload', 'online', 'pageshow']) {
                expect(fakeWin.addCalls.filter((c) => c.type === evt).length).toBe(1);
                expect(fakeWin.removeCalls.filter((c) => c.type === evt).length).toBe(1);
            }
            expect(fakeDoc.addCalls.filter((c) => c.type === 'visibilitychange').length).toBe(1);
            expect(fakeDoc.removeCalls.filter((c) => c.type === 'visibilitychange').length).toBe(1);
            expect(fakeWin.activeListenerCount()).toBe(0);
            expect(fakeDoc.activeListenerCount()).toBe(0);
        } finally {
            scope.stop();
        }
    });

    it('useMarkdownRenderer cancels prior reset timer on repeated copy clicks', async () => {
        vi.useFakeTimers();
        try {
            const writeText = vi.fn().mockResolvedValue(undefined);
            const codeEl = { innerText: 'const x = 1;' };
            const preEl = { querySelector: () => codeEl, innerText: 'const x = 1;' };
            const wrapperEl = { querySelector: () => preEl };
            const btn = Object.assign(new FakeElement('button'), {
                textContent: 'Copy',
                closest(sel: string) {
                    if (sel === '[data-copy-btn]') return btn;
                    if (sel === '.code-block-wrapper') return wrapperEl;
                    if (sel === 'pre') return preEl;
                    return null;
                },
            });
            class FakeBaseElement {}
            Object.setPrototypeOf(btn, FakeBaseElement.prototype);
            const fakeDoc = new FakeEventTarget();
            vi.stubGlobal('Element', FakeBaseElement);
            vi.stubGlobal('window', {});
            vi.stubGlobal('document', fakeDoc);
            vi.stubGlobal('navigator', { clipboard: { writeText } });

            useMarkdownRenderer();

            fakeDoc.dispatchEvent({ type: 'click', target: btn });
            await vi.advanceTimersByTimeAsync(1000);
            expect(btn.textContent).toBe('Copied!');
            // 第二次点击应重置 1500ms 计时，而不是在 500ms 后被第一次定时器提前复原
            fakeDoc.dispatchEvent({ type: 'click', target: btn });
            await vi.advanceTimersByTimeAsync(600);
            expect(btn.textContent).toBe('Copied!');
            await vi.advanceTimersByTimeAsync(1000);
            expect(btn.textContent).toBe('Copy');
            expect(writeText).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
        }
    });
});
