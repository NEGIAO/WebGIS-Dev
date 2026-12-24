import type OlMap from 'ol/Map';
import GeoJSON from 'ol/format/GeoJSON';
import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import { createOlDistrictSplitStyles } from './portrayal/olDistrictStyle';
import { getCenter as getExtentCenter } from 'ol/extent';
import { isEmpty as isExtentEmpty } from 'ol/extent';
import { toLonLat } from 'ol/proj';
import { getLabelText } from '@common/portrayal';

import { gcj02ToWgs84 as convertGCJ02ToWGS84 } from '@common/data-import/crs/coordTransform';
import type { useTOCStore } from '@common/layer-tree/stores/useTOCStore';
import { Z_BAND } from '@ol/layer/zIndexBands';
import { DISTRICT_BOUNDARY_BASE_URL, DISTRICT_FIVE_LEVEL_BASE_URL } from '@/config/publicRuntime';
import {
    districtLevelOf,
    fetchDistrictGeoJson,
} from '@common/district/fiveLevelDistrictClient';
import { DEFAULT_DISTRICT_YEAR } from '@common/district/fiveLevelDistrictTypes';
import {
    DISTRICT_FIT_MAX_ZOOM,
    DISTRICT_POINT_ZOOM,
} from '@common/district/districtViewScale';
import {
    buildQueryEnvelope,
    registerQuerySource,
    type QueryField,
    type QueryResultEnvelope,
    type QuerySourceRegistration,
} from '@common/data-protocol/querySource';

type TOCStore = ReturnType<typeof useTOCStore>;

type DistrictManagerOptions = {
    map: OlMap;
    tocStore: TOCStore;
    userDataLayers?: any[];
    emitUserLayersChange?: () => void;
    emitGraphicsOverview?: () => void;
    serializeManagedFeatures?: (features: any[], layerName?: string) => any[];
    layerId?: string;
};

type DistrictLoadOptions = {
    adcode: string;
    name?: string;
    fit?: boolean;
};

type DistrictLoadResult = {
    adcode: string;
    name: string;
    featureCount: number;
    extent: number[];
};

/** 前三级沿用阿里云 DataV（唯一环境入口在 publicRuntime） */
const DISTRICT_ENDPOINT_BASE = DISTRICT_BOUNDARY_BASE_URL;

function normalizeAdcode(rawAdcode: unknown): string {
    return String(rawAdcode || '').trim();
}

function normalizeExtent(rawExtent: unknown): number[] {
    if (!Array.isArray(rawExtent) || rawExtent.length < 4) return [];

    const next = rawExtent.slice(0, 4).map((value) => Number(value));

    return next.every((value) => Number.isFinite(value)) ? next : [];
}

function transformCoordinateValue(rawCoordinates: unknown): unknown {
    if (!Array.isArray(rawCoordinates)) return rawCoordinates;

    if (
        rawCoordinates.length >= 2 &&
        Number.isFinite(rawCoordinates[0]) &&
        Number.isFinite(rawCoordinates[1])
    ) {
        const [lon, lat] = convertGCJ02ToWGS84(
            Number(rawCoordinates[0]),
            Number(rawCoordinates[1]),
        );
        const copy = [...rawCoordinates];
        copy[0] = lon;
        copy[1] = lat;
        return copy;
    }

    return rawCoordinates.map((item) => transformCoordinateValue(item));
}

/**
 * 递归处理 Feature Geometry：仅当数据源为 GCJ-02 时转换到 WGS84。
 * ruiduobao 的 gson 已是 WGS84（源站前端零转换 + WKB SRID 4326），不得二次转换。
 * @param geometry 几何对象
 * @param transform 是否执行 GCJ-02→WGS84
 */
function transformGeometry(geometry: any, transform: boolean): any {
    if (!geometry || typeof geometry !== 'object') return geometry;

    if (String(geometry.type || '') === 'GeometryCollection') {
        return {
            ...geometry,
            geometries: Array.isArray(geometry.geometries)
                ? geometry.geometries.map((item: any) => transformGeometry(item, transform))
                : [],
        };
    }

    if (!('coordinates' in geometry)) return geometry;

    return {
        ...geometry,
        coordinates: transform
            ? transformCoordinateValue(geometry.coordinates)
            : geometry.coordinates,
    };
}

