import { computed, ref } from 'vue';
import { translate as t } from '@common/app/useLocale';

export interface CesiumCoordinateParts {
    lng: string;
    lat: string;
    height: string;
}

export function useCesiumInteractions({
    getViewer,
    getCesium,
    onCoordinatePick,
}: {
    getViewer: () => any;
    getCesium: () => any;
    onCoordinatePick?: (coord: { lng: number; lat: number; height: number }) => void;
}) {
    let handler: any = null;
    let interactionCanvas: any = null;
    let canvasMouseLeaveHandler: any = null;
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

    function setupInteractions() {
        const viewer = getViewer?.();
        const Cesium = getCesium?.();
        if (!viewer || !Cesium) return;

        cleanupInteractions();
        interactionCanvas = viewer.scene.canvas;
        handler = new Cesium.ScreenSpaceEventHandler(interactionCanvas);
        let moveRafId: number | null = null;
        let pendingMovePos: any = null;
        const cancelPendingMove = () => {
            if (moveRafId !== null) {
                cancelAnimationFrame(moveRafId);
                moveRafId = null;
            }
            pendingMovePos = null;
        };

        canvasMouseLeaveHandler = () => {
            cancelPendingMove();
            coordinateParts.value = null;
        };
        (interactionCanvas as any).__cancelCoordMoveRaf = cancelPendingMove;
        interactionCanvas.addEventListener('mouseleave', canvasMouseLeaveHandler);

        handler.setInputAction((movement: any) => {
            pendingMovePos = movement.endPosition ? { x: movement.endPosition.x, y: movement.endPosition.y } : null;
            if (moveRafId !== null) return;
            moveRafId = requestAnimationFrame(() => {
                moveRafId = null;
                if (!pendingMovePos) return;
                const pos = pendingMovePos;
                pendingMovePos = null;
                updateCoordinateDisplay(pos, viewer, Cesium);
            });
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

    function pickCartesian(windowPosition: any, viewer: any, Cesium: any) {
        if (!windowPosition) return null;

        const scene = viewer.scene;
        const pickPosition = pickSceneDepthPosition(windowPosition, scene, Cesium);
        if (pickPosition) return pickPosition;

        const ray = viewer.camera.getPickRay(windowPosition);
        if (ray) {
            const globePosition = scene.globe.pick(ray, scene);
            if (isValidCartesian(globePosition)) return globePosition;
        }

        const ellipsoidPosition = viewer.camera.pickEllipsoid(windowPosition, scene.globe.ellipsoid);
        return isValidCartesian(ellipsoidPosition) ? ellipsoidPosition : null;
    }

    function readEntityFlag(properties: any, key: string): boolean {
        if (!properties) return false;
        const prop = properties[key];
        if (typeof prop === 'boolean') return prop;
        if (typeof prop?.getValue === 'function') return Boolean(prop.getValue());
        return false;
    }

    function isNonInteractivePick(picked: any): boolean {
        const entity = picked?.id;
        if (!entity) return false;
        if (entity.name === '__extent_picker_overlay__') return true;
        return readEntityFlag(entity.properties, 'nonInteractive')
            || readEntityFlag(entity.properties, 'isSystemOverlay');
    }

    function pickSceneDepthPosition(windowPosition: any, scene: any, Cesium: any) {
        if (!scene.pickPositionSupported || typeof scene.pickPosition !== 'function') {
            return null;
        }

        const pickedObject = typeof scene.pick === 'function' ? scene.pick(windowPosition) : null;
        if (!Cesium.defined(pickedObject)) return null;

        if (isNonInteractivePick(pickedObject)) {
            if (typeof scene.drillPick !== 'function') return null;
            const drilled = scene.drillPick(windowPosition, 8);
            const realHit = Array.isArray(drilled)
                ? drilled.find((item: any) => Cesium.defined(item) && !isNonInteractivePick(item))
                : null;
            if (!realHit) return null;
        }

        const position = scene.pickPosition(windowPosition);
        return isValidCartesian(position) ? position : null;
    }

    function isValidCartesian(position: any) {
        return !!position
            && Number.isFinite(position.x)
            && Number.isFinite(position.y)
            && Number.isFinite(position.z);
    }

    function cleanupInteractions() {
        if (typeof (interactionCanvas as any)?.__cancelCoordMoveRaf === 'function') {
            (interactionCanvas as any).__cancelCoordMoveRaf();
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
    };
}
