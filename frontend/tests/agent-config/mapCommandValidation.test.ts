import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/domains/cesium/composables/layers/layerUtils', () => ({
    normalizeCustomXyzUrl: (value: string) => value,
}));
vi.mock('../../src/config/publicRuntime', () => ({ TILE_PROXY_BASE_URL: '' }));
vi.mock('../../src/domains/common/chat/constants/tileIntentPresets', () => ({
    resolveTileBasemapArg: vi.fn(),
}));
vi.mock('../../src/domains/common/chat/agent/agentMapPresets', () => ({
    isAgentBasemapPresetId: () => false,
}));

import {
    parseFiniteNumber,
    validateBbox,
    validateLngLat,
} from '../../src/domains/common/chat/agent/mapCommand/shared';

describe('Agent 地图指令数值校验', () => {
    it('parseFiniteNumber 拒绝 null / undefined / 空白字符串（不能静默变成 0）', () => {
        expect(parseFiniteNumber(null)).toBeNull();
        expect(parseFiniteNumber(undefined)).toBeNull();
        expect(parseFiniteNumber('')).toBeNull();
        expect(parseFiniteNumber('   ')).toBeNull();
        expect(parseFiniteNumber(0)).toBe(0);
        expect(parseFiniteNumber('39.9')).toBeCloseTo(39.9);
    });

    it('validateLngLat 拒绝 null / 空串坐标，合法数字仍通过', () => {
        expect(validateLngLat(null, 39.9).ok).toBe(false);
        expect(validateLngLat('', 39.9).ok).toBe(false);
        expect(validateLngLat(114.3, null).ok).toBe(false);
        const ok = validateLngLat(114.3, 34.8);
        expect(ok.ok).toBe(true);
        expect(ok.lng).toBeCloseTo(114.3);
        expect(ok.lat).toBeCloseTo(34.8);
    });

    it('validateBbox 拒绝含 null / 空串的 bbox', () => {
        expect(validateBbox([null, 1, 2, 3]).ok).toBe(false);
        expect(validateBbox(['', 1, 2, 3]).ok).toBe(false);
        expect(validateBbox([1, 2, null, 4]).ok).toBe(false);
        const ok = validateBbox([114, 34, 115, 35]);
        expect(ok.ok).toBe(true);
        expect(ok.bbox).toEqual([114, 34, 115, 35]);
    });
});
