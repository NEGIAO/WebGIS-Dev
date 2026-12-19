/**
 * Blender 风格（Numpad `.`）Cesium 相机取景工具
 *
 * 职责：
 * - 计算目标（BoundingSphere / DataSource / Entity[] / Rectangle）的紧凑三维包围球，
 *   自动剔除 `:portrayal:` 派生标注/描边部件，避免屏幕偏移或回调占位污染边界；
 * - 依据当前相机 FOV 与视口宽高比精确反推距离，使目标始终占视口短边约 62%–68%，
 *   解决 `viewer.flyTo` 在建筑白模、点要素、大范围矢量下「过远 / 过近 / 视角生硬」的问题；
 * - 默认保留用户当前方位角（heading），并按三维/二维及尺度档位智能选取舒适俯仰角（pitch）。
 */

export interface FrameTargetOptions {
    /** 飞行动画时长（秒），默认 1.1 */
    duration?: number;
    /** 视口留白倍率（>1 留白更大；1.28 约占视口短边 ~65%），默认 1.28 */
    fillFactor?: number;
    /** 最小有效半径（米），防止单点/极小要素拉得过近贴脸 */
    minRadius?: number;
    /** 显式提示目标是否为立体体块（3D Tiles / GLTF / 拉伸建筑），影响默认俯仰角 */
    is3D?: boolean;
    /** 显式提示目标是否为扁平影像/瓦片矩形 */
    isFlat?: boolean;
    /** 可选强制方位角（弧度），不传则保留当前相机 heading */
    heading?: number;
    /** 可选强制俯仰角（弧度），不传则按维度与尺度智能选择 */
    pitch?: number;
}

/** 校验 Cartesian3 坐标是否有限且非地心原点占位。 */
function isValidCartesian(point: any): boolean {
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(point.z)) {
        return false;
    }
    return Math.abs(point.x) + Math.abs(point.y) + Math.abs(point.z) > 1;
}

/** 判断是否为 portrayal 派生部件（胶囊/外框/衬线），取景时不纳入几何包围盒。 */
function isDerivedPortrayalEntity(entity: any): boolean {
    const id = typeof entity?.id === 'string' ? entity.id : '';
    return id.includes(':portrayal:');
}

/** 安全读取 Cesium Property 当前值。 */
function readProp(prop: any, time: any): any {
    if (prop === undefined || prop === null) return undefined;
    if (typeof prop.getValue === 'function') {
        try {
            return prop.getValue(time);
        } catch {
            return undefined;
        }
    }
    return prop;
}

/** 将某点沿当地椭球面法向抬高指定米数，用于包含建筑拉伸高度。 */
function liftPointAlongNormal(Cesium: any, point: any, heightMeters: number): any | null {
    if (!isValidCartesian(point) || !Number.isFinite(heightMeters) || Math.abs(heightMeters) < 0.1) return null;
    try {
        const carto = Cesium.Cartographic.fromCartesian(point);
        if (!carto || !Number.isFinite(carto.longitude) || !Number.isFinite(carto.latitude)) return null;
        return Cesium.Cartesian3.fromRadians(carto.longitude, carto.latitude, (carto.height || 0) + heightMeters);
    } catch {
        return null;
    }
}

/** 单实体采样结果：是否含立体几何、是否有可量测的平面几何（面/线/点注记）。 */
interface EntitySampleResult {
    has3D: boolean;
    hasGeometry: boolean;
}

