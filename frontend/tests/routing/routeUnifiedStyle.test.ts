import { afterEach, describe, expect, it } from 'vitest';
import * as C from '../../node_modules/cesium/Source/Cesium.js';
import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import {
    createStyleDocument,
    findPresentationTarget,
    getLabelText,
    getPresentation,
    isSafeIconUrl,
    mergeRouteStyleDocumentForPlan,
    registerPresentationPort,
    resolvePresentation,
    unregisterPresentationPort,
    updatePresentation,
    createRouteStyleDocument,
} from '../../src/domains/common/portrayal';
import { olColorWithOpacity } from '../../src/domains/ol/services/portrayal/olPresentationCompiler';
import { createManagedLayerStyleFeature } from '../../src/domains/ol/layer/style/useManagedLayerStyle';
import { bindOlPresentation } from '../../src/domains/ol/services/portrayal/olPresentationBinding';
import {
    applyCesiumEntityPresentation,
    cesiumEntityCapabilities,
    disposeCesiumEntityPresentation,
} from '../../src/domains/cesium/services/portrayal/cesiumEntityCompiler';
import { buildRoutePlanRenderData } from '../../src/domains/ol/routing/utils/routePlanFeatures';
import { buildCesiumRouteEntitySpecs } from '../../src/domains/cesium/composables/draw/cesiumRoutePlan';
import type { RoutePlan } from '../../src/domains/ol/routing/model/routePlan';
import type { TargetRef } from '../../src/domains/common/portrayal';

const registeredTargets: TargetRef[] = [];
const cesiumCollections: any[] = [];

afterEach(() => {
    for (const target of registeredTargets.splice(0)) unregisterPresentationPort(target);
    for (const collection of cesiumCollections.splice(0)) {
        disposeCesiumEntityPresentation(collection as any);
        collection.removeAll();
    }
});

function transitPlanFixture(): RoutePlan {
    return {
        id: 'p-transit',
        mode: 'transit',
        provider: 'amap',
        distance: 8500,
        duration: 1200,
        summary: '地铁1号线 → 公交2路',
        cost: 4,
        tolls: null,
        trafficLights: null,
        taxiCost: null,
        legs: [
            {
                index: 0,
                kind: 'walk',
                name: '步行',
                lineName: '',
                distance: 500,
                duration: 400,
                coords: [[116.0, 33.0], [116.01, 33.01]],
                from: null,
                to: null,
                stops: [],
                approximate: false,
            },
            {
                index: 1,
                kind: 'subway',
                name: '地铁1号线',
                lineName: '地铁1号线',
                displayLabel: '地铁1号线 · 约15分钟',
                distance: 7000,
                duration: 900,
                coords: [[116.01, 33.01], [116.06, 33.04], [116.1, 33.05]],
                from: { name: '起点站', coord: [116.01, 33.01] },
                to: { name: '换乘站', coord: [116.1, 33.05] },
                stops: [
                    { name: '起点站', coord: [116.01, 33.01] },
                    { name: '中间站', coord: [116.06, 33.04] },
                    { name: '换乘站', coord: [116.1, 33.05] },
                ],
                approximate: false,
            },
            {
                index: 2,
                kind: 'bus',
                name: '2路',
                lineName: '2路',
                displayLabel: '2路',
                distance: 1000,
                duration: 200,
                coords: [[116.1, 33.05], [116.12, 33.06]],
                from: { name: '换乘站', coord: [116.1, 33.05] },
                to: { name: '终点站', coord: [116.12, 33.06] },
                stops: [
                    { name: '换乘站', coord: [116.1, 33.05] },
                    { name: '终点站', coord: [116.12, 33.06] },
                ],
                approximate: false,
            },
        ],
        steps: [
            { index: 0, legIndex: 1, kind: 'subway', instruction: '乘地铁', road: '', action: '', distance: 7000, duration: 900, coords: [[116.01, 33.01], [116.1, 33.05]], lineName: '地铁1号线', fromName: '起点站', toName: '换乘站', stopCount: 1, approximate: false },
        ],
        traffic: [],
        coords: [[116.0, 33.0], [116.12, 33.06]],
        start: { name: '宿州东站', coord: [116.0, 33.0] },
        end: { name: '市中心', coord: [116.12, 33.06] },
    };
}

