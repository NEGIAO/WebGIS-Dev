import type { Ref } from 'vue';
import type { useMessage } from '@common/shell/useMessage';
import { detectGISIntent, getToolDisplayName } from '@common/chat/composables/chatIntentFallback';
import { AgentExecutor } from '@common/chat/agent/AgentExecutor';
import { buildSystemPromptWithTools } from '@common/chat/constants/agentToolsSchema';
import { selectToolsForMessage } from '@common/chat/constants/agentToolRouter';
import { resolveTileBasemapArg } from '@common/chat/constants/tileIntentPresets';
import { TILE_PROXY_BASE_URL } from '@/config/publicRuntime';
import type { BasemapQuickCommand } from '@common/chat/constants/basemapQuickCommands';
import {
	buildFirstMessageLocationText,
	createRafStreamFlusher,
	forceDownloadModeForExport,
	formatMapContextBadge,
	stableToolSignature,
	summarizeToolArgs,
} from './chatStreamHelpers';

/** 仅这些会移动相机/切换视图或底图的工具需要等待动画空闲与 URL 同步；其余只读/样式/图层工具零等待直取快照 */
const CAMERA_OR_VIEW_TOOLS = new Set([
	'search_and_zoom',
	'switch_basemap',
	'set_map_view',
	'set_view_center',
	'set_camera_orientation',
	'zoom_to_extent',
	'zoom_to_layer',
]);

function needsSettledMapContext(toolCalls: Array<{ name?: string }>): boolean {
	return toolCalls.some((tc) => CAMERA_OR_VIEW_TOOLS.has(String(tc?.name || '')));
}

export interface ChatOrchestratorDeps {
	isLoading: Ref<boolean>;
	inputMessage: Ref<string>;
	mapContextBadge: Ref<string>;
	messageListRef: Ref<any>;
	firstMessageLocationInjected: Ref<boolean>;
	session: any;
	config: any;
	agentExecutor: Ref<any>;
	mapContextApi: any;
	message: ReturnType<typeof useMessage>;
	t: (key: string, params?: Record<string, any>) => string;
	buildWelcome: () => any;
	getAbortController: () => AbortController | null;
	setAbortController: (controller: AbortController | null) => void;
}

