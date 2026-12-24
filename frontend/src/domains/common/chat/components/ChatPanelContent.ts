/**
 * ChatPanelContent - AI 助手对话面板（编排容器）
 *
 * 职责：
 *   - 多会话生命周期（新建 / 切换 / 重命名 / 删除，配合 ChatSessionDrawer）
 *   - RAF 合帧流式写入、阶段追踪（connecting/thinking/answering/tools）、耗时与 usage 落定
 *   - 多轮工具编排（含每工具耗时与参数摘要、去重护栏）
 *   - 编辑重发、错误一键重试、双击 toast 清空确认、实时地图上下文徽标
 */
import {
	computed,
	defineComponent,
	inject,
	onBeforeUnmount,
	onMounted,
	provide,
	ref,
	watch,
	type ExtractPropTypes,
	type SetupContext,
} from 'vue';
import { Bot as BotIcon, Download, History, Settings, SquarePen, Trash2, X } from '@lucide/vue';

import ChatConfigPanel from './ChatConfigPanel.vue';
import ChatServiceStatus from './ChatServiceStatus.vue';
import ChatMessageList from './ChatMessageList.vue';
import ChatInputBar from './ChatInputBar.vue';
import ChatSessionDrawer from './ChatSessionDrawer.vue';

import { useMessage } from '@common/shell/useMessage';
import { useLocale } from '@common/app/useLocale';
import { useMarkdownRenderer } from '@common/utils/useMarkdownRenderer';
import { triggerBrowserDownload } from '@common/utils/browserDownload';
import { createChatAgentConfig } from '@common/chat/composables/useChatAgentConfig';
import { useAgentMapContext } from '@common/chat/composables/useAgentMapContext';
import { createChatSession } from '@common/chat/composables/useChatSession';
import { detectGISIntent, getToolDisplayName } from '@common/chat/composables/chatIntentFallback';
import { createGISCommander } from '@common/command-bus/GISCommander';
import { AgentExecutor } from '@common/chat/agent/AgentExecutor';
import { createCompassAgentTool } from '@common/chat/agent/agentCompassTool';
import { useCompassStore } from '@/stores';
import { readUserPositionFromCache } from '@common/map-view/services/userPositionCache';
import { getGlobalUserLocationContext } from '@common/map-view/services/userLocationContext';
import { buildSystemPromptWithTools } from '@common/chat/constants/agentToolsSchema';
import { selectToolsForMessage } from '@common/chat/constants/agentToolRouter';
import { resolveTileBasemapArg } from '@common/chat/constants/tileIntentPresets';
import { TILE_PROXY_BASE_URL } from '@/config/publicRuntime';
import type { BasemapQuickCommand } from '@common/chat/constants/basemapQuickCommands';
import { useChatStore } from '@common/chat/stores/useChatStore';

type EmitsType = ['close-chat'];

function stableToolSignature(
	calls: Array<{ name?: string; arguments?: unknown }>,
	view = '',
): string {
	const canon = (value: any): string => {
		if (Array.isArray(value)) return `[${value.map(canon).join(',')}]`;
		if (value && typeof value === 'object') {
			return `{${Object.keys(value)
				.sort()
				.map((key) => `${key}:${canon(value[key])}`)
				.join(',')}}`;
		}
		return JSON.stringify(value ?? null);
	};
	return `${view}::${calls.map((call) => `${call?.name ?? ''}${canon(call?.arguments ?? {})}`).join('|')}`;
}

function forceDownloadModeForExport(calls: any[] | null, userMsg: string): any[] | null {
	if (!Array.isArray(calls) || calls.length === 0) return calls;
	const wantsFile = /(导出|下载|保存|存成|生成文件|\.geojson|geojson\s*文件)/i.test(userMsg);
	const wantsPlainText =
		/(看看|查看|显示|预览|文本|内容|坐标)/.test(userMsg) &&
		!/(下载|保存|文件|导出为|生成文件)/.test(userMsg);
	if (!wantsFile || wantsPlainText) return calls;

	return calls.map((call: any) =>
		call?.name === 'export_layer_geojson'
			? { ...call, arguments: { ...(call.arguments || {}), mode: 'download' } }
			: call,
	);
}

/** 生成简短的工具参数摘要（仅供折叠卡片展示） */
function summarizeToolArgs(args: unknown): string {
	if (!args || typeof args !== 'object') return '';
	const obj = args as Record<string, unknown>;
	const keys = ['query', 'presetId', 'layerId', 'city', 'address', 'view', 'zoom', 'radiusMeters', 'mode', 'visible', 'opacity'];
	const parts: string[] = [];
	for (const key of keys) {
		const val = obj[key];
		if (val === undefined || val === null || val === '') continue;
		const text = typeof val === 'string' ? val.slice(0, 32) : String(val);
		parts.push(`${key}=${text}`);
		if (parts.length >= 3) break;
	}
	return parts.join(', ');
}

