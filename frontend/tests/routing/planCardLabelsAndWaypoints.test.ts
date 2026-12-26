import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoutePlan, RouteStep } from '../../src/domains/ol/routing/model/routePlan';

vi.mock('vue', async () => {
    const actual = await vi.importActual<typeof import('vue')>('vue');
    return {
        ...actual,
        onBeforeUnmount: vi.fn(),
    };
});

const reverseGeocodeMock = vi.hoisted(() => vi.fn());
vi.mock('@/api', () => ({
    locationToAddress: reverseGeocodeMock,
}));

vi.mock('@common/app/useLocale', () => ({
    useLocale: () => ({
        t: (key: string, params?: Record<string, unknown>) => {
            const map: Record<string, string> = {
                'routing.planIndex': '方案 {n}',
                'routing.planViaRoad': '经{road}',
                'routing.planAltIndex': '备选方案 {n}',
                'routing.planTag.fastest': '耗时最短',
                'routing.planTag.shortest': '距离最短',
                'routing.planTag.cheapest': '过路费最低',
                'routing.planTag.tollFree': '免过路费',
                'routing.planTag.fewerLights': '红绿灯最少',
                'routing.tdtLineType.quick': '较快捷',
                'routing.tdtLineType.lessTransfer': '少换乘',
                'routing.tdtLineType.lessWalk': '少步行',
                'routing.tdtLineType.noSubway': '不坐地铁',
                'routing.leg.drive': '驾车',
                'routing.leg.transit': '公交',
                'routing.waypointMaxReached': '最多添加 {n} 个途经点',
            };
            const template = map[key] || key;
            if (!params) return template;
            return Object.entries(params).reduce(
                (acc, [k, v]) => acc.split(`{${k}}`).join(String(v)),
                template,
            );
        },
    }),
}));

vi.mock('../../src/domains/ol/routing/composables/usePlaceSearch', () => ({
    usePlaceSearch: () => ({
        keyword: { value: '' },
        results: { value: [] },
        searching: { value: false },
        showDropdown: { value: false },
        highlightIdx: { value: -1 },
        onInput: vi.fn(),
        onBlur: vi.fn(),
        select: vi.fn(),
        onKeyDown: vi.fn(),
        onKeyUp: vi.fn(),
        onKeyEnter: vi.fn(),
        dispose: vi.fn(),
    }),
}));

import {
    buildPlanCardNames,
    extractDistinctiveRoads,
} from '../../src/domains/ol/routing/utils/planCardLabels';
import { Instance as WaypointEditorInstance } from '../../src/domains/ol/routing/components/RouteWaypointEditor';

const t = (key: string, params?: Record<string, unknown>) => {
    const map: Record<string, string> = {
        'routing.planIndex': '方案 {n}',
        'routing.planViaRoad': '经{road}',
        'routing.planAltIndex': '备选方案 {n}',
        'routing.planTag.fastest': '耗时最短',
        'routing.planTag.shortest': '距离最短',
        'routing.planTag.cheapest': '过路费最低',
        'routing.planTag.tollFree': '免过路费',
        'routing.planTag.fewerLights': '红绿灯最少',
        'routing.tdtLineType.quick': '较快捷',
        'routing.tdtLineType.lessTransfer': '少换乘',
        'routing.tdtLineType.lessWalk': '少步行',
        'routing.tdtLineType.noSubway': '不坐地铁',
        'routing.leg.drive': '驾车',
        'routing.leg.transit': '公交',
    };
    const template = map[key] || key;
    if (!params) return template;
    return Object.entries(params).reduce(
        (acc, [k, v]) => acc.split(`{${k}}`).join(String(v)),
        template,
    );
};

function makeStep(road: string, distance = 50000): RouteStep {
    return {
        index: 0,
        legIndex: 0,
        kind: 'drive',
        instruction: '',
        road,
        action: '',
        distance,
        duration: 1800,
        coords: [],
        lineName: '',
        fromName: '',
        toName: '',
        stopCount: 0,
        approximate: false,
    };
}

function makePlan(overrides: Partial<RoutePlan> = {}): RoutePlan {
    return {
        id: 'p1',
        mode: 'drive',
        provider: 'amap',
        distance: 100000,
        duration: 3600,
        summary: '',
        cost: null,
        tolls: 50,
        trafficLights: 10,
        taxiCost: null,
        legs: [],
        steps: [],
        traffic: [],
        coords: [],
        start: { name: '', coord: [116.39, 39.9] },
        end: { name: '', coord: [116.41, 39.92] },
        ...overrides,
    };
}