/** 从单个 Entity 收集真实几何采样点（同时识别是否存在 3D 拉伸/模型）。 */
function collectEntityPoints(
    Cesium: any,
    entity: any,
    time: any,
    outPoints: any[],
): EntitySampleResult {
    if (!entity || isDerivedPortrayalEntity(entity)) return { has3D: false, hasGeometry: false };
    let has3D = false;
    let hasGeometry = false;

    const polygon = entity.polygon;
    if (polygon) {
        hasGeometry = true;
        const hierarchy = readProp(polygon.hierarchy, time);
        const positions = Array.isArray(hierarchy?.positions) ? hierarchy.positions : Array.isArray(hierarchy) ? hierarchy : [];
        const rawBaseH = Number(readProp(polygon.height, time));
        const rawExtH = Number(readProp(polygon.extrudedHeight, time));
        const baseH = Number.isFinite(rawBaseH) ? rawBaseH : 0;
        // Cesium 语义：height 与 extrudedHeight 是体块的上下两个绝对高度，extrudedHeight 可小于 height
        //（向下挤出）；拉伸高度必须取二者之差的绝对值并按 min/max 采样，不能假设 extrudedHeight 在上方。
        const hasExtrusion = Number.isFinite(rawExtH) && Math.abs(rawExtH - baseH) > 0.5;
        if (hasExtrusion) has3D = true;
        const lowH = hasExtrusion ? Math.min(baseH, rawExtH) : baseH;
        const highH = hasExtrusion ? Math.max(baseH, rawExtH) : baseH;

        // 顶点较多时按步长抽样，保持大建筑群首帧响应流畅且不失外包络精度
        const step = positions.length > 64 ? Math.ceil(positions.length / 48) : 1;
        for (let i = 0; i < positions.length; i += step) {
            const p = positions[i];
            if (!isValidCartesian(p)) continue;
            outPoints.push(lowH !== 0 ? liftPointAlongNormal(Cesium, p, lowH) || p : p);
            if (highH !== lowH) {
                const top = liftPointAlongNormal(Cesium, p, highH);
                if (top) outPoints.push(top);
            }
        }
    }

    const polyline = entity.polyline;
    if (polyline) {
        hasGeometry = true;
        const positions = readProp(polyline.positions, time);
        if (Array.isArray(positions)) {
            const step = positions.length > 96 ? Math.ceil(positions.length / 64) : 1;
            for (let i = 0; i < positions.length; i += step) {
                const p = positions[i];
                if (isValidCartesian(p)) outPoints.push(p);
            }
        }
    }

    const rectangle = entity.rectangle;
    if (rectangle) {
        hasGeometry = true;
        const rect = readProp(rectangle.coordinates, time);
        if (rect && Number.isFinite(rect.west) && Number.isFinite(rect.east) && Number.isFinite(rect.south) && Number.isFinite(rect.north)) {
            const extrudedH = Number(readProp(rectangle.extrudedHeight, time));
            const hasExt = Number.isFinite(extrudedH) && extrudedH > 0.5;
            if (hasExt) has3D = true;
            const corners = [
                [rect.west, rect.south],
                [rect.east, rect.south],
                [rect.east, rect.north],
                [rect.west, rect.north],
            ];
            for (const [lon, lat] of corners) {
                outPoints.push(Cesium.Cartesian3.fromRadians(lon, lat, 0));
                if (hasExt) outPoints.push(Cesium.Cartesian3.fromRadians(lon, lat, extrudedH));
            }
        }
    }

    if (entity.point || entity.billboard || entity.label) {
        // 点要素 / 注记只有锚点坐标，锚点即其真实位置
        hasGeometry = true;
    }

    if (entity.model) {
        // 模型实体的真实尺寸要等异步加载后才可量测；这里只记录锚点并标记立体，
        // 由 frameEntities 识别「纯模型实体」并交回 viewer.flyTo 使用模型包围球。
        has3D = true;
    }

    const pos = readProp(entity.position, time);
    if (isValidCartesian(pos)) {
        outPoints.push(pos);
    }

    return { has3D, hasGeometry };
}

/** 计算给定实体集合的紧凑包围球与是否含 3D 几何的判断。 */
export function computeEntitiesBoundingSphere(
    Cesium: any,
    viewer: any,
    entities: any[],
): { sphere: any; has3D: boolean; hasGeometry: boolean } | null {
    if (!Cesium || !Array.isArray(entities) || entities.length === 0) return null;
    const time = viewer?.clock?.currentTime ?? Cesium.JulianDate.now();
    const points: any[] = [];
    let has3D = false;
    let hasGeometry = false;

    for (const entity of entities) {
        const sample = collectEntityPoints(Cesium, entity, time, points);
        if (sample.has3D) has3D = true;
        if (sample.hasGeometry) hasGeometry = true;
    }

    if (points.length === 0) return null;
    const sphere = Cesium.BoundingSphere.fromPoints(points);
    if (!sphere || !isValidCartesian(sphere.center) || !Number.isFinite(sphere.radius)) return null;
    return { sphere, has3D, hasGeometry };
}

/**
 * 依据相机当前视场角（FOV）、视口宽高比与留白系数计算 Blender `.` 风格最佳视距。
 */
export function computeBlenderFrameRange(
    viewer: any,
    Cesium: any,
    radius: number,
    options: Pick<FrameTargetOptions, 'fillFactor' | 'minRadius'> = {},
): number {
    const frustum = viewer?.camera?.frustum;
    const fovY = Number.isFinite(frustum?.fovy) && frustum.fovy > 0
        ? Number(frustum.fovy)
        : Cesium.Math.toRadians(60);
    const canvas = viewer?.scene?.canvas;
    const aspect = canvas && canvas.clientHeight > 0
        ? Math.max(0.4, Math.min(4, canvas.clientWidth / canvas.clientHeight))
        : (Number.isFinite(frustum?.aspectRatio) && frustum.aspectRatio > 0 ? Number(frustum.aspectRatio) : 16 / 9);

    const halfFovY = fovY * 0.5;
    const halfFovX = Math.atan(Math.tan(halfFovY) * aspect);
    const limitingHalfFov = Math.max(0.12, Math.min(halfFovX, halfFovY));

    const minRadius = options.minRadius ?? 30;
    const safeRadius = Number.isFinite(radius) && radius > 0 ? radius : 0;
    const effectiveRadius = Math.max(safeRadius, minRadius);
    const fillFactor = options.fillFactor ?? 1.28;

    const rawRange = (effectiveRadius / Math.sin(limitingHalfFov)) * fillFactor;
    const minRange = Math.max(effectiveRadius * 1.15, 28);
    const maxRange = 22_000_000;
    return Math.min(maxRange, Math.max(minRange, rawRange));
}

