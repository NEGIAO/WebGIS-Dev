/**
 * 功能名称：对话框原语（UiDialog）实例层
 * 日    期：2026-12-08
 *
 * 职责：只做「模态行为」——Teleport、焦点陷阱、滚动锁、Esc / 外部点击关闭、焦点归还；
 *      外观由 scoped 样式与插槽决定，不含任何业务逻辑。
 *
 * 与既有弹窗的关系：
 *   项目原有 19 个自建 overlay 各自实现遮罩与关闭，但 0 处有焦点管理、仅 1 处处理 Esc。
 *   迁移到本组件后，这些行为由 ui/composables 的三个 hook 统一提供。
 *
 * 用法：
 *   <UiDialog v-model:open="visible" title="图层属性" size="md" @close="onClose">
 *     <p>内容</p>
 *     <template #footer><button>确定</button></template>
 *   </UiDialog>
 *
 * props：
 *   open            是否打开（配合 v-model:open）
 *   size            sm | md | lg，默认 sm（440px）
 *   title           标题；同时用于 aria-labelledby
 *   ariaLabel       无标题时的可访问名称
 *   closeOnOverlay  点击遮罩是否关闭，默认 true
 *   closeOnEsc      Esc 是否关闭，默认 true
 *   showClose       是否显示默认关闭按钮，默认 true（自定义头部时通常传 false）
 *   padded          内容区是否加 16px 内边距，默认 true（自带内边距的旧内容传 false）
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

/** 标题 id 自增序号：保证同页多个对话框的 aria-labelledby 唯一 */
let dialogSeq = 0;

const propDefine = {
    open: { type: Boolean, default: false },
    size: { type: String as PropType<'sm' | 'md' | 'lg'>, default: 'sm' },
    title: { type: String, default: '' },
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
    /** 对话框根节点：焦点陷阱的作用域 */
    public dialogRef = ref<HTMLElement | null>(null);
    /** 标题节点 id（aria-labelledby 指向它） */
    public titleId: string;
    public t: ReturnType<typeof useLocale>['t'];

    // ── 模板可见的派生值 ──
    // 一律用 computed（自有属性）而非 class getter：Vue 的实例代理只查自有属性
    // （hasSetupBinding → hasOwn），原型上的 getter 在模板里取不到，会退化成 undefined。
    public open: ComputedRef<boolean>;
    public title: ComputedRef<string>;
    public ariaLabel: ComputedRef<string>;
    public showClose: ComputedRef<boolean>;
    public padded: ComputedRef<boolean>;
    public sizeClass: ComputedRef<string>;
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
        this.ariaLabel = computed(() => this.props.ariaLabel);
        this.showClose = computed(() => this.props.showClose);
        this.padded = computed(() => this.props.padded);
        this.sizeClass = computed(() => `is-${this.props.size}`);
        this.labelledBy = computed(() => (this.props.title ? this.titleId : undefined));
        this.closeLabel = computed(() => this.t('dialog.close'));

        useScrollLock(this.open);
        useFocusTrap(this.dialogRef, { active: this.open });
        useDismissable({
            active: this.open,
            // 传函数而非布尔：closeOnEsc 可能在 open 期间被宿主切换（如临时禁用 Esc），
            // 布尔值只在注册时读取一次，运行期改 prop 不会生效。
            escape: () => this.props.closeOnEsc,
            // 遮罩本身覆盖全屏，「外部点击」等价于点遮罩，统一由 onOverlayPointerDown 处理；
            // 若这里也开 outside，会与遮罩处理器重复触发一次关闭。
            outside: false,
            onDismiss: () => this.requestClose(),
        });
    }

    //#region 交互

    /** 请求关闭：先同步 v-model，再抛 close 供调用方做副作用 */
    public requestClose = () => {
        this.ctx.emit('update:open', false);
        this.ctx.emit('close');
    };

    /**
     * 遮罩按下即关闭。
     * 用 pointerdown 而非 click：click 的 target 是「按下与抬起的共同祖先」，
     * 从面板内拖到遮罩上松手也会冒泡到遮罩，误判成点击外部。
     */
    public onOverlayPointerDown = () => {
        if (this.props.closeOnOverlay) this.requestClose();
    };

    //#endregion
}
