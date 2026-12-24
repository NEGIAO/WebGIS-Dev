/**
 * useChatSession - 对话会话状态管理（多会话 + 本地持久化 + 上下文精简）
 *
 * V3.4.5x 升级为多会话（对标网页版会话列表）：
 *   1. 会话列表：新建/切换/重命名/删除，上限 MAX_SESSIONS，自动按首条用户消息命名
 *   2. 持久化 chat:sessions:v2（300ms 防抖）；旧单会话 chat:history:v1 自动迁移为一个会话
 *   3. `messages` 始终指向活动会话的消息数组（同一引用），容器/组件既有 API 零破坏
 *   4. 经济上下文构建、自动修剪、欢迎语维护、重新生成准备（均作用于活动会话）
 *
 * 用法: const session = createChatSession(); 需在 setup 上下文中调用（内部使用 onScopeDispose）。
 */

import { ref, onScopeDispose } from 'vue';

/** localStorage 键名：多会话存储（v2） */
const SESSIONS_STORAGE_KEY = 'chat:sessions:v2';
/** 旧版单会话键（v1，读到即迁移并移除） */
const LEGACY_HISTORY_KEY = 'chat:history:v1';

/** 会话数量上限（超出时删除最久未更新的非活动会话） */
const MAX_SESSIONS = 10;
/** 单会话持久化消息条数上限 */
const MAX_PERSISTED_MESSAGES = 200;
/** 新会话默认标题（用于判断是否需要自动命名） */
const DEFAULT_SESSION_TITLE = '新对话';
/**
 * 模板欢迎语的固定特征短语（中英文）。
 * 仅用于兼容没有 isWelcome 标记的历史消息：首条 assistant 消息命中任一短语才视为「模板欢迎语」，
 * 允许随模式 / 语言变化被替换；真实对话不受影响。
 */
const WELCOME_TEMPLATE_SIGNATURES = [
    'AI 服务暂未就绪',
    '由后端代理的 AI 助手',
    '个人 Key 模式',
    '默认 AI 模式',
    '初始化中',
    'Default AI mode',
    'Personal Key mode',
    'AI service is not ready yet',
    'powered by backend proxy',
];
/** 自动命名截取长度 */
const AUTO_TITLE_LEN = 16;

/** 上下文构建参数（预算式窗口：从最新消息倒序累积，避免长对话截断核心上下文） */
const MAX_CONTEXT_MESSAGES = 12;
const MAX_CHARS_PER_MESSAGE = 2000;
const MAX_TOTAL_CONTEXT_CHARS = 12000;
const AUTO_PRUNE_AFTER_TURNS = 24;

