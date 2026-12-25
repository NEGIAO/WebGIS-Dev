import { computed, ref } from 'vue';
import { coreMessages } from '@/locales/core';

const LANGUAGE_STORAGE_KEY = 'webgis_pref_language';

// 主语言 chunk 加载失败时的中性回退语言（与 getMessage 链保持一致）
// 显式标注为 string：否则会被推断成字面量 'en-US'，使下方 `FALLBACK_LANG !== 'zh-CN'`
// 被判为恒真死分支（TS2367）；这里要保留"回退语言可能被改掉"的语义。
const FALLBACK_LANG: string = 'en-US';

// 新增语言：在此注册 loader 即可，无需改其它逻辑
const LOCALE_LOADERS: Record<string, () => Promise<any>> = {
    'en-US': () => import('../../../locales/en-US'),
    'zh-CN': () => import('../../../locales/zh-CN'),
};

/**
 * 深拷贝 core 语言节点，避免 deepMerge 污染模块级 coreMessages。
 * @param {object|null|undefined} value
 * @returns {object}
 */
function cloneLocaleNode(value: any) {
    if (!value || typeof value !== 'object') return {};
    if (typeof structuredClone === 'function') {
        try {
            return structuredClone(value);
        } catch {
            // fall through
        }
    }
    return JSON.parse(JSON.stringify(value));
}

// messages 初始仅含 core（common/auth 等首屏键）；完整包异步 merge 后触发响应式
const messages = ref<Record<string, Record<string, any>>>({
    'zh-CN': cloneLocaleNode(coreMessages['zh-CN']),
    'en-US': cloneLocaleNode(coreMessages['en-US']),
});

const currentLanguage = ref(readInitialLanguage());

/** @type {Set<string>} 已成功加载完整 chunk 的语言 */
const loadedLocales = new Set();

/** 进行中的加载 Promise（按语言去重） */
const inflightLoads = new Map();

/** 最新一次请求的语言；异步完成时若不一致则丢弃结果 */
let loadingLang: any = null;

/**
 * 检测系统默认语言：浏览器语言以 zh 开头 → zh-CN，其它一律 en-US。
 * 无法读取导航器或异常时兜底 en-US。
 * @returns {'zh-CN'|'en-US'}
 */
export function detectSystemLanguage() {
    try {
        const raw =
            typeof navigator !== 'undefined'
                ? navigator.language || (navigator.languages && navigator.languages[0]) || ''
                : '';
        const compact = String(raw).trim().toLowerCase().replace('_', '-');
        return compact.startsWith('zh') ? 'zh-CN' : 'en-US';
    } catch {
        return 'en-US';
    }
}

function readInitialLanguage() {
    try {
        const stored = localStorage.getItem(LANGUAGE_STORAGE_KEY);
        if (stored != null && String(stored).trim() !== '') {
            return normalizeLocaleLanguage(stored);
        }
    } catch {
        /* storage 不可用（隐私模式等），走系统语言检测 */
    }
    // 无已保存偏好：跟随浏览器默认语言（中文环境 zh-CN，其它 en-US）
    return detectSystemLanguage();
}

/**
 * 归一化语言代码，仅支持 zh-CN / en-US。
 * 空值/缺失或不支持的语言（如历史脏数据 'fr'）= 未设置有效偏好 → 跟随浏览器默认语言。
 * @param {unknown} value
 * @returns {'zh-CN'|'en-US'}
 */
export function normalizeLocaleLanguage(value: any) {
    const compact = String(value || '')
        .trim()
        .toLowerCase()
        .replace('_', '-');
    if (compact === 'en-us') return 'en-US';
    if (compact === 'zh-cn') return 'zh-CN';
    return detectSystemLanguage();
}

/**
 * 设置当前界面语言，持久化到 localStorage，并自动触发对应完整语言包加载。
 * @param {unknown} value
 * @returns {'zh-CN'|'en-US'}
 */
export function setLocaleLanguage(value: any) {
    const next = normalizeLocaleLanguage(value);
    const changed = next !== currentLanguage.value;
    currentLanguage.value = next;
    if (typeof document !== 'undefined') {
        document.documentElement.lang = next;
    }
    try {
        localStorage.setItem(LANGUAGE_STORAGE_KEY, next);
        // 同步完整偏好缓存中的 language，避免 bootstrap 读到旧的 zh-CN 整包缓存
        const fullKey = 'webgis_user_preferences_cache';
        const raw = localStorage.getItem(fullKey);
        if (raw) {
            try {
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed === 'object') {
                    parsed.language = next;
                    localStorage.setItem(fullKey, JSON.stringify(parsed));
                }
            } catch {
                /* ignore corrupt cache */
            }
        }
    } catch {
        /* private mode / quota — runtime language still applied */
    }
    // 语言变化或当前语言尚未加载时自动拉 chunk（调用方无需再 loadLocaleMessages）
    if (changed || !loadedLocales.has(next)) {
        void loadLocaleMessages(changed);
    }
    return next;
}

const DANGEROUS_MERGE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * 深度合并 source → target（就地修改 target）。
 * 仅递归纯对象；数组与其它值直接覆盖；显式拒绝原型链污染键。
 * @param {object} target
 * @param {object} source
 * @returns {object}
 */
