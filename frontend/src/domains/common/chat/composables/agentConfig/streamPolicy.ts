/**
 * 流式模式统一规范（V3.7.25：三态基础上扩展四态两层模型）
 *
 * 背景：stream 在 OpenAI 兼容协议里是「传输层参数」，不是模型能力位。
 * OpenRouter 440 个模型的 supported_parameters 无一列出 stream，因此
 * 「按模型名判断支不支持流式」在协议层不成立。
 *
 * V3.7.25 两层模型（对应用户诉求「默认用管理员配置，用户也可自己选择」）：
 *   ── 管理员默认（后端 system_config.agent_stream_mode，三态 auto/on/off）
 *   ── 用户偏好（localStorage，四态 default/auto/on/off）
 *   default = 继承管理员默认；auto/on/off = 用户显式覆盖。
 *   前端 resolveStreamMode() 把两层解析为最终三态，再决定走流式/非流式端点。
 *
 * 与后端 backend/api/agent_chat/upstream.py 的 STREAM_MODES 保持一致。
 * 用户偏好是请求级参数，不进数据库/配置表；管理员默认值走 L2 system_config。
 */

import { ref } from 'vue';

/** 用户偏好四态：default 继承管理员，其余为显式覆盖 */
export type StreamMode = 'default' | 'auto' | 'on' | 'off';
/** 管理员默认三态（不含 default，避免循环引用） */
export type AdminStreamMode = 'auto' | 'on' | 'off';

export const STREAM_MODES: StreamMode[] = ['default', 'auto', 'on', 'off'];
export const ADMIN_STREAM_MODES: AdminStreamMode[] = ['auto', 'on', 'off'];

/** v2：新增 default 态，旧 v1 值升版使存量用户回到「跟随管理员」语义 */
const STREAM_MODE_STORAGE_KEY = 'chat:streamMode:v2';
/** 个人 Key 模式「浏览器直连优先」开关（默认开启，仅在 CORS/网络失败时自动回退后端代理） */
const DIRECT_BROWSER_STORAGE_KEY = 'chat:personalDirectBrowser:v1';

/** 模块级共享响应式状态：配置面板与聊天调用链共用同一引用，改偏好即时生效 */
export const streamModeRef = ref<StreamMode>(readStreamMode());
export const directBrowserRef = ref<boolean>(readDirectBrowser());

export function readDirectBrowser(): boolean {
    try {
        const raw = localStorage.getItem(DIRECT_BROWSER_STORAGE_KEY);
        if (raw === null) return true;
        return raw !== '0' && raw !== 'false';
    } catch {
        return true;
    }
}

export function saveDirectBrowser(enabled: boolean): boolean {
    const value = Boolean(enabled);
    directBrowserRef.value = value;
    try {
        localStorage.setItem(DIRECT_BROWSER_STORAGE_KEY, value ? '1' : '0');
    } catch {
        /* noop */
    }
    return value;
}

/** 把任意输入归一化为四态，非法值回落 default（与后端 normalize_stream_mode 对齐三态部分） */
export function normalizeStreamMode(value: unknown): StreamMode {
    const mode = String(value ?? '').trim().toLowerCase();
    return STREAM_MODES.includes(mode as StreamMode) ? (mode as StreamMode) : 'default';
}

/** 管理员默认只接受三态，非法值回落 auto（与后端 normalize_stream_mode 完全一致） */
export function normalizeAdminStreamMode(value: unknown): AdminStreamMode {
    const mode = String(value ?? '').trim().toLowerCase();
    return ADMIN_STREAM_MODES.includes(mode as AdminStreamMode) ? (mode as AdminStreamMode) : 'auto';
}

/** 读取用户持久化的流式模式偏好 */
export function readStreamMode(): StreamMode {
    try {
        return normalizeStreamMode(localStorage.getItem(STREAM_MODE_STORAGE_KEY));
    } catch {
        return 'default';
    }
}

/** 持久化流式模式偏好并同步共享状态；传入非法值一律存为 default */
export function saveStreamMode(mode: unknown): StreamMode {
    const normalized = normalizeStreamMode(mode);
    streamModeRef.value = normalized;
    try {
        localStorage.setItem(STREAM_MODE_STORAGE_KEY, normalized);
    } catch {
        /* noop：隐私模式下存储不可用时仅影响持久化，不阻断本次会话 */
    }
    return normalized;
}

/**
 * 解析最终生效模式：用户偏好 default 时继承管理员默认，否则用用户显式值。
 * 返回三态（auto/on/off），永不返回 default——调用链据此决定端点。
 */
export function resolveStreamMode(userPref: unknown, adminDefault: unknown): AdminStreamMode {
    const pref = normalizeStreamMode(userPref);
    return pref === 'default' ? normalizeAdminStreamMode(adminDefault) : (pref as AdminStreamMode);
}

/** 判定本次调用是否走流式端点：仅 off 关闭；default/auto/on 均传 onDelta 让后端判定 */
export function shouldUseStream(mode: unknown): boolean {
    return normalizeStreamMode(mode) !== 'off';
}

/** 用户偏好的中文展示文案（四态，供聊天面板复用） */
export const STREAM_MODE_LABELS: Record<StreamMode, string> = {
    default: '跟随管理员（推荐）',
    auto: '自动（运行时判定）',
    on: '强制流式',
    off: '关闭流式',
};

/** 管理员默认的中文展示文案（三态，供管理后台面板复用） */
export const ADMIN_STREAM_MODE_LABELS: Record<AdminStreamMode, string> = {
    auto: '自动（推荐）',
    on: '强制流式',
    off: '关闭流式',
};
