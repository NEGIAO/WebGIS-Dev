/**
 * ESRI Wayback 瓦片版本探测结果。
 *
 * 浏览器直连 wayback-*.maptiles.arcgis.com 的 HEAD 请求会被 CORS 拦，且拿不到
 * 301/302 跳转后的最终 release；按项目约定，第三方请求统一经 CF Worker
 * `negiao-api` 的 `/api/wayback/resolve` 封装，前端只消费结构化 JSON。
 */
import { WAYBACK_RESOLVE_URL } from '@/config/publicRuntime';

export interface WaybackTileStatus {
    /** 上游是否返回可用瓦片（404 时为 false，但 transport 正常） */
    ok: boolean;
    /** 上游 HTTP 状态码；transport 失败时为 null */
    status: number | null;
    /** 跳转后最终 release（瓦片实际「上线版本」） */
    release: string | null;
    /** 跳转后的最终瓦片 URL */
    finalUrl: string | null;
    /** Worker 回源时间（ISO 8601，带 +08:00 偏移） */
    fetchedAt: string | null;
}

/**
 * 查询瓦片实际生效的 release。
 * @param tileUrl 已实例化的 Wayback 瓦片 URL（含 release/z/y/x）
 * @param endpoint Worker 探测接口，默认取公开运行时配置
 * @param timeoutMs 前端兜底超时；Worker 自身 6s 回源超时
 * @returns 结构化状态；网络/超时/响应异常统一返回 null，由调用方降级展示
 */
export async function resolveWaybackTileStatus(
    tileUrl: string,
    endpoint: string = WAYBACK_RESOLVE_URL,
    timeoutMs = 8000,
): Promise<WaybackTileStatus | null> {
    if (!tileUrl) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(`${endpoint}?tile=${encodeURIComponent(tileUrl)}`, {
            headers: { Accept: 'application/json' },
            signal: controller.signal,
        });
        if (!response.ok) return null;
        const data: any = await response.json();
        if (!data || typeof data.ok !== 'boolean') return null;
        const rawStatus = data.status;
        const status = rawStatus === null || rawStatus === undefined || rawStatus === ''
            ? NaN
            : Number(rawStatus);
        return {
            ok: data.ok,
            status: Number.isFinite(status) ? status : null,
            release: typeof data.release === 'string' ? data.release : null,
            finalUrl: typeof data.finalUrl === 'string' ? data.finalUrl : null,
            fetchedAt: typeof data.fetchedAt === 'string' ? data.fetchedAt : null,
        };
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}
