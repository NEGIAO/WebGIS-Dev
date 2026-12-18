import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { installMobileViewportLock } from '../../src/utils/mobileViewportLock';

type StubElement = {
    tagName: string;
    className: string;
    attributes: Record<string, string>;
    parent: StubElement | null;
    closest: (selector: string) => StubElement | null;
};

function makeElement(tagName = 'div', className = '', attributes: Record<string, string> = {}): StubElement {
    const element: StubElement = { tagName, className, attributes, parent: null, closest: () => null };
    element.closest = (selector: string) => {
        let node: StubElement | null = element;
        while (node) {
            const current = node;
            const tag = current.tagName.toLowerCase();
            const classes = current.className.split(/\s+/).filter(Boolean);
            const hit = selector
                .split(',')
                .map((part) => part.trim())
                .some((part) => {
                    if (part.startsWith('.')) return classes.includes(part.slice(1));
                    if (part.startsWith('[') === false && /^[a-zA-Z][\w-]*$/.test(part)) return tag === part.toLowerCase();
                    if (part.startsWith('[')) {
                        const match = part.match(/^\[([a-zA-Z-]+)(?:=["']?([^\]"']*)["']?)?\]$/);
                        if (!match) return false;
                        const key = match[1];
                        if (!(key in current.attributes)) return false;
                        return match[2] === undefined || current.attributes[key] === match[2];
                    }
                    return tag === part.toLowerCase();
                });
            if (hit) return current;
            node = current.parent;
        }
        return null;
    };
    return element;
}

type Listener = (event: Event) => void;

/**
 * 构造与真实浏览器 TouchList 同形的类数组对象（非 Array）：
 * length + 数字索引 + item()。测试必须用它，否则 Array.isArray 误判会被普通数组桩掩盖。
 */
function makeTouchList<T>(items: T[]): ArrayLike<T> {
    const list: { [index: number]: T; length: number; item: (index: number) => T | null } = {
        length: items.length,
        item: (index: number) => items[index] ?? null,
    };
    items.forEach((item, index) => {
        list[index] = item;
    });
    return list;
}

function installDomStub(coarse: boolean) {
    const listeners = new Map<string, Listener[]>();
    const documentStub = {
        addEventListener: vi.fn((type: string, listener: Listener) => {
            listeners.set(type, [...(listeners.get(type) || []), listener]);
        }),
        removeEventListener: vi.fn((type: string, listener: Listener) => {
            listeners.set(type, (listeners.get(type) || []).filter((fn) => fn !== listener));
        }),
    };
    vi.stubGlobal('document', documentStub);
    vi.stubGlobal('window', { matchMedia: vi.fn().mockReturnValue({ matches: coarse }) });
    return {
        listeners,
        dispatch(type: string, touchTargets: StubElement[], changedTargets = touchTargets) {
            const touches = makeTouchList(touchTargets.map((target) => ({ target, clientX: 0, clientY: 0 })));
            const changedTouches = makeTouchList(changedTargets.map((target) => ({ target, clientX: 0, clientY: 0 })));
            const event = {
                type,
                target: touchTargets[0] ?? null,
                defaultPrevented: false,
                touches,
                changedTouches,
                preventDefault() { this.defaultPrevented = true; },
            } as unknown as Event;
            for (const listener of listeners.get(type) || []) listener(event);
            return event;
        },
    };
}

