/**
 * ChatInputBar.vue 实例逻辑（对话输入栏）
 */
import { computed, defineComponent, nextTick, onBeforeUnmount, ref, type ComputedRef, type Ref, type WritableComputedRef } from 'vue';
import { Compass, Layers3, SendHorizontal, Sparkles, Square } from '@lucide/vue';
import { useLocale } from '@common/app/useLocale';
import { BASEMAP_QUICK_GROUPS, type BasemapQuickCommand } from '@common/chat/constants/basemapQuickCommands';
import { GEOREF_QUICK_SKILL_ITEMS } from '@common/chat/skills/georefSkill';

export class Instance {
    public props: any;
    public emit: any;
    public t: any;
    public textareaRef: Ref<HTMLTextAreaElement | null>;
    public text: WritableComputedRef<string>;
    public sendDisabled: ComputedRef<boolean>;
    public quickOpen: Ref<boolean>;
    public skillOpen: Ref<boolean>;
    public quickGroups = BASEMAP_QUICK_GROUPS;
    public georefSkills = GEOREF_QUICK_SKILL_ITEMS;
    private onDocClick = (event: MouseEvent) => {
        if (!this.quickOpen.value && !this.skillOpen.value) return;
        const target = event.target as HTMLElement | null;
        if (!target?.closest?.('.chat-footer')) {
            this.quickOpen.value = false;
            this.skillOpen.value = false;
        }
    };

    get mapContextLabel() {
        return this.props.mapContextLabel;
    }

    constructor(props: any, emit: any) {
        this.props = props;
        this.emit = emit;
        const { t } = useLocale();
        this.t = t;

        this.textareaRef = ref<HTMLTextAreaElement | null>(null);
        this.quickOpen = ref(false);
        this.skillOpen = ref(false);
        if (typeof document !== 'undefined') document.addEventListener('click', this.onDocClick);
        onBeforeUnmount(() => {
            if (typeof document !== 'undefined') document.removeEventListener('click', this.onDocClick);
        });

        this.text = computed({
            get: () => props.modelValue,
            set: (v) => emit('update:modelValue', v),
        });

        this.sendDisabled = computed(() => props.disabled || !String(props.modelValue || '').trim());
    }

    public autoResize = () => {
        const el = this.textareaRef.value;
        if (!el) return;
        el.style.height = 'auto';
        el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
    };

    public onKeydown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
            if (this.quickOpen.value || this.skillOpen.value) {
                event.preventDefault();
                this.quickOpen.value = false;
                this.skillOpen.value = false;
                return;
            }
            if (this.props.isLoading) {
                event.preventDefault();
                this.emit('stop');
                return;
            }
        }
        if (event.key !== 'Enter') return;
        if (event.shiftKey) return;
        if (event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        this.submit();
    };

    public submit = () => {
        if (this.sendDisabled.value || this.props.isLoading) return;
        this.emit('send');
        void nextTick(this.autoResize);
    };

    public toggleQuick = () => {
        this.skillOpen.value = false;
        this.quickOpen.value = !this.quickOpen.value;
    };

    public toggleSkill = () => {
        this.quickOpen.value = false;
        this.skillOpen.value = !this.skillOpen.value;
    };

    public pickQuick = (cmd: BasemapQuickCommand) => {
        if (this.props.isLoading) return;
        this.quickOpen.value = false;
        this.emit('quick-command', cmd);
    };

    public pickSkill = (item: (typeof GEOREF_QUICK_SKILL_ITEMS)[number]) => {
        if (this.props.isLoading) return;
        this.skillOpen.value = false;
        this.emit('skill-prompt', this.t(item.promptKey));
    };
}

export default defineComponent({
    name: 'ChatInputBar',
    components: {
        Compass,
        Layers3,
        SendHorizontal,
        Sparkles,
        Square,
    },
    props: {
        modelValue: { type: String, default: '' },
        placeholder: { type: String, default: '' },
        disabled: { type: Boolean, default: false },
        isLoading: { type: Boolean, default: false },
        mapContextLabel: { type: String, default: '' },
    },
    emits: ['update:modelValue', 'send', 'stop', 'quick-command', 'skill-prompt'],
    setup(props, { emit }) {
        return new Instance(props, emit);
    },
});
