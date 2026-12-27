import ThemedSelect from '@common/ui/ThemedSelect.vue';
import UiTabs from '@common/ui/UiTabs.vue';
import AccordionCard from '@common/ui/AccordionCard.vue';
/**
 * 功能名称：底图下载面板
 * 日    期：2026/11/13（范式化改造）
 * 说    明：底图下载依赖主后端 /api/download/*（V3.7.28 恢复）。本地走同源 vite proxy，线上走 HF URL。
 */
import { computed, defineComponent, onBeforeUnmount, onMounted, ref, watch, type ExtractPropTypes, type SetupContext } from 'vue';
import { AlertCircle, ChevronLeft, Copy, Download, Image as ImageIcon, Search as SearchIcon } from '@lucide/vue';
import { apiDownloadCancelTask, apiDownloadTaskFile } from '@/api/download';
import { apiEstimateDownloadCost } from '@/api/backend/admin';
import { useMessage } from '@common/shell/useMessage';
import { useLocale } from '@common/app/useLocale';
import { useDownloadStore } from '@common/data-import/stores/useDownloadStore';
import { triggerBrowserDownload, triggerUrlDownload } from '@common/utils/browserDownload';
import { DOWNLOAD_SERVICE_BASE_URL } from '@/config/publicRuntime';
import { copyToClipboard } from '@common/utils/clipboard';
import { resolvePresetTemplate } from '@common/data-import/utils/basemapTemplate';
import { getActiveMapEngineAdapter } from '@common/map-adapter';
import { BASEMAP_OPTIONS, createLayerConfigs } from '@/constants';
import { getRuntimeMapTokensSync, loadRuntimeMapTokens } from '@common/services/runtimeMapTokens';
import { registerPanelPort } from '@common/url-state/panelPort';
import { usePanelUrlStore } from '@common/url-state/stores/usePanelUrlStore';
import ExtentPicker from '@common/components/ExtentPicker.vue';
import MyDownloadTasks from './MyDownloadTasks.vue';

// 一、Emits
type EmitsType = ['close'];

// 二、Props
const propDefine = {
	visible: { type: Boolean, default: true },
} as const;

export type MapDownloaderProps = ExtractPropTypes<typeof propDefine>;

/** 前端可视化模式倒计时初值（30 分钟） */
const INITIAL_SECONDS = 1800;

// 三、组件注册入口
export default defineComponent({
	name: 'MapDownloader',
	components: {
        AccordionCard,
        ThemedSelect,
        UiTabs, ExtentPicker, MyDownloadTasks, AlertCircle, ChevronLeft, Copy, Download, ImageIcon, SearchIcon },
	props: propDefine,
	emits: ['close'],
	setup(props, ctx) {
		return new Instance(props, ctx);
	},
});

// 四、组件实例
export class Instance {
	/** 模板直接调用的 emit（对应原 <script setup> 中 defineEmits 的返回值） */
	public emit!: SetupContext<EmitsType>['emit'];
	public activeTab = ref('config');
	public extentPickerRef = ref<{ hideOverlay?: () => void } | null>(null);

	// ── 下载配额 ──
	public quotaRemaining = ref<number | null>(null);
	public quotaCost = ref<number | null>(null);
	public quotaChecking = ref(false);

	// ── 倒计时（progressive 模式） ──
	public timeLeft = ref(INITIAL_SECONDS);
	public timer = ref<ReturnType<typeof setInterval> | null>(null);

	// ── 传输状态 ──
	public transferState = ref({ active: false, downloaded: 0, total: 0, progress: 0, error: '' });
	public lastTransferredTaskId = ref('');

	// ── 底图预设 ──
	public selectedPreset = ref('');
	public useCustomBasemapName = ref(false);
	public layerConfigVersion = ref(0);
	public layerConfigs: any[] = [];
	public layerConfigMap = new Map<string, any>();

	// ── 任务查询 ──
	public lookupTaskId = ref('');

	/** 下载 store（模板大量直读 store.*，整体暴露） */
	public store: ReturnType<typeof useDownloadStore>;

