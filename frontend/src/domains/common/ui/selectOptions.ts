/** Shared option filtering, keyboard navigation, and selection for comboboxes. */
export interface SelectOption { value: string | number; label: string; disabled?: boolean; group?: string }

/** Preserve option ordering and group labels while filtering by visible label or value. */
export function filterSelectOptions(options: SelectOption[], query: string): SelectOption[] {
    const needle = query.trim().toLocaleLowerCase();
    return needle ? options.filter((option) => `${option.label} ${option.value} ${option.group || ''}`.toLocaleLowerCase().includes(needle)) : options;
}

/** Move by one enabled option, wrapping at either end; return -1 when all are disabled. */
export function nextEnabledOption(options: SelectOption[], current: number, direction: number): number {
    const count = options.length;
    if (!count) return -1;
    let index = current < 0 ? (direction > 0 ? -1 : 0) : current;
    for (let step = 0; step < count; step += 1) {
        index = (index + direction + count) % count;
        if (!options[index]?.disabled) return index;
    }
    return -1;
}

/** Toggle a value without mutating the caller's selection array. */
export function toggleSelectValue(values: Array<string | number>, value: string | number): Array<string | number> {
    return values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
}

/** Only show combobox search when searchable and options reach threshold (or query is active). */
export function shouldShowSelectSearch(searchable: boolean, optionCount: number, query = '', threshold = 8): boolean {
    if (!searchable) return false;
    if (query.trim().length > 0) return true;
    return optionCount >= Math.max(1, threshold);
}
