/**
 * 路由模式与服务状态（默认 AI / 个人 Key / 后端代理）
 *
 * 从 useChatAgentConfig 拆出：模式判定、切换、服务状态与额度刷新。
 * 方法挂在同一个 reactive 对象上，内部通过 config.xxx() 互调。
 */

import {
    apiAgentGetChatConfig,
    apiAgentListModels,
    apiGetDefaultAIConfig,
} from '@/api/backend/agent';
import { readCachedPreferredAgentModel } from '@common/user/stores/useUserPreferencesStore';
import { emptyDirectConfig, normalizeQuota, readSavedModel } from './configState';
import { normalizeAdminStreamMode } from './streamPolicy';

export interface RoutingMethodDeps {
    /** useMessage 实例（toast 提示） */
    message: any;
    /** 路由模式切换后的回调（容器用于刷新欢迎语） */
    onModeChanged?: () => void;
}

/**
 * 创建路由模式相关方法
 * @param config 共享的 reactive 配置对象
 * @param deps 依赖注入（见 RoutingMethodDeps）
 */
export function createRoutingMethods(
    config: any,
    { message, onModeChanged = () => {} }: RoutingMethodDeps,
) {
    return {
        applyQuota(raw: any) {
            config.quota = normalizeQuota(raw || {});
        },

        /** 从直连配置同步草稿（个人 Key/默认 AI 模式下打开配置面板时） */
        syncDraftFromDirectConfig() {
            if (!config.isDirectMode) return;
            const dc = config.directConfig;
            config.userConfigDraft = {
                api_key: dc.api_key,
                base_url: dc.base_url,
                // 默认 AI 模式下草稿模型展示用户在该模式的选择（defaultAIModel），
                // 避免面板重开后显示回管理员默认值、与真实请求模型不一致
                model: config.isDefaultAIMode && config.defaultAIModel ? config.defaultAIModel : dc.model,
                system_prompt: dc.system_prompt,
                timeout_seconds: dc.timeout_seconds,
                max_tokens: dc.max_tokens,
                temperature: dc.temperature,
                top_p: dc.top_p,
                extra_body: dc.extra_body,
            };
        },

        /** 加载管理员配置的默认 AI（成功则切入免费共享模式） */
        async loadDefaultAIConfig() {
            try {
                const result = await apiGetDefaultAIConfig();
                const data = result?.data || result || {};
                if (data.is_configured && data.base_url && data.model) {
                    config.isDefaultAIMode = true;
                    config.directConfig = {
                        ...emptyDirectConfig(),
                        base_url: String(data.base_url || ''),
                        model: String(data.model || ''),
                        ...(Number(data.timeout_seconds) > 0 ? { timeout_seconds: Number(data.timeout_seconds) } : {}),
                        ...(Number(data.max_tokens) > 0 ? { max_tokens: Number(data.max_tokens) } : {}),
                    };
                    config.modelName = data.model;
                    config.serviceReady = true;
                    config.statusHint = `免费共享模式：使用管理员配置的 ${data.model}（不扣额度，参数与高速额度通道独立）。`;
                } else {
                    config.isDefaultAIMode = false;
                }
            } catch {
                config.isDefaultAIMode = false;
            }
        },

        /** 显式切换到指定路由模式（三模式：free / quota / personal） */
        async switchRoutingMode(target: 'default-ai' | 'proxy' | 'personal'): Promise<boolean> {
            if (target === 'personal') {
                if (config.isPersonalMode) return true;
                if (!config.directConfig?.api_key) {
                    return false;
                }
                config.isDefaultAIMode = false;
                config.isPersonalMode = true;
                message.success('已切换为个人直连模式（浏览器直连优先，跨域自动回退）');
            } else if (target === 'default-ai') {
                await config.loadDefaultAIConfig();
                if (!config.isDefaultAIMode) {
                    message.warning('管理员尚未配置免费共享通道，请使用高速额度模式或填写个人 API Key');
                    return false;
                }
                config.isPersonalMode = false;
                message.success('已切换为免费共享模式（不扣额度）');
            } else {
                const preservedModel = config.isPersonalMode ? config.directConfig.model : '';
                config.isDefaultAIMode = false;
                config.isPersonalMode = false;
                config.directConfig = emptyDirectConfig(preservedModel);
                message.success('已切换为高速额度模式（托管多渠道，按 token 扣额度）');
            }
            config.syncDraftFromDirectConfig();
            onModeChanged();
            await config.reloadAgentConfig(false);
            await config.loadUserConfig(false);
            await config.loadAvailableModels();
            return true;
        },

        /** 切换路由模式：免费共享/个人直连 ←→ 高速额度（保留旧签名兼容） */
        async toggleRoutingMode() {
            if (config.isDirectMode) {
                await config.switchRoutingMode('proxy');
            } else {
                await config.switchRoutingMode('default-ai');
            }
        },

        /** 刷新服务状态（三种模式分别处理模型/额度/提示语） */
        async reloadAgentConfig(showToast = false) {
            try {
                // V3.7.25：本轮刷新内 /chat/config 只请求一次——管理员流式默认值与各模式的
                // 服务状态 / 额度共用同一份结果。旧实现除顶部这次外，「个人 Key」与「后端代理」
                // 分支各再请求一次（两种模式均为 2 次/轮），且两次快照可能互相不一致。
                // 缓存 Promise（而非结果）：失败同样缓存，各调用点沿用原有 try/catch 语义
                // （个人 Key 分支吞掉、后端代理分支抛给外层），错误行为不变。
                let chatConfigPromise: Promise<any> | null = null;
                const loadChatConfig = () => {
                    if (!chatConfigPromise) {
                        chatConfigPromise = apiAgentGetChatConfig().then(
                            (res: any) => res?.data || res || {},
                        );
                    }
                    return chatConfigPromise;
                };

                // 管理员流式默认值（用户偏好 default 时继承）。独立 try：该读取失败不得
                // 影响服务状态刷新主流程，保留上次值或默认 auto。
                try {
                    const adminMode = (await loadChatConfig())?.provider?.stream_mode;
                    if (adminMode !== undefined && adminMode !== null) {
                        config.adminStreamMode = normalizeAdminStreamMode(adminMode);
                    }
                } catch {
                    /* noop：保留上次值或默认 auto */
                }

                if (config.isDefaultAIMode) {
                    config.serviceReady = true;
                    // 实际请求模型 = 用户在默认 AI 模式下的选择（defaultAIModel）优先于管理员默认值
                    config.modelName =
                        config.defaultAIModel ||
                        config.directConfig.model ||
                        config.modelName ||
                        '未配置';
                    // 默认 AI 模式使用免费共享通道，不扣用户额度、不受限制
                    config.statusHint = `免费共享模式：使用 ${config.modelName}（不扣额度；遇限流/超时可一键切至高速额度）。`;
                } else if (config.isPersonalMode) {
                    config.serviceReady = true;
                    config.statusHint = config.directBrowser !== false
                        ? '个人直连模式：浏览器直连上游优先（遇跨域/网络受阻自动回退后端代理）。'
                        : '个人直连模式：当前设为经后端代理转发。';

                    try {
                        const dc = config.directConfig;
                        const modelsResult = await apiAgentListModels({
                            override_base_url: dc.base_url,
                            override_api_key: dc.api_key,
                        });
                        const modelsData = modelsResult?.data || modelsResult || {};
                        const models = Array.isArray(modelsData?.models) ? modelsData.models : [];

                        if (models.length > 0) {
                            const chatModels = models.filter((m: any) => m?.chat_compatible !== false);
                            const pool = chatModels.length > 0 ? chatModels : models;
                            // 个人 Key 模式使用用户自己的 API Key，与账号偏好（后端代理模式）无关，
                            // 只使用按模式隔离的 localStorage，避免跨模式污染
                            const savedModel = readSavedModel(false, true);
                            const preferredModel =
                                (savedModel && pool.some((m: any) => m.id === savedModel) && savedModel) ||
                                '';
                            // 优先级：已保存选择 → dc.model（用户保存过的配置）→ 首个可聊模型兜底。
                            // 旧逻辑把 pool[0] 排在 dc.model 之前，只要 localStorage 为空，
                            // reload 就会用列表第一项覆盖用户已保存/刚选择的模型。
                            const selectedModel =
                                preferredModel || String(dc.model || '') || String(pool[0]?.id || '');
                            if (selectedModel) {
                                config.directConfig.model = selectedModel;
                                config.modelName = selectedModel;
                            } else {
                                config.modelName = dc.model || '未配置';
                            }
                            config.statusHint = config.directBrowser !== false
                                ? `个人直连模式：已选 ${config.modelName}（共 ${pool.length} 个可用），浏览器直连优先。`
                                : `个人直连模式：已选 ${config.modelName}（共 ${pool.length} 个可用），经后端代理转发。`;
                        } else {
                            config.modelName = dc.model || '未配置';
                            config.statusHint = '个人 Key 模式：未获取到可用模型列表，使用配置中的默认模型。';
                        }
                    } catch (modelError: unknown) {
                        config.modelName = config.directConfig.model || '未配置';
                        config.statusHint = `个人 Key 模式：模型列表获取失败（${(modelError as { message?: string })?.message || String(modelError)}），使用默认模型。`;
                    }

                    try {
                        const data = await loadChatConfig();
                        config.applyQuota(data?.quota);
                    } catch {
                        // ignore
                    }
                } else {
                    const data = await loadChatConfig();

                    config.serviceReady = !!data?.service_ready;
                    config.modelName = String(data?.model || '');
                    config.applyQuota(data?.quota);

                    // 后端代理模式：管理员配置的模型优先；后端未配置时回退 账号偏好模型 → localStorage 上次选择
                    if (!config.modelName) {
                        const fallbackModel = readCachedPreferredAgentModel() || readSavedModel(false, false);
                        if (fallbackModel) {
                            config.modelName = fallbackModel;
                            config.userConfigDraft.model = fallbackModel;
                        }
                    }

                    if (config.serviceReady) {
                        config.statusHint = config.quotaExhausted
                            ? '今日对话额度已达上限，可切换免费共享或填写个人 API Key。'
                            : '高速额度模式已连接（托管多渠道，按 token 扣额度，密钥不暴露前端）。';
                    } else {
                        config.statusHint = '高速额度通道未完成配置。可切换免费共享或填写个人 API Key。';
                    }
                }

                if (showToast) message.success('已刷新 AI 服务状态');
            } catch (error: unknown) {
                if (!config.isDirectMode) config.serviceReady = false;
                const msg = (error as { message?: string })?.message || String(error);
                config.statusHint = `状态获取失败：${msg}`;
                if (showToast) message.error(`刷新失败：${msg}`);
            }
        },
    };
}
