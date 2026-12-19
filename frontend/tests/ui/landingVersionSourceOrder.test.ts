/**
 * 落地页版本来源合并回归（V3.7.43 复审修复）
 *
 * 背景：URL `?v=` 与本地缓存 / Worker / 远端 README 同走「只更新、不回退」闸门。
 * 旧实现每次都以 `LOCAL_APP_VERSION` 为基线重新赋值 `appVersion`，导致后到达的旧来源
 * （缓存 / README）把 URL 给出的较新版本拉回基线；且 URL 版本混入展示值后被写回 localStorage。
 * 修复：远端/缓存来源独立单调推进，URL 作为只读候选参与展示，缓存只写远端来源值。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

function createStorage() {
    const data = new Map<string, string>();
    return {
        getItem: (key: string) => (data.has(key) ? data.get(key)! : null),
        setItem: (key: string, value: string) => { data.set(key, String(value)); },
        removeItem: (key: string) => { data.delete(key); },
    };
}

async function loadWith(search: string, baseline: string) {
    vi.resetModules();
    vi.doUnmock('../../src/config/appVersion');
    vi.doMock('../../src/config/appVersion', async () => ({
        ...(await vi.importActual<typeof import('../../src/config/appVersion')>('../../src/config/appVersion')),
        LOCAL_APP_VERSION: baseline,
    }));
    vi.stubGlobal('window', { location: { search } });
    const { useLandingGithubAndVersion } = await import('../../src/app/composables/useLandingGithubAndVersion');
    return useLandingGithubAndVersion({ language: ref('zh-CN'), t: (key: string) => key });
}

describe('landing version source merge order', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.doUnmock('../../src/config/appVersion');
    });

    it('keeps a newer URL ?v= version when older cache/README arrive later, and does not persist it', async () => {
        const storage = createStorage();
        storage.setItem('webgis-app-version-v1', 'V3.7.43');
        vi.stubGlobal('localStorage', storage);
        vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, text: async () => '当前版本 V3.7.43' })));

        const gh = await loadWith('?v=3.7.43', 'V3.7.43');
        expect(gh.heroVersion.value).toBe('V3.7.43');

        gh.applyLocalCaches();
        expect(gh.heroVersion.value).toBe('V3.7.43');

        await gh.fetchAppVersion();
        expect(gh.heroVersion.value).toBe('V3.7.43');
        expect(storage.getItem('webgis-app-version-v1')).toBe('V3.7.43');
    });

    it('never regresses a newer cached version when README reports an older one', async () => {
        const storage = createStorage();
        storage.setItem('webgis-app-version-v1', 'V3.7.43');
        vi.stubGlobal('localStorage', storage);
        vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, text: async () => '当前版本 V3.7.43' })));

        const gh = await loadWith('', 'V3.7.43');
        gh.applyLocalCaches();
        expect(gh.heroVersion.value).toBe('V3.7.43');

        await gh.fetchAppVersion();
        expect(gh.heroVersion.value).toBe('V3.7.43');
        expect(storage.getItem('webgis-app-version-v1')).toBe('V3.7.43');
    });
});
