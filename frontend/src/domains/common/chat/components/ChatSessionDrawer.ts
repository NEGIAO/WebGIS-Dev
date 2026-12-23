/**
 * ChatSessionDrawer - 多会话管理悬浮抽屉实例层
 * 职责：会话列表排序、相对时间格式化、行内重命名、点击外部与 Esc 关闭。
 */
import {
    computed,
    defineComponent,
    nextTick,
    onBeforeUnmount,
    ref,
    watch,
    type ExtractPropTypes,
    type PropType,
    type SetupContext,
} from 'vue';
import { Check, History, Pencil, SquarePen, Trash2, X } from '@lucide/vue';
import { useLocale } from '@common/app/useLocale';

type EmitsType = ('close' | 'create' | 'switch' | 'rename' | 'delete')[];

const propDefine = {
    open: { type: Boolean, default: false },
    sessions: { type: Array as PropType<any[]>, default: () => [] },
    activeSessionId: { type: String, default: '' },
    disabled: { type: Boolean, default: false },
} as const;

export type ChatSessionDrawerProps = ExtractPropTypes<typeof propDefine>;

export default defineComponent({
    name: 'ChatSessionDrawer',
    components: { Check, History, Pencil, SquarePen, Trash2, X },
    props: propDefine,
    emits: ['close', 'create', 'switch', 'rename', 'delete'],
    setup(props, ctx) {
        return new Instance(props, ctx);
    },
});

export class Instance {
    public emit!: SetupContext<EmitsType>['emit'];
    public t!: ReturnType<typeof useLocale>['t'];
    public editingId = ref('');
    public editingTitle = ref('');
    public editInputRef = ref<HTMLInputElement | HTMLInputElement[] | null>(null);

    private onDocClick = (event: MouseEvent) => {
        if (!this.props.open) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest?.('.session-drawer') || target?.closest?.('[data-session-toggle]')) return;
        this.cancelRename();
        this.emit('close');
    };

    private onKeydown = (event: KeyboardEvent) => {
        if (!this.props.open) return;
        if (event.key === 'Escape' && !this.editingId.value) {
            event.stopPropagation();
            this.emit('close');
        }
    };

    public sortedSessions = computed(() =>
        [...(this.props.sessions || [])].sort((a, b) => (Number(b?.updatedAt) || 0) - (Number(a?.updatedAt) || 0)),
    );

    get open() {
        return this.props.open;
    }

    get activeSessionId() {
        return this.props.activeSessionId;
    }

    get disabled() {
        return this.props.disabled;
    }

    constructor(
        private props: ChatSessionDrawerProps,
        private ctx: SetupContext<EmitsType>,
    ) {
        this.emit = this.ctx.emit;
        this.t = useLocale().t;

        if (typeof document !== 'undefined') {
            document.addEventListener('click', this.onDocClick);
            document.addEventListener('keydown', this.onKeydown);
        }

        watch(
            () => this.props.open,
            (isOpen) => {
                if (!isOpen) this.cancelRename();
            },
        );

        onBeforeUnmount(() => {
            if (typeof document !== 'undefined') {
                document.removeEventListener('click', this.onDocClick);
                document.removeEventListener('keydown', this.onKeydown);
            }
        });
    }

    public getTurnCount = (session: any): number => {
        const list = Array.isArray(session?.messages) ? session.messages : [];
        return list.filter((m: any) => m?.role === 'user' && !m.isQuickCommand).length;
    };

    public formatRelative = (ts: unknown): string => {
        const value = Number(ts) || 0;
        if (!value) return '';
        const diffSec = Math.max(0, Math.floor((Date.now() - value) / 1000));
        if (diffSec < 60) return this.t('chat.justNow');
        if (diffSec < 3600) return this.t('chat.minutesAgo', { n: Math.floor(diffSec / 60) });
        if (diffSec < 86400) return this.t('chat.hoursAgo', { n: Math.floor(diffSec / 3600) });
        const d = new Date(value);
        return this.t('chat.monthDay', { m: d.getMonth() + 1, d: d.getDate() });
    };

    public onPickSession = (id: string) => {
        if (this.editingId.value) return;
        this.emit('switch', id);
    };

    public startRename = (session: any) => {
        this.editingId.value = String(session?.id || '');
        this.editingTitle.value = String(session?.title || '');
        void nextTick(() => {
            const raw = this.editInputRef.value;
            const input = Array.isArray(raw) ? raw[0] : raw;
            input?.focus();
            input?.select();
        });
    };

    public cancelRename = () => {
        this.editingId.value = '';
        this.editingTitle.value = '';
    };

    public commitRename = (id: string) => {
        const nextTitle = this.editingTitle.value.trim();
        if (nextTitle) {
            this.emit('rename', { id, title: nextTitle });
        }
        this.cancelRename();
    };

    public onEditKeydown = (event: KeyboardEvent, id: string) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            this.commitRename(id);
        } else if (event.key === 'Escape') {
            event.stopPropagation();
            this.cancelRename();
        }
    };
}
