import { describe, expect, it, vi } from 'vitest';

// 与 playerControllerFixes.test.ts 一致：注入真实 Cesium 模块，使 cesium-shim 惰性代理可执行。
vi.mock('cesium', async () => {
    const actual = await import('../../node_modules/cesium/Source/Cesium.js');
    if (typeof globalThis.window === 'undefined') {
        (globalThis as any).window = { Cesium: actual };
    } else {
        (globalThis as any).window.Cesium = actual;
    }
    return { ...actual };
});

import { playerController } from '../../src/domains/cesium/modules/player-controller/playerController';
import { InputSystem } from '../../src/domains/cesium/modules/player-controller/systems/InputSystem';

describe('playerController 飞行状态回调', () => {
    it('setFlying 改变状态时通知 onFlyChange，重复设置不重复通知', () => {
        const fake = Object.create(playerController.prototype) as any;
        fake.isFlying = false;
        const calls: boolean[] = [];
        fake.onFlyChange = (flying: boolean) => calls.push(flying);

        fake.setFlying(true);
        expect(fake.isFlying).toBe(true);
        expect(calls).toEqual([true]);

        fake.setFlying(true);
        expect(calls).toEqual([true]);

        fake.setFlying(false);
        expect(fake.isFlying).toBe(false);
        expect(calls).toEqual([true, false]);
    });

    it('InputSystem.toggleFly 走 setFlying 回调而不是直接写 isFlying', () => {
        // 防回归：若 InputSystem 改回 `c.isFlying = !c.isFlying`，本测试必须失败。
        const setFlying = vi.fn();
        const c: any = {
            isFlying: false,
            setFlying,
            resetVelocity: vi.fn(),
            animation: { setAnimationByPressed: vi.fn(), startJump: vi.fn() },
            cam: { setToward: vi.fn() },
        };
        const input = new InputSystem(c as playerController);

        input.setInput({ toggleFly: true });

        expect(setFlying).toHaveBeenCalledWith(true);
        expect(c.isFlying).toBe(false); // 未被直接赋值；状态变化由 setFlying 的 onFlyChange 订阅驱动
    });
});
