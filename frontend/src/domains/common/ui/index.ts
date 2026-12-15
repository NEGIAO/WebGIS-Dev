/**
 * UI 原语层统一出口
 *
 * 分层：
 *   - 行为 hook  → domains/common/composables/ui/（useFocusTrap / useScrollLock / useDismissable）
 *   - 组件原语   → 本目录（UiDialog / ThemedSelect / UiConfirmHost）
 *   - 服务式 API → confirm()（Promise 化确认框，宿主已在 App.vue 挂载）
 *
 * 约定：跨组件复用的弹层行为必须走本层，不要在业务组件里再写一份
 *      「document.addEventListener('keydown') + z-index 魔数」的弹层骨架。
 */

export { showLoading, hideLoading, setLoadingProgress, setLoadingProgressDetail } from './loading';
export { confirm, settleConfirm } from './confirm';
export type { ConfirmOptions } from './confirm';
