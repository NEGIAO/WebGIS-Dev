/**
 * 后端代理通道 draft-then-commit 回归（配置面板「不点保存不生效」）
 *
 * 根因：`callLLM` 代理分支曾直接读取面板 v-model 绑定的 `config.userConfigDraft`，
 * 用户选了模型/改了参数即使没点保存，下一次对话请求就带上 `override_*`，
 * 后端采信后即时生效——违反「必须点保存才生效」的明确约束。
 *
 * 修复：新增 `committedProxyOverrides` 快照；`llmCall` 只读快照，
 * `saveUserConfig` 在后端确认保存成功后才重建快照；保存失败不污染。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiMocks = vi.hoisted(() => ({
    apiAgentChatCompletions: vi.fn(),
    apiAgentChatCompletionsStream: vi.fn(),
    apiAgentChatDefaultProxy: vi.fn(),
    apiAgentChatProxy: vi.fn(),
    apiAgentChatProxyStream: vi.fn(),
    defaultProxyChatStream: vi.fn(),
    apiAgentGetChatConfig: vi.fn(),
    apiAgentGetUserConfig: vi.fn(),
    apiAgentListModels: vi.fn(),
    apiAgentSaveModelPreference: vi.fn(),
    apiAgentUpdateUserConfig: vi.fn(),
}));

vi.mock('@/api/backend/agent', () => apiMocks);
vi.mock('@common/user/stores/useUserPreferencesStore', () => ({
    USER_PREFERENCE_AGENT_MODEL_KEY: 'webgis:pref:agent_model',
    readCachedPreferredAgentModel: vi.fn(() => ''),
    useUserPreferencesStore: vi.fn(() => ({ savePreferences: vi.fn(async () => {}) })),
}));

import { emptyCommittedProxyOverrides } from '../../src/domains/common/chat/composables/agentConfig/configState';
import { createLlmCallMethod } from '../../src/domains/common/chat/composables/agentConfig/llmCall';
import { createPersonalConfigMethods } from '../../src/domains/common/chat/composables/agentConfig/personalConfig';

function makeConfig() {
    return {
        userConfigDraft: {
            api_key: '',
            base_url: '',
            model: '',
            system_prompt: '',
            timeout_seconds: 45,
            max_tokens: 65536,
            temperature: 1,
            top_p: 0.95,
            extra_body: {},
        },
        committedProxyOverrides: emptyCommittedProxyOverrides(),
        directConfig: {
            api_key: '',
            base_url: '',
            model: '',
            system_prompt: '',
            timeout_seconds: 45,
            max_tokens: 65536,
            temperature: 1,
        },
        isDefaultAIMode: false,
        isPersonalMode: false,
        streamMode: 'off',
        adminStreamMode: 'auto',
        userConfigSaving: false,
        reloadAgentConfig: vi.fn(async () => {}),
        loadAvailableModels: vi.fn(async () => {}),
        loadUserConfig: vi.fn(async () => {}),
    };
}

const message = { success: vi.fn(), error: vi.fn(), warning: vi.fn() };

/** 模拟后端 POST /api/agent/user-config 的真实返回：saved.provider_overrides 为归一化后的已存值 */
function mockSavedEcho() {
    apiMocks.apiAgentUpdateUserConfig.mockImplementation(async (payload: any) => ({
        status: 'success',
        data: {
            saved: {
                provider_overrides: {
                    base_url: payload?.base_url || '',
                    model: payload?.model || '',
                    system_prompt: payload?.system_prompt || '',
                    timeout_seconds: payload?.timeout_seconds ?? null,
                    max_tokens: payload?.max_tokens ?? null,
                    temperature: payload?.temperature ?? null,
                    top_p: payload?.top_p ?? null,
                    extra_body: payload?.extra_body ?? null,
                },
            },
        },
    }));
}

async function callProxy(config: ReturnType<typeof makeConfig>) {
    apiMocks.apiAgentChatCompletions.mockClear();
    apiMocks.apiAgentChatCompletions.mockResolvedValue({ data: { reply: 'ok', model: 'fallback' } });
    const { callLLM } = createLlmCallMethod(config);
    await callLLM({ message: 'hi', history: [], systemPrompt: 'sys', tools: [] });
    expect(apiMocks.apiAgentChatCompletions).toHaveBeenCalledTimes(1);
    return apiMocks.apiAgentChatCompletions.mock.calls[0][0];
}

