/**
 * UI 原语层统一出口
 *
 * 分层：
 *   - 行为 hook  → domains/common/composables/ui/（useFocusTrap / useScrollLock / useDismissable）
 *   - 组件原语   → 本目录（ThemedSelect / UiPopover / UiMenu / UiTabs / UiEmpty / AccordionCard / BrandIcon）
 *   - 全局提示   → 仅两种方式：
 *                  1) 轻量非阻塞提示 → useMessage()（Message.vue）
 *                  2) 遮罩 / 确认 / 输入 / 详情 / 进度 → GlobalLoading.vue（loading.ts / overlayDialog.ts / confirm.ts）
 */

export {
    showLoading,
    hideLoading,
    setLoadingProgress,
    setLoadingProgressDetail,
    showOverlay,
    updateOverlay,
    hideOverlay,
    alertOverlay,
    confirmOverlay,
    promptOverlay,
} from './loading';
export { confirm, settleConfirm } from './confirm';
export type { ConfirmOptions } from './confirm';
export type {
    OverlayTone,
    OverlaySize,
    OverlayIcon,
    OverlayButtonVariant,
    OverlayChip,
    OverlayStat,
    OverlayRow,
    OverlayChoice,
    OverlayFieldOption,
    OverlayField,
    OverlayActionContext,
    OverlayButton,
    OverlayCloseReason,
    OverlayDialogOptions,
    OverlayDialogState,
    OverlayHandle,
    AlertOverlayOptions,
    ConfirmOverlayOptions,
    PromptOverlayOptions,
} from './overlayDialog';
