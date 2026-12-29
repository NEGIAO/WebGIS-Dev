/**
 * 功能名称：地名联想搜索（服务源可切换 + 分页 + 配额反推）
 * 日    期：2026/11/13（范式化改造）
 * 说    明：输入 500ms 防抖后检索；服务源切换即时重查并持久化；
 *          搜索消耗由 /me 配额差值反推（搜索与 /me 共用同一配额池）。
 */
import { computed, defineComponent, onBeforeUnmount, onMounted, ref, watch, type ExtractPropTypes, type PropType, type SetupContext } from 'vue';
import { useLocale } from '@common/app/useLocale';
import { useMessage } from '@common/shell/useMessage';
import { isAuthenticated } from '@common/user/services/auth';
import { getGuestToken } from '@common/user/services/guestTokenStore';
import {
	Check as CheckIcon,
	ChevronDown as ChevronDownIcon,
	ChevronLeft as ChevronLeftIcon,
	ChevronRight as ChevronRightIcon,
	ChevronUp as ChevronUpIcon,
	Copy as CopyIcon,
	MapPin as MapPinIcon,
	MapPinOff as MapPinOffIcon,
	Search as SearchIcon,
	X as ClearIcon,
} from '@lucide/vue';
import { globalAbortManager } from '@common/utils/abortManager';
import { ensureApiQuota, fetchQuotaSnapshot } from '@/api/quotaGuard';

// 一、Emits
type EmitsType = ['select-result'];

// 二、Props
const propDefine = {
	fetcher: { type: Function as PropType<any>, required: true },
	/** 空串时按当前界面语言取 search.searchPlaceholder */
	placeholder: { type: String, default: '' },
	pageSize: { type: Number, default: 10 },
	storageKey: { type: String, default: '' },
	defaultService: { type: String, default: 'amap' },
	/** 外部传入服务列表优先；为空时按当前界面语言构建默认服务列表 */
	services: {
		type: Array as PropType<any[]>,
		default: () => [],
	},
} as const;

export type LocationSearchProps = ExtractPropTypes<typeof propDefine>;

// 三、组件注册入口
export default defineComponent({
	name: 'LocationSearch',
	components: {
		SearchIcon,
		ClearIcon,
		ChevronDownIcon,
		ChevronUpIcon,
		ChevronLeftIcon,
		ChevronRightIcon,
		CheckIcon,
		MapPinIcon,
		MapPinOffIcon,
		CopyIcon,
	},
	props: propDefine,
	emits: ['select-result'],
	setup(props, ctx) {
		return new Instance(props, ctx);
	},
});

// 四、组件实例
export class Instance {
	public emit!: (event: 'select-result', ...args: any[]) => void;
	public t!: (key: string, params?: Record<string, any>) => string;

	public rootRef = ref<HTMLElement | null>(null);
	public searchInputRef = ref<HTMLInputElement | null>(null);
	public keywords = ref('');
	public page = ref(1);
	public loading = ref(false);
	public searched = ref(false);
	public resultsExpanded = ref(false);
	public selectedResultKey = ref('');
	public items = ref<any[]>([]);
	public total = ref(0);
	public service = ref('');
	public showServiceMenu = ref(false);
	public copiedPoiId = ref('');

	// 搜索扣费状态：本次消耗由 /me 配额差值实时反推，剩余为当日可用额度
	public lastSearchCost = ref(0);
	public quotaRemaining = ref('—');
	public quotaUsed = ref<number | null>(null);

	private message: ReturnType<typeof useMessage>;
	private debounceTimer: ReturnType<typeof setTimeout> | null = null;
	private copyResetTimer: ReturnType<typeof setTimeout> | null = null;
	private hasStoredService = false;
	/** 检索代次：清空/新检索时递增，用于丢弃过期响应并避免旧请求复位新请求的 loading */
	private searchSeq = 0;

	constructor(
		private props: LocationSearchProps,
		private ctx: SetupContext<EmitsType>
	) {
		const { t } = useLocale();
		this.t = t;
		this.message = useMessage();
		this.emit = this.ctx.emit;
		this.service.value = this.props.defaultService;
		this.init();
	}

