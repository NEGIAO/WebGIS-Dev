/**
 * ChatMessageList 实例层
 * 职责：
 *   - 连续 assistant / toolStatus 消息的逻辑回合分组（单头栏 + 单底栏 + 自动折叠中间步骤）
 *   - 确定性粘底自动滚动（isPinnedToBottom + ResizeObserver，移除 CSS smooth 滚动竞态）
 *   - 双层 Markdown 渲染缓存（settled / streaming 隔离）、思考计时、行内编辑重发与错误重试
 */
import {
	computed,
	defineComponent,
	nextTick,
	onMounted,
	onUnmounted,
	ref,
	watch,
	type ComputedRef,
	type ExtractPropTypes,
	type PropType,
	type SetupContext,
} from 'vue';
import {
	Bot,
	Box,
	Brain,
	Check,
	ChevronDown,
	CircleCheck,
	CircleX,
	CloudSun,
	Compass,
	Copy,
	Layers,
	Loader2,
	MapPin,
	Pencil,
	RefreshCw,
	RotateCcw,
	Settings,
	Sparkles,
	Wrench,
} from '@lucide/vue';
import 'highlight.js/styles/github-dark-dimmed.css';
import 'katex/dist/katex.min.css';
import { useMarkdownRenderer } from '@common/utils/useMarkdownRenderer';
import { formatTimeShort } from '@common/utils/datetime';
import { useLocale } from '@common/app/useLocale';

type EmitsType = ('suggest' | 'regenerate' | 'edit-resend' | 'retry' | 'open-config')[];

interface TurnMeta {
	isTurnStart: boolean;
	isTurnEnd: boolean;
	isInTurn: boolean;
	isTurnStreaming: boolean;
	headerModel: string;
	headerTime: unknown;
	turnElapsedMs: number;
	turnTotalTokens: number;
	turnHasFallback: boolean;
	turnCopyIndex: number;
}

const propDefine = {
	messages: { type: Array as PropType<any[]>, required: true as const },
	isLoading: { type: Boolean, default: false },
} as const;

export type ChatMessageListProps = ExtractPropTypes<typeof propDefine>;

const PIN_BOTTOM_PX = 48;
const THINK_FOLLOW_PX = 24;

export default defineComponent({
	name: 'ChatMessageList',
	components: {
		Bot,
		Box,
		Brain,
		Check,
		ChevronDown,
		CircleCheck,
		CircleX,
		CloudSun,
		Compass,
		Copy,
		Layers,
		Loader2,
		MapPin,
		Pencil,
		RefreshCw,
		RotateCcw,
		Settings,
		Sparkles,
		Wrench,
	},
	props: propDefine,
	emits: ['suggest', 'regenerate', 'edit-resend', 'retry', 'open-config'],
	setup(props, ctx) {
		return new Instance(props, ctx);
	},
});

export class Instance {
	public emit!: SetupContext<EmitsType>['emit'];
	public t: ReturnType<typeof useLocale>['t'];
	public hasThinkContent: ReturnType<typeof useMarkdownRenderer>['hasThinkContent'];
	private renderAnswerHtml: ReturnType<typeof useMarkdownRenderer>['renderAnswerHtml'];
	private renderThinkHtml: ReturnType<typeof useMarkdownRenderer>['renderThinkHtml'];
	private ready: ReturnType<typeof useMarkdownRenderer>['ready'];
	private hljsVersion: ReturnType<typeof useMarkdownRenderer>['hljsVersion'];

	public chatBody = ref<HTMLElement | null>(null);
	public chatInner = ref<HTMLElement | null>(null);
	public showScrollFab = ref(false);
	public scrolledFromTop = ref(false);
	public copiedIndex = ref(-1);
	public unseenCount = ref(0);
	public editingIndex = ref(-1);
	public editingText = ref('');
	public editTextareaRef = ref<HTMLTextAreaElement | HTMLTextAreaElement[] | null>(null);
	public thinkingNowMs = ref(Date.now());

	public turnMeta: ComputedRef<TurnMeta[]>;

	private copiedTimer: ReturnType<typeof setTimeout> | null = null;
	private thinkingTicker: ReturnType<typeof setInterval> | null = null;
	private resizeObserver: ResizeObserver | null = null;
	private isPinnedToBottom = true;
	private isProgrammaticScroll = false;
	private programmaticResetTimer: number | null = null;
	private lastScrollTop = 0;

