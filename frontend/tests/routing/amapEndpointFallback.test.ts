import { beforeEach, describe, expect, it, vi } from 'vitest';

const backendGetMock = vi.hoisted(() => vi.fn());

vi.mock('@/api/backend/client', () => ({ default: { get: backendGetMock } }));

import type { RoutePlanRequest } from '../../src/domains/ol/routing/model/routePlan';

const START: [number, number] = [112.106747, 32.695875];
const END: [number, number] = [112.070744, 32.670989];

const SINGLE = '/api/proxy/amap/direction';
const LEGACY = '/api/proxy/api/proxy/amap/direction';

function makeDriveResponse(count = 1) {
    return {
        status: '1',
        info: 'OK',
        route: {
            paths: Array.from({ length: count }, (_, i) => ({
                distance: String(10000 + i * 500),
                duration: '1500',
                tolls: '0',
                traffic_lights: '5',
                strategy: '速度最快',
                steps: [
                    {
                        instruction: '沿道路行驶',
                        distance: String(10000 + i * 500),
                        duration: '1500',
                        polyline: '116.3974,39.9093;116.402,39.914;116.4074,39.9193',
                    },
                ],
            })),
        },
    };
}

function httpError(status: number, message = 'error') {
    const err: any = new Error(message);
    err.status = status;
    return err;
}

async function loadService() {
    return import('../../src/domains/ol/routing/services/amapDirection');
}

function driveRequest(overrides: Partial<RoutePlanRequest> = {}): RoutePlanRequest {
    return {
        mode: 'drive',
        start: START,
        end: END,
        strategy: 0,
        ...overrides,
    };
}

beforeEach(() => {
    backendGetMock.mockReset();
    // 模块级缓存了已探测成功的路径前缀，每个用例用全新模块实例隔离
    vi.resetModules();
});

