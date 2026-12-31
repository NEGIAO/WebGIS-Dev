/**
 * 功能名称：API 密钥管理面板
 * 日    期：2026/11/13
 * 说    明：视图层逻辑入口。密钥状态加载、掩码显隐、备份增删、默认 AI 配置编辑。
 */
import { computed, defineComponent, onMounted, ref, type ExtractPropTypes, type SetupContext } from 'vue';
import { AlertTriangle, Bot, CheckCircle2, Globe2, KeyRound, MapPinned, RefreshCcw, Settings2, Snowflake } from '@lucide/vue';
import { useMessage } from '@common/shell/useMessage';
import { confirm } from '@common/ui/confirm';
import { useLocale } from '@common/app/useLocale';
import { formatDateTime } from '@common/utils/datetime';
import { useAgentConfig } from '@common/chat/composables/useAgentConfig';
import ThemedSelect from '@common/ui/ThemedSelect.vue';
import {
	ADMIN_STREAM_MODE_LABELS,
	type AdminStreamMode,
} from '@common/chat/composables/agentConfig/streamPolicy';
import {
	apiAdminAppendApiKeyBackup,
	apiAdminDeleteApiKey,
	apiAdminDeleteApiKeyBackup,
	apiAdminGetApiKeysStatus,
	apiAdminRevealApiKey,
	apiAdminSetApiKey,
} from '@/api/backend/admin';
import {
	apiAdminGetDefaultAIConfig,
	apiAdminUpdateDefaultAIConfig,
} from '@/api/backend/agent';
import {
	apiAdminGetGeorefAiConfig,
	apiAdminUpdateGeorefAiConfig,
	type GeorefAiProtocol,
} from '@/api/georef';
import { clearRuntimeMapTokensCache } from '@common/services/runtimeMapTokens';

// 一、Emits（本组件无对外事件）
type EmitsType = [];

// 二、Props（本组件无入参）
const propDefine = {} as const;

export type ApiKeysManagementPanelProps = ExtractPropTypes<typeof propDefine>;

/** 需即时失效前端运行时地图 token 缓存的密钥名单 */
const FRONTEND_RUNTIME_KEY_NAMES = new Set([
	'tianditu_tk',
	'cesium_ion_token',
	'amap_key',
	'ovital_tdtkey',
	'henu_arcgis_token',
]);

/** 空编辑值模板 */
function emptyKeyValues() {
	return {
		amap_key: '',
		agent_api_key: '',
		tianditu_tk: '',
		ovital_tdtkey: '',
		henu_arcgis_token: '',
		cesium_ion_token: '',
	};
}

// 三、组件注册入口
export default defineComponent({
	name: 'ApiKeysManagementPanel',
	components: { AlertTriangle, Bot, CheckCircle2, Globe2, KeyRound, MapPinned, RefreshCcw, Settings2, Snowflake, ThemedSelect },
	props: propDefine,
	emits: [],
	setup(props, ctx) {
		return new Instance(props, ctx);
	},
});

// 四、组件实例
export class Instance {


	public loading = ref(false);
	// 确认框已收敛到全局 confirm()（V3.7.26），本组件不再维护 visible / message / resolver
	public copiedKey = ref('');
	public revealedKeys = ref<Record<string, boolean>>({});
	/** 已显式拉取的密钥明文缓存（V3.7.6：后端默认只发掩码，reveal 按需拉明文） */
	public plainKeys = ref<Record<string, string>>({});
	public keysStatus = ref<Record<string, any>>({
		amap_key: { is_set: false, updated_at: null },
		agent_api_key: { is_set: false, updated_at: null },
		tianditu_tk: { is_set: false, updated_at: null },
		ovital_tdtkey: { is_set: false, updated_at: null },
		henu_arcgis_token: { is_set: false, updated_at: null },
		cesium_ion_token: { is_set: false, updated_at: null },
	});
	public editingKey = ref<string | null>(null);
	public editValues = ref<Record<string, string>>(emptyKeyValues());
	public editingBackupKey = ref<string | null>(null);
	public backupEditValues = ref<Record<string, string>>(emptyKeyValues());

