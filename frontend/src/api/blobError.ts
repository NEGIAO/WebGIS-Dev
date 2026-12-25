/**
 * @file 二进制响应体错误解析（blob / Blob 兜底文案）
 *
 * 背景：axios 请求设置 `responseType: 'blob'` 时，非 2xx 的响应体同样是 Blob，
 * 拦截器里 `response.data.detail` 恒为 `undefined`，错误提示会退化成语义空洞的
 * `Request failed with status code 4xx`，用户无法判断是额度不足、参数错误还是鉴权失败。
 *
 * 本模块把「从二进制错误体还原后端文案」收敛为单一实现，供两个互不共享拦截器的
 * 客户端复用：
 *   - `api/backend/client.js`（主站通用客户端）
 *   - `api/download.js`（独立下载节点客户端，刻意不复用主站拦截器）
 */
import { getHttpStatusMessage, type ApiMessageLanguage } from './httpStatusMap';

/** 解析结果：可直接用于构造 Error 的文案与业务错误码 */
export interface ErrorPayload {
    /** 面向用户的错误文案；解析失败时退回「请求失败 [状态码]」 */
    message: string;
    /** 后端业务错误码（如 DOWNLOAD_QUOTA_INSUFFICIENT）；无则为空串 */
    detailCode: string;
    /** 若响应体是合法 JSON 对象，保留完整结构供 402 配额快照等下游逻辑读取 */
    json?: Record<string, unknown>;
}

/** 从已解析的 JSON 错误体中提取 detail / message / detail_code */
function extractFromJson(json: unknown): ErrorPayload {
    let message = '';
    let detailCode = '';

    // 入参来自 JSON.parse / axios，形态不可信：先收窄成对象再逐层判型，
    // 不引入 any —— 否则「外部数据」等于绕过整个类型系统。
    const root = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
    const detail = root.detail;

    if (typeof detail === 'string') {
        message = detail;
    } else if (detail && typeof detail === 'object') {
        const d = detail as Record<string, unknown>;
        message = String(d.message || d.detail || root.message || '');
        detailCode = String(d.code || '');
    } else if (root.message) {
        message = String(root.message);
    }
    if (!detailCode && root.detail_code) {
        detailCode = String(root.detail_code);
    }

    return { message, detailCode };
}

/** 仅当文本确为 JSON 对象（或显式 JSON MIME）时尝试解析 */
function tryParseJsonText(text: string): Record<string, unknown> | null {
    const trimmed = text.trim();
    if (!trimmed) return null;
    try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
        }
    } catch {
        return null;
    }
    return null;
}

function formatTextPayload(
    text: string,
    status: number,
    fallbackMessage: string,
    explicitJsonMime: boolean,
): ErrorPayload {
    const trimmed = text.trim();
    if (explicitJsonMime || trimmed.startsWith('{')) {
        const parsed = tryParseJsonText(trimmed);
        if (parsed) {
            const { message, detailCode } = extractFromJson(parsed);
            return { message: message || fallbackMessage, detailCode, json: parsed };
        }
        if (explicitJsonMime) {
            return { message: fallbackMessage, detailCode: '' };
        }
    }
    const snippet = trimmed.slice(0, 200);
    return {
        message: snippet ? `[${status}] ${snippet}` : fallbackMessage,
        detailCode: '',
    };
}

/**
 * 从响应体中提取后端错误文案与业务错误码。
 *
 * @param data 响应体，可能是 Blob（responseType: 'blob'）、ArrayBuffer、JSON 对象或空值
 * @param status HTTP 状态码，用于兜底文案
 * @param language 兜底文案语言（缺省中文）
 * @returns 文案、业务错误码及可选 JSON 原始对象；永不为 null
 * @remarks 只读不抛：任何解析异常都退回状态码文案，避免「解析错误」覆盖「真实错误」
 */
export async function readErrorPayload(
    data: unknown,
    status: number,
    language: ApiMessageLanguage = 'zh-CN',
): Promise<ErrorPayload> {
    const fallbackMessage = language === 'en-US'
        ? `Request failed [${status}] ${getHttpStatusMessage(status, language)}`
        : `请求失败 [${status}] ${getHttpStatusMessage(status, language)}`;

    // 分支一：ArrayBuffer 或 TypedArray/DataView（responseType: 'arraybuffer'）
    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
        try {
            const bytes = data instanceof ArrayBuffer
                ? new Uint8Array(data)
                : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
            const text = new TextDecoder('utf-8').decode(bytes);
            return formatTextPayload(text, status, fallbackMessage, false);
        } catch {
            return { message: fallbackMessage, detailCode: '' };
        }
    }

    // 分支二：Blob（JSON MIME 或内容形如 JSON 对象时均解析结构化字段，其余保留前 200 字符辅助定位）
    if (data instanceof Blob) {
        const isJsonMime = /json/i.test(data.type || '');
        try {
            const text = await data.text();
            return formatTextPayload(text, status, fallbackMessage, isJsonMime);
        } catch {
            return { message: fallbackMessage, detailCode: '' };
        }
    }

    // 分支三：普通 JSON 响应体（下载节点部分接口不返回 blob）
    if (data && typeof data === 'object' && !Array.isArray(data)) {
        const json = data as Record<string, unknown>;
        const { message, detailCode } = extractFromJson(json);
        return { message: message || fallbackMessage, detailCode, json };
    }

    return { message: fallbackMessage, detailCode: '' };
}
