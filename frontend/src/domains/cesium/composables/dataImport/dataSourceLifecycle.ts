/**
 * 数据源生命周期（从 useCesiumDataImport 拆出）
 *
 * 移除 / 清空两个操作共用「对象级宿主探测优先、type 分支兜底」的卸载策略；
 * 单独成模块后，卸载逻辑只有一处，避免两条链路再次漂移。
 */

import { toRaw } from 'vue';
import { revokeBlobUrl, detachEntityFromScene } from './loaders/utils';
import { disposeTilesetMaterial } from './loaders/tileset/tilesetMaterial';
import { isViewerAlive } from '../../utils/viewerGuard';
import { acquireContinuous } from '../interaction/useCesiumRenderMode';

/** 判定导入记录是否含时间动态属性（CZML / 时钟 / 动态位置或可用区间） */
export function isTimeDynamicRecord(record: any): boolean {
    if (!record) return false;
    if (record.type === 'czml') return true;
    const source = record.entity;
    if (!source) return false;
    if (source.clock) return true;
    const values = source.entities?.values;
    if (Array.isArray(values)) {
        const limit = Math.min(values.length, 50);
        for (let i = 0; i < limit; i += 1) {
            const entity = values[i];
            if (entity?.position?.isConstant === false || entity?.availability) return true;
        }
    }
    return false;
}

/** 维护可见、激活态时序/CZML 数据源的连续渲染租约 */
export function createDynamicSourceRenderLeaseTracker({
    getViewer,
    isActive,
    loadedDataSources,
}: {
    getViewer: () => any;
    isActive: () => boolean;
    loadedDataSources: { value: any[] };
}) {
    const leases = new Map<string, () => void>();
    let disposed = false;

    const releaseAll = () => {
        for (const release of leases.values()) {
            try { release(); } catch { /* ignore */ }
        }
        leases.clear();
    };

    const sync = () => {
        const viewer = getViewer?.();
        if (disposed || !isActive() || !viewer || viewer.isDestroyed?.()) {
            releaseAll();
            return;
        }
        const activeIds = new Set<string>();
        for (const record of loadedDataSources.value || []) {
            if (!record?.id || !isTimeDynamicRecord(record)) continue;
            if (record.visible === false || record.entity?.show === false) continue;
            const id = String(record.id);
            activeIds.add(id);
            if (!leases.has(id)) {
                leases.set(id, acquireContinuous(viewer, `datasource:${id}`));
            }
        }
        for (const [id, release] of leases) {
            if (activeIds.has(id)) continue;
            try { release(); } catch { /* ignore */ }
            leases.delete(id);
        }
    };

    const dispose = () => {
        disposed = true;
        releaseAll();
    };

    return { sync, releaseAll, dispose };
}

export interface DataSourceLifecycleDeps {
    getCesium: () => any;
    getViewer: () => any;
    loadedDataSources: { value: any[] };
    rasterCache: Map<string, any>;
    /** 清空时回收待确认的 GLTF 临时文件 */
    cancelPendingGltf: () => void;
    message: any;
    /** 取 TOC 当前显示名（导入记录里的 name 是导入期快照，重命名后已过期） */
    getLayerName?: (id: any, fallback: any) => any;
}

/**
 * 创建数据源生命周期操作
 * @param deps 依赖注入（见 DataSourceLifecycleDeps）
 * @returns removeDataSource / clearAllDataSources
 */
