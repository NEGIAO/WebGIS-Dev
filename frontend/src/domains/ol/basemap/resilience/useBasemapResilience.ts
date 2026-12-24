/**
 * 底图容灾功能库
 * 职责：底图切换验证、加载监测、异常提醒。
 *
 * 注意：旧版 FallbackManager 降级链（FALLBACK_OPTIONS / isNotifyOnly / isDefaultBaseLayer）已删除。
 * 原因：(1) isDefaultBaseLayer 判断恒为 false（图层 ID vs 预设 ID 永不匹配），降级从未生效；
 *       (2) 瓦片级代理兜底已移至 tileLifecycle.ts（TILE_PROXY_MODE），不在底图层级做降级。
 */
/** createBasemapResilience 依赖注入项 */
export interface BasemapResilienceOptions {
    /** 全局消息提示对象（ElMessage 形态：warning/info/success/error） */
    message?: {
        warning: (text: string, options?: any) => void;
        info: (text: string, options?: any) => void;
        success?: (text: string, options?: any) => void;
        error?: (text: string, options?: any) => void;
    };
    /** 运行时瓦片 token 失效回调（由 token 池注入） */
    onRuntimeTokenFailure?: (...args: any[]) => void;
}

export function createBasemapResilience({ message, onRuntimeTokenFailure }: BasemapResilienceOptions = {}) {
    // [C4] 追踪所有活跃的超时监测器，支持统一清理
    const activeMonitors = new Map(); // layerId -> { cleanup, layer }

    /**
     * 验证底图加载状态
     * - 前置检查立即返回（同步）
     * - 使用 checkTimeoutMs 作为唯一超时（移除了硬编码 1.5s 快失败）
     * - 支持 AbortSignal 用于验证中止
     * - [Fix] 监听 tileloadstart 确认有新瓦片开始加载，避免缓存假阳性
     * - [Fix] 至少需要 1 次 start + 1 次 end 才算成功
     */
    function collectLeafSources(layer: any, out: any[] = []): any[] {
        if (!layer) return out;
        if (typeof layer.getLayers === 'function') {
            const arr = layer.getLayers()?.getArray?.() || [];
            arr.forEach((child: any) => collectLeafSources(child, out));
            return out;
        }
        const source = layer.getSource?.();
        if (source) out.push(source);
        return out;
    }

    const validateBaseLayerSwitch = async (_layerId: any, layer: any, checkTimeoutMs = 3000, signal?: any) => {
        // 前置检查：立即返回，不走 Promise
        if (!layer) {
            return { success: false, reason: '底图图层实例不存在' };
        }

        const sources = collectLeafSources(layer);
        if (!sources.length) {
            if (layer.get?.('basemapLayerKind') === 'style-group' && layer.get?.('styleGroupActive') === true) {
                return { success: true, reason: '切换成功' };
            }
            return { success: false, reason: '底图数据源不可用' };
        }

        // 监听 abort 信号
        if (signal?.aborted) {
            return { success: false, reason: '验证已取消' };
        }

        return new Promise((resolve) => {
            let startedTiles = 0;
            let endedTiles = 0;
            let errorCount = 0;
            let settled = false;
            let timeoutId: any = null;

            const settle = (result: any) => {
                if (settled) return;
                settled = true;
                if (timeoutId !== null) {
                    clearTimeout(timeoutId);
                    timeoutId = null;
                }
                cleanup();
                resolve(result);
            };

            const onTileLoadStart = () => {
                startedTiles++;
            };

            const onTileLoadEnd = () => {
                endedTiles++;
                // [Fix] 至少 1 个瓦片 start + end 都完成才算成功
                if (startedTiles > 0 && endedTiles >= 1) {
                    settle({ success: true, reason: '切换成功' });
                }
            };

            const onTileLoadError = () => {
                errorCount++;
                // [Fix] 3 个瓦片失败就快速判定失败，不等超时
                if (errorCount >= 3) {
                    settle({ success: false, reason: '底图服务异常，多个瓦片加载失败' });
                }
            };

            const cleanup = () => {
                if (timeoutId !== null) {
                    clearTimeout(timeoutId);
                    timeoutId = null;
                }
                sources.forEach((source) => {
                    source.un?.('tileloadstart', onTileLoadStart);
                    source.un?.('tileloadend', onTileLoadEnd);
                    source.un?.('tileloaderror', onTileLoadError);
                });
                if (signal) {
                    signal.removeEventListener('abort', onAbort);
                }
            };

            const onAbort = () => {
                settle({ success: false, reason: '验证已取消' });
            };

            if (signal) {
                signal.addEventListener('abort', onAbort);
            }

            sources.forEach((source) => {
                source.on?.('tileloadstart', onTileLoadStart);
                source.on?.('tileloadend', onTileLoadEnd);
                source.on?.('tileloaderror', onTileLoadError);
            });

            // [Fix] 使用 checkTimeoutMs 作为唯一超时，移除了硬编码 1.5s 快失败
            timeoutId = setTimeout(() => {
                if (startedTiles === 0) {
                    settle({ success: false, reason: '未能获取底图数据（无瓦片开始加载，需梯子或超时）' });
                } else if (endedTiles > 0) {
                    // 有瓦片加载成功但还没被 settle 拦截到（并发场景）
                    settle({ success: true, reason: '切换成功' });
                } else if (errorCount > 0) {
                    settle({ success: false, reason: '底图服务异常，瓦片加载失败' });
                } else {
                    settle({ success: false, reason: `底图加载超时（${checkTimeoutMs / 1000}秒）` });
                }
            }, checkTimeoutMs);
        });
    };

    /**
     * 监测底图瓦片加载超时/异常，触发提醒。
     * 不再执行自动降级（已删除 FallbackManager），仅通知回调。
     */
    const monitorLayerTimeout = (layer: any, layerId: string, _isDefaultBaseLayer?: boolean, callbacks: any = {}) => {
        const monitorKey = `_isTimeoutMonitored_${layerId}`;
        // 源替换后 layer 仍带旧标志，但新 source 并未挂监听：若直接 return 会永久失去监测。
        // 只有「标志为真且当前 source 仍是上次监测的 source」才判重。
        const previous = activeMonitors.get(layerId);
        const source = layer.getSource?.();
        if (!source) return;
        if (layer.get?.(monitorKey) && previous?.source === source) return;
        if (previous) previous.cleanup();
        layer.set?.(monitorKey, true);

        const MAX_ERRORS = 3;
        const ACTIVITY_TIMEOUT = 10000;
        const WARNING_THRESHOLD = 5;

        let activityTimer: any = null;
        let loadingTilesCount = 0;
        let consecutiveErrors = 0;
        let totalErrors = 0;
        let isSwitched = false;
        let hasNotifiedSuccess = false;

        const cleanUp = () => {
            if (activityTimer) {
                clearTimeout(activityTimer);
                activityTimer = null;
            }
            source.un('tileloadstart', onTileLoadStart);
            source.un('tileloadend', onTileLoadEnd);
            source.un('tileloaderror', onTileLoadError);

            // [Fix] 从 activeMonitors 中移除，避免内存泄漏
            activeMonitors.delete(layerId);
            layer.set?.(monitorKey, false);
        };

        const notifyIssue = (reason: any, triggerCallback?: () => void) => {
            if (isSwitched) return;
            isSwitched = true;

            message?.warning?.(`[底图监测] ${layerId} 可能异常: ${reason}`, { duration: 1000 });
            message?.info?.('若页面长时间无底图，请尝试切换底图或刷新页面以重新加载。');

            onRuntimeTokenFailure?.({
                layerId,
                reason,
                releaseMonitor: cleanUp,
            });

            if (triggerCallback) triggerCallback();
            cleanUp();
        };

        const resetActivityTimer = () => {
            if (activityTimer) clearTimeout(activityTimer);
            if (loadingTilesCount > 0) {
                activityTimer = setTimeout(() => {
                    notifyIssue(
                        `服务无响应（${ACTIVITY_TIMEOUT / 1000}秒无瓦片加载）`,
                        callbacks.onTimeout,
                    );
                }, ACTIVITY_TIMEOUT);
            }
        };

        const onTileLoadStart = () => {
            if (isSwitched) return;
            loadingTilesCount++;
            resetActivityTimer();
        };

        const onTileLoadEnd = () => {
            if (isSwitched) return;
            loadingTilesCount = Math.max(0, loadingTilesCount - 1);
            consecutiveErrors = 0;

            if (loadingTilesCount === 0) {
                if (activityTimer) {
                    clearTimeout(activityTimer);
                    activityTimer = null;
                }

                // [Fix] 允许在恢复后重新触发 onSuccess
                if (totalErrors === 0 && !hasNotifiedSuccess) {
                    hasNotifiedSuccess = true;
                    if (callbacks.onSuccess) callbacks.onSuccess();
                }
            } else {
                resetActivityTimer();
            }
        };

        const onTileLoadError = () => {
            if (isSwitched) return;
            loadingTilesCount = Math.max(0, loadingTilesCount - 1);
            consecutiveErrors++;
            totalErrors++;

            if (consecutiveErrors >= MAX_ERRORS) {
                notifyIssue(`服务异常（连续${consecutiveErrors}个瓦片失败）`, callbacks.onError);
                return;
            }

            if (totalErrors === WARNING_THRESHOLD) {
                message?.warning?.(`[底图监测] ${layerId} 累计错误${totalErrors}个，建议检查网络`);
            }

            if (loadingTilesCount === 0) {
                if (activityTimer) {
                    clearTimeout(activityTimer);
                    activityTimer = null;
                }
            } else {
                resetActivityTimer();
            }
        };

        source.on('tileloadstart', onTileLoadStart);
        source.on('tileloadend', onTileLoadEnd);
        source.on('tileloaderror', onTileLoadError);

        // [C4] 注册监测器以便统一清理（同时记录 source 用于源替换判重）
        activeMonitors.set(layerId, { cleanup: cleanUp, layer, source });
    };

    /**
     * [C4] 清理所有活跃的超时监测器
     * 组件卸载时调用，防止 timer 和事件监听器泄漏
     */
    function disposeAllMonitors() {
        activeMonitors.forEach(({ cleanup, layer }, layerId) => {
            cleanup();
            const monitorKey = `_isTimeoutMonitored_${layerId}`;
            layer?.set?.(monitorKey, false);
        });
        activeMonitors.clear();
    }

    return {
        validateBaseLayerSwitch,
        monitorLayerTimeout,
        disposeAllMonitors,
    };
}
