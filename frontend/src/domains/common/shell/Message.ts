/**
 * Message.vue 实例逻辑（吐司岛消息组件）
 */
import { computed, defineComponent, onUnmounted, ref, toRef, watch, type PropType } from 'vue';
import { AlertTriangle, CheckCircle, Info, Soup } from '@lucide/vue';
import { globalMusicState } from '@common/music/services/globalMusicBridge';
import { useMessageIslandMotion } from '@common/shell/useMessageIslandMotion';
import { useLocale } from '@common/app/useLocale';

const COUNTDOWN_TICK_MS = 200;

export class Instance {
    public t: any;
    public clickCollapseMs: any;
    public handleCloseButtonClick: any;
    public handleItemClick: any;
    public isCollapsing: any;
    public pauseAllTimers: any;
    public resumeAllTimers: any;
    public cssVars: Record<string, string>;
    public isBelowTopBar = computed(
        () => globalMusicState.topBarMounted && globalMusicState.active,
    );
    public countdownSeconds = ref<Record<string, number>>({});
    private getRemainingMs: (id: any) => number | null;
    private countdownTimer: ReturnType<typeof globalThis.setInterval> | null = null;
    private messagesRef: any;

    constructor(props: any, emit: any) {
        const { t } = useLocale();
        this.t = t;

        const messagesRef = toRef(props, 'messages');
        this.messagesRef = messagesRef;
        const durationRef = toRef(props, 'duration');

        const {
            clickCollapseMs,
            getRemainingMs,
            handleCloseButtonClick,
            handleItemClick,
            isCollapsing,
            pauseAllTimers,
            resumeAllTimers,
        } = useMessageIslandMotion({
            messagesRef,
            durationRef,
            onClose: (id) => emit('close', id),
        });

        this.clickCollapseMs = clickCollapseMs;
        this.getRemainingMs = getRemainingMs;
        this.handleCloseButtonClick = handleCloseButtonClick;
        this.handleItemClick = handleItemClick;
        this.isCollapsing = isCollapsing;
        this.pauseAllTimers = pauseAllTimers;
        this.resumeAllTimers = resumeAllTimers;

        this.cssVars = {
            '--toast-collapse-duration': `${clickCollapseMs}ms`,
        };

        watch(
            messagesRef,
            () => {
                this.syncCountdownTicker();
            },
            { immediate: true, deep: true },
        );

        onUnmounted(() => {
            this.stopCountdownTicker();
        });
    }

    private hasCountdownMessage(): boolean {
        const list = this.messagesRef?.value ?? [];
        return list.some(
            (msg: any) =>
                Array.isArray(msg?.actions) &&
                msg.actions.some((action: any) => action?.showCountdown === true),
        );
    }

    private refreshCountdowns(): void {
        const list = this.messagesRef?.value ?? [];
        const next: Record<string, number> = {};
        for (const msg of list) {
            if (!msg?.id) continue;
            const hasCountdown =
                Array.isArray(msg?.actions) &&
                msg.actions.some((action: any) => action?.showCountdown === true);
            if (!hasCountdown) continue;
            const remainingMs = this.getRemainingMs(msg.id);
            if (remainingMs !== null) {
                next[msg.id] = Math.max(0, Math.ceil(remainingMs / 1000));
            } else if (this.isCollapsing(msg.id)) {
                next[msg.id] = 0;
            } else if (Number.isFinite(msg?.duration) && msg.duration > 0) {
                next[msg.id] = Math.max(0, Math.ceil(msg.duration / 1000));
            }
        }
        this.countdownSeconds.value = next;
    }

    private stopCountdownTicker(): void {
        if (this.countdownTimer !== null) {
            globalThis.clearInterval(this.countdownTimer);
            this.countdownTimer = null;
        }
    }

    private syncCountdownTicker(): void {
        if (!this.hasCountdownMessage()) {
            this.stopCountdownTicker();
            if (Object.keys(this.countdownSeconds.value).length > 0) {
                this.countdownSeconds.value = {};
            }
            return;
        }
        this.refreshCountdowns();
        if (this.countdownTimer === null) {
            this.countdownTimer = globalThis.setInterval(() => {
                this.refreshCountdowns();
            }, COUNTDOWN_TICK_MS);
        }
    }

    public hasActions = (item: any): boolean => {
        return Array.isArray(item?.actions) && item.actions.length > 0;
    };

    public formatActionLabel = (item: any, action: any): string => {
        const label = String(action?.label ?? '');
        if (!action?.showCountdown) return label;
        const sec = this.countdownSeconds.value[item?.id];
        return Number.isFinite(sec) ? `${label} (${sec}s)` : label;
    };

    public handleActionClick = (item: any, action: any): void => {
        if (this.isCollapsing(item?.id)) return;
        try {
            action?.onClick?.();
        } finally {
            this.handleCloseButtonClick(item?.id);
        }
    };

    public resolveVisualType = (type: any) => {
        if (type === 'soup') return 'info';
        return type;
    };

    public shouldShowTitle = (item: any) => {
        return item?.showTitle !== false && item?.type !== 'soup';
    };

    public getTypeTitle = (type: any) => {
        if (type === 'success') return this.t('message.types.success');
        if (type === 'error') return this.t('message.types.error');
        if (type === 'warning') return this.t('message.types.warning');
        if (type === 'soup') return this.t('message.types.soup');
        return this.t('message.types.info');
    };

    public escapeHtml = (input: any) => {
        return String(input)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    };

    public formatTextWithFonts = (text: any) => {
        const safeText = String(text ?? '');
        return safeText.replace(/([a-zA-Z]+)|([\u4E00-\u9FFF]+)|(.)/g, (match, en, zh) => {
            if (en) {
                return `<span class="toast-text-en">${this.escapeHtml(en)}</span>`;
            }
            if (zh) {
                return `<span class="toast-text-zh">${this.escapeHtml(zh)}</span>`;
            }
            return this.escapeHtml(match);
        });
    };
}

export default defineComponent({
    name: 'Message',
    components: {
        AlertTriangle,
        CheckCircle,
        Info,
        Soup,
    },
    props: {
        messages: {
            type: Array as PropType<any[]>,
            default: () => [],
        },
        queued: {
            type: Array as PropType<any[]>,
            default: () => [],
        },
        position: {
            type: String,
            default: 'top-right',
        },
        duration: {
            type: Number,
            default: 3000,
        },
    },
    emits: ['close'],
    setup(props, { emit }) {
        return new Instance(props, emit);
    },
});
