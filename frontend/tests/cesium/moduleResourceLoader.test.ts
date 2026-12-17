import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useAppStore } from '../../src/domains/common/app/stores/useAppStore';
import {
    createModuleLoadingSession,
    fetchBlobUrlWithProgress,
    isAbortError,
} from '../../src/domains/cesium/utils/moduleResourceLoader';

function createStreamResponse(chunks: Uint8Array[], contentLength?: number, contentType = 'application/octet-stream') {
    let idx = 0;
    const headers = new Map<string, string>();
    if (contentLength !== undefined) headers.set('content-length', String(contentLength));
    headers.set('content-type', contentType);
    return {
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: { get: (k: string) => headers.get(k.toLowerCase()) ?? null },
        body: {
            getReader: () => ({
                read: vi.fn(async () => {
                    if (idx >= chunks.length) return { done: true, value: undefined };
                    return { done: false, value: chunks[idx++] };
                }),
                cancel: vi.fn(async () => {}),
            }),
        },
    } as unknown as Response;
}

describe('moduleResourceLoader', () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        vi.restoreAllMocks();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('opens HUD overlay, reports real-time bytes and progress, switches stage, and closes cleanly', () => {
        const store = useAppStore();
        const session = createModuleLoadingSession({
            owner: 'test-module',
            title: '测试模块加载中…',
            label: '下载资源',
            cancelable: true,
        });

        session.start();
        expect(store.loading).toBe(true);
        expect(store.loadingText).toBe('测试模块加载中…');
        expect(store.loadingOwner).toBe('test-module');
        expect(store.loadingCancelable).toBe(true);

        session.reportFileProgress('model.glb', 256, 1024);
        expect(store.loadingProgress).toBeCloseTo(0.25, 5);
        expect(store.loadingProgressDetail?.loaded).toBe(256);
        expect(store.loadingProgressDetail?.total).toBe(1024);
        expect(store.loadingProgressDetail?.unit).toBe('bytes');
        expect(store.loadingProgressDetail?.message).toContain('model.glb');

        // 未知总大小时不伪造百分比
        session.reportFileProgress('unknown.bin', 512, 0);
        expect(store.loadingProgressDetail?.loaded).toBe(512);
        expect(store.loadingProgressDetail?.total).toBeUndefined();

        // 切换到非网络阶段时清除字节计数并更新阶段进度
        session.setStage('正在初始化物理引擎…', 0.85, '初始化');
        expect(store.loadingProgress).toBeCloseTo(0.85, 5);
        expect(store.loadingProgressDetail?.loaded).toBeUndefined();
        expect(store.loadingProgressDetail?.label).toBe('初始化');
        expect(store.loadingProgressDetail?.message).toBe('正在初始化物理引擎…');

        // owner 隔离：外部不匹配 owner 的 finish/hide 不关闭本遮罩
        store.hideLoading('other-owner');
        expect(store.loading).toBe(true);

        session.finish();
        expect(store.loading).toBe(false);
    });

    it('aborts signal and invokes onCancel once when cancelled via store', () => {
        const store = useAppStore();
        const onCancel = vi.fn();
        const session = createModuleLoadingSession({
            owner: 'cancel-test',
            title: '可取消加载',
            onCancel,
        });

        session.start();
        expect(session.isAborted).toBe(false);

        store.cancelLoading();
        expect(store.loading).toBe(false);
        expect(session.isAborted).toBe(true);
        expect(session.signal.aborted).toBe(true);
        expect(onCancel).toHaveBeenCalledTimes(1);

        // 幂等再取消不再重复回调
        session.cancel();
        expect(onCancel).toHaveBeenCalledTimes(1);
    });

    it('superseded same-owner session neither closes the newer mask nor writes stale progress', () => {
        const store = useAppStore();
        const first = createModuleLoadingSession({ owner: 'shared-owner', title: '第一轮加载' });
        const second = createModuleLoadingSession({ owner: 'shared-owner', title: '第二轮加载' });

        first.start();
        second.start();
        expect(store.loading).toBe(true);
        expect(store.loadingOwner).toBe('shared-owner');
        expect(store.loadingText).toBe('第二轮加载');

        // 旧会话收尾不得关闭新会话遮罩
        first.finish();
        expect(store.loading).toBe(true);

        // 旧会话迟到的阶段/进度上报不得污染新遮罩
        first.setStage('旧阶段', 0.99, '旧');
        first.reportFileProgress('old.bin', 9, 10);
        expect(store.loadingProgressDetail?.message ?? '').not.toContain('old.bin');
        expect(store.loadingProgress).not.toBeCloseTo(0.99, 2);

        second.reportFileProgress('new.bin', 5, 10);
        expect(store.loadingProgress).toBeCloseTo(0.5, 5);
        expect(store.loadingProgressDetail?.message).toContain('new.bin');

        second.finish();
        expect(store.loading).toBe(false);
    });

    it('abortSilent closes mask and aborts signal without invoking user onCancel', () => {
        const store = useAppStore();
        const onCancel = vi.fn();
        const session = createModuleLoadingSession({
            owner: 'silent-test',
            title: '静默取消',
            onCancel,
        });
        session.start();
        session.abortSilent();
        expect(store.loading).toBe(false);
        expect(session.isAborted).toBe(true);
        expect(onCancel).not.toHaveBeenCalled();
    });

    it('fetchBlobUrlWithProgress streams remote URL into revocable blobUrl and passes through blob:/data:', async () => {
        const inlineRes = await fetchBlobUrlWithProgress('blob:https://example.com/123');
        expect(inlineRes.blobUrl).toBe('blob:https://example.com/123');
        expect(inlineRes.blob).toBeNull();
        inlineRes.revoke();

        const chunkA = new Uint8Array([1, 2, 3, 4]);
        const chunkB = new Uint8Array([5, 6, 7, 8, 9, 10]);
        const fetchMock = vi.fn(async () => createStreamResponse([chunkA, chunkB], 10));
        const createObjectURL = vi.fn(() => 'blob:mock/drone');
        const revokeObjectURL = vi.fn();
        vi.stubGlobal('fetch', fetchMock);
        vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });

        const progressEvents: Array<[string, number, number]> = [];
        const remote = await fetchBlobUrlWithProgress('./glb/drone.glb', {
            onFileProgress: (file, loaded, total) => progressEvents.push([file, loaded, total]),
        });

        expect(remote.blobUrl).toBe('blob:mock/drone');
        expect(remote.basePath).toBe('./glb/');
        expect(remote.blob?.size).toBe(10);
        expect(progressEvents).toEqual([
            ['drone.glb', 4, 10],
            ['drone.glb', 10, 10],
            ['drone.glb', 10, 10],
        ]);

        remote.revoke();
        remote.revoke();
        expect(revokeObjectURL).toHaveBeenCalledTimes(1);
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock/drone');
    });

    it('useCesiumWind shows HUD progress overlay during wind_globe.json fetch and supports silent cancel', async () => {
        vi.doMock('@cesium-domain/modules/wind/Wind2D', () => ({
            default: class MockWind2D {
                flyTo = vi.fn();
                destroy = vi.fn();
                updateOptions = vi.fn();
            },
        }));
        vi.doMock('@cesium-domain/composables/interaction/useCesiumRenderMode', () => ({
            acquireContinuous: vi.fn(() => vi.fn()),
        }));

        const { useCesiumWind } = await import('../../src/domains/cesium/modules/wind/useCesiumWind');
        const store = useAppStore();
        const message = { error: vi.fn(), success: vi.fn(), info: vi.fn() };
        const viewer = { isDestroyed: () => false };

        let releaseRead!: () => void;
        const gate = new Promise<void>((resolve) => { releaseRead = resolve; });

        const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => ({
            ok: true,
            status: 200,
            statusText: 'OK',
            headers: { get: (k: string) => (k.toLowerCase() === 'content-length' ? '2048' : null) },
            body: {
                getReader: () => ({
                    read: vi.fn(async () => {
                        await gate;
                        if (init?.signal?.aborted) {
                            const err = new Error('Aborted');
                            err.name = 'AbortError';
                            throw err;
                        }
                        return { done: true, value: undefined };
                    }),
                    cancel: vi.fn(async () => {}),
                }),
            },
        }) as unknown as Response);
        vi.stubGlobal('fetch', fetchMock);

        const wind = useCesiumWind({ getViewer: () => viewer, message });
        const pending = wind.loadWindFromGlobe();
        await Promise.resolve();

        expect(store.loading).toBe(true);
        expect(store.loadingOwner).toBe('cesium-wind');
        expect(store.loadingCancelable).toBe(true);

        // 触发用户取消
        store.cancelLoading();
        releaseRead();
        await pending;

        expect(store.loading).toBe(false);
        expect(wind.windParams.value.windEnabled).toBe(false);
        expect(message.error).not.toHaveBeenCalled();
        expect(message.info).toHaveBeenCalledWith('已取消风场数据加载');
        expect(isAbortError({ name: 'AbortError' })).toBe(true);
    });
});