	public t!: (key: string, params?: Record<string, any>) => string;
	private message: ReturnType<typeof useMessage>;

	/** 运行时地图 token（随运行时配置刷新） */
	private tiandituTk: string;
	private ovitalTdtkey: string;
	private henuArcgisToken: string;
	/** 前端可视化下载的中断句柄 */
	private abortController: AbortController | null = null;

	constructor(
		private props: MapDownloaderProps,
		private ctx: SetupContext<EmitsType>
	) {
		this.emit = this.ctx.emit;
		this.message = useMessage();
		const { t } = useLocale();
		this.t = t;
		this.store = useDownloadStore();

		const tokens = getRuntimeMapTokensSync();
		this.tiandituTk = tokens.tiandituTk;
		this.ovitalTdtkey = tokens.ovitalTdtkey;
		this.henuArcgisToken = tokens.henuArcgisToken;
		this.layerConfigs = createLayerConfigs(this.tiandituTk, this.ovitalTdtkey, '', this.henuArcgisToken);
		this.layerConfigMap = new Map(this.layerConfigs.map((item: any) => [item.id, item]));

		this.init();
	}

	get visible() {
		return this.props.visible;
	}

	//#region 派生

	public countdownText = computed(() => {
		if (this.timeLeft.value <= 0) return this.t('mapDownload.timedOut');
		const minutes = Math.floor(this.timeLeft.value / 60);
		const seconds = this.timeLeft.value % 60;
		return this.t('mapDownload.countdown', { m: minutes, s: String(seconds).padStart(2, '0') });
	});

	/** 可下载底图预设：能解析出 {z}/{x}/{y} 模板，或本身是自定义 URL */
	public tilePresets = computed(() => {
		const sourceOptions = this.layerConfigVersion.value >= 0 ? BASEMAP_OPTIONS : [];
		return sourceOptions
			.map((option: any) => {
				const template = resolvePresetTemplate(option.value, this.layerConfigMap);
				const isCustom = option.value === 'custom';
				const downloadable = isCustom || Boolean(template);
				return { id: option.value, label: option.label, template, downloadable, isCustom };
			})
			.filter((preset: any) => (preset.downloadable || preset.isCustom) && preset.id !== 'local_tiles_preset');
	});

	public activePreset = computed(() => this.tilePresets.value.find((item: any) => item.id === this.selectedPreset.value));
	public isCustomPreset = computed(() => this.activePreset.value?.isCustom || !this.activePreset.value?.template);

	public activePresetHint = computed(() => {
		if (!this.activePreset.value) return '';
		if (this.activePreset.value.isCustom) return this.t('mapDownload.customUrlHint');
		if (!this.activePreset.value.template) return this.t('mapDownload.basemapNotExportable');
		return '';
	});

	public statusText = computed(() => {
		if (this.transferState.value.active) return this.t('mapDownload.transferring');
		if (this.transferState.value.error) return this.t('mapDownload.transferFailed');

		const statusMap: Record<string, string> = {
			idle: this.t('mapDownload.statusIdle'),
			pending: this.t('mapDownload.statusPending'),
			downloading: this.t('mapDownload.statusDownloading'),
			stitching: this.t('mapDownload.statusStitching'),
			success: this.t('mapDownload.statusSuccess'),
			cancelled: this.t('mapDownload.statusCancelled'),
			expired: this.t('mapDownload.statusExpired'),
			failed: this.t('mapDownload.statusFailed'),
		};
		return statusMap[this.store.status] || this.store.status;
	});

	public statusClass = computed(() => {
		if (this.transferState.value.active) return 'status-transferring';
		if (this.transferState.value.error) return 'status-failed';
		return `status-${this.store.status}`;
	});

	public progressWidth = computed(() => `${Math.min(100, Math.max(0, this.store.progress))}%`);
	public progressLabel = computed(() => `${Math.round(this.store.progress)}%`);