/**
 * 归一化 GeoJSON 并按数据源决定是否做坐标转换。
 * @param payload 上游 GeoJSON
 * @param needsGcj02Conversion 阿里云 DataV 为 GCJ-02 需转换；ruiduobao gson 已是 WGS84
 */
function normalizeBoundaryGeoJSON(payload: any, needsGcj02Conversion = true): any {
    const rawFeatures = Array.isArray(payload?.features)
        ? payload.features
        : payload?.type === 'Feature'
          ? [payload]
          : [];

    return {
        type: 'FeatureCollection',
        features: rawFeatures.map((feature: any) => ({
            ...feature,
            geometry: transformGeometry(feature?.geometry, needsGcj02Conversion),
        })),
    };
}

/**
 * 行政区图层查询解析：业务属性优先，空属性时用行政区名与编码兜底
 * @param source 查询注册项
 * @param ctx 点击上下文
 * @param layerName 图层名称（TOC 重命名前的初始名）
 * @param adcode 行政区代码
 * @param nameProvider 读取当前名称的回调（TOC 重命名后仍取到新名）
 * @returns 查询信封
 */
function resolveDistrictQuery(
    source: QuerySourceRegistration,
    ctx: { feature?: any },
    layerName: string,
    adcode: string,
    nameProvider?: () => string,
): QueryResultEnvelope | null {
    const displayName = String(nameProvider?.() || '').trim() || layerName;
    const fields: QueryField[] = [];
    const feature = ctx.feature;
    if (typeof feature?.getProperties === 'function') {
        const { geometry: _geometry, style: _style, ...props } = feature.getProperties();
        Object.entries(props).forEach(([key, value]) => {
            if (value === null || value === undefined || value === '' || Array.isArray(value)) return;
            fields.push({
                key,
                label: key,
                value,
                kind: typeof value === 'string' && /^https?:\/\//.test(value) ? 'url' : 'text',
            });
        });
    }
    if (!fields.length) {
        fields.push({ key: '行政区名称', label: '行政区名称', value: displayName, kind: 'text' });
        fields.push({ key: '行政区代码', label: '行政区代码', value: adcode, kind: 'text' });
    }
    // 信封来源名与兜底字段都取实时名称：TOC 重命名后不陈旧
    return buildQueryEnvelope({ ...source, name: displayName }, fields, {
        meta: { layerId: source.id, adcode },
    });
}

export class DistrictManager {
    private readonly map: OlMap;
    private readonly tocStore: TOCStore;
    private readonly userDataLayers: any[];
    private readonly emitUserLayersChange?: () => void;
    private readonly emitGraphicsOverview?: () => void;
    private readonly serializeManagedFeatures?: (features: any[], layerName?: string) => any[];
    private readonly format: GeoJSON;
    private readonly districtLayers: Map<string, VectorLayer<VectorSource>> = new Map();
    private readonly districtLabelLayers: Map<string, VectorLayer<VectorSource>> = new Map();
    private readonly districtSources: Map<string, VectorSource> = new Map();
    /** 行政区图层查询源注销函数：图层移除 / clear 时同步释放 */
    private readonly districtQueryDisposers = new Map<string, () => void>();
    /** 行政区标注可见性（逐图层，缺省视为隐藏） */
    private readonly districtLabelVisible = new Map<string, boolean>();
    /** 进行中的边界请求控制器（按 adcode 追踪，支持取消/移除/销毁） */
    private readonly loadAbortControllers = new Map<string, AbortController>();
    private isDisposed = false;

    constructor(options: DistrictManagerOptions) {
        this.map = options.map;
        this.tocStore = options.tocStore;
        this.userDataLayers = Array.isArray(options.userDataLayers) ? options.userDataLayers : [];
        this.emitUserLayersChange = options.emitUserLayersChange;
        this.emitGraphicsOverview = options.emitGraphicsOverview;
        this.serializeManagedFeatures = options.serializeManagedFeatures;
        this.format = new GeoJSON();
    }

