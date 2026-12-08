/**
 * 功能名称：弹层关闭策略（useDismissable）
 * 日    期：2026-12-08
 *
 * 作用：为弹层提供「Esc 关闭」与「点击外部关闭」两条标准退路。
 *
 * 为什么需要它：
 *   项目 19 个 overlay 中仅 1 处处理 Esc；外部点击则由 10 个组件各自
 *   `document.addEventListener('click', ...)` 实现，判定口径各不相同
 *   （有的用 mousedown、有的用 click，嵌套弹层会一次关掉两层）。
 *
 * 核心逻辑：
 *   1. **层级栈**：模块级数组记录当前打开的弹层 id，只有栈顶（最后打开的那个）
 *      响应 Esc，嵌套时按一次 Esc 只关最内层；Esc 监听挂在**冒泡阶段**并检查
 *      `defaultPrevented`，让内层控件（下拉、编辑器）有机会先消费 Esc；
 *   2. **pointerdown 捕获**：比 click 更早触发，能在内部按钮的 click 之前判定；
 *      用 `composedPath()` 判断是否落在忽略元素内（兼容 Shadow DOM）；
 *   3. **忽略列表**：触发器本身、弹层面板、以及调用方额外声明的元素都不算「外部」，
 *      否则点触发器会「先关再开」。
 *
 * 参数：
 *   opts.active    —— 是否启用（弹层 open）
 *   opts.onDismiss —— 触发关闭时的回调，参数为原因（escape / outside）
 *   opts.ignore    —— 返回「视为内部」的元素列表（触发器 / 面板 / 子菜单）
 *   opts.escape    —— 是否响应 Esc，布尔或返回布尔的函数，默认 true
 *   opts.outside   —— 是否响应外部指针，布尔或返回布尔的函数，默认 true
 *
 * 说明：两项均支持函数形式。函数形式在**每次事件到达时**求值，供宿主在运行时切换
 *     关闭策略（如 UiDialog 的 `closeOnEsc` prop）；布尔形式等价于固定策略。
 * 返回：无
 */

import { onBeforeUnmount, watch, type Ref } from 'vue';

export type DismissReason = 'escape' | 'outside';

export interface UseDismissableOptions {
    active: Ref<boolean>;
    onDismiss: (reason: DismissReason) => void;
    /** 返回「不算外部」的元素（触发器、面板本身等） */
    ignore?: () => Array<HTMLElement | null | undefined>;
    /**
     * 是否响应 Esc，默认 true。
     * 传函数时在事件到达时求值（支持运行期切换关闭策略）。
     */
    escape?: boolean | (() => boolean);
    /**
     * 是否响应外部指针，默认 true。
     * 传函数时在事件到达时求值。
     */
    outside?: boolean | (() => boolean);
}

/** 求值关闭策略：布尔直接返回，函数在事件到达时调用 */
function resolvePolicy(policy: boolean | (() => boolean) | undefined, fallback: boolean): boolean {
    if (typeof policy === 'function') return !!policy();
    if (typeof policy === 'boolean') return policy;
    return fallback;
}

/**
 * 当前打开的弹层层级栈：只有栈顶响应 Esc / 外部点击。
 * 用自增 id 而非 DOM 深度判断，避免 Portal 到 body 后层级关系丢失。
 */
const layerStack: number[] = [];
let layerSeq = 0;

/**
 * 组件内使用：active 为 true 时启用关闭策略。
 * @param options 见 UseDismissableOptions
 */
export function useDismissable(options: UseDismissableOptions): void {
    const { active, onDismiss, ignore, escape = true, outside = true } = options;
    const layerId = ++layerSeq;
    let registered = false;

    /** 当前层是否位于栈顶（嵌套时只有最内层可关闭） */
    function isTopLayer(): boolean {
        return layerStack[layerStack.length - 1] === layerId;
    }

    function onKeydown(event: KeyboardEvent): void {
        if (event.key !== 'Escape' || !isTopLayer()) return;
        if (!resolvePolicy(escape, true)) return;
        // 冒泡阶段 + defaultPrevented 判定：内层控件（如 ThemedSelect 的下拉）先处理
        // Esc 并 preventDefault，此时弹层保持打开。
        // 不能用「文档级捕获 + stopPropagation」：捕获阶段拦下事件会让内层永远收不到
        // Esc（下拉关不掉、弹层却被关掉），而同一节点上的其它捕获监听也不受
        // stopPropagation 约束，挡不住外层——层级隔离本就由 layerStack 负责。
        if (event.defaultPrevented) return;
        onDismiss('escape');
    }

    function onPointerDown(event: PointerEvent): void {
        if (!isTopLayer() || !resolvePolicy(outside, true)) return;
        const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
        const ignored = (ignore?.() || []).filter(Boolean) as HTMLElement[];
        for (const el of ignored) {
            if (path.includes(el)) return;
        }
        onDismiss('outside');
    }

    function register(): void {
        if (registered) return;
        registered = true;
        layerStack.push(layerId);
        // 监听恒定挂载，策略在事件内求值：函数形式的 escape/outside 才能在 open 期间随
        // prop 变化生效。层栈本身已保证只有最顶层响应，不会误关其它弹层。
        // Esc 走冒泡阶段（见 onKeydown 注释）；外部指针必须走捕获，才能早于内层 click 判定。
        document.addEventListener('keydown', onKeydown);
        document.addEventListener('pointerdown', onPointerDown, true);
    }

    function unregister(): void {
        if (!registered) return;
        registered = false;
        const index = layerStack.lastIndexOf(layerId);
        if (index >= 0) layerStack.splice(index, 1);
        document.removeEventListener('keydown', onKeydown);
        document.removeEventListener('pointerdown', onPointerDown, true);
    }

    watch(
        active,
        (value) => {
            if (value) register();
            else unregister();
        },
        { immediate: true },
    );

    onBeforeUnmount(unregister);
}
