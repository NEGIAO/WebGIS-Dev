/**
 * 运行时地图 Token 池特性（自 MapContainer 抽离，行为保持一致）。
 *
 * 职责：
 * - applyRuntimeMapTokens：应用后端下发的运行时 token（重建 LAYER_CONFIGS 并保留图层可见性/透明度状态）
 * - hydrateRuntimeMapTokens：启动时拉取运行时 token 并应用
 * - retryRuntimeTokenLayersWithNextToken：图层失败时按所属密钥池切换备用 token 并重试受影响图层
 *   （密钥池判定走 common/basemap/definitions.resolveRuntimeTokenPoolKey 的 needsContext 声明，天地图/奥维通用）
 *
 * 依赖全部注入（factory 模式）；monitorLayerTimeout / switchLayerById /
 * emitBaseLayersChangeBatched 在宿主组件中晚于本工厂创建，故以 getter 形式传入延迟解析。
 */
import { resolveRuntimeTokenPoolKey } from '@common/basemap/definitions';
import { invalidateBasemapConfigMapCache } from './useMapBasemapInstances';

/** 密钥池显示名（toast 提示用） */
const TOKEN_POOL_LABELS: Record<string, string> = {
    tianditu_tk: '天地图',
    ovital_tdtkey: '奥维',
    henu_arcgis_token: '河南大学 ArcGIS',
};

/**
 * 概览图（OverviewMap）token 刷新钩子（模块级单槽注册）。
 *
 * 概览图图层由 useMapBootstrap.initMap 创建，不在 layerInstances 内，
 * token 轮换路径原本触及不到；由 initMap 注册刷新回调，token 变化时在此统一通知。
 * 仅一行回调、随组件卸载注销，单槽覆盖即可（同时只存在一个 OL 主图实例）。
 */
let overviewTokenRefresher: ((nextTiandituTk: string) => void) | null = null;

/** 注册/注销概览图 token 刷新钩子（传入 null 注销） */
export function registerOverviewTokenRefresher(
    refresher: ((nextTiandituTk: string) => void) | null,
): void {
    overviewTokenRefresher = typeof refresher === 'function' ? refresher : null;
}

