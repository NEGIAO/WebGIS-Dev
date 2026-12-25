/**
 * 后端 API 客户端实例
 *
 * 提供 axios 实例、请求/响应拦截器、错误处理工具。
 * 所有 domain 模块通过此实例发起请求。
 */

import axios from 'axios';
import {
    markSessionExpired,
    getBackendBearerToken,
    getOrCreateGuestDeviceId,
    getPresenceClientId,
    readShareModeFromUrl,
} from '@common/user/services/auth';
import { getHttpStatusMessage, buildHttpErrorMessage, type ApiMessageLanguage } from '../httpStatusMap';
import { getGuestToken } from '@common/user/services/guestTokenStore';
import { readErrorPayload } from '../blobError';
import { getQuotaSnapshotGeneration, notifyQuotaExhausted, setCachedQuotaSnapshot } from '../quotaNotice';
import { BACKEND_BASE_URL as PUBLIC_BACKEND_BASE_URL, BACKEND_REQUEST_TIMEOUT_MS } from '../../config/publicRuntime';
import { useMessage } from '@common/shell/useMessage';
import { translate, useLocale } from '@common/app/useLocale';

/** useMessage 错误提示函数（模块顶层调用安全：useMessage 为纯模块级实现，不依赖组件 inject；注意：若 useMessage.js 未来加入 inject 依赖，需改为延迟加载模式） */
const { error: showError } = useMessage();

// ─── 接口提示本地化 ───
// 错误 toast 必须跟随界面语言：英文界面下不再弹「403，该功能需要注册账号后使用」。
// 文案放在常驻 core 语言包（apiErrors.*）：登录/注册首屏的请求可能早于懒加载语言包。
const { language: uiLanguage } = useLocale();

/** 接口提示语言：中文系 → zh-CN，其余 → en-US */
function apiMessageLanguage(): ApiMessageLanguage {
    return String(uiLanguage.value || '').toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';
}

/**
 * 已知后端结构化错误码 → core 文案键。
 * 服务端 detail 原文为中文；非中文界面按错误码取本地化文案，未登记的码回退服务端原文。
 */
const LOCALIZED_DETAIL_CODE_KEYS: Record<string, string> = {
    ACCOUNT_REQUIRED: 'apiErrors.codes.ACCOUNT_REQUIRED',
    AUTH_DB_UNAVAILABLE: 'apiErrors.codes.AUTH_DB_UNAVAILABLE',
    EMAIL_BINDING_REQUIRED: 'apiErrors.codes.EMAIL_BINDING_REQUIRED',
    GUEST_ISSUANCE_DISABLED: 'apiErrors.codes.GUEST_ISSUANCE_DISABLED',
    GUEST_TOKEN_REQUIRED: 'apiErrors.codes.GUEST_TOKEN_REQUIRED',
    LOGIN_REQUIRED: 'apiErrors.codes.LOGIN_REQUIRED',
    SESSION_ERROR: 'apiErrors.codes.SESSION_ERROR',
    SESSION_EXPIRED: 'apiErrors.codes.SESSION_EXPIRED',
};

/** 按错误码取本地化文案；中文界面、未登记的码或文案缺失时返回空串（调用方回退服务端原文） */
function localizeDetailCode(detailCode: string, language: ApiMessageLanguage): string {
    const key = language === 'en-US' && detailCode ? LOCALIZED_DETAIL_CODE_KEYS[detailCode] : '';
    if (!key) return '';
    const text = translate(key);
    return text === key ? '' : text;
}

/** 后端根地址（无尾部斜杠），统一来自 src/config/publicRuntime，供 axios 与 SSE 等共用 */
export const BACKEND_BASE_URL = PUBLIC_BACKEND_BASE_URL;

const backendURL = BACKEND_BASE_URL;

if (import.meta.env.DEV) {
    console.warn('[Backend] 后端 URL:', backendURL);
}

// 安全守卫：非 localhost 环境下，拒绝通过 HTTP 发送请求（防止密码等凭证明文传输）
if (typeof window !== 'undefined' && window.location.protocol === 'http:' && !/^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/i.test(window.location.hostname)) {
    console.warn('[Backend] 安全警告：当前通过 HTTP 连接后端，凭证将以明文传输。生产环境请启用 HTTPS。');
}

