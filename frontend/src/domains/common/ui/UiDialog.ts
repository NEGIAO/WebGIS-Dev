/**
 * 功能名称：对话框原语（UiDialog）实例层
 * 日    期：2026-12-08（2026-12-23 视觉升级：支持 subtitle / tone / layer / #icon）
 *
 * 职责：只做「模态行为」——Teleport、焦点陷阱、滚动锁、Esc / 外部点击关闭、焦点归还；
 *      外观由 scoped 样式与插槽决定，不含任何业务逻辑。
 *
 * props：
 *   open            是否打开（配合 v-model:open）
 *   size            sm | md | lg，默认 sm（440px）
 *   title           标题；同时用于 aria-labelledby
 *   subtitle        可选副标题（展示在标题下方）
 *   tone            语义色调 default | brand | danger | warning，默认 default
 *   layer           弹窗层级 modal | modal-high，默认 modal（确认框用 modal-high）
 *   ariaLabel       无标题时的可访问名称
 *   closeOnOverlay  点击遮罩是否关闭，默认 true
 *   closeOnEsc      Esc 是否关闭，默认 true
 *   showClose       是否显示默认关闭按钮，默认 true（自定义头部时通常传 false）
 *   padded          内容区是否加内边距，默认 true（自带内边距的旧内容传 false）
 * emits：update:open / close
 */

import {
    computed,
    defineComponent,
    ref,
    type ComputedRef,
    type ExtractPropTypes,
    type PropType,
    type SetupContext,
} from 'vue';
import { X } from '@lucide/vue';
import { useLocale } from '@common/app/useLocale';
import { useFocusTrap } from '@common/composables/ui/useFocusTrap';
import { useScrollLock } from '@common/composables/ui/useScrollLock';
import { useDismissable } from '@common/composables/ui/useDismissable';

let dialogSeq = 0;

const propDefine = {
    open: { type: Boolean, default: false },
    size: { type: String as PropType<'sm' | 'md' | 'lg'>, default: 'sm' },
    title: { type: String, default: '' },
    subtitle: { type: String, default: '' },
    tone: { type: String as PropType<'default' | 'brand' | 'danger' | 'warning'>, default: 'default' },
    layer: { type: String as PropType<'modal' | 'modal-high'>, default: 'modal' },
    ariaLabel: { type: String, default: '' },
    closeOnOverlay: { type: Boolean, default: true },
    closeOnEsc: { type: Boolean, default: true },
    showClose: { type: Boolean, default: true },
    padded: { type: Boolean, default: true },
} as const;

export type UiDialogProps = ExtractPropTypes<typeof propDefine>;

type EmitsType = ['update:open', 'close'];

export default defineComponent({
    name: 'UiDialog',
    components: { X },
    props: propDefine,
    emits: ['update:open', 'close'],
    setup(props, ctx) {
        return new Instance(props, ctx);
    },
});

export class Instance {
    public dialogRef = ref<HTMLElement | null>(null);
    public titleId: string;
    public t: ReturnType<typeof useLocale>['t'];

    public open: ComputedRef<boolean>;
    public title: ComputedRef<string>;
    public subtitle: ComputedRef<string>;
    public ariaLabel: ComputedRef<string>;
    public showClose: ComputedRef<boolean>;
    public padded: ComputedRef<boolean>;
    public sizeClass: ComputedRef<string>;
    public dialogClasses: ComputedRef<string[]>;
    public layerClass: ComputedRef<string>;
    public labelledBy: ComputedRef<string | undefined>;
    public closeLabel: ComputedRef<string>;

    constructor(
        private props: UiDialogProps,
        private ctx: SetupContext<EmitsType>,
    ) {
        const { t } = useLocale();
        this.t = t;
        this.titleId = `ui-dialog-title-${++dialogSeq}`;

        this.open = computed(() => this.props.open);
        this.title = computed(() => this.props.title);
        this.subtitle = computed(() => this.props.subtitle);
        this.ariaLabel = computed(() => this.props.ariaLabel);
        this.showClose = computed(() => this.props.showClose);
        this.padded = computed(() => this.props.padded);
        this.sizeClass = computed(() => `is-${this.props.size}`);
        this.dialogClasses = computed(() => [`is-${this.props.size}`, `is-tone-${this.props.tone}`]);
        this.layerClass = computed(() => (this.props.layer === 'modal-high' ? 'is-high' : ''));
        this.labelledBy = computed(() => (this.props.title ? this.titleId : undefined));
        this.closeLabel = computed(() => this.t('dialog.close'));

        useScrollLock(this.open);
        useFocusTrap(this.dialogRef, { active: this.open });
        useDismissable({
            active: this.open,
            escape: () => this.props.closeOnEsc,
            outside: false,
            onDismiss: () => this.requestClose(),
        });
    }

    public requestClose = () => {
        this.ctx.emit('update:open', false);
        this.ctx.emit('close');
    };

    public onOverlayPointerDown = () => {
        if (this.props.closeOnOverlay) this.requestClose();
    };
}
