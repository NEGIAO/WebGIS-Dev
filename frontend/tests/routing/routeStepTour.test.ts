import { afterEach, describe, expect, it, vi } from 'vitest';
import Icon from 'ol/style/Icon';
import * as C from '../../node_modules/cesium/Source/Cesium.js';

import {
    getRouteTourIcon,
    isSafeIconUrl,
} from '../../src/domains/common/portrayal';
import {
    computeStepTimings,
    useRouteStepTour,
} from '../../src/domains/ol/routing/composables/useRouteStepTour';
import {
    createRouteStepInteraction,
    interpolateProjectedPolyline,
    interpolateProjectedPolylineWithHeading,
} from '../../src/domains/ol/routing/renderers/useRouteStepInteraction';
import {
    computeCesiumTourProgress,
    computeCesiumTourTiming,
    easeInOutSine,
    interpolateCesiumStepCoord,
} from '../../src/domains/cesium/composables/draw/cesiumRoutePlan';
import { createCesiumRouteFeature } from '../../src/domains/cesium/composables/draw/useCesiumRouteRendering';
import type { RoutePlan, RouteStep } from '../../src/domains/ol/routing/model/routePlan';

function makeStep(index: number, distance: number, withGeom = true): RouteStep {
    return {
        index,
        legIndex: 0,
        kind: 'drive',
        instruction: `步骤 ${index + 1}`,
        road: `路 ${index + 1}`,
        action: '直行',
        distance,
        duration: 60,
        coords: withGeom
            ? [
                  [116.39 + index * 0.01, 39.9],
                  [116.4 + index * 0.01, 39.9],
              ]
            : [],
        lineName: '',
        fromName: '',
        toName: '',
        stopCount: 0,
        approximate: false,
    };
}

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('computeStepTimings & interpolateProjectedPolyline', () => {
    it('按距离和倍速自适应计算飞行与停留时长，且 dwellMs >= flyDurationMs + 450', () => {
        for (const speed of [0.75, 1, 1.5, 2]) {
            const shortT = computeStepTimings(200, speed);
            const midT = computeStepTimings(1500, speed);
            const longT = computeStepTimings(8000, speed);
            expect(shortT.dwellMs).toBeGreaterThanOrEqual(shortT.flyDurationMs + 450);
            expect(midT.dwellMs).toBeGreaterThanOrEqual(midT.flyDurationMs + 450);
            expect(longT.dwellMs).toBeGreaterThanOrEqual(longT.flyDurationMs + 450);
            expect(longT.dwellMs).toBeGreaterThanOrEqual(shortT.dwellMs);
        }
        expect(computeStepTimings(1000, 2).flyDurationMs).toBeLessThan(
            computeStepTimings(1000, 0.75).flyDurationMs,
        );
    });

    it('按累计弧长比例插值投影折线', () => {
        const line = [
            [0, 0],
            [100, 0],
            [100, 300],
        ]; // 总长 400
        expect(interpolateProjectedPolyline(line, 0)).toEqual([0, 0]);
        expect(interpolateProjectedPolyline(line, 0.25)).toEqual([100, 0]);
        expect(interpolateProjectedPolyline(line, 0.5)).toEqual([100, 100]);
        expect(interpolateProjectedPolyline(line, 1)).toEqual([100, 300]);
        expect(interpolateProjectedPolyline(line, -0.5)).toEqual([0, 0]);
        expect(interpolateProjectedPolyline(line, 1.5)).toEqual([100, 300]);
    });

    it('getRouteTourIcon 与航向角插值正确区分各交通模式并跳过零长度段', () => {
        for (const kind of ['drive', 'bus', 'subway', 'railway', 'ride', 'walk']) {
            const spec = getRouteTourIcon(kind);
            expect(spec.iconUrl.length).toBeGreaterThan(0);
            expect(isSafeIconUrl(spec.iconUrl)).toBe(true);
            expect(spec.rotateWithHeading).toBe(kind !== 'walk');
        }
        expect(getRouteTourIcon('bus').iconUrl).toBe(getRouteTourIcon('subway').iconUrl);
        expect(getRouteTourIcon('drive').iconUrl).not.toBe(getRouteTourIcon('ride').iconUrl);

        expect(interpolateProjectedPolylineWithHeading([[0, 0], [0, 100]], 0.5).angleDeg).toBeCloseTo(0, 3);
        expect(interpolateProjectedPolylineWithHeading([[0, 0], [100, 0]], 0.5).angleDeg).toBeCloseTo(90, 3);
        expect(interpolateProjectedPolylineWithHeading([[0, 100], [0, 0]], 0.5).angleDeg).toBeCloseTo(180, 3);
        expect(interpolateProjectedPolylineWithHeading([[100, 0], [0, 0]], 0.5).angleDeg).toBeCloseTo(-90, 3);
        expect(
            interpolateProjectedPolylineWithHeading([[0, 0], [0, 0], [100, 0]], 0).angleDeg,
        ).toBeCloseTo(90, 3);

        expect(interpolateCesiumStepCoord([[116.3, 39.9], [116.3, 40.0]], 0.5).headingDeg).toBeCloseTo(0, 2);
        expect(interpolateCesiumStepCoord([[116.3, 39.9], [116.4, 39.9]], 0.5).headingDeg).toBeCloseTo(90, 1);
        expect(interpolateCesiumStepCoord([[116.3, 40.0], [116.3, 39.9]], 0.5).headingDeg).toBeCloseTo(180, 2);
        expect(interpolateCesiumStepCoord([[116.4, 39.9], [116.3, 39.9]], 0.5).headingDeg).toBeCloseTo(-90, 1);
    });

    it('easeInOutSine、computeCesiumTourTiming 与 computeCesiumTourProgress 符合缓动区间', () => {
        expect(easeInOutSine(-0.5)).toBe(0);
        expect(easeInOutSine(0)).toBe(0);
        expect(easeInOutSine(0.5)).toBeCloseTo(0.5, 6);
        expect(easeInOutSine(1)).toBe(1);
        expect(easeInOutSine(2)).toBe(1);
        expect(easeInOutSine(0.25)).toBeLessThan(0.25);
        expect(easeInOutSine(0.75)).toBeGreaterThan(0.75);

        const timing = computeCesiumTourTiming(600, 1800);
        expect(timing.leadInMs).toBeGreaterThanOrEqual(60);
        expect(timing.moveDurationMs).toBeGreaterThanOrEqual(450);
        expect(computeCesiumTourProgress(0, timing)).toEqual({ raw: 0, eased: 0, done: false });
        const mid = computeCesiumTourProgress(timing.leadInMs + timing.moveDurationMs / 2, timing);
        expect(mid.raw).toBeCloseTo(0.5, 6);
        expect(mid.eased).toBeCloseTo(0.5, 6);
        expect(mid.done).toBe(false);
        expect(computeCesiumTourProgress(timing.leadInMs + timing.moveDurationMs + 50, timing)).toEqual({
            raw: 1,
            eased: 1,
            done: true,
        });
    });
});

