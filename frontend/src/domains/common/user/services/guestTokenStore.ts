/**
 * 游客身份签名 token 本地存储（叶子模块，零依赖，供 client.ts 拦截器与身份服务共用）。
 *
 * V3.7.6 游客身份治理：token 由后端 POST /api/auth/guest/session 签发（HMAC），
 * localStorage 持久化（跨标签页共享，有效期上限 4h），请求经 `X-Guest-Token` 头携带。
 * 到期**不静默续签**：签名有效但已过期/被撤销时后端返回 401 SESSION_EXPIRED，
 * 前端统一清 token 并强制跳 /register（撤销必须立即生效）。
 * 与登录态（sessionStorage webgis_auth_token）完全隔离：guest token 永远不进入
 * Authorization 头，登录会话也永远不写入本 key。
 */

const GUEST_TOKEN_KEY = 'webgis_guest_token';
const GUEST_USER_KEY = 'webgis_guest_user';

function safeLocal(): Storage | null {
    if (typeof window === 'undefined') return null;
    try {
        return window.localStorage || null;
    } catch {
        return null;
    }
}

/** 读取已存储的游客身份 token（空串表示无） */
export function getGuestToken(): string {
    return String(safeLocal()?.getItem(GUEST_TOKEN_KEY) || '').trim();
}

/** 读取跨标签页缓存的游客用户快照 */
export function getStoredGuestUser(): Record<string, any> | null {
    const storage = safeLocal();
    if (!storage) return null;
    try {
        const raw = storage.getItem(GUEST_USER_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return parsed;
        storage.removeItem(GUEST_USER_KEY);
        return null;
    } catch {
        try { storage.removeItem(GUEST_USER_KEY); } catch { /* ignore */ }
        return null;
    }
}

/** 写入或清除跨标签页游客用户快照 */
export function setStoredGuestUser(user: Record<string, any> | null): void {
    const storage = safeLocal();
    if (!storage) return;
    try {
        if (user && typeof user === 'object') {
            storage.setItem(GUEST_USER_KEY, JSON.stringify(user));
        } else {
            storage.removeItem(GUEST_USER_KEY);
        }
    } catch {
        /* localStorage 不可用时静默 */
    }
}

/** 写入游客身份 token（空值视为清除，换号或清除时同步移除旧游客快照） */
export function setGuestToken(token: string): void {
    const storage = safeLocal();
    if (!storage) return;
    const normalized = String(token || '').trim();
    try {
        const existing = String(storage.getItem(GUEST_TOKEN_KEY) || '').trim();
        if (!normalized || normalized !== existing) {
            storage.removeItem(GUEST_USER_KEY);
        }
        if (normalized) {
            storage.setItem(GUEST_TOKEN_KEY, normalized);
        } else {
            storage.removeItem(GUEST_TOKEN_KEY);
        }
    } catch {
        /* localStorage 写失败（隐私模式等）：静默降级为派生桶身份 */
    }
}

/** 清除游客身份 token（token 过期/验签失效时由身份服务调用） */
export function clearGuestToken(): void {
    setGuestToken('');
}
