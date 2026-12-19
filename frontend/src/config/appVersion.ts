/**
 * 构建版本基线与远端/缓存/URL 版本比较（落地页首屏徽章、页脚与版本缓存的唯一读取入口）。
 *
 * 版本号 SSOT 是根 `README.md` 的「项目简介」行（Force_command §4/§5）：
 * `vite.config.ts` 在构建期用正则从 README 提取并注入全局常量 `__APP_VERSION__`。
 * 本模块直接消费该常量，**不再手工维护第二份版本字符串**——否则发布时必然漂移
 * （历史故障：README 已到 V3.7.34，页脚仍长期停在 V3.7.33）。
 *
 * 背景：页脚版本号此前完全依赖远端 README（raw.githubusercontent.com）与 localStorage 缓存，
 * 未推送 / 缓存未过期时页脚会滞后。现在以本地构建版本为基线，远端或缓存只有**更新**时才覆盖，
 * 避免旧值反向污染。URL `?v=`（`appVersionQuery` 由同一常量派生写入）作为候选来源之一，
 * 同走「只更新、不回退」闸门。
 */

declare const __APP_VERSION__: string;

/** 退化占位版本：构建期未能从 README 提取时的兜底值，只用于比较，不对外展示。 */
export const FALLBACK_APP_VERSION = 'V0.0.0';

// 与 useLandingGithubAndVersion 的 README 解析口径保持一致：前缀 v/V 均可（Worker/缓存可能给小写）。
const VERSION_PATTERN = /^v?(\d+)\.(\d+)(?:\.(\d+))?$/i;

function parseVersion(value: string): number[] | null {
    const matched = VERSION_PATTERN.exec(String(value || '').trim());
    if (!matched) return null;
    return [Number(matched[1]), Number(matched[2]), Number(matched[3] ?? 0)];
}

/** 是否为退化占位版本（无法解析或三段全 0）：展示层据此隐藏版本徽章。 */
export function isFallbackVersion(version: unknown): boolean {
    const parts = parseVersion(String(version ?? ''));
    return !parts || parts.every((part) => part === 0);
}

/**
 * 读取构建期注入的版本；非构建环境（单元测试 / 常量缺失）退化为 `V0.0.0`。
 * 退化值只用于兜底，不参与发布：真实发布版本始终来自 README。
 */
function resolveBuildVersion(): string {
    try {
        const raw = String(typeof __APP_VERSION__ === 'undefined' ? '' : __APP_VERSION__).trim();
        const parts = parseVersion(raw);
        return parts ? `V${parts.join('.')}` : FALLBACK_APP_VERSION;
    } catch {
        return FALLBACK_APP_VERSION;
    }
}

/** 本地构建版本（构建期从 README 提取，禁止手工改这里）。 */
export const LOCAL_APP_VERSION = resolveBuildVersion();

/**
 * 取两个版本号中较新的一个；任一无法解析时以本地构建版本为准。
 * @param local 本地构建版本（基线，不会被旧值覆盖）
 * @param candidate URL `?v=`、远端 README、Worker 或本地缓存给出的版本
 */
export function pickNewerVersion(local: string, candidate: string): string {
    const localParts = parseVersion(local);
    const candidateParts = parseVersion(candidate);
    if (!localParts || !candidateParts) return local;

    for (let i = 0; i < 3; i += 1) {
        if (candidateParts[i] > localParts[i]) return `V${candidateParts.join('.')}`;
        if (candidateParts[i] < localParts[i]) return local;
    }
    return local;
}

/** URL search 中承载版本号的参数名，与 `url-state/appVersionQuery.ts` 的写入键一致 */
const VERSION_QUERY_KEY = 'v';

/**
 * 从 URL search 读取 `?v=` 版本（`appVersionQuery` 注入的纯数字串，如 `v=3.7.42`）。
 * 纯函数：查询串由调用方传入，本模块不触碰 window。
 *
 * @returns 规范化版本（`V3.7.42`）；缺省、非法或退化占位值一律返回空串
 */
export function readUrlAppVersion(search: string): string {
    let raw: string;
    try {
        raw = new URLSearchParams(search).get(VERSION_QUERY_KEY) || '';
    } catch {
        return '';
    }
    if (isFallbackVersion(raw)) return '';
    const parts = parseVersion(raw);
    return parts ? `V${parts.join('.')}` : '';
}
