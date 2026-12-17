import { describe, expect, it, vi, beforeEach } from 'vitest';

// 使用真实 cesium 模块注入 window.Cesium，使 cesium-shim 惰性代理能执行真实 Cesium 数学与动画逻辑
vi.mock('cesium', async () => {
    const actual = await import('../../node_modules/cesium/Source/Cesium.js');
    if (typeof globalThis.window === 'undefined') {
        (globalThis as any).window = { Cesium: actual };
    } else {
        (globalThis as any).window.Cesium = actual;
    }
    return { ...actual };
});

import { Cartesian3, Math as CMath, Matrix4, Transforms } from 'cesium';
import { LocalFrame } from '../../src/domains/cesium/modules/player-controller/utils/frame';
import { AnimationSystem } from '../../src/domains/cesium/modules/player-controller/systems/AnimationSystem';
import { PhysicsSystem } from '../../src/domains/cesium/modules/player-controller/systems/PhysicsSystem';
import { hasRealTerrain } from '../../src/domains/cesium/modules/player-controller/utils/terrainHelper';
import { buildTerrainColliderRect } from '../../src/domains/cesium/modules/player-controller/usePlayerController';

function transformLocalDir(matrix: Matrix4, localDir: Cartesian3): Cartesian3 {
    const p0 = Matrix4.multiplyByPoint(matrix, Cartesian3.ZERO, new Cartesian3());
    const p1 = Matrix4.multiplyByPoint(matrix, localDir, new Cartesian3());
    const delta = Cartesian3.subtract(p1, p0, new Cartesian3());
    return Cartesian3.normalize(delta, new Cartesian3());
}

