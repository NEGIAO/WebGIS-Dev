/** Theme-aware single/multiple combobox with shared positioning and dismissal behavior. */
import { computed, defineComponent, nextTick, ref, watch, type PropType } from 'vue';
import { ChevronDown } from '@lucide/vue';
import { useAnchoredPosition } from '@common/composables/ui/useAnchoredPosition';
import { useFocusTrap } from '@common/composables/ui/useFocusTrap';
import { useDismissable } from '@common/composables/ui/useDismissable';
import { useLocale } from '@common/app/useLocale';
import { filterSelectOptions, nextEnabledOption, shouldShowSelectSearch, toggleSelectValue, type SelectOption } from './selectOptions';
import UiEmpty from './UiEmpty.vue';
export type ThemedSelectOption = SelectOption;
let selectSeq = 0;

export default defineComponent({
    name: 'ThemedSelect',
    components: { ChevronDown, UiEmpty },
    props: {
        modelValue: { type: [String, Number, Array] as PropType<string | number | Array<string | number>>, default: '' },
        options: { type: Array as PropType<SelectOption[]>, default: () => [] },
        placeholder: { type: String, default: '' },
        disabled: { type: Boolean, default: false },
        compact: { type: Boolean, default: false },
        ariaLabel: { type: String, default: '' },
        searchable: { type: Boolean, default: false },
        searchThreshold: { type: Number, default: 8 },
        multiple: { type: Boolean, default: false },
    },
    emits: ['update:modelValue', 'change'],
    setup(props, { emit }) {
        const { t } = useLocale();
        const open = ref(false);
        const root = ref<HTMLElement | null>(null);
        const menuRef = ref<HTMLElement | null>(null);
        const searchRef = ref<HTMLInputElement | null>(null);
        const query = ref('');
        const activeIndex = ref(-1);
        const menuId = `themed-select-menu-${++selectSeq}`;
        const optionId = (index: number) => `${menuId}-option-${index}`;
        const showSearch = computed(() => shouldShowSelectSearch(props.searchable, props.options.length, query.value, props.searchThreshold));
        const filteredOptions = computed(() => filterSelectOptions(props.options, showSearch.value ? query.value : ''));
        const selectedValues = computed(() => Array.isArray(props.modelValue) ? props.modelValue : [props.modelValue]);
        const isSelected = (option: SelectOption) => selectedValues.value.includes(option.value);
        const selectedLabel = computed(() => props.options.filter(isSelected).map((option) => option.label).join(', ') || props.placeholder);
        const activeOptionId = computed(() => open.value && activeIndex.value >= 0 ? optionId(activeIndex.value) : undefined);
        const { style: menuStyle, update: updateMenuPosition } = useAnchoredPosition(root, menuRef, { active: open, matchWidth: true, maxHeight: 300 });
        const closeMenu = () => { open.value = false; activeIndex.value = -1; query.value = ''; };
        useDismissable({ active: open, ignore: () => [root.value, menuRef.value], onDismiss: closeMenu });
        useFocusTrap(menuRef, { active: open, initialFocus: () => showSearch.value ? searchRef.value : menuRef.value });

        /** Choose an enabled option; multiple mode retains the open list for further selections. */
        function choose(option: SelectOption) {
            if (props.disabled || option.disabled) return;
            if (!props.multiple) {
                closeMenu();
                root.value?.querySelector('button')?.focus();
                if (option.value === props.modelValue) return;
                emit('update:modelValue', option.value);
                emit('change', option.value);
                return;
            }
            const value = toggleSelectValue(selectedValues.value.filter((item) => item !== ''), option.value);
            emit('update:modelValue', value);
            emit('change', value);
        }
        /** Open at the selected enabled item and focus the optional search field after render. */
        function openMenu() {
            if (props.disabled || !props.options.length) return;
            open.value = true;
            const selected = filteredOptions.value.findIndex((option) => isSelected(option) && !option.disabled);
            activeIndex.value = selected >= 0 ? selected : nextEnabledOption(filteredOptions.value, -1, 1);
            if (showSearch.value) void nextTick(() => searchRef.value?.focus());
        }
        const toggleMenu = () => open.value ? closeMenu() : openMenu();
        /** Handle list navigation without allowing a disabled entry to become active. */
        function onTriggerKeydown(event: KeyboardEvent) {
            if (props.disabled) return;
            const fromInput = event.target === searchRef.value;
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                if (!open.value) openMenu();
                else activeIndex.value = nextEnabledOption(filteredOptions.value, activeIndex.value, event.key === 'ArrowDown' ? 1 : -1);
            } else if (event.key === 'Home' || event.key === 'End') {
                if (!open.value || fromInput) return;
                event.preventDefault();
                activeIndex.value = nextEnabledOption(filteredOptions.value, -1, event.key === 'Home' ? 1 : -1);
            } else if (event.key === 'Enter' || (event.key === ' ' && !fromInput)) {
                event.preventDefault();
                if (!open.value) openMenu();
                else { const option = filteredOptions.value[activeIndex.value]; if (option) choose(option); }
            } else if (event.key === 'Escape' && open.value) {
                event.preventDefault();
                closeMenu();
                root.value?.querySelector('button')?.focus();
            } else if (event.key === 'Tab') closeMenu();
        }
        watch(query, () => { activeIndex.value = nextEnabledOption(filteredOptions.value, -1, 1); });
        watch(() => props.disabled, (disabled) => { if (disabled) closeMenu(); });
        watch(activeIndex, async (index) => {
            if (index < 0) return;
            await nextTick();
            menuRef.value?.querySelector<HTMLElement>(`#${optionId(index)}`)?.scrollIntoView({ block: 'nearest' });
        });
        watch([() => filteredOptions.value.length, showSearch], () => {
            if (open.value) void nextTick(() => updateMenuPosition());
        });
        return { t, open, root, menuRef, searchRef, query, showSearch, filteredOptions, menuStyle, activeIndex, activeOptionId, menuId, optionId, selectedLabel, isSelected, choose, toggleMenu, onTriggerKeydown };
    },
});
