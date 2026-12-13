/**
 * unifiedActionRouter.js — 统一图层操作路由器（OL / Cesium 双引擎）
 *
 * 设计（详见 Docs/TODO/archive/unified-layer-management-refactor-plan.md §P1）：
 * - 每引擎注册一张 { method: fn } 处理器表，由各 Container 挂载时注入
 * - action = { method, payload, engine? }；engine 缺省回落到当前引擎
 * - 处理器返回 false 视为未处理（调用方可降级）；其余视为已处理
 *
 * 边界：本模块只做分发，不持有任何引擎对象——引擎句柄生命周期归 Container。
 */

const handlers = new Map(); // engine → { methodName: fn }

/**
 * 引擎挂载时注入处理器表
 *
 * **合并而非覆盖**（V3.7.21 修正）：处理器表可能由多个组合函数分别补充
 * （容器级基础动作 + 业务级动作），覆盖语义会让后注册方静默丢掉先注册的方法，
 * 表现为「某个动作时灵时不灵，取决于挂载顺序」。卸载时统一 `unregister` 清理。
 */
export function registerEngineHandlers(engine: string, api: Record<string, any>) {
    if (!engine || !api || typeof api !== 'object') return;
    const key = String(engine).toLowerCase();
    const current = handlers.get(key) || {};
    handlers.set(key, { ...current, ...api });
}

/** 引擎卸载时反注册，避免 stale closure 被再次调度 */
export function unregisterEngineHandlers(engine: any) {
    handlers.delete(String(engine || '').toLowerCase());
}

/**
 * 由 TOC 节点 id 推断目标引擎
 *
 * 图层树是**双引擎共用**的，节点 id 前缀即引擎归属（`cesium:` / `rsvc:` / 其余为二维）。
 * 所有经本路由的动作都应据此选引擎，禁止在调用方硬编码 `'ol'`——否则三维节点
 * 会被派发给二维处理器，表现为「右键点了没反应」。
 * @param layerId TOC 节点 id
 * @returns 引擎名；无法识别时回落 'ol'
 */
export function resolveActionEngine(layerId: any): string {
    const id = String(layerId || '').trim();
    if (id.startsWith('cesium:')) return 'cesium';
    return 'ol';
}

/**
 * 最近一次分发失败的原因（引擎未注册 / 处理器缺失 / 执行抛错），供调用方展示诊断。
 * 成功分发后清零，避免旧错误误导。
 */
export let lastDispatchError: any = null;

/**
 * 异步感知版分发：把处理器的最终返回值 / 异常交回调用方。
 *
 * 同步版只回答「是否被消费」，异步处理器的结果与 rejection 都被压进 `lastDispatchError`，
 * 调用方无从判断——NoData 重建栅格数据源（解码 / 视图校验失败）就表现为「点了没反应也不报错」。
 * @param {{method:string, payload?:object, engine?:string}} action
 * @returns {Promise<{handled:boolean, result?:any, error?:any}>}
 */
export async function dispatchLayerActionAsync(action: any) {
    const method = String(action?.method || '').trim();
    if (!method) {
        lastDispatchError = new Error('空 method');
        return { handled: false, error: lastDispatchError };
    }
    const engine = String(action?.engine || 'ol').toLowerCase();
    const api = handlers.get(engine);
    if (!api || typeof api[method] !== 'function') {
        lastDispatchError = new Error(
            `引擎 [${engine}] 未注册或不支持 ${method}（可能容器未挂载/已卸载）`,
        );
        console.warn(`[ActionRouter] ${engine} 引擎不支持 ${method}`);
        return { handled: false, error: lastDispatchError };
    }
    try {
        const result = await api[method](action.payload || {});
        lastDispatchError = null;
        return { handled: result !== false, result };
    } catch (error) {
        lastDispatchError = error;
        console.warn(`[ActionRouter] ${engine}.${method} 执行失败:`, error);
        return { handled: false, error };
    }
}

/**
 * 分发一个图层操作
 * @param {{method:string, payload?:object, engine?:string}} action
 * @returns {boolean} 是否被某引擎处理器消费
 */
export function dispatchLayerAction(action: any) {
    const method = String(action?.method || '').trim();
    if (!method) {
        lastDispatchError = new Error('空 method');
        return false;
    }
    const engine = String(action?.engine || 'ol').toLowerCase();
    const api = handlers.get(engine);
    if (!api || typeof api[method] !== 'function') {
        lastDispatchError = new Error(
            `引擎 [${engine}] 未注册或不支持 ${method}（可能容器未挂载/已卸载）`,
        );
        console.warn(`[ActionRouter] ${engine} 引擎不支持 ${method}`);
        return false;
    }
    try {
        const result = api[method](action.payload || {});
        // handler 可能返回 Promise：同步 catch 捕不到 rejection，
        // 这里吞掉 rejection 并视为未处理，同时避免 unhandledrejection 逃逸
        if (result && typeof result.then === 'function') {
            result.then(
                () => {
                    lastDispatchError = null;
                },
                (error: any) => {
                    lastDispatchError = error;
                    console.warn(`[ActionRouter] ${engine}.${method} 异步执行失败:`, error);
                },
            );
            return true;
        }
        lastDispatchError = null;
        return result !== false;
    } catch (error) {
        lastDispatchError = error;
        console.warn(`[ActionRouter] ${engine}.${method} 执行失败:`, error);
        return false;
    }
}