export function mergeLocaleMessages(target: Record<string, any>, source: Record<string, any>) {
    if (!target || typeof target !== 'object' || !source || typeof source !== 'object') {
        return target;
    }
    for (const key of Object.keys(source)) {
        if (DANGEROUS_MERGE_KEYS.has(key)) continue;
        const srcVal = source[key];
        const tgtVal = Object.prototype.hasOwnProperty.call(target, key) ? target[key] : undefined;
        if (
            srcVal &&
            typeof srcVal === 'object' &&
            !Array.isArray(srcVal) &&
            tgtVal &&
            typeof tgtVal === 'object' &&
            !Array.isArray(tgtVal)
        ) {
            mergeLocaleMessages(tgtVal, srcVal);
        } else {
            target[key] = srcVal;
        }
    }
    return target;
}

const deepMerge = mergeLocaleMessages;

/**
 * 确保 messages 上存在指定语言槽位（基于 core 深拷贝）。
 * @param {string} lang
 */
function ensureLanguageSlot(lang: string) {
    if (!messages.value[lang]) {
        const coreMap = coreMessages as Record<string, any>;
        messages.value[lang] = cloneLocaleNode(coreMap[lang] || coreMap[FALLBACK_LANG] || {});
    }
}

/**
 * 懒加载当前（或指定）语言的完整消息表并 merge 进 reactive messages。
 * 按语言去重；force=true 时即使已加载也重新 import merge。
 * 同语言 inflight 始终 join，避免 force 并发双 task 竞态。
 * @param {boolean} [force=false]
 * @returns {Promise<void>}
 */
export async function loadLocaleMessages(force = false) {
    const lang = currentLanguage.value;

    // 同语言进行中：一律 join。force 时等当前完成后再起一次真正的重载。
    if (inflightLoads.has(lang)) {
        const pending = inflightLoads.get(lang);
        if (!force) return pending;
        await pending;
        // 若 await 期间语言已切走，不再 force 重载旧语言
        if (currentLanguage.value !== lang) return;
    }

    if (!force && loadedLocales.has(lang)) return;

    loadingLang = lang;
    ensureLanguageSlot(lang);

    let task: Promise<void> | null = null;
    task = (async () => {
        try {
            const loader = LOCALE_LOADERS[lang] ?? LOCALE_LOADERS[FALLBACK_LANG];
            if (!loader) return;

            const mod = await loader();
            if (loadingLang !== lang) return;

            const fullMessages = mod.default || mod;
            deepMerge(messages.value[lang], fullMessages);
            // 触发顶层依赖 messages 的响应（deepMerge 就地改嵌套时更稳妥）
            messages.value = { ...messages.value };
            loadedLocales.add(lang);
        } catch (error) {
            console.warn(`[useLocale] Failed to load locale "${lang}":`, error);
            // 失败时把 fallback 文案写入**当前语言槽**，getMessage 仍能命中
            if (lang !== FALLBACK_LANG && LOCALE_LOADERS[FALLBACK_LANG]) {
                try {
                    const mod = await LOCALE_LOADERS[FALLBACK_LANG]();
                    if (loadingLang !== lang) return;
                    ensureLanguageSlot(lang);
                    deepMerge(messages.value[lang], mod.default || mod);
                    messages.value = { ...messages.value };
                } catch {
                    /* 仅剩 core messages */
                }
            }
        } finally {
            if (inflightLoads.get(lang) === task) {
                inflightLoads.delete(lang);
            }
        }
    })();

    inflightLoads.set(lang, task);
    return task;
}

/**
 * 按 path 取文案；顺序：当前语言 → FALLBACK_LANG → zh-CN → 原始 path。
 * @param {string} path
 * @returns {unknown}
 */
function getMessage(path: any) {
    const keys = String(path || '')
        .split('.')
        .filter(Boolean);
    const pick = (lang: string) =>
        keys.reduce(
            (node, key) => (node && typeof node === 'object' ? node[key] : undefined),
            messages.value[lang],
        );
    // 用 !== undefined：空字符串 '' 是合法文案，不能当缺失
    const current = pick(currentLanguage.value);
    if (current !== undefined) return current;
    if (currentLanguage.value !== FALLBACK_LANG) {
        const fallback = pick(FALLBACK_LANG);
        if (fallback !== undefined) return fallback;
    }
    if (currentLanguage.value !== 'zh-CN' && FALLBACK_LANG !== 'zh-CN') {
        const zh = pick('zh-CN');
        if (zh !== undefined) return zh;
    }
    return path;
}

/**
 * 简单 `{name}` 插值。
 * @param {unknown} template
 * @param {Record<string, unknown>} [params]
 * @returns {string}
 */
function interpolate(template: any, params: any = {}) {
    return String(template).replace(/\{(\w+)\}/g, (_, key) => {
        return Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : `{${key}}`;
    });
}

/**
 * 翻译入口。
 * @param {string} path
 * @param {Record<string, unknown>} [params]
 * @returns {string}
 */
export function translate(path: string, params: Record<string, any> = {}) {
    return interpolate(getMessage(path), params);
}

/**
 * 当前界面语言（非组件环境读取用；在 computed 内调用会建立响应式依赖）。
 * @returns {'zh-CN'|'en-US'}
 */
export function getLocaleLanguage() {
    return currentLanguage.value;
}

/**
 * Vue 组合式 API 封装。
 * @returns {{ language: import('vue').ComputedRef<string>, setLanguage: typeof setLocaleLanguage, t: typeof translate, loadLocaleMessages: typeof loadLocaleMessages }}
 */
export function useLocale() {
    return {
        language: computed(() => currentLanguage.value),
        setLanguage: setLocaleLanguage,
        t: translate,
        loadLocaleMessages,
    };
}
