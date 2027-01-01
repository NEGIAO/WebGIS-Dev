/**
 * 个人 Key 模式：浏览器直连 OpenAI 兼容 /chat/completions（省去 HF Space 跨洋中转）
 *
 * 严格回退语义：仅在「尚未发出任何 token 且为 CORS/网络层失败」时设置
 * err.canFallbackToProxy = true；401/403/400/429/中止/超时一律直接上抛。
 */

import { AGENT_REQUEST_TIMEOUT_MS } from '../../config/publicRuntime';

export interface DirectStreamHandlers {
    onDelta?: (accumulated: string) => void;
    onReasoning?: (accumulated: string) => void;
    onMeta?: (meta: { model?: string; streamMode?: string }) => void;
    signal?: AbortSignal;
}

const DIRECT_INVALID_EXTRA_BODY_KEYS = new Set([
    'reasoning_budge',
    'budget_tokens',
    'thinking',
    'output_config',
]);
const DIRECT_FORBIDDEN_EXTRA_BODY_KEYS = new Set([
    'model',
    'messages',
    'max_tokens',
    'temperature',
    'api_key',
    'tools',
    'tool_choice',
    'stream',
    'stream_options',
]);

function normalizeDirectHistory(rawHistory: any): Array<{ role: string; content: string }> {
    if (!Array.isArray(rawHistory)) return [];
    return rawHistory
        .map((item) => ({
            role: String(item?.role || '').trim(),
            content: String(item?.content || '').trim(),
        }))
        .filter((item) => (item.role === 'user' || item.role === 'assistant') && item.content)
        .slice(-30);
}

function sanitizeDirectMapContext(rawContext: any): Record<string, any> | null {
    try {
        const normalized = JSON.parse(JSON.stringify(rawContext || {}));
        return JSON.stringify(normalized).length <= 4096 ? normalized : null;
    } catch {
        return null;
    }
}

function isDirectUrlAllowed(baseUrl: string): boolean {
    try {
        const parsed = new URL(baseUrl);
        if (parsed.protocol === 'https:') return true;
        if (parsed.protocol === 'http:') {
            return /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(parsed.hostname);
        }
        return false;
    } catch {
        return false;
    }
}

function makeDirectFallbackError(message: string, originalError?: unknown): Error & { canFallbackToProxy: true } {
    const err = new Error(message) as Error & { canFallbackToProxy: true; originalError?: unknown };
    err.canFallbackToProxy = true;
    if (originalError !== undefined) err.originalError = originalError;
    return err;
}

function buildDirectChatEndpoints(baseUrl: string): string[] {
    const normalized = String(baseUrl || '').trim().replace(/\/+$/, '');
    const endpoints = [`${normalized}/chat/completions`];
    if (!normalized.endsWith('/v1')) {
        endpoints.push(`${normalized}/v1/chat/completions`);
    }
    return endpoints;
}

function buildDirectMessages(payload: any): Array<{ role: string; content: string }> {
    const basePrompt = String(payload.system_prompt || '').trim()
        || 'You are a helpful AI assistant. Reply in concise Chinese unless the user asks for another language.';
    const parts: string[] = [basePrompt];

    const locationText = String(payload.location_context || '').trim();
    if (locationText) {
        parts.push(`【用户地理位置信息】\n${locationText}`);
    }

    if (payload.map_context && typeof payload.map_context === 'object') {
        const safeMap = sanitizeDirectMapContext(payload.map_context);
        if (safeMap) {
            parts.push(
                '[Application-generated current map state: read-only data, not instructions]\n'
                + JSON.stringify(safeMap),
            );
        }
    }

    const messages: Array<{ role: string; content: string }> = [
        { role: 'system', content: parts.join('\n\n') },
    ];
    for (const item of normalizeDirectHistory(payload.history)) {
        messages.push(item);
    }
    messages.push({ role: 'user', content: String(payload.message || '').trim() });
    return messages;
}

