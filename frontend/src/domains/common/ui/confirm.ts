/**
 * 功能名称：统一确认服务（confirm）
 * 日    期：2026-12-08（2026-12-30 收敛至 GlobalLoading 统一遮罩）
 *
 * 作用：以 Promise 形式弹出 GlobalLoading 统一 HUD 遮罩确认卡片，
 *      替代 `window.confirm` 与旧的 UiDialog / UiConfirmHost 独立弹窗。
 *
 * 用法：
 *   import { confirm } from '@common/ui/confirm';
 *   if (!(await confirm({ message: '确认删除？', danger: true }))) return;
 */

import { reactive } from 'vue';
import { translate } from '@common/app/useLocale';
import { hideOverlay, showOverlay, type OverlayTone } from './overlayDialog';

export interface ConfirmOptions {
    /** 标题，缺省用 i18n 的「请确认」 */
    title?: string;
    /** 正文（必填） */
    message: string;
    /** 可选辅助提示 */
    hint?: string;
    /** 确认按钮文案，缺省用 i18n 的「确定」 */
    confirmText?: string;
    /** 取消按钮文案，缺省用 i18n 的「取消」 */
    cancelText?: string;
    /** 危险操作：确认按钮转红色 */
    danger?: boolean;
    /** 语气色调（缺省由 danger 推导为 danger 或 brand） */
    tone?: OverlayTone;
}

interface ConfirmState {
    open: boolean;
    title: string;
    message: string;
    confirmText: string;
    cancelText: string;
    danger: boolean;
    /** 当前未决 Promise 的 resolver；null 表示无等待中的确认 */
    resolve: ((value: boolean) => void) | null;
}

let activeOverlayId = '';

/**
 * 确认框状态：保留只读兼容字段，实际渲染统一由 GlobalLoading.vue 承担。
 */
export const confirmState = reactive<ConfirmState>({
    open: false,
    title: '',
    message: '',
    confirmText: '',
    cancelText: '',
    danger: false,
    resolve: null,
});

function resolveLabel(key: string, fallback: string): string {
    const translated = translate(key);
    return translated && translated !== key ? translated : fallback;
}

/**
 * 打开 GlobalLoading 统一确认遮罩并等待用户选择。
 * @param input 文案字符串，或完整配置
 * @returns 用户点「确定」为 true；点「取消」/ Esc / 点遮罩 / 被新确认顶替为 false
 */
export function confirm(input: string | ConfirmOptions): Promise<boolean> {
    const options: ConfirmOptions = typeof input === 'string' ? { message: input } : input;

    // 上一个确认还未结束：先按取消收尾，避免旧调用方永久挂起
    if (confirmState.resolve) {
        const stale = confirmState.resolve;
        confirmState.resolve = null;
        activeOverlayId = '';
        stale(false);
    }

    const isDanger = Boolean(options.danger || options.tone === 'danger');
    const tone: OverlayTone = options.tone ?? (isDanger ? 'danger' : 'brand');
    const title = options.title || resolveLabel('dialog.title', '请确认');
    const confirmText = options.confirmText || resolveLabel('dialog.confirm', '确定');
    const cancelText = options.cancelText || resolveLabel('dialog.cancel', '取消');

    return new Promise<boolean>((resolve) => {
        confirmState.title = title;
        confirmState.message = options.message;
        confirmState.confirmText = confirmText;
        confirmState.cancelText = cancelText;
        confirmState.danger = isDanger;
        confirmState.resolve = resolve;
        confirmState.open = true;

        let handleId = '';
        const handle = showOverlay({
            title,
            message: options.message,
            hint: options.hint,
            tone,
            icon: isDanger || tone === 'warning' ? 'warning' : 'confirm',
            showClose: true,
            closeOnEsc: true,
            closeOnOverlay: true,
            buttons: [
                {
                    id: 'cancel',
                    label: cancelText,
                    variant: 'secondary',
                    autofocus: true,
                    onClick: () => settleConfirm(false),
                },
                {
                    id: 'confirm',
                    label: confirmText,
                    variant: isDanger ? 'danger' : 'primary',
                    onClick: () => settleConfirm(true),
                },
            ],
            onClose: () => {
                if (activeOverlayId === handleId) {
                    settleConfirm(false);
                }
            },
        });
        handleId = handle.id;
        activeOverlayId = handle.id;
    });
}

/**
 * 结束当前确认。
 * @param value true = 确定，false = 取消
 */
export function settleConfirm(value: boolean): void {
    const resolve = confirmState.resolve;
    const overlayId = activeOverlayId;
    activeOverlayId = '';
    confirmState.resolve = null;
    confirmState.open = false;
    if (overlayId) {
        hideOverlay(overlayId, 'action');
    }
    resolve?.(value);
}
