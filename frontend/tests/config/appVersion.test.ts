import { describe, expect, it } from 'vitest';
import { LOCAL_APP_VERSION, pickNewerVersion } from '../../src/config/appVersion';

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