	/** 实时配额消耗：下载中按已处理瓦片比例实时计算，空闲时显示后端估算值 */
	public currentQuotaCost = computed(() => {
		if (this.quotaCost.value === null || this.quotaCost.value <= 0) return null;
		if (this.store.isRunning && this.store.tileCount > 0 && this.store.tilesDownloaded > 0) {
			const ratio = this.store.tilesDownloaded / this.store.tileCount;
			return Math.max(1, Math.round(this.quotaCost.value * ratio));
		}
		return this.quotaCost.value;
	});

	public displayLastError = computed(() => this.resolveStoreText(this.store.lastError));
	public displayStoreMessage = computed(() => this.resolveStoreText(this.store.message));

	public expiresHint = computed(() => {
		if (!this.store.expiresAt && !this.store.expiresInSeconds) return '';
		if (this.store.isExpired) return this.t('mapDownload.taskExpired');
		if (this.store.expiresInSeconds > 0) {
			const minutes = Math.max(1, Math.ceil(this.store.expiresInSeconds / 60));
			return this.t('mapDownload.taskExpiresIn', { minutes });
		}
		return '';
	});

	//#endregion

	//#region 进度坞派生（纯展示，不改任务行为）

	/** 前端可视化传输阶段是否展示：仅 progressive 模式且已有传输状态 */
	public showTransferStage = computed(
		() =>
			this.store.downloadMode === 'progressive' &&
			(this.transferState.value.active || this.transferState.value.total > 0 || this.transferState.value.error !== '')
	);

	/** 进度坞可见条件：后端任务、提交中、前端传输，或提交失败（失败原因需就地可见） */
	public showTaskDock = computed(
		() =>
			Boolean(this.store.taskId) ||
			this.store.isSubmitting ||
			this.showTransferStage.value ||
			(this.store.status === 'failed' && this.displayLastError.value !== '')
	);

	public dockTone = computed(() => {
		if (this.transferState.value.error || this.store.status === 'failed' || this.store.status === 'expired') return 'tone-error';
		if (this.transferState.value.active || this.store.isRunning) return 'tone-active';
		if (this.store.status === 'success') return 'tone-success';
		return '';
	});

	/** 进度坞里的任务 ID 缩写（完整 ID 悬停可见，点击复制完整 ID） */
	public shortTaskId = computed(() => {
		const id = String(this.store.taskId || '');
		return id.length > 16 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
	});

	/** 后端文件就绪后的「立即下载」入口；传输阶段可见时由「重新下载」统一承接，避免同屏两个重复按钮 */
	public canDownloadNow = computed(
		() =>
			Boolean(this.store.taskId) && this.store.status === 'success' && this.store.fileReady && !this.showTransferStage.value
	);

	/** 传输阶段已结束（成功 / 失败 / 手动取消）后的重新下载入口 */
	public canRedownload = computed(
		() =>
			this.showTransferStage.value &&
			!this.transferState.value.active &&
			(this.store.status === 'success' || this.transferState.value.error !== '')
	);

	public hasBackendActions = computed(
		() => this.store.isPolling || (this.store.isRunning && Boolean(this.store.taskId)) || this.canDownloadNow.value
	);

	public hasTransferActions = computed(() => this.transferState.value.active || this.canRedownload.value);

	public transferBytesText = computed(() => {
		const { downloaded, total } = this.transferState.value;
		return total > 0
			? `${this.formatBytes(downloaded)} / ${this.formatBytes(total)}`
			: this.t('mapDownload.transferredComputing', { downloaded: this.formatBytes(downloaded) });
	});

	//#endregion

	//#region 范围与配额派生（纯展示，不改 store）

	/** BBox 跨度与有效性（空值按 NaN 处理，避免被当成 0 参与计算） */
	public bboxInfo = computed(() => {
		const { minLon, minLat, maxLon, maxLat } = this.store.bbox;
		const values = [minLon, minLat, maxLon, maxLat].map((value: any) =>
			value === '' || value === null || value === undefined ? Number.NaN : Number(value)
		);
		const finite = values.every((value: number) => Number.isFinite(value));
		const dx = finite ? Math.abs(values[2] - values[0]) : 0;
		const dy = finite ? Math.abs(values[3] - values[1]) : 0;
		return { finite, dx, dy, valid: finite && dx > 0 && dy > 0 };
	});

