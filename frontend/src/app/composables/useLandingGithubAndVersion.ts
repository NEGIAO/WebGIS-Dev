/**
 * 功能名称：落地页 GitHub 开源指标、Star 趋势图与版本号（首屏徽章 / 页脚）拉取、本地缓存能力层
 * 说    明：从 LandingView.ts 抽离 GitHub Stars/Forks/UpdatedAt、Worker 边缘代理竞速、
 *           Star History 趋势图降级兜底及版本号解析（构建基线 + URL `?v=` + 远端 README）
 *           与 localStorage 缓存。
 */
import { computed, ref, type Ref } from 'vue';
import { GITHUB_STATS_WORKER_URL } from '../../config/publicRuntime';
import {
    isFallbackVersion,
    LOCAL_APP_VERSION,
    pickNewerVersion,
    readUrlAppVersion,
} from '../../config/appVersion';

const GITHUB_REPO = 'NEGIAO/WebGIS-Dev';
const GITHUB_API_URL = `https://api.github.com/repos/${GITHUB_REPO}`;
const GITHUB_CACHE_KEY = 'webgis-github-stats-v1';
const GITHUB_CACHE_TTL_MS = 10 * 60 * 1000;
export const GITHUB_PAGE_URL = `https://github.com/${GITHUB_REPO}`;

export const STAR_HISTORY_PAGE_URL =
    'https://www.star-history.com/?repos=NEGIAO%2FWebGIS-Dev&type=timeline&legend=top-left';

const STAR_CHART_URL = GITHUB_STATS_WORKER_URL
    ? ''
    : 'https://api.star-history.com/chart?repos=NEGIAO/WebGIS-Dev&type=timeline&legend=top-left&sealed_token=B5ReoH7FL9EMbjs7rJJ3APlIoYZwGKo3g2gC_4_0LxIrQ--e5uhUrYXR7UEBcnb3CU48BAX9--IyzI-TxTszy8HrMJ3oVSVvfowMjrMOxY8n477EUd4_Ip6F8EMaHsKX6H5b1JjudmBoRUn3HxJ1R6zxt3lO1CKGidFnlqFb2W_TXYy_sTk3AS3rn8v8';

const WORKER_STATS_URL = GITHUB_STATS_WORKER_URL ? `${GITHUB_STATS_WORKER_URL}/api/stats` : '';
const WORKER_CHART_URL = GITHUB_STATS_WORKER_URL ? `${GITHUB_STATS_WORKER_URL}/api/chart` : '';
const WORKER_TIMEOUT_MS = 8000;

const README_URL = 'https://raw.githubusercontent.com/NEGIAO/WebGIS-Dev/main/README.md';
const VERSION_CACHE_KEY = 'webgis-app-version-v1';

export interface UseLandingGithubAndVersionOptions {
    language: Ref<string>;
    t: (key: string, params?: Record<string, any>) => string;
}

