import { describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';
import { createBasemapSelectionWatcher } from '../../src/domains/ol/basemap/composables/useBasemapSelectionWatcher';

vi.mock('@ol/tile-source/index', () => ({ abortTileSourceRequests: vi.fn() }));

/**
 * 熔断自动回退「一次性标记」契约（回归测试）。
 *
 * 缺陷背景：熔断守卫的自动回退分支把跨异步共享标志 isAutoSwitchingLayer 置 true 并
 * 回写 selectedLayerRef；若回退目标命中默认预设早退分支或验证失败分支，该标志永不复位，
 * 下次再选已熔断图层时 `!isAutoSwitchingLayer && circuitOpen` 守卫被跳过，
 * 故障图层被 switchLayerById 直接切上屏（熔断提示只出现一次）。
 *
 * 修复：共享标志仅在 watcher 入口被读取并立即清零，按次传参给 runLayerSwitch。
 * 锁定两条不可回退行为（两种回退落点各测一遍）：
 *   1. 自动回退落点为默认预设早退分支 → 再次选故障图层仍触发熔断提示；
 *   2. 自动回退落点为验证失败分支 → 同上，且故障图层绝不允许被直接切上屏。
 */

function setupWatcher(initialLayer: string, defaultLayerId: string) {
    const selectedLayerRef = ref(initialLayer);
    const message = { info: vi.fn(), warning: vi.fn(), success: vi.fn(), error: vi.fn() };
    const switchLayerById = vi.fn();
    const onCircuitBreak = vi.fn();
    const onCircuitReset = vi.fn();
    const validateBaseLayerSwitch = vi.fn(async () => ({ success: false, reason: 'tile-timeout' }));
    const watcher = createBasemapSelectionWatcher({
        selectedLayerRef,
        switchLayerById,
        resolvePresetLayerIds: (id: any) => [String(id)],
        isBasemapLayerId: () => true,
        emitBaseLayersChange: vi.fn(),
        mapInstanceRef: ref(null),
        layerInstances: {
            safe: { getSource: () => undefined },
            broken: { getSource: () => undefined },
            other: { getSource: () => undefined },
        },
        syncUrlFromMap: vi.fn(),
        validateBaseLayerSwitch,
        getBasemapOptionLabel: (id: any) => String(id),
        message,
        defaultLayerId,
        circuitBreakThreshold: 3,
        onCircuitBreak,
        onCircuitReset,
    });
    watcher.bindBasemapSelectionWatcher();
    return { selectedLayerRef, message, switchLayerById, onCircuitBreak, validateBaseLayerSwitch };
}

/** 放完一轮微任务 + 宏任务，确保 Vue watcher、验证异步块与回退级联全部落定 */
const settle = async () => {
    await nextTick();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await nextTick();
};

describe('basemap 熔断自动回退一次性标记', () => {
    it('回退落点为默认预设早退分支时，再次选故障图层仍触发熔断提示且不直接切层', async () => {
        // 初始与默认预设都是 safe；broken 累计 3 次验证失败 → 熔断打开
        const { selectedLayerRef, message, switchLayerById, onCircuitBreak } = setupWatcher('safe', 'safe');

        for (const pick of ['broken', 'safe', 'broken', 'safe', 'broken']) {
            selectedLayerRef.value = pick;
            await settle();
        }
        expect(onCircuitBreak).toHaveBeenCalledWith('broken', 3);
        // 此时 selectedLayerRef 停留在 broken，需先经过一次其它选择才能再次触发 watcher
        selectedLayerRef.value = 'safe';
        await settle();

        // 再次选 broken → 熔断守卫：提示一次并自动回退到 safe（默认预设早退分支）
        message.warning.mockClear();
        switchLayerById.mockClear();
        selectedLayerRef.value = 'broken';
        await settle();
        expect(message.warning).toHaveBeenCalledTimes(1);
        expect(selectedLayerRef.value).toBe('safe');

        // 回退落定后再次选 broken：必须再次触发熔断提示，且不得把故障层直接切上屏
        message.warning.mockClear();
        switchLayerById.mockClear();
        selectedLayerRef.value = 'broken';
        await settle();
        expect(message.warning).toHaveBeenCalledTimes(1);
        expect(switchLayerById).not.toHaveBeenCalledWith('broken');
    });

    it('回退落点为验证失败分支时，再次选故障图层仍触发熔断提示且不直接切层', async () => {
        // 默认预设是 other；回退目标 safe 不是默认预设，其回退切换走完整验证失败分支
        const { selectedLayerRef, message, switchLayerById, onCircuitBreak } = setupWatcher('other', 'other');

        for (const pick of ['broken', 'safe', 'broken', 'safe', 'broken']) {
            selectedLayerRef.value = pick;
            await settle();
        }
        expect(onCircuitBreak).toHaveBeenCalledWith('broken', 3);
        // 熔断打开后停在 broken；借道 safe（非默认预设 → 验证失败分支）改变当前值，
        // 使下一次 broken 选择真正触发 watcher，且其自动回退落点为 safe 的验证失败分支
        selectedLayerRef.value = 'safe';
        await settle();

        message.warning.mockClear();
        switchLayerById.mockClear();
        selectedLayerRef.value = 'broken';
        await settle();
        expect(message.warning).toHaveBeenCalledTimes(1);
        expect(selectedLayerRef.value).toBe('safe');

        message.warning.mockClear();
        switchLayerById.mockClear();
        selectedLayerRef.value = 'broken';
        await settle();
        expect(message.warning).toHaveBeenCalledTimes(1);
        expect(switchLayerById).not.toHaveBeenCalledWith('broken');
    });
});
