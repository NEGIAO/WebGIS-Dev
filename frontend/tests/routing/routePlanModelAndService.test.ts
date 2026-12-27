import { afterEach, describe, expect, it, vi } from 'vitest';
import Feature from 'ol/Feature';
import Icon from 'ol/style/Icon';

const backendGetMock = vi.hoisted(() => vi.fn());
vi.mock('@/api/backend/client', () => ({ default: { get: backendGetMock } }));

import { planRoutes, RoutePlanError } from '../../src/domains/ol/routing/services/routePlanner';
import {
    parseTiandituLinePoint,
} from '../../src/domains/ol/routing/services/tiandituDirection';
import {
    isRouteProviderId,
    orientRouteCoords,
    polygonAreaKm2,
    snapRouteEndpoints,
} from '../../src/domains/ol/routing/model/routePlan';
import {
    createRouteStyleDocument,
    isSafeIconUrl,
    resolvePresentation,
} from '../../src/domains/common/portrayal';
import { compileOlGeometry } from '../../src/domains/ol/services/portrayal/olPresentationCompiler';
import {
    buildRoutePlanRenderData,
    sampleRouteArrows,
} from '../../src/domains/ol/routing/utils/routePlanFeatures';
import { buildCesiumRouteEntitySpecs, sampleLegArrowBearings } from '../../src/domains/cesium/composables/draw/cesiumRoutePlan';
import type { RoutePlan, RoutePlanRequest } from '../../src/domains/ol/routing/model/routePlan';

const START: [number, number] = [117.000406, 33.442758];
const END: [number, number] = [111.687926, 23.814658];

function baseRequest(overrides: Partial<RoutePlanRequest> = {}): RoutePlanRequest {
    return {
        mode: 'drive',
        start: START,
        end: END,
        strategy: 0,
        tiandituTk: 'test-tdt-token',
        ...overrides,
    };
}