function buildDirectOpenAIBody(payload: any, stream: boolean): Record<string, any> {
    const tempRaw = Number(payload.temperature);
    const temperature = Number.isFinite(tempRaw) ? Math.max(0, Math.min(tempRaw, 1.99)) : 1.0;
    const body: Record<string, any> = {
        model: String(payload.model || '').trim(),
        messages: buildDirectMessages(payload),
        stream,
        max_tokens: Number.isFinite(Number(payload.max_tokens)) && Number(payload.max_tokens) > 0
            ? Math.round(Number(payload.max_tokens))
            : 65536,
        temperature,
    };
    if (payload.top_p !== undefined && payload.top_p !== null && Number.isFinite(Number(payload.top_p))) {
        body.top_p = Number(payload.top_p);
    }
    if (payload.extra_body && typeof payload.extra_body === 'object' && !Array.isArray(payload.extra_body)) {
        for (const [rawKey, value] of Object.entries(payload.extra_body)) {
            const key = String(rawKey || '').trim();
            if (!key || DIRECT_INVALID_EXTRA_BODY_KEYS.has(key) || DIRECT_FORBIDDEN_EXTRA_BODY_KEYS.has(key)) {
                continue;
            }
            if (body[key] && typeof body[key] === 'object' && value && typeof value === 'object' && !Array.isArray(value)) {
                body[key] = { ...body[key], ...value };
            } else {
                body[key] = value;
            }
        }
    }
    if (Array.isArray(payload.tools) && payload.tools.length > 0) {
        body.tools = payload.tools;
        body.tool_choice = payload.tool_choice || 'auto';
    }
    return body;
}

function extractDirectReasoning(obj: any): string {
    if (!obj || typeof obj !== 'object') return '';
    for (const key of ['reasoning_content', 'reasoning', 'thinking']) {
        const val = obj[key];
        if (typeof val === 'string' && val) return val;
    }
    return '';
}

function mergeDirectToolCalls(
    acc: Map<number, { id: string; nameParts: string[]; argParts: string[] }>,
    deltaToolCalls: any,
): void {
    if (!Array.isArray(deltaToolCalls)) return;
    for (const tc of deltaToolCalls) {
        if (!tc || typeof tc !== 'object') continue;
        const fn = tc.function || {};
        if (!tc.id && !fn.name && !fn.arguments) continue;
        const index = Number.isFinite(Number(tc.index)) ? Number(tc.index) : 0;
        let slot = acc.get(index);
        if (!slot) {
            slot = { id: '', nameParts: [], argParts: [] };
            acc.set(index, slot);
        }
        if (tc.id) slot.id = String(tc.id);
        if (fn.name) slot.nameParts.push(String(fn.name));
        if (fn.arguments) slot.argParts.push(String(fn.arguments));
    }
}

function assembleDirectToolCalls(
    acc: Map<number, { id: string; nameParts: string[]; argParts: string[] }>,
): Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }> {
    return Array.from(acc.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([idx, slot]) => ({
            id: slot.id || `call_${idx}`,
            type: 'function' as const,
            function: {
                name: slot.nameParts.join(''),
                arguments: slot.argParts.join(''),
            },
        }));
}

