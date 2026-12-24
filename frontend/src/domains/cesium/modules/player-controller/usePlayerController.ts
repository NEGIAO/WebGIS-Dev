/**
 * usePlayerController.ts
 * 人物漫游控制器 composable
 *
 * 集成 cesium-player-controller 提供第一/第三人称漫游模式：
 * - WASD 移动 + Shift 冲刺 + Space 跳跃
 * - V 切换第一/第三人称，F 切换飞行模式
 * - 胶囊体碰撞 + 地形碰撞 + 3D Tiles 碰撞
 * - 人物 GLB 模型 + 动画状态机
 *
 * 使用方式：点击控制中心「漫游模式」按钮启动/停止。
 *
 * @param {Object} options
 * @param {Function} options.getViewer - 返回 Cesium.Viewer 实例
 * @param {Function} options.getCesium - 返回 Cesium 全局对象
 * @param {Object}   options.message   - 消息提示对象（message.success/error）
 */
import { ref, onScopeDispose } from 'vue';
import {
    DEFAULT_PLAYER_MODEL_CONFIG,
    DEFAULT_PHYSICS_CONFIG,
    DEFAULT_CAMERA_CONFIG,
    DEFAULT_KEY_MAP,
    DEFAULT_MOUSE_SENSITIVITY,
} from './playerDefaults';
import type { PlayerModelOptions } from './types';
import { hasRealTerrain } from './utils/terrainHelper';
import { acquireContinuous } from '@cesium-domain/composables/interaction/useCesiumRenderMode';
import { createCameraRefreshScheduler } from '@cesium-domain/composables/interaction/cameraRefreshScheduler';
import {
    createModuleLoadingSession,
    isAbortError,
    throwIfAborted,
    type ModuleLoadingSession,
} from '@cesium-domain/utils/moduleResourceLoader';
import { isViewerAlive } from '@cesium-domain/utils/viewerGuard';

/** 按需渲染计数器 tag：漫游期间物理步进/人物动画逐帧推进，需要连续渲染 */
const RENDER_MODE_TAG = 'player-roam';

const EARTH_RADIUS_METERS = 6378137;
/** 有真实地形时碰撞块半宽（米），1 km × 1 km 兼顾精度与采样开销 */
const TERRAIN_HALF_METERS_REAL = 500;
/** 无地形椭球面碰撞块半宽（米），2 km × 2 km */
const TERRAIN_HALF_METERS_FLAT = 1000;

/**
 * 按当前经纬度（弧度）与半宽（米）构造局部地形碰撞矩形 `[west, south, east, north]`（弧度）。
 */
export function buildTerrainColliderRect(
    lon: number,
    lat: number,
    halfMeters: number,
): [number, number, number, number] {
    const halfLat = halfMeters / EARTH_RADIUS_METERS;
    const halfLon = halfMeters / (EARTH_RADIUS_METERS * Math.max(0.2, Math.cos(lat)));
    return [lon - halfLon, lat - halfLat, lon + halfLon, lat + halfLat];
}

/** usePlayerController 宿主装配选项 */
export interface UsePlayerControllerOptions {
    /** 返回 Cesium.Viewer 实例 */
    getViewer?: () => any;
    /** 返回 Cesium 全局对象 */
    getCesium?: () => any;
    /** 消息提示对象（message.success/error） */
    message?: any;
}

