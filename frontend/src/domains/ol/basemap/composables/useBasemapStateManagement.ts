/**
 * useBasemapStateManagement.js
 *
 * [作用] 提取底图状态管理功能，包括状态广播和图层源刷新
 * [特点] 支持底图列表对外同步、Google 主机切换后的源更新
 * [模式] Factory 函数，依赖注入状态和方法
 *
 * 中文注释遵循原有约定，保持代码可读性。
 */

import { abortTileSourceRequests } from '@ol/tile-source/tileLifecycle';
import { buildRasterBasemapSource, applyBasemapSourceToLayer, disposeStyleGroupLayer } from './basemapLayerFactory';

/**
 * 创建底图状态管理特性工厂函数
 *
 * @param {Object} options - 工厂选项
 * @param {Ref} options.layerList - 底图列表响应式变量
 * @param {Ref} options.selectedLayer - 当前选中底图响应式变量
 * @param {Function} options.emit - Vue emit 函数
 * @param {Array} options.LAYER_CONFIGS - 图层配置列表
 * @param {Object} options.layerInstances - 图层实例映射表
 * @param {Ref} [options.mapInstanceRef] - 地图实例 ref（图层类型替换时需要）
 *
 * @returns {Object} 返回底图状态管理功能对象
 */
export interface BasemapStateManagementDeps {
    layerList: any;
    selectedLayer: any;
    emit: (event: string, ...args: any[]) => void;
    LAYER_CONFIGS: any[];
    layerInstances: Record<string, any>;
    mapInstanceRef?: any;
}

export function createBasemapStateManagementFeature({
    layerList,
    selectedLayer,
    emit,
    LAYER_CONFIGS,
    layerInstances,
    mapInstanceRef = null,
}: BasemapStateManagementDeps) {
    /**
     * [改进] 批量 emit 包装器，减少频繁的事件广播
     * 50ms 窗口内的多个 emit 调用会被合并为一次
     */
    const createBatchEmitter = (fn: any, { batchWindow = 50 } = {}) => {
        let pending = false;
        let timer: any = null;

        const batched = (...args: any[]) => {
            if (pending) return;

            pending = true;
            clearTimeout(timer);

            timer = setTimeout(() => {
                fn(...args);
                pending = false;
            }, batchWindow);
        };

        // [C6] 暴露 cancel 方法，支持组件卸载时取消待执行的批量任务
        batched.cancel = () => {
            if (timer) {
                clearTimeout(timer);
                timer = null;
            }
            pending = false;
        };

        return batched;
    };

    const getConfigMap = () => {
        const map = new Map<string, any>();
        for (const cfg of LAYER_CONFIGS || []) {
            if (cfg?.id != null) map.set(String(cfg.id), cfg);
        }
        return map;
    };

    /**
     * 广播底图列表状态
     *
     * 将当前底图列表的完整状态（ID、名称、可见性、分类、分组、激活状态）
     * 广播给外部组件，用于面板展示或其他组件联动。
     *
     * [交互] emit: base-layers-change
     * [改进] 使用批量 emit 减少重绘
     */
    function emitBaseLayersChange() {
        const configById = getConfigMap();
        emit(
            'base-layers-change',
            layerList.value.map((item: any) => ({
                id: item.id,
                name: item.name,
                visible: item.visible,
                zBand: configById.get(String(item.id))?.zBand ?? 'basemap',
                active: selectedLayer.value === item.id,
            })),
        );
    }

    // 创建批量版本的 emit
    const emitBaseLayersChangeBatched = createBatchEmitter(emitBaseLayersChange, {
        batchWindow: 50,
    });

    /**
     * 高清渲染开关翻转后，重建所有可见底图 source。
     *
     * 隐藏图层仅中止/清空残留源，待其再次变为可见时由 ensureLayerSourceById 按需按新 HD 状态构建，
     * 避免一次性拉取全部 ~110 个隐藏底图。
     */
    function refreshAllBasemapSourcesForHD() {
        const configById = getConfigMap();
        Object.keys(layerInstances).forEach((id) => {
            const layer = layerInstances[id];
            if (!layer) return;

            const isVisible = typeof layer.getVisible === 'function' ? layer.getVisible() : false;
            if (!isVisible) {
                if (typeof layer.getLayers === 'function') {
                    disposeStyleGroupLayer(layer);
                    return;
                }
                const lingeringSource = layer.getSource?.();
                if (lingeringSource) {
                    abortTileSourceRequests(lingeringSource);
                    if (typeof lingeringSource.clear === 'function') {
                        try {
                            lingeringSource.clear();
                        } catch {
                            /* ignore */
                        }
                    }
                    if (typeof layer.setSource === 'function') {
                        layer.setSource(null);
                    }
                }
                return;
            }

            if (typeof layer.getSource !== 'function') return;
            const cfg = configById.get(String(id));
            if (!cfg || typeof cfg.createSource !== 'function') return;

            // 先 abort 旧 source 的所有 fetch，释放 TCP 连接，再挂新 source
            const prevSource = layer.getSource();
            if (prevSource) abortTileSourceRequests(prevSource);
            // 走与构造期同一套 zDirection 设置逻辑 + 类型安全挂载
            const newSource = buildRasterBasemapSource(cfg.createSource());
            const replacedLayer = applyBasemapSourceToLayer({
                layer,
                source: newSource,
                map: mapInstanceRef?.value ?? null,
                styleUrl: cfg.styleUrl,
                styleSource: cfg.styleSource,
                styleGroup: cfg.styleGroup,
                definitionId: id,
            });
            if (replacedLayer) {
                layerInstances[id] = replacedLayer;
            }
        });
    }

    return {
        emitBaseLayersChange,
        emitBaseLayersChangeBatched,
        refreshAllBasemapSourcesForHD,
    };
}
