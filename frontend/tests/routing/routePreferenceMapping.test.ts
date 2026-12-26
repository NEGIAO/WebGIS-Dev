import { afterEach, describe, expect, it, vi } from 'vitest';

const backendGetMock = vi.hoisted(() => vi.fn());
const driveXmlMock = vi.hoisted(() => vi.fn());

vi.mock('@/api/backend/client', () => ({ default: { get: backendGetMock } }));
vi.mock('@ol/routing/utils/driveXmlParser', () => ({ parseDriveRouteXml: driveXmlMock }));

import { requestAmapDirection } from '../../src/domains/ol/routing/services/amapDirection';
import { requestTiandituDirection } from '../../src/domains/ol/routing/services/tiandituDirection';
import {
    defaultRoutePreference,
    isRoutePreferenceId,
    ROUTE_PREFERENCES,
    supportsRoutePreference,
    type RoutePlanRequest,
    type RoutePreferenceId,
} from '../../src/domains/ol/routing/model/routePlan';

const START: [number, number] = [116.3974, 39.9093];
const END: [number, number] = [116.4074, 39.9193];

function baseRequest(overrides: Partial<RoutePlanRequest> = {}): RoutePlanRequest {
    return {
        mode: 'drive',
        start: START,
        end: END,
        strategy: 0,
        tiandituTk: 'test-tk',
        ...overrides,
    };
}

function lastAmapCall(): [string, { params: Record<string, unknown> }] {
    const call = backendGetMock.mock.calls[backendGetMock.mock.calls.length - 1];
    return call as [string, { params: Record<string, unknown> }];
}

function lastTdtPostObj(fetchMock: ReturnType<typeof vi.fn>): Record<string, string> {
    const url = String(fetchMock.mock.calls[fetchMock.mock.calls.length - 1]?.[0] || '');
    const query = url.split('?')[1] || '';
    const params = new URLSearchParams(query);
    const postStr = params.get('postStr') || '{}';
    return JSON.parse(postStr) as Record<string, string>;
}

afterEach(() => {
    vi.unstubAllGlobals();
    backendGetMock.mockReset();
    driveXmlMock.mockReset();
});

describe('偏好模型：按「交通方式 × 数据源」声明真实支持的偏好', () => {
    it('各组合默认偏好与可选项一致，骑行/步行无偏好', () => {
        expect(defaultRoutePreference('drive', 'amap')).toBe('default');
        expect(defaultRoutePreference('drive', 'tianditu')).toBe('fastest');
        expect(defaultRoutePreference('transit', 'amap')).toBe('quick');
        expect(defaultRoutePreference('transit', 'tianditu')).toBe('quick');
        expect(defaultRoutePreference('walk', 'amap')).toBeNull();
        expect(defaultRoutePreference('ride', 'tianditu')).toBeNull();

        for (const mode of ['drive', 'transit'] as const) {
            for (const provider of ['amap', 'tianditu'] as const) {
                const options = ROUTE_PREFERENCES[mode][provider];
                const fallback = defaultRoutePreference(mode, provider);
                expect(fallback).not.toBeNull();
                expect(options).toContain(fallback!);
                for (const pref of options) {
                    expect(supportsRoutePreference(mode, provider, pref)).toBe(true);
                    expect(isRoutePreferenceId(pref)).toBe(true);
                }
            }
        }

        // 服务商独有偏好互不支持
        expect(supportsRoutePreference('drive', 'tianditu', 'avoidCongestion')).toBe(false);
        expect(supportsRoutePreference('drive', 'tianditu', 'avoidToll')).toBe(false);
        expect(supportsRoutePreference('transit', 'tianditu', 'cheapest')).toBe(false);
        expect(supportsRoutePreference('transit', 'amap', 'multi')).toBe(false);
        expect(supportsRoutePreference('walk', 'amap', 'default')).toBe(false);
        expect(isRoutePreferenceId('bogus')).toBe(false);
    });
});