// ─── 用户公网 IP（V3.7.6 起：不再前端自取）───
// 原实现经第三方服务 api.ipify.org 取公网 IP 后以 X-Client-IP 自报给后端，存在三类问题：
// ① 广告拦截插件（uBlock/AdGuard）普遍封禁 ipify，请求以 ERR_BLOCKED_BY_CLIENT 失败，
//    DevTools 常驻红色报错；② 国内访问 ipify 慢/不稳，负缓存过期后每 30s 首请求空等 3s；
// ③ 自报 IP 本就可伪造（后端 _extract_client_ip 文档已声明「不是信任边界」）。
// 现后端经 X-Forwarded-For（HF 反代追加的真实末跳）取公网 IP，展示/审计/IP 国别/IP 定位
// 均更准且零第三方依赖；本地直连开发时 request.client.host 为回环地址属预期退化。

/**
 * 后端 API 客户端实例
 * 自动处理请求/响应拦截
 */
const backendAPI: any = axios.create({
    baseURL: backendURL,
    timeout: BACKEND_REQUEST_TIMEOUT_MS,
    headers: {
        'Content-Type': 'application/json',
    },
});

export function isAbortOrCancelError(error: any): boolean {
    return Boolean(
        axios.isCancel?.(error) ||
            error?.code === 'ERR_CANCELED' ||
            error?.name === 'AbortError' ||
            error?.name === 'CanceledError' ||
            error?.originalError?.code === 'ERR_CANCELED' ||
            error?.originalError?.name === 'AbortError' ||
            error?.originalError?.name === 'CanceledError',
    );
}

/**
 * 请求拦截器
 * 用于添加全局请求头、认证信息等
 */
backendAPI.interceptors.request.use(
    async (config: any) => {
        const token = getBackendBearerToken();
        if (token) {
            config.headers.Authorization = `Bearer ${token}`;
        }

        // 恒发浏览器级稳定设备身份（localStorage 多标签页共享）与单页签实例 ID，
        // 登录/未登录都要带上，后端据此准确去重同人多标签与同浏览器访客兜底。
        const guestDeviceId = getOrCreateGuestDeviceId();
        if (guestDeviceId) {
            config.headers['X-Guest-Device-Id'] = guestDeviceId;
        }
        // 游客身份签名 token（V3.7.6 游客身份治理）：无登录态时经 X-Guest-Token 头
        // 携带后端签发的 HMAC 身份（稳定配额桶）；无 token 时后端按确定性派生桶兜底。
        // guest token 与登录 token 完全隔离，永不进入 Authorization 头。
        const guestToken = !token ? (getGuestToken() || '') : '';
        if (guestToken) {
            config.headers['X-Guest-Token'] = guestToken;
        }
        const clientId = getPresenceClientId();
        if (clientId && !config.headers['X-Presence-Client-Id']) {
            config.headers['X-Presence-Client-Id'] = clientId;
        }
        if (readShareModeFromUrl()) {
            config.headers['X-Share-Mode'] = '1';
            config.headers['X-Guest-Allow'] = '1';
        }

        // V3.7.6：不再发送 X-Client-IP（自报值可伪造且依赖第三方 ipify 服务）；
        // 后端 _extract_client_ip 回落 XFF 末跳取真实公网 IP。
        // V3.7.12 Code Review：快照请求实际使用的身份凭证。响应 401 若是过期请求迟到到达，
        // 当前凭证可能已被重新登录替换，此时不得清掉新会话——否则用户刚登录即被踢回注册页。
        (config as any)._issuedAuthToken = token || '';
        (config as any)._issuedGuestToken = (!token ? guestToken : '') || '';
        // 402 额度快照同样按代际保护：登录/登出在途期间清缓存并递增代际，
        // 迟到的 402 不得把旧身份（游客）的额度快照写回新身份缓存。
        (config as any)._issuedQuotaGeneration = getQuotaSnapshotGeneration();
        return config;
    },
    (error: any) => {
        // console.error('[Backend API] 请求错误:', error);
        showError(translate('apiErrors.requestFailed', { message: error.message || translate('apiErrors.unknown') }));
        return Promise.reject(error);
    },
);