describe('后端代理模式：草稿未保存不得进入请求 override', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        apiMocks.apiAgentSaveModelPreference.mockResolvedValue({});
    });

    it('只改草稿（含模型/URL/Key/参数）未点保存，请求不携带任何新 override', async () => {
        const config = makeConfig();
        // 模拟面板 v-model 修改：草稿里选了模型和自定义参数，但从未点保存
        Object.assign(config.userConfigDraft, {
            api_key: 'sk-unsaved',
            base_url: 'https://evil.example.com/v1',
            model: 'unsaved-model',
            timeout_seconds: 120,
            max_tokens: 999,
            temperature: 0.1,
            top_p: 0.2,
            extra_body: { enable_thinking: true },
        });

        const payload = await callProxy(config);

        for (const key of [
            'override_base_url',
            'override_api_key',
            'override_model',
            'override_timeout_seconds',
            'override_max_tokens',
            'override_temperature',
            'override_top_p',
            'override_extra_body',
        ]) {
            expect(payload).not.toHaveProperty(key);
        }
    });

    it('保存成功后，请求携带已保存的 override（来自 committed 快照而非草稿）', async () => {
        const config = makeConfig();
        Object.assign(config.userConfigDraft, {
            model: 'saved-model',
            system_prompt: 'saved prompt',
            timeout_seconds: 90,
            max_tokens: 2048,
            temperature: 0.3,
            top_p: 0.7,
            extra_body: { foo: 'bar' },
        });
        mockSavedEcho();

        const methods = createPersonalConfigMethods(config, { message });
        await methods.saveUserConfig();

        expect(apiMocks.apiAgentUpdateUserConfig).toHaveBeenCalledTimes(1);
        expect(config.committedProxyOverrides.model).toBe('saved-model');

        // 保存后再改草稿但不保存：请求仍只带已提交的 override
        config.userConfigDraft.model = 'unsaved-after-save';
        config.userConfigDraft.temperature = 1.9;

        const payload = await callProxy(config);
        expect(payload.override_model).toBe('saved-model');
        expect(payload.override_timeout_seconds).toBe(90);
        expect(payload.override_max_tokens).toBe(2048);
        expect(payload.override_temperature).toBe(0.3);
        expect(payload.override_top_p).toBe(0.7);
        expect(payload.override_extra_body).toEqual({ foo: 'bar' });
        // 个人 Key 不写进代理快照（个人 Key 模式走 directConfig 通道）
        expect(payload).not.toHaveProperty('override_api_key');
        expect(payload).not.toHaveProperty('override_base_url');
    });

    it('快照以保存后的后端 echo 为准：未落库的数值字段保持 undefined，不发送 override', async () => {
        const config = makeConfig();
        config.userConfigDraft.model = 'only-model';
        // 后端只回显 model，数值字段为 null（表示未保存过）→ 快照不得用前端默认值 45/65536/1/0.95 占位
        apiMocks.apiAgentUpdateUserConfig.mockResolvedValue({
            status: 'success',
            data: {
                saved: {
                    provider_overrides: {
                        model: 'only-model',
                        timeout_seconds: null,
                        max_tokens: null,
                        temperature: null,
                        top_p: null,
                        extra_body: null,
                    },
                },
            },
        });

        const methods = createPersonalConfigMethods(config, { message });
        await methods.saveUserConfig();

        const payload = await callProxy(config);
        expect(payload.override_model).toBe('only-model');
        for (const key of [
            'override_timeout_seconds',
            'override_max_tokens',
            'override_temperature',
            'override_top_p',
            'override_extra_body',
        ]) {
            expect(payload).not.toHaveProperty(key);
        }
    });

    it('数值输入框清空时回退默认值，而非被 Number("") 静默变成 0', async () => {
        const config = makeConfig();
        Object.assign(config.userConfigDraft, {
            model: 'blank-numeric',
            timeout_seconds: '',
            max_tokens: '',
            temperature: '',
            top_p: '',
        });
        mockSavedEcho();

        const methods = createPersonalConfigMethods(config, { message });
        await methods.saveUserConfig();

        const sent = apiMocks.apiAgentUpdateUserConfig.mock.calls[0][0];
        expect(sent.timeout_seconds).toBe(45);
        expect(sent.max_tokens).toBe(65536);
        expect(sent.temperature).toBe(1);
        expect(sent.top_p).toBe(0.95);
    });

    it('保存失败（后端拒绝）时快照不被草稿污染，请求仍不带 override', async () => {
        const config = makeConfig();
        Object.assign(config.userConfigDraft, { model: 'rejected-model', temperature: 0.5 });
        apiMocks.apiAgentUpdateUserConfig.mockRejectedValue(new Error('invalid api key'));

        const methods = createPersonalConfigMethods(config, { message });
        await methods.saveUserConfig();

        expect(config.committedProxyOverrides).toEqual(emptyCommittedProxyOverrides());
        const payload = await callProxy(config);
        expect(payload).not.toHaveProperty('override_model');
        expect(payload).not.toHaveProperty('override_temperature');
    });

    it('恢复平台默认提交成功后清空代理快照', async () => {
        const config = makeConfig();
        config.committedProxyOverrides = {
            ...emptyCommittedProxyOverrides(),
            model: 'old-model',
            temperature: 0.2,
        };
        apiMocks.apiAgentGetUserConfig.mockResolvedValue({ data: {} });
        apiMocks.apiAgentUpdateUserConfig.mockResolvedValue({ status: 'success' });

        const methods = createPersonalConfigMethods(config, { message });
        await methods.resetProviderOverrides();

        expect(config.committedProxyOverrides).toEqual(emptyCommittedProxyOverrides());
        const payload = await callProxy(config);
        expect(payload).not.toHaveProperty('override_model');
        expect(payload).not.toHaveProperty('override_temperature');
    });

    it('后端 echo 只回显草稿，不改写已提交快照（打开配置面板不等于保存）', async () => {
        const config = makeConfig();
        const committed = {
            ...emptyCommittedProxyOverrides(),
            model: 'saved-model',
            temperature: 0,
            top_p: 0,
            extra_body: { saved: true },
        };
        config.committedProxyOverrides = committed;
        apiMocks.apiAgentGetUserConfig.mockResolvedValue({
            data: {
                personal: {
                    model: 'echo-model',
                    temperature: 0.9,
                    top_p: 0.8,
                    base_url: 'https://echo.example.com/v1',
                },
                effective: { model: 'effective-model', max_tokens: 123 },
            },
        });

        const methods = createPersonalConfigMethods(config, { message });
        await methods.loadUserConfig(false);

        expect(config.committedProxyOverrides).toEqual(committed);
        expect(config.userConfigDraft.model).toBe('echo-model');
        expect(config.userConfigDraft.base_url).toBe('https://echo.example.com/v1');

        const payload = await callProxy(config);
        expect(payload.override_model).toBe('saved-model');
        expect(payload.override_temperature).toBe(0);
        expect(payload.override_top_p).toBe(0);
        expect(payload.override_extra_body).toEqual({ saved: true });
        expect(payload).not.toHaveProperty('override_base_url');
    });

    it('保留合法 0 值，且 base_url/api_key 仍维持成对透传护栏', async () => {
        const config = makeConfig();
        Object.assign(config.userConfigDraft, {
            model: 'zero-model',
            temperature: 0,
            top_p: 0,
            max_tokens: 1,
            extra_body: {},
        });
        mockSavedEcho();

        const methods = createPersonalConfigMethods(config, { message });
        await methods.saveUserConfig();

        let payload = await callProxy(config);
        expect(payload.override_model).toBe('zero-model');
        expect(payload.override_temperature).toBe(0);
        expect(payload.override_top_p).toBe(0);
        expect(payload.override_max_tokens).toBe(1);
        expect(payload.override_extra_body).toEqual({});

        // 即使快照被外部带上 URL/Key，也维持成对护栏：只有 URL 不发送，成对才发送，
        // 避免平台 Key 被发往自定义地址（后端同口径返回 400）。
        config.committedProxyOverrides = {
            ...config.committedProxyOverrides,
            base_url: 'https://custom.example.com/v1',
        };
        payload = await callProxy(config);
        expect(payload).not.toHaveProperty('override_base_url');

        config.committedProxyOverrides = {
            ...config.committedProxyOverrides,
            api_key: 'sk-custom',
        };
        payload = await callProxy(config);
        expect(payload.override_base_url).toBe('https://custom.example.com/v1');
        expect(payload.override_api_key).toBe('sk-custom');
    });
});
