/**
 * 功能名称：Agent 3D 地图指令适配器（Cesium）
 * 日    期：2026/11/13
 *
 * 从 mapCommandAdapters 拆出：把 Agent 指令翻译成 Cesium 相机飞行 / 底图切换 /
 * GeoJSON 搜索结果导入，统一返回 MapCommandResult。
 */
import type Cesium from 'cesium';
import { createPresentationCommands } from './presentationCommands';
import type { Viewer } from 'cesium';
import { olZoomToCesiumHeight } from '@common/utils/viewScaleConverter';
import { getAgentBasemapPresetLabel } from '../agentMapPresets';
import { exportRasterLayerAsTif } from '@common/layer-tree/actions/rasterExportService';
import {
    buildExportGeoJsonCommandResult,
    DEFAULT_TRANSITION_DURATION_MS,
    getTransitionError,
    normalizeLayerIdArg,
    parseFiniteNumber,
    runCesiumCameraFlight,
    toMapCommandResult,
    validateBasemapArg,
    validateBbox,
    validateLngLat,
} from './shared';
import type { CesiumRuntime, GetRuntimeState, MapCommandResult, ValidatedBasemapArg } from './shared';

/** 相机飞行目标构造器（由各指令按当前运行时拼装 destination/orientation） */
type FlyTargetFactory = (runtime: CesiumRuntime) => {
    destination: import('cesium').Cartesian3 | import('cesium').Rectangle;
    orientation?: any;
};

/** Cesium 适配器宿主依赖 */
export interface CesiumMapCommandAdapterOptions {
    /** 获取三维 Viewer（可能尚未就绪或已销毁） */
    getViewer?: () => Viewer | null | undefined;
    /** 获取 Cesium 命名空间（token 初始化后可用） */
    getCesium?: () => typeof Cesium | null | undefined;
    /** 运行时状态快照读取器 */
    getRuntimeState?: GetRuntimeState;
    /** 底图切换 sink（返回 true 表示成功；false / undefined / {success:false} 均为失败） */
    setBasemap?: (validated: ValidatedBasemapArg) => any;
    /** GeoJSON 导入 sink（复用统一导入管线） */
    importGeoJson?: (payload: { resources: File[]; silent: boolean }) => any;
    /** 3D 图层显隐 sink（由 cesiumLayers store 注入，返回 LayerActionResult） */
    setLayerVisibility?: (layerId: string, visible: boolean) => any;
    /** 3D 图层透明度 sink（0~1，仅 supportsOpacity 类型生效） */
    setLayerOpacity?: (layerId: string, opacity: number) => any;
    /** 3D 图层定位 sink（相机飞行到图层） */
    zoomToLayer?: (layerId: string) => any;
    /** 3D 图层单独显示 sink（仅目标图层可见，由 cesiumLayers store 注入） */
    soloLayer?: (layerId: string) => any;
    /** 3D 图层无头 GeoJSON 导出 sink（由 cesiumLayers store 注入） */
    exportLayerGeoJson?: (layerId: string) => any;
    /** 3D GeoTIFF 源文件读取 sink（返回 { name, file } 或 null） */
    exportLayerTifSource?: (layerId: string) => any;
    /** 3D 图层删除 sink（不可撤销） */
    removeLayer?: (layerId: string) => any;
}

