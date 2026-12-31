import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import {
    alertOverlay,
    confirmOverlay,
    createOverlayActionContext,
    hideOverlay,
    overlayDialogState,
    promptOverlay,
    setOverlayFieldValue,
    showOverlay,
    updateOverlay,
    validateOverlayFields,
} from '../../src/domains/common/ui/overlayDialog';
import { confirm, confirmState, settleConfirm } from '../../src/domains/common/ui/confirm';

afterEach(() => {
    settleConfirm(false);
    hideOverlay(undefined, 'api');
    setActivePinia(undefined);
});

describe('unified GlobalLoading overlay dialog API', () => {
    it('supports showOverlay, partial updateOverlay, field validation, and hideOverlay', () => {
        const onClose = vi.fn();
        const handle = showOverlay({
            id: 'test-form',
            title: '输入坐标',
            fields: [
                {
                    key: 'lng',
                    type: 'number',
                    required: true,
                    validate: (v) => {
                        const n = Number(v);
                        if (Number.isNaN(n) || n < -180 || n > 180) return '范围错误';
                        return '';
                    },
                },
            ],
            onClose,
        });

        expect(overlayDialogState.open).toBe(true);
        expect(overlayDialogState.id).toBe('test-form');
        expect(validateOverlayFields()).toBe(false);
        expect(overlayDialogState.fieldErrors.lng).toBe('此项不能为空');

        setOverlayFieldValue('lng', '200');
        expect(overlayDialogState.fieldErrors.lng).toBe('范围错误');
        expect(validateOverlayFields()).toBe(false);

        setOverlayFieldValue('lng', '114.3');
        expect(overlayDialogState.fieldErrors.lng).toBe('');
        expect(validateOverlayFields()).toBe(true);

        handle.update({ subtitle: '已更新' });
        expect(overlayDialogState.options?.subtitle).toBe('已更新');
        expect(overlayDialogState.values.lng).toBe('114.3');

        updateOverlay('wrong-id', { subtitle: '不应覆盖' });
        expect(overlayDialogState.options?.subtitle).toBe('已更新');

        const ctx = createOverlayActionContext(handle.id);
        expect(ctx.values.lng).toBe('114.3');

        hideOverlay(handle.id, 'esc');
        expect(overlayDialogState.open).toBe(false);
        expect(onClose).toHaveBeenCalledWith('esc');
    });

    it('settles alertOverlay and confirmOverlay promises cleanly', async () => {
        const alertP = alertOverlay({ title: '提示', message: '完成' });
        expect(overlayDialogState.open).toBe(true);
        expect(overlayDialogState.options?.buttons).toHaveLength(1);
        overlayDialogState.options?.buttons?.[0]?.onClick?.({}, createOverlayActionContext(overlayDialogState.id));
        hideOverlay(undefined, 'action');
        await alertP;

        const confirmP = confirmOverlay({ title: '删除', message: '确认？', danger: true });
        expect(overlayDialogState.options?.tone).toBe('danger');
        overlayDialogState.options?.buttons?.[1]?.onClick?.({}, createOverlayActionContext(overlayDialogState.id));
        hideOverlay(undefined, 'action');
        expect(await confirmP).toBe(true);

        const cancelP = confirmOverlay({ message: '取消？' });
        hideOverlay(undefined, 'esc');
        expect(await cancelP).toBe(false);
    });

    it('settles promptOverlay with entered text or null on cancel', async () => {
        const p1 = promptOverlay({ title: '粘贴', defaultValue: 'abc' });
        expect(overlayDialogState.values.value).toBe('abc');
        setOverlayFieldValue('value', '{"ok":true}');
        overlayDialogState.options?.buttons?.[1]?.onClick?.(
            { ...overlayDialogState.values },
            createOverlayActionContext(overlayDialogState.id),
        );
        hideOverlay(undefined, 'action');
        expect(await p1).toBe('{"ok":true}');

        const p2 = promptOverlay({ title: '取消输入' });
        hideOverlay(undefined, 'close');
        expect(await p2).toBeNull();
    });

    it('routes confirm() to overlayDialogState and cancels stale pending confirmations', async () => {
        setActivePinia(createPinia());
        const first = confirm({ message: '第一个', danger: true });
        expect(confirmState.open).toBe(true);
        expect(overlayDialogState.open).toBe(true);
        expect(overlayDialogState.options?.tone).toBe('danger');

        const second = confirm({ message: '第二个', tone: 'warning' });
        expect(await first).toBe(false);
        expect(overlayDialogState.options?.tone).toBe('warning');
        expect(overlayDialogState.options?.message).toBe('第二个');

        settleConfirm(true);
        expect(await second).toBe(true);
        expect(confirmState.open).toBe(false);
        expect(overlayDialogState.open).toBe(false);
    });
});
