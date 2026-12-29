import { beforeEach, describe, expect, it, vi } from 'vitest';
import { computed } from 'vue';
import { setActivePinia, createPinia } from 'pinia';
import zhCN from '@/locales/zh-CN/cesium-basic';
import enUS from '@/locales/en-US/cesium-basic';

describe('2026-12-24 深度体检修复回归', () => {
    beforeEach(() => {
        vi.resetModules();
        vi.restoreAllMocks();
        setActivePinia(createPinia());
    });

    it('useCesiumBasemapSwitcher: isCircuitOpen 为响应式 ref，旧 provider errorEvent 不串扰新底图（Cesium 1.146）', async () => {
        const { useCesiumBasemapSwitcher } = await import(
            '@cesium-domain/composables/layers/useCesiumBasemapSwitcher'
        );

        const makeEvent = () => {
            const listeners = new Set<(err?: any) => void>();
            return {
                addEventListener: (fn: (err?: any) => void) => {
                    listeners.add(fn);
                    return () => listeners.delete(fn);
                },
                removeEventListener: (fn: (err?: any) => void) => listeners.delete(fn),
                raise: (err?: any) => {
                    for (const fn of [...listeners]) fn(err);
                },
            };
        };

        const oldErrorEvent = makeEvent();
        const newErrorEvent = makeEvent();

        let currentLayer: any = {
            imageryProvider: { _descriptorId: 'old_layer', errorEvent: oldErrorEvent },
        };
        const activeBasemap = { value: 'old_preset' };

        const switcher = useCesiumBasemapSwitcher({
            getViewer: () => ({
                imageryLayers: {
                    length: 1,
                    get: () => currentLayer,
                },
                scene: { globe: { tileLoadProgressEvent: makeEvent() } },
            }),
            activeBasemap,
            applyBasemap: (presetId: string) => {
                currentLayer = {
                    imageryProvider: {
                        _descriptorId: presetId === 'old_preset' ? 'old_layer' : 'new_layer',
                        errorEvent: presetId === 'old_preset' ? oldErrorEvent : newErrorEvent,
                    },
                };
                return true;
            },
            resolvePresetLayerIds: (presetId: string) =>
                presetId === 'old_preset' ? ['old_layer'] : ['new_layer'],
            message: { warning: vi.fn(), error: vi.fn() },
            circuitBreakThreshold: 1,
        });

        const circuitComputed = computed(() => switcher.isCircuitOpen.value);
        expect(circuitComputed.value).toBe(false);

        switcher.switchBasemap('old_preset');
        switcher.switchBasemap('new_preset');

        // 旧底图 errorEvent 晚到触发，不得触发熔断
        oldErrorEvent.raise(new Error('stale failure'));
        await Promise.resolve();
        expect(circuitComputed.value).toBe(false);

        // 重置与直接触发后 computed 须实时响应
        switcher.isCircuitOpen.value = true;
        expect(circuitComputed.value).toBe(true);
        switcher.resetCircuitBreaker();
        expect(circuitComputed.value).toBe(false);
    });

    it('runtimeMapTokens: 初次加载失败不锁死，force:true 重载不保留已移除 token', async () => {
        const apiMock = vi.fn();
        vi.doMock('@/api/backend/runtime', () => ({
            apiGetRuntimeMapTokens: apiMock,
        }));
        const mod = await import('@common/services/runtimeMapTokens');
        mod.clearRuntimeMapTokensCache();

        apiMock.mockRejectedValueOnce(new Error('network down'));
        const first = await mod.loadRuntimeMapTokens({ silent: true });
        expect(first.tiandituTk).toBe('');

        // 失败后不得锁死，下次调用必须重试
        apiMock.mockResolvedValueOnce({
            data: {
                tianditu_tk: 'tk-1',
                token_pools: { tianditu_tk: ['tk-1', 'tk-2'] },
            },
        });
        const second = await mod.loadRuntimeMapTokens({ silent: true });
        expect(second.tiandituTokens).toEqual(['tk-1', 'tk-2']);
        expect(apiMock).toHaveBeenCalledTimes(2);

        // force:true 返回精简池时，已移除的旧 token 不得残留
        apiMock.mockResolvedValueOnce({
            data: {
                tianditu_tk: 'tk-new',
                token_pools: { tianditu_tk: ['tk-new'] },
            },
        });
        const third = await mod.loadRuntimeMapTokens({ force: true, silent: true });
        expect(third.tiandituTokens).toEqual(['tk-new']);
        expect(third.tiandituTk).toBe('tk-new');
    });

    it('agentChatStream: 有登录态时不发 X-Guest-Token，支持 CRLF/EOF 无尾换行且释放 reader', async () => {
        vi.doMock('@common/user/services/auth', () => ({
            getAuthToken: () => 'auth-jwt',
            getBackendBearerToken: () => 'auth-jwt',
            getOrCreateGuestDeviceId: () => 'dev-1',
            getPresenceClientId: () => 'cli-1',
            markSessionExpired: vi.fn(),
            readShareModeFromUrl: () => true,
        }));
        vi.doMock('@common/user/services/guestTokenStore', () => ({
            getGuestToken: () => 'guest-should-not-send',
        }));

        const encoder = new TextEncoder();
        const chunks = [
            encoder.encode('data: {"type":"delta","delta":"你好"}\r\n\r\n'),
            encoder.encode('data: {"type":"final","reply":"你好世界","model":"m1"}'),
        ];
        let idx = 0;
        const cancelMock = vi.fn().mockResolvedValue(undefined);
        const releaseLockMock = vi.fn();

        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: true,
                body: {
                    getReader: () => ({
                        read: async () =>
                            idx < chunks.length
                                ? { value: chunks[idx++], done: false }
                                : { value: undefined, done: true },
                        cancel: cancelMock,
                        releaseLock: releaseLockMock,
                    }),
                },
            }),
        );

        const { defaultProxyChatStream } = await import('@/api/backend/agent');
        const deltas: string[] = [];
        const res = await defaultProxyChatStream(
            { message: 'hi' },
            { onDelta: (acc) => deltas.push(acc) },
        );

        const [, init] = (globalThis.fetch as any).mock.calls[0];
        expect(init.headers.Authorization).toBe('Bearer auth-jwt');
        expect(init.headers['X-Guest-Token']).toBeUndefined();
        expect(init.headers['X-Share-Mode']).toBe('1');
        expect(init.headers['X-Guest-Allow']).toBe('1');
        expect(deltas).toEqual(['你好']);
        expect(res.reply).toBe('你好世界');
        expect(releaseLockMock).toHaveBeenCalledTimes(1);
    });

    it('gltfLoader.getAutoPlaceCoords: camera.positionWC 缺失时安全返回 null 不抛错', async () => {
        const { getAutoPlaceCoords } = await import(
            '@cesium-domain/composables/dataImport/loaders/gltfLoader'
        );
        const fakeViewer = {
            canvas: { clientWidth: 800, clientHeight: 600 },
            scene: { pickPositionSupported: false, globe: { ellipsoid: {} } },
            camera: { pickEllipsoid: () => undefined, positionWC: undefined },
        };
        const fakeCesium = {
            Cartesian2: class {
                constructor(
                    public x: number,
                    public y: number,
                ) {}
            },
            Cartographic: {
                fromCartesian: () => {
                    throw new Error('should not be called when positionWC is undefined');
                },
            },
        };
        await expect(getAutoPlaceCoords(fakeViewer, fakeCesium)).resolves.toBeNull();
    });

    it('useDownloadStore: 丢弃旧任务过期响应并在 404 时停止轮询', async () => {
        const statusMock = vi.fn();
        vi.doMock('@/api/download', () => ({
            apiDownloadCreateTask: vi.fn(),
            apiDownloadTaskStatus: statusMock,
            apiDownloadCancelTask: vi.fn(),
            apiDownloadListMyTasks: vi.fn(),
            apiEstimateTileCount: vi.fn(),
        }));
        const { useDownloadStore } = await import('@common/data-import/stores/useDownloadStore');
        const store = useDownloadStore();

        let resolveOld!: (v: any) => void;
        statusMock.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    resolveOld = resolve;
                }),
        );

        store.taskId = 'task-old';
        const oldPoll = store.pollOnce();
        store.taskId = 'task-new';
        resolveOld({ status: 'success', progress: 100 });
        await oldPoll;
        expect(store.status).not.toBe('success');

        vi.stubGlobal('window', {
            setInterval: globalThis.setInterval.bind(globalThis),
            clearInterval: globalThis.clearInterval.bind(globalThis),
        });
        const err404: any = new Error('not found');
        err404.status = 404;
        statusMock.mockRejectedValueOnce(err404);
        store.startPolling(60_000);
        await Promise.resolve();
        await Promise.resolve();
        expect(store.isPolling).toBe(false);
    });

    it('i18n: cesium.drawMeasure.toast.coordsCopied 在中英文包均已登记且含 {count}', () => {
        expect(zhCN.drawMeasure.toast.coordsCopied).toContain('{count}');
        expect(enUS.drawMeasure.toast.coordsCopied).toContain('{count}');
    });
});
