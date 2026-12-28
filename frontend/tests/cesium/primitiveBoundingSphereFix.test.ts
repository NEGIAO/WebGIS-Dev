import { describe, expect, it, vi } from 'vitest';
import { installPrimitiveBoundingSphereFix } from '../../src/domains/cesium/composables/core/primitiveBoundingSphereFix';

class MockCartesian3 {
    constructor(public x = 0, public y = 0, public z = 0) {}
    static add(a: MockCartesian3, b: MockCartesian3, result = new MockCartesian3()) {
        result.x = a.x + b.x;
        result.y = a.y + b.y;
        result.z = a.z + b.z;
        return result;
    }
}

class MockBoundingSphere {
    constructor(public center = new MockCartesian3(), public radius = 0) {}
    static clone(source: MockBoundingSphere, result = new MockBoundingSphere()) {
        result.center.x = source.center.x;
        result.center.y = source.center.y;
        result.center.z = source.center.z;
        result.radius = source.radius;
        return result;
    }
    static union(a: MockBoundingSphere, b: MockBoundingSphere, result = new MockBoundingSphere()) {
        const maxR = Math.max(a.radius, b.radius);
        result.center.x = (a.center.x + b.center.x) / 2;
        result.center.y = (a.center.y + b.center.y) / 2;
        result.center.z = (a.center.z + b.center.z) / 2;
        result.radius = maxR + Math.hypot(a.center.x - b.center.x, a.center.y - b.center.y, a.center.z - b.center.z) / 2;
        return result;
    }
    static intersectPlane() {
        return 1;
    }
    static projectTo2D(source: MockBoundingSphere, _projection: unknown, result = new MockBoundingSphere()) {
        return MockBoundingSphere.clone(source, result);
    }
}

function createMockCesium(updateVolumes = vi.fn()) {
    function MockPrimitive() {}
    MockPrimitive.prototype.update = function (this: any) {
        // Simulate native Cesium recomputeBoundingSpheres crash when _recomputeBoundingSpheres is true
        if (this._recomputeBoundingSpheres && this._instanceBoundingSpheres?.some((s: unknown) => !s)) {
            throw new TypeError("Cannot read properties of undefined (reading 'clone')");
        }
        // Simulate Uwe finishing COMBINED -> COMPLETE
        if (this._geometries) {
            this._va = [{}];
            this._boundingSpheres = [new MockBoundingSphere()];
            this._boundingSphereCV = [];
            this._geometries = undefined;
        }
    };
    (MockPrimitive as any)._updateBoundingVolumes = updateVolumes;

    return {
        defined: (v: unknown) => v !== undefined && v !== null,
        Cartesian3: MockCartesian3,
        BoundingSphere: MockBoundingSphere,
        Plane: { ORIGIN_ZX_PLANE: {} },
        Intersect: { INTERSECTING: 0 },
        GeometryOffsetAttribute: { TOP: 1, ALL: 2 },
        Primitive: MockPrimitive,
    } as any;
}

