/**
 * Agent 配置的初始状态与默认值工具
 *
 * 从 useChatAgentConfig 拆出：一份 reactive 状态（含 4 个 computed）与
 * 「草稿/直连配置/额度/模型存储键」这些纯函数。方法由 routing / personalConfig /
 * llmCall 三个模块分别装配到同一对象上。
 */

import { computed, reactive } from 'vue';
import { directBrowserRef, streamModeRef } from './streamPolicy';

/** localStorage 键名模板：按路由模式隔离（避免跨模式模型误用）。
 * direct 模式（默认 AI/个人 Key）使用 :v2 后缀——旧 key 曾被"选中即生效"与
 * "首个模型"兜底在未点击保存的情况下写入，换 key 使这批脏数据一次性失效，
 * 让所有用户回到管理员配置的模型，直至用户主动保存新的选择。 */
const MODEL_STORAGE_KEY_DEFAULT_AI = 'chat:selectedModel:defaultAI:v2';
const MODEL_STORAGE_KEY_PERSONAL = 'chat:selectedModel:personal:v2';
const MODEL_STORAGE_KEY_PROXY = 'chat:selectedModel:proxy';

/** 根据当前路由模式返回对应的 localStorage key */
export function getModelStorageKey(isDefaultAIMode: boolean, isPersonalMode: boolean) {
    if (isDefaultAIMode) return MODEL_STORAGE_KEY_DEFAULT_AI;
    if (isPersonalMode) return MODEL_STORAGE_KEY_PERSONAL;
    return MODEL_STORAGE_KEY_PROXY;
}

/** 个人配置草稿的默认值 */
export function defaultDraft() {
    return {
        api_key: '',
        base_url: '',
        model: '',
        system_prompt: '',
        timeout_seconds: 45,
        max_tokens: 65536,
        temperature: 1,
        top_p: 0.95,
        extra_body: {},
        // V3.7.25 CR 修复：草稿不再携带 stream_mode。该字段既不被 saveUserConfig 的
        // backendPayload 读取（后端 AgentUserConfigUpdateRequest 也无此字段），也不参与
        // localStorage 持久化（用户偏好唯一来源是 streamPolicy.ts 的 chat:streamMode:v2），
        // 且 loadUserConfig 重建草稿时并不写回它——三处口径不一，留着只会让后续维护者
        // 误以为「草稿里的 stream_mode 是生效值」。用户偏好请统一读 config.streamMode。
    };
}

/** 直连配置的空值（退出个人 Key 模式时重置用） */
export function emptyDirectConfig(preservedModel = '') {
    return {
        api_key: '',
        base_url: '',
        model: preservedModel,
        system_prompt: '',
        timeout_seconds: 45,
        max_tokens: 65536,
        temperature: 1,
        top_p: null as number | null,
        extra_body: null as Record<string, any> | null,
    };
}

/**
 * 后端代理通道「已提交」的 override 快照（draft-then-commit）。
 *
 * 面板 v-model 绑定 userConfigDraft：用户改了但未点保存的字段绝不能进入下一次
 * 对话请求（配置面板 draft-then-commit 约束）。该快照只由 saveUserConfig 在后端
 * 确认保存成功后重建；llmCall 的代理分支只读本快照，不读草稿。保存失败（后端
 * 拒绝/网络异常）不会执行重建，快照不会被草稿污染。
 *
 * 字段语义与 llmCall 代理分支一一对应：数值字段为 undefined 表示「该项无已保存
 * 值，请求不携带对应 override_*」，由后端按其已存 runtime 自行解析——绝不能用
 * 默认值占位（45/65536/1/0.95），否则未保存过的用户每次请求都会用前端硬编码默认
 * 值覆盖后端/管理员配置。api_key/base_url 保留字段位但恒为空串：个人 Key 由后端
 * runtime 自管（saveUserConfig 不写入快照），base_url 无成对 Key 透传会被后端
 * _validate_override_base_url 拒绝（400），快照一律不携带。
 */
export interface CommittedProxyOverrides {
    base_url: string;
    api_key: string;
    model: string;
    timeout_seconds?: number;
    max_tokens?: number;
    temperature?: number;
    top_p?: number;
    extra_body?: Record<string, any>;
}

export function emptyCommittedProxyOverrides(): CommittedProxyOverrides {
    return {
        base_url: '',
        api_key: '',
        model: '',
        timeout_seconds: undefined,
        max_tokens: undefined,
        temperature: undefined,
        top_p: undefined,
        extra_body: undefined,
    };
}

/** 读取持久化的模型名（按路由模式隔离） */
export function readSavedModel(isDefaultAIMode: boolean, isPersonalMode: boolean) {
    try {
        return localStorage.getItem(getModelStorageKey(isDefaultAIMode, isPersonalMode)) || '';
    } catch {
        return '';
    }
}

