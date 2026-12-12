/** Accessible tab list with keyboard navigation and disabled-tab skipping. */
import { defineComponent, ref, type PropType } from 'vue';
export interface UiTab { value: string | number; label: string; disabled?: boolean }
export default defineComponent({
    name: 'UiTabs', props: { modelValue: { type: [String, Number], required: true }, options: { type: Array as PropType<UiTab[]>, default: () => [] }, ariaLabel: { type: String, required: true } }, emits: ['update:modelValue'],
    setup(props, { emit }) {
        const root = ref<HTMLElement | null>(null);
        const select = (index: number) => { const option = props.options[index]; if (!option || option.disabled) return; emit('update:modelValue', option.value); root.value?.querySelectorAll<HTMLButtonElement>('button')[index]?.focus(); };
        const onKeydown = (event: KeyboardEvent) => {
            const enabled = props.options.map((option, index) => option.disabled ? -1 : index).filter((index) => index >= 0);
            const current = enabled.indexOf(props.options.findIndex((option) => option.value === props.modelValue));
            let next: number | undefined;
            if (event.key === 'ArrowRight') next = enabled[(current + 1) % enabled.length];
            else if (event.key === 'ArrowLeft') next = enabled[(current - 1 + enabled.length) % enabled.length];
            else if (event.key === 'Home') next = enabled[0];
            else if (event.key === 'End') next = enabled.at(-1);
            if (next !== undefined) { event.preventDefault(); select(next); }
        };
        return { root, select, onKeydown };
    },
});
