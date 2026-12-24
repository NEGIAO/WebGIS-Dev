/**
 * 计费调用前置额度检查（V3.7.27）。
 *
 * 目的：在「点了才报错」之外，给用户一次「点之前就知道」的机会。
 * 后端对每个计费端点都会做权威预检（额度不足返回 402），本模块只是
 * 把同一判断前移到交互入口，避免用户连续触发无效请求。
 *
 * 数据源：`GET /api/auth/me`（免配额只读端点），快照缓存 20s，
 * 402 响应会顺带把权威值写回缓存，无需额外请求。
 */

import backendAPI from './backend/client';
import {
    getCachedQuotaSnapshot,
    getQuotaSnapshotGeneration,
    notifyQuotaExhausted,
    setCachedQuotaSnapshot,
    type QuotaSnapshot,
} from './quotaNotice';

let inflight: Promise<QuotaSnapshot | null> | null = null;
let inflightGeneration = -1;
let inflightSeq = 0;

/**
 * 读取当前配额快照（默认走 20s 缓存）。
 *
 * @param force 强制刷新（用户刚完成一次计费操作后需要准确值）
 * @returns 快照；无法获取（未登录/网络异常/身份已切换）返回 null，调用方应放行交给后端判定
 */
export async function fetchQuotaSnapshot(force = false): Promise<QuotaSnapshot | null> {
    const generation = getQuotaSnapshotGeneration();
    if (!force) {
        const cached = getCachedQuotaSnapshot();
        if (cached) return cached;
    }

    // 登录/登出/换号会递增代际号：旧身份的在途请求不得复用，也不得写回新身份缓存
    if (!inflight || inflightGeneration !== generation) {
        inflightGeneration = generation;
        const seq = ++inflightSeq;
        inflight = (async () => {
            try {
                const data: any = await backendAPI.get('/api/auth/me', { silent: true } as any);
                const quota = data?.quota;
                if (!quota || typeof quota !== 'object') return null;
                const role = String(data?.user?.role || '').trim().toLowerCase();
                const snapshot: QuotaSnapshot = {
                    limit: quota.limit ?? null,
                    used: quota.used ?? null,
                    remaining: quota.remaining ?? null,
                    role,
                    // 游客登录后即升为注册额度，这是唯一自助提升路径
                    can_upgrade: role === 'guest',
                };
                if (generation !== getQuotaSnapshotGeneration()) return null;
                setCachedQuotaSnapshot(snapshot);
                return snapshot;
            } catch {
                // 401/网络异常都不阻断业务：由真正的计费端点做权威判定
                return null;
            } finally {
                if (inflightSeq === seq) inflight = null;
            }
        })();
    }
    return inflight;
}

/**
 * 计费调用前确认额度是否够用；不够则弹出「登录提升额度」警告并返回 false。
 *
 * 注意：返回 true 不等于「一定成功」——并发下仍可能被后端 402 拦截，
 * 那属于正常竞态，由拦截器统一提示。
 *
 * @param cost 本次调用预计消耗的额度（默认 1）
 */
export async function ensureApiQuota(cost = 1): Promise<boolean> {
    const snapshot = await fetchQuotaSnapshot();
    if (!snapshot) return true;

    const remaining = snapshot.remaining;
    // null 语义是「无上限」（历史 admin 口径），不得当作 0 拦截
    if (remaining == null) return true;

    const required = Math.max(1, Number(cost) || 1);
    if (Number(remaining) >= required) return true;

    notifyQuotaExhausted({ ...snapshot, remaining: 0 });
    return false;
}
