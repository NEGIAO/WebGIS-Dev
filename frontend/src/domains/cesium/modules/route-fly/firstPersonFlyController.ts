/**
 * FirstPersonFlyController
 * 手绘贴地线路 + 第一/第三人称相机漫游的无头控制器（toolPanel 模块卡片直驱）
 */

import { getCartographicSymbolTemplate, getPreset } from '@common/portrayal';
import { pooledCesiumMaterial, presentationColor } from '../../services/portrayal/cesiumMaterialPool';
import { isViewerAlive } from '../../utils/viewerGuard';
import { acquireContinuous } from '@cesium-domain/composables/interaction/useCesiumRenderMode';
import {
    applyRouteFlyFollowTick,
    buildRouteFlyTimeline,
    createRouteDrawLines,
    exportRouteFlyFile,
    loadRouteFlyCzml,
    parseImportedRouteFlyFile,
} from './routeFlyTimelineAndIo';
import {
    createModuleLoadingSession,
    fetchBlobUrlWithProgress,
    isAbortError,
    throwIfAborted,
    type ModuleLoadingSession,
} from '@cesium-domain/utils/moduleResourceLoader';

const DEFAULT_PARAMS = {
    speed: 30,
    distance: 100,
    heading: 0,
    pitch: -30,
    flyHeight: 50,
    sampleStep: 20,
    clampToBuildings: true,
    showPath: true,
    showMarkers: true,
    showModel: true,
    modelScale: 1,
    modelHeadingOffset: 0,
    modelUri: 'glb/drone.glb',
};

const MAX_INTERPOLATION_DEGREE = 5;
const SPEED_MIN = 0.125;
const SPEED_MAX = 256;

export class FirstPersonFlyController {
    private _getCesium: () => any;
    private _onStateChange: (patch: Record<string, unknown>) => void;
    private _onWorkingSetChange: (info: { present: boolean; name: string; dataSource: unknown }) => void;
    private _defaultSourceName: string;

    private _viewer: any = null;
    private _dataSource: any = null;

    private _isDrawing = false;
    private _handler: any = null;
    private _rafId: any = null;
    private _pendingPos: any = null;
    private _movingPosition: any = null;
    private _previewUpdateInterval = 120;
    private _lastPreviewUpdate = 0;
    private _previewLine: any = null;
    private _committedLine: any = null;
    private _markers: any[] = [];
    private _positions: any[] = [];

    private _czmlDataSource: any = null;
    private _entity: any = null;
    private _unlistenTick: any = null;
    private _releaseRenderMode: (() => void) | null = null;
    private _hasRoute = false;
    private _isFlying = false;
    private _isPaused = false;
    private _viewMode = 'third';
    private _baselineFlyHeight: number | null = null;
    private _viewHeading = 0;
    private _viewPitch = -30;
    private _viewDistance = 100;
    private _exportFormat = 'geojson';
    private _fpDragHandler: any = null;
    private _wheelListener: any = null;
    private _savedCtrl: any = null;
    private _loadingSession: ModuleLoadingSession | null = null;
    private _cachedModelSourceUri = '';
    private _cachedModelBlobUrl = '';
    private _revokeCachedModelBlob: (() => void) | null = null;

    private _params = { ...DEFAULT_PARAMS };

    constructor({
        getCesium,
        onStateChange,
        onWorkingSetChange,
        defaultSourceName,
    }: {
        getViewer?: () => any;
        getCesium: () => any;
        onStateChange?: (patch: Record<string, unknown>) => void;
        onWorkingSetChange?: (info: { present: boolean; name: string; dataSource: unknown }) => void;
        defaultSourceName?: string;
    }) {
        this._getCesium = getCesium;
        this._onStateChange = onStateChange || (() => {});
        this._onWorkingSetChange = onWorkingSetChange || (() => {});
        this._defaultSourceName = defaultSourceName || '手绘漫游路线';
        this._params = { ...DEFAULT_PARAMS };
    }

    /* ================= 生命周期 ================= */

    bind(viewer: any) {
        if (!viewer || this._viewer === viewer) return;
        this._viewer = viewer;
        this._ensureDataSource();
        if (this._hasRoute || this._markers.length > 0) {
            this._reportWorkingSet(this._hasRoute);
        }
    }

    _ensureDataSource() {
        const viewer = this._viewer;
        const Cesium = this._getCesium();
        if (!viewer || !Cesium || this._dataSource) return;
        this._dataSource = new Cesium.CustomDataSource('route-fly');
        viewer.dataSources.add(this._dataSource);
    }

