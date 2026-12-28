/**
 * 运行时配置接口
 */

import backendAPI from './client';

let _runtimeDefaultsCache: any = null;
let _runtimeDefaultsPromise: Promise<any> | null = null;
let _runtimeDefaultsSeq = 0;
let _publicConfigCache: any = null;
let _publicConfigPromise: Promise<any> | null = null;
let _publicConfigSeq = 0;

export async function apiGetRuntimeMapTokens(options?: { silent?: boolean }) {
    if (options?.silent) {
        return backendAPI.get('/api/runtime-config/map-tokens', { silent: true } as any);
    }
    return backendAPI.get('/api/runtime-config/map-tokens');
}

/** 获取管理员配置的全局默认值（default_basemap_index 等），模块级共享去重缓存 */
export async function apiGetRuntimeDefaults(options?: { force?: boolean }) {
    if (!options?.force && _runtimeDefaultsCache !== null) {
        return _runtimeDefaultsCache;
    }
    if (!options?.force && _runtimeDefaultsPromise) {
        return _runtimeDefaultsPromise;
    }
    const seq = ++_runtimeDefaultsSeq;
    const req = backendAPI
        .get('/api/runtime-config/defaults')
        .then((res: any) => {
            if (seq === _runtimeDefaultsSeq) {
                _runtimeDefaultsCache = res;
            }
            return res;
        })
        .finally(() => {
            if (_runtimeDefaultsPromise === req) {
                _runtimeDefaultsPromise = null;
            }
        });
    _runtimeDefaultsPromise = req;
    return req;
}

/** 获取公开运行时配置（/api/config/public），模块级共享去重缓存 */
export async function apiGetPublicConfig(options?: { force?: boolean; silent?: boolean }) {
    if (!options?.force && _publicConfigCache !== null) {
        return _publicConfigCache;
    }
    if (!options?.force && _publicConfigPromise) {
        return _publicConfigPromise;
    }
    const seq = ++_publicConfigSeq;
    const req = backendAPI
        .get('/api/config/public', { silent: options?.silent !== false } as any)
        .then((res: any) => {
            if (seq === _publicConfigSeq) {
                _publicConfigCache = res;
            }
            return res;
        })
        .finally(() => {
            if (_publicConfigPromise === req) {
                _publicConfigPromise = null;
            }
        });
    _publicConfigPromise = req;
    return req;
}
