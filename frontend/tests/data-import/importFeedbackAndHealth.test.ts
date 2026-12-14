import { beforeEach, describe, expect, it, vi } from 'vitest';
const messages = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), warning: vi.fn() }));
vi.mock('@common/shell/useMessage', () => ({ useMessage: () => messages }));
import { publishImportFeedback } from '../../src/domains/common/data-import/pipeline/feedback';
import { listLayerHealth, registerLayerHealth, reportLayerHealth } from '../../src/domains/common/data-import/pipeline/layerHealth';
import { ImportResourceScope } from '../../src/domains/common/data-import/pipeline/resourceScope';
import type { ImportRequest, ImportResult } from '../../src/domains/common/data-import/pipeline/types';

const request: ImportRequest = { sceneId: 'feedback-test', engine: 'ol', source: { kind: 'file' }, displayName: '道路' };
function result(status: ImportResult['status']): ImportResult {
    return { taskId: 'feedback-task', status, success: status === 'succeeded', layers: [], items: [], diagnostics: [{ code: 'UNKNOWN', message: '数据无效', stage: 'parsing', severity: 'error' }],
        counts: { prepared: 1, committed: status === 'succeeded' ? 1 : 0, failed: status === 'failed' ? 1 : 0, cancelled: status === 'cancelled' ? 1 : 0 } };
}
beforeEach(() => { vi.clearAllMocks(); });

describe('single import feedback ownership', () => {
    it('failed or missing inline consumers fall back to visible failure; actual consumers suppress duplicate toast', async () => {
        await publishImportFeedback({ ...request, feedback: { kind: 'inline' } }, result('failed'));
        expect(messages.error).toHaveBeenCalledTimes(1);
        await publishImportFeedback({ ...request, feedback: { kind: 'agent', consume: () => { throw new Error('consumer unavailable'); } } }, result('failed'));
        expect(messages.error).toHaveBeenCalledTimes(2);
        await publishImportFeedback({ ...request, feedback: { kind: 'agent', consume: vi.fn() } }, result('failed'));
        expect(messages.error).toHaveBeenCalledTimes(2);
    });

    it('partial batches use one summary and cancellation avoids an error toast', async () => {
        const partial = result('partial'); partial.counts = { prepared: 3, committed: 1, failed: 1, cancelled: 1 };
        await publishImportFeedback({ ...request, feedback: 'batch' }, partial);
        expect(messages.warning).toHaveBeenCalledWith(expect.stringContaining('成功 1，失败 1，取消 1'), expect.anything());
        await publishImportFeedback(request, result('cancelled')); expect(messages.error).not.toHaveBeenCalled();
    });

    it('structured HTTP causes outrank legacy generic messages and feedback labels redact credentials', async () => {
        const failed = result('failed'); failed.diagnostics.push({ code: 'HTTP_NOT_FOUND', message: '资源不存在（HTTP 404）', severity: 'error', stage: 'fetching', httpStatus: 404 });
        await publishImportFeedback({ ...request, displayName: 'https://host/city?token=secret' }, failed);
        const text = messages.error.mock.calls[0]?.[0] as string;
        expect(text).toContain('HTTP 404'); expect(text).not.toContain('secret');
    });
});

describe('streamed layer health ownership', () => {
    it('aggregates tile error storms, redacts resources and prevents obsolete callbacks after source replacement', async () => {
        const oldDispose = vi.fn();
        const old = registerLayerHealth({ ownerId: 'health-city', sceneId: 'health-test', engine: 'cesium', sourceRevision: 1, displayName: '城市', dispose: oldDispose });
        for (let i = 0; i < 30; i++) old.report({ message: 'tile failed', resource: 'https://example.com/tile?token=secret' });
        await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
        expect(messages.warning).toHaveBeenCalledTimes(1);
        expect(listLayerHealth().find((entry) => entry.ownerId === 'health-city')?.count).toBe(30);
        expect(JSON.stringify(listLayerHealth())).not.toContain('secret');
        const replacement = registerLayerHealth({ ownerId: 'health-city', sceneId: 'health-test', engine: 'cesium', sourceRevision: 2, displayName: '城市' });
        expect(oldDispose).toHaveBeenCalledTimes(1); old.dispose(); old.report({ message: 'obsolete event' });
        expect(listLayerHealth().find((entry) => entry.ownerId === 'health-city')?.count).toBe(0);
        replacement.report({ message: 'new tile failed' }); replacement.dispose(); reportLayerHealth('health-city', { message: 'after removal' });
        await new Promise<void>((resolve) => { setTimeout(resolve, 0); }); expect(messages.warning).toHaveBeenCalledTimes(1);
        expect(listLayerHealth().some((entry) => entry.ownerId === 'health-city')).toBe(false);
    });

    it('same owner IDs in different scenes do not replace each other and ambiguous reporting cannot leak across scenes', () => {
        const one = registerLayerHealth({ ownerId: 'same-owner', sceneId: 'scene-one', engine: 'ol', displayName: 'One' });
        const two = registerLayerHealth({ ownerId: 'same-owner', sceneId: 'scene-two', engine: 'ol', displayName: 'Two' });
        expect(reportLayerHealth('same-owner', { message: 'ambiguous' })).toBe(false);
        expect(reportLayerHealth('same-owner', { message: 'one' }, 'scene-one', 'ol')).toBe(true);
        expect(listLayerHealth().find((entry) => entry.ownerId === 'same-owner' && entry.sceneId === 'scene-two')?.count).toBe(0);
        one.dispose(); two.dispose();
    });
});

describe('resource scope', () => {
    it('single-resource transfer and whole-owner transfer prevent accidental rollback', async () => {
        const releaseOne = vi.fn(); const releaseTwo = vi.fn();
        const scope = new ImportResourceScope(); const transferOne = scope.defer(releaseOne); scope.defer(releaseTwo); transferOne();
        await scope.dispose(); await scope.dispose(); expect(releaseOne).not.toHaveBeenCalled(); expect(releaseTwo).toHaveBeenCalledTimes(1);
        const owner = new ImportResourceScope(); owner.defer(releaseOne); owner.transfer(); await owner.dispose(); expect(releaseOne).not.toHaveBeenCalled();
        owner.defer(releaseOne); await Promise.resolve(); expect(releaseOne).toHaveBeenCalledTimes(1);
    });
});