	public bboxError = computed(() => {
		const info = this.bboxInfo.value;
		if (!info.finite) return this.t('mapDownload.errBboxNumbers');
		if (!info.valid) return this.t('mapDownload.errBboxZeroArea');
		return '';
	});

	public quotaInsufficient = computed(
		() =>
			this.currentQuotaCost.value !== null &&
			this.quotaRemaining.value !== null &&
			this.currentQuotaCost.value > this.quotaRemaining.value
	);

	//#endregion

	//#region 生命周期

	/** 当前订阅的底图变更解绑函数（引擎切换时需先解绑再重订） */
	private unbindBasemapSync: (() => void) | null = null;
	private unbindPanelPort: (() => void) | null = null;

	/** 对齐真实底图；回填与列表初始化只更新表单，不反向触发地图切换。 */
	private syncBasemapSelection(id = getActiveMapEngineAdapter()?.getBasemap() || ''): void {
		const nextId = String(id || '').trim();
		if (this.tilePresets.value.some((item: any) => item.id === nextId)) {
			this.selectedPreset.value = nextId;
		}
	}

	/**
	 * 订阅当前活跃引擎的 basemap-change，把「地图侧切换」回灌到面板下拉。
	 * 引擎切换（2D↔3D）会重新注册适配器，故由 watch(adapter) 触发重订。
	 */
	private bindBasemapSync(): void {
		this.unbindBasemapSync?.();
		this.unbindBasemapSync = null;
		const adapter = getActiveMapEngineAdapter();
		if (!adapter) return;
		const handler = (payload: { id?: string } | undefined): void => {
			this.syncBasemapSelection(payload?.id);
		};
		adapter.on('basemap-change', handler);
		this.unbindBasemapSync = () => adapter.off('basemap-change', handler);
		this.syncBasemapSelection(adapter.getBasemap());
	}

	/**
	 * 正向同步：面板选择 → 地图切换（供实时预览瓦片效果）。
	 * 只影响「看什么」，不改变下载模板——任务仍按 selectedPreset 解析瓦片模板。
	 */
	private async pushBasemapToMap(id: string): Promise<void> {
		const nextId = String(id || '').trim();
		// 自定义 URL 没有预设 id 语义，无法映射为引擎底图，跳过
		if (!nextId || nextId === 'custom') return;
		const adapter = getActiveMapEngineAdapter();
		if (!adapter) return;
		// 与地图当前底图一致则无需下发（同时兜住回灌链路造成的重复切换）
		if (adapter.getBasemap() === nextId) return;
		try {
            if (!adapter.isReady()) throw new Error('Map engine is not ready');
			await adapter.setBasemap(nextId);
		} catch {
			// watcher/模板均不允许遗留未处理拒绝；失败后恢复实际底图选项。
			this.message.warning(`${this.t('mapDownload.basemapSource')}：${this.t('district.loadFailed')}`);
		} finally {
			if (getActiveMapEngineAdapter() === adapter) this.syncBasemapSelection(adapter.getBasemap());
		}
	}

	/** 仅用户选择向引擎下发；初始化、token 更新与反向事件不会调用此入口。 */
	public onPresetChange = async (value: string | number): Promise<void> => {
		this.selectedPreset.value = String(value);
		await this.pushBasemapToMap(String(value));
	};

