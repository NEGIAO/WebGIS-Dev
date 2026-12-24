/**
 * 平台 API 额度耗尽的统一提示与快照缓存（V3.7.27）。
 *
 * 设计动机：额度耗尽（402 `QUOTA_EXCEEDED`）与上游限流（429）是两种语义，
 * 但此前共用 429 且拦截器「静默 reject」，各调用点只能自行猜原因——搜索链路
 * 最终退化成「地点搜索失败，请稍后重试」这种与真实原因无关的通用文案。
 *
 * 本模块只负责「说清楚」：把结构化配额信息渲染成一句可操作的话
 * （谁、用掉多少、还能不能自助提升），并以节流方式弹出常驻警告。
 * 不负责发请求——请求侧见 `quotaGuard.ts`，避免与 axios 实例形成循环依赖。
 */

import { useMessage } from '@common/shell/useMessage';
import { translate, useLocale } from '@common/app/useLocale';

/** 后端 402 detail 的结构化配额快照（字段缺失时一律按「未知」处理） */
export interface QuotaSnapshot {
    limit?: number | null;
    used?: number | null;
    remaining?: number | null;
    /** guest / registered / admin */
    role?: string;
    /** 游客可经登录/注册自助提升额度 */
    can_upgrade?: boolean;
    /** 注册用户的日额度，用于把「提升多少」说清楚 */
    registered_limit?: number | null;
    /** 后端原始文案：结构化字段缺失时兜底，避免显示「(?/?)」 */
    message?: string;
}

/** 同一额度状态 10s 内只提醒一次：并发请求（天气一次取点 3 个）不应刷屏 */
const NOTICE_THROTTLE_MS = 10_000;
/** 预检快照缓存时长：避免每次搜索都先打一次 /auth/me */
const SNAPSHOT_TTL_MS = 20_000;

let lastNoticeAt = 0;
let lastNoticeKey = '';

let cachedSnapshot: QuotaSnapshot | null = null;
let cachedAt = 0;
let snapshotGeneration = 0;

const { warning } = useMessage();

/**
 * 生成额度耗尽提示文案。
 *
 * 三种角色给出三条不同的出路，避免「额度没了」被笼统说成「稍后重试」：
 * - 游客：登录/注册可提升到注册额度（唯一自助路径）；
 * - 注册用户：等次日重置或找管理员；
 * - 管理员：去后台调额度（自己就是管理员）。
 */
export function buildQuotaExhaustedText(quota: QuotaSnapshot = {}): string {
    const hasNumbers = quota.used != null || quota.limit != null;
    const fallback = String(quota.message || '').trim();
    // 结构化字段缺失时（旧后端/中间层丢弃字段）直接复用后端文案：
    // 宁可少一句「怎么提升」，也不能显示「（?/?）」这种让用户看不懂的占位符。
    if (!hasNumbers && fallback) return fallback;

    const used = quota.used == null ? '?' : String(quota.used);
    const limit = quota.limit == null ? '?' : String(quota.limit);
    const head = translate('apiQuota.exhausted', { used, limit });
    // 语言包尚未加载时 translate 会原样返回 key 路径：此时退回后端原文，
    // 避免首屏极早期出现「apiQuota.exhausted」这类未翻译文案。
    if (head.includes('apiQuota.') && fallback) return fallback;

    const isZh = String(useLocale().language.value || '').toLowerCase().startsWith('zh');
    const joiner = isZh ? '。' : '. ';
    const tail = isZh ? '。' : '.';
    const role = String(quota.role || '').trim().toLowerCase();
    if (role === 'guest' || quota.can_upgrade === true) {
        // 预检路径（/auth/me）拿不到注册额度，此时不能渲染成「提升至 — 次/日」
        const registered = Number(quota.registered_limit);
        if (!Number.isFinite(registered) || registered <= 0) {
            return `${head}${joiner}${translate('apiQuota.guestHintGeneric')}${tail}`;
        }
        return `${head}${joiner}${translate('apiQuota.guestHint', { registered: String(registered) })}${tail}`;
    }
    if (role === 'admin') {
        return `${head}${joiner}${translate('apiQuota.adminHint')}${tail}`;
    }
    return `${head}${joiner}${translate('apiQuota.memberHint')}${tail}`;
}

/**
 * 弹出额度耗尽警告（常驻，需用户手动关闭）。
 *
 * 节流键包含 limit/used：额度变化（次日重置后再次耗尽）会重新提醒，
 * 而同一轮并发请求只提醒一次。
 */
export function notifyQuotaExhausted(quota: QuotaSnapshot = {}): void {
    const key = `${quota.limit ?? ''}|${quota.used ?? ''}|${quota.role ?? ''}`;
    const now = Date.now();
    if (key === lastNoticeKey && now - lastNoticeAt < NOTICE_THROTTLE_MS) return;

    lastNoticeKey = key;
    lastNoticeAt = now;
    // duration: 0 表示不自动消失：额度耗尽不是「一闪而过」的瞬时错误，
    // 用户需要看清「为什么不能用了」和「怎么恢复」。
    warning(buildQuotaExhaustedText(quota), { duration: 0, closable: true });
}

/**
 * 写入额度快照缓存（402 响应会带回权威值，可直接覆盖）。
 *
 * @param expectedGeneration 请求发出时捕获的缓存代际号。若传入且期间身份已切换
 *   （login/logout 调用 clearCachedQuotaSnapshot 递增代际），则丢弃这份迟到响应，
 *   避免游客额度的快照写回已登录身份（同 quotaGuard 的在途请求保护）。
 */
export function setCachedQuotaSnapshot(
    quota: QuotaSnapshot,
    expectedGeneration?: number,
): void {
    if (expectedGeneration !== undefined && expectedGeneration !== snapshotGeneration) return;
    cachedSnapshot = { ...quota };
    cachedAt = Date.now();
}

/** 读取未过期的额度快照；过期或未写入返回 null */
export function getCachedQuotaSnapshot(): QuotaSnapshot | null {
    if (!cachedSnapshot) return null;
    if (Date.now() - cachedAt > SNAPSHOT_TTL_MS) return null;
    return cachedSnapshot;
}

/** 主动失效缓存（额度可能已被其他标签页消耗 / 登录换号 / 登出后身份变化） */
export function clearCachedQuotaSnapshot(): void {
    cachedSnapshot = null;
    cachedAt = 0;
    snapshotGeneration += 1;
}

/**
 * 缓存代际号：每次 clear 递增。quotaGuard 用它识别「请求在途期间身份已切换」
 * 的迟到响应，避免把旧身份（游客）的额度快照写回新身份（已登录）的缓存。
 */
export function getQuotaSnapshotGeneration(): number {
    return snapshotGeneration;
}
