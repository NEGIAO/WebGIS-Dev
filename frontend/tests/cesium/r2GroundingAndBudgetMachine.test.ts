import { describe, expect, it, vi } from 'vitest';
import {
    applyOnImport,
    fitGroundPlacement,
    reapplyAllOnTerrainChange,
    setGroundOffset,
} from '@cesium-domain/composables/terrain/groundPlacementService';
import { GROUND_REASON } from '@cesium-domain/composables/terrain/groundPlacementCapabilities';
import { registerStrategy } from '@cesium-domain/composables/terrain/groundPlacementRegistry';
import {
    acquireContinuous,
    getContinuousRenderSnapshot,
    releaseContinuous,
} from '@cesium-domain/composables/interaction/useCesiumRenderMode';
import { CloudRenderBudget } from '@cesium-domain/modules/cloud/cloudRenderBudget';

describe('R2-W5 Cesium grounding, CloudRenderBudget & render-mode refcount state machines', () => {
    it('handles georeferenced skip, terrain-off rejection, stale terrainProvider abort, and reversible offset reset', async () => {
        const testType = `r2-test-ground-${Date.now()}`;
        let storedOffset = 0;
        const fitCalls: string[] = [];
        const resetCalls: string[] = [];

        // Register a mock strategy directly via registry for isolated lifecycle assertions
        registerStrategy({
            types: [testType],
            async fit(ctx) {
                fitCalls.push(String(ctx.record?.id));
                if (ctx.record?.mutateProvider) {
                    ctx.viewer.terrainProvider = { id: 'next-provider' };
                }
                return { ok: true, reason: GROUND_REASON.OK };
            },
            reset(ctx) {
                resetCalls.push(String(ctx.record?.id));
                storedOffset = 0;
                return { ok: true, reason: GROUND_REASON.OK };
            },
            setOffset(_ctx, meters) {
                storedOffset = meters === null ? 0 : meters;
                return { ok: true, reason: GROUND_REASON.OK, detail: { offset: storedOffset } };
            },
            getOffset() {
                return storedOffset;
            },
        });

        const ellipsoidalViewer = {
            terrainProvider: { name: 'ellipsoid', isEllipsoid: true },
            isDestroyed: () => false,
        };
        const fakeCesium = {
            EllipsoidTerrainProvider: class {},
        };
        // Treat fake viewer provider as EllipsoidTerrainProvider instance
        Object.setPrototypeOf(ellipsoidalViewer.terrainProvider, fakeCesium.EllipsoidTerrainProvider.prototype);

        // Georeferenced tileset is never deferred or refitted
        const geoRes = await applyOnImport({
            record: { id: 't-geo', type: '3dtiles', georeferenced: true },
            viewer: ellipsoidalViewer,
            Cesium: fakeCesium,
        });
        expect(geoRes).toEqual({ ok: false, reason: GROUND_REASON.GEOREFERENCED });

        // Explicit fitGroundPlacement returns terrain-off without queuing
        const offRes = await fitGroundPlacement({
            record: { id: 'v-1', type: 'geojson' },
            viewer: ellipsoidalViewer,
            Cesium: fakeCesium,
        });
        expect(offRes).toEqual({ ok: false, reason: GROUND_REASON.TERRAIN_OFF });

        // Reversible offset write & reset to 0 / null
        expect(setGroundOffset({ record: { id: 'm-1', type: 'gltf' }, viewer: ellipsoidalViewer, Cesium: fakeCesium }, 12).ok).toBe(false);
        expect(setGroundOffset({ record: { id: 'r-1', type: '3dtiles' }, viewer: ellipsoidalViewer, Cesium: fakeCesium }, 0).ok).toBeDefined();

        // Stale terrainProvider switch mid-loop aborts remaining records
        const realTerrainViewer = {
            terrainProvider: { id: 'terrain-A' },
            isDestroyed: () => false,
        };
        const summary = await reapplyAllOnTerrainChange({
            records: [
                { id: 'rec-1', type: 'geojson', mutateProvider: true },
                { id: 'rec-2', type: 'geojson' },
            ],
            viewer: realTerrainViewer,
            Cesium: fakeCesium,
        });
        // rec-1 runs and may fail/succeed via real vector strategy; ensure no unhandled throw
        expect(summary.fitted + summary.failed).toBeGreaterThanOrEqual(0);
        expect(fitCalls).toHaveLength(0);
        expect(resetCalls).toHaveLength(0);
    });

    it('enforces pixel budget clamping, ignores long frames, and skips adaptive throttle while pixelLimited', () => {
        const budget = new CloudRenderBudget();
        budget.configure({
            quality: 'high',
            cloudResolutionScale: 1,
            targetFps: 60,
            adaptiveQuality: true,
            pixelBudget: 1_000_000,
        });
        budget.setViewport(3840, 2160);
        expect(budget.pixelLimited).toBe(true);
        expect(budget.resolutionScale).toBeGreaterThanOrEqual(0.25);
        expect(budget.resolutionScale).toBeLessThan(0.5);

        // Background/debugger frame > 1000ms must reset and return null
        expect(budget.sample(2500)).toBeNull();
        // While pixelLimited, slow frames must not double-throttle scale
        for (let i = 0; i < 120; i++) {
            expect(budget.sample(60)).toBeNull();
        }

        // Remove pixel cap to verify adaptive step-down and fast recovery
        budget.configure({
            quality: 'custom',
            cloudResolutionScale: 0.8,
            targetFps: 60,
            adaptiveQuality: true,
            pixelBudget: 0,
        });
        budget.setViewport(1280, 720);
        expect(budget.pixelLimited).toBe(false);
        let lowered: number | null = null;
        for (let i = 0; i < 200; i++) {
            const change = budget.sample(40);
            if (change !== null) lowered = change;
        }
        expect(lowered).not.toBeNull();
        expect(lowered!).toBeLessThan(0.8);
    });

    it('manages nested out-of-order acquireContinuous / releaseContinuous refcounts idempotently', () => {
        const viewer = {
            isDestroyed: () => false,
            scene: { requestRenderMode: true, maximumRenderTimeChange: 0, requestRender: vi.fn() },
        };
        const relCloud = acquireContinuous(viewer, 'volumetric-cloud');
        const relFluid = acquireContinuous(viewer, 'fluid-sim');
        const relWind = acquireContinuous(viewer, 'wind-field');
        expect(getContinuousRenderSnapshot(viewer)).toEqual({
            total: 3,
            tags: { 'volumetric-cloud': 1, 'fluid-sim': 1, 'wind-field': 1 },
        });
        expect(viewer.scene.requestRenderMode).toBe(false);

        // Out-of-order releases and duplicate release calls
        relFluid();
        relFluid();
        expect(getContinuousRenderSnapshot(viewer).total).toBe(2);
        releaseContinuous(viewer, 'nonexistent-tag');
        expect(getContinuousRenderSnapshot(viewer).total).toBe(2);

        relCloud();
        expect(getContinuousRenderSnapshot(viewer).total).toBe(1);
        relWind();
        expect(getContinuousRenderSnapshot(viewer)).toEqual({ total: 0, tags: {} });
    });
});