	//#region props 透传

	get fetcher() {
		return this.props.fetcher;
	}
	get pageSize() {
		return this.props.pageSize;
	}
	get storageKey() {
		return this.props.storageKey;
	}
	get defaultService() {
		return this.props.defaultService;
	}
	/** 默认搜索服务列表（跟随界面语言） */
	public defaultServiceOptions = computed(() => [
		{ value: 'amap', label: this.t('search.providersRecommended.amap'), shortLabel: this.t('search.providerShort.amap'), desc: this.t('search.providerDesc.amap') },
		{ value: 'tianditu', label: this.t('search.providers.tianditu'), shortLabel: this.t('search.providerShort.tianditu'), desc: this.t('search.providerDesc.tianditu') },
		{ value: 'nominatim', label: this.t('search.providers.nominatim'), shortLabel: this.t('search.providerShort.nominatim'), desc: this.t('search.providerDesc.nominatim') },
	]);
	/**
	 * 搜索框占位文案：优先外部传入，否则随界面语言取 i18n 文案。
	 * 必须是 own 字段（computed）而非原型 getter：模板里的 `placeholder` 会命中同名 prop（props 是 own 属性），
	 * 原型 getter 不在 Vue 的 setupState own-key 查找范围内，会被空串 prop 遮蔽。
	 */
	public placeholderText = computed(() => this.props.placeholder || this.t('search.searchPlaceholder'));
	/** 检索服务选项（own computed，理由同上：不能与 `services` prop 同名） */
	public serviceList = computed(() => {
		const provided = this.props.services;
		return Array.isArray(provided) && provided.length ? provided : this.defaultServiceOptions.value;
	});

	//#endregion

	//#region 派生

	public totalPages = computed(() => {
		const totalVal = Number(this.total.value || 0);
		const pageSize = Math.max(1, Number(this.props.pageSize || 10));
		return Math.max(1, Math.ceil(totalVal / pageSize));
	});

	/** 是否存在可重新展开的本地缓存结果 */
	public hasCachedResults = computed(() => {
		if (this.loading.value) return false;
		if (!String(this.keywords.value || '').trim()) return false;
		return this.searched.value || this.items.value.length > 0;
	});

	/** 是否展示结果面板（空态 / 结果卡片 / 分页） */
	public showResultsPanel = computed(() => {
		if (this.loading.value || !this.resultsExpanded.value) return false;
		return this.searched.value || this.items.value.length > 0;
	});

	/** 当前选中的搜索服务源完整配置 */
	public currentServiceOption = computed(() => {
		const options = this.serviceList.value;
		return (
			options.find((item: any) => item.value === this.service.value) ||
			options[0] || { value: this.service.value, label: this.service.value }
		);
	});