	private init() {
		// 配额消耗跟随 estimatedTileCount 变化（而非 bbox 变化），保证时序一致
		watch(
			() => this.store.estimatedTileCount,
			() => this.estimateCurrentCost()
		);

		// 监听后端状态：任务成功后自动触发下载；终态时刷新配额与任务列表
		watch(
			() => this.store.status,
			(newStatus) => {
				if (
					newStatus === 'success' &&
					this.store.taskId &&
					!this.transferState.value.active &&
					this.lastTransferredTaskId.value !== this.store.taskId &&
					!this.transferState.value.error
				) {
					if (this.store.downloadMode === 'progressive') this.downloadFileToLocal();
					else this.browserManagedDownload(this.store.taskId);
				}
				if (['success', 'failed', 'cancelled'].includes(newStatus)) {
					this.loadDownloadQuota();
					this.store.fetchMyTasks();
				}
			}
		);

		watch(
			() => this.activeTab.value,
			(tab) => {
				if (tab === 'history') {
					this.store.fetchMyTasks();
				}
				const panelUrlStore = usePanelUrlStore();
				panelUrlStore.setNodeActive(
					tab === 'history' ? 'side.toolbox.download.tasks' : 'side.toolbox.download.config',
					true,
				);
			}
		);

		watch(
			() => [this.store.bbox.minLon, this.store.bbox.minLat, this.store.bbox.maxLon, this.store.bbox.maxLat, this.store.resolutionM, this.store.tileMode, this.store.zoomLevel],
			() => this.store.updateEstimatedTileCount()
		);

		watch(
			this.tilePresets,
			(list: any[]) => {
				if (!list.length) return;
				// custom 是用户独立填写的下载源，token 列表重建不能覆盖它。
				if (this.selectedPreset.value !== 'custom') this.syncBasemapSelection();
				if (this.selectedPreset.value && list.some((item) => item.id === this.selectedPreset.value)) return;
				// 优先对齐地图当前底图（双向绑定的另一半），其次才退回首个可下载项
				const mapId = getActiveMapEngineAdapter()?.getBasemap() || '';
				const preferred = list.find((item) => item.id === mapId)
					|| list.find((item) => item.downloadable)
					|| list[0];
				this.selectedPreset.value = preferred?.id || '';
			},
			{ immediate: true }
		);

		// immediate：初始预设由上面的 watch 写入时本 watch 尚未注册，不加会把首屏底图名留空
		watch(
			this.selectedPreset,
			(presetId) => {
				const preset: any = this.tilePresets.value.find((item: any) => item.id === presetId);
				if (preset && preset.template) this.store.setTileUrlTemplate(preset.template);
				if (!this.useCustomBasemapName.value) this.store.basemapName = preset?.label || '';
			},
			{ immediate: true }
		);

		// 底图双向绑定：适配器注册/切换后重建订阅
		watch(() => getActiveMapEngineAdapter(), () => this.bindBasemapSync(), { immediate: true });

		onMounted(async () => {
			const panelUrlStore = usePanelUrlStore();
			const applyDownloadClaim = (ids: string[]) => {
				if (ids.includes('side.toolbox.download.tasks')) this.activeTab.value = 'history';
				else if (ids.includes('side.toolbox.download.config')) this.activeTab.value = 'config';
			};
			this.unbindPanelPort = registerPanelPort('side.toolbox.download.', applyDownloadClaim);
			const claimed = panelUrlStore.claimByPrefix('side.toolbox.download.');
			if (claimed.length > 0) applyDownloadClaim(claimed);

			this.loadDownloadQuota();
			const tokens: any = await loadRuntimeMapTokens();
			this.refreshLayerConfigs(tokens?.tiandituTk, tokens?.ovitalTdtkey, tokens?.henuArcgisToken);
			this.store.fetchMyTasks();
			this.store.updateEstimatedTileCount(0);
		});

		onBeforeUnmount(() => {
			this.unbindPanelPort?.();
			this.unbindPanelPort = null;
			this.unbindBasemapSync?.();
			this.unbindBasemapSync = null;
			this.store.dispose();
			this.cancelTransfer();
			this.stopCountdown();
		});
	}

	//#endregion

	//#region 配额

	private async loadDownloadQuota() {
		try {
			this.quotaChecking.value = true;
			const res: any = await apiEstimateDownloadCost(0);
			if (res?.status === 'success') this.quotaRemaining.value = Number(res.remaining ?? 0);
		} catch {
			this.quotaRemaining.value = null;
		} finally {
			this.quotaChecking.value = false;
		}
	}

	private async estimateCurrentCost() {
		const tileCount = this.store.estimatedTileCount;
		if (!tileCount || tileCount <= 0) {
			this.quotaCost.value = null;
			return;
		}
		this.quotaChecking.value = true;
		try {
			const res: any = await apiEstimateDownloadCost(tileCount);
			if (res?.status === 'success') this.quotaCost.value = Number(res.cost ?? 0);
		} catch {
			this.quotaCost.value = null;
		} finally {
			this.quotaChecking.value = false;
		}
	}