	// ── 默认 AI 配置 ──
	public defaultAILoading = ref(false);
	public editingDefaultAI = ref(false);
	public defaultAIConfig = ref({ api_key: '', base_url: '', model: '', is_configured: false });
	public defaultAIDraft = ref({ api_key: '', base_url: '', model: '' });

	// ── 平台生图 API 配置（AI 影像地理重建） ──
	public georefAiLoading = ref(false);
	public editingGeorefAi = ref(false);
	public georefAiConfig = ref({
		api_url: '',
		api_key: '',
		model: '',
		protocol: 'auto' as GeorefAiProtocol,
		extra_body: '{}',
		quota_cost: 10,
		is_configured: false,
	});
	public georefAiDraft = ref({
		api_url: '',
		api_key: '',
		model: '',
		protocol: 'auto' as GeorefAiProtocol,
		extra_body: '{}',
		quota_cost: 10,
	});
	public georefAiProtocolOptions = computed(() => [
		{ value: 'auto', label: this.t('georef.aiProtocolAuto') },
		{ value: 'openai_edits', label: this.t('georef.aiProtocolOpenaiEdits') },
		{ value: 'openai_chat', label: this.t('georef.aiProtocolOpenaiChat') },
		{ value: 'openai_generations', label: this.t('georef.aiProtocolOpenaiGenerations') },
		{ value: 'gemini', label: this.t('georef.aiProtocolGemini') },
		{ value: 'generic_multipart', label: this.t('georef.aiProtocolGenericMultipart') },
	]);

	// ── 复用 Agent 配置 composable ──
	private agentApi = useAgentConfig();
	public agentConfig = this.agentApi.agentConfig;
	public agentConfigDraft = this.agentApi.agentConfigDraft;
	public agentConfigLoading = this.agentApi.loading;
	public editingAgentConfig = this.agentApi.editingConfig;
	public saveAgentConfig = this.agentApi.save;
	public startEditAgentConfig = this.agentApi.startEdit;
	public cancelEditAgentConfig = this.agentApi.cancelEdit;

	// ── 流式模式（V3.7.25：管理后台设置的是管理员默认值，随「保存参数」提交后端） ──
	/** 管理员默认三态文案映射（供只读展示区复用） */
	public streamModeLabels = ADMIN_STREAM_MODE_LABELS;
	/** 管理员默认三态选项（value + 中文展示），不含 default（避免循环引用） */
	public streamModeOptions = (Object.keys(ADMIN_STREAM_MODE_LABELS) as AdminStreamMode[]).map((value) => ({
		value,
		label: ADMIN_STREAM_MODE_LABELS[value],
	}));

	public t!: (key: string, params?: Record<string, any>) => string;
	public language!: any;
	private message: ReturnType<typeof useMessage>;

	/** 受管密钥清单（label 随语言切换） */
	public managedApiKeys = computed(() => [
		{ key: 'amap_key', label: this.t('apiKeys.amapKey') },
		{ key: 'agent_api_key', label: this.t('apiKeys.agentKey') },
		{ key: 'tianditu_tk', label: this.t('apiKeys.tiandituKey') },
		{ key: 'ovital_tdtkey', label: this.t('apiKeys.ovitalKey') },
		{ key: 'henu_arcgis_token', label: this.t('apiKeys.henuArcgisKey') },
		{ key: 'cesium_ion_token', label: this.t('apiKeys.cesiumKey') },
	]);

	constructor(
		_props: ApiKeysManagementPanelProps,
		_ctx: SetupContext<EmitsType>
	) {
		this.message = useMessage();
		const { t, language } = useLocale();
		this.t = t;
		this.language = language;

		this.init();
	}

