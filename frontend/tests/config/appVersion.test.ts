import { afterEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import {
    FALLBACK_APP_VERSION,
    isFallbackVersion,
    LOCAL_APP_VERSION,
    pickNewerVersion,
    readUrlAppVersion,
} from '../../src/config/appVersion';

declare const __APP_VERSION__: string;

describe('落地页版本基线与远端/缓存合并', () => {
    it('构建版本直接来自 __APP_VERSION__，不再维护第二份手写版本号', () => {
        expect(LOCAL_APP_VERSION).toMatch(/^V\d+\.\d+\.\d+$/);
        // 构建期常量存在时必须逐字一致：任何手写副本都会在这里暴露漂移。
        const injected = String(typeof __APP_VERSION__ === 'undefined' ? '' : __APP_VERSION__).trim();
        if (injected) expect(LOCAL_APP_VERSION).toBe(injected);
    });

    it('旧版本、同版本与非法版本都不得覆盖本地基线', () => {
        expect(pickNewerVersion('V3.7.34', 'V3.7.33')).toBe('V3.7.34');
        expect(pickNewerVersion('V3.7.34', 'V3.7.34')).toBe('V3.7.34');
        expect(pickNewerVersion('V3.7.34', 'V0.0.0')).toBe('V3.7.34');
        expect(pickNewerVersion('V3.7.34', '')).toBe('V3.7.34');
        expect(pickNewerVersion('V3.7.34', 'unknown')).toBe('V3.7.34');
    });

    it('只有更新的远端版本才被采用（含跨主次版本与两段式版本）', () => {
        expect(pickNewerVersion('V3.7.34', 'V3.7.35')).toBe('V3.7.35');
        expect(pickNewerVersion('V3.7.34', 'V3.8.0')).toBe('V3.8.0');
        expect(pickNewerVersion('V3.7.34', 'V4.0.0')).toBe('V4.0.0');
        expect(pickNewerVersion('V3.7.34', '3.7.35')).toBe('V3.7.35');
        expect(pickNewerVersion('V3.7.34', 'v3.8')).toBe('V3.8.0');
    });
});

describe('URL ?v= 版本读取（首屏徽章候选来源）', () => {
    it('接受纯数字 / V 前缀 / 两段式写法并规范化', () => {
        expect(readUrlAppVersion('?v=3.7.42')).toBe('V3.7.42');
        expect(readUrlAppVersion('?foo=1&v=V3.7.42')).toBe('V3.7.42');
        expect(readUrlAppVersion('v=3.8')).toBe('V3.8.0');
    });

    it('缺省、非法与退化占位值一律返回空串', () => {
        expect(readUrlAppVersion('')).toBe('');
        expect(readUrlAppVersion('?foo=1')).toBe('');
        expect(readUrlAppVersion('?v=0.0.0')).toBe('');
        expect(readUrlAppVersion('?v=abc')).toBe('');
        expect(readUrlAppVersion('?v=3.7.42.1')).toBe('');
    });

    it('退化占位版本判定：无法解析或三段全 0', () => {
        expect(FALLBACK_APP_VERSION).toBe('V0.0.0');
        expect(isFallbackVersion(FALLBACK_APP_VERSION)).toBe(true);
        expect(isFallbackVersion('')).toBe(true);
        expect(isFallbackVersion(undefined)).toBe(true);
        expect(isFallbackVersion('V0.0.1')).toBe(false);
        expect(isFallbackVersion('V3.7.42')).toBe(false);
    });

    it('URL 版本与其它来源同走「只更新不回退」闸门', () => {
        expect(pickNewerVersion('V3.7.42', readUrlAppVersion('?v=3.7.41'))).toBe('V3.7.42');
        expect(pickNewerVersion('V3.7.42', readUrlAppVersion('?v=3.7.42'))).toBe('V3.7.42');
        expect(pickNewerVersion('V3.7.42', readUrlAppVersion('?v=3.7.43'))).toBe('V3.7.43');
    });
});

describe('首屏版本徽章（useLandingGithubAndVersion）', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.doUnmock('../../src/config/appVersion');
    });

    /** 每次用全新模块实例加载 composable；baseline 用于替换构建基线（打桩 appVersion 模块） */
    async function loadWith(search: string, baseline?: string) {
        vi.resetModules();
        vi.doUnmock('../../src/config/appVersion');
        if (baseline) {
            vi.doMock('../../src/config/appVersion', async () => ({
                ...(await vi.importActual<typeof import('../../src/config/appVersion')>('../../src/config/appVersion')),
                LOCAL_APP_VERSION: baseline,
            }));
        }
        // node 测试环境无 window：打桩入口 injectAppVersionToUrl() 写入后的根 search
        vi.stubGlobal('window', { location: { search } });
        const { useLandingGithubAndVersion } = await import('../../src/app/composables/useLandingGithubAndVersion');
        return useLandingGithubAndVersion({ language: ref('zh-CN'), t: (key: string) => key });
    }

    it('无 URL 版本时徽章即构建基线（与 README 同源，不隐藏）', async () => {
        const gh = await loadWith('');
        expect(gh.heroVersion.value).toBe(LOCAL_APP_VERSION);
        expect(gh.heroVersion.value).not.toBe('');
    });

    it('URL 版本较旧被闸门拦下，较新才覆盖', async () => {
        const [major, minor, patch] = LOCAL_APP_VERSION.slice(1).split('.').map(Number);
        expect((await loadWith(`?v=${major}.${minor}.${patch + 1}`)).heroVersion.value).toBe(
            `V${major}.${minor}.${patch + 1}`
        );
        expect((await loadWith(`?v=${major}.${minor}.${Math.max(0, patch - 1)}`)).heroVersion.value).toBe(
            LOCAL_APP_VERSION
        );
    });

    it('退化构建（V0.0.0）下徽章隐藏，页脚走无版本号兜底文案', async () => {
        const gh = await loadWith('', FALLBACK_APP_VERSION);
        expect(gh.heroVersion.value).toBe('');
        expect(gh.ossOriginText.value).toBe('landing.ossOriginFallback');
    });

    it('退化构建下 URL 带有效版本时可被采信（候选来源经同一闸门）', async () => {
        const gh = await loadWith('?v=3.7.42', FALLBACK_APP_VERSION);
        expect(gh.heroVersion.value).toBe('V3.7.42');
        expect(gh.ossOriginText.value).toBe('landing.ossOrigin');
    });
});
