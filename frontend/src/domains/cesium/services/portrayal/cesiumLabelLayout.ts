/** 相机事件驱动的三维标签预算与包围盒避让；不替代 Cesium EntityCluster。 */
import type * as Cesium from 'cesium';
import type { LabelSpec } from '@common/portrayal/types';
import { entityLabelAnchor } from './cesiumPortrayalGeometry';
import { cesiumCameraToGroundResolution } from '@common/utils/viewScale';

export interface CesiumLabelEntry { entity: Cesium.Entity; spec: LabelSpec; sourceShow?: Cesium.Property; text?: string; pill?: { width: number; height: number }; }
interface Box { left: number; top: number; right: number; bottom: number; }
type LayerEntry = CesiumLabelEntry[] | (() => CesiumLabelEntry[]);
/** 保守估计中文与西文字宽；固定字体加载后的视觉回归仍需实机确认。 */
function estimateText(text: string, spec: LabelSpec): { width: number; height: number } {
    const lines = text.split('\n');
    const glyphs = (line: string) => Array.from(line).reduce((sum, char) => sum + (char.charCodeAt(0) > 255 ? 1 : 0.6), 0);
    return { width: Math.max(...lines.map(glyphs), 1) * spec.fontSize + spec.padding * 2 + spec.haloWidth * 2,
        height: lines.length * spec.fontSize * 1.3 + spec.padding * 2 + spec.haloWidth * 2 };
}

/** 包围盒交叠判断；留出 3px 的文字间距。 */
function intersects(a: Box, b: Box): boolean {
    return a.left < b.right + 3 && a.right + 3 > b.left && a.top < b.bottom + 3 && a.bottom + 3 > b.top;
}

