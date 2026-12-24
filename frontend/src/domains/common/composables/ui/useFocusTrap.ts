/**
 * 功能名称：焦点陷阱（useFocusTrap）
 * 日    期：2026-12-08
 *
 * 作用：弹层打开时把键盘焦点限制在容器内，关闭时把焦点还给触发元素。
 *
 * 为什么需要它：
 *   项目 19 个 overlay 中 0 处有程序化焦点管理。键盘用户打开弹层后按 Tab，
 *   焦点会跑到弹层背后的页面上（视觉上仍在弹层，操作对象却已错位），
 *   关闭弹层后焦点停留在 body，下一次 Tab 从页面开头重新开始。
 *
 * 核心逻辑：
 *   1. 激活时记录 `document.activeElement`，下一帧聚焦 `[data-autofocus]` → 首个可聚焦元素 → 容器本身；
 *   2. 监听 Tab / Shift+Tab，在首尾之间循环（容器内无可聚焦元素时把焦点钉在容器上）；
 *   3. 监听 `focusin`，若焦点逃到容器外（脚本聚焦 / 浏览器行为），拉回首个可聚焦元素；
 *   4. 关闭时把焦点还原到触发元素（若它仍在文档中）。
 *
 * 参数：
 *   root  —— 容器元素 ref
 *   opts.active        —— 是否启用（通常由弹层 open 派生）
 *   opts.initialFocus  —— 自定义初始焦点（返回 null 时回退到默认策略）
 *   opts.restoreFocus  —— 关闭后是否归还焦点，默认 true
 * 返回：无
 *
 * 层级：陷阱按开启顺序进模块级栈，**只有栈顶**处理 Tab 与 focusin。
 *       缺少这层隔离时，嵌套弹层（确认框压在对话框上）会互相把焦点抢回来：
 *       A 的 focusin 监听看到焦点落在 B 内 → 拉回 A → B 的监听看到焦点落在 A 内
 *       → 再拉回 B，形成无限 focusin 抖动（表现为界面卡死）。
 *
 * 边界：只处理「容器内可聚焦元素」的循环；不含 inert / aria-hidden 的兄弟节点屏蔽
 *       （弹层以 aria-modal 声明模态，读屏已按模态处理）。
 */

import { nextTick, onBeforeUnmount, watch, type Ref } from 'vue';

/** 可聚焦元素选择器（与浏览器 Tab 序列基本对齐） */
const FOCUSABLE_SELECTOR = [
    'a[href]',
    'area[href]',
    'button:not([disabled])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    'iframe',
    'object',
    'embed',
    '[tabindex]:not([tabindex="-1"])',
    '[contenteditable="true"]',
].join(',');

export interface UseFocusTrapOptions {
    /** 是否启用陷阱 */
    active: Ref<boolean>;
    /** 自定义初始焦点；返回 null 时回退到 [data-autofocus] → 首个可聚焦元素 */
    initialFocus?: () => HTMLElement | null | undefined;
    /** 关闭后归还焦点到触发元素，默认 true */
    restoreFocus?: boolean;
}

/**
 * 当前启用的陷阱栈：只有栈顶（最后开启的弹层）处理 Tab 与 focusin。
 * 与 useDismissable 的 layerStack 同构 —— 两处都必须做层级隔离，
 * 否则「Esc 只关最内层」成立而「焦点只进最内层」不成立。
 */
const trapStack: number[] = [];
let trapSeq = 0;

/**
 * 元素是否真的可聚焦（排除 display:none / visibility:hidden / aria-hidden / tabindex="-1"）
 * @param el 候选元素
 */
function isFocusable(el: HTMLElement): boolean {
    if (el.hasAttribute('disabled')) return false;
    if (el.getAttribute('aria-hidden') === 'true') return false;
    // tabIndex < 0 表示「可被脚本聚焦但不在 Tab 序列内」（如 tabindex="-1" 的按钮、
    // 弹层根节点）。并集选择器里 `button:not([disabled])` 仍会命中这类元素，
    // 不排除就会让 Tab 循环跳到一个本不该进入焦点的节点上。
    if (el.tabIndex < 0) return false;
    return Boolean(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
}

/**
 * 取容器内当前可聚焦元素（按 DOM 顺序，即 Tab 顺序）
 * @param root 容器
 */
function getFocusable(root: HTMLElement): HTMLElement[] {
    return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isFocusable);
}

