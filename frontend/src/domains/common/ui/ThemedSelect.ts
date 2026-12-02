/**
 * 系统主题下拉控件：替代浏览器原生 <select>。
 * 选项由调用方提供，不读取 DOM / 不使用浏览器默认列表弹层。
 *
 * 可访问性（V3.7.12）：触发按钮为 combobox（aria-haspopup / aria-expanded /
 * aria-controls / aria-activedescendant），菜单 role="listbox"，选项 role="option"；
 * 支持 ↑/↓/Home/End 移动、Enter/Space 选中、Esc 关闭。
 */
import { computed, defineComponent, nextTick, onBeforeUnmount, onMounted, ref, watch, type PropType } from 'vue';
import { ChevronDown } from '@lucide/vue';

export interface ThemedSelectOption {
    value: string | number;
    label: string;
}

let _selectSeq = 0;

export default defineComponent({
    name: 'ThemedSelect',
    components: { ChevronDown },
    props: {
        modelValue: { type: [String, Number] as PropType<string | number>, default: '' },
        options: { type: Array as PropType<ThemedSelectOption[]>, default: () => [] },
        placeholder: { type: String, default: '' },
        disabled: { type: Boolean, default: false },
        compact: { type: Boolean, default: false },
        ariaLabel: { type: String, default: '' },
    },
    emits: ['update:modelValue', 'change'],
    setup(props, { emit }) {
        const open = ref(false);
        const root = ref<HTMLElement | null>(null);
        /** Teleport 后的菜单节点与 fixed 定位样式 */
        const menuRef = ref<HTMLElement | null>(null);
        const menuStyle = ref<Record<string, string>>({});
        const activeIndex = ref(-1);
        _selectSeq += 1;
        const menuId = `themed-select-menu-${_selectSeq}`;
        const optionId = (index: number) => `${menuId}-option-${index}`;

        const selectedIndex = computed(() =>
            props.options.findIndex((option) => option.value === props.modelValue)
        );
        const selectedLabel = computed(() => {
            const matched = props.options[selectedIndex.value];
            return matched ? matched.label : (props.placeholder || '');
        });
        const activeOptionId = computed(() =>
            open.value && activeIndex.value >= 0 ? optionId(activeIndex.value) : undefined
        );

        function choose(option: ThemedSelectOption) {
            if (props.disabled) return;
            open.value = false;
            activeIndex.value = -1;
            if (option.value === props.modelValue) return;
            emit('update:modelValue', option.value);
            emit('change', option.value);
        }

        function chooseActive() {
            const option = props.options[activeIndex.value];
            if (option) choose(option);
        }

        /**
         * 计算 Teleport 菜单的 fixed 坐标。
         * 下方空间不足时翻转到触发按钮上方；左右夹取到视口内，避免弹层越界。
         * 视口过矮（两侧都放不下）时把菜单高度压到可用空间内——否则夹取 top 会把菜单顶回
         * 触发按钮上方，弹层直接盖住按钮，用户看不到当前选中项。
         * @param actualHeight 渲染后的真实菜单高度（取 scrollHeight，不受 max-height 截断）；缺省时按选项数估算
         */
        function computeMenuStyle(actualHeight?: number): Record<string, string> {
            const triggerRect = root.value?.getBoundingClientRect();
            if (!triggerRect) return {};
            const viewportH = window.innerHeight || document.documentElement.clientHeight;
            const viewportW = window.innerWidth || document.documentElement.clientWidth;
            const margin = 8;
            const gap = 4;
            const maxMenuHeight = 260;
            /** 矮视口下的最小可见高度：约 3 个选项，再小就失去可用性 */
            const minMenuHeight = 96;
            const desiredHeight = Math.min(
                actualHeight || props.options.length * 32 + 8,
                maxMenuHeight,
            );
            // 可用空间扣掉与触发按钮之间的 gap，避免贴边时仍压住按钮
            const spaceBelow = viewportH - triggerRect.bottom - margin - gap;
            const spaceAbove = triggerRect.top - margin - gap;
            // 优先下方；下方放不下时，仅当上方也放不下才退到空间更大的一侧
            const placeBelow = spaceBelow >= desiredHeight
                || (spaceAbove < desiredHeight && spaceBelow >= spaceAbove);
            const menuHeight = Math.max(
                Math.min(desiredHeight, placeBelow ? spaceBelow : spaceAbove),
                minMenuHeight,
            );
            const rawTop = placeBelow
                ? triggerRect.bottom + gap
                : triggerRect.top - menuHeight - gap;
            const top = Math.max(margin, Math.min(rawTop, viewportH - menuHeight - margin));
            const left = Math.max(
                margin,
                Math.min(triggerRect.left, viewportW - triggerRect.width - margin),
            );
            return {
                position: 'fixed',
                top: `${top}px`,
                left: `${left}px`,
                width: `${triggerRect.width}px`,
                maxHeight: `${menuHeight}px`,
            };
        }

        /**
         * 渲染后按真实菜单高度精修坐标；滚动 / 缩放时用触发按钮新位置重算。
         * 取 scrollHeight 而非 offsetHeight：后者已被 max-height 截断，矮视口下会把
         * 「可用高度」越算越小，视口恢复后菜单无法再长回原高度。
         */
        async function refreshMenuPosition() {
            if (!open.value) return;
            await nextTick();
            menuStyle.value = computeMenuStyle(menuRef.value?.scrollHeight);
        }

        function openMenu() {
            if (props.disabled || !props.options.length) return;
            // 先落坐标再展开，避免 Teleport 首帧出现在 (0,0)
            menuStyle.value = computeMenuStyle();
            open.value = true;
            activeIndex.value = selectedIndex.value >= 0 ? selectedIndex.value : 0;
        }

        function closeMenu() {
            open.value = false;
            activeIndex.value = -1;
        }

        function toggleMenu() {
            if (open.value) closeMenu();
            else openMenu();
        }

        /** 按步长移动高亮项（首尾循环）；未打开时先展开再定位。 */
        function moveActive(step: number) {
            if (!open.value) {
                openMenu();
                return;
            }
            const total = props.options.length;
            if (!total) return;
            const current = activeIndex.value;
            const next = current < 0 ? (step > 0 ? 0 : total - 1) : (current + step + total) % total;
            activeIndex.value = next;
        }

        function onTriggerKeydown(event: KeyboardEvent) {
            if (props.disabled) return;
            switch (event.key) {
                case 'ArrowDown':
                    event.preventDefault();
                    moveActive(1);
                    break;
                case 'ArrowUp':
                    event.preventDefault();
                    moveActive(-1);
                    break;
                case 'Home':
                    if (!open.value) return;
                    event.preventDefault();
                    activeIndex.value = 0;
                    break;
                case 'End':
                    if (!open.value) return;
                    event.preventDefault();
                    activeIndex.value = props.options.length - 1;
                    break;
                case 'Enter':
                case ' ':
                    event.preventDefault();
                    if (open.value) chooseActive();
                    else openMenu();
                    break;
                case 'Escape':
                    if (!open.value) return;
                    event.preventDefault();
                    closeMenu();
                    break;
                case 'Tab':
                    closeMenu();
                    break;
                default:
                    break;
            }
        }

        /** 打开时把高亮项滚进可视区，长列表键盘导航才不会看不到当前项。 */
        watch(activeIndex, async (index) => {
            if (index < 0) return;
            await nextTick();
            // 菜单已 Teleport 到 body，不再是 root 的后代
            const node = menuRef.value?.querySelector<HTMLElement>(`#${optionId(index)}`);
            node?.scrollIntoView({ block: 'nearest' });
        });

        /** Teleport 渲染完成后按真实高度精修一次位置（估算高度仅用于首帧）。 */
        watch(open, (isOpen) => {
            if (isOpen) void refreshMenuPosition();
        });

        watch(
            () => props.disabled,
            (disabled) => {
                if (disabled) closeMenu();
            }
        );

        function onDocumentPointerDown(event: PointerEvent) {
            if (!open.value) return;
            const target = event.target;
            // 菜单 Teleport 后不在 root 内：两处都要排除，否则点选项会先被判定为外部点击
            if (target instanceof Node && (root.value?.contains(target) || menuRef.value?.contains(target))) return;
            closeMenu();
        }

        /** 宿主面板滚动 / 窗口缩放时跟随触发按钮重定位；菜单自身滚动不触发重算。 */
        function onViewportChange(event?: Event) {
            if (!open.value) return;
            if (event?.target && menuRef.value?.contains(event.target as Node)) return;
            void refreshMenuPosition();
        }

        onMounted(() => {
            document.addEventListener('pointerdown', onDocumentPointerDown, true);
            window.addEventListener('scroll', onViewportChange, true);
            window.addEventListener('resize', onViewportChange);
        });
        onBeforeUnmount(() => {
            document.removeEventListener('pointerdown', onDocumentPointerDown, true);
            window.removeEventListener('scroll', onViewportChange, true);
            window.removeEventListener('resize', onViewportChange);
        });

        return {
            open,
            root,
            menuRef,
            menuStyle,
            activeIndex,
            activeOptionId,
            menuId,
            optionId,
            selectedLabel,
            choose,
            toggleMenu,
            onTriggerKeydown,
        };
    },
});