/** 格式化精简的地图上下文徽标文案 */
function formatMapContextBadge(snapshot: any): string {
	if (!snapshot) return '';
	const viewLabel = snapshot.view === 'cesium' ? '3D' : '2D';
	const parts: string[] = [viewLabel];
	const center = snapshot.center;
	if (center && Number.isFinite(center.lng) && Number.isFinite(center.lat)) {
		const lngDir = center.lng >= 0 ? 'E' : 'W';
		const latDir = center.lat >= 0 ? 'N' : 'S';
		parts.push(`${Math.abs(center.lng).toFixed(2)}°${lngDir}, ${Math.abs(center.lat).toFixed(2)}°${latDir}`);
	}
	if (snapshot.view === 'cesium' && Number.isFinite(snapshot.cesium?.cameraHeight)) {
		const h = snapshot.cesium.cameraHeight;
		parts.push(h >= 1000 ? `${(h / 1000).toFixed(1)}km` : `${Math.round(h)}m`);
	} else if (Number.isFinite(snapshot.ol?.zoom)) {
		parts.push(`Z${Number(snapshot.ol.zoom).toFixed(1)}`);
	}
	return parts.join(' · ');
}

const propDefine = {
	activeTab: { type: String, default: 'chat' },
} as const;

export type ChatPanelContentProps = ExtractPropTypes<typeof propDefine>;

export default defineComponent({
	name: 'ChatPanelContent',
	components: {
		ChatConfigPanel,
		ChatServiceStatus,
		ChatMessageList,
		ChatInputBar,
		ChatSessionDrawer,
		BotIcon,
		Download,
		History,
		Settings,
		SquarePen,
		Trash2,
		X,
	},
	props: propDefine,
	emits: ['close-chat'],
	setup(props, ctx) {
		return new Instance(props, ctx);
	},
});

export class Instance {
	public emit!: SetupContext<EmitsType>['emit'];
	public inputMessage = ref('');
	public isLoading = ref(false);
	public showUserConfig = ref(false);
	public showSessions = ref(false);
	public clearConfirmArmed = ref(false);
	public mapContextBadge = ref('');
	public messageListRef = ref<any>(null);

	public session: any;
	public config: any;
	public gisCommander = ref<any>(null);
	public agentExecutor = ref<any>(null);

	public t!: (key: string, params?: Record<string, any>) => string;
	public loadLocaleMessages?: (force?: boolean) => Promise<void>;

	private message: ReturnType<typeof useMessage>;
	private chatStore: ReturnType<typeof useChatStore>;
	private ensureMarkdownLibs!: () => Promise<void>;
	private agentMapCommandBus: any;
	private mapContextApi: any;

	private firstMessageLocationInjected = ref(false);
	private typewriterTimer: ReturnType<typeof setInterval> | null = null;
	private clearConfirmTimer: ReturnType<typeof setTimeout> | null = null;
	private deleteConfirmId = '';
	private deleteConfirmTimer: ReturnType<typeof setTimeout> | null = null;
	private requestSeq = 0;
	private lastQuotaRefreshAt = 0;
	public activeAbortController: AbortController | null = null;

	/** RAF 合帧器：流式增量每帧最多写入一次 DOM 与滚动检查，避免高频吐字抖动 */
	private rafId: number | null = null;
	private pendingRafFlush: (() => void) | null = null;

	constructor(
		private props: ChatPanelContentProps,
		private ctx: SetupContext<EmitsType>,
	) {
		this.emit = this.ctx.emit;
		this.message = useMessage();
		const { t, language, loadLocaleMessages } = useLocale();
		this.t = t;
		this.loadLocaleMessages = loadLocaleMessages;
		this.chatStore = useChatStore();
		this.ensureMarkdownLibs = useMarkdownRenderer().ensureMarkdownLibs;
		this.agentMapCommandBus = inject('agentMapCommandBus', null);

		this.session = createChatSession();
		this.mapContextApi = useAgentMapContext();
		this.config = createChatAgentConfig({
			message: this.message,
			onModeChanged: () => this.session.updateWelcomeIfNeeded(this.buildWelcome),
		});

		provide('chatAgentConfig', this.config);
		this.session.initFromStorage(this.buildWelcome);

		watch(language, async () => {
			try {
				await this.loadLocaleMessages?.();
			} catch {
				/* 语言包加载失败时 t() 回退 */
			}
			this.session.rebuildWelcomes(this.buildWelcome);
		});

		this.init();
	}

	get activeTab() {
		return this.props.activeTab;
	}

	public inputPlaceholder = computed(() => {
		if (this.config.quotaExhausted) return this.t('chat.placeholderQuotaExhausted');
		if (this.config.isDefaultAIMode) return this.t('chat.placeholderDefault');
		if (this.config.isPersonalMode) return this.t('chat.placeholderDirect');
		if (!this.config.serviceReady) return this.t('chat.placeholderNotReady');
		return this.t('chat.placeholderGeneral');
	});