/**
 * 响应拦截器
 * 统一处理响应格式和错误
 */
backendAPI.interceptors.response.use(
    (response: any) => {
        // Keep full response for binary downloads so callers can read headers.
        // 注意：axios 对 4xx/5xx 直接 reject，非 2xx 永远不会走到这里；blob/arraybuffer
        // 的错误体由下方 onRejected 统一解析（此处只负责把 2xx 的完整响应交还调用方）。
        if (response?.config?.responseType === 'blob' || response?.config?.responseType === 'arraybuffer') {
            return response;
        }

        // 返回数据中的 data 字段
        const { data } = response;

        // 检查是否是统一的 API 响应格式
        if (data && typeof data === 'object' && 'code' in data) {
            if (data.code === 200) {
                // 成功响应
                return data.data || data;
            } else {
                // 错误响应
                const error = new Error(data.message || translate('apiErrors.quotaMaybeExhausted'));
                (error as any).code = data.code;
                (error as any).data = data;
                return Promise.reject(error);
            }
        }

        // 返回原始数据
        return data;
    },
    async (error: any) => {
        // 用户主动取消（AbortController）不是故障：原样抛出，既不弹「网络异常」toast，
        // 也保留 CanceledError.code（调用方靠 code === 'ERR_CANCELED' 区分「已取消」与「真失败」）。
        // 若落到下方分支，取消会被归入「请求已发出但没有响应」并被改写成通用 Error，code 丢失。
        if (isAbortOrCancelError(error)) {
            return Promise.reject(error);
        }

        const language = apiMessageLanguage();

        // 4xx/5xx 由 axios 直接 reject，进入 onRejected；上面 resolve 拦截器里的
        // parseBlobError() 对 HTTP 错误永远是死代码。responseType=blob/arraybuffer
        // 时 error.response.data 是二进制，data?.detail 恒为空，必须在这里先解析。
        const rawData = error?.response?.data;
        if (rawData instanceof Blob || rawData instanceof ArrayBuffer || ArrayBuffer.isView(rawData)) {
            const headers = error.response?.headers;
            const contentType = String(
                (typeof headers?.get === 'function' ? headers.get('content-type') : '') ||
                    headers?.['content-type'] ||
                    headers?.['Content-Type'] ||
                    '',
            );
            const binary =
                rawData instanceof Blob
                    ? rawData
                    : ArrayBuffer.isView(rawData)
                      ? new Blob(
                            [new Uint8Array(rawData.buffer as ArrayBuffer, rawData.byteOffset, rawData.byteLength)],
                            contentType ? { type: contentType } : undefined,
                        )
                      : new Blob([rawData], contentType ? { type: contentType } : undefined);
            const { message: blobMessage, detailCode: blobDetailCode, json: blobJson } =
                await readErrorPayload(binary, error.response.status, language);
            // 回填完整结构化 JSON（保留 402 配额 detail 等字段），仅在缺失时补充 message / detail_code；
            // 原始二进制留在 originalData 便于排查，不被覆盖丢失。
            (error.response as any).originalData = rawData;
            error.response.data = blobJson
                ? {
                      ...blobJson,
                      ...(blobMessage && !blobJson.message && typeof blobJson.detail !== 'string'
                          ? { message: blobMessage }
                          : {}),
                      ...(blobDetailCode && !blobJson.detail_code
                          ? { detail_code: blobDetailCode }
                          : {}),
                  }
                : {
                      detail: blobMessage,
                      ...(blobDetailCode ? { detail_code: blobDetailCode } : {}),
                  };
        }

        // 处理网络错误、超时等
        // 不预置文案：下方 error.response / error.request / 其他 三条分支必然赋值后才读取（eslint no-useless-assignment）
        let message;
        let status = 0;
        let detailMsg = '';
        let detailCode = '';

        if (error.response) {
            // ---- 服务器响应错误 ----
            const { status: httpStatus, data, config } = error.response;
            status = httpStatus;

            // 从响应体中提取 detail（后端 FastAPI 风格）
            const detail = data?.detail;
            if (typeof detail === 'string' && detail.trim()) {
                detailMsg = detail.trim();
            } else if (detail && typeof detail === 'object') {
                detailMsg = String(detail?.message || detail?.detail || '').trim();
                detailCode = String(detail?.code || '').trim();
            }

            // 兜底：如果 detail 里没提取到 message，尝试 data?.message（字符串）
            if (!detailMsg && typeof data?.message === 'string') {
                detailMsg = data.message.trim();
            }

            // 兜底：detail 里没提取到 code 时，尝试 data.detail_code（app.py 结构化错误透传的业务 code）
            if (!detailCode && data?.detail_code) {
                detailCode = String(data.detail_code).trim();
            }

            // 英文界面：已知结构化错误码用本地化文案替换服务端中文原文
            const localizedDetail = localizeDetailCode(detailCode, language);
            if (localizedDetail) detailMsg = localizedDetail;

            // 用状态码映射兜底，确保每个 HTTP 码都有可读描述
            message = detailMsg || buildHttpErrorMessage(status, '', { endpoint: config?.url, language });

            if (status === 401) {
                // 区分「会话失效」与「凭证校验失败 / 游客权限不足」：
                // SESSION_EXPIRED / SESSION_ERROR → 统一走 markSessionExpired：清本地会话 +
                // 派发事件，由 main.ts 弹「会话过期，请重新登陆」并跳 /register。
                // 此处提前 reject，避免下方通用 toast 再弹一次。
                // GUEST_NO_TOKEN（历史码） / LOGIN_REQUIRED（未带 token 的 require_login）
                // / GUEST_TOKEN_REQUIRED（V3.7.16：游客 token 缺失，由 s=1 路由守卫无感签发）
                // → 仅提示，不清会话，不跳注册页。
                // 其它无结构化 code 的 401（登录「账号或密码错误」、改密/绑邮箱「当前密码错误」、
                // 第三方授权失败等）是业务校验失败，绝不代表当前会话失效：不清会话、不跳注册页，
                // 也不走通用 toast（调用方各自提示，避免重复弹窗）。
                const isSessionExpiry =
                    detailCode === 'SESSION_EXPIRED' || detailCode === 'SESSION_ERROR';
                const isGuestInsufficient =
                    detailCode === 'GUEST_NO_TOKEN'
                    || detailCode === 'LOGIN_REQUIRED'
                    || detailCode === 'GUEST_TOKEN_REQUIRED';
                // V3.7.12 Code Review：仅当触发 401 的凭证仍是当前凭证时才清理。
                // 迟到的旧请求若携带已被替换的 token，清会话会误伤刚重建的登录态。
                const issuedAuth = String((config as any)?._issuedAuthToken || '');
                const issuedGuest = String((config as any)?._issuedGuestToken || '');
                const currentAuth = getBackendBearerToken() || '';
                const currentGuest = !currentAuth ? (getGuestToken() || '') : '';
                const credentialStillCurrent = issuedAuth
                    ? issuedAuth === currentAuth
                    : !currentAuth && (issuedGuest ? issuedGuest === currentGuest : !currentGuest);
                if (isSessionExpiry) {
                    if (credentialStillCurrent) {
                        markSessionExpired();
                    }
                    const apiError = new Error(message);
                    (apiError as any).status = status;
                    (apiError as any).detailCode = detailCode;
                    (apiError as any).statusText = getHttpStatusMessage(status, language);
                    (apiError as any).isSessionExpired = true;
                    (apiError as any).originalError = error;
                    return Promise.reject(apiError);
                } else if (isGuestInsufficient) {
                    // 游客权限不足：尊重 silent 开关，默认以 warning/error 提示
                    if (!error.config?.silent) {
                        showError(message, { duration: 4000 });
                    }
                    const apiError = new Error(message);
                    (apiError as any).status = status;
                    (apiError as any).statusText = getHttpStatusMessage(status, language);
                    (apiError as any).isGuestInsufficient = true;
                    (apiError as any).originalError = error;
                    return Promise.reject(apiError);
                }
                const apiError = new Error(message);
                (apiError as any).status = status;
                (apiError as any).detailCode = detailCode;
                (apiError as any).statusText = getHttpStatusMessage(status, language);
                (apiError as any).isCredentialError = true;
                (apiError as any).originalError = error;
                return Promise.reject(apiError);
            }

            if (status === 403 && detailCode === 'EMAIL_BINDING_REQUIRED') {
                const apiError = new Error(message);
                (apiError as any).status = status;
                (apiError as any).statusText = getHttpStatusMessage(status, language);
                (apiError as any).isEmailBindingRequired = true;
                (apiError as any).originalError = error;
                return Promise.reject(apiError);
            }

            // ⭐ 特殊处理 402：平台配额耗尽（V3.7.27 从 429 拆出的专属状态码）
            // 语义：本系统当日额度池已用完，被平台主动拦截，重试无意义，唯一出路是
            // 登录/升级提高额度或等次日重置。后端 detail 为结构化对象，message 已含
            // 「登录/注册可提升至 X 次/日」引导，detailCode=QUOTA_EXCEEDED。
            // 与下游 429（上游限流，稍后重试可恢复）严格区分，不再混淆。
            if (status === 402) {
                message = detailMsg || getHttpStatusMessage(402, language);
                const apiError = new Error(message);
                (apiError as any).isQuotaExceeded = true;
                (apiError as any).isQuotaExhausted = true;
                (apiError as any).detailCode = detailCode || 'QUOTA_EXCEEDED';
                (apiError as any).status = status;
                (apiError as any).statusText = getHttpStatusMessage(status, language);
                // 透传结构化额度信息，供消费点定制「建议登录提额」文案
                const quotaDetail = {
                    limit: data?.detail?.limit ?? null,
                    used: data?.detail?.used ?? null,
                    remaining: data?.detail?.remaining ?? 0,
                    role: String(data?.detail?.role || ''),
                    can_upgrade: data?.detail?.can_upgrade === true,
                    registered_limit: data?.detail?.registered_limit ?? null,
                    // 后端原文兜底：结构化字段被中间层丢弃时，提示不至于退化成「(?/?)」
                    message: detailMsg,
                };
                (apiError as any).canUpgrade = quotaDetail.can_upgrade;
                (apiError as any).registeredLimit = Number(quotaDetail.registered_limit) || 0;
                (apiError as any).quotaRole = quotaDetail.role;
                // 统一挂在 .quota 下：消费点可直接传给 notifyQuotaExhausted 复用同一文案/节流
                (apiError as any).quota = quotaDetail;
                (apiError as any).originalError = error;
                // 402 带回的是权威额度值，回填快照缓存供事前预检复用。
                // 迟到响应（身份已切换）由 setCachedQuotaSnapshot 按代际丢弃。
                setCachedQuotaSnapshot(quotaDetail, (config as any)?._issuedQuotaGeneration);
                // 统一提示：quotaNotice 内部按 limit/used 10s 节流 + 常驻展示 +
                // 按角色给「登录提额 / 明日再试 / 后台调额」不同出路，避免并发请求刷屏。
                // 多引擎降级链路（silent）仍静默，避免中途弹 toast 打断用户。
                if (!error.config?.silent) {
                    notifyQuotaExhausted(quotaDetail);
                }
                return Promise.reject(apiError);
            }

            // ⭐ 特殊处理 429：上游服务限流（高德 infocode 限流 / LLM 上游 429 等）
            // 后端配额照扣但额度池未满，稍后重试可恢复——保持静默 reject，
            // 让多引擎降级链路（高德→天地图）继续工作，不弹红色报错。
            // 注意：不再标记 isQuotaExceeded（那是 402 的专属语义）。
            if (status === 429) {
                message = detailMsg || getHttpStatusMessage(429, language);
                const apiError = new Error(message);
                (apiError as any).isUpstreamRateLimited = true;
                (apiError as any).detailCode = detailCode;
                (apiError as any).status = status;
                (apiError as any).statusText = getHttpStatusMessage(status, language);
                (apiError as any).originalError = error;
                // 下载额度不足（独立下载节点仍可能用 429 + 专用 code）时标记，便于上层区分提示
                if (detailCode === 'DOWNLOAD_QUOTA_INSUFFICIENT') {
                    (apiError as any).isQuotaInsufficient = true;
                }
                return Promise.reject(apiError);
            }
        } else if (error.request) {
            // ---- 请求已发出但没有收到响应 ----
            if (error.code === 'ECONNABORTED' || /timeout/i.test(String(error?.message || ''))) {
                message = translate('apiErrors.timeout');
                status = 408;
            } else {
                message = translate('apiErrors.network');
                status = 0;
            }
        } else {
            // ---- 其他错误 ----
            message = error.message || translate('apiErrors.unknownRetry');
        }

        // 平台配额耗尽（402）与上游限流（429）均已在上面提前 reject 返回，
        // 能走到这里的都不是这两类错误，故下方 apiError.isQuotaExceeded 恒为 false。
        // 用户提示由下方 showError 负责；错误对象保留在 rejected 的 apiError.originalError 便于排查，不输出 console.error
        // 后端已返回结构化 message 时，拼接状态码前缀：「401，登录状态已失效，请重新登录」
        // 避免直接抛字典原始字符串或仅显示 HTTP 状态描述
        // config.silent 允许调用方关闭这条全局提示：多引擎降级链路（如搜索先试 Amap、
        // 失败再转 Nominatim）里，中间那次失败不该以红色报错的形式呈现给用户。
        const shouldToast = !error.config?.silent;
        // 拼接模板走文案（中文「403，说明」、英文「403 — 说明」），不写死全角标点
        const toastMsg = detailMsg
            ? translate('apiErrors.withStatus', { status, message: detailMsg })
            : (typeof message === 'string' ? message : String(message?.message || JSON.stringify(message)));
        if (shouldToast) showError(toastMsg, { duration: 6000 });

        const apiError = new Error(message);
        (apiError as any).isQuotaExceeded = false;
        (apiError as any).status = status;
        (apiError as any).detailCode = detailCode;
        (apiError as any).statusText = getHttpStatusMessage(status, language);
        (apiError as any).originalError = error;
        return Promise.reject(apiError);
    },
);