	/** 搜索条胶囊内展示的服务源短名称 */
	public currentServiceShortLabel = computed(() => {
		const option = this.currentServiceOption.value;
		if (option?.shortLabel) return String(option.shortLabel);
		const raw = String(option?.label || option?.value || '');
		const stripped = raw.replace(/[（(][^）)]*[）)]/g, '').trim();
		return stripped || raw;
	});

	//#endregion

	//#region 生命周期

	private init() {
		// 输入防抖 500ms；清空时立即收起结果
		watch(this.keywords, (val) => {
			this.clearDebounceTimer();
			if (!String(val || '').trim()) {
				this.searchSeq += 1;
				globalAbortManager.abort('location-search');
				this.loading.value = false;
				this.items.value = [];
				this.total.value = 0;
				this.searched.value = false;
				this.resultsExpanded.value = false;
				this.selectedResultKey.value = '';
				return;
			}
			this.debounceTimer = setTimeout(() => {
				this.runSearch(1);
			}, 500);
		});

		// 未手动固化服务源时，跟随宿主默认服务源（如国内高德 / 海外 Nominatim）同步
		watch(
			() => this.props.defaultService,
			(nextDefault) => {
				if (this.hasStoredService || !nextDefault) return;
				if (this.serviceList.value.some((item: any) => item.value === nextDefault)) {
					this.service.value = nextDefault;
				}
			}
		);

		onMounted(() => {
			if (this.props.storageKey) {
				try {
					const val = window.localStorage.getItem(this.props.storageKey);
					if (val && this.serviceList.value.some((item: any) => item.value === val)) {
						this.service.value = val;
						this.hasStoredService = true;
					}
				} catch {
					/* localStorage 读取失败 */
				}
			}
			// 捕获阶段监听全局 pointerdown 与 focusin：即使其它控件调用 @click.stop（如底图选择器），
			// 点击别处或 Tab 切走焦点也能立即隐藏搜索浮层避免遮挡视图
			document.addEventListener('pointerdown', this.handleOutsidePointerDown, true);
			document.addEventListener('focusin', this.handleOutsideFocusIn, true);
			this.refreshQuota();
		});

		onBeforeUnmount(() => {
			this.searchSeq += 1;
			globalAbortManager.abort('location-search');
			this.loading.value = false;
			this.clearDebounceTimer();
			if (this.copyResetTimer) {
				clearTimeout(this.copyResetTimer);
				this.copyResetTimer = null;
			}
			document.removeEventListener('pointerdown', this.handleOutsidePointerDown, true);
			document.removeEventListener('focusin', this.handleOutsideFocusIn, true);
		});
	}

	//#endregion

	//#region 检索

	private clearDebounceTimer() {
		if (!this.debounceTimer) return;
		clearTimeout(this.debounceTimer);
		this.debounceTimer = null;
	}

	public runSearch = async (targetPage = 1) => {
		const q = String(this.keywords.value || '').trim();
		if (!q) {
			this.items.value = [];
			this.total.value = 0;
			this.searched.value = false;
			this.resultsExpanded.value = false;
			this.selectedResultKey.value = '';
			return;
		}

		// V3.7.27：计费调用前先判断额度是否够用（只读快照，20s 缓存）。
		// 额度不足时直接弹「登录提升额度」警告并中止——不再发一次注定被 402
		// 拦截的请求，也避免用户对着「地点搜索失败」反复重试。
		// 先置 loading：预检本身是一次网络请求，不能让界面在这段时间里毫无反馈。
		const seq = ++this.searchSeq;
		this.showServiceMenu.value = false;
		this.resultsExpanded.value = true;
		this.loading.value = true;
		if (targetPage === 1) {
			this.selectedResultKey.value = '';
		}
		const quotaOk = await ensureApiQuota();
		// 等待配额期间被清空/新检索取代：丢弃本轮，避免过期流程覆盖或复位新状态
		if (seq !== this.searchSeq) return;
		if (!quotaOk) {
			this.items.value = [];
			this.total.value = 0;
			this.searched.value = false;
			this.resultsExpanded.value = false;
			this.loading.value = false;
			return;
		}

		this.searched.value = true;
		this.page.value = targetPage;

		// 搜索前快照当日已用额度，用于最终用差值反推本次搜索的真实消耗
		const preSearchUsed = this.quotaUsed.value;

		try {
			// 使用 AbortManager：新搜索自动 abort 上一次，释放浏览器连接槽位
			const result: any = await globalAbortManager.run('location-search', (signal: AbortSignal) =>
				this.props.fetcher({
					service: this.service.value,
					keywords: q,
					page: targetPage,
					pageSize: this.props.pageSize,
					signal,
				})
			);
			if (seq !== this.searchSeq) return;
			this.items.value = Array.isArray(result?.items) ? result.items : [];
			this.total.value = Number(result?.total || 0);
		} catch (error: any) {
			// AbortError 表示被新请求取代，静默忽略
			if (seq !== this.searchSeq || error?.name === 'AbortError') return;
			// V3.7.27：平台配额耗尽（402）由拦截器/API 层已弹「登录提额」提示，
			// 此处不再叠加「地点搜索失败，请稍后重试」——那句泛化文案曾掩盖真实的
			// 额度耗尽原因，误导用户反复重试（重试对额度耗尽无意义）。
			if (!error?.isQuotaExceeded) {
				this.message.warning(this.t('search.searchFailed'));
			}
			this.items.value = [];
			this.total.value = 0;
		} finally {
			// 仅本轮仍是最新检索时收尾：避免被取代的旧请求把新请求的 loading 提前复位
			if (seq === this.searchSeq) {
				this.loading.value = false;
				await this.refreshQuota();
				// 用 /me 配额差值反推本次搜索消耗
				if (preSearchUsed != null && this.quotaUsed.value != null) {
					this.lastSearchCost.value = Math.max(0, this.quotaUsed.value - preSearchUsed);
				}
			}
		}
	};

	/**
	 * 刷新当日额度快照。
	 *
	 * 支持登录用户与持游客签名 token 的访客；无任何凭证时跳过避免触发 401。
	 * V3.7.27：改走 `fetchQuotaSnapshot(true)`，与搜索前置预检共用同一份缓存，
	 * 避免同一次搜索打两次 /auth/me。
	 */
	public refreshQuota = async () => {
		if (!isAuthenticated() && !getGuestToken()) return;
		try {
			const snapshot = await fetchQuotaSnapshot(true);
			if (!snapshot) return;
			this.quotaRemaining.value = snapshot.remaining == null ? '∞' : String(snapshot.remaining);
			this.quotaUsed.value = snapshot.used == null ? null : Number(snapshot.used);
		} catch {
			// 配额查询失败不影响搜索功能
		}
	};

	//#endregion

	//#region 交互

	public toggleServiceMenu = () => {
		this.showServiceMenu.value = !this.showServiceMenu.value;
	};

	public handleSubmit = () => {
		const q = String(this.keywords.value || '').trim();
		if (!q) {
			this.items.value = [];
			this.total.value = 0;
			this.searched.value = false;
			this.resultsExpanded.value = false;
			this.selectedResultKey.value = '';
			this.searchInputRef.value?.focus?.();
			return;
		}
		this.clearDebounceTimer();
		this.runSearch(1);
	};

	public handleServicePick = (nextService: string) => {
		this.hasStoredService = true;
		this.service.value = nextService;
		this.showServiceMenu.value = false;
		if (this.props.storageKey) {
			try {
				window.localStorage.setItem(this.props.storageKey, nextService);
			} catch {
				/* localStorage 写入失败 */
			}
		}
		this.clearDebounceTimer();
		if (String(this.keywords.value || '').trim()) {
			this.runSearch(1);
		}
	};

	/** 点击外部或焦点转移到组件外时，立即隐藏服务源菜单与搜索结果浮层 */
	private dismissTransientPanels = (event?: Event) => {
		const target = event?.target as Node | null;
		if (target && this.rootRef.value?.contains(target)) return;
		this.showServiceMenu.value = false;
		if (!this.loading.value && this.resultsExpanded.value) {
			this.resultsExpanded.value = false;
		}
	};

	public handleOutsidePointerDown = (event: Event) => {
		this.dismissTransientPanels(event);
	};

	public handleOutsideFocusIn = (event: FocusEvent) => {
		this.dismissTransientPanels(event);
	};

	public handleOutsideClick = (event: MouseEvent) => {
		this.dismissTransientPanels(event);
	};

	/** 手动折叠结果列表（保留关键词与缓存） */
	public collapseResultsPanel = () => {
		this.showServiceMenu.value = false;
		if (!this.loading.value) {
			this.resultsExpanded.value = false;
		}
		this.blurSearchFocus();
	};

	public changePage = (nextPage: number) => {
		if (nextPage < 1 || nextPage > this.totalPages.value) return;
		this.runSearch(nextPage);
	};

	/** 生成单条搜索结果的稳定标识（用于保留上次点选高亮） */
	public getResultKey = (item: any, index: number): string => {
		const base = this.resolvePoiId(item) || String(item?.name || item?.display_name || '').trim();
		return `${this.page.value}:${base}:${index}`;
	};

	/** 判断结果项是否为最近一次点击项 */
	public isResultSelected = (item: any, index: number): boolean => {
		return Boolean(this.selectedResultKey.value) && this.selectedResultKey.value === this.getResultKey(item, index);
	};

	/** 将浏览器焦点从搜索组件内部移出，避免结果关闭后仍停留在输入焦点 */
	private blurSearchFocus() {
		this.searchInputRef.value?.blur?.();
		if (typeof document !== 'undefined') {
			const active = document.activeElement;
			if (active instanceof HTMLElement && this.rootRef.value?.contains(active)) {
				active.blur();
			}
		}
	}

	/** 选中结果后立即定位并自动折叠剩余结果、移出搜索框焦点（保留关键词与本地结果缓存） */
	public handleSelectResult = (item: any, index = 0) => {
		this.emit('select-result', { ...(item || {}), _service: this.service.value });
		this.selectedResultKey.value = this.getResultKey(item, index);
		this.resultsExpanded.value = false;
		this.showServiceMenu.value = false;
		this.blurSearchFocus();
	};

	/** 再次聚焦或点击搜索框时，直接展开已有缓存结果（不重新发请求） */
	public expandCachedResults = () => {
		this.showServiceMenu.value = false;
		if (this.hasCachedResults.value) {
			this.resultsExpanded.value = true;
		}
	};

	public handleInputFocus = () => {
		this.expandCachedResults();
	};

	public handleInputClick = () => {
		this.expandCachedResults();
	};

	/** Esc 快捷键收起结果并移出搜索焦点 */
	public handleCollapseShortcut = () => {
		this.showServiceMenu.value = false;
		if (!this.loading.value) {
			this.resultsExpanded.value = false;
		}
		this.blurSearchFocus();
	};

	/** 一键清空搜索关键词与缓存结果 */
	public clearSearch = () => {
		this.searchSeq += 1;
		this.clearDebounceTimer();
		globalAbortManager.abort('location-search', 'search-cleared');
		this.keywords.value = '';
		this.items.value = [];
		this.total.value = 0;
		this.page.value = 1;
		this.searched.value = false;
		this.loading.value = false;
		this.resultsExpanded.value = false;
		this.selectedResultKey.value = '';
		this.showServiceMenu.value = false;
		this.searchInputRef.value?.focus?.();
	};

	//#endregion

	//#region POI ID

	public resolvePoiId = (item: any) => {
		return String(item?.id ?? item?.poiid ?? '').trim();
	};

	/** 格式化高德周边等结果携带的米级距离 */
	public formatDistance = (item: any): string => {
		const raw = Number(item?.distance);
		if (!Number.isFinite(raw) || raw < 0) return '';
		if (raw >= 1000) return `${(raw / 1000).toFixed(1)} km`;
		return `${Math.round(raw)} m`;
	};

	public copyPoiId = async (item: any) => {
		const poiId = this.resolvePoiId(item);
		if (!poiId) {
			this.message.warning(this.t('search.noPoiId'));
			return;
		}

		try {
			if (navigator?.clipboard?.writeText) {
				await navigator.clipboard.writeText(poiId);
			} else {
				const textarea = document.createElement('textarea');
				textarea.value = poiId;
				textarea.style.position = 'fixed';
				textarea.style.opacity = '0';
				document.body.appendChild(textarea);
				textarea.focus();
				textarea.select();
				document.execCommand('copy');
				document.body.removeChild(textarea);
			}
			this.copiedPoiId.value = poiId;
			if (this.copyResetTimer) clearTimeout(this.copyResetTimer);
			this.copyResetTimer = setTimeout(() => {
				if (this.copiedPoiId.value === poiId) this.copiedPoiId.value = '';
			}, 1500);
			this.message.success(this.t('search.copyPoiIdSuccess', { id: poiId }));
		} catch {
			this.message.error(this.t('search.copyPoiIdFailed'));
		}
	};

	//#endregion
}