describe('player-controller orientation, animation, and collision fixes', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('composeModelMatrixLookAt aligns model forward (+X with facingOffset=PI/2) strictly to ENU fwd without transpose mirror', () => {
        const anchor = Cartesian3.fromDegrees(114.3, 34.8, 100);
        const frame = new LocalFrame(anchor);
        const enuToEcef = Transforms.eastNorthUpToFixedFrame(anchor);
        const ecefToEnu = Matrix4.inverse(enuToEcef, new Matrix4());

        const yaws = [0, Math.PI / 2, Math.PI, -Math.PI / 2, Math.PI / 4, -Math.PI / 3];
        for (const yaw of yaws) {
            const pitch = 0.25;
            const fwdEN = {
                e: Math.sin(yaw) * Math.cos(pitch),
                n: Math.cos(yaw) * Math.cos(pitch),
                u: Math.sin(pitch),
            };
            const modelMatrix = frame.composeModelMatrixLookAt(
                anchor,
                fwdEN,
                0.5,
                new Matrix4(),
                -0.9,
                Math.PI / 2,
            );

            // UAL1_Standard 在 Cesium 轴校正后正面为 +X、左为 +Y、上为 +Z
            const worldFwdEcef = transformLocalDir(modelMatrix, new Cartesian3(1, 0, 0));
            const worldFwdEnu = Matrix4.multiplyByPointAsVector(ecefToEnu, worldFwdEcef, new Cartesian3());
            Cartesian3.normalize(worldFwdEnu, worldFwdEnu);

            expect(worldFwdEnu.x).toBeCloseTo(fwdEN.e, 5);
            expect(worldFwdEnu.y).toBeCloseTo(fwdEN.n, 5);
            expect(worldFwdEnu.z).toBeCloseTo(fwdEN.u, 5);

            // 验证头部朝上（+Z 对齐世界 ENU +Z 平面正交上方向）
            const worldUpEcef = transformLocalDir(modelMatrix, new Cartesian3(0, 0, 1));
            const worldUpEnu = Matrix4.multiplyByPointAsVector(ecefToEnu, worldUpEcef, new Cartesian3());
            Cartesian3.normalize(worldUpEnu, worldUpEnu);
            expect(worldUpEnu.z).toBeGreaterThan(0.9);
        }
    });

    it('AnimationSystem sets animateWhilePaused on activeAnimations collection and switches clips without leaking', () => {
        const activeList: any[] = [];
        const listeners = new Set<(...args: unknown[]) => void>();
        const mockModel: any = {
            activeAnimations: {
                animateWhilePaused: false,
                add: vi.fn((opts: any) => {
                    const runtime = { name: opts.name, loop: opts.loop, _localStopTime: 1.33 };
                    activeList.push(runtime);
                    return runtime;
                }),
                remove: vi.fn((runtime: any) => {
                    const idx = activeList.indexOf(runtime);
                    if (idx >= 0) {
                        activeList.splice(idx, 1);
                        // 与 Cesium 一致：remove 同步派发 animationRemoved(model, animation)
                        listeners.forEach((fn) => fn(mockModel, runtime));
                        return true;
                    }
                    return false;
                }),
                removeAll: vi.fn(() => {
                    activeList.length = 0;
                }),
                animationRemoved: {
                    addEventListener: (fn: (...args: unknown[]) => void) => listeners.add(fn),
                    removeEventListener: (fn: (...args: unknown[]) => void) => listeners.delete(fn),
                },
            },
        };

        const mockCtrl: any = {
            viewer: { clock: { shouldAnimate: false } },
            playerModelConfig: {
                url: './glb/player/UAL1_Standard.glb',
                scale: 0.01,
                idleAnim: 'Idle_Loop',
                walkAnim: 'Walk_Loop',
                runAnim: 'Sprint_Loop',
                jumpAnim: ['Jump_Start', 'Jump_Loop', 'Jump_Land'],
            },
            input: { fwd: false, bkd: false, lft: false, rgt: false, shift: false, space: false },
            isFlying: false,
            isFirstPerson: false,
            playerIsOnGround: true,
            cam: { maxDist: 8, originMaxDist: 8 },
            onAnimationChange: vi.fn(),
        };

        const anim = new AnimationSystem(mockCtrl);
        anim.setup(mockModel);

        expect(mockCtrl.viewer.clock.shouldAnimate).toBe(true);
        expect(mockModel.activeAnimations.animateWhilePaused).toBe(true);
        expect(activeList.map((a) => a.name)).toEqual(['Idle_Loop']);

        // 连续快速按键切换：idle -> walking -> running -> idle，始终仅 1 个活跃动画，无泄漏无误删
        mockCtrl.input.fwd = true;
        anim.setAnimationByPressed();
        expect(activeList.map((a) => a.name)).toEqual(['Walk_Loop']);

        mockCtrl.input.shift = true;
        anim.setAnimationByPressed();
        expect(activeList.map((a) => a.name)).toEqual(['Sprint_Loop']);

        mockCtrl.input.fwd = false;
        mockCtrl.input.shift = false;
        anim.setAnimationByPressed();
        expect(activeList.map((a) => a.name)).toEqual(['Idle_Loop']);

        // 离地后落地恢复地面移动时，能重新响应输入切到 Walk_Loop
        anim.onBecomeAirborne();
        expect(activeList.map((a) => a.name)).toEqual(['Jump_Loop']);
        mockCtrl.input.rgt = true;
        anim.onLand();
        expect(activeList.map((a) => a.name)).toEqual(['Walk_Loop']);

        // 主动切走一次性动画：remove 同步派发的 animationRemoved 不得被误判为「自然播完」再嵌套切换
        // （否则 jumpStart 被移除时会额外触发 jumpLoop，出现多余动画与状态抖动）
        anim.playByName('jumpStart');
        expect(activeList.map((a) => a.name)).toEqual(['Jump_Start']);
        const changeCountBefore = mockCtrl.onAnimationChange.mock.calls.length;
        anim.playByName('idle');
        expect(activeList.map((a) => a.name)).toEqual(['Idle_Loop']);
        expect(
            mockCtrl.onAnimationChange.mock.calls
                .slice(changeCountBefore)
                .map((c: any[]) => c[0]),
        ).toEqual(['idle']);
    });

    it('PhysicsSystem.terrainToTriMesh emits +Y upward normals in Rapier space and sanitizes NaN heights', async () => {
        const anchor = Cartesian3.fromDegrees(114.3, 34.8, 0);
        const frame = new LocalFrame(anchor);
        const physics = new PhysicsSystem(frame);

        const rect = buildTerrainColliderRect(CMath.toRadians(114.3), CMath.toRadians(34.8), 200);
        const fakeViewer = {
            terrainProvider: { constructor: { name: 'EllipsoidTerrainProvider' } },
            scene: { globe: { getHeight: () => 0 } },
        };

        const tri = await (physics as any).terrainToTriMesh(fakeViewer, rect, 5, 0);
        expect(tri.positions.length).toBe(5 * 5 * 3);
        for (let i = 0; i < tri.positions.length; i++) {
            expect(Number.isFinite(tri.positions[i])).toBe(true);
        }

        // 检查首个三角形的交叉积 (p1 - p0) x (p2 - p0) 在 Rapier Y-up 下应朝 +Y (ny > 0)
        const i0 = tri.indices[0] * 3;
        const i1 = tri.indices[1] * 3;
        const i2 = tri.indices[2] * 3;
        const ax = tri.positions[i1] - tri.positions[i0];
        const ay = tri.positions[i1 + 1] - tri.positions[i0 + 1];
        const az = tri.positions[i1 + 2] - tri.positions[i0 + 2];
        const bx = tri.positions[i2] - tri.positions[i0];
        const by = tri.positions[i2 + 1] - tri.positions[i0 + 1];
        const bz = tri.positions[i2 + 2] - tri.positions[i0 + 2];
        const nx = ay * bz - az * by;
        const ny = az * bx - ax * bz;
        const nz = ax * by - ay * bx;
        expect(ny).toBeGreaterThan(0);
        expect(ny).toBeGreaterThan(Math.hypot(nx, nz));
    });

    it('hasRealTerrain rejects EllipsoidTerrainProvider and detects real terrain providers', () => {
        class EllipsoidTerrainProvider {}
        expect(hasRealTerrain(null)).toBe(false);
        expect(hasRealTerrain(new EllipsoidTerrainProvider())).toBe(false);
        expect(hasRealTerrain({ constructor: { name: 'EllipsoidTerrainProvider' }, availability: {} })).toBe(false);
        expect(hasRealTerrain({ availability: { addAvailableTileRange: () => {} } })).toBe(true);
        expect(hasRealTerrain({ requestVertexNormals: true })).toBe(true);
    });
});