/** 创建一个场景级布局器，集合变化后由调用方替换候选；销毁时清除全部监听器。 */
export function createCesiumLabelLayout(C: typeof Cesium, viewer: Cesium.Viewer) {
    const layers = new Map<string, LayerEntry>();
    const dynamicLayers = new Set<string>();
    let layerRevision = 0;
    let orderedCache: { revision: number; entries: Array<CesiumLabelEntry & { ownerId: string }> } | null = null;
    /** 静态几何标签的世界锚点缓存：避免每帧相机变化重复求多边形质心/线中点。 */
    const anchorCache = new WeakMap<Cesium.Entity, { position?: Cesium.Cartesian3; lon?: number; lat?: number }>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    let active = true;
    let removeTick: (() => void) | undefined;

    function invalidateOrdered(): void {
        layerRevision += 1;
        orderedCache = null;
    }

    function clearAnchorCache(entries: LayerEntry | undefined): void {
        if (!entries || typeof entries === 'function') return;
        for (const { entity } of entries) anchorCache.delete(entity);
    }

    /** 仅几何/高程属性全为常量时允许跨帧缓存锚点；动态位置或动态高度保持实时求值。 */
    function isStaticAnchorEntity(entity: Cesium.Entity): boolean {
        // 显式 position 优先于几何（entityLabelAnchor 先读 position），动态 position 不得被缓存。
        if (entity.position) return entity.position.isConstant !== false;
        const polygon = entity.polygon;
        if (polygon?.hierarchy) {
            return [polygon.hierarchy, polygon.height, polygon.extrudedHeight, polygon.heightReference,
                polygon.extrudedHeightReference, polygon.perPositionHeight].every((property) => property?.isConstant !== false);
        }
        const rectangle = entity.rectangle;
        if (rectangle?.coordinates) {
            return [rectangle.coordinates, rectangle.height, rectangle.extrudedHeight, rectangle.heightReference,
                rectangle.extrudedHeightReference].every((property) => property?.isConstant !== false);
        }
        const polyline = entity.polyline;
        if (polyline?.positions) {
            return [polyline.positions, polyline.clampToGround].every((property) => property?.isConstant !== false);
        }
        return false;
    }

    function anchorFor(entity: Cesium.Entity, time: Cesium.JulianDate) {
        const cacheable = isStaticAnchorEntity(entity);
        if (cacheable) {
            const cached = anchorCache.get(entity);
            if (cached) return cached;
        }
        const position = entityLabelAnchor(C, entity, time);
        const cartographic = position ? C.Cartographic.fromCartesian(position) : undefined;
        const value = {
            position,
            lon: cartographic ? C.Math.toDegrees(cartographic.longitude) : undefined,
            lat: cartographic ? C.Math.toDegrees(cartographic.latitude) : undefined,
        };
        if (cacheable) anchorCache.set(entity, value);
        return value;
    }

    function orderedEntries(): Array<CesiumLabelEntry & { ownerId: string }> {
        const hasFunctionLayer = [...layers.values()].some((values) => typeof values === 'function');
        if (!hasFunctionLayer && orderedCache && orderedCache.revision === layerRevision) return orderedCache.entries;
        const entries = [...layers].flatMap(([ownerId, values]) =>
            (typeof values === 'function' ? values() : values).map((item) => ({ ...item, ownerId })))
            .sort((a, b) => b.spec.priority - a.spec.priority || a.entity.id.localeCompare(b.entity.id));
        if (!hasFunctionLayer) orderedCache = { revision: layerRevision, entries };
        return entries;
    }

    /** Cesium-owned time consumers must continue requesting frames only while a dynamic label owner exists. */
    function onClockTick(): void {
        if (!active || dynamicLayers.size === 0) return;
        schedule();
    }

    function syncClockListener(): void {
        if (!active || disposed || dynamicLayers.size === 0) {
            removeTick?.();
            removeTick = undefined;
            return;
        }
        if (!removeTick) removeTick = viewer.clock.onTick.addEventListener(onClockTick);
    }

    function containsDynamic(entries: LayerEntry): boolean {
        const values = typeof entries === 'function' ? entries() : entries;
        return values.some(({ entity, sourceShow }) => entity.position?.isConstant === false
            || entity.label?.text?.isConstant === false || sourceShow?.isConstant === false);
    }

    /** 按优先级/稳定ID布局可见标签，使用网格避免全量 O(n²) 碰撞扫描。 */
    function layout(): void {
        timer = undefined;
        if (disposed || !active || viewer.isDestroyed()) return;
        const time = viewer.clock.currentTime;
        const canvas = viewer.scene.canvas;
        const ellipsoid = viewer.scene.globe?.ellipsoid;
        if (!ellipsoid || !viewer.camera?.positionWC) return;
        const occluder = new C.EllipsoidalOccluder(ellipsoid, viewer.camera.positionWC);
        const frustum = viewer.camera.frustum as Cesium.PerspectiveFrustum;
        const resolution = cesiumCameraToGroundResolution({ height: Math.max(0, viewer.camera.positionCartographic.height),
            pitch: C.Math.toDegrees(viewer.camera.pitch), fovY: frustum.fovy, viewportHeight: canvas.clientHeight });
        const entries = orderedEntries();
        const viewRect = viewer.camera.computeViewRectangle?.(viewer.scene.globe?.ellipsoid);
        const viewBounds = viewRect ? {
            west: C.Math.toDegrees(viewRect.west), east: C.Math.toDegrees(viewRect.east),
            south: C.Math.toDegrees(viewRect.south), north: C.Math.toDegrees(viewRect.north),
        } : null;
        const inViewport = (lon?: number, lat?: number): boolean => {
            if (!viewBounds || lon === undefined || lat === undefined) return true;
            if (lat < viewBounds.south - 2 || lat > viewBounds.north + 2) return false;
            const padWest = viewBounds.west - 2; const padEast = viewBounds.east + 2;
            if (padWest <= padEast) return lon >= padWest && lon <= padEast;
            return lon >= padWest || lon <= padEast; // 跨日界线视图
        };
        const cells = new Map<string, Box[]>();
        const counts = new Map<string, number>();
        let changed = false;
        const showTrue = new C.ConstantProperty(true);
        const showFalse = new C.ConstantProperty(false);
        const cellKeys = (box: Box): string[] => {
            const keys: string[] = [];
            if (Math.ceil((box.right - box.left) / 64 + 2) * Math.ceil((box.bottom - box.top) / 64 + 2) > 4096) return [];
            for (let x = Math.floor(box.left / 64); x <= Math.floor(box.right / 64); x++)
                for (let y = Math.floor(box.top / 64); y <= Math.floor(box.bottom / 64); y++) keys.push(`${x}:${y}`);
            return keys;
        };
        viewer.entities?.suspendEvents?.();
        try {
            for (const { entity, spec, ownerId, sourceShow, text: pillText, pill } of entries) {
                // 圆角胶囊标牌由 Billboard 承载（无 label），其余仍是原生 LabelGraphics。
                const target = pill ? entity.billboard : entity.label;
                if (!target) continue;
                const count = counts.get(ownerId) || 0;
                // 先做零成本拒绝（关闭 / 宿主隐藏 / 名额已满 / 来源动态隐藏），避免大图层逐条做世界坐标与文字计算。
                let show = spec.enabled && entity.isShowing && count < spec.maxLabels && sourceShow?.getValue(time) !== false;
                if (show) {
                    const anchor = anchorFor(entity, time);
                    const position = anchor.position;
                    // 视口外锚点先按经纬度快速拒绝，避免大图层每次相机事件进入屏幕投影与文字宽度估算。
                    show = !!position && inViewport(anchor.lon, anchor.lat);
                    const pixel = show && position ? C.SceneTransforms.worldToWindowCoordinates(viewer.scene, position) : undefined;
                    const text = show ? (pill ? String(pillText || '') : String(entity.label!.text?.getValue(time) || '')) : '';
                    show = show && !!pixel && !!text;
                    if (show) {
                        const distance = C.Cartesian3.distance(position!, viewer.camera.positionWC);
                        if (distance < spec.nearDistance || distance > spec.farDistance) show = false;
                        if (Number.isFinite(resolution) && (resolution < spec.minResolution || resolution > spec.maxResolution)) show = false;
                        if (show && spec.depthTest && !occluder.isPointVisible(position!)) show = false;
                        if (show) {
                            const size = pill ? { width: pill.width, height: pill.height } : estimateText(text, spec);
                            const x = pixel!.x + spec.offsetX; const y = pixel!.y + spec.offsetY;
                            const box = { left: x - size.width / 2, top: y - size.height / 2, right: x + size.width / 2, bottom: y + size.height / 2 };
                            show = box.right >= 0 && box.left <= canvas.clientWidth && box.bottom >= 0 && box.top <= canvas.clientHeight;
                            const keys = show ? cellKeys(box) : [];
                            if (show && spec.declutter) show = !keys.some((key) => (cells.get(key) || []).some((prior) => intersects(box, prior)));
                            if (show) {
                                counts.set(ownerId, count + 1);
                                if (spec.declutter) for (const key of keys) { const bucket = cells.get(key) || []; bucket.push(box); cells.set(key, bucket); }
                            }
                        }
                    }
                }
                if (target.show?.getValue(time) !== show) { target.show = show ? showTrue : showFalse; changed = true; }
            }
        } finally {
            viewer.entities?.resumeEvents?.();
        }
        if (changed) viewer.scene.requestRender();
    }

    /** 相机高频变化合并为 80ms 一次；静态相机不新增帧循环。 */
    function schedule(): void {
        if (active && !disposed && timer === undefined) timer = setTimeout(layout, 80);
    }
    const removeCamera = viewer.camera.changed.addEventListener(schedule);
    const removeMoveEnd = viewer.camera.moveEnd.addEventListener(schedule);
    return {
        /** 替换所属图层候选并请求一次布局。 */
        setLayer(id: string, entries: LayerEntry): void {
            clearAnchorCache(layers.get(id));
            layers.set(id, entries);
            invalidateOrdered();
            if (containsDynamic(entries)) dynamicLayers.add(id);
            else dynamicLayers.delete(id);
            syncClockListener();
            schedule();
        },
        /** 移除 owner，避免持续持有已卸载 Entity。 */
        removeLayer(id: string): void {
            clearAnchorCache(layers.get(id));
            layers.delete(id);
            invalidateOrdered();
            dynamicLayers.delete(id);
            syncClockListener();
            schedule();
        },
        schedule,
        /** 暂停隐藏引擎的标签布局和动态 clock 订阅，保留候选以便恢复。 */
        setActive(value: boolean): void {
            if (active === value) return;
            active = value;
            if (!active && timer !== undefined) { clearTimeout(timer); timer = undefined; }
            syncClockListener();
            if (active) schedule();
        },
        /** 撤销定时器与相机事件。 */
        dispose(): void {
            disposed = true;
            if (timer !== undefined) clearTimeout(timer);
            timer = undefined;
            removeTick?.(); removeTick = undefined;
            dynamicLayers.clear(); layers.clear(); removeCamera(); removeMoveEnd();
        },
    };
}
