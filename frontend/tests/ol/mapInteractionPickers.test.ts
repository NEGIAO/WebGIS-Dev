/**
 * 交互选点互斥回归测试
 *
 * 缺陷（audit wf_cbcde8e0）：startReverseGeocodePick 只取消 reverse/weather 通道，
 * 未取消 pendingBusPickRef；singleclick 按 bus→reverse→weather 消费，
 * 导致公交 pick 抢先 resolve、逆地理 Promise 悬挂。
 */
import { ref } from 'vue';
import { describe, expect, it } from 'vitest';
import { createMapInteractionPickers } from '../../src/domains/ol/composables/useMapInteractionPickers';

function createPickers() {
    const mapInstance = ref({ fake: 'map' });
    return { mapInstance, pickers: createMapInteractionPickers({ mapInstance }) };
}

function attachRejection(promise: Promise<unknown>) {
    const state: { error?: unknown } = {};
    void promise.catch((error) => {
        state.error = error;
    });
    return state;
}

async function flushMicrotasks() {
    await Promise.resolve();
    await Promise.resolve();
}

describe('createMapInteractionPickers 选点通道互斥', () => {
    it('启动逆地理选点会拒绝并清空待处理的公交 pick', async () => {
        const { pickers } = createPickers();

        const busPick = pickers.startBusPointPick('start');
        const busState = attachRejection(busPick);
        const pendingBus = pickers.pendingBusPickRef.value;
        expect(pendingBus).toBeTruthy();
        expect(pendingBus.type).toBe('start');

        const reversePick = pickers.startReverseGeocodePick();
        const reverseState = attachRejection(reversePick);
        await flushMicrotasks();

        expect(pickers.pendingBusPickRef.value).toBeNull();
        expect(busState.error).toBeInstanceOf(Error);
        expect((busState.error as Error).message).toContain('公交选点已取消');
        expect(pickers.pendingReverseGeocodePickRef.value).toBeTruthy();
        expect(reverseState.error).toBeUndefined();

        // 逆地理通道仍可正常 resolve，不受已取消的公交 pick 干扰
        pickers.pendingReverseGeocodePickRef.value.resolve({ lng: 116.4, lat: 39.9 });
        await expect(reversePick).resolves.toEqual({ lng: 116.4, lat: 39.9 });
    });

    it('启动逆地理选点时保留已有的天气通道取消行为', async () => {
        const { pickers } = createPickers();

        const weatherPick = pickers.startWeatherPointPick();
        const weatherState = attachRejection(weatherPick);
        const reversePick = pickers.startReverseGeocodePick();
        const reverseState = attachRejection(reversePick);
        await flushMicrotasks();

        expect(pickers.pendingWeatherPickRef.value).toBeNull();
        expect(weatherState.error).toBeInstanceOf(Error);
        expect((weatherState.error as Error).message).toContain('天气取点已取消');
        expect(pickers.pendingReverseGeocodePickRef.value).toBeTruthy();
        expect(reverseState.error).toBeUndefined();
    });
});
