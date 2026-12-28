import type * as Cesium from 'cesium';

/** Primitive 的内部边界球与 batch table 字段在 SDK 运行时存在，未包含在公开类型声明中。 */
interface PrimitiveWithOffsetBounds {
    show: boolean;
    modelMatrix: Cesium.Matrix4;
    _recomputeBoundingSpheres?: boolean;
    _batchTableAttributeIndices?: { offset?: number };
    _batchTable?: {
        getBatchedAttribute(index: number, attributeIndex: number, result?: Cesium.Cartesian3): Cesium.Cartesian3;
    };
    _instanceBoundingSpheres?: Array<Cesium.BoundingSphere | undefined>;
    _tempBoundingSpheres?: Cesium.BoundingSphere[];
    _offsetInstanceExtend?: number[];
    _boundingSpheres?: Cesium.BoundingSphere[];
    _boundingSphereCV?: Cesium.BoundingSphere[];
    _geometries?: unknown;
    _va?: unknown[];
    update(frameState: unknown): void;
}

interface PrimitiveConstructorInternal {
    prototype: PrimitiveWithOffsetBounds;
    _updateBoundingVolumes?: (
        primitive: PrimitiveWithOffsetBounds,
        frameState: unknown,
        modelMatrix: Cesium.Matrix4,
        forceUpdate: boolean,
    ) => void;
}

interface FrameStateLike {
    scene3DOnly?: boolean;
    mapProjection?: Cesium.MapProjection;
}

const patchedPrototypes = new WeakSet<object>();

/** 仅首次拦截时打印一次日志，便于线上确认补丁是否真正介入（内部字段随 SDK 升级变化时 needsGuard 会恒为 false）。 */
let warnedGuardActive = false;

function applyOffsetToSphere(
    C: typeof Cesium,
    sphere: Cesium.BoundingSphere,
    offset: Cesium.Cartesian3,
    offsetExtend: number | undefined,
    scratchA: Cesium.BoundingSphere,
    scratchB: Cesium.BoundingSphere,
): void {
    const offsetAttr = (C as unknown as {
        GeometryOffsetAttribute?: { TOP?: number; ALL?: number };
    }).GeometryOffsetAttribute;
    const topValue = offsetAttr?.TOP ?? 1;
    const allValue = offsetAttr?.ALL ?? 2;

    if (offsetExtend === topValue) {
        C.BoundingSphere.clone(sphere, scratchA);
        C.BoundingSphere.clone(sphere, scratchB);
        C.Cartesian3.add(scratchB.center, offset, scratchB.center);
        C.BoundingSphere.union(scratchA, scratchB, sphere);
    } else if (offsetExtend === allValue) {
        C.Cartesian3.add(sphere.center, offset, sphere.center);
    }
}

function unionBucket(
    C: typeof Cesium,
    spheres: Cesium.BoundingSphere[],
): Cesium.BoundingSphere | undefined {
    if (!spheres.length) return undefined;
    let merged = spheres[0];
    for (let i = 1; i < spheres.length; i += 1) {
        merged = C.BoundingSphere.union(merged, spheres[i]);
    }
    return merged;
}

/**
 * 与 Cesium `Primitive.js` 的 `recomputeBoundingSpheres` 等价，但跳过缺失的实例边界球。
 * 同文件相邻函数 `updateBatchTableBoundingSpheres`、`updateBatchTableOffset2D` 及
 * `getGeometryInstanceAttributes` 均做了 `defined(instanceBoundingSpheres[i])` 判空；
 * 仅 `recomputeBoundingSpheres` 遗漏该守卫，导致含退化/零面积几何的拉伸面图层抛错停帧。
 */
