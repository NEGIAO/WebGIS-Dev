import { describe, expect, it } from 'vitest';
import {
    analyzeFieldValues,
    buildClassBreakDrafts,
    buildLegend,
    buildRampGradientCss,
    buildUniqueRuleDrafts,
    countRuleMatches,
    createStyleDocument,
    MAX_UNIQUE_CLASSES,
    normalizeRenderer,
    recolorRuleDrafts,
    resolvePresentation,
    sampleRampColors,
} from '../../src/domains/common/portrayal';

describe('portrayal classification engine', () => {
    it('samples qualitative and sequential color ramps cleanly', () => {
        const qual = sampleRampColors('pastel', 15);
        expect(qual).toHaveLength(15);
        expect(qual.every((c) => /^#[0-9a-f]{6}$/i.test(c))).toBe(true);

        const seq = sampleRampColors('blues', 5);
        expect(seq).toHaveLength(5);
        expect(seq[0]).not.toBe(seq[4]);

        const rev = sampleRampColors('blues', 5, true);
        expect(rev[0]).toBe(seq[4]);
        expect(buildRampGradientCss('blues', true)).toContain('linear-gradient');
    });

    it('analyzes mixed field values and builds unique drafts with counts and truncation', () => {
        const values = ['湿润区', '干旱区', '湿润区', '高寒区', '干旱区', '湿润区', null, ''];
        const stats = analyzeFieldValues(values);
        expect(stats.total).toBe(8);
        expect(stats.nullCount).toBe(2);
        expect(stats.uniqueCount).toBe(3);
        expect(stats.isMostlyNumeric).toBe(false);

        const draft = buildUniqueRuleDrafts(values, 'classic');
        expect(draft.rows).toHaveLength(3);
        expect(draft.rows[0].value).toBe('湿润区');
        expect(draft.counts[draft.rows[0].id]).toBe(3);
        expect(draft.nullCount).toBe(2);
        expect(draft.truncated).toBe(false);

        const truncated = buildUniqueRuleDrafts(['a', 'b', 'c', 'd'], 'pastel', { maxClasses: 2 });
        expect(truncated.rows).toHaveLength(2);
        expect(truncated.truncated).toBe(true);
    });

    it('builds valid monotonic class breaks for quantile, equal-interval, and jenks', () => {
        const values = [1, 2, 3, 4, 5, 10, 12, 15, 40, 80, 100, null];
        for (const method of ['quantile', 'equal-interval', 'jenks'] as const) {
            const draft = buildClassBreakDrafts(values, method, 4, 'viridis');
            expect(draft.rows.length).toBeGreaterThanOrEqual(2);
            expect(draft.nullCount).toBe(1);
            // Must satisfy normalizeRenderer strictly increasing & non-overlapping constraint
            const normalized = normalizeRenderer({
                type: 'class-breaks',
                field: 'score',
                breaks: draft.rows.map((r) => ({ min: r.min, max: r.max, title: r.title, symbol: { fillColor: r.color } })),
            });
            expect(normalized.type).toBe('class-breaks');
            const summary = countRuleMatches(values, 'class-breaks', draft.rows);
            const matchedTotal = Object.values(summary.counts).reduce((a, b) => a + b, 0);
            expect(matchedTotal + summary.unmatched).toBe(values.length);
            expect(summary.unmatched).toBe(1);
        }
    });

    it('handles constant numeric fields and empty arrays gracefully', () => {
        const constant = buildClassBreakDrafts([7, 7, 7], 'quantile', 5, 'greens');
        expect(constant.rows).toHaveLength(1);
        expect(constant.rows[0].min).toBe(7);
        expect(constant.rows[0].max).toBe(8);

        const empty = buildClassBreakDrafts([null, 'abc'], 'jenks', 4, 'blues');
        expect(empty.rows).toHaveLength(0);
    });

    it('preserves boolean unique values and counts them accurately', () => {
        const values = [true, false, true, true, null];
        const draft = buildUniqueRuleDrafts(values, 'classic');
        expect(draft.rows).toHaveLength(2);
        const trueRow = draft.rows.find((r) => r.value === 'true');
        const falseRow = draft.rows.find((r) => r.value === 'false');
        expect(trueRow?.valueType).toBe('boolean');
        expect(falseRow?.valueType).toBe('boolean');

        const summary = countRuleMatches(values, 'unique', draft.rows);
        expect(summary.counts[trueRow!.id]).toBe(3);
        expect(summary.counts[falseRow!.id]).toBe(1);
        expect(summary.unmatched).toBe(1);
    });

    it('stabilizes jenks breaks for large-offset small-spread series', () => {
        const base = 1700000000000;
        const values = [base + 1, base + 2, base + 3, base + 100, base + 101, base + 102];
        const draft = buildClassBreakDrafts(values, 'jenks', 2, 'blues');
        expect(draft.rows).toHaveLength(2);
        expect(draft.rows[0].max).toBe(base + 100);
        expect(draft.counts[draft.rows[0].id]).toBe(3);
        expect(draft.counts[draft.rows[1].id]).toBe(3);
    });

    it('recolors existing rule rows without altering titles or values', () => {
        const rows = [
            { id: '1', value: 'A', title: '自定义A', color: '#000000' },
            { id: '2', value: 'B', title: '自定义B', color: '#000000' },
        ];
        const recolored = recolorRuleDrafts(rows, 'vivid', true);
        expect(recolored[0].title).toBe('自定义A');
        expect(recolored[1].title).toBe('自定义B');
        expect(recolored[0].color).not.toBe('#000000');
        expect(recolored[0].color).not.toBe(recolored[1].color);
    });

    it('supports high-cardinality unique values (e.g. 2853 county names) without truncating at 60 or 256', () => {
        const counties = Array.from({ length: 2853 }, (_, i) => `区县_${i}`);
        const draft = buildUniqueRuleDrafts(counties, 'pastel');
        expect(draft.rows).toHaveLength(2853);
        expect(draft.truncated).toBe(false);
        expect(MAX_UNIQUE_CLASSES).toBeGreaterThanOrEqual(2853);

        const doc = createStyleDocument({
            schemaVersion: 1,
            sourcePolicy: 'merge',
            renderer: {
                type: 'unique',
                field: '区县名',
                defaultSymbol: { fillColor: '#94a3b8' },
                values: draft.rows.map((r) => ({
                    value: r.value,
                    title: r.title,
                    symbol: { fillColor: r.color, strokeColor: r.color },
                })),
            },
        });
        expect(doc.renderer.type).toBe('unique');
        if (doc.renderer.type === 'unique') {
            expect(doc.renderer.values).toHaveLength(2853);
        }

        // Verify the last county resolves to its assigned color, not the gray default
        const last = draft.rows[2852];
        const resolvedLast = resolvePresentation(doc, { properties: { 区县名: last.value } });
        expect(resolvedLast.symbol.fillColor).toBe(last.color);
        expect(resolvedLast.symbol.fillColor).not.toBe('#94a3b8');

        // Verify buildLegend runs cleanly in O(N) without cloning the whole document per rule
        const legend = buildLegend(doc);
        expect(legend).toHaveLength(2854); // 2853 + default
    });
});