export function useLandingGithubAndVersion({ language, t }: UseLandingGithubAndVersionOptions) {
    const githubStars = ref<number | null>(null);
    const githubForks = ref<number | null>(null);
    const githubUpdatedAt = ref('');
    const githubIsLive = ref(false);
    const chartUseFallback = ref(false);
    const chartDead = ref(false);
    /** 构建基线 / 缓存 / Worker / README 给出的版本（可写回 localStorage；不含 URL 候选）。 */
    const remoteVersion = ref(LOCAL_APP_VERSION);

    /* URL 根 search 的 `?v=`（appVersionQuery 在入口注入）是只读派生候选：与缓存 / Worker /
       远端 README 同走「只更新、不回退」闸门，但**不写回 localStorage** —— 用户可改 URL。
       本 composable 在组件 setup 阶段创建，晚于 main.ts 的 injectAppVersionToUrl()，
       故同步读取即可拿到；SSR / 单测无 window 时跳过。 */
    const urlVersion = readUrlAppVersion(typeof window === 'undefined' ? '' : window.location.search);

    /** 只接受不比当前版本更旧的版本，避免 URL / 远端 README / 缓存 / Worker 以任意到达顺序把版本拉回旧值。 */
    const applyVersion = (candidate: unknown) => {
        const text = String(candidate || '').trim();
        if (!text) return;
        remoteVersion.value = pickNewerVersion(remoteVersion.value, text);
    };

    /** 展示版本 = 构建基线/远端来源与 URL 候选中较新者（不写入 localStorage）。 */
    const appVersion = computed(() => pickNewerVersion(remoteVersion.value, urlVersion));

    /** 首屏版本徽章：退化占位值（V0.0.0）不展示，不把"读取失败"当成版本号亮给访客。 */
    const heroVersion = computed(() => (isFallbackVersion(appVersion.value) ? '' : appVersion.value));

    const formatCount = (value: number | null) => {
        if (value == null) return '—';
        try {
            return Number(value).toLocaleString(language.value === 'zh-CN' ? 'zh-CN' : 'en-US');
        } catch {
            return String(value);
        }
    };

    const formattedStars = computed(() => formatCount(githubStars.value));
    const formattedForks = computed(() => formatCount(githubForks.value));

    const starChartSrc = computed(() => {
        if (chartUseFallback.value) return STAR_CHART_URL;
        return WORKER_CHART_URL || STAR_CHART_URL;
    });

    const githubUpdatedParts = computed(() => {
        if (!githubUpdatedAt.value) return null;
        try {
            const date = new Date(githubUpdatedAt.value);
            if (Number.isNaN(date.getTime())) return null;
            const pad = (value: number) => String(value).padStart(2, '0');
            return {
                day: pad(date.getDate()),
                ym: `${date.getFullYear()}.${pad(date.getMonth() + 1)}`,
            };
        } catch {
            return null;
        }
    });

    /* 页脚「已迭代至」与首屏徽章同源：版本退化时走无版本号的兜底文案 */
    const ossOriginText = computed(() =>
        heroVersion.value
            ? t('landing.ossOrigin', { version: heroVersion.value })
            : t('landing.ossOriginFallback'),
    );

    const onChartError = () => {
        if (!chartUseFallback.value && WORKER_CHART_URL) chartUseFallback.value = true;
        else chartDead.value = true;
    };

    function readGithubCache(): any {
        try {
            const raw = localStorage.getItem(GITHUB_CACHE_KEY);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (
                !parsed ||
                typeof parsed !== 'object' ||
                typeof parsed.stars !== 'number' ||
                typeof parsed.forks !== 'number'
            ) {
                return null;
            }
            if (Date.now() - Number(parsed.fetchedAt || 0) > GITHUB_CACHE_TTL_MS * 6) return null;
            return parsed;
        } catch {
            return null;
        }
    }

    const fetchGithubStats = async () => {
        try {
            const response = await fetch(GITHUB_API_URL, {
                headers: { Accept: 'application/vnd.github+json' },
            });
            if (!response.ok) throw new Error(`GitHub API ${response.status}`);
            const data: any = await response.json();
            if (typeof data.stargazers_count === 'number') githubStars.value = data.stargazers_count;
            if (typeof data.forks_count === 'number') githubForks.value = data.forks_count;
            githubUpdatedAt.value = data.pushed_at || data.updated_at || '';
            githubIsLive.value = true;
            try {
                localStorage.setItem(
                    GITHUB_CACHE_KEY,
                    JSON.stringify({
                        stars: githubStars.value,
                        forks: githubForks.value,
                        updatedAt: githubUpdatedAt.value,
                        fetchedAt: Date.now(),
                    }),
                );
            } catch {
                /* 隐私模式无存储也照常展示实时值 */
            }
        } catch (error) {
            console.warn('[Landing] GitHub stats fetch failed, keep cache/fallback:', error);
        }
    };

    const parseVersionFromReadme = (markdown: string) => {
        if (!markdown || typeof markdown !== 'string') return '';
        const declared = markdown.match(/当前版本\s*[Vv]?(\d+\.\d+(?:\.\d+)?)/);
        if (declared) return `V${declared[1]}`;
        const tableRow = markdown.match(/\|\s*\*\*V(\d+\.\d+\.\d+)\*\*\s*\|/);
        if (tableRow) return `V${tableRow[1]}`;
        const footer = markdown.match(/<sub>V(\d+\.\d+\.\d+)/);
        if (footer) return `V${footer[1]}`;
        return '';
    };

    const fetchAppVersion = async () => {
        try {
            const cached = localStorage.getItem(VERSION_CACHE_KEY);
            if (cached) applyVersion(cached);
        } catch {
            /* 隐私模式无存储则直接走网络 */
        }
        try {
            const response = await fetch(README_URL, { cache: 'no-store' });
            if (!response.ok) throw new Error(`README ${response.status}`);
            const version = parseVersionFromReadme(await response.text());
            if (version) {
                applyVersion(version);
                try {
                    localStorage.setItem(VERSION_CACHE_KEY, remoteVersion.value);
                } catch {
                    /* 隐私模式无存储也照常展示本次解析值 */
                }
            }
        } catch (error) {
            console.warn('[Landing] README version fetch failed, keep cache/fallback:', error);
        }
    };

    async function fetchJsonWithTimeout(url: string, timeoutMs = WORKER_TIMEOUT_MS) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await fetch(url, { signal: controller.signal, cache: 'no-store' });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return await response.json();
        } finally {
            clearTimeout(timer);
        }
    }

    const applyLocalCaches = () => {
        const cached = readGithubCache();
        if (cached) {
            githubStars.value = cached.stars;
            githubForks.value = cached.forks;
            githubUpdatedAt.value = cached.updatedAt || '';
        }
        try {
            const version = localStorage.getItem(VERSION_CACHE_KEY);
            if (version) applyVersion(version);
        } catch {
            /* 隐私模式无存储则等待网络 */
        }
    };

    function persistLocalCaches() {
        try {
            localStorage.setItem(
                GITHUB_CACHE_KEY,
                JSON.stringify({
                    stars: githubStars.value,
                    forks: githubForks.value,
                    updatedAt: githubUpdatedAt.value,
                    fetchedAt: Date.now(),
                }),
            );
        } catch {
            /* 隐私模式无存储也照常展示本次值 */
        }
        try {
            if (remoteVersion.value) localStorage.setItem(VERSION_CACHE_KEY, remoteVersion.value);
        } catch {
            /* 同上 */
        }
    }

    const fetchViaWorker = async () => {
        if (!WORKER_STATS_URL) return false;
        try {
            const data: any = await fetchJsonWithTimeout(WORKER_STATS_URL);
            if (!data || typeof data !== 'object') return false;
            let useful = false;
            if (typeof data.stars === 'number') {
                githubStars.value = data.stars;
                githubIsLive.value = true;
                useful = true;
            }
            if (typeof data.forks === 'number') {
                githubForks.value = data.forks;
                useful = true;
            }
            if (data.updatedAt) githubUpdatedAt.value = data.updatedAt;
            if (data.version) {
                // 与 README / localStorage 同一条校验：旧值或非法值不得覆盖本地构建基线。
                applyVersion(data.version);
                useful = true;
            }
            if (!useful) return false;
            persistLocalCaches();
            return true;
        } catch (error) {
            console.warn('[Landing] Worker stats failed, fallback to direct GitHub:', error);
            return false;
        }
    };

    return {
        githubStars,
        githubForks,
        githubUpdatedAt,
        githubIsLive,
        chartUseFallback,
        chartDead,
        appVersion,
        heroVersion,
        formatCount,
        formattedStars,
        formattedForks,
        starChartSrc,
        githubUpdatedParts,
        ossOriginText,
        onChartError,
        fetchGithubStats,
        parseVersionFromReadme,
        fetchAppVersion,
        applyLocalCaches,
        fetchViaWorker,
    };
}
