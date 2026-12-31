/**
 * Cesium 图层元数据契约类型与类型能力白名单（从 cesiumLayers.ts 拆分）。
 */
import type { LegacyStyleConfig, StyleDocument } from '@common/portrayal';

/** 支持透明度调节的类型 */
export const OPACITY_SUPPORTED_TYPES = new Set([
    'tif',
    'gltf',
    '3dtiles',
    'geojson',
    'kml',
    'kmz',
    'czml',
    'shp',
    'wayline',
    'draw',
    'route',
    'imagery',
]);

/** 引擎内生成类目（非导入数据）：生命周期由管理器句柄表驱动 */
export const MANAGED_CATEGORIES = new Set(['draw', 'route']);

/** 支持样式修改的类型（矢量类） */
export const STYLE_SUPPORTED_TYPES = new Set([
    'geojson',
    'kml',
    'kmz',
    'czml',
    'shp',
    'wayline',
    'draw',
    'route',
]);

/** 支持标注显隐与坐标导出的类型（有顶点语义的矢量类） */
export const VECTOR_TYPES = new Set([...STYLE_SUPPORTED_TYPES]);

/** Cesium 图层元数据记录（禁止出现任何 Cesium 对象字段） */
export interface CesiumLayerRecord {
    id: string;
    name: string;
    type: string;
    category?: 'data' | 'draw' | 'route';
    shapeType?: string;
    engine: 'cesium';
    visible: boolean;
    opacity: number;
    supportsOpacity: boolean;
    createdAt: number;
    heightRange?: { min: number; max: number };
    baseHeight?: number;
    materialMode?: string;
    brightness?: number;
    extrusionField?: string;
    extrusionFields?: string[];
    labelVisible?: boolean;
    style?: CesiumLayerStylePatch;
    presentation?: StyleDocument;
    featureCount?: number;
    modelHeightOffset?: number;
    nodataValue?: string | null;
    rasterBandCount?: number;
    rasterColorRamp?: string | null;
    canTransferTo2D?: boolean;
    ignoreAlpha?: boolean;
}

export type CesiumLayerStylePatch = LegacyStyleConfig;

export interface CesiumLayerAdapter {
    setVisible: (id: string, visible: boolean) => void;
    setOpacity: (id: string, opacity: number) => void;
    flyTo: (id: string) => void;
    remove: (id: string) => void;
    setBaseHeight?: (id: string, height: number) => void;
    fitToTerrainInView?: (id: string) => Promise<any>;
    setMaterialMode?: (id: string, mode: string) => void;
    setBrightness?: (id: string, brightness: number) => void;
    setExtrusionField?: (id: string, field: string) => Promise<boolean> | boolean;
    reposition?: (id: string) => void;
    stretchToHeight?: (id: string) => void;
    setNoData?: (
        id: string,
        nodataValue: string | null,
    ) => Promise<boolean | undefined> | boolean | undefined;
    setColorRamp?: (
        id: string,
        colorRamp: string,
    ) => Promise<boolean | undefined> | boolean | undefined;
    setStyle?: (id: string, patch: CesiumLayerStylePatch) => boolean | void;
    setLabelVisible?: (id: string, visible: boolean) => boolean | void;
    copyCoordinates?: (id: string) => boolean;
    serializeGeoJson?: (id: string) => { text: string; name?: string } | null;
    exportTo2D?: (
        id: string,
    ) =>
        | { kind: 'geojson'; data?: any; text?: string; name?: string }
        | { kind: 'file'; file: File; name?: string }
        | null;
    exportData?: (id: string, format: string) => boolean;
    openAttributeTable?: (id: string) => boolean;
    editFeature?: (id: string) => boolean;
    fitToTerrain?: (id: string) => Promise<{ ok: boolean; reason?: string }>;
    resetTerrainFit?: (
        id: string,
    ) => Promise<{ ok: boolean; reason?: string }> | { ok: boolean; reason?: string };
}

/** 类型是否支持矢量样式修改 */
export function isCesiumStyleSupportedType(type: string): boolean {
    return STYLE_SUPPORTED_TYPES.has(String(type || ''));
}

/** 类型是否具备顶点语义 */
export function isCesiumVectorType(type: string): boolean {
    return VECTOR_TYPES.has(String(type || ''));
}