    private createLayerForDistrict(
        adcode: string,
        name: string,
    ): { _layer: VectorLayer<VectorSource>; source: VectorSource } {
        const layerId = `district_${adcode}`;

        // 如果已经存在，直接返回
        if (this.districtLayers.has(layerId)) {
            return {
                _layer: this.districtLayers.get(layerId)!,
                source: this.districtSources.get(layerId)!,
            };
        }

        const { geometryStyle, labelStyle } = createOlDistrictSplitStyles(
            (feature) => getLabelText({}, feature.getProperties?.() || {},
                String(this.districtLayers.get(layerId)?.get('name') || name)),
            () => this.districtLabelVisible.get(layerId) === true,
        );
        const source = new VectorSource();
        const _layer = new VectorLayer({
            source,
            zIndex: Z_BAND.DISTRICT,
            style: geometryStyle,
        });
        const labelLayer = new VectorLayer({
            source,
            zIndex: Z_BAND.DATA_LABEL,
            declutter: 'portrayal-labels',
            style: labelStyle,
            properties: {
                layerId: `${layerId}_label`,
                name: `${name} · 标注`,
                isLabelLayer: true,
            },
        });

        _layer.set('layerId', layerId);
        _layer.set('sourceType', 'district-boundary');
        _layer.set('name', name);
        _layer.set('adcode', adcode);

        this.map.addLayer(_layer);
        this.map.addLayer(labelLayer);
        this.districtLayers.set(layerId, _layer);
        this.districtLabelLayers.set(layerId, labelLayer);
        this.districtSources.set(layerId, source);

        return { _layer, source };
    }

    private pushLayerMeta(
        layerId: string,
        meta: {
            adcode: string;
            name: string;
            sourceUrl: string;
            featureCount: number;
            extent: number[];
            longitude?: number;
            latitude?: number;
            features?: any[];
            endpoint?: string;
        },
    ): void {
        const _layer = this.districtLayers.get(layerId);
        this.tocStore.upsertLayerMeta({
            id: layerId,
            name: meta.name,
            adcode: meta.adcode,
            sourceType: 'district-boundary',
            sourceUrl: meta.sourceUrl,
            visible: _layer?.getVisible() !== false,
            labelVisible: this.districtLabelVisible.get(layerId) === true,
            featureCount: Number(meta.featureCount) || 0,
            extent: meta.extent,
            longitude: meta.longitude,
            latitude: meta.latitude,
            features: Array.isArray(meta.features) ? meta.features : [],
            updatedAt: new Date().toISOString(),
            metadata: {
                endpoint: meta.endpoint || DISTRICT_ENDPOINT_BASE,
                projection: 'WGS84->WebMercator',
                fitApplied: true,
            },
        });
    }

