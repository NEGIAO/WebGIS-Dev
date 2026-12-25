import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiMocks = vi.hoisted(() => ({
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

import { createPersonalConfigMethods } from '../../src/domains/common/chat/composables/agentConfig/personalConfig';

function makeConfig() {
    return {
        userConfigDraft: {
            api_key: 'sk-test',
            base_url: 'https://api.example.com/v1',
            model: 'demo-model',
            system_prompt: 'sys',
            timeout_seconds: 45,
            max_tokens: 1024,
            temperature: 0.2,
            top_p: 0.9,
            extra_body: {},
        },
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
        userConfigSaving: false,
        reloadAgentConfig: vi.fn(async () => {}),
        loadAvailableModels: vi.fn(async () => {}),
    };
}

describe('saveUserConfig 个人 Key 保存状态一致性', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        apiMocks.apiAgentUpdateUserConfig.mockReset();
        apiMocks.apiAgentSaveModelPreference.mockResolvedValue({});
    });

    it('后端拒绝时不切换模式、不清空输入、不提示成功，而是提示保存失败', async () => {
        const config = makeConfig();
        const message = { success: vi.fn(), error: vi.fn(), warning: vi.fn() };
        apiMocks.apiAgentUpdateUserConfig.mockRejectedValue(new Error('invalid api key'));

        const methods = createPersonalConfigMethods(config, { message });
        await methods.saveUserConfig();

        expect(config.isPersonalMode).toBe(false);
        expect(config.directConfig.api_key).toBe('');
        expect(config.userConfigDraft.api_key).toBe('sk-test');
        expect(message.success).not.toHaveBeenCalled();
        expect(message.error).toHaveBeenCalledWith(expect.stringContaining('保存配置失败'));
        expect(config.reloadAgentConfig).not.toHaveBeenCalled();
    });

    it('后端保存成功后才切换个人 Key 模式并提示成功', async () => {
        const config = makeConfig();
        const message = { success: vi.fn(), error: vi.fn(), warning: vi.fn() };
        apiMocks.apiAgentUpdateUserConfig.mockResolvedValue({ status: 'success' });

        const methods = createPersonalConfigMethods(config, { message });
        await methods.saveUserConfig();

        expect(config.isPersonalMode).toBe(true);
        expect(config.isDefaultAIMode).toBe(false);
        expect(config.directConfig.api_key).toBe('sk-test');
        expect(config.userConfigDraft.api_key).toBe('');
        expect(message.success).toHaveBeenCalledTimes(1);
        expect(message.error).not.toHaveBeenCalled();
        expect(config.reloadAgentConfig).toHaveBeenCalledWith(false);
        expect(config.loadAvailableModels).toHaveBeenCalled();
    });
});
