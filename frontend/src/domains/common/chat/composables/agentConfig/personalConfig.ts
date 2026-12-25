/**
 * 个人配置与模型列表（加载 / 保存 / 清除 / 恢复默认）
 *
 * 从 useChatAgentConfig 拆出：个人 Key 的读写与后端同步、可用模型列表拉取、
 * 模型偏好持久化、恢复平台默认参数。
 */

import {
    apiAgentGetChatConfig,
    apiAgentGetUserConfig,
    apiAgentListModels,
    apiAgentSaveModelPreference,
    apiAgentUpdateUserConfig,
} from '@/api/backend/agent';
import {
    USER_PREFERENCE_AGENT_MODEL_KEY,
    readCachedPreferredAgentModel,
    useUserPreferencesStore,
} from '@common/user/stores/useUserPreferencesStore';
import {
    defaultDraft,
    emptyCommittedProxyOverrides,
    emptyDirectConfig,
    readSavedModel,
    saveModel,
} from './configState';

export interface PersonalConfigMethodDeps {
    message: any;
}

/**
 * 创建个人配置与模型列表相关方法
 * @param config 共享的 reactive 配置对象
 * @param deps 依赖注入（见 PersonalConfigMethodDeps）
 */
export function createPersonalConfigMethods(
    config: any,
    { message }: PersonalConfigMethodDeps,
) {
    let loadModelsSeq = 0;

    return {
        async loadUserConfig(showToast = false) {
            try {
                const result = await apiAgentGetUserConfig();
                const data = result?.data || result || {};
                const personal = data?.personal || {};
                const effective = data?.effective || {};

                if (config.isDirectMode) {
                    config.syncDraftFromDirectConfig();
                } else {
                    config.userConfigDraft = {
                        api_key: '',
                        base_url: String(personal?.base_url || effective?.base_url || ''),
                        model: String(personal?.model || effective?.model || ''),
                        system_prompt: String(personal?.system_prompt || ''),
                        timeout_seconds: Number(personal?.timeout_seconds ?? effective?.timeout_seconds ?? 45),
                        max_tokens: Number(personal?.max_tokens ?? effective?.max_tokens ?? 65536),
                        temperature: Number(personal?.temperature ?? effective?.temperature ?? 1),
                        top_p: Number(personal?.top_p ?? effective?.top_p ?? 0.95),
                        extra_body:
                            personal?.extra_body ??
                            effective?.extra_body ??
                            defaultDraft().extra_body,
                    };
                }

                if (showToast) message.success('已加载你的 Agent 配置');
            } catch (error: unknown) {
                if (showToast) message.error(`加载个人配置失败：${(error as { message?: string })?.message || String(error)}`);
            }
        },

        /** 加载可用模型列表（区分个人 Key/代理模式；forceRefresh 跳过后端 180s 缓存） */
        async loadAvailableModels(forceRefresh = false) {
            const seq = ++loadModelsSeq;
            config.isLoadingModels = true;
            config.modelLoadHint = '正在加载模型列表...';

            try {
                let models: any[] = [];

                if (config.isDefaultAIMode) {
                    const response = await apiAgentListModels({
                        use_default_ai: true,
                        ...(forceRefresh ? { refresh: true } : {}),
                    });
                    if (seq !== loadModelsSeq) return;
                    const data = response?.data || response || {};
                    models = Array.isArray(data?.models) ? data.models : [];
                    config.modelLoadHint = models.length
                        ? `已加载 ${models.length} 个模型（默认 AI 模式）`
                        : '未从默认 AI 上游返回可用模型，请检查管理员配置的 Base URL / API Key。';

                    // 恢复该模式下用户已保存的模型选择（仅当它在上游列表内，避免跨模式误用），
                    // 并同步到草稿回显——defaultAIModel 是该模式的实际请求模型源，面板必须如实显示
                    if (!config.defaultAIModel) {
                        const saved = readSavedModel(true, false);
                        if (saved && models.some((m: any) => m.id === saved)) {
                            config.defaultAIModel = saved;
                        }
                    }
                    if (config.defaultAIModel) {
                        config.userConfigDraft.model = config.defaultAIModel;
                    }
                } else if (config.isPersonalMode) {
                    const dc = config.directConfig;
                    const response = await apiAgentListModels({
                        override_base_url: dc.base_url,
                        override_api_key: dc.api_key,
                        ...(forceRefresh ? { refresh: true } : {}),
                    });
                    if (seq !== loadModelsSeq) return;
                    const data = response?.data || response || {};
                    models = Array.isArray(data?.models) ? data.models : [];
                    config.modelLoadHint = models.length
                        ? `已加载 ${models.length} 个模型（个人 Key 模式）`
                        : '未从上游返回可用模型，请检查 Base URL / API Key 是否正确。';
                } else {
                    const overrideOptions: Record<string, any> = {};
                    const draftBaseUrl = String(config.userConfigDraft.base_url || '').trim();
                    const draftApiKey = String(config.userConfigDraft.api_key || '').trim();
                    // base_url 与 api_key 必须成对透传：只传 base_url 会让后端把平台 Key 发往该地址，
                    // 后端已 fail-closed 返回 400（见 utils._validate_override_base_url），此处同口径避免无谓报错。
                    if (draftBaseUrl && draftApiKey) {
                        overrideOptions.override_base_url = draftBaseUrl;
                        overrideOptions.override_api_key = draftApiKey;
                    } else if (draftApiKey) {
                        overrideOptions.override_api_key = draftApiKey;
                    }
                    if (forceRefresh) {
                        overrideOptions.refresh = true;
                    }

                    const response = await apiAgentListModels(overrideOptions);
                    if (seq !== loadModelsSeq) return;
                    const data = response?.data || response || {};
                    models = Array.isArray(data?.models) ? data.models : [];

                    if (!models.length) {
                        config.modelLoadHint = '未从上游返回可用模型，请检查 Base URL / API Key。';
                        if (data?.fallback_reason) {
                            config.modelLoadHint += `（${data.fallback_reason}）`;
                        }
                    } else {
                        config.modelLoadHint = `已加载 ${models.length} 个模型`;
                    }
                }

                config.configuredModels = models.filter((m: any) => m?.source !== 'upstream');
                config.upstreamModels = models.filter((m: any) => m?.source === 'upstream');

                // 草稿无模型时按 账号偏好 → 后端配置 → localStorage 上次选择 → 首个可聊模型 补齐。
                // 仅后端代理模式执行：direct 模式（默认 AI/个人 Key）的请求模型源各有所属
                // （defaultAIModel / directConfig.model），草稿仅用于回显；若在此用"首个模型"
                // 兜底并写入 localStorage，下次打开面板会被当作"已保存选择"恢复为实际请求模型——
                // 即"仅点开设置、未点保存，模型就被悄悄改成列表第一项"的根因。
                if (!config.isDirectMode && !String(config.userConfigDraft.model || '').trim()) {
                    // 账号偏好模型（用户中心-偏好设置）——草稿仅用于本次会话展示/请求，
                    // 不写 localStorage/后端偏好（Doc-First 场景：仅加载模型列表不等于保存选择）
                    const prefModel = readCachedPreferredAgentModel();
                    if (prefModel && models.some((m: any) => m.id === prefModel)) {
                        config.userConfigDraft.model = prefModel;
                        return;
                    }

                    const currentModel = String(
                        (await apiAgentGetChatConfig().catch(() => ({})))?.data?.model || '',
                    ).trim();
                    if (seq !== loadModelsSeq) return;

                    if (currentModel) {
                        config.userConfigDraft.model = currentModel;
                    } else {
                        const saved = readSavedModel(false, false);
                        if (saved && models.some((m: any) => m.id === saved)) {
                            config.userConfigDraft.model = saved;
                        } else if (models.length > 0) {
                            const chatModels = models.filter((m: any) => m?.chat_compatible !== false);
                            if (chatModels.length > 0) {
                                config.userConfigDraft.model = String(chatModels[0]?.id || '');
                                // 仅内存兜底：点开设置/加载模型不得悄悄改写已保存偏好
                            }
                        }
                    }
                }
            } catch (error: unknown) {
                if (seq !== loadModelsSeq) return;
                config.modelLoadHint = `加载模型列表失败: ${(error as { message?: string })?.message || String(error)}`;
                config.configuredModels = [];
                config.upstreamModels = [];

                const fallbackModel = String(config.userConfigDraft.model || config.modelName || '').trim();
                if (fallbackModel) {
                    config.configuredModels = [
                        { id: fallbackModel, name: `当前模型：${fallbackModel}`, source: 'configured' },
                    ];
                }
            } finally {
                if (seq === loadModelsSeq) {
                    config.isLoadingModels = false;
                }
            }
        },

        /** 保存个人配置（填 Key 则切入个人 Key 模式，同时同步后端） */
        async saveUserConfig() {
            config.userConfigSaving = true;
            try {
                const personalApiKey = String(config.userConfigDraft.api_key || '').trim();
                const draftBaseUrl = String(config.userConfigDraft.base_url || '').trim();

                // 默认 AI 模式（管理员 Key）：面板改动只属于该模式——
                // 模型选择持久化为 defaultAIModel（会话态）+ localStorage（按模式隔离）；
                // 禁止写入后端个人配置（agent_user_config 是「后端代理模式」的配置源，
                // 写入即造成"管理员模式选的模型变成后端代理模型"的跨模式污染）。
                // 同时不写入全局账号偏好（preferred_agent_model），避免污染后端代理模式的模型选择。
                if (config.isDefaultAIMode && !personalApiKey) {
                    config.defaultAIModel = String(config.userConfigDraft.model || '').trim();
                    if (config.defaultAIModel) {
                        saveModel(config.defaultAIModel, config.isDefaultAIMode, config.isPersonalMode);
                    }
                    config.userConfigDraft.api_key = '';
                    await config.reloadAgentConfig(false);
                    await config.loadAvailableModels();
                    message.success('已保存默认 AI 模式的模型选择（不影响后端代理配置）');
                    return;
                }

                // V3.7.8：Extra Body 文本 → JSON 对象（非法 JSON 阻止保存并提示）
                let extraBodyValue = config.userConfigDraft.extra_body ?? {};
                if (typeof extraBodyValue === 'string') {
                    const raw = (extraBodyValue as string).trim();
                    if (!raw) {
                        extraBodyValue = {};
                    } else {
                        try {
                            const parsed = JSON.parse(raw);
                            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                                throw new Error('not an object');
                            }
                            extraBodyValue = parsed;
                        } catch {
                            message.error('Extra Body 必须是合法的 JSON 对象');
                            return;
                        }
                    }
                    config.userConfigDraft.extra_body = extraBodyValue;
                }

                // 数值输入框清空（''）时回退默认值，而不是被 Number('') 静默变成 0；
                // 合法显式 0（temperature/top_p）仍保留。
                const toFiniteNumber = (raw: unknown): number | null => {
                    if (raw === '' || raw === null || raw === undefined) return null;
                    const n = Number(raw);
                    return Number.isFinite(n) ? n : null;
                };
                const timeoutRaw = toFiniteNumber(config.userConfigDraft.timeout_seconds);
                const maxTokensRaw = toFiniteNumber(config.userConfigDraft.max_tokens);
                const temperatureRaw = toFiniteNumber(config.userConfigDraft.temperature);
                const topPRaw = toFiniteNumber(config.userConfigDraft.top_p);
                const backendPayload: any = {
                    model: String(config.userConfigDraft.model || '').trim(),
                    system_prompt: String(config.userConfigDraft.system_prompt || '').trim(),
                    timeout_seconds: timeoutRaw !== null && timeoutRaw > 0 ? timeoutRaw : 45,
                    max_tokens: maxTokensRaw !== null && maxTokensRaw > 0 ? maxTokensRaw : 65536,
                    temperature: temperatureRaw ?? 1,
                    top_p: topPRaw ?? 0.95,
                    extra_body: config.userConfigDraft.extra_body,
                };

                if (personalApiKey) {
                    // 个人 Key 必须同步提交给后端；否则后端校验 base_url 时会认为“只有 URL 没有 Key”，
                    // 从而触发 override_base_url/override_api_key 成对校验失败。
                    backendPayload.api_key = personalApiKey;
                    backendPayload.base_url = draftBaseUrl;
                } else {
                    // V3.7.26：显式请求清除后端已存的个人 Key。此前保存只提交模型/参数，
                    // 后端 _upsert 在缺 api_key 字段时保留旧值 + runtime 个人 Key 优先，
                    // 导致用户清空输入框后请求仍用旧 Key 持续失败。与「清除个人 Key」按钮同口径。
                    backendPayload.clear_personal_key = true;
                }

                // 先落库再切换本地状态：后端拒绝（无效 Key/base_url、403、离线）时
                // 必须抛出到外层 catch 提示失败，绝不能先乐观切换模式并提示成功。
                const savedResponse = await apiAgentUpdateUserConfig(backendPayload);

                // draft-then-commit：后端确认保存成功后，用**后端归一化后的已存值**重建
                // 代理通道 override 快照（保存失败时本行不会执行，草稿改动不会污染快照）。
                // 关键：只带「后端 personal 行实际非空的字段」——backendPayload 对未改动的
                // 数值字段填的是前端默认值（45/65536/1/0.95），若照抄会让从未设置过的用户
                // 每次请求都用前端硬编码默认覆盖后端/管理员 runtime；用 saved.provider_overrides
                // 的 null/空语义还原「该项是否有已保存值」。个人 Key 不写快照（该通道走
                // directConfig），base_url 无成对 Key 时后端护栏本就拒绝，快照一律不携带。
                const savedOverrides = (savedResponse as any)?.data?.saved?.provider_overrides
                    || (savedResponse as any)?.saved?.provider_overrides
                    || {};
                const committedSnapshot: Record<string, any> = { ...emptyCommittedProxyOverrides() };
                const savedModel = String(savedOverrides.model || '').trim();
                if (savedModel) committedSnapshot.model = savedModel;
                if (savedOverrides.timeout_seconds !== null && savedOverrides.timeout_seconds !== undefined)
                    committedSnapshot.timeout_seconds = Number(savedOverrides.timeout_seconds);
                if (savedOverrides.max_tokens !== null && savedOverrides.max_tokens !== undefined)
                    committedSnapshot.max_tokens = Number(savedOverrides.max_tokens);
                if (savedOverrides.temperature !== null && savedOverrides.temperature !== undefined)
                    committedSnapshot.temperature = Number(savedOverrides.temperature);
                if (savedOverrides.top_p !== null && savedOverrides.top_p !== undefined)
                    committedSnapshot.top_p = Number(savedOverrides.top_p);
                if (savedOverrides.extra_body !== null && savedOverrides.extra_body !== undefined)
                    committedSnapshot.extra_body = savedOverrides.extra_body;
                config.committedProxyOverrides = committedSnapshot;

                if (personalApiKey) {
                    config.isDefaultAIMode = false;
                    config.isPersonalMode = true;
                    config.directConfig = { api_key: personalApiKey, ...backendPayload };
                    // 与默认 AI 模式同口径：个人 Key 模式的模型选择持久化到按模式隔离的
                    // localStorage。此前漏写导致 reloadAgentConfig 永远走"无已保存选择"
                    // 兜底链，配合旧优先级把保存后的模型覆盖成列表第一项。
                    if (backendPayload.model) {
                        saveModel(backendPayload.model, false, true);
                    }
                } else {
                    // 未填 Key：仅修改模型/参数，仍保持当前路由模式（后端代理），不算个人 Key
                    config.isPersonalMode = false;
                    config.directConfig = emptyDirectConfig();
                }

                // 仅后端代理模式（非个人 Key）将模型写入全局账号偏好；
                // 个人 Key 模式使用用户自己的 API Key，模型选择只保存在按模式隔离的 localStorage。
                if (backendPayload.model && !personalApiKey) {
                    try {
                        await apiAgentSaveModelPreference(backendPayload.model);
                    } catch {
                        // ignore
                    }
                }

                config.userConfigDraft.api_key = '';
                await config.reloadAgentConfig(false);
                await config.loadAvailableModels();

                if (personalApiKey) {
                    message.success('已启用个人 Key 模式（API Key 仅保存在当前会话，刷新后需重新输入）');
                } else {
                    message.success('配置已保存到后端（后端代理模式）');
                }
            } catch (error: unknown) {
                message.error(`保存配置失败：${(error as { message?: string })?.message || String(error)}`);
            } finally {
                config.userConfigSaving = false;
            }
        },

        /** 清除个人 Key，回到后端代理模式 */
        async clearPersonalKey() {
            config.userConfigSaving = true;
            try {
                config.isDefaultAIMode = false;
                config.isPersonalMode = false;
                config.directConfig = emptyDirectConfig();
                config.userConfigDraft.api_key = '';

                try {
                    await apiAgentUpdateUserConfig({ clear_personal_key: true, api_key: '' });
                } catch {
                    // ignore
                }

                await config.reloadAgentConfig(false);
                await config.loadAvailableModels();
                message.success('已清除个人 API Key，切换为后端代理模式');
            } catch (error: unknown) {
                message.error(`清除失败：${(error as { message?: string })?.message || String(error)}`);
            } finally {
                config.userConfigSaving = false;
            }
        },

        /** 恢复平台默认参数 */
        async resetProviderOverrides() {
            config.userConfigSaving = true;
            try {
                // 默认 AI 模式：仅清除用户在该模式保存的模型选择，回到管理员配置的模型。
                // 必须提前返回：下方 fall-through 会清空 directConfig——而它在默认 AI 模式下
                // 存的是管理员的 base_url/model，清掉会破坏该通道；后端个人配置亦不可写。
                if (config.isDefaultAIMode) {
                    config.defaultAIModel = '';
                    saveModel('', true, false);
                    config.syncDraftFromDirectConfig();
                    await config.reloadAgentConfig(false);
                    await config.loadAvailableModels();
                    message.success('已恢复管理员配置的默认模型');
                    return;
                }

                config.isPersonalMode = false;
                config.directConfig = emptyDirectConfig();

                // 后端代理模式：模型有三处「用户上次选择」的来源，全部清空后重载，
                // 否则 loadAvailableModels/reloadAgentConfig 会把它们兜底回来，重置形同未做：
                //   1) localStorage 上次选择（proxy key）
                //   2) 账号偏好模型 preferred_agent_model（后端 + 本机运行时缓存）
                saveModel('', false, false);
                try {
                    await useUserPreferencesStore().savePreferences({ preferred_agent_model: '' });
                } catch {
                    // 接口失败也必须清本机缓存，避免 readCachedPreferredAgentModel 复活旧模型
                    try {
                        localStorage.removeItem(USER_PREFERENCE_AGENT_MODEL_KEY);
                    } catch {
                        /* noop */
                    }
                }

                try {
                    await apiAgentUpdateUserConfig({ reset_provider_overrides: true });
                    // 后端已把个人覆盖清空：已提交快照同步清空，代理请求回到管理员默认值。
                    // 提交失败则保留旧快照——它与后端仍存的配置一致，清了反而失真。
                    config.committedProxyOverrides = emptyCommittedProxyOverrides();
                } catch {
                    // ignore
                }

                await config.loadUserConfig(false);
                await config.reloadAgentConfig(false);
                await config.loadAvailableModels();
                message.success('已恢复平台默认参数');
            } catch (error: unknown) {
                message.error(`恢复失败：${(error as { message?: string })?.message || String(error)}`);
            } finally {
                config.userConfigSaving = false;
            }
        },
    };
}