describe('useRouteStepTour 状态机', () => {
    it('顺序自动播放全部步骤（含无几何步骤不中断）并触发 onComplete', async () => {
        vi.useFakeTimers();
        const steps = [makeStep(0, 300), makeStep(1, 400, false), makeStep(2, 600)];
        const entered: Array<{ index: number; isTour: boolean; hasGeometry: boolean }> = [];
        const onComplete = vi.fn();

        const tour = useRouteStepTour({
            getSteps: () => steps,
            onEnterStep: (stepIndex, ctx) => {
                entered.push({
                    index: stepIndex,
                    isTour: ctx.isTour,
                    hasGeometry: ctx.hasGeometry,
                });
            },
            onComplete,
        });

        tour.startOrResume();
        await Promise.resolve();
        expect(tour.isPlaying.value).toBe(true);
        expect(entered).toEqual([{ index: 0, isTour: true, hasGeometry: true }]);

        await vi.advanceTimersByTimeAsync(computeStepTimings(300, 1).dwellMs);
        expect(entered).toHaveLength(2);
        expect(entered[1]).toEqual({ index: 1, isTour: true, hasGeometry: false });

        await vi.advanceTimersByTimeAsync(computeStepTimings(400, 1).dwellMs);
        expect(entered).toHaveLength(3);
        expect(entered[2]).toEqual({ index: 2, isTour: true, hasGeometry: true });

        await vi.advanceTimersByTimeAsync(computeStepTimings(600, 1).dwellMs);
        expect(tour.isCompleted.value).toBe(true);
        expect(tour.progressPercent.value).toBe(100);
        expect(onComplete).toHaveBeenCalledTimes(1);
    });

    it('支持暂停/继续、上下步跳转、倍速循环、停止与销毁清理', async () => {
        vi.useFakeTimers();
        const steps = [makeStep(0, 300), makeStep(1, 300), makeStep(2, 300)];
        const onPause = vi.fn();
        const onStop = vi.fn();
        const onEnterStep = vi.fn();

        const tour = useRouteStepTour({
            getSteps: () => steps,
            onEnterStep,
            onPause,
            onStop,
        });

        tour.startOrResume();
        await Promise.resolve();
        expect(tour.currentIndex.value).toBe(0);

        tour.pause();
        expect(tour.isPaused.value).toBe(true);
        expect(onPause).toHaveBeenCalledWith(0);

        await vi.advanceTimersByTimeAsync(10000);
        expect(onEnterStep).toHaveBeenCalledTimes(1);

        // 继续播放从步骤 1 开始
        tour.startOrResume();
        await Promise.resolve();
        expect(tour.currentIndex.value).toBe(1);

        // 倍速循环 1 -> 1.5 -> 2 -> 0.75 -> 1
        expect(tour.speed.value).toBe(1);
        tour.cycleSpeed();
        expect(tour.speed.value).toBe(1.5);
        tour.cycleSpeed();
        expect(tour.speed.value).toBe(2);
        tour.cycleSpeed();
        expect(tour.speed.value).toBe(0.75);
        tour.cycleSpeed();
        expect(tour.speed.value).toBe(1);

        // 手动跳到上一步 / 下一步 / 指定步会自动暂停
        tour.stepPrev();
        await Promise.resolve();
        expect(tour.isPaused.value).toBe(true);
        expect(tour.currentIndex.value).toBe(0);

        tour.stepNext();
        await Promise.resolve();
        expect(tour.currentIndex.value).toBe(1);

        await tour.jumpTo(2);
        expect(tour.currentIndex.value).toBe(2);

        tour.stop();
        expect(tour.status.value).toBe('idle');
        expect(tour.currentIndex.value).toBe(-1);
        expect(onStop).toHaveBeenCalledTimes(1);

        // dispose 清理挂起定时器不再触发后续回调
        onEnterStep.mockClear();
        tour.startOrResume();
        await Promise.resolve();
        tour.dispose();
        await vi.advanceTimersByTimeAsync(10000);
        expect(onEnterStep).toHaveBeenCalledTimes(1);
    });
});