    private syncManagedLayerRecord(
        layerId: string,
        name: string,
        features: any[],
        extent: number[],
    ): void {
        const _layer = this.districtLayers.get(layerId);
        if (!_layer) return;

        const geometryCenter =
            Array.isArray(extent) && extent.length >= 4
                ? getExtentCenter(extent as [number, number, number, number])
                : null;
        const [longitude, latitude] = geometryCenter
            ? toLonLat(geometryCenter, this.map.getView().getProjection())
            : [undefined, undefined];

        const serializedFeatures =
            typeof this.serializeManagedFeatures === 'function'
                ? this.serializeManagedFeatures(features, name)
                : features.map((feature, index) => ({
                      type: 'Feature',
                      id: String(feature?.getId?.() || `${layerId}_${index + 1}`),
                      _gid: String(feature?.getId?.() || `${layerId}_${index + 1}`),
                      properties: {
                          ...(typeof feature?.getProperties === 'function'
                              ? feature.getProperties()
                              : {}),
                      },
                      geometry: {
                          type: feature?.getGeometry?.()?.getType?.() || 'Geometry',
                          coordinates: feature?.getGeometry?.()?.getCoordinates?.() || null,
                      },
                  }));

        const existingIndex = this.userDataLayers.findIndex((item) => item?.id === layerId);
        // 托管记录统一约定：OL 图层实例存 `layer` 字段
        // （见 useManagedLayerRegistry.addManagedLayerRecord，isVectorManagedLayer /
        //  坐标转换 / 导出 / 可见性等全部消费方均读 .layer）。
        // 历史版本区划记录误存为 `_layer`，导致区划图层被判定"不是矢量图层"，
        // 坐标转换（WGS-84 ⇄ GCJ-02）与坐标导出对区划不可用——此处迁移字段并清理旧值。
        const previousRecord = existingIndex >= 0 ? this.userDataLayers[existingIndex] : null;
        const nextRecord = {
            ...previousRecord,
            id: layerId,
            name,
            type: 'geojson',
            sourceType: 'district-boundary',
            order:
                existingIndex >= 0
                    ? this.userDataLayers[existingIndex].order
                    : this.userDataLayers.length,
            visible: _layer.getVisible() !== false,
            opacity: 1,
            featureCount: features.length,
            features: serializedFeatures,
            autoLabel: true,
            labelVisible: this.districtLabelVisible.get(layerId) === true,
            styleConfig:
                existingIndex >= 0 ? this.userDataLayers[existingIndex].styleConfig : undefined,
            metadata: {
                ...(existingIndex >= 0 ? this.userDataLayers[existingIndex].metadata || {} : {}),
                category: 'administrative-division',
                adcode: _layer.get('adcode') || layerId.replace(/^district_/, ''),
                longitude,
                latitude,
                crs: 'wgs84',
                sourceProjection: 'EPSG:4326',
            },
            layer: _layer,
            labelLayer: this.districtLabelLayers.get(layerId) || null,
        };
        // 清理历史遗留的 _layer 字段（重新同步时经 previousRecord 扩散带回）
        if ('_layer' in nextRecord) {
            delete (nextRecord as Record<string, unknown>)._layer;
        }

        if (existingIndex >= 0) {
            this.userDataLayers.splice(existingIndex, 1, nextRecord);
        } else {
            this.userDataLayers.push(nextRecord);
        }

        this.emitUserLayersChange?.();
        this.emitGraphicsOverview?.();
    }

    private removeManagedLayerRecord(layerId: string): void {
        const index = this.userDataLayers.findIndex((item) => item?.id === layerId);
        if (index < 0) return;
        this.userDataLayers.splice(index, 1);
        this.emitUserLayersChange?.();
        this.emitGraphicsOverview?.();
    }