export function useChatOrchestrator(deps: ChatOrchestratorDeps) {
	let requestSeq = 0;
	const rafFlusher = createRafStreamFlusher();

	const refreshMapContextBadge = () => {
		try {
			const snap = deps.mapContextApi?.captureMapContext?.();
			deps.mapContextBadge.value = formatMapContextBadge(snap);
		} catch {
			deps.mapContextBadge.value = '';
		}
	};

	const buildFirstMessageLocationContext = async () => {
		if (deps.firstMessageLocationInjected.value) return '';
		const contextText = buildFirstMessageLocationText(
			deps.t('chat.unknown'),
			deps.t('chat.addressPending'),
		);
		deps.firstMessageLocationInjected.value = true;
		return contextText;
	};

	const finalizeMessageMeta = (msg: any, round: any, startedAt: number, thinkingStartedAt: number) => {
		if (!msg) return;
		const now = Date.now();
		if (thinkingStartedAt > 0 && !msg.thinkingMs) {
			msg.thinkingMs = Math.max(0, now - thinkingStartedAt);
		}
		if (!msg.ttftMs && Number.isFinite(Number(round?.ttftMs)) && Number(round.ttftMs) > 0) {
			msg.ttftMs = Number(round.ttftMs);
		}
		msg.elapsedMs = Math.max(0, now - startedAt);
		if (round?.usedModel) msg.model = round.usedModel;
		if (round?.usage) msg.usage = round.usage;
		if (round?.streamFallback) msg.streamFallback = round.streamFallback;
		delete msg.streamingState;
	};

	const createStreamBindings = (
		msg: any,
		seq: number,
		getThinkingStart: () => number,
		setThinkingStart: (ts: number) => void,
	) => {
		let latestDelta: string | null = null;
		let latestReasoning: string | null = null;

		const apply = () => {
			if (seq !== requestSeq || !msg) return;
			if (latestReasoning !== null) {
				msg.reasoning = latestReasoning;
				latestReasoning = null;
			}
			if (latestDelta !== null) {
				msg.content = latestDelta;
				latestDelta = null;
			}
			// 仅当用户在底部附近时自动跟随，绝不抢占上翻阅读
			deps.messageListRef.value?.scrollToBottom(false);
		};

		return {
			onMeta: (meta: { model?: string }) => {
				if (seq !== requestSeq || !msg) return;
				if (meta?.model) msg.model = meta.model;
				if (msg.streamingState === 'connecting') msg.streamingState = 'answering';
			},
			onReasoning: (accumulated: string) => {
				if (seq !== requestSeq || !msg) return;
				const now = Date.now();
				if (!msg.ttftMs && Number.isFinite(Number(msg.startedAt)) && Number(msg.startedAt) > 0) {
					msg.ttftMs = Math.max(1, now - Number(msg.startedAt));
				}
				if (getThinkingStart() === 0) {
					setThinkingStart(now);
					msg.thinkingStartedAt = now;
				}
				msg.streamingState = 'thinking';
				latestReasoning = accumulated;
				rafFlusher.schedule(apply);
			},
			onDelta: (accumulated: string) => {
				if (seq !== requestSeq || !msg) return;
				const now = Date.now();
				if (!msg.ttftMs && Number.isFinite(Number(msg.startedAt)) && Number(msg.startedAt) > 0) {
					msg.ttftMs = Math.max(1, now - Number(msg.startedAt));
				}
				if (getThinkingStart() > 0 && !msg.thinkingMs) {
					msg.thinkingMs = Math.max(0, now - getThinkingStart());
				}
				msg.streamingState = 'answering';
				latestDelta = accumulated;
				rafFlusher.schedule(apply);
			},
			flush: () => rafFlusher.flushNow(),
		};
	};

	const abortActiveRequest = (silent = false) => {
		const activeAbort = deps.getAbortController();
		if (!deps.isLoading.value && !activeAbort) return;
		requestSeq += 1;
		rafFlusher.cancel();
		activeAbort?.abort();
		deps.setAbortController(null);
		deps.isLoading.value = false;

		const list = deps.session.messages.value;
		const last = list[list.length - 1];
		if (last?.role === 'assistant') {
			if (!last.isToolStatus) {
				delete last.streamingState;
				if (!String(last.content || '').trim() && !String(last.reasoning || '').trim()) {
					last.content = deps.t('chat.stopped');
				}
			}
			if (Array.isArray(last.toolCalls)) {
				last.toolCalls.forEach((tc: any) => {
					if (tc?.status === 'executing') {
						tc.status = 'error';
						tc.message = tc.message || deps.t('chat.stopped');
					}
				});
			}
		}
		deps.session.schedulePersist();
		if (!silent) deps.message.info(deps.t('chat.stopGenerate'));
	};

	const stopGeneration = () => {
		if (!deps.isLoading.value) return;
		abortActiveRequest(false);
	};

    const executeToolsAndUpdateUI = async (toolCalls: any[], assistantMsg: any, seq: number, signal?: AbortSignal) => {
		const list = deps.session.messages.value;
		const statusStartedAt = Date.now();
		const statusMsg: any = {
			role: 'assistant',
			content: '',
			time: statusStartedAt,
			isToolStatus: true,
			toolCalls: toolCalls.map((tc) => ({
				name: tc.name,
				label: getToolDisplayName(tc.name, tc.arguments),
				argsSummary: summarizeToolArgs(tc.arguments),
				status: 'executing',
			})),
		};
		list.push(statusMsg);
		// 取入列后的响应式代理，保证流式阶段进度与完成态写入能触发 Vue 3 重渲染
		const reactiveStatusMsg = list[list.length - 1] ?? statusMsg;

		deps.messageListRef.value?.scrollToBottom(false);
		const toolResults = await deps.agentExecutor.value.executeToolCalls(toolCalls, {
			signal,
			onToolProgress: (idx: number, _name: string, progressMsg: string) => {
				if (seq !== requestSeq || !Array.isArray(reactiveStatusMsg.toolCalls)) return;
				const target = reactiveStatusMsg.toolCalls[idx];
				if (target && target.status === 'executing') {
					target.message = progressMsg;
				}
			},
		});
		if (seq !== requestSeq || !list.includes(reactiveStatusMsg)) {
			if (Array.isArray(reactiveStatusMsg.toolCalls)) {
				reactiveStatusMsg.toolCalls.forEach((tc: any) => {
					if (tc?.status === 'executing') {
						tc.status = 'error';
						tc.message = tc.message || deps.t('chat.stopped');
					}
				});
			}
			return { toolResultSummary: '', userResultSummary: '', resultingMapContext: null };
		}
		const totalDurationMs = Math.max(0, Date.now() - statusStartedAt);
		const perToolFallback = toolCalls.length ? Math.round(totalDurationMs / toolCalls.length) : 0;

		reactiveStatusMsg.durationMs = totalDurationMs;
		reactiveStatusMsg.toolCalls = toolCalls.map((tc, idx) => {
			const result = toolResults[idx];
			return {
				name: tc.name,
				label: getToolDisplayName(tc.name, tc.arguments),
				argsSummary: summarizeToolArgs(tc.arguments),
				durationMs: Number(result?.durationMs) || perToolFallback,
				status: result?.result?.success ? 'success' : 'error',
				message: result?.result?.message || '',
			};
		});

		const assistantIdx = assistantMsg ? list.indexOf(assistantMsg) : -1;
		if (assistantIdx !== -1) {
			if (!assistantMsg.content && !assistantMsg.reasoning) {
				list.splice(assistantIdx, 1);
			} else {
				delete assistantMsg.streamingState;
			}
		}

		deps.messageListRef.value?.scrollToBottom(false);
		const toolResultSummary = AgentExecutor.buildResultSummary(toolResults);
		const userResultSummary = AgentExecutor.buildUserResultSummary(toolResults);

		toolResults.forEach((tr: any, idx: number) => {
			const toolCall = toolCalls[idx];
			const command = toolCall?.name || tr?.name;
			if (tr?.result?.success && command) {
				deps.mapContextApi.recordMapAction({
					action: command,
					view: tr.result.view || toolCall?.arguments?.view || null,
					command,
					params: toolCall?.arguments || {},
				});
			}
		});

		const resultingMapContext = needsSettledMapContext(toolCalls)
			? await deps.mapContextApi.buildSettledMapContext()
			: deps.mapContextApi.buildMapContext();
		deps.mapContextBadge.value = formatMapContextBadge(resultingMapContext);
		return { toolResultSummary, userResultSummary, resultingMapContext };
	};

	const dispatchSend = async (rawText: string, { skipUserPush = false } = {}) => {
		const userMsg = String(rawText || '').trim();
		if (!userMsg || deps.isLoading.value) return;
		if (!deps.config.isDefaultAIMode && !deps.config.isPersonalMode && (!deps.config.serviceReady || deps.config.quotaExhausted)) {
			const quotaMsg = deps.t('chat.quotaToolUnavailable');
			deps.config.statusHint = quotaMsg;
			const idx = deps.session.pushAssistant(quotaMsg);
			deps.session.messages.value[idx].isError = true;
			deps.session.schedulePersist();
			return;
		}

		if (deps.session.pruneHistoryIfNeeded(deps.buildWelcome)) {
			deps.config.statusHint = deps.t('chat.historyTrimmed');
		}

		let requestHistory = deps.session.buildEconomyContext();
		if (skipUserPush) {
			const lastCtx = requestHistory[requestHistory.length - 1];
			if (lastCtx?.role === 'user') requestHistory = requestHistory.slice(0, -1);
		}

		// 同步置位 isLoading，防止 buildFirstMessageLocationContext() 的 await 窗口内双发
		deps.isLoading.value = true;
		let locationContextText: string;
		try {
			locationContextText = await buildFirstMessageLocationContext();
		} catch {
			locationContextText = '';
		}
		const mapContext = deps.mapContextApi.buildMapContext();
		deps.mapContextBadge.value = formatMapContextBadge(mapContext);

		if (!skipUserPush) deps.session.pushUser(userMsg);
		deps.messageListRef.value?.scrollToLatest?.(false);

		const seq = ++requestSeq;
		const abort = new AbortController();
		deps.setAbortController(abort);
		const firstStartedAt = Date.now();
		let firstThinkingStart = 0;
		const assistantMsgIndex = deps.session.pushAssistant('');
		const list = deps.session.messages.value;
		const assistantMsg = list[assistantMsgIndex];
		assistantMsg.reasoning = '';
		assistantMsg.streamingState = 'connecting';
		assistantMsg.startedAt = firstStartedAt;

		let totalCallCost = 0;
		deps.config.lastCallCost = 0;

		try {
			const activeTools = selectToolsForMessage(userMsg, requestHistory.slice(-4));
			const systemPrompt = buildSystemPromptWithTools(
				new Set(activeTools.map((t: any) => t.function.name)),
			);

			const firstBindings = createStreamBindings(
				list[assistantMsgIndex],
				seq,
				() => firstThinkingStart,
				(ts) => { firstThinkingStart = ts; },
			);

			const firstRound = await deps.config.callLLM({
				message: userMsg,
				history: requestHistory,
				locationContext: locationContextText,
				mapContext,
				systemPrompt,
				tools: activeTools,
				onDelta: firstBindings.onDelta,
				onReasoning: firstBindings.onReasoning,
				onMeta: firstBindings.onMeta,
				signal: abort.signal,
			});
			firstBindings.flush();
			if (seq !== requestSeq) return;

			if (firstRound.cost && !deps.config.isDefaultAIMode) {
				deps.config.lastCallCost = firstRound.cost;
				totalCallCost += firstRound.cost;
			}
			if (firstRound.usedModel) deps.config.modelName = firstRound.usedModel;

			const reply = firstRound.reply;
			let finalToolCalls = AgentExecutor.extractToolCalls(firstRound.rawData);
			let isIntentFallback = false;

			if ((!finalToolCalls || finalToolCalls.length === 0) && deps.agentExecutor.value) {
				const intentToolCall = detectGISIntent(userMsg);
				if (intentToolCall) {
					finalToolCalls = [intentToolCall];
					isIntentFallback = true;
				}
			}

			finalToolCalls = forceDownloadModeForExport(finalToolCalls, userMsg);

			if (finalToolCalls && finalToolCalls.length > 0 && deps.agentExecutor.value) {
				const cleanReply = AgentExecutor.stripToolCallBlocks(reply);
				if (!isIntentFallback) {
					list[assistantMsgIndex].content = cleanReply;
				}
				finalizeMessageMeta(list[assistantMsgIndex], firstRound, firstStartedAt, firstThinkingStart);

				const { toolResultSummary, userResultSummary, resultingMapContext } = await executeToolsAndUpdateUI(
					finalToolCalls,
					assistantMsg,
					seq,
					abort.signal,
				);
				if (seq !== requestSeq) return;

				const toolResult = deps.t('chat.toolResult');
				const toolHandoffForLLM = `我已调用工具：${finalToolCalls.map((tc: any) => tc.name).join('、')}。工具结果见下一条消息。`;
				const toolRoundHistory = [
					...requestHistory,
					{ role: 'user', content: userMsg },
					{
						role: 'assistant',
						content: cleanReply ? `${cleanReply}\n\n${toolHandoffForLLM}` : toolHandoffForLLM,
					},
					{
						role: 'user',
						content: `${toolResult}\n${toolResultSummary}\n\n原始任务：${userMsg}\n请逐项核对原始任务：若仍有步骤未执行，下一步只输出下一个 tool_call 块；若全部完成，输出包含具体结果（地名、地址、图层详情等）的最终答复，并说明该任务是否改变了地图状态。不要输出执行状态占位语。`,
					},
				];

				const MAX_TOOL_ROUNDS = 10;
				let pendingCalls: any[] = finalToolCalls;
				let pendingHistory: any[] = toolRoundHistory;
				let pendingMapContext = resultingMapContext;
				let lastUserResultSummary = userResultSummary;
				let roundNo = 1;
				let previousSignature = stableToolSignature(finalToolCalls, String(mapContext?.view || ''));

				while (pendingCalls.length > 0 && roundNo <= MAX_TOOL_ROUNDS) {
					const roundStartedAt = Date.now();
					let roundThinkingStart = 0;
					const finalIdx = deps.session.pushAssistant('');
					list[finalIdx].reasoning = '';
					list[finalIdx].streamingState = 'connecting';
					list[finalIdx].startedAt = roundStartedAt;

					const roundBindings = createStreamBindings(
						list[finalIdx],
						seq,
						() => roundThinkingStart,
						(ts) => { roundThinkingStart = ts; },
					);

					let nextRound: any;
					try {
						nextRound = await deps.config.callLLM({
							message: `原始任务：${userMsg}\n当前工具结果已在历史中。若仍有未完成步骤，下一步只输出下一个 tool_call 块；若全部完成，输出包含具体结果的最终答复，并说明是否改变了地图状态。不要输出执行状态占位语。`,
							history: pendingHistory.slice(-10),
							locationContext: locationContextText,
							mapContext: pendingMapContext,
							systemPrompt,
							tools: activeTools,
							onDelta: roundBindings.onDelta,
							onReasoning: roundBindings.onReasoning,
							onMeta: roundBindings.onMeta,
							signal: abort.signal,
						});
						roundBindings.flush();
					} catch (roundErr: any) {
						roundBindings.flush();
						if (seq !== requestSeq) return;
						delete list[finalIdx]?.streamingState;
						if (roundErr?.isQuotaExceeded) {
							const quotaMsg = deps.t('chat.quotaToolUnavailable');
							deps.config.statusHint = quotaMsg;
							list[finalIdx].content = quotaMsg;
							list[finalIdx].isError = true;
							await deps.config.reloadAgentConfig(false);
						} else if (!list[finalIdx]?.content) {
							list[finalIdx].content = `${deps.t('chat.opDone')}：\n${lastUserResultSummary}`;
						}
						break;
					}
					if (seq !== requestSeq) return;

					if (nextRound.cost && !deps.config.isDefaultAIMode) totalCallCost += nextRound.cost;
					if (nextRound.usedModel) deps.config.modelName = nextRound.usedModel;

					const nextCalls = forceDownloadModeForExport(
						AgentExecutor.extractToolCalls(nextRound.rawData) || [],
						userMsg,
					) || [];
					const nextText = AgentExecutor.stripToolCallBlocks(nextRound.reply || '');

					if (nextCalls.length === 0) {
						if (nextText) {
							list[finalIdx].content = nextText;
						} else {
							list[finalIdx].content = `${deps.t('chat.opDone')}：\n${lastUserResultSummary}`;
						}
						finalizeMessageMeta(list[finalIdx], nextRound, roundStartedAt, roundThinkingStart);
						pendingCalls = [];
						break;
					}

					if (nextText) list[finalIdx].content = nextText;
					finalizeMessageMeta(list[finalIdx], nextRound, roundStartedAt, roundThinkingStart);

					const signature = stableToolSignature(nextCalls, String(pendingMapContext?.view || ''));
					if (signature === previousSignature) {
						console.warn('[Chat] 检测到重复的工具调用，终止多轮编排');
						list[finalIdx].content = '检测到重复的工具调用，已中止以避免死循环。已执行结果见上方卡片；如需继续，请补充信息后再试。';
						break;
					}
					previousSignature = signature;

					if (roundNo >= MAX_TOOL_ROUNDS) {
						list[finalIdx].content =
							`已达单次对话最多 ${MAX_TOOL_ROUNDS} 步工具调用，任务可能尚未完成。已执行结果见上方卡片；如需继续，请再发一条指令。`;
						break;
					}
					roundNo++;

					const executed = await executeToolsAndUpdateUI(nextCalls, list[finalIdx], seq, abort.signal);
					if (seq !== requestSeq) return;
					lastUserResultSummary = executed.userResultSummary;

					const toolResultLabel = deps.t('chat.toolResult');
					const nextToolHandoff = `我已调用工具：${nextCalls.map((tc: any) => tc.name).join('、')}。工具结果见下一条消息。`;
					pendingHistory = [
						...pendingHistory,
						{
							role: 'assistant',
							content: nextText ? `${nextText}\n\n${nextToolHandoff}` : nextToolHandoff,
						},
						{
							role: 'user',
							content: `${toolResultLabel}\n${executed.toolResultSummary}\n\n原始任务：${userMsg}\n逐项核对原始任务：若仍有步骤未执行，下一步只输出下一个 tool_call 块；若全部完成，输出包含具体结果的最终答复，并说明是否改变了地图状态。不要输出执行状态占位语。`,
						},
					];
					pendingMapContext = executed.resultingMapContext;
					pendingCalls = nextCalls;
				}
			} else {
				list[assistantMsgIndex].content = reply || deps.t('chat.emptyReply');
				finalizeMessageMeta(list[assistantMsgIndex], firstRound, firstStartedAt, firstThinkingStart);
			}

			if (seq !== requestSeq) return;
			if (!deps.config.isDefaultAIMode && !deps.config.isPersonalMode && deps.config.quotaExhausted) {
				deps.config.statusHint = deps.t('chat.quotaExhaustedHint');
			}

			if (!deps.config.isDefaultAIMode && !deps.config.isPersonalMode) {
				try {
					await deps.config.reloadAgentConfig(false);
					deps.config.lastCallCost = Math.max(0, Math.round(totalCallCost));
				} catch {
					// 回复已完成，后台配置刷新失败不得覆盖已成功答复
				}
			}
		} catch (error: any) {
			rafFlusher.flushNow();
			if (seq !== requestSeq) return;
			const targetMsg = list.includes(assistantMsg)
				? assistantMsg
				: list[deps.session.pushAssistant('')];
			delete targetMsg.streamingState;
			if (error?.isQuotaExceeded) {
				const quotaMsg = deps.t('chat.quotaToolUnavailable');
				targetMsg.content = quotaMsg;
				deps.config.statusHint = quotaMsg;
				try {
					await deps.config.reloadAgentConfig(false);
				} catch {
					/* ignore */
				}
			} else {
				targetMsg.content = deps.t('chat.requestFailed', { error: error.message });
			}
			targetMsg.isError = true;
			targetMsg.errorMode = deps.config.isDefaultAIMode
				? 'default-ai'
				: deps.config.isPersonalMode
					? 'personal'
					: 'proxy';
		} finally {
			if (seq === requestSeq) {
				deps.setAbortController(null);
				deps.isLoading.value = false;
				deps.messageListRef.value?.scrollToBottom(false);
				deps.session.schedulePersist();
			}
		}
	};

	const sendMessage = () => {
		const text = deps.inputMessage.value;
		if (!String(text || '').trim()) return;
		deps.inputMessage.value = '';
		void dispatchSend(text);
	};

	const handleSuggest = (text: string) => {
		if (deps.isLoading.value) return;
		void dispatchSend(text);
	};

	const handleQuickCommand = async (cmd: BasemapQuickCommand) => {
		if (deps.isLoading.value || !cmd) return;

		const resolved = resolveTileBasemapArg(cmd.intent, TILE_PROXY_BASE_URL);
		if (resolved.error) {
			deps.message.warning(`${deps.t('chat.quickCommandFailed')}：${resolved.error}`);
			return;
		}
		if (!deps.agentExecutor.value) {
			deps.message.warning(deps.t('chat.quickCommandFailed'));
			return;
		}

		const label = deps.t(cmd.labelKey);
		deps.session.pushUser(label, { isQuickCommand: true });

		const seq = ++requestSeq;
		deps.isLoading.value = true;
		const assistantIdx = deps.session.pushAssistant('');
		const assistantMsg = deps.session.messages.value[assistantIdx];
		try {
			const { userResultSummary } = await executeToolsAndUpdateUI(
				[{ name: 'switch_basemap', arguments: { intent: cmd.intent } }],
				assistantMsg,
				seq,
			);
			if (seq !== requestSeq) return;
			const messages = deps.session.messages.value;
			let statusMsg: any = null;
			for (let i = messages.length - 1; i >= 0; i--) {
				if (messages[i]?.role === 'assistant' && messages[i]?.isToolStatus) {
					statusMsg = messages[i];
					break;
				}
			}
			if (statusMsg?.toolCalls?.[0]?.status === 'success') {
				deps.message.success(`${deps.t('chat.quickCommandDone')}：${label}`);
			} else {
				deps.message.warning(`${deps.t('chat.quickCommandFailed')}：${userResultSummary}`);
			}
		} catch (err) {
			if (seq !== requestSeq) return;
			deps.message.warning(`${deps.t('chat.quickCommandFailed')}：${(err as Error)?.message || ''}`);
		} finally {
			if (seq === requestSeq) {
				deps.isLoading.value = false;
				deps.session.schedulePersist();
				deps.messageListRef.value?.scrollToBottom(false);
			}
		}
	};

	const handleRegenerate = () => {
		if (deps.isLoading.value) return;
		const lastUser = deps.session.prepareRegenerate();
		if (!lastUser) {
			deps.message.warning(deps.t('chat.noRegenerate'));
			return;
		}
		void dispatchSend(lastUser, { skipUserPush: true });
	};

	const handleEditResend = (payload: { index: number; content: string }) => {
		if (deps.isLoading.value || !payload) return;
		const text = deps.session.editAndPrepareResend(payload.index, payload.content);
		if (!text) return;
		void dispatchSend(text, { skipUserPush: true });
	};

	const handleRetry = (msgIndex: number) => {
		if (deps.isLoading.value) return;
		const text = deps.session.prepareRetryFromMessage(msgIndex);
		if (!text) {
			deps.message.warning(deps.t('chat.noRegenerate'));
			return;
		}
		void dispatchSend(text, { skipUserPush: true });
	};

	const handleSwitchAndRetry = async (msgIndex: number) => {
		if (deps.isLoading.value) return;
		const text = deps.session.prepareRetryFromMessage(msgIndex);
		if (!text) {
			deps.message.warning(deps.t('chat.noRegenerate'));
			return;
		}
		if (typeof deps.config.switchRoutingMode === 'function') {
			const switched = await deps.config.switchRoutingMode('proxy');
			if (!switched) return;
		}
		void dispatchSend(text, { skipUserPush: true });
	};

	const dispose = () => {
		deps.getAbortController()?.abort();
		deps.setAbortController(null);
		rafFlusher.cancel();
	};

	return {
		refreshMapContextBadge,
		abortActiveRequest,
		stopGeneration,
		dispatchSend,
		sendMessage,
		handleSuggest,
		handleQuickCommand,
		handleRegenerate,
		handleEditResend,
		handleRetry,
		handleSwitchAndRetry,
		dispose,
	};
}