	/** 已完成消息渲染缓存（不随流式吐字抖动被清空） */
	private htmlCache = new Map<string, string>();
	/** 活跃流式消息双槽缓存（分离 answer 与 think，避免推理模型交替渲染时 100% cache miss） */
	private streamingCache = new Map<string, { key: string; html: string }>();
	private thinkBodies = new Map<number, HTMLElement>();
	private thinkPrimed = new Set<number>();

	public formatTime = formatTimeShort;

	get messages() {
		return this.props.messages;
	}
	get isLoading() {
		return this.props.isLoading;
	}

	public starterCards = computed(() => [
		{ key: 'locate', icon: MapPin, hint: this.t('chat.heroCardHints.locate'), prompt: this.t('chat.suggestions.locate') },
		{ key: 'switchBase', icon: Layers, hint: this.t('chat.heroCardHints.switchBase'), prompt: this.t('chat.suggestions.switchBase') },
		{ key: 'search', icon: Box, hint: this.t('chat.heroCardHints.search'), prompt: this.t('chat.suggestions.search') },
		{ key: 'weather', icon: CloudSun, hint: this.t('chat.heroCardHints.weather'), prompt: this.t('chat.suggestions.weather') },
		{ key: 'compass', icon: Compass, hint: this.t('chat.heroCardHints.compassFengShui'), prompt: this.t('chat.suggestions.compassFengShui') },
		{ key: 'georef', icon: Sparkles, hint: this.t('chat.heroCardHints.georef'), prompt: this.t('chat.suggestions.georef') },
	]);

	public heroMode = computed(() => this.props.messages.length <= 1 && !this.props.isLoading);

	public heroSubtitle = computed(() => {
		const text = String(this.props.messages[0]?.content || '').trim();
		return text || this.t('chat.heroSubtitle');
	});

	/** 仅当末尾尚无任何正在流式渲染的助手消息或工具步骤时显示兜底打字气泡 */
	public showFallbackTyping = computed(() => {
		if (!this.props.isLoading) return false;
		const last = this.props.messages[this.props.messages.length - 1];
		return !(last?.role === 'assistant');
	});

	constructor(
		private props: ChatMessageListProps,
		private ctx: SetupContext<EmitsType>,
	) {
		this.emit = this.ctx.emit;
		this.t = useLocale().t;
		const md = useMarkdownRenderer();
		this.renderAnswerHtml = md.renderAnswerHtml;
		this.renderThinkHtml = md.renderThinkHtml;
		this.hasThinkContent = md.hasThinkContent;
		this.ready = md.ready;
		this.hljsVersion = md.hljsVersion;

		this.turnMeta = computed<TurnMeta[]>(() => this.computeTurnMeta(this.props.messages));

		this.init();
	}

	private computeTurnMeta(list: any[]): TurnMeta[] {
		const result: TurnMeta[] = new Array(list.length);
		let i = 0;
		while (i < list.length) {
			const msg = list[i];
			if (msg?.role !== 'assistant') {
				result[i] = {
					isTurnStart: false,
					isTurnEnd: false,
					isInTurn: false,
					isTurnStreaming: false,
					headerModel: '',
					headerTime: msg?.time,
					turnElapsedMs: 0,
					turnTotalTokens: 0,
					turnHasFallback: false,
					turnCopyIndex: -1,
				};
				i++;
				continue;
			}

			// 欢迎语（index === 0）保持独立，不与后续真实对话合并
			const start = i;
			let end = i;
			if (i > 0) {
				while (end + 1 < list.length && list[end + 1]?.role === 'assistant') {
					end++;
				}
			}

			let headerModel = '';
			let turnElapsedMs = 0;
			let turnTotalTokens = 0;
			let turnHasFallback = false;
			let turnCopyIndex = -1;
			let anyStreaming = false;
			for (let k = start; k <= end; k++) {
				const item = list[k];
				if (item?.model) headerModel = String(item.model);
				if (Number.isFinite(Number(item?.elapsedMs))) turnElapsedMs += Number(item.elapsedMs);
				if (Number.isFinite(Number(item?.durationMs))) turnElapsedMs += Number(item.durationMs);
				if (Number.isFinite(Number(item?.usage?.total_tokens))) turnTotalTokens += Number(item.usage.total_tokens);
				if (item?.streamFallback) turnHasFallback = true;
				if (!item?.isToolStatus && String(item?.content || '').trim()) turnCopyIndex = k;
				if (item?.streamingState) anyStreaming = true;
			}

			const isLastTurn = end === list.length - 1;
			const isTurnStreaming = anyStreaming || (isLastTurn && this.props.isLoading && start > 0);
			const headerTime = list[end]?.time || list[start]?.time;

			for (let k = start; k <= end; k++) {
				result[k] = {
					isTurnStart: k === start,
					isTurnEnd: k === end,
					isInTurn: true,
					isTurnStreaming,
					headerModel,
					headerTime,
					turnElapsedMs,
					turnTotalTokens,
					turnHasFallback,
					turnCopyIndex,
				};
			}
			i = end + 1;
		}
		return result;
	}