describe('installMobileViewportLock', () => {
    beforeEach(() => {
        vi.unstubAllGlobals();
    });

    it('prevents default on double tap outside map/input', () => {
        const dom = installDomStub(true);
        const cleanup = installMobileViewportLock();
        const target = makeElement();
        dom.dispatch('touchend', [target]);
        const second = dom.dispatch('touchend', [target]);
        expect(second.defaultPrevented).toBe(true);
        cleanup();
    });

    it('does not prevent default on double tap inside map canvas', () => {
        const dom = installDomStub(true);
        const cleanup = installMobileViewportLock();
        const map = makeElement('div', 'cesium-widget');
        dom.dispatch('touchend', [map]);
        const second = dom.dispatch('touchend', [map]);
        expect(second.defaultPrevented).toBe(false);
        cleanup();
    });

    it('does not prevent default on double tap inside input/textarea/contenteditable', () => {
        const dom = installDomStub(true);
        const cleanup = installMobileViewportLock();
        const input = makeElement('input');
        dom.dispatch('touchend', [input]);
        const second = dom.dispatch('touchend', [input]);
        expect(second.defaultPrevented).toBe(false);
        cleanup();
    });

    it('does not install gesture blocking on fine pointer devices', () => {
        const dom = installDomStub(false);
        const cleanup = installMobileViewportLock();
        const target = makeElement();
        dom.dispatch('touchend', [target]);
        const second = dom.dispatch('touchend', [target]);
        expect(second.defaultPrevented).toBe(false);
        cleanup();
    });

    it('does not prevent default on a two-finger gesture starting on map canvas', () => {
        const dom = installDomStub(true);
        const cleanup = installMobileViewportLock();
        const map = makeElement('div', 'ol-viewport');
        const event = dom.dispatch('touchstart', [map, map]);
        expect(event.defaultPrevented).toBe(false);
        cleanup();
    });

    it('prevents page pinch when only one of the two touches starts on the map', () => {
        const dom = installDomStub(true);
        const cleanup = installMobileViewportLock();
        const map = makeElement('div', 'ol-viewport');
        const page = makeElement();
        const start = dom.dispatch('touchstart', [map, page]);
        expect(start.defaultPrevented).toBe(true);
        const move = dom.dispatch('touchmove', [map, page]);
        expect(move.defaultPrevented).toBe(true);
        cleanup();
    });

    it('prevents page pinch when the map touch is the second finger', () => {
        const dom = installDomStub(true);
        const cleanup = installMobileViewportLock();
        const map = makeElement('div', 'cesium-widget');
        const page = makeElement();
        const start = dom.dispatch('touchstart', [page, map]);
        expect(start.defaultPrevented).toBe(true);
        cleanup();
    });

    it('prevents default on a two-finger pinch outside map/input', () => {
        const dom = installDomStub(true);
        const cleanup = installMobileViewportLock();
        const target = makeElement();
        dom.dispatch('touchstart', [target, target]);
        const move = dom.dispatch('touchmove', [target, target]);
        expect(move.defaultPrevented).toBe(true);
        cleanup();
    });

    it('prevents iOS Safari gesturestart/gesturechange outside map/input but exempts map canvas', () => {
        const dom = installDomStub(true);
        const cleanup = installMobileViewportLock();
        const target = makeElement();
        expect(dom.dispatch('gesturestart', [target]).defaultPrevented).toBe(true);
        expect(dom.dispatch('gesturechange', [target]).defaultPrevented).toBe(true);
        const map = makeElement('div', 'ol-viewport');
        expect(dom.dispatch('gesturestart', [map]).defaultPrevented).toBe(false);
        expect(dom.dispatch('gesturechange', [map]).defaultPrevented).toBe(false);
        cleanup();
    });

    it('does not prevent default on single-finger touchmove scroll', () => {
        const dom = installDomStub(true);
        const cleanup = installMobileViewportLock();
        const target = makeElement();
        const move = dom.dispatch('touchmove', [target]);
        expect(move.defaultPrevented).toBe(false);
        cleanup();
    });

    it('cleanup unregisters listeners', () => {
        const dom = installDomStub(true);
        const cleanup = installMobileViewportLock();
        cleanup();
        cleanup();
        const target = makeElement();
        const start = dom.dispatch('touchstart', [target, target]);
        expect(start.defaultPrevented).toBe(false);
        expect(dom.listeners.get('touchstart')).toHaveLength(0);
    });

    it('index.html viewport pins initial scale and declares user-scalable=no for browsers that honor it', () => {
        const root = fileURLToPath(new URL('../../', import.meta.url));
        const html = readFileSync(`${root}index.html`, 'utf8');
        expect(html).toMatch(/name="viewport"[\s\S]*?content="[^"]*initial-scale=1[^"]*maximum-scale=1[^"]*user-scalable=no/);
    });
});
