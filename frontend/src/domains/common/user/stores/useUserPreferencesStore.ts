import { apiAuthGetPreferences, apiAuthUpdatePreferences } from '@/api/backend/auth';
import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
// 注意：此处**不得**静态导入 `@/api/backend`（`export *` 聚合桶 → 13 个 API 模块 + axios
// 全量进入口 chunk）。深导入轻量 auth 门面，HTTP 调用均位于「已登录」分支之后，
// 登录页/注册页首屏不会触发，axios 因此不进入首屏预加载图。
import { getAuthUser, getAuthToken } from '@common/user/services/auth';
import { getGuestToken } from '@common/user/services/guestTokenStore';
import { EMERGENCY_GUEST_MODE } from '@/config/publicRuntime';
import { normalizeLocaleLanguage, setLocaleLanguage, loadLocaleMessages, detectSystemLanguage } from '@common/app/useLocale';

const USER_PREFERENCES_STORAGE_KEY = 'webgis_user_preferences_cache';
export const USER_PREFERENCE_BASEMAP_KEY = 'webgis_pref_default_basemap';
export const USER_PREFERENCE_LANGUAGE_KEY = 'webgis_pref_language';
export const USER_PREFERENCE_UNIT_KEY = 'webgis_pref_unit_system';
export const USER_PREFERENCE_AGENT_MODEL_KEY = 'webgis_pref_agent_model';

/**
 * 偏好是否与服务端同步：有效登录会话或游客会话（Bearer / X-Guest-Token）均同步。
 *
 * 后端 POST /api/auth/preferences 已对游客开放；仅在无任何会话凭证（首屏 / 或 /register）、
 * 历史占位 token，或应急游客离线模式下保持纯本机存储，避免触发无谓网络请求。
 */
export function canSyncPreferencesRemotely(): boolean {
    const rawAuthToken = getAuthToken();
    const user: any = getAuthUser();
    const role = String(user?.role || '').trim().toLowerCase();
    const authToken =
        (role === 'guest' || role === 'visitor') && /^guest_\d+_/.test(rawAuthToken)
            ? ''
            : rawAuthToken;
    const guestToken = getGuestToken();
    if (!authToken && !guestToken) return false;
    // 后端 _public_user_payload 对所有用户都返回 guest_uid 字段，普通账号为 ""；按非空判定游客
    const isGuest =
        role === 'guest' || role === 'visitor' || String(user?.guest_uid ?? '').trim() !== '';
    if (EMERGENCY_GUEST_MODE && isGuest) return false;
    return true;
}

export type UserPreferences = {
    default_basemap: string;
    language: string;
    unit_system: 'metric' | 'imperial';
    preferred_agent_model: string;
};

// 无任何历史偏好时的默认语言：跟随浏览器（中文 → zh-CN，其它 → en-US）
const DEFAULT_PREFERENCES: UserPreferences = {
    default_basemap: '',
    language: detectSystemLanguage(),
    unit_system: 'metric',
    preferred_agent_model: '',
};

function getStorage(): Storage | null {
    if (typeof window === 'undefined') return null;
    return window.localStorage;
}

function normalizeLanguage(value: unknown): string {
    return normalizeLocaleLanguage(value);
}

function normalizeUnitSystem(value: unknown): 'metric' | 'imperial' {
    const compact = String(value ?? '')
        .trim()
        .toLowerCase();
    return compact === 'imperial' ? 'imperial' : 'metric';
}

function normalizeBasemap(value: unknown): string {
    const compact = String(value ?? '').trim();
    if (!compact) return '';
    return compact.slice(0, 80);
}

function normalizeAgentModel(value: unknown): string {
    const compact = String(value ?? '').trim();
    if (!compact) return '';
    return compact.slice(0, 160);
}

function normalizePreferences(raw: any): UserPreferences {
    return {
        default_basemap: normalizeBasemap(raw?.default_basemap),
        language: normalizeLanguage(raw?.language),
        unit_system: normalizeUnitSystem(raw?.unit_system),
        preferred_agent_model: normalizeAgentModel(raw?.preferred_agent_model),
    };
}

function savePreferenceRuntimeCache(preferences: UserPreferences): void {
    const storage = getStorage();
    if (!storage) return;

    storage.setItem(USER_PREFERENCE_BASEMAP_KEY, preferences.default_basemap);
    storage.setItem(USER_PREFERENCE_LANGUAGE_KEY, preferences.language);
    storage.setItem(USER_PREFERENCE_UNIT_KEY, preferences.unit_system);
    storage.setItem(USER_PREFERENCE_AGENT_MODEL_KEY, preferences.preferred_agent_model);
}

/**
 * 读取本机 UI 语言（SSOT：webgis_pref_language）。
 * 注册页与偏好页切换都写此 key；完整 preferences 缓存可能仍是默认 zh-CN。
 */