	public sendDisabled = computed(() => {
		if (this.isLoading.value) return true;
		if (this.config.isPersonalMode) return false;
		return !this.config.serviceReady || this.config.quotaExhausted;
	});

	public buildWelcome = () => {
		if (this.config.isDefaultAIMode) {
			return {
				role: 'assistant',
				isWelcome: true,
				content: this.t('chat.welcomeDefault', { model: this.config.modelName || this.config.directConfig.model }),
			};
		}
		if (this.config.isPersonalMode) {
			return {
				role: 'assistant',
				isWelcome: true,
				content: this.t('chat.welcomeDirect', { url: this.config.directConfig.base_url }),
			};
		}
		return {
			role: 'assistant',
			isWelcome: true,
			content: this.config.serviceReady ? this.t('chat.welcomeReady') : this.t('chat.welcomeNotReady'),
		};
	};

	private refreshMapContextBadge = () => {
		try {
			const snap = this.mapContextApi?.captureMapContext?.();
			this.mapContextBadge.value = formatMapContextBadge(snap);
		} catch {
			this.mapContextBadge.value = '';
		}
	};

	private cancelPendingRaf() {
		if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
			cancelAnimationFrame(this.rafId);
		}
		this.rafId = null;
		this.pendingRafFlush = null;
	}

	private scheduleRafFlush(flushFn: () => void) {
		this.pendingRafFlush = flushFn;
		if (this.rafId !== null) return;
		if (typeof requestAnimationFrame !== 'function') {
			this.pendingRafFlush = null;
			flushFn();
			return;
		}
		this.rafId = requestAnimationFrame(() => {
			this.rafId = null;
			const fn = this.pendingRafFlush;
			this.pendingRafFlush = null;
			fn?.();
		});
	}

	private flushRafNow() {
		if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
			cancelAnimationFrame(this.rafId);
		}
		this.rafId = null;
		const fn = this.pendingRafFlush;
		this.pendingRafFlush = null;
		fn?.();
	}

	private init() {
		const flushPendingPrompt = () => {
			if (this.isLoading.value) return;
			if (!this.config.isDefaultAIMode && !this.config.isPersonalMode && !this.config.serviceReady) return;
			if (!this.config.isDefaultAIMode && !this.config.isPersonalMode && this.config.quotaExhausted) return;
			const text = this.chatStore.consumePrompt();
			if (!text) return;
			void this.dispatchSend(text);
		};

		onMounted(async () => {
			this.mapContextApi.resetMapContextSession();
			this.refreshMapContextBadge();

			// Markdown 渲染库并行预加载，不阻塞配置就绪
			void this.ensureMarkdownLibs().catch(() => {});

			await this.config.loadDefaultAIConfig();
			await Promise.all([
				this.config.reloadAgentConfig(false),
				this.config.loadAvailableModels(false),
			]);
			this.session.updateWelcomeIfNeeded(this.buildWelcome);
			this.initGISCommander();
			flushPendingPrompt();
		});

		watch(() => this.chatStore.pendingPrompt, flushPendingPrompt);
		watch(this.isLoading, (loading) => {
			if (!loading) flushPendingPrompt();
		});
		watch(() => this.config.serviceReady, (ready) => {
			if (ready) flushPendingPrompt();
		});
		watch(() => this.config.quotaExhausted, (exhausted) => {
			if (!exhausted) flushPendingPrompt();
		});

		onBeforeUnmount(() => {
			if (this.clearConfirmTimer) {
				clearTimeout(this.clearConfirmTimer);
				this.clearConfirmTimer = null;
			}
			if (this.deleteConfirmTimer) {
				clearTimeout(this.deleteConfirmTimer);
				this.deleteConfirmTimer = null;
			}
			this.activeAbortController?.abort();
			this.activeAbortController = null;
			this.cancelPendingRaf();
			if (this.typewriterTimer) {
				clearInterval(this.typewriterTimer);
				this.typewriterTimer = null;
			}
			this.gisCommander.value?.dispose?.();
			this.chatStore.clearExecutor?.();
		});

		watch(
			() => this.agentMapCommandBus,
			(bus) => {
				if (bus && !this.gisCommander.value) this.initGISCommander();
			},
		);

		watch(
			() => this.props.activeTab,
			(tab) => {
				if (tab === 'chat') {
					this.refreshMapContextBadge();
					this.messageListRef.value?.scrollToLatest?.(false);
					if (!this.config.isDefaultAIMode && !this.config.isPersonalMode) {
						this.requestQuotaRefresh();
					}
				}
			},
		);
	}

	public initGISCommander = () => {
		if (!this.agentMapCommandBus) return;
		try {
			const compassTool = createCompassAgentTool({
				compassStore: useCompassStore(),
				getMapContext: this.mapContextApi.captureMapContext,
			});
			this.gisCommander.value = createGISCommander({
				commandBus: this.agentMapCommandBus,
				compassEnable: compassTool.enableCompass,
				getMapContext: this.mapContextApi.captureMapContext,
				getLayers: this.mapContextApi.listLayers,
				getMeasureResult: this.mapContextApi.getMeasureResult,
			});
			this.agentExecutor.value = new AgentExecutor({
				gisCommander: this.gisCommander.value,
				onToolStart: () => {},
				onToolComplete: () => {},
				onError: () => {},
			});
			this.chatStore.setExecutor(this.agentExecutor.value);
		} catch (err) {
			console.warn('[ChatPanelContent] GIS Commander 初始化失败:', err);
		}
	};

	private async buildFirstMessageLocationContext() {
		if (this.firstMessageLocationInjected.value) return '';

		const globalLocation = getGlobalUserLocationContext();
		if (globalLocation && Number.isFinite(globalLocation.lon) && Number.isFinite(globalLocation.lat)) {
			const encoded: any = (globalLocation as any).encodedLocation || {};
			const unknown = this.t('chat.unknown');
			const source = String(globalLocation.source || unknown).trim();
			const province = String(encoded.province || unknown).trim();
			const city = String(encoded.city || unknown).trim();
			const district = String(encoded.district || unknown).trim();
			const adcode = String(encoded.adcode || unknown).trim();
			const address = String(encoded.formattedAddress || '').trim();

			this.firstMessageLocationInjected.value = true;
			return `用户位置上下文（首条消息附带）：来源=${source}，经度=${globalLocation.lon.toFixed(6)}，纬度=${globalLocation.lat.toFixed(6)}，省=${province}，市=${city}，区县=${district}，编码=${adcode}，地址=${address || this.t('chat.addressPending')}。`;
		}

		const baseLocation = readUserPositionFromCache();
		if (baseLocation) {
			this.firstMessageLocationInjected.value = true;
			return `用户位置上下文（首条消息附带）：经度=${baseLocation.lon.toFixed(6)}，纬度=${baseLocation.lat.toFixed(6)}。`;
		}

		this.firstMessageLocationInjected.value = true;
		return '';
	}

	private typewriterReveal(index: number, fullText: string, seq: number) {
		return new Promise<void>((resolve) => {
			const list = this.session.messages.value;
			const text = String(fullText || '');
			if (text.length < 24) {
				if (list[index]) list[index].content = text;
				resolve();
				return;
			}

			let pos = 0;
			const step = Math.max(2, Math.ceil(text.length / 90));

			if (this.typewriterTimer) clearInterval(this.typewriterTimer);
			this.typewriterTimer = setInterval(() => {
				if (seq !== this.requestSeq || !list[index]) {
					clearInterval(this.typewriterTimer as any);
					this.typewriterTimer = null;
					if (list[index]) list[index].content = text;
					resolve();
					return;
				}

				pos += step;
				list[index].content = text.slice(0, pos);
				this.messageListRef.value?.scrollToBottom(false);

				if (pos >= text.length) {
					clearInterval(this.typewriterTimer as any);
					this.typewriterTimer = null;
					list[index].content = text;
					resolve();
				}
			}, 16);
		});
	}

	private abortActiveRequest(silent = false) {
		if (!this.isLoading.value && !this.activeAbortController) return;
		this.requestSeq += 1;
		this.cancelPendingRaf();
		this.activeAbortController?.abort();
		this.activeAbortController = null;
		this.isLoading.value = false;

		const list = this.session.messages.value;
		const last = list[list.length - 1];
		if (last?.role === 'assistant') {
			if (!last.isToolStatus) {
				delete last.streamingState;
				if (!String(last.content || '').trim() && !String(last.reasoning || '').trim()) {
					last.content = this.t('chat.stopped');
				}
			}
			if (Array.isArray(last.toolCalls)) {
				last.toolCalls.forEach((tc: any) => {
					if (tc?.status === 'executing') {
						tc.status = 'error';
						tc.message = tc.message || this.t('chat.stopped');
					}
				});
			}
		}
		this.session.schedulePersist();
		if (!silent) this.message.info(this.t('chat.stopGenerate'));
	}

	public stopGeneration = () => {
		if (!this.isLoading.value) return;
		this.abortActiveRequest(false);
	};

	private finalizeMessageMeta(msg: any, round: any, startedAt: number, thinkingStartedAt: number) {
		if (!msg) return;
		const now = Date.now();
		if (thinkingStartedAt > 0 && !msg.thinkingMs) {
			msg.thinkingMs = Math.max(0, now - thinkingStartedAt);
		}
		msg.elapsedMs = Math.max(0, now - startedAt);
		if (round?.usedModel) msg.model = round.usedModel;
		if (round?.usage) msg.usage = round.usage;
		if (round?.streamFallback) msg.streamFallback = round.streamFallback;
		delete msg.streamingState;
	}

	private createStreamBindings(msg: any, seq: number, getThinkingStart: () => number, setThinkingStart: (ts: number) => void) {
		let latestDelta: string | null = null;
		let latestReasoning: string | null = null;

		const apply = () => {
			if (seq !== this.requestSeq || !msg) return;
			if (latestReasoning !== null) {
				msg.reasoning = latestReasoning;
				latestReasoning = null;
			}
			if (latestDelta !== null) {
				msg.content = latestDelta;
				latestDelta = null;
			}
			// 仅当用户在底部附近时自动跟随，绝不抢占上翻阅读
			this.messageListRef.value?.scrollToBottom(false);
		};

		return {
			onMeta: (meta: { model?: string }) => {
				if (seq !== this.requestSeq || !msg) return;
				if (meta?.model) msg.model = meta.model;
				if (msg.streamingState === 'connecting') msg.streamingState = 'answering';
			},
			onReasoning: (accumulated: string) => {
				if (seq !== this.requestSeq || !msg) return;
				if (getThinkingStart() === 0) {
					const ts = Date.now();
					setThinkingStart(ts);
					msg.thinkingStartedAt = ts;
				}
				msg.streamingState = 'thinking';
				latestReasoning = accumulated;
				this.scheduleRafFlush(apply);
			},
			onDelta: (accumulated: string) => {
				if (seq !== this.requestSeq || !msg) return;
				if (getThinkingStart() > 0 && !msg.thinkingMs) {
					msg.thinkingMs = Math.max(0, Date.now() - getThinkingStart());
				}
				msg.streamingState = 'answering';
				latestDelta = accumulated;
				this.scheduleRafFlush(apply);
			},
			flush: () => this.flushRafNow(),
		};
	}

	private async executeToolsAndUpdateUI(toolCalls: any[], assistantMsg: any, seq: number) {
		const list = this.session.messages.value;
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

		this.messageListRef.value?.scrollToBottom(false);
		const toolResults = await this.agentExecutor.value.executeToolCalls(toolCalls);
		if (seq !== this.requestSeq || !list.includes(statusMsg)) {
			if (Array.isArray(statusMsg.toolCalls)) {
				statusMsg.toolCalls.forEach((tc: any) => {
					if (tc?.status === 'executing') {
						tc.status = 'error';
						tc.message = tc.message || this.t('chat.stopped');
					}
				});
			}
			return { toolResultSummary: '', userResultSummary: '', resultingMapContext: null };
		}
		const totalDurationMs = Math.max(0, Date.now() - statusStartedAt);
		const perToolFallback = toolCalls.length ? Math.round(totalDurationMs / toolCalls.length) : 0;

		statusMsg.durationMs = totalDurationMs;
		statusMsg.toolCalls = toolCalls.map((tc, idx) => {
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

		this.messageListRef.value?.scrollToBottom(false);
		const toolResultSummary = AgentExecutor.buildResultSummary(toolResults);
		const userResultSummary = AgentExecutor.buildUserResultSummary(toolResults);

		toolResults.forEach((tr: any, idx: number) => {
			const toolCall = toolCalls[idx];
			const command = toolCall?.name || tr?.name;
			if (tr?.result?.success && command) {
				this.mapContextApi.recordMapAction({
					action: command,
					view: tr.result.view || toolCall?.arguments?.view || null,
					command,
					params: toolCall?.arguments || {},
				});
			}
		});

		const resultingMapContext = await this.mapContextApi.buildSettledMapContext();
		this.mapContextBadge.value = formatMapContextBadge(resultingMapContext);
		return { toolResultSummary, userResultSummary, resultingMapContext };
	}

	private async dispatchSend(rawText: string, { skipUserPush = false } = {}) {
		const userMsg = String(rawText || '').trim();
		if (!userMsg || this.isLoading.value) return;
		if (!this.config.isDefaultAIMode && !this.config.isPersonalMode && (!this.config.serviceReady || this.config.quotaExhausted)) {
			const quotaMsg = this.t('chat.quotaToolUnavailable');
			this.config.statusHint = quotaMsg;
			const idx = this.session.pushAssistant(quotaMsg);
			this.session.messages.value[idx].isError = true;
			this.session.schedulePersist();
			return;
		}

		if (this.session.pruneHistoryIfNeeded(this.buildWelcome)) {
			this.config.statusHint = this.t('chat.historyTrimmed');
		}

		let requestHistory = this.session.buildEconomyContext();
		if (skipUserPush) {
			const lastCtx = requestHistory[requestHistory.length - 1];
			if (lastCtx?.role === 'user') requestHistory = requestHistory.slice(0, -1);
		}

		// 同步置位 isLoading，防止 buildFirstMessageLocationContext() 的 await 窗口内双发
		this.isLoading.value = true;
		let locationContextText: string;
		try {
			locationContextText = await this.buildFirstMessageLocationContext();
		} catch {
			locationContextText = '';
		}
		const mapContext = this.mapContextApi.buildMapContext();
		this.mapContextBadge.value = formatMapContextBadge(mapContext);

		if (!skipUserPush) this.session.pushUser(userMsg);
		this.messageListRef.value?.scrollToLatest?.(false);

		const seq = ++this.requestSeq;
		const abort = new AbortController();
		this.activeAbortController = abort;
		const firstStartedAt = Date.now();
		let firstThinkingStart = 0;
		const assistantMsgIndex = this.session.pushAssistant('');
		const list = this.session.messages.value;
		const assistantMsg = list[assistantMsgIndex];
		assistantMsg.reasoning = '';
		assistantMsg.streamingState = 'connecting';
		assistantMsg.startedAt = firstStartedAt;

		let totalCallCost = 0;
		this.config.lastCallCost = 0;

		try {
			const activeTools = selectToolsForMessage(userMsg);
			const systemPrompt = buildSystemPromptWithTools(
				new Set(activeTools.map((t: any) => t.function.name)),
			);

			const firstBindings = this.createStreamBindings(
				list[assistantMsgIndex],
				seq,
				() => firstThinkingStart,
				(ts) => { firstThinkingStart = ts; },
			);

			const firstRound = await this.config.callLLM({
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
			if (seq !== this.requestSeq) return;

			if (firstRound.cost && !this.config.isDefaultAIMode) {
				this.config.lastCallCost = firstRound.cost;
				totalCallCost += firstRound.cost;
			}
			if (firstRound.usedModel) this.config.modelName = firstRound.usedModel;

			const reply = firstRound.reply;
			let finalToolCalls = AgentExecutor.extractToolCalls(firstRound.rawData);
			let isIntentFallback = false;

			if ((!finalToolCalls || finalToolCalls.length === 0) && this.agentExecutor.value) {
				const intentToolCall = detectGISIntent(userMsg);
				if (intentToolCall) {
					finalToolCalls = [intentToolCall];
					isIntentFallback = true;
				}
			}

			finalToolCalls = forceDownloadModeForExport(finalToolCalls, userMsg);

			if (finalToolCalls && finalToolCalls.length > 0 && this.agentExecutor.value) {
				const cleanReply = AgentExecutor.stripToolCallBlocks(reply);
				if (!isIntentFallback) {
					list[assistantMsgIndex].content = cleanReply;
				}
				this.finalizeMessageMeta(list[assistantMsgIndex], firstRound, firstStartedAt, firstThinkingStart);

				const { toolResultSummary, userResultSummary, resultingMapContext } = await this.executeToolsAndUpdateUI(
					finalToolCalls,
					assistantMsg,
					seq,
				);
				if (seq !== this.requestSeq) return;

				const toolResult = this.t('chat.toolResult');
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
					const finalIdx = this.session.pushAssistant('');
					list[finalIdx].reasoning = '';
					list[finalIdx].streamingState = 'connecting';
					list[finalIdx].startedAt = roundStartedAt;

					const roundBindings = this.createStreamBindings(
						list[finalIdx],
						seq,
						() => roundThinkingStart,
						(ts) => { roundThinkingStart = ts; },
					);

					let nextRound: any;
					try {
						nextRound = await this.config.callLLM({
							message: `原始任务：${userMsg}\n当前工具结果已在历史中。若仍有未完成步骤，下一步只输出下一个 tool_call 块；若全部完成，输出包含具体结果的最终答复，并说明是否改变了地图状态。不要输出执行状态占位语。`,
							history: pendingHistory.slice(-10),
							locationContext: '',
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
						if (seq !== this.requestSeq) return;
						delete list[finalIdx]?.streamingState;
						if (roundErr?.isQuotaExceeded) {
							const quotaMsg = this.t('chat.quotaToolUnavailable');
							this.config.statusHint = quotaMsg;
							list[finalIdx].content = quotaMsg;
							list[finalIdx].isError = true;
							await this.config.reloadAgentConfig(false);
						} else if (!list[finalIdx]?.content) {
							list[finalIdx].content = `${this.t('chat.opDone')}：\n${lastUserResultSummary}`;
						}
						break;
					}
					if (seq !== this.requestSeq) return;

					if (nextRound.cost && !this.config.isDefaultAIMode) totalCallCost += nextRound.cost;
					if (nextRound.usedModel) this.config.modelName = nextRound.usedModel;

					const nextCalls = forceDownloadModeForExport(
						AgentExecutor.extractToolCalls(nextRound.rawData) || [],
						userMsg,
					) || [];
					const nextText = AgentExecutor.stripToolCallBlocks(nextRound.reply || '');

					if (nextCalls.length === 0) {
						if (nextText) {
							if (nextRound.streamed) {
								list[finalIdx].content = nextText;
							} else {
								await this.typewriterReveal(finalIdx, nextText, seq);
							}
						} else {
							list[finalIdx].content = `${this.t('chat.opDone')}：\n${lastUserResultSummary}`;
						}
						this.finalizeMessageMeta(list[finalIdx], nextRound, roundStartedAt, roundThinkingStart);
						pendingCalls = [];
						break;
					}

					if (nextText) list[finalIdx].content = nextText;
					this.finalizeMessageMeta(list[finalIdx], nextRound, roundStartedAt, roundThinkingStart);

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

					const executed = await this.executeToolsAndUpdateUI(nextCalls, list[finalIdx], seq);
					if (seq !== this.requestSeq) return;
					lastUserResultSummary = executed.userResultSummary;

					const toolResultLabel = this.t('chat.toolResult');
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
				if (firstRound.streamed) {
					list[assistantMsgIndex].content = reply || this.t('chat.emptyReply');
				} else {
					await this.typewriterReveal(assistantMsgIndex, reply || this.t('chat.emptyReply'), seq);
				}
				this.finalizeMessageMeta(list[assistantMsgIndex], firstRound, firstStartedAt, firstThinkingStart);
			}

			if (seq !== this.requestSeq) return;
			if (!this.config.isDefaultAIMode && !this.config.isPersonalMode && this.config.quotaExhausted) {
				this.config.statusHint = this.t('chat.quotaExhaustedHint');
			}

			if (!this.config.isDefaultAIMode && !this.config.isPersonalMode) {
				try {
					await this.config.reloadAgentConfig(false);
					this.config.lastCallCost = Math.max(0, Math.round(totalCallCost));
				} catch {
					// 回复已完成，后台配置刷新失败不得覆盖已成功答复
				}
			}
		} catch (error: any) {
			this.flushRafNow();
			if (seq !== this.requestSeq) return;
			const targetMsg = list.includes(assistantMsg)
				? assistantMsg
				: list[this.session.pushAssistant('')];
			delete targetMsg.streamingState;
			if (error?.isQuotaExceeded) {
				const quotaMsg = this.t('chat.quotaToolUnavailable');
				targetMsg.content = quotaMsg;
				this.config.statusHint = quotaMsg;
				try {
					await this.config.reloadAgentConfig(false);
				} catch {
					/* ignore */
				}
			} else {
				targetMsg.content = this.t('chat.requestFailed', { error: error.message });
			}
			targetMsg.isError = true;
		} finally {
			if (seq === this.requestSeq) {
				this.activeAbortController = null;
				this.isLoading.value = false;
				this.messageListRef.value?.scrollToBottom(false);
				this.session.schedulePersist();
			}
		}
	}

	public sendMessage = () => {
		const text = this.inputMessage.value;
		if (!String(text || '').trim()) return;
		this.inputMessage.value = '';
		void this.dispatchSend(text);
	};

	public handleSuggest = (text: string) => {
		if (this.isLoading.value) return;
		void this.dispatchSend(text);
	};

	public handleQuickCommand = async (cmd: BasemapQuickCommand) => {
		if (this.isLoading.value || !cmd) return;

		const resolved = resolveTileBasemapArg(cmd.intent, TILE_PROXY_BASE_URL);
		if (resolved.error) {
			this.message.warning(`${this.t('chat.quickCommandFailed')}：${resolved.error}`);
			return;
		}
		if (!this.agentExecutor.value) {
			this.message.warning(this.t('chat.quickCommandFailed'));
			return;
		}

		const label = this.t(cmd.labelKey);
		this.session.pushUser(label, { isQuickCommand: true });

		const seq = ++this.requestSeq;
		this.isLoading.value = true;
		const assistantIdx = this.session.pushAssistant('');
		const assistantMsg = this.session.messages.value[assistantIdx];
		try {
			const { userResultSummary } = await this.executeToolsAndUpdateUI(
				[{ name: 'switch_basemap', arguments: { intent: cmd.intent } }],
				assistantMsg,
				seq,
			);
			if (seq !== this.requestSeq) return;
			const messages = this.session.messages.value;
			let statusMsg: any = null;
			for (let i = messages.length - 1; i >= 0; i--) {
				if (messages[i]?.role === 'assistant' && messages[i]?.isToolStatus) {
					statusMsg = messages[i];
					break;
				}
			}
			if (statusMsg?.toolCalls?.[0]?.status === 'success') {
				this.message.success(`${this.t('chat.quickCommandDone')}：${label}`);
			} else {
				this.message.warning(`${this.t('chat.quickCommandFailed')}：${userResultSummary}`);
			}
		} catch (err) {
			if (seq !== this.requestSeq) return;
			this.message.warning(`${this.t('chat.quickCommandFailed')}：${(err as Error)?.message || ''}`);
		} finally {
			if (seq === this.requestSeq) {
				this.isLoading.value = false;
				this.session.schedulePersist();
				this.messageListRef.value?.scrollToBottom(false);
			}
		}
	};

	public handleRegenerate = () => {
		if (this.isLoading.value) return;
		const lastUser = this.session.prepareRegenerate();
		if (!lastUser) {
			this.message.warning(this.t('chat.noRegenerate'));
			return;
		}
		void this.dispatchSend(lastUser, { skipUserPush: true });
	};

	public handleEditResend = (payload: { index: number; content: string }) => {
		if (this.isLoading.value || !payload) return;
		const text = this.session.editAndPrepareResend(payload.index, payload.content);
		if (!text) return;
		void this.dispatchSend(text, { skipUserPush: true });
	};

	public handleRetry = (msgIndex: number) => {
		if (this.isLoading.value) return;
		const text = this.session.prepareRetryFromMessage(msgIndex);
		if (!text) {
			this.message.warning(this.t('chat.noRegenerate'));
			return;
		}
		void this.dispatchSend(text, { skipUserPush: true });
	};

	public handleOpenConfig = async () => {
		this.showSessions.value = false;
		if (!this.showUserConfig.value) {
			this.showUserConfig.value = true;
			await this.config.loadUserConfig(false);
			await this.config.loadAvailableModels(false);
		}
	};

	// ── 多会话操作 ──
	public toggleSessions = () => {
		this.showSessions.value = !this.showSessions.value;
		if (this.showSessions.value) this.showUserConfig.value = false;
	};

	public createNewSession = () => {
		this.abortActiveRequest(true);
		this.firstMessageLocationInjected.value = false;
		this.session.createSession(this.buildWelcome);
		this.mapContextApi.resetMapContextSession();
		this.showSessions.value = false;
	};

	public switchSession = (id: string) => {
		if (id === this.session.activeSessionId.value) {
			this.showSessions.value = false;
			return;
		}
		this.abortActiveRequest(true);
		this.firstMessageLocationInjected.value = false;
		this.session.switchSession(id);
		this.mapContextApi.resetMapContextSession();
		this.showSessions.value = false;
		this.messageListRef.value?.scrollToLatest?.(false);
	};

	public renameSession = (payload: { id: string; title: string }) => {
		if (!payload?.id || !payload?.title) return;
		this.session.renameSession(payload.id, payload.title);
	};

	public deleteSession = (item: any) => {
		if (!item?.id) return;
		const id = String(item.id);
		if (this.deleteConfirmId !== id) {
			this.deleteConfirmId = id;
			this.message.warning(this.t('chat.deleteSessionConfirm', { title: item.title || '' }), { duration: 3000 });
			if (this.deleteConfirmTimer) clearTimeout(this.deleteConfirmTimer);
			this.deleteConfirmTimer = setTimeout(() => {
				this.deleteConfirmId = '';
				this.deleteConfirmTimer = null;
			}, 3000);
			return;
		}
		if (this.deleteConfirmTimer) {
			clearTimeout(this.deleteConfirmTimer);
			this.deleteConfirmTimer = null;
		}
		this.deleteConfirmId = '';
		if (id === this.session.activeSessionId.value) {
			this.abortActiveRequest(true);
			this.firstMessageLocationInjected.value = false;
			this.mapContextApi.resetMapContextSession();
		}
		this.session.deleteSession(id, this.buildWelcome);
	};

	/** 清除历史（单击弹出 warning 提示，3s 内再次点击确认删除） */
	public clearHistory = () => {
		if (!this.clearConfirmArmed.value) {
			this.clearConfirmArmed.value = true;
			this.message.warning(this.t('chat.clearConfirmHint'), { duration: 3000 });
			if (this.clearConfirmTimer) clearTimeout(this.clearConfirmTimer);
			this.clearConfirmTimer = setTimeout(() => {
				this.clearConfirmArmed.value = false;
				this.clearConfirmTimer = null;
			}, 3000);
			return;
		}

		if (this.clearConfirmTimer) {
			clearTimeout(this.clearConfirmTimer);
			this.clearConfirmTimer = null;
		}
		this.clearConfirmArmed.value = false;
		this.abortActiveRequest(true);
		this.firstMessageLocationInjected.value = false;
		this.session.clearAll(this.buildWelcome);
		this.mapContextApi.resetMapContextSession();
		this.message.success(this.t('chat.historyCleared'));
	};

	public exportConversation = () => {
		const md = this.session.exportAsMarkdown();
		if (!md || this.session.messages.value.length <= 1) {
			this.message.warning(this.t('chat.exportEmpty'));
			return;
		}
		const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
		const fileName = this.t('chat.exportFilename', { date: new Date().toISOString().slice(0, 10) });
		triggerBrowserDownload(blob, fileName);
		this.message.success(this.t('chat.exported'));
	};

	public toggleUserConfig = async () => {
		this.showUserConfig.value = !this.showUserConfig.value;
		if (this.showUserConfig.value) {
			this.showSessions.value = false;
			await this.config.loadUserConfig(false);
			await this.config.loadAvailableModels(false);
		}
	};

	private requestQuotaRefresh() {
		const now = Date.now();
		if (now - this.lastQuotaRefreshAt < 5000) return;
		this.lastQuotaRefreshAt = now;
		this.config.reloadAgentConfig(false);
	}
}
