import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ImportResourceScope,
    listLayerHealth,
    registerImportPort,
    registerLayerHealth,
    reportLayerHealth,
    startImport,
    subscribeLayerHealth,
} from '@common/data-import/pipeline';
import {
    createOlImportResourceLease,
    rollbackOlImportLayer,
} from '@ol/data-import/importTransaction';

vi.mock('@common/data-protocol/querySource', () => ({
    unregisterQuerySource: vi.fn(),
}));

vi.mock('@common/data-import/crs/sourceSnapshot', () => ({
    forgetSourceSnapshot: vi.fn(),
}));

describe('R2-W5 data-import pipeline state machine & rollback compensation', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('rolls back LIFO resources, preserves remaining cleanups when one throws, and handles late allocations', async () => {
        const order: string[] = [];
        const errors: unknown[] = [];
        const scope = new ImportResourceScope((err) => errors.push(err));

        scope.defer(() => {
            order.push('first');
        });
        scope.defer(() => {
            order.push('second-throws');
            throw new Error('cleanup boom');
        });
        scope.defer(() => {
            order.push('third');
        });

        await scope.dispose();
        expect(order).toEqual(['third', 'second-throws', 'first']);
        expect(errors).toHaveLength(1);

        // Late allocation after dispose is cleaned immediately
        let lateCleaned = false;
        scope.defer(() => {
            lateCleaned = true;
        });
        await Promise.resolve();
        expect(lateCleaned).toBe(true);

        // Transfer cancels pending rollback and immediately cleans subsequent allocations
        let transferredCleaned = false;
        let postTransferCleaned = false;
        const transferredScope = new ImportResourceScope();
        transferredScope.defer(() => {
            transferredCleaned = true;
        });
        transferredScope.transfer();
        await transferredScope.dispose();
        expect(transferredCleaned).toBe(false);
        transferredScope.defer(() => {
            postTransferCleaned = true;
        });
        await Promise.resolve();
        expect(postTransferCleaned).toBe(true);
    });

    it('collects rollbackOlImportLayer errors into AggregateError while still removing record and disposing layers', () => {
        const disposed: string[] = [];
        const map = {
            removeLayer: vi.fn(() => {
                throw new Error('remove failed');
            }),
        };
        const layer = {
            dispose: vi.fn(() => disposed.push('layer')),
        };
        const records = [
            { id: 'keep-me' },
            {
                id: 'drop-me',
                layer,
                _disposePresentation: () => {
                    disposed.push('presentation');
                    throw new Error('pres failed');
                },
                _disposeImportResources: () => disposed.push('resources'),
            },
        ];

        expect(() => rollbackOlImportLayer(map, records, 'drop-me')).toThrow(AggregateError);
        expect(records.map((r) => r.id)).toEqual(['keep-me']);
        expect(disposed).toEqual(['presentation', 'resources', 'layer']);
    });

    it('revokes object URLs exactly once when the final lease holder releases', () => {
        const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        const lease = createOlImportResourceLease(['blob:a', 'blob:b']);
        const rel1 = lease.retain();
        const rel2 = lease.retain();

        lease.release();
        rel1();
        rel1(); // idempotent double release
        expect(revokeSpy).not.toHaveBeenCalled();

        rel2();
        expect(revokeSpy).toHaveBeenCalledTimes(2);
        expect(revokeSpy).toHaveBeenNthCalledWith(1, 'blob:a');
        expect(revokeSpy).toHaveBeenNthCalledWith(2, 'blob:b');
    });

    it('rejects committing a cancelled import before ownership transfer and tracks layer health recovery', async () => {
        const sceneId = `r2-scene-${Date.now()}`;
        const unregisterPort = registerImportPort({
            engine: 'ol',
            sceneId,
            ensureReady: async () => true,
        } as any);

        let rolledBack = false;
        try {
            const handle = startImport(
                {
                    engine: 'ol',
                    sceneId,
                    displayName: 'r2-cancel-race.geojson',
                    source: { kind: 'file', name: 'r2-cancel-race.geojson' },
                    feedback: 'silent',
                },
                async (ctx) => {
                    ctx.defer(() => {
                        rolledBack = true;
                    });
                    handle.cancel();
                    ctx.assertCurrent();
                    return {
                        layers: [{ sceneId, engine: 'ol', layerId: 'l1', tocNodeId: 'n1' }],
                    } as any;
                },
            );
            const result = await handle.result;
            expect(result.status).toBe('cancelled');
            expect(rolledBack).toBe(true);
        } finally {
            unregisterPort();
        }

        // Layer health degradation and recovery cycle
        const ownerId = `owner-${Date.now()}`;
        const changes = vi.fn();
        const unsub = subscribeLayerHealth(changes);
        const h1 = registerLayerHealth({
            ownerId,
            sceneId,
            engine: 'ol',
            displayName: 'https://user:pass@example.test/tiles',
        });
        try {
            expect(reportLayerHealth(ownerId, { message: 'tile 500', httpStatus: 500 }, sceneId, 'ol')).toBe(true);
            let snap = listLayerHealth().find((s) => s.ownerId === ownerId);
            expect(snap?.status).toBe('degraded');
            expect(snap?.count).toBe(1);

            h1.report({ message: 'recovered', recovered: true });
            snap = listLayerHealth().find((s) => s.ownerId === ownerId);
            expect(snap?.status).toBe('healthy');
            expect(snap?.count).toBe(0);
            expect(snap?.lastEvent).toBeUndefined();
            expect(changes).toHaveBeenCalled();

            // Ambiguous owner lookup across two scenes is never broadcast
            const h2 = registerLayerHealth({
                ownerId,
                sceneId: `${sceneId}-b`,
                engine: 'ol',
                displayName: 'dup-owner',
            });
            expect(reportLayerHealth(ownerId, { message: 'ambiguous' })).toBe(false);
            h2.dispose();
        } finally {
            h1.dispose();
            unsub();
        }
    });
});