describe('高德路径规划：多方案 strategy 族、path.strategy 标签与扩展参数', () => {
    function mockAmapDrivePaths() {
        const mkPath = (distance: string, strategy: string) => ({
            distance,
            duration: '3600',
            tolls: '20',
            traffic_lights: '10',
            strategy,
            steps: [
                {
                    instruction: '沿道路行驶',
                    road: '测试路',
                    action: '直行',
                    distance,
                    duration: '3600',
                    polyline: '116.3974,39.9093;116.402,39.914;116.4074,39.9193',
                },
            ],
        });
        backendGetMock.mockResolvedValue({
            status: '1',
            infocode: '10000',
            route: { paths: [mkPath('10000', '速度最快'), mkPath('10500', '费用最低'), mkPath('11000', '躲避拥堵')] },
        });
    }

    it('驾车偏好映射到 10~20 多方案族，不支持的偏好回落默认 10', async () => {
        mockAmapDrivePaths();
        const cases: Array<[RoutePreferenceId, number]> = [
            ['default', 10],
            ['threeRoutes', 11],
            ['avoidCongestion', 12],
            ['noHighway', 13],
            ['avoidToll', 14],
            ['avoidCongestionNoHighway', 15],
            ['avoidTollNoHighway', 16],
            ['avoidCongestionToll', 17],
            ['avoidCongestionTollNoHighway', 18],
            ['highwayFirst', 19],
            ['avoidCongestionHighwayFirst', 20],
            // 驾车不支持的公交偏好回落默认
            ['quick', 10],
        ];
        for (const [preference, expected] of cases) {
            await requestAmapDirection(baseRequest({ mode: 'drive', preference }));
            const [url, config] = lastAmapCall();
            expect(url).toBe('/api/proxy/amap/direction/driving');
            expect(config.params.strategy).toBe(expected);
        }
    });

    it('一次返回多条 paths 时保留上游 path.strategy 方案标签', async () => {
        mockAmapDrivePaths();
        const plans = await requestAmapDirection(baseRequest({ mode: 'drive', preference: 'default' }));
        expect(plans).toHaveLength(3);
        expect(plans.map((p) => p.label)).toEqual(['速度最快', '费用最低', '躲避拥堵']);
        expect(new Set(plans.map((p) => p.id)).size).toBe(3);
    });

    it('cartype / ferry 仅驾车透传、nightflag 仅公交透传；未传时不写上游参数', async () => {
        mockAmapDrivePaths();
        await requestAmapDirection(
            baseRequest({ mode: 'drive', preference: 'noHighway', cartype: 2, ferry: 1, nightflag: 1 }),
        );
        let params = lastAmapCall()[1].params;
        expect(params).toMatchObject({ strategy: 13, cartype: 2, ferry: 1 });
        expect('nightflag' in params).toBe(false);

        await requestAmapDirection(baseRequest({ mode: 'drive', preference: 'default' }));
        params = lastAmapCall()[1].params;
        expect('cartype' in params).toBe(false);
        expect('ferry' in params).toBe(false);

        // 公交响应 mock
        backendGetMock.mockResolvedValue({
            status: '1',
            infocode: '10000',
            route: {
                taxi_cost: '30',
                transits: [
                    {
                        cost: '4',
                        duration: '1200',
                        segments: [
                            {
                                bus: {
                                    buslines: [
                                        {
                                            name: '1路(起点-终点)',
                                            type: '公交',
                                            distance: '5000',
                                            duration: '900',
                                            polyline: '116.3974,39.9093;116.402,39.914;116.4074,39.9193',
                                            departure_stop: { name: '起点站', location: '116.3974,39.9093' },
                                            arrival_stop: { name: '终点站', location: '116.4074,39.9193' },
                                        },
                                    ],
                                },
                            },
                        ],
                    },
                ],
            },
        });
        await requestAmapDirection(
            baseRequest({ mode: 'transit', preference: 'lessWalk', cartype: 1, ferry: 1, nightflag: 1 }),
        );
        params = lastAmapCall()[1].params;
        expect(params.strategy).toBe(3);
        expect(params.nightflag).toBe(1);
        expect('cartype' in params).toBe(false);
        expect('ferry' in params).toBe(false);

        for (const [pref, strategy] of [
            ['quick', 0],
            ['cheapest', 1],
            ['lessTransfer', 2],
            ['noSubway', 5],
            // 天地图专属 multi 在高德不支持，回落公交默认 0
            ['multi', 0],
        ] as Array<[RoutePreferenceId, number]>) {
            await requestAmapDirection(baseRequest({ mode: 'transit', preference: pref }));
            expect(lastAmapCall()[1].params.strategy).toBe(strategy);
        }

        // 步行忽略扩展参数与 strategy
        backendGetMock.mockResolvedValue({
            status: '1',
            route: {
                paths: [
                    {
                        distance: '800',
                        duration: '600',
                        steps: [
                            { instruction: '步行', distance: '800', duration: '600', polyline: '116.3974,39.9093;116.4074,39.9193' },
                        ],
                    },
                ],
            },
        });
        await requestAmapDirection(baseRequest({ mode: 'walk', cartype: 1, nightflag: 1 }));
        params = lastAmapCall()[1].params;
        expect('strategy' in params).toBe(false);
        expect('cartype' in params).toBe(false);
        expect('nightflag' in params).toBe(false);
    });

    it('未传 preference 的兼容调用保留数值 strategy 并夹取到合法范围', async () => {
        mockAmapDrivePaths();
        await requestAmapDirection(baseRequest({ mode: 'drive', strategy: 4 }));
        expect(lastAmapCall()[1].params.strategy).toBe(4);
        await requestAmapDirection(baseRequest({ mode: 'drive', strategy: 99 }));
        expect(lastAmapCall()[1].params.strategy).toBe(20);
        await requestAmapDirection(baseRequest({ mode: 'drive', strategy: -3 }));
        expect(lastAmapCall()[1].params.strategy).toBe(0);
    });

    it('高德驾车透传 waypoints(GCJ-02/≤16)/avoidPolygons(去闭合末点)/车牌/roadaggregation，公交透传 date/time', async () => {
        mockAmapDrivePaths();
        const wps = Array.from({ length: 18 }, (_, i): [number, number] => [116.3 + i * 0.01, 39.9]);
        const closedQuad: [number, number][] = [
            [116.38, 39.9],
            [116.39, 39.9],
            [116.39, 39.91],
            [116.38, 39.91],
            [116.38, 39.9],
        ];
        const twoPts: [number, number][] = [
            [116.38, 39.9],
            [116.39, 39.9],
        ];
        const plans = await requestAmapDirection(
            baseRequest({
                mode: 'drive',
                preference: 'default',
                waypoints: wps,
                avoidPolygons: [closedQuad, twoPts],
                province: '豫',
                number: 'a12345',
                roadaggregation: true,
            }),
        );
        let params = lastAmapCall()[1].params;
        const sentWps = String(params.waypoints || '').split(';');
        expect(sentWps).toHaveLength(16);
        // 确认已由 WGS-84 转为 GCJ-02（中国大陆偏移不为 0）
        const [firstLng] = sentWps[0].split(',').map(Number);
        expect(firstLng).not.toBeCloseTo(116.3, 4);
        expect(plans[0].legs[0].waypoints).toHaveLength(16);
        expect(plans[0].legs[0].waypoints?.[0].coord).toEqual(wps[0]);

        // 闭合环去掉重复末点后为 4 顶点；不足 3 顶点的环被过滤
        const sentPolys = String(params.avoidpolygons || '').split('|');
        expect(sentPolys).toHaveLength(1);
        expect(sentPolys[0].split(';')).toHaveLength(4);
        expect(params.province).toBe('豫');
        expect(params.number).toBe('A12345');
        expect(params.roadaggregation).toBe('true');

        // 车牌只填省简称时不透传
        await requestAmapDirection(
            baseRequest({ mode: 'drive', preference: 'default', province: '京', number: '' }),
        );
        params = lastAmapCall()[1].params;
        expect('province' in params).toBe(false);
        expect('number' in params).toBe(false);

        // 公交 date/time 非空才透传
        backendGetMock.mockResolvedValue({
            status: '1',
            route: {
                transits: [
                    {
                        cost: '2',
                        duration: '600',
                        segments: [
                            {
                                bus: {
                                    buslines: [
                                        {
                                            name: '1路',
                                            distance: '3000',
                                            duration: '600',
                                            polyline: '116.3974,39.9093;116.4074,39.9193',
                                        },
                                    ],
                                },
                            },
                        ],
                    },
                ],
            },
        });
        await requestAmapDirection(
            baseRequest({ mode: 'transit', preference: 'quick', date: '2026-12-26', time: '22:30' }),
        );
        params = lastAmapCall()[1].params;
        expect(params.date).toBe('2026-12-26');
        expect(params.time).toBe('22:30');

        await requestAmapDirection(
            baseRequest({ mode: 'transit', preference: 'quick', date: ' ', time: '' }),
        );
        params = lastAmapCall()[1].params;
        expect('date' in params).toBe(false);
        expect('time' in params).toBe(false);
    });

    it('高德无真实折线时拒绝直线兜底并抛出可读错误（驾车/步行/公交/铁路）', async () => {
        // 1) 驾车 / 步行 steps 均无有效 polyline
        backendGetMock.mockResolvedValue({
            status: '1',
            route: { paths: [{ distance: '1000', duration: '120', steps: [{ instruction: '出发', polyline: '' }] }] },
        });
        await expect(requestAmapDirection(baseRequest({ mode: 'drive', preference: 'default' }))).rejects.toThrow(
            /真实路线几何/,
        );
        await expect(requestAmapDirection(baseRequest({ mode: 'walk' }))).rejects.toThrow(
            /真实路线几何/,
        );

        // 2) 高德公交含无几何铁路段
        backendGetMock.mockResolvedValue({
            status: '1',
            route: {
                transits: [
                    {
                        cost: '100',
                        duration: '3600',
                        segments: [
                            {
                                railway: {
                                    via_stops: [
                                        { name: '北京西', location: '116.32,39.89' },
                                        { name: '郑州东', location: '113.78,34.76' },
                                    ],
                                },
                            },
                        ],
                    },
                ],
            },
        });
        await expect(requestAmapDirection(baseRequest({ mode: 'transit', preference: 'quick' }))).rejects.toThrow(
            /铁路线路几何/,
        );

        // 3) 高德公交段缺 polyline / 步行段缺 polyline（全无几何时报错；混合时仅保留完整几何方案）
        backendGetMock.mockResolvedValue({
            status: '1',
            route: {
                transits: [
                    {
                        cost: '2',
                        duration: '900',
                        segments: [
                            {
                                walking: {
                                    distance: '200',
                                    duration: '180',
                                    origin: '116.39,39.90',
                                    destination: '116.395,39.905',
                                    steps: [],
                                },
                                bus: {
                                    buslines: [
                                        {
                                            name: '无折线线路',
                                            polyline: '',
                                            departure_stop: { name: 'A', location: '116.395,39.905' },
                                            arrival_stop: { name: 'B', location: '116.405,39.915' },
                                        },
                                    ],
                                },
                            },
                        ],
                    },
                ],
            },
        });
        await expect(requestAmapDirection(baseRequest({ mode: 'transit', preference: 'quick' }))).rejects.toThrow(
            /真实线路几何/,
        );

        backendGetMock.mockResolvedValue({
            status: '1',
            route: {
                transits: [
                    {
                        cost: '50',
                        duration: '3600',
                        segments: [
                            {
                                railway: {
                                    via_stops: [
                                        { name: '北京西', location: '116.32,39.89' },
                                        { name: '石家庄', location: '114.48,38.01' },
                                    ],
                                },
                            },
                        ],
                    },
                    {
                        cost: '4',
                        duration: '1200',
                        segments: [
                            {
                                bus: {
                                    buslines: [
                                        {
                                            name: '完整线路',
                                            distance: '5000',
                                            duration: '900',
                                            polyline: '116.3974,39.9093;116.402,39.914;116.4074,39.9193',
                                            departure_stop: { name: '起', location: '116.3974,39.9093' },
                                            arrival_stop: { name: '终', location: '116.4074,39.9193' },
                                        },
                                    ],
                                },
                            },
                        ],
                    },
                ],
            },
        });
        const mixedPlans = await requestAmapDirection(baseRequest({ mode: 'transit', preference: 'quick' }));
        expect(mixedPlans).toHaveLength(1);
        expect(mixedPlans[0].legs[0].lineName).toBe('完整线路');
    });
});

