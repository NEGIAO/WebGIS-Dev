import { describe, expect, it } from 'vitest';
import {
    normalizeAdminStreamMode,
    normalizeStreamMode,
    resolveStreamMode,
    shouldUseStream,
} from '../../src/domains/common/chat/composables/agentConfig/streamPolicy';

describe('流式模式四态归一化（V3.7.25）', () => {
    it('用户偏好接受 default/auto/on/off，非法值回落 default', () => {
        expect(normalizeStreamMode('default')).toBe('default');
        expect(normalizeStreamMode('auto')).toBe('auto');
        expect(normalizeStreamMode(' ON ')).toBe('on');
        expect(normalizeStreamMode('off')).toBe('off');
        expect(normalizeStreamMode('garbage')).toBe('default');
        expect(normalizeStreamMode(null)).toBe('default');
    });

    it('管理员默认只接受三态，default/非法值回落 auto（避免循环引用）', () => {
        expect(normalizeAdminStreamMode('auto')).toBe('auto');
        expect(normalizeAdminStreamMode('on')).toBe('on');
        expect(normalizeAdminStreamMode('off')).toBe('off');
        expect(normalizeAdminStreamMode('default')).toBe('auto');
        expect(normalizeAdminStreamMode(undefined)).toBe('auto');
    });
});

describe('两层解析：用户偏好 default 继承管理员默认', () => {
    it('default 分别继承 auto/on/off 三种管理员值', () => {
        expect(resolveStreamMode('default', 'auto')).toBe('auto');
        expect(resolveStreamMode('default', 'on')).toBe('on');
        expect(resolveStreamMode('default', 'off')).toBe('off');
    });

    it('用户显式 auto/on/off 覆盖管理员默认', () => {
        expect(resolveStreamMode('auto', 'off')).toBe('auto');
        expect(resolveStreamMode('on', 'off')).toBe('on');
        expect(resolveStreamMode('off', 'on')).toBe('off');
    });

    it('管理员值非法时 default 回落 auto', () => {
        expect(resolveStreamMode('default', 'garbage')).toBe('auto');
    });

    it('解析结果永不返回 default', () => {
        const results = ['default', 'auto', 'on', 'off', null].flatMap((pref) =>
            ['auto', 'on', 'off', 'default', null].map((admin) => resolveStreamMode(pref, admin)),
        );
        expect(results.every((r) => r !== 'default')).toBe(true);
    });
});

describe('端点判定：仅 off 走非流式', () => {
    it('default/auto/on 均走流式，off 关闭', () => {
        expect(shouldUseStream('default')).toBe(true);
        expect(shouldUseStream('auto')).toBe(true);
        expect(shouldUseStream('on')).toBe(true);
        expect(shouldUseStream('off')).toBe(false);
    });
});