function mockTiandituTransitFetch(): ReturnType<typeof vi.fn> {
    const fetchMock = vi.fn(async () => ({
        ok: true,
        json: async () => ({
            resultCode: 0,
            results: [
                {
                    lines: [
                        {
                            segments: [
                                {
                                    segmentType: 1,
                                    segmentTime: 300,
                                    segmentDistance: 200,
                                    segmentLine: [{ linePoint: `${START[0]},${START[1]};116.99,33.43`, segmentDistance: 200, segmentTime: 300 }],
                                    stationStart: { name: '起点站', lonlat: `${START[0]},${START[1]}` },
                                    stationEnd: { name: '换乘站A', lonlat: '116.99,33.43' },
                                },
                            ],
                        },
                    ],
                },
            ],
        }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
}

afterEach(() => {
    vi.unstubAllGlobals();
    backendGetMock.mockReset();
});

describe('路线规划：数据源选择、手动策略与方向模型', () => {
    it('数据源标识校验与模型辅助函数符合预期', () => {
        expect(isRouteProviderId('amap')).toBe(true);
        expect(isRouteProviderId('tianditu')).toBe(true);
        expect(isRouteProviderId('gaode')).toBe(false);
        expect(isRouteProviderId('')).toBe(false);

        // 逆序折线反转为 start → end
        const reversed: [number, number][] = [[111.7, 23.8], [114, 28], [117, 33.4]];
        const oriented = orientRouteCoords(reversed, START, END);
        expect(oriented[0][0]).toBeCloseTo(117, 5);
        expect(oriented[oriented.length - 1][0]).toBeCloseTo(111.7, 5);

        // 阈值外不硬改远端首点而是前插，避免拉出长直线尖刺
        const farLine: [number, number][] = [[120, 30], [111.7, 23.81]];
        const snapped = snapRouteEndpoints(farLine, START, END, 0.05);
        expect(snapped[0]).toEqual(START);
        expect(snapped[1]).toEqual([120, 30]);

        // 空几何或单点几何绝不伪造起终点直线
        expect(snapRouteEndpoints([], START, END)).toEqual([]);
        expect(snapRouteEndpoints([START], START, END)).toEqual([]);
    });

    it('parseTiandituLinePoint 兼容 lat,lng 颠倒与分隔符差异', () => {
        expect(parseTiandituLinePoint('116.4,39.9;117.2,33.4')).toEqual([
            [116.4, 39.9],
            [117.2, 33.4],
        ]);
        // lat,lng（纬度在前，经度 117 > 90）自动纠正为 lng,lat
        expect(parseTiandituLinePoint('33.4,117.2;23.8,111.7')).toEqual([
            [117.2, 33.4],
            [111.7, 23.8],
        ]);
        // lng 超出 ±180 且不符合 lat,lng 纠正条件时丢弃非法点
        expect(parseTiandituLinePoint('200,33.4')).toEqual([]);
    });

    it('指定天地图时只请求天地图、不触碰高德，返回结果方向为 start → end', async () => {
        const fetchMock = mockTiandituTransitFetch();
        const result = await planRoutes(baseRequest({ mode: 'transit', provider: 'tianditu' }));

        expect(result.provider).toBe('tianditu');
        expect(result.fallbackReason).toBeNull();
        expect(backendGetMock).not.toHaveBeenCalled();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(String(fetchMock.mock.calls[0]?.[0] || '')).toContain('api.tianditu.gov.cn/transit');
        // strategy 0（最快捷）映射到天地图 linetype 1（较快捷）
        expect(decodeURIComponent(String(fetchMock.mock.calls[0]?.[0] || ''))).toContain('"linetype":"1"');

        const leg = result.plans[0].legs[0];
        expect(leg.coords[0]).toEqual(START);
    });

    it('指定高德时严格只走高德：高德 404 不静默降级天地图，并给出可读提示', async () => {
        const fetchMock = mockTiandituTransitFetch();
        const err: any = new Error('Not Found');
        err.status = 404;
        backendGetMock.mockRejectedValue(err);

        await expect(planRoutes(baseRequest({ provider: 'amap' }))).rejects.toBeInstanceOf(RoutePlanError);
        // 单前缀 404 后允许静默尝试一次旧双前缀路径（后端路由回退，不跨数据源）；两者均 404 才判失败
        expect(backendGetMock).toHaveBeenCalledTimes(2);
        expect(fetchMock).not.toHaveBeenCalled();

        try {
            await planRoutes(baseRequest({ provider: 'amap' }));
        } catch (error: any) {
            expect(error).toBeInstanceOf(RoutePlanError);
            expect(error.fallbackReason).toBeNull();
            expect(error.primaryReason).toContain('404');
            expect(error.primaryReason).not.toBe('Not Found');
        }
    });

    it('指定天地图骑行直接报错且不请求高德（天地图无骑行接口）', async () => {
        mockTiandituTransitFetch();
        await expect(planRoutes(baseRequest({ mode: 'ride', provider: 'tianditu' }))).rejects.toThrow(
            /天地图不支持「骑行」/,
        );
        expect(backendGetMock).not.toHaveBeenCalled();
    });

    it('未指定 provider 的兼容调用仍走高德优先 → 天地图降级', async () => {
        mockTiandituTransitFetch();
        const err: any = new Error('quota exceeded');
        err.status = 402;
        backendGetMock.mockRejectedValue(err);

        const result = await planRoutes(baseRequest({ mode: 'transit' }));
        expect(result.provider).toBe('tianditu');
        expect(result.fallbackReason).toBe('quota exceeded');
        expect(backendGetMock).toHaveBeenCalledTimes(1);
    });

    it('高德返回的路线解析为起点 → 终点的坐标串与方向箭头', async () => {
        // 构造高德驾车返回（polyline 为 GCJ-02，首尾在起终点附近）
        const pathPolyline = '117.000406,33.442758;116.5,33.0;116.0,32.0;115.0,31.0;111.687926,23.814658';
        backendGetMock.mockResolvedValue({
            status: '1',
            infocode: '10000',
            route: {
                paths: [
                    {
                        distance: '100000',
                        duration: '3600',
                        tolls: '50',
                        traffic_lights: '12',
                        steps: [
                            { instruction: '沿道路行驶', distance: '50000', duration: '1800', polyline: pathPolyline, road: '测试路', action: '直行' },
                        ],
                    },
                ],
            },
        });
        const result = await planRoutes(baseRequest({ mode: 'drive', provider: 'amap' }));
        expect(result.provider).toBe('amap');
        expect(result.plans).toHaveLength(1);
        const plan: RoutePlan = result.plans[0];
        expect(plan.provider).toBe('amap');
        expect(plan.distance).toBe(100000);
        expect(plan.tolls).toBe(50);
        expect(plan.trafficLights).toBe(12);

        // 转成投影坐标后采样箭头：全部朝向南偏西（从安徽宿州往广东肇庆方向），且顺序沿路径推进
        const fromLonLatMod = await import('ol/proj');
        const projected = plan.legs[0].coords.map((c) => fromLonLatMod.fromLonLat(c));
        const arrows = sampleRouteArrows(projected, 150000);
        expect(arrows.length).toBeGreaterThanOrEqual(1);
        for (const arrow of arrows) {
            // 南偏西方向：dx < 0、dy < 0 → angleDeg 在 (-180, -90) 之间
            expect(arrow.angleDeg).toBeLessThan(-90);
            expect(arrow.angleDeg).toBeGreaterThan(-180);
        }
    });
});

describe('路线符号化：箭头方向、步骤高亮与渲染要素', () => {
    it('sampleRouteArrows 严格从起点指向终点，与折线输入方向一致', () => {
        // 向东：dx > 0, dy = 0 → angleDeg = 90，位置 x 递增
        const east = sampleRouteArrows([[0, 0], [10000, 0]], 1000);
        expect(east.length).toBeGreaterThan(2);
        for (let i = 0; i < east.length; i++) {
            expect(east[i].angleDeg).toBe(90);
            if (i > 0) expect(east[i].x).toBeGreaterThan(east[i - 1].x);
        }

        // 向西（反向）：angleDeg = -90，位置 x 递减
        const west = sampleRouteArrows([[10000, 0], [0, 0]], 1000);
        expect(west.every((a) => a.angleDeg === -90)).toBe(true);

        // 向北 / 向南
        expect(sampleRouteArrows([[0, 0], [0, 10000]], 1000).every((a) => a.angleDeg === 0)).toBe(true);
        expect(sampleRouteArrows([[0, 10000], [0, 0]], 1000).every((a) => Math.abs(a.angleDeg) === 180)).toBe(true);
    });

    it('Cesium 侧方位角同样沿起点 → 终点方向', () => {
        const bearings = sampleLegArrowBearings([[110, 30], [111, 30], [112, 30]]); // 一路向东
        expect(bearings.length).toBeGreaterThan(0);
        for (const item of bearings) {
            expect(item.bearing).toBeCloseTo(Math.PI / 2, 1);
        }
    });

    it('路线业务要素集不混入步骤高亮要素，未选中时不产生任何步骤序号徽标', () => {
        const plan = buildDrivePlanFixture();
        const data = buildRoutePlanRenderData(plan, { resolution: 500 });
        expect(data.features.some((f) => f.get('routeRole') === 'step' || f.get('routeRole') === 'stepEnd')).toBe(false);
        expect(data.features.every((f) => !f.getStyle())).toBe(true);
        expect(data.stepGeometries.length).toBe(1);
        // 起点要素只有起点的绿色圆点与「起」标注文本，不会压橙色步骤徽标
        const startFeature = data.features.find((f) => f.get('routeRole') === 'start') as Feature;
        expect(startFeature).toBeTruthy();
        expect(startFeature.get('labelText')).toContain('起');
    });

    it('统一 StyleDocument 解析方向箭头：featureOverrides.rotation 驱动 SVG 箭头图标，从起点指向终点', () => {
        vi.stubGlobal(
            'Image',
            class MockImage {
                src = '';
                crossOrigin: string | null = null;
                width = 32;
                height = 32;
                naturalWidth = 32;
                naturalHeight = 32;
                complete = false;
                addEventListener() {}
                removeEventListener() {}
            },
        );
        const data = buildRoutePlanRenderData(buildDrivePlanFixture(), { resolution: 500 });
        const doc = createRouteStyleDocument({ arrowRotations: data.arrowRotations });
        const arrowFeature = data.features.find((f) => f.get('routeRole') === 'arrow') as Feature;
        const featureId = String(arrowFeature.getId());
        expect(data.arrowRotations[featureId]).toBeLessThan(-90);
        expect(data.arrowRotations[featureId]).toBeGreaterThan(-180);

        const resolved = resolvePresentation(doc, {
            featureId,
            properties: arrowFeature.getProperties(),
        });
        expect(resolved.label.enabled).toBe(false);
        const styles = compileOlGeometry(resolved);
        const image = styles[0].getImage() as Icon;
        expect(image).toBeInstanceOf(Icon);
        const src = image.getSrc() || '';
        expect(src.length).toBeGreaterThan(0);
        expect(isSafeIconUrl(src)).toBe(true);
        expect(image.getRotation()).toBeCloseTo((resolved.symbol.rotation * Math.PI) / 180, 6);
    });

    it('方向箭头密度与模式筛选：驾车接驳不标步行、市内路线均匀分布、纯步行方案生成步行箭头', () => {
        const plan = buildDrivePlanFixture();
        const data = buildRoutePlanRenderData(plan, { resolution: 500 });
        const arrowFeatures = data.features.filter((f) => f.get('routeRole') === 'arrow');
        expect(arrowFeatures.length).toBeGreaterThan(0);
        expect(arrowFeatures.every((f) => f.get('legKind') === 'drive')).toBe(true);
        expect(arrowFeatures.every((f) => data.arrowRotations[String(f.getId())] !== undefined)).toBe(true);

        // OL 传入 mapSize（未传过期 resolution）时，按 fitExtent 估算目标分辨率避免坍缩为单箭头
        const fittedData = buildRoutePlanRenderData(plan, { mapSize: [1280, 720] });
        const fittedArrows = fittedData.features.filter((f) => f.get('routeRole') === 'arrow');
        expect(fittedArrows.length).toBeGreaterThanOrEqual(3);

        // Cesium 端约 21 km 驾车段均匀生成 ≥4 个箭头，且不标短步行接驳段
        const cesiumBuilt = buildCesiumRouteEntitySpecs(plan);
        const cesiumArrows = cesiumBuilt.items.filter((item) => item.properties.routeRole === 'arrow');
        expect(cesiumArrows.length).toBeGreaterThanOrEqual(4);
        expect(cesiumArrows.every((item) => item.properties.legKind === 'drive')).toBe(true);
        expect(Object.keys(cesiumBuilt.arrowRotations).length).toBe(cesiumArrows.length);

        // Cesium 端约 5 km 市内路线同样均匀分布 ≥4 个箭头
        const urbanBearings = sampleLegArrowBearings([[116.35, 39.9], [116.41, 39.9]]);
        expect(urbanBearings.length).toBeGreaterThanOrEqual(4);

        // 纯步行方案（mode: 'walk'）在 OL 与 Cesium 均生成 legKind === 'walk' 箭头
        const walkPlan: RoutePlan = {
            ...plan,
            id: 'p-walk',
            mode: 'walk',
            distance: 2000,
            duration: 1500,
            legs: [
                {
                    index: 0,
                    kind: 'walk',
                    name: '步行',
                    lineName: '',
                    distance: 2000,
                    duration: 1500,
                    coords: [[116.39, 39.9], [116.41, 39.91]],
                    from: null,
                    to: null,
                    stops: [],
                    approximate: false,
                },
            ],
            steps: [],
            coords: [[116.39, 39.9], [116.41, 39.91]],
            start: { name: '起点', coord: [116.39, 39.9] },
            end: { name: '终点', coord: [116.41, 39.91] },
        };
        const olWalkArrows = buildRoutePlanRenderData(walkPlan, { mapSize: [1280, 720] }).features
            .filter((f) => f.get('routeRole') === 'arrow');
        expect(olWalkArrows.length).toBeGreaterThan(0);
        expect(olWalkArrows.every((f) => f.get('legKind') === 'walk')).toBe(true);

        const cesiumWalkArrows = buildCesiumRouteEntitySpecs(walkPlan).items
            .filter((item) => item.properties.routeRole === 'arrow');
        expect(cesiumWalkArrows.length).toBeGreaterThan(0);
        expect(cesiumWalkArrows.every((item) => item.properties.legKind === 'walk')).toBe(true);
    });

    it('polygonAreaKm2 面积估算与 OL/Cesium leg.waypoints 渲染一致', () => {
        // 小矩形约 0.01° × 0.01° @ 39.9°N：约 0.85 km × 1.11 km ≈ 0.95 km²
        const smallArea = polygonAreaKm2([
            [116.38, 39.9],
            [116.39, 39.9],
            [116.39, 39.91],
            [116.38, 39.91],
        ]);
        expect(smallArea).toBeGreaterThan(0.8);
        expect(smallArea).toBeLessThan(1.1);

        // 大矩形 1° × 1° @ 40°N：约 85.27 km × 111.32 km ≈ 9493 km²
        const largeArea = polygonAreaKm2([
            [116, 39.5],
            [117, 39.5],
            [117, 40.5],
            [116, 40.5],
        ]);
        expect(largeArea).toBeGreaterThan(9000);
        expect(largeArea).toBeLessThan(10000);
        expect(polygonAreaKm2([[116, 39], [117, 39]])).toBe(0);

        const plan = buildDrivePlanFixture();
        plan.legs[0].waypoints = [
            { name: '途经 1', coord: [116.9, 32.95] },
            { name: '开封服务区', coord: [116.85, 32.92] },
        ];
        const olData = buildRoutePlanRenderData(plan, { resolution: 500 });
        const olWaypoints = olData.features.filter((f) => f.get('stopRole') === 'waypoint');
        expect(olWaypoints).toHaveLength(2);
        expect(olWaypoints.every((f) => f.get('routeRole') === 'stop')).toBe(true);
        expect(olWaypoints.map((f) => f.get('labelText'))).toEqual(['途经 1', '开封服务区']);

        const cesiumBuilt = buildCesiumRouteEntitySpecs(plan);
        const cesiumWaypoints = cesiumBuilt.items.filter((i) => i.properties.stopRole === 'waypoint');
        expect(cesiumWaypoints).toHaveLength(2);
        expect(cesiumWaypoints.every((i) => i.properties.routeRole === 'stop')).toBe(true);
        expect(cesiumWaypoints.map((i) => i.properties.labelText)).toEqual(['途经 1', '开封服务区']);
    });
});

function buildDrivePlanFixture(): RoutePlan {
    return {
        id: 'p1',
        mode: 'drive',
        provider: 'amap',
        distance: 1000,
        duration: 60,
        summary: '',
        cost: null,
        tolls: null,
        trafficLights: null,
        taxiCost: null,
        legs: [
            {
                index: 0,
                kind: 'drive',
                name: '',
                lineName: '',
                distance: 1000,
                duration: 60,
                coords: [[117, 33], [116.9, 32.95], [116.8, 32.9]],
                from: null,
                to: null,
                stops: [],
                approximate: false,
            },
            {
                index: 1,
                kind: 'walk',
                name: '步行',
                lineName: '',
                distance: 200,
                duration: 180,
                coords: [[116.8, 32.9], [116.79, 32.88]],
                from: null,
                to: null,
                stops: [],
                approximate: false,
            },
        ],
        steps: [
            { index: 0, legIndex: 0, kind: 'drive', instruction: '直走', road: '', action: '', distance: 1000, duration: 60, coords: [[117, 33], [116.8, 32.9]], lineName: '', fromName: '', toName: '', stopCount: 0, approximate: false },
        ],
        traffic: [],
        coords: [[117, 33], [116.79, 32.88]],
        start: { name: '起点', coord: [117, 33] },
        end: { name: '终点', coord: [116.79, 32.88] },
    };
}
