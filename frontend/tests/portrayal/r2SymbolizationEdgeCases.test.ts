import { describe, expect, it } from 'vitest';
import {
    analyzeFieldValues,
    buildClassBreakDrafts,
    buildUniqueRuleDrafts,
    countRuleMatches,
    formatBreakNumber,
    sampleRampColors,
} from '@common/portrayal/classification';
import {
    createStyleDocument,
    deserializePresentation,
    PortrayalValidationError,
    serializePresentation,
} from '@common/portrayal/documents';
import { evaluateExpression, isSafeExpression } from '@common/portrayal/expressions';
import { resolvePresentation } from '@common/portrayal/resolve';

describe('R2-W5 portrayal classification, label expression & persistence edge cases', () => {
    it('handles all-equal, empty, null/NaN/Infinity, and clamped class counts cleanly', () => {
        const empty = buildClassBreakDrafts([null, undefined, Number.NaN, Number.POSITIVE_INFINITY, '']);
        expect(empty.rows).toEqual([]);
        expect(empty.nullCount).toBe(5);

        const allEqual = buildClassBreakDrafts([42, 42, 42, null], 'jenks', 5, 'viridis');
        expect(allEqual.rows).toHaveLength(1);
        expect(allEqual.rows[0]?.min).toBe(42);
        expect(allEqual.rows[0]?.max).toBe(43);
        expect(allEqual.nullCount).toBe(1);

        const clampedLow = buildClassBreakDrafts([1, 2, 3, 4, 5], 'equal-interval', 0, 'blues');
        expect(clampedLow.rows.length).toBe(2);
        const clampedHigh = buildClassBreakDrafts(
            Array.from({ length: 30 }, (_, i) => i),
            'quantile',
            99,
            'ylorrd',
        );
        expect(clampedHigh.rows.length).toBeLessThanOrEqual(12);

        expect(sampleRampColors('blues', 0)).toEqual([]);
        expect(sampleRampColors('blues', 1)).toHaveLength(1);
        expect(formatBreakNumber(Number.NaN)).toBe('0');
        expect(formatBreakNumber(0)).toBe('0');
    });

    it('preserves strict number vs string types and handles unmatched rules without drifting', () => {
        const analysis = analyzeFieldValues([1, '1', true, null, Number.NaN, '1']);
        expect(analysis.nullCount).toBe(2);
        expect(analysis.uniqueCount).toBe(3);

        const unique = buildUniqueRuleDrafts([1, '1', 'a', 'b', 'c'], 'pastel', { maxClasses: 2 });
        expect(unique.truncated).toBe(true);
        expect(unique.rows).toHaveLength(2);

        const counted = countRuleMatches([1, '1', 999, Number.NaN], 'unique', [
            { id: 'n1', value: '1', numeric: true, valueType: 'number', min: 0, max: 0, color: '#111111', title: '1', operator: '==' },
            { id: 's1', value: '1', numeric: false, valueType: 'string', min: 0, max: 0, color: '#222222', title: '"1"', operator: '==' },
        ]);
        expect(counted.counts).toEqual({ n1: 1, s1: 1 });
        expect(counted.unmatched).toBe(2);
    });

    it('evaluates label expressions safely for missing fields, division by zero, concat truncation, and blocked prototypes', () => {
        expect(evaluateExpression({ op: 'get', field: '__proto__' }, {})).toBeNull();
        expect(isSafeExpression({ op: 'get', field: 'constructor' })).toBe(false);
        expect(
            evaluateExpression(
                { op: 'coalesce', args: [{ op: 'get', field: 'missing' }, { op: 'literal', value: '' }, { op: 'literal', value: 'fallback' }] },
                {},
            ),
        ).toBe('fallback');
        expect(
            evaluateExpression(
                { op: '/', left: { op: 'literal', value: 10 }, right: { op: 'literal', value: 0 } },
                {},
            ),
        ).toBeNull();
        const longConcat = evaluateExpression(
            { op: 'concat', args: [{ op: 'literal', value: 'A'.repeat(5000) }] },
            {},
        );
        expect(typeof longConcat === 'string' && longConcat.length).toBe(4096);
    });

    it('tolerates unknown keys on v1 style docs while rejecting corrupt JSON, future versions, and NaN rule drift', () => {
        const doc = createStyleDocument({
            schemaVersion: 1,
            sourcePolicy: 'merge',
            symbolOverrides: { fillColor: '#2563eb' },
            unknownFutureHint: { ignored: true },
        });
        const roundTripped = deserializePresentation(serializePresentation(doc));
        expect(roundTripped.symbolOverrides.fillColor).toBe('#2563eb');
        expect((roundTripped as Record<string, unknown>).unknownFutureHint).toBeUndefined();

        expect(() => deserializePresentation('{corrupt-json')).toThrow(SyntaxError);
        expect(() => createStyleDocument({ schemaVersion: 99 })).toThrow(PortrayalValidationError);
        expect(() => createStyleDocument({ __proto__: {} } as any)).not.toThrow();
        const protoPayload = JSON.parse('{"__proto__":{"polluted":true}}');
        expect(() => createStyleDocument(protoPayload)).toThrow(PortrayalValidationError);

        // NaN unique rule value must never match via Map SameValueZero semantics
        const nanDoc = createStyleDocument({
            schemaVersion: 1,
            renderer: {
                type: 'unique',
                field: 'score',
                defaultSymbol: { fillColor: '#111111' },
                values: [{ value: 'ok', symbol: { fillColor: '#22c55e' } }],
            },
        });
        const resolved = resolvePresentation(nanDoc, { properties: { score: Number.NaN } });
        expect(resolved.symbol.fillColor).toBe('#111111');
    });
});