export function usePlayerController({ getViewer, getCesium, message } = {} as UsePlayerControllerOptions) {
    /** 漫游模式是否激活 */
    const isActive = ref(false);

    /** 当前是否为第一人称 */
    const isFirstPerson = ref(false);

    /** 当前是否处于飞行模式 */
    const isFlying = ref(false);

    /**
     * 人物三维坐标（经纬度 + 高度）
     * 格式: { lng: number, lat: number, height: number }
     * 漫游模式激活时实时更新，停止时重置为 null
     */
    const playerPosition = ref<any>(null);

    /**
     * 人物实时速度（m/s）
     * 漫游模式激活时每帧更新，停止时重置为 0
     */
    const playerSpeed = ref(0);

    /**
     * 导航目标点
     * 格式: { lng, lat, name, bearing?, distance?, _entity? }
     * bearing = 玩家到目标的方位角（度，0=北，顺时针）
     * distance = 玩家到目标的直线距离（米）
     * _entity = Cesium Entity 引用（用于 Selection Indicator）
     */
    const navTarget = ref<any>(null);

    let playerInstance: any = null;
    let preUpdateListener: any = null;
    let terrainChangeListener: any = null;
    let activeLoadingSession: ModuleLoadingSession | null = null;
    let startGeneration = 0;
    let starting = false; // 加载/初始化期间的重入保护（isActive 在初始化完成后才置 true）
    let _renderModeAcquired = false; // acquire 返回的 disposer 与当前 Viewer 配对
    let _navPickHandler: any = null; // 当前点选模式的 ScreenSpaceEventHandler（防止重复进入）
    let _navPickTimer: any = null; // 点选模式超时定时器
    let _onOpenNavDialog: any = null; // 外部注册的打开导航对话框回调
    let _navSelectionListener: any = null; // selectedEntity 变更监听器（锁定选中状态）
    let _navCameraRefresh: (() => void) | null = null;
    let releaseRenderMode: (() => void) | null = null;

    /**
     * 启动漫游模式
     * 动态导入 PlayerController 模块（懒加载，避免首屏体积膨胀）
     *
     * @param {Object} [options] - 可选配置覆盖
     * @param {Object} [options.modelConfig] - 人物模型配置覆盖
     * @param {Object} [options.staticCollider] - 静态碰撞源
     * @param {Object} [options.initPos] - 初始位置（Cartesian3），默认使用当前相机位置
     * @param {number} [options.spawnHeight=500] - 初始离地高度（米），有地形时叠加地形高度
     */
    async function startPlayer(options: any = {}) {
        const viewer = getViewer?.();
        const Cesium = getCesium?.();
        if (!viewer || !Cesium) {
            message?.error?.('Cesium 未初始化');
            return;
        }
        // 安全检查：isActive 为 true 但没有实际实例时，自动重置（防止之前失败卡住状态）
        if (isActive.value && !playerInstance) {
            isActive.value = false;
            isFirstPerson.value = false;
            isFlying.value = false;
        }
        if (isActive.value || starting) return;

        starting = true;
        const expectedGen = ++startGeneration;
        const session = createModuleLoadingSession({
            owner: 'cesium-player-roam',
            title: '人物漫游资源加载中…',
            label: '下载资源',
            cancelable: true,
            onCancel: () => {
                startGeneration += 1;
                message?.info?.('已取消人物漫游加载');
            },
        });
        activeLoadingSession = session;
        session.start();

        let player: any = null;
        try {
            session.setStage('正在加载漫游引擎模块…', 0.06, '初始化');

            // 从本地模块导入（懒加载 rapier WASM + 控制器 + loaders.gl）
            const { playerController } = await import('./index');
            throwIfAborted(session.signal);
            if (expectedGen !== startGeneration || viewer.isDestroyed?.()) return;

            // 确定出生点：用户指定 > 当前相机位置
            // 逻辑：有地形 → 地形高度 + spawnHeight | 确认平面地形 → 固定 spawnHeight
            let initPos = options.initPos;
            const heightOffset = options.spawnHeight ?? 500; // 用户可配置的离地高度，默认 500m
            let terrainHeight = 0;
            let noTerrain = true;
            const camera = viewer.camera;
            const carto = Cesium.Cartographic.fromCartesian(camera.position);
            if (!carto) {
                throw new Error('无法解析当前相机地理坐标');
            }
            if (!initPos) {
                let spawnHeight = heightOffset;
                const provider = viewer.terrainProvider;

                if (hasRealTerrain(provider)) {
                    session.setStage('正在采样初始地形高度…', 0.1, '地形采样');
                    const prov = provider;
                    const sampleLevel = prov._bottomLevel
                        ? Math.max(0, prov._bottomLevel - 1)
                        : Math.min(prov.maximumLevel ?? 12, 12);
                    let sampled: any = null;
                    try {
                        sampled = await Cesium.sampleTerrain(provider, sampleLevel, [carto.clone()]);
                    } catch { /* 采样失败 */ }
                    throwIfAborted(session.signal);
                    if (expectedGen !== startGeneration || !isViewerAlive(viewer)) return;

                    if (sampled && sampled[0] && Cesium.defined(sampled[0].height)) {
                        terrainHeight = sampled[0].height;
                        spawnHeight = terrainHeight + heightOffset;
                        noTerrain = false;
                    } else {
                        const globeH = viewer.scene.globe.getHeight(carto);
                        terrainHeight = Number.isFinite(globeH) ? globeH : 0;
                        spawnHeight = terrainHeight + heightOffset;
                        noTerrain = false;
                    }
                }

                initPos = Cesium.Cartesian3.fromRadians(carto.longitude, carto.latitude, spawnHeight);
            } else {
                noTerrain = !hasRealTerrain(viewer.terrainProvider);
            }

            // 构建局部高精度碰撞体（真实地形 1km×1km / 椭球面 2km×2km）
            let staticCollider = options.staticCollider;
            let colliderHalfMeters = noTerrain ? TERRAIN_HALF_METERS_FLAT : TERRAIN_HALF_METERS_REAL;
            let colliderResolution = noTerrain ? 33 : 65;
            let colliderCenter = { lon: carto.longitude, lat: carto.latitude };
            if (!staticCollider) {
                staticCollider = [{
                    type: 'terrain',
                    rectangle: buildTerrainColliderRect(carto.longitude, carto.latitude, colliderHalfMeters),
                    resolution: colliderResolution,
                }];
            }

            // 合并相机配置（局部副本，避免突变共享默认对象）
            const cameraConfig: Record<string, any> = { ...DEFAULT_CAMERA_CONFIG };

            // 合并模型配置：默认按当前相机朝向初始化人物朝向，使第三人称视角与正面一致
            const initialYaw = Number.isFinite(camera.heading) ? camera.heading : 0;
            const modelConfig: PlayerModelOptions = {
                ...DEFAULT_PLAYER_MODEL_CONFIG,
                ...DEFAULT_PHYSICS_CONFIG,
                rotateY: initialYaw,
                ...options.modelConfig,
            };

            // 创建控制器实例
            player = new playerController();

            await player.init({
                viewer,
                initPos,
                playerModelConfig: modelConfig,
                staticCollider,
                ...cameraConfig,
                mouseSensitivity: DEFAULT_MOUSE_SENSITIVITY,
                keyMap: DEFAULT_KEY_MAP,
                isShowMobileControls: false,
                signal: session.signal,
                onAssetProgress: session.reportFileProgress,
                onStageChange: session.setStage,
            });
            throwIfAborted(session.signal);
            if (expectedGen !== startGeneration || viewer.isDestroyed?.()) {
                player.destroy();
                return;
            }

            playerInstance = player;
            // 控制器就绪 → 声明连续渲染（与 stopPlayer 的 release 成对；
            // 后续步骤失败走 catch → stopPlayer 归还，不会泄漏计数）
            releaseRenderMode = acquireContinuous(viewer, RENDER_MODE_TAG);
            _renderModeAcquired = true;

            // 接入 Cesium 帧循环（含真实地表防穿地兜底 + 地形/椭球动态碰撞网格更新）
            let updatingTerrain = false;
            let wasFlying = player.getIsFlying();
            let lastTime = performance.now();

            const _scratchPlayerPos = new Cesium.Cartesian3();
            const _scratchPlayerCarto = new Cesium.Cartographic();
            const _scratchPlayerVel = { e: 0, n: 0, u: 0 };

            const rebuildColliderAround = (lon: number, lat: number) => {
                if (updatingTerrain || !playerInstance || !isViewerAlive(viewer)) return;
                updatingTerrain = true;
                colliderCenter = { lon, lat };
                colliderHalfMeters = noTerrain ? TERRAIN_HALF_METERS_FLAT : TERRAIN_HALF_METERS_REAL;
                colliderResolution = noTerrain ? 33 : 65;
                player.physics.replaceStaticColliders(viewer, {
                    type: 'terrain',
                    rectangle: buildTerrainColliderRect(lon, lat, colliderHalfMeters),
                    resolution: colliderResolution,
                }).then(async () => {
                    if (!noTerrain && playerInstance && isViewerAlive(viewer)) {
                        try {
                            const provider = viewer.terrainProvider;
                            const centerCarto = new Cesium.Cartographic(lon, lat, 0);
                            const level = provider._bottomLevel
                                ? Math.max(0, provider._bottomLevel - 1)
                                : Math.min(provider.maximumLevel ?? 12, 12);
                            const sampled = await Cesium.sampleTerrain(provider, level, [centerCarto]);
                            if (!isViewerAlive(viewer)) return;
                            if (sampled && sampled[0] && Cesium.defined(sampled[0].height)) {
                                terrainHeight = sampled[0].height;
                            }
                        } catch { /* 保持旧值 */ }
                    }
                    updatingTerrain = false;
                }).catch(() => {
                    updatingTerrain = false;
                });
            };

            // 监听运行中地形源切换，实时同步碰撞网格
            if (viewer.scene?.terrainProviderChanged?.addEventListener) {
                terrainChangeListener = viewer.scene.terrainProviderChanged.addEventListener(() => {
                    if (!isViewerAlive(viewer)) return;
                    noTerrain = !hasRealTerrain(viewer.terrainProvider);
                    const curPos = playerInstance?.getPosition?.(_scratchPlayerPos);
                    if (curPos) {
                        const c = Cesium.Cartographic.fromCartesian(curPos, undefined, _scratchPlayerCarto);
                        if (c) rebuildColliderAround(c.longitude, c.latitude);
                    }
                });
            }

            preUpdateListener = viewer.scene.preUpdate.addEventListener(() => {
                if (!isViewerAlive(viewer)) return;
                const now = performance.now();
                const delta = (now - lastTime) / 1000;
                lastTime = now;
                player.update(delta);

                const pos = player.getPosition(_scratchPlayerPos);
                const posCarto = Cesium.Cartographic.fromCartesian(pos, undefined, _scratchPlayerCarto);
                if (!posCarto) return;

                // 防穿地兜底：仅在角色明显跌入地表下方超过 3 m 时才拉回地面（不阻挡正常踩地碰撞）
                const liveGlobeH = noTerrain ? 0 : viewer.scene.globe.getHeight(posCarto);
                const liveGround = Number.isFinite(liveGlobeH)
                    ? (liveGlobeH as number)
                    : (noTerrain ? 0 : terrainHeight);
                if (!noTerrain && Number.isFinite(liveGlobeH)) {
                    terrainHeight = liveGlobeH as number;
                }
                const rescueFloor = liveGround - 3;
                if (!player.getIsFlying() && posCarto.height < rescueFloor) {
                    const capHalfH = player.getPlayerCapsule().height * 0.5;
                    player.reset(Cesium.Cartesian3.fromRadians(
                        posCarto.longitude,
                        posCarto.latitude,
                        liveGround + capHalfH + 0.5,
                    ));
                }

                // 更新人物三维坐标（经纬度 + 高度）：复用对象，仅在变化明显时写入
                const nextLng = Cesium.Math.toDegrees(posCarto.longitude);
                const nextLat = Cesium.Math.toDegrees(posCarto.latitude);
                const prevPos = playerPosition.value;
                if (
                    !prevPos ||
                    Math.abs(prevPos.lng - nextLng) > 1e-7 ||
                    Math.abs(prevPos.lat - nextLat) > 1e-7 ||
                    Math.abs(prevPos.height - posCarto.height) > 0.01
                ) {
                    playerPosition.value = { lng: nextLng, lat: nextLat, height: posCarto.height };
                }

                // 更新实时速度（m/s）：ENU 速度分量合成
                const vel = player.getVelocity(_scratchPlayerVel);
                playerSpeed.value = Math.hypot(vel.e, vel.n, vel.u);

                // 动态碰撞网格更新（行走模式出圈或刚退出飞行模式时刷新）
                const nowFlying = player.getIsFlying();
                const exitedFlight = wasFlying && !nowFlying;
                wasFlying = nowFlying;
                if (!nowFlying && !updatingTerrain) {
                    const distMeters = Math.hypot(
                        (posCarto.longitude - colliderCenter.lon) * EARTH_RADIUS_METERS * Math.max(0.2, Math.cos(posCarto.latitude)),
                        (posCarto.latitude - colliderCenter.lat) * EARTH_RADIUS_METERS,
                    );
                    if (exitedFlight || distMeters > colliderHalfMeters * 0.6) {
                        rebuildColliderAround(posCarto.longitude, posCarto.latitude);
                    }
                }
            });

            // 监听视角切换事件
            player.onViewChange = (firstPerson: boolean) => {
                isFirstPerson.value = firstPerson;
            };

            // 监听飞行状态变化（F 键 toggleFly 走 setFlying 回调；落地仍由 ground 回调兜底）
            player.onFlyChange = (flying: boolean) => {
                isFlying.value = flying;
            };
            player.onGroundChange = () => {
                isFlying.value = player.getIsFlying();
            };

            isActive.value = true;
            isFirstPerson.value = player.getIsFirstPerson();
            isFlying.value = player.getIsFlying();
            message?.success?.('漫游模式已启动（WASD 移动 / V 切视角 / F 飞行）');
        } catch (error) {
            try { player?.destroy?.(); } catch { /* ignore */ }
            if (isAbortError(error) || expectedGen !== startGeneration) {
                return;
            }
            const errMsg = error instanceof Error ? error.message : String(error || '未知错误');
            message?.error?.(`漫游模式启动失败: ${errMsg}`);
            stopPlayer();
        } finally {
            session.finish();
            if (activeLoadingSession === session) activeLoadingSession = null;
            starting = false;
        }
    }

    /**
     * 停止漫游模式
     * 销毁控制器实例，恢复 Cesium 默认交互
     */
    function stopPlayer() {
        startGeneration += 1;
        activeLoadingSession?.abortSilent();
        activeLoadingSession = null;

        // 移除地形切换监听与帧监听
        if (terrainChangeListener) {
            terrainChangeListener();
            terrainChangeListener = null;
        }
        if (preUpdateListener) {
            preUpdateListener();
            preUpdateListener = null;
        }

        // 销毁控制器
        if (playerInstance) {
            try {
                playerInstance.destroy();
            } catch (error) {
                console.warn('[PlayerController] 销毁警告:', error);
            }
            playerInstance = null;
        }
        // 归还本次 acquire 捕获的 Viewer 租约，避免从宿主重新读取到替换后的实例。
        if (_renderModeAcquired) {
            releaseRenderMode?.();
            releaseRenderMode = null;
            _renderModeAcquired = false;
        }

        // 恢复 Cesium 默认交互
        const viewer = getViewer?.();
        if (isViewerAlive(viewer)) {
            const sscc = viewer.scene.screenSpaceCameraController;
            if (sscc) {
                sscc.enableRotate = true;
                sscc.enableTranslate = true;
                sscc.enableZoom = true;
                sscc.enableTilt = true;
                sscc.enableLook = true;
            }
        }

        isActive.value = false;
        isFirstPerson.value = false;
        isFlying.value = false;
        playerPosition.value = null;
        playerSpeed.value = 0;
        // 注意：不清除 navTarget，导航目标独立于漫游状态
    }

    /**
     * 切换漫游模式启动/停止
     * @param {Object} [options] - 传递给 startPlayer 的配置
     */
    function togglePlayer(options: any) {
        if (isActive.value) {
            stopPlayer();
            message?.info?.('漫游模式已停止');
        } else {
            startPlayer(options);
        }
    }

    /**
     * 切换第一/第三人称视角
     * 仅在漫游模式激活时有效
     */
    function changeView() {
        if (!playerInstance) return;
        playerInstance.changeView();
        isFirstPerson.value = playerInstance.getIsFirstPerson();
    }

    /**
     * 设置导航目标
     * 创建 Cesium Entity 并聚焦 Selection Indicator，同时记录坐标用于 HUD 方位计算
     *
     * @param {Object} target - 目标信息
     * @param {number} target.lng - 经度
     * @param {number} target.lat - 纬度
     * @param {string} [target.name] - 目标名称
     */
    function setNavTarget({
        lng,
        lat,
        name,
        existingEntity,
    }: {
        lng: number;
        lat: number;
        name?: string;
        existingEntity?: any;
    }) {
        const viewer = getViewer?.();
        const Cesium = getCesium?.();
        if (!isViewerAlive(viewer) || !Cesium) return;

        // 清除旧目标
        clearNavTarget();

        const ownsEntity = !existingEntity;
        const targetEntity =
            existingEntity ??
            viewer.entities.add({
                position: Cesium.Cartesian3.fromDegrees(lng, lat),
                point: { pixelSize: 10, color: Cesium.Color.CYAN.withAlpha(0.8) },
                name: name || '导航目标',
            });
        viewer.selectedEntity = targetEntity;

        // 锁定 Selection Indicator：监听选中变化，防止点击其他地方取消选中
        _navSelectionListener = viewer.selectedEntityChanged.addEventListener((selectedEntity: any) => {
            if (navTarget.value?._entity && selectedEntity !== navTarget.value._entity) {
                // 延迟一帧恢复，避免与 Cesium 内部逻辑冲突
                Promise.resolve().then(() => {
                    if (isViewerAlive(viewer) && navTarget.value?._entity) {
                        viewer.selectedEntity = navTarget.value._entity;
                    }
                });
            }
        });

        navTarget.value = {
            lng,
            lat,
            name: name || '导航目标',
            bearing: 0,
            distance: 0,
            _entity: targetEntity,
            _ownsEntity: ownsEntity,
        };

        // 相机变化时合并更新导航 HUD；静止相机不执行逐帧坐标转换。
        const targetCartesian = Cesium.Cartesian3.fromDegrees(lng, lat);
        const updateNavigation = () => {
            if (!navTarget.value || !isViewerAlive(viewer)) return;

            const cameraPos = viewer.camera.position;
            const cameraCarto = Cesium.Cartographic.fromCartesian(cameraPos);
            if (!cameraCarto) return;

            // 1. 绝对方位角：相机 → 目标（度，0=北，顺时针）
            const absoluteBearing = computeBearing(
                Cesium.Math.toDegrees(cameraCarto.longitude),
                Cesium.Math.toDegrees(cameraCarto.latitude),
                lng, lat,
            );

            // 2. 相机航向（弧度 → 度）
            const cameraHeadingDeg = Cesium.Math.toDegrees(viewer.camera.heading);

            // 3. 相对方位角 = 绝对方位角 - 相机航向（箭头指向目标在屏幕上的方向）
            const bearing = (absoluteBearing - cameraHeadingDeg + 360) % 360;
            if (Math.abs(bearing - Number(navTarget.value.bearing || 0)) > 0.05) navTarget.value.bearing = bearing;

            // 4. 3D 欧氏距离（米）
            const distance = Cesium.Cartesian3.distance(cameraPos, targetCartesian);
            if (Math.abs(distance - Number(navTarget.value.distance || 0)) > 0.1) navTarget.value.distance = distance;

            // 5. 锁定 Selection Indicator
            const entity = navTarget.value._entity;
            if (entity && viewer.selectedEntity !== entity) {
                viewer.selectedEntity = entity;
            }
        };
        const cameraRefresh = createCameraRefreshScheduler({ camera: viewer.camera, refresh: updateNavigation,
            intervalMs: 100, isActive: () => !!navTarget.value });
        _navCameraRefresh = () => cameraRefresh.dispose();
        cameraRefresh.refresh();

        message?.info?.(`导航目标已设置：${name || '地图选点'}`);
    }

    /**
     * 清除导航目标
     * 仅移除本模块自建的标记 Entity（绝不删除用户数据要素）并取消 Selection Indicator
     */
    function clearNavTarget() {
        const viewer = getViewer?.();

        // 移除每帧更新监听器
        if (_navCameraRefresh) {
            _navCameraRefresh();
            _navCameraRefresh = null;
        }

        // 移除选中锁定监听器
        if (_navSelectionListener) {
            _navSelectionListener();
            _navSelectionListener = null;
        }

        if (isViewerAlive(viewer) && navTarget.value?._entity) {
            if (navTarget.value._ownsEntity) {
                try {
                    viewer.entities.remove(navTarget.value._entity);
                } catch { /* entity 可能已被移除 */ }
            }
            if (viewer.selectedEntity === navTarget.value._entity) {
                viewer.selectedEntity = undefined;
            }
        }
        navTarget.value = null;
    }

    /**
     * 打开导航目标选择对话框
     * 由控制中心调用，实际对话框由 CesiumContainer 管理
     */
    function openNavDialog() {
        if (_onOpenNavDialog) {
            _onOpenNavDialog();
        }
    }

    /**
     * 注册打开导航对话框的回调（由 CesiumContainer 调用）
     * @param {Function} handler - 打开对话框的回调函数
     */
    function setOpenNavDialogHandler(handler: any) {
        _onOpenNavDialog = handler;
    }

    /**
     * 进入导航目标点选模式
     * 点击 Cesium 场景设置目标：优先检测数据实体，否则取地形坐标
     * 点选完成后自动退出模式
     *
     * 幂等保护：重复调用时先退出上一次的点选模式再重新进入；
     * 30 秒无操作自动退出，防止 ScreenSpaceEventHandler 泄漏
     */
    function startNavPick() {
        const viewer = getViewer?.();
        const Cesium = getCesium?.();
        if (!viewer || !Cesium) return;

        // 幂等保护：已在点选模式时，先清理上一次的 handler
        if (_navPickHandler) {
            try { _navPickHandler.destroy(); } catch { /* 忽略 */ }
            _navPickHandler = null;
        }
        if (_navPickTimer) {
            clearTimeout(_navPickTimer);
            _navPickTimer = null;
        }

        message?.info?.('点击地图选择导航目标');

        const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
        _navPickHandler = handler;

        handler.setInputAction((click: any) => {
            if (!isViewerAlive(viewer)) {
                cleanupNavPick();
                return;
            }
            // 优先检测是否点到了数据实体（复用 setNavTarget，不拥有外部实体避免 clearNavTarget 误删）
            const picked = viewer.scene.pick(click.position);
            if (Cesium.defined(picked) && picked.id && picked.id.position) {
                const julianDate = viewer.clock.currentTime;
                const entityPos = picked.id.position.getValue(julianDate);
                if (entityPos) {
                    const carto = Cesium.Cartographic.fromCartesian(entityPos);
                    if (carto) {
                        setNavTarget({
                            lng: Cesium.Math.toDegrees(carto.longitude),
                            lat: Cesium.Math.toDegrees(carto.latitude),
                            name: picked.id.name || '数据要素',
                            existingEntity: picked.id,
                        });
                        cleanupNavPick();
                        return;
                    }
                }
            }

            // 未命中实体 → 取地形坐标
            const ray = viewer.camera.getPickRay(click.position);
            const cartesian =
                viewer.scene.pickPosition(click.position) ||
                (ray ? viewer.scene.globe.pick(ray, viewer.scene) : undefined);
            if (cartesian) {
                const carto = Cesium.Cartographic.fromCartesian(cartesian);
                if (carto) {
                    setNavTarget({
                        lng: Cesium.Math.toDegrees(carto.longitude),
                        lat: Cesium.Math.toDegrees(carto.latitude),
                        name: '地图选点',
                    });
                }
            }
            cleanupNavPick();
        }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

        // 30 秒无操作自动退出点选模式
        _navPickTimer = setTimeout(() => {
            cleanupNavPick();
            message?.info?.('点选超时，已退出目标选择');
        }, 30000);
    }

    /** 清理点选模式资源（handler + 定时器） */
    function cleanupNavPick() {
        if (_navPickHandler) {
            try { _navPickHandler.destroy(); } catch { /* 忽略 */ }
            _navPickHandler = null;
        }
        if (_navPickTimer) {
            clearTimeout(_navPickTimer);
            _navPickTimer = null;
        }
    }

    /**
     * 获取当前控制器实例（高级用法）
     * @returns {Object|null}
     */
    function getPlayerInstance() {
        return playerInstance;
    }

    // 组件作用域销毁时清理导航监听器，防止僵尸回调
    onScopeDispose(() => {
        cleanupNavPick();
        clearNavTarget();
        stopPlayer();
    });

    return {
        isActive,
        isFirstPerson,
        isFlying,
        playerPosition,
        playerSpeed,
        navTarget,
        startPlayer,
        stopPlayer,
        togglePlayer,
        changeView,
        getPlayerInstance,
        setNavTarget,
        clearNavTarget,
        startNavPick,
        cleanupNavPick,
        openNavDialog,
        setOpenNavDialogHandler,
    };
}

/**
 * 初始方位角（度，0=北，顺时针）
 * @param {number} lon1 - 起点经度
 * @param {number} lat1 - 起点纬度
 * @param {number} lon2 - 终点经度
 * @param {number} lat2 - 终点纬度
 * @returns {number} 方位角（0~360 度）
 */
function computeBearing(lon1: number, lat1: number, lon2: number, lat2: number): number {
    const toRad = (d: number) => (d * Math.PI) / 180;
    const toDeg = (r: number) => (r * 180) / Math.PI;
    const dLon = toRad(lon2 - lon1);
    const y = Math.sin(dLon) * Math.cos(toRad(lat2));
    const x =
        Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
        Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLon);
    return (toDeg(Math.atan2(y, x)) + 360) % 360;
}
