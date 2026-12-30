/** Import-local SDK ownership. Wrappers never patch the global Cesium runtime. */
import type { ImportContext } from '@common/data-import/pipeline/types';
import { detachEntityFromScene, revokeBlobUrl } from './loaders/utils';
import { isViewerAlive } from '../../utils/viewerGuard';

interface ImportResources { context: ImportContext; ownBlob: (url: string) => void }
const resources = new WeakMap<() => any, ImportResources>();
const RAW_VIEWER_SYMBOL = Symbol('cesiumImportRawViewer');
const proxyContexts = new WeakMap<object, ImportContext>();

/** 解包导入暂存代理，返回真实 Cesium Viewer（非代理原样返回）。 */
export function unwrapImportViewer(viewer: any): any {
    return viewer && viewer[RAW_VIEWER_SYMBOL] ? viewer[RAW_VIEWER_SYMBOL] : viewer;
}

/** 仅当 viewer 为导入暂存代理时注册一次性回滚清理；已取消时立即清理并抛错。 */
export function registerImportRollback(viewer: any, cleanup: () => void): boolean {
    const context = viewer && typeof viewer === 'object' ? proxyContexts.get(viewer) : undefined;
    if (!context) return false;
    try { context.assertCurrent(); } catch (error) { cleanup(); throw error; }
    context.defer(cleanup);
    return true;
}

/** Register each Blob immediately, before the next async operation can fail. */
export function ownImportBlob(getViewer: () => any, url: string): string {
    resources.get(getViewer)?.ownBlob(url);
    return url;
}

/** The signal is local to this loader call, including coordinate and model readiness waits. */
export function importSignal(getViewer: () => any): AbortSignal | undefined {
    return resources.get(getViewer)?.context.signal;
}

/** Expose task coordination only to loaders belonging to this staging resource scope. */
export function importContext(getViewer: () => any): ImportContext | undefined {
    return resources.get(getViewer)?.context;
}

/** Build a staging registry and resource-owning SDK facade for one independently committed item. */
export function createCesiumImportResources(context: ImportContext, viewer: any, Cesium: any) {
    const owned = new WeakSet<object>();
    const blobs = new Set<string>();
    const staged = { value: [] as any[] };
    const collectionCache = new WeakMap<object, any>();
    const sdkCache = new WeakMap<object, any>();
    const cleanupHandle = (handle: any) => {
        if (!handle || handle.isDestroyed?.()) return;
        const removed = isViewerAlive(viewer) ? detachEntityFromScene({ viewer, Cesium, entity: handle }) : false;
        if (!removed && typeof handle.destroy === 'function' && !handle.isDestroyed?.()) handle.destroy();
    };
    /** Own late SDK results before checking generation, so cancellation cannot leak them. */
    function own(handle: any) {
        if (!handle || typeof handle !== 'object') return handle;
        try { context.assertCurrent(); } catch (error) { cleanupHandle(handle); throw error; }
        if (owned.has(handle)) return handle;
        owned.add(handle);
        context.defer(() => cleanupHandle(handle));
        return handle;
    }
    function wrapCollection(collection: any) {
        if (!collection || typeof collection !== 'object') return collection;
        if (collectionCache.has(collection)) return collectionCache.get(collection);
        const wrapped = new Proxy(collection, { get(target, key) {
            const value = Reflect.get(target, key, target);
            if (typeof value !== 'function') return value;
            if (key === 'add' || key === 'addImageryProvider') return (...args: any[]) => {
                context.assertCurrent();
                const result = value.apply(target, args);
                return result?.then ? Promise.resolve(result).then(own) : own(result);
            };
            return value.bind(target);
        } });
        collectionCache.set(collection, wrapped);
        return wrapped;
    }
    const scene = new Proxy(viewer.scene || {}, { get(target, key) {
        if (key === 'primitives' || key === 'groundPrimitives') return wrapCollection(target[key]);
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
    } });
    // Positioning is an optional post-commit effect, not a dataset failure.
    const cameraEffects: Array<() => unknown> = [];
    function deferCamera(target: any, key: PropertyKey, args: any[]) {
        cameraEffects.push(() => target[key](...args));
        return Promise.resolve(true);
    }
    const camera = viewer.camera && new Proxy(viewer.camera, { get(target, key) {
        // flyToBoundingSphere 同属「提交后的可选定位效果」：Blender 风格取景（blenderFrameCamera）
        // 走这条路径，若不拦截会在注册校验 / 提交之前就移动相机，提交失败回滚时相机已飞走。
        if (key === 'flyTo' || key === 'flyToBoundingSphere') {
            return (...args: any[]) => deferCamera(target, key, args);
        }
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
    } });
    const wrappedViewer = new Proxy(viewer, { get(target, key) {
        if (key === RAW_VIEWER_SYMBOL) return target;
        if (key === 'scene') return scene;
        if (key === 'camera') return camera;
        if (['dataSources', 'entities', 'imageryLayers'].includes(String(key))) return wrapCollection(target[key]);
        if (key === 'flyTo') return (...args: any[]) => deferCamera(target, key, args);
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
    } });
    proxyContexts.set(wrappedViewer, context);
    const factoryKeys = new Set(['fromUrl', 'fromIonAssetId', 'fromGltfAsync', 'load']);
    const sdkKeys = new Set(['Cesium3DTileset', 'I3SDataProvider', 'Model', 'GeoJsonDataSource', 'KmlDataSource', 'CzmlDataSource']);
    const wrappedCesium = new Proxy(Cesium, { get(target, key) {
        const value = Reflect.get(target, key, target);
        if (!sdkKeys.has(String(key)) || !value) return value;
        if (sdkCache.has(value)) return sdkCache.get(value);
        const wrapped = new Proxy(value, { get(factory, method) {
            const fn = Reflect.get(factory, method, factory);
            if (!factoryKeys.has(String(method)) || typeof fn !== 'function') return fn;
            return async (...args: any[]) => { context.assertCurrent(); return own(await fn.apply(factory, args)); };
        } });
        sdkCache.set(value, wrapped);
        return wrapped;
    } });
    const getViewer = () => wrappedViewer;
    const getCesium = () => wrappedCesium;
    resources.set(getViewer, { context, ownBlob(url) {
        if (blobs.has(url)) return;
        blobs.add(url);
        try { context.assertCurrent(); } catch (error) { revokeBlobUrl(url); throw error; }
        context.defer(() => revokeBlobUrl(url));
    } });
    return {
        getViewer, getCesium, loadedDataSources: staged, message: context.message,
        /** Run positioning after ownership has transferred; failures become recoverable diagnostics. */
        async afterCommit() {
            for (const effect of cameraEffects) {
                try { await effect(); } catch (error) { context.warning(error); }
            }
        },
    };
}