/**
 * 组件内使用：active 为 true 时启用焦点陷阱。
 * @param root 容器 ref
 * @param options 见 UseFocusTrapOptions
 */
export function useFocusTrap(
    root: Ref<HTMLElement | null>,
    options: UseFocusTrapOptions,
): void {
    const { active, initialFocus, restoreFocus = true } = options;
    const trapId = ++trapSeq;
    /** 激活前的焦点元素，关闭时归还 */
    let previousActive: HTMLElement | null = null;
    let trapping = false;

    /** 是否为当前最内层陷阱（嵌套时只有栈顶可拦截焦点） */
    function isTopTrap(): boolean {
        return trapStack[trapStack.length - 1] === trapId;
    }

    /** 把焦点放进容器：优先自定义 → data-autofocus → 首个可聚焦 → 容器自身 */
    function focusInside(): void {
        if (!trapping || !isTopTrap()) return;
        const el = root.value;
        if (!el) return;

        const preferred =
            initialFocus?.() ||
            el.querySelector<HTMLElement>('[data-autofocus]') ||
            getFocusable(el)[0] ||
            el;
        preferred.focus({ preventScroll: true });
    }

    function onKeydown(event: KeyboardEvent): void {
        if (event.key !== 'Tab' || !trapping || !isTopTrap()) return;
        const el = root.value;
        if (!el) return;

        const focusable = getFocusable(el);
        if (focusable.length === 0) {
            // 容器内没有可聚焦元素：把焦点钉在容器上，阻止 Tab 逃逸
            event.preventDefault();
            el.focus({ preventScroll: true });
            return;
        }

        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const current = document.activeElement as HTMLElement | null;

        if (!event.shiftKey && current === last) {
            event.preventDefault();
            first.focus({ preventScroll: true });
        } else if (event.shiftKey && (current === first || current === el)) {
            event.preventDefault();
            last.focus({ preventScroll: true });
        }
    }

    function onFocusIn(event: FocusEvent): void {
        if (!trapping || !isTopTrap()) return;
        const el = root.value;
        const target = event.target as Node | null;
        if (!el || !target || el.contains(target)) return;
        // 焦点逃逸：拉回容器，避免键盘用户在背景页面上操作
        focusInside();
    }

    function startTrap(): void {
        if (trapping) return;
        trapping = true;
        trapStack.push(trapId);
        previousActive = document.activeElement as HTMLElement | null;
        document.addEventListener('keydown', onKeydown, true);
        document.addEventListener('focusin', onFocusIn, true);
        void nextTick(focusInside);
    }

    function stopTrap(): void {
        if (!trapping) return;
        trapping = false;
        const index = trapStack.lastIndexOf(trapId);
        if (index >= 0) trapStack.splice(index, 1);
        document.removeEventListener('keydown', onKeydown, true);
        document.removeEventListener('focusin', onFocusIn, true);

        const target = previousActive;
        previousActive = null;
        if (restoreFocus && target && target.isConnected) {
            target.focus({ preventScroll: true });
        }
    }

    watch(
        active,
        (value) => {
            if (value) startTrap();
            else stopTrap();
        },
        { immediate: true },
    );

    onBeforeUnmount(() => {
        // 卸载时不再归还焦点（触发元素可能已随组件销毁），但必须出栈，
        // 否则栈顶会永久停留在一个已销毁的陷阱上，导致外层弹层再也接管不了焦点。
        if (trapping) {
            trapping = false;
            const index = trapStack.lastIndexOf(trapId);
            if (index >= 0) trapStack.splice(index, 1);
            document.removeEventListener('keydown', onKeydown, true);
            document.removeEventListener('focusin', onFocusIn, true);
        }
    });
}