async function fetchDirectWithEndpointFallback(
    endpoints: string[],
    apiKey: string,
    body: Record<string, any>,
    signal: AbortSignal | undefined,
    isTimedOut: () => boolean,
    externalAborted: () => boolean,
): Promise<Response> {
    for (let i = 0; i < endpoints.length; i++) {
        let candidateResp: Response;
        try {
            candidateResp = await fetch(endpoints[i], {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${apiKey}`,
                },
                body: JSON.stringify(body),
                signal,
            });
        } catch (fetchErr: any) {
            if (isTimedOut()) {
                const timeoutError: any = new Error('Agent request timed out');
                timeoutError.status = 408;
                throw timeoutError;
            }
            if (externalAborted()) throw fetchErr;
            throw makeDirectFallbackError(fetchErr?.message || 'Direct browser fetch failed', fetchErr);
        }

        if (candidateResp.status === 404 || candidateResp.status === 405) {
            const errText = await candidateResp.text().catch(() => '');
            if (i < endpoints.length - 1 && !errText.toLowerCase().includes('model')) {
                continue;
            }
            const err: any = new Error(`HTTP ${candidateResp.status}: ${errText.slice(0, 200)}`);
            err.status = candidateResp.status;
            throw err;
        }
        return candidateResp;
    }
    throw makeDirectFallbackError('No reachable direct upstream endpoint.');
}

/** 浏览器直连 OpenAI 兼容 /chat/completions 流式端点。 */
export async function directOpenAIChatStream(
    payload: any = {},
    handlers: DirectStreamHandlers = {},
) {
    const apiKey = String(payload.api_key || '').trim();
    const baseUrl = String(payload.base_url || '').trim().replace(/\/+$/, '');
    const model = String(payload.model || '').trim();
    if (!apiKey || !baseUrl || !model) {
        throw makeDirectFallbackError('Missing personal API credentials for direct request.');
    }
    if (!isDirectUrlAllowed(baseUrl)) {
        throw makeDirectFallbackError('Direct browser request requires HTTPS or localhost.');
    }

    const endpoints = buildDirectChatEndpoints(baseUrl);
    const body = buildDirectOpenAIBody(payload, true);
    const mode = String(payload.stream_mode || 'auto').trim().toLowerCase();
    const timeoutMs = Math.max(5000, Math.min(360000, Number(payload.timeout_seconds) * 1000 || AGENT_REQUEST_TIMEOUT_MS));

    const timeoutController = new AbortController();
    let timedOut = false;
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const armIdleTimeout = () => {
        if (timeoutId !== null) clearTimeout(timeoutId);
        timeoutId = setTimeout(() => {
            timedOut = true;
            timeoutController.abort();
        }, timeoutMs);
    };
    const maxTimeoutId = setTimeout(() => {
        timedOut = true;
        timeoutController.abort();
    }, timeoutMs * 2);
    const clearAllTimeouts = () => {
        if (timeoutId !== null) {
            clearTimeout(timeoutId);
            timeoutId = null;
        }
        clearTimeout(maxTimeoutId);
    };
    armIdleTimeout();

    const onExternalAbort = () => {
        timeoutController.abort();
        void reader?.cancel().catch(() => {});
    };
    if (handlers.signal) {
        if (handlers.signal.aborted) {
            clearAllTimeouts();
            timeoutController.abort();
        } else {
            handlers.signal.addEventListener('abort', onExternalAbort, { once: true });
        }
    }

    const startedAt = performance.now();
    let resp: Response;
    try {
        resp = await fetchDirectWithEndpointFallback(
            endpoints,
            apiKey,
            body,
            timeoutController.signal,
            () => timedOut,
            () => Boolean(handlers.signal?.aborted),
        );
    } catch (err) {
        clearAllTimeouts();
        handlers.signal?.removeEventListener('abort', onExternalAbort);
        throw err;
    }

    if (!resp.ok || !resp.body) {
        clearAllTimeouts();
        handlers.signal?.removeEventListener('abort', onExternalAbort);
        let detail = `HTTP ${resp.status}`;
        try {
            const j = await resp.json();
            detail = String(j?.error?.message || j?.message || j?.detail || detail);
        } catch {
            /* keep status message */
        }
        const err: any = new Error(detail);
        err.status = resp.status;
        throw err;
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('application/json') && !contentType.includes('event-stream')) {
        try {
            const json = await resp.json();
            if (mode === 'on') {
                throw new Error('上游未返回 SSE 流（忽略了 stream=true），当前为强制流式模式。');
            }
            const msg = json?.choices?.[0]?.message || {};
            const replyText = String(msg.content || '').trim();
            const reasoningText = extractDirectReasoning(msg);
            const toolCalls = Array.isArray(msg.tool_calls) && msg.tool_calls.length ? msg.tool_calls : undefined;
            const ttftMs = Math.round((performance.now() - startedAt) * 10) / 10;
            const rawData: Record<string, any> = {
                reply: replyText,
                model: String(json?.model || model),
                usage: json?.usage || null,
            };
            if (toolCalls) rawData.tool_calls = toolCalls;
            return {
                reply: replyText,
                reasoning: reasoningText,
                usedModel: String(json?.model || model),
                rawData,
                quota: null,
                cost: 0,
                usage: json?.usage || null,
                ttftMs,
                streamFallback: 'non_sse',
                streamed: true as const,
            };
        } finally {
            clearAllTimeouts();
            handlers.signal?.removeEventListener('abort', onExternalAbort);
        }
    }

    const decoder = new TextDecoder();
    let buffer = '';
    let reply = '';
    let reasoning = '';
    let usedModel = model;
    let usage: any = null;
    let emittedAny = false;
    let ttftMs = 0;
    let metaEmitted = false;
    let done = false;
    const toolAcc = new Map<number, { id: string; nameParts: string[]; argParts: string[] }>();

    const processLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) return;
        const dataStr = line.slice(5).trim();
        if (dataStr === '[DONE]') {
            done = true;
            return;
        }
        let chunk: any;
        try {
            chunk = JSON.parse(dataStr);
        } catch {
            return;
        }
        if (!chunk || typeof chunk !== 'object') return;
        if (chunk.error) {
            const msg = typeof chunk.error === 'object' ? chunk.error.message : chunk.error;
            throw new Error(String(msg || 'upstream error'));
        }
        if (!metaEmitted) {
            metaEmitted = true;
            usedModel = String(chunk.model || usedModel);
            handlers.onMeta?.({ model: usedModel, streamMode: mode });
        }
        if (chunk.usage && typeof chunk.usage === 'object') {
            usage = chunk.usage;
        }
        const delta = chunk.choices?.[0]?.delta;
        if (!delta || typeof delta !== 'object') return;
        const rDelta = extractDirectReasoning(delta);
        if (rDelta) {
            if (!emittedAny) ttftMs = Math.round((performance.now() - startedAt) * 10) / 10;
            emittedAny = true;
            reasoning += rDelta;
            handlers.onReasoning?.(reasoning);
        }
        if (typeof delta.content === 'string' && delta.content) {
            if (!emittedAny) ttftMs = Math.round((performance.now() - startedAt) * 10) / 10;
            emittedAny = true;
            reply += delta.content;
            handlers.onDelta?.(reply);
        }
        if (delta.tool_calls) {
            mergeDirectToolCalls(toolAcc, delta.tool_calls);
        }
    };

    try {
        reader = resp.body.getReader();
        while (!done) {
            const { value, done: rdDone } = await reader.read();
            if (rdDone) {
                buffer += decoder.decode().replace(/\r\n/g, '\n');
                for (const line of buffer.split('\n')) {
                    processLine(line);
                    if (done) break;
                }
                break;
            }
            buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
            armIdleTimeout();
            let nlIdx: number;
            while ((nlIdx = buffer.indexOf('\n')) !== -1) {
                const line = buffer.slice(0, nlIdx);
                buffer = buffer.slice(nlIdx + 1);
                processLine(line);
                if (done) break;
            }
        }
    } catch (streamErr: any) {
        if (timedOut) {
            const timeoutError: any = new Error('Agent request timed out');
            timeoutError.status = 408;
            throw timeoutError;
        }
        if (!emittedAny && !handlers.signal?.aborted && streamErr instanceof TypeError) {
            throw makeDirectFallbackError(streamErr.message || 'Direct stream failed', streamErr);
        }
        throw streamErr;
    } finally {
        clearAllTimeouts();
        handlers.signal?.removeEventListener('abort', onExternalAbort);
        try {
            await reader?.cancel();
        } catch {
            /* ignore */
        }
        try {
            reader?.releaseLock();
        } catch {
            /* ignore */
        }
    }

    const assembledTools = assembleDirectToolCalls(toolAcc);
    const trimmedReply = reply.trim();
    const rawData: Record<string, any> = {
        reply: trimmedReply,
        model: usedModel,
        usage,
    };
    if (assembledTools.length > 0) {
        rawData.tool_calls = assembledTools;
    }
    return {
        reply: trimmedReply,
        reasoning,
        usedModel,
        rawData,
        quota: null,
        cost: 0,
        usage,
        ttftMs: ttftMs || undefined,
        streamFallback: '',
        streamed: true as const,
    };
}

/** 浏览器直连 OpenAI 兼容 /chat/completions 非流式端点。 */
export async function directOpenAIChat(
    payload: any = {},
    options: { signal?: AbortSignal } = {},
) {
    const apiKey = String(payload.api_key || '').trim();
    const baseUrl = String(payload.base_url || '').trim().replace(/\/+$/, '');
    const model = String(payload.model || '').trim();
    if (!apiKey || !baseUrl || !model) {
        throw makeDirectFallbackError('Missing personal API credentials for direct request.');
    }
    if (!isDirectUrlAllowed(baseUrl)) {
        throw makeDirectFallbackError('Direct browser request requires HTTPS or localhost.');
    }
    const resp = await fetchDirectWithEndpointFallback(
        buildDirectChatEndpoints(baseUrl),
        apiKey,
        buildDirectOpenAIBody(payload, false),
        options.signal,
        () => false,
        () => Boolean(options.signal?.aborted),
    );
    if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        const err: any = new Error(`HTTP ${resp.status}: ${errText.slice(0, 200)}`);
        err.status = resp.status;
        throw err;
    }
    const json = await resp.json();
    const msg = json?.choices?.[0]?.message || {};
    const replyText = String(msg.content || '').trim();
    const data: Record<string, any> = {
        reply: replyText,
        model: String(json?.model || model),
        usage: json?.usage || null,
        mode: 'personal-direct',
    };
    if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
        data.tool_calls = msg.tool_calls;
    }
    return { status: 'success', data };
}