	/** 生命周期集中注册 */
	private init() {
		onMounted(async () => {
			await this.loadKeysStatus();
			await this.loadAgentConfigWrapped();
			await this.loadDefaultAIConfig();
			await this.loadGeorefAiConfig();
		});
	}

	//#region 密钥展示

	/** 密钥展示值（V3.7.12 起管理面不再掩码，直接下发真实值；reveal 仅保留兼容） */
	private keyValue(name: string) {
		return String(this.keysStatus.value[name]?.key_value || '');
	}

	public isRevealed = (name: string) => Boolean(this.revealedKeys.value[name]);

	/** 按需拉取明文并缓存；失败返回空串（由调用方提示） */
	private ensurePlain = async (name: string): Promise<string> => {
		const cached = this.plainKeys.value[name];
		if (cached) return cached;
		const result: any = await apiAdminRevealApiKey(name);
		const value = String(result?.data?.key_value || '');
		if (value) {
			this.plainKeys.value = { ...this.plainKeys.value, [name]: value };
		}
		return value;
	};

	public toggleReveal = async (name: string) => {
		// 未配置的密钥无明文可拉：直接 no-op，避免向 /reveal 打出注定 404 的请求
		if (!this.keysStatus.value[name]?.is_set) return;
		const next = !this.isRevealed(name);
		if (next) {
			try {
				const plain = await this.ensurePlain(name);
				if (!plain) throw new Error('empty');
			} catch {
				this.message.error(this.t('apiKeys.revealFailed'));
				return;
			}
		}
		this.revealedKeys.value = { ...this.revealedKeys.value, [name]: next };
	};

	/** 展示值：未配置提示 / 后端掩码值 / reveal 明文（兼容历史缓存的客户端兜底掩码） */
	public displayKeyValue = (name: string) => {
		const raw = this.keyValue(name);
		if (!raw) return this.t('apiKeys.notConfigured');
		if (!this.isRevealed(name)) {
			// 服务端已掩码；兜底处理历史会话中残留的明文形态
			return raw.includes('****') ? raw : (raw.length > 8 ? raw.slice(0, 4) + '****' + raw.slice(-4) : '****');
		}
		return this.plainKeys.value[name] || raw;
	};

	/** 复制到剪贴板（按需拉取明文），1.5s 后恢复按钮文案 */
	public copyKey = async (name: string) => {
		// 未配置的密钥：与旧版行为一致静默返回（否则 /reveal 404 成为未捕获 rejection）
		if (!this.keysStatus.value[name]?.is_set) return;
		let value: string;
		try {
			value = await this.ensurePlain(name);
		} catch {
			this.message.error(this.t('apiKeys.revealFailed'));
			return;
		}
		if (!value) return;
		try {
			await navigator.clipboard.writeText(value);
			this.copiedKey.value = name;
			setTimeout(() => {
				if (this.copiedKey.value === name) this.copiedKey.value = '';
			}, 1500);
		} catch (e) {
			console.warn('[ApiKeys] copy failed', e);
		}
	};

	/** 时间格式化：未设置走 emptyText，非法值不显示 invalidText */
	public formatTime = (isoString: string) =>
		formatDateTime(isoString, {
			locale: this.language?.value || undefined,
			withSeconds: true,
			emptyText: this.t('apiKeys.neverSet'),
			invalidText: null,
		} as any);

	private normalizeKeyStatus(raw: any = {}) {
		const backups = Array.isArray(raw?.backups) ? raw.backups : [];
		return {
			is_set: Boolean(raw?.is_set),
			key_value: String(raw?.key_value || ''),
			updated_at: raw?.updated_at || null,
			backup_count: Number(raw?.backup_count ?? backups.length ?? 0),
			backups,
		};
	}

	public getBackups = (keyName: string) =>
		Array.isArray(this.keysStatus.value[keyName]?.backups) ? this.keysStatus.value[keyName].backups : [];

	public getBackupCount = (keyName: string) =>
		Number(this.keysStatus.value[keyName]?.backup_count ?? this.getBackups(keyName).length ?? 0);

