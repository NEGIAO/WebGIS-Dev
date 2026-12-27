import { describe, expect, it, vi } from 'vitest';
import Feature from 'ol/Feature';
import Point from 'ol/geom/Point';
import LineString from 'ol/geom/LineString';
import Polygon from 'ol/geom/Polygon';
import * as C from '../../node_modules/cesium/Source/Cesium.js';

import {
    createRouteStyleDocument,
    resolvePresentation,
} from '../../src/domains/common/portrayal';
import { buildRouteInputOverlayFeatures } from '../../src/domains/ol/routing/renderers/useRouteInputOverlay';
import { createMapEventHandlers } from '../../src/domains/ol/composables/useMapEventHandlers';
import { createCesiumRouteFeature } from '../../src/domains/cesium/composables/draw/useCesiumRouteRendering';
import type { RouteOverlaysState } from '../../src/domains/ol/routing/model/routePlan';

function sampleState(): RouteOverlaysState {
    return {
        start: { coord: [114.2896, 34.8278], badge: '起', name: '环堤路' },
        end: { coord: [114.2239, 34.7624], badge: '终', name: '陇海四路' },
        waypoints: [
            { coord: [114.3, 34.79], index: 1, label: '途经 1 · 开封' },
            { coord: [113.98, 34.77], index: 2, label: '途经 2 · 中牟' },
            { coord: [113.8, 34.76], index: 3, label: '途经 3' },
        ],
        avoidPolygons: [
            {
                index: 1,
                label: '避让区域 1',
                ring: [
                    [116.38, 39.9],
                    [116.39, 39.9],
                    [116.39, 39.91],
                    [116.38, 39.91],
                ],
            },
        ],
        avoidDraft: [
            [116.4, 39.92],
            [116.41, 39.92],
            [116.41, 39.93],
        ],
    };
}

describe('buildRouteInputOverlayFeatures：OL 途经点与避让区域要素构建', () => {
    it('空状态返回空数组；多途经点全部生成独立带标注 Point', () => {
        expect(buildRouteInputOverlayFeatures(null)).toEqual({
            avoidFeatures: [],
            pointFeatures: [],
        });

        const built = buildRouteInputOverlayFeatures(sampleState());
        const startFeature = built.pointFeatures.find((f) => f.get('overlayKind') === 'start');
        const endFeature = built.pointFeatures.find((f) => f.get('overlayKind') === 'end');
        expect(startFeature?.getId()).toBe('route-input-start');
        expect(startFeature?.get('labelText')).toBe('起 环堤路');
        expect(endFeature?.getId()).toBe('route-input-end');
        expect(endFeature?.get('labelText')).toBe('终 陇海四路');

        const waypoints = built.pointFeatures.filter((f) => f.get('overlayKind') === 'waypoint');
        expect(waypoints).toHaveLength(3);
        expect(waypoints.map((f) => f.get('labelText'))).toEqual([
            '途经 1 · 开封',
            '途经 2 · 中牟',
            '途经 3',
        ]);
        expect(waypoints.every((f) => f.getGeometry() instanceof Point)).toBe(true);
        expect(new Set(waypoints.map((f) => f.getId())).size).toBe(3);

        const avoidPolys = built.avoidFeatures.filter((f) => f.get('overlayKind') === 'avoid-polygon');
        expect(avoidPolys).toHaveLength(1);
        expect(avoidPolys[0].get('labelText')).toBe('避让区域 1');
        expect(avoidPolys[0].getGeometry() instanceof Polygon).toBe(true);
        const ring = (avoidPolys[0].getGeometry() as Polygon).getCoordinates()[0];
        expect(ring).toHaveLength(5);
        expect(ring[0]).toEqual(ring[4]);
    });

    it('避让草稿：1 点仅顶点、2 点连线+顶点、3+ 点闭合面+全部顶点', () => {
        const one = buildRouteInputOverlayFeatures({
            waypoints: [],
            avoidPolygons: [],
            avoidDraft: [[116.4, 39.92]],
        });
        expect(one.avoidFeatures).toHaveLength(0);
        expect(one.pointFeatures).toHaveLength(1);
        expect(one.pointFeatures[0].get('labelText')).toBe('1');

        const two = buildRouteInputOverlayFeatures({
            waypoints: [],
            avoidPolygons: [],
            avoidDraft: [
                [116.4, 39.92],
                [116.41, 39.92],
            ],
        });
        expect(two.avoidFeatures).toHaveLength(1);
        expect(two.avoidFeatures[0].getGeometry() instanceof LineString).toBe(true);
        expect(two.pointFeatures.map((f) => f.get('labelText'))).toEqual(['1', '2']);

        const three = buildRouteInputOverlayFeatures({
            waypoints: [],
            avoidPolygons: [],
            avoidDraft: [
                [116.4, 39.92],
                [116.41, 39.92],
                [116.41, 39.93],
            ],
        });
        expect(three.avoidFeatures).toHaveLength(1);
        expect(three.avoidFeatures[0].getGeometry() instanceof Polygon).toBe(true);
        expect(three.pointFeatures.map((f) => f.get('labelText'))).toEqual(['1', '2', '3']);
    });
});