export function readCachedPreferredLanguage(): string {
    const storage = getStorage();
    if (!storage) return '';
    const raw = storage.getItem(USER_PREFERENCE_LANGUAGE_KEY);
    if (raw == null || String(raw).trim() === '') return '';
    return normalizeLanguage(raw);
}

export function readCachedPreferredAgentModel(): string {
    const storage = getStorage();
    if (!storage) return '';
    return normalizeAgentModel(storage.getItem(USER_PREFERENCE_AGENT_MODEL_KEY));
}

/**
 * 不可作为默认底图偏好的特殊 preset：
 * custom 需配套自定义 URL（偏好中无 URL 上下文），local_tiles_preset 依赖本地瓦片环境
 */
const PREFERENCE_EXCLUDED_BASEMAPS = new Set(['custom', 'local_tiles_preset']);

/**
 * 判断 preset id 是否可作为默认底图偏好
 */
export function isBasemapPreferenceSelectable(presetId: unknown): boolean {
    const id = String(presetId ?? '').trim();
    return !!id && !PREFERENCE_EXCLUDED_BASEMAPS.has(id);
}

/**
 * 同步读取用户偏好的默认底图 preset id（runtime 缓存）
 * 供 2D MapContainer / 3D CesiumContainer 初始化时零依赖读取；
 * 未设置或为特殊 preset（custom/local_tiles_preset，无法脱离上下文还原）时返回空串
 */
export function readCachedPreferredBasemap(): string {
    const storage = getStorage();
    if (!storage) return '';
    const value = normalizeBasemap(storage.getItem(USER_PREFERENCE_BASEMAP_KEY));
    return isBasemapPreferenceSelectable(value) ? value : '';
}