/**
 * 错误处理工具函数
 * 用于区分平台配额耗尽（402）、上游限流（429）和其他错误
 *
 * @param {Error} error - API 错误对象（含 status / statusText 字段）
 * @param {Function} messageHandler - message 通知函数
 * @param {string} defaultErrorMsg - 默认错误信息
 * @returns {void}
 */
export function handleApiError(error: any, messageHandler: any, defaultErrorMsg = '操作失败，请稍后重试') {
    const isQuotaExceeded = error.isQuotaExceeded === true;
    const isGuestInsufficient = error.isGuestInsufficient === true;
    const isEmailBindingRequired = error.isEmailBindingRequired === true;
    const status = error.status || 0;
    // V3.7.27：429 语义收敛为「上游限流」——用 warning 呈现（可稍后重试），
    // 不再与 402 额度耗尽共用 isQuotaExceeded 标记。
    const isRateLimited = error.isUpstreamRateLimited === true || status === 429;
    const statusText = error.statusText || '';
    const errorMessage = error.message || defaultErrorMsg;

    // 附加状态码标签便于排查（仅在 message 本身不含状态码时追加）
    const statusTag = status && !errorMessage.includes(String(status))
        ? ` [${status} ${statusText}]`
        : '';

    if (isQuotaExceeded) {
        // 配额用完：显示友好提示，不报错
        messageHandler.warning(errorMessage, {
            closable: true,
            duration: 0, // 不自动关闭，让用户主动关闭
        });
    } else if (isRateLimited) {
        // 上游限流：可稍后重试，用 warning 而非 error（与额度耗尽区分）
        messageHandler.warning(errorMessage, {
            closable: true,
            duration: 6000,
        });
    } else if (isGuestInsufficient) {
        // 游客权限不足：显示 warning，引导注册
        messageHandler.warning(errorMessage, {
            closable: true,
            duration: 4000,
        });
    } else if (isEmailBindingRequired) {
        messageHandler.warning(errorMessage, {
            closable: true,
            duration: 4000,
        });
    } else {
        // 其他错误：正常报错，附带状态码
        messageHandler.error(`${errorMessage}${statusTag}`, {
            closable: true,
            duration: 6000,
        });
    }
}

export default backendAPI;
