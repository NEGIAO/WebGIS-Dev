import { afterEach, describe, expect, it, vi } from 'vitest';
import { directOpenAIChatStream } from '@/api/backend/agentDirect';
import { computeChatTurnMeta } from '@common/chat/composables/chatStreamHelpers';
import {
    readDirectBrowser,
    saveDirectBrowser,
} from '@common/chat/composables/agentConfig/streamPolicy';
import { createRoutingMethods } from '@common/chat/composables/agentConfig/routing';
import { emptyDirectConfig } from '@common/chat/composables/agentConfig/configState';
import { useMarkdownRenderer } from '@common/utils/useMarkdownRenderer';

function makeSseResponse(lines: string[]): Response {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            for (const line of lines) {
                controller.enqueue(encoder.encode(line));
            }
            controller.close();
        },
    });
    return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
    });
}

describe('agent streaming performance optimizations', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        try {
            localStorage.clear();
        } catch {
            /* noop */
        }
    });

    it('persists directBrowser preference defaulting to true', () => {
        const store = new Map<string, string>();
        vi.stubGlobal('localStorage', {
            getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
            setItem: (k: string, v: string) => { store.set(k, String(v)); },
            removeItem: (k: string) => { store.delete(k); },
            clear: () => { store.clear(); },
        });
        try {
            expect(readDirectBrowser()).toBe(true);
            expect(saveDirectBrowser(false)).toBe(false);
            expect(readDirectBrowser()).toBe(false);
            expect(saveDirectBrowser(true)).toBe(true);
            expect(readDirectBrowser()).toBe(true);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('computes TTFT and tok/s accurately in computeChatTurnMeta', () => {
        const meta = computeChatTurnMeta(
            [
                { role: 'assistant', content: 'welcome', time: 1 },
                { role: 'user', content: 'hello', time: 2 },
                {
                    role: 'assistant',
                    content: 'world reply',
                    time: 3,
                    model: 'group/auto',
                    ttftMs: 400,
                    elapsedMs: 1400,
                    usage: { total_tokens: 120, completion_tokens: 50 },
                },
            ],
            false,
        );
        expect(meta[2].turnTtftMs).toBe(400);
        expect(meta[2].turnElapsedMs).toBe(1400);
        expect(meta[2].turnTotalTokens).toBe(120);
        // 50 completion tokens over (1400 - 400 = 1000ms) => 50 tok/s
        expect(meta[2].turnTokensPerSec).toBe(50);
        expect(meta[2].turnCopyIndex).toBe(2);
    });

    it('streams OpenAI SSE deltas, reasoning, tool_calls, usage, and ttftMs directly', async () => {
        const deltas: string[] = [];
        const reasonings: string[] = [];
        const metas: any[] = [];
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
            makeSseResponse([
                'data: {"model":"group/fast","choices":[{"delta":{"reasoning_content":"想一下"}}]}\n\n',
                'data: {"model":"group/fast","choices":[{"delta":{"content":"你好"}}]}\n\n',
                'data: {"model":"group/fast","choices":[{"delta":{"content":"世界","tool_calls":[{"index":0,"id":"call_1","function":{"name":"list_","arguments":"{}"}}]}}]}\n\n',
                'data: {"model":"group/fast","choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"layers"}}]}}],"usage":{"total_tokens":30,"completion_tokens":10}}\n\n',
                'data: [DONE]\n\n',
            ]),
        );

        const result = await directOpenAIChatStream(
            {
                api_key: 'sk-test-key',
                base_url: 'https://ai.negiao.cn/v1',
                model: 'group/fast',
                message: 'hi',
                history: [],
            },
            {
                onMeta: (m) => metas.push(m),
                onReasoning: (r) => reasonings.push(r),
                onDelta: (d) => deltas.push(d),
            },
        );

        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(String(fetchSpy.mock.calls[0][0])).toBe('https://ai.negiao.cn/v1/chat/completions');
        expect(metas[0]?.model).toBe('group/fast');
        expect(reasonings).toEqual(['想一下']);
        expect(deltas).toEqual(['你好', '你好世界']);
        expect(result.reply).toBe('你好世界');
        expect(result.reasoning).toBe('想一下');
        expect(result.usage).toEqual({ total_tokens: 30, completion_tokens: 10 });
        expect(result.ttftMs).toBeGreaterThanOrEqual(0);
        expect(result.rawData.tool_calls).toEqual([
            {
                id: 'call_1',
                type: 'function',
                function: { name: 'list_layers', arguments: '{}' },
            },
        ]);
    });

    it('marks network/CORS TypeError for fallback, but never falls back on HTTP 401', async () => {
        vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('Failed to fetch'));
        await expect(
            directOpenAIChatStream({
                api_key: 'sk-test',
                base_url: 'https://no-cors.example.com/v1',
                model: 'gpt-test',
                message: 'hi',
                history: [],
            }),
        ).rejects.toMatchObject({ canFallbackToProxy: true });

        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
            new Response(JSON.stringify({ error: { message: 'Invalid API key' } }), {
                status: 401,
                headers: { 'Content-Type': 'application/json' },
            }),
        );
        let caught: any = null;
        try {
            await directOpenAIChatStream({
                api_key: 'sk-bad',
                base_url: 'https://ai.negiao.cn/v1',
                model: 'group/fast',
                message: 'hi',
                history: [],
            });
        } catch (err) {
            caught = err;
        }
        expect(caught).toBeTruthy();
        expect(caught.status).toBe(401);
        expect(caught.canFallbackToProxy).toBeUndefined();
    });

    it('supports streaming markdown block caching and stays fail-closed against raw HTML', async () => {
        const md = useMarkdownRenderer();
        await md.ensureMarkdownLibs();

        const longDoc = [
            '第一段内容足够长用于触发分块缓存机制，这里补充一些文字确保超过三百二十个字符的阈值。'.repeat(6),
            '```js\nconsole.log("hello")\n```',
            '<script>alert(1)</script> 尾段正在增长中',
        ].join('\n\n');

        const streamingHtml = md.renderAnswerHtml(longDoc, { streaming: true });
        const settledHtml = md.renderAnswerHtml(longDoc, { streaming: false });

        expect(streamingHtml).not.toContain('<script>');
        expect(settledHtml).not.toContain('<script>');
        expect(streamingHtml).toContain('console.log');
        expect(streamingHtml).toContain('尾段正在增长中');
    });

    it('switches cleanly between default-ai, proxy, and personal modes', async () => {
        const message = { success: vi.fn(), warning: vi.fn() };
        const config: any = {
            isDefaultAIMode: true,
            isPersonalMode: false,
            isDirectMode: true,
            directConfig: emptyDirectConfig(),
            syncDraftFromDirectConfig: vi.fn(),
            loadDefaultAIConfig: vi.fn(async () => {
                config.isDefaultAIMode = true;
            }),
            reloadAgentConfig: vi.fn(async () => {}),
            loadUserConfig: vi.fn(async () => {}),
            loadAvailableModels: vi.fn(async () => {}),
        };
        const methods = createRoutingMethods(config, { message });

        // personal without key returns false (caller opens config panel)
        expect(await methods.switchRoutingMode('personal')).toBe(false);
        expect(config.isDefaultAIMode).toBe(true);

        // switch to quota/proxy mode
        expect(await methods.switchRoutingMode('proxy')).toBe(true);
        expect(config.isDefaultAIMode).toBe(false);
        expect(config.isPersonalMode).toBe(false);

        // switch back to free default-ai mode
        expect(await methods.switchRoutingMode('default-ai')).toBe(true);
        expect(config.isDefaultAIMode).toBe(true);
    });
});