	//#endregion

	//#region 范围与底图配置

	public applyExtentFromPicker = ({ extent }: any) => {
		if (extent?.length === 4) this.store.applyBboxFromExtent(extent, 'EPSG:4326');
	};

	public handleClearExtent = () => {
		this.store.clearExtent();
	};

	/** 运行时 token 变化时重建图层配置（token 未变则跳过） */
	private refreshLayerConfigs(tiandituTk: any, ovitalTdtkey: any, henuArcgisToken: any) {
		const nextTiandituTk = String(tiandituTk || '').trim();
		const nextOvitalTdtkey = String(ovitalTdtkey || '').trim();
		const nextHenuArcgisToken = String(henuArcgisToken || '').trim();
		const tiandituChanged = nextTiandituTk && nextTiandituTk !== this.tiandituTk;
		const ovitalChanged = nextOvitalTdtkey && nextOvitalTdtkey !== this.ovitalTdtkey;
		const henuChanged = nextHenuArcgisToken && nextHenuArcgisToken !== this.henuArcgisToken;
		if (!tiandituChanged && !ovitalChanged && !henuChanged) return;

		if (tiandituChanged) this.tiandituTk = nextTiandituTk;
		if (ovitalChanged) this.ovitalTdtkey = nextOvitalTdtkey;
		if (henuChanged) this.henuArcgisToken = nextHenuArcgisToken;
		const nextLayerConfigs = createLayerConfigs(this.tiandituTk, this.ovitalTdtkey, '', this.henuArcgisToken);
		this.layerConfigs.splice(0, this.layerConfigs.length, ...nextLayerConfigs);
		this.layerConfigMap = new Map(this.layerConfigs.map((item: any) => [item.id, item]));
		this.layerConfigVersion.value += 1;
	}

	public onBasemapNameToggle = (event: Event) => {
		this.useCustomBasemapName.value = (event.target as HTMLInputElement).checked;
		if (!this.useCustomBasemapName.value) {
			const preset: any = this.tilePresets.value.find((item: any) => item.id === this.selectedPreset.value);
			this.store.basemapName = preset?.label || '';
		}
	};

	//#endregion

	//#region 下载 URL 与浏览器托管下载

	/**
	 * 构建浏览器托管下载 URL（/file 端点走网关签名，无需浏览器带登录态）
	 *
	 * V3.7.28 起下载已回主后端，DOWNLOAD_SERVICE_BASE_URL 默认跟随 BACKEND_BASE_URL：
	 * 本地 dev 为同源相对路径（vite proxy → 7860），线上为 HF URL。
	 * 保留该变量而非直接用 BACKEND_BASE_URL，是为了未来可单独指向独立下载节点。
	 */
	private buildDownloadUrl(taskId: string) {
		const safeId = encodeURIComponent(String(taskId || '').trim());
		return `${DOWNLOAD_SERVICE_BASE_URL}/api/download/tasks/${safeId}/file`;
	}

	/** 通过浏览器原生下载文件（Chrome 右上角显示进度，无 Save As 弹窗） */
	public browserManagedDownload = (taskId: string) => {
		if (!taskId) {
			this.message.error(this.t('mapDownload.errNoTaskId'));
			return;
		}
		if (this.store.isExpired) {
			this.message.error(this.t('mapDownload.expiredCannotDownload'));
			return;
		}
		triggerUrlDownload(this.buildDownloadUrl(taskId));
	};

	//#endregion

	//#region 倒计时

	public startCountdown = () => {
		this.stopCountdown();
		this.timeLeft.value = INITIAL_SECONDS;
		this.timer.value = setInterval(() => {
			if (this.timeLeft.value > 0) this.timeLeft.value--;
			else this.stopCountdown();
		}, 1000);
	};

	public stopCountdown = () => {
		if (this.timer.value) {
			clearInterval(this.timer.value);
			this.timer.value = null;
		}
	};