function recomputeInstanceBoundingSpheresSafe(
    C: typeof Cesium,
    primitive: PrimitiveWithOffsetBounds,
    frameState: FrameStateLike,
): void {
    const offsetIndex = primitive._batchTableAttributeIndices?.offset;
    const instanceSpheres = primitive._instanceBoundingSpheres;
    const batchTable = primitive._batchTable;
    const offsetExtend = primitive._offsetInstanceExtend;

    if (!C.defined(offsetIndex) || !Array.isArray(instanceSpheres) || !batchTable) {
        primitive._recomputeBoundingSpheres = false;
        return;
    }

    const count = instanceSpheres.length;
    let tempSpheres = primitive._tempBoundingSpheres;
    if (!Array.isArray(tempSpheres) || tempSpheres.length < count) {
        tempSpheres = Array.from({ length: count }, () => new C.BoundingSphere());
        primitive._tempBoundingSpheres = tempSpheres;
    }

    const scratchOffset = new C.Cartesian3();
    const scratchA = new C.BoundingSphere();
    const scratchB = new C.BoundingSphere();
    const eastBucket: Cesium.BoundingSphere[] = [];
    const westBucket: Cesium.BoundingSphere[] = [];
    const otherBucket: Cesium.BoundingSphere[] = [];

    for (let i = 0; i < count; i += 1) {
        const sourceSphere = instanceSpheres[i];
        if (!C.defined(sourceSphere)) continue;

        const target = tempSpheres[i] ?? (tempSpheres[i] = new C.BoundingSphere());
        const offset = batchTable.getBatchedAttribute(i, offsetIndex as number, scratchOffset);
        const cloned = C.BoundingSphere.clone(sourceSphere, target);
        applyOffsetToSphere(C, cloned, offset, offsetExtend?.[i], scratchA, scratchB);

        if (
            cloned.center.x - cloned.radius > 0 ||
            C.BoundingSphere.intersectPlane(cloned, C.Plane.ORIGIN_ZX_PLANE) !== C.Intersect.INTERSECTING
        ) {
            eastBucket.push(cloned);
        } else {
            otherBucket.push(cloned);
            westBucket.push(cloned);
        }
    }

    const mergedSpheres = [
        unionBucket(C, eastBucket),
        unionBucket(C, westBucket),
        unionBucket(C, otherBucket),
    ].filter((item): item is Cesium.BoundingSphere => C.defined(item));

    // 没有任何有效实例边界球：与原生「无有效球则提前返回」一致，清脏标记并放弃本帧更新，
    // 否则会以 forceUpdate 调用 _updateBoundingVolumes 刷新陈旧边界体。
    if (mergedSpheres.length === 0) {
        primitive._recomputeBoundingSpheres = false;
        return;
    }

    if (!Array.isArray(primitive._boundingSpheres)) primitive._boundingSpheres = [];
    if (!Array.isArray(primitive._boundingSphereCV)) primitive._boundingSphereCV = [];

    for (let i = 0; i < mergedSpheres.length; i += 1) {
        const cloned = C.BoundingSphere.clone(mergedSpheres[i], primitive._boundingSpheres[i]);
        primitive._boundingSpheres[i] = cloned;
        if (!frameState?.scene3DOnly && frameState?.mapProjection && typeof C.BoundingSphere.projectTo2D === 'function') {
            primitive._boundingSphereCV[i] = C.BoundingSphere.projectTo2D(
                cloned,
                frameState.mapProjection,
                primitive._boundingSphereCV[i],
            );
        }
    }

    const primitiveCtor = C.Primitive as unknown as PrimitiveConstructorInternal;
    if (typeof primitiveCtor._updateBoundingVolumes === 'function') {
        primitiveCtor._updateBoundingVolumes(primitive, frameState, primitive.modelMatrix, true);
    }
    primitive._recomputeBoundingSpheres = false;
}

/**
 * 修复 Cesium 1.146 `Primitive.recomputeBoundingSpheres` 对 `undefined` 实例边界球调用 `.clone()` 崩溃的问题。
 * 遵循 `billboardReuseFix.ts` 的幂等运行时补丁模式，避免直接篡改托管的 `public/cesium/Cesium.js`。
 */
export function installPrimitiveBoundingSphereFix(C: typeof Cesium): void {
    const primitiveCtor = C?.Primitive as unknown as PrimitiveConstructorInternal | undefined;
    const prototype = primitiveCtor?.prototype;
    if (!prototype || typeof prototype.update !== 'function' || patchedPrototypes.has(prototype)) return;

    const originalUpdate = prototype.update;
    prototype.update = function (this: PrimitiveWithOffsetBounds, frameState: FrameStateLike): void {
        const offsetIndex = this._batchTableAttributeIndices?.offset;
        const spheres = this._instanceBoundingSpheres;
        const needsGuard =
            this._recomputeBoundingSpheres === true &&
            C.defined(offsetIndex) &&
            Array.isArray(spheres) &&
            spheres.some((sphere) => !C.defined(sphere));

        if (!needsGuard) {
            originalUpdate.call(this, frameState);
            return;
        }

        if (!warnedGuardActive) {
            warnedGuardActive = true;
            console.warn(
                '[primitiveBoundingSphereFix] 已拦截 Cesium 原生 recomputeBoundingSpheres（存在 undefined 实例边界球）',
            );
        }

        // 暂缓原生 recomputeBoundingSpheres，确保 COMBINED → COMPLETE 与后续渲染流程正常完成。
        this._recomputeBoundingSpheres = false;
        originalUpdate.call(this, frameState);

        const completed =
            !!this._batchTable &&
            Array.isArray(this._instanceBoundingSpheres) &&
            Array.isArray(this._boundingSpheres) &&
            Array.isArray(this._va) &&
            !this._geometries;

        if (completed && this.show) {
            recomputeInstanceBoundingSpheresSafe(C, this, frameState);
        } else {
            // 未就绪（几何仍在处理 / _va 尚未成数组）或当前隐藏：保留脏标记待后续帧重算。
            // 若只对 `_geometries || !show` 恢复，其它未就绪分支会永久丢弃偏移重算（不崩但可能误剔除）。
            this._recomputeBoundingSpheres = true;
        }
    };

    patchedPrototypes.add(prototype);
}
