/**
 * 移动端整页缩放锁：只拦截双击/双指整页缩放，地图与表单手势照常通过。
 *
 * - 仅 `(pointer: coarse)` 触屏设备安装，桌面端不介入。
 * - 地图画布（Cesium / OL / `[data-map-canvas]`）保留双指缩放。
 * - input / textarea / select / contenteditable 保留点击、选字与双指操作。
 * - 单指滚动不拦截。
 * @returns 幂等清理函数，移除监听并复位状态。
 */
const DOUBLE_TAP_MS = 320;
const DOUBLE_TAP_DISTANCE_PX = 30;
const MAP_SELECTOR = '.cesium-widget, .ol-viewport, [data-map-canvas]';
const FORM_SELECTOR = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';

type TouchPoint = { target: EventTarget | null; clientX?: number; clientY?: number };

function isExempt(target: EventTarget | null): boolean {
    if (!target || typeof (target as Element).closest !== 'function') return false;
    const element = target as Element;
    return Boolean(element.closest(MAP_SELECTOR) || element.closest(FORM_SELECTOR));
}

function touchList(event: Event, key: 'touches' | 'changedTouches'): TouchPoint[] {
    // 真实浏览器中的 event.touches / changedTouches 是 DOM TouchList（类数组对象，
    // 有 length 与数字索引），不是 Array —— 不能用 Array.isArray 判断，否则真机上
    // 永远得到空数组、双击/双指拦截全部失效。这里按 ArrayLike 读取后转成数组。
    const list = (event as unknown as Record<string, unknown>)[key] as ArrayLike<TouchPoint> | null | undefined;
    if (!list || typeof list.length !== 'number') return [];
    return Array.from(list);
}

/**
 * 安装移动端整页缩放锁。
 */
export function installMobileViewportLock(): () => void {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function' || !window.matchMedia('(pointer: coarse)').matches) {
        return () => {};
    }

    let lastTapAt = 0;
    let lastX = 0;
    let lastY = 0;
    let pinchFromExempt = false;
    let installed = true;

    const onTouchStart = (event: Event) => {
        const touches = touchList(event, 'touches');
        if (touches.length < 2) return;
        // 只有全部触点都落在豁免区域（地图/表单）才放行双指缩放：
        // 此前只看第一个触点，一指在地图、一指在页面其它区域时整页缩放会被错误放行。
        pinchFromExempt = touches.every((touch) => isExempt(touch?.target ?? null));
        if (!pinchFromExempt) event.preventDefault();
    };

    const onTouchMove = (event: Event) => {
        const touches = touchList(event, 'touches');
        if (touches.length < 2 || pinchFromExempt) return;
        if (!touches.every((touch) => isExempt(touch?.target ?? null))) event.preventDefault();
    };

    const onTouchEnd = (event: Event) => {
        const changed = touchList(event, 'changedTouches');
        const touch = changed[0] ?? touchList(event, 'touches')[0];
        if (!touch || isExempt(touch.target)) {
            lastTapAt = 0;
            return;
        }
        const now = Date.now();
        const x = Number(touch.clientX ?? 0);
        const y = Number(touch.clientY ?? 0);
        if (now - lastTapAt <= DOUBLE_TAP_MS && Math.abs(x - lastX) <= DOUBLE_TAP_DISTANCE_PX && Math.abs(y - lastY) <= DOUBLE_TAP_DISTANCE_PX) {
            event.preventDefault();
            lastTapAt = 0;
            return;
        }
        lastTapAt = now;
        lastX = x;
        lastY = y;
    };

    const onGesture = (event: Event) => {
        // iOS Safari 走 gesturestart/gesturechange（忽略 viewport 的 user-scalable=no）
        if (isExempt(event.target)) return;
        event.preventDefault();
    };

    const options: AddEventListenerOptions = { passive: false };
    document.addEventListener('touchstart', onTouchStart, options);
    document.addEventListener('touchmove', onTouchMove, options);
    document.addEventListener('touchend', onTouchEnd, options);
    document.addEventListener('gesturestart', onGesture, options);
    document.addEventListener('gesturechange', onGesture, options);

    return () => {
        if (!installed) return;
        installed = false;
        document.removeEventListener('touchstart', onTouchStart);
        document.removeEventListener('touchmove', onTouchMove);
        document.removeEventListener('touchend', onTouchEnd);
        document.removeEventListener('gesturestart', onGesture);
        document.removeEventListener('gesturechange', onGesture);
        lastTapAt = 0;
        pinchFromExempt = false;
    };
}
