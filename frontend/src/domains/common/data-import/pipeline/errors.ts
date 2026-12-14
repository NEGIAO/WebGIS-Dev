import type { ImportDiagnostic, ImportStage } from './types';

/** Controlled pipeline failures keep stable codes without exposing credentials or native error objects. */
export class ImportPipelineError extends Error {
    constructor(public readonly code: string, message: string, public readonly httpStatus?: number, options?: ErrorOptions) { super(message, options); this.name = 'ImportPipelineError'; }
}

/** Remove credentials from a URL or diagnostic message before it reaches task summaries or UI. */
export function redactImportResource(value: unknown): string {
    return String(value ?? '')
        .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[redacted]@')
        .replace(/([?&](?:[^=&\s]*(?:token|key|signature|credential|password|secret|authorization)[^=&\s]*|sig)=)[^&#\s]*/gi, '$1[redacted]')
        .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [redacted]')
        .slice(0, 1400);
}

/** Normalize HTTP, SDK, fetch and arbitrary thrown values; absent status stays unknown. */
export function normalizeImportError(error: unknown, stage: ImportStage = 'preparing', extra: Partial<ImportDiagnostic> = {}, visited = new Set<unknown>()): ImportDiagnostic {
    const record = error && typeof error === 'object' ? error as Record<string, unknown> : {};
    const response = record.response && typeof record.response === 'object' ? record.response as Record<string, unknown> : {};
    visited.add(error);
    const cause = record.cause && !visited.has(record.cause) ? normalizeImportError(record.cause, stage, {}, visited) : undefined;
    const rawStatus = Number(record.statusCode ?? record.httpStatus ?? record.status ?? response.status ?? cause?.httpStatus);
    const httpStatus = Number.isFinite(rawStatus) && rawStatus >= 400 && rawStatus <= 599 ? rawStatus : undefined;
    const rawMessage = typeof record.message === 'string' ? record.message : typeof error === 'string' ? error : '';
    let code = typeof record.code === 'string' ? record.code : cause?.code ?? 'UNKNOWN';
    const resource = record.url ?? response.url ?? cause?.resource;
    /**
     * 兜底文案必须自带可定位信息：SDK（尤其 Cesium RuntimeError）经常抛空 message，
     * 若统一退化成「导入失败，请重试或检查数据」，用户无法区分网络、权限还是数据问题。
     * 因此把错误码、资源地址与错误类型按可用性拼进兜底串。
     */
    const fallbackParts = [
        typeof record.name === 'string' && record.name !== 'Error' ? record.name : '',
        code !== 'UNKNOWN' ? `错误码 ${code}` : '',
        resource ? `资源 ${redactImportResource(resource)}` : '',
    ].filter(Boolean);
    let message = rawMessage || cause?.message
        || (fallbackParts.length ? `导入失败（${fallbackParts.join('，')}）` : '导入失败，请重试或检查数据。');
    if (httpStatus) {
        code = httpStatus === 404 ? 'HTTP_NOT_FOUND' : httpStatus === 401 ? 'HTTP_UNAUTHORIZED'
            : httpStatus === 403 ? 'HTTP_FORBIDDEN' : httpStatus === 429 ? 'HTTP_RATE_LIMIT'
                : httpStatus >= 500 ? 'HTTP_SERVER_ERROR' : 'HTTP_ERROR';
        const reason = httpStatus === 404 ? '资源不存在，请检查地址或样例资源' : httpStatus === 401 ? '未授权，请检查访问凭证'
            : httpStatus === 403 ? '无访问权限' : httpStatus === 429 ? '请求过多，请稍后重试'
                : httpStatus >= 500 ? '服务暂不可用，请稍后重试' : '请求失败';
        message = `${reason}（HTTP ${httpStatus}）`;
    } else if (record.name === 'AbortError' || code === 'ERR_CANCELED' || code === 'ABORT_ERR') {
        code = 'CANCELLED'; message = '导入已取消';
    } else if (code === 'SCENE_CHANGED' || code === 'SOURCE_CHANGED') {
        code = 'SCENE_STALE'; message = '当前场景或数据源已切换';
    } else if (code === 'ECONNABORTED' || code === 'ETIMEDOUT') {
        code = 'TIMEOUT'; message = '导入超时，请重试';
    } else if (record.name === 'SyntaxError') {
        code = 'PARSE'; message = rawMessage || '数据无法解析';
    } else if (code === 'ERR_NETWORK' || /failed to fetch|networkerror|network request failed|load failed/i.test(rawMessage)) {
        code = 'NETWORK'; message = '网络请求失败，请检查网络与服务可访问性';
    }
    return { code, message: redactImportResource(message), severity: 'error', stage, ...extra,
        ...(httpStatus ? { httpStatus } : {}), ...(resource ? { resource: redactImportResource(resource) } : {}) };
}