    async loadBoundary(options: DistrictLoadOptions): Promise<DistrictLoadResult> {
        const adcode = normalizeAdcode(options?.adcode);
        const level = districtLevelOf(adcode);
        if (!level) {
            throw new Error('行政区 adcode 必须是 6 位（省市县）或 12 位（乡镇村）数字');
        }

        const layerId = `district_${adcode}`;
        // 乡镇 / 村级在阿里云 DataV 无对应文件，必须走 CF Worker 代理的 ruiduobao gson
        const isLowerLevel = level === 'town' || level === 'village';
        const endpoint = isLowerLevel ? DISTRICT_FIVE_LEVEL_BASE_URL : DISTRICT_ENDPOINT_BASE;
        // 年份由行政区划面板统一选择：树与矢量共用同一状态，避免面板显示 2018、图层却是 2023
        const year = String(this.tocStore.districtYear || DEFAULT_DISTRICT_YEAR);
        const sourceUrl = isLowerLevel
            ? `${endpoint}/geojson?code=${adcode}&year=${year}`
            : `${endpoint}/${adcode}.json`;
        const layerName = String(options?.name || `行政区-${adcode}`).trim();

        // 取消同一 adcode 的旧在途请求，避免乱序覆盖
        this.loadAbortControllers.get(adcode)?.abort();
        const controller = new AbortController();
        this.loadAbortControllers.set(adcode, controller);
        const timeoutId = setTimeout(() => controller.abort(), 15000);

        // 先取数据并确认有可绘制要素，再创建图层：
        // 避免请求失败 / 空数据时把未进 TOC 的「幽灵图层」留在地图上（§3 数据源注册前置）
        let rawGeoJSON: any;
        try {
            if (isLowerLevel) {
                rawGeoJSON = (await fetchDistrictGeoJson(adcode, year)).geojson;
            } else {
                const response = await fetch(sourceUrl, {
                    method: 'GET',
                    referrerPolicy: 'no-referrer',
                    signal: controller.signal,
                });
                if (!response.ok) {
                    throw new Error(`行政区边界请求失败（${response.status}）`);
                }
                rawGeoJSON = await response.json();
            }
        } finally {
            clearTimeout(timeoutId);
            if (this.loadAbortControllers.get(adcode) === controller) {
                this.loadAbortControllers.delete(adcode);
            }
        }

        if (this.isDisposed || controller.signal.aborted) {
            throw new DOMException('行政区边界加载已取消', 'AbortError');
        }
        // 阿里云 DataV = GCJ-02（必须转换）；ruiduobao gson = WGS84（源站零转换 + WKB SRID 4326）
        const normalizedGeoJSON = normalizeBoundaryGeoJSON(rawGeoJSON, !isLowerLevel);

        const features = this.format.readFeatures(normalizedGeoJSON, {
            dataProjection: 'EPSG:4326',
            featureProjection: this.map.getView().getProjection(),
        });

        if (!features.length) {
            throw new Error('当前行政区没有可绘制边界要素');
        }
        if (this.isDisposed || controller.signal.aborted) {
            throw new DOMException('行政区边界加载已取消', 'AbortError');
        }

        const { source } = this.createLayerForDistrict(adcode, layerName);
        source.clear();
        source.addFeatures(features);

        // 数据源注册前置：任何可入图的行政区都必须有查询源，点击才能走统一信封
        const descriptor: QuerySourceRegistration = {
            id: layerId,
            nodeId: layerId,
            kind: 'vector',
            engine: 'ol',
            name: layerName,
            queryable: true,
            matcher: (ctx) => ctx.nodeId === layerId
                || ctx.layer?.get?.('layerId') === layerId
                || ctx.layer?.get?.('adcode') === adcode,
            resolve: () => null,
            capabilities: { attributeTable: true, identify: true },
        };
        this.districtQueryDisposers.get(layerId)?.();
        this.districtQueryDisposers.set(
            layerId,
            registerQuerySource({
                ...descriptor,
                // 名称在 resolve 期从 TOC 实时读取：重命名后来源名与兜底字段不陈旧
                resolve: (ctx) => resolveDistrictQuery(descriptor, ctx as any, layerName, adcode, () =>
                    String(this.tocStore.getLayerMeta(layerId)?.name || '').trim(),
                ),
            }),
        );

        const extent = normalizeExtent(source.getExtent());
        const geometryCenter =
            extent.length === 4
                ? getExtentCenter(extent as [number, number, number, number])
                : null;
        const [longitude, latitude] = geometryCenter
            ? toLonLat(geometryCenter, this.map.getView().getProjection())
            : [undefined, undefined];
        const fitEnabled = options?.fit !== false;

        if (fitEnabled && extent.length === 4 && !isExtentEmpty(extent)) {
            const view = this.map.getView();
            const spanX = extent[2] - extent[0];
            const spanY = extent[3] - extent[1];
            if (spanX <= 0 && spanY <= 0) {
                // 点要素（村级为 Point）没有范围可 fit：fit 会把零面积 extent 直接冲到
                // maxZoom，表现为「村级沿用县级尺度」或「贴脸」。按级别给默认尺度。
                view.animate({
                    center: getExtentCenter(extent as [number, number, number, number]),
                    zoom: DISTRICT_POINT_ZOOM[level],
                    duration: 760,
                });
            } else {
                // 面要素按**实际范围**取景；maxZoom 只作护栏，防止极小面被拉到最大级
                view.fit(extent, {
                    padding: [72, 72, 72, 72],
                    duration: 760,
                    maxZoom: DISTRICT_FIT_MAX_ZOOM[level],
                });
            }
        }

        this.pushLayerMeta(layerId, {
            adcode,
            name: layerName,
            sourceUrl,
            featureCount: features.length,
            extent,
            longitude,
            latitude,
            endpoint,
            features:
                typeof this.serializeManagedFeatures === 'function'
                    ? this.serializeManagedFeatures(features, layerName)
                    : [],
        });

        this.syncManagedLayerRecord(layerId, layerName, features, extent);

        return {
            adcode,
            name: layerName,
            featureCount: features.length,
            extent,
        };
    }