describe('高德端点新旧前缀回退：未部署后端 404 自恢复且不浪费配额', () => {
    it('新后端在线：单前缀直接 200，不发双前缀请求，保留多方案 strategy=10 与扩展参数', async () => {
        const { requestAmapDirection } = await loadService();
        backendGetMock.mockResolvedValueOnce(makeDriveResponse(3));

        const plans = await requestAmapDirection(
            driveRequest({ preference: 'default', cartype: 1, ferry: 1 }),
        );
        expect(plans).toHaveLength(3);
        expect(backendGetMock).toHaveBeenCalledTimes(1);
        const [url, cfg] = backendGetMock.mock.calls[0];
        expect(url).toBe(`${SINGLE}/driving`);
        expect(cfg.params).toMatchObject({ strategy: 10, cartype: 1, ferry: 1 });
        expect(cfg.silent).toBe(true);

        // 第二次请求仍直达单前缀
        backendGetMock.mockResolvedValueOnce(makeDriveResponse(1));
        await requestAmapDirection(driveRequest({ preference: 'noHighway' }));
        expect(backendGetMock).toHaveBeenCalledTimes(2);
        expect(backendGetMock.mock.calls[1][0]).toBe(`${SINGLE}/driving`);
    });

    it('旧线上后端：单前缀 404 → 自动回退双前缀成功并缓存，且 strategy>=10 自动映射为旧 0..9 兼容值', async () => {
        const { requestAmapDirection } = await loadService();
        // 第一次：单前缀 404，双前缀 200
        backendGetMock
            .mockRejectedValueOnce(httpError(404, 'Not Found'))
            .mockResolvedValueOnce(makeDriveResponse(1));
        // 第二次（缓存命中双前缀）：直达双前缀
        backendGetMock.mockResolvedValueOnce(makeDriveResponse(1));

        const plans1 = await requestAmapDirection(
            driveRequest({ preference: 'default', cartype: 1, ferry: 1 }),
        );
        expect(plans1).toHaveLength(1);
        expect(backendGetMock).toHaveBeenCalledTimes(2);
        expect(backendGetMock.mock.calls[0][0]).toBe(`${SINGLE}/driving`);
        expect(backendGetMock.mock.calls[1][0]).toBe(`${LEGACY}/driving`);
        // 旧后端不允许 strategy>=10（会 422），回退路径映射为 0..9（default→0）
        expect(backendGetMock.mock.calls[1][1].params.strategy).toBe(0);
        expect(backendGetMock.mock.calls[1][1].params.cartype).toBe(1);

        // 后续请求不再多发 404 探测，直达已缓存的双前缀
        const plans2 = await requestAmapDirection(driveRequest({ preference: 'avoidToll' }));
        expect(plans2).toHaveLength(1);
        expect(backendGetMock).toHaveBeenCalledTimes(3);
        expect(backendGetMock.mock.calls[2][0]).toBe(`${LEGACY}/driving`);
        expect(backendGetMock.mock.calls[2][1].params.strategy).toBe(1); // avoidToll → 旧 1 费用优先

        // 其它偏好映射也全部落在 0..9（覆盖全部 11 项多方案偏好）
        for (const [pref, expected] of [
            ['threeRoutes', 5],
            ['avoidCongestion', 4],
            ['noHighway', 6],
            ['avoidCongestionNoHighway', 6],
            ['avoidTollNoHighway', 7],
            ['avoidCongestionToll', 8],
            ['avoidCongestionTollNoHighway', 9],
            ['highwayFirst', 0],
            ['avoidCongestionHighwayFirst', 4],
        ] as Array<[string, number]>) {
            backendGetMock.mockResolvedValueOnce(makeDriveResponse(1));
            await requestAmapDirection(driveRequest({ preference: pref as any }));
            const call = backendGetMock.mock.calls[backendGetMock.mock.calls.length - 1];
            expect(call[0]).toBe(`${LEGACY}/driving`);
            expect(call[1].params.strategy).toBe(expected);
        }
    });

    it('旧后端上公交 strategy 0..5 与 transit 双前缀回退正常工作', async () => {
        const { requestAmapDirection } = await loadService();
        const transitBody = {
            status: '1',
            route: {
                transits: [
                    {
                        cost: '2',
                        duration: '900',
                        segments: [
                            {
                                bus: {
                                    buslines: [
                                        {
                                            name: '邓州1路(起-终)',
                                            distance: '3000',
                                            duration: '600',
                                            polyline: '112.106747,32.695875;112.09,32.68;112.070744,32.670989',
                                        },
                                    ],
                                },
                            },
                        ],
                    },
                ],
            },
        };
        backendGetMock.mockRejectedValueOnce(httpError(404, 'Not Found')).mockResolvedValueOnce(transitBody);
        const plans = await requestAmapDirection(
            driveRequest({ mode: 'transit', preference: 'lessTransfer', nightflag: 0 }),
        );
        expect(plans).toHaveLength(1);
        expect(backendGetMock).toHaveBeenCalledTimes(2);
        expect(backendGetMock.mock.calls[1][0]).toBe(`${LEGACY}/transit`);
        expect(backendGetMock.mock.calls[1][1].params.strategy).toBe(2);
    });

    it('缓存的双前缀在后端升级后 404 → 自动切回新单前缀并恢复原生 strategy=10 多方案', async () => {
        const { requestAmapDirection } = await loadService();
        // 先让会话缓存到 legacy
        backendGetMock
            .mockRejectedValueOnce(httpError(404, 'Not Found'))
            .mockResolvedValueOnce(makeDriveResponse(1));
        await requestAmapDirection(driveRequest({ preference: 'default' }));
        expect(backendGetMock).toHaveBeenCalledTimes(2);

        // 后端已升级为只挂单前缀的新代码：缓存的 legacy 返回 404 → 前端切回 SINGLE 成功
        backendGetMock
            .mockRejectedValueOnce(httpError(404, 'Not Found'))
            .mockResolvedValueOnce(makeDriveResponse(3));
        const plans = await requestAmapDirection(driveRequest({ preference: 'default' }));
        expect(plans).toHaveLength(3);
        expect(backendGetMock).toHaveBeenCalledTimes(4);
        expect(backendGetMock.mock.calls[2][0]).toBe(`${LEGACY}/driving`);
        expect(backendGetMock.mock.calls[3][0]).toBe(`${SINGLE}/driving`);
        expect(backendGetMock.mock.calls[3][1].params.strategy).toBe(10);

        // 再下一次直达 SINGLE
        backendGetMock.mockResolvedValueOnce(makeDriveResponse(2));
        await requestAmapDirection(driveRequest({ preference: 'default' }));
        expect(backendGetMock).toHaveBeenCalledTimes(5);
        expect(backendGetMock.mock.calls[4][0]).toBe(`${SINGLE}/driving`);
    });

    it('非 404 错误（如 401/402/500）不做双前缀重试直接抛出；新旧双 404 时抛出带 status=404 的明确提示', async () => {
        const { requestAmapDirection } = await loadService();
        backendGetMock.mockRejectedValueOnce(httpError(401, '401，请先登录'));
        await expect(requestAmapDirection(driveRequest())).rejects.toThrow('401');
        expect(backendGetMock).toHaveBeenCalledTimes(1);

        vi.resetModules();
        const fresh = await loadService();
        backendGetMock.mockRejectedValue(httpError(404, 'Not Found'));
        let caught: any = null;
        try {
            await fresh.requestAmapDirection(driveRequest());
        } catch (err) {
            caught = err;
        }
        expect(caught).not.toBeNull();
        expect(caught.status).toBe(404);
        expect(caught.message).toContain('404');
        expect(caught.message).not.toBe('Not Found');
        expect(backendGetMock).toHaveBeenCalledTimes(3); // 上次 401 的 1 次 + 本次两个前缀各 1 次
    });
});
