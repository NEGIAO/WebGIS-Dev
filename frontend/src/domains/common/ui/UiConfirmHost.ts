/**
 * 功能名称：确认框宿主（UiConfirmHost）实例层
 * 日    期：2026-12-08（2026-12-23 视觉升级：语义图标与语气色调、modal-high 层级）
 *
 * 职责：把 ui/confirm.ts 的单例状态渲染成 UiDialog + 语义图标 + 两个操作按钮。
 *      全局只挂一次（App.vue），因此不存在「多处 confirm 各自弹窗」的问题。
 *
 * 交互约定：
 *   - 默认焦点落在「取消」上（危险操作不应让回车直接确认）；
 *   - Esc / 点遮罩 / 关闭按钮 → 取消；
 *   - 按钮文案优先取调用方传入值，缺省回落到 i18n。
 */

import { computed, defineComponent, type ComputedRef } from 'vue';
import { AlertTriangle, CircleHelp } from '@lucide/vue';
import { useLocale } from '@common/app/useLocale';
import UiDialog from './UiDialog.vue';
import { confirmState, settleConfirm } from './confirm';

export default defineComponent({
    name: 'UiConfirmHost',
    components: { AlertTriangle, CircleHelp, UiDialog },
    setup() {
        return new Instance();
    },
});

export class Instance {
    public state = confirmState;
    public t: ReturnType<typeof useLocale>['t'];

    public titleText: ComputedRef<string>;
    public confirmText: ComputedRef<string>;
    public cancelText: ComputedRef<string>;
    public dialogTone: ComputedRef<'danger' | 'brand'>;

    constructor() {
        const { t } = useLocale();
        this.t = t;

        this.titleText = computed(() => this.state.title || this.t('dialog.title'));
        this.confirmText = computed(() => this.state.confirmText || this.t('dialog.confirm'));
        this.cancelText = computed(() => this.state.cancelText || this.t('dialog.cancel'));
        this.dialogTone = computed(() => (this.state.danger ? 'danger' : 'brand'));
    }

    public accept = () => {
        settleConfirm(true);
    };

    public cancel = () => {
        settleConfirm(false);
    };

    public onDialogClose = () => {
        settleConfirm(false);
    };
}