function mockTdtFetchJson(body: unknown) {
    const fetchMock = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => body,
        text: async () => '<result></result>',
    }));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
}

function tdtSegment(overrides: Record<string, unknown> = {}) {
    return {
        segmentType: 2,
        stationStart: { name: '起点站', lonlat: `${START[0]},${START[1]}` },
        stationEnd: { name: '终点站', lonlat: `${END[0]},${END[1]}` },
        segmentLine: [
            {
                lineName: '1路',
                linePoint: `${START[0]},${START[1]};${END[0]},${END[1]}`,
                segmentDistance: 1000,
                segmentTime: 10,
                segmentStationCount: 2,
            },
        ],
        ...overrides,
    };
}

function tdtPayload(resultCode: number, groups: Array<{ lineType: number; lines: any[] }>) {
    return { resultCode, hasSubway: 0, results: groups };
}

describe('天地图路径规划：偏好映射、位掩码多组与 resultCode', () => {
    it('驾车偏好 → style（0/1/2），旧 strategy 映射修正为 style 0/1/2，步骤取 streetNames 道路名', async () => {
        const fetchMock = mockTdtFetchJson({});
        driveXmlMock.mockReturnValue({
            origText: '',
            destText: '',
            distanceKm: 0, // 模拟 distance 缺失，走步骤汇总兜底
            durationSec: 0,
            durationText: '0分钟',
            routeLatLon: `${START[0]},${START[1]};${END[0]},${END[1]}`,
            segments: [
                {
                    index: 0,
                    guide: '沿长安街向东行驶',
                    streetDistanceMeter: 800,
                    streetDistanceText: '800米',
                    streetLatLon: `${START[0]},${START[1]};116.402,39.913`,
                    streetNames: '长安街',
                    linkStreetName: '',
                },
                {
                    index: 1,
                    guide: '转入东单北大街',
                    streetDistanceMeter: 200,
                    streetDistanceText: '200米',
                    streetLatLon: '116.402,39.913;116.4074,39.9193',
                    streetNames: '',
                    linkStreetName: '东单北大街',
                },
            ],
            statusCode: '',
            statusMessage: '',
        });

        const cases: Array<[RoutePreferenceId | undefined, number, string]> = [
            ['fastest', 0, '0'],
            ['shortest', 0, '1'],
            ['noHighway', 0, '2'],
            // 高德专属偏好落到天地图时回落 style 0
            ['avoidToll', 0, '0'],
            [undefined, 4, '2'],
            [undefined, 2, '1'],
            [undefined, 0, '0'],
        ];
        for (const [preference, strategy, style] of cases) {
            const plans = await requestTiandituDirection(baseRequest({ preference, strategy }));
            expect(lastTdtPostObj(fetchMock).style).toBe(style);
            expect(plans[0].mode).toBe('drive');
            expect(plans[0].steps[0].road).toBe('长安街');
            expect(plans[0].steps[1].road).toBe('东单北大街');
            // distance/duration 缺失时用步骤汇总，不出现 0 m / 0 分钟
            expect(plans[0].distance).toBe(1000);
            expect(plans[0].steps).toHaveLength(2);
        }

        // 驾车途经点 mid 直接透传 WGS-84 且上限 16；步行不传 mid
        const wps = Array.from({ length: 18 }, (_, i): [number, number] => [113.8 + i * 0.01, 34.76]);
        const drivePlans = await requestTiandituDirection(
            baseRequest({ mode: 'drive', preference: 'fastest', waypoints: wps }),
        );
        const midParts = String(lastTdtPostObj(fetchMock).mid || '').split(';');
        expect(midParts).toHaveLength(16);
        expect(midParts[0]).toBe('113.800000,34.760000');
        expect(drivePlans[0].legs[0].waypoints).toHaveLength(16);
        expect(drivePlans[0].legs[0].waypoints?.[0].coord).toEqual(wps[0]);

        await requestTiandituDirection(baseRequest({ mode: 'walk', waypoints: wps.slice(0, 2) }));
        expect('mid' in lastTdtPostObj(fetchMock)).toBe(false);
    });

    it('公交 preference 与旧 strategy 均按位掩码映射 linetype（订正 3/5 位掩码误用）', async () => {
        const payload = tdtPayload(0, [{ lineType: 1, lines: [{ segments: [tdtSegment()] }] }]);
        const fetchMock = mockTdtFetchJson(payload);

        const prefCases: Array<[RoutePreferenceId, string]> = [
            ['quick', '1'],
            ['lessTransfer', '2'],
            ['lessWalk', '4'],
            ['noSubway', '8'],
            ['multi', '15'],
            ['cheapest', '1'], // 天地图不支持 cheapest → 默认 1
        ];
        for (const [preference, linetype] of prefCases) {
            await requestTiandituDirection(baseRequest({ mode: 'transit', preference }));
            expect(lastTdtPostObj(fetchMock).linetype).toBe(linetype);
        }

        // 旧数值映射：3（最少步行）→ 4（位2），5（不乘地铁）→ 8（位3），2（少换乘）→ 2（位1）
        for (const [strategy, linetype] of [
            [0, '1'],
            [2, '2'],
            [3, '4'],
            [5, '8'],
        ] as Array<[number, string]>) {
            await requestTiandituDirection(baseRequest({ mode: 'transit', strategy }));
            expect(lastTdtPostObj(fetchMock).linetype).toBe(linetype);
        }
    });

    it('resultCode 1/2/3/4/6 给出可读报错（说明线网覆盖原因且不与外层重复前缀），5 视为成功并返回方案', async () => {
        const expectations: Array<[number, RegExp]> = [
            [1, /公交线网未匹配到起点.*超过 2000 米/],
            [2, /公交线网未匹配到终点.*超过 2000 米/],
            [3, /公交未能规划出可用线路/],
            [4, /200 米以内/],
            [6, /参数错误/],
        ];
        for (const [code, pattern] of expectations) {
            mockTdtFetchJson(tdtPayload(code, []));
            try {
                await requestTiandituDirection(baseRequest({ mode: 'transit' }));
                throw new Error(`resultCode=${code} 应当抛错`);
            } catch (err: any) {
                expect(String(err?.message || '')).toMatch(pattern);
                // 面板外层会再拼「天地图规划失败：」，服务层 reason 不重复「天地图公交规划失败」
                expect(String(err?.message || '')).not.toContain('天地图公交规划失败');
            }
        }

        mockTdtFetchJson(tdtPayload(5, [{ lineType: 1, lines: [{ segments: [tdtSegment()] }] }]));
        const plans = await requestTiandituDirection(baseRequest({ mode: 'transit', preference: 'quick' }));
        expect(plans.length).toBe(1);
        expect(plans[0].tiandituLineType).toBe(1);
    });

    it('多类型（linetype=15）四组结果合并：带 lineType、按耗时升序、去重 id、上限 8 条', async () => {
        const groups = [4, 8, 1, 2].map((lineType) => ({
            lineType,
            lines: Array.from({ length: 5 }, (_, i) => ({
                segments: [
                    tdtSegment({
                        segmentLine: [
                            {
                                lineName: `${lineType}路`,
                                linePoint: `${START[0]},${START[1]};${END[0]},${END[1]}`,
                                segmentDistance: 1000 + i * 100,
                                segmentTime: lineType * 10 + i, // 分钟
                                segmentStationCount: 2,
                            },
                        ],
                    }),
                ],
            })),
        }));
        mockTdtFetchJson(tdtPayload(0, groups));
        const plans = await requestTiandituDirection(baseRequest({ mode: 'transit', preference: 'multi' }));
        expect(plans.length).toBe(8);
        expect(new Set(plans.map((p) => p.id)).size).toBe(8);
        for (let i = 1; i < plans.length; i++) {
            expect(plans[i - 1].duration).toBeLessThanOrEqual(plans[i].duration);
        }
        // lineType=1 组耗时最短，排在最前
        expect(plans[0].tiandituLineType).toBe(1);
        for (const plan of plans) {
            expect([1, 2, 4, 8]).toContain(plan.tiandituLineType);
        }
    });

    it('真实公交分段语义：平行替代线不重复拼接、分钟转秒、换乘段耗时并入下一段、负值消毒', async () => {
        const walkStart = START;
        const p1: [number, number] = [116.3985, 39.9105];
        const p2: [number, number] = [116.401, 39.913];
        const p3: [number, number] = [116.4035, 39.9155];
        const endPt = END;
        const fmt = (c: [number, number]) => `${c[0]},${c[1]}`;
        const poly = (pts: [number, number][]) => pts.map(fmt).join(';');

        const segments = [
            // 1) 步行 4 分钟（=240s）
            {
                segmentType: 1,
                stationStart: { name: '', lonlat: fmt(walkStart) },
                stationEnd: { name: '公交A站', lonlat: fmt(p1) },
                segmentLine: [
                    {
                        lineName: '',
                        linePoint: poly([walkStart, p1]),
                        segmentDistance: 200,
                        segmentTime: 4,
                        segmentStationCount: '',
                    },
                ],
            },
            // 2) 公交 5 分钟（=300s），segmentLine 含两条平行可替代线路（同起讫），只能取首条
            {
                segmentType: 2,
                stationStart: { name: '公交A站', lonlat: fmt(p1) },
                stationEnd: { name: '公交B站', lonlat: fmt(p2) },
                segmentLine: [
                    {
                        lineName: '60路',
                        linePoint: poly([p1, p2]),
                        segmentDistance: 1000,
                        segmentTime: 5,
                        segmentStationCount: 3,
                    },
                    {
                        lineName: '375路',
                        linePoint: poly([p1, p2]),
                        segmentDistance: 1000,
                        segmentTime: 5,
                        segmentStationCount: 3,
                    },
                ],
            },
            // 3) 换乘段（segmentType=4）：不单独成腿，3 分钟（180s）换乘耗时并入下一段
            {
                segmentType: 4,
                stationStart: { name: '公交B站', lonlat: fmt(p2) },
                stationEnd: { name: '地铁B站', lonlat: fmt(p3) },
                segmentLine: [
                    {
                        lineName: '地铁8号线',
                        linePoint: poly([p2, p3]),
                        segmentDistance: '',
                        segmentTime: 3,
                        segmentStationCount: '',
                    },
                ],
            },
            // 4) 地铁 segmentType=3：lineName 不含「地铁」字样，且上游负 distance/time 需消毒
            {
                segmentType: 3,
                stationStart: { name: '地铁B站', lonlat: fmt(p3) },
                stationEnd: { name: '终点地铁站', lonlat: fmt(endPt) },
                segmentLine: [
                    {
                        lineName: '8号线',
                        linePoint: poly([p3, [116.4045, 39.917], endPt]),
                        segmentDistance: -5000,
                        segmentTime: -1,
                        segmentStationCount: 4,
                    },
                ],
            },
        ];

        mockTdtFetchJson(tdtPayload(0, [{ lineType: 1, lines: [{ lineName: '60路 | 8号线', segments }] }]));
        const plans = await requestTiandituDirection(baseRequest({ mode: 'transit' }));
        expect(plans).toHaveLength(1);
        const plan = plans[0];
        // 只有 3 条腿：步行、60路公交、8号线地铁（换乘段不产生第 4 条假地铁腿）
        expect(plan.legs.map((leg) => leg.kind)).toEqual(['walk', 'bus', 'subway']);
        expect(plan.legs[1].lineName).toBe('60路');
        expect(plan.legs[2].lineName).toBe('8号线');

        // 平行替代线不翻倍：distance=1000，duration=5*60=300
        expect(plan.legs[1].distance).toBe(1000);
        expect(plan.legs[1].duration).toBe(300);
        expect(plan.legs[1].coords[0][0]).toBeCloseTo(p1[0], 5);
        expect(plan.legs[1].coords[plan.legs[1].coords.length - 1][0]).toBeCloseTo(p2[0], 5);

        // 分钟转秒：步行 4min=240s
        expect(plan.legs[0].duration).toBe(240);

        // 地铁负耗时消毒后为正，且叠加换乘段 180s；负距离替换为折线长度 > 0
        const subwayLeg = plan.legs[2];
        expect(subwayLeg.distance).toBeGreaterThan(500);
        expect(subwayLeg.duration).toBeGreaterThan(180);

        // 换乘耗时完整计入总行程（总耗时 = 各腿时长之和，无负值、非上游负值直接相加）
        expect(plan.distance).toBeCloseTo(plan.legs.reduce((s, l) => s + l.distance, 0), 6);
        expect(plan.duration).toBeCloseTo(plan.legs.reduce((s, l) => s + l.duration, 0), 6);
        expect(plan.duration).toBeGreaterThan(240 + 300 + 180);

        // 中间站数 = segmentStationCount - 1（与高德 viaStops 对齐）
        expect(plan.steps[0].stopCount).toBe(0);
        expect(plan.steps[1].stopCount).toBe(2);
        expect(plan.steps[2].stopCount).toBe(3);
    });

    it('segmentLine 为单对象时也能正确解析（不产出 "[object Object]"）', async () => {
        const seg = tdtSegment({
            segmentLine: {
                lineName: '52路',
                linePoint: `${START[0]},${START[1]};116.402,39.914;${END[0]},${END[1]}`,
                segmentDistance: 1500,
                segmentTime: 8,
                segmentStationCount: 5,
            },
        });
        mockTdtFetchJson(tdtPayload(0, [{ lineType: 2, lines: [{ segments: [seg] }] }]));
        const plans = await requestTiandituDirection(baseRequest({ mode: 'transit', preference: 'lessTransfer' }));
        expect(plans).toHaveLength(1);
        expect(plans[0].legs[0].lineName).toBe('52路');
        expect(plans[0].legs[0].distance).toBe(1500);
        expect(plans[0].legs[0].duration).toBe(480);
        expect(plans[0].legs[0].coords.length).toBeGreaterThanOrEqual(3);
    });

    it('天地图公交主干段缺 linePoint 时丢弃残缺方案并报错，极短步行仍保留耗时', async () => {
        const missingBusSeg = tdtSegment({
            segmentType: 2,
            segmentLine: [
                {
                    lineName: '空几何公交',
                    linePoint: '',
                    segmentDistance: 2000,
                    segmentTime: 10,
                    segmentStationCount: 3,
                },
            ],
        });
        mockTdtFetchJson(tdtPayload(0, [{ lineType: 1, lines: [{ segments: [missingBusSeg] }] }]));
        await expect(requestTiandituDirection(baseRequest({ mode: 'transit' }))).rejects.toThrow(
            /真实线路几何/,
        );

        const shortWalkMissing = tdtSegment({
            segmentType: 1,
            segmentLine: [{ lineName: '', linePoint: '', segmentDistance: 15, segmentTime: 1 }],
        });
        const validBus = tdtSegment({
            segmentType: 2,
            segmentLine: [
                {
                    lineName: '正常1路',
                    linePoint: `${START[0]},${START[1]};116.402,39.914;${END[0]},${END[1]}`,
                    segmentDistance: 1200,
                    segmentTime: 6,
                    segmentStationCount: 3,
                },
            ],
        });
        mockTdtFetchJson(tdtPayload(0, [{ lineType: 1, lines: [{ segments: [shortWalkMissing, validBus] }] }]));
        const plans = await requestTiandituDirection(baseRequest({ mode: 'transit' }));
        expect(plans).toHaveLength(1);
        expect(plans[0].legs).toHaveLength(1);
        expect(plans[0].legs[0].duration).toBe(420); // 6min + 1min 极短步行合并
    });
});
