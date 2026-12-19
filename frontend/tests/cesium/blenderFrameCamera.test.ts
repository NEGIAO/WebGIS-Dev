/**
 * Blender 风格取景工具（V3.7.43 评审修复回归）
 *
 * - 全球范围矩形的包围球球心在地心，frameRectangle 必须回退矩形正俯视适配而不是静默无效；
 * - 纯模型实体（无面/线/点注记几何）不得用锚点包围球取景，返回 false 交回 viewer.flyTo；
 * - 向下挤出的面（extrudedHeight < height）按 min/max 绝对高度采样，不能把顶部算到地下。
 */
import { describe, expect, it, vi } from 'vitest';
import {
    computeEntitiesBoundingSphere,
    computeBlenderFrameRange,
    frameEntities,
    frameRectangle,
} from '../../src/domains/cesium/composables/camera/blenderFrameCamera';

function makeCesium() {
    class HeadingPitchRange {
        heading: number;
        pitch: number;
        range: number;
        constructor(heading: number, pitch: number, range: number) {
            this.heading = heading;
            this.pitch = pitch;
            this.range = range;
        }
    }
    return {
        HeadingPitchRange,
        Math: { toRadians: (d: number) => (d * Math.PI) / 180 },
        JulianDate: { now: () => 0 },
        Cartesian3: {
            fromRadians: (lon: number, lat: number, h: number) => ({ x: lon, y: lat, z: h }),
            fromDegrees: (lon: number, lat: number, h = 0) => ({ x: lon, y: lat, z: h }),
        },
        Cartographic: {
            fromCartesian: (p: any) => ({ longitude: p.x, latitude: p.y, height: p.z }),
        },
        BoundingSphere: {
            fromPoints: (points: any[]) => {
                const xs = points.map((p) => p.x);
                const ys = points.map((p) => p.y);
                const zs = points.map((p) => p.z);
                const minZ = Math.min(...zs);
                const maxZ = Math.max(...zs);
                const center = {
                    x: (Math.min(...xs) + Math.max(...xs)) / 2,
                    y: (Math.min(...ys) + Math.max(...ys)) / 2,
                    z: (minZ + maxZ) / 2,
                };
                const radius = Math.max(
                    1e-9,
                    Math.hypot(
                        Math.max(...xs) - Math.min(...xs),
                        Math.max(...ys) - Math.min(...ys),
                        maxZ - minZ,
                    ) / 2,
                );
                return { center, radius };
            },
            fromRectangle3D: vi.fn(),
        },
        Rectangle: { fromDegrees: (w: number, s: number, e: number, n: number) => ({ west: w, south: s, east: e, north: n }) },
    };
}

function makeViewer() {
    const camera: any = {
        heading: 0,
        pitch: -Math.PI / 2,
        frustum: { fovy: Math.PI / 3 },
        flyTo: vi.fn(),
        flyToBoundingSphere: vi.fn(),
    };
    return {
        camera,
        scene: { canvas: { clientWidth: 1536, clientHeight: 840 } },
        clock: { currentTime: 0 },
    };
}

describe('frameRectangle', () => {
    it('falls back to a rectangle destination fit for world-extent rectangles', () => {
        const Cesium: any = makeCesium();
        // Cesium 1.146：全球范围的包围球球心落在地心
        Cesium.BoundingSphere.fromRectangle3D.mockReturnValue({ center: { x: 0, y: 0, z: 0 }, radius: 6378137 });
        const viewer = makeViewer();
        const world = Cesium.Rectangle.fromDegrees(-180, -90, 180, 90);

        expect(frameRectangle(viewer, Cesium, world, { duration: 1.2 })).toBe(true);
        expect(viewer.camera.flyToBoundingSphere).not.toHaveBeenCalled();
        expect(viewer.camera.flyTo).toHaveBeenCalledWith({ destination: world, duration: 1.2 });
    });

    it('uses Blender framing for ordinary rectangles', () => {
        const Cesium: any = makeCesium();
        Cesium.BoundingSphere.fromRectangle3D.mockReturnValue({ center: { x: 1, y: 2, z: 3 }, radius: 600 });
        const viewer = makeViewer();
        const rect = Cesium.Rectangle.fromDegrees(114.3, 34.8, 114.31, 34.82);

        expect(frameRectangle(viewer, Cesium, rect)).toBe(true);
        expect(viewer.camera.flyToBoundingSphere).toHaveBeenCalledTimes(1);
        expect(viewer.camera.flyTo).not.toHaveBeenCalled();
    });

    it('falls back when fromRectangle3D throws', () => {
        const Cesium: any = makeCesium();
        Cesium.BoundingSphere.fromRectangle3D.mockImplementation(() => { throw new Error('degenerate'); });
        const viewer = makeViewer();
        const rect = { west: 0, south: 0, east: 1, north: 1 };
        expect(frameRectangle(viewer, Cesium, rect, { duration: 0.5 })).toBe(true);
        expect(viewer.camera.flyTo).toHaveBeenCalledWith({ destination: rect, duration: 0.5 });
    });
});