    setDistrictLayerVisibility(adcode: string, visible: boolean): void {
        const layerId = `district_${adcode}`;
        const _layer = this.districtLayers.get(layerId);
        const labelLayer = this.districtLabelLayers.get(layerId);
        if (_layer) {
            _layer.setVisible(visible);
            labelLayer?.setVisible(visible && this.districtLabelVisible.get(layerId) === true);
            const record = this.userDataLayers.find((item) => item?.id === layerId);
            if (record) record.visible = !!visible;
            const meta = this.tocStore.getLayerMeta(layerId);
            if (meta) {
                this.tocStore.upsertLayerMeta({
                    ...meta,
                    visible,
                });
            }
            this.emitUserLayersChange?.();
        }
    }

    /**
     * 设置行政区标注（区划名称文字）可见性
     *
     * 区划图层的文字与几何在同一个 style 函数内生成，没有独立 labelLayer，
     * 因此不能走通用托管图层通道：`applyManagedLayerStyle` 会用默认样式整体
     * `setStyle`，既无法控制文字显隐，又会覆盖区划专用配色与逐要素名称。
     * 此处改自持状态后触发重绘，并同步 userDataLayers 记录与 TOC 元数据，
     * 保证菜单文案（开启/关闭标注）与实际渲染同源。
     * @param adcode 行政区代码
     * @param visible 是否显示标注
     */
    setDistrictLabelVisibility(adcode: string, visible: boolean): void {
        const layerId = `district_${adcode}`;
        const _layer = this.districtLayers.get(layerId);
        const labelLayer = this.districtLabelLayers.get(layerId);
        if (!_layer) return;

        this.districtLabelVisible.set(layerId, !!visible);
        labelLayer?.setVisible(!!visible && _layer.getVisible() !== false);
        labelLayer?.changed();
        _layer.changed();

        const record = this.userDataLayers.find((item) => item?.id === layerId);
        if (record) record.labelVisible = !!visible;

        const meta = this.tocStore.getLayerMeta(layerId);
        if (meta) {
            this.tocStore.upsertLayerMeta({
                ...meta,
                labelVisible: !!visible,
            });
        }

        this.emitUserLayersChange?.();
    }

    removeDistrictLayer(adcode: string): void {
        const normalized = normalizeAdcode(adcode);
        this.loadAbortControllers.get(normalized)?.abort();
        this.loadAbortControllers.delete(normalized);
        const layerId = `district_${adcode}`;
        this.districtQueryDisposers.get(layerId)?.();
        this.districtQueryDisposers.delete(layerId);
        this.districtLabelVisible.delete(layerId);
        const _layer = this.districtLayers.get(layerId);
        const labelLayer = this.districtLabelLayers.get(layerId);
        const source = this.districtSources.get(layerId);

        if (_layer) {
            this.map.removeLayer(_layer);
            this.districtLayers.delete(layerId);
        }
        if (labelLayer) {
            this.map.removeLayer(labelLayer);
            this.districtLabelLayers.delete(layerId);
        }

        if (source) {
            source.clear();
            this.districtSources.delete(layerId);
        }

        this.tocStore.removeLayerMeta(layerId);
        this.removeManagedLayerRecord(layerId);
    }

    clear(): void {
        this.loadAbortControllers.forEach((controller) => controller.abort());
        this.loadAbortControllers.clear();
        this.districtQueryDisposers.forEach((dispose) => dispose());
        this.districtQueryDisposers.clear();
        this.districtLabelVisible.clear();
        Array.from(this.districtLayers.keys()).forEach((layerId) => {
            const _layer = this.districtLayers.get(layerId);
            if (_layer) {
                this.map.removeLayer(_layer);
            }
        });
        Array.from(this.districtLabelLayers.keys()).forEach((layerId) => {
            const labelLayer = this.districtLabelLayers.get(layerId);
            if (labelLayer) {
                this.map.removeLayer(labelLayer);
            }
        });

        Array.from(this.districtSources.keys()).forEach((layerId) => {
            const source = this.districtSources.get(layerId);
            if (source) {
                source.clear();
            }
        });

        this.districtLayers.clear();
        this.districtLabelLayers.clear();
        this.districtSources.clear();

        // 清除所有行政区划元数据
        this.tocStore.layerMetadataList
            .filter((meta) => meta.sourceType === 'district-boundary')
            .forEach((meta) => this.tocStore.removeLayerMeta(meta.id));
    }

    dispose(): void {
        this.isDisposed = true;
        this.clear();
    }
}
