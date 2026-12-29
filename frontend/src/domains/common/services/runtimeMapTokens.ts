import { apiGetRuntimeMapTokens } from '@/api/backend/runtime';

interface RuntimeMapTokens {
    tiandituTk: string;
    cesiumIonToken: string;
    amapKey: string;
    ovitalTdtkey: string;
    henuArcgisToken: string;
    tiandituTokens: string[];
    cesiumIonTokens: string[];
    amapKeys: string[];
    ovitalTdtkeys: string[];
    henuArcgisTokens: string[];
}

const EMPTY_RUNTIME_TOKENS: RuntimeMapTokens = {
    tiandituTk: '',
    cesiumIonToken: '',
    amapKey: '',
    ovitalTdtkey: '',
    henuArcgisToken: '',
    tiandituTokens: [],
    cesiumIonTokens: [],
    amapKeys: [],
    ovitalTdtkeys: [],
    henuArcgisTokens: [],
};

let cachedTokens: RuntimeMapTokens = { ...EMPTY_RUNTIME_TOKENS };
let activeTokenIndexes = {
    tianditu_tk: 0,
    cesium_ion_token: 0,
    amap_key: 0,
    ovital_tdtkey: 0,
    henu_arcgis_token: 0,
};
let hasLoadedRuntimeTokens = false;
let lastLoadError: unknown = null;
let loadPromise: Promise<RuntimeMapTokens> | null = null;
let loadSeq = 0;
type RuntimeMapTokensListener = (tokens: RuntimeMapTokens) => void;
const tokenUpdateListeners = new Set<RuntimeMapTokensListener>();

function notifyRuntimeMapTokensUpdated(tokens: RuntimeMapTokens) {
    tokenUpdateListeners.forEach((listener) => {
        try {
            listener(tokens);
        } catch {
            // 单个订阅者异常不得影响其余订阅者
        }
    });
}

/** 是否已成功从后端加载过一次运行时地图 Token（HTTP 200 即视为已加载，避免无 key 环境反复请求） */
export function hasLoadedRuntimeMapTokens(): boolean {
    return hasLoadedRuntimeTokens;
}

/** 最近一次加载失败的原始错误（成功或清理后为 null） */
export function getLastRuntimeMapTokensError(): unknown {
    return lastLoadError;
}

/** 判断运行时地图 Token 加载错误是否属于可重试的瞬时故障 */
export function isTransientRuntimeMapTokensError(error: any): boolean {
    if (!error) return false;
    if (
        error.isSessionExpired === true
        || error.isCredentialError === true
        || error.isGuestInsufficient === true
        || error.isEmailBindingRequired === true
    ) {
        return false;
    }
    if (
        error.code === 'ERR_CANCELED'
        || error.name === 'AbortError'
        || error.name === 'CanceledError'
    ) {
        return false;
    }
    const status = Number(error.status ?? error.response?.status);
    if (Number.isFinite(status) && status > 0) {
        // 400 / 401 / 403 / 404 等客户端配置或鉴权错误不重试
        return status === 408 || status === 429 || status >= 500;
    }
    // 无 HTTP 状态码（断网、DNS、CORS/连接重置等）视为瞬时错误，允许有限重试
    return true;
}

/** 订阅运行时地图 Token 加载成功事件（返回取消订阅函数） */
export function onRuntimeMapTokensUpdated(listener: RuntimeMapTokensListener): () => void {
    tokenUpdateListeners.add(listener);
    return () => {
        tokenUpdateListeners.delete(listener);
    };
}

function normalizeRuntimeKeyName(keyName: any) {
    const normalized = String(keyName || '')
        .trim()
        .replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)
        .replace(/^_+/, '');
    if (normalized === 'cesium_ion_token' || normalized === 'cesium') return 'cesium_ion_token';
    if (normalized === 'tianditu_tk' || normalized === 'tianditu') return 'tianditu_tk';
    if (normalized === 'amap_key' || normalized === 'amap' || normalized === 'gaode') return 'amap_key';
    if (normalized === 'ovital_tdtkey' || normalized === 'ovital') return 'ovital_tdtkey';
    if (normalized === 'henu_arcgis_token' || normalized === 'henu_arcgis' || normalized === 'henu') {
        return 'henu_arcgis_token';
    }
    return '';
}

function normalizeTokenList(values: any = []) {
    const result = [];
    const seen = new Set();
    for (const value of Array.isArray(values) ? values : []) {
        const compact = String(value || '').trim();
        if (!compact || seen.has(compact)) continue;
        result.push(compact);
        seen.add(compact);
    }
    return result;
}

function toTokenArray(value: any) {
    if (Array.isArray(value)) return value;
    const compact = String(value || '').trim();
    return compact ? [compact] : [];
}

