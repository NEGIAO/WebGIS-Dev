import { describe, expect, it } from 'vitest';
import {
    GEOREF_ASPECT_RATIO_PRESETS,
    MERCATOR_BOUND,
    computeAnchoredAspectExtent,
    computeExpectedOutputSize,
    fitCenteredAspectExtent,
    formatActualAspectRatio,
    getAspectRatioValue,
    type GeorefAspectRatioId,
} from '../../src/domains/common/data-import/utils/georefAspectRatio';

const STANDARD_RATIOS: Array<{ id: GeorefAspectRatioId; ratio: number }> = [
    { id: '1:1', ratio: 1 },
    { id: '9:16', ratio: 9 / 16 },
    { id: '3:4', ratio: 3 / 4 },
    { id: '4:3', ratio: 4 / 3 },
    { id: '16:9', ratio: 16 / 9 },
];

describe('georefAspectRatio', () => {
    it('exports all 5 standard AI ratios plus free mode', () => {
        expect(GEOREF_ASPECT_RATIO_PRESETS.map((p) => p.id)).toEqual([
            '1:1',
            '9:16',
            '3:4',
            '4:3',
            '16:9',
            'free',
        ]);
        expect(getAspectRatioValue('16:9')).toBeCloseTo(16 / 9, 10);
        expect(getAspectRatioValue('free')).toBeNull();
    });

    it('locks aspect ratio across all 4 drag quadrants and single-axis drags', () => {
        const start: [number, number] = [12_670_000, 4_130_000];
        const deltas: Array<[number, number]> = [
            [1200, 500],
            [-1200, 500],
            [-1200, -500],
            [1200, -500],
            [1500, 0], // 纯水平拖拽
            [0, -1500], // 纯垂直拖拽
        ];

        for (const { id, ratio } of STANDARD_RATIOS) {
            expect(getAspectRatioValue(id)).toBeCloseTo(ratio, 10);
            for (const [dx, dy] of deltas) {
                const ext = computeAnchoredAspectExtent(start, [start[0] + dx, start[1] + dy], ratio);
                const w = ext[2] - ext[0];
                const h = ext[3] - ext[1];
                expect(w).toBeGreaterThan(0);
                expect(h).toBeGreaterThan(0);
                expect(w / h).toBeCloseTo(ratio, 8);
                // 锚点必须仍在矩形边界上
                const onX = Math.abs(ext[0] - start[0]) < 1e-6 || Math.abs(ext[2] - start[0]) < 1e-6;
                const onY = Math.abs(ext[1] - start[1]) < 1e-6 || Math.abs(ext[3] - start[1]) < 1e-6;
                expect(onX && onY).toBe(true);
            }
        }
    });

    it('supports free mode without aspect constraint', () => {
        const ext = computeAnchoredAspectExtent([100, 200], [500, 350], null);
        expect(ext).toEqual([100, 200, 500, 350]);
    });

    it('clamps to MERCATOR_BOUND without breaking locked aspect ratio', () => {
        const start: [number, number] = [MERCATOR_BOUND - 1000, MERCATOR_BOUND - 500];
        const end: [number, number] = [MERCATOR_BOUND + 5000, MERCATOR_BOUND + 5000];
        const ext = computeAnchoredAspectExtent(start, end, 16 / 9);
        const w = ext[2] - ext[0];
        const h = ext[3] - ext[1];
        expect(ext[2]).toBeLessThanOrEqual(MERCATOR_BOUND + 1e-6);
        expect(ext[3]).toBeLessThanOrEqual(MERCATOR_BOUND + 1e-6);
        expect(w / h).toBeCloseTo(16 / 9, 8);
    });

    it('fits centered extent in inscribe mode for viewport extents', () => {
        const view: [number, number, number, number] = [1000, 2000, 5000, 4000]; // 4000 x 2000
        const fit916 = fitCenteredAspectExtent(view, 9 / 16, 'inscribe', 0.92);
        const w = fit916[2] - fit916[0];
        const h = fit916[3] - fit916[1];
        expect((fit916[0] + fit916[2]) / 2).toBeCloseTo(3000, 6);
        expect((fit916[1] + fit916[3]) / 2).toBeCloseTo(3000, 6);
        expect(h).toBeCloseTo(2000 * 0.92, 6);
        expect(w / h).toBeCloseTo(9 / 16, 8);
    });

    it('preserves approximate area and center in preserve-area mode when switching ratio', () => {
        const prev: [number, number, number, number] = [10_000, 20_000, 12_000, 22_000]; // area = 4_000_000
        const next = fitCenteredAspectExtent(prev, 16 / 9, 'preserve-area');
        const w = next[2] - next[0];
        const h = next[3] - next[1];
        expect((next[0] + next[2]) / 2).toBeCloseTo(11_000, 6);
        expect((next[1] + next[3]) / 2).toBeCloseTo(21_000, 6);
        expect(w / h).toBeCloseTo(16 / 9, 8);
        expect(w * h).toBeCloseTo(4_000_000, 2);
    });

    it('computes exact integer pixel outputs across 1024/1536/2048 tiers', () => {
        expect(computeExpectedOutputSize(1024, 1)).toEqual({ width: 1024, height: 1024 });
        expect(computeExpectedOutputSize(1024, 9 / 16)).toEqual({ width: 576, height: 1024 });
        expect(computeExpectedOutputSize(1024, 3 / 4)).toEqual({ width: 768, height: 1024 });
        expect(computeExpectedOutputSize(1024, 4 / 3)).toEqual({ width: 1024, height: 768 });
        expect(computeExpectedOutputSize(1024, 16 / 9)).toEqual({ width: 1024, height: 576 });

        expect(computeExpectedOutputSize(1536, 9 / 16)).toEqual({ width: 864, height: 1536 });
        expect(computeExpectedOutputSize(1536, 16 / 9)).toEqual({ width: 1536, height: 864 });

        expect(computeExpectedOutputSize(2048, 3 / 4)).toEqual({ width: 1536, height: 2048 });
        expect(computeExpectedOutputSize(2048, 16 / 9)).toEqual({ width: 2048, height: 1152 });

        expect(computeExpectedOutputSize(2048, null, [0, 0, 1781, 2048])).toEqual({ width: 1781, height: 2048 });
    });

    it('formats simplified small integer ratios and falls back to decimal ratios', () => {
        expect(formatActualAspectRatio(1024, 1024)).toBe('1:1');
        expect(formatActualAspectRatio(1024, 576)).toBe('16:9');
        expect(formatActualAspectRatio(768, 1024)).toBe('3:4');
        expect(formatActualAspectRatio(1781, 2048)).toBe('0.87:1');
        expect(formatActualAspectRatio(0, 1024)).toBe('1:1');
    });
});
