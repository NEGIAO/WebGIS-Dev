/**
 * AI 欢迎语随界面语言 / 模式重建（V3.7.43 修复「英文界面 AI 问候语仍是中文」）
 *
 * 背景：欢迎语以文本落 localStorage，旧实现用 5 个中文子串判断「是否模板欢迎语」，
 * 英文模板永远匹配不上 → 以中文创建后永不替换；语言切换时也没有重建入口。
 * 修复：欢迎语带语言无关的 isWelcome 标记；历史消息回退中英文特征短语判定；
 * rebuildWelcomes 重建全部会话的模板欢迎语。
 */
import { describe, expect, it, vi } from 'vitest';
import { effectScope } from 'vue';
import { createChatSession } from '../../src/domains/common/chat/composables/useChatSession';

function createStorage() {
    const data = new Map<string, string>();
    return {
        getItem: (key: string) => (data.has(key) ? data.get(key)! : null),
        setItem: (key: string, value: string) => { data.set(key, String(value)); },
        removeItem: (key: string) => { data.delete(key); },
    };
}

function setup() {
    const storage = createStorage();
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    const scope = effectScope();
    const session = scope.run(() => createChatSession())!;
    return { scope, session, storage };
}

const zhWelcome = () => ({ role: 'assistant', isWelcome: true, content: '您好！我是由后端代理的 AI 助手，您可以直接开始提问。' });
const enWelcome = () => ({ role: 'assistant', isWelcome: true, content: 'Hello! I am an AI assistant powered by backend proxy. Feel free to ask me anything.' });

describe('chat welcome rebuild on language change', () => {
    it('replaces the marked welcome in every session (active and inactive)', () => {
        const { scope, session } = setup();
        try {
            session.initFromStorage(zhWelcome);
            session.pushUser('第一条对话');
            session.pushAssistant('回答一');
            const firstId = session.activeSessionId.value;
            session.createSession(zhWelcome); // 第二个会话
            session.pushUser('第二条对话');
            session.pushAssistant('回答二');

            session.rebuildWelcomes(enWelcome);

            const first = session.sessions.value.find((s: any) => s.id === firstId)!;
            expect(first.messages[0].content).toBe(enWelcome().content);
            expect(first.messages[0].isWelcome).toBe(true);
            expect(first.messages[1].content).toBe('第一条对话');
            // 活动会话同步为新语言，且真实对话未被改动
            expect(session.messages.value[0].content).toBe(enWelcome().content);
            expect(session.messages.value.map((m: any) => m.content)).toContain('第二条对话');
            expect(session.messages.value[1].role).toBe('user');
        } finally { scope.stop(); }
    });

    it('never overwrites a real conversation that starts with an assistant message', () => {
        const { scope, session } = setup();
        try {
            session.initFromStorage(zhWelcome);
            session.messages.value.splice(0, 1, { role: 'assistant', content: '这是模型对某个问题的真实回答', time: 1 });
            session.pushUser('继续');

            session.rebuildWelcomes(enWelcome);

            expect(session.messages.value[0].content).toBe('这是模型对某个问题的真实回答');
        } finally { scope.stop(); }
    });

    it('recognises legacy unmarked welcome messages in both Chinese and English', () => {
        const { scope, session } = setup();
        try {
            session.initFromStorage(() => ({
                role: 'assistant',
                content: 'Hello! Currently in Default AI mode, using admin-configured gpt-x, messages forwarded via backend proxy.',
            }));
            session.rebuildWelcomes(zhWelcome);
            expect(session.messages.value[0].content).toBe(zhWelcome().content);
        } finally { scope.stop(); }
        const second = setup();
        try {
            second.session.initFromStorage(() => ({
                role: 'assistant',
                content: '您好！AI 服务暂未就绪。请在「配置」中填写个人 API Key 启用直连模式，或联系管理员配置后端。',
            }));
            second.session.rebuildWelcomes(enWelcome);
            expect(second.session.messages.value[0].content).toBe(enWelcome().content);
        } finally { second.scope.stop(); }
    });

    it('updateWelcomeIfNeeded keeps working for marked English templates (mode change)', () => {
        const { scope, session } = setup();
        try {
            session.initFromStorage(() => ({ role: 'assistant', isWelcome: true, content: 'Hello! AI service is not ready yet.' }));
            session.updateWelcomeIfNeeded(enWelcome);
            expect(session.messages.value[0].content).toBe(enWelcome().content);
        } finally { scope.stop(); }
    });

    it('fills an empty session and persists the rebuilt welcome', () => {
        vi.useFakeTimers();
        const { scope, session, storage } = setup();
        try {
            session.initFromStorage(zhWelcome);
            session.messages.value.splice(0, session.messages.value.length);
            session.rebuildWelcomes(enWelcome);
            expect(session.messages.value).toHaveLength(1);
            expect(session.messages.value[0].content).toBe(enWelcome().content);
            vi.advanceTimersByTime(400);
            const persisted = JSON.parse(storage.getItem('chat:sessions:v2') || '{}');
            expect(persisted.sessions[0].messages[0].content).toBe(enWelcome().content);
        } finally { scope.stop(); vi.useRealTimers(); }
    });
});
