/**
 * 浏览器定位共享请求（仅 domains/common，零 OL/Cesium 依赖）。
 *
 * 启动期访问记录上报（useHomeVisitLogger）与定位初始化（useUserLocation）
 * 几乎同时调用 navigator.geolocation.getCurrentPosition()，会产生双路并发 GPS 请求。
 * 本模块按 navigator.geolocation 对象实例与精度等级合并在途请求并短窗口复用成功结果：
 * - WeakMap 按 geolocation 实例隔离，确保测试中每次 stub 新对象互不串扰；
 * - 失败绝不缓存，下次调用立即重发；
 * - 每个调用方保留独立超时语义：短超时调用方提前 reject({ code: 3 })，不中断长超时调用方。
 */

export interface SharedGeolocationOptions {
    enableHighAccuracy?: boolean;
    timeout?: number;
    maximumAge?: number;
}

interface CachedPositionEntry {
    position: GeolocationPosition;
    cachedAt: number;
    expiresAt: number;
}

interface GeolocationBucket {
    inFlight: Map<string, Promise<GeolocationPosition>>;
    cache: Map<string, CachedPositionEntry>;
}

const DEFAULT_MAX_SHARED_AGE_MS = 15_000;
const MIN_NATIVE_TIMEOUT_MS = 5_000;

let cacheGeneration = 0;
const bucketsByApi = new WeakMap<object, { generation: number; bucket: GeolocationBucket }>();

function getBucketForApi(api: object): GeolocationBucket {
    const existing = bucketsByApi.get(api);
    if (existing && existing.generation === cacheGeneration) {
        return existing.bucket;
    }
    const fresh: GeolocationBucket = {
        inFlight: new Map(),
        cache: new Map(),
    };
    bucketsByApi.set(api, { generation: cacheGeneration, bucket: fresh });
    return fresh;
}

function createTimeoutError(timeoutMs: number): GeolocationPositionError {
    return {
        code: 3,
        message: `Geolocation timeout after ${timeoutMs}ms`,
        PERMISSION_DENIED: 1,
        POSITION_UNAVAILABLE: 2,
        TIMEOUT: 3,
    } as GeolocationPositionError;
}

function raceCallerTimeout(
    sharedPromise: Promise<GeolocationPosition>,
    timeoutMs: number,
): Promise<GeolocationPosition> {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        return sharedPromise;
    }
    return new Promise<GeolocationPosition>((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            reject(createTimeoutError(timeoutMs));
        }, timeoutMs);
        sharedPromise.then(
            (pos) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(pos);
            },
            (err) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(err);
            },
        );
    });
}

/** 清理共享定位缓存与在途映射（供单元测试隔离使用）。 */
export function clearSharedGeolocationCache(): void {
    cacheGeneration += 1;
}

/**
 * 发起或复用共享的浏览器 GPS 定位请求。
 */
export function requestSharedBrowserPosition(
    options: SharedGeolocationOptions = {},
): Promise<GeolocationPosition> {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
        return Promise.reject(new Error('浏览器不支持定位功能'));
    }

    const api = navigator.geolocation;
    const enableHighAccuracy = options.enableHighAccuracy !== false;
    const callerTimeout = Number.isFinite(options.timeout) ? Number(options.timeout) : MIN_NATIVE_TIMEOUT_MS;
    const callerMaxAge = Number.isFinite(options.maximumAge) ? Math.max(0, Number(options.maximumAge)) : 60_000;
    const tierKey = enableHighAccuracy ? 'high' : 'low';
    const bucket = getBucketForApi(api as unknown as object);
    const now = Date.now();
    const freshWindowMs = Math.min(DEFAULT_MAX_SHARED_AGE_MS, callerMaxAge);

    const cached = bucket.cache.get(tierKey);
    if (cached && cached.expiresAt > now) {
        if (callerMaxAge > 0 && now - cached.cachedAt <= freshWindowMs) {
            return Promise.resolve(cached.position);
        }
    } else if (cached) {
        bucket.cache.delete(tierKey);
    }

    const existingPromise = bucket.inFlight.get(tierKey);
    if (existingPromise) {
        return raceCallerTimeout(existingPromise, callerTimeout);
    }

    const nativeTimeout = Math.max(callerTimeout, MIN_NATIVE_TIMEOUT_MS);
    const nativeMaxAge = Math.max(callerMaxAge, DEFAULT_MAX_SHARED_AGE_MS);
    const requestGeneration = cacheGeneration;

    const sharedPromise = new Promise<GeolocationPosition>((resolve, reject) => {
        let settled = false;
        const safetyTimer = setTimeout(() => {
            if (settled) return;
            settled = true;
            reject(createTimeoutError(nativeTimeout + 2_500));
        }, nativeTimeout + 2_500);
        const finishResolve = (position: GeolocationPosition) => {
            if (settled) return;
            settled = true;
            clearTimeout(safetyTimer);
            const ts = Date.now();
            if (requestGeneration === cacheGeneration && freshWindowMs > 0) {
                bucket.cache.set(tierKey, {
                    position,
                    cachedAt: ts,
                    expiresAt: ts + freshWindowMs,
                });
            }
            resolve(position);
        };
        const finishReject = (error: unknown) => {
            if (settled) return;
            settled = true;
            clearTimeout(safetyTimer);
            reject(error);
        };
        try {
            api.getCurrentPosition(
                finishResolve,
                finishReject,
                {
                    enableHighAccuracy,
                    timeout: nativeTimeout,
                    maximumAge: nativeMaxAge,
                },
            );
        } catch (error) {
            finishReject(error);
        }
    }).finally(() => {
        if (bucket.inFlight.get(tierKey) === sharedPromise) {
            bucket.inFlight.delete(tierKey);
        }
    });

    bucket.inFlight.set(tierKey, sharedPromise);
    return raceCallerTimeout(sharedPromise, callerTimeout);
}
