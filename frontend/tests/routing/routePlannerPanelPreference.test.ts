import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoutePlan } from '../../src/domains/ol/routing/model/routePlan';

const planRoutesMock = vi.hoisted(() => vi.fn());
const messageWarningMock = vi.hoisted(() => vi.fn());
const locationToAddressMock = vi.hoisted(() => vi.fn().mockResolvedValue({ formattedAddress: '' }));

vi.mock('vue', async () => {
    const actual = await vi.importActual<typeof import('vue')>('vue');
    return {
        ...actual,
        onBeforeUnmount: vi.fn(),
        watch: vi.fn(() => () => {}),
    };
});

vi.mock('@ol/routing/components/MapPointPickerCard.vue', () => ({
    default: { name: 'MapPointPickerCard' },
}));

vi.mock('@ol/routing/components/RouteWaypointEditor.vue', () => ({
    default: { name: 'RouteWaypointEditor' },
}));

vi.mock('@/api', () => ({
    locationToAddress: locationToAddressMock,
}));

vi.mock('@common/ui/loading', () => ({
    showLoading: vi.fn(),
    hideLoading: vi.fn(),
}));

vi.mock('@common/shell/useMessage', () => ({
    useMessage: () => ({ warning: messageWarningMock, error: vi.fn(), info: vi.fn(), success: vi.fn() }),
}));

vi.mock('@common/app/useLocale', () => ({
    useLocale: () => ({
        t: (key: string, params?: Record<string, unknown>) => {
            if (!params) return key;
            return Object.entries(params).reduce(
                (text, [k, v]) => text.split(`{${k}}`).join(String(v)),
                key,
            );
        },
    }),
}));

vi.mock('@common/map-view/units', () => ({
    formatDistanceMeasure: (meters: number) => `${Math.round(meters)}m`,
}));

vi.mock('@ol/routing/services/routePlanner', () => {
    class MockRoutePlanError extends Error {
        constructor(
            message: string,
            public readonly primaryReason: string,
            public readonly fallbackReason: string | null,
        ) {
            super(message);
            this.name = 'RoutePlanError';
        }
    }
    return {
        planRoutes: planRoutesMock,
        RoutePlanError: MockRoutePlanError,
        isRouteRequestAborted: (err: unknown) => (err as { name?: string })?.name === 'AbortError',
    };
});

import { Instance } from '../../src/domains/ol/routing/components/RoutePlannerPanel';

function createPanel(initialMode: 'drive' | 'transit' | 'walk' | 'ride' = 'drive') {
    return new Instance(
        {
            token: 'test-tk',
            initialMode,
            drawRoutePlan: vi.fn().mockResolvedValue(undefined),
            clearRouteStepPreview: vi.fn(),
        } as any,
        {} as any,
    );
}

function makePlan(overrides: Partial<RoutePlan> = {}): RoutePlan {
    return {
        id: 'p-1',
        mode: 'drive',
        provider: 'amap',
        distance: 10000,
        duration: 1200,
        summary: '驾车摘要',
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
                distance: 10000,
                duration: 1200,
                coords: [
                    [116.39, 39.9],
                    [116.4, 39.91],
                ],
                from: null,
                to: null,
                stops: [],
                approximate: false,
            },
        ],
        steps: [],
        traffic: [],
        coords: [
            [116.39, 39.9],
            [116.4, 39.91],
        ],
        start: { name: '', coord: [116.39, 39.9] },
        end: { name: '', coord: [116.4, 39.91] },
        ...overrides,
    };
}