	//#endregion

	//#region 密钥读写

	public loadKeysStatus = async () => {
		this.loading.value = true;
		try {
			this.plainKeys.value = {}; // 明文缓存随状态重载失效，防跨轮陈旧明文
			const result: any = await apiAdminGetApiKeysStatus();
			const data = result?.data || {};
			this.keysStatus.value = {
				amap_key: this.normalizeKeyStatus(data.amap_key),
				agent_api_key: this.normalizeKeyStatus(data.agent_api_key),
				tianditu_tk: this.normalizeKeyStatus(data.tianditu_tk),
				ovital_tdtkey: this.normalizeKeyStatus(data.ovital_tdtkey),
				henu_arcgis_token: this.normalizeKeyStatus(data.henu_arcgis_token),
				cesium_ion_token: this.normalizeKeyStatus(data.cesium_ion_token),
			};
		} catch (error: any) {
			this.message.error(this.t('apiKeys.loadStatusFailed', { error: error.message }));
		} finally {
			this.loading.value = false;
		}
	};

	public startEdit = (keyName: string) => {
		this.editingKey.value = keyName;
		this.editValues.value[keyName] = '';
	};

	public cancelEdit = () => {
		this.editingKey.value = null;
		this.editValues.value = emptyKeyValues();
	};

	public saveKey = async (keyName: string) => {
		const keyValue = this.editValues.value[keyName]?.trim();
		if (!keyValue) {
			this.message.error(this.t('apiKeys.keyValueRequired'));
			return;
		}

		try {
			await apiAdminSetApiKey(keyName, keyValue);
			if (FRONTEND_RUNTIME_KEY_NAMES.has(keyName)) clearRuntimeMapTokensCache();
			this.message.success(this.t('apiKeys.keySaved', { name: keyName }));
			this.cancelEdit();
			await this.loadKeysStatus();
		} catch (error: any) {
			this.message.error(this.t('apiKeys.keySaveFailed', { error: error.message }));
		}
	};

	public startBackupEdit = (keyName: string) => {
		this.editingBackupKey.value = keyName;
		this.backupEditValues.value[keyName] = '';
	};

	public cancelBackupEdit = () => {
		this.editingBackupKey.value = null;
		this.backupEditValues.value = emptyKeyValues();
	};

	public saveBackupKey = async (keyName: string) => {
		const keyValue = String(this.backupEditValues.value[keyName] || '').trim();
		if (!keyValue) {
			this.message.error(this.t('apiKeys.backupValueRequired'));
			return;
		}

		try {
			await apiAdminAppendApiKeyBackup(keyName, keyValue);
			if (FRONTEND_RUNTIME_KEY_NAMES.has(keyName)) clearRuntimeMapTokensCache();
			this.message.success(this.t('apiKeys.backupAdded', { name: keyName }));
			this.cancelBackupEdit();
			await this.loadKeysStatus();
		} catch (error: any) {
			this.message.error(this.t('apiKeys.backupAddFailed', { error: error.message }));
		}
	};

	/**
	 * 统一确认：委托全局 confirm()（Promise 化、系统主题、Esc/遮罩即取消）。
	 * 保留原方法签名，删除备份等调用点无需改动。
	 */
	public requestConfirm = (message: string): Promise<boolean> => {
		return confirm({ message, danger: true });
	};

	public deleteBackupKey = async (keyName: string, backupId: any) => {
		if (!(await this.requestConfirm(this.t('apiKeys.backupDeleteConfirm', { name: keyName })))) return;
		try {
			await apiAdminDeleteApiKeyBackup(keyName, backupId);
			if (FRONTEND_RUNTIME_KEY_NAMES.has(keyName)) clearRuntimeMapTokensCache();
			this.message.success(this.t('apiKeys.backupDeleted', { name: keyName }));
			await this.loadKeysStatus();
		} catch (error: any) {
			this.message.error(this.t('apiKeys.backupDeleteFailed', { error: error.message }));
		}
	};

