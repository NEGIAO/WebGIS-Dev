import { describe, expect, it, vi } from 'vitest';
import { createCesiumMapCommandAdapter } from '../../src/domains/common/chat/agent/mapCommand/cesiumAdapter';

const PRESET_ID = 'imagery_tianditu_preset';
const CUSTOM_URL = 'https://example.com/tiles/{z}/{x}/{y}.png';

function adapterWithSink(setBasemap: (...args: any[]) => any) {
    return createCesiumMapCommandAdapter({
        setBasemap,
        getRuntimeState: () => ({ view: 'cesium', basemap: { index: 1 } }),
    });
}

describe('Cesium switch_basemap sink 返回语义（回归）', () => {
    it('sink 返回 undefined（handleCustomBasemapSubmit 验证失败路径）→ BASEMAP_SWITCH_FAILED', async () => {
        const setBasemap = vi.fn().mockResolvedValue(undefined);
        const adapter = adapterWithSink(setBasemap);

        // 自定义 URL：handleCustomBasemapSubmit 在 WMS 不可达 / XYZ 非法时返回 undefined
        const urlResult = await adapter.switchBasemap({ url: CUSTOM_URL });
        expect(urlResult.success).toBe(false);
        expect(urlResult.code).toBe('BASEMAP_SWITCH_FAILED');
        expect(urlResult.resultingMapState).toEqual({ view: 'cesium', basemap: { index: 1 } });

        // 预设 ID：sink 未返回明确成功信号时同样判失败
        const presetResult = await adapter.switchBasemap({ presetId: PRESET_ID });
        expect(presetResult.success).toBe(false);
        expect(presetResult.code).toBe('BASEMAP_SWITCH_FAILED');
        expect(setBasemap).toHaveBeenCalledTimes(2);
    });

    it('sink 返回 false（setBasemapById 失败）→ BASEMAP_SWITCH_FAILED', async () => {
        const adapter = adapterWithSink(vi.fn().mockResolvedValue(false));
        const result = await adapter.switchBasemap({ presetId: PRESET_ID });
        expect(result.success).toBe(false);
        expect(result.code).toBe('BASEMAP_SWITCH_FAILED');
    });

    it('sink 返回 { success: false } 结构化失败 → BASEMAP_SWITCH_FAILED', async () => {
        const adapter = adapterWithSink(vi.fn().mockResolvedValue({ success: false, message: 'container not ready' }));
        const result = await adapter.switchBasemap({ presetId: PRESET_ID });
        expect(result.success).toBe(false);
        expect(result.code).toBe('BASEMAP_SWITCH_FAILED');
    });

    it('sink 抛出错误 → BASEMAP_SWITCH_FAILED', async () => {
        const adapter = adapterWithSink(vi.fn().mockRejectedValue(new Error('boom')));
        const result = await adapter.switchBasemap({ presetId: PRESET_ID });
        expect(result.success).toBe(false);
        expect(result.code).toBe('BASEMAP_SWITCH_FAILED');
    });

    it('sink 明确返回 true / { success: true } → success', async () => {
        const presetResult = await adapterWithSink(vi.fn().mockResolvedValue(true)).switchBasemap({ presetId: PRESET_ID });
        expect(presetResult.success).toBe(true);
        expect(presetResult.code).toBe('OK');
        expect(presetResult.layerId).toBe(PRESET_ID);

        const urlResult = await adapterWithSink(vi.fn().mockResolvedValue({ success: true })).switchBasemap({ url: CUSTOM_URL });
        expect(urlResult.success).toBe(true);
        expect(urlResult.code).toBe('OK');
        expect(urlResult.layerId).toBe('custom');
        expect(urlResult.url).toBe(CUSTOM_URL);
    });
});
