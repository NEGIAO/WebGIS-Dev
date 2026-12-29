import { describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref } from 'vue';
import {
    configureBeijingTimeSystem,
    resetBeijingTimeFormatCache,
} from '@cesium-domain/composables/core/cesiumTimeSystem';
import { useCesiumToolModules } from '@cesium-domain/composables/toolModules/useCesiumToolModules';

describe('Beijing time formatting cache and lazy fluid panel mount (P2.3)', () => {
    it('reuses Intl.DateTimeFormat.formatToParts within the same integer second and updates on next second', () => {
        resetBeijingTimeFormatCache();
        const spy = vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts');
        const dateSpy = vi.fn();
        const viewer: any = {
            animation: { viewModel: {} },
            clock: { currentTime: { dayNumber: 2460000, secondsOfDay: 0 } },
            scene: { requestRender: vi.fn() },
        };
        const baseMs = Date.UTC(2026, 11, 29, 4, 0, 0); // 12:00:00 UTC+8
        let currentMs = baseMs;
        const Cesium = {
            JulianDate: {
                toDate: () => new Date(currentMs),
            },
        };
        configureBeijingTimeSystem(viewer, Cesium);
        const { dateFormatter, timeFormatter } = viewer.animation.viewModel;
        const jd = { dayNumber: 2460000, secondsOfDay: 0 };

        expect(dateFormatter(jd)).toBe('2026-12-29');
        expect(timeFormatter(jd)).toBe('12:00:00 UTC+8');
        const callsAfterFirst = spy.mock.calls.length;
        expect(callsAfterFirst).toBe(1);

        // Same second, different milliseconds -> zero new formatToParts calls
        currentMs = baseMs + 500;
        expect(dateFormatter(jd)).toBe('2026-12-29');
        expect(timeFormatter(jd)).toBe('12:00:00 UTC+8');
        expect(spy.mock.calls.length).toBe(callsAfterFirst);

        // Next second, same day -> only time refreshes parts
        currentMs = baseMs + 1000;
        expect(timeFormatter(jd)).toBe('12:00:01 UTC+8');
        expect(dateFormatter(jd)).toBe('2026-12-29');
        expect(spy.mock.calls.length).toBe(callsAfterFirst + 1);
        dateSpy();
        spy.mockRestore();
    });

    it('lazily mounts FluidSimulationPanel on first action and replays queued action once ref attaches', async () => {
        const fluidPanelRef = ref<any>(null);
        const fluidPanelMounted = ref(false);
        const startPickHeightMap = vi.fn();
        const clearFluid = vi.fn();
        const scope = effectScope();
        const tools = scope.run(() =>
            useCesiumToolModules({
                fluidPanelRef,
                fluidPanelMounted,
            }),
        )!;
        try {
            expect(fluidPanelMounted.value).toBe(false);

            // Clearing when never mounted should stay a no-op (no unnecessary mount)
            tools.handleToolAction({ moduleId: 'fluid', actionId: 'clear' });
            expect(fluidPanelMounted.value).toBe(false);

            // Triggering pick mounts panel lazily and waits for instance ref
            tools.handleToolAction({ moduleId: 'fluid', actionId: 'pick' });
            expect(fluidPanelMounted.value).toBe(true);
            expect(startPickHeightMap).not.toHaveBeenCalled();

            fluidPanelRef.value = { startPickHeightMap, clearFluid };
            await nextTick();
            expect(startPickHeightMap).toHaveBeenCalledTimes(1);
        } finally {
            scope.stop();
        }
    });
});
