import type { Ref } from 'vue';
import type { useMessage } from '@common/shell/useMessage';
import { triggerBrowserDownload } from '@common/utils/browserDownload';

export interface ChatSessionActionsDeps {
	session: any;
	mapContextApi: any;
	messageListRef: Ref<any>;
	firstMessageLocationInjected: Ref<boolean>;
	clearConfirmArmed: Ref<boolean>;
	showSessions: Ref<boolean>;
	message: ReturnType<typeof useMessage>;
	t: (key: string, params?: Record<string, any>) => string;
	buildWelcome: () => any;
	abortActiveRequest: (silent?: boolean) => void;
}

export function useChatSessionActions(deps: ChatSessionActionsDeps) {
	let clearConfirmTimer: ReturnType<typeof setTimeout> | null = null;
	let deleteConfirmId = '';
	let deleteConfirmTimer: ReturnType<typeof setTimeout> | null = null;

	const disposeTimers = () => {
		if (clearConfirmTimer) {
			clearTimeout(clearConfirmTimer);
			clearConfirmTimer = null;
		}
		if (deleteConfirmTimer) {
			clearTimeout(deleteConfirmTimer);
			deleteConfirmTimer = null;
		}
	};

	const createNewSession = () => {
		deps.abortActiveRequest(true);
		deps.firstMessageLocationInjected.value = false;
		deps.session.createSession(deps.buildWelcome);
		deps.mapContextApi.resetMapContextSession();
		deps.showSessions.value = false;
	};

	const switchSession = (id: string) => {
		if (id === deps.session.activeSessionId.value) {
			deps.showSessions.value = false;
			return;
		}
		deps.abortActiveRequest(true);
		deps.firstMessageLocationInjected.value = false;
		deps.session.switchSession(id);
		deps.mapContextApi.resetMapContextSession();
		deps.showSessions.value = false;
		deps.messageListRef.value?.scrollToLatest?.(false);
	};

	const renameSession = (payload: { id: string; title: string }) => {
		if (!payload?.id || !payload?.title) return;
		deps.session.renameSession(payload.id, payload.title);
	};

	const deleteSession = (item: any) => {
		if (!item?.id) return;
		const id = String(item.id);
		if (deleteConfirmId !== id) {
			deleteConfirmId = id;
			deps.message.warning(deps.t('chat.deleteSessionConfirm', { title: item.title || '' }), { duration: 3000 });
			if (deleteConfirmTimer) clearTimeout(deleteConfirmTimer);
			deleteConfirmTimer = setTimeout(() => {
				deleteConfirmId = '';
				deleteConfirmTimer = null;
			}, 3000);
			return;
		}
		if (deleteConfirmTimer) {
			clearTimeout(deleteConfirmTimer);
			deleteConfirmTimer = null;
		}
		deleteConfirmId = '';
		if (id === deps.session.activeSessionId.value) {
			deps.abortActiveRequest(true);
			deps.firstMessageLocationInjected.value = false;
			deps.mapContextApi.resetMapContextSession();
		}
		deps.session.deleteSession(id, deps.buildWelcome);
	};

	/** 清除历史（单击弹出 warning 提示，3s 内再次点击确认删除） */
	const clearHistory = () => {
		if (!deps.clearConfirmArmed.value) {
			deps.clearConfirmArmed.value = true;
			deps.message.warning(deps.t('chat.clearConfirmHint'), { duration: 3000 });
			if (clearConfirmTimer) clearTimeout(clearConfirmTimer);
			clearConfirmTimer = setTimeout(() => {
				deps.clearConfirmArmed.value = false;
				clearConfirmTimer = null;
			}, 3000);
			return;
		}

		if (clearConfirmTimer) {
			clearTimeout(clearConfirmTimer);
			clearConfirmTimer = null;
		}
		deps.clearConfirmArmed.value = false;
		deps.abortActiveRequest(true);
		deps.firstMessageLocationInjected.value = false;
		deps.session.clearAll(deps.buildWelcome);
		deps.mapContextApi.resetMapContextSession();
		deps.message.success(deps.t('chat.historyCleared'));
	};

	const exportConversation = () => {
		const md = deps.session.exportAsMarkdown();
		if (!md || deps.session.messages.value.length <= 1) {
			deps.message.warning(deps.t('chat.exportEmpty'));
			return;
		}
		const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
		const fileName = deps.t('chat.exportFilename', { date: new Date().toISOString().slice(0, 10) });
		triggerBrowserDownload(blob, fileName);
		deps.message.success(deps.t('chat.exported'));
	};

	return {
		createNewSession,
		switchSession,
		renameSession,
		deleteSession,
		clearHistory,
		exportConversation,
		disposeTimers,
	};
}
