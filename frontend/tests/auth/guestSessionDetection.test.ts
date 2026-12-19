/**
 * 游客身份判定（V3.7.43 评审修复）
 *
 * 后端 `_public_user_payload` 对所有用户都返回 `guest_uid` 字段：游客为 `guest_xxx`，
 * 普通账号为 `""`。旧判据 `user?.guest_uid !== undefined` 会把真实登录账号误判为游客，
 * 进而让应急游客模式跳过会话校验 / 偏好同步被错误关闭。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

function createMemoryStorage() {
    const data = new Map<string, string>();
    return {
        getItem: (key: string) => (data.has(key) ? data.get(key)! : null),
        setItem: (key: string, value: string) => { data.set(key, String(value)); },
        removeItem: (key: string) => { data.delete(key); },
    };
}

let sessionStorage: ReturnType<typeof createMemoryStorage>;

vi.stubGlobal('window', {
    get sessionStorage() { return sessionStorage; },
    localStorage: createMemoryStorage(),
    location: { hash: '', search: '' },
});

import {
    getGuestSessionMetadata,
    isGuestSession,
} from '../../src/domains/common/user/services/auth';

function seedUser(user: unknown) {
    if (user === null) sessionStorage.removeItem('webgis_auth_user');
    else sessionStorage.setItem('webgis_auth_user', JSON.stringify(user));
}

afterEach(() => {
    sessionStorage = createMemoryStorage();
    vi.clearAllMocks();
});

describe('isGuestSession with real backend user payloads', () => {
    it('treats accounts whose guest_uid is an empty string as non-guests', () => {
        sessionStorage = createMemoryStorage();
        seedUser({ role: 'registered', guest_uid: '' });
        expect(isGuestSession()).toBe(false);
        expect(getGuestSessionMetadata()).toBeNull();

        seedUser({ role: 'admin', guest_uid: '' });
        expect(isGuestSession()).toBe(false);

        seedUser({ role: 'registered', guest_uid: null });
        expect(isGuestSession()).toBe(false);
    });

    it('still detects guests and legacy visitors', () => {
        sessionStorage = createMemoryStorage();
        seedUser({ role: 'guest', guest_uid: 'guest_abc123' });
        expect(isGuestSession()).toBe(true);

        seedUser({ role: 'registered', guest_uid: 'guest_abc123' });
        expect(isGuestSession()).toBe(true);

        seedUser({ role: 'visitor' });
        expect(isGuestSession()).toBe(true);

        seedUser(null);
        expect(isGuestSession()).toBe(false);
    });
});
