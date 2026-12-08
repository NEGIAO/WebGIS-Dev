/**
 * 功能名称：确认框宿主（UiConfirmHost）实例层
 * 日    期：2026-12-08
 *
 * 职责：把 ui/confirm.ts 的单例状态渲染成 UiDialog + 两个按钮。
 *      全局只挂一次（App.vue），因此不存在「多处 confirm 各自弹窗」的问题。
 *
 * 交互约定：
 *   - 默认焦点落在「取消」上（危险操作不应让回车直接确认）；
 *   - Esc / 点遮罩 → 取消；
 *   - 按钮文案优先取调用方传入值，缺省回落到 i18n。
 */

import { computed, defineComponent, type ComputedRef } from 'vue';
import { useLocale } from '@common/app/useLocale';
import UiDialog from './UiDialog.vue';
import { confirmState, settleConfirm } from './confirm';

export default defineComponent({
    name: 'UiConfirmHost',
    components: { UiDialog },
    setup() {
        return new Instance();
    },
});

export class Instance {
    public state = confirmState;
    public t: ReturnType<typeof useLocale>['t'];

    // 派生值用 computed（自有属性）而非 class getter：Vue 的实例代理只查自有属性，
    // 原型 getter 在模板中取不到（会退化为 undefined，按钮变空）。
    public titleText: ComputedRef<string>;
    public confirmText: ComputedRef<string>;
    public cancelText: ComputedRef<string>;

    constructor() {
        const { t } = useLocale();
        this.t = t;

        this.titleText = computed(() => this.state.title || this.t('dialog.title'));
        this.confirmText = computed(() => this.state.confirmText || this.t('dialog.confirm'));
        this.cancelText = computed(() => this.state.cancelText || this.t('dialog.cancel'));
    }

    //#region 交互

    /** 点确定 */
    public accept = () => {
        settleConfirm(true);
    };

    /** 点取消 */
    public cancel = () => {
        settleConfirm(false);
    };

    /** 弹层自身被关闭（Esc / 遮罩）→ 视为取消 */
    public onDialogClose = () => {
        settleConfirm(false);
    };

    //#endregion
}
