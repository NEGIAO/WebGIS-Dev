/**
 * 功能名称：滚动锁（useScrollLock）
 * 日    期：2026-12-08
 *
 * 作用：弹层打开期间锁定 body 滚动，关闭后精确还原。
 *
 * 为什么需要它：
 *   项目里 19 个含 overlay 的组件都没有锁滚动，弹层打开时背景仍可滚（移动端尤其明显），
 *   关闭后还会因为 body 被手动改过而出现「页面整体位移」。
 *
 * 核心逻辑：
 *   1. **引用计数**：嵌套弹层（确认框压在对话框上）各自调用一次，只有计数归零才解锁，
 *      避免「内层关闭把外层的锁一起解掉」。
 *   2. **滚动条宽度补偿**：桌面端锁滚动后滚动条消失，内容会右移约 15px；
 *      这里把差值补到 body 的 padding-right 上，视觉上不跳。
 *   3. **原值保存**：保存并还原 `overflow` / `padding-right` 的原始内联值，
 *      不假设它们一定是空字符串（其它脚本可能改过）。
 *
 * 参数：active —— 是否锁定（Ref<boolean>，通常由弹层的 open 派生）
 * 返回：无
 *
 * 注意：锁的是 body，不影响 OL / Cesium 画布的尺寸计算；不要在 SSR 环境调用。
 */

import { onBeforeUnmount, watch, type Ref } from 'vue';

/** 当前锁定层数：0 表示未锁 */
let lockCount = 0;
/** 首次加锁前 body 的内联值（解锁时原样还原） */
let savedOverflow = '';
let savedPaddingRight = '';

/**
 * 加锁：仅在计数从 0 → 1 时真正修改 DOM。
 * 滚动条宽度取「视口宽 - 文档可视宽」，隐藏滚动条的浏览器上该值为 0，天然跳过补偿。
 */
function acquireLock(): void {
    if (typeof document === 'undefined') return;
    if (lockCount === 0) {
        const body = document.body;
        savedOverflow = body.style.overflow;
        savedPaddingRight = body.style.paddingRight;

        const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;
        body.style.overflow = 'hidden';
        if (scrollbarWidth > 0) {
            const currentPadding = Number.parseFloat(window.getComputedStyle(body).paddingRight) || 0;
            body.style.paddingRight = `${currentPadding + scrollbarWidth}px`;
        }
    }
    lockCount += 1;
}

/** 解锁：计数归零时还原首次保存的内联值 */
function releaseLock(): void {
    if (typeof document === 'undefined') return;
    lockCount = Math.max(0, lockCount - 1);
    if (lockCount === 0) {
        const body = document.body;
        body.style.overflow = savedOverflow;
        body.style.paddingRight = savedPaddingRight;
    }
}

/**
 * 组件内使用：active 为 true 时锁滚动。
 * @param active 锁定开关（响应式）
 */
export function useScrollLock(active: Ref<boolean>): void {
    let locked = false;

    watch(
        active,
        (value) => {
            if (value && !locked) {
                locked = true;
                acquireLock();
            } else if (!value && locked) {
                locked = false;
                releaseLock();
            }
        },
        { immediate: true },
    );

    // 组件在锁定状态下被销毁（路由切换等）时释放，避免 body 永久不可滚
    onBeforeUnmount(() => {
        if (locked) {
            locked = false;
            releaseLock();
        }
    });
}