    _patch(patch: any) {
        this._onStateChange(patch);
    }

    _reportWorkingSet(present: any) {
        this._onWorkingSetChange({
            present,
            name: this._defaultSourceName,
            dataSource: present ? this._dataSource : null,
        });
    }

    /* ================= 绘制 ================= */

    startDrawing() {
        const viewer = this._viewer;
        const Cesium = this._getCesium();
        if (!viewer || !Cesium || this._isDrawing) return;

        this.clearFlight();
        this._clearRouteEntities();
        this._ensureDataSource();

        this._positions = [];
        this._isDrawing = true;
        this._hasRoute = false;
        this._patch({ isDrawing: true, pointCount: 0, hasRoute: false, isFlying: false, isPaused: false });

        const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
        this._handler = handler;

        handler.setInputAction((click: any) => {
            const cartesian = this._pickPosition(click.position);
            if (!cartesian) return;
            this._positions.push(cartesian);
            this._addMarker(cartesian);
            this._ensureDrawLines();
            this._viewer?.scene?.requestRender?.();
            this._patch({ pointCount: this._positions.length });
        }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

        handler.setInputAction((movement: any) => {
            this._pendingPos = movement.endPosition;
            if (this._rafId) return;
            const wait = Math.max(
                0,
                this._previewUpdateInterval - (performance.now() - this._lastPreviewUpdate),
            );
            this._rafId = setTimeout(() => {
                this._rafId = null;
                this._lastPreviewUpdate = performance.now();
                const pos = this._pendingPos;
                this._pendingPos = null;
                if (!pos) return;
                const cartesian = this._pickPosition(pos);
                if (cartesian) {
                    this._movingPosition = cartesian;
                    this._viewer?.scene?.requestRender?.();
                }
            }, wait);
        }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

        handler.setInputAction(() => {
            this.finishDrawing();
        }, Cesium.ScreenSpaceEventType.RIGHT_CLICK);
    }

    finishDrawing() {
        if (!this._isDrawing) return;
        this._isDrawing = false;
        this._destroyHandler();
        this._movingPosition = null;

        if (this._previewLine) {
            this._dataSource.entities.remove(this._previewLine);
            this._previewLine = null;
        }
        if (this._committedLine) {
            this._dataSource.entities.remove(this._committedLine);
            this._committedLine = null;
        }

        const Cesium = this._getCesium();
        const flyTpl = getCartographicSymbolTemplate('future_cyan');
        if (this._positions.length >= 2) {
            this._dataSource.entities.add({
                polyline: {
                    positions: this._positions.slice(),
                    clampToGround: true,
                    width: 3,
                    material: pooledCesiumMaterial(Cesium, { color: flyTpl.line.strokeColor, opacity: 1 }),
                    depthFailMaterial: presentationColor(Cesium, flyTpl.line.strokeColor, 0.35),
                },
            });
            this._hasRoute = true;
            this._reportWorkingSet(true);
        } else {
            this._clearRouteEntities();
        }

        this._patch({
            isDrawing: false,
            hasRoute: this._hasRoute,
            pointCount: this._positions.length,
        });
        this._viewer?.scene?.requestRender?.();
    }

    cancelDrawing() {
        if (!this._isDrawing) return;
        this._destroyHandler();
        this._isDrawing = false;
        this._movingPosition = null;
        if (this._positions.length < 2) {
            this._clearRouteEntities();
            this._patch({ isDrawing: false, pointCount: 0, hasRoute: false });
        } else {
            this.finishDrawing();
        }
    }

    _pickPosition(windowPosition: any) {
        const viewer = this._viewer;
        const Cesium = this._getCesium();
        const scene = viewer.scene;
        if (scene.pickPositionSupported) {
            const picked = scene.pickPosition(windowPosition);
            if (Cesium.defined(picked)) return picked;
        }
        const ray = viewer.camera.getPickRay(windowPosition);
        if (!ray) return null;
        return scene.globe.pick(ray, scene);
    }

    _ensureDrawLines() {
        const Cesium = this._getCesium();
        if (!Cesium || this._committedLine) return;

        const { committedLine, previewLine } = createRouteDrawLines({
            Cesium,
            dataSource: this._dataSource,
            getPositions: () => this._positions,
            isDrawing: () => this._isDrawing,
            getMovingPosition: () => this._movingPosition,
        });
        this._committedLine = committedLine;
        this._previewLine = previewLine;
    }

    _addMarker(cartesian: any) {
        const Cesium = this._getCesium();
        const markerSym = getPreset('invalid').symbol;
        const marker = this._dataSource.entities.add({
            position: cartesian,
            point: {
                pixelSize: 8,
                color: Cesium.Color.WHITE,
                outlineColor: presentationColor(Cesium, markerSym.strokeColor, 1),
                outlineWidth: 2,
                disableDepthTestDistance: Number.POSITIVE_INFINITY,
            },
        });
        marker.show = this._params.showMarkers;
        this._markers.push(marker);
    }

    _setMarkersShow(show: any) {
        this._markers.forEach((m) => (m.show = show));
        this._viewer?.scene?.requestRender?.();
    }

    _destroyHandler() {
        if (this._rafId) {
            clearTimeout(this._rafId as ReturnType<typeof setTimeout>);
            this._rafId = null;
        }
        this._pendingPos = null;
        if (this._handler) {
            this._handler.destroy();
            this._handler = null;
        }
    }

    _clearRouteEntities() {
        if (!this._dataSource) return;
        if (this._previewLine) {
            this._dataSource.entities.remove(this._previewLine);
            this._previewLine = null;
        }
        if (this._committedLine) {
            this._dataSource.entities.remove(this._committedLine);
            this._committedLine = null;
        }
        this._markers.forEach((m) => this._dataSource.entities.remove(m));
        this._markers = [];
        this._dataSource.entities.values
            .filter((e: any) => e.polyline && e.polyline.clampToGround)
            .forEach((e: any) => this._dataSource.entities.remove(e));
        this._positions = [];
        this._viewer?.scene?.requestRender?.();
    }

    private _releaseFlightRenderLease() {
        if (this._releaseRenderMode) {
            try {
                this._releaseRenderMode();
            } catch {
                /* ignore */
            }
            this._releaseRenderMode = null;
        }
    }

    private _acquireFlightRenderLease(viewer: any) {
        this._releaseFlightRenderLease();
        if (viewer && isViewerAlive(viewer)) {
            this._releaseRenderMode = acquireContinuous(viewer, 'route-fly');
        }
    }

    /* ================= 规划与飞行 ================= */

    async startFly() {
        const Cesium = this._getCesium();
        const viewer = this._viewer;
        if (!Cesium || !isViewerAlive(viewer)) return;
        if (this._isDrawing) throw new Error('DRAWING');
        if (this._positions.length < 2) throw new Error('NO_ROUTE');
        // 上一轮仍在采样/下载：忽略重复触发，避免两个会话并发覆盖 CZML 数据源与遮罩归属
        if (this._loadingSession) return;

        this.clearFlight(false);

        const session = createModuleLoadingSession({
            owner: 'cesium-route-fly',
            title: '路线漫游资源加载中…',
            label: '下载资源',
            cancelable: true,
        });
        this._loadingSession = session;
        session.start();

        try {
            session.setStage('正在采样航线地表高程…', 0.15, '地形采样');
            const built = await this._buildTimeline();
            throwIfAborted(session.signal);
            if (!(built.duration > 0)) throw new Error('ZERO_LENGTH');

            let resolvedModelUri = this._params.modelUri;
            if (this._params.showModel && this._params.modelUri) {
                if (this._cachedModelSourceUri === this._params.modelUri && this._cachedModelBlobUrl) {
                    resolvedModelUri = this._cachedModelBlobUrl;
                } else {
                    this._revokeModelBlobCache();
                    const res = await fetchBlobUrlWithProgress(this._params.modelUri, {
                        signal: session.signal,
                        onFileProgress: session.reportFileProgress,
                    });
                    if (session.signal.aborted) {
                        // 下载完成与取消几乎同时发生：显式释放 Blob URL，避免缓存未写入而泄漏
                        res.revoke();
                        throwIfAborted(session.signal);
                    }
                    this._cachedModelSourceUri = this._params.modelUri;
                    this._cachedModelBlobUrl = res.blobUrl;
                    this._revokeCachedModelBlob = res.revoke;
                    resolvedModelUri = res.blobUrl;
                }
            }

            session.setStage('正在构建航线飞行场景…', 0.9, '初始化');
            if (!isViewerAlive(viewer)) return;
            const degree = Math.min(MAX_INTERPOLATION_DEGREE, Math.max(1, built.sampleCount - 1));
            this._czmlDataSource = new Cesium.CzmlDataSource('route-fly');
            await viewer.dataSources.add(this._czmlDataSource);
            throwIfAborted(session.signal);
            if (!isViewerAlive(viewer)) {
                this._czmlDataSource = null;
                return;
            }
            await this._loadCzml(built.degrees, built.duration, degree, resolvedModelUri);
            throwIfAborted(session.signal);
            if (!isViewerAlive(viewer)) return;

            this._isFlying = true;
            this._isPaused = false;
            this._baselineFlyHeight = Number(this._params.flyHeight) || 0;
            viewer.clock.multiplier = this._params.speed;
            viewer.clock.shouldAnimate = true;
            this._acquireFlightRenderLease(viewer);
            this._syncCameraRig();
            this._reportWorkingSet(true);
            this._patch({
                isFlying: true,
                isPaused: false,
                multiplier: this._params.speed,
                routeLengthText: `${built.length.toFixed(1)} m`,
                durationText: `${built.duration.toFixed(1)} s`,
                lastPreset: this._viewMode,
            });
        } catch (err) {
            this.clearFlight(true);
            if (isAbortError(err)) {
                return;
            }
            throw err;
        } finally {
            session.finish();
            if (this._loadingSession === session) this._loadingSession = null;
        }
    }

    private _revokeModelBlobCache() {
        this._revokeCachedModelBlob?.();
        this._revokeCachedModelBlob = null;
        this._cachedModelBlobUrl = '';
        this._cachedModelSourceUri = '';
    }

    async _buildTimeline() {
        return buildRouteFlyTimeline({
            Cesium: this._getCesium(),
            viewer: this._viewer,
            positions: this._positions,
            params: this._params,
            setMarkersShow: (show: boolean) => this._setMarkersShow(show),
        });
    }

    async _loadCzml(degrees: any, duration: any, degree: any, modelUriOverride?: string) {
        const params = modelUriOverride
            ? { ...this._params, modelUri: modelUriOverride }
            : this._params;
        const { entity } = await loadRouteFlyCzml({
            Cesium: this._getCesium(),
            czmlDataSource: this._czmlDataSource,
            degrees,
            duration,
            degree,
            params,
        });
        this._entity = entity;
    }

    /* ================= 相机跟随（统一装配） ================= */

    _startFollow() {
        const viewer = this._viewer;
        const Cesium = this._getCesium();
        if (!viewer || !Cesium) return;
        this._stopFollow();

        const ctrl = viewer.scene.screenSpaceCameraController;
        this._savedCtrl = { rotate: ctrl.enableRotate, tilt: ctrl.enableTilt };
        ctrl.enableRotate = false;
        ctrl.enableTilt = false;

        this._unlistenTick = viewer.clock.onTick.addEventListener(() => this._followTick());

        this._fpDragHandler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
        this._fpDragHandler.setInputAction(({ startPosition, endPosition }: { startPosition: any; endPosition: any }) => {
            const dx = endPosition.x - startPosition.x;
            const dy = endPosition.y - startPosition.y;
            this._viewHeading = (this._viewHeading + dx * 0.15 + 540) % 360 - 180;
            this._viewPitch = Math.max(-89, Math.min(89, this._viewPitch - dy * 0.15));
            this._patch({ heading: Math.round(this._viewHeading), pitch: Math.round(this._viewPitch) });
            if (this._isPaused) {
                this._followTick();
                this._viewer?.scene?.requestRender?.();
            }
        }, Cesium.ScreenSpaceEventType.LEFT_DRAG);

        this._wheelListener = (event: any) => {
            event.preventDefault();
            const step = -Math.sign(event.deltaY);
            if (!step) return;
            this._viewDistance = Math.max(0, this._viewDistance * Math.pow(1.12, step));
            this._patch({ distance: Math.round(this._viewDistance * 10) / 10 });
            if (this._isPaused) {
                this._followTick();
                this._viewer?.scene?.requestRender?.();
            }
        };
        viewer.scene.canvas.addEventListener('wheel', this._wheelListener, { passive: false });
    }

    _stopFollow() {
        if (this._unlistenTick) {
            this._unlistenTick();
            this._unlistenTick = null;
        }
        if (this._fpDragHandler) {
            this._fpDragHandler.destroy();
            this._fpDragHandler = null;
        }
        const viewer = this._viewer;
        const alive = isViewerAlive(viewer);
        if (this._wheelListener && alive && viewer) {
            viewer.scene.canvas.removeEventListener('wheel', this._wheelListener);
        }
        this._wheelListener = null;
        if (alive && viewer && this._savedCtrl) {
            const ctrl = viewer.scene.screenSpaceCameraController;
            ctrl.enableRotate = this._savedCtrl.rotate;
            ctrl.enableTilt = this._savedCtrl.tilt;
        }
        this._savedCtrl = null;
    }

    _isFirstPersonView() {
        return this._viewMode === 'first' || Number(this._viewDistance) < 2;
    }

    _followTick() {
        applyRouteFlyFollowTick({
            viewer: this._viewer,
            Cesium: this._getCesium(),
            entity: this._entity,
            isFirstPerson: this._isFirstPersonView(),
            params: this._params,
            baselineFlyHeight: this._baselineFlyHeight,
            viewHeading: this._viewHeading,
            viewPitch: this._viewPitch,
            viewDistance: this._viewDistance,
        });
    }

    /* ================= 参数 setter ================= */

    setSpeed(speed: any) {
        const v = Math.min(SPEED_MAX, Math.max(SPEED_MIN, Number(speed) || 1));
        this._params.speed = v;
        if (this._viewer) this._viewer.clock.multiplier = v;
        this._patch({ multiplier: v });
    }

    speedUp() {
        this.setSpeed((this._viewer?.clock.multiplier || this._params.speed) * 2);
    }

    speedDown() {
        this.setSpeed((this._viewer?.clock.multiplier || this._params.speed) / 2);
    }

    setDistance(v: any) {
        this._viewDistance = Math.max(0, Number(v) || 0);
        this._patch({ distance: Math.round(this._viewDistance * 10) / 10 });
    }

    setHeading(v: any) {
        this._viewHeading = ((Number(v) || 0) + 540) % 360 - 180;
        this._patch({ heading: Math.round(this._viewHeading) });
    }

    setPitch(v: any) {
        this._viewPitch = Math.max(-89, Math.min(89, Number(v) || 0));
        this._patch({ pitch: Math.round(this._viewPitch) });
    }

    setFlyHeight(v: any) {
        this._params.flyHeight = Number(v) || 0;
        this._patch({ flyHeight: this._params.flyHeight });
    }

    setSampleStep(v: any) {
        this._params.sampleStep = Number(v) || 20;
        this._patch({ sampleStep: this._params.sampleStep });
    }

    setClampToBuildings(v: any) {
        this._params.clampToBuildings = Boolean(v);
        this._patch({ clampToBuildings: this._params.clampToBuildings });
    }

    setModelUri(uri: any) {
        const next = String(uri || '');
        if (next !== this._params.modelUri) {
            this._revokeModelBlobCache();
        }
        this._params.modelUri = next;
    }

    setModelShow(show: any) {
        this._params.showModel = Boolean(show);
        if (this._entity?.model) this._entity.model.show = this._params.showModel;
        this._patch({ showModel: this._params.showModel });
    }

    setModelScale(scale: any) {
        this._params.modelScale = Number(scale) || 1;
        if (this._entity?.model) this._entity.model.scale = this._params.modelScale;
    }

    setModelHeadingOffset(v: any) {
        this._params.modelHeadingOffset = Number(v) || 0;
    }

    setPathShow(show: any) {
        this._params.showPath = Boolean(show);
        if (this._entity?.path) this._entity.path.show = this._params.showPath;
        this._patch({ showPath: this._params.showPath });
    }

    setShowMarkers(show: any) {
        this._params.showMarkers = Boolean(show);
        this._setMarkersShow(Boolean(show));
        this._patch({ showMarkers: this._params.showMarkers });
    }

    applyViewPreset(type: any) {
        const preset = type === 'first' ? 'first' : 'third';
        this._viewMode = preset;
        if (preset === 'first') {
            this._viewDistance = 0.1;
            this._viewPitch = 0;
            this._params.showModel = false;
        } else {
            this._viewDistance = 100;
            this._viewPitch = -30;
            this._params.showModel = true;
        }
        if (this._isFlying) {
            this._syncCameraRig();
            if (this._isPaused) {
                this._followTick();
                this._viewer?.scene?.requestRender?.();
            }
        }
        this._patch({
            lastPreset: preset,
            distance: Math.round(this._viewDistance * 10) / 10,
            pitch: Math.round(this._viewPitch),
            showModel: this._params.showModel,
        });
    }

    _syncCameraRig() {
        if (!this._isFlying) {
            this._stopFollow();
            const Cesium = this._getCesium();
            if (Cesium && this._viewer) {
                this._viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
            }
            return;
        }
        this._startFollow();
    }

    /* ================= 路线导入 / 导出 ================= */

    setExportFormat(fmt: any) {
        const v = String(fmt || 'geojson').toLowerCase();
        this._exportFormat = ['geojson', 'kml', 'kmz'].includes(v) ? v : 'geojson';
        this._patch({ exportFormat: this._exportFormat });
    }

    exportRoute() {
        exportRouteFlyFile(this._getCesium(), this._positions, this._exportFormat);
    }

    async applyImportFile(file: any) {
        const Cesium = this._getCesium();
        const cartographics = await parseImportedRouteFlyFile(Cesium, file);
        if (!isViewerAlive(this._viewer)) return;

        this.clearFlight();
        this._destroyHandler();
        this._isDrawing = false;
        this._movingPosition = null;
        this._clearRouteEntities();

        this._ensureDataSource();
        this._positions = cartographics.map((c: any) =>
            Cesium.Cartesian3.fromRadians(c.longitude, c.latitude, c.height),
        );
        const flyTpl = getCartographicSymbolTemplate('future_cyan');
        this._dataSource.entities.add({
            polyline: {
                positions: this._positions.slice(),
                clampToGround: true,
                width: 3,
                material: pooledCesiumMaterial(Cesium, { color: flyTpl.line.strokeColor, opacity: 1 }),
                depthFailMaterial: presentationColor(Cesium, flyTpl.line.strokeColor, 0.35),
            },
        });
        for (const p of this._positions) this._addMarker(p);

        this._hasRoute = true;
        this._reportWorkingSet(true);
        this._viewer?.scene?.requestRender?.();
        this._patch({
            isDrawing: false,
            pointCount: this._positions.length,
            hasRoute: true,
            isFlying: false,
            isPaused: false,
        });
    }

    /* ================= 播放控制 ================= */

    suspend() {
        const viewer = this._viewer;
        if (!viewer || !this._isFlying) return this._isFlying;
        viewer.clock.shouldAnimate = !viewer.clock.shouldAnimate;
        this._isPaused = !viewer.clock.shouldAnimate;
        if (this._isPaused) {
            this._releaseFlightRenderLease();
        } else {
            this._acquireFlightRenderLease(viewer);
        }
        this._patch({ isPaused: this._isPaused });
        return !this._isPaused;
    }

    stop() {
        this._loadingSession?.abortSilent();
        this._loadingSession = null;
        this._releaseFlightRenderLease();
        const viewer = this._viewer;
        const alive = isViewerAlive(viewer);
        if (alive && viewer) viewer.clock.shouldAnimate = false;
        this._stopFollow();
        const Cesium = this._getCesium();
        if (Cesium && alive && viewer) viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
        this._isFlying = false;
        this._isPaused = false;
        this._patch({ isFlying: false, isPaused: false });
    }

    clearFlight(restoreClock = true) {
        this.stop();
        const alive = isViewerAlive(this._viewer);
        if (this._czmlDataSource && alive && this._viewer) {
            try {
                this._viewer.dataSources.remove(this._czmlDataSource, true);
            } catch {
                /* ignore */
            }
        }
        this._czmlDataSource = null;
        this._entity = null;
        if (alive && this._viewer && restoreClock) this._viewer.clock.multiplier = 1;
    }

    clearAll() {
        this.clearFlight();
        this._clearRouteEntities();
        this._hasRoute = false;
        this._reportWorkingSet(false);
        this._patch({
            isDrawing: false,
            pointCount: 0,
            hasRoute: false,
            isFlying: false,
            isPaused: false,
        });
    }

    detachForExternalRemoval() {
        this.stop();
        if (this._czmlDataSource && isViewerAlive(this._viewer) && this._viewer) {
            try {
                this._viewer.dataSources.remove(this._czmlDataSource, true);
            } catch {
                /* ignore */
            }
        }
        this._czmlDataSource = null;
        this._entity = null;
        this._dataSource = null;
        this._markers = [];
        this._previewLine = null;
        this._committedLine = null;
        this._positions = [];
        this._hasRoute = false;
        this._isDrawing = false;
        this._destroyHandler();
        this._patch({
            isDrawing: false,
            pointCount: 0,
            hasRoute: false,
            isFlying: false,
            isPaused: false,
        });
    }

    destroy() {
        this.clearAll();
        this._revokeModelBlobCache();
        if (this._dataSource && isViewerAlive(this._viewer) && this._viewer) {
            try {
                this._viewer.dataSources.remove(this._dataSource, true);
            } catch {
                /* ignore */
            }
        }
        this._dataSource = null;
        this._viewer = null;
    }
}