describe('路线结果图层纳入统一符号系统', () => {
    it('默认路线 StyleDocument 通过协议校验，符号与标注由各规则独立解析', () => {
        const doc = createStyleDocument(createRouteStyleDocument());
        expect(doc.sourcePolicy).toBe('replace');
        expect(doc.renderer.type).toBe('rules');
        expect(doc.symbolOverrides).toEqual({});

        const leg = resolvePresentation(doc, { properties: { routeRole: 'leg', legKind: 'subway' } });
        expect(leg.symbol.casingWidth).toBeGreaterThan(0);
        expect(leg.label.enabled).toBe(true);
        expect(getLabelText(leg.label, { labelText: '地铁1号线' })).toBe('地铁1号线');

        const arrowDrive = resolvePresentation(doc, {
            featureId: 'route-arrow-0-0',
            properties: { routeRole: 'arrow', legKind: 'drive', labelText: '' },
        });
        const arrowRide = resolvePresentation(doc, {
            featureId: 'route-arrow-0-1',
            properties: { routeRole: 'arrow', legKind: 'ride', labelText: '' },
        });
        const arrowWalk = resolvePresentation(doc, {
            featureId: 'route-arrow-0-2',
            properties: { routeRole: 'arrow', legKind: 'walk', labelText: '' },
        });
        for (const arrow of [arrowDrive, arrowRide, arrowWalk]) {
            expect(arrow.symbol.iconUrl.length).toBeGreaterThan(0);
            expect(isSafeIconUrl(arrow.symbol.iconUrl)).toBe(true);
            expect(arrow.symbol.iconSize).toBeGreaterThanOrEqual(20);
            expect(arrow.label.enabled).toBe(false);
        }
        expect(new Set([arrowDrive.symbol.iconUrl, arrowRide.symbol.iconUrl, arrowWalk.symbol.iconUrl]).size).toBe(3);
    });

    it('OpenLayers 统一管线：业务要素无独立 Style，TOC 编辑颜色/切换渲染器/开关标注均生效，重绘保留定制', async () => {
        const data = buildRoutePlanRenderData(transitPlanFixture(), { resolution: 800 });
        const source = new VectorSource({ features: data.features });
        const layer = new VectorLayer({ source });
        const labelLayer = new VectorLayer({ source });
        const { applyManagedLayerStyle } = createManagedLayerStyleFeature();
        const doc = createRouteStyleDocument({ arrowRotations: data.arrowRotations });
        const record: any = {
            id: 'route-unified-test-ol',
            name: '公交路线 · 高德',
            type: 'route',
            sourceType: 'search',
            visible: true,
            layer,
            labelLayer,
            features: source.getFeatures().map((f) => ({ properties: f.getProperties() })),
            featureCount: source.getFeatures().length,
            presentation: doc,
            styleConfig: { presentation: doc },
            metadata: { category: 'route', labelField: 'labelText' },
            originalFeatureStyles: new WeakMap(),
        };
        applyManagedLayerStyle(record);
        bindOlPresentation(record, () => true, applyManagedLayerStyle, () => {});
        const target = findPresentationTarget(record.id, 'openlayers');
        expect(target).toBeTruthy();
        registeredTargets.push(target!);

        // 几何层只画符号，标注层只画文字；步行灰色虚线、地铁路线紫实线
        const legStyles = layer.getStyleFunction()!(data.features[1], 1) as any[];
        const strokeColor = legStyles.at(-1)?.getStroke()?.getColor();
        expect(String(strokeColor)).toBe(olColorWithOpacity('rgb(139, 92, 246)', 0.96));

        // 起终点与站点有文字，箭头无文字
        const startFeature = data.features.find((f) => f.get('routeRole') === 'start')!;
        const labelStyles = labelLayer.getStyleFunction()!(startFeature, 1) as any;
        const labelStyle = Array.isArray(labelStyles) ? labelStyles[0] : labelStyles;
        expect(labelStyle?.getText()?.getText()).toBe('起 宿州东站');
        const arrowFeature = data.features.find((f) => f.get('routeRole') === 'arrow');
        if (arrowFeature) {
            const arrowLabel = labelLayer.getStyleFunction()!(arrowFeature, 1);
            expect(!arrowLabel || (Array.isArray(arrowLabel) && !arrowLabel.length)).toBe(true);
        }

        // 1. TOC 符号覆盖：改全局描边色后走 PresentationService 提交，编译结果随之改变
        const pinkPatch = await updatePresentation({
            target: target!,
            patch: { symbolOverrides: { strokeColor: 'rgb(219, 39, 119)' } },
        });
        expect(pinkPatch.success).toBe(true);
        const recolored = layer.getStyleFunction()!(data.features[1], 1) as any[];
        expect(String(recolored.at(-1)?.getStroke()?.getColor())).toBe(
            olColorWithOpacity('rgb(219, 39, 119)', 0.96),
        );

        // 2. TOC 切换渲染方式（规则 → 单一符号）成功应用
        const switchToSingle = await updatePresentation({ target: target!, patch: { renderer: { type: 'single' } } });
        expect(switchToSingle.success).toBe(true);
        expect(getPresentation(target!)?.document.renderer.type).toBe('single');

        // 3. TOC 标注开关关闭/打开均生效
        const labelOff = await updatePresentation({ target: target!, patch: { label: { enabled: false } } });
        expect(labelOff.success).toBe(true);
        expect(labelLayer.getVisible()).toBe(false);
        const labelOn = await updatePresentation({ target: target!, patch: { label: { enabled: true, field: 'labelText' } } });
        expect(labelOn.success).toBe(true);
        expect(labelLayer.getVisible()).toBe(true);

        // 4. 重绘新方案：保留用户已提交的 pink 覆盖与 label 定制，仅替换箭头角度覆盖
        const committed = getPresentation(target!)!.document;
        const merged = mergeRouteStyleDocumentForPlan(committed, { 'route-arrow-new-1': 45 });
        expect(merged.symbolOverrides.strokeColor).toBe('rgb(219, 39, 119)');
        expect(Object.keys(merged.featureOverrides).every((k) => k === 'route-arrow-new-1')).toBe(true);
    });

    it('Cesium 统一编译器：同一 StyleDocument 不触发 unsupported 能力拒绝，支持编辑与切换', async () => {
        const plan = transitPlanFixture();
        plan.legs.push({
            index: 3, kind: 'drive', name: '驾车段', lineName: '', distance: 2000, duration: 200,
            coords: [[116.12, 33.06], [116.18, 33.1]], from: null, to: null, stops: [], approximate: false,
        });
        const built = buildCesiumRouteEntitySpecs(plan);
        const dataSource = new C.CustomDataSource('route-test');
        const collection = dataSource.entities;
        cesiumCollections.push(collection);
        const scope = {};
        const time = C.JulianDate.fromIso8601('2026-12-26T00:00:00Z');

        for (const spec of built.items) {
            const props = new C.PropertyBag({ ...spec.properties });
            if (spec.kind === 'line') {
                collection.add({
                    id: spec.id,
                    polyline: {
                        positions: spec.coords.map(([lon, lat]) => C.Cartesian3.fromDegrees(lon, lat)),
                        width: 5,
                        clampToGround: true,
                        zIndex: spec.zIndex ?? 0,
                    },
                    properties: props,
                });
            } else {
                collection.add({
                    id: spec.id,
                    position: C.Cartesian3.fromDegrees(spec.coords[0][0], spec.coords[0][1]),
                    point: { pixelSize: 12 },
                    properties: props,
                });
            }
        }

        const routeEntities = [...collection.values].filter((entity) =>
            built.items.some((item) => item.id === entity.id),
        );
        let currentDoc = createRouteStyleDocument({ arrowRotations: built.arrowRotations });
        const portTarget: TargetRef = { sceneId: 'cesium-main', engine: 'cesium', layerId: 'route-cesium-unified-test' };
        const port = {
            target: portTarget,
            capabilities: cesiumEntityCapabilities(built.items.flatMap((item) => Object.keys(item.properties))),
            exists: () => true,
            isReady: () => true,
            hasFeature: (featureId: string) => routeEntities.some((entity) => entity.id === featureId),
            read: () => currentDoc,
            apply: (nextDoc: any) => {
                const result = applyCesiumEntityPresentation(C as any, collection as any, nextDoc, {
                    entities: routeEntities as any,
                    scope,
                    time,
                    layerName: '公交路线',
                    omitDisabledLabels: true,
                });
                currentDoc = nextDoc;
                return result.applied || result.applied === false;
            },
            getDiagnostics: () => [],
            setFeatureState: () => {},
        } as any;
        unregisterPresentationPort(portTarget);
        registeredTargets.push(portTarget);
        registerPresentationPort(port);

        const appliedFirst = await updatePresentation({ target: portTarget, patch: {} });
        expect(appliedFirst.success).toBe(true);
        expect(appliedFirst.code).toBe('OK');

        // 主线线宽与外衬、箭头 billboard 朝向（rotation 为负弧度，朝起点→终点切向）
        const driveOrSubway = routeEntities.find((entity) => entity.id === 'route-leg-1')!;
        expect(driveOrSubway.polyline?.width?.getValue(time)).toBe(8);
        const arrowEntity = routeEntities.find((entity) => entity.id.startsWith('route-arrow-'));
        expect(arrowEntity).toBeTruthy();
        expect(arrowEntity!.billboard).toBeTruthy();
        const resolvedDriveArrow = resolvePresentation(currentDoc, {
            featureId: arrowEntity!.id,
            properties: { routeRole: 'arrow', legKind: 'drive', labelText: '' },
        });
        const billboardImg = String(arrowEntity!.billboard!.image?.getValue(time) || '');
        expect(billboardImg.length).toBeGreaterThan(0);
        expect(isSafeIconUrl(billboardImg)).toBe(true);
        expect(billboardImg).toBe(resolvedDriveArrow.symbol.iconUrl);
        expect(arrowEntity!.billboard!.color?.getValue(time).equals(C.Color.WHITE)).toBe(true);
        const expectedDeg = built.arrowRotations[arrowEntity!.id];
        expect(Number(arrowEntity!.billboard!.rotation?.getValue(time))).toBeCloseTo(-C.Math.toRadians(expectedDeg), 6);

        // 用户在 TOC 修改线宽 / 切换渲染器 / 开关标注在 Cesium 端同样不被 CAPABILITY_UNSUPPORTED 拒绝
        const editStroke = await updatePresentation({
            target: portTarget,
            patch: { symbolOverrides: { strokeWidth: 11 } },
        });
        expect(editStroke.success).toBe(true);
        expect(driveOrSubway.polyline?.width?.getValue(time)).toBe(11);

        const switchRenderer = await updatePresentation({
            target: portTarget,
            patch: { renderer: { type: 'unique', field: 'legKind', values: [{ value: 'subway', symbol: { strokeColor: 'rgb(255, 0, 0)' } }] } },
        });
        expect(switchRenderer.success).toBe(true);

        const labelOff = await updatePresentation({ target: portTarget, patch: { label: { enabled: false } } });
        expect(labelOff.success).toBe(true);
        expect(labelOff.diagnostics.some((d) => d.support === 'unsupported')).toBe(false);
    });
});
