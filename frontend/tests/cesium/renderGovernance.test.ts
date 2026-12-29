import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCameraRefreshScheduler } from '../../src/domains/cesium/composables/interaction/cameraRefreshScheduler';
import { ENABLE_REQUEST_RENDER_MODE, acquireContinuous, getContinuousRenderSnapshot, initRequestRenderMode } from '../../src/domains/cesium/composables/interaction/useCesiumRenderMode';
import { createCesiumLabelLayout } from '../../src/domains/cesium/services/portrayal/cesiumLabelLayout';

function event() {
    const listeners = new Set<(...args: any[]) => void>();
    return {
        listeners,
        addEventListener(listener: (...args: any[]) => void) { listeners.add(listener); return () => listeners.delete(listener); },
        raise(...args: any[]) { for (const listener of [...listeners]) listener(...args); },
    };
}

afterEach(() => vi.useRealTimers());

describe('Cesium render work governance', () => {
    it('enables requestRenderMode when no continuous leases remain and disables while leased', () => {
        expect(ENABLE_REQUEST_RENDER_MODE).toBe(true);
        const makeViewer = () => ({ scene: { requestRenderMode: false, maximumRenderTimeChange: 0, requestRender: vi.fn() } });
        const first = makeViewer(); const replacement = makeViewer();
        initRequestRenderMode(first);
        expect(first.scene.requestRenderMode).toBe(true);
        const release = acquireContinuous(first, 'lease-test')!;
        expect(first.scene.requestRenderMode).toBe(false);
        expect(getContinuousRenderSnapshot(first)).toEqual({ total: 1, tags: { 'lease-test': 1 } });
        expect(getContinuousRenderSnapshot(replacement).total).toBe(0);
        release(); release();
        expect(first.scene.requestRenderMode).toBe(true);
        expect(getContinuousRenderSnapshot(first).total).toBe(0);
        expect(getContinuousRenderSnapshot(replacement).total).toBe(0);
    });

    it('coalesces camera changes and flushes the exact final state on moveEnd', () => {
        vi.useFakeTimers();
        const changed = event(); const moveEnd = event(); const refresh = vi.fn();
        const scheduler = createCameraRefreshScheduler({ camera: { changed, moveEnd }, refresh, intervalMs: 100 });
        changed.raise(); changed.raise(); changed.raise();
        expect(refresh).not.toHaveBeenCalled();
        vi.advanceTimersByTime(99);
        expect(refresh).not.toHaveBeenCalled();
        moveEnd.raise();
        expect(refresh).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(200);
        expect(refresh).toHaveBeenCalledTimes(1);
        scheduler.dispose();
        expect(changed.listeners.size).toBe(0);
        expect(moveEnd.listeners.size).toBe(0);
    });

    it('does not schedule derived camera updates while its scene is inactive', () => {
        vi.useFakeTimers();
        const changed = event(); const moveEnd = event(); const refresh = vi.fn(); let active = false;
        const scheduler = createCameraRefreshScheduler({ camera: { changed, moveEnd }, refresh,
            isActive: () => active, intervalMs: 50 });
        changed.raise(); moveEnd.raise(); vi.advanceTimersByTime(100);
        expect(refresh).not.toHaveBeenCalled();
        active = true; changed.raise(); vi.advanceTimersByTime(50);
        expect(refresh).toHaveBeenCalledOnce();
        scheduler.dispose();
    });

    it('subscribes to Cesium clock ticks only for visible dynamic label owners', () => {
        vi.useFakeTimers();
        const changed = event(); const moveEnd = event(); const onTick = event();
        const viewer: any = {
            isDestroyed: () => false,
            camera: { changed, moveEnd, positionWC: {}, positionCartographic: { height: 100 }, pitch: 0,
                frustum: { fovy: 1 } },
            clock: { currentTime: {}, onTick },
            scene: { canvas: { clientHeight: 600, clientWidth: 800 }, globe: { ellipsoid: {} }, requestRender: vi.fn() },
        };
        const Cesium: any = { EllipsoidalOccluder: class {}, SceneTransforms: {}, Math: {} };
        const layout = createCesiumLabelLayout(Cesium, viewer);
        expect(onTick.listeners.size).toBe(0);
        layout.setLayer('static', [{ entity: { position: { isConstant: true } }, spec: {} } as any]);
        expect(onTick.listeners.size).toBe(0);
        layout.setLayer('dynamic', [{ entity: { position: { isConstant: false } }, spec: {} } as any]);
        expect(onTick.listeners.size).toBe(1);
        layout.setActive(false);
        expect(onTick.listeners.size).toBe(0);
        layout.removeLayer('dynamic');
        layout.setLayer('late-dynamic', [{ entity: { position: { isConstant: false } }, spec: {} } as any]);
        expect(onTick.listeners.size).toBe(0);
        layout.setActive(true);
        expect(onTick.listeners.size).toBe(1);
        layout.removeLayer('late-dynamic');
        expect(onTick.listeners.size).toBe(0);
        layout.dispose();
        expect(changed.listeners.size).toBe(0);
        expect(moveEnd.listeners.size).toBe(0);
    });
});
