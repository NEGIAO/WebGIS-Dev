/**
 * 构建版本基线与远端/缓存版本比较（落地页页脚与版本缓存的唯一读取入口）。
 *
 * 版本号 SSOT 是根 `README.md` 的「项目简介」行（Force_command §4/§5）：
 * `vite.config.ts` 在构建期用正则从 README 提取并注入全局常量 `__APP_VERSION__`。
 * 本模块直接消费该常量，**不再手工维护第二份版本字符串**——否则发布时必然漂移
 * （历史故障：README 已到 V3.7.34，页脚仍长期停在 V3.7.33）。
 *
 * 背景：页脚版本号此前完全依赖远端 README（raw.githubusercontent.com）与 localStorage 缓存，
 * 未推送 / 缓存未过期时页脚会滞后。现在以本地构建版本为基线，远端或缓存只有**更新**时才覆盖，
 * 避免旧值反向污染。
 */

declare const __APP_VERSION__: string;

// 与 useLandingGithubAndVersion 的 README 解析口径保持一致：前缀 v/V 均可（Worker/缓存可能给小写）。
const VERSION_PATTERN = /^v?(\d+)\.(\d+)(?:\.(\d+))?$/i;

function parseVersion(value: string): number[] | null {
    const matched = VERSION_PATTERN.exec(String(value || '').trim());
    if (!matched) return null;
    return [Number(matched[1]), Number(matched[2]), Number(matched[3] ?? 0)];
}

/**
 * 读取构建期注入的版本；非构建环境（单元测试 / 常量缺失）退化为 `V0.0.0`。
 * 退化值只用于兜底，不参与发布：真实发布版本始终来自 README。
 */
function resolveBuildVersion(): string {
    try {
        const raw = String(typeof __APP_VERSION__ === 'undefined' ? '' : __APP_VERSION__).trim();
        const parts = parseVersion(raw);
        return parts ? `V${parts.join('.')}` : 'V0.0.0';
    } catch {
        return 'V0.0.0';
    }
}

/** 本地构建版本（构建期从 README 提取，禁止手工改这里）。 */
export const LOCAL_APP_VERSION = resolveBuildVersion();

/**
 * 取两个版本号中较新的一个；任一无法解析时以本地构建版本为准。
 * @param local 本地构建版本（基线，不会被旧值覆盖）
 * @param candidate 远端 README、Worker 或本地缓存给出的版本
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