describe('planCardLabels：候选方案重复标签消歧', () => {
    it('复现截图三条全标「速度最快」：有独有高速名时按高速区分，无路名时按备选方案编号区分', () => {
        const withRoads = [
            makePlan({
                id: '1',
                label: '速度最快',
                distance: 1281410,
                duration: 48300,
                tolls: 629,
                steps: [makeStep('京港澳高速', 600000), makeStep('大广高速', 400000)],
            }),
            makePlan({
                id: '2',
                label: '速度最快',
                distance: 1300240,
                duration: 48660,
                tolls: 677,
                steps: [makeStep('京港澳高速', 600000), makeStep('二广高速', 420000)],
            }),
            makePlan({
                id: '3',
                label: '速度最快',
                distance: 1316280,
                duration: 49320,
                tolls: 696,
                steps: [makeStep('京港澳高速', 600000), makeStep('沪陕高速', 380000)],
            }),
        ];
        expect(extractDistinctiveRoads(withRoads)).toEqual(['大广高速', '二广高速', '沪陕高速']);
        expect(buildPlanCardNames(withRoads, t)).toEqual([
            '速度最快 · 经大广高速',
            '经二广高速',
            '经沪陕高速',
        ]);

        const withoutRoads = withRoads.map((p) => ({ ...p, steps: [] }));
        expect(buildPlanCardNames(withoutRoads, t)).toEqual([
            '速度最快',
            '备选方案 2',
            '备选方案 3',
        ]);
    });

    it('非首位方案才是真正最快时，胜出者归属真实最快方案', () => {
        const plans = [
            makePlan({ id: '1', label: '速度最快', duration: 5000, distance: 120000, tolls: 60 }),
            makePlan({ id: '2', label: '速度最快', duration: 4200, distance: 110000, tolls: 80 }),
            makePlan({ id: '3', label: '速度最快', duration: 4800, distance: 130000, tolls: 50 }),
        ];
        const names = buildPlanCardNames(plans, t);
        expect(names[1]).toBe('速度最快');
        expect(names[0]).not.toContain('速度最快');
        expect(names[2]).not.toContain('速度最快');
        expect(names[2]).toBe('过路费最低');
    });

    it('三条全标「费用最低」时，胜出者保留费用最低（平局取更快），其余标注耗时最短/距离最短/道路', () => {
        const plans = [
            makePlan({
                id: '1',
                label: '费用最低',
                tolls: 0,
                duration: 7200,
                distance: 150000,
                steps: [makeStep('G107', 80000)],
            }),
            makePlan({
                id: '2',
                label: '费用最低',
                tolls: 0,
                duration: 6000,
                distance: 140000,
                steps: [makeStep('S216', 70000)],
            }),
            makePlan({
                id: '3',
                label: '费用最低',
                tolls: 30,
                duration: 5000,
                distance: 130000,
                steps: [makeStep('京港澳高速', 90000)],
            }),
        ];
        expect(buildPlanCardNames(plans, t)).toEqual([
            '经G107',
            '费用最低 · 经S216',
            '耗时最短 · 经京港澳高速',
        ]);
    });

    it('部分重复标签：唯一项原样保留，重复项按全局指标与道路拆分；无名占位名被过滤', () => {
        const plans = [
            makePlan({
                id: '1',
                label: '速度最快',
                duration: 3600,
                distance: 100000,
                tolls: 40,
                steps: [makeStep('无名道路', 90000), makeStep('匝道', 5000), makeStep('长安街', 2000)],
            }),
            makePlan({
                id: '2',
                label: '速度最快',
                duration: 3900,
                distance: 90000,
                tolls: 30,
                steps: [makeStep('平安大街', 3000)],
            }),
            makePlan({
                id: '3',
                label: '费用最低',
                duration: 4200,
                distance: 105000,
                tolls: 0,
                steps: [makeStep('三环路', 4000)],
            }),
        ];
        expect(buildPlanCardNames(plans, t)).toEqual([
            '速度最快 · 经长安街',
            '距离最短 · 经平安大街',
            '费用最低',
        ]);
    });

    it('天地图公交同组展开 summary、混合组保留组标签+summary、极端同摘要强制追加方案序号', () => {
        const singleGroup = [
            makePlan({ id: '1', mode: 'transit', provider: 'tianditu', tiandituLineType: 1, summary: '1路 → 地铁2号线' }),
            makePlan({ id: '2', mode: 'transit', provider: 'tianditu', tiandituLineType: 1, summary: '4路' }),
        ];
        expect(buildPlanCardNames(singleGroup, t)).toEqual(['1路 → 地铁2号线', '4路']);

        const mixedGroups = [
            makePlan({ id: '1', mode: 'transit', provider: 'tianditu', tiandituLineType: 1, summary: '1路' }),
            makePlan({ id: '2', mode: 'transit', provider: 'tianditu', tiandituLineType: 1, summary: '2路' }),
            makePlan({ id: '3', mode: 'transit', provider: 'tianditu', tiandituLineType: 2, summary: '3路' }),
        ];
        expect(buildPlanCardNames(mixedGroups, t)).toEqual([
            '较快捷 · 1路',
            '较快捷 · 2路',
            '少换乘',
        ]);

        const identicalSummary = [
            makePlan({ id: '1', mode: 'transit', provider: 'tianditu', tiandituLineType: 1, summary: '1路' }),
            makePlan({ id: '2', mode: 'transit', provider: 'tianditu', tiandituLineType: 1, summary: '1路' }),
        ];
        expect(buildPlanCardNames(identicalSummary, t)).toEqual(['1路 · 方案 1', '1路 · 方案 2']);
    });

    it('红绿灯差距有意义时为非胜出者标注红绿灯最少，免过路费优于低过路费', () => {
        const plans = [
            makePlan({ id: '1', label: '速度最快', duration: 1000, distance: 30000, tolls: 15, trafficLights: 20 }),
            makePlan({ id: '2', label: '速度最快', duration: 1100, distance: 32000, tolls: 0, trafficLights: 18 }),
            makePlan({ id: '3', label: '速度最快', duration: 1200, distance: 35000, tolls: 10, trafficLights: 10 }),
        ];
        expect(buildPlanCardNames(plans, t)).toEqual(['速度最快', '免过路费', '红绿灯最少']);
    });
});