function normalizeRuntimeTokenPayload(payload: any = {}) {
    const data = payload?.data || payload || {};
    const pools = data.token_pools || data.tokenPools || {};
    const tiandituTokens = normalizeTokenList([
        data.tianditu_tk,
        data.tiandituTk,
        ...toTokenArray(pools.tianditu_tk || pools.tiandituTk),
    ]);
    const cesiumIonTokens = normalizeTokenList([
        data.cesium_ion_token,
        data.cesiumIonToken,
        ...toTokenArray(pools.cesium_ion_token || pools.cesiumIonToken),
    ]);
    const amapKeys = normalizeTokenList([
        data.amap_key,
        data.amapKey,
        ...toTokenArray(pools.amap_key || pools.amapKey),
    ]);
    const ovitalTdtkeys = normalizeTokenList([
        data.ovital_tdtkey,
        data.ovitalTdtkey,
        ...toTokenArray(pools.ovital_tdtkey || pools.ovitalTdtkey),
    ]);
    const henuArcgisTokens = normalizeTokenList([
        data.henu_arcgis_token,
        data.henuArcgisToken,
        ...toTokenArray(pools.henu_arcgis_token || pools.henuArcgisToken),
    ]);
    activeTokenIndexes = {
        tianditu_tk: Math.min(
            activeTokenIndexes.tianditu_tk || 0,
            Math.max(tiandituTokens.length - 1, 0),
        ),
        cesium_ion_token: Math.min(
            activeTokenIndexes.cesium_ion_token || 0,
            Math.max(cesiumIonTokens.length - 1, 0),
        ),
        amap_key: Math.min(
            activeTokenIndexes.amap_key || 0,
            Math.max(amapKeys.length - 1, 0),
        ),
        ovital_tdtkey: Math.min(
            activeTokenIndexes.ovital_tdtkey || 0,
            Math.max(ovitalTdtkeys.length - 1, 0),
        ),
        henu_arcgis_token: Math.min(
            activeTokenIndexes.henu_arcgis_token || 0,
            Math.max(henuArcgisTokens.length - 1, 0),
        ),
    };

    return {
        tiandituTk: tiandituTokens[activeTokenIndexes.tianditu_tk] || tiandituTokens[0] || '',
        cesiumIonToken:
            cesiumIonTokens[activeTokenIndexes.cesium_ion_token] || cesiumIonTokens[0] || '',
        amapKey: amapKeys[activeTokenIndexes.amap_key] || amapKeys[0] || '',
        ovitalTdtkey: ovitalTdtkeys[activeTokenIndexes.ovital_tdtkey] || ovitalTdtkeys[0] || '',
        henuArcgisToken:
            henuArcgisTokens[activeTokenIndexes.henu_arcgis_token] || henuArcgisTokens[0] || '',
        tiandituTokens,
        cesiumIonTokens,
        amapKeys,
        ovitalTdtkeys,
        henuArcgisTokens,
    };
}

export function getRuntimeMapTokensSync() {
    return { ...cachedTokens };
}

export function markRuntimeMapTokenFailed(keyName: any) {
    const normalizedKey = normalizeRuntimeKeyName(keyName);
    if (!normalizedKey) {
        return { switched: false, tokens: getRuntimeMapTokensSync() };
    }

    const poolKey = normalizedKey === 'cesium_ion_token' ? 'cesiumIonTokens'
        : normalizedKey === 'amap_key' ? 'amapKeys'
        : normalizedKey === 'ovital_tdtkey' ? 'ovitalTdtkeys'
        : normalizedKey === 'henu_arcgis_token' ? 'henuArcgisTokens'
        : 'tiandituTokens';
    const activeKey = normalizedKey === 'cesium_ion_token' ? 'cesiumIonToken'
        : normalizedKey === 'amap_key' ? 'amapKey'
        : normalizedKey === 'ovital_tdtkey' ? 'ovitalTdtkey'
        : normalizedKey === 'henu_arcgis_token' ? 'henuArcgisToken'
        : 'tiandituTk';
    const tokens = cachedTokens[poolKey] || [];
    if (tokens.length <= 1) {
        return { switched: false, tokens: getRuntimeMapTokensSync() };
    }

    const nextIndex = Math.min((activeTokenIndexes[normalizedKey] || 0) + 1, tokens.length - 1);
    if (nextIndex === activeTokenIndexes[normalizedKey]) {
        return { switched: false, tokens: getRuntimeMapTokensSync() };
    }

    activeTokenIndexes[normalizedKey] = nextIndex;
    cachedTokens = {
        ...cachedTokens,
        [activeKey]: tokens[nextIndex] || '',
    };
    return { switched: true, tokens: getRuntimeMapTokensSync() };
}

export async function loadRuntimeMapTokens({ force = false, silent = true } = {}) {
    if (hasLoadedRuntimeTokens && !force) {
        return getRuntimeMapTokensSync();
    }

    if (loadPromise && !force) {
        return loadPromise;
    }

    const seq = ++loadSeq;
    const req = (silent ? apiGetRuntimeMapTokens({ silent: true }) : apiGetRuntimeMapTokens())
        .then((payload) => {
            if (seq === loadSeq) {
                cachedTokens = normalizeRuntimeTokenPayload(payload);
                hasLoadedRuntimeTokens = true;
                lastLoadError = null;
                notifyRuntimeMapTokensUpdated(getRuntimeMapTokensSync());
            }
            return getRuntimeMapTokensSync();
        })
        .catch((error) => {
            if (seq === loadSeq) {
                lastLoadError = error;
            }
            if (!silent) {
                console.warn('[runtimeMapTokens] Failed to load runtime map tokens:', error);
            }
            // 加载失败不得标记 hasLoadedRuntimeTokens=true，避免永久锁死在空 token 态
            return getRuntimeMapTokensSync();
        })
        .finally(() => {
            if (loadPromise === req) {
                loadPromise = null;
            }
        });
    loadPromise = req;

    return req;
}

export function clearRuntimeMapTokensCache() {
    loadSeq += 1;
    cachedTokens = { ...EMPTY_RUNTIME_TOKENS };
    activeTokenIndexes = {
        tianditu_tk: 0,
        cesium_ion_token: 0,
        amap_key: 0,
        ovital_tdtkey: 0,
        henu_arcgis_token: 0,
    };
    hasLoadedRuntimeTokens = false;
    lastLoadError = null;
    loadPromise = null;
}
