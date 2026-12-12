/** Menu behavior wrapper for slotted command buttons, including roving keyboard focus. */
import { defineComponent, nextTick, ref, watch, type CSSProperties, type PropType } from 'vue';
export default defineComponent({
    name: 'UiMenu',
    props: { active: { type: Boolean, default: true }, as: { type: String, default: 'div' }, initialFocus: { type: Boolean, default: true }, selector: { type: String, default: 'button:not(:disabled), [role="menuitem"]:not([aria-disabled="true"])' }, ariaLabel: { type: String, default: '' }, style: { type: [Object, String, Array] as PropType<CSSProperties | string | Array<CSSProperties | string>>, default: undefined } },
    setup(props) {
        const root = ref<HTMLElement | null>(null);
        const items = () => Array.from(root.value?.querySelectorAll<HTMLElement>(props.selector) || []).filter((item) => item.offsetParent !== null);
        const focus = (index: number) => { const all = items(); all.forEach((item, current) => { item.tabIndex = current === index ? 0 : -1; item.setAttribute('role', 'menuitem'); }); all[index]?.focus(); };
        watch(() => props.active, async (active) => { if (active && props.initialFocus) { await nextTick(); focus(0); } }, { immediate: true });
        const onKeydown = (event: KeyboardEvent) => {
            if ((event.target as HTMLElement | null)?.matches('input, textarea, select')) return;
            const all = items();
            const current = all.indexOf(document.activeElement as HTMLElement);
            let next: number;
            if (event.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % all.length;
            else if (event.key === 'ArrowUp') next = current <= 0 ? all.length - 1 : current - 1;
            else if (event.key === 'Home') next = 0;
            else if (event.key === 'End') next = all.length - 1;
            else return;
            if (all.length) { event.preventDefault(); focus(next); }
        };
        return { root, onKeydown };
    },
});