/**
 * 解析舒适的俯仰角（pitch）与方位角（heading）：
 * - 优先保留用户当前的方位角（heading），避免每次缩放都被强行拧回正北；
 * - 三维体块（3D Tiles / 模型 / 拉伸建筑）：保留 [-72°, -18°] 舒适斜视范围，越界则平滑回落 -38°；
 * - 二维矢量/影像：大尺度（半径 ≥ 80km）用近正射 -82° 防止地平线切掉远端，中小尺度保留 [-82°, -25°] 或回落 -52°。
 */
function resolveHeadingPitch(
    viewer: any,
    Cesium: any,
    radius: number,
    options: FrameTargetOptions,
): { heading: number; pitch: number } {
    const cam = viewer?.camera;
    const currentHeading = Number.isFinite(cam?.heading) ? Number(cam.heading) : 0;
    const currentPitch = Number.isFinite(cam?.pitch) ? Number(cam.pitch) : Cesium.Math.toRadians(-45);

    const heading = options.heading !== undefined && Number.isFinite(options.heading)
        ? options.heading
        : currentHeading;

    if (options.pitch !== undefined && Number.isFinite(options.pitch)) {
        return { heading, pitch: options.pitch };
    }

    const deg = (d: number) => Cesium.Math.toRadians(d);

    if (options.is3D) {
        const pitch = (currentPitch <= deg(-18) && currentPitch >= deg(-72))
            ? currentPitch
            : deg(-38);
        return { heading, pitch };
    }

    if (radius >= 80_000) {
        return { heading, pitch: deg(-82) };
    }

    if (options.isFlat) {
        const pitch = (currentPitch <= deg(-45) && currentPitch >= deg(-88))
            ? currentPitch
            : deg(-78);
        return { heading, pitch };
    }

    const pitch = (currentPitch <= deg(-25) && currentPitch >= deg(-80))
        ? currentPitch
        : deg(-52);
    return { heading, pitch };
}

/**
 * 执行 Blender `.` 风格包围球聚焦。
 * @returns 是否成功触发飞行
 */
export function frameBoundingSphere(
    viewer: any,
    Cesium: any,
    sphere: any,
    options: FrameTargetOptions = {},
): boolean {
    if (!viewer?.camera || !Cesium || !sphere || !isValidCartesian(sphere.center)) return false;

    const radius = Number.isFinite(sphere.radius) && sphere.radius > 0 ? Number(sphere.radius) : 0;
    const range = computeBlenderFrameRange(viewer, Cesium, radius, options);
    const { heading, pitch } = resolveHeadingPitch(viewer, Cesium, radius, options);

    viewer.camera.flyToBoundingSphere(sphere, {
        duration: options.duration ?? 1.1,
        offset: new Cesium.HeadingPitchRange(heading, pitch, range),
    });
    return true;
}

/** 对矩形地理范围（GeoTIFF / WMS / WMTS / ArcGIS）执行 Blender `.` 风格聚焦。 */
export function frameRectangle(
    viewer: any,
    Cesium: any,
    rectangle: any,
    options: FrameTargetOptions = {},
): boolean {
    if (!viewer?.camera || !Cesium || !rectangle) return false;
    try {
        const sphere = Cesium.BoundingSphere.fromRectangle3D(rectangle);
        if (
            frameBoundingSphere(viewer, Cesium, sphere, {
                isFlat: true,
                fillFactor: 1.18,
                minRadius: 50,
                ...options,
            })
        ) {
            return true;
        }
    } catch {
        /* 退化矩形（如全球范围）→ 走下方矩形正俯视适配 */
    }
    // 全球范围（[-180,-90,180,90] 或 Web 墨卡托世界范围）的包围球球心落在地心（|center|≈0），
    // 被 frameBoundingSphere 的占位守卫拒绝；此时退回 Cesium 原生矩形适配，不能再静默无效。
    viewer.camera.flyTo({ destination: rectangle, duration: options.duration ?? 1.2 });
    return true;
}

/** 对 Entity 列表（DataSource / 单要素）执行 Blender `.` 风格聚焦。 */
export function frameEntities(
    viewer: any,
    Cesium: any,
    entities: any[],
    options: FrameTargetOptions = {},
): boolean {
    const computed = computeEntitiesBoundingSphere(Cesium, viewer, entities);
    if (!computed) return false;
    // 只有模型实体（无面/线/点注记几何）时，锚点包围球不代表模型真实尺寸：
    // 返回 false 让调用方回退 viewer.flyTo(entity)，使用 Cesium 加载后的模型包围球。
    if (!computed.hasGeometry) return false;
    const is3D = options.is3D ?? computed.has3D;
    return frameBoundingSphere(viewer, Cesium, computed.sphere, {
        ...options,
        is3D,
        minRadius: options.minRadius ?? (is3D ? 28 : 45),
    });
}