export function createCesiumMapCommandAdapter({
    getViewer,
    getCesium,
    getRuntimeState,
    setBasemap,
    importGeoJson,
    setLayerVisibility: setLayerVisibilitySink,
    setLayerOpacity: setLayerOpacitySink,
    zoomToLayer: zoomToLayerSink,
    soloLayer: soloLayerSink,
    exportLayerGeoJson: exportLayerGeoJsonSink,
    exportLayerTifSource: exportLayerTifSourceSink,
    removeLayer: removeLayerSink,
} = {} as CesiumMapCommandAdapterOptions) {
    const captureState = () => getRuntimeState?.() || null;

    function getRuntime(): CesiumRuntime | null {
        const viewer = getViewer?.();
        const Cesium = getCesium?.();
        if (!viewer || viewer.isDestroyed?.() || !viewer.camera || !Cesium) return null;
        return { viewer, Cesium };
    }

    async function flyTo(options: FlyTargetFactory, durationMs: number): Promise<{ completed: boolean; reason?: string }> {
        const runtime = getRuntime();
        if (!runtime) return { completed: false, reason: 'destroyed' };
        return runCesiumCameraFlight({
            viewer: runtime.viewer,
            duration: durationMs,
            start: ({ complete, cancel }) => runtime.viewer.camera.flyTo({
                ...options(runtime),
                duration: durationMs / 1000,
                complete,
                cancel,
            }),
        });
    }

    async function setViewCenter({
        lng: lngValue,
        lat: latValue,
        height: heightValue,
        zoom: zoomValue,
        duration = DEFAULT_TRANSITION_DURATION_MS,
    } = {} as {
        lng?: unknown;
        lat?: unknown;
        height?: unknown;
        zoom?: unknown;
        duration?: unknown;
    }): Promise<MapCommandResult> {
        const coordinate = validateLngLat(lngValue, latValue);
        if (!coordinate.ok) {
            return { success: false, code: 'INVALID_ARGUMENT', message: coordinate.error };
        }
        const runtime = getRuntime();
        if (!runtime) return { success: false, code: 'MAP_RUNTIME_NOT_READY', message: 'Cesium runtime is not ready' };

        let height: number | null = heightValue === undefined ? null : parseFiniteNumber(heightValue);
        if (heightValue !== undefined && (height === null || height <= 0 || height > 50_000_000)) {
            return { success: false, code: 'INVALID_ARGUMENT', message: 'height must be a finite number from 1 to 50000000 meters' };
        }
        if (height === null && zoomValue !== undefined) {
            const zoom = parseFiniteNumber(zoomValue);
            if (zoom === null || zoom < 0 || zoom > 22) {
                return { success: false, code: 'INVALID_ARGUMENT', message: 'zoom must be a finite number from 0 to 22' };
            }
            const frustum = runtime.viewer.camera.frustum;
            height = olZoomToCesiumHeight({
                zoom,
                mapSize: [runtime.viewer.canvas?.clientWidth, runtime.viewer.canvas?.clientHeight],
                centerLat: coordinate.lat,
                cesiumFovy: frustum && 'fovy' in frustum ? frustum.fovy : undefined,
                clamp: true,
            });
        }
        const currentHeight = parseFiniteNumber(runtime.viewer.camera.positionCartographic?.height);
        height ??= currentHeight !== null && currentHeight > 0 ? currentHeight : 1_000_000;

        const durationMs = Math.max(0, parseFiniteNumber(duration) ?? DEFAULT_TRANSITION_DURATION_MS);
        const transition = await flyTo(
            ({ Cesium }) => ({
                destination: Cesium.Cartesian3.fromDegrees(coordinate.lng, coordinate.lat, height),
                orientation: {
                    heading: runtime.viewer.camera.heading,
                    pitch: runtime.viewer.camera.pitch,
                    roll: runtime.viewer.camera.roll,
                },
            }),
            durationMs,
        );
        const resultingMapState = captureState();
        if (!transition.completed) {
            const failure = getTransitionError(transition.reason);
            return { success: false, ...failure, resultingMapState };
        }
        return {
            success: true,
            code: 'OK',
            message: `Moved the 3D camera center to (${coordinate.lng.toFixed(6)}, ${coordinate.lat.toFixed(6)}), height=${Math.round(height)}m`,
            center: { lng: coordinate.lng, lat: coordinate.lat },
            resultingMapState,
        };
    }

    async function zoomToExtent({ bbox: bboxValue, duration = DEFAULT_TRANSITION_DURATION_MS } = {} as {
        bbox?: unknown;
        duration?: unknown;
    }): Promise<MapCommandResult> {
        const normalized = validateBbox(bboxValue);
        if (normalized.error || !normalized.bbox) {
            return { success: false, code: 'INVALID_ARGUMENT', message: normalized.error ?? 'Invalid bbox' };
        }
        const runtime = getRuntime();
        if (!runtime) return { success: false, code: 'MAP_RUNTIME_NOT_READY', message: 'Cesium runtime is not ready' };
        const durationMs = Math.max(0, parseFiniteNumber(duration) ?? DEFAULT_TRANSITION_DURATION_MS);
        const transition = await flyTo(
            ({ Cesium }) => ({
                destination: Cesium.Rectangle.fromDegrees(...(normalized.bbox as [number, number, number, number])),
            }),
            durationMs,
        );
        const resultingMapState = captureState();
        if (!transition.completed) {
            const failure = getTransitionError(transition.reason);
            return { success: false, ...failure, resultingMapState };
        }
        return {
            success: true,
            code: 'OK',
            message: `Fit the 3D camera to [${normalized.bbox.map((value) => value.toFixed(4)).join(', ')}]`,
            resultingMapState,
        };
    }

    async function setCameraOrientation({
        heading: headingValue,
        pitch: pitchValue,
        roll: rollValue,
        duration = DEFAULT_TRANSITION_DURATION_MS,
    } = {} as {
        heading?: unknown;
        pitch?: unknown;
        roll?: unknown;
        duration?: unknown;
    }): Promise<MapCommandResult> {
        const runtime = getRuntime();
        if (!runtime) return { success: false, code: 'MAP_RUNTIME_NOT_READY', message: 'Cesium runtime is not ready' };
        if (headingValue === undefined && pitchValue === undefined && rollValue === undefined) {
            return { success: false, code: 'INVALID_ARGUMENT', message: 'At least one of heading, pitch, or roll is required' };
        }
        const headingDegrees = headingValue === undefined ? null : parseFiniteNumber(headingValue);
        const pitchDegrees = pitchValue === undefined ? null : parseFiniteNumber(pitchValue);
        const rollDegrees = rollValue === undefined ? null : parseFiniteNumber(rollValue);
        if (
            (headingValue !== undefined && headingDegrees === null)
            || (pitchValue !== undefined && pitchDegrees === null)
            || (rollValue !== undefined && rollDegrees === null)
            || (pitchDegrees !== null && (pitchDegrees < -90 || pitchDegrees > 90))
        ) {
            return { success: false, code: 'INVALID_ARGUMENT', message: 'Camera angles must be finite; pitch must be in [-90, 90] degrees' };
        }
        const heading = headingDegrees === null
            ? runtime.viewer.camera.heading
            : runtime.Cesium.Math.toRadians(headingDegrees);
        const pitch = pitchDegrees === null
            ? runtime.viewer.camera.pitch
            : runtime.Cesium.Math.toRadians(pitchDegrees);
        const roll = rollDegrees === null
            ? runtime.viewer.camera.roll
            : runtime.Cesium.Math.toRadians(rollDegrees);
        if (![heading, pitch, roll].every(Number.isFinite)) {
            return { success: false, code: 'INVALID_ARGUMENT', message: 'Camera angles must be finite; pitch must be in [-90, 90] degrees' };
        }
        const durationMs = Math.max(0, parseFiniteNumber(duration) ?? DEFAULT_TRANSITION_DURATION_MS);
        const transition = await flyTo(
            () => ({
                destination: runtime.viewer.camera.position.clone?.() || runtime.viewer.camera.position,
                orientation: { heading, pitch, roll },
            }),
            durationMs,
        );
        const resultingMapState = captureState();
        if (!transition.completed) {
            const failure = getTransitionError(transition.reason);
            return { success: false, ...failure, resultingMapState };
        }
        return {
            success: true,
            code: 'OK',
            message: 'Updated the Cesium camera orientation',
            resultingMapState,
        };
    }

    async function switchBasemap({ presetId, url, intent } = {} as { presetId?: unknown; url?: unknown; intent?: unknown }): Promise<MapCommandResult> {
        const validated = validateBasemapArg({
            presetId: presetId as string | undefined,
            url: url as string | undefined,
            intent: intent as string | undefined,
        });
        if (validated.error) return { success: false, code: 'INVALID_BASEMAP_PRESET', message: validated.error };
        if (typeof setBasemap !== 'function') {
            return { success: false, code: 'MAP_RUNTIME_NOT_READY', message: 'Cesium basemap switching is not ready' };
        }
        let switched: any;
        try {
            switched = await setBasemap(validated);
        } catch {
            switched = false;
        }
        const resultingMapState = captureState();
        const isCustomUrl = Boolean(validated.url);
        // fail-closed：sink 的实际返回语义并不统一——setBasemapById 返回 boolean，
        // handleCustomBasemapSubmit 在验证/应用失败路径返回 undefined（WMS 不可达、
        // XYZ URL 非法），还可能透传 { success: false } 结构化结果。
        // 只有明确为 true / { success: true } 才算切换成功，undefined 绝不能当成功上报。
        const switchSucceeded = switched === true
            || (switched && typeof switched === 'object' && switched.success === true);
        if (!switchSucceeded) {
            return {
                success: false,
                code: 'BASEMAP_SWITCH_FAILED',
                message: `Cesium failed to switch basemap: ${isCustomUrl ? validated.url : validated.presetId}`,
                resultingMapState,
            };
        }
        return {
            success: true,
            code: 'OK',
            message: isCustomUrl
                ? `Switched to custom XYZ basemap: ${validated.url}`
                : `Switched to preset basemap: ${getAgentBasemapPresetLabel(validated.presetId) || validated.presetId}`,
            layerId: isCustomUrl ? 'custom' : validated.presetId,
            url: isCustomUrl ? validated.url : undefined,
            layerIndex: resultingMapState?.basemap?.index ?? null,
            resultingMapState,
        };
    }

    /**
     * 把搜索结果落到 3D 图层树（TOC「三维数据」分组），不移动相机。
     *
     * 走的是既有 GeoJSON 导入通道（与面板上传同一条管线），因此符号化沿用导入默认样式；
     * `silent: true` 让这次导入不挂遮罩、不弹提示——搜索是高频轻操作，
     * 不该被一个导入进度浮层打断。
     */
    async function addSearchResultLayer({ name, lng, lat, address } = {} as {
        name?: unknown;
        lng?: unknown;
        lat?: unknown;
        address?: unknown;
    }): Promise<MapCommandResult> {
        const coordinate = validateLngLat(lng, lat);
        if (coordinate.error || coordinate.lng === null || coordinate.lat === null) {
            return { success: false, code: 'INVALID_ARGUMENT', message: coordinate.error ?? 'Invalid coordinate' };
        }
        if (typeof importGeoJson !== 'function') {
            return {
                success: false,
                code: 'MAP_RUNTIME_NOT_READY',
                message: 'Cesium data import sink is not ready',
            };
        }
        if (typeof File !== 'function') {
            return {
                success: false,
                code: 'SEARCH_LAYER_FAILED',
                message: 'File API is unavailable in this environment',
            };
        }

        const layerName = String(name || '').trim() || `搜索结果_${coordinate.lng.toFixed(5)}_${coordinate.lat.toFixed(5)}`;
        const featureCollection = {
            type: 'FeatureCollection',
            features: [
                {
                    type: 'Feature',
                    geometry: { type: 'Point', coordinates: [coordinate.lng, coordinate.lat] },
                    properties: {
                        name: layerName,
                        ...(address ? { address: String(address) } : {}),
                    },
                },
            ],
        };

        try {
            const file = new File(
                [JSON.stringify(featureCollection)],
                `${layerName}.geojson`,
                { type: 'application/geo+json' },
            );
            // importGeoJson 返回本次新增的导入记录（null = 没加载出任何数据），
            // 不能只看「调用是否抛错」——loader 内部会吞异常，那样会把失败报成成功
            const record = await importGeoJson({ resources: [file], silent: true });
            if (!record) {
                return {
                    success: false,
                    code: 'SEARCH_LAYER_FAILED',
                    message: 'Cesium data import produced no layer (the GeoJSON payload was rejected or empty)',
                    resultingMapState: captureState(),
                };
            }
            return {
                success: true,
                code: 'OK',
                // TOC 名称取自文件名（含 .geojson 后缀），回传实际建档名而不是本地拼的名字
                message: `Added search result layer: ${record.name || layerName}`,
                layerId: record.id || null,
                layerName: record.name || layerName,
                resultingMapState: captureState(),
            };
        } catch (error) {
            return {
                success: false,
                code: 'SEARCH_LAYER_FAILED',
                message: `Failed to add search result layer: ${(error as { message?: string })?.message || 'unknown error'}`,
                resultingMapState: captureState(),
            };
        }
    }

    /**
     * 设置 3D 图层可见性。
     * @param layerId 裸图层 id（调用方已剥离 `cesium:` 前缀）
     * @param visible 目标可见性
     */
    async function setLayerVisibility({ layerId, visible } = {} as {
        layerId?: unknown;
        visible?: unknown;
    }): Promise<MapCommandResult> {
        const id = normalizeLayerIdArg(layerId).replace(/^cesium:/, '');
        if (!id) {
            return { success: false, code: 'INVALID_ARGUMENT', message: 'layerId is required' };
        }
        if (typeof visible !== 'boolean') {
            return { success: false, code: 'INVALID_ARGUMENT', message: 'visible must be a boolean' };
        }
        if (typeof setLayerVisibilitySink !== 'function') {
            return { success: false, code: 'MAP_RUNTIME_NOT_READY', message: '3D layer controls are not ready' };
        }
        const raw = await setLayerVisibilitySink(id, visible);
        return toMapCommandResult(raw, { layerId: id, visible });
    }

    /**
     * 设置 3D 图层透明度。
     * @param layerId 裸图层 id
     * @param opacity 0~1
     */
    async function setLayerOpacity({ layerId, opacity } = {} as {
        layerId?: unknown;
        opacity?: unknown;
    }): Promise<MapCommandResult> {
        const id = normalizeLayerIdArg(layerId).replace(/^cesium:/, '');
        if (!id) {
            return { success: false, code: 'INVALID_ARGUMENT', message: 'layerId is required' };
        }
        const value = Number(opacity);
        if (!Number.isFinite(value) || value < 0 || value > 1) {
            return { success: false, code: 'INVALID_ARGUMENT', message: 'opacity must be a number within [0, 1]' };
        }
        if (typeof setLayerOpacitySink !== 'function') {
            return { success: false, code: 'MAP_RUNTIME_NOT_READY', message: '3D layer controls are not ready' };
        }
        const raw = await setLayerOpacitySink(id, value);
        return toMapCommandResult(raw, { layerId: id, opacity: value });
    }

    /**
     * 相机飞行到指定 3D 图层。
     */
    async function zoomToLayer({ layerId } = {} as { layerId?: unknown }): Promise<MapCommandResult> {
        const id = normalizeLayerIdArg(layerId).replace(/^cesium:/, '');
        if (!id) {
            return { success: false, code: 'INVALID_ARGUMENT', message: 'layerId is required' };
        }
        if (typeof zoomToLayerSink !== 'function') {
            return { success: false, code: 'MAP_RUNTIME_NOT_READY', message: '3D layer controls are not ready' };
        }
        const raw = await zoomToLayerSink(id);
        const result = toMapCommandResult(raw, { layerId: id });
        if (result.success) {
            result.resultingMapState = captureState();
        }
        return result;
    }

    /**
     * 单独显示指定 3D 图层（其余图层隐藏）。
     * @param params.layerId 目标图层 id，允许带 cesium: 前缀
     * @returns MapCommandResult，带回规范化后的 layerId 与状态快照
     * @remarks 复用 cesiumLayers.solo 的元数据广播语义，不新增引擎侧 solo 状态。
     */
    async function soloLayer({ layerId } = {} as { layerId?: unknown }): Promise<MapCommandResult> {
        const id = normalizeLayerIdArg(layerId).replace(/^cesium:/, '');
        if (!id) {
            return { success: false, code: 'INVALID_ARGUMENT', message: 'layerId is required' };
        }
        if (typeof soloLayerSink !== 'function') {
            return { success: false, code: 'MAP_RUNTIME_NOT_READY', message: '3D layer controls are not ready' };
        }
        const raw = await soloLayerSink(id);
        // 3D store 的 solo() 返回 boolean，而 toMapCommandResult 只识别结构化结果；
        // 这里统一归一，避免成功操作被误报为 LAYER_ACTION_NO_RESULT。
        const structured = typeof raw === 'boolean'
            ? { success: raw, code: raw ? 'OK' : 'LAYER_ACTION_FAILED' }
            : raw;
        const result = toMapCommandResult(structured, { layerId: id });
        if (result.success) {
            result.resultingMapState = captureState();
        }
        return result;
    }

    /**
     * 导出 3D 矢量图层要素为 GeoJSON（非矢量图层返回 UNSUPPORTED_LAYER_TYPE）。
     */
    async function exportLayerGeoJson({
        layerId,
        limit = 500,
        mode = 'download',
    } = {} as {
        layerId?: unknown;
        limit?: unknown;
        mode?: unknown;
    }): Promise<MapCommandResult> {
        const id = normalizeLayerIdArg(layerId).replace(/^cesium:/, '');
        if (!id) {
            return { success: false, code: 'INVALID_ARGUMENT', message: 'layerId is required' };
        }
        if (typeof exportLayerGeoJsonSink !== 'function') {
            return { success: false, code: 'MAP_RUNTIME_NOT_READY', message: '3D layer export is not ready' };
        }
        const raw = await exportLayerGeoJsonSink(id);
        if (!raw?.ok) {
            if (raw?.reason === 'unsupported-type') {
                return {
                    success: false,
                    code: 'UNSUPPORTED_LAYER_TYPE',
                    layerId: id,
                    message: `3D 图层类型 "${raw.type || 'unknown'}" 不支持无头 GeoJSON 导出（仅矢量/绘制图层支持）`,
                };
            }
            if (raw?.reason === 'no-adapter') {
                return { success: false, code: 'MAP_RUNTIME_NOT_READY', message: '3D layer adapter is not ready' };
            }
            return {
                success: false,
                code: raw?.reason === 'not-found' ? 'LAYER_NOT_FOUND' : 'LAYER_EXPORT_EMPTY',
                layerId: id,
                message: `3D layer "${id}" has no exportable vector features or does not exist`,
            };
        }
        return buildExportGeoJsonCommandResult({
            id,
            text: String(raw.text || ''),
            layerName: String(raw.name || id),
            limit,
            mode,
        });
    }

    async function exportLayerTif({ layerId } = {} as { layerId?: unknown }): Promise<MapCommandResult> {
        const id = normalizeLayerIdArg(layerId).replace(/^cesium:/, '');
        if (!id) return { success: false, code: 'INVALID_ARGUMENT', message: 'layerId is required' };
        if (typeof exportLayerTifSourceSink !== 'function') {
            return { success: false, code: 'MAP_RUNTIME_NOT_READY', message: '3D raster export is not ready' };
        }
        const src = await exportLayerTifSourceSink(id);
        if (!src || src.kind !== 'file' || !(src.file instanceof Blob)) {
            return { success: false, code: 'RASTER_SOURCE_NOT_FOUND', message: `3D 图层 "${id}" 不是可导出的 GeoTIFF 栅格或缺少原始文件`, layerId: id };
        }
        const res = await exportRasterLayerAsTif({ name: src.name || id, file: src.file });
        return {
            success: res.ok,
            code: res.ok ? 'OK' : (res.reason || 'EXPORT_FAILED'),
            downloaded: res.ok,
            filename: res.filename,
            sizeBytes: res.sizeBytes,
            layerId: id,
            message: res.message || (res.ok ? `已导出 ${res.filename}` : 'GeoTIFF 导出失败'),
        };
    }

    /**
     * 删除 3D 图层（不可撤销）。
     */
    async function removeLayer({ layerId } = {} as { layerId?: unknown }): Promise<MapCommandResult> {
        const id = normalizeLayerIdArg(layerId).replace(/^cesium:/, '');
        if (!id) {
            return { success: false, code: 'INVALID_ARGUMENT', message: 'layerId is required' };
        }
        if (typeof removeLayerSink !== 'function') {
            return { success: false, code: 'MAP_RUNTIME_NOT_READY', message: '3D layer controls are not ready' };
        }
        const raw = await removeLayerSink(id);
        const result = toMapCommandResult(raw, { layerId: id });
        if (result.success) {
            result.resultingMapState = captureState();
        }
        return result;
    }

    return {
        captureState,
        ...createPresentationCommands('cesium'),
        setViewCenter,
        setCameraOrientation,
        zoomToExtent,
        switchBasemap,
        addSearchResultLayer,
        setLayerVisibility,
        setLayerOpacity,
        zoomToLayer,
        soloLayer,
        exportLayerGeoJson,
        exportLayerTif,
        removeLayer,
    };
}
