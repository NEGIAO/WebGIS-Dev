/**
 * 功能名称：Cesium 三维场景对外门面与交互 Composable
 * 说    明：封装视角状态读取与静止等待（集成 useTimerRegistry）、底图预设切换、
 *           行政区边界定位、逆地理编码选点标注、统一数据导入与拖拽投放及相机快捷操作。
 */
import { nextTick, ref, type Ref } from 'vue';
import { isViewerAlive } from '../../utils/viewerGuard';
import {
    createRandomTemplatePresentation,
    createStyleDocument,
    findPresentationTarget,
    forgePointSymbol,
    resolvePresentation,
    updatePresentation,
} from '@common/portrayal';
import { getUrlLayerNumberByBasemapId } from '@common/basemap/basemapOptions';
import { TOC_LAYER_DRAG_MIME } from '@common/layer-tree/protocol';
import { clearTocLayerDragPayload, getTocLayerDragPayload } from '@common/layer-tree/dragPayload';
import { DISTRICT_BOUNDARY_BASE_URL } from '@/config/publicRuntime';
import { districtLevelOf, fetchDistrictGeoJson } from '@common/district/fiveLevelDistrictClient';
import { DEFAULT_DISTRICT_YEAR } from '@common/district/fiveLevelDistrictTypes';
import { DISTRICT_MIN_VIEW_RANGE, readDistrictBounds } from '@common/district/districtViewScale';
import { useTOCStore } from '@common/layer-tree/stores/useTOCStore';
import { getCesiumGroundResolution } from '@common/utils/viewScale/browserAdapter';
import { olZoomToCesiumHeight } from '@common/utils/viewScale';
import { useTimerRegistry } from '@common/composables/useTimerRegistry';
import { cesiumLabelOptions } from '../../services/portrayal/cesiumLabelStyle';
import { presentationColor } from '../../services/portrayal/cesiumMaterialPool';
import { mountCesiumVectorData } from '../dataImport/vectorRenderPipeline';
import {
    buildAmapAoiImport,
    buildCoordinatePointImport,
    isPack,
} from '@common/map-view/coordinateImportPayload';

export interface UseCesiumSceneFacadeDeps {
    getCesium: () => any;
    getViewer: () => any;
    emit: (event: any, ...args: any[]) => void;
    message: any;
    cesiumReady: Ref<boolean>;
    activeBasemap: Ref<string>;
    basemapOptions: Ref<any[]>;
    layers: any;
    syncBasemapToUrl: (payload: any) => void;
    dataImport: any;
    handleDataImport: (payload: any) => Promise<any>;
}

function transformGcj02Coords(coords: any, gcj02ToWgs84: (lng: number, lat: number) => number[]): any {
    if (!Array.isArray(coords)) return coords;
    if (coords.length >= 2 && Number.isFinite(coords[0]) && Number.isFinite(coords[1])) {
        const [lon, lat] = gcj02ToWgs84(coords[0], coords[1]);
        return [lon, lat, ...(coords.length > 2 ? coords.slice(2) : [])];
    }
    return coords.map((item) => transformGcj02Coords(item, gcj02ToWgs84));
}

function transformGcj02Geometry(geom: any, gcj02ToWgs84: (lng: number, lat: number) => number[]): any {
    if (!geom || typeof geom !== 'object') return geom;
    if (geom.type === 'GeometryCollection') {
        return {
            ...geom,
            geometries: (geom.geometries || []).map((g: any) => transformGcj02Geometry(g, gcj02ToWgs84)),
        };
    }
    if ('coordinates' in geom) {
        return { ...geom, coordinates: transformGcj02Coords(geom.coordinates, gcj02ToWgs84) };
    }
    return geom;
}

