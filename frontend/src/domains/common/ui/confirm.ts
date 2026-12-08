/**
 * 功能名称：统一确认服务（confirm）
 * 日    期：2026-12-08
 *
 * 作用：以 Promise 形式弹出系统主题确认框，替代 `window.confirm` 与各处自建弹窗。
 *
 * 为什么需要它：
 *   迁移前项目有 3 处 `window.confirm`（阻塞主线程、样式不可控、移动端观感差）
 *   与 3 套各自实现的确认弹窗（AdminControlPanel / ApiKeysManagementPanel / useAdminTable），
 *   三套的 z-index、遮罩色、按钮文案都不一致。
 *
 * 核心逻辑：
 *   1. 模块级单例状态 + 单个宿主组件（App.vue 挂一次），避免每个调用方各自渲染一份；
 *   2. 返回 Promise<boolean>，调用方 `if (await confirm(...))` 即可，无需维护 visible 状态；
 *   3. 重复调用时先把上一个未决 Promise 以 false 结束，防止调用方永久 await。
 *
 * 用法：
 *   import { confirm } from '@common/ui/confirm';
 *   if (!(await confirm({ message: '确认删除？', danger: true }))) return;
 *
 * 边界：必须在浏览器环境调用（宿主挂载后才可见）；SSR 场景下 Promise 不会 resolve。
 */

import { reactive } from 'vue';

export interface ConfirmOptions {
    /** 标题，缺省用 i18n 的「请确认」 */
    title?: string;
    /** 正文（必填） */
    message: string;
    /** 确认按钮文案，缺省用 i18n 的「确定」 */
    confirmText?: string;
    /** 取消按钮文案，缺省用 i18n 的「取消」 */
    cancelText?: string;
    /** 危险操作：确认按钮转红色 */
    danger?: boolean;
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

/**
 * 确认框状态：宿主组件直接读取。
 * 用 reactive 而非 ref 是为了让宿主模板少一层 .value。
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

/**
 * 打开确认框并等待用户选择。
 * @param input 文案字符串，或完整配置
 * @returns 用户点「确定」为 true；点「取消」/ Esc / 点遮罩 / 被新确认顶替为 false
 */
export function confirm(input: string | ConfirmOptions): Promise<boolean> {
    const options: ConfirmOptions = typeof input === 'string' ? { message: input } : input;

    // 上一个确认还未结束：先按取消收尾，避免旧调用方永久挂起
    confirmState.resolve?.(false);

    return new Promise<boolean>((resolve) => {
        confirmState.title = options.title ?? '';
        confirmState.message = options.message;
        confirmState.confirmText = options.confirmText ?? '';
        confirmState.cancelText = options.cancelText ?? '';
        confirmState.danger = Boolean(options.danger);
        confirmState.resolve = resolve;
        confirmState.open = true;
    });
}

/**
 * 结束当前确认（供宿主调用）。
 * @param value true = 确定，false = 取消
 */
export function settleConfirm(value: boolean): void {
    const resolve = confirmState.resolve;
    confirmState.resolve = null;
    confirmState.open = false;
    resolve?.(value);
}
