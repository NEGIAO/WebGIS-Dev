/**
 * 管理后台 Agent 配置保存载荷白名单回归（V3.7.25 Code Review）
 *
 * 背景：`apiAdminUpdateAgentConfig` 是显式字段白名单——不在白名单里的字段一律静默丢弃。
 * V3.7.25 新增的管理员流式默认值 `stream_mode` 曾漏登记，导致管理后台选「自动 / 强制流式 /
 * 关闭」保存后后端永远收不到，`system_config.agent_stream_mode` 恒为默认 auto，
 * 「用户偏好=跟随管理员」整条链路形同虚设（且前端无任何报错）。
 *
 * 覆盖点：stream_mode 必须进载荷并做大小写/空白归一；未提供时不得凭空出现；
 * 白名单语义保持（未知字段仍丢弃）；旧 stream 布尔即使传入也不得转发（已彻底移除）。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { postMock } = vi.hoisted(() => ({ postMock: vi.fn() }));

vi.mock('../../src/api/backend/client', () => ({
    default: {
        get: vi.fn(),
        post: postMock,
        put: vi.fn(),
        patch: vi.fn(),
        delete: vi.fn(),
    },
}));

import { apiAdminUpdateAgentConfig } from '../../src/api/backend/admin';
import { buildSavePayload, DEFAULT_AGENT_CONFIG } from '../../src/domains/common/chat/composables/useAgentConfig';

/** 取最近一次 POST 的 (url, payload) */
function lastPost() {
    expect(postMock).toHaveBeenCalledTimes(1);
    const [url, payload] = postMock.mock.calls[0];
    return { url, payload };
}

describe('apiAdminUpdateAgentConfig 载荷白名单（V3.7.25）', () => {
    beforeEach(() => {
        postMock.mockClear();
        postMock.mockResolvedValue({ status: 'success', data: {} });
    });

    it('stream_mode 必须进入白名单载荷（否则管理员默认值永远存不进后端）', async () => {
        await apiAdminUpdateAgentConfig({
            base_url: 'https://upstream.test/v1',
            system_prompt: 'prompt',
            stream_mode: 'off',
        });

        const { url, payload } = lastPost();
        expect(url).toBe('/api/admin/agent/config');
        expect(payload.stream_mode).toBe('off');
    });

    it('stream_mode 做去空白 + 小写归一（后端 Literal 只认 auto/on/off 小写）', async () => {
        await apiAdminUpdateAgentConfig({ stream_mode: '  ON  ' });
        expect(lastPost().payload.stream_mode).toBe('on');
    });

    it('未提供 stream_mode 时不得凭空出现在载荷里（保持 exclude_unset 语义）', async () => {
        await apiAdminUpdateAgentConfig({ base_url: 'https://upstream.test/v1' });
        expect(lastPost().payload).not.toHaveProperty('stream_mode');
    });

    it('stream_mode 为 null 时同样不转发', async () => {
        await apiAdminUpdateAgentConfig({ base_url: 'https://upstream.test/v1', stream_mode: null });
        expect(lastPost().payload).not.toHaveProperty('stream_mode');
    });

    it('白名单语义不变：未知字段仍被丢弃', async () => {
        await apiAdminUpdateAgentConfig({
            base_url: 'https://upstream.test/v1',
            stream_mode: 'auto',
            unknown_field: 'should-be-dropped',
        });

        const { payload } = lastPost();
        expect(payload.stream_mode).toBe('auto');
        expect(payload).not.toHaveProperty('unknown_field');
    });

    it('旧 stream 布尔已彻底移除：即使调用方传入也不得转发（后端自始无此字段）', async () => {
        await apiAdminUpdateAgentConfig({ stream: false, stream_mode: 'on' });
        const { payload } = lastPost();
        expect(payload).not.toHaveProperty('stream');
        expect(payload.stream_mode).toBe('on');
    });
});

describe('admin buildSavePayload 数值清空回退默认（V3.7.41）', () => {
    it('temperature / top_p 清空为空串时回退 1 / 0.95，显式 0 仍保留', () => {
        const emptyResult = buildSavePayload({
            value: {
                ...DEFAULT_AGENT_CONFIG,
                base_url: 'https://upstream.test/v1',
                model: 'gpt-4o',
                system_prompt: 'prompt',
                temperature: '',
                top_p: '',
            },
        });
        expect(emptyResult.error).toBeUndefined();
        expect(emptyResult.payload?.temperature).toBe(1);
        expect(emptyResult.payload?.top_p).toBe(0.95);

        const zeroResult = buildSavePayload({
            value: {
                ...DEFAULT_AGENT_CONFIG,
                base_url: 'https://upstream.test/v1',
                model: 'gpt-4o',
                system_prompt: 'prompt',
                temperature: 0,
                top_p: 0,
            },
        });
        expect(zeroResult.error).toBeUndefined();
        expect(zeroResult.payload?.temperature).toBe(0);
        expect(zeroResult.payload?.top_p).toBe(0);
    });
});