describe('2D OL 与 3D Cesium zoomToRouteStep 演示模式选项', () => {
    it('OL：tour 取消上段动画、传平滑视野参数，pauseCursor 停动画，clear 清空高亮与光标', async () => {
        const cancelAnimations = vi.fn();
        const fitExtentToCoverage = vi.fn();
        const addedLayers: any[] = [];
        const cancelRaf = vi.fn();
        let nextRafId = 1;
        vi.stubGlobal('requestAnimationFrame', vi.fn(() => nextRafId++));
        vi.stubGlobal('cancelAnimationFrame', cancelRaf);
        vi.stubGlobal(
            'Image',
            class MockImage {
                src = '';
                crossOrigin: string | null = null;
                width = 48;
                height = 48;
                naturalWidth = 48;
                naturalHeight = 48;
                complete = false;
                addEventListener() {}
                removeEventListener() {}
            },
        );

        const interaction = createRouteStepInteraction({
            mapInstanceRef: {
                value: {
                    getLayers: () => ({ getArray: () => addedLayers }),
                    addLayer: (layer: any) => addedLayers.push(layer),
                    getView: () => ({ cancelAnimations }),
                },
            },
            routeSource: null,
            getRouteLayer: () => null,
            ensureRouteBuilderApi: async () => ({ fitExtentToCoverage }),
        });
        interaction.setStepGeometries([
            {
                index: 0,
                coords: [
                    [12957000, 4852000],
                    [12958000, 4852500],
                ],
            },
        ]);

        await interaction.zoomToRouteStep(0, {
            tour: true,
            legKind: 'bus',
            duration: 600,
            dwellMs: 1800,
        });
        expect(cancelAnimations).toHaveBeenCalledTimes(1);
        expect(fitExtentToCoverage).toHaveBeenCalledTimes(1);
        expect(fitExtentToCoverage.mock.calls[0][2]).toMatchObject({
            duration: 600,
            targetCoverage: 0.72,
            maxZoom: 17.5,
        });

        const layer = addedLayers[0];
        const cursorFeat = layer
            .getSource()
            .getFeatures()
            .find((f: any) => f.get('hlKind') === 'cursor');
        expect(cursorFeat).toBeTruthy();
        const compiledStyles = layer.getStyleFunction()(cursorFeat, 1);
        const iconStyle = compiledStyles.find((s: any) => s.getImage?.() instanceof Icon);
        expect(iconStyle).toBeTruthy();
        expect(iconStyle.getImage().getSrc()).toBe(getRouteTourIcon('bus').iconUrl);

        await interaction.zoomToRouteStep(-1, { pauseCursor: true });
        expect(cancelRaf).toHaveBeenCalled();

        await interaction.zoomToRouteStep(-1, { clear: true });
        expect(layer.getVisible()).toBe(false);
    });

    it('Cesium：tour 模式使用动态 CallbackPositionProperty/CallbackProperty 沿线平滑移动、暂停冻结并支持 clear 清理', async () => {
        let nowVal = 1000;
        const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowVal);
        const postRenderListeners = new Set<() => void>();
        const dataSource = new C.CustomDataSource('test-tour');
        const viewer = {
            isDestroyed: () => false,
            scene: {
                requestRender: vi.fn(),
                requestRenderMode: false,
                postRender: {
                    addEventListener: (fn: () => void) => {
                        postRenderListeners.add(fn);
                        return () => postRenderListeners.delete(fn);
                    },
                },
            },
            camera: { heading: 0, flyToBoundingSphere: vi.fn(), flyTo: vi.fn() },
            entities: dataSource.entities,
        };
        const feature = createCesiumRouteFeature({
            getCesium: () => C,
            getViewer: () => viewer,
            cesiumLayersStore: {
                registerDrawing: vi.fn(),
                setPresentation: vi.fn(),
                getRecord: () => undefined,
                purgeRecord: vi.fn(),
            },
        });
        const plan: RoutePlan = {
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
            steps: [makeStep(0, 1000)],
            traffic: [],
            coords: [
                [116.39, 39.9],
                [116.4, 39.91],
            ],
            start: { name: '起', coord: [116.39, 39.9] },
            end: { name: '终', coord: [116.4, 39.91] },
        };
        await feature.drawRoutePlan(plan);
        const baseCount = dataSource.entities.values.length;

        const timing = computeCesiumTourTiming(600, 1800);
        feature.zoomToRouteStep(0, { tour: true, legKind: 'drive', duration: 600, dwellMs: 1800 });
        expect(dataSource.entities.values.length).toBe(baseCount + 2); // 高亮折线 + SVG 广告牌光标
        const cursor = dataSource.entities.getById('route-step-tour-cursor');
        const now = C.JulianDate.now();
        expect(cursor?.point).toBeUndefined();
        expect(cursor?.billboard?.image?.getValue(now)).toBe(getRouteTourIcon('drive').iconUrl);
        expect(cursor?.billboard?.color?.getValue(now).equals(C.Color.WHITE)).toBe(true);
        expect(cursor?.position?.isConstant).toBe(false);
        expect(cursor?.billboard?.rotation?.isConstant).toBe(false);
        expect(postRenderListeners.size).toBe(1);

        const toLng = (pos: any) => C.Math.toDegrees(C.Cartographic.fromCartesian(pos).longitude);
        const scratch = new C.Cartesian3();
        // 复现 BillboardVisualizer.update 传入预分配 scratch Cartesian3 的调用模式
        const startPos = cursor!.position!.getValue(now, scratch);
        expect(startPos).toBe(scratch);
        expect(C.Property.getValueOrUndefined(cursor!.position, now, scratch)).toBe(scratch);
        const startLng = toLng(startPos);
        expect(startLng).toBeCloseTo(116.39, 4);

        // 推进到移动中段：坐标平滑推进至中点附近
        nowVal = 1000 + timing.leadInMs + timing.moveDurationMs / 2;
        const midPos = cursor!.position!.getValue(now, scratch);
        expect(midPos).toBe(scratch);
        const midLng = toLng(midPos);
        expect(midLng).toBeCloseTo(116.395, 4);

        // 暂停后即使时间继续推进也冻结在当前位置并释放 postRender
        feature.zoomToRouteStep(-1, { pauseCursor: true });
        expect(postRenderListeners.size).toBe(0);
        nowVal = 1000 + timing.leadInMs + timing.moveDurationMs + 500;
        const pausedPos = cursor!.position!.getValue(now, scratch);
        expect(pausedPos).toBe(scratch);
        expect(toLng(pausedPos)).toBeCloseTo(midLng, 4);
        // 不传 result 参数时仍返回有效的 Cartesian3 实例
        expect(toLng(cursor!.position!.getValue(now))).toBeCloseTo(midLng, 4);

        feature.zoomToRouteStep(-1, { clear: true });
        expect(dataSource.entities.values.length).toBe(baseCount);
        expect(dataSource.entities.getById('route-step-tour-cursor')).toBeUndefined();
        perfSpy.mockRestore();
    });
});