/** 生成会话 id */
function newSessionId() {
    return `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/** 校验并归一化单条消息（剥离瞬态流式标记，防止刷新后停留在生成中） */
function sanitizeMessages(list: any) {
    if (!Array.isArray(list)) return [];
    return list
        .filter((m) => m && typeof m === 'object' && typeof m.content !== 'undefined')
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .map((m) => {
            const hasExecuting =
                Array.isArray(m.toolCalls) && m.toolCalls.some((tc: any) => tc?.status === 'executing');
            if (!m.streamingState && !hasExecuting) return m;
            const copy = { ...m };
            delete copy.streamingState;
            if (hasExecuting) {
                copy.toolCalls = m.toolCalls.map((tc: any) =>
                    tc?.status === 'executing' ? { ...tc, status: 'error', result: tc.result || '已中断' } : tc,
                );
            }
            return copy;
        })
        .slice(-MAX_PERSISTED_MESSAGES);
}

/** 从 localStorage 还原会话列表（含 v1 → v2 迁移） */
function restoreSessions() {
    try {
        const rawV2 = localStorage.getItem(SESSIONS_STORAGE_KEY);
        if (rawV2) {
            const parsed = JSON.parse(rawV2);
            const sessions = Array.isArray(parsed?.sessions)
                ? parsed.sessions
                      .filter((s: any) => s && typeof s === 'object')
                      .map((s: any) => ({
                          id: String(s.id || newSessionId()),
                          title: String(s.title || DEFAULT_SESSION_TITLE).slice(0, 40),
                          updatedAt: Number(s.updatedAt) || Date.now(),
                          messages: sanitizeMessages(s.messages),
                      }))
                      .slice(0, MAX_SESSIONS)
                : [];
            return { sessions, activeId: String(parsed?.activeId || '') };
        }

        // v1 迁移：旧单会话包装为一个会话
        const rawV1 = localStorage.getItem(LEGACY_HISTORY_KEY);
        if (rawV1) {
            const legacy = sanitizeMessages(JSON.parse(rawV1));
            localStorage.removeItem(LEGACY_HISTORY_KEY);
            if (legacy.length > 0) {
                const firstUser = legacy.find((m) => m.role === 'user');
                const title = firstUser
                    ? String(firstUser.content || '').trim().slice(0, AUTO_TITLE_LEN) || '历史对话'
                    : '历史对话';
                const migrated = {
                    id: newSessionId(),
                    title,
                    updatedAt: Date.now(),
                    messages: legacy,
                };
                return { sessions: [migrated], activeId: migrated.id };
            }
        }
    } catch {
        /* 解析失败按空处理 */
    }
    return { sessions: [], activeId: '' };
}

/** 压缩单条消息文本（去多余空白 + 截断） */
function compactText(text: any, maxChars = MAX_CHARS_PER_MESSAGE) {
    const normalized = String(text || '')
        .replace(/\s+/g, ' ')
        .trim();
    if (normalized.length <= maxChars) return normalized;
    return `${normalized.slice(0, maxChars)}...`;
}

/**
 * 工厂：创建多会话状态对象
 * @returns {Object} { messages, sessions, activeSessionId, ...方法 }
 */
export function createChatSession() {
    /** 会话列表（含各自 messages） */
    const sessions = ref<any[]>([]);
    /** 活动会话 id */
    const activeSessionId = ref('');
    /** 活动会话的消息数组（与 session.messages 保持同一引用） */
    const messages = ref<any[]>([]);

    function findSession(id: any) {
        return sessions.value.find((s) => s.id === id) || null;
    }

    function activeSession() {
        return findSession(activeSessionId.value);
    }

    /** 持久化（防抖 300ms；打字机逐字更新期间避免高频序列化） */
    function persist() {
        try {
            const snapshot = {
                activeId: activeSessionId.value,
                sessions: sessions.value.map((s) => ({
                    id: s.id,
                    title: s.title,
                    updatedAt: s.updatedAt,
                    messages: s.messages.slice(-MAX_PERSISTED_MESSAGES),
                })),
            };
            localStorage.setItem(SESSIONS_STORAGE_KEY, JSON.stringify(snapshot));
        } catch {
            /* 存储满/隐私模式等场景静默忽略 */
        }
    }

    let persistTimer: any = null;
    function schedulePersist() {
        if (persistTimer) clearTimeout(persistTimer);
        persistTimer = setTimeout(() => {
            persistTimer = null;
            persist();
        }, 300);
    }
    // 不用 deep watch：流式回复期间逐字改写 messages 会触发整棵会话树深遍历，
    // 改为各离散变更点显式调用 schedulePersist；组件在流结束边界自行通知。

    // 组件作用域销毁时清理持久化定时器
    function flushPendingPersist() {
        if (!persistTimer) return;
        clearTimeout(persistTimer);
        persistTimer = null;
        persist();
    }

    onScopeDispose(flushPendingPersist);

    // 页面隐藏/关闭（含移动端切后台、刷新、关闭标签页）时 Vue 作用域不会销毁，
    // 必须直接监听 pagehide 同步落盘，否则最后一次会话改动会随 300ms 防抖丢失。
    if (typeof window !== 'undefined') {
        window.addEventListener('pagehide', flushPendingPersist);
        onScopeDispose(() => window.removeEventListener('pagehide', flushPendingPersist));
    }

    /** 为消息补充时间戳 */
    function withTime(msg: any) {
        return { time: Date.now(), ...msg };
    }

    /** 触碰活动会话更新时间 */
    function touchActive() {
        const current = activeSession();
        if (current) current.updatedAt = Date.now();
    }

    /** 会话数量超限时删除最久未更新的非活动会话 */
    function evictIfNeeded() {
        while (sessions.value.length > MAX_SESSIONS) {
            const candidates = sessions.value
                .filter((s) => s.id !== activeSessionId.value)
                .sort((a, b) => a.updatedAt - b.updatedAt);
            if (!candidates.length) break;
            const victim = candidates[0];
            sessions.value = sessions.value.filter((s) => s.id !== victim.id);
        }
    }

    /**
     * 新建会话并激活
     * @param {Function} buildWelcome - 欢迎语构建器
     * @returns {string} 新会话 id
     */
    function createSession(buildWelcome: any) {
        const created = {
            id: newSessionId(),
            title: DEFAULT_SESSION_TITLE,
            updatedAt: Date.now(),
            messages: [withTime(buildWelcome())],
        };
        sessions.value.unshift(created);
        evictIfNeeded();
        activeSessionId.value = created.id;
        messages.value = created.messages;
        schedulePersist();
        return created.id;
    }

    /**
     * 切换到指定会话
     * @param {string} id
     * @returns {boolean} 是否切换成功
     */
    function switchSession(id: any) {
        const target = findSession(id);
        if (!target || id === activeSessionId.value) return false;
        activeSessionId.value = target.id;
        messages.value = target.messages;
        schedulePersist();
        return true;
    }

    /**
     * 重命名会话
     * @param {string} id
     * @param {string} title
     */
    function renameSession(id: string, title: string) {
        const target = findSession(id);
        const normalized = String(title || '').trim().slice(0, 40);
        if (!target || !normalized) return;
        target.title = normalized;
        target.updatedAt = Date.now();
        schedulePersist();
    }

    /**
     * 删除会话；删除活动会话时切换到最近会话（无剩余则新建）
     * @param {string} id
     * @param {Function} buildWelcome
     */
    function deleteSession(id: string, buildWelcome: () => any) {
        const exists = findSession(id);
        if (!exists) return;
        sessions.value = sessions.value.filter((s) => s.id !== id);
        schedulePersist();

        if (id === activeSessionId.value) {
            const next = [...sessions.value].sort((a, b) => b.updatedAt - a.updatedAt)[0];
            if (next) {
                activeSessionId.value = next.id;
                messages.value = next.messages;
            } else {
                createSession(buildWelcome);
            }
        }
    }

    /** 初始化：还原多会话（含 v1 迁移）；无历史时新建会话 */
    function initFromStorage(buildWelcome: any) {
        const { sessions: restored, activeId } = restoreSessions();
        sessions.value = restored;

        if (restored.length > 0) {
            const target = findSession(activeId) || restored[0];
            activeSessionId.value = target.id;
            messages.value = target.messages;
            if (target.messages.length === 0) {
                target.messages.push(withTime(buildWelcome()));
                schedulePersist();
            }
        } else {
            createSession(buildWelcome); // 内部已 schedulePersist
        }
    }

    /** 追加用户消息（默认标题时按首条用户消息自动命名） */
    function pushUser(content: any, extra: any = {}) {
        messages.value.push(withTime({ role: 'user', content, ...extra }));
        const current = activeSession();
        if (current && current.title === DEFAULT_SESSION_TITLE) {
            const auto = String(content || '').trim().slice(0, AUTO_TITLE_LEN);
            if (auto) current.title = auto;
        }
        touchActive();
        schedulePersist();
    }

    /** 追加 assistant 消息，返回其索引 */
    function pushAssistant(content = '', extra: any = {}) {
        const index = messages.value.push(withTime({ role: 'assistant', content, ...extra })) - 1;
        touchActive();
        schedulePersist();
        return index;
    }

    /** 清空当前会话（重置为欢迎语，标题还原默认） */
    function clearAll(buildWelcome: any) {
        const current = activeSession();
        if (!current) return;
        current.messages.splice(0, current.messages.length, withTime(buildWelcome()));
        current.title = DEFAULT_SESSION_TITLE;
        current.updatedAt = Date.now();
        schedulePersist();
        // messages 与 current.messages 为同一引用，无需重新指向
    }

    /**
     * 判断消息是否为「模板欢迎语」。
     * 新消息由 buildWelcome 写入 isWelcome: true（语言无关）；历史消息没有标记时回退特征短语判定。
     */
    function isTemplateWelcome(message: any): boolean {
        if (!message || message.role !== 'assistant') return false;
        if (message.isWelcome === true) return true;
        if (message.isWelcome === false) return false;
        const text = String(message.content || '');
        return WELCOME_TEMPLATE_SIGNATURES.some((signature) => text.includes(signature));
    }

    /** 欢迎语跟随服务状态更新（仅当首条仍是模板欢迎语时替换） */
    function updateWelcomeIfNeeded(buildWelcome: any) {
        if (messages.value.length === 0) {
            messages.value.push(withTime(buildWelcome()));
            schedulePersist();
            return;
        }
        if (isTemplateWelcome(messages.value[0])) {
            messages.value.splice(0, 1, withTime(buildWelcome()));
            schedulePersist();
        }
    }

    /**
     * 按当前语言 / 服务模式重建**全部会话**的模板欢迎语。
     * 欢迎语是落盘文本，切语言或切模式后若只改当前会话，切回旧会话仍会看到旧语言问候。
     * 只替换首条模板欢迎语（isTemplateWelcome），真实对话与空会话不受影响（空会话补一条）。
     */
    function rebuildWelcomes(buildWelcome: any) {
        let changed = false;
        for (const session of sessions.value) {
            const list = Array.isArray(session.messages) ? session.messages : [];
            if (list.length === 0) {
                list.push(withTime(buildWelcome()));
                session.messages = list;
                changed = true;
                continue;
            }
            if (isTemplateWelcome(list[0])) {
                list.splice(0, 1, withTime(buildWelcome()));
                changed = true;
            }
        }
        if (messages.value.length === 0) {
            messages.value.push(withTime(buildWelcome()));
            changed = true;
        }
        if (changed) schedulePersist();
    }

    /** 构建发送给 LLM 的经济上下文（跳过欢迎语，倒序按条数与总字符预算截取） */
    function buildEconomyContext() {
        const eligible = messages.value
            .filter((_, idx) => idx !== 0)
            .filter((m) => m.role === 'user' || m.role === 'assistant')
            .filter((m) => !m.isToolStatus && !m.isQuickCommand)
            .filter((m) => m.content && String(m.content).trim());

        const selected: Array<{ role: string; content: string }> = [];
        let totalChars = 0;
        for (let i = eligible.length - 1; i >= 0 && selected.length < MAX_CONTEXT_MESSAGES; i--) {
            const content = compactText(eligible[i].content, MAX_CHARS_PER_MESSAGE);
            if (!content) continue;
            if (selected.length > 0 && totalChars + content.length > MAX_TOTAL_CONTEXT_CHARS) break;
            selected.push({ role: eligible[i].role, content });
            totalChars += content.length;
        }
        return selected.reverse();
    }

    /** 用户轮次计数（快捷命令回执不计入，避免提前触发自动精简） */
    function userTurnsCount() {
        return messages.value.filter((m) => m.role === 'user' && !m.isQuickCommand).length;
    }

    /** 超过阈值时自动精简历史（保留欢迎语 + 最近一轮） */
    function pruneHistoryIfNeeded(buildWelcome: any) {
        if (userTurnsCount() < AUTO_PRUNE_AFTER_TURNS) return false;

        const welcome =
            messages.value[0]?.role === 'assistant' ? messages.value[0] : withTime(buildWelcome());

        const recentDialogue = messages.value
            .filter((_, idx) => idx !== 0)
            .filter(
                (m) =>
                    (m.role === 'user' || m.role === 'assistant') &&
                    !m.isToolStatus &&
                    !m.isQuickCommand &&
                    m.content &&
                    m.content.trim(),
            )
            .slice(-2);

        messages.value.splice(0, messages.value.length, welcome, ...recentDialogue);
        schedulePersist();
        return true;
    }

    /**
     * 导出当前会话为 Markdown 文本（剔除 think 块，工具调用以引用块记录）
     * @returns {string}
     */
    function exportAsMarkdown() {
        const title = activeSession()?.title || 'AI 助手对话';
        const lines = [`# WebGIS AI 助手对话记录 — ${title}`, ''];
        messages.value.forEach((m) => {
            if (m.isToolStatus) {
                const items = (m.toolCalls || []).map((tc: any) => {
                    const state = tc.status === 'success' ? '成功' : tc.status === 'error' ? '失败' : '进行中';
                    return `> - ${tc.label}（${state}）${tc.message ? `：${tc.message}` : ''}`;
                });
                lines.push('> 工具调用', ...items, '');
                return;
            }
            const content = String(m.content || '')
                .replace(/<think>[\s\S]*?<\/think>/g, '')
                .trim();
            if (!content) return;
            const who = m.role === 'user' ? '用户' : 'AI 助手';
            const time = m.time ? ` · ${new Date(m.time).toLocaleString()}` : '';
            lines.push(`## ${who}${time}`, '', content, '');
        });
        return lines.join('\n');
    }

    /**
     * 重新生成准备：找到最后一条用户消息，丢弃其后的所有回复
     * @returns {string} 最后一条用户消息内容；无则返回空串
     */
    function prepareRegenerate() {
        // V3.7.15：快捷命令回执不是用户真实提问，不能作为重新生成目标
        const lastUserIdx = messages.value.findLastIndex(
            (m) => m.role === 'user' && !m.isQuickCommand,
        );
        if (lastUserIdx < 0) return '';
        const content = String(messages.value[lastUserIdx].content || '');
        messages.value.splice(lastUserIdx + 1);
        schedulePersist();
        return content;
    }

    /**
     * 编辑指定用户消息并截断其后消息，供上层立即重发
     * @returns {string} 归一化后的新内容；不合法时返回空串
     */
    function editAndPrepareResend(userMsgIndex: number, newContent: string) {
        const text = String(newContent || '').trim();
        const target = messages.value[userMsgIndex];
        if (!text || !target || target.role !== 'user' || target.isQuickCommand) return '';
        target.content = text;
        target.time = Date.now();
        messages.value.splice(userMsgIndex + 1);

        const firstRealUserIdx = messages.value.findIndex((m) => m.role === 'user' && !m.isQuickCommand);
        const current = activeSession();
        if (current && userMsgIndex === firstRealUserIdx) {
            current.title = text.slice(0, AUTO_TITLE_LEN) || DEFAULT_SESSION_TITLE;
        }
        touchActive();
        schedulePersist();
        return text;
    }

    /**
     * 从指定消息（报错/助手/用户）回溯到最近一条真实用户提问并截断后续消息，供一键重试
     * @returns {string} 找到的用户消息内容；无则返回空串
     */
    function prepareRetryFromMessage(msgIndex: number) {
        const maxIdx = Math.min(msgIndex, messages.value.length - 1);
        for (let i = maxIdx; i >= 0; i--) {
            const m = messages.value[i];
            if (m?.role === 'user' && !m.isQuickCommand && String(m.content || '').trim()) {
                const content = String(m.content || '');
                messages.value.splice(i + 1);
                touchActive();
                schedulePersist();
                return content;
            }
        }
        return '';
    }

    return {
        messages,
        sessions,
        activeSessionId,
        initFromStorage,
        createSession,
        switchSession,
        renameSession,
        deleteSession,
        pushUser,
        pushAssistant,
        clearAll,
        updateWelcomeIfNeeded,
        rebuildWelcomes,
        isTemplateWelcome,
        buildEconomyContext,
        pruneHistoryIfNeeded,
        prepareRegenerate,
        editAndPrepareResend,
        prepareRetryFromMessage,
        userTurnsCount,
        exportAsMarkdown,
        /** 供组件在流式结束边界（完成/出错/停止）显式通知持久化 */
        schedulePersist,
    };
}