describe('frameEntities', () => {
    it('refuses to frame a model-only entity from its anchor point (caller falls back to viewer.flyTo)', () => {
        const Cesium: any = makeCesium();
        const viewer = makeViewer();
        const modelEntity = { id: 'm1', model: {}, position: { x: 114, y: 34, z: 0 } };

        expect(frameEntities(viewer, Cesium, [modelEntity])).toBe(false);
        expect(viewer.camera.flyToBoundingSphere).not.toHaveBeenCalled();
    });

    it('still frames billboard/point entities from their anchor', () => {
        const Cesium: any = makeCesium();
        const viewer = makeViewer();
        const pointEntity = { id: 'p1', billboard: {}, position: { x: 114, y: 34, z: 0 } };

        expect(frameEntities(viewer, Cesium, [pointEntity])).toBe(true);
        expect(viewer.camera.flyToBoundingSphere).toHaveBeenCalledTimes(1);
    });

    it('frames polygons and polylines', () => {
        const Cesium: any = makeCesium();
        const viewer = makeViewer();
        const polygonEntity = {
            id: 'poly',
            polygon: { hierarchy: { positions: [{ x: 1, y: 1, z: 0 }, { x: 1.001, y: 1.001, z: 0 }] } },
        };
        expect(frameEntities(viewer, Cesium, [polygonEntity])).toBe(true);
    });

    it('samples downward extrusions between the two absolute heights (extrudedHeight < height)', () => {
        const Cesium: any = makeCesium();
        const viewer = makeViewer();
        const entity = {
            id: 'down',
            polygon: {
                height: 100,
                extrudedHeight: 0,
                hierarchy: { positions: [{ x: 1, y: 1, z: 0 }, { x: 1.001, y: 1, z: 0 }] },
            },
        };
        const computed = computeEntitiesBoundingSphere(Cesium, viewer, [entity])!;
        expect(computed.has3D).toBe(true);
        expect(computed.hasGeometry).toBe(true);
        // 体积跨越 0..100 米：球心在 50 米，而不是旧实现按 (0-100) 算出的 -50 米
        expect(computed.sphere.center.z).toBeCloseTo(50, 6);
        expect(computed.sphere.radius).toBeGreaterThanOrEqual(50);
    });

    it('samples upward extrusions between the two absolute heights (height < extrudedHeight)', () => {
        const Cesium: any = makeCesium();
        const viewer = makeViewer();
        const entity = {
            id: 'up',
            polygon: {
                height: 10,
                extrudedHeight: 40,
                hierarchy: { positions: [{ x: 1, y: 1, z: 0 }] },
            },
        };
        const computed = computeEntitiesBoundingSphere(Cesium, viewer, [entity])!;
        expect(computed.sphere.center.z).toBeCloseTo(25, 6);
    });

    it('ignores portrayal-derived entities', () => {
        const Cesium: any = makeCesium();
        const viewer = makeViewer();
        const derived = { id: 'feat:portrayal:outline', polygon: { hierarchy: { positions: [{ x: 1, y: 1, z: 0 }] } } };
        expect(computeEntitiesBoundingSphere(Cesium, viewer, [derived])).toBeNull();
    });
});

describe('computeBlenderFrameRange', () => {
    it('keeps a minimum distance for degenerate radii', () => {
        const Cesium: any = makeCesium();
        const viewer = makeViewer();
        const range = computeBlenderFrameRange(viewer, Cesium, 0, { minRadius: 50 });
        expect(range).toBeGreaterThan(50);
    });
});