	//#endregion

	//#region 前端可视化下载

	public formatBytes = (bytes: number, decimals = 2) => {
		if (!bytes) return '0 Bytes';
		const k = 1024;
		const dm = decimals < 0 ? 0 : decimals;
		const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
		const i = Math.floor(Math.log(bytes) / Math.log(k));
		return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
	};

	/** 生成可读文件名：预设名_质量标识_月_日_时.tif（层级模式用 z{N}，分辨率模式用 {N}m） */
	private buildReadableFilename() {
		const activePreset = this.layerConfigMap.get(this.selectedPreset.value);
		const presetName = String(activePreset?.label || this.selectedPreset.value || 'basemap')
			.trim()
			.replace(/[/:*?"<>|]+/g, '_')
			.replace(/\s+/g, '_')
			.replace(/_+/g, '_')
			.replace(/^_+|_+$/g, '');
		// 层级模式下 resolutionM 不参与请求，若仍拼进去会给出与产物不符的质量标识
		const qualityPart = this.store.tileMode === 'zoom'
			? `z${Number(this.store.zoomLevel) || 0}`
			: `${Number(this.store.resolutionM || 0)}m`;
		const now = new Date();
		const mm = String(now.getMonth() + 1).padStart(2, '0');
		const dd = String(now.getDate()).padStart(2, '0');
		const hh = String(now.getHours()).padStart(2, '0');
		return `${presetName}_${qualityPart}_${mm}_${dd}_${hh}.tif`;
	}

	public cancelTransfer = () => {
		if (this.abortController) {
			this.abortController.abort('UserCancelled');
			this.abortController = null;
		}
		this.stopCountdown();
	};

	public downloadFileToLocal = async () => {
		if (!this.store.taskId) return;
		this.cancelTransfer();
		this.startCountdown();

		this.transferState.value = { active: true, downloaded: 0, total: 0, progress: 0, error: '' };
		this.abortController = new AbortController();

		try {
			const response: any = await apiDownloadTaskFile(
				this.store.taskId,
				(progress: number, meta: any) => {
					this.transferState.value.progress = progress;
					const loaded = Number(meta?.loaded || 0);
					const total = Number(meta?.total || 0);
					if (loaded > 0) this.transferState.value.downloaded = loaded;
					if (total > 0) this.transferState.value.total = total;
				},
				{ signal: this.abortController.signal }
			);

			const blob = response?.data;
			if (!(blob instanceof Blob) || blob.size <= 0) throw new Error(this.t('mapDownload.emptyFile'));

			const contentLength = Number(response?.headers?.['content-length'] || 0);
			if (contentLength > 0) {
				this.transferState.value.total = contentLength;
				this.transferState.value.downloaded = Math.max(this.transferState.value.downloaded, contentLength);
				this.transferState.value.progress = 100;
			}

			let filename = this.buildReadableFilename();
			const disposition = String(response?.headers?.['content-disposition'] || '');
			if (disposition.includes('attachment')) {
				const filenameRegex = /filename\*?=(?:UTF-8''|['"])?([^;'"\n]+)/i;
				const matches = filenameRegex.exec(disposition);
				if (matches && matches[1]) {
					// 头部由后端 quote() 生成，但畸形 % 序列会让 decodeURIComponent 抛错；
					// 文件此时已下载完成，绝不能因文件名解析失败而丢掉整次传输。
					try {
						filename = decodeURIComponent(matches[1].replace(/['"]/g, '').trim());
					} catch {
						filename = this.buildReadableFilename();
					}
				}
			}

			triggerBrowserDownload(blob, filename);

			this.transferState.value.active = false;
			this.transferState.value.error = '';
			this.lastTransferredTaskId.value = this.store.taskId;
			this.message.success(this.t('mapDownload.downloadSuccess'));
			this.stopCountdown();
		} catch (err: any) {
			const canceledByUser = err?.code === 'ERR_CANCELED';
			if (canceledByUser) {
				this.transferState.value.error = this.t('mapDownload.canceledByUser');
			} else {
				this.transferState.value.error = this.t('mapDownload.transferFailedDetail', { msg: err?.message || '' });
				this.message.error(this.t('mapDownload.transferToLocalFailed'));
			}
			this.transferState.value.active = false;
			this.transferState.value.progress = 0;
			this.stopCountdown();
		} finally {
			this.abortController = null;
		}
	};

	//#endregion

	//#region 任务操作

	/** store 里的文案可能是 i18n key，也可能是纯文本 */
	private resolveStoreText(raw: any) {
		const s = String(raw || '').trim();
		if (!s) return '';
		if (s.startsWith('mapDownload.')) return this.t(s);
		return s;
	}

	public handleSubmit = async () => {
		this.transferState.value = { active: false, downloaded: 0, total: 0, progress: 0, error: '' };
		this.lastTransferredTaskId.value = '';
		this.stopCountdown();

		const ok = await this.store.submitTask();
		if (ok) {
			this.extentPickerRef.value?.hideOverlay?.();
			this.message.success(
				this.store.clipToExtent ? this.t('mapDownload.taskSubmittedClip') : this.t('mapDownload.taskSubmittedGrid')
			);
			this.loadDownloadQuota();
			this.store.fetchMyTasks();
		} else if (this.store.lastError) {
			this.message.error(this.resolveStoreText(this.store.lastError));
		}
	};

	public handleCancelActiveTask = async () => {
		try {
			const cancelled = await this.store.cancelActiveTask();
			if (!cancelled) return;
			this.message.success(this.t('mapDownload.cancelSuccess'));
			this.loadDownloadQuota();
			this.store.fetchMyTasks();
		} catch (error: any) {
			this.message.error(String(error?.message || error || this.t('mapDownload.errLookupFailed')));
		}
	};

	public handleReset = () => {
		this.store.resetTask();
		this.cancelTransfer();
		this.stopCountdown();
		this.transferState.value = { active: false, downloaded: 0, total: 0, progress: 0, error: '' };
		this.lastTransferredTaskId.value = '';
		const first: any = this.tilePresets.value.find((item: any) => item.downloadable) || this.tilePresets.value[0];
		this.selectedPreset.value = first?.id || '';
	};

	public handleRedownload = () => {
		if (!this.store.taskId) return;
		// 默认浏览器托管；若用户选了 progressive 则用前端可视化
		if (this.store.downloadMode === 'progressive') this.downloadFileToLocal();
		else this.browserManagedDownload(this.store.taskId);
	};

	public handleLookup = async () => {
		const ok = await this.store.fetchTaskById(this.lookupTaskId.value, true);
		if (ok) this.message.success(this.t('mapDownload.taskStatusUpdated'));
		else if (this.store.lastError) this.message.error(this.resolveStoreText(this.store.lastError));
	};

	public handleDownloadFromList = async (task: any) => {
		this.store.resetTask();
		this.store.setExternalTask(task.task_id);
		if (task.file_ready) {
			if (this.store.downloadMode === 'progressive') this.downloadFileToLocal();
			else this.browserManagedDownload(task.task_id);
		} else {
			this.message.warning(this.t('mapDownload.fileNotReady'));
		}
	};

	public handleViewFromList = async (task: any) => {
		this.lookupTaskId.value = task.task_id || '';
		this.activeTab.value = 'config';
		await this.handleLookup();
	};

	public handleCancelFromList = async (task: any) => {
		try {
			await apiDownloadCancelTask(task.task_id);
			if (this.store.taskId === task.task_id) {
				this.store.stopPolling();
				this.store.status = 'cancelled';
				this.store.message = 'mapDownload.statusCancelled';
			}
			this.message.success(this.t('mapDownload.cancelSuccess'));
			this.loadDownloadQuota();
			this.store.fetchMyTasks();
		} catch (err: any) {
			this.message.error(err?.message || this.t('mapDownload.cancelFailed'));
		}
	};

	public copyTaskId = async (taskId: string) => {
		const id = String(taskId || '').trim();
		if (!id) return;
		await copyToClipboard(id);
		this.message.success(this.t('mapDownload.taskIdCopied'));
	};

	//#endregion
}
