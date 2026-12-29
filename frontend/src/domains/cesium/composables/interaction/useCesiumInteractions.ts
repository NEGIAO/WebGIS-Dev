import { computed, ref } from 'vue';
import { translate as t } from '@common/app/useLocale';

export interface CesiumCoordinateParts {
    lng: string;
    lat: string;
    height: string;
}

const MOVE_THROTTLE_MS = 120;

export function useCesiumInteractions({
    getViewer,
    getCesium,
    onCoordinatePick,
    isCoordinateHudActive = () => true,
}: {
    getViewer: () => any;
    getCesium: () => any;
    onCoordinatePick?: (coord: { lng: number; lat: number; height: number }) => void;
    isCoordinateHudActive?: () => boolean;
}) {
    let handler: any = null;
    let interactionCanvas: any = null;
    let canvasMouseLeaveHandler: any = null;
    let moveTimerId: ReturnType<typeof setTimeout> | null = null;
    let moveRafId: number | null = null;
    let pendingMovePos: { x: number; y: number } | null = null;
    let lastMovePickTime = -Infinity;
    const coordinateParts = ref<CesiumCoordinateParts | null>({
        lng: '0.000000',
        lat: '0.000000',
        height: '0.00',
    });
    const coordinateDisplay = computed(() => {
        const parts = coordinateParts.value;
        const unit = t('cesium.coordHud.meterUnit');
        if (!parts) {
            return t('cesium.coordHud.positionValue', {
                lng: '--',
                lat: '--',
                height: '--',
                unit,
            });
        }
        return t('cesium.coordHud.positionValue', {
            lng: parts.lng,
            lat: parts.lat,
            height: parts.height,
            unit,
        });
    });

    function cancelPendingMove() {
        if (moveTimerId !== null) {
            clearTimeout(moveTimerId);
            moveTimerId = null;
        }
        if (moveRafId !== null) {
            cancelAnimationFrame(moveRafId);
            moveRafId = null;
        }
        pendingMovePos = null;
    }

    function hasVisible3DTileset(viewer: any, Cesium: any): boolean {
        const primitives = viewer?.scene?.primitives;
        if (!primitives || typeof primitives.length !== 'number' || typeof primitives.get !== 'function') {
            return false;
        }
        const TilesetCtor = Cesium?.Cesium3DTileset;
        for (let i = 0; i < primitives.length; i += 1) {
            const prim = primitives.get(i);
            if (!prim || prim.show === false) continue;
            if ((typeof TilesetCtor === 'function' && prim instanceof TilesetCtor)
                || typeof prim.tilesLoaded === 'boolean'
                || prim.root !== undefined) {
                return true;
            }
        }
        return false;
    }

    function setupInteractions() {
        const viewer = getViewer?.();
        const Cesium = getCesium?.();
        if (!viewer || !Cesium) return;

        cleanupInteractions();
        interactionCanvas = viewer.scene.canvas;
        handler = new Cesium.ScreenSpaceEventHandler(interactionCanvas);
        lastMovePickTime = -Infinity;

        const runMovePick = () => {
            if (viewer.isDestroyed?.() || !isCoordinateHudActive()) {
                pendingMovePos = null;
                return;
            }
            const pos = pendingMovePos;
            pendingMovePos = null;
            if (!pos) return;
            lastMovePickTime = performance.now();
            updateCoordinateDisplay(pos, viewer, Cesium);
        };

        canvasMouseLeaveHandler = () => {
            cancelPendingMove();
            coordinateParts.value = null;
        };
        (interactionCanvas as any).__cancelCoordMoveRaf = cancelPendingMove;
        interactionCanvas.addEventListener('mouseleave', canvasMouseLeaveHandler);

        handler.setInputAction((movement: any) => {
            if (!isCoordinateHudActive()) return;
            if (!movement?.endPosition) {
                pendingMovePos = null;
                return;
            }
            pendingMovePos = { x: movement.endPosition.x, y: movement.endPosition.y };
            const now = performance.now();
            const remaining = MOVE_THROTTLE_MS - (now - lastMovePickTime);
            if (remaining <= 0) {
                if (moveTimerId !== null) {
                    clearTimeout(moveTimerId);
                    moveTimerId = null;
                }
                runMovePick();
                return;
            }
            if (moveTimerId !== null) return;
            moveTimerId = setTimeout(() => {
                moveTimerId = null;
                runMovePick();
            }, remaining);
        }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

        handler.setInputAction((movement: any) => {
            const deltaMove = movement.endPosition;
            const startPosition = movement.startPosition;

            if (!Cesium.defined(viewer.terrainProvider)) {
                return;
            }

            const ellipsoid = viewer.scene.globe.ellipsoid;
            const cartesian = viewer.camera.pickEllipsoid(startPosition, ellipsoid);
            if (!cartesian) {
                const camera = viewer.camera;
                const moveRate = 0.002;
                camera.rotate(Cesium.Cartesian3.UNIT_X, -moveRate * (deltaMove.y - startPosition.y));
                camera.rotate(Cesium.Cartesian3.UNIT_Y, -moveRate * (deltaMove.x - startPosition.x));
            }
        }, Cesium.ScreenSpaceEventType.RIGHT_DRAG);

        handler.setInputAction(() => {}, Cesium.ScreenSpaceEventType.RIGHT_DOWN);
        handler.setInputAction(() => {}, Cesium.ScreenSpaceEventType.RIGHT_UP);
    }

    function updateCoordinateDisplay(windowPosition: any, viewer: any, Cesium: any) {
        const cartesian = pickCartesian(windowPosition, viewer, Cesium);
        if (!cartesian) {
            coordinateParts.value = null;
            return;
        }

        const cartographic = Cesium.Cartographic.fromCartesian(cartesian);
        if (!cartographic || !Number.isFinite(cartographic.longitude) || !Number.isFinite(cartographic.latitude)) {
            coordinateParts.value = null;
            return;
        }

        const lng = Cesium.Math.toDegrees(cartographic.longitude).toFixed(6);
        const lat = Cesium.Math.toDegrees(cartographic.latitude).toFixed(6);
        const height = (Number.isFinite(cartographic.height) ? cartographic.height : 0).toFixed(2);
        coordinateParts.value = { lng, lat, height };
        if (typeof onCoordinatePick === 'function') {
            onCoordinatePick({
                lng: Number(lng),
                lat: Number(lat),
                height: Number(height),
            });
        }
    }

    function isTruthyProperty(value: any): boolean {
        if (value === true) return true;
        if (value && typeof value.getValue === 'function') {
            try { return value.getValue() === true; } catch { return false; }
        }
        return false;
    }

    function isNonInteractiveOverlayEntity(entity: any): boolean {
        if (!entity) return false;
        return (
            entity.id === '__extent_picker_overlay__'
            || entity.name === '__extent_picker_overlay__'
            || entity.nonInteractive === true
            || entity.isSystemOverlay === true
            || isTruthyProperty(entity.properties?.nonInteractive)
            || isTruthyProperty(entity.properties?.isSystemOverlay)
        );
    }

    function hasVisibleNonInteractiveOverlay(viewer: any): boolean {
        const entities = viewer?.entities?.values;
        if (!Array.isArray(entities) || entities.length === 0) return false;
        for (let i = 0; i < entities.length; i += 1) {
            const entity = entities[i];
            if (!entity || entity.show === false) continue;
            if (isNonInteractiveOverlayEntity(entity)) return true;
        }
        return false;
    }

    function isNonInteractiveOverlayPick(picked: any): boolean {
        if (!picked) return false;
        const target = picked.id ?? picked.primitive ?? picked;
        return isNonInteractiveOverlayEntity(target) || isNonInteractiveOverlayEntity(picked);
    }

    function pickCartesian(windowPosition: any, viewer: any, Cesium: any) {
        if (!windowPosition) return null;

        const scene = viewer.scene;
        // 仅在场景存在可见 3D Tileset 时才做一次深度拾取（避免无条件 scene.pick + scene.pickPosition 双 GPU 停顿）；
        // 仅当存在可见非交互叠加层（如 ExtentPicker）时补一次 scene.pick 过滤虚假深度。
        if (hasVisible3DTileset(viewer, Cesium) && scene.pickPositionSupported && typeof scene.pickPosition === 'function') {
            let blockedByOverlay = false;
            if (hasVisibleNonInteractiveOverlay(viewer) && typeof scene.pick === 'function') {
                blockedByOverlay = isNonInteractiveOverlayPick(scene.pick(windowPosition));
            }
            if (!blockedByOverlay) {
                const position = scene.pickPosition(windowPosition);
                if (Cesium.defined(position) && isValidCartesian(position)) {
                    return position;
                }
            }
        }

        const ray = viewer.camera.getPickRay(windowPosition);
        if (ray && scene.globe?.pick) {
            const globePosition = scene.globe.pick(ray, scene);
            if (isValidCartesian(globePosition)) return globePosition;
        }

        const ellipsoidPosition = viewer.camera.pickEllipsoid(windowPosition, scene.globe.ellipsoid);
        return isValidCartesian(ellipsoidPosition) ? ellipsoidPosition : null;
    }

    function isValidCartesian(position: any) {
        return !!position
            && Number.isFinite(position.x)
            && Number.isFinite(position.y)
            && Number.isFinite(position.z);
    }

    function cleanupInteractions() {
        cancelPendingMove();
        if (typeof (interactionCanvas as any)?.__cancelCoordMoveRaf === 'function') {
            delete (interactionCanvas as any).__cancelCoordMoveRaf;
        }
        if (canvasMouseLeaveHandler && interactionCanvas) {
            interactionCanvas.removeEventListener('mouseleave', canvasMouseLeaveHandler);
            canvasMouseLeaveHandler = null;
        }
        interactionCanvas = null;

        if (handler) {
            handler.destroy();
            handler = null;
        }
    }

    return {
        coordinateParts,
        coordinateDisplay,
        setupInteractions,
        cleanupInteractions,
        cancelPendingMove,
    };
}