	private init() {
		onMounted(() => {
			this.setupResizeObserver();
			this.scrollToLatest(false);
		});

		watch(
			() => this.chatInner.value,
			() => this.setupResizeObserver(),
		);

		watch(
			() => this.props.messages,
			() => {
				// 切换会话（数组引用替换）：复位粘底并瞬时置底
				this.scrollToLatest(false);
			},
		);

		watch(
			() => this.props.messages.length,
			(next, prev) => {
				if (typeof prev === 'number' && next > prev && !this.isPinnedToBottom) {
					this.unseenCount.value += next - prev;
				}
				this.scrollToBottom(false);
			},
		);

		watch(
			() => this.props.isLoading,
			(loading) => {
				if (loading) {
					this.ensureThinkingTicker();
				} else {
					this.stopThinkingTicker();
				}
				this.scrollToBottom(false);
			},
		);

		watch(
			() => this.ready.value,
			(isReady) => {
				if (isReady && this.isPinnedToBottom) {
					this.scrollToBottom(false);
				}
			},
		);

		onUnmounted(() => {
			this.teardownResizeObserver();
			this.stopThinkingTicker();
			if (this.programmaticResetTimer !== null) {
				clearTimeout(this.programmaticResetTimer);
				this.programmaticResetTimer = null;
			}
			if (this.copiedTimer) {
				clearTimeout(this.copiedTimer);
				this.copiedTimer = null;
			}
			this.thinkBodies.clear();
			this.thinkPrimed.clear();
		});
	}

	private setupResizeObserver() {
		this.teardownResizeObserver();
		if (typeof ResizeObserver === 'undefined') return;
		const inner = this.chatInner.value;
		if (!inner) return;
		this.resizeObserver = new ResizeObserver(() => {
			if (!this.isPinnedToBottom || this.heroMode.value) return;
			this.performInstantScrollToBottom();
		});
		this.resizeObserver.observe(inner);
	}

	private teardownResizeObserver() {
		if (this.resizeObserver) {
			this.resizeObserver.disconnect();
			this.resizeObserver = null;
		}
	}

	private ensureThinkingTicker() {
		if (this.thinkingTicker) return;
		this.thinkingNowMs.value = Date.now();
		this.thinkingTicker = setInterval(() => {
			const hasActiveThinking = this.props.messages.some((m: any) => m?.streamingState === 'thinking');
			if (hasActiveThinking) {
				this.thinkingNowMs.value = Date.now();
			} else if (!this.props.isLoading) {
				this.stopThinkingTicker();
			}
		}, 250);
	}

	private stopThinkingTicker() {
		if (this.thinkingTicker) {
			clearInterval(this.thinkingTicker);
			this.thinkingTicker = null;
		}
	}

	private cachedRender(prefix: string, content: string, renderFn: (c: string) => string, isStreaming = false) {
		const key = `${this.ready.value ? 1 : 0}|${this.hljsVersion.value}|${prefix}|${content}`;
		if (isStreaming) {
			const prev = this.streamingCache.get(prefix);
			if (prev && prev.key === key) return prev.html;
			const html = renderFn(content);
			this.streamingCache.set(prefix, { key, html });
			return html;
		}
		const hit = this.htmlCache.get(key);
		if (hit !== undefined) return hit;
		const html = renderFn(content);
		if (this.htmlCache.size > 400) this.htmlCache.clear();
		this.htmlCache.set(key, html);
		return html;
	}

	public renderAnswer = (content: any, isStreaming = false) =>
		this.cachedRender('a', String(content || ''), this.renderAnswerHtml, isStreaming);

	public renderThink = (content: any, isStreaming = false) =>
		this.cachedRender('t', String(content || ''), this.renderThinkHtml, isStreaming);

	public shortModelName = (model: string): string => {
		const clean = String(model || '').trim();
		const parts = clean.split('/');
		return parts[parts.length - 1] || clean;
	};

