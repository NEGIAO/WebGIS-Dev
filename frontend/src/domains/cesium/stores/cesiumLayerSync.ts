/**
 * cesiumLayerSync.ts
 * Cesium 导入图层元数据差量同步纯函数（从 cesiumLayers.ts 拆分，控制 store 体积）。
 */
import {
    MANAGED_CATEGORIES,
    OPACITY_SUPPORTED_TYPES,
    type CesiumLayerRecord,
} from './cesiumLayerTypes';

export interface CesiumImportProjection {
    id: string;
    name?: string;
    type?: string;
    baseHeight?: number;
    heightRange?: { min: number; max: number };
    materialMode?: string;
    brightness?: number;
    extrusionField?: string;
    extrusionFields?: string[];
    featureCount?: number;
    nodataValue?: string | null;
    rasterBandCount?: number;
    rasterColorRamp?: string | null;
    canTransferTo2D?: boolean;
    labelVisible?: boolean;
}

export interface ReconcileResult {
    nextRecords: CesiumLayerRecord[];
    added: CesiumLayerRecord[];
    removedIds: string[];
    changed: boolean;
}

/**
 * 与 loadedDataSources 差量同步：
 * - 新增建档（默认可见/不透明）
 * - 消失删档（draw / route 托管类豁免）
 * - 已有记录回填要素数 / 栅格状态 / 可选拉伸字段，保留用户改过的显隐、透明度、拉伸字段等元数据
 */
export function reconcileImportedRecords(
    current: CesiumLayerRecord[],
    sources: CesiumImportProjection[] = [],
    now = Date.now(),
): ReconcileResult {
    const nextIds = new Set(sources.map((item) => String(item.id)));
    const previousIds = new Set(current.map((item) => item.id));
    const kept = current.filter(
        (item) => nextIds.has(item.id) || MANAGED_CATEGORIES.has(item.category || 'data'),
    );
    const keptIds = new Set(kept.map((item) => item.id));

    const featureCountById = new Map<string, number>();
    const nodataById = new Map<string, string | null>();
    const bandCountById = new Map<string, number>();
    const colorRampById = new Map<string, string | null>();
    for (const item of sources) {
        const id = String(item.id);
        if (Number.isFinite(item.featureCount)) {
            featureCountById.set(id, Number(item.featureCount));
        }
        if (String(item.type) !== 'tif') continue;
        const nodataText =
            item.nodataValue === null || item.nodataValue === undefined
                ? ''
                : String(item.nodataValue).trim();
        nodataById.set(id, nodataText || null);
        colorRampById.set(id, item.rasterColorRamp ?? null);
        if (Number.isFinite(item.rasterBandCount)) {
            bandCountById.set(id, Number(item.rasterBandCount));
        }
    }

    let fieldsChanged = false;
    for (const record of kept) {
        const nextCount = featureCountById.get(record.id);
        if (nextCount !== undefined && record.featureCount !== nextCount) {
            record.featureCount = nextCount;
            fieldsChanged = true;
        }
        if (!nodataById.has(record.id)) continue;
        const nextNodata = nodataById.get(record.id) ?? null;
        if (record.nodataValue !== nextNodata) {
            record.nodataValue = nextNodata;
            fieldsChanged = true;
        }
        const nextRamp = colorRampById.get(record.id) ?? null;
        if (record.rasterColorRamp !== nextRamp) {
            record.rasterColorRamp = nextRamp;
            fieldsChanged = true;
        }
        const bands = bandCountById.get(record.id);
        if (bands !== undefined && record.rasterBandCount !== bands) {
            record.rasterBandCount = bands;
            fieldsChanged = true;
        }
    }

    const keptById = new Map<string, CesiumLayerRecord>();
    for (const entry of kept) keptById.set(entry.id, entry);
    for (const item of sources) {
        const record = keptById.get(String(item.id));
        if (!record) continue;
        if (record.labelVisible === undefined && typeof item.labelVisible === 'boolean') {
            record.labelVisible = item.labelVisible;
            fieldsChanged = true;
        }
        if (record.type === 'tif') {
            const next = item.canTransferTo2D === true;
            if (record.canTransferTo2D !== next) {
                record.canTransferTo2D = next;
                fieldsChanged = true;
            }
        }
        if (Array.isArray(item.extrusionFields)) {
            const prevFields = record.extrusionFields;
            const fieldsEqual = Array.isArray(prevFields)
                && prevFields.length === item.extrusionFields.length
                && prevFields.every((f, idx) => f === item.extrusionFields![idx]);
            if (!fieldsEqual) {
                record.extrusionFields = item.extrusionFields;
                fieldsChanged = true;
            }
            if (record.extrusionField === undefined && typeof item.extrusionField === 'string') {
                record.extrusionField = item.extrusionField;
                fieldsChanged = true;
            } else if (
                typeof record.extrusionField === 'string' &&
                record.extrusionField !== '' &&
                !item.extrusionFields.includes(record.extrusionField)
            ) {
                // 用户所选字段已不在新的候选列表中：回落「不拉伸」，避免菜单值落在选项之外
                record.extrusionField = '';
                fieldsChanged = true;
            }
        }
    }

    const added: CesiumLayerRecord[] = sources
        .filter((item) => !keptIds.has(String(item.id)))
        .map((item) => {
            const type = String(item.type || 'geojson');
            return {
                id: String(item.id),
                name: String(item.name || '未命名数据'),
                type,
                engine: 'cesium' as const,
                visible: true,
                opacity: 1,
                supportsOpacity: OPACITY_SUPPORTED_TYPES.has(type),
                ...(typeof item.labelVisible === 'boolean' ? { labelVisible: item.labelVisible } : {}),
                createdAt: now,
                featureCount: Number.isFinite(item.featureCount)
                    ? Number(item.featureCount)
                    : undefined,
                baseHeight:
                    type === '3dtiles' && Number.isFinite(item.baseHeight)
                        ? item.baseHeight
                        : undefined,
                heightRange: type === '3dtiles' ? item.heightRange : undefined,
                materialMode:
                    (type === '3dtiles' || item.materialMode) ? String(item.materialMode || 'gradient') : undefined,
                brightness:
                    type === '3dtiles'
                        ? (Number.isFinite(Number(item.brightness)) ? Number(item.brightness) : 1.0)
                        : undefined,
                extrusionField:
                    typeof item.extrusionField === 'string' ? item.extrusionField : undefined,
                extrusionFields:
                    Array.isArray(item.extrusionFields) ? item.extrusionFields : undefined,
                nodataValue:
                    type === 'tif'
                        ? item.nodataValue === null || item.nodataValue === undefined
                            ? null
                            : String(item.nodataValue).trim() || null
                        : undefined,
                rasterBandCount:
                    type === 'tif' && Number.isFinite(item.rasterBandCount)
                        ? Number(item.rasterBandCount)
                        : undefined,
                rasterColorRamp: type === 'tif' ? item.rasterColorRamp ?? null : undefined,
                canTransferTo2D: type === 'tif' ? item.canTransferTo2D === true : undefined,
            };
        });

    const removedIds: string[] = [];
    for (const id of previousIds) {
        if (!nextIds.has(id) && !keptIds.has(id)) removedIds.push(id);
    }

    const changed = added.length > 0 || removedIds.length > 0 || fieldsChanged;
    return { nextRecords: changed ? [...kept, ...added] : current, added, removedIds, changed };
}