describe('routeDocument：起终点、途经点与避让输入叠加层规则', () => {
    it('route-waypoint 规则优先命中 stopRole=waypoint 并使用琥珀色填充点', () => {
        const doc = createRouteStyleDocument();
        const wpStyle = resolvePresentation(doc, {
            properties: { routeRole: 'stop', stopRole: 'waypoint', labelText: '途经 1' },
        });
        const busStopStyle = resolvePresentation(doc, {
            properties: { routeRole: 'stop', stopRole: 'board', labelText: '站A' },
        });
        expect(wpStyle.symbol.fillColor).toBe('rgb(245, 158, 11)');
        expect(wpStyle.symbol.pointRadius).toBe(6);
        expect(wpStyle.symbol.strokeWidth).toBe(2);
        expect(busStopStyle.symbol.fillColor).toBe('rgb(255, 255, 255)');
        expect(busStopStyle.symbol.pointRadius).toBe(5);
    });

    it('起终点、避让区、避让草稿及顶点均由统一 StyleDocument 规则解析', () => {
        const doc = createRouteStyleDocument();
        const start = resolvePresentation(doc, { properties: { routeRole: 'start', labelText: '起 A' } });
        const end = resolvePresentation(doc, { properties: { routeRole: 'end', labelText: '终 B' } });
        const avoid = resolvePresentation(doc, { properties: { routeRole: 'avoid-polygon', labelText: '避让区域 1' } });
        const draft = resolvePresentation(doc, { properties: { routeRole: 'avoid-draft', labelText: '' } });
        const vertex = resolvePresentation(doc, { properties: { routeRole: 'avoid-draft-vertex', labelText: '1' } });
        const wp = resolvePresentation(doc, { properties: { routeRole: 'stop', stopRole: 'waypoint', labelText: '途经 1' } });
        expect(start.symbol.fillColor).toBe('rgb(16, 185, 129)');
        expect(start.symbol.pointRadius).toBe(7);
        expect(start.symbol.strokeWidth).toBe(2);
        expect(start.symbol.pointRadius).toBeGreaterThan(wp.symbol.pointRadius);
        expect(end.symbol.fillColor).toBe('rgb(239, 68, 68)');
        expect(end.symbol.pointRadius).toBe(7);
        expect(end.symbol.strokeWidth).toBe(2);
        expect(avoid.symbol.fillPattern).toBe('hatch');
        expect(avoid.symbol.lineDash).toBe('dash');
        expect(draft.symbol.lineDash).toBe('dot');
        expect(draft.label.enabled).toBe(false);
        expect(vertex.symbol.strokeColor).toBe('rgb(234, 88, 12)');
    });
});