/** 持久化模型名（按路由模式隔离） */
export function saveModel(model: string, isDefaultAIMode: boolean, isPersonalMode: boolean) {
    try {
        localStorage.setItem(getModelStorageKey(isDefaultAIMode, isPersonalMode), model || '');
    } catch {
        /* noop */
    }
}

/** 归一化后端返回的额度对象 */
export function normalizeQuota(raw: any) {
    const limit =
        raw?.limit === null || typeof raw?.limit === 'undefined' ? null : Number(raw.limit);
    const used = Number(raw?.used || 0);
    const remaining =
        raw?.remaining === null || typeof raw?.remaining === 'undefined'
            ? null
            : Number(raw.remaining);

    return {
        limit: limit !== null && Number.isFinite(limit) ? limit : null,
        used: Number.isFinite(used) ? Math.max(0, used) : 0,
        remaining: remaining !== null && Number.isFinite(remaining) ? Math.max(0, remaining) : null,
        usage_date: String(raw?.usage_date || ''),
        quota_subject: String(raw?.quota_subject || ''),
    };
}
/**
 * 创建 Agent 配置的响应式状态（仅状态与计算属性，不含方法）
 * @returns reactive 状态对象
 */
export function createConfigState(): any {
    const config: any = reactive({
        // ── 状态 ──
        userConfigDraft: defaultDraft(),
        /**
         * 后端代理通道专用：只保存「点过保存且后端确认成功」的 override。
         * 面板草稿（userConfigDraft）的即时修改不得进入 LLM 请求体，
         * 否则选个模型/改个 URL 不保存就会影响下一次对话（违反 draft-then-commit）。
         */
        committedProxyOverrides: emptyCommittedProxyOverrides(),
        directConfig: emptyDirectConfig(),
        isDefaultAIMode: false,
        /** 默认 AI 模式的实际请求模型（用户保存过的选择），空值表示跟随管理员配置 */
        defaultAIModel: '',
        serviceReady: false,
        modelName: '',
        statusHint: '正在初始化...',
        quota: normalizeQuota({}),
        lastCallCost: 0,
        userConfigSaving: false,
        isLoadingModels: false,
        modelLoadHint: '',
        configuredModels: [],
        upstreamModels: [],
        /** V3.7.25：用户流式模式偏好（default/auto/on/off），与配置面板共享响应式引用 */
        streamMode: streamModeRef,
        /** 个人 Key 模式是否优先由浏览器直连上游（默认开启，失败自动回退后端代理） */
        directBrowser: directBrowserRef,
        /** V3.7.25：管理员流式默认值（auto/on/off），由 /chat/config 下发；用户偏好 default 时继承此值 */
        adminStreamMode: 'auto',

        // ── 计算属性（reactive 内自动解包） ──
        /**
         * 是否用户主动配置的个人 Key 模式：
         * 仅当用户填写/保存了个人 api_key + base_url 时才算，管理员默认 AI 不算。
         * isDirectMode（内部通道判定）仍包含默认 AI 模式，但展示层必须用 isPersonalMode
         * 来区分「用户个人 Key」与「管理员路由模式」。
         */
        isPersonalMode: false,
        isDirectMode: computed(() => {
            return config.isDefaultAIMode || config.isPersonalMode;
        }),
        quotaText: computed(() => {
            // 默认 AI 模式使用免费 LLM，不扣用户额度
            if (config.isDefaultAIMode) return '免费（不扣额度）';
            const { limit, used, remaining } = config.quota;
            if (limit === null) return '管理员无限制';
            return `${used}/${limit}（剩余 ${remaining ?? 0}）`;
        }),
        quotaExhausted: computed(() => {
            // 默认 AI 模式使用免费 LLM，不扣用户额度、不受限制；
            // 个人 Key 直连（用户自己的 Key）不消耗平台配额，永不耗尽；
            // 仅后端代理模式使用收费 LLM，按 token 扣用户自身额度，须按配额判定
            if (config.isDefaultAIMode) return false;
            if (config.isDirectMode) return false;
            return Number.isFinite(config.quota.remaining) && Number(config.quota.remaining) <= 0;
        }),
        /** Model 下拉选项：draft.model 不在列表中时追加"当前"兜底项 */
        selectModels: computed(() => {
            const list = [...config.configuredModels, ...config.upstreamModels];
            const current = String(config.userConfigDraft.model || '').trim();
            if (current && !list.some((m) => m.id === current)) {
                list.unshift({ id: current, name: current, _isFallback: true });
            }
            return list;
        }),
    });

    return config;
}
