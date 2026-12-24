/**
 * Chat Store — 聊天与工具执行器状态管理
 *
 * 管理：
 * - GISCommander 与 AgentExecutor 实例的生命周期
 * - 待发送预置提问队列与侧栏展开信号
 *
 * @module useChatStore
 */

import { ref, shallowRef } from 'vue';
import { defineStore } from 'pinia';
import type { AgentExecutor } from '@common/chat/agent/AgentExecutor';

// ============================================================
//  Store 定义
// ============================================================

export const useChatStore = defineStore('chat', () => {
    // ========== 状态 ==========

    /** AgentExecutor 实例（由 ChatPanelContent 初始化后注入） */
    const executor = shallowRef<AgentExecutor | null>(null);

    /** GISCommander 是否已就绪 */
    const isCommanderReady = ref(false);

    /** 最近一次工具调用的错误信息 */
    const lastError = ref<string>('');

    /**
     * 待发送的预置提问。
     *
     * 供罗盘宫位面板等「非聊天域」入口发起一次带上下文的提问：
     * 写入后由 ChatPanelContent 消费并走正常对话链路；面板未挂载时消息保留
     * 至就绪后自动消费（不会丢失）。
     */
    const pendingPrompt = ref<string>('');

    /** 「展开聊天侧栏」请求计数。每次 +1，由 useHomePanels 监听后切到 chat 页签 */
    const openChatSignal = ref<number>(0);

    // ========== 方法 ==========

    /**
     * 请求 AI 回答一个预置问题（写入待发送队列，不直接发请求）
     * @param text 提问文本；空白字符串会被忽略
     */
    function requestPrompt(text: string) {
        const normalized = String(text || '').trim();
        if (!normalized) return;
        pendingPrompt.value = normalized;
    }

    /**
     * 取出并清空待发送提问
     * @returns 待发送文本；无待发送内容时返回空串
     */
    function consumePrompt(): string {
        const text = pendingPrompt.value;
        pendingPrompt.value = '';
        return text;
    }

    /** 请求展开侧栏并切到聊天页签（真正的展开动作由 useHomePanels 执行） */
    function requestOpenChat() {
        openChatSignal.value += 1;
    }

    /**
     * 注入 AgentExecutor 实例
     * 由 ChatPanelContent 在初始化 GISCommander 和 AgentExecutor 后调用
     *
     * @param exec - AgentExecutor 实例
     */
    function setExecutor(exec: AgentExecutor) {
        executor.value = exec;
        isCommanderReady.value = true;
    }

    /** 清理已销毁的 AgentExecutor 引用（组件卸载时调用，避免 Pinia 留存僵尸实例） */
    function clearExecutor() {
        executor.value = null;
        isCommanderReady.value = false;
    }

    /**
     * 清除错误状态
     */
    function clearHistory() {
        lastError.value = '';
    }

    // ========== 返回 ==========

    return {
        // 状态
        executor,
        isCommanderReady,
        lastError,
        pendingPrompt,
        openChatSignal,
        // 方法
        setExecutor,
        clearExecutor,
        clearHistory,
        requestPrompt,
        consumePrompt,
        requestOpenChat,
    };
});