export function useCesiumSceneFacade(deps: UseCesiumSceneFacadeDeps) {
    const {
        getCesium,
        getViewer,
        emit,
        message,
        cesiumReady,
        activeBasemap,
        basemapOptions,
        layers,
        syncBasemapToUrl,
        dataImport,
        handleDataImport,
    } = deps;

    // 行政区年份由面板统一维护，与 OL 侧 DistrictManager 读同一状态
    const tocStore = useTOCStore();
    const { later } = useTimerRegistry();

    /**
     * Capture the Cesium camera and basemap directly from the runtime.
     */
    function getCurrentViewState(): Record<string, any> | null {
        const runtimeViewer = getViewer();
        const runtimeCesium = getCesium();
        const camera = runtimeViewer?.camera;
        const position = camera?.positionCartographic;
        if (!runtimeViewer || !runtimeCesium || !camera || !position) return null;

        const basemapId = String(activeBasemap.value || '').trim() || null;
        const layerIndex = basemapId ? getUrlLayerNumberByBasemapId(basemapId) : null;
        const basemapLabel = basemapId
            ? basemapOptions.value.find((option) => option.value === basemapId)?.label || basemapId
            : null;

        return {
            view: 'cesium',
            center: {
                lng: runtimeCesium.Math.toDegrees(position.longitude),
                lat: runtimeCesium.Math.toDegrees(position.latitude),
            },
            cesium: {
                cameraHeight: position.height,
                heading: runtimeCesium.Math.toDegrees(camera.heading),
                pitch: runtimeCesium.Math.toDegrees(camera.pitch),
                roll: runtimeCesium.Math.toDegrees(camera.roll),
            },
            basemap: {
                index: Number.isInteger(layerIndex) ? layerIndex : null,
                id: basemapId,
                label: basemapLabel,
            },
        };
    }

    /**
     * Wait until consecutive Cesium camera samples remain stable.
     */
    function waitForViewIdle({
        timeoutMs = 2500,
        stableMs = 120,
    }: { timeoutMs?: number; stableMs?: number } = {}): Promise<{ status: 'idle' | 'timeout' | 'destroyed' }> {
        return new Promise((resolve) => {
            const startedAt = Date.now();
            let previousSignature: number[] | null = null;
            let stableSince: number | null = null;

            const check = () => {
                const runtimeViewer = getViewer();
                if (!runtimeViewer || runtimeViewer.isDestroyed?.()) {
                    resolve({ status: 'destroyed' });
                    return;
                }

                const state = getCurrentViewState();
                if (!state?.center || !state.cesium) {
                    resolve({ status: 'destroyed' });
                    return;
                }

                const signature = [
                    state.center.lng,
                    state.center.lat,
                    state.cesium.cameraHeight,
                    state.cesium.heading,
                    state.cesium.pitch,
                    state.cesium.roll,
                ];
                const stable =
                    !!previousSignature &&
                    signature.every((value, index) => {
                        const tolerance = index === 2 ? 0.05 : index < 2 ? 0.0000001 : 0.005;
                        return Math.abs(value - previousSignature![index]) <= tolerance;
                    });

                const now = Date.now();
                if (stable) {
                    stableSince ??= now;
                    if (now - stableSince >= stableMs) {
                        resolve({ status: 'idle' });
                        return;
                    }
                } else {
                    stableSince = null;
                }
                previousSignature = signature;

                if (now - startedAt >= timeoutMs) {
                    resolve({ status: 'timeout' });
                    return;
                }
                later(check, 32);
            };

            check();
        });
    }

    async function setBasemapById(presetId: string): Promise<boolean> {
        const normalizedPresetId = String(presetId || '').trim();
        const exists = basemapOptions.value.some((option) => option.value === normalizedPresetId);
        if (!exists || !getViewer() || !getCesium()) return false;

        if (activeBasemap.value === normalizedPresetId) {
            const applied = layers.applyBasemap(normalizedPresetId);
            if (applied) {
                syncBasemapToUrl({ id: normalizedPresetId, source: 'preset' });
            }
            return !!applied;
        }

        activeBasemap.value = normalizedPresetId;
        await nextTick();
        return activeBasemap.value === normalizedPresetId;
    }

    async function focusDistrictByAdcode(payload: any = {}): Promise<boolean> {
        const adcode = String(payload?.adcode || payload?.value || '').trim();
        const districtName = String(payload?.name || payload?.label || '').trim() || `行政区-${adcode}`;

        const Cesium = getCesium();
        const viewer = getViewer();
        if (!Cesium || !viewer) {
            message.warning('Cesium 尚未初始化');
            return false;
        }

        const level = districtLevelOf(adcode);
        if (!level) {
            message.warning('行政区代码必须是 6 位（省市县）或 12 位（乡镇村）数字');
            return false;
        }

        const { gcj02ToWgs84 } = await import('@common/data-import/crs/coordTransform');
        if (!isViewerAlive(viewer)) return false;

        try {
            // 乡镇 / 村级：阿里云 DataV 无对应文件，走 CF Worker ruiduobao 代理（几何可能是点或面）
            const isLowerLevel = level === 'town' || level === 'village';
            const year = String(tocStore.districtYear || DEFAULT_DISTRICT_YEAR);
            let rawGeoJSON: any;
            if (isLowerLevel) {
                rawGeoJSON = (await fetchDistrictGeoJson(adcode, year)).geojson;
            } else {
                const response = await fetch(`${DISTRICT_BOUNDARY_BASE_URL}/${adcode}.json`, {
                    method: 'GET',
                    referrerPolicy: 'no-referrer',
                });
                if (!response.ok) {
                    throw new Error(`行政区边界请求失败（HTTP ${response.status}）`);
                }
                rawGeoJSON = await response.json();
            }
            const features = Array.isArray(rawGeoJSON?.features)
                ? rawGeoJSON.features
                : rawGeoJSON?.type === 'Feature'
                  ? [rawGeoJSON]
                  : [];

            if (!features.length) {
                message.warning('当前行政区没有可绘制边界要素');
                return false;
            }
            if (!isViewerAlive(viewer)) return false;

            // 阿里云 DataV 为 GCJ-02 需转换；ruiduobao gson 已是 WGS84
            // （源站前端零坐标转换 + WKB SRID 4326），二次转换会造成约 500m 偏移
            const wgs84GeoJSON = {
                type: 'FeatureCollection',
                features: features.map((f: any) => ({
                    ...f,
                    geometry: isLowerLevel
                        ? f?.geometry
                        : transformGcj02Geometry(f?.geometry, gcj02ToWgs84),
                })),
            };

            const districtPresentation = createRandomTemplatePresentation({
                sourcePolicy: 'replace',
                labelEnabled: false,
            });
            const districtResolved = resolvePresentation(districtPresentation);
            // 高顶点行政区边界优先走 GPU 合批（GroundPrimitive / PointPrimitive），小边界回退 GeoJsonDataSource
            const mounted = mountCesiumVectorData({
                id: `geojson_district_${Date.now()}`,
                fileName: districtName,
                geojsonData: wgs84GeoJSON,
                presentation: districtPresentation,
                Cesium,
                viewer,
                allowAutoExtrude: false,
                opacity: 1,
            });
            let dataSource: any = null;
            if (mounted) {
                if (!isViewerAlive(viewer)) {
                    mounted.buildingBatch?.dispose?.();
                    mounted.vectorBatch?.dispose?.();
                    return false;
                }
                if (dataImport?.registerExternalDataSource) {
                    dataImport.registerExternalDataSource({
                        name: districtName,
                        entity: mounted.entity,
                        type: 'geojson',
                        presentation: districtPresentation,
                        ...(mounted.buildingBatch ? { buildingBatch: mounted.buildingBatch } : {}),
                        ...(mounted.vectorBatch ? { vectorBatch: mounted.vectorBatch } : {}),
                    });
                }
            } else {
                // 村级可能是点也可能是面：GeoJsonDataSource 按每个 feature 的 geometry 自动分流，
                // marker* 只作用于点、stroke/fill 只作用于面，因此两套参数同时给出即可。
                dataSource = await Cesium.GeoJsonDataSource.load(wgs84GeoJSON, {
                    clampToGround: true,
                    stroke: presentationColor(Cesium, districtResolved.symbol.strokeColor, districtResolved.symbol.strokeOpacity),
                    fill: presentationColor(Cesium, districtResolved.symbol.fillColor, districtResolved.symbol.fillOpacity),
                    markerColor: presentationColor(Cesium, districtResolved.symbol.fillColor, 1),
                    markerSize: districtResolved.symbol.iconSize,
                });

                dataSource.name = districtName;
                if (!isViewerAlive(viewer)) return false;
                await viewer.dataSources.add(dataSource);
                if (!isViewerAlive(viewer)) return false;

                if (dataImport?.registerExternalDataSource) {
                    dataImport.registerExternalDataSource({
                        name: districtName,
                        entity: dataSource,
                        type: 'geojson',
                        presentation: districtPresentation,
                    });
                }
            }

            const entities = dataSource?.entities?.values || [];
            // 取景：按数据实际范围算包围球，再与级别的最小距离取较大者。
            // 旧实现固定 maximumHeight=50000（≈ 县尺度），乡镇 / 村一律被压到县级视野。
            const bounds = readDistrictBounds(wgs84GeoJSON);
            if (bounds) {
                const { west, south, east, north } = bounds;
                const sphere = Cesium.BoundingSphere.fromPoints([
                    Cesium.Cartesian3.fromDegrees(west, south),
                    Cesium.Cartesian3.fromDegrees(west, north),
                    Cesium.Cartesian3.fromDegrees(east, south),
                    Cesium.Cartesian3.fromDegrees(east, north),
                ]);
                const range = Math.max(sphere.radius * 2.2, DISTRICT_MIN_VIEW_RANGE[level]);
                viewer.camera.flyToBoundingSphere(sphere, {
                    duration: 1.2,
                    offset: new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(-60), range),
                });
            } else if (entities.length) {
                await viewer.flyTo(entities, { duration: 1.2 });
            }

            message.success(`已定位到行政区：${districtName}`);
            return true;
        } catch (error: any) {
            console.error('[Cesium] 行政区加载失败:', error);
            message.error(`行政区加载失败: ${error?.message || error}`);
            return false;
        }
    }

    // ────────────────────────── 逆地理编码标注（地图选点） ──────────────────────────
    const isReverseGeocodePickMode = ref(false);
    let reverseGeocodeClickHandler: (() => void) | null = null;

    function cleanupReverseGeocodePick(): void {
        isReverseGeocodePickMode.value = false;
        if (reverseGeocodeClickHandler) {
            reverseGeocodeClickHandler();
            reverseGeocodeClickHandler = null;
        }
    }

    async function toggleReverseGeocodePick(): Promise<void> {
        if (isReverseGeocodePickMode.value) {
            cleanupReverseGeocodePick();
            message.info('已退出标注模式');
            return;
        }

        const Cesium = getCesium();
        const viewer = getViewer();
        if (!Cesium || !viewer) {
            message.warning('Cesium 尚未初始化');
            return;
        }

        isReverseGeocodePickMode.value = true;
        message.info('请在地球上单击一个点，系统将自动逆地理编码并绘制。', {
            closable: true,
            duration: 4500,
        });

        const { apiReverseGeocodeWithFallback } = await import('@/api');
        if (!isReverseGeocodePickMode.value || !isViewerAlive(viewer)) return;
        if (reverseGeocodeClickHandler) {
            try { reverseGeocodeClickHandler(); } catch { /* ignore */ }
            reverseGeocodeClickHandler = null;
        }

        const canvas = viewer.scene.canvas;
        const handler = new Cesium.ScreenSpaceEventHandler(canvas);
        reverseGeocodeClickHandler = () => {
            if (!handler.isDestroyed?.()) handler.destroy();
        };

        handler.setInputAction(async (click: any) => {
            cleanupReverseGeocodePick();
            if (!isViewerAlive(viewer)) return;

            try {
                const cartesian = viewer.camera.pickEllipsoid(click.position, viewer.scene.globe.ellipsoid);
                let lng: number;
                let lat: number;

                if (cartesian) {
                    const cartographic = Cesium.Cartographic.fromCartesian(cartesian);
                    if (!cartographic) {
                        message.warning('无法获取点击位置的坐标');
                        return;
                    }
                    lng = Cesium.Math.toDegrees(cartographic.longitude);
                    lat = Cesium.Math.toDegrees(cartographic.latitude);
                } else {
                    const ray = viewer.camera.getPickRay(click.position);
                    const globePos = ray ? viewer.scene.globe.pick(ray, viewer.scene) : undefined;
                    if (!globePos) {
                        message.warning('无法获取点击位置的坐标');
                        return;
                    }
                    const cartographic = Cesium.Cartographic.fromCartesian(globePos);
                    if (!cartographic) {
                        message.warning('无法获取点击位置的坐标');
                        return;
                    }
                    lng = Cesium.Math.toDegrees(cartographic.longitude);
                    lat = Cesium.Math.toDegrees(cartographic.latitude);
                }

                let reverseResult: any = null;
                try {
                    const reverseResponse = await apiReverseGeocodeWithFallback(lng, lat, { silent: true });
                    reverseResult = reverseResponse?.data || null;
                } catch {
                    reverseResult = null;
                }
                if (!isViewerAlive(viewer)) return;

                const formattedAddress = String(reverseResult?.formattedAddress || '').trim();
                const label = formattedAddress || `标注点_${lng.toFixed(6)}_${lat.toFixed(6)}`;

                const markPresentation = createRandomTemplatePresentation({
                    sourcePolicy: 'replace',
                    labelEnabled: true,
                });
                const markResolved = resolvePresentation(markPresentation);
                const forgedMarker = markResolved.symbol.pointArchetype
                    ? forgePointSymbol({
                        archetype: markResolved.symbol.pointArchetype,
                        emblem: markResolved.symbol.pointEmblem ?? 'none',
                        fillColor: markResolved.symbol.fillColor,
                        strokeColor: '#FFFFFF',
                        strokeWidth: 2,
                        haloColor: presentationColor(Cesium, markResolved.symbol.fillColor, 0.28).toCssColorString(),
                        sizePx: markResolved.symbol.iconSize,
                    })
                    : null;

                const markDataSource = new Cesium.CustomDataSource(label);
                markDataSource.entities.add({
                    position: Cesium.Cartesian3.fromDegrees(lng, lat, 0),
                    ...(forgedMarker?.dataUrl
                        ? {
                            billboard: {
                                image: forgedMarker.dataUrl,
                                width: forgedMarker.width,
                                height: forgedMarker.height,
                                verticalOrigin: markResolved.symbol.pointArchetype === 'pin'
                                    ? Cesium.VerticalOrigin.BOTTOM
                                    : Cesium.VerticalOrigin.CENTER,
                                heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
                                disableDepthTestDistance: Number.POSITIVE_INFINITY,
                            },
                        }
                        : {
                            point: {
                                pixelSize: 12,
                                color: presentationColor(Cesium, markResolved.symbol.fillColor, 1),
                                outlineColor: Cesium.Color.WHITE,
                                outlineWidth: 2,
                                heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
                                disableDepthTestDistance: Number.POSITIVE_INFINITY,
                            },
                        }),
                    label: cesiumLabelOptions(Cesium, { ...markResolved.label, enabled: true, fontWeight: 'bold' }, label, true),
                    properties: {
                        来源: '逆地理编码标注',
                        地址: formattedAddress || '未解析',
                        经度: lng,
                        纬度: lat,
                        省: String(reverseResult?.province || '').trim() || '未知',
                        市: String(reverseResult?.city || '').trim() || '未知',
                        区县: String(reverseResult?.district || '').trim() || '未知',
                    },
                });
                await viewer.dataSources.add(markDataSource);

                if (dataImport?.registerExternalDataSource) {
                    dataImport.registerExternalDataSource({
                        name: label,
                        entity: markDataSource,
                        type: 'geojson',
                        presentation: markPresentation,
                    });
                }

                if (formattedAddress) {
                    message.success(`逆地理编码成功：${formattedAddress}`);
                } else {
                    message.info('已放置标注点（逆地理编码未返回结果）');
                }
            } catch (error: any) {
                console.error('[Cesium] 逆地理编码选点失败:', error);
                message.warning(`逆地理编码选点失败: ${error?.message || error}`);
            }
        }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
    }

    /**
     * 统一导入入口（3D 模式下 SidePanel 上传/共享资源/拖拽的落点）
     */
    async function importUserData(data: {
        resources?: File[];
        content?: unknown;
        name?: string;
        overrideCrs?: string;
        silent?: boolean;
        /** 与数据一同传递的中立表达；只绑定本次导入返回的新owner。 */
        presentation?: unknown;
    }): Promise<any> {
        const files = Array.isArray(data?.resources) ? data.resources : [];
        const hasStructuredContent = !files.length && data?.content !== undefined;
        if (!files.length && !hasStructuredContent) return null;
        const presentation = data.presentation === undefined ? undefined : createStyleDocument(data.presentation);
        const beforeIds = new Set(dataImport.loadedDataSources.value.map((item: any) => item.id));
        const outcomes = hasStructuredContent
            ? (typeof dataImport.loadStructuredContent === 'function'
                ? await dataImport.loadStructuredContent(data.content, {
                    name: data?.name,
                    overrideCrs: data?.overrideCrs || '',
                    silent: !!data?.silent,
                })
                : await handleDataImport({
                    files: [new File([typeof data.content === 'string' ? data.content : JSON.stringify(data.content)], data?.name || 'data.geojson', { type: 'application/geo+json' })],
                    overrideCrs: data?.overrideCrs || '',
                    silent: !!data?.silent,
                }))
            : await handleDataImport({
                files,
                overrideCrs: data?.overrideCrs || '',
                silent: !!data?.silent,
            });
        // 精确使用当前批次结果，避免并发导入时把表达投到另一个批次的新图层。
        const importedId = outcomes?.layers?.find((item: any) => !beforeIds.has(item.layerId))?.layerId;
        const imported = importedId
            ? dataImport.loadedDataSources.value.find((item: any) => item.id === importedId)
            : Array.isArray(outcomes) ? outcomes.find((item: any) => item?.id && !beforeIds.has(item.id)) : null;
        if (!imported || !presentation) return imported || null;
        // 数据源与TOC的watch先完成注册，再由同一个表达端口编译样式和标签。
        await nextTick();
        const target = findPresentationTarget(String(imported.id), 'cesium');
        const presentationResult = target
            ? await updatePresentation({ target, patch: { presentation } })
            : { status: 'rejected', success: false, code: 'TARGET_NOT_FOUND', revision: 0, diagnostics: [] };
        if (!presentationResult.success) message.warning(`图层已导入，但表达配置未应用：${presentationResult.code}`);
        return { ...imported, presentationResult };
    }

    /**
     * 3D 坐标输入落点：复用 common 的 GeoJSON 构造与统一导入管线，随后飞行到目标。
     * @param payload 与 2D drawPointByCoordinatesInput 相同的输入结构
     * @returns 成功时回带图层名；失败时回带可读错误，由宿主决定如何提示
     */
    async function importCoordinatePoint(payload: any = {}) {
        const outcome = buildCoordinatePointImport(payload);
        if (!isPack(outcome)) return { success: false, error: outcome.error };
        const imported = await importUserData({ resources: [outcome.file], silent: true });
        // importUserData 返回 null 表示统一导入管线未产生新数据源；旧实现无条件报成功，
        // 会让宿主提示「已绘制」但场景里什么都没有。
        if (!imported) return { success: false, error: '坐标落点导入失败，请检查三维场景是否已就绪' };
        const height =
            olZoomToCesiumHeight({
                zoom: outcome.focus.zoom,
                centerLat: outcome.focus.lat,
                clamp: true,
            }) || 2000;
        jumpTo(outcome.focus.lng, outcome.focus.lat, height);
        return { success: true, layerName: outcome.layerName };
    }

    /**
     * 3D 高德 AOI JSON 手绘面：解析与坐标归一在 common 完成，3D 侧只负责导入与聚焦。
     * @param payload 含 jsonText（高德详情 JSON），与 2D 手绘入口一致
     * @returns 成功时回带图层名；失败时回带可读错误
     */
    async function importAmapAoiJson(payload: any = {}) {
        const outcome = buildAmapAoiImport(payload);
        if (!isPack(outcome)) return { success: false, error: outcome.error };
        const imported = await importUserData({ resources: [outcome.file], silent: true });
        if (!imported) return { success: false, error: 'AOI 导入失败，请检查三维场景与数据' };
        const height =
            olZoomToCesiumHeight({
                zoom: outcome.focus.zoom,
                centerLat: outcome.focus.lat,
                clamp: true,
            }) || 3000;
        jumpTo(outcome.focus.lng, outcome.focus.lat, height);
        return { success: true, layerName: outcome.layerName };
    }

    // ────────────────────────── 拖拽文件/图层导入 ──────────────────────────
    const isDragOver = ref(false);
    /** 拖拽类型：file = 本地文件，layer = TOC 二维图层跨引擎拖拽 */
    const dragOverKind = ref<'file' | 'layer' | ''>('');

    function hasFileDrag(transfer?: DataTransfer | null): boolean {
        if (!transfer) return false;
        if (transfer.files?.length) return true;
        return Array.from(transfer.types || []).includes('Files');
    }

    function onDragOver(event: DragEvent): void {
        const transfer = event.dataTransfer;
        if (hasFileDrag(transfer)) {
            dragOverKind.value = 'file';
        } else {
            const payload = getTocLayerDragPayload();
            const acceptsLayer = payload
                ? payload.engine === 'ol' && payload.convertible
                : Array.from(transfer?.types || []).includes(TOC_LAYER_DRAG_MIME);
            if (!acceptsLayer) {
                isDragOver.value = false;
                dragOverKind.value = '';
                return;
            }
            dragOverKind.value = 'layer';
        }
        isDragOver.value = true;
        if (transfer) {
            transfer.dropEffect = 'copy';
        }
    }

    function onDragLeave(event: DragEvent): void {
        const related = event?.relatedTarget;
        const current = event?.currentTarget;
        if (related instanceof Node && current instanceof Node && current.contains(related)) {
            return;
        }
        isDragOver.value = false;
        dragOverKind.value = '';
    }

    async function onDrop(event: DragEvent): Promise<void> {
        const kind = dragOverKind.value;
        isDragOver.value = false;
        dragOverKind.value = '';
        if (!cesiumReady.value) return;

        const transfer = event.dataTransfer;
        const hasFiles = hasFileDrag(transfer);
        const tocPayload = getTocLayerDragPayload();
        const isTocDrag =
            kind === 'layer' ||
            !!tocPayload ||
            Array.from(transfer?.types || []).includes(TOC_LAYER_DRAG_MIME);
        if (!hasFiles && isTocDrag) {
            const layerId = String(
                tocPayload?.layerId || transfer?.getData(TOC_LAYER_DRAG_MIME) || '',
            ).trim();
            clearTocLayerDragPayload();
            // 不可转换/非二维来源的 TOC 图层不进入导入链路（与 dragover 接受条件保持一致）。
            if (tocPayload && !(tocPayload.engine === 'ol' && tocPayload.convertible)) return;
            if (layerId && !layerId.startsWith('cesium:') && !layerId.startsWith('rsvc:')) {
                emit('drop-ol-layer', { layerId });
            }
            return;
        }

        const files = transfer?.files;
        if (!files || files.length === 0) return;

        try {
            await dataImport.loadDataFiles(Array.from(files));
        } catch (err) {
            console.warn('[Cesium] file import error:', err);
        }
    }

    // ────────────────────────── Precision 校准与常用地点视口操作 ──────────────────────────
    function jumpTo(lng: number, lat: number, heightMeters?: number): boolean {
        const v = getViewer();
        const C = getCesium();
        if (!v?.camera || !C || !Number.isFinite(Number(lng)) || !Number.isFinite(Number(lat))) {
            return false;
        }
        v.camera.flyTo({
            destination: C.Cartesian3.fromDegrees(
                Number(lng),
                Number(lat),
                Math.max(1, Number(heightMeters) || 1),
            ),
            duration: 1.2,
        });
        return true;
    }

    function measureGroundResolution(): number | null {
        return getCesiumGroundResolution(getViewer())?.groundResolution ?? null;
    }

    function getCameraHeight(): number | null {
        const v = getViewer();
        const h = v?.camera?.positionCartographic?.height;
        return Number.isFinite(h) ? h : null;
    }

    function setCameraHeightKeepOrientation(heightMeters: number): void {
        const v = getViewer();
        const C = getCesium();
        if (!v?.camera || !C || !Number.isFinite(Number(heightMeters))) return;
        const carto = C.Cartographic.fromCartesian(v.camera.position);
        if (!carto) return;
        v.camera.setView({
            destination: C.Cartesian3.fromRadians(
                carto.longitude,
                carto.latitude,
                Number(heightMeters),
            ),
            orientation: {
                heading: v.camera.heading,
                pitch: v.camera.pitch,
                roll: v.camera.roll,
            },
        });
    }

    return {
        getCurrentViewState,
        waitForViewIdle,
        setBasemapById,
        focusDistrictByAdcode,
        isReverseGeocodePickMode,
        toggleReverseGeocodePick,
        cleanupReverseGeocodePick,
        importUserData,
        importCoordinatePoint,
        importAmapAoiJson,
        isDragOver,
        dragOverKind,
        onDragOver,
        onDragLeave,
        onDrop,
        jumpTo,
        measureGroundResolution,
        getCameraHeight,
        setCameraHeightKeepOrientation,
    };
}