describe('RouteWaypointEditor：增删调序、上限守卫与地图选点', () => {
    beforeEach(() => {
        reverseGeocodeMock.mockReset();
    });

    function createEditor(
        initialItems: Array<{ coord: [number, number]; address: string }> = [],
        startPointPick?: (type: string) => Promise<{ lng: number; lat: number } | null>,
    ) {
        const emitted: Array<Array<{ coord: [number, number]; address: string }>> = [];
        const props = {
            items: initialItems,
            token: 'tk',
            maxCount: 16,
            startPointPick,
        };
        const editor = new WaypointEditorInstance(props, {
            emit: (event: 'change', payload: Array<{ coord: [number, number]; address: string }>) => {
                if (event === 'change') {
                    emitted.push(payload);
                    props.items = payload;
                }
            },
        } as any);
        return { editor, emitted, props };
    }

    it('支持添加、16 个上限拦截、上移/下移、删除与清空', () => {
        const { editor, emitted } = createEditor();
        for (let i = 0; i < 16; i++) {
            expect(editor.addWaypoint({ coord: [116 + i * 0.01, 39.9], address: `点${i + 1}` })).toBe(true);
        }
        expect(editor.canAdd.value).toBe(false);
        expect(editor.addWaypoint({ coord: [117, 39.9], address: '超限' })).toBe(false);
        expect(editor.localError.value).toBe('最多添加 16 个途经点');

        editor.moveUp(1);
        expect(emitted.at(-1)?.[0].address).toBe('点2');
        expect(emitted.at(-1)?.[1].address).toBe('点1');

        editor.moveDown(0);
        expect(emitted.at(-1)?.[0].address).toBe('点1');

        editor.removeAt(0);
        expect(emitted.at(-1)).toHaveLength(15);

        editor.clearAll();
        expect(emitted.at(-1)).toEqual([]);
    });

    it('地图选点使用独立 waypoint 类型并逆地理回填，互斥取消错误静默忽略', async () => {
        reverseGeocodeMock.mockResolvedValueOnce({ formattedAddress: '河南省开封市鼓楼区' });
        const pick = vi.fn().mockResolvedValueOnce({ lng: 114.307, lat: 34.797 });
        const { editor, emitted } = createEditor([], pick);

        await editor.addViaMapPick();
        expect(pick).toHaveBeenCalledWith('waypoint');
        expect(emitted.at(-1)).toEqual([
            { coord: [114.307, 34.797], address: '河南省开封市鼓楼区' },
        ]);
        expect(editor.picking.value).toBe(false);

        // 互斥取消不弹报错
        pick.mockRejectedValueOnce(new Error('上一次选点已取消'));
        await editor.addViaMapPick();
        expect(editor.localError.value).toBe('');
        expect(editor.picking.value).toBe(false);
    });
});