	public formatDuration = (ms: unknown): string => {
		const value = Number(ms);
		if (!Number.isFinite(value) || value <= 0) return '';
		if (value < 1000) return `${Math.round(value)}ms`;
		return `${(value / 1000).toFixed(1)}s`;
	};

	public formatTotalTokens = (tokens: unknown): string => {
		const total = Number(tokens);
		if (!Number.isFinite(total) || total <= 0) return '';
		return `${Math.round(total)} tok`;
	};

	public thinkHeaderLabel = (msg: any): string => {
		if (msg?.streamingState === 'thinking' && msg?.thinkingStartedAt) {
			const s = Math.max(0.1, (this.thinkingNowMs.value - Number(msg.thinkingStartedAt)) / 1000).toFixed(1);
			return this.t('chat.thinkingLive', { s });
		}
		if (msg?.thinkingMs && Number(msg.thinkingMs) > 0) {
			const s = (Number(msg.thinkingMs) / 1000).toFixed(1);
			return this.t('chat.thoughtDone', { s });
		}
		return this.t('chat.thinking');
	};

	public shouldThinkOpen = (msg: any): true | undefined => {
		// 仅在实时流式思考/等待正文阶段自动展开；完成后（含中间纯工具轮）默认折叠
		if (msg?.streamingState === 'thinking') return true;
		if (msg?.streamingState && !String(msg?.content || '').trim()) return true;
		return undefined;
	};

	public shouldShowBubble = (msg: any, meta: TurnMeta): boolean => {
		if (msg?.isError) return true;
		if (String(msg?.content || '').trim()) return true;
		// 纯工具中间轮或已结束无正文步骤，不渲染空气泡
		if (!msg?.streamingState) return !msg?.reasoning && meta.isTurnStart && meta.isTurnEnd;
		return false;
	};

	public isToolRunning = (msg: any): boolean =>
		Array.isArray(msg?.toolCalls) && msg.toolCalls.some((tc: any) => tc?.status === 'executing');

	public hasToolError = (msg: any): boolean =>
		Array.isArray(msg?.toolCalls) && msg.toolCalls.some((tc: any) => tc?.status === 'error');

	public toolSummaryLabel = (msg: any): string => {
		const calls = Array.isArray(msg?.toolCalls) ? msg.toolCalls : [];
		if (calls.length === 1 && calls[0]?.label) {
			return String(calls[0].label);
		}
		return this.isToolRunning(msg)
			? this.t('chat.toolsRunning', { n: calls.length })
			: this.t('chat.toolsDone', { n: calls.length });
	};

	public copyTurnAnswer = async (meta: TurnMeta) => {
		if (meta.turnCopyIndex < 0) return;
		const target = this.props.messages[meta.turnCopyIndex];
		if (!target) return;
		await this.copyMessage(target, meta.turnCopyIndex);
	};

	public bindThinkBody = (index: number, el: unknown) => {
		if (el instanceof HTMLElement) {
			this.thinkBodies.set(index, el);
			return;
		}
		this.thinkBodies.delete(index);
		this.thinkPrimed.delete(index);
	};

	private captureThinkFollowFlags(force = false) {
		const flags = new Map<number, boolean>();
		this.thinkBodies.forEach((node, index) => {
			if (!node.isConnected) return;
			const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
			flags.set(index, force || !this.thinkPrimed.has(index) || distance < THINK_FOLLOW_PX);
		});
		return flags;
	}

	private applyThinkFollow(flags: Map<number, boolean>) {
		flags.forEach((follow, index) => {
			if (!follow) return;
			const node = this.thinkBodies.get(index);
			if (!node?.isConnected) return;
			node.scrollTop = node.scrollHeight;
			this.thinkPrimed.add(index);
		});
	}

	private markProgrammaticScroll() {
		this.isProgrammaticScroll = true;
		if (this.programmaticResetTimer !== null) clearTimeout(this.programmaticResetTimer);
		this.programmaticResetTimer = window.setTimeout(() => {
			this.isProgrammaticScroll = false;
			this.programmaticResetTimer = null;
		}, 60);
	}

	private performInstantScrollToBottom() {
		const el = this.chatBody.value;
		if (!el) return;
		this.markProgrammaticScroll();
		el.scrollTop = el.scrollHeight;
		this.lastScrollTop = el.scrollTop;
		this.showScrollFab.value = false;
		this.unseenCount.value = 0;
		this.scrolledFromTop.value = el.scrollTop > 4;
	}

