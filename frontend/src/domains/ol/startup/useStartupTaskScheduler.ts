/**
 * 启动任务调度功能库
 * 负责首屏优先策略与非关键任务的延后执行
 *
 * 导出：
 * - scheduleLowPriorityTask(task)
 * - waitForCriticalTileReady(timeoutMs)
 */
import { unByKey } from 'ol/Observable';
import TileLayer from 'ol/layer/Tile';
import VectorTileLayer from 'ol/layer/VectorTile';

/**
 * 工厂函数 - 返回启动任务调度相关的导出函数
 * @param {Object} options 配置选项
 * @param {Ref} options.componentUnmountedRef - 组件卸载标志的 ref
 * @param {number} options.criticalTileReadyTimeoutMs - 关键瓦片加载超时时间
 * @returns {Object} 包含 scheduleLowPriorityTask 和 waitForCriticalTileReady 的对象
 */
export function createStartupTaskSchedulerFeature({
    componentUnmountedRef,
    // 与 useMapBootstrap 的 CRITICAL_TILE_READY_TIMEOUT_MS（6s）保持一致。
    criticalTileReadyTimeoutMs = 6000,
    mapInstanceRef = null as any,
}: Record<string, any>) {
    // [C10] 追踪所有待执行的调度任务句柄
    const pendingHandles: any[] = [];
    const criticalWaitCleanups = new Set<() => void>();
    const isIdleCallback =
        typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function';

    const scheduleFrame = (cb: () => void): { id: any; isRaf: boolean } => {
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
            return { id: window.requestAnimationFrame(cb), isRaf: true };
        }
        return { id: setTimeout(cb, 16), isRaf: false };
    };

    const cancelFrame = (handle: { id: any; isRaf: boolean } | null) => {
        if (!handle) return;
        if (handle.isRaf && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
            window.cancelAnimationFrame(handle.id);
        } else {
            clearTimeout(handle.id);
        }
    };

    /**
     * 在首屏关键瓦片加载后调度非关键任务
     * 避免阻塞首次渲染，提升首屏加载体验
     * 优先使用 requestIdleCallback，回退到 setTimeout
     * @param {Function} task - 待调度的任务函数
     */
    function scheduleLowPriorityTask(task: any) {
        if (isIdleCallback) {
            const handle = window.requestIdleCallback(
                () => {
                    // 任务执行后移除追踪
                    const idx = pendingHandles.indexOf(handle);
                    if (idx !== -1) pendingHandles.splice(idx, 1);
                    if (!componentUnmountedRef.value) task();
                },
                { timeout: 1500 },
            );
            pendingHandles.push(handle);
            return;
        }
        const handle = setTimeout(() => {
            const idx = pendingHandles.indexOf(handle);
            if (idx !== -1) pendingHandles.splice(idx, 1);
            if (!componentUnmountedRef.value) task();
        }, 0);
        pendingHandles.push(handle);
    }

    /**
     * [C10] 取消所有待执行的调度任务
     * 组件卸载时调用，防止回调在卸载后执行
     */
    function cancelScheduledTasks() {
        pendingHandles.forEach((handle) => {
            if (isIdleCallback) {
                window.cancelIdleCallback(handle);
            } else {
                clearTimeout(handle);
            }
        });
        pendingHandles.length = 0;
        criticalWaitCleanups.forEach((cleanup) => cleanup());
        criticalWaitCleanups.clear();
    }

    /**
     * 等待关键底图真正完成首屏渲染
     *
     * 就绪条件：
     * 1. 找到主底图 TileLayer / VectorTileLayer
     * 2. 正常路径：至少一张瓦片 tileloadend → (全部在途完成或等待短 settle 窗口) → rendercomplete → 2× rAF
     * 3. 错误快收口：若全部在途瓦片终结为 tileloaderror（loaded === 0 && failed > 0 && inFlight === 0）立即放行，
     *    混合失败/挂起达到 errorSoftLimitMs（默认 1800ms）也放行，交由后台 token 恢复机制自愈
     * 4. 兜底硬上限：默认 6000ms（缺 token 调用方传 3000ms）
     *
     * @param {number} timeoutMs - 超时时间（毫秒）
     * @param {Object} [options] - 可选参数
     * @param {number} [options.errorSoftLimitMs=1800] - 错误软上限（毫秒）
     * @param {number} [options.settleDelayMs=250] - 首张瓦片完成后的短 settle 窗口（毫秒）
     * @returns {Promise<void>}
     */
    function waitForCriticalTileReady(
        timeoutMs = criticalTileReadyTimeoutMs,
        options: { errorSoftLimitMs?: number; settleDelayMs?: number } = {},
    ) {
        const errorSoftLimitMs = Number.isFinite(options.errorSoftLimitMs)
            ? Math.max(0, Number(options.errorSoftLimitMs))
            : 1800;
        const settleDelayMs = Number.isFinite(options.settleDelayMs)
            ? Math.max(0, Number(options.settleDelayMs))
            : 250;

        return new Promise<void>((resolve) => {
            const map = mapInstanceRef?.value;

            if (!map) {
                resolve();
                return;
            }

            let settled = false;

            // 在途/已开始/成功/失败瓦片计数
            let started = 0;
            let inFlight = 0;
            let loaded = 0;
            let failed = 0;

            // 是否至少有一张真实底图瓦片加载完成
            let tileLoaded = false;

            // 首张瓦片完成后是否满足 settle 条件（inFlight===0 或 settleDelayMs 到期）
            let readyToFinishAfterTile = false;

            // tileloadend 发生后，是否又完成了一次 OL rendercomplete
            let renderedAfterTileLoad = false;

            // 是否已经进入最终 Paint 确认阶段
            let paintConfirmPending = false;

            let timer: any = null;
            let settleTimer: any = null;
            let errorSoftTimer: any = null;
            let rafId1: { id: any; isRaf: boolean } | null = null;
            let rafId2: { id: any; isRaf: boolean } | null = null;

            const tileKeys: any[] = [];
            let renderCompleteKey: any = null;

            /**
             * 统一结束
             */
            const finish = () => {
                if (settled) return;

                settled = true;

                if (timer) {
                    clearTimeout(timer);
                    timer = null;
                }

                if (settleTimer) {
                    clearTimeout(settleTimer);
                    settleTimer = null;
                }

                if (errorSoftTimer) {
                    clearTimeout(errorSoftTimer);
                    errorSoftTimer = null;
                }

                cancelFrame(rafId1);
                rafId1 = null;

                cancelFrame(rafId2);
                rafId2 = null;

                if (renderCompleteKey) {
                    unByKey(renderCompleteKey);
                    renderCompleteKey = null;
                }

                tileKeys.forEach((key) => {
                    unByKey(key);
                });
                tileKeys.length = 0;
                criticalWaitCleanups.delete(finish);

                resolve();
            };
            criticalWaitCleanups.add(finish);

            /**
             * 最终浏览器帧确认
             *
             * rendercomplete 只是 OpenLayers 内部完成一次渲染。
             * 再跨两帧，确保 hideLoading 执行时已经进入真正的浏览器绘制窗口。
             */
            const confirmPaint = () => {
                if (settled) return;

                if (componentUnmountedRef.value) {
                    finish();
                    return;
                }

                rafId2 = scheduleFrame(() => {
                    if (settled) return;

                    rafId2 = null;
                    finish();
                });
            };

            /**
             * 判断是否已经满足真正的首屏 Ready 条件
             */
            const maybeFinish = () => {
                if (settled) return;

                // 还没有任何成功加载完成的底图瓦片
                if (!tileLoaded) {
                    return;
                }

                // 还有其他在途瓦片且短 settle 窗口尚未到期
                if (!readyToFinishAfterTile) {
                    return;
                }

                // tileloadend 之后还没有 rendercomplete
                if (!renderedAfterTileLoad) {
                    return;
                }

                // 防止重复启动 rAF
                if (paintConfirmPending) {
                    return;
                }

                paintConfirmPending = true;

                // 第一帧
                rafId1 = scheduleFrame(() => {
                    if (settled) return;

                    rafId1 = null;

                    // 第二帧
                    confirmPaint();
                });
            };

            /**
             * 找到当前地图最底部的底图层。
             *
             * 你的 initMap() 会先 initializeBasemapLayers()，
             * 这里取实际地图中的最底层 Tile / VectorTile 图层。
             */
            const collectTileLayers = (layers: any[], out: any[] = []): any[] => {
                layers.forEach((layer: any) => {
                    if (!layer) return;
                    if (typeof layer.getVisible === 'function' && !layer.getVisible()) return;
                    if (layer instanceof TileLayer || layer instanceof VectorTileLayer) {
                        out.push(layer);
                    } else if (typeof layer.getLayers === 'function') {
                        collectTileLayers(layer.getLayers()?.getArray?.() || [], out);
                    }
                });
                return out;
            };
            const tileLayers = collectTileLayers(map.getLayers().getArray());

            let primaryLayer: any = null;
            let minZIndex = Infinity;

            tileLayers.forEach((layer: any) => {
                // 不考虑不可见底图
                if (typeof layer.getVisible === 'function' && !layer.getVisible()) {
                    return;
                }

                const zIndex = typeof layer.getZIndex === 'function' ? layer.getZIndex() : 0;

                if (zIndex < minZIndex) {
                    minZIndex = zIndex;
                    primaryLayer = layer;
                }
            });

            /**
             * 如果没有任何底图图层，
             * 那么没有瓦片需要等待。
             *
             * 此时退化为 rendercomplete + 双 rAF。
             */
            if (!primaryLayer) {
                tileLoaded = true;
                readyToFinishAfterTile = true;

                renderCompleteKey = map.on('rendercomplete', () => {
                    if (settled) return;

                    renderedAfterTileLoad = true;
                    maybeFinish();
                });
            } else {
                const source = primaryLayer.getSource?.();

                /**
                 * 图层存在但没有 source：
                 * 同样不能阻塞整个启动流程。
                 */
                if (!source) {
                    tileLoaded = true;
                    readyToFinishAfterTile = true;

                    renderCompleteKey = map.on('rendercomplete', () => {
                        if (settled) return;

                        renderedAfterTileLoad = true;
                        maybeFinish();
                    });
                } else {
                    tileKeys.push(
                        source.on('tileloadstart', () => {
                            if (settled) return;
                            started += 1;
                            inFlight += 1;
                            if (errorSoftTimer) {
                                clearTimeout(errorSoftTimer);
                                errorSoftTimer = null;
                            }
                        }),
                    );

                    /**
                     * tileloadend 表示真实底图瓦片加载完成。
                     * 仅当确有观察到 tileloadstart 且所有在途瓦片已清空时立即进入 rendercomplete + 双 rAF；
                     * 否则等待短 settle 窗口（默认 250ms）。
                     */
                    tileKeys.push(
                        source.on('tileloadend', () => {
                            if (settled) return;

                            inFlight = Math.max(0, inFlight - 1);
                            loaded += 1;
                            tileLoaded = true;

                            if (errorSoftTimer) {
                                clearTimeout(errorSoftTimer);
                                errorSoftTimer = null;
                            }

                            if (started > 0 && inFlight === 0) {
                                if (settleTimer) {
                                    clearTimeout(settleTimer);
                                    settleTimer = null;
                                }
                                readyToFinishAfterTile = true;
                            } else if (!settleTimer) {
                                settleTimer = setTimeout(() => {
                                    settleTimer = null;
                                    readyToFinishAfterTile = true;
                                    maybeFinish();
                                }, Math.min(settleDelayMs, timeoutMs));
                            }

                            maybeFinish();
                        }),
                    );

                    /**
                     * tileloaderror 不计入成功加载，但用于快速解除首屏阻塞：
                     * - 不在单张边角/提前到达的错误瓦片上立刻撤罩，改为启动短宽限窗口等待同批瓦片响应；
                     * - 若仍有其他瓦片在途，启动 errorSoftLimitMs 软上限兜底。
                     */
                    tileKeys.push(
                        source.on('tileloaderror', () => {
                            if (settled) return;

                            inFlight = Math.max(0, inFlight - 1);
                            failed += 1;

                            if (loaded === 0) {
                                if (started > 0 && inFlight === 0 && failed >= started) {
                                    finish();
                                    return;
                                }
                                if (!errorSoftTimer) {
                                    const delay = inFlight === 0 && failed > 0
                                        ? Math.min(300, errorSoftLimitMs, timeoutMs)
                                        : Math.min(errorSoftLimitMs, timeoutMs);
                                    errorSoftTimer = setTimeout(() => {
                                        errorSoftTimer = null;
                                        if (!settled && loaded === 0) {
                                            finish();
                                        }
                                    }, delay);
                                }
                            } else if (started > 0 && inFlight === 0) {
                                if (settleTimer) {
                                    clearTimeout(settleTimer);
                                    settleTimer = null;
                                }
                                readyToFinishAfterTile = true;
                                maybeFinish();
                            }
                        }),
                    );

                    /**
                     * rendercomplete：
                     * 只有真正的 tileloadend → rendercomplete 才允许进入最终 Paint 确认。
                     */
                    renderCompleteKey = map.on('rendercomplete', () => {
                        if (settled) return;

                        if (!tileLoaded) {
                            return;
                        }

                        renderedAfterTileLoad = true;

                        maybeFinish();
                    });
                }
            }

            /**
             * 最终安全兜底（默认 6000ms；缺 token 时调用方传入 3000ms）。
             */
            timer = setTimeout(() => {
                finish();
            }, timeoutMs);
        });
    }

    return {
        scheduleLowPriorityTask,
        waitForCriticalTileReady,
        cancelScheduledTasks,
    };
}