export function createRuntimeMapTokenPool({
    getTiandituTk,
    setTiandituTk,
    tiandituTkRef,
    getOvitalTdtkey,
    setOvitalTdtkey,
    ovitalTdtkeyRef,
    getHenuArcgisToken,
    setHenuArcgisToken,
    henuArcgisTokenRef,
    layerListRef,
    customMapUrlRef,
    selectedLayerRef,
    mapInstanceRef,
    LAYER_CONFIGS,
    layerInstances,
    DEFAULT_BASEMAP_PRESET_ID,
    createLayerConfigs,
    resolvePresetLayerIds,
    loadRuntimeMapTokens,
    markRuntimeMapTokenFailed,
    abortTileSourceRequests,
    getMonitorLayerTimeout,
    getSwitchLayerById,
    getEmitBaseLayersChangeBatched,
    message,
}: Record<string, any>) {
    /** 应用运行时 token：token 变化时重建底图配置，并迁移既有可见性/透明度状态；可选重建当前活跃图层 source */
    function applyRuntimeMapTokens(
        tokens: any = {},
        options: { rebuildActiveLayers?: boolean } = {},
    ) {
        const nextTiandituTk = String(tokens.tiandituTk || '').trim();
        const nextOvitalTdtkey = String(tokens.ovitalTdtkey || '').trim();
        const nextHenuArcgisToken = String(tokens.henuArcgisToken || '').trim();
        const tiandituChanged = nextTiandituTk && nextTiandituTk !== getTiandituTk();
        const ovitalChanged = nextOvitalTdtkey && nextOvitalTdtkey !== getOvitalTdtkey();
        const henuArcgisChanged = Boolean(
            getHenuArcgisToken && nextHenuArcgisToken && nextHenuArcgisToken !== getHenuArcgisToken(),
        );
        if (!tiandituChanged && !ovitalChanged && !henuArcgisChanged) return;

        const changedPools: string[] = [];
        if (tiandituChanged) changedPools.push('tianditu_tk');
        if (ovitalChanged) changedPools.push('ovital_tdtkey');
        if (henuArcgisChanged) changedPools.push('henu_arcgis_token');

        /** 迁移用的旧图层 UI 状态快照 */
        type LayerUiState = { visible: boolean; opacity: number };
        const previousLayerState = new globalThis.Map<string, LayerUiState>(
            (Array.isArray(layerListRef.value) ? layerListRef.value : []).map(
                (item: any): [string, LayerUiState] => [
                    String(item.id),
                    {
                        visible: !!item.visible,
                        opacity: typeof item.opacity === 'number' ? item.opacity : 1,
                    },
                ],
            ),
        );

        if (tiandituChanged) {
            setTiandituTk(nextTiandituTk);
            tiandituTkRef.value = nextTiandituTk;
            // 概览图不参与 layerInstances 重建，须显式同步其 XYZ source URL，
            // 否则主图已切到备用 tk、概览图仍在请求失效 key（启动 hydration 同样走这里）
            overviewTokenRefresher?.(nextTiandituTk);
        }
        if (ovitalChanged) {
            setOvitalTdtkey(nextOvitalTdtkey);
            ovitalTdtkeyRef.value = nextOvitalTdtkey;
        }
        if (henuArcgisChanged) {
            setHenuArcgisToken?.(nextHenuArcgisToken);
            if (henuArcgisTokenRef) henuArcgisTokenRef.value = nextHenuArcgisToken;
        }

        const nextLayerConfigs = createLayerConfigs(
            getTiandituTk(),
            getOvitalTdtkey(),
            customMapUrlRef.value,
            getHenuArcgisToken?.() || '',
        );
        LAYER_CONFIGS.splice(0, LAYER_CONFIGS.length, ...nextLayerConfigs);
        invalidateBasemapConfigMapCache();
        // 保留既有图层顺序（用户/激活置顶顺序），再追加新配置项
        const configById = new globalThis.Map<string, any>(
            LAYER_CONFIGS.map((cfg: any): [string, any] => [String(cfg.id), cfg]),
        );
        const existingOrder: string[] = (Array.isArray(layerListRef.value) ? layerListRef.value : []).map(
            (item: any) => String(item.id),
        );
        const seenIds = new Set<string>();
        const mergedList: any[] = [];
        existingOrder.forEach((id) => {
            const cfg = configById.get(id);
            if (!cfg || seenIds.has(id)) return;
            seenIds.add(id);
            mergedList.push({
                id: cfg.id,
                name: cfg.name,
                visible: previousLayerState.has(cfg.id)
                    ? (previousLayerState.get(cfg.id)?.visible ?? cfg.visible)
                    : cfg.visible,
                opacity: previousLayerState.get(cfg.id)?.opacity ?? 1,
            });
        });
        LAYER_CONFIGS.forEach((cfg: any) => {
            const id = String(cfg.id);
            if (seenIds.has(id)) return;
            seenIds.add(id);
            mergedList.push({
                id: cfg.id,
                name: cfg.name,
                visible: previousLayerState.has(cfg.id)
                    ? (previousLayerState.get(cfg.id)?.visible ?? cfg.visible)
                    : cfg.visible,
                opacity: previousLayerState.get(cfg.id)?.opacity ?? 1,
            });
        });
        layerListRef.value = mergedList;

        // 地图已完成初始化后才收到 token（弱网延迟重试 / 其他组件后加载）时，
        // 必须重置受影响的活跃底图 source 并重建，否则仍保留空 token 的失败瓦片源。
        if (options.rebuildActiveLayers && mapInstanceRef?.value) {
            const activeStack = resolvePresetLayerIds(selectedLayerRef.value);
            const candidateIds = Array.isArray(activeStack) && activeStack.length
                ? activeStack
                : [selectedLayerRef.value];
            const affectedLayerIds = [...new Set(
                candidateIds
                    .map((id: any) => String(id || '').trim())
                    .filter((id: string) => {
                        const poolKey = resolveRuntimeTokenPoolKey(id);
                        return !!poolKey && changedPools.includes(poolKey);
                    }),
            )];
            if (affectedLayerIds.length) {
                const previouslyMonitored = affectedLayerIds.filter(
                    (id) => Boolean(layerInstances[id]?.get?.(`_isTimeoutMonitored_${id}`)),
                );
                affectedLayerIds.forEach(resetLayerSourceForRuntimeToken);
                getSwitchLayerById()?.(selectedLayerRef.value, {
                    onUpdated: () => {
                        getEmitBaseLayersChangeBatched()?.();
                        mapInstanceRef.value?.updateSize?.();
                    },
                });
                previouslyMonitored.forEach(attachRuntimeTokenMonitor);
            }
        }
    }

    /** 启动时拉取运行时 token 并应用 */
    async function hydrateRuntimeMapTokens(
        options: { silent?: boolean; rebuildActiveLayers?: boolean } = {},
    ) {
        const tokens = await loadRuntimeMapTokens({ silent: options.silent ?? false });
        applyRuntimeMapTokens(tokens, { rebuildActiveLayers: options.rebuildActiveLayers });
    }

    /**
     * 判定失败图层/预设涉及的全部运行时密钥池。
     * 直接图层 ID 命中 needsContext 优先；否则按预设展开栈内图层去重取池
     * （useBasemapSelectionWatcher 回调传入的是预设 ID，如 'tianditu'）。
     */
    function resolveLayerTokenPools(layerId: any) {
        const failedLayerId = String(layerId || '').trim();
        const direct = resolveRuntimeTokenPoolKey(failedLayerId);
        if (direct) return [direct];
        const expanded = resolvePresetLayerIds(failedLayerId);
        if (!expanded.length) return [];
        const pools: any[] = [];
        expanded.forEach((id: any) => {
            const poolKey = resolveRuntimeTokenPoolKey(id);
            if (poolKey && !pools.includes(poolKey)) pools.push(poolKey);
        });
        return pools;
    }

    /** 解析本次失败应重试的图层集合（同一密钥池，优先当前选中底图栈） */
    function resolveAffectedLayerIds(layerId: any, poolKey: string) {
        const selectedStack = resolvePresetLayerIds(selectedLayerRef.value);
        const failedLayerId = String(layerId || '').trim();
        const failedStack = resolvePresetLayerIds(failedLayerId);
        const sourceIds =
            selectedStack.includes(failedLayerId) || !failedStack.length
                ? selectedStack
                : failedStack;
        const candidates = sourceIds.length ? sourceIds : [failedLayerId];
        const result: any[] = [];
        const seen = new Set();

        candidates.forEach((id: any) => {
            const normalized = String(id || '').trim();
            if (!normalized || seen.has(normalized) || resolveRuntimeTokenPoolKey(normalized) !== poolKey) return;
            seen.add(normalized);
            result.push(normalized);
        });

        return result;
    }

    /** 中断在途瓦片请求并清空图层 source，等待用新 token 重建 */
    function resetLayerSourceForRuntimeToken(layerId: any) {
        const layer = layerInstances[layerId];
        if (!layer || typeof layer.setSource !== 'function') return;

        const source = layer.getSource?.();
        if (source) {
            abortTileSourceRequests(source);
        }

        layer.set?.(`_isTimeoutMonitored_${layerId}`, false);
        layer.setSource(null);
    }

    /** 对可见图层重新挂载超时监控 */
    function attachRuntimeTokenMonitor(layerId: any) {
        const layer = layerInstances[layerId];
        const item = Array.isArray(layerListRef.value)
            ? layerListRef.value.find((entry: any) => entry.id === layerId)
            : null;
        if (!layer || !item?.visible) return;

        layer.set?.(`_isTimeoutMonitored_${layerId}`, false);
        getMonitorLayerTimeout()?.(
            layer,
            layerId,
            selectedLayerRef.value === DEFAULT_BASEMAP_PRESET_ID,
        );
    }

    /**
     * 主 token 失效：判定涉及密钥池 → 轮换各池备用 token → 重置受影响图层 source → 重建当前底图并恢复监控。
     * 天地图 / 奥维等所有带备用 key 的密钥池通用；预设栈含多个密钥池时逐池轮换（任一成功即视为已处理）。
     */
    function retryRuntimeTokenLayersWithNextToken({ layerId, reason, releaseMonitor }: Record<string, any> = {}) {
        const poolKeys = resolveLayerTokenPools(layerId);
        if (!poolKeys.length) return false;

        const switchedPools: any[] = [];
        poolKeys.forEach((poolKey) => {
            const tokenSwitch = markRuntimeMapTokenFailed(poolKey);
            if (!tokenSwitch.switched) return;
            switchedPools.push(poolKey);
            applyRuntimeMapTokens(tokenSwitch.tokens);
        });
        if (!switchedPools.length) return false;

        releaseMonitor?.();
        const affectedLayerIds = [...new Set(
            switchedPools.flatMap((poolKey) => resolveAffectedLayerIds(layerId, poolKey)),
        )];
        affectedLayerIds.forEach(resetLayerSourceForRuntimeToken);

        getSwitchLayerById()?.(selectedLayerRef.value, {
            onUpdated: () => {
                getEmitBaseLayersChangeBatched()?.();
                mapInstanceRef.value?.updateSize?.();
            },
        });
        affectedLayerIds.forEach(attachRuntimeTokenMonitor);

        const label = switchedPools.map((poolKey) => (TOKEN_POOL_LABELS as Record<string, string>)[poolKey] || poolKey).join(' / ');
        message?.warning?.(
            `${label} token 已切换到备用项，正在重试 ${affectedLayerIds.join(' + ') || selectedLayerRef.value}${
                reason ? `：${reason}` : ''
            }`,
        );
        return true;
    }

    return {
        applyRuntimeMapTokens,
        hydrateRuntimeMapTokens,
        retryRuntimeTokenLayersWithNextToken,
    };
}
