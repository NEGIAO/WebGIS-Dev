import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope } from 'vue';

const mocks = vi.hoisted(() => ({
    getAuthToken: vi.fn(() => 'tok'),
    getBackendBearerToken: vi.fn(() => 'tok'),
    getOrCreateGuestDeviceId: vi.fn(() => 'dev'),
    getPresenceClientId: vi.fn(() => 'pres'),
    markSessionExpired: vi.fn(),
    getGuestToken: vi.fn(() => ''),
}));

vi.mock('../../src/api/backend/client', () => ({
    default: { defaults: { baseURL: 'https://api.example.test' }, get: vi.fn(), post: vi.fn() },
}));
vi.mock('@common/user/services/auth', () => ({
    getAuthToken: mocks.getAuthToken,
    getBackendBearerToken: mocks.getBackendBearerToken,
    getOrCreateGuestDeviceId: mocks.getOrCreateGuestDeviceId,
    getPresenceClientId: mocks.getPresenceClientId,
    markSessionExpired: mocks.markSessionExpired,
    readShareModeFromUrl: () => false,
}));
vi.mock('@common/user/services/guestTokenStore', () => ({
    getGuestToken: mocks.getGuestToken,
}));
vi.mock('../../src/config/publicRuntime', () => ({ AGENT_REQUEST_TIMEOUT_MS: 5000 }));

import { defaultProxyChatStream } from '../../src/api/backend/agent';
import { createChatSession } from '../../src/domains/common/chat/composables/useChatSession';

function createStorage() {
    const data = new Map<string, string>();
    return {
        getItem: (key: string) => (data.has(key) ? data.get(key)! : null),
        setItem: (key: string, value: string) => { data.set(key, String(value)); },
        removeItem: (key: string) => { data.delete(key); },
    };
}

function makeSseResponse(chunks: string[]) {
    const encoder = new TextEncoder();
    let idx = 0;
    return {
        ok: true,
        status: 200,
        body: {
            getReader: () => ({
                read: async () => {
                    if (idx >= chunks.length) return { value: undefined, done: true };
                    return { value: encoder.encode(chunks[idx++]), done: false };
                },
            }),
        },
    };
}

beforeEach(() => {
    vi.clearAllMocks();
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('agentChatStream enhancements', () => {
    it('marks HTTP 402 responses with isQuotaExceeded=true', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => ({
                ok: false,
                status: 402,
                body: null,
                json: async () => ({ detail: { code: 'QUOTA_EXCEEDED', message: '今日额度已耗尽' } }),
            })),
        );

        const err: any = await defaultProxyChatStream({ message: 'hi' }).catch((e: any) => e);
        expect(err.status).toBe(402);
        expect(err.isQuotaExceeded).toBe(true);
        expect(err.detailCode).toBe('QUOTA_EXCEEDED');
    });

    it('invokes onMeta and returns usage + streamFallback', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async () =>
                makeSseResponse([
                    'data: {"type":"meta","model":"demo-m","stream_mode":"auto"}\n\n',
                    'data: {"type":"delta","delta":"hello"}\n\n',
                    'data: {"type":"final","reply":"hello","model":"demo-m","usage":{"total_tokens":42},"stream_fallback":"non_sse"}\n\n',
                    'data: [DONE]\n\n',
                ]),
            ),
        );

        const onMeta = vi.fn();
        const res = await defaultProxyChatStream({ message: 'hi' }, { onMeta });
        expect(onMeta).toHaveBeenCalledWith({ model: 'demo-m', streamMode: 'auto' });
        expect(res.usage).toEqual({ total_tokens: 42 });
        expect(res.streamFallback).toBe('non_sse');
        expect(res.reply).toBe('hello');
    });
});

describe('useChatSession edit, retry, and budgeted context window', () => {
    function setup() {
        const storage = createStorage();
        vi.stubGlobal('localStorage', storage);
        vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
        const scope = effectScope();
        const session = scope.run(() => createChatSession())!;
        return { scope, session, storage };
    }

    const welcome = () => ({ role: 'assistant', isWelcome: true, content: '欢迎' });

    it('editAndPrepareResend updates target user message, truncates tail, and refreshes auto title', () => {
        const { scope, session } = setup();
        try {
            session.initFromStorage(welcome);
            session.pushUser('原始问题');
            session.pushAssistant('原始回答');
            session.pushUser('追问');
            session.pushAssistant('追问回答');

            const edited = session.editAndPrepareResend(1, '修改后的第一个问题');
            expect(edited).toBe('修改后的第一个问题');
            expect(session.messages.value).toHaveLength(2);
            expect(session.messages.value[1].content).toBe('修改后的第一个问题');
            expect(session.sessions.value[0].title).toBe('修改后的第一个问题');
        } finally {
            scope.stop();
        }
    });

    it('prepareRetryFromMessage locates nearest real user message and truncates after it', () => {
        const { scope, session } = setup();
        try {
            session.initFromStorage(welcome);
            session.pushUser('查询北京天气');
            session.pushAssistant('请求失败', { isError: true });

            const retryText = session.prepareRetryFromMessage(2);
            expect(retryText).toBe('查询北京天气');
            expect(session.messages.value).toHaveLength(2);
            expect(session.messages.value[1].content).toBe('查询北京天气');
        } finally {
            scope.stop();
        }
    });

    it('buildEconomyContext keeps up to 12 recent messages within 12000 chars', () => {
        const { scope, session } = setup();
        try {
            session.initFromStorage(welcome);
            for (let i = 0; i < 16; i++) {
                session.pushUser(`u-${i}-${'a'.repeat(1200)}`);
            }
            const ctx = session.buildEconomyContext();
            expect(ctx.length).toBeLessThanOrEqual(12);
            const totalChars = ctx.reduce((sum: number, m: any) => sum + m.content.length, 0);
            expect(totalChars).toBeLessThanOrEqual(12000);
            expect(ctx[ctx.length - 1].content.startsWith('u-15-')).toBe(true);
        } finally {
            scope.stop();
        }
    });

    it('sanitizeMessages strips stale streamingState on restore', () => {
        const { scope, session, storage } = setup();
        try {
            storage.setItem(
                'chat:sessions:v2',
                JSON.stringify({
                    activeId: 's1',
                    sessions: [
                        {
                            id: 's1',
                            title: 'test',
                            updatedAt: Date.now(),
                            messages: [
                                welcome(),
                                { role: 'user', content: 'hi' },
                                { role: 'assistant', content: 'partial', streamingState: 'answering' },
                            ],
                        },
                    ],
                }),
            );
            session.initFromStorage(welcome);
            expect(session.messages.value[2].streamingState).toBeUndefined();
        } finally {
            scope.stop();
        }
    });
});
