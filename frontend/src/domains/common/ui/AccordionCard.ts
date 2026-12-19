/**
 * 通用折叠卡片原语（AccordionCard）
 * ---------------------------------------------------------------------------
 * 供图层、绘制、样式、下载四个页签统一复用：
 * - 支持受控（v-model）与非受控（defaultOpen）两种模式；
 * - 内容区使用 v-show 保活（表单草稿、文件 input 引用、拖拽态切换零丢失）；
 * - 提供 #icon 与 #badge 插槽，让折叠态也能一眼读出关键状态摘要；
 * - 提供 card（独立玻璃白卡）与 soft（嵌套弱底分组）两种视觉变体。
 */
import { computed, defineComponent, ref, useId, type ExtractPropTypes, type PropType, type SetupContext } from 'vue';
import { ChevronDown } from '@lucide/vue';

const propDefine = {
    title: { type: String, required: true },
    modelValue: { type: Boolean as PropType<boolean | undefined>, default: undefined },
    defaultOpen: { type: Boolean, default: false },
    variant: { type: String as PropType<'card' | 'soft'>, default: 'card' },
    highlight: { type: Boolean, default: false },
} as const;

export type AccordionCardProps = ExtractPropTypes<typeof propDefine>;

export default defineComponent({
    name: 'AccordionCard',
    components: { ChevronDown },
    props: propDefine,
    emits: ['update:modelValue'],
    setup(props: AccordionCardProps, ctx: SetupContext<['update:modelValue']>) {
        const innerOpen = ref(props.defaultOpen);
        const bodyId = `acc-body-${useId()}`;

        const isOpen = computed<boolean>(() =>
            props.modelValue !== undefined ? props.modelValue : innerOpen.value
        );

        const toggle = (): void => {
            const next = !isOpen.value;
            if (props.modelValue === undefined) {
                innerOpen.value = next;
            }
            ctx.emit('update:modelValue', next);
        };

        return {
            bodyId,
            isOpen,
            toggle,
        };
    },
});
