/**
 * ChatPanelContent - AI 助手对话面板（编排容器）
 *
 * 职责：
 *   - 多会话生命周期（委托 useChatSessionActions）
 *   - 流式写入、阶段追踪与多轮工具编排（委托 useChatOrchestrator）
 *   - 会话配置、GIS Commander 初始化与跨组件 provide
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
import { Bot as BotIcon, Download, History, MoreHorizontal, Settings, SquarePen, Trash2, X } from '@lucide/vue';

import ChatConfigPanel from './ChatConfigPanel.vue';
import ChatServiceStatus from './ChatServiceStatus.vue';
import ChatMessageList from './ChatMessageList.vue';
import ChatInputBar from './ChatInputBar.vue';
import ChatSessionDrawer from './ChatSessionDrawer.vue';

import { useMessage } from '@common/shell/useMessage';
import { useLocale } from '@common/app/useLocale';
import { useMarkdownRenderer } from '@common/utils/useMarkdownRenderer';
import { createChatAgentConfig } from '@common/chat/composables/useChatAgentConfig';
import { useAgentMapContext } from '@common/chat/composables/useAgentMapContext';
import { createChatSession } from '@common/chat/composables/useChatSession';
import { createGISCommander } from '@common/command-bus/GISCommander';
import { AgentExecutor } from '@common/chat/agent/AgentExecutor';
import { createCompassAgentTool } from '@common/chat/agent/agentCompassTool';
import { createGeorefSkillTools } from '@common/chat/skills/georefSkillExecutor';
import { useCompassStore } from '@common/compass/stores/useCompassStore';
import type { BasemapQuickCommand } from '@common/chat/constants/basemapQuickCommands';
import { useChatStore } from '@common/chat/stores/useChatStore';
import { useChatOrchestrator } from '../composables/useChatOrchestrator';
import { useChatSessionActions } from '../composables/useChatSessionActions';

type EmitsType = ['close-chat'];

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
		MoreHorizontal,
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
	public showMoreMenu = ref(false);
	public moreMenuRef = ref<HTMLElement | null>(null);
	public clearConfirmArmed = ref(false);
	public mapContextBadge = ref('');
	public messageListRef = ref<any>(null);

	public session: any;
	public config: any;
	public gisCommander = ref<any>(null);
	public agentExecutor = ref<any>(null);

	public t!: (key: string, params?: Record<string, any>) => string;
	public loadLocaleMessages?: (force?: boolean) => Promise<void>;

	public activeAbortController: AbortController | null = null;

	public stopGeneration!: () => void;
	public sendMessage!: () => void;
	public handleSuggest!: (text: string) => void;
	public handleQuickCommand!: (cmd: BasemapQuickCommand) => Promise<void>;
	public handleRegenerate!: () => void;
	public handleEditResend!: (payload: { index: number; content: string }) => void;
	public handleRetry!: (msgIndex: number) => void;
	public handleSwitchAndRetry!: (msgIndex: number) => Promise<void>;
	public createNewSession!: () => void;
	public switchSession!: (id: string) => void;
	public renameSession!: (payload: { id: string; title: string }) => void;
	public deleteSession!: (item: any) => void;
	public clearHistory!: () => void;
	public exportConversation!: () => void;

	private message: ReturnType<typeof useMessage>;
	private chatStore: ReturnType<typeof useChatStore>;
	private ensureMarkdownLibs!: () => Promise<void>;
	private agentMapCommandBus: any;
	private mapContextApi: any;
	private firstMessageLocationInjected = ref(false);
	private lastQuotaRefreshAt = 0;
	private orchestrator: ReturnType<typeof useChatOrchestrator>;
	private sessionActions: ReturnType<typeof useChatSessionActions>;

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

		this.orchestrator = useChatOrchestrator({
			isLoading: this.isLoading,
			inputMessage: this.inputMessage,
			mapContextBadge: this.mapContextBadge,
			messageListRef: this.messageListRef,
			firstMessageLocationInjected: this.firstMessageLocationInjected,
			session: this.session,
			config: this.config,
			agentExecutor: this.agentExecutor,
			mapContextApi: this.mapContextApi,
			message: this.message,
			t: this.t,
			buildWelcome: this.buildWelcome,
			getAbortController: () => this.activeAbortController,
			setAbortController: (controller) => {
				this.activeAbortController = controller;
			},
		});

		this.sessionActions = useChatSessionActions({
			session: this.session,
			mapContextApi: this.mapContextApi,
			messageListRef: this.messageListRef,
			firstMessageLocationInjected: this.firstMessageLocationInjected,
			clearConfirmArmed: this.clearConfirmArmed,
			showSessions: this.showSessions,
			message: this.message,
			t: this.t,
			buildWelcome: this.buildWelcome,
			abortActiveRequest: (silent) => this.orchestrator.abortActiveRequest(silent),
		});

		this.stopGeneration = this.orchestrator.stopGeneration;
		this.sendMessage = this.orchestrator.sendMessage;
		this.handleSuggest = this.orchestrator.handleSuggest;
		this.handleQuickCommand = this.orchestrator.handleQuickCommand;
		this.handleRegenerate = this.orchestrator.handleRegenerate;
		this.handleEditResend = this.orchestrator.handleEditResend;
		this.handleRetry = this.orchestrator.handleRetry;
		this.handleSwitchAndRetry = this.orchestrator.handleSwitchAndRetry;

		this.createNewSession = this.sessionActions.createNewSession;
		this.switchSession = this.sessionActions.switchSession;
		this.renameSession = this.sessionActions.renameSession;
		this.deleteSession = this.sessionActions.deleteSession;
		this.clearHistory = this.sessionActions.clearHistory;
		this.exportConversation = this.sessionActions.exportConversation;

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

	private onDocClick = (e: MouseEvent) => {
		if (!this.showMoreMenu.value) return;
		const wrap = this.moreMenuRef.value;
		if (wrap && !wrap.contains(e.target as Node)) {
			this.showMoreMenu.value = false;
		}
	};

	private onDocKeydown = (e: KeyboardEvent) => {
		if (e.key === 'Escape' && this.showMoreMenu.value) {
			this.showMoreMenu.value = false;
		}
	};

	private init() {
		const flushPendingPrompt = () => {
			if (this.isLoading.value) return;
			if (!this.config.isDefaultAIMode && !this.config.isPersonalMode && !this.config.serviceReady) return;
			if (!this.config.isDefaultAIMode && !this.config.isPersonalMode && this.config.quotaExhausted) return;
			const text = this.chatStore.consumePrompt();
			if (!text) return;
			void this.orchestrator.dispatchSend(text);
		};

		onMounted(async () => {
			document.addEventListener('click', this.onDocClick, true);
			document.addEventListener('keydown', this.onDocKeydown);
			this.mapContextApi.resetMapContextSession();
			this.orchestrator.refreshMapContextBadge();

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
			document.removeEventListener('click', this.onDocClick, true);
			document.removeEventListener('keydown', this.onDocKeydown);
			this.sessionActions.disposeTimers();
			this.orchestrator.dispose();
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
					this.orchestrator.refreshMapContextBadge();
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
			const georefTools = createGeorefSkillTools({
				commandBus: this.agentMapCommandBus,
				getMapContext: this.mapContextApi.captureMapContext,
				getViewportExtent: this.mapContextApi.getViewportExtent,
				t: this.t,
			});
			this.gisCommander.value = createGISCommander({
				commandBus: this.agentMapCommandBus,
				compassEnable: compassTool.enableCompass,
				georefTools,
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

	public handleOpenConfig = async () => {
		this.showSessions.value = false;
		this.showMoreMenu.value = false;
		if (!this.showUserConfig.value) {
			this.showUserConfig.value = true;
			await this.config.loadUserConfig(false);
			await this.config.loadAvailableModels(false);
		}
	};

	public toggleSessions = () => {
		this.showMoreMenu.value = false;
		this.showSessions.value = !this.showSessions.value;
		if (this.showSessions.value) this.showUserConfig.value = false;
	};

	public toggleUserConfig = async () => {
		this.showMoreMenu.value = false;
		this.showUserConfig.value = !this.showUserConfig.value;
		if (this.showUserConfig.value) {
			this.showSessions.value = false;
			await this.config.loadUserConfig(false);
			await this.config.loadAvailableModels(false);
		}
	};

	public toggleMoreMenu = () => {
		this.showMoreMenu.value = !this.showMoreMenu.value;
	};

	public handleExportFromMenu = () => {
		this.showMoreMenu.value = false;
		this.exportConversation();
	};

	public handleClearFromMenu = () => {
		const wasArmed = this.clearConfirmArmed.value;
		this.clearHistory();
		if (wasArmed) this.showMoreMenu.value = false;
	};

	private requestQuotaRefresh() {
		const now = Date.now();
		if (now - this.lastQuotaRefreshAt < 5000) return;
		this.lastQuotaRefreshAt = now;
		this.config.reloadAgentConfig(false);
	}
}
