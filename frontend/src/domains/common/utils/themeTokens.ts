/**
 * 读取全局 CSS 主题令牌（browser 走 getComputedStyle，Node/SSR 回退非 hex 的 rgb/rgba 默认值）。
 */
export function readThemeToken(name: string, fallback: string): string {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
        return fallback;
    }
    try {
        const value = window
            .getComputedStyle(document.documentElement)
            .getPropertyValue(name)
            .trim();
        return value || fallback;
    } catch {
        return fallback;
    }
}
