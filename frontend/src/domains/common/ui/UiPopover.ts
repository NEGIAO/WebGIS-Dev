/** Anchored nonmodal popover: positioning, stacked dismissal, and focus restoration. */
import { computed, defineComponent, ref, type PropType } from 'vue';
import { useAnchoredPosition } from '@common/composables/ui/useAnchoredPosition';
import { useFocusTrap } from '@common/composables/ui/useFocusTrap';
import { useDismissable } from '@common/composables/ui/useDismissable';
export default defineComponent({
    name: 'UiPopover', inheritAttrs: false,
    props: { open: { type: Boolean, default: false }, anchor: { type: Object as PropType<HTMLElement | null>, default: null }, placement: { type: String as PropType<'bottom-start' | 'bottom-end' | 'top-start'>, default: 'bottom-start' }, matchWidth: { type: Boolean, default: false }, maxHeight: { type: Number, default: undefined }, ariaLabel: { type: String, default: '' }, role: { type: String, default: 'dialog' } },
    emits: ['update:open', 'close'],
    setup(props, { emit }) {
        const panel = ref<HTMLElement | null>(null);
        const anchor = computed(() => props.anchor);
        const active = computed(() => props.open);

        const close = () => { emit('update:open', false); emit('close'); };
        const { style } = useAnchoredPosition(anchor, panel, { active, placement: props.placement, matchWidth: props.matchWidth, maxHeight: props.maxHeight });
        useDismissable({ active, ignore: () => [anchor.value, panel.value], onDismiss: close });
        useFocusTrap(panel, { active });
        return { panel, style };
    },
});