export function createDataSourceLifecycle({
    getCesium,
    getViewer,
    message,
    loadedDataSources,
    rasterCache,
    cancelPendingGltf,
    getLayerName,
}: DataSourceLifecycleDeps) {
    function removeDataSource(id: any) {
        const record = loadedDataSources.value.find((ds) => ds.id === id);
        if (!record) return;

        const viewer = getViewer();
        const Cesium = getCesium();
        if (!viewer || !Cesium) return;

        try {
            const entity = toRaw(record.entity);
            const type = record.type;
            disposeTilesetMaterial(toRaw(record.tileset || entity));

            if (typeof record.vectorBatch?.dispose === 'function') {
                record.vectorBatch.dispose();
            } else if (typeof record.buildingBatch?.dispose === 'function') {
                record.buildingBatch.dispose();
            } else {
                // ── 对象级宿主探测优先（V3.5.32 不同步修复）──
                // 以句柄的真实容器挂载关系分派卸载，消除注册方 type 错配
                // （如影像/地形被记成 '3dtiles'）造成的 primitives.remove 静默 no-op。
                // 未命中任何容器时才回退到按 type 的兼容分支（100% 向后兼容）。
                const detached = detachEntityFromScene({ viewer, Cesium, entity, type });

                if (!detached) {
                    if (type === '3dtiles') {
                        viewer.scene.primitives.remove(entity);
                    } else if (type === 'gltf') {
                        // Entity 模型：从 viewer.entities 移除（兼容历史 primitive 记录）
                        if (entity?.model) {
                            viewer.entities.remove(entity);
                        } else {
                            viewer.scene.primitives.remove(entity);
                        }
                    } else if (type === 'tif') {
                        if (entity instanceof Cesium.ImageryLayer) {
                            viewer.imageryLayers.remove(entity);
                        } else {
                            viewer.scene.primitives.remove(entity);
                        }
                    } else {
                        viewer.dataSources.remove(entity, true);
                    }
                    console.warn('[CesiumDataImport] 数据源句柄未命中场景宿主容器，已回退 type 分支处理', { id, type });
                }
            }
        } catch (e) {
            console.warn('[CesiumDataImport] 移除数据源失败:', e);
            message.error?.(`移除 "${record.name}" 失败，请重试`);
            return false;
        }

        record.disposeImport?.();
        if (record.blobUrl) revokeBlobUrl(record.blobUrl);
        if (record.blobUrls && Array.isArray(record.blobUrls)) {
            for (const url of record.blobUrls) revokeBlobUrl(url);
        }

        const rasterEntry = rasterCache.get(id);
        if (rasterEntry?.heightMesh) {
            try { viewer.scene.primitives.remove(rasterEntry.heightMesh); } catch { /* ignore */ }
        }
        rasterCache.delete(id);

        loadedDataSources.value = loadedDataSources.value.filter((ds) => ds.id !== id);
        try { viewer.scene?.requestRender?.(); } catch { /* ignore */ }
        message.info(`已移除 "${getLayerName?.(id, record.name) ?? record.name}"`);
        return true;
    }

    function clearAllDataSources({ silent = false } = {}) {
        const viewer = getViewer();
        if (!isViewerAlive(viewer)) {
            for (const record of loadedDataSources.value) {
                try { record.vectorBatch?.dispose?.(); } catch { /* ignore */ }
                try { record.buildingBatch?.dispose?.(); } catch { /* ignore */ }
                try { record.disposeImport?.(); } catch { /* ignore */ }
                if (record.blobUrl) revokeBlobUrl(record.blobUrl);
                if (Array.isArray(record.blobUrls)) {
                    for (const u of record.blobUrls) revokeBlobUrl(u);
                }
            }
            rasterCache.clear();
            loadedDataSources.value = [];
            cancelPendingGltf();
            return;
        }

        const Cesium = getCesium();

        for (const record of loadedDataSources.value) {
            try {
                const entity = toRaw(record.entity);
                const type = record.type;
                disposeTilesetMaterial(toRaw(record.tileset || entity));

                if (typeof record.vectorBatch?.dispose === 'function') {
                    record.vectorBatch.dispose();
                } else if (typeof record.buildingBatch?.dispose === 'function') {
                    record.buildingBatch.dispose();
                } else {
                    // ── 对象级宿主探测优先（与 removeDataSource 同构）：──
                    // 防注册方 type 错配时的 primitives.remove(ImageryLayer/TerrainProvider)
                    // 静默 no-op 造成清空后场景残留
                    const detached = detachEntityFromScene({ viewer, Cesium, entity, type });

                    if (!detached) {
                        if (type === '3dtiles') {
                            viewer.scene.primitives.remove(entity);
                        } else if (type === 'gltf') {
                            // Entity 模型：从 viewer.entities 移除（兼容历史 primitive 记录），
                            // 与 removeDataSource 同构——primitives.remove 对 Entity 是静默 no-op
                            if (entity?.model) {
                                viewer.entities.remove(entity);
                            } else {
                                viewer.scene.primitives.remove(entity);
                            }
                        } else if (type === 'tif') {
                            if (Cesium && entity instanceof Cesium.ImageryLayer) {
                                viewer.imageryLayers.remove(entity);
                            } else {
                                viewer.scene.primitives.remove(entity);
                            }
                        } else {
                            viewer.dataSources.remove(entity, true);
                        }
                        console.warn('[CesiumDataImport] 数据源句柄未命中场景宿主容器，已回退 type 分支处理', { id: record.id, type });
                    }
                }
            } catch (e) {
                console.warn('[CesiumDataImport] 清除数据源失败:', e);
            }

            record.disposeImport?.();
            if (record.blobUrl) revokeBlobUrl(record.blobUrl);
            if (record.blobUrls && Array.isArray(record.blobUrls)) {
                for (const url of record.blobUrls) revokeBlobUrl(url);
            }
        }

        for (const [, entry] of rasterCache) {
            if (entry.heightMesh) {
                try { viewer.scene.primitives.remove(entry.heightMesh); } catch { /* ignore */ }
            }
        }
        rasterCache.clear();

        // 兜底：清空 DataSource（Cesium DataSourceCollection 暴露 .length / .get(i)）
        if (viewer.dataSources && typeof viewer.dataSources.get === 'function') {
            for (let i = viewer.dataSources.length - 1; i >= 0; i--) {
                const ds = viewer.dataSources.get(i);
                if (!ds || ds.isBaseLayerPickerDataSource) continue;
                try { viewer.dataSources.remove(ds, true); } catch (e) {
                    console.warn('[CesiumDataImport] 兜底清理 DataSource 失败:', e);
                }
            }
        }

        // 兜底：清除 scene.primitives 中的 3D Tiles / Model（PrimitiveCollection 暴露 .length / .get(i)）
        const CesiumRuntime = getCesium();
        if (CesiumRuntime && viewer.scene?.primitives && typeof viewer.scene.primitives.get === 'function') {
            for (let i = viewer.scene.primitives.length - 1; i >= 0; i--) {
                const prim = viewer.scene.primitives.get(i);
                if (!prim) continue;
                const isI3s =
                    (typeof CesiumRuntime.I3SDataProvider === 'function' && prim instanceof CesiumRuntime.I3SDataProvider) ||
                    (Array.isArray(prim.layers) && typeof prim.destroy === 'function');
                const isOur =
                    prim instanceof CesiumRuntime.Cesium3DTileset ||
                    prim instanceof CesiumRuntime.Model ||
                    isI3s ||
                    (prim.name && /^(geojson_|kml_|kmz_|shp_|czml_|tileset_|gltf_)/.test(String(prim.name || '')));
                if (!isOur) continue;
                try { viewer.scene.primitives.remove(prim); } catch (e) {
                    console.warn('[CesiumDataImport] 兜底清理 Primitive 失败:', e);
                }
            }
        }

        // 兜底：清除 scene.groundPrimitives 中的贴地矢量合批容器
        const groundPrimitives = viewer.scene?.groundPrimitives;
        if (groundPrimitives && typeof groundPrimitives.get === 'function') {
            for (let i = groundPrimitives.length - 1; i >= 0; i--) {
                const prim = groundPrimitives.get(i);
                if (!prim?.name || !/^(geojson_|kml_|kmz_|shp_|czml_|tileset_|gltf_)/.test(String(prim.name))) continue;
                try { groundPrimitives.remove(prim); } catch (e) {
                    console.warn('[CesiumDataImport] 兜底清理 GroundPrimitive 失败:', e);
                }
            }
        }

        loadedDataSources.value = [];
        cancelPendingGltf();
        try { viewer.scene.requestRender?.(); } catch { /* ignore */ }
        if (!silent) message.info('已清除所有导入数据');
    }
    return { removeDataSource, clearAllDataSources };
}