describe('RoutePlannerPanel：偏好随「方式 × 数据源」回落与手动规划约束', () => {
    beforeEach(() => {
        planRoutesMock.mockReset();
        messageWarningMock.mockReset();
        planRoutesMock.mockResolvedValue({
            plans: [makePlan({ label: '速度最快' })],
            provider: 'amap',
            fallbackReason: null,
        });
    });

    it('初始化与切换方式/数据源时，偏好自动落到该组合支持项', () => {
        const panel = createPanel('drive');
        expect(panel.preference.value).toBe('default');
        expect(panel.preferenceOptions.value.map((o) => o.value)).toEqual([
            'default',
            'threeRoutes',
            'avoidCongestion',
            'noHighway',
            'avoidToll',
            'avoidCongestionNoHighway',
            'avoidTollNoHighway',
            'avoidCongestionToll',
            'avoidCongestionTollNoHighway',
            'highwayFirst',
            'avoidCongestionHighwayFirst',
        ]);
        expect(panel.showAmapDriveExtras.value).toBe(true);
        expect(panel.showAmapTransitExtras.value).toBe(false);

        // 不支持的偏好被拒绝
        panel.setPreference('fastest');
        expect(panel.preference.value).toBe('default');
        expect(panel.setPreference('not-a-pref' as any)).toBeUndefined();
        expect(panel.preference.value).toBe('default');

        panel.setPreference('avoidToll');
        expect(panel.preference.value).toBe('avoidToll');
        expect(panel.resultStale.value).toBe(true);
        expect(planRoutesMock).not.toHaveBeenCalled();

        // 切到天地图驾车：avoidToll 不支持 → 回落 fastest，高德专属控件隐藏
        panel.setProvider('tianditu');
        expect(panel.preference.value).toBe('fastest');
        expect(panel.showAmapDriveExtras.value).toBe(false);
        expect(planRoutesMock).not.toHaveBeenCalled();

        // 切到公交（天地图）：fastest 不支持 → 回落 quick
        panel.setMode('transit');
        expect(panel.preference.value).toBe('quick');
        expect(panel.showAmapTransitExtras.value).toBe(false);

        // 切到步行/骑行：无偏好
        panel.setMode('walk');
        expect(panel.preference.value).toBeNull();
        expect(panel.preferenceOptions.value).toEqual([]);

        // 切回高德公交：显示夜班车与公交偏好
        panel.setProvider('amap');
        panel.setMode('transit');
        expect(panel.preference.value).toBe('quick');
        expect(panel.showAmapTransitExtras.value).toBe(true);
        expect(panel.showAmapDriveExtras.value).toBe(false);
    });

    it('高德专属参数控件只接受合法枚举值', () => {
        const panel = createPanel('drive');
        panel.setCartype(2);
        expect(panel.cartype.value).toBe(2);
        panel.setCartype(9);
        expect(panel.cartype.value).toBe(2);
        panel.setFerry(1);
        expect(panel.ferry.value).toBe(1);
        panel.setFerry(5);
        expect(panel.ferry.value).toBe(1);
        panel.setNightflag(1);
        expect(panel.nightflag.value).toBe(1);
        panel.setNightflag(-1);
        expect(panel.nightflag.value).toBe(1);
    });

    it('方案卡片名称优先级：上游 label > 天地图 lineType 位掩码 > 换乘摘要', () => {
        const panel = createPanel('drive');
        panel.plans.value = [
            makePlan({ id: 'a', label: '费用最低', summary: '摘要A' }),
            makePlan({
                id: 'b',
                label: '',
                mode: 'transit',
                provider: 'tianditu',
                tiandituLineType: 3, // 位0 + 位1 → 较快捷 + 少换乘
                summary: '摘要B',
            }),
            makePlan({
                id: 'c',
                label: '',
                mode: 'transit',
                provider: 'tianditu',
                tiandituLineType: 8,
                summary: '摘要C',
            }),
            makePlan({ id: 'd', label: '', summary: '摘要D' }),
        ];
        const cards = panel.planCards.value;
        expect(cards[0].summary).toBe('费用最低');
        expect(cards[1].summary).toBe('routing.tdtLineType.quick · routing.tdtLineType.lessTransfer');
        expect(cards[2].summary).toBe('routing.tdtLineType.noSubway');
        expect(cards[3].summary).toBe('摘要D');
    });

    it('startPlan 传 preference 与扩展参数给 planRoutes，不传 strategy 偏好', async () => {
        const panel = createPanel('drive');
        panel.startPoint.value = { lng: 116.39, lat: 39.9 };
        panel.endPoint.value = { lng: 116.41, lat: 39.92 };
        panel.setPreference('avoidToll');
        panel.setCartype(1);
        panel.setFerry(1);
        await panel.startPlan();

        expect(planRoutesMock).toHaveBeenCalledTimes(1);
        const arg = planRoutesMock.mock.calls[0][0] as Record<string, unknown>;
        expect(arg).toMatchObject({
            mode: 'drive',
            provider: 'amap',
            preference: 'avoidToll',
            cartype: 1,
            ferry: 1,
            nightflag: 0,
        });
        expect(panel.resultStale.value).toBe(false);
    });

    it('失败后一键换源重试会同步回落偏好再请求，并受 canRetryOtherProvider 守卫', async () => {
        const panel = createPanel('drive');
        panel.setPreference('avoidToll');
        panel.startPoint.value = { lng: 116.39, lat: 39.9 };
        panel.endPoint.value = { lng: 116.41, lat: 39.92 };

        // 首次未失败：点击换源重试无效
        panel.retryWithOtherProvider();
        expect(panel.selectedProvider.value).toBe('amap');
        expect(planRoutesMock).not.toHaveBeenCalled();

        // 模拟一次失败（仅 1 次返回 rejected）
        planRoutesMock.mockRejectedValueOnce(new Error('upstream timeout'));
        await panel.startPlan();
        expect(panel.lastPlanFailed.value).toBe(true);
        expect(panel.canRetryOtherProvider.value).toBe(true);

        planRoutesMock.mockResolvedValueOnce({
            plans: [makePlan({ provider: 'tianditu' })],
            provider: 'tianditu',
            fallbackReason: null,
        });
        panel.retryWithOtherProvider();
        // 立即检查偏好已同步到天地图支持的值
        expect(panel.selectedProvider.value).toBe('tianditu');
        expect(panel.preference.value).toBe('fastest');

        // 等待异步 startPlan 完成
        await vi.waitFor(() => expect(panel.planning.value).toBe(false));
        expect(planRoutesMock).toHaveBeenCalledTimes(2);
        const lastArg = planRoutesMock.mock.calls[1][0] as Record<string, unknown>;
        expect(lastArg.provider).toBe('tianditu');
        expect(lastArg.preference).toBe('fastest');
    });

    it('途经点仅驾车展示、swapPoints 同步反转、decoratePlan 注入地址与回退徽标', async () => {
        const panel = createPanel('drive');
        expect(panel.showWaypoints.value).toBe(true);
        panel.setMode('transit');
        expect(panel.showWaypoints.value).toBe(false);
        panel.setMode('drive');

        panel.startPoint.value = { lng: 116.39, lat: 39.9 };
        panel.endPoint.value = { lng: 116.41, lat: 39.92 };
        panel.onWaypointsChange([
            { coord: [116.395, 39.905], address: '天安门' },
            { coord: [116.405, 39.915], address: '' },
        ]);
        panel.swapPoints();
        expect(panel.waypointItems.value.map((i) => i.address)).toEqual(['', '天安门']);
        expect(panel.startPoint.value).toEqual({ lng: 116.41, lat: 39.92 });
        expect(panel.endPoint.value).toEqual({ lng: 116.39, lat: 39.9 });

        const plan = makePlan({
            legs: [
                {
                    index: 0,
                    kind: 'drive',
                    name: '',
                    lineName: '',
                    distance: 10000,
                    duration: 1200,
                    coords: [
                        [116.41, 39.92],
                        [116.39, 39.9],
                    ],
                    from: null,
                    to: null,
                    stops: [],
                    approximate: false,
                    waypoints: [
                        { name: '', coord: [116.405, 39.915] },
                        { name: '', coord: [116.395, 39.905] },
                    ],
                },
            ],
        });
        planRoutesMock.mockResolvedValueOnce({ plans: [plan], provider: 'amap', fallbackReason: null });
        await panel.startPlan();

        expect(planRoutesMock.mock.calls[0][0].waypoints).toEqual([
            [116.405, 39.915],
            [116.395, 39.905],
        ]);
        expect(panel.plans.value[0].legs[0].waypoints?.map((w) => w.name)).toEqual([
            'routing.waypointItemBadge',
            '天安门',
        ]);
    });

    it('限行号牌只填一项时拦截规划，成对填写与公交出发时间完整透传并支持清空', async () => {
        const panel = createPanel('drive');
        panel.startPoint.value = { lng: 116.39, lat: 39.9 };
        panel.endPoint.value = { lng: 116.41, lat: 39.92 };
        panel.province.value = '京';
        panel.plateNumber.value = '';
        await panel.startPlan();
        expect(panel.errorMsg.value).toBe('routing.plateIncompleteHint');
        expect(panel.lastPlanFailed.value).toBe(false);
        expect(planRoutesMock).not.toHaveBeenCalled();

        panel.plateNumber.value = 'A12345';
        panel.avoidInputText.value = '116.38,39.90;116.39,39.90;116.39,39.91;116.38,39.91;116.38,39.90';
        panel.addAvoidFromText();
        expect(panel.avoidPolygons.value).toHaveLength(1);
        expect(panel.avoidPolygons.value[0]).toHaveLength(4);
        await panel.startPlan();
        expect(planRoutesMock).toHaveBeenCalledTimes(1);
        expect(planRoutesMock.mock.calls[0][0]).toMatchObject({
            province: '京',
            number: 'A12345',
            avoidPolygons: panel.avoidPolygons.value,
        });

        // 公交出发日期/时间输入与清空
        panel.setMode('transit');
        panel.onTransitDateInput({ target: { value: '2026-12-26' } } as unknown as Event);
        panel.onTransitTimeInput({ target: { value: '22:30' } } as unknown as Event);
        await panel.startPlan();
        expect(planRoutesMock.mock.calls[1][0]).toMatchObject({
            mode: 'transit',
            date: '2026-12-26',
            time: '22:30',
        });

        panel.clearTransitSchedule();
        expect(panel.transitDate.value).toBe('');
        expect(panel.transitTime.value).toBe('');
        expect(panel.resultStale.value).toBe(true);
    });

    it('避让区域地图绘制：正常添加/撤销/完成、返回 null 立即结束不死循环、切源停画、面积超限拒绝', async () => {
        const pickQueue: Array<{ lng: number; lat: number } | null> = [
            { lng: 116.38, lat: 39.9 },
            { lng: 116.39, lat: 39.9 },
            { lng: 116.39, lat: 39.91 },
            { lng: 116.38, lat: 39.91 },
            null,
        ];
        const startPointPick = vi.fn(async () => pickQueue.shift() ?? null);
        const panel = new Instance(
            {
                token: 'test-tk',
                initialMode: 'drive',
                startPointPick,
                drawRoutePlan: vi.fn().mockResolvedValue(undefined),
                clearRouteStepPreview: vi.fn(),
            } as any,
            {} as any,
        );

        await panel.startAvoidDraw();
        expect(panel.avoidDrawing.value).toBe(false);
        expect(panel.avoidDraft.value).toHaveLength(4);
        expect(startPointPick).toHaveBeenCalledTimes(5);
        expect(startPointPick).toHaveBeenCalledWith('avoid-area');

        panel.undoAvoidVertex();
        expect(panel.avoidDraft.value).toHaveLength(3);
        panel.finishAvoidPolygon();
        expect(panel.avoidPolygons.value).toHaveLength(1);
        expect(panel.avoidDraft.value).toHaveLength(0);

        // 切源停止进行中的避让绘制
        let resolvePick: ((v: { lng: number; lat: number } | null) => void) | null = null;
        const slowPick = vi.fn(
            () =>
                new Promise<{ lng: number; lat: number } | null>((resolve) => {
                    resolvePick = resolve;
                }),
        );
        const panel2 = new Instance(
            {
                token: 'test-tk',
                initialMode: 'drive',
                startPointPick: slowPick,
                drawRoutePlan: vi.fn().mockResolvedValue(undefined),
                clearRouteStepPreview: vi.fn(),
            } as any,
            {} as any,
        );
        const drawPromise = panel2.startAvoidDraw();
        expect(panel2.avoidDrawing.value).toBe(true);
        panel2.setProvider('tianditu');
        expect(panel2.avoidDrawing.value).toBe(false);
        resolvePick?.({ lng: 116.4, lat: 39.9 });
        await drawPromise;
        expect(panel2.avoidDraft.value).toHaveLength(0);

        // 文本粘贴超 81 km² 与非法格式拒绝、删除有效项
        panel.avoidInputText.value = '116.0,39.0;116.22,39.0;116.22,39.2;116.0,39.2';
        panel.addAvoidFromText();
        expect(panel.avoidHint.value).toContain('routing.avoidAreaTooLarge');
        expect(panel.avoidPolygons.value).toHaveLength(1);

        panel.avoidInputText.value = 'bad-coord';
        panel.addAvoidFromText();
        expect(panel.avoidHint.value).toBe('routing.avoidInvalidText');

        panel.removeAvoidPolygon(0);
        expect(panel.avoidPolygons.value).toHaveLength(0);
    });

    it('三条候选方案均标「速度最快」时，planCards 自动消歧不再重复', () => {
        const panel = createPanel('drive');
        panel.t = (key: string, params?: Record<string, unknown>) => {
            const templates: Record<string, string> = {
                'routing.planIndex': '方案 {n}',
                'routing.planAltIndex': '备选方案 {n}',
            };
            const tpl = templates[key] || key;
            if (!params) return tpl;
            return Object.entries(params).reduce(
                (text, [k, v]) => text.split(`{${k}}`).join(String(v)),
                tpl,
            );
        };
        panel.plans.value = [
            makePlan({ id: 'p1', label: '速度最快', duration: 48300, distance: 1281410, tolls: 629 }),
            makePlan({ id: 'p2', label: '速度最快', duration: 48660, distance: 1300240, tolls: 677 }),
            makePlan({ id: 'p3', label: '速度最快', duration: 49320, distance: 1316280, tolls: 696 }),
        ];
        const summaries = panel.planCards.value.map((c) => c.summary);
        expect(summaries).toEqual(['速度最快', '备选方案 2', '备选方案 3']);
        expect(new Set(summaries).size).toBe(3);
    });

    it('syncRouteOverlays：连续添加多途经点全量推送、规划成功隐藏预规划点保留避让区、草稿/粘贴/定位实时同步', async () => {
        const syncCalls: Array<{ state: any; options?: any }> = [];
        const syncRouteOverlays = vi.fn((state: any, options?: any) => {
            syncCalls.push({ state, options });
        });
        const pickQueue: Array<{ lng: number; lat: number } | null> = [
            { lng: 116.38, lat: 39.9 },
            { lng: 116.39, lat: 39.9 },
            { lng: 116.39, lat: 39.91 },
            null,
        ];
        const panel = new Instance(
            {
                token: 'test-tk',
                initialMode: 'drive',
                startPointPick: vi.fn(async () => pickQueue.shift() ?? null),
                syncRouteOverlays,
                drawRoutePlan: vi.fn().mockResolvedValue(undefined),
                clearRouteStepPreview: vi.fn(),
            } as any,
            {} as any,
        );

        // 1. 连续添加 3 个途经点：每次推送均保留前面所有途经点
        panel.onWaypointsChange([{ coord: [114.3, 34.79], address: '开封' }]);
        panel.onWaypointsChange([
            { coord: [114.3, 34.79], address: '开封' },
            { coord: [113.98, 34.77], address: '中牟' },
        ]);
        panel.onWaypointsChange([
            { coord: [114.3, 34.79], address: '开封' },
            { coord: [113.98, 34.77], address: '中牟' },
            { coord: [113.8, 34.76], address: '' },
        ]);
        expect(syncCalls[0].state.waypoints).toHaveLength(1);
        expect(syncCalls[1].state.waypoints).toHaveLength(2);
        expect(syncCalls[2].state.waypoints).toHaveLength(3);
        expect(syncCalls[2].state.waypoints.map((w: any) => w.index)).toEqual([1, 2, 3]);
        expect(syncCalls[2].state.waypoints[0].label).toContain('开封');

        // 2. 交换起终点同步反转途经点并推送
        panel.swapPoints();
        expect(syncCalls.at(-1)?.state.waypoints[2].label).toContain('开封');

        // 3. 避让区域草稿绘制实时推送 1→2→3 顶点，撤销→2，完成→avoidPolygons
        await panel.startAvoidDraw();
        expect(syncCalls.some((c) => c.state.avoidDraft.length === 1)).toBe(true);
        expect(syncCalls.some((c) => c.state.avoidDraft.length === 2)).toBe(true);
        expect(syncCalls.some((c) => c.state.avoidDraft.length === 3)).toBe(true);

        panel.undoAvoidVertex();
        expect(syncCalls.at(-1)?.state.avoidDraft).toHaveLength(2);
        panel.avoidDraft.value = [...panel.avoidDraft.value, [116.38, 39.91]];
        panel.finishAvoidPolygon();
        expect(syncCalls.at(-1)?.state.avoidDraft).toHaveLength(0);
        expect(syncCalls.at(-1)?.state.avoidPolygons).toHaveLength(1);

        // 4. 文本粘贴自动带 focusCoords；点击芯片定位也带 focusCoords
        panel.avoidInputText.value = '116.40,39.92;116.41,39.92;116.41,39.93;116.40,39.93';
        panel.addAvoidFromText();
        expect(syncCalls.at(-1)?.state.avoidPolygons).toHaveLength(2);
        expect(syncCalls.at(-1)?.options?.focusCoords).toHaveLength(4);

        panel.focusAvoidPolygon(0);
        expect(syncCalls.at(-1)?.options?.focusCoords).toHaveLength(3);

        // 5. 规划成功后隐藏预规划途经点，但避让区域保持常驻显示
        panel.startPoint.value = { lng: 114.5, lat: 34.8 };
        panel.endPoint.value = { lng: 113.6, lat: 34.7 };
        await panel.startPlan();
        expect(syncCalls.at(-1)?.state.waypoints).toHaveLength(0);
        expect(syncCalls.at(-1)?.state.avoidPolygons).toHaveLength(2);

        // 6. 参数变化变脏后立即恢复预规划途经点显示
        panel.setPreference('avoidToll');
        expect(syncCalls.at(-1)?.state.waypoints).toHaveLength(3);
        expect(syncCalls.at(-1)?.state.avoidPolygons).toHaveLength(2);

        // 7. 切换到天地图后隐藏避让区域，保留途经点
        panel.setProvider('tianditu');
        expect(syncCalls.at(-1)?.state.avoidPolygons).toHaveLength(0);
        expect(syncCalls.at(-1)?.state.waypoints).toHaveLength(3);

        // 8. 切换到公交模式后途经点与避让区域均隐藏
        panel.setMode('transit');
        expect(syncCalls.at(-1)?.state.waypoints).toHaveLength(0);
        expect(syncCalls.at(-1)?.state.avoidPolygons).toHaveLength(0);
    });

    it('无起终点、号牌不完整、无真实线路几何失败、绘制失败均触发全局 message.warning 提醒', async () => {
        const drawRoutePlan = vi.fn().mockRejectedValueOnce(new Error('draw failed'));
        const panel = new Instance(
            {
                token: 'test-tk',
                initialMode: 'drive',
                drawRoutePlan,
                clearRouteStepPreview: vi.fn(),
            } as any,
            {} as any,
        );

        await panel.startPlan();
        expect(messageWarningMock).toHaveBeenLastCalledWith('routing.needStartEnd');

        panel.startPoint.value = { lng: 116.39, lat: 39.9 };
        panel.endPoint.value = { lng: 116.41, lat: 39.92 };
        panel.province.value = '京';
        await panel.startPlan();
        expect(messageWarningMock).toHaveBeenLastCalledWith('routing.plateIncompleteHint');

        panel.plateNumber.value = 'A12345';
        planRoutesMock.mockRejectedValueOnce(new Error('高德未返回可绘制的真实路线几何'));
        await panel.startPlan();
        expect(messageWarningMock).toHaveBeenLastCalledWith('高德未返回可绘制的真实路线几何');

        planRoutesMock.mockResolvedValueOnce({
            plans: [makePlan()],
            provider: 'amap',
            fallbackReason: null,
        });
        await panel.startPlan();
        expect(messageWarningMock).toHaveBeenLastCalledWith('draw failed');
    });

    it('逐步演示联动：播放中屏蔽悬停预览，上下步跳转、切方案和改参数自动停止演示', async () => {
        const zoomToRouteStep = vi.fn().mockResolvedValue(undefined);
        const previewRouteStep = vi.fn();
        const clearRouteStepPreview = vi.fn();
        const panel = new Instance(
            {
                token: 'test-tk',
                initialMode: 'drive',
                drawRoutePlan: vi.fn().mockResolvedValue(undefined),
                zoomToRouteStep,
                previewRouteStep,
                clearRouteStepPreview,
            } as any,
            {} as any,
        );
        const steps = [0, 1, 2].map((index) => ({
            index,
            legIndex: 0,
            kind: 'drive' as const,
            instruction: `第 ${index + 1} 步`,
            road: `路 ${index + 1}`,
            action: '直行',
            distance: 500,
            duration: 60,
            coords: [
                [116.39 + index * 0.01, 39.9] as [number, number],
                [116.4 + index * 0.01, 39.9] as [number, number],
            ],
            lineName: '',
            fromName: '',
            toName: '',
            stopCount: 0,
            approximate: false,
        }));
        panel.plans.value = [makePlan({ id: 'p1', steps }), makePlan({ id: 'p2', steps })];
        panel.selectedPlanIndex.value = 0;
        expect(panel.hasPlayableSteps.value).toBe(true);

        panel.toggleStepTour();
        await Promise.resolve();
        expect(panel.tourIsPlaying.value).toBe(true);
        expect(panel.activeStepIndex.value).toBe(0);
        expect(zoomToRouteStep).toHaveBeenCalledWith(
            0,
            expect.objectContaining({ tour: true, legKind: 'drive' }),
        );

        // 播放中屏蔽悬停预览
        panel.previewStep(2);
        expect(previewRouteStep).not.toHaveBeenCalled();

        // 下一步自动暂停并切换
        panel.stepTourNext();
        await Promise.resolve();
        expect(panel.tourIsPaused.value).toBe(true);
        expect(panel.activeStepIndex.value).toBe(1);

        panel.stepTourPrev();
        await Promise.resolve();
        expect(panel.activeStepIndex.value).toBe(0);

        // 切换方案自动停止并清理高亮
        panel.selectPlan(1);
        expect(panel.tourStatus.value).toBe('idle');
        expect(zoomToRouteStep).toHaveBeenCalledWith(-1, { clear: true });

        // 改参数同样自动停止
        panel.toggleStepTour();
        await Promise.resolve();
        expect(panel.tourIsPlaying.value).toBe(true);
        panel.setPreference('avoidToll');
        expect(panel.tourStatus.value).toBe('idle');
    });

    it('enablePick：选点后先清空旧地址并立即同步坐标标注，逆地理返回后再次同步地址标注', async () => {
        const syncRouteOverlays = vi.fn();
        const startPointPick = vi
            .fn()
            .mockResolvedValueOnce({ lng: 114.289604, lat: 34.827753 })
            .mockResolvedValueOnce({ lng: 114.223895, lat: 34.76243 });
        locationToAddressMock
            .mockResolvedValueOnce({ formattedAddress: '开封市龙亭区环堤路' })
            .mockResolvedValueOnce({ formattedAddress: '开封市龙亭区陇海四路' });

        const panel = new Instance(
            {
                token: 'test-tk',
                initialMode: 'drive',
                startPointPick,
                syncRouteOverlays,
                drawRoutePlan: vi.fn().mockResolvedValue(undefined),
                clearRouteStepPreview: vi.fn(),
            } as any,
            {} as any,
        );
        panel.startAddress.value = '旧起点地址';

        await panel.enablePick('start');
        expect(syncRouteOverlays).toHaveBeenCalledTimes(2);
        expect(syncRouteOverlays.mock.calls[0][0].start).toMatchObject({
            coord: [114.289604, 34.827753],
            badge: 'routing.badgeStart',
            name: '114.28960, 34.82775',
        });
        expect(syncRouteOverlays.mock.calls[1][0].start).toMatchObject({
            coord: [114.289604, 34.827753],
            badge: 'routing.badgeStart',
            name: '开封市龙亭区环堤路',
        });

        await panel.enablePick('end');
        expect(syncRouteOverlays).toHaveBeenCalledTimes(4);
        expect(syncRouteOverlays.mock.calls[2][0].end).toMatchObject({
            coord: [114.223895, 34.76243],
            badge: 'routing.badgeEnd',
            name: '114.22389, 34.76243',
        });
        expect(syncRouteOverlays.mock.calls[3][0].end).toMatchObject({
            coord: [114.223895, 34.76243],
            badge: 'routing.badgeEnd',
            name: '开封市龙亭区陇海四路',
        });
    });

    it('enablePick 互斥竞态：切换起终点取点时旧取消异常不污染 errorMsg，也不误清新的 pickMode', async () => {
        let rejectFirst!: (reason?: any) => void;
        let resolveSecond!: (value: { lng: number; lat: number }) => void;
        const startPointPick = vi
            .fn()
            .mockImplementationOnce(
                () =>
                    new Promise((_resolve, reject) => {
                        rejectFirst = reject;
                    }),
            )
            .mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        resolveSecond = resolve;
                    }),
            );
        const panel = new Instance(
            {
                token: 'test-tk',
                initialMode: 'drive',
                startPointPick,
                syncRouteOverlays: vi.fn(),
                drawRoutePlan: vi.fn().mockResolvedValue(undefined),
                clearRouteStepPreview: vi.fn(),
            } as any,
            {} as any,
        );

        const pStart = panel.enablePick('start');
        expect(panel.pickMode.value).toBe('start');
        const pEnd = panel.enablePick('end');
        expect(panel.pickMode.value).toBe('end');

        rejectFirst(new Error('上一次选点已取消'));
        await pStart;
        expect(panel.errorMsg.value).toBe('');
        expect(panel.pickMode.value).toBe('end');

        resolveSecond({ lng: 114.2, lat: 34.8 });
        await pEnd;
        expect(panel.pickMode.value).toBe('');
        expect(panel.endPoint.value).toEqual({ lng: 114.2, lat: 34.8 });
    });
});
