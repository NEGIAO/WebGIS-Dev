import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { calculateAnchoredPosition } from '../../src/domains/common/composables/ui/useAnchoredPosition';
import { filterSelectOptions, nextEnabledOption, shouldShowSelectSearch, toggleSelectValue } from '../../src/domains/common/ui/selectOptions';

describe('global UI stacking contract', () => {
    it('keeps fullscreen accounts below modal dialogs, teleported lists and toast messages', () => {
        const css = readFileSync(new URL('../../src/assets/theme.css', import.meta.url), 'utf8');
        const level = (name: string) => Number(css.match(new RegExp('--z-' + name + ':[ ]*([0-9]+)'))?.[1]);
        expect(level('fullscreen-panel')).toBeLessThan(level('modal'));
        expect(level('modal-high')).toBeLessThan(level('overlay-top'));
        expect(level('overlay-top')).toBeLessThan(level('toast'));
        const home = readFileSync(new URL('../../src/app/HomeView.vue', import.meta.url), 'utf8');
        expect(home).toContain('z-index: var(--z-fullscreen-panel)');
        expect(home).not.toContain('z-index: 5001');
    });
});

describe('anchored popover geometry', () => {
    it('flips above when the lower viewport edge cannot fit the list', () => {
        const style = calculateAnchoredPosition({ left: 20, right: 120, top: 200, bottom: 230, width: 100 }, { width: 160, height: 120 }, { width: 400, height: 250 });
        expect(style.top).toBe('76px');
        expect(style.maxHeight).toBe('120px');
    });
    it('clamps oversized panels and preserves right-aligned placement', () => {
        const style = calculateAnchoredPosition({ left: 350, right: 390, top: 20, bottom: 40, width: 40 }, { width: 200, height: 80 }, { width: 400, height: 300 }, { placement: 'bottom-end' });
        expect(style.left).toBe('190px');
        expect(style.width).toBe('200px');
        const narrow = calculateAnchoredPosition({ left: 0, right: 600, top: 20, bottom: 40, width: 600 }, { width: 600, height: 80 }, { width: 300, height: 200 }, { matchWidth: true });
        expect(narrow.left).toBe('8px');
        expect(narrow.width).toBe('284px');
    });
    it('limits panel height to available space rather than covering its anchor', () => {
        const style = calculateAnchoredPosition({ left: 10, right: 100, top: 70, bottom: 100, width: 90 }, { width: 120, height: 500 }, { width: 300, height: 160 });
        expect(style.top).toBe('8px');
        expect(style.maxHeight).toBe('58px');
    });
    it('does not cap tall popovers at 320px when viewport space is available and maxHeight is omitted', () => {
        const style = calculateAnchoredPosition({ left: 20, right: 140, top: 10, bottom: 44, width: 120 }, { width: 280, height: 460 }, { width: 1280, height: 900 });
        expect(style.top).toBe('48px');
        expect(style.maxHeight).toBe('460px');
    });
});

describe('combobox options', () => {
    const options = [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta', disabled: true }, { value: 'c', label: 'Gamma', group: 'Zone' }];
    it('skips disabled entries in both directions and wraps at boundaries', () => {
        expect(nextEnabledOption(options, 0, 1)).toBe(2);
        expect(nextEnabledOption(options, 2, -1)).toBe(0);
        expect(nextEnabledOption(options, 2, 1)).toBe(0);
        expect(nextEnabledOption([{ value: 'x', label: 'X', disabled: true }], -1, 1)).toBe(-1);
    });
    it('filters by labels, value and group without mutating original options', () => {
        expect(filterSelectOptions(options, 'ZONE')).toEqual([options[2]]);
        expect(filterSelectOptions(options, ' alpha ')).toEqual([options[0]]);
        expect(options).toHaveLength(3);
    });
    it('multiple selection toggles immutably', () => {
        const selected = ['a'];
        expect(toggleSelectValue(selected, 'c')).toEqual(['a', 'c']);
        expect(toggleSelectValue(selected, 'a')).toEqual([]);
        expect(selected).toEqual(['a']);
    });
    it('shows search only when searchable and options reach threshold or query is active', () => {
        expect(shouldShowSelectSearch(false, 20, '')).toBe(false);
        expect(shouldShowSelectSearch(true, 0, '')).toBe(false);
        expect(shouldShowSelectSearch(true, 7, '')).toBe(false);
        expect(shouldShowSelectSearch(true, 8, '')).toBe(true);
        expect(shouldShowSelectSearch(true, 3, 'abc')).toBe(true);
    });
});