describe('useMapEventHandlers：仅起终点写入 busPickSource', () => {
    it('waypoint 与 avoid-area 不覆盖、不污染 busPickSource；start/end 正常写入替换', async () => {
        const handlers = new Map<string, (evt: any) => any>();
        const features: any[] = [
            new Feature({ geometry: new Point([0, 0]), busPickType: 'start' }),
        ];
        const busPickSource = {
            getFeatures: () => [...features],
            removeFeature: (f: any) => {
                const idx = features.indexOf(f);
                if (idx >= 0) features.splice(idx, 1);
            },
            addFeature: (f: any) => features.push(f),
        };
        const map = {
            on: (type: string, fn: (evt: any) => any) => {
                handlers.set(type, fn);
                return { type, fn };
            },
            getViewport: () => ({ addEventListener: vi.fn(), removeEventListener: vi.fn() }),
            getView: () => ({
                on: vi.fn(() => ({})),
                getZoom: () => 10,
                getCenter: () => [12957000, 4852000],
            }),
        };
        const pendingBusPickRef: { value: any } = { value: null };

        const { bindMapEvents } = createMapEventHandlers({
            mapInstanceRef: { value: map },
            currentCoordinateRef: { value: '' },
            currentZoomRef: { value: 10 },
            emit: vi.fn(),
            pendingBusPickRef,
            busPickSource,
        });
        bindMapEvents();
        const onClick = handlers.get('singleclick')!;

        const wpResolve = vi.fn();
        pendingBusPickRef.value = { type: 'waypoint', resolve: wpResolve };
        await onClick({ coordinate: [12957000, 4852000] });
        expect(wpResolve).toHaveBeenCalledTimes(1);
        expect(features).toHaveLength(1);
        expect(features[0].get('busPickType')).toBe('start');

        const avoidResolve = vi.fn();
        pendingBusPickRef.value = { type: 'avoid-area', resolve: avoidResolve };
        await onClick({ coordinate: [12958000, 4853000] });
        expect(avoidResolve).toHaveBeenCalledTimes(1);
        expect(features).toHaveLength(1);
        expect(features[0].get('busPickType')).toBe('start');

        const endResolve = vi.fn();
        pendingBusPickRef.value = { type: 'end', resolve: endResolve };
        await onClick({ coordinate: [12959000, 4854000] });
        expect(endResolve).toHaveBeenCalledTimes(1);
        expect(features.map((f) => f.get('busPickType'))).toEqual(['start', 'end']);
    });
});

describe('Cesium createCesiumRouteFeature.syncRouteOverlays（统一符号系统）', () => {
    it('经 applyCesiumEntityPresentation 编译起终点、途经点、斜线避让区及派生描边，重同步与 reset() 零泄漏', () => {
        const dataSource = new C.CustomDataSource('test-overlays');
        const viewer = {
            isDestroyed: () => false,
            scene: { requestRender: vi.fn() },
            entities: dataSource.entities,
        };
        const feature = createCesiumRouteFeature({
            getCesium: () => C,
            getViewer: () => viewer,
            cesiumLayersStore: { purgeRecord: vi.fn() },
        });
        const now = C.JulianDate.now();

        feature.syncRouteOverlays(sampleState());
        const startEntity = dataSource.entities.getById('route-overlay-start');
        const endEntity = dataSource.entities.getById('route-overlay-end');
        const avoidEntity = dataSource.entities.getById('route-overlay-avoid-1');
        const avoidOutline = dataSource.entities.getById('route-overlay-avoid-1:portrayal:outline:0');

        expect(startEntity?.point?.pixelSize?.getValue(now)).toBe(14);
        expect(startEntity?.point?.outlineWidth?.getValue(now)).toBe(2);
        expect(startEntity?.point?.color?.getValue(now).toCssColorString()).toBe('rgb(16,185,129)');
        expect(startEntity?.label?.text?.getValue(now)).toBe('起 环堤路');

        expect(endEntity?.point?.pixelSize?.getValue(now)).toBe(14);
        expect(endEntity?.point?.outlineWidth?.getValue(now)).toBe(2);
        expect(endEntity?.point?.color?.getValue(now).toCssColorString()).toBe('rgb(239,68,68)');
        expect(endEntity?.label?.text?.getValue(now)).toBe('终 陇海四路');

        const waypoints = [1, 2, 3].map((idx) => dataSource.entities.getById(`route-overlay-waypoint-${idx}`));
        expect(waypoints.every((e) => e?.point?.color?.getValue(now).toCssColorString() === 'rgb(245,158,11)')).toBe(true);
        expect(waypoints.map((e) => e?.label?.text?.getValue(now))).toEqual([
            '途经 1 · 开封',
            '途经 2 · 中牟',
            '途经 3',
        ]);

        expect(avoidEntity?.polygon?.material).toBeInstanceOf(C.ImageMaterialProperty);
        expect(avoidEntity?.label?.text?.getValue(now)).toBe('避让区域 1');
        expect(avoidOutline?.polyline).toBeTruthy();

        // 重同步缩减为 1 个途经点：旧实体与所有派生描边全部清除
        feature.syncRouteOverlays({
            waypoints: [{ coord: [114.3, 34.79], index: 1, label: '途经 1' }],
            avoidPolygons: [],
            avoidDraft: [],
        });
        expect(dataSource.entities.values).toHaveLength(1);
        expect(dataSource.entities.getById('route-overlay-waypoint-1')).toBeTruthy();
        expect(dataSource.entities.getById('route-overlay-avoid-1:portrayal:outline:0')).toBeUndefined();

        feature.reset();
        expect(dataSource.entities.values).toHaveLength(0);
    });
});