	public deleteKey = async (keyName: string) => {
		if (!(await this.requestConfirm(this.t('apiKeys.keyDeleteConfirm', { name: keyName })))) return;
		try {
			await apiAdminDeleteApiKey(keyName);
			if (FRONTEND_RUNTIME_KEY_NAMES.has(keyName)) clearRuntimeMapTokensCache();
			this.message.success(this.t('apiKeys.keyDeleted', { name: keyName }));
			await this.loadKeysStatus();
		} catch (error: any) {
			this.message.error(this.t('apiKeys.keyDeleteFailed', { error: error.message }));
		}
	};

	//#endregion

	//#region Agent 配置

	/** 后端把 provider 嵌在 agentConfig 里，这里拍平到顶层供模板直读 */
	private flattenProviderToTop() {
		const provider = (this.agentConfig as any).value?.provider || {};
		if (provider.base_url || provider.model || Object.keys(provider).length > 0) {
			(this.agentConfig as any).value = { ...(this.agentConfig as any).value, ...provider };
		}
	}

	private loadAgentConfigWrapped = async () => {
		await (this.agentApi.load as any)();
		this.flattenProviderToTop();
		this.agentApi.hydrate();
	};

	public loadAgentConfigWrapper = async () => {
		await this.loadAgentConfigWrapped();
	};

	public saveAgentConfigWrapper = async () => {
		const ok = await (this.saveAgentConfig as any)();
		if (ok) {
			this.flattenProviderToTop();
			this.cancelEditAgentConfig();
			this.agentApi.hydrate();
		}
	};

	//#endregion

	//#region 默认 AI 配置

	public loadDefaultAIConfig = async () => {
		this.defaultAILoading.value = true;
		try {
			const result: any = await apiAdminGetDefaultAIConfig();
			const data = result?.data || {};
			this.defaultAIConfig.value = {
				api_key: String(data.api_key || ''),
				base_url: String(data.base_url || ''),
				model: String(data.model || ''),
				is_configured: !!data.is_configured,
			};
			this.defaultAIDraft.value = {
				api_key: String(data.api_key || ''),
				base_url: String(data.base_url || ''),
				model: String(data.model || ''),
			};
		} catch (error: any) {
			this.message.error(this.t('apiKeys.loadDefaultAIFailed', { error: error.message }));
		} finally {
			this.defaultAILoading.value = false;
		}
	};

	public startEditDefaultAI = () => {
		this.editingDefaultAI.value = true;
		this.defaultAIDraft.value = {
			api_key: String(this.defaultAIConfig.value.api_key || ''),
			base_url: String(this.defaultAIConfig.value.base_url || ''),
			model: String(this.defaultAIConfig.value.model || ''),
		};
	};

	public cancelEditDefaultAI = () => {
		this.editingDefaultAI.value = false;
		this.defaultAIDraft.value = {
			api_key: String(this.defaultAIConfig.value.api_key || ''),
			base_url: String(this.defaultAIConfig.value.base_url || ''),
			model: String(this.defaultAIConfig.value.model || ''),
		};
	};

	public saveDefaultAIConfig = async () => {
		const apiKey = String(this.defaultAIDraft.value.api_key || '').trim();
		const baseUrl = String(this.defaultAIDraft.value.base_url || '').trim();
		const model = String(this.defaultAIDraft.value.model || '').trim();

		if (!apiKey || !baseUrl || !model) {
			this.message.error(this.t('apiKeys.defaultAIFieldsRequired'));
			return;
		}

		try {
			const result: any = await apiAdminUpdateDefaultAIConfig({ api_key: apiKey, base_url: baseUrl, model });
			const data = result?.data || {};
			this.defaultAIConfig.value = {
				api_key: apiKey,
				base_url: String(data.base_url || baseUrl),
				model: String(data.model || model),
				is_configured: !!data.is_configured,
			};
			this.editingDefaultAI.value = false;
			this.message.success(this.t('apiKeys.defaultAISaved'));
		} catch (error: any) {
			this.message.error(this.t('apiKeys.defaultAISaveFailed', { error: error.message }));
		}
	};

