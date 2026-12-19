import { afterEach, describe, expect, it } from 'vitest';
import {
    configureImportFeedback,
    listImportTaskSummaries,
    startImport,
    submitImportInput,
} from '../../src/domains/common/data-import/pipeline/service';
import type { ImportRequest, LayerRef } from '../../src/domains/common/data-import/pipeline/types';

let sequence = 0;
const disposers: Array<() => void> = [];

afterEach(() => {
    disposers.splice(0).reverse().forEach((dispose) => dispose());
});

function setup(activity?: ImportRequest['activity']) {
    disposers.push(configureImportFeedback(() => undefined));
    const sceneId = `input-guard-${++sequence}`;
    const request: ImportRequest = {
        sceneId,
        engine: 'ol',
        source: { kind: 'test' },
        displayName: sceneId,
        activity,
    };
    const layer: LayerRef = { sceneId, engine: 'ol', layerId: sceneId, tocNodeId: `ol:${sceneId}` };
    return { request, layer };
}

describe('waitForInput overlay protocol guard', () => {
    it('rejects overlay display for a non-overlay-renderable kind instead of suspending forever', async () => {
        const { request } = setup();
        const result = await startImport(request, (context) =>
            context.waitForInput({ kind: 'custom', display: 'overlay', prompt: 'custom prompt' }),
        ).result;

        expect(result.status).toBe('failed');
        expect(
            result.diagnostics.some(
                (entry) => entry.code === 'INPUT_INVALID' && entry.message.includes('overlay'),
            ),
        ).toBe(true);
    });

    it('rejects overlay requests from a background task hidden from the import mask', async () => {
        const { request } = setup('background');
        const handle = startImport(request, (context) =>
            context.waitForInput({ kind: 'crs-confirm', display: 'overlay', meta: { code: 'EPSG:4547' } }),
        );
        const result = await handle.result;

        expect(result.status).toBe('failed');
        expect(
            result.diagnostics.some(
                (entry) => entry.code === 'INPUT_INVALID' && entry.message.includes('后台'),
            ),
        ).toBe(true);
        const summary = listImportTaskSummaries().find((entry) => entry.taskId === handle.taskId);
        expect(summary?.activity).toBe('background');
    });

    it('still accepts overlay crs-confirm for foreground tasks', async () => {
        const { request, layer } = setup();
        const handle = startImport(request, async (context) => {
            await context.waitForInput({
                kind: 'crs-confirm',
                display: 'overlay',
                meta: { code: 'EPSG:4547' },
            });
            return layer;
        });

        await new Promise((resolve) => setTimeout(resolve, 40));
        const pending = handle.pendingInputs();
        expect(pending).toHaveLength(1);
        expect(pending[0]?.kind).toBe('crs-confirm');
        await submitImportInput(handle.taskId, {
            itemId: pending[0]!.itemId,
            requestId: pending[0]!.requestId,
            value: { action: 'confirm' },
        });
        expect((await handle.result).status).toBe('succeeded');
    });
});