export const useUserPreferencesStore = defineStore('userPreferencesStore', () => {
    const preferences = ref<UserPreferences>({ ...DEFAULT_PREFERENCES });
    const loading = ref(false);
    const saving = ref(false);
    const initialized = ref(false);

    const preferredAgentModel = computed(() =>
        String(preferences.value.preferred_agent_model || '').trim(),
    );

    function persistToStorage(): void {
        const storage = getStorage();
        if (!storage) return;
        storage.setItem(USER_PREFERENCES_STORAGE_KEY, JSON.stringify(preferences.value));
        savePreferenceRuntimeCache(preferences.value);
    }

    function applyRuntimePreferences(): void {
        savePreferenceRuntimeCache(preferences.value);
        setLocaleLanguage(preferences.value.language || detectSystemLanguage());
    }

    /**
     * 合并本机语言 SSOT 进 preferences 对象。
     * 注册页只写 LANGUAGE_KEY 时，完整缓存仍可能是默认 zh-CN，必须以 key 为准。
     */
    function mergeLocalLanguage(base: UserPreferences): UserPreferences {
        const localLang = readCachedPreferredLanguage();
        if (!localLang) return base;
        if (localLang === base.language) return base;
        return { ...base, language: localLang };
    }

    function loadFromStorage(): void {
        const storage = getStorage();
        if (!storage) return;

        const raw = storage.getItem(USER_PREFERENCES_STORAGE_KEY);
        if (!raw) {
            preferences.value = mergeLocalLanguage({ ...DEFAULT_PREFERENCES });
            applyRuntimePreferences();
            return;
        }

        try {
            preferences.value = mergeLocalLanguage(normalizePreferences(JSON.parse(raw)));
            applyRuntimePreferences();
        } catch {
            storage.removeItem(USER_PREFERENCES_STORAGE_KEY);
            preferences.value = mergeLocalLanguage({ ...DEFAULT_PREFERENCES });
            applyRuntimePreferences();
        }
    }

    async function loadPreferences(
        options: { force?: boolean; silent?: boolean } = {},
    ): Promise<UserPreferences> {
        const { force = false, silent = true } = options;

        if (!force && initialized.value) {
            return preferences.value;
        }

        loadFromStorage();
        // 拉远端前快照本机语言，避免远端默认 zh-CN 冲掉注册页/本机切换
        const localLanguageBeforeRemote =
            readCachedPreferredLanguage() || preferences.value.language;

        // 无会话凭证（或应急游客离线模式）：偏好只存本机，不发远端请求
        if (!canSyncPreferencesRemotely()) {
            initialized.value = true;
            return preferences.value;
        }

        loading.value = true;
        try {
            const result = await apiAuthGetPreferences();
            const payload =
                result && typeof result === 'object' && 'data' in result
                    ? (result as { data: unknown }).data
                    : result;
            const remote = normalizePreferences(payload?.preferences || payload || {});
            // 本机 UI 语言与远端不一致时：保留本机（注册页/偏好即时切换的 SSOT），其它字段用远端。
            // 远端返回可能迟到：语言必须以「响应到达此刻」的最新本机值为准——在途期间
            // 用户可能刚切换语言，若沿用请求前的快照会把切换回滚并反向写回服务端。
            const latestLocalLanguage =
                readCachedPreferredLanguage() || preferences.value.language || localLanguageBeforeRemote;
            const merged: UserPreferences = {
                ...remote,
                language: latestLocalLanguage || remote.language,
            };
            preferences.value = merged;
            persistToStorage();
            applyRuntimePreferences();
            initialized.value = true;

            // 登录后把本机语言回写服务端，使账号中心偏好与注册页切换全局一致
            //（后台静默：本机语言已生效，回写失败不弹错误提示）
            if (merged.language && merged.language !== remote.language) {
                void apiAuthUpdatePreferences({ language: merged.language }, { silent: true })
                    .catch(() => {
                        /* 静默：UI 已用本机语言；下次 Save 仍可再同步 */
                    });
            }
            return preferences.value;
        } catch (error) {
            if (!silent) {
                throw error;
            }
            initialized.value = true;
            return preferences.value;
        } finally {
            loading.value = false;
        }
    }

    async function savePreferences(partial: Partial<UserPreferences>): Promise<UserPreferences> {
        const normalizedPayload: Partial<UserPreferences> = {};

        if (Object.prototype.hasOwnProperty.call(partial, 'default_basemap')) {
            normalizedPayload.default_basemap = normalizeBasemap(partial.default_basemap);
        }
        if (Object.prototype.hasOwnProperty.call(partial, 'language')) {
            normalizedPayload.language = normalizeLanguage(partial.language);
        }
        if (Object.prototype.hasOwnProperty.call(partial, 'unit_system')) {
            normalizedPayload.unit_system = normalizeUnitSystem(partial.unit_system);
        }
        if (Object.prototype.hasOwnProperty.call(partial, 'preferred_agent_model')) {
            normalizedPayload.preferred_agent_model = normalizeAgentModel(
                partial.preferred_agent_model,
            );
        }

        saving.value = true;
        try {
            if (!canSyncPreferencesRemotely()) {
                // 无会话凭证（或应急游客离线模式）：偏好只落本机并立即生效
                preferences.value = {
                    ...preferences.value,
                    ...(normalizedPayload as Partial<UserPreferences>),
                };
                persistToStorage();
                applyRuntimePreferences();
                initialized.value = true;
                return preferences.value;
            }
            const result = await apiAuthUpdatePreferences(normalizedPayload);
            const payload =
                result && typeof result === 'object' && 'data' in result
                    ? (result as { data: unknown }).data
                    : result;
            const serverPrefs = normalizePreferences({
                ...preferences.value,
                ...(payload?.preferences || payload || {}),
            });
            // 只采纳本次提交字段的服务端规范化结果；未提交字段保留本地最新值，
            // 避免在途期间发生的其它修改（如语言切换）被旧响应回滚。
            const merged: UserPreferences = { ...preferences.value };
            for (const key of Object.keys(normalizedPayload) as Array<keyof UserPreferences>) {
                (merged as Record<string, unknown>)[key] = serverPrefs[key];
            }
            preferences.value = merged;
            persistToStorage();
            applyRuntimePreferences();
            initialized.value = true;
            return preferences.value;
        } finally {
            saving.value = false;
        }
    }

    /**
     * 全局语言开关（注册页 / 偏好页共用）。
     * 立即更新 runtime + 完整缓存；已登录时异步写远端，保证两端一致。
     */
    async function setLanguagePreference(value: unknown): Promise<'zh-CN' | 'en-US'> {
        const next = normalizeLanguage(value) as 'zh-CN' | 'en-US';
        const changed = next !== preferences.value.language;
        if (changed) {
            preferences.value = { ...preferences.value, language: next };
            persistToStorage();
        }
        // 即使 store 已一致，也确保 runtime/localStorage SSOT 与 UI 对齐（注册页切换）
        setLocaleLanguage(next);

        // 无会话凭证（或应急游客离线模式）：上方已落本机并生效，不发远端写请求
        if (changed && canSyncPreferencesRemotely()) {
            try {
                await savePreferences({ language: next });
            } catch {
                /* 本机已生效；远端失败不阻断 UI */
            }
        }
        return next;
    }

    async function bootstrap(options: { deferRemote?: boolean } = {}): Promise<void> {
        loadFromStorage();
        applyRuntimePreferences();
        // 与 preferences 网络请求并行；main.js 已预热，此处按当前语言再确保一次
        void loadLocaleMessages();
        if (options.deferRemote) return;
        await loadPreferences({ force: true, silent: true });
    }

    return {
        preferences,
        loading,
        saving,
        initialized,
        preferredAgentModel,
        loadFromStorage,
        loadPreferences,
        savePreferences,
        setLanguagePreference,
        bootstrap,
        applyRuntimePreferences,
    };
});