	//#endregion

	//#region 平台生图 API 配置

	public loadGeorefAiConfig = async () => {
		this.georefAiLoading.value = true;
		try {
			const result = await apiAdminGetGeorefAiConfig();
			const data = result?.data;
			const extraStr = data?.extra_body && Object.keys(data.extra_body).length
				? JSON.stringify(data.extra_body, null, 2)
				: '';
			const quotaCost = Number.isFinite(Number(data?.quota_cost)) && Number(data?.quota_cost) >= 1
				? Math.floor(Number(data?.quota_cost))
				: 10;
			this.georefAiConfig.value = {
				api_url: String(data?.api_url || ''),
				api_key: String(data?.api_key || ''),
				model: String(data?.model || ''),
				protocol: (data?.protocol || 'auto') as GeorefAiProtocol,
				extra_body: extraStr,
				quota_cost: quotaCost,
				is_configured: Boolean(data?.is_configured),
			};
			this.georefAiDraft.value = {
				api_url: this.georefAiConfig.value.api_url,
				api_key: this.georefAiConfig.value.api_key,
				model: this.georefAiConfig.value.model,
				protocol: this.georefAiConfig.value.protocol,
				extra_body: extraStr,
				quota_cost: quotaCost,
			};
		} catch (error: any) {
			this.message.error(this.t('apiKeys.georefAiLoadFailed', { error: error.message }));
		} finally {
			this.georefAiLoading.value = false;
		}
	};

	public startEditGeorefAi = () => {
		this.editingGeorefAi.value = true;
		this.georefAiDraft.value = { ...this.georefAiConfig.value };
	};

	public cancelEditGeorefAi = () => {
		this.editingGeorefAi.value = false;
		this.georefAiDraft.value = { ...this.georefAiConfig.value };
	};

	public saveGeorefAiConfig = async () => {
		const apiUrl = String(this.georefAiDraft.value.api_url || '').trim();
		const apiKey = String(this.georefAiDraft.value.api_key || '').trim();
		const model = String(this.georefAiDraft.value.model || '').trim();
		const protocol = this.georefAiDraft.value.protocol || 'auto';
		const quotaCost = Math.max(1, Math.min(1000, Math.floor(Number(this.georefAiDraft.value.quota_cost) || 10)));
		const extraRaw = String(this.georefAiDraft.value.extra_body || '').trim();
		if (extraRaw) {
			try {
				const parsed = JSON.parse(extraRaw);
				if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not-object');
			} catch {
				this.message.error(this.t('georef.aiInvalidExtraBody'));
				return;
			}
		}
		try {
			const res = await apiAdminUpdateGeorefAiConfig({
				api_url: apiUrl,
				api_key: apiKey,
				model,
				protocol,
				quota_cost: quotaCost,
				extra_body: extraRaw,
			});
			const data = res?.data;
			const savedExtra = data?.extra_body && Object.keys(data.extra_body).length
				? JSON.stringify(data.extra_body, null, 2)
				: '';
			const savedCost = Number.isFinite(Number(data?.quota_cost)) && Number(data?.quota_cost) >= 1
				? Math.floor(Number(data?.quota_cost))
				: quotaCost;
			this.georefAiConfig.value = {
				api_url: String(data?.api_url || apiUrl),
				api_key: apiKey,
				model: String(data?.model || model),
				protocol: (data?.protocol || protocol) as GeorefAiProtocol,
				extra_body: savedExtra,
				quota_cost: savedCost,
				is_configured: Boolean(data?.is_configured),
			};
			this.editingGeorefAi.value = false;
			this.message.success(this.t('apiKeys.georefAiSaved'));
		} catch (error: any) {
			this.message.error(this.t('apiKeys.georefAiSaveFailed', { error: error.message }));
		}
	};

	//#endregion
}