describe('installPrimitiveBoundingSphereFix', () => {
    it('跳过 undefined 实例边界球并避免 Primitive.update 抛错停帧', () => {
        const updateVolumes = vi.fn();
        const Cesium = createMockCesium(updateVolumes);
        installPrimitiveBoundingSphereFix(Cesium);

        const validSphere = new MockBoundingSphere(new MockCartesian3(10, 20, 30), 5);
        const primitive = new Cesium.Primitive();
        Object.assign(primitive, {
            show: true,
            modelMatrix: {},
            _recomputeBoundingSpheres: true,
            _batchTableAttributeIndices: { offset: 0 },
            _batchTable: {
                getBatchedAttribute: (_i: number, _attr: number, res: MockCartesian3) => {
                    res.x = 0; res.y = 0; res.z = 12;
                    return res;
                },
            },
            _instanceBoundingSpheres: [undefined, validSphere, undefined],
            _offsetInstanceExtend: [1, 1, 1],
            _geometries: [{}],
        });

        const frameState = { scene3DOnly: false, mapProjection: {} };
        expect(() => primitive.update(frameState)).not.toThrow();
        expect(primitive._recomputeBoundingSpheres).toBe(false);
        expect(primitive._boundingSpheres.length).toBeGreaterThan(0);
        expect(primitive._boundingSpheres[0].radius).toBeGreaterThan(5);
        expect(primitive._boundingSphereCV.length).toBeGreaterThan(0);
        expect(updateVolumes).toHaveBeenCalledTimes(1);
    });

    it('在图元隐藏时推迟重算且不丢失脏标记', () => {
        const Cesium = createMockCesium();
        installPrimitiveBoundingSphereFix(Cesium);

        const primitive = new Cesium.Primitive();
        Object.assign(primitive, {
            show: false,
            modelMatrix: {},
            _recomputeBoundingSpheres: true,
            _batchTableAttributeIndices: { offset: 0 },
            _batchTable: {
                getBatchedAttribute: (_i: number, _attr: number, res: MockCartesian3) => res,
            },
            _instanceBoundingSpheres: [undefined],
            _offsetInstanceExtend: [1],
            _geometries: [{}],
        });

        expect(() => primitive.update({ scene3DOnly: true })).not.toThrow();
        expect(primitive._recomputeBoundingSpheres).toBe(true);
    });

    it('几何尚未就绪（_va 未成数组）时保留脏标记等待后续帧', () => {
        const Cesium = createMockCesium();
        installPrimitiveBoundingSphereFix(Cesium);

        const primitive = new Cesium.Primitive();
        Object.assign(primitive, {
            show: true,
            modelMatrix: {},
            _recomputeBoundingSpheres: true,
            _batchTableAttributeIndices: { offset: 0 },
            _batchTable: {
                getBatchedAttribute: (_i: number, _attr: number, res: MockCartesian3) => res,
            },
            _instanceBoundingSpheres: [undefined],
            _offsetInstanceExtend: [1],
            _boundingSpheres: [],
            _va: undefined,
        });

        expect(() => primitive.update({ scene3DOnly: true })).not.toThrow();
        // 非 completed 且 _geometries 已清空：仍须保留脏标记，否则偏移永不计入边界球
        expect(primitive._recomputeBoundingSpheres).toBe(true);
    });

    it('实例边界球全部缺失时清脏标记且不刷新陈旧边界体', () => {
        const updateVolumes = vi.fn();
        const Cesium = createMockCesium(updateVolumes);
        installPrimitiveBoundingSphereFix(Cesium);

        const primitive = new Cesium.Primitive();
        Object.assign(primitive, {
            show: true,
            modelMatrix: {},
            _recomputeBoundingSpheres: true,
            _batchTableAttributeIndices: { offset: 0 },
            _batchTable: {
                getBatchedAttribute: (_i: number, _attr: number, res: MockCartesian3) => res,
            },
            _instanceBoundingSpheres: [undefined, undefined],
            _offsetInstanceExtend: [1, 1],
            _boundingSpheres: [new MockBoundingSphere()],
            _boundingSphereCV: [],
            _va: [{}],
        });

        expect(() => primitive.update({ scene3DOnly: true })).not.toThrow();
        expect(primitive._recomputeBoundingSpheres).toBe(false);
        // 与原生「无有效球则提前返回」一致：不得以 forceUpdate 刷新陈旧边界体
        expect(updateVolumes).not.toHaveBeenCalled();
    });

    it('重复安装保持幂等', () => {
        const Cesium = createMockCesium();
        installPrimitiveBoundingSphereFix(Cesium);
        const firstWrapped = Cesium.Primitive.prototype.update;
        installPrimitiveBoundingSphereFix(Cesium);
        expect(Cesium.Primitive.prototype.update).toBe(firstWrapped);
    });
});
