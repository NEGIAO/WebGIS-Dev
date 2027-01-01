/**
 * LLM 调用通道（按当前路由模式三选一）
 *
 * 从 useChatAgentConfig 拆出：默认 AI（管理员 Key）/ 个人 Key（后端代转发）/
 * 后端代理（收费通道），三者请求体不同但返回结构一致。
 */

import {
    apiAgentChatCompletions,
    apiAgentChatDefaultProxy,
    apiAgentChatProxy,
    apiAgentChatProxyStream,
    apiAgentChatCompletionsStream,
    defaultProxyChatStream,
    directOpenAIChat,
    directOpenAIChatStream,
} from '@/api/backend/agent';
import { resolveStreamMode, shouldUseStream } from './streamPolicy';

/**
 * 创建 LLM 调用方法
 * @param config 共享的 reactive 配置对象（读取模式与直连参数）
 */
export function createLlmCallMethod(config: any) {
    return {
        /**
         * 调用 LLM API（按当前路由模式选择通道）
         * @param {{ message: string, history: Array, locationContext: string, mapContext?: Object, systemPrompt: string, tools: Array }} payload
         * @returns {Promise<{ reply: string, usedModel: string, rawData: Object, quota: Object|null, cost: number }>}
         */
        async callLLM({
            message: userMsg,
            history,
            locationContext,
            mapContext,
            systemPrompt,
            tools,
            onDelta,
            onReasoning,
            onMeta,
            signal,
        }: {
            message: string;
            history: any[];
            locationContext?: string;
            mapContext?: Record<string, any>;
            systemPrompt?: string;
            tools?: any[];
            /** 流式回调：每收到增量时以「累计文本」调用（仅默认 AI 通道支持） */
            onDelta?: (accumulated: string) => void;
            /** V3.7.8：思考型模型的思考增量回调（累计文本），供前端实时展示思考过程 */
            onReasoning?: (accumulated: string) => void;
            /** 首包元数据回调（model / streamMode） */
            onMeta?: (meta: { model?: string; streamMode?: string }) => void;
            /** 中止信号：透传给流式请求 */
            signal?: AbortSignal;
        }) {
            let reply: any;
            let usedModel: any;
            let rawData: any;
            let quotaData: any = null;
            let callCost = 0;
            // V3.7.25：先解析两层（用户偏好 default 继承管理员默认），得到最终三态；
            // off 时下面三处不走流式端点，非流式 handler 忽略该字段也不会产生副作用。
            const effectiveMode = resolveStreamMode(config.streamMode, config.adminStreamMode);
            const streamMode = shouldUseStream(effectiveMode) ? effectiveMode : 'off';

            // System Prompt 只走专用 system_prompt 字段。
            // 旧实现把它伪装成 history[0] 的 user 消息，提示词扩展后触发
            // history.content 8000 字符校验失败，并污染对话历史。
            const requestHistory = history;

            if (config.isDefaultAIMode) {
                const dc = config.directConfig;
                // 实际请求模型 = 用户在该模式下的选择（defaultAIModel）优先于管理员默认值；
                // 若只取 dc.model，面板里选的模型不保存（或保存后）都对请求无效——跨链路脱节回归。
                const finalModel = config.defaultAIModel || dc.model;
                const streamPayload = {
                    message: userMsg,
                    history: requestHistory,
                    location_context: locationContext,
                    map_context: mapContext,
                    system_prompt: systemPrompt,
                    override_model: finalModel || undefined,
                    override_top_p: dc.top_p,
                    // V3.7.25：默认 AI 模式不传空 extra_body——后端拿到非 None 就采信，
                    // 会覆盖管理员配置的思考开关（enable_thinking），导致思考过程消失。
                    override_extra_body:
                        dc.extra_body && Object.keys(dc.extra_body).length > 0 ? dc.extra_body : undefined,
                    tools,
                    tool_choice: 'auto',
                    stream_mode: streamMode,
                };
                // V3.7.7 批次 E：传入 onDelta 时走流式通道（SSE 渐进渲染，首字秒回）
                if (onDelta && shouldUseStream(effectiveMode)) {
                    return await defaultProxyChatStream(streamPayload, { onDelta, onReasoning, onMeta, signal });
                }
                const result = await apiAgentChatDefaultProxy(streamPayload, { signal });
                rawData = result?.data || result || {};
                reply = String(rawData?.reply || '').trim();
                usedModel = String(rawData?.model || finalModel || '');
                if (rawData?.quota) quotaData = rawData.quota;
                if (typeof rawData?.cost === 'number') callCost = rawData.cost;
            } else if (config.isPersonalMode) {
                const dc = config.directConfig;
                const mergedSystemPrompt = systemPrompt
                    ? dc.system_prompt
                        ? `${systemPrompt}\n\n---\n\n${dc.system_prompt}`
                        : systemPrompt
                    : dc.system_prompt || undefined;

                const streamPayload = {
                    message: userMsg,
                    history: requestHistory,
                    location_context: locationContext,
                    map_context: mapContext,
                    api_key: dc.api_key,
                    base_url: dc.base_url,
                    model: dc.model,
                    system_prompt: mergedSystemPrompt,
                    timeout_seconds: dc.timeout_seconds,
                    max_tokens: dc.max_tokens,
                    temperature: dc.temperature,
                    top_p: dc.top_p,
                    extra_body: dc.extra_body,
                    tools,
                    tool_choice: 'auto',
                    stream_mode: streamMode,
                };
                const preferDirect = config.directBrowser !== false;
                if (preferDirect) {
                    try {
                        if (onDelta && shouldUseStream(effectiveMode)) {
                            return await directOpenAIChatStream(streamPayload, { onDelta, onReasoning, onMeta, signal });
                        }
                        const directResult = await directOpenAIChat(streamPayload, { signal });
                        rawData = directResult?.data || directResult || {};
                        reply = String(rawData?.reply || '').trim();
                        usedModel = String(rawData?.model || dc.model || '');
                        return { reply, usedModel, rawData, quota: quotaData, cost: callCost };
                    } catch (directErr: any) {
                        if (!directErr?.canFallbackToProxy) throw directErr;
                        console.warn('[Agent] Direct browser call failed, falling back to backend proxy:', directErr.message);
                    }
                }
                // V3.7.7 批次 F：传入 onDelta 时走流式通道（或直连受阻自动回退）
                if (onDelta && shouldUseStream(effectiveMode)) {
                    return await apiAgentChatProxyStream(streamPayload, { onDelta, onReasoning, onMeta, signal });
                }
                const result = await apiAgentChatProxy(streamPayload, { signal });
                rawData = result?.data || result || {};
                reply = String(rawData?.reply || '').trim();
                usedModel = String(rawData?.model || dc.model || '');
            } else {
                const chatPayload: any = {
                    message: userMsg,
                    history: requestHistory,
                    location_context: locationContext,
                    map_context: mapContext,
                    system_prompt: systemPrompt,
                    tools,
                    tool_choice: 'auto',
                    stream_mode: streamMode,
                };

                // V3.7.25 draft-then-commit：只读「已提交」快照，绝不读面板草稿。
                // 用户改了某个字段但未点保存时，下一次对话必须仍按后端已存配置运行；
                // 快照由 saveUserConfig 在后端保存成功后重建，保存失败不会污染它。
                const committed = config.committedProxyOverrides || {};
                const committedBaseUrl = String(committed.base_url || '').trim();
                const committedApiKey = String(committed.api_key || '').trim();
                const committedModel = String(committed.model || '').trim();

                // 同 loadAvailableModels：base_url 与 api_key 成对才透传（防平台 Key 被发往草稿地址）
                if (committedBaseUrl && committedApiKey) {
                    chatPayload.override_base_url = committedBaseUrl;
                    chatPayload.override_api_key = committedApiKey;
                } else if (committedApiKey) {
                    chatPayload.override_api_key = committedApiKey;
                }
                if (committedModel) chatPayload.override_model = committedModel;
                if (typeof committed.timeout_seconds === 'number' && committed.timeout_seconds > 0)
                    chatPayload.override_timeout_seconds = committed.timeout_seconds;
                if (typeof committed.max_tokens === 'number' && committed.max_tokens > 0)
                    chatPayload.override_max_tokens = committed.max_tokens;
                if (typeof committed.temperature === 'number') chatPayload.override_temperature = committed.temperature;
                if (typeof committed.top_p === 'number') chatPayload.override_top_p = committed.top_p;
                if (committed.extra_body !== undefined && committed.extra_body !== null)
                    chatPayload.override_extra_body = committed.extra_body;

                // V3.7.7 批次 F：传入 onDelta 时走流式通道（配额语义与非流式一致）
                if (onDelta && shouldUseStream(effectiveMode)) {
                    return await apiAgentChatCompletionsStream(chatPayload, { onDelta, onReasoning, onMeta, signal });
                }
                const result = await apiAgentChatCompletions(chatPayload, { signal });
                rawData = result?.data || result || {};
                reply = String(rawData?.reply || '').trim();
                usedModel = String(rawData?.model || '');
                if (rawData?.quota) quotaData = rawData.quota;
                if (typeof rawData?.cost === 'number') callCost = rawData.cost;
            }

            return { reply, usedModel, rawData, quota: quotaData, cost: callCost };
        },
    };
}