	public scrollToBottom = (force = false, forceThink = false) => {
		if (force) {
			this.isPinnedToBottom = true;
			this.showScrollFab.value = false;
			this.unseenCount.value = 0;
		}
		const thinkFlags = this.captureThinkFollowFlags(forceThink);
		void nextTick(() => {
			if (force || this.isPinnedToBottom) {
				this.performInstantScrollToBottom();
			}
			this.applyThinkFollow(thinkFlags);
		});
	};

	public scrollToLatest = (smooth = true) => {
		this.isPinnedToBottom = true;
		this.showScrollFab.value = false;
		this.unseenCount.value = 0;
		const thinkFlags = this.captureThinkFollowFlags(true);
		void nextTick(() => {
			const el = this.chatBody.value;
			if (el) {
				if (smooth && typeof el.scrollTo === 'function') {
					this.markProgrammaticScroll();
					el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
				} else {
					this.performInstantScrollToBottom();
				}
			}
			this.applyThinkFollow(thinkFlags);
		});
	};

	public onScroll = () => {
		const el = this.chatBody.value;
		if (!el) return;
		const currentTop = el.scrollTop;
		const distance = el.scrollHeight - currentTop - el.clientHeight;
		const nearBottom = distance <= PIN_BOTTOM_PX;
		this.scrolledFromTop.value = currentTop > 4;

		if (nearBottom) {
			this.isPinnedToBottom = true;
			this.showScrollFab.value = false;
			this.unseenCount.value = 0;
		} else if (!this.isProgrammaticScroll && currentTop < this.lastScrollTop - 2) {
			// 仅当用户主动向上滚时解除粘底，流式撑高 scrollHeight 不会误触
			this.isPinnedToBottom = false;
			this.showScrollFab.value = true;
		} else {
			this.showScrollFab.value = !this.isPinnedToBottom;
		}
		this.lastScrollTop = currentTop;
	};

	public needDayDivider = (index: number) => {
		const cur = this.props.messages[index]?.time;
		if (!cur) return false;
		if (index === 0) return true;
		const prev = this.props.messages[index - 1]?.time;
		if (!prev) return false;
		return new Date(cur).toDateString() !== new Date(prev).toDateString();
	};

	public dayLabel = (ts: any) => {
		const d = new Date(Number(ts) || 0);
		if (Number.isNaN(d.getTime())) return '';
		const today = new Date();
		const yesterday = new Date(today.getTime() - 86400000);
		if (d.toDateString() === today.toDateString()) return this.t('chat.today');
		if (d.toDateString() === yesterday.toDateString()) return this.t('chat.yesterday');
		return this.t('chat.monthDay', { m: d.getMonth() + 1, d: d.getDate() });
	};

	public canRegenerateTurn = (index: number, meta: TurnMeta) => {
		if (this.props.isLoading || !meta.isTurnEnd || index === 0) return false;
		if (index !== this.props.messages.length - 1) return false;
		return this.props.messages.some((m: any) => m.role === 'user' && !m.isQuickCommand);
	};

	public startEdit = (msg: any, index: number) => {
		if (this.props.isLoading) return;
		this.editingIndex.value = index;
		this.editingText.value = String(msg?.content || '');
		void nextTick(() => {
			const raw = this.editTextareaRef.value;
			const textarea = Array.isArray(raw) ? raw[0] : raw;
			textarea?.focus();
		});
	};

	public cancelEdit = () => {
		this.editingIndex.value = -1;
		this.editingText.value = '';
	};

	public commitEdit = (index: number) => {
		const content = this.editingText.value.trim();
		if (!content) return;
		this.cancelEdit();
		this.emit('edit-resend', { index, content });
	};

	public onEditKeydown = (event: KeyboardEvent, index: number) => {
		if (event.key === 'Escape') {
			event.stopPropagation();
			this.cancelEdit();
			return;
		}
		if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
			event.preventDefault();
			this.commitEdit(index);
		}
	};

	public copyMessage = async (msg: any, index: number) => {
		const raw = String(msg?.content || '');
		const text =
			msg?.role === 'assistant'
				? raw.replace(/<think>[\s\S]*?<\/think>/g, '').trim() || raw
				: raw;
		try {
			await navigator.clipboard.writeText(text);
			this.copiedIndex.value = index;
			if (this.copiedTimer) clearTimeout(this.copiedTimer);
			this.copiedTimer = setTimeout(() => {
				this.copiedIndex.value = -1;
				this.copiedTimer = null;
			}, 1500);
		} catch {
			/* clipboard 不可用时静默忽略 */
		}
	};
}
